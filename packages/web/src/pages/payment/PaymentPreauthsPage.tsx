import { useState, useRef } from 'react';
import { formatYuan } from '@/utils/payment';
import { Banner, Button, Col, Form, Input, Modal, Row, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Plus } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { AppModal } from '@/components/AppModal';
import { EditFormModal } from '@/components/EditFormModal';
import {
  copyableNoColumn,
  createdAtColumn,
  dateTimeColumn,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  paymentPreauthKeys,
  useCapturePaymentPreauth,
  useCreatePaymentPreauth,
  usePaymentPreauthList,
  useRecoverPaymentPreauth,
  useReleasePaymentPreauth,
} from '@/hooks/queries/payment-preauths';
import { enumValueOf } from '@zenith/shared/core';
import {
  PAYMENT_CHANNELS,
  PAYMENT_PREAUTH_METHOD_LABELS,
  PAYMENT_PREAUTH_METHODS,
  PAYMENT_PREAUTH_STATUS_LABELS,
  PAYMENT_PREAUTH_STATUS_OPTIONS,
  PAYMENT_PREAUTH_STATUSES,
  PAYMENT_CHANNEL_OPTIONS,
  paymentPreauthContract,
} from '@zenith/shared/payment';
import { useRecoverableCommand } from '@/hooks/queries/commands';
import { paymentPreauthSortFields } from '@zenith/shared/payment';
import type {
  CreatePaymentPreauthInput,
  PaymentChannel,
  PaymentPreauth,
  PaymentPreauthMethod,
  PaymentPreauthStatus,
} from '@zenith/shared/payment';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { listTableProps, ListSearchToolbar } from '@/components/list-page';
import { PaymentChannelTag, paymentMoneyColumn } from './payment-display';
import { useAppPaymentMethodOptions, useEnabledPaymentAppLookup } from './payment-app-options';
import { PaymentAppField, PaymentAppFilterSelect, PaymentCurrencyField } from './payment-form-fields';
import { PaymentCapabilityNotice } from './PaymentCapabilityNotice';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { abortSubmit } from '@/lib/abort-submit';

const yuan = formatYuan;
const STATUS_COLOR = {
  pending: 'grey',
  unknown: 'orange',
  frozen: 'blue',
  captured: 'green',
  released: 'teal',
  failed: 'red',
} as const satisfies Record<PaymentPreauthStatus, string>;
const channelOptions = PAYMENT_CHANNEL_OPTIONS;

interface PreauthFormValues {
  applicationId: number;
  payMethod: PaymentPreauthMethod;
  currency: 'CNY';
  payerAccount: string;
  subject: string;
  amountYuan: number;
  bizType?: string;
  bizId: string;
  remark?: string;
}

interface SearchParams {
  keyword: string;
  status?: string;
  channel?: string;
}
const defaultSearchParams: SearchParams = { keyword: '', status: undefined, channel: '' };

