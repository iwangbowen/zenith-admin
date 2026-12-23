import { appWebhookSortFields } from '@zenith/shared/open-platform';
import { FormJsonEditor } from '@/components/JsonEditor';
import { useState } from 'react';
import { SearchToolbar } from '@/components/SearchToolbar';
import { ListSearchToolbar, listTableProps, useRowSelection, useCrudOperationColumn } from '@/components/list-page';
import { Button, Tag, Modal, Form, Toast, Typography, Banner, SideSheet, Descriptions } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { USER_STATUSES, enumValueOf } from '@zenith/shared/core';
import {
  OPEN_WEBHOOK_DELIVERY_STATUS_LABELS,
  OPEN_WEBHOOK_EVENT_LABELS,
  OPEN_WEBHOOK_SIGN_MODE_OPTIONS,
  PAYMENT_WEBHOOK_EVENTS,
  OPEN_WEBHOOK_DELIVERY_STATUS_OPTIONS,
} from '@zenith/shared/open-platform';
import { DRIVE_OPEN_EVENTS } from '@zenith/shared/drive';
import type {
  AppWebhookSubscription,
  AppWebhookDelivery,
  OpenWebhookEvent,
  OpenWebhookSignMode,
} from '@zenith/shared/open-platform';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { usePermission } from '@/hooks/usePermission';
import {
  useBatchRetryWebhookDeliveries,
  useDeleteWebhook,
  useOpenAppOptions,
  useRegenerateWebhookSecret,
  useRetryWebhookDelivery,
  useSaveWebhook,
  useTestWebhook,
  useWebhookDeliveries,
  useWebhookEvents,
  useWebhookList,
  webhookKeys,
  type SaveWebhookValues,
  type WebhookApiScope,
} from '@/hooks/queries/open-platform';
import { useDictItems } from '@/hooks/useDictItems';
import { useListSearch } from '@/hooks/useListSearch';
import { CreateButton, ResetButton } from '@/components/toolbar-controls';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { confirmDanger } from '@/utils/confirm';
import { useEditModal } from '@/hooks/useEditModal';
import { abortSubmit } from '@/lib/abort-submit';
import { compactParams } from '@/lib/query';
import {
  useServerTableSort,
  dateTimeColumn,
  EMPTY_PLACEHOLDER,
  overflowTagColumn,
  renderEllipsis,
  enabledStatusColumn,
} from '@/utils/table-columns';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';

const { Text, Paragraph } = Typography;

/** 敏感事件（支付/退款 + 网盘）必须显式订阅且 HMAC 签名，与服务端投递匹配口径一致 */
const SENSITIVE_EVENTS = new Set<string>([...PAYMENT_WEBHOOK_EVENTS, ...DRIVE_OPEN_EVENTS]);

const DELIVERY_STATUS_COLOR: Record<string, 'blue' | 'green' | 'red' | 'orange'> = {
  pending: 'blue',
  success: 'green',
  failed: 'red',
  retrying: 'orange',
};

type FormValues = {
  clientId: string;
  name: string;
  url: string;
  events: OpenWebhookEvent[];
  signMode: OpenWebhookSignMode;
  headersText?: string;
  status: 'enabled' | 'disabled';
};

interface DeliverySearchParams {
  status?: AppWebhookDelivery['status'];
  eventType?: string;
}

const defaultDeliverySearch: DeliverySearchParams = { status: undefined, eventType: undefined };

export interface WebhooksPageProps {
  scope?: WebhookApiScope;
}

