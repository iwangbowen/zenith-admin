import { fileContract } from '@zenith/shared/platform';
import {
  AttachmentInstanceContext,
  AttachmentModeContext,
  FileCaptureContext,
  FilePreviewPresentationContext,
} from './contexts';
/**
 * 接入 Semi Form 的自定义控件：关联审批单 / 远程数据源 / 手写签名 / 人员 / 富文本 / 附件上传，
 * 以及现成组件（地区 / 部门 / 字典 / 颜色 / 评分）的 withField 包装。
 */
import { lazy, Suspense, useContext, useEffect, useMemo, useState } from 'react';
import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import { Form, Rating, Select, Spin, TextArea, Typography, withField } from '@douyinfe/semi-ui';
import type { TextAreaProps } from '@douyinfe/semi-ui/lib/es/input/textarea';
import type { WorkflowFormField, WorkflowRelationOption } from '@zenith/shared/workflow';
import { workflowAttachmentContract } from '@zenith/shared/workflow';
import FileAttachment from '@/components/FileAttachment';
import {
  workflowFileToAttachment,
  uploadedFileToAttachment,
  type WorkflowUploadedFile,
} from '@/components/FileAttachment/utils';
import RegionSelect from '@/components/RegionSelect';
import { DepartmentTreeSelect, type DepartmentSelectProps } from '@/components/DepartmentSelect';
import DictSelect from '@/components/DictSelect';
import ColorPickerInput from '@/components/ColorPickerInput';
import { UserSelectBase, type UserSelectProps } from '@/components/UserSelect';
import type { RichTextEditorProps } from '@/components/RichTextEditor';
import {
  useWorkflowDesignerRelationOptions,
  useWorkflowDesignerRemoteDataSourceOptions,
} from '@/hooks/queries/workflow-designer';
import { useWorkflowSelectableDepartments, useWorkflowSelectableUsers } from '@/hooks/queries/workflow-shared';
import { departmentsToTreeData } from '@/hooks/queries/departments';
import { urlOf } from '@/lib/contract-query';
import type { SignatureFieldProps } from '@/components/signature/SignatureField';
import SignaturePad from '@/components/SignaturePad';
import { dateFormatHasDay, dateFormatHasTime, toDateFnsToken } from '../../form-types';
import { buildDisabledDate } from './field-utils';

// 富文本编辑器懒加载：wangeditor（~780KB raw）只在可编辑富文本字段真正渲染时加载，
// 移动审批、工作流发起/审批等承载本渲染器的入口不再静态背上编辑器
const RichTextEditor = lazy(() => import('@/components/RichTextEditor'));

type FormDateFieldProps = Pick<
  ComponentProps<typeof Form.DatePicker>,
  'rules' | 'disabled' | 'extraText' | 'labelAlign' | 'labelPosition' | 'labelWidth'
> & { field: WorkflowFormField };

export function FormDateField({ field, ...props }: Readonly<FormDateFieldProps>) {
  const withTime = dateFormatHasTime(field.dateFormat);
  const type =
    field.type === 'dateRange'
      ? withTime
        ? 'dateTimeRange'
        : 'dateRange'
      : withTime
        ? 'dateTime'
        : dateFormatHasDay(field.dateFormat)
          ? 'date'
          : 'month';
  const placeholder = field.type === 'dateRange' ? undefined : (field.placeholder ?? `请选择${field.label}`);
  return (
    <Form.DatePicker
      field={field.key}
      label={field.label}
      type={type}
      placeholder={placeholder}
      insetInput={withTime}
      style={{ width: '100%' }}
      format={toDateFnsToken(field.dateFormat)}
      onChangeWithDateFirst={false}
      disabledDate={buildDisabledDate(field)}
      {...props}
    />
  );
}

// ─── 关联审批单 ─────────────────────────────────────────────────────
interface RelationSelectProps {
  value?: number | number[];
  onChange?: (value: number | number[] | undefined) => void;
  relationDefinitionId?: number;
  multiple?: boolean;
  placeholder?: string;
  disabled?: boolean;
  showClear?: boolean;
  style?: CSSProperties;
}

function formatRelationOption(option: WorkflowRelationOption): string {
  const serial = option.serialNo ? `[${option.serialNo}] ` : '';
  const definition = option.definitionName ? `（${option.definitionName}）` : '';
  return `${serial}${option.title}${definition}`;
}

