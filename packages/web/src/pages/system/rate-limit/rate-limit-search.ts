import type { CreateRateLimitRuleInput } from '@zenith/shared/platform';
import { optionalEnumField, optionalStringField, stringField } from '@/lib/page-search';
import { RATE_LIMIT_DECISIONS } from '@zenith/shared/platform';

export type RuleValues = Omit<CreateRateLimitRuleInput, 'windowMs'> & {
  windowSeconds: number;
  burstSeconds?: number;
  burstLimit?: number;
};

export const rateLimitSearch = {
  keyword: stringField(),
  mode: optionalStringField(),
  enabled: optionalStringField(),
  eventRule: optionalStringField(),
  eventDecision: optionalEnumField(RATE_LIMIT_DECISIONS),
  eventKeyword: stringField(),
};

export const modeOptions = [
  { value: 'monitor', label: '观察' },
  { value: 'enforce', label: '拦截' },
];
