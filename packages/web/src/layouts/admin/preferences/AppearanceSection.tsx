import { useId } from 'react';
import { Button, Input, Radio, RadioGroup, Select, Switch, Tooltip } from '@douyinfe/semi-ui';
import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import {
  DARK_SURFACE_TONE_OPTIONS,
  FONT_FAMILY_OPTIONS,
  LOADING_STYLE_OPTIONS,
  UI_SCALE_OPTIONS,
  isScheduleTime,
} from '@/hooks/usePreferences';
import type {
  BorderRadiusPreference,
  DarkSurfaceTone,
  FontFamilyPreference,
  ScheduledDarkMode,
  TabSize,
  TabType,
  UiScale,
} from '@/hooks/usePreferences';
import type { ThemeMode } from '@/hooks/useTheme';
import { THEME_COLOR_PRESETS } from '@/lib/theme-color';
import { SwatchColorPicker } from '@/components/SwatchColorPicker';
import { LoadingIndicator } from '@/components/PageLoading';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import { useScrollPickerNav } from '../useScrollPickerNav';
import {
  preferenceDefinitionMap,
  THEME_TRANSITION_ANIMATION_OPTIONS,
  type ThemeTransitionAnimation,
} from '@zenith/shared/preferences';
import type { PrefsSectionBaseProps } from './shared';

// ── 外观 ──
function PrefDarkToneRow({
  label,
  hint,
  value,
  onChange,
}: Readonly<{
  label: string;
  hint: string;
  value: DarkSurfaceTone;
  onChange: (tone: DarkSurfaceTone) => void;
}>) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {label}
        <Tooltip content={hint} position="right">
          <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
        </Tooltip>
      </span>
      <RadioGroup type="button" value={value} onChange={(e) => onChange(e.target.value as DarkSurfaceTone)}>
        {DARK_SURFACE_TONE_OPTIONS.map((option) => (
          <Radio key={option.value} value={option.value}>
            {option.label}
          </Radio>
        ))}
      </RadioGroup>
    </div>
  );
}

/**
 * 定时深色的 HH:mm 输入：非受控输入 + 合法才提交，键入过程中的非法中间态不回写，
 * 外部值变化（单项重置 / 恢复系统默认）时 key 强制重挂载回填。
 */
function ScheduleTimeInput({
  path,
  label,
  value,
  onCommit,
}: Readonly<{
  path: 'scheduledDarkStart' | 'scheduledDarkEnd';
  label: string;
  value: string;
  onCommit: (value: string) => void;
}>) {
  return (
    <PreferenceControl path={path}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>{label}</span>
        <Input
          key={value}
          defaultValue={value}
          placeholder="18:00"
          aria-label={label}
          style={{ width: 96 }}
          onChange={(text) => {
            if (isScheduleTime(text)) onCommit(text);
          }}
        />
      </div>
    </PreferenceControl>
  );
}

