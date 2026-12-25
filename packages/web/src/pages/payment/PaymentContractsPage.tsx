import { useMemo, useRef, useState } from 'react';
import { formatYuan } from '@/utils/payment';
import { Banner, Col, Form, Modal, Row, Tag, Toast } from '@douyinfe/semi-ui';
import { Tabs, TabPane } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import ExportButton from '@/components/ExportButton';
import {
  EMPTY_PLACEHOLDER,
  copyableNoColumn,
  createdAtColumn,
  dateTimeColumn,
  enabledStatusColumn,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  paymentContractKeys,
  useAllDeductPlans,
  useCreatePaymentContract,
  useDeductPaymentContract,
  useDeductPlanList,
  useDeleteDeductPlan,
  usePausePaymentContract,
  usePaymentContractList,
  useResumePaymentContract,
  useRecoverPaymentContract,
  useSaveDeductPlan,
  useTerminatePaymentContract,
} from '@/hooks/queries/payment-contracts';
import { enumValueOf } from '@zenith/shared/core';
import {
  PAYMENT_CHANNELS,
  PAYMENT_CONTRACT_STATUS_LABELS,
  PAYMENT_CONTRACT_STATUSES,
  PAYMENT_DEDUCT_METHODS,
  PAYMENT_DEDUCT_PERIOD_LABELS,
  PAYMENT_DEDUCT_PERIOD_OPTIONS,
  PAYMENT_CONTRACT_STATUS_OPTIONS,
  PAYMENT_CHANNEL_OPTIONS,
  paymentContractSortFields,
  paymentSigningContract,
} from '@zenith/shared/payment';
import { useRecoverableCommand } from '@/hooks/queries/commands';
import type {
  CreatePaymentContractInput,
  CreatePaymentDeductPlanInput,
  PaymentChannel,
  PaymentContract,
  PaymentContractSignResult,
  PaymentContractStatus,
  PaymentDeductMethod,
  PaymentDeductPeriod,
  PaymentDeductPlan,
} from '@zenith/shared/payment';
import { CreateButton } from '@/components/toolbar-controls';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { PaymentChannelTag, paymentMoneyColumn } from './payment-display';
import { useAppPaymentMethodOptions, useEnabledPaymentAppLookup } from './payment-app-options';
import { PaymentAppField, PaymentAppFilterSelect, PaymentCurrencyField } from './payment-form-fields';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { optionalNumberField, usePageSearchValue } from '@/lib/page-search';
import { compactParams } from '@/lib/query';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';
import { PaymentCapabilityNotice } from './PaymentCapabilityNotice';
const yuan = formatYuan;
const CONTRACT_STATUS_COLOR = {
  pending: 'grey',
  unknown: 'orange',
  signed: 'green',
  paused: 'orange',
  terminated: 'red',
  failed: 'red',
} as const satisfies Record<PaymentContractStatus, string>;
const contractStatusOptions = PAYMENT_CONTRACT_STATUS_OPTIONS;
const channelOptions = PAYMENT_CHANNEL_OPTIONS;

interface PlanFormValues {
  name: string;
  period: PaymentDeductPeriod;
  customDays?: number;
  amountYuan: number;
  maxRetries: number;
  status?: 'enabled' | 'disabled';
  remark?: string;
}
type PlanPayload = Partial<CreatePaymentDeductPlanInput>;
interface ContractFormValues {
  applicationId: number;
  planId: number;
  payMethod: PaymentDeductMethod;
  currency: 'CNY';
  signerAccount: string;
  signerName?: string;
  remark?: string;
  firstDeductNow?: boolean;
}

function describePlanPeriod(p: Pick<PaymentDeductPlan, 'period' | 'customDays'>): string {
  return p.period === 'custom' ? `每 ${p.customDays ?? EMPTY_PLACEHOLDER} 天` : PAYMENT_DEDUCT_PERIOD_LABELS[p.period];
}

interface SearchParams {
  keyword: string;
  status?: string;
  channel?: string;
}
const defaultSearchParams: SearchParams = { keyword: '', status: undefined, channel: undefined };

const paymentAppField = optionalNumberField({ integer: true, positive: true });

