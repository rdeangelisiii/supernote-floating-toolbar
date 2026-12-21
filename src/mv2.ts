/**
 * MV2: MagWrite with two boxes. A dashed frame on the page marks where the writing goes; you write
 * in a big box at the bottom, and each stroke lands in the frame, shrunk by the zoom. The box
 * shows only what's written in it, so nothing is loaded or refreshed: the page shows the result.
 *
 * Live (Settings > MV2): the pen is passed on to the page as you write, so NOTE draws the stroke
 * itself. Otherwise each stroke is added when the pen lifts (like MagWrite). Erasing in the box
 * removes strokes written in this session that it touches; NOTE's own eraser works on the page.
 * The native side is android/.../MV2Window.java.
 */
import { Dimensions, PixelRatio } from 'react-native';
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI, PointUtils } from 'sn-plugin-lib';
import { Toolbar, emitter } from './native';
import { getSettings, subscribeSettings, updateSettings } from './settings';
import { defaultPen, PEN_MARKER, sizeLabel } from './pens';
import { noteColor } from './magwrite';

type Pt = { x: number; y: number };
type Mv2Event =
  | { kind: 'stroke'; points: number[]; live: boolean }
  | { kind: 'erase'; points: number[] }
  | { kind: 'prefs'; zoom: number }
  | { kind: 'log'; text: string }
  | { kind: 'closed'; why: string };

export const mv2Diag = { open: 'not opened yet', write: 'nothing written yet', erase: 'nothing erased yet', live: 'not used yet' };

let open = false;
let page: { path: string; page: number; w: number; h: number; k: number } | null = null;
/** Strokes written this session: their number on the page and points in page pixels. */
let mine: { num: number; pts: Pt[] }[] = [];
let positional = true;
let queue: Promise<unknown> = Promise.resolve();
const enqueue = (job: () => Promise<unknown>) => {
  queue = queue.then(job, job);
  return queue;
};

function errText(res: any): string {
  if (!res) return 'no answer';
  if (res.error) return `code ${res.error.code ?? '?'}: ${res.error.message ?? 'no message'}`;
  if (res.success && res.result === false) return 'it answered false';
  return JSON.stringify(res).slice(0, 120);
}

function sendPen() {
  const pen = getSettings().lastPen ?? defaultPen();
  const mm = Number(sizeLabel(pen.type, pen.width)) || (pen.type === PEN_MARKER ? 3.0 : 0.3);
  Toolbar.mv2SetPen(mm, pen.color);
}

export async function toggleMV2(): Promise<string | null> {
  if (open || (await Toolbar.mv2IsOpen())) {
    Toolbar.mv2Close();
    open = false;
    return null;
  }
  const [pathRes, pageRes]: any[] = await Promise.all([PluginCommAPI.getCurrentFilePath(), PluginCommAPI.getCurrentPageNum()]);
  if (!pathRes?.success || !pathRes.result || typeof pageRes?.result !== 'number') return 'MV2 works in a note.';
  const path = String(pathRes.result), num = pageRes.result as number;
  const size: any = await PluginFileAPI.getPageSize(path, num);
  const w = size?.success && size.result?.width > 0 ? size.result.width : 0;
  const h = size?.success && size.result?.height > 0 ? size.result.height : 0;
  if (!w || !h) return "MV2 couldn't read the page size.";
  const screenW = Math.round(Dimensions.get('screen').width * PixelRatio.get()) || w;
  page = { path, page: num, w, h, k: w / screenW };
  mine = [];
  const s = getSettings();
  const shown = await Toolbar.mv2Open(s.mv2Size ?? 1, s.mv2Zoom ?? 3, s.mv2Live !== false, s.mv2Auto !== false);
  if (shown !== true) return String(shown);
  open = true;
  sendPen();
  mv2Diag.open = `page ${num + 1}, ${w}×${h}; ${s.mv2Live !== false ? 'live' : 'after each stroke'}, ${s.mv2Zoom ?? 3}×`;
  // How NOTE numbers the page's items (by place, or lasting numbers), for erasing later.
  void enqueue(async () => {
    try {
      await PluginNoteAPI.saveCurrentNote();
      const nl: any = await PluginFileAPI.getElementNumList(path, num);
      const list: number[] = nl?.success && Array.isArray(nl.result) ? nl.result : [];
      positional = list.length === 0 || list.every((n, i) => n === i);
    } catch {
      positional = true;
    }
  });
  return null;
}

function toNote(p: Pt): Pt {
  return PointUtils.androidPoint2Emr(p, { width: page!.w, height: page!.h });
}

