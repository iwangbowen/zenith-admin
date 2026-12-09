import { useEffect } from 'react';
import { applyBorderRadius } from '@/lib/border-radius';
import { applyFontFamily, applyUiScale } from '@/lib/typography';
import { useRouteAnimation, type UserPreferences } from '@/hooks/usePreferences';

/** 全局圆角 / 界面缩放 / 字体副作用与减弱动效、路由动画（自 AdminLayout 原样搬移）。 */
export function useAppearanceEffects(preferences: UserPreferences) {
  // ─── 全局圆角 ──────────────────────────────────────────────────────────────
  // 覆盖 body 上的 Semi 圆角 token，Portal 弹层同样生效
  useEffect(() => {
    applyBorderRadius(preferences.borderRadius ?? 'medium');
  }, [preferences.borderRadius]);

  // ─── 界面缩放 / 字体 ────────────────────────────────────────────────────────
  useEffect(() => {
    applyUiScale(preferences.uiScale);
  }, [preferences.uiScale]);
  useEffect(() => {
    applyFontFamily(preferences.fontFamily);
  }, [preferences.fontFamily]);

  const reduceMotion = preferences.reduceMotion ?? false;
  const routeAnimation = useRouteAnimation();
  return { reduceMotion, routeAnimation };
}
