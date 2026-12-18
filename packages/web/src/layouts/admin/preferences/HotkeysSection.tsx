import { useAppHotkeyList, useCustomHotkeys, useFormatForDisplay } from '@tanstack/react-hotkeys';
import { Button, Switch } from '@douyinfe/semi-ui';
import { RotateCcw } from 'lucide-react';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import { HotkeyRecorderButton, HotkeyResetButton } from '@/components/hotkeys/HotkeyBindingControls';
import { usePreferences } from '@/hooks/usePreferences';
import type { PrefsSectionBaseProps } from './shared';

/** 偏好设置「快捷键」分组：单键开关 + 应用快捷键目录的录制 / 取消绑定 / 恢复默认。 */
export function PrefsHotkeysSection({ prefSection, matchesPref, preferences, setPreferences, prefsSearch }: PrefsSectionBaseProps & Readonly<{ prefsSearch: string }>) {
  const hotkeys = useAppHotkeyList();
  const formatForDisplay = useFormatForDisplay();
  const { canEditHotkeys, customHotkeys } = usePreferences();
  const { resetCustomHotkeys } = useCustomHotkeys();
  const keyword = prefsSearch.trim().toLowerCase();
  const showAllHotkeys = keyword.includes('快捷键') || keyword.includes('hotkey') || keyword.includes('shortcut');
  const matchesText = (...values: string[]) => !keyword || showAllHotkeys || values.some((value) => value.toLowerCase().includes(keyword));
  const showCharacterToggle = matchesPref(['快捷键', '单键', '空格', 'Space', '组合键', '开关键'], 'enableCharacterShortcuts');

  const visibleItems = showAllHotkeys ? hotkeys : hotkeys.filter(({ appHotkey }) => matchesText(
    appHotkey.meta?.name ?? '',
    appHotkey.meta?.group ?? '',
    appHotkey.id,
    appHotkey.hotkey ? formatForDisplay(appHotkey.hotkey) : '未绑定',
  ));

  if (!showCharacterToggle && visibleItems.length === 0) return null;

  const hasCustomized = Object.keys(customHotkeys).length > 0;
  return (
    <PreferenceSection title={prefSection('快捷键')}>
      {showCharacterToggle && (
        <PreferenceControl path="enableCharacterShortcuts">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span>启用单键快捷键</span>
              <span style={{ fontSize: 11, color: 'var(--semi-color-text-2)' }}>关闭后空格等单键快捷键暂停，不影响 Ctrl / Alt / ⌘ 组合键</span>
            </span>
            <Switch
              checked={preferences.enableCharacterShortcuts ?? true}
              onChange={(v) => setPreferences({ enableCharacterShortcuts: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {visibleItems.length > 0 && (() => {
        const groups = new Map<string, typeof visibleItems>();
        for (const item of visibleItems) {
          const group = item.appHotkey.meta?.group ?? '其他';
          const list = groups.get(group);
          if (list) list.push(item);
          else groups.set(group, [item]);
        }
        return (
          <div style={{ marginTop: 8 }}>
            {hasCustomized && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
                <Button
                  size="small"
                  theme="borderless"
                  type="tertiary"
                  icon={<RotateCcw size={12} />}
                  disabled={!canEditHotkeys}
                  onClick={() => resetCustomHotkeys()}
                >
                  全部恢复默认
                </Button>
              </div>
            )}
            {[...groups.entries()].map(([group, items]) => (
              <div key={group} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--semi-color-text-2)', margin: '4px 0', letterSpacing: '0.04em' }}>{group}</div>
                {items.map(({ appHotkey }) => {
                  const binding = appHotkey.hotkey;
                  const customized = Object.prototype.hasOwnProperty.call(customHotkeys, appHotkey.id);
                  return (
                    <div key={appHotkey.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--semi-color-border)' }}>
                      <span style={{ fontSize: 12, color: 'var(--semi-color-text-1)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {appHotkey.meta?.name ?? appHotkey.id}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <kbd style={{ display: 'inline-flex', alignItems: 'center', padding: '1px 5px', background: 'var(--surface-card)', border: '1px solid var(--semi-color-border)', borderRadius: 'var(--semi-border-radius-small)', fontSize: 11, fontFamily: 'inherit', color: 'var(--semi-color-text-0)', whiteSpace: 'nowrap' }}>
                          {binding ? formatForDisplay(binding) : '未绑定'}
                        </kbd>
                        <HotkeyRecorderButton hotkeyId={appHotkey.id as Parameters<typeof HotkeyRecorderButton>[0]['hotkeyId']} />
                        {customized && (
                          <HotkeyResetButton hotkeyId={appHotkey.id as Parameters<typeof HotkeyResetButton>[0]['hotkeyId']} hotkeyName={appHotkey.meta?.name} />
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        );
      })()}
    </PreferenceSection>
  );
}
