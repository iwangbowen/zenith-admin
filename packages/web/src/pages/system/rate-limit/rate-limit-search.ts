import type { CreateRateLimitRuleInput } from '@zenith/shared/platform';
import { optionalEnumField, optionalStringField, stringField, usePageSearch } from '@/lib/page-search';
import { RATE_LIMIT_DECISIONS } from '@zenith/shared/platform';

export type RuleValues = Omit<CreateRateLimitRuleInput, 'windowMs'> & {
  windowSeconds: number;
  burstSeconds?: number;
  burstLimit?: number;
};

const rateLimitSearch = {
  'rules.keyword': stringField(),
  'rules.mode': optionalStringField(),
  'rules.enabled': optionalStringField(),
  'events.rule': optionalStringField(),
  'events.decision': optionalEnumField(RATE_LIMIT_DECISIONS),
  'events.keyword': stringField(),
};

export function useRateLimitSearch() {
  const { values, set } = usePageSearch(rateLimitSearch);
  return {
    keyword: values['rules.keyword'],
    mode: values['rules.mode'],
    enabled: values['rules.enabled'],
    eventRule: values['events.rule'],
    eventDecision: values['events.decision'],
    eventKeyword: values['events.keyword'],
    setSearch: set,
  };
}

export const modeOptions = [
  { value: 'monitor', label: '观察' },
  { value: 'enforce', label: '拦截' },
];
