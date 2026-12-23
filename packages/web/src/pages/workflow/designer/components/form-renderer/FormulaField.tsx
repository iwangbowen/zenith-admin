import { useContext } from 'react';
import { Form, useFormApi } from '@douyinfe/semi-ui';
import type { WorkflowFormField } from '@zenith/shared/workflow';
import { formFieldDisplayLabel, formLabelWidth } from '../../form-types';
import { ReadOnlyTextContext, useFormValue } from './contexts';
import { ReadOnlyFieldValue } from './ReadOnlyFieldValue';

interface FormulaFieldProps {
  field: WorkflowFormField;
}

export function FormulaField({ field }: Readonly<FormulaFieldProps>) {
  const readOnlyAsText = useContext(ReadOnlyTextContext);
  const { labelPosition: formLabelPosition } = useFormApi().getFormProps(['labelPosition']);
  if (readOnlyAsText) return <FormulaValue field={field} readOnlyAsText />;

  const { key, labelAlign, labelPosition, labelWidth, helpText } = field;
  const inset = (labelPosition ?? formLabelPosition) === 'inset';
  const text = formFieldDisplayLabel(field);
  const labelId = `${key}-label`;
  const helpId = `${key}-extraText`;
  let width: string | undefined;
  if (labelPosition === 'top') width = 'auto';
  else if (labelWidth !== undefined || labelPosition === 'left') width = formLabelWidth(labelWidth);
  // 公式结果已同步到 Form 的值表，无须注册独立的可编辑字段。
  return (
    <Form.Slot
      noLabel={inset}
      labelPosition={labelPosition === 'inset' ? undefined : labelPosition}
      label={{ id: labelId, name: key, text, ...(labelAlign && { align: labelAlign }), ...(width && { width }) }}
    >
      <div
        className={`semi-input-wrapper semi-input-wrapper-default semi-input-wrapper-disabled${inset ? ' semi-input-wrapper__with-prefix' : ''}`}
      >
        {inset && (
          <label id={labelId} htmlFor={key} className="semi-input-prefix semi-input-inset-label semi-input-prefix-text">
            {text}
          </label>
        )}
        <FormulaValue field={field} />
      </div>
      {helpText && (
        <div id={helpId} className="semi-form-field-extra semi-form-field-extra-string semi-form-field-extra-bottom">
          {helpText}
        </div>
      )}
    </Form.Slot>
  );
}

function FormulaValue({ field, readOnlyAsText }: Readonly<{ field: WorkflowFormField; readOnlyAsText?: boolean }>) {
  const value = useFormValue(field.key);
  if (readOnlyAsText) return <ReadOnlyFieldValue field={field} value={value} />;
  return (
    <input
      id={field.key}
      className="semi-input semi-input-default semi-input-disabled"
      disabled
      aria-labelledby={`${field.key}-label`}
      aria-describedby={field.helpText ? `${field.key}-extraText` : undefined}
      value={value == null ? '' : String(value)}
      placeholder="请填写依赖字段后自动计算"
    />
  );
}
