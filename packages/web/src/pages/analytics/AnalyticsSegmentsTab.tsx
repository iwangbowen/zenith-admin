/**
 * 行为中心阶段 1：用户分群 CRUD + 成员物化（异步任务）+ 成员明细查看。
 */
import { useMemo, useState } from 'react';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { usePagination } from '@/hooks/usePagination';
import {
  Button,
  Form,
  InputNumber,
  Input,
  Select,
  SideSheet,
  Space,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Plus, Trash2 } from 'lucide-react';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { SearchToolbar } from '@/components/SearchToolbar';
import AppModal from '@/components/AppModal';
import {
  analyticsKeys,
  useAnalyticsEventMeta,
  useAnalyticsSegmentMembers,
  useAnalyticsSegments,
  useCampaigns,
  useCampaignPreview,
  useCampaignDeliveries,
  useCreateCampaign,
  useDeleteCampaign,
  useExecuteCampaign,
  useDeleteAnalyticsSegment,
  useMaterializeAnalyticsSegment,
  useSaveAnalyticsSegment,
} from '@/hooks/queries/analytics';
import { useEmailTemplateList } from '@/hooks/queries/email-templates';
import { useInAppTemplateList } from '@/hooks/queries/in-app-templates';
import { useSmsTemplateList } from '@/hooks/queries/sms-templates';
import { useMemberLevels, useMemberTags } from '@/hooks/queries/member-admin';
import type {
  AnalyticsCampaignDelivery,
  AnalyticsSegmentAttributeCondition,
  AnalyticsSegmentCompareOp,
  AnalyticsSegmentCondition,
  AnalyticsSegmentEventCondition,
  AnalyticsSegmentMember,
  AnalyticsSegmentCampaign,
  AnalyticsSegmentPropertyFilter,
  AnalyticsUserSegment,
} from '@zenith/shared/analytics';
import {
  ANALYTICS_EVENT_OVERRIDE_STATUS_OPTIONS,
  ANALYTICS_CAMPAIGN_CHANNEL_OPTIONS,
  ANALYTICS_CAMPAIGN_DELIVERY_STATUS_LABELS,
  ANALYTICS_CAMPAIGN_STATUS_LABELS,
  ANALYTICS_IDENTITY_TYPE_OPTIONS,
  ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS,
  ANALYTICS_SEGMENT_MEMBER_FIELD_OPTIONS,
  ANALYTICS_SEGMENT_MEMBER_WINDOW_MAX_DAYS,
  ANALYTICS_SEGMENT_SOURCE_TYPE_LABELS,
  analyticsSegmentMemberConditionSchema,
  getMissingAnalyticsCampaignTemplateVariables,
  isAnalyticsSegmentMemberWindowField,
} from '@zenith/shared/analytics';
import { CreateButton } from '@/components/toolbar-controls';
import { KeywordInput, StatusSelect } from '@/components/search-filters';
import { dateTimeColumn, renderEllipsis, EMPTY_PLACEHOLDER, renderEnabledStatusTag } from '@/utils/table-columns';
import { useListPage } from '@/hooks/useListPage';
import { usePermission } from '@/hooks/usePermission';
import EntityRefBadge from '@/components/entity-relations/EntityRefBadge';

const PAGE_SIZE = 20;
const MAX_CONDITIONS = 10;
const campaignVariableLabels = new Map([
  ['time', '时间'],
  ['duration', '预计耗时'],
]);
const deliveryColumns: ColumnProps<AnalyticsCampaignDelivery>[] = [
  { title: '访客标识', dataIndex: 'distinctId', minWidth: 170 },
  {
    title: '状态',
    dataIndex: 'status',
    width: 110,
    render: (status: AnalyticsCampaignDelivery['status']) => ANALYTICS_CAMPAIGN_DELIVERY_STATUS_LABELS[status],
  },
  { title: '尝试次数', dataIndex: 'attempts', width: 95, align: 'right' },
  { title: '原因', dataIndex: 'reason', width: 200, render: (reason: string | null) => renderEllipsis(reason) },
];

interface SegmentFilter {
  keyword: string;
  status?: 'enabled' | 'disabled';
}
const defaultFilter: SegmentFilter = { keyword: '', status: undefined };

interface PropertyFilterDraft {
  id: string;
  key: string;
  op: AnalyticsSegmentCompareOp;
  value: string;
}

interface ConditionDraft {
  id: string;
  type: AnalyticsSegmentCondition['type'];
  eventName: string;
  days: number;
  minCount?: number;
  properties: PropertyFilterDraft[];
  field: string;
  op: AnalyticsSegmentCompareOp;
  value: string;
}

