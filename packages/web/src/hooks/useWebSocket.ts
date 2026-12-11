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
 * 可靠投递已处理游标（② Phase 3）：按 token 前缀分键存 localStorage，
 * 重连 hello 时上报服务端补投未 ack 行；ack 后推进游标。token 刷新后前缀变化，
 * 游标回落 0 → 已 ack 行服务端已删不会重投，未 ack 行正确补投。
 */
const WS_ACK_KEY_PREFIX = 'zenith:ws:lastAcked:';
function ackStorageKey(): string {
  return WS_ACK_KEY_PREFIX + (localStorage.getItem(TOKEN_KEY) ?? '').slice(0, 16);
}
function readLastAckedId(): number {
  try { return Number(localStorage.getItem(ackStorageKey())) || 0; } catch { return 0; }
}
function rememberAckedId(id: number): void {
  try {
    if (id > readLastAckedId()) localStorage.setItem(ackStorageKey(), String(id));
  } catch { /* 存储不可用时游标退化为每次全量补投，服务端删行后自然收敛 */ }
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

  ws.onopen = () => {
    if (sharedSocket !== ws) return;
    reconnectRetries = 0;
    notifyStatus(true);
    // 可靠投递补投：上报已处理游标，服务端把未 ack 的 business 消息按序重放（at-least-once）
    try { ws.send(JSON.stringify({ type: 'hello', lastAckedId: readLastAckedId() })); } catch { /* 发送失败由下一次重连补投 */ }
    // 启动心跳：定时发 ping，等待服务端 pong
    heartbeatTimer = setInterval(() => {
      if (sharedSocket?.readyState !== WebSocket.OPEN) return;
      try {
        sharedSocket.send(JSON.stringify({ type: 'ping' }));
      } catch { return; }
      // 如果 5s 内未收到 pong，认为连接已死，主动断开触发重连
      pongTimeoutTimer = setTimeout(() => {
        if (sharedSocket === ws) {
          sharedSocket = null;
          notifyStatus(false);
        }
        clearHeartbeat();
        try { ws.close(); } catch { /* ignore */ }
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
      // 可靠投递帧：解包后按原帧分发，处理完回 ack（服务端删行）；重复投递由各业务处理器按业务键去重
      if (raw?.type === '__reliable') {
        const frame = raw as unknown as { id: number; message: WsMessage };
        try {
          notifyListeners(frame.message);
        } finally {
          rememberAckedId(frame.id);
          try { ws.send(JSON.stringify({ type: '__ack', id: frame.id })); } catch { /* ack 失败靠重连补投兜底 */ }
        }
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
 * 供断线重连后补拉推送驱动的缓存（未读数 / 铃铛列表）——断线期间的 WS 消息不会重放。
 * Demo 模式无 WebSocket，不会触发。
 */
export function subscribeWsStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => { statusListeners.delete(listener); };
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
