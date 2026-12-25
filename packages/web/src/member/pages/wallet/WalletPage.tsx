import { useEffect, useMemo, useState } from 'react';
import { MemberLink } from '../../components/MemberLink';
import { QRCodeSVG } from 'qrcode.react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal, Button, Select, Toast, RadioGroup, Radio, InputNumber } from '@douyinfe/semi-ui';
import { Plus, RefreshCw, Ticket, Wallet } from 'lucide-react';
import { WALLET_TX_TYPE_LABELS, memberSelfContract } from '@zenith/shared/member';
import type { PaymentCashierMethod } from '@zenith/shared/payment';
import { MemberPage } from '../../components/MemberPage';
import { StatCard } from '../../components/StatCard';
import { TransactionList } from '../../components/TransactionList';
import { formatYuan } from '../../utils/format';
import {
  memberKeys,
  useCreateRechargeOrder,
  useMemberCommandRecovery,
  useMemberRechargeQuote,
  useMemberPaymentOptions,
  useMemberWallet,
} from '../../hooks/queries';
import { StatGrid } from '@/components/charts/StatCard';

const QUICK_AMOUNTS = [10, 50, 100, 200, 500];

export default function WalletPage() {
  const queryClient = useQueryClient();
  const walletQuery = useMemberWallet();
  const wallet = walletQuery.data ?? null;
  const paymentOptionsQuery = useMemberPaymentOptions();
  const paymentOptions = useMemo(() => paymentOptionsQuery.data ?? [], [paymentOptionsQuery.data]);
  const availableApplications = useMemo(
    () => paymentOptions.filter((option) => option.cashierMethods.length > 0),
    [paymentOptions],
  );
  const [applicationId, setApplicationId] = useState<number | undefined>(undefined);
  const rechargeMutation = useCreateRechargeOrder();
  useMemberCommandRecovery(memberSelfContract.recharge);
  const [modalOpen, setModalOpen] = useState(false);
  const [rechargeNo, setRechargeNo] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState<number>(100);
  const [payMethod, setPayMethod] = useState<PaymentCashierMethod>('wechat_h5');
  const [couponId, setCouponId] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const amountCents = Math.round((amount || 0) * 100);
  const quote = useMemberRechargeQuote(amountCents, modalOpen);
  const coupons = quote.data ?? [];
  const usableCouponCount = coupons.filter((item) => item.discount > 0).length;
  const selectedCoupon = coupons.find((item) => item.id === couponId && item.discount > 0) ?? null;
  const selectedApplication = paymentOptions.find((option) => option.id === applicationId);
  const availableMethods = useMemo(() => selectedApplication?.cashierMethods ?? [], [selectedApplication]);
  useEffect(() => {
    if (applicationId == null) {
      const first = availableApplications[0];
      if (first) {
        setApplicationId(first.id);
        setPayMethod(first.cashierMethods[0].method);
      }
    } else if (availableMethods.length > 0 && !availableMethods.some((method) => method.method === payMethod)) {
      setPayMethod(availableMethods[0].method);
    }
  }, [applicationId, availableApplications, availableMethods, payMethod]);
  const discount = selectedCoupon?.discount ?? 0;
  const payableCents = Math.max(1, amountCents - discount);
  const canRecharge =
    !paymentOptionsQuery.isFetching &&
    (couponId === null || selectedCoupon !== null) &&
    applicationId != null &&
    availableMethods.some((method) => method.method === payMethod);

  const handleRecharge = async () => {
    if (!amount || amount <= 0) {
      Toast.warning('请输入充值金额');
      return;
    }
    if (!canRecharge) {
      Toast.warning('当前暂无可用支付方式，请联系管理员');
      return;
    }
    try {
      const r = await rechargeMutation.mutateAsync({
        body: {
          rechargeNo,
          applicationId: applicationId!,
          amount: amountCents,
          payMethod,
          memberCouponId: selectedCoupon?.id,
        },
      });
      setModalOpen(false);
      setCouponId(null);
      if (r.payUrl) {
        globalThis.location.href = r.payUrl;
        return;
      }
      if (r.formHtml) {
        globalThis.document.open();
        globalThis.document.write(r.formHtml);
        globalThis.document.close();
        return;
      }
      Modal.info({
        title: r.codeUrl ? '扫码支付' : '充值订单已创建',
        content: (
          <>
            {r.codeUrl && <QRCodeSVG value={r.codeUrl} />}
            <p>订单号 {r.orderNo}，支付完成后余额将自动到账。</p>
          </>
        ),
      });
    } catch {
      // memberRequest 已展示服务端错误，页面只需收住 rejected promise。
    }
  };

  const handleRefresh = () => {
    setRefreshKey((k) => k + 1);
    void queryClient.invalidateQueries({ queryKey: memberKeys.wallet.detail });
    void queryClient.invalidateQueries({ queryKey: memberKeys.wallet.transactions });
  };

  return (
    <MemberPage
      title="我的钱包"
      rightSlot={
        <Button
          theme="borderless"
          size="small"
          icon={<RefreshCw size={14} />}
          loading={walletQuery.isFetching}
          onClick={handleRefresh}
        >
          刷新
        </Button>
      }
    >
      <StatGrid minItemWidth={150} gap={16} style={{ marginBottom: 20 }}>
        <StatCard
          label={
            <>
              <Wallet size={13} color="var(--m-primary)" />
              账户余额（元）
            </>
          }
          value={wallet === null ? '—' : `¥${(wallet.balance / 100).toFixed(2)}`}
        />
        <StatCard
          label="累计充值（元）"
          value={wallet === null ? '—' : `¥${(wallet.totalRecharge / 100).toFixed(2)}`}
        />
        <StatCard label="累计消费（元）" value={wallet === null ? '—' : `¥${(wallet.totalConsume / 100).toFixed(2)}`} />
      </StatGrid>

      <div style={{ marginBottom: 20 }}>
        <Button
          theme="solid"
          icon={<Plus size={15} />}
          onClick={() => {
            setRechargeNo(crypto.randomUUID());
            setModalOpen(true);
          }}
          style={{ background: 'var(--m-primary)' }}
        >
          充值
        </Button>{' '}
        <MemberLink to="/payment-orders">我的订单</MemberLink>
      </div>

      <div className="mc-card-title">收支明细</div>
      <TransactionList
        key={refreshKey}
        op={memberSelfContract.walletTransactions}
        typeLabels={WALLET_TX_TYPE_LABELS}
        formatAmount={(n) => formatYuan(n)}
      />

      <Modal
        title="账户充值"
        visible={modalOpen}
        onCancel={() => setModalOpen(false)}
        footer={
          <Button
            theme="solid"
            disabled={!canRecharge}
            loading={rechargeMutation.isPending}
            onClick={handleRecharge}
            style={{ background: 'var(--m-primary)' }}
          >
            确认充值 · 实付 {formatYuan(discount > 0 ? payableCents : amountCents)}
          </Button>
        }
        closeOnEsc
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
          {QUICK_AMOUNTS.map((a) => (
            <Button
              key={a}
              theme={amount === a ? 'solid' : 'light'}
              onClick={() => setAmount(a)}
              style={amount === a ? { background: 'var(--m-primary)' } : undefined}
            >
              ¥{a}
            </Button>
          ))}
        </div>
        <InputNumber
          prefix="¥"
          min={1}
          max={50000}
          value={amount}
          onChange={(v) => {
            setAmount(Number(v) || 0);
            setCouponId(null);
          }}
          style={{ width: '100%', marginBottom: 16 }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          <Ticket size={15} color="var(--m-primary)" style={{ flexShrink: 0 }} />
          <Select
            placeholder={usableCouponCount > 0 ? `${usableCouponCount} 张券可用` : '暂无可用券'}
            value={couponId ?? undefined}
            onChange={(v) => setCouponId((v as number) ?? null)}
            showClear
            loading={quote.isFetching}
            disabled={coupons.length === 0 && couponId === null}
            style={{ flex: 1 }}
            optionList={coupons.map((mc) => ({
              value: mc.id,
              label: `${mc.name} · ${mc.reason ?? `立减 ${formatYuan(mc.discount)}`}`,
              disabled: mc.discount <= 0,
            }))}
          />
        </div>
        {discount > 0 && (
          <div style={{ fontSize: 13, color: 'var(--m-text-secondary)', marginBottom: 16 }}>
            充值 {formatYuan(amountCents)}，立减{' '}
            <span style={{ color: 'var(--m-primary)', fontWeight: 600 }}>{formatYuan(discount)}</span>， 实付{' '}
            <span style={{ color: 'var(--m-primary)', fontWeight: 600 }}>{formatYuan(payableCents)}</span>
            （到账按充值金额）
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <span style={{ color: 'var(--m-text-secondary)', fontSize: 13, whiteSpace: 'nowrap' }}>支付应用</span>
          <Select
            value={applicationId}
            placeholder="请选择支付应用"
            loading={paymentOptionsQuery.isFetching}
            optionList={availableApplications.map((option) => ({ value: option.id, label: option.name }))}
            onChange={(value) => setApplicationId(value as number)}
            style={{ flex: 1 }}
          />
        </div>
        {!paymentOptionsQuery.isFetching && availableApplications.length === 0 && (
          <div style={{ color: 'var(--m-text-secondary)', fontSize: 13, marginBottom: 14 }}>
            暂未配置可用支付应用，请联系管理员。
          </div>
        )}
        <RadioGroup
          value={payMethod}
          onChange={(e) => setPayMethod(e.target.value as PaymentCashierMethod)}
          type="button"
        >
          {availableMethods.map((p) => (
            <Radio key={p.method} value={p.method}>
              {p.label}
            </Radio>
          ))}
        </RadioGroup>
      </Modal>
    </MemberPage>
  );
}