/** After each stroke: add it to the page (the pen in use, at its own size). */
async function addStroke(xyp: number[]) {
  if (!page) return;
  const pen = getSettings().lastPen ?? defaultPen();
  const pagePts: Pt[] = [];
  const pressures: number[] = [];
  for (let i = 0; i + 2 < xyp.length; i += 3) {
    pagePts.push({ x: xyp[i] * page.k, y: xyp[i + 1] * page.k });
    pressures.push(Math.round(Math.max(0.05, Math.min(1, xyp[i + 2])) * 4095));
  }
  if (pagePts.length === 1) {
    pagePts.push({ x: pagePts[0].x + 1, y: pagePts[0].y });
    pressures.push(pressures[0]);
  }
  if (pagePts.length < 2) return;
  const pts = pagePts.map(toNote);
  try {
    const made: any = await PluginCommAPI.createElement(0);
    const el = made?.success ? made.result : null;
    if (!el?.stroke) {
      mv2Diag.write = `couldn't create a stroke (${errText(made)})`;
      return;
    }
    el.type = 0;
    el.pageNum = page.page;
    el.thickness = pen.width;
    el.stroke.penType = pen.type;
    el.stroke.penColor = noteColor(pen.type, pen.color);
    el.maxX = PointUtils.getRealMaxX({ width: page.w, height: page.h });
    el.maxY = PointUtils.getRealMaxY({ width: page.w, height: page.h });
    const okP = await el.stroke.points.setRange(0, pts.length, pts);
    if (!okP) for (let i = 0; i < pts.length; i++) await el.stroke.points.add(i, pts[i]);
    try {
      const okR = await el.stroke.pressures.setRange(0, pressures.length, pressures);
      if (!okR) for (let i = 0; i < pressures.length; i++) await el.stroke.pressures.add(i, pressures[i]);
    } catch {
      // pressures optional
    }
    const res: any = await PluginCommAPI.insertPageElements([el], page.page, null);
    if (!res?.success || res.result === false) mv2Diag.write = `NOTE refused the stroke (${errText(res)})`;
    else {
      mv2Diag.write = `added a stroke of ${pts.length} points`;
      await remember(pagePts, pts.length);
    }
    try {
      await el.recycle();
    } catch {
      // nothing to free
    }
  } catch (e) {
    mv2Diag.write = `failed (${String(e)})`;
  }
}

/** The stroke just made: keep its number for erasing in the box (only when it's clearly this one). */
async function remember(pts: Pt[], count: number | null) {
  try {
    const res: any = await PluginFileAPI.getLastElement();
    const el = res?.success ? res.result : null;
    if (el?.type !== 0 || typeof el.numInPage !== 'number' || mine.some(m => m.num === el.numInPage)) return;
    if (count !== null && (await el.stroke?.points?.size()) !== count) return;
    mine.push({ num: el.numInPage, pts });
  } catch {
    // can't be erased from the box (NOTE's eraser still works)
  }
}

/** Live: NOTE drew the stroke from the pen passed on. Check that it did, and keep its number. */
async function afterLive(xyp: number[]) {
  if (!page) return;
  await Toolbar.delay(350);
  const pts: Pt[] = [];
  for (let i = 0; i + 2 < xyp.length; i += 3) pts.push({ x: xyp[i] * page.k, y: xyp[i + 1] * page.k });
  const before = mine.length;
  await remember(pts, null);
  const stats = await Toolbar.mv2Stats();
  mv2Diag.live = `${mine.length > before ? 'NOTE drew the stroke' : 'no new stroke seen on the page (NOTE may not draw passed-on pen input: try "After each stroke")'}; ${stats}`;
}

function near(a: Pt[], path: Pt[], r: number): boolean {
  for (const p of a) for (const q of path) if (Math.abs(p.x - q.x) <= r && Math.abs(p.y - q.y) <= r) return true;
  return false;
}

async function erase(xy: number[]) {
  if (!page) return;
  const path: Pt[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) path.push({ x: xy[i] * page.k, y: xy[i + 1] * page.k });
  const r = Math.max(6, (page.w / 1404) * (300 / 25.4) * 1.0);
  const hit = mine.filter(m => near(m.pts, path, r));
  if (!hit.length) {
    mv2Diag.erase = 'nothing written here this session under the eraser (use NOTE\'s eraser on the page for older writing)';
    return;
  }
  const nums = hit.map(m => m.num);
  const res: any = await PluginCommAPI.deletePageElements(nums, page.page, null);
  if (!res?.success || res.result === false) {
    mv2Diag.erase = `NOTE refused (${errText(res)})`;
    return;
  }
  const gone = new Set(nums);
  mine = mine.filter(m => !gone.has(m.num));
  if (positional) {
    const sorted = [...nums].sort((a, b) => a - b);
    for (const m of mine) {
      let shift = 0;
      while (shift < sorted.length && sorted[shift] < m.num) shift++;
      m.num -= shift;
    }
  }
  mv2Diag.erase = `erased ${hit.length} stroke${hit.length === 1 ? '' : 's'}`;
  // NOTE may not redraw a deleted stroke at once: turn to the same page again.
  try {
    await PluginCommAPI.jumpToPage(page.page);
  } catch {
    // shown at the next redraw
  }
}

function onEvent(e: Mv2Event) {
  if (e.kind === 'stroke') void enqueue(() => (e.live ? afterLive(e.points) : addStroke(e.points)));
  else if (e.kind === 'erase') void enqueue(() => erase(e.points));
  else if (e.kind === 'prefs') updateSettings({ mv2Zoom: e.zoom });
  else if (e.kind === 'closed') {
    open = false;
    page = null;
    mine = [];
  }
}

/** Start listening (called once at startup). */
export function startMV2() {
  emitter.addListener('mv2Event', onEvent);
  subscribeSettings(() => {
    if (open) sendPen();
  });
}
