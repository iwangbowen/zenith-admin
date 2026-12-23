import { FormJsonEditor } from '@/components/JsonEditor';
import { FormPasswordInput } from '@/components/PasswordInput';
import { useNavigate } from '@tanstack/react-router';
import { Button, Col, Form, Row, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Activity } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { createdAtColumn, EMPTY_PLACEHOLDER, renderEllipsis, useServerTableSort } from '@/utils/table-columns';
import { reportDatasourceSortFields } from '@zenith/shared/report';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  useBatchReportDatasourceStatus,
  useCloneReportDatasource,
  useDeleteReportDatasources,
  useRunReportDatasourceHealthCheck,
  useReportDatasourceList,
  useSaveReportDatasource,
  useTestReportDatasourceConnection,
} from '@/hooks/queries/report-datasources';
import {
  reportDatasourceContract,
  type ReportDatasource,
  type ReportDatasourceType,
  type ReportApiDatasourceConfig,
  type ReportExternalDbConfig,
} from '@zenith/shared/report';
import { REPORT_DATASOURCE_TYPE_OPTIONS, isExternalDbType } from '@zenith/shared/report';
import { useDictItems } from '@/hooks/useDictItems';
import { renderReportDatasourceTypeTag } from './report-datasource-ui';
import { ReportFolderFilter, ReportOwnerFilter } from './report-filters';
import { ReportOwnerFolderFields } from './report-form-fields';
import { useReportOwnerFolderOptions } from './report-lookups';
import { BatchStatusButtons, CreateButton } from '@/components/toolbar-controls';
import { abortSubmit } from '@/lib/abort-submit';
import {
  batchStatusHandler,
  deleteAction,
  ListSearchToolbar,
  useStatusToggle,
  useRowSelection,
} from '@/components/list-page';
import { useListPage } from '@/hooks/useListPage';
import { EditFormModal } from '@/components/EditFormModal';

