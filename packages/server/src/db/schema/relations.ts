/**
 * Drizzle relations 单一入口（按域拆分至 ./relations/ 子目录）。
 * 拆分仅按表所在 schema 文件分组（relations/<stem>.ts），语义与拆分前一致；
 * 新增表关系时写入对应来源文件；新增来源 schema 文件时在本 barrel 补一行导出。
 */
export * from './relations/logs';
export * from './relations/identity-access';
export * from './relations/entity-relations';
export * from './relations/messaging';
export * from './relations/analytics';
export * from './relations/channels';
export * from './relations/payment';
export * from './relations/payment-reconciliation';
export * from './relations/member';
export * from './relations/core';
export * from './relations/dicts';
export * from './relations/files';
export * from './relations/tasks';
export * from './relations/system';
export * from './relations/announcements';
export * from './relations/auth';
export * from './relations/identity-providers';
export * from './relations/db-admin';
export * from './relations/workflow';
export * from './relations/rules';
export * from './relations/chat';
export * from './relations/ai';
export * from './relations/open-platform';
export * from './relations/monitor';
export * from './relations/mp';
export * from './relations/report';
export * from './relations/report-platform';
export * from './relations/cms';
export * from './relations/cms-delivery';
export * from './relations/cms-components';
export * from './relations/cms-design';
export * from './relations/cms-revisions';
export * from './relations/cms-releases';
export * from './relations/wiki';
export * from './relations/directory-sync';
export * from './relations/app-releases';
export * from './relations/iot';
export * from './relations/drive';
export * from './relations/numbering';
