import { memo, useLayoutEffect, useMemo } from 'react';
import { flattenWorkflowValueFields, type WorkflowFormField, type WorkflowFormSettings } from '@zenith/shared/workflow';
import { useElementSize } from '@/hooks/useElementSize';
import { formFieldDisplayLabel } from '../form-types';
import './WorkflowFormLabels.css';

/** 测量同一表单的左侧标签，让继承自动宽度的输入控件共用一条对齐线。 */
export const WorkflowFormLabelMeasure = memo(function WorkflowFormLabelMeasure({
  fields,
  labelPosition,
}: Readonly<{
  fields: WorkflowFormField[];
  labelPosition: WorkflowFormSettings['labelPosition'];
}>) {
  const { ref, width } = useElementSize<HTMLDivElement>();
  const labels = useMemo(
    () =>
      flattenWorkflowValueFields(fields).filter(
        (field) => (field.labelPosition ?? labelPosition) === 'left' && field.labelWidth === undefined,
      ),
    [fields, labelPosition],
  );

  useLayoutEffect(() => {
    const form = ref.current?.parentElement?.parentElement;
    if (!form || width === 0) return;
    // useElementSize 向下取整，补 1px 容纳不足一个像素的文字余量。
    form.style.setProperty('--wf-form-auto-label-width', `${Math.max(96, Math.min(216, width + 1))}px`);
    return () => {
      form.style.removeProperty('--wf-form-auto-label-width');
    };
  }, [ref, width]);

  return (
    <div className="wf-form-label-measure" aria-hidden="true">
      <div className="wf-form-label-measure__labels" ref={ref}>
        {labels.map((field) => (
          <span key={field.key} className="semi-form-field-label">
            <span
              className={field.required || field.requiredRules?.rules?.length ? 'wf-form-required-label' : undefined}
            >
              {formFieldDisplayLabel(field)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
});
