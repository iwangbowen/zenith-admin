import {
  configureErrorReporterRuntime as configureSdkErrorReporterRuntime,
  reportError as reportSdkError,
} from '@zenith/analytics-sdk/error-reporter';
import type { ErrorReporterRuntimeConfig, ReportErrorOptions } from '@zenith/analytics-sdk/error-reporter';
import type { FrontendErrorType } from '@zenith/shared/analytics';
import type { AnalyticsEnvironment } from '@zenith/shared/analytics';
import { config } from '@/config';
import { captureWebTelemetryError } from '@/lib/telemetry';

function resolveDefaultEnvironment(): AnalyticsEnvironment {
  const declared = (import.meta.env.VITE_ANALYTICS_ENVIRONMENT as string | undefined)?.trim();
  if (declared === 'production' || declared === 'staging' || declared === 'development') return declared;
  return import.meta.env.MODE === 'production' ? 'production' : 'development';
}

function webRuntimeDefaults(): Pick<
  ErrorReporterRuntimeConfig,
  'apiBase' | 'environment' | 'sdkVersion' | 'deploymentId'
> {
  return {
    apiBase: `${config.apiBaseUrl.replace(/\/+$/, '')}/api`,
    environment: resolveDefaultEnvironment(),
    sdkVersion: (import.meta.env.VITE_APP_VERSION as string) || undefined,
    deploymentId: config.deploymentId,
  };
}

configureSdkErrorReporterRuntime(webRuntimeDefaults());

export { configureErrorReporting, getRelease } from '@zenith/analytics-sdk/error-reporter';
export type { ErrorReporterRuntimeConfig, ReportErrorOptions } from '@zenith/analytics-sdk/error-reporter';

export function configureErrorReporterRuntime(next: Partial<ErrorReporterRuntimeConfig>): void {
  configureSdkErrorReporterRuntime({ ...webRuntimeDefaults(), ...next });
}

export function reportError(errorType: FrontendErrorType, message: string, options?: ReportErrorOptions): void {
  captureWebTelemetryError({
    type: errorType,
    message,
    level: options?.level === 'warning' ? 'warning' : 'error',
    stack: options?.stack,
    sourceUrl: options?.sourceUrl,
    lineNo: options?.lineNo,
    colNo: options?.colNo,
  });
  reportSdkError(errorType, message, options);
}
