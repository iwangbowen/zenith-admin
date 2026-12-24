import { decisionTableSortFields } from '@zenith/shared/rules';
import { useState, useMemo, useRef } from 'react';
import { confirmAndDelete, ListSearchToolbar } from '@/components/list-page';
import {
  Button,
  Checkbox,
  DatePicker,
  Input,
  InputNumber,
  Select,
  Space,
  Tag,
  Modal,
  Form,
  TextArea,
  Toast,
  Typography,
  SideSheet,
  List,
  Empty,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Save, Upload } from 'lucide-react';
import {
  type RuleDecisionTable,
  type RuleEvaluateResult,
  type RuleTestRunResult,
  type RuleHitPolicy,
  type RuleTestCase,
  type RuleUsageItem,
  type RuleDecisionTableSettings,
  type RuleShadowRunResult,
  type RuleSimulateResult,
  decisionTableContract,
} from '@zenith/shared/rules';
import {
  useServerTableSort,
  EMPTY_PLACEHOLDER,
  copyableNoColumn,
  createdAtColumn,
  overflowTagColumn,
  renderEllipsis,
} from '@/utils/table-columns';
import { AppModal } from '@/components/AppModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import DecisionTableEditor from './DecisionTableEditor';
import {
  buildExpectedValues,
  buildTestScope,
  coerceRuleValue,
  diffCaseOutputs,
  explainDecisionRows,
  flattenInputValues,
  formatRuleValue,
  generateCaseFromRule,
  inspectDecisionDraft,
} from './ruleTableUtils';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { usePermission } from '@/hooks/usePermission';
import { formatDateTimeForApi } from '@/utils/date';
import { DataBar } from '@/components/data-viz/DataBar';
import {
  fetchRuleUsages,
  type RuleDecisionTableSaveValues,
  useDeleteRuleDecisionTable,
  useDeleteRuleTestCase,
  useGrayActionRuleTable,
  usePublishRuleDecisionTable,
  useReviewRuleTable,
  useRollbackRuleDecisionTable,
  useRuleDecisionTableList,
  useRuleExecutions,
  useRulePublishApprovalEnabled,
  useRuleTableStats,
  useRuleTestCases,
  useRuleVersionDiff,
  useRuleVersions,
  useRunRuleTestCases,
  useSaveRuleDecisionTable,
  useCreateRuleTestCase,
  useUpdateRuleTestCase,
  useShadowRunRuleTable,
  useSimulateRuleTable,
  useSubmitRuleTableReview,
  useTestRuleDecisionTable,
  useToggleRuleDecisionTable,
} from '@/hooks/queries/rules';
import { PUBLISHABLE_STATUS_META as STATUS } from '@/lib/publishable-status';
import { CreateButton } from '@/components/toolbar-controls';
import { StatusSelect } from '@/components/search-filters';
import { confirmDanger } from '@/utils/confirm';
import { useEditModal } from '@/hooks/useEditModal';
import { JsonBlock } from '@/components/JsonBlock';
import { TextBlock } from '@/components/TextBlock';
import { abortSubmit } from '@/lib/abort-submit';
import { useListPage } from '@/hooks/useListPage';
import { COLLECT_AGGREGATES, HIT_POLICIES } from './rule-table-constants';
import {
  csvEscape,
  downloadFile,
  pickJsonFile,
  type DecisionTableExport,
  type DecisionTableFormValues,
} from './rule-table-io';
import { DictValueSelect } from './DictValueSelect';

const { Text } = Typography;

