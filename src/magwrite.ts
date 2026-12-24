/**
 * MagWrite: small writing made easy. A frame on the page marks where the writing goes; you write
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
import { freeElements } from './elements';

type Pt = { x: number; y: number };
type MagEvent =
  | { kind: 'stroke'; points: number[]; thin?: number } // thin: its thickness on the page (1: the pen's own)
  | { kind: 'erase'; points: number[]; mode: number }
  | { kind: 'lasso' }
  | { kind: 'prefs'; zoom: number; realPen: boolean; size: 0 | 1 | 2 }
  | { kind: 'placed' }
  | { kind: 'eraser' }
  | { kind: 'rub'; points: number[]; at: number; mode: number }
  | { kind: 'pen'; near: boolean }
  | { kind: 'closed'; why: string };

export const magDiag = { open: 'not opened yet', write: 'nothing written yet', erase: 'nothing erased yet', gesture: 'none seen yet', erasers: 'not opened yet', picture: 'not loaded yet', speed: 'nothing written yet', eraseSpeed: 'nothing erased yet', rubSpeed: 'nothing erased yet', read: 'not read yet', touches: 'none yet' };

let open = false;
let page: { path: string; page: number; w: number; h: number; k: number } | null = null;
type Box = { l: number; t: number; r: number; b: number };
/** A stroke in page pixels: its points (thinned), its first point exactly, its width, and what it covers. */
type Shape = { pts: Pt[]; first: Pt; width: number; box: Box };
/**
 * Everything on the page, in NOTE's order, for erasing (stroke: null for other items). Read when first
 * needed, then kept up to date with what the box adds and erases, so the page (slow, and slower the
 * fuller it is) isn't read again. Forgotten when the page is changed in any other way.
 */
let items: { num: number; stroke: Shape | null }[] | null = null;
/** The box added or erased something since the page was read: the numbers are looked up again first. */
let changed = false;
/** The box added strokes before the page was read. */
let wroteUnread = false;
/** Strokes written in the box that aren't on the page yet. */
const onTheWay = new Set<Shape>();
/** Strokes rubbed out in the box that NOTE hasn't erased yet. */
let rubbed = new Set<Shape>();
/** The page being read, and what the box added to it meanwhile. */
let reading: Promise<string | null> | null = null;
let addedMeanwhile: Shape[] = [];
let edition = 0; // goes up when what was read no longer counts
function forget() {
  items = null;
  reading = null;
  edition++;
}
let rubs = 0; // counts them, so a page picture made meanwhile isn't shown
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

type EraserMode = 'spot' | 'stroke' | 'region';
const MODES: EraserMode[] = ['spot', 'stroke', 'region']; // their numbers in MagWriteWindow
let picked: EraserMode | null = null; // null: the eraser panel's
let erasers = '';

/** An eraser was picked for the page: the box's Eraser is the same one (null: the eraser panel's). */
export function eraserPicked(mode: EraserMode | null) {
  picked = mode;
  if (open) sendErasers();
}

