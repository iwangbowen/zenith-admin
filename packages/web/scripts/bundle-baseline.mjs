#!/usr/bin/env node
/**
 * Bundle 基线棘轮：指标只降不升。
 *
 * - `--write`：对当前 dist 运行 bundle-analyze 并把实测值按「逐项取较小值」写入
 *   bundle-budget.baseline.json（只降不升；例外期内的上涨不会抬高基线，过期后自动回到旧基线）。
 *   指标高于基线且无有效例外覆盖时拒绝写入。须对生产构建（非 Demo）执行。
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
  const res = spawnSync(
    process.execPath,
    [join(webRoot, 'scripts/bundle-analyze.mjs'), ...(dist ? ['--dist', dist] : []), '--json', tmp, '--quiet'],
    {
      stdio: 'inherit',
      cwd: webRoot,
    },
  );
  if (res.status !== 0) process.exit(res.status ?? 2);
  const report = JSON.parse(readFileSync(tmp, 'utf8'));
  try {
    unlinkSync(tmp);
  } catch {
    /* 临时报告清理失败不影响门禁结论 */
  }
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
      m[html].authenticatedFirstScreen = {
        maxFiles: e.authenticatedFirstScreen.files,
        maxGzKB: e.authenticatedFirstScreen.gzKB,
      };
    }
  }
  return m;
}

/**
 * 有效例外：必须带 owner/reason、合法且未过期的 expires 与数值 value；
 * 缺失 / 非法 / 过期一律视为失效（fail-closed）。
 */
function isValidException(exp) {
  if (!exp || typeof exp.metric !== 'string') return false;
  const expiresAt = Date.parse(exp.expires);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  if (typeof exp.value !== 'number' || !Number.isFinite(exp.value)) return false;
  if (typeof exp.owner !== 'string' || !exp.owner.trim()) return false;
  if (typeof exp.reason !== 'string' || !exp.reason.trim()) return false;
  return true;
}

function activeException(metric) {
  const exceptions = Array.isArray(baselineFileData?.exceptions) ? baselineFileData.exceptions : [];
  return exceptions.find((e) => e.metric === metric && isValidException(e));
}

/** 递归比较：返回所有「实测 > 基线有效值」的条目（基线值可被未过期 exception 顶替） */
function diffs(current, baseline, path = '', out = []) {
  for (const [key, cur] of Object.entries(current)) {
    const p = path ? `${path}.${key}` : key;
    const baseVal = baseline?.[key];
    if (typeof cur === 'number') {
      const effective = activeException(p)?.value ?? (typeof baseVal === 'number' ? baseVal : undefined);
      if (effective !== undefined && cur > effective) out.push({ metric: p, current: cur, baseline: effective });
    } else if (cur && typeof cur === 'object') {
      diffs(cur, baseVal ?? {}, p, out);
    }
  }
  return out;
}

/** 递归取「基线 / 实测」逐项较小值：基线只降不升，例外允许 CI 临时通过但不得写入抬高基线 */
function ratchetMetrics(current, baseline) {
  const out = {};
  for (const [key, cur] of Object.entries(current)) {
    const baseVal = baseline?.[key];
    if (typeof cur === 'number') {
      out[key] = typeof baseVal === 'number' ? Math.min(cur, baseVal) : cur;
    } else if (cur && typeof cur === 'object') {
      out[key] = ratchetMetrics(cur, baseVal ?? {});
    } else {
      out[key] = cur;
    }
  }
  return out;
}

let baselineFileData = null;

const distArg = opt('--dist');
if (has('--check') || has('--report')) {
  if (!existsSync(baselineFile)) {
    console.error(`未找到基线文件 ${baselineFile}：先对生产构建运行 node scripts/bundle-baseline.mjs --write`);
    process.exit(2);
  }
  try {
    baselineFileData = JSON.parse(readFileSync(baselineFile, 'utf8'));
  } catch (err) {
    console.error(`基线文件无法解析：${baselineFile}（${err instanceof Error ? err.message : String(err)}）`);
    process.exit(2);
  }
  if (!baselineFileData?.metrics) {
    console.error(`基线文件缺少 metrics 字段：${baselineFile}`);
    process.exit(2);
  }
  const current = analyze(distArg);
  const bad = diffs(current, baselineFileData.metrics);
  if (bad.length) {
    console.log(JSON.stringify({ baseline: baselineFileData.metrics, current, regressions: bad }, null, 2));
  }
  if (bad.length && has('--check')) {
    console.error(
      '\n✖ Bundle 基线棘轮失败（指标只降不升）：\n' +
        bad.map((d) => `  - ${d.metric}: ${d.current} > 基线 ${d.baseline}`).join('\n'),
    );
    process.exit(1);
  }
  if (bad.length) {
    console.log('ℹ 存在高于基线有效值的指标（--report 只报告，不失败）。');
  } else {
    console.log('✔ Bundle 基线检查通过（无指标高于基线）');
  }
} else if (has('--write')) {
  const maxMetrics = analyze(distArg);
  const prev = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : null;
  let metrics = maxMetrics;
  if (prev?.metrics) {
    baselineFileData = prev;
    // 任一指标高于基线有效值（含例外上限）都拒绝写入：例外只能放宽到自身 value，不能借写入永久抬高基线。
    const bad = diffs(maxMetrics, prev.metrics);
    if (bad.length) {
      console.error(
        '拒绝写入：以下指标高于现有基线或例外上限。请先处置退化，或补一条带合法 expires 的例外：\n' +
          bad.map((d) => `  - ${d.metric}: ${d.current} > ${d.baseline}`).join('\n'),
      );
      process.exit(1);
    }
    // 允许写入时仍逐项取较小值：例外期内实测变大 → 保留旧基线，过期后自动回落到旧基线。
    metrics = ratchetMetrics(maxMetrics, prev.metrics);
  }
  const now = new Date().toISOString();
  const out = {
    $comment:
      'Bundle 基线（历史最优值，只降不升；由 scripts/bundle-baseline.mjs --write 逐项取较小值生成，禁止手改数字）。exceptions 为临时放宽：必须带 owner/reason/expires，过期自动失效回基线。',
    generatedAt: now,
    dist: distArg ?? 'packages/web/dist',
    metrics,
    // 过期/非法例外在写入时清理，避免文件里长期堆积永远不会再生效的配置
    exceptions: (Array.isArray(prev?.exceptions) ? prev.exceptions : []).filter(isValidException),
    history: [...(prev?.history ?? []), { at: now, note: 'baseline --write' }],
  };
  writeFileSync(baselineFile, JSON.stringify(out, null, 2) + '\n');
  console.log(`✔ 已写入基线 ${baselineFile}`);
} else {
  console.error('用法：node scripts/bundle-baseline.mjs (--write|--check|--report) [--dist <path>]');
  process.exit(2);
}
