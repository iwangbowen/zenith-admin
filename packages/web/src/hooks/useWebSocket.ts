import { useEffect, useRef, useCallback, useState } from 'react';
import { TOKEN_KEY } from '@zenith/shared/core';
import { wsAuthProtocols, type WsMessage } from '@zenith/shared/platform';
import { config } from '@/config';

type MessageHandler = (message: WsMessage) => void;
type StatusListener = (connected: boolean) => void;

/** Demo 模式无实时后端：跳过 WebSocket，避免反复连接/断开触发“已恢复”提示 */
const IS_DEMO = import.meta.env.VITE_DEMO_MODE === 'true';

const MAX_RECONNECT_DELAY = 30_000;
const BASE_RECONNECT_DELAY = 1_000;
/** 重连退避的随机抖动幅度（±50%）：服务重启 / 网络抖动时全体客户端不会在同一秒同时重连，摊平 WS 与补拉请求的尖峰 */
const RECONNECT_JITTER = 0.5;
/** 心跳间隔（毫秒）：每 25s 发一次 ping */
const HEARTBEAT_INTERVAL = 25_000;
/** 等待 pong 超时（毫秒）：超时则认为连接已断，主动关闭并重连 */
const PONG_TIMEOUT = 5_000;

const listeners = new Set<MessageHandler>();
const statusListeners = new Set<StatusListener>();

let sharedSocket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let pongTimeoutTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectRetries = 0;
let manuallyClosed = false;
let isConnectedState = false;

function clearReconnectTimer() {
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
}

function clearHeartbeat() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = undefined;
  clearTimeout(pongTimeoutTimer);
  pongTimeoutTimer = undefined;
}

function notifyStatus(connected: boolean) {
  isConnectedState = connected;
  for (const listener of statusListeners) {
    listener(connected);
  }
}

function scheduleReconnect() {
  if (reconnectTimer || manuallyClosed || listeners.size === 0) return;
  const baseDelay = Math.min(BASE_RECONNECT_DELAY * 2 ** reconnectRetries, MAX_RECONNECT_DELAY);
  const delay = Math.round(baseDelay * (1 + RECONNECT_JITTER * (2 * Math.random() - 1)));
  reconnectRetries += 1;
  reconnectTimer = setTimeout(() => connectSharedSocket(), delay);
}

/** access token 不进 URL（会落代理 / 访问日志），改经 Sec-WebSocket-Protocol 子协议传递 */
function buildWebSocketTarget(): { url: string; protocols: string[] } | null {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return null;

  let wsBase = config.wsBaseUrl;
  if (!wsBase) {
    const base = config.apiBaseUrl || globalThis.location.origin;
    wsBase = base.replace(/^http/, 'ws');
  }

  return { url: `${wsBase}/api/ws`, protocols: wsAuthProtocols(token) };
}

/**
 * 可靠投递已处理游标（② Phase 3）：按 access token 载荷里的 userId 分键存 localStorage，
 * 重连 hello 时上报游标，服务端补投该用户未 ack 的行；ack 后推进游标。
 * 不能用 token 前 N 位做键：HS256 JWT 头部固定，所有 token 前缀相同，换用户登录会复用旧游标，
 * 把新用户 id 更小的未 ack 行永久跳过。同一用户刷新 token 后游标延续，已 ack 行服务端已删，
 * 不会因游标延续而重复补投。
 */
const WS_ACK_KEY_PREFIX = 'zenith:ws:lastAcked:';
/** 服务端单次 hello 补投上限（与 ws-outbox 的 WS_REPLAY_LIMIT 对齐）：满一页自动续拉 */
const REPLAY_PAGE_SIZE = 200;

/** 从 JWT 载荷取 userId（不校验签名，仅用于 localStorage 分键） */
function tokenUserId(): string | null {
  try {
    const payload = localStorage.getItem(TOKEN_KEY)?.split('.')[1];
    if (!payload) return null;
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=')), (ch) =>
      ch.charCodeAt(0),
    );
    const userId = (JSON.parse(new TextDecoder().decode(bytes)) as { userId?: unknown }).userId;
    return typeof userId === 'number' || typeof userId === 'string' ? String(userId) : null;
  } catch {
    return null;
  }
}

