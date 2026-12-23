import { mockDateTimeOffset } from '@/mocks/utils/date';
import { mockMemberPointAccount } from './members';

const expiresAt = mockDateTimeOffset(7 * 86_400_000);

export function mockNextMemberPointExpiry(memberId: number) {
  if (
    memberId !== mockMemberPointAccount.memberId ||
    mockMemberPointAccount.balance <= 0 ||
    Date.parse(expiresAt) <= Date.now()
  )
    return null;
  return { amount: Math.min(120, mockMemberPointAccount.balance), expiresAt };
}
