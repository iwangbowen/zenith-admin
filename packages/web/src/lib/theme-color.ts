/**
 * 主题色预设定义
 * 每种颜色包含浅色/深色模式下所需的 Semi Design 及自定义 CSS 变量
 * ThemeColor 为预设 key 或 #rrggbb 格式的自定义颜色
 */

export interface ColorVars {
  primary: string;
  hover: string;
  active: string;
  lightDefault: string;
  lightHover: string;
  lightActive: string;
  sidebarActive: string;
}

interface ThemeColorPreset {
  key: string;
  name: string;
  light: ColorVars;
  dark: ColorVars;
}

/** 默认主题色预设 key（列表首项），与 `defaultPreferences.themeColor` 保持一致 */
export { DEFAULT_THEME_COLOR } from '@zenith/shared/preferences';

type ToneTriple = readonly [primary: string, hover: string, active: string];

function buildColorVars([primary, hover, active]: ToneTriple, isDark: boolean): ColorVars {
  const rgb = hexToRgb(primary);
  const channels = rgb ? `${rgb.r},${rgb.g},${rgb.b}` : '37,99,235';
  return isDark
    ? {
        primary,
        hover,
        active,
        lightDefault: `rgba(${channels},0.15)`,
        lightHover: `rgba(${channels},0.20)`,
        lightActive: `rgba(${channels},0.25)`,
        sidebarActive: `rgba(${channels},0.25)`,
      }
    : {
        primary,
        hover,
        active,
        lightDefault: `rgba(${channels},0.10)`,
        lightHover: `rgba(${channels},0.15)`,
        lightActive: `rgba(${channels},0.20)`,
        sidebarActive: `rgba(${channels},0.10)`,
      };
}

function createPreset(key: string, name: string, light: ToneTriple, dark: ToneTriple): ThemeColorPreset {
  return { key, name, light: buildColorVars(light, false), dark: buildColorVars(dark, true) };
}

/**
 * 15 个现代企业级预设（与偏好抽屉每行 8 个 + 1 个自定义取色器刚好对齐为 2 整行）。
 * 浅色采用 Tailwind 600 / 700 / 800 色阶以保障白字对比度，深色采用 400 / 500 / 600 色阶避免荧光刺眼。
 */
export const THEME_COLOR_PRESETS: ThemeColorPreset[] = [
  createPreset('blue', '科技蓝', ['#2563eb', '#1d4ed8', '#1e40af'], ['#60a5fa', '#3b82f6', '#2563eb']),
  createPreset('cobalt', '深海蓝', ['#1d4ed8', '#1e40af', '#1e3a8a'], ['#93c5fd', '#60a5fa', '#3b82f6']),
  createPreset('sky', '天空蓝', ['#0284c7', '#0369a1', '#075985'], ['#38bdf8', '#0ea5e9', '#0284c7']),
  createPreset('cyan', '湖青', ['#0891b2', '#0e7490', '#155e75'], ['#22d3ee', '#06b6d4', '#0891b2']),
  createPreset('teal', '青碧', ['#0d9488', '#0f766e', '#115e59'], ['#2dd4bf', '#14b8a6', '#0d9488']),
  createPreset('emerald', '翡翠绿', ['#059669', '#047857', '#065f46'], ['#34d399', '#10b981', '#059669']),
  createPreset('indigo', '靛蓝', ['#4f46e5', '#4338ca', '#3730a3'], ['#818cf8', '#6366f1', '#4f46e5']),
  createPreset('violet', '极光紫', ['#7c3aed', '#6d28d9', '#5b21b6'], ['#a78bfa', '#8b5cf6', '#7c3aed']),
  createPreset('purple', '暮紫', ['#9333ea', '#7e22ce', '#6b21a8'], ['#c084fc', '#a855f7', '#9333ea']),
  createPreset('pink', '玫红', ['#db2777', '#be185d', '#9d174d'], ['#f472b6', '#ec4899', '#db2777']),
  createPreset('rose', '绯红', ['#e11d48', '#be123c', '#9f1239'], ['#fb7185', '#f43f5e', '#e11d48']),
  createPreset('red', '朱红', ['#dc2626', '#b91c1c', '#991b1b'], ['#f87171', '#ef4444', '#dc2626']),
  createPreset('orange', '暖橙', ['#ea580c', '#c2410c', '#9a3412'], ['#fb923c', '#f97316', '#ea580c']),
  createPreset('amber', '琥珀', ['#d97706', '#b45309', '#92400e'], ['#fbbf24', '#f59e0b', '#d97706']),
  createPreset('slate', '石墨', ['#475569', '#334155', '#1e293b'], ['#94a3b8', '#64748b', '#475569']),
];

