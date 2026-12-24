/* oxlint-disable react/only-export-components -- 标签颜色常量与复制助手随对话框同文件（无缓存副作用） */
import { useRef, useState } from 'react';
import {
  Button,
  Card,
  Col,
  Form,
  Modal,
  Row,
  Select,
  SideSheet,
  Space,
  Spin,
  Tag,
  Toast,
  Typography,
  Upload,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import PageLoading from '@/components/PageLoading';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import { UploadCloud } from 'lucide-react';
import {
  APP_ARCH_LABELS,
  APP_ARCH_OPTIONS,
  APP_ARTIFACT_KIND_LABELS,
  APP_FILE_ARTIFACT_KINDS,
  APP_KIND_LABELS,
  APP_KIND_OPTIONS,
  APP_PLATFORM_LABELS,
  APP_PLATFORM_OPTIONS,
  APP_RELEASE_CHANNEL_LABELS,
  APP_RELEASE_STATUS_LABELS,
  publicAppReleaseContract,
  type AppArch,
  type AppArtifact,
  type AppFileArtifactKind,
  type AppPlatform,
  type AppRelease,
  type AppReleaseChannel,
  type AppReleaseStatus,
  type ClientApp,
  type CreateClientAppInput,
} from '@zenith/shared/ops';
import { formatBytes } from '@zenith/shared/core';
import ConfigurableTable from '@/components/ConfigurableTable';
import AppModal from '@/components/AppModal';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { CreateButton } from '@/components/toolbar-controls';
import { deleteAction, listTableProps, useStatusToggle } from '@/components/list-page';
import { SliderInput } from '@/components/SliderInput';
import { EditFormModal } from '@/components/EditFormModal';
import { EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { copyTextWithToast } from '@/utils/clipboard';
import { urlOf } from '@/lib/contract-query';
import { useEditModal } from '@/hooks/useEditModal';
import { usePermission } from '@/hooks/usePermission';
import {
  useAddExternalArtifact,
  useAppReleaseDetail,
  useClientAppList,
  useDeleteAppArtifact,
  useDeleteClientApps,
  useSaveClientApp,
  useSetAppReleaseRollout,
  useUploadAppArtifact,
} from '@/hooks/queries/app-releases';

const { Text } = Typography;

/** 应用版本管理的应用/制品/灰度对话框（原 AppReleasesPage.tsx 内嵌）。 */
export const CHANNEL_TAG_COLORS: Record<AppReleaseChannel, 'green' | 'orange' | 'grey'> = {
  stable: 'green',
  beta: 'orange',
  internal: 'grey',
};

export const STATUS_TAG_COLORS: Record<AppReleaseStatus, 'grey' | 'green' | 'red'> = {
  draft: 'grey',
  published: 'green',
  revoked: 'red',
};

/** 复制托管制品的公开下载链接（external 直接复制外链） */
export function copyArtifactLink(release: AppRelease, artifact: AppArtifact) {
  const url =
    artifact.kind === 'external' && artifact.externalUrl
      ? artifact.externalUrl
      : `${window.location.origin}${urlOf(publicAppReleaseContract.download, {
          params: {
            app: release.appKey ?? '',
            channel: release.channel,
            platform: artifact.platform,
            filename: artifact.fileName,
          },
        })}`;
  void copyTextWithToast(url, { success: '下载链接已复制', error: '复制失败' });
}

// ─── 应用管理对话框（应用是轻量配置，列表 + 行内编辑对话框即可）────────────────

export function AppsManageModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { hasPermission } = usePermission();
  const listQuery = useClientAppList({ page: 1, pageSize: 100 }, visible);

  const modal = useEditModal<ClientApp, Partial<CreateClientAppInput>>({
    entityName: '应用',
    save: useSaveClientApp(),
    defaults: { kind: 'client' },
    toValues: (r) => ({ appKey: r.appKey, name: r.name, description: r.description ?? '', kind: r.kind }),
  });
  const toggleMutation = useSaveClientApp();
  const deleteMutation = useDeleteClientApps();

  const canUpdate = hasPermission('system:app-release:update');
  const status = useStatusToggle<ClientApp>({
    toggle: (record, enabled) =>
      toggleMutation.mutateAsync({ id: record.id, values: { status: enabled ? 'enabled' : 'disabled' } }),
    confirmDisable: (record) => ({
      title: '确认停用',
      content: `停用后「${record.name}」的公开升级接口将不可用，确认停用？`,
    }),
    disabled: !canUpdate,
  });

  const columns: ColumnProps<ClientApp>[] = [
    { title: 'appKey', dataIndex: 'appKey', width: 160, render: renderEllipsis },
    { title: '名称', dataIndex: 'name', minWidth: 150, render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'kind',
      width: 110,
      render: (v: ClientApp['kind']) => (
        <Tag color={v === 'service' ? 'purple' : 'blue'} size="small">
          {APP_KIND_LABELS[v]}
        </Tag>
      ),
    },
    { title: '版本数', dataIndex: 'releaseCount', width: 80 },
    {
      title: '最新版本',
      dataIndex: 'latestVersion',
      width: 100,
      render: (v: string | null) => v ?? EMPTY_PLACEHOLDER,
    },
    status.column(),
    createOperationColumn<ClientApp>({
      width: 150,
      actions: (record) => [
        ...(canUpdate ? [{ key: 'edit', label: '编辑', onClick: () => modal.openEdit(record) }] : []),
        deleteAction({
          hidden: !hasPermission('system:app-release:delete'),
          title: `确定要删除应用「${record.name}」吗？`,
          content: '需先删除该应用下的全部版本，删除后客户端将无法再检查更新',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  return (
    <>
      <Modal title="应用管理" visible={visible} onCancel={onClose} footer={null} closeOnEsc width={760}>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
          <CreateButton permission="system:app-release:create" onClick={modal.openCreate}>
            新增应用
          </CreateButton>
        </div>
        <ConfigurableTable
          columnSettingsKey="client-apps"
          columns={columns}
          {...listTableProps(listQuery, { empty: '暂无应用，先创建一个（如 zenith-desktop）' })}
        />
      </Modal>

      <EditFormModal modal={modal} width={560}>
        <Form.Input
          field="appKey"
          label="应用标识"
          placeholder="如 zenith-desktop（客户端用它检查更新，创建后不可修改）"
          disabled={modal.isEdit}
          rules={[
            { required: true, message: '应用标识不能为空' },
            { pattern: /^[a-z0-9][a-z0-9-]*$/, message: '仅允许小写字母、数字与连字符' },
          ]}
        />
        <Form.Input
          field="name"
          label="应用名称"
          placeholder="请输入应用名称"
          rules={[{ required: true, message: '名称不能为空' }]}
        />
        <Form.Select
          field="kind"
          label="应用类型"
          optionList={APP_KIND_OPTIONS}
          disabled={modal.isEdit}
          extraText="服务端应用的已发布部署包可在「系统运维 → 应用部署」中推送到主机"
        />
        <Form.TextArea field="description" label="描述" placeholder="选填" rows={2} maxCount={500} />
      </EditFormModal>
    </>
  );
}

// ─── 制品抽屉 ─────────────────────────────────────────────────────────────────

function ExternalArtifactModal({
  releaseId,
  visible,
  onClose,
}: {
  releaseId: number;
  visible: boolean;
  onClose: () => void;
}) {
  // 不用 useEditModal：这是绑定 releaseId 的子资源创建表单，save 契约是
  // { releaseId, values } 而非标准 CRUD 的 { id, values }
  const formApiRef = useRef<FormApi | null>(null);
  const addMutation = useAddExternalArtifact();

  async function handleOk() {
    const api = formApiRef.current;
    if (!api) return;
    let values: { platform: AppPlatform; arch: AppArch; externalUrl: string; fileName: string };
    try {
      values = (await api.validate()) as typeof values;
    } catch {
      return;
    }
    await addMutation.mutateAsync({ params: { id: releaseId }, body: values });
    Toast.success('外链制品已添加');
    onClose();
  }

  return (
    <AppModal
      title="添加外链制品"
      visible={visible}
      onOk={() => void handleOk()}
      onCancel={onClose}
      okButtonProps={{ loading: addMutation.isPending }}
      width={560}
    >
      <Form
        getFormApi={(api) => {
          formApiRef.current = api;
        }}
        labelPosition="left"
        labelWidth={90}
        allowEmpty
        initValues={{ platform: 'ios', arch: 'universal' }}
      >
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="platform"
              label="平台"
              style={{ width: '100%' }}
              optionList={APP_PLATFORM_OPTIONS}
              rules={[{ required: true, message: '请选择平台' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Select field="arch" label="架构" style={{ width: '100%' }} optionList={APP_ARCH_OPTIONS} />
          </Col>
        </Row>
        <Form.Input
          field="externalUrl"
          label="外部链接"
          placeholder="App Store / TestFlight 等下载页地址"
          rules={[{ required: true, message: '外部链接不能为空' }]}
        />
        <Form.Input
          field="fileName"
          label="显示名"
          placeholder="如 App Store（对外展示与去重用）"
          rules={[{ required: true, message: '显示名不能为空' }]}
        />
      </Form>
    </AppModal>
  );
}

export function ArtifactsSheet({ releaseId, onClose }: { releaseId: number | null; onClose: () => void }) {
  const { hasPermission } = usePermission();
  const detailQuery = useAppReleaseDetail(releaseId ?? undefined, releaseId != null);
  const release = detailQuery.data ?? null;

  const [uploadPlatform, setUploadPlatform] = useState<AppPlatform>('windows');
  const [uploadArch, setUploadArch] = useState<AppArch>('x64');
  const [uploadKind, setUploadKind] = useState<AppFileArtifactKind>('installer');
  const [externalVisible, setExternalVisible] = useState(false);

  const uploadMutation = useUploadAppArtifact();
  const deleteMutation = useDeleteAppArtifact();

  const canCreate = hasPermission('system:app-release:create');
  const canDelete = hasPermission('system:app-release:delete');

  const columns: ColumnProps<AppArtifact>[] = [
    { title: '平台', dataIndex: 'platform', width: 90, render: (v: AppPlatform) => APP_PLATFORM_LABELS[v] },
    { title: '架构', dataIndex: 'arch', width: 80, render: (v: AppArch) => APP_ARCH_LABELS[v] },
    {
      title: '类型',
      dataIndex: 'kind',
      width: 100,
      render: (v: AppArtifact['kind']) => (
        <Tag color={v === 'metadata' ? 'grey' : 'blue'} size="small">
          {APP_ARTIFACT_KIND_LABELS[v]}
        </Tag>
      ),
    },
    { title: '文件名', dataIndex: 'fileName', minWidth: 220, render: renderEllipsis },
    {
      title: '大小',
      dataIndex: 'size',
      width: 90,
      render: (v: number, record: AppArtifact) => (record.kind === 'external' ? EMPTY_PLACEHOLDER : formatBytes(v)),
    },
    { title: '下载量', dataIndex: 'downloadCount', width: 80 },
    createOperationColumn<AppArtifact>({
      width: 180,
      actions: (record) => [
        {
          key: 'copy',
          label: '复制链接',
          onClick: () => {
            if (release) copyArtifactLink(release, record);
          },
        },
        deleteAction({
          hidden: !canDelete,
          title: `确定要删除制品「${record.fileName}」吗？`,
          content: '删除后该文件立即不可下载',
          run: () => deleteMutation.mutateAsync({ params: { id: record.id }, releaseId: record.releaseId }),
        }),
      ],
    }),
  ];

  return (
    <SideSheet
      title={release ? `制品管理 · ${release.appName ?? ''} v${release.version}` : '制品管理'}
      visible={releaseId != null}
      onCancel={onClose}
      width={820}
      closeOnEsc
    >
      {detailQuery.isFetching && !release ? (
        <PageLoading inline />
      ) : (
        <>
          {release && (
            <Space style={{ marginBottom: 12 }} spacing={8}>
              <Tag color={CHANNEL_TAG_COLORS[release.channel]} size="small">
                {APP_RELEASE_CHANNEL_LABELS[release.channel]}
              </Tag>
              <Tag color={STATUS_TAG_COLORS[release.status]} size="small">
                {APP_RELEASE_STATUS_LABELS[release.status]}
              </Tag>
              <Text type="tertiary" size="small">
                electron-updater feed：{publicAppReleaseContract.basePath}/{release.appKey}/{release.channel}/
                {'{platform}'}/latest.yml
              </Text>
            </Space>
          )}

          {canCreate && (
            <Card style={{ marginBottom: 12 }} bodyStyle={{ padding: 12 }}>
              <Space wrap spacing={8} style={{ marginBottom: 8 }}>
                <Select
                  prefix="平台"
                  value={uploadPlatform}
                  onChange={(v) => setUploadPlatform(v as AppPlatform)}
                  optionList={APP_PLATFORM_OPTIONS}
                  style={{ width: 150 }}
                />
                <Select
                  prefix="架构"
                  value={uploadArch}
                  onChange={(v) => setUploadArch(v as AppArch)}
                  optionList={APP_ARCH_OPTIONS}
                  style={{ width: 130 }}
                />
                <Select
                  prefix="类型"
                  value={uploadKind}
                  onChange={(v) => setUploadKind(v as AppFileArtifactKind)}
                  optionList={APP_FILE_ARTIFACT_KINDS.map((k) => ({ value: k, label: APP_ARTIFACT_KIND_LABELS[k] }))}
                  style={{ width: 150 }}
                />
                <Button theme="light" onClick={() => setExternalVisible(true)}>
                  添加外链制品
                </Button>
              </Space>
              <Upload
                action=""
                limit={1}
                showUploadList={false}
                disabled={uploadMutation.isPending || releaseId == null}
                draggable
                customRequest={async ({ fileInstance, onProgress, onSuccess, onError }) => {
                  if (releaseId == null) return;
                  try {
                    await uploadMutation.mutateAsync({
                      releaseId,
                      file: fileInstance,
                      platform: uploadPlatform,
                      arch: uploadArch,
                      kind: uploadKind,
                      onProgress: (percent) => onProgress?.({ total: 100, loaded: percent }),
                    });
                    Toast.success('上传成功');
                    onSuccess?.({});
                  } catch {
                    onError?.({ status: 0 });
                  }
                }}
              >
                <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--semi-color-text-2)' }}>
                  {uploadMutation.isPending ? (
                    <Spin />
                  ) : (
                    <>
                      <UploadCloud size={26} style={{ marginBottom: 6 }} />
                      <div>点击或拖拽上传制品（安装包 / 热更包 / latest.yml / blockmap）</div>
                    </>
                  )}
                </div>
              </Upload>
            </Card>
          )}

          <ConfigurableTable
            bordered
            columnSettingsKey="app-release-artifacts"
            columns={columns}
            dataSource={release?.artifacts ?? []}
            loading={detailQuery.isFetching}
            rowKey="id"
            size="small"
            pagination={false}
            empty="暂无制品，上传安装包或添加外链后才能发布"
            onRefresh={() => void detailQuery.refetch()}
            refreshLoading={detailQuery.isFetching}
          />
        </>
      )}

      {releaseId != null && (
        <ExternalArtifactModal
          releaseId={releaseId}
          visible={externalVisible}
          onClose={() => setExternalVisible(false)}
        />
      )}
    </SideSheet>
  );
}

// ─── 灰度调整对话框 ───────────────────────────────────────────────────────────

export function RolloutModal({ release, onClose }: { release: AppRelease | null; onClose: () => void }) {
  const rolloutMutation = useSetAppReleaseRollout();
  const [percent, setPercent] = useState<number | null>(null);
  const releaseId = release?.id ?? null;
  // 未拖动前显示当前值
  const effectivePercent = percent ?? release?.rolloutPercent ?? 100;

  return (
    <Modal
      title={release ? `调整灰度 · v${release.version}` : '调整灰度'}
      visible={release != null}
      onOk={async () => {
        if (releaseId == null) return;
        await rolloutMutation.mutateAsync({ params: { id: releaseId }, body: { rolloutPercent: effectivePercent } });
        Toast.success(`灰度已调整为 ${effectivePercent}%`);
        onClose();
      }}
      onCancel={onClose}
      okButtonProps={{ loading: rolloutMutation.isPending }}
      closeOnEsc
      afterClose={() => setPercent(null)}
      width={480}
    >
      <Text type="tertiary" size="small">
        按设备标识哈希放量，同一设备对同一版本的命中结论恒定；未携带设备标识的客户端只在 100% 时可见。
      </Text>
      <div style={{ marginTop: 16 }}>
        <SliderInput value={effectivePercent} onChange={setPercent} min={0} max={100} suffix="%" />
      </div>
    </Modal>
  );
}
