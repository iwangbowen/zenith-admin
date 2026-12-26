import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import type { SliderCaptchaPayload } from '@zenith/shared/core';
import { clampSliderOffset, sliderOffsetFromDelta, stepSliderOffset } from './slider-utils';
import './SliderCaptcha.css';

export interface SliderCaptchaResult {
  readonly offset: number;
  readonly durationMs: number;
}

interface SliderCaptchaProps {
  readonly slider: SliderCaptchaPayload;
  readonly disabled?: boolean;
  readonly onChange: (result: SliderCaptchaResult) => void;
  readonly onRefresh?: () => void;
}

const HANDLE_SIZE = 44;

export default function SliderCaptcha({ slider, disabled = false, onChange, onRefresh }: SliderCaptchaProps) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef(0);
  const dragRef = useRef<{ pointerId: number; startX: number; startOffset: number } | null>(null);
  const startedAtRef = useRef(Date.now());

  useEffect(() => {
    offsetRef.current = 0;
    setOffset(0);
    setDragging(false);
    dragRef.current = null;
    startedAtRef.current = Date.now();
  }, [slider.image, slider.pieceImage]);

  const updateOffset = (nextOffset: number) => {
    const clamped = clampSliderOffset(nextOffset, slider.width, slider.pieceSize);
    offsetRef.current = clamped;
    setOffset(clamped);
    return clamped;
  };

  const commit = (nextOffset: number) => {
    onChange({ offset: nextOffset, durationMs: Math.max(0, Date.now() - startedAtRef.current) });
  };

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startOffset: offsetRef.current };
    setDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || disabled) return;
    const renderedWidth = stageRef.current?.clientWidth ?? slider.width;
    const next = sliderOffsetFromDelta(
      drag.startOffset,
      event.clientX - drag.startX,
      slider.width,
      slider.pieceSize,
      renderedWidth,
    );
    updateOffset(next);
  };

  const finishDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) return;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    dragRef.current = null;
    setDragging(false);
    const committed = updateOffset(offsetRef.current);
    commit(committed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    let next = offsetRef.current;
    if (event.key === 'ArrowLeft') next = stepSliderOffset(next, -1, slider.width, slider.pieceSize);
    else if (event.key === 'ArrowRight') next = stepSliderOffset(next, 1, slider.width, slider.pieceSize);
    else if (event.key === 'Home') next = 0;
    else next = slider.width - slider.pieceSize;
    const committed = updateOffset(next);
    commit(committed);
  };

  const maxOffset = Math.max(1, slider.width - slider.pieceSize);
  const ratio = Math.min(1, Math.max(0, offset / maxOffset));
  const pieceLeft = `${(offset / slider.width) * 100}%`;
  const pieceTop = `${(slider.pieceTop / slider.height) * 100}%`;
  const pieceWidth = `${(slider.pieceSize / slider.width) * 100}%`;

  return (
    <div className="zx-slider-captcha" style={{ maxWidth: slider.width }}>
      <div
        ref={stageRef}
        className="zx-slider-captcha__stage"
        style={{ aspectRatio: `${slider.width} / ${slider.height}` }}
      >
        <img className="zx-slider-captcha__bg" src={slider.image} alt="" draggable={false} />
        <img
          className="zx-slider-captcha__piece"
          src={slider.pieceImage}
          alt=""
          draggable={false}
          style={{ left: pieceLeft, top: pieceTop, width: pieceWidth }}
        />
        {onRefresh ? (
          <button
            type="button"
            className="zx-slider-captcha__refresh"
            onClick={onRefresh}
            disabled={disabled}
            aria-label="刷新验证码"
            title="刷新验证码"
          >
            <RefreshCw size={14} />
          </button>
        ) : null}
      </div>
      <div className="zx-slider-captcha__track">
        <span className="zx-slider-captcha__fill" style={{ width: `${ratio * 100}%` }} />
        <button
          type="button"
          className={`zx-slider-captcha__handle${dragging ? ' zx-slider-captcha__handle--dragging' : ''}`}
          style={{
            width: HANDLE_SIZE,
            left: `calc(${ratio * 100}% - ${(ratio * HANDLE_SIZE).toFixed(2)}px)`,
          }}
          disabled={disabled}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onKeyDown={handleKeyDown}
          role="slider"
          aria-label="拖动滑块完成拼图"
          aria-valuemin={0}
          aria-valuemax={slider.width - slider.pieceSize}
          aria-valuenow={offset}
        >
          <span className="zx-slider-captcha__handle-icon">→</span>
        </button>
      </div>
    </div>
  );
}