function sendErasers() {
  const s = getSettings();
  const now = [picked ?? s.eraserMode, s.stylusButton ?? 'region', s.stylusEnd ?? 'stroke'] as const;
  if (now.join() === erasers) return;
  erasers = now.join();
  Toolbar.magSetErasers(MODES.indexOf(now[0]), MODES.indexOf(now[1]), MODES.indexOf(now[2]));
  magDiag.erasers = `Eraser ${now[0]}, stylus button ${now[1]}, eraser end ${now[2]}`;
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

/** Finger gestures: a spread opens MagWrite, a pinch closes it. Zooming is only by the box's own − and +. */
async function onGesture(e: { gesture: 'open' | 'close'; x: number; y: number }): Promise<void> {
  const spread = e.gesture === 'open';
  if (spread === open) return; // already so
  if (spread) {
    const why = await openMagWrite(e.x, e.y);
    magDiag.gesture = why ? `spread: ${why}` : 'spread: opened';
    return;
  }
  if (penNear) return; // a resting hand while writing
  magDiag.gesture = 'pinch: closed';
  closeMagWrite();
}

async function openAt(x: number, y: number): Promise<string | null> {
  await queue; // strokes from before it was last closed
  const got = await currentPage();
  if (typeof got === 'string') return got;
  page = got;
  forget();
  seen = done = 0;
  pictureOld = true;
  since = 0;
  rubbed.clear();
  onTheWay.clear();
  dirty = false;
  penNear = false;
  refreshWaiting = false;
  pageTouchAt = 0;
  const s = getSettings();
  const shown = await Toolbar.magOpen(s.magSize ?? 1, s.magScale ?? 2, x, y, !!s.magRealPen);
  if (shown !== true) return String(shown);
  open = true;
  shape = shapeKey(s.magSize ?? 1, s.magScale ?? 2);
  sendPen();
  erasers = '';
  sendErasers();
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
  forget();
  Toolbar.magNewPage(done);
  pictureOld = true;
  refreshSoon(300);
}

// ------------------------------------------------------------------ the page picture

let refreshing = false;
let refreshAgain = false;
let refreshWaiting = false; // wanted while the pen was at the box: made when it leaves
let pictureFlip = false; // two files in turn, so an old one is never read as the new one
let pictureOld = true; // the page was changed since the picture was made, by more than the box draws itself
let since = 0; // strokes written in the box since then (the box draws them over the picture)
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
  void enqueue(async () => forget()); // their numbers may have moved: erasing with the old ones could hit another stroke
  pictureOld = true;
  refreshSoon(1500);
}

let unsure = false;
const touches_ = { page: 0, own: 0, fingerNothing: 0 }; // for the report

/**
 * A touch, pen or finger (action: 0 down, 1 up, 2 move, 3 canceled; began: its downTime). Supernote
 * reports touches on the box, the frame and the toolbar here too: those change nothing on the page.
 */
export function magPageTouch(action: number, finger: boolean, began: number): void {
  if (!open) return;
  if (penNear) {
    // The pen is at the box (or left it a moment ago): this is its writing, or a resting hand. If it
    // may have been neither, look at the page once the pen has left.
    if (action === 1) void Toolbar.ownTouch(began).then(own => (own ? touches_.own++ : (unsure = true)));
    return;
  }
  if (action !== 1 && action !== 3) {
    pageTouchAt = Date.now();
    return;
  }
  pageTouchAt = 0;
  void Toolbar.ownTouch(began).then(async own => {
    if (!open) return;
    if (own) touches_.own++;
    else if (!finger || (await contentChanged())) {
      touches_.page++;
      magPageChanged();
    } else touches_.fingerNothing++;
    magDiag.touches = `on the page ${touches_.page}, on our own windows ${touches_.own}, fingers that changed nothing ${touches_.fingerNothing}`;
  });
}

/** The page may have been changed while nothing was followed: look, and renew the picture only if it was. */
export function magPageCheck(): void {
  if (open) void contentChanged().then(yes => yes && magPageChanged());
}

