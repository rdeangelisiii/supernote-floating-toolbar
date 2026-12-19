// NOTE pen types, widths and colors as the system pen service understands them.
// Values come from community research (Notipal); they are not in the official SDK.

export const PEN_NEEDLE = 10;
export const PEN_INK = 16;
export const PEN_MARKER = 11;
export const PEN_CALLIGRAPHY = 15;
export const TOOL_LASSO = 4;

export const COLOR_BLACK = 0;
export const COLOR_DARK_GRAY = -101;
export const COLOR_LIGHT_GRAY = -102;
export const COLOR_WHITE = 254;
export const COLOR_ERASER = 255;

/** Spot eraser: ink type with the eraser color, medium width. */
export const ERASER = { type: PEN_INK, width: 1900, color: COLOR_ERASER };
export const LASSO = { type: TOOL_LASSO, width: 200, color: COLOR_BLACK };
/**
 * Supernote's own Region Eraser. The pen service records region-erase strokes as type 3, width
 * 400 (seen in its log for NOTE's toolbar, the two-finger hold and the stylus button alike).
 */
export const REGION_ERASER = { type: 3, width: 400, color: COLOR_BLACK };
/** Supernote's own Stroke Eraser: the pen service records its strokes as type 9, width 3400. */
// Sent with the eraser value, like the spot eraser: black made the pen service draw its path as ink.
export const STROKE_ERASER = { type: 9, width: 3400, color: COLOR_ERASER };

export const PEN_TYPES = [
  { type: PEN_NEEDLE, label: 'Needle' },
  { type: PEN_INK, label: 'Ink' },
  { type: PEN_MARKER, label: 'Marker' },
  { type: PEN_CALLIGRAPHY, label: 'Calligraphy' },
];

export const COLORS = [
  { color: COLOR_BLACK, label: 'Black' },
  { color: COLOR_DARK_GRAY, label: 'Dark gray' },
  { color: COLOR_LIGHT_GRAY, label: 'Light gray' },
  { color: COLOR_WHITE, label: 'White' },
];

const LABELS = ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '1.0', '1.5', '2.0'];

// Raw widths NOTE uses for each size, per pen type and device (community-measured, Notipal).
// Needle offers all 12 sizes; Ink starts at 0.3, Calligraphy at 0.5; Marker has one width.
interface Table {
  needle: number[];
  ink: number[];
  calligraphy: number[];
  marker: number;
}

const MANTA: Table = {
  needle: [200, 300, 400, 500, 600, 700, 900, 1000, 1100, 1200, 1800, 2400],
  ink: [400, 500, 600, 800, 900, 1000, 1100, 1200, 1800, 2400],
  calligraphy: [600, 700, 900, 1000, 1100, 1200, 1800, 2400],
  marker: 3800,
};
const NOMAD: Table = {
  needle: [200, 300, 400, 500, 700, 800, 1000, 1100, 1200, 1300, 1800, 2400],
  ink: [400, 500, 700, 900, 1000, 1100, 1200, 1300, 1800, 2400],
  calligraphy: [700, 800, 1000, 1100, 1200, 1300, 1800, 2400],
  marker: 3800,
};
const A5X: Table = {
  needle: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500, 2000],
  ink: [300, 400, 500, 600, 700, 800, 900, 1000, 1500, 2000],
  calligraphy: [500, 600, 700, 800, 900, 1000, 1500, 2000],
  marker: 3000,
};

let table: Table = MANTA;

export function setDevice(model: string, board: string): void {
  if (/manta/i.test(model) || board === 'A5X2') table = MANTA;
  else if (model === 'Supernote A5 X') table = A5X;
  else if (/nomad/i.test(model) || model === 'Supernote A6 X' || board === 'A6X2') table = NOMAD;
  else table = MANTA;
}

function widthsFor(type: number): number[] {
  if (type === PEN_INK) return table.ink;
  if (type === PEN_CALLIGRAPHY) return table.calligraphy;
  if (type === PEN_MARKER) return [table.marker];
  return table.needle;
}

/** The sizes a pen type offers: [{width, label}]. Marker has one fixed width. */
export function sizesFor(type: number): { width: number; label: string }[] {
  if (type === PEN_MARKER) return [{ width: table.marker, label: '' }];
  const widths = widthsFor(type);
  const first = LABELS.length - widths.length; // ink starts at 0.3, calligraphy at 0.5
  return widths.map((w, i) => ({ width: w, label: LABELS[first + i] }));
}

function nearest(type: number, width: number) {
  const sizes = sizesFor(type);
  let best = sizes[0];
  for (const s of sizes) if (Math.abs(s.width - width) < Math.abs(best.width - width)) best = s;
  return best;
}

/** Size label for a raw width, e.g. 400 -> "0.3" for the Needle on the Manta. Marker: none. */
export function sizeLabel(type: number, width: number): string {
  return type === PEN_MARKER ? '' : nearest(type, width).label;
}

/** Snap a width to the closest size this pen type offers. */
export function snapWidth(type: number, width: number): number {
  return nearest(type, width).width;
}

/** NOTE's log gives the size as a position in the pen's size list (or, rarely, a raw width). */
export function widthFromLog(type: number, size: number): number {
  const widths = widthsFor(type);
  if (Number.isInteger(size) && size >= 0 && size < widths.length) return widths[size];
  return snapWidth(type, size);
}

export function defaultPen(): { type: number; width: number; color: number } {
  return { type: PEN_NEEDLE, width: table.needle[2], color: COLOR_BLACK };
}

export function isKnownPen(type: number): boolean {
  return PEN_TYPES.some(p => p.type === type);
}

export type Tool = 'pen' | 'lasso' | 'eraser';

/** Which tool a pen-info reading means. */
export function toolOf(info: { type: number; color: number }): Tool {
  if (info.type === TOOL_LASSO) return 'lasso';
  if (info.color === COLOR_ERASER) return 'eraser';
  return 'pen';
}

/** Screen color (ARGB int) for NOTE's raw pen color, as Java's int. */
export function argbOf(raw: number): number {
  switch (raw) {
    case COLOR_DARK_GRAY:
      return 0xff5a5a5a | 0;
    case COLOR_LIGHT_GRAY:
      return 0xffaaaaaa | 0;
    case COLOR_WHITE:
      return 0xffffffff | 0;
    default:
      return 0xff000000 | 0;
  }
}
