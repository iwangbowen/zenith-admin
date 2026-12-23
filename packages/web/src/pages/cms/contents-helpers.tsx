/* oxlint-disable react/only-export-components -- 筛选状态/常量与标记筛选按钮同文件（无缓存副作用） */
import { useState } from 'react';
import { Button, Checkbox, Popover, Tag, Typography } from '@douyinfe/semi-ui';
import type { TreeNodeData } from '@douyinfe/semi-ui/lib/es/tree/interface';
import { Filter } from 'lucide-react';
import { mapTree } from '@zenith/shared/core';
import {
  CMS_CONTENT_TYPE_LABELS,
  type CmsChannel,
  type CmsContentListItem,
  type CmsContentStatus,
  type CmsContentType,
  type CmsEditorialStatus,
} from '@zenith/shared/cms';
import type { OverflowTagItem } from '@/components/OverflowTagList';

/** CMS 内容列表的筛选状态、标题标记与模型字段列宽（原 ContentsPage.tsx 内嵌）。 */
export const STATUS_COLORS: Record<CmsContentStatus, 'grey' | 'orange' | 'green' | 'red' | 'violet'> = {
  draft: 'grey',
  pending: 'orange',
  published: 'green',
  offline: 'violet',
  rejected: 'red',
};

export type TabKey = 'all' | 'pending' | 'published' | 'archived' | 'recycle' | 'calendar';
export interface ContentFilters {
  keyword: string;
  modelId?: number;
  ownerId?: number;
  locale: string;
  editorialStatus?: CmsEditorialStatus;
  hasUnpublishedChanges?: boolean;
  overdue?: boolean;
  scheduled?: boolean;
  hasUnresolvedNotes?: boolean;
  tags?: string;
  flags: ContentFlagFilter[];
  timeRange: [Date, Date] | null;
}
export const DEFAULT_FILTERS: ContentFilters = { keyword: '', locale: '', flags: [], timeRange: null };
export interface SavedContentView {
  name: string;
  filters: ContentFilters;
  channelId?: number;
  contentType?: CmsContentType;
  tab?: TabKey;
}

/** 栏目筛选树：仅 key / label，不带 value */
export function channelsToTree(nodes: CmsChannel[]): TreeNodeData[] {
  return mapTree<CmsChannel, TreeNodeData>(nodes, (n) => ({ key: String(n.id), label: n.name }));
}

/** 标题列的标记标签：顶 / 类型 / 荐 / 热 / 投稿 / 映射 / 锁定 / 原创 / 附件数（一篇文章可同时命中多枚） */
export function titleFlagItems(record: CmsContentListItem): OverflowTagItem[] {
  const items: OverflowTagItem[] = [];
  if (record.isTop)
    items.push({ key: 'top', label: record.topWeight > 0 ? `顶${record.topWeight}` : '顶', color: 'blue' });
  if (record.contentType !== 'article')
    items.push({ key: 'type', label: CMS_CONTENT_TYPE_LABELS[record.contentType], color: 'light-blue' });
  if (record.isRecommend) items.push({ key: 'recommend', label: '荐', color: 'cyan' });
  if (record.isHot) items.push({ key: 'hot', label: '热', color: 'red' });
  if (record.memberId) items.push({ key: 'contribute', label: '投稿', color: 'purple' });
  if (record.mappingSourceId) items.push({ key: 'mapping', label: '映射', color: 'teal' });
  if (record.lockedAt) items.push({ key: 'locked', label: '锁定', color: 'red' });
  if (record.isOriginal) items.push({ key: 'original', label: '原创', color: 'green' });
  if (record.attachments?.length)
    items.push({ key: 'attachments', label: `附${record.attachments.length}`, color: 'grey' });
  return items;
}

/** 标题列快速筛选的标记选项：配色与行内标记标签一致，多选按 AND 走服务端查询 */
export type ContentFlagFilter = 'isTop' | 'isRecommend' | 'isHot' | 'isOriginal';
export const FLAG_FILTER_OPTIONS = [
  { value: 'isTop', label: '置顶', color: 'blue' },
  { value: 'isRecommend', label: '推荐', color: 'cyan' },
  { value: 'isHot', label: '热门', color: 'red' },
  { value: 'isOriginal', label: '原创', color: 'green' },
] as const satisfies readonly { value: ContentFlagFilter; label: string; color: 'blue' | 'cyan' | 'red' | 'green' }[];

