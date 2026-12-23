import { useListScope } from '@/lib/page-search';
import { useAllCmsCollections } from '@/hooks/queries/cms-content-collections';
/** 页面搭建：区块 JSON 装配（P3 Batch6）——列表 + 区块搭建器 SideSheet */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  Banner,
  Checkbox,
  Button,
  Dropdown,
  Form,
  Input,
  Select,
  SideSheet,
  Tag,
  Toast,
  Typography,
  Empty,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import {
  Copy,
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  Pencil,
  ChevronDown,
  GripVertical,
  LockKeyhole,
  ShieldCheck,
} from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import AppModal from '@/components/AppModal';
import { usePermission } from '@/hooks/usePermission';
import { formRemountKey } from '@/hooks/useEditModal';
import {
  useCmsSiteList,
  useCmsPageList,
  useSaveCmsPage,
  useDeleteCmsPages,
  useCmsChannelTree,
  cmsPageKeys,
  useCmsPageDetail,
  useCmsPageBlockAcls,
  useSetCmsPageBlockAcls,
  useCmsTagList,
} from '@/hooks/queries/cms';
import { useAllRoles } from '@/hooks/queries/roles';
import { toUserOptions, useAllUsers } from '@/hooks/queries/users';
import {
  CMS_PAGE_BLOCK_AUDIENCE_LABELS,
  CMS_PAGE_BLOCK_TYPES,
  cmsCustomPagePath,
  CMS_PAGE_BLOCK_AUDIENCE_OPTIONS,
} from '@zenith/shared/cms';
import type { CmsChannel, CmsPage, CmsPageBlock, CmsPageBlockAudience, CmsPageBlockType } from '@zenith/shared/cms';
import { CmsSiteSelect } from './CmsSiteSelect';
import CmsWorkbenchPreview from './CmsWorkbenchPreview';
import CmsConfigurationNotice from './CmsConfigurationNotice';
import { formatDateTimeForApi } from '@/utils/date';
import { useCmsWidgetRenderers, usePublishedCmsWidgets } from '@/hooks/queries/cms-widgets';
import { CreateButton } from '@/components/toolbar-controls';
import { KeywordInput } from '@/components/search-filters';
import { dateTimeColumn, enabledStatusColumn, overflowTagColumn, renderCodeEllipsis } from '@/utils/table-columns';
import { abortSubmit } from '@/lib/abort-submit';
import { mapTree, randomUUID } from '@zenith/shared/core';
import type { TreeNodeData } from '@douyinfe/semi-ui/lib/es/tree/interface';
import { deleteAction, ListSearchToolbar } from '@/components/list-page';
import ModalFooter from '@/components/ModalFooter';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';
import { useListPage } from '@/hooks/useListPage';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import CmsPageBlockFields from './CmsPageBlockFields';
import CmsPagePresetLibrary from './CmsPagePresetLibrary';
import { useNavigate } from '@tanstack/react-router';
import { useCmsPageQuality } from '@/hooks/queries/cms-pages';
import { inspectCmsPageBlocks, cmsPageImageDefaults } from '@zenith/shared/cms';

/** 区块按栏目标识引用栏目：value 用 code，站点复制/重建后配置无需重配 */
function channelsToSelectTree(nodes: CmsChannel[]): TreeNodeData[] {
  return mapTree<CmsChannel, TreeNodeData>(nodes, (n) => ({ key: n.code, value: n.code, label: n.name }));
}

function newBlockId(): string {
  return `b${randomUUID().replaceAll('-', '').slice(0, 12)}`;
}

function displayText(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
}

const BLOCK_TYPE_LABEL = Object.fromEntries(CMS_PAGE_BLOCK_TYPES.map((t) => [t.value, t.label]));

/** 「区块构成」列内容宽度 = 列宽 240 − 单元格左右 padding 32 */
const BLOCK_TAG_CONTENT_WIDTH = 208;
interface SearchParams {
  keyword: string;
}
const defaultSearchParams: SearchParams = { keyword: '' };

/** 区块摘要（列表卡片展示用） */
function blockSummary(block: CmsPageBlock): string {
  const p = block.props;
  switch (block.type) {
    case 'hero':
      return displayText(p.title);
    case 'richtext':
      return displayText(p.html)
        .replace(/<[^>]*>/g, '')
        .slice(0, 40);
    case 'image':
      return displayText(p.imageAlt, p.imageDecorative ? '装饰图片' : '图片内容');
    case 'content-list': {
      const count = typeof p.count === 'number' && p.count > 0 ? p.count : 5;
      return `${displayText(p.title)}（${displayText(p.mode, 'latest')} × ${count}）`;
    }
    case 'columns':
      return `${Array.isArray(p.items) ? p.items.length : 0} 列`;
    case 'widget-ref':
      return `页面部件 #${displayText(p.widgetId, '未选择')} · ${displayText(p.rendererKey, 'list-sidebar')}`;
    default:
      return '';
  }
}

