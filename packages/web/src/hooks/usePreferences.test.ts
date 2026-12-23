import { describe, expect, it } from 'vitest';
import { TERMINAL_DARK_THEMES, TERMINAL_LIGHT_THEMES, THEME_COLOR_OPTIONS } from '@zenith/shared/preferences';
import { THEME_COLOR_PRESETS } from '@/lib/theme-color';
import { DARK_THEMES, LIGHT_THEMES } from '@/pages/system/terminal/themes';
import { sanitizeImportedPreferences } from './usePreferences';

describe('loading style preference', () => {
  it('accepts known loading styles when importing preferences', () => {
    expect(sanitizeImportedPreferences({ loadingStyle: 'dots' })).toEqual({
      loadingStyle: 'dots',
    });
  });

  it('rejects unknown loading styles when importing preferences', () => {
    expect(sanitizeImportedPreferences({ loadingStyle: 'unknown' })).toBeNull();
  });
});

describe('dark surface tone preference', () => {
  it('accepts known tones for each region when importing preferences', () => {
    expect(
      sanitizeImportedPreferences({
        darkSidebarTone: 'bg-0',
        darkHeaderTone: 'bg-1',
        darkContentTone: 'bg-0',
      }),
    ).toEqual({
      darkSidebarTone: 'bg-0',
      darkHeaderTone: 'bg-1',
      darkContentTone: 'bg-0',
    });
  });

  it('rejects unknown tones when importing preferences', () => {
    expect(sanitizeImportedPreferences({ darkContentTone: 'bg-2' })).toBeNull();
  });
});

describe('notification sound preference', () => {
  it('accepts known sound styles and rejects unknown ones when importing preferences', () => {
    expect(sanitizeImportedPreferences({ notificationSound: false, notificationSoundStyle: 'pop' })).toEqual({
      notificationSound: false,
      notificationSoundStyle: 'pop',
    });
    expect(sanitizeImportedPreferences({ notificationSoundStyle: 'siren' })).toBeNull();
  });
});

describe('display & behaviour preferences', () => {
  it('accepts known enum values and rejects unknown ones when importing preferences', () => {
    expect(
      sanitizeImportedPreferences({
        uiScale: 110,
        fontFamily: 'mono',
        timeDisplay: 'relative',
        weekStart: 'sunday',
        headerDropdownTrigger: 'hover',
      }),
    ).toEqual({
      uiScale: 110,
      fontFamily: 'mono',
      timeDisplay: 'relative',
      weekStart: 'sunday',
      headerDropdownTrigger: 'hover',
    });
    expect(sanitizeImportedPreferences({ uiScale: 95 })).toBeNull();
    expect(sanitizeImportedPreferences({ fontFamily: 'comic-sans' })).toBeNull();
    expect(sanitizeImportedPreferences({ timeDisplay: 'iso' })).toBeNull();
    expect(sanitizeImportedPreferences({ weekStart: 'saturday' })).toBeNull();
    expect(sanitizeImportedPreferences({ headerDropdownTrigger: 'focus' })).toBeNull();
  });
});

describe('theme color presets', () => {
  it('keeps web presets aligned with shared preference options', () => {
    expect(THEME_COLOR_PRESETS.map((p) => ({ value: p.key, label: p.name }))).toEqual(THEME_COLOR_OPTIONS);
    expect(sanitizeImportedPreferences({ themeColor: 'cobalt' })).toEqual({ themeColor: 'cobalt' });
    expect(sanitizeImportedPreferences({ themeColor: '#2563eb' })).toEqual({ themeColor: '#2563eb' });
    expect(sanitizeImportedPreferences({ themeColor: 'wechat' })).toBeNull();
  });
});

describe('terminal theme presets', () => {
  it('keeps dark and light terminal themes aligned with shared options', () => {
    expect(DARK_THEMES.map((t) => ({ value: t.id, label: t.name }))).toEqual(TERMINAL_DARK_THEMES);
    expect(LIGHT_THEMES.map((t) => ({ value: t.id, label: t.name }))).toEqual(TERMINAL_LIGHT_THEMES);
    expect(sanitizeImportedPreferences({ terminal: { themeDark: 'vesper', themeLight: 'tokyo-day' } })).toEqual({
      terminal: { themeDark: 'vesper', themeLight: 'tokyo-day' },
    });
  });
});
