import { forEachAstChild, literalText, nodeText, parseProgram, type AstNode } from './oxc-ast';

export const IDENTITY_READ_TABLES = new Set([
  'users',
  'departments',
  'roles',
  'positions',
  'tenants',
  'userRoles',
  'userPositions',
  'roleDeptScopes',
  'userGroups',
  'userGroupMembers',
  'userGroupRoles',
]);
/** Tracks imported tables, SQL aliases and RQB projections; write permissions are never inferred from read declarations. */
export function inspectIdentityReadModel(source: string) {
  const syntax = parseProgram('source.ts', source);
  const names = new Map<string, string>();
  const columns = new Map<string, Set<string>>();
  const writes: string[] = [];
  for (const node of syntax.body) {
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type') continue;
    if (!(literalText(node.source) ?? '').includes('db/schema')) continue;
    for (const specifier of node.specifiers ?? []) {
      if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') continue;
      const original =
        specifier.imported?.type === 'Identifier' ? specifier.imported.name : literalText(specifier.imported);
      const local = specifier.local?.type === 'Identifier' ? specifier.local.name : null;
      if (original && local && IDENTITY_READ_TABLES.has(original)) {
        names.set(local, original);
        columns.set(original, new Set());
      }
    }
  }
  function visit(node: AstNode): void {
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init?.type === 'CallExpression') {
      const table = node.init.arguments?.[0];
      if (table && table.type === 'Identifier' && names.has(table.name))
        names.set(node.id.name, names.get(table.name)!);
    }
    if (
      node.type === 'MemberExpression' &&
      !node.computed &&
      node.property?.type === 'Identifier' &&
      node.object?.type === 'Identifier' &&
      names.has(node.object.name)
    ) {
      columns.get(names.get(node.object.name)!)!.add(node.property.name);
    }
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      !node.callee.computed &&
      node.callee.property?.type === 'Identifier'
    ) {
      const method = node.callee.property.name;
      const table = node.arguments?.[0];
      if (
        ['insert', 'update', 'delete'].includes(method) &&
        table &&
        table.type === 'Identifier' &&
        names.has(table.name)
      )
        writes.push(`${method}(${names.get(table.name)})`);
      const query = node.callee.object;
      if (
        query?.type === 'MemberExpression' &&
        !query.computed &&
        query.property?.type === 'Identifier' &&
        IDENTITY_READ_TABLES.has(query.property.name) &&
        query.object?.type === 'MemberExpression' &&
        !query.object.computed &&
        query.object.property?.type === 'Identifier' &&
        query.object.property.name === 'query'
      ) {
        const tableName = query.property.name;
        const set = columns.get(tableName) ?? new Set<string>();
        columns.set(tableName, set);
        if (!['findFirst', 'findMany'].includes(method)) writes.push(`${tableName}.${method}`);
        const options = node.arguments?.[0];
        if (options && options.type === 'ObjectExpression')
          for (const prop of options.properties) {
            if (
              prop.type === 'Property' &&
              !prop.shorthand &&
              !prop.method &&
              prop.key &&
              nodeText(source, prop.key) === 'columns' &&
              prop.value?.type === 'ObjectExpression'
            ) {
              for (const column of prop.value.properties) if (column.key) set.add(nodeText(source, column.key));
            }
          }
      }
    }
    if (node.type === 'TaggedTemplateExpression') {
      const text = nodeText(source, node.quasi);
      const interpolatesOwnedTable =
        node.quasi?.type === 'TemplateLiteral' &&
        node.quasi.expressions.some((span: AstNode) => span.type === 'Identifier' && names.has(span.name));
      if (
        /\b(?:insert\s+into|update|delete\s+from)\s+["']?(?:users|departments|roles|tenants)\b/i.test(text) ||
        (interpolatesOwnedTable && /\b(?:insert\s+into|update|delete\s+from)\b/i.test(text))
      )
        writes.push('raw SQL identity write');
    }
    forEachAstChild(node, visit);
  }
  visit(syntax);
  return {
    tables: Object.fromEntries([...columns].sort().map(([table, fields]) => [table, [...fields].sort()])),
    writes,
  };
}
