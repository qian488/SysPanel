/* ============================================================
   Panel · 前端渲染逻辑
   ============================================================ */
(() => {
  const TAURI = window.__TAURI__ || {};
  const invoke = TAURI.core?.invoke;
  const win =
    TAURI.window?.getCurrentWindow?.() || TAURI.window?.getCurrent?.() || null;

  const $ = (id) => document.getElementById(id);

  const POS_KEY = "panel.pos";
  const PIN_KEY = "panel.pin";

  /* ---------------- CPU 走势图 ---------------- */

  class Spark {
    constructor(canvas, colorVar, capacity = 58) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.capacity = capacity;
      this.data = null;
      this.color = this.readColor(colorVar);
      this.layout();
    }

    readColor(v) {
      const raw = getComputedStyle(document.documentElement)
        .getPropertyValue(v)
        .trim();
      return raw || "#7c9ef0";
    }

    rgba(alpha) {
      const c = this.color.replace("#", "");
      const full = c.length === 3 ? c.split("").map((x) => x + x).join("") : c;
      const r = parseInt(full.slice(0, 2), 16);
      const g = parseInt(full.slice(2, 4), 16);
      const b = parseInt(full.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    layout() {
      const dpr = window.devicePixelRatio || 1;
      const rect = this.canvas.getBoundingClientRect();
      this.w = Math.max(rect.width, 1);
      this.h = Math.max(rect.height, 1);
      this.canvas.width = Math.round(this.w * dpr);
      this.canvas.height = Math.round(this.h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.draw();
    }

    push(v) {
      if (!this.data) {
        // 首次绘制时铺一层轻微抖动的历史，避免开局是一条死平的直线
        this.data = Array.from({ length: this.capacity }, (_, i) => {
          const fade = i / (this.capacity - 1);
          return Math.max(0, v + (Math.random() - 0.5) * 6 * fade);
        });
      } else {
        this.data.push(v);
        if (this.data.length > this.capacity) this.data.shift();
      }
      this.draw();
    }

    points() {
      const d = this.data;
      const n = d.length;
      const padTop = 7;
      const padBottom = 3;
      const h = this.h - padTop - padBottom;
      return d.map((v, i) => ({
        x: (i / (n - 1)) * this.w,
        y: padTop + h - (Math.min(Math.max(v, 0), 100) / 100) * h
      }));
    }

    draw() {
      const { ctx, w, h } = this;
      ctx.clearRect(0, 0, w, h);
      if (!this.data) return;

      const pts = this.points();
      const n = pts.length;

      const line = new Path2D();
      line.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < n; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const mx = (a.x + b.x) / 2;
        line.bezierCurveTo(mx, a.y, mx, b.y, b.x, b.y);
      }

      const area = new Path2D(line);
      area.lineTo(w, h);
      area.lineTo(0, h);
      area.closePath();
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, this.rgba(0.26));
      grad.addColorStop(1, this.rgba(0));
      ctx.fillStyle = grad;
      ctx.fill(area);

      ctx.strokeStyle = this.color;
      ctx.lineWidth = 1.7;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke(line);

      const last = pts[n - 1];
      ctx.beginPath();
      ctx.arc(last.x - 1.6, last.y, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = this.rgba(0.16);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(last.x - 1.6, last.y, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = this.color;
      ctx.fill();
    }
  }

  /* ---------------- 格式化 ---------------- */

  const GB = 1024 * 1024 * 1024;
  const MB = 1024 * 1024;

  function gb(n) {
    return (n / GB).toFixed(n / GB >= 100 ? 0 : 1);
  }

  function rate(bps) {
    if (!bps || bps < 1) return ["0", "KB/s"];
    if (bps < 1024) return [bps.toFixed(0), "B/s"];
    if (bps < MB) {
      const v = bps / 1024;
      return [v.toFixed(v < 10 ? 1 : 0), "KB/s"];
    }
    if (bps < GB) return [(bps / MB).toFixed(1), "MB/s"];
    return [(bps / GB).toFixed(2), "GB/s"];
  }

  function human(sec) {
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d} 天 ${h} 小时`;
    if (h > 0) return `${h} 小时 ${m} 分`;
    return `${Math.max(m, 1)} 分`;
  }

  function cleanCpu(name) {
    return (name || "")
      .replace(/\((R|TM)\)/gi, "")
      .replace(/CPU\s*@.*/i, "")
      .replace(/\s*@\s*[\d.]+GHz/i, "")
      .replace(/\s+\d+-Core Processor/i, "")
      .replace(/\s{2,}/g, " ")
      .trim() || "处理器";
  }

  function pct(v) {
    return Math.min(Math.max(v || 0, 0), 100).toFixed(1);
  }

  /* ---------------- 状态 ---------------- */

  const spark = new Spark($("spark"), "--c-cpu");
  const pinBtn = $("pin");
  const closeBtn = $("close");

  /* ---------------- 演示数据（脱离 Tauri 时预览用） ---------------- */

  const PREVIEW = !invoke;

  function demo() {
    const t = Date.now() / 1000;
    const wave = (base, amp, period, phase) =>
      base + Math.sin(t / period + phase) * amp + (Math.random() - 0.5) * 3.2;
    const GB_ = 1024 ** 3;
    return {
      cpu: {
        name: "Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz",
        usage: wave(31, 13, 2.1, 0),
        cores: 12,
        freq: 2594,
        per_core: []
      },
      gpu: {
        available: true,
        name: "NVIDIA GeForce RTX 2060",
        util: wave(24, 10, 3.4, 1.3),
        mem_used: 1.72 * GB_,
        mem_total: 6 * GB_,
        temp: 43,
        fan: 32,
        power: 24
      },
      mem: { used: 10.2 * GB_, total: 16 * GB_, swap_used: 0, swap_total: 0 },
      disk: { used: 340.4 * GB_, total: 476.9 * GB_, count: 3, label: "3 个卷" },
      net: {
        up: wave(0.6, 0.4, 1.7, 0.4) * 1024 * 1024,
        down: wave(6.2, 2.6, 2.4, 2.1) * 1024 * 1024
      },
      host: "DESKTOP-4A2F9C",
      os: "Windows 11",
      uptime: 313200,
      procs: 214,
      ts: Math.floor(t)
    };
  }

  /* ---------------- 渲染 ---------------- */

  function render(s) {
    $("host").textContent = s.host || "本机";
    $("uptime").textContent = human(s.uptime || 0);
    $("procs").textContent = `${s.procs} 进程`;

    $("cpu-val").textContent = pct(s.cpu.usage);
    spark.push(s.cpu.usage || 0);
    $("cpu-name").textContent = cleanCpu(s.cpu.name);
    const ghz = s.cpu.freq ? (s.cpu.freq / 1000).toFixed(1) : "—";
    $("cpu-meta").textContent = `${s.cpu.cores} 核 · ${ghz} GHz`;

    if (s.gpu.available) {
      $("gpu-val").textContent = pct(s.gpu.util);
      $("gpu-bar").style.width = `${Math.min(s.gpu.util, 100)}%`;
      $("gpu-name").textContent = s.gpu.name.replace(/^NVIDIA\s+/i, "");
      const parts = [`${gb(s.gpu.mem_used)} / ${gb(s.gpu.mem_total)} GB`];
      if (s.gpu.temp > 0) parts.push(`${Math.round(s.gpu.temp)}°C`);
      if (s.gpu.power > 0) parts.push(`${Math.round(s.gpu.power)} W`);
      $("gpu-meta").textContent = parts.join(" · ");
    } else {
      $("gpu-val").textContent = "—";
      $("gpu-bar").style.width = "0%";
      $("gpu-name").textContent = "未检测到可读取的 GPU";
      $("gpu-meta").textContent = "需要 NVIDIA 驱动";
    }

    const memPct = s.mem.total ? (s.mem.used / s.mem.total) * 100 : 0;
    $("mem-val").textContent = pct(memPct);
    $("mem-bar").style.width = `${memPct}%`;
    $("mem-used").textContent = `已用 ${gb(s.mem.used)} GB`;
    $("mem-total").textContent = `共 ${gb(s.mem.total)} GB`;

    const diskPct = s.disk.total ? (s.disk.used / s.disk.total) * 100 : 0;
    $("disk-val").textContent = pct(diskPct);
    $("disk-bar").style.width = `${diskPct}%`;
    $("disk-used").textContent = `${gb(s.disk.used)} / ${gb(s.disk.total)} GB`;
    $("disk-label").textContent = s.disk.label || "";

    const [uv, uu] = rate(s.net.up);
    const [dv, du] = rate(s.net.down);
    $("net-up").textContent = uv;
    $("net-up").parentElement.querySelector("i").textContent = uu;
    $("net-down").textContent = dv;
    $("net-down").parentElement.querySelector("i").textContent = du;

    $("pulse").classList.remove("idle");
  }

  function tick() {
    if (PREVIEW) {
      render(demo());
      return;
    }
    if (!invoke) return;
    invoke("get_metrics")
      .then(render)
      .catch(() => $("pulse").classList.add("idle"));
  }

  /* ---------------- 时钟 ---------------- */

  function clock() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    $("clock").textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  /* ============================================================
     吸附 / 自动收起
     - 拖动松手后若靠近屏幕边缘则吸附
     - 鼠标离开窗口一段时间后滑出屏幕外
     - 后端轮询光标，碰到该边缘时把窗口滑回来
     ============================================================ */

  const EDGE_INSET = 6; // 吸附时让面板视觉边缘贴近屏幕（窗口自身有 10px 透明边）
  const SNAP_GAP = 32; // 距离边缘多少像素内触发吸附
  const HIDE_DELAY = 820; // 鼠标离开后多久收起
  const REVEAL_W = 8; // 收起后仍留在屏幕内的宽度：窗口自己接收鼠标事件，不依赖全局光标
  const REVEAL_COOLDOWN = 480;

  const dock = {
    edge: "none", // none | left | right | top | bottom
    pinned: false, // 钉住 = 不自动收起
    hidden: false,
    animating: false
  };

  let cur = { x: 0, y: 0 };  let size = { width: 332, height: 486 };
  let mon = null; // { left, top, right, bottom }
  let dockPos = { x: 0, y: 0 };

  let hideTimer = 0;
  let moveTimer = 0;
  let saveTimer = 0;
  let dragging = false;
  let lastHideAt = 0;
  /** 被外部主动唤醒时（例如重复启动），在此之前不自动收起 */
  let holdUntil = 0;
  let animEndAt = 0;

  function moveTo(x, y) {
    if (!invoke) return;
    invoke("move_window", { x: Math.round(x), y: Math.round(y) }).catch(() => {});
  }

  function animateTo(tx, ty, dur = 240) {
    // dur=0 时 (now-t0)/0 会得到 NaN，必须直接落位
    if (dur <= 0) {
      cur.x = Math.round(tx);
      cur.y = Math.round(ty);
      moveTo(cur.x, cur.y);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const sx = cur.x;
      const sy = cur.y;
      if (Math.round(sx) === Math.round(tx) && Math.round(sy) === Math.round(ty)) {
        cur.x = tx;
        cur.y = ty;
        return resolve();
      }
      dock.animating = true;
      const t0 = performance.now();
      const frame = (now) => {
        const p = Math.min((now - t0) / dur, 1);
        const e = 1 - Math.pow(1 - p, 3); // easeOutCubic
        const nx = Math.round(sx + (tx - sx) * e);
        const ny = Math.round(sy + (ty - sy) * e);
        if (nx !== cur.x || ny !== cur.y) {
          cur.x = nx;
          cur.y = ny;
          moveTo(nx, ny);
        }
        if (p < 1) requestAnimationFrame(frame);
        else {
          cur.x = Math.round(tx);
          cur.y = Math.round(ty);
          dock.animating = false;
          animEndAt = Date.now();
          resolve();
        }
      };
      requestAnimationFrame(frame);
    });
  }

  function hiddenPosFor(edge) {
    const s = size;
    const m = mon;
    // 收起时保留 REVEAL_W 的窗口在屏幕内：透明但可交互，
    // 鼠标扫到这 8px 就能触发 mouseenter 把窗口拉回来
    if (edge === "left") return { x: m.left + REVEAL_W - s.width, y: dockPos.y };
    if (edge === "right") return { x: m.right - REVEAL_W, y: dockPos.y };
    if (edge === "top") return { x: dockPos.x, y: m.top + REVEAL_W - s.height };
    if (edge === "bottom") return { x: dockPos.x, y: m.bottom - REVEAL_W };
    return { x: dockPos.x, y: dockPos.y };
  }

  function markDockClass() {
    const cls = document.body.classList;
    cls.remove("docked-left", "docked-right", "docked-top", "docked-bottom");
    if (dock.hidden && dock.edge !== "none") cls.add("docked-" + dock.edge);
  }

  /** 收起时告诉后端边缘热区；窗口不在边缘就关掉 */
  function setHotzone(active) {
    if (!invoke) return;
    if (!active || !mon || dock.edge === "none") {
      invoke("set_hotzone", { active: false, x1: 0, y1: 0, x2: 0, y2: 0 }).catch(() => {});
      return;
    }
    const m = mon;
    const s = size;
    const T = REVEAL_W + 2;
    let z = { x1: 0, y1: 0, x2: 0, y2: 0 };
    if (dock.edge === "left") {
      z = { x1: m.left, y1: dockPos.y, x2: m.left + T, y2: dockPos.y + s.height };
    } else if (dock.edge === "right") {
      z = { x1: m.right - T, y1: dockPos.y, x2: m.right, y2: dockPos.y + s.height };
    } else if (dock.edge === "top") {
      z = { x1: dockPos.x, y1: m.top, x2: dockPos.x + s.width, y2: m.top + T };
    } else if (dock.edge === "bottom") {
      z = { x1: dockPos.x, y1: m.bottom - T, x2: dockPos.x + s.width, y2: m.bottom };
    }
    invoke("set_hotzone", { active: true, ...z }).catch(() => {});
  }

  function savePos() {
    try {
      const p = dock.edge !== "none" ? dockPos : cur;
      localStorage.setItem(POS_KEY, JSON.stringify({ x: p.x, y: p.y }));
    } catch (_) {}
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    if (
      !win ||
      PREVIEW ||
      dock.pinned ||
      dock.edge === "none" ||
      dock.hidden ||
      dock.animating ||
      dragging
    ) {
      return;
    }
    // 刚被外部唤醒：先让它停一会儿，到点再重新走一遍收起判定
    if (holdUntil > Date.now()) {
      hideTimer = setTimeout(scheduleHide, holdUntil - Date.now() + 50);
      return;
    }
    holdUntil = 0;
    hideTimer = setTimeout(hideToEdge, HIDE_DELAY);
  }

  async function hideToEdge() {
    if (!win || dock.pinned || dock.edge === "none" || dock.hidden || dock.animating) return;
    dock.hidden = true;
    lastHideAt = Date.now();
    markDockClass();
    // 先挂上热区，窗口滑出过程中用户碰边缘也能立刻唤回
    setHotzone(true);
    const p = hiddenPosFor(dock.edge);
    await animateTo(p.x, p.y, 260);
    savePos();
  }

  async function reveal() {
    if (!win || !dock.hidden) return;
    if (Date.now() - lastHideAt < REVEAL_COOLDOWN) {
      // 刚收起就被扫到：忽略这次，但要把热区重新装上
      setHotzone(true);
      return;
    }
    dock.hidden = false;
    markDockClass();
    setHotzone(false);
    await animateTo(dockPos.x, dockPos.y, 220);

    // 如果只是鼠标扫过、并没有真的停在窗口上，一千毫秒后再收回去
    setTimeout(() => {
      if (!isHovering() && !dock.pinned && !dock.hidden && dock.edge !== "none") scheduleHide();
    }, 1100);
  }

  /** 鼠标是否真的停在窗口上。用 :hover 判断比维护状态可靠，
   *  窗口移动/重绘时不会残留错误的 hovering 标记。 */
  function isHovering() {
    return document.body.matches(":hover");
  }

  /** 拖动松手后：判断是否该吸附到某条边（判定与落位都在 Rust 侧一次算完） */
  async function settle(initial = false) {
    if (!win || dock.hidden) return;

    // 兜底：如果窗口已经跑到屏幕外（异常状态），先摆回正常位置
    if (
      mon &&
      (cur.y < mon.top - size.height / 2 || cur.x < mon.left - size.width / 2)
    ) {
      try {
        await invoke("place_right_center", { inset: EDGE_INSET });
      } catch (_) {}
      return;
    }

    let info;
    try {
      info = await invoke("dock_geometry", {
        gap: SNAP_GAP,
        inset: EDGE_INSET,
        force: null,
        centerOther: false
      });
    } catch (_) {
      return;
    }
    if (!info) return;

    size = { width: info.width, height: info.height };
    mon = { left: info.mon_left, top: info.mon_top, right: info.mon_right, bottom: info.mon_bottom };

    if (info.edge === "none") {
      dock.edge = "none";
      dock.hidden = false;
      markDockClass();
      setHotzone(false);
      cur = { x: info.cur_x, y: info.cur_y };
      savePos();
      return;
    }

    dock.edge = info.edge;
    dock.hidden = false;
    markDockClass();
    dockPos = { x: info.x, y: info.y };
    cur = { x: info.cur_x, y: info.cur_y };
    await animateTo(info.x, info.y, initial ? 200 : 170);
    savePos();

    // 拖完鼠标已经甩开的话，稍等一下再收起
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!isHovering() && !dock.pinned && !dock.hidden) hideToEdge();
    }, 1300);
  }

  function watchMove() {
    if (!win?.onMoved) return;
    win.onMoved(({ payload }) => {
      if (dock.animating) return;
      // 动画刚结束时的位移回调是滞后消息，忽略，否则会和吸附判定打架
      if (Date.now() - animEndAt < 260) return;
      cur.x = Math.round(payload.x);
      cur.y = Math.round(payload.y);

      dragging = true;
      clearTimeout(hideTimer);
      clearTimeout(moveTimer);
      moveTimer = setTimeout(async () => {
        dragging = false;
        await refreshGeometry();
        settle(false);
      }, 420);

      clearTimeout(saveTimer);
      saveTimer = setTimeout(savePos, 700);
    });
  }

  function watchFocus() {
    if (!win?.onFocusChanged) return;
    win.onFocusChanged(({ payload }) => {
      if (payload && dock.hidden) reveal();
    });
  }

  document.addEventListener("mouseenter", () => {
    clearTimeout(hideTimer);
    // 收起的窗口会在屏幕边缘留 8px，鼠标扫到就滑出来
    if (dock.hidden) reveal();
  });

  document.addEventListener("mouseleave", () => {
    scheduleHide();
  });

  // 后端探测到光标进入边缘热区（兜底通道，主路径是窗口自身的 mouseenter）
  TAURI.event?.listen?.("panel://reveal", () => reveal());

  // 重复启动程序时把窗口叫出来，并停留几秒让人看得见
  TAURI.event?.listen?.("panel://wake", () => {
    holdUntil = Date.now() + 4000;
    lastHideAt = 0; // 绕开「刚收起时的冷却」，否则这次唤醒会被忽略
    reveal();
  });

  /* ---------------- 工具按钮 ---------------- */

  function applyPin(v) {
    dock.pinned = v;
    try {
      localStorage.setItem(PIN_KEY, v ? "1" : "0");
    } catch (_) {}
    pinBtn.classList.toggle("on", v);
    pinBtn.classList.toggle("off", !v);
    pinBtn.title = v ? "已钉住（点击恢复自动收起）" : "钉住（不自动收起）";
    if (v) {
      clearTimeout(hideTimer);
      if (dock.hidden) reveal();
    }
  }

  pinBtn.addEventListener("click", () => applyPin(!dock.pinned));

  closeBtn.addEventListener("click", async () => {
    try {
      if (invoke) await invoke("quit_app");
      else await win?.close();
    } catch (_) {}
  });

  /* ---------------- 启动 ---------------- */

  async function initWindow() {
    if (!win || PREVIEW) return;

    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(POS_KEY) || "null");
    } catch (_) {}

    // 交给 Rust 一次性摆好位置，避免前端读到窗口尚未定位的 (0,0) 而误判贴顶
    let placed = null;
    try {
      placed = await invoke("place_right_center", { inset: EDGE_INSET });
    } catch (_) {
      return;
    }
    if (!placed) return;

    const [ax, ay, w, h, ml, mt, mr, mb] = placed;
    size = { width: w, height: h };
    mon = { left: ml, top: mt, right: mr, bottom: mb };
    cur = { x: ax, y: ay };
    dockPos = { x: ax, y: ay };

    const inRange =
      saved &&
      saved.x > ml - 20 &&
      saved.y > mt - 20 &&
      saved.x < mr - 20 &&
      saved.y < mb - 20;

    if (inRange) await animateTo(saved.x, saved.y, 0);

    watchMove();
    watchFocus();

    // 窗口创建是异步的，初始化流程可能把刚设好的位置重置，
    // 等它稳定后补一次定位，再做吸附判定
    setTimeout(() => {
      if (dock.hidden || dock.animating) return;
      invoke("place_right_center", { inset: EDGE_INSET })
        .then((p) => {
          if (p && !inRange) {
            cur = { x: p[0], y: p[1] };
            dockPos = { x: p[0], y: p[1] };
          }
        })
        .catch(() => {});
    }, 600);

    setTimeout(() => settle(true), 1200);
  }

  function boot() {
    PanelTheme.current();
    clock();
    setInterval(clock, 1000);

    tick();
    setInterval(tick, 1000);

    applyPin(localStorage.getItem(PIN_KEY) === "1");

    initWindow();
    window.addEventListener("resize", () => spark.layout());
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