export default function WebhooksPage({ scope = 'open' }: Readonly<WebhooksPageProps>) {
  const paymentScope = scope === 'payment';
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();
  const canManage = hasPermission(paymentScope ? 'payment:webhook:manage' : 'open:webhook:manage');

  interface SearchParams {
    keyword: string;
    clientId?: string;
    status?: string;
  }
  const defaultSearchParams: SearchParams = { keyword: '', clientId: undefined, status: undefined };
  const { sort, sortColumn, changeSort } = useServerTableSort(appWebhookSortFields, { urlKey: 'webhooks' });
  const { page, pageSize, buildPagination, resetPage, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<SearchParams>({
      urlKey: 'webhooks',
      defaults: defaultSearchParams,
      listKey: webhookKeys(scope).lists,
    });

  const appOptionsQuery = useOpenAppOptions();
  const eventOptionsQuery = useWebhookEvents(scope);
  const appOptions = appOptionsQuery.data ?? [];
  const eventOptions = eventOptionsQuery.data ?? [];

  const [secretModal, setSecretModal] = useState(false);
  const [oneTimeSecret, setOneTimeSecret] = useState('');
  const [formEvents, setFormEvents] = useState<string[]>([]);

  // 投递日志抽屉：状态 / 事件类型选中即查询；换订阅（resetKey）回到第 1 页并清空条件
  const [drawerSub, setDrawerSub] = useState<AppWebhookSubscription | null>(null);
  const {
    selectedRowKeys: selectedDeliveryIds,
    clear: clearDeliverySelection,
    rowSelection: deliveryRowSelection,
  } = useRowSelection<number, AppWebhookDelivery>({
    extra: { getCheckboxProps: (record: AppWebhookDelivery) => ({ disabled: record.status !== 'failed' }) },
  });
  const deliveries = useListSearch<DeliverySearchParams>({
    urlKey: 'deliveries',
    defaults: defaultDeliverySearch,
    listKey: webhookKeys(scope).deliveriesLists,
    pageSize: 10,
    resetKey: drawerSub?.id,
    onSearch: clearDeliverySelection,
    onReset: clearDeliverySelection,
  });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    clientId: submittedParams.clientId,
    status: enumValueOf(USER_STATUSES, submittedParams.status),
  });
  const listQuery = useWebhookList(
    {
      page,
      pageSize,
      ...filterQuery,
      ...sort,
    },
    scope,
  );
  const deliveryQuery = useWebhookDeliveries(
    {
      subscriptionId: drawerSub?.id,
      page: deliveries.page,
      pageSize: deliveries.pageSize,
      ...compactParams({ status: deliveries.submittedParams.status, eventType: deliveries.submittedParams.eventType }),
    },
    !!drawerSub,
    scope,
  );
  const saveMutation = useSaveWebhook(scope);
  const deleteMutation = useDeleteWebhook(scope);
  const regenerateMutation = useRegenerateWebhookSecret(scope);
  const testMutation = useTestWebhook(scope);
  const retryMutation = useRetryWebhookDelivery(scope);
  const batchRetryMutation = useBatchRetryWebhookDeliveries(scope);
  const modal = useEditModal<AppWebhookSubscription, FormValues, SaveWebhookValues>({
    save: saveMutation,
    defaults: { events: [], signMode: 'hmacSha256', status: 'enabled' },
    // 记录里的 null 所属应用（系统内部订阅）在表单中视为未选；事件按事件目录收窄
    toValues: (record) => ({
      clientId: record.clientId ?? '',
      name: record.name,
      url: record.url,
      // 目录外事件（如内部订阅的历史事件）原样保留，避免编辑保存时被静默退订
      events: record.events as OpenWebhookEvent[],
      signMode: record.signMode,
      headersText: record.headers ? JSON.stringify(record.headers, null, 2) : '',
      status: record.status,
    }),
    beforeSave: (values, { isEdit, editing }) => {
      // 编辑时显式发送空对象表示清空自定义头（undefined 会被服务端当作不变更而保留旧头）
      let headers: Record<string, string> | undefined = isEdit ? {} : undefined;
      if (values.headersText && values.headersText.trim()) {
        try {
          const parsed = JSON.parse(values.headersText) as unknown;
          if (
            !parsed ||
            Array.isArray(parsed) ||
            typeof parsed !== 'object' ||
            Object.values(parsed).some((value) => typeof value !== 'string')
          ) {
            throw new Error('invalid headers');
          }
          headers = parsed as Record<string, string>;
        } catch {
          Toast.error('自定义请求头必须是值均为字符串的 JSON 对象');
          abortSubmit();
        }
      }
      const reservedHeader = Object.keys(headers ?? {}).find((key) => {
        const normalized = key.trim().toLowerCase();
        return normalized === 'content-type' || normalized.startsWith('x-zenith-');
      });
      if (reservedHeader) {
        Toast.error(`自定义请求头不能覆盖保留头：${reservedHeader}`);
        abortSubmit();
      }
      if (paymentScope && values.events.length === 0) {
        Toast.error('请至少选择一个支付或退款事件');
        abortSubmit();
      }
      const hasSensitiveEvent = values.events.some((event) => SENSITIVE_EVENTS.has(event));
      if (hasSensitiveEvent && values.signMode !== 'hmacSha256') {
        Toast.error('支付、退款与网盘事件必须使用 HMAC-SHA256 签名');
        abortSubmit();
      }
      if (isEdit && values.signMode === 'hmacSha256' && !editing?.hasSecret) {
        Toast.error('请先关闭弹窗并使用“重置密钥”生成 HMAC 密钥');
        abortSubmit();
      }
      const payload = {
        clientId: values.clientId,
        name: values.name,
        url: values.url,
        events: values.events,
        signMode: values.signMode,
        headers,
        status: values.status,
      };
      if (!isEdit) return payload;
      const { clientId: _clientId, ...rest } = payload;
      return rest;
    },
    onSaved: (created, { isEdit }) => {
      if (isEdit) return;
      const secret = 'secret' in created && typeof created.secret === 'string' ? created.secret : '';
      if (secret) {
        setOneTimeSecret(secret);
        setSecretModal(true);
      }
    },
    labelWidth: 100,
  });

  function openCreate() {
    setFormEvents([]);
    modal.openCreate();
  }

  function openEdit(record: AppWebhookSubscription) {
    setFormEvents(record.events);
    modal.openEdit(record);
  }

  async function handleRegenerate(id: number) {
    const res = await regenerateMutation.mutateAsync({ params: { id } });
    if (res.secret) {
      setOneTimeSecret(res.secret);
      setSecretModal(true);
    }
  }
  async function handleTest(id: number) {
    await testMutation.mutateAsync({ params: { id } });
    Toast.success('已发送测试投递，请在投递日志中查看结果');
  }

  // ─── 投递日志 ──────────────────────────────────────────────────────────────
  function openDeliveries(sub: AppWebhookSubscription) {
    setDrawerSub(sub);
    deliveries.handleReset();
  }
  async function retryDelivery(id: number) {
    await retryMutation.mutateAsync({ params: { id } });
    Toast.success('已触发重试');
  }
  async function batchRetryDeliveries() {
    const result = await batchRetryMutation.mutateAsync({ body: { ids: selectedDeliveryIds } });
    clearDeliverySelection();
    Toast.success(`已将 ${result.scheduled} 条投递加入重试队列`);
  }

  const operationColumn = useCrudOperationColumn<AppWebhookSubscription>({
    edit: openEdit,
    remove: (record) => deleteMutation.mutateAsync({ params: { id: record.id } }),
    allow: { edit: canManage, remove: canManage },
    title: '确定删除此 Webhook 订阅？',
    content: '关联投递日志将一并删除',
    extra: (record) => [{ key: 'deliveries', label: '投递日志', onClick: () => openDeliveries(record) }],
    extraBetween: (record) => [
      { key: 'test', label: '测试', hidden: !canManage, onClick: () => void handleTest(record.id) },
      {
        key: 'regenerate',
        label: '重置密钥',
        hidden: !canManage,
        onClick: () => {
          confirmDanger({ title: '重置签名密钥？旧密钥将立即失效', onOk: () => handleRegenerate(record.id) });
        },
      },
    ],
    width: 210,
    desktopInlineKeys: ['deliveries', 'edit'],
  });

  const columns: ColumnProps<AppWebhookSubscription>[] = [
    { title: 'ID', dataIndex: 'id', width: 60 },
    { title: '名称', dataIndex: 'name', width: 200, ...sortColumn('name'), render: renderEllipsis },
    {
      title: '所属应用',
      dataIndex: 'clientId',
      width: 200,
      render: (v: string | null) => (
        <Text size="small" ellipsis={{ showTooltip: true }} style={{ maxWidth: 190 }}>
          {v ? (appOptions.find((a) => a.clientId === v)?.name ?? v) : '系统内部'}
        </Text>
      ),
    },
    {
      title: '回调地址',
      dataIndex: 'url',
      minWidth: 240,
      render: (v: string) => (
        <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: 230 }}>
          {v}
        </Text>
      ),
    },
    overflowTagColumn<AppWebhookSubscription>({
      title: '订阅事件',
      dataIndex: 'events',
      width: 200,
      contentWidth: 168,
      maxTagCount: 2,
      getItems: (v) =>
        ((v as string[] | undefined) ?? []).map((e) => ({
          key: e,
          label: OPEN_WEBHOOK_EVENT_LABELS[e] ?? e,
        })),
      tagColor: 'blue',
      tagSize: 'small',
      popoverWidth: 200,
      empty: (
        <Tag size="small" color="grey">
          {paymentScope ? '未配置' : '全部非支付事件'}
        </Tag>
      ),
    }),
    {
      title: '签名',
      dataIndex: 'signMode',
      width: 90,
      render: (v: string) =>
        v === 'hmacSha256' ? (
          <Tag size="small" color="orange">
            HMAC
          </Tag>
        ) : (
          <Text type="tertiary">无</Text>
        ),
    },
    { ...dateTimeColumn('最近投递', 'lastDeliveryAt'), ...sortColumn('lastDeliveryAt') },
    enabledStatusColumn(),
    operationColumn,
  ];

  const deliveryColumns: ColumnProps<AppWebhookDelivery>[] = [
    {
      title: '事件',
      dataIndex: 'eventType',
      minWidth: 150,
      ellipsis: true,
      render: (v: string) => OPEN_WEBHOOK_EVENT_LABELS[v] ?? v,
    },
    dateTimeColumn('时间', 'createdAt'),
    { title: '尝试', dataIndex: 'attempt', width: 60 },
    { title: '响应码', dataIndex: 'responseStatus', width: 80, render: (v: number | null) => v ?? EMPTY_PLACEHOLDER },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 80,
      align: 'right',
      render: (v: number | null) => (v != null ? `${v}ms` : EMPTY_PLACEHOLDER),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      fixed: 'right' as const,
      render: (v: string) => (
        <Tag size="small" color={DELIVERY_STATUS_COLOR[v] ?? 'grey'}>
          {OPEN_WEBHOOK_DELIVERY_STATUS_LABELS[v as keyof typeof OPEN_WEBHOOK_DELIVERY_STATUS_LABELS] ?? v}
        </Tag>
      ),
    },
    createOperationColumn<AppWebhookDelivery>({
      width: 100,
      actions: (record) => [
        {
          key: 'retry',
          label: '重试',
          hidden: !canManage || record.status !== 'failed',
          onClick: () => void retryDelivery(record.id),
        },
      ],
    }),
  ];

  /** 行内展开：补充行上没有的事件 ID / 重试计划 / 错误与响应 */
  const renderDeliveryExpanded = (record?: AppWebhookDelivery) =>
    record ? (
      <Descriptions
        align="plain"
        layout="horizontal"
        column={2}
        style={{ width: '100%', padding: '4px 0' }}
        data={[
          { key: '事件 ID', value: record.eventId },
          { key: '下次重试', value: record.nextRetryAt ?? EMPTY_PLACEHOLDER },
          { key: '错误信息', value: record.errorMessage ?? EMPTY_PLACEHOLDER, span: 2 },
          {
            key: '响应内容',
            span: 2,
            value: (
              <Paragraph
                style={{ maxHeight: 200, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}
              >
                {record.responseBody || EMPTY_PLACEHOLDER}
              </Paragraph>
            ),
          },
        ]}
      />
    ) : null;

  return (
    <div className="page-container">
      {paymentScope && (
        <Banner
          type="info"
          closeIcon={null}
          description="本视图仅展示纯支付/退款事件订阅；同时订阅了其他事件的混合订阅请到「开放平台 → Webhook 订阅」管理。"
          style={{ marginBottom: 16 }}
        />
      )}
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索名称 / URL" {...bindKeyword('keyword')} width={200} />}
        filters={
          <>
            <FilterSelect
              placeholder="全部所属应用"
              items={appOptions.map((a) => ({ value: a.clientId, label: a.name }))}
              {...bind('clientId')}
              width={180}
              filter
            />
            <StatusSelect items={statusOptions} {...bind('status')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        create={canManage && <CreateButton onClick={openCreate} />}
        mobileActions={<ResetButton onClick={handleReset} />}
        actionTitle="Webhook 操作"
      />

      <ConfigurableTable
        columns={columns}

        empty={paymentScope ? '暂无支付 Webhook 订阅' : '暂无 Webhook 订阅'}
        onChange={(change) => changeSort(change, resetPage)}
        {...listTableProps(listQuery, { pagination: buildPagination })}
      />

      <EditFormModal modal={modal} title={modal.isEdit ? '编辑 Webhook 订阅' : '新增 Webhook 订阅'} width={600}>
        <Form.Select
          field="clientId"
          label="所属应用"
          disabled={modal.isEdit}
          style={{ width: '100%' }}
          filter
          optionList={appOptions.map((a) => ({ value: a.clientId, label: a.name }))}
          rules={modal.isEdit ? undefined : [{ required: true, message: '请选择所属应用' }]}
        />
        <Form.Input
          field="name"
          label="名称"
          placeholder="如 订单回调"
          rules={[{ required: true, message: '名称不能为空' }]}
        />
        <Form.Input
          field="url"
          label="回调地址"
          placeholder="https://your-app.com/webhook"
          rules={[
            { required: true, message: '请输入回调地址' },
            { pattern: '^https?://', message: '回调地址必须以 http:// 或 https:// 开头' },
          ]}
        />
        <Form.Select
          field="events"
          label="订阅事件"
          multiple
          maxTagCount={3}
          showRestTagsPopover
          style={{ width: '100%' }}
          placeholder={paymentScope ? '请选择支付或退款事件' : '留空表示订阅全部非支付事件'}
          optionList={eventOptions.map((e) => ({ value: e.code, label: e.label }))}
          onChange={(value) => {
            const events = (value as string[] | undefined) ?? [];
            setFormEvents(events);
            if (events.some((event) => SENSITIVE_EVENTS.has(event))) {
              modal.formApi.current?.setValue('signMode', 'hmacSha256');
            }
          }}
          rules={paymentScope ? [{ required: true, message: '请至少选择一个支付或退款事件' }] : undefined}
        />
        <Form.Select
          field="signMode"
          label="签名方式"
          style={{ width: '100%' }}
          optionList={OPEN_WEBHOOK_SIGN_MODE_OPTIONS}
          disabled={formEvents.some((event) => SENSITIVE_EVENTS.has(event))}
          rules={[{ required: true, message: '请选择签名方式' }]}
        />
        <FormJsonEditor
          field="headersText"
          height={110}
          label="自定义请求头"
          extraText='JSON 格式，如 {"X-Custom":"abc"}（可选）'
        />
        <Form.Select
          field="status"
          label="状态"
          style={{ width: '100%' }}
          optionList={statusOptions}
          rules={[{ required: true, message: '请选择状态' }]}
        />
      </EditFormModal>

      {/* 一次性 secret */}
      <Modal
        title="请复制保存 Webhook 签名密钥"
        visible={secretModal}
        onCancel={() => setSecretModal(false)}
        footer={
          <Button type="primary" onClick={() => setSecretModal(false)}>
            我已复制，关闭
          </Button>
        }
        closeOnEsc={false}
        maskClosable={false}
      >
        <Banner
          type="warning"
          description="该签名密钥仅显示一次，用于校验 Webhook 请求的 X-Zenith-Signature。请立即复制保存。"
          style={{ marginBottom: 16 }}
        />
        <Paragraph
          copyable
          style={{
            wordBreak: 'break-all',
            background: 'var(--semi-color-fill-0)',
            padding: 8,
            borderRadius: 'var(--semi-border-radius-small)',
          }}
        >
          {oneTimeSecret}
        </Paragraph>
      </Modal>

      {/* 投递日志抽屉 */}
      <SideSheet
        title={`投递日志 - ${drawerSub?.name ?? ''}`}
        visible={!!drawerSub}
        onCancel={() => setDrawerSub(null)}
        width={720}
      >
        <SearchToolbar>
          <FilterSelect
            placeholder="全部投递状态"
            items={OPEN_WEBHOOK_DELIVERY_STATUS_OPTIONS}
            value={deliveries.draftParams.status}
            onChange={(value) => deliveries.applySearch({ ...deliveries.draftParams, status: value })}
            width={140}
          />
          <FilterSelect
            placeholder="全部事件类型"
            items={eventOptions.map((event) => ({ value: event.code, label: event.label }))}
            value={deliveries.draftParams.eventType}
            onChange={(value) => deliveries.applySearch({ ...deliveries.draftParams, eventType: value })}
            width={180}
            filter
          />
          {selectedDeliveryIds.length > 0 && canManage && (
            <Button type="primary" loading={batchRetryMutation.isPending} onClick={() => void batchRetryDeliveries()}>
              批量重试（{selectedDeliveryIds.length}）
            </Button>
          )}
        </SearchToolbar>
        <ConfigurableTable
          columns={deliveryColumns}
          {...listTableProps(deliveryQuery, {
            empty: '暂无投递记录',
            rowSelection: deliveryRowSelection,
            pagination: deliveries.buildPagination,
          })}
          expandedRowRender={renderDeliveryExpanded}
          hideExpandedColumn
        />
      </SideSheet>
    </div>
  );
}
