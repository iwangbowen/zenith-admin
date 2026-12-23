import { describe, expect, it } from 'vitest';
import {
  validateAdminSearchSearch,
  validateEnterpriseCallbackSearch,
  validateOAuth2AuthorizeSearch,
  validateOAuthCallbackSearch,
  validatePaymentLinkSearch,
  validateResetPasswordSearch,
} from './search-params';

describe('validateAdminSearchSearch', () => {
  it('keeps known string fields and drops empty values', () => {
    expect(
      validateAdminSearchSearch({
        q: 'admin',
        type: 'user',
        entityType: 'user',
        entityKey: '1',
      }),
    ).toEqual({
      q: 'admin',
      type: 'user',
      entityType: 'user',
      entityKey: '1',
    });

    expect(validateAdminSearchSearch({ q: '', type: '', entityType: '', entityKey: '' })).toEqual({
      q: undefined,
      type: undefined,
      entityType: undefined,
      entityKey: undefined,
    });
  });

  it('rejects unknown search types and non-string fields', () => {
    expect(
      validateAdminSearchSearch({
        q: 123,
        type: 'unknown',
        entityType: ['user'],
        entityKey: { id: 1 },
      }),
    ).toEqual({
      q: undefined,
      type: undefined,
      entityType: undefined,
      entityKey: undefined,
    });
  });

  it('accepts supported search types', () => {
    expect(validateAdminSearchSearch({ type: 'user' }).type).toBe('user');
    expect(validateAdminSearchSearch({ type: 'member' }).type).toBe('member');
  });
});

describe('public auth route search validators', () => {
  it('keeps only declared string fields', () => {
    expect(validateResetPasswordSearch({ token: 'abc', other: 'x' })).toEqual({ token: 'abc' });
    expect(validateEnterpriseCallbackSearch({ samlTicket: 't', code: 'c', state: 's', extra: 1 })).toEqual({
      samlTicket: 't',
      code: 'c',
      state: 's',
    });
    expect(validateOAuthCallbackSearch({ code: 'c', state: 's', error: 'ignored' })).toEqual({ code: 'c', state: 's' });
    expect(validatePaymentLinkSearch({ session: 'sess' })).toEqual({ session: 'sess' });
  });

  it('drops empty or non-string values', () => {
    expect(validateResetPasswordSearch({ token: '' })).toEqual({});
    expect(validatePaymentLinkSearch({ session: ['sess'] })).toEqual({});
  });

  it('normalizes OAuth2 authorize parameters', () => {
    expect(
      validateOAuth2AuthorizeSearch({
        client_id: 'c1',
        redirect_uri: 'https://example.com/cb',
        response_type: 'code',
        scope: 'openid profile',
        state: 's1',
        code_challenge: 'challenge',
        code_challenge_method: 'S256',
        ignored: 'x',
      }),
    ).toEqual({
      client_id: 'c1',
      redirect_uri: 'https://example.com/cb',
      response_type: 'code',
      scope: 'openid profile',
      state: 's1',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
    });
  });
});
