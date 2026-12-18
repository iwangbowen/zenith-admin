import { useAppHotkeys, useHotkeys } from '@tanstack/react-hotkeys';

/** 流程仿真播放控制快捷键（在 workflow-simulation 作用域内注册，输入态与按钮保留自身按键） */
export default function WorkflowSimulationHotkeys({
  enabled,
  onPrev,
  onNext,
  onTogglePlay,
}: Readonly<{ enabled: boolean; onPrev: () => void; onNext: () => void; onTogglePlay: () => void }>) {
  const appHotkeys = useAppHotkeys();
  useHotkeys(
    [
      { hotkey: appHotkeys['workflowSimulation.prev'], callback: onPrev },
      { hotkey: appHotkeys['workflowSimulation.next'], callback: onNext },
      { hotkey: appHotkeys['workflowSimulation.togglePlay'], callback: onTogglePlay },
    ],
    { enabled },
  );
  return null;
}
