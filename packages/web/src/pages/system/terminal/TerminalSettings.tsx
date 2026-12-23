import type { ReactNode } from 'react';
import { SideSheet, Select, InputNumber, Button, Radio, RadioGroup, Switch, Tooltip } from '@douyinfe/semi-ui';
import { Info, RotateCcw } from 'lucide-react';
import { useTerminalPreferences } from './useTerminalPreferences';
import type { TerminalPreferences } from '@/hooks/usePreferences';
import { PreferenceControl, PreferenceSection } from '@/components/settings/SettingRow';
import { DARK_THEMES, LIGHT_THEMES, FONT_FAMILY_PRESETS } from './themes';
import ThemePicker from './ThemePicker';

interface ShellOption {
  id: string;
  label: string;
}

interface TerminalSettingsProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly shells: ShellOption[];
}

type TerminalFieldKey = Exclude<keyof TerminalPreferences, 'favorites'>;

function LabelWithHint({ label, hint }: Readonly<{ label: string; hint?: string }>) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        flexShrink: 0,
        color: 'var(--semi-color-text-0)',
        fontSize: 13,
      }}
    >
      {label}
      {hint ? (
        <Tooltip content={hint} position="right">
          <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
        </Tooltip>
      ) : null}
    </span>
  );
}

/** 单行左右对齐设置项（与全局偏好设置抽屉同款布局） */
function InlineField({
  field,
  label,
  hint,
  children,
}: Readonly<{
  field: TerminalFieldKey;
  label: string;
  hint?: string;
  children: ReactNode;
}>) {
  return (
    <PreferenceControl path={`terminal.${field}`}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <LabelWithHint label={label} hint={hint} />
        {children}
      </div>
    </PreferenceControl>
  );
}

/** 块级预览设置项（仅用于多行主题卡片选择器） */
function BlockField({
  field,
  label,
  hint,
  children,
}: Readonly<{
  field: TerminalFieldKey;
  label: string;
  hint?: string;
  children: ReactNode;
}>) {
  return (
    <PreferenceControl path={`terminal.${field}`}>
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            marginBottom: 10,
            fontSize: 13,
            fontWeight: 500,
            color: 'var(--semi-color-text-0)',
          }}
        >
          <span>{label}</span>
          {hint ? (
            <Tooltip content={hint} position="right">
              <Info size={13} style={{ color: 'var(--semi-color-text-2)', cursor: 'help' }} />
            </Tooltip>
          ) : null}
        </div>
        {children}
      </div>
    </PreferenceControl>
  );
}

