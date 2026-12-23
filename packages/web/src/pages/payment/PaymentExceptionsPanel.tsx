import { useState } from 'react';
import { Empty, Form, SideSheet, Tag, Timeline } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { ListSearchToolbar } from '@/components/list-page';
import { DateRangeFilter, FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { useListPage } from '@/hooks/useListPage';
import { enumValueOf } from '@zenith/shared/core';
import {
  PAYMENT_CHANNEL_LABELS,
  PAYMENT_EXCEPTION_STATUSES,
  PAYMENT_EXCEPTION_STATUS_LABELS,
  PAYMENT_EXCEPTION_STATUS_OPTIONS,
  PAYMENT_EXCEPTION_TYPES,
  paymentExceptionSortFields,
  PAYMENT_EXCEPTION_ACTION_LABELS,
  PAYMENT_EXCEPTION_ACTION_OPTIONS,
  paymentOpsContract,
  PAYMENT_EXCEPTION_TYPE_LABELS,
  PAYMENT_EXCEPTION_TYPE_OPTIONS,
  type PaymentException,
} from '@zenith/shared/payment';
import { dateTimeColumn, renderEllipsis, useServerTableSort } from '@/utils/table-columns';
import { formatYuan } from '@/utils/payment';
import {
  paymentEventKeys,
  useHandlePaymentException,
  usePaymentExceptionActions,
  usePaymentExceptionList,
} from '@/hooks/queries/payment-events';
import { formatDateTimeRangeForApi } from '@/utils/date';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { EditFormModal } from '@/components/EditFormModal';
import { toUserOptions, useAllUsers } from '@/hooks/queries/users';
import { abortSubmit } from '@/lib/abort-submit';
import type { BodyOf } from '@zenith/shared/core';

interface SearchParams {
  keyword: string;
  status?: string;
  type?: string;
  timeRange: [Date, Date] | null;
}

const defaultSearch: SearchParams = { keyword: '', status: undefined, type: undefined, timeRange: null };

const STATUS_COLOR = { open: 'orange', suspended: 'blue', resolved: 'green', ignored: 'grey' } as const;
type ExceptionInput = BodyOf<typeof paymentOpsContract.handleException>;
type ExceptionForm = Omit<ExceptionInput, 'dueAt'> & { dueAt?: Date };

export default function PaymentExceptionsPanel() {
  const { sort, sortColumn, changeSort } = useServerTableSort(paymentExceptionSortFields, {
    urlKey: 'paymentExceptions',
  });
  const { bind, bindKeyword, handleSearch, handleReset, setPage, tableProps } = useListPage({
    urlKey: 'paymentExceptions',
    defaults: defaultSearch,
    listKey: paymentEventKeys.exceptionLists,
    useList: usePaymentExceptionList,
    extraQuery: sort,
    toQuery: (s) => ({
      keyword: s.keyword,
      status: enumValueOf(PAYMENT_EXCEPTION_STATUSES, s.status),
      type: enumValueOf(PAYMENT_EXCEPTION_TYPES, s.type),
      ...formatDateTimeRangeForApi(s.timeRange),
    }),
  });
  const actionMutation = useHandlePaymentException();
  const { hasPermission } = usePermission();
  const canManage = hasPermission('payment:ops:manage');
  const [selectedAction, setSelectedAction] = useState<ExceptionInput['action']>('query');
  const [historyId, setHistoryId] = useState<number>();
  const users = useAllUsers({ enabled: canManage && hasPermission('system:user:list') });
  const modal = useEditModal<PaymentException, ExceptionForm, ExceptionInput>({
    save: {
      mutateAsync: ({ id, values }) => {
        if (id === undefined) abortSubmit('validation');
        return actionMutation.mutateAsync({ params: { id }, body: values });
      },
      isPending: actionMutation.isPending,
    },
    toValues: () => ({ action: 'query', remark: '' }),
    beforeSave: (values) => ({ ...values, dueAt: values.dueAt ? new Date(values.dueAt).toISOString() : undefined }),
    successMessage: () => '处理动作已记录',
  });
  const history = usePaymentExceptionActions(historyId);

  const columns: ColumnProps<PaymentException>[] = [
    {
      title: '类型',
      dataIndex: 'type',
      width: 150,
      render: (value: PaymentException['type']) => PAYMENT_EXCEPTION_TYPE_LABELS[value] ?? value,
    },
    { title: '订单号', dataIndex: 'orderNo', width: 220, render: renderEllipsis },
    { title: '退款单号', dataIndex: 'refundNo', width: 220, render: renderEllipsis },
    {
      title: '渠道',
      dataIndex: 'channel',
      width: 100,
      render: (value: PaymentException['channel']) => (value ? (PAYMENT_CHANNEL_LABELS[value] ?? value) : '—'),
    },
    {
      title: '金额',
      dataIndex: 'amount',
      ...sortColumn('amount'),
      width: 124,
      align: 'right',
      render: (value: number | null | undefined) => (value == null ? '—' : formatYuan(value)),
    },
    { title: '说明', dataIndex: 'message', minWidth: 260, render: renderEllipsis },
    { ...dateTimeColumn('创建时间', 'createdAt'), ...sortColumn('createdAt') },
    { ...dateTimeColumn('处理期限', 'dueAt'), ...sortColumn('dueAt') },
    {
      title: '责任人',
      dataIndex: 'assignedTo',
      width: 120,
      render: (id: number | null) =>
        id ? (toUserOptions(users.data ?? []).find((x) => x.value === id)?.label ?? `#${id}`) : '—',
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      fixed: 'right',
      render: (value: PaymentException['status']) => (
        <Tag color={STATUS_COLOR[value]}>{PAYMENT_EXCEPTION_STATUS_LABELS[value]}</Tag>
      ),
    },
    createOperationColumn<PaymentException>({
      width: 160,
      desktopInlineKeys: ['handle', 'history'],
      actions: (r) => [
        ...(canManage && (r.status === 'open' || r.status === 'suspended')
          ? [
              {
                key: 'handle',
                label: '处理',
                onClick: () => {
                  setSelectedAction('query');
                  modal.openEdit(r);
                },
              },
            ]
          : []),
        { key: 'history', label: '处理记录', onClick: () => setHistoryId(r.id) },
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="订单号/退款单号/错误信息..." {...bindKeyword('keyword')} width={240} />}
        filters={
          <>
            <StatusSelect items={PAYMENT_EXCEPTION_STATUS_OPTIONS} {...bind('status')} />
            <FilterSelect placeholder="全部类型" items={PAYMENT_EXCEPTION_TYPE_OPTIONS} {...bind('type')} width={150} />
            <DateRangeFilter placeholder={['创建开始', '创建结束']} {...bind('timeRange')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        filterTitle="支付异常筛选"
      />
      <ConfigurableTable<PaymentException>
        columns={columns}
        empty="暂无支付异常"
        onChange={(change) => changeSort(change, () => setPage(1))}
        {...tableProps}
      />
      <EditFormModal modal={modal} title="处理支付异常" width={640}>
        <Form.Slot label="异常说明">{modal.editing?.message}</Form.Slot>
        <Form.Select
          field="action"
          label="处理动作"
          optionList={PAYMENT_EXCEPTION_ACTION_OPTIONS.filter(
            (option) =>
              option.value !== 'refund' ||
              (modal.editing?.type === 'late_payment' && hasPermission('payment:order:refund')),
          )}
          onChange={(value) => setSelectedAction(value as ExceptionInput['action'])}
          rules={[{ required: true }]}
        />
        {selectedAction === 'assign' && (
          <>
            <Form.Select
              field="assignedTo"
              label="责任人"
              optionList={toUserOptions(users.data ?? [])}
              filter
              rules={[{ required: true, message: '请选择责任人' }]}
            />
            <Form.DatePicker
              field="dueAt"
              label="处理期限"
              type="dateTime"
              rules={[{ required: true, message: '请选择处理期限' }]}
            />
          </>
        )}
        <Form.TextArea
          field="remark"
          label="处理依据"
          maxCount={500}
          rules={[{ required: true, message: '请填写处理依据' }]}
        />
      </EditFormModal>
      <SideSheet
        title="支付异常处理记录"
        visible={historyId !== undefined}
        onCancel={() => setHistoryId(undefined)}
        width={620}
        closeOnEsc
      >
        {history.data?.length ? (
          <Timeline mode="left">
            {history.data?.map((item) => (
              <Timeline.Item key={item.id} time={item.createdAt}>
                {PAYMENT_EXCEPTION_ACTION_LABELS[item.action]} · {item.result} · {item.remark}
                {item.operatorId ? ` · 操作人 #${item.operatorId}` : ''}
              </Timeline.Item>
            ))}
          </Timeline>
        ) : (
          <Empty description={history.isFetching ? '正在读取处理记录' : '暂无处理记录'} />
        )}
      </SideSheet>
    </>
  );
}
