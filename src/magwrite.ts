/**
 * MagWrite: small writing made easy. A dashed frame on the page marks where the writing goes; you write
 * in a big box that shows the page under the frame, magnified, and each stroke lands in the frame,
 * shrunk by the zoom.
 *
 * The page picture is made when the box opens, when the frame is let go after dragging
 * (or moved with the box's arrows), after erasing, and once you stop touching the page itself
 * (writing or erasing there), never after each stroke in the box, and only while the pen is away.
 * Strokes are added when the pen lifts, together when several are waiting.
 * The native side is android/.../MagWriteWindow.java.
 */
import { Dimensions, PixelRatio } from 'react-native';
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI, PointUtils } from 'sn-plugin-lib';
import { Toolbar, emitter } from './native';
import { getSettings, subscribeSettings, updateSettings } from './settings';
import { COLOR_DARK_GRAY, COLOR_LIGHT_GRAY, defaultPen, PEN_MARKER, sizeLabel } from './pens';
import { waitForNote, withTimeout } from './notewait';
import { pagePicture } from './pictures';

type Pt = { x: number; y: number };
type MagEvent =
  | { kind: 'stroke'; points: number[] }
  | { kind: 'erase'; points: number[] }
  | { kind: 'prefs'; zoom: number }
  | { kind: 'placed' }
  | { kind: 'pen'; near: boolean }
  | { kind: 'closed'; why: string };

export const magDiag = { open: 'not opened yet', write: 'nothing written yet', erase: 'nothing erased yet', gesture: 'none seen yet', picture: 'not loaded yet', speed: 'nothing written yet' };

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
  Toolbar.magSetPen(mm, pen.color, pen.type === PEN_MARKER);
}

/** The height and zoom the box has now, so it's only told about real changes. */
let shape = '';
const shapeKey = (size: number, zoom: number) => `${size}|${zoom}`;

function sendShape() {
  const s = getSettings();
  const size = s.magSize ?? 1, zoom = s.magScale ?? 2;
  const key = shapeKey(size, zoom);
  if (key === shape) return;
  shape = key;
  Toolbar.magConfigure(size, zoom);
}

export async function toggleMagWrite(): Promise<string | null> {
  if (open || (await Toolbar.magIsOpen())) {
    closeMagWrite();
    return null;
  }
  return openMagWrite();
}

function closeMagWrite() {
  Toolbar.magClose();
  open = false;
}

let opening = false;

/** Open with the frame's center at x, y (screen; -1: its usual place). Null, or why it didn't work. */
async function openMagWrite(x = -1, y = -1): Promise<string | null> {
  if (opening) return null;
  opening = true;
  try {
    return await openAt(x, y);
  } finally {
    opening = false;
  }
}

const ZOOM_MIN = 1.5, ZOOM_MAX = 6, ZOOM_STEP = 0.5; // as the box's own − and +

/** A spread opens MagWrite, then zooms in; a pinch zooms out, and closes it at the least zoom. */
async function onGesture(e: { gesture: 'open' | 'close'; x: number; y: number }): Promise<void> {
  const spread = e.gesture === 'open';
  if (!open) {
    if (!spread) return;
    const why = await openMagWrite(e.x, e.y);
    magDiag.gesture = why ? `spread: ${why}` : 'spread: opened';
    return;
  }
  if (penNear) return; // a resting hand while writing
  const zoom = getSettings().magScale ?? 2;
  if (!spread && zoom <= ZOOM_MIN) {
    magDiag.gesture = 'pinch at the least zoom: closed';
    closeMagWrite();
    return;
  }
  const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom + (spread ? ZOOM_STEP : -ZOOM_STEP)));
  magDiag.gesture = `${spread ? 'spread' : 'pinch'}: ${next}×`;
  if (next !== zoom) updateSettings({ magScale: next }); // the box is told by sendShape
}

async function openAt(x: number, y: number): Promise<string | null> {
  await queue; // strokes from before it was last closed
  const got = await currentPage();
  if (typeof got === 'string') return got;
  page = got;
  strokes = null;
  seen = done = 0;
  dirty = false;
  penNear = false;
  refreshWaiting = false;
  pageTouchAt = 0;
  const s = getSettings();
  const shown = await Toolbar.magOpen(s.magSize ?? 1, s.magScale ?? 2, x, y);
  if (shown !== true) return String(shown);
  open = true;
  shape = shapeKey(s.magSize ?? 1, s.magScale ?? 2);
  sendPen();
  Toolbar.magSetFingers(!!s.magFingers);
  magDiag.open = `page ${got.page + 1}, ${got.w}×${got.h}; ${s.magScale ?? 2}×`;
  void waitForNote(got.page, 2500).then(() => refreshPicture());
  return null;
}

