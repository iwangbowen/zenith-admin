/**
 * SQL 控制台查询 / 导出的精确值解码与 JSON 序列化辅助。
 *
 * 全局 postgres-js 解码器保持不变，仅在控制台查询与 CSV / JSON 导出时为单条查询
 * 指定解析器：json / jsonb、numeric、bigint、时间等类型保留 PostgreSQL 原始文本。
 * SQL NULL 由驱动直接返回 null，不会进入解析器，因此与 JSON null（文本 "null"）天然区分。
 */
import { formatDateTime } from '../../lib/datetime';

/**
 * 需要跳过 postgres-js / drizzle 默认解析、保留服务端原始文本的 OID。
 * 标量之外的数组类型一并保留原文本，避免数组元素中的大整数 / 微秒时间被改写。
 */
const EXACT_TEXT_OIDS: ReadonlySet<number> = new Set([
  20, // int8 (bigint)
  1700, // numeric
  114, // json
  3802, // jsonb
  1082, // date
  1083, // time
  1266, // timetz
  1114, // timestamp
  1184, // timestamptz
  1186, // interval
  199, // json[]
  3807, // jsonb[]
  1016, // int8[]
  1231, // numeric[]
  1182, // date[]
  1183, // time[]
  1270, // timetz[]
  1115, // timestamp[]
  1185, // timestamptz[]
  1187, // interval[]
]);

const rawTextParser = (raw: string): string => raw;

export interface ConsoleParserColumn {
  type?: number;
  parser?: ((raw: string) => unknown) | null;
}

/**
 * postgres-js 单查询解析器选择器。
 * 精确类型直接返回原文；其余类型沿用列上已有的默认解析器（bool / int4 等保持布尔 / 数字，
 * 以兼容现有图表、复制与详情展示）。
 */
export function consoleQueryParsers(
  column: ConsoleParserColumn,
): ((raw: string) => unknown) | null | undefined {
  if (column.type != null && EXACT_TEXT_OIDS.has(column.type)) return rawTextParser;
  return column.parser;
}

export interface ConsoleColumnMeta {
  name: string;
  oid: number | null;
}

/** 从 postgres-js Result（含游标批次）的 columns 元信息提取列名与 OID。 */
export function readConsoleColumns(result: unknown): ConsoleColumnMeta[] {
  const columns = (result as { columns?: unknown } | null)?.columns;
  if (!Array.isArray(columns)) return [];
  return columns.map((raw) => {
    const column = raw as { name?: unknown; type?: unknown };
    return {
      name: typeof column.name === 'string' ? column.name : String(column.name ?? ''),
      oid: typeof column.type === 'number' ? column.type : null,
    };
  });
}

const JSON_OIDS: ReadonlySet<number> = new Set([114, 3802]);
const RAW_NUMBER_OIDS: ReadonlySet<number> = new Set([20, 1700]);
const CSV_NUMBER_OIDS: ReadonlySet<number> = new Set([20, 21, 23, 26, 700, 701, 1700]);
const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export function consoleCsvColumnType(oid: number | null): 'numeric' | undefined {
  return oid !== null && CSV_NUMBER_OIDS.has(oid) ? 'numeric' : undefined;
}

function stringifyFallback(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value instanceof Date) return JSON.stringify(formatDateTime(value));
  if (Buffer.isBuffer(value)) return JSON.stringify(String.raw`\x` + value.toString('hex'));
  const encoded = JSON.stringify(value);
  return encoded === undefined ? 'null' : encoded;
}

/**
 * 单个值 → JSON 文本 token。
 * - JSON / JSONB 直接输出原始 JSON token（大整数、精确小数、JSON null 均原样保留）；
 * - int8 / numeric 在是合法 JSON 数字 token 时直接输出（保留精确位数），NaN / Infinity 等退回字符串；
 * - SQL NULL 输出 null，其他值按 JSON.stringify 转义。
 */
export function serializeConsoleJsonValue(value: unknown, oid?: number | null): string {
  if (value === null || value === undefined) return 'null';
  if (oid != null && JSON_OIDS.has(oid)) {
    // PostgreSQL 的 json / jsonb 输出始终是合法 JSON 文本，原样嵌入可保持所有 token。
    if (typeof value === 'string') return value;
    return stringifyFallback(value);
  }
  if (oid != null && RAW_NUMBER_OIDS.has(oid)) {
    if (typeof value === 'string') {
      const token = value.trim();
      return JSON_NUMBER_RE.test(token) ? token : JSON.stringify(value);
    }
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number') {
      return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
    }
  }
  return stringifyFallback(value);
}

/** 根据查询结果列元信息创建行级 JSON 序列化器（保留列名与 token 顺序）。 */
export function createConsoleJsonRowSerializer(
  columns: readonly ConsoleColumnMeta[],
): (row: Record<string, unknown>) => string {
  const oidByName = new Map<string, number | null>();
  for (const column of columns) oidByName.set(column.name, column.oid);
  return (row) => {
    const parts: string[] = [];
    for (const key of Object.keys(row)) {
      parts.push(`${JSON.stringify(key)}:${serializeConsoleJsonValue(row[key], oidByName.get(key))}`);
    }
    return `{${parts.join(',')}}`;
  };
}
