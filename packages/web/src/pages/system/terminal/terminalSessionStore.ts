/**
 * 独立于 React 组件树持有 xterm / WebSocket，确保分屏、合并导致的重挂载不会断线。
 * - mount → attach：将已有 session 的 DOM 移入 React 容器。
 * - unmount → detach：DOM 移回隐藏根，连接保持。
 * - 明确关闭面板 → markForDestruction：在 detach 时销毁。
 */

import { Terminal, type ITerminalOptions } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import { WebglAddon } from '@xterm/addon-webgl';
import { TOKEN_KEY } from '@zenith/shared/core';
import { terminalRecordingContract } from '@zenith/shared/ops';
import { wsAuthProtocols } from '@zenith/shared/platform';
import { config } from '@/config';
import { api } from '@/lib/contract-query';
import { formatDateTime } from '@/utils/date';
import { copyText } from '@/utils/clipboard';
import { type TerminalThemeDef, toXtermTheme } from './themes';

export interface SessionCreateOptions {
  shell: string;
  cwd?: string;
  /** 服务端此前下发的会话标识；有值表示尝试重连该会话 */
  serverSessionId?: string;
  theme: TerminalThemeDef;
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
  /** 滚回缓冲行数，默认 5000 */
  scrollback?: number;
  cursorStyle?: 'block' | 'underline' | 'bar';
  cursorBlink?: boolean;
  copyOnSelect?: boolean;
  rendererType?: 'canvas' | 'webgl';
  fastScrollSensitivity?: number;
  /** 字母间距（px） */
  letterSpacing?: number;
  fontWeight?: string;
  rightClickSelectsWord?: boolean;
  minimumContrastRatio?: number;
  /** 是否开启录屏（来自壳层已缓存的 settings/me 投影，免去新建面板时串行请求） */
  recordingEnabled?: boolean;
}

export type TerminalConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'exited' | 'error';

export interface TerminalStatusSnapshot {
  connectionState: TerminalConnectionState;
  shell: string;
  cwd?: string;
  cols: number;
  rows: number;
  recordingEnabled: boolean;
  recordingActive: boolean;
  reconnectAttempts: number;
  reconnectMaxAttempts: number;
  reconnectNextAt: number | null;
  reconnectDelayMs: number;
  message?: string;
}

type TerminalStatusListener = (snapshot: TerminalStatusSnapshot) => void;

const MAX_RECONNECT_ATTEMPTS = 8;
/** 拖拽分屏 / 缩放窗口期间防抖上报 PTY 尺寸，避免高频 SIGWINCH */
const WS_RESIZE_DEBOUNCE_MS = 80;
/** 非激活 Tab 或页面切到后台时的输出合批间隔（ms）：避免 rAF 暂停导致输出积压，同时大幅降低刷屏开销 */
const BG_OUTPUT_FLUSH_MS = 120;
/** 单次录屏事件数与字符总量上限，防止长会话持续刷屏撑爆标签页内存与上报负载 */
const RECORDING_MAX_EVENTS = 50_000;
const RECORDING_MAX_CHARS = 4 * 1024 * 1024;
/** 鼠标拖拽选字期间防抖写剪贴板，避免每移动一字符就调用一次 clipboard API */
const COPY_ON_SELECT_DEBOUNCE_MS = 150;

function statusSnapshotEquals(a: TerminalStatusSnapshot | null, b: TerminalStatusSnapshot): boolean {
  if (!a) return false;
  return (
    a.connectionState === b.connectionState &&
    a.shell === b.shell &&
    a.cwd === b.cwd &&
    a.cols === b.cols &&
    a.rows === b.rows &&
    a.recordingEnabled === b.recordingEnabled &&
    a.recordingActive === b.recordingActive &&
    a.reconnectAttempts === b.reconnectAttempts &&
    a.reconnectMaxAttempts === b.reconnectMaxAttempts &&
    a.reconnectNextAt === b.reconnectNextAt &&
    a.reconnectDelayMs === b.reconnectDelayMs &&
    a.message === b.message
  );
}

