import { useState } from 'react';
import {
  Button,
  Form,
  Input,
  Modal,
  Space,
  Tag,
  Toast,
  Banner,
  Typography,
  Empty,
  Select,
  Divider,
} from '@douyinfe/semi-ui';
import { Plus, Trash2, FlaskConical } from 'lucide-react';
import type { MpConditionalMenu, MpMenuButton, MpMenuMatchRule } from '@zenith/shared/mp';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { SearchToolbar } from '@/components/SearchToolbar';
import { AppModal } from '@/components/AppModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { confirmAndDelete, listTableProps } from '@/components/list-page';
import { usePagination } from '@/hooks/usePagination';
import { useMpAccounts } from './useMpAccounts';
import { MpAccountRequiredBanner } from './MpAccountRequiredBanner';
import { MpAccountSwitcher } from './MpAccountSwitcher';
import {
  useDeleteMpConditionalMenu,
  useMpConditionalMenus,
  usePublishMpConditionalMenu,
  useSaveMpConditionalMenu,
  useTryMatchMpConditionalMenu,
  type MpConditionalMenuSaveValues,
} from '@/hooks/queries/mp-menu';
import { CreateButton, RefreshButton } from '@/components/toolbar-controls';
import { abortSubmit } from '@/lib/abort-submit';
import { EditFormSheet } from '@/components/EditFormModal';

const { Text } = Typography;

const SEX_OPTIONS = [
  { label: '不限', value: '' },
  { label: '男', value: '1' },
  { label: '女', value: '2' },
];
const PLATFORM_OPTIONS = [
  { label: '不限', value: '' },
  { label: 'iOS', value: '1' },
  { label: 'Android', value: '2' },
  { label: 'PC', value: '3' },
];
const BTN_TYPES = [
  { label: '跳转网页(view)', value: 'view' },
  { label: '点击事件(click)', value: 'click' },
  { label: '小程序(miniprogram)', value: 'miniprogram' },
  { label: '扫码(scancode_waitmsg)', value: 'scancode_waitmsg' },
  { label: '父级菜单(无动作)', value: '' },
];

function ruleSummary(r: MpMenuMatchRule): string {
  const parts: string[] = [];
  if (r.tagId) parts.push(`标签#${r.tagId}`);
  if (r.sex) parts.push(r.sex === '1' ? '男' : '女');
  if (r.clientPlatformType) parts.push(['', 'iOS', 'Android', 'PC'][Number(r.clientPlatformType)] ?? '');
  const region = [r.country, r.province, r.city].filter(Boolean).join('/');
  if (region) parts.push(region);
  if (r.language) parts.push(r.language);
  return parts.length ? parts.join(' · ') : '全部用户';
}

interface EditableButton extends MpMenuButton {
  sub_button?: EditableButton[];
}

/** 表单把匹配规则各字段平铺在名称旁 */
interface ConditionalMenuFormValues extends MpMenuMatchRule {
  name?: string;
}

