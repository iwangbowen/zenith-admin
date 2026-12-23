import { booleanField, usePageSearchValue } from '@/lib/page-search';
import CmsSiteWorkspace from './sites/CmsSiteWorkspace';
import SiteBlueprintSheet from './sites/SiteBlueprintSheet';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { useCmsSiteDetail } from '@/hooks/queries/cms-sites';
/**
 * 站点管理（/cms/sites，菜单 component: 'cms/SitesPage'——入口路径不可移动）。
 *
 * 本文件是装配层：搜索/树视图状态、表格列定义、各工作流弹窗的开关编排。
 * 六个独立工作流拆分在 ./sites/ 子目录，签名统一 `{ site, onClose }`、
 * 各自持有查询与变更（enabled 由 site 驱动，关闭即停止轮询/请求）：
 * SiteEditSheet（8-tab 编辑）/ SiteUsersModal（授权用户）/ SiteOpenGrantsModal（开放授权）/
 * SiteMoveModal（移动）/ SiteInheritanceSheet（继承配置）/ SiteStaticSheet（静态化）。
 * settings JSONB ⇄ 表单映射的纯函数与单测见 ./sites/site-form-mapping.ts。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, SideSheet, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Upload as UploadIcon, ChevronsDownUp, ChevronsUpDown, ListTree, List as ListIcon } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn, type ResponsiveTableAction } from '@/components/ResponsiveTableActions';
import { CreateButton } from '@/components/toolbar-controls';
import { KeywordInput, StatusSelect } from '@/components/search-filters';
import { EMPTY_PLACEHOLDER, createdAtColumn, renderEllipsis, renderEnabledStatusTag } from '@/utils/table-columns';
import { request } from '@/utils/request';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import { useDictItems } from '@/hooks/useDictItems';
import { useTreeExpansion } from '@/hooks/useTreeExpansion';
import {
  cmsSiteExportUrl,
  cmsSiteKeys,
  useCmsSiteList,
  useCmsSiteTree,
  useDeleteCmsSites,
  useImportCmsSite,
} from '@/hooks/queries/cms';
import { useSubmitCmsSiteGroupPublish } from '@/hooks/queries/cms-stage3';
import { CMS_STATIC_MODE_LABELS } from '@zenith/shared/cms';
import { enumValueOf, USER_STATUSES } from '@zenith/shared/core';
import type { CmsSite } from '@zenith/shared/cms';
import { cmsPreviewUrl } from './CmsSiteSelect';
import SiteEditSheet from './sites/SiteEditSheet';
import SiteUsersModal from './sites/SiteUsersModal';
import SiteOpenGrantsModal from './sites/SiteOpenGrantsModal';
import SiteMoveModal from './sites/SiteMoveModal';
import SiteInheritanceSheet from './sites/SiteInheritanceSheet';
import SiteStaticSheet from './sites/SiteStaticSheet';
import { deleteAction, ListSearchToolbar } from '@/components/list-page';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { useNavigate } from '@tanstack/react-router';
import { useCmsTelemetrySettings } from './stats/CmsTelemetrySettings';

interface SearchParams {
  keyword: string;
  status?: string;
}

const defaultSearchParams: SearchParams = { keyword: '', status: undefined };

const siteTreeView = booleanField(true);

export default function SitesPage() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { items: statusItems } = useDictItems('common_status');

  const { page, pageSize, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<SearchParams>({
      urlKey: 'list',
      defaults: defaultSearchParams,
      // 树视图（默认）与列表视图各有独立 query key：两个都要失效，
      // 否则条件未变化时点「查询」在树视图下不会回源（表现为按钮没反应）
      listKey: cmsSiteKeys.lists,
      extraKeys: [...cmsSiteKeys.hierarchy],
    });
  const [treeView, setTreeView] = usePageSearchValue('tree', siteTreeView);

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    status: enumValueOf(USER_STATUSES, submittedParams.status),
  });
  const listQuery = useCmsSiteList({ page, pageSize, ...filterQuery });
  const list = listQuery.data?.list ?? [];
  const total = listQuery.data?.total ?? 0;
  const treeQuery = useCmsSiteTree(filterQuery, treeView);
  const tree = useMemo(() => treeQuery.data ?? [], [treeQuery.data]);
  const { expandedRowKeys, isAllExpanded: allExpanded, toggleExpandAll, onExpandedRowsChange } = useTreeExpansion(tree);

  // ── 各工作流弹窗的开关状态（内容与数据由各组件自持） ──────────────────────
  const [blueprintOpen, setBlueprintOpen] = useState(false);
  const [workspaceSiteId, setWorkspaceSiteId] = useState<number>();
  const workspaceSite = useCmsSiteDetail(workspaceSiteId);
  useListDeepLink(['siteId', 'site'], (picked) => {
    const id = Number(picked.siteId ?? picked.site);
    if (Number.isSafeInteger(id) && id > 0) setWorkspaceSiteId(id);
  });
  const [editorTarget, setEditorTarget] = useState<{ id: number; section?: string; block?: string }>();
  const editorSite = useCmsSiteDetail(editorTarget?.id);
  useListDeepLink(['editSite', 'section', 'homeBlock'], (picked) => {
    const id = Number(picked.editSite);
    if (hasPermission('cms:site:update') && Number.isSafeInteger(id) && id > 0)
      setEditorTarget({ id, section: picked.section, block: picked.homeBlock });
  });
  useEffect(() => {
    if (editorSite.data && editorSite.data.id === editorTarget?.id) {
      setEditingSite(editorSite.data);
      setEditSheetOpen(true);
    }
  }, [editorSite.data, editorTarget?.id]);
  const [editSheetOpen, setEditSheetOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<CmsSite | null>(null);
  const [usersSite, setUsersSite] = useState<CmsSite | null>(null);
  const [grantsSite, setGrantsSite] = useState<CmsSite | null>(null);
  const [moveSite, setMoveSite] = useState<CmsSite | null>(null);
  const [inheritanceSite, setInheritanceSite] = useState<CmsSite | null>(null);
  const [staticSheetSite, setStaticSheetSite] = useState<CmsSite | null>(null);

  const deleteMutation = useDeleteCmsSites();
  const telemetrySettings = useCmsTelemetrySettings();
  const groupPublishMutation = useSubmitCmsSiteGroupPublish();
  const importMutation = useImportCmsSite();
  const importFileRef = useRef<HTMLInputElement>(null);

  function openCreate() {
    setEditingSite(null);
    setEditSheetOpen(true);
  }

  function openEdit(record: CmsSite) {
    setEditorTarget(undefined);
    setEditingSite(record);
    setEditSheetOpen(true);
  }

  function closeEditSheet() {
    setEditSheetOpen(false);
    setEditingSite(null);
    setEditorTarget(undefined);
  }

  function handleGroupPublish(record: CmsSite) {
    Modal.confirm({
      title: `整组重建「${record.name}」及全部子站点？`,
      content: '系统会先校验全部目标站点与栏目 ACL，再为每个站点提交带 revision fence 的可取消任务。',
      onOk: async () => {
        const result = await groupPublishMutation.mutateAsync({ body: { rootSiteId: record.id } });
        Toast.success(`已提交 ${result.tasks.length} 个站点重建任务`);
      },
    });
  }

  // ─── 站点导入导出（P5 整站备份迁移）────────────────────────────────────────
  function handleExport(record: CmsSite) {
    void request
      .download(cmsSiteExportUrl(record.id), `cms-site-${record.code}-${Date.now()}.json`)
      .catch(() => Toast.error('导出失败'));
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse(await file.text()) as Record<string, unknown>;
    } catch {
      Toast.error('文件不是有效的 JSON');
      return;
    }
    try {
      const result = await importMutation.mutateAsync({ body: pkg });
      Toast.success(
        `站点「${result.siteName}」导入成功（栏目 ${result.counts.channels ?? 0}、内容 ${result.counts.contents ?? 0}、部件 ${result.counts.widgets ?? 0}）`,
      );
      if (result.warnings.length > 0) {
        Modal.warning({
          title: '导入完成，以下项目需要处理',
          content: (
            <ul style={{ margin: 0, paddingLeft: 20 }}>
              {result.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ),
        });
      }
    } catch {
      // 错误提示由请求层统一 Toast
    }
  }

  const columns: ColumnProps<CmsSite>[] = [
    { title: '站点名称', dataIndex: 'name', width: 260, render: renderEllipsis },
    {
      title: '父级 / 层级',
      width: 200,
      render: (_: unknown, record) =>
        record.parentName
          ? `${record.parentName} / L${record.depth ?? EMPTY_PLACEHOLDER}`
          : `根站点 / L${record.depth ?? 1}`,
    },
    { title: '标识', dataIndex: 'code', width: 200, render: renderEllipsis },
    {
      title: '默认站点',
      dataIndex: 'isDefault',
      width: 90,
      align: 'center',
      render: (v: boolean) =>
        v ? (
          <Tag size="small" color="green">
            默认
          </Tag>
        ) : (
          <span style={{ color: 'var(--semi-color-text-2)' }}>—</span>
        ),
    },
    {
      title: '域名',
      dataIndex: 'domain',
      width: 260,
      render: (v: string | null) =>
        v ? renderEllipsis(v) : <span style={{ color: 'var(--semi-color-text-2)' }}>未绑定</span>,
    },
    {
      title: '访问采集配置',
      width: 200,
      render: (_: unknown, record) => (
        <Typography.Text
          link
          ellipsis={{ showTooltip: true }}
          style={
            {
              maxWidth: '100%',
              '--semi-color-link': 'var(--semi-color-primary)',
              '--semi-color-link-hover': 'var(--semi-color-primary-hover)',
              '--semi-color-link-active': 'var(--semi-color-primary-active)',
              '--semi-color-link-visited': 'var(--semi-color-primary)',
            } as React.CSSProperties
          }
          onClick={() => void navigate({ href: `/cms/stats?siteId=${record.id}&tab=quality` })}
        >
          {(record.settings.telemetry as { enabled?: boolean } | undefined)?.enabled
            ? '已启用 · 查看生效状态'
            : '未启用 · 查看详情'}
        </Typography.Text>
      ),
    },
    {
      title: '静态化模式',
      dataIndex: 'staticMode',
      width: 130,
      render: (_: unknown, record) => CMS_STATIC_MODE_LABELS[record.effectiveStaticMode ?? record.staticMode],
    },
    { title: 'SEO 标题', dataIndex: 'title', minWidth: 180, render: renderEllipsis },
    createdAtColumn,
    {
      title: '状态',
      dataIndex: 'status',
      width: 80,
      fixed: 'right',
      render: renderEnabledStatusTag,
    },
    createOperationColumn<CmsSite>({
      width: 180,
      desktopInlineKeys: ['visit', 'edit'],
      actions: (record) => {
        const actions: ResponsiveTableAction[] = [
          { key: 'workspace', label: '工作区', onClick: () => setWorkspaceSiteId(record.id) },
          {
            key: 'visit',
            label: '访问',
            onClick: () => {
              window.open(cmsPreviewUrl(record.code), '_blank');
            },
          },
        ];
        if (hasPermission('cms:publish:build'))
          actions.push({
            key: 'static',
            label: '静态化',
            onClick: () => setStaticSheetSite(record),
          });
        if (hasPermission('cms:site:update'))
          actions.push(
            {
              key: 'edit',
              label: '编辑',
              onClick: () => openEdit(record),
            },
            {
              key: 'users',
              label: '授权用户',
              onClick: () => setUsersSite(record),
            },
            {
              key: 'open-grants',
              label: '开放授权',
              onClick: () => setGrantsSite(record),
            },
            {
              key: 'export',
              label: '导出',
              onClick: () => handleExport(record),
            },
            {
              key: 'analytics',
              label: '采集设置',
              onClick: () => telemetrySettings.open(record),
            },
          );
        if (hasPermission('cms:site:hierarchy'))
          actions.push(
            {
              key: 'inheritance',
              label: '继承配置',
              onClick: () => setInheritanceSite(record),
            },
            {
              key: 'move',
              label: '移动',
              onClick: () => setMoveSite(record),
            },
          );
        if (hasPermission('cms:publish:group'))
          actions.push({
            key: 'group-publish',
            label: '整组重建',
            onClick: () => handleGroupPublish(record),
          });
        actions.push(
          deleteAction({
            hidden: !hasPermission('cms:site:delete'),
            title: '确定要删除该站点吗？',
            content: '需先清空站点下的栏目与内容',
            run: () => deleteMutation.mutateAsync([record.id]),
          }),
        );
        return actions;
      },
    }),
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索名称/标识/域名..." {...bindKeyword('keyword')} />}
        filters={<StatusSelect items={statusItems} {...bind('status')} />}
        onSearch={handleSearch}
        onReset={handleReset}
        create={<CreateButton permission="cms:site:create" onClick={openCreate} />}
        actions={
          <>
            <Button
              type="tertiary"
              icon={treeView ? <ListIcon size={14} /> : <ListTree size={14} />}
              onClick={() => setTreeView((value) => !value)}
            >
              {treeView ? '列表视图' : '树视图'}
            </Button>
            {treeView ? (
              <Button
                type="tertiary"
                icon={allExpanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
                onClick={toggleExpandAll}
              >
                {allExpanded ? '全部折叠' : '全部展开'}
              </Button>
            ) : null}
            {hasPermission('cms:site:create') ? (
              <>
                <Button onClick={() => setBlueprintOpen(true)}>从蓝图建站</Button>
                <Button
                  icon={<UploadIcon size={14} />}
                  loading={importMutation.isPending}
                  onClick={() => importFileRef.current?.click()}
                >
                  导入
                </Button>
              </>
            ) : null}
          </>
        }
        filterTitle="筛选条件"
      />

      <ConfigurableTable
        bordered
        columns={columns}
        dataSource={treeView ? tree : list}
        loading={treeView ? treeQuery.isFetching : listQuery.isFetching}
        rowKey="id"
        size="small"
        empty="暂无站点"
        expandedRowKeys={treeView ? expandedRowKeys : undefined}
        onExpandedRowsChange={onExpandedRowsChange}
        onRefresh={() => void (treeView ? treeQuery.refetch() : listQuery.refetch())}
        refreshLoading={treeView ? treeQuery.isFetching : listQuery.isFetching}
        pagination={treeView ? false : buildPagination(total)}
      />

      {/* 站点导入：隐藏文件选择器（读取导出包 JSON 后提交） */}
      <input
        type="file"
        accept=".json,application/json"
        hidden
        ref={importFileRef}
        onChange={(e) => void handleImportFile(e)}
      />

      <SiteBlueprintSheet
        visible={blueprintOpen}
        onClose={() => setBlueprintOpen(false)}
        onCreated={setWorkspaceSiteId}
      />
      <SideSheet
        title="站点工作区"
        visible={!!workspaceSiteId}
        onCancel={() => setWorkspaceSiteId(undefined)}
        width={880}
      >
        <CmsSiteWorkspace
          siteId={workspaceSiteId}
          bare
          onEdit={() => {
            if (workspaceSite.data) openEdit(workspaceSite.data);
          }}
        />
      </SideSheet>
      <SiteEditSheet
        initialSection={editorTarget?.section}
        focusBlockId={editorTarget?.block}
        open={editSheetOpen}
        site={editingSite}
        onClose={closeEditSheet}
      />
      <SiteUsersModal site={usersSite} onClose={() => setUsersSite(null)} />
      <SiteOpenGrantsModal site={grantsSite} onClose={() => setGrantsSite(null)} />
      <SiteMoveModal site={moveSite} onClose={() => setMoveSite(null)} />
      <SiteInheritanceSheet site={inheritanceSite} onClose={() => setInheritanceSite(null)} />
      <SiteStaticSheet
        site={staticSheetSite}
        canBuild={hasPermission('cms:publish:build')}
        onClose={() => setStaticSheetSite(null)}
      />
      {telemetrySettings.editor}
    </div>
  );
}
