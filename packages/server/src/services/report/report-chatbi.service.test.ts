import { describe, expect, it } from 'vitest';
import { HTTPException } from 'hono/http-exception';
import {
  assertChatbiSqlColumns,
  chatbiSavedResourceMarker,
  isChatbiSessionAccessible,
  maskChatbiResultValue,
  parseChatbiStructuredOutput,
} from './report-chatbi.service';
import type { ReportChatbiContextSnapshot } from '@zenith/shared/report';

const snapshot: ReportChatbiContextSnapshot = {
  datasourceId: 1,
  datasourceName: '内置主库',
  datasourceType: 'sql',
  datasetId: 6,
  frozenAt: '2026-12-13 10:00:00',
  tables: [
    {
      name: 'departments',
      columns: [
        { name: 'id', type: 'integer' },
        { name: 'name', type: 'text' },
      ],
    },
    {
      name: 'users',
      columns: [
        { name: 'id', type: 'integer' },
        { name: 'department_id', type: 'integer' },
        { name: 'nickname', type: 'text' },
      ],
    },
  ],
};

describe('ChatBI SQL column guard', () => {
  it('rejects SELECT * expansion that would bypass column minimisation', () => {
    expect(() => assertChatbiSqlColumns('SELECT * FROM users', snapshot)).toThrow(/SELECT \*/);
    expect(() => assertChatbiSqlColumns('SELECT u.* FROM users u', snapshot)).toThrow(/SELECT \*/);
    expect(() => assertChatbiSqlColumns('SELECT DISTINCT ON (u.id) u.* FROM users u', snapshot)).toThrow(/SELECT \*/);
  });
  it('rejects PII columns and columns outside the frozen context', () => {
    expect(() => assertChatbiSqlColumns('SELECT email FROM users', snapshot)).toThrow(/敏感字段/);
    expect(() => assertChatbiSqlColumns('SELECT u.mobile_phone FROM users u', snapshot)).toThrow(/敏感字段/);
    expect(() => assertChatbiSqlColumns('SELECT u.password_hash FROM users u', snapshot)).toThrow(/冻结上下文之外/);
    expect(() =>
      assertChatbiSqlColumns(
        'SELECT u.nickname, d.name FROM users u JOIN departments d ON d.id = u.department_id',
        snapshot,
      ),
    ).not.toThrow();
    expect(() => assertChatbiSqlColumns('SELECT public.users.id FROM public.users', snapshot)).not.toThrow();
  });
  it('does not treat string literals, comments or aggregate stars as column references', () => {
    expect(() =>
      assertChatbiSqlColumns("SELECT u.nickname FROM users u WHERE u.nickname = 'email'", snapshot),
    ).not.toThrow();
    expect(() => assertChatbiSqlColumns('SELECT /* SELECT * */ u.nickname FROM users u', snapshot)).not.toThrow();
    expect(() => assertChatbiSqlColumns('SELECT count(*) FROM users', snapshot)).not.toThrow();
    expect(() => assertChatbiSqlColumns('SELECT u.id * 2 FROM users u', snapshot)).not.toThrow();
  });
  it('masks PII keys recursively before storing a result sample', () => {
    expect(
      maskChatbiResultValue({
        nickname: 'qa',
        email: 'qa@example.com',
        profile: { phone: '13800000000', city: '上海' },
      }),
    ).toEqual({
      nickname: 'qa',
      email: '***',
      profile: { phone: '***', city: '上海' },
    });
  });
});

describe('ChatBI structured output', () => {
  it('accepts only the strict governed response contract', () => {
    const output = parseChatbiStructuredOutput(
      JSON.stringify({
        sql: 'SELECT id FROM orders',
        chart: { type: 'bar', title: '订单', categoryField: 'id', valueFields: ['id'], options: {} },
        title: '订单分析',
        explanation: '按订单展示',
      }),
    );
    expect(output.sql).toBe('SELECT id FROM orders');
    expect(output.chart?.type).toBe('bar');
  });

  it('surfaces malformed or extra model output as an explicit error', () => {
    for (const value of [
      'not json',
      '{"sql":"SELECT 1"}',
      '{"sql":"SELECT 1","chart":null,"title":"x","explanation":"x","apiKey":"secret"}',
    ]) {
      expect(() => parseChatbiStructuredOutput(value)).toThrow(HTTPException);
    }
  });
});

describe('ChatBI session access', () => {
  const session = { tenantId: 8, userId: 10 };

  it('requires both the active tenant and owner by default', () => {
    expect(isChatbiSessionAccessible(session, { tenantId: 8, userId: 10 }, false)).toBe(true);
    expect(isChatbiSessionAccessible(session, { tenantId: 8, userId: 11 }, false)).toBe(false);
    expect(isChatbiSessionAccessible(session, { tenantId: 9, userId: 10 }, false)).toBe(false);
  });

  describe('ChatBI save idempotency', () => {
    it('uses a stable marker per message and resource type', () => {
      expect(chatbiSavedResourceMarker(42, 'dataset')).toBe('chatbi-dataset-message:42');
      expect(chatbiSavedResourceMarker(42, 'dataset')).toBe(chatbiSavedResourceMarker(42, 'dataset'));
      expect(chatbiSavedResourceMarker(42, 'dashboard')).not.toBe(chatbiSavedResourceMarker(42, 'dataset'));
      expect(chatbiSavedResourceMarker(43, 'dataset')).not.toBe(chatbiSavedResourceMarker(42, 'dataset'));
    });
  });

  it('allows an explicit manager only inside the active tenant', () => {
    expect(isChatbiSessionAccessible(session, { tenantId: 8, userId: 11 }, true)).toBe(true);
    expect(isChatbiSessionAccessible(session, { tenantId: 9, userId: 11 }, true)).toBe(false);
  });
});
