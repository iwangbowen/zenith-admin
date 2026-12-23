import { relations } from 'drizzle-orm';
import { tenants } from '../core';
import {
  checkinMilestones,
  coupons,
  memberCheckinMilestoneAwards,
  memberCheckins,
  memberCoupons,
  memberLevels,
  memberNotifications,
  memberPointAccounts,
  memberPointTransactions,
  members,
  memberTagBindings,
  memberTags,
  memberVipRenewals,
  memberWallets,
  memberWalletTransactions,
} from '../member';

export const memberVipRenewalsRelations = relations(memberVipRenewals, ({ one }) => ({
  member: one(members, { fields: [memberVipRenewals.memberId], references: [members.id] }),
}));

export const memberLevelsRelations = relations(memberLevels, ({ many }) => ({
  members: many(members),
}));

export const memberPointAccountsRelations = relations(memberPointAccounts, ({ one }) => ({
  member: one(members, { fields: [memberPointAccounts.memberId], references: [members.id] }),
}));

export const memberPointTransactionsRelations = relations(memberPointTransactions, ({ one }) => ({
  member: one(members, { fields: [memberPointTransactions.memberId], references: [members.id] }),
}));

export const memberWalletsRelations = relations(memberWallets, ({ one }) => ({
  member: one(members, { fields: [memberWallets.memberId], references: [members.id] }),
}));

export const memberWalletTransactionsRelations = relations(memberWalletTransactions, ({ one }) => ({
  member: one(members, { fields: [memberWalletTransactions.memberId], references: [members.id] }),
}));

export const couponsRelations = relations(coupons, ({ many }) => ({
  memberCoupons: many(memberCoupons),
}));

export const memberCouponsRelations = relations(memberCoupons, ({ one }) => ({
  coupon: one(coupons, { fields: [memberCoupons.couponId], references: [coupons.id] }),
  member: one(members, { fields: [memberCoupons.memberId], references: [members.id] }),
}));

export const memberCheckinsRelations = relations(memberCheckins, ({ one }) => ({
  member: one(members, { fields: [memberCheckins.memberId], references: [members.id] }),
}));

export const checkinMilestonesRelations = relations(checkinMilestones, ({ one }) => ({
  coupon: one(coupons, { fields: [checkinMilestones.couponId], references: [coupons.id] }),
}));

export const memberCheckinMilestoneAwardsRelations = relations(memberCheckinMilestoneAwards, ({ one }) => ({
  member: one(members, { fields: [memberCheckinMilestoneAwards.memberId], references: [members.id] }),
  milestone: one(checkinMilestones, {
    fields: [memberCheckinMilestoneAwards.milestoneId],
    references: [checkinMilestones.id],
  }),
}));

export const membersRelations = relations(members, ({ one, many }) => ({
  level: one(memberLevels, { fields: [members.levelId], references: [memberLevels.id] }),
  tenant: one(tenants, { fields: [members.tenantId], references: [tenants.id] }),
  pointAccount: one(memberPointAccounts, { fields: [members.id], references: [memberPointAccounts.memberId] }),
  wallet: one(memberWallets, { fields: [members.id], references: [memberWallets.memberId] }),
  pointTransactions: many(memberPointTransactions),
  walletTransactions: many(memberWalletTransactions),
  memberCoupons: many(memberCoupons),
  checkins: many(memberCheckins),
  tagBindings: many(memberTagBindings),
}));

export const memberTagsRelations = relations(memberTags, ({ many }) => ({
  bindings: many(memberTagBindings),
}));

export const memberTagBindingsRelations = relations(memberTagBindings, ({ one }) => ({
  member: one(members, { fields: [memberTagBindings.memberId], references: [members.id] }),
  tag: one(memberTags, { fields: [memberTagBindings.tagId], references: [memberTags.id] }),
}));

export const memberNotificationsRelations = relations(memberNotifications, ({ one }) => ({
  member: one(members, { fields: [memberNotifications.memberId], references: [members.id] }),
}));
