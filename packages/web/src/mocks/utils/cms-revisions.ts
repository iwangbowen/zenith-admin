import type { CmsContent, CmsContentVersion } from '@zenith/shared/cms';
import {
  cmsEditorialStatusAfterPublication,
  cmsEditorialStatusAfterEdit,
  cmsPublicationValuesEqual,
  cmsContentRevisionSnapshotSchema,
} from '@zenith/shared/cms';
import { stableStringify } from '@zenith/shared/core';
import {
  mockCmsContents,
  mockCmsContentVersions,
  mockCmsModels,
  mockCmsTags,
  mockCmsChannels,
  mockCmsResources,
} from '../data/cms';
import { MockHttpError } from './contract';
import { conflict, locked, notFound } from './handlers';
import { mockDateTime } from './date';
import { validateMockCmsTaxonomySelection } from './cms-taxonomy';
import { normalizeMockCmsDocument } from './cms-document';

const publicContents = new Map<number, CmsContent>();
const reviewRevisions = new Map<number, number>();
const distributionBases = new Map<number, Record<string, unknown>>();
const resourcePins = new Map<number, Map<number, string>>();
const workingSnapshot = (content: Record<string, unknown>) => cmsContentRevisionSnapshotSchema.parse(content);

function resolveSelectedResources(content: CmsContent, refreshIds: readonly number[] = []) {
  const pins = resourcePins.get(content.id) ?? new Map<number, string>();
  for (const id of refreshIds) pins.delete(id);
  const resolved = JSON.parse(JSON.stringify(content), (_key, value: unknown) =>
    typeof value === 'string'
      ? value.replace(/cms-res:\/\/([1-9]\d*)(?![\dA-Za-z_-])/g, (_match, rawId: string) => {
          const id = Number(rawId);
          const resource = mockCmsResources.find((item) => item.id === id && item.siteId === content.siteId);
          if (!resource) throw new MockHttpError(notFound('素材不存在或不属于本站', { status: 404 }));
          const url = pins.get(id) ?? resource.url;
          pins.set(id, url);
          return url;
        })
      : value,
  ) as CmsContent;
  resourcePins.set(content.id, pins);
  Object.assign(content, resolved);
}
const distributionPending = new Map<
  number,
  {
    sourceVersion: number;
    incoming: Record<string, unknown>;
    conflicts: { field: string; base: unknown; target: unknown; incoming: unknown }[];
  }
