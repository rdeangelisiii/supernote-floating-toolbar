/**
 * MagWrite: a magnifying box for writing small. The box (android/.../MagWriteWindow.java) shows
 * the page under it enlarged; strokes written in it come here in page pixels, are turned into
 * NOTE strokes and added to the page. Erasing in the box removes the page's strokes it touches
 * (stroke eraser) or that lie inside the loop (region eraser).
 *
 * Kept apart from the toolbar (it only reads the pen in use), so it can become its own plugin.
 * Everything here is through the official plugin library, except the gestures (Capture's input
 * monitor) and the no-ink area under the box.
 */
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI, PointUtils } from 'sn-plugin-lib';
import { onMagEvent, onMagGesture, Toolbar, type MagEvent } from './native';
import { getSettings, subscribeSettings, updateSettings, type Settings } from './settings';
import { COLOR_DARK_GRAY, COLOR_LIGHT_GRAY, defaultPen, PEN_MARKER, sizeLabel } from './pens';
import { pagePicture, pictureFolder } from './pictures';
import { waitForNote, withTimeout } from './notewait';

type Pt = { x: number; y: number };

/** Last results, for the MagWrite tab. */
export const magDiag = {
  open: 'not opened yet',
  write: 'nothing written yet',
  erase: 'nothing erased yet',
  points: 'not checked yet',
  folder: 'not used yet',
  redraw: 'not needed yet',
  gesture: 'none yet',
  /** The latest things the box did, newest first. */
  log: [] as string[],
};
const diagListeners = new Set<() => void>();
type DiagKey = Exclude<keyof typeof magDiag, 'log'>;
function diag(key: DiagKey, text: string) {
  magDiag[key] = text;
  diagListeners.forEach(l => l());
}
/** Add a line to the event log (the last 8 are kept). */
function event(text: string) {
  const t = new Date();
  const hh = `${t.getHours()}`.padStart(2, '0'), mm = `${t.getMinutes()}`.padStart(2, '0'), ss = `${t.getSeconds()}`.padStart(2, '0');
  magDiag.log = [`${hh}:${mm}:${ss} ${text}`, ...magDiag.log].slice(0, 8);
  diagListeners.forEach(l => l());
}
export function watchMagDiag(cb: () => void): () => void {
  diagListeners.add(cb);
  return () => diagListeners.delete(cb);
}

function errText(res: any): string {
  if (!res) return 'no answer';
  if (res.error) return `code ${res.error.code ?? '?'}: ${res.error.message ?? 'no message'}`;
  if (res.success && res.result === false) return 'it answered false';
  return JSON.stringify(res).slice(0, 120);
}

// ------------------------------------------------------------------ state

let open = false;
let page: { path: string; page: number; w: number; h: number } | null = null;
let pictureFlip = false; // two picture files in turn, so an old file is never shown as the new one
let pictureShown = false; // a picture of this page is in the box
/** Strokes sent by the box since it opened (the box numbers them the same way), and how many
 * of them NOTE has been asked to add so far. */
let strokesSeen = 0;
let strokesDone = 0;
/** The page changed since NOTE last redrew it. */
let dirty = false;
/** Stroke points in the note: EMR (the pen's own large grid, the usual) or page pixels. */
let emr = true;
/** Pressure scale of the note's strokes (NOTE's own use 0..4095; checked on open). */
let pressureMax = 4095;

// One page change at a time, in order.
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

// ------------------------------------------------------------------ open / close

/** Open the box centered at x, y (screen; -1: the default place), or close it if it's open. */
export async function toggleMagWrite(x = -1, y = -1): Promise<string | null> {
  if (open || (await Toolbar.magIsOpen())) {
    closeMagWrite();
    return null;
  }
  return openMagWrite(x, y);
}

