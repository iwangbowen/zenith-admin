import { useState } from 'react';
import { Button, Pagination, Table, Tag } from '@douyinfe/semi-ui';
import { PAYMENT_ORDER_STATUS_LABELS } from '@zenith/shared/payment';
import type { MemberPaymentOrder } from '@zenith/shared/member';
import { MemberPage } from '../../components/MemberPage';
import { useMemberPaymentOrders } from '../../hooks/queries';
import { formatYuan } from '../../utils/format';

const fulfillmentLabels = {
  pending: '待到账',
  completed: '已到账',
  revoked: '已冲正',
  not_applicable: '—',
};

const columns = [
  { title: '订单号', dataIndex: 'orderNo' },
  { title: '业务', render: (_: unknown, order: MemberPaymentOrder) => (order.type === 'vip' ? 'VIP' : '钱包充值') },
  { title: '订单金额', render: (_: unknown, order: MemberPaymentOrder) => formatYuan(order.amount) },
  {
    title: '实付',
    render: (_: unknown, order: MemberPaymentOrder) => (order.paidAmount === null ? '—' : formatYuan(order.paidAmount)),
  },
  {
    title: '已退',
    render: (_: unknown, order: MemberPaymentOrder) => (order.refundAmount ? formatYuan(order.refundAmount) : '—'),
  },
  {
    title: '支付状态',
    render: (_: unknown, order: MemberPaymentOrder) => <Tag>{PAYMENT_ORDER_STATUS_LABELS[order.status]}</Tag>,
  },
  { title: '履约状态', render: (_: unknown, order: MemberPaymentOrder) => fulfillmentLabels[order.fulfillmentStatus] },
  { title: '下单时间', dataIndex: 'createdAt' },
];

export default function PaymentOrdersPage() {
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const orders = useMemberPaymentOrders({ page, pageSize });
  return (
    <MemberPage
      title="我的订单"
      rightSlot={
        <Button loading={orders.isFetching} onClick={() => void orders.refetch()}>
          刷新
        </Button>
      }
    >
      {orders.isError && <p role="alert">订单无法加载，请刷新后重试。</p>}
      <Table
        rowKey="orderNo"
        columns={columns}
        dataSource={orders.data?.list ?? []}
        loading={orders.isPending}
        empty="暂无订单"
        pagination={false}
        scroll={{ x: 760 }}
      />
      {(orders.data?.total ?? 0) > pageSize && (
        <Pagination total={orders.data?.total ?? 0} currentPage={page} pageSize={pageSize} onPageChange={setPage} />
      )}
    </MemberPage>
  );
}
