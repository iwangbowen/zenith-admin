import { MOCK_ORIGIN } from '@/mocks/utils/origin';
/**
 * 行为中心阶段 1（用户分群 + 事件分析工作台 + 漏斗/留存新参数）MSW handler 冒烟测试。
 * 直接驱动 handler.run() 找到首个匹配并解析响应，校验：
 *  - 用户分群 CRUD（含重名 400）+ 成员分页 + 物化提交异步任务
 *  - 事件分析工作台按维度/指标聚合
 *  - 漏斗新增 conversionWindowHours/segmentId 参数透传 + averageConversionMs 字段
 *  - 留存双口径 mode 参数回显
 */
import { describe, it, expect } from 'vitest';
import { analyticsHandlers } from '@/mocks/handlers/analytics';
import { mockMembers, mockMemberCoupons } from '@/mocks/data/members';
import { mockVipRenewals } from '@/mocks/data/payment-contracts';
import { mockDateTimeOffset } from '@/mocks/utils/date';

const ORIGIN = MOCK_ORIGIN;

// oxlint-disable-next-line typescript/no-explicit-any -- 测试中按需访问任意 data 形状
interface ApiEnvelope {
  code: number;
  message: string;
  data: any;
}

async function call(method: string, path: string, body?: unknown): Promise<ApiEnvelope> {
  for (const h of analyticsHandlers) {
    const request = new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(method !== 'GET' ? { 'idempotency-key': crypto.randomUUID() } : {}),
      },
      body: body != null ? JSON.stringify(body) : undefined,
    });
    const res = await (h as unknown as { run: (a: unknown) => Promise<{ response?: Response } | null> }).run({
      request,
      requestId: `t-${Math.random()}`,
    });
    if (res?.response) return res.response.json() as Promise<ApiEnvelope>;
  }
  throw new Error(`no handler matched ${method} ${path}`);
}

