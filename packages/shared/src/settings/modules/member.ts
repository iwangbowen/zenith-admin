import * as z from 'zod';
import { defineSettingsModule } from '../module-def';

/** 会员积分与权益自动化（由后台任务全局执行，故为平台级） */
export const memberSettingsSchema = z
  .object({
    vipPurchaseApplicationId: z.int().positive().nullable().default(null).meta({ title: 'VIP 单次购买支付应用 ID' }),
    vipPurchaseAmount: z
      .int()
      .min(0)
      .max(1_000_000_00)
      .default(0)
      .meta({ title: 'VIP 单次购买价格（分）', description: '0 表示关闭单次购买' }),
    vipPurchaseDays: z.int().min(1).max(3650).default(30).meta({ title: 'VIP 单次购买有效天数' }),
    pointExpireDays: z
      .int()
      .min(0)
      .max(3650)
      .default(0)
      .meta({ title: '新发积分有效天数', description: '从积分发放时间起计算每批有效期；0 表示新发积分永久有效' }),
    birthdayPoints: z
      .int()
      .min(0)
      .max(1_000_000)
      .default(0)
      .meta({ title: '生日礼积分', description: '生日当天自动发放（每年一次）；0 表示不发放' }),
    birthdayCouponId: z
      .int()
      .positive()
      .nullable()
      .default(null)
      .meta({ title: '生日礼优惠券模板 ID', description: '生日当天自动发放该券（每年一次）；留空表示不发放' }),
    inviteRewardPoints: z
      .int()
      .min(0)
      .max(1_000_000)
      .default(0)
      .meta({ title: '邀请奖励积分', description: '新会员通过邀请码注册成功后发给邀请人；0 表示不奖励' }),
    onboardingReminderDays: z
      .int()
      .min(0)
      .max(30)
      .default(0)
      .meta({ title: '新人激活提醒延迟天数', description: '注册满指定天数后，提醒尚未签到或兑换的会员；0 表示关闭' }),
    expiryReminderDays: z
      .int()
      .min(0)
      .max(30)
      .default(0)
      .meta({ title: '积分及卡券到期提醒提前天数', description: '提醒指定天数内将到期的积分和卡券；0 表示关闭' }),
  })
  .meta({ id: 'Settings.Member' });

export type MemberSettings = z.output<typeof memberSettingsSchema>;

export const memberSettingsModule = defineSettingsModule({
  schema: memberSettingsSchema,
  title: '会员权益',
  description: '积分过期、会员提醒、生日礼与邀请奖励',
  scope: 'platform',
  feature: 'member',
  readPermission: 'system:setting:view',
  writePermission: 'system:setting:update',
  sort: 60,
});
