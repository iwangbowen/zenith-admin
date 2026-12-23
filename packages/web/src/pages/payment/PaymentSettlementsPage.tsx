import { entityRelationColumn } from '@/components/entity-relations/entity-relation-columns';
import { useEffect, useState, type CSSProperties } from 'react';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';
import { formatMinorAmount, formatYuan } from '@/utils/payment';
import { Button, Form, SideSheet, Spin, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Plus } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { EntityContextView } from '@/components/entity-relations/EntityRelationButton';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { formatDateForApi } from '@/utils/date';
import {
  EMPTY_PLACEHOLDER,
  copyableNoColumn,
  createdAtColumn,
  dateTimeColumn,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import { useEditModal } from '@/hooks/useEditModal';
import {
  paymentSettlementKeys,
  useDeletePaymentSettlement,
  useGeneratePaymentSettlement,
  usePaymentSettlementItems,
  usePaymentSettlementDetail,
  usePaymentSettlementList,
  useUpdatePaymentSettlementStatus,
  usePaymentSettlementPayoutEvidence,
  useConfirmPaymentSettlementPayout,
} from '@/hooks/queries/payment-settlements';
import { enumValueOf } from '@zenith/shared/core';
import {
  PAYMENT_CHANNELS,
  PAYMENT_SETTLEMENT_STATUS_LABELS,
  PAYMENT_SETTLEMENT_STATUSES,
  PAYMENT_CHANNEL_OPTIONS,
  PAYMENT_SETTLEMENT_STATUS_OPTIONS,
} from '@zenith/shared/payment';
import { paymentSettlementSortFields } from '@zenith/shared/payment';
import type {
  CreatePaymentSettlementInput,
  PaymentChannel,
  PaymentSettlementBatch,
  PaymentSettlementItem,
  PaymentSettlementStatus,
} from '@zenith/shared/payment';
import { abortSubmit } from '@/lib/abort-submit';
import { FilterSelect, StatusSelect } from '@/components/search-filters';
import { deleteAction, listTableProps, ListSearchToolbar } from '@/components/list-page';
import { PaymentChannelTag, paymentMoneyColumn } from './payment-display';
import { resolveAppConfigBinding, useAppMerchantConfigLookup } from './payment-app-options';
import { PaymentAppField, PaymentCurrencyField, PaymentMerchantConfigField } from './payment-form-fields';
import { EditFormModal } from '@/components/EditFormModal';

const yuan = formatYuan;
const channelOptions = PAYMENT_CHANNEL_OPTIONS;
const STATUS_COLOR = {
  pending: 'grey',
  settling: 'blue',
  paid_out: 'cyan',
  partially_received: 'amber',
  settled: 'green',
  failed: 'red',
} as const satisfies Record<PaymentSettlementStatus, string>;

interface SearchParams {
  channel?: string;
  status?: string;
}
const defaultSearch: SearchParams = { channel: undefined, status: undefined };

interface GenerateFormValues {
  applicationId: number;
  channelConfigId: number;
  currency: 'CNY';
  period: [Date, Date];
  remark?: string;
}
interface SettlementReferenceFormValues {
  reference: string;
}
interface PayoutFormValues {
  entryId: number;
}

const paymentSettlementsSearch = {
  batchId: optionalNumberField({ integer: true, positive: true }),
};

export default function PaymentSettlementsPage() {
  const pageSearch = usePageSearch(paymentSettlementsSearch);
  const linkedBatchId = pageSearch.values.batchId;
  const setPageSearch = pageSearch.set;
  const { hasPermission } = usePermission();
  const canSettle = hasPermission('payment:settlement:settle');
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null);
  const [detailBatch, setDetailBatch] = useState<PaymentSettlementBatch | null>(null);
  const linkedBatchQuery = usePaymentSettlementDetail(linkedBatchId, linkedBatchId !== undefined);
  const { page, pageSize, resetPage, buildPagination, bind, submittedParams, handleSearch, handleReset } =
    useListSearch<SearchParams>({ urlKey: 'list', defaults: defaultSearch, listKey: paymentSettlementKeys.lists });

  const { sort, sortColumn, changeSort } = useServerTableSort(paymentSettlementSortFields, { urlKey: 'list' });
  const listQuery = usePaymentSettlementList({
    page,
    pageSize,
    ...sort,
    channel: enumValueOf(PAYMENT_CHANNELS, submittedParams.channel),
    status: enumValueOf(PAYMENT_SETTLEMENT_STATUSES, submittedParams.status),
  });
  const { channelConfigsQuery, appById, appOptions, appsFetching, channelConfigById, merchantConfigOptions } =
    useAppMerchantConfigLookup(selectedAppId);
  const generateMutation = useGeneratePaymentSettlement();
  const itemsQuery = usePaymentSettlementItems(detailBatch?.id, !!detailBatch);

  useEffect(() => {
    if (!linkedBatchId) return;
    if (linkedBatchQuery.isError) {
      Toast.error('结算批次不存在或无权查看');
    } else if (linkedBatchQuery.data) {
      setDetailBatch(linkedBatchQuery.data);
    } else return;
    setPageSearch({ batchId: undefined }, { replace: true });
  }, [linkedBatchId, linkedBatchQuery.data, linkedBatchQuery.isError, setPageSearch]);

  function closeBatchDetail() {
    setDetailBatch(null);
    if (linkedBatchId === undefined) return;
    setPageSearch({ batchId: undefined }, { replace: true });
  }
  const transitionMutation = useUpdatePaymentSettlementStatus();
  const payoutMutation = useConfirmPaymentSettlementPayout();
  const deleteMutation = useDeletePaymentSettlement();
  const transitioningId = transitionMutation.isPending ? (transitionMutation.variables?.params.id ?? null) : null;

  const generateSaveMutation = {
    mutateAsync: ({ values }: { id?: number; values: CreatePaymentSettlementInput }) =>
      generateMutation.mutateAsync({ body: values }),
    isPending: generateMutation.isPending,
  };
  const generateModal = useEditModal<PaymentSettlementBatch, GenerateFormValues, CreatePaymentSettlementInput>({
    save: generateSaveMutation,
    defaults: { currency: 'CNY' },
    beforeSave: (values) => {
      const { app, config } = resolveAppConfigBinding(
        { appById, channelConfigById },
        values.applicationId,
        values.channelConfigId,
      );
      return {
        applicationId: app.id,
        channelConfigId: config.id,
        currency: values.currency,
        periodStart: formatDateForApi(values.period[0]),
        periodEnd: formatDateForApi(values.period[1]),
        remark: values.remark?.trim() || undefined,
      };
    },
    successMessage: () => '生成成功',
  });

  const settleSaveMutation = {
    mutateAsync: ({ id, values }: { id?: number; values: PayoutFormValues }) => {
      if (id == null) {
        Toast.error('缺少结算批次 ID，请刷新后重试');
        abortSubmit('validation');
      }
      return payoutMutation.mutateAsync({ params: { id }, body: { entryId: values.entryId } });
    },
    isPending: payoutMutation.isPending,
  };
  const settleModal = useEditModal<PaymentSettlementBatch, PayoutFormValues>({
    save: settleSaveMutation,
    successMessage: () => '渠道出款已核验',
    labelWidth: 120,
  });
  const evidence = usePaymentSettlementPayoutEvidence(settleModal.editing?.id);

  const failSaveMutation = {
    mutateAsync: ({ id, values }: { id?: number; values: SettlementReferenceFormValues }) => {
      if (id == null) {
        Toast.error('缺少结算批次 ID，请刷新后重试');
        abortSubmit('validation');
      }
      return transitionMutation.mutateAsync({
        params: { id },
        body: { status: 'failed', failureReason: values.reference.trim() },
      });
    },
    isPending: transitionMutation.isPending,
  };
  const failModal = useEditModal<PaymentSettlementBatch, SettlementReferenceFormValues>({
    save: failSaveMutation,
    toValues: () => ({ reference: '' }),
    beforeSave: (values) => ({ reference: values.reference.trim() }),
    successMessage: () => '已标记结算失败',
    labelWidth: 110,
  });

  async function handleStart(record: PaymentSettlementBatch) {
    await transitionMutation.mutateAsync({ params: { id: record.id }, body: { status: 'settling' } });
    Toast.success('批次已开始结算，等待出款凭证');
  }

  function openGenerate() {
    setSelectedAppId(null);
    generateModal.openCreate();
  }

  const columns: ColumnProps<PaymentSettlementBatch>[] = [
    entityRelationColumn<PaymentSettlementBatch>('payment.settlement-batch'),
    copyableNoColumn('批次号', 'batchNo'),
    {
      title: '支付应用',
      dataIndex: 'appId',
      width: 200,
      render: (v: number) => renderEllipsis(appById.get(v)?.name ?? `应用 #${v}`),
    },
    {
      title: '渠道',
      dataIndex: 'channel',
      width: 100,
      render: (v: PaymentChannel) => <PaymentChannelTag channel={v} />,
    },
    {
      title: '商户配置',
      dataIndex: 'channelConfigId',
      width: 220,
      render: (v: number) => renderEllipsis(channelConfigById.get(v)?.name ?? `配置 #${v}`),
    },
    { title: '币种', dataIndex: 'currency', width: 80 },
    {
      title: '账期',
      dataIndex: 'periodStart',
      width: 240,
      render: (_: unknown, r: PaymentSettlementBatch) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          {r.periodStart} ~ {r.periodEnd}
        </span>
      ),
    },
    { title: '订单数', dataIndex: 'orderCount', ...sortColumn('orderCount'), width: 104, align: 'right' },
    { ...paymentMoneyColumn<PaymentSettlementBatch>('收款', 'grossAmount'), ...sortColumn('grossAmount'), width: 110 },
    { ...paymentMoneyColumn<PaymentSettlementBatch>('手续费', 'feeAmount'), width: 100 },
    { ...paymentMoneyColumn<PaymentSettlementBatch>('退款', 'refundAmount'), width: 100 },
    { title: '分账', dataIndex: 'sharingAmount', width: 100, align: 'right', render: (v: number) => yuan(v ?? 0) },
    {
      title: '净额',
      dataIndex: 'netAmount',
      ...sortColumn('netAmount'),
      width: 120,
      align: 'right',
      render: (v: number) => (
        <Typography.Text strong type={v < 0 ? 'danger' : 'success'}>
          {yuan(v)}
        </Typography.Text>
      ),
    },
    { ...paymentMoneyColumn<PaymentSettlementBatch>('银行已到账', 'receivedAmount'), width: 125 },
    { title: '剩余待到账', width: 125, align: 'right', render: (_, r) => yuan(r.netAmount - r.receivedAmount) },
    { title: '渠道出款参考号', dataIndex: 'payoutReference', width: 180, render: renderEllipsis },
    dateTimeColumn('渠道出款时间', 'paidOutAt'),
    { title: '失败原因', dataIndex: 'failureReason', minWidth: 200, render: renderEllipsis },
    dateTimeColumn('到账时间', 'settledAt'),
    { ...(createdAtColumn as ColumnProps<PaymentSettlementBatch>), ...sortColumn('createdAt') },
    { title: '版本', dataIndex: 'version', width: 80, align: 'right', render: (v: number) => `v${v}` },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      fixed: 'right',
      render: (v: PaymentSettlementStatus) => <Tag color={STATUS_COLOR[v]}>{PAYMENT_SETTLEMENT_STATUS_LABELS[v]}</Tag>,
    },
    createOperationColumn<PaymentSettlementBatch>({
      width: 240,
      desktopInlineKeys: ['items', 'start', 'settled'],
      menuAriaLabel: '更多结算操作',
      emptyContent: <Typography.Text type="tertiary">—</Typography.Text>,
      actions: (r) => {
        const detailAction = { key: 'items', label: '资金明细', onClick: () => setDetailBatch(r) };
        if (!canSettle || !['pending', 'settling'].includes(r.status)) return [detailAction];
        const busy = transitioningId === r.id;
        return [
          detailAction,
          ...(r.status === 'pending'
            ? [
                {
                  key: 'start',
                  label: '开始结算',
                  loading: busy,
                  onClick: () => void handleStart(r),
                },
                deleteAction({
                  hidden: false,
                  disabled: deleteMutation.isPending && deleteMutation.variables?.params.id === r.id,
                  title: `删除结算批次 ${r.batchNo}？`,
                  content: '删除后该批次认领的资金凭证行会重新变为可结算状态。',
                  run: () => deleteMutation.mutateAsync({ params: { id: r.id } }),
                  successMessage: '结算批次已删除，资金明细已解除认领',
                }),
              ]
            : []),
          ...(r.status === 'settling'
            ? [
                {
                  key: 'settled',
                  label: '核验出款',
                  loading: busy,
                  onClick: () => settleModal.openEdit(r),
                },
              ]
            : []),
          ...(r.status === 'settling'
            ? [
                {
                  key: 'failed',
                  label: '标记失败',
                  danger: true,
                  loading: busy,
                  onClick: () => failModal.openEdit(r),
                },
              ]
            : []),
        ];
      },
    }),
  ];

  const itemColumns: ColumnProps<PaymentSettlementItem>[] = [
    copyableNoColumn('资金凭证行 ID', 'journalLineId', { width: 150 }),
    {
      title: '认领金额',
      dataIndex: 'amount',
      width: 150,
      align: 'right',
      render: (value: string, record: PaymentSettlementItem) => formatMinorAmount(value, record.currency),
    },
    {
      title: '支付应用',
      dataIndex: 'appId',
      width: 200,
      render: (value: number) => renderEllipsis(appById.get(value)?.name ?? `应用 #${value}`),
    },
    {
      title: '商户配置',
      dataIndex: 'channelConfigId',
      width: 220,
      render: (value: number) => renderEllipsis(channelConfigById.get(value)?.name ?? `配置 #${value}`),
    },
    { title: '币种', dataIndex: 'currency', width: 80 },
    createdAtColumn as ColumnProps<PaymentSettlementItem>,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={<FilterSelect placeholder="全部渠道" items={channelOptions} {...bind('channel')} />}
        filters={<StatusSelect items={PAYMENT_SETTLEMENT_STATUS_OPTIONS} {...bind('status')} />}
        onSearch={handleSearch}
        onReset={handleReset}
        create={
          hasPermission('payment:settlement:generate') ? (
            <Button type="primary" icon={<Plus size={14} />} onClick={openGenerate}>
              生成结算
            </Button>
          ) : null
        }
        filterTitle="结算批次筛选"
      />

      <ConfigurableTable<PaymentSettlementBatch>
        columns={columns}
        empty="暂无数据"
        onChange={(change) => changeSort(change, resetPage)}
        {...listTableProps(listQuery, { pagination: buildPagination })}
      />

      <EditFormModal modal={generateModal} title="生成结算批次" width={520}>
        <PaymentAppField
          optionList={appOptions}
          loading={appsFetching}
          requiredMessage="请选择启用的支付应用"
          onChange={(appId) => {
            setSelectedAppId(appId);
            generateModal.formApi.current?.setValue('channelConfigId', undefined);
          }}
        />
        <PaymentMerchantConfigField optionList={merchantConfigOptions} loading={channelConfigsQuery.isFetching} />
        <PaymentCurrencyField />
        <Form.DatePicker
          field="period"
          label="账期"
          type="dateRange"
          style={{ width: '100%' }}
          rules={[
            { required: true, message: '请选择账期' },
            {
              validator: (_rule: unknown, value: unknown) => {
                if (!Array.isArray(value) || value.length !== 2) return false;
                const [start, end] = value as [Date, Date];
                return start <= end;
              },
              message: '账期开始不能晚于结束',
            },
          ]}
        />
        <Form.TextArea field="remark" label="备注" autosize rows={1} placeholder="可选" />
        <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginLeft: 90 }}>
          将聚合该渠道账期内成功订单，净额 = 收款 - 手续费 - 退款 - 分账
        </Typography.Text>
      </EditFormModal>

      <SideSheet
        title={`结算资金明细${detailBatch ? `（${detailBatch.batchNo}）` : ''}`}
        visible={!!detailBatch}
        onCancel={closeBatchDetail}
        width={860}
        closeOnEsc
      >
        {detailBatch && (
          <>
            <div
              className="auto-grid"
              style={{ ['--auto-grid-min']: '180px', ['--auto-grid-cols']: 3, marginBottom: 16 } as CSSProperties}
            >
              <Typography.Text>
                应用：{appById.get(detailBatch.appId)?.name ?? `应用 #${detailBatch.appId}`}
              </Typography.Text>
              <Typography.Text>
                商户配置：
                {channelConfigById.get(detailBatch.channelConfigId)?.name ?? `配置 #${detailBatch.channelConfigId}`}
              </Typography.Text>
              <Typography.Text strong>批次净额：{yuan(detailBatch.netAmount)}</Typography.Text>
              <Typography.Text>银行已到账：{yuan(detailBatch.receivedAmount)}</Typography.Text>
              <Typography.Text>剩余待到账：{yuan(detailBatch.netAmount - detailBatch.receivedAmount)}</Typography.Text>
            </div>
            <Spin spinning={itemsQuery.isFetching}>
              <ConfigurableTable
                columns={itemColumns}
                {...listTableProps(itemsQuery, { empty: '暂无已认领资金明细' })}
              />
            </Spin>
            <EntityContextView entityType="payment.settlement-batch" entityKey={String(detailBatch.id)} />
          </>
        )}
      </SideSheet>

      <EditFormModal modal={settleModal} title="核验渠道出款" width={580}>
        <Form.Slot label="批次号">{settleModal.editing?.batchNo ?? EMPTY_PLACEHOLDER}</Form.Slot>
        <Form.Slot label="结算净额">
          {settleModal.editing ? yuan(settleModal.editing.netAmount) : EMPTY_PLACEHOLDER}
        </Form.Slot>
        <Form.Select
          field="entryId"
          label="渠道出款流水"
          placeholder="选择已校验的渠道账单流水"
          loading={evidence.isFetching}
          optionList={(evidence.data ?? []).map((row) => ({
            value: row.entryId,
            label: `${row.reference} · ${row.billDate} · ${formatMinorAmount(row.amount, 'CNY')}`,
          }))}
          rules={[{ required: true, message: '请选择出款凭证' }]}
          style={{ width: '100%' }}
          filter
        />
      </EditFormModal>

      <EditFormModal
        modal={failModal}
        title="标记结算失败"
        width={520}
        okButtonProps={{ ...failModal.modalProps.okButtonProps, type: 'danger', theme: 'solid' }}
      >
        <Form.Slot label="批次号">{failModal.editing?.batchNo ?? EMPTY_PLACEHOLDER}</Form.Slot>
        <Form.TextArea
          field="reference"
          label="失败原因"
          autosize
          rows={3}
          maxCount={512}
          placeholder="请填写失败阶段、渠道返回和后续处理建议"
          rules={[
            { required: true, message: '请填写失败原因' },
            {
              validator: (_rule: unknown, value: unknown) => Boolean(String(value ?? '').trim()),
              message: '失败原因不能只包含空格',
            },
          ]}
        />
      </EditFormModal>
    </div>
  );
}
