import { Button, Radio, RadioGroup, Select, Switch, Tooltip } from '@douyinfe/semi-ui';
import { Info } from 'lucide-react';
import type { TimeDisplay, UserPreferences, WeekStart } from '@/hooks/usePreferences';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import { useHotkeyLabel } from '@/hooks/useHotkeyLabel';
import { preferenceDefinitionMap, type MultiSelectLayout } from '@zenith/shared/preferences';
import type { PrefsSectionBaseProps } from './shared';

// ── 通用 ──
export function PrefsGeneralSection({
  prefSection,
  matchesPref,
  preferences,
  setPreferences,
  homePathOptions,
  autoLockMinutes,
  hasPassword,
  clearLockPassword,
  openLockPasswordModal,
}: PrefsSectionBaseProps &
  Readonly<{
    homePathOptions: { value: string; label: string }[];
    autoLockMinutes: number;
    hasPassword: () => boolean;
    clearLockPassword: () => void;
    openLockPasswordModal: (mode: 'set' | 'change') => void;
  }>) {
  const lockScreenKey = useHotkeyLabel('layout.lockScreen');
  const listUrlPreference = preferenceDefinitionMap.syncListStateToUrl;
  const toggleSidebarKey = useHotkeyLabel('layout.toggleSidebar');
  const contentFullscreenKey = useHotkeyLabel('layout.toggleContentFullscreen');
  const paletteKey = useHotkeyLabel('palette.toggle');
  return (
    <PreferenceSection title={prefSection('通用')}>
      {/* ── 默认首页 ── */}
      {matchesPref(['默认首页', '登录默认页面', '首页', '登录跳转', '落地页', '默认页面', '登录页面'], 'homePath') && (
        <PreferenceControl path="homePath">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              登录默认页面
              <Tooltip content="登录成功后进入的页面；不影响日常点击「首页」菜单的行为" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Select
              filter
              style={{ width: 170 }}
              value={preferences.homePath ?? '/'}
              onChange={(v) => setPreferences({ homePath: (v as string) || '/' })}
              optionList={homePathOptions}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 时间显示方式 ── */}
      {matchesPref(['时间显示', '相对时间', '绝对时间', '分钟前', '时间格式', '时间戳'], 'timeDisplay') && (
        <PreferenceControl path="timeDisplay">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              时间显示方式
              <Tooltip
                content="列表、消息与时间线里的时间：绝对时间显示完整日期时刻；相对时间显示「3 分钟前」，悬停查看精确时刻。详情页字段始终为绝对时间"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              value={preferences.timeDisplay ?? 'absolute'}
              onChange={(e) => setPreferences({ timeDisplay: e.target.value as TimeDisplay })}
            >
              <Radio value="absolute">绝对</Radio>
              <Radio value="relative">相对</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 一周起始日 ── */}
      {matchesPref(['一周起始日', '周一', '周日', '星期', '日历', '日期选择器', '起始日'], 'weekStart') && (
        <PreferenceControl path="weekStart">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              一周起始日
              <Tooltip content="日期选择器与日历面板每周从哪一天开始排列" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              value={preferences.weekStart ?? 'monday'}
              onChange={(e) => setPreferences({ weekStart: e.target.value as WeekStart })}
            >
              <Radio value="monday">周一</Radio>
              <Radio value="sunday">周日</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 聚焦时自动刷新 ── */}
      {matchesPref(
        ['自动刷新', '切回窗口时自动刷新数据', '聚焦', '切回', '窗口', '页签', '重新获取', '过期数据', 'refetch'],
        'refetchOnFocus',
      ) && (
        <PreferenceControl path="refetchOnFocus">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              切回窗口时自动刷新数据
              <Tooltip
                content="从其他窗口或页签切回时，自动重新获取已过期的列表与详情数据；网络较差时可关闭"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.refetchOnFocus ?? false}
              onChange={(v) => setPreferences({ refetchOnFocus: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 页面加载进度条 ── */}
      {matchesPref(['进度条', '加载进度', '页面加载', '顶部进度', 'NProgress'], 'showProgressBar') && (
        <PreferenceControl path="showProgressBar">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              页面加载进度条
              <Tooltip content="页面切换时在内容区顶部显示加载进度条" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.showProgressBar ?? true}
              onChange={(v) => setPreferences({ showProgressBar: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 全局快捷键 ── */}
      {matchesPref(['快捷键', '键盘', '热键', 'Alt', 'Ctrl', '组合键'], 'enableShortcuts') && (
        <PreferenceControl path="enableShortcuts">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              启用全局快捷键
              <Tooltip
                content={`${lockScreenKey} 锁屏、${toggleSidebarKey} 收起/展开侧边栏、${contentFullscreenKey} 内容全屏、${paletteKey} 搜索菜单；关闭后这些组合键不再生效`}
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.enableShortcuts ?? true}
              onChange={(v) => setPreferences({ enableShortcuts: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {matchesPref(['地址栏', 'URL', '查询参数', '筛选', '分页', '排序', '列表', '分享'], 'syncListStateToUrl') && (
        <PreferenceControl path="syncListStateToUrl">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {listUrlPreference.label}
              <Tooltip content={listUrlPreference.description} position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              aria-label={listUrlPreference.label}
              checked={preferences.syncListStateToUrl ?? false}
              onChange={(v) => setPreferences({ syncListStateToUrl: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 分栏选中项同步到地址栏 ── */}
      {matchesPref(
        ['地址栏', 'URL', '深链', '页面状态', '查询参数', '分享', '书签', '标签参数', 'tab参数', '选中项'],
        'syncPageStateToUrl',
      ) && (
        <PreferenceControl path="syncPageStateToUrl">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              分栏选中项同步到地址栏
              <Tooltip
                content="把文档、字典等分栏的选中项写入地址栏。关闭时，带选中项的链接仍可打开对应内容。"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.syncPageStateToUrl ?? false}
              onChange={(v) => setPreferences({ syncPageStateToUrl: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 退出登录确认 ── */}
      {matchesPref(['退出确认', '退出登录二次确认', '退出登录', '二次确认', '注销', '登出'], 'confirmLogout') && (
        <PreferenceControl path="confirmLogout">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              退出登录二次确认
              <Tooltip content="关闭后点击「退出登录」将直接退出，不再弹出确认框" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.confirmLogout ?? true}
              onChange={(v) => setPreferences({ confirmLogout: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {/* ── 弹窗点击遮罩关闭 ── */}
      {matchesPref(
        ['弹窗', '弹窗点击遮罩关闭', '模态框', '遮罩', '蒙层', '点击关闭', 'maskClosable', '误触'],
        'modalClickMaskToClose',
      ) && (
        <PreferenceControl path="modalClickMaskToClose">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              弹窗点击遮罩关闭
              <Tooltip
                content="开启后，点击弹窗外的遮罩区域可直接关闭弹窗（按 Esc 关闭不受影响）；关闭时需点击右上角或底部按钮，可防止误触丢失表单内容"
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.modalClickMaskToClose ?? false}
              onChange={(v) => setPreferences({ modalClickMaskToClose: v })}
            />
          </div>
        </PreferenceControl>
      )}

      {matchesPref(['多选框', '选择时', '布局', '单行', '自动换行', '下拉', '标签', '搜索'], 'multiSelectLayout') && (
        <PreferenceControl path="multiSelectLayout">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, whiteSpace: 'nowrap' }}>
              {preferenceDefinitionMap.multiSelectLayout.label}
              <Tooltip content={preferenceDefinitionMap.multiSelectLayout.description} position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <RadioGroup
              type="button"
              aria-label={preferenceDefinitionMap.multiSelectLayout.label}
              value={preferences.multiSelectLayout}
              onChange={(e) => setPreferences({ multiSelectLayout: e.target.value as MultiSelectLayout })}
              style={{ flexShrink: 0 }}
            >
              {preferenceDefinitionMap.multiSelectLayout.options?.map((option) => (
                <Radio key={option.value} value={option.value}>
                  {option.label}
                </Radio>
              ))}
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 文件默认视图 ── */}
      {matchesPref(['文件视图', '文件列表', '文件管理', '列表', '网格', '文件'], 'filesViewMode') && (
        <PreferenceControl path="filesViewMode">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>文件列表默认视图</span>
            <RadioGroup
              type="button"
              value={preferences.filesViewMode ?? 'list'}
              onChange={(e) => setPreferences({ filesViewMode: e.target.value as 'list' | 'grid' })}
            >
              <Radio value="list">列表</Radio>
              <Radio value="grid">网格</Radio>
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 文件预览方式 ── */}
      {matchesPref(['文件预览', '预览方式', '侧边栏', '弹窗', '文件'], 'filesPreviewMode') && (
        <PreferenceControl path="filesPreviewMode">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{preferenceDefinitionMap.filesPreviewMode.label}</span>
            <RadioGroup
              type="button"
              value={preferences.filesPreviewMode ?? 'sidebar'}
              onChange={(e) =>
                setPreferences({ filesPreviewMode: e.target.value as UserPreferences['filesPreviewMode'] })
              }
            >
              {preferenceDefinitionMap.filesPreviewMode.options?.map((option) => (
                <Radio key={option.value} value={option.value}>
                  {option.label}
                </Radio>
              ))}
            </RadioGroup>
          </div>
        </PreferenceControl>
      )}

      {/* ── 锁屏 ── */}
      {matchesPref(['锁屏', '屏幕锁', '密码', '锁定'], 'enableLockScreen') && (
        <PreferenceControl path="enableLockScreen">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              开启屏幕锁
              <Tooltip
                content={`开启后可通过 ${lockScreenKey} 快捷键或用户菜单锁定屏幕，解锁需输入密码`}
                position="right"
              >
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.enableLockScreen ?? false}
              onChange={(v) => {
                if (v) {
                  openLockPasswordModal('set');
                } else {
                  clearLockPassword();
                  setPreferences({ enableLockScreen: false });
                }
              }}
            />
          </div>
        </PreferenceControl>
      )}
      {(preferences.enableLockScreen ?? false) && matchesPref(['锁屏', '密码', '锁屏密码']) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>锁屏密码</span>
          <Button
            size="small"
            theme="light"
            onClick={() => {
              openLockPasswordModal(hasPassword() ? 'change' : 'set');
            }}
          >
            {hasPassword() ? '修改密码' : '设置密码'}
          </Button>
        </div>
      )}
      {(preferences.enableLockScreen ?? false) &&
        hasPassword() &&
        matchesPref(['自动锁屏', '锁屏', '无操作', '空闲', '闲置'], 'autoLockMinutes') && (
          <PreferenceControl path="autoLockMinutes">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                无操作自动锁屏
                <Tooltip content="超过设定时长没有任何鼠标/键盘操作时自动锁定屏幕" position="right">
                  <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
                </Tooltip>
              </span>
              <Select
                style={{ width: 110 }}
                value={autoLockMinutes}
                onChange={(v) => setPreferences({ autoLockMinutes: v as UserPreferences['autoLockMinutes'] })}
                optionList={[
                  { value: 0, label: '关闭' },
                  { value: 5, label: '5 分钟' },
                  { value: 10, label: '10 分钟' },
                  { value: 30, label: '30 分钟' },
                ]}
              />
            </div>
          </PreferenceControl>
        )}
    </PreferenceSection>
  );
}
