import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { useListUrl } from '@/hooks/useListUrl';
import { encodeListFilters } from '@/lib/list-url-state';
import { Button, Descriptions, Form, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import ExportButton from '@/components/ExportButton';
import AppModal from '@/components/AppModal';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { ListSearchToolbar, useRowSelection } from '@/components/list-page';
import { DateRangeFilter, FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { dateTimeColumn, renderEllipsis, EMPTY_PLACEHOLDER, useServerTableSort } from '@/utils/table-columns';
import { formatDateTimeRangeForApi, parseDateTimeParam } from '@/utils/date';
import { usePermission } from '@/hooks/usePermission';
import type { MonitorAlertEvent, MonitorAlertHandleStatus } from '@zenith/shared/platform';
import { enumValueOf } from '@zenith/shared/core';
import {
  MONITOR_ALERT_EVENT_STATUSES,
  MONITOR_ALERT_EVENT_STATUS_OPTIONS,
  MONITOR_ALERT_HANDLE_STATUSES,
  MONITOR_ALERT_HANDLE_STATUS_OPTIONS,
  MONITOR_ALERT_LEVELS,
  MONITOR_ALERT_LEVEL_OPTIONS,
  MONITOR_ALERT_NOTIFY_STATUSES,
  MONITOR_ALERT_NOTIFY_STATUS_OPTIONS,
  MONITOR_METRICS,
  monitorAlertEventSortFields,
} from '@zenith/shared/platform';
import {
  monitorAlertKeys,
  useBatchHandleMonitorAlertEvents,
  useHandleMonitorAlertEvent,
  useMonitorAlertEventList,
} from '@/hooks/queries/monitor-alerts';
import {
  MONITOR_ALERT_HANDLE_STATUS_CONFIG as HANDLE_CONFIG,
  MONITOR_ALERT_NOTIFY_STATUS_CONFIG as NOTIFY_CONFIG,
  formatMonitorMetricValue,
} from '../rules/constants';
import {
  MonitorAlertLevelTag,
  MONITOR_CHANNEL_LABELS,
  MonitorAlertStateTag,
  MonitorMetricCondition,
  MonitorMetricFilterSelect,
} from '../monitor-alert-display';
import { useListPage } from '@/hooks/useListPage';

/** 日志级别计数指标 → 日志文件页深链的级别过滤 */
const LOG_METRIC_LEVEL: Record<string, 'error' | 'warn'> = {
  logErrorPerMin: 'error',
  logWarnPerMin: 'warn',
};

interface SearchParams {
  keyword: string;
  metric?: string;
  level?: string;
  status?: string;
  notifyStatus?: string;
  handleStatus?: string;
  timeRange: [Date, Date] | null;
}

const defaultSearchParams: SearchParams = {
  keyword: '',
  metric: undefined,
  level: undefined,
  status: undefined,
  notifyStatus: undefined,
  handleStatus: undefined,
  timeRange: null,
};

/** 处理动作的文案随目标状态变化，避免「确定」按钮下用户不知道自己在做什么；
 *  措辞与行内按钮保持一致，否则点「标记已处理」弹出「关闭告警」会让人以为点错了。
 *  `done` 单列一份而非由 okText 拼「已 + xxx」，否则会得出「已标记已处理」这种叠词 */
const HANDLE_ACTION_META: Record<
  MonitorAlertHandleStatus,
  { title: string; okText: string; done: string; hint: string }
> = {
  acknowledged: {
    title: '认领告警',
    okText: '认领',
    done: '已认领',
    hint: '认领后该告警计入你的处理中列表，其他人能看到已有人跟进。',
  },
  closed: {
    title: '标记已处理',
    okText: '标记已处理',
    done: '已标记为已处理',
    hint: '确认问题已处理完毕；系统仍会按指标独立判断是否恢复。',
  },
  pending: {
    title: '撤销认领',
    okText: '撤销认领',
    done: '已撤销认领',
    hint: '撤销后清空处理人与备注，告警重新回到待处理列表。',
  },
};

function formatNotifyChannels(event: MonitorAlertEvent) {
  return event.notifyChannels.map((channel) => MONITOR_CHANNEL_LABELS[channel] ?? channel).join('、');
}

function renderAlertEventDetails(event?: MonitorAlertEvent) {
  if (!event) return null;

  const channels = formatNotifyChannels(event);
  const textStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;
  const hasHandleDetails = event.handleStatus !== 'pending' || Boolean(event.handleNote?.trim());

  return (
    <Descriptions
      size="small"
      data={[
        ...(event.message?.trim()
          ? [{ key: '告警描述', value: <Typography.Text style={textStyle}>{event.message}</Typography.Text> }]
          : []),
        ...(channels || event.notifyStatus === 'skipped'
          ? [{ key: '通知渠道', value: channels || '规则未配置任何通知渠道' }]
          : []),
        ...(event.notifyError?.trim()
          ? [
              {
                key: '通知错误',
                value: (
                  <Typography.Text type="danger" style={textStyle}>
                    {event.notifyError}
                  </Typography.Text>
                ),
              },
            ]
          : []),
        ...(hasHandleDetails
          ? [
              { key: '处理状态', value: HANDLE_CONFIG[event.handleStatus]?.label ?? event.handleStatus },
              { key: '处理人', value: event.handledByName ?? EMPTY_PLACEHOLDER },
              { key: '处理时间', value: event.handledAt ?? EMPTY_PLACEHOLDER },
              ...(event.acknowledgedAt ? [{ key: '认领时间', value: event.acknowledgedAt }] : []),
              {
                key: '处理备注',
                value: <Typography.Text style={textStyle}>{event.handleNote ?? '暂无备注'}</Typography.Text>,
              },
            ]
          : []),
      ]}
    />
  );
}

/**
 * 告警事件面板：表格 + 全套筛选（保留查询条件） + 批量处理 + 导出 + 处理弹窗。
 * `ruleId` 锁定单规则时由调用方传入（规则页抽屉）；路由页不传，改从 URL 取。
 */
export function AlertEventsPanel({
  ruleId,
  onClearRuleId,
}: Readonly<{
  ruleId?: number;
  /** 锁定规则可清除时提供：规则标签显示关闭按钮 */
  onClearRuleId?: () => void;
}>) {
  const { hasPermission } = usePermission();
  const navigate = useNavigate();
  // 规则锁定（抽屉传入 ruleId 且不可清除）：标题已点名规则，规则标签与恒定条件（关键字/指标/级别）不再展示
  const lockedRule = ruleId !== undefined && onClearRuleId === undefined;

  const canHandle = hasPermission('alert:event:handle');
  const { selectedRowKeys, clear: clearSelection, rowSelection } = useRowSelection();
  const [handleTarget, setHandleTarget] = useState<{ ids: number[]; handleStatus: MonitorAlertHandleStatus } | null>(
    null,
  );
  const [handleFormApi, setHandleFormApi] = useState<FormApi | null>(null);

  const { sort, sortColumn, changeSort } = useServerTableSort(monitorAlertEventSortFields, { urlKey: 'list' });
  const { bind, bindKeyword, handleSearch, handleReset, resetPage, tableProps, filterQuery } = useListPage({
    urlKey: 'list',
    defaults: defaultSearchParams,
    listKey: monitorAlertKeys.eventLists,
    onSearch: clearSelection,
    onReset: clearSelection,
    useList: useMonitorAlertEventList,
    toQuery: (s) => ({
      keyword: s.keyword,
      metric: enumValueOf(MONITOR_METRICS, s.metric),
      level: enumValueOf(MONITOR_ALERT_LEVELS, s.level),
      status: enumValueOf(MONITOR_ALERT_EVENT_STATUSES, s.status),
      notifyStatus: enumValueOf(MONITOR_ALERT_NOTIFY_STATUSES, s.notifyStatus),
      handleStatus: enumValueOf(MONITOR_ALERT_HANDLE_STATUSES, s.handleStatus),
      ruleId,
      ...formatDateTimeRangeForApi(s.timeRange),
    }),
    table: { rowSelection: canHandle ? rowSelection : undefined },
    extraQuery: sort,
  });

  const handleMutation = useHandleMonitorAlertEvent();
  const batchHandleMutation = useBatchHandleMonitorAlertEvents();
  const submitting = handleMutation.isPending || batchHandleMutation.isPending;

  function openHandleModal(ids: number[], handleStatus: MonitorAlertHandleStatus) {
    setHandleTarget({ ids, handleStatus });
  }

  async function submitHandle() {
    if (!handleTarget) return;
    const note = (handleFormApi?.getValue('note') as string | undefined)?.trim() || null;
    const { ids, handleStatus } = handleTarget;
    if (ids.length === 1) {
      await handleMutation.mutateAsync({ params: { id: ids[0] }, body: { handleStatus, note } });
    } else {
      await batchHandleMutation.mutateAsync({ body: { ids, handleStatus, note } });
    }
    const meta = HANDLE_ACTION_META[handleStatus];
    Toast.success(`${meta.done}${ids.length > 1 ? `（${ids.length} 条）` : ''}`);
    setHandleTarget(null);
    clearSelection();
  }

  const columns: ColumnProps<MonitorAlertEvent>[] = [
    {
      title: '规则',
      dataIndex: 'ruleName',
      width: 180,
      ellipsis: true,
      render: (value: string) => value || EMPTY_PLACEHOLDER,
    },
    { ...dateTimeColumn('触发时间', 'triggeredAt'), ...sortColumn('triggeredAt') },
    {
      title: '触发条件',
      dataIndex: 'metric',
      width: 210,
      render: (_: unknown, r: MonitorAlertEvent) => (
        <MonitorMetricCondition metric={r.metric} operator={r.operator} threshold={r.threshold} />
      ),
    },
    {
      title: '实际值',
      dataIndex: 'value',
      width: 130,
      render: (v: number, r: MonitorAlertEvent) => <b>{formatMonitorMetricValue(r.metric, v)}</b>,
    },
    {
      title: '级别',
      dataIndex: 'level',
      width: 80,
      ...sortColumn('level'),
      render: (v: string) => <MonitorAlertLevelTag level={v} />,
    },
    { title: '描述', dataIndex: 'message', minWidth: 280, render: renderEllipsis },
    {
      title: '通知状态',
      dataIndex: 'notifyStatus',
      width: 120,
      render: (_: unknown, r: MonitorAlertEvent) => {
        const config = NOTIFY_CONFIG[r.notifyStatus];
        const channels = formatNotifyChannels(r);
        const tip =
          r.notifyError ??
          (r.notifyStatus === 'skipped' ? '规则未配置任何通知渠道' : channels ? `已尝试渠道：${channels}` : undefined);
        const tag = (
          <Tag color={config?.color ?? 'grey'} size="small">
            {config?.label ?? r.notifyStatus}
          </Tag>
        );
        return tip ? <Tooltip content={tip}>{tag}</Tooltip> : tag;
      },
    },
    dateTimeColumn('通知时间', 'notifiedAt', { empty: EMPTY_PLACEHOLDER }),
    { title: '处理人', dataIndex: 'handledByName', width: 110, render: renderEllipsis },
    dateTimeColumn('恢复时间', 'resolvedAt'),
    {
      title: '处理状态',
      dataIndex: 'handleStatus',
      width: 110,
      fixed: 'right',
      render: (_: unknown, r: MonitorAlertEvent) => {
        const config = HANDLE_CONFIG[r.handleStatus];
        const tag = (
          <Tag color={config?.color ?? 'grey'} size="small">
            {config?.label ?? r.handleStatus}
          </Tag>
        );
        return r.handleNote ? <Tooltip content={r.handleNote}>{tag}</Tooltip> : tag;
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      fixed: 'right',
      render: (s: string) => <MonitorAlertStateTag state={s} okText="已恢复" />,
    },
    createOperationColumn<MonitorAlertEvent>({
      desktopInlineKeys: ['ack', 'close'],
      width: 180,
      actions: (record) => [
        {
          key: 'viewLog',
          label: '查看日志',
          hidden: !(record.metric in LOG_METRIC_LEVEL) || !hasPermission('system:log:files'),
          onClick: () => {
            // 按触发日期定位当天应用日志文件（app.日期.1.log）
            const date = record.triggeredAt?.slice(0, 10);
            void navigate({
              href: `/system/log-files?file=app.${date}.1.log&level=${LOG_METRIC_LEVEL[record.metric]}`,
            });
          },
        },
        {
          key: 'ack',
          label: '认领',
          hidden: !canHandle || record.handleStatus !== 'pending',
          onClick: () => openHandleModal([record.id], 'acknowledged'),
        },
        {
          key: 'close',
          label: '标记已处理',
          hidden: !canHandle || record.handleStatus === 'closed',
          onClick: () => openHandleModal([record.id], 'closed'),
        },
        {
          key: 'reopen',
          label: '撤销认领',
          hidden: !canHandle || record.handleStatus === 'pending',
          onClick: () => openHandleModal([record.id], 'pending'),
        },
      ],
    }),
  ];

  const renderBatchActions = () =>
    canHandle && selectedRowKeys.length > 0 ? (
      <>
        <Button theme="light" onClick={() => openHandleModal(selectedRowKeys, 'acknowledged')}>
          批量认领 ({selectedRowKeys.length})
        </Button>
        <Button theme="light" onClick={() => openHandleModal(selectedRowKeys, 'closed')}>
          批量标记已处理 ({selectedRowKeys.length})
        </Button>
      </>
    ) : null;

  const actionMeta = handleTarget ? HANDLE_ACTION_META[handleTarget.handleStatus] : null;

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={
          lockedRule ? undefined : (
            <>
              {ruleId ? (
                <Tag color="blue" closable={onClearRuleId !== undefined} onClose={onClearRuleId}>
                  仅看规则 #{ruleId}
                </Tag>
              ) : null}
              <KeywordInput placeholder="搜索规则名称或描述..." {...bindKeyword('keyword')} />
            </>
          )
        }
        filters={
          <>
            {lockedRule ? null : (
              <>
                <MonitorMetricFilterSelect {...bind('metric')} />
                <FilterSelect placeholder="全部级别" items={MONITOR_ALERT_LEVEL_OPTIONS} {...bind('level')} />
              </>
            )}
            <StatusSelect items={MONITOR_ALERT_EVENT_STATUS_OPTIONS} {...bind('status')} />
            <FilterSelect
              placeholder="全部处理状态"
              items={MONITOR_ALERT_HANDLE_STATUS_OPTIONS}
              {...bind('handleStatus')}
              width={140}
            />
            <FilterSelect
              placeholder="全部通知状态"
              items={MONITOR_ALERT_NOTIFY_STATUS_OPTIONS}
              {...bind('notifyStatus')}
              width={140}
            />
            <DateRangeFilter {...bind('timeRange')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        actions={
          <>
            {renderBatchActions()}
            <ExportButton entity="alert.monitor-alert-events" query={filterQuery} permission="alert:event:export" />
          </>
        }
        filterTitle="告警事件筛选"
      />

      <ConfigurableTable<MonitorAlertEvent>
        columns={columns}
        empty="暂无告警记录"
        onChange={(change) => changeSort(change, resetPage)}
        {...tableProps}
        hideExpandedColumn
        rowExpandable={(event) =>
          Boolean(
            event &&
            (event.message?.trim() ||
              event.notifyError?.trim() ||
              event.notifyChannels.length ||
              event.notifyStatus === 'skipped' ||
              event.handleStatus !== 'pending' ||
              event.handleNote?.trim()),
          )
        }
        expandedRowRender={renderAlertEventDetails}
      />

      {/* 处理弹窗不走 useEditModal：它不是实体的新增 / 编辑，而是对既有记录的状态流转 */}
      <AppModal
        title={actionMeta?.title ?? '处理告警'}
        visible={handleTarget !== null}
        okText={actionMeta?.okText}
        confirmLoading={submitting}
        onOk={() => void submitHandle()}
        onCancel={() => setHandleTarget(null)}
        closeOnEsc
        width={520}
      >
        <p style={{ marginTop: 0, color: 'var(--semi-color-text-1)' }}>
          {handleTarget && handleTarget.ids.length > 1
            ? `将对选中的 ${handleTarget.ids.length} 条告警执行此操作。`
            : null}
          {actionMeta?.hint}
        </p>
        <Form
          key={`${handleTarget?.handleStatus ?? ''}-${handleTarget?.ids.join(',') ?? ''}`}
          getFormApi={setHandleFormApi}
          labelPosition="left"
          labelWidth={72}
        >
          {handleTarget?.handleStatus !== 'pending' && (
            <Form.TextArea
              field="note"
              label="处理备注"
              placeholder="可选，记录原因与处置动作"
              maxCount={500}
              autosize={{ minRows: 3, maxRows: 6 }}
            />
          )}
        </Form>
      </AppModal>
    </div>
  );
}

/**
 * 路由页：URL 是联查的唯一来源（规则页「查看事件」/ 概览统计卡跳转），刷新后依然生效。
 * 与旧行为一致：ruleId 及筛选初值取自 URL，关闭规则标签时清空 URL 参数。
 */
const alertEventsSearch = {
  ruleId: optionalNumberField({ integer: true, positive: true }),
};

export default function AlertEventsPage() {
  const search = usePageSearch(alertEventsSearch);
  const { ruleId } = search.values;
  const list = useListUrl('list');
  useListDeepLink(['keyword', 'level', 'status', 'notifyStatus', 'handleStatus', 'startTime', 'endTime'], (params) => {
    const keyword = params.keyword?.trim() ?? '';
    const level = enumValueOf(MONITOR_ALERT_LEVELS, params.level);
    const status = enumValueOf(MONITOR_ALERT_EVENT_STATUSES, params.status);
    const notifyStatus = enumValueOf(MONITOR_ALERT_NOTIFY_STATUSES, params.notifyStatus);
    const handleStatus = enumValueOf(MONITOR_ALERT_HANDLE_STATUSES, params.handleStatus);
    const start = parseDateTimeParam(params.startTime);
    const end = parseDateTimeParam(params.endTime);
    const timeRange: [Date, Date] | null = start && end && start <= end ? [start, end] : null;
    if (!keyword && !level && !status && !notifyStatus && !handleStatus && !timeRange) return;
    const filters = encodeListFilters(
      { ...defaultSearchParams, keyword, level, status, notifyStatus, handleStatus, timeRange },
      defaultSearchParams,
    );
    list.update({ filters, page: null }, true);
  });
  return (
    <AlertEventsPanel ruleId={ruleId} onClearRuleId={ruleId ? () => search.clear({ replace: true }) : undefined} />
  );
}
