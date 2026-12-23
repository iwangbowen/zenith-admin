import { wikiDocSortFields } from '@zenith/shared/wiki';
import { Toast } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { wikiDocContract, type WikiDoc } from '@zenith/shared/wiki';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { deleteAction, ListSearchToolbar } from '@/components/list-page';
import { useServerTableSort, dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { usePermission } from '@/hooks/usePermission';
import { useAuth } from '@/hooks/useAuth';
import { useMyWikiSpaces } from '@/hooks/queries/wiki-spaces';
import { usePurgeWikiDoc, useRestoreWikiDoc, useWikiDocRecycleList } from '@/hooks/queries/wiki-docs';
import { useListPage } from '@/hooks/useListPage';

export default function WikiRecyclePage() {
  const { hasPermission } = usePermission();
  const { user } = useAuth();
  const { data: mySpaces } = useMyWikiSpaces();
  const roleBySpace = new Map((mySpaces ?? []).map((s) => [s.id, s.myRole]));

  const { sort, sortColumn, changeSort } = useServerTableSort(wikiDocSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    op: wikiDocContract.recycle,
    useList: useWikiDocRecycleList,
  });
  const { tableProps } = page;

  const restoreMutation = useRestoreWikiDoc();
  const purgeMutation = usePurgeWikiDoc();

  const columns: ColumnProps<WikiDoc>[] = [
    { title: '标题', dataIndex: 'title', ...sortColumn('title'), minWidth: 240, render: renderEllipsis },
    { title: '所属空间', dataIndex: 'spaceName', width: 140, render: renderEllipsis },
    { title: '作者', dataIndex: 'authorName', width: 120, render: (v: string | null) => v ?? EMPTY_PLACEHOLDER },
    { ...dateTimeColumn('删除时间', 'deletedAt'), ...sortColumn('deletedAt') },
    createOperationColumn<WikiDoc>({
      width: 180,
      desktopInlineKeys: ['restore', 'purge'],
      actions: (record) => {
        const spaceRole = roleBySpace.get(record.spaceId);
        const isSpaceAdmin = spaceRole === 'admin' || spaceRole === 'owner';
        const isAuthor = record.createdBy === user?.id;
        return [
          ...(hasPermission('wiki:recycle:restore') && (isAuthor || isSpaceAdmin)
            ? [
                {
                  key: 'restore',
                  label: '还原',
                  onClick: () =>
                    restoreMutation.mutate({ params: { id: record.id } }, { onSuccess: () => Toast.success('已还原') }),
                },
              ]
            : []),
          deleteAction({
            key: 'purge',
            label: '彻底删除',
            // 彻底删除限空间管理员（后端同口径），非管理员不展示入口
            hidden: !hasPermission('wiki:recycle:purge') || !isSpaceAdmin,
            title: `彻底删除「${record.title}」？`,
            content: '彻底删除后文档及其版本、评论、收藏将全部清除，不可恢复！',
            run: () => purgeMutation.mutateAsync({ params: { id: record.id } }),
            successMessage: '已彻底删除',
          }),
        ];
      },
    }),
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar page={page} filters={['keyword']} />

      <ConfigurableTable<WikiDoc>
        columns={columns}
        empty="回收站是空的"
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />
    </div>
  );
}