function RelationSelect({
  value,
  onChange,
  relationDefinitionId,
  multiple = false,
  placeholder = '请选择关联审批单',
  disabled = false,
  showClear = true,
  style,
}: Readonly<RelationSelectProps>) {
  const [keyword, setKeyword] = useState('');
  const [active, setActive] = useState(false);
  const optionsQuery = useWorkflowDesignerRelationOptions(
    { definitionId: relationDefinitionId, keyword: keyword.trim() || undefined, limit: 20 },
    active,
  );
  const options = optionsQuery.data ?? [];
  const loading = optionsQuery.isFetching;

  useEffect(() => {
    setKeyword('');
    setActive(false);
  }, [relationDefinitionId]);

  const selectedIds = (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).filter(
    (v): v is number => typeof v === 'number',
  );
  const optionList = [
    ...options.map((o) => ({ value: o.instanceId, label: formatRelationOption(o) })),
    ...selectedIds
      .filter((id) => !options.some((o) => o.instanceId === id))
      .map((id) => ({ value: id, label: `审批单 #${id}` })),
  ];

  const selectValue = multiple ? selectedIds : (selectedIds[0] ?? undefined);
  const handleChange = (nextValue: unknown) => {
    if (multiple) {
      const values = Array.isArray(nextValue) ? nextValue.map(Number).filter((id) => Number.isFinite(id)) : [];
      onChange?.(values.length > 0 ? values : undefined);
      return;
    }
    if (nextValue === undefined || nextValue === null || nextValue === '') {
      onChange?.(undefined);
      return;
    }
    const id = Number(nextValue);
    onChange?.(Number.isFinite(id) ? id : undefined);
  };

  return (
    <Select
      value={selectValue}
      onChange={handleChange}
      multiple={multiple}
      filter
      remote
      onSearch={(nextKeyword) => {
        setKeyword(nextKeyword);
        setActive(true);
      }}
      onFocus={() => {
        setActive(true);
      }}
      placeholder={loading ? '加载中...' : placeholder}
      disabled={disabled}
      showClear={showClear}
      maxTagCount={3}
      showRestTagsPopover
      style={{ width: '100%', ...style }}
      optionList={optionList}
    />
  );
}

// ─── 远程数据源下拉 ──────────────────────────────────────────────────
interface DataSourceSelectProps {
  value?: string;
  onChange?: (value: string | undefined) => void;
  dataSourceId?: number;
  placeholder?: string;
  disabled?: boolean;
  showClear?: boolean;
  style?: CSSProperties;
}

function DataSourceSelect({
  value,
  onChange,
  dataSourceId,
  placeholder,
  disabled,
  showClear = true,
  style,
}: Readonly<DataSourceSelectProps>) {
  const [keyword, setKeyword] = useState('');
  const [active, setActive] = useState(false);
  const optionsQuery = useWorkflowDesignerRemoteDataSourceOptions(
    { dataSourceId, keyword: keyword.trim() || undefined },
    active && !!dataSourceId,
  );
  const options = optionsQuery.data ?? [];
  const loading = optionsQuery.isFetching;

  useEffect(() => {
    setKeyword('');
    setActive(false);
  }, [dataSourceId]);

  const current = value === undefined || value === null ? '' : String(value);
  const optionList = [
    ...options.map((o) => ({ value: o.value, label: o.label })),
    ...(current !== '' && !options.some((o) => o.value === current) ? [{ value: current, label: current }] : []),
  ];

  return (
    <Select
      value={current || undefined}
      onChange={(v) => onChange?.((v as string) ?? undefined)}
      filter
      remote
      onSearch={(nextKeyword) => {
        setKeyword(nextKeyword);
        setActive(true);
      }}
      onFocus={() => {
        setActive(true);
      }}
      placeholder={loading ? '加载中...' : placeholder}
      disabled={disabled}
      showClear={showClear}
      style={{ width: '100%', ...style }}
      optionList={optionList}
    />
  );
}

// 签名数据源留在独立懒加载边界内，普通表单不提前请求个人签名。
const SignatureField = lazy(() => import('@/components/signature/SignatureField'));
function SignatureFieldControl(props: Readonly<SignatureFieldProps>) {
  return (
    <Suspense fallback={<Spin size="small" />}>
      <SignatureField {...props} />
    </Suspense>
  );
}

// Suspense 收在字段内部：编辑器 chunk 加载期间只有该字段显示占位，不打断整表单渲染
function RichTextEditorField(props: Readonly<RichTextEditorProps>) {
  return (
    <Suspense
      fallback={
        <div
          style={{
            height: 320,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: '1px solid var(--semi-color-border)',
            borderRadius: 'var(--semi-border-radius-small)',
          }}
        >
          <Spin />
        </div>
      }
    >
      <RichTextEditor {...props} />
    </Suspense>
  );
}

/**
 * 工作流表单「人员选择」控件的选人数据源。
 * 不用系统管理接口 /api/users/all（要求 system:user:list，普通发起人 403 拿不到任何选项），
 * 统一走面向普通发起人/审批人开放的 /api/workflows/selectable-users（与转办/委派/抄送等选人一致）。
 */