describe('用户分群 CRUD + 物化 handlers smoke', () => {
  it('列表返回预置分群', async () => {
    const j = await call('GET', '/api/analytics/segments?page=1&pageSize=20');
    expect(j.code).toBe(0);
    expect(j.data.total).toBeGreaterThan(0);
  });

  it('创建 / 更新 / 删除', async () => {
    const created = await call('POST', '/api/analytics/segments', {
      name: '测试分群_msw',
      status: 'enabled',
      rules: { operator: 'AND', conditions: [{ type: 'event', eventName: 'view', days: 7 }] },
    });
    expect(created.code).toBe(0);
    const id = created.data.id;
    expect(created.data.estimatedSize).toBe(0);
    expect(created.data.snapshotAt).toBeNull();

    const updated = await call('PUT', `/api/analytics/segments/${id}`, { description: '更新后的描述' });
    expect(updated.data.description).toBe('更新后的描述');

    const deleted = await call('DELETE', `/api/analytics/segments/${id}`);
    expect(deleted.code).toBe(0);
    const detail = await call('GET', `/api/analytics/segments/${id}`);
    expect(detail.code).toBe(404);
  });

  it('重名分群创建返回 400', async () => {
    const rules = { operator: 'AND' as const, conditions: [{ type: 'event' as const, eventName: 'view', days: 7 }] };
    await call('POST', '/api/analytics/segments', { name: 'dup_segment_msw', status: 'enabled', rules });
    const dup = await call('POST', '/api/analytics/segments', { name: 'dup_segment_msw', status: 'enabled', rules });
    expect(dup.code).toBe(400);
  });

  it('规则为空时创建返回 400', async () => {
    const j = await call('POST', '/api/analytics/segments', {
      name: '空规则分群',
      status: 'enabled',
      rules: { operator: 'AND', conditions: [] },
    });
    expect(j.code).toBe(400);
  });

  it('物化满足会员业务属性且未停用的会员', async () => {
    const created = await call('POST', '/api/analytics/segments', {
      name: '会员业务属性分群',
      status: 'enabled',
      rules: {
        operator: 'AND',
        conditions: [
          { type: 'member', field: 'tagId', op: 'eq', value: 1 },
          { type: 'member', field: 'pointsBalance', op: 'gte', value: 1000 },
        ],
      },
    });
    expect(created.code).toBe(0);
    const id = created.data.id;
    expect((await call('POST', `/api/analytics/segments/${id}/materialize`)).code).toBe(0);
    const members = await call('GET', `/api/analytics/segments/${id}/members?page=1&pageSize=20`);
    expect(members.data.list).toEqual([
      expect.objectContaining({ distinctId: 'm:1', identityType: 'member', memberId: 1 }),
    ]);
    await call('DELETE', `/api/analytics/segments/${id}`);
  });

  it('使用演示会员注册、可用券、积分与 VIP 的实际到期数据', async () => {
    const member = mockMembers[0];
    const coupon = mockMemberCoupons.find((item) => item.memberId === member.id && item.status === 'unused')!;
    const vip = mockVipRenewals.find((item) => item.memberId === member.id)!;
    const saved = [member.createdAt, coupon.expireAt, vip.vipExpireAfter] as const;
    member.createdAt = mockDateTimeOffset(-86_400_000);
    coupon.expireAt = mockDateTimeOffset(86_400_000);
    vip.vipExpireAfter = mockDateTimeOffset(86_400_000);
    try {
      const created = await call('POST', '/api/analytics/segments', {
        name: '会员业务到期属性分群',
        status: 'enabled',
        rules: {
          operator: 'AND',
          conditions: [
            'registeredWithinDays',
            'pointsExpiringWithinDays',
            'couponExpiringWithinDays',
            'vipExpiringWithinDays',
          ].map((field) => ({ type: 'member', field, op: 'eq', value: 10 })),
        },
      });
      expect(created.code).toBe(0);
      const id = created.data.id;
      expect((await call('POST', `/api/analytics/segments/${id}/materialize`)).code).toBe(0);
      const members = await call('GET', `/api/analytics/segments/${id}/members?page=1&pageSize=20`);
      expect(members.data.list).toEqual([expect.objectContaining({ distinctId: `m:${member.id}` })]);
      await call('DELETE', `/api/analytics/segments/${id}`);
    } finally {
      [member.createdAt, coupon.expireAt, vip.vipExpireAfter] = saved;
    }
  });

  it.each([0, 366, 1.5])('拒绝无效会员时间窗 %d', async (value) => {
    const reply = await call('POST', '/api/analytics/segments', {
      name: '非法会员业务属性',
      rules: { operator: 'AND', conditions: [{ type: 'member', field: 'registeredWithinDays', op: 'eq', value }] },
    });
    expect(reply.code).toBe(400);
  });

  it('成员分页返回列表', async () => {
    const list = await call('GET', '/api/analytics/segments?page=1&pageSize=1');
    const id = list.data.list[0].id;
    const j = await call('GET', `/api/analytics/segments/${id}/members?page=1&pageSize=20`);
    expect(j.code).toBe(0);
    expect(Array.isArray(j.data.list)).toBe(true);
  });

  it('物化提交后返回 AsyncTask（异步任务化）并刷新快照人数', async () => {
    const list = await call('GET', '/api/analytics/segments?page=1&pageSize=1');
    const id = list.data.list[0].id;
    const j = await call('POST', `/api/analytics/segments/${id}/materialize`);
    expect(j.code).toBe(0);
    expect(j.data.taskType).toBe('analytics-segment-materialize');
    expect(['pending', 'running']).toContain(j.data.status);
    expect(j.data.payload.segmentId).toBe(id);

    const detail = await call('GET', `/api/analytics/segments/${id}`);
    expect(detail.data.snapshotAt).not.toBeNull();
    expect(detail.data.estimatedSize).toBeGreaterThan(0);
  });

  it('物化不存在的分群返回 404', async () => {
    const j = await call('POST', '/api/analytics/segments/999999/materialize');
    expect(j.code).toBe(404);
  });
});

