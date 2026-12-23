export type WsMonitorView = 'overview' | 'connections' | 'disconnects' | 'messages' | 'topology';

interface WsMonitorTabsProps {
  activeView: WsMonitorView;
  connections: number;
  messages: number;
  onChange: (view: WsMonitorView) => void;
}

/** WebSocket 监控视图切换栏。 */
export default function WsMonitorTabs({ activeView, connections, messages, onChange }: WsMonitorTabsProps) {
  return (
    <div className="ws-monitor-view-tabs" role="tablist" aria-label="WebSocket 监控视图">
      <button
        type="button"
        className={activeView === 'overview' ? 'is-active' : ''}
        onClick={() => onChange('overview')}
      >
        连接总览
      </button>
      <button
        type="button"
        className={activeView === 'connections' ? 'is-active' : ''}
        onClick={() => onChange('connections')}
      >
        在线连接（{connections}）
      </button>
      <button
        type="button"
        className={activeView === 'disconnects' ? 'is-active' : ''}
        onClick={() => onChange('disconnects')}
      >
        断开与重连
      </button>
      <button
        type="button"
        className={activeView === 'messages' ? 'is-active' : ''}
        onClick={() => onChange('messages')}
      >
        消息流（{messages}）
      </button>
      <button
        type="button"
        className={activeView === 'topology' ? 'is-active' : ''}
        onClick={() => onChange('topology')}
      >
        节点与 Topic
      </button>
    </div>
  );
}
