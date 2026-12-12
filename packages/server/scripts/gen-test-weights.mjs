#!/usr/bin/env node
/**
 * 从 Vitest JSON 报告生成分片权重（scripts/test-weights.json，供 test-ci-plan.mjs 的 shardTestPlan 使用）。
 *
 *   npx vitest run --reporter=json --outputFile=.tmp/vitest-report.json
 *   node scripts/gen-test-weights.mjs .tmp/vitest-report.json
 *
 * 权重 = 文件级墙钟秒（优先 testResults 的 startTime/endTime，缺失时回退断言耗时之和），
 * 路径统一为 packages/server 相对路径。权重文件缺失时分片退化为等权轮询，不阻断 CI。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const reportPath = process.argv[2];
if (!reportPath) {
  console.error('用法：node scripts/gen-test-weights.mjs <vitest-json-report>');
  process.exit(2);
}
const report = JSON.parse(readFileSync(resolve(reportPath), 'utf8'));
const weights = {};
for (const file of report.testResults ?? []) {
  const rel = relative(serverRoot, file.name).replaceAll('\\', '/');
  let seconds;
  if (typeof file.startTime === 'number' && typeof file.endTime === 'number' && file.endTime > file.startTime) {
    seconds = (file.endTime - file.startTime) / 1000;
  } else {
    const assertionMs = (file.assertionResults ?? []).reduce((sum, r) => sum + (r.duration ?? 0), 0);
    seconds = assertionMs / 1000;
  }
  if (seconds > 0) weights[rel] = Math.round(seconds * 1000) / 1000;
}
const out = {
  $comment: 'Vitest 文件级耗时权重（秒），gen-test-weights.mjs 自全量 JSON 报告生成；仅供 CI 分片加权，缺失时退化等权轮询。',
  generatedFrom: process.argv[2],
  weights,
};
writeFileSync(join(serverRoot, 'scripts/test-weights.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`已写入 ${Object.keys(weights).length} 个文件权重`);