export default function PaymentPreauthsPage() {
  const { hasPermission } = usePermission();
  const canManage = hasPermission('payment:preauth:manage');
  const latestCreateResult = useRef<PaymentPreauth | null>(null);
  const {
    page,
    pageSize,
    setPage,
    resetPage,
    buildPagination,
    bind,
    bindKeyword,
    submittedParams,
    handleSearch,
    handleReset,
  } = useListSearch({ urlKey: 'list', defaults: defaultSearchParams, listKey: paymentPreauthKeys.lists });
  const [captureTarget, setCaptureTarget] = useState<PaymentPreauth | null>(null);
  const [captureAmountYuan, setCaptureAmountYuan] = useState('');
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null);
  const [preauthAppId, setPreauthAppId] = useState<number | null>(null);

  const {
    apps: paymentApps,
    appById,
    appOptions,
    isFetching: appsFetching,
    refetch: refetchApps,
  } = useEnabledPaymentAppLookup();
  const effectivePreauthAppId = preauthAppId ?? paymentApps[0]?.id;

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    status: enumValueOf(PAYMENT_PREAUTH_STATUSES, submittedParams.status),
    channel: enumValueOf(PAYMENT_CHANNELS, submittedParams.channel),
  });
  const { sort, sortColumn, changeSort } = useServerTableSort(paymentPreauthSortFields, { urlKey: 'list' });
  const listQuery = usePaymentPreauthList(
    {
      ...sort,
      applicationId: effectivePreauthAppId ?? 0,
      page,
      pageSize,
      ...filterQuery,
    },
    effectivePreauthAppId != null,
  );
  // 未选中 / 暂无支付应用时，刷新或查询退回刷新应用列表，避免向预授权接口发送 applicationId=0
  const refreshPreauthList = () => {
    if (effectivePreauthAppId != null) void listQuery.refetch();
    else void refetchApps();
  };
  const handlePreauthSearch = () => {
    if (effectivePreauthAppId != null) handleSearch();
    else void refetchApps();
  };
  const handlePreauthReset = () => {
    handleReset();
    if (effectivePreauthAppId == null) void refetchApps();
  };
  const selectedPaymentApp = selectedAppId == null ? null : appById.get(selectedAppId);
  const {
    options: preauthMethodOptions,
    canReadCapabilities,
    capabilitiesQuery,
  } = useAppPaymentMethodOptions(selectedPaymentApp, PAYMENT_PREAUTH_METHODS, {
    operation: 'preauth.freeze',
    labels: PAYMENT_PREAUTH_METHOD_LABELS,
  });
  const createMutation = useCreatePaymentPreauth();
  const captureMutation = useCapturePaymentPreauth();
  const releaseMutation = useReleasePaymentPreauth();
  const recoverMutation = useRecoverPaymentPreauth();
  useRecoverableCommand(paymentPreauthContract.create);
  useRecoverableCommand(paymentPreauthContract.capture);
  useRecoverableCommand(paymentPreauthContract.release);
  useRecoverableCommand(paymentPreauthContract.recover);

  const createSaveMutation = {
    mutateAsync: async ({ values }: { id?: number; values: CreatePaymentPreauthInput }) => {
      const res = await createMutation.mutateAsync({ body: values });
      latestCreateResult.current = res;
      setPreauthAppId(res.appId);
      return res;
    },
    isPending: createMutation.isPending,
  };
  const createModal = useEditModal<PaymentPreauth, PreauthFormValues, CreatePaymentPreauthInput>({
    save: createSaveMutation,
    defaults: { currency: 'CNY' },
    beforeSave: (values) => {
      if (!preauthMethodOptions.some((option) => option.value === values.payMethod)) {
        Toast.error('所选预授权方式当前不可用，请重新选择');
        abortSubmit('validation');
      }
      return {
        applicationId: values.applicationId,
        payMethod: values.payMethod,
        currency: values.currency,
        payerAccount: values.payerAccount,
        subject: values.subject,
        frozenAmount: Math.round(values.amountYuan * 100),
        bizType: values.bizType || undefined,
        bizId: values.bizId,
        remark: values.remark || undefined,
      };
    },
    successMessage: () => {
      const res = latestCreateResult.current;
      if (res?.status === 'frozen') return '冻结成功';
      if (res?.status === 'failed') return `冻结失败：${res.errorMessage ?? '未知原因'}`;
      return '冻结请求已受理';
    },
    labelWidth: 110,
  });

  function openCapture(r: PaymentPreauth) {
    setCaptureAmountYuan('');
    setCaptureTarget(r);
  }

  async function handleCaptureOk() {
    if (!captureTarget) return;
    const amount = captureAmountYuan.trim() ? Math.round(Number(captureAmountYuan) * 100) : undefined;
    if (captureAmountYuan.trim() && (!Number.isFinite(amount) || (amount as number) <= 0)) {
      Toast.warning('转支付金额格式不正确');
      return;
    }
    if (amount != null && amount > captureTarget.frozenAmount) {
      Toast.warning('转支付金额不能超过冻结金额');
      return;
    }
    const res = await captureMutation.mutateAsync({
      params: { id: captureTarget.id },
      query: { applicationId: captureTarget.appId },
      body: { captureAmount: amount },
    });
    Toast.success(`转支付成功（订单 ${res.captureOrderNo}）`);
    setCaptureTarget(null);
  }

  function handleRelease(r: PaymentPreauth) {
    Modal.confirm({
      title: '解冻该预授权？',
      content: `将全额释放冻结资金 ${yuan(r.frozenAmount)}`,
      onOk: async () => {
        await releaseMutation.mutateAsync({ params: { id: r.id }, query: { applicationId: r.appId } });
        Toast.success('已解冻');
      },
    });
  }

  async function handleRecover(record: PaymentPreauth) {
    const result = await recoverMutation.mutateAsync({
      params: { id: record.id },
      query: { applicationId: record.appId },
    });
    Toast.info(`查询完成：${PAYMENT_PREAUTH_STATUS_LABELS[result.status]}`);
  }

  const columns: ColumnProps<PaymentPreauth>[] = [
    copyableNoColumn('预授权单号', 'preauthNo'),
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
    { title: '冻结事由', dataIndex: 'subject', minWidth: 180, render: renderEllipsis },
    { title: '付款人', dataIndex: 'payerAccount', width: 150, render: renderEllipsis },
    { ...paymentMoneyColumn<PaymentPreauth>('冻结金额', 'frozenAmount'), ...sortColumn('frozenAmount'), width: 124 },
    {
      ...paymentMoneyColumn<PaymentPreauth>('转支付金额', 'capturedAmount'),
      ...sortColumn('capturedAmount'),
      width: 110,
    },
    copyableNoColumn('转支付订单', 'captureOrderNo'),
    {
      title: '币种/版本',
      width: 100,
      render: (_: unknown, record: PaymentPreauth) => `${record.currency} · v${record.version}`,
    },
    dateTimeColumn('冻结时间', 'frozenAt'),
    { ...(createdAtColumn as ColumnProps<PaymentPreauth>), ...sortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      fixed: 'right',
      render: (v: PaymentPreauthStatus) => <Tag color={STATUS_COLOR[v]}>{PAYMENT_PREAUTH_STATUS_LABELS[v]}</Tag>,
    },
    createOperationColumn<PaymentPreauth>({
      width: 170,
      actions: (r) =>
        canManage
          ? [
              ...(r.status === 'frozen'
                ? [
                    {
                      key: 'capture',
                      label: '转支付',
                      onClick: () => openCapture(r),
                    },
                    {
                      key: 'release',
                      label: '解冻',
                      danger: true,
                      onClick: () => handleRelease(r),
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

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={
          <KeywordInput
            placeholder="预授权单号/付款人/事由..."
            {...bindKeyword('keyword')}
            onSearch={handlePreauthSearch}
          />
        }
        filters={
          <>
            <PaymentAppFilterSelect
              value={effectivePreauthAppId}
              onChange={(appId) => {
                setPreauthAppId(appId);
                setPage(1);
              }}
              optionList={appOptions}
              loading={appsFetching}
            />
            <StatusSelect items={PAYMENT_PREAUTH_STATUS_OPTIONS} {...bind('status')} />
            <FilterSelect placeholder="全部渠道" items={channelOptions} {...bind('channel')} />
          </>
        }
        onSearch={handlePreauthSearch}
        onReset={handlePreauthReset}
        create={
          canManage ? (
            <Button
              type="primary"
              icon={<Plus size={14} />}
              onClick={() => {
                setSelectedAppId(null);
                createModal.openCreate();
              }}
            >
              发起冻结
            </Button>
          ) : null
        }
        filterTitle="预授权筛选"
      />
      {!appsFetching && paymentApps.length === 0 && (
        <Banner
          type="warning"
          closeIcon={null}
          style={{ marginBottom: 12 }}
          description="暂无可用支付应用，请先在「支付中心 → 支付应用」中启用应用后再查询预授权。"
        />
      )}

      <ConfigurableTable<PaymentPreauth>
        columns={columns}
        onChange={(change) => changeSort(change, resetPage)}
        {...listTableProps(
          { ...listQuery, isFetching: appsFetching || listQuery.isFetching },
          { pagination: buildPagination, empty: effectivePreauthAppId != null ? '暂无数据' : '请先选择支付应用' },
        )}
        onRefresh={refreshPreauthList}
        refreshLoading={appsFetching || listQuery.isFetching}
      />

      <EditFormModal
        modal={createModal}
        title="发起预授权冻结"
        width={660}
        header={
          <Banner
            type="warning"
            closeIcon={null}
            style={{ marginBottom: 16 }}
            description="资金冻结操作（押金场景）：冻结成功计入渠道账户冻结余额，可转支付或解冻；沙箱渠道即时生效。"
          />
        }
      >
        <Row gutter={16}>
          <Col span={12}>
            <PaymentAppField
              optionList={appOptions}
              loading={appsFetching}
              onChange={(appId) => {
                setSelectedAppId(appId);
                createModal.formApi.current?.setValue('payMethod', undefined);
              }}
            />
          </Col>
          <Col span={12}>
            <Form.Select
              field="payMethod"
              label="预授权方式"
              style={{ width: '100%' }}
              optionList={preauthMethodOptions}
              loading={canReadCapabilities && capabilitiesQuery.isFetching}
              disabled={
                selectedAppId == null ||
                (canReadCapabilities && capabilitiesQuery.isFetching) ||
                preauthMethodOptions.length === 0
              }
              rules={[{ required: true, message: '请选择方式' }]}
            />
          </Col>
        </Row>
        {selectedAppId != null && capabilitiesQuery.isError && (
          <Banner
            type="warning"
            closeIcon={null}
            style={{ marginBottom: 16 }}
            description="实时支付能力加载失败，已按当前配置提供可选方式；提交时仍会由服务端校验。"
          />
        )}
        <PaymentCapabilityNotice
          visible={
            selectedAppId != null &&
            !capabilitiesQuery.isFetching &&
            !capabilitiesQuery.isError &&
            preauthMethodOptions.length === 0
          }
          operationLabel="预授权"
          capabilities={capabilitiesQuery.data}
        />
        <Row gutter={16}>
          <Col span={12}>
            <PaymentCurrencyField disabled />
          </Col>
          <Col span={12}>
            <Form.InputNumber
              field="amountYuan"
              label="冻结金额(元)"
              min={0.01}
              step={0.01}
              precision={2}
              style={{ width: '100%' }}
              rules={[{ required: true, message: '请输入冻结金额' }]}
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input
              field="payerAccount"
              label="付款人账号"
              placeholder="微信 openid / 支付宝账号"
              rules={[{ required: true, message: '付款人账号不能为空' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Input
              field="subject"
              label="冻结事由"
              placeholder="如：民宿押金"
              rules={[{ required: true, message: '冻结事由不能为空' }]}
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input field="bizType" label="业务类型" placeholder="可选，默认 admin_preauth" />
          </Col>
          <Col span={12}>
            <Form.Input
              field="bizId"
              label="业务单号"
              placeholder="业务侧唯一单号"
              rules={[{ required: true, message: '请输入业务单号' }]}
            />
          </Col>
        </Row>
        <Form.TextArea field="remark" label="备注" autosize rows={1} placeholder="可选" />
      </EditFormModal>

      <AppModal
        title="预授权转支付"
        visible={captureTarget != null}
        onOk={handleCaptureOk}
        onCancel={() => setCaptureTarget(null)}
        okButtonProps={{ loading: captureMutation.isPending }}
        width={460}
        closeOnEsc
      >
        {captureTarget && (
          <>
            <Typography.Paragraph style={{ marginBottom: 12 }}>
              冻结金额 <strong>{yuan(captureTarget.frozenAmount)}</strong>
              ，转支付后剩余部分自动解冻，并生成正式交易订单。
            </Typography.Paragraph>
            <Input
              placeholder={`转支付金额(元)，留空 = 全额 ${(captureTarget.frozenAmount / 100).toFixed(2)}`}
              value={captureAmountYuan}
              onChange={setCaptureAmountYuan}
            />
          </>
        )}
      </AppModal>
    </div>
  );
}
