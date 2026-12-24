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
  | { kind: 'erase'; points: number[] }
  | { kind: 'prefs'; zoom: number; realPen: boolean; size: 0 | 1 | 2 }
  | { kind: 'placed' }
  | { kind: 'eraser' }
  | { kind: 'rub'; points: number[]; at: number }
  | { kind: 'pen'; near: boolean }
  | { kind: 'closed'; why: string };

export const magDiag = { open: 'not opened yet', write: 'nothing written yet', erase: 'nothing erased yet', gesture: 'none seen yet', picture: 'not loaded yet', speed: 'nothing written yet', eraseSpeed: 'nothing erased yet', rubSpeed: 'nothing erased yet', read: 'not read yet', touches: 'none yet' };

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
 */
async function numbersFor(hit: { num: number; stroke: Shape | null }[], p: Page): Promise<boolean> {
  if (!changed) return true;
  for (const save of saveFirst ? [true] : [false, true]) {
    if (save) await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
    const res: any = await PluginFileAPI.getElementNumList(p.path, p.page);
    const nums = res?.success ? res.result : null;
    if (!items || !Array.isArray(nums) || nums.length !== items.length) continue;
    items.forEach((m, i) => (m.num = nums[i]));
    if (await sameInNote(hit, p)) {
      if (save) saveFirst = true;
      return true;
    }
  }
  return false;
}

/** Eraser strokes waiting to be done together (null: the next one starts a new group). */
let eraseBatch: number[][] | null = null;

function eraserUsed(xy: number[]) {
  batch = null; // strokes written after it are added after it
  if (eraseBatch) {
    eraseBatch.push(xy);
    return;
  }
  const mine = [xy];
  eraseBatch = mine;
  void enqueue(() => erase(mine));
}

type Rub = { pts: Pt[]; reach: number; box: Box };

/** The eraser's path (screen pixels) on the page, and all it can reach. */
function rubPath(xy: number[], p: Page): Rub {
  const reach = Math.max(6, (p.w / 1404) * 11.8);
  const path: Pt[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) path.push({ x: xy[i] * p.k, y: xy[i + 1] * p.k });
  const b = boxOf(path);
  return { pts: fewer(path, 3), reach, box: { l: b.l - reach, t: b.t - reach, r: b.r + reach, b: b.b + reach } };
}

/** Only strokes near the eraser are looked at point by point. */
function underRub(s: Shape, q: Rub): boolean {
  return s.box.l <= q.box.r && s.box.r >= q.box.l && s.box.t <= q.box.b && s.box.b >= q.box.t && touches(s.pts, q.pts, q.reach);
}

function paintOut(list: Shape[], p: Page) {
  if (list.length) Toolbar.magErased(list.map(m => [(m.width * 1.5 + 6) / p.k, ...m.pts.flatMap(q => [q.x / p.k, q.y / p.k])]));
}

let rubMax = 0, rubSum = 0, rubCount = 0;

/**
 * The eraser is rubbing: strokes under it go from the box now, without waiting for NOTE (or for the
 * pen to lift). They are erased from the page when it lifts (erase()).
 */
function rubbing(xy: number[], at: number) {
  if (!page) return;
  rubs++;
  const q = rubPath(xy, page);
  const hit: Shape[] = [];
  for (const m of items ?? []) if (m.stroke && !rubbed.has(m.stroke) && underRub(m.stroke, q)) hit.push(m.stroke);
  for (const m of [...onTheWay, ...addedMeanwhile]) if (!rubbed.has(m) && !hit.includes(m) && underRub(m, q)) hit.push(m);
  if (!hit.length) return;
  for (const m of hit) rubbed.add(m);
  paintOut(hit, page);
  const ms = Date.now() - at;
  rubMax = Math.max(rubMax, ms);
  rubSum += ms;
  rubCount++;
  magDiag.rubSpeed = `${Math.round(rubSum / rubCount)} ms on average, ${rubMax} ms at most, ${rubCount} times`;
}

const eraseSpeeds: string[] = [];

async function erase(list: number[][]) {
  const t0 = Date.now();
  if (eraseBatch === list) eraseBatch = null;
  try {
    await followPage();
    if (!page) return;
    const p = page;
    const paths = list.map(xy => rubPath(xy, p));
    const find = () => (items ?? []).filter(m => !!m.stroke && (rubbed.has(m.stroke) || paths.some(q => underRub(m.stroke!, q))));
    // Most are painted out of the box already, while rubbing.
    const paint = (hit: { stroke: Shape | null }[]) => paintOut(hit.map(m => m.stroke!).filter(m => !rubbed.has(m)), p);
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
    const res: any = await PluginCommAPI.deletePageElements(hit.map(m => m.num), p.page, null);
    if (!res?.success || res.result === false) {
      magDiag.erase = `NOTE refused (${errText(res)})`;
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
    changed = true;
    magDiag.erase = `erased ${hit.length} stroke${hit.length === 1 ? '' : 's'}`;
    eraseSpeeds.push(`${hit.length}: ${Date.now() - t0} (find ${t1 - t0}, check ${t2 - t1}, NOTE ${Date.now() - t2}, page reads ${reads}, on page ${items.length})`);
    if (eraseSpeeds.length > 10) eraseSpeeds.shift();
    magDiag.eraseSpeed = eraseSpeeds.join(' | ');
    refreshSoon(4000);
  } catch (e) {
    forget();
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
    strokeWritten(e.points, e.thin ?? 1);
  } else if (e.kind === 'placed') {
    // The picture is of the whole page, so moving the frame alone doesn't need a new one.
    if (pictureOld || since > 80) refreshSoon(200);
  } else if (e.kind === 'eraser') readAhead();
  else if (e.kind === 'rub') rubbing(e.points, e.at);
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
    eraserUsed(e.points);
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
    Toolbar.magSetFingers(!!getSettings().magFingers);
    sendShape();
  });
}
