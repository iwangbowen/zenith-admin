/** WS 连接管理 barrel：实现按职责拆在 ./ws/ 子目录，本文件保持原公开导出面。 */
export type { WsMonitorMessage, RecentDisconnect } from './ws/state';
export {
  registerConnection,
  removeConnection,
  incWsRecv,
  sendRawToSocket,
  sendWsControl,
  onBroadcastMessage,
  sendToToken,
  sendToUser,
  broadcast,
  broadcastToTenant,
  broadcastPlatform,
  broadcastScoped,
  closeTokenConnection,
  closeUserConnections,
  scheduleSendToUsers,
  scheduleSendPerUser,
  scheduleBroadcast,
} from './ws/connection';
export type { WsConnectionMeta } from './ws/connection';
export {
  isUserOnline,
  getOnlineUserIds,
  getUserLastSeen,
  getUserPresence,
  startPresenceSync,
  stopPresenceSync,
} from './ws/presence';
export { getWsSnapshot, publishWsStatsSnapshot, getWsClusterSnapshot, filterWsClusterSnapshot } from './ws/stats';
export type { WsConnectionSnapshot, WsFanoutNodeStats, WsNodeStats } from './ws/stats';
