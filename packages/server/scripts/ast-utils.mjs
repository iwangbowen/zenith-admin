import { parseSync } from 'oxc-parser';

const SKIP_KEYS = new Set(['start', 'end', 'loc', 'range', 'parent']);

export const isAstNode = (value) => value !== null && typeof value === 'object' && typeof value.type === 'string';

export function parseProgram(filename, source) {
  return parseSync(filename, source, { sourceType: 'module' }).program;
}

export function forEachAstChild(node, callback) {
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

export function literalText(node) {
  if (!isAstNode(node)) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    const quasi = node.quasis[0];
    return quasi?.value?.cooked ?? quasi?.value?.raw ?? null;
  }
  return null;
}

export const nodeText = (source, node) => source.slice(node.start, node.end);

/** 返回从 1 开始的行号。 */
export function createLineLocator(source) {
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
