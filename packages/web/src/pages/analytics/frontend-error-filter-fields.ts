import type { ErrorLevel, ErrorStatus, FrontendErrorType, AnalyticsEnvironment } from '@zenith/shared/analytics';

export interface IssueFilters {
  status?: ErrorStatus;
  errorType?: FrontendErrorType;
  level?: ErrorLevel;
  keyword: string;
  environment?: AnalyticsEnvironment;
}

export const defaultIssueFilters: IssueFilters = {
  status: undefined,
  errorType: undefined,
  level: undefined,
  keyword: '',
  environment: undefined,
};
