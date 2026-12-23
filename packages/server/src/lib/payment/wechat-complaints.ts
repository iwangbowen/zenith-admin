import * as z from 'zod';
import { HTTPException } from 'hono/http-exception';
import { aesGcmDecrypt } from './signing';
import { verifyWechatSignature } from './wechat-certs';
import { wechatRequest } from './wechat.adapter';
import type { AdapterContext } from './types';

const endpoint = '/v3/merchant-service/complaints-v2';
const orderInfo = z.object({
  transaction_id: z.string().min(1).optional(),
  out_trade_no: z.string().min(1).optional(),
  amount: z.int().nonnegative().optional(),
});
const complaintSchema = z.object({
  complaint_id: z.string().min(1).max(64),
  complaint_time: z.iso.datetime({ offset: true }),
  complaint_state: z.enum(['PENDING', 'PROCESSING', 'PROCESSED']),
  complaint_detail: z.string().optional(),
  complainted_mchid: z.string().min(1).optional(),
  complaint_order_info: z.array(orderInfo).default([]),
  payer_openid: z.string().max(128).optional(),
  user_complaint_times: z.int().nonnegative().optional(),
  problem_type: z.string().optional(),
  apply_refund_amount: z.int().nonnegative().optional(),
  complaint_full_refunded: z.boolean().optional(),
});
export type WechatComplaint = z.output<typeof complaintSchema>;

export async function getWechatComplaint(ctx: AdapterContext, complaintId: string): Promise<WechatComplaint> {
  const response = await wechatRequest(ctx, 'GET', `${endpoint}/${encodeURIComponent(complaintId)}`);
  const complaint = complaintSchema.parse(response);
  if (
    complaint.complaint_id !== complaintId ||
    (complaint.complainted_mchid && complaint.complainted_mchid !== ctx.config.wechatMchId)
  ) {
    throw new HTTPException(409, { message: '微信投诉单号或商户号与请求不一致' });
  }
  return complaint;
}

export async function listWechatComplaints(ctx: AdapterContext, beginDate: string, endDate: string, offset: number) {
  const search = new URLSearchParams({ begin_date: beginDate, end_date: endDate, limit: '20', offset: String(offset) });
  if (ctx.config.wechatMchId) search.set('complainted_mchid', ctx.config.wechatMchId);
  const response = await wechatRequest(ctx, 'GET', `${endpoint}?${search}`);
  const page = z
    .object({ data: z.array(complaintSchema).optional(), total_count: z.int().nonnegative().optional() })
    .parse(response);
  const complaints = page.data ?? [];
  return { complaints, total: page.total_count ?? offset + complaints.length };
}

export async function respondToWechatComplaint(ctx: AdapterContext, complaintId: string, content?: string) {
  const complaintPath = `${endpoint}/${encodeURIComponent(complaintId)}`;
  const merchant = { complainted_mchid: ctx.config.wechatMchId };
  if (!content) {
    const complaint = await getWechatComplaint(ctx, complaintId);
    if (complaint.complaint_state !== 'PROCESSED')
      await wechatRequest(ctx, 'POST', `${complaintPath}/complete`, merchant);
    return;
  }
  if ([...content].length > 200) throw new HTTPException(400, { message: '微信投诉回复最多 200 字' });
  await wechatRequest(ctx, 'POST', `${complaintPath}/response`, { ...merchant, response_content: content });
}

export async function updateWechatComplaintRefundApproval(
  ctx: AdapterContext,
  complaintId: string,
  decision: 'APPROVE' | 'REJECT',
  reason?: string,
) {
  const complaint = await getWechatComplaint(ctx, complaintId);
  if (complaint.complaint_state === 'PROCESSED') {
    if (decision === 'REJECT' || complaint.complaint_full_refunded) return;
    throw new HTTPException(409, { message: '微信退款投诉已完结，请核对处理结果' });
  }
  if (complaint.problem_type !== 'REFUND') return;
  const fields = decision === 'APPROVE' ? { launch_refund_day: 1 } : { reject_reason: reason?.trim().slice(0, 200) };
  await wechatRequest(ctx, 'POST', `${endpoint}/${encodeURIComponent(complaintId)}/update-refund-progress`, {
    action: decision,
    ...fields,
  });
}

const complaintEnvelopeSchema = z.object({
  resource: z.object({
    algorithm: z.literal('AEAD_AES_256_GCM'),
    ciphertext: z.string(),
    nonce: z.string(),
    associated_data: z.string().optional(),
  }),
});

export async function readWechatComplaintNotification(
  ctx: AdapterContext,
  raw: string,
  headers: Headers,
): Promise<string> {
  if (!(await verifyWechatSignature(ctx, headers, raw)))
    throw new HTTPException(401, { message: '微信投诉回调验签失败' });
  const key = ctx.secrets.wechatApiV3Key;
  if (!key) throw new HTTPException(409, { message: '缺少微信 APIv3 密钥' });
  try {
    const { resource } = complaintEnvelopeSchema.parse(JSON.parse(raw));
    const data = aesGcmDecrypt(key, resource.nonce, resource.associated_data ?? '', resource.ciphertext);
    return z.object({ complaint_id: z.string().min(1).max(64) }).parse(JSON.parse(data)).complaint_id;
  } catch {
    throw new HTTPException(400, { message: '微信投诉回调数据无效' });
  }
}
