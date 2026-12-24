/**
 * Text box (a custom button action): puts an empty text box in the middle of the screen with NOTE's
 * own text settings, ready to tap and type or write in with NOTE's editor. A box that is still empty
 * when you move on (another tool, another page or note) is deleted again.
 *
 * NOTE's plugin library refuses an empty text box before it reaches NOTE, so the native call is made
 * directly first; if NOTE refuses that too, the box gets one invisible character (a zero-width space).
 * The box has a thin border so it can be seen. Empty boxes are only deleted on the page that is open
 * (a delete through the file is undone when NOTE saves the open note); ones left on other pages are
 * swept the next time a box is made on that page.
 */
import { freeElements } from './elements';
import { TurboModuleRegistry } from 'react-native';
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI } from 'sn-plugin-lib';
import { Toolbar } from './native';

const ZWSP = '\u200B';
// NOTE's own new text box (from the system log): this font and size, left-aligned, 82 x 48 at first.
const FONT = '/system/fonts/DroidSansFallbackFull.ttf';
const FONT_SIZE = 36;
const BOX_W = 82, BOX_H = 48;

/** For Diagnostics: how the last box was made and what happened to it. */
export const textBoxDiag = { last: 'not used yet', hint: '' };

function errText(res: any): string {
  if (!res) return 'no answer';
  if (res.error) return `code ${res.error.code ?? '?'}: ${res.error.message ?? 'no message'}`;
  if (res.success && res.result === false) return 'it answered false';
  return JSON.stringify(res).slice(0, 120);
}

type Pending = { path: string; page: number; rect: { left: number; top: number; right: number; bottom: number } };
let pending: Pending | null = null;
/** Empty boxes swept during the last cleanup (reported with the next box). */
let lastSwept = 0;

/** Until NOTE shows the page (no extra settle time). */
async function waitForPage(page: number, maxMs: number): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const res: any = await PluginCommAPI.getCurrentPageNum();
    if (res?.success && res.result === page) return;
    await Toolbar.delay(100);
  }
}

const emptyText = (t: unknown) => typeof t !== 'string' || t.replace(/\u200B/g, '').trim() === '';

/** Put the box in the middle of the screen. Returns null when done, or why it didn't work. */
export async function insertTextBox(screen: { width: number; height: number }, here: { path: string; page: number }): Promise<string | null> {
  const t0 = Date.now();
  await cleanUpTextBox(here); // an earlier empty box goes first (and other empty ones on this page)
  const swept = lastSwept;
  lastSwept = 0;
  const cx = Math.round(screen.width / 2), cy = Math.round(screen.height / 2);
  const rect = { left: cx - BOX_W / 2, top: cy - BOX_H / 2, right: cx + BOX_W / 2, bottom: cy + BOX_H / 2 };
  const box = (text: string) => ({
    fontSize: FONT_SIZE,
    fontPath: FONT,
    textContentFull: text,
    textRect: rect,
    textAlign: 0,
    textBold: 0,
    textItalics: 0,
    textFrameWidthType: 1, // auto width: grows as you type
    textFrameStyle: 3, // a thin border, so the new box shows
    textEditable: 0,
  });
  let how = '';
  let res: any = null;
  try {
    const native: any = TurboModuleRegistry.get('NativePluginAPI');
    if (native?.insertText) {
      res = await native.insertText(box(''));
      if (res?.success && res.result !== false) how = 'empty box';
    }
  } catch (e) {
    res = { error: { message: String(e) } };
  }
  if (!how) {
    const first = errText(res);
    res = await PluginNoteAPI.insertText(box(ZWSP));
    if (!res?.success || res.result === false) {
      textBoxDiag.last = `refused (empty: ${first}; invisible character: ${errText(res)})`;
      return `NOTE refused the text box (${errText(res)})`;
    }
    how = `invisible character (an empty box was refused: ${first})`;
  }
  pending = { path: here.path, page: here.page, rect };
  textBoxDiag.last = `made with ${how}${swept ? `; swept ${swept} empty box${swept === 1 ? '' : 'es'} left earlier` : ''}`;
  const t1 = Date.now();
  try {
    // Reload so the box shows, then only a short wait: the double-tap needs the page drawn, not saved.
    await PluginCommAPI.reloadFile();
    await waitForPage(here.page, 2000);
    await Toolbar.delay(200);
  } catch {
    // shown at the next redraw
  }
  // Open it for typing: NOTE opens a box on a finger double-tap.
  let tap = '';
  try {
    tap = await Toolbar.injectDoubleTap(cx, cy);
  } catch (e) {
    tap = `refused: ${String(e)}`;
  }
  textBoxDiag.last += `; double-tap: ${tap}; timing: box ${t1 - t0} ms, shown and tapped ${Date.now() - t1} ms`;
  textBoxDiag.hint = tap.startsWith('ok') ? '' : 'Double-tap the box to type';
  return null;
}

