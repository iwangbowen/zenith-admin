import { useMemo, useState } from 'react';
import { useAppHotkeyList, useCustomHotkeys, useFormatForDisplay } from '@tanstack/react-hotkeys';
import { Button, Divider, Input, Switch, Tag } from '@douyinfe/semi-ui';
import { Keyboard, RotateCcw, Search } from 'lucide-react';
import { preferenceDefinitionMap } from '@zenith/shared/preferences';
import { AppModal } from '@/components/AppModal';
import { HotkeyRecorderButton, HotkeyResetButton } from '@/components/hotkeys/HotkeyBindingControls';
import { usePreferences } from '@/hooks/usePreferences';

interface CheatSheetItem {
  readonly keys: string;
  readonly desc: string;
  readonly hotkeyId?: Parameters<typeof HotkeyRecorderButton>[0]['hotkeyId'];
  readonly customized?: boolean;
  readonly static?: boolean;
}

const characterShortcuts = preferenceDefinitionMap.enableCharacterShortcuts;

// 快捷键说明 Modal：键盘快捷键来自应用注册表，可搜索并直接录制 / 重置；静态条目只补充鼠标 / 输入框交互
export function ShortcutsModal({
  shortcutsVisible,
  setShortcutsVisible,
}: Readonly<{
  shortcutsVisible: boolean;
  setShortcutsVisible: (visible: boolean) => void;
}>) {
  const hotkeys = useAppHotkeyList();
  const formatForDisplay = useFormatForDisplay();
  const { preferences, setPreferences, canEditPreference, canEditHotkeys, customHotkeys } = usePreferences();
  const { resetCustomHotkeys } = useCustomHotkeys();
  const [query, setQuery] = useState('');

  const groups = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const matched = (...values: string[]) => !keyword || values.some((value) => value.toLowerCase().includes(keyword));
    const map = new Map<string, CheatSheetItem[]>();
    const add = (group: string, item: CheatSheetItem) => {
      if (!matched(item.desc, item.keys, group, item.hotkeyId ?? '')) return;
      const list = map.get(group);
      if (list) list.push(item);
      else map.set(group, [item]);
    };

    for (const { appHotkey } of hotkeys) {
      const binding = appHotkey.hotkey;
      const group = appHotkey.meta?.group ?? '其他';
      const desc = appHotkey.meta?.name ?? appHotkey.id;
      const keys = binding ? formatForDisplay(binding) : '未绑定';
      add(group, {
        keys,
        desc,
        hotkeyId: appHotkey.id as CheatSheetItem['hotkeyId'],
        customized: Object.prototype.hasOwnProperty.call(customHotkeys, appHotkey.id),
      });
    }

    if (map.has('多标签页') || matched('中键单击右键标签页')) {
      add('多标签页', { keys: '中键单击', desc: '关闭当前标签页', static: true });
      add('多标签页', { keys: '右键', desc: '打开标签页上下文菜单', static: true });
    }
    add('AI 聊天', { keys: 'Enter', desc: '发送消息', static: true });
    add('AI 聊天', { keys: 'Shift+Enter', desc: '换行', static: true });

    return [...map.entries()];
  }, [customHotkeys, formatForDisplay, hotkeys, query]);

  const hasCustomized = Object.keys(customHotkeys).length > 0;

  return (
    <AppModal
      title={
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Keyboard size={16} />
          快捷键
        </span>
      }
      visible={shortcutsVisible}
      onCancel={() => setShortcutsVisible(false)}
      footer={null}
      width={620}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <Input
          size="small"
          prefix={<Search size={13} />}
          placeholder="搜索快捷键 / 功能 / 分组"
          value={query}
          onChange={setQuery}
          showClear
          style={{ flex: 1 }}
        />
        {hasCustomized && (
          <Button
            size="small"
            theme="borderless"
            type="tertiary"
            icon={<RotateCcw size={13} />}
            disabled={!canEditHotkeys}
            onClick={() => resetCustomHotkeys()}
          >
            全部恢复默认
          </Button>
        )}
      </div>
      {canEditPreference('enableCharacterShortcuts') && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '0 0 10px',
            marginBottom: 8,
            borderBottom: '1px solid var(--semi-color-border)',
          }}
        >
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ color: 'var(--semi-color-text-1)', fontSize: 12 }}>{characterShortcuts.label}</span>
            <span style={{ color: 'var(--semi-color-text-2)', fontSize: 11 }}>{characterShortcuts.description}</span>
          </span>
          <Switch
            size="small"
            aria-label={characterShortcuts.label}
            checked={preferences.enableCharacterShortcuts ?? true}
            onChange={(value) => setPreferences({ enableCharacterShortcuts: value })}
          />
        </div>
      )}
      <div style={{ maxHeight: '62vh', overflowY: 'auto' }}>
        {groups.length === 0 && (
          <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--semi-color-text-2)', fontSize: 12 }}>
            没有匹配的快捷键
          </div>
        )}
        {groups.map(([group, items], index, arr) => (
          <div key={group}>
            <Divider
              align="left"
              style={{
                margin: '0 0 8px',
                fontSize: 11,
                color: 'var(--semi-color-text-2)',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
              }}
            >
              {group}
            </Divider>
            <div style={{ marginBottom: index < arr.length - 1 ? 12 : 0 }}>
              {items.map(({ keys, desc, hotkeyId, customized, static: isStatic }) => (
                <div
                  key={`${group}:${desc}:${keys}:${hotkeyId ?? ''}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    padding: '4px 0',
                  }}
                >
                  <span
                    style={{
                      color: 'var(--semi-color-text-1)',
                      fontSize: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      minWidth: 0,
                    }}
                  >
                    <span>{desc}</span>
                    {customized ? (
                      <Tag size="small" color="blue">
                        自定义
                      </Tag>
                    ) : null}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <kbd
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '1px 5px',
                        background: 'var(--surface-card)',
                        border: '1px solid var(--semi-color-border)',
                        borderRadius: 'var(--semi-border-radius-small)',
                        fontSize: 11,
                        fontFamily: 'inherit',
                        color: 'var(--semi-color-text-0)',
                        boxShadow: '0 1px 0 var(--semi-color-border)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {keys}
                    </kbd>
                    {!isStatic && hotkeyId ? (
                      <>
                        <HotkeyRecorderButton hotkeyId={hotkeyId} />
                        <HotkeyResetButton hotkeyId={hotkeyId} hotkeyName={desc} />
                      </>
                    ) : null}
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
