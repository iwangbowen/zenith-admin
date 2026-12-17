import { Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Banner, Button, Empty, Space, Spin, Tag, Typography,
} from '@douyinfe/semi-ui';
import { Copy, Undo2 } from 'lucide-react';
import type { DbAdminColumn } from '@zenith/shared/ops';
import AppModal from '@/components/AppModal';
import { ModalFooter } from '@/components/ModalFooter';
import { copyTextWithToast } from '@/utils/clipboard';
import { ApiError } from '@/lib/query';
import { useDbAdminPreviewBatchMutate } from '@/hooks/queries/db-admin';
import { lazyPanelFallback, MonacoEditor } from './db-admin-helpers';
import {
  buildBatchMutateBody,
  findExistingRowIndex,
  formatPkLabel,
  pkKeyOf,
  snapshotCounts,
  type ReviewDeleteItem,
  type ReviewSnapshot,
  type ReviewUpdateItem,
} from './batch-mutate';

const { Text, Title } = Typography;

interface PreviewState {
  loading: boolean;
  sql: string;
  warnings: string[];
  error: string | null;
}

interface Props {
  visible: boolean;
  schema: string;
  table: string;
  columns: DbAdminColumn[];
  primaryKey: string[];
  /** 打开面板时捕获的固定快照：SQL 预览与提交均基于它 */
  snapshot: ReviewSnapshot | null;
  /** 当前视图已加载的原始行（不含新增草稿） */
  visibleRows: Array<Record<string, unknown>>;
  saving: boolean;
  monacoTheme: string;
  onClose: () => void;
  onSave: (snapshot: ReviewSnapshot) => Promise<void>;
  onUndoUpdate?: (update: ReviewUpdateItem) => void;
  onUndoDelete?: (deletion: ReviewDeleteItem) => void;
  onUndoInsert?: (insertIndex: number) => void;
}

function requestErrorText(error: unknown, action: string): string {
  if (error instanceof ApiError) {
    const status = error.code === 409
      ? '版本冲突（409）'
      : error.code === 400
        ? '请求被拒绝（400）'
        : `请求失败（${error.code}）`;
    return `${action}：${status}：${error.message}`;
  }
  return `${action}：${error instanceof Error ? error.message : String(error)}`;
}

