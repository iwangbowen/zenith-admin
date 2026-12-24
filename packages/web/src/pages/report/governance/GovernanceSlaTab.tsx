import { useState } from 'react';
import { Banner, Col, Empty, Form, Modal, Row, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { ReportSlaRule, ReportSlaType, ReportSlaViolation, ReportSlaViolationStatus } from '@zenith/shared/report';
import ConfigurableTable from '@/components/ConfigurableTable';
import { confirmAndDelete, listTableProps } from '@/components/list-page';
import { CronBuilderPopover } from '@/components/CronBuilderPopover';
import { FormTimezoneSelect } from '@/components/FormTimezoneSelect';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { SearchToolbar } from '@/components/SearchToolbar';
import { usePagination } from '@/hooks/usePagination';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { useEnabledReportDatasets } from '@/hooks/queries/report-datasets';
import {
  useDeleteReportSlaRule,
  useEvaluateReportSlaRule,
  useReportSlaRuleList,
  useReportSlaViolationList,
  useSaveReportSlaRule,
  useUpdateReportSlaViolation,
} from '@/hooks/queries/report-sla';
import { CreateButton } from '@/components/toolbar-controls';
import { dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { DEFAULT_TIMEZONE } from '@/utils/timezones';
import { FilterSelect } from '@/components/search-filters';
import { EditFormModal } from '@/components/EditFormModal';

const slaTypeOptions = [
  { value: 'freshness', label: '数据新鲜度' },
  { value: 'query_latency_p95', label: '查询 P95 延迟' },
  { value: 'availability', label: '可用性' },
  { value: 'dq_score', label: '质量评分' },
];
const severityOptions = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'critical', label: '严重' },
];

const slaNumberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

function formatSlaValue(value: number): string {
  return Number.isFinite(value) ? slaNumberFormatter.format(value) : EMPTY_PLACEHOLDER;
}

