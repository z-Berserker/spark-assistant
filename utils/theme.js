/**
 * 主题管理模块
 * ------------------------------------------------------------
 * · 主题配色定义在 style/themes.css 的 [data-theme="xxx"] 中
 * · 本文件只负责：读取偏好 → 写 <html data-theme> → 记忆到 localStorage
 * · 新增主题：在 THEMES 里加一项，并在 themes.css 补一个同名块即可
 */

export const THEMES = [
  { id: "spark", name: "星火蓝", desc: "明亮清爽 · 默认主题", swatch: ["#edf1f8", "#3b7cff"] },
  { id: "mecha", name: "机甲橙", desc: "深空钢灰 · 硬朗机械", swatch: ["#0c0f14", "#ffb020"] },
  { id: "aurora", name: "极光夜", desc: "深邃夜幕 · 青紫霓虹", swatch: ["#070b1a", "#5eead4"] },
  { id: "paper", name: "护眼纸", desc: "低饱和暖调 · 久看不累", swatch: ["#edf0e6", "#2f8f6a"] },
];

const STORAGE_KEY = "xh-theme";
const DEFAULT_THEME = "spark";

const isValidTheme = (id) => THEMES.some((t) => t.id === id);

/** 读取用户应使用的主题：优先本地记忆，其次跟随系统深浅色 */
export const getTheme = () => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isValidTheme(saved)) return saved;
  } catch (e) {
    /* 隐私模式下 localStorage 可能不可用，忽略 */
  }
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return prefersDark ? "aurora" : DEFAULT_THEME;
};

/** 应用主题并同步按钮选中态 */
export const applyTheme = (id) => {
  const themeId = isValidTheme(id) ? id : DEFAULT_THEME;
  document.documentElement.setAttribute("data-theme", themeId);
  try {
    localStorage.setItem(STORAGE_KEY, themeId);
  } catch (e) {
    /* ignore */
  }
  document.querySelectorAll(".theme-option").forEach((btn) => {
    btn.setAttribute("aria-checked", String(btn.dataset.themeId === themeId));
  });
  const label = document.getElementById("themeLabel");
  const theme = THEMES.find((t) => t.id === themeId);
  if (label && theme) label.textContent = theme.name;
  return themeId;
};

/** 初始化主题切换器（渲染菜单 + 绑定事件） */
export const initTheme = () => {
  const toggleBtn = document.getElementById("themeToggle");
  const menu = document.getElementById("themeMenu");
  if (!toggleBtn || !menu) return;

  menu.innerHTML = THEMES.map(
    (t) => `
      <button
        class="theme-option"
        type="button"
        role="radio"
        aria-checked="false"
        data-theme-id="${t.id}"
      >
        <span class="theme-swatch" style="background: linear-gradient(135deg, ${t.swatch[0]} 46%, ${t.swatch[1]} 54%);"></span>
        <span class="theme-info">
          <span class="theme-name">${t.name}</span>
          <span class="theme-desc">${t.desc}</span>
        </span>
      </button>
    `
  ).join("");

  applyTheme(getTheme());

  const setMenuOpen = (open) => {
    menu.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", String(open));
  };

  toggleBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    setMenuOpen(menu.hidden);
  });

  menu.addEventListener("click", (event) => {
    const option = event.target.closest(".theme-option");
    if (!option) return;
    applyTheme(option.dataset.themeId);
    setMenuOpen(false);
    toggleBtn.focus();
  });

  // 点击菜单外部 / 按 Esc 关闭
  document.addEventListener("click", (event) => {
    if (!menu.hidden && !event.target.closest(".theme-wrap")) setMenuOpen(false);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      setMenuOpen(false);
      toggleBtn.focus();
    }
  });
};