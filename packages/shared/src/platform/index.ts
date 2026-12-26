/**
 * 平台能力：字典 / 系统配置 / 文件 / 日志 / 会话 / 监控 / 备份 / 脱敏
 *
 * 用法：import { Xxx } from '@zenith/shared/platform'
 * 注意：本入口刻意不导出种子数据，seed 请走 '@zenith/shared/seed'。
 */
export * from './constants';
export * from './cron-constants';
export * from './cache-categories';
export * from './numbering';
export * from './numbering-scenes';
export * from './numbering-validation';
export * from './job-monitor';
export * from './contracts';
export * from './cron-expression';
export * from './cron-health';
export * from './data-mask';
export * from './entity-registry';
export * from './domain-events';
export * from './entity-timeline-events';
export * from './regions';
export * from './types';
export * from './upload';
export * from './validation';
export * from './permissions';
export * from './ws-monitor';
export * from './workflow-business-catalog';
export * from './relation-origin';
export * from './relation-filter-capabilities';
export * from './manual-relations';

export * from './entity-watches';

export * from './entity-detail-routes';

export * from './numbering-reference';

export * from './rate-limit-policy';

export * from './rate-limit';

export * from './rate-limit-validation';
