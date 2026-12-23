import { sql, eq, gte, lte, desc } from 'drizzle-orm';
import { db } from '../../db';
import { aiMessages, aiConversations, aiProviderConfigs, users } from '../../db/schema';
import { parseDateRangeStart, parseDateRangeEnd } from '../../lib/datetime';
import { getAiReliability } from '../../lib/ai/reliability';
import { buildWhere } from '../../lib/where-helpers';
import { localDate } from '../../lib/datetime-sql';

export interface UsageRange {
  startDate?: string;
  endDate?: string;
}

/** 消息时间范围 WHERE（基于 ai_messages.created_at；两端为空时不加条件） */
function messageRangeWhere(range: UsageRange) {
  const start = parseDateRangeStart(range.startDate);
  const end = parseDateRangeEnd(range.endDate);
  return buildWhere(
    start ? gte(aiMessages.createdAt, start) : undefined,
    end ? lte(aiMessages.createdAt, end) : undefined,
  );
}

const MODEL_EXPR = sql<string>`coalesce(${aiMessages.model}, ${aiConversations.providerSnapshot}->>'model', '未知')`;
const TOTAL_TOKENS_EXPR = sql<number>`coalesce(sum(${aiMessages.tokensInput} + ${aiMessages.tokensOutput}),0)::int`;
/** 回复消息数（仅 assistant 角色，统一统计口径） */
const ASSISTANT_COUNT_EXPR = sql<number>`count(*) filter (where ${aiMessages.role} = 'assistant')::int`;
const AVG_TTFT_EXPR = sql<number | null>`round(avg(${aiMessages.ttftMs}))::int`;

/** 模型 → 单价 / 供应商映射（同名模型取第一个配置；配置的全部启用模型共用该配置单价） */
async function getModelPricingMap() {
  const configs = await db
    .select({
      models: aiProviderConfigs.models,
      providerId: aiProviderConfigs.providerId,
      priceInputPerM: aiProviderConfigs.priceInputPerM,
      priceOutputPerM: aiProviderConfigs.priceOutputPerM,
    })
    .from(aiProviderConfigs);
  const map = new Map<string, { provider: string; priceInputPerM: number | null; priceOutputPerM: number | null }>();
  for (const c of configs) {
    for (const model of c.models ?? []) {
      if (!map.has(model)) {
        map.set(model, {
          provider: c.providerId,
          priceInputPerM: c.priceInputPerM,
          priceOutputPerM: c.priceOutputPerM,
        });
      }
    }
  }
  return map;
}

/** 按单价估算成本（分）：tokens / 1,000,000 × 单价；未配置单价返回 null */
function estimateCostFen(
  tokensInput: number,
  tokensOutput: number,
  pricing?: { priceInputPerM: number | null; priceOutputPerM: number | null },
): number | null {
  if (!pricing || (pricing.priceInputPerM == null && pricing.priceOutputPerM == null)) return null;
  const inputCost = pricing.priceInputPerM != null ? (tokensInput / 1_000_000) * pricing.priceInputPerM : 0;
  const outputCost = pricing.priceOutputPerM != null ? (tokensOutput / 1_000_000) * pricing.priceOutputPerM : 0;
  return Math.round((inputCost + outputCost) * 100) / 100;
}

export async function getUsageOverview(range: UsageRange) {
  const msgWhere = messageRangeWhere(range);

  // 对话数 / 活跃用户：以「在范围内有消息」的对话为准
  const [aggMsg] = await db
    .select({
      totalMessages: ASSISTANT_COUNT_EXPR,
      tokensInput: sql<number>`coalesce(sum(${aiMessages.tokensInput}),0)::int`,
      tokensOutput: sql<number>`coalesce(sum(${aiMessages.tokensOutput}),0)::int`,
      avgTtftMs: AVG_TTFT_EXPR,
    })
    .from(aiMessages)
    .where(msgWhere);

  const [aggConv] = await db
    .select({
      totalConversations: sql<number>`count(distinct ${aiConversations.id})::int`,
      activeUsers: sql<number>`count(distinct ${aiConversations.userId})::int`,
    })
    .from(aiMessages)
    .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
    .where(msgWhere);

  return {
    totalConversations: aggConv?.totalConversations ?? 0,
    totalMessages: aggMsg?.totalMessages ?? 0,
    tokensInput: aggMsg?.tokensInput ?? 0,
    tokensOutput: aggMsg?.tokensOutput ?? 0,
    totalTokens: (aggMsg?.tokensInput ?? 0) + (aggMsg?.tokensOutput ?? 0),
    activeUsers: aggConv?.activeUsers ?? 0,
    avgTtftMs: aggMsg?.avgTtftMs ?? null,
  };
}

export async function getUsageByModel(range: UsageRange) {
  const rows = await db
    .select({
      model: MODEL_EXPR,
      messages: ASSISTANT_COUNT_EXPR,
      tokensInput: sql<number>`coalesce(sum(${aiMessages.tokensInput}),0)::int`,
      tokensOutput: sql<number>`coalesce(sum(${aiMessages.tokensOutput}),0)::int`,
      totalTokens: TOTAL_TOKENS_EXPR,
      avgTtftMs: AVG_TTFT_EXPR,
    })
    .from(aiMessages)
    .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
    .where(messageRangeWhere(range))
    .groupBy(MODEL_EXPR)
    .orderBy(desc(TOTAL_TOKENS_EXPR));

  const pricingMap = await getModelPricingMap();
  return rows.map((r) => {
    const pricing = pricingMap.get(r.model);
    return {
      ...r,
      provider: pricing?.provider ?? null,
      costFen: estimateCostFen(r.tokensInput, r.tokensOutput, pricing),
    };
  });
}

export async function getUsageByUser(range: UsageRange, limit = 10) {
  const rows = await db
    .select({
      userId: aiConversations.userId,
      username: users.username,
      nickname: users.nickname,
      conversations: sql<number>`count(distinct ${aiConversations.id})::int`,
      messages: ASSISTANT_COUNT_EXPR,
      totalTokens: TOTAL_TOKENS_EXPR,
    })
    .from(aiMessages)
    .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
    .innerJoin(users, eq(aiConversations.userId, users.id))
    .where(messageRangeWhere(range))
    .groupBy(aiConversations.userId, users.username, users.nickname)
    .orderBy(desc(TOTAL_TOKENS_EXPR))
    .limit(limit);
  return rows;
}

export async function getUsageTrend(range: UsageRange) {
  const dateExpr = localDate(aiMessages.createdAt);
  const rows = await db
    .select({
      date: dateExpr,
      messages: ASSISTANT_COUNT_EXPR,
      totalTokens: TOTAL_TOKENS_EXPR,
    })
    .from(aiMessages)
    .where(messageRangeWhere(range))
    .groupBy(dateExpr)
    .orderBy(dateExpr);
  return rows;
}

/** 仪表盘一次性聚合（概览 + 按模型 + 按用户 Top10 + 按日趋势 + 成功率/成本） */
export async function getUsageStats(range: UsageRange) {
  const [overview, byModel, byUser, trend, reliability] = await Promise.all([
    getUsageOverview(range),
    getUsageByModel(range),
    getUsageByUser(range, 10),
    getUsageTrend(range),
    getAiReliability(range.startDate, range.endDate),
  ]);
  const totalCostFen = Math.round(byModel.reduce((acc, m) => acc + (m.costFen ?? 0), 0) * 100) / 100;
  return {
    overview: { ...overview, totalCostFen, successRate: reliability.successRate },
    byModel,
    byUser,
    trend,
  };
}
