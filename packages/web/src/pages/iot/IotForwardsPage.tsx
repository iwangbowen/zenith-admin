import { JsonBlock } from '@/components/JsonBlock';
import { FormJsonEditor } from '@/components/JsonEditor';
import { FormPasswordInput } from '@/components/PasswordInput';
import { useMemo, useState } from 'react';
import { Button, Form, SideSheet, TabPane, Tabs, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { SearchToolbar } from '@/components/SearchToolbar';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { CreateButton } from '@/components/toolbar-controls';
import {
  EMPTY_PLACEHOLDER,
  createdAtColumn,
  dateTimeColumn,
  renderEllipsis,
  enabledStatusColumn,
} from '@/utils/table-columns';
import { useEditModal } from '@/hooks/useEditModal';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import { usePagination } from '@/hooks/usePagination';
import {
  enumField,
  optionalEnumField,
  optionalNumberField,
  usePageSearch,
  usePageSearchValue,
} from '@/lib/page-search';
import { useDictItems } from '@/hooks/useDictItems';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';
import { USER_STATUSES, enumValueOf } from '@zenith/shared/core';
import {
  IOT_FORWARD_SOURCES,
  IOT_FORWARD_SOURCE_LABELS,
  IOT_FORWARD_SOURCE_OPTIONS,
  IOT_FORWARD_STATUSES,
  IOT_FORWARD_STATUS_OPTIONS,
} from '@zenith/shared/iot';
import type { CreateIotForwardRuleInput, IotForwardLog, IotForwardRule } from '@zenith/shared/iot';
import { useIotGroupOptions, useIotProductOptions } from './components/IotSelectors';
import { IotSuccessTag } from './components/IotStatus';
import { jsonObjectToText, parseJsonObjectInput } from './iot-form-utils';
import {
  iotForwardRuleKeys,
  useDeleteIotForwardRules,
  useIotForwardLogList,
  useIotForwardRuleList,
  useSaveIotForwardRule,
} from '@/hooks/queries/iot-forwards';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';

const { Text } = Typography;

// ─── 流转规则 Tab ─────────────────────────────────────────────────────────────
interface ForwardSearchParams {
  keyword: string;
  source?: string;
  status?: string;
}

const defaultSearch: ForwardSearchParams = { keyword: '', source: undefined, status: undefined };

/** 流转规则表单值：请求头以 JSON 文本编辑，提交前由 beforeSave 解析；密钥留空表示不变更 */
interface ForwardRuleFormValues extends Partial<Omit<CreateIotForwardRuleInput, 'headers'>> {
  headersText?: string;
}

function ForwardRulesTab({ onShowLogs }: Readonly<{ onShowLogs: (rule: IotForwardRule) => void }>) {
  const { hasPermission } = usePermission();
  const { page, pageSize, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<ForwardSearchParams>({
      urlKey: 'forwardRules',
      defaults: defaultSearch,
      listKey: iotForwardRuleKeys.lists,
    });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    source: enumValueOf(IOT_FORWARD_SOURCES, submittedParams.source),
    status: enumValueOf(USER_STATUSES, submittedParams.status),
  });
  const listQuery = useIotForwardRuleList({
    page,
    pageSize,
    ...filterQuery,
  });
  const { items: statusItems } = useDictItems('common_status');

  const modal = useEditModal<IotForwardRule, ForwardRuleFormValues, Partial<CreateIotForwardRuleInput>>({
    entityName: '流转规则',
    save: useSaveIotForwardRule(),
    toValues: (r) => ({
      name: r.name,
      source: r.source,
      productId: r.productId,
      groupId: r.groupId,
      url: r.url,
      secret: '',
      headersText: jsonObjectToText(r.headers),
      status: r.status,
    }),
    defaults: { source: 'telemetry', status: 'enabled', secret: '', headersText: '' },
    beforeSave: (values, { isEdit }) => {
      const headers = parseJsonObjectInput({
        text: values.headersText,
        label: '自定义请求头',
        empty: 'null',
        toast: 'warning',
        objectMessage: '自定义请求头需为 JSON 对象，如 {"X-Token":"..."}',
        errorMessage: 'invalid headers',
      }) as Record<string, string> | null;
      const secret = values.secret?.trim();
      return {
        name: values.name,
        ...(isEdit ? {} : { source: values.source }),
        productId: values.productId ?? null,
        groupId: values.groupId ?? null,
        url: values.url,
        // 编辑时留空 = 不变更密钥；填写 = 覆盖
        ...(secret ? { secret } : isEdit ? {} : { secret: null }),
        headers,
        status: values.status,
      };
    },
    labelWidth: 110,
  });

  const deleteMutation = useDeleteIotForwardRules();

  const columns: ColumnProps<IotForwardRule>[] = [
    {
      title: '规则名称',
      dataIndex: 'name',
      minWidth: 170,
      render: (v: string) => renderEllipsis(v),
    },
    {
      title: '数据源',
      dataIndex: 'source',
      width: 100,
      render: (v: IotForwardRule['source']) => IOT_FORWARD_SOURCE_LABELS[v],
    },
    {
      title: '目的地',
      dataIndex: 'url',
      width: 250,
      render: (v: string) => renderEllipsis(v),
    },
    {
      title: '过滤范围',
      width: 180,
      render: (_: unknown, r: IotForwardRule) => {
        const parts = [
          r.productName ? `产品：${r.productName}` : null,
          r.groupName ? `分组：${r.groupName}` : null,
        ].filter(Boolean);
        return parts.length > 0 ? renderEllipsis(parts.join('；')) : '全部设备';
      },
    },
    {
      title: '签名',
      dataIndex: 'hasSecret',
      width: 90,
      render: (v: boolean) =>
        v ? (
          <Tag size="small" color="blue">
            已配置
          </Tag>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    {
      title: '近 24h',
      dataIndex: 'recentDeliveryCount',
      width: 90,
      align: 'right',
      render: (v: number, r: IotForwardRule) =>
        v > 0 ? (
          <Button theme="borderless" size="small" onClick={() => onShowLogs(r)}>
            {v} 次
          </Button>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    {
      title: '连续失败',
      dataIndex: 'consecutiveFailures',
      width: 110,
      align: 'right',
      render: (v: number, r: IotForwardRule) => {
        if (r.autoDisabledAt)
          return (
            <Tag size="small" color="red">
              已自动停用
            </Tag>
          );
        return v > 0 ? <Text type="warning">{v} 次</Text> : EMPTY_PLACEHOLDER;
      },
    },
    createdAtColumn,
    enabledStatusColumn(),
    createOperationColumn<IotForwardRule>({
      width: 240,
      actions: (record) => [
        { key: 'logs', label: '投递日志', onClick: () => onShowLogs(record) },
        ...(hasPermission('iot:forward:update')
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => modal.openEdit(record),
              },
            ]
          : []),
        deleteAction({
          hidden: !hasPermission('iot:forward:delete'),
          title: `确定要删除流转规则「${record.name}」吗？`,
          content: '投递日志将一并删除',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索规则名称..." {...bindKeyword('keyword')} />}
        filters={
          <>
            <FilterSelect placeholder="全部数据源" items={IOT_FORWARD_SOURCE_OPTIONS} {...bind('source')} width={140} />
            <StatusSelect items={statusItems} {...bind('status')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        create={
          <CreateButton permission="iot:forward:create" onClick={modal.openCreate}>
            新增规则
          </CreateButton>
        }
        filterTitle="筛选条件"
      />
      <ConfigurableTable<IotForwardRule>
        columns={columns}
        {...listTableProps(listQuery, {
          pagination: buildPagination,
          empty: '暂无流转规则，点击「新增规则」创建第一条',
        })}
      />

      <EditFormModal modal={modal} width={640}>
        <ForwardFormBody isEdit={modal.isEdit} />
      </EditFormModal>
    </>
  );
}

function ForwardFormBody({ isEdit }: Readonly<{ isEdit: boolean }>) {
  const { options: productOptions } = useIotProductOptions();
  const { options: groupOptions } = useIotGroupOptions();

  return (
    <>
      <Form.Input
        field="name"
        label="规则名称"
        placeholder="如：告警推送到运维平台"
        rules={[{ required: true, message: '规则名称不能为空' }]}
      />
      <Form.RadioGroup
        field="source"
        label="数据源"
        disabled={isEdit}
        extraText={isEdit ? '数据源不可变更' : undefined}
      >
        {IOT_FORWARD_SOURCE_OPTIONS.map((o) => (
          <Form.Radio key={o.value} value={o.value}>
            {o.label}
          </Form.Radio>
        ))}
      </Form.RadioGroup>
      <Form.Select
        field="productId"
        label="过滤产品"
        placeholder="不限（全部产品）"
        showClear
        style={{ width: '100%' }}
        optionList={productOptions}
      />
      <Form.Select
        field="groupId"
        label="过滤分组"
        placeholder="不限（全部分组）"
        showClear
        style={{ width: '100%' }}
        optionList={groupOptions}
      />
      <Form.Input
        field="url"
        label="目的地 URL"
        placeholder="https://example.com/hooks/iot"
        rules={[{ required: true, message: '目的地不能为空' }]}
        extraText="HTTP POST 推送；不允许本机或内网地址"
      />
      <FormPasswordInput
        field="secret"
        label="签名密钥"
        placeholder={isEdit ? '留空保持不变' : '可选；至少 8 位'}
        extraText="配置后携带 X-Iot-Signature = hex(HMAC-SHA256(secret, body))"
      />
      <FormJsonEditor
        field="headersText"
        height={110}
        label="自定义请求头"
        extraText='JSON 对象（可空），如 {"X-Token":"..."}'
      />
      <FormStatusRadioGroup />
    </>
  );
}

// ─── 投递日志 Tab ─────────────────────────────────────────────────────────────
function ForwardLogsTab({
  filterRule,
  onClearFilter,
}: Readonly<{
  filterRule: number | undefined;
  onClearFilter: () => void;
}>) {
  const { page, pageSize, buildPagination } = usePagination({ pageSize: 10, urlKey: 'forwardLogs' });
  const [statusFilter, setStatusFilter] = usePageSearchValue('forwardLogs.status', forwardStatus, {
    resetListPages: 'forwardLogs',
  });
  const [detailLog, setDetailLog] = useState<IotForwardLog | null>(null);

  const listQuery = useIotForwardLogList({
    page,
    pageSize,
    ruleId: filterRule,
    status: enumValueOf(IOT_FORWARD_STATUSES, statusFilter),
  });
  const columns: ColumnProps<IotForwardLog>[] = [
    dateTimeColumn<IotForwardLog>('投递时间', 'createdAt'),
    {
      title: '规则',
      dataIndex: 'ruleName',
      width: 170,
      render: (v: string) => renderEllipsis(v),
    },
    {
      title: '数据源',
      dataIndex: 'source',
      width: 100,
      render: (v: IotForwardLog['source']) => IOT_FORWARD_SOURCE_LABELS[v],
    },
    {
      title: 'HTTP',
      dataIndex: 'responseStatus',
      width: 80,
      align: 'right',
      render: (v: number | null) => v ?? EMPTY_PLACEHOLDER,
    },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 90,
      align: 'right',
      render: (v: number | null) => (v != null ? `${v}ms` : EMPTY_PLACEHOLDER),
    },
    {
      title: '错误信息',
      dataIndex: 'errorMessage',
      minWidth: 240,
      render: (v: string | null) => (v ? renderEllipsis(v) : EMPTY_PLACEHOLDER),
    },
    {
      title: '结果',
      dataIndex: 'status',
      width: 80,
      fixed: 'right',
      render: (v: IotForwardLog['status']) => <IotSuccessTag success={v === 'succeeded'} />,
    },
    createOperationColumn<IotForwardLog>({
      width: 100,
      actions: (record) => [{ key: 'detail', label: '载荷', onClick: () => setDetailLog(record) }],
    }),
  ];

  return (
    <>
      <SearchToolbar
        primary={
          <>
            {filterRule && (
              <Tag closable onClose={onClearFilter} color="blue">
                规则：{listQuery.data?.list[0]?.ruleName ?? `#${filterRule}`}
              </Tag>
            )}
            <FilterSelect
              placeholder="全部结果"
              items={IOT_FORWARD_STATUS_OPTIONS}
              value={statusFilter}
              onChange={(v) => {
                setStatusFilter(enumValueOf(IOT_FORWARD_STATUSES, v));
              }}
            />
          </>
        }
      />
      <ConfigurableTable<IotForwardLog>
        columns={columns}
        {...listTableProps(listQuery, {
          empty: '暂无投递日志',
          pagination: buildPagination,
        })}
      />

      <SideSheet title="投递载荷" visible={detailLog !== null} onCancel={() => setDetailLog(null)} width={520}>
        {detailLog && <JsonBlock value={detailLog.payload ?? 'null'} />}
      </SideSheet>
    </>
  );
}

// ─── 页面 ─────────────────────────────────────────────────────────────────────
const FORWARD_TABS = ['rules', 'logs'] as const;
const forwardStatus = optionalEnumField(IOT_FORWARD_STATUSES);
const forwardSearch = {
  tab: enumField(FORWARD_TABS, 'rules'),
  'forwardLogs.ruleId': optionalNumberField({ integer: true, positive: true }),
};

export default function IotForwardsPage() {
  const {
    values: { tab: activeTab, 'forwardLogs.ruleId': logsFilter },
    set: setSearch,
  } = usePageSearch(forwardSearch);

  const showLogs = useMemo(
    () => (rule: IotForwardRule) => {
      setSearch({ tab: 'logs', 'forwardLogs.ruleId': rule.id }, { resetListPages: 'forwardLogs' });
    },
    [setSearch],
  );

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        type="line"
        collapsible="auto"
        activeKey={activeTab}
        onChange={(k) => setSearch({ tab: k as (typeof FORWARD_TABS)[number] }, { replace: true })}
      >
        <TabPane tab="流转规则" itemKey="rules">
          <ForwardRulesTab onShowLogs={showLogs} />
        </TabPane>
        <TabPane tab="投递日志" itemKey="logs">
          <ForwardLogsTab
            filterRule={logsFilter}
            onClearFilter={() => setSearch({ 'forwardLogs.ruleId': undefined }, { resetListPages: 'forwardLogs' })}
          />
        </TabPane>
      </Tabs>
    </div>
  );
}
