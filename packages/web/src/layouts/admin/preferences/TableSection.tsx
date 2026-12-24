import { Radio, RadioGroup, Select, Switch, Tooltip } from '@douyinfe/semi-ui';
import { Info } from 'lucide-react';
import { clearAllListFilterSnapshots } from '@/lib/list-filter-memory';
import type { TableSizePreference, UserPreferences } from '@/hooks/usePreferences';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import type { PrefsSectionBaseProps } from './shared';

// ── 表格 ──
export function PrefsTableSection({ prefSection, matchesPref, preferences, setPreferences }: PrefsSectionBaseProps) {
  return (
    <PreferenceSection title={prefSection('表格')}>
      {/* ── 表格设置 ── */}
      {matchesPref(
        ['表格', '边框', '斑马纹', '启用斑马纹', '表头', '表头背景', '尺寸', '分页', '列设置', '显示表格'],
        [
          'tableBordered',
          'tableStriped',
          'tableHeaderBackground',
          'tableSize',
          'tablePageSize',
          'showTableColumnSettings',
        ],
      ) && (
        <>
          <PreferenceControl path="tableBordered">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>显示表格边框</span>
              <Switch
                checked={preferences.tableBordered ?? true}
                onChange={(v) => setPreferences({ tableBordered: v })}
              />
            </div>
          </PreferenceControl>
          <PreferenceControl path="tableStriped">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>启用斑马纹</span>
              <Switch
                checked={preferences.tableStriped ?? false}
                onChange={(v) => setPreferences({ tableStriped: v })}
              />
            </div>
          </PreferenceControl>
          <PreferenceControl path="tableHeaderBackground">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>启用表头背景</span>
              <Switch
                checked={preferences.tableHeaderBackground ?? false}
                onChange={(v) => setPreferences({ tableHeaderBackground: v })}
              />
            </div>
          </PreferenceControl>
          <PreferenceControl path="tableSize">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>表格尺寸</span>
              <RadioGroup
                type="button"
                value={preferences.tableSize ?? 'default'}
                onChange={(e) => setPreferences({ tableSize: e.target.value as TableSizePreference })}
              >
                <Radio value="small">紧凑</Radio>
                <Radio value="middle">适中</Radio>
                <Radio value="default">宽松</Radio>
              </RadioGroup>
            </div>
          </PreferenceControl>
          <PreferenceControl path="tablePageSize">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>默认分页大小</span>
              <Select
                value={preferences.tablePageSize ?? 10}
                onChange={(v) => setPreferences({ tablePageSize: v as UserPreferences['tablePageSize'] })}
                style={{ width: 100 }}
                optionList={[10, 20, 50, 100].map((v) => ({ value: v, label: `${v} 条` }))}
              />
            </div>
          </PreferenceControl>
          <PreferenceControl path="showTableColumnSettings">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>显示表格列设置按钮</span>
              <Switch
                checked={preferences.showTableColumnSettings ?? true}
                onChange={(v) => setPreferences({ showTableColumnSettings: v })}
              />
            </div>
          </PreferenceControl>
        </>
      )}

      {/* ── 记住筛选条件 ── */}
      {matchesPref(['筛选', '筛选条件', '记住', '搜索条件', '恢复', '查询条件', '表格'], 'rememberListFilters') && (
        <PreferenceControl path="rememberListFilters">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              记住临时列表筛选条件
              <Tooltip content="恢复弹窗等临时列表上次提交的筛选条件，分页从第 1 页开始。" position="right">
                <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
              </Tooltip>
            </span>
            <Switch
              checked={preferences.rememberListFilters ?? false}
              onChange={(v) => {
                if (!v) clearAllListFilterSnapshots();
                setPreferences({ rememberListFilters: v });
              }}
            />
          </div>
        </PreferenceControl>
      )}
    </PreferenceSection>
  );
}
