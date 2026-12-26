/** 滑块横向位置纯函数：所有坐标都按后端画布逻辑像素计算 */
export function clampSliderOffset(offset: number, width: number, pieceSize: number): number {
  const maxOffset = Math.max(0, width - pieceSize);
  if (!Number.isFinite(offset)) return 0;
  return Math.min(maxOffset, Math.max(0, Math.round(offset)));
}

export function sliderOffsetFromDelta(
  startOffset: number,
  deltaX: number,
  width: number,
  pieceSize: number,
  renderedWidth: number,
): number {
  const scale = renderedWidth > 0 && width > 0 ? width / renderedWidth : 1;
  return clampSliderOffset(startOffset + deltaX * scale, width, pieceSize);
}

export function stepSliderOffset(
  offset: number,
  direction: -1 | 1,
  width: number,
  pieceSize: number,
  step = 4,
): number {
  return clampSliderOffset(offset + direction * step, width, pieceSize);
}
