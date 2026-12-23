import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Button, Form, Radio, TreeSelect, Row, Col, Tooltip, Banner, Toast } from '@douyinfe/semi-ui';
import type { TreeNodeData } from '@douyinfe/semi-ui/lib/es/tree';
import { ChevronsDownUp, ChevronsUpDown, GripVertical } from 'lucide-react';
import type { Menu } from '@zenith/shared/identity';
import ConfigurableTable from '@/components/ConfigurableTable';
import { renderLucideIcon } from '@/utils/icons';
import IconPicker from '@/components/IconPicker';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { useElementSize } from '@/hooks/useElementSize';
import { useListSearch } from '@/hooks/useListSearch';
import { usePinyinReady } from '@/hooks/usePinyinReady';
import { textMatches } from '@/utils/pinyin';
import { useTreeExpansion } from '@/hooks/useTreeExpansion';
import DictTag from '@/components/DictTag';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';
import { useDictItems } from '@/hooks/useDictItems';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { createdAtColumn, renderEllipsis } from '../../../utils/table-columns';
import {
  menuKeys,
  useDeleteMenu,
  useMenuDetail,
  useMenuTree,
  useReorderMenus,
  useSaveMenu,
  type MenuFormValues,
} from '@/hooks/queries/menus';
import { CreateButton } from '@/components/toolbar-controls';
import { KeywordInput, StatusSelect } from '@/components/search-filters';
import { ListSearchToolbar, useStatusToggle, useCrudOperationColumn } from '@/components/list-page';
import { EditFormModal } from '@/components/EditFormModal';
import PagePermissionsDrawer from './PagePermissionsDrawer';

interface SearchParams {
  keyword: string;
  status?: string;
}

const defaultSearchParams: SearchParams = { keyword: '', status: undefined };

