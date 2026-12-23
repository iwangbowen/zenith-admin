/**
 * 异常告警实时监听：事件采集始终先注册回调，分析告警服务在首个异常事件到达时才加载，
 * 避免启动期把 analytics 告警服务模块图带入入口。
 */
import { onErrorRecorded } from '../lib/error-tracking/reporter';
import logger from '../lib/logger';

let alertServicePromise: Promise<typeof import('../services/analytics/error-alert.service')> | null = null;

function loadAlertService(): Promise<typeof import('../services/analytics/error-alert.service')> {
  alertServicePromise ??= import('../services/analytics/error-alert.service').catch((err: unknown) => {
    alertServicePromise = null;
    throw err;
  });
  return alertServicePromise;
}

export function registerErrorAlertListener(): () => void {
  return onErrorRecorded((input, recorded) => {
    void loadAlertService()
      .then(({ evaluateAlertsForError }) =>
        evaluateAlertsForError({
          tenantId: input.tenantId,
          source: input.source,
          errorType: input.errorType,
          level: input.level,
          isNewGroup: recorded.isNewGroup,
        }),
      )
      .catch((err: unknown) =>
        logger.warn('[error-alert] 评估异常实时告警失败', { err: err instanceof Error ? err.message : String(err) }),
      );
  });
}