function ackStorageKey(): string {
  return WS_ACK_KEY_PREFIX + (tokenUserId() ?? 'anonymous');
}
function readLastAckedId(): number {
  try {
    return Number(localStorage.getItem(ackStorageKey())) || 0;
  } catch {
    return 0;
  }
}
function rememberAckedId(id: number): void {
  try {
    if (id > readLastAckedId()) localStorage.setItem(ackStorageKey(), String(id));
  } catch {
    /* 存储不可用时游标退化为每次全量补投，服务端删行后自然收敛 */
  }
}

function notifyListeners(message: WsMessage) {
  if (message.type === 'maintenance:changed') globalThis.dispatchEvent(new Event('maintenance:enabled'));
  for (const listener of listeners) {
    listener(message);
  }
}

function connectSharedSocket() {
  if (IS_DEMO) return;
  if (sharedSocket?.readyState === WebSocket.OPEN || sharedSocket?.readyState === WebSocket.CONNECTING) {
    return;
  }

  const target = buildWebSocketTarget();
  if (!target) return;

  manuallyClosed = false;
  clearReconnectTimer();

  const ws = new WebSocket(target.url, target.protocols);
  sharedSocket = ws;

  // 补投分页状态：本页起始游标 / 本页失败前已成功处理到的 id / 已收到的补投帧数。
  // >REPLAY_PAGE_SIZE 条积压时每满一页自动再发 hello 续拉；游标没有前进（处理器持续失败）则停止，
  // 避免同一条毒消息在「补投 → 失败 → 再补投」之间死循环。
  let helloCursor = 0;
  let replayCursor = 0;
  let replayedFrames = 0;
  let replayStalled = false;
  /** 本连接出现过分发失败：冻结持久化游标，重连从页首重放，失败帧不会被之后更高的 ack 跳过 */
  let cursorFrozen = false;
  const sendHello = () => {
    helloCursor = replayCursor;
    replayedFrames = 0;
    replayStalled = false;
    try {
      ws.send(JSON.stringify({ type: 'hello', lastAckedId: helloCursor }));
    } catch {
      /* 发送失败由下一次重连补投 */
    }
  };
  /** 统计补投帧并在一页收满时续拉；页面内有失败但游标有前进时也从失败处继续，全失败则停下等重连 */
  const finishReplayFrame = (frame: { id: number; replay?: boolean }, delivered: boolean) => {
    if (frame.replay !== true) return;
    replayedFrames += 1;
    if (delivered && !replayStalled) replayCursor = Math.max(replayCursor, frame.id);
    if (replayedFrames < REPLAY_PAGE_SIZE) return;
    if (replayCursor > helloCursor) sendHello();
    else replayedFrames = 0;
  };

  ws.onopen = () => {
    if (sharedSocket !== ws) return;
    reconnectRetries = 0;
    notifyStatus(true);
    // 可靠投递补投：上报已处理游标，服务端把未 ack 的 business 消息按序重放（at-least-once）
    replayCursor = readLastAckedId();
    sendHello();
    // 启动心跳：定时发 ping，等待服务端 pong
    heartbeatTimer = setInterval(() => {
      if (sharedSocket?.readyState !== WebSocket.OPEN) return;
      try {
        sharedSocket.send(JSON.stringify({ type: 'ping' }));
      } catch {
        return;
      }
      // 如果 5s 内未收到 pong，认为连接已死，主动断开触发重连
      pongTimeoutTimer = setTimeout(() => {
        if (sharedSocket === ws) {
          sharedSocket = null;
          notifyStatus(false);
        }
        clearHeartbeat();
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        scheduleReconnect();
      }, PONG_TIMEOUT);
    }, HEARTBEAT_INTERVAL);
  };

  ws.onmessage = (event) => {
    try {
      const raw = JSON.parse(event.data) as { type: string };
      // 心跳 pong：清除超时计时器，不广播给业务监听器
      if (raw?.type === 'pong') {
        clearTimeout(pongTimeoutTimer);
        pongTimeoutTimer = undefined;
        return;
      }
      // 可靠投递帧：解包后按原帧分发，处理成功才推进游标并回 ack（服务端删行）。
      // at-least-once：处理器抛错时不 ack，未 ack 行留待重连 hello 补投；各业务处理器按业务键去重。
      if (raw?.type === '__reliable') {
        const frame = raw as unknown as { id: number; message: WsMessage; replay?: boolean };
        try {
          notifyListeners(frame.message);
        } catch {
          // 冻结持久化游标并回退到本页起点：已 ack 行服务端已删，重连补投只会取回未 ack 行，
          // 失败帧不会因为之后更高的 ack 推进游标而被永久跳过（at-least-once）。
          cursorFrozen = true;
          if (frame.replay === true) replayStalled = true;
          try {
            localStorage.setItem(ackStorageKey(), String(helloCursor));
          } catch {
            /* 存储不可用时退化为全量补投 */
          }
          finishReplayFrame(frame, false);
          return;
        }
        if (!cursorFrozen) rememberAckedId(frame.id);
        try {
          ws.send(JSON.stringify({ type: '__ack', id: frame.id }));
        } catch {
          /* ack 失败靠重连补投兜底 */
        }
        finishReplayFrame(frame, true);
        return;
      }
      const msg = raw as WsMessage;
      notifyListeners(msg);
    } catch {
      /* ignore malformed messages */
    }
  };

  ws.onclose = (event) => {
    if (sharedSocket === ws) {
      sharedSocket = null;
      notifyStatus(false);
    }
    clearHeartbeat();

    if (manuallyClosed || event.code === 1000 || listeners.size === 0) {
      return;
    }

    scheduleReconnect();
  };
}