export default function PaymentContractsPage() {
  const { hasPermission } = usePermission();
  const canManage = hasPermission('payment:contract:manage');
  const canPlan = hasPermission('payment:contract:plan');
  const latestContractResult = useRef<PaymentContractSignResult | null>(null);
  const [activeTab, setActiveTab] = useUrlTabState(['contracts', 'plans'] as const, 'contracts');

  // ── 签约协议 ──
  const {
    page: cPage,
    pageSize: cPageSize,
    setPage: setCPage,
    buildPagination: buildCPagination,
    bind,
    bindKeyword,
    submittedParams,
    handleSearch,
    handleReset,
  } = useListSearch({ urlKey: 'c', defaults: defaultSearchParams, listKey: paymentContractKeys.lists });

  // ── 扣款计划 ──
  const planSearch = useListSearch<{ keyword: string }>({
    urlKey: 'plan',
    defaults: { keyword: '' },
    listKey: paymentContractKeys.planLists,
  });
  const { page: pPage, pageSize: pPageSize, buildPagination: buildPPagination } = planSearch;
  const [planPeriod, setPlanPeriod] = useState<PaymentDeductPeriod>('monthly');
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null);
  const [contractAppId, setContractAppId] = usePageSearchValue('c.applicationId', paymentAppField, {
    resetListPages: 'c',
  });

  const {
    apps: paymentApps,
    appById,
    appOptions,
    isFetching: appsFetching,
    refetch: refetchApps,
  } = useEnabledPaymentAppLookup();
  const effectiveContractAppId = contractAppId ?? paymentApps[0]?.id;

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useMemo(
    () => ({
      applicationId: effectiveContractAppId ?? 0,
      ...compactParams({
        keyword: submittedParams.keyword,
        status: enumValueOf(PAYMENT_CONTRACT_STATUSES, submittedParams.status),
        channel: enumValueOf(PAYMENT_CHANNELS, submittedParams.channel),
      }),
    }),
    [submittedParams, effectiveContractAppId],
  );
  const { sort, sortColumn, changeSort } = useServerTableSort(paymentContractSortFields, { urlKey: 'c' });
  const contractQuery = usePaymentContractList(
    {
      page: cPage,
      pageSize: cPageSize,
      ...filterQuery,
      ...sort,
    },
    effectiveContractAppId != null,
  );
  // 未选中 / 暂无支付应用时，刷新或查询退回刷新应用列表，避免向契约接口发送 applicationId=0
  const refreshContractList = () => {
    if (effectiveContractAppId != null) void contractQuery.refetch();
    else void refetchApps();
  };
  const handleContractSearch = () => {
    if (effectiveContractAppId != null) handleSearch();
    else void refetchApps();
  };
  const handleContractReset = () => {
    handleReset();
    if (effectiveContractAppId == null) void refetchApps();
  };
  // 已提交筛选 → 契约查询参数：只映射一次
  const planFilterQuery = useFilterQuery({
    keyword: planSearch.submittedParams.keyword,
  });
  const planQuery = useDeductPlanList({
    page: pPage,
    pageSize: pPageSize,
    ...planFilterQuery,
  });
  const allPlansQuery = useAllDeductPlans();
  const allPlans = allPlansQuery.data ?? [];
  const selectedContractApp = selectedAppId == null ? undefined : appById.get(selectedAppId);
  const {
    options: deductMethodOptions,
    canReadCapabilities,
    capabilitiesQuery,
  } = useAppPaymentMethodOptions(selectedContractApp, PAYMENT_DEDUCT_METHODS, { operation: 'contract.sign' });
  const noDeductCapability =
    selectedAppId != null &&
    !capabilitiesQuery.isFetching &&
    !capabilitiesQuery.isError &&
    deductMethodOptions.length === 0;

  const createContractMutation = useCreatePaymentContract();
  const terminateMutation = useTerminatePaymentContract();
  const pauseMutation = usePausePaymentContract();
  const resumeMutation = useResumePaymentContract();
  const deductMutation = useDeductPaymentContract();
  const recoverMutation = useRecoverPaymentContract();
  useRecoverableCommand(paymentSigningContract.createContract);
  useRecoverableCommand(paymentSigningContract.terminateContract);
  useRecoverableCommand(paymentSigningContract.deductContract);
  useRecoverableCommand(paymentSigningContract.recoverContract);
  const planSaveMutation = useSaveDeductPlan();
  const deletePlanMutation = useDeleteDeductPlan();

  const contractSaveMutation = {
    mutateAsync: async ({ values }: { id?: number; values: CreatePaymentContractInput }) => {
      const res = await createContractMutation.mutateAsync({ body: values });
      latestContractResult.current = res;
      setContractAppId(res.contract.appId);
      return res.contract;
    },
    isPending: createContractMutation.isPending,
  };
  const signModal = useEditModal<PaymentContract, ContractFormValues, CreatePaymentContractInput>({
    save: contractSaveMutation,
    defaults: { firstDeductNow: true },
    beforeSave: (values) => ({
      applicationId: values.applicationId,
      planId: values.planId,
      payMethod: values.payMethod,
      currency: values.currency,
      signerAccount: values.signerAccount,
      signerName: values.signerName || undefined,
      remark: values.remark || undefined,
      firstDeductNow: values.firstDeductNow ?? true,
    }),
    successMessage: () => {
      const firstDeduct = latestContractResult.current?.firstDeduct;
      if (firstDeduct?.deductStatus === 'success') return '签约成功，首期扣款已完成';
      if (firstDeduct?.deductStatus === 'failed')
        return `签约成功，但首期扣款失败：${firstDeduct.failReason ?? '未知原因'}`;
      return '签约成功';
    },
    labelWidth: 110,
  });

  // ── 协议操作 ──

  async function handleTerminate(record: PaymentContract) {
    await terminateMutation.mutateAsync({ params: { id: record.id }, query: { applicationId: record.appId } });
    Toast.success('已解约');
  }

  async function handlePause(record: PaymentContract) {
    await pauseMutation.mutateAsync({ params: { id: record.id }, query: { applicationId: record.appId } });
    Toast.success('已暂停扣款');
  }

  async function handleResume(record: PaymentContract) {
    await resumeMutation.mutateAsync({ params: { id: record.id }, query: { applicationId: record.appId } });
    Toast.success('已恢复，将尽快执行补扣');
  }

  async function handleDeduct(record: PaymentContract) {
    const res = await deductMutation.mutateAsync({ params: { id: record.id }, query: { applicationId: record.appId } });
    if (res.deductStatus === 'success') Toast.success(`扣款成功（订单 ${res.orderNo}）`);
    else if (res.deductStatus === 'processing') Toast.info('渠道受理中，稍后自动同步结果');
    else Toast.error(`扣款失败：${res.failReason ?? '未知原因'}`);
  }

  async function handleRecover(record: PaymentContract) {
    const result = await recoverMutation.mutateAsync({
      params: { id: record.id },
      query: { applicationId: record.appId },
    });
    Toast.info(`查询完成：${PAYMENT_CONTRACT_STATUS_LABELS[result.status]}`);
  }

  const planModal = useEditModal<PaymentDeductPlan, PlanFormValues, PlanPayload>({
    entityName: '扣款计划',
    save: planSaveMutation,
    defaults: { name: '', period: 'monthly', amountYuan: 15, maxRetries: 3, status: 'enabled' },
    toValues: (plan) => ({
      name: plan.name,
      period: plan.period,
      customDays: plan.customDays ?? undefined,
      amountYuan: plan.amount / 100,
      maxRetries: plan.maxRetries,
      status: plan.status,
      remark: plan.remark ?? '',
    }),
    beforeSave: (values) => ({
      name: values.name,
      period: values.period,
      customDays: values.period === 'custom' ? (values.customDays ?? null) : null,
      amount: Math.round(values.amountYuan * 100),
      maxRetries: values.maxRetries,
      status: values.status,
      remark: values.remark || undefined,
    }),
    labelWidth: 110,
  });

  // ── 计划操作 ──
  function openCreatePlan() {
    setPlanPeriod('monthly');
    planModal.openCreate();
  }
  function openEditPlan(p: PaymentDeductPlan) {
    setPlanPeriod(p.period);
    planModal.openEdit(p);
  }

  // ── 列定义 ──
  const contractColumns: ColumnProps<PaymentContract>[] = [
    copyableNoColumn('协议号', 'contractNo'),
    {
      title: '支付应用',
      dataIndex: 'appId',
      width: 200,
      render: (value: number) => renderEllipsis(appById.get(value)?.name ?? `应用 #${value}`),
    },
    {
      title: '渠道',
      dataIndex: 'channel',
      width: 90,
      render: (v: PaymentChannel) => <PaymentChannelTag channel={v} textOnly />,
    },
    {
      title: '扣款计划',
      dataIndex: 'planName',
      minWidth: 200,
      render: (v: string | null, r) =>
        renderEllipsis(
          v
            ? `${v}（${r.planPeriod ? describePlanPeriod({ period: r.planPeriod, customDays: r.planCustomDays ?? null }) : EMPTY_PLACEHOLDER}）`
            : null,
        ),
    },
    { ...paymentMoneyColumn<PaymentContract>('每期金额', 'planAmount'), width: 100 },
    { title: '签约账号', dataIndex: 'signerAccount', width: 160, render: renderEllipsis },
    { title: '业务', dataIndex: 'bizType', width: 140, render: (v: string, r) => renderEllipsis(`${v}:${r.bizId}`) },
    { title: '已扣期数', dataIndex: 'totalDeductCount', width: 90, align: 'right', ...sortColumn('totalDeductCount') },
    {
      title: '连续失败',
      dataIndex: 'failCount',
      width: 90,
      align: 'right',
      ...sortColumn('failCount'),
      render: (v: number) => (v > 0 ? <Tag color="red">{v} 次</Tag> : '0'),
    },
    {
      title: '币种/版本',
      width: 100,
      render: (_: unknown, record: PaymentContract) => `${record.currency} · v${record.version}`,
    },
    { ...dateTimeColumn('下次扣款', 'nextDeductAt'), ...sortColumn('nextDeductAt') },
    { ...dateTimeColumn('上次扣款', 'lastDeductAt'), ...sortColumn('lastDeductAt') },
    { ...(createdAtColumn as ColumnProps<PaymentContract>), ...sortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      fixed: 'right',
      render: (v: PaymentContractStatus) => (
        <Tag color={CONTRACT_STATUS_COLOR[v]}>{PAYMENT_CONTRACT_STATUS_LABELS[v]}</Tag>
      ),
    },
    createOperationColumn<PaymentContract>({
      width: 210,
      actions: (r) =>
        canManage
          ? [
              ...(r.status === 'signed'
                ? [
                    {
                      key: 'deduct',
                      label: '补扣',
                      onClick: () => {
                        Modal.confirm({
                          title: '立即执行一期扣款？',
                          content: `将按计划金额 ${r.planAmount != null ? yuan(r.planAmount) : ''} 发起代扣`,
                          onOk: () => handleDeduct(r),
                        });
                      },
                    },
                    {
                      key: 'pause',
                      label: '暂停',
                      onClick: () => {
                        Modal.confirm({
                          title: '暂停自动扣款？',
                          content: '暂停后可随时恢复',
                          onOk: () => handlePause(r),
                        });
                      },
                    },
                  ]
                : []),
              ...(r.status === 'paused'
                ? [
                    {
                      key: 'resume',
                      label: '恢复',
                      onClick: () => {
                        Modal.confirm({
                          title: '恢复自动扣款？',
                          content: '恢复后将尽快执行补扣',
                          onOk: () => handleResume(r),
                        });
                      },
                    },
                  ]
                : []),
              ...(r.status === 'signed' || r.status === 'paused'
                ? [
                    {
                      key: 'terminate',
                      label: '解约',
                      danger: true,
                      onClick: () => {
                        Modal.confirm({
                          title: '确定要解约吗？',
                          content: '解约后停止扣款，且不可恢复',
                          onOk: () => handleTerminate(r),
                        });
                      },
                    },
                  ]
                : []),
              ...(r.status === 'pending' || r.status === 'unknown'
                ? [
                    {
                      key: 'recover',
                      label: '查单恢复',
                      loading: recoverMutation.isPending && recoverMutation.variables?.params.id === r.id,
                      onClick: () => {
                        void handleRecover(r);
                      },
                    },
                  ]
                : []),
            ]
          : [],
    }),
  ];

  const planColumns: ColumnProps<PaymentDeductPlan>[] = [
    { title: '计划名称', dataIndex: 'name', minWidth: 200, render: renderEllipsis },
    { title: '扣款周期', dataIndex: 'period', width: 120, render: (_: unknown, p) => describePlanPeriod(p) },
    { ...paymentMoneyColumn<PaymentDeductPlan>('每期金额', 'amount'), width: 110 },
    { title: '重试上限', dataIndex: 'maxRetries', width: 100 },
    {
      title: '签约数',
      dataIndex: 'contractCount',
      width: 90,
      align: 'right',
      render: (v: number | undefined) => v ?? 0,
    },
    { title: '备注', dataIndex: 'remark', width: 200, render: renderEllipsis },
    createdAtColumn as ColumnProps<PaymentDeductPlan>,
    enabledStatusColumn<PaymentDeductPlan>(),
    createOperationColumn<PaymentDeductPlan>({
      width: 150,
      actions: (p) =>
        canPlan
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => openEditPlan(p),
              },
              // oxlint-disable-next-line eslint-js/no-restricted-syntax -- 按权限条件拼装的动作数组，保留 createOperationColumn
              deleteAction({
                title: '确定要删除吗？',
                content: '仅无签约协议引用的计划可删除',
                run: () => deletePlanMutation.mutateAsync({ params: { id: p.id } }),
                successMessage: '删除成功',
              }),
            ]
          : [],
    }),
  ];

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as 'contracts' | 'plans')}
        type="line"
        lazyRender
        keepDOM={false}
      >
        <TabPane tab="签约协议" itemKey="contracts">
          <ListSearchToolbar
            keyword={
              <KeywordInput
                placeholder="协议号/签约账号/业务ID..."
                {...bindKeyword('keyword')}
                onSearch={handleContractSearch}
              />
            }
            filters={
              <>
                <PaymentAppFilterSelect
                  value={effectiveContractAppId}
                  onChange={(appId) => setContractAppId(appId ?? undefined)}
                  optionList={appOptions}
                  loading={appsFetching}
                />
                <StatusSelect items={contractStatusOptions} {...bind('status')} />
                <FilterSelect placeholder="全部渠道" items={channelOptions} {...bind('channel')} />
              </>
            }
            onSearch={handleContractSearch}
            onReset={handleContractReset}
            create={
              canManage ? (
                <CreateButton
                  onClick={() => {
                    setSelectedAppId(null);
                    signModal.openCreate();
                  }}
                >
                  新增签约
                </CreateButton>
              ) : null
            }
            actions={
              effectiveContractAppId != null ? <ExportButton entity="payment.contracts" query={filterQuery} /> : null
            }
            filterTitle="签约协议筛选"
          />
          {!appsFetching && paymentApps.length === 0 && (
            <Banner
              type="warning"
              closeIcon={null}
              style={{ marginTop: 12, marginBottom: 12 }}
              description="暂无可用支付应用，请先在「支付中心 → 支付应用」中启用应用后再查询签约协议。"
            />
          )}
          <ConfigurableTable
            columns={contractColumns}
            onChange={(change) => changeSort(change, () => setCPage(1))}
            {...listTableProps(contractQuery, {
              pagination: buildCPagination,
              empty: effectiveContractAppId != null ? '暂无数据' : '请先选择支付应用',
            })}
            loading={appsFetching || contractQuery.isFetching}
            onRefresh={refreshContractList}
            refreshLoading={appsFetching || contractQuery.isFetching}
          />
        </TabPane>
        <TabPane tab="扣款计划" itemKey="plans">
          <ListSearchToolbar
            keyword={<KeywordInput placeholder="计划名称..." {...planSearch.bindKeyword('keyword')} width={200} />}
            onSearch={planSearch.handleSearch}
            onReset={planSearch.handleReset}
            create={canPlan ? <CreateButton onClick={openCreatePlan} /> : null}
          />
          <ConfigurableTable
            columns={planColumns}
            {...listTableProps(planQuery, { pagination: buildPPagination, empty: '暂无数据' })}
          />
        </TabPane>
      </Tabs>

      <EditFormModal modal={planModal} width={660}>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input
              field="name"
              label="计划名称"
              placeholder="如：连续包月 VIP"
              rules={[{ required: true, message: '计划名称不能为空' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Select
              field="period"
              label="扣款周期"
              style={{ width: '100%' }}
              optionList={PAYMENT_DEDUCT_PERIOD_OPTIONS}
              onChange={(v) => setPlanPeriod(v as PaymentDeductPeriod)}
              rules={[{ required: true, message: '请选择周期' }]}
            />
          </Col>
        </Row>
        {planPeriod === 'custom' && (
          <Row gutter={16}>
            <Col span={12}>
              <Form.InputNumber
                field="customDays"
                label="周期天数"
                min={1}
                max={3650}
                style={{ width: '100%' }}
                rules={[{ required: true, message: '自定义周期必须填写天数' }]}
              />
            </Col>
          </Row>
        )}
        <Row gutter={16}>
          <Col span={12}>
            <Form.InputNumber
              field="amountYuan"
              label="每期金额(元)"
              min={0.01}
              step={0.01}
              precision={2}
              style={{ width: '100%' }}
              rules={[{ required: true, message: '每期金额不能为空' }]}
            />
          </Col>
          <Col span={12}>
            <Form.InputNumber
              field="maxRetries"
              label="失败重试上限"
              min={0}
              max={10}
              style={{ width: '100%' }}
              extraText="连续扣款失败达到上限后协议自动暂停"
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="status"
              label="状态"
              style={{ width: '100%' }}
              optionList={[
                { value: 'enabled', label: '启用' },
                { value: 'disabled', label: '停用' },
              ]}
            />
          </Col>
        </Row>
        <Form.TextArea field="remark" label="备注" autosize rows={1} placeholder="可选" />
      </EditFormModal>

      <EditFormModal
        modal={signModal}
        title="新增签约（演示/测试）"
        width={660}
        okButtonProps={{
          ...(signModal.modalProps.okButtonProps ?? {}),
          disabled: noDeductCapability || signModal.modalProps.okButtonProps?.disabled,
        }}
        formProps={{ initValues: { ...signModal.formProps.initValues, currency: 'CNY' } }}
      >
        <Row gutter={16}>
          <Col span={12}>
            <PaymentAppField
              optionList={appOptions}
              loading={appsFetching}
              onChange={(appId) => {
                setSelectedAppId(appId);
                signModal.formApi.current?.setValue('payMethod', undefined);
              }}
            />
          </Col>
          <Col span={12}>
            <Form.Select
              field="planId"
              label="扣款计划"
              style={{ width: '100%' }}
              rules={[{ required: true, message: '请选择扣款计划' }]}
              optionList={allPlans.map((p) => ({
                value: p.id,
                label: `${p.name}（${describePlanPeriod(p)} ${yuan(p.amount)}）`,
              }))}
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="payMethod"
              label="代扣方式"
              style={{ width: '100%' }}
              optionList={deductMethodOptions}
              loading={canReadCapabilities && capabilitiesQuery.isFetching}
              disabled={
                selectedAppId == null ||
                (canReadCapabilities && capabilitiesQuery.isFetching) ||
                deductMethodOptions.length === 0
              }
              placeholder={
                selectedAppId == null
                  ? '请先选择支付应用'
                  : deductMethodOptions.length === 0
                    ? '该应用暂无可用代扣方式'
                    : '请选择代扣方式'
              }
              rules={[{ required: true, message: '请选择代扣方式' }]}
            />
          </Col>
          <Col span={12}>
            <PaymentCurrencyField disabled />
          </Col>
        </Row>
        {selectedAppId != null && capabilitiesQuery.isError && (
          <Banner
            type="warning"
            closeIcon={null}
            style={{ marginBottom: 16 }}
            description="实时支付能力加载失败，提交时仍会由服务端校验。"
          />
        )}
        <PaymentCapabilityNotice
          visible={noDeductCapability}
          operationLabel="代扣"
          capabilities={capabilitiesQuery.data}
        />
        {/* 签约账号 / 签约人独占整行：半列宽度装不下占位文案，placeholder 被截断 */}
        <Form.Input
          field="signerAccount"
          label="签约账号"
          placeholder="微信 openid / 支付宝账号"
          rules={[{ required: true, message: '签约账号不能为空' }]}
        />
        <Form.Input field="signerName" label="签约人" placeholder="可选" />
        <Form.Switch
          field="firstDeductNow"
          label="立即首扣"
          extraText="签约成功后立即执行首期扣款（沙箱渠道即时成功）"
        />
        <Form.TextArea field="remark" label="备注" autosize rows={1} placeholder="可选" />
      </EditFormModal>
    </div>
  );
}
