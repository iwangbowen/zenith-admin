/**
 * 工作流表单渲染器 — 设计器预览和运行时（发起/审批）共用
 * 支持联动：公式实时计算、dateRange→天数、select 级联
 *
 * 实现拆分在 ./form-renderer/：字段分派 FieldRenderer、布局容器 layout-fields、
 * 自定义控件 field-controls 等、校验规则 field-rules、联动 use-form-linkage。
 */
import { useMemo, useRef } from 'react';
import type { CSSProperties } from 'react';
import { Form, Row, Col } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import {
  DEFAULT_WORKFLOW_FORM_LABEL_POSITION,
  collectWorkflowRuleConditions,
  isWorkflowFieldVisible as isFieldVisible,
  type WorkflowFormField,
  type WorkflowFormSettings,
} from '@zenith/shared/workflow';
import {
  AttachmentInstanceContext,
  AttachmentModeContext,
  FileCaptureContext,
  FilePreviewPresentationContext,
  InstanceSerialNoContext,
  ReadOnlyTextContext,
  SignatureModeContext,
  useFormValues,
  ValuesContext,
} from './form-renderer/contexts';
import { colSpanOf, flattenFields } from './form-renderer/field-utils';
import { FieldRenderer } from './form-renderer/FieldRenderer';
import { useFormLinkage } from './form-renderer/use-form-linkage';
import { formLabelWidth } from '../form-types';
import { WorkflowFormLabelMeasure } from './WorkflowFormLabelMeasure';

interface RendererProps {
  fields: WorkflowFormField[];
  attachmentInstanceId?: number;
  /** 实例接口返回的编号；独立于 formData，仅用于只读展示。 */
  instanceSerialNo?: string | null;
  attachmentMode?: 'workflow' | 'public';
  filePreviewPresentation?: 'modal' | 'fullscreen';
  fileCapture?: 'environment' | 'user';
  initValues?: Record<string, unknown>;
  getFormApi?: (api: FormApi) => void;
  onValueChange?: (values: Record<string, unknown>) => void;
  readOnly?: boolean;
  /**
   * 查看态文本化：readOnly 时把简单值字段渲染为纯文本（而非 disabled 输入框）。
   * 用于详情/审批等「查看已提交数据」场景；设计器的结构预览不要开启（预览需要控件形态）。
   */
  readOnlyAsText?: boolean;
  signatureMode?: 'workflow' | 'image';
  style?: CSSProperties;
  settings?: WorkflowFormSettings | null;
}

function VisibleFields({ fields, readOnly }: Readonly<Pick<RendererProps, 'fields' | 'readOnly'>>) {
  const keys = useMemo(() => {
    const dependencies = new Set<string>();
    for (const field of fields) {
      if (field.visibilityCondition?.field) dependencies.add(field.visibilityCondition.field);
      for (const condition of collectWorkflowRuleConditions(field.visibilityRules)) dependencies.add(condition.field);
    }
    return [...dependencies];
  }, [fields]);
  const values = useFormValues(keys);
  return (
    <Row gutter={16}>
      {fields.map((field) =>
        isFieldVisible(field, values) ? (
          <Col span={colSpanOf(field)} key={field.key}>
            <FieldRenderer field={field} readOnly={readOnly} />
          </Col>
        ) : null,
      )}
    </Row>
  );
}

export default function WorkflowFormRenderer({
  fields,
  attachmentInstanceId,
  instanceSerialNo,
  attachmentMode = 'workflow',
  filePreviewPresentation = 'modal',
  fileCapture,
  initValues,
  getFormApi,
  onValueChange,
  readOnly,
  readOnlyAsText,
  signatureMode = 'workflow',
  style,
  settings,
}: Readonly<RendererProps>) {
  // useEditModal 例外：工作流运行时表单渲染器（字段由定义动态生成，提交由承载页负责）
  const formApiRef = useRef<FormApi | null>(null);
  const labelPosition = settings?.labelPosition ?? DEFAULT_WORKFLOW_FORM_LABEL_POSITION;
  const labelWidth = settings?.labelWidth;
  const formStyle =
    labelWidth === undefined ? style : ({ ...style, '--wf-form-label-width': `${labelWidth}px` } as CSSProperties);

  const all = useMemo(() => flattenFields(fields), [fields]);
  const { enrichedInitValues, valuesStore, handleValueChange, handleReset } = useFormLinkage({
    fields,
    all,
    initValues,
    readOnly,
    formApiRef,
    onValueChange,
  });

  return (
    <AttachmentModeContext.Provider value={attachmentMode}>
      <FilePreviewPresentationContext.Provider value={filePreviewPresentation}>
        <FileCaptureContext.Provider value={fileCapture}>
          <InstanceSerialNoContext.Provider value={instanceSerialNo}>
            <AttachmentInstanceContext.Provider value={attachmentInstanceId}>
              <SignatureModeContext.Provider value={signatureMode}>
                <ValuesContext.Provider value={valuesStore}>
                  <ReadOnlyTextContext.Provider value={!!readOnlyAsText}>
                    <Form
                      className="wf-form"
                      labelPosition={labelPosition}
                      labelAlign={settings?.labelAlign}
                      labelWidth={labelPosition === 'top' ? undefined : formLabelWidth()}
                      allowEmpty
                      style={formStyle}
                      initValues={enrichedInitValues}
                      getFormApi={(api) => {
                        formApiRef.current = api;
                        getFormApi?.(api);
                      }}
                      onValueChange={handleValueChange}
                      onReset={handleReset}
                    >
                      {labelWidth === undefined && (
                        <WorkflowFormLabelMeasure fields={fields} labelPosition={labelPosition} />
                      )}
                      <VisibleFields fields={fields} readOnly={readOnly} />
                    </Form>
                  </ReadOnlyTextContext.Provider>
                </ValuesContext.Provider>
              </SignatureModeContext.Provider>
            </AttachmentInstanceContext.Provider>
          </InstanceSerialNoContext.Provider>
        </FileCaptureContext.Provider>
      </FilePreviewPresentationContext.Provider>
    </AttachmentModeContext.Provider>
  );
}
