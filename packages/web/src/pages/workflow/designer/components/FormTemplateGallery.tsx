/**
 * 表单模板库弹窗 — 模板列表与预览，应用时整体替换当前表单。
 */
import { useState } from 'react';
import { Button, Modal, Tag, Typography } from '@douyinfe/semi-ui';
import type { WorkflowFormField, WorkflowFormSettings } from '@zenith/shared/workflow';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { NavListItem, NavListPanel } from '@/components/NavListPanel';
import { FORM_TEMPLATES, type FormTemplate } from '../form-templates';
import { flattenAllFields } from '../form-tree';
import WorkflowFormRenderer from './WorkflowFormRenderer';

interface FormTemplateGalleryProps {
  visible: boolean;
  onCancel: () => void;
  /** 当前表单是否已有字段（应用前提示覆盖） */
  hasExistingFields: boolean;
  onApply: (fields: WorkflowFormField[], settings: WorkflowFormSettings) => void;
}

export default function FormTemplateGallery({
  visible,
  onCancel,
  hasExistingFields,
  onApply,
}: Readonly<FormTemplateGalleryProps>) {
  const [activeKey, setActiveKey] = useState(FORM_TEMPLATES[0].key);
  const [showDetail, setShowDetail] = useState(false);
  const active = FORM_TEMPLATES.find((t) => t.key === activeKey) ?? FORM_TEMPLATES[0];

  const closeGallery = () => {
    setShowDetail(false);
    onCancel();
  };

  const apply = (tpl: FormTemplate) => {
    // 深拷贝，避免模板常量被后续编辑污染；保留可读 key 便于条件/公式引用
    const fields = structuredClone(tpl.fields);
    const doApply = () => {
      onApply(fields, { ...tpl.settings });
      closeGallery();
    };
    if (hasExistingFields) {
      Modal.confirm({
        title: `应用「${tpl.name}」模板`,
        content: '将替换当前表单的全部字段与表单设置（可通过撤销恢复）。',
        okText: '替换',
        cancelText: '取消',
        onOk: doApply,
      });
    } else {
      doApply();
    }
  };

  return (
    <Modal
      title="表单模板库"
      visible={visible}
      onCancel={closeGallery}
      footer={null}
      width={880}
      bodyStyle={{ padding: 0 }}
      closeOnEsc
    >
      <MasterDetailLayout
        className="fd-tpl-gallery"
        style={{ height: 'min(560px, 72dvh)' }}
        defaultSize={264}
        resizable={false}
        collapsible={false}
        sideSwitchable={false}
        showDetail={showDetail}
        onBack={() => setShowDetail(false)}
        master={
          <NavListPanel
            dataSource={FORM_TEMPLATES}
            renderItem={(tpl) => (
              <NavListItem
                key={tpl.key}
                className="fd-tpl-gallery__item"
                active={tpl.key === activeKey}
                onClick={() => {
                  setActiveKey(tpl.key);
                  setShowDetail(true);
                }}
                primary={
                  <button type="button" className="fd-tpl-gallery__select" aria-pressed={tpl.key === activeKey}>
                    {tpl.name}
                  </button>
                }
                secondary={`${flattenAllFields(tpl.fields).length} 个字段`}
                meta={tpl.description}
                extra={
                  <Tag size="small" color="blue">
                    {tpl.category}
                  </Tag>
                }
                extraAlwaysVisible
              />
            )}
          />
        }
        detail={
          <>
            <MasterDetailLayout.Header
              extra={
                <Button type="primary" size="small" onClick={() => apply(active)}>
                  应用此模板
                </Button>
              }
            >
              <Typography.Text strong>{active.name} · 预览</Typography.Text>
            </MasterDetailLayout.Header>
            <MasterDetailLayout.Body className="fd-tpl-gallery__preview-body" padding="16px 20px">
              <WorkflowFormRenderer key={active.key} fields={active.fields} readOnly settings={active.settings} />
            </MasterDetailLayout.Body>
          </>
        }
      />
    </Modal>
  );
}
