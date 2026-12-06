import type { ITheme } from '@xterm/xterm';
import type { editor } from 'monaco-editor';

/**
 * 终端 / 编辑器统一配色调色板。
 * 一套调色板同时驱动 xterm（{@link toXtermTheme}）与 Monaco（{@link toMonacoTheme}），
 * 保证终端与文件编辑器视觉一致。
 *
 * 精选 12 套暗色 + 8 套亮色主题（2 列卡片排布整行对齐），
 * 全部按 WCAG 对比度校准：正文 >= 5:1、6 种主 ANSI 语义色 >= 3.5:1、
 * 暗色 brightBlack（注释/提示）>= 2.8:1、亮色 black/white/brightWhite 在浅底均清晰可读。
 */
export interface TerminalThemeDef {
  id: string;
  name: string;
  type: 'dark' | 'light';
  background: string;
  foreground: string;
  cursor: string;
  selection: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export const DEFAULT_DARK_THEME_ID = 'catppuccin-mocha';
export const DEFAULT_LIGHT_THEME_ID = 'vscode-light';

export const DEFAULT_FONT_FAMILY =
  '"Cascadia Code", "JetBrains Mono", Menlo, Monaco, "Courier New", monospace';

/** 可选等宽字体预设 */
export const FONT_FAMILY_PRESETS: ReadonlyArray<{ label: string; value: string }> = [
  { label: 'Cascadia Code', value: '"Cascadia Code", "JetBrains Mono", Menlo, Monaco, "Courier New", monospace' },
  { label: 'JetBrains Mono', value: '"JetBrains Mono", "Cascadia Code", Menlo, Monaco, monospace' },
  { label: 'Fira Code', value: '"Fira Code", "Cascadia Code", Menlo, Monaco, monospace' },
  { label: 'Source Code Pro', value: '"Source Code Pro", Menlo, Monaco, monospace' },
  { label: 'Consolas', value: 'Consolas, "Courier New", monospace' },
  { label: 'Menlo / Monaco', value: 'Menlo, Monaco, "Courier New", monospace' },
  { label: '系统等宽', value: 'ui-monospace, SFMono-Regular, "Courier New", monospace' },
];

export const TERMINAL_THEMES: readonly TerminalThemeDef[] = [
  // ---------- 暗色（12 套） ----------
  {
    id: 'catppuccin-mocha', name: 'Catppuccin Mocha', type: 'dark',
    background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', selection: '#45475a',
    black: '#45475a', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af',
    blue: '#89b4fa', magenta: '#cba6f7', cyan: '#94e2d5', white: '#bac2de',
    brightBlack: '#6c7086', brightRed: '#f5a0b8', brightGreen: '#b8ebb3', brightYellow: '#fcebc4',
    brightBlue: '#a3c6fc', brightMagenta: '#d8bbf9', brightCyan: '#aae9df', brightWhite: '#e6ecff',
  },
  {
    id: 'vscode-dark', name: 'VS Code Dark+', type: 'dark',
    background: '#1e1e1e', foreground: '#d4d4d4', cursor: '#aeafad', selection: '#264f78',
    black: '#333333', red: '#f14c4c', green: '#23d18b', yellow: '#e5e510',
    blue: '#3b8eea', magenta: '#d670d6', cyan: '#29b8db', white: '#cccccc',
    brightBlack: '#767676', brightRed: '#f67474', brightGreen: '#4ce0a3', brightYellow: '#f5f562',
    brightBlue: '#64a8f4', brightMagenta: '#e394e3', brightCyan: '#58cbe7', brightWhite: '#ffffff',
  },
  {
    id: 'github-dark', name: 'GitHub Dark', type: 'dark',
    background: '#0d1117', foreground: '#e6edf3', cursor: '#58a6ff', selection: '#1f3a5f',
    black: '#484f58', red: '#ff7b72', green: '#3fb950', yellow: '#d29922',
    blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
    brightBlack: '#6e7681', brightRed: '#ffa198', brightGreen: '#56d364', brightYellow: '#e3b341',
    brightBlue: '#79c0ff', brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc',
  },
  {
    id: 'tokyo-night', name: 'Tokyo Night', type: 'dark',
    background: '#1a1b26', foreground: '#c0caf5', cursor: '#c0caf5', selection: '#33467c',
    black: '#32344a', red: '#f7768e', green: '#9ece6a', yellow: '#e0af68',
    blue: '#7aa2f7', magenta: '#bb9af7', cyan: '#7dcfff', white: '#a9b1d6',
    brightBlack: '#5a6491', brightRed: '#ff8ea3', brightGreen: '#b3de85', brightYellow: '#ebc182',
    brightBlue: '#95b6fa', brightMagenta: '#ccb1fa', brightCyan: '#9adaff', brightWhite: '#dce4ff',
  },
  {
    id: 'one-dark', name: 'One Dark', type: 'dark',
    background: '#282c34', foreground: '#abb2bf', cursor: '#528bff', selection: '#3e4451',
    black: '#3f4451', red: '#e06c75', green: '#98c379', yellow: '#e5c07b',
    blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#abb2bf',
    brightBlack: '#6e7687', brightRed: '#ec8991', brightGreen: '#afd495', brightYellow: '#efd097',
    brightBlue: '#82c1f4', brightMagenta: '#d595e6', brightCyan: '#76c7d1', brightWhite: '#e6eaf2',
  },
  {
    id: 'dracula', name: 'Dracula', type: 'dark',
    background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', selection: '#44475a',
    black: '#343746', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
    blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
    brightBlack: '#6c7cb0', brightRed: '#ff7777', brightGreen: '#74fc96', brightYellow: '#f7fcab',
    brightBlue: '#d6acff', brightMagenta: '#ff96d3', brightCyan: '#a8effe', brightWhite: '#ffffff',
  },
  {
    id: 'nord', name: 'Nord', type: 'dark',
    background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selection: '#434c5e',
    black: '#3b4252', red: '#d0717a', green: '#a3be8c', yellow: '#ebcb8b',
    blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
    brightBlack: '#707e99', brightRed: '#de8790', brightGreen: '#b5cca2', brightYellow: '#f1d8a5',
    brightBlue: '#9ab6d2', brightMagenta: '#c7a4c0', brightCyan: '#9dd0df', brightWhite: '#eceff4',
  },
  {
    id: 'gruvbox-dark', name: 'Gruvbox Dark', type: 'dark',
    background: '#282828', foreground: '#ebdbb2', cursor: '#ebdbb2', selection: '#504945',
    black: '#3c3836', red: '#e04c3e', green: '#a9b635', yellow: '#e5ad2e',
    blue: '#7daea3', magenta: '#d3869b', cyan: '#8ec07c', white: '#d5c4a1',
    brightBlack: '#928374', brightRed: '#fb5e4a', brightGreen: '#c4cb3a', brightYellow: '#fac445',
    brightBlue: '#96c2b8', brightMagenta: '#e09eb0', brightCyan: '#a6d297', brightWhite: '#fbf1c7',
  },
  {
    id: 'everforest-dark', name: 'Everforest Dark', type: 'dark',
    background: '#2d353b', foreground: '#d3c6aa', cursor: '#d3c6aa', selection: '#475258',
    black: '#475258', red: '#e67e80', green: '#a7c080', yellow: '#dbbc7f',
    blue: '#7fbbb3', magenta: '#d699b6', cyan: '#83c092', white: '#d3c6aa',
    brightBlack: '#859289', brightRed: '#ee9597', brightGreen: '#b9ce97', brightYellow: '#e5cb98',
    brightBlue: '#96cac3', brightMagenta: '#e1aec6', brightCyan: '#99cea6', brightWhite: '#e6ddc7',
  },
  {
    id: 'rose-pine', name: 'Rosé Pine', type: 'dark',
    background: '#191724', foreground: '#e0def4', cursor: '#e0def4', selection: '#403d52',
    black: '#26233a', red: '#eb6f92', green: '#569fb8', yellow: '#f6c177',
    blue: '#9ccfd8', magenta: '#c4a7e7', cyan: '#ebbcba', white: '#e0def4',
    brightBlack: '#7e7a99', brightRed: '#f18ba8', brightGreen: '#75b7ce', brightYellow: '#f8d094',
    brightBlue: '#b4dce3', brightMagenta: '#d4bcef', brightCyan: '#f2cecc', brightWhite: '#f4f2ff',
  },
  {
    id: 'monokai-pro', name: 'Monokai Pro', type: 'dark',
    background: '#2d2a2e', foreground: '#fcfcfa', cursor: '#fcfcfa', selection: '#49464e',
    black: '#403e41', red: '#ff6188', green: '#a9dc76', yellow: '#ffd866',
    blue: '#78dce8', magenta: '#ab9df2', cyan: '#78e8c6', white: '#fcfcfa',
    brightBlack: '#827f85', brightRed: '#ff82a1', brightGreen: '#bce693', brightYellow: '#ffe28a',
    brightBlue: '#96e5ef', brightMagenta: '#bfb4f6', brightCyan: '#98f0d5', brightWhite: '#ffffff',
  },
  {
    id: 'vesper', name: 'Vesper', type: 'dark',
    background: '#101010', foreground: '#e0e0e0', cursor: '#ffc799', selection: '#2c2c2c',
    black: '#282828', red: '#ff8080', green: '#99ffe4', yellow: '#ffc799',
    blue: '#82aaff', magenta: '#d4a6ff', cyan: '#79e4f2', white: '#d4d4d4',
    brightBlack: '#737373', brightRed: '#ff9e9e', brightGreen: '#b8ffec', brightYellow: '#ffd7b5',
    brightBlue: '#a3c1ff', brightMagenta: '#e2c2ff', brightCyan: '#9cedf7', brightWhite: '#ffffff',
  },

  // ---------- 亮色（8 套） ----------
  {
    id: 'vscode-light', name: 'VS Code Light', type: 'light',
    background: '#ffffff', foreground: '#383a42', cursor: '#24292f', selection: '#add6ff',
    black: '#24292f', red: '#cd3131', green: '#008000', yellow: '#9a6700',
    blue: '#0451a5', magenta: '#a626a4', cyan: '#0582a1', white: '#57606a',
    brightBlack: '#6e7781', brightRed: '#d93838', brightGreen: '#0a8f29', brightYellow: '#ad7400',
    brightBlue: '#0969da', brightMagenta: '#bc2eb8', brightCyan: '#0694b8', brightWhite: '#4b5563',
  },
  {
    id: 'github-light', name: 'GitHub Light', type: 'light',
    background: '#ffffff', foreground: '#24292f', cursor: '#0969da', selection: '#b6e3ff',
    black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#9a6700',
    blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#57606a',
    brightBlack: '#6e7781', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#7d4e00',
    brightBlue: '#1a7fe8', brightMagenta: '#6639ba', brightCyan: '#1f8a92', brightWhite: '#424a53',
  },
  {
    id: 'catppuccin-latte', name: 'Catppuccin Latte', type: 'light',
    background: '#eff1f5', foreground: '#4c4f69', cursor: '#dc8a78', selection: '#ccd0da',
    black: '#4c4f69', red: '#d20f39', green: '#2d8a22', yellow: '#a86400',
    blue: '#1e66f5', magenta: '#a836a0', cyan: '#147d83', white: '#5c5f77',
    brightBlack: '#6c6f85', brightRed: '#e01e47', brightGreen: '#2c8221', brightYellow: '#9e5d00',
    brightBlue: '#3074f7', brightMagenta: '#b03aa8', brightCyan: '#137c82', brightWhite: '#4c4f69',
  },
  {
    id: 'one-light', name: 'One Light', type: 'light',
    background: '#fafafa', foreground: '#383a42', cursor: '#526fff', selection: '#e0e3eb',
    black: '#383a42', red: '#d93829', green: '#3c853b', yellow: '#9f6c00',
    blue: '#316be8', magenta: '#a626a4', cyan: '#0177a8', white: '#5c616a',
    brightBlack: '#696c77', brightRed: '#e45649', brightGreen: '#469445', brightYellow: '#b47a00',
    brightBlue: '#4078f2', brightMagenta: '#b934b7', brightCyan: '#0184bc', brightWhite: '#4a4e57',
  },
  {
    id: 'tokyo-day', name: 'Tokyo Night Day', type: 'light',
    background: '#e9ebf0', foreground: '#343b58', cursor: '#2e7de9', selection: '#c4cce6',
    black: '#343b58', red: '#d62458', green: '#486b2b', yellow: '#8c6122',
    blue: '#266cd1', magenta: '#7847bd', cyan: '#006a8e', white: '#565a6e',
    brightBlack: '#6172b0', brightRed: '#db2b5e', brightGreen: '#557d34', brightYellow: '#9e6e28',
    brightBlue: '#2570db', brightMagenta: '#8b57d6', brightCyan: '#007aa3', brightWhite: '#414868',
  },
  {
    id: 'solarized-light', name: 'Solarized Light', type: 'light',
    background: '#fdf6e3', foreground: '#52666d', cursor: '#52666d', selection: '#e6dfc8',
    black: '#073642', red: '#cb2f2c', green: '#647500', yellow: '#946e00',
    blue: '#1f77b5', magenta: '#be2d73', cyan: '#1d827a', white: '#586e75',
    brightBlack: '#657b83', brightRed: '#cb4b16', brightGreen: '#758800', brightYellow: '#9b7400',
    brightBlue: '#2281c4', brightMagenta: '#6c71c4', brightCyan: '#208a82', brightWhite: '#46585e',
  },
  {
    id: 'gruvbox-light', name: 'Gruvbox Light', type: 'light',
    background: '#fbf1c7', foreground: '#3c3836', cursor: '#3c3836', selection: '#dfd0a8',
    black: '#3c3836', red: '#b81f18', green: '#6e700c', yellow: '#9e6d0d',
    blue: '#2f6d70', magenta: '#96496e', cyan: '#45784c', white: '#504945',
    brightBlack: '#665c54', brightRed: '#cc241d', brightGreen: '#7e8010', brightYellow: '#a16e0e',
    brightBlue: '#3b7e82', brightMagenta: '#ab5880', brightCyan: '#538c5b', brightWhite: '#3c3836',
  },
  {
    id: 'rose-pine-dawn', name: 'Rosé Pine Dawn', type: 'light',
    background: '#faf4ed', foreground: '#575279', cursor: '#575279', selection: '#e4ddd9',
    black: '#575279', red: '#b44c68', green: '#286983', yellow: '#a6650c',
    blue: '#3d7985', magenta: '#7d629c', cyan: '#ad5855', white: '#696488',
    brightBlack: '#797593', brightRed: '#c75c79', brightGreen: '#327b99', brightYellow: '#a8670e',
    brightBlue: '#4b8b97', brightMagenta: '#856ea3', brightCyan: '#b65e5b', brightWhite: '#575279',
  },
];

export const DARK_THEMES = TERMINAL_THEMES.filter((t) => t.type === 'dark');
export const LIGHT_THEMES = TERMINAL_THEMES.filter((t) => t.type === 'light');

export function getThemeById(id: string | undefined): TerminalThemeDef | undefined {
  return TERMINAL_THEMES.find((t) => t.id === id);
}

/** 按 id 解析主题，找不到时回退到对应明暗模式的默认主题。 */
export function resolveTheme(id: string | undefined, type: 'dark' | 'light'): TerminalThemeDef {
  return (
    getThemeById(id) ??
    getThemeById(type === 'dark' ? DEFAULT_DARK_THEME_ID : DEFAULT_LIGHT_THEME_ID) ??
    TERMINAL_THEMES[0]
  );
}

/** 调色板 → xterm ITheme */
export function toXtermTheme(t: TerminalThemeDef): ITheme {
  return {
    background: t.background,
    foreground: t.foreground,
    cursor: t.cursor,
    cursorAccent: t.background,
    selectionBackground: t.selection,
    black: t.black,
    red: t.red,
    green: t.green,
    yellow: t.yellow,
    blue: t.blue,
    magenta: t.magenta,
    cyan: t.cyan,
    white: t.white,
    brightBlack: t.brightBlack,
    brightRed: t.brightRed,
    brightGreen: t.brightGreen,
    brightYellow: t.brightYellow,
    brightBlue: t.brightBlue,
    brightMagenta: t.brightMagenta,
    brightCyan: t.brightCyan,
    brightWhite: t.brightWhite,
  };
}

const strip = (hex: string): string => hex.replace('#', '');

/** Monaco 注册主题时使用的唯一名称 */
export function monacoThemeName(t: TerminalThemeDef): string {
  return `zenith-term-${t.id}`;
}

/**
 * 调色板 → Monaco 主题数据。
 * 背景/前景/光标/选区与终端完全一致，语法高亮 token 用调色板做近似映射。
 */
export function toMonacoTheme(t: TerminalThemeDef): editor.IStandaloneThemeData {
  const base: editor.BuiltinTheme = t.type === 'dark' ? 'vs-dark' : 'vs';
  const subtleGuide = t.type === 'dark' ? '#ffffff18' : '#00000018';
  const subtleHighlight = t.type === 'dark' ? '#ffffff08' : '#00000006';
  return {
    base,
    inherit: true,
    rules: [
      { token: '', foreground: strip(t.foreground), background: strip(t.background) },
      { token: 'comment', foreground: strip(t.brightBlack), fontStyle: 'italic' },
      { token: 'keyword', foreground: strip(t.magenta) },
      { token: 'string', foreground: strip(t.green) },
      { token: 'number', foreground: strip(t.yellow) },
      { token: 'regexp', foreground: strip(t.cyan) },
      { token: 'type', foreground: strip(t.cyan) },
      { token: 'type.identifier', foreground: strip(t.cyan) },
      { token: 'function', foreground: strip(t.blue) },
      { token: 'variable', foreground: strip(t.foreground) },
      { token: 'variable.predefined', foreground: strip(t.red) },
      { token: 'constant', foreground: strip(t.yellow) },
      { token: 'operator', foreground: strip(t.cyan) },
      { token: 'delimiter', foreground: strip(t.foreground) },
      { token: 'tag', foreground: strip(t.red) },
      { token: 'attribute.name', foreground: strip(t.yellow) },
      { token: 'attribute.value', foreground: strip(t.green) },
      { token: 'key', foreground: strip(t.blue) },
    ],
    colors: {
      'editor.background': t.background,
      'editor.foreground': t.foreground,
      'editorCursor.foreground': t.cursor,
      'editor.selectionBackground': t.selection,
      'editor.selectionHighlightBackground': t.selection,
      'editor.lineHighlightBackground': subtleHighlight,
      'editorLineNumber.foreground': t.brightBlack,
      'editorLineNumber.activeForeground': t.foreground,
      'editorIndentGuide.background': subtleGuide,
      'editorWhitespace.foreground': subtleGuide,
      'editorWidget.background': t.background,
      'editorWidget.foreground': t.foreground,
      'editorSuggestWidget.background': t.background,
      'input.background': t.background,
      'dropdown.background': t.background,
    },
  };
}
