/**
 * 工作流表单编辑器（可复用）
 * 同时用于：表单库独立设计页 与 流程设计器第二步「内联新建/编辑表单」。
 * 顶部为紧凑工具栏（含撤销/重做），主体内嵌 FormDesigner，支持 PC/移动双预览。
 */
import PageLoading from '@/components/PageLoading';
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Button,
  Spin,
  Toast,
  Typography,
  Input,
  Select,
  TextArea,
  RadioGroup,
  Radio,
  InputNumber,
  SideSheet,
  Divider,
  Tooltip,
  Dropdown,
  Banner,
  Switch,
  Tag,
  Form,
  JsonViewer,
} from '@douyinfe/semi-ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  X,
  Eye,
  Save,
  Settings,
  Monitor,
  Smartphone,
  Undo2,
  Redo2,
  Braces,
  Copy,
  Stethoscope,
  LayoutTemplate,
  SlidersHorizontal,
  AlertTriangle,
  CircleAlert,
  Share2,
  History as HistoryIcon,
  GitCompareArrows,
  MoreHorizontal,
} from 'lucide-react';
import {
  DEFAULT_WORKFLOW_FORM_LABEL_POSITION,
  type WorkflowForm,
  type WorkflowFormField,
  type WorkflowFormFieldType,
  type WorkflowFormSettings,
  type WorkflowFormStatus,
} from '@zenith/shared/workflow';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import { useWorkflowCategories } from '@/hooks/useWorkflowCategories';
import { ApiError } from '@/lib/query';
import { LABEL_POSITION_OPTIONS, LABEL_ALIGN_OPTIONS, COLUMN_SPAN_OPTIONS } from '../designer/form-types';
import { validateFormSchema, countErrors, normalizeImportedFields, type FormIssue } from '../designer/form-validate';
import { flattenAllFields } from '../designer/form-tree';
import { diffFormFields } from '../designer/form-diff';
import {
  loadFormDraft,
  clearFormDraft,
  useFormDraftAutosave,
  type FormDraftPayload,
} from '../designer/use-draft-autosave';
import DateTimeText from '@/components/DateTimeText';
import AppModal from '@/components/AppModal';
import FormDesigner, { type FormHistoryControls } from '../designer/components/FormDesigner';
import FormTemplateGallery from '../designer/components/FormTemplateGallery';
import WorkflowFormRenderer from '../designer/components/WorkflowFormRenderer';
import { useSaveWorkflowForm, useWorkflowFormDetail, workflowFormKeys } from '@/hooks/queries/workflow-forms';
import { confirmDanger } from '@/utils/confirm';
import { copyTextWithToast } from '@/utils/clipboard';
import ModalFooter from '@/components/ModalFooter';

const FieldDependencyGraph = lazy(() => import('../designer/components/FieldDependencyGraph'));

type PreviewState = 'fill' | 'readonly' | 'approval';

let tplKeyCounter = 0;
function genFieldKey(type: WorkflowFormFieldType): string {
  tplKeyCounter += 1;
  const random = crypto.randomUUID();
  return `${type}_${Date.now()}_${tplKeyCounter}_${random.replace(/-/g, '').slice(0, 8)}`;
}

// 常用字段模板（一键插入到表单末尾）
const FIELD_TEMPLATES: Array<{ key: string; label: string; build: () => WorkflowFormField[] }> = [
  {
    key: 'applicant',
    label: '申请人信息',
    build: () => [
      { key: genFieldKey('text'), label: '申请人', type: 'text', required: true },
      { key: genFieldKey('phone'), label: '联系电话', type: 'phone', required: true, placeholder: '请输入手机号' },
      { key: genFieldKey('deptSelect'), label: '所属部门', type: 'deptSelect' },
    ],
  },
  {
    key: 'leave',
    label: '请假信息',
    build: () => {
      const dateKey = genFieldKey('dateRange');
      return [
        { key: dateKey, label: '请假日期', type: 'dateRange', required: true, dateFormat: 'yyyy-MM-dd' },
        {
          key: genFieldKey('number'),
          label: '请假天数',
          type: 'number',
          unit: '天',
          precision: 1,
          daysFromKey: dateKey,
          readOnly: true,
        },
        { key: genFieldKey('textarea'), label: '请假事由', type: 'textarea', required: true },
      ];
    },
  },
  {
    key: 'reimburse',
    label: '报销信息',
    build: () => [
      { key: genFieldKey('amount'), label: '报销金额', type: 'amount', currency: 'CNY', precision: 2, required: true },
      { key: genFieldKey('attachment'), label: '发票/凭证', type: 'attachment', maxCount: 9, required: true },
      { key: genFieldKey('textarea'), label: '费用说明', type: 'textarea' },
    ],
  },
];

const LAYOUT_TYPES = new Set<WorkflowFormFieldType>([
  'row',
  'group',
  'divider',
  'description',
  'detail',
  'serialNumber',
  'tabs',
  'steps',
]);

