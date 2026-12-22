import { useEffect, useRef, useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import './NProgress.css';

/**
 * 顶部路由切换进度条
 * 监听 useLocation() pathname 变化，以 transform: scaleX() 在合成器线程驱动进度条动画
 */
export default function NProgress() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevPathRef = useRef(pathname);

  useEffect(() => {
    if (pathname === prevPathRef.current) return;
    prevPathRef.current = pathname;

    const clearTimers = () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (finishTimerRef.current) clearTimeout(finishTimerRef.current);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      timerRef.current = null;
      finishTimerRef.current = null;
      hideTimerRef.current = null;
    };

    clearTimers();
    setVisible(true);
    setProgress(20);

    timerRef.current = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 90) {
          if (timerRef.current) clearInterval(timerRef.current);
          timerRef.current = null;
          return 90;
        }
        return Math.min(90, prev + Math.random() * 15);
      });
    }, 200);

    finishTimerRef.current = setTimeout(() => {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      setProgress(100);
      hideTimerRef.current = setTimeout(() => {
        setVisible(false);
        setProgress(0);
      }, 300);
    }, 400);

    return clearTimers;
  }, [pathname]);

  if (!visible) return null;

  return (
    <div
      className="nprogress-bar"
      style={{
        transform: `scaleX(${progress / 100})`,
        opacity: progress === 100 ? 0 : 1,
        transition: progress === 100
          ? 'transform 0.1s ease, opacity 0.3s ease'
          : 'transform 0.2s ease',
      }}
    />
  );
}
