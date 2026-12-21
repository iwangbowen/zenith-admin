/* oxlint-disable typescript/no-explicit-any -- Oxc parser AST nodes are accessed dynamically by static scanners. */
import { parseSync } from 'oxc-parser';

export interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: any;
}

const SKIP_KEYS = new Set(['start', 'end', 'loc', 'range', 'parent']);

export const isAstNode = (value: unknown): value is AstNode =>
  value !== null && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';

export function parseProgram(filename: string, source: string): AstNode {
  return parseSync(filename, source, { sourceType: 'module' }).program as unknown as AstNode;
}

export function forEachAstChild(node: AstNode, callback: (child: AstNode) => void): void {
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (isAstNode(item)) callback(item);
    } else if (isAstNode(value)) {
      callback(value);
    }
  }
}

export function literalText(node: AstNode | null | undefined): string | null {
  if (!isAstNode(node)) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    const quasi = node.quasis[0];
    return quasi?.value?.cooked ?? quasi?.value?.raw ?? null;
  }
  return null;
}

export const nodeText = (source: string, node: AstNode): string => source.slice(node.start, node.end);

/** 返回从 1 开始的行号。 */
export function createLineLocator(source: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}
