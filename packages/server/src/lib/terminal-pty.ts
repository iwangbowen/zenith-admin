/** 终端 shell 启动脚本与 node-pty 原生绑定：按需加载，避免进入启动模块图。 */
let ptyModule: Promise<typeof import('node-pty')> | null = null;

export function loadPty(): Promise<typeof import('node-pty')> {
  // 动态 import 兼容测试替身
  ptyModule ??= import('node-pty');
  return ptyModule;
}

export const POWERSHELL_CWD_PROMPT = [
  "$global:__zenith_original_prompt = if (Test-Path function:\\prompt) { (Get-Command prompt).ScriptBlock } else { { 'PS ' + (Get-Location) + '> ' } };",
  'function global:prompt {',
  'try {',
  '$p = (Get-Location).ProviderPath;',
  'if (-not $p) { $p = (Get-Location).Path; }',
  "$u = [Uri]::EscapeDataString(($p -replace '\\\\', '/')).Replace('%2F', '/');",
  '[Console]::Write("$([char]27)]7;file://localhost/$u$([char]7)");',
  '} catch {}',
  '& $global:__zenith_original_prompt',
  '}',
].join(' ');

export const WSL_BASH_CWD_BOOTSTRAP = [
  'tmp="${TMPDIR:-/tmp}/zenith-terminal-rc-$$.bashrc"',
  'export ZENITH_TERMINAL_RC="$tmp"',
  "cat > \"$tmp\" <<'__ZENITH_RC__'",
  'if [ -f /etc/bash.bashrc ]; then . /etc/bash.bashrc; fi',
  'if [ -f ~/.bashrc ]; then . ~/.bashrc; fi',
  "__zenith_emit_cwd() { printf '\\033]7;file://wsl%s\\007' \"$PWD\"; }",
  'case ";${PROMPT_COMMAND:-};" in',
  '  *";__zenith_emit_cwd;"*) ;;',
  '  *) PROMPT_COMMAND="__zenith_emit_cwd${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;',
  'esac',
  'if [ -n "${ZENITH_TERMINAL_RC:-}" ]; then rm -f "$ZENITH_TERMINAL_RC"; unset ZENITH_TERMINAL_RC; fi',
  '__ZENITH_RC__',
  'exec bash --rcfile "$tmp" -i',
].join('\n');
