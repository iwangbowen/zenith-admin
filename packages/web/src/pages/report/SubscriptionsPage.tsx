import { useState } from 'react';
import { Button, Form, Tag, Toast, Modal, SideSheet, Typography, Tabs, TabPane } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { CronBuilderPopover } from '@/components/CronBuilderPopover';
import { FormTimezoneSelect } from '@/components/FormTimezoneSelect';
import {
  dateTimeColumn,
  EMPTY_PLACEHOLDER,
  overflowTagColumn,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { reportSubscriptionSortFields } from '@zenith/shared/report';
import { enumValueOf } from '@zenith/shared/core';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { useQueryClient } from '@tanstack/react-query';
import {
  useBatchReportSubscriptionEnabled,
  reportSubscriptionKeys,
  useDeleteReportSubscriptions,
  useReportSubscriptionDashboardOptions,
  useReportSubscriptionHistory,
  useReportSubscriptionList,
  useRunReportSubscription,
  useSaveReportSubscription,
} from '@/hooks/queries/report-subscriptions';
import {
  reportSubscriptionContract,
  type ReportDashboardSubscription,
  type ReportDeliveryRun,
} from '@zenith/shared/report';
import { NOTIFY_CHANNEL_LABELS } from '@zenith/shared/messaging';
import type { NotifyChannel } from '@zenith/shared/messaging';
import {
  REPORT_DELIVERY_STATUS_LABELS,
  REPORT_DELIVERY_STATUSES,
  REPORT_DELIVERY_TRIGGER_LABELS,
  REPORT_MISFIRE_POLICY_OPTIONS,
} from '@zenith/shared/report';
import { useDictItems } from '@/hooks/useDictItems';
import { CreateButton } from '@/components/toolbar-controls';
import { deleteAction, ListSearchToolbar, useRowSelection } from '@/components/list-page';
import { DEFAULT_TIMEZONE } from '@/utils/timezones';
import { useListPage } from '@/hooks/useListPage';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { useListUrl } from '@/hooks/useListUrl';
import { EditFormSheet } from '@/components/EditFormModal';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { encodeListFilters } from '@/lib/list-url-state';
import SubscriptionRunsView from './SubscriptionRunsView';

const deliveryStatusColorMap: Record<string, 'green' | 'red' | 'orange' | 'grey' | 'blue' | 'amber'> = {
  success: 'green',
  partial: 'orange',
  failed: 'red',
  pending: 'blue',
  running: 'amber',
  cancelled: 'grey',
};

export default function SubscriptionsPage() {
  const [activeTab, setActiveTab] = useUrlTabState(['subscriptions', 'runs'] as const, 'subscriptions');
  const runsUrl = useListUrl('subscriptionRuns');
  useListDeepLink(
    ['status'],
    ({ status: value }) => {
      const status = enumValueOf(REPORT_DELIVERY_STATUSES, value);
      if (status) runsUrl.update({ filters: encodeListFilters({ status }, {}), page: null }, true);
    },
    { getNextParams: ({ status }) => (enumValueOf(REPORT_DELIVERY_STATUSES, status) ? { tab: 'runs' } : undefined) },
  );
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();

  const { selectedRowKeys, clear: clearSelection, rowSelection } = useRowSelection();
  const { sort, sortColumn, changeSort } = useServerTableSort(reportSubscriptionSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    contract: reportSubscriptionContract,
    useList: useReportSubscriptionList,
    extraQuery: sort,
    enabled: activeTab === 'subscriptions',
    table: { empty: '暂无订阅', rowSelection: hasPermission('report:subscription:update') ? rowSelection : undefined },
  });
  const { tableProps } = page;
  const [historyTarget, setHistoryTarget] = useState<ReportDashboardSubscription | null>(null);
  const [cronExprValue, setCronExprValue] = useState('');
  const [selectedChannels, setSelectedChannels] = useState<string[]>(['inApp']);

  const dashboardsQuery = useReportSubscriptionDashboardOptions();
  const dashboards = dashboardsQuery.data ?? [];
  const saveMutation = useSaveReportSubscription();
  const batchEnabledMutation = useBatchReportSubscriptionEnabled();
  const runMutation = useRunReportSubscription();
  const deleteMutation = useDeleteReportSubscriptions();
  const historyQuery = useReportSubscriptionHistory(historyTarget?.id, !!historyTarget);

  const subscriptionModal = useEditModal<ReportDashboardSubscription, Record<string, unknown>>({
    entityName: '订阅',
    save: saveMutation,
    defaults: {
      cron: '0 0 9 * * *',
      timezone: DEFAULT_TIMEZONE,
      misfirePolicy: 'fire_once',
      channels: ['inApp'],
      enabled: 'enabled',
    },
    labelWidth: 140,
    toValues: (editing) => ({
      dashboardId: editing.dashboardId,
      cron: editing.cron,
      timezone: editing.timezone,
      misfirePolicy: editing.misfirePolicy,
      channels: editing.channels,
      recipients: editing.recipients ?? '',
      webhookUrl: editing.webhookUrl ?? '',
      enabled: editing.enabled ? 'enabled' : 'disabled',
      remark: editing.remark ?? '',
    }),
    beforeSave: (v) => {
      const channels = (v.channels ?? []) as string[];
      return {
        dashboardId: v.dashboardId,
        cron: v.cron,
        timezone: v.timezone,
        misfirePolicy: v.misfirePolicy,
        channels: v.channels,
        recipients: v.recipients || undefined,
        webhookUrl: channels.includes('webhook') && v.webhookUrl ? String(v.webhookUrl) : null,
        enabled: v.enabled === 'enabled',
        remark: v.remark || undefined,
      };
    },
  });
  function openCreate() {
    setCronExprValue('0 0 9 * * *');
    setSelectedChannels(['inApp']);
    subscriptionModal.openCreate();
  }
  function openEdit(r: ReportDashboardSubscription) {
    setCronExprValue(r.cron);
    setSelectedChannels(r.channels);
    subscriptionModal.openEdit(r);
  }

  async function handleRun(id: number) {
    await runMutation.mutateAsync({ params: { id } });
    Toast.success('任务已提交，可在任务中心查看进度');
    // 推送任务在后台异步执行，稍后刷新列表，让「上次推送 / 最近投递」自动更新
    window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: reportSubscriptionKeys.lists });
    }, 4000);
  }
  function handleBatchEnabled(enabled: boolean) {
    if (selectedRowKeys.length === 0) return;
    Modal.confirm({
      title: `确认批量${enabled ? '启用' : '停用'}选中的 ${selectedRowKeys.length} 条订阅？`,
      onOk: async () => {
        await batchEnabledMutation.mutateAsync({ body: { ids: selectedRowKeys, enabled } });
        clearSelection();
        Toast.success(enabled ? '批量启用成功' : '批量停用成功');
      },
    });
  }

  const columns: ColumnProps<ReportDashboardSubscription>[] = [
    { title: '仪表盘', dataIndex: 'dashboardName', width: 180, render: renderEllipsis },
    { title: 'Cron', dataIndex: 'cron', width: 130, render: renderEllipsis },
    { title: '时区', dataIndex: 'timezone', width: 150, render: renderEllipsis },
    {
      title: '错过策略',
      dataIndex: 'misfirePolicy',
      width: 110,
      render: (value: string) => REPORT_MISFIRE_POLICY_OPTIONS.find((item) => item.value === value)?.label ?? value,
    },
    { ...dateTimeColumn('下次执行', 'nextRunAt'), ...sortColumn('nextRunAt') },
    overflowTagColumn<ReportDashboardSubscription>({
      title: '通道',
      dataIndex: 'channels',
      width: 170,
      contentWidth: 138,
      getItems: (ch) =>
        ((ch as string[] | undefined) ?? []).map((c) => ({
          key: c,
          label: NOTIFY_CHANNEL_LABELS[c.toLowerCase() as NotifyChannel] ?? c,
          color: c === 'email' ? 'blue' : c === 'webhook' ? 'purple' : 'green',
        })),
      tagSize: 'small',
      popoverWidth: 170,
    }),
    { title: '收件邮箱', dataIndex: 'recipients', minWidth: 200, render: renderEllipsis },
    { ...dateTimeColumn('上次推送', 'lastRunAt'), ...sortColumn('lastRunAt') },
    {
      title: '最近投递',
      dataIndex: 'lastDeliveryStatus',
      width: 220,
      render: (_: unknown, record) => (
        <div
          style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%', whiteSpace: 'nowrap' }}
        >
          <Tag
            color={deliveryStatusColorMap[record.lastDeliveryStatus ?? 'cancelled'] ?? 'grey'}
            size="small"
            style={{ flexShrink: 0 }}
          >
            {record.lastDeliveryStatus ? REPORT_DELIVERY_STATUS_LABELS[record.lastDeliveryStatus] : EMPTY_PLACEHOLDER}
          </Tag>
          <Typography.Text
            type="tertiary"
            size="small"
            ellipsis={{ showTooltip: true }}
            style={{ minWidth: 0, flex: 1 }}
          >
            {record.lastDeliveryAt || '未投递'}
          </Typography.Text>
          {record.lastDeliveryError ? (
            <Typography.Text
              type="danger"
              size="small"
              ellipsis={{ showTooltip: true }}
              style={{ minWidth: 0, flex: 1 }}
            >
              {record.lastDeliveryError}
            </Typography.Text>
          ) : null}
        </div>
      ),
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 80,
      fixed: 'right',
      render: (e: boolean) =>
        e ? (
          <Tag color="green" size="small">
            启用
          </Tag>
        ) : (
          <Tag color="grey" size="small">
            停用
          </Tag>
        ),
    },
    createOperationColumn<ReportDashboardSubscription>({
      width: 260,
      desktopInlineKeys: ['run', 'history', 'edit'],
      actions: (r) => [
        ...(hasPermission('report:subscription:update')
          ? [{ key: 'run', label: '立即推送', onClick: () => handleRun(r.id) }]
          : []),
        ...(hasPermission('report:subscription:list')
          ? [{ key: 'history', label: '历史', onClick: () => setHistoryTarget(r) }]
          : []),
        ...(hasPermission('report:subscription:update')
          ? [{ key: 'edit', label: '编辑', onClick: () => openEdit(r) }]
          : []),
        deleteAction({
          hidden: !hasPermission('report:subscription:delete'),
          title: '确定删除？',
          run: () => deleteMutation.mutateAsync([r.id]),
        }),
      ],
    }),
  ];

  const renderBatchEnable = () =>
    selectedRowKeys.length > 0 && hasPermission('report:subscription:update') ? (
      <Button onClick={() => handleBatchEnabled(true)}>批量启用</Button>
    ) : null;
  const renderBatchDisable = () =>
    selectedRowKeys.length > 0 && hasPermission('report:subscription:update') ? (
      <Button type="danger" onClick={() => handleBatchEnabled(false)}>
        批量停用
      </Button>
    ) : null;

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        type="line"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as typeof activeTab)}
        lazyRender
      >
        <TabPane tab="订阅配置" itemKey="subscriptions">
          <ListSearchToolbar
            page={page}
            filters={['keyword']}
            create={<CreateButton permission="report:subscription:create" onClick={openCreate} />}
            actions={
              <>
                {renderBatchEnable()}
                {renderBatchDisable()}
              </>
            }
          />
          <ConfigurableTable<ReportDashboardSubscription>
            columns={columns}
            onChange={(change) => changeSort(change, page.resetPage)}
            {...tableProps}
          />
        </TabPane>
        <TabPane tab="投递记录" itemKey="runs">
          <SubscriptionRunsView active={activeTab === 'runs'} />
        </TabPane>
      </Tabs>

      <EditFormSheet
        modal={subscriptionModal}
        width={720}
        formProps={{
          onValueChange: (v: Record<string, unknown>) => {
            if (typeof v.cron === 'string') setCronExprValue(v.cron);
            if (Array.isArray(v.channels)) setSelectedChannels(v.channels as string[]);
          },
        }}
      >
        <Form.Select
          field="dashboardId"
          label="仪表盘"
          style={{ width: '100%' }}
          rules={[{ required: true, message: '请选择仪表盘' }]}
          filter
          extraText="定时推送在无用户上下文执行：使用数据权限变量（${__userId} 等）、必填参数或行级权限数据集的仪表盘无法订阅"
          optionList={dashboards.map((d) => ({
            value: d.id,
            label: d.kpiCount === 0 ? `${d.name}（无KPI，仅推链接）` : d.name,
          }))}
        />
        <Form.Input
          field="cron"
          label="Cron 表达式"
          rules={[{ required: true, message: '请输入 Cron 表达式' }]}
          placeholder="如 0 0 9 * * *（每天 9 点）"
          addonAfter={
            <CronBuilderPopover
              value={cronExprValue}
              onApply={(expr) => {
                subscriptionModal.formApi.current?.setValue('cron', expr);
                setCronExprValue(expr);
              }}
            />
          }
        />
        <FormTimezoneSelect />
        <Form.Select
          field="misfirePolicy"
          label="错过策略"
          style={{ width: '100%' }}
          optionList={REPORT_MISFIRE_POLICY_OPTIONS}
        />
        <Form.Select
          field="channels"
          label="推送通道"
          multiple
          maxTagCount={3}
          style={{ width: '100%' }}
          rules={[{ required: true, message: '至少一个通道' }]}
          optionList={[
            { value: 'inApp', label: '站内信（推给创建者）' },
            { value: 'email', label: '邮件' },
            { value: 'webhook', label: 'Webhook（企微/钉钉机器人）' },
          ]}
        />
        {selectedChannels.includes('email') && (
          <Form.Input field="recipients" label="收件邮箱" placeholder="多个用逗号分隔（仅邮件通道）" />
        )}
        {selectedChannels.includes('webhook') && (
          <Form.Input
            field="webhookUrl"
            label="Webhook 地址"
            placeholder="企微/钉钉机器人 Webhook URL 或通用 JSON 端点"
            rules={[{ required: true, message: '请填写 Webhook 地址' }]}
            showClear
          />
        )}
        <Form.Select field="enabled" label="状态" style={{ width: '100%' }} optionList={statusOptions} />
        <Form.TextArea field="remark" label="备注" maxLength={256} autosize={{ minRows: 1, maxRows: 3 }} />
      </EditFormSheet>

      <SideSheet
        title={historyTarget ? `订阅历史 · ${historyTarget.dashboardName}` : '订阅历史'}
        visible={!!historyTarget}
        width={900}
        onCancel={() => setHistoryTarget(null)}
        closeOnEsc
        placement="right"
      >
        <ConfigurableTable
          bordered
          rowKey="id"
          size="small"
          loading={historyQuery.isFetching}
          dataSource={historyQuery.data?.list ?? []}
          columns={
            [
              {
                title: '触发方式',
                dataIndex: 'triggerType',
                width: 90,
                render: (value: string) =>
                  REPORT_DELIVERY_TRIGGER_LABELS[value as keyof typeof REPORT_DELIVERY_TRIGGER_LABELS] ?? value,
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 100,
                render: (value: string) => (
                  <Tag color={deliveryStatusColorMap[value] ?? 'grey'}>
                    {REPORT_DELIVERY_STATUS_LABELS[value as keyof typeof REPORT_DELIVERY_STATUS_LABELS] ?? value}
                  </Tag>
                ),
              },
              dateTimeColumn('开始时间', 'startedAt'),
              dateTimeColumn('完成时间', 'completedAt'),
              dateTimeColumn('下次重试', 'nextRetryAt'),
              { title: '错误', dataIndex: 'errorMessage', width: 220, render: renderEllipsis },
            ] as ColumnProps<ReportDeliveryRun>[]
          }
          pagination={false}
          empty="暂无投递历史"
        />
      </SideSheet>
    </div>
  );
}
