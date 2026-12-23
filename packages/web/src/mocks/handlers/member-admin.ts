import { mockVipRenewals } from '@/mocks/data/payment-contracts';
import { currentMockSession, isMockPlatformAdmin } from '@/mocks/utils/auth';
import {
  couponContract,
  memberContract,
  memberLevelContract,
  memberPointContract,
  memberRechargeContract,
  memberStatsContract,
  memberTagContract,
  memberWalletContract,
  memberFulfillmentContract,
  type MemberLevel,
  type MemberLoginLog,
  type MemberTag,
} from '@zenith/shared/member';
import { mock } from '@/mocks/utils/contract';
import { requireItem, updateItem } from '@/mocks/utils/crud';
import { badRequest, conflict, notFound, nextIdFrom } from '@/mocks/utils/handlers';
import { mockDateTime } from '../utils/date';
import { filterByKeyword } from '@/mocks/utils/filter';
import {
  memberView,
  mockMemberGrowthEvents,
  mockMembers,
  mockMemberLevels,
  mockMemberTags,
  mockMemberPointTxs,
  mockMemberWalletTxs,
  mockMemberCoupons,
  mockCoupons,
  mockMemberPointAccount,
  mockMemberWallet,
  mockMemberLoginLogs,
  mockMemberRecharges,
  mockMemberStatsOverview,
  mockMemberStatsCharts,
} from '../data/members';
import { mockResource } from '@/mocks/utils/resource';

/** 后台跨会员查询附加会员昵称（与服务端 leftJoin members 口径一致） */
function loginLogView(l: MemberLoginLog): MemberLoginLog {
  const m = mockMembers.find((x) => x.id === l.memberId);
  return { ...l, memberNickname: m?.nickname ?? null };
}

