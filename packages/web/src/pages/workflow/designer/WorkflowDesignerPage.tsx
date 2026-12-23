import { JsonEditor } from '@/components/JsonEditor';
import {
  flattenWorkflowValueFields,
  getWorkflowNumberingFields,
  projectWorkflowGraph,
  workflowFlowDataSchema,
} from '@zenith/shared/workflow';
import WorkflowGraphView from '@/components/workflow/WorkflowGraphView';
/**
 * 工作流设计器页面 — 钉钉/飞书风格垂直流程设计器
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HotkeysProvider, useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys';
import { useNavigate } from '@tanstack/react-router';
import { toHistoryState } from '@/lib/router-core';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';
import { usePageLocation, usePageParams } from '@/lib/page-route-context';
import { Button, Divider, Modal, RadioGroup, Radio, Steps, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import {
  ArrowLeft,
  Download,
  Eye,
  History,
  Minus,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Send,
  Stethoscope,
  Undo2,
  Upload,
} from 'lucide-react';
import type {
  WorkflowDefinition,
  WorkflowDefinitionSnapshot,
  WorkflowFlowData,
  WorkflowFormSchema,
  WorkflowFormType,
  WorkflowCustomFormConfig,
} from '@zenith/shared/workflow';
import {
  WORKFLOW_FORM_TYPES,
  WORKFLOW_FORM_TYPE_LABELS,
  generateWorkflowPrintContent,
  resolveApproverDedupMode,
  resolveWorkflowPrintFields,
  workflowPrintPageConfig,
} from '@zenith/shared/workflow';
import { useSaveReportPrintTemplate } from '@/hooks/queries/report-print';
import { downloadBlob } from '@/utils/download';
import { hasBusinessFormComponent } from '@/utils/business-form-registry';

import WorkflowVersionsSheet from '../components/WorkflowVersionsSheet';

import type { FlowNode, FlowBranch, FlowNodeType, FlowProcess, BranchNodeType, ConditionGroup } from './types';
import { flattenAllFields } from './form-tree';
import {
  createDefaultProcess,
  createNode,
  createBranch,
  insertNodeAfter,
  insertNodeInBranch,
  removeNode,
  updateNode,
  updateBranch,
  addBranch as addBranchToProcess,
  removeBranch as removeBranchFromProcess,
  moveBranch as moveBranchInProcess,
  resetRouteCaseValues,
  validateRouteBranches,
  validateConditionBranches,
  validateBranchChildren,
  collectUnconfiguredAssigneeNodes,
  treeToFlat,
  deepClone,
  collectAllNodes,
  findAncestorApproverNodes,
  findFlowNode,
  duplicateNode,
} from './utils';
import { useHistoryState } from './hooks/useHistoryState';
import FlowRenderer from './components/FlowRenderer';
import NodeConfigDrawer from './components/NodeConfigDrawer';
import ConditionEditor from './components/ConditionEditor';
import RouteBranchEditor, { type RouteBranchEditorUpdates } from './components/RouteBranchEditor';
import FormSelectorPanel from './components/FormSelectorPanel';
import CustomFormConfigPanel, { validateCustomFormVariables } from './components/CustomFormConfigPanel';
import FormPreview from './components/FormPreview';
import WorkflowFormRenderer from './components/WorkflowFormRenderer';
import BasicInfoPanel from './components/BasicInfoPanel';
import AdvancedSettingsPanel from './components/AdvancedSettingsPanel';
import WorkflowSimulationDrawer from './components/WorkflowSimulationDrawer';
import WorkflowHealthCheckDrawer from './components/WorkflowHealthCheckDrawer';
import { useFlowHealth } from './hooks/useFlowHealth';
import type { AdvancedSettingsData } from './components/AdvancedSettingsPanel';
import { DEFAULT_ADVANCED_SETTINGS } from './components/advanced-settings';
import { useAllUsers } from '@/hooks/queries/users';
import { useAllRoles } from '@/hooks/queries/roles';
import { useFlatDepartments } from '@/hooks/queries/departments';
import { usePublishedWorkflowDefinitions, useWorkflowDefinitionDetail } from '@/hooks/queries/workflow-definitions';
import { confirmDanger } from '@/utils/confirm';
import { useTabMeta } from '@/hooks/useTabMeta';
import {
  usePublishWorkflowDesignerDefinition,
  useSaveWorkflowDesignerDefinition,
  useWorkflowDesignerHealthCheck,
  useWorkflowDesignerPositionOptions,
  useWorkflowDesignerUserGroupOptions,
  workflowHealthCheckInput,
} from '@/hooks/queries/workflow-designer';
import './styles/flow-designer.css';

// ─── 选项数据类型 ─────────────────────────────────────────────────────

interface UserOption {
  id: number;
  nickname: string;
}
interface RoleOption {
  id: number;
  name: string;
}
interface DepartmentOption {
  id: number;
  name: string;
  parentId: number | null;
}

// ─── 主组件 ───────────────────────────────────────────────────────────

interface WorkflowDesignerPageProps {
  /** 只读模式：禁用全部编辑（用于在其他页面以只读方式查看流程定义） */
  readOnly?: boolean;
  /** 嵌入模式：隐藏返回按钮等整页专属操作（用于嵌入 SideSheet/Modal） */
  embedded?: boolean;
  /** 预置定义数据：提供时不再按路由 id 拉取，而是用此数据初始化（如实例发起时的流程定义快照） */
  presetDefinition?: WorkflowDefinition | WorkflowDefinitionSnapshot | null;
  /** 节点配置抽屉层级；嵌入到其它 SideSheet 内时需高于外层，避免被遮挡 */
  drawerZIndex?: number;
}

/** 工作流设计器撤销 / 重做快捷键（仅流程设计步骤与可编辑态生效） */
function WorkflowDesignerUndoRedoHotkeys({
  enabled,
  undo,
  redo,
}: Readonly<{ enabled: boolean; undo: () => void; redo: () => void }>) {
  const appHotkeys = useAppHotkeys();
  useHotkey(appHotkeys['workflowDesigner.undo'], undo, { enabled, ignoreInputs: true });
  useHotkey(appHotkeys['workflowDesigner.redo'], redo, { enabled, ignoreInputs: true });
  return null;
}

const workflowDesignerSearch = { categoryId: optionalNumberField({ integer: true, positive: true }) };

