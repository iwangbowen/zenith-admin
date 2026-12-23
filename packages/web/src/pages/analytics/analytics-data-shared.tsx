/* oxlint-disable react/only-export-components -- 搜索参数/常量与标签组件同文件（无缓存副作用） */
import { Tag } from '@douyinfe/semi-ui';
import type { TagColor } from '@douyinfe/semi-ui/lib/es/tag';
import { enumValueOf } from '@zenith/shared/core';
import {
  ANALYTICS_DEVICE_TYPE_OPTIONS,
  ANALYTICS_EVENT_META_STATUS_LABELS,
  ANALYTICS_EVENT_META_STATUS_OPTIONS,
  ANALYTICS_EVENT_PROPERTY_TYPES,
  USER_BEHAVIOR_EVENT_TYPE_LABELS,
  userBehaviorEventTypeEnum,
  type AnalyticsEventMeta,
  type AnalyticsEventMetaReferences,
  type UserBehaviorEventType,
} from '@zenith/shared/analytics';
import type { AnalyticsSettings } from '@zenith/shared/settings';

/** 数据管理页的搜索参数、选项常量与事件标签（原 AnalyticsDataPage.tsx 内嵌）。 */
export const PAGE_SIZE = 20;

function referencePart(label: string, items: Array<{ name: string }>) {
  if (items.length === 0) return null;
  const names = items
    .slice(0, 3)
    .map((item) => `「${item.name}」`)
    .join('、');
  return `${items.length} 个${label}（${names}${items.length > 3 ? ' 等' : ''}）`;
}

/** 下游引用摘要：如「2 个漏斗报表（「注册转化」）、1 个 A/B 实验（「新首页」）」 */
export function referencesSummaryText(refs: AnalyticsEventMetaReferences) {
  return [
    referencePart('漏斗报表', refs.savedReports),
    referencePart('用户分群', refs.segments),
    referencePart('A/B 实验', refs.experiments),
  ]
    .filter(Boolean)
    .join('、');
}

const EVENT_TYPE_COLOR: Record<UserBehaviorEventType, TagColor> = {
  page_view: 'blue',
  page_leave: 'teal',
  feature_use: 'green',
  area_click: 'orange',
  custom: 'violet',
  perf: 'cyan',
  api_request: 'amber',
  identify: 'grey',
};

// 中文标签取 shared SSOT，颜色属 UI 表现留在页面侧
export const DEVICE_OPTIONS = ANALYTICS_DEVICE_TYPE_OPTIONS;
const META_STATUS_COLORS: Record<AnalyticsEventMeta['status'], TagColor> = {
  active: 'green',
  deprecated: 'orange',
  blocked: 'red',
};
export const META_STATUS_OPTIONS = ANALYTICS_EVENT_META_STATUS_OPTIONS;
export const ROLLUP_DAY_OPTIONS = [30, 90, 180].map((value) => ({ value, label: `${value} 天` }));
export const CLEAN_DAY_OPTIONS = [
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
  { value: 180, label: '180 天' },
  { value: 365, label: '365 天' },
  { value: 0, label: '全部' },
];

export interface EventSearchParams {
  eventType?: string;
  eventName: string;
  username: string;
  pagePath: string;
  deviceType?: string;
  timeRange: [Date, Date] | null;
}

export interface MetaSearchParams {
  keyword: string;
  status?: AnalyticsEventMeta['status'];
  category: string;
}

type EventMetaProperty = NonNullable<AnalyticsEventMeta['propertySchema']>[number];
export type EventMetaPayload = {
  eventName: string;
  displayName: string | null;
  category: string | null;
  description: string | null;
  status: AnalyticsEventMeta['status'];
  propertySchema: AnalyticsEventMeta['propertySchema'];
  /** Tracking Plan 契约负责人（平台用户 id）；ownerName 由服务端解析，不接受客户端传值 */
  ownerId: number | null;
  /** 严格模式：开启后不符合 propertySchema 的事件将被拒收 */
  strictMode: boolean;
};
export type EventMetaFormValues = Omit<EventMetaPayload, 'propertySchema'> & { propertySchemaText?: string };
export type SettingsPayload = AnalyticsSettings;

export const defaultEventSearch: EventSearchParams = {
  eventType: undefined,
  eventName: '',
  username: '',
  pagePath: '',
  deviceType: undefined,
  timeRange: null,
};
export const defaultMetaSearch: MetaSearchParams = { keyword: '', status: undefined, category: '' };

export function parsePropertySchema(text: string | undefined): AnalyticsEventMeta['propertySchema'] {
  if (!text?.trim()) return null;
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('属性 Schema 必须是数组');
  const seenKeys = new Set<string>();
  return parsed.map((item): EventMetaProperty => {
    if (!item || typeof item !== 'object') throw new Error('属性 Schema 每项必须是对象');
    const record = item as Record<string, unknown>;
    if (typeof record.key !== 'string' || typeof record.type !== 'string') {
      throw new Error('属性 Schema 每项必须包含 key 和 type');
    }
    if (seenKeys.has(record.key))
      throw new Error(`属性 key「${record.key}」重复，同一事件的属性 schema 中 key 必须唯一`);
    seenKeys.add(record.key);
    if (!ANALYTICS_EVENT_PROPERTY_TYPES.includes(record.type as (typeof ANALYTICS_EVENT_PROPERTY_TYPES)[number])) {
      throw new Error(`属性类型必须是以下之一：${ANALYTICS_EVENT_PROPERTY_TYPES.join(' / ')}`);
    }
    if (record.enumValues !== undefined && !Array.isArray(record.enumValues)) {
      throw new Error(`属性「${record.key}」的 enumValues 必须是字符串数组`);
    }
    return {
      key: record.key,
      type: record.type as (typeof ANALYTICS_EVENT_PROPERTY_TYPES)[number],
      ...(typeof record.description === 'string' ? { description: record.description } : {}),
      ...(typeof record.required === 'boolean' ? { required: record.required } : {}),
      ...(Array.isArray(record.enumValues) ? { enumValues: record.enumValues.map(String) } : {}),
      ...(typeof record.pii === 'boolean' ? { pii: record.pii } : {}),
    };
  });
}

export function numberValue(value: unknown, fallback: number) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function EventTypeTag({ value }: Readonly<{ value: string }>) {
  const eventType = enumValueOf(userBehaviorEventTypeEnum.options, value);
  const label = eventType ? USER_BEHAVIOR_EVENT_TYPE_LABELS[eventType] : value;
  const color = eventType ? EVENT_TYPE_COLOR[eventType] : 'grey';
  return (
    <Tag color={color} size="small">
      {label}
    </Tag>
  );
}

export function MetaStatusTag({ value }: Readonly<{ value: AnalyticsEventMeta['status'] }>) {
  return (
    <Tag color={META_STATUS_COLORS[value] ?? 'grey'} size="small">
      {ANALYTICS_EVENT_META_STATUS_LABELS[value] ?? value}
    </Tag>
  );
}

export const DATA_TABS = [
  'events',
  'meta',
  'quality',
  'debug',
  'ingest',
  'segments',
  'sites',
  'rollup',
  'settings',
] as const;
