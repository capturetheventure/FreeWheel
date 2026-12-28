/**
 * Turns a copy of the canvas into a captioned JPEG, away from the frame loop:
 * reading the pixels back from the GPU and compressing them takes longer than
 * a frame.
 */
import fontUrl from '@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-600-normal.woff2?url';
import type { Caption } from './caption';

export interface Negative {
  id: number;
  bitmap: ImageBitmap;
  caption: Caption;
}

/** `image` is base64; `null` if it didn't work out. */
export interface Print {
  id: number;
  image: string | null;
}

const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1440;
/** The bridge takes 700 KiB. */
const MAX_BYTES = 690 * 1024;
const QUALITIES = [0.88, 0.75, 0.6, 0.4];

const FAMILY = 'FreeWheel caption';
const PLATE = '#17191a';
const CHALK = '#f3f4ef';
const CHALK_2 = '#bcc1bd';
const YELLOW = '#ffcf26';

// The parts of the worker's global scope we use; `lib.webworker` can't be
// loaded next to `lib.dom`.
const scope = self as unknown as {
  fonts: FontFaceSet;
  postMessage(print: Print): void;
  onmessage: ((event: MessageEvent<Negative>) => void) | null;
};

const fontReady = new FontFace(FAMILY, `url(${fontUrl})`)
  .load()
  .then((font) => void scope.fonts.add(font))
  .catch(() => undefined); // the system's font will do

scope.onmessage = async ({ data: { id, bitmap, caption } }) => {
  let image: string | null = null;
  try {
    await fontReady;
    const scale = Math.min(1, MAX_WIDTH / bitmap.width, MAX_HEIGHT / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { alpha: false })!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    drawCaption(context, caption, width, height);
    for (const quality of QUALITIES) {
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      if (blob.size <= MAX_BYTES) {
        image = await toBase64(blob);
        break;
      }
    }
  } catch (error) {
    console.warn('[photos] a picture could not be developed', error);
  } finally {
    bitmap.close();
  }
  scope.postMessage({ id, image });
};

/** The look of the ride's dashboard: a solid plate along the bottom edge. */
function drawCaption(
  context: OffscreenCanvasRenderingContext2D,
  { title, figures }: Caption,
  width: number,
  height: number,
): void {
  const plate = Math.round(Math.min(height * 0.085, width * 0.07));
  const y = height - plate;
  const base = y + plate * 0.66;
  const margin = plate * 0.45;
  const font = (size: number) => `600 ${size}px "${FAMILY}", "Arial Narrow", sans-serif`;
  context.fillStyle = PLATE;
  context.fillRect(0, y, width, plate);
  context.fillStyle = YELLOW;
  context.fillRect(0, y, Math.round(plate * 0.12), plate);

  // Figures from the right; the title gets what is left.
  let right = width - margin;
  for (const [value, unit] of figures.toReversed()) {
    context.textAlign = 'right';
    if (unit) {
      context.font = font(plate * 0.32);
      context.fillStyle = CHALK_2;
      context.fillText(unit, right, base);
      right -= context.measureText(unit).width + plate * 0.09;
    }
    context.font = font(plate * 0.5);
    context.fillStyle = CHALK;
    const size = context.measureText(value).width;
    if (right - size < width * 0.3) break; // a narrow window: the first ones matter less
    context.fillText(value, right, base);
    right -= size + plate * 0.45;
  }
  context.textAlign = 'left';
  context.font = font(plate * 0.5);
  context.fillStyle = CHALK;
  context.fillText(shorten(context, title, right - margin * 1.4), margin, base);
}

function shorten(context: OffscreenCanvasRenderingContext2D, text: string, room: number): string {
  if (context.measureText(text).width <= room) return text;
  let short = text;
  while (short && context.measureText(`${short}…`).width > room) short = short.slice(0, -1);
  return `${short.trimEnd()}…`;
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve((reader.result as string).replace(/^[^,]*,/, ''));
    reader.readAsDataURL(blob);
  });
}
