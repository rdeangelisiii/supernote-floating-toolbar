// Where the buttons sit in each shape, for the pictures in Settings > Layouts when Pen, Lasso or Eraser is
// turned off (with all three on, src/shapePictures.ts has them). The same rules as layoutFor in
// ToolbarView.java, in button steps.
import type { ShapeChoice } from './settings';

export type Spot = { id: string; x: number; y: number };
type Family = Exclude<ShapeChoice, 'auto' | 'user'>;

const STEP = 50, H = 26 / STEP, V = (46 * 0.92) / STEP, RT = Math.sqrt(3) / 2; // dp, at the medium size

/** core: the ones of P, L and E that are on; then S if it is; then the custom buttons' numbers. */
export function shapeSpots(fam: Family, turn: number, core: string[], settings: boolean, customs: string[]): Spot[] {
  const r = [...core, ...(settings ? ['S'] : []), ...customs]; // for the compact shapes
  const line = [...customs.slice(0, customs.length >= 2 ? 1 : 0), ...core, ...(settings ? ['S'] : []), ...customs.slice(customs.length >= 2 ? 1 : 0)];
  const n = r.length, out: Spot[] = [];
  const add = (id: string, x: number, y: number) => out.push({ id, x, y });
  const m = Math.floor(n / 2);
  if (n === 2 && fam === 'diamond') r.forEach((id, i) => add(id, 0, i));
  else if (n <= 2 && (fam === 'diamond' || fam === 'diamondWide')) r.forEach((id, i) => add(id, i, 0));
  else if (fam === 'diamondWide') {
    if (n === 3) {
      add(r[0], -V / 2, 0); add(r[1], V / 2, -H); add(r[2], V / 2, H);
    } else {
      add(r[0], -V, 0); add(r[1], 0, -H); add(r[3], V, 0); add(r[2], 0, H);
      if (n === 5) add(r[4], V + 1, 0);
      if (n >= 6) { add(r[5], V + 1, 0); add(r[4], -V - 1, 0); }
      if (n >= 7) add(r[6], V + 2, 0);
    }
  } else if (fam === 'diamond') {
    if (n === 3) {
      add(r[0], 0, -V / 2); add(r[2], H, V / 2); add(r[1], -H, V / 2);
    } else if (n >= 6) {
      add(r[0], 0, 0); add(r[2], 0.5, RT); add(r[4], 0.5, RT + 1); add(r[5], 0, 2 * RT + 1); add(r[3], -0.5, RT + 1); add(r[1], -0.5, RT);
      if (n >= 7) add(r[6], 0, 2 * RT + 2);
    } else {
      add(r[0], 0, -V); add(r[2], H, 0); add(r[3], 0, V); add(r[1], -H, 0);
      if (n === 5) add(r[4], 0, V + 1);
    }
  } else if (fam === 'block') r.forEach((id, i) => add(id, i % 2, Math.floor(i / 2)));
  else if (fam === 'tetris') {
    const bottom = n <= 3 ? r.slice(1) : r.slice(0, n - Math.max(1, n - 4)), top = n <= 3 ? r.slice(0, 1) : r.slice(bottom.length);
    const dy = (bottom.length - top.length) % 2 !== 0 ? -RT : -1;
    bottom.forEach((id, j) => add(id, j - (bottom.length - 1) / 2, 0));
    top.forEach((id, j) => add(id, j - (top.length - 1) / 2, dy));
  } else if (fam === 'line') line.forEach((id, i) => add(id, i, 0));
  else if (fam === 'corner') {
    const g = Math.SQRT1_2;
    line.forEach((id, i) => (n % 2 ? (i < m ? add(id, m - i, 0) : add(id, 0, i - m)) : i <= m - 1 ? add(id, g + m - 1 - i, 0) : add(id, 0, g + i - m)));
  } else {
    const short = Math.floor((n - 1) / 2), a = fam === 'l' ? n - 1 - short : short;
    line.forEach((id, i) => {
      const k = i - a;
      if (fam === 'l') add(id, Math.max(0, k), Math.min(0, k));
      else add(id, Math.min(0, k), -Math.max(0, k));
    });
  }
  return out.map(p => {
    let { x, y } = p;
    if (fam === 'corner') return { id: p.id, x: turn === 1 || turn === 2 ? -x : x, y: turn >= 2 ? -y : y };
    for (let i = 0; i < turn; i++) [x, y] = [-y, x];
    return { id: p.id, x, y };
  });
}
