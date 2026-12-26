// Auto-erase tap spots: a double or triple tap of the pen's tip leaves a small ink spot for each tap.
// Once the taps have switched the tool, NOTE's own lasso selects those spots and deletes them, so
// NOTE's undo keeps its steps (deleting them by number would clear it). The lasso calls work with any
// tool in use. NOTE finds a stroke only when the rectangle has room for all of it, so that is made big
// enough for every spot. Exactly as many pen strokes as the taps made, and nothing else, must then be
// selected: those are the spots. Otherwise something else is there too, and they all stay.
// Direct erase (Settings, off at first) deletes them by number instead: no selection box shows, but it
// resets NOTE's undo.
import { PixelRatio } from 'react-native';
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI } from 'sn-plugin-lib';
import { freeElements } from './elements';
import { layerInUse } from './layers';
import { magPageChanged } from './magwrite';
import { Toolbar } from './native';
import { withTimeout } from './notewait';

const TRIES = 3; // NOTE may not have taken in the last tap yet
const AGAIN_MS = 250;
const EDGE = 12; // pixels (1 mm) of room around the spots: the ink is a few pixels off from the touch
const LEAST = 180; // pixels: NOTE never makes a selection's box smaller, however small what's in it
const WIDTH_PER_MM = 1200; // a pen's width value for a line of 1 mm

const okRes = (r: any) => !!r?.success && r.result !== false;
const close = () => PluginCommAPI.setLassoBoxState(2).catch(() => null);

let busy = false;

type Rect = { left: number; top: number; right: number; bottom: number };
const AGAIN = 'tap spots left: the pen was in use again';
const erased = (n: number) => `${n} tap spot${n > 1 ? 's' : ''} erased`;

/**
 * taps: from CaptureMonitor's onTaps. penWidth: the pen's at the time. screen: in pixels.
 * direct: delete them by number. Returns what happened, for the Shortcuts log.
 */
export async function eraseTapSpots(taps: string, penWidth: number, screen: { width: number; height: number }, direct = false): Promise<string> {
  const [l, t, r, b, moved, count, before] = taps.split(',').map(Number);
  if (busy || [l, t, r, b, moved, count, before].some(n => !Number.isFinite(n))) return 'tap spots not erased';
  busy = true;
  try {
    const pxPerMm = (160 / 25.4) * PixelRatio.get();
    const room = Math.ceil(moved + (penWidth / WIDTH_PER_MM / 2) * pxPerMm + EDGE);
    const rect = {
      left: Math.max(0, l - room),
      top: Math.max(0, t - room),
      right: Math.min(screen.width, r + room),
      bottom: Math.min(screen.height, b + room),
    };
    return direct ? await byNumber(rect, count, before, screen.width) : await byLasso(rect, count, before);
  } catch (e) {
    return `tap spots not erased (${String(e)})`;
  } finally {
    busy = false;
  }
}

async function byLasso(rect: Rect, count: number, before: number): Promise<string> {
  let selected = false;
  try {
    let why = '';
    for (let i = 1; i <= TRIES; i++) {
      if (i > 1) await Toolbar.delay(AGAIN_MS);
      const made = await Toolbar.captureMarks(before);
      if (made === -2) return AGAIN;
      const most = made < 0 ? count : Math.min(made, count);
      if (most === 0) {
        why = 'the taps left no spots';
        continue;
      }
      selected = true;
      if (!okRes(await PluginCommAPI.lassoElements(rect))) {
        why = 'no tap spots found';
        continue;
      }
      const [types, box]: any[] = await Promise.all([PluginCommAPI.getLassoElementTypeCounts(), PluginCommAPI.getLassoRect()]);
      const n = types?.success ? types.result : null;
      const strokes = typeof n?.trailNum === 'number' ? n.trailNum : 0;
      const all = n ? Object.values(n).reduce<number>((a, v) => a + (typeof v === 'number' ? v : 0), 0) : 0;
      const g = box?.success ? box.result : null;
      // Its size and its middle.
      const x = g ? (g.left + g.right) / 2 : -1, y = g ? (g.top + g.bottom) / 2 : -1;
      const size = Math.max(LEAST, rect.right - rect.left, rect.bottom - rect.top) + 2;
      const there = !!g && g.right - g.left <= size && g.bottom - g.top <= size && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      if (all !== strokes || strokes > count || (strokes > 0 && !there)) return 'tap spots left: something else is there too';
      if (strokes !== most) {
        why = strokes > most ? 'tap spots left: something else is there too' : `tap spots left: only ${strokes} of ${most} found`;
        await close();
        selected = false;
        continue;
      }
      if ((await Toolbar.captureMarks(before)) === -2) return AGAIN;
      await PluginCommAPI.setLassoBoxState(3); // hides the selection before NOTE draws it
      if (!okRes(await PluginCommAPI.deleteLassoElements())) return "tap spots left: NOTE didn't delete them";
      magPageChanged();
      return erased(strokes);
    }
    return why;
  } finally {
    if (selected) await close();
  }
}