type Page = { path: string; page: number; w: number; h: number; k: number };

/** The page showing now, or why MagWrite can't use it. */
async function currentPage(): Promise<Page | string> {
  const [pathRes, pageRes]: any[] = await Promise.all([PluginCommAPI.getCurrentFilePath(), PluginCommAPI.getCurrentPageNum()]);
  if (!pathRes?.success || !pathRes.result || typeof pageRes?.result !== 'number') return 'MagWrite works in a note.';
  const path = String(pathRes.result), num = pageRes.result as number;
  if (page && page.path === path && page.page === num) return page;
  const size: any = await PluginFileAPI.getPageSize(path, num);
  const w = size?.success && size.result?.width > 0 ? size.result.width : 0;
  const h = size?.success && size.result?.height > 0 ? size.result.height : 0;
  if (!w || !h) return "MagWrite couldn't read the page size.";
  const screenW = Math.round(Dimensions.get('screen').width * PixelRatio.get()) || w;
  return { path, page: num, w, h, k: w / screenW };
}

/** If the page was turned since, go on with the one showing now (its picture is loaded next). */
async function followPage(): Promise<void> {
  const now = await currentPage();
  if (typeof now === 'string' || !page || now === page) return;
  page = now;
  strokes = null;
  Toolbar.magNewPage(done);
  refreshSoon(300);
}

// ------------------------------------------------------------------ the page picture

let refreshing = false;
let refreshAgain = false;
let refreshWaiting = false; // wanted while the pen was at the box: made when it leaves
let pictureFlip = false; // two files in turn, so an old one is never read as the new one
let refreshJob = 0; // the newest refresh asked for replaces one still waiting

/** Not with setTimeout: JS timers don't run while a note is showing. */
function refreshSoon(ms: number) {
  const job = ++refreshJob;
  void Toolbar.delay(ms).then(() => {
    if (job === refreshJob) void refreshPicture();
  });
}

let pageTouchAt = 0; // the last touch on the page itself that hasn't ended yet (0: none)

/** The page was changed outside the box: read its strokes again, and renew the picture in a moment. */
export function magPageChanged(): void {
  if (!open) return;
  void enqueue(async () => {
    strokes = null; // their numbers may have moved: erasing with the old ones could hit another stroke
  });
  refreshSoon(1500);
}

/** A touch on the page, pen or finger (action: 0 down, 1 up, 2 move, 3 canceled). */
export function magPageTouch(action: number): void {
  if (!open) return;
  if (action === 1 || action === 3) {
    pageTouchAt = 0;
    magPageChanged();
  } else pageTouchAt = Date.now();
}

/** The pen came back to the box: the picture waits until it leaves again. */
function paused(): boolean {
  if (penNear) refreshWaiting = true;
  return penNear;
}

/** Save the note and show its page in the box. Waits while the pen is at the box. */
async function refreshPicture(): Promise<void> {
  if (!open || !page) return;
  if (penNear) {
    refreshWaiting = true;
    return;
  }
  if (pageTouchAt && Date.now() - pageTouchAt < 1500) {
    refreshSoon(1500); // still writing on the page (its end may never be reported, so look again)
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
    if (paused()) return;
    const p = page;
    const upTo = done;
    await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
    if (paused()) return;
    let res: { path?: string; error?: string } = {};
    // NOTE sometimes never answers: give up after a few seconds and try once more.
    for (let i = 0; i < 2 && open && page === p; i++) {
      pictureFlip = !pictureFlip;
      res = await withTimeout(pagePicture(p.path, p.page, pictureFlip ? 'magwrite-page-a.png' : 'magwrite-page-b.png'), 5000, { error: 'NOTE took too long' });
      if (res.path) break;
    }
    if (!open || page !== p) return;
    if (res.path) {
      Toolbar.magSetPage(res.path, upTo);
      magDiag.picture = `loaded in ${Date.now() - t0} ms`;
    } else {
      Toolbar.magMessage("Couldn't load this page");
      magDiag.picture = `failed (${res.error})`;
    }
  } catch (e) {
    magDiag.picture = `failed (${String(e)})`;
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      refreshSoon(300);
    }
  }
}

// ------------------------------------------------------------------ writing

/**
 * The color code a stroke is stored with in the note. The pen service's codes differ: dark gray
 * -101 is 157 in the note, light gray -102 is 201. Markers are stored one higher (1, 158, 202),
 * as read from a page in the MagWrite tab's Stroke format.
 */
function noteColor(type: number, color: number): number {
  let base = color === COLOR_DARK_GRAY ? 157 : color === COLOR_LIGHT_GRAY ? 201 : color;
  if (base === 1 || base === 158 || base === 202) base -= 1; // already a marker's code
  return type === PEN_MARKER && base !== 254 ? base + 1 : base;
}

