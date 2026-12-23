import { Radio, RadioGroup, Select, Switch, Tooltip } from '@douyinfe/semi-ui';
import { Info } from 'lucide-react';
import type { HeaderDropdownTrigger, TopbarClockMode, UserDisplayMode } from '@/hooks/usePreferences';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import { useHotkeyLabel } from '@/hooks/useHotkeyLabel';
import type { PrefsSectionBaseProps } from './shared';

// ── 导航与工具栏 ──
export function PrefsNavToolbarSection({
  prefSection,
  matchesPref,
  preferences,
  setPreferences,
  prefsSearch,
  quickChatEnabled,
}: PrefsSectionBaseProps & Readonly<{ prefsSearch: string; quickChatEnabled: boolean }>) {
  const paletteKey = useHotkeyLabel('palette.toggle');
  return (
    <PreferenceSection title={prefSection('导航与工具栏')}>
      {/* ── 动态标题 ── */}
      {matchesPref(['动态标题', '浏览器标题', '页面标题', '标题'], 'dynamicTitle') && (
        <PreferenceControl path="dynamicTitle">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              动态浏览器标题
              <Tooltip
                content="开启后浏览器标签页标题会随当前页面变化，如「用户管理 - Zenith Admin」；关闭后固定显示应用名称"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch checked={preferences.dynamicTitle ?? true} onChange={(v) => setPreferences({ dynamicTitle: v })} />
          </div>
        </PreferenceControl>
      )}

      {/* ── 面包屑 ── */}
      {matchesPref(['面包屑', '面包屑导航', '显示面包屑导航', '导航栏', '路径导航'], 'showBreadcrumb') && (
        <PreferenceControl path="showBreadcrumb">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              显示面包屑导航
              <Tooltip
                content="在页面顶部显示路径导航（如：首页 / 系统管理 / 用户管理），帮助定位当前位置"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch checked={preferences.showBreadcrumb} onChange={(v) => setPreferences({ showBreadcrumb: v })} />
          </div>
        </PreferenceControl>
      )}
      {(preferences.showBreadcrumb || !!prefsSearch.trim()) &&
        matchesPref(['面包屑图标', '图标', '面包屑'], 'breadcrumbIcon') && (
          <PreferenceControl path="breadcrumbIcon">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>面包屑显示图标</span>
              <Switch
                checked={preferences.breadcrumbIcon ?? false}
                onChange={(v) => setPreferences({ breadcrumbIcon: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.showBreadcrumb || !!prefsSearch.trim()) &&
        matchesPref(['面包屑首页', '面包屑从首页开始', '首页', '面包屑'], 'breadcrumbShowHome') && (
          <PreferenceControl path="breadcrumbShowHome">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                面包屑从首页开始
                <Tooltip
                  content="开启后面包屑导航会以「首页」作为第一项，关闭后直接从当前页面的父级路径开始"
                  position="right"
                >
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.breadcrumbShowHome ?? true}
                onChange={(v) => setPreferences({ breadcrumbShowHome: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.showBreadcrumb || !!prefsSearch.trim()) &&
        matchesPref(['面包屑可点击', '点击', '面包屑跳转', '面包屑'], 'breadcrumbClickable') && (
          <PreferenceControl path="breadcrumbClickable">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                面包屑可点击
                <Tooltip content="关闭后面包屑仅展示路径文字，不可点击跳转" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.breadcrumbClickable ?? true}
                onChange={(v) => setPreferences({ breadcrumbClickable: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {(preferences.showBreadcrumb || !!prefsSearch.trim()) &&
        matchesPref(['面包屑子菜单', '子菜单', '面包屑悬浮', '面包屑展开'], 'breadcrumbSubMenu') && (
          <PreferenceControl path="breadcrumbSubMenu">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                面包屑子菜单
                <Tooltip content="悬停目录层级时弹出子菜单快速导航，支持多级展开" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.breadcrumbSubMenu ?? false}
                onChange={(v) => setPreferences({ breadcrumbSubMenu: v })}
              />
            </div>
          </PreferenceControl>
        )}

      {(preferences.showBreadcrumb || !!prefsSearch.trim()) &&
        matchesPref(['面包屑刷新', '刷新按钮', '刷新当前页', '面包屑图标', '刷新图标'], 'breadcrumbRefresh') && (
          <PreferenceControl path="breadcrumbRefresh">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                面包屑刷新按钮
                <Tooltip content="在面包屑右侧显示刷新图标，点击后重新载入当前页面" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.breadcrumbRefresh ?? true}
                onChange={(v) => setPreferences({ breadcrumbRefresh: v })}
              />
            </div>
          </PreferenceControl>
        )}

      {/* ── 全局搜索 ── */}
      {matchesPref(
        ['全局搜索', '菜单搜索', '显示全局搜索', '显示菜单搜索框', '搜索框', '搜索', '搜索菜单', 'Ctrl+K'],
        'showMenuSearch',
      ) && (
        <PreferenceControl path="showMenuSearch">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              显示全局搜索
              <Tooltip content={`顶栏的全局搜索入口（${paletteKey}），隐藏后快捷键一并失效`} position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.showMenuSearch ?? true}
              onChange={(v) => setPreferences({ showMenuSearch: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 收藏 ── */}
      {matchesPref(['收藏', '收藏菜单', '收藏按钮', '显示收藏', '收藏入口', '快捷收藏'], 'showFavorites') && (
        <PreferenceControl path="showFavorites">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>显示收藏入口</span>
            <Switch
              checked={preferences.showFavorites ?? false}
              onChange={(v) => setPreferences({ showFavorites: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 全屏按钮 ── */}
      {matchesPref(['全屏', '全屏按钮', '显示全屏'], 'showFullscreen') && (
        <PreferenceControl path="showFullscreen">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>显示全屏按钮</span>
            <Switch
              checked={preferences.showFullscreen ?? true}
              onChange={(v) => setPreferences({ showFullscreen: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 主题切换按钮 ── */}
      {matchesPref(['主题', '主题切换', '主题按钮', '颜色模式按钮', '显示主题切换'], 'showThemeToggle') && (
        <PreferenceControl path="showThemeToggle">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              显示主题切换
              <Tooltip content="顶栏的颜色模式下拉按钮；隐藏后仍可在偏好设置里切换" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.showThemeToggle ?? true}
              onChange={(v) => setPreferences({ showThemeToggle: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 顶栏用户信息 ── */}
      {matchesPref(['顶栏用户信息', '用户信息', '用户区', '头像', '昵称', '右上角'], 'userDisplayMode') && (
        <PreferenceControl path="userDisplayMode">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
              顶栏用户信息
              <Tooltip content="右上角用户区显示头像、昵称或两者；仅昵称模式在窄屏下仍保留昵称" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            {/* 三选一用下拉而非按钮组：抽屉宽度下按钮组会换行，单行也放不下长标签 */}
            <Select
              value={preferences.userDisplayMode ?? 'avatar'}
              optionList={[
                { value: 'both', label: '头像 + 昵称' },
                { value: 'avatar', label: '仅头像' },
                { value: 'name', label: '仅昵称' },
              ]}
              onChange={(v) => setPreferences({ userDisplayMode: v as UserDisplayMode })}
              style={{ width: 124, flexShrink: 0 }}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 顶栏菜单触发方式 ── */}
      {matchesPref(
        ['顶栏菜单', '下拉菜单', '右上角', '点击展开', '悬浮展开', '触发方式', 'hover'],
        'headerDropdownTrigger',
      ) && (
        <PreferenceControl path="headerDropdownTrigger">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              顶栏菜单触发方式
              <Tooltip content="控制顶栏任务、通知、收藏、主题和用户菜单；点击模式下再次点击可收起" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              value={preferences.headerDropdownTrigger ?? 'click'}
              onChange={(e) => setPreferences({ headerDropdownTrigger: e.target.value as HeaderDropdownTrigger })}
            >
              <Radio value="click">点击</Radio>
              <Radio value="hover">悬浮</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 下滑隐藏顶栏 ── */}
      {matchesPref(
        ['下滑隐藏顶栏', '自动隐藏顶栏', '滚动隐藏', '隐藏顶栏', '隐藏顶部', '下滑', '顶栏收起'],
        'autoHideHeader',
      ) && (
        <PreferenceControl path="autoHideHeader">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              下滑自动隐藏顶栏
              <Tooltip
                content="向下滚动内容时收起顶栏，向上滚动或回到顶部时自动展开；侧边栏与标签栏不受影响"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.autoHideHeader ?? false}
              onChange={(v) => setPreferences({ autoHideHeader: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 回到顶部按钮 ── */}
      {matchesPref(['回到顶部', '显示回到顶部按钮', 'BackTop', '返回顶部', '回到顶', '顶部按钮'], 'showBackTop') && (
        <PreferenceControl path="showBackTop">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              显示回到顶部按钮
              <Tooltip content="内容区域滚动超过 400px 后，右下角浮现回顶按钮" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch checked={preferences.showBackTop ?? true} onChange={(v) => setPreferences({ showBackTop: v })} />
          </div>
        </PreferenceControl>
      )}

      {/* ── 快捷聊天 ── */}
      {quickChatEnabled &&
        matchesPref(
          ['快捷聊天', '显示快捷聊天按钮', '聊天', 'AI助手', '聊天按钮', '快捷聊天按钮'],
          'showQuickChat',
        ) && (
          <PreferenceControl path="showQuickChat">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                显示快捷聊天按钮
                <Tooltip content="在页面右下角显示浮动聊天按钮，可快速唤起 AI 助手" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Switch
                checked={preferences.showQuickChat ?? true}
                onChange={(v) => setPreferences({ showQuickChat: v })}
              />
            </div>
          </PreferenceControl>
        )}
      {/* ── 顶栏时钟 ── */}
      {matchesPref(['顶栏时钟', '时钟', '时钟显示', '12小时', '24小时'], 'topbarClock') && (
        <PreferenceControl path="topbarClock">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>顶栏时钟</span>
            <RadioGroup
              type="button"
              value={preferences.topbarClock ?? 'off'}
              onChange={(e) => setPreferences({ topbarClock: e.target.value as TopbarClockMode })}
            >
              <Radio value="off">关闭</Radio>
              <Radio value="12h">12小时制</Radio>
              <Radio value="24h">24小时制</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}
      {matchesPref(['时钟显示日期', '日期', '时钟日期', '星期'], 'topbarClockShowDate') && (
        <PreferenceControl path="topbarClockShowDate">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>时钟显示日期</span>
            <Switch
              checked={preferences.topbarClockShowDate ?? true}
              onChange={(v) => setPreferences({ topbarClockShowDate: v })}
            />
          </div>
        </PreferenceControl>
      )}
    </PreferenceSection>
  );
}
