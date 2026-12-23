import { useListKeyword } from '@/lib/page-search';
import { textSorter } from '@/utils/table-sorters';
import { useMemo } from 'react';
import { Banner, Button, Empty, Form, Tag, Toast } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { RefreshCw, Shield, ShieldOff } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import PageLoading from '@/components/PageLoading';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { deleteAction, InstantFilterToolbar } from '@/components/list-page';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  useAddFirewallRule,
  useDeleteFirewallRule,
  useFirewallRules,
  useFirewallStatus,
  useDisableFirewall,
  useEnableFirewall,
} from '@/hooks/queries/firewall';
import type { AddFirewallRuleInput, FirewallRule } from '@zenith/shared/ops';
import {
  FIREWALL_DIRECTION_LABELS,
  FIREWALL_PROTOCOL_LABELS,
  FIREWALL_RULE_TYPE_LABELS,
  FIREWALL_TYPE_LABELS,
} from '@zenith/shared/ops';
import { CreateButton } from '@/components/toolbar-controls';
import { KeywordInput } from '@/components/search-filters';
import { HostSelector } from '@/components/HostSelector';
import { useOpsListHostSelection } from '@/hooks/useOpsHostSelection';
import { StatCard, StatGrid } from '@/components/charts/StatCard';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { EditFormModal } from '@/components/EditFormModal';

const RULE_TYPE_COLORS: Record<FirewallRule['type'], 'green' | 'red' | 'orange'> = {
  allow: 'green',
  deny: 'red',
  reject: 'orange',
};
const EMPTY_RULES: FirewallRule[] = [];

interface FirewallRuleModalRecord {
  id: number;
}

