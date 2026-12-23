/**
 * MV2: MagWrite with two boxes. A dashed frame on the page marks where the writing goes; you write
 * in a big box that shows the page under the frame, magnified, and each stroke lands in the frame,
 * shrunk by the zoom.
 *
 * The page picture is made when the box opens, when the frame is let go after dragging
 * (or moved with the box's arrows) and after erasing, never after each stroke, and only while the pen is away.
 * Strokes are added when the pen lifts. Live pen (Settings > MV2, experimental) passes the pen on
 * to the page instead, so NOTE draws the stroke itself; if NOTE doesn't, the stroke is added the
 * usual way and Live is left off until the box is opened again.
 * The native side is android/.../MV2Window.java.
 */
import { Dimensions, PixelRatio } from 'react-native';
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI, PointUtils } from 'sn-plugin-lib';
import { Toolbar, emitter } from './native';
import { getSettings, subscribeSettings, updateSettings } from './settings';
import { defaultPen, PEN_MARKER, sizeLabel } from './pens';
import { noteColor, touches } from './magwrite';
import { waitForNote, withTimeout } from './notewait';
import { pagePicture } from './pictures';

type Pt = { x: number; y: number };
type Mv2Event =
  | { kind: 'stroke'; points: number[]; live: boolean }
  | { kind: 'erase'; points: number[] }
  | { kind: 'prefs'; zoom: number }
  | { kind: 'placed' }
  | { kind: 'pen'; near: boolean }
  | { kind: 'log'; text: string }
  | { kind: 'closed'; why: string };

export const mv2Diag = { open: 'not opened yet', write: 'nothing written yet', erase: 'nothing erased yet', live: 'not used yet', picture: 'not loaded yet' };

let open = false;
let page: { path: string; page: number; w: number; h: number; k: number } | null = null;
type Stroke = { num: number; pts: Pt[]; width: number };
/** The page's strokes in page pixels, for erasing: read when first needed, forgotten when the page changes. */
let strokes: Stroke[] | null = null;
/** NOTE numbers items by their place on the page (they move up when one is deleted), or for good. */
let positional = true;
/** Strokes the box has sent since it opened (it counts them the same way), and how many are on the page. */
let seen = 0;
let done = 0;
/** The page was changed and NOTE may not have redrawn it. */
let dirty = false;
/** Live pen turned out not to work since the box opened: add the strokes instead. */
let liveOff = false;
let penNear = false;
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
  Toolbar.mv2SetPen(mm, pen.color, pen.type === PEN_MARKER);
}

export async function toggleMV2(): Promise<string | null> {
  if (open || (await Toolbar.mv2IsOpen())) {
    Toolbar.mv2Close();
    open = false;
    return null;
  }
  const got = await currentPage();
  if (typeof got === 'string') return got;
  page = got;
  strokes = null;
  seen = done = 0;
  dirty = false;
  liveOff = false;
  penNear = false;
  refreshWaiting = false;
  const s = getSettings();
  const shown = await Toolbar.mv2Open(s.mv2Size ?? 1, s.mv2Zoom ?? 3, !!s.mv2LivePen, !!s.mv2Advance);
  if (shown !== true) return String(shown);
  open = true;
  sendPen();
  if (s.mv2LivePen) void enqueue(markNewest);
  mv2Diag.open = `page ${got.page + 1}, ${got.w}×${got.h}; ${s.mv2LivePen ? 'live' : 'after each stroke'}, ${s.mv2Zoom ?? 3}×`;
  void waitForNote(got.page, 2500).then(() => refreshPicture());
  return null;
}

type Page = { path: string; page: number; w: number; h: number; k: number };

/** The page showing now, or why MV2 can't use it. */
async function currentPage(): Promise<Page | string> {
  const [pathRes, pageRes]: any[] = await Promise.all([PluginCommAPI.getCurrentFilePath(), PluginCommAPI.getCurrentPageNum()]);
  if (!pathRes?.success || !pathRes.result || typeof pageRes?.result !== 'number') return 'MV2 works in a note.';
  const path = String(pathRes.result), num = pageRes.result as number;
  if (page && page.path === path && page.page === num) return page;
  const size: any = await PluginFileAPI.getPageSize(path, num);
  const w = size?.success && size.result?.width > 0 ? size.result.width : 0;
  const h = size?.success && size.result?.height > 0 ? size.result.height : 0;
  if (!w || !h) return "MV2 couldn't read the page size.";
  const screenW = Math.round(Dimensions.get('screen').width * PixelRatio.get()) || w;
  return { path, page: num, w, h, k: w / screenW };
}

