/**
 * 流程设计器仿真抽屉：收集测试表单数据，并在流程图中呈现 dry-run 运行态。
 */
import { JsonEditor } from '@/components/JsonEditor';
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { HotkeysProvider } from '@tanstack/react-hotkeys';
import {
  Banner,
  Button,
  Checkbox,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import { AppSideSheet } from '@/components/AppSideSheet';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import {
  Bookmark,
  Bug,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Clock,
  FastForward,
  GitCompare,
  Keyboard,
  ListChecks,
  Minus,
  PanelRightClose,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Save,
  SlidersHorizontal,
  Trash2,
  Wand2,
  XCircle,
} from 'lucide-react';
import type {
  WorkflowFlowData,
  WorkflowFormField,
  WorkflowFormSettings,
  WorkflowSimulationDecision,
  WorkflowSimulationResult,
} from '@zenith/shared/workflow';
import { computeWorkflowDerivedValues, initializeWorkflowFormValues } from '@zenith/shared/workflow';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import AppModal from '@/components/AppModal';
import WorkflowFormRenderer from './WorkflowFormRenderer';
import FlowRenderer from './FlowRenderer';
import type { FlowBranch, FlowNode, FlowProcess, NodeRuntimeInfo } from '../types';
import {
  useDeleteWorkflowSimulationCase,
  useSaveWorkflowSimulationCase,
  useWorkflowDesignerSimulation,
  useWorkflowSimulationCases,
  workflowSimulationInput,
} from '@/hooks/queries/workflow-designer';
import {
  BLOCK_META,
  EMPTY_SIMULATION_CASES,
  HEALTH_META,
  RESULT_META,
  SIMULATION_LEGEND,
  STATUS_META,
  formatSimDuration,
} from './simulation/meta';
import { defaultFormDataFromFields, generateMockFormData, type UserOption } from './simulation/mock-data';
import {
  buildLocalHealthIssues,
  pathText,
  uniquePath,
  uniqueKeys,
  nodeLabel,
  nodeTypeCanDecide,
  runtimeNodeKey,
  flowDataEntryKeys,
  branchGatewayKeys,
} from './simulation/health';
import {
  cssAttrValue,
  edgeMatchesSelectedBranch,
  keepNodeVisibleInCanvas,
  type SelectedSimulationBranch,
} from './simulation/canvas';
import WorkflowSimulationHotkeys from './WorkflowSimulationHotkeys';

/** 仿真抽屉内的快捷键注册在 workflow-simulation scope，抽屉独占时需保持该 scope 可用。 */
const SIMULATION_HOTKEY_SCOPES = ['workflow-simulation'] as const;

interface WorkflowSimulationDrawerProps {
  visible: boolean;
  definitionId?: number | null;
  flowData: WorkflowFlowData;
  process: FlowProcess;
  formFields: WorkflowFormField[];
  formSettings?: WorkflowFormSettings;
  users: UserOption[];
  onClose: () => void;
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function pickValidationMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (!error || typeof error !== 'object') return '请先补全仿真表单必填项';

  const seen = new Set<unknown>();
  const readMessage = (value: unknown): string | null => {
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) {
        const message = readMessage(item);
        if (message) return message;
      }
    }
    for (const item of Object.values(record)) {
      if (Array.isArray(item)) {
        for (const child of item) {
          const message = readMessage(child);
          if (message) return message;
        }
      } else {
        const message = readMessage(item);
        if (message) return message;
      }
    }
    return null;
  };

  return readMessage(error) ?? '请先补全仿真表单必填项';
}

