import { matchesFilter } from '../utils/filter';
import { http } from 'msw';
import { memberCmsContract } from '@zenith/shared/cms';
import type { CmsContribution, CmsMemberComment, CmsMemberContentItem } from '@zenith/shared/cms';
import {
  memberAuthContract,
  memberSelfContract,
  type MemberCoupon,
  type MemberDeactivationResult,
} from '@zenith/shared/member';
import { mock } from '@/mocks/utils/contract';
import { mockNextMemberPointExpiry } from '@/mocks/data/member-point-expiry';
import { requireItem } from '@/mocks/utils/crud';
import { badRequest, conflict, ok, nextIdFrom } from '@/mocks/utils/handlers';
import {
  memberView,
  mockMembers,
  mockMemberPointAccount,
  mockMemberPointTxs,
  mockMemberWallet,
  mockMemberWalletTxs,
  mockMemberLevels,
  mockCoupons,
  mockMemberCoupons,
  mockMemberLoginLogs,
  mockMemberBenefits,
  mockMemberNotifications,
  mockInviteSummary,
} from '../data/members';
import { mockDateTime, mockDateTimeOffset } from '../utils/date';
import { PAYMENT_METHOD_CHANNEL } from '@zenith/shared/payment';
import { mockPaymentChannels, mockPaymentOrders } from '@/mocks/data/payment';
import { createNumberedMockPaymentOrder } from '@/mocks/utils/payment-numbering';

const MEMBER_TOKEN = 'mock-member-token-demo';
const MEMBER_REFRESH = 'mock-member-refresh-demo';

const demo = mockMembers[0];
const couponRequests = new Map<string, MemberCoupon>();
const DAY_MS = 86_400_000;

function receiveDemoCoupon(couponId: number, requestId: string | undefined, exchange: boolean) {
  if (demo.deactivationRequestedAt) return conflict('会员正在注销，暂不能发起新业务', { status: 409 });
  const key = requestId && `${exchange ? 'exchange' : 'receive'}:${requestId}`;
  const replay = key ? couponRequests.get(key) : undefined;
  const message = exchange ? '兑换成功' : '领取成功';
  if (replay)
    return replay.couponId === couponId ? ok(replay, message) : conflict('同一请求的优惠券模板不一致', { status: 409 });
  const template = mockCoupons.find((coupon) => coupon.id === couponId && coupon.status === 'active');
  if (!template || (exchange && template.exchangePoints <= 0))
    return badRequest('优惠券不可领取或兑换', { status: 400 });
  if (template.totalQuantity > 0 && template.issuedQuantity >= template.totalQuantity)
    return badRequest('优惠券已领完', { status: 400 });
  const held = mockMemberCoupons.filter((row) => row.memberId === demo.id && row.couponId === couponId).length;
  if (template.perLimit > 0 && held >= template.perLimit) return badRequest('已达每人限领数量', { status: 400 });
  const cost = exchange ? template.exchangePoints : 0;
  if (mockMemberPointAccount.balance < cost) return badRequest('积分余额不足', { status: 400 });
  template.issuedQuantity += 1;
  const now = mockDateTime();
  const id = nextIdFrom(mockMemberCoupons);
  const row: MemberCoupon = {
    id,
    couponId,
    memberId: demo.id,
    code: `CP${id.toString(16).padStart(16, '0').toUpperCase()}`,
    status: 'unused',
    receivedAt: now,
    usedAt: null,
    expireAt:
      template.validType === 'fixed' ? template.validEnd : mockDateTimeOffset((template.validDays ?? 7) * DAY_MS),
    coupon: { ...template },
    memberName: demo.nickname,
    createdAt: now,
  };
  mockMemberCoupons.unshift(row);
  if (key) couponRequests.set(key, row);
  if (cost > 0) {
    mockMemberPointAccount.balance -= cost;
    mockMemberPointAccount.totalSpent += cost;
    mockMemberPointTxs.unshift({
      id: nextIdFrom(mockMemberPointTxs),
      memberId: demo.id,
      type: 'redeem',
      amount: -cost,
      balanceAfter: mockMemberPointAccount.balance,
      bizType: 'coupon_exchange',
      bizId: String(id),
      remark: `积分兑换「${template.name}」`,
      createdAt: now,
    });
  }
  return ok(row, message);
}

