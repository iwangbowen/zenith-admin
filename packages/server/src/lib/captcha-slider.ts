import { randomInt } from 'node:crypto';
import { sharp } from './sharp-loader';
import type { CaptchaComplexity } from '@zenith/shared/settings';

export const SLIDER_WIDTH = 320;
export const SLIDER_HEIGHT = 160;

interface SliderDifficulty {
  readonly pieceSize: number;
  readonly tolerance: number;
  readonly noiseCount: number;
}

const DIFFICULTY: Record<CaptchaComplexity, SliderDifficulty> = {
  low: { pieceSize: 50, tolerance: 10, noiseCount: 8 },
  medium: { pieceSize: 44, tolerance: 6, noiseCount: 16 },
  high: { pieceSize: 38, tolerance: 4, noiseCount: 26 },
};

export interface SliderCaptchaImage {
  readonly image: string;
  readonly pieceImage: string;
  readonly width: number;
  readonly height: number;
  readonly pieceSize: number;
  readonly pieceTop: number;
  readonly targetX: number;
  readonly tolerance: number;
}

function randomHex(min: number, max: number): string {
  const channel = () =>
    randomInt(min, max + 1)
      .toString(16)
      .padStart(2, '0');
  return `#${channel()}${channel()}${channel()}`;
}

function backgroundSvg(complexity: CaptchaComplexity): string {
  const config = DIFFICULTY[complexity];
  const from = randomHex(24, 120);
  const to = randomHex(70, 190);
  const shapes: string[] = [];
  for (let index = 0; index < config.noiseCount; index += 1) {
    const kind = randomInt(0, 3);
    const color = randomHex(80, 255);
    const opacity = (randomInt(18, 55) / 100).toFixed(2);
    const x = randomInt(0, SLIDER_WIDTH);
    const y = randomInt(0, SLIDER_HEIGHT);
    if (kind === 0) {
      const radius = randomInt(8, 30);
      shapes.push(`<circle cx="${x}" cy="${y}" r="${radius}" fill="${color}" opacity="${opacity}"/>`);
    } else if (kind === 1) {
      const w = randomInt(30, 100);
      const h = randomInt(10, 44);
      const angle = randomInt(-35, 35);
      shapes.push(
        `<rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="${randomInt(2, 12)}" fill="${color}" opacity="${opacity}" transform="rotate(${angle} ${x} ${y})"/>`,
      );
    } else if (kind === 2) {
      const dx = randomInt(16, 60);
      const dy = randomInt(10, 36);
      shapes.push(
        `<line x1="${x}" y1="${y}" x2="${x + dx}" y2="${y + dy}" stroke="${color}" stroke-width="${randomInt(1, 4)}" stroke-linecap="round" opacity="${opacity}"/>`,
      );
    } else {
      const points = `${x},${y} ${x + randomInt(12, 36)},${y - randomInt(6, 20)} ${x + randomInt(18, 44)},${y + randomInt(10, 28)}`;
      shapes.push(`<polygon points="${points}" fill="${color}" opacity="${opacity}"/>`);
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDER_WIDTH}" height="${SLIDER_HEIGHT}" viewBox="0 0 ${SLIDER_WIDTH} ${SLIDER_HEIGHT}">`,
    '<defs>',
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    `<stop offset="0" stop-color="${from}"/>`,
    `<stop offset="0.55" stop-color="${randomHex(60, 160)}"/>`,
    `<stop offset="1" stop-color="${to}"/>`,
    '</linearGradient>',
    '</defs>',
    `<rect width="${SLIDER_WIDTH}" height="${SLIDER_HEIGHT}" fill="url(#bg)"/>`,
    ...shapes,
    '</svg>',
  ].join('');
}

function pieceMaskSvg(pieceSize: number): string {
  const radius = Math.max(6, Math.round(pieceSize * 0.16));
  const inset = 1;
  const size = pieceSize - inset * 2;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pieceSize}" height="${pieceSize}" viewBox="0 0 ${pieceSize} ${pieceSize}">`,
    `<rect x="${inset}" y="${inset}" width="${size}" height="${size}" rx="${radius}" fill="#fff"/>`,
    `<circle cx="${Math.round(pieceSize * 0.78)}" cy="${Math.round(pieceSize * 0.24)}" r="${Math.round(pieceSize * 0.1)}" fill="#000"/>`,
    '</svg>',
  ].join('');
}

function targetHoleSvg(pieceSize: number, targetX: number, pieceTop: number): string {
  const radius = Math.max(6, Math.round(pieceSize * 0.16));
  const inset = 1;
  const size = pieceSize - inset * 2;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDER_WIDTH}" height="${SLIDER_HEIGHT}" viewBox="0 0 ${SLIDER_WIDTH} ${SLIDER_HEIGHT}">`,
    `<rect x="${targetX + inset}" y="${pieceTop + inset}" width="${size}" height="${size}" rx="${radius}" fill="#000" fill-opacity="0.42" stroke="#fff" stroke-opacity="0.72" stroke-width="2"/>`,
    `<circle cx="${targetX + Math.round(pieceSize * 0.78)}" cy="${pieceTop + Math.round(pieceSize * 0.24)}" r="${Math.round(pieceSize * 0.1)}" fill="#000" fill-opacity="0.42"/>`,
    '</svg>',
  ].join('');
}

function dataUrl(buffer: Buffer): string {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

/**
 * 生成滑动拼图底图与拼图块。目标横坐标只返回给调用方保存到 Redis，
 * 对外的 CaptchaChallenge 中不会出现 targetX / tolerance。
 */
export async function createSliderCaptcha(complexity: CaptchaComplexity): Promise<SliderCaptchaImage> {
  const config = DIFFICULTY[complexity];
  const { pieceSize } = config;
  const marginX = Math.max(12, Math.round(pieceSize * 0.25));
  const marginY = 12;
  const minX = pieceSize + marginX;
  const maxX = SLIDER_WIDTH - pieceSize - marginX;
  const targetX = randomInt(minX, maxX + 1);
  const pieceTop = randomInt(marginY, SLIDER_HEIGHT - pieceSize - marginY + 1);

  const backgroundBuffer = await sharp(Buffer.from(backgroundSvg(complexity)), { density: 72 })
    .png()
    .toBuffer();
  const maskedPiece = await sharp(backgroundBuffer)
    .extract({ left: targetX, top: pieceTop, width: pieceSize, height: pieceSize })
    .composite([{ input: Buffer.from(pieceMaskSvg(pieceSize)), blend: 'dest-in' }])
    .png()
    .toBuffer();
  const backgroundWithHole = await sharp(backgroundBuffer)
    .composite([{ input: Buffer.from(targetHoleSvg(pieceSize, targetX, pieceTop)) }])
    .png()
    .toBuffer();

  return {
    image: dataUrl(backgroundWithHole),
    pieceImage: dataUrl(maskedPiece),
    width: SLIDER_WIDTH,
    height: SLIDER_HEIGHT,
    pieceSize,
    pieceTop,
    targetX,
    tolerance: config.tolerance,
  };
}
