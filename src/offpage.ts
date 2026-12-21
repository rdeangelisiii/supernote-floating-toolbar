/**
 * Items that run past the page's edge. NOTE's lasso (and a plugin's) can't take in anything that
 * hangs off the page, so Select All and Erase All fail on such a page. Text boxes and pictures
 * (one rectangle each) can be moved back onto the page, or, when bigger than the page, shrunk.
 * Changes go through the page itself (modifyPageElements), so NOTE's undo doesn't cover them.
 */
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI } from 'sn-plugin-lib';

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
  return { items, w, h };
}

function setRect(it: OffPageItem, r: Rect) {
  if (it.kind === 'text box') it.el.textBox.textRect = r;
  else it.el.picture.rect = r;
}

async function modify(cur: Page, list: OffPageItem[]): Promise<string | null> {
  const byLayer = new Map<number, any[]>();
  for (const it of list) {
    const l = typeof it.el.layerNum === 'number' ? it.el.layerNum : 0;
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l)!.push(it.el);
  }
  for (const [layer, els] of byLayer) {
    const res: any = await PluginCommAPI.modifyPageElements(els, cur.page, layer);
    if (!res?.success || res.result === false) return `NOTE refused the change (${errText(res)})`;
  }
  try {
    await PluginCommAPI.reloadFile();
  } catch {
    // shown at the next redraw
  }
  return null;
}

/** Move every item that fits on the page fully onto it, keeping its size. Returns how many, or why not. */
export async function moveOnto(cur: Page, scan: OffPageScan): Promise<{ moved: number; error?: string }> {
  const list = scan.items.filter(it => !it.tooBig);
  for (const it of list) {
    const r = it.rect, rw = r.right - r.left, rh = r.bottom - r.top;
    const left = Math.max(0, Math.min(scan.w - rw, r.left));
    const top = Math.max(0, Math.min(scan.h - rh, r.top));
    setRect(it, { left, top, right: left + rw, bottom: top + rh });
  }
  if (list.length === 0) return { moved: 0 };
  const why = await modify(cur, list);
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
  return list.length ? modify(cur, list) : null;
}

/** "A text box runs past the bottom of the page" for the first item, and how many more. */
export function describe(items: OffPageItem[]): string {
  if (items.length === 0) return '';
  const a = items[0];
  const more = items.length > 1 ? ` (and ${items.length - 1} more)` : '';
  return `A ${a.kind} runs past the ${a.side || 'edge'} of the page${more}`;
}
