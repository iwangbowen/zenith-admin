import { startTransition, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { canOverridePreference, isScheduledDarkNow, msUntilScheduleBoundary } from '@zenith/shared/preferences';
import { readPreferenceCache, readCachedPreferences, writePreferenceCache } from '@/lib/preference-cache';
import { useTheme, applyThemeToDom, type ThemeMode } from '@/hooks/useTheme';
import { usePrefersDark } from '@/hooks/useMediaQuery';
import { applyThemeColor, getThemeColorVars } from '@/lib/theme-color';
import { applyThemeFavicon } from '@/lib/brand-logo';
import { withThemeTransition } from '@/lib/theme-transition';
import { defaultPreferences, useOptionalPreferences } from '@/hooks/usePreferences';
import { ThemeControllerContext, type ThemeControllerValue } from './theme-controller';

type ThemePrefs = {
  colorMode: ThemeMode;
  themeColor: string;
};

const THEME_DEFAULTS: ThemePrefs = {
  colorMode: defaultPreferences.colorMode,
  themeColor: defaultPreferences.themeColor,
};

function loadThemePrefs(): ThemePrefs {
  const prefs = readCachedPreferences();
  return { colorMode: prefs.colorMode, themeColor: prefs.themeColor };
}

function persistThemePrefs(partial: Partial<ThemePrefs>) {
  const cached = readPreferenceCache();
  const permitted = Object.fromEntries(Object.entries(partial).filter(([key]) =>
    canOverridePreference(key as keyof ThemePrefs, cached.policy)));
  writePreferenceCache(cached.policy, { ...cached.overrides, ...permitted });
}

export function ThemeProvider({ children }: Readonly<{ children: ReactNode }>) {
  const preferencesContext = useOptionalPreferences();
  const serverSyncedPreferences = preferencesContext?.preferences;
  const syncPreferences = preferencesContext?.setPreferences;
  const canChangePreference = preferencesContext?.canEditPreference;
  const initial = useMemo(() => loadThemePrefs(), []);
  const initialSchedule = useMemo(() => {
    const prefs = readCachedPreferences();
    return {
      scheduledDarkMode: prefs.scheduledDarkMode,
      scheduledDarkStart: prefs.scheduledDarkStart,
      scheduledDarkEnd: prefs.scheduledDarkEnd,
    };
  }, []);
  const [localThemeColor, setLocalThemeColor] = useState<string>(initial.themeColor);
  const themeColor = serverSyncedPreferences?.themeColor ?? localThemeColor;
  const { mode, setThemeMode: setThemeModeInternal } = useTheme(serverSyncedPreferences?.colorMode ?? initial.colorMode);

  const prefersDark = usePrefersDark();
  const scheduleConfig = useMemo(() => ({
    scheduledDarkMode: serverSyncedPreferences?.scheduledDarkMode ?? initialSchedule.scheduledDarkMode,
    scheduledDarkStart: serverSyncedPreferences?.scheduledDarkStart ?? initialSchedule.scheduledDarkStart,
    scheduledDarkEnd: serverSyncedPreferences?.scheduledDarkEnd ?? initialSchedule.scheduledDarkEnd,
  }), [serverSyncedPreferences?.scheduledDarkMode, serverSyncedPreferences?.scheduledDarkStart, serverSyncedPreferences?.scheduledDarkEnd, initialSchedule]);
  // 定时器一次打到下一个窗口边界；触发后重渲染，解析与下一次调度随之更新
  const [scheduleTick, setScheduleTick] = useState(0);
  useEffect(() => {
    const wait = msUntilScheduleBoundary(scheduleConfig);
    if (wait === null) return;
    const timer = setTimeout(() => setScheduleTick((tick) => tick + 1), wait);
    return () => clearTimeout(timer);
  }, [scheduleConfig, scheduleTick]);
  const scheduleDark = useMemo(
    () => {
      // 仅为订阅定时 tick 而读取，解析只依赖配置与当前时刻
      void scheduleTick;
      return isScheduledDarkNow(scheduleConfig);
    },
    [scheduleConfig, scheduleTick],
  );
  const isDark = scheduleDark || mode === 'dark' || (mode === 'system' && prefersDark);

  useEffect(() => {
    // 定时深色叠加在颜色模式之上：useTheme 内部先按模式应用，本 effect 随后以解析结果为准
    applyThemeToDom(mode, prefersDark, scheduleDark);
  }, [mode, prefersDark, scheduleDark]);

  useEffect(() => {
    applyThemeColor(themeColor, isDark);
    // 标签页图标与左上角 logo 同源，跟随主题色与明暗切换
    applyThemeFavicon(getThemeColorVars(themeColor, isDark).primary);
  }, [themeColor, isDark]);

  const setThemeMode = useCallback((nextMode: ThemeMode) => {
    if (canChangePreference && !canChangePreference('colorMode')) return;
    const nextIsDark = scheduleDark || nextMode === 'dark' || (nextMode === 'system' && prefersDark);
    const reduceMotion = serverSyncedPreferences?.reduceMotion ?? false;
    const persist = () => {
      if (syncPreferences) syncPreferences({ colorMode: nextMode });
      else persistThemePrefs({ colorMode: nextMode });
    };
    if (nextIsDark === isDark || reduceMotion) {
      // 明暗不变（如 dark → system 且系统为深色）或用户偏好减弱动效时不做过渡动画
      setThemeModeInternal(nextMode);
      persist();
    } else {
      // View Transition 圆形扩散：仅把主题 DOM 与 ThemeController 更新放进快照回调；
      // 偏好同步（会触发订阅 usePreferences 的重型表格等组件重渲染）延后到扩散完成后低优先级提交，
      // 避免阻塞首帧快照或打断圆形扩散动画。
      withThemeTransition(
        () => {
          applyThemeToDom(nextMode, prefersDark);
          applyThemeColor(themeColor, nextIsDark);
          flushSync(() => setThemeModeInternal(nextMode));
        },
        () => { startTransition(persist); },
      );
    }
  }, [setThemeModeInternal, syncPreferences, prefersDark, isDark, scheduleDark, themeColor, serverSyncedPreferences?.reduceMotion, canChangePreference]);

  const updateThemeColor = useCallback((nextColor: string) => {
    if (canChangePreference && !canChangePreference('themeColor')) return;
    setLocalThemeColor(nextColor);
    if (syncPreferences) {
      syncPreferences({ themeColor: nextColor });
      return;
    }
    persistThemePrefs({ themeColor: nextColor });
  }, [syncPreferences, canChangePreference]);

  const cycleTheme = useCallback(() => {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(mode) + 1) % order.length];
    setThemeMode(next);
  }, [mode, setThemeMode]);

  const resetTheme = useCallback(() => {
    if (preferencesContext) {
      preferencesContext.resetPreference(['colorMode', 'themeColor']);
      return;
    }
    setThemeModeInternal(THEME_DEFAULTS.colorMode);
    setLocalThemeColor(THEME_DEFAULTS.themeColor);
    persistThemePrefs(THEME_DEFAULTS);
  }, [setThemeModeInternal, preferencesContext]);

  const value = useMemo<ThemeControllerValue>(() => ({
    mode,
    themeColor,
    isDark,
    setThemeMode,
    setThemeColor: updateThemeColor,
    cycleTheme,
    resetTheme,
  }), [mode, themeColor, isDark, setThemeMode, updateThemeColor, cycleTheme, resetTheme]);

  return (
    <ThemeControllerContext.Provider value={value}>
      {children}
    </ThemeControllerContext.Provider>
  );
}
