/**
 * Items that run past the page's edge. NOTE's lasso (and a plugin's) can't take in anything that
 * hangs off the page, so Select All and Erase All fail on such a page. Text boxes and pictures
 * (one rectangle each) can be moved back onto the page, or, when bigger than the page, shrunk.
 * Changes go through the page itself (modifyPageElements), so NOTE's undo doesn't cover them.
 */
import { freeElements } from './elements';
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI } from 'sn-plugin-lib';
import { saveAndSettle, waitForNote } from './notewait';

/** How the last off-page fix went, for Diagnostics. */
export const offPageDiag = { route: 'not used yet' };

type Rect = { left: number; top: number; right: number; bottom: number };
type Page = { path: string; page: number };

const TEXT_TYPES = [500, 501, 502];
const PICTURE = 200;

export type OffPageItem = { el: any; kind: 'text box' | 'picture'; rect: Rect; tooBig: boolean; side: string };

export type OffPageScan = { items: OffPageItem[]; w: number; h: number; error?: string };

function rectOf(e: any): { kind: OffPageItem['kind']; rect: Rect } | null {
  if (TEXT_TYPES.includes(e?.type) && e?.textBox?.textRect) return { kind: 'text box', rect: e.textBox.textRect };
  if (e?.type === PICTURE && e?.picture?.rect) return { kind: 'picture', rect: e.picture.rect };
  return null;
}

/** Which edge(s) a rectangle runs past, in words. */
function sideOf(r: Rect, w: number, h: number): string {
  const s: string[] = [];
  if (r.bottom > h) s.push('bottom');
  if (r.top < 0) s.push('top');
  if (r.right > w) s.push('right');
  if (r.left < 0) s.push('left');
  return s.join(' and ');
}

function errText(res: any): string {
  if (!res) return 'no answer';
  if (res.error) return `code ${res.error.code ?? '?'}: ${res.error.message ?? 'no message'}`;
  return 'it answered false';
}

/** Find text boxes and pictures on the page that run past its edges. */
export async function scanOffPage(cur: Page): Promise<OffPageScan> {
  try {
    await PluginNoteAPI.saveCurrentNote();
  } catch {
    // read what's saved
  }
  let w = 0, h = 0;
  const size: any = await PluginFileAPI.getPageSize(cur.path, cur.page);
  if (size?.success && size.result?.width > 0) {
    w = size.result.width;
    h = size.result.height;
  } else return { items: [], w, h, error: `the page size is unknown (${errText(size)})` };
  const res: any = await PluginFileAPI.getElements(cur.page, cur.path);
  if (!res?.success || !Array.isArray(res.result)) return { items: [], w, h, error: `reading the page failed (${errText(res)})` };
  const items: OffPageItem[] = [];
  for (const el of res.result) {
    const r = rectOf(el);
    if (!r) continue;
    const { rect } = r;
    if (rect.left >= 0 && rect.top >= 0 && rect.right <= w && rect.bottom <= h) continue;
    const tooBig = rect.right - rect.left > w || rect.bottom - rect.top > h;
    items.push({ el, kind: r.kind, rect, tooBig, side: sideOf(rect, w, h) });
  }
  const kept = new Set(items.map(i => i.el));
  freeElements((res.result as any[]).filter(e => !kept.has(e)));
  return { items, w, h };
}

function currentRect(it: OffPageItem): Rect {
  return it.kind === 'text box' ? it.el.textBox.textRect : it.el.picture.rect;
}

function setRect(it: OffPageItem, r: Rect) {
  if (it.kind === 'text box') it.el.textBox.textRect = r;
  else it.el.picture.rect = r;
}

function okRes(res: any): boolean {
  return !!res?.success && res.result !== false;
}