/** Direct erase: the page's newest strokes that lie where the taps were, as many as the taps made. */
async function byNumber(rect: Rect, count: number, before: number, screenW: number): Promise<string> {
  const [pathRes, pageRes]: any[] = await Promise.all([PluginCommAPI.getCurrentFilePath(), PluginCommAPI.getCurrentPageNum()]);
  const path = pathRes?.success ? String(pathRes.result || '') : '', page = pageRes?.success ? pageRes.result : null;
  if (!path || typeof page !== 'number') return "tap spots left: couldn't tell which page is open";
  const [size, layer]: any[] = await Promise.all([PluginFileAPI.getPageSize(path, page), layerInUse(path, page)]);
  const k = size?.success && size.result?.width > 0 && screenW > 0 ? size.result.width / screenW : 0; // page pixels to a screen pixel
  if (!k) return "tap spots left: couldn't read the page";
  let why = '';
  for (let i = 1; i <= TRIES; i++) {
    // NOTE may tell of its newest strokes only once the note is saved.
    if (i > 1) {
      await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
      await Toolbar.delay(AGAIN_MS);
    }
    const made = await Toolbar.captureMarks(before);
    if (made === -2) return AGAIN;
    const most = made < 0 ? count : Math.min(made, count);
    if (most === 0) {
      why = 'the taps left no spots';
      continue;
    }
    const list: any = await PluginFileAPI.getElementNumList(path, page);
    const nums: number[] = list?.success && Array.isArray(list.result) ? list.result : [];
    const spots: number[] = [];
    // The newest are the last ones, but for strokes on other layers: look a little further back once it's saved.
    for (const num of nums.slice(i > 1 ? -most - 10 : -most).reverse()) {
      if (spots.length < most && (await isSpot(path, page, num, rect, k, layer))) spots.push(num);
    }
    if (spots.length !== most) {
      why = `tap spots left: only ${spots.length} of ${most} found`;
      continue;
    }
    if ((await Toolbar.captureMarks(before)) === -2) return AGAIN;
    const del: any = await PluginCommAPI.deletePageElements(spots, page, layer || null); // null: Main
    if (!okRes(del)) return "tap spots left: NOTE didn't delete them";
    magPageChanged();
    return `${erased(most)} directly`;
  }
  return why;
}

/** Whether this item is a pen stroke on the layer in use, all of it where the taps were. */
async function isSpot(path: string, page: number, num: number, rect: Rect, k: number, layer: number | null): Promise<boolean> {
  const res: any = await PluginFileAPI.getElement(path, page, num);
  const e = res?.success ? res.result : null;
  if (!e) return false;
  try {
    if (e.type !== 0 || (layer !== null && typeof e.layerNum === 'number' && e.layerNum !== layer)) return false;
    const n = await e.contoursSrc.size();
    if (!(n > 0 && n < 50)) return false;
    const pts: { x: number; y: number }[] = (await e.contoursSrc.getRange(0, n)).flat();
    return pts.length > 0 && pts.every(p => p.x >= rect.left * k && p.x <= rect.right * k && p.y >= rect.top * k && p.y <= rect.bottom * k);
  } finally {
    freeElements([e]);
  }
}
