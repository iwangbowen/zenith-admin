import PageLoading from '@/components/PageLoading';
import { textSorter } from '@/utils/table-sorters';
import { entityRelationColumn } from '@/components/entity-relations/entity-relation-columns';
/**
 * 通知策略中心（管理员）。
 *
 * Tab 1 事件策略：事件目录（来自代码常量）+ 当前作用域的渠道覆盖与锁定；
 * Tab 2 投递日志：每次派发的「收件人 × 渠道」决策与归因，回答「为什么他没收到」。
 */
import { useEffect, useMemo, useState } from 'react';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';
import {
  Button,
  Descriptions,
  Modal,
  SideSheet,
  Spin,
  Switch,
  Tabs,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Lock, RotateCcw, Unlock } from 'lucide-react';
import DOMPurify from 'dompurify';
import {
  NOTIFICATION_CHANNEL_LABELS,
  NOTIFICATION_DECISION_LABELS,
  NOTIFICATION_DECISION_OPTIONS,
  NOTIFICATION_REASON_CODE_LABELS,
  NOTIFICATION_SEVERITY_LABELS,
  type NotificationChannel,
  type NotificationDecision,
  type NotificationDispatch,
  type NotificationPolicyEvent,
  type NotificationReasonCode,
  NOTIFICATION_CHANNEL_OPTIONS,
} from '@zenith/shared/messaging';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { ListSearchToolbar, listTableProps } from '@/components/list-page';
import { DateRangeFilter, FilterSelect } from '@/components/search-filters';
import { dateTimeColumn, overflowTagColumn, renderEllipsis, EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { formatDateTimeRangeForApi } from '@/utils/date';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import {
  notificationPolicyKeys,
  useNotificationDispatchContent,
  useNotificationDispatches,
  useNotificationOutboxDetail,
  useNotificationPolicyEvents,
  useResetNotificationOverride,
  useSaveNotificationOverride,
  useTestFireNotification,
} from '@/hooks/queries/notification-policies';
import { NOTIFICATION_SEVERITY_TAG_COLOR } from './notify-tag-colors';
import { EntityContextView } from '@/components/entity-relations/EntityRelationButton';

const { Text } = Typography;

const DECISION_TAG_COLOR: Record<NotificationDecision, 'green' | 'grey' | 'blue' | 'cyan' | 'red'> = {
  sent: 'green',
  suppressed: 'grey',
  deferred: 'blue',
  deduped: 'cyan',
  failed: 'red',
};

// ─── Tab 1：事件策略 ───────────────────────────────────────────────────────────

function ChannelPolicyCell({ event, canSave }: Readonly<{ event: NotificationPolicyEvent; canSave: boolean }>) {
  const saveMutation = useSaveNotificationOverride();
  const resetMutation = useResetNotificationOverride();

  return (
    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
      {event.channels.map((cell) => {
        const effective = cell.override?.enabled ?? cell.defaultEnabled;
        const locked = cell.override?.locked ?? cell.defaultLocked;
        const overridden = cell.override !== null;
        const inheritedLock = !overridden && cell.defaultLocked;
        const lockAction = locked ? '解锁' : '锁定';
        const lockTooltip = inheritedLock
          ? '继承平台锁定，点击后在当前租户创建解锁覆盖'
          : locked
            ? '已锁定：用户不可自行修改，点击解锁'
            : '未锁定：用户可自行开关，点击锁定';
        return (
          <span key={cell.channel} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Text type="tertiary" size="small">
              {NOTIFICATION_CHANNEL_LABELS[cell.channel]}
            </Text>
            <Switch
              size="small"
              checked={effective}
              disabled={!canSave || saveMutation.isPending}
              onChange={(checked) => {
                saveMutation.mutate(
                  { body: { eventKey: event.key, channel: cell.channel, enabled: checked, locked } },
                  { onSuccess: () => Toast.success('策略已更新') },
                );
              }}
              aria-label={`${event.label} - ${NOTIFICATION_CHANNEL_LABELS[cell.channel]}`}
            />
            {!event.mandatory && (
              <Tooltip content={lockTooltip}>
                <Button
                  theme="borderless"
                  size="small"
                  disabled={!canSave || saveMutation.isPending || resetMutation.isPending}
                  icon={
                    locked ? <Lock size={13} /> : <Unlock size={13} style={{ color: 'var(--semi-color-text-3)' }} />
                  }
                  onClick={() => {
                    saveMutation.mutate(
                      { body: { eventKey: event.key, channel: cell.channel, enabled: effective, locked: !locked } },
                      { onSuccess: () => Toast.success(locked ? '已解锁' : '已锁定') },
                    );
                  }}
                  aria-label={inheritedLock ? '继承平台锁定，覆盖后解锁' : lockAction}
                />
              </Tooltip>
            )}
            {overridden && (
              <Tooltip content="存在覆盖，点击恢复默认">
                <Button
                  theme="borderless"
                  size="small"
                  disabled={!canSave}
                  icon={<RotateCcw size={13} />}
                  loading={resetMutation.isPending}
                  onClick={() => {
                    resetMutation.mutate(
                      { body: { eventKey: event.key, channel: cell.channel } },
                      { onSuccess: () => Toast.success('已恢复默认') },
                    );
                  }}
                  aria-label="恢复默认"
                />
              </Tooltip>
            )}
          </span>
        );
      })}
    </div>
  );
}

function PolicyEventsTab() {
  const { hasPermission: can } = usePermission();
  const canSave = can('system:notify-policy:save');
  const canTest = can('system:notify-policy:test');
  const eventsQuery = useNotificationPolicyEvents();
  const events = useMemo(() => eventsQuery.data ?? [], [eventsQuery.data]);
  const testMutation = useTestFireNotification();

  // group key → 中文分组名（组头整行渲染用）
  const groupLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const event of events) {
      if (!map.has(event.group)) map.set(event.group, event.groupLabel);
    }
    return map;
  }, [events]);

  const columns: ColumnProps<NotificationPolicyEvent>[] = [
    {
      // 事件文案最长约 254px（如「错误监控告警（前端错误 / 服务端异常）」），加锁图标共约 272px；
      // 原 260 定宽只剩 228px 可用，长事件名会折成两行。列宽给到 360（可用 328），
      // 常见屏幕下右侧弹性列（渠道策略，最小 420）仍有充足宽度；超出部分单行省略出 tooltip
      title: '事件',
      dataIndex: 'label',
      sorter: textSorter((row: NotificationPolicyEvent) => row.label),
      width: 360,
      render: (label: string, record) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
          <Text ellipsis={{ showTooltip: true }} style={{ minWidth: 0 }}>
            {label}
          </Text>
          {record.mandatory && (
            <Tooltip content="必达通知：用户不可退订">
              <Lock size={12} style={{ flexShrink: 0, color: 'var(--semi-color-text-2)' }} />
            </Tooltip>
          )}
        </span>
      ),
    },
    {
      title: '级别',
      dataIndex: 'severity',
      width: 80,
      render: (v: NotificationPolicyEvent['severity']) => (
        <Tag size="small" color={NOTIFICATION_SEVERITY_TAG_COLOR[v]}>
          {NOTIFICATION_SEVERITY_LABELS[v]}
        </Tag>
      ),
    },
    overflowTagColumn<NotificationPolicyEvent>({
      title: '特性',
      dataIndex: 'bypassQuietHours',
      width: 170,
      contentWidth: 138,
      getItems: (bypass, record) => [
        ...(record.mandatory ? [{ key: 'mandatory', label: '必达', color: 'red' as const }] : []),
        ...((bypass as boolean) ? [{ key: 'bypass', label: '穿透免打扰', color: 'orange' as const }] : []),
      ],
      tagSize: 'small',
      empty: (
        <Text type="tertiary" size="small">
          {EMPTY_PLACEHOLDER}
        </Text>
      ),
    }),
    {
      title: '渠道策略（开关 / 锁定 / 恢复默认）',
      dataIndex: 'channels',
      minWidth: 420,
      render: (_v, record) => (record ? <ChannelPolicyCell event={record} canSave={canSave} /> : null),
    },
    ...(canTest
      ? [
          createOperationColumn<NotificationPolicyEvent>({
            width: 120,
            actions: (record) => [
              {
                key: 'test',
                label: '测试触发',
                loading: testMutation.isPending && testMutation.variables?.body.eventKey === record.key,
                disabled: testMutation.isPending,
                onClick: () => {
                  Modal.confirm({
                    title: `测试触发「${record.label}」？`,
                    content: '以当前账号为收件人真实派发一次，模板变量填示例值，结果见「投递日志」。',
                    onOk: () => {
                      testMutation.mutate(
                        { body: { eventKey: record.key } },
                        {
                          onSuccess: () => Toast.success('已触发，请在「投递日志」查看派发结果'),
                        },
                      );
                    },
                  });
                },
              },
            ],
          }),
        ]
      : []),
  ];

  if (eventsQuery.isPending) {
    return <PageLoading inline />;
  }
  return (
    <ConfigurableTable
      clientSortKey="events"
      columnSettings={false}
      columns={columns}
      empty="暂无事件"
      {...listTableProps(eventsQuery, { rowKey: 'key' })}
      groupBy={(record?: NotificationPolicyEvent) => record?.group ?? ''}
      clickGroupedRowToExpand
      defaultExpandAllGroupRows
      renderGroupSection={(groupKey) => <Text strong>{groupLabels.get(String(groupKey)) ?? String(groupKey)}</Text>}
    />
  );
}

