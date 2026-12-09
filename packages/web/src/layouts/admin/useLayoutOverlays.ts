import { useState } from 'react';

/** 意见反馈浮层、快捷键弹窗与内容全屏浮层状态（自 AdminLayout 原样搬移）。 */
export function useLayoutOverlays() {
  const [feedbackVisible, setFeedbackVisible] = useState(false);

  const [shortcutsVisible, setShortcutsVisible] = useState(false);
  const [isContentFullscreen, setIsContentFullscreen] = useState(false);
  return {
    feedbackVisible, setFeedbackVisible,
    shortcutsVisible, setShortcutsVisible,
    isContentFullscreen, setIsContentFullscreen,
  };
}