export function PrefsAppearanceSection({
  prefSection,
  matchesPref,
  preferences,
  setPreferences,
  mode,
  handleThemeModeChange,
  isDark,
  themeColor,
  setThemeColor,
}: PrefsSectionBaseProps &
  Readonly<{
    mode: ThemeMode;
    handleThemeModeChange: (newMode: ThemeMode) => void;
    isDark: boolean;
    themeColor: string;
    setThemeColor: (color: string) => void;
  }>) {
  const loadingPicker = useScrollPickerNav(preferences.loadingStyle, { pauseOffscreen: true });
  const themeTransitionLabelId = useId();
  return (
    <PreferenceSection title={prefSection('外观')}>
      {/* ── 标签栏尺寸 ── */}
      {matchesPref(
        ['标签栏尺寸', 'Tabs尺寸', 'Tabs 大小', '标签控件尺寸', 'small', 'medium', 'large', '外观'],
        'tabsSize',
      ) && (
        <PreferenceControl path="tabsSize">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              标签栏尺寸
              <Tooltip content="控制页面内部标签栏（Semi Tabs）组件的尺寸" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              value={preferences.tabsSize ?? 'small'}
              onChange={(e) => setPreferences({ tabsSize: e.target.value as TabSize })}
            >
              <Radio value="small">小</Radio>
              <Radio value="medium">中</Radio>
              <Radio value="large">大</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 标签栏样式 ── */}
      {matchesPref(['标签栏样式', 'Tabs样式', 'Tabs 类型', 'line', 'button', 'card', 'slash', '外观'], 'tabsType') && (
        <PreferenceControl path="tabsType">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              标签栏样式
              <Tooltip content="控制页面内部标签栏（Semi Tabs）的原生 type 属性" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Select
              value={preferences.tabsType ?? 'line'}
              optionList={[
                { value: 'line', label: '线条' },
                { value: 'button', label: '按钮' },
                { value: 'card', label: '卡片' },
                { value: 'slash', label: '斜线' },
              ]}
              onChange={(v) => setPreferences({ tabsType: v as TabType })}
              style={{ width: 120 }}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 颜色模式 ── */}
      {matchesPref(['颜色模式', '深色', '浅色', '系统', '主题模式'], 'colorMode') && (
        <PreferenceControl path="colorMode">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>颜色模式</span>
            <RadioGroup
              type="button"
              value={mode}
              onChange={(e) => {
                const v = e.target.value as ThemeMode;
                handleThemeModeChange(v);
              }}
            >
              <Radio value="light">浅色</Radio>
              <Radio value="dark">深色</Radio>
              <Radio value="system">系统</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}
      {matchesPref(['主题动画', '主题过渡', '深浅色切换', '外观'], 'themeTransitionAnimation') && (
        <PreferenceControl path="themeTransitionAnimation">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span id={themeTransitionLabelId}>{preferenceDefinitionMap.themeTransitionAnimation.label}</span>
            <Select
              aria-labelledby={themeTransitionLabelId}
              optionList={THEME_TRANSITION_ANIMATION_OPTIONS}
              value={preferences.themeTransitionAnimation}
              onChange={(value) => setPreferences({ themeTransitionAnimation: value as ThemeTransitionAnimation })}
              style={{ width: 120 }}
            />
          </div>
        </PreferenceControl>
      )}
      {/* ── 定时深色 ── */}
      {matchesPref(['定时深色', '夜间深色', '自动深色', '深色定时', '深色时段'], 'scheduledDarkMode') && (
        <PreferenceControl path="scheduledDarkMode">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              定时深色
              <Tooltip content="时段内无条件使用深色；时段外跟随颜色模式" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              value={preferences.scheduledDarkMode ?? 'off'}
              onChange={(e) => setPreferences({ scheduledDarkMode: e.target.value as ScheduledDarkMode })}
            >
              <Radio value="off">关闭</Radio>
              <Radio value="custom">自定义时段</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}
      {matchesPref(['深色开始时间', '开始时间', '定时深色', '夜间开始'], 'scheduledDarkStart') && (
        <ScheduleTimeInput
          path="scheduledDarkStart"
          label="深色开始时间"
          value={preferences.scheduledDarkStart ?? '18:00'}
          onCommit={(value) => setPreferences({ scheduledDarkStart: value })}
        />
      )}
      {matchesPref(['深色结束时间', '结束时间', '定时深色', '夜间结束'], 'scheduledDarkEnd') && (
        <ScheduleTimeInput
          path="scheduledDarkEnd"
          label="深色结束时间"
          value={preferences.scheduledDarkEnd ?? '06:00'}
          onCommit={(value) => setPreferences({ scheduledDarkEnd: value })}
        />
      )}

      {!isDark && matchesPref(['顶部栏深色', '深色', '深色模式', '顶部栏', '顶部导航'], 'headerDarkMode') && (
        <PreferenceControl path="headerDarkMode">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>顶部栏深色模式</span>
            <Switch
              checked={preferences.headerDarkMode ?? false}
              onChange={(v) => setPreferences({ headerDarkMode: v })}
            />
          </div>
        </PreferenceControl>
      )}
      {!isDark && matchesPref(['侧边栏深色', '深色', '深色模式', '侧边栏'], 'sidebarDarkMode') && (
        <PreferenceControl path="sidebarDarkMode">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>侧边栏深色模式</span>
            <Switch
              checked={preferences.sidebarDarkMode ?? false}
              onChange={(v) => setPreferences({ sidebarDarkMode: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 深色底色档位（仅深色模式下可调；分区深色区域同样跟随） ── */}
      {(isDark || preferences.sidebarDarkMode) &&
        matchesPref(['侧边栏底色', '底色', '色调', '深浅', '侧边栏'], 'darkSidebarTone') && (
          <PreferenceControl path="darkSidebarTone">
            <PrefDarkToneRow
              label="侧边栏底色"
              hint="标准与卡片、表格同色；更深会比标准再暗一档，让侧边栏从内容中分离出来"
              value={preferences.darkSidebarTone ?? 'bg-1'}
              onChange={(tone) => setPreferences({ darkSidebarTone: tone })}
            />
          </PreferenceControl>
        )}
      {(isDark || preferences.headerDarkMode) &&
        matchesPref(['顶部底色', '底色', '色调', '深浅', '顶部', '顶栏', '标签栏', '面包屑'], 'darkHeaderTone') && (
          <PreferenceControl path="darkHeaderTone">
            <PrefDarkToneRow
              label="顶部底色"
              hint="作用于顶栏、头部、面包屑栏与标签栏；更深会让整条顶部区域比内容更暗"
              value={preferences.darkHeaderTone ?? 'bg-1'}
              onChange={(tone) => setPreferences({ darkHeaderTone: tone })}
            />
          </PreferenceControl>
        )}
      {isDark && matchesPref(['主区域底色', '底色', '色调', '深浅', '主区域', '内容区', '画布'], 'darkContentTone') && (
        <PreferenceControl path="darkContentTone">
          <PrefDarkToneRow
            label="主区域底色"
            hint="作用于内容画布；更深时卡片与表格会从画布中浮起，形成明度层次"
            value={preferences.darkContentTone ?? 'bg-1'}
            onChange={(tone) => setPreferences({ darkContentTone: tone })}
          />
        </PreferenceControl>
      )}

      {/* ── 主题色 ── */}
      {matchesPref(['主题颜色', '主题色', '颜色', '品牌色', '自定义颜色'], 'themeColor') && (
        <PreferenceControl path="themeColor">
          <div>
            <div style={{ marginBottom: 12, fontSize: 13, fontWeight: 500, color: 'var(--semi-color-text-0)' }}>
              主题颜色
            </div>
            <SwatchColorPicker
              value={themeColor}
              onChange={setThemeColor}
              options={THEME_COLOR_PRESETS.map((preset) => ({
                key: preset.key,
                label: preset.name,
                color: isDark ? preset.dark.primary : preset.light.primary,
              }))}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 圆角大小 ── */}
      {matchesPref(['圆角', '圆角大小', '直角', '边框圆角', 'radius', '外观'], 'borderRadius') && (
        <PreferenceControl path="borderRadius">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              圆角大小
              <Tooltip content="调整按钮、卡片、弹窗等组件的圆角风格：直角更硬朗，大圆角更柔和" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              value={preferences.borderRadius ?? 'medium'}
              onChange={(e) => setPreferences({ borderRadius: e.target.value as BorderRadiusPreference })}
            >
              <Radio value="none">直角</Radio>
              <Radio value="small">小</Radio>
              <Radio value="medium">默认</Radio>
              <Radio value="large">大</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 界面缩放 ── */}
      {matchesPref(['界面缩放', '缩放', '字号', '字体大小', '放大', '缩小', '外观', '无障碍'], 'uiScale') && (
        <PreferenceControl path="uiScale">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              界面缩放
              <Tooltip
                content="整体放大或缩小界面（含文字、控件与弹层），适合高分屏或需要更大字号的场景"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Select
              value={preferences.uiScale ?? 100}
              optionList={UI_SCALE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
              onChange={(v) => setPreferences({ uiScale: v as UiScale })}
              style={{ width: 100 }}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 界面字体 ── */}
      {matchesPref(['字体', '界面字体', 'Inter', '思源', '等宽', '外观'], 'fontFamily') && (
        <PreferenceControl path="fontFamily">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              界面字体
              <Tooltip content="只使用系统已安装的字体，未安装时按预设回退到系统默认字体" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Select
              value={preferences.fontFamily ?? 'system'}
              optionList={FONT_FAMILY_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
              onChange={(v) => setPreferences({ fontFamily: v as FontFamilyPreference })}
              style={{ width: 140 }}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 加载动画 ── */}
      {/* 形态名直接取自选项表：新增一种动画不必再来这里补关键词 */}
      {matchesPref(
        ['加载动画', '加载效果', 'Loading', ...LOADING_STYLE_OPTIONS.map((option) => option.label)],
        'loadingStyle',
      ) && (
        <PreferenceControl path="loadingStyle">
          <div>
            <div className="loading-style-picker__heading">
              <span>加载动画</span>
              <Tooltip content="用于首次进入系统、菜单首载和页面懒加载" position="right">
                <Info size={13} />
              </Tooltip>
            </div>
            <div className="loading-style-picker__nav">
              <Button
                theme="borderless"
                size="small"
                className="loading-style-picker__nav-button"
                icon={<ChevronLeft size={14} />}
                aria-label="上一个加载动画"
                title="上一个"
                disabled={!loadingPicker.nav.canPrev}
                onClick={() => loadingPicker.scrollPage(-1)}
              />
              <div className="loading-style-picker" ref={loadingPicker.scrollRef}>
                {LOADING_STYLE_OPTIONS.map((option) => {
                  const isActive = preferences.loadingStyle === option.value;
                  return (
                    <button
                      type="button"
                      key={option.value}
                      ref={isActive ? loadingPicker.activeRef : undefined}
                      className={`loading-style-picker__option${isActive ? ' loading-style-picker__option--active' : ''}`}
                      aria-pressed={isActive}
                      title={option.isDefault ? `${option.label}（默认）` : option.label}
                      onClick={() => setPreferences({ loadingStyle: option.value })}
                    >
                      <span className="loading-style-picker__preview">
                        <LoadingIndicator variant={option.value} />
                      </span>
                      <span className="loading-style-picker__label">{option.label}</span>
                    </button>
                  );
                })}
              </div>
              <Button
                theme="borderless"
                size="small"
                className="loading-style-picker__nav-button"
                icon={<ChevronRight size={14} />}
                aria-label="下一个加载动画"
                title="下一个"
                disabled={!loadingPicker.nav.canNext}
                onClick={() => loadingPicker.scrollPage(1)}
              />
            </div>
          </div>
        </PreferenceControl>
      )}

      {/* ── 无障碍 ── */}
      {matchesPref(['灰色', '灰色模式', '无障碍', '公祭日', '去色'], 'grayscale') && (
        <PreferenceControl path="grayscale">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              灰色模式
              <Tooltip content="适用于国家公祭日等场景，全局去除色彩" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.grayscale ?? false}
              onChange={(v) => setPreferences({ grayscale: v, ...(v ? { colorBlind: false } : {}) })}
            />
          </div>
        </PreferenceControl>
      )}
      {matchesPref(['色弱', '色弱模式', '无障碍', '对比度', '色觉'], 'colorBlind') && (
        <PreferenceControl path="colorBlind">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              色弱模式
              <Tooltip content="提高界面对比度，辅助色觉障碍用户" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.colorBlind ?? false}
              onChange={(v) => setPreferences({ colorBlind: v, ...(v ? { grayscale: false } : {}) })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 减弱动效 ── */}
      {matchesPref(['动效', '动画', '减弱动效', '性能', '晕动', '过渡'], 'reduceMotion') && (
        <PreferenceControl path="reduceMotion">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              减弱动效
              <Tooltip
                content="关闭路由切换、标签页、主题切换扩散等装饰性动画与过渡；加载指示不受影响。适合低配设备或对动效敏感的用户"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch checked={preferences.reduceMotion ?? false} onChange={(v) => setPreferences({ reduceMotion: v })} />
          </div>
        </PreferenceControl>
      )}
    </PreferenceSection>
  );
}