export async function openMagWrite(x = -1, y = -1): Promise<string | null> {
  const s = getSettings();
  const [pathRes, pageRes]: any[] = await Promise.all([PluginCommAPI.getCurrentFilePath(), PluginCommAPI.getCurrentPageNum()]);
  if (!pathRes?.success || !pathRes.result || !pageRes?.success || typeof pageRes.result !== 'number') {
    diag('open', `no note open (${errText(pathRes)})`);
    return 'MagWrite works in a note.';
  }
  const path: string = pathRes.result;
  const num: number = pageRes.result;
  const sizeRes: any = await PluginFileAPI.getPageSize(path, num);
  const w = sizeRes?.success && sizeRes.result?.width > 0 ? sizeRes.result.width : 0;
  const h = sizeRes?.success && sizeRes.result?.height > 0 ? sizeRes.result.height : 0;
  if (!w || !h) {
    diag('open', `couldn't read the page size (${errText(sizeRes)})`);
    return "MagWrite couldn't read the page size.";
  }
  page = { path, page: num, w, h };
  pictureShown = false;
  const shown = await Toolbar.magOpen(x, y, s.magSize ?? 1, s.magZoom ?? 2, !!s.magRegion);
  if (shown !== true) {
    diag('open', String(shown));
    return String(shown);
  }
  open = true;
  strokesSeen = 0;
  strokesDone = 0;
  dirty = false;
  sendPen(s);
  sendTool();
  startFallbackRefresh();
  event(`opened on page ${num + 1}, tool: ${boxTool()}`);
  diag('open', `page ${num + 1}, ${w}×${h}; loading the picture`);
  void waitForNote(num, 2500).then(() => refreshPicture());
  void enqueue(checkPointFormat);
  // Read the page's strokes once now, so the first erase doesn't wait for it.
  strokeCache = null;
  void enqueue(() => pageStrokes().then(() => undefined));
  return null;
}

export function closeMagWrite() {
  open = false;
  Toolbar.magClose();
}

// ------------------------------------------------------------------ the selected tool
// The box follows the tool selected on the toolbar or in NOTE (the toolbar reports it).

let tool: 'pen' | 'eraser' | 'lasso' | null = 'pen';

/** The toolbar's tool changed (pen, eraser, lasso; null: something else, treated as the pen). */
export function magToolChanged(t: string | null) {
  tool = t === 'eraser' || t === 'lasso' ? t : 'pen';
  if (open) sendTool();
}

function boxTool(): 'pen' | 'erase' | 'region' | 'lasso' {
  if (tool === 'lasso') return 'lasso';
  if (tool === 'eraser') return getSettings().eraserMode === 'region' ? 'region' : 'erase';
  return 'pen';
}

let sentTool = '';
function sendTool() {
  const t = boxTool();
  if (t !== sentTool || !open) event(`tool: ${t === 'erase' ? 'eraser' : t === 'region' ? 'region eraser' : t}`);
  sentTool = t;
  Toolbar.magSetTool(t);
}

// Without Capture's input monitor the box can't tell when the page is written on outside it, so
// it refreshes its picture every few seconds instead.
let fallbackTimer: ReturnType<typeof setInterval> | null = null;
async function startFallbackRefresh() {
  if (fallbackTimer) clearInterval(fallbackTimer);
  fallbackTimer = null;
  if (await Toolbar.monitorRunning()) return;
  fallbackTimer = setInterval(() => {
    if (!open) {
      if (fallbackTimer) clearInterval(fallbackTimer);
      fallbackTimer = null;
      return;
    }
    void refreshPicture();
  }, 5000);
}

/** The box draws new strokes at the pen's real size, in its color (the page gets them shrunk by the zoom). */
function sendPen(s: Settings) {
  const pen = s.lastPen ?? defaultPen();
  const mm = Number(sizeLabel(pen.type, pen.width)) || (pen.type === PEN_MARKER ? 3.0 : 0.3);
  Toolbar.magSetPen(mm, pen.color, pen.type === PEN_MARKER, s.magFingerMove !== false);
}

/**
 * The color code a stroke is stored with in the note. The pen service's codes differ: dark gray
 * -101 is 157 in the note, light gray -102 is 201. Markers are stored one higher (1, 158, 202),
 * as read from a page in the MagWrite tab's Stroke format.
 */
export function noteColor(type: number, color: number): number {
  let base = color === COLOR_DARK_GRAY ? 157 : color === COLOR_LIGHT_GRAY ? 201 : color;
  if (base === 1 || base === 158 || base === 202) base -= 1; // already a marker's code
  return type === PEN_MARKER && base !== 254 ? base + 1 : base;
}

/** The pen is over the box: the picture isn't refreshed meanwhile (it would slow the writing). */
let penInBox = false;
let refreshWhenPenLeaves = false;

