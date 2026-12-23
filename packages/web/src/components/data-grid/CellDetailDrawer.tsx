/* oxlint-disable react/only-export-components -- 导出详情纯函数供同目录单测验证 */
import { useEffect, useMemo, useState } from 'react';
import { Button, SideSheet, Tabs, TabPane, Toast } from '@douyinfe/semi-ui';
import Editor from '@/lib/monaco-editor';
import { ArrowDown, ArrowUp, Copy } from 'lucide-react';

import { useThemeController } from '@/providers/theme-controller';
import type { DataGridColumn } from './types';
import { columnDisplayKind, columnKind, copyValue, displayValue } from './grid-format';
import { copyText } from '@/utils/clipboard';
import './data-grid.css';

interface CellDetailDrawerProps {
  visible: boolean;
  onClose: () => void;
  columns: DataGridColumn[];
  row: Record<string, unknown> | null;
  /** 1-based 展示行号 */
  rowNumber: number | null;
  /** 初始聚焦列 */
  columnName: string | null;
  /** 列默认值表达式（列名 → 表达式；null 表示无默认值） */
  defaults?: Record<string, string | null>;
  /** 切换上一行 / 下一行；由调用方负责更新 row / rowNumber 与边界状态 */
  onNavigateRow?: (delta: -1 | 1) => void;
  canPreviousRow?: boolean;
  canNextRow?: boolean;
  loadFullValue?: (column: string, signal: AbortSignal) => Promise<unknown>;
  previewColumns?: readonly string[];
}

export interface DetailContent {
  /** 原文：字符串值为原始文本，对象值退化为 JSON.stringify 结果 */
  rawText: string;
  /** 格式化文本：JSON 按词法 token 无损缩进，不经过 JS Number 转换 */
  formattedText: string;
  language: 'json' | 'plaintext';
  isNull: boolean;
  isJson: boolean;
}

export interface DetailMetaItem {
  label: string;
  value: string;
}

export function findDetailColumn(
  columns: DataGridColumn[],
  columnName: string | null | undefined,
): DataGridColumn | null {
  if (!columnName) return null;
  return columns.find((c) => c.name === columnName) ?? null;
}

/** 收集字段元数据：注释 / 类型 / 可空 / 默认值 / 主外键 / 生成列与标识列 */
export function buildColumnMeta(
  column: DataGridColumn | null,
  defaults?: Record<string, string | null>,
): DetailMetaItem[] {
  if (!column) return [];
  const items: DetailMetaItem[] = [];
  const comment = column.comment?.trim();
  if (comment) items.push({ label: '注释', value: comment });
  if (column.dataType) items.push({ label: '类型', value: column.dataType });
  if (typeof column.nullable === 'boolean') {
    items.push({ label: '可空', value: column.nullable ? '是' : '否' });
  }
  if (defaults !== undefined && Object.prototype.hasOwnProperty.call(defaults, column.name)) {
    const defaultValue = defaults[column.name];
    items.push({ label: '默认', value: defaultValue === null || defaultValue === undefined ? '无' : defaultValue });
  } else if (column.hasDefault !== undefined) {
    items.push({ label: '默认', value: column.hasDefault ? '有' : '无' });
  }
  if (column.isPrimaryKey !== undefined) {
    items.push({ label: '主键', value: column.isPrimaryKey ? '是' : '否' });
  }
  if (column.fk !== undefined) {
    items.push({
      label: '外键',
      value: column.fk ? `${column.fk.schema}.${column.fk.table}(${column.fk.columns.join(', ')})` : '无',
    });
  }
  if (column.generated) items.push({ label: '生成列', value: '是' });
  if (column.identity) items.push({ label: '标识列', value: column.identity });
  return items;
}

interface JsonToken {
  kind: 'string' | 'number' | 'literal' | 'punct';
  value: string;
}

const JSON_SCALAR_RE = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;

function tokenizeJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      let closed = false;
      while (i < text.length) {
        const c = text[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '"') {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) throw new Error('JSON 字符串未闭合');
      tokens.push({ kind: 'string', value: text.slice(start, i) });
      continue;
    }
    if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === ':' || ch === ',') {
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }
    JSON_SCALAR_RE.lastIndex = i;
    const match = JSON_SCALAR_RE.exec(text);
    if (!match) throw new Error('JSON 无效');
    const value = match[0];
    const first = value[0];
    const kind: JsonToken['kind'] = first === 't' || first === 'f' || first === 'n' ? 'literal' : 'number';
    tokens.push({ kind, value });
    i += value.length;
  }
  return tokens;
}

function formatJsonTokens(tokens: JsonToken[]): string {
  let index = 0;
  const indent = (level: number) => '  '.repeat(level);
  const peek = () => tokens[index];
  const take = () => tokens[index++];

  const parseValue = (level: number): string => {
    const token = take();
    if (!token) throw new Error('JSON 无效');
    if (token.kind === 'string' || token.kind === 'number' || token.kind === 'literal') {
      return token.value;
    }
    if (token.value === '{') return parseObject(level);
    if (token.value === '[') return parseArray(level);
    throw new Error('JSON 无效');
  };

  const parseObject = (level: number): string => {
    const first = peek();
    if (first?.kind === 'punct' && first.value === '}') {
      take();
      return '{}';
    }
    const childLevel = level + 1;
    const fields: string[] = [];
    for (;;) {
      const key = take();
      if (!key || key.kind !== 'string') throw new Error('JSON 对象键无效');
      const colon = take();
      if (!colon || colon.value !== ':') throw new Error('JSON 缺少冒号');
      fields.push(`${indent(childLevel)}${key.value}: ${parseValue(childLevel)}`);
      const separator = take();
      if (!separator) throw new Error('JSON 对象未闭合');
      if (separator.value === '}') break;
      if (separator.value !== ',') throw new Error('JSON 对象缺少逗号');
    }
    return `{\n${fields.join(',\n')}\n${indent(level)}}`;
  };

  const parseArray = (level: number): string => {
    const first = peek();
    if (first?.kind === 'punct' && first.value === ']') {
      take();
      return '[]';
    }
    const childLevel = level + 1;
    const items: string[] = [];
    for (;;) {
      items.push(`${indent(childLevel)}${parseValue(childLevel)}`);
      const separator = take();
      if (!separator) throw new Error('JSON 数组未闭合');
      if (separator.value === ']') break;
      if (separator.value !== ',') throw new Error('JSON 数组缺少逗号');
    }
    return `[\n${items.join(',\n')}\n${indent(level)}]`;
  };

  const formatted = parseValue(0);
  if (index !== tokens.length) throw new Error('JSON 存在多余内容');
  return formatted;
}

/**
 * 无损缩进 JSON：只改写空白与换行，数字、字符串转义等词法 token 原样保留，
 * 避免 JSON.parse + JSON.stringify 造成大整数 / 小数精度与字面量形态变化。
 */
export function formatJsonLossless(text: string): string {
  // 仅用于严格校验 JSON 合法性；格式化输出完全取自原始 token，不使用解析结果
  JSON.parse(text);
  const tokens = tokenizeJson(text);
  if (tokens.length === 0) throw new Error('JSON 为空');
  return formatJsonTokens(tokens);
}

export function buildDetailContent(value: unknown, isJsonColumn: boolean): DetailContent {
  if (value === null || value === undefined) {
    return { rawText: '', formattedText: '', language: 'plaintext', isNull: true, isJson: false };
  }
  if (typeof value === 'object') {
    let rawText: string;
    try {
      rawText = JSON.stringify(value) ?? '';
    } catch {
      const text = String(value);
      return { rawText: text, formattedText: text, language: 'plaintext', isNull: false, isJson: false };
    }
    try {
      return {
        rawText,
        formattedText: formatJsonLossless(rawText),
        language: 'json',
        isNull: false,
        isJson: true,
      };
    } catch {
      return { rawText, formattedText: rawText, language: 'plaintext', isNull: false, isJson: false };
    }
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const looksLikeJson =
      isJsonColumn ||
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'));
    if (looksLikeJson) {
      try {
        return {
          rawText: value,
          formattedText: formatJsonLossless(trimmed),
          language: 'json',
          isNull: false,
          isJson: true,
        };
      } catch {
        // 非合法 JSON，按纯文本处理
      }
    }
    return { rawText: value, formattedText: value, language: 'plaintext', isNull: false, isJson: false };
  }
  const text = String(value);
  return { rawText: text, formattedText: text, language: 'plaintext', isNull: false, isJson: false };
}

