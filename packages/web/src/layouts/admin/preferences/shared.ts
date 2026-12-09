import type { ReactNode } from 'react';
import type { PreferencePath } from '@zenith/shared/preferences';
import type { UserPreferences } from '@/hooks/usePreferences';

// 偏好设置面板各分区。所有分区组件都返回 Fragment，
// 使设置块保持为外层 flex 容器的直接子节点（gap 布局不变）。
export interface PrefsSectionBaseProps {
  readonly prefSection: (label: string) => ReactNode;
  readonly matchesPref: (keywords: string[], paths?: PreferencePath | readonly PreferencePath[]) => boolean;
  readonly preferences: UserPreferences;
  readonly setPreferences: (prefs: Partial<UserPreferences>) => void;
}
