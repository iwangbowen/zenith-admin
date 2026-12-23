import { useState } from 'react';
import { Button, Toast, Tooltip } from '@douyinfe/semi-ui';
import { useCustomHotkeys, useHotkeyRecorder } from '@tanstack/react-hotkeys';
import { RotateCcw } from 'lucide-react';
import { usePreferences } from '@/hooks/usePreferences';
import type { AppHotkeyId } from '@/lib/app-hotkeys';

/** 修改快捷键：点击后进入录制态，按键生效；Esc 取消，Backspace/Delete 取消绑定。 */
export function HotkeyRecorderButton({ hotkeyId, disabled }: Readonly<{ hotkeyId: AppHotkeyId; disabled?: boolean }>) {
  const { canEditHotkeys } = usePreferences();
  const { setCustomHotkey, findConflicts } = useCustomHotkeys();
  const [rejectHint, setRejectHint] = useState<string | null>(null);
  const blocked = Boolean(disabled) || !canEditHotkeys;

  const recorder = useHotkeyRecorder({
    validate: (recorded, context) => {
      const conflicts = findConflicts(hotkeyId, recorded, context);
      if (conflicts.length === 0) return true;
      return `与「${conflicts.map((item) => item.meta?.name ?? item.id).join('、')}」冲突`;
    },
    onReject: (rejection) => {
      if (rejection.reason === 'conflict') {
        setRejectHint(rejection.message ?? '快捷键已被占用');
        Toast.warning(rejection.message ?? '该快捷键已被占用');
      } else if (rejection.reason === 'validation') {
        setRejectHint(rejection.message ?? '快捷键不可用');
        Toast.warning(rejection.message ?? '该快捷键不可用');
      } else if (
        rejection.reason === 'whitespace' ||
        rejection.reason === 'alt-graph' ||
        rejection.reason === 'missing-code'
      ) {
        setRejectHint('请按下包含修饰键的有效快捷键');
      }
    },
    onRecord: (recorded, context) => {
      setRejectHint(null);
      const conflicts = setCustomHotkey(hotkeyId, recorded, context);
      if (conflicts.length) {
        const message = `与「${conflicts.map((item) => item.meta?.name ?? item.id).join('、')}」冲突`;
        setRejectHint(message);
        Toast.warning(message);
      } else {
        Toast.success('快捷键已更新');
      }
    },
    onClear: () => {
      setRejectHint(null);
      setCustomHotkey(hotkeyId, null);
      Toast.info('已取消绑定');
    },
  });

  if (recorder.isRecording) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Button size="small" type="primary" theme="light" onClick={() => recorder.cancelRecording()}>
          请按键…（Esc 取消）
        </Button>
      </span>
    );
  }

  return (
    <Tooltip content={rejectHint ?? '点击后按下新的快捷键；Esc 取消，Backspace/Delete 取消绑定'}>
      <Button
        size="small"
        theme="borderless"
        type="tertiary"
        disabled={blocked}
        onClick={() => {
          setRejectHint(null);
          recorder.startRecording();
        }}
      >
        修改
      </Button>
    </Tooltip>
  );
}

/** 恢复单项默认快捷键。 */
export function HotkeyResetButton({ hotkeyId, hotkeyName }: Readonly<{ hotkeyId: AppHotkeyId; hotkeyName?: string }>) {
  const { canEditHotkeys, customHotkeys } = usePreferences();
  const { resetCustomHotkey } = useCustomHotkeys();
  const customized = Object.prototype.hasOwnProperty.call(customHotkeys, hotkeyId);
  if (!customized) return null;
  return (
    <Tooltip content="恢复默认">
      <Button
        size="small"
        theme="borderless"
        type="tertiary"
        icon={<RotateCcw size={12} />}
        aria-label={`恢复默认快捷键：${hotkeyName ?? hotkeyId}`}
        disabled={!canEditHotkeys}
        onClick={() => resetCustomHotkey(hotkeyId)}
      />
    </Tooltip>
  );
}

/** 重置全部自定义快捷键（由使用方确认后调用）。 */
export function useResetAllCustomHotkeys() {
  const { resetCustomHotkeys } = useCustomHotkeys();
  return resetCustomHotkeys;
}
