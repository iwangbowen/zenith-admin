import { useEffect, useState, type ReactNode } from 'react';
import { DispatchClockContext } from './job-dispatch-clock-context';

/** 客户端时钟：以快照 `asOfMs` 为基准、按刷新间隔内的客户端流逝补齐。 */
export function DispatchClockProvider({
  asOfMs,
  syncedAt,
  running,
  children,
}: Readonly<{
  asOfMs: number;
  syncedAt: number;
  running: boolean;
  children: ReactNode;
}>) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const now = asOfMs + (running ? Math.max(0, Date.now() - syncedAt) : 0);
  return <DispatchClockContext.Provider value={now}>{children}</DispatchClockContext.Provider>;
}
