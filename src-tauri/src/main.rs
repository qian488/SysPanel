// 发布版不弹出控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod metrics;

use metrics::{Collector, Snapshot};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager, PhysicalPosition, State};

struct AppState(Mutex<Collector>);

/// 屏幕边缘的唤出热区（物理像素）。窗口收起后由后端轮询鼠标位置触发。
#[derive(Clone, Default)]
struct Hotzone {
    active: bool,
    x1: i32,
    y1: i32,
    x2: i32,
    y2: i32,
}

struct DockState(Arc<Mutex<Hotzone>>);

/// 前端每秒调用一次，返回一份完整快照
#[tauri::command]
fn get_metrics(state: State<'_, AppState>) -> Snapshot {
    match state.0.lock() {
        Ok(mut c) => c.sample(),
        Err(_) => Snapshot::default(),
    }
}

/// 前端在窗口收起/展开时设置热区。窗口收起后前端收不到鼠标事件，
/// 只能由后端探测光标是否进入这条边缘条带（主通道仍是窗口自身的 mouseenter）。
#[tauri::command]
fn set_hotzone(state: State<'_, DockState>, active: bool, x1: i32, y1: i32, x2: i32, y2: i32) {
    if let Ok(mut h) = state.0.lock() {
        *h = Hotzone {
            active,
            x1,
            y1,
            x2,
            y2,
        };
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// 按物理像素移动窗口。Windows 对无边框窗口的边界会有几像素的修正，
/// 这里读回实际位置做一次纠偏，避免吸附位置一直差一点。
#[tauri::command]
fn move_window(app: tauri::AppHandle, x: i32, y: i32) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let _ = win.set_position(PhysicalPosition::new(x, y));
    if let Some((ax, ay, _, _)) = win_rect(&win) {
        let (dx, dy) = (x - ax, y - ay);
        if dx.abs() > 4 || dy.abs() > 4 {
            let _ = win.set_position(PhysicalPosition::new(x + dx, y + dy));
        }
    }
}

#[cfg(windows)]
fn win_rect(win: &tauri::WebviewWindow) -> Option<(i32, i32, i32, i32)> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let hwnd = win.hwnd().ok()?;
    let mut r = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let ok = unsafe { GetWindowRect(hwnd.0, &mut r) };
    if ok == 0 {
        None
    } else {
        Some((r.left, r.top, r.right - r.left, r.bottom - r.top))
    }
}

/// 一次性把窗口放到屏幕右侧并垂直居中。
/// 位置/尺寸一律以 Win32 GetWindowRect 为准：Tauri 的 outer_position/outer_size
/// 在窗口刚创建或刚移动后可能返回滞后值，会导致吸附判定算错边。
#[tauri::command]
fn place_right_center(app: tauri::AppHandle, inset: i32) -> Option<Vec<i32>> {
    let win = app.get_webview_window("main")?;
    let m = win.current_monitor().ok()??;
    let (_, _, w, h) = win_rect(&win)?;
    let mp = m.position();
    let ms = m.size();
    let (ml, mt) = (mp.x, mp.y);
    let (mr, mb) = (ml + ms.width as i32, mt + ms.height as i32);

    let x = mr - w + inset;
    let y = mt + (mb - mt - h) / 2;
    let _ = win.set_position(PhysicalPosition::new(x, y));

    let (ax, ay, _, _) = win_rect(&win)?;
    Some(vec![ax, ay, w, h, ml, mt, mr, mb])
}

/// 一次取回窗口矩形与所在显示器的可用区域（物理像素）。
/// 前端调用 currentMonitor() 取不到显示器时会退回居中，所以统一走这里。
#[derive(serde::Serialize, Clone, Default)]
struct Geo {
    ok: bool,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    mon_left: i32,
    mon_top: i32,
    mon_right: i32,
    mon_bottom: i32,
}

#[tauri::command]
fn get_geometry(app: tauri::AppHandle) -> Geo {
    let mut g = Geo::default();
    let Some(win) = app.get_webview_window("main") else {
        return g;
    };
    if let Ok(p) = win.outer_position() {
        g.x = p.x;
        g.y = p.y;
    }
    if let Ok(s) = win.outer_size() {
        g.width = s.width;
        g.height = s.height;
    }
    if let Ok(Some(m)) = win.current_monitor() {
        let mp = m.position();
        let ms = m.size();
        g.mon_left = mp.x;
        g.mon_top = mp.y;
        g.mon_right = mp.x + ms.width as i32;
        g.mon_bottom = mp.y + ms.height as i32;
        g.ok = true;
    }
    g
}

