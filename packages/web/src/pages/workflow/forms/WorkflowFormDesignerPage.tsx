/**
 * 表单库 · 独立表单设计器页面
 * 薄壳：复用 WorkflowFormInlineEditor，提供整页编辑体验。
 * 路由：/workflow/forms/designer（新建） 或 /workflow/forms/designer?id=123（编辑）
 */
import { useNavigate } from '@tanstack/react-router';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';
import type { WorkflowForm } from '@zenith/shared/workflow';
import WorkflowFormInlineEditor from './WorkflowFormInlineEditor';

const workflowFormDesignerSearch = {
  id: optionalNumberField({ integer: true, positive: true }),
};

export default function WorkflowFormDesignerPage() {
  const navigate = useNavigate();
  const pageSearch = usePageSearch(workflowFormDesignerSearch);
  const id = pageSearch.values.id ?? null;

  const handleSaved = (form: WorkflowForm) => {
    if (id == null) pageSearch.set({ id: form.id }, { replace: true });
  };

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <WorkflowFormInlineEditor
        formId={id}
        backLabel="返回"
        onBack={() => void navigate({ href: '/workflow/forms' })}
        onSaved={handleSaved}
      />
    </div>
  );
}
