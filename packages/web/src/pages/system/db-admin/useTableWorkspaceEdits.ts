import { useCallback, useEffect, useState } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import { confirmDanger } from '@/utils/confirm';
import type { DataGridHandle } from '@/components/data-grid';
import {
  buildBatchMutateBody,
  createReviewSnapshot,
  snapshotCounts,
  snapshotKey,
  type ReviewDeleteItem,
  type ReviewUpdateItem,
  type ReviewSnapshot,
} from './batch-mutate';
import { useDbAdminBatchMutateRows } from '@/hooks/queries/db-admin';

interface UseTableWorkspaceEditsOptions {
  active: boolean;
  schema: string;
  name: string;
  primaryKeyCols: string[];
  gridRef: { current: DataGridHandle | null };
  rowsData: {
    rows: Array<Record<string, unknown>>;
    refresh: () => Promise<void>;
  };
  canEditRows: boolean;
}

export function useTableWorkspaceEdits({
  active,
  schema,
  name,
  primaryKeyCols,
  gridRef,
  rowsData,
  canEditRows,
}: UseTableWorkspaceEditsOptions) {
  // 内联编辑暂存
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingCounts, setPendingCounts] = useState({ modified: 0, added: 0, deleted: 0, total: 0 });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewSnapshot, setReviewSnapshot] = useState<ReviewSnapshot | null>(null);
  // 行编辑 Modal（只暂存，不直发 API）
  const [rowModalOpen, setRowModalOpen] = useState(false);
  const [rowModalMode, setRowModalMode] = useState<'create' | 'edit'>('create');
  const [rowModalInitial, setRowModalInitial] = useState<Record<string, unknown> | undefined>(undefined);
  const [rowModalFocusField, setRowModalFocusField] = useState<string | undefined>(undefined);
  const [rowModalRowIndex, setRowModalRowIndex] = useState<number | null>(null);
  const [rowModalIsDraft, setRowModalIsDraft] = useState(false);

  const batchMutateRowsMutation = useDbAdminBatchMutateRows();
  const pendingSaving = batchMutateRowsMutation.isPending;

  useEffect(() => {
    if (active) return;
    setRowModalOpen(false);
  }, [active]);

  const openCreateRow = () => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (reviewOpen) return;
    setRowModalMode('create');
    setRowModalInitial(undefined);
    setRowModalFocusField(undefined);
    setRowModalRowIndex(null);
    setRowModalIsDraft(false);
    setRowModalOpen(true);
  };

  const openEditRow = (rowIndex: number, focusField?: string) => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (reviewOpen) return;
    const effective = gridRef.current?.getEffectiveRows() ?? rowsData.rows;
    const row = effective[rowIndex];
    if (!row) return;
    setRowModalMode('edit');
    setRowModalInitial(row);
    setRowModalFocusField(focusField);
    setRowModalRowIndex(rowIndex);
    setRowModalIsDraft(rowIndex >= rowsData.rows.length);
    setRowModalOpen(true);
  };

  // ─── 内联编辑：审阅 / 保存 / 放弃 / 局部撤销 ─────────────────────────────────
  const handleCountsChange = useCallback(
    (counts: { modified: number; added: number; deleted: number; total: number }) => {
      setPendingCounts(counts);
      setPendingCount(counts.total);
    },
    [],
  );

  const captureReviewSnapshot = useCallback((): ReviewSnapshot | null => {
    const mutations = gridRef.current?.getMutations();
    if (!mutations) return null;
    const snapshot = createReviewSnapshot(mutations);
    return snapshotCounts(snapshot).total > 0 ? snapshot : null;
  }, [gridRef]);

  const handleOpenReview = useCallback(() => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    const snapshot = captureReviewSnapshot();
    if (!snapshot) return;
    setReviewSnapshot(snapshot);
    setReviewOpen(true);
  }, [pendingSaving, captureReviewSnapshot]);

  const handleCloseReview = useCallback(() => {
    if (pendingSaving) return;
    setReviewOpen(false);
    setReviewSnapshot(null);
  }, [pendingSaving]);

  const handleSaveReviewSnapshot = useCallback(
    async (snapshot: ReviewSnapshot) => {
      const built = buildBatchMutateBody(snapshot, primaryKeyCols);
      if (!built.ok) throw new Error(built.error);
      const d = await batchMutateRowsMutation.mutateAsync({
        params: { schema, name },
        body: built.body,
      });
      const parts = [
        d.inserted ? `新增 ${d.inserted}` : '',
        d.updated ? `更新 ${d.updated}` : '',
        d.deleted ? `删除 ${d.deleted}` : '',
      ].filter(Boolean);
      Toast.success(`已保存：${parts.join('，') || '完成'}`);
      const current = captureReviewSnapshot();
      if (current && snapshotKey(current) === snapshotKey(snapshot)) {
        gridRef.current?.discardPending();
        setPendingCount(0);
        setPendingCounts({ modified: 0, added: 0, deleted: 0, total: 0 });
        setReviewOpen(false);
        setReviewSnapshot(null);
      } else if (current) {
        // 保存期间出现了新的暂存草稿：保留草稿并刷新审阅内容，避免误清空
        setReviewSnapshot(current);
        Toast.warning('保存成功，但之后产生的暂存修改已保留，请重新审阅');
      } else {
        setReviewOpen(false);
        setReviewSnapshot(null);
      }
      await rowsData.refresh();
    },
    [schema, name, primaryKeyCols, batchMutateRowsMutation, captureReviewSnapshot, gridRef, rowsData],
  );

  const refreshReviewAfterUndo = useCallback(
    (message = '已撤销') => {
      const next = captureReviewSnapshot();
      if (!next) {
        setReviewSnapshot(null);
        setReviewOpen(false);
        Toast.success(`${message}，暂存修改已清空`);
        return;
      }
      setReviewSnapshot(next);
      Toast.success(message);
    },
    [captureReviewSnapshot],
  );

  const handleUndoReviewUpdate = useCallback(
    (update: ReviewUpdateItem) => {
      if (pendingSaving) return;
      gridRef.current?.discardMutation({ kind: 'update', pk: update.pk });
      refreshReviewAfterUndo();
    },
    [pendingSaving, gridRef, refreshReviewAfterUndo],
  );

  const handleResolveReviewCell = (
    update: ReviewUpdateItem,
    column: string,
    current: string | null,
    keepDraft: boolean,
  ) => {
    if (pendingSaving) return;
    gridRef.current?.resolveDraftCell(update.pk, column, current, keepDraft);
    refreshReviewAfterUndo(keepDraft ? '已按最新库值保留草稿' : '已采用数据库当前值');
    void rowsData.refresh();
  };

  const handleUndoReviewDelete = useCallback(
    (deletion: ReviewDeleteItem) => {
      if (pendingSaving) return;
      gridRef.current?.discardMutation({ kind: 'delete', pk: deletion.pk });
      refreshReviewAfterUndo();
    },
    [pendingSaving, gridRef, refreshReviewAfterUndo],
  );

  const handleUndoReviewInsert = useCallback(
    (insertIndex: number) => {
      if (pendingSaving) return;
      gridRef.current?.discardMutation({ kind: 'insert', index: insertIndex });
      refreshReviewAfterUndo();
    },
    [pendingSaving, gridRef, refreshReviewAfterUndo],
  );

  const handleDiscardPending = useCallback(() => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    const doDiscard = () => {
      gridRef.current?.discardPending();
      setPendingCount(0);
      setPendingCounts({ modified: 0, added: 0, deleted: 0, total: 0 });
      setReviewOpen(false);
      setReviewSnapshot(null);
    };
    // 单处修改直接放弃；多处修改需确认，避免紧邻「审阅并保存」的误点造成批量丢失
    if (pendingCount <= 1) {
      doDiscard();
      return;
    }
    confirmDanger({
      title: '放弃全部暂存修改？',
      content: `当前有 ${pendingCount} 处暂存修改（含新增/修改/删除标记），放弃后无法恢复。`,
      okText: '放弃修改',
      onOk: doDiscard,
    });
  }, [pendingCount, pendingSaving, gridRef]);

  const handleStageNull = useCallback(
    (rowIndex: number, columnName: string) => {
      if (pendingSaving || reviewOpen) {
        Toast.warning('正在保存或审阅，暂不可编辑');
        return;
      }
      gridRef.current?.stageCellValue(rowIndex, columnName, null);
    },
    [pendingSaving, reviewOpen, gridRef],
  );

  const handleGridDeleteRows = useCallback(
    (rowIndexes: number[]) => {
      if (!canEditRows) return;
      if (pendingSaving || reviewOpen) {
        Toast.warning('正在保存或审阅，暂不可编辑');
        return;
      }
      gridRef.current?.stageDeleteRows(rowIndexes);
    },
    [canEditRows, pendingSaving, reviewOpen, gridRef],
  );

  return {
    pendingCount,
    pendingCounts,
    reviewOpen,
    reviewSnapshot,
    rowModalOpen,
    rowModalMode,
    rowModalInitial,
    rowModalFocusField,
    rowModalRowIndex,
    rowModalIsDraft,
    setRowModalOpen,
    setRowModalRowIndex,
    pendingSaving,
    openCreateRow,
    openEditRow,
    handleCountsChange,
    handleOpenReview,
    handleCloseReview,
    handleSaveReviewSnapshot,
    handleUndoReviewUpdate,
    handleResolveReviewCell,
    handleUndoReviewDelete,
    handleUndoReviewInsert,
    handleDiscardPending,
    handleStageNull,
    handleGridDeleteRows,
  };
}
