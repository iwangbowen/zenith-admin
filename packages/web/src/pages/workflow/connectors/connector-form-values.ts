import { type WorkflowConnectorConfigFields, type WorkflowConnectorType } from '@zenith/shared/workflow';

export interface ConnectorFormValues extends WorkflowConnectorConfigFields {
  name: string;
  code: string;
  description?: string;
  type: WorkflowConnectorType;
  headersText?: string;
  queryText?: string;
  token?: string;
  username?: string;
  password?: string;
  apiKey?: string;
  clearCredentials?: boolean;
  timeoutMs: number;
  retryMax: number;
  circuitBreakerEnabled: boolean;
  failureThreshold: number;
  cooldownSec: number;
  rateLimitEnabled: boolean;
  rateLimitWindowSec: number;
  rateLimitMax: number;
  status: 'enabled' | 'disabled';
}