function WorkflowUserSelect(props: Readonly<UserSelectProps>) {
  const { data: users, isPending: loading } = useWorkflowSelectableUsers();
  return <UserSelectBase {...props} users={users} loading={loading} />;
}

/**
 * 工作流表单「部门选择」控件的选部门数据源。
 * 不用管理端 /api/departments（要求 system:department:list，普通发起人 403 拿不到选项），
 * 统一走 /api/workflows/selectable-departments，与协作选人保持同一权限边界。
 */
function WorkflowDeptSelect(props: Readonly<DepartmentSelectProps>) {
  const { data: departments, isPending: loading } = useWorkflowSelectableDepartments();
  const treeData = useMemo(
    () => departmentsToTreeData((departments ?? []).filter((d) => props.disabled || d.status === 'enabled')),
    [departments, props.disabled],
  );
  return <DepartmentTreeSelect {...props} treeData={treeData} loading={loading} />;
}

// ─── 附件 / 图片上传（接入 Form，存 {name,url,size} 数组） ──────────────
type UploadedFileValue = WorkflowUploadedFile;

interface FileUploadInputProps {
  value?: UploadedFileValue[];
  onChange?: (value: UploadedFileValue[]) => void;
  disabled?: boolean;
  isImage?: boolean;
  limit?: number;
  accept?: string;
  maxSizeMb?: number;
}

function FileUploadInput({
  value,
  onChange,
  disabled,
  isImage,
  limit,
  accept,
  maxSizeMb,
}: Readonly<FileUploadInputProps>) {
  const instanceId = useContext(AttachmentInstanceContext);
  const attachmentMode = useContext(AttachmentModeContext);
  const previewPresentation = useContext(FilePreviewPresentationContext);
  const capture = useContext(FileCaptureContext);
  const files = Array.isArray(value) ? value : [];
  const attachments = files.map((f, i) =>
    attachmentMode === 'workflow' ? workflowFileToAttachment(f, i) : uploadedFileToAttachment(f, i),
  );

  if (disabled) {
    if (files.length === 0) return <Typography.Text type="tertiary">（无附件）</Typography.Text>;
    return (
      <FileAttachment mode="view" value={attachments} showTitle={false} previewPresentation={previewPresentation} />
    );
  }

  return (
    <FileAttachment
      mode="edit"
      value={attachments}
      showTitle={false}
      multiple={limit !== 1}
      limit={limit ?? 0}
      accept={accept || (isImage ? 'image/*' : undefined)}
      maxSizeMB={maxSizeMb && maxSizeMb > 0 ? maxSizeMb : undefined}
      uploadTip={isImage ? '上传图片' : '上传文件'}
      uploadPath={urlOf(attachmentMode === 'workflow' ? workflowAttachmentContract.upload : fileContract.uploadOne)}
      uploadData={attachmentMode === 'workflow' && instanceId ? { instanceId } : undefined}
      previewPresentation={previewPresentation}
      capture={capture}
      onChange={(items) =>
        onChange?.(
          items.map((a) => ({
            fileId: a.fileId,
            name: a.file.originalName,
            url: a.file.url,
            size: a.file.size,
          })),
        )
      }
    />
  );
}

// Semi Form 通过 insetLabel 传递内嵌标签，TextArea 本身不会渲染它。
function InsetTextArea({
  insetLabel,
  insetLabelId,
  ...props
}: Readonly<
  TextAreaProps & {
    insetLabel?: ReactNode;
    insetLabelId?: string;
  }
>) {
  if (!insetLabel) return <TextArea {...props} />;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        borderRadius: 'var(--semi-border-radius-small)',
        background: 'var(--semi-color-fill-0)',
      }}
    >
      <span
        id={insetLabelId}
        style={{ padding: '7px 8px', maxWidth: '40%', overflowWrap: 'anywhere', color: 'var(--semi-color-text-2)' }}
      >
        {insetLabel}
      </span>
      <TextArea {...props} style={{ ...props.style, flex: 1, minWidth: 0 }} />
    </div>
  );
}

export const FormTextArea = withField(InsetTextArea, { maintainCursor: true });
export const FormRegion = withField(RegionSelect);
export const FormRichText = withField(RichTextEditorField);
export const FormSignature = withField(SignatureFieldControl);
export const FormImageSignature = withField(SignaturePad);
export const FormUserSelect = withField(WorkflowUserSelect);
export const FormDeptSelect = withField(WorkflowDeptSelect);
export const FormDictSelect = withField(DictSelect);
export const FormRelationSelect = withField(RelationSelect);
export const FormDataSourceSelect = withField(DataSourceSelect);
export const FormColorPicker = withField(ColorPickerInput);
export const FormRating = withField(Rating);
export const FormFileUpload = withField(FileUploadInput);
