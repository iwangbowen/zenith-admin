import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createLineLocator, forEachAstChild, nodeText, parseProgram, type AstNode } from '../test-utils/oxc-ast';

/**
 * 租户隔离静态扫描（供 `tenant-isolation.test.ts` 与基线生成共用）。
 *
 * 规则：对带 `tenantId` 列的表，按「请求侧 id」（函数入参 id / xxxId / ids，或 input / query / body 等入参对象的属性）
 * 做 `select / update / delete … .where(eq|inArray(T.id, …))` 时，所在函数（含同文件顶层辅助函数一层展开）必须满足其一：
 * - 同一函数内对该表叠加了租户条件：`tenantScope(T)` / `tenantCondition(T, …)` / `T.tenantId` / 领域 `xxxScopedWhere(T, …)`；
 * - 走 `defineCrudService` 产物：`xxxService.whereId | ensure | scope | get | update | remove(…)`；
 * - 对同一 id 调用了 `ensure* / assert* / require* / check* / load* / verify* / authorize* / resolve* / getOwn* / *Or404 / *ForUpdate`
 *   形态的校验函数（守卫由被调函数负责，被调函数自身另行扫描）；
 * - 按归属用户校验：`eq(T.userId | ownerId | createdBy | consulteeId | principalId, …)` 或 `.userId !== ` 一类比较。
 */

export interface TenantIsolationFinding {
  /** 相对 `src` 的路径 */
  readonly file: string;
  readonly fn: string;
  readonly table: string;
  readonly line: number;
  readonly value: string;
}

const SRC = join(import.meta.dirname, '..');
const SCHEMA_DIR = join(SRC, 'db/schema');
const FUNCTION_NODE_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const isFunctionLike = (node: AstNode | null | undefined): node is AstNode =>
  !!node && FUNCTION_NODE_TYPES.has(node.type);

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** `db/schema` 中带 `tenantId` 列的表变量名 */
export function loadTenantTables(): Set<string> {
  const tables = new Set<string>();
  for (const file of listFiles(SCHEMA_DIR)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/export const (\w+) = pgTable\(\s*'[^']*'\s*,\s*\{/g)) {
      let i = m.index! + m[0].length;
      let depth = 1;
      const start = i;
      for (; i < src.length && depth > 0; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
      }
      if (/^\s*tenantId\s*:/m.test(src.slice(start, i - 1))) tables.add(m[1]);
    }
  }
  return tables;
}

const text = (n: AstNode, src: string) => nodeText(src, n);

/** where(...) 所在链式调用的根表：db.select().from(T) / db.update(T) / db.delete(T) */
function rootTable(whereCall: AstNode): string | null {
  let node: AstNode | null =
    whereCall.callee?.type === 'MemberExpression' &&
    !whereCall.callee.computed &&
    whereCall.callee.property?.type === 'Identifier'
      ? whereCall.callee.object
      : null;
  while (node) {
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      !node.callee.computed &&
      node.callee.property?.type === 'Identifier'
    ) {
      const name = node.callee.property.name;
      if (name === 'from' || name === 'update' || name === 'delete') {
        const arg = node.arguments?.[0];
        return arg && arg.type === 'Identifier' ? arg.name : null;
      }
      node = node.callee.object;
      continue;
    }
    if (node.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier') {
      node = node.object;
      continue;
    }
    return null;
  }
  return null;
}

function functionName(fn: AstNode | null, parents: Map<AstNode, AstNode | null>): string {
  if (!fn) return '(module)';
  if (fn.id?.type === 'Identifier') return fn.id.name;
  const parent = parents.get(fn);
  if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') return parent.id.name;
  if ((parent?.type === 'MethodDefinition' || parent?.type === 'Property') && parent.key?.type === 'Identifier') {
    if (parent.type === 'MethodDefinition' && parent.kind === 'constructor') return '(anonymous)';
    return parent.key.name;
  }
  return '(anonymous)';
}

/** 入参名 → 类型标注文本 */
function paramInfo(fn: AstNode | null, src: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!fn) return map;
  const addBinding = (binding: AstNode | null | undefined, typeText: string): void => {
    if (!binding) return;
    if (binding.type === 'Identifier') map.set(binding.name, typeText);
    else if (binding.type === 'AssignmentPattern') addBinding(binding.left, typeText);
    else if (binding.type === 'RestElement') addBinding(binding.argument, typeText);
    else if (binding.type === 'ObjectPattern') {
      for (const prop of binding.properties ?? []) {
        if (prop.type === 'Property') addBinding(prop.value, typeText);
        else if (prop.type === 'RestElement') addBinding(prop.argument, typeText);
      }
    }
  };
  for (const param of fn.params ?? []) {
    const annotation = param.typeAnnotation ?? (param.type === 'AssignmentPattern' ? param.left?.typeAnnotation : null);
    const typeNode = annotation?.typeAnnotation;
    const typeText = typeNode ? text(typeNode, src) : '';
    addBinding(param, typeText);
  }
  return map;
}