/** 极简两级按钮编辑器（微信菜单固定两级） */
function ButtonEditor({ value, onChange }: { value: EditableButton[]; onChange: (v: EditableButton[]) => void }) {
  const update = (idx: number, patch: Partial<EditableButton>) => {
    const next = value.map((b, i) => (i === idx ? { ...b, ...patch } : b));
    onChange(next);
  };
  const updateSub = (i: number, j: number, patch: Partial<EditableButton>) => {
    const next = value.map((b, bi) =>
      bi === i ? { ...b, sub_button: (b.sub_button ?? []).map((s, si) => (si === j ? { ...s, ...patch } : s)) } : b,
    );
    onChange(next);
  };
  const valueField = (b: EditableButton, set: (p: Partial<EditableButton>) => void) => {
    if (b.type === 'view')
      return <Input size="small" placeholder="网页 URL" value={b.url} onChange={(v) => set({ url: v })} />;
    if (b.type === 'miniprogram')
      return (
        <Input size="small" placeholder="小程序 pagepath" value={b.pagepath} onChange={(v) => set({ pagepath: v })} />
      );
    if (b.type && b.type !== '')
      return <Input size="small" placeholder="事件 key" value={b.key} onChange={(v) => set({ key: v })} />;
    return null;
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {value.map((b, i) => (
        <div key={i}>
          <Space wrap align="center">
            <Input
              size="small"
              style={{ width: 130 }}
              placeholder="一级菜单名"
              value={b.name}
              onChange={(v) => update(i, { name: v })}
            />
            <Select
              size="small"
              style={{ width: 160 }}
              value={b.type ?? ''}
              optionList={BTN_TYPES}
              onChange={(v) => update(i, { type: v as string })}
            />
            <div style={{ width: 200 }}>{valueField(b, (p) => update(i, p))}</div>
            <Button
              size="small"
              theme="borderless"
              type="tertiary"
              onClick={() =>
                update(i, { sub_button: [...(b.sub_button ?? []), { name: '子菜单', type: 'view', url: '' }] })
              }
              disabled={(b.sub_button?.length ?? 0) >= 5}
            >
              +子菜单
            </Button>
            <Button
              size="small"
              theme="borderless"
              type="danger"
              icon={<Trash2 size={12} />}
              onClick={() => onChange(value.filter((_, x) => x !== i))}
            />
          </Space>
          {(b.sub_button ?? []).map((s, j) => (
            <Space wrap align="center" key={j} style={{ marginTop: 6, marginLeft: 20 }}>
              <Input
                size="small"
                style={{ width: 120 }}
                placeholder="子菜单名"
                value={s.name}
                onChange={(v) => updateSub(i, j, { name: v })}
              />
              <Select
                size="small"
                style={{ width: 160 }}
                value={s.type ?? 'view'}
                optionList={BTN_TYPES.filter((t) => t.value !== '')}
                onChange={(v) => updateSub(i, j, { type: v as string })}
              />
              <div style={{ width: 200 }}>{valueField(s, (p) => updateSub(i, j, p))}</div>
              <Button
                size="small"
                theme="borderless"
                type="danger"
                icon={<Trash2 size={12} />}
                onClick={() => update(i, { sub_button: (b.sub_button ?? []).filter((_, x) => x !== j) })}
              />
            </Space>
          ))}
        </div>
      ))}
      {value.length < 3 && (
        <Button
          size="small"
          icon={<Plus size={12} />}
          onClick={() => onChange([...value, { name: '菜单', type: 'view', url: '' }])}
        >
          添加一级菜单
        </Button>
      )}
    </div>
  );
}