export default function DataSourcesPage() {
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();
  const navigate = useNavigate();

  const { selectedRowKeys, clear: clearSelection, rowSelection } = useRowSelection();
  const { sort, sortColumn, changeSort } = useServerTableSort(reportDatasourceSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    contract: reportDatasourceContract,
    useList: useReportDatasourceList,
    extraQuery: sort,
    table: { empty: '暂无数据', rowSelection: hasPermission('report:datasource:update') ? rowSelection : undefined },
  });
  const { tableProps } = page;

  const { userOptions, folderOptions } = useReportOwnerFolderOptions('datasource');
  const saveMutation = useSaveReportDatasource();
  const toggleMutation = useSaveReportDatasource();
  const batchStatusMutation = useBatchReportDatasourceStatus();
  const cloneMutation = useCloneReportDatasource();
  const healthTaskMutation = useRunReportDatasourceHealthCheck();
  const deleteMutation = useDeleteReportDatasources();
  const testConnectionMutation = useTestReportDatasourceConnection();
  const statusToggle = useStatusToggle<ReportDatasource>({
    toggle: (record, checked) =>
      toggleMutation.mutateAsync({ id: record.id, values: { status: checked ? 'enabled' : 'disabled' } }),
    confirmDisable: (record) => ({ title: '确认停用', content: `停用后「${record.name}」将不可用于取数，确认停用？` }),
    disabled: !hasPermission('report:datasource:update'),
  });

  const datasourceModal = useEditModal<ReportDatasource, Record<string, unknown>>({
    entityName: '数据源',
    save: saveMutation,
    defaults: { type: 'api', method: 'GET', port: 3306, status: 'enabled' },
    labelWidth: 72,
    toValues: (record) => {
      const api = (record.config ?? {}) as ReportApiDatasourceConfig;
      const external = (record.config ?? {}) as ReportExternalDbConfig;
      return {
        name: record.name,
        type: record.type,
        url: api.url ?? '',
        method: api.method ?? 'GET',
        headersText: api.headers ? JSON.stringify(api.headers, null, 2) : '',
        host: external.host ?? '',
        port: external.port ?? (record.type === 'postgresql' ? 5432 : record.type === 'sqlserver' ? 1433 : 3306),
        database: external.database ?? '',
        user: external.user ?? '',
        password: '',
        ssl: external.ssl ?? false,
        ownerId: record.ownerId ?? undefined,
        folderId: record.folderId ?? undefined,
        status: record.status,
        remark: record.remark ?? '',
      };
    },
    beforeSave: (values) => {
      const type = values.type as ReportDatasourceType;
      let config: Record<string, unknown> = {};
      if (type === 'api') {
        const url = String(values.url ?? '').trim();
        if (!/^https?:\/\//i.test(url)) {
          Toast.error('请填写以 http:// 或 https:// 开头的 URL');
          abortSubmit('url');
        }
        let headers: Record<string, string> | undefined;
        const headersText = String(values.headersText ?? '').trim();
        if (headersText) {
          try {
            headers = JSON.parse(headersText);
          } catch {
            Toast.error('请求头不是合法 JSON');
            abortSubmit('headers');
          }
        }
        config = { url, method: values.method || 'GET', headers };
      }
      if (isExternalDbType(type)) {
        const password = String(values.password ?? '').trim();
        config = {
          host: String(values.host ?? '').trim(),
          port: Number(values.port),
          database: String(values.database ?? '').trim(),
          user: String(values.user ?? '').trim(),
          ssl: !!values.ssl,
          ...(password ? { password } : {}),
        };
      }
      return {
        name: values.name,
        ownerId: values.ownerId ? Number(values.ownerId) : null,
        folderId: values.folderId ? Number(values.folderId) : null,
        type,
        config,
        status: values.status,
        remark: values.remark || undefined,
      };
    },
  });
  const editing = datasourceModal.editing;
  const externalConfig = (editing?.config ?? {}) as ReportExternalDbConfig;

  async function handleTestConnection() {
    const values = datasourceModal.formApi.current?.getValues() as Record<string, unknown> | undefined;
    const type = values?.type as ReportDatasourceType | undefined;
    if (!values || (!isExternalDbType(type) && type !== 'api')) return;
    try {
      let res: { ok: boolean; message: string; latencyMs?: number };
      if (type === 'api') {
        const url = String(values.url ?? '').trim();
        if (!url) {
          Toast.warning('请先填写 URL');
          return;
        }
        let headers: Record<string, string> | undefined;
        const headersText = String(values.headersText ?? '').trim();
        if (headersText) {
          try {
            headers = JSON.parse(headersText) as Record<string, string>;
          } catch {
            Toast.warning('请求头不是合法 JSON');
            return;
          }
        }
        res = await testConnectionMutation.mutateAsync({
          body: {
            id: editing?.id,
            type,
            config: { url, method: values.method === 'POST' ? 'POST' : 'GET', ...(headers ? { headers } : {}) },
          },
        });
      } else {
        const host = String(values.host ?? '').trim();
        const database = String(values.database ?? '').trim();
        const user = String(values.user ?? '').trim();
        const port = Number(values.port);
        if (!host || !port || !database || !user) {
          Toast.warning('请先填写连接信息');
          return;
        }
        const password = String(values.password ?? '').trim();
        res = await testConnectionMutation.mutateAsync({
          body: {
            id: editing?.id,
            type,
            config: { host, port, database, user, ssl: !!values.ssl, ...(password ? { password } : {}) },
          },
        });
      }
      if (res.ok) Toast.success(res.latencyMs != null ? `连接成功（${res.latencyMs}ms）` : '连接成功');
      else Toast.error(res.message || '连接失败');
    } catch (error) {
      Toast.error(error instanceof Error ? error.message : '连接失败');
    }
  }

  function healthTag(status: ReportDatasource['lastTestStatus']) {
    if (status === 'success')
      return <Typography.Text style={{ color: 'var(--semi-color-success)' }}>健康</Typography.Text>;
    if (status === 'failed') return <Typography.Text type="danger">异常</Typography.Text>;
    return <Typography.Text type="tertiary">未检测</Typography.Text>;
  }

  const handleBatchStatus = batchStatusHandler({
    selectedRowKeys,
    clearSelection,
    run: (ids, status) => batchStatusMutation.mutateAsync({ body: { ids, status } }),
    confirm: 'always',
    entity: '个数据源',
    confirmContent: (status) =>
      status === 'disabled' ? '停用后相关数据集将无法继续取数。' : '启用后数据集可继续使用这些数据源。',
  });

  async function handleClone(record: ReportDatasource) {
    const cloned = await cloneMutation.mutateAsync({ params: { id: record.id }, body: {} });
    Toast.success(`已复制为「${cloned.name}」`);
  }

  async function handleHealthCheck(ids: number[], name?: string) {
    const task = await healthTaskMutation.mutateAsync({ body: { ids } });
    Toast.success(
      name ? `已提交「${name}」健康检查任务` : `已提交 ${ids.length} 个数据源的健康检查任务（#${task.id}）`,
    );
  }

  const columns: ColumnProps<ReportDatasource>[] = [
    { title: '名称', dataIndex: 'name', minWidth: 180, ...sortColumn('name'), render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'type',
      width: 90,
      render: (t: ReportDatasourceType) => renderReportDatasourceTypeTag(t),
    },
    { title: '负责人', dataIndex: 'ownerName', width: 120, render: (v: string | null) => v || EMPTY_PLACEHOLDER },
    { title: '目录', dataIndex: 'folderName', width: 140, render: (v: string | null) => v || EMPTY_PLACEHOLDER },
    {
      title: '连接',
      dataIndex: 'config',
      width: 320,
      render: (_: unknown, r: ReportDatasource) => {
        if (r.type === 'api') {
          return (
            <Typography.Text
              ellipsis={{ showTooltip: true }}
              style={{ maxWidth: '100%', color: 'var(--semi-color-text-1)' }}
            >
              {(r.config as ReportApiDatasourceConfig).url ?? EMPTY_PLACEHOLDER}
            </Typography.Text>
          );
        }
        if (r.type === 'sql') return <span style={{ color: 'var(--semi-color-text-2)' }}>内置只读主库</span>;
        if (r.type === 'static') return <span style={{ color: 'var(--semi-color-text-2)' }}>静态容器</span>;
        const cfg = r.config as ReportExternalDbConfig;
        const text = `${cfg.user ?? EMPTY_PLACEHOLDER}@${cfg.host ?? EMPTY_PLACEHOLDER}:${cfg.port ?? EMPTY_PLACEHOLDER}/${cfg.database ?? EMPTY_PLACEHOLDER}`;
        return (
          <Typography.Text
            ellipsis={{ showTooltip: true }}
            style={{ maxWidth: '100%', color: 'var(--semi-color-text-1)' }}
          >
            {text}
          </Typography.Text>
        );
      },
    },
    {
      title: '健康状态',
      dataIndex: 'lastTestStatus',
      width: 110,
      render: (value: ReportDatasource['lastTestStatus'], record: ReportDatasource) => {
        if (record.type === 'static') return EMPTY_PLACEHOLDER;
        // 测试明细收进 tooltip：列表保持紧凑，悬停可见延迟/连续失败/最近错误
        return (
          <Tooltip
            content={
              <div style={{ maxWidth: 320 }}>
                <div>最近测试：{record.lastTestAt ?? '未检测'}</div>
                <div>
                  测试延迟：{record.lastTestLatencyMs == null ? EMPTY_PLACEHOLDER : `${record.lastTestLatencyMs}ms`}
                </div>
                <div>连续失败：{record.consecutiveFailures ?? 0}</div>
                {record.lastTestError ? <div>最近错误：{record.lastTestError}</div> : null}
              </div>
            }
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {healthTag(value)}
              {(record.consecutiveFailures ?? 0) > 0 ? (
                <Typography.Text type="danger" size="small">
                  ×{record.consecutiveFailures}
                </Typography.Text>
              ) : null}
            </span>
          </Tooltip>
        );
      },
    },
    { title: '备注', dataIndex: 'remark', width: 180, render: renderEllipsis },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    statusToggle.column(),
    createOperationColumn<ReportDatasource>({
      width: 180,
      desktopInlineKeys: ['health', 'edit'],
      actions: (record) => [
        // 静态数据源是纯容器，无连接可测，不提供「检测」
        ...(hasPermission('report:datasource:update') && record.type !== 'static'
          ? [{ key: 'health', label: '检测', onClick: () => void handleHealthCheck([record.id], record.name) }]
          : []),
        ...(hasPermission('report:datasource:update')
          ? [{ key: 'edit', label: '编辑', onClick: () => datasourceModal.openEdit(record) }]
          : []),
        {
          key: 'governance',
          label: '权限与转移',
          onClick: () => void navigate({ href: `/report/governance?resourceType=datasource&resourceId=${record.id}` }),
        },
        ...(hasPermission('report:datasource:create')
          ? [{ key: 'clone', label: '复制', onClick: () => void handleClone(record) }]
          : []),
        deleteAction({
          hidden: !hasPermission('report:datasource:delete'),
          content: '删除后不可恢复；若被数据集引用将无法删除。',
          title: '确定要删除吗？',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  const renderBatchHealthBtn = () =>
    selectedRowKeys.length > 0 && hasPermission('report:datasource:update') ? (
      <Button icon={<Activity size={14} />} onClick={() => void handleHealthCheck(selectedRowKeys)}>
        批量检测
      </Button>
    ) : null;
  const toolbarActions = (
    <>
      {renderBatchHealthBtn()}
      {selectedRowKeys.length > 0 && hasPermission('report:datasource:update') && (
        <BatchStatusButtons count={selectedRowKeys.length} onChange={handleBatchStatus} />
      )}
    </>
  );

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'type', 'ownerId', 'folderId', 'status']}
        overrides={{
          ownerId: (p) => <ReportOwnerFilter items={userOptions} {...p.bind('ownerId')} />,
          folderId: (p) => <ReportFolderFilter items={folderOptions} {...p.bind('folderId')} />,
        }}
        create={<CreateButton permission="report:datasource:create" onClick={datasourceModal.openCreate} />}
        actions={toolbarActions}
        filterTitle="数据源筛选"
      />

      <ConfigurableTable<ReportDatasource>
        columns={columns}
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <EditFormModal modal={datasourceModal} width={660}>
        {({ values }) => (
          <>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Input
                  field="name"
                  label="名称"
                  rules={[{ required: true, message: '请输入名称' }]}
                  maxLength={64}
                  showClear
                  placeholder="如：订单库"
                />
              </Col>
              <Col span={12}>
                <Form.Select
                  field="type"
                  label="类型"
                  optionList={REPORT_DATASOURCE_TYPE_OPTIONS}
                  style={{ width: '100%' }}
                  rules={[{ required: true }]}
                  onChange={(v) => {
                    if (v === 'mysql') datasourceModal.formApi.current?.setValue('port', 3306);
                    if (v === 'postgresql') datasourceModal.formApi.current?.setValue('port', 5432);
                    if (v === 'sqlserver') datasourceModal.formApi.current?.setValue('port', 1433);
                  }}
                />
              </Col>
            </Row>
            <ReportOwnerFolderFields layout="row" userOptions={userOptions} folderOptions={folderOptions} />
            {values.type === 'api' ? (
              <>
                <Row gutter={16}>
                  <Col span={12}>
                    <Form.Input
                      field="url"
                      label="URL"
                      placeholder="https://api.example.com/data"
                      rules={[{ required: true, message: '请输入 URL' }]}
                      showClear
                    />
                  </Col>
                  <Col span={12}>
                    <Form.Select
                      field="method"
                      label="方法"
                      optionList={[
                        { value: 'GET', label: 'GET' },
                        { value: 'POST', label: 'POST' },
                      ]}
                      style={{ width: '100%' }}
                    />
                  </Col>
                </Row>
                <FormJsonEditor
                  field="headersText"
                  height={110}
                  label="请求头"
                  extraText={'选填，JSON 键值，如：\n{ "Authorization": "Bearer xxx" }'}
                />
                <Form.Slot label=" ">
                  <Button onClick={handleTestConnection} loading={testConnectionMutation.isPending}>
                    测试连接
                  </Button>
                </Form.Slot>
              </>
            ) : isExternalDbType(values.type) ? (
              <>
                <Row gutter={16}>
                  <Col span={12}>
                    <Form.Input
                      field="host"
                      label="主机"
                      placeholder="127.0.0.1"
                      rules={[{ required: true, message: '请输入主机' }]}
                      showClear
                    />
                  </Col>
                  <Col span={12}>
                    <Form.InputNumber
                      field="port"
                      label="端口"
                      min={1}
                      max={65535}
                      style={{ width: '100%' }}
                      rules={[{ required: true, message: '请输入端口' }]}
                    />
                  </Col>
                </Row>
                <Row gutter={16}>
                  <Col span={12}>
                    <Form.Input
                      field="database"
                      label="数据库"
                      rules={[{ required: true, message: '请输入数据库名' }]}
                      showClear
                    />
                  </Col>
                  <Col span={12}>
                    <Form.Input
                      field="user"
                      label="用户"
                      rules={[{ required: true, message: '请输入用户名' }]}
                      showClear
                    />
                  </Col>
                </Row>
                <Row gutter={16}>
                  <Col span={12}>
                    <FormPasswordInput
                      field="password"
                      label="密码"
                      placeholder={editing ? '留空表示不修改' : '请输入密码'}
                      helpText={
                        editing && externalConfig.hasPassword ? '已保存密码，留空表示继续使用原密码' : undefined
                      }
                    />
                  </Col>
                  <Col span={12}>
                    <Form.Switch field="ssl" label="SSL" />
                  </Col>
                </Row>
                <Form.Slot label=" ">
                  <Button onClick={handleTestConnection} loading={testConnectionMutation.isPending}>
                    测试连接
                  </Button>
                </Form.Slot>
              </>
            ) : values.type === 'static' ? (
              <Form.Slot label="说明">
                <span style={{ color: 'var(--semi-color-text-2)', fontSize: 13 }}>
                  静态数据源仅作容器，数据在「数据集」中以 JSON 粘贴或上传 Excel/CSV 维护。
                </span>
              </Form.Slot>
            ) : (
              <Form.Slot label="说明">
                <span style={{ color: 'var(--semi-color-text-2)', fontSize: 13 }}>
                  内置只读主库，无需额外连接配置。SQL 语句在「数据集」中编写。
                </span>
              </Form.Slot>
            )}
            <Row gutter={16}>
              <Col span={12}>
                <Form.Select field="status" label="状态" style={{ width: '100%' }} optionList={statusOptions} />
              </Col>
            </Row>
            <Form.TextArea field="remark" label="备注" maxLength={256} autosize={{ minRows: 1, maxRows: 3 }} />
          </>
        )}
      </EditFormModal>
    </div>
  );
}
