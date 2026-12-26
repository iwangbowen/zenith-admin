import PageLoading from '@/components/PageLoading';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Banner, Button, Empty, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import { ExternalLink, Save, Settings2 } from 'lucide-react';
import { emptyIllustration } from '@/components/EmptyIllustration';
import DateTimeText from '@/components/DateTimeText';
import {
  CAPTCHA_COMPLEXITY_LABELS,
  CAPTCHA_PROVIDER_LABELS,
  SETTINGS_MODULES,
  isSettingsModuleKey,
  type SettingsModuleKey,
  type SettingsModuleMeta,
  type UiSettings,
} from '@zenith/shared/settings';
import { getPreferenceValue, preferenceDefinitions } from '@zenith/shared/preferences';
import { FILE_UPLOAD_DUPLICATE_POLICY_LABELS } from '@zenith/shared/platform';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { NavListItem, NavListPanel } from '@/components/NavListPanel';
import { SchemaForm, type SchemaFormProps } from '@/components/settings/SchemaForm';
import { SettingsEditorTools } from '@/components/settings/SettingsEditorTools';
import { useSettingsEditor } from '@/hooks/useSettingsEditor';
import { useUrlSelectionState } from '@/hooks/useUrlSelectionState';
import { useSaveSettings, useSettings, useSettingsModules } from '@/hooks/queries/settings';
import { PreferencePolicyEditor } from './PreferencePolicyEditor';
import { UploadMimeTypesInput } from './UploadMimeTypesInput';

const { Text, Title } = Typography;

/** 枚举字段展示文案（键 = 字段路径）；有专用页面的模块不经通用表单，这里只登记通用页会渲染的 */
const ENUM_LABELS: Record<string, Record<string, string>> = {
  captchaComplexity: CAPTCHA_COMPLEXITY_LABELS,
  captchaProvider: CAPTCHA_PROVIDER_LABELS,
  uploadDuplicatePolicy: FILE_UPLOAD_DUPLICATE_POLICY_LABELS,
};

const SCOPE_LABELS = { platform: '平台级', tenant: '租户级' } as const;
type ConfirmModuleLeave = (action: () => void) => void;
const FILE_SETTINGS_CONTROLS: SchemaFormProps['controls'] = {
  uploadAllowedTypes: (props) => <UploadMimeTypesInput {...props} />,
};

/**
 * 通用设置页：左侧模块清单（按权限 / License 过滤），右侧由模块 Zod schema 驱动的表单。
 * 有专用页面的模块（身份安全 / 网盘 / 知识库 / IP 访问控制）在右侧只给跳转入口。
 * 页面级全局配置表单，不走 useEditModal（无弹窗、保存后不关闭）。
 */
export default function SettingsPage() {
  const modulesQuery = useSettingsModules();
  const modules = useMemo(() => modulesQuery.data ?? [], [modulesQuery.data]);
  const [selectedKey, setSelectedKey] = useUrlSelectionState('module');
  const leaveGuard = useRef<ConfirmModuleLeave>((action) => action());
  // 窄屏单栏下若沿用桌面端「默认选中首项」会直接落到详情，列表反而要点返回才能看到；
  // 布局形态参与选中派生，故用 state
  const [isNarrowLayout, setIsNarrowLayout] = useState(false);

  // URL 深链值优先；无深链时桌面端回退首项（默认选中不入 URL），窄屏不自动选中
  const explicitMeta =
    selectedKey !== null && isSettingsModuleKey(selectedKey)
      ? (modules.find((m) => m.module === selectedKey) ?? null)
      : null;
  const activeMeta = explicitMeta ?? (isNarrowLayout ? null : (modules[0] ?? null));
  const activeKey: SettingsModuleKey | null = activeMeta?.module ?? null;

  // 清单不分页且无详情接口兜底：等数据落定再判定深链目标不存在（非法 key / 无权限）并清参，避免在途误清
  useEffect(() => {
    if (selectedKey === null || explicitMeta !== null) return;
    if (modulesQuery.data && !modulesQuery.isFetching) setSelectedKey(null);
  }, [selectedKey, explicitMeta, modulesQuery.data, modulesQuery.isFetching, setSelectedKey]);

  return (
    <div className="page-container page-container--stretch">
      <MasterDetailLayout
        defaultSize={260}
        minSize={200}
        maxSize={400}
        persistKey="system-settings"
        style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
        showDetail={activeKey !== null}
        onBack={() => leaveGuard.current(() => setSelectedKey(null))}
        onResponsiveChange={setIsNarrowLayout}
        master={
          <NavListPanel<SettingsModuleMeta>
            title="设置模块"
            loading={modulesQuery.isLoading}
            emptyText="没有可访问的设置模块"
            dataSource={modules}
            renderItem={(item) => (
              <NavListItem
                key={item.module}
                active={item.module === activeKey}
                onClick={() => {
                  if (item.module !== activeKey) leaveGuard.current(() => setSelectedKey(item.module));
                }}
                icon={<Settings2 size={16} />}
                primary={item.title}
                secondary={item.version > 0 ? `v${item.version}` : undefined}
                meta={
                  <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                    <Tag size="small" color={item.scope === 'tenant' ? 'blue' : 'grey'}>
                      {SCOPE_LABELS[item.scope]}
                    </Tag>
                    {item.overriddenCount > 0 ? (
                      <Tag size="small" color="orange">
                        {item.overriddenCount} 项覆盖
                      </Tag>
                    ) : null}
                  </span>
                }
                extra={
                  item.page ? (
                    <Tooltip content="有专用设置页面">
                      <ExternalLink size={14} style={{ display: 'block', color: 'var(--semi-color-text-2)' }} />
                    </Tooltip>
                  ) : undefined
                }
                extraAlwaysVisible={Boolean(item.page)}
              />
            )}
          />
        }
        detail={
          activeKey && activeMeta ? (
            <ModuleDetail key={activeKey} module={activeKey} meta={activeMeta} leaveGuard={leaveGuard} />
          ) : (
            <div style={{ padding: 48 }}>
              <Empty {...emptyIllustration('NoContent', 120)} description="选择左侧模块查看或修改设置" />
            </div>
          )
        }
      />
    </div>
  );
}