const INPUT_TYPE_RE =
  /Input\b|Query\b|Body\b|Payload\b|Params\b|QueryOutputOf|BodyOutputOf|z\.(infer|output)|Dto\b|Options\b/;
const INPUT_NAME_RE = /^(input|data|q|query|body|payload|params|dto|patch|opts|options|filters?)$/;
const ROW_TYPE_RE =
  /Row\b|\$inferSelect|Entity\b|Session\b|Node\b|Share\b|Job\b|Rule\b|Snapshot\b|Context\b|Record<|Map<|Set</;

/** 是否为「请求侧 id」：原始类型入参（id / xxxId / ids），或入参对象（input / query / body …）的属性 */
function isRequestSideValue(expr: AstNode, params: Map<string, string>): boolean {
  if (expr.type === 'Identifier') {
    const t = params.get(expr.name);
    if (t === undefined) return false;
    return !ROW_TYPE_RE.test(t) && (t === '' || /\b(number|string)\b|\[\]/.test(t)) && !INPUT_NAME_RE.test(expr.name);
  }
  if (expr.type === 'MemberExpression' && !expr.computed && expr.property?.type === 'Identifier') {
    let n: AstNode = expr;
    while (n.type === 'MemberExpression' && !n.computed && n.property?.type === 'Identifier') n = n.object;
    if (n.type !== 'Identifier') return false;
    const t = params.get(n.name);
    if (t === undefined) return false;
    return INPUT_NAME_RE.test(n.name) || INPUT_TYPE_RE.test(t);
  }
  if (
    expr.type === 'CallExpression' &&
    expr.callee?.type === 'Identifier' &&
    expr.callee.name === 'Number' &&
    expr.arguments?.[0]
  ) {
    return isRequestSideValue(expr.arguments[0], params);
  }
  return false;
}

