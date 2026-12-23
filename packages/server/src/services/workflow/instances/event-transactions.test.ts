import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLineLocator, forEachAstChild, nodeText, parseProgram, type AstNode } from '../../../test-utils/oxc-ast';

const folder = fileURLToPath(new URL('.', import.meta.url));
const argumentCounts = new Map([
  ['emitInstanceEvent', 4],
  ['emitTaskEvent', 4],
  ['emitNodeEvent', 3],
  ['emitTasksEnteredEvents', 4],
  ['emitInstanceStartEvents', 5],
  ['emitMaterializedAdvanceEvents', 5],
]);

describe('workflow business event transaction boundary', () => {
  it('every producer passes and awaits its business transaction instead of using a post-commit fire-and-forget path', () => {
    const errors: string[] = [];
    let calls = 0;
    for (const name of readdirSync(folder).filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.test.ts'))) {
      const source = readFileSync(join(folder, name), 'utf8');
      const program = parseProgram(name, source);
      const lineOf = createLineLocator(source);
      const visit = (node: AstNode, parent: AstNode | null) => {
        if (node.type === 'CallExpression' && node.callee?.type === 'Identifier') {
          const required = argumentCounts.get(node.callee.name);
          if (required != null) {
            calls++;
            const line = lineOf(node.start);
            const optionalComment = node.callee.name === 'emitInstanceEvent' && node.arguments.length === required + 1;
            if (
              (!optionalComment && node.arguments.length !== required) ||
              nodeText(source, node.arguments[required - 1]) === 'db'
            )
              errors.push(`${name}:${line} does not pass a transaction`);
            if (parent?.type !== 'AwaitExpression' && parent?.type !== 'ReturnStatement')
              errors.push(`${name}:${line} does not await event persistence`);
          }
        }
        forEachAstChild(node, (child) => visit(child, node));
      };
      visit(program, null);
    }
    expect(calls).toBeGreaterThan(50);
    expect(errors).toEqual([]);
  });
});