export default function PagesPage() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [siteId, setSiteId] = useListScope('siteId');
  const { resetPage, bindKeyword, handleSearch, handleReset, tableProps } = useListPage({
    urlKey: 'list',
    defaults: defaultSearchParams,
    listKey: cmsPageKeys.lists,
    useList: useCmsPageList,
    toQuery: (s) => ({ keyword: s.keyword }),
    params: { siteId },
  });

  const { data: sitesPage } = useCmsSiteList({ page: 1, pageSize: 100 });
  const collectionsQuery = useAllCmsCollections(siteId);
  const treeQuery = useCmsChannelTree(siteId);
  const tagOptionsQuery = useCmsTagList({ page: 1, pageSize: 200, siteId: siteId ?? 0 }, siteId !== undefined);
  const saveMutation = useSaveCmsPage();
  const deleteMutation = useDeleteCmsPages();

  // 搭建器状态
  //
  // 本页刻意**不**用 useEditModal：它是搭建器工作区而非 CRUD 编辑弹窗，
  // 保存后的行为是分叉的（编辑留在原地刷新预览、新增才关闭），
  // 与该 hook「保存后必须关闭」的契约冲突；载荷也非标准
  // （siteId 仅新增注入、无 cms:page:update 权限时裁掉 base 字段）。
  // 但「详情到达必须重挂载表单」这条契约同样适用，故 key 直接复用 formRemountKey。
  const [builderVisible, setBuilderVisible] = useState(false);
  const [editingPage, setEditingPage] = useState<CmsPage | null>(null);
  const [linkedPageId, setLinkedPageId] = useState<number>();
  const [locateBlockId, setLocateBlockId] = useState<string>();
  const [selectedBlockIds, setSelectedBlockIds] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const baseTouched = useRef(false);
  const editSequence = useRef(0);
  const markDirty = () => {
    editSequence.current++;
    setDirty(true);
  };
  const [formSeed, setFormSeed] = useState<CmsPage | null>(null);
  useListDeepLink(['page', 'block'], (picked) => {
    const id = Number(picked.page);
    if (Number.isSafeInteger(id) && id > 0) {
      baseTouched.current = false;
      setDirty(false);
      setSelectedBlockIds([]);
      setLinkedPageId(id);
      setLocateBlockId(picked.block);
    }
  });
  const [blocks, setBlocksState] = useState<CmsPageBlock[]>([]);
  const setBlocks: Dispatch<SetStateAction<CmsPageBlock[]>> = (next) => {
    markDirty();
    setBlocksState(next);
  };
  const detailQuery = useCmsPageDetail(linkedPageId ?? editingPage?.id);
  const editablePage = detailQuery.data ?? editingPage;
  const quality = useCmsPageQuality(editingPage?.id, builderVisible && !dirty);
  // useEditModal 例外：搭建器工作区表单（理由见上方注释），key 用 formRemountKey 跟随详情重挂载
  const baseFormApi = useRef<FormApi | null>(null);
  const [blockModal, setBlockModal] = useState<{ block: CmsPageBlock; index: number } | null>(null);
  // useEditModal 例外：区块参数只回写本地 blocks 草稿、随页面一并保存，不是独立实体的新增 / 编辑
  const blockFormApi = useRef<FormApi | null>(null);
  // 拖拽排序 + 内嵌预览
  const dragIndexRef = useRef<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [previewPage, setPreviewPage] = useState<CmsPage>();
  const [aclBlock, setAclBlock] = useState<CmsPageBlock | null>(null);
  const [aclUserIds, setAclUserIds] = useState<number[]>([]);
  const [aclRoleIds, setAclRoleIds] = useState<number[]>([]);
  const aclQuery = useCmsPageBlockAcls(editingPage?.id, !!aclBlock);
  const setAclMutation = useSetCmsPageBlockAcls();
  const usersQuery = useAllUsers({ enabled: !!aclBlock });
  const rolesQuery = useAllRoles({ enabled: !!aclBlock });
  const widgetOptionsQuery = usePublishedCmsWidgets(siteId, builderVisible);
  const widgetRenderersQuery = useCmsWidgetRenderers(siteId, 'manual-list', builderVisible);
  const canEditPage = hasPermission('cms:page:update');

  useEffect(() => {
    if (!linkedPageId || detailQuery.data?.id !== linkedPageId) return;
    setSiteId(detailQuery.data.siteId);
    setEditingPage(detailQuery.data);
    setBuilderVisible(true);
    setLinkedPageId(undefined);
  }, [linkedPageId, detailQuery.data]);

  useEffect(() => {
    if (builderVisible && !dirty) {
      setBlocksState(editablePage?.blocks ?? []);
      setFormSeed(editablePage ?? null);
    }
  }, [builderVisible, editablePage, dirty]);
  useEffect(() => {
    if (!builderVisible || !locateBlockId || !blocks.length) return;
    const index = blocks.findIndex((block) => block.id === locateBlockId);
    if (index < 0) return;
    const block = blocks[index];
    setSelectedBlockIds([block.id]);
    setLocateBlockId(undefined);
    if (block.canManage !== false) setBlockModal({ block, index });
    else Toast.warning('该区块当前不可编辑，请确认最新权限');
  }, [builderVisible, locateBlockId, blocks]);

  useEffect(() => {
    if (!aclBlock) return;
    const grants = (aclQuery.data ?? []).filter((grant) => grant.blockId === aclBlock.id);
    setAclUserIds(grants.filter((grant) => grant.subjectType === 'user').map((grant) => grant.subjectId));
    setAclRoleIds(grants.filter((grant) => grant.subjectType === 'role').map((grant) => grant.subjectId));
  }, [aclBlock, aclQuery.data]);

  function openBuilder(record: CmsPage | null) {
    baseTouched.current = false;
    setDirty(false);
    setSelectedBlockIds([]);
    setBlocksState(record?.blocks ?? []);
    setFormSeed(record);
    setEditingPage(record);
    setBuilderVisible(true);
  }

  function addBlock(type: CmsPageBlockType) {
    const defaults: Record<CmsPageBlockType, Record<string, unknown>> = {
      hero: {
        ...cmsPageImageDefaults('hero'),
        title: '标题文案',
        subtitle: '',
        image: '',
        buttonText: '',
        buttonUrl: '',
      },
      richtext: { html: '' },
      image: { ...cmsPageImageDefaults('image'), src: '', imageAlt: '', linkUrl: '' },
      'content-list': { title: '最新内容', mode: 'latest', count: 5 },
      columns: {
        items: [
          { title: '特性一', description: '' },
          { title: '特性二', description: '' },
          { title: '特性三', description: '' },
        ],
      },
      'widget-ref': { widgetId: undefined, rendererKey: 'list-sidebar', styleProps: {} },
    };
    setBlocks((prev) => [
      ...prev,
      {
        id: newBlockId(),
        type,
        props: defaults[type],
        displayCondition: { audience: 'always' },
        canManage: true,
        aclConfigured: false,
        disabledReason: null,
      },
    ]);
  }

  function moveBlock(index: number, dir: -1 | 1) {
    setBlocks((prev) => {
      if (!prev.every((block) => block.canManage !== false) || prev[index]?.canManage === false) return prev;
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  /** 原生 HTML5 拖拽排序：把 from 位置的区块移动到 to 位置 */
  function reorderBlock(from: number, to: number) {
    if (from === to) return;
    setBlocks((prev) => {
      if (!prev.every((block) => block.canManage !== false)) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function removeBlock(index: number) {
    setBlocks((prev) => (prev[index]?.canManage === false ? prev : prev.filter((_, i) => i !== index)));
  }

  async function handleBlockModalOk() {
    if (!blockModal) return;
    const values = (await blockFormApi.current?.validate().catch(() => null)) ?? null;
    if (!values) abortSubmit('validation');
    const { displayAudience, displayStartAt, displayEndAt, ...props } = values as Record<string, unknown>;
    const startAt =
      displayStartAt instanceof Date
        ? formatDateTimeForApi(displayStartAt)
        : typeof displayStartAt === 'string'
          ? displayStartAt
          : null;
    const endAt =
      displayEndAt instanceof Date
        ? formatDateTimeForApi(displayEndAt)
        : typeof displayEndAt === 'string'
          ? displayEndAt
          : null;
    setBlocks((prev) =>
      prev.map((block, index) =>
        index === blockModal.index
          ? {
              ...block,
              props,
              displayCondition: {
                audience: (displayAudience as CmsPageBlockAudience | undefined) ?? 'always',
                ...(startAt ? { startAt } : {}),
                ...(endAt ? { endAt } : {}),
              },
            }
          : block,
      ),
    );
    setBlockModal(null);
  }

  async function handleSavePage(previewAfterSave = false) {
    let base: Record<string, unknown>;
    try {
      base = (await baseFormApi.current?.validate()) ?? {};
    } catch {
      return;
    }
    const savingSequence = editSequence.current;
    const saved = await saveMutation.mutateAsync({
      id: editingPage?.id,
      values: {
        ...(editingPage ? {} : { siteId }),
        ...(editingPage && !canEditPage ? {} : base),
        blocks: blocks.map(({ id, type, props, displayCondition, presetSource }) => ({
          id,
          type,
          props,
          displayCondition,
          presetSource,
        })),
      },
    });
    if (savingSequence === editSequence.current) {
      baseTouched.current = false;
      setDirty(false);
      setBlocksState(saved.blocks);
      setFormSeed(saved);
    }
    Toast.success('已保存，待发布');
    if (previewAfterSave) setPreviewPage(saved);
    if (!editingPage) {
      setEditingPage(saved);
    }
  }

  function copyBlock(index: number) {
    const original = blocks[index];
    if (!canEditPage || original.canManage === false || blocks.length >= 50) return;
    const { presetSource: _source, ...copy } = structuredClone(original);
    const id = newBlockId();
    setBlocks((previous) => [
      ...previous.slice(0, index + 1),
      { ...copy, id, canManage: true, aclConfigured: false },
      ...previous.slice(index + 1),
    ]);
    setSelectedBlockIds([id]);
  }
  function applyPreset(next: CmsPageBlock[], mode: 'append' | 'replace-selected', replaceIds?: string[]) {
    if (!canEditPage) return;
    const ids = new Set(replaceIds ?? selectedBlockIds);
    if (
      mode === 'replace-selected' &&
      (!ids.size || blocks.some((block) => ids.has(block.id) && block.canManage === false))
    ) {
      Toast.warning('请先选择可编辑的区块');
      return;
    }
    const items = next.map((block) => ({ ...block, canManage: true, aclConfigured: false, disabledReason: null }));
    const first = mode === 'append' ? blocks.length : blocks.findIndex((block) => ids.has(block.id));
    if (
      first < 0 ||
      blocks.length - (mode === 'append' ? 0 : blocks.filter((block) => ids.has(block.id)).length) + items.length > 50
    ) {
      Toast.warning('替换范围无效或区块总数超过50');
      return;
    }
    const retained = mode === 'append' ? blocks : blocks.filter((block) => !ids.has(block.id));
    setBlocks([...retained.slice(0, first), ...items, ...retained.slice(first)]);
    setSelectedBlockIds(items.map((block) => block.id));
  }
  const issues = dirty ? inspectCmsPageBlocks(blocks) : (quality.data?.issues ?? inspectCmsPageBlocks(blocks));
  const currentSite = (sitesPage?.list ?? []).find((s) => s.id === siteId);

  const columns: ColumnProps<CmsPage>[] = [
    {
      title: '页面名称',
      dataIndex: 'name',
      minWidth: 180,
      render: (v: string, record) => (
        <span>
          {record.isHome ? (
            <Tag size="small" color="green" style={{ marginRight: 4 }}>
              首页
            </Tag>
          ) : null}
          {v}
        </span>
      ),
    },
    {
      title: '访问路径',
      dataIndex: 'slug',
      width: 240,
      render: (_v: string, record: CmsPage) => renderCodeEllipsis(cmsCustomPagePath(record)),
    },
    { title: '区块数', width: 80, render: (_: unknown, r) => r.blocks.length },
    {
      title: '渲染策略',
      width: 110,
      render: (_: unknown, record) =>
        record.requiresDynamic ? (
          <Tag size="small" color="orange">
            动态受众
          </Tag>
        ) : (
          <Tag size="small">可静态化</Tag>
        ),
    },
    overflowTagColumn<CmsPage>({
      title: '区块构成',
      dataIndex: 'blocks',
      width: 240,
      contentWidth: BLOCK_TAG_CONTENT_WIDTH,
      getItems: (_blocks, record) =>
        [...new Set(record.blocks.map((block) => block.type))].map((type) => ({
          key: type,
          label: BLOCK_TYPE_LABEL[type] ?? type,
        })),
      tagSize: 'small',
      popoverWidth: 240,
      empty: null,
    }),
    dateTimeColumn('更新时间', 'updatedAt'),
    enabledStatusColumn(),
    createOperationColumn<CmsPage>({
      width: 180,
      desktopInlineKeys: ['builder', 'preview'],
      actions: (record) => [
        ...(canEditPage || record.blocks.some((block) => block.canManage)
          ? [
              {
                key: 'builder',
                label: '搭建',
                onClick: () => openBuilder(record),
              },
            ]
          : []),
        ...(currentSite
          ? [
              {
                key: 'preview',
                label: '预览',
                onClick: () => {
                  setPreviewPage(record);
                },
              },
            ]
          : []),
        deleteAction({
          hidden: !hasPermission('cms:page:delete'),
          title: `删除页面「${record.name}」？`,
          content: '删除将加入配置草稿，发布后更新线上页面',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  const editingBlockType = blockModal?.block.type;
  const allBlocksManageable = blocks.every((block) => block.canManage !== false);

  /** 区块编辑容器按类型分档：富文本（320 高编辑器）、主横幅/单图（多组图片预览与编辑器）、多列卡片（纵向增长的嵌套列表）用全高抽屉；内容列表用 720 弹窗，部件引用保持 560 */
  const useBlockSheet =
    editingBlockType === 'richtext' ||
    editingBlockType === 'columns' ||
    editingBlockType === 'image' ||
    editingBlockType === 'hero';
  const blockSheetWidth = editingBlockType === 'richtext' ? 780 : editingBlockType === 'columns' ? 680 : 720;
  const blockModalWidth = editingBlockType === 'content-list' ? 720 : 560;
  const blockTitle = blockModal ? `编辑区块：${BLOCK_TYPE_LABEL[blockModal.block.type]}` : '编辑区块';

  const blockForm = blockModal ? (
    <Form
      key={blockModal.block.id}
      getFormApi={(api) => {
        blockFormApi.current = api;
      }}
      allowEmpty
      labelPosition="left"
      labelWidth={110}
      initValues={{
        ...blockModal.block.props,
        displayAudience: blockModal.block.displayCondition?.audience ?? 'always',
        displayStartAt: blockModal.block.displayCondition?.startAt ?? undefined,
        displayEndAt: blockModal.block.displayCondition?.endAt ?? undefined,
      }}
    >
      <Form.Select
        field="displayAudience"
        label="展示受众"
        style={{ width: '100%' }}
        optionList={CMS_PAGE_BLOCK_AUDIENCE_OPTIONS}
        extraText="指定受众后由服务端动态渲染。仅有效 VIP 会员可查看 VIP 区块，区块链接指向的独立资源遵循各自的访问权限。"
      />
      <Form.DatePicker
        field="displayStartAt"
        label="展示开始"
        type="dateTime"
        style={{ width: '100%' }}
        placeholder="不限制"
      />
      <Form.DatePicker
        field="displayEndAt"
        label="展示结束"
        type="dateTime"
        style={{ width: '100%' }}
        placeholder="不限制"
      />
      {editingBlockType === 'hero' || editingBlockType === 'richtext' || editingBlockType === 'image' ? (
        <CmsPageBlockFields type={editingBlockType} siteId={siteId} />
      ) : null}
      {editingBlockType === 'content-list' ? (
        <>
          <Form.Input field="title" label="标题" />
          <Form.Select
            field="collectionId"
            label="内容集合"
            showClear
            optionList={(collectionsQuery.data ?? []).map((row) => ({ value: row.id, label: row.name }))}
            extraText="选择集合后统一使用集合的筛选和排序，条数作为展示上限"
          />
          <Form.TreeSelect
            field="channelCode"
            label="栏目"
            style={{ width: '100%' }}
            showClear
            treeData={channelsToSelectTree(treeQuery.data ?? [])}
            placeholder="留空取全站"
          />
          <Form.Select
            field="tagSlug"
            label="标签聚合"
            style={{ width: '100%' }}
            showClear
            filter
            placeholder="选择后跨栏目聚合该标签内容（优先于栏目）"
            loading={tagOptionsQuery.isFetching}
            optionList={(tagOptionsQuery.data?.list ?? []).map((t) => ({
              value: t.slug,
              label: `${t.name}（${t.contentCount}）`,
            }))}
          />
          <Form.Select
            field="mode"
            label="取数模式"
            style={{ width: '100%' }}
            optionList={[
              { value: 'latest', label: '最新发布' },
              { value: 'recommend', label: '推荐' },
              { value: 'hot', label: '热门' },
            ]}
          />
          <Form.InputNumber field="count" label="条数" min={1} max={20} style={{ width: '100%' }} />
        </>
      ) : null}
      {editingBlockType === 'columns' ? (
        <Form.Slot label="列卡片">
          <ColumnsEditor
            formApi={blockFormApi}
            initItems={(blockModal.block.props.items as { title?: string; description?: string }[]) ?? []}
          />
        </Form.Slot>
      ) : null}
      {editingBlockType === 'widget-ref' ? (
        <>
          <Form.Select
            field="widgetId"
            label="页面部件"
            filter
            loading={widgetOptionsQuery.isFetching}
            optionList={(widgetOptionsQuery.data ?? []).map((widget) => ({
              value: widget.id,
              label: `${widget.name}（${widget.code}）`,
            }))}
            rules={[{ required: true, message: '请选择已发布页面部件' }]}
            style={{ width: '100%' }}
          />
          <Form.Select
            field="rendererKey"
            label="展示模板"
            optionList={(widgetRenderersQuery.data ?? []).map((renderer) => ({
              value: renderer.key,
              label: renderer.label,
            }))}
            rules={[{ required: true, message: '请选择展示模板' }]}
            style={{ width: '100%' }}
          />
        </>
      ) : null}
    </Form>
  ) : null;

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={
          <>
            <CmsSiteSelect
              value={siteId}
              onChange={(v) => {
                setSiteId(v);
                resetPage();
              }}
            />
            <KeywordInput placeholder="页面名称 / slug" {...bindKeyword('keyword')} width={200} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        create={<CreateButton permission="cms:page:create" onClick={() => openBuilder(null)} />}
      />

      <ConfigurableTable<CmsPage> columns={columns} {...tableProps} />

      {/* 搭建器 */}
      <SideSheet
        title={editingPage ? `搭建：${editingPage.name}` : '新增页面'}
        visible={builderVisible}
        onCancel={() => setBuilderVisible(false)}
        width={680}
        footer={
          <ModalFooter
            onCancel={() => setBuilderVisible(false)}
            onOk={() => handleSavePage()}
            okText="保存"
            loading={saveMutation.isPending}
          />
        }
      >
        <Form
          key={formRemountKey(formSeed?.id, formSeed)}
          onPointerDownCapture={() => {
            baseTouched.current = true;
          }}
          onKeyDownCapture={() => {
            baseTouched.current = true;
          }}
          onValueChange={() => {
            if (baseTouched.current) markDirty();
          }}
          getFormApi={(api) => {
            baseFormApi.current = api;
          }}
          allowEmpty
          labelPosition="left"
          labelWidth={110}
          initValues={
            formSeed
              ? {
                  name: formSeed.name,
                  slug: formSeed.slug,
                  path: formSeed.path ?? '',
                  isHome: formSeed.isHome,
                  status: formSeed.status,
                  seoTitle: formSeed.seoTitle ?? '',
                  seoKeywords: formSeed.seoKeywords ?? '',
                  seoDescription: formSeed.seoDescription ?? '',
                }
              : { isHome: false, status: 'enabled' }
          }
        >
          <Form.Input
            field="name"
            label="页面名称"
            disabled={!canEditPage}
            rules={[{ required: true, message: '请输入页面名称' }]}
          />
          <Form.Input
            field="slug"
            label="路径 slug"
            placeholder="小写字母/数字/中划线，访问 /p/{slug}/"
            disabled={!canEditPage}
            rules={[
              { required: true, message: '请输入 slug' },
              { pattern: /^[a-z0-9-]+$/, message: '仅小写字母/数字/中划线' },
            ]}
          />
          <Form.Input
            field="path"
            label="自定义路径"
            placeholder="如 about 或 about.html，留空则用 /p/{slug}/"
            disabled={!canEditPage}
            extraText="支持多级分段（如 zh/about）；不能与栏目路径或系统保留段冲突"
          />
          <Form.Switch
            field="isHome"
            label="接管首页"
            disabled={!canEditPage}
            extraText="启用后站点首页渲染此页面（每站点一个）"
          />
          <FormStatusRadioGroup disabled={!canEditPage} />
          <Form.Input field="seoTitle" label="SEO 标题" disabled={!canEditPage} />
          <Form.Input field="seoKeywords" label="SEO 关键词" disabled={!canEditPage} />
          <Form.TextArea field="seoDescription" label="SEO 描述" rows={2} disabled={!canEditPage} />
        </Form>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '18px 0 10px' }}>
          <Typography.Title heading={6} style={{ margin: 0 }}>
            区块（{blocks.length}）
          </Typography.Title>
          {canEditPage ? (
            <Dropdown
              trigger="click"
              render={
                <Dropdown.Menu>
                  {CMS_PAGE_BLOCK_TYPES.map((t) => (
                    <Dropdown.Item key={t.value} onClick={() => addBlock(t.value)}>
                      {t.label}
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              }
            >
              <Button icon={<ChevronDown size={14} />} iconPosition="right" size="small">
                添加区块
              </Button>
            </Dropdown>
          ) : null}
        </div>

        {/* 状态 Tag 独占一行：行内容器紧跟其后，行内容器无上边距时两者会粘连 */}
        <div style={{ marginBottom: 12 }}>
          <Tag color={dirty || !editingPage ? 'orange' : 'green'}>
            {!editingPage ? '新页面尚未保存' : dirty ? '尚有未保存修改' : '当前编辑内容已保存'}
          </Tag>
        </div>
        <CmsPagePresetLibrary
          siteId={siteId}
          blocks={blocks}
          selectedBlockIds={selectedBlockIds}
          onApply={applyPreset}
          disabled={!canEditPage}
        />
        {/* 新建未保存时内容检查与上线状态都是噪音（空区块是必然状态）：保存后 editingPage 有值再展示 */}
        {editingPage && issues.length ? (
          <Banner
            type="warning"
            style={{ marginBlock: 12 }}
            description={
              <>
                <Typography.Text>
                  内容检查：{issues.length} 项待处理（{dirty ? '当前工作稿，保存后可检查引用目标' : '已保存页面'}）
                </Typography.Text>
                {issues.map((issue, index) => (
                  <div key={`${issue.blockId}:${issue.rule}:${index}`}>
                    <Button
                      theme="borderless"
                      type={issue.severity === 'error' ? 'danger' : 'warning'}
                      onClick={() => setLocateBlockId(issue.blockId)}
                    >
                      {issue.message}
                    </Button>
                  </div>
                ))}
              </>
            }
          />
        ) : null}
        {blocks.length === 0 ? (
          <Empty title="尚无区块" description="点击「添加区块」开始搭建页面" style={{ padding: 24 }} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {blocks.map((block, index) => (
              <div
                key={block.id}
                draggable={allBlocksManageable && block.canManage !== false}
                onDragStart={(e) => {
                  dragIndexRef.current = index;
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverIndex !== index) setDragOverIndex(index);
                }}
                onDragLeave={() => setDragOverIndex((cur) => (cur === index ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIndexRef.current !== null) reorderBlock(dragIndexRef.current, index);
                  dragIndexRef.current = null;
                  setDragOverIndex(null);
                }}
                onDragEnd={() => {
                  dragIndexRef.current = null;
                  setDragOverIndex(null);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  border:
                    dragOverIndex === index
                      ? '1px dashed var(--semi-color-primary)'
                      : '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  padding: '10px 14px',
                  cursor: allBlocksManageable && block.canManage !== false ? 'grab' : 'default',
                  background: dragOverIndex === index ? 'var(--semi-color-primary-light-default)' : undefined,
                }}
              >
                <Checkbox
                  aria-label={`选择区块 ${index + 1}`}
                  checked={selectedBlockIds.includes(block.id)}
                  disabled={block.canManage === false}
                  onChange={(event) =>
                    setSelectedBlockIds((ids) =>
                      event.target.checked ? [...ids, block.id] : ids.filter((id) => id !== block.id),
                    )
                  }
                />
                <GripVertical size={14} color="var(--semi-color-text-3)" />
                <Tag size="small">{BLOCK_TYPE_LABEL[block.type] ?? block.type}</Tag>
                {block.canManage === false ? (
                  <span title={block.disabledReason ?? '当前区块只读'}>
                    <Tag size="small" color="orange">
                      <LockKeyhole size={12} style={{ marginRight: 4, verticalAlign: 'text-bottom' }} />
                      只读
                    </Tag>
                  </span>
                ) : null}
                {block.displayCondition?.audience && block.displayCondition.audience !== 'always' ? (
                  <Tag size="small" color="blue">
                    {CMS_PAGE_BLOCK_AUDIENCE_LABELS[block.displayCondition.audience]}
                  </Tag>
                ) : null}
                <Typography.Text
                  ellipsis={{ showTooltip: true }}
                  style={{ flex: 1, fontSize: 13, color: 'var(--semi-color-text-2)' }}
                >
                  {blockSummary(block) || '（未配置）'}
                </Typography.Text>
                <Button
                  aria-label="上移区块"
                  title={!allBlocksManageable ? '页面含只读区块，禁止重排' : undefined}
                  size="small"
                  theme="borderless"
                  icon={<ArrowUp size={13} />}
                  disabled={!allBlocksManageable || block.canManage === false || index === 0}
                  onClick={() => moveBlock(index, -1)}
                />
                <Button
                  aria-label="下移区块"
                  title={!allBlocksManageable ? '页面含只读区块，禁止重排' : undefined}
                  size="small"
                  theme="borderless"
                  icon={<ArrowDown size={13} />}
                  disabled={!allBlocksManageable || block.canManage === false || index === blocks.length - 1}
                  onClick={() => moveBlock(index, 1)}
                />
                <Button
                  aria-label="复制区块"
                  size="small"
                  theme="borderless"
                  icon={<Copy size={13} />}
                  disabled={!canEditPage || block.canManage === false || blocks.length >= 50}
                  onClick={() => copyBlock(index)}
                />
                <Button
                  aria-label="编辑区块"
                  title={block.disabledReason ?? undefined}
                  size="small"
                  theme="borderless"
                  icon={<Pencil size={13} />}
                  disabled={block.canManage === false}
                  onClick={() => setBlockModal({ block, index })}
                />
                {hasPermission('cms:page:acl') && editingPage ? (
                  <Button
                    aria-label="设置区块权限"
                    size="small"
                    theme="borderless"
                    icon={<ShieldCheck size={13} />}
                    onClick={() => setAclBlock(block)}
                  />
                ) : null}
                <Button
                  aria-label="删除区块"
                  title={block.disabledReason ?? undefined}
                  size="small"
                  theme="borderless"
                  type="danger"
                  icon={<Trash2 size={13} />}
                  disabled={block.canManage === false}
                  onClick={() => removeBlock(index)}
                />
              </div>
            ))}
          </div>
        )}

        {editingPage ? <CmsConfigurationNotice siteId={siteId} kind="page" objectId={editingPage?.id} /> : null}
        <Button loading={saveMutation.isPending} onClick={() => void handleSavePage(true)}>
          保存后预览工作稿
        </Button>
      </SideSheet>

      <CmsWorkbenchPreview
        visible={!!previewPage}
        onClose={() => setPreviewPage(undefined)}
        siteId={siteId}
        initialPath={previewPage?.isHome ? '/' : previewPage ? `/${cmsCustomPagePath(previewPage)}` : '/'}
        selection={{ pageIds: previewPage ? [previewPage.id] : [] }}
        onLocate={(target) => {
          const page = previewPage;
          setPreviewPage(undefined);
          if (target.kind === 'page' && page?.id === target.id) {
            if (!builderVisible || editingPage?.id !== page.id) openBuilder(page);
            setLocateBlockId(target.blockId ?? undefined);
          } else void navigate({ href: target.href });
        }}
      />
      {/* 区块属性编辑：容器按类型分档（见 useBlockSheet / blockModalWidth），表单共用 blockForm */}
      {blockModal ? (
        useBlockSheet ? (
          <SideSheet
            title={blockTitle}
            visible
            onCancel={() => setBlockModal(null)}
            width={blockSheetWidth}
            footer={
              <ModalFooter onCancel={() => setBlockModal(null)} onOk={() => handleBlockModalOk()} okText="确定" />
            }
          >
            {blockForm}
          </SideSheet>
        ) : (
          <AppModal
            title={blockTitle}
            visible
            onOk={handleBlockModalOk}
            onCancel={() => setBlockModal(null)}
            width={blockModalWidth}
            closeOnEsc
          >
            {blockForm}
          </AppModal>
        )
      ) : null}

      <SideSheet
        title={aclBlock ? `区块权限：${BLOCK_TYPE_LABEL[aclBlock.type]}` : '区块权限'}
        visible={!!aclBlock}
        onCancel={() => setAclBlock(null)}
        width={480}
        footer={
          <ModalFooter
            onCancel={() => setAclBlock(null)}
            okText="保存"
            loading={setAclMutation.isPending}
            onOk={async () => {
              if (!editingPage || !aclBlock) return;
              await setAclMutation.mutateAsync({
                params: { id: editingPage.id },
                body: {
                  blockIds: [aclBlock.id],
                  grants: [
                    ...aclUserIds.map((subjectId) => ({ subjectType: 'user' as const, subjectId })),
                    ...aclRoleIds.map((subjectId) => ({ subjectType: 'role' as const, subjectId })),
                  ],
                },
              });
              Toast.success(aclUserIds.length + aclRoleIds.length > 0 ? '区块权限已更新' : '已恢复继承页面编辑权限');
              setAclBlock(null);
            }}
          />
        }
      >
        <Typography.Paragraph type="tertiary">
          未配置授权时继承页面编辑权限；配置任一授权后采用 fail-closed，仅获授权用户/角色及平台超管可管理。
        </Typography.Paragraph>
        <div style={{ marginTop: 12 }}>
          <Form.Slot labelPosition="left" label={{ text: '授权用户', width: 80 }}>
            <Select
              aria-label="授权用户"
              multiple
              value={aclUserIds}
              loading={usersQuery.isFetching || aclQuery.isFetching}
              style={{ width: '100%' }}
              placeholder="选择平台用户"
              optionList={toUserOptions(usersQuery.data ?? [])}
              onChange={(value) => setAclUserIds(value as number[])}
              maxTagCount={2}
              showRestTagsPopover
            />
          </Form.Slot>
          <Form.Slot labelPosition="left" label={{ text: '授权角色', width: 80 }}>
            <Select
              aria-label="授权角色"
              multiple
              value={aclRoleIds}
              loading={rolesQuery.isFetching || aclQuery.isFetching}
              style={{ width: '100%' }}
              placeholder="选择平台角色"
              optionList={(rolesQuery.data ?? []).map((role) => ({ value: role.id, label: role.name }))}
              onChange={(value) => setAclRoleIds(value as number[])}
              maxTagCount={2}
              showRestTagsPopover
            />
          </Form.Slot>
        </div>
      </SideSheet>
    </div>
  );
}

/** 多列卡片编辑（简单受控列表，保存时写回 form.items） */
type ColumnEditorItem = { id: string; title?: string; description?: string };

function newColumnEditorItem(item: Omit<ColumnEditorItem, 'id'> = {}): ColumnEditorItem {
  return { id: randomUUID(), ...item };
}

function ColumnsEditor({
  formApi,
  initItems,
}: Readonly<{ formApi: React.RefObject<FormApi | null>; initItems: { title?: string; description?: string }[] }>) {
  const [items, setItems] = useState<ColumnEditorItem[]>(() =>
    initItems.length > 0 ? initItems.map((item) => newColumnEditorItem(item)) : [newColumnEditorItem()],
  );

  useEffect(() => {
    formApi.current?.setValue(
      'items',
      items.map(({ id: _id, ...item }) => item),
    );
  }, [items, formApi]);

  function update(index: number, key: 'title' | 'description', value: string) {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, [key]: value } : it)));
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {items.map((item, index) => (
        <div key={item.id} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Input
            placeholder="标题"
            value={item.title ?? ''}
            onChange={(v) => update(index, 'title', v)}
            style={{ width: 150 }}
          />
          <Input
            placeholder="描述"
            value={item.description ?? ''}
            onChange={(v) => update(index, 'description', v)}
            style={{ flex: 1 }}
          />
          <Button
            size="small"
            theme="borderless"
            type="danger"
            icon={<Trash2 size={13} />}
            disabled={items.length <= 1}
            onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))}
          />
        </div>
      ))}
      <Button
        size="small"
        icon={<Plus size={13} />}
        onClick={() => setItems((prev) => [...prev, newColumnEditorItem()])}
      >
        添加一列
      </Button>
    </div>
  );
}
