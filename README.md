# Panel

一个极简柔和的系统监控挂件。贴边吸附、鼠标离开自动隐去，需要时从屏幕边缘滑出。

- 单文件 `Panel.exe`，**3.3 MB**，主进程内存约 38 MB
- 无边框透明圆角窗口，可拖动，吸附后不再常驻屏幕
- 主题由 CSS 变量驱动，加一个对象就能换肤

![预览](preview.png)

## 直接使用

从 [Releases](https://github.com/qian488/SysPanel/releases) 或仓库根目录下载 `Panel.exe`，双击即可，无需安装。首次启动会贴到屏幕右侧中间。

| 操作 | 说明 |
| --- | --- |
| 拖动面板 | 移到任意位置；靠近屏幕某条边时会自动吸附过去 |
| 鼠标移开 | 吸附状态下约 1 秒后自动滑出屏幕，只留 8px 在边缘 |
| 鼠标扫到屏幕边缘 | 窗口滑出；离开后自动收起 |
| 点击 📌 | 钉住，不再自动收起（再点一次恢复） |
| 点击 ✕ | 退出程序 |
| 再次双击 exe | 不会开出第二个窗口，已收起的面板会滑出来停留 4 秒 |

吸附后窗口不会完全消失：屏幕边缘会露出 **8px** 的可交互区域，中间有一条 3px 的淡色把手作为提示。鼠标扫到这 8px 就会滑出，不需要精确命中那条细线。

> 程序常驻时会占用一个任务栏图标，方便找回窗口。

## 显示内容

| 区块 | 数据 |
| --- | --- |
| CPU | 总占用率、近 58 秒走势、型号、核心数、频率 |
| GPU | 占用率、显存、温度、功耗（来自 `nvidia-smi`） |
| 内存 | 占用率、已用 / 总容量 |
| 磁盘 | 所有固定卷的合计占用、已用 / 总容量 |
| 网络 | 实时上传 / 下载速率 |
| 顶部 | 主机名、系统运行时长、进程数、当前时间 |

## 目录结构

```
Panel/
├─ Panel.exe              # 编译好的程序
├─ ui/                    # 前端（纯静态，无构建步骤）
│  ├─ index.html
│  ├─ styles.css          # 布局与动效，颜色全部走 CSS 变量
│  ├─ themes.js           # 主题注册表
│  └─ app.js              # 渲染逻辑 + 演示数据
├─ src-tauri/             # Rust 后端
│  ├─ src/metrics.rs      # 系统数据采集
│  ├─ src/main.rs         # 窗口、吸附定位与命令注册
│  ├─ tauri.conf.json     # 窗口配置（尺寸/透明/置顶）
│  └─ capabilities/       # 权限白名单
└─ tools/                 # 构建与调试脚本
   ├─ make-icon.mjs       # 生成应用图标
   ├─ shot.py             # 截取窗口画面
   └─ verify.py           # 启动→吸附→收起 的端到端验证
```

## 重新构建

需要 Rust 1.77+、MSVC 生成工具、WebView2 运行时（Win10/11 自带）。

```bash
git clone https://github.com/qian488/SysPanel.git
cd SysPanel/src-tauri
cargo build --release
```

产物在 `src-tauri/target/release/panel.exe`。前端是静态资源，会被打进 exe，改完 `ui/` 直接重新编译即可。

想确认吸附行为是否正常，可以在仓库根目录运行（需要 Python 3）：

```bash
python tools/verify.py
```

它会记录窗口从启动到收起的每一步位置，并在停靠瞬间抓一张图。

## 添加主题

主题只是一组 CSS 变量。在 `ui/themes.js` 的 `THEMES` 里加一项：

```js
dusk: {
  id: "dusk",
  name: "暮色",
  vars: {
    "--panel-bg": "rgba(24, 27, 35, 0.94)",
    "--panel-border": "rgba(255, 255, 255, 0.07)",
    "--panel-shadow": "0 14px 34px rgba(0, 0, 0, 0.42)",
    "--panel-sheen": "rgba(255, 255, 255, 0.06)",
    "--text": "#eef1f6",
    "--text-2": "#a9b2c1",
    "--text-3": "#6f7889",
    "--track": "rgba(255, 255, 255, 0.09)",
    "--hover": "rgba(255, 255, 255, 0.08)",
    "--c-cpu": "#7c9ef0",
    "--c-gpu": "#9b8cf0",
    "--c-mem": "#5fc3a0",
    "--c-disk": "#e6ab63",
    "--c-net": "#68c0d4",
    "--c-live": "#5ec89f"
  }
}
```

然后调用 `PanelTheme.apply("dusk")` 即可整屏换肤，布局代码一行都不用动。
需要做主题切换 UI 时，遍历 `PanelTheme.list()` 生成按钮即可，选择结果会自动存进 localStorage。

## 已知限制

- **GPU** 依赖 `nvidia-smi`，目前只支持 NVIDIA 显卡；其他品牌会显示「未检测到可读取的 GPU」，界面不会报错。
- **CPU 温度** 在 Windows 上需要硬件传感器驱动（管理员权限），未做接入，界面不展示。
- 磁盘显示的是所有固定卷的合计值，不含移动硬盘（可移除设备被排除）。
- WebView2 的 `backdrop-filter` 采样不到桌面，面板用的是半透明底色而非真实毛玻璃。
- 吸附靠窗口自身移出屏幕实现。窗口移动时如果被系统的窗口管理（分组、对齐）打断，位置会以实际结果为准，吸附点可能有几个像素的偏差。
- 唤出有两条通道：窗口留下的 8px 区域（主通道）和后端对光标位置的轮询（兜底）。后者在某些受限会话（如无输入桌面的远程/服务环境）拿不到光标位置，此时只有主通道生效。

## 实现要点

吸附与隐藏的状态机在 `ui/app.js`：

- `settle()` — 拖动结束后判定该吸附到哪条边，判定和落位由 Rust 的 `dock_geometry` 一次算完（位置、尺寸、显示器取自同一时刻，避免竞态）
- `hideToEdge()` — 滑出屏幕，保留 8px 可交互区，并挂上边缘热区
- `reveal()` — 滑回吸附位置；若只是鼠标扫过没停留，1.1 秒后自动再收起
- `animateTo()` — 逐帧 `move_window` 做缓动滑出，注意 `dur=0` 必须直接落位（否则 `(now-t0)/0` 会算出 NaN 污染坐标）

Rust 侧 `main.rs` 用 `GetWindowRect` 而不是 Tauri 的 `outer_position/outer_size` 读取窗口矩形 —— 后者在窗口刚创建或刚移动时可能返回滞后值，会导致吸附边判定错误。

重复启动由 `tauri-plugin-single-instance` 拦截：第二次启动不再创建窗口，只向已有实例发一个 `panel://wake` 事件，把面板叫出来停留 4 秒。