function newProperty(): PropertyFilterDraft {
  return { id: `pf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, key: '', op: 'eq', value: '' };
}

function newCondition(type: ConditionDraft['type'] = 'event'): ConditionDraft {
  return {
    id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type,
    eventName: '',
    days: 30,
    properties: [],
    field: 'identityType',
    op: 'eq',
    value: '',
  };
}

function conditionToDraft(condition: AnalyticsSegmentCondition): ConditionDraft {
  if (condition.type === 'event') {
    return {
      id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: 'event',
      eventName: condition.eventName,
      days: condition.days,
      minCount: condition.minCount,
      properties: (condition.properties ?? []).map((p) => ({
        id: `pf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        key: p.key,
        op: p.op,
        value: String(p.value ?? ''),
      })),
      field: 'identityType',
      op: 'eq',
      value: '',
    };
  }
  return {
    id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type: condition.type,
    eventName: '',
    days: 30,
    properties: [],
    field: condition.field,
    op: condition.op,
    value: String(condition.value ?? ''),
  };
}

function draftToCondition(draft: ConditionDraft): AnalyticsSegmentCondition | null {
  if (draft.type === 'event') {
    const eventName = draft.eventName.trim();
    if (!eventName) return null;
    const properties: AnalyticsSegmentPropertyFilter[] = draft.properties
      .filter((p) => p.key.trim())
      .map((p) => ({
        key: p.key.trim(),
        op: p.op,
        value:
          p.op === 'in'
            ? p.value
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean)
            : p.value,
      }));
    const condition: AnalyticsSegmentEventCondition = {
      type: 'event',
      eventName,
      days: draft.days,
      minCount: draft.minCount,
      properties: properties.length ? properties : undefined,
    };
    return condition;
  }
  const field = draft.field.trim();
  if (!field) return null;
  if (draft.type === 'member') {
    if (!draft.value.trim()) return null;
    const result = analyticsSegmentMemberConditionSchema.safeParse({
      type: 'member',
      field,
      op: draft.op,
      value: Number(draft.value),
    });
    return result.success ? result.data : null;
  }
  const condition: AnalyticsSegmentAttributeCondition = {
    type: 'attribute',
    field,
    op: draft.op,
    value:
      draft.op === 'in'
        ? draft.value
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : draft.value,
  };
  return condition;
}

const ATTRIBUTE_FIELD_OPTIONS = [
  { label: '身份类型（identityType）', value: 'identityType' },
  { label: '管理员用户 ID（userId）', value: 'userId' },
  { label: '会员 ID（memberId）', value: 'memberId' },
];

function MemberLevelValue({ value, onChange }: { value: number | undefined; onChange: (value: string) => void }) {
  const levels = useMemberLevels();
  return (
    <Select
      placeholder="选择会员等级"
      value={value}
      filter
      loading={levels.isLoading}
      optionList={levels.data?.map(({ id, name }) => ({ value: id, label: name }))}
      onChange={(next) => onChange(next == null ? '' : String(next))}
    />
  );
}

function MemberTagValue({ value, onChange }: { value: number | undefined; onChange: (value: string) => void }) {
  const tags = useMemberTags();
  return (
    <Select
      placeholder="选择会员标签"
      value={value}
      filter
      loading={tags.isLoading}
      optionList={tags.data?.map(({ id, name }) => ({ value: id, label: name }))}
      onChange={(next) => onChange(next == null ? '' : String(next))}
    />
  );
}

function MemberConditionFields({
  condition,
  update,
}: {
  condition: ConditionDraft;
  update: (patch: Partial<ConditionDraft>) => void;
}) {
  const { hasPermission } = usePermission();
  const value = condition.value === '' ? undefined : Number(condition.value);
  const inputProps = { value, onChange: (next: string) => update({ value: next }) };
  const isPoints = condition.field === 'pointsBalance';
  const isWindow = isAnalyticsSegmentMemberWindowField(condition.field);
  return (
    <div
      className="auto-grid"
      style={{
        ['--auto-grid-min' as string]: '135px',
        ['--auto-grid-cols' as string]: 3,
        ['--auto-grid-gap' as string]: '8px',
      }}
    >
      <Select
        value={condition.field}
        optionList={ANALYTICS_SEGMENT_MEMBER_FIELD_OPTIONS}
        onChange={(next) => update({ field: String(next), op: 'eq', value: '' })}
      />
      {isWindow ? (
        <InputNumber
          value={value}
          min={1}
          max={ANALYTICS_SEGMENT_MEMBER_WINDOW_MAX_DAYS}
          precision={0}
          prefix={condition.field === 'registeredWithinDays' ? '近' : '未来'}
          suffix="天内"
          placeholder="输入天数"
          onChange={(next) => inputProps.onChange(next == null ? '' : String(next))}
        />
      ) : (
        <>
          <Select
            value={condition.op}
            optionList={ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS.filter(({ value: op }) =>
              isPoints ? op !== 'in' : op === 'eq',
            )}
            onChange={(next) => update({ op: next as AnalyticsSegmentCompareOp })}
          />
          {condition.field === 'levelId' && hasPermission('member:level:list') ? (
            <MemberLevelValue {...inputProps} />
          ) : condition.field === 'tagId' && hasPermission('member:member:list') ? (
            <MemberTagValue {...inputProps} />
          ) : (
            <InputNumber
              value={value}
              min={isPoints ? 0 : 1}
              precision={0}
              max={2_147_483_647}
              placeholder={isPoints ? '输入积分余额' : '输入编号'}
              onChange={(next) => inputProps.onChange(next == null ? '' : String(next))}
            />
          )}
        </>
      )}
    </div>
  );
}

