import { useEffect, useState } from 'react';
import {
  Button,
  Descriptions,
  Form,
  Modal,
  SideSheet,
  Spin,
  TabPane,
  Tabs,
  Tag,
  TextArea,
  Toast,
  Tooltip,
  Typography,
  withField,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn, type ResponsiveTableAction } from '@/components/ResponsiveTableActions';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { CreateButton } from '@/components/toolbar-controls';
import { EntityContextView } from '@/components/entity-relations/EntityRelationButton';
import UserSelect from '@/components/UserSelect';
import {
  EMPTY_PLACEHOLDER,
  createdAtColumn,
  dateTimeColumn,
  overflowTagColumn,
  renderEllipsis,
  enabledStatusColumn,
  useServerTableSort,
} from '@/utils/table-columns';
import { iotAlarmSortFields } from '@zenith/shared/iot';
import { StatCard, StatGrid, StatGridSkeleton } from '@/components/charts/StatCard';
import { formatDateForApi } from '@/utils/date';
import { useEditModal } from '@/hooks/useEditModal';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { useDictItems } from '@/hooks/useDictItems';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';
import { USER_STATUSES, enumValueOf } from '@zenith/shared/core';
import {
  IOT_ALARM_LEVELS,
  IOT_ALARM_LEVEL_LABELS,
  IOT_ALARM_LEVEL_OPTIONS,
  IOT_ALARM_RULE_TYPES,
  IOT_ALARM_RULE_TYPE_LABELS,
  IOT_ALARM_RULE_TYPE_OPTIONS,
  IOT_ALARM_STATUSES,
  IOT_ALARM_STATUS_LABELS,
  IOT_ALARM_STATUS_OPTIONS,
  IOT_COMPARE_OP_LABELS,
} from '@zenith/shared/iot';
import type {
  CreateIotAlarmRuleInput,
  CreateIotMaintenanceWindowInput,
  IotAlarm,
  IotAlarmRule,
  IotMaintenanceWindow,
} from '@zenith/shared/iot';
import {
  IotDeviceSelectField,
  IotProductSelectField,
  useIotGroupOptions,
  useIotProductOptions,
} from './components/IotSelectors';
import { IotEventSelectField, IotPropertyConditionFields } from './components/ThingModelFields';
import { formatIotDateTime, parseIotDetailId } from './iot-form-utils';
import JsonBlock from '@/components/JsonBlock';
import {
  iotAlarmKeys,
  iotAlarmRuleKeys,
  iotMaintenanceWindowKeys,
  useAcknowledgeIotAlarm,
  useDeleteIotAlarmRules,
  useDeleteIotMaintenanceWindows,
  useIotAlarmDetail,
  useIotAlarmList,
  useIotAlarmRuleList,
  useIotMaintenanceWindowList,
  useResolveIotAlarm,
  useSaveIotAlarmRule,
  useSaveIotMaintenanceWindow,
} from '@/hooks/queries/iot-alarms';
import { IOT_ALARM_LEVEL_COLORS } from './iot-tag-colors';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal, EditFormSheet } from '@/components/EditFormModal';

const { Text } = Typography;

const FormUserSelect = withField(UserSelect);

const ALARM_STATUS_COLORS = { firing: 'red', acknowledged: 'blue', resolved: 'green' } as const;

// ─── 告警记录 Tab ─────────────────────────────────────────────────────────────
interface AlarmSearchParams {
  keyword: string;
  status?: string;
  level?: string;
  ruleType?: string;
}

const defaultAlarmSearch: AlarmSearchParams = { keyword: '', status: undefined, level: undefined, ruleType: undefined };