export default function MenusPage() {
  const { hasPermission } = usePermission();
  const createParentIdRef = useRef<number>(0);
  const [parentId, setParentId] = useState<number | null>(null);
  const [iconValue, setIconValue] = useState('');
  const [menuType, setMenuType] = useState<string>('menu');
  const [isExternalVal, setIsExternalVal] = useState<boolean>(false);
  const [permissionMenu, setPermissionMenu] = useState<Menu | null>(null);
  const [draggedMenuId, setDraggedMenuId] = useState<number | null>(null);
  const [dropTargetId, setDropTargetId] = useState<number | null>(null);

  // 树形列表不分页：只取草稿 / 已提交双状态与「查询 / 重置必回源」，submitted 进客户端过滤谓词
  const { bind, bindKeyword, submittedParams, handleSearch, handleReset } = useListSearch<SearchParams>({
    urlKey: 'list',
    defaults: defaultSearchParams,
    listKey: menuKeys.tree,
  });
  const { ref: tableWrapperRef, height: tableHeight } = useElementSize<HTMLDivElement>({ height: 500 });

  const { items: menuTypeItems } = useDictItems('menu_type');
  const { items: statusItems } = useDictItems('common_status');
  const { items: menuVisibleItems } = useDictItems('menu_visible');

  const menuTreeQuery = useMenuTree();
  const data = useMemo(() => menuTreeQuery.data ?? [], [menuTreeQuery.data]);
  const saveMutation = useSaveMenu();
  const menuModal = useEditModal<Menu, Record<string, unknown>, MenuFormValues>({
    entityName: '菜单',
    save: saveMutation,
    useDetail: useMenuDetail,
    defaults: () => ({
      type: 'menu',
      status: 'enabled',
      visible: 'show',
      sort: 0,
      parentId: createParentIdRef.current,
      isExternal: false,
      embed: false,
      keepAlive: false,
    }),
    toValues: (menu) => ({
      ...menu,
      visible: menu.visible ? 'show' : 'hidden',
      isExternal: menu.isExternal ?? false,
      embed: menu.embed ?? false,
      keepAlive: menu.keepAlive ?? false,
    }),
    // 表单以宽松键值对维护（visible 用 show/hidden 字典值），提交前收敛为创建入参形态
    beforeSave: (values): MenuFormValues => ({
      ...(values as MenuFormValues),
      parentId: parentId ?? 0,
      icon: iconValue || undefined,
      visible: values.visible === undefined ? true : values.visible === 'show',
      embed: values.isExternal ? ((values.embed as boolean | undefined) ?? false) : false,
    }),
  });
  const toggleStatusMutation = useSaveMenu();
  const deleteMutation = useDeleteMenu();
  const reorderMutation = useReorderMenus();

  useEffect(() => {
    const detail = menuModal.editing;
    if (!detail || !menuModal.visible) return;
    setParentId(detail.parentId ?? 0);
    setIconValue(detail.icon ?? '');
    setMenuType(detail.type);
    setIsExternalVal(detail.isExternal ?? false);
  }, [menuModal.editing, menuModal.visible]);

  // 递归过滤树节点（标题 / 组件名 / 路由 / 权限码 + 标题拼音）
  const filterTree = useCallback((items: Menu[], kw: string, st: string): Menu[] => {
    return items.reduce<Menu[]>((acc, item) => {
      const filteredChildren = item.children?.length ? filterTree(item.children, kw, st) : [];
      const keywordMatch =
        !kw ||
        textMatches(item.title, kw) ||
        [item.name, item.path, item.component, item.permission].some((value) =>
          value?.toLowerCase().includes(kw.toLowerCase()),
        );
      const statusMatch = !st || item.status === st;
      let mergedChildren: Menu[] | undefined;
      if (filteredChildren.length > 0) {
        mergedChildren = filteredChildren;
      } else if (item.children?.length) {
        mergedChildren = [];
      }
      if ((keywordMatch && statusMatch) || filteredChildren.length > 0) {
        acc.push({ ...item, children: mergedChildren });
      }
      return acc;
    }, []);
  }, []);

  const { keyword, status: statusFilter = '' } = submittedParams;
  // 拼音词典就绪后重算过滤，补上已提交关键字的拼音命中
  const pinyinReady = usePinyinReady();
  const filteredData = useMemo(
    () => (keyword || statusFilter ? filterTree(data, keyword, statusFilter) : data),
    // oxlint-disable-next-line react/exhaustive-deps
    [data, keyword, statusFilter, filterTree, pinyinReady],
  );
  const canReorder = hasPermission('system:menu:update') && !keyword && !statusFilter;
  const findMenuById = useCallback((items: Menu[], id: number): Menu | undefined => {
    for (const item of items) {
      if (item.id === id) return item;
      const found = item.children ? findMenuById(item.children, id) : undefined;
      if (found) return found;
    }
    return undefined;
  }, []);
  const handleDrop = async (target: Menu) => {
    if (!canReorder || draggedMenuId === null || draggedMenuId === target.id) {
      setDraggedMenuId(null);
      setDropTargetId(null);
      return;
    }
    const source = findMenuById(data, draggedMenuId);
    if (!source || source.parentId !== target.parentId) {
      Toast.warning('只能在同一父级内拖拽排序');
      setDraggedMenuId(null);
      setDropTargetId(null);
      return;
    }
    const siblings = target.parentId === 0 ? data : (findMenuById(data, target.parentId)?.children ?? []);
    const siblingIds = siblings.map((item) => item.id);
    const ordered = siblingIds.filter((id) => id !== draggedMenuId);
    const targetIndex = ordered.indexOf(target.id);
    if (targetIndex < 0) return;
    ordered.splice(targetIndex, 0, draggedMenuId);
    if (ordered.every((id, index) => id === siblingIds[index])) return;
    try {
      await reorderMutation.mutateAsync({ body: { parentId: target.parentId, orderedIds: ordered } });
      Toast.success('菜单顺序已更新');
    } catch (error) {
      Toast.error(error instanceof Error ? error.message : '菜单排序失败');
    } finally {
      setDraggedMenuId(null);
      setDropTargetId(null);
    }
  };

  // 展开态跟随**表格实际渲染的** filteredData：跟未筛选的全量树比较会让筛选后
  // 已全部展开的表格仍显示「全部展开」，点击后可见区域毫无变化
  const { expandedRowKeys, setExpandedRowKeys, allRowKeys, isAllExpanded, toggleExpandAll, onExpandedRowsChange } =
    useTreeExpansion(filteredData);

  // 有过滤条件时，数据变化后自动展开匹配节点
  useEffect(() => {
    if (keyword || statusFilter) {
      setExpandedRowKeys(allRowKeys);
    }
  }, [keyword, statusFilter, allRowKeys, setExpandedRowKeys]);

  // 重置除清条件外还要收起全部节点；useTreeExpansion 依赖 filteredData，声明在 useListSearch 之后，故在此组合
  const handleResetAndCollapse = () => {
    handleReset();
    setExpandedRowKeys([]);
  };

  // Semi Table 原生支持 children 字段树形展示，无需手动 flatten

  // 递归构建 TreeSelect 数据
  function buildTreeSelectData(items: Menu[]): TreeNodeData[] {
    return items.map((m) => ({
      label: m.title,
      value: m.id,
      key: String(m.id),
      children: m.children?.length ? buildTreeSelectData(m.children) : undefined,
    }));
  }

  const parentTreeData: TreeNodeData[] = [{ label: '顶级', value: 0, key: '0' }, ...buildTreeSelectData(data)];

  const openCreate = (pid?: number) => {
    const nextParentId = pid ?? 0;
    createParentIdRef.current = nextParentId;
    setParentId(nextParentId);
    setIconValue('');
    setMenuType('menu');
    setIsExternalVal(false);
    menuModal.openCreate();
  };

  const openEdit = (menu: Menu) => {
    setParentId(menu.parentId ?? 0);
    setIconValue(menu.icon ?? '');
    setMenuType(menu.type);
    setIsExternalVal(menu.isExternal ?? false);
    menuModal.openEdit(menu);
  };

  const status = useStatusToggle<Menu>({
    toggle: (menu, enabled) =>
      toggleStatusMutation.mutateAsync({ id: menu.id, values: { status: enabled ? 'enabled' : 'disabled' } }),
    confirmDisable: (menu) => ({
      danger: true,
      title: `确认禁用菜单「${menu.title}」？`,
      content: '禁用后该菜单将不可访问。',
      okText: '确认禁用',
    }),
    disabled: !hasPermission('system:menu:update'),
  });

  const operationColumn = useCrudOperationColumn<Menu>({
    permission: 'system:menu',
    edit: openEdit,
    remove: (row) => deleteMutation.mutateAsync({ params: { id: row.id } }),
    title: '确认删除此菜单？',
    content: '子菜单也将一并删除',
    extra: (row) => [
      {
        key: 'child',
        label: '增加子项',
        // 只有目录承载下级页面；页面不再有按钮/子项入口。
        hidden: row.type !== 'directory' || !hasPermission('system:menu:create'),
        onClick: () => openCreate(row.id),
      },
      {
        key: 'permissions',
        label: '页面权限',
        hidden: row.type !== 'menu' || !hasPermission('system:menu:list'),
        onClick: () => setPermissionMenu(row),
      },
    ],
    width: 250,
    desktopInlineKeys: ['child', 'permissions', 'edit', 'delete'],
  });

  const columns: ColumnProps<Menu>[] = [
    {
      title: '菜单名称',
      dataIndex: 'title',
      minWidth: 280,
      useFullRender: true,
      render: (val, row, _index, options) => {
        const expandIcon = options?.expandIcon;
        const indentText = options?.indentText;
        return (
          <span style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
            {indentText}
            {expandIcon}
            {canReorder && (
              <span
                draggable
                aria-label={`拖拽调整 ${row.title} 的同级顺序`}
                title="拖拽调整同级顺序"
                onDragStart={(event) => {
                  event.stopPropagation();
                  event.dataTransfer.effectAllowed = 'move';
                  setDraggedMenuId(row.id);
                }}
                onDragEnd={() => {
                  setDraggedMenuId(null);
                  setDropTargetId(null);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  marginRight: 4,
                  cursor: 'grab',
                  color: 'var(--semi-color-text-2)',
                  flexShrink: 0,
                }}
              >
                <GripVertical size={14} />
              </span>
            )}
            {row.icon && (
              <span
                style={{
                  marginRight: 6,
                  marginLeft: 4,
                  display: 'flex',
                  alignItems: 'center',
                  color: 'var(--semi-color-text-1)',
                  flexShrink: 0,
                }}
              >
                {renderLucideIcon(row.icon, 15)}
              </span>
            )}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={String(val)}>
              {val}
            </span>
          </span>
        );
      },
    },
    {
      title: '类型',
      dataIndex: 'type',
      width: 90,
      render: (val: string) => <DictTag dictCode="menu_type" value={val} />,
    },
    {
      title: '路由路径',
      dataIndex: 'path',
      width: 180,
      render: renderEllipsis,
    },
    {
      title: '组件路径',
      dataIndex: 'component',
      width: 250,
      render: renderEllipsis,
    },
    {
      title: '权限标识',
      dataIndex: 'permission',
      width: 200,
      render: renderEllipsis,
    },
    {
      title: '排序',
      dataIndex: 'sort',
      width: 70,
      align: 'center',
    },
    createdAtColumn,
    {
      title: '状态',
      dataIndex: 'status',
      width: 80,
      fixed: 'right',
      render: (_val: string, row: Menu) => status.renderSwitch(row),
    },
    {
      title: '显示',
      dataIndex: 'visible',
      width: 80,
      align: 'center',
      fixed: 'right',
      render: (val: boolean) => <DictTag dictCode="menu_visible" value={val ? 'show' : 'hidden'} />,
    },
    operationColumn,
  ];

  const renderExpandButton = () => (
    <Button
      type="primary"
      icon={isAllExpanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
      onClick={toggleExpandAll}
    >
      {isAllExpanded ? '全部折叠' : '全部展开'}
    </Button>
  );

  return (
    <div className="page-container" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="菜单名称、路由、组件或权限码" {...bindKeyword('keyword')} width={260} />}
        filters={<StatusSelect items={statusItems} {...bind('status')} />}
        onSearch={handleSearch}
        onReset={handleResetAndCollapse}
        create={<CreateButton permission="system:menu:create" onClick={() => openCreate()} />}
        actions={renderExpandButton()}
        filterTitle="菜单筛选"
        actionTitle="菜单操作"
      />

      <div style={{ marginBottom: 8, fontSize: 12, color: 'var(--semi-color-text-2)' }}>
        菜单管理只维护目录和页面；操作权限是权限码，请在「接口与权限 → 权限目录」查看。
      </div>

      {menuTreeQuery.isError && (
        <Banner
          fullMode={false}
          type="danger"
          bordered
          closeIcon={null}
          description="菜单数据加载失败，请检查网络后点击表格右上角刷新重试"
          style={{ marginBottom: 12 }}
        />
      )}

      <div ref={tableWrapperRef} style={{ flex: 1, minHeight: 0 }}>
        <ConfigurableTable
          bordered
          columns={columns}
          dataSource={filteredData}
          rowKey="id"
          loading={menuTreeQuery.isFetching}
          onRefresh={() => void menuTreeQuery.refetch()}
          refreshLoading={menuTreeQuery.isFetching}
          pagination={false}
          expandedRowKeys={expandedRowKeys}
          onExpandedRowsChange={onExpandedRowsChange}
          childrenRecordName="children"
          virtualized
          scroll={{ y: tableHeight }}
          onRow={(row) => {
            if (!row) return {};
            return {
              'data-menu-id': row.id,
              onDragOver:
                canReorder && draggedMenuId !== null && row.id !== draggedMenuId
                  ? (event) => {
                      event.preventDefault();
                      setDropTargetId(row.id);
                    }
                  : undefined,
              onDrop: canReorder
                ? (event) => {
                    event.preventDefault();
                    void handleDrop(row);
                  }
                : undefined,
              style:
                draggedMenuId === row.id
                  ? { opacity: 0.55 }
                  : dropTargetId === row.id
                    ? { backgroundColor: 'var(--semi-color-primary-light-default)' }
                    : undefined,
            };
          }}
        />
      </div>

      <EditFormModal modal={menuModal} width={680}>
        <Form.RadioGroup
          field="type"
          label="菜单类型"
          rules={[{ required: true }]}
          onChange={(e) => setMenuType((e.target as HTMLInputElement).value)}
          type="button"
        >
          {menuTypeItems.map((i) => (
            <Radio key={i.value} value={i.value}>
              {i.label}
            </Radio>
          ))}
        </Form.RadioGroup>

        <Form.Slot label={{ text: '父级菜单' }}>
          <TreeSelect
            treeData={parentTreeData}
            value={parentId ?? 0}
            onChange={(val) => setParentId(val as number)}
            style={{ width: '100%' }}
            placeholder="请选择父级菜单"
            filterTreeNode
            showFilteredOnly
            virtualize={{ height: 300, itemSize: 36 }}
          />
        </Form.Slot>

        <Row gutter={16}>
          <Col span={12}>
            <Form.Input
              field="title"
              label="菜单名称"
              placeholder="请输入菜单名称"
              rules={[{ required: true, message: '请输入菜单名称' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Slot label={{ text: '图标' }}>
              <IconPicker value={iconValue} onChange={setIconValue} />
            </Form.Slot>
          </Col>
          {(menuType === 'menu' || menuType === 'directory') && (
            <Col span={12}>
              <Form.Input
                field="path"
                label="路由路径"
                placeholder="请输入路由路径"
                rules={menuType === 'menu' ? [{ required: true, message: '请输入路由路径' }] : undefined}
              />
            </Col>
          )}
          {menuType === 'menu' && !isExternalVal && (
            <Col span={12}>
              <Form.Input
                field="component"
                label="组件路径"
                placeholder="例如: users/UsersPage"
                rules={[{ required: true, message: '请输入组件路径' }]}
              />
            </Col>
          )}
          {menuType === 'menu' && !isExternalVal && (
            <Col span={12}>
              <Form.Input field="name" label="组件名" placeholder="前端组件Name" />
            </Col>
          )}
          {(menuType === 'menu' || menuType === 'directory') && (
            <Col span={12}>
              <Form.Input
                field="query"
                label={<Tooltip content='访问路由的默认传递参数，如：{"id": 1, "name": "ry"}'>路由参数</Tooltip>}
                placeholder='如：{"id": 1, "name": "ry"}'
              />
            </Col>
          )}
          {(menuType === 'menu' || menuType === 'directory') && (
            <Col span={12}>
              <Form.RadioGroup
                field="isExternal"
                label={<Tooltip content="选择是外链则路由地址需要以 http(s):// 开头">是否外链</Tooltip>}
                type="button"
                onChange={(e) => setIsExternalVal((e.target as HTMLInputElement).value as unknown as boolean)}
              >
                <Radio value={true}>是</Radio>
                <Radio value={false}>否</Radio>
              </Form.RadioGroup>
            </Col>
          )}
          {(menuType === 'menu' || menuType === 'directory') && isExternalVal && (
            <Col span={12}>
              <Form.RadioGroup
                field="embed"
                label={
                  <Tooltip content="内嵌：在系统内以 iframe 打开外链，保留侧边栏与页签；新窗口：浏览器新标签页打开">
                    打开方式
                  </Tooltip>
                }
                type="button"
              >
                <Radio value={false}>新窗口</Radio>
                <Radio value={true}>内嵌</Radio>
              </Form.RadioGroup>
            </Col>
          )}
          {menuType === 'menu' && (
            <Col span={12}>
              <Form.RadioGroup
                field="keepAlive"
                label={
                  <Tooltip content="开启后，多页签模式下切换页签保留该页面状态（搜索条件、滚动位置等），关闭页签时释放">
                    页面缓存
                  </Tooltip>
                }
                type="button"
              >
                <Radio value={true}>开启</Radio>
                <Radio value={false}>关闭</Radio>
              </Form.RadioGroup>
            </Col>
          )}
          {menuType === 'menu' && (
            <Col span={12}>
              <Form.Input field="permission" label="页面读权限" placeholder="如：system:user:list" />
            </Col>
          )}
          <Col span={12}>
            <Form.InputNumber field="sort" label="排序" placeholder="请输入排序" min={0} style={{ width: '100%' }} />
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={12}>
            <FormStatusRadioGroup type="button" rules={[{ required: true }]} />
          </Col>
          <Col span={12}>
            <Form.RadioGroup field="visible" label="显示状态" type="button" rules={[{ required: true }]}>
              {menuVisibleItems.map((i) => (
                <Radio key={i.value} value={i.value}>
                  {i.label}
                </Radio>
              ))}
            </Form.RadioGroup>
          </Col>
        </Row>
      </EditFormModal>

      <PagePermissionsDrawer
        menu={permissionMenu}
        visible={permissionMenu !== null}
        onClose={() => setPermissionMenu(null)}
      />
    </div>
  );
}
