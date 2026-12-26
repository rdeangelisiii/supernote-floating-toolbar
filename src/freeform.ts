// The Freeform layout: each button on its own, anywhere on the screen (Settings > Layouts > Freeform).
// Everything here is in screen pixels, and a place is the middle of a button. A saved layout keeps the
// screen and button size it was made with, so it can be fitted to another size or a turned screen.
import type { SizeLevel } from './settings';

export type XY = [number, number];
export interface FreeLayout {
  w: number; // the screen
  h: number;
  d: number; // a button's diameter
  at: Record<string, XY>; // by name: P, L, E, S, 1, 2, 3
}

export const FREE_IDS = ['P', 'L', 'E', 'S', '1', '2', '3'];

/** A button's diameter, as ToolbarView draws it. */
export const freeSize = (size: SizeLevel, density: number) => 46 * density * [0.8, 1, 1.25][size];

const EDGE = 0.07; // the space left at the screen's edge, in diameters
const STEP = 1.13; // from one button to the next with the magnet
const LEAST = 1.04; // the closest two can be without it
const PULL_STEP = STEP / 3; // how near the magnet takes a button to a spot beside another one
const PULL_EDGE = 0.5; // ... and to an edge

/** The first and last place along a side that is `long`. */
const low = (d: number) => d * (0.5 + EDGE);
const clamp = (v: number, long: number, d: number) => Math.max(low(d), Math.min(long - low(d), v));
const far = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Pen, Lasso, Eraser and Settings down the right edge from the top; 1, 2 and 3 up from the bottom. */
export function defaultFree(w: number, h: number, d: number): FreeLayout {
  const x = w - low(d), end = Math.max(low(d), h * 0.078), step = d * STEP;
  const at: Record<string, XY> = {};
  ['P', 'L', 'E', 'S'].forEach((id, i) => (at[id] = [x, end + i * step]));
  ['1', '2', '3'].forEach((id, i) => (at[id] = [x, h - end - (2 - i) * step]));
  return { w, h, d, at };
}

const isFree = (p: XY, others: XY[], d: number) => others.every(o => far(o, p) >= d * LEAST - 0.5);
const inside = (p: XY, l: { w: number; h: number; d: number }) =>
  Math.abs(clamp(p[0], l.w, l.d) - p[0]) < 0.5 && Math.abs(clamp(p[1], l.h, l.d) - p[1]) < 0.5;

/** The spots around a button, in 16 directions. */
const around = (o: XY, r: number): XY[] =>
  Array.from({ length: 16 }, (_, i) => [o[0] + r * Math.cos((i * Math.PI) / 8), o[1] + r * Math.sin((i * Math.PI) / 8)] as XY);

/** The nearest place to `want` that is on the screen and doesn't overlap the others. */
function nearest(want: XY, others: XY[], l: { w: number; h: number; d: number }): XY {
  const p: XY = [clamp(want[0], l.w, l.d), clamp(want[1], l.h, l.d)];
  if (isFree(p, others, l.d)) return p;
  let best: XY | null = null;
  const look = (list: XY[]) => {
    for (const q of list) if (inside(q, l) && isFree(q, others, l.d) && (!best || far(q, p) < far(best, p))) best = q;
  };
  look(others.flatMap(o => around(o, l.d * STEP)));
  if (best) return best;
  const grid: XY[] = []; // surrounded on all sides
  for (let y = low(l.d); y <= l.h - low(l.d); y += l.d / 2) for (let x = low(l.d); x <= l.w - low(l.d); x += l.d / 2) grid.push([x, y]);
  look(grid);
  return best ?? p;
}

/**
 * Where a dragged button goes, or null if it would overlap another. With the magnet it clicks into a
 * spot beside another button, or against the edges and corners, when it's close to one.
 */
export function placeFree(want: XY, others: XY[], l: { w: number; h: number; d: number }, magnet: boolean): XY | null {
  const p: XY = [clamp(want[0], l.w, l.d), clamp(want[1], l.h, l.d)];
  if (magnet) {
    let best: XY | null = null;
    for (const o of others) {
      for (const q of around(o, l.d * STEP)) {
        if (far(q, p) <= l.d * PULL_STEP && inside(q, l) && isFree(q, others, l.d) && (!best || far(q, p) < far(best, p))) best = q;
      }
    }
    if (best) return best;
    const e: XY = [edge(p[0], l.w, l.d), edge(p[1], l.h, l.d)];
    if (isFree(e, others, l.d)) return e;
  }
  return isFree(p, others, l.d) ? p : null;
}

const edge = (v: number, long: number, d: number) =>
  v - low(d) <= d * PULL_EDGE ? low(d) : long - low(d) - v <= d * PULL_EDGE ? long - low(d) : v;

