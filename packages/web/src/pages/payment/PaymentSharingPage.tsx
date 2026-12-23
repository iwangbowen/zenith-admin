import { entityRelationColumn } from '@/components/entity-relations/entity-relation-columns';
import { useEffect, useState } from 'react';
import { optionalNumberField, optionalStringField, usePageSearch } from '@/lib/page-search';
import { formatYuan } from '@/utils/payment';
import { Button, Descriptions, Form, SideSheet, Spin, Tabs, TabPane, Tag, TextArea, Toast } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Plus } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { AppModal } from '@/components/AppModal';
import {
  EMPTY_PLACEHOLDER,
  copyableNoColumn,
  createdAtColumn,
  dateTimeColumn,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { paymentSharingOrderSortFields, paymentSharingReceiverSortFields } from '@zenith/shared/payment';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  paymentSharingKeys,
  useCreatePaymentSharingOrder,
  useDeletePaymentSharingReceivers,
  useEnabledPaymentSharingReceivers,
  usePaymentSharingReversals,
  usePaymentSharingReversalDetail,
  usePaymentSharingOrders,
  usePaymentSharingOrderDetail,
  usePaymentSharingReceiverDetail,
  usePaymentSharingReceivers,
  useQueryPaymentSharingReversal,
  useReversePaymentSharingOrder,
  useSavePaymentSharingReceiver,
} from '@/hooks/queries/payment-sharing';
import { enumValueOf } from '@zenith/shared/core';
import {
  PAYMENT_SHARING_RECEIVER_TYPE_LABELS,
  PAYMENT_SHARING_ORDER_STATUS_LABELS,
  PAYMENT_SHARING_ORDER_STATUSES,
  PAYMENT_SHARING_REVERSAL_STATUS_LABELS,
  PAYMENT_SHARING_REVERSAL_STATUSES,
  PAYMENT_SHARING_RECEIVER_TYPE_OPTIONS,
  PAYMENT_SHARING_ORDER_STATUS_OPTIONS,
  PAYMENT_SHARING_REVERSAL_STATUS_OPTIONS,
} from '@zenith/shared/payment';
import type {
  CreatePaymentSharingReceiverInput,
  DispatchPaymentSharingInput,
  PaymentSharingOrder,
  PaymentSharingOrderStatus,
  PaymentSharingReceiver,
  PaymentSharingReceiverType,
  PaymentSharingReversal,
  PaymentSharingReversalStatus,
} from '@zenith/shared/payment';
import { useDictItems } from '@/hooks/useDictItems';
import { CreateButton } from '@/components/toolbar-controls';
import { KeywordInput, StatusSelect } from '@/components/search-filters';
import { confirmDanger } from '@/utils/confirm';
import { abortSubmit } from '@/lib/abort-submit';
import { deleteAction, useStatusToggle, ListSearchToolbar } from '@/components/list-page';
import { EntityContextView } from '@/components/entity-relations/EntityRelationButton';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useListPage } from '@/hooks/useListPage';
import { EditFormModal } from '@/components/EditFormModal';
const yuan = formatYuan;
const receiverTypeOptions = PAYMENT_SHARING_RECEIVER_TYPE_OPTIONS;
const ORDER_STATUS_COLOR = {
  pending: 'grey',
  processing: 'blue',
  success: 'green',
  failed: 'red',
  reversed: 'orange',
} as const satisfies Record<PaymentSharingOrderStatus, string>;
const REVERSAL_STATUS_COLOR = {
  processing: 'blue',
  unknown: 'orange',
  success: 'green',
  failed: 'red',
} as const satisfies Record<PaymentSharingReversalStatus, string>;

interface ReceiverFormValues {
  name: string;
  receiverType: PaymentSharingReceiverType;
  account: string;
  ratioPercent?: number;
  autoShare?: boolean;
  status?: 'enabled' | 'disabled';
  remark?: string;
}
interface DispatchFormValues {
  orderNo: string;
  receiverId: number;
  amountYuan?: number;
  remark?: string;
}

const paymentSharingSearch = {
  tab: optionalStringField(),
  reversalId: optionalNumberField({ integer: true, positive: true }),
  sharingOrderId: optionalNumberField({ integer: true, positive: true }),
  receiverId: optionalNumberField({ integer: true, positive: true }),
};

