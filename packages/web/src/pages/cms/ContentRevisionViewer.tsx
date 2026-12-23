import type { ReactNode } from 'react';
import { Descriptions, Image, Space, Tag, Typography } from '@douyinfe/semi-ui';
import DOMPurify from 'dompurify';
import {
  CMS_CONTENT_STATUS_LABELS,
  CMS_CONTENT_TYPE_LABELS,
  type CmsContent,
  type CmsModelField,
} from '@zenith/shared/cms';
import { formatBytes } from '@zenith/shared/core';
import { formatDateTime } from '@/utils/date';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { cmsModelFieldOptions } from './model-field-renderer';
import './ContentRevisionViewer.css';

/**
 * 段落：标题 + 内容。
 *
 * 详情面板统一用 6 级标题、8px 下间距分组（与异常详情抽屉、异常问题详情一致），
 * 段落之间只靠 Space 的留白拉开——不再套卡片外壳，与「zx-panel 无卡片面板」的全站语言一致。
 */
function Section({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <div style={{ width: '100%' }}>
      <Typography.Title heading={6} style={{ marginBottom: 8 }}>
        {title}
      </Typography.Title>
      {children}
    </div>
  );
}

/** 审批、历史和业务详情共用完整稿件视图；调用方获取有权查看的确定修订。 */
export function ContentRevisionViewer({
  content,
  fields = content.modelFields ?? [],
  heading = '稿件详情',
}: Readonly<{
  content: CmsContent;
  fields?: readonly CmsModelField[];
  heading?: string;
}>) {
  const valueText = (value: unknown): string => {
    if (value == null || value === '') return EMPTY_PLACEHOLDER;
    if (typeof value === 'boolean') return value ? '是' : '否';
    return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
  };
  const fieldMap = new Map(fields.map((field) => [field.name, field]));
  const safeLink = (value: string | null | undefined) =>
    value && /^(https?:\/\/|\/(?!\/))/.test(value) ? value : undefined;
  const linkText = (value: string | null | undefined) => {
    const href = safeLink(value);
    return href ? (
      <Typography.Text link={{ href, target: '_blank', rel: 'noreferrer' }}>{value}</Typography.Text>
    ) : (
      valueText(value)
    );
  };
  const extendEntries = Object.entries(content.extend);
  return (
    <Space vertical align="start" spacing={16} style={{ width: '100%' }}>
      {/* 抬头：本次查看口径（审核稿 / 工作稿 / 历史修订）做小字提纲，标题与状态标签同排 */}
      <div style={{ width: '100%' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            marginBottom: 6,
            fontSize: 12,
            lineHeight: '18px',
            color: 'var(--semi-color-text-2)',
          }}
        >
          <span>{heading}</span>
          <span>·</span>
          <span>{content.revisionId ? `固定修订 #${content.revisionId}` : `工作稿 v${content.version}`}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Typography.Title heading={5} style={{ margin: 0 }}>
            {content.title || '未命名内容'}
          </Typography.Title>
          <Tag>{CMS_CONTENT_TYPE_LABELS[content.contentType]}</Tag>
          <Tag>{CMS_CONTENT_STATUS_LABELS[content.status]}</Tag>
        </div>
        {content.subTitle ? (
          <Typography.Paragraph style={{ margin: '6px 0 0' }}>{content.subTitle}</Typography.Paragraph>
        ) : null}
        {content.summary ? (
          <Typography.Paragraph type="secondary" style={{ margin: '4px 0 0' }}>
            {content.summary}
          </Typography.Paragraph>
        ) : null}
        {content.coverImage ? (
          <Image
            src={content.coverImage}
            alt={content.socialImageAlt || content.title}
            width={240}
            style={{ marginTop: 12 }}
          />
        ) : null}
      </div>

      {/* 字段一律「标签在左、值在右」单列排布：Semi 的 row（双行）模式会把值渲染成 16–20px 粗体，
          二十来个字段并排后会像一排海报标题，且 flex 换行导致各行列宽对不齐。 */}
      <Descriptions
        size="small"
        data={[
          { key: '语言', value: content.locale },
          { key: '内容负责人', value: content.ownerId ? `用户 #${content.ownerId}` : EMPTY_PLACEHOLDER },
          { key: '审稿截止', value: content.dueAt ? formatDateTime(content.dueAt) : EMPTY_PLACEHOLDER },
          { key: '源修订', value: content.sourceRevisionId ? `#${content.sourceRevisionId}` : EMPTY_PLACEHOLDER },
          { key: '栏目', value: content.channelName ?? `#${content.channelId}` },
          {
            key: '作者 / 责任编辑',
            value: [content.author, content.editor].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER,
          },
          { key: '来源', value: content.source || EMPTY_PLACEHOLDER },
          { key: '来源链接', value: linkText(content.sourceUrl) },
          {
            key: '标签',
            value: content.tags?.map((tag) => tag.name).join('、') || content.tagIds?.join('、') || EMPTY_PLACEHOLDER,
          },
          { key: '副栏目', value: content.extraChannelIds?.join('、') || EMPTY_PLACEHOLDER },
          { key: '相关文章', value: content.relatedIds?.join('、') || EMPTY_PLACEHOLDER },
          {
            key: '属性',
            value:
              [
                content.isOriginal && '原创',
                content.isTop && `置顶 ${content.topWeight}`,
                content.isRecommend && '推荐',
                content.isHot && '热门',
              ]
                .filter(Boolean)
                .join('、') || EMPTY_PLACEHOLDER,
          },
          ...(content.externalLink ? [{ key: '跳转链接', value: linkText(content.externalLink) }] : []),
        ]}
      />

      {content.mediaData.images?.length ? (
        <Section title="图集">
          <Space wrap align="start">
            {content.mediaData.images.map((item, index) => (
              <figure key={`${item.url}-${index}`} style={{ margin: 0, maxWidth: 240 }}>
                <Image src={item.url} alt={item.caption || `图片 ${index + 1}`} width={240} />
                <figcaption>{item.caption}</figcaption>
              </figure>
            ))}
          </Space>
        </Section>
      ) : null}

      {content.mediaData.mediaUrl ? (
        <Section title="音视频">
          {content.mediaData.mediaType === 'audio' ? (
            <audio controls src={content.mediaData.mediaUrl} style={{ width: '100%' }} />
          ) : (
            <video
              controls
              src={content.mediaData.mediaUrl}
              poster={content.mediaData.poster}
              style={{ width: '100%', maxHeight: 420 }}
            />
          )}
          <Typography.Text type="tertiary">{content.mediaData.duration}</Typography.Text>
        </Section>
      ) : null}

      {content.body ? (
        <Section title="正文">
          <div
            className="cms-revision-body"
            style={{ overflowWrap: 'anywhere' }}
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(content.body) }}
          />
        </Section>
      ) : null}

      {content.attachments.length ? (
        <Section title="附件">
          <Space vertical align="start">
            {content.attachments.map((item, index) => (
              <Typography.Text
                key={`${item.url}-${index}`}
                link={{ href: safeLink(item.url), target: '_blank', rel: 'noreferrer' }}
              >
                {item.name}（{formatBytes(item.size)}）
              </Typography.Text>
            ))}
          </Space>
        </Section>
      ) : null}

      {extendEntries.length ? (
        <Section title="模型字段">
          <Descriptions
            size="small"
            data={extendEntries.map(([name, value]) => {
              const field = fieldMap.get(name);
              const options = field ? cmsModelFieldOptions(field) : [];
              const label = field?.label ?? name;
              if (field?.fieldType === 'richtext' && typeof value === 'string')
                return {
                  key: label,
                  value: (
                    <div
                      className="cms-revision-body"
                      dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(value) }}
                    />
                  ),
                };
              if (field?.fieldType === 'image' && typeof value === 'string')
                return { key: label, value: <Image src={value} alt={label} width={160} /> };
              if (field?.fieldType === 'file' && typeof value === 'string' && safeLink(value))
                return {
                  key: label,
                  value: (
                    <Typography.Text link={{ href: safeLink(value), target: '_blank', rel: 'noreferrer' }}>
                      查看文件
                    </Typography.Text>
                  ),
                };
              const display = options.length
                ? (Array.isArray(value) ? value : [value])
                    .map((item) => options.find((option) => option.value === item)?.label ?? valueText(item))
                    .join('、')
                : valueText(value);
              return {
                key: label,
                value: <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{display}</span>,
              };
            })}
          />
        </Section>
      ) : null}

      <Section title="发布与展示">
        <Descriptions
          size="small"
          data={[
            {
              key: '计划发布时间',
              value: content.scheduledAt ? formatDateTime(content.scheduledAt) : EMPTY_PLACEHOLDER,
            },
            { key: '过期下线', value: content.expireAt ? formatDateTime(content.expireAt) : EMPTY_PLACEHOLDER },
            { key: '置顶到期', value: content.topExpireAt ? formatDateTime(content.topExpireAt) : EMPTY_PLACEHOLDER },
            { key: 'SEO 标题', value: valueText(content.seoTitle) },
            { key: 'SEO 描述', value: valueText(content.seoDescription) },
            { key: 'SEO 关键词', value: valueText(content.seoKeywords) },
            {
              key: '路径 / 模板',
              value:
                [content.staticPath || content.slug, content.detailTemplate].filter(Boolean).join(' / ') ||
                EMPTY_PLACEHOLDER,
            },
            { key: '短标题', value: valueText(content.shortTitle) },
            {
              key: '标题样式',
              value:
                [content.titleStyle.bold && '加粗', content.titleStyle.color].filter(Boolean).join(' / ') ||
                EMPTY_PLACEHOLDER,
            },
            {
              key: '社交图片说明 / 作者',
              value: [content.socialImageAlt, content.twitterCreator].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER,
            },
            { key: '排序', value: content.sort },
          ]}
        />
      </Section>
    </Space>
  );
}
