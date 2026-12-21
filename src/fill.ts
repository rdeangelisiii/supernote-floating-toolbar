/**
 * Insert as handwriting (scan-line fill). A picture (or a PDF page made into one) is redrawn on the
 * open page as rows of needle-pen strokes in black, dark gray and light gray, centered and fit to
 * 90% of the page. Each stroke is real ink: erasable, lasso-able. Detail (Settings > Insert) sets
 * the row spacing; Clean-up removes shadows, ruled lines and specks first. The number of strokes is
 * capped: past it, the rows get coarser.
 */
import { PluginCommAPI, PluginFileAPI, PointUtils } from 'sn-plugin-lib';
import { Toolbar } from './native';
import { getSettings } from './settings';
import { sizesFor, PEN_NEEDLE, COLOR_BLACK } from './pens';
import { saveAndSettle, waitForNote } from './notewait';

const MAX_STROKES = 6000;
const MAX_POINTS = 400000;
/** Strokes per insert call (bigger batches: far fewer round trips to NOTE). */
const BATCH = 250;
/** Row spacing in pixels on a 1920-wide page, per detail setting. */
const STEP: Record<string, number> = { coarse: 6, medium: 4, fine: 3 };
/** Pixels per millimeter on the page (about 300 per inch). */
const PX_PER_MM = 11.8;
// Colors as stored in a note (the pen service's dark gray -101 is 157 in the note, light gray -102 is 201).
const SHADES = [COLOR_BLACK, 157, 201];

export const fillDiag = { last: 'not used yet' };

type Pt = { x: number; y: number };

/** The needle size closest to a stroke that just covers one row. */
function thicknessFor(stepPx: number): number {
  const want = (stepPx * 1.15) / PX_PER_MM;
  let best = sizesFor(PEN_NEEDLE)[0];
  for (const s of sizesFor(PEN_NEEDLE)) {
    if (Math.abs(Number(s.label) - want) < Math.abs(Number(best.label) - want)) best = s;
  }
  return best?.width ?? 200;
}

export async function insertFilled(file: string, cur: { path: string; page: number }, w: number, h: number): Promise<string | null> {
  const t0 = Date.now();
  let pw = w, ph = h;
  const size: any = await PluginFileAPI.getPageSize(cur.path, cur.page);
  if (size?.success && size.result?.width > 0) {
    pw = size.result.width;
    ph = size.result.height;
  }
  const s = getSettings();
  const detail = s.fillDetail ?? 'medium';
  const step = Math.max(2, Math.round((STEP[detail] ?? 4) * (pw / 1920)));
  const raw = await Toolbar.fillImage(file, Math.round(pw * 0.9), Math.round(ph * 0.9), step, s.fillCleanup !== false, MAX_STROKES, MAX_POINTS);
  if (raw.startsWith('error')) {
    fillDiag.last = raw;
    return raw.replace(/^error: /, '');
  }
  const res = JSON.parse(raw) as { w: number; h: number; step: number; strokes: number[][]; points: number; cut: number; timing: string };
  if (!res.strokes.length) {
    fillDiag.last = `nothing dark enough to draw (${res.timing})`;
    return 'nothing in the picture is dark enough to draw';
  }
  const t1 = Date.now();
  const ox = (pw - res.w) / 2, oy = (ph - res.h) / 2;
  const dims = { width: pw, height: ph };
  const thickness = thicknessFor(res.step);
  await saveAndSettle();
  let put = 0, failed = 0, last = '';
  let batch: any[] = [];
  const flush = async () => {
    if (!batch.length) return;
    const r: any = await PluginCommAPI.insertPageElements(batch, cur.page, null);
    if (r?.success && r.result !== false) put += batch.length;
    else {
      failed += batch.length;
      last = r?.error ? `code ${r.error.code}: ${r.error.message}` : 'refused';
    }
    for (const e of batch) {
      try {
        await e.recycle();
      } catch {
        // nothing to free
      }
    }
    batch = [];
  };
  for (const st of res.strokes) {
    const pts: Pt[] = [];
    for (let i = 1; i + 1 < st.length; i += 2) pts.push(PointUtils.androidPoint2Emr({ x: st[i] + ox, y: st[i + 1] + oy }, dims));
    if (pts.length < 2) continue;
    const made: any = await PluginCommAPI.createElement(0);
    const el = made?.success ? made.result : null;
    if (!el?.stroke) {
      last = "couldn't create a stroke";
      failed++;
      continue;
    }
    el.type = 0;
    el.pageNum = cur.page;
    el.layerNum = 0;
    el.thickness = thickness;
    el.stroke.penType = PEN_NEEDLE;
    el.stroke.penColor = SHADES[st[0]] ?? COLOR_BLACK;
    el.maxX = PointUtils.getRealMaxX(dims);
    el.maxY = PointUtils.getRealMaxY(dims);
    const okP = await el.stroke.points.setRange(0, pts.length, pts);
    if (!okP) for (let i = 0; i < pts.length; i++) await el.stroke.points.add(i, pts[i]);
    const pr = pts.map(() => 2000);
    try {
      const okR = await el.stroke.pressures.setRange(0, pr.length, pr);
      if (!okR) for (let i = 0; i < pr.length; i++) await el.stroke.pressures.add(i, pr[i]);
    } catch {
      // pressures optional
    }
    batch.push(el);
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  const t2 = Date.now();
  try {
    await saveAndSettle();
    await PluginCommAPI.reloadFile();
    await waitForNote(cur.page, 3000);
  } catch {
    // shown at the next redraw
  }
  fillDiag.last =
    `${put} strokes (${res.points} points, ${detail}, row step ${res.step} px, thickness ${thickness}) put on the page` +
    `${res.cut ? `, ${res.cut} left out (over the cap)` : ''}${failed ? `, ${failed} refused (${last})` : ''}; ` +
    `prepare ${t1 - t0} ms (${res.timing}), insert ${t2 - t1} ms, total ${Date.now() - t0} ms`;
  if (put === 0) return `NOTE refused the strokes (${last})`;
  return failed ? `put ${put} strokes; ${failed} couldn't be (${last})` : null;
}
