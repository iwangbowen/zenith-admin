import { Button, InputNumber, Popover, Radio, RadioGroup, Select, Switch, Tooltip } from '@douyinfe/semi-ui';
import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { TAB_STYLE_OPTIONS } from '@/hooks/usePreferences';
import type { RouteAnimation, TabsPosition } from '@/hooks/usePreferences';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import { useScrollPickerNav } from '../useScrollPickerNav';
import type { PrefsSectionBaseProps } from './shared';

// ── 标签页 ──
export function PrefsTabsSection({
  prefSection,
  matchesPref,
  preferences,
  setPreferences,
  prefsSearch,
}: PrefsSectionBaseProps & Readonly<{ prefsSearch: string }>) {
  const tabStylePicker = useScrollPickerNav(preferences.tabStyle);
  // 风格缩略图跟随当前标签栏位置与折叠状态，所见即所得
  const tabsPosition = preferences.tabsPosition ?? 'top';
  const tabsCollapsed =
    (tabsPosition === 'left' || tabsPosition === 'right') && (preferences.sideTabsCollapsed ?? true);
  return (
    <PreferenceSection title={prefSection('标签页')}>
      {/* ── 多标签页 ── */}
      {matchesPref(['多标签页', '标签页', '标签', '启用标签'], 'enableTabs') && (
        <PreferenceControl path="enableTabs">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>启用多标签页</span>
            <Switch checked={preferences.enableTabs} onChange={(v) => setPreferences({ enableTabs: v })} />
          </div>
        </PreferenceControl>
      )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['保存标签', '恢复标签', '标签页', '标签'], 'keepTabs') && (
          <PreferenceControl path="keepTabs">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                保存标签页
                <Tooltip content="刷新页面或重新登录后，自动恢复上次打开的标签页" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch checked={preferences.keepTabs ?? true} onChange={(v) => setPreferences({ keepTabs: v })} />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['页面缓存', 'keepalive', 'keep-alive', '缓存', '标签页', '标签'], 'enablePageCache') && (
          <PreferenceControl path="enablePageCache">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                页面缓存
                <Tooltip
                  content="菜单管理中开启「页面缓存」的页面，切换标签页时保留状态（搜索条件、滚动位置等），关闭标签页时释放"
                  position="right"
                >
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.enablePageCache ?? true}
                onChange={(v) => setPreferences({ enablePageCache: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['标签图标', '图标', '标签页', '标签'], 'showTabIcon') && (
          <PreferenceControl path="showTabIcon">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>标签页显示图标</span>
              <Switch checked={preferences.showTabIcon} onChange={(v) => setPreferences({ showTabIcon: v })} />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['紧凑标签', '紧凑模式', '页签密度', '标签页', '标签'], 'compactTabs') && (
          <PreferenceControl path="compactTabs">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                紧凑标签页
                <Tooltip content="减少标签栏的高度与页签间距，适合同时打开较多页面" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch checked={preferences.compactTabs ?? true} onChange={(v) => setPreferences({ compactTabs: v })} />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['标签切换器', '切换器', 'chevron', '标签页', '标签'], 'showTabSwitcher') && (
          <PreferenceControl path="showTabSwitcher">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>显示标签切换器</span>
              <Switch
                checked={preferences.showTabSwitcher ?? true}
                onChange={(v) => setPreferences({ showTabSwitcher: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(
          [
            '标签栏位置',
            '页签位置',
            '底部',
            '顶部',
            '左侧',
            '右侧',
            '垂直',
            'bottom',
            'left',
            'right',
            '标签页',
            '标签',
          ],
          'tabsPosition',
        ) && (
          <PreferenceControl path="tabsPosition">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                标签栏位置
                <Tooltip
                  content="顶部 / 底部：标签栏横向排列；左侧 / 右侧：标签栏垂直排列在内容区侧边"
                  position="right"
                >
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Select
                value={preferences.tabsPosition ?? 'top'}
                optionList={[
                  { value: 'top', label: '顶部' },
                  { value: 'bottom', label: '底部' },
                  { value: 'left', label: '左侧' },
                  { value: 'right', label: '右侧' },
                ]}
                onChange={(v) => setPreferences({ tabsPosition: v as TabsPosition })}
                style={{ width: 120 }}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        (preferences.tabsPosition === 'left' || preferences.tabsPosition === 'right' || !!prefsSearch.trim()) &&
        matchesPref(['折叠', '收起', '图标栏', '垂直页签', '展开', '标签页', '标签'], 'sideTabsCollapsed') && (
          <PreferenceControl path="sideTabsCollapsed">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                折叠垂直页签
                <Tooltip
                  content="左侧 / 右侧页签栏收起为图标栏，点击图标切换页面；展开后显示标题与关闭按钮"
                  position="right"
                >
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.sideTabsCollapsed ?? true}
                onChange={(v) => setPreferences({ sideTabsCollapsed: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['自动隐藏', '隐藏标签', '程序坞', 'dock', '标签页', '标签'], 'autoHideTabs') && (
          <PreferenceControl path="autoHideTabs">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                自动隐藏标签栏
                <Tooltip content="平时收起为一条细线，鼠标悬停或键盘聚焦时展开；触屏设备上保持常显" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.autoHideTabs ?? false}
                onChange={(v) => setPreferences({ autoHideTabs: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['最大标签', '标签数量', '标签页', '标签'], 'tabsMaxCount') && (
          <PreferenceControl path="tabsMaxCount">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>最大标签数</span>
              <InputNumber
                min={5}
                max={50}
                value={preferences.tabsMaxCount}
                onChange={(v) => setPreferences({ tabsMaxCount: v as number })}
                style={{ width: 100 }}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['超限策略', 'FIFO', 'LRU', '关闭策略', '标签页', '标签'], 'tabEvictPolicy') && (
          <PreferenceControl path="tabEvictPolicy">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                超限关闭策略
                <Tooltip content="FIFO: 关闭最早打开的标签；LRU: 关闭最久未使用的标签" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <RadioGroup
                type="button"
                value={preferences.tabEvictPolicy ?? 'fifo'}
                onChange={(e) => setPreferences({ tabEvictPolicy: e.target.value as 'fifo' | 'lru' })}
              >
                <Radio value="fifo">FIFO</Radio>
                <Radio value="lru">LRU</Radio>
              </RadioGroup>
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['插入位置', '新标签位置', '标签插入', '标签页', '标签'], 'openTabBehavior') && (
          <PreferenceControl path="openTabBehavior">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                新标签插入位置
                <Tooltip content="末尾：新标签始终排在最右侧；当前后方：新标签紧跟在当前标签之后插入" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <RadioGroup
                type="button"
                value={preferences.openTabBehavior ?? 'append'}
                onChange={(e) => setPreferences({ openTabBehavior: e.target.value as 'append' | 'insert-next' })}
              >
                <Radio value="append">末尾</Radio>
                <Radio value="insert-next">当前后方</Radio>
              </RadioGroup>
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['双击标签', '双击', '标签行为', '标签页', '标签'], 'tabDoubleClickAction') && (
          <PreferenceControl path="tabDoubleClickAction">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>双击标签行为</span>
              <RadioGroup
                type="button"
                value={preferences.tabDoubleClickAction ?? 'refresh'}
                onChange={(e) =>
                  setPreferences({ tabDoubleClickAction: e.target.value as 'refresh' | 'close' | 'none' })
                }
              >
                <Radio value="refresh">刷新</Radio>
                <Radio value="close">关闭</Radio>
                <Radio value="none">无</Radio>
              </RadioGroup>
            </div>
          </PreferenceControl>
        )}
      {/* 风格名直接取自选项表：增删风格不必再来这里补关键词 */}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(
          [
            '标签风格',
            '风格',
            '标签页',
            '标签',
            'chrome',
            'vscode',
            ...TAB_STYLE_OPTIONS.map((option) => option.label),
          ],
          'tabStyle',
        ) && (
          <PreferenceControl path="tabStyle">
            <div>
              <div className="tab-style-picker__heading">标签页风格</div>
              <div className="tab-style-picker__nav">
                <Button
                  theme="borderless"
                  size="small"
                  className="tab-style-picker__nav-button"
                  icon={<ChevronLeft size={14} />}
                  aria-label="上一个标签页风格"
                  title="上一个"
                  disabled={!tabStylePicker.nav.canPrev}
                  onClick={() => tabStylePicker.scrollPage(-1)}
                />
                <div
                  className="tab-style-picker"
                  ref={tabStylePicker.scrollRef}
                  role="radiogroup"
                  aria-label="标签页风格"
                >
                  {TAB_STYLE_OPTIONS.map((option) => {
                    const isActive = (preferences.tabStyle ?? 'outline') === option.value;
                    return (
                      <button
                        type="button"
                        key={option.value}
                        ref={isActive ? tabStylePicker.activeRef : undefined}
                        role="radio"
                        aria-checked={isActive}
                        className={`tab-style-picker__option${isActive ? ' tab-style-picker__option--active' : ''}`}
                        title={`${option.label}${option.isDefault ? '（默认）' : ''}：${option.description}`}
                        onClick={() => setPreferences({ tabStyle: option.value })}
                      >
                        <span
                          className="tab-style-preview"
                          data-tab-style={option.value}
                          data-position={tabsPosition}
                          data-collapsed={tabsCollapsed || undefined}
                          aria-hidden="true"
                        >
                          <span className="tab-style-preview__bar">
                            <span className="tab-style-preview__tabs">
                              <span className="tab-style-preview__tab tab-style-preview__tab--active" />
                              <span className="tab-style-preview__tab" />
                              <span className="tab-style-preview__tab" />
                            </span>
                          </span>
                        </span>
                        <span className="tab-style-picker__label">{option.label}</span>
                      </button>
                    );
                  })}
                </div>
                <Button
                  theme="borderless"
                  size="small"
                  className="tab-style-picker__nav-button"
                  icon={<ChevronRight size={14} />}
                  aria-label="下一个标签页风格"
                  title="下一个"
                  disabled={!tabStylePicker.nav.canNext}
                  onClick={() => tabStylePicker.scrollPage(1)}
                />
              </div>
            </div>
          </PreferenceControl>
        )}
      {(preferences.enableTabs || !!prefsSearch.trim()) &&
        matchesPref(['标签动画', '动画', '淡入', '滑入', '缩放', '标签页', '标签'], 'tabAnimation') && (
          <PreferenceControl path="tabAnimation">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>标签页动画</span>
              <RadioGroup
                type="button"
                value={preferences.tabAnimation ?? 'none'}
                onChange={(e) =>
                  setPreferences({ tabAnimation: e.target.value as 'none' | 'fade' | 'slide' | 'scale' })
                }
              >
                {(['none', 'fade', 'slide', 'scale'] as const).map((anim) => {
                  const labels: Record<string, string> = { none: '无', fade: '淡入', slide: '滑入', scale: '缩放' };
                  const radio = (
                    <Radio key={anim} value={anim}>
                      {labels[anim]}
                    </Radio>
                  );
                  if (anim === 'none') return radio;
                  return (
                    <Popover
                      key={anim}
                      trigger="hover"
                      position="bottom"
                      mouseEnterDelay={100}
                      mouseLeaveDelay={100}
                      content={
                        <div className="tab-anim-preview" data-anim={anim}>
                          <span className="tab-anim-preview__pill">首页</span>
                          <span className="tab-anim-preview__pill tab-anim-preview__pill--active">用户管理</span>
                          <span className="tab-anim-preview__pill tab-anim-preview__demo">角色管理</span>
                        </div>
                      }
                    >
                      {radio}
                    </Popover>
                  );
                })}
              </RadioGroup>
            </div>
          </PreferenceControl>
        )}
      {matchesPref(['路由动画', '切换动画', '动画', '淡入', '上滑', '左滑'], 'routeAnimation') && (
        <PreferenceControl path="routeAnimation">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>路由切换动画</span>
            <RadioGroup
              type="button"
              value={preferences.routeAnimation ?? 'fade'}
              onChange={(e) => setPreferences({ routeAnimation: e.target.value as RouteAnimation })}
            >
              {(['none', 'fade', 'slide-up', 'slide-left'] as const).map((anim) => {
                const labels: Record<string, string> = {
                  none: '无',
                  fade: '淡入',
                  'slide-up': '上滑',
                  'slide-left': '左滑',
                };
                const radio = (
                  <Radio key={anim} value={anim}>
                    {labels[anim]}
                  </Radio>
                );
                if (anim === 'none') return radio;
                return (
                  <Popover
                    key={anim}
                    trigger="hover"
                    position="bottom"
                    mouseEnterDelay={100}
                    mouseLeaveDelay={100}
                    content={
                      <div className="route-anim-preview" data-anim={anim}>
                        <div className="route-anim-preview__page">
                          <div className="route-anim-preview__title" />
                          <div className="route-anim-preview__line" />
                          <div className="route-anim-preview__line route-anim-preview__line--short" />
                        </div>
                      </div>
                    }
                  >
                    {radio}
                  </Popover>
                );
              })}
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}
    </PreferenceSection>
  );
}
