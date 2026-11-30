import { loader } from '@monaco-editor/react';

// 编辑器按需从 CDN 加载，版本与项目安装的 monaco-editor 保持一致。
loader.config({ paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.58.0/min/vs' } });

export { default, type OnMount } from '@monaco-editor/react';
