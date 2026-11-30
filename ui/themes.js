/**
 * 主题注册表
 * ------------------------------------------------------------------
 * 每个主题就是一组 CSS 变量。要新增主题，只需往 PANEL_THEMES 里加一项，
 * 然后调用 PanelTheme.apply("<id>")，界面会整体换肤，无需改动任何布局代码。
 *
 * 新增示例（暗色）：
 *   dusk: {
 *     id: "dusk", name: "暮色",
 *     vars: {
 *       "--panel-bg": "rgba(24, 27, 35, 0.94)",
 *       "--panel-border": "rgba(255, 255, 255, 0.07)",
 *       "--panel-shadow": "0 14px 34px rgba(0,0,0,0.42)",
 *       "--text": "#eef1f6", "--text-2": "#a9b2c1", "--text-3": "#6f7889",
 *       "--track": "rgba(255,255,255,0.08)", ...
 *     }
 *   }
 */
(function () {
  const THEMES = {
    mist: {
      id: "mist",
      name: "雾光",
      vars: {
        "--panel-bg": "rgba(250, 251, 253, 0.95)",
        "--panel-border": "rgba(17, 24, 39, 0.07)",
        "--panel-shadow": "0 14px 34px rgba(21, 30, 50, 0.14), 0 3px 10px rgba(21, 30, 50, 0.07)",
        "--panel-sheen": "rgba(255, 255, 255, 0.55)",

        "--text": "#1b2330",
        "--text-2": "#5f6878",
        "--text-3": "#9aa3b3",
        "--track": "rgba(20, 28, 44, 0.07)",
        "--hover": "rgba(20, 28, 44, 0.06)",

        "--c-cpu": "#7c9ef0",
        "--c-gpu": "#9b8cf0",
        "--c-mem": "#5fc3a0",
        "--c-disk": "#e6ab63",
        "--c-net": "#68c0d4",
        "--c-live": "#5ec89f"
      }
    }
  };

  const DEFAULT_THEME = "mist";
  const STORAGE_KEY = "panel.theme";

  function list() {
    return Object.values(THEMES);
  }

  function apply(id) {
    const theme = THEMES[id] || THEMES[DEFAULT_THEME];
    const root = document.documentElement;
    for (const [k, v] of Object.entries(theme.vars)) {
      root.style.setProperty(k, v);
    }
    root.dataset.theme = theme.id;
    try {
      localStorage.setItem(STORAGE_KEY, theme.id);
    } catch (_) {}
    return theme;
  }

  function current() {
    let id = DEFAULT_THEME;
    try {
      id = localStorage.getItem(STORAGE_KEY) || DEFAULT_THEME;
    } catch (_) {}
    return apply(id);
  }

  window.PANEL_THEMES = THEMES;
  window.PanelTheme = { list, apply, current, DEFAULT_THEME };

  // 尽早应用，避免首帧闪白
  apply(DEFAULT_THEME);
})();
