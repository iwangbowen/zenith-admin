import { db } from '../index';

/**
 * seedRest 各分节共享的执行上下文。
 * 审计列 created_by / updated_by 由入口 runAsUser(adminId) 经 db Proxy 自动注入，子模块禁止手写。
 */
export interface SeedContext {
  db: typeof db;
  adminId: number;
  /** 组织分节查得的管理员行（报表分节沿用其 id 做 ownerId 归属） */
  adminUser: { id: number } | undefined;
  /** CMS 编辑账号 id（组织分节创建/查得，CMS 分节做站点用户归属） */
  cmsEditorId: number | undefined;
}
