import PageLoading from '@/components/PageLoading';
import { useMemo, useRef, useState } from 'react';
import { Button, Card, Empty, List, Space, Toast, Typography } from '@douyinfe/semi-ui';
import { useNavigate } from '@tanstack/react-router';
import { toHistoryState } from '@/lib/router-core';
import { ExternalLink, Send } from 'lucide-react';
import type { WorkflowDefinition } from '@zenith/shared/workflow';
import { ListSearchToolbar } from '@/components/list-page';
import { KeywordInput } from '@/components/search-filters';
import WorkflowLaunchForm, { type WorkflowLaunchFormHandle } from '@/components/workflow/WorkflowLaunchForm';
import { useLaunchLeaveGuard } from '@/components/workflow/useLaunchLeaveGuard';
import WorkflowSideSheet from '@/components/workflow/WorkflowSideSheet';
import WorkbenchSummary from './WorkbenchSummary';
import { useWorkflowCategories } from '@/hooks/useWorkflowCategories';
import { useListSearch } from '@/hooks/useListSearch';
import { usePinyinReady } from '@/hooks/usePinyinReady';
import { textMatches } from '@/utils/pinyin';
import { usePermission } from '@/hooks/usePermission';
import { useLaunchWorkflowInstance } from '@/hooks/queries/workflow-launch';
import { usePublishedWorkflowDefinitions } from '@/hooks/queries/workflow-definitions';
import { ApiError } from '@/lib/query';
import { workflowDefinitionKeys } from '@/hooks/queries/workflow-definitions';

const UNCATEGORIZED = -1;

interface SearchParams {
  keyword: string;
}

const defaultSearchParams: SearchParams = { keyword: '' };