>();
let initialized = false;
function initialize() {
  if (initialized) return;
  initialized = true;
  for (const content of mockCmsContents) {
    content.editorialStatus ??=
      content.status === 'published'
        ? 'clean'
        : content.status === 'pending'
          ? 'pending'
          : content.status === 'rejected'
            ? 'rejected'
            : 'draft';
    if (content.status === 'pending' || content.status === 'rejected') content.status = 'draft';
    content.ownerId ??= null;
    content.locale ||= 'zh-CN';
    content.translationOfId ??= null;
    content.sourceRevisionId ??= null;
    content.dueAt ??= null;
    content.publishedRevisionId ??= null;
    content.submittedRevisionId ??= null;
    content.approvedRevisionId ??= null;
    content.hasUnpublishedChanges ??= content.status !== 'published';
    content.modelFields ??= structuredClone(mockCmsModels.find((model) => model.id === content.modelId)?.fields ?? []);
    content.bodyDocument ??= normalizeMockCmsDocument(content.body ?? '');
    if (content.status === 'published') {
      const revision = freezeMockCmsRevision(content.id, 'publication');
      content.publishedRevisionId = revision.id;
      content.approvedRevisionId = revision.id;
      publicContents.set(content.id, structuredClone(content));
    }
  }
}
export function getMockCmsWorkingContent(id: number): CmsContent {
  initialize();
  const content = mockCmsContents.find((item) => item.id === id);
  if (!content) throw new MockHttpError(notFound('内容不存在', { status: 404 }));
  content.bodyDocument ??= normalizeMockCmsDocument(content.body ?? '');
  content.channelName = mockCmsChannels.find((channel) => channel.id === content.channelId)?.name ?? null;
  content.tags = mockCmsTags.filter((tag) => content.tagIds.includes(tag.id));
  return content;
}
export function assertMockCmsCas(id: number, expectedVersion: number): CmsContent {
  const content = getMockCmsWorkingContent(id);
  if (!Number.isInteger(expectedVersion) || content.version !== expectedVersion)
    throw new MockHttpError(conflict('内容已被修改，请刷新版本后重试', { status: 409 }));
  return content;
}
export function freezeMockCmsRevision(contentId: number, kind = 'checkpoint'): CmsContentVersion {
  const content = getMockCmsWorkingContent(contentId);
  validateMockCmsTaxonomySelection(content, false);
  resolveSelectedResources(content);
  const revision: CmsContentVersion = {
    id: Math.max(0, ...mockCmsContentVersions.map((item) => item.id)) + 1,
    contentId,
    version: content.version,
    sourceVersion: content.version,
    title: content.title,
    snapshot: structuredClone(content),
    kind,
    hash: `demo-${contentId}-${content.version}-${crypto.randomUUID()}`,
    remark: kind === 'checkpoint' ? '手动保存' : kind,
    createdByName: 'admin',
    createdAt: mockDateTime(),
  };
  mockCmsContentVersions.unshift(revision);
  return revision;
}
export function getMockCmsRevision(id: number): CmsContentVersion | undefined {
  initialize();
  return mockCmsContentVersions.find((revision) => revision.id === id);
}
export function getMockCmsRevisionContent(id: number): CmsContent {
  const revision = getMockCmsRevision(id);
  if (!revision) throw new MockHttpError(notFound('修订不存在', { status: 404 }));
  return {
    ...getMockCmsWorkingContent(revision.contentId),
    ...structuredClone(revision.snapshot),
    revisionId: revision.id,
    contentHash: revision.hash,
  } as CmsContent;
}
export function bindMockCmsReview(instanceId: number | null, revisionId: number) {
  if (instanceId) reviewRevisions.set(instanceId, revisionId);
}
export function getMockCmsReviewContent(contentId: number, instanceId: number): CmsContent {
  getMockCmsWorkingContent(contentId);
  const revisionId = reviewRevisions.get(instanceId);
  if (!revisionId) throw new MockHttpError(notFound('该审批轮次没有冻结稿件', { status: 404 }));
  return getMockCmsRevisionContent(revisionId);
}
export function activateMockCmsRevision(revisionId: number): CmsContent {
  const revision = getMockCmsRevision(revisionId);
  if (!revision) throw new MockHttpError(notFound('修订不存在', { status: 404 }));
  const content = getMockCmsWorkingContent(revision.contentId);
  const published = getMockCmsRevisionContent(revisionId);
  published.status = 'published';
  published.publishedAt = mockDateTime();
  published.publishedRevisionId = revisionId;
  publicContents.set(content.id, published);
  content.status = 'published';
  content.publishedRevisionId = revisionId;
  content.publishedAt = published.publishedAt;
  content.hasUnpublishedChanges = !cmsPublicationValuesEqual(
    workingSnapshot(content),
    workingSnapshot(revision.snapshot),
  );
  content.editorialStatus = cmsEditorialStatusAfterPublication(content.editorialStatus, !content.hasUnpublishedChanges);
  return content;
}
export function getMockCmsPublishedContent(contentId: number): CmsContent | undefined {
  initialize();
  const work = mockCmsContents.find((item) => item.id === contentId);
  if (!work || work.status !== 'published' || (work as CmsContent & { deleted?: boolean }).deleted) return undefined;
  return publicContents.get(contentId);
}
export function withdrawMockCmsContent(contentId: number) {
  const content = getMockCmsWorkingContent(contentId);
  content.status = 'offline';
  publicContents.delete(contentId);
}
export function saveMockCmsWorkingContent(
  contentId: number,
  values: Record<string, unknown>,
  expectedVersion: number,
  mode = 'manual',
): CmsContent {
  const content = assertMockCmsCas(contentId, expectedVersion);
  if (content.lockedAt) throw new MockHttpError(locked('内容已被持久锁定', { status: 423 }));
  const {
    expectedVersion: _version,
    saveMode: _mode,
    status: _status,
    editorialStatus: _editorialStatus,
    refreshResourceIds,
    ...patch
  } = values;
  const candidate = { ...content, ...structuredClone(patch) };
  if (typeof patch.body === 'string')
    candidate.bodyDocument = normalizeMockCmsDocument(patch.body, content.bodyDocument);
  validateMockCmsTaxonomySelection(candidate, false);
  resolveSelectedResources(
    candidate,
    Array.isArray(refreshResourceIds) ? refreshResourceIds.filter((id): id is number => typeof id === 'number') : [],
  );
  const before = workingSnapshot(content);
  const next = workingSnapshot(candidate);
  if (stableStringify(before) === stableStringify(next)) return content;
  const publicValuesChanged = !cmsPublicationValuesEqual(before, next);
  const published = content.publishedRevisionId ? getMockCmsRevision(content.publishedRevisionId) : undefined;
  const hasUnpublishedChanges = !published || !cmsPublicationValuesEqual(next, workingSnapshot(published.snapshot));
  Object.assign(content, candidate, {
    version: content.version + 1,
    editorialStatus: cmsEditorialStatusAfterEdit(content.editorialStatus, publicValuesChanged, !hasUnpublishedChanges),
    hasUnpublishedChanges,
    ...(publicValuesChanged ? { rejectReason: null } : {}),
    updatedAt: mockDateTime(),
  });
  if (mode === 'manual') freezeMockCmsRevision(contentId);
  return content;
}
export function restoreMockCmsRevision(contentId: number, revisionId: number, expectedVersion: number): CmsContent {
  const content = assertMockCmsCas(contentId, expectedVersion);
  const revision = getMockCmsRevision(revisionId);
  if (!revision || revision.contentId !== contentId) throw new MockHttpError(notFound('版本不存在', { status: 404 }));
  const {
    id: _id,
    siteId: _site,
    version: _version,
    status: _status,
    editorialStatus: _editorial,
    publishedAt: _publishedAt,
    publishedRevisionId: _published,
    submittedRevisionId: _submitted,
    approvedRevisionId: _approved,
    ...snapshot
  } = revision.snapshot;
  return saveMockCmsWorkingContent(content.id, snapshot, expectedVersion);
}