// 批量应用属性到所有可编辑字段（递归进入分栏/分组/明细/面板）
function applyBatchToFields(fields: WorkflowFormField[], patch: Partial<WorkflowFormField>): WorkflowFormField[] {
  return fields.map((f) => {
    let nf = LAYOUT_TYPES.has(f.type) ? { ...f } : { ...f, ...patch };
    if (f.columns)
      nf = { ...nf, columns: f.columns.map((c) => ({ ...c, fields: applyBatchToFields(c.fields, patch) })) };
    if (f.panes) nf = { ...nf, panes: f.panes.map((p) => ({ ...p, fields: applyBatchToFields(p.fields, patch) })) };
    if (f.children) nf = { ...nf, children: applyBatchToFields(f.children, patch) };
    return nf;
  });
}

export interface WorkflowFormInlineEditorProps {
  /** 表单 id；null 表示新建 */
  formId: number | null;
  onSaved: (form: WorkflowForm) => void;
  onBack?: () => void;
  /** 返回按钮文案，默认「返回」 */
  backLabel?: string;
  /** 内嵌模式（流程设计器内联），影响图标与样式 */
  embedded?: boolean;
}

const DEFAULT_SETTINGS: WorkflowFormSettings = { submitButtonText: '提交' };

export default function WorkflowFormInlineEditor({
  formId,
  onSaved,
  onBack,
  backLabel = '返回',
  embedded = false,
}: Readonly<WorkflowFormInlineEditorProps>) {
  const { categories } = useWorkflowCategories();
  const queryClient = useQueryClient();

  const [currentId, setCurrentId] = useState<number | null>(null);
  const detailQuery = useWorkflowFormDetail(formId, formId != null && formId !== currentId);
  const saveMutation = useSaveWorkflowForm();

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [status, setStatus] = useState<WorkflowFormStatus>('enabled');
  const [fields, setFields] = useState<WorkflowFormField[]>([]);
  const [settings, setSettings] = useState<WorkflowFormSettings>(DEFAULT_SETTINGS);
  const labelPosition = settings.labelPosition ?? DEFAULT_WORKFLOW_FORM_LABEL_POSITION;
  // 乐观锁：服务端当前版本号，保存时回传做并发冲突检测
  const [revision, setRevision] = useState<number | null>(null);
  // key 重命名跟踪：服务端已知的原始 key → 当前 key（保存时按 baseline 过滤后级联流程侧引用）
  const baselineFieldsRef = useRef<WorkflowFormField[]>([]);
  const renameMapRef = useRef<Map<string, string>>(new Map());
  // 本地自动暂存（F02）：加载完成后启用；检测到更新的草稿时提示恢复
  const draftReady = formId == null || currentId != null;
  const { clearDraftNow } = useFormDraftAutosave({
    formId: currentId ?? formId ?? null,
    name,
    fields,
    settings,
    revision,
    enabled: draftReady,
  });
  const [pendingDraft, setPendingDraft] = useState<FormDraftPayload | null>(null);

  const [settingsVisible, setSettingsVisible] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);
  // useEditModal 例外：工作流表单设计器的预览表单（演示填写 / 校验，不提交保存）
  const previewApiRef = useRef<FormApi | null>(null);
  const [previewMode, setPreviewMode] = useState<'pc' | 'mobile'>('pc');
  const [previewState, setPreviewState] = useState<PreviewState>('fill');
  const [jsonVisible, setJsonVisible] = useState(false);
  const [jsonEditor, setJsonEditor] = useState({ initialValue: '', revision: 0 });
  const jsonViewerRef = useRef<JsonViewer>(null);
  const [healthVisible, setHealthVisible] = useState(false);
  const [graphVisible, setGraphVisible] = useState(false);
  const [galleryVisible, setGalleryVisible] = useState(false);
  const [diffVisible, setDiffVisible] = useState(false);
  const [batchVisible, setBatchVisible] = useState(false);
  const [batchPatch, setBatchPatch] = useState<Partial<WorkflowFormField>>({});
  const batchLabelId = useId();
  const [history, setHistory] = useState<FormHistoryControls | null>(null);

  const handleHistoryChange = useCallback((c: FormHistoryControls) => setHistory(c), []);

  // 体检：保存前/设计中聚合校验
  const healthIssues = useMemo(() => validateFormSchema(fields), [fields]);
  const healthErrorCount = countErrors(healthIssues);

  // 保存前变更摘要（F14）：与服务端基线对比（新建表单基线为空 → 全部为新增）
  const fieldDiff = useMemo(
    () => diffFormFields(baselineFieldsRef.current, fields, Object.fromEntries(renameMapRef.current)),
    [fields],
  );

  // 写入字段：优先走设计器历史栈（可撤销），未就绪时回退本地状态
  const commitFields = useCallback(
    (next: WorkflowFormField[]) => {
      if (history) history.commitFields(next);
      else setFields(next);
    },
    [history],
  );

  // ─── 加载（仅当外部指定的 formId 与当前已加载不一致时） ───────────────
  useEffect(() => {
    if (formId == null) return;
    const form = detailQuery.data;
    if (!form || form.id === currentId) return;
    setCurrentId(form.id);
    setName(form.name);
    setCode(form.code ?? '');
    setDescription(form.description ?? '');
    setCategoryId(form.categoryId ?? null);
    setStatus(form.status);
    setFields(form.schema?.fields ?? []);
    setSettings(form.schema?.settings ?? DEFAULT_SETTINGS);
    setRevision(form.revision ?? null);
    baselineFieldsRef.current = form.schema?.fields ?? [];
    renameMapRef.current.clear();
    // 草稿检测：本地暂存晚于服务端最后更新时提示恢复
    const draft = loadFormDraft(form.id);
    if (draft && new Date(draft.savedAt).getTime() > new Date(form.updatedAt).getTime()) {
      setPendingDraft(draft);
    }
  }, [currentId, detailQuery.data, formId]);

  // 新建表单：挂载时检测「新表单」草稿
  useEffect(() => {
    if (formId != null) return;
    const draft = loadFormDraft(null);
    if (draft) setPendingDraft(draft);
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);

  // 恢复草稿（进撤销栈，可回退）
  const restoreDraft = () => {
    if (!pendingDraft) return;
    setName(pendingDraft.name || name);
    if (history) {
      history.commitSettings(pendingDraft.settings ?? DEFAULT_SETTINGS);
      history.commitFields(pendingDraft.fields);
    } else {
      setSettings(pendingDraft.settings ?? DEFAULT_SETTINGS);
      setFields(pendingDraft.fields);
    }
    const stale = pendingDraft.revision != null && revision != null && pendingDraft.revision < revision;
    setPendingDraft(null);
    Toast.success(stale ? '已恢复草稿；注意服务端已有更新版本，保存时请留意冲突提示' : '已恢复本地草稿，可撤销');
  };

  const discardDraft = () => {
    clearDraftNow();
    setPendingDraft(null);
  };

  // key 重命名上报：链式合并（a→b 后 b→c 记为 a→c），撤销产生的回改由保存时 baseline 过滤兜底
  const trackRenameKey = useCallback((oldKey: string, newKey: string) => {
    for (const [orig, cur] of renameMapRef.current) {
      if (cur === oldKey) {
        renameMapRef.current.set(orig, newKey);
        return;
      }
    }
    renameMapRef.current.set(oldKey, newKey);
  }, []);

  /** 生成保存时的 renamedKeys：只保留「baseline 存在旧 key、当前已不存在旧 key、且新 key 存在」的有效重命名 */
  const buildRenamedKeys = (): Record<string, string> | undefined => {
    if (currentId == null || renameMapRef.current.size === 0) return undefined;
    const baselineKeys = new Set(flattenAllFields(baselineFieldsRef.current).map((f) => f.key));
    const currentKeys = new Set(flattenAllFields(fields).map((f) => f.key));
    const out: Record<string, string> = {};
    for (const [orig, cur] of renameMapRef.current) {
      if (orig !== cur && baselineKeys.has(orig) && !currentKeys.has(orig) && currentKeys.has(cur)) {
        out[orig] = cur;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  // 乐观锁冲突：提示加载最新内容（放弃本地修改）或留在当前编辑
  const handleRevisionConflict = () => {
    confirmDanger({
      title: '表单已被其他人更新',
      content:
        '当前表单在你编辑期间已被其他人保存。加载最新内容将丢弃你未保存的修改；也可以留在当前页面复制内容后再处理。',
      okText: '加载最新内容',
      cancelText: '留在当前页面',
      onOk: () => {
        setCurrentId(null);
        void queryClient.invalidateQueries({ queryKey: workflowFormKeys.detail(formId) });
      },
    });
  };

  // ─── 保存 ────────────────────────────────────────────────────────
  const handleSave = async () => {
    if (!name.trim()) {
      Toast.warning('请填写表单名称');
      setSettingsVisible(true);
      return;
    }
    if (healthErrorCount > 0) {
      Toast.error(`表单存在 ${healthErrorCount} 项配置错误，请先在体检面板中修复`);
      setHealthVisible(true);
      return;
    }
    const renamedKeys = buildRenamedKeys();
    const payload = {
      name: name.trim(),
      code: code.trim() || null,
      description: description.trim() || null,
      categoryId,
      status,
      schema: { fields, settings },
      ...(currentId != null && revision != null ? { expectedRevision: revision } : {}),
      ...(renamedKeys ? { renamedKeys } : {}),
    };
    try {
      const saved = await saveMutation.mutateAsync({ id: currentId ?? undefined, values: payload });
      Toast.success('保存成功');
      clearDraftNow();
      if (currentId == null) clearFormDraft(null); // 新建首存后清掉「新表单」草稿
      setCurrentId(saved.id);
      setRevision(saved.revision ?? null);
      baselineFieldsRef.current = saved.schema?.fields ?? fields;
      renameMapRef.current.clear();
      onSaved(saved);
    } catch (err) {
      if (err instanceof ApiError && err.code === 409) {
        handleRevisionConflict();
        return;
      }
      Toast.error(err instanceof Error ? err.message : '保存失败');
    }
  };

  // 表单级设置变更（纳入设计器撤销/重做历史）
  const updateSettings = (patch: Partial<WorkflowFormSettings>) => {
    const next = { ...settings, ...patch };
    if (history) history.commitSettings(next);
    else setSettings(next);
  };

  // 只在打开、重置或复制时序列化，避免在表单每次编辑时重算。
  const schemaJson = () => JSON.stringify({ fields, settings }, null, 2);

  const resetJson = () => {
    const initialValue = schemaJson();
    // JsonViewer 自己维护编辑缓冲区；即使初始值相同，重置也要重建实例。
    setJsonEditor((previous) => ({ initialValue, revision: previous.revision + 1 }));
  };

  const openJson = () => {
    resetJson();
    setJsonVisible(true);
  };
  const readJson = () => jsonViewerRef.current?.getValue() ?? jsonEditor.initialValue;
  const copyJson = () =>
    copyTextWithToast(readJson() || schemaJson(), { success: '已复制 JSON', error: '复制失败，请手动选择复制' });

  // 从 JSON 导入字段（结构校验 + 归一化后整体替换，纳入历史可撤销）
  const importJson = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readJson());
    } catch {
      Toast.error('JSON 解析失败，请检查格式');
      return;
    }
    const obj = parsed as { fields?: unknown; settings?: unknown };
    const list = Array.isArray(obj) ? obj : obj?.fields;
    if (!Array.isArray(list)) {
      Toast.error('JSON 缺少 fields 数组');
      return;
    }
    const { fields: normalized, warnings, errors } = normalizeImportedFields(list);
    if (normalized.length === 0) {
      Toast.error(errors[0] ?? '没有可导入的有效字段');
      return;
    }
    commitFields(normalized);
    if (!Array.isArray(obj) && obj?.settings && typeof obj.settings === 'object') {
      const nextSettings = obj.settings as WorkflowFormSettings;
      if (history) history.commitSettings(nextSettings);
      else setSettings(nextSettings);
    }
    setJsonVisible(false);
    const notes = [...errors, ...warnings];
    if (notes.length > 0) {
      Toast.warning({
        content: `已导入 ${normalized.length} 个字段，${notes.length} 项调整：${notes.slice(0, 3).join('；')}${notes.length > 3 ? ` 等 ${notes.length} 项` : ''}`,
        duration: 6,
      });
    } else {
      Toast.success('已导入');
    }
  };

  const insertTemplate = (tplKey: string) => {
    const tpl = FIELD_TEMPLATES.find((t) => t.key === tplKey);
    if (!tpl) return;
    commitFields([...fields, ...tpl.build()]);
    Toast.success(`已插入「${tpl.label}」模板`);
  };

  // 应用完整表单模板（字段 + 表单设置，均进撤销栈）
  const applyFormTemplate = (tplFields: WorkflowFormField[], tplSettings: WorkflowFormSettings) => {
    if (history) {
      history.commitSettings(tplSettings);
      history.commitFields(tplFields);
    } else {
      setSettings(tplSettings);
      setFields(tplFields);
    }
    Toast.success('已应用表单模板，可撤销恢复');
  };

  const applyBatch = () => {
    if (Object.keys(batchPatch).length === 0) {
      setBatchVisible(false);
      return;
    }
    commitFields(applyBatchToFields(fields, batchPatch));
    setBatchVisible(false);
    setBatchPatch({});
    Toast.success('已批量应用');
  };

  const previewBody = useMemo(() => {
    const readOnly = previewState !== 'fill';
    const handlePreviewSubmit = async () => {
      const api = previewApiRef.current;
      if (!api) return;
      try {
        await api.validate();
        Toast.success('校验通过（预览不会真正提交数据）');
      } catch {
        Toast.error('存在未通过校验的字段，请检查标红项');
      }
    };
    return (
      <div>
        {previewState === 'approval' && (
          <Banner
            type="info"
            closeIcon={null}
            style={{ marginBottom: 12 }}
            description="审批态预览：表单为只读，审批人仅查看申请内容并填写审批意见。"
          />
        )}
        {settings.description && (
          <div
            style={{
              marginBottom: 16,
              padding: '10px 12px',
              background: 'var(--semi-color-fill-0)',
              borderRadius: 'var(--semi-border-radius-medium)',
            }}
          >
            <Typography.Text type="secondary" size="small">
              {settings.description}
            </Typography.Text>
          </div>
        )}
        {fields.length === 0 ? (
          <div style={{ textAlign: 'center', color: 'var(--semi-color-text-2)', padding: '40px 0' }}>暂无表单字段</div>
        ) : (
          <>
            <WorkflowFormRenderer
              fields={fields}
              readOnly={readOnly}
              getFormApi={(api) => {
                previewApiRef.current = api;
              }}
              settings={settings}
            />
            {previewState === 'approval' ? (
              <div
                style={{
                  marginTop: 16,
                  padding: 12,
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                }}
              >
                <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 8 }}>
                  审批意见
                </Typography.Text>
                <TextArea placeholder="请输入审批意见" rows={2} disabled />
                <div style={{ marginTop: 12, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <Button type="danger" theme="light" disabled>
                    驳回
                  </Button>
                  <Button type="primary" theme="solid" disabled>
                    同意
                  </Button>
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 16, textAlign: previewMode === 'mobile' ? 'center' : 'right' }}>
                <Button
                  type="primary"
                  theme="solid"
                  disabled={readOnly}
                  block={previewMode === 'mobile'}
                  onClick={() => void handlePreviewSubmit()}
                >
                  {settings.submitButtonText || '提交'}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    );
  }, [fields, settings, previewMode, previewState]);

  if (embedded ? detailQuery.isFetching : detailQuery.isLoading)
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 240 }}>
        {embedded ? <Spin size="large" /> : <PageLoading inline />}
      </div>
    );

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {/* 紧凑顶部工具栏 */}
      <div className="wf-form-editor__toolbar">
        {onBack && (
          <Button
            icon={embedded ? <X size={14} /> : <ArrowLeft size={14} />}
            type="tertiary"
            theme="borderless"
            size="small"
            onClick={onBack}
          >
            {backLabel}
          </Button>
        )}
        <Input
          value={name}
          onChange={setName}
          placeholder="未命名表单"
          className="wf-form-editor__name"
          style={{ fontWeight: 600 }}
        />
        <div style={{ flex: 1 }} />

        {/* 撤销 / 重做（接管自 FormDesigner） */}
        <Tooltip content="撤销 (Ctrl+Z)">
          <Button
            icon={<Undo2 size={15} />}
            type="tertiary"
            theme="borderless"
            size="small"
            disabled={!history?.canUndo}
            onClick={() => history?.undo()}
            aria-label="撤销"
          />
        </Tooltip>
        <Tooltip content="重做 (Ctrl+Shift+Z)">
          <Button
            icon={<Redo2 size={15} />}
            type="tertiary"
            theme="borderless"
            size="small"
            disabled={!history?.canRedo}
            onClick={() => history?.redo()}
            aria-label="重做"
          />
        </Tooltip>
        {history && (
          <Dropdown
            trigger="click"
            position="bottomLeft"
            render={
              <Dropdown.Menu className="fd-history-menu">
                {history
                  .getHistoryEntries()
                  .entries.slice()
                  .reverse()
                  .map((en) => (
                    <Dropdown.Item
                      key={en.index}
                      active={en.index === history.getHistoryEntries().pointer}
                      onClick={() => history.jumpTo(en.index)}
                    >
                      <span className="fd-history-menu__idx">{en.index}</span>
                      {en.label}
                    </Dropdown.Item>
                  ))}
              </Dropdown.Menu>
            }
          >
            <Button
              icon={<HistoryIcon size={14} />}
              type="tertiary"
              theme="borderless"
              size="small"
              aria-label="历史记录"
            />
          </Dropdown>
        )}
        <Divider layout="vertical" margin="6px" />

        <Tooltip content={healthErrorCount > 0 ? `${healthErrorCount} 项错误` : '表单体检'}>
          <Button
            icon={<Stethoscope size={14} />}
            type={healthErrorCount > 0 ? 'danger' : 'tertiary'}
            theme="borderless"
            size="small"
            onClick={() => setHealthVisible(true)}
          >
            体检{healthErrorCount > 0 ? `(${healthErrorCount})` : ''}
          </Button>
        </Tooltip>
        <Button
          icon={<Eye size={14} />}
          type="tertiary"
          theme="borderless"
          size="small"
          onClick={() => setPreviewVisible(true)}
        >
          预览
        </Button>
        <Button
          icon={<Save size={14} />}
          type="primary"
          size="small"
          loading={saveMutation.isPending}
          onClick={() => void handleSave()}
        >
          保存
        </Button>

        {/* 低频操作收进「更多」，保证工具栏恒单行 */}
        <Dropdown
          trigger="click"
          position="bottomRight"
          render={
            <Dropdown.Menu>
              <Dropdown.Item icon={<LayoutTemplate size={14} />} onClick={() => setGalleryVisible(true)}>
                浏览模板库…
              </Dropdown.Item>
              <Dropdown.Title>插入字段组</Dropdown.Title>
              {FIELD_TEMPLATES.map((t) => (
                <Dropdown.Item key={t.key} onClick={() => insertTemplate(t.key)}>
                  {t.label}
                </Dropdown.Item>
              ))}
              <Dropdown.Divider />
              <Dropdown.Item
                icon={<SlidersHorizontal size={14} />}
                onClick={() => {
                  setBatchPatch({});
                  setBatchVisible(true);
                }}
              >
                批量设置
              </Dropdown.Item>
              <Dropdown.Item icon={<Share2 size={14} />} onClick={() => setGraphVisible(true)}>
                依赖图
              </Dropdown.Item>
              <Dropdown.Divider />
              <Dropdown.Item icon={<Settings size={14} />} onClick={() => setSettingsVisible(true)}>
                表单设置
              </Dropdown.Item>
              <Dropdown.Item icon={<Braces size={14} />} onClick={openJson}>
                JSON
              </Dropdown.Item>
              {currentId != null && fieldDiff.length > 0 && (
                <Dropdown.Item icon={<GitCompareArrows size={14} />} onClick={() => setDiffVisible(true)}>
                  变更({fieldDiff.length})
                </Dropdown.Item>
              )}
            </Dropdown.Menu>
          }
        >
          <Button
            icon={<MoreHorizontal size={15} />}
            type="tertiary"
            theme="borderless"
            size="small"
            aria-label="更多操作"
          />
        </Dropdown>
      </div>

      {/* 本地草稿恢复提示 */}
      {pendingDraft && (
        <Banner
          type="warning"
          icon={<AlertTriangle size={16} />}
          closeIcon={null}
          description={
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span>
                检测到 <DateTimeText value={pendingDraft.savedAt} /> 的未保存本地草稿（
                {flattenAllFields(pendingDraft.fields).length} 个字段）。
              </span>
              <Button size="small" type="primary" onClick={restoreDraft}>
                恢复草稿
              </Button>
              <Button size="small" type="tertiary" onClick={discardDraft}>
                丢弃
              </Button>
            </div>
          }
        />
      )}

      {/* 字段设计器 */}
      <div style={{ flex: 1, overflow: 'hidden', minHeight: 0 }}>
        <FormDesigner
          fields={fields}
          onChange={setFields}
          settings={settings}
          onSettingsChange={setSettings}
          showToolbar={false}
          baselineKey={currentId}
          onHistoryChange={handleHistoryChange}
          onRenameKey={trackRenameKey}
        />
      </div>

      {/* 表单设置抽屉 */}
      <SideSheet
        title="表单设置"
        visible={settingsVisible}
        onCancel={() => setSettingsVisible(false)}
        width={380}
        closeOnEsc
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <Typography.Text strong size="small">
              表单名称
            </Typography.Text>
            <Input value={name} onChange={setName} placeholder="请输入表单名称" style={{ marginTop: 4 }} />
          </div>
          <div>
            <Typography.Text strong size="small">
              表单标识
            </Typography.Text>
            <Input value={code} onChange={setCode} placeholder="唯一英文标识（选填）" style={{ marginTop: 4 }} />
          </div>
          <div>
            <Typography.Text strong size="small">
              分类
            </Typography.Text>
            <Select
              value={categoryId ?? undefined}
              onChange={(v) => setCategoryId((v as number) ?? null)}
              placeholder="请选择分类（选填）"
              style={{ width: '100%', marginTop: 4 }}
              showClear
              optionList={categories.map((c) => ({ value: c.id, label: c.name }))}
            />
          </div>
          <div>
            <Typography.Text strong size="small">
              状态
            </Typography.Text>
            <div style={{ marginTop: 4 }}>
              <RadioGroup
                type="button"
                value={status}
                onChange={(e) => setStatus(e.target.value as WorkflowFormStatus)}
              >
                <Radio value="enabled">启用</Radio>
                <Radio value="disabled">停用</Radio>
              </RadioGroup>
            </div>
          </div>
          <div>
            <Typography.Text strong size="small">
              表单说明
            </Typography.Text>
            <TextArea
              value={description}
              onChange={setDescription}
              placeholder="用于表单库列表展示的描述（选填）"
              rows={2}
              style={{ marginTop: 4 }}
            />
          </div>

          <Divider margin="4px" />
          <Typography.Text strong>渲染设置</Typography.Text>

          <div>
            <Typography.Text strong size="small">
              顶部提示文字
            </Typography.Text>
            <TextArea
              value={settings.description ?? ''}
              onChange={(v) => updateSettings({ description: v || undefined })}
              placeholder="显示在表单顶部的提示说明（选填）"
              rows={2}
              style={{ marginTop: 4 }}
            />
          </div>
          <div>
            <Typography.Text strong size="small">
              提交按钮文案
            </Typography.Text>
            <Input
              value={settings.submitButtonText ?? ''}
              onChange={(v) => updateSettings({ submitButtonText: v || undefined })}
              placeholder="默认：提交"
              style={{ marginTop: 4 }}
            />
          </div>
          <div>
            <Typography.Text strong size="small">
              标签位置
            </Typography.Text>
            <div style={{ marginTop: 4 }}>
              <RadioGroup
                type="button"
                value={labelPosition}
                onChange={(e) => updateSettings({ labelPosition: e.target.value as 'top' | 'left' | 'inset' })}
              >
                {LABEL_POSITION_OPTIONS.map((o) => (
                  <Radio key={o.value} value={o.value}>
                    {o.label}
                  </Radio>
                ))}
              </RadioGroup>
            </div>
          </div>
          <div>
            <Typography.Text strong size="small">
              标签对齐
            </Typography.Text>
            <div style={{ marginTop: 4 }}>
              <RadioGroup
                type="button"
                value={settings.labelAlign ?? 'left'}
                onChange={(e) => updateSettings({ labelAlign: e.target.value as 'left' | 'right' })}
              >
                {LABEL_ALIGN_OPTIONS.map((o) => (
                  <Radio key={o.value} value={o.value}>
                    {o.label}
                  </Radio>
                ))}
              </RadioGroup>
            </div>
          </div>
          {labelPosition !== 'top' && (
            <div>
              <Typography.Text strong size="small">
                标签宽度
              </Typography.Text>
              <InputNumber
                value={settings.labelWidth ?? ''}
                placeholder="自动"
                onChange={(v) => updateSettings({ labelWidth: Number(v) || undefined })}
                min={60}
                max={300}
                suffix="px"
                style={{ width: '100%', marginTop: 4 }}
              />
            </div>
          )}
        </div>
      </SideSheet>

      {/* 预览弹窗 */}
      <AppModal
        title={
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingRight: 32,
              flexWrap: 'wrap',
            }}
          >
            <span>表单预览</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <RadioGroup
                type="button"
                value={previewState}
                onChange={(e) => setPreviewState(e.target.value as PreviewState)}
              >
                <Radio value="fill">填写态</Radio>
                <Radio value="readonly">只读态</Radio>
                <Radio value="approval">审批态</Radio>
              </RadioGroup>
              <RadioGroup
                type="button"
                value={previewMode}
                onChange={(e) => setPreviewMode(e.target.value as 'pc' | 'mobile')}
              >
                <Radio value="pc">
                  <Monitor size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  PC
                </Radio>
                <Radio value="mobile">
                  <Smartphone size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  移动
                </Radio>
              </RadioGroup>
            </div>
          </div>
        }
        visible={previewVisible}
        onCancel={() => setPreviewVisible(false)}
        footer={
          <Button type="primary" onClick={() => setPreviewVisible(false)}>
            关闭
          </Button>
        }
        width={640}
        bodyStyle={{
          maxHeight: '70vh',
          overflowY: 'auto',
          background: previewMode === 'mobile' ? 'var(--semi-color-fill-0)' : undefined,
        }}
      >
        {previewMode === 'mobile' ? (
          <div
            style={{
              width: '100%',
              maxWidth: 375,
              boxSizing: 'border-box',
              margin: '12px auto',
              padding: '16px 14px',
              background: 'var(--surface-card)',
              border: '1px solid var(--semi-color-border)',
              borderRadius: 20,
              boxShadow: 'var(--semi-shadow-elevated)',
            }}
          >
            {previewBody}
          </div>
        ) : (
          <div style={{ padding: '4px 8px' }}>{previewBody}</div>
        )}
      </AppModal>

      {/* JSON 弹窗（可编辑导入） */}
      <AppModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 32 }}>
            <span>表单 JSON</span>
            <Button
              icon={<Copy size={13} />}
              size="small"
              theme="borderless"
              type="tertiary"
              onClick={() => void copyJson()}
            >
              复制
            </Button>
          </div>
        }
        visible={jsonVisible}
        onCancel={() => setJsonVisible(false)}
        footer={
          <ModalFooter
            onCancel={() => setJsonVisible(false)}
            cancelText="关闭"
            onOk={importJson}
            okText="导入"
            extra={
              <Button theme="borderless" type="tertiary" size="small" onClick={resetJson}>
                重置为当前表单
              </Button>
            }
          />
        }
        width={640}
        bodyStyle={{ maxHeight: '70vh', overflow: 'auto' }}
      >
        <Typography.Paragraph type="tertiary" size="small" style={{ marginBottom: 8 }}>
          编辑下方 JSON（schema：fields +
          settings）后点击「导入」覆盖当前表单；可用于外部对接与批量配置。导入会进入撤销栈，可撤销。
        </Typography.Paragraph>
        <JsonViewer
          key={jsonEditor.revision}
          ref={jsonViewerRef}
          value={jsonEditor.initialValue}
          width="100%"
          height={280}
        />
      </AppModal>

      {/* 字段依赖关系图 */}
      <AppModal
        title="字段依赖关系图"
        visible={graphVisible}
        onCancel={() => setGraphVisible(false)}
        footer={
          <Button type="primary" onClick={() => setGraphVisible(false)}>
            关闭
          </Button>
        }
        width={920}
        closeOnEsc
      >
        {graphVisible && (
          <Suspense
            fallback={
              <div style={{ padding: 48, textAlign: 'center' }}>
                <Spin />
              </div>
            }
          >
            <FieldDependencyGraph fields={fields} />
          </Suspense>
        )}
      </AppModal>

      {/* 表单模板库 */}
      <FormTemplateGallery
        visible={galleryVisible}
        onCancel={() => setGalleryVisible(false)}
        hasExistingFields={fields.length > 0}
        onApply={applyFormTemplate}
      />

      {/* 保存前变更摘要（F14） */}
      <SideSheet
        title={`本次变更（${fieldDiff.length} 项）`}
        visible={diffVisible}
        onCancel={() => setDiffVisible(false)}
        width={420}
        closeOnEsc
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {fieldDiff.map((entry) => (
            <div
              key={`${entry.kind}-${entry.key}`}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                padding: '8px 10px',
                border: '1px solid var(--semi-color-border)',
                borderRadius: 'var(--semi-border-radius-small)',
              }}
            >
              <Tag
                size="small"
                color={
                  entry.kind === 'added'
                    ? 'green'
                    : entry.kind === 'removed'
                      ? 'red'
                      : entry.kind === 'renamed'
                        ? 'purple'
                        : 'blue'
                }
              >
                {entry.kind === 'added'
                  ? '新增'
                  : entry.kind === 'removed'
                    ? '删除'
                    : entry.kind === 'renamed'
                      ? '重命名'
                      : '修改'}
              </Tag>
              <div style={{ minWidth: 0 }}>
                <Typography.Text strong size="small">
                  {entry.label}
                </Typography.Text>
                {entry.detail && (
                  <Typography.Text type="tertiary" size="small" style={{ display: 'block' }}>
                    {entry.detail}
                  </Typography.Text>
                )}
              </div>
            </div>
          ))}
          {fieldDiff.some((d) => d.kind === 'removed') && (
            <Banner
              type="warning"
              closeIcon={null}
              description="删除的字段若被流程条件/触发器引用，保存后请到流程设计器确认相关配置。"
            />
          )}
        </div>
      </SideSheet>

      {/* 体检面板 */}
      <SideSheet
        title={`表单体检（${healthErrorCount} 错误 / ${healthIssues.length - healthErrorCount} 警告）`}
        visible={healthVisible}
        onCancel={() => setHealthVisible(false)}
        width={420}
        closeOnEsc
      >
        {healthIssues.length === 0 ? (
          <Banner type="success" closeIcon={null} description="表单配置无问题，可放心保存。" />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {healthIssues.map((issue, i) => (
              <HealthIssueRow
                key={`issue-${i}-${issue.fieldKey ?? 'form'}`}
                issue={issue}
                onLocate={
                  issue.fieldKey
                    ? () => {
                        history?.selectField(issue.fieldKey!);
                        setHealthVisible(false);
                      }
                    : undefined
                }
              />
            ))}
          </div>
        )}
      </SideSheet>

      {/* 批量设置 */}
      <AppModal
        title="批量设置字段属性"
        visible={batchVisible}
        onCancel={() => setBatchVisible(false)}
        footer={<ModalFooter onCancel={() => setBatchVisible(false)} onOk={applyBatch} okText="应用到所有字段" />}
        width={420}
      >
        <Typography.Paragraph type="tertiary" size="small" style={{ marginBottom: 12 }}>
          仅勾选/选择需要修改的属性，将应用到所有非布局字段（含分栏/分组/明细内子字段）。
        </Typography.Paragraph>
        <Form labelPosition="left" labelWidth={90}>
          <Form.Slot label="设为必填">
            <Switch
              aria-label="设为必填"
              checked={batchPatch.required === true}
              onChange={(v) =>
                setBatchPatch((p) => {
                  const n = { ...p };
                  if (v) n.required = true;
                  else delete n.required;
                  return n;
                })
              }
              size="small"
            />
          </Form.Slot>
          <Form.Slot label={{ text: '标签位置', id: `${batchLabelId}-position` }}>
            <Select
              aria-labelledby={`${batchLabelId}-position`}
              value={batchPatch.labelPosition}
              onChange={(v) =>
                setBatchPatch((p) => ({ ...p, labelPosition: v as WorkflowFormSettings['labelPosition'] }))
              }
              placeholder="不修改"
              showClear
              onClear={() =>
                setBatchPatch((p) => {
                  const n = { ...p };
                  delete n.labelPosition;
                  return n;
                })
              }
              style={{ width: '100%' }}
              optionList={LABEL_POSITION_OPTIONS}
            />
          </Form.Slot>
          <Form.Slot label={{ text: '列宽', id: `${batchLabelId}-span` }}>
            <Select
              aria-labelledby={`${batchLabelId}-span`}
              value={batchPatch.columnSpan}
              onChange={(v) => setBatchPatch((p) => ({ ...p, columnSpan: v as number }))}
              placeholder="不修改"
              showClear
              onClear={() =>
                setBatchPatch((p) => {
                  const n = { ...p };
                  delete n.columnSpan;
                  return n;
                })
              }
              style={{ width: '100%' }}
              optionList={COLUMN_SPAN_OPTIONS}
            />
          </Form.Slot>
        </Form>
      </AppModal>
    </div>
  );
}

function HealthIssueRow({ issue, onLocate }: Readonly<{ issue: FormIssue; onLocate?: () => void }>) {
  const isError = issue.level === 'error';
  return (
    <button
      type="button"
      onClick={onLocate}
      disabled={!onLocate}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        width: '100%',
        textAlign: 'left',
        padding: '8px 10px',
        borderRadius: 'var(--semi-border-radius-medium)',
        cursor: onLocate ? 'pointer' : 'default',
        background: 'var(--semi-color-fill-0)',
        border: '1px solid var(--semi-color-border)',
      }}
    >
      {isError ? (
        <CircleAlert size={15} style={{ color: 'var(--semi-color-danger)', flexShrink: 0, marginTop: 2 }} />
      ) : (
        <AlertTriangle size={15} style={{ color: 'var(--semi-color-warning)', flexShrink: 0, marginTop: 2 }} />
      )}
      <div style={{ flex: 1 }}>
        {issue.fieldLabel && (
          <Typography.Text strong size="small" style={{ display: 'block' }}>
            {issue.fieldLabel}
          </Typography.Text>
        )}
        <Typography.Text size="small" type={isError ? 'danger' : 'warning'}>
          {issue.message}
        </Typography.Text>
      </div>
    </button>
  );
}