export default function MpConditionalMenusPage() {
  const { hasPermission: can } = usePermission();
  const { accounts, currentId, setCurrentId, loading: accountsLoading } = useMpAccounts();

  const { buildPagination } = usePagination({ urlKey: 'list' });
  const listQuery = useMpConditionalMenus(currentId);
  const [buttons, setButtons] = useState<EditableButton[]>([]);
  const [matchVisible, setMatchVisible] = useState(false);
  const [matchUserId, setMatchUserId] = useState('');
  const [matchResult, setMatchResult] = useState<MpMenuButton[] | null>(null);
  const saveMutation = useSaveMpConditionalMenu();
  const publishMutation = usePublishMpConditionalMenu();
  const deleteMutation = useDeleteMpConditionalMenu();
  const tryMatchMutation = useTryMatchMpConditionalMenu();
  const matching = tryMatchMutation.isPending;

  const modal = useEditModal<MpConditionalMenu, ConditionalMenuFormValues, MpConditionalMenuSaveValues>({
    entityName: '个性化菜单',
    save: saveMutation,
    defaults: { name: '' },
    toValues: (record) => ({ name: record.name, ...record.matchRule }),
    beforeSave: (values) => {
      if (!currentId) abortSubmit('validation');
      if (buttons.length === 0) {
        Toast.warning('请至少添加一个一级菜单');
        abortSubmit('validation');
      }
      const matchRule: MpMenuMatchRule = {
        tagId: values.tagId || undefined,
        sex: values.sex || undefined,
        country: values.country || undefined,
        province: values.province || undefined,
        city: values.city || undefined,
        clientPlatformType: values.clientPlatformType || undefined,
        language: values.language || undefined,
      };
      if (!Object.values(matchRule).some(Boolean)) {
        Toast.warning('请至少设置一个匹配条件');
        abortSubmit('validation');
      }
      return { accountId: currentId, name: values.name ?? '', buttons, matchRule };
    },
    successMessage: ({ isEdit }) => (isEdit ? '已保存' : '已创建'),
    labelWidth: 110,
  });

  const openCreate = () => {
    setButtons([{ name: '菜单', type: 'view', url: '' }]);
    modal.openCreate();
  };
  const openEdit = (r: MpConditionalMenu) => {
    setButtons((r.buttons as EditableButton[]) ?? []);
    modal.openEdit(r);
  };

  const handlePublish = (r: MpConditionalMenu) => {
    Modal.confirm({
      title: `发布「${r.name}」？`,
      content: '将向微信下发该个性化菜单。',
      onOk: async () => {
        await publishMutation.mutateAsync({ params: { id: r.id } });
        Toast.success('已发布');
      },
    });
  };

  const handleDelete = (r: MpConditionalMenu) => {
    confirmAndDelete({
      title: `删除「${r.name}」？`,
      content: '将同时删除微信侧个性化菜单。',
      run: () => deleteMutation.mutateAsync({ params: { id: r.id } }),
      successMessage: '已删除',
    });
  };

  const handleTryMatch = async () => {
    if (!currentId || !matchUserId.trim()) {
      Toast.warning('请输入 openid 或微信号');
      return;
    }
    const data = await tryMatchMutation.mutateAsync({ body: { accountId: currentId, userId: matchUserId.trim() } });
    setMatchResult(data.buttons ?? []);
  };

  const columns = [
    { title: '名称', dataIndex: 'name', minWidth: 160 },
    {
      title: '匹配规则',
      dataIndex: 'matchRule',
      width: 240,
      render: (r: MpMenuMatchRule) => <Text type="tertiary">{ruleSummary(r)}</Text>,
    },
    // 表头「一级按钮数」5 字约 70px，原 100 定宽（可用 68）装不下会折成两行
    { title: '一级按钮数', dataIndex: 'buttons', width: 120, render: (b: MpMenuButton[]) => b?.length ?? 0 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      fixed: 'right' as const,
      render: (s: string) => (
        <Tag color={s === 'published' ? 'green' : 'grey'} type="light">
          {s === 'published' ? '已发布' : '草稿'}
        </Tag>
      ),
    },
    createOperationColumn<MpConditionalMenu>({
      width: 210,
      desktopInlineKeys: ['edit', 'publish', 'delete'],
      menuAriaLabel: '个性化菜单操作',
      actions: (record) => [
        { key: 'edit', label: '编辑', hidden: !can('mp:condmenu:update'), onClick: () => openEdit(record) },
        { key: 'publish', label: '发布', hidden: !can('mp:condmenu:publish'), onClick: () => handlePublish(record) },
        {
          key: 'delete',
          label: '删除',
          danger: true,
          hidden: !can('mp:condmenu:delete'),
          onClick: () => handleDelete(record),
        },
      ],
    }),
  ];

  const accountFilter = (
    <MpAccountSwitcher accounts={accounts} value={currentId} onChange={setCurrentId} loading={accountsLoading} />
  );
  const refreshButton = <RefreshButton onClick={() => void listQuery.refetch()} loading={listQuery.isFetching} />;
  const createButton = (
    <CreateButton permission="mp:condmenu:create" onClick={openCreate} disabled={!currentId}>
      新增个性化菜单
    </CreateButton>
  );
  const matchButton = can('mp:condmenu:update') ? (
    <Button
      icon={<FlaskConical size={14} />}
      disabled={!currentId}
      onClick={() => {
        setMatchResult(null);
        setMatchUserId('');
        setMatchVisible(true);
      }}
    >
      匹配测试
    </Button>
  ) : null;

  return (
    <div className="page-container">
      <SearchToolbar
        primary={
          <>
            {accountFilter}
            {refreshButton}
            {matchButton}
            {createButton}
          </>
        }
        mobilePrimary={
          <>
            {refreshButton}
            {createButton}
          </>
        }
        mobileFilters={accountFilter}
        mobileActions={matchButton}
        filterTitle="个性化菜单筛选"
        actionTitle="个性化菜单操作"
        onFilterApply={() => void listQuery.refetch()}
      />

      <MpAccountRequiredBanner loading={accountsLoading} accountCount={accounts.length} />
      <Banner
        type="info"
        fullMode={false}
        description="个性化菜单按匹配规则（标签/性别/地区/客户端/语言）向不同人群下发不同菜单；未命中任何个性化菜单的用户将看到默认自定义菜单。"
        style={{ marginBottom: 12 }}
      />

      <ConfigurableTable columns={columns} {...listTableProps(listQuery, { pagination: buildPagination })} />

      <EditFormSheet modal={modal} width={680}>
        <Form.Input
          field="name"
          label="名称"
          rules={[{ required: true, message: '请输入名称' }]}
          placeholder="便于识别，如：女性用户菜单"
        />
        <Divider margin="8px" align="left">
          <Text type="tertiary" size="small">
            匹配规则（至少一项）
          </Text>
        </Divider>
        <Form.Input field="tagId" label="标签ID" placeholder="微信标签 id（可在标签管理查看）" />
        <Form.Select field="sex" label="性别" optionList={SEX_OPTIONS} style={{ width: '100%' }} />
        <Form.Select
          field="clientPlatformType"
          label="客户端"
          optionList={PLATFORM_OPTIONS}
          style={{ width: '100%' }}
        />
        <Space>
          <Form.Input field="country" label="国家" labelWidth={50} placeholder="中国" />
          <Form.Input field="province" label="省" labelWidth={40} placeholder="广东" />
          <Form.Input field="city" label="市" labelWidth={40} placeholder="深圳" />
        </Space>
        <Form.Input field="language" label="语言" placeholder="zh_CN" />
        <Divider margin="8px" align="left">
          <Text type="tertiary" size="small">
            菜单按钮（最多 3 个一级，每个最多 5 个子菜单）
          </Text>
        </Divider>
        <ButtonEditor value={buttons} onChange={setButtons} />
      </EditFormSheet>

      <AppModal
        title="个性化菜单匹配测试"
        visible={matchVisible}
        onOk={() => void handleTryMatch()}
        okText="测试"
        confirmLoading={matching}
        onCancel={() => setMatchVisible(false)}
        width={480}
      >
        <Space style={{ width: '100%' }}>
          <Input
            value={matchUserId}
            onChange={setMatchUserId}
            placeholder="输入 openid 或微信号"
            style={{ width: 320 }}
            onEnterPress={() => void handleTryMatch()}
          />
        </Space>
        {matchResult && (
          <div style={{ marginTop: 12 }}>
            <Text type="tertiary" size="small">
              命中菜单按钮：
            </Text>
            {matchResult.length === 0 ? (
              <Empty description="未命中个性化菜单（将使用默认菜单）" style={{ padding: 16 }} />
            ) : (
              <ul style={{ margin: '8px 0', paddingLeft: 20 }}>
                {matchResult.map((b, i) => (
                  <li key={i}>
                    {b.name}
                    {b.sub_button?.length ? `（${b.sub_button.map((s) => s.name).join('、')}）` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </AppModal>
    </div>
  );
}
