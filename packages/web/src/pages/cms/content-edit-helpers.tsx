/* oxlint-disable react/only-export-components -- 懒加载控件/常量与字段控件同文件（无缓存副作用） */
import { lazy } from 'react';
import { Spin, withField } from '@douyinfe/semi-ui';
import {
  CMS_CONTENT_TYPES,
  createCmsFieldDefaultValue,
  type CmsModelField,
  type CmsResource,
} from '@zenith/shared/cms';
import { optionalEnumField, optionalNumberField, optionalStringField } from '@/lib/page-search';
import CmsTaxonomyInput from './CmsTaxonomyInput';
import CmsContentReferenceInput from './CmsContentReferenceInput';
import { CmsAssetField } from './components/CmsAssetField';
import { CmsModelFieldControl } from './model-field-renderer';
import CmsModelMediaField from './CmsModelMediaField';

export const contentEditSearch = {
  id: optionalNumberField({ integer: true, positive: true }),
  siteId: optionalNumberField({ integer: true, positive: true }),
  channelId: optionalNumberField({ integer: true, positive: true }),
  field: optionalStringField(),
  block: optionalStringField(),
  contentType: optionalEnumField(CMS_CONTENT_TYPES),
};

/** 内容编辑页的懒加载控件、编辑器常量与模型字段控件（原 ContentEditPage.tsx 内嵌）。 */
// 富文本引擎（wangeditor）压缩后约 266 KB。静态导入会阻塞整个编辑页 chunk 的加载，
// 且「链接」类型内容不渲染正文编辑器；改为懒加载后表单先出，编辑器再补。
export const FormTaxonomyInput = withField(CmsTaxonomyInput);
export const RichTextEditor = lazy(() => import('@/components/RichTextEditor'));
export const FormContentReference = withField(CmsContentReferenceInput);
export const FormCmsAsset = withField(CmsAssetField);
export const BusinessWorkflowPanel = lazy(() => import('@/components/workflow/BusinessWorkflowPanel'));
export const editorLoadingFallback = (height: number) => (
  <div
    style={{
      height,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      border: '1px solid var(--semi-color-border)',
      borderRadius: 'var(--semi-border-radius-small)',
    }}
  >
    <Spin />
  </div>
);

/** 大屏正文编辑器的高度下限（文章）与底部留白（px） */
export const BODY_EDITOR_MIN_HEIGHT = 320;
export const BODY_EDITOR_BOTTOM_GAP = 12;

export const AUTO_SAVE_INTERVAL_MS = 5_000;
export const EDIT_LOCK_HEARTBEAT_MS = 30_000;

/** 解析模型字段 defaultValue 为表单控件初值（与服务端 applyCmsModelFieldDefaults 同一口径） */
export const parseFieldDefault = createCmsFieldDefaultValue;

/** 按模型字段元数据渲染动态表单控件（值写入 extend.{name}）；applyDefault 仅新建内容时生效 */
export function ModelFieldControl({
  field,
  applyDefault,
  canUpload,
  siteId,
  onResourceChange,
}: Readonly<{
  field: CmsModelField;
  applyDefault?: boolean;
  canUpload: boolean;
  siteId?: number;
  onResourceChange?: (resource: CmsResource | null) => void;
}>) {
  const f = `extend.${field.name}`;
  // 必填不挂表单 rules：草稿保存必须放行缺失的模型必填（写一半先存是常态），
  // 提审/发布时由服务端按模型定义强校验并给出逐字段错误提示
  const initValue = applyDefault ? parseFieldDefault(field) : undefined;
  const common = {
    field: f,
    label: field.required ? `${field.label}（发布必填）` : field.label,
    placeholder: field.placeholder ?? undefined,
    ...(initValue !== undefined ? { initValue } : {}),
  };
  return (
    <CmsModelFieldControl
      field={field}
      common={common}
      siteId={siteId}
      richtext={{ rows: 5, placeholder: field.placeholder ?? '支持 HTML' }}
      media={
        <CmsModelMediaField field={field} canUpload={canUpload} siteId={siteId} onResourceChange={onResourceChange} />
      }
    />
  );
}

/** 展平 Semi 校验错误对象（含 extend.xxx 嵌套），提取字段路径与提示文案 */
export function flattenFormErrors(errors: unknown, prefix = ''): { field: string; message: string }[] {
  if (!errors || typeof errors !== 'object') return [];
  return Object.entries(errors as Record<string, unknown>).flatMap(([key, value]) => {
    const field = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') return value ? [{ field, message: value }] : [];
    if (value && typeof value === 'object') return flattenFormErrors(value, field);
    return [];
  });
}