/** 标题列头标记筛选按钮：Popover 内勾选即时走服务端查询；激活态主题色高亮 */
export function TitleFlagFilterButton({
  value,
  onChange,
}: Readonly<{ value: readonly ContentFlagFilter[]; onChange: (flags: ContentFlagFilter[]) => void }>) {
  const [visible, setVisible] = useState(false);
  const active = value.length > 0;
  const activeLabels = FLAG_FILTER_OPTIONS.filter((o) => (value as readonly string[]).includes(o.value))
    .map((o) => o.label)
    .join('、');
  return (
    <Popover
      content={
        <div style={{ padding: 8, width: 160 }}>
          <Checkbox.Group
            direction="vertical"
            value={[...value]}
            onChange={(checked) =>
              onChange(checked.filter((v): v is ContentFlagFilter => FLAG_FILTER_OPTIONS.some((o) => o.value === v)))
            }
            options={FLAG_FILTER_OPTIONS.map((o) => ({
              label: (
                <Tag size="small" color={o.color}>
                  {o.label}
                </Tag>
              ),
              value: o.value,
            }))}
          />
          <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Button
              size="small"
              theme="borderless"
              onClick={() => {
                onChange([]);
                setVisible(false);
              }}
            >
              重置
            </Button>
            <Typography.Text size="small" type="tertiary">
              {active ? `已选 ${value.length} 项` : '勾选即筛选'}
            </Typography.Text>
          </div>
        </div>
      }
      trigger="click"
      visible={visible}
      onVisibleChange={setVisible}
      onClickOutSide={() => setVisible(false)}
      position="bottomLeft"
      getPopupContainer={() => document.body}
    >
      <button
        type="button"
        aria-label="按标记筛选标题"
        title={active ? `已筛：${activeLabels}` : '按标记筛选：置顶 / 推荐 / 热门 / 原创'}
        onClick={(e) => {
          e.stopPropagation();
          setVisible((v) => !v);
        }}
        onMouseDown={(e) => e.stopPropagation()}
        style={
          active
            ? {
                display: 'inline-flex',
                padding: 2,
                border: 0,
                borderRadius: 'var(--semi-border-radius-small)',
                cursor: 'pointer',
                color: 'var(--semi-color-primary)',
                background: 'var(--semi-color-primary-light-default)',
              }
            : {
                display: 'inline-flex',
                padding: 2,
                border: 0,
                borderRadius: 'var(--semi-border-radius-small)',
                cursor: 'pointer',
                color: 'var(--semi-color-text-2)',
                background: 'transparent',
              }
        }
      >
        <Filter size={12} fill={active ? 'currentColor' : 'none'} />
      </button>
    </Popover>
  );
}

/**
 * 模型自定义字段列宽：列头是「模型名 · 字段名」，而模型名由用户自建、长度不可预期（实测可达 320px）。
 * 按字符宽估算列头文案宽度（汉字 14px、大写字母 9px、其余 ASCII 7.8px，度量常量见 ui-patterns → 操作列），
 * 加 40 = 32 单元格 padding + 8 留白后向上取整到 10，并夹在 [200, 360]：
 * 短模型名列不留白，超长模型名也不会把表格撑爆（超出部分仍由列级 ellipsis 单行省略 + 悬停看全名）。
 */
export const MODEL_FIELD_COLUMN_MIN_WIDTH = 200;
export const MODEL_FIELD_COLUMN_MAX_WIDTH = 360;
export function modelFieldColumnWidth(modelName: string, fieldLabel: string): number {
  let textWidth = 0;
  for (const char of `${modelName} · ${fieldLabel}`)
    textWidth += char.charCodeAt(0) > 0xff ? 14 : /[A-Z]/.test(char) ? 9 : 7.8;
  const width = Math.ceil((textWidth + 40) / 10) * 10;
  return Math.min(MODEL_FIELD_COLUMN_MAX_WIDTH, Math.max(MODEL_FIELD_COLUMN_MIN_WIDTH, width));
}
