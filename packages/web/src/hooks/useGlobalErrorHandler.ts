import { useEffect, useRef } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import { loadTracker } from '@/lib/tracker-boot';
import type { ErrorBreadcrumb, FrontendErrorType } from '@zenith/shared/analytics';
import type { ReportErrorOptions } from '@zenith/analytics-sdk/error-reporter';
import { ApiError } from '@/lib/query';
import { SubmitAborted } from '@/lib/abort-submit';
import { captureWebTelemetryError } from '@/lib/telemetry';

/**
 * 全局前端异常兜底 + 上报。
 *
 * 捕获并上报到错误监控：
 * - `error`（捕获阶段）：JS 运行时错误 + 资源加载失败
 * - `unhandledrejection`：未处理的 Promise 拒绝
 * - `console.error`：控制台错误（记录面包屑 + 上报）
 *
 * 同时向用户弹出 Toast（去重 + 限流），并记录行为面包屑用于错误现场还原。
 *
 * 以下两类「约定内」的 Promise 拒绝不提示也不上报（Modal onOk 依约定重抛以保持弹窗打开）：
 * - `ApiError`：统一响应业务错误，request 层已自动弹出错误 Toast
 * - `SubmitAborted`：提交中断标记，页面已自行提示（表单内联错误 / Toast），由 `abortSubmit()` 抛出
 *
 * 框架内部可恢复噪声（React ViewTransition 导航抢占超时等）同样静默放行，见 isBenignFrameworkNoise。
 * 除上述类型外的一切 rejection（含单词消息如 `NetworkError` / `timeout`）都视为真实错误上报。
 */
/** 框架内部的可恢复噪声：不影响功能与渲染，不值得打扰用户或污染错误监控。
 * 与 ResizeObserver loop 同类，按约定静默放行。 */
function isBenignFrameworkNoise(message: string): boolean {
  // React <ViewTransition>：导航在新过渡完成前被另一导航抢占（快速切页签/连续路由跳转），
  // 过渡动画中止但页面照常渲染；连打字机的 React 内部计时也统一归为此噪声
  return message.includes('ViewTransition timed out') || message.includes('A ViewTransition timed out');
}

function reportError(
  type: FrontendErrorType,
  message: string,
  options: ReportErrorOptions,
  breadcrumb?: Omit<ErrorBreadcrumb, 'timestamp'>,
) {
  if (type !== 'console_error') {
    captureWebTelemetryError({
      type,
      message,
      level: options.level === 'warning' ? 'warning' : 'error',
      stack: options.stack,
      sourceUrl: options.sourceUrl,
      lineNo: options.lineNo,
      colNo: options.colNo,
    });
  }
  void loadTracker()
    .then((tracker) => {
      if (breadcrumb) tracker.addBreadcrumb(breadcrumb);
      tracker.reportError(type, message, options);
    })
    .catch(() => {});
}

export function useGlobalErrorHandler() {
  const recentRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const countRef = useRef(0);
  const countResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const MAX_PER_WINDOW = 3;
    const DEDUP_TTL = 5_000;
    const RATE_WINDOW = 5_000;

    function showToast(message: string) {
      countRef.current += 1;
      countResetTimerRef.current ??= globalThis.setTimeout(() => {
        countRef.current = 0;
        countResetTimerRef.current = null;
      }, RATE_WINDOW);
      if (countRef.current > MAX_PER_WINDOW) return;
      if (recentRef.current.has(message)) return;
      const timer = globalThis.setTimeout(() => recentRef.current.delete(message), DEDUP_TTL);
      recentRef.current.set(message, timer);
      Toast.error({ content: message, duration: 5, stack: true });
    }

    function handleUnhandledRejection(event: PromiseRejectionEvent) {
      const reason = event.reason;
      // 业务错误（unwrap 抛出）：request 层已弹出错误 Toast，避免重复提示；属预期流程，不上报
      if (reason instanceof ApiError) return;
      // 提交中断标记：由 abortSubmit() 抛出，页面已自行提示
      if (reason instanceof SubmitAborted) return;
      const message = reason instanceof Error ? reason.message : String(reason || '发生了未处理的异步错误');
      if (isBenignFrameworkNoise(message)) return;
      console.error('[GlobalErrorHandler] 未处理的 Promise rejection:', reason);
      showToast(`操作失败：${message}`);
      reportError('promise_rejection', message, { stack: reason instanceof Error ? reason.stack : undefined });
    }

    function handleWindowError(event: ErrorEvent) {
      // 资源加载错误（img/script/link/...）：target 为元素且非 window
      const target = event.target as (HTMLElement & { src?: string; href?: string }) | null;
      if (target && target !== (globalThis as unknown as EventTarget) && target.tagName) {
        const url = target.src || target.href || '';
        if (!url) return;
        reportError(
          'resource_error',
          `资源加载失败: ${target.tagName.toLowerCase()} ${url}`,
          { level: 'warning', sourceUrl: url },
          { type: 'custom', message: `资源加载失败: ${target.tagName} ${url}`, level: 'warning' },
        );
        return;
      }

      if (!event.message || event.message === 'Script error.') return;
      const filename = event.filename ?? '';
      if (filename.startsWith('chrome-extension://') || filename.startsWith('moz-extension://')) return;
      if (event.message.includes('ResizeObserver loop')) return;
      if (isBenignFrameworkNoise(event.message)) return;

      console.error('[GlobalErrorHandler] 未捕获的运行时错误:', event.error ?? event.message);
      showToast(`页面发生错误：${event.message}`);
      reportError('js_error', event.message, {
        stack: event.error instanceof Error ? event.error.stack : undefined,
        sourceUrl: event.filename,
        lineNo: event.lineno,
        colNo: event.colno,
      });
    }

    // console.error 捕获（记录面包屑 + 上报，跳过自身日志）
    const origConsoleError = console.error.bind(console);
    function formatConsoleArg(value: unknown): string {
      if (value instanceof Error) return value.message;
      if (typeof value === 'string') return value;
      if (
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        typeof value === 'bigint' ||
        typeof value === 'symbol' ||
        typeof value === 'undefined'
      ) {
        return String(value);
      }
      try {
        return JSON.stringify(value) ?? '[unserializable]';
      } catch {
        return Object.prototype.toString.call(value);
      }
    }
    function patchedConsoleError(...args: unknown[]) {
      try {
        const msg = args.map(formatConsoleArg).join(' ').slice(0, 500);
        if (!msg.startsWith('[GlobalErrorHandler]')) {
          const err = args.find((a) => a instanceof Error) as Error | undefined;
          reportError(
            'console_error',
            msg,
            { level: 'warning', stack: err?.stack },
            { type: 'console', message: msg.slice(0, 200), level: 'error' },
          );
        }
      } catch {
        /* ignore */
      }
      origConsoleError(...args);
    }
    console.error = patchedConsoleError;

    globalThis.addEventListener('unhandledrejection', handleUnhandledRejection);
    globalThis.addEventListener('error', handleWindowError, true);

    const recentMap = recentRef.current;
    return () => {
      globalThis.removeEventListener('unhandledrejection', handleUnhandledRejection);
      globalThis.removeEventListener('error', handleWindowError, true);
      console.error = origConsoleError;
      recentMap.forEach((t) => globalThis.clearTimeout(t));
      recentMap.clear();
      if (countResetTimerRef.current !== null) globalThis.clearTimeout(countResetTimerRef.current);
    };
  }, []);
}