interface SessionState {
  term: Terminal;
  fitAddon: FitAddon;
  ws: WebSocket;
  searchAddon: SearchAddon;
  shell: string;
  cwd?: string;
  /** 服务端下发的权威会话标识；断线重连时携带 */
  serverSessionId?: string;
  /** OSC 7 追踪到的当前工作目录 */
  currentCwd?: string;
  /** 选中文字自动复制（xterm v6 无内置选项，手动监听）*/
  copyOnSelect: boolean;
  selectionCopyTimer: ReturnType<typeof setTimeout> | null;
  rendererType: 'canvas' | 'webgl';
  webglAddon: WebglAddon | null;
  container: HTMLDivElement;
  attachedParent: HTMLDivElement | null;
  active: boolean;
  resizeObserver: ResizeObserver | null;
  fitRafId: number | null;
  resizeSendTimer: ReturnType<typeof setTimeout> | null;
  lastSentSize: { cols: number; rows: number } | null;
  lastSnapshot: TerminalStatusSnapshot | null;
  pendingOutput: string[];
  outputFlushRafId: number | null;
  outputFlushTimer: ReturnType<typeof setTimeout> | null;
  recording: {
    startTime: number;
    events: [number, 'o' | 'i', string][];
    chars: number;
    truncated: boolean;
    cols: number;
    rows: number;
  } | null;
  /** 是否启用录屏（由系统配置 terminal_recording_enabled 决定） */
  recordingEnabled: boolean;
  connectionState: TerminalConnectionState;
  statusMessage?: string;
  /** 指数退退重连状态 */
  reconnect: {
    attempts: number;
    timer: ReturnType<typeof setTimeout> | null;
    nextAt: number | null;
    delayMs: number;
    /** true = 已被标记待销毁，不再重连 */
    stopped: boolean;
  };
}

/**
 * 构建终端 WebSocket 地址。
 *
 * `serverSessionId` 只在重连时携带：新建会话的标识由服务端生成并通过
 * `terminal:session` 下发，客户端无法自选，因此也无法凭 ID 抢占他人会话。
 */
function buildWsUrl(shell: string, cwd?: string, serverSessionId?: string): string {
  let wsBase = config.wsBaseUrl;
  if (!wsBase) {
    const base = config.apiBaseUrl || location.origin;
    wsBase = base.replace(/^http/, 'ws');
  }
  const cwdPart = cwd ? `&cwd=${encodeURIComponent(cwd)}` : '';
  const sessionPart = serverSessionId ? `&sessionId=${encodeURIComponent(serverSessionId)}` : '';
  return `${wsBase}/api/ws/terminal?shell=${encodeURIComponent(shell)}${cwdPart}${sessionPart}`;
}

/** access token 经 Sec-WebSocket-Protocol 子协议传递，不进 URL */
function openTerminalSocket(url: string): WebSocket {
  return new WebSocket(url, wsAuthProtocols(localStorage.getItem(TOKEN_KEY) ?? ''));
}

