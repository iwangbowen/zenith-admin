// Schema 文件的 pg-core 入口：保留 drizzle-orm/pg-core 全部导出，仅将 pgTable 替换为自动装配 RLS 的包装。
export * from 'drizzle-orm/pg-core';
export { pgTable } from './rls';
