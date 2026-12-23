import { globalSearchTypes, type GlobalSearchType } from '@zenith/shared/platform';

function pickStrings<const K extends string>(
  keys: readonly K[],
  search: Record<string, unknown>,
): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = search[key];
    if (typeof value === 'string' && value) result[key] = value;
  }
  return result;
}

export type ResetPasswordSearch = Partial<Record<'token', string>>;
export function validateResetPasswordSearch(search: Record<string, unknown>): ResetPasswordSearch {
  return pickStrings(['token'], search);
}

export type EnterpriseCallbackSearch = Partial<Record<'samlTicket' | 'code' | 'state', string>>;
export function validateEnterpriseCallbackSearch(search: Record<string, unknown>): EnterpriseCallbackSearch {
  return pickStrings(['samlTicket', 'code', 'state'], search);
}

export type OAuthCallbackSearch = Partial<Record<'code' | 'state', string>>;
export function validateOAuthCallbackSearch(search: Record<string, unknown>): OAuthCallbackSearch {
  return pickStrings(['code', 'state'], search);
}

export type OAuth2AuthorizeSearch = Partial<
  Record<
    | 'client_id'
    | 'redirect_uri'
    | 'response_type'
    | 'scope'
    | 'state'
    | 'nonce'
    | 'prompt'
    | 'max_age'
    | 'login_hint'
    | 'code_challenge'
    | 'code_challenge_method',
    string
  >
>;
export function validateOAuth2AuthorizeSearch(search: Record<string, unknown>): OAuth2AuthorizeSearch {
  return pickStrings(
    [
      'client_id',
      'redirect_uri',
      'response_type',
      'scope',
      'state',
      'nonce',
      'prompt',
      'max_age',
      'login_hint',
      'code_challenge',
      'code_challenge_method',
    ],
    search,
  );
}

export type OAuth2LogoutSearch = Partial<Record<'ticket', string>>;
export function validateOAuth2LogoutSearch(search: Record<string, unknown>): OAuth2LogoutSearch {
  return pickStrings(['ticket'], search);
}

export type SamlTicketSearch = Partial<Record<'ticket', string>>;
export function validateSamlTicketSearch(search: Record<string, unknown>): SamlTicketSearch {
  return pickStrings(['ticket'], search);
}

export type PaymentLinkSearch = Partial<Record<'session', string>>;
export function validatePaymentLinkSearch(search: Record<string, unknown>): PaymentLinkSearch {
  return pickStrings(['session'], search);
}

export interface AdminSearchSearch {
  q?: string;
  type?: GlobalSearchType;
  entityType?: string;
  entityKey?: string;
}

/** `/search` 的 typed search 校验：只保留已知字段，非法类型回退为空。 */
export function validateAdminSearchSearch(search: Record<string, unknown>): AdminSearchSearch {
  const type =
    typeof search.type === 'string' && (globalSearchTypes as readonly string[]).includes(search.type)
      ? (search.type as GlobalSearchType)
      : undefined;
  return {
    q: typeof search.q === 'string' && search.q ? search.q : undefined,
    type,
    entityType: typeof search.entityType === 'string' && search.entityType ? search.entityType : undefined,
    entityKey: typeof search.entityKey === 'string' && search.entityKey ? search.entityKey : undefined,
  };
}
