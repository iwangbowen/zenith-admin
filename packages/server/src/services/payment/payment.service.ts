/**
 * 支付中心门面 Service。
 *
 * 业务模块统一入口：createPayment / queryPayment / refund / closePayment。
 * 内部负责：解析渠道配置、解密密钥组装 AdapterContext、订单状态机、事务落库、
 * 回调验签后处理、发支付事件。所有渠道差异封装在适配器内，业务层无感知。
 * 实现按职责拆分于同目录 context / orders / refunds / notify / queries，本文件仅作门面再导出。
 */
export {
  buildAdapterContext,
  loadOrderConfig,
  createOrderConfigResolver,
  mapOrder,
  mapRefund,
  mapNotifyLog,
  calcLockedRefundAmount,
} from './context';
export type { OrderConfigResolver } from './context';
export * from './orders';
export * from './refunds';
export * from './notify';
export * from './queries';
