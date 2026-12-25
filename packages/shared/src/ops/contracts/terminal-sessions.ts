import * as z from 'zod';
import { keywordQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { TERMINAL_SESSION_KINDS } from '../constants';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 活动终端会话（管理员监控视图） */
export const terminalSessionSchema = z
  .object({
    sessionId: z.string(),
    userId: z.int(),
    username: z.string(),
    kind: z.enum(TERMINAL_SESSION_KINDS).meta({ description: '会话类型：本地 / SSH / Docker / 数据库' }),
    label: z.string().meta({ description: '展示标签：本地为 shell 名，SSH 为 user@host，Docker 为容器名' }),
    clientIp: z.string(),
    cols: z.int(),
    rows: z.int(),
    connected: z.boolean().meta({ description: '客户端当前是否在线（断线保活期间为 false）' }),
    observerCount: z.int().meta({ description: '当前监控该会话的管理员数量' }),
    takenOver: z.boolean().meta({ description: '是否正被管理员接管输入' }),
    startedAt: z.string(),
    lastActivityAt: z.string(),
    idleSeconds: z.int().meta({ description: '距最近活跃的秒数' }),
    durationSeconds: z.int().meta({ description: '会话已持续秒数' }),
  })
  .meta({ id: 'TerminalSession' });

export type TerminalSession = z.infer<typeof terminalSessionSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const terminalSessionSortFields = ['idleSeconds', 'startedAt', 'cols'] as const;

export const terminalSessionListQuery = paginationQuery.extend({
  sortBy: z.enum(terminalSessionSortFields).optional().meta({ description: '排序字段，默认按会话注册顺序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认升序' }),
  keyword: keywordQuery(),
  kind: queryEnum(TERMINAL_SESSION_KINDS),
});

export const terminalSessionIdParam = z.object({
  sessionId: z.string().min(1).meta({ description: '终端会话 ID', example: 'tab-1-1700000000000' }),
});

export const terminalSessionContract = defineContract(
  '/api/terminal-sessions',
  {
    list: op.get('/', {
      access: { permission: 'system:terminal:monitor', platformOnly: 'multi-tenant' },
      query: terminalSessionListQuery,
      response: paginated(terminalSessionSchema),
      summary: '活动终端会话列表',
    }),
    terminate: op.post('/{sessionId}/terminate', {
      access: { permission: 'system:terminal:monitor', platformOnly: 'multi-tenant' },
      audit: '强制终止终端会话',
      params: terminalSessionIdParam,
      summary: '强制终止终端会话',
      command: { type: 'terminal.sessions.sessionId.terminate.post', execution: 'sync', idempotency: 'natural' },
    }),
  },
  { auditModule: 'Web 终端', tags: ['TerminalSessions'] },
);
