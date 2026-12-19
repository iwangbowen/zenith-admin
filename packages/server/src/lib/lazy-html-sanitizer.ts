/**
 * `sanitize-html` 惰性加载入口：模块图含 htmlparser2 / postcss，只在首次净化富文本时加载。
 * 富文本净化可能发生在启动期注册链之外的任意请求路径，首次调用后由模块缓存复用。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let sanitize: typeof import('sanitize-html') | null = null;

export function loadSanitizeHtml(): typeof import('sanitize-html') {
  sanitize ??= require('sanitize-html') as typeof import('sanitize-html');
  return sanitize;
}
