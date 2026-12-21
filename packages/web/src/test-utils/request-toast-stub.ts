/**
 * 测试环境的最小 request-toast 替身：纯逻辑测试不加载 Semi UI。
 * 错误提示的交互由页面实测覆盖，测试如需断言提示自行 vi.mock('./request-toast')。
 */
export function showRequestErrorToast(_content: string, _correlationId?: string | null): void {}

export function showRequestWarningToast(_content: string): void {}