function ModuleDetail({
  module,
  meta,
  leaveGuard,
}: {
  readonly module: SettingsModuleKey;
  readonly meta: SettingsModuleMeta;
  readonly leaveGuard: RefObject<ConfirmModuleLeave>;
}) {
  const navigate = useNavigate();
  const def = SETTINGS_MODULES[module];
  const query = useSettings(module);
  const save = useSaveSettings(module);
  const envelope = query.data;
  const editor = useSettingsEditor(module, envelope);
  useEffect(() => {
    leaveGuard.current = editor.confirmLeave;
    return () => {
      leaveGuard.current = (action) => action();
    };
  }, [editor.confirmLeave, leaveGuard]);
  const value = editor.value as Record<string, unknown>;
  const dirty = editor.dirty;
  const uiValue = module === 'ui' && value ? (value as UiSettings) : null;
  const savedUi = module === 'ui' && envelope ? (envelope.effective as UiSettings) : null;
  const changedPreferences =
    uiValue && savedUi
      ? preferenceDefinitions.filter(
          ({ path }) =>
            getPreferenceValue(uiValue.preferences.defaults, path) !==
              getPreferenceValue(savedUi.preferences.defaults, path) ||
            getPreferenceValue(uiValue.preferences.allowUserOverride, path) !==
              getPreferenceValue(savedUi.preferences.allowUserOverride, path),
        )
      : [];
  const forcedChanges = changedPreferences.filter(
    ({ path }) => uiValue && !getPreferenceValue(uiValue.preferences.allowUserOverride, path),
  ).length;

  async function handleSave() {
    if (await editor.save((body) => save.mutateAsync({ body }))) Toast.success('设置已保存');
  }

  return (
    <MasterDetailLayout.Body padding={24}>
      <div style={{ maxWidth: module === 'ui' ? 1040 : 760 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 16,
            marginBottom: 8,
          }}
        >
          <div>
            <Title heading={5} style={{ margin: 0 }}>
              {def.title}
            </Title>
            <Text type="tertiary">{def.description}</Text>
          </div>
          {!meta.page && meta.canWrite ? (
            <Button
              theme="solid"
              icon={<Save size={14} />}
              loading={save.isPending}
              disabled={!dirty}
              onClick={() => void handleSave()}
            >
              保存
            </Button>
          ) : null}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <Tag color={meta.scope === 'tenant' ? 'blue' : 'grey'}>{SCOPE_LABELS[meta.scope]}</Tag>
          {meta.feature ? <Tag>License 特性：{meta.feature}</Tag> : null}
          {meta.overriddenCount > 0 ? <Tag color="orange">{meta.overriddenCount} 项覆盖</Tag> : null}
          {envelope?.updatedAt ? (
            <Text type="tertiary" size="small">
              最后修改 <DateTimeText value={envelope.updatedAt} />
            </Text>
          ) : null}
        </div>
        <SettingsEditorTools
          module={module}
          editor={editor}
          canWrite={!meta.page && meta.canWrite}
          saving={save.isPending}
          onReload={query.refetch}
        />

        {meta.page ? (
          <Banner
            type="info"
            closeIcon={null}
            description={
              <span>
                该模块有专用设置页面，请前往
                <Text
                  link
                  onClick={() => {
                    if (meta.page) void navigate({ href: meta.page });
                  }}
                  style={{ margin: '0 4px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  {def.title}
                  <ExternalLink size={12} />
                </Text>
                修改。
              </span>
            }
          />
        ) : null}
        {!meta.page && !meta.canWrite ? (
          <Banner
            type="warning"
            closeIcon={null}
            description={
              meta.scope === 'platform'
                ? '平台级设置仅平台管理员可修改，当前为只读。'
                : '当前账号没有修改权限，当前为只读。'
            }
          />
        ) : null}
        {changedPreferences.length > 0 ? (
          <Banner
            type="info"
            closeIcon={null}
            description={`待保存 ${changedPreferences.length} 项偏好策略，其中 ${forcedChanges} 项将统一使用系统值；允许修改的项目保留用户已有选择。`}
          />
        ) : null}

        {query.isLoading ? (
          <PageLoading inline />
        ) : (
          <>
            {envelope && value ? (
              <>
                <SchemaForm
                  schema={module === 'ui' ? SETTINGS_MODULES.ui.schema.omit({ preferences: true }) : def.schema}
                  value={value}
                  inheritedValue={editor.base?.inherited as Record<string, unknown>}
                  overriddenPaths={editor.overriddenPaths}
                  onFieldChange={editor.setField}
                  onRevert={editor.revert}
                  disabled={Boolean(meta.page) || !meta.canWrite || save.isPending}
                  enumLabels={ENUM_LABELS}
                  controls={module === 'files' ? FILE_SETTINGS_CONTROLS : undefined}
                />
                {uiValue ? (
                  <PreferencePolicyEditor
                    value={uiValue.preferences}
                    onFieldChange={(path, next) => editor.setField(`preferences.${path}`, next)}
                    overriddenPaths={editor.overriddenPaths}
                    onRevert={(path) => editor.revert(`preferences.${path}`)}
                    disabled={!meta.canWrite || save.isPending}
                  />
                ) : null}
              </>
            ) : null}
          </>
        )}
      </div>
    </MasterDetailLayout.Body>
  );
}
