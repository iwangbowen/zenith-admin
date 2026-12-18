import { useMemo } from 'react';
import { useAppHotkeyList, useFormatForDisplay } from '@tanstack/react-hotkeys';
import { Divider } from '@douyinfe/semi-ui';
import { Keyboard } from 'lucide-react';
import { AppModal } from '@/components/AppModal';

interface CheatSheetItem {
  readonly keys: string;
  readonly desc: string;
  readonly unavailable?: boolean;
}

// 快捷键说明 Modal：键盘快捷键来自应用注册表，静态条目只补充鼠标 / 输入框交互
export function ShortcutsModal({
  shortcutsVisible,
  setShortcutsVisible,
}: Readonly<{
  shortcutsVisible: boolean;
  setShortcutsVisible: (visible: boolean) => void;
}>) {
  const hotkeys = useAppHotkeyList();
  const formatForDisplay = useFormatForDisplay();

  const groups = useMemo(() => {
    const map = new Map<string, CheatSheetItem[]>();
    const add = (group: string, item: CheatSheetItem) => {
      const list = map.get(group);
      if (list) list.push(item);
      else map.set(group, [item]);
    };

    for (const { appHotkey, status } of hotkeys) {
      if (!appHotkey.hotkey) continue;
      add(appHotkey.meta?.group ?? '其他', {
        keys: formatForDisplay(appHotkey.hotkey),
        desc: appHotkey.meta?.name ?? appHotkey.id,
        unavailable: status === 'disabled' || status === 'suspended',
      });
    }

    if (map.has('多标签页')) {
      add('多标签页', { keys: '中键单击', desc: '关闭当前标签页' });
      add('多标签页', { keys: '右键', desc: '打开标签页上下文菜单' });
    }
    add('AI 聊天', { keys: 'Enter', desc: '发送消息' });
    add('AI 聊天', { keys: 'Shift+Enter', desc: '换行' });

    return [...map.entries()];
  }, [formatForDisplay, hotkeys]);

  return (
    <AppModal
      title={<span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Keyboard size={16} />快捷键</span>}
      visible={shortcutsVisible}
      onCancel={() => setShortcutsVisible(false)}
      footer={null}
      width={560}
    >
      <div style={{ maxHeight: '68vh', overflowY: 'auto' }}>
        {groups.map(([group, items], index, arr) => (
          <div key={group}>
            <Divider align="left" style={{ margin: '0 0 8px', fontSize: 11, color: 'var(--semi-color-text-2)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{group}</Divider>
            <div className="auto-grid" style={{ ['--auto-grid-min' as string]: '240px', ['--auto-grid-cols' as string]: 2, ['--auto-grid-row-gap' as string]: '2px', marginBottom: index < arr.length - 1 ? 12 : 0 }}>
              {items.map(({ keys, desc, unavailable }) => (
                <div key={`${group}:${desc}:${keys}`} title={unavailable ? '当前不可用（快捷键已关闭或作用域未激活）' : undefined} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', opacity: unavailable ? 0.5 : 1 }}>
                  <span style={{ color: 'var(--semi-color-text-1)', fontSize: 12, marginRight: 8 }}>{desc}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                    <kbd style={{ display: 'inline-flex', alignItems: 'center', padding: '1px 5px', background: 'var(--surface-card)', border: '1px solid var(--semi-color-border)', borderRadius: 'var(--semi-border-radius-small)', fontSize: 11, fontFamily: 'inherit', color: 'var(--semi-color-text-0)', boxShadow: '0 1px 0 var(--semi-color-border)', whiteSpace: 'nowrap' }}>{keys}</kbd>
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </AppModal>
  );
}