/** Buttons dragged together by dx, dy, kept on the screen. Null: one would overlap a button left behind. */
export function shiftFree(group: XY[], others: XY[], l: { w: number; h: number; d: number }, dx: number, dy: number): XY[] | null {
  const xs = group.map(p => p[0]), ys = group.map(p => p[1]);
  const keep = (vs: number[], long: number, by: number) => Math.max(low(l.d) - Math.min(...vs), Math.min(long - low(l.d) - Math.max(...vs), by));
  const kx = keep(xs, l.w, dx), ky = keep(ys, l.h, dy);
  const list = group.map(p => [p[0] + kx, p[1] + ky] as XY);
  return list.every(p => isFree(p, others, l.d)) ? list : null;
}

/** Buttons moved together, let go with the magnet on: all shift alike, to a button left behind or to the edges. */
export function snapFree(moved: XY[], others: XY[], l: { w: number; h: number; d: number }): XY[] {
  const shift = (dx: number, dy: number) => moved.map(p => [p[0] + dx, p[1] + dy] as XY);
  const fits = (list: XY[]) => list.every(p => inside(p, l) && isFree(p, others, l.d));
  let best: XY[] | null = null, len = l.d * PULL_STEP;
  for (const p of moved) {
    for (const o of others) {
      for (const q of around(o, l.d * STEP)) {
        const list = shift(q[0] - p[0], q[1] - p[1]);
        if (far(p, q) <= len && fits(list)) {
          best = list;
          len = far(p, q);
        }
      }
    }
  }
  if (best) return best;
  const pull = (vs: number[], long: number) => {
    const min = Math.min(...vs), max = Math.max(...vs);
    return edge(min, long, l.d) === low(l.d) ? low(l.d) - min : edge(max, long, l.d) === long - low(l.d) ? long - low(l.d) - max : 0;
  };
  const list = shift(pull(moved.map(p => p[0]), l.w), pull(moved.map(p => p[1]), l.h));
  return fits(list) ? list : moved;
}

/**
 * The layout for another button size or screen. Buttons near each other move as one group: they keep
 * their pattern with the new spacing, starting from the edge they're nearest to.
 */
export function fitFree(l: FreeLayout, w: number, h: number, d: number): FreeLayout {
  const ids = FREE_IDS.filter(id => l.at[id]);
  if (l.w === w && l.h === h && Math.abs(l.d - d) < 0.01) return l;
  const at: Record<string, XY> = {};
  const left = new Set(ids);
  const done: XY[] = [];
  while (left.size) {
    const group = [[...left][0]];
    left.delete(group[0]);
    for (const a of group) for (const b of [...left]) {
      if (far(l.at[a], l.at[b]) <= l.d * STEP * 1.25) {
        group.push(b);
        left.delete(b);
      }
    }
    const side = (axis: 0 | 1, from: number, to: number) => {
      const vs = group.map(id => l.at[id][axis]);
      const min = Math.min(...vs), max = Math.max(...vs);
      const before = min - low(l.d), after = from - low(l.d) - max; // the room at both ends
      const k = d / l.d;
      let old = (min + max) / 2, now = (old * to) / from; // what stays put: the middle ...
      if (before < after / 2) [old, now] = [min, before < 2 ? low(d) : (min * to) / from]; // ... or the end at an edge
      else if (after < before / 2) [old, now] = [max, after < 2 ? to - low(d) : (max * to) / from];
      let out = vs.map(v => now + (v - old) * k);
      out = out.map(v => v + Math.max(0, low(d) - Math.min(...out)));
      out = out.map(v => v - Math.max(0, Math.max(...out) - (to - low(d))));
      return out;
    };
    const xs = side(0, l.w, w), ys = side(1, l.h, h);
    group.forEach((id, i) => done.push((at[id] = nearest([xs[i], ys[i]], done, { w, h, d }))));
  }
  return { w, h, d, at };
}

/** The layout after a button was dragged on the note. `on`: the buttons that show there. */
export function dropFree(l: FreeLayout, id: string, want: XY, on: string[], magnet: boolean): FreeLayout {
  const at = { ...l.at };
  const others = on.filter(o => o !== id && at[o]).map(o => at[o]);
  at[id] = placeFree(want, others, l, magnet) ?? nearest(want, others, l);
  // One that's turned off makes room, so it's not under another when it's turned on.
  for (const o of FREE_IDS) {
    if (on.includes(o) || !at[o]) continue;
    at[o] = nearest(at[o], FREE_IDS.filter(x => x !== o && at[x]).map(x => at[x]), l);
  }
  return { ...l, at };
}

/** The same places, give or take a pixel. */
export const sameFree = (a: FreeLayout | null | undefined, b: FreeLayout) =>
  !!a && FREE_IDS.every(id => a.at[id] && far(a.at[id], b.at[id]) < 1.5);
