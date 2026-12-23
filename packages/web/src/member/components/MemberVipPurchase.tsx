import { useRef, useState } from 'react';
import { Button, Modal, Select, Space } from '@douyinfe/semi-ui';
import { QRCodeSVG } from 'qrcode.react';
import type { PaymentCashierMethod } from '@zenith/shared/payment';
import { usePurchaseVip, useVipPurchaseOffer } from '../hooks/queries';
import { formatYuan } from '../utils/format';

export default function MemberVipPurchase() {
  const offer = useVipPurchaseOffer();
  const purchase = usePurchaseVip();
  const [method, setMethod] = useState<PaymentCashierMethod>();
  const requestId = useRef<string | null>(null);
  if (!offer.data) return null;
  const { name, amount, days, methods } = offer.data;
  const payMethod = methods.find((entry) => entry.method === method)?.method ?? methods[0]?.method;
  const handlePurchase = async () => {
    if (!payMethod) return;
    requestId.current ??= crypto.randomUUID();
    try {
      const { payParams, orderNo } = await purchase.mutateAsync({
        body: { payMethod, idempotencyKey: requestId.current },
      });
      requestId.current = null;
      if (payParams.payUrl) {
        globalThis.location.assign(payParams.payUrl);
      } else if (payParams.formHtml) {
        globalThis.document.open();
        globalThis.document.write(payParams.formHtml);
        globalThis.document.close();
      } else {
        Modal.info({
          title: payParams.codeUrl ? '扫码支付' : '订单已创建',
          content: (
            <>
              {payParams.codeUrl && <QRCodeSVG value={payParams.codeUrl} />}
              <p>订单号 {orderNo}</p>
            </>
          ),
        });
      }
    } catch {
      // 请求重试复用同一订单标识，服务端仍负责展示错误。
    }
  };
  return (
    <section className="mc-card">
      <h2>
        {name} · {days} 天
      </h2>
      <Space wrap>
        <Select
          value={payMethod}
          aria-label="单次购买支付方式"
          optionList={methods.map((entry) => ({
            value: entry.method,
            label: entry.label,
          }))}
          onChange={(value) => {
            setMethod(value as PaymentCashierMethod);
            requestId.current = null;
          }}
        />
        <Button
          type="primary"
          theme="solid"
          disabled={!payMethod}
          loading={purchase.isPending}
          onClick={() => void handlePurchase()}
        >
          单次购买 · {formatYuan(amount)}
        </Button>
      </Space>
    </section>
  );
}