describe('通用事件分析工作台 handler smoke', () => {
  it('按 eventName 分组返回聚合行，且 queryMeta 回显 groupBy/metric/区间', async () => {
    const j = await call('POST', '/api/analytics/events/query', { groupBy: ['eventName'], metric: 'events', days: 30 });
    expect(j.code).toBe(0);
    expect(Array.isArray(j.data.list)).toBe(true);
    expect(j.data.queryMeta.groupBy).toEqual(['eventName']);
    expect(j.data.queryMeta.metric).toBe('events');
    expect(typeof j.data.total).toBe('number');
  });

  it('metric=uv 时按 distinctId/userId 去重计数', async () => {
    const j = await call('POST', '/api/analytics/events/query', { groupBy: ['source'], metric: 'uv', days: 30 });
    expect(j.code).toBe(0);
    expect(j.data.queryMeta.metric).toBe('uv');
  });

  it('按 page/pageSize 分页：单页行数不超过 pageSize，total 仍是全量分组数', async () => {
    const j = await call('POST', '/api/analytics/events/query', {
      groupBy: ['eventName'],
      metric: 'events',
      days: 30,
      page: 1,
      pageSize: 2,
    });
    expect(j.data.list.length).toBeLessThanOrEqual(2);
    expect(j.data.page).toBe(1);
    expect(j.data.pageSize).toBe(2);
    expect(j.data.total).toBeGreaterThanOrEqual(j.data.list.length);
  });

  it('第 2 页返回与第 1 页不同的行（分页真的生效，而不是每页都给同一批）', async () => {
    const body = { groupBy: ['eventName'], metric: 'events', days: 30, pageSize: 1 };
    const p1 = await call('POST', '/api/analytics/events/query', { ...body, page: 1 });
    const p2 = await call('POST', '/api/analytics/events/query', { ...body, page: 2 });
    if (p1.data.total > 1) {
      expect(p2.data.list[0]).not.toEqual(p1.data.list[0]);
    }
  });
});

describe('漏斗 handler — 转化窗口 / 对比轴 / averageConversionMs', () => {
  it('无对比时返回单条 __overall__ 序列，每步含 averageConversionMs（首步为 null）', async () => {
    const j = await call('POST', '/api/analytics/funnel', {
      steps: [
        { label: '浏览', eventName: 'view' },
        { label: '下单', eventName: 'order' },
      ],
      conversionWindowHours: 48,
      days: 30,
    });
    expect(j.code).toBe(0);
    expect(j.data.series).toHaveLength(1);
    expect(j.data.series[0].key).toBe('__overall__');
    expect(j.data.series[0].steps[0].averageConversionMs).toBeNull();
    expect(j.data.series[0].steps[1]).toHaveProperty('averageConversionMs');
  });

  it('分群对比时按分群数返回多条序列并回显对比轴', async () => {
    const comparison = { type: 'segments', segmentIds: [1, 2] };
    const j = await call('POST', '/api/analytics/funnel', {
      steps: [
        { label: '浏览', eventName: 'view' },
        { label: '下单', eventName: 'order' },
      ],
      comparison,
      days: 30,
    });
    expect(j.code).toBe(0);
    expect(j.data.series).toHaveLength(2);
    expect(j.data.series.map((s: { key: string }) => s.key)).toEqual(['segment:1', 'segment:2']);
    expect(j.data.comparison).toEqual(comparison);
  });
});

describe('留存 handler — POST 查询体 + 双口径回显', () => {
  it('默认 mode=first_seen，返回 series 结构', async () => {
    const j = await call('POST', '/api/analytics/retention', { days: 14, periodType: 'day' });
    expect(j.code).toBe(0);
    expect(j.data.mode).toBe('first_seen');
    expect(Array.isArray(j.data.series)).toBe(true);
    expect(j.data.series[0]).toHaveProperty('averages');
  });

  it('显式传入 mode=window_first 时回显对应口径', async () => {
    const j = await call('POST', '/api/analytics/retention', { days: 14, mode: 'window_first' });
    expect(j.code).toBe(0);
    expect(j.data.mode).toBe('window_first');
  });

  it('维度拆分时返回多条序列', async () => {
    const j = await call('POST', '/api/analytics/retention', {
      days: 14,
      comparison: { type: 'dimension', dimension: 'deviceType' },
    });
    expect(j.code).toBe(0);
    expect(j.data.series.length).toBeGreaterThan(1);
  });
});

describe('下钻 / 获客 handler', () => {
  it('下钻返回分页用户列表与命中人数', async () => {
    const j = await call('POST', '/api/analytics/drill-users', {
      context: {
        type: 'funnel',
        days: 7,
        steps: [
          { label: 'A', pagePath: '/' },
          { label: 'B', pagePath: '/b' },
        ],
        stepIndex: 1,
        outcome: 'dropped',
      },
      page: 1,
      pageSize: 20,
    });
    expect(j.code).toBe(0);
    expect(j.data).toHaveProperty('matchedUsers');
    expect(Array.isArray(j.data.list)).toBe(true);
  });

  it('获客报表回显归因模型与维度', async () => {
    const j = await call('GET', '/api/analytics/acquisition?dimension=channel&model=first_touch&days=30');
    expect(j.code).toBe(0);
    expect(j.data.model).toBe('first_touch');
    expect(j.data.dimension).toBe('channel');
    expect(j.data.rows.length).toBeGreaterThan(0);
  });
});
