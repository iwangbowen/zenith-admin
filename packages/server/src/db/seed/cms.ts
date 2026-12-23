import { cmsContentWorkingCopies } from '../schema/cms-revisions';
import {
  asyncTaskItems,
  asyncTasks,
  cmsSites,
  cmsSiteInheritances,
  cmsModels,
  cmsModelFields,
  cmsChannels,
  cmsDistributionRules,
  cmsContents,
  cmsTags,
  cmsContentTags,
  cmsContentChannels,
  cmsContentRelations,
  cmsContentVersions,
  cmsFriendLinkGroups,
  cmsFriendLinks,
  cmsAdSlots,
  cmsAds,
  cmsAdEvents,
  cmsForms,
  cmsSensitiveWords,
  cmsErrorProneWords,
  cmsLinkWords,
  cmsComments,
  cmsSiteUsers,
  cmsChannelUsers,
  cmsInteractions,
  cmsInteractionQuestions,
  cmsInteractionResponses,
  cmsInteractionAnswers,
  cmsMemberSubscriptions,
  cmsResources,
  cmsResourceFolders,
  cmsResourceRefs,
  cmsSearchWords,
  cmsHotwordGroups,
  cmsHotwords,
  cmsCollectRules,
  cmsCollectItems,
  cmsWidgets,
  cmsWidgetRefs,
  cmsWidgetSourceRefs,
  cmsPages,
  cmsPageBlockAcls,
  cmsPublishArtifacts,
} from '../schema';
import { eq, sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import {
  SEED_CMS_SITES,
  SEED_CMS_SITE_INHERITANCES,
  SEED_CMS_MODELS,
  SEED_CMS_CHANNELS,
  SEED_CMS_DISTRIBUTION_RULES,
  SEED_CMS_CONTENTS,
  SEED_CMS_CONTENT_CHANNELS,
  SEED_CMS_CONTENT_RELATIONS,
  SEED_CMS_CONTENT_VERSIONS,
  SEED_CMS_TAGS,
  SEED_CMS_FRIEND_LINK_GROUPS,
  SEED_CMS_FRIEND_LINKS,
  SEED_CMS_AD_SLOTS,
  SEED_CMS_ADS,
  SEED_CMS_AD_EVENTS,
  SEED_CMS_FORMS,
  SEED_CMS_SENSITIVE_WORDS,
  SEED_CMS_ERROR_PRONE_WORDS,
  SEED_CMS_LINK_WORDS,
  SEED_CMS_COMMENTS,
  SEED_CMS_INTERACTIONS,
  SEED_CMS_INTERACTION_RESPONSES,
  SEED_CMS_INTERACTION_ANSWERS,
  SEED_CMS_SUBSCRIPTIONS,
  SEED_CMS_RESOURCES,
  SEED_CMS_RESOURCE_FOLDERS,
  SEED_CMS_SEARCH_WORDS,
  SEED_CMS_HOTWORD_GROUPS,
  SEED_CMS_HOTWORDS,
  SEED_CMS_COLLECT_RULES,
  SEED_CMS_COLLECT_ITEMS,
  SEED_CMS_WIDGETS,
  SEED_CMS_WIDGET_REFS,
  SEED_CMS_WIDGET_SOURCE_REFS,
  SEED_CMS_PAGES,
  SEED_CMS_PAGE_BLOCK_ACLS,
  SEED_CMS_PUBLISH_TASKS,
  SEED_CMS_PUBLISH_ARTIFACTS,
  SEED_CMS_DISTRIBUTION_TASKS,
  SEED_CMS_DISTRIBUTION_TASK_ITEMS,
} from '@zenith/shared/seed';
import { contentSearchVector, extendSearchTexts } from '../../services/cms/cms-search-vector';
import { extractCmsResourceRefFields } from '../../lib/cms-resource-uri';
import type { SeedContext } from './context';

export async function seedCms(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  const cmsEditorId = ctx.cmsEditorId;
  // 组织种子（organization）已确保编辑账号创建成功，这里收窄类型供下方 insert 使用
  if (cmsEditorId === undefined) throw new Error('CMS 编辑账号未初始化（组织种子未执行）');
  // ─── CMS：站点 / 模型 / 栏目 / 内容 / 标签 / 友链（数据来源：@zenith/shared SEED_CMS_*）──
  await db
    .insert(cmsSites)
    .overridingSystemValue()
    .values(
      SEED_CMS_SITES.map(
        ({
          id,
          parentId,
          name,
          code,
          domain,
          aliasDomains,
          isDefault,
          title,
          keywords,
          description,
          logo,
          favicon,
          icp,
          copyright,
          theme,
          themeRevision,
          templateRefsRevision,
          staticMode,
          robots,
          settings,
          status,
          sort,
          remark,
        }) => ({
          id,
          parentId,
          name,
          code,
          domain,
          aliasDomains,
          isDefault,
          title,
          keywords,
          description,
          logo,
          favicon,
          icp,
          copyright,
          theme,
          themeRevision,
          templateRefsRevision,
          staticMode,
          robots,
          settings,
          status,
          sort,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_sites_id_seq', GREATEST((SELECT MAX(id) FROM cms_sites), 1))`);
  await db.insert(cmsSiteInheritances).values(SEED_CMS_SITE_INHERITANCES).onConflictDoNothing();

  await db
    .insert(cmsModels)
    .overridingSystemValue()
    .values(
      SEED_CMS_MODELS.map(({ id, name, code, description, isSystem, status, sort }) => ({
        id,
        name,
        code,
        description,
        isSystem,
        status,
        sort,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_models_id_seq', GREATEST((SELECT MAX(id) FROM cms_models), 1))`);
  const cmsModelFieldRows = SEED_CMS_MODELS.flatMap((m) =>
    m.fields.map(
      ({
        id,
        modelId,
        name,
        label,
        fieldType,
        required,
        searchable,
        showInList,
        placeholder,
        defaultValue,
        optionSource,
        dictCode,
        options,
        sort,
      }) => ({
        id,
        modelId,
        name,
        label,
        fieldType,
        required,
        searchable,
        showInList,
        placeholder,
        defaultValue,
        optionSource,
        dictCode,
        options,
        sort,
      }),
    ),
  );
  if (cmsModelFieldRows.length > 0) {
    // 不指定 target：本表除主键外还有 (model_id, name) 唯一约束，模型字段经后台「先删后插」
    // 重存后 id 会重新分配，只挡 id 冲突会让重复 seed 撞上 name 约束直接抛错、卡死启动
    await db.insert(cmsModelFields).overridingSystemValue().values(cmsModelFieldRows).onConflictDoNothing();
    await db.execute(
      sql`SELECT setval('cms_model_fields_id_seq', GREATEST((SELECT MAX(id) FROM cms_model_fields), 1))`,
    );
  }

  await db
    .insert(cmsChannels)
    .overridingSystemValue()
    .values(
      SEED_CMS_CHANNELS.map(
        ({
          id,
          siteId,
          parentId,
          modelId,
          name,
          code,
          slug,
          path,
          type,
          linkUrl,
          listTemplate,
          detailTemplate,
          staticMode,
          detailPathRule,
          pageSize,
          pageContent,
          seoTitle,
          seoKeywords,
          seoDescription,
          image,
          visible,
          status,
          sort,
          settings,
        }) => ({
          id,
          siteId,
          parentId,
          modelId,
          name,
          code,
          slug,
          path,
          type,
          linkUrl,
          listTemplate,
          detailTemplate,
          staticMode,
          detailPathRule,
          pageSize,
          pageContent,
          seoTitle,
          seoKeywords,
          seoDescription,
          image,
          visible,
          status,
          sort,
          settings,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_channels_id_seq', GREATEST((SELECT MAX(id) FROM cms_channels), 1))`);
  await db
    .insert(cmsSiteUsers)
    .values(SEED_CMS_SITES.map((site) => ({ siteId: site.id, userId: cmsEditorId })))
    .onConflictDoNothing();
  await db
    .insert(cmsChannelUsers)
    .values(SEED_CMS_CHANNELS.map((channel) => ({ channelId: channel.id, userId: cmsEditorId })))
    .onConflictDoNothing();

  await db
    .insert(cmsDistributionRules)
    .overridingSystemValue()
    .values(
      SEED_CMS_DISTRIBUTION_RULES.map(
        ({
          id,
          name,
          sourceSiteId,
          sourceChannelId,
          targetSiteId,
          targetChannelId,
          mode,
          conflictStrategy,
          filters,
          scheduleCron,
          nextRunAt,
          lastRunAt,
          status,
          revision,
          remark,
        }) => ({
          id,
          name,
          sourceSiteId,
          sourceChannelId,
          targetSiteId,
          targetChannelId,
          mode,
          conflictStrategy,
          filters,
          scheduleCron,
          nextRunAt: nextRunAt ? new Date(nextRunAt) : null,
          lastRunAt: lastRunAt ? new Date(lastRunAt) : null,
          status,
          revision,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_distribution_rules_id_seq', GREATEST((SELECT MAX(id) FROM cms_distribution_rules), 1))`,
  );

  await db
    .insert(cmsTags)
    .overridingSystemValue()
    .values(
      SEED_CMS_TAGS.map(({ id, siteId, name, slug, groupName, contentCount }) => ({
        id,
        siteId,
        name,
        slug,
        groupName,
        contentCount,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_tags_id_seq', GREATEST((SELECT MAX(id) FROM cms_tags), 1))`);

  await db
    .insert(cmsContents)
    .overridingSystemValue()
    .values(
      SEED_CMS_CONTENTS.map(
        ({
          id,
          siteId,
          channelId,
          modelId,
          contentType,
          mediaData,
          title,
          subTitle,
          shortTitle,
          slug,
          summary,
          coverImage,
          author,
          editor,
          source,
          sourceUrl,
          isOriginal,
          body,
          extend,
          externalLink,
          isTop,
          topWeight,
          isRecommend,
          isHot,
          hasImage,
          hasVideo,
          hasAttachment,
          status,
          publishedAt,
          viewCount,
          sort,
          seoTitle,
          seoKeywords,
          seoDescription,
          socialImageAlt,
          twitterCreator,
          mappingSourceId,
          distributionRuleId,
          distributionSourceId,
          distributionSourceVersion,
          lockedAt,
          lockedBy,
          lockReason,
        }) => ({
          id,
          siteId,
          channelId,
          modelId,
          contentType,
          mediaData: mediaData as Record<string, unknown>,
          title,
          subTitle,
          shortTitle,
          slug,
          summary,
          coverImage,
          author,
          editor,
          source,
          sourceUrl,
          isOriginal,
          body,
          extend,
          externalLink,
          isTop,
          topWeight,
          isRecommend,
          isHot,
          status,
          hasImage: hasImage ?? false,
          hasVideo: hasVideo ?? false,
          hasAttachment: hasAttachment ?? false,
          publishedAt: publishedAt ? new Date(publishedAt) : null,
          viewCount,
          sort,
          seoTitle,
          seoKeywords,
          seoDescription,
          socialImageAlt,
          twitterCreator,
          mappingSourceId,
          distributionRuleId,
          distributionSourceId,
          distributionSourceVersion,
          lockedAt: lockedAt ? new Date(lockedAt) : null,
          lockedBy,
          lockReason,
          searchVector: contentSearchVector(siteId, { title, seoKeywords, summary, body }, extendSearchTexts(extend)),
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_contents_id_seq', GREATEST((SELECT MAX(id) FROM cms_contents), 1))`);
  const cmsContentTagRows = SEED_CMS_CONTENTS.flatMap((c) => c.tagIds.map((tagId) => ({ contentId: c.id, tagId })));
  if (cmsContentTagRows.length > 0) {
    await db.insert(cmsContentTags).values(cmsContentTagRows).onConflictDoNothing();
  }
  await db.insert(cmsContentChannels).values(SEED_CMS_CONTENT_CHANNELS).onConflictDoNothing();
  await db.insert(cmsContentRelations).values(SEED_CMS_CONTENT_RELATIONS).onConflictDoNothing();
  await db
    .insert(cmsContentVersions)
    .overridingSystemValue()
    .values(
      SEED_CMS_CONTENT_VERSIONS.map(({ id, contentId, version, title, snapshot, remark }) => ({
        id,
        contentId,
        version,
        title,
        snapshot,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_content_versions_id_seq', GREATEST((SELECT MAX(id) FROM cms_content_versions), 1))`,
  );

  await db
    .insert(cmsFriendLinkGroups)
    .overridingSystemValue()
    .values(
      SEED_CMS_FRIEND_LINK_GROUPS.map(({ id, siteId, name, code, status, sort, remark }) => ({
        id,
        siteId,
        name,
        code,
        status,
        sort,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_friend_link_groups_id_seq', GREATEST((SELECT MAX(id) FROM cms_friend_link_groups), 1))`,
  );

  await db
    .insert(cmsFriendLinks)
    .overridingSystemValue()
    .values(
      SEED_CMS_FRIEND_LINKS.map(({ id, siteId, groupId, name, url, logo, status, sort, remark }) => ({
        id,
        siteId,
        groupId,
        name,
        url,
        logo,
        status,
        sort,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_friend_links_id_seq', GREATEST((SELECT MAX(id) FROM cms_friend_links), 1))`);

  await db
    .insert(cmsAdSlots)
    .overridingSystemValue()
    .values(SEED_CMS_AD_SLOTS.map(({ id, siteId, code, name, remark }) => ({ id, siteId, code, name, remark })))
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_ad_slots_id_seq', GREATEST((SELECT MAX(id) FROM cms_ad_slots), 1))`);

  await db
    .insert(cmsAds)
    .overridingSystemValue()
    .values(
      SEED_CMS_ADS.map(({ id, slotId, name, image, linkUrl, sort, status }) => ({
        id,
        slotId,
        name,
        image,
        linkUrl,
        sort,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_ads_id_seq', GREATEST((SELECT MAX(id) FROM cms_ads), 1))`);

  await db
    .insert(cmsAdEvents)
    .overridingSystemValue()
    .values(
      SEED_CMS_AD_EVENTS.map(
        ({
          id,
          siteId,
          adId,
          slotId,
          eventType,
          occurredAt,
          visitorHash,
          ipHash,
          userAgent,
          device,
          referrer,
          path,
          memberId,
        }) => ({
          id,
          siteId,
          adId,
          slotId,
          eventType,
          occurredAt: new Date(occurredAt),
          visitorHash,
          ipHash,
          userAgent,
          device,
          referrer,
          path,
          memberId,
          dedupeKey: `seed-ad-event-${id}`,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_ad_events_id_seq', GREATEST((SELECT MAX(id) FROM cms_ad_events), 1))`);

  await db
    .insert(cmsForms)
    .overridingSystemValue()
    .values(
      SEED_CMS_FORMS.map(
        ({
          id,
          siteId,
          code,
          name,
          fields,
          successMessage,
          notifyEmail,
          captchaProvider,
          turnstileSiteKey,
          turnstileSecret,
          status,
        }) => ({
          id,
          siteId,
          code,
          name,
          fields,
          successMessage,
          notifyEmail,
          captchaProvider,
          turnstileSiteKey,
          turnstileSecret,
          status,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_forms_id_seq', GREATEST((SELECT MAX(id) FROM cms_forms), 1))`);

  await db
    .insert(cmsSensitiveWords)
    .overridingSystemValue()
    .values(SEED_CMS_SENSITIVE_WORDS.map(({ id, word, replaceWith, status }) => ({ id, word, replaceWith, status })))
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_sensitive_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_sensitive_words), 1))`,
  );

  await db
    .insert(cmsErrorProneWords)
    .overridingSystemValue()
    .values(
      SEED_CMS_ERROR_PRONE_WORDS.map(({ id, word, correction, status, remark }) => ({
        id,
        word,
        correction,
        status,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_error_prone_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_error_prone_words), 1))`,
  );

  await db
    .insert(cmsInteractions)
    .overridingSystemValue()
    .values(
      SEED_CMS_INTERACTIONS.map(
        ({
          id,
          siteId,
          code,
          kind,
          title,
          description,
          status,
          participantScope,
          repeatPolicy,
          resultVisibility,
          captchaPolicy,
          turnstileSiteKey,
          thankYouMessage,
          responseCount,
        }) => ({
          id,
          siteId,
          code,
          kind,
          title,
          description,
          status,
          participantScope,
          repeatPolicy,
          resultVisibility,
          captchaPolicy,
          turnstileSiteKey,
          thankYouMessage,
          responseCount,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_interactions_id_seq', GREATEST((SELECT MAX(id) FROM cms_interactions), 1))`);
  const interactionQuestionRows = SEED_CMS_INTERACTIONS.flatMap((interaction) =>
    interaction.questions.map(
      ({
        id,
        interactionId,
        label,
        type,
        required,
        options,
        minChoices,
        maxChoices,
        sort,
        allowOther,
        otherLabel,
        ratingMax,
        matrixRows,
        pageNo,
        visibleWhen,
      }) => ({
        id,
        interactionId,
        label,
        type,
        required,
        options: [...options],
        minChoices,
        maxChoices,
        sort,
        allowOther,
        otherLabel,
        ratingMax,
        matrixRows: [...matrixRows],
        pageNo,
        visibleWhen: visibleWhen ? { ...visibleWhen, values: [...visibleWhen.values] } : null,
      }),
    ),
  );
  if (interactionQuestionRows.length > 0) {
    await db
      .insert(cmsInteractionQuestions)
      .overridingSystemValue()
      .values(interactionQuestionRows)
      .onConflictDoNothing();
    await db.execute(
      sql`SELECT setval('cms_interaction_questions_id_seq', GREATEST((SELECT MAX(id) FROM cms_interaction_questions), 1))`,
    );
  }
  await db
    .insert(cmsInteractionResponses)
    .overridingSystemValue()
    .values(SEED_CMS_INTERACTION_RESPONSES.map((row) => ({ ...row, createdAt: new Date(row.createdAt) })))
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_interaction_responses_id_seq', GREATEST((SELECT MAX(id) FROM cms_interaction_responses), 1))`,
  );
  await db
    .insert(cmsInteractionAnswers)
    .overridingSystemValue()
    .values(
      SEED_CMS_INTERACTION_ANSWERS.map((row) => ({
        ...row,
        value: Array.isArray(row.value) ? [...row.value] : row.value,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_interaction_answers_id_seq', GREATEST((SELECT MAX(id) FROM cms_interaction_answers), 1))`,
  );
  await db
    .insert(cmsMemberSubscriptions)
    .overridingSystemValue()
    .values(
      SEED_CMS_SUBSCRIPTIONS.map(
        ({
          id,
          memberId,
          siteId,
          subjectType,
          subjectKey,
          subjectId,
          subjectLabel,
          notificationEnabled,
          active,
          pointsAwardedAt,
          createdAt,
          updatedAt,
        }) => ({
          id,
          memberId,
          siteId,
          subjectType,
          subjectKey,
          subjectId,
          subjectLabel,
          notificationEnabled,
          active,
          pointsAwardedAt: pointsAwardedAt ? new Date(pointsAwardedAt) : null,
          createdAt: new Date(createdAt),
          updatedAt: new Date(updatedAt),
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_member_subscriptions_id_seq', GREATEST((SELECT MAX(id) FROM cms_member_subscriptions), 1))`,
  );

  await db
    .insert(cmsLinkWords)
    .overridingSystemValue()
    .values(
      SEED_CMS_LINK_WORDS.map(({ id, siteId, keyword, url, maxReplaces, status }) => ({
        id,
        siteId,
        keyword,
        url,
        maxReplaces,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_link_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_link_words), 1))`);

  await db
    .insert(cmsComments)
    .overridingSystemValue()
    .values(
      SEED_CMS_COMMENTS.map(
        ({ id, siteId, contentId, memberId, nickname, content, status, riskFlag, ip, userAgent }) => ({
          id,
          siteId,
          contentId,
          memberId,
          nickname,
          content,
          status,
          riskFlag,
          ip,
          userAgent,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_comments_id_seq', GREATEST((SELECT MAX(id) FROM cms_comments), 1))`);

  await db
    .insert(cmsResourceFolders)
    .overridingSystemValue()
    .values(
      SEED_CMS_RESOURCE_FOLDERS.map(({ id, siteId, parentId, name, sort }) => ({ id, siteId, parentId, name, sort })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_resource_folders_id_seq', GREATEST((SELECT MAX(id) FROM cms_resource_folders), 1))`,
  );

  await db
    .insert(cmsResources)
    .overridingSystemValue()
    .values(
      SEED_CMS_RESOURCES.map(
        ({
          id,
          siteId,
          folderId,
          type,
          name,
          url,
          thumbUrl,
          fileId,
          ownsFile,
          size,
          width,
          height,
          mimeType,
          remark,
        }) => ({
          id,
          siteId,
          folderId,
          type,
          name,
          url,
          thumbUrl,
          fileId,
          ownsFile,
          size,
          width,
          height,
          mimeType,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_resources_id_seq', GREATEST((SELECT MAX(id) FROM cms_resources), 1))`);

  // 素材反向引用索引：与内容/栏目等写入路径同源，用同一套提取逻辑保证种子数据与运行时一致
  const cmsResourceRefRows = SEED_CMS_CONTENTS.flatMap((content) =>
    extractCmsResourceRefFields({
      coverImage: content.coverImage,
      body: content.body,
      mediaData: content.mediaData,
      extend: content.extend,
      attachments: content.attachments,
      externalLink: content.externalLink,
      sourceUrl: content.sourceUrl,
    }).map(({ field, resourceId }) => ({
      siteId: content.siteId,
      resourceId,
      ownerType: 'content' as const,
      ownerId: content.id,
      field,
    })),
  );
  if (cmsResourceRefRows.length > 0) {
    await db.insert(cmsResourceRefs).values(cmsResourceRefRows).onConflictDoNothing();
  }

  await db
    .insert(cmsSearchWords)
    .overridingSystemValue()
    .values(
      SEED_CMS_SEARCH_WORDS.map(({ id, siteId, word, type, groupName, weight, status, remark }) => ({
        id,
        siteId,
        word,
        type,
        groupName,
        weight,
        status,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_search_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_search_words), 1))`);

  await db
    .insert(cmsHotwordGroups)
    .overridingSystemValue()
    .values(SEED_CMS_HOTWORD_GROUPS.map(({ id, siteId, name, sort, status }) => ({ id, siteId, name, sort, status })))
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_hotword_groups_id_seq', GREATEST((SELECT MAX(id) FROM cms_hotword_groups), 1))`,
  );
  await db.insert(cmsHotwords).overridingSystemValue().values(SEED_CMS_HOTWORDS).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_hotwords_id_seq', GREATEST((SELECT MAX(id) FROM cms_hotwords), 1))`);

  await db
    .insert(cmsCollectRules)
    .overridingSystemValue()
    .values(
      SEED_CMS_COLLECT_RULES.map(
        ({
          id,
          siteId,
          channelId,
          name,
          listUrl,
          pageStart,
          pageEnd,
          listSelector,
          titleSelector,
          bodySelector,
          summarySelector,
          coverSelector,
          removeSelectors,
          autoPublish,
          localizeImages,
          maxItems,
          status,
          lastRunAt,
          remark,
        }) => ({
          id,
          siteId,
          channelId,
          name,
          listUrl,
          pageStart,
          pageEnd,
          listSelector,
          titleSelector,
          bodySelector,
          summarySelector,
          coverSelector,
          removeSelectors,
          autoPublish,
          localizeImages,
          maxItems,
          status,
          lastRunAt: lastRunAt ? new Date(lastRunAt) : null,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_collect_rules_id_seq', GREATEST((SELECT MAX(id) FROM cms_collect_rules), 1))`,
  );
  await db
    .insert(cmsCollectItems)
    .overridingSystemValue()
    .values(
      SEED_CMS_COLLECT_ITEMS.map(({ id, ruleId, url, title, status, contentId, error }) => ({
        id,
        ruleId,
        url,
        title,
        status,
        contentId,
        error,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_collect_items_id_seq', GREATEST((SELECT MAX(id) FROM cms_collect_items), 1))`,
  );

  await db
    .insert(cmsWidgets)
    .overridingSystemValue()
    .values(
      SEED_CMS_WIDGETS.map((widget) => ({
        id: widget.id,
        siteId: widget.siteId,
        name: widget.name,
        code: widget.code,
        type: widget.type,
        schemaVersion: widget.schemaVersion,
        draftData: widget.draftData,
        publishedData: widget.publishedData,
        publishedName: widget.publishedName,
        draftRevision: widget.draftRevision,
        publishedRevision: widget.publishedRevision,
        status: widget.status,
        defaultRendererKey: widget.defaultRendererKey,
        remark: widget.remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_widgets_id_seq', GREATEST((SELECT MAX(id) FROM cms_widgets), 1))`);
  await db
    .insert(cmsWidgetSourceRefs)
    .overridingSystemValue()
    .values(
      SEED_CMS_WIDGET_SOURCE_REFS.map(({ id, siteId, widgetId, itemId, sourceType, sourceId, createdAt }) => ({
        id,
        siteId,
        widgetId,
        itemId,
        sourceType,
        sourceId,
        createdAt: new Date(createdAt),
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_widget_source_refs_id_seq', GREATEST((SELECT MAX(id) FROM cms_widget_source_refs), 1))`,
  );

  await db
    .insert(cmsPages)
    .overridingSystemValue()
    .values(
      SEED_CMS_PAGES.map(
        ({
          id,
          siteId,
          name,
          slug,
          path,
          isHome,
          blocks,
          requiresDynamic,
          seoTitle,
          seoKeywords,
          seoDescription,
          status,
          remark,
        }) => ({
          id,
          siteId,
          name,
          slug,
          path,
          isHome,
          blocks,
          requiresDynamic,
          seoTitle,
          seoKeywords,
          seoDescription,
          status,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_pages_id_seq', GREATEST((SELECT MAX(id) FROM cms_pages), 1))`);
  await db
    .insert(cmsPageBlockAcls)
    .overridingSystemValue()
    .values(
      SEED_CMS_PAGE_BLOCK_ACLS.map(({ id, pageId, blockId, subjectType, subjectId, createdAt }) => ({
        id,
        pageId,
        blockId,
        subjectType,
        subjectId,
        createdAt: new Date(createdAt),
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_page_block_acls_id_seq', GREATEST((SELECT MAX(id) FROM cms_page_block_acls), 1))`,
  );
  await db
    .insert(cmsWidgetRefs)
    .overridingSystemValue()
    .values(
      SEED_CMS_WIDGET_REFS.map(
        ({ id, siteId, widgetId, ownerType, ownerId, field, rendererKey, styleProps, createdAt, updatedAt }) => ({
          id,
          siteId,
          widgetId,
          ownerType,
          ownerId,
          field,
          rendererKey,
          styleProps,
          createdAt: new Date(createdAt),
          updatedAt: new Date(updatedAt),
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_widget_refs_id_seq', GREATEST((SELECT MAX(id) FROM cms_widget_refs), 1))`);
  const widgetResourceRefs = SEED_CMS_WIDGETS.flatMap((widget) =>
    extractCmsResourceRefFields({
      draftData: widget.draftData,
      publishedData: widget.publishedData,
    }).map(({ field, resourceId }) => ({
      siteId: widget.siteId,
      resourceId,
      ownerType: 'widget' as const,
      ownerId: widget.id,
      field,
    })),
  );
  if (widgetResourceRefs.length > 0) {
    await db.insert(cmsResourceRefs).values(widgetResourceRefs).onConflictDoNothing();
  }

  const seedPublishTaskInput = SEED_CMS_PUBLISH_TASKS[0];
  const [insertedPublishTask] = await db
    .insert(asyncTasks)
    .values({
      taskType: seedPublishTaskInput.taskType,
      title: seedPublishTaskInput.title,
      status: seedPublishTaskInput.status,
      payload: seedPublishTaskInput.payload,
      totalCount: seedPublishTaskInput.totalCount,
      processedCount: seedPublishTaskInput.processedCount,
      failedCount: seedPublishTaskInput.failedCount,
      progressNote: seedPublishTaskInput.progressNote,
      result: seedPublishTaskInput.result,
      attempts: seedPublishTaskInput.attempts,
      maxAttempts: seedPublishTaskInput.maxAttempts,
      retryDelayMs: 5000,
      startedAt: new Date(seedPublishTaskInput.startedAt),
      completedAt: new Date(seedPublishTaskInput.completedAt),
      createdAt: new Date(seedPublishTaskInput.createdAt),
      idempotencyKey: 'seed:cms-publish-stage3-demo',
    })
    .onConflictDoNothing()
    .returning({ id: asyncTasks.id });
  const seedPublishTask =
    insertedPublishTask ??
    (
      await db
        .select({ id: asyncTasks.id })
        .from(asyncTasks)
        .where(eq(asyncTasks.idempotencyKey, 'seed:cms-publish-stage3-demo'))
        .limit(1)
    )[0];
  if (!seedPublishTask) throw new Error('CMS 发布演示任务 seed 失败');

  await db
    .insert(cmsPublishArtifacts)
    .overridingSystemValue()
    .values(
      SEED_CMS_PUBLISH_ARTIFACTS.map(
        ({ id, taskId: _taskId, generatedAt, createdAt, updatedAt: _updatedAt, ...artifact }) => ({
          id,
          ...artifact,
          taskId: seedPublishTask.id,
          generatedAt: new Date(generatedAt),
          createdAt: new Date(createdAt),
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('cms_publish_artifacts_id_seq', GREATEST((SELECT MAX(id) FROM cms_publish_artifacts), 1))`,
  );

  const seedDistributionTaskInput = SEED_CMS_DISTRIBUTION_TASKS[0];
  const [insertedDistributionTask] = await db
    .insert(asyncTasks)
    .values({
      taskType: seedDistributionTaskInput.taskType,
      title: seedDistributionTaskInput.title,
      status: seedDistributionTaskInput.status,
      payload: seedDistributionTaskInput.payload,
      totalCount: seedDistributionTaskInput.totalCount,
      processedCount: seedDistributionTaskInput.processedCount,
      failedCount: seedDistributionTaskInput.failedCount,
      progressNote: seedDistributionTaskInput.progressNote,
      result: seedDistributionTaskInput.result,
      attempts: seedDistributionTaskInput.attempts,
      maxAttempts: seedDistributionTaskInput.maxAttempts,
      retryDelayMs: 5000,
      startedAt: new Date(seedDistributionTaskInput.startedAt),
      completedAt: new Date(seedDistributionTaskInput.completedAt),
      createdAt: new Date(seedDistributionTaskInput.createdAt),
      idempotencyKey: 'seed:cms-distribution-stage5-demo',
    })
    .onConflictDoNothing()
    .returning({ id: asyncTasks.id });
  const seedDistributionTask =
    insertedDistributionTask ??
    (
      await db
        .select({ id: asyncTasks.id })
        .from(asyncTasks)
        .where(eq(asyncTasks.idempotencyKey, 'seed:cms-distribution-stage5-demo'))
        .limit(1)
    )[0];
  if (!seedDistributionTask) throw new Error('CMS 分发演示任务 seed 失败');
  await db
    .insert(asyncTaskItems)
    .values(
      SEED_CMS_DISTRIBUTION_TASK_ITEMS.map((item) => ({
        taskId: seedDistributionTask.id,
        itemKey: item.key,
        label: item.label,
        status: item.status,
        message: item.message,
        data: item.data,
      })),
    )
    .onConflictDoNothing();

  // Seed the same immutable model/content lifecycle used by application writes.
  await db.transaction(async (tx) => {
    let designVersions: typeof import('../../services/cms/cms-design-versions.service') | null = null;
    let revisions: typeof import('../../services/cms/cms-content-revisions.service') | null = null;
    for (const seed of SEED_CMS_MODELS) {
      const [model] = await tx.select().from(cmsModels).where(eq(cmsModels.id, seed.id)).limit(1);
      if (model && !model.publishedVersionId) {
        designVersions ??= await import('../../services/cms/cms-design-versions.service');
        await designVersions.captureCmsModelVersion(tx, model.id);
      }
    }
    for (const seed of SEED_CMS_CONTENTS) {
      const [existing] = await tx
        .select()
        .from(cmsContentWorkingCopies)
        .where(eq(cmsContentWorkingCopies.contentId, seed.id))
        .limit(1);
      if (existing) continue;
      const [content] = await tx.select().from(cmsContents).where(eq(cmsContents.id, seed.id)).limit(1);
      if (!content) continue;
      revisions ??= await import('../../services/cms/cms-content-revisions.service');
      const working = await revisions.initializeCmsContentWorkingCopy(tx, content);
      const revision = await revisions.freezeCmsContentRevision(
        tx,
        content,
        working,
        'checkpoint',
        '初始演示内容完整修订',
      );
      if (content.status === 'published') await revisions.approveCmsRevision(tx, revision.id);
      await tx
        .update(cmsContentWorkingCopies)
        .set({
          editorialStatus:
            content.status === 'published'
              ? 'clean'
              : content.status === 'pending'
                ? 'pending'
                : content.status === 'rejected'
                  ? 'rejected'
                  : 'draft',
          submittedRevisionId: content.status === 'pending' ? revision.id : null,
          approvedRevisionId: content.status === 'published' ? revision.id : null,
          publishedRevisionId: content.status === 'published' ? revision.id : null,
        })
        .where(eq(cmsContentWorkingCopies.contentId, content.id));
      if (content.status === 'pending' || content.status === 'rejected')
        await tx.update(cmsContents).set({ status: 'draft' }).where(eq(cmsContents.id, content.id));
    }
  });
  logger.info('  ✔ CMS seeded (onConflictDoNothing)');
}
