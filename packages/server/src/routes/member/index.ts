import {
  checkinMilestoneContract,
  checkinRuleContract,
  checkinSettingsContract,
  couponContract,
  memberAuthContract,
  memberCheckinContract,
  memberContract,
  memberLevelContract,
  memberPointContract,
  memberPushContract,
  memberRechargeContract,
  memberRenewalContract,
  memberSelfContract,
  memberStatsContract,
  memberTagContract,
  memberWalletContract,
  memberFulfillmentContract,
} from '@zenith/shared/member';
import { memberCmsContract } from '@zenith/shared/cms';
import { defineRouteDomain } from '../_kit';
import checkinMilestonesRoutes from './checkin-milestones';
import checkinRulesRoutes from './checkin-rules';
import checkinSettingsRoutes from './checkin-settings';
import couponsRoutes from './coupons';
import memberAuthRoutes from './member-auth';
import memberCheckinsRoutes from './member-checkins';
import memberCmsRoutes from './member-cms';
import memberLevelsRoutes from './member-levels';
import memberPointsRoutes from './member-points';
import memberPushRoutes from './member-push';
import memberRechargesRoutes from './member-recharges';
import memberRenewalRoutes from './member-renewal';
import memberSelfRoutes from './member-self';
import memberStatsRoutes from './member-stats';
import memberTagsRoutes from './member-tags';
import memberWalletsRoutes from './member-wallets';
import membersRoutes from './members';
import memberFulfillmentRoutes from './member-fulfillment';

export default defineRouteDomain({
  name: 'member',
  licensing: { feature: 'member' },
  mounts: () => [
    [memberAuthContract.basePath, memberAuthRoutes, { feature: 'member' }],
    [memberRenewalContract.basePath, memberRenewalRoutes, { feature: 'member' }],
    // CMS 内容互动（点赞/收藏/评论/投稿/订阅）随 cms 许可启用：前台内容页依赖这些接口，只买 member 许可不应解锁 CMS 后台面之外的写入面
    [memberCmsContract.basePath, memberCmsRoutes, { feature: 'cms' }],
    // 会员端设备推送绑定；须先于会员自助资源根挂载
    [memberPushContract.basePath, memberPushRoutes, { feature: 'member' }],
    [memberSelfContract.basePath, memberSelfRoutes, { feature: 'member' }],
    [memberContract.basePath, membersRoutes, { feature: 'member' }],
    [memberLevelContract.basePath, memberLevelsRoutes, { feature: 'member' }],
    [memberTagContract.basePath, memberTagsRoutes, { feature: 'member' }],
    [memberPointContract.basePath, memberPointsRoutes, { feature: 'member' }],
    [memberFulfillmentContract.basePath, memberFulfillmentRoutes, { feature: 'member' }],
    [memberWalletContract.basePath, memberWalletsRoutes, { feature: 'member' }],
    [couponContract.basePath, couponsRoutes, { feature: 'member' }],
    [checkinRuleContract.basePath, checkinRulesRoutes, { feature: 'member' }],
    [checkinMilestoneContract.basePath, checkinMilestonesRoutes, { feature: 'member' }],
    [checkinSettingsContract.basePath, checkinSettingsRoutes, { feature: 'member' }],
    [memberCheckinContract.basePath, memberCheckinsRoutes, { feature: 'member' }],
    [memberRechargeContract.basePath, memberRechargesRoutes, { feature: 'member' }],
    [memberStatsContract.basePath, memberStatsRoutes, { feature: 'member' }],
  ],
});
