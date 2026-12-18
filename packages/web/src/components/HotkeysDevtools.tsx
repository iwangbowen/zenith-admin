import { TanStackDevtools } from '@tanstack/react-devtools';
import { hotkeysDevtoolsPlugin } from '@tanstack/react-hotkeys-devtools';

/**
 * TanStack Hotkeys 开发调试面板。
 * 仅由 App.tsx 在开发环境且 URL 带 `?tanstack-devtools` 时动态 import；
 * 默认不挂载，生产构建中该分支被静态消除，不进入产物。
 */
export default function HotkeysDevtools() {
  return <TanStackDevtools plugins={[hotkeysDevtoolsPlugin()]} />;
}