function disconnectSharedSocket() {
  manuallyClosed = true;
  clearReconnectTimer();
  clearHeartbeat();

  if (sharedSocket) {
    const ws = sharedSocket;
    sharedSocket = null;
    notifyStatus(false);
    ws.close(1000, 'logout');
  }
}

export function sendWsMessage(msg: WsMessage) {
  if (sharedSocket?.readyState === WebSocket.OPEN) {
    sharedSocket.send(JSON.stringify(msg));
  }
}

/**
 * 订阅连接状态变化（`true` = 已连接），返回取消订阅函数。
 * 供断线重连后补拉推送驱动的缓存（未读数 / 铃铛列表）——可靠投递只覆盖 business 级消息，
 * presence / 进度等 ephemeral 消息断线期间不会重放。
 * Demo 模式无 WebSocket，不会触发。
 */
export function subscribeWsStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

/**
 * Generic WebSocket hook with auto-reconnect and exponential backoff.
 * Reuses one shared connection per page and fans out messages to subscribers.
 */
export function useWebSocket(onMessage: MessageHandler, enabled = true) {
  const onMessageRef = useRef(onMessage);

  useEffect(() => {
    onMessageRef.current = onMessage;
  });

  const listener = useCallback((message: WsMessage) => {
    onMessageRef.current(message);
  }, []);

  const disconnect = useCallback(() => {
    disconnectSharedSocket();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    listeners.add(listener);
    connectSharedSocket();

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        disconnectSharedSocket();
      }
    };
  }, [listener, enabled]);

  return { disconnect };
}

/**
 * 返回 WebSocket 当前连接状态。
 * 断线（包括心跳超时、网络切换）时为 false，方便 UI 显示重连提示。
 */
export function useWsConnected(): boolean {
  const [connected, setConnected] = useState(IS_DEMO || isConnectedState);

  useEffect(() => {
    if (IS_DEMO) return;
    // 同步最新状态（组件挂载时 WS 可能已连接）
    setConnected(isConnectedState);
    statusListeners.add(setConnected);
    return () => {
      statusListeners.delete(setConnected);
    };
  }, []);

  return IS_DEMO ? true : connected;
}
