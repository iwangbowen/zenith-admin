import { useListScope } from '@/lib/page-search';
import { useState } from 'react';
import { Form, Button, SideSheet } from '@douyinfe/semi-ui';
import { cmsVocabularyContract, type CmsVocabulary, type CreateCmsVocabularyInput } from '@zenith/shared/cms';
import ConfigurableTable from '@/components/ConfigurableTable';
import { EditFormModal } from '@/components/EditFormModal';
import { ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { CreateButton } from '@/components/toolbar-controls';
import { KeywordInput } from '@/components/search-filters';
import { useListPage } from '@/hooks/useListPage';
import { useEditModal } from '@/hooks/useEditModal';
import { useAllCmsModels } from '@/hooks/queries/cms-models';
import { useCmsVocabularyList, useSaveCmsVocabulary, useDeleteCmsVocabularies } from '@/hooks/queries/cms-vocabularies';
import { renderEllipsis } from '@/utils/table-columns';
import { CmsSiteSelect } from './CmsSiteSelect';
import TagsPage from './TagsPage';

export default function TaxonomyPage() {
  const [siteId, setSiteId] = useListScope('siteId');
  const [selected, setSelected] = useState<CmsVocabulary>();
  const models = useAllCmsModels(siteId);
  const page = useListPage({
    urlKey: 'list',
    contract: cmsVocabularyContract,
    useList: useCmsVocabularyList,
    params: { siteId: siteId ?? 0 },
    enabled: siteId !== undefined,
    table: { empty: '暂无受控词表' },
  });
  const save = useSaveCmsVocabulary();
  const remove = useDeleteCmsVocabularies();
  const modal = useEditModal<CmsVocabulary, Partial<CreateCmsVocabularyInput>>({
    entityName: '词表',
    save,
    defaults: { status: 'enabled', required: false, maxSelections: 10, modelIds: [] },
    labelWidth: 110,
    toValues: (row) => ({ ...row, description: row.description ?? undefined }),
    beforeSave: (values, { isEdit }) => ({ ...values, ...(!isEdit ? { siteId } : {}) }),
  });
  const operationColumn = useCrudOperationColumn<CmsVocabulary>({
    permissions: { edit: 'cms:taxonomy:manage', remove: 'cms:taxonomy:manage' },
    edit: modal,
    remove,
    label: (row) => row.name,
    width: 200,
    desktopInlineKeys: ['terms', 'edit'],
    extra: (row) => [{ key: 'terms', label: '词条', onClick: () => setSelected(row) }],
  });
  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={
          <>
            <CmsSiteSelect
              value={siteId}
              onChange={(value) => {
                setSiteId(value);
                page.setPage(1);
              }}
            />
            <KeywordInput placeholder="搜索词表名称 / 编码" {...page.bindKeyword('keyword')} />
          </>
        }
        onSearch={page.toolbarProps.onSearch}
        onReset={page.toolbarProps.onReset}
        create={<CreateButton permission="cms:taxonomy:manage" onClick={modal.openCreate} />}
      />
      <ConfigurableTable<CmsVocabulary>
        {...page.tableProps}
        columns={[
          { title: '词表', dataIndex: 'name', minWidth: 160 },
          { title: '编码', dataIndex: 'code', width: 260, render: renderEllipsis },
          { title: '发布必选', dataIndex: 'required', width: 100, render: (value) => (value ? '是' : '否') },
          { title: '最多选择', dataIndex: 'maxSelections', width: 100 },
          {
            title: '状态',
            dataIndex: 'status',
            width: 100,
            render: (value) => (value === 'enabled' ? '启用' : '停用'),
          },
          operationColumn,
        ]}
      />
      <EditFormModal modal={modal} width={640}>
        <Form.Input field="name" label="词表名称" rules={[{ required: true }]} />
        <Form.Input field="code" label="编码" rules={[{ required: true }]} placeholder="如 region、industry" />
        <Form.TextArea field="description" label="用途说明" />
        <Form.Select
          field="modelIds"
          label="适用内容模型"
          multiple
          optionList={(models.data ?? []).map((model) => ({ value: model.id, label: model.name }))}
          extraText="留空适用于所有模型"
          style={{ width: '100%' }}
          maxTagCount={3}
          showRestTagsPopover
        />
        <Form.Switch field="required" label="发布必须选择" />
        <Form.InputNumber field="maxSelections" label="最多选择词条" min={1} max={100} style={{ width: '100%' }} />
        <Form.Select
          field="status"
          label="状态"
          optionList={[
            { value: 'enabled', label: '启用' },
            { value: 'disabled', label: '停用' },
          ]}
          style={{ width: '100%' }}
        />
      </EditFormModal>
      <SideSheet
        title={selected ? `${selected.name} · 分类词条` : '分类词条'}
        visible={!!selected}
        onCancel={() => setSelected(undefined)}
        width="min(1100px, 95vw)"
        footer={<Button onClick={() => setSelected(undefined)}>关闭</Button>}
      >
        {selected ? <TagsPage key={selected.id} vocabulary={selected} /> : null}
      </SideSheet>
    </div>
  );
}