// The picture refresh runs on its own, never in the strokes' queue: strokes never wait for it.
let refreshing = false;
let refreshAgain = false;

/** Save the note and show its current picture in the box. */
async function refreshPicture() {
  if (!open || !page) return;
  if (penInBox) {
    refreshWhenPenLeaves = true;
    return;
  }
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  try {
    const p = page;
    const upTo = strokesDone; // strokes NOTE has been asked to add before this save
    await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
    // NOTE sometimes never answers: give up after a few seconds and try once more.
    let res: { path?: string; error?: string } = {};
    for (let attempt = 0; attempt < 2 && open && page === p; attempt++) {
      pictureFlip = !pictureFlip;
      res = await withTimeout(pagePicture(p.path, p.page, pictureFlip ? 'magwrite-page-a.png' : 'magwrite-page-b.png'), 5000, {
        error: 'NOTE took too long',
      });
      if (res.path) break;
    }
    diag('folder', pictureFolder);
    if (!res.path) {
      diag('open', `page picture failed (${res.error})`);
      if (open && page === p && !pictureShown) Toolbar.magMessage("Couldn't load this page");
    } else if (open && page === p) {
      pictureShown = true;
      Toolbar.magSetPage(res.path, p.w, p.h, upTo);
      if (magDiag.open.endsWith('loading the picture')) diag('open', `page ${p.page + 1}, ${p.w}×${p.h}`);
    }
  } catch (e) {
    diag('open', `page picture failed (${String(e)})`);
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      refreshSoon(500);
    }
  }
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
/** Refresh the picture once writing pauses (each refresh saves the note and redraws). */
function refreshSoon(ms = 1500) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshPicture();
  }, ms);
}

/**
 * NOTE adds the strokes but may not show them until something else changes: turn to the same
 * page again so it redraws (if that fails, reload the note).
 */
async function redrawNote(p: { page: number } | null, why: string) {
  if (!p || !dirty) return;
  dirty = false;
  try {
    const j: any = await PluginCommAPI.jumpToPage(p.page);
    if (j?.success && j.result !== false) {
      diag('redraw', `turned to the same page (${why})`);
      return;
    }
    const r: any = await PluginCommAPI.reloadFile();
    diag('redraw', r?.success && r.result !== false ? `reloaded the note (${why})` : `failed (${errText(j)}; ${errText(r)})`);
  } catch (e) {
    diag('redraw', `failed (${String(e)})`);
  }
}

/** Look at one of the page's strokes to tell how points and pressures are stored. */
async function checkPointFormat() {
  if (!page) return;
  try {
    const res: any = await PluginFileAPI.getElements(page.page, page.path);
    const list: any[] = res?.success && Array.isArray(res.result) ? res.result : [];
    const st = list.find(e => e?.type === 0 && e.stroke?.points);
    if (!st) {
      diag('points', 'no strokes on this page to check; assuming the pen grid (EMR)');
      return;
    }
    const n = Math.min(await st.stroke.points.size(), 50);
    const pts: Pt[] = await st.stroke.points.getRange(0, n);
    const maxX = Math.max(...pts.map(p => p.x)), maxY = Math.max(...pts.map(p => p.y));
    emr = maxX > page.w * 1.2 || maxY > page.h * 1.2;
    let pmax = 0;
    try {
      const pn = Math.min(await st.stroke.pressures.size(), 50);
      const pr: number[] = await st.stroke.pressures.getRange(0, pn);
      pmax = Math.max(0, ...pr);
    } catch {
      // no pressures
    }
    if (pmax > 0 && pmax <= 1.001) pressureMax = 1;
    // Each different kind of stroke on the page: pen type / color code / thickness.
    const kinds: string[] = [];
    for (const e of list) {
      if (e?.type !== 0 || !e.stroke) continue;
      const k = `${e.stroke.penType}/${e.stroke.penColor}/${e.thickness}`;
      if (!kinds.includes(k)) kinds.push(k);
      if (kinds.length >= 12) break;
    }
    diag('points', `${emr ? 'pen grid (EMR)' : 'page pixels'}; pressure up to ${pmax || '?'}; strokes (type/color/thickness): ${kinds.join(', ')}`);
  } catch (e) {
    diag('points', `check failed (${String(e)})`);
  }
}