/** If the page was turned since, go on with the one showing now (its picture is loaded next). */
async function followPage(): Promise<void> {
  const now = await currentPage();
  if (typeof now === 'string' || !page || now === page) return;
  page = now;
  strokes = null;
  Toolbar.mv2NewPage(done);
  refreshSoon(300);
}

// ------------------------------------------------------------------ the page picture

let refreshing = false;
let refreshAgain = false;
let refreshWaiting = false; // wanted while the pen was at the box: made when it leaves
let pictureFlip = false; // two files in turn, so an old one is never read as the new one
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function refreshSoon(ms: number) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshPicture();
  }, ms);
}

/** Save the note and show its page in the box. Waits while the pen is at the box. */
async function refreshPicture(): Promise<void> {
  if (!open || !page) return;
  if (penNear) {
    refreshWaiting = true;
    return;
  }
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  const t0 = Date.now();
  try {
    await queue; // strokes and erasing first, so they are in the picture
    await followPage();
    const p = page;
    const upTo = done;
    await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
    let res: { path?: string; error?: string } = {};
    // NOTE sometimes never answers: give up after a few seconds and try once more.
    for (let i = 0; i < 2 && open && page === p; i++) {
      pictureFlip = !pictureFlip;
      res = await withTimeout(pagePicture(p.path, p.page, pictureFlip ? 'mv2-page-a.png' : 'mv2-page-b.png'), 5000, { error: 'NOTE took too long' });
      if (res.path) break;
    }
    if (!open || page !== p) return;
    if (res.path) {
      Toolbar.mv2SetPage(res.path, upTo);
      mv2Diag.picture = `loaded in ${Date.now() - t0} ms`;
    } else {
      Toolbar.mv2Message("Couldn't load this page");
      mv2Diag.picture = `failed (${res.error})`;
    }
  } catch (e) {
    mv2Diag.picture = `failed (${String(e)})`;
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      refreshSoon(300);
    }
  }
}

// ------------------------------------------------------------------ writing

function toNote(p: Pt): Pt {
  return PointUtils.androidPoint2Emr(p, { width: page!.w, height: page!.h });
}