export const memberAdminHandlers = [
  mock(memberFulfillmentContract.walletTransaction, ({ params, request, ok }) => {
    const session = currentMockSession(request);
    if (!session || session.viewingTenantId != null || !isMockPlatformAdmin(session.user))
      return notFound('流水不存在', { status: 404 });
    const row = mockMemberWalletTxs.find((item) => item.id === params.id);
    return row ? ok({ ...row, paymentIntentNo: row.paymentIntentNo ?? null }) : notFound('流水不存在', { status: 404 });
  }),
  mock(memberFulfillmentContract.vipRenewal, ({ params, request, ok }) => {
    const session = currentMockSession(request);
    if (!session || session.viewingTenantId != null || !isMockPlatformAdmin(session.user))
      return notFound('续费记录不存在', { status: 404 });
    const row = mockVipRenewals.find((item) => item.id === params.id);
    return row
      ? ok({ ...row, memberName: mockMembers.find((member) => member.id === row.memberId)?.nickname ?? null })
      : notFound('续费记录不存在', { status: 404 });
  }),
  // ── 会员：批量操作（静态段先于 /:id）────────────────────────────────────────
  mock(memberContract.batchStatus, ({ body, ok }) => {
    for (const m of mockMembers) if (body.ids.includes(m.id)) m.status = body.status;
    return ok(null, `已更新 ${body.ids.length} 名会员状态`);
  }),
  mock(memberContract.batchLevel, ({ body, ok }) => {
    const level = mockMemberLevels.find((l) => l.id === body.levelId) ?? null;
    for (const m of mockMembers) {
      if (!body.ids.includes(m.id)) continue;
      m.levelId = level?.id ?? null;
      m.levelName = level?.name ?? null;
    }
    return ok(null, `已调整 ${body.ids.length} 名会员等级`);
  }),
  mock(memberContract.batchTags, ({ body, ok }) => {
    for (const id of body.ids) {
      const m = mockMembers.find((x) => x.id === id);
      if (!m) continue;
      if (!m.tags) m.tags = [];
      const tags = m.tags;
      const existing = new Set(tags.map((t) => t.id));
      for (const tid of body.tagIds) {
        if (existing.has(tid)) continue;
        const tag = mockMemberTags.find((t) => t.id === tid);
        if (tag) tags.push({ id: tag.id, name: tag.name, color: tag.color ?? null });
      }
    }
    return ok(null, `已为 ${body.ids.length} 名会员追加标签`);
  }),

  // ── 会员：列表 / 下拉 / 登录日志 / 概览 ─────────────────────────────────────
  mock(memberContract.list, ({ query, ok, paginate }) => {
    let list = mockMembers.map(memberView);
    if (query.keyword) {
      const kw = query.keyword.trim().toLowerCase();
      list = list.filter(
        (m) =>
          m.nickname.toLowerCase().includes(kw) ||
          (m.phone ?? '').includes(kw) ||
          (m.username ?? '').toLowerCase().includes(kw) ||
          (m.email ?? '').toLowerCase().includes(kw),
      );
    }
    if (query.status) list = list.filter((m) => m.status === query.status);
    if (query.levelId) list = list.filter((m) => m.levelId === query.levelId);
    if (query.tagId) list = list.filter((m) => (m.tags ?? []).some((t) => t.id === query.tagId));
    const sortBy = query.sortBy;
    if (sortBy === 'createdAt' || sortBy === 'pointBalance' || sortBy === 'walletBalance') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const cmp =
          sortBy === 'createdAt' ? a.createdAt.localeCompare(b.createdAt) : (a[sortBy] ?? 0) - (b[sortBy] ?? 0);
        return direction * cmp || b.id - a.id;
      });
    }
    return ok(paginate(list));
  }),
  mock(memberContract.options, ({ query, ok }) => {
    const kw = (query.keyword ?? '').trim().toLowerCase();
    const rows = mockMembers
      .filter(
        (m) =>
          !kw ||
          m.nickname.toLowerCase().includes(kw) ||
          (m.phone ?? '').includes(kw) ||
          (m.username ?? '').toLowerCase().includes(kw),
      )
      .slice(0, 20)
      .map((m) => ({ id: m.id, nickname: m.nickname, phone: m.phone, username: m.username, levelName: m.levelName }));
    return ok(rows);
  }),
  mock(memberContract.loginLogs, ({ query, ok, paginate }) => {
    let rows = mockMemberLoginLogs.map(loginLogView);
    if (query.status) rows = rows.filter((r) => r.status === query.status);
    if (query.keyword) {
      const kw = query.keyword.trim().toLowerCase();
      rows = rows.filter((r) => (r.memberNickname ?? '').toLowerCase().includes(kw));
    }
    if (query.sortBy === 'createdAt') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      rows = [...rows].sort((a, b) => direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id);
    }
    return ok(paginate(rows));
  }),
  mock(memberContract.overview, ({ params, ok }) => {
    const m = requireItem(mockMembers, params.id, '不存在', { status: 404 });
    return ok({
      member: memberView(m),
      points: mockMemberPointAccount,
      wallet: mockMemberWallet,
      recentPointTxs: mockMemberPointTxs.slice(0, 5),
      recentWalletTxs: mockMemberWalletTxs.slice(0, 5),
      recentLoginLogs: mockMemberLoginLogs.slice(0, 5).map(loginLogView),
      activeCouponCount: 2,
      loginLogCount: 8,
      checkinTotal: 15,
      inviteCode: 'ZENITH88',
      inviter: null,
      invitedCount: 2,
      mpFans: [{ id: 1, nickname: '小明', openid: 'oDemoFan0000000000000001' }],
    });
  }),

  // ── 会员：单条读写 ──────────────────────────────────────────────────────────
  mock(memberContract.detail, ({ params, ok }) => {
    const m = mockMembers.find((x) => x.id === params.id);
    return m ? ok(memberView(m)) : notFound('会员不存在', { status: 404 });
  }),
  mock(memberContract.create, ({ ok }) => ok(memberView(mockMembers[0]), '创建成功')),
  mock(memberContract.setStatus, ({ params, body, ok }) => {
    const m = requireItem(mockMembers, params.id, '会员不存在', { status: 404 });
    m.status = body.status;
    return ok(memberView(m), '已更新');
  }),
  mock(memberContract.resetPassword, ({ ok }) => ok(null, '密码已重置')),
  mock(memberContract.adjustGrowth, ({ params, body, ok }) => {
    const m = requireItem(mockMembers, params.id, '会员不存在', { status: 404 });
    const growthBefore = m.growthValue;
    const levelBefore = m.levelId;
    m.growthValue = Math.max(0, m.growthValue + body.delta);
    // 与后端一致：按成长值门槛自动重定级
    const lvl = [...mockMemberLevels]
      .filter((l) => l.status === 'enabled' && l.growthThreshold <= m.growthValue)
      .sort((a, b) => b.growthThreshold - a.growthThreshold)[0];
    m.levelId = lvl?.id ?? null;
    m.levelName = lvl?.name ?? null;
    if (growthBefore !== m.growthValue || levelBefore !== m.levelId) {
      const sourceRef = { type: 'member.member', key: String(m.id) } as const;
      mockMemberGrowthEvents.push({
        id: `member-growth:${mockMemberGrowthEvents.length + 1}`,
        eventType: 'member.growth.changed',
        occurredAt: new Date().toISOString(),
        sourceRef,
        subjectRefs: [{ ...sourceRef, role: 'primary' }],
        visibility: 'restricted',
        payload: { reason: 'admin', growthBefore, growthAfter: m.growthValue, levelBefore, levelAfter: m.levelId },
      });
    }
    return ok(memberView(m), '已调整');
  }),
  mock(memberContract.setTags, ({ params, body, ok }) => {
    const m = requireItem(mockMembers, params.id, '会员不存在', { status: 404 });
    m.tags = body.tagIds
      .map((tid) => mockMemberTags.find((t) => t.id === tid))
      .filter((t): t is NonNullable<typeof t> => !!t)
      .map((t) => ({ id: t.id, name: t.name, color: t.color ?? null }));
    return ok(memberView(m), '已更新');
  }),
  mock(memberContract.update, ({ params, body, ok }) => {
    const m = updateItem(mockMembers, params.id, body, {
      notFoundMessage: '会员不存在',
      now: mockDateTime,
      init: { status: 404 },
    });
    return ok(memberView(m), '更新成功');
  }),
  mock(memberContract.remove, ({ ok }) => ok(null, '删除成功')),

  // ── 会员标签 ─────────────────────────────────────────────────────────────
  mock(memberTagContract.list, ({ ok }) => ok(mockMemberTags)),
  mock(memberTagContract.create, ({ body, ok }) => {
    const created: MemberTag = {
      id: nextIdFrom(mockMemberTags),
      name: body.name,
      color: body.color ?? 'blue',
      description: body.description ?? null,
      sort: body.sort ?? 0,
      status: body.status ?? 'enabled',
      memberCount: 0,
      createdAt: mockDateTime(),
      updatedAt: mockDateTime(),
    };
    mockMemberTags.push(created);
    return ok(created, '创建成功');
  }),
  mock(memberTagContract.update, ({ params, body, ok }) => {
    const t = updateItem(mockMemberTags, params.id, body, {
      notFoundMessage: '标签不存在',
      now: mockDateTime,
      init: { status: 404 },
    });
    return ok(t, '更新成功');
  }),
  mock(memberTagContract.remove, ({ params, ok }) => {
    const idx = mockMemberTags.findIndex((x) => x.id === params.id);
    if (idx >= 0) {
      const [removed] = mockMemberTags.splice(idx, 1);
      for (const m of mockMembers) m.tags = (m.tags ?? []).filter((t) => t.id !== removed.id);
    }
    return ok(null, '删除成功');
  }),

  // ── 会员充值记录 ─────────────────────────────────────────────────────────────
  mock(memberRechargeContract.list, ({ query, ok, paginate }) => {
    let rows = mockMemberRecharges;
    if (query.status) rows = rows.filter((r) => r.status === query.status);
    if (query.channel) rows = rows.filter((r) => r.channel === query.channel);
    if (query.keyword) {
      const kw = query.keyword.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.memberNickname ?? '').toLowerCase().includes(kw) ||
          (r.memberPhone ?? '').includes(kw) ||
          r.orderNo.toLowerCase().includes(kw),
      );
    }
    if (query.sortBy) {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      rows = [...rows].sort((a, b) => {
        if (query.sortBy === 'amount') return direction * (a.amount - b.amount) || b.id - a.id;
        const left = query.sortBy === 'paidAt' ? a.paidAt : a.createdAt;
        const right = query.sortBy === 'paidAt' ? b.paidAt : b.createdAt;
        if (left == null || right == null) return Number(left == null) - Number(right == null) || b.id - a.id;
        return direction * left.localeCompare(right) || b.id - a.id;
      });
    }
    return ok(paginate(rows));
  }),

  // ── 会员看板 ─────────────────────────────────────────────────────────────
  mock(memberStatsContract.overview, ({ ok }) => ok(mockMemberStatsOverview)),
  mock(memberStatsContract.charts, ({ ok }) => ok(mockMemberStatsCharts)),

  // ── 会员等级 ─────────────────────────────────────────────────────────────
  mock(memberLevelContract.list, ({ ok }) => ok(mockMemberLevels)),
  ...mockResource(memberLevelContract, {
    store: mockMemberLevels,
    notFound: '会员等级不存在',
    exclude: ['list', 'create', 'remove'],
  }),
  mock(memberLevelContract.create, ({ body, ok }) => {
    const created: MemberLevel = {
      id: nextIdFrom(mockMemberLevels),
      name: body.name,
      level: body.level,
      growthThreshold: body.growthThreshold,
      discount: body.discount,
      icon: body.icon ?? null,
      benefits: body.benefits ?? [],
      description: body.description ?? null,
      sort: body.sort ?? 0,
      status: body.status ?? 'enabled',
      memberCount: 0,
      createdAt: mockDateTime(),
      updatedAt: mockDateTime(),
    };
    mockMemberLevels.push(created);
    return ok(created, '创建成功');
  }),
  mock(memberLevelContract.remove, ({ params, ok }) => {
    const idx = mockMemberLevels.findIndex((l) => l.id === params.id);
    if (idx >= 0) mockMemberLevels.splice(idx, 1);
    return ok(null, '删除成功');
  }),

  // ── 会员积分 ─────────────────────────────────────────────────────────────
  mock(memberPointContract.transactions, ({ query, ok, paginate }) => {
    let rows = mockMemberPointTxs;
    if (query.type) rows = rows.filter((r) => r.type === query.type);
    return ok(paginate(rows));
  }),
  mock(memberPointContract.account, ({ params, ok }) => ok({ ...mockMemberPointAccount, memberId: params.id })),
  mock(memberPointContract.adjust, ({ body, ok }) => {
    const previous =
      body.requestId &&
      mockMemberPointTxs.find(
        (row) => row.memberId === body.memberId && row.bizType === 'admin_adjust' && row.bizId === body.requestId,
      );
    if (previous) {
      return previous.amount === body.delta
        ? ok({ ...mockMemberPointAccount, memberId: body.memberId }, '已调整')
        : conflict('同一积分来源的变动量不一致', { status: 409 });
    }
    if (mockMemberPointAccount.balance + body.delta < 0) return badRequest('积分余额不足', { status: 400 });
    mockMemberPointAccount.balance += body.delta;
    if (body.delta > 0) mockMemberPointAccount.totalEarned += body.delta;
    else mockMemberPointAccount.totalSpent += -body.delta;
    mockMemberPointTxs.unshift({
      id: nextIdFrom(mockMemberPointTxs),
      memberId: body.memberId,
      type: 'adjust',
      amount: body.delta,
      balanceAfter: mockMemberPointAccount.balance,
      bizType: 'admin_adjust',
      bizId: body.requestId ?? null,
      remark: body.remark ?? null,
      memberName: mockMembers.find((m) => m.id === body.memberId)?.nickname,
      createdAt: mockDateTime(),
    });
    return ok({ ...mockMemberPointAccount, memberId: body.memberId }, '已调整');
  }),

  // ── 会员钱包 ─────────────────────────────────────────────────────────────
  mock(memberWalletContract.transactions, ({ query, ok, paginate }) => {
    let rows = mockMemberWalletTxs;
    if (query.type) rows = rows.filter((r) => r.type === query.type);
    return ok(paginate(rows));
  }),
  mock(memberWalletContract.account, ({ params, ok }) => ok({ ...mockMemberWallet, memberId: params.id })),
  mock(memberWalletContract.adjust, ({ body, ok }) => {
    mockMemberWallet.balance += body.amount;
    mockMemberWalletTxs.unshift({
      id: nextIdFrom(mockMemberWalletTxs),
      memberId: body.memberId,
      type: 'adjust',
      amount: body.amount,
      balanceAfter: mockMemberWallet.balance,
      bizType: 'admin_adjust',
      bizId: null,
      remark: body.remark ?? null,
      memberName: mockMembers.find((m) => m.id === body.memberId)?.nickname,
      createdAt: mockDateTime(),
    });
    return ok({ ...mockMemberWallet, memberId: body.memberId }, '已调整');
  }),
  mock(memberWalletContract.refund, ({ body, ok }) => {
    mockMemberWallet.balance += body.amount;
    mockMemberWalletTxs.unshift({
      id: nextIdFrom(mockMemberWalletTxs),
      memberId: body.memberId,
      type: 'refund',
      amount: body.amount,
      balanceAfter: mockMemberWallet.balance,
      bizType: 'admin_refund',
      bizId: body.bizId ?? null,
      remark: body.remark,
      memberName: mockMembers.find((m) => m.id === body.memberId)?.nickname,
      createdAt: mockDateTime(),
    });
    return ok({ ...mockMemberWallet, memberId: body.memberId }, '已退款');
  }),

  // ── 优惠券（/records、/code、/redeem 必须在 /:id 之前）────────────────────
  mock(couponContract.records, ({ query, ok, paginate }) => {
    let rows = mockMemberCoupons;
    if (query.couponId) rows = rows.filter((r) => r.couponId === query.couponId);
    if (query.status) rows = rows.filter((r) => r.status === query.status);
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    if (query.sortBy === 'receivedAt')
      rows = [...rows].sort((a, b) => direction * a.receivedAt.localeCompare(b.receivedAt) || b.id - a.id);
    else if (query.sortBy === 'usedAt')
      rows = [...rows].sort((a, b) => direction * (a.usedAt ?? '').localeCompare(b.usedAt ?? '') || b.id - a.id);
    else if (query.sortBy === 'expireAt')
      rows = [...rows].sort((a, b) => direction * (a.expireAt ?? '').localeCompare(b.expireAt ?? '') || b.id - a.id);
    return ok(paginate(rows));
  }),
  mock(couponContract.revokeRecord, ({ params, ok }) => {
    const mc = requireItem(mockMemberCoupons, params.id, '领券记录不存在', { status: 404 });
    if (mc.status === 'revoked') return ok(null, '券码已作废');
    if (mc.status !== 'unused') return conflict('只有未使用且未被订单占用的券可作废', { status: 409 });
    mc.status = 'revoked';
    return ok(null, '券码已作废');
  }),
  mock(couponContract.byCode, ({ params, ok }) => {
    const mc = mockMemberCoupons.find((c) => c.code === params.code);
    if (!mc) return notFound('券码不存在', { status: 404 });
    return ok(mc);
  }),
  mock(couponContract.redeem, ({ body, ok }) => {
    const mc = mockMemberCoupons.find((c) => c.code === body.code);
    if (!mc) return notFound('券码不存在', { status: 404 });
    if (mc.status !== 'unused') return badRequest('优惠券不可用', { status: 400 });
    mc.status = 'used';
    mc.usedAt = mockDateTime();
    return ok(mc, '核销成功');
  }),
  mock(couponContract.list, ({ query, ok, paginate }) => {
    let rows = mockCoupons;
    if (query.keyword) rows = filterByKeyword(rows, query.keyword, [(c) => c.name]);
    if (query.status) rows = rows.filter((c) => c.status === query.status);
    if (query.type) rows = rows.filter((c) => c.type === query.type);
    if (query.sortBy) {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      rows = [...rows].sort((a, b) => {
        if (query.sortBy === 'faceValue') return direction * (a.faceValue - b.faceValue) || b.id - a.id;
        if (query.sortBy === 'threshold') return direction * (a.threshold - b.threshold) || b.id - a.id;
        if (query.sortBy === 'totalQuantity') return direction * (a.totalQuantity - b.totalQuantity) || b.id - a.id;
        if (query.sortBy === 'issuedQuantity') return direction * (a.issuedQuantity - b.issuedQuantity) || b.id - a.id;
        return direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id;
      });
    }
    return ok(paginate(rows));
  }),
  ...mockResource(couponContract, {
    store: mockCoupons,
    notFound: '优惠券不存在',
    exclude: ['list', 'create', 'remove'],
  }),
  mock(couponContract.issue, ({ params, body, ok }) => {
    const coupon = requireItem(mockCoupons, params.id, '优惠券不存在', { status: 404 });
    coupon.issuedQuantity += 1;
    const issued = {
      id: nextIdFrom(mockMemberCoupons),
      couponId: coupon.id,
      memberId: body.memberId,
      code: `CP${Date.now().toString(16).toUpperCase()}`,
      status: 'unused' as const,
      receivedAt: mockDateTime(),
      usedAt: null,
      expireAt: '2027-01-01 00:00:00',
      coupon,
      memberName: mockMembers.find((m) => m.id === body.memberId)?.nickname,
      createdAt: mockDateTime(),
    };
    mockMemberCoupons.unshift(issued);
    return ok(issued, '发券成功');
  }),
  mock(couponContract.create, ({ ok }) => ok(mockCoupons[0], '创建成功')),
  mock(couponContract.remove, ({ ok }) => ok(null, '删除成功')),
];
