import * as z from 'zod';
import { defineContract, op } from '../../core/contract';
import { NGINX_RUNNING_STATUSES } from '../constants';
import { createNginxSiteSchema, updateNginxSiteContentSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const nginxInfoSchema = z
  .object({
    installed: z.boolean(),
    version: z.string().nullable(),
    configPath: z.string().nullable(),
    sitesAvailable: z.string().nullable(),
    sitesEnabled: z.string().nullable(),
    runningStatus: z.enum(NGINX_RUNNING_STATUSES),
  })
  .meta({ id: 'NginxInfo' });

export type NginxInfo = z.infer<typeof nginxInfoSchema>;

export const nginxSiteSchema = z
  .object({
    name: z.string(),
    enabled: z.boolean(),
    configPath: z.string(),
    serverName: z.string().nullable(),
    listenPort: z.number().nullable(),
    root: z.string().nullable(),
    sslEnabled: z.boolean(),
    accessLog: z
      .string()
      .nullable()
      .meta({ description: '配置中显式声明的访问日志路径（未声明为 null），供日志查看器深链' }),
    errorLog: z.string().nullable(),
    createdAt: z.string().nullable(),
    updatedAt: z.string().nullable(),
  })
  .meta({ id: 'NginxSite' });

export type NginxSite = z.infer<typeof nginxSiteSchema>;

export const nginxSiteDetailSchema = nginxSiteSchema
  .extend({
    content: z.string(),
  })
  .meta({ id: 'NginxSiteDetail' });

export type NginxSiteDetail = z.infer<typeof nginxSiteDetailSchema>;

export const nginxTestResultSchema = z
  .object({
    success: z.boolean(),
    output: z.string(),
  })
  .meta({ id: 'NginxTestResult' });

export type NginxTestResult = z.infer<typeof nginxTestResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const nginxSiteNameParam = z.object({
  name: z.string().min(1).max(100).meta({ description: '站点名', example: 'example.com' }),
});

export const nginxSiteContract = defineContract(
  '/api/nginx-sites',
  {
    info: op.get('/info', {
      access: { permission: 'system:nginx:view', platformOnly: 'multi-tenant' },
      response: nginxInfoSchema,
      summary: '获取 Nginx 信息',
    }),
    list: op.get('/', {
      access: { permission: 'system:nginx:view', platformOnly: 'multi-tenant' },
      response: z.array(nginxSiteSchema),
      summary: '获取 Nginx 站点列表',
    }),
    test: op.post('/test', {
      access: { permission: 'system:nginx:manage', platformOnly: 'multi-tenant' },
      audit: '测试 Nginx 配置',
      response: nginxTestResultSchema,
      summary: '测试 Nginx 配置',
      command: { type: 'nginx.sites.test.post', execution: 'durable', idempotency: 'required' },
    }),
    reload: op.post('/reload', {
      access: { permission: 'system:nginx:reload', platformOnly: 'multi-tenant' },
      audit: '重载 Nginx',
      summary: '重载 Nginx',
      command: { type: 'nginx.sites.reload.post', execution: 'durable', idempotency: 'required' },
    }),
    detail: op.get('/{name}', {
      access: { permission: 'system:nginx:view', platformOnly: 'multi-tenant' },
      params: nginxSiteNameParam,
      response: nginxSiteDetailSchema,
      summary: '获取 Nginx 站点详情',
    }),
    create: op.post('/', {
      access: { permission: 'system:nginx:manage', platformOnly: 'multi-tenant' },
      audit: '创建 Nginx 站点',
      body: createNginxSiteSchema,
      summary: '创建 Nginx 站点',
      command: { type: 'nginx.sites.post', execution: 'durable', idempotency: 'required' },
    }),
    update: op.put('/{name}', {
      access: { permission: 'system:nginx:manage', platformOnly: 'multi-tenant' },
      audit: '更新 Nginx 站点配置',
      params: nginxSiteNameParam,
      body: updateNginxSiteContentSchema,
      summary: '更新 Nginx 站点配置内容',
      command: { type: 'nginx.sites.name.put', execution: 'durable', idempotency: 'required' },
    }),
    remove: op.delete('/{name}', {
      access: { permission: 'system:nginx:manage', platformOnly: 'multi-tenant' },
      audit: '删除 Nginx 站点',
      params: nginxSiteNameParam,
      summary: '删除 Nginx 站点',
      command: { type: 'nginx.sites.name.delete', execution: 'durable', idempotency: 'required' },
    }),
    enable: op.post('/{name}/enable', {
      access: { permission: 'system:nginx:manage', platformOnly: 'multi-tenant' },
      audit: '启用 Nginx 站点',
      params: nginxSiteNameParam,
      summary: '启用 Nginx 站点',
      command: { type: 'nginx.sites.name.enable.post', execution: 'durable', idempotency: 'required' },
    }),
    disable: op.post('/{name}/disable', {
      access: { permission: 'system:nginx:manage', platformOnly: 'multi-tenant' },
      audit: '禁用 Nginx 站点',
      params: nginxSiteNameParam,
      summary: '禁用 Nginx 站点',
      command: { type: 'nginx.sites.name.disable.post', execution: 'durable', idempotency: 'required' },
    }),
  },
  { auditModule: 'Nginx 站点', tags: ['Nginx站点'] },
);