const DISTRIBUTED_FIELDS = [
  'title',
  'subTitle',
  'shortTitle',
  'summary',
  'body',
  'bodyDocument',
  'extend',
  'mediaData',
  'attachments',
  'coverImage',
  'titleStyle',
  'seoTitle',
  'seoKeywords',
  'seoDescription',
] as const;
const distributionValues = (source: CmsContent) =>
  Object.fromEntries(DISTRIBUTED_FIELDS.map((field) => [field, structuredClone(source[field] ?? null)]));
export function setMockCmsDistributionBase(contentId: number, source: CmsContent) {
  distributionBases.set(contentId, distributionValues(source));
}
export function mergeMockCmsDistribution(contentId: number, source: CmsContent): boolean {
  const target = getMockCmsWorkingContent(contentId);
  const baseline = distributionBases.get(contentId) ?? distributionValues(target);
  const incoming = distributionValues(source);
  const current = distributionValues(target);
  const changes: Record<string, unknown> = {};
  const conflicts: { field: string; base: unknown; target: unknown; incoming: unknown }[] = [];
  for (const field of DISTRIBUTED_FIELDS) {
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (same(baseline[field], incoming[field])) continue;
    if (same(current[field], baseline[field]) || same(current[field], incoming[field]))
      changes[field] = incoming[field];
    else conflicts.push({ field, base: baseline[field], target: current[field], incoming: incoming[field] });
  }
  if (Object.keys(changes).length) saveMockCmsWorkingContent(contentId, changes, target.version, 'autosave');
  if (conflicts.length) {
    distributionPending.set(contentId, { sourceVersion: source.version, incoming, conflicts });
    return false;
  }
  distributionBases.set(contentId, incoming);
  distributionPending.delete(contentId);
  target.distributionSourceVersion = source.version;
  return true;
}
export function getMockCmsDistributionConflict(contentId: number) {
  const target = getMockCmsWorkingContent(contentId);
  const pending = distributionPending.get(contentId);
  if (!pending) return null;
  return {
    version: target.version,
    sourceVersion: pending.sourceVersion,
    targetOwnedFields: ['channelId', 'locale', 'ownerId', 'slug'],
    conflicts: pending.conflicts,
  };
}
export function resolveMockCmsDistribution(
  contentId: number,
  expectedVersion: number,
  choices: Record<string, 'source' | 'target'>,
) {
  const target = assertMockCmsCas(contentId, expectedVersion);
  const pending = distributionPending.get(contentId);
  if (!pending || pending.conflicts.some((item) => !choices[item.field]))
    throw new MockHttpError(conflict('请为所有冲突选择来源或目标', { status: 409 }));
  const patch = Object.fromEntries(
    pending.conflicts.map((item) => [item.field, choices[item.field] === 'source' ? item.incoming : item.target]),
  );
  saveMockCmsWorkingContent(contentId, patch, expectedVersion);
  target.distributionSourceVersion = pending.sourceVersion;
  distributionBases.set(contentId, pending.incoming);
  distributionPending.delete(contentId);
  return { version: target.version };
}

export function resetMockCmsRevisions() {
  publicContents.clear();
  reviewRevisions.clear();
  distributionBases.clear();
  distributionPending.clear();
  resourcePins.clear();
  initialized = false;
}
