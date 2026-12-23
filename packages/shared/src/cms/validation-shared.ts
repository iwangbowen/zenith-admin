import * as z from 'zod';
import { CMS_LINK_FORMAT_MESSAGE, isDirectCmsHref, isValidCmsAssetUrl, isValidCmsLink } from './link';

// ─── CMS 内容管理 Schema ──────────────────────────────────────────────────────
export const cmsSlugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const CMS_PAGE_RESERVED_PATH_PREFIXES = [
  'p',
  'tag',
  'interaction',
  'search',
  'preview',
  'api',
  'assets',
] as const;

/** 媒体/附件地址：只允许可直接加载的站内路径/http(s)，内部迁移包可暂存素材句柄。 */
export const cmsAssetUrlSchema = z.string().trim().max(500).refine(isValidCmsAssetUrl, CMS_LINK_FORMAT_MESSAGE);

/** 页面跳转/重定向/内链词等链接字段，允许完整的 CMS 链接协议集合。 */
export const cmsLinkUrlSchema = z.string().trim().max(500).refine(isValidCmsLink, CMS_LINK_FORMAT_MESSAGE);

export const cmsDirectHrefSchema = z.string().trim().max(500).refine(isDirectCmsHref, CMS_LINK_FORMAT_MESSAGE);

export const cmsStaticPathSchema = z
  .string()
  .trim()
  .max(255)
  .regex(/^[a-z0-9][a-z0-9\-_/]*\.html$/, '静态路径需形如 news/2026/hello.html')
  .refine((v) => !v.includes('..') && !v.includes('//'), '静态路径不能包含 .. 或连续斜杠')
  .refine((v) => {
    const first = v.split('/')[0];
    return (
      !CMS_PAGE_RESERVED_PATH_PREFIXES.includes(first as never) &&
      !['robots.txt', 'sitemap.xml', 'rss.xml', 'index.html'].includes(v)
    );
  }, '静态路径与系统保留路径冲突')
  .nullable()
  .optional();