/** Whether a box made here may still be empty (worth checking when you move on). */
export function textBoxPending(): boolean {
  return pending !== null;
}

/**
 * You moved on (another tool, page or note): if the box made last is still empty, delete it.
 * cur: where you are now (null if unknown).
 */
export async function cleanUpTextBox(cur?: { path: string; page: number } | null): Promise<void> {
  const p = pending;
  if (!p) return;
  pending = null;
  let read: unknown = null;
  try {
    const same = !!cur && cur.path === p.path && cur.page === p.page;
    if (same) await PluginNoteAPI.saveCurrentNote();
    const res: any = await PluginFileAPI.getElements(p.page, p.path);
    read = res?.result;
    if (!res?.success || !Array.isArray(res.result)) {
      textBoxDiag.last += `; couldn't check it later (${errText(res)})`;
      return;
    }
    // The box: a text box starting where it was put (NOTE may have grown it to the right and down).
    const box = (res.result as any[]).find(
      e => e?.textBox && Math.abs((e.textBox.textRect?.left ?? -1e9) - p.rect.left) < 3 && Math.abs((e.textBox.textRect?.top ?? -1e9) - p.rect.top) < 3,
    );
    if (!box) {
      textBoxDiag.last += '; later: not found (moved or already gone)';
      return;
    }
    if (!emptyText(box.textBox.textContentFull)) {
      textBoxDiag.last += '; later: you used it, so it stays';
      // Take out the invisible character it was made with.
      const t: string = box.textBox.textContentFull;
      if (same && t.includes(ZWSP)) {
        box.textBox.textContentFull = t.replace(/\u200B/g, '');
        const m: any = await PluginCommAPI.modifyPageElements([box], p.page, typeof box.layerNum === 'number' ? box.layerNum : 0);
        textBoxDiag.last += m?.success && m.result !== false ? ' (invisible character taken out)' : ` (taking out the invisible character failed: ${errText(m)})`;
      }
      return;
    }
    if (!same) {
      textBoxDiag.last += '; later: still empty, but you were on another page (swept next time)';
      return;
    }
    const del: any = await PluginCommAPI.deletePageElements([box.numInPage], p.page);
    textBoxDiag.last += del?.success && del.result !== false ? '; later: still empty, so it was deleted' : `; later: still empty, but deleting failed (${errText(del)})`;
    if (same && cur) lastSwept = await sweepEmptyBoxes(cur);
  } catch (e) {
    textBoxDiag.last += `; checking it later failed (${String(e)})`;
  } finally {
    freeElements(read);
  }
}

/** Delete every empty text box on the open page (ones made here and never used). Returns how many. */
async function sweepEmptyBoxes(here: { path: string; page: number }): Promise<number> {
  try {
    await PluginNoteAPI.saveCurrentNote();
    const res: any = await PluginFileAPI.getElements(here.page, here.path);
    if (!res?.success || !Array.isArray(res.result)) return 0;
    const nums = (res.result as any[])
      .filter(e => e?.textBox && emptyText(e.textBox.textContentFull) && typeof e.numInPage === 'number')
      .map(e => e.numInPage as number);
    freeElements(res.result);
    if (nums.length === 0) return 0;
    const del: any = await PluginCommAPI.deletePageElements(nums, here.page);
    return del?.success && del.result !== false ? nums.length : 0;
  } catch {
    return 0;
  }
}
