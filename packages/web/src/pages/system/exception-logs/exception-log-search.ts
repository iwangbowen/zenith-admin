import type { AnalyticsEnvironment, ErrorLevel, ErrorStatus, ServerErrorType } from '@zenith/shared/analytics';

export const EXCEPTION_EVENTS_URL_KEY = 'exceptionEvents';
export const EXCEPTION_ISSUES_URL_KEY = 'exceptionIssues';

export const EXCEPTION_EVENT_FILTERS = {
  correlationId: '',
  route: '',
  jobType: '',
  hostname: '',
  errorType: undefined as ServerErrorType | undefined,
  level: undefined as ErrorLevel | undefined,
  range: null as [Date, Date] | null,
};

export const EXCEPTION_ISSUE_FILTERS = {
  keyword: '',
  status: undefined as ErrorStatus | undefined,
  errorType: undefined as ServerErrorType | undefined,
  level: undefined as ErrorLevel | undefined,
  environment: undefined as AnalyticsEnvironment | undefined,
  range: null as [Date, Date] | null,
};