function parseOsc7Cwd(data: string): string | null {
  const match = /^file:\/\/[^/]*(\/[^?#]*)/.exec(data);
  if (!match) return null;

  const decoded = decodeURIComponent(match[1]);
  const windowsDrive = /^\/([A-Za-z]:)(\/.*)?$/.exec(decoded);
  if (windowsDrive) {
    return `${windowsDrive[1]}${windowsDrive[2] ?? ''}`.replace(/\//g, '\\');
  }
  if (decoded.startsWith('//')) {
    return decoded.replace(/\//g, '\\');
  }
  return decoded;
}

function syncWebglRenderer(session: SessionState): void {
  const shouldEnable = session.rendererType === 'webgl' && session.active && session.attachedParent !== null;
  if (shouldEnable) {
    if (session.webglAddon) return;
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        try {
          addon.dispose();
        } catch {
          /* ignore */
        }
        if (session.webglAddon === addon) session.webglAddon = null;
      });
      session.term.loadAddon(addon);
      session.webglAddon = addon;
    } catch {
      // Keep xterm's default canvas renderer when WebGL is unavailable.
    }
  } else if (session.webglAddon) {
    const addon = session.webglAddon;
    session.webglAddon = null;
    try {
      addon.dispose();
    } catch {
      /* ignore */
    }
  }
}

function flushPendingOutput(session: SessionState): void {
  if (session.outputFlushRafId !== null) {
    cancelAnimationFrame(session.outputFlushRafId);
    session.outputFlushRafId = null;
  }
  if (session.outputFlushTimer !== null) {
    clearTimeout(session.outputFlushTimer);
    session.outputFlushTimer = null;
  }
  if (session.pendingOutput.length === 0) return;
  const chunk = session.pendingOutput.length === 1 ? session.pendingOutput[0] : session.pendingOutput.join('');
  session.pendingOutput.length = 0;
  session.term.write(chunk);
}

function scheduleOutputFlush(session: SessionState): void {
  if (session.outputFlushRafId !== null || session.outputFlushTimer !== null) return;
  if (session.active && document.visibilityState === 'visible') {
    session.outputFlushRafId = requestAnimationFrame(() => {
      session.outputFlushRafId = null;
      flushPendingOutput(session);
    });
  } else {
    session.outputFlushTimer = setTimeout(() => {
      session.outputFlushTimer = null;
      flushPendingOutput(session);
    }, BG_OUTPUT_FLUSH_MS);
  }
}

class TerminalSessionStore {
  /** 键为前端面板句柄（paneId），与服务端会话标识无关 */
  private readonly sessions = new Map<string, SessionState>();
  private readonly cwdCallbacks = new Map<string, (cwd: string) => void>();
  /** 服务端下发会话标识时的回调，用于把标识持久化进布局以便刷新后重连 */
  private readonly sessionIdCallbacks = new Map<string, (serverSessionId: string) => void>();
  private readonly statusListeners = new Map<string, Set<TerminalStatusListener>>();
  private readonly pendingDestroy = new Set<string>();
  private hiddenRoot: HTMLDivElement | null = null;

  private appendRecordingEvent(sessionId: string, session: SessionState, type: 'i' | 'o', data: string): void {
    const rec = session.recording;
    if (!rec || rec.truncated) return;
    if (rec.events.length >= RECORDING_MAX_EVENTS || rec.chars + data.length > RECORDING_MAX_CHARS) {
      rec.truncated = true;
      rec.events.push([
        (Date.now() - rec.startTime) / 1000,
        'o',
        '\r\n\x1b[33m[录屏已达缓冲上限，后续输出不再记录]\x1b[0m\r\n',
      ]);
      this.notifyStatus(sessionId);
      return;
    }
    rec.events.push([(Date.now() - rec.startTime) / 1000, type, data]);
    rec.chars += data.length;
  }

  private snapshot(session: SessionState): TerminalStatusSnapshot {
    return {
      connectionState: session.connectionState,
      shell: session.shell,
      cwd: session.currentCwd ?? session.cwd,
      cols: session.term.cols,
      rows: session.term.rows,
      recordingEnabled: session.recordingEnabled,
      recordingActive: !!session.recording && !session.recording.truncated,
      reconnectAttempts: session.reconnect.attempts,
      reconnectMaxAttempts: MAX_RECONNECT_ATTEMPTS,
      reconnectNextAt: session.reconnect.nextAt,
      reconnectDelayMs: session.reconnect.delayMs,
      message: session.statusMessage,
    };
  }

  private notifyStatus(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const listeners = this.statusListeners.get(sessionId);
    if (!listeners || listeners.size === 0) return;
    const snapshot = this.snapshot(session);
    if (statusSnapshotEquals(session.lastSnapshot, snapshot)) return;
    session.lastSnapshot = snapshot;
    listeners.forEach((listener) => listener(snapshot));
  }

  private scheduleFit(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || !session.active || !session.attachedParent) return;
    if (session.fitRafId !== null) return;
    session.fitRafId = requestAnimationFrame(() => {
      session.fitRafId = null;
      const parent = session.attachedParent;
      if (!session.active || !parent || parent.clientWidth === 0 || parent.clientHeight === 0) return;
      try {
        session.fitAddon.fit();
      } catch {
        /* 面板卸载瞬间忽略 */
      }
      this.notifyStatus(sessionId);
    });
  }

  private sendResizeToServer(session: SessionState, cols: number, rows: number, immediate = false): void {
    if (session.resizeSendTimer !== null) {
      clearTimeout(session.resizeSendTimer);
      session.resizeSendTimer = null;
    }
    const flush = () => {
      session.resizeSendTimer = null;
      const currentWs = session.ws;
      if (currentWs.readyState !== WebSocket.OPEN) return;
      if (session.lastSentSize && session.lastSentSize.cols === cols && session.lastSentSize.rows === rows) return;
      session.lastSentSize = { cols, rows };
      currentWs.send(JSON.stringify({ type: 'terminal:resize', cols, rows }));
    };
    if (immediate) flush();
    else session.resizeSendTimer = setTimeout(flush, WS_RESIZE_DEBOUNCE_MS);
  }

  private updateCwd(sessionId: string, session: SessionState, cwd: string): void {
    session.currentCwd = cwd;
    this.cwdCallbacks.get(sessionId)?.(cwd);
    this.notifyStatus(sessionId);
  }

  getStatus(sessionId: string): TerminalStatusSnapshot | null {
    const session = this.sessions.get(sessionId);
    return session ? this.snapshot(session) : null;
  }

  subscribeStatus(sessionId: string, listener: TerminalStatusListener): () => void {
    const listeners = this.statusListeners.get(sessionId) ?? new Set<TerminalStatusListener>();
    listeners.add(listener);
    this.statusListeners.set(sessionId, listeners);
    const current = this.getStatus(sessionId);
    if (current) listener(current);
    return () => {
      const currentListeners = this.statusListeners.get(sessionId);
      currentListeners?.delete(listener);
      if (currentListeners?.size === 0) this.statusListeners.delete(sessionId);
    };
  }

  private getHiddenRoot(): HTMLDivElement {
    if (!this.hiddenRoot) {
      this.hiddenRoot = document.createElement('div');
      this.hiddenRoot.style.cssText =
        'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;visibility:hidden;pointer-events:none;';
      document.body.appendChild(this.hiddenRoot);
    }
    return this.hiddenRoot;
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** 创建新 session（xterm + WebSocket），同步启动不等待网络，初始挂载到隐藏根 */
  create(sessionId: string, options: SessionCreateOptions): void {
    if (this.sessions.has(sessionId)) return;

    const recordingEnabled = options.recordingEnabled ?? false;

    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;';
    this.getHiddenRoot().appendChild(container);

    const term = new Terminal({
      theme: toXtermTheme(options.theme),
      fontFamily: options.fontFamily,
      fontSize: options.fontSize,
      lineHeight: options.lineHeight,
      cursorBlink: options.cursorBlink ?? true,
      cursorStyle: options.cursorStyle ?? 'block',
      scrollback: options.scrollback ?? 5000,
      fastScrollSensitivity: options.fastScrollSensitivity ?? 5,
      letterSpacing: options.letterSpacing ?? 0,
      fontWeight: (options.fontWeight ?? 'normal') as ITerminalOptions['fontWeight'],
      rightClickSelectsWord: options.rightClickSelectsWord ?? false,
      minimumContrastRatio: options.minimumContrastRatio ?? 1,
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(container);

    const ws = openTerminalSocket(buildWsUrl(options.shell, options.cwd, options.serverSessionId));
    const { shell, cwd } = options;

    const session: SessionState = {
      term,
      fitAddon,
      searchAddon,
      ws,
      shell,
      cwd,
      serverSessionId: options.serverSessionId,
      rendererType: options.rendererType ?? 'canvas',
      webglAddon: null,
      container,
      attachedParent: null,
      active: true,
      resizeObserver: null,
      fitRafId: null,
      resizeSendTimer: null,
      lastSentSize: null,
      lastSnapshot: null,
      pendingOutput: [],
      outputFlushRafId: null,
      outputFlushTimer: null,
      recording: null,
      recordingEnabled,
      copyOnSelect: options.copyOnSelect ?? true,
      selectionCopyTimer: null,
      connectionState: 'connecting',
      reconnect: { attempts: 0, timer: null, nextAt: null, delayMs: 0, stopped: false },
    };
    this.sessions.set(sessionId, session);
    this.notifyStatus(sessionId);

    // 选中自动复制（xterm v6 已移除 copyOnSelection 选项，改用防抖监听，避免拖拽选字逐字写剪贴板）
    term.onSelectionChange(() => {
      if (session.selectionCopyTimer !== null) {
        clearTimeout(session.selectionCopyTimer);
        session.selectionCopyTimer = null;
      }
      if (!session.copyOnSelect) return;
      session.selectionCopyTimer = setTimeout(() => {
        session.selectionCopyTimer = null;
        if (!session.copyOnSelect) return;
        const text = term.getSelection();
        if (text) void copyText(text);
      }, COPY_ON_SELECT_DEBOUNCE_MS);
    });

    // OSC 7：Shell 报告当前工作目录（需 Shell 配置，如 bash/zsh PROMPT_COMMAND）
    term.parser.registerOscHandler(7, (data: string) => {
      try {
        const newCwd = parseOsc7Cwd(data);
        if (newCwd) this.updateCwd(sessionId, session, newCwd);
      } catch {
        /* ignore */
      }
      return true;
    });

    this.setupWsHandlers(sessionId, ws, session, shell);

    // term.onData / term.onResize 使用 session.ws（每次重连后更新），保证重连后输入仍发送
    term.onData((data) => {
      const currentWs = session.ws;
      if (currentWs.readyState === WebSocket.OPEN) {
        this.appendRecordingEvent(sessionId, session, 'i', data);
        currentWs.send(JSON.stringify({ type: 'terminal:input', data }));
      }
    });

    term.onResize(({ cols, rows }) => {
      this.sendResizeToServer(session, cols, rows);
      this.notifyStatus(sessionId);
    });
  }

  /**
   * 为 WebSocket 设置事件处理器（初始化和重连时复用）。
   */
  private setupWsHandlers(sessionId: string, ws: WebSocket, session: SessionState, shell: string): void {
    const { term } = session;

    ws.onopen = () => {
      // 重连成功时重置计数
      session.reconnect.attempts = 0;
      session.reconnect.nextAt = null;
      session.reconnect.delayMs = 0;
      session.connectionState = 'connected';
      session.statusMessage = undefined;
      session.lastSentSize = null;
      const { cols, rows } = term;
      this.sendResizeToServer(session, cols, rows, true);
      // 仅在系统配置启用录屏时初始化录制状态
      if (session.recordingEnabled && !session.recording) {
        session.recording = { startTime: Date.now(), events: [], chars: 0, truncated: false, cols, rows };
      }
      this.notifyStatus(sessionId);
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data as string) as {
          type: string;
          data?: string;
          cwd?: string;
          message?: string;
          sessionId?: string;
        };
        if (msg.type === 'terminal:session' && msg.sessionId) {
          // 服务端下发权威会话标识：记下来用于断线重连与刷新恢复
          session.serverSessionId = msg.sessionId;
          this.sessionIdCallbacks.get(sessionId)?.(msg.sessionId);
        } else if (msg.type === 'terminal:reconnected') {
          session.connectionState = 'connected';
          session.statusMessage = undefined;
          this.notifyStatus(sessionId);
        } else if (msg.type === 'terminal:cwd' && msg.cwd) {
          this.updateCwd(sessionId, session, msg.cwd);
        } else if (msg.type === 'terminal:output' && msg.data) {
          this.appendRecordingEvent(sessionId, session, 'o', msg.data);
          session.pendingOutput.push(msg.data);
          scheduleOutputFlush(session);
        } else if (msg.type === 'terminal:exit') {
          flushPendingOutput(session);
          session.connectionState = 'exited';
          session.statusMessage = '进程已退出';
          this.notifyStatus(sessionId);
          term.write('\r\n\x1b[33m[进程已退出]\x1b[0m\r\n');
        } else if (msg.type === 'terminal:error' && msg.message) {
          flushPendingOutput(session);
          session.connectionState = 'error';
          session.statusMessage = msg.message;
          this.notifyStatus(sessionId);
          term.write(`\r\n\x1b[31m[错误] ${msg.message}\x1b[0m\r\n`);
        }
      } catch {
        /* ignore parse errors */
      }
    };

    ws.onerror = () => {
      session.connectionState = 'error';
      session.statusMessage = '连接异常';
      this.notifyStatus(sessionId);
      // onerror 之后通常会触发 onclose，重连逻辑在 onclose 中统一处理
    };

    ws.onclose = (evt) => {
      const rec = session.recording;
      if (rec && rec.events.length > 0) {
        const duration = (Date.now() - rec.startTime) / 1000;
        void api(
          terminalRecordingContract.create,
          {
            body: {
              title: `${shell || 'terminal'} 录屏 - ${formatDateTime(Date.now())}`,
              shell: shell || null,
              cols: rec.cols,
              rows: rec.rows,
              duration,
              events: rec.events,
            },
          },
          { silent: true },
        ).catch(() => undefined);
        session.recording = null;
        this.notifyStatus(sessionId);
      }

      if (evt.code === 4001) {
        term.write('\r\n\x1b[31m[认证失败，请重新登录]\x1b[0m\r\n');
        session.connectionState = 'error';
        session.statusMessage = '认证失败，请重新登录';
        session.reconnect.stopped = true;
        this.notifyStatus(sessionId);
      } else if (evt.code === 4003) {
        term.write('\r\n\x1b[31m[无权限访问终端]\x1b[0m\r\n');
        session.connectionState = 'error';
        session.statusMessage = '无权限访问终端';
        session.reconnect.stopped = true;
        this.notifyStatus(sessionId);
      } else if (evt.code === 4004) {
        // 目标会话已在服务端结束（空闲回收 / 服务重启 / 被管理员终止）：
        // 清除标识后按新会话重连，否则面板会永久停在"会话已结束"，只能手动关掉重开。
        session.serverSessionId = undefined;
        term.write('\r\n\x1b[33m[原会话已结束，正在开启新会话]\x1b[0m\r\n');
        session.reconnect.attempts = 0;
        this.scheduleReconnect(sessionId);
      } else if (evt.code === 4008) {
        term.write('\r\n\x1b[33m[已达终端会话数量上限]\x1b[0m\r\n');
        session.connectionState = 'error';
        session.statusMessage = '已达会话数量上限';
        session.reconnect.stopped = true;
        this.notifyStatus(sessionId);
      } else if (evt.code === 1000) {
        // 正常关闭（进程退出 / 明确关闭），不重连
        session.connectionState = 'exited';
        session.statusMessage = '会话已结束';
        this.notifyStatus(sessionId);
      } else if (!session.reconnect.stopped) {
        // 意外断线：指数退避重连
        this.scheduleReconnect(sessionId);
      } else {
        session.connectionState = 'disconnected';
        session.statusMessage = '连接已断开';
        this.notifyStatus(sessionId);
      }
    };
  }

  /** 安排下一次重连（指数退避，最大 30 s） */
  private scheduleReconnect(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.reconnect.stopped) return;

    if (session.reconnect.attempts >= MAX_RECONNECT_ATTEMPTS) {
      session.connectionState = 'disconnected';
      session.statusMessage = '已达最大重连次数';
      session.reconnect.nextAt = null;
      session.reconnect.delayMs = 0;
      this.notifyStatus(sessionId);
      return;
    }

    const delay = Math.min(1000 * Math.pow(2, session.reconnect.attempts), 30_000);
    session.reconnect.attempts++;
    session.reconnect.nextAt = Date.now() + delay;
    session.reconnect.delayMs = delay;
    session.connectionState = 'reconnecting';
    session.statusMessage = '连接已断开，等待自动重连';
    this.notifyStatus(sessionId);

    session.reconnect.timer = setTimeout(() => {
      session.reconnect.timer = null;
      const s = this.sessions.get(sessionId);
      if (!s || s.reconnect.stopped) return;

      s.reconnect.nextAt = null;
      s.reconnect.delayMs = 0;
      s.connectionState = 'reconnecting';
      s.statusMessage = '正在重新连接';
      this.notifyStatus(sessionId);
      const newWs = openTerminalSocket(buildWsUrl(s.shell, s.cwd, s.serverSessionId));
      s.ws = newWs;
      this.setupWsHandlers(sessionId, newWs, s, s.shell);
    }, delay);
  }

  /**
   * 将 session 的 xterm 容器挂载到 React 管理的 div 内，
   * 并设置 ResizeObserver 监听尺寸变化以按帧合并自动 fit。
   */
  attach(sessionId: string, parent: HTMLDivElement, active = true): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.attachedParent = parent;
    session.active = active;
    // DOM appendChild 自动将容器从当前父节点移入新父节点
    parent.appendChild(session.container);
    syncWebglRenderer(session);
    if (active) flushPendingOutput(session);

    // 重新绑定 ResizeObserver 到新父节点：按帧合并，隐藏或零尺寸时跳过
    session.resizeObserver?.disconnect();
    session.resizeObserver = new ResizeObserver(([entry]) => {
      if (!session.active) return;
      if (entry && (entry.contentRect.width === 0 || entry.contentRect.height === 0)) return;
      this.scheduleFit(sessionId);
    });
    session.resizeObserver.observe(parent);

    if (active) this.scheduleFit(sessionId);
  }

  /** 更新所属 Tab 激活态：切走释放 WebGL 与待执行 fit，切回重建 WebGL、立即刷出缓冲输出并补 fit */
  setActive(sessionId: string, active: boolean): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.active === active) return;
    session.active = active;
    syncWebglRenderer(session);
    if (active) {
      flushPendingOutput(session);
      this.scheduleFit(sessionId);
    } else if (session.fitRafId !== null) {
      cancelAnimationFrame(session.fitRafId);
      session.fitRafId = null;
    }
  }

  /**
   * 将 xterm 容器从 React div 移回隐藏根，保持 WebSocket 不断线。
   * 若已被标记为待销毁，则执行销毁。
   */
  detach(sessionId: string): void {
    if (this.pendingDestroy.has(sessionId)) {
      this.destroy(sessionId);
      return;
    }
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.attachedParent = null;
    syncWebglRenderer(session);
    if (session.fitRafId !== null) {
      cancelAnimationFrame(session.fitRafId);
      session.fitRafId = null;
    }
    session.resizeObserver?.disconnect();
    session.resizeObserver = null;
    this.getHiddenRoot().appendChild(session.container);
  }

  /** 标记 session 待销毁（在 TerminalTab 下次 detach 时执行） */
  markForDestruction(sessionId: string): void {
    if (this.sessions.has(sessionId)) {
      // 立即停止重连
      const session = this.sessions.get(sessionId);
      if (session) {
        session.reconnect.stopped = true;
        if (session.reconnect.timer !== null) {
          clearTimeout(session.reconnect.timer);
          session.reconnect.timer = null;
        }
        session.reconnect.nextAt = null;
        session.reconnect.delayMs = 0;
        session.connectionState = 'disconnected';
        session.statusMessage = '会话正在关闭';
        this.notifyStatus(sessionId);
      }
      this.pendingDestroy.add(sessionId);
    }
  }

  /** 立即销毁 session（通知服务端关闭 PTY、释放 xterm DOM） */
  destroy(sessionId: string): void {
    this.pendingDestroy.delete(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.reconnect.stopped = true;
    if (session.reconnect.timer !== null) {
      clearTimeout(session.reconnect.timer);
      session.reconnect.timer = null;
    }
    if (session.fitRafId !== null) {
      cancelAnimationFrame(session.fitRafId);
      session.fitRafId = null;
    }
    if (session.resizeSendTimer !== null) {
      clearTimeout(session.resizeSendTimer);
      session.resizeSendTimer = null;
    }
    if (session.outputFlushRafId !== null) {
      cancelAnimationFrame(session.outputFlushRafId);
      session.outputFlushRafId = null;
    }
    if (session.outputFlushTimer !== null) {
      clearTimeout(session.outputFlushTimer);
      session.outputFlushTimer = null;
    }
    if (session.selectionCopyTimer !== null) {
      clearTimeout(session.selectionCopyTimer);
      session.selectionCopyTimer = null;
    }
    session.pendingOutput.length = 0;
    session.attachedParent = null;
    syncWebglRenderer(session);
    session.resizeObserver?.disconnect();
    // 通知服务端明确关闭 PTY（保活 5 min 后由服务端自动销毁的预防措施）
    if (session.ws.readyState === WebSocket.OPEN) {
      try {
        session.ws.send(JSON.stringify({ type: 'terminal:close' }));
      } catch {
        /* ignore */
      }
    }
    session.connectionState = 'disconnected';
    session.statusMessage = '会话已关闭';
    this.notifyStatus(sessionId);
    session.ws.close(1000);
    session.term.dispose();
    session.container.remove();
    this.sessions.delete(sessionId);
  }

  /** 当运行时设置投影晚于会话创建到达时补同步录屏开关 */
  setRecordingEnabled(sessionId: string, enabled: boolean): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.recordingEnabled === enabled) return;
    session.recordingEnabled = enabled;
    if (enabled && session.connectionState === 'connected' && !session.recording) {
      session.recording = {
        startTime: Date.now(),
        events: [],
        chars: 0,
        truncated: false,
        cols: session.term.cols,
        rows: session.term.rows,
      };
    }
    this.notifyStatus(sessionId);
  }

  /** 触发合帧 fit（用于状态栏显隐等局部布局变化） */
  refit(sessionId: string): void {
    this.scheduleFit(sessionId);
  }

  /** 更新终端外观选项，不重建 WebSocket；仅字号/字体/行高等几何属性变更时才触发 fit */
  updateOptions(
    sessionId: string,
    opts: {
      theme?: TerminalThemeDef;
      fontSize?: number;
      fontFamily?: string;
      lineHeight?: number;
      scrollback?: number;
      cursorStyle?: 'block' | 'underline' | 'bar';
      cursorBlink?: boolean;
      copyOnSelect?: boolean;
      fastScrollSensitivity?: number;
      letterSpacing?: number;
      fontWeight?: string;
      rightClickSelectsWord?: boolean;
      minimumContrastRatio?: number;
    },
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    let geometryChanged = false;
    if (opts.theme !== undefined) session.term.options.theme = toXtermTheme(opts.theme);
    if (opts.fontSize !== undefined && session.term.options.fontSize !== opts.fontSize) {
      session.term.options.fontSize = opts.fontSize;
      geometryChanged = true;
    }
    if (opts.fontFamily !== undefined && session.term.options.fontFamily !== opts.fontFamily) {
      session.term.options.fontFamily = opts.fontFamily;
      geometryChanged = true;
    }
    if (opts.lineHeight !== undefined && session.term.options.lineHeight !== opts.lineHeight) {
      session.term.options.lineHeight = opts.lineHeight;
      geometryChanged = true;
    }
    if (opts.scrollback !== undefined) session.term.options.scrollback = opts.scrollback;
    if (opts.cursorStyle !== undefined) session.term.options.cursorStyle = opts.cursorStyle;
    if (opts.cursorBlink !== undefined) session.term.options.cursorBlink = opts.cursorBlink;
    if (opts.copyOnSelect !== undefined) {
      session.copyOnSelect = opts.copyOnSelect;
      if (!opts.copyOnSelect && session.selectionCopyTimer !== null) {
        clearTimeout(session.selectionCopyTimer);
        session.selectionCopyTimer = null;
      }
    }
    if (opts.fastScrollSensitivity !== undefined)
      session.term.options.fastScrollSensitivity = opts.fastScrollSensitivity;
    if (opts.letterSpacing !== undefined && session.term.options.letterSpacing !== opts.letterSpacing) {
      session.term.options.letterSpacing = opts.letterSpacing;
      geometryChanged = true;
    }
    if (opts.fontWeight !== undefined && session.term.options.fontWeight !== opts.fontWeight) {
      session.term.options.fontWeight = opts.fontWeight as ITerminalOptions['fontWeight'];
      geometryChanged = true;
    }
    if (opts.rightClickSelectsWord !== undefined)
      session.term.options.rightClickSelectsWord = opts.rightClickSelectsWord;
    if (opts.minimumContrastRatio !== undefined) session.term.options.minimumContrastRatio = opts.minimumContrastRatio;
    if (geometryChanged) this.scheduleFit(sessionId);
  }

  // ── 搜索 ──────────────────────────────────────────────────────────────────

  /** 向下查找下一个匹配项 */
  findNext(
    sessionId: string,
    text: string,
    opts?: { caseSensitive?: boolean; regex?: boolean; wholeWord?: boolean },
  ): boolean {
    return this.sessions.get(sessionId)?.searchAddon.findNext(text, opts) ?? false;
  }

  /** 向上查找上一个匹配项 */
  findPrevious(
    sessionId: string,
    text: string,
    opts?: { caseSensitive?: boolean; regex?: boolean; wholeWord?: boolean },
  ): boolean {
    return this.sessions.get(sessionId)?.searchAddon.findPrevious(text, opts) ?? false;
  }

  /** 清除搜索高亮 */
  clearSearch(sessionId: string): void {
    this.sessions.get(sessionId)?.searchAddon.clearDecorations();
  }

  // ── 右键菜单操作 ──────────────────────────────────────────────────────────

  getSelection(sessionId: string): string {
    return this.sessions.get(sessionId)?.term.getSelection() ?? '';
  }

  /** 把文本作为粘贴内容送入终端（剪贴板读取由调用方负责，见 @/utils/clipboard） */
  paste(sessionId: string, text: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.term.paste(text);
    session.term.focus();
  }

  /** 向终端进程注入输入（等价于用户键入；数据库终端快捷命令使用） */
  sendInput(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) return;
    this.appendRecordingEvent(sessionId, session, 'i', data);
    session.ws.send(JSON.stringify({ type: 'terminal:input', data }));
    session.term.focus();
  }

  selectAll(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.term.selectAll();
    session.term.focus();
  }

  /** 清空终端显示内容 */
  clear(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.term.clear();
    session.term.focus();
  }

  focus(sessionId: string): void {
    this.sessions.get(sessionId)?.term.focus();
  }

  // ── CWD (OSC 7) ───────────────────────────────────────────────────────────

  /** 获取通过 OSC 7 追踪到的当前工作目录 */
  getCwd(sessionId: string): string | undefined {
    const session = this.sessions.get(sessionId);
    return session?.currentCwd ?? session?.cwd;
  }

  /** 注册 CWD 变化回调（每次 OSC 7 触发时调用） */
  onCwdChange(sessionId: string, cb: (cwd: string) => void): void {
    this.cwdCallbacks.set(sessionId, cb);
  }

  /** 取消 CWD 变化回调 */
  offCwdChange(sessionId: string): void {
    this.cwdCallbacks.delete(sessionId);
  }

  // ── 服务端会话标识 ────────────────────────────────────────────────────────

  /**
   * 注册「服务端下发会话标识」回调。
   * 标识需被持久化进布局，刷新后才能重连到同一个存活进程。
   */
  onSessionIdAssigned(sessionId: string, cb: (serverSessionId: string) => void): void {
    this.sessionIdCallbacks.set(sessionId, cb);
    // 会话可能在组件挂载前就已收到标识，补发一次避免丢失
    const current = this.sessions.get(sessionId)?.serverSessionId;
    if (current) cb(current);
  }

  offSessionIdAssigned(sessionId: string): void {
    this.sessionIdCallbacks.delete(sessionId);
  }

  /**
   * 注册自定义按键事件处理器（在 xterm 处理前拦截）。
   * handler 返回 false → xterm 不处理该按键；返回 true → 正常处理。
   */
  attachCustomKeyEventHandler(sessionId: string, handler: (event: KeyboardEvent) => boolean): void {
    this.sessions.get(sessionId)?.term.attachCustomKeyEventHandler(handler);
  }
}

export const terminalSessionStore = new TerminalSessionStore();
