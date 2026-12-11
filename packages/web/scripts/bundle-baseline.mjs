#!/usr/bin/env node
/**
 * Bundle 基线棘轮：指标只降不升。
 *
 * - `--write`：对当前 dist 运行 bundle-analyze 并把实测值写入 bundle-budget.baseline.json
 *   （允许下降；上升须走 exceptions 流程，见下）。须对生产构建（非 Demo）执行。
 * - `--check`：当前 dist 实测逐项与基线比较，任一指标高于基线 → exit 1（例外见 exceptions）。
 * - `--report`：只打印与基线的差值，不失败。
 *
 * 指标键与 bundle-budget.json 一一对应；报告确认指标变大时，应先按 bundle-performance.md 的
 * 超限 runbook 处置（分包/懒加载/拆分），确需放宽则在基线文件加一条带 owner/reason/expires 的例外，
 * 并单独 PR 说明——禁止直接手改基线数字冒充实测。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baselineFile = join(webRoot, 'bundle-budget.baseline.json');
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function analyze(dist) {
  const tmp = join(webRoot, '.tmp-bundle-report.json');
  const res = spawnSync(process.execPath, [join(webRoot, 'scripts/bundle-analyze.mjs'), ...(dist ? ['--dist', dist] : []), '--json', tmp, '--quiet'], {
    stdio: 'inherit',
    cwd: webRoot,
  });
  if (res.status !== 0) process.exit(res.status ?? 2);
  const report = JSON.parse(readFileSync(tmp, 'utf8'));
  try { unlinkSync(tmp); } catch { /* 临时报告清理失败不影响门禁结论 */ }
  return metricsOf(report);
}

function metricsOf(rep) {
  const m = { totals: { maxJsChunks: rep.totals.jsChunks } };
  for (const [html, e] of Object.entries(rep.entries)) {
    m[html] = {
      maxCriticalFiles: e.critical.files,
      maxCriticalGzKB: e.critical.gzKB,
      maxTotalJsChunks: e.total.files,
      maxTotalJsMB: e.total.rawMB,
    };
    for (const [route, r] of Object.entries(e.routes ?? {})) {
      m[html].routes = m[html].routes ?? {};
      m[html].routes[route] = { maxFiles: r.files, maxGzKB: r.gzKB };
    }
    if (e.authenticatedFirstScreen) {
      m[html].authenticatedFirstScreen = { maxFiles: e.authenticatedFirstScreen.files, maxGzKB: e.authenticatedFirstScreen.gzKB };
    }
  }
  return m;
}

/** 递归比较：返回所有「实测 > 基线有效值」的条目（基线值可被未过期 exception 顶替） */
function diffs(current, baseline, path = '', out = []) {
  for (const [key, cur] of Object.entries(current)) {
    const p = path ? `${path}.${key}` : key;
    const baseVal = baseline?.[key];
    if (typeof cur === 'number') {
      const effective = effectiveLimit(p, typeof baseVal === 'number' ? baseVal : undefined, baselineFileData);
      if (effective !== undefined && cur > effective) out.push({ metric: p, current: cur, baseline: effective });
    } else if (cur && typeof cur === 'object') {
      diffs(cur, baseVal ?? {}, p, out);
    }
  }
  return out;
}

let baselineFileData = null;
function effectiveLimit(metric, baselineVal, fileData) {
  const exp = (fileData?.exceptions ?? []).find((e) => e.metric === metric);
  if (exp) {
    if (new Date(exp.expires) < new Date()) return baselineVal; // 过期例外失效，回到基线值
    return exp.value;
  }
  return baselineVal;
}

const distArg = opt('--dist');
if (has('--check') || has('--report')) {
  if (!existsSync(baselineFile)) {
    console.error(`未找到基线文件 ${baselineFile}：先对生产构建运行 node scripts/bundle-baseline.mjs --write`);
    process.exit(2);
  }
  baselineFileData = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const current = analyze(distArg);
  const bad = diffs(current, baselineFileData.metrics);
  if (has('--report') || bad.length) {
    console.log(JSON.stringify({ baseline: baselineFileData.metrics, current, regressions: bad }, null, 2));
  }
  if (bad.length && has('--check')) {
    console.error('\n✖ Bundle 基线棘轮失败（指标只降不升）：\n' + bad.map((d) => `  - ${d.metric}: ${d.current} > 基线 ${d.baseline}`).join('\n'));
    process.exit(1);
  }
  console.log('✔ Bundle 基线检查通过（无指标高于基线）');
} else if (has('--write')) {
  const metrics = analyze(distArg);
  const prev = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : null;
  if (prev?.metrics) {
    baselineFileData = prev;
    const bad = diffs(metrics, prev.metrics);
    const hard = bad.filter((d) => !(prev.exceptions ?? []).some((e) => e.metric === d.metric && new Date(e.expires) >= new Date()));
    if (hard.length) {
      console.error('拒绝写入：以下指标高于现有基线，未过期例外也未覆盖。请先处置退化或补带过期日的例外：\n' + hard.map((d) => `  - ${d.metric}: ${d.current} > ${d.baseline}`).join('\n'));
      process.exit(1);
    }
  }
  const out = {
    $comment: 'Bundle 基线（实测值，只降不升；由 scripts/bundle-baseline.mjs --write 生成，禁止手改数字）。exceptions 为临时放宽：必须带 owner/reason/expires，过期自动失效回基线。',
    generatedAt: new Date().toISOString(),
    dist: distArg ?? 'packages/web/dist',
    metrics,
    exceptions: prev?.exceptions ?? [],
    history: [...(prev?.history ?? []), { at: new Date().toISOString(), note: 'baseline --write' }],
  };
  writeFileSync(baselineFile, JSON.stringify(out, null, 2) + '\n');
  console.log(`✔ 已写入基线 ${baselineFile}`);
} else {
  console.error('用法：node scripts/bundle-baseline.mjs (--write|--check|--report) [--dist <path>]');
  process.exit(2);
}
