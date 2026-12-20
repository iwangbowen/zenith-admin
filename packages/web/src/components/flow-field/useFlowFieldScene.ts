import { useEffect, useRef, useState, type RefObject } from 'react';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import type { FlowFieldLayout } from './flow-field-layout';
import {
  FlowFieldScene, readFlowPalette, type FlowFocusState, type FlowPulseMotion,
} from './flow-field-renderer';

const EMPTY_MOTIONS: ReadonlyMap<string, readonly FlowPulseMotion[]> = new Map();

export interface UseFlowFieldSceneOptions {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  /** 量出宽高并承载流场 CSS 颜色变量的容器；同时用于离屏暂停观察 */
  fieldRef: RefObject<HTMLElement | null>;
  layout: FlowFieldLayout;
  focus: FlowFocusState;
  motions?: ReadonlyMap<string, readonly FlowPulseMotion[]>;
  paused: boolean;
}

/**
 * 流场场景生命周期：创建 / 销毁 Canvas 场景、尺寸与布局同步、主题配色重读、
 * 焦点淡化、事件脉冲、离屏与页面不可见暂停、减少动效降级。
 */
export function useFlowFieldScene({
  canvasRef, fieldRef, layout, focus, motions, paused,
}: UseFlowFieldSceneOptions) {
  const sceneRef = useRef<FlowFieldScene | null>(null);
  const paletteKeyRef = useRef('');
  const [themeTick, setThemeTick] = useState(0);
  const [visible, setVisible] = useState(true);
  const [pageVisible, setPageVisible] = useState(
    () => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'),
  );
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = new FlowFieldScene(canvas);
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
      paletteKeyRef.current = '';
    };
  }, [canvasRef]);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => setThemeTick((tick) => tick + 1));
    observer.observe(document.body, { attributes: true, attributeFilter: ['theme-mode', 'style', 'class'] });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = fieldRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setVisible(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fieldRef]);

  useEffect(() => {
    const onChange = () => setPageVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.resize(layout.width, layout.height);
    scene.setLayout(layout);
  }, [layout]);

  // 主题色变量会随主题切换 / 主题色变化更新到 CSS 自定义属性，重新读取后交给 Canvas
  useEffect(() => {
    const element = fieldRef.current;
    const scene = sceneRef.current;
    if (!element || !scene) return;
    const palette = readFlowPalette(element);
    const key = `${palette.guide}|${Object.values(palette.tones).join('|')}`;
    if (paletteKeyRef.current === key) return;
    paletteKeyRef.current = key;
    scene.setPalette(palette);
  }, [themeTick, layout.width, layout.height, fieldRef]);

  useEffect(() => {
    sceneRef.current?.setFocus(focus);
  }, [focus]);

  useEffect(() => {
    if (paused || reducedMotion) return;
    sceneRef.current?.enqueueMotions(motions ?? EMPTY_MOTIONS);
  }, [motions, paused, reducedMotion]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.setStatic(reducedMotion);
    scene.setRunning(!paused && !reducedMotion && visible && pageVisible);
  }, [paused, reducedMotion, visible, pageVisible]);

  return { reducedMotion };
}