// ─── Tab 2：投递日志 ───────────────────────────────────────────────────────────

interface DispatchSearchParams {
  eventKey: string | undefined;
  channel: NotificationChannel | undefined;
  decision: NotificationDecision | undefined;
  timeRange: [Date, Date] | null;
}

const defaultDispatchParams: DispatchSearchParams = {
  eventKey: undefined,
  channel: undefined,
  decision: undefined,
  timeRange: null,
};

const CHANNEL_OPTIONS = NOTIFICATION_CHANNEL_OPTIONS;

function dispatchRecipientLabel(record: NotificationDispatch) {
  return (
    record.recipientName ??
    record.recipientAddress ??
    (record.recipientId !== null ? `#${record.recipientId}` : EMPTY_PLACEHOLDER)
  );
}

function DispatchLogTab() {
  const [selectedDispatch, setSelectedDispatch] = useState<NotificationDispatch>();
  const eventsQuery = useNotificationPolicyEvents();
  const eventOptions = useMemo(
    () =>
      (eventsQuery.data ?? []).map((event) => ({ value: event.key, label: `${event.groupLabel} · ${event.label}` })),
    [eventsQuery.data],
  );

  const { page, pageSize, buildPagination, bind, submittedParams, handleSearch, handleReset } =
    useListSearch<DispatchSearchParams>({
      urlKey: 'list',
      defaults: defaultDispatchParams,
      listKey: notificationPolicyKeys.dispatches,
    });

  const { startTime, endTime } = formatDateTimeRangeForApi(submittedParams.timeRange);
  const listQuery = useNotificationDispatches({
    page,
    pageSize,
    eventKey: submittedParams.eventKey,
    channel: submittedParams.channel,
    decision: submittedParams.decision,
    startTime,
    endTime,
  });

  const columns: ColumnProps<NotificationDispatch>[] = [
    entityRelationColumn<NotificationDispatch>('notification.outbox', (record) => record.outboxId),
    dateTimeColumn('派发时间', 'createdAt'),
    { title: '事件', dataIndex: 'eventLabel', width: 180, render: renderEllipsis },
    {
      // 收件人回退链依次是展示名 / 可达地址（裸邮箱、Webhook 地址可以很长）/ #ID，
      // 三者都可能超过列宽：加宽到 200 并单行省略，长值出 tooltip 而不是换行
      title: '收件人',
      dataIndex: 'recipientName',
      width: 200,
      render: (_v, record) => renderEllipsis(record && dispatchRecipientLabel(record)),
    },
    {
      // 渠道标签来自 NOTIFICATION_CHANNEL_LABELS（最长「聊天卡片」/「App 推送」约 56px），
      // 90 定宽下可用仅 58px 会把标签折成两行；加宽到 120 后仍有省略兼底，文案变长也不会换行
      title: '渠道',
      dataIndex: 'channel',
      width: 120,
      render: (v: NotificationChannel) => renderEllipsis(NOTIFICATION_CHANNEL_LABELS[v]),
    },
    {
      // 归因文案来自 NOTIFICATION_REASON_CODE_LABELS，最长「收件人已关闭该事件的此渠道」约 182px，
      // 原 220 定宽只剩 188px 可用，贴近临界就会折行；加宽到 240 并单行省略
      title: '归因',
      dataIndex: 'reasonCode',
      width: 240,
      render: (v: string | null) =>
        renderEllipsis(v ? (NOTIFICATION_REASON_CODE_LABELS[v as NotificationReasonCode] ?? v) : null),
    },
    { title: '失败详情', dataIndex: 'reasonDetail', render: renderEllipsis },
    {
      title: '结论',
      dataIndex: 'decision',
      width: 110,
      fixed: 'right' as const,
      render: (v: NotificationDecision) => (
        <Tag color={DECISION_TAG_COLOR[v]} type="light">
          {NOTIFICATION_DECISION_LABELS[v]}
        </Tag>
      ),
    },
    createOperationColumn<NotificationDispatch>({
      width: 120,
      desktopInlineKeys: ['view-notification'],
      actions: (record) => [
        { key: 'view-notification', label: '查看通知', onClick: () => setSelectedDispatch(record) },
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        filters={
          <>
            <FilterSelect placeholder="全部事件" items={eventOptions} {...bind('eventKey')} width={240} filter />
            <FilterSelect placeholder="全部渠道" items={CHANNEL_OPTIONS} {...bind('channel')} />
            <FilterSelect placeholder="全部结论" items={NOTIFICATION_DECISION_OPTIONS} {...bind('decision')} />
            <DateRangeFilter {...bind('timeRange')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
      />
      <ConfigurableTable<NotificationDispatch>
        columns={columns}
        {...listTableProps(listQuery, { pagination: buildPagination })}
      />
      <SideSheet
        title="通知投递详情"
        visible={selectedDispatch !== undefined}
        onCancel={() => setSelectedDispatch(undefined)}
        width={480}
        closeOnEsc
      >
        {selectedDispatch && <DispatchContent key={selectedDispatch.id} dispatch={selectedDispatch} />}
      </SideSheet>
    </>
  );
}

function DispatchContent({ dispatch }: { dispatch: NotificationDispatch }) {
  const query = useNotificationDispatchContent(dispatch.id);
  const result = query.data;
  return (
    <>
      <Descriptions
        align="left"
        layout="horizontal"
        column={1}
        style={{ width: '100%', overflowWrap: 'anywhere' }}
        data={[
          { key: '事件', value: dispatch.eventLabel },
          { key: '收件人', value: dispatchRecipientLabel(dispatch) },
          { key: '渠道', value: NOTIFICATION_CHANNEL_LABELS[dispatch.channel] },
          { key: '派发时间', value: dispatch.createdAt },
          { key: '结论', value: NOTIFICATION_DECISION_LABELS[dispatch.decision] },
          ...(dispatch.reasonDetail ? [{ key: '失败详情', value: dispatch.reasonDetail, span: 2 }] : []),
        ]}
      />
      {query.isPending ? (
        <Spin />
      ) : query.isError ? (
        <Text type="danger">{query.error.message || '无法读取通知内容'}</Text>
      ) : result?.status === 'unavailable' ? (
        <Text type="tertiary">原文不可用</Text>
      ) : (
        result?.status === 'available' && (
          <section style={{ marginTop: 16, overflowWrap: 'anywhere' }}>
            <Tag>
              {result.source === 'preview'
                ? '内容预览'
                : dispatch.decision === 'failed'
                  ? '尝试发送的内容'
                  : '投递原文'}
            </Tag>
            <Typography.Title heading={5} style={{ margin: '12px 0' }}>
              {result.title}
            </Typography.Title>
            {result.format === 'html' ? (
              <div
                dangerouslySetInnerHTML={{
                  __html: DOMPurify.sanitize(result.content, {
                    ALLOWED_ATTR: [],
                    FORBID_TAGS: ['a', 'img', 'svg', 'iframe', 'object', 'form', 'style'],
                  }),
                }}
              />
            ) : (
              <Text style={{ display: 'block', whiteSpace: 'pre-wrap' }}>{result.content}</Text>
            )}
          </section>
        )
      )}
    </>
  );
}

const notifyPoliciesSearch = {
  outboxId: optionalNumberField({ integer: true, positive: true }),
};

export default function NotifyPoliciesPage() {
  const [activeTab, setActiveTab] = useUrlTabState(['events', 'dispatches'] as const, 'events');
  const pageSearch = usePageSearch(notifyPoliciesSearch);
  const outboxIdParam = pageSearch.values.outboxId;
  const [detailId, setDetailId] = useState<number>();
  const detailQuery = useNotificationOutboxDetail(detailId, detailId !== undefined);
  useListDeepLink(
    ['outboxId'],
    (params) => {
      const id =
        params.outboxId && /^[1-9]\d*$/.test(params.outboxId) && Number.isSafeInteger(Number(params.outboxId))
          ? Number(params.outboxId)
          : undefined;
      if (id !== undefined) {
        setActiveTab('dispatches');
        setDetailId(id);
      }
    },
    {
      getNextParams: (params) => {
        const id =
          params.outboxId && /^[1-9]\d*$/.test(params.outboxId) && Number.isSafeInteger(Number(params.outboxId));
        return id ? { tab: 'dispatches' } : undefined;
      },
    },
  );
  useEffect(() => {
    if (detailId !== undefined && detailQuery.isError) Toast.error('通知事件不存在或无权查看');
  }, [detailId, detailQuery.isError]);
  function closeDetail() {
    setDetailId(undefined);
    if (outboxIdParam === undefined) return;
    pageSearch.set({ outboxId: undefined }, { replace: true });
  }

  return (
    <div className="page-container page-tabs-page">
      <Tabs collapsible="auto" activeKey={activeTab} onChange={(v) => setActiveTab(v as 'events' | 'dispatches')}>
        <Tabs.TabPane itemKey="events" tab="事件策略">
          <PolicyEventsTab />
        </Tabs.TabPane>
        <Tabs.TabPane itemKey="dispatches" tab="投递日志">
          <DispatchLogTab />
        </Tabs.TabPane>
      </Tabs>
      <SideSheet title="通知事件详情" visible={detailId !== undefined} onCancel={closeDetail} width={720} closeOnEsc>
        {detailQuery.data && (
          <>
            <Descriptions
              align="left"
              layout="horizontal"
              column={2}
              style={{ width: '100%', overflowWrap: 'anywhere' }}
              data={[
                { key: '事件', value: detailQuery.data.eventKey },
                { key: '状态', value: detailQuery.data.status },
                { key: '投递次数', value: detailQuery.data.attempts },
                { key: '创建时间', value: detailQuery.data.createdAt },
                { key: '计划时间', value: detailQuery.data.scheduledAt ?? EMPTY_PLACEHOLDER, span: 2 },
                { key: '错误', value: detailQuery.data.lastError ?? EMPTY_PLACEHOLDER, span: 2 },
                { key: '跳转地址', value: detailQuery.data.link ?? EMPTY_PLACEHOLDER, span: 2 },
              ]}
            />
            <EntityContextView entityType="notification.outbox" entityKey={String(detailQuery.data.id)} />
          </>
        )}
      </SideSheet>
    </div>
  );
}