// ------------------------------------------------------------------ coordinates

function toNote(p: Pt): Pt {
  if (!emr || !page) return p;
  return PointUtils.androidPoint2Emr(p, { width: page.w, height: page.h });
}

function fromNote(p: Pt): Pt {
  if (!emr || !page) return p;
  return PointUtils.emrPoint2Android(p, { width: page.w, height: page.h });
}

// ------------------------------------------------------------------ writing

async function addStroke(xyp: number[]) {
  if (!page) return;
  const pen = getSettings().lastPen ?? defaultPen();
  const pts: Pt[] = [];
  const pressures: number[] = [];
  const pagePts: Pt[] = [];
  for (let i = 0; i + 2 < xyp.length; i += 3) {
    pagePts.push({ x: xyp[i], y: xyp[i + 1] });
    pts.push(toNote({ x: xyp[i], y: xyp[i + 1] }));
    pressures.push(Math.round(Math.max(0.05, Math.min(1, xyp[i + 2])) * pressureMax));
  }
  if (pts.length === 0) return;
  if (pts.length === 1) {
    pts.push({ x: pts[0].x + 1, y: pts[0].y });
    pressures.push(pressures[0]);
  }
  try {
    const made: any = await PluginCommAPI.createElement(0);
    const el = made?.success ? made.result : null;
    if (!el?.stroke) {
      diag('write', `couldn't create a stroke (${errText(made)})`);
      return;
    }
    el.type = 0;
    el.pageNum = page.page;
    // The box shows the pen at its real size, so on the page the stroke is that size shrunk by the zoom.
    const zoom = getSettings().magZoom || 2;
    const thickness = Math.max(100, Math.round(pen.width / zoom));
    const color = noteColor(pen.type, pen.color);
    el.thickness = thickness;
    el.stroke.penType = pen.type;
    el.stroke.penColor = color;
    if (emr) {
      el.maxX = PointUtils.getRealMaxX({ width: page.w, height: page.h });
      el.maxY = PointUtils.getRealMaxY({ width: page.w, height: page.h });
    } else {
      el.maxX = page.w;
      el.maxY = page.h;
    }
    const okP = await el.stroke.points.setRange(0, pts.length, pts);
    if (!okP) for (let i = 0; i < pts.length; i++) await el.stroke.points.add(i, pts[i]);
    try {
      const okR = await el.stroke.pressures.setRange(0, pressures.length, pressures);
      if (!okR) for (let i = 0; i < pressures.length; i++) await el.stroke.pressures.add(i, pressures[i]);
    } catch {
      // pressures optional
    }
    const res: any = await PluginCommAPI.insertPageElements([el], page.page, null);
    if (!res?.success || res.result === false) {
      diag('write', `NOTE refused the stroke (${errText(res)})`);
      event(`stroke refused (${errText(res)})`);
    } else {
      diag('write', `added a stroke of ${pts.length} points (type ${pen.type}, color ${color}, thickness ${thickness} = ${pen.width} / ${zoom}×)`);
      event(`wrote a stroke (type ${pen.type}, color ${color}, thickness ${thickness})`);
      // Keep our own copy for erasing (no re-reading the page): its number from NOTE, its points as written.
      await rememberStroke(thickness, pagePts);
      dirty = true;
    }
    try {
      await el.recycle();
    } catch {
      // nothing to free
    }
  } catch (e) {
    diag('write', `failed (${String(e)})`);
  }
  // No picture refresh after writing: the box already shows the stroke as written.
}

/** The stroke just added: its number on the page goes into the erase copy (and its kept thickness to Diagnostics). */
async function rememberStroke(sent: number, pts: Pt[]) {
  try {
    const res: any = await PluginFileAPI.getLastElement();
    const el = res?.success ? res.result : null;
    const t = el?.thickness;
    if (typeof t === 'number' && t !== sent) event(`NOTE kept thickness ${t} (sent ${sent})`);
    // Only trusted when it's really this stroke (same number of points), else the copy is read again.
    let same = false;
    try {
      same = typeof el?.numInPage === 'number' && (await el.stroke?.points?.size()) === pts.length;
    } catch {
      same = false;
    }
    if (strokeCache && same) strokeCache.push({ num: el.numInPage, pts });
    else strokeCache = null; // read again at the next erase
  } catch {
    strokeCache = null;
  }
}