/** Move one item with NOTE's own lasso: select its rectangle, then move the selection to `to`. */
async function lassoMove(from: Rect, to: Rect): Promise<string | null> {
  const sel: any = await PluginCommAPI.lassoElements(from);
  if (!okRes(sel)) return `lasso refused (${errText(sel)})`;
  try {
    const got: any = await PluginCommAPI.getLassoRect();
    const g = got?.result;
    // The selection must be this item alone (about its size), or the move would take others along.
    if (g && typeof g.left === 'number') {
      const gw = g.right - g.left, gh = g.bottom - g.top, fw = from.right - from.left, fh = from.bottom - from.top;
      if (Math.abs(gw - fw) > fw * 0.2 + 20 || Math.abs(gh - fh) > fh * 0.2 + 20) return `the lasso took more than the item (${gw}×${gh})`;
      const dx = to.left - from.left, dy = to.top - from.top;
      to = { left: g.left + dx, top: g.top + dy, right: g.right + dx, bottom: g.bottom + dy };
    }
    const mv: any = await PluginCommAPI.resizeLassoRect(to);
    if (!okRes(mv)) return `moving the lasso refused (${errText(mv)})`;
    return null;
  } finally {
    await PluginCommAPI.setLassoBoxState(2).catch(() => null);
  }
}

/**
 * Put the changed items on the page. First each by NOTE's lasso (NOTE's own move); if that's
 * refused, the item is changed directly, with the lasso closed and NOTE settled first (changing the
 * page with a lasso open, then reloading, crashed NOTE).
 */
async function modify(cur: Page, list: OffPageItem[], to: Rect[]): Promise<string | null> {
  const routes: string[] = [];
  const direct: OffPageItem[] = [];
  for (let i = 0; i < list.length; i++) {
    const why = list[i].tooBig ? 'too big for the lasso' : await lassoMove(list[i].rect, to[i]);
    if (why) {
      routes.push(`${list[i].kind}: ${why}, changed directly`);
      setRect(list[i], to[i]);
      direct.push(list[i]);
    } else routes.push(`${list[i].kind}: moved by the lasso`);
  }
  offPageDiag.route = routes.join('; ');
  if (direct.length === 0) {
    await saveAndSettle();
    return null;
  }
  await PluginCommAPI.setLassoBoxState(2).catch(() => null);
  await saveAndSettle();
  const byLayer = new Map<number, any[]>();
  for (const it of direct) {
    const l = typeof it.el.layerNum === 'number' ? it.el.layerNum : 0;
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l)!.push(it.el);
  }
  for (const [layer, els] of byLayer) {
    const res: any = await PluginCommAPI.modifyPageElements(els, cur.page, layer);
    if (!okRes(res)) return `NOTE refused the change (${errText(res)})`;
  }
  await saveAndSettle();
  try {
    await PluginCommAPI.reloadFile();
    await waitForNote(cur.page, 3000);
  } catch {
    // shown at the next redraw
  }
  return null;
}

/**
 * Off-page writing (strokes can't be read as rectangles): if NOTE's lasso can take in the whole
 * page and the selection runs past the page but would fit on it, slide the whole selection onto
 * the page. Everything keeps its place relative to the rest.
 */
export async function slideAllOnto(cur: Page, w: number, h: number): Promise<string> {
  const sel: any = await PluginCommAPI.lassoElements({ left: 0, top: 0, right: w, bottom: h });
  if (!okRes(sel)) return `writing: the lasso refused (${errText(sel)})`;
  try {
    const got: any = await PluginCommAPI.getLassoRect();
    const g = got?.result;
    if (!g || typeof g.left !== 'number') return "writing: the selection's size is unknown";
    const gw = g.right - g.left, gh = g.bottom - g.top;
    if (g.left >= 0 && g.top >= 0 && g.right <= w && g.bottom <= h) return 'writing: nothing past the edge';
    if (gw > w || gh > h) return `writing: everything together (${gw}×${gh}) is bigger than the page, left as it is`;
    const left = Math.max(0, Math.min(w - gw, g.left)), top = Math.max(0, Math.min(h - gh, g.top));
    const mv: any = await PluginCommAPI.resizeLassoRect({ left, top, right: left + gw, bottom: top + gh });
    return okRes(mv) ? 'writing: slid onto the page' : `writing: the move was refused (${errText(mv)})`;
  } finally {
    await PluginCommAPI.setLassoBoxState(2).catch(() => null);
  }
}

/** Move every item that fits on the page fully onto it, keeping its size. Returns how many, or why not. */
const GAP = 24;

function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.right + GAP && b.left < a.right + GAP && a.top < b.bottom + GAP && b.top < a.bottom + GAP;
}

/**
 * The nearest spot to r (same size, on the page) that doesn't overlap the items already placed:
 * tried in rings of growing distance, along the edge first, so items line up instead of stacking.
 */