function toNote(p: Pt): Pt {
  return PointUtils.androidPoint2Emr(p, { width: page!.w, height: page!.h });
}

/** A stroke from the box, made ready for NOTE while the ones before it are still being added. */
type Ready = { el: any; w: number; h: number; points: number } | null;
type Waiting = { no: number; at: number; xyp: number[]; pen: { type: number; width: number; color: number }; ready: Promise<Ready> };

const BATCH_MAX = 40;
/** Strokes waiting to be added together (null: the next one starts a new group). */
let batch: Waiting[] | null = null;

const speeds: string[] = []; // the last few, for the report

/**
 * Points nearer than half a page pixel to the last one kept are left out: the box's pen is much
 * finer than the page once shrunk. The first and last stay, and the strongest pressure is kept.
 */
function thin(xyp: number[], k: number): { pts: Pt[]; pressures: number[] } {
  const pts: Pt[] = [], pressures: number[] = [];
  for (let i = 0; i + 2 < xyp.length; i += 3) {
    const p = { x: xyp[i] * k, y: xyp[i + 1] * k };
    const pr = Math.round(Math.max(0.05, Math.min(1, xyp[i + 2])) * 4095);
    const last = pts[pts.length - 1];
    if (last && i + 5 < xyp.length && Math.hypot(p.x - last.x, p.y - last.y) < 0.5) {
      pressures[pressures.length - 1] = Math.max(pressures[pressures.length - 1], pr);
      continue;
    }
    pts.push(p);
    pressures.push(pr);
  }
  if (pts.length === 1) {
    pts.push({ x: pts[0].x + 1, y: pts[0].y });
    pressures.push(pressures[0]);
  }
  return { pts, pressures };
}

/** Make the stroke for the page's size (the page's number is set when it's added). */
async function makeStroke(xyp: number[], pen: Waiting['pen']): Promise<Ready> {
  if (!page) return null;
  const p = page;
  const { pts: pagePts, pressures } = thin(xyp, p.k);
  if (pagePts.length < 2) return null;
  const pts = pagePts.map(toNote);
  try {
    const made: any = await PluginCommAPI.createElement(0);
    const el = made?.success ? made.result : null;
    if (!el?.stroke) {
      magDiag.write = `couldn't create a stroke (${errText(made)})`;
      return null;
    }
    el.type = 0;
    el.thickness = pen.width;
    el.stroke.penType = pen.type;
    el.stroke.penColor = noteColor(pen.type, pen.color);
    el.maxX = PointUtils.getRealMaxX({ width: p.w, height: p.h });
    el.maxY = PointUtils.getRealMaxY({ width: p.w, height: p.h });
    const setPressures = async () => {
      try {
        const okR = await el.stroke.pressures.setRange(0, pressures.length, pressures);
        if (!okR) for (let i = 0; i < pressures.length; i++) await el.stroke.pressures.add(i, pressures[i]);
      } catch {
        // pressures optional
      }
    };
    const okP = await el.stroke.points.setRange(0, pts.length, pts);
    if (!okP) for (let i = 0; i < pts.length; i++) await el.stroke.points.add(i, pts[i]);
    await setPressures();
    return { el, w: p.w, h: p.h, points: pts.length };
  } catch (e) {
    magDiag.write = `failed (${String(e)})`;
    return null;
  }
}

function free(el: any) {
  try {
    void Promise.resolve(el.recycle()).catch(() => {});
  } catch {
    // nothing to free
  }
}

/** A stroke was written (the pen in use, at its own size): it goes with the ones already waiting. */
function strokeWritten(xyp: number[]) {
  const last = getSettings().lastPen ?? defaultPen();
  const pen = { type: last.type, width: last.width, color: last.color };
  const w: Waiting = { no: ++seen, at: Date.now(), xyp, pen, ready: makeStroke(xyp, pen) };
  if (batch && batch.length < BATCH_MAX) {
    batch.push(w);
    return;
  }
  const mine: Waiting[] = [w];
  batch = mine;
  void enqueue(() => addStrokes(mine));
}