export default function TerminalSettings({ visible, onClose, shells }: TerminalSettingsProps) {
  const { terminal, setTerminalPref, resetTerminalPreferences, canEditTerminalPreferences, hasTerminalOverrides } =
    useTerminalPreferences();
  const isSideTab = terminal.tabPosition === 'right' || terminal.tabPosition === 'left';

  return (
    <SideSheet
      className="preferences-sidesheet"
      title="终端设置"
      visible={visible && canEditTerminalPreferences}
      onCancel={onClose}
      width={400}
      placement="right"
    >
      <div className="preferences-sidesheet__body">
        <PreferenceSection title={<div className="prefs-section-title">基础与界面</div>}>
          <InlineField field="defaultShell" label="默认 Shell">
            <Select
              value={shells.some((s) => s.id === terminal.defaultShell) ? terminal.defaultShell : ''}
              onChange={(v) => setTerminalPref({ defaultShell: typeof v === 'string' ? v : '' })}
              style={{ width: 156 }}
            >
              <Select.Option value="">服务器默认</Select.Option>
              {shells.map((s) => (
                <Select.Option key={s.id} value={s.id}>
                  {s.label}
                </Select.Option>
              ))}
            </Select>
          </InlineField>

          <InlineField field="tabPosition" label="标签栏位置">
            <Select
              value={terminal.tabPosition}
              onChange={(v) => setTerminalPref({ tabPosition: v as TerminalPreferences['tabPosition'] })}
              style={{ width: 156 }}
            >
              <Select.Option value="top">顶部</Select.Option>
              <Select.Option value="left">左侧</Select.Option>
              <Select.Option value="right">右侧（VS Code）</Select.Option>
              <Select.Option value="bottom">底部</Select.Option>
            </Select>
          </InlineField>

          {isSideTab && (
            <InlineField field="tabCollapsed" label="侧边标签栏折叠为图标">
              <Switch checked={terminal.tabCollapsed ?? false} onChange={(v) => setTerminalPref({ tabCollapsed: v })} />
            </InlineField>
          )}

          <InlineField field="showStatusBar" label="显示终端状态栏" hint="显示连接、路径、尺寸、录屏与重连状态">
            <Switch checked={terminal.showStatusBar ?? true} onChange={(v) => setTerminalPref({ showStatusBar: v })} />
          </InlineField>
        </PreferenceSection>

        <PreferenceSection title={<div className="prefs-section-title">外观主题</div>}>
          <BlockField
            field="themeDark"
            label="暗色模式主题"
            hint="主题随应用明暗模式自动切换，可分别为亮 / 暗模式指定配色"
          >
            <ThemePicker
              themes={DARK_THEMES}
              value={terminal.themeDark}
              onChange={(id) => setTerminalPref({ themeDark: id as TerminalPreferences['themeDark'] })}
            />
          </BlockField>

          <BlockField field="themeLight" label="亮色模式主题">
            <ThemePicker
              themes={LIGHT_THEMES}
              value={terminal.themeLight}
              onChange={(id) => setTerminalPref({ themeLight: id as TerminalPreferences['themeLight'] })}
            />
          </BlockField>
        </PreferenceSection>

        <PreferenceSection title={<div className="prefs-section-title">字体与排版</div>}>
          <InlineField field="fontFamily" label="字体">
            <Select
              value={terminal.fontFamily}
              onChange={(v) => setTerminalPref({ fontFamily: typeof v === 'string' ? v : terminal.fontFamily })}
              style={{ width: 172 }}
              filter
              allowCreate
            >
              {FONT_FAMILY_PRESETS.map((f) => (
                <Select.Option key={f.label} value={f.value}>
                  {f.label}
                </Select.Option>
              ))}
            </Select>
          </InlineField>

          <InlineField field="fontSize" label="字号">
            <InputNumber
              size="small"
              value={terminal.fontSize}
              min={10}
              max={28}
              step={1}
              suffix="px"
              onChange={(v) => setTerminalPref({ fontSize: Number(v) || 14 })}
              style={{ width: 112 }}
            />
          </InlineField>

          <InlineField field="lineHeight" label="行高">
            <InputNumber
              size="small"
              value={terminal.lineHeight}
              min={1}
              max={2}
              step={0.1}
              onChange={(v) => setTerminalPref({ lineHeight: Number(v) || 1.2 })}
              style={{ width: 112 }}
            />
          </InlineField>

          <InlineField field="letterSpacing" label="字母间距">
            <InputNumber
              size="small"
              value={terminal.letterSpacing ?? 0}
              min={0}
              max={8}
              step={0.5}
              suffix="px"
              onChange={(v) => setTerminalPref({ letterSpacing: Number(v) || 0 })}
              style={{ width: 112 }}
            />
          </InlineField>

          <InlineField field="fontWeight" label="字体粗细">
            <Select
              value={terminal.fontWeight ?? 'normal'}
              onChange={(v) => setTerminalPref({ fontWeight: v as TerminalPreferences['fontWeight'] })}
              style={{ width: 120 }}
            >
              <Select.Option value="normal">正常</Select.Option>
              <Select.Option value="bold">粗体</Select.Option>
              <Select.Option value="600">半粗（600）</Select.Option>
              <Select.Option value="300">细体（300）</Select.Option>
            </Select>
          </InlineField>

          <InlineField field="cursorStyle" label="光标样式">
            <RadioGroup
              type="button"
              value={terminal.cursorStyle ?? 'block'}
              onChange={(e) =>
                setTerminalPref({ cursorStyle: (e.target.value as 'block' | 'underline' | 'bar') ?? 'block' })
              }
            >
              <Radio value="block">块状</Radio>
              <Radio value="underline">下划线</Radio>
              <Radio value="bar">竖线</Radio>
            </RadioGroup>
          </InlineField>

          <InlineField field="cursorBlink" label="光标闪烁">
            <Switch checked={terminal.cursorBlink ?? true} onChange={(v) => setTerminalPref({ cursorBlink: v })} />
          </InlineField>
        </PreferenceSection>

        <PreferenceSection title={<div className="prefs-section-title">行为与渲染</div>}>
          <InlineField field="scrollback" label="滚回行数">
            <InputNumber
              size="small"
              value={terminal.scrollback ?? 5000}
              min={100}
              max={100000}
              step={1000}
              suffix="行"
              onChange={(v) => setTerminalPref({ scrollback: Number(v) || 5000 })}
              style={{ width: 120 }}
            />
          </InlineField>

          <InlineField field="fastScrollSensitivity" label="快速滚动倍率" hint="按住 Alt 键滚动鼠标滚轮时的加速倍率">
            <InputNumber
              size="small"
              value={terminal.fastScrollSensitivity ?? 5}
              min={1}
              max={20}
              step={1}
              suffix="x"
              onChange={(v) => setTerminalPref({ fastScrollSensitivity: Number(v) || 5 })}
              style={{ width: 112 }}
            />
          </InlineField>

          <InlineField field="copyOnSelect" label="选中自动复制" hint="选中文本后自动复制到剪贴板">
            <Switch checked={terminal.copyOnSelect ?? false} onChange={(v) => setTerminalPref({ copyOnSelect: v })} />
          </InlineField>

          <InlineField
            field="rightClickSelectsWord"
            label="右键选词"
            hint="开启后右键选中光标处单词，关闭则弹出终端菜单"
          >
            <Switch
              checked={terminal.rightClickSelectsWord ?? false}
              onChange={(v) => setTerminalPref({ rightClickSelectsWord: v })}
            />
          </InlineField>

          <InlineField
            field="rendererType"
            label="渲染模式"
            hint="Canvas 兼容性好；WebGL 由 GPU 加速、大量输出时帧率更高（新开终端生效）"
          >
            <RadioGroup
              type="button"
              value={terminal.rendererType ?? 'canvas'}
              onChange={(e) => setTerminalPref({ rendererType: (e.target.value as 'canvas' | 'webgl') ?? 'canvas' })}
            >
              <Radio value="canvas">Canvas</Radio>
              <Radio value="webgl">WebGL</Radio>
            </RadioGroup>
          </InlineField>

          <InlineField
            field="minimumContrastRatio"
            label="最小对比度"
            hint="强制前景色与背景色的对比度达标（1 为不限制，WCAG AA = 4.5，AAA = 7）"
          >
            <InputNumber
              size="small"
              value={terminal.minimumContrastRatio ?? 1}
              min={1}
              max={21}
              step={1}
              onChange={(v) => setTerminalPref({ minimumContrastRatio: Number(v) || 1 })}
              style={{ width: 120 }}
              formatter={(v) => (Number(v) <= 1 ? '1（不限）' : `${v}:1`)}
              parser={(v) => (v ? v.replace(/（.*|\s*:1.*/, '') : '')}
            />
          </InlineField>
        </PreferenceSection>

        <div className="prefs-reset-btn">
          <Button
            theme="light"
            icon={<RotateCcw size={14} />}
            onClick={resetTerminalPreferences}
            disabled={!hasTerminalOverrides}
            block
          >
            跟随系统默认（保留收藏）
          </Button>
        </div>
      </div>
    </SideSheet>
  );
}