function CampaignDrawer({ segment, onClose }: { segment: AnalyticsUserSegment; onClose: () => void }) {
  const { hasPermission } = usePermission();
  const canManage = hasPermission('analytics:manage');
  const channels = ANALYTICS_CAMPAIGN_CHANNEL_OPTIONS.filter(
    ({ value }) =>
      value === 'webhook' ||
      (value === 'email' && hasPermission('system:email-template:list')) ||
      (value === 'sms' && hasPermission('system:sms-template:list')) ||
      (value === 'in_app' && hasPermission('system:in-app-template:list')),
  );
  const [name, setName] = useState('');
  const [selectedChannel, setChannel] = useState<AnalyticsSegmentCampaign['channel']>('email');
  const channel = channels.some((option) => option.value === selectedChannel) ? selectedChannel : 'webhook';
  const [templateId, setTemplateId] = useState<number | undefined>();
  const [webhookUrl, setWebhookUrl] = useState('');
  const [landingUrl, setLandingUrl] = useState('');
  const [conversionEvent, setConversionEvent] = useState<string | undefined>();
  const [attributionWindowHours, setAttributionWindowHours] = useState(168);
  const eventMetaQuery = useAnalyticsEventMeta({ page: 1, pageSize: 200 });
  const eventOptions = useMemo(
    () =>
      (eventMetaQuery.data?.list ?? []).map((meta) => ({
        value: meta.eventName,
        label: meta.displayName ? `${meta.displayName}（${meta.eventName}）` : meta.eventName,
      })),
    [eventMetaQuery.data?.list],
  );
  const campaignsQuery = useCampaigns({ page: 1, pageSize: 50, segmentId: segment.id }, true, 3000);
  const emailTemplatesQuery = useEmailTemplateList(
    { page: 1, pageSize: 100, status: 'enabled' },
    canManage && channel === 'email',
  );
  const inAppTemplatesQuery = useInAppTemplateList(
    { page: 1, pageSize: 100, status: 'enabled' },
    canManage && channel === 'in_app',
  );
  const smsTemplatesQuery = useSmsTemplateList(
    { page: 1, pageSize: 100, status: 'enabled' },
    canManage && channel === 'sms',
  );
  const createCampaign = useCreateCampaign();
  const deleteCampaign = useDeleteCampaign();
  const executeCampaign = useExecuteCampaign();
  const [previewing, setPreviewing] = useState<AnalyticsSegmentCampaign | null>(null);
  const [templateValues, setTemplateValues] = useState<Record<string, string>>({});
  const [validateTemplateValues, setValidateTemplateValues] = useState(false);
  const [readingDeliveries, setReadingDeliveries] = useState<AnalyticsSegmentCampaign | null>(null);
  const preview = useCampaignPreview(previewing?.id ?? null);
  const requiredVariables = preview.data?.templateVariables ?? [];
  const missingVariables = getMissingAnalyticsCampaignTemplateVariables(requiredVariables, templateValues);
  const deliveryPagination = usePagination({ resetKey: readingDeliveries?.id });
  const deliveries = useCampaignDeliveries(readingDeliveries?.id ?? null, {
    page: deliveryPagination.page,
    pageSize: deliveryPagination.pageSize,
  });
  const templateOptions =
    (channel === 'email'
      ? emailTemplatesQuery.data?.list
      : channel === 'sms'
        ? smsTemplatesQuery.data?.list
        : inAppTemplatesQuery.data?.list
    )?.map((tpl) => ({ label: tpl.name, value: tpl.id })) ?? [];

  const handleCreate = async () => {
    if (!name.trim()) {
      Toast.warning('请输入触达名称');
      return;
    }
    if (channel !== 'webhook' && !templateId) {
      Toast.warning('请选择模板');
      return;
    }
    if (channel === 'webhook' && !/^https?:\/\/.+/i.test(webhookUrl)) {
      Toast.warning('请输入 http/https Webhook URL');
      return;
    }
    if (landingUrl && !/^https?:\/\/.+/i.test(landingUrl)) {
      Toast.warning('落地页必须是 http/https 地址');
      return;
    }
    await createCampaign.mutateAsync({
      body: {
        segmentId: segment.id,
        name: name.trim(),
        channel,
        templateId: channel === 'webhook' ? null : templateId,
        webhookUrl: channel === 'webhook' ? webhookUrl.trim() : null,
        landingUrl: channel === 'webhook' ? null : landingUrl.trim() || null,
        conversionEvent: conversionEvent ?? null,
        attributionWindowHours,
      },
    });
    Toast.success('触达活动已创建');
    setName('');
    setTemplateId(undefined);
    setWebhookUrl('');
    setLandingUrl('');
    setConversionEvent(undefined);
    setAttributionWindowHours(168);
  };

  const columns: ColumnProps<AnalyticsSegmentCampaign>[] = [
    { title: '名称', dataIndex: 'name', minWidth: 160 },
    {
      title: '渠道',
      dataIndex: 'channel',
      width: 90,
      render: (v: AnalyticsSegmentCampaign['channel']) =>
        ANALYTICS_CAMPAIGN_CHANNEL_OPTIONS.find((o) => o.value === v)?.label ?? v,
    },
    {
      title: '投递',
      width: 300,
      render: (_: unknown, r: AnalyticsSegmentCampaign) =>
        renderEllipsis(
          `${r.sentCount}/${r.totalCount} · 待投递 ${r.queuedCount ?? 0} · 失败 ${r.failedCount} · 跳过 ${r.skippedCount ?? 0}`,
        ),
    },
    {
      title: '短链点击',
      width: 110,
      render: (_: unknown, r: AnalyticsSegmentCampaign) =>
        r.shortUrl ? (
          <Typography.Text copyable={{ content: r.shortUrl }}>{r.clickCount ?? 0}</Typography.Text>
        ) : r.landingUrl ? (
          <Typography.Text type="tertiary">待执行</Typography.Text>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    {
      title: '目标转化',
      width: 150,
      render: (_: unknown, r: AnalyticsSegmentCampaign) =>
        r.conversionEvent ? (
          <Space spacing={4}>
            <span>{`${r.convertedCount ?? 0}/${r.sentCount}`}</span>
            <Typography.Text type="tertiary" size="small">{`${r.conversionRate ?? 0}%`}</Typography.Text>
          </Space>
        ) : (
          <Typography.Text type="tertiary">未配置</Typography.Text>
        ),
    },
    dateTimeColumn('最近执行', 'lastRunAt'),
    // 固定列必须连续贴在两端：状态若夹在中间，会被抽到右侧固定层，原位留下空洞，表头表体错位
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      fixed: 'right',
      render: (v: AnalyticsSegmentCampaign['status']) => (
        <Tag
          color={v === 'completed' ? 'green' : v === 'failed' ? 'red' : v === 'running' ? 'orange' : 'grey'}
          size="small"
        >
          {ANALYTICS_CAMPAIGN_STATUS_LABELS[v]}
        </Tag>
      ),
    },
    createOperationColumn<AnalyticsSegmentCampaign>({
      width: 120,
      desktopInlineKeys: ['execute'],
      actions: (record) =>
        canManage
          ? [
              {
                key: 'execute',
                label: record.status === 'draft' ? '预览并执行' : '重试失败项',
                disabledReason: record.status === 'running' ? '执行中' : undefined,
                onClick: () => {
                  setTemplateValues({});
                  setValidateTemplateValues(false);
                  setPreviewing(record);
                },
              },
              {
                key: 'deliveries',
                label: '投递明细',
                hidden: record.status === 'draft',
                onClick: () => setReadingDeliveries(record),
              },
              deleteAction({
                disabledReason: record.status === 'running' ? '执行中不可删' : undefined,
                title: `确定删除触达「${record.name}」吗？`,
                run: () => deleteCampaign.mutateAsync({ params: { id: record.id } }),
              }),
            ]
          : [],
    }),
  ];

  return (
    <SideSheet title={`分群触达 · ${segment.name}`} visible onCancel={onClose} width={900}>
      <div style={{ display: 'grid', gap: 12 }}>
        {canManage && (
          <SearchToolbar>
            <Input placeholder="触达名称" value={name} onChange={setName} style={{ width: 180 }} />
            <Select
              value={channel}
              optionList={channels}
              onChange={(v) => {
                setChannel(v as AnalyticsSegmentCampaign['channel']);
                setTemplateId(undefined);
              }}
              style={{ width: 130 }}
            />
            {channel === 'webhook' ? (
              <Input
                placeholder="https://example.com/webhook"
                value={webhookUrl}
                onChange={setWebhookUrl}
                style={{ width: 300 }}
              />
            ) : (
              <>
                <Select
                  placeholder="选择模板"
                  value={templateId}
                  optionList={templateOptions}
                  onChange={(v) => setTemplateId(v as number)}
                  loading={
                    channel === 'email'
                      ? emailTemplatesQuery.isFetching
                      : channel === 'sms'
                        ? smsTemplatesQuery.isFetching
                        : inAppTemplatesQuery.isFetching
                  }
                  style={{ width: 200 }}
                />
                <Tooltip content="选填。执行时自动生成短链（可在运营中心统一治理），模板内用 {{shortUrl}} 引用，点击数据回流到本活动">
                  <Input
                    placeholder="落地页 URL（选填，自动转短链）"
                    value={landingUrl}
                    onChange={setLandingUrl}
                    style={{ width: 250 }}
                  />
                </Tooltip>
              </>
            )}
            <Select
              placeholder="目标转化事件（选填）"
              value={conversionEvent}
              optionList={eventOptions}
              onChange={(v) => setConversionEvent(v as string | undefined)}
              loading={eventMetaQuery.isFetching}
              filter
              showClear
              style={{ width: 220 }}
            />
            <InputNumber
              value={attributionWindowHours}
              min={1}
              max={720}
              onChange={(v) => setAttributionWindowHours(Number(v) || 168)}
              suffix="小时归因"
              style={{ width: 130 }}
            />
            <CreateButton onClick={() => void handleCreate()} loading={createCampaign.isPending} />
          </SearchToolbar>
        )}
        <ConfigurableTable
          columns={columns}

          empty="暂无触达活动"
          {...listTableProps(campaignsQuery)}
        />
      </div>
      <AppModal
        title={previewing?.status === 'draft' ? '确认分群触达' : '重试未成功投递'}
        visible={previewing !== null}
        onCancel={() => setPreviewing(null)}
        confirmLoading={executeCampaign.isPending}
        okButtonProps={{ disabled: preview.isFetching || !preview.data?.eligible || preview.isError }}
        onOk={async () => {
          if (!previewing || !preview.data) return;
          setValidateTemplateValues(true);
          if (missingVariables.length) return;
          const { ruleVersion, snapshotVersion } = preview.data;
          const templateVariables = Object.fromEntries(
            requiredVariables.map((name) => [name, templateValues[name].trim()]),
          );
          await executeCampaign.mutateAsync({
            params: { id: previewing.id },
            body: { ruleVersion, snapshotVersion, ...(requiredVariables.length > 0 && { templateVariables }) },
          });
          setPreviewing(null);
          Toast.success('触达任务已提交');
        }}
      >
        {preview.isError ? (
          <Typography.Text type="danger">{preview.error.message}</Typography.Text>
        ) : (
          preview.data && (
            <Space vertical align="start" spacing={12} style={{ width: '100%' }}>
              <Typography.Text>
                共 {preview.data.total} 人，{preview.data.eligible} 人待投递，{preview.data.skipped}{' '}
                人因渠道不可用或地址重复跳过。
                {preview.data.snapshotAt && ` 快照时间 ${preview.data.snapshotAt}。`}
              </Typography.Text>
              {requiredVariables.length > 0 && (
                <Form labelPosition="left" labelWidth={90} style={{ width: '100%' }}>
                  {requiredVariables.map((name, index) => {
                    const id = `campaign-template-variable-${previewing?.id}-${index}`;
                    const label = campaignVariableLabels.get(name) ?? name;
                    const invalid = validateTemplateValues && missingVariables.includes(name);
                    return (
                      <Form.Slot
                        key={name}
                        label={{ text: label, name: id, required: true }}
                        error={
                          invalid
                            ? {
                                error: (
                                  <span id={`${id}-error`} role="alert">
                                    请填写{label}
                                  </span>
                                ),
                              }
                            : undefined
                        }
                      >
                        <Input
                          id={id}
                          aria-required
                          aria-describedby={invalid ? `${id}-error` : undefined}
                          placeholder={`请输入${label}`}
                          value={Object.hasOwn(templateValues, name) ? templateValues[name] : ''}
                          validateStatus={invalid ? 'error' : 'default'}
                          onChange={(value) => setTemplateValues((values) => ({ ...values, [name]: value }))}
                        />
                      </Form.Slot>
                    );
                  })}
                </Form>
              )}
            </Space>
          )
        )}
      </AppModal>
      {readingDeliveries && (
        <SideSheet
          title={`投递明细 · ${readingDeliveries.name}`}
          visible
          width={680}
          onCancel={() => setReadingDeliveries(null)}
        >
          <ConfigurableTable
            columns={deliveryColumns}
            {...listTableProps(deliveries, {
              rowKey: 'id',
              pagination: deliveryPagination.buildPagination,
              empty: '暂无投递记录',
            })}
          />
        </SideSheet>
      )}
    </SideSheet>
  );
}

export default function AnalyticsSegmentsTab() {
  const { hasPermission } = usePermission();
  const canManage = hasPermission('analytics:manage');
  const { bind, bindKeyword, handleSearch, handleReset, tableProps } = useListPage({
    urlKey: 'analyticsSegments',
    defaults: defaultFilter,
    listKey: analyticsKeys.data.segmentsLists,
    pageSize: PAGE_SIZE,
    useList: useAnalyticsSegments,
    toQuery: (s) => ({ keyword: s.keyword, status: s.status }),
    table: { empty: '暂无分群' },
  });

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<AnalyticsUserSegment | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<'enabled' | 'disabled'>('enabled');
  const [operator, setOperator] = useState<'AND' | 'OR'>('AND');
  const [conditions, setConditions] = useState<ConditionDraft[]>([newCondition()]);

  const [membersSegment, setMembersSegment] = useState<AnalyticsUserSegment | null>(null);
  const [campaignSegment, setCampaignSegment] = useState<AnalyticsUserSegment | null>(null);
  const membersPagination = usePagination({ pageSize: PAGE_SIZE, urlKey: 'analyticsSegmentsMembers' });

  const saveMutation = useSaveAnalyticsSegment();
  const deleteMutation = useDeleteAnalyticsSegment();
  const materializeMutation = useMaterializeAnalyticsSegment();

  const membersQuery = useAnalyticsSegmentMembers(
    membersSegment?.id,
    { page: membersPagination.page, pageSize: membersPagination.pageSize },
    membersSegment != null,
  );
  const members = membersQuery.data?.list ?? [];
  const membersTotal = membersQuery.data?.total ?? 0;

  const openCreate = () => {
    setEditing(null);
    setName('');
    setDescription('');
    setStatus('enabled');
    setOperator('AND');
    setConditions([newCondition()]);
    setModalVisible(true);
  };

  const openEdit = (record: AnalyticsUserSegment) => {
    setEditing(record);
    setName(record.name);
    setDescription(record.description ?? '');
    setStatus(record.status);
    setOperator(record.rules.operator);
    setConditions(record.rules.conditions.length ? record.rules.conditions.map(conditionToDraft) : [newCondition()]);
    setModalVisible(true);
  };

  const updateCondition = (id: string, patch: Partial<ConditionDraft>) => {
    setConditions((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };
  const addCondition = () => {
    setConditions((prev) => (prev.length >= MAX_CONDITIONS ? prev : [...prev, newCondition()]));
  };
  const removeCondition = (id: string) => {
    setConditions((prev) => (prev.length <= 1 ? prev : prev.filter((c) => c.id !== id)));
  };
  const addProperty = (conditionId: string) => {
    setConditions((prev) =>
      prev.map((c) =>
        c.id === conditionId
          ? { ...c, properties: c.properties.length >= 5 ? c.properties : [...c.properties, newProperty()] }
          : c,
      ),
    );
  };
  const updateProperty = (conditionId: string, propertyId: string, patch: Partial<PropertyFilterDraft>) => {
    setConditions((prev) =>
      prev.map((c) =>
        c.id === conditionId
          ? { ...c, properties: c.properties.map((p) => (p.id === propertyId ? { ...p, ...patch } : p)) }
          : c,
      ),
    );
  };
  const removeProperty = (conditionId: string, propertyId: string) => {
    setConditions((prev) =>
      prev.map((c) =>
        c.id === conditionId ? { ...c, properties: c.properties.filter((p) => p.id !== propertyId) } : c,
      ),
    );
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      Toast.warning('请输入分群名称');
      return;
    }
    const compiledConditions = conditions
      .map(draftToCondition)
      .filter((c): c is AnalyticsSegmentCondition => c !== null);
    if (compiledConditions.length !== conditions.length) {
      Toast.warning('请填写完整的分群条件');
      return;
    }
    const values = {
      name: trimmedName,
      description: description.trim() || null,
      status,
      rules: { operator, conditions: compiledConditions },
    };
    await saveMutation.mutateAsync({ id: editing?.id, values });
    Toast.success(editing ? '更新成功' : '创建成功');
    setModalVisible(false);
  };

  const handleMaterialize = async (record: AnalyticsUserSegment) => {
    await materializeMutation.mutateAsync({ params: { id: record.id } });
    Toast.success('重算任务已提交，可在顶部任务中心查看进度');
  };

  const columns: ColumnProps<AnalyticsUserSegment>[] = useMemo(
    () => [
      { title: '名称', dataIndex: 'name', width: 180 },
      {
        title: '来源',
        dataIndex: 'sourceType',
        width: 110,
        render: (v: AnalyticsUserSegment['sourceType']) => (
          <Tag color={v === 'rule' ? 'blue' : 'violet'} size="small">
            {ANALYTICS_SEGMENT_SOURCE_TYPE_LABELS[v]}
          </Tag>
        ),
      },
      {
        title: '描述',
        dataIndex: 'description',
        minWidth: 320,
        render: (v: string | null) => (v ? renderEllipsis(v) : EMPTY_PLACEHOLDER),
      },
      {
        title: '规则',
        dataIndex: 'rules',
        width: 100,
        render: (_: unknown, record: AnalyticsUserSegment) => (
          <Tag color="blue" size="small">
            {record.rules.operator} · {record.rules.conditions.length} 条
          </Tag>
        ),
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: renderEnabledStatusTag,
      },
      { title: '成员数（快照）', dataIndex: 'estimatedSize', width: 150, align: 'right' },
      dateTimeColumn('快照时间', 'snapshotAt', { empty: '未物化' }),
      dateTimeColumn('更新时间', 'updatedAt'),
      createOperationColumn<AnalyticsUserSegment>({
        width: 240,
        desktopInlineKeys: ['members', 'campaign', 'edit'],
        actions: (record) => [
          {
            key: 'members',
            label: '成员',
            onClick: () => {
              setMembersSegment(record);
              membersPagination.setPage(1);
            },
          },
          { key: 'campaign', label: '触达', onClick: () => setCampaignSegment(record) },
          {
            key: 'materialize',
            label: '重算',
            hidden: !canManage || !!record.frozenAt,
            loading: materializeMutation.isPending,
            onClick: () => handleMaterialize(record),
          },
          { key: 'edit', label: '编辑', hidden: !canManage || !!record.frozenAt, onClick: () => openEdit(record) },
          // oxlint-disable-next-line eslint-js/no-restricted-syntax -- 嵌套组件 / 复合操作列，保留 createOperationColumn
          deleteAction({
            hidden: !canManage,
            title: `确定删除分群「${record.name}」吗？`,
            run: () => deleteMutation.mutateAsync({ params: { id: record.id } }),
          }),
        ],
      }),
      // oxlint-disable-next-line react/exhaustive-deps
    ],
    [canManage, materializeMutation.isPending],
  );

  const memberColumns: ColumnProps<AnalyticsSegmentMember>[] = [
    { title: 'distinctId', dataIndex: 'distinctId' },
    { title: '身份类型', dataIndex: 'identityType', width: 100 },
    { title: '管理员 ID', dataIndex: 'userId', width: 100, render: (v: number | null) => v ?? EMPTY_PLACEHOLDER },
    {
      title: '会员 ID',
      dataIndex: 'memberId',
      width: 100,
      render: (v: number | null) =>
        v === null ? (
          EMPTY_PLACEHOLDER
        ) : (
          <EntityRefBadge
            entityRef={{ type: 'member.member', key: String(v) }}
            capabilities={{ view: true, open: hasPermission('member:member:list') }}
          >
            {v}
          </EntityRefBadge>
        ),
    },
    dateTimeColumn('快照时间', 'snapshotAt'),
  ];

  return (
    <div>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="分群名称" {...bindKeyword('keyword')} width={200} />}
        filters={<StatusSelect items={ANALYTICS_EVENT_OVERRIDE_STATUS_OPTIONS} {...bind('status')} />}
        onSearch={handleSearch}
        onReset={handleReset}
        create={<CreateButton permission="analytics:manage" onClick={openCreate} />}
      />
      <ConfigurableTable columns={columns} {...tableProps} />

      <AppModal
        title={editing ? '编辑用户分群' : '新增用户分群'}
        visible={modalVisible}
        onCancel={() => setModalVisible(false)}
        onOk={() => void handleSubmit()}
        okButtonProps={{ loading: saveMutation.isPending }}
        width={860}
        closeOnEsc
      >
        <div style={{ display: 'grid', gap: 12 }}>
          <Form labelPosition="left" labelWidth={96}>
            <div
              className="auto-grid"
              style={{
                ['--auto-grid-min' as string]: '260px',
                ['--auto-grid-cols' as string]: 2,
                ['--auto-grid-gap' as string]: '12px',
                ['--auto-grid-row-gap' as string]: '0px',
              }}
            >
              <Form.Slot label="名称">
                <Input aria-label="名称" value={name} onChange={setName} placeholder="如「近 7 天活跃用户」" />
              </Form.Slot>
              <Form.Slot label="状态">
                <Select
                  aria-label="状态"
                  value={status}
                  optionList={ANALYTICS_EVENT_OVERRIDE_STATUS_OPTIONS}
                  onChange={(v) => setStatus(v as 'enabled' | 'disabled')}
                  style={{ width: '100%' }}
                />
              </Form.Slot>
            </div>
            <Form.Slot label="描述">
              <Input
                aria-label="描述"
                value={description}
                onChange={setDescription}
                placeholder="分群用途说明（可选）"
              />
            </Form.Slot>
            <Form.Slot label="条件间关系">
              <Select
                aria-label="条件间关系"
                value={operator}
                optionList={[
                  { label: '全部满足（AND）', value: 'AND' },
                  { label: '任一满足（OR）', value: 'OR' },
                ]}
                onChange={(v) => setOperator(v as 'AND' | 'OR')}
                style={{ width: 180, maxWidth: '100%' }}
              />
            </Form.Slot>
          </Form>
          <div style={{ display: 'grid', gap: 10 }}>
            {conditions.map((condition, index) => (
              <div
                key={condition.id}
                style={{
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  padding: 12,
                  display: 'grid',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Tag color="blue">#{index + 1}</Tag>
                  <Select
                    value={condition.type}
                    optionList={[
                      { label: '事件条件', value: 'event' },
                      { label: '画像属性', value: 'attribute' },
                      { label: '会员业务属性', value: 'member' },
                    ]}
                    onChange={(v) =>
                      updateCondition(condition.id, {
                        type: v as ConditionDraft['type'],
                        field: v === 'member' ? 'levelId' : 'identityType',
                        op: 'eq',
                        value: '',
                      })
                    }
                    style={{ width: 140 }}
                  />
                  <div style={{ flex: 1 }} />
                  <Button
                    icon={<Trash2 size={14} />}
                    type="danger"
                    theme="borderless"
                    disabled={conditions.length <= 1}
                    onClick={() => removeCondition(condition.id)}
                  />
                </div>
                {condition.type === 'event' ? (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 150px 150px', gap: 8 }}>
                      <Input
                        placeholder="事件名，如 order_submit"
                        value={condition.eventName}
                        onChange={(v) => updateCondition(condition.id, { eventName: v })}
                      />
                      <InputNumber
                        prefix="近"
                        suffix="天内"
                        placeholder="30"
                        value={condition.days}
                        min={1}
                        max={365}
                        onChange={(v) => updateCondition(condition.id, { days: Number(v) || 30 })}
                      />
                      <InputNumber
                        prefix="≥"
                        suffix="次"
                        placeholder="1"
                        value={condition.minCount}
                        min={1}
                        max={100000}
                        onChange={(v) => updateCondition(condition.id, { minCount: v == null ? undefined : Number(v) })}
                      />
                    </div>
                    <div style={{ display: 'grid', gap: 6 }}>
                      {condition.properties.map((prop) => (
                        <div
                          key={prop.id}
                          style={{ display: 'grid', gridTemplateColumns: '1fr 110px 1fr 32px', gap: 8 }}
                        >
                          <Input
                            placeholder="属性 key"
                            value={prop.key}
                            onChange={(v) => updateProperty(condition.id, prop.id, { key: v })}
                          />
                          <Select
                            value={prop.op}
                            optionList={ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS}
                            onChange={(v) =>
                              updateProperty(condition.id, prop.id, { op: v as AnalyticsSegmentCompareOp })
                            }
                          />
                          <Input
                            placeholder="属性值（in 用逗号分隔）"
                            value={prop.value}
                            onChange={(v) => updateProperty(condition.id, prop.id, { value: v })}
                          />
                          <Button
                            icon={<Trash2 size={12} />}
                            theme="borderless"
                            type="danger"
                            onClick={() => removeProperty(condition.id, prop.id)}
                          />
                        </div>
                      ))}
                      <Button
                        size="small"
                        icon={<Plus size={12} />}
                        disabled={condition.properties.length >= 5}
                        onClick={() => addProperty(condition.id)}
                      >
                        添加属性过滤
                      </Button>
                    </div>
                  </>
                ) : condition.type === 'member' ? (
                  <MemberConditionFields
                    condition={condition}
                    update={(patch) => updateCondition(condition.id, patch)}
                  />
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px 1fr', gap: 8 }}>
                    <Select
                      placeholder="属性字段"
                      value={
                        ATTRIBUTE_FIELD_OPTIONS.some((o) => o.value === condition.field) ? condition.field : 'custom'
                      }
                      optionList={[...ATTRIBUTE_FIELD_OPTIONS, { label: '自定义 property.<key>', value: 'custom' }]}
                      onChange={(v) =>
                        updateCondition(condition.id, { field: v === 'custom' ? 'property.' : (v as string) })
                      }
                    />
                    {!ATTRIBUTE_FIELD_OPTIONS.some((o) => o.value === condition.field) && (
                      <Input
                        placeholder="property.key"
                        value={condition.field}
                        onChange={(v) => updateCondition(condition.id, { field: v })}
                      />
                    )}
                    <Select
                      value={condition.op}
                      optionList={ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS}
                      onChange={(v) => updateCondition(condition.id, { op: v as AnalyticsSegmentCompareOp })}
                    />
                    <Input
                      placeholder="值（in 用逗号分隔）"
                      value={condition.value}
                      onChange={(v) => updateCondition(condition.id, { value: v })}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
          <Button icon={<Plus size={14} />} disabled={conditions.length >= MAX_CONDITIONS} onClick={addCondition}>
            添加条件
          </Button>
          <Typography.Text type="tertiary" size="small">
            可组合事件条件、画像属性和会员业务属性。身份类型包括
            {ANALYTICS_IDENTITY_TYPE_OPTIONS.map((o) => o.label).join('、')}。
          </Typography.Text>
        </div>
      </AppModal>

      <SideSheet
        title={membersSegment ? `分群成员 · ${membersSegment.name}` : '分群成员'}
        visible={membersSegment != null}
        onCancel={() => setMembersSegment(null)}
        width={640}
      >
        <ConfigurableTable
          bordered
          rowKey="id"
          loading={membersQuery.isFetching}
          columns={memberColumns}
          dataSource={members}
          pagination={membersPagination.buildPagination(membersTotal)}
          empty="尚未物化或暂无成员，请先点击「重算」"
        />
      </SideSheet>
      {campaignSegment && <CampaignDrawer segment={campaignSegment} onClose={() => setCampaignSegment(null)} />}
    </div>
  );
}
