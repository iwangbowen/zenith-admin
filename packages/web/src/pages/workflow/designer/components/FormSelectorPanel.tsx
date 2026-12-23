/**
 * 流程设计器 · 第二步「表单」— 从表单库选择已设计的表单
 * 下拉选择 + 刷新 + 只读预览；新建/编辑表单时在下方内联展示表单设计器（不再新开页面）。
 */
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Select, Typography, Empty, Spin } from '@douyinfe/semi-ui';
import { RefreshCw, Pencil } from 'lucide-react';
import type { WorkflowForm } from '@zenith/shared/workflow';
import WorkflowFormRenderer from './WorkflowFormRenderer';
import WorkflowFormInlineEditor from '../../forms/WorkflowFormInlineEditor';
import { useWorkflowDesignerFormOptions, workflowDesignerKeys } from '@/hooks/queries/workflow-designer';
import { CreateButton } from '@/components/toolbar-controls';
import { emptyIllustration } from '@/components/EmptyIllustration';

interface FormSelectorPanelProps {
  formId: number | null;
  /** 已绑定表单的名称（用于绑定表单已停用、不在启用列表时回显） */
  formName?: string | null;
  onSelect: (form: WorkflowForm | null) => void;
  /** 「表单类型」切换器，合并进本面板工具栏同一行；内联设计器展开时须随 disabled 置灰 */
  typeSwitcher?: (disabled: boolean) => ReactNode;
}

export default function FormSelectorPanel({
  formId,
  formName,
  onSelect,
  typeSwitcher,
}: Readonly<FormSelectorPanelProps>) {
  const queryClient = useQueryClient();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorFormId, setEditorFormId] = useState<number | null>(null);
  const formsQuery = useWorkflowDesignerFormOptions(formId);
  const forms = formsQuery.data ?? [];
  const loading = formsQuery.isFetching;

  const selected = forms.find((f) => f.id === formId) ?? null;
  const fields = selected?.schema?.fields ?? [];

  const handleSelect = (value: unknown) => {
    const next = forms.find((f) => f.id === value) ?? null;
    onSelect(next);
  };

  const openEditor = (id: number | null) => {
    setEditorFormId(id);
    setEditorOpen(true);
  };

  // 内联设计器保存成功：刷新列表并自动选中
  const handleSaved = (form: WorkflowForm) => {
    setEditorOpen(false);
    void queryClient.invalidateQueries({ queryKey: workflowDesignerKeys.formOptions(formId) });
    onSelect(form);
  };

  return (
    <div className="fd-form-selector">
      <div className="fd-form-selector__bar">
        <div className="fd-form-selector__bar-left">
          {typeSwitcher && (
            <div className="fd-form-selector__group">
              <Typography.Text strong>表单类型</Typography.Text>
              {typeSwitcher(editorOpen)}
            </div>
          )}
          <div className="fd-form-selector__group fd-form-selector__group--grow">
            <Typography.Text strong>选择表单</Typography.Text>
            <Select
              className="fd-form-selector__select"
              value={formId ?? undefined}
              onChange={handleSelect}
              placeholder="请选择已设计的表单"
              loading={loading}
              disabled={editorOpen}
              filter
              showClear
              emptyContent={<Typography.Text type="tertiary">暂无启用的表单，请先新建</Typography.Text>}
              optionList={forms.map((f) => ({
                value: f.id,
                label: f.status === 'disabled' ? `${f.name}（已停用）` : f.name,
              }))}
            />
            {formId && !selected && formName && (
              <Typography.Text type="warning" size="small">
                当前绑定：{formName}
              </Typography.Text>
            )}
          </div>
        </div>
        <div className="fd-form-selector__bar-right">
          <Button
            icon={<RefreshCw size={14} />}
            type="tertiary"
            theme="borderless"
            loading={formsQuery.isFetching}
            disabled={editorOpen}
            onClick={() => void formsQuery.refetch()}
          >
            刷新
          </Button>
          {selected && (
            <Button
              icon={<Pencil size={14} />}
              type="tertiary"
              theme="borderless"
              disabled={editorOpen}
              onClick={() => openEditor(selected.id)}
            >
              编辑此表单
            </Button>
          )}
          <CreateButton onClick={() => openEditor(null)} disabled={editorOpen}>
            新建表单
          </CreateButton>
        </div>
      </div>

      {editorOpen ? (
        <div
          style={{
            flex: 1,
            minHeight: 520,
            border: '1px solid var(--semi-color-border)',
            borderRadius: 'var(--semi-border-radius-medium)',
            overflow: 'hidden',
            background: 'var(--surface-card)',
          }}
        >
          <WorkflowFormInlineEditor
            key={editorFormId ?? 'new'}
            embedded
            formId={editorFormId}
            backLabel="取消"
            onBack={() => setEditorOpen(false)}
            onSaved={handleSaved}
          />
        </div>
      ) : (
        <div className="fd-form-selector__preview">
          {loading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
              <Spin />
            </div>
          ) : !selected ? (
            <Empty
              {...emptyIllustration('Idle', 140)}
              title="未选择表单"
              description="从上方下拉选择一个已设计的表单，或点击「新建表单」在下方创建"
              style={{ padding: '48px 0' }}
            />
          ) : fields.length === 0 ? (
            <Empty
              {...emptyIllustration('NoContent', 140)}
              title="该表单暂无字段"
              description="点击「编辑此表单」为该表单添加字段"
              style={{ padding: '48px 0' }}
            />
          ) : (
            <div className="fd-form-selector__preview-card">
              <div className="fd-form-selector__preview-title">
                <Typography.Text strong>{selected.name}</Typography.Text>
                <Typography.Text type="tertiary" size="small">
                  表单预览（只读）
                </Typography.Text>
              </div>
              <WorkflowFormRenderer
                fields={fields}
                readOnly
                settings={selected.schema?.settings}
                style={{ padding: '8px 4px' }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
