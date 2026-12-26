import type { TelemetryEntry, TelemetryRuntimeKind, WebTelemetryConfig } from './telemetry-config';

export interface FrontendErrorTelemetryInput {
  type: string;
  message: string;
  level?: 'error' | 'warning';
  stack?: string;
  sourceUrl?: string;
  lineNo?: number;
  colNo?: number;
  componentStack?: string;
}

export interface TelemetryRouterLocation {
  pathname?: string;
  href?: string;
}

export interface TelemetryRouterEvent {
  toLocation?: TelemetryRouterLocation;
  fromLocation?: TelemetryRouterLocation;
  pathChanged?: boolean;
}

export interface TelemetryRouterMatch {
  routeId?: string;
  fullPath?: string;
  pathname?: string;
}

export interface TelemetryRouterLike {
  subscribe(event: 'onBeforeNavigate' | 'onResolved', listener: (event: TelemetryRouterEvent) => void): () => void;
  state?: {
    matches?: readonly TelemetryRouterMatch[];
    resolvedLocation?: TelemetryRouterLocation;
    location?: TelemetryRouterLocation;
  };
}

export interface WebTelemetryRuntimeOptions extends WebTelemetryConfig {
  entry: TelemetryEntry;
  runtime: TelemetryRuntimeKind;
  captureGlobalErrors: boolean;
}

export interface WebTelemetryRuntime {
  instrumentRouter(router: TelemetryRouterLike): void;
  recordError(input: FrontendErrorTelemetryInput): void;
}
