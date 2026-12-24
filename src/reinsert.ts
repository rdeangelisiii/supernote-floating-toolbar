/**
 * Putting page items back (Restore page, Insert as handwriting): fixes for what NOTE gets wrong.
 * - Pictures read from a page have page number -1, which NOTE then refuses: every item gets the page.
 * - NOTE doubles circle and ellipse radii when they're put back: they're halved first. Afterwards the
 *   page is read again; if NOTE has stopped doubling (a fixed NOTE), the shapes are corrected and the
 *   halving is turned off for good (and back on if the doubling returns).
 */
import { freeElements } from './elements';
import { PluginCommAPI, PluginFileAPI } from 'sn-plugin-lib';
import { Toolbar } from './native';
import { getSettings, updateSettings } from './settings';

const ELLIPSES = ['GEO_circle', 'GEO_ellipse'];

/** A circle or ellipse as it was before being put back: its center and both radii. */
export type KeptShape = { cx: number; cy: number; a: number; b: number };

export type Prepared = { list: any[]; shapes: KeptShape[]; missingPictures: number; halved: any[] };

function isEllipse(e: any): boolean {
  return e?.type === 700 && ELLIPSES.includes(e.geometry?.type) && e.geometry?.ellipseCenterPoint;
}

/**
 * Ready a list of items read from a page to be put back on `page` (layer too, if given). Pictures
 * whose file is gone are left out (counted in missingPictures).
 */
export async function prepareForInsert(items: any[], page: number, layer?: number): Promise<Prepared> {
  const halve = (getSettings().geoRadiusFix ?? 'halve') === 'halve';
  const list: any[] = [];
  const shapes: KeptShape[] = [];
  const halved: any[] = [];
  let missingPictures = 0;
  for (const e of items) {
    if (!e) continue;
    if (e.type === 200) {
      const file = e.picture?.picturePath;
      if (typeof file === 'string' && file && !(await Toolbar.fileExists(file))) {
        missingPictures++;
        continue;
      }
    }
    e.pageNum = page;
    if (layer !== undefined) e.layerNum = layer;
    if (isEllipse(e)) {
      const g = e.geometry;
      shapes.push({ cx: g.ellipseCenterPoint.x, cy: g.ellipseCenterPoint.y, a: g.ellipseMajorAxisRadius, b: g.ellipseMinorAxisRadius });
      if (halve) {
        g.ellipseMajorAxisRadius = g.ellipseMajorAxisRadius / 2;
        g.ellipseMinorAxisRadius = g.ellipseMinorAxisRadius / 2;
        halved.push(e);
      }
    }
    list.push(e);
  }
  return { list, shapes, missingPictures, halved };
}

/** Put halved radii back, when nothing could be inserted (so a backup stays as it was). */
export function undoPrepare(p: Prepared): void {
  for (const e of p.halved) {
    e.geometry.ellipseMajorAxisRadius *= 2;
    e.geometry.ellipseMinorAxisRadius *= 2;
  }
}

/**
 * After putting shapes back (and saving): read the page, and fix any circle or ellipse that isn't the
 * size it was. Returns a line for Diagnostics.
 */
export async function checkShapes(path: string, page: number, kept: KeptShape[]): Promise<string> {
  if (kept.length === 0) return 'no circles or ellipses';
  const res: any = await PluginFileAPI.getElements(page, path);
  if (!res?.success || !Array.isArray(res.result)) return "couldn't read the page to check the shapes";
  const fix: any[] = [];
  let right = 0, half = 0, double = 0;
  for (const k of kept) {
    const e = (res.result as any[]).find(
      x => isEllipse(x) && Math.abs(x.geometry.ellipseCenterPoint.x - k.cx) <= 3 && Math.abs(x.geometry.ellipseCenterPoint.y - k.cy) <= 3,
    );
    if (!e) continue;
    const g = e.geometry;
    const r = g.ellipseMajorAxisRadius / (k.a || 1);
    if (Math.abs(r - 1) < 0.1) {
      right++;
      continue;
    }
    if (Math.abs(r - 0.5) < 0.1) half++;
    else if (Math.abs(r - 2) < 0.2) double++;
    else continue;
    g.ellipseMajorAxisRadius = k.a;
    g.ellipseMinorAxisRadius = k.b;
    fix.push(e);
  }
  // Half size: NOTE no longer doubles, so stop halving. Double: it does, so halve from now on.
  if (half > 0) updateSettings({ geoRadiusFix: 'none' });
  else if (double > 0) updateSettings({ geoRadiusFix: 'halve' });
  let fixed = '';
  if (fix.length) {
    const byLayer = new Map<number, any[]>();
    for (const e of fix) {
      const l = typeof e.layerNum === 'number' ? e.layerNum : 0;
      byLayer.set(l, [...(byLayer.get(l) ?? []), e]);
    }
    let ok = 0;
    for (const [layer, els] of byLayer) {
      const m: any = await PluginCommAPI.modifyPageElements(els, page, layer);
      if (m?.success && m.result !== false) ok += els.length;
    }
    fixed = `; corrected ${ok} of ${fix.length}`;
  }
  freeElements(res.result);
  return `shapes: ${right} right size, ${half} half size, ${double} double size${fixed}; halving ${getSettings().geoRadiusFix === 'halve' ? 'on' : 'off'}`;
}