export default function PaymentSharingPage() {
  const pageSearch = usePageSearch(paymentSharingSearch);
  const linkedReversalId = pageSearch.values.reversalId;
  const linkedOrderId = pageSearch.values.sharingOrderId;
  const linkedReceiverId = pageSearch.values.receiverId;
  const setPageSearch = pageSearch.set;
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();
  const canManage = hasPermission('payment:sharing:manage');
  const canDispatch = hasPermission('payment:sharing:dispatch');
  const [activeTab, setActiveTab] = useUrlTabState(['receivers', 'orders', 'reversals'] as const, 'receivers');

  // ── 接收方 / 分账单 / 冲正记录：三组独立的搜索 + 分页 ──
  const defaultSearchParams: { keyword: string } = { keyword: '' };
  const {
    sort: receiverSort,
    sortColumn: receiverSortColumn,
    changeSort: changeReceiverSort,
  } = useServerTableSort(paymentSharingReceiverSortFields, { urlKey: 'receiver' });
  const {
    sort: orderSort,
    sortColumn: orderSortColumn,
    changeSort: changeOrderSort,
  } = useServerTableSort(paymentSharingOrderSortFields, { urlKey: 'order' });
  const receiverSearch = useListPage({
    urlKey: 'receiver',
    defaults: defaultSearchParams,
    listKey: paymentSharingKeys.receiverLists,
    useList: usePaymentSharingReceivers,
    toQuery: (s) => ({ keyword: s.keyword }),
    extraQuery: receiverSort,
    table: { empty: '暂无数据' },
  });
  const orderSearchDefaults: { keyword: string; status?: string } = { status: undefined, keyword: '' };
  const orderSearch = useListPage({
    urlKey: 'order',
    defaults: orderSearchDefaults,
    listKey: paymentSharingKeys.orderLists,
    useList: usePaymentSharingOrders,
    toQuery: (s) => ({ keyword: s.keyword, status: enumValueOf(PAYMENT_SHARING_ORDER_STATUSES, s.status) }),
    extraQuery: orderSort,
    table: { empty: '暂无数据' },
  });
  const reversalSearchDefaults: { status?: string } = { status: undefined };
  const reversalSearch = useListPage({
    urlKey: 'reversal',
    defaults: reversalSearchDefaults,
    listKey: paymentSharingKeys.reversalLists,
    useList: usePaymentSharingReversals,
    toQuery: (s) => ({ status: enumValueOf(PAYMENT_SHARING_REVERSAL_STATUSES, s.status) }),
    table: { empty: '暂无冲正记录' },
  });
  const [reverseTarget, setReverseTarget] = useState<PaymentSharingOrder | null>(null);
  const [orderDetailTarget, setOrderDetailTarget] = useState<PaymentSharingOrder | null>(null);
  const [receiverDetailTarget, setReceiverDetailTarget] = useState<PaymentSharingReceiver | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseIdempotencyKey, setReverseIdempotencyKey] = useState('');
  const [reversalDetailTarget, setReversalDetailTarget] = useState<PaymentSharingReversal | null>(null);

  const reversalDetailQuery = usePaymentSharingReversalDetail(reversalDetailTarget?.id, !!reversalDetailTarget);
  const linkedReversalQuery = usePaymentSharingReversalDetail(linkedReversalId, linkedReversalId !== undefined);
  const linkedOrderQuery = usePaymentSharingOrderDetail(linkedOrderId, linkedOrderId !== undefined);
  const linkedReceiverQuery = usePaymentSharingReceiverDetail(linkedReceiverId, linkedReceiverId !== undefined);
  const reversalDetail = reversalDetailTarget ? (reversalDetailQuery.data ?? reversalDetailTarget) : null;

  useEffect(() => {
    if (!linkedOrderId) return;
    if (linkedOrderQuery.isError) Toast.error('分账单不存在或无权查看');
    else if (linkedOrderQuery.data) {
      setActiveTab('orders');
      setOrderDetailTarget(linkedOrderQuery.data);
    } else return;
    setPageSearch({ sharingOrderId: undefined }, { replace: true });
  }, [linkedOrderId, linkedOrderQuery.data, linkedOrderQuery.isError, setActiveTab, setPageSearch]);

  useEffect(() => {
    if (!linkedReceiverId) return;
    if (linkedReceiverQuery.isError) Toast.error('分账接收方不存在或无权查看');
    else if (linkedReceiverQuery.data) {
      setActiveTab('receivers');
      setReceiverDetailTarget(linkedReceiverQuery.data);
    } else return;
    setPageSearch({ receiverId: undefined }, { replace: true });
  }, [linkedReceiverId, linkedReceiverQuery.data, linkedReceiverQuery.isError, setActiveTab, setPageSearch]);

  function closeOrderDetail() {
    setOrderDetailTarget(null);
    if (linkedOrderId === undefined) return;
    setPageSearch({ sharingOrderId: undefined }, { replace: true });
  }

  function closeReceiverDetail() {
    setReceiverDetailTarget(null);
    if (linkedReceiverId === undefined) return;
    setPageSearch({ receiverId: undefined }, { replace: true });
  }

  useEffect(() => {
    if (!linkedReversalId) return;
    if (linkedReversalQuery.isError) {
      Toast.error('分账冲正不存在或无权查看');
    } else if (linkedReversalQuery.data) {
      setActiveTab('reversals');
      setReversalDetailTarget(linkedReversalQuery.data);
    } else return;
    setPageSearch({ reversalId: undefined }, { replace: true });
  }, [linkedReversalId, linkedReversalQuery.data, linkedReversalQuery.isError, setActiveTab, setPageSearch]);

  function openReversalDetail(record: PaymentSharingReversal) {
    setReversalDetailTarget(record);
    setPageSearch({ reversalId: record.id, tab: 'reversals' }, { replace: true });
  }

  function closeReversalDetail() {
    setReversalDetailTarget(null);
    if (linkedReversalId === undefined) return;
    setPageSearch({ reversalId: undefined }, { replace: true });
  }
  const saveReceiverMutation = useSavePaymentSharingReceiver();
  const toggleReceiverMutation = useSavePaymentSharingReceiver();
  const deleteReceiverMutation = useDeletePaymentSharingReceivers();
  const createOrderMutation = useCreatePaymentSharingOrder();
  const reverseOrderMutation = useReversePaymentSharingOrder();
  const queryReversalMutation = useQueryPaymentSharingReversal();
  const receiverStatus = useStatusToggle<PaymentSharingReceiver>({
    toggle: (record, checked) =>
      toggleReceiverMutation.mutateAsync({ id: record.id, values: { status: checked ? 'enabled' : 'disabled' } }),
    disabled: !canManage,
  });

  const receiverModal = useEditModal<
    PaymentSharingReceiver,
    ReceiverFormValues,
    Partial<CreatePaymentSharingReceiverInput>
  >({
    entityName: '分账接收方',
    save: saveReceiverMutation,
    defaults: { name: '', receiverType: 'merchant', account: '', autoShare: false, status: 'enabled' },
    toValues: (record) => ({
      name: record.name,
      receiverType: record.receiverType,
      account: record.account,
      ratioPercent: record.ratioBps != null ? record.ratioBps / 100 : undefined,
      autoShare: record.autoShare,
      status: record.status,
      remark: record.remark ?? '',
    }),
    beforeSave: (values) => {
      if (values.autoShare && values.ratioPercent == null) {
        Toast.warning('开启自动分账需先设置默认比例');
        abortSubmit('validation');
      }
      return {
        name: values.name,
        receiverType: values.receiverType,
        account: values.account,
        ratioBps: values.ratioPercent != null ? Math.round(values.ratioPercent * 100) : undefined,
        autoShare: values.autoShare ?? false,
        status: values.status,
        remark: values.remark || undefined,
      };
    },
    labelWidth: 104,
  });
  const dispatchSaveMutation = {
    mutateAsync: ({ values }: { id?: number; values: DispatchPaymentSharingInput }) =>
      createOrderMutation.mutateAsync({ body: values }),
    isPending: createOrderMutation.isPending,
  };
  const dispatchModal = useEditModal<PaymentSharingOrder, DispatchFormValues, DispatchPaymentSharingInput>({
    save: dispatchSaveMutation,
    beforeSave: (values) => ({
      orderNo: values.orderNo,
      receiverId: values.receiverId,
      amount: values.amountYuan != null ? Math.round(values.amountYuan * 100) : undefined,
      remark: values.remark || undefined,
    }),
    successMessage: () => '分账已发起',
    labelWidth: 104,
  });
  const dispatchReceiversQuery = useEnabledPaymentSharingReceivers(dispatchModal.visible);
  const dispatchReceivers = dispatchReceiversQuery.data ?? [];

  // ── 接收方处理 ──
  // ── 分账处理 ──
  function openDispatch() {
    dispatchModal.openCreate();
  }

  function openReverse(order: PaymentSharingOrder) {
    setReverseTarget(order);
    setReverseReason('');
    setReverseIdempotencyKey(crypto.randomUUID());
  }

  function closeReverse() {
    if (reverseOrderMutation.isPending) return;
    setReverseTarget(null);
    setReverseReason('');
    setReverseIdempotencyKey('');
  }

  function submitReverse() {
    if (!reverseTarget || !reverseIdempotencyKey) return;
    const reason = reverseReason.trim();
    if (!reason) {
      Toast.warning('请填写冲正原因');
      return;
    }
    confirmDanger({
      title: `确认冲正分账单 ${reverseTarget.sharingNo}？`,
      content: '冲正提交后将由渠道异步处理，请通过冲正记录确认最终结果。',
      onOk: async () => {
        await reverseOrderMutation.mutateAsync({
          params: { id: reverseTarget.id },
          headers: { 'x-idempotency-key': reverseIdempotencyKey },
          body: { reason },
        });
        Toast.success('冲正已受理');
        setReverseTarget(null);
        setReverseReason('');
        setReverseIdempotencyKey('');
        setActiveTab('reversals');
      },
    });
  }

  async function handleQueryReversal(record: PaymentSharingReversal) {
    const result = await queryReversalMutation.mutateAsync({ params: { id: record.id } });
    if (result.status === 'success') Toast.success('查单完成，冲正已成功');
    else if (result.status === 'failed') Toast.warning('查单完成，冲正已失败');
    else Toast.info('查单完成，渠道结果仍待确认');
  }

  const receiverColumns: ColumnProps<PaymentSharingReceiver>[] = [
    entityRelationColumn<PaymentSharingReceiver>('payment.sharing-receiver'),
    { title: '名称', dataIndex: 'name', minWidth: 180, ...receiverSortColumn('name'), render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'receiverType',
      width: 90,
      render: (v: PaymentSharingReceiverType) => PAYMENT_SHARING_RECEIVER_TYPE_LABELS[v],
    },
    copyableNoColumn('账号', 'account', { width: 200 }),
    {
      title: '默认比例',
      dataIndex: 'ratioBps',
      width: 124,
      align: 'right',
      ...receiverSortColumn('ratioBps'),
      render: (v: number | null) => (v == null ? EMPTY_PLACEHOLDER : `${(v / 100).toFixed(2)}%`),
    },
    {
      title: '自动分账',
      dataIndex: 'autoShare',
      width: 100,
      render: (v: boolean) => (v ? <Tag color="green">自动</Tag> : <Tag color="grey">手动</Tag>),
    },
    { ...(createdAtColumn as ColumnProps<PaymentSharingReceiver>), ...receiverSortColumn('createdAt') },
    receiverStatus.column(),
    createOperationColumn<PaymentSharingReceiver>({
      width: 150,
      actions: (r) => [
        ...(canManage
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => receiverModal.openEdit(r),
              },
            ]
          : []),
        deleteAction({
          hidden: !canManage,
          title: '确定要删除吗？',
          content: '删除后不可恢复',
          run: () => deleteReceiverMutation.mutateAsync([r.id]),
        }),
      ],
    }),
  ];

  const orderColumns: ColumnProps<PaymentSharingOrder>[] = [
    entityRelationColumn<PaymentSharingOrder>('payment.sharing-order'),
    copyableNoColumn('分账单号', 'sharingNo'),
    copyableNoColumn('订单号', 'orderNo'),
    { title: '接收方', dataIndex: 'receiverName', minWidth: 150, render: renderEllipsis },
    {
      title: '分账金额',
      dataIndex: 'amount',
      width: 124,
      align: 'right',
      ...orderSortColumn('amount'),
      render: (v: number) => yuan(v),
    },
    copyableNoColumn('渠道分账号', 'channelSharingNo', { width: 300 }),
    { title: '版本', dataIndex: 'version', width: 70, align: 'right', render: (v: number) => `v${v}` },
    { ...dateTimeColumn('完成时间', 'finishedAt'), ...orderSortColumn('finishedAt') },
    { ...(createdAtColumn as ColumnProps<PaymentSharingOrder>), ...orderSortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (v: PaymentSharingOrderStatus) => (
        <Tag color={ORDER_STATUS_COLOR[v]}>{PAYMENT_SHARING_ORDER_STATUS_LABELS[v]}</Tag>
      ),
    },
    createOperationColumn<PaymentSharingOrder>({
      width: 100,
      actions: (record) =>
        canDispatch && record.status === 'success'
          ? [
              {
                key: 'reverse',
                label: '冲正',
                danger: true,
                onClick: () => openReverse(record),
              },
            ]
          : [],
    }),
  ];

  const reversalColumns: ColumnProps<PaymentSharingReversal>[] = [
    entityRelationColumn<PaymentSharingReversal>('payment.sharing-reversal'),
    copyableNoColumn('冲正单号', 'reversalNo', { width: 210 }),
    copyableNoColumn('分账单号', 'sharingNo', { width: 210 }),
    copyableNoColumn('订单号', 'orderNo', { width: 210 }),
    { title: '冲正金额', dataIndex: 'amount', width: 110, align: 'right', render: (v: number) => yuan(v) },
    { title: '原因', dataIndex: 'reason', minWidth: 220, render: renderEllipsis },
    copyableNoColumn('渠道冲正单号', 'channelReversalNo', { width: 220 }),
    {
      title: '尝试/查单',
      width: 100,
      align: 'right',
      render: (_: unknown, record: PaymentSharingReversal) => `${record.attempts} / ${record.queryAttempts}`,
    },
    { title: '版本', dataIndex: 'version', width: 70, align: 'right', render: (v: number) => `v${v}` },
    { title: '失败原因', dataIndex: 'errorMessage', width: 220, render: renderEllipsis },
    dateTimeColumn('完成时间', 'finishedAt'),
    createdAtColumn as ColumnProps<PaymentSharingReversal>,
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (v: PaymentSharingReversalStatus) => (
        <Tag color={REVERSAL_STATUS_COLOR[v]}>{PAYMENT_SHARING_REVERSAL_STATUS_LABELS[v]}</Tag>
      ),
    },
    createOperationColumn<PaymentSharingReversal>({
      width: 120,
      desktopInlineKeys: ['detail'],
      actions: (record) => [
        { key: 'detail', label: '详情', onClick: () => openReversalDetail(record) },
        ...(canDispatch && (record.status === 'processing' || record.status === 'unknown')
          ? [
              {
                key: 'query',
                label: '查单',
                loading: queryReversalMutation.isPending && queryReversalMutation.variables?.params.id === record.id,
                onClick: () => {
                  void handleQueryReversal(record);
                },
              },
            ]
          : []),
      ],
    }),
  ];

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as 'receivers' | 'orders' | 'reversals')}
        type="line"
        lazyRender
        keepDOM={false}
      >
        <TabPane tab="分账接收方" itemKey="receivers">
          <ListSearchToolbar
            keyword={<KeywordInput placeholder="名称..." {...receiverSearch.bindKeyword('keyword')} width={200} />}
            onSearch={receiverSearch.handleSearch}
            onReset={receiverSearch.handleReset}
            create={canManage ? <CreateButton onClick={receiverModal.openCreate} /> : null}
          />
          <ConfigurableTable
            columns={receiverColumns}
            onChange={(change) => changeReceiverSort(change, receiverSearch.resetPage)}
            {...receiverSearch.tableProps}
          />
        </TabPane>
        <TabPane tab="分账单" itemKey="orders">
          <ListSearchToolbar
            keyword={<KeywordInput placeholder="订单号..." {...orderSearch.bindKeyword('keyword')} width={200} />}
            filters={<StatusSelect items={PAYMENT_SHARING_ORDER_STATUS_OPTIONS} {...orderSearch.bind('status')} />}
            onSearch={orderSearch.handleSearch}
            onReset={orderSearch.handleReset}
            create={
              canDispatch ? (
                <Button type="primary" icon={<Plus size={14} />} onClick={openDispatch}>
                  发起分账
                </Button>
              ) : null
            }
            filterTitle="分账单筛选"
          />
          <ConfigurableTable
            columns={orderColumns}
            onChange={(change) => changeOrderSort(change, orderSearch.resetPage)}
            {...orderSearch.tableProps}
          />
        </TabPane>
        <TabPane tab="冲正记录" itemKey="reversals">
          <ListSearchToolbar
            filters={
              <StatusSelect items={PAYMENT_SHARING_REVERSAL_STATUS_OPTIONS} {...reversalSearch.bind('status')} />
            }
            onSearch={reversalSearch.handleSearch}
            onReset={reversalSearch.handleReset}
            filterTitle="冲正记录筛选"
          />
          <ConfigurableTable columns={reversalColumns} {...reversalSearch.tableProps} />
        </TabPane>
      </Tabs>

      <EditFormModal modal={receiverModal} width={520}>
        <Form.Input
          field="name"
          label="名称"
          placeholder="如：合作商户 A"
          rules={[{ required: true, message: '名称不能为空' }]}
        />
        <Form.Select
          field="receiverType"
          label="类型"
          style={{ width: '100%' }}
          optionList={receiverTypeOptions}
          rules={[{ required: true, message: '请选择类型' }]}
        />
        <Form.Input
          field="account"
          label="账号"
          placeholder="商户号 / 个人 openid"
          rules={[{ required: true, message: '账号不能为空' }]}
        />
        <Form.InputNumber
          field="ratioPercent"
          label="默认比例(%)"
          min={0}
          max={100}
          step={0.01}
          precision={2}
          style={{ width: '100%' }}
          placeholder="可选，发起分账时可覆盖"
        />
        <Form.Switch field="autoShare" label="自动分账" extraText="开启后支付成功将按默认比例自动向该接收方发起分账" />
        <Form.Select field="status" label="状态" style={{ width: '100%' }} optionList={statusOptions} />
        <Form.TextArea field="remark" label="备注" autosize rows={1} placeholder="可选" />
      </EditFormModal>

      <EditFormModal modal={dispatchModal} title="发起分账" width={520}>
        <Form.Input
          field="orderNo"
          label="订单号"
          placeholder="已支付成功的支付订单号"
          rules={[{ required: true, message: '订单号不能为空' }]}
        />
        <Form.Select
          field="receiverId"
          label="接收方"
          style={{ width: '100%' }}
          rules={[{ required: true, message: '请选择接收方' }]}
          optionList={dispatchReceivers.map((r) => ({
            value: r.id,
            label: `${r.name}（${PAYMENT_SHARING_RECEIVER_TYPE_LABELS[r.receiverType]}）`,
          }))}
        />
        <Form.InputNumber
          field="amountYuan"
          label="分账金额(元)"
          min={0.01}
          step={0.01}
          precision={2}
          style={{ width: '100%' }}
          placeholder="留空=按接收方默认比例计算"
        />
        <Form.TextArea field="remark" label="备注" autosize rows={1} placeholder="可选" />
      </EditFormModal>

      <SideSheet
        title="分账接收方详情"
        visible={!!receiverDetailTarget}
        onCancel={closeReceiverDetail}
        width={680}
        closeOnEsc
      >
        {receiverDetailTarget && (
          <>
            <Descriptions
              align="left"
              layout="horizontal"
              column={2}
              style={{ width: '100%', overflowWrap: 'anywhere' }}
              data={[
                { key: '名称', value: receiverDetailTarget.name },
                { key: '类型', value: PAYMENT_SHARING_RECEIVER_TYPE_LABELS[receiverDetailTarget.receiverType] },
                { key: '账号', value: receiverDetailTarget.account },
                {
                  key: '默认比例',
                  value:
                    receiverDetailTarget.ratioBps == null
                      ? EMPTY_PLACEHOLDER
                      : `${(receiverDetailTarget.ratioBps / 100).toFixed(2)}%`,
                },
                { key: '自动分账', value: receiverDetailTarget.autoShare ? '自动' : '手动' },
                { key: '状态', value: receiverDetailTarget.status },
                { key: '备注', value: receiverDetailTarget.remark ?? EMPTY_PLACEHOLDER, span: 2 },
              ]}
            />
            <EntityContextView entityType="payment.sharing-receiver" entityKey={String(receiverDetailTarget.id)} />
          </>
        )}
      </SideSheet>

      <SideSheet title="分账单详情" visible={!!orderDetailTarget} onCancel={closeOrderDetail} width={760} closeOnEsc>
        {orderDetailTarget && (
          <>
            <Descriptions
              align="left"
              layout="horizontal"
              column={2}
              style={{ width: '100%', overflowWrap: 'anywhere' }}
              data={[
                { key: '分账单号', value: orderDetailTarget.sharingNo },
                { key: '订单号', value: orderDetailTarget.orderNo },
                { key: '接收方', value: orderDetailTarget.receiverName ?? `接收方 #${orderDetailTarget.receiverId}` },
                { key: '金额', value: yuan(orderDetailTarget.amount) },
                { key: '状态', value: PAYMENT_SHARING_ORDER_STATUS_LABELS[orderDetailTarget.status] },
                { key: '渠道分账号', value: orderDetailTarget.channelSharingNo ?? EMPTY_PLACEHOLDER },
                { key: '备注', value: orderDetailTarget.remark ?? EMPTY_PLACEHOLDER, span: 2 },
              ]}
            />
            <EntityContextView entityType="payment.sharing-order" entityKey={String(orderDetailTarget.id)} />
          </>
        )}
      </SideSheet>

      <AppModal
        title="发起分账冲正"
        visible={!!reverseTarget}
        onCancel={closeReverse}
        onOk={submitReverse}
        okText="继续确认"
        okButtonProps={{ type: 'danger', theme: 'solid', loading: reverseOrderMutation.isPending }}
        width={520}
        closeOnEsc
      >
        {reverseTarget && (
          <Form labelPosition="left" labelWidth={100}>
            <Form.Slot label="分账单号">{reverseTarget.sharingNo}</Form.Slot>
            <Form.Slot label="冲正金额">{yuan(reverseTarget.amount)}</Form.Slot>
            <Form.Slot label="当前版本">v{reverseTarget.version}</Form.Slot>
            <Form.Slot label="冲正原因">
              <TextArea
                value={reverseReason}
                onChange={setReverseReason}
                maxCount={256}
                autosize
                rows={3}
                placeholder="请填写冲正依据（必填）"
              />
            </Form.Slot>
          </Form>
        )}
      </AppModal>

      <SideSheet
        title={reversalDetail ? `分账冲正 · ${reversalDetail.reversalNo}` : '分账冲正详情'}
        visible={!!reversalDetailTarget}
        onCancel={closeReversalDetail}
        width={680}
        closeOnEsc
      >
        <Spin spinning={reversalDetailQuery.isFetching}>
          {reversalDetail && (
            <Descriptions
              align="plain"
              layout="horizontal"
              column={2}
              data={[
                { key: '冲正单号', value: reversalDetail.reversalNo, span: 2 },
                { key: '分账单号', value: reversalDetail.sharingNo },
                { key: '订单号', value: reversalDetail.orderNo },
                { key: '冲正金额', value: yuan(reversalDetail.amount) },
                { key: '状态', value: PAYMENT_SHARING_REVERSAL_STATUS_LABELS[reversalDetail.status] },
                { key: '渠道冲正单号', value: reversalDetail.channelReversalNo ?? EMPTY_PLACEHOLDER },
                { key: '版本', value: `v${reversalDetail.version}` },
                { key: '尝试/查单', value: `${reversalDetail.attempts} / ${reversalDetail.queryAttempts}` },
                { key: '完成时间', value: reversalDetail.finishedAt ?? EMPTY_PLACEHOLDER },
                { key: '冲正原因', value: reversalDetail.reason, span: 2 },
                { key: '失败原因', value: reversalDetail.errorMessage ?? EMPTY_PLACEHOLDER, span: 2 },
              ]}
            />
          )}
          {reversalDetail && (
            <EntityContextView entityType="payment.sharing-reversal" entityKey={String(reversalDetail.id)} />
          )}
        </Spin>
      </SideSheet>
    </div>
  );
}