/** CMS 会员侧列表固定页大小 */
function fixedPage<T>(list: T[]) {
  return { list, total: list.length, page: 1, pageSize: 15 };
}

export const memberFrontHandlers = [
  // ── 认证 ──────────────────────────────────────────────────────────────────
  mock(memberAuthContract.smsCode, ({ ok }) => ok({ sent: true, devCode: '123456' }, '验证码已发送')),
  mock(memberAuthContract.login, ({ ok }) =>
    ok({ member: memberView(demo), token: { accessToken: MEMBER_TOKEN, refreshToken: MEMBER_REFRESH } }, '登录成功'),
  ),
  mock(memberAuthContract.register, ({ ok }) =>
    ok({ member: memberView(demo), token: { accessToken: MEMBER_TOKEN, refreshToken: MEMBER_REFRESH } }, '注册成功'),
  ),
  mock(memberAuthContract.refresh, ({ ok }) => ok({ accessToken: MEMBER_TOKEN, refreshToken: MEMBER_REFRESH })),
  mock(memberAuthContract.logout, ({ ok }) => ok(null, '已退出登录')),
  mock(memberAuthContract.resetPassword, ({ ok }) => ok(null, '密码已重置')),
  mock(memberAuthContract.me, ({ ok }) => ok(memberView(demo))),
  mock(memberAuthContract.updateProfile, ({ body, ok }) => {
    Object.assign(demo, body, { updatedAt: mockDateTime() });
    return ok(memberView(demo), '资料已更新');
  }),
  // 头像上传：服务端尚无对应路由（见 api-conformance.allowlist），Demo 模式返回预置头像
  http.post('/api/member/files/avatar', async ({ request }) => {
    const form = await request.formData();
    const file = form.get('file') as File | null;
    if (!file) return ok({ url: `${import.meta.env.BASE_URL}avatars/avatar-01.svg` });
    const idx = Math.floor(Math.random() * 12) + 1;
    return ok({ url: `${import.meta.env.BASE_URL}avatars/avatar-${String(idx).padStart(2, '0')}.svg` }, '上传成功');
  }),
  mock(memberAuthContract.changePassword, ({ ok }) => ok(null, '密码已修改')),

  // ── 自助：积分 ────────────────────────────────────────────────────────────
  mock(memberSelfContract.pointAccount, ({ ok }) =>
    ok({
      ...mockMemberPointAccount,
      nextExpiry: mockNextMemberPointExpiry(demo.id),
    }),
  ),
  mock(memberSelfContract.pointTransactions, ({ query, ok, paginate }) => {
    const rows = query.type ? mockMemberPointTxs.filter((r) => r.type === query.type) : mockMemberPointTxs;
    return ok(paginate(rows));
  }),

  // ── 自助：钱包 ────────────────────────────────────────────────────────────
  mock(memberSelfContract.wallet, ({ ok }) => ok(mockMemberWallet)),
  mock(memberSelfContract.walletTransactions, ({ query, ok, paginate }) => {
    const rows = query.type ? mockMemberWalletTxs.filter((r) => r.type === query.type) : mockMemberWalletTxs;
    return ok(paginate(rows));
  }),
  mock(memberSelfContract.paymentOptions, ({ ok }) =>
    ok([
      {
        id: 1,
        name: '演示微信支付应用',
        cashierMethods: [
          { method: 'wechat_h5', label: '微信支付', icon: null },
          { method: 'wechat_native', label: '微信扫码', icon: null },
        ],
        deductMethods: [{ method: 'wechat_papay', label: '微信委托代扣' }],
      },
      {
        id: 3,
        name: '演示支付宝支付应用',
        cashierMethods: [{ method: 'alipay_wap', label: '支付宝', icon: null }],
        deductMethods: [{ method: 'alipay_cycle', label: '支付宝周期扣款' }],
      },
    ]),
  ),
  mock(memberSelfContract.recharge, ({ body, ok }) => {
    const channel = PAYMENT_METHOD_CHANNEL[body.payMethod];
    const configId =
      body.applicationId === 3 && channel === 'alipay'
        ? 2
        : (body.applicationId === 1 || body.applicationId === 2) && channel === 'wechat'
          ? 1
          : null;
    const config = mockPaymentChannels.find((item) => item.id === configId && item.status === 'enabled');
    if (!config) return badRequest('支付应用未绑定所选充值支付方式对应的商户配置');
    const existing = mockPaymentOrders.find(
      (item) =>
        item.bizType === 'member_recharge' && item.body === body.rechargeNo && item.appId === body.applicationId,
    );
    if (existing && ['success', 'refunding', 'refunded'].includes(existing.status)) return conflict('该笔充值已支付');
    if (
      existing &&
      (existing.payMethod !== body.payMethod ||
        existing.amount !== body.amount ||
        existing.memberCouponId !== (body.memberCouponId ?? null))
    ) {
      return conflict('该会员已有不同支付参数的处理中充值订单');
    }
    const order =
      existing ??
      createNumberedMockPaymentOrder({
        scene: 'payment.order',
        allocationKey: `app:${body.applicationId}:recharge:${body.rechargeNo}`,
        values: {
          appId: body.applicationId,
          channel,
          channelConfigId: config.id,
          channelAccountId: config.id,
          credentialVersion: 1,
          payMethod: body.payMethod,
          bizType: 'member_recharge',
          bizId: String(demo.id),
          subject: '会员钱包充值',
          body: body.rechargeNo,
          amount: body.amount,
          currency: 'CNY',
          status: 'paying',
          userId: demo.id,
          memberCouponId: body.memberCouponId ?? null,
          channelTradeNo: null,
          clientIp: '127.0.0.1',
          departmentId: null,
          paidAmount: null,
          feeAmount: null,
          netAmount: null,
          paidAt: null,
          expiredAt: mockDateTimeOffset(30 * 60 * 1000),
          errorMessage: null,
          version: 0,
        },
      });
    return ok(
      {
        orderNo: order.orderNo,
        payMethod: body.payMethod,
        channel,
        ...(channel === 'wechat'
          ? { codeUrl: `weixin://wxpay/bizpayurl?pr=${order.orderNo}` }
          : { payUrl: `https://example.com/mock-alipay/pay?orderNo=${order.orderNo}` }),
        expiredAt: order.expiredAt ?? undefined,
      },
      '已创建充值订单（演示）',
    );
  }),

  // ── 自助：等级 ────────────────────────────────────────────────────────────
  mock(memberSelfContract.levels, ({ ok }) => ok(mockMemberLevels)),
  mock(memberSelfContract.benefits, ({ ok }) => ok(mockMemberBenefits)),

  // ── 自助：通知（静态段 /unread-count、/read-all 先于 /:id/read）───────────
  mock(memberSelfContract.unreadCount, ({ ok }) =>
    ok({ count: mockMemberNotifications.filter((n) => !n.readAt).length }),
  ),
  mock(memberSelfContract.notifications, ({ query, ok, paginate }) => {
    const rows = query.unreadOnly ? mockMemberNotifications.filter((n) => !n.readAt) : mockMemberNotifications;
    return ok(paginate(rows));
  }),
  mock(memberSelfContract.markAllRead, ({ ok }) => {
    let n = 0;
    for (const item of mockMemberNotifications) {
      if (item.readAt) continue;
      item.readAt = mockDateTime();
      n += 1;
    }
    return ok(null, `已读 ${n} 条`);
  }),
  mock(memberSelfContract.markRead, ({ params, ok }) => {
    const n = requireItem(mockMemberNotifications, params.id, '通知不存在', { status: 404 });
    n.readAt = n.readAt ?? mockDateTime();
    return ok(null, '已读');
  }),

  // ── 自助：邀请 ────────────────────────────────────────────────────────────
  mock(memberSelfContract.inviteSummary, ({ ok }) => ok(mockInviteSummary)),

  // ── 自助：注销 ────────────────────────────────────────────────────────────
  mock(memberAuthContract.deactivate, ({ body, ok }) => {
    if (demo.hasPassword ? body.password !== demo.password : body.smsCode !== '123456') {
      return badRequest('身份验证失败', { status: 400 });
    }
    demo.deactivationRequestedAt ??= mockDateTime();
    const blockers: MemberDeactivationResult['blockers'] = [];
    if (mockMemberWallet.balance !== 0 || mockMemberWallet.frozen !== 0) blockers.push('wallet_balance');
    if (blockers.length > 0) return ok({ status: 'pending', blockers }, '已受理注销申请，等待账户结清');
    return ok({ status: 'closed', blockers }, '账户已注销');
  }),

  // ── 自助：优惠券（静态段 /available、/exchangeable 先于列表）──────────────
  mock(memberSelfContract.availableCoupons, ({ ok }) => ok(mockCoupons)),
  mock(memberSelfContract.exchangeableCoupons, ({ ok }) => ok(mockCoupons.filter((c) => c.exchangePoints > 0))),
  mock(memberSelfContract.coupons, ({ query, ok, paginate }) => {
    const rows = query.status ? mockMemberCoupons.filter((mc) => mc.status === query.status) : mockMemberCoupons;
    return ok(paginate(rows));
  }),
  mock(memberSelfContract.receiveCoupon, ({ body }) => receiveDemoCoupon(body.couponId, body.requestId, false)),
  mock(memberSelfContract.exchangeCoupon, ({ body }) => receiveDemoCoupon(body.couponId, body.requestId, true)),

  // ── 自助：登录历史 ────────────────────────────────────────────────────────
  mock(memberSelfContract.loginLogs, ({ ok, paginate }) => ok(paginate(mockMemberLoginLogs))),

  // ── CMS 会员投稿 ──────────────────────────────────────────────────────────
  mock(memberCmsContract.channels, ({ ok }) =>
    ok([
      {
        id: 1,
        name: 'Zenith 官方网站',
        channels: [
          { id: 2, name: '新闻中心' },
          { id: 3, name: '产品中心' },
        ],
      },
    ]),
  ),
  mock(memberCmsContract.contribution, ({ params, ok }) => {
    const row = requireItem(mockContributions, params.id, '投稿不存在', { status: 404 });
    return ok(row);
  }),
  mock(memberCmsContract.contributions, ({ query, ok }) => {
    const rows = mockContributions.filter(
      (item) => matchesFilter(item.status, query.status) && matchesFilter(item.editorialStatus, query.editorialStatus),
    );
    return ok({
      list: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
      total: rows.length,
      page: query.page,
      pageSize: query.pageSize,
    });
  }),
  mock(memberCmsContract.createContribution, ({ body, ok }) => {
    const now = mockDateTime();
    const row: CmsContribution = {
      id: mockContributions.length + 100,
      siteId: body.siteId,
      channelId: body.channelId,
      channelName: '新闻中心',
      title: body.title,
      summary: body.summary ?? null,
      coverImage: null,
      body: body.body,
      status: 'draft',
      editorialStatus: 'pending',
      version: 1,
      rejectReason: null,
      publishedAt: null,
      viewCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    mockContributions.unshift(row);
    return ok(row, '投稿已提交，等待审核');
  }),
  mock(memberCmsContract.updateContribution, ({ params, body, ok }) => {
    const item = requireItem(mockContributions, params.id, '投稿不存在', { status: 404 });
    if (item.version !== body.expectedVersion) return conflict('投稿版本冲突，请刷新后重试', { status: 409 });
    const { expectedVersion: _expected, ...patch } = body;
    Object.assign(item, patch, {
      editorialStatus: 'pending',
      version: item.version + 1,
      rejectReason: null,
      updatedAt: mockDateTime(),
    });
    return ok(item, '已重新提交，等待审核');
  }),
  mock(memberCmsContract.removeContribution, ({ params, body, ok }) => {
    const idx = mockContributions.findIndex((x) => x.id === params.id);
    if (idx !== -1 && mockContributions[idx].version !== body.expectedVersion)
      return conflict('投稿版本冲突，请刷新后重试', { status: 409 });
    if (idx !== -1) mockContributions.splice(idx, 1);
    return ok(null, '删除成功');
  }),

  // ── CMS 会员互动：点赞 / 收藏 / 浏览历史 ─────────────────────────────────
  mock(memberCmsContract.interactionState, ({ params, ok }) => {
    const { id } = params;
    return ok({
      liked: mockLikedIds.has(id),
      favorited: mockFavorites.some((f) => f.contentId === id),
      likeCount: mockLikedIds.has(id) ? 13 : 12,
      favoriteCount: mockFavorites.some((f) => f.contentId === id) ? 6 : 5,
    });
  }),
  mock(memberCmsContract.like, ({ params, ok }) => {
    const { id } = params;
    mockLikedIds.add(id);
    return ok(
      { liked: true, favorited: mockFavorites.some((f) => f.contentId === id), likeCount: 13, favoriteCount: 5 },
      '已点赞',
    );
  }),
  mock(memberCmsContract.unlike, ({ params, ok }) => {
    const { id } = params;
    mockLikedIds.delete(id);
    return ok(
      { liked: false, favorited: mockFavorites.some((f) => f.contentId === id), likeCount: 12, favoriteCount: 5 },
      '已取消点赞',
    );
  }),
  mock(memberCmsContract.favorite, ({ params, ok }) => {
    const { id } = params;
    if (!mockFavorites.some((f) => f.contentId === id)) {
      mockFavorites.unshift({
        contentId: id,
        title: `内容 #${id}`,
        url: `/news/${id}.html`,
        coverThumb: null,
        contentType: 'article',
        createdAt: mockDateTime(),
      });
    }
    return ok({ liked: mockLikedIds.has(id), favorited: true, likeCount: 12, favoriteCount: 6 }, '已收藏');
  }),
  mock(memberCmsContract.unfavorite, ({ params, ok }) => {
    const { id } = params;
    const idx = mockFavorites.findIndex((f) => f.contentId === id);
    if (idx !== -1) mockFavorites.splice(idx, 1);
    return ok({ liked: mockLikedIds.has(id), favorited: false, likeCount: 12, favoriteCount: 5 }, '已取消收藏');
  }),
  mock(memberCmsContract.recordView, ({ params, ok }) => {
    const { id } = params;
    const hit = mockViewHistory.find((v) => v.contentId === id);
    if (hit) {
      hit.viewCount = (hit.viewCount ?? 1) + 1;
      hit.updatedAt = mockDateTime();
    } else {
      mockViewHistory.unshift({
        contentId: id,
        title: `内容 #${id}`,
        url: `/news/${id}.html`,
        coverThumb: null,
        contentType: 'article',
        viewCount: 1,
        createdAt: mockDateTime(),
        updatedAt: mockDateTime(),
      });
    }
    return ok(null, '已记录');
  }),
  mock(memberCmsContract.favorites, ({ ok }) => ok(fixedPage(mockFavorites))),
  mock(memberCmsContract.viewHistory, ({ ok }) => ok(fixedPage(mockViewHistory))),
  mock(memberCmsContract.clearViewHistory, ({ ok }) => {
    const count = mockViewHistory.length;
    mockViewHistory.length = 0;
    return ok(null, `已清空 ${count} 条浏览记录`);
  }),

  // ── CMS 我的评论 ──────────────────────────────────────────────────────────
  mock(memberCmsContract.submitComment, ({ params, body, ok }) => {
    mockMyComments.unshift({
      id: nextMyCommentId++,
      contentId: params.id,
      contentTitle: `内容 #${params.id}`,
      contentUrl: `/news/${params.id}.html`,
      parentId: body.parentId ?? 0,
      content: body.content,
      likeCount: 0,
      status: 'pending',
      createdAt: mockDateTime(),
    });
    return ok(null, '评论已提交，审核通过后显示');
  }),
  mock(memberCmsContract.comments, ({ ok }) => ok(fixedPage(mockMyComments))),
  mock(memberCmsContract.removeComment, ({ params, ok }) => {
    const idx = mockMyComments.findIndex((c) => c.id === params.id);
    if (idx >= 0) mockMyComments.splice(idx, 1);
    return ok(null, '删除成功');
  }),
];

const mockLikedIds = new Set<number>();
const mockFavorites: CmsMemberContentItem[] = [
  {
    contentId: 1,
    title: 'Zenith Admin 发布 CMS 内容管理模块',
    url: '/news/1.html',
    coverThumb: null,
    contentType: 'article',
    createdAt: '2026-01-05 10:00:00',
  },
];
const mockViewHistory: CmsMemberContentItem[] = [
  {
    contentId: 2,
    title: '内容管理系统选型指南：静态化与全文检索实践',
    url: '/news/2.html',
    coverThumb: null,
    contentType: 'article',
    viewCount: 3,
    createdAt: '2026-01-04 09:00:00',
    updatedAt: '2026-01-06 15:30:00',
  },
];

const mockMyComments: CmsMemberComment[] = [
  {
    id: 3,
    contentId: 1,
    contentTitle: 'Zenith Admin 发布 CMS 内容管理模块',
    contentUrl: '/news/1.html',
    parentId: 0,
    content: '登录会员的评论会带会员标识，支持在会员中心统一管理。',
    likeCount: 1,
    status: 'approved',
    createdAt: '2026-01-05 11:00:00',
  },
];
let nextMyCommentId = 100;

const mockContributions: CmsContribution[] = [
  {
    id: 1,
    siteId: 1,
    channelId: 2,
    channelName: '新闻中心',
    title: '我的第一篇投稿',
    summary: '演示投稿数据',
    coverImage: null,
    body: '<p>投稿正文</p>',
    status: 'published',
    editorialStatus: 'clean',
    version: 1,
    rejectReason: null,
    publishedAt: '2024-06-01 10:00:00',
    viewCount: 88,
    createdAt: '2024-05-30 09:00:00',
    updatedAt: '2024-06-01 10:00:00',
  },
  {
    id: 2,
    siteId: 1,
    channelId: 3,
    channelName: '产品中心',
    title: '待审核的投稿示例',
    summary: null,
    coverImage: null,
    body: '<p>等待审核</p>',
    status: 'draft',
    editorialStatus: 'pending',
    version: 1,
    rejectReason: null,
    publishedAt: null,
    viewCount: 0,
    createdAt: '2024-06-02 14:00:00',
    updatedAt: '2024-06-02 14:00:00',
  },
  {
    id: 3,
    siteId: 1,
    channelId: 2,
    channelName: '新闻中心',
    title: '被驳回的投稿示例',
    summary: null,
    coverImage: null,
    body: '<p>需要修改</p>',
    status: 'draft',
    editorialStatus: 'rejected',
    version: 1,
    rejectReason: '内容与栏目主题不符，请调整后重新提交',
    publishedAt: null,
    viewCount: 0,
    createdAt: '2024-06-03 16:00:00',
    updatedAt: '2024-06-03 18:00:00',
  },
];