/** Whether the page was turned, or something was added or erased on it (most finger touches only rest or tap there). */
function contentChanged(): Promise<boolean> {
  return new Promise(resolve => {
    void enqueue(async () => {
      try {
        const was = page;
        await followPage(); // a turned page is loaded by this
        if (page !== was || !page) return resolve(false);
        if (!items) return resolve(!reading);
        const res: any = await PluginFileAPI.getElementNumList(page.path, page.page);
        const same = Array.isArray(res?.result) && res.result.length === items.length;
        changed = true; // it may have moved something: the numbers are checked before erasing
        resolve(!same);
      } catch {
        resolve(true);
      }
    });
  });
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
    const rubsThen = rubs;
    pictureOld = false;
    since = 0;
    await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
    if (paused()) {
      pictureOld = true;
      return;
    }
    let res: { path?: string; error?: string } = {};
    // NOTE sometimes never answers: give up after a few seconds and try once more.
    for (let i = 0; i < 2 && open && page === p; i++) {
      pictureFlip = !pictureFlip;
      res = await withTimeout(pagePicture(p.path, p.page, pictureFlip ? 'magwrite-page-a.png' : 'magwrite-page-b.png'), 5000, { error: 'NOTE took too long' });
      if (res.path) break;
    }
    if (!open || page !== p) return;
    if (rubs !== rubsThen) {
      pictureOld = true;
      refreshAgain = true; // it may still show what was just erased
      return;
    }
    if (res.path) {
      Toolbar.magSetPage(res.path, upTo);
      magDiag.picture = `loaded in ${Date.now() - t0} ms`;
      // Read the strokes ahead, so the eraser works at once.
      readAhead();
    } else {
      pictureOld = true;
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
type Ready = { el: any; w: number; h: number; shape: Shape } | null;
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
  let el: any = null;
  try {
    const made: any = await PluginCommAPI.createElement(0);
    el = made?.success ? made.result : null;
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
    return { el, w: p.w, h: p.h, shape: shapeOf(pagePts, pen.width, p.w) };
  } catch (e) {
    freeElements([el]);
    magDiag.write = `failed (${String(e)})`;
    return null;
  }
}

/** A stroke was written (the pen in use; thin: its thickness, 1 for the pen's own): it goes with the ones already waiting. */
function strokeWritten(xyp: number[], thin: number) {
  const last = getSettings().lastPen ?? defaultPen();
  const pen = { type: last.type, width: Math.round(last.width * thin), color: last.color };
  eraseBatch = null; // an eraser stroke made after this one is done after it
  const ready = makeStroke(xyp, pen).then(r => {
    if (r) onTheWay.add(r.shape);
    return r;
  });
  const w: Waiting = { no: ++seen, at: Date.now(), xyp, pen, ready };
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
  const els: any[] = [], shapes: Shape[] = [];
  try {
    await followPage();
    if (!page) return;
    for (const w of list) {
      let r = await w.ready;
      if (r && (r.w !== page.w || r.h !== page.h)) {
        // Turned to a page of another size since.
        freeElements([r.el]);
        r = await makeStroke(w.xyp, w.pen);
      }
      if (!r) continue;
      r.el.pageNum = page.page;
      els.push(r.el);
      shapes.push(r.shape);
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
      since += put;
      if (put !== els.length) forget(); // which ones were added isn't sure: read again at the next erase
      else if (items) {
        for (const stroke of shapes) items.push({ num: -1, stroke }); // its number is looked up when it's erased
        changed = true;
      } else if (reading) addedMeanwhile.push(...shapes);
      else wroteUnread = true;
    }
    const now = Date.now();
    speeds.push(`${put}: ${now - list[0].at} (waited ${t0 - list[0].at}, ready ${t1 - t0}, NOTE ${now - t1})`);
    if (speeds.length > 12) speeds.shift();
    magDiag.speed = speeds.join(' | ');
  } catch (e) {
    magDiag.write = `failed (${String(e)})`;
  } finally {
    freeElements(els);
    for (const w of list) void w.ready.then(r => r && onTheWay.delete(r.shape));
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

function boxOf(pts: Pt[]): Box {
  const b = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
  for (const p of pts) {
    if (p.x < b.l) b.l = p.x;
    if (p.x > b.r) b.r = p.x;
    if (p.y < b.t) b.t = p.y;
    if (p.y > b.b) b.b = p.y;
  }
  return b;
}

/** Leave out points nearer than gap to the last one kept (the first and last stay). */
function fewer(pts: Pt[], gap: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const last = out[out.length - 1];
    if (last && i < pts.length - 1 && Math.hypot(pts[i].x - last.x, pts[i].y - last.y) < gap) continue;
    out.push(pts[i]);
  }
  return out;
}

/** Thickness is about 1200 to a millimeter; a page 1404 wide has 300 pixels to an inch. */
function shapeOf(pts: Pt[], thickness: number, pageW: number): Shape {
  return { pts: fewer(pts, 2), first: pts[0], width: (thickness / 1200) * 11.8 * (pageW / 1404), box: boxOf(pts) };
}

const READ_AT_ONCE = 24;

/**
 * Read everything on the page (older writing too), and give it back at once. Call it from the queue: it
 * takes the list of items there, so it matches what was added and erased before. The points take much
 * longer (seconds on a full page) and are read after that, in `reading`, while the queue goes on.
 */
async function startReading(): Promise<string | null> {
  forget();
  const p = page, mine = edition;
  if (!p) return 'no page';
  const t0 = Date.now();
  await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
  const res: any = await PluginFileAPI.getElements(p.page, p.path);
  if (!res?.success || !Array.isArray(res.result)) {
    magDiag.read = `failed (${errText(res)})`;
    return errText(res);
  }
  if (mine !== edition) {
    freeElements(res.result);
    return 'the page changed meanwhile';
  }
  addedMeanwhile = [];
  reading = readPoints(res.result, p, mine, t0, Date.now());
  return null;
}

async function readPoints(list: any[], p: Page, mine: number, t0: number, t1: number): Promise<string | null> {
  const dims = { width: p.w, height: p.h };
  const read = async (e: any): Promise<Shape | null> => {
    if (e?.type !== 0 || !e.stroke?.points || typeof e.numInPage !== 'number') return null;
    try {
      const pts: Pt[] = await e.stroke.points.getRange(0, await e.stroke.points.size());
      return pts?.length ? shapeOf(pts.map(q => PointUtils.emrPoint2Android(q, dims)), e.thickness ?? 400, p.w) : null;
    } catch {
      return null; // unreadable stroke
    }
  };
  const out: { num: number; stroke: Shape | null }[] = [];
  await null; // so `reading` is set before this can end
  try {
    for (let i = 0; i < list.length; i += READ_AT_ONCE) {
      if (mine !== edition) return 'the page changed meanwhile';
      const part = list.slice(i, i + READ_AT_ONCE);
      const shapes = await Promise.all(part.map(read));
      part.forEach((e, n) => out.push({ num: typeof e?.numInPage === 'number' ? e.numInPage : -1, stroke: shapes[n] }));
    }
  } finally {
    freeElements(list);
  }
  if (mine !== edition) return 'the page changed meanwhile';
  for (const stroke of addedMeanwhile) out.push({ num: -1, stroke });
  changed = addedMeanwhile.length > 0;
  items = out;
  reading = null;
  rubbed = new Set([...rubbed].filter(m => onTheWay.has(m) || addedMeanwhile.includes(m))); // the others were read as new ones
  addedMeanwhile = [];
  wroteUnread = false;
  magDiag.read = `${out.length} items in ${Date.now() - t0} ms (list ${t1 - t0}, points ${Date.now() - t1})`;
  return null;
}

/** Read the page before it's needed, so the eraser works at once. */
function readAhead() {
  void enqueue(async () => {
    if (open && !items && !reading) await startReading();
  });
}

/** From the queue: the page's strokes, read now if they aren't yet. Null, or why it couldn't. */
async function readPage(again = false): Promise<string | null> {
  if (again) forget();
  let why: string | null = null;
  for (let i = 0; i < 3; i++) {
    if (items) return null;
    if (!reading) {
      why = await startReading();
      if (why) continue;
    }
    why = await reading;
  }
  return items ? null : why;
}

/** NOTE only knows the box's latest strokes and erasures once the note is saved (found out as we go). */
let saveFirst = false;

/** Whether each of these is still what NOTE has under its number: its first point is compared. */
async function sameInNote(hit: { num: number; stroke: Shape | null }[], p: Page): Promise<boolean> {
  const same = await Promise.all(
    hit.map(async m => {
      if (m.num < 1 || !m.stroke) return false;
      const res: any = await PluginFileAPI.getElement(p.path, p.page, m.num);
      const e = res?.success ? res.result : null;
      if (!e) return false;
      try {
        if (e.type !== 0 || !e.stroke?.points) return false;
        const q = (await e.stroke.points.getRange(0, 1))?.[0];
        if (!q) return false;
        const at = fromNote(q);
        return Math.hypot(at.x - m.stroke.first.x, at.y - m.stroke.first.y) < 1.5;
      } catch {
        return false;
      } finally {
        freeElements([e]);
      }
    }),
  );
  return same.every(Boolean);
}

/**
 * Look the numbers up again after the box added or erased something, and make sure they are these
 * strokes', so nothing else is ever deleted. False: not sure, so the page has to be read again.
 * refused: NOTE didn't erase them by the numbers they have, so save the note first.
 *
 * Until the note is saved a new stroke can have a number far beyond the page's own (26883 on a page of
 * 349). NOTE finds the stroke by it, but refuses to erase it; saving gives it its place in the page.
 */
async function numbersFor(hit: { num: number; stroke: Shape | null }[], p: Page, refused = false): Promise<boolean> {
  if (!changed && !refused) return true;
  let odd = false;
  for (const save of saveFirst || refused ? [true] : [false, true]) {
    if (save) await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
    const res: any = await PluginFileAPI.getElementNumList(p.path, p.page);
    const nums = res?.success ? res.result : null;
    if (!items || !Array.isArray(nums) || nums.length !== items.length) continue;
    items.forEach((m, i) => (m.num = nums[i]));
    if (!save && hit.some(m => m.num > nums.length)) {
      odd = true;
      continue;
    }
    if (await sameInNote(hit, p)) {
      if (save && !odd && !refused) saveFirst = true;
      return true;
    }
  }
  return false;
}

/** Eraser strokes waiting to be done together (null: the next one starts a new group). */
type Rubbed = { xy: number[]; mode: EraserMode };
let eraseBatch: Rubbed[] | null = null;

function eraserUsed(xy: Rubbed) {
  batch = null; // strokes written after it are added after it
  if (eraseBatch) {
    eraseBatch.push(xy);
    return;
  }
  const mine = [xy];
  eraseBatch = mine;
  void enqueue(() => erase(mine));
}

type Rub = { mode: EraserMode; pts: Pt[]; reach: number; box: Box };

/** The eraser's path (screen pixels) on the page, and all it can reach. */
function rubPath({ xy, mode }: Rubbed, p: Page): Rub {
  const reach = mode === 'region' ? 0 : Math.max(6, (p.w / 1404) * 11.8 * (mode === 'spot' ? 0.8 : 1)); // as in MagWriteWindow
  const path: Pt[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) path.push({ x: xy[i] * p.k, y: xy[i + 1] * p.k });
  const b = boxOf(path);
  return { mode, pts: fewer(path, 3), reach, box: { l: b.l - reach, t: b.t - reach, r: b.r + reach, b: b.b + reach } };
}

/** Only strokes near the eraser are looked at point by point. */
function underRub(s: Shape, q: Rub): boolean {
  return s.box.l <= q.box.r && s.box.r >= q.box.l && s.box.t <= q.box.b && s.box.b >= q.box.t && touches(s.pts, q.pts, q.reach);
}

/** Whether p is inside what was circled (closed from its end to its start; loops over itself count once). */
function inside(p: Pt, ring: Pt[]): boolean {
  let turns = 0;
  for (let i = 0, a = ring[ring.length - 1]; i < ring.length; a = ring[i++]) {
    const b = ring[i];
    if (a.y <= p.y !== b.y <= p.y) {
      const side = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
      if (b.y > a.y ? side > 0 : side < 0) turns += b.y > a.y ? 1 : -1;
    }
  }
  return turns !== 0;
}

/** Whether the Spot or Region Eraser takes this point of a line. */
function takes(q: Rub, p: Pt): boolean {
  if (p.x < q.box.l || p.x > q.box.r || p.y < q.box.t || p.y > q.box.b) return false;
  if (q.mode === 'region') return inside(p, q.pts);
  if (q.pts.length === 1) return Math.hypot(p.x - q.pts[0].x, p.y - q.pts[0].y) <= q.reach;
  for (let i = 1; i < q.pts.length; i++) if (distToSegment(p, q.pts[i - 1], q.pts[i]) <= q.reach) return true;
  return false;
}

/** A place on a line: its index among the line's points (1.5: halfway from the second to the third). */
type Spot = { at: number; p: Pt };

/** Cut a line where the eraser went: the parts that stay and the parts that go, looked at every `step` pixels. */
function cutLine(pts: Pt[], cuts: Rub[], step: number): { stay: Spot[][]; go: Spot[][] } {
  const stay: Spot[][] = [], go: Spot[][] = [];
  let run: Spot[] = [], last: Spot | null = null, lastGoes = false;
  const look = (s: Spot, own: boolean) => {
    const goes = cuts.some(q => takes(q, s.p));
    if (!last || goes !== lastGoes) {
      if (last && run[run.length - 1] !== last) run.push(last); // the part before ends here
      run = [s];
      (goes ? go : stay).push(run);
    } else if (own) run.push(s);
    last = s;
    lastGoes = goes;
  };
  pts.forEach((b, i) => {
    if (i) {
      const a = pts[i - 1], n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step);
      for (let k = 1; k < n; k++) look({ at: i - 1 + k / n, p: { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n } }, false);
    }
    look({ at: i, p: b }, true);
  });
  return { stay, go };
}

const meets = (a: Box, b: Box) => a.l <= b.r && a.r >= b.l && a.t <= b.b && a.b >= b.t;

/** What these Spot and Region erasures take from a stroke. */
function takenFrom(s: Shape, cuts: Rub[]): Spot[][] {
  const near = cuts.filter(q => meets(s.box, q.box));
  return near.length ? cutLine(s.pts, near, 2).go : [];
}

/** Paint the parts that go out of the box, a little wider than the line. */
function paintParts(s: Shape, parts: Spot[][], p: Page) {
  const list = parts.map(r => ({ ...s, pts: r.length > 1 ? r.map(q => q.p) : [r[0].p, { x: r[0].p.x + 0.5, y: r[0].p.y }] }));
  paintOut(list, p);
}

/**
 * A stroke the Spot or Region Eraser went over, as new strokes for the parts that stay (none: all of it
 * goes). Null: leave it as it is, because NOTE itself has cut it before (its points don't show where, so
 * what was erased would come back), or because a part couldn't be made.
 */
async function partsOf(m: { num: number }, cuts: Rub[], p: Page): Promise<{ els: any[]; shapes: Shape[] } | null> {
  const got: any = await PluginFileAPI.getElement(p.path, p.page, m.num);
  const e = got?.success ? got.result : null;
  const els: any[] = [], shapes: Shape[] = [];
  let ok = false;
  try {
    const n = await e.stroke.points.size();
    const raw: Pt[] = await e.stroke.points.getRange(0, n);
    const { stay, go } = cutLine(raw.map(fromNote), cuts, 1);
    if (!go.length) return null;
    const cutBefore = ((await e.stroke.eraseLineTrailNums?.size()) ?? 0) > 0;
    if (cutBefore && stay.length) return null;
    const all = async (list: any): Promise<any[] | null> => (list && (await list.size()) === n ? list.getRange(0, n) : null);
    const [pressures, directions] = stay.length ? await Promise.all([all(e.stroke.pressures), all(e.stroke.markPenDirection)]) : [null, null];
    for (const run of stay) {
      const pts = run.map(s => s.p);
      const b = boxOf(pts);
      if (Math.hypot(b.r - b.l, b.b - b.t) < 2) continue; // a crumb
      const made: any = await PluginCommAPI.createElement(0);
      const el = made?.success ? made.result : null;
      if (!el?.stroke) return null;
      els.push(el);
      el.type = 0;
      el.pageNum = p.page;
      el.thickness = e.thickness;
      el.maxX = e.maxX;
      el.maxY = e.maxY;
      el.stroke.penType = e.stroke.penType;
      el.stroke.penColor = e.stroke.penColor;
      const own = run.map(s => (Number.isInteger(s.at) ? raw[s.at] : toNote(s.p)));
      if (!(await el.stroke.points.setRange(0, own.length, own))) return null;
      if (pressures) await el.stroke.pressures.setRange(0, run.length, run.map(s => pressures[Math.round(s.at)]));
      if (directions) await el.stroke.markPenDirection.setRange(0, run.length, run.map(s => directions[Math.round(s.at)]));
      shapes.push(shapeOf(pts, e.thickness ?? 400, p.w));
    }
    ok = true;
    return { els, shapes };
  } catch {
    return null;
  } finally {
    if (e) freeElements([e]);
    if (!ok) freeElements(els);
  }
}

function paintOut(list: Shape[], p: Page) {
  if (list.length) Toolbar.magErased(list.map(m => [(m.width * 1.5 + 6) / p.k, ...m.pts.flatMap(q => [q.x / p.k, q.y / p.k])]));
}

let rubMax = 0, rubSum = 0, rubCount = 0;

/**
 * The eraser is rubbing: strokes under it go from the box now, without waiting for NOTE (or for the
 * pen to lift). They are erased from the page when it lifts (erase()).
 */
function rubbing(xy: Rubbed, at: number) {
  if (!page) return;
  rubs++;
  const q = rubPath(xy, page);
  if (q.mode !== 'stroke') {
    const p = page;
    const all = [...(items ?? []).map(m => m.stroke), ...onTheWay, ...addedMeanwhile];
    for (const s of all) if (s && !rubbed.has(s)) paintParts(s, takenFrom(s, [q]), p);
    rubTook(at);
    return;
  }
  const hit: Shape[] = [];
  for (const m of items ?? []) if (m.stroke && !rubbed.has(m.stroke) && underRub(m.stroke, q)) hit.push(m.stroke);
  for (const m of [...onTheWay, ...addedMeanwhile]) if (!rubbed.has(m) && !hit.includes(m) && underRub(m, q)) hit.push(m);
  if (!hit.length) return;
  for (const m of hit) rubbed.add(m);
  paintOut(hit, page);
  rubTook(at);
}

function rubTook(at: number) {
  const ms = Date.now() - at;
  rubMax = Math.max(rubMax, ms);
  rubSum += ms;
  rubCount++;
  magDiag.rubSpeed = `${Math.round(rubSum / rubCount)} ms on average, ${rubMax} ms at most, ${rubCount} times`;
}

const eraseSpeeds: string[] = []; // the last few, for the report

function noteErase(s: string) {
  eraseSpeeds.push(s);
  if (eraseSpeeds.length > 10) eraseSpeeds.shift();
  magDiag.eraseSpeed = eraseSpeeds.join(' | ');
}

async function erase(list: Rubbed[]) {
  const t0 = Date.now();
  if (eraseBatch === list) eraseBatch = null;
  const els: any[] = []; // the parts that stay
  try {
    await followPage();
    if (!page) return;
    const p = page;
    const paths = list.map(xy => rubPath(xy, p));
    const strokes = paths.filter(q => q.mode === 'stroke'), cuts = paths.filter(q => q.mode !== 'stroke');
    const whole = (s: Shape) => rubbed.has(s) || strokes.some(q => underRub(s, q));
    const find = () => (items ?? []).filter(m => !!m.stroke && (whole(m.stroke) || takenFrom(m.stroke, cuts).length > 0));
    // Most are painted out of the box already, while rubbing.
    const paint = (hit: { stroke: Shape | null }[]) => {
      paintOut(hit.map(m => m.stroke!).filter(m => !rubbed.has(m) && whole(m)), p);
      for (const m of hit) if (!whole(m.stroke!)) paintParts(m.stroke!, takenFrom(m.stroke!, cuts), p);
    };
    let reads = 0;
    const read = async (again: boolean) => {
      reads++;
      const why = await readPage(again);
      if (why) magDiag.erase = `couldn't read the page (${why})`;
      return !why;
    };
    const unread = wroteUnread;
    if (!items && !(await read(false))) return;
    let hit = find();
    if (!hit.length && reads && unread) {
      // NOTE may not have saved the latest strokes yet: read once more.
      await Toolbar.delay(400);
      if (!(await read(true))) return;
      hit = find();
    }
    if (!hit.length) {
      magDiag.erase = 'nothing under the eraser';
      return;
    }
    paint(hit);
    const t1 = Date.now();
    if (!(await numbersFor(hit, p))) {
      if (!(await read(true))) {
        refreshSoon(300); // show what's still there
        return;
      }
      hit = find();
      if (!hit.length) {
        magDiag.erase = 'gone from the page already';
        return;
      }
      paint(hit);
    }
    const t2 = Date.now();
    // Strokes cut by the Spot or Region Eraser: the parts that stay go on the page as the stroke goes.
    const parts = await Promise.all(hit.map(m => (whole(m.stroke!) ? { els: [], shapes: [] } : partsOf(m, cuts, p))));
    const left = parts.filter(x => !x).length;
    hit = hit.filter((_, i) => parts[i]);
    const shapes = parts.flatMap(x => x?.shapes ?? []);
    els.push(...parts.flatMap(x => x?.els ?? []));
    if (left) refreshSoon(300); // show them whole again
    if (!hit.length) {
      magDiag.erase = `left ${left} stroke${left === 1 ? '' : 's'} as they were`;
      return;
    }
    const remove = (): Promise<any> =>
      (els.length
        ? PluginCommAPI.batchUpdatePageElements(hit.map(m => m.num), els, p.page, null)
        : PluginCommAPI.deletePageElements(hit.map(m => m.num), p.page, null)) as Promise<any>;
    const failed = (r: any) => !r?.success || r.result === false;
    let res = await remove();
    let again = '';
    if (failed(res)) {
      again = `, refused at first (${errText(res)})`;
      if (await numbersFor(hit, p, true)) res = await remove();
    }
    if (failed(res)) {
      magDiag.erase = `NOTE refused (${errText(res)})`;
      noteErase(`${hit.length}: NOTE refused twice (${errText(res)}), numbers ${hit.map(m => m.num).slice(0, 6).join(' ')}, on page ${items?.length ?? '?'}`);
      forget();
      rubbed.clear();
      refreshSoon(300); // show what's still there
      return;
    }
    dirty = true;
    pictureOld = true;
    const gone = new Set(hit);
    for (const m of hit) rubbed.delete(m.stroke!);
    items = (items ?? []).filter(m => !gone.has(m));
    for (const stroke of shapes) items.push({ num: -1, stroke });
    changed = true;
    magDiag.erase = `erased ${hit.length} stroke${hit.length === 1 ? '' : 's'}${shapes.length ? `, ${shapes.length} part${shapes.length === 1 ? '' : 's'} stayed` : ''}${left ? `, left ${left} as they were` : ''}`;
    noteErase(`${hit.length}: ${Date.now() - t0} (find ${t1 - t0}, check ${t2 - t1}, NOTE ${Date.now() - t2}, page reads ${reads}, on page ${items.length}${again})`);
    if (!left) refreshSoon(4000);
  } catch (e) {
    forget();
    magDiag.erase = `failed (${String(e)})`;
  } finally {
    if (els.length) freeElements(els);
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
    strokeWritten(e.points, e.thin ?? 1);
  } else if (e.kind === 'placed') {
    // The picture is of the whole page, so moving the frame alone doesn't need a new one.
    if (pictureOld || since > 80) refreshSoon(200);
  } else if (e.kind === 'eraser') readAhead();
  else if (e.kind === 'rub') rubbing({ xy: e.points, mode: MODES[e.mode] ?? 'stroke' }, e.at);
  else if (e.kind === 'lasso') magDiag.erase = 'the stylus button was pressed twice (lasso): nothing erased';
  else if (e.kind === 'pen') {
    penNear = e.near;
    if (!e.near && unsure) {
      unsure = false;
      void contentChanged().then(yes => yes && magPageChanged());
    }
    if (!e.near && refreshWaiting) {
      refreshWaiting = false;
      refreshSoon(300);
    }
  }
  else if (e.kind === 'erase') {
    rubs++;
    eraserUsed({ xy: e.points, mode: MODES[e.mode] ?? 'stroke' });
  }
  else if (e.kind === 'prefs') {
    // Changed on the box itself: it has it already.
    shape = shapeKey(e.size, e.zoom);
    updateSettings({ magScale: e.zoom, magRealPen: e.realPen, magSize: e.size });
  }
  else if (e.kind === 'closed') {
    open = false;
    batch = null;
    eraseBatch = null;
    if (e.why === 'left NOTE') {
      page = null;
      forget();
    } else {
      // Strokes still waiting go on the page first.
      void enqueue(async () => {
        const p = page;
        if (!open) {
          page = null;
          forget();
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
    sendErasers();
    Toolbar.magSetFingers(!!getSettings().magFingers);
    sendShape();
  });
}
