import { Radio, RadioGroup, Switch, Tooltip } from '@douyinfe/semi-ui';
import { Info } from 'lucide-react';
import type { DoubleRailStyle, DoubleSubStyle, NavLayout } from '@/hooks/usePreferences';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import type { PrefsSectionBaseProps } from './shared';

// ── 布局 ──
export function PrefsLayoutSection({
  prefSection,
  matchesPref,
  preferences,
  setPreferences,
  navLayout,
}: PrefsSectionBaseProps & Readonly<{ navLayout: NavLayout }>) {
  return (
    <PreferenceSection title={prefSection('布局')}>
      {/* ── 导航布局 ── */}
      {matchesPref(['导航布局', '布局', '左侧菜单', '顶部菜单', '混合菜单', '双列菜单'], 'navLayout') && (
        <PreferenceControl path="navLayout">
          <div>
            <div style={{ marginBottom: 12, fontSize: 13, fontWeight: 500, color: 'var(--semi-color-text-0)' }}>
              导航布局
            </div>
            <div
              className="auto-grid"
              style={{
                ['--auto-grid-min' as string]: '150px',
                ['--auto-grid-cols' as string]: 3,
                ['--auto-grid-gap' as string]: '10px',
              }}
            >
              {[
                { value: 'vertical' as NavLayout, label: '左侧菜单' },
                { value: 'horizontal' as NavLayout, label: '顶部菜单' },
                { value: 'mixed' as NavLayout, label: '混合菜单' },
                { value: 'double' as NavLayout, label: '双列菜单' },
              ].map(({ value, label }) => (
                <button
                  type="button"
                  key={value}
                  className={`layout-picker__option${navLayout === value ? ' layout-picker__option--active' : ''}`}
                  onClick={() => setPreferences({ navLayout: value })}
                >
                  <div className={`layout-picker__preview layout-picker__preview--${value}`} />
                  <span className="layout-picker__label">{label}</span>
                </button>
              ))}
            </div>
          </div>
        </PreferenceControl>
      )}

      {/* ── 双列第一列形式（仅双列布局适用，依赖 navLayout）── */}
      {navLayout === 'double' &&
        matchesPref(
          ['双列', '双列菜单', '第一列', '双列第一列', '首列', '双列首列', '图标', '图标文字'],
          'doubleRailStyle',
        ) && (
          <PreferenceControl path="doubleRailStyle">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                双列第一列形式
                <Tooltip
                  content="仅图标：第一列收起为图标栏，与左侧菜单收起时同宽，名称靠悬浮提示，可容纳更多一级模块；图标 + 文字：图标与名称单行横向排列，名称直接可读，但第一列会相应变宽"
                  position="right"
                >
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <RadioGroup
                type="button"
                value={preferences.doubleRailStyle ?? 'icon'}
                onChange={(e) => setPreferences({ doubleRailStyle: e.target.value as DoubleRailStyle })}
              >
                <Radio value="icon">仅图标</Radio>
                <Radio value="icon-text">图标 + 文字</Radio>
              </RadioGroup>
            </div>
          </PreferenceControl>
        )}

      {/* ── 双列第二列形式（仅双列布局适用，依赖 navLayout）── */}
      {navLayout === 'double' &&
        matchesPref(['双列', '双列菜单', '第二列', '双列第二列', '图标', '图标文字'], 'doubleSubStyle') && (
          <PreferenceControl path="doubleSubStyle">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                双列第二列形式
                <Tooltip
                  content="仅图标：第二列收起为图标栏，名称靠悬浮提示，子菜单经悬浮弹层展开；图标 + 文字：名称直接可读，便于识别子菜单"
                  position="right"
                >
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <RadioGroup
                type="button"
                value={preferences.doubleSubStyle ?? 'icon-text'}
                onChange={(e) => setPreferences({ doubleSubStyle: e.target.value as DoubleSubStyle })}
              >
                <Radio value="icon">仅图标</Radio>
                <Radio value="icon-text">图标 + 文字</Radio>
              </RadioGroup>
            </div>
          </PreferenceControl>
        )}

      {/* ── 内容宽度 ── */}
      {matchesPref(['内容宽度', '固定内容宽度', '固定宽度', '居中', '内容区'], 'contentWidth') && (
        <PreferenceControl path="contentWidth">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              固定内容宽度
              <Tooltip content="开启后内容区最大宽度为 1400px 并居中，适合宽屏显示器" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={(preferences.contentWidth ?? 'fluid') === 'fixed'}
              onChange={(v) => setPreferences({ contentWidth: v ? 'fixed' : 'fluid' })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── Logo 图标 ── */}
      {matchesPref(['Logo', 'Logo图标', '图标', '显示Logo'], 'showLogo') && (
        <PreferenceControl path="showLogo">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>显示 Logo 图标</span>
            <Switch checked={preferences.showLogo ?? true} onChange={(v) => setPreferences({ showLogo: v })} />
          </div>
        </PreferenceControl>
      )}
    </PreferenceSection>
  );
}