export default function GovernanceSlaTab() {
  const { hasPermission } = usePermission();
  const [datasetId, setDatasetId] = useState<number | undefined>();
  const [type, setType] = useState<ReportSlaType | undefined>();
  const [violationStatus, setViolationStatus] = useState<ReportSlaViolationStatus | undefined>();
  const {
    page: rulesPage,
    pageSize: rulesPageSize,
    buildPagination: buildRulesPagination,
  } = usePagination({ urlKey: 'governanceSla', resetKey: [datasetId, type] });
  const {
    page: violationsPage,
    pageSize: violationsPageSize,
    buildPagination: buildViolationsPagination,
  } = usePagination({ urlKey: 'governanceSlaViolations', resetKey: [datasetId, violationStatus] });

  const datasetsQuery = useEnabledReportDatasets(undefined, hasPermission('report:dataset:list'));
  const datasetOptions = (datasetsQuery.data ?? []).map((item) => ({ value: item.id, label: item.name }));
  const datasetNameMap = new Map(datasetOptions.map((item) => [item.value, item.label]));
  const rulesQuery = useReportSlaRuleList({ page: rulesPage, pageSize: rulesPageSize, datasetId, type });
  const violationsQuery = useReportSlaViolationList({
    page: violationsPage,
    pageSize: violationsPageSize,
    datasetId,
    status: violationStatus,
  });
  const saveMutation = useSaveReportSlaRule();
  const deleteMutation = useDeleteReportSlaRule();
  const evaluateMutation = useEvaluateReportSlaRule();
  const violationMutation = useUpdateReportSlaViolation();

  const [cronExprValue, setCronExprValue] = useState('');
  const ruleModal = useEditModal<ReportSlaRule, Record<string, unknown>>({
    entityName: 'SLA 规则',
    save: saveMutation,
    defaults: {
      type: 'freshness',
      targetValue: 60,
      windowMinutes: 60,
      timezone: DEFAULT_TIMEZONE,
      severity: 'high',
      channels: [],
      silenceMins: 60,
      enabled: true,
    },
    labelWidth: 100,
    beforeSave: (values) => ({
      ...values,
      warningValue: values.warningValue ?? null,
      cron: values.cron || null,
      recipients: values.recipients || null,
      webhookUrl: values.webhookUrl || null,
      channels: values.channels ?? [],
    }),
    successMessage: ({ isEdit }) => (isEdit ? 'SLA 规则已更新' : 'SLA 规则已创建'),
  });
  const openRule = (record?: ReportSlaRule) => {
    setCronExprValue(record?.cron ? String(record.cron) : '');
    if (record) ruleModal.openEdit(record);
    else ruleModal.openCreate();
  };
  const evaluate = async (record: ReportSlaRule) => {
    try {
      await evaluateMutation.mutateAsync({ params: { id: record.id } });
      Toast.success('SLA 评估任务已提交，可在顶部全局任务托盘查看进度');
    } catch (error) {
      Toast.error(error instanceof Error ? error.message : 'SLA 评估提交失败');
    }
  };
  const updateViolation = (record: ReportSlaViolation, status: 'acknowledged' | 'resolved') => {
    Modal.confirm({
      title: status === 'acknowledged' ? '确认已知悉 SLA 违规？' : '确认 SLA 违规已解决？',
      content: `观测值 ${record.observedValue}，目标值 ${record.targetValue}`,
      onOk: async () => {
        await violationMutation.mutateAsync({ params: { id: record.id }, body: { status } });
        Toast.success(status === 'acknowledged' ? '违规已确认' : '违规已解决');
      },
    });
  };

  const ruleColumns: ColumnProps<ReportSlaRule>[] = [
    { title: '规则名称', dataIndex: 'name', minWidth: 190, render: renderEllipsis },
    {
      title: '数据集',
      dataIndex: 'datasetId',
      width: 150,
      render: (v: number) => renderEllipsis(datasetNameMap.get(v) ?? `#${v}`),
    },
    {
      title: '类型',
      dataIndex: 'type',
      width: 150,
      render: (v) => slaTypeOptions.find((item) => item.value === v)?.label ?? v,
    },
    {
      title: '目标/预警',
      width: 160,
      render: (_v, r) =>
        renderEllipsis(
          `${formatSlaValue(r.targetValue)} / ${r.warningValue == null ? EMPTY_PLACEHOLDER : formatSlaValue(r.warningValue)}`,
        ),
    },
    { title: '窗口', dataIndex: 'windowMinutes', width: 100, align: 'right', render: (v) => `${v} 分钟` },
    { title: '调度', width: 200, render: (_v, r) => renderEllipsis(r.cron ? `${r.cron} · ${r.timezone}` : '仅手动') },
    dateTimeColumn('最近评估', 'lastEvaluatedAt'),
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 90,
      fixed: 'right',
      render: (v) => <Tag color={v ? 'green' : 'grey'}>{v ? '启用' : '停用'}</Tag>,
    },
    createOperationColumn<ReportSlaRule>({
      width: 180,
      desktopInlineKeys: ['evaluate', 'edit'],
      actions: (record) => [
        {
          key: 'evaluate',
          label: '评估',
          hidden: !hasPermission('report:sla:evaluate'),
          loading: evaluateMutation.isPending && evaluateMutation.variables?.params.id === record.id,
          onClick: () => void evaluate(record),
        },
        { key: 'edit', label: '编辑', hidden: !hasPermission('report:sla:update'), onClick: () => openRule(record) },
        {
          key: 'delete',
          label: '删除',
          danger: true,
          hidden: !hasPermission('report:sla:delete'),
          onClick: () => {
            confirmAndDelete({
              title: `删除 SLA 规则「${record.name}」？`,
              run: () => deleteMutation.mutateAsync({ params: { id: record.id } }),
              successMessage: 'SLA 规则已删除',
            });
          },
        },
      ],
    }),
  ];
  const violationColumns: ColumnProps<ReportSlaViolation>[] = [
    { title: '规则 ID', dataIndex: 'ruleId', width: 100 },
    {
      title: '数据集',
      dataIndex: 'datasetId',
      width: 150,
      render: (v: number) => renderEllipsis(datasetNameMap.get(v) ?? `#${v}`),
    },
    {
      title: '观测/目标',
      width: 180,
      render: (_v, r) => renderEllipsis(`${formatSlaValue(r.observedValue)} / ${formatSlaValue(r.targetValue)}`),
    },
    dateTimeColumn('窗口开始', 'windowStartedAt'),
    dateTimeColumn('窗口结束', 'windowEndedAt'),
    { title: '详情', dataIndex: 'detail', minWidth: 230, render: renderEllipsis },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      fixed: 'right',
      render: (v: ReportSlaViolationStatus) => (
        <Tag color={v === 'open' ? 'red' : v === 'resolved' ? 'green' : 'orange'}>
          {v === 'open' ? '未处理' : v === 'resolved' ? '已解决' : '已确认'}
        </Tag>
      ),
    },
    createOperationColumn<ReportSlaViolation>({
      width: 150,
      actions: (record) => [
        {
          key: 'ack',
          label: '确认',
          hidden: !hasPermission('report:sla:update') || record.status !== 'open',
          onClick: () => updateViolation(record, 'acknowledged'),
        },
        {
          key: 'resolve',
          label: '解决',
          hidden: !hasPermission('report:sla:update') || record.status === 'resolved',
          onClick: () => updateViolation(record, 'resolved'),
        },
      ],
    }),
  ];

  return (
    <>
      <SearchToolbar>
        <FilterSelect
          placeholder="全部数据集"
          items={datasetOptions}
          value={datasetId}
          onChange={(v) => {
            setDatasetId(v as number | undefined);
          }}
          width={180}
          filter
        />
        <FilterSelect
          placeholder="全部SLA 类型"
          items={slaTypeOptions}
          value={type}
          onChange={(v) => {
            setType(v as ReportSlaType | undefined);
          }}
          width={160}
        />
        <CreateButton permission="report:sla:create" onClick={() => openRule()}>
          新增规则
        </CreateButton>
      </SearchToolbar>
      {rulesQuery.isError && <Banner type="danger" description="SLA 规则加载失败" />}
      <ConfigurableTable
        columns={ruleColumns}
        {...listTableProps(rulesQuery, {
          pagination: buildRulesPagination,
          empty: <Empty title="暂无 SLA 规则" />,
        })}
      />
      <Typography.Title heading={5} style={{ marginTop: 20 }}>
        SLA 违规
      </Typography.Title>
      <SearchToolbar>
        <FilterSelect
          placeholder="全部违规状态"
          items={['open', 'acknowledged', 'resolved'].map((value) => ({ value, label: value }))}
          value={violationStatus}
          onChange={(v) => setViolationStatus(v as ReportSlaViolationStatus | undefined)}
          width={150}
        />
      </SearchToolbar>
      {violationsQuery.isError && <Banner type="danger" description="SLA 违规加载失败" />}
      <ConfigurableTable
        columns={violationColumns}
        {...listTableProps(violationsQuery, {
          pagination: buildViolationsPagination,
          empty: <Empty title="暂无 SLA 违规" />,
        })}
      />

      <EditFormModal
        modal={ruleModal}
        width={720}
        formProps={{
          onValueChange: (v: Record<string, unknown>) => {
            if (typeof v.cron === 'string') setCronExprValue(v.cron);
          },
        }}
      >
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Input field="name" label="规则名称" rules={[{ required: true }]} />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="datasetId"
              label="数据集"
              filter
              style={{ width: '100%' }}
              optionList={datasetOptions}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="type"
              label="SLA 类型"
              style={{ width: '100%' }}
              optionList={slaTypeOptions}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="severity"
              label="严重度"
              style={{ width: '100%' }}
              optionList={severityOptions}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber
              field="targetValue"
              label="目标值"
              min={0}
              style={{ width: '100%' }}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber field="warningValue" label="预警值" min={0} style={{ width: '100%' }} />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber
              field="windowMinutes"
              label="统计窗口"
              min={1}
              suffix="分钟"
              style={{ width: '100%' }}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Input
              field="cron"
              label="Cron"
              placeholder="留空仅手动评估"
              addonAfter={
                <CronBuilderPopover
                  value={cronExprValue}
                  onApply={(expr) => {
                    ruleModal.formApi.current?.setValue('cron', expr);
                    setCronExprValue(expr);
                  }}
                />
              }
            />
          </Col>
          <Col xs={24} md={12}>
            <FormTimezoneSelect />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber field="silenceMins" label="静默分钟" min={0} style={{ width: '100%' }} />
          </Col>
        </Row>
        <Form.Select
          multiple
          maxTagCount={3}
          field="channels"
          label="通知渠道"
          style={{ width: '100%' }}
          optionList={[
            { value: 'email', label: '邮件' },
            { value: 'inApp', label: '站内信' },
            { value: 'webhook', label: 'Webhook' },
          ]}
        />
        <Form.Input field="recipients" label="邮件收件人" placeholder="多个邮箱以逗号分隔" />
        <Form.Input field="webhookUrl" label="Webhook" />
        <Form.Switch field="enabled" label="启用规则" />
      </EditFormModal>
    </>
  );
}
