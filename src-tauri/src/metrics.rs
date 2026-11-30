//! 系统指标采集层
//!
//! 所有数据都在 Rust 侧采集，前端只负责渲染，保证轮询开销可控。
//! GPU 数据来自 nvidia-smi（NVIDIA），失败时优雅降级。

use serde::Serialize;
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{Disks, Networks, System};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize, Clone, Default, Debug)]
pub struct CpuView {
    pub name: String,
    pub usage: f32,
    pub cores: usize,
    pub freq: u64,
    pub per_core: Vec<f32>,
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct GpuView {
    pub available: bool,
    pub name: String,
    pub util: f32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub temp: f32,
    pub fan: f32,
    pub power: f32,
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct MemView {
    pub used: u64,
    pub total: u64,
    pub swap_used: u64,
    pub swap_total: u64,
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct DiskView {
    pub used: u64,
    pub total: u64,
    pub count: usize,
    pub label: String,
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct NetView {
    pub up: f64,
    pub down: f64,
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct Snapshot {
    pub cpu: CpuView,
    pub gpu: GpuView,
    pub mem: MemView,
    pub disk: DiskView,
    pub net: NetView,
    pub host: String,
    pub os: String,
    pub uptime: u64,
    pub procs: usize,
    pub ts: u64,
}

pub struct Collector {
    sys: System,
    disks: Disks,
    nets: Networks,
    prev_net: Option<(u64, u64, Instant)>,
    gpu: GpuView,
    gpu_at: Option<Instant>,
    gpu_path: Option<String>,
    gpu_checked: bool,
    disk_cache: Option<(Instant, DiskView)>,
    proc_at: Option<Instant>,
    proc_count: usize,
}

impl Collector {
    pub fn new() -> Self {
        let mut sys = System::new_all();
        sys.refresh_all();
        let disks = Disks::new_with_refreshed_list();
        let nets = Networks::new_with_refreshed_list();

        let mut c = Self {
            sys,
            disks,
            nets,
            prev_net: None,
            gpu: GpuView::default(),
            gpu_at: None,
            gpu_path: None,
            gpu_checked: false,
            disk_cache: None,
            proc_at: None,
            proc_count: 0,
        };
        // 预热：让 CPU 使用率在第一次请求时就有意义
        std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
        c.sys.refresh_cpu_usage();
        c
    }

    pub fn sample(&mut self) -> Snapshot {
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();

        // 进程枚举较重，5 秒一次即可
        let need_procs = self
            .proc_at
            .map(|t| t.elapsed() >= Duration::from_secs(5))
            .unwrap_or(true);
        if need_procs {
            self.sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
            self.proc_count = self.sys.processes().len();
            self.proc_at = Some(Instant::now());
        }

        let cpu = self.cpu_view();
        let mem = MemView {
            used: self.sys.used_memory(),
            total: self.sys.total_memory(),
            swap_used: self.sys.used_swap(),
            swap_total: self.sys.total_swap(),
        };
        let gpu = self.gpu_view();
        let disk = self.disk_view();
        let net = self.net_view();

        Snapshot {
            cpu,
            gpu,
            mem,
            disk,
            net,
            host: System::host_name().unwrap_or_else(|| "本机".into()),
            os: format!(
                "{} {}",
                System::name().unwrap_or_default(),
                System::os_version().unwrap_or_default()
            )
            .trim()
            .to_string(),
            uptime: System::uptime(),
            procs: self.proc_count,
            ts: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
        }
    }

    fn cpu_view(&self) -> CpuView {
        let cpus = self.sys.cpus();
        let per_core: Vec<f32> = cpus.iter().map(|c| round1(c.cpu_usage())).collect();
        let freq = cpus.iter().map(|c| c.frequency()).max().unwrap_or(0);
        let name = cpus
            .first()
            .map(|c| c.brand().trim().to_string())
            .unwrap_or_default();
        CpuView {
            name,
            usage: round1(self.sys.global_cpu_usage()),
            cores: cpus.len(),
            freq,
            per_core,
        }
    }

    fn disk_view(&mut self) -> DiskView {
        if let Some((at, d)) = &self.disk_cache {
            if at.elapsed() < Duration::from_secs(5) {
                return d.clone();
            }
        }
        self.disks.refresh(true);
        let mut used = 0u64;
        let mut total = 0u64;
        let mut count = 0usize;
        for d in self.disks.list() {
            if d.total_space() == 0 || d.is_removable() {
                continue;
            }
            total += d.total_space();
            used += d.total_space().saturating_sub(d.available_space());
            count += 1;
        }
        let view = DiskView {
            used,
            total,
            count,
            label: if count > 1 {
                format!("{} 个卷", count)
            } else {
                "系统盘".to_string()
            },
        };
        self.disk_cache = Some((Instant::now(), view.clone()));
        view
    }

    fn net_view(&mut self) -> NetView {
        self.nets.refresh(true);
        let mut rx = 0u64;
        let mut tx = 0u64;
        for (_, d) in self.nets.iter() {
            rx += d.total_received();
            tx += d.total_transmitted();
        }
        let now = Instant::now();
        let view = match self.prev_net {
            Some((prx, ptx, pat)) => {
                let secs = now.duration_since(pat).as_secs_f64().max(0.2);
                NetView {
                    down: (rx.saturating_sub(prx)) as f64 / secs,
                    up: (tx.saturating_sub(ptx)) as f64 / secs,
                }
            }
            None => NetView::default(),
        };
        self.prev_net = Some((rx, tx, now));
        view
    }

    fn gpu_view(&mut self) -> GpuView {
        if let Some(at) = self.gpu_at {
            if at.elapsed() < Duration::from_millis(1400) {
                return self.gpu.clone();
            }
        }
        let view = self.query_gpu().unwrap_or_else(|| GpuView {
            available: false,
            name: self.gpu.name.clone(),
            ..Default::default()
        });
        self.gpu = view.clone();
        self.gpu_at = Some(Instant::now());
        view
    }

    fn query_gpu(&mut self) -> Option<GpuView> {
        let path = match &self.gpu_path {
            Some(p) => p.clone(),
            None => {
                if self.gpu_checked {
                    return None;
                }
                self.gpu_checked = true;
                let found = find_nvidia_smi()?;
                self.gpu_path = Some(found.clone());
                found
            }
        };

        let out = run(&path, &[
            "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,fan.speed,power.draw",
            "--format=csv,noheader,nounits",
        ])?;

        let line = out.lines().next()?.trim().to_string();
        let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
        if parts.len() < 4 {
            return None;
        }
        let num = |s: &str| -> f32 {
            s.trim()
                .parse::<f32>()
                .ok()
                .filter(|v| v.is_finite())
                .unwrap_or(0.0)
        };

        Some(GpuView {
            available: true,
            name: parts[0].to_string(),
            util: num(parts.get(1).copied().unwrap_or("0")),
            mem_used: (num(parts.get(2).copied().unwrap_or("0")) as u64) * 1024 * 1024,
            mem_total: (num(parts.get(3).copied().unwrap_or("0")) as u64) * 1024 * 1024,
            temp: num(parts.get(4).copied().unwrap_or("0")),
            fan: num(parts.get(5).copied().unwrap_or("0")),
            power: num(parts.get(6).copied().unwrap_or("0")),
        })
    }
}

fn find_nvidia_smi() -> Option<String> {
    let candidates = [
        "nvidia-smi".to_string(),
        r"C:\Windows\System32\nvidia-smi.exe".to_string(),
        r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe".to_string(),
    ];
    for c in candidates {
        if run(&c, &["--query-gpu=name", "--format=csv,noheader"]).is_some() {
            return Some(c);
        }
    }
    None
}

fn run(cmd: &str, args: &[&str]) -> Option<String> {
    let mut command = Command::new(cmd);
    command.args(args);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let out = command.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

fn round1(v: f32) -> f32 {
    (v * 10.0).round() / 10.0
}
