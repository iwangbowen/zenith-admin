import { pinyin } from 'pinyin-pro';

/**
 * 名称 → 拼音 slug 的唯一服务端实现（栏目 / 标签 / 互动问卷共用）。
 * strategy：initials=首字母缩写（政务公开→zwgk，国内政府/企业站 URL 惯例）；pinyin=逐字全拼。
 * 非拼音字符转中划线；完全无法生成时用 fallbackPrefix+时间戳兜底。
 */
export function slugifyCmsName(name: string, strategy: 'initials' | 'pinyin' = 'pinyin', fallbackPrefix = 'item'): string {
  const py = strategy === 'initials'
    ? pinyin(name, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive' }).join('')
    : pinyin(name, { toneType: 'none', type: 'array', nonZh: 'consecutive' }).join('-');
  const slug = py.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
  return slug || `${fallbackPrefix}-${Date.now()}`;
}

/**
 * 解析创建时的标识：用户显式值优先（逐字使用）；留空时按名称生成。
 * 仅供无唯一性查重环的调用方兜底；需要站内查重的在调用方按返回值的生成标记追加序号。
 */
export function resolveCmsSlug(explicit: string | null | undefined, name: string, fallbackPrefix?: string): string {
  const value = explicit?.trim();
  return value || slugifyCmsName(name, 'pinyin', fallbackPrefix);
}
