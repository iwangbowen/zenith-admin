import { InputNumber, Radio, RadioGroup, Switch, Tooltip } from '@douyinfe/semi-ui';
import { Info } from 'lucide-react';
import { DEFAULT_SIDEBAR_WIDTH, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN } from '@/hooks/usePreferences';
import type { NavLayout } from '@/hooks/usePreferences';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import type { PrefsSectionBaseProps } from './shared';

// ── 侧边栏 ──
export function PrefsSidebarSection({
  prefSection,
  matchesPref,
  preferences,
  setPreferences,
  navLayout,
}: PrefsSectionBaseProps & Readonly<{ navLayout: NavLayout }>) {
  return (
    <PreferenceSection title={prefSection('侧边栏')}>
      {/* ── 侧边栏宽度 ── */}
      {matchesPref(['侧边栏宽度', '侧边栏', '菜单宽度', '展开宽度'], 'sidebarWidth') && navLayout !== 'horizontal' && (
        <PreferenceControl path="sidebarWidth">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ flexShrink: 0 }}>侧边栏宽度</span>
            <InputNumber
              style={{ width: 110 }}
              size="small"
              min={SIDEBAR_WIDTH_MIN}
              max={SIDEBAR_WIDTH_MAX}
              step={4}
              suffix="px"
              value={preferences.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH}
              onChange={(v) => setPreferences({ sidebarWidth: Number(v) || DEFAULT_SIDEBAR_WIDTH })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 子菜单箭头位置 ── */}
      {matchesPref(
        ['箭头', '展开箭头', '箭头位置', '展开收起', '子菜单箭头', '侧边栏'],
        'sidebarToggleIconPosition',
      ) && (
        <PreferenceControl path="sidebarToggleIconPosition">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              子菜单箭头位置
              <Tooltip
                content="侧边栏可展开子菜单的展开/收起箭头显示位置：默认在菜单项右端，可改为显示在左侧"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              value={preferences.sidebarToggleIconPosition ?? 'right'}
              onChange={(e) => setPreferences({ sidebarToggleIconPosition: e.target.value as 'left' | 'right' })}
            >
              <Radio value="left">左侧</Radio>
              <Radio value="right">右侧</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 侧边栏分组标题 sticky ── */}
      {matchesPref(
        ['侧边栏', '侧边栏分组标题滚动固定', '分组标题', '滚动固定', '侧边栏分组'],
        'sidebarStickyScroll',
      ) && (
        <PreferenceControl path="sidebarStickyScroll">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              侧边栏分组标题滚动固定
              <Tooltip content="侧边栏菜单滚动时，分组标题吸附固定在顶部，便于识别当前菜单所属分组" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.sidebarStickyScroll ?? true}
              onChange={(v) => setPreferences({ sidebarStickyScroll: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 侧栏手风琴展开 ── */}
      {matchesPref(['侧边栏', '侧栏排他展开', '手风琴', '排他展开', '侧栏排他'], 'sidebarAccordion') && (
        <PreferenceControl path="sidebarAccordion">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              侧栏排他展开
              <Tooltip
                content="开启后侧边栏同级菜单同时只允许展开一项，点击其他分组时自动收起之前展开的分组"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.sidebarAccordion ?? false}
              onChange={(v) => setPreferences({ sidebarAccordion: v })}
            />
          </div>
        </PreferenceControl>
      )}
      {matchesPref(['悬浮展开', '悬浮展开侧边栏', '侧边栏悬浮', '侧边栏', 'hover'], 'sidebarHoverTrigger') && (
        <PreferenceControl path="sidebarHoverTrigger">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              悬浮展开侧边栏
              <Tooltip content="开启后侧边栏收起时，鼠标悬浮即可临时展开，移开后自动收起" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.sidebarHoverTrigger ?? false}
              onChange={(v) => setPreferences({ sidebarHoverTrigger: v })}
            />
          </div>
        </PreferenceControl>
      )}
      {matchesPref(['菜单滚动', '菜单自动滚动定位', '自动定位', '菜单', '滚动定位'], 'scrollMenuIntoView') && (
        <PreferenceControl path="scrollMenuIntoView">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              菜单自动滚动定位
              <Tooltip content="开启后切换菜单时，侧边栏自动平滑滚动使激活项居中可见" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.scrollMenuIntoView ?? true}
              onChange={(v) => setPreferences({ scrollMenuIntoView: v })}
            />
          </div>
        </PreferenceControl>
      )}
    </PreferenceSection>
  );
}