// ------------------------------------------------------------------ erasing

/** The page's strokes in page pixels, read once and kept until the page changes. */
let strokeCache: { num: number; pts: Pt[] }[] | null = null;
let numsPositional = true;

async function pageStrokes(): Promise<{ num: number; pts: Pt[] }[]> {
  if (strokeCache) return strokeCache;
  if (!page) return [];
  await PluginNoteAPI.saveCurrentNote();
  const res: any = await PluginFileAPI.getElements(page.page, page.path);
  const list: any[] = res?.success && Array.isArray(res.result) ? res.result : [];
  const out: { num: number; pts: Pt[] }[] = [];
  for (const e of list) {
    if (e?.type !== 0 || !e.stroke?.points || typeof e.numInPage !== 'number') continue;
    try {
      const n = await e.stroke.points.size();
      const pts: Pt[] = await e.stroke.points.getRange(0, n);
      out.push({ num: e.numInPage, pts: pts.map(fromNote) });
    } catch {
      // unreadable stroke: skip
    }
  }
  // How NOTE numbers items: by their place on the page (0, 1, 2, …) or by a lasting number.
  try {
    const nl: any = await PluginFileAPI.getElementNumList(page.path, page.page);
    const list: number[] = nl?.success && Array.isArray(nl.result) ? nl.result : [];
    numsPositional = list.length === 0 || list.every((n, i) => n === i);
  } catch {
    numsPositional = true;
  }
  strokeCache = out;
  return out;
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Whether a stroke's line comes within r of the eraser's path (both checked as lines, not dots). */
export function touches(pts: Pt[], path: Pt[], r: number): boolean {
  if (pts.length === 0) return false;
  const near = (p: Pt, line: Pt[]) => {
    if (line.length === 1) return Math.hypot(p.x - line[0].x, p.y - line[0].y) <= r;
    for (let i = 1; i < line.length; i++) if (distToSegment(p, line[i - 1], line[i]) <= r) return true;
    return false;
  };
  return pts.some(p => near(p, path)) || path.some(p => near(p, pts));
}

function inside(p: Pt, poly: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

async function erase(xy: number[], region: boolean) {
  if (!page) return;
  const path: Pt[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) path.push({ x: xy[i], y: xy[i + 1] });
  if (path.length === 0) return;
  try {
    // The eraser reaches about 1.5 mm from its path (page pixels: about 300 per inch on a page
    // 1404 wide, scaled for other pages).
    const radius = Math.max(6, (page.w / 1404) * 300 / 25.4 * 1.5);
    const find = (strokes: { num: number; pts: Pt[] }[]) =>
      strokes.filter(s => {
        if (region) {
          if (path.length < 3) return false;
          const inCount = s.pts.filter(p => inside(p, path)).length;
          return s.pts.length > 0 && inCount / s.pts.length >= 0.9;
        }
        return touches(s.pts, path, radius);
      });
    let hit = find(await pageStrokes());
    if (hit.length === 0) {
      // NOTE may not have saved the latest strokes yet: save, wait a moment and read again.
      strokeCache = null;
      await new Promise(r => setTimeout(r, 400));
      hit = find(await pageStrokes());
    }
    if (hit.length === 0) {
      diag('erase', 'nothing under the eraser');
      event(`${region ? 'region erase' : 'erase'}: nothing under it`);
      return;
    }
    const t0 = Date.now();
    const nums = hit.map(s => s.num);
    const res: any = await PluginCommAPI.deletePageElements(nums, page.page, null);
    if (!res?.success || res.result === false) {
      diag('erase', `NOTE refused (${errText(res)})`);
      strokeCache = null;
    } else {
      // Gone from the box at once (painted out), and from our copy without reading the page again.
      Toolbar.magErased(
        hit.map(s => s.pts.flatMap(p => [p.x, p.y])),
        radius * 1.6,
      );
      await forgetStrokes(nums);
      diag('erase', `erased ${hit.length} stroke${hit.length === 1 ? '' : 's'} in ${Date.now() - t0} ms`);
      event(`${region ? 'region erase' : 'erase'}: removed ${hit.length} stroke${hit.length === 1 ? '' : 's'}`);
      dirty = true;
    }
  } catch (e) {
    diag('erase', `failed (${String(e)})`);
    strokeCache = null;
  }
  // The real page picture later, once the pen has been away a while.
  refreshSoon(6000);
}

/**
 * Take deleted strokes out of our copy. If NOTE numbers items by their place on the page (0, 1, 2,
 * …), the ones after a deleted item move up, so they're renumbered.
 */
async function forgetStrokes(nums: number[]) {
  if (!strokeCache) return;
  const gone = new Set(nums);
  const left = strokeCache.filter(s => !gone.has(s.num));
  if (numsPositional) {
    const sorted = [...nums].sort((a, b) => a - b);
    for (const s of left) {
      let shift = 0;
      while (shift < sorted.length && sorted[shift] < s.num) shift++;
      s.num -= shift;
    }
  }
  strokeCache = left;
}

// ------------------------------------------------------------------ lasso

/** Lasso a rectangle around the loop drawn in the box (a plugin can only lasso rectangles). */
async function lasso(xy: number[]) {
  if (!page) return;
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) {
    xs.push(xy[i]);
    ys.push(xy[i + 1]);
  }
  if (xs.length < 2) return;
  const rect = {
    left: Math.round(Math.min(...xs)),
    top: Math.round(Math.min(...ys)),
    right: Math.round(Math.max(...xs)),
    bottom: Math.round(Math.max(...ys)),
  };
  try {
    await PluginNoteAPI.saveCurrentNote();
    const res: any = await PluginCommAPI.lassoElements(rect);
    event(res?.success && res.result !== false ? 'lassoed a rectangle around the loop' : `lasso failed (${errText(res)})`);
  } catch (e) {
    event(`lasso failed (${String(e)})`);
  }
}

// ------------------------------------------------------------------ wiring

function onEvent(e: MagEvent) {
  if (e.kind === 'stroke') {
    strokesSeen++;
    const no = strokesSeen;
    void enqueue(async () => {
      await addStroke(e.points);
      strokesDone = Math.max(strokesDone, no);
    });
  } else if (e.kind === 'lasso') {
    void enqueue(() => lasso(e.points));
  } else if (e.kind === 'outside') {
    // Written or erased on the page outside the box: refresh the picture once the pen pauses.
    if (open) refreshSoon(1200);
  } else if (e.kind === 'pen') {
    penInBox = e.near;
    if (!e.near && refreshWhenPenLeaves) {
      refreshWhenPenLeaves = false;
      refreshSoon(300);
    }
  } else if (e.kind === 'moved') {
    const p = page;
    event('box moved');
    void enqueue(() => redrawNote(p, 'box moved'));
    refreshSoon(600);
  }
  else if (e.kind === 'erase') void enqueue(() => erase(e.points, e.region));
  else if (e.kind === 'prefs') updateSettings({ magZoom: e.zoom, magRegion: e.region });
  else if (e.kind === 'closed') {
    const p = page;
    event(`closed${e.why && e.why !== 'closed' ? ` (${e.why})` : ''}`);
    if (e.why === 'closed' || e.why === '') void enqueue(() => redrawNote(p, 'box closed'));
    open = false;
    page = null;
    strokeCache = null;
    penInBox = false;
    refreshWhenPenLeaves = false;
  }
}

function configure(s: Settings) {
  Toolbar.magConfig(!!s.magOn, !!s.magTwo, s.magThree !== false);
}

/** Start listening (called once from index.js). */
export function startMagWrite() {
  onMagEvent(onEvent);
  onMagGesture(g => {
    diag('gesture', `${g.gesture === 'open' ? 'spread' : 'pinch'} at ${g.x}, ${g.y}`);
    if (!getSettings().magOn) return;
    if (g.gesture === 'open' && !open) void openMagWrite(g.x, g.y);
    else if (g.gesture === 'close' && open) closeMagWrite();
  });
  configure(getSettings());
  let last = '';
  subscribeSettings(s => {
    const key = `${s.magOn}|${s.magTwo}|${s.magThree}`;
    if (key !== last) {
      last = key;
      configure(s);
    }
    if (open) {
      sendPen(s);
      sendTool(); // the eraser type may have changed
    }
  });
}