function typedText(value: unknown): string {
  if (value === undefined) return 'NULL';
  if (value === null) return 'NULL';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function TypedValue({ value }: Readonly<{ value: unknown }>): ReactNode {
  if (value === null || value === undefined) return <Text type="tertiary" size="small">NULL</Text>;
  if (typeof value === 'boolean') return <Text code>{value ? 'true' : 'false'}</Text>;
  if (value === '') return <Text code>{'\'\''}</Text>;
  if (typeof value === 'object') {
    return <Text code className="db-review-value__text">{JSON.stringify(value)}</Text>;
  }
  const text = typedText(value);
  return <Text code className="db-review-value__text">{text === '' ? '\'\'' : text}</Text>;
}

export function ReviewSavePanel(props: Readonly<Props>) {
  const {
    visible, schema, table, columns, primaryKey, snapshot, visibleRows,
    saving, monacoTheme, onClose, onSave, onUndoUpdate, onUndoDelete, onUndoInsert,
  } = props;
  const { mutateAsync: previewMutateAsync } = useDbAdminPreviewBatchMutate();
  const [preview, setPreview] = useState<PreviewState>({ loading: false, sql: '', warnings: [], error: null });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const columnMap = useMemo(() => {
    const map = new Map<string, DbAdminColumn>();
    for (const column of columns) map.set(column.name, column);
    return map;
  }, [columns]);

  const bodyResult = useMemo(
    () => (snapshot ? buildBatchMutateBody(snapshot, primaryKey) : { ok: false as const, error: '没有需要提交的变更' }),
    [snapshot, primaryKey],
  );

  const counts = useMemo(
    () => (snapshot ? snapshotCounts(snapshot) : { inserted: 0, updated: 0, deleted: 0, total: 0 }),
    [snapshot],
  );

  useEffect(() => {
    if (!visible) return;
    setSaveError(null);
  }, [visible, snapshot]);

  useEffect(() => {
    if (!visible || !snapshot) return undefined;
    if (!bodyResult.ok) {
      setPreview({ loading: false, sql: '', warnings: [], error: bodyResult.error });
      return undefined;
    }
    let active = true;
    setPreview({ loading: true, sql: '', warnings: [], error: null });
    void previewMutateAsync({
      params: { schema, name: table },
      body: bodyResult.body,
    }).then((result) => {
      if (!active) return;
      setPreview({ loading: false, sql: result.sql, warnings: result.warnings, error: null });
    }).catch((error: unknown) => {
      if (!active) return;
      setPreview({
        loading: false,
        sql: '',
        warnings: [],
        error: requestErrorText(error, '生成 SQL 预览失败'),
      });
    });
    return () => { active = false; };
  }, [visible, schema, table, snapshot, bodyResult, reloadTick, previewMutateAsync]);

  const handleConfirmSave = async () => {
    if (!snapshot || saving) return;
    if (!bodyResult.ok) {
      setSaveError(bodyResult.error);
      return;
    }
    setSaveError(null);
    try {
      await onSave(snapshot);
    } catch (error) {
      setSaveError(requestErrorText(error, '保存失败'));
    }
  };

  const renderUpdate = (update: ReviewUpdateItem): ReactNode => {
    const rowIndex = findExistingRowIndex(visibleRows, primaryKey, update.pk);
    const visible = rowIndex >= 0;
    return (
      <div key={`u:${pkKeyOf(primaryKey, update.pk)}`} className="db-review-item">
        <div className="db-review-item__head">
          <Space spacing={6} wrap>
            <Tag size="small" color="blue">修改</Tag>
            <Text strong>主键 {formatPkLabel(update.pk, primaryKey)}</Text>
            {!visible && <Tag size="small" color="orange">当前视图不可见</Tag>}
          </Space>
          {onUndoUpdate && (
            <Button
              size="small"
              theme="borderless"
              icon={<Undo2 size={13} />}
              disabled={saving}
              onClick={() => onUndoUpdate(update)}
            >
              撤销
            </Button>
          )}
        </div>
        <div className="db-review-changes">
          {Object.entries(update.changes).map(([columnName, after]) => {
            const column = columnMap.get(columnName);
            const before = update.originals[columnName];
            return (
              <div key={columnName} className="db-review-change">
                <div className="db-review-change__column">
                  <Text strong>{columnName}</Text>
                  {column && <span className="db-review-change__type">{column.dataType}</span>}
                </div>
                <div className="db-review-change__values">
                  <div className="db-review-value db-review-value--before">
                    <Text type="tertiary" size="small">原</Text>
                    <TypedValue value={before} />
                  </div>
                  <span className="db-review-arrow" aria-hidden="true">→</span>
                  <div className="db-review-value db-review-value--after">
                    <Text strong size="small">新</Text>
                    <TypedValue value={after} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderInsert = (values: Record<string, unknown>, index: number): ReactNode => (
    <div key={`i:${index}`} className="db-review-item">
      <div className="db-review-item__head">
        <Space spacing={6} wrap>
          <Tag size="small" color="green">新增</Tag>
          <Text strong>新记录 #{index + 1}</Text>
        </Space>
        {onUndoInsert && (
          <Button
            size="small"
            theme="borderless"
            icon={<Undo2 size={13} />}
            disabled={saving}
            onClick={() => onUndoInsert(index)}
          >
            撤销
          </Button>
        )}
      </div>
      <div className="db-review-values">
        {Object.keys(values).length === 0 && <Text type="tertiary">使用数据库默认值</Text>}
        {Object.entries(values).map(([columnName, value]) => {
          const column = columnMap.get(columnName);
          return (
            <div key={columnName} className="db-review-kv">
              <div className="db-review-change__column">
                <Text strong>{columnName}</Text>
                {column && <span className="db-review-change__type">{column.dataType}</span>}
              </div>
              <TypedValue value={value} />
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderDelete = (deletion: ReviewDeleteItem): ReactNode => {
    const rowIndex = findExistingRowIndex(visibleRows, primaryKey, deletion.pk);
    const visible = rowIndex >= 0;
    const row = visible ? visibleRows[rowIndex] : undefined;
    const missingVersion = typeof deletion.version !== 'string' || deletion.version.length === 0;
    return (
      <div key={`d:${pkKeyOf(primaryKey, deletion.pk)}`} className="db-review-item db-review-item--danger">
        <div className="db-review-item__head">
          <Space spacing={6} wrap>
            <Tag size="small" color="red">删除</Tag>
            <Text strong>主键 {formatPkLabel(deletion.pk, primaryKey)}</Text>
            {!visible && <Tag size="small" color="orange">当前视图不可见</Tag>}
            {missingVersion && <Tag size="small" color="red">缺少行版本</Tag>}
          </Space>
          {onUndoDelete && (
            <Button
              size="small"
              theme="borderless"
              icon={<Undo2 size={13} />}
              disabled={saving}
              onClick={() => onUndoDelete(deletion)}
            >
              撤销
            </Button>
          )}
        </div>
        {missingVersion && (
          <Text type="danger" size="small">缺少行版本信息，无法安全提交删除；请刷新表数据后重试。</Text>
        )}
        <div className="db-review-values">
          {(row ? Object.entries(row).filter(([key]) => !key.startsWith('__')) : Object.entries(deletion.pk)).map(([columnName, value]) => {
            const column = columnMap.get(columnName);
            return (
              <div key={columnName} className="db-review-kv">
                <div className="db-review-change__column">
                  <Text strong>{columnName}</Text>
                  {column && <span className="db-review-change__type">{column.dataType}</span>}
                </div>
                <TypedValue value={value} />
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const hasItems = counts.total > 0;

  return (
    <AppModal
      visible={visible}
      title={`审阅并保存 · ${schema}.${table}`}
      onCancel={() => { if (!saving) onClose(); }}
      width={980}
      closeOnEsc
      bodyStyle={{ maxHeight: '72vh', overflowY: 'auto' }}
      footer={(
        <ModalFooter
          onCancel={() => { if (!saving) onClose(); }}
          onOk={handleConfirmSave}
          cancelText="关闭"
          okText="确认保存"
          loading={saving}
          disabled={!snapshot || !bodyResult.ok}
          extra={(
            <Button
              icon={<Copy size={14} />}
              disabled={!preview.sql || saving}
              onClick={() => { if (preview.sql) copyTextWithToast(preview.sql, { success: '已复制 SQL', error: '复制失败' }); }}
            >
              复制 SQL
            </Button>
          )}
        />
      )}
    >
      {!snapshot || !hasItems ? (
        <Empty description="没有暂存修改" />
      ) : (
        <Space vertical align="start" spacing={12} className="db-review-panel">
          <Space spacing={6} wrap>
            {counts.inserted > 0 && <Tag color="green">新增 {counts.inserted} 行</Tag>}
            {counts.updated > 0 && <Tag color="blue">修改 {counts.updated} 行</Tag>}
            {counts.deleted > 0 && <Tag color="red">删除 {counts.deleted} 行</Tag>}
            <Text type="tertiary" size="small">提交使用打开面板时捕获的固定快照；失败时保留全部暂存草稿。</Text>
          </Space>

          {saveError && (
            <Banner
              type="danger"
              closeIcon={null}
              description={saveError}
              className="db-review-banner"
            />
          )}
          {!bodyResult.ok && (
            <Banner
              type="danger"
              closeIcon={null}
              description={bodyResult.error}
              className="db-review-banner"
            />
          )}

          {snapshot.updates.length > 0 && (
            <div className="db-review-section">
              <Title heading={6}>修改（{snapshot.updates.length}）</Title>
              <div className="db-review-list">{snapshot.updates.map(renderUpdate)}</div>
            </div>
          )}
          {snapshot.inserts.length > 0 && (
            <div className="db-review-section">
              <Title heading={6}>新增（{snapshot.inserts.length}）</Title>
              <div className="db-review-list">{snapshot.inserts.map(renderInsert)}</div>
            </div>
          )}
          {snapshot.deletes.length > 0 && (
            <div className="db-review-section">
              <Title heading={6}>删除（{snapshot.deletes.length}）</Title>
              <div className="db-review-list">{snapshot.deletes.map(renderDelete)}</div>
            </div>
          )}

          <div className="db-review-section db-review-sql-section">
            <div className="db-review-sql-head">
              <Title heading={6}>SQL 预览</Title>
              <Button
                size="small"
                theme="borderless"
                disabled={preview.loading || saving}
                onClick={() => setReloadTick((tick) => tick + 1)}
              >
                重新预览
              </Button>
            </div>
            {preview.error && (
              <Banner
                type="danger"
                closeIcon={null}
                description={preview.error}
                className="db-review-banner"
              />
            )}
            {preview.warnings.length > 0 && (
              <Banner
                type="warning"
                closeIcon={null}
                className="db-review-banner"
                description={(
                  <div>
                    <Text strong size="small">类型预检提示</Text>
                    <ul className="db-review-warnings">
                      {preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                    </ul>
                  </div>
                )}
              />
            )}
            <div className="db-review-sql">
              {preview.loading ? (
                <div className="db-review-sql__loading"><Spin size="small" /></div>
              ) : preview.sql ? (
                <Suspense fallback={lazyPanelFallback}>
                  <MonacoEditor
                    value={preview.sql}
                    language="sql"
                    theme={monacoTheme}
                    options={{
                      readOnly: true,
                      minimap: { enabled: false },
                      wordWrap: 'on',
                      fontSize: 12,
                      scrollBeyondLastLine: false,
                      automaticLayout: true,
                    }}
                  />
                </Suspense>
              ) : (
                <div className="db-review-sql__empty">
                  <Text type="tertiary" size="small">{preview.error ? 'SQL 预览不可用' : '暂无 SQL 预览'}</Text>
                </div>
              )}
            </div>
            <Text type="tertiary" size="small" className="db-review-sql__note">
              以上语句将在同一事务中执行，任意一条失败即整体回滚；预览将通过服务端按列类型规范化。
            </Text>
          </div>
        </Space>
      )}
    </AppModal>
  );
}