/** After each stroke: add it to the page (the pen in use, at its own size). */
async function addStroke(xyp: number[]) {
  await followPage();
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
      dirty = true;
      strokes = null; // read again at the next erase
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

/** The number of the page's newest item (null: unknown). */
async function newestItem(): Promise<number | null> {
  try {
    const res: any = await PluginFileAPI.getLastElement();
    const n = res?.success ? res.result?.numInPage : null;
    return typeof n === 'number' ? n : null;
  } catch {
    return null;
  }
}

let liveLast: number | null = null; // the newest item before the live stroke
async function markNewest() {
  liveLast = await newestItem();
}

/** Live: NOTE should have drawn the stroke from the pen passed on. If it didn't, add it. */
async function afterLive(xyp: number[]) {
  if (!page) return;
  strokes = null;
  let now: number | null = null;
  if (!liveOff) {
    for (let i = 0; i < 4; i++) {
      await Toolbar.delay(300);
      now = await newestItem();
      if (now !== null && now !== liveLast) break;
    }
  }
  const stats = await Toolbar.mv2Stats();
  if (!liveOff && now !== null && now !== liveLast) {
    liveLast = now;
    mv2Diag.live = `NOTE drew the stroke; ${stats}`;
    return;
  }
  liveOff = true;
  mv2Diag.live = `NOTE didn't draw the pen passed on, so strokes are added when the pen lifts; ${stats}`;
  await addStroke(xyp);
}

// ------------------------------------------------------------------ erasing

function fromNote(p: Pt): Pt {
  return PointUtils.emrPoint2Android(p, { width: page!.w, height: page!.h });
}

/** Every stroke on the page (older writing too). */
async function pageStrokes(): Promise<Stroke[]> {
  if (strokes || !page) return strokes ?? [];
  await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
  const [res, nl]: any[] = await Promise.all([PluginFileAPI.getElements(page.page, page.path), PluginFileAPI.getElementNumList(page.path, page.page)]);
  const out: Stroke[] = [];
  for (const e of res?.success && Array.isArray(res.result) ? res.result : []) {
    if (e?.type !== 0 || !e.stroke?.points || typeof e.numInPage !== 'number') continue;
    try {
      const pts: Pt[] = await e.stroke.points.getRange(0, await e.stroke.points.size());
      // Thickness is about 1200 to a millimeter; a page 1404 wide has 300 pixels to an inch.
      out.push({ num: e.numInPage, pts: pts.map(fromNote), width: ((e.thickness ?? 400) / 1200) * 11.8 * (page.w / 1404) });
    } catch {
      // unreadable stroke: skip
    }
  }
  const nums: number[] = nl?.success && Array.isArray(nl.result) ? nl.result : [];
  positional = nums.every((n, i) => n === i);
  strokes = out;
  return out;
}

async function erase(xy: number[]) {
  await followPage();
  if (!page) return;
  const p = page;
  const path: Pt[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) path.push({ x: xy[i] * p.k, y: xy[i + 1] * p.k });
  if (!path.length) return;
  const reach = Math.max(6, (p.w / 1404) * 11.8);
  try {
    let hit = (await pageStrokes()).filter(m => touches(m.pts, path, reach));
    if (!hit.length) {
      // NOTE may not have saved the latest strokes yet: read once more.
      strokes = null;
      await Toolbar.delay(400);
      hit = (await pageStrokes()).filter(m => touches(m.pts, path, reach));
    }
    if (!hit.length) {
      mv2Diag.erase = 'nothing under the eraser';
      return;
    }
    const nums = hit.map(m => m.num);
    const res: any = await PluginCommAPI.deletePageElements(nums, p.page, null);
    if (!res?.success || res.result === false) {
      mv2Diag.erase = `NOTE refused (${errText(res)})`;
      strokes = null;
      return;
    }
    dirty = true;
    Toolbar.mv2Erased(hit.map(m => [(m.width * 1.5 + 6) / p.k, ...m.pts.flatMap(q => [q.x / p.k, q.y / p.k])]));
    const gone = new Set(nums);
    const left = (strokes ?? []).filter(m => !gone.has(m.num));
    if (positional) for (const m of left) m.num -= nums.filter(n => n < m.num).length;
    strokes = left;
    if (getSettings().mv2LivePen && !liveOff) await markNewest();
    mv2Diag.erase = `erased ${hit.length} stroke${hit.length === 1 ? '' : 's'}`;
    refreshSoon(4000);
  } catch (e) {
    strokes = null;
    mv2Diag.erase = `failed (${String(e)})`;
  }
}

/** NOTE may not show added or deleted strokes until it redraws: turn to the same page again. */
async function redrawNote(p: Page | null) {
  if (!p || !dirty) return;
  dirty = false;
  try {
    await PluginCommAPI.jumpToPage(p.page);
  } catch {
    // shown at the next redraw
  }
}

function onEvent(e: Mv2Event) {
  if (e.kind === 'stroke') {
    const no = ++seen;
    void enqueue(async () => {
      await (e.live ? afterLive(e.points) : addStroke(e.points));
      done = Math.max(done, no);
    });
  } else if (e.kind === 'placed') refreshSoon(200);
  else if (e.kind === 'pen') {
    penNear = e.near;
    if (!e.near && refreshWaiting) {
      refreshWaiting = false;
      refreshSoon(300);
    }
  } else if (e.kind === 'log') mv2Diag.live = e.text;
  else if (e.kind === 'erase') void enqueue(() => erase(e.points));
  else if (e.kind === 'prefs') updateSettings({ mv2Zoom: e.zoom });
  else if (e.kind === 'closed') {
    const p = page;
    open = false;
    page = null;
    strokes = null;
    if (e.why !== 'left NOTE') void enqueue(() => redrawNote(p));
  }
}

/** Start listening (called once at startup). */
export function startMV2() {
  emitter.addListener('mv2Event', onEvent);
  subscribeSettings(() => {
    if (open) sendPen();
  });
}