export default function WorkflowSimulationDrawer({
  visible,
  definitionId,
  flowData,
  process,
  formFields,
  formSettings,
  users,
  onClose,
}: Readonly<WorkflowSimulationDrawerProps>) {
  // useEditModal 例外：工作流设计器仿真抽屉表单（模拟发起 / 审批，不保存实体）
  const formApi = useRef<FormApi | null>(null);
  const replayTimer = useRef<number | null>(null);
  const graphCanvasRef = useRef<HTMLDivElement | null>(null);
  const [starterUserId, setStarterUserId] = useState<number | undefined>(undefined);
  const [formData, setFormData] = useState<Record<string, unknown>>(() => defaultFormDataFromFields(formFields));
  const [formRenderKey, setFormRenderKey] = useState(0);
  const [jsonDraft, setJsonDraft] = useState('{}');
  const [result, setResult] = useState<WorkflowSimulationResult | null>(null);
  const [previousResult, setPreviousResult] = useState<WorkflowSimulationResult | null>(null);
  const [activeStep, setActiveStep] = useState(0);
  const [graphZoom, setGraphZoom] = useState(90);
  const [decisions, setDecisions] = useState<WorkflowSimulationDecision[]>([]);
  const [selectedApprovers, setSelectedApprovers] = useState<Record<string, number[]>>({});
  const [confirmRequirements, setConfirmRequirements] = useState(false);
  const [advanceMinutes, setAdvanceMinutes] = useState(60);
  const [initialTime, setInitialTime] = useState(() => Date.now());
  const [collaborationUsers, setCollaborationUsers] = useState<number[]>([]);
  const [taskFormPatch, setTaskFormPatch] = useState<Record<number, Record<string, unknown>>>({});
  const [simulationInput, setSimulationInput] = useState<Record<string, unknown> | null>(null);
  const [initialSelections, setInitialSelections] = useState<Record<string, number[]>>({});
  const [breakpoints, setBreakpoints] = useState<Set<string>>(new Set());
  const [selectedBranch, setSelectedBranch] = useState<SelectedSimulationBranch | null>(null);
  const [selectedCaseId, setSelectedCaseId] = useState<number | undefined>(undefined);
  const [saveCaseModalVisible, setSaveCaseModalVisible] = useState(false);
  const [caseName, setCaseName] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [debugMode, setDebugMode] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const simulationMutation = useWorkflowDesignerSimulation();
  const casesQuery = useWorkflowSimulationCases(definitionId, visible);
  const saveCaseMutation = useSaveWorkflowSimulationCase();
  const deleteCaseMutation = useDeleteWorkflowSimulationCase(definitionId);
  const savedCases = casesQuery.data ?? EMPTY_SIMULATION_CASES;
  const submitting = simulationMutation.isPending;
  const caseSaving = saveCaseMutation.isPending;

  useEffect(
    () => () => {
      if (replayTimer.current !== null) window.clearInterval(replayTimer.current);
    },
    [],
  );

  const userOptions = useMemo(
    () => users.map((user) => ({ value: user.id, label: `${user.nickname} (#${user.id})` })),
    [users],
  );
  const savedCaseOptions = useMemo(
    () => savedCases.map((item) => ({ value: item.id, label: `${item.name} · ${item.createdAt}` })),
    [savedCases],
  );
  const localHealthIssues = useMemo(() => buildLocalHealthIssues(flowData), [flowData]);
  const healthIssues = result?.healthIssues?.length ? result.healthIssues : localHealthIssues;
  const totalSteps = result?.timeline.length ?? 0;
  const currentStep = result && totalSteps > 0 ? Math.min(Math.max(activeStep, 1), totalSteps) : 0;
  const currentItem = currentStep > 0 ? result?.timeline[currentStep - 1] : null;
  const currentDecision = currentItem ? decisions.find((item) => item.nodeKey === currentItem.nodeKey) : undefined;
  const timelineStepByNodeKey = useMemo(() => {
    const map = new Map<string, number>();
    result?.timeline.forEach((item) => {
      if (!map.has(item.nodeKey)) map.set(item.nodeKey, item.step);
    });
    return map;
  }, [result]);
  useEffect(() => {
    if (!visible || !currentItem) return;
    const canvas = graphCanvasRef.current;
    if (!canvas) return;
    const target = canvas.querySelector<HTMLElement>(`[data-fd-node-key="${cssAttrValue(currentItem.nodeKey)}"]`);
    if (target) keepNodeVisibleInCanvas(canvas, target);
  }, [currentItem, currentStep, visible]);

  // 键盘快捷键（←/→ 上一步/下一步，空格 播放/暂停）由 WorkflowSimulationHotkeys 在
  // workflow-simulation 作用域内注册，输入态与按钮自身的空格 / 方向键由 ignoreInputs: 'auto' 保护

  const currentEdges = useMemo(() => {
    if (!result) return [];
    if (selectedBranch) {
      const selected = result.edgeResults.filter((edge) => edgeMatchesSelectedBranch(edge, selectedBranch));
      if (selected.length > 0) return selected;
      return result.edgeResults.filter((edge) => selectedBranch.branchNodeKeys.includes(edge.sourceKey ?? ''));
    }
    if (!currentItem) return [];
    const outgoing = result.edgeResults.filter((edge) => edge.sourceKey === currentItem.nodeKey);
    if (outgoing.length > 0) return outgoing;
    return result.edgeResults.filter((edge) => edge.targetKey === currentItem.nodeKey || edge.taken);
  }, [currentItem, result, selectedBranch]);
  const pathCompare = useMemo(() => {
    if (!previousResult || !result) return null;
    const before = uniquePath(previousResult);
    const after = uniquePath(result);
    const changedIndex = after.findIndex((key, index) => key !== before[index]);
    return {
      before: pathText(previousResult, flowData),
      after: pathText(result, flowData),
      added: after.filter((key) => !before.includes(key)).map((key) => nodeLabel(flowData, key)),
      removed: before.filter((key) => !after.includes(key)).map((key) => nodeLabel(flowData, key)),
      changedAt: changedIndex >= 0 ? changedIndex + 1 : null,
    };
  }, [flowData, previousResult, result]);

  const stopReplay = () => {
    if (replayTimer.current !== null) {
      window.clearInterval(replayTimer.current);
      replayTimer.current = null;
    }
    setIsPlaying(false);
  };

  const applyFormValues = (values: Record<string, unknown>) => {
    const normalized = initializeWorkflowFormValues(formFields, values);
    setFormData(normalized);
    setJsonDraft(JSON.stringify(normalized, null, 2));
    setFormRenderKey((key) => key + 1);
  };

  const effectiveFormData = async () => {
    if (formFields.length > 0 && formApi.current) {
      try {
        const values = (await formApi.current.validate()) as Record<string, unknown>;
        return computeWorkflowDerivedValues(formFields, values);
      } catch (err) {
        Toast.warning(pickValidationMessage(err));
        return null;
      }
    }
    const parsed = parseJsonRecord(jsonDraft);
    if (!parsed) {
      Toast.warning('表单数据必须是 JSON 对象');
      return null;
    }
    return computeWorkflowDerivedValues(formFields, parsed);
  };

  const runSimulation = async (
    overrideValues?: Record<string, unknown>,
    overrideDecisions?: WorkflowSimulationDecision[],
    toastText = '仿真已启动',
  ) => {
    const input = overrideValues ?? simulationInput ?? (await effectiveFormData());
    if (!input) return;
    const values = computeWorkflowDerivedValues(formFields, input);
    const nextDecisions = overrideDecisions ?? decisions;
    stopReplay();
    try {
      const nextResult = await simulationMutation.mutateAsync(
        workflowSimulationInput({
          definitionId: definitionId ?? undefined,
          flowData,
          formData: values,
          formFields,
          selectedInitiatorApprovers: simulationInput ? initialSelections : selectedApprovers,
          starterUserId,
          decisions: nextDecisions,
          options: {
            maxSteps: 160,
            autoApprove: false,
            seed: 1,
            now: initialTime,
          },
        }),
      );
      if (nextResult.runtime && nextResult.runtime.commandCount < nextDecisions.length) {
        Toast.warning(nextResult.warnings.at(-1) ?? '仿真操作未通过校验');
        return;
      }
      if (result) setPreviousResult(result);
      setResult(nextResult);
      setSimulationInput(values);
      if (!simulationInput) setInitialSelections(structuredClone(selectedApprovers));
      setFormData(values);
      setDecisions(nextDecisions);
      setActiveStep(nextResult.timeline.length);
      setSelectedBranch(null);
      setInspectorOpen(true);
      Toast.success(toastText);
    } catch {
      // request 层负责错误提示
    }
  };

  const resetResult = () => {
    stopReplay();
    setResult(null);
    setPreviousResult(null);
    setActiveStep(0);
    setJsonDraft('{}');
    setDecisions([]);
    setSimulationInput(null);
    setTaskFormPatch({});
    setBreakpoints(new Set());
    setSelectedBranch(null);
    setSelectedCaseId(undefined);
    applyFormValues(defaultFormDataFromFields(formFields));
    formApi.current?.reset();
  };

  const moveStep = (nextStep: number) => {
    stopReplay();
    if (!result || totalSteps === 0) {
      setActiveStep(0);
      return;
    }
    setActiveStep(Math.max(1, Math.min(totalSteps, nextStep)));
  };

  const jumpToNode = (node: FlowNode) => {
    const key = runtimeNodeKey(node);
    const step = timelineStepByNodeKey.get(key);
    setSelectedBranch(null);
    if (!result || !step) {
      Toast.info('该节点尚未出现在当前仿真路径中');
      return;
    }
    moveStep(step);
  };

  const toggleBreakpointForNode = (node: FlowNode) => {
    const key = runtimeNodeKey(node);
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        Toast.info('已取消节点断点');
      } else {
        next.add(key);
        Toast.success('已设置节点断点');
      }
      return next;
    });
  };

  const selectBranch = (branch: FlowBranch, branchNode: FlowNode) => {
    setSelectedBranch({
      id: branch.id,
      name: branch.name,
      branchNodeKeys: branchGatewayKeys(branchNode),
      branchNodeName: branchNode.name || '分支',
      childNodeKeys: branch.children ? flowDataEntryKeys(branch.children) : uniqueKeys(`join-${branchNode.id}`),
    });
  };

  const generateTestData = () => {
    const values =
      formFields.length > 0
        ? generateMockFormData(formFields, users)
        : { amount: 1200, reason: '测试申请', urgent: false };
    applyFormValues(values);
    Toast.success('已生成测试表单数据');
  };

  const upsertDecision = (action: WorkflowSimulationDecision['action']) => {
    if (!currentItem) return;
    const task = result?.runtime?.tasks.find((item) => item.id === currentItem.taskId);
    if (!task) {
      Toast.info('请在当前待办列表中选择可操作任务');
      return;
    }
    const reason =
      action === 'approve'
        ? '调试器手动通过'
        : action === 'reject'
          ? '调试器手动拒绝'
          : action === 'skip'
            ? '调试器手动跳过'
            : '调试器暂停等待';
    const next = [
      ...decisions,
      {
        nodeKey: task.nodeKey,
        executionPath: task.executionPath,
        taskId: task.id,
        assigneeId: task.assigneeId ?? undefined,
        action,
        reason,
        selectedNextApprovers: selectedApprovers,
        requirementsConfirmed: confirmRequirements,
      },
    ];
    setDecisions(next);
    void runSimulation(undefined, next, `已按「${reason.replace('调试器手动', '').replace('调试器', '')}」重放仿真`);
  };

  const clearCurrentDecision = () => {
    if (!currentItem) return;
    const next = decisions.slice(0, -1);
    setDecisions(next);
    void runSimulation(undefined, next, '已清除当前节点动作并重放');
  };

  const toggleBreakpoint = () => {
    if (!currentItem) return;
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(currentItem.nodeKey)) next.delete(currentItem.nodeKey);
      else next.add(currentItem.nodeKey);
      return next;
    });
  };

  const replay = () => {
    if (!result || totalSteps === 0) return;
    stopReplay();
    let nextStep = currentStep >= totalSteps ? 1 : currentStep;
    setActiveStep(nextStep);
    setIsPlaying(true);
    replayTimer.current = window.setInterval(() => {
      nextStep += 1;
      if (nextStep > totalSteps) {
        stopReplay();
        return;
      }
      setActiveStep(nextStep);
      const item = result.timeline[nextStep - 1];
      if (item && breakpoints.has(item.nodeKey)) stopReplay();
    }, 720);
  };

  const togglePlay = () => {
    if (isPlaying) stopReplay();
    else replay();
  };

  const runToBreakpoint = () => {
    if (!result || totalSteps === 0) return;
    const index = result.timeline.findIndex((item, i) => i + 1 > currentStep && breakpoints.has(item.nodeKey));
    moveStep(index >= 0 ? index + 1 : totalSteps);
  };

  const openSaveCase = async () => {
    if (!definitionId) {
      Toast.warning('请先保存流程后再保存用例');
      return;
    }
    const values = await effectiveFormData();
    if (!values) return;
    setCaseName(`仿真用例 ${savedCases.length + 1}`);
    setSaveCaseModalVisible(true);
  };

  const confirmSaveCase = async () => {
    if (!definitionId) return;
    const name = caseName.trim();
    if (!name) {
      Toast.warning('请输入用例名称');
      return;
    }
    const values = await effectiveFormData();
    if (!values) return;
    try {
      const saved = await saveCaseMutation.mutateAsync({
        body: {
          definitionId,
          name,
          starterUserId: starterUserId ?? null,
          formData: values,
          decisions,
          runtimeConfig: {
            now: initialTime,
            seed: 1,
            selectedInitiatorApprovers: simulationInput ? initialSelections : selectedApprovers,
          },
        },
      });
      Toast.success('仿真用例已保存');
      setSaveCaseModalVisible(false);
      setSelectedCaseId(saved.id);
    } catch {
      // request 层负责错误提示
    }
  };

  const loadCase = (caseId: string | number | unknown) => {
    const id = typeof caseId === 'number' ? caseId : undefined;
    setSelectedCaseId(id);
    if (!id) return;
    const item = savedCases.find((saved) => saved.id === id);
    if (!item) return;
    setStarterUserId(item.starterUserId ?? undefined);
    setSimulationInput(item.formData);
    setTaskFormPatch({});
    setDecisions(item.decisions);
    setInitialTime(item.runtimeConfig.now);
    setSelectedApprovers(item.runtimeConfig.selectedInitiatorApprovers);
    setInitialSelections(item.runtimeConfig.selectedInitiatorApprovers);
    applyFormValues(item.formData);
    setResult(null);
    setPreviousResult(null);
    setActiveStep(0);
    setSelectedBranch(null);
    Toast.success('已载入仿真用例');
  };

  const deleteCase = async () => {
    if (!selectedCaseId) return;
    try {
      await deleteCaseMutation.mutateAsync({ params: { id: selectedCaseId } });
      Toast.success('已删除用例');
      setSelectedCaseId(undefined);
    } catch {
      // request 层负责错误提示
    }
  };

  const simulationNodeRuntime = useMemo(() => {
    if (!result || currentStep <= 0) return undefined;
    const visibleTimeline = result.timeline
      .slice(0, currentStep)
      .filter((item) => !item.executionPath || item.executionPath === 'root');
    const current = visibleTimeline[visibleTimeline.length - 1];
    const byNode = new Map<string, WorkflowSimulationResult['timeline']>();
    for (const item of visibleTimeline) {
      const arr = byNode.get(item.nodeKey) ?? [];
      arr.push(item);
      byNode.set(item.nodeKey, arr);
    }
    const map = new Map<string, NodeRuntimeInfo>();
    byNode.forEach((items, nodeKey) => {
      const last = items[items.length - 1];
      const active = current?.nodeKey === nodeKey && last.step === current.step;
      let status: NodeRuntimeInfo['status'];
      if (active && !['rejected', 'waiting', 'blocked', 'skipped'].includes(last.status)) status = 'pending';
      else if (last.status === 'rejected') status = 'rejected';
      else if (last.status === 'waiting' || last.status === 'blocked') status = 'waiting';
      else if (last.status === 'skipped') status = 'skipped';
      else status = 'approved';
      const statusLabel =
        active && !['rejected', 'waiting', 'blocked', 'skipped'].includes(last.status)
          ? '当前步骤'
          : STATUS_META[last.status].label;
      const nodeReason = last.detail ?? last.reason ?? null;
      const nextNodeNames = last.nextNodeKeys?.map((key) => nodeLabel(flowData, key)).filter(Boolean) ?? [];
      const approvers = items
        .flatMap((item) => item.assignees ?? [])
        .map((user) => ({
          name: user.name,
          status,
          actionAt: null,
          comment: active ? (nodeReason ?? '当前仿真步骤') : nodeReason,
        }));
      map.set(nodeKey, {
        status,
        active,
        step: last.step,
        totalSteps,
        statusLabel,
        reason: last.reason ?? null,
        detail: last.detail ?? null,
        nextNodeNames,
        approvers:
          approvers.length > 0
            ? approvers
            : [
                {
                  name: active ? '当前步骤' : last.nodeName || '仿真经过',
                  status,
                  actionAt: null,
                  comment: nodeReason,
                },
              ],
      });
    });
    if (currentStep === totalSteps) {
      const pending = result.runtime?.tasks.filter((task) => task.executionPath === 'root') ?? [];
      for (const nodeKey of new Set(pending.map((task) => task.nodeKey))) {
        const tasks = pending.filter((task) => task.nodeKey === nodeKey);
        const previous = map.get(nodeKey);
        map.set(nodeKey, {
          ...previous,
          status: tasks.some((task) => task.status === 'pending') ? 'pending' : 'waiting',
          active: true,
          statusLabel: tasks.some((task) => task.status === 'pending') ? '待处理' : '等待中',
          approvers: tasks.map((task) => ({
            name: task.assigneeId
              ? (users.find((user) => user.id === task.assigneeId)?.nickname ?? '成员#' + task.assigneeId)
              : '系统任务',
            status: task.status === 'pending' ? 'pending' : 'waiting',
            actionAt: null,
            comment: task.waitReason,
          })),
        });
      }
    }
    return map;
  }, [currentStep, flowData, result, totalSteps, users]);

  const simulationDimmedBranchIds = useMemo(() => {
    if (!result || currentStep <= 0) return undefined;
    const visibleNodeKeys = new Set(result.timeline.slice(0, currentStep).map((item) => item.nodeKey));
    const skippedNodeKeys = new Set(
      Object.entries(result.nodeStates)
        .filter(([, state]) => state.status === 'skipped')
        .map(([key]) => key),
    );
    const dimmed = new Set<string>();
    const visit = (node: FlowNode | undefined) => {
      if (!node) return;
      node.branches?.forEach((branch) => {
        const first = branch.children;
        const branchStartKeys =
          node.branches
            ?.map((item) => (item.children ? (item.children.key ?? item.children.id) : null))
            .filter((key): key is string => !!key) ?? [];
        const hasReachedThisDecision = branchStartKeys.some((key) => visibleNodeKeys.has(key));
        if (first && hasReachedThisDecision && skippedNodeKeys.has(first.key ?? first.id)) dimmed.add(branch.id);
        visit(first);
      });
      visit(node.children);
    };
    visit(process.initiator);
    return dimmed;
  }, [currentStep, process, result]);

  const simulationInstanceStatus =
    result && currentStep >= totalSteps
      ? result.result === 'finished'
        ? 'approved'
        : result.result === 'rejected'
          ? 'rejected'
          : undefined
      : undefined;

  const resultMeta = result ? RESULT_META[result.result] : null;
  const canDecide =
    nodeTypeCanDecide(currentItem) && !!result?.runtime?.tasks.some((task) => task.id === currentItem?.taskId);
  const currentAssigneeText = currentItem?.assignees?.map((user) => user.name).join('、') || EMPTY_PLACEHOLDER;
  const currentNextText =
    currentItem?.nextNodeKeys?.map((key) => nodeLabel(flowData, key)).join('、') || EMPTY_PLACEHOLDER;
  const currentReasonText = currentItem ? (currentItem.detail ?? currentItem.reason ?? '') : '';
  // 摘要 chip 优先展示实际被走的边——多条出边时首条可能是未命中的默认边，误报「默认分支被采用」
  const primaryEdge = currentEdges.find((edge) => edge.taken) ?? currentEdges[0];
  const hasBranchNotice = !!selectedBranch || !!pathCompare || !!primaryEdge;

  const renderScrubber = () => {
    if (!result) return null;
    const single = totalSteps <= 1;
    const denom = Math.max(totalSteps - 1, 1);
    const fillPct = single ? (currentStep >= 1 ? 50 : 0) : ((currentStep - 1) / denom) * 100;
    return (
      <div className="fd-simulation-scrubber" role="group" aria-label="步骤时间轴">
        <div className="fd-simulation-scrubber__rail">
          <span
            className="fd-simulation-scrubber__fill"
            style={{ transform: `translateY(-50%) scaleX(${fillPct / 100})` }}
          />
          {result.timeline.map((item, index) => {
            const step = index + 1;
            const meta = STATUS_META[item.status];
            const isCurrent = step === currentStep;
            const visited = step <= currentStep;
            const leftPct = single ? 50 : (index / denom) * 100;
            return (
              <button
                key={`${item.nodeKey}-${step}`}
                type="button"
                className={`fd-simulation-scrubber__dot${isCurrent ? ' is-current' : ''}${visited ? ' is-visited' : ''}${breakpoints.has(item.nodeKey) ? ' is-breakpoint' : ''}`}
                style={{ left: `${leftPct}%`, '--dot-color': meta.color } as CSSProperties}
                onClick={() => moveStep(step)}
                aria-current={isCurrent ? 'step' : undefined}
                title={`第 ${step} 步 · ${item.nodeName} · ${meta.label}`}
              />
            );
          })}
        </div>
      </div>
    );
  };

  const renderTransport = () => {
    if (!result || totalSteps === 0) {
      return (
        <div className="fd-simulation-transport fd-simulation-transport--empty">
          <Typography.Text size="small" type="tertiary">
            启动后按当前待办逐人操作；延迟通过虚拟时间推进，外部调用仅提交模拟回调。时间线按钮用于查看执行记录。
          </Typography.Text>
        </div>
      );
    }
    return (
      <div className="fd-simulation-transport" aria-live="polite">
        <div className="fd-simulation-transport__zone fd-simulation-transport__zone--playback">
          <Tooltip content="上一步 (←)">
            <Button
              size="small"
              theme="borderless"
              icon={<ChevronLeft size={16} />}
              onClick={() => moveStep(currentStep - 1)}
              disabled={currentStep <= 1}
              aria-label="上一步"
            />
          </Tooltip>
          <Tooltip content={isPlaying ? '暂停自动播放 (空格)' : '自动播放，遇断点暂停 (空格)'}>
            <Button
              size="small"
              type="tertiary"
              theme="borderless"
              icon={isPlaying ? <Pause size={16} /> : <Play size={16} />}
              onClick={togglePlay}
              aria-label={isPlaying ? '暂停' : '自动播放'}
            />
          </Tooltip>
          <Tooltip content="下一步 (→)">
            <Button
              size="small"
              type="primary"
              icon={<ChevronRight size={16} />}
              onClick={() => moveStep(currentStep + 1)}
              disabled={currentStep >= totalSteps}
              aria-label="下一步"
            >
              下一步
            </Button>
          </Tooltip>
          <Tooltip content="快捷键：← 上一步 · → 下一步 · 空格 播放/暂停">
            <span className="fd-simulation-transport__hint">
              <Keyboard size={14} />
            </span>
          </Tooltip>
        </div>
        <div className="fd-simulation-transport__zone fd-simulation-transport__zone--progress">
          <div className="fd-simulation-transport__track">{renderScrubber()}</div>
          <div className="fd-simulation-transport__meta">
            <ListChecks size={14} />
            <Typography.Text strong>
              第 {currentStep} / {totalSteps} 步
            </Typography.Text>
            {resultMeta && (
              <Tag size="small" color={resultMeta.color}>
                {resultMeta.label}
              </Tag>
            )}
          </div>
        </div>
        <div className="fd-simulation-transport__zone fd-simulation-transport__zone--run">
          {debugMode && (
            <Tooltip content="运行到下一个断点">
              <Button
                size="small"
                type="tertiary"
                icon={<FastForward size={14} />}
                onClick={runToBreakpoint}
                disabled={breakpoints.size === 0}
              >
                运行到断点
              </Button>
            </Tooltip>
          )}
          <Button
            size="small"
            icon={<RotateCw size={14} />}
            loading={submitting}
            onClick={() => void runSimulation(undefined, undefined, '已重新运行仿真')}
          >
            重新运行
          </Button>
          <Button size="small" type="tertiary" theme="borderless" onClick={resetResult}>
            重置
          </Button>
        </div>
      </div>
    );
  };

  const renderInspector = () => {
    if (!result || !currentItem) return null;
    if (!inspectorOpen) {
      return (
        <button
          type="button"
          className="fd-simulation-inspector-tab"
          onClick={() => setInspectorOpen(true)}
          title="展开节点详情"
        >
          <ChevronLeft size={14} />
          <span>详情</span>
        </button>
      );
    }
    const meta = STATUS_META[currentItem.status];
    return (
      <aside className="fd-simulation-inspector" style={{ '--accent': meta.color } as CSSProperties}>
        <header className="fd-simulation-inspector__head">
          <div className="fd-simulation-inspector__head-main">
            <Tag size="small" className="fd-simulation-inspector__status">
              {meta.label}
            </Tag>
            <Typography.Text strong ellipsis={{ showTooltip: true }}>
              {currentItem.nodeName}
            </Typography.Text>
          </div>
          <Tooltip content="收起详情">
            <Button
              size="small"
              type="tertiary"
              theme="borderless"
              icon={<PanelRightClose size={15} />}
              onClick={() => setInspectorOpen(false)}
              aria-label="收起详情"
            />
          </Tooltip>
        </header>
        <div className="fd-simulation-inspector__step">
          第 {currentStep} / {totalSteps} 步
        </div>

        <div className="fd-simulation-inspector__grid">
          <span>处理人</span>
          <strong title={currentAssigneeText}>{currentAssigneeText}</strong>
          <span>下一步</span>
          <strong title={currentNextText}>{currentNextText}</strong>
          <span>原因</span>
          <strong title={currentReasonText}>{currentReasonText || EMPTY_PLACEHOLDER}</strong>
        </div>

        {hasBranchNotice && (
          <div className="fd-simulation-inspector__section">
            <div className="fd-simulation-inspector__section-title">
              <GitCompare size={13} /> 路径与分支
            </div>
            <div className="fd-simulation-inspector__path" title={pathText(result, flowData)}>
              {pathText(result, flowData)}
            </div>
            <div className="fd-simulation-inspector__chips">
              {selectedBranch && (
                <Tag color="blue" closable onClose={() => setSelectedBranch(null)}>
                  分支 · {selectedBranch.branchNodeName} / {selectedBranch.name}
                </Tag>
              )}
              {pathCompare?.changedAt ? <Tag color="orange">第 {pathCompare.changedAt} 步分叉</Tag> : null}
              {primaryEdge && (
                <Tag color={primaryEdge.taken ? 'green' : 'grey'}>
                  {primaryEdge.taken ? '命中' : '未命中'}：
                  {primaryEdge.reason ?? primaryEdge.conditionSummary ?? primaryEdge.label ?? '普通连线'}
                </Tag>
              )}
            </div>
          </div>
        )}

        {canDecide && (
          <div className="fd-simulation-inspector__section">
            <div className="fd-simulation-inspector__section-title">
              节点操作
              <Typography.Text size="small" type="tertiary">
                &nbsp;预设人工动作
              </Typography.Text>
            </div>
            <Space wrap spacing={6}>
              <Button
                size="small"
                type={currentDecision?.action === 'approve' ? 'primary' : 'tertiary'}
                icon={<CheckCircle2 size={13} />}
                onClick={() => upsertDecision('approve')}
              >
                通过
              </Button>
              <Button
                size="small"
                type={currentDecision?.action === 'reject' ? 'danger' : 'tertiary'}
                icon={<XCircle size={13} />}
                onClick={() => upsertDecision('reject')}
              >
                拒绝
              </Button>
              <Button
                size="small"
                type={currentDecision?.action === 'skip' ? 'primary' : 'tertiary'}
                icon={<CircleDashed size={13} />}
                onClick={() => upsertDecision('skip')}
              >
                跳过
              </Button>
              <Button
                size="small"
                type={currentDecision?.action === 'wait' ? 'primary' : 'tertiary'}
                icon={<Pause size={13} />}
                onClick={() => upsertDecision('wait')}
              >
                等待
              </Button>
              {currentDecision && (
                <Button size="small" theme="borderless" onClick={clearCurrentDecision}>
                  清除
                </Button>
              )}
            </Space>
          </div>
        )}

        {debugMode && (
          <div className="fd-simulation-inspector__section">
            <div className="fd-simulation-inspector__section-title">
              <Bug size={13} /> 调试
            </div>
            <Space wrap spacing={6}>
              <Button
                size="small"
                type={breakpoints.has(currentItem.nodeKey) ? 'primary' : 'tertiary'}
                icon={<Bookmark size={13} />}
                onClick={toggleBreakpoint}
              >
                {breakpoints.has(currentItem.nodeKey) ? '取消断点' : '设为断点'}
              </Button>
            </Space>
          </div>
        )}
      </aside>
    );
  };

  return (
    <HotkeysProvider scope="workflow-simulation" enabled={visible}>
      <WorkflowSimulationHotkeys
        enabled={!!result && totalSteps > 0}
        onPrev={() => moveStep(currentStep - 1)}
        onNext={() => moveStep(currentStep + 1)}
        onTogglePlay={togglePlay}
      />
      <>
        <AppSideSheet
          title="流程仿真"
          visible={visible}
          placement="right"
          width="96vw"
          onCancel={onClose}
          className="fd-simulation-drawer"
          allowHotkeyScopes={SIMULATION_HOTKEY_SCOPES}
        >
          <div className="fd-simulation-drawer__body">
            <aside className="fd-simulation-panel">
              <section className="fd-simulation-section fd-simulation-section--input">
                <div className="fd-simulation-section__title fd-simulation-section__title--stack">
                  <span>仿真输入</span>
                  <Space spacing={4} wrap>
                    <Button size="small" type="tertiary" icon={<Wand2 size={13} />} onClick={generateTestData}>
                      生成测试数据
                    </Button>
                    <Tooltip
                      content={definitionId ? '' : '请先保存流程后再保存用例'}
                      trigger={definitionId ? 'custom' : 'hover'}
                    >
                      <Button
                        size="small"
                        type="tertiary"
                        icon={<Save size={13} />}
                        disabled={!definitionId}
                        onClick={() => void openSaveCase()}
                      >
                        保存用例
                      </Button>
                    </Tooltip>
                  </Space>
                </div>
                <Select
                  style={{ width: '100%', marginBottom: 10 }}
                  placeholder="默认使用当前登录用户发起"
                  showClear
                  filter
                  optionList={userOptions}
                  value={starterUserId}
                  onChange={(v) => setStarterUserId(typeof v === 'number' ? v : undefined)}
                />
                <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
                  <Select
                    style={{ flex: 1 }}
                    placeholder={definitionId ? '载入已保存的仿真用例' : '保存流程后可载入用例'}
                    showClear
                    filter
                    disabled={!definitionId}
                    optionList={savedCaseOptions}
                    value={selectedCaseId}
                    onChange={loadCase}
                  />
                  {selectedCaseId != null && (
                    <Tooltip content="删除该用例">
                      <Button
                        size="small"
                        type="danger"
                        theme="borderless"
                        icon={<Trash2 size={14} />}
                        onClick={() => void deleteCase()}
                      />
                    </Tooltip>
                  )}
                </div>
                {formFields.length > 0 ? (
                  <div className="fd-simulation-form-box">
                    <WorkflowFormRenderer
                      key={formRenderKey}
                      fields={formFields}
                      readOnly={!!result && result.result !== 'returned'}
                      initValues={formData}
                      getFormApi={(api) => {
                        formApi.current = api;
                      }}
                      onValueChange={setFormData}
                      settings={formSettings}
                    />
                  </div>
                ) : (
                  <JsonEditor value={jsonDraft} onChange={setJsonDraft} height={200} aria-label="仿真表单数据 JSON" />
                )}
                {!result && (
                  <Button
                    block
                    type="primary"
                    size="large"
                    icon={<Play size={15} />}
                    loading={submitting}
                    onClick={() => void runSimulation()}
                    className="fd-simulation-run-cta"
                  >
                    启动仿真
                  </Button>
                )}
                {flowData.nodes
                  .filter((node) => ['initiatorSelect', 'initiatorSelectScope'].includes(node.data.assigneeType ?? ''))
                  .map((node) => (
                    <div key={node.data.key} style={{ marginTop: 12 }}>
                      <Typography.Text strong>{node.data.label} · 发起自选审批人</Typography.Text>
                      <Select
                        multiple
                        filter
                        style={{ width: '100%' }}
                        optionList={userOptions}
                        value={selectedApprovers[node.data.key] ?? []}
                        onChange={(value) =>
                          setSelectedApprovers((previous) => ({ ...previous, [node.data.key]: value as number[] }))
                        }
                      />
                    </div>
                  ))}
                {result?.runtime && (
                  <section style={{ marginTop: 16 }}>
                    <Typography.Title heading={6}>当前待办</Typography.Title>
                    {result.runtime.tasks.map((task) => (
                      <div
                        key={task.id}
                        style={{ padding: '12px 0', borderBottom: '1px solid var(--semi-color-border)' }}
                      >
                        <Typography.Text strong>{task.nodeName}</Typography.Text>
                        <Typography.Paragraph type="tertiary" size="small" style={{ marginBottom: 8 }}>
                          {task.executionPath === 'root' ? '主流程' : task.executionPath} ·{' '}
                          {task.assigneeId
                            ? (users.find((user) => user.id === task.assigneeId)?.nickname ?? '成员#' + task.assigneeId)
                            : '系统任务'}{' '}
                          · {task.waitReason ?? '待处理'}
                        </Typography.Paragraph>
                        {task.selectableNext.map((next) => (
                          <Select
                            key={next.nodeKey}
                            multiple
                            filter
                            style={{ width: '100%', marginBottom: 8 }}
                            placeholder={next.label + '：选择下一审批人'}
                            optionList={next.users.map((user) => ({ value: user.id, label: user.name }))}
                            value={selectedApprovers[next.nodeKey] ?? []}
                            onChange={(value) =>
                              setSelectedApprovers((previous) => ({ ...previous, [next.nodeKey]: value as number[] }))
                            }
                          />
                        ))}
                        {task.requirements.length > 0 && (
                          <Typography.Paragraph type="warning" size="small">
                            需模拟满足：{task.requirements.join('、')}
                          </Typography.Paragraph>
                        )}
                        {task.editableFields.length > 0 && (
                          <WorkflowFormRenderer
                            key={task.id}
                            fields={task.editableFields}
                            initValues={task.formData}
                            onValueChange={(values) =>
                              setTaskFormPatch((previous) => ({ ...previous, [task.id]: values }))
                            }
                            readOnlyAsText
                            settings={formSettings}
                          />
                        )}
                        <Space spacing={8}>
                          <Button
                            size="small"
                            type="primary"
                            disabled={
                              !task.actions.includes('approve') ||
                              ['sequence', 'subprocess', 'delay', 'beforeSign', 'afterSign'].includes(
                                task.waitReason ?? '',
                              )
                            }
                            loading={submitting}
                            onClick={() =>
                              void runSimulation(
                                undefined,
                                [
                                  ...decisions,
                                  {
                                    nodeKey: task.nodeKey,
                                    taskId: task.id,
                                    executionPath: task.executionPath,
                                    action: 'approve',
                                    selectedNextApprovers: selectedApprovers,
                                    requirementsConfirmed: confirmRequirements,
                                    formPatch: taskFormPatch[task.id],
                                  },
                                ],
                                '仿真任务已处理',
                              )
                            }
                          >
                            {task.waitReason === 'external' || task.waitReason === 'trigger' ? '模拟成功回调' : '通过'}
                          </Button>
                          <Button
                            size="small"
                            type="danger"
                            disabled={
                              !task.actions.includes('reject') ||
                              ['sequence', 'subprocess', 'delay', 'beforeSign', 'afterSign'].includes(
                                task.waitReason ?? '',
                              )
                            }
                            loading={submitting}
                            onClick={() =>
                              void runSimulation(
                                undefined,
                                [
                                  ...decisions,
                                  {
                                    nodeKey: task.nodeKey,
                                    taskId: task.id,
                                    executionPath: task.executionPath,
                                    action: 'reject',
                                    requirementsConfirmed: confirmRequirements,
                                  },
                                ],
                                '已模拟拒绝',
                              )
                            }
                          >
                            拒绝
                          </Button>
                          {['external', 'trigger'].includes(task.waitReason ?? '') && (
                            <Button
                              size="small"
                              type="warning"
                              loading={submitting}
                              onClick={() =>
                                void runSimulation(
                                  undefined,
                                  [
                                    ...decisions,
                                    {
                                      nodeKey: task.nodeKey,
                                      taskId: task.id,
                                      executionPath: task.executionPath,
                                      action: 'approve',
                                      outcome: 'failed',
                                    },
                                  ],
                                  '已模拟执行失败',
                                )
                              }
                            >
                              模拟失败
                            </Button>
                          )}
                        </Space>
                        {task.actions.some((action) => ['transfer', 'delegate', 'addSign'].includes(action)) && (
                          <Select
                            multiple
                            filter
                            style={{ width: '100%', marginTop: 8 }}
                            placeholder="选择协作成员"
                            optionList={userOptions}
                            value={collaborationUsers}
                            onChange={(value) => setCollaborationUsers(value as number[])}
                          />
                        )}
                        <Space wrap spacing={6} style={{ marginTop: 8 }}>
                          {(['transfer', 'delegate'] as const)
                            .filter((action) => task.actions.includes(action))
                            .map((action) => (
                              <Button
                                key={action}
                                size="small"
                                loading={submitting}
                                disabled={task.status !== 'pending' || collaborationUsers.length !== 1}
                                onClick={() =>
                                  void runSimulation(
                                    undefined,
                                    [
                                      ...decisions,
                                      {
                                        nodeKey: task.nodeKey,
                                        taskId: task.id,
                                        executionPath: task.executionPath,
                                        action,
                                        targetUserIds: collaborationUsers,
                                      },
                                    ],
                                    action === 'transfer' ? '已模拟转办' : '已模拟委派',
                                  )
                                }
                              >
                                {action === 'transfer' ? '转办' : '委派'}
                              </Button>
                            ))}
                          {task.actions.includes('addSign') &&
                            (['before', 'after', 'parallel'] as const).map((position) => (
                              <Button
                                key={position}
                                size="small"
                                loading={submitting}
                                disabled={
                                  task.status !== 'pending' || !collaborationUsers.length || task.groupId != null
                                }
                                onClick={() =>
                                  void runSimulation(
                                    undefined,
                                    [
                                      ...decisions,
                                      {
                                        nodeKey: task.nodeKey,
                                        taskId: task.id,
                                        executionPath: task.executionPath,
                                        action: 'addSign',
                                        targetUserIds: collaborationUsers,
                                        position,
                                      },
                                    ],
                                    '已模拟加签',
                                  )
                                }
                              >
                                {position === 'before' ? '前加签' : position === 'after' ? '后加签' : '并行加签'}
                              </Button>
                            ))}
                          {task.actions.includes('reduceSign') && task.groupId != null && task.slotId != null && (
                            <Button
                              size="small"
                              loading={submitting}
                              onClick={() =>
                                void runSimulation(
                                  undefined,
                                  [
                                    ...decisions,
                                    {
                                      nodeKey: task.nodeKey,
                                      taskId: task.id,
                                      executionPath: task.executionPath,
                                      action: 'reduceSign',
                                      groupId: task.groupId!,
                                      targetSlotIds: [task.slotId!],
                                    },
                                  ],
                                  '已模拟减签',
                                )
                              }
                            >
                              取消此加签
                            </Button>
                          )}
                        </Space>
                      </div>
                    ))}
                    <Checkbox
                      checked={confirmRequirements}
                      onChange={(event) => setConfirmRequirements(!!event.target.checked)}
                      style={{ marginTop: 12 }}
                    >
                      模拟已满足意见、签名和附件要求
                    </Checkbox>
                    <Space style={{ marginTop: 12 }}>
                      <InputNumber
                        min={0}
                        max={525600}
                        value={advanceMinutes}
                        onChange={(value) => setAdvanceMinutes(Number(value) || 0)}
                        style={{ width: 110 }}
                        suffix="分钟"
                      />
                      <Button
                        size="small"
                        loading={submitting}
                        onClick={() =>
                          void runSimulation(
                            undefined,
                            [...decisions, { nodeKey: 'clock', action: 'advanceTime', minutes: advanceMinutes }],
                            '虚拟时间已推进',
                          )
                        }
                      >
                        推进时间
                      </Button>
                    </Space>
                    {result.result === 'returned' && (
                      <Button
                        block
                        style={{ marginTop: 12 }}
                        loading={submitting}
                        onClick={() =>
                          void runSimulation(
                            undefined,
                            [...decisions, { nodeKey: 'start', action: 'resubmit', formPatch: formData }],
                            '已重新提交',
                          )
                        }
                      >
                        修改表单后重新提交
                      </Button>
                    )}
                  </section>
                )}
              </section>

              <section className="fd-simulation-section fd-simulation-section--health">
                <div className="fd-simulation-section__title">
                  <span>
                    <Bug size={14} /> 体检
                  </span>
                  <Tag
                    color={
                      healthIssues.some((item) => item.level === 'error')
                        ? 'red'
                        : healthIssues.length
                          ? 'orange'
                          : 'green'
                    }
                  >
                    {healthIssues.length ? `${healthIssues.length} 项` : '通过'}
                  </Tag>
                </div>
                {healthIssues.length > 0 ? (
                  <div className="fd-simulation-health-list">
                    {healthIssues.slice(0, 5).map((item, index) => {
                      const meta = HEALTH_META[item.level];
                      return (
                        <div
                          className="fd-simulation-health-item"
                          key={`${item.scope}-${item.nodeKey ?? item.edgeId ?? index}`}
                        >
                          <Tag size="small" color={meta.color}>
                            {meta.label}
                          </Tag>
                          <div>
                            <Typography.Text size="small">{item.message}</Typography.Text>
                            {item.suggestion && (
                              <Typography.Text size="small" type="tertiary">
                                {item.suggestion}
                              </Typography.Text>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <Typography.Text size="small" type="tertiary">
                    流程结构未发现阻塞级问题。
                  </Typography.Text>
                )}
              </section>

              {result && (
                <section className="fd-simulation-section">
                  <div className="fd-simulation-section__title">
                    <span>
                      <Clock size={14} /> 预估耗时
                    </span>
                    <Tag color="blue">{formatSimDuration(result.estimatedDurationMinutes)}</Tag>
                  </div>
                  {result.blockingPoints.length > 0 ? (
                    <div className="fd-simulation-health-list">
                      {result.blockingPoints.slice(0, 6).map((bp, index) => {
                        const meta = BLOCK_META[bp.kind];
                        return (
                          <div className="fd-simulation-health-item" key={`${bp.nodeKey}-${index}`}>
                            <Tag size="small" color={meta.color}>
                              {meta.label}
                            </Tag>
                            <div>
                              <Typography.Text size="small">
                                {bp.nodeName}
                                {bp.estimatedMinutes > 0 ? ` · 约 ${formatSimDuration(bp.estimatedMinutes)}` : ''}
                              </Typography.Text>
                              <Typography.Text size="small" type="tertiary">
                                {bp.reason}
                              </Typography.Text>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <Typography.Text size="small" type="tertiary">
                      路径上无明显阻塞点。
                    </Typography.Text>
                  )}
                </section>
              )}
            </aside>

            <section className="fd-simulation-graph">
              <div className="fd-simulation-graph__toolbar">
                <div className="fd-simulation-graph__title">
                  <Typography.Text strong>流程图仿真</Typography.Text>
                  {!result && (
                    <Typography.Text type="tertiary" size="small">
                      启动后在这里逐步呈现节点状态
                    </Typography.Text>
                  )}
                </div>
                <div className="fd-simulation-graph__tools">
                  <Tooltip content="开启后显示断点等高级调试功能">
                    <label className="fd-simulation-debug-toggle">
                      <SlidersHorizontal size={13} />
                      <span>调试模式</span>
                      <Switch size="small" checked={debugMode} onChange={setDebugMode} />
                    </label>
                  </Tooltip>
                  <div className="fd-toolbar__zoom">
                    <Button
                      icon={<Minus size={14} />}
                      type="tertiary"
                      theme="borderless"
                      size="small"
                      onClick={() => setGraphZoom((z) => Math.max(z - 10, 50))}
                    />
                    <span>{graphZoom}%</span>
                    <Button
                      icon={<Plus size={14} />}
                      type="tertiary"
                      theme="borderless"
                      size="small"
                      onClick={() => setGraphZoom((z) => Math.min(z + 10, 160))}
                    />
                    <Button
                      icon={<RotateCcw size={12} />}
                      type="tertiary"
                      theme="borderless"
                      size="small"
                      onClick={() => setGraphZoom(90)}
                    />
                  </div>
                </div>
              </div>
              <div className="fd-simulation-graph__status">
                {result?.warnings.length ? (
                  <Banner type={result.valid ? 'warning' : 'danger'} description={result.warnings.join('；')} />
                ) : null}
                {renderTransport()}
              </div>
              <div className="fd-simulation-graph__viewport">
                <div className="fd-simulation-graph__stage">
                  <div className="fd-simulation-graph__canvas" ref={graphCanvasRef}>
                    <div style={{ transform: `scale(${graphZoom / 100})`, transformOrigin: 'top center' }}>
                      <FlowRenderer
                        process={process}
                        readOnly
                        formFields={formFields}
                        nodeRuntime={simulationNodeRuntime}
                        dimmedBranchIds={simulationDimmedBranchIds}
                        instanceStatus={simulationInstanceStatus}
                        onSimulationNodeClick={jumpToNode}
                        onSimulationNodeContextMenu={debugMode ? toggleBreakpointForNode : undefined}
                        onSimulationBranchClick={selectBranch}
                        selectedSimulationBranchId={selectedBranch?.id}
                        simulationBreakpoints={breakpoints}
                        simulationDebug={debugMode}
                      />
                    </div>
                  </div>
                  {result && (
                    <div className="fd-simulation-legend" aria-hidden="true">
                      {SIMULATION_LEGEND.map((legend) => (
                        <span className="fd-simulation-legend__item" key={legend.label}>
                          <i style={{ background: legend.color }} />
                          {legend.label}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                {renderInspector()}
              </div>
            </section>
          </div>
        </AppSideSheet>

        <AppModal
          title="保存仿真用例"
          visible={saveCaseModalVisible}
          onCancel={() => setSaveCaseModalVisible(false)}
          onOk={() => void confirmSaveCase()}
          confirmLoading={caseSaving}
          okText="保存"
          closeOnEsc
          width={420}
        >
          <Typography.Text size="small" type="tertiary" style={{ display: 'block', marginBottom: 8 }}>
            将当前测试发起人、表单数据与决策序列保存为用例，归档到该流程下，团队共享；同名将覆盖。
          </Typography.Text>
          <Input
            value={caseName}
            onChange={setCaseName}
            maxLength={64}
            showClear
            placeholder="请输入用例名称"
            onEnterPress={() => void confirmSaveCase()}
          />
        </AppModal>
      </>
    </HotkeysProvider>
  );
}