function AlarmRecordsTab({
  detailId,
  onOpenDetail,
  onCloseDetail,
}: {
  readonly detailId: number | undefined;
  readonly onOpenDetail: (id: number) => void;
  readonly onCloseDetail: () => void;
}) {
  const { hasPermission } = usePermission();
  const {
    page,
    pageSize,
    setPage,
    buildPagination,
    bind,
    bindKeyword,
    submittedParams,
    handleSearch,
    handleReset,
    applySearch,
  } = useListSearch<AlarmSearchParams>({
    urlKey: 'alarmRecords',
    defaults: defaultAlarmSearch,
    listKey: iotAlarmKeys.lists,
  });
  const { sort, sortColumn, changeSort } = useServerTableSort(iotAlarmSortFields, {
    urlKey: 'alarmRecords',
    defaultSort: { sortBy: 'firedAt', sortOrder: 'desc' },
  });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    status: enumValueOf(IOT_ALARM_STATUSES, submittedParams.status),
    level: enumValueOf(IOT_ALARM_LEVELS, submittedParams.level),
    ruleType: enumValueOf(IOT_ALARM_RULE_TYPES, submittedParams.ruleType),
  });
  const listQuery = useIotAlarmList({
    page,
    pageSize,
    ...filterQuery,
    ...sort,
  });
  // 统计卡：以最小页读取 total（复用列表契约，无需独立聚合接口）
  const todayStart = `${formatDateForApi(new Date())} 00:00:00`;
  const firingCriticalQuery = useIotAlarmList({ page: 1, pageSize: 1, status: 'firing', level: 'critical' });
  const firingWarningQuery = useIotAlarmList({ page: 1, pageSize: 1, status: 'firing', level: 'warning' });
  const todayQuery = useIotAlarmList({ page: 1, pageSize: 1, startTime: todayStart });

  const resolveMutation = useResolveIotAlarm();
  const acknowledgeMutation = useAcknowledgeIotAlarm();
  const [resolveTarget, setResolveTarget] = useState<IotAlarm | null>(null);
  const [resolveNote, setResolveNote] = useState('');
  const detailQuery = useIotAlarmDetail(detailId);
  const detailTarget = detailId === undefined ? undefined : detailQuery.data;

  useEffect(() => {
    if (detailId === undefined || !detailQuery.isError) return;
    Toast.error('告警不存在或无权查看');
    onCloseDetail();
  }, [detailId, detailQuery.isError, onCloseDetail]);

  /** 处理人：已恢复看处理人（自动恢复无人），否则看认领人 */
  const handlerName = (r: IotAlarm): string | null => {
    if (r.status === 'resolved') return r.resolvedByName ?? (r.resolvedBy != null ? `#${r.resolvedBy}` : '自动恢复');
    return r.acknowledgedByName ?? (r.acknowledgedBy != null ? `#${r.acknowledgedBy}` : null);
  };

  const alarmActions = (record: IotAlarm): ResponsiveTableAction[] => [
    ...(hasPermission('iot:alarm:resolve') && record.status === 'firing'
      ? [
          {
            key: 'acknowledge',
            label: '认领',
            onClick: () => {
              void acknowledgeMutation.mutateAsync({ params: { id: record.id } }).then(() => {
                Toast.success('已认领，升级计时停止');
              });
            },
          },
        ]
      : []),
    ...(hasPermission('iot:alarm:resolve') && record.status !== 'resolved'
      ? [
          {
            key: 'resolve',
            label: '处理',
            onClick: () => {
              setResolveNote('');
              setResolveTarget(record);
            },
          },
        ]
      : []),
    {
      key: 'detail',
      label: '查看详情',
      onClick: () => onOpenDetail(record.id),
    },
  ];

  const columns: ColumnProps<IotAlarm>[] = [
    {
      title: '级别',
      dataIndex: 'level',
      width: 104,
      ...sortColumn('level'),
      render: (v: IotAlarm['level']) => (
        <Tag size="small" color={IOT_ALARM_LEVEL_COLORS[v]}>
          {IOT_ALARM_LEVEL_LABELS[v]}
        </Tag>
      ),
    },
    {
      title: '规则',
      dataIndex: 'ruleName',
      width: 150,
      render: (v: string) => renderEllipsis(v),
    },
    {
      title: '类型',
      dataIndex: 'ruleType',
      width: 90,
      render: (v: IotAlarm['ruleType']) => IOT_ALARM_RULE_TYPE_LABELS[v],
    },
    {
      title: '设备',
      dataIndex: 'deviceName',
      width: 150,
      render: (v: string | null) => renderEllipsis(v),
    },
    {
      title: 'SN',
      dataIndex: 'deviceSn',
      width: 180,
      render: (v: string | null) =>
        v ? (
          <Text type="tertiary" size="small" style={{ whiteSpace: 'nowrap' }}>
            {v}
          </Text>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    {
      title: '告警内容',
      dataIndex: 'message',
      minWidth: 240,
      render: (v: string) => renderEllipsis(v),
    },
    {
      title: '处理人',
      width: 110,
      render: (_: unknown, r: IotAlarm) => renderEllipsis(handlerName(r)),
    },
    { ...dateTimeColumn<IotAlarm>('触发时间', 'firedAt'), ...sortColumn('firedAt') },
    { ...dateTimeColumn<IotAlarm>('恢复时间', 'resolvedAt'), ...sortColumn('resolvedAt') },
    overflowTagColumn<IotAlarm>({
      // 状态 + 「升」标记：超宽时收进 +N
      title: '状态',
      dataIndex: 'status',
      width: 120,
      fixed: 'right',
      contentWidth: 88,
      getItems: (v, r) => {
        const status = v as IotAlarm['status'];
        return [
          { key: 'status', label: IOT_ALARM_STATUS_LABELS[status], color: ALARM_STATUS_COLORS[status] },
          ...(r.escalatedAt
            ? [
                {
                  key: 'escalated',
                  label: <Tooltip content={`已于 ${r.escalatedAt} 升级通知`}>升</Tooltip>,
                  color: 'purple' as const,
                },
              ]
            : []),
        ];
      },
      tagSize: 'small',
    }),
    createOperationColumn<IotAlarm>({
      // 告警中：认领（52）+ 处理（52）+ 查看详情（80）+ 间距 8 = 192 内容宽 → 240；其余状态取子集
      width: 240,
      actions: alarmActions,
    }),
  ];

  return (
    <>
      {firingCriticalQuery.isLoading || firingWarningQuery.isLoading || todayQuery.isLoading ? (
        <StatGridSkeleton count={3} style={{ marginBottom: 12 }} />
      ) : (
        <StatGrid style={{ marginBottom: 12 }}>
          <StatCard
            title="告警中 · 严重"
            value={firingCriticalQuery.data?.total ?? 0}
            accent="var(--semi-color-danger)"
            onClick={() => applySearch({ ...defaultAlarmSearch, status: 'firing', level: 'critical' })}
            active={submittedParams.status === 'firing' && submittedParams.level === 'critical'}
          />
          <StatCard
            title="告警中 · 警告"
            value={firingWarningQuery.data?.total ?? 0}
            accent="var(--semi-color-warning)"
            onClick={() => applySearch({ ...defaultAlarmSearch, status: 'firing', level: 'warning' })}
            active={submittedParams.status === 'firing' && submittedParams.level === 'warning'}
          />
          <StatCard title="今日触发" value={todayQuery.data?.total ?? 0} sub="今天 0 点起新触发的告警数" />
        </StatGrid>
      )}
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索规则 / 设备 / 内容..." {...bindKeyword('keyword')} />}
        filters={
          <>
            <StatusSelect items={IOT_ALARM_STATUS_OPTIONS} {...bind('status')} />
            <FilterSelect placeholder="全部级别" items={IOT_ALARM_LEVEL_OPTIONS} {...bind('level')} />
            <FilterSelect placeholder="全部类型" items={IOT_ALARM_RULE_TYPE_OPTIONS} {...bind('ruleType')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        filterTitle="筛选条件"
      />
      <ConfigurableTable<IotAlarm>
        columns={columns}
        onChange={(change) => changeSort(change, () => setPage(1))}
        {...listTableProps(listQuery, { pagination: buildPagination, empty: '暂无告警记录' })}
      />

      {/* 处理告警：可附处理备注 */}
      <Modal
        title={resolveTarget ? `处理告警「${resolveTarget.ruleName}」` : ''}
        visible={resolveTarget !== null}
        onCancel={() => setResolveTarget(null)}
        onOk={async () => {
          if (!resolveTarget) return;
          await resolveMutation.mutateAsync({
            params: { id: resolveTarget.id },
            body: { note: resolveNote.trim() || null },
          });
          Toast.success('告警已处理');
          setResolveTarget(null);
        }}
        okText="确认处理"
        confirmLoading={resolveMutation.isPending}
        closeOnEsc
      >
        <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 8 }}>
          将标记为已恢复；若告警条件仍满足会再次触发
        </Text>
        <TextArea
          rows={3}
          maxCount={512}
          placeholder="处理备注（选填）：如现场处理情况、根因说明"
          value={resolveNote}
          onChange={setResolveNote}
        />
      </Modal>

      {/* 告警详情：只读查看认领 / 处理 / 升级链路与备注（内容多，用 SideSheet 承载；动作用页脚按钮） */}
      <SideSheet
        title={detailTarget ? `告警详情「${detailTarget.ruleName}」` : '告警详情'}
        visible={detailId !== undefined}
        onCancel={onCloseDetail}
        width={640}
        closeOnEsc
        footer={
          detailTarget && hasPermission('iot:alarm:resolve') && detailTarget.status !== 'resolved' ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {detailTarget.status === 'firing' && (
                <Button
                  loading={acknowledgeMutation.isPending}
                  onClick={() => {
                    void acknowledgeMutation.mutateAsync({ params: { id: detailTarget.id } }).then(() => {
                      Toast.success('已认领，升级计时停止');
                    });
                  }}
                >
                  认领
                </Button>
              )}
              <Button
                type="primary"
                theme="solid"
                onClick={() => {
                  setResolveNote('');
                  setResolveTarget(detailTarget);
                }}
              >
                处理
              </Button>
            </div>
          ) : null
        }
      >
        {detailQuery.isLoading && <Spin />}
        {detailTarget && (
          <>
            <Descriptions
              align="plain"
              layout="horizontal"
              column={2}
              style={{ width: '100%' }}
              data={[
                { key: '设备', value: detailTarget.deviceName ?? EMPTY_PLACEHOLDER },
                { key: 'SN', value: detailTarget.deviceSn ?? EMPTY_PLACEHOLDER },
                {
                  key: '级别',
                  value: (
                    <Tag size="small" color={IOT_ALARM_LEVEL_COLORS[detailTarget.level]}>
                      {IOT_ALARM_LEVEL_LABELS[detailTarget.level]}
                    </Tag>
                  ),
                },
                { key: '类型', value: IOT_ALARM_RULE_TYPE_LABELS[detailTarget.ruleType] },
                {
                  key: '状态',
                  value: (
                    <Tag color={ALARM_STATUS_COLORS[detailTarget.status]}>
                      {IOT_ALARM_STATUS_LABELS[detailTarget.status]}
                    </Tag>
                  ),
                  span: 2,
                },
                { key: '告警内容', value: detailTarget.message, span: 2 },
                { key: '触发时间', value: detailTarget.firedAt },
                { key: '升级通知', value: detailTarget.escalatedAt ?? '未升级' },
                {
                  key: '认领',
                  value: detailTarget.acknowledgedAt
                    ? `${detailTarget.acknowledgedByName ?? (detailTarget.acknowledgedBy != null ? `#${detailTarget.acknowledgedBy}` : EMPTY_PLACEHOLDER)} · ${detailTarget.acknowledgedAt}`
                    : '未认领',
                  span: 2,
                },
                {
                  key: '处理方式',
                  value:
                    detailTarget.status !== 'resolved'
                      ? '待处理'
                      : detailTarget.resolvedBy != null
                        ? '人工处理'
                        : '自动恢复（告警条件消失）',
                },
                {
                  key: '处理人',
                  value:
                    detailTarget.status === 'resolved'
                      ? (handlerName(detailTarget) ?? EMPTY_PLACEHOLDER)
                      : EMPTY_PLACEHOLDER,
                },
                { key: '处理时间', value: detailTarget.resolvedAt ?? EMPTY_PLACEHOLDER, span: 2 },
                {
                  key: '处理备注',
                  value: detailTarget.resolveNote ? (
                    <Text style={{ whiteSpace: 'pre-wrap' }}>{detailTarget.resolveNote}</Text>
                  ) : (
                    <Text type="tertiary">未填写</Text>
                  ),
                  span: 2,
                },
              ]}
            />
            {detailTarget.context && <JsonBlock value={detailTarget.context} />}
            <EntityContextView entityType="iot.alarm" entityKey={String(detailTarget.id)} />
          </>
        )}
      </SideSheet>
    </>
  );
}

