import { optionalNumberField, optionalStringField } from '@/lib/page-search';

export const chatPageSearch = {
  conv: optionalNumberField({ integer: true, positive: true }),
  invite: optionalStringField(),
};
