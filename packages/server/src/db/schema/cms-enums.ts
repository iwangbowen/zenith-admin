import { pgEnum } from 'drizzle-orm/pg-core';
import {
  CMS_PUBLISH_ARTIFACT_STATUSES,
  CMS_PUBLISH_TARGET_TYPES,
  CMS_AD_EVENT_TYPES,
  CMS_CHANNEL_DETAIL_PATH_RULES,
  CMS_CHANNEL_STATIC_MODES,
  CMS_DEVICE_TYPES,
  CMS_DISTRIBUTION_CONFLICT_STRATEGIES,
  CMS_DISTRIBUTION_MODES,
  CMS_FIELD_OPTION_SOURCES,
  CMS_INTERACTION_CAPTCHA_POLICIES,
  CMS_INTERACTION_KINDS,
  CMS_INTERACTION_PARTICIPANT_SCOPES,
  CMS_INTERACTION_QUESTION_TYPES,
  CMS_INTERACTION_REPEAT_POLICIES,
  CMS_INTERACTION_RESULT_VISIBILITIES,
  CMS_INTERACTION_STATUSES,
  CMS_RESOURCE_OWNER_TYPES,
  CMS_SUBSCRIPTION_SUBJECT_TYPES,
  CMS_WIDGET_REF_OWNER_TYPES,
  CMS_WIDGET_LIVE_SOURCE_TYPES,
  CMS_WIDGET_STATUSES,
  CMS_WIDGET_TYPES,
} from '@zenith/shared/cms';
import { CMS_FIELD_TYPES } from '@zenith/shared/cms';

// ─── 枚举（pgEnum / TS union / Zod enum 三处同步，见 @zenith/shared）────────────
export const cmsStaticModeEnum = pgEnum('cms_static_mode', ['dynamic', 'hybrid', 'static']);

/** 栏目静态化模式：inherit=跟随站点，其余覆盖站点 staticMode */
export const cmsChannelStaticModeEnum = pgEnum('cms_channel_static_mode', CMS_CHANNEL_STATIC_MODES);

/** 详情页静态产物目录归档策略（内容 static_path 优先级更高） */
export const cmsChannelDetailPathRuleEnum = pgEnum('cms_channel_detail_path_rule', CMS_CHANNEL_DETAIL_PATH_RULES);

export const cmsChannelTypeEnum = pgEnum('cms_channel_type', ['list', 'page', 'link']);

export const cmsContentStatusEnum = pgEnum('cms_content_status', [
  'draft',
  'pending',
  'published',
  'offline',
  'rejected',
]);

/** 内容形态：article=图文 album=图集 media=音视频 link=外链 */
export const cmsContentTypeEnum = pgEnum('cms_content_type', ['article', 'album', 'media', 'link']);

export const cmsFieldTypeEnum = pgEnum('cms_field_type', CMS_FIELD_TYPES);

/** 模型字段选项来源：manual=手工维护，dict=引用系统字典（随字典自动更新） */
export const cmsFieldOptionSourceEnum = pgEnum('cms_field_option_source', CMS_FIELD_OPTION_SOURCES);

export const cmsSearchWordTypeEnum = pgEnum('cms_search_word_type', ['extension', 'stop']);

export const cmsFormCaptchaProviderEnum = pgEnum('cms_form_captcha_provider', ['inherit', 'none', 'math', 'turnstile']);

export const cmsPublishTargetTypeEnum = pgEnum('cms_publish_target_type', CMS_PUBLISH_TARGET_TYPES);

export const cmsPublishArtifactStatusEnum = pgEnum('cms_publish_artifact_status', CMS_PUBLISH_ARTIFACT_STATUSES);

export const cmsAdEventTypeEnum = pgEnum('cms_ad_event_type', CMS_AD_EVENT_TYPES);

export const cmsSubscriptionSubjectTypeEnum = pgEnum('cms_subscription_subject_type', CMS_SUBSCRIPTION_SUBJECT_TYPES);

export const cmsInteractionKindEnum = pgEnum('cms_interaction_kind', CMS_INTERACTION_KINDS);

export const cmsInteractionStatusEnum = pgEnum('cms_interaction_status', CMS_INTERACTION_STATUSES);

export const cmsInteractionQuestionTypeEnum = pgEnum('cms_interaction_question_type', CMS_INTERACTION_QUESTION_TYPES);

export const cmsInteractionParticipantScopeEnum = pgEnum(
  'cms_interaction_participant_scope',
  CMS_INTERACTION_PARTICIPANT_SCOPES,
);

export const cmsInteractionRepeatPolicyEnum = pgEnum('cms_interaction_repeat_policy', CMS_INTERACTION_REPEAT_POLICIES);

export const cmsInteractionResultVisibilityEnum = pgEnum(
  'cms_interaction_result_visibility',
  CMS_INTERACTION_RESULT_VISIBILITIES,
);

export const cmsInteractionCaptchaPolicyEnum = pgEnum(
  'cms_interaction_captcha_policy',
  CMS_INTERACTION_CAPTCHA_POLICIES,
);

export const cmsPageBlockAclSubjectTypeEnum = pgEnum('cms_page_block_acl_subject_type', ['user', 'role']);

export const cmsDistributionModeEnum = pgEnum('cms_distribution_mode', CMS_DISTRIBUTION_MODES);

export const cmsDistributionConflictStrategyEnum = pgEnum(
  'cms_distribution_conflict_strategy',
  CMS_DISTRIBUTION_CONFLICT_STRATEGIES,
);

/** 素材引用方类型（cms_resource_refs.owner_type） */
export const cmsResourceOwnerTypeEnum = pgEnum('cms_resource_owner_type', CMS_RESOURCE_OWNER_TYPES);

export const cmsWidgetTypeEnum = pgEnum('cms_widget_type', CMS_WIDGET_TYPES);

export const cmsWidgetStatusEnum = pgEnum('cms_widget_status', CMS_WIDGET_STATUSES);

export const cmsWidgetRefOwnerTypeEnum = pgEnum('cms_widget_ref_owner_type', CMS_WIDGET_REF_OWNER_TYPES);

export const cmsWidgetSourceTypeEnum = pgEnum('cms_widget_source_type', CMS_WIDGET_LIVE_SOURCE_TYPES);

export const cmsDeviceTypeEnum = pgEnum('cms_device_type', CMS_DEVICE_TYPES);

export const cmsCommentStatusEnum = pgEnum('cms_comment_status', ['pending', 'approved', 'rejected']);

export const cmsCollectItemStatusEnum = pgEnum('cms_collect_item_status', ['success', 'skipped', 'failed']);

export const cmsResourceTypeEnum = pgEnum('cms_resource_type', ['image', 'video', 'audio', 'document', 'other']);