/** 表达式里的 eq / inArray(T.id, X) → X */
function idFilters(exprNode: AstNode, table: string): AstNode[] {
  const out: AstNode[] = [];
  const visit = (n: AstNode) => {
    if (
      n.type === 'CallExpression' &&
      n.callee?.type === 'Identifier' &&
      (n.callee.name === 'eq' || n.callee.name === 'inArray') &&
      n.arguments?.length === 2
    ) {
      const a = n.arguments[0];
      if (
        a?.type === 'MemberExpression' &&
        !a.computed &&
        a.object?.type === 'Identifier' &&
        a.object.name === table &&
        a.property?.type === 'Identifier' &&
        a.property.name === 'id'
      )
        out.push(n.arguments[1]);
    }
    forEachAstChild(n, visit);
  };
  visit(exprNode);
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function bodyHasGuard(fnText: string, table: string, idText: string): boolean {
  const t = escapeRe(table);
  if (table === 'asyncTasks' && /\basyncTaskScopedWhere\(/.test(fnText)) return true;
  if (
    new RegExp(
      `tenantScope\\(\\s*${t}\\s*\\)|tenantCondition\\(\\s*${t}\\s*,|\\b${t}\\.tenantId\\b|ScopedWhere\\(\\s*${t}\\b|scopedWhere\\(\\s*${t}\\b`,
    ).test(fnText)
  )
    return true;
  if (/\.(whereId|ensure|scope)\(/.test(fnText) || /Service\.(get|update|remove|removeMany)\(/.test(fnText))
    return true;
  if (
    new RegExp(`\\b${t}\\.(userId|ownerId|createdBy|consulteeId|principalId|memberId)\\b`).test(fnText) ||
    /\.(userId|ownerId|createdBy|consulteeId|principalId) !==? /.test(fnText)
  )
    return true;
  const idEsc = escapeRe(idText);
  return new RegExp(
    `\\b(ensure|assert|require|check|load|verify|authorize|resolve|getOwn|get[A-Za-z0-9_]*Or404|get[A-Za-z0-9_]*ForUpdate)[A-Za-z0-9_]*\\(\\s*(?:[^()]*,\\s*)?${idEsc}\\s*[,)]`,
  ).test(fnText);
}

function localInit(name: string, fn: AstNode | null): AstNode | null {
  let found: AstNode | null = null;
  const visit = (n: AstNode) => {
    if (found) return;
    if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier' && n.id.name === name && n.init) {
      found = n.init;
      return;
    }
    forEachAstChild(n, visit);
  };
  if (fn) visit(fn);
  return found;
}

export function scanTenantIsolation(): TenantIsolationFinding[] {
  const tenantTables = loadTenantTables();
  const findings: TenantIsolationFinding[] = [];
  const files = [...listFiles(join(SRC, 'services')), ...listFiles(join(SRC, 'routes'))];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    if (!src.includes('.where(') && !src.includes('.findFirst(') && !src.includes('.findMany(')) continue;
    const program = parseProgram(file, src);
    const lineOf = createLineLocator(src);
    const rel = relative(SRC, file).replace(/\\/g, '/');

    const topFns = new Map<string, AstNode>();
    for (const statement of program.body) {
      const st =
        (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') &&
        statement.declaration
          ? statement.declaration
          : statement;
      if (st.type === 'FunctionDeclaration' && st.id?.type === 'Identifier') topFns.set(st.id.name, st);
      if (st.type === 'VariableDeclaration') {
        for (const d of st.declarations ?? []) {
          if (d.id?.type === 'Identifier' && d.init && isFunctionLike(d.init)) topFns.set(d.id.name, d.init);
        }
      }
    }

    const fnParents = new Map<AstNode, AstNode | null>();
    const visit = (node: AstNode, parent: AstNode | null, enclosingFn: AstNode | null) => {
      if (isFunctionLike(node)) fnParents.set(node, parent);
      let table: string | null = null;
      let whereArg: AstNode | null = null;
      if (
        node.type === 'CallExpression' &&
        node.callee?.type === 'MemberExpression' &&
        !node.callee.computed &&
        node.callee.property?.type === 'Identifier'
      ) {
        const callee = node.callee;
        if (callee.property.name === 'where' && node.arguments?.length === 1) {
          table = rootTable(node);
          whereArg = node.arguments[0];
        } else if (callee.property.name === 'findFirst' || callee.property.name === 'findMany') {
          // 关系查询 API：db.query.<table>.findFirst({ where })
          const queryTable = callee.object;
          if (
            queryTable?.type === 'MemberExpression' &&
            !queryTable.computed &&
            queryTable.property?.type === 'Identifier' &&
            queryTable.object?.type === 'MemberExpression' &&
            !queryTable.object.computed &&
            queryTable.object.property?.type === 'Identifier' &&
            queryTable.object.property.name === 'query'
          ) {
            table = queryTable.property.name;
            const arg = node.arguments?.[0];
            if (arg?.type === 'ObjectExpression') {
              const whereProp = arg.properties.find(
                (p: AstNode) =>
                  p.type === 'Property' &&
                  !p.shorthand &&
                  !p.method &&
                  p.key?.type === 'Identifier' &&
                  p.key.name === 'where',
              );
              whereArg = whereProp?.value ?? null;
            }
          }
        }
      }
      if (table && whereArg && tenantTables.has(table)) {
        const fn = enclosingFn;
        const params = paramInfo(fn, src);
        const nodes: AstNode[] = [whereArg];
        if (whereArg.type === 'Identifier') {
          const init = localInit(whereArg.name, fn);
          if (init) nodes.push(init);
        }
        const risky = nodes.flatMap((n) => idFilters(n, table!)).filter((x) => isRequestSideValue(x, params));
        if (risky.length) {
          let scopeText = fn ? text(fn, src) : text(node, src);
          const called = new Set([...scopeText.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]));
          for (const name of called) {
            const target = topFns.get(name);
            if (target && target !== fn) scopeText += `\n${text(target, src)}`;
          }
          const value = text(risky[0], src);
          if (!bodyHasGuard(scopeText, table, value)) {
            findings.push({ file: rel, fn: functionName(fn, fnParents), table, line: lineOf(node.start), value });
          }
        }
      }
      const nextFn = isFunctionLike(node) ? node : enclosingFn;
      forEachAstChild(node, (child) => visit(child, node, nextFn));
    };
    visit(program, null, null);
  }
  return findings;
}

export const findingKey = (f: Pick<TenantIsolationFinding, 'file' | 'fn' | 'table'>) =>
  `${f.file} :: ${f.fn} :: ${f.table}`;