/// 吸附判定与落位一次算完。位置/尺寸/显示器取自同一时刻，
/// 避免前端分几次读取时窗口还没定位好（窗口刚创建时位置可能是 0,0）。
#[derive(serde::Serialize, Clone)]
struct SnapInfo {
    edge: String,
    x: i32,
    y: i32,
    cur_x: i32,
    cur_y: i32,
    width: u32,
    height: u32,
    mon_left: i32,
    mon_top: i32,
    mon_right: i32,
    mon_bottom: i32,
}

#[tauri::command]
fn dock_geometry(
    app: tauri::AppHandle,
    gap: i32,
    inset: i32,
    force: Option<String>,
    center_other: Option<bool>,
) -> Option<SnapInfo> {
    let win = app.get_webview_window("main")?;
    let m = win.current_monitor().ok()??;
    let (px, py, w, h) = win_rect(&win)?;

    let mp = m.position();
    let ms = m.size();
    let (ml, mt) = (mp.x, mp.y);
    let (mr, mb) = (ml + ms.width as i32, mt + ms.height as i32);

    let p = PhysicalPosition::new(px, py);

    let edge = match force.as_deref() {
        Some(e) if !e.is_empty() && e != "none" => e.to_string(),
        _ => {
            let dl = p.x - ml;
            let dr = mr - (p.x + w);
            let dt = p.y - mt;
            let db = mb - (p.y + h);
            let mut e = "none";
            let mut best = gap;
            if dl < best {
                e = "left";
                best = dl;
            }
            if dr < best {
                e = "right";
                best = dr;
            }
            if dt < best {
                e = "top";
                best = dt;
            }
            if db < best {
                e = "bottom";
                best = db;
            }
            e.to_string()
        }
    };

    let mut x = p.x;
    let mut y = p.y;
    let center = center_other.unwrap_or(false);
    let mid_x = ml + (mr - ml - w) / 2;
    let mid_y = mt + (mb - mt - h) / 2;

    match edge.as_str() {
        "left" => {
            x = ml - inset;
            if center {
                y = mid_y;
            }
        }
        "right" => {
            x = mr - w + inset;
            if center {
                y = mid_y;
            }
        }
        "top" => {
            y = mt - inset;
            if center {
                x = mid_x;
            }
        }
        "bottom" => {
            y = mb - h + inset;
            if center {
                x = mid_x;
            }
        }
        _ => {}
    }

    let min_x = ml - inset;
    let max_x = (mr - w + inset).max(min_x);
    let min_y = mt - inset;
    let max_y = (mb - h + inset).max(min_y);
    x = x.clamp(min_x, max_x);
    y = y.clamp(min_y, max_y);

    Some(SnapInfo {
        edge,
        x,
        y,
        cur_x: px,
        cur_y: py,
        width: w.max(0) as u32,
        height: h.max(0) as u32,
        mon_left: ml,
        mon_top: mt,
        mon_right: mr,
        mon_bottom: mb,
    })
}

#[cfg(windows)]
fn cursor_position() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut p = POINT { x: 0, y: 0 };
    let ok = unsafe { GetCursorPos(&mut p) };
    if ok != 0 {
        Some((p.x, p.y))
    } else {
        None
    }
}

#[cfg(not(windows))]
fn cursor_position() -> Option<(i32, i32)> {
    None
}

fn main() {
    tauri::Builder::default()
        // 单实例：重复双击时不要再开一个窗口，把已有的唤回来即可
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
            let _ = app.emit("panel://wake", ());
        }))
        .manage(AppState(Mutex::new(Collector::new())))
        .manage(DockState(Arc::new(Mutex::new(Hotzone::default()))))
        .invoke_handler(tauri::generate_handler![
            get_metrics,
            set_hotzone,
            move_window,
            get_geometry,
            dock_geometry,
            place_right_center,
            quit_app
        ])
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_always_on_top(true);
            }

            // 光标轮询：每 60ms 检查一次，只在窗口收起时生效，开销可忽略。
            // 作为窗口自身 mouseenter 的兜底通道。
            let zone = app.state::<DockState>().0.clone();
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(60));

                let active = match zone.lock() {
                    Ok(h) => h.active,
                    Err(_) => continue,
                };
                if !active {
                    continue;
                }

                let cur = cursor_position();
                let hit = match (cur, zone.lock()) {
                    (Some((mx, my)), Ok(h)) => {
                        mx >= h.x1 && mx <= h.x2 && my >= h.y1 && my <= h.y2
                    }
                    _ => false,
                };

                if hit {
                    if let Ok(mut h) = zone.lock() {
                        h.active = false; // 先关掉，避免连续触发
                    }
                    let _ = handle.emit("panel://reveal", ());
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Panel");
}