/** Add the waiting strokes to the page in one go: NOTE takes about as long for several as for one. */
async function addStrokes(list: Waiting[]) {
  const t0 = Date.now();
  if (batch === list) batch = null; // strokes from now on go in the next group
  const els: any[] = [];
  try {
    await followPage();
    if (!page) return;
    for (const w of list) {
      let r = await w.ready;
      if (r && (r.w !== page.w || r.h !== page.h)) {
        // Turned to a page of another size since.
        free(r.el);
        r = await makeStroke(w.xyp, w.pen);
      }
      if (!r) continue;
      r.el.pageNum = page.page;
      els.push(r.el);
    }
    if (!els.length) return;
    const t1 = Date.now();
    const res: any = await PluginCommAPI.insertPageElements(els, page.page, null);
    let put = els.length;
    if (!res?.success || res.result === false) {
      // One bad stroke mustn't lose the others.
      put = 0;
      let why = errText(res);
      if (els.length > 1) {
        for (const el of els) {
          const one: any = await PluginCommAPI.insertPageElements([el], page.page, null);
          if (one?.success && one.result !== false) put++;
          else why = errText(one);
        }
      }
      magDiag.write = `NOTE refused ${els.length - put} of ${els.length} (${why})`;
    } else magDiag.write = `added ${put} stroke${put === 1 ? '' : 's'}`;
    if (put) {
      dirty = true;
      strokes = null; // read again at the next erase
    }
    const now = Date.now();
    speeds.push(`${put}: ${now - list[0].at} (waited ${t0 - list[0].at}, ready ${t1 - t0}, NOTE ${now - t1})`);
    if (speeds.length > 12) speeds.shift();
    magDiag.speed = speeds.join(' | ');
  } catch (e) {
    magDiag.write = `failed (${String(e)})`;
  } finally {
    els.forEach(free);
    done = Math.max(done, list[list.length - 1].no);
  }
}

// ------------------------------------------------------------------ erasing

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Whether a stroke's line comes within r of the eraser's path (both checked as lines, not dots). */
function touches(pts: Pt[], path: Pt[], r: number): boolean {
  if (pts.length === 0) return false;
  const near = (p: Pt, line: Pt[]) => {
    if (line.length === 1) return Math.hypot(p.x - line[0].x, p.y - line[0].y) <= r;
    for (let i = 1; i < line.length; i++) if (distToSegment(p, line[i - 1], line[i]) <= r) return true;
    return false;
  };
  return pts.some(p => near(p, path)) || path.some(p => near(p, pts));
}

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
      magDiag.erase = 'nothing under the eraser';
      return;
    }
    const nums = hit.map(m => m.num);
    const res: any = await PluginCommAPI.deletePageElements(nums, p.page, null);
    if (!res?.success || res.result === false) {
      magDiag.erase = `NOTE refused (${errText(res)})`;
      strokes = null;
      return;
    }
    dirty = true;
    Toolbar.magErased(hit.map(m => [(m.width * 1.5 + 6) / p.k, ...m.pts.flatMap(q => [q.x / p.k, q.y / p.k])]));
    const gone = new Set(nums);
    const left = (strokes ?? []).filter(m => !gone.has(m.num));
    if (positional) for (const m of left) m.num -= nums.filter(n => n < m.num).length;
    strokes = left;
    magDiag.erase = `erased ${hit.length} stroke${hit.length === 1 ? '' : 's'}`;
    refreshSoon(4000);
  } catch (e) {
    strokes = null;
    magDiag.erase = `failed (${String(e)})`;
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

function onEvent(e: MagEvent) {
  if (e.kind === 'stroke') {
    strokeWritten(e.points);
  } else if (e.kind === 'placed') refreshSoon(200);
  else if (e.kind === 'pen') {
    penNear = e.near;
    if (!e.near && refreshWaiting) {
      refreshWaiting = false;
      refreshSoon(300);
    }
  }
  else if (e.kind === 'erase') {
    batch = null; // strokes written after it are added after it
    void enqueue(() => erase(e.points));
  }
  else if (e.kind === 'prefs') {
    // Changed on the box itself: it has it already.
    const s = getSettings();
    shape = shapeKey(s.magSize ?? 1, e.zoom);
    updateSettings({ magScale: e.zoom });
  }
  else if (e.kind === 'closed') {
    open = false;
    batch = null;
    if (e.why === 'left NOTE') {
      page = null;
      strokes = null;
    } else {
      // Strokes still waiting go on the page first.
      void enqueue(async () => {
        const p = page;
        if (!open) {
          page = null;
          strokes = null;
        }
        await redrawNote(p);
      });
    }
  }
}

/** Start listening (called once at startup). */
export function startMagWrite() {
  emitter.addListener('magEvent', onEvent);
  emitter.addListener('magGesture', e => void onGesture(e));
  let gestures = '';
  const sendGestures = () => {
    const s = getSettings();
    const key = `${!!s.magOn}|${!!s.magTwo}|${s.magThree !== false}`;
    if (key === gestures) return;
    gestures = key;
    Toolbar.magGestureConfig(!!s.magOn, !!s.magTwo, s.magThree !== false);
  };
  sendGestures();
  subscribeSettings(() => {
    sendGestures();
    if (!open) return;
    sendPen();
    Toolbar.magSetFingers(!!getSettings().magFingers);
    sendShape();
  });
}
