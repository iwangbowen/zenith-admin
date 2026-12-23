import { useRef, type ReactNode } from 'react';
import { Tabs, TabPane, Button, Toast, Spin, Space, Tag, Modal } from '@douyinfe/semi-ui';
import dayjs from 'dayjs';
import { MEMBER_COUPON_STATUS_LABELS, type Coupon, type MemberCouponStatus } from '@zenith/shared/member';
import { MemberPage } from '../../components/MemberPage';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useMemberAuth } from '../../hooks/useMemberAuth';
import {
  useAvailableCoupons,
  useExchangeCoupon,
  useExchangeableCoupons,
  useInfiniteMemberCoupons,
  useMemberPointAccount,
  useReceiveCoupon,
} from '../../hooks/queries';

const STATUS_TAG: Record<MemberCouponStatus, ReactNode> = {
  unused: <Tag color="green">可用</Tag>,
  used: <Tag color="grey">{MEMBER_COUPON_STATUS_LABELS.used}</Tag>,
  expired: <Tag color="grey">{MEMBER_COUPON_STATUS_LABELS.expired}</Tag>,
  reserved: <Tag color="orange">{MEMBER_COUPON_STATUS_LABELS.reserved}</Tag>,
  revoked: <Tag color="red">{MEMBER_COUPON_STATUS_LABELS.revoked}</Tag>,
};

function useCouponRequestIds() {
  const requests = useRef(new Map<number, string>());
  return {
    get(couponId: number) {
      const requestId = requests.current.get(couponId) ?? crypto.randomUUID();
      requests.current.set(couponId, requestId);
      return requestId;
    },
    complete(couponId: number) {
      requests.current.delete(couponId);
    },
  };
}

function couponValue(coupon: Coupon) {
  if (coupon.type === 'amount') {
    return <span className="m-coupon-value">¥{coupon.faceValue / 100}</span>;
  }
  return (
    <span className="m-coupon-value">
      {coupon.faceValue / 10}
      <small>折</small>
    </span>
  );
}

function validityText(coupon: Coupon): string {
  if (coupon.validType === 'relative') {
    return `领取后 ${coupon.validDays ?? 0} 天内有效`;
  }
  const start = coupon.validStart?.slice(0, 10) ?? '';
  const end = coupon.validEnd?.slice(0, 10) ?? '';
  return start || end ? `${start} 至 ${end}` : '长期有效';
}

interface CouponCardProps {
  coupon: Coupon;
  disabled?: boolean;
  extra?: ReactNode;
  subDate?: string;
}

function CouponCard({ coupon, disabled, extra, subDate }: Readonly<CouponCardProps>) {
  return (
    <div className="m-coupon">
      <div className={`m-coupon-left${disabled ? ' disabled' : ''}`}>
        {couponValue(coupon)}
        <span className="m-coupon-threshold">
          {coupon.threshold > 0 ? `满${coupon.threshold / 100}元可用` : '无门槛'}
        </span>
      </div>
      <div className="m-coupon-right">
        <div className="m-coupon-name">{coupon.name}</div>
        <div className="m-coupon-date">{subDate ?? validityText(coupon)}</div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>{extra}</div>
      </div>
    </div>
  );
}

function MyCoupons() {
  const query = useInfiniteMemberCoupons(10);
  const list = query.data?.pages.flatMap((page) => page.list) ?? [];
  const soonThreshold = dayjs().add(7, 'day');

  if (query.isFetching && list.length === 0) {
    return (
      <div className="m-loading-wrap">
        <Spin />
      </div>
    );
  }
  if (list.length === 0) {
    return <div className="m-empty">暂无优惠券，去领券中心看看吧</div>;
  }

  return (
    <div style={{ paddingTop: 12 }}>
      {list.map((mc) => {
        if (!mc.coupon) return null;
        // 7 天内到期的可用券高亮提醒
        const expiringSoon = mc.status === 'unused' && !!mc.expireAt && dayjs(mc.expireAt).isBefore(soonThreshold);
        return (
          <CouponCard
            key={mc.id}
            coupon={mc.coupon}
            disabled={mc.status !== 'unused'}
            subDate={mc.expireAt ? `有效期至 ${mc.expireAt.slice(0, 10)}` : undefined}
            extra={
              <Space spacing={6}>
                {expiringSoon && (
                  <Tag color="red" size="small">
                    即将过期
                  </Tag>
                )}
                {STATUS_TAG[mc.status]}
              </Space>
            }
          />
        );
      })}
      {query.hasNextPage && (
        <div style={{ textAlign: 'center', paddingTop: 8 }}>
          <Button theme="borderless" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
            加载更多
          </Button>
        </div>
      )}
    </div>
  );
}

