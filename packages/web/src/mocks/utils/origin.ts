/**
 * Demo Mock 在构造同源 URL 时使用的 origin。
 * 浏览器中取当前页面 origin；Node 测试环境无 DOM 时回落到本地约定值，保证 handler 数据可直接测试。
 */
export const MOCK_ORIGIN =
  typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'http://localhost:3000';