export default function RuleTablesPage() {
  const { hasPermission } = usePermission();
  const canEdit = hasPermission('rule:table:update');
  const canCreate = hasPermission('rule:table:create');
  const canDelete = hasPermission('rule:table:delete');
  const canPublish = hasPermission('rule:table:publish');
  const { sort, sortColumn, changeSort } = useServerTableSort(decisionTableSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: decisionTableContract,
    useList: useRuleDecisionTableList,
  });
  const { tableProps } = page;

  const [editorFullscreen, setEditorFullscreen] = useState(false);
  const [editorHitPolicy, setEditorHitPolicy] = useState<RuleHitPolicy>('first');
  const [importSeed, setImportSeed] = useState<Partial<DecisionTableExport> | null>(null);
  const [testRow, setTestRow] = useState<RuleDecisionTable | null>(null);
  const [testForm, setTestForm] = useState<Record<string, unknown>>({});
  const [testResult, setTestResult] = useState<RuleEvaluateResult | null>(null);
  const [testScope, setTestScope] = useState<Record<string, unknown>>({});
  const [testExplanations, setTestExplanations] = useState<ReturnType<typeof explainDecisionRows>>([]);
  const [verRow, setVerRow] = useState<RuleDecisionTable | null>(null);
  const [diffVersion, setDiffVersion] = useState<number | null>(null);
  const [diffTarget, setDiffTarget] = useState<number>(0);
  const [statsRow, setStatsRow] = useState<RuleDecisionTable | null>(null);
  const [statsDays, setStatsDays] = useState(30);
  const [shadowRow, setShadowRow] = useState<RuleDecisionTable | null>(null);
  const [shadowResult, setShadowResult] = useState<RuleShadowRunResult | null>(null);
  const [caseRow, setCaseRow] = useState<RuleDecisionTable | null>(null);
  const [editingCase, setEditingCase] = useState<RuleTestCase | null>(null);
  const [caseForm, setCaseForm] = useState<{
    name: string;
    inputValues: Record<string, unknown>;
    expectedValues: Record<string, unknown>;
  }>({ name: '', inputValues: {}, expectedValues: {} });
  const [runRes, setRunRes] = useState<RuleTestRunResult | null>(null);
  const [execRow, setExecRow] = useState<RuleDecisionTable | null>(null);
  const [draft, setDraft] = useState<{
    inputs: RuleDecisionTable['inputs'];
    outputs: RuleDecisionTable['outputs'];
    rules: RuleDecisionTable['rules'];
  }>({ inputs: [], outputs: [], rules: [] });

  const versionsQuery = useRuleVersions(verRow?.id, !!verRow);
  const versions = versionsQuery.data ?? [];
  const diffQuery = useRuleVersionDiff(verRow?.id, diffVersion, diffTarget, !!verRow && diffVersion !== null);
  const diff = diffQuery.data ?? null;
  const statsQuery = useRuleTableStats(statsRow?.id, statsDays, !!statsRow);
  const stats = statsQuery.data ?? null;
  const casesQuery = useRuleTestCases(caseRow?.id, !!caseRow);
  const cases = casesQuery.data ?? [];
  const execsQuery = useRuleExecutions({ refKind: 'table', refId: execRow?.id, page: 1, pageSize: 50 }, !!execRow);
  // 切表时查询会暂时保留上一张表的占位数据，不能把它显示在新表的审计抽屉里
  const execs = execsQuery.isPlaceholderData ? [] : (execsQuery.data?.list ?? []);
  const saveMutation = useSaveRuleDecisionTable();
  const publishMutation = usePublishRuleDecisionTable();
  const deleteMutation = useDeleteRuleDecisionTable();
  const rollbackMutation = useRollbackRuleDecisionTable();
  const toggleMutation = useToggleRuleDecisionTable();
  const createCaseMutation = useCreateRuleTestCase();
  const updateCaseMutation = useUpdateRuleTestCase();
  const deleteCaseMutation = useDeleteRuleTestCase();
  const runCasesMutation = useRunRuleTestCases();
  const runTestMutation = useTestRuleDecisionTable();
  const runSingleCaseMutation = useTestRuleDecisionTable();
  const saveCurrentTestAsCaseMutation = useCreateRuleTestCase();
  const shadowMutation = useShadowRunRuleTable();
  const submitReviewMutation = useSubmitRuleTableReview();
  const reviewMutation = useReviewRuleTable();
  const grayMutation = useGrayActionRuleTable();
  const simulateMutation = useSimulateRuleTable();
  const [simulateRow, setSimulateRow] = useState<RuleDecisionTable | null>(null);
  const [simulateText, setSimulateText] = useState('');
  const [simulateResult, setSimulateResult] = useState<RuleSimulateResult | null>(null);
  const approvalEnabledQuery = useRulePublishApprovalEnabled();
  const approvalEnabled = approvalEnabledQuery.data ?? false;
  const canApprove = hasPermission('rule:table:approve');
  const modal = useEditModal<RuleDecisionTable, DecisionTableFormValues, RuleDecisionTableSaveValues>({
    entityName: '决策表',
    save: saveMutation,
    beforeSave: (v, { editing }) => {
      const hitPolicy = (v.hitPolicy ?? editorHitPolicy) as RuleHitPolicy;
      const issues = inspectDecisionDraft(draft, hitPolicy);
      const errors = issues.filter((issue) => issue.severity === 'error');
      if (errors.length > 0) {
        Toast.error(`规则体检存在 ${errors.length} 个错误，请修正后再保存`);
        abortSubmit('decision_table_draft_invalid');
      }
      const settings: RuleDecisionTableSettings = {
        ...(hitPolicy === 'collect' && v.collectAggregate && v.collectAggregate !== 'list'
          ? { collectAggregate: v.collectAggregate as RuleDecisionTableSettings['collectAggregate'] }
          : {}),
        ...(v.fallbackToDefaults ? { fallbackToDefaults: true } : {}),
      };
      const payload = { name: v.name, description: v.description ?? null, hitPolicy, settings, ...draft };
      return (
        editing ? { ...payload, expectedUpdatedAt: editing.updatedAt } : { ...payload, key: v.key }
      ) as RuleDecisionTableSaveValues;
    },
    onSaved: () => setEditorFullscreen(false),
  });

  const draftIssues = useMemo(() => inspectDecisionDraft(draft, editorHitPolicy), [draft, editorHitPolicy]);
  const draftErrors = draftIssues.filter((issue) => issue.severity === 'error');
  const draftWarnings = draftIssues.filter((issue) => issue.severity === 'warning');

  const renderIssueList = (issues: typeof draftIssues, limit = 5) => (
    <div style={{ display: 'grid', gap: 4 }}>
      {issues.slice(0, limit).map((issue, index) => (
        <Text
          key={`${issue.severity}-${issue.message}-${index}`}
          size="small"
          type={issue.severity === 'error' ? 'danger' : 'warning'}
        >
          {issue.message}
        </Text>
      ))}
      {issues.length > limit && (
        <Text size="small" type="tertiary">
          还有 {issues.length - limit} 项未显示
        </Text>
      )}
    </div>
  );

  const openCreate = () => {
    setImportSeed(null);
    setEditorHitPolicy('first');
    setDraft({ inputs: [], outputs: [], rules: [] });
    setEditorFullscreen(true);
    modal.openCreate();
  };
  /** 从导入文件或整表复制预填新建弹窗 */
  const openCreateFrom = (seed: Partial<DecisionTableExport>) => {
    setImportSeed(seed);
    setEditorHitPolicy(seed.hitPolicy ?? 'first');
    setDraft({ inputs: seed.inputs ?? [], outputs: seed.outputs ?? [], rules: seed.rules ?? [] });
    setEditorFullscreen(true);
    modal.openCreate();
  };
  const openEdit = (r: RuleDecisionTable) => {
    setImportSeed(null);
    setEditorHitPolicy(r.hitPolicy);
    setDraft({ inputs: r.inputs, outputs: r.outputs, rules: r.rules });
    setEditorFullscreen(true);
    modal.openEdit(r);
  };

  const duplicateTable = (r: RuleDecisionTable) => {
    openCreateFrom({
      key: `${r.key}_copy`,
      name: `${r.name} 副本`,
      description: r.description,
      hitPolicy: r.hitPolicy,
      settings: r.settings,
      inputs: r.inputs,
      outputs: r.outputs,
      rules: r.rules,
    });
  };

  const exportTable = (r: RuleDecisionTable) => {
    const payload: DecisionTableExport = {
      key: r.key,
      name: r.name,
      description: r.description ?? null,
      hitPolicy: r.hitPolicy,
      settings: r.settings,
      inputs: r.inputs,
      outputs: r.outputs,
      rules: r.rules,
    };
    downloadFile(`decision-table-${r.key}.json`, JSON.stringify(payload, null, 2), 'application/json');
  };

  const exportTableCsv = (r: RuleDecisionTable) => {
    const header = [
      '规则名',
      ...(r.hitPolicy === 'priority' ? ['优先级'] : []),
      ...r.inputs.map((i) => `条件:${i.label}`),
      ...r.outputs.map((o) => `输出:${o.label}`),
    ];
    const rows = r.rules.map((row) => [
      row.label ?? row.id,
      ...(r.hitPolicy === 'priority' ? [row.priority ?? 0] : []),
      ...r.inputs.map((_, ci) => row.when[ci] ?? '-'),
      ...r.outputs.map((o) => row.then[o.key] ?? o.default ?? ''),
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((cols) => cols.map(csvEscape).join(',')).join('\n');
    downloadFile(`decision-table-${r.key}.csv`, csv, 'text/csv;charset=utf-8');
  };

  const importTable = () => {
    pickJsonFile((text) => {
      try {
        const parsed = JSON.parse(text) as DecisionTableExport;
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          !Array.isArray(parsed.inputs) ||
          !Array.isArray(parsed.outputs) ||
          !Array.isArray(parsed.rules)
        ) {
          Toast.error('文件格式不正确：缺少 inputs/outputs/rules');
          return;
        }
        openCreateFrom(parsed);
        Toast.info('已载入导入内容，请确认后保存为新决策表');
      } catch {
        Toast.error('JSON 解析失败');
      }
    });
  };

  const exportCases = () => {
    if (!caseRow) return;
    const payload = cases.map((c) => ({ name: c.name, input: c.input, expected: c.expected }));
    downloadFile(`decision-cases-${caseRow.key}.json`, JSON.stringify(payload, null, 2), 'application/json');
  };

  const importCases = () => {
    if (!caseRow) return;
    pickJsonFile(async (text) => {
      try {
        const parsed = JSON.parse(text) as Array<{
          name: string;
          input?: Record<string, unknown>;
          expected?: Record<string, unknown>;
        }>;
        if (!Array.isArray(parsed)) {
          Toast.error('文件格式不正确：应为用例数组');
          return;
        }
        let ok = 0,
          fail = 0;
        for (const item of parsed) {
          if (!item?.name) {
            fail += 1;
            continue;
          }
          try {
            await createCaseMutation.mutateAsync({
              params: { id: caseRow.id },
              body: { name: item.name, input: item.input ?? {}, expected: item.expected ?? {} },
            });
            ok += 1;
          } catch {
            fail += 1;
          }
        }
        Toast.info(`用例导入完成：成功 ${ok} 个${fail ? `，失败 ${fail} 个（可能重名）` : ''}`);
      } catch {
        Toast.error('JSON 解析失败');
      }
    });
  };

  const handlePublish = (r: RuleDecisionTable) => {
    const issues = inspectDecisionDraft({ inputs: r.inputs, outputs: r.outputs, rules: r.rules }, r.hitPolicy);
    const errors = issues.filter((issue) => issue.severity === 'error');
    if (errors.length > 0) {
      Modal.error({ title: '发布前体检未通过', content: renderIssueList(errors, 8) });
      return;
    }
    const warnings = issues.filter((issue) => issue.severity === 'warning');
    if (approvalEnabled) {
      Modal.confirm({
        title: `申请发布「${r.name}」？`,
        content: (
          <div>
            <Text>已开启发布审批（四眼原则）：提交前将执行全部发布门禁，通过后由审批人批准生效。</Text>
            {warnings.length > 0 && <div style={{ marginTop: 8 }}>{renderIssueList(warnings, 6)}</div>}
          </div>
        ),
        onOk: async () => {
          await submitReviewMutation.mutateAsync({ params: { id: r.id } });
          Toast.success('已提交审批');
        },
      });
      return;
    }
    // 灰度选项：仅已发布过（有旧版本可承接灰度外流量）的表可灰度发布
    const grayRef = { enabled: false, percent: 20, dimension: '' };
    Modal.confirm({
      title: `发布「${r.name}」？`,
      width: 480,
      content: (
        <div style={{ display: 'grid', gap: 8 }}>
          {warnings.length ? (
            <div>
              <Text type="warning">规则体检有 {warnings.length} 项提醒，发布接口仍会执行用例门禁。</Text>
              <div style={{ marginTop: 8 }}>{renderIssueList(warnings, 6)}</div>
            </div>
          ) : (
            <Text>将生成版本快照并置为已发布。</Text>
          )}
          {r.publishedAt ? (
            <div style={{ display: 'grid', gap: 8 }}>
              <Checkbox
                onChange={(e) => {
                  grayRef.enabled = !!e.target.checked;
                }}
              >
                灰度发布（新版本按主体分桶生效，其余流量走上一版本）
              </Checkbox>
              <Space spacing={8}>
                <InputNumber
                  prefix="灰度流量 %"
                  min={1}
                  max={99}
                  defaultValue={20}
                  style={{ width: 170 }}
                  onChange={(v) => {
                    grayRef.percent = Number(v) || 20;
                  }}
                />
                <Input
                  placeholder="灰度主体表达式（选填，如 form.userId）"
                  style={{ width: 250 }}
                  onChange={(v) => {
                    grayRef.dimension = v;
                  }}
                />
              </Space>
            </div>
          ) : null}
        </div>
      ),
      onOk: async () => {
        const gray = grayRef.enabled
          ? { grayPercent: grayRef.percent, grayDimension: grayRef.dimension.trim() || null }
          : undefined;
        await publishMutation.mutateAsync({
          params: { id: r.id },
          body: gray ? { grayPercent: gray.grayPercent, grayDimension: gray.grayDimension ?? null } : {},
        });
        Toast.success(gray ? `已灰度发布（${gray.grayPercent}% 流量）` : '发布成功');
      },
    });
  };

  const handleGray = (r: RuleDecisionTable, action: 'complete' | 'cancel') => {
    Modal.confirm({
      title: action === 'complete' ? `灰度转正「${r.name}」？` : `放弃灰度「${r.name}」？`,
      content:
        action === 'complete'
          ? `新版本 v${r.gray?.grayVersion} 将全量生效`
          : `旧版本 v${(r.gray?.grayVersion ?? 1) - 1} 内容将前滚为新版本全量生效（历史快照保留）`,
      okButtonProps: action === 'cancel' ? { type: 'danger' } : undefined,
      onOk: async () => {
        await grayMutation.mutateAsync({ params: { id: r.id }, body: { action } });
        Toast.success(action === 'complete' ? '灰度已转正' : '已放弃灰度，回到旧版本');
      },
    });
  };

  const openSimulate = (r: RuleDecisionTable) => {
    setSimulateRow(r);
    setSimulateResult(null);
    const sample: Record<string, unknown> = {};
    for (const input of r.inputs) {
      const path = input.expr.split('.');
      if (path.length === 2) {
        const ns = (sample[path[0]] as Record<string, unknown>) ?? {};
        ns[path[1]] = input.type === 'number' ? 0 : input.type === 'boolean' ? true : '';
        sample[path[0]] = ns;
      }
    }
    setSimulateText(`${JSON.stringify(sample)}\n${JSON.stringify(sample)}`);
  };

  const runSimulate = async () => {
    if (!simulateRow) return;
    const rows: Array<Record<string, unknown>> = [];
    for (const [lineNo, line] of simulateText.split(/\r?\n/).entries()) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        rows.push(JSON.parse(trimmed) as Record<string, unknown>);
      } catch {
        Toast.warning(`第 ${lineNo + 1} 行不是合法 JSON`);
        return;
      }
    }
    if (rows.length === 0) {
      Toast.warning('请至少输入一行 JSON 数据');
      return;
    }
    if (rows.length > 200) {
      Toast.warning('单次最多仿真 200 行');
      return;
    }
    setSimulateResult(await simulateMutation.mutateAsync({ params: { id: simulateRow.id }, body: { rows } }));
  };

  const handleReview = (r: RuleDecisionTable, approve: boolean) => {
    const commentRef = { current: '' };
    Modal.confirm({
      title: approve ? `批准并发布「${r.name}」？` : `驳回「${r.name}」的发布申请？`,
      okButtonProps: approve ? undefined : { type: 'danger' },
      content: (
        <div style={{ display: 'grid', gap: 8 }}>
          <Text type="tertiary" size="small">
            申请人：用户 #{r.reviewRequestedBy ?? EMPTY_PLACEHOLDER} · {r.reviewRequestedAt ?? EMPTY_PLACEHOLDER}
          </Text>
          <Input
            placeholder={approve ? '审批意见（可选）' : '驳回原因'}
            onChange={(v) => {
              commentRef.current = v;
            }}
          />
        </div>
      ),
      onOk: async () => {
        await reviewMutation.mutateAsync({ params: { id: r.id }, body: { approve, comment: commentRef.current } });
        Toast.success(approve ? '已批准并发布' : '已驳回');
      },
    });
  };

  const shadowRequestRef = useRef(0);
  const closeShadow = () => {
    shadowRequestRef.current += 1;
    setShadowRow(null);
  };
  const runShadow = async (r: RuleDecisionTable) => {
    const requestId = ++shadowRequestRef.current;
    setShadowRow(r);
    setShadowResult(null);
    const res = await shadowMutation.mutateAsync({ params: { id: r.id }, body: { limit: 100 } });
    // 关闭抽屉或切到另一张表后，忽略之前请求迟到的结果，避免串表展示
    if (res && requestId === shadowRequestRef.current) setShadowResult(res);
  };
  const renderUsageList = (usages: RuleUsageItem[]) => (
    <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>
      {usages.map((u, i) => (
        <Text key={`${u.type}-${u.id}-${i}`} size="small" type="warning">
          {u.type === 'workflow' ? `工作流定义 #${u.id}「${u.name}」（${u.status ?? EMPTY_PLACEHOLDER}）` : u.name}
        </Text>
      ))}
    </div>
  );

  const handleDelete = async (r: RuleDecisionTable) => {
    const usages = await fetchRuleUsages(r.id).catch(() => [] as RuleUsageItem[]);
    if (usages.length > 0) {
      Modal.warning({
        title: `「${r.name}」正在被 ${usages.length} 处引用`,
        content: (
          <div>
            <Text>请先解除以下引用后再删除（服务端会拒绝删除被引用的决策表）：</Text>
            {renderUsageList(usages)}
          </div>
        ),
      });
      return;
    }
    confirmAndDelete({
      title: '确定删除？',
      content: '删除后不可恢复',
      run: () => deleteMutation.mutateAsync({ params: { id: r.id } }),
    });
  };
  const handleToggle = async (r: RuleDecisionTable) => {
    if (r.status === 'disabled') {
      Modal.confirm({
        title: `启用「${r.name}」？`,
        content: r.publishedAt ? '启用后恢复为已发布，运行时按最新发布版本求值' : '该表尚未发布过，启用后恢复为草稿',
        onOk: async () => {
          await toggleMutation.mutateAsync({ params: { id: r.id }, body: { enabled: true } });
          Toast.success('已启用');
        },
      });
      return;
    }
    const usages = await fetchRuleUsages(r.id).catch(() => [] as RuleUsageItem[]);
    confirmDanger({
      title: `停用「${r.name}」？`,
      content: (
        <div>
          <Text>停用后运行时求值将返回空结果（引用方按未命中处理）。</Text>
          {usages.length > 0 && (
            <>
              <Text type="warning" style={{ display: 'block', marginTop: 8 }}>
                该表正被 {usages.length} 处引用，停用将立即影响：
              </Text>
              {renderUsageList(usages)}
            </>
          )}
        </div>
      ),
      onOk: async () => {
        await toggleMutation.mutateAsync({ params: { id: r.id }, body: { enabled: false } });
        Toast.success('已停用');
      },
    });
  };
  const openTest = (r: RuleDecisionTable) => {
    setTestRow(r);
    setTestForm({});
    setTestScope({});
    setTestResult(null);
    setTestExplanations([]);
  };
  const openVersions = (r: RuleDecisionTable) => {
    setVerRow(r);
    setDiffVersion(null);
    setDiffTarget(0);
  };
  const showDiff = (v: number) => {
    setDiffVersion(v);
  };
  const rollback = (v: number) =>
    confirmDanger({
      title: `回滚到 v${v}？`,
      content: '将以该版本快照覆盖当前编辑态并置为草稿',
      onOk: async () => {
        await rollbackMutation.mutateAsync({ params: { id: verRow!.id, version: v } });
        Toast.success('回滚成功');
        setVerRow(null);
      },
    });
  const openCases = (r: RuleDecisionTable) => {
    setCaseRow(r);
    setRunRes(null);
    setEditingCase(null);
    // 每次打开按空白表单开始，避免沿用上一张表/上一次关闭前残留的输入与期望值
    setCaseForm({ name: '', inputValues: {}, expectedValues: {} });
  };
  const resetCaseEditor = (row = caseRow) => {
    if (!row) return;
    setEditingCase(null);
    setCaseForm({
      name: `${row.name} 用例 ${cases.length + 1}`,
      inputValues: Object.fromEntries(row.inputs.map((input) => [input.key, undefined])),
      expectedValues: Object.fromEntries(row.outputs.map((output) => [output.key, output.default ?? undefined])),
    });
  };
  const editCase = (item: RuleTestCase) => {
    if (!caseRow) return;
    setEditingCase(item);
    setCaseForm({
      name: item.name,
      inputValues: flattenInputValues(caseRow.inputs, item.input),
      expectedValues: Object.fromEntries(caseRow.outputs.map((output) => [output.key, item.expected?.[output.key]])),
    });
  };
  const saveCase = async () => {
    if (!caseRow) return;
    if (!caseForm.name.trim()) {
      Toast.warning('请输入用例名称');
      return;
    }
    const payload = {
      name: caseForm.name.trim(),
      input: buildTestScope(caseRow.inputs, caseForm.inputValues),
      expected: buildExpectedValues(caseRow.outputs, caseForm.expectedValues),
    };
    if (editingCase)
      await updateCaseMutation.mutateAsync({ params: { id: caseRow.id, caseId: editingCase.id }, body: payload });
    else await createCaseMutation.mutateAsync({ params: { id: caseRow.id }, body: payload });
    Toast.success(editingCase ? '用例已更新' : '用例已新增');
    setEditingCase(null);
  };
  const duplicateCase = (item: RuleTestCase) => {
    if (!caseRow) return;
    setEditingCase(null);
    setCaseForm({
      name: `${item.name} 副本`,
      inputValues: flattenInputValues(caseRow.inputs, item.input),
      expectedValues: Object.fromEntries(caseRow.outputs.map((output) => [output.key, item.expected?.[output.key]])),
    });
  };
  const generateCaseByRule = (rowIndex: number) => {
    if (!caseRow) return;
    const row = caseRow.rules[rowIndex];
    const generated = generateCaseFromRule(caseRow, row);
    setEditingCase(null);
    setCaseForm({
      name: `${caseRow.name} 行${rowIndex + 1}`,
      inputValues: flattenInputValues(caseRow.inputs, generated.input),
      expectedValues: Object.fromEntries(caseRow.outputs.map((output) => [output.key, generated.expected[output.key]])),
    });
  };
  const runCases = async () => {
    const res = await runCasesMutation.mutateAsync({ params: { id: caseRow!.id } });
    setRunRes(res);
  };
  const runSingleCase = async (item: RuleTestCase) => {
    if (!caseRow) return;
    const res = await runSingleCaseMutation.mutateAsync({ params: { id: caseRow.id }, body: { input: item.input } });
    if (res) {
      const pass = JSON.stringify(res.outputs) === JSON.stringify(item.expected);
      setRunRes((prev) => {
        const base = prev ?? {
          total: cases.length,
          passed: 0,
          failed: 0,
          coverage: 0,
          uncoveredRowIds: caseRow.rules.map((r) => r.id),
          cases: [],
        };
        const nextCases = [
          ...base.cases.filter((c) => c.id !== item.id),
          { id: item.id, name: item.name, pass, expected: item.expected, actual: res.outputs },
        ];
        return {
          ...base,
          cases: nextCases,
          passed: nextCases.filter((c) => c.pass).length,
          failed: nextCases.filter((c) => !c.pass).length,
        };
      });
      Toast[pass ? 'success' : 'error'](pass ? '单条用例通过' : '单条用例失败');
    }
  };
  const delCase = async (cid: number) => {
    await deleteCaseMutation.mutateAsync({ params: { id: caseRow!.id, caseId: cid } });
  };
  const openExec = (r: RuleDecisionTable) => {
    setExecRow(r);
  };
  const runTest = async () => {
    const scope = buildTestScope(testRow!.inputs, testForm);
    setTestScope(scope);
    const res = await runTestMutation.mutateAsync({ params: { id: testRow!.id }, body: { input: scope } });
    if (res) {
      setTestResult(res);
      setTestExplanations(explainDecisionRows(testRow!, scope));
    }
  };

  const saveCurrentTestAsCase = () => {
    if (!testRow || !testResult) return;
    const nameRef = { current: `${testRow.name} 手动测试 ${cases.length + 1}` };
    Modal.confirm({
      title: '保存为测试用例',
      content: (
        <Input
          defaultValue={nameRef.current}
          onChange={(v) => {
            nameRef.current = v;
          }}
          placeholder="用例名称"
        />
      ),
      onOk: async () => {
        const name = nameRef.current.trim();
        if (!name) {
          Toast.warning('请输入用例名称');
          return Promise.reject(new Error('empty'));
        }
        const input = Object.keys(testScope).length ? testScope : buildTestScope(testRow.inputs, testForm);
        await saveCurrentTestAsCaseMutation.mutateAsync({
          params: { id: testRow.id },
          body: { name, input, expected: testResult.outputs },
        });
        Toast.success('已保存为测试用例');
      },
    });
  };

  const renderTestInput = (i: RuleDecisionTable['inputs'][number]) => {
    const value = testForm[i.key];
    if (i.type === 'number') {
      const n = value == null || value === '' ? undefined : Number(value);
      return (
        <InputNumber
          value={Number.isFinite(n) ? n : undefined}
          onChange={(v) => setTestForm({ ...testForm, [i.key]: v == null || v === '' ? undefined : Number(v) })}
          placeholder={i.expr}
          style={{ flex: 1 }}
        />
      );
    }
    if (i.type === 'boolean') {
      const v =
        value === true || value === 'true' ? 'true' : value === false || value === 'false' ? 'false' : undefined;
      return (
        <Select
          value={v}
          onChange={(next) => setTestForm({ ...testForm, [i.key]: coerceRuleValue(next, 'boolean') })}
          optionList={[
            { value: 'true', label: 'true' },
            { value: 'false', label: 'false' },
          ]}
          placeholder={i.expr}
          style={{ flex: 1 }}
        />
      );
    }
    if (i.type === 'date') {
      return (
        <div style={{ flex: 1 }}>
          <DatePicker
            type="dateTime"
            value={value == null || value === '' ? undefined : String(value)}
            onChange={(d) =>
              setTestForm({ ...testForm, [i.key]: d == null ? undefined : formatDateTimeForApi(d as Date) })
            }
            placeholder={i.expr}
            style={{ width: '100%' }}
          />
        </div>
      );
    }
    if (i.dictCode) {
      return (
        <div style={{ flex: 1 }}>
          <DictValueSelect
            dictCode={i.dictCode}
            value={value}
            onChange={(v) => setTestForm({ ...testForm, [i.key]: v })}
            placeholder={i.expr}
          />
        </div>
      );
    }
    return (
      <Input
        value={value == null ? '' : String(value)}
        onChange={(v) => setTestForm({ ...testForm, [i.key]: v })}
        placeholder={i.expr}
        style={{ flex: 1 }}
      />
    );
  };

  const renderTestRulePreview = () => {
    if (!testRow || testRow.rules.length === 0) return null;
    const matchedIds = new Set(testResult?.matchedRowIds ?? []);
    const headStyle = {
      padding: '7px 8px',
      borderBottom: '1px solid var(--semi-color-border)',
      color: 'var(--semi-color-text-2)',
      fontSize: 12,
      whiteSpace: 'nowrap',
      textAlign: 'left',
    } as const;
    const cellStyle = {
      padding: '7px 8px',
      borderBottom: '1px solid var(--semi-color-border)',
      fontSize: 12,
      whiteSpace: 'nowrap',
    } as const;
    return (
      <div style={{ marginTop: 14 }}>
        <Text strong>规则</Text>
        <div
          style={{
            marginTop: 8,
            overflowX: 'auto',
            border: '1px solid var(--semi-color-border)',
            borderRadius: 'var(--semi-border-radius-medium)',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
            <thead>
              <tr>
                <th style={{ ...headStyle, width: 58 }}>行</th>
                {testRow.inputs.map((input) => (
                  <th key={input.key} style={headStyle}>
                    {input.label}
                  </th>
                ))}
                {testRow.outputs.map((output) => (
                  <th key={output.key} style={headStyle}>
                    {output.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {testRow.rules.map((row, index) => {
                const matched = matchedIds.has(row.id);
                return (
                  <tr
                    key={row.id}
                    style={{ background: matched ? 'var(--semi-color-success-light-default)' : undefined }}
                  >
                    <td style={cellStyle}>
                      <Space spacing={4}>
                        <Tag size="small" color={matched ? 'green' : 'grey'}>
                          行 {index + 1}
                        </Tag>
                        <Text size="small">{row.label || row.id}</Text>
                      </Space>
                    </td>
                    {testRow.inputs.map((input, inputIndex) => (
                      <td key={input.key} style={cellStyle}>
                        {row.when[inputIndex] || '-'}
                      </td>
                    ))}
                    {testRow.outputs.map((output) => (
                      <td key={output.key} style={cellStyle}>
                        {formatRuleValue(row.then[output.key] ?? output.default)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const renderCaseValueInput = (
    key: string,
    type: RuleDecisionTable['inputs'][number]['type'],
    values: Record<string, unknown>,
    onChange: (next: Record<string, unknown>) => void,
    placeholder?: string,
    dictCode?: string | null,
  ) => {
    const value = values[key];
    if (type === 'number') {
      const n = value == null || value === '' ? undefined : Number(value);
      return (
        <InputNumber
          size="small"
          value={Number.isFinite(n) ? n : undefined}
          onChange={(v) => onChange({ ...values, [key]: v == null || v === '' ? undefined : Number(v) })}
          placeholder={placeholder}
          style={{ width: '100%' }}
        />
      );
    }
    if (type === 'boolean') {
      const v =
        value === true || value === 'true' ? 'true' : value === false || value === 'false' ? 'false' : undefined;
      return (
        <Select
          size="small"
          value={v}
          onChange={(next) => onChange({ ...values, [key]: coerceRuleValue(next, 'boolean') })}
          optionList={[
            { value: 'true', label: 'true' },
            { value: 'false', label: 'false' },
          ]}
          showClear
          placeholder={placeholder}
          style={{ width: '100%' }}
        />
      );
    }
    if (type === 'date') {
      return (
        <DatePicker
          size="small"
          type="dateTime"
          value={value == null || value === '' ? undefined : String(value)}
          onChange={(d) => onChange({ ...values, [key]: d == null ? undefined : formatDateTimeForApi(d as Date) })}
          placeholder={placeholder}
          style={{ width: '100%' }}
        />
      );
    }
    if (dictCode) {
      return (
        <DictValueSelect
          size="small"
          dictCode={dictCode}
          value={value}
          onChange={(v) => onChange({ ...values, [key]: v })}
          placeholder={placeholder}
        />
      );
    }
    return (
      <Input
        size="small"
        value={value == null ? '' : String(value)}
        onChange={(v) => onChange({ ...values, [key]: v })}
        placeholder={placeholder}
        style={{ width: '100%' }}
      />
    );
  };

  const renderCaseEditor = () => {
    if (!caseRow) return null;
    return (
      <div
        style={{
          border: '1px solid var(--semi-color-border)',
          borderRadius: 'var(--semi-border-radius-medium)',
          padding: 12,
          marginBottom: 12,
        }}
      >
        <Space vertical align="start" style={{ width: '100%' }}>
          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Text strong>{editingCase ? '编辑用例' : '新增用例'}</Text>
            <Button size="small" theme="borderless" onClick={() => resetCaseEditor()}>
              清空
            </Button>
          </Space>
          <Input
            size="small"
            value={caseForm.name}
            onChange={(v) => setCaseForm((prev) => ({ ...prev, name: v }))}
            placeholder="用例名称"
            style={{ width: '100%' }}
          />
          <div
            className="auto-grid"
            style={{
              width: '100%',
              ['--auto-grid-min' as string]: '260px',
              ['--auto-grid-cols' as string]: 2,
              ['--auto-grid-gap' as string]: '12px',
            }}
          >
            <div>
              <Text strong size="small">
                输入
              </Text>
              <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                {caseRow.inputs.map((input) => (
                  <div
                    key={input.key}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '110px minmax(0, 1fr)',
                      gap: 8,
                      alignItems: 'center',
                    }}
                  >
                    <Text size="small" type="tertiary">
                      {input.label}
                    </Text>
                    {renderCaseValueInput(
                      input.key,
                      input.type,
                      caseForm.inputValues,
                      (next) => setCaseForm((prev) => ({ ...prev, inputValues: next })),
                      input.expr,
                      input.dictCode,
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div>
              <Text strong size="small">
                期望输出
              </Text>
              <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                {caseRow.outputs.map((output) => (
                  <div
                    key={output.key}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '110px minmax(0, 1fr)',
                      gap: 8,
                      alignItems: 'center',
                    }}
                  >
                    <Text size="small" type="tertiary">
                      {output.label}
                    </Text>
                    {renderCaseValueInput(
                      output.key,
                      output.type,
                      caseForm.expectedValues,
                      (next) => setCaseForm((prev) => ({ ...prev, expectedValues: next })),
                      output.default == null ? output.key : `默认 ${formatRuleValue(output.default)}`,
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
          <Space spacing={8}>
            <Button
              size="small"
              type="primary"
              loading={createCaseMutation.isPending || updateCaseMutation.isPending}
              onClick={saveCase}
            >
              {editingCase ? '保存用例' : '新增用例'}
            </Button>
            {editingCase && (
              <Button size="small" theme="borderless" onClick={() => resetCaseEditor()}>
                取消编辑
              </Button>
            )}
          </Space>
        </Space>
      </div>
    );
  };

  const renderCaseResult = (item: RuleTestCase) => {
    const res = runRes?.cases.find((x) => x.id === item.id);
    if (!res) return null;
    const diff = diffCaseOutputs(res);
    return (
      <div
        style={{
          marginTop: 8,
          padding: 8,
          background: 'var(--semi-color-fill-0)',
          borderRadius: 'var(--semi-border-radius-medium)',
        }}
      >
        <Space spacing={8}>
          <Tag color={res.pass ? 'green' : 'red'}>{res.pass ? '通过' : '失败'}</Tag>
          <Text size="small" type="tertiary">
            实际输出 / 期望输出
          </Text>
        </Space>
        <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
          {diff.map((d) => (
            <Text key={d.key} size="small" type={d.equal ? 'tertiary' : 'danger'}>
              {d.key}: 实际 {formatRuleValue(d.actual)} / 期望 {formatRuleValue(d.expected)}
            </Text>
          ))}
        </div>
      </div>
    );
  };

  const columns: ColumnProps<RuleDecisionTable>[] = [
    copyableNoColumn<RuleDecisionTable>('Key', 'key', { width: 200 }),
    { title: '名称', dataIndex: 'name', ...sortColumn('name'), minWidth: 160, render: renderEllipsis },
    {
      title: '命中策略',
      dataIndex: 'hitPolicy',
      width: 110,
      render: (p: string) => HIT_POLICIES.find((x) => x.value === p)?.label ?? p,
    },
    {
      title: '规模',
      width: 120,
      render: (_: unknown, r: RuleDecisionTable) => (
        <Text type="tertiary" size="small">
          {r.inputs.length}入/{r.outputs.length}出/{r.rules.length}行
        </Text>
      ),
    },
    { title: '版本', dataIndex: 'version', width: 70 },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    // 固定列必须连续贴在末尾：createdAtColumn 不带 fixed，夹在状态与操作列之间会撕开右侧固定层
    overflowTagColumn<RuleDecisionTable>({
      title: '状态',
      dataIndex: 'status',
      width: 132,
      fixed: 'right',
      contentWidth: 100,
      getItems: (s, record) => {
        const status = s as string;
        return [
          { key: 'status', label: STATUS[status]?.text ?? status, color: STATUS[status]?.color },
          ...(record.gray && status === 'published'
            ? [{ key: 'gray', label: `灰度 ${record.gray.grayPercent}%`, color: 'cyan' as const }]
            : []),
          ...(record.reviewStatus === 'pending' ? [{ key: 'review', label: '待审批', color: 'blue' as const }] : []),
          ...(record.dirty && status === 'published' && record.reviewStatus !== 'pending'
            ? [{ key: 'dirty', label: '改动未发布', color: 'orange' as const }]
            : []),
        ];
      },
      tagSize: 'small',
    }),
    createOperationColumn<RuleDecisionTable>({
      width: 210,
      desktopInlineKeys: ['edit', 'publish'],
      actions: (r) => [
        { key: 'test', label: '测试', onClick: () => openTest(r) },
        { key: 'simulate', label: '批量仿真', onClick: () => openSimulate(r) },
        { key: 'versions', label: '版本', onClick: () => openVersions(r) },
        { key: 'cases', label: '用例', onClick: () => openCases(r) },
        {
          key: 'stats',
          label: '分析',
          onClick: () => {
            setStatsDays(30);
            setStatsRow(r);
          },
        },
        { key: 'shadow', label: '影子对比', onClick: () => void runShadow(r) },
        { key: 'audit', label: '审计', onClick: () => openExec(r) },
        { key: 'edit', label: '编辑', hidden: !canEdit, onClick: () => openEdit(r) },
        {
          key: 'publish',
          label: approvalEnabled ? '申请发布' : '发布',
          hidden: !canPublish || r.status === 'disabled' || r.reviewStatus === 'pending',
          onClick: () => handlePublish(r),
        },
        {
          key: 'gray-complete',
          label: '灰度转正',
          hidden: !canPublish || !r.gray || r.status !== 'published',
          onClick: () => handleGray(r, 'complete'),
        },
        {
          key: 'gray-cancel',
          label: '放弃灰度',
          danger: true,
          hidden: !canPublish || !r.gray || r.status !== 'published',
          onClick: () => handleGray(r, 'cancel'),
        },
        {
          key: 'approve',
          label: '批准发布',
          hidden: !canApprove || r.reviewStatus !== 'pending',
          onClick: () => handleReview(r, true),
        },
        {
          key: 'reject',
          label: '驳回申请',
          danger: true,
          hidden: !canApprove || r.reviewStatus !== 'pending',
          onClick: () => handleReview(r, false),
        },
        { key: 'duplicate', label: '复制', hidden: !canCreate, onClick: () => duplicateTable(r) },
        { key: 'export-json', label: '导出 JSON', onClick: () => exportTable(r) },
        { key: 'export-csv', label: '导出 CSV', onClick: () => exportTableCsv(r) },
        {
          key: 'toggle',
          label: r.status === 'disabled' ? '启用' : '停用',
          danger: r.status !== 'disabled',
          hidden: !canPublish,
          onClick: () => void handleToggle(r),
        },
        { key: 'delete', label: '删除', danger: true, hidden: !canDelete, onClick: () => void handleDelete(r) },
      ],
    }),
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'status']}
        overrides={{
          status: (p) => (
            <StatusSelect
              items={[
                { value: 'draft', label: '草稿' },
                { value: 'published', label: '已发布' },
                { value: 'disabled', label: '已禁用' },
              ]}
              {...p.bind('status')}
            />
          ),
        }}
        actions={
          canCreate ? (
            <Button icon={<Upload size={14} />} onClick={importTable}>
              导入
            </Button>
          ) : null
        }
        create={canCreate ? <CreateButton onClick={openCreate} /> : null}
        filterTitle="决策表筛选"
      />
      <ConfigurableTable
        columns={columns}
        empty="暂无数据"
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <AppModal
        {...modal.modalProps}
        onCancel={() => {
          modal.close();
          setEditorFullscreen(false);
        }}
        okButtonProps={{ ...modal.modalProps.okButtonProps, disabled: draftErrors.length > 0 }}
        width={1180}
        fullscreen={editorFullscreen}
        onToggleFullscreen={() => setEditorFullscreen((v) => !v)}
        bodyStyle={{ maxHeight: editorFullscreen ? 'calc(100vh - 132px)' : '78vh', overflowY: 'auto' }}
      >
        <Form
          {...modal.formProps}
          key={`${modal.formKey}-${importSeed ? `import-${importSeed.key ?? 'new'}` : 'new'}`}
          initValues={
            modal.editing
              ? {
                  key: modal.editing.key,
                  name: modal.editing.name,
                  description: modal.editing.description,
                  hitPolicy: modal.editing.hitPolicy,
                  collectAggregate: modal.editing.settings?.collectAggregate ?? 'list',
                  fallbackToDefaults: !!modal.editing.settings?.fallbackToDefaults,
                }
              : {
                  key: importSeed?.key,
                  name: importSeed?.name,
                  description: importSeed?.description,
                  hitPolicy: importSeed?.hitPolicy ?? 'first',
                  collectAggregate: importSeed?.settings?.collectAggregate ?? 'list',
                  fallbackToDefaults: !!importSeed?.settings?.fallbackToDefaults,
                }
          }
        >
          <Form.Input
            field="key"
            label="Key"
            disabled={modal.isEdit}
            rules={[{ required: true, message: 'key 必填' }]}
            placeholder="如 member_level"
          />
          <Form.Input field="name" label="名称" rules={[{ required: true, message: '名称必填' }]} />
          <Form.Select
            field="hitPolicy"
            label="命中策略"
            optionList={HIT_POLICIES}
            onChange={(v) => setEditorHitPolicy(v as RuleHitPolicy)}
            style={{ width: '100%' }}
          />
          {editorHitPolicy === 'collect' && (
            <Form.Select
              field="collectAggregate"
              label="聚合方式"
              optionList={COLLECT_AGGREGATES}
              style={{ width: '100%' }}
              extraText="collect 策略下多行命中的输出聚合方式；数值聚合仅对数值输出列有意义"
            />
          )}
          <Form.Switch
            field="fallbackToDefaults"
            label="未命中回退"
            extraText="开启后未命中任何规则时返回各输出列默认值（matched 仍为 false）"
          />
          <Form.TextArea field="description" label="描述" autosize={{ minRows: 2, maxRows: 3 }} maxCount={500} />
        </Form>
        <div
          style={{
            marginTop: 12,
            padding: 12,
            borderRadius: 'var(--semi-border-radius-medium)',
            background:
              draftErrors.length > 0
                ? 'var(--semi-color-danger-light-default)'
                : draftWarnings.length > 0
                  ? 'var(--semi-color-warning-light-default)'
                  : 'var(--semi-color-success-light-default)',
          }}
        >
          <Space spacing={8} align="start" vertical style={{ width: '100%' }}>
            <Space spacing={8}>
              <Tag color={draftErrors.length > 0 ? 'red' : draftWarnings.length > 0 ? 'orange' : 'green'}>规则体检</Tag>
              <Text size="small">
                {draftErrors.length > 0
                  ? `${draftErrors.length} 个错误`
                  : draftWarnings.length > 0
                    ? `${draftWarnings.length} 项提醒`
                    : '未发现明显问题'}
              </Text>
            </Space>
            {draftErrors.length > 0
              ? renderIssueList(draftErrors)
              : draftWarnings.length > 0
                ? renderIssueList(draftWarnings)
                : null}
          </Space>
        </div>
        <div style={{ marginTop: 16 }}>
          <DecisionTableEditor
            inputs={draft.inputs}
            outputs={draft.outputs}
            rules={draft.rules}
            hitPolicy={editorHitPolicy}
            onChange={setDraft}
          />
        </div>
      </AppModal>

      <AppModal
        title={`测试求值 · ${testRow?.name ?? ''}`}
        visible={!!testRow}
        onOk={runTest}
        okText="运行"
        onCancel={() => setTestRow(null)}
        width={760}
        closeOnEsc
      >
        {(testRow?.inputs ?? []).length === 0 ? (
          <Text type="tertiary">该表无输入列，无法测试</Text>
        ) : (
          (testRow?.inputs ?? []).map((i) => (
            <div key={i.key} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Text style={{ width: 120, textAlign: 'right' }}>
                {i.label}
                <Text type="tertiary" size="small">
                  （{i.type}）
                </Text>
              </Text>
              {renderTestInput(i)}
            </div>
          ))
        )}
        {renderTestRulePreview()}
        {testResult && (
          <div
            style={{
              marginTop: 12,
              background: 'var(--semi-color-fill-0)',
              padding: 12,
              borderRadius: 'var(--semi-border-radius-medium)',
            }}
          >
            <Space spacing={8} align="center">
              <Tag color={testResult.matched ? 'green' : 'red'}>
                {testResult.matched
                  ? '命中'
                  : testResult.reason === 'unique_conflict'
                    ? '唯一命中冲突'
                    : testResult.reason === 'any_conflict'
                      ? '输出不一致'
                      : '未命中'}
              </Tag>
              {testResult.matched && testResult.hitPolicy === 'collect' && (
                <Tag color="blue" size="small">
                  聚合 {testRow?.settings?.collectAggregate ?? 'list'}
                </Tag>
              )}
              {testResult.usedFallback && (
                <Tag color="orange" size="small">
                  已回退默认值
                </Tag>
              )}
              {testResult.matched && (
                <Text type="tertiary" size="small">
                  命中行 {testResult.matchedRowIds.join(', ')}
                </Text>
              )}
              {!testResult.matched && testResult.reason === 'unique_conflict' && (
                <Text type="danger" size="small">
                  unique 策略要求唯一命中，实际命中多行：{testResult.matchedRowIds.join(', ')}
                </Text>
              )}
              {!testResult.matched && testResult.reason === 'any_conflict' && (
                <Text type="danger" size="small">
                  any 策略要求多命中行输出一致，冲突行：{testResult.matchedRowIds.join(', ')}
                </Text>
              )}
              <Button
                size="small"
                theme="borderless"
                icon={<Save size={14} />}
                loading={saveCurrentTestAsCaseMutation.isPending}
                onClick={saveCurrentTestAsCase}
              >
                保存为用例
              </Button>
            </Space>
            <JsonBlock value={testResult.outputs} style={{ marginTop: 8 }} />
            {testExplanations.length > 0 && (
              <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
                <Text strong>命中解释</Text>
                {testExplanations.map((row) => (
                  <div
                    key={row.rowId}
                    style={{
                      padding: 8,
                      border: '1px solid var(--semi-color-border)',
                      borderRadius: 'var(--semi-border-radius-medium)',
                      background: row.matched ? 'var(--semi-color-success-light-default)' : 'var(--surface-card)',
                    }}
                  >
                    <Space spacing={8} align="center">
                      <Tag color={row.matched ? 'green' : 'grey'}>行 {row.index + 1}</Tag>
                      <Text size="small">{row.label || row.rowId}</Text>
                    </Space>
                    <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
                      {row.cells.map((cell) => (
                        <Text
                          key={`${row.rowId}-${cell.inputKey}`}
                          size="small"
                          type={cell.matched ? 'tertiary' : 'danger'}
                        >
                          {cell.label}: {cell.condition || '-'} · 输入 {formatRuleValue(cell.value)} · {cell.detail}
                        </Text>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </AppModal>

      <SideSheet
        title={`版本历史 · ${verRow?.name ?? ''}`}
        visible={!!verRow}
        onCancel={() => setVerRow(null)}
        width={480}
      >
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
          <Text type="tertiary" size="small">
            对比
          </Text>
          <Select
            size="small"
            placeholder="基准版本"
            value={diffVersion ?? undefined}
            onChange={(v) => setDiffVersion(v as number)}
            optionList={versions.map((v) => ({ value: v.version, label: `v${v.version}` }))}
            style={{ width: 110 }}
          />
          <Text type="tertiary" size="small">
            →
          </Text>
          <Select
            size="small"
            value={diffTarget}
            onChange={(v) => setDiffTarget(v as number)}
            optionList={[
              { value: 0, label: '当前编辑态' },
              ...versions.map((v) => ({ value: v.version, label: `v${v.version}` })),
            ]}
            style={{ width: 130 }}
          />
        </div>
        <List
          dataSource={versions}
          emptyContent={<Text type="tertiary">暂无已发布版本</Text>}
          renderItem={(v) => (
            <List.Item
              main={
                <>
                  <Text strong>v{v.version}</Text>{' '}
                  <Text type="tertiary" size="small">
                    {v.publishedAt}
                  </Text>
                </>
              }
              extra={
                <>
                  <Button
                    size="small"
                    theme="borderless"
                    onClick={() => {
                      setDiffTarget(0);
                      showDiff(v.version);
                    }}
                  >
                    对比当前
                  </Button>
                  <Button size="small" theme="borderless" onClick={() => rollback(v.version)}>
                    回滚
                  </Button>
                </>
              }
            />
          )}
        />
        {diff && (
          <TextBlock style={{ marginTop: 12 }}>
            {`v${diff.from} → ${diff.to === 0 ? '当前' : `v${diff.to}`}\n` +
              (diff.changes.length
                ? diff.changes.map((c) => `[${c.op}] ${c.kind} ${c.ref}: ${c.detail}`).join('\n')
                : '无差异')}
          </TextBlock>
        )}
      </SideSheet>

      <SideSheet
        title={`测试矩阵 · ${caseRow?.name ?? ''}`}
        visible={!!caseRow}
        onCancel={() => setCaseRow(null)}
        width={720}
      >
        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <Button size="small" onClick={() => resetCaseEditor()}>
            新增用例
          </Button>
          <Select
            size="small"
            placeholder="按规则行生成"
            style={{ width: 150 }}
            optionList={(caseRow?.rules ?? []).map((row, index) => ({
              value: String(index),
              label: `行 ${index + 1} ${row.label ?? row.id}`,
            }))}
            onChange={(v) => generateCaseByRule(Number(v))}
          />
          <Button size="small" onClick={importCases}>
            导入用例
          </Button>
          <Button size="small" onClick={exportCases} disabled={cases.length === 0}>
            导出用例
          </Button>
          <Button size="small" type="primary" onClick={runCases}>
            运行全部
          </Button>
        </div>
        {renderCaseEditor()}
        {runRes && (
          <div
            style={{
              marginBottom: 12,
              background: 'var(--semi-color-fill-0)',
              padding: 12,
              borderRadius: 'var(--semi-border-radius-medium)',
            }}
          >
            <Space spacing={8}>
              <Tag color={runRes.failed > 0 ? 'red' : 'green'}>
                通过 {runRes.passed}/{runRes.total}
              </Tag>
              <Tag color={runRes.coverage < 100 ? 'orange' : 'green'}>覆盖率 {runRes.coverage}%</Tag>
            </Space>
            {runRes.uncoveredRowIds.length > 0 && (
              <Text size="small" type="warning" style={{ display: 'block', marginTop: 6 }}>
                未覆盖行: {runRes.uncoveredRowIds.join(', ')}
              </Text>
            )}
          </div>
        )}
        {cases.length === 0 ? (
          <Empty description="暂无用例" />
        ) : (
          <List
            dataSource={cases}
            renderItem={(c) => (
              <List.Item
                main={
                  <div>
                    <Space spacing={8}>
                      <Text strong>{c.name}</Text>
                      {runRes?.cases.find((x) => x.id === c.id) && (
                        <Tag color={runRes.cases.find((x) => x.id === c.id)?.pass ? 'green' : 'red'}>
                          {runRes.cases.find((x) => x.id === c.id)?.pass ? '通过' : '失败'}
                        </Tag>
                      )}
                    </Space>
                    <Text type="tertiary" size="small" style={{ display: 'block', marginTop: 4 }}>
                      输入 {JSON.stringify(c.input)} · 期望 {JSON.stringify(c.expected)}
                    </Text>
                    {renderCaseResult(c)}
                  </div>
                }
                extra={
                  <Space spacing={2}>
                    <Button size="small" theme="borderless" onClick={() => editCase(c)}>
                      编辑
                    </Button>
                    <Button size="small" theme="borderless" onClick={() => duplicateCase(c)}>
                      复制
                    </Button>
                    <Button size="small" theme="borderless" onClick={() => runSingleCase(c)}>
                      运行
                    </Button>
                    <Button size="small" theme="borderless" type="danger" onClick={() => delCase(c.id)}>
                      删除
                    </Button>
                  </Space>
                }
              />
            )}
          />
        )}
      </SideSheet>

      <SideSheet
        title={`决策审计 · ${execRow?.name ?? ''}`}
        visible={!!execRow}
        onCancel={() => setExecRow(null)}
        width={560}
      >
        <List
          loading={execsQuery.isFetching}
          dataSource={execs}
          emptyContent={<Text type="tertiary">暂无执行记录</Text>}
          renderItem={(e) => (
            <List.Item
              main={
                <>
                  <Text strong>{e.matched ? '命中' : '未命中'}</Text> <Tag size="small">{e.source}</Tag>{' '}
                  {e.bizRef ? (
                    <Text type="tertiary" size="small">
                      {e.bizRef}
                    </Text>
                  ) : null}
                  <Text type="tertiary" size="small" style={{ display: 'block' }}>
                    {e.createdAt} · 行 {e.matchedRowIds.join(',') || EMPTY_PLACEHOLDER}
                  </Text>
                  <Text size="small" style={{ display: 'block' }}>
                    out: {JSON.stringify(e.outputs)}
                  </Text>
                </>
              }
            />
          )}
        />
      </SideSheet>

      <SideSheet
        title={`命中分析 · ${statsRow?.name ?? ''}`}
        visible={!!statsRow}
        onCancel={() => setStatsRow(null)}
        width={620}
      >
        <Space spacing={8} align="center" style={{ marginBottom: 12 }}>
          <Text type="tertiary" size="small">
            统计周期
          </Text>
          <Select
            size="small"
            value={statsDays}
            onChange={(v) => setStatsDays(Number(v))}
            optionList={[
              { value: 7, label: '近 7 天' },
              { value: 30, label: '近 30 天' },
              { value: 90, label: '近 90 天' },
            ]}
            style={{ width: 110 }}
          />
        </Space>
        {stats && (
          <div style={{ display: 'grid', gap: 16 }}>
            <Space spacing={12} wrap>
              <Tag size="large">求值 {stats.total}</Tag>
              <Tag size="large" color="green">
                命中 {stats.matched}
              </Tag>
              <Tag size="large" color="red">
                未命中 {stats.unmatched}
              </Tag>
              <Tag size="large" color={stats.total > 0 && stats.unmatched / stats.total > 0.2 ? 'orange' : 'blue'}>
                命中率 {stats.total > 0 ? Math.round((stats.matched / stats.total) * 100) : 0}%
              </Tag>
            </Space>
            <div>
              <Text strong size="small">
                规则行命中分布
              </Text>
              {stats.rowHits.length === 0 ? (
                <Text type="tertiary" size="small" style={{ display: 'block', marginTop: 6 }}>
                  暂无命中数据
                </Text>
              ) : (
                <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                  {stats.rowHits.map((h) => {
                    const max = stats.rowHits[0]?.count || 1;
                    const rowLabel = statsRow?.rules.find((x) => x.id === h.rowId)?.label;
                    return (
                      <div
                        key={h.rowId}
                        style={{ display: 'grid', gridTemplateColumns: '150px 1fr 56px', gap: 8, alignItems: 'center' }}
                      >
                        <Text size="small" ellipsis={{ showTooltip: true }}>
                          {rowLabel || h.rowId}
                        </Text>
                        <DataBar
                          value={h.count}
                          max={max}
                          minPercent={4}
                          height={10}
                          track="var(--semi-color-fill-0)"
                        />
                        <Text type="tertiary" size="small">
                          {h.count}
                        </Text>
                      </div>
                    );
                  })}
                </div>
              )}
              {statsRow &&
                stats.rowHits.length > 0 &&
                (() => {
                  const hitIds = new Set(stats.rowHits.map((h) => h.rowId));
                  const deadRows = statsRow.rules.filter((x) => !hitIds.has(x.id));
                  return deadRows.length > 0 ? (
                    <Text type="warning" size="small" style={{ display: 'block', marginTop: 8 }}>
                      周期内零命中行：{deadRows.map((x, i) => x.label || `行${i + 1}(${x.id})`).join('、')}
                      （可评估精简）
                    </Text>
                  ) : null;
                })()}
            </div>
            <div>
              <Text strong size="small">
                按日趋势
              </Text>
              {stats.byDay.length === 0 ? (
                <Text type="tertiary" size="small" style={{ display: 'block', marginTop: 6 }}>
                  暂无数据
                </Text>
              ) : (
                <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>
                  {stats.byDay.map((d) => {
                    const max = Math.max(...stats.byDay.map((x) => x.total), 1);
                    return (
                      <div
                        key={d.date}
                        style={{ display: 'grid', gridTemplateColumns: '90px 1fr 90px', gap: 8, alignItems: 'center' }}
                      >
                        <Text type="tertiary" size="small">
                          {d.date}
                        </Text>
                        <DataBar
                          value={d.total}
                          max={max}
                          color="var(--semi-color-success)"
                          track="var(--semi-color-fill-0)"
                        />
                        <Text type="tertiary" size="small">
                          {d.matched}/{d.total} 命中
                        </Text>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div>
              <Text strong size="small">
                来源分布
              </Text>
              <Space spacing={8} style={{ marginTop: 6 }} wrap>
                {stats.bySource.length === 0 ? (
                  <Text type="tertiary" size="small">
                    暂无数据
                  </Text>
                ) : (
                  stats.bySource.map((s) => (
                    <Tag key={s.source} size="small">
                      {s.source}: {s.count}
                    </Tag>
                  ))
                )}
              </Space>
            </div>
          </div>
        )}
      </SideSheet>

      <SideSheet title={`影子对比 · ${shadowRow?.name ?? ''}`} visible={!!shadowRow} onCancel={closeShadow} width={640}>
        <Text type="tertiary" size="small">
          以最近执行记录的输入重放当前编辑态，评估「若现在发布」的行为差异（不影响线上）。
        </Text>
        {shadowMutation.isPending && (
          <Text type="tertiary" size="small" style={{ display: 'block', marginTop: 12 }}>
            正在重放…
          </Text>
        )}
        {shadowResult && (
          <div style={{ marginTop: 12, display: 'grid', gap: 12 }}>
            <Space spacing={8}>
              <Tag size="large">重放 {shadowResult.total}</Tag>
              <Tag size="large" color="green">
                一致 {shadowResult.same}
              </Tag>
              <Tag size="large" color={shadowResult.changed > 0 ? 'red' : 'green'}>
                差异 {shadowResult.changed}
              </Tag>
            </Space>
            {shadowResult.total === 0 && (
              <Text type="tertiary" size="small">
                暂无历史执行记录可重放，可先在线上运行一段时间或手动测试后再对比。
              </Text>
            )}
            {shadowResult.changed > 0 && (
              <>
                <Text strong size="small">
                  差异样本（最多 20 条）
                </Text>
                <List
                  dataSource={shadowResult.samples}
                  renderItem={(s) => (
                    <List.Item
                      main={
                        <div style={{ display: 'grid', gap: 4 }}>
                          <Space spacing={8}>
                            <Text type="tertiary" size="small">
                              执行 #{s.executionId}
                            </Text>
                            <Tag size="small" color={s.beforeMatched ? 'green' : 'grey'}>
                              线上{s.beforeMatched ? '命中' : '未命中'}
                            </Tag>
                            <Tag size="small" color={s.afterMatched ? 'green' : 'grey'}>
                              编辑态{s.afterMatched ? '命中' : '未命中'}
                            </Tag>
                          </Space>
                          <Text size="small" type="tertiary">
                            in: {JSON.stringify(s.input)}
                          </Text>
                          <Text size="small">线上: {JSON.stringify(s.before)}</Text>
                          <Text size="small" type="danger">
                            编辑态: {JSON.stringify(s.after)}
                          </Text>
                        </div>
                      }
                    />
                  )}
                />
              </>
            )}
          </div>
        )}
      </SideSheet>

      {/* 批量仿真：JSON Lines 输入，逐行以编辑态求值 */}
      <AppModal
        title={`批量仿真「${simulateRow?.name ?? ''}」（按编辑态求值，每行一条 JSON）`}
        visible={!!simulateRow}
        closeOnEsc
        width={760}
        onCancel={() => setSimulateRow(null)}
        footer={
          <Space spacing={8}>
            <Button onClick={() => setSimulateRow(null)}>关闭</Button>
            <Button theme="solid" loading={simulateMutation.isPending} onClick={() => void runSimulate()}>
              运行仿真
            </Button>
          </Space>
        }
      >
        <TextArea
          rows={7}
          value={simulateText}
          onChange={setSimulateText}
          placeholder={'{"form": {"amount": 5000}}\n{"form": {"amount": 12000}}'}
          style={{ fontFamily: 'monospace' }}
        />
        {simulateResult ? (
          <div style={{ marginTop: 12 }}>
            <Space spacing={12} style={{ marginBottom: 8 }}>
              <Text strong>共 {simulateResult.total} 行</Text>
              <Text style={{ color: 'var(--semi-color-success)' }}>命中 {simulateResult.matched}</Text>
              <Text type="tertiary">未命中 {simulateResult.unmatched}</Text>
              {simulateResult.errors > 0 ? <Text type="danger">异常 {simulateResult.errors}</Text> : null}
              <Text type="tertiary">
                命中率 {simulateResult.total ? Math.round((simulateResult.matched / simulateResult.total) * 100) : 0}%
              </Text>
            </Space>
            {simulateResult.rowHits.length > 0 ? (
              <div style={{ marginBottom: 8 }}>
                <Text type="tertiary" size="small">
                  规则行命中分布：
                </Text>
                <Space spacing={4} wrap>
                  {simulateResult.rowHits.map((h) => (
                    <Tag key={h.rowId} size="small">
                      {h.rowId} × {h.count}
                    </Tag>
                  ))}
                </Space>
              </div>
            ) : null}
            <ConfigurableTable
              bordered
              size="small"
              rowKey="index"
              columns={
                [
                  { title: '#', dataIndex: 'index', width: 60, render: (v: number) => v + 1 },
                  {
                    title: '命中',
                    dataIndex: 'matched',
                    width: 90,
                    render: (v: boolean, r: RuleSimulateResult['results'][number]) =>
                      r.error ? (
                        <Tag size="small" color="red">
                          异常
                        </Tag>
                      ) : (
                        <Tag size="small" color={v ? 'green' : 'grey'}>
                          {v ? '命中' : '未命中'}
                        </Tag>
                      ),
                  },
                  {
                    title: '命中行',
                    dataIndex: 'matchedRowIds',
                    width: 110,
                    render: (v: string[]) => renderEllipsis(v.join(', ')),
                  },
                  {
                    title: '输出',
                    dataIndex: 'outputs',
                    width: 300,
                    render: (v: Record<string, unknown>, r: RuleSimulateResult['results'][number]) =>
                      renderEllipsis(r.error ?? JSON.stringify(v)),
                  },
                ] as ColumnProps<RuleSimulateResult['results'][number]>[]
              }
              dataSource={simulateResult.results}
              pagination={false}
              style={{ maxHeight: 300, overflowY: 'auto' }}
            />
          </div>
        ) : null}
      </AppModal>
    </div>
  );
}