// ─── 告警规则 Tab ─────────────────────────────────────────────────────────────
interface RuleSearchParams {
  keyword: string;
  ruleType?: string;
  status?: string;
}

const defaultRuleSearch: RuleSearchParams = { keyword: '', ruleType: undefined, status: undefined };

function AlarmRulesTab() {
  const { hasPermission } = usePermission();
  const { page, pageSize, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<RuleSearchParams>({
      urlKey: 'alarmRules',
      defaults: defaultRuleSearch,
      listKey: iotAlarmRuleKeys.lists,
    });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    ruleType: enumValueOf(IOT_ALARM_RULE_TYPES, submittedParams.ruleType),
    status: enumValueOf(USER_STATUSES, submittedParams.status),
  });
  const listQuery = useIotAlarmRuleList({
    page,
    pageSize,
    ...filterQuery,
  });
  const { items: statusItems } = useDictItems('common_status');

  const modal = useEditModal<IotAlarmRule, Partial<CreateIotAlarmRuleInput>, Partial<CreateIotAlarmRuleInput>>({
    entityName: '告警规则',
    save: useSaveIotAlarmRule(),
    toValues: (r) => ({
      name: r.name,
      productId: r.productId,
      deviceId: r.deviceId,
      ruleType: r.ruleType,
      propertyIdentifier: r.propertyIdentifier,
      operator: r.operator,
      threshold: r.threshold,
      consecutiveCount: r.consecutiveCount,
      offlineMinutes: r.offlineMinutes,
      eventIdentifier: r.eventIdentifier,
      level: r.level,
      notifyUserIds: r.notifyUserIds,
      escalateAfterMinutes: r.escalateAfterMinutes,
      escalateUserIds: r.escalateUserIds,
      status: r.status,
    }),
    defaults: {
      ruleType: 'threshold',
      level: 'warning',
      consecutiveCount: 1,
      status: 'enabled',
      notifyUserIds: [],
      escalateUserIds: [],
    },
    beforeSave: (values, { isEdit }) => ({
      name: values.name,
      ...(isEdit ? {} : { productId: values.productId, ruleType: values.ruleType }),
      deviceId: values.deviceId ?? null,
      propertyIdentifier: values.propertyIdentifier ?? null,
      operator: values.operator ?? null,
      threshold: values.threshold ?? null,
      consecutiveCount: values.consecutiveCount || 1,
      offlineMinutes: values.offlineMinutes ?? null,
      eventIdentifier: values.eventIdentifier ?? null,
      level: values.level,
      notifyUserIds: values.notifyUserIds ?? [],
      escalateAfterMinutes: values.escalateAfterMinutes ?? null,
      escalateUserIds: values.escalateUserIds ?? [],
      status: values.status,
    }),
    // 「升级时长（分钟）」「离线时长（分钟）」8 字标签不换行
    labelWidth: 130,
  });

  const deleteMutation = useDeleteIotAlarmRules();

  const columns: ColumnProps<IotAlarmRule>[] = [
    {
      title: '规则名称',
      dataIndex: 'name',
      minWidth: 170,
      render: (v: string) => renderEllipsis(v),
    },
    {
      title: '类型',
      dataIndex: 'ruleType',
      width: 90,
      render: (v: IotAlarmRule['ruleType']) => IOT_ALARM_RULE_TYPE_LABELS[v],
    },
    {
      title: '触发条件',
      width: 250,
      render: (_: unknown, r: IotAlarmRule) => {
        let text: string;
        if (r.ruleType === 'threshold') {
          text = `${r.propertyIdentifier} ${r.operator ? IOT_COMPARE_OP_LABELS[r.operator] : ''} ${r.threshold}${r.consecutiveCount > 1 ? `（连续 ${r.consecutiveCount} 次）` : ''}`;
        } else if (r.ruleType === 'offline') {
          text = `离线超过 ${r.offlineMinutes} 分钟`;
        } else {
          text = `上报事件 ${r.eventIdentifier}`;
        }
        return renderEllipsis(text);
      },
    },
    {
      title: '所属产品',
      dataIndex: 'productName',
      width: 170,
      render: (v: string | null) => renderEllipsis(v),
    },
    {
      title: '生效范围',
      dataIndex: 'deviceName',
      width: 140,
      render: (v: string | null) => (v ? renderEllipsis(`仅 ${v}`) : '全部设备'),
    },
    {
      title: '级别',
      dataIndex: 'level',
      width: 80,
      render: (v: IotAlarmRule['level']) => (
        <Tag size="small" color={IOT_ALARM_LEVEL_COLORS[v]}>
          {IOT_ALARM_LEVEL_LABELS[v]}
        </Tag>
      ),
    },
    {
      title: '接收人',
      width: 90,
      align: 'right',
      render: (_: unknown, r: IotAlarmRule) =>
        r.notifyUserIds.length > 0 ? `${r.notifyUserIds.length} 人` : EMPTY_PLACEHOLDER,
    },
    createdAtColumn,
    enabledStatusColumn(),
    createOperationColumn<IotAlarmRule>({
      width: 150,
      actions: (record) => [
        ...(hasPermission('iot:alarm:rule:update')
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => modal.openEdit(record),
              },
            ]
          : []),
        deleteAction({
          hidden: !hasPermission('iot:alarm:rule:delete'),
          title: `确定要删除规则「${record.name}」吗？`,
          content: '历史告警记录保留，仅停止后续触发',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索规则名称..." {...bindKeyword('keyword')} />}
        filters={
          <>
            <FilterSelect placeholder="全部类型" items={IOT_ALARM_RULE_TYPE_OPTIONS} {...bind('ruleType')} />
            <StatusSelect items={statusItems} {...bind('status')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        create={
          <CreateButton permission="iot:alarm:rule:create" onClick={modal.openCreate}>
            新增规则
          </CreateButton>
        }
        filterTitle="筛选条件"
      />
      <ConfigurableTable<IotAlarmRule>
        columns={columns}
        {...listTableProps(listQuery, {
          pagination: buildPagination,
          empty: '暂无告警规则，点击「新增规则」创建第一条',
        })}
      />

      <EditFormSheet modal={modal} width={640}>
        {({ formState }) => <RuleFormBody isEdit={modal.isEdit} values={formState.values as Record<string, unknown>} />}
      </EditFormSheet>
    </>
  );
}

/** 规则表单体：按所选产品加载物模型联想，按规则类型切换条件字段 */
function RuleFormBody({ isEdit, values }: Readonly<{ isEdit: boolean; values: Record<string, unknown> }>) {
  const productId = (values.productId as number | undefined) ?? null;
  const ruleType = (values.ruleType as string | undefined) ?? 'threshold';

  return (
    <>
      <Form.Input
        field="name"
        label="规则名称"
        placeholder="如：机房温度过高"
        rules={[{ required: true, message: '规则名称不能为空' }]}
      />
      <IotProductSelectField isEdit={isEdit} />
      <IotDeviceSelectField productId={productId} />
      <Form.RadioGroup
        field="ruleType"
        label="规则类型"
        disabled={isEdit}
        extraText={isEdit ? '规则类型不可变更' : undefined}
      >
        {IOT_ALARM_RULE_TYPE_OPTIONS.map((o) => (
          <Form.Radio key={o.value} value={o.value}>
            {o.label}
          </Form.Radio>
        ))}
      </Form.RadioGroup>

      {ruleType === 'threshold' && <IotPropertyConditionFields productId={productId} includeConsecutiveCount />}
      {ruleType === 'offline' && (
        <Form.InputNumber
          field="offlineMinutes"
          label="离线时长（分钟）"
          min={1}
          max={10080}
          style={{ width: 200 }}
          rules={[{ required: true, message: '请填写离线时长' }]}
          extraText="设备离线超过该时长触发告警，上线自动恢复"
        />
      )}
      {ruleType === 'event' && <IotEventSelectField productId={productId} />}

      <Form.Select
        field="level"
        label="告警级别"
        style={{ width: 200 }}
        optionList={IOT_ALARM_LEVEL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
      />
      <FormUserSelect
        field="notifyUserIds"
        label="通知接收人"
        multiple
        placeholder="选择接收告警通知的用户"
        extraText="通过通知中心派发（站内信默认开启，用户可自行订阅邮件等渠道）；不选则只记录告警"
      />
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <Form.InputNumber
          field="escalateAfterMinutes"
          label="升级时长（分钟）"
          min={1}
          max={1440}
          style={{ width: 160 }}
          showClear
          extraText="触发后超时未认领/未恢复即升级通知；留空 = 不升级"
        />
      </div>
      <FormUserSelect
        field="escalateUserIds"
        label="升级接收人"
        multiple
        placeholder="如值班主管（配置升级时长后必选）"
      />
      <FormStatusRadioGroup />
    </>
  );
}

// ─── 维护窗口 Tab ─────────────────────────────────────────────────────────────
/** 维护窗口表单值：起止时间在表单里是区间（Date 或字符串），提交前由 beforeSave 拆成 startAt / endAt */
interface MaintenanceWindowFormValues extends Partial<Omit<CreateIotMaintenanceWindowInput, 'startAt' | 'endAt'>> {
  timeRange?: [string | Date, string | Date];
}

function MaintenanceWindowsTab() {
  const { hasPermission } = usePermission();
  const { page, pageSize, buildPagination, bindKeyword, handleSearch, handleReset, submittedParams } = useListSearch<{
    keyword: string;
  }>({ urlKey: 'maintenanceWindows', defaults: { keyword: '' }, listKey: iotMaintenanceWindowKeys.lists });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
  });
  const listQuery = useIotMaintenanceWindowList({
    page,
    pageSize,
    ...filterQuery,
  });
  const { options: productOptions } = useIotProductOptions();
  const { options: groupOptions } = useIotGroupOptions();

  const modal = useEditModal<
    IotMaintenanceWindow,
    MaintenanceWindowFormValues,
    Partial<CreateIotMaintenanceWindowInput>
  >({
    entityName: '维护窗口',
    save: useSaveIotMaintenanceWindow(),
    toValues: (r) => ({
      name: r.name,
      productId: r.productId,
      groupId: r.groupId,
      deviceId: r.deviceId,
      timeRange: [r.startAt, r.endAt],
      reason: r.reason ?? '',
    }),
    defaults: {},
    beforeSave: (values) => {
      const range = values.timeRange;
      return {
        name: values.name,
        productId: values.productId ?? null,
        groupId: values.groupId ?? null,
        deviceId: values.deviceId ?? null,
        startAt: formatIotDateTime(range?.[0]) ?? '',
        endAt: formatIotDateTime(range?.[1]) ?? '',
        reason: values.reason || null,
      };
    },
    labelWidth: 100,
  });

  const deleteMutation = useDeleteIotMaintenanceWindows();

  const columns: ColumnProps<IotMaintenanceWindow>[] = [
    {
      title: '窗口名称',
      dataIndex: 'name',
      width: 170,
      render: (v: string, r: IotMaintenanceWindow) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
          {renderEllipsis(v)}
          {r.active && (
            <Tag size="small" color="orange">
              生效中
            </Tag>
          )}
        </span>
      ),
    },
    {
      title: '作用范围',
      width: 220,
      render: (_: unknown, r: IotMaintenanceWindow) => {
        const parts = [
          r.productName ? `产品：${r.productName}` : null,
          r.groupName ? `分组：${r.groupName}` : null,
          r.deviceName ? `设备：${r.deviceName}` : null,
        ].filter(Boolean);
        return renderEllipsis(parts.join('；'));
      },
    },
    dateTimeColumn<IotMaintenanceWindow>('开始时间', 'startAt'),
    dateTimeColumn<IotMaintenanceWindow>('结束时间', 'endAt'),
    {
      title: '原因',
      dataIndex: 'reason',
      minWidth: 200,
      render: (v: string | null) => (v ? renderEllipsis(v) : EMPTY_PLACEHOLDER),
    },
    createOperationColumn<IotMaintenanceWindow>({
      width: 150,
      actions: (record) => [
        ...(hasPermission('iot:alarm:rule:update')
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => modal.openEdit(record),
              },
            ]
          : []),
        deleteAction({
          hidden: !hasPermission('iot:alarm:rule:delete'),
          title: `确定要删除维护窗口「${record.name}」吗？`,
          content: '删除后窗口内的告警恢复正常通知',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索窗口名称..." {...bindKeyword('keyword')} />}
        onSearch={handleSearch}
        onReset={handleReset}
        create={
          <CreateButton permission="iot:alarm:rule:create" onClick={modal.openCreate}>
            新增窗口
          </CreateButton>
        }
      />
      <ConfigurableTable<IotMaintenanceWindow>
        columns={columns}
        {...listTableProps(listQuery, {
          pagination: buildPagination,
          empty: '暂无维护窗口；窗口内命中设备的告警仍会记录，但不派发通知与升级',
        })}
      />

      <EditFormModal modal={modal} width={560}>
        <Form.Input
          field="name"
          label="窗口名称"
          placeholder="如：B 栋机房年度检修"
          rules={[{ required: true, message: '窗口名称不能为空' }]}
        />
        <Form.Select
          field="productId"
          label="产品"
          placeholder="不限"
          showClear
          style={{ width: '100%' }}
          optionList={productOptions}
          extraText="产品/分组/设备至少指定一项，命中任一即静默"
        />
        <Form.Select
          field="groupId"
          label="分组"
          placeholder="不限"
          showClear
          style={{ width: '100%' }}
          optionList={groupOptions}
        />
        <Form.InputNumber
          field="deviceId"
          label="设备 ID"
          placeholder="不限（填设备 id）"
          hideButtons
          showClear
          style={{ width: 200 }}
        />
        <Form.DatePicker
          field="timeRange"
          label="静默时段"
          type="dateTimeRange"
          style={{ width: '100%' }}
          rules={[{ required: true, message: '请选择静默时段' }]}
        />
        <Form.TextArea field="reason" label="维护原因" rows={2} maxCount={256} placeholder="选填" />
      </EditFormModal>
    </>
  );
}

// ─── 页面 ─────────────────────────────────────────────────────────────────────
const ALARM_TABS = ['records', 'rules', 'windows'] as const;

export default function IotAlarmsPage() {
  const [activeTab, setActiveTab] = useUrlTabState(ALARM_TABS, 'records');
  const [detailId, setDetailId] = useState<number>();
  useListDeepLink(
    ['alarmId'],
    ({ alarmId }) => {
      const id = parseIotDetailId(alarmId);
      if (id === undefined) Toast.error('告警详情链接无效');
      setDetailId(id);
    },
    { getNextParams: ({ alarmId }) => (parseIotDetailId(alarmId) === undefined ? undefined : { tab: 'records' }) },
  );

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        type="line"
        collapsible="auto"
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as (typeof ALARM_TABS)[number])}
      >
        <TabPane tab="告警记录" itemKey="records">
          <AlarmRecordsTab
            detailId={detailId}
            onOpenDetail={setDetailId}
            onCloseDetail={() => setDetailId(undefined)}
          />
        </TabPane>
        <TabPane tab="告警规则" itemKey="rules">
          <AlarmRulesTab />
        </TabPane>
        <TabPane tab="维护窗口" itemKey="windows">
          <MaintenanceWindowsTab />
        </TabPane>
      </Tabs>
    </div>
  );
}