/** 单元格详情 Drawer：只读查看 + 整行转置视图 */
export function CellDetailDrawer(props: CellDetailDrawerProps) {
  const {
    visible,
    onClose,
    columns,
    row,
    rowNumber,
    columnName,
    defaults,
    onNavigateRow,
    canPreviousRow = false,
    canNextRow = false,
    loadFullValue,
    previewColumns,
  } = props;
  const { isDark } = useThemeController();
  const [activeTab, setActiveTab] = useState<string>('cell');
  const [activeColumn, setActiveColumn] = useState<string | null>(columnName);
  const [jsonView, setJsonView] = useState<'raw' | 'formatted'>('formatted');

  useEffect(() => {
    if (visible) {
      setActiveColumn(columnName);
      setActiveTab('cell');
      setJsonView('formatted');
    }
  }, [visible, columnName]);

  const column = useMemo(() => findDetailColumn(columns, activeColumn), [columns, activeColumn]);
  const metaItems = useMemo(() => buildColumnMeta(column, defaults), [column, defaults]);
  const isPreview = activeColumn !== null && (previewColumns?.includes(activeColumn) ?? false);
  const [fullValue, setFullValue] = useState<{ row: typeof row; column: string; value: unknown } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const full = fullValue?.row === row && fullValue?.column === activeColumn ? fullValue : null;
  const value = full ? full.value : row && activeColumn ? row[activeColumn] : undefined;
  useEffect(() => {
    if (!visible || !activeColumn || !isPreview || !loadFullValue || full) return;
    const controller = new AbortController();
    setLoadError('');
    void loadFullValue(activeColumn, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setFullValue({ row, column: activeColumn, value });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '完整值加载失败');
      });
    return () => controller.abort();
  }, [visible, activeColumn, isPreview, loadFullValue, full, retry, row]);
  const isJsonColumn = columnKind(column?.dataType) === 'json';
  const detail = useMemo(() => buildDetailContent(value, isJsonColumn), [value, isJsonColumn]);
  const displayText = detail.isJson && jsonView === 'formatted' ? detail.formattedText : detail.rawText;
  const showJsonToggle = detail.isJson && detail.rawText !== detail.formattedText;

  const charCount = displayText.length;
  const byteCount = useMemo(
    () => (detail.isNull ? 0 : new TextEncoder().encode(displayText).length),
    [detail.isNull, displayText],
  );

  const handleCopy = async () => {
    const kind = columnDisplayKind(column ?? undefined);
    const text = detail.isJson ? displayText : copyValue(value, kind);
    const ok = await copyText(text);
    if (ok) Toast.success('已复制');
    else Toast.warning('复制失败');
  };

  const titleText =
    rowNumber !== null
      ? activeColumn
        ? `第 ${rowNumber} 行 · ${activeColumn}`
        : `第 ${rowNumber} 行`
      : (activeColumn ?? '单元格详情');

  const titleNode = (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingRight: 8,
      }}
    >
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {titleText}
      </span>
      {onNavigateRow && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <Button
            size="small"
            theme="borderless"
            icon={<ArrowUp size={14} />}
            disabled={!canPreviousRow}
            title="上一行"
            aria-label="上一行"
            onClick={() => onNavigateRow(-1)}
          >
            上一行
          </Button>
          <Button
            size="small"
            theme="borderless"
            icon={<ArrowDown size={14} />}
            disabled={!canNextRow}
            title="下一行"
            aria-label="下一行"
            onClick={() => onNavigateRow(1)}
          >
            下一行
          </Button>
        </span>
      )}
    </div>
  );

  return (
    <SideSheet visible={visible} onCancel={onClose} width={560} title={titleNode} placement="right">
      <Tabs collapsible="auto" activeKey={activeTab} onChange={setActiveTab} type="line" size="small">
        <TabPane tab="单元格" itemKey="cell">
          {metaItems.length > 0 && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '4px 12px',
                marginBottom: 8,
                fontSize: 12,
                color: 'var(--semi-color-text-2)',
                lineHeight: '18px',
              }}
            >
              {metaItems.map((item) => (
                <span key={item.label} style={{ maxWidth: '100%', wordBreak: 'break-word' }}>
                  <span style={{ color: 'var(--semi-color-text-3)' }}>{item.label}：</span>
                  <span style={{ color: 'var(--semi-color-text-1)' }}>{item.value}</span>
                </span>
              ))}
            </div>
          )}
          <div className="dg-detail-meta">
            {isPreview && !full && <span>{loadError || '正在加载完整值…'}</span>}
            {isPreview && !full && loadError && (
              <Button size="small" onClick={() => setRetry((attempt) => attempt + 1)}>
                重新加载
              </Button>
            )}
            {showJsonToggle && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Button
                  size="small"
                  theme={jsonView === 'raw' ? 'light' : 'borderless'}
                  type={jsonView === 'raw' ? 'primary' : 'tertiary'}
                  onClick={() => setJsonView('raw')}
                >
                  原文
                </Button>
                <Button
                  size="small"
                  theme={jsonView === 'formatted' ? 'light' : 'borderless'}
                  type={jsonView === 'formatted' ? 'primary' : 'tertiary'}
                  onClick={() => setJsonView('formatted')}
                >
                  格式化
                </Button>
              </span>
            )}
            <span>字符：{charCount.toLocaleString()}</span>
            <span>字节：{byteCount.toLocaleString()}</span>
            <Button
              size="small"
              theme="borderless"
              icon={<Copy size={13} />}
              title="复制当前显示内容"
              disabled={isPreview && !full}
              onClick={() => void handleCopy()}
            >
              复制
            </Button>
          </div>
          {detail.isNull ? (
            <div className="dg-empty">
              <span className="dg-null">NULL</span>
            </div>
          ) : (
            <div
              style={{
                height: 'calc(100vh - 260px)',
                border: '1px solid var(--semi-color-border)',
                borderRadius: 'var(--semi-border-radius-small)',
                overflow: 'hidden',
              }}
            >
              <Editor
                value={displayText}
                language={detail.language}
                theme={isDark ? 'vs-dark' : 'light'}
                options={{
                  readOnly: true,
                  minimap: { enabled: false },
                  wordWrap: 'on',
                  fontSize: 12,
                  lineNumbers: 'off',
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
              />
            </div>
          )}
        </TabPane>
        <TabPane tab="整行（转置）" itemKey="row">
          <div style={{ maxHeight: 'calc(100vh - 180px)', overflow: 'auto' }}>
            {row &&
              columns.map((c) => {
                const v = row[c.name];
                const kind = columnDisplayKind(c);
                const text = displayValue(v, kind);
                const isActive = c.name === activeColumn;
                return (
                  <div key={c.name} className={`dg-transpose-row${isActive ? ' dg-transpose-row--active' : ''}`}>
                    <span className="dg-transpose-key" title={c.name}>
                      {c.name}
                    </span>
                    <span className="dg-transpose-type">{c.dataType ?? ''}</span>
                    <span
                      className="dg-transpose-value"
                      role="button"
                      tabIndex={0}
                      title="点击在「单元格」页查看"
                      onClick={() => {
                        setActiveColumn(c.name);
                        setActiveTab('cell');
                        setJsonView('formatted');
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          setActiveColumn(c.name);
                          setActiveTab('cell');
                          setJsonView('formatted');
                        }
                      }}
                    >
                      {v === null || v === undefined ? (
                        <span className="dg-null">NULL</span>
                      ) : text.length > 300 ? (
                        text.slice(0, 300) + '…'
                      ) : (
                        text
                      )}
                    </span>
                  </div>
                );
              })}
          </div>
        </TabPane>
      </Tabs>
    </SideSheet>
  );
}