function AvailableCoupons({ closing }: Readonly<{ closing: boolean }>) {
  const query = useAvailableCoupons();
  const receiveMutation = useReceiveCoupon();
  const requestIds = useCouponRequestIds();
  const list = query.data ?? [];

  const receive = async (couponId: number) => {
    try {
      await receiveMutation.mutateAsync({ body: { couponId, requestId: requestIds.get(couponId) } });
      requestIds.complete(couponId);
      Toast.success('领取成功');
    } catch {
      // The request client displays the failure. Reuse the request ID on retry.
    }
  };

  if (closing) return <div className="m-empty">账户正在注销，暂不能领取优惠券。</div>;
  if (query.isFetching) {
    return (
      <div className="m-loading-wrap">
        <Spin />
      </div>
    );
  }
  if (list.length === 0) {
    return <div className="m-empty">暂无可领取的优惠券</div>;
  }

  return (
    <div style={{ paddingTop: 12 }}>
      {list.map((c) => (
        <CouponCard
          key={c.id}
          coupon={c}
          extra={
            <Button
              size="small"
              theme="solid"
              disabled={receiveMutation.isPending && receiveMutation.variables?.body.couponId !== c.id}
              loading={receiveMutation.isPending && receiveMutation.variables?.body.couponId === c.id}
              onClick={() => receive(c.id)}
              style={{ background: 'var(--m-primary)' }}
            >
              立即领取
            </Button>
          }
        />
      ))}
    </div>
  );
}

function ExchangeCoupons({ closing }: Readonly<{ closing: boolean }>) {
  const query = useExchangeableCoupons();
  const pointQuery = useMemberPointAccount();
  const exchangeMutation = useExchangeCoupon();
  const requestIds = useCouponRequestIds();
  const list = query.data ?? [];
  const balance = pointQuery.data?.balance ?? 0;

  const exchange = (coupon: Coupon) => {
    const cost = coupon.exchangePoints ?? 0;
    Modal.confirm({
      title: `兑换「${coupon.name}」？`,
      content: `将消耗 ${cost} 积分（当前余额 ${balance}）`,
      okText: '确认兑换',
      onOk: async () => {
        try {
          await exchangeMutation.mutateAsync({ body: { couponId: coupon.id, requestId: requestIds.get(coupon.id) } });
          requestIds.complete(coupon.id);
          Toast.success('兑换成功');
        } catch {
          // memberRequest 已展示服务端错误，页面只需收住 rejected promise。
        }
      },
    });
  };

  if (closing) return <div className="m-empty">账户正在注销，暂不能兑换优惠券。</div>;
  if (query.isFetching) {
    return (
      <div className="m-loading-wrap">
        <Spin />
      </div>
    );
  }
  if (list.length === 0) {
    return <div className="m-empty">暂无可兑换的优惠券</div>;
  }

  return (
    <div style={{ paddingTop: 12 }}>
      <div style={{ fontSize: 13, color: 'var(--m-text-secondary)', marginBottom: 8 }}>
        当前积分余额：<strong style={{ color: 'var(--m-primary)' }}>{balance}</strong>
      </div>
      {list.map((c) => {
        const cost = c.exchangePoints ?? 0;
        const enough = balance >= cost;
        return (
          <CouponCard
            key={c.id}
            coupon={c}
            extra={
              <span
                style={{
                  display: 'inline-flex',
                  gap: 8,
                  alignItems: 'center',
                  width: '100%',
                  justifyContent: 'space-between',
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--m-warning)' }}>{cost} 积分</span>
                <Button
                  size="small"
                  theme="solid"
                  disabled={
                    !enough || (exchangeMutation.isPending && exchangeMutation.variables?.body.couponId !== c.id)
                  }
                  loading={exchangeMutation.isPending && exchangeMutation.variables?.body.couponId === c.id}
                  onClick={() => exchange(c)}
                  style={enough ? { background: 'var(--m-primary)' } : undefined}
                >
                  {enough ? '立即兑换' : '积分不足'}
                </Button>
              </span>
            }
          />
        );
      })}
    </div>
  );
}

export default function CouponsPage() {
  const [activeTab, setActiveTab] = useUrlTabState(['mine', 'available', 'exchange'] as const, 'mine');
  const { member } = useMemberAuth();
  const closing = !!member?.deactivationRequestedAt;
  return (
    <MemberPage title="我的卡券">
      <Tabs collapsible="auto" type="line" activeKey={activeTab} onChange={(k) => setActiveTab(k as typeof activeTab)}>
        <TabPane tab="我的卡券" itemKey="mine">
          <MyCoupons />
        </TabPane>
        <TabPane tab="领券中心" itemKey="available">
          <AvailableCoupons closing={closing} />
        </TabPane>
        <TabPane tab="积分兑换" itemKey="exchange">
          <ExchangeCoupons closing={closing} />
        </TabPane>
      </Tabs>
    </MemberPage>
  );
}