/** 根据颜色 key 快速查找预设，找不到返回 null */
function getPreset(color: string): ThemeColorPreset | null {
  return THEME_COLOR_PRESETS.find((p) => p.key === color) ?? null;
}

// ─── 自定义颜色推导工具 ───────────────────────────────────────────────────────

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function hueToRgb(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToHex(h: number, s: number, l: number): string {
  const hh = h / 360;
  const ss = s / 100;
  const ll = l / 100;
  let r: number, g: number, b: number;
  if (ss === 0) {
    r = g = b = ll;
  } else {
    const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
    const p = 2 * ll - q;
    r = hueToRgb(p, q, hh + 1 / 3);
    g = hueToRgb(p, q, hh);
    b = hueToRgb(p, q, hh - 1 / 3);
  }
  const toHex = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rr:
        h = ((gg - bb) / d + (gg < bb ? 6 : 0)) / 6;
        break;
      case gg:
        h = ((bb - rr) / d + 2) / 6;
        break;
      case bb:
        h = ((rr - gg) / d + 4) / 6;
        break;
    }
  }
  return { h: h * 360, s: s * 100, l: l * 100 };
}

/** 从任意 hex 颜色推导出完整的 ColorVars */
function deriveColorVars(hex: string, isDark: boolean): ColorVars {
  const rgb = hexToRgb(hex);
  if (!rgb) {
    return {
      primary: hex,
      hover: hex,
      active: hex,
      lightDefault: 'rgba(0,0,0,0.10)',
      lightHover: 'rgba(0,0,0,0.15)',
      lightActive: 'rgba(0,0,0,0.20)',
      sidebarActive: 'rgba(0,0,0,0.10)',
    };
  }
  const { r, g, b } = rgb;
  const { h, s, l } = rgbToHsl(r, g, b);
  if (isDark) {
    const primary = hslToHex(h, s, Math.min(l + 15, 88));
    const hover = hslToHex(h, s, Math.min(l + 8, 82));
    return {
      primary,
      hover,
      active: hex,
      lightDefault: `rgba(${r},${g},${b},0.15)`,
      lightHover: `rgba(${r},${g},${b},0.20)`,
      lightActive: `rgba(${r},${g},${b},0.25)`,
      sidebarActive: `rgba(${r},${g},${b},0.25)`,
    };
  } else {
    const hover = hslToHex(h, s, Math.max(l - 9, 8));
    const active = hslToHex(h, s, Math.max(l - 18, 5));
    return {
      primary: hex,
      hover,
      active,
      lightDefault: `rgba(${r},${g},${b},0.10)`,
      lightHover: `rgba(${r},${g},${b},0.15)`,
      lightActive: `rgba(${r},${g},${b},0.20)`,
      sidebarActive: `rgba(${r},${g},${b},0.10)`,
    };
  }
}

export function getThemeColorVars(color: string, isDark: boolean): ColorVars {
  const preset = getPreset(color);
  if (preset) return isDark ? preset.dark : preset.light;
  return deriveColorVars(color, isDark);
}

/**
 * 将主题色应用到文档 CSS 变量
 * @param color 颜色 key
 * @param isDark 当前是否为深色模式
 */
export function applyThemeColor(color: string, isDark: boolean): void {
  const vars = getThemeColorVars(color, isDark);
  const root = document.documentElement;

  // 自定义语义变量
  // 同时设置 html 与 body，避免 body[theme-mode='dark'] 中的默认变量覆盖动态主题色。
  const customVars: [string, string][] = [
    ['--color-primary', vars.primary],
    ['--color-sidebar-active', vars.sidebarActive],
    ['--color-sidebar-text-active', isDark ? '#ffffff' : vars.primary],
  ];
  for (const [name, value] of customVars) {
    root.style.setProperty(name, value);
    document.body.style.setProperty(name, value);
  }

  // Semi Design CSS 变量覆盖
  // 同时设置 html 与 body，确保覆盖 Semi 在 body 上挂载的变量。
  const semiVars: [string, string][] = [
    ['--semi-color-primary', vars.primary],
    ['--semi-color-primary-hover', vars.hover],
    ['--semi-color-primary-active', vars.active],
    ['--semi-color-primary-light-default', vars.lightDefault],
    ['--semi-color-primary-light-hover', vars.lightHover],
    ['--semi-color-primary-light-active', vars.lightActive],
  ];
  for (const [name, value] of semiVars) {
    root.style.setProperty(name, value);
    document.body.style.setProperty(name, value);
  }
}
