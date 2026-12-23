import type { ThemeTransitionAnimation } from '@zenith/shared/preferences';

const TRANSITION_CLASS = 'theme-transitioning';
let activeTransition: ViewTransition | undefined;
let lastPointer: { x: number; y: number; time: number } | null = null;

// 捕获阶段全局记录指针位置，避免在 Semi 组件回调中层层透传原生事件
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      lastPointer = { x: e.clientX, y: e.clientY, time: Date.now() };
    },
    { capture: true, passive: true },
  );
}

function getKeyframes(animation: Exclude<ThemeTransitionAnimation, 'none'>): PropertyIndexedKeyframes {
  switch (animation) {
    case 'fade':
      return { opacity: [0, 1] };
    case 'horizontal-reveal':
      return { clipPath: ['inset(0 100% 0 0)', 'inset(0)'] };
    case 'vertical-reveal':
      return { clipPath: ['inset(0 0 100% 0)', 'inset(0)'] };
    case 'diagonal-reveal':
      return { clipPath: ['polygon(0 0, 0 0, 0 0)', 'polygon(0 0, 200% 0, 0 200%)'] };
    case 'slide-fade':
      return { opacity: [0, 1], transform: ['translateY(12px)', 'translateY(0)'] };
    case 'zoom':
      return { opacity: [0, 1], transform: ['scale(0.96)', 'scale(1)'] };
    case 'circle': {
      // 3 秒内的点击视为触发源，否则从窗口中心扩散。
      const recent = lastPointer && Date.now() - lastPointer.time < 3000 ? lastPointer : null;
      const x = recent?.x ?? window.innerWidth / 2;
      const y = recent?.y ?? window.innerHeight / 2;
      const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      return { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] };
    }
  }
}

export function withThemeTransition(
  animation: ThemeTransitionAnimation,
  applyChange: () => void,
  onFinished: () => void,
) {
  const root = document.documentElement;
  activeTransition?.skipTransition();
  activeTransition = undefined;

  const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (animation === 'none' || !document.startViewTransition || !root.animate || prefersReducedMotion) {
    root.classList.add(TRANSITION_CLASS);
    try {
      applyChange();
      // 在解除 class 前提交样式，避免顶栏与侧栏触发背景色渐变。
      void root.offsetWidth;
    } finally {
      root.classList.remove(TRANSITION_CLASS);
    }
    onFinished();
    return;
  }

  const keyframes = getKeyframes(animation);
  const transition = document.startViewTransition(() => {
    if (activeTransition !== transition) return;
    // 关闭各区域的 CSS transition，确保新快照已经统一应用新主题。
    root.classList.add(TRANSITION_CLASS);
    applyChange();
  });
  activeTransition = transition;

  void transition.ready
    .then(() => {
      if (activeTransition !== transition) return;
      root.animate(keyframes, {
        duration: 420,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
        pseudoElement: '::view-transition-new(root)',
      });
    })
    .catch(() => {
      /* 快照失败时忽略动画，主题变更继续生效。 */
    });

  const release = () => {
    if (activeTransition !== transition) return;
    activeTransition = undefined;
    root.classList.remove(TRANSITION_CLASS);
    onFinished();
  };
  void transition.finished.then(release, release);
}
