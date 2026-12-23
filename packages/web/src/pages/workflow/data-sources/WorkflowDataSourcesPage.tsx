import { workflowDataSourceSortFields } from '@zenith/shared/workflow';
import { FormJsonEditor } from '@/components/JsonEditor';
import { useState } from 'react';
import { Button, Form, Spin, Row, Col, Typography, Tag, Empty } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import AppModal from '@/components/AppModal';
import { useServerTableSort, createdAtColumn, renderEllipsis } from '@/utils/table-columns';
import { usePermission } from '@/hooks/usePermission';
import {
  workflowDataSourceContract,
  type WorkflowDataSource,
  type WorkflowDataSourceOption,
} from '@zenith/shared/workflow';
import {
  useDeleteWorkflowDataSources,
  useSaveWorkflowDataSource,
  useTestWorkflowDataSource,
  useWorkflowDataSourceList,
} from '@/hooks/queries/workflow-data-sources';
import { useDictItems } from '@/hooks/useDictItems';
import { CreateButton } from '@/components/toolbar-controls';
import { ListSearchToolbar, useStatusToggle, useCrudOperationColumn } from '@/components/list-page';
import { parseHeadersJson } from '../components/http-integration';
import { useEditModal } from '@/hooks/useEditModal';
import { useListPage } from '@/hooks/useListPage';
import { EditFormModal } from '@/components/EditFormModal';

interface DataSourceFormValues {
  name: string;
  method: 'GET' | 'POST';
  url: string;
  valueField: string;
  labelField: string;
  itemsPath?: string;
  keywordParam?: string;
  status: 'enabled' | 'disabled';
  headersText?: string;
  remark?: string;
}