export default function FirewallPage() {
  const { hasPermission } = usePermission();
  const canManage = hasPermission('system:firewall:manage');
  const [hostId, setHostId] = useOpsListHostSelection();
  const canManageCurrent = canManage && hostId == null;

  const [keyword, setKeyword] = useListKeyword('rules');
  const statusQuery = useFirewallStatus(hostId);
  const rulesQuery = useFirewallRules(hostId);
  const addRuleMutation = useAddFirewallRule();
  const deleteRuleMutation = useDeleteFirewallRule();
  const enableFirewallMutation = useEnableFirewall();
  const disableFirewallMutation = useDisableFirewall();
  const togglingFirewall = enableFirewallMutation.isPending || disableFirewallMutation.isPending;
  const status = statusQuery.data ?? null;
  const rules = rulesQuery.data?.rules ?? EMPTY_RULES;
  const fetchAll = async () => {
    await Promise.all([statusQuery.refetch(), rulesQuery.refetch()]);
  };
  const ruleModal = useEditModal<FirewallRuleModalRecord, AddFirewallRuleInput>({
    entityName: '防火墙规则',
    save: {
      mutateAsync: async ({ values }) => {
        await addRuleMutation.mutateAsync({
          query: {},
          body: {
            ...values,
            from: values.from?.trim() || 'any',
            to: values.to?.trim() || 'any',
            comment: values.comment?.trim() || undefined,
          },
        });
        return { id: 0 };
      },
      isPending: addRuleMutation.isPending,
    },
    defaults: {
      type: 'allow',
      protocol: 'tcp',
      port: '',
      from: 'any',
      to: 'any',
      direction: 'in',
      comment: '',
    },
    successMessage: () => '规则已添加',
  });

  const filteredRules = useMemo(() => {
    const lowerKeyword = keyword.trim().toLowerCase();
    if (!lowerKeyword) return rules;
    return rules.filter(
      (rule) =>
        rule.port.toLowerCase().includes(lowerKeyword) ||
        rule.from.toLowerCase().includes(lowerKeyword) ||
        rule.to.toLowerCase().includes(lowerKeyword) ||
        rule.type.toLowerCase().includes(lowerKeyword) ||
        rule.protocol.toLowerCase().includes(lowerKeyword) ||
        rule.direction.toLowerCase().includes(lowerKeyword) ||
        (rule.comment ?? '').toLowerCase().includes(lowerKeyword),
    );
  }, [keyword, rules]);

  async function handleToggle(enabled: boolean) {
    await (enabled ? enableFirewallMutation : disableFirewallMutation).mutateAsync({ query: {} });
    Toast.success(enabled ? '防火墙已启用' : '防火墙已关闭');
  }

  const columns: ColumnProps<FirewallRule>[] = [
    {
      title: '规则类型',
      dataIndex: 'type',
      width: 100,
      render: (value: FirewallRule['type']) => (
        <Tag color={RULE_TYPE_COLORS[value]} size="small">
          {FIREWALL_RULE_TYPE_LABELS[value]}
        </Tag>
      ),
    },
    {
      title: '协议',
      dataIndex: 'protocol',
      sorter: textSorter((row: FirewallRule) => row.protocol),
      width: 90,
      render: (value: FirewallRule['protocol']) => (
        <Tag color="blue" size="small" type="light">
          {FIREWALL_PROTOCOL_LABELS[value]}
        </Tag>
      ),
    },
    {
      title: '端口',
      dataIndex: 'port',
      width: 110,
      render: (value: string) => <span style={{ fontFamily: 'monospace' }}>{value}</span>,
    },
    { title: '来源', dataIndex: 'from', sorter: textSorter((row: FirewallRule) => row.from), width: 180 },
    { title: '目标', dataIndex: 'to', sorter: textSorter((row: FirewallRule) => row.to), width: 180 },
    {
      title: '方向',
      dataIndex: 'direction',
      width: 90,
      render: (value: FirewallRule['direction']) => (
        <Tag size="small" type="ghost">
          {FIREWALL_DIRECTION_LABELS[value]}
        </Tag>
      ),
    },
    {
      title: '备注',
      dataIndex: 'comment',
      render: (value: string | null) => value ?? <span style={{ color: 'var(--semi-color-text-2)' }}>—</span>,
    },
    createOperationColumn<FirewallRule>({
      width: 100,
      emptyContent: <span style={{ color: 'var(--semi-color-text-2)' }}>—</span>,
      actions: (record) => [
        {
          ...deleteAction({
            hidden: !canManageCurrent,
            title: '确定要删除该规则吗？',
            run: () => deleteRuleMutation.mutateAsync({ params: { id: record.id }, query: {} }),
            successMessage: '规则已删除',
          }),
          loading: deleteRuleMutation.isPending && deleteRuleMutation.variables?.params.id === record.id,
        },
      ],
    }),
  ];

  return (
    <div className="page-container">
      {hostId != null && (
        <Banner
          type="info"
          fullMode={false}
          closeIcon={null}
          description="远端防火墙仅提供只读状态与规则查看，禁止远程变更以避免误封 SSH 恢复通道。"
          style={{ marginBottom: 12 }}
        />
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <HostSelector value={hostId} onChange={setHostId} />
        <Button
          icon={<RefreshCw size={14} />}
          loading={statusQuery.isFetching || rulesQuery.isFetching}
          onClick={() => void fetchAll()}
        >
          刷新
        </Button>
        {canManageCurrent &&
          status &&
          (status.enabled ? (
            <Button
              type="danger"
              icon={<ShieldOff size={14} />}
              loading={togglingFirewall}
              onClick={() => void handleToggle(false)}
            >
              禁用
            </Button>
          ) : (
            <Button
              type="primary"
              icon={<Shield size={14} />}
              loading={togglingFirewall}
              onClick={() => void handleToggle(true)}
            >
              启用
            </Button>
          ))}
      </div>
      <div style={{ marginBottom: 16 }}>
        {statusQuery.isLoading ? (
          <PageLoading inline />
        ) : status ? (
          <StatGrid minItemWidth={170}>
            <StatCard title="防火墙类型" value={FIREWALL_TYPE_LABELS[rulesQuery.data?.type ?? status.type]} />
            <StatCard
              title="运行状态"
              value={status.enabled ? '已启用' : '已关闭'}
              accent={status.enabled ? 'var(--semi-color-success)' : 'var(--semi-color-text-2)'}
            />
            <StatCard title="版本" value={status.version ?? EMPTY_PLACEHOLDER} />
            <StatCard title="默认入站" value={status.defaultIncoming ?? EMPTY_PLACEHOLDER} />
            <StatCard title="默认出站" value={status.defaultOutgoing ?? EMPTY_PLACEHOLDER} />
          </StatGrid>
        ) : (
          <Empty description="防火墙状态加载失败" />
        )}
      </div>

      <InstantFilterToolbar
        primary={
          <KeywordInput placeholder="搜索端口/来源/目标/备注" value={keyword} onChange={setKeyword} width={240} />
        }
        onRefresh={() => void fetchAll()}
        refreshing={rulesQuery.isFetching}
        onReset={() => {
          setKeyword('');
          void fetchAll();
        }}
        actions={canManageCurrent && <CreateButton onClick={ruleModal.openCreate}>新增规则</CreateButton>}
        actionTitle="防火墙操作"
      />

      <ConfigurableTable
        bordered
        rowKey="id"
        clientSortKey="rules"
        columns={columns}
        dataSource={filteredRules}
        loading={rulesQuery.isFetching}
        onRefresh={() => void fetchAll()}
        refreshLoading={rulesQuery.isFetching}
        empty="暂无防火墙规则"
        pagination={{ pageSize: 20, showSizeChanger: true }}
      />

      <EditFormModal modal={ruleModal} okText="保存" width={620}>
        <Form.Select
          field="type"
          label="规则类型"
          style={{ width: '100%' }}
          optionList={[
            { label: '允许', value: 'allow' },
            { label: '拒绝', value: 'deny' },
            { label: '拒止', value: 'reject' },
          ]}
          rules={[{ required: true, message: '请选择规则类型' }]}
        />
        <Form.Select
          field="protocol"
          label="协议"
          style={{ width: '100%' }}
          optionList={[
            { label: 'TCP', value: 'tcp' },
            { label: 'UDP', value: 'udp' },
            { label: 'ANY', value: 'any' },
          ]}
          rules={[{ required: true, message: '请选择协议' }]}
        />
        <Form.Input
          field="port"
          label="端口"
          placeholder="如 22、80、443、1000:2000 或 any"
          rules={[{ required: true, message: '请输入端口' }]}
        />
        <Form.Input field="from" label="来源 IP" placeholder="默认 any" />
        <Form.Input field="to" label="目标" placeholder="默认 any" />
        <Form.Select
          field="direction"
          label="方向"
          style={{ width: '100%' }}
          optionList={[
            { label: '入站', value: 'in' },
            { label: '出站', value: 'out' },
            { label: '任意', value: 'any' },
          ]}
          rules={[{ required: true, message: '请选择方向' }]}
        />
        <Form.Input field="comment" label="备注" placeholder="可选备注" maxLength={200} />
      </EditFormModal>
    </div>
  );
}