function freeSpot(r: Rect, placed: Rect[], w: number, h: number): Rect {
  const rw = r.right - r.left, rh = r.bottom - r.top;
  const at = (x: number, y: number): Rect => {
    const left = Math.max(0, Math.min(w - rw, x)), top = Math.max(0, Math.min(h - rh, y));
    return { left, top, right: left + rw, bottom: top + rh };
  };
  if (!placed.some(p => overlaps(r, p))) return r;
  const step = 40;
  for (let ring = 1; ring * step < Math.max(w, h); ring++) {
    const d = ring * step;
    const tries = [
      [d, 0], [-d, 0], [0, d], [0, -d],
      [d, d], [-d, d], [d, -d], [-d, -d],
    ];
    for (const [dx, dy] of tries) {
      const c = at(r.left + dx, r.top + dy);
      if (!placed.some(p => overlaps(c, p))) return c;
    }
  }
  return r; // no free room: same spot as before
}

export async function moveOnto(cur: Page, scan: OffPageScan): Promise<{ moved: number; error?: string }> {
  const list = scan.items.filter(it => !it.tooBig);
  const to: Rect[] = [];
  for (const it of list) {
    const r = it.rect, rw = r.right - r.left, rh = r.bottom - r.top;
    const left = Math.max(0, Math.min(scan.w - rw, r.left));
    const top = Math.max(0, Math.min(scan.h - rh, r.top));
    to.push(freeSpot({ left, top, right: left + rw, bottom: top + rh }, to, scan.w, scan.h));
  }
  if (list.length === 0) return { moved: 0 };
  const why = await modify(cur, list, to);
  return why ? { moved: 0, error: why } : { moved: list.length };
}

/** The smallest text a shrink may leave: half the size it had. */
const MIN_TEXT_SCALE = 0.5;

/** Items bigger than the page: whether each can shrink to fit (text no smaller than half). */
export function shrinkable(scan: OffPageScan): { ok: OffPageItem[]; tooSmall: OffPageItem[] } {
  const ok: OffPageItem[] = [], tooSmall: OffPageItem[] = [];
  for (const it of scan.items.filter(i => i.tooBig)) {
    const s = scaleFor(it, scan);
    if (it.kind === 'text box' && s < MIN_TEXT_SCALE) tooSmall.push(it);
    else ok.push(it);
  }
  return { ok, tooSmall };
}

function scaleFor(it: OffPageItem, scan: OffPageScan): number {
  const r = it.rect, rw = r.right - r.left, rh = r.bottom - r.top;
  return Math.min(1, (scan.w * 0.98) / rw, (scan.h * 0.98) / rh);
}

/** Shrink items to fit inside the page: pictures evenly, text boxes by a smaller font. */
export async function shrinkOnto(cur: Page, scan: OffPageScan, list: OffPageItem[]): Promise<string | null> {
  for (const it of list) {
    const s = scaleFor(it, scan);
    const r = it.rect;
    if (it.kind === 'picture') {
      const rw = Math.floor((r.right - r.left) * s), rh = Math.floor((r.bottom - r.top) * s);
      const left = Math.max(0, Math.min(scan.w - rw, r.left)), top = Math.max(0, Math.min(scan.h - rh, r.top));
      setRect(it, { left, top, right: left + rw, bottom: top + rh });
    } else {
      // Smaller text in a box that fits the page: the same width at most, from the top.
      const rw = Math.min(r.right - r.left, scan.w);
      const left = Math.max(0, Math.min(scan.w - rw, r.left));
      const top = Math.max(0, Math.min(scan.h - Math.floor((r.bottom - r.top) * s), r.top));
      it.el.textBox.fontSize = Math.max(8, Math.floor((it.el.textBox.fontSize || 32) * s));
      setRect(it, { left, top, right: left + rw, bottom: Math.min(scan.h, top + Math.floor((r.bottom - r.top) * s)) });
    }
  }
  // Shrinking changes size and font, so it's always done directly (the rects are already set).
  return list.length ? modify(cur, list.map(it => ({ ...it, tooBig: true })), list.map(it => currentRect(it))) : null;
}

/** "A text box runs past the bottom of the page" for the first item, and how many more. */
export function describe(items: OffPageItem[]): string {
  if (items.length === 0) return '';
  const a = items[0];
  const more = items.length > 1 ? ` (and ${items.length - 1} more)` : '';
  return `A ${a.kind} runs past the ${a.side || 'edge'} of the page${more}`;
}