export default function WorkflowDataSourcesPage() {
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();
  const { sort, sortColumn, changeSort } = useServerTableSort(workflowDataSourceSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    contract: workflowDataSourceContract,
    extraQuery: sort,
    useList: useWorkflowDataSourceList,
    table: { empty: '暂无数据' },
  });
  const { tableProps } = page;

  const saveMutation = useSaveWorkflowDataSource();
  const toggleStatusMutation = useSaveWorkflowDataSource();
  const deleteMutation = useDeleteWorkflowDataSources();
  const testMutation = useTestWorkflowDataSource();

  // 测试拉取结果
  const [testVisible, setTestVisible] = useState(false);
  const [testSource, setTestSource] = useState<WorkflowDataSource | null>(null);
  const [testOptions, setTestOptions] = useState<WorkflowDataSourceOption[]>([]);
  const [testError, setTestError] = useState('');

  const dataSourceModal = useEditModal<WorkflowDataSource, DataSourceFormValues, Record<string, unknown>>({
    entityName: '数据源',
    save: saveMutation,
    defaults: { name: '', method: 'GET', url: '', valueField: '', labelField: '', status: 'enabled' },
    toValues: (record) => ({
      name: record.name,
      method: record.method,
      url: record.url,
      valueField: record.valueField,
      labelField: record.labelField,
      itemsPath: record.itemsPath ?? '',
      keywordParam: record.keywordParam ?? '',
      status: record.status,
      headersText:
        record.headers && Object.keys(record.headers).length > 0 ? JSON.stringify(record.headers, null, 2) : '',
      remark: record.remark ?? '',
    }),
    beforeSave: (values) => {
      const headers = parseHeadersJson(values.headersText);
      const payload = {
        name: values.name,
        method: values.method,
        url: values.url,
        valueField: values.valueField,
        labelField: values.labelField,
        itemsPath: values.itemsPath?.trim() || undefined,
        keywordParam: values.keywordParam?.trim() || undefined,
        status: values.status,
        headers,
        remark: values.remark?.trim() || undefined,
      };
      return payload;
    },
    labelWidth: 96,
  });

  function openCreate() {
    dataSourceModal.openCreate();
  }
  function openEdit(record: WorkflowDataSource) {
    dataSourceModal.openEdit(record);
  }

  const status = useStatusToggle<WorkflowDataSource>({
    toggle: (record, checked) =>
      toggleStatusMutation.mutateAsync({ id: record.id, values: { status: checked ? 'enabled' : 'disabled' } }),
    confirmDisable: (record) => ({
      title: '确认停用',
      content: `停用后「${record.name}」将不再可被表单字段使用，确认停用？`,
    }),
    disabled: !hasPermission('workflow:datasource:update'),
  });

  async function handleTest(record: WorkflowDataSource) {
    setTestSource(record);
    setTestVisible(true);
    setTestError('');
    setTestOptions([]);
    try {
      const options = await testMutation.mutateAsync({ params: { id: record.id }, query: {} });
      setTestOptions(options);
    } catch (err) {
      setTestError((err as Error).message || '拉取失败');
    }
  }

  const operationColumn = useCrudOperationColumn<WorkflowDataSource>({
    permission: 'workflow:datasource',
    edit: openEdit,
    remove: deleteMutation,
    content: '删除后引用该数据源的表单字段将无法加载选项',
    extra: (record) => [{ key: 'test', label: '测试', onClick: () => void handleTest(record) }],
    width: 210,
    desktopInlineKeys: ['test', 'edit', 'delete'],
  });

  const columns: ColumnProps<WorkflowDataSource>[] = [
    { title: '名称', dataIndex: 'name', ...sortColumn('name'), width: 160, render: renderEllipsis },
    {
      title: '方法',
      dataIndex: 'method',
      width: 80,
      render: (m: string) => (
        <Tag size="small" color={m === 'POST' ? 'orange' : 'blue'}>
          {m}
        </Tag>
      ),
    },
    { title: '接口地址', dataIndex: 'url', minWidth: 280, render: renderEllipsis },
    {
      title: '取值/显示字段',
      dataIndex: 'valueField',
      width: 150,
      render: (_: unknown, r: WorkflowDataSource) => `${r.valueField} / ${r.labelField}`,
    },
    { title: '备注', dataIndex: 'remark', width: 160, render: renderEllipsis },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    status.column(),
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'status']}
        create={<CreateButton permission="workflow:datasource:create" onClick={openCreate} />}
        filterTitle="数据源筛选"
      />

      <ConfigurableTable<WorkflowDataSource>
        columns={columns}
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <EditFormModal modal={dataSourceModal} width={660}>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input
              field="name"
              label="名称"
              placeholder="请输入名称"
              rules={[{ required: true, message: '名称不能为空' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Select
              field="method"
              label="请求方法"
              style={{ width: '100%' }}
              optionList={[
                { value: 'GET', label: 'GET' },
                { value: 'POST', label: 'POST' },
              ]}
              rules={[{ required: true, message: '请选择请求方法' }]}
            />
          </Col>
        </Row>
        <Form.Input
          field="url"
          label="接口地址"
          placeholder="https://... 或 mock://workflow/users"
          rules={[
            { required: true, message: 'URL 不能为空' },
            { pattern: /^(https?|mock):\/\/.+/i, message: 'URL 需以 http://、https:// 或 mock:// 开头' },
          ]}
        />
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input
              field="valueField"
              label="取值字段"
              placeholder="如 id"
              rules={[{ required: true, message: '取值字段不能为空' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Input
              field="labelField"
              label="显示字段"
              placeholder="如 name"
              rules={[{ required: true, message: '显示字段不能为空' }]}
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input field="itemsPath" label="数组路径" placeholder="如 data.list（留空=根为数组）" />
          </Col>
          <Col span={12}>
            <Form.Input field="keywordParam" label="搜索参数名" placeholder="留空=不支持远程搜索" />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="status"
              label="状态"
              style={{ width: '100%' }}
              optionList={statusOptions}
              rules={[{ required: true, message: '请选择状态' }]}
            />
          </Col>
        </Row>
        <FormJsonEditor
          field="headersText"
          height={110}
          label="请求头(JSON)"
          extraText='可选，如 {"Authorization":"Bearer xxx"}'
        />
        <Form.TextArea field="remark" label="备注" placeholder="可选" autosize={{ minRows: 1, maxRows: 3 }} />
      </EditFormModal>

      <AppModal
        title={`测试拉取 · ${testSource?.name ?? ''}`}
        visible={testVisible}
        onCancel={() => setTestVisible(false)}
        footer={
          <Button type="primary" onClick={() => setTestVisible(false)}>
            关闭
          </Button>
        }
        width={480}
        closeOnEsc
      >
        <Spin spinning={testMutation.isPending}>
          {testError ? (
            <Typography.Text type="danger">{testError}</Typography.Text>
          ) : testOptions.length === 0 ? (
            <Empty description={testMutation.isPending ? '拉取中...' : '无选项'} />
          ) : (
            <div>
              <Typography.Paragraph type="tertiary" size="small" style={{ marginBottom: 8 }}>
                共 {testOptions.length} 项，预览前 50 项（value / label）：
              </Typography.Paragraph>
              <div style={{ maxHeight: '50vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {testOptions.slice(0, 50).map((o) => (
                  <div
                    key={o.value}
                    style={{
                      display: 'flex',
                      gap: 8,
                      padding: '4px 8px',
                      background: 'var(--semi-color-fill-0)',
                      borderRadius: 'var(--semi-border-radius-small)',
                    }}
                  >
                    <Typography.Text
                      type="tertiary"
                      size="small"
                      style={{ width: 140, flexShrink: 0 }}
                      ellipsis={{ showTooltip: true }}
                    >
                      {o.value}
                    </Typography.Text>
                    <Typography.Text size="small" ellipsis={{ showTooltip: true }}>
                      {o.label}
                    </Typography.Text>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Spin>
      </AppModal>
    </div>
  );
}