export default function WorkflowDesignerPage({
  readOnly = false,
  embedded = false,
  presetDefinition = null,
  drawerZIndex,
}: Readonly<WorkflowDesignerPageProps> = {}) {
  const { id } = usePageParams<{ id: string }>();
  const navigate = useNavigate();
  const location = usePageLocation();
  const isNew = !presetDefinition && id === 'new';

  const [definition, setDefinition] = useState<WorkflowDefinition | null>(null);
  const designPolicy = definition?.designPolicy;
  // designPolicy 存在即表示业务托管流程图；lockedSettings 只控制更多设置中的锁定项。
  const flowReadOnly = readOnly || designPolicy !== undefined;
  const [graphOnly, setGraphOnly] = useState<WorkflowFlowData | null>(null);
  const [graphJson, setGraphJson] = useState('');
  const [graphReason, setGraphReason] = useState('');
  const [process, setProcess, history] = useHistoryState<FlowProcess>(createDefaultProcess());

  // 节点编辑抽屉
  const [editingNode, setEditingNode] = useState<FlowNode | null>(null);
  const [drawerVisible, setDrawerVisible] = useState(false);

  // 分支条件编辑
  const [editingBranch, setEditingBranch] = useState<FlowBranch | null>(null);
  const [editingBranchParent, setEditingBranchParent] = useState<FlowNode | null>(null);
  const [conditionEditorVisible, setConditionEditorVisible] = useState(false);
  const [routeEditorVisible, setRouteEditorVisible] = useState(false);

  const [zoom, setZoom] = useState(100);

  // 步骤导航：① 基础信息 → ② 表单设计 → ③ 流程设计 → ④ 更多设置
  // 新建首存会 navigate 到 /designer/:id 触发 remount（KeepAlive 按 pathname 分 key），
  // 通过 location.state.step 恢复保存前所在步骤，避免用户被踢回第 1 步
  const restoredStep = (() => {
    const s = (location.state as { step?: number } | null)?.step;
    return s === 2 || s === 3 || s === 4 ? s : 1;
  })();
  const [currentStep, setCurrentStep] = useState<1 | 2 | 3 | 4>(restoredStep);

  // 表单字段（由所选表单派生，供下游节点配置/条件/权限使用）
  const [{ fields: localFormFields, settings: localFormSettings }, setLocalFormSchema] = useState<WorkflowFormSchema>({
    fields: [],
  });
  // 绑定的表单库表单 id / 名称（名称用于步骤状态与发布摘要展示）
  const [formId, setFormId] = useState<number | null>(null);
  const [formName, setFormName] = useState<string | null>(null);
  // 表单类型：designer=表单库，custom=自定义业务页面
  const [formType, setFormType] = useState<WorkflowFormType>('designer');
  // 自定义业务表单配置
  const [customForm, setCustomForm] = useState<WorkflowCustomFormConfig | null>(null);

  // 预览
  const [previewVisible, setPreviewVisible] = useState(false);

  const [simulationVisible, setSimulationVisible] = useState(false);
  // 发布前体检
  const [healthVisible, setHealthVisible] = useState(false);
  // 历史版本
  const [historyModalVisible, setHistoryModalVisible] = useState(false);

  const [advancedSettings, setAdvancedSettings] = useState<AdvancedSettingsData>(DEFAULT_ADVANCED_SETTINGS);
  const loadGraph = (fd: WorkflowFlowData | null | undefined) => {
    if (!fd) {
      setGraphOnly(null);
      history.reset(createDefaultProcess());
      return;
    }
    const projection = projectWorkflowGraph(fd);
    if (projection.kind === 'tree') {
      setGraphOnly(null);
      history.reset(projection.process);
    } else {
      setGraphOnly(fd);
      setGraphJson(JSON.stringify(fd, null, 2));
      setGraphReason(projection.reason);
    }
  };

  // 审批单打印模板（流程定义列，与 flowData.settings 分离）
  const [printTemplateId, setPrintTemplateId] = useState<number | null>(null);
  const createPrintTemplateMutation = useSaveReportPrintTemplate();

  // 基础信息（内联编辑）
  const [metaName, setMetaName] = useState('');
  useTabMeta({
    title: embedded ? undefined : `设计：${metaName.trim() || definition?.name || (isNew ? '新建流程' : '流程')}`,
  });
  const [metaDesc, setMetaDesc] = useState('');
  const [metaInitiatorScopeType, setMetaInitiatorScopeType] = useState<'all' | 'users' | 'departments' | 'roles'>(
    'all',
  );
  const [metaInitiatorScopeIds, setMetaInitiatorScopeIds] = useState<number[]>([]);
  const pageSearch = usePageSearch(workflowDesignerSearch);
  const initialCategoryId = pageSearch.values.categoryId ?? null;
  const [metaCategoryId, setMetaCategoryId] = useState<number | null>(initialCategoryId);
  const definitionId = id && id !== 'new' ? Number(id) : null;
  const definitionQuery = useWorkflowDefinitionDetail(definitionId, !presetDefinition && !isNew);

  // Lookup 数据按「消费方何时就绪」加载，而非按抽屉开合：
  // - 步骤 ①「基础信息」仅在发起范围不是「全体人员」时才渲染人员/部门/角色选择器
  // - 节点配置抽屉、条件/路由编辑器、仿真抽屉都只能从步骤 ③ 画布进入，
  //   因此在进入画布时就预热，避免首次打开抽屉时下拉列表空白闪烁
  const inFlowDesign = currentStep === 3;
  const needScopePickers = currentStep === 1 && metaInitiatorScopeType !== 'all';

  const allUsersQuery = useAllUsers({ enabled: inFlowDesign || needScopePickers });
  const allRolesQuery = useAllRoles({ enabled: inFlowDesign || needScopePickers });
  const flatDepartmentsQuery = useFlatDepartments({ enabled: inFlowDesign || needScopePickers });
  const userGroupsQuery = useWorkflowDesignerUserGroupOptions({ enabled: inFlowDesign });
  const positionsQuery = useWorkflowDesignerPositionOptions({ enabled: inFlowDesign });
  const publishedDefinitionsQuery = usePublishedWorkflowDefinitions({ enabled: inFlowDesign });
  const saveMutation = useSaveWorkflowDesignerDefinition();
  const publishMutation = usePublishWorkflowDesignerDefinition();
  // 发布 gate 的体检失败由本页自行提示（阻断弹窗），走静默请求
  const healthCheckMutation = useWorkflowDesignerHealthCheck({ silent: true });
  const users = (allUsersQuery.data ?? []) as UserOption[];
  const roles = (allRolesQuery.data ?? []) as RoleOption[];
  const departments = useMemo<DepartmentOption[]>(
    () => (flatDepartmentsQuery.data ?? []).map((d) => ({ id: d.id, name: d.name, parentId: d.parentId ?? null })),
    [flatDepartmentsQuery.data],
  );
  const userGroups = userGroupsQuery.data ?? [];
  const positions = positionsQuery.data ?? [];
  const subProcessOptions = useMemo(
    () =>
      (publishedDefinitionsQuery.data ?? [])
        .filter((d) => d.id !== definitionId)
        .map((d) => ({
          value: d.id,
          label: d.name,
          fields: Array.isArray(d.formFields)
            ? (d.formFields as Array<{ key?: string; label?: string; type?: string }>)
                .filter((f) => f && typeof f.key === 'string' && f.key)
                .map((f) => ({ key: f.key as string, label: f.label ?? (f.key as string), type: f.type }))
            : [],
        })),
    [definitionId, publishedDefinitionsQuery.data],
  );

  const availableFormFields = useMemo(
    () => getWorkflowNumberingFields(formType, localFormFields, customForm),
    [formType, customForm, localFormFields],
  );
  const formFields = useMemo(
    () => flattenWorkflowValueFields(availableFormFields).filter((field) => field.key),
    [availableFormFields],
  );
  // 权限作用于完整字段树；业务引用只读取顶层值，不能将明细列作为独立字段。
  const permissionFields = useMemo(
    () => flattenAllFields(availableFormFields).filter((field) => field.key),
    [availableFormFields],
  );

  // ─── 加载数据 ─────────────────────────────────────────────────────

  // 初始化守卫：同一定义只用查询结果初始化一次画布。
  // 后续缓存失效/窗口聚焦触发的 refetch 不再 history.reset，避免覆盖未保存的设计
  const loadedDefinitionIdRef = useRef<number | null>(null);

  useEffect(() => {
    const data = definitionQuery.data;
    if (!presetDefinition && !isNew && data) {
      if (loadedDefinitionIdRef.current === data.id) return;
      loadedDefinitionIdRef.current = data.id;
      setDefinition(data);
      setMetaName(data.name);
      setMetaDesc(data.description ?? '');
      setMetaCategoryId(data.categoryId ?? null);
      setMetaInitiatorScopeType(data.initiatorScopeType ?? 'all');
      setMetaInitiatorScopeIds(data.initiatorScopeIds ?? []);
      setFormId(data.formId ?? null);
      setFormName(data.formName ?? null);
      setFormType(data.formType ?? 'designer');
      setCustomForm(data.customForm ?? null);
      setPrintTemplateId(data.printTemplateId ?? null);
      setLocalFormSchema({ fields: data.formFields ?? [], settings: data.formSettings ?? undefined });
      const fd = data.flowData;
      loadGraph(fd);
      if (fd && 'settings' in fd && (fd as unknown as Record<string, unknown>).settings) {
        const loaded = (fd as unknown as Record<string, unknown>).settings as Partial<AdvancedSettingsData>;
        setAdvancedSettings({
          ...DEFAULT_ADVANCED_SETTINGS,
          ...loaded,
          approverDedupMode: resolveApproverDedupMode(loaded),
        });
      }
      pendingBaselineRef.current = true;
      hydrationSkipRef.current = true;
    }
    // history.reset 是稳定的 useCallback，不需要追踪；
    // 不能将 history 对象本身加入依赖，否则每次添加节点（pastLen 变化）都会重新触发数据加载
    // oxlint-disable-next-line react/exhaustive-deps
  }, [definitionQuery.data, isNew, presetDefinition]);

  // 预置定义数据（如流程定义快照）：直接用其初始化，跳过路由拉取
  useEffect(() => {
    if (!presetDefinition) return;
    const d = presetDefinition;
    setDefinition(d as WorkflowDefinition);
    setMetaName(d.name);
    setMetaDesc(d.description ?? '');
    setMetaCategoryId(d.categoryId ?? null);
    setMetaInitiatorScopeType((d as WorkflowDefinition).initiatorScopeType ?? 'all');
    setMetaInitiatorScopeIds((d as WorkflowDefinition).initiatorScopeIds ?? []);
    setFormId(d.formId ?? null);
    setFormName(d.formName ?? null);
    setFormType(d.formType ?? 'designer');
    setCustomForm(d.customForm ?? null);
    setPrintTemplateId((d as WorkflowDefinition).printTemplateId ?? null);
    setLocalFormSchema({ fields: d.formFields ?? [], settings: d.formSettings ?? undefined });
    const fd = d.flowData;
    loadGraph(fd);
    if (fd?.settings) {
      const loaded = fd.settings as unknown as Partial<AdvancedSettingsData>;
      setAdvancedSettings({
        ...DEFAULT_ADVANCED_SETTINGS,
        ...loaded,
        approverDedupMode: resolveApproverDedupMode(loaded),
      });
    }
    pendingBaselineRef.current = true;
    hydrationSkipRef.current = true;
    // oxlint-disable-next-line react/exhaustive-deps
  }, [presetDefinition]);

  // ─── 节点操作 ─────────────────────────────────────────────────────

  const handleAddNodeAfter = useCallback(
    (parentId: string, nodeType: FlowNodeType) => {
      const newNode = createNode(nodeType, getDefaultName(nodeType));
      setProcess((prev) => insertNodeAfter(prev, parentId, newNode));
    },
    [setProcess],
  );

  const handleAddNodeInBranch = useCallback(
    (branchNodeId: string, branchId: string, nodeType: FlowNodeType) => {
      const newNode = createNode(nodeType, getDefaultName(nodeType));
      setProcess((prev) => insertNodeInBranch(prev, branchNodeId, branchId, newNode));
    },
    [setProcess],
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      setProcess((prev) => removeNode(prev, nodeId));
    },
    [setProcess],
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      setProcess((prev) => duplicateNode(prev, nodeId));
      Toast.success({ content: '节点已复制', duration: 2 });
    },
    [setProcess],
  );

  const handleEditNode = useCallback((node: FlowNode) => {
    setEditingNode(deepClone(node));
    setDrawerVisible(true);
  }, []);

  const handleSaveNode = useCallback(
    (nodeId: string, updates: { name?: string; key?: string; props?: Record<string, unknown> }) => {
      setProcess((prev) => {
        // 检测路由分支节点的 routeFieldKey 变更，若变更则清空子分支的 caseValue
        const existing = findFlowNode(prev.initiator, nodeId);
        let next = updateNode(prev, nodeId, updates);
        if (existing?.type === 'routeBranch' && updates.props && 'routeFieldKey' in updates.props) {
          const oldKey = ((existing.props?.routeFieldKey as string | undefined) ?? '').trim();
          const newKey = ((updates.props.routeFieldKey as string | undefined) ?? '').trim();
          if (oldKey !== newKey) {
            next = resetRouteCaseValues(next, nodeId);
            if (oldKey) Toast.info('路由字段已切换，分支匹配值已清空');
          }
        }
        return next;
      });
      setDrawerVisible(false);
      setEditingNode(null);
    },
    [setProcess],
  );

  // ─── 分支操作 ─────────────────────────────────────────────────────

  const handleAddBranch = useCallback(
    (branchNodeId: string) => {
      setProcess((prev) => {
        const cloned = deepClone(prev);
        const findNode = (n: FlowNode | undefined): FlowNode | undefined => {
          if (!n) return undefined;
          if (n.id === branchNodeId) return n;
          if (n.children) {
            const found = findNode(n.children);
            if (found) return found;
          }
          if (n.branches) {
            for (const b of n.branches) {
              if (b.children) {
                const found = findNode(b.children);
                if (found) return found;
              }
            }
          }
          return undefined;
        };
        const branchNode = findNode(cloned.initiator);
        const count = branchNode?.branches?.length ?? 0;
        const newBranch = createBranch(
          (branchNode?.type as BranchNodeType) ?? 'conditionBranch',
          count + 1,
          (branchNode?.branches ?? []).map((b) => b.name),
        );
        return addBranchToProcess(prev, branchNodeId, newBranch);
      });
    },
    [setProcess],
  );

  const handleRemoveBranch = useCallback(
    (branchNodeId: string, branchId: string) => {
      setProcess((prev) => removeBranchFromProcess(prev, branchNodeId, branchId));
    },
    [setProcess],
  );

  const handleMoveBranch = useCallback(
    (branchNodeId: string, branchId: string, direction: 'up' | 'down') => {
      setProcess((prev) => moveBranchInProcess(prev, branchNodeId, branchId, direction));
    },
    [setProcess],
  );

  const handleEditBranch = useCallback(
    (branch: FlowBranch, branchNodeId: string) => {
      // 根据父节点类型分流到对应编辑器
      const parent = findFlowNode(process.initiator, branchNodeId);
      setEditingBranch(deepClone(branch));
      setEditingBranchParent(parent ? deepClone(parent) : null);
      if (parent?.type === 'routeBranch') {
        setRouteEditorVisible(true);
      } else {
        setConditionEditorVisible(true);
      }
    },
    [process],
  );

  const handleSaveBranchConditions = useCallback(
    (branchId: string, updates: { name: string; conditions: ConditionGroup[] }) => {
      setProcess((prev) => updateBranch(prev, branchId, updates));
      setConditionEditorVisible(false);
      setEditingBranch(null);
      setEditingBranchParent(null);
    },
    [setProcess],
  );

  const handleSaveRouteBranch = useCallback(
    (branchId: string, updates: RouteBranchEditorUpdates) => {
      const parent = editingBranchParent;
      setProcess((prev) => {
        let next = prev;
        // 如果切换了路由字段：先写父节点 props，再清空其它分支的 caseValue
        if (parent && updates.newRouteFieldKey !== undefined) {
          next = updateNode(next, parent.id, { props: { routeFieldKey: updates.newRouteFieldKey } });
          next = resetRouteCaseValues(next, parent.id);
          if (parent.props?.routeFieldKey) {
            Toast.info('路由字段已切换，其它分支的匹配值已清空');
          }
        }
        const branchUpdates: { name: string; caseValue?: string } = { name: updates.name };
        if (updates.caseValue !== undefined) branchUpdates.caseValue = updates.caseValue;
        next = updateBranch(next, branchId, branchUpdates);
        return next;
      });
      setRouteEditorVisible(false);
      setEditingBranch(null);
      setEditingBranchParent(null);
    },
    [setProcess, editingBranchParent],
  );

  // ─── 导入导出 ─────────────────────────────────────────────────────

  const handleExport = useCallback(() => {
    const jsonStr = JSON.stringify(graphOnly ?? { ...treeToFlat(process), settings: advancedSettings }, null, 2);
    downloadBlob(
      new Blob([jsonStr], { type: 'application/json' }),
      `flow-${definition?.name ?? 'untitled'}-${Date.now()}.json`,
    );
  }, [process, definition, graphOnly, advancedSettings]);

  const handleImport = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = workflowFlowDataSchema.parse(JSON.parse(text));
        loadGraph(data);
        if (data.settings) setAdvancedSettings({ ...DEFAULT_ADVANCED_SETTINGS, ...data.settings });
        Toast.success('导入成功');
      } catch {
        Toast.error('JSON 解析失败');
      }
    };
    input.click();
  }, [loadGraph]);

  // ─── 保存 ─────────────────────────────────────────────────────────

  const buildCurrentMeta = () => ({
    name: metaName,
    description: metaDesc || null,
    categoryId: metaCategoryId,
    initiatorScopeType: metaInitiatorScopeType,
    initiatorScopeIds: metaInitiatorScopeType === 'all' ? null : metaInitiatorScopeIds,
  });

  const buildCurrentFlowData = useCallback((): WorkflowFlowData => {
    const flat = graphOnly ?? treeToFlat(process);
    return { ...flat, settings: advancedSettings };
  }, [advancedSettings, process, graphOnly]);

  // ─── 未保存更改守卫（返回列表前快照比对）────────────────────────────
  const serializeDesignerState = () =>
    JSON.stringify({
      ...buildCurrentMeta(),
      flowData: buildCurrentFlowData(),
      formId: formType === 'designer' ? formId : null,
      formType,
      customForm: formType === 'custom' || formType === 'external' ? customForm : null,
      printTemplateId,
    });
  const baselineRef = useRef<string | null>(null);
  const pendingBaselineRef = useRef(true);
  const hydrationSkipRef = useRef(false);
  // 挂载与数据回填后各捕获一次基线；回填 effect 同周期先置标记（此时闭包仍是旧状态），跳过一拍等提交后的渲染再序列化
  useEffect(() => {
    if (hydrationSkipRef.current) {
      hydrationSkipRef.current = false;
      return;
    }
    if (!pendingBaselineRef.current || pageLoading) return;
    pendingBaselineRef.current = false;
    baselineRef.current = serializeDesignerState();
  });

  const handleBack = () => {
    if (
      baselineRef.current !== null &&
      (serializeDesignerState() !== baselineRef.current ||
        (graphOnly && graphJson !== JSON.stringify(graphOnly, null, 2)))
    ) {
      confirmDanger({
        title: '有未保存的更改',
        content: '离开后当前流程设计的改动将丢失，确定返回列表吗？',
        okText: '放弃更改并离开',
        cancelText: '留在此页',
        onOk: () => void navigate({ href: '/workflow/definitions' }),
      });
      return;
    }
    void navigate({ href: '/workflow/definitions' });
  };

  // 3A 实时画布体检：仅在流程设计步骤启用，debounce 调用 /health-check，按 nodeKey 聚合问题
  const { nodeHealth } = useFlowHealth({
    enabled: currentStep === 3,
    buildFlowData: buildCurrentFlowData,
    formFields,
  });

  const validateBeforeSave = () => {
    if (!metaName.trim()) {
      Toast.warning('请先填写流程名称');
      setCurrentStep(1);
      return false;
    }
    if (graphOnly) return workflowFlowDataSchema.safeParse(buildCurrentFlowData()).success;
    const routeErrors = validateRouteBranches(process);
    if (routeErrors.length > 0) {
      Toast.warning(`路由分支配置不完整：${routeErrors[0]}`);
      setCurrentStep(3);
      return false;
    }
    const conditionErrors = validateConditionBranches(process);
    if (conditionErrors.length > 0) {
      Toast.warning(`条件分支配置不完整：${conditionErrors[0]}`);
      setCurrentStep(3);
      return false;
    }
    const emptyBranchErrors = validateBranchChildren(process);
    if (emptyBranchErrors.length > 0) {
      Toast.warning(`分支配置不完整：${emptyBranchErrors[0]}`);
      setCurrentStep(3);
      return false;
    }
    return true;
  };

  const handleSave = async () => {
    if (!validateBeforeSave()) return;
    await doSave(buildCurrentMeta());
  };

  /**
   * 发布前业务表单配置 gate（客户端专属：组件路径存在性只有前端 page-registry 可判定）：
   * custom 必须有可解析的创建组件；external 必须有可解析的查看组件；变量声明 key 完整合法。
   */
  const validateBusinessFormBeforePublish = (): boolean => {
    if (formType !== 'custom' && formType !== 'external') return true;
    const fail = (msg: string) => {
      Toast.warning(msg);
      setCurrentStep(2);
      return false;
    };
    const varError = validateCustomFormVariables(customForm?.variables, { requireKey: true });
    if (varError) return fail(`变量声明不完整：${varError}`);
    const createPath = customForm?.createComponent?.trim() ?? '';
    const viewPath = customForm?.viewComponent?.trim() ?? '';
    if (formType === 'custom') {
      if (!createPath) return fail('请先在「表单」步骤配置创建/填写页组件路径');
      if (!hasBusinessFormComponent(createPath))
        return fail(`未找到创建页组件「${createPath}」，请确认已在 src/pages 下创建`);
    } else {
      if (!viewPath) return fail('请先在「表单」步骤配置审批查看页组件路径');
    }
    if (viewPath && !hasBusinessFormComponent(viewPath))
      return fail(`未找到查看页组件「${viewPath}」，请确认已在 src/pages 下创建`);
    const actionPath = customForm?.actionComponent?.trim();
    if (actionPath && !hasBusinessFormComponent(actionPath))
      return fail(`未找到审批补充表单组件「${actionPath}」，请确认已在 src/pages 下创建`);
    return true;
  };

  const doSave = async (
    meta: {
      name: string;
      description?: string | null;
      categoryId: number | null;
      initiatorScopeType: 'all' | 'users' | 'departments' | 'roles';
      initiatorScopeIds: number[] | null;
    },
    options: { showToast?: boolean } = {},
  ): Promise<WorkflowDefinition | null> => {
    const flowData = buildCurrentFlowData();
    const payload = {
      name: meta.name,
      description: meta.description ?? null,
      categoryId: meta.categoryId,
      initiatorScopeType: meta.initiatorScopeType,
      initiatorScopeIds: meta.initiatorScopeIds,
      flowData,
      formId: formType === 'designer' ? formId : null,
      formType,
      customForm: formType === 'custom' || formType === 'external' ? customForm : null,
      printTemplateId,
    };

    // 保存前的状态：服务端不允许 update 直接发布，已发布/已停用的流程被保存后会回到草稿
    const previousStatus = definition?.status ?? null;
    const saved = await saveMutation.mutateAsync({
      id: isNew ? undefined : (definitionId ?? undefined),
      values: payload,
    });
    if (options.showToast !== false) Toast.success('保存成功');
    if (previousStatus && previousStatus !== 'draft' && saved?.status === 'draft') {
      Toast.warning('保存已生效，但该流程已下架为草稿：需重新发布后才会出现在发起列表');
    }
    if (isNew && saved) {
      void navigate({
        href: `/workflow/designer/${saved.id}`,
        replace: true,
        state: toHistoryState({ step: currentStep }),
      });
    }
    setDefinition(saved);
    // 保存成功后当前状态即已持久化，刷新未保存守卫基线
    baselineRef.current = serializeDesignerState();
    return saved;
  };

  /**
   * 「新建模板」：按当前表单快照生成审批单版式，创建为本流程专用的实体打印模板并绑定，
   * 随后在新页签打开打印设计器供调整。模板名取流程名，重名时报表域会以唯一约束提示。
   */
  const handleCreatePrintTemplate = async () => {
    if (!definitionId) {
      Toast.warning('请先保存流程');
      return;
    }
    const fields = resolveWorkflowPrintFields({
      fields: formType === 'designer' ? localFormFields : [],
      customForm: formType === 'designer' ? null : customForm,
    });
    try {
      const saved = await createPrintTemplateMutation.mutateAsync({
        values: {
          name: `${metaName.trim() || '流程'}审批单`,
          sourceType: 'entity',
          entityKind: 'workflow_instance',
          entityRefId: definitionId,
          content: generateWorkflowPrintContent(fields, {
            includeCc: true,
            includeComments: true,
            includeConsults: true,
            includeVerifyQr: true,
          }),
          pageConfig: workflowPrintPageConfig(),
          params: [],
          status: 'enabled',
          remark: `由流程「${metaName}」的表单自动生成`,
        },
      });
      setPrintTemplateId(saved.id);
      Toast.success('已生成审批单模板并绑定，请保存流程');
      window.open(`/report/print/${saved.id}/design`, '_blank', 'noopener');
    } catch {
      // 请求层已提示
    }
  };

  /** 发布前体检：拉取最新体检报告（critical 阻断发布,分数用于发布摘要） */
  const fetchHealthReport = async () => {
    const flowData = buildCurrentFlowData();
    const fieldPayload = formFields.filter((f) => f.key).map((f) => ({ key: f.key, type: f.type }));
    return healthCheckMutation.mutateAsync(workflowHealthCheckInput({ flowData, formFields: fieldPayload }));
  };

  const handlePublish = async () => {
    if (isNew || !id || !validateBeforeSave() || !validateBusinessFormBeforePublish()) return;
    try {
      // 发布前 gate：存在严重问题则阻断，引导去修复 / 打开流程体检
      const report = await fetchHealthReport();
      const criticals = report.checks.flatMap((c) => c.issues).filter((i) => i.severity === 'critical');
      if (criticals.length > 0) {
        Modal.confirm({
          title: `存在 ${criticals.length} 项严重问题，无法发布`,
          content: (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
              {criticals.map((iss, idx) => (
                <div key={idx}>
                  <Typography.Text strong size="small">
                    {iss.nodeName ? `「${iss.nodeName}」` : ''}
                    {iss.message}
                  </Typography.Text>
                  {iss.suggestion && (
                    <Typography.Paragraph type="tertiary" size="small" style={{ margin: '2px 0 0' }}>
                      建议：{iss.suggestion}
                    </Typography.Paragraph>
                  )}
                </div>
              ))}
            </div>
          ),
          okText: '打开流程体检',
          cancelText: '知道了',
          onOk: () => setHealthVisible(true),
        });
        return;
      }
      const saved = await doSave(buildCurrentMeta(), { showToast: false });
      if (!saved) return;
      const published = await publishMutation.mutateAsync({ params: { id: Number(id) } });
      Toast.success('发布成功');
      setDefinition(published ?? { ...saved, status: 'published', version: saved.version + 1 });
    } catch {
      // request 层负责错误提示
    }
  };

  // ─── 缩放 ─────────────────────────────────────────────────────────

  const handleZoomIn = () => setZoom((z) => Math.min(z + 10, 200));
  const handleZoomOut = () => setZoom((z) => Math.max(z - 10, 50));
  const handleZoomReset = () => setZoom(100);

  // 快捷键：Undo / Redo 由 WorkflowDesignerUndoRedoHotkeys 在 workflow-designer 作用域内注册

  // ─── 步骤导航标签 ──────────────────────────────────────────────────

  const STEPS = [
    { step: 1 as const, label: '基础信息' },
    { step: 2 as const, label: '表单设计' },
    { step: 3 as const, label: '流程设计' },
    { step: 4 as const, label: '更多设置' },
  ];

  // ─── 步骤完成态（错误左移：边配置边可见缺什么,而非等到发布时撞校验） ──
  type StepIndicator = { status: 'done' | 'warn' | 'none'; hints: string[] };
  const stepStatus = useMemo<Record<1 | 2 | 3 | 4, StepIndicator>>(() => {
    // 步骤 1:流程名称 + 发起范围
    const s1Hints: string[] = [];
    if (!metaName.trim()) s1Hints.push('未填写流程名称');
    if (metaInitiatorScopeType !== 'all' && metaInitiatorScopeIds.length === 0) s1Hints.push('未选择可发起范围');
    // 步骤 2:按表单类型判定绑定完整性
    const s2Hints: string[] = [];
    if (formType === 'designer') {
      if (!formId) s2Hints.push('未选择表单');
    } else if (formType === 'custom') {
      if (!customForm?.createComponent?.trim()) s2Hints.push('未配置创建页组件');
    } else if (!customForm?.viewComponent?.trim()) {
      s2Hints.push('未配置审批查看页组件');
    }
    // 步骤 3:未配置审批人的节点 + 分支配置完整性(本地同步校验,与保存前校验同源)
    const s3Hints: string[] = [];
    const unconfigured = collectUnconfiguredAssigneeNodes(process);
    if (unconfigured.length > 0)
      s3Hints.push(
        `${unconfigured.length} 个节点未配置处理人：${unconfigured.slice(0, 3).join('、')}${unconfigured.length > 3 ? '…' : ''}`,
      );
    const branchErrors = [
      ...validateRouteBranches(process),
      ...validateConditionBranches(process),
      ...validateBranchChildren(process),
    ];
    if (branchErrors.length > 0)
      s3Hints.push(
        branchErrors.length === 1 ? branchErrors[0] : `${branchErrors[0]} 等 ${branchErrors.length} 处分支问题`,
      );
    const toIndicator = (hints: string[]): StepIndicator => ({ status: hints.length > 0 ? 'warn' : 'done', hints });
    return {
      1: toIndicator(s1Hints),
      2: toIndicator(s2Hints),
      3: toIndicator(s3Hints),
      4: { status: 'none', hints: [] }, // 更多设置全部可选,不参与完成度
    };
  }, [metaName, metaInitiatorScopeType, metaInitiatorScopeIds, formType, formId, customForm, process]);

  // ─── 基础信息回调 ─────────────────────────────────────────────────

  const handleMetaFieldChange = useCallback((field: string, value: string) => {
    if (field === 'name') setMetaName(value);
    if (field === 'description') setMetaDesc(value);
  }, []);

  /**
   * 切换表单类型：已有实质配置时弹确认——保存后另一族配置会被清空
   * （designer↔业务表单互斥存储），且流程中引用原字段/变量的分支条件、
   * 审批人与字段权限可能失效。custom↔external 共用 customForm，不提示。
   */
  const handleFormTypeChange = (next: WorkflowFormType) => {
    if (next === formType) return;
    const isBusiness = (t: WorkflowFormType) => t === 'custom' || t === 'external';
    const sameFamily = isBusiness(formType) && isBusiness(next);
    const leavingDesignerWithForm = formType === 'designer' && (formId != null || localFormFields.length > 0);
    const leavingBusinessWithConfig =
      isBusiness(formType) &&
      !sameFamily &&
      !!(
        customForm?.createComponent?.trim() ||
        customForm?.viewComponent?.trim() ||
        (customForm?.variables?.length ?? 0) > 0
      );
    if (leavingDesignerWithForm || leavingBusinessWithConfig) {
      confirmDanger({
        title: `切换为「${WORKFLOW_FORM_TYPE_LABELS[next]}」？`,
        content:
          '切换并保存后，原表单绑定/业务表单配置将被清空；流程中基于原字段（变量）的分支条件、审批人和字段权限可能失效，请在「流程设计」步骤重新检查。',
        okText: '切换',
        onOk: () => setFormType(next),
      });
      return;
    }
    setFormType(next);
  };

  /** 「表单类型」切换器：designer 类型下由 FormSelectorPanel 合并进工具栏同一行渲染 */
  const renderFormTypeSwitcher = (disabled: boolean) => (
    <RadioGroup
      type="button"
      value={formType}
      disabled={disabled}
      onChange={(e) => handleFormTypeChange((e.target as HTMLInputElement).value as WorkflowFormType)}
    >
      {WORKFLOW_FORM_TYPES.map((t) => (
        <Radio key={t} value={t}>
          {WORKFLOW_FORM_TYPE_LABELS[t]}
        </Radio>
      ))}
    </RadioGroup>
  );

  // ─── 渲染 ─────────────────────────────────────────────────────────

  // 已发布流程也允许编辑；保存后后端会自动将 status 转为 draft，需重新发布。

  // 历史版本
  const openHistoryModal = () => {
    if (isNew || !id) return;
    setHistoryModalVisible(true);
  };
  const pageLoading = !presetDefinition && !isNew && definitionQuery.isFetching && !definition;
  const saving = saveMutation.isPending;
  const publishing = publishMutation.isPending || healthCheckMutation.isPending;

  if (pageLoading) {
    return <PageLoading inline />;
  }

  return (
    <HotkeysProvider scope="workflow-designer">
      <WorkflowDesignerUndoRedoHotkeys
        enabled={currentStep === 3 && !flowReadOnly}
        undo={history.undo}
        redo={history.redo}
      />
      <div className="fd-designer-root" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        {/* 顶部工具栏：grid 三段布局（左右等分列保证步骤导航严格居中，标题用满左列真实剩余空间） */}
        <div className="fd-toolbar">
          <div className="fd-toolbar__left">
            {!embedded && (
              <Button
                icon={<ArrowLeft size={14} />}
                type="tertiary"
                theme="borderless"
                title="返回列表"
                onClick={handleBack}
              />
            )}

            <div className="fd-toolbar__title">
              <Tooltip content={isNew ? '新建流程' : metaName || definition?.name || ''} position="bottom">
                {/* 纯 CSS 截断（.fd-toolbar__title > *）：Semi 的 JS ellipsis 在工具栏宽度变化时测量不可靠，会把标题截到一个字且不随变宽恢复 */}
                <Typography.Title heading={6} style={{ margin: 0 }}>
                  {isNew ? '新建流程' : metaName || definition?.name || ''}
                </Typography.Title>
              </Tooltip>
            </div>
          </div>

          {/* 步骤导航（含完成态:✓ 已完成 / ⚠ 有缺失,悬停查看明细;只读模式不显示状态） */}
          <Steps
            type="basic"
            className="fd-steps-nav"
            current={currentStep - 1}
            onChange={(index) => setCurrentStep((index + 1) as 1 | 2 | 3 | 4)}
          >
            {STEPS.map(({ step, label }) => {
              const ind = stepStatus[step];
              const isCurrent = currentStep === step;
              const status = isCurrent
                ? 'process'
                : readOnly || ind.status === 'none'
                  ? 'wait'
                  : ind.status === 'done'
                    ? 'finish'
                    : 'warning';
              const title =
                status === 'warning' ? (
                  <Tooltip content={ind.hints.join('；')}>
                    <span>{label}</span>
                  </Tooltip>
                ) : (
                  label
                );
              return <Steps.Step key={step} title={title} status={status} />;
            })}
          </Steps>

          {/* 右侧操作 */}
          <div className="fd-toolbar__actions">
            {!readOnly && currentStep === 2 && formType === 'designer' && (
              <Button
                icon={<Eye size={14} />}
                type="tertiary"
                theme="borderless"
                onClick={() => setPreviewVisible(true)}
              >
                预览
              </Button>
            )}
            {!readOnly && (
              <>
                <Button icon={<Save size={14} />} type="primary" loading={saving} onClick={() => void handleSave()}>
                  保存
                </Button>
                {!isNew && (
                  <Button
                    icon={<Send size={14} />}
                    type="primary"
                    theme="solid"
                    loading={publishing}
                    disabled={saving}
                    onClick={() => void handlePublish()}
                  >
                    发布
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        {/* 步骤 ① 基础信息 */}
        {currentStep === 1 && (
          <BasicInfoPanel
            definition={definition}
            isNew={isNew}
            categoryId={metaCategoryId}
            users={users}
            roles={roles}
            departments={departments}
            initiatorScopeType={metaInitiatorScopeType}
            initiatorScopeIds={metaInitiatorScopeIds}
            readOnly={readOnly}
            onFieldChange={handleMetaFieldChange}
            onCategoryChange={setMetaCategoryId}
            onInitiatorScopeTypeChange={(v) => {
              setMetaInitiatorScopeType(v);
              setMetaInitiatorScopeIds([]);
            }}
            onInitiatorScopeIdsChange={setMetaInitiatorScopeIds}
          />
        )}

        {/* 步骤 ② 表单 */}
        {currentStep === 2 && (
          <div style={{ flex: 1, overflow: 'auto' }}>
            {(readOnly || formType !== 'designer') && (
              <div
                style={{
                  padding: '4px 20px 12px',
                  borderBottom: '1px solid var(--semi-color-border)',
                  marginBottom: 16,
                }}
              >
                <Typography.Text strong style={{ marginRight: 16 }}>
                  表单类型
                </Typography.Text>
                {renderFormTypeSwitcher(readOnly)}
              </div>
            )}
            {readOnly ? (
              <div style={{ padding: '0 20px 16px' }}>
                {formType === 'designer' ? (
                  localFormFields.length > 0 ? (
                    <WorkflowFormRenderer fields={localFormFields} settings={localFormSettings} readOnly />
                  ) : (
                    <div style={{ padding: 32, textAlign: 'center', color: 'var(--semi-color-text-2)' }}>
                      暂无表单字段
                    </div>
                  )
                ) : (
                  <div style={{ padding: 32, textAlign: 'center', color: 'var(--semi-color-text-2)' }}>
                    {WORKFLOW_FORM_TYPE_LABELS[formType]}
                    {definition?.formName ? `：${definition.formName}` : ''}（无可视化表单字段）
                  </div>
                )}
              </div>
            ) : formType === 'designer' ? (
              <FormSelectorPanel
                formId={formId}
                formName={formName ?? definition?.formName}
                typeSwitcher={renderFormTypeSwitcher}
                onSelect={(form) => {
                  setFormId(form?.id ?? null);
                  setFormName(form?.name ?? null);
                  setLocalFormSchema(form?.schema ?? { fields: [] });
                }}
              />
            ) : (
              <CustomFormConfigPanel value={customForm} onChange={setCustomForm} formType={formType} />
            )}
          </div>
        )}

        {/* 步骤 ③ 流程设计画布 */}
        {currentStep === 3 && (
          <div className="fd-canvas-stage">
            <div className="fd-canvas__toolbar">
              {!flowReadOnly && (
                <>
                  <Button
                    icon={<Undo2 size={14} />}
                    type="tertiary"
                    theme="borderless"
                    onClick={history.undo}
                    disabled={!history.canUndo}
                    title="撤销 (Ctrl+Z)"
                  >
                    撤销
                  </Button>
                  <Button
                    icon={<Redo2 size={14} />}
                    type="tertiary"
                    theme="borderless"
                    onClick={history.redo}
                    disabled={!history.canRedo}
                    title="重做 (Ctrl+Shift+Z)"
                  >
                    重做
                  </Button>
                  <Divider layout="vertical" margin="4px" style={{ height: 16 }} />
                  <Button icon={<Download size={14} />} type="tertiary" theme="borderless" onClick={handleExport}>
                    导出
                  </Button>
                  <Button icon={<Upload size={14} />} type="tertiary" theme="borderless" onClick={handleImport}>
                    导入
                  </Button>
                  {!isNew && (
                    <Button icon={<History size={14} />} type="tertiary" theme="borderless" onClick={openHistoryModal}>
                      历史版本
                    </Button>
                  )}
                  <Button
                    icon={<Play size={14} />}
                    type="tertiary"
                    theme="borderless"
                    onClick={() => setSimulationVisible(true)}
                  >
                    仿真
                  </Button>
                  <Button
                    icon={<Stethoscope size={14} />}
                    type="tertiary"
                    theme="borderless"
                    onClick={() => setHealthVisible(true)}
                  >
                    体检
                  </Button>
                  <Divider layout="vertical" margin="4px" style={{ height: 16 }} />
                </>
              )}
              <div className="fd-toolbar__zoom">
                <Button
                  icon={<Minus size={14} />}
                  type="tertiary"
                  theme="borderless"
                  size="small"
                  onClick={handleZoomOut}
                />
                <span>{zoom}%</span>
                <Button
                  icon={<Plus size={14} />}
                  type="tertiary"
                  theme="borderless"
                  size="small"
                  onClick={handleZoomIn}
                />
                <Button
                  icon={<RotateCcw size={12} />}
                  type="tertiary"
                  theme="borderless"
                  size="small"
                  onClick={handleZoomReset}
                />
              </div>
            </div>
            <div className="fd-canvas">
              {designPolicy && (
                <Typography.Paragraph type="tertiary" size="small" style={{ margin: '12px 20px' }}>
                  {designPolicy.description}
                </Typography.Paragraph>
              )}
              <div style={{ transform: `scale(${zoom / 100})`, transformOrigin: 'top center' }}>
                {graphOnly ? (
                  <div style={{ padding: 20 }}>
                    <Typography.Paragraph>{graphReason}。图数据完整保留，可通过 JSON 编辑。</Typography.Paragraph>
                    <WorkflowGraphView flowData={buildCurrentFlowData()} height={480} />
                    {!flowReadOnly && (
                      <>
                        <JsonEditor value={graphJson} onChange={setGraphJson} height={280} aria-label="流程图 JSON" />
                        <Button
                          onClick={() => {
                            try {
                              const next = workflowFlowDataSchema.parse(JSON.parse(graphJson));
                              loadGraph(next);
                              if (next.settings)
                                setAdvancedSettings({ ...DEFAULT_ADVANCED_SETTINGS, ...next.settings });
                              Toast.success('图数据已应用');
                            } catch {
                              Toast.error('流程图 JSON 格式或契约无效');
                            }
                          }}
                        >
                          应用 JSON
                        </Button>
                      </>
                    )}
                  </div>
                ) : flowReadOnly ? (
                  <FlowRenderer
                    process={process}
                    readOnly
                    readOnlyInteractive
                    onEditNode={handleEditNode}
                    formFields={formFields}
                    nodeHealth={nodeHealth}
                  />
                ) : (
                  <FlowRenderer
                    process={process}
                    onEditNode={handleEditNode}
                    onDeleteNode={handleDeleteNode}
                    onDuplicateNode={handleDuplicateNode}
                    onAddNodeAfter={handleAddNodeAfter}
                    onAddNodeInBranch={handleAddNodeInBranch}
                    onAddBranch={handleAddBranch}
                    onRemoveBranch={handleRemoveBranch}
                    onEditBranch={handleEditBranch}
                    onMoveBranch={handleMoveBranch}
                    formFields={formFields}
                    nodeHealth={nodeHealth}
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {/* 步骤 ④ 更多设置 */}
        {currentStep === 4 && (
          <AdvancedSettingsPanel
            settings={advancedSettings}
            lockedSettings={designPolicy?.lockedSettings}
            onChange={setAdvancedSettings}
            readOnly={readOnly}
            formFields={formFields}
            numberingFields={availableFormFields}
            print={{
              definitionId,
              templateId: printTemplateId,
              onTemplateChange: setPrintTemplateId,
              onCreateTemplate: () => void handleCreatePrintTemplate(),
              creating: createPrintTemplateMutation.isPending,
            }}
          />
        )}

        {/* 表单预览 */}
        <FormPreview
          visible={previewVisible}
          fields={localFormFields}
          settings={localFormSettings}
          onClose={() => setPreviewVisible(false)}
        />

        <WorkflowSimulationDrawer
          visible={simulationVisible}
          definitionId={!isNew && id ? Number(id) : null}
          flowData={buildCurrentFlowData()}
          process={process}
          formFields={localFormFields}
          formSettings={localFormSettings}
          users={users}
          onClose={() => setSimulationVisible(false)}
        />

        <WorkflowHealthCheckDrawer
          visible={healthVisible}
          definitionId={!isNew && id ? Number(id) : null}
          flowData={buildCurrentFlowData()}
          formFields={formFields}
          onClose={() => setHealthVisible(false)}
        />

        {/* 节点配置抽屉 */}
        <NodeConfigDrawer
          visible={drawerVisible}
          node={editingNode}
          health={editingNode ? nodeHealth.get(editingNode.key ?? editingNode.id) : undefined}
          users={users}
          roles={roles}
          userGroups={userGroups}
          positions={positions}
          departments={departments}
          formFields={formFields}
          permissionFields={permissionFields}
          allNodes={collectAllNodes(process.initiator)}
          rejectableAncestorNodes={editingNode ? findAncestorApproverNodes(process.initiator, editingNode.id) : []}
          subProcessOptions={subProcessOptions}
          onSave={handleSaveNode}
          onCancel={() => {
            setDrawerVisible(false);
            setEditingNode(null);
          }}
          readOnly={flowReadOnly}
          formEditPermissionDisabled={formType === 'external'}
          zIndex={drawerZIndex}
        />

        {/* 条件规则编辑器 */}
        <ConditionEditor
          visible={conditionEditorVisible}
          branch={editingBranch}
          formFields={formFields}
          users={users}
          roles={roles}
          departments={departments}
          positions={positions}
          onSave={handleSaveBranchConditions}
          onCancel={() => {
            setConditionEditorVisible(false);
            setEditingBranch(null);
            setEditingBranchParent(null);
          }}
        />

        {/* 路由分支编辑器 */}
        <RouteBranchEditor
          visible={routeEditorVisible}
          branch={editingBranch}
          parentNode={editingBranchParent}
          formFields={formFields}
          onSave={handleSaveRouteBranch}
          onCancel={() => {
            setRouteEditorVisible(false);
            setEditingBranch(null);
            setEditingBranchParent(null);
          }}
        />

        {/* 历史版本 */}
        {id && !isNew && (
          <WorkflowVersionsSheet
            visible={historyModalVisible}
            definitionId={Number(id)}
            currentVersion={definition?.version}
            currentStatus={definition?.status}
            onCancel={() => setHistoryModalVisible(false)}
            onRestored={() => globalThis.location.reload()}
          />
        )}
      </div>
    </HotkeysProvider>
  );
}

// ─── 辅助组件 ─────────────────────────────────────────────────────────

function getDefaultName(type: FlowNodeType): string {
  const map: Partial<Record<FlowNodeType, string>> = {
    approver: '审批人',
    handler: '办理人',
    cc: '抄送',
    delay: '延迟器',
    trigger: '触发器',
    subProcess: '子流程',
    conditionBranch: '条件分支',
    parallelBranch: '并行分支',
    inclusiveBranch: '包容分支',
    routeBranch: '路由分支',
  };
  return map[type] ?? '节点';
}
