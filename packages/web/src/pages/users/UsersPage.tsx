import { FormPasswordInput } from '@/components/PasswordInput';
import { EntityContextSheet } from '@/components/entity-relations/EntityRelationButton';
import { useQueryClient } from '@tanstack/react-query';
import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import { Button, Select, Space, Form, Toast, Tag, Row, Col, Tree, Highlight } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import { ChevronsUpDown, ChevronsDownUp, Building2, KeyRound } from 'lucide-react';
import type { CreateUserInput, User, Role, Department, Position, UserOnlineStatus } from '@zenith/shared/identity';
import { USER_STATUSES, enumValueOf, type BodyOf } from '@zenith/shared/core';
import { userContract, USER_ONLINE_STATUS_OPTIONS, userSortFields } from '@zenith/shared/identity';
import { UserAvatar } from '@/components/UserAvatar';
import { formatDateForApi, formatDateTimeRangeForApi } from '@/utils/date';
import { formatPasswordPolicyHint, type PasswordRules as PasswordPolicy } from '@zenith/shared/settings';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import DictTag from '@/components/DictTag';
import { useDictItems } from '@/hooks/useDictItems';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { TreeNodeData } from '@douyinfe/semi-ui/lib/es/tree';
import { usePermission } from '@/hooks/usePermission';
import { isAllKeysExpanded } from '@/hooks/useTreeExpansion';
import { useAuth } from '@/hooks/useAuth';
import { AppModal } from '@/components/AppModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import './UsersPage.css';
import { createdAtColumn, dateTimeColumn, overflowTagColumn, renderEllipsis, useServerTableSort } from '../../utils/table-columns';
import { UserMenuPermissionModal } from './UserMenuPermissionModal';
import { UserDataScopeModal } from './UserDataScopeModal';
import { UserAvatarModal } from './UserAvatarModal';
import { UserPreferencesModal } from './UserPreferencesModal';
import { UserLogsSheet } from './UserLogsSheet';
import { UserDetailModal } from './UserDetailModal';
import ExportButton from '@/components/ExportButton';
import ImportButton from '@/components/ImportButton';
import { useAllRoles } from '@/hooks/queries/roles';
import { departmentsToTreeData, useFlatDepartments } from '@/hooks/queries/departments';
import { useAllPositions } from '@/hooks/queries/positions';
import { useMySettings } from '@/hooks/queries/settings-projections';
import { useListSearch } from '@/hooks/useListSearch';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import {
  useAssignUserRoles,
  useManageUser,
  useBatchUserPassword,
  useBatchUserStatus,
  useDeleteUsers,
  useKickUserSessions,
  useResetUserPassword,
  useSaveUser,
  useUnlockUser,
  useUserDetail,
  useUserEffectivePermissions,
  useUserList,
  userKeys,
} from '@/hooks/queries/users';
import { BatchDeleteButton, BatchStatusButtons, CreateButton } from '@/components/toolbar-controls';
import { DateRangeFilter, FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { confirmDanger } from '@/utils/confirm';
import { getPreciseOs } from '@/utils/client-os';
import { batchStatusHandler, confirmAndDelete, deleteAction, ListSearchToolbar, listTableProps, useStatusToggle } from '@/components/list-page';
import { useEditModal } from '@/hooks/useEditModal';
import { useSensitiveFormFields } from '@/hooks/useSensitiveFormFields';
import { SensitiveFormInput, SensitiveText } from '@/components/sensitive';
import { abortSubmit } from '@/lib/abort-submit';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';
import { useStartImpersonation } from '@/hooks/queries/impersonation';
import { ImpersonateModal } from './ImpersonateModal';
import { DEFAULT_IMPERSONATE_VALUES, type ImpersonateFormValues } from './impersonate-form';

interface SearchParams {
  keyword: string;
  phone: string;
  email: string;
  status?: string;
  timeRange: [Date, Date] | null;
  /** 部门树选中的部门；undefined = 全部部门 */
  departmentId?: number;
  /** 岗位筛选；undefined = 全部岗位 */
  positionId?: number;
  roleId?: number;
  onlineStatus?: UserOnlineStatus;
}

/** 用户表单值：记录里的 null 在提交时归一为未填 / null，与创建入参对齐 */
interface UserFormValues extends Partial<Omit<CreateUserInput, 'email' | 'phone' | 'gender' | 'birthDate'>> {
  email?: string | null;
  phone?: string | null;
  gender?: string | null;
  birthDate?: Date | string | null;
  departmentId?: number | null;
  positionIds?: number[];
  roleIds?: number[];
}

type UserSavePayload = Partial<BodyOf<typeof userContract.create>> & BodyOf<typeof userContract.manage>;

interface ResetPasswordFormValues {
  password: string;
  confirmPassword: string;
}

const defaultSearchParams: SearchParams = { keyword: '', phone: '', email: '', status: undefined, timeRange: null, departmentId: undefined, positionId: undefined, roleId: undefined, onlineStatus: undefined };
const EMPTY_USERS: User[] = [];
const EMPTY_ROLES: Role[] = [];
const EMPTY_DEPARTMENTS: Department[] = [];
const EMPTY_POSITIONS: Position[] = [];
function isAdminUser(user: Pick<User, 'username'>) {
  return user.username.trim().toLowerCase() === 'admin';
}

function protectedSuperRoleId(user: User | null) {
  return user && isAdminUser(user) && user.tenantId == null
    ? user.roles.find(role => role.code === 'super_admin')?.id
    : undefined;
}

/** 平台超管：角色含 super_admin 且归属平台（与服务端 isSuperAdmin 同口径），永不可被模拟 */
function isPlatformSuperUser(user: Pick<User, 'roles' | 'tenantId'>) {
  return (user.tenantId ?? null) === null && user.roles.some((r) => r.code === 'super_admin');
}

export default function UsersPage() {
  const queryClient = useQueryClient();
  const { hasPermission } = usePermission();
  const canListRoles = hasPermission('system:role:list');
  const canListDepartments = hasPermission('system:department:list');
  const canListPositions = hasPermission('system:position:list');
  const { updateUser, user: currentUser, impersonation, startImpersonation } = useAuth();
  const {
    page, pageSize, buildPagination, resetPage,
    draftParams, bind, bindKeyword, submittedParams,
    handleSearch, applySearch, handleReset,
  } = useListSearch<SearchParams>({ defaults: defaultSearchParams, listKey: userKeys.lists });
  const { sort, sortColumn, changeSort } = useServerTableSort(userSortFields);
  useListDeepLink(['keyword'], (params) => applySearch({ ...defaultSearchParams, keyword: params.keyword ?? '' }));
  const [batchPasswordModalVisible, setBatchPasswordModalVisible] = useState(false);
  // useEditModal 例外：批量重置密码对话框（针对选中用户的动作表单，非新增 / 编辑）
  const batchPasswordFormApi = useRef<FormApi | null>(null);
  const [menuPermUser, setMenuPermUser] = useState<User | null>(null);
  const [menuPermVisible, setMenuPermVisible] = useState(false);
  const [dataPermUser, setDataPermUser] = useState<User | null>(null);
  const [dataPermVisible, setDataPermVisible] = useState(false);
  const [roleAssignUser, setRoleAssignUser] = useState<User | null>(null);
  const [roleAssignVisible, setRoleAssignVisible] = useState(false);
  const [roleAssignIds, setRoleAssignIds] = useState<number[]>([]);
  const [avatarUser, setAvatarUser] = useState<User | null>(null);
  const [avatarModalVisible, setAvatarModalVisible] = useState(false);
  const [preferencesUser, setPreferencesUser] = useState<User | null>(null);
  const [preferencesVisible, setPreferencesVisible] = useState(false);
  const [logsUser, setLogsUser] = useState<User | null>(null);
  const [logsVisible, setLogsVisible] = useState(false);
  const [detailUser, setDetailUser] = useState<User | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [relationUser, setRelationUser] = useState<User | null>(null);
  const [createPwdVal, setCreatePwdVal] = useState('');
  const [editPwdVal, setEditPwdVal] = useState('');
  const [batchPwdVal, setBatchPwdVal] = useState('');

  const { items: statusItems } = useDictItems('common_status');
  const { options: genderOptions } = useDictItems('user_gender');
  const [selectedRowKeys, setSelectedRowKeys] = useState<number[]>([]);
  const [deptTreeExpandedKeys, setDeptTreeExpandedKeys] = useState<string[]>([]);

  const allRolesQuery = useAllRoles({ enabled: canListRoles });
  const allDepartmentsQuery = useFlatDepartments({ enabled: canListDepartments });
  const allPositionsQuery = useAllPositions({ enabled: canListPositions });
  const mySettingsQuery = useMySettings();
  const allRoles = allRolesQuery.data ?? EMPTY_ROLES;
  const allDepartments = allDepartmentsQuery.data ?? EMPTY_DEPARTMENTS;
  const allPositions = allPositionsQuery.data ?? EMPTY_POSITIONS;
  const passwordPolicy: PasswordPolicy | null = mySettingsQuery.data?.identitySecurity.password ?? null;

  // 已提交筛选 → 契约查询参数：列表与导出共用同一份映射
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    phone: submittedParams.phone,
    email: submittedParams.email,
    departmentId: submittedParams.departmentId,
    positionId: submittedParams.positionId,
    roleId: submittedParams.roleId,
    onlineStatus: submittedParams.onlineStatus,
    status: enumValueOf(USER_STATUSES, submittedParams.status),
    ...formatDateTimeRangeForApi(submittedParams.timeRange),
  });
  const listQuery = useUserList({ page, pageSize, ...filterQuery, ...sort });
  const userList = listQuery.data?.list ?? EMPTY_USERS;
  const saveMutation = useSaveUser();
  const resetPasswordMutation = useResetUserPassword();
  const deleteMutation = useDeleteUsers();
  const unlockMutation = useUnlockUser();
  const batchStatusMutation = useBatchUserStatus();
  const toggleStatusMutation = useBatchUserStatus();
  const batchPasswordMutation = useBatchUserPassword();
  const assignRolesMutation = useAssignUserRoles();
  const manageMutation = useManageUser();
  const canEditProfile = hasPermission('system:user:update');
  const canEditOrganization = hasPermission('system:user:organization') && canListDepartments && canListPositions;
  const canAssignRoles = hasPermission('system:user:assign') && canListRoles;
  const roleEffectivePermissionsQuery = useUserEffectivePermissions(roleAssignUser?.id, roleAssignVisible);
  const kickSessionsMutation = useKickUserSessions();
  // 敏感字段（手机号 / 邮箱）对非豁免用户是掩码：编辑时锁定，提交前剔除未修改的锁定字段
  const sensitiveFieldsRef = useRef<ReturnType<typeof useSensitiveFormFields<User>> | null>(null);
  const modal = useEditModal<User, UserFormValues, UserSavePayload>({
    entityName: '用户',
    save: { isPending: saveMutation.isPending || manageMutation.isPending, mutateAsync: ({ id, values }) => id === undefined
      ? saveMutation.mutateAsync({ values })
      : manageMutation.mutateAsync({ params: { id }, body: { profile: values.profile, organization: values.organization, roles: values.roles } }) },
    useDetail: useUserDetail,
    defaults: {},
    toValues: (user) => ({
      username: user.username,
      nickname: user.nickname,
      email: user.email ?? undefined,
      phone: user.phone ?? undefined,
      gender: user.gender ?? undefined,
      birthDate: user.birthDate ?? undefined,
      departmentId: user.departmentId ?? null,
      positionIds: user.positionIds ?? [],
      roleIds: user.roles.map(role => role.id),
    }),
    beforeSave: (rawValues, { editing }) => {
      const control = sensitiveFieldsRef.current;
      const values = (control ? control.strip(rawValues as unknown as Record<string, unknown>) : rawValues) as UserFormValues;
      const { departmentId, positionIds, roleIds, ...profileValues } = values;
      const payload: UserSavePayload = {
        ...profileValues,
        email: values.email ?? undefined,
        phone: values.phone ?? undefined,
        gender: values.gender ?? null,
        birthDate: values.birthDate ? formatDateForApi(values.birthDate) : null,
      };
      // 被剔除的锁定字段不出现在载荷里（服务端只更新提交了的字段）
      if (!('email' in values)) delete payload.email;
      if (!('phone' in values)) delete payload.phone;

      if (!editing) {
        // 新增弹窗同样走命令模型：只把实际选择的组织/角色作为可选命令提交，
        // 留空则沿用服务端默认（无部门、无岗位、自动挂基础角色）
        if (canEditOrganization && (departmentId != null || (positionIds?.length ?? 0) > 0)) {
          payload.organization = { departmentId: departmentId ?? null, positionIds: positionIds ?? [] };
        }
        if (canAssignRoles && (roleIds?.length ?? 0) > 0) {
          payload.roles = { roleIds: roleIds ?? [] };
        }
        return payload;
      }
      const protectedRoleId = protectedSuperRoleId(editing);
      if (canAssignRoles && protectedRoleId !== undefined && !roleIds?.includes(protectedRoleId)) {
        Toast.warning('不能移除 admin 管理员用户的超级管理员角色');
        abortSubmit('protected_admin_role');
      }
      const organizationChanged = (departmentId ?? null) !== (editing.departmentId ?? null) || JSON.stringify([...(positionIds ?? [])].sort()) !== JSON.stringify([...(editing.positionIds ?? [])].sort());
      const rolesChanged = JSON.stringify([...(roleIds ?? [])].sort()) !== JSON.stringify(editing.roles.map(role => role.id).sort());
      const commands: BodyOf<typeof userContract.manage> = {
        profile: canEditProfile ? payload : undefined,
        organization: canEditOrganization && organizationChanged ? { departmentId: departmentId ?? null, positionIds: positionIds ?? [] } : undefined,
        roles: canAssignRoles && rolesChanged ? { roleIds: roleIds ?? [] } : undefined,
      };
      if (!commands.profile && !commands.organization && !commands.roles) {
        Toast.info('没有需要保存的变更');
        abortSubmit('unchanged_user');
      }
      return commands;
    },
    labelWidth: 72,
  });
  const editingUser = modal.editing;
  const sensitiveFields = useSensitiveFormFields<User>({ entity: 'User', fields: ['email', 'phone'], record: editingUser });
  sensitiveFieldsRef.current = sensitiveFields;
  const passwordModal = useEditModal<User, ResetPasswordFormValues>({
    save: {
      mutateAsync: async ({ id, values }) => {
        if (id == null) abortSubmit('missing_user');
        await resetPasswordMutation.mutateAsync({ params: { id }, body: { password: values.password } });
        return {} as User;
      },
      isPending: false,
    },
    beforeSave: (values) => {
      if (values.password !== values.confirmPassword) {
        Toast.error('两次密码输入不一致');
        abortSubmit('password_not_match');
      }
      return values;
    },
    successMessage: () => '密码修改成功',
    onSaved: () => setEditPwdVal(''),
  });

  // useEditModal 复用为动作弹窗：以目标用户为 editing，提交即发起模拟并整页切换身份（无成功提示）
  const startImpersonationMutation = useStartImpersonation();
  const impersonateModal = useEditModal<User, ImpersonateFormValues>({
    save: {
      mutateAsync: async ({ id, values }) => {
        if (id == null) abortSubmit('missing_user');
        const result = await startImpersonationMutation.mutateAsync({
          body: {
            userId: id,
            reason: values.reason.trim(),
            readOnly: values.mode !== 'write',
            durationMinutes: values.durationMinutes,
            password: values.password,
            // 精确 OS 自报（Win11 等 UA 冻结的系统）；拿不到时服务端回退 UA 解析
            os: await getPreciseOs(),
          },
        });
        startImpersonation(result);
        return {} as User;
      },
      isPending: startImpersonationMutation.isPending,
    },
    // 默认时长取 30 分钟，但不越过当前策略上限（上限更低时用上限值）
    toValues: () => ({
      ...DEFAULT_IMPERSONATE_VALUES,
      durationMinutes: Math.min(DEFAULT_IMPERSONATE_VALUES.durationMinutes, mySettingsQuery.data?.identitySecurity.impersonation.maxMinutes ?? DEFAULT_IMPERSONATE_VALUES.durationMinutes),
    }),
    successMessage: () => null,
  });
  const openImpersonate = impersonateModal.openEdit;
  /** 记录抽屉的入口条件：登录日志 / 操作日志两个权限至少有一个 */
  const canViewLoginLogs = hasPermission('system:log:login');
  const canViewOperationLogs = hasPermission('system:log:operation');
  const canViewUserLogs = canViewLoginLogs || canViewOperationLogs;
  const canImpersonate = useCallback((record: User) => (
    hasPermission('system:user:impersonate')
    && !impersonation
    && record.id !== currentUser?.id
    && record.status === 'enabled'
    && !isPlatformSuperUser(record)
  ), [currentUser?.id, hasPermission, impersonation]);

  const selectedDeletableCount = useMemo(() => {
    if (!userList.length) return 0;
    const selectedSet = new Set(selectedRowKeys);
    return userList.filter((item) => selectedSet.has(item.id) && !isAdminUser(item)).length;
  }, [userList, selectedRowKeys]);

  const selectedNonAdminIds = useMemo(() => {
    if (!userList.length) return [];
    const selectedSet = new Set(selectedRowKeys);
    return userList.filter((item) => selectedSet.has(item.id) && !isAdminUser(item)).map((item) => item.id);
  }, [userList, selectedRowKeys]);

  const status = useStatusToggle<User>({
    toggle: (user, enabled) => toggleStatusMutation.mutateAsync({ body: { ids: [user.id], status: enabled ? 'enabled' : 'disabled' } }),
    confirmDisable: (user) => ({ danger: true, title: `确认停用用户「${user.nickname ?? user.username}」？`, content: '停用后该用户将无法登录。', okText: '确认停用' }),
    disabled: (user) => isAdminUser(user) || !hasPermission('system:user:status'),
  });

  // 启用 / 停用都需确认（停用后无法登录，红色实心确认）；admin 账号不在选中集里
  const handleBatchStatus = batchStatusHandler({
    selectedRowKeys: selectedNonAdminIds,
    clearSelection: () => setSelectedRowKeys([]),
    run: (ids, status) => batchStatusMutation.mutateAsync({ body: { ids, status } }),
    confirm: 'always',
    entity: '个用户',
    confirmContent: (status) => (status === 'disabled' ? '停用后该用户将无法登录。' : '启用后该用户可正常登录。'),
    danger: true,
  });

  const handleBatchDelete = () => {
    const deletableIds = userList
      .filter((item) => selectedRowKeys.includes(item.id) && !isAdminUser(item))
      .map((item) => item.id);

    if (deletableIds.length === 0) {
      Toast.warning('admin 账号不允许删除');
      return;
    }

    confirmAndDelete({
      title: `确认删除选中的 ${deletableIds.length} 个用户？`,
      content: '删除后无法恢复，请谨慎操作。',
      run: () => deleteMutation.mutateAsync(deletableIds),
      successMessage: '批量删除成功',
      onDeleted: () => setSelectedRowKeys([]),
    });
  };

  const departmentTreeData = useMemo<TreeNodeData[]>(
    () => departmentsToTreeData(allDepartments, { keepEmptyChildren: true }),
    [allDepartments]
  );

  const allDeptExpandedKeys = useMemo(
    () => allDepartments.map((item) => String(item.id)),
    [allDepartments]
  );

  // 首次加载完成后默认全展开；此后（keepAlive 页签切回 / 数据刷新触发 effect 重放）保持用户手动展开/折叠状态
  const deptTreeExpandInitedRef = useRef(false);
  useEffect(() => {
    if (deptTreeExpandInitedRef.current || allDepartments.length === 0) return;
    deptTreeExpandInitedRef.current = true;
    setDeptTreeExpandedKeys(allDeptExpandedKeys);
  }, [allDeptExpandedKeys, allDepartments.length]);

  const isAllDeptExpanded = isAllKeysExpanded(deptTreeExpandedKeys, allDeptExpandedKeys);

  function toggleDeptExpandAll() {
    setDeptTreeExpandedKeys(isAllDeptExpanded ? [] : allDeptExpandedKeys);
  }

  const positionOptionList = useMemo(
    () => allPositions.map((item) => ({ value: item.id, label: item.name })),
    [allPositions]
  );

  const openCreate = modal.openCreate;
  const openEdit = modal.openEdit;
  const openPassword = passwordModal.openEdit;
  const openDetail = useCallback((user: User) => {
    // 每次打开时刷新详情；列表行仅用于确定用户，不作为详情数据回填。
    void queryClient.invalidateQueries({ queryKey: userKeys.detail(user.id), refetchType: 'none' });
    setDetailUser(user);
    setDetailVisible(true);
  }, [queryClient]);

  const { mutateAsync: unlockUser } = unlockMutation;
  const handleUnlock = useCallback(async (id: number) => {
    await unlockUser({ params: { id } });
    Toast.success('已清除登录验证码要求');
  }, [unlockUser]);

  const { mutateAsync: kickUserSessions } = kickSessionsMutation;
  const { refetch: refetchUserList } = listQuery;

  // 列定义 memo 化：搜索框每次击键都会触发页面重渲染，
  // 若每次都重建 columns（含所有 render 闭包），表格会整体重渲染所有行
  const columns: ColumnProps<User>[] = useMemo(() => [
    { title: 'ID', dataIndex: 'id', width: 70 },
    {
      title: '用户',
      dataIndex: 'nickname',
      minWidth: 380,
      ellipsis: { showTitle: false },
      render: (_: unknown, record: User) => (
        <button
          type="button"
          className="users-detail-trigger"
          aria-label={`查看用户详情：${record.nickname}（${record.username}）`}
          onClick={(event) => {
            event.stopPropagation();
            openDetail(record);
          }}
        >
          <span
            title={record.isOnline ? '在线' : '离线'}
            style={{
              flexShrink: 0,
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: record.isOnline ? 'var(--semi-color-success)' : 'var(--semi-color-fill-2)',
              display: 'inline-block',
              boxShadow: record.isOnline ? '0 0 0 2px color-mix(in srgb, var(--semi-color-success) 20%, transparent)' : undefined,
            }}
          />
          <UserAvatar name={record.nickname || record.username} avatar={record.avatar} semiSize="extra-small" size={24} />
          <span className="users-detail-trigger__text" title={`${record.nickname || record.username}（${record.username}）`}>
            {record.nickname || record.username}（{record.username}）
          </span>
          {record.loginChallengeRequired && (
            <Tag size="small" color="orange" style={{ flexShrink: 0 }}>需验证码</Tag>
          )}
        </button>
      ),
    },
    {
      title: '手机号码',
      dataIndex: 'phone',
      width: 170,
      render: (v: string | null | undefined, record: User) => <SensitiveText entity="User" id={record.id} field="phone" value={v} />,
    },
    {
      title: '邮箱',
      dataIndex: 'email',
      width: 240,
      render: (v: string | null | undefined, record: User) => <SensitiveText entity="User" id={record.id} field="email" value={v} />,
    },
    {
      title: '部门',
      dataIndex: 'departmentName',
      width: 160,
      render: renderEllipsis,
    },
    overflowTagColumn<User>({
      title: '岗位',
      dataIndex: 'positions',
      width: 220,
      contentWidth: 188,
      getItems: (positions) => ((positions as Position[] | undefined) ?? [])
        .map((item) => ({ key: String(item.id), label: item.name })),
      tagColor: 'purple',
      popoverWidth: 200,
      empty: <Tag color="grey">无岗位</Tag>,
    }),
    overflowTagColumn<User>({
      title: '角色',
      dataIndex: 'roles',
      width: 260,
      contentWidth: 228,
      getItems: (roles) => (roles as Role[]).map((role) => ({ key: String(role.id), label: role.name })),
      tagColor: 'blue',
      popoverWidth: 240,
      empty: <Tag color="grey">无角色</Tag>,
    }),
    {
      title: '性别',
      dataIndex: 'gender',
      width: 80,
      render: (gender: string | null | undefined) => gender ? <DictTag dictCode="user_gender" value={gender} /> : null,
    },
    { ...dateTimeColumn('最近登录', 'lastLoginAt'), ...sortColumn('lastLoginAt') },
    dateTimeColumn('最近活跃', 'lastActiveAt'),
    { ...createdAtColumn, ...sortColumn('createdAt') },
    status.column(),
    createOperationColumn<User>({
      width: 180,
      desktopInlineKeys: ['edit', 'delete'],
      actions: (record) => {
        const isAdmin = isAdminUser(record);
        return [
          {
            key: 'edit',
            label: '编辑',
            hidden: !canEditProfile && !canEditOrganization && !canAssignRoles,
            onClick: () => {
              openEdit(record);
            },
          },
          // eslint-disable-next-line no-restricted-syntax -- 按权限条件拼装的动作数组，保留 createOperationColumn
          deleteAction({
            hidden: !hasPermission('system:user:delete'),
            disabled: isAdmin,
            disabledReason: 'admin 账号不允许删除',
            title: '确定要删除该用户吗？',
            run: () => deleteMutation.mutateAsync([record.id]),
          }),
          {
            key: 'avatar',
            label: '管理头像',
            hidden: !hasPermission('system:user:update'),
            onClick: () => {
              setAvatarUser(record);
              setAvatarModalVisible(true);
            },
          },
          {
            key: 'password',
            label: '修改密码',
            hidden: !hasPermission('system:user:credentials'),
            onClick: () => {
              openPassword(record);
            },
          },
          {
            key: 'preferences',
            label: '偏好设置',
            hidden: !hasPermission('system:user:update'),
            onClick: () => {
              setPreferencesUser(record);
              setPreferencesVisible(true);
            },
          },
          {
            key: 'unlock',
            label: '清除登录验证码要求',
            hidden: !record.loginChallengeRequired || !hasPermission('system:user:credentials'),
            onClick: () => handleUnlock(record.id),
          },
          {
            key: 'logs',
            label: '登录与操作记录',
            // 两个日志权限任一即可打开抽屉（只有权限的那个 tab 会渲染）
            hidden: !canViewUserLogs,
            onClick: () => {
              setLogsUser(record);
              setLogsVisible(true);
            },
          },
          {
            key: 'menu-permission',
            label: '页面与权限',
            hidden: !hasPermission('system:user:assign'),
            onClick: () => {
              setMenuPermUser(record);
              setMenuPermVisible(true);
            },
          },
          {
            key: 'assign-role',
            label: '分配角色',
            hidden: !canAssignRoles,
            onClick: () => {
              setRoleAssignUser(record);
              setRoleAssignIds(record.roles.map((r) => r.id));
              setRoleAssignVisible(true);
            },
          },
          {
            key: 'data-permission',
            label: '数据权限',
            hidden: !hasPermission('system:user:assign') || !canListDepartments,
            onClick: () => {
              setDataPermUser(record);
              setDataPermVisible(true);
            },
          },
          {
            key: 'relations',
            label: '关联信息',
            onClick: () => {
              setRelationUser(record);
            },
          },
          {
            key: 'impersonate',
            label: '模拟登录',
            dividerBefore: true,
            hidden: !canImpersonate(record),
            onClick: () => openImpersonate(record),
          },
          {
            key: 'force-logout',
            label: '强制下线',
            danger: true,
            dividerBefore: !canImpersonate(record),
            // 离线用户仍展示入口（便于发现该能力），但不可点击
            hidden: !hasPermission('system:session:forceLogout'),
            disabled: !record.isOnline,
            disabledReason: '该用户当前不在线',
            onClick: () => {
              confirmDanger({
                title: '强制下线',
                content: `确定要强制下线用户「${record.nickname}（${record.username}）」的全部会话吗？`,
                onOk: async () => {
                  await kickUserSessions({ params: { id: record.id } });
                  Toast.success('已强制下线');
                  void refetchUserList();
                },
              });
            },
          },
        ];
      },
    }),
  ], [hasPermission, canEditProfile, canEditOrganization, canAssignRoles, canListDepartments, status, deleteMutation, handleUnlock, kickUserSessions, refetchUserList, openEdit, openPassword, openDetail, canImpersonate, openImpersonate, canViewUserLogs, sortColumn]);

  const [showDeptTree, setShowDeptTree] = useState(false);
  const [isLayoutNarrow, setIsLayoutNarrow] = useState(false);

  const masterContent = (
    <div className="users-dept-sidebar">
      <MasterDetailLayout.Header
        className="users-dept-sidebar-title"
        style={{ padding: '10px 12px', minHeight: 44, marginBottom: 4 }}
        extra={(
          <Button
            className="users-dept-tree-action"
            theme="borderless"
            size="small"
            icon={isAllDeptExpanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
            onClick={toggleDeptExpandAll}
          >
            {isAllDeptExpanded ? '全部折叠' : '全部展开'}
          </Button>
        )}
      >
        <span className="users-dept-sidebar-title-text">组织架构</span>
      </MasterDetailLayout.Header>
      <Tree
        treeData={departmentTreeData}
        labelEllipsis
        renderLabel={(label, _node, searchWord) => (
          <span className="users-dept-tree-label" title={typeof label === 'string' ? label : undefined}>
            {typeof label === 'string' && searchWord ? (
              <Highlight sourceString={label} searchWords={[searchWord]} highlightClassName="semi-tree-option-highlight" component="span" />
            ) : label}
          </span>
        )}
        expandedKeys={deptTreeExpandedKeys}
        value={draftParams.departmentId === undefined ? undefined : String(draftParams.departmentId)}
        filterTreeNode
        showFilteredOnly
        searchPlaceholder="全部部门"
        onExpand={(expandedKeys) => {
          setDeptTreeExpandedKeys((expandedKeys as Array<string | number>).map(String));
        }}
        onSelect={(selectedKey) => {
          const key = selectedKey;
          const newDeptId = !key ? undefined : Number(key);
          const newParams = { ...draftParams, departmentId: newDeptId };
          applySearch(newParams);
          setShowDeptTree(false);
        }}
        style={{ width: '100%' }}
      />
    </div>
  );

  const renderDepartmentButton = (forceVisible = false) => canListDepartments && (
    <Button
      theme="borderless"
      icon={<Building2 size={14} />}
      onClick={() => setShowDeptTree(true)}
      style={{ display: forceVisible || isLayoutNarrow ? undefined : 'none' }}
    >
      按部门
    </Button>
  );

  const renderBatchActions = () => (
    <>
      {selectedDeletableCount > 0 && hasPermission('system:user:delete') && (
        <BatchDeleteButton count={selectedDeletableCount} onClick={handleBatchDelete} />
      )}
      {selectedNonAdminIds.length > 0 && (hasPermission('system:user:status') || hasPermission('system:user:credentials')) && (
        <>
          {hasPermission('system:user:status') && <BatchStatusButtons count={selectedNonAdminIds.length} onChange={handleBatchStatus} danger />}
          <Button disabled={!hasPermission('system:user:credentials')} theme="light" icon={<KeyRound size={14} />} onClick={() => setBatchPasswordModalVisible(true)}>
            批量修改密码 ({selectedNonAdminIds.length})
          </Button>
        </>
      )}
    </>
  );

  const renderImportButton = () => hasPermission('system:user:import') ? (
    <ImportButton
      entity="identity.users"
      title="用户"
      onFinished={() => void refetchUserList()}
    />
  ) : null;

  return (
    <div className="page-container page-container--stretch">
      <MasterDetailLayout
        master={masterContent}
        collapsed={canListDepartments ? undefined : true}
        collapsible={canListDepartments}
        showDetail={!canListDepartments || !showDeptTree}
        detail={
        <div className="users-content">
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索用户名/昵称" {...bindKeyword('keyword')} width={260} />}
        filters={(
          <>
            <KeywordInput placeholder="搜索手机号码" {...bindKeyword('phone')} width={180} />
            <KeywordInput placeholder="搜索邮箱" {...bindKeyword('email')} width={180} />
            {canListPositions && <FilterSelect
              placeholder="全部岗位"
              items={allPositions.map((position) => ({ value: position.id, label: position.name }))}
              {...bind('positionId')}
              width={140}
              filter
            />}
            <StatusSelect
              items={statusItems}
              {...bind('status')}
            />
            {canListRoles && <FilterSelect
              placeholder="全部角色"
              items={allRoles.map((role) => ({ value: role.id, label: role.name }))}
              {...bind('roleId')}
              width={160}
              filter
              loading={allRolesQuery.isFetching}
            />}
            <FilterSelect
              placeholder="在线状态"
              items={USER_ONLINE_STATUS_OPTIONS}
              {...bind('onlineStatus')}
              width={140}
            />
            <DateRangeFilter placeholder={["开始时间", "结束时间"]} {...bind('timeRange')} />
          </>
        )}
        onSearch={handleSearch}
        onReset={handleReset}
        create={<CreateButton permission="system:user:create" onClick={openCreate} />}
        actions={(
          <>
            {renderDepartmentButton()}
            {renderBatchActions()}
            <ExportButton entity="system.users" query={filterQuery} selectedIds={selectedRowKeys} pageIds={userList.map(user => user.id)} watermark={false} permission="system:user:export" />
            {renderImportButton()}
          </>
        )}
        filterTitle="用户筛选"
        actionTitle="用户操作"
      />

      <ConfigurableTable<User>
        columns={columns}
        onChange={(change) => changeSort(change, resetPage)}
        {...listTableProps(listQuery, {
          pagination: buildPagination,
          empty: '暂无数据',
          rowSelection: {
            selectedRowKeys,
            onChange: (keys) => {
              const nextKeys = (keys ?? []).map(Number);
              const nextKeySet = new Set(nextKeys);
              const adminIds = userList.filter((item) => isAdminUser(item)).map((item) => item.id);
              const filtered = nextKeys.filter((id) => !adminIds.includes(id));
              if (filtered.length < nextKeys.length && adminIds.some((id) => nextKeySet.has(id))) {
                Toast.warning('admin 账号不支持批量删除');
              }
              setSelectedRowKeys(filtered);
            },
          },
        })}
      />
        </div>
        }
        defaultSize={220}
        minSize={160}
        maxSize={400}
        onMasterBack={() => setShowDeptTree(false)}
        masterBackLabel="返回用户列表"
        onResponsiveChange={setIsLayoutNarrow}
        persistKey="users"
        style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
      />

      {detailUser && (
        <UserDetailModal userId={detailUser.id} visible={detailVisible} onClose={() => setDetailVisible(false)} />
      )}

      <EditFormModal modal={modal} okButtonProps={{ disabled: modal.detailLoading }} width={660}>
        {editingUser ? (
          <>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Input field="username" label="用户名" disabled />
              </Col>
              <Col span={12}>
                <Form.Input field="nickname" label="昵称" placeholder="请输入昵称" disabled={!canEditProfile} rules={[{ required: true, message: '请输入昵称' }]} />
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <SensitiveFormInput
                  control={sensitiveFields}
                  field="phone"
                  label="手机号码"
                  disabled={!canEditProfile}
                  placeholder="请输入手机号码"
                  rules={[{ pattern: /^1[3-9]\d{9}$/, message: '请输入正确的手机号码' }]}
                />
              </Col>
            </Row>
          </>
        ) : (
          <>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Input field="username" label="用户名" placeholder="请输入用户名" rules={[{ required: true, message: '请输入用户名' }]} />
              </Col>
              <Col span={12}>
                <Form.Input field="nickname" label="昵称" placeholder="请输入昵称" rules={[{ required: true, message: '请输入昵称' }]} />
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <FormPasswordInput
                  field="password"
                  label="密码"
                  placeholder="请输入密码"
                  rules={[{ required: true, message: '请输入密码' }]}
                  onChange={(v) => setCreatePwdVal(String(v ?? ''))}
                  helpText={<PasswordStrengthMeter password={createPwdVal} policy={passwordPolicy} />}
                />
              </Col>
              <Col span={12}>
                <Form.Input
                  field="phone"
                  label="手机号码"
                  placeholder="请输入手机号码"
                  rules={[{ pattern: /^1[3-9]\d{9}$/, message: '请输入正确的手机号码' }]}
                />
              </Col>
            </Row>
          </>
        )}
        <Row gutter={16}>
          <Col span={12}>
            <SensitiveFormInput
              control={sensitiveFields}
              field="email"
              label="邮箱"
              disabled={Boolean(editingUser) && !canEditProfile}
              placeholder="请输入邮箱"
              rules={[{ type: 'email', message: '邮箱格式不正确' }]}
            />
          </Col>
          {canEditOrganization && (
            <Col span={12}>
              <Form.TreeSelect
                field="departmentId"
                label="所属部门"
                style={{ width: '100%' }}
                treeData={departmentTreeData}
                placeholder="请选择所属部门"
                filterTreeNode
                showClear
              />
            </Col>
          )}
        </Row>
        {(canEditOrganization || canAssignRoles) && (
          <Row gutter={16}>
            {canEditOrganization && (
              <Col span={12}>
                <Form.Select
                  field="positionIds"
                  label="岗位"
                  style={{ width: '100%' }}
                  multiple
                  filter
                  showClear
                  optionList={positionOptionList}
                  placeholder="请选择岗位"
                  maxTagCount={2}
                  showRestTagsPopover
                />
              </Col>
            )}
            {canAssignRoles && (
              <Col span={12}>
                <Form.Select
                  field="roleIds"
                  label="角色"
                  style={{ width: '100%' }}
                  multiple
                  filter
                  showClear={protectedSuperRoleId(editingUser) === undefined}
                  optionList={allRoles.map(role => ({ value: role.id, label: role.name, disabled: role.id === protectedSuperRoleId(editingUser) }))}
                  placeholder="请选择角色"
                  maxTagCount={2}
                  showRestTagsPopover
                />
              </Col>
            )}
          </Row>
        )}
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="gender"
              label="性别"
              disabled={Boolean(editingUser) && !canEditProfile}
              style={{ width: '100%' }}
              showClear
              optionList={genderOptions}
              placeholder="请选择性别"
            />
          </Col>
          <Col span={12}>
            <Form.DatePicker
              field="birthDate"
              label="出生日期"
              disabled={Boolean(editingUser) && !canEditProfile}
              type="date"
              style={{ width: '100%' }}
              placeholder="请选择出生日期"
              showClear
            />
          </Col>
        </Row>
      </EditFormModal>

      <EditFormModal modal={passwordModal} title={passwordModal.editing ? `修改密码 - ${passwordModal.editing.nickname}` : '修改密码'} onCancel={() => { passwordModal.close(); setEditPwdVal(''); }} width={420}>
        <FormPasswordInput
          field="password"
          label="新密码"
          placeholder="请输入新密码"
          rules={[
            { required: true, message: '请输入新密码' },
            { min: 6, message: '密码至少 6 个字符' },
          ]}
          onChange={(v) => setEditPwdVal(String(v ?? ''))}
          helpText={<PasswordStrengthMeter password={editPwdVal} policy={passwordPolicy} />}
        />
        <FormPasswordInput
          field="confirmPassword"
          label="确认密码"
          placeholder="请再次输入新密码"
          rules={[{ required: true, message: '请确认新密码' }]}
        />
      </EditFormModal>

      <ImpersonateModal modal={impersonateModal} />

      {/* 批量修改密码 */}
      <AppModal
        title={`批量修改密码（共 ${selectedNonAdminIds.length} 个用户）`}
        visible={batchPasswordModalVisible}
        onCancel={() => { setBatchPasswordModalVisible(false); batchPasswordFormApi.current?.setValues({ password: '', confirmPassword: '' }); setBatchPwdVal(''); }}
        confirmLoading={batchPasswordMutation.isPending}
        onOk={async () => {
          if (!batchPasswordFormApi.current) return;
          try {
            const values = await batchPasswordFormApi.current.validate() as unknown as { password: string; confirmPassword: string };
            if (values.password !== values.confirmPassword) {
              batchPasswordFormApi.current.setError('confirmPassword', '两次密码输入不一致');
              return;
            }
            await batchPasswordMutation.mutateAsync({ body: { ids: selectedNonAdminIds, password: values.password } });
            Toast.success('密码修改成功');
            setBatchPasswordModalVisible(false);
            batchPasswordFormApi.current.setValues({ password: '', confirmPassword: '' });
            setBatchPwdVal('');
            setSelectedRowKeys([]);
          } catch {
            // validation failed
          }
        }}
      >
        <Form
          getFormApi={(api) => { batchPasswordFormApi.current = api; }}
          labelPosition="left"
          labelWidth={90}
        >
          <FormPasswordInput
            field="password"
            label="新密码"
            placeholder={passwordPolicy ? formatPasswordPolicyHint(passwordPolicy) : '请输入新密码'}
            rules={[{ required: true, message: '请输入新密码' }]}
            onChange={(v) => setBatchPwdVal(String(v ?? ''))}
            helpText={<PasswordStrengthMeter password={batchPwdVal} policy={passwordPolicy} />}
          />
          <FormPasswordInput
            field="confirmPassword"
            label="确认密码"
            placeholder="请再次输入新密码"
            rules={[{ required: true, message: '请确认密码' }]}
          />
        </Form>
      </AppModal>

      {/* 管理头像 */}
      {avatarUser && (
        <UserAvatarModal
          visible={avatarModalVisible}
          user={avatarUser}
          onClose={() => setAvatarModalVisible(false)}
          onUpdated={(updated) => {
            void listQuery.refetch();
            setAvatarUser(updated);
            updateUser(updated);
          }}
        />
      )}

      {/* 偏好设置 */}
      {preferencesUser && (
        <UserPreferencesModal
          userId={preferencesUser.id}
          userName={`${preferencesUser.nickname || preferencesUser.username}（${preferencesUser.username}）`}
          visible={preferencesVisible}
          onClose={() => setPreferencesVisible(false)}
        />
      )}

      {/* 登录与操作记录 */}
      {logsUser && (
        <UserLogsSheet
          visible={logsVisible}
          userId={logsUser.id}
          userName={`${logsUser.nickname || logsUser.username}（${logsUser.username}）`}
          canViewLoginLogs={canViewLoginLogs}
          canViewOperationLogs={canViewOperationLogs}
          onClose={() => setLogsVisible(false)}
        />
      )}

      {/* 关联信息（原列表列，移入更多菜单） */}
      {relationUser && (
        <Suspense fallback={null}>
          <EntityContextSheet
            entityRef={{ type: 'identity.user', key: String(relationUser.id) }}
            onClose={() => setRelationUser(null)}
          />
        </Suspense>
      )}

      {/* 用户菜单权限 */}
      {menuPermUser && (
        <UserMenuPermissionModal
          userId={menuPermUser.id}
          userName={menuPermUser.nickname || menuPermUser.username}
          visible={menuPermVisible}
          onClose={() => setMenuPermVisible(false)}
        />
      )}

      {/* 用户数据权限 */}
      {dataPermUser && (
        <UserDataScopeModal
          userId={dataPermUser.id}
          userName={dataPermUser.nickname || dataPermUser.username}
          visible={dataPermVisible}
          deptTree={allDepartments}
          onClose={() => setDataPermVisible(false)}
        />
      )}

      {/* 分配角色 */}
      <AppModal
        title={`分配角色——${roleAssignUser?.nickname || roleAssignUser?.username || ''}`}
        visible={roleAssignVisible}
        onCancel={() => setRoleAssignVisible(false)}
        confirmLoading={assignRolesMutation.isPending}
        okButtonProps={{ disabled: !allRolesQuery.isSuccess }}
        onOk={async () => {
          if (!roleAssignUser) return;
          const protectedRoleId = protectedSuperRoleId(roleAssignUser);
          if (protectedRoleId !== undefined && !roleAssignIds.includes(protectedRoleId)) {
            Toast.warning('不能移除 admin 管理员用户的超级管理员角色');
            return;
          }
          await assignRolesMutation.mutateAsync({ params: { id: roleAssignUser.id }, body: { roleIds: roleAssignIds } });
          Toast.success('角色分配成功');
          setRoleAssignVisible(false);
        }}
        okText="保存"
        cancelText="取消"
        width={480}
      >
        <div>
          <div style={{ marginBottom: 6, fontSize: 13, fontWeight: 600 }}>直接分配角色</div>
          <Select
            multiple
            filter
            showClear={protectedSuperRoleId(roleAssignUser) === undefined}
            style={{ width: '100%' }}
            maxTagCount={2} showRestTagsPopover
            value={roleAssignIds}
            onChange={(v) => setRoleAssignIds((v as number[]) ?? [])}
            optionList={allRoles.map((r) => ({ value: r.id, label: r.name, disabled: r.id === protectedSuperRoleId(roleAssignUser) }))}
            placeholder="请选择要分配的角色"
          />
        </div>
        <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--semi-color-border)' }}>
          <div style={{ marginBottom: 6, fontSize: 13, fontWeight: 600 }}>用户组继承角色</div>
          <div style={{ marginBottom: 8, fontSize: 12, color: 'var(--semi-color-text-2)' }}>
            以下角色由用户组自动继承，只能在用户组中调整。
          </div>
          {roleEffectivePermissionsQuery.isFetching ? (
            <div style={{ color: 'var(--semi-color-text-2)', fontSize: 12 }}>正在加载继承关系…</div>
          ) : roleEffectivePermissionsQuery.data?.inheritedRoles.length ? (
            <Space spacing={6} wrap>
              {roleEffectivePermissionsQuery.data.inheritedRoles.map((role) => (
                <Tag key={role.id} color="orange" style={{ marginBottom: 4 }}>
                  {role.name}（来自：{role.groupNames.join('、')}）
                </Tag>
              ))}
            </Space>
          ) : (
            <div style={{ color: 'var(--semi-color-text-2)', fontSize: 12 }}>暂无用户组继承角色</div>
          )}
        </div>
      </AppModal>
    </div>
  );
}
