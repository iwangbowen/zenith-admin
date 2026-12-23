import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Button, Form, Spin, Toast } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import { LayoutTemplate, ArrowLeft } from 'lucide-react';
import type { WorkflowTemplate } from '@zenith/shared/workflow';
import { useCloneWorkflowTemplate, useWorkflowTemplates } from '@/hooks/queries/workflow-templates';
import ModalFooter from '@/components/ModalFooter';
import AppModal from '@/components/AppModal';
import PageLoading from '@/components/PageLoading';

const WorkflowTemplatePreview = lazy(() => import('../../components/WorkflowTemplatePreview'));

interface Props {
  visible: boolean;
  onCancel: () => void;
  categoryId?: number | null;
  /** Called with the new definition's id on successful clone */
  onCreated: (definitionId: number) => void;
}

interface FlowValues {
  name: string;
  description?: string;
}

export function TemplateGalleryModal({ visible, onCancel, categoryId = null, onCreated }: Props) {
  const formApi = useRef<FormApi<FlowValues> | null>(null);
  // 参数化步骤：选中模板后填写新流程的名称/描述再创建
  const [picked, setPicked] = useState<WorkflowTemplate | null>(null);
  const templatesQuery = useWorkflowTemplates({ enabled: visible });
  const cloneMutation = useCloneWorkflowTemplate();
  const templates = templatesQuery.data ?? [];
  const loading = templatesQuery.isFetching;
  const creating = cloneMutation.isPending;

  useEffect(() => {
    if (!visible) return;
    setPicked(null);
  }, [visible]);

  const handleCreate = async ({ name, description }: FlowValues) => {
    if (!picked || creating) return;
    const res = await cloneMutation.mutateAsync({
      params: { id: picked.id },
      body: {
        name: name.trim(),
        description: description?.trim() || null,
        ...(categoryId == null ? {} : { categoryId }),
      },
    });
    Toast.success('已从模板创建流程');
    onCreated(res.id);
  };

  return (
    <AppModal
      title={picked ? '配置新流程' : '从模板新建流程'}
      visible={visible}
      onCancel={onCancel}
      footer={
        picked ? (
          <ModalFooter
            onCancel={() => setPicked(null)}
            onOk={() => formApi.current?.submitForm()}
            okText="创建流程"
            loading={creating}
          />
        ) : null
      }
      width={880}
      bodyStyle={{ paddingBottom: 24, maxHeight: '70vh', overflowY: 'auto' }}
      closeOnEsc
    >
      {picked ? (
        <div>
          <Button
            size="small"
            theme="borderless"
            icon={<ArrowLeft size={14} />}
            onClick={() => setPicked(null)}
            style={{ marginBottom: 12 }}
          >
            返回模板列表
          </Button>
          <div style={{ marginBottom: 8, fontSize: 12, color: 'var(--semi-color-text-2)' }}>
            基于模板「{picked.name}」创建，可调整名称与描述后再生成草稿。
          </div>
          <Form<FlowValues>
            key={picked.id}
            labelPosition="left"
            labelWidth={96}
            initValues={{ name: picked.name, description: picked.description ?? '' }}
            getFormApi={(api) => {
              formApi.current = api;
            }}
            onSubmit={handleCreate}
          >
            <Form.Input
              field="name"
              label="流程名称"
              rules={[{ required: true, whitespace: true, message: '请填写流程名称' }]}
              maxLength={64}
              showClear
              placeholder="请输入新流程名称"
            />
            <Form.TextArea
              field="description"
              label="流程描述"
              maxCount={512}
              autosize
              rows={3}
              placeholder="可选，简要描述该流程用途"
            />
          </Form>
          <div style={{ marginTop: 16 }}>
            <Suspense fallback={<PageLoading inline />}>
              <WorkflowTemplatePreview key={picked.id} template={picked} />
            </Suspense>
          </div>
        </div>
      ) : (
        <Spin spinning={loading}>
          {!loading && templates.length === 0 && (
            <div style={{ textAlign: 'center', color: 'var(--semi-color-text-2)', padding: '40px 0' }}>
              暂无可用模板
            </div>
          )}
          <div
            className="auto-grid"
            style={{
              ['--auto-grid-min' as string]: '200px',
              ['--auto-grid-cols' as string]: 3,
              ['--auto-grid-gap' as string]: '12px',
              maxHeight: 480,
              overflowY: 'auto',
              paddingRight: 4,
            }}
          >
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                style={{
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  padding: '16px 14px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  background: 'var(--semi-color-bg-2)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                  {tpl.color ? (
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: '50%',
                        background: tpl.color,
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <LayoutTemplate size={14} style={{ color: 'var(--semi-color-primary)', flexShrink: 0 }} />
                  )}
                  <span
                    style={{
                      fontWeight: 600,
                      fontSize: 13,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tpl.name}
                  </span>
                </div>
                {tpl.categoryName && (
                  <span style={{ fontSize: 11, color: 'var(--semi-color-text-2)' }}>{tpl.categoryName}</span>
                )}
                <p
                  style={{
                    margin: 0,
                    fontSize: 12,
                    color: 'var(--semi-color-text-2)',
                    flex: 1,
                    overflow: 'hidden',
                    maxHeight: 36,
                    lineHeight: '18px',
                  }}
                >
                  {tpl.description || '暂无描述'}
                </p>
                <Button
                  size="small"
                  type="primary"
                  theme="solid"
                  style={{ marginTop: 8, width: '100%' }}
                  onClick={() => setPicked(tpl)}
                >
                  预览并使用
                </Button>
              </div>
            ))}
          </div>
        </Spin>
      )}
    </AppModal>
  );
}