export default function WorkflowLaunchpadPage() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { categories } = useWorkflowCategories();
  // 已发布定义一次取全量，关键字在客户端过滤：submittedParams 进过滤谓词，「查询 / 重置」仍回源刷新
  const { bindKeyword, submittedParams, handleSearch, handleReset } = useListSearch<SearchParams>({
    urlKey: 'list',
    defaults: defaultSearchParams,
    listKey: workflowDefinitionKeys.published,
  });
  const activeKeyword = submittedParams.keyword;

  const launchFormRef = useRef<WorkflowLaunchFormHandle>(null);
  const launchSubmitNonceRef = useRef('');
  const [applyVisible, setApplyVisible] = useState(false);
  const [selectedDef, setSelectedDef] = useState<WorkflowDefinition | null>(null);
  const leaveGuard = useLaunchLeaveGuard(() => launchFormRef.current?.hasUnsavedChanges() ?? false, applyVisible);
  const definitionsQuery = usePublishedWorkflowDefinitions();
  const launchMutation = useLaunchWorkflowInstance();
  const draftMutation = useLaunchWorkflowInstance();
  const definitions = useMemo(() => definitionsQuery.data ?? [], [definitionsQuery.data]);
  const loading = definitionsQuery.isFetching;
  const submitting = launchMutation.isPending;
  const savingDraft = draftMutation.isPending;

  const categoryName = useMemo(() => {
    const map = new Map<number, string>();
    for (const c of categories) map.set(c.id, c.name);
    return map;
  }, [categories]);

  const categoryColor = useMemo(() => {
    const map = new Map<number, string | null>();
    for (const c of categories) map.set(c.id, c.color ?? null);
    return map;
  }, [categories]);

  // 拼音词典就绪后重算分组过滤，补上已提交关键字的拼音命中；pinyinReady 仅作为重算信号
  const pinyinReady = usePinyinReady();
  const grouped = useMemo(() => {
    const kw = activeKeyword.trim();
    const filtered = kw
      ? definitions.filter((d) => textMatches(d.name, kw) || textMatches(d.description ?? '', kw))
      : definitions;
    const groups = new Map<number, WorkflowDefinition[]>();
    for (const d of filtered) {
      const cid = d.categoryId ?? UNCATEGORIZED;
      if (!groups.has(cid)) groups.set(cid, []);
      groups.get(cid)!.push(d);
    }
    return Array.from(groups.entries()).map(([cid, defs]) => ({
      categoryId: cid,
      categoryName: cid === UNCATEGORIZED ? '未分类' : (categoryName.get(cid) ?? '未分类'),
      categoryColor: cid === UNCATEGORIZED ? null : (categoryColor.get(cid) ?? null),
      defs,
    }));
    // oxlint-disable-next-line react/exhaustive-deps
  }, [definitions, activeKeyword, categoryName, categoryColor, pinyinReady]);

  const openApply = (def: WorkflowDefinition) => {
    if (def.formType === 'external') {
      Toast.warning('业务系统主导流程请从对应业务模块发起');
      return;
    }
    setSelectedDef(def);
    setApplyVisible(true);
  };

  const closeApply = () => {
    setApplyVisible(false);
    setSelectedDef(null);
  };
  const requestCloseApply = () => leaveGuard.confirmLeave(closeApply);

  const openFullPage = () => {
    if (!selectedDef) return;
    const launchSnapshot = launchFormRef.current?.getSnapshot();
    if (!launchSnapshot) return;
    const icon = selectedDef.customForm?.icon ?? selectedDef.categoryIcon ?? 'Send';
    leaveGuard.allowNavigation(
      () =>
        void navigate({
          href: `/workflow/launch/${selectedDef.id}`,
          state: toHistoryState({ tabTitle: `发起：${selectedDef.name}`, tabIcon: icon, launchSnapshot }),
        }),
    );
    closeApply();
  };

  const handleSubmit = async (asDraft: boolean) => {
    if (!selectedDef) return;
    const result = await launchFormRef.current?.collectFormData({
      requireInitiatorApprovers: !asDraft,
      validateForm: !asDraft,
    });
    if (!result) return;
    const { values, formData } = result;
    const mutation = asDraft ? draftMutation : launchMutation;
    if (!asDraft && !launchSubmitNonceRef.current) launchSubmitNonceRef.current = crypto.randomUUID();
    try {
      await mutation.mutateAsync({
        headers: asDraft ? {} : { 'idempotency-key': `workflow-launch-${launchSubmitNonceRef.current}` },
        body: {
          definitionId: selectedDef.id,
          title: values.title,
          formData,
          priority: values.priority ?? 'normal',
          ccUserIds: Array.isArray(values.ccUserIds) ? values.ccUserIds : undefined,
          selectedInitiatorApprovers: result.selectedInitiatorApprovers,
          ...(asDraft ? { asDraft: true } : {}),
        },
      });
    } catch (error) {
      if (error instanceof ApiError) return;
      throw error;
    }
    if (!asDraft) launchSubmitNonceRef.current = '';
    Toast.success(asDraft ? '草稿已保存' : '申请已提交');
    closeApply();
  };

  const renderDefinitionCard = (def: WorkflowDefinition) => (
    <button
      type="button"
      onClick={() => openApply(def)}
      style={{
        display: 'block',
        width: '100%',
        padding: 0,
        border: 'none',
        background: 'transparent',
        textAlign: 'left',
        cursor: 'pointer',
        font: 'inherit',
        color: 'inherit',
      }}
    >
      <Card shadows="hover" bodyStyle={{ padding: 16 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, width: '100%' }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 'var(--semi-border-radius-medium)',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: def.categoryColor ?? 'var(--semi-color-primary)',
              color: '#fff',
            }}
          >
            <Send size={20} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ display: 'block' }}>
              {def.name}
            </Typography.Text>
            <Typography.Paragraph
              type="tertiary"
              size="small"
              ellipsis={{ rows: 2, showTooltip: true }}
              style={{ marginTop: 4, marginBottom: 0, minHeight: 36, lineHeight: '18px' }}
            >
              {def.description || '点击发起该流程'}
            </Typography.Paragraph>
          </div>
        </div>
      </Card>
    </button>
  );

  const renderContent = () => {
    if (loading && !definitionsQuery.data) {
      return <PageLoading inline />;
    }
    if (definitionsQuery.isError) {
      return (
        <Empty title="流程加载失败" description="请重试获取可发起的流程" style={{ padding: 60 }}>
          <Button loading={loading} onClick={() => void definitionsQuery.refetch()}>
            重试
          </Button>
        </Empty>
      );
    }
    if (grouped.length === 0) {
      if (activeKeyword.trim() && definitions.length > 0) {
        return (
          <Empty title="没有匹配的流程" description="请调整关键词，或清空搜索查看全部流程" style={{ padding: 60 }}>
            <Button onClick={handleReset}>清空搜索</Button>
          </Empty>
        );
      }
      // 有流程管理权限的用户直接引导去发布，普通成员提示联系管理员
      const canManage = hasPermission('workflow:definition:create') || hasPermission('workflow:definition:publish');
      return (
        <Empty
          title="暂无可发起的流程"
          description={canManage ? '发布流程定义后，即可在这里发起' : '请联系管理员发布流程定义'}
          style={{ padding: 60 }}
        >
          {canManage && (
            <div style={{ textAlign: 'center' }}>
              <Button theme="solid" type="primary" onClick={() => void navigate({ href: '/workflow/definitions' })}>
                去流程定义
              </Button>
            </div>
          )}
        </Empty>
      );
    }
    return (
      <div style={{ padding: '4px 0 16px' }}>
        {grouped.map((group) => (
          <div key={group.categoryId} style={{ marginBottom: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {group.categoryColor && (
                <span
                  style={{ width: 8, height: 8, borderRadius: '50%', background: group.categoryColor, flexShrink: 0 }}
                />
              )}
              <Typography.Title heading={6} style={{ margin: '8px 0 12px' }}>
                {group.categoryName}
              </Typography.Title>
            </div>
            <List
              grid={{ gutter: 12, xs: 24, sm: 12, md: 8, lg: 6, xl: 6, xxl: 4 }}
              dataSource={group.defs}
              split={false}
              renderItem={(def) => (
                <List.Item style={{ padding: '0 0 12px', display: 'block' }}>{renderDefinitionCard(def)}</List.Item>
              )}
            />
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="page-container">
      <WorkbenchSummary />
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索流程名称 / 说明" {...bindKeyword('keyword')} width={240} />}
        onSearch={handleSearch}
        onReset={handleReset}
      />

      {renderContent()}

      <WorkflowSideSheet
        title={selectedDef ? `发起：${selectedDef.name}` : '发起申请'}
        visible={applyVisible}
        onCancel={requestCloseApply}
        variant="split"
        footerLeft={
          <Button theme="borderless" icon={<ExternalLink size={14} />} onClick={openFullPage}>
            在新页签打开
          </Button>
        }
        footerRight={
          <Space>
            <Button onClick={requestCloseApply}>取消</Button>
            <Button loading={savingDraft} disabled={submitting} onClick={() => void handleSubmit(true)}>
              保存草稿
            </Button>
            <Button type="primary" loading={submitting} disabled={savingDraft} onClick={() => void handleSubmit(false)}>
              提交
            </Button>
          </Space>
        }
      >
        {selectedDef && <WorkflowLaunchForm ref={launchFormRef} def={selectedDef} container="sheet" />}
      </WorkflowSideSheet>
    </div>
  );
}
