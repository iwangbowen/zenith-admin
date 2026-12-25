import * as z from 'zod';
import { defineContract, op } from '../../core/contract';
import { FIREWALL_DIRECTIONS, FIREWALL_PROTOCOLS, FIREWALL_RULE_TYPES, FIREWALL_TYPES } from '../constants';
import { addFirewallRuleSchema } from '../validation';
import { hostQuery } from './ops-hosts';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const firewallStatusSchema = z
  .object({
    enabled: z.boolean(),
    type: z.enum(FIREWALL_TYPES),
    version: z.string().nullable(),
    defaultIncoming: z.string().nullable(),
    defaultOutgoing: z.string().nullable(),
  })
  .meta({ id: 'FirewallStatus' });

export type FirewallStatus = z.infer<typeof firewallStatusSchema>;

export const firewallRuleSchema = z
  .object({
    id: z.string(),
    type: z.enum(FIREWALL_RULE_TYPES),
    protocol: z.enum(FIREWALL_PROTOCOLS),
    port: z.string(),
    from: z.string(),
    to: z.string(),
    direction: z.enum(FIREWALL_DIRECTIONS),
    comment: z.string().nullable(),
    raw: z.string().optional().meta({ description: '防火墙原始规则文本' }),
  })
  .meta({ id: 'FirewallRule' });

export type FirewallRule = z.infer<typeof firewallRuleSchema>;

export const firewallRuleListSchema = z
  .object({
    type: z.enum(FIREWALL_TYPES),
    rules: z.array(firewallRuleSchema),
  })
  .meta({ id: 'FirewallRuleList' });

export type FirewallRuleList = z.infer<typeof firewallRuleListSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const firewallRuleIdParam = z.object({
  id: z.string().meta({ description: '防火墙规则 ID', example: '1' }),
});

export const firewallContract = defineContract(
  '/api/firewall',
  {
    status: op.get('/', {
      access: { permission: 'system:firewall:view', platformOnly: 'multi-tenant' },
      query: hostQuery,
      response: firewallStatusSchema,
      summary: '获取防火墙状态',
    }),
    rules: op.get('/rules', {
      access: { permission: 'system:firewall:view', platformOnly: 'multi-tenant' },
      query: hostQuery,
      response: firewallRuleListSchema,
      summary: '获取防火墙规则列表',
    }),
    addRule: op.post('/rules', {
      access: { permission: 'system:firewall:manage', platformOnly: 'multi-tenant' },
      audit: '添加防火墙规则',
      query: hostQuery,
      body: addFirewallRuleSchema,
      summary: '添加防火墙规则',
      command: { type: 'firewall.rules.post', execution: 'durable', idempotency: 'required' },
    }),
    removeRule: op.delete('/rules/{id}', {
      access: { permission: 'system:firewall:manage', platformOnly: 'multi-tenant' },
      audit: '删除防火墙规则',
      params: firewallRuleIdParam,
      query: hostQuery,
      summary: '删除防火墙规则',
      command: { type: 'firewall.rules.id.delete', execution: 'durable', idempotency: 'required' },
    }),
    enable: op.post('/enable', {
      access: { permission: 'system:firewall:manage', platformOnly: 'multi-tenant' },
      audit: '启用防火墙',
      query: hostQuery,
      summary: '启用防火墙',
      command: { type: 'firewall.enable.post', execution: 'durable', idempotency: 'required' },
    }),
    disable: op.post('/disable', {
      access: { permission: 'system:firewall:manage', platformOnly: 'multi-tenant' },
      audit: '禁用防火墙',
      query: hostQuery,
      summary: '禁用防火墙',
      command: { type: 'firewall.disable.post', execution: 'durable', idempotency: 'required' },
    }),
  },
  { auditModule: '系统运维', tags: ['Firewall'] },
);
