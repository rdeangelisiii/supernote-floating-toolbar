/**
 * Insert (a custom button action): pick a file with Supernote's file chooser and put it on the
 * page.
 * - Pictures (PNG, JPG, WEBP, BMP, GIF's first frame, HEIC): shrunk to fit the page, as a picture.
 * - PDF and note pages: a page chooser with a preview, then that page as a picture.
 * - Text files (.txt): text boxes from the top of the page, continuing on new pages after it
 *   (each page's part measured with NOTE's font, so no box runs off its page).
 * NOTE only reads pictures from some folders, so they're written to the first folder that works.
 */
import { PluginCommAPI, PluginFileAPI, PluginManager, PluginNoteAPI, RattaFileSelector } from 'sn-plugin-lib';
import { onPickerEvent, Toolbar } from './native';
import { pagePicture, pictureFolders } from './pictures';

const IMAGES = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.heic', '.heif'];
const ALL = [...IMAGES, '.pdf', '.note', '.txt'];
// Supernote's own picture chooser lists its types without the dot; both forms are sent.
const SUFFIXES = [...ALL.map(x => x.slice(1)), ...ALL];

/** Last result, for Diagnostics. */
export const insertDiag: { last: string; pages?: number; copied?: string } = { last: 'not used yet' };

function errText(res: any): string {
  if (!res) return 'no answer';
  if (res.error) return `code ${res.error.code ?? '?'}: ${res.error.message ?? 'no message'}`;
  if (res.success && res.result === false) return 'it answered false';
  return JSON.stringify(res).slice(0, 120);
}

/**
 * Run Insert. Returns null when done or cancelled, or why it didn't work. settingsOpen: whether the
 * Settings screen was open (if not, the plugin's screen the chooser brings up is closed afterwards).
 */
/** Adds a page after the given one (same background) and turns to it; null when done, or why not. */
export type AddPage = (cur: { path: string; page: number }) => Promise<string | null>;

export async function runInsert(screen: { width: number; height: number }, settingsOpen = false, addPage?: AddPage): Promise<string | null> {
  let files: string[] | null | undefined;
  let how = 'file chooser';
  try {
    files = await RattaFileSelector.selectFile({ selectType: 1, suffixList: SUFFIXES, maxNum: 1, title: 'Insert' });
  } catch (e) {
    // Fall back to Supernote's picture chooser (pictures only).
    how = `picture chooser (the file chooser failed: ${String(e)})`;
    try {
      const one = await RattaFileSelector.selectImage();
      files = one ? [String(one)] : null;
    } catch (e2) {
      insertDiag.last = `both choosers failed (${String(e)}; ${String(e2)})`;
      if (!settingsOpen) void PluginManager.closePluginView();
      return `the file chooser didn't open (${String(e)})`;
    }
  }
  // The chooser brings up the plugin's own screen behind it: back to the note.
  if (!settingsOpen) {
    try {
      await PluginManager.closePluginView();
    } catch {
      // not open
    }
  }
  const path = files?.[0];
  if (!path) {
    insertDiag.last = `cancelled (${how})`;
    return null;
  }
  const ext = (path.match(/\.[^./]+$/)?.[0] ?? '').toLowerCase();
  const w = Math.max(1, screen.width), h = Math.max(1, screen.height);
  let why: string | null;
  if (IMAGES.includes(ext)) why = await insertImageFile(path, w, h);
  else if (ext === '.pdf') why = await insertFromPages(path, 'pdf', w, h);
  else if (ext === '.note') why = await insertFromPages(path, 'note', w, h);
  else if (ext === '.txt') why = await insertTextFile(path, w, h, addPage);
  else why = `${ext || 'this kind of'} files can't be inserted`;
  insertDiag.last = `${path.split('/').pop()}: ${why ?? 'inserted'}${!why && insertDiag.pages ? ` over ${insertDiag.pages} pages` : ''}${insertDiag.copied ? ` (${insertDiag.copied})` : ''}`;
  insertDiag.pages = undefined;
  insertDiag.copied = undefined;
  return why;
}

/** Shrink a picture file to fit the page (90%) and insert it, trying each folder NOTE may accept. */
async function insertImageFile(src: string, w: number, h: number): Promise<string | null> {
  let last = 'no folder';
  for (const dir of await pictureFolders()) {
    const dst = await Toolbar.picturePath(dir, 'insert-picture.png');
    if (!dst) continue;
    const made = await Toolbar.prepareImage(src, dst, Math.round(w * 0.9), Math.round(h * 0.9));
    if (made.startsWith('error')) return made.replace(/^error: /, '');
    const res: any = await PluginNoteAPI.insertImage(made);
    if (res?.success && res.result !== false) return null;
    last = errText(res);
    if (res?.error?.code !== 1204) break; // not a folder problem
  }
  return `NOTE refused the picture (${last})`;
}

// ------------------------------------------------------------------ PDF and note pages

let pickerWaiter: ((page: number, ink: boolean) => void) | null = null;
let pickerSource: { path: string; kind: 'pdf' | 'note'; w: number; h: number } | null = null;

onPickerEvent(e => {
  if (e.kind === 'page') void showPickerPage(e.page);
  else if (e.kind === 'pick' || e.kind === 'pickInk' || e.kind === 'cancel') {
    const done = pickerWaiter;
    pickerWaiter = null;
    done?.(e.kind === 'cancel' ? -1 : e.page, e.kind === 'pickInk');
  }
});

/** A picture of one page of the chosen file, at most maxW x maxH. Its path, or '' on failure. */
async function pageImage(page: number, name: string, maxW: number, maxH: number): Promise<string> {
  const src = pickerSource;
  if (!src) return '';
  if (src.kind === 'pdf') {
    for (const dir of await pictureFolders()) {
      const dst = await Toolbar.picturePath(dir, name);
      if (!dst) continue;
      const made = await Toolbar.renderPdfPage(src.path, page, dst, maxW, maxH);
      return made.startsWith('error') ? '' : made;
    }
    return '';
  }
  const res = await pagePicture(src.path, page, name);
  return res.path ?? '';
}

async function showPickerPage(page: number) {
  if (!pickerSource) return;
  const path = await pageImage(page, 'insert-preview.png', pickerSource.w, pickerSource.h);
  Toolbar.pickerSetPicture(page, path);
}

async function insertFromPages(path: string, kind: 'pdf' | 'note', w: number, h: number): Promise<string | null> {
  let count = 0;
  if (kind === 'pdf') count = await Toolbar.pdfPageCount(path);
  else {
    const res: any = await PluginFileAPI.getNoteTotalPageNum(path);
    count = res?.success && typeof res.result === 'number' ? res.result : 0;
  }
  if (count < 1) return kind === 'pdf' ? "the PDF couldn't be opened" : "the note couldn't be read";
  pickerSource = { path, kind, w, h };
  let ink = false;
  const picked = await new Promise<number>(resolve => {
    pickerWaiter = (p, asInk) => {
      ink = asInk;
      resolve(p);
    };
    Toolbar.pickerOpen(path.split('/').pop() ?? 'Insert', count, 0, kind === 'note');
  });
  Toolbar.pickerClose();
  if (picked < 0) {
    pickerSource = null;
    return null; // cancelled
  }
  if (ink && kind === 'note') {
    pickerSource = null;
    return copyNotePage(path, picked);
  }
  // The page at full size, then shrunk to fit the page like any picture.
  const full = await pageImage(picked, 'insert-page.png', w, h);
  pickerSource = null;
  if (!full) return "that page couldn't be made into a picture";
  return insertImageFile(full, w, h);
}

/**
 * Insert as handwriting: the chosen note page's items (strokes, shapes, text boxes, pictures) copied
 * onto the open page's main layer, still editable. Links are left out (they point elsewhere). Both
 * pages must be the same size. NOTE's undo can't remove the copy.
 */
async function copyNotePage(srcPath: string, srcPage: number): Promise<string | null> {
  const [pathRes, pageRes]: any[] = await Promise.all([PluginCommAPI.getCurrentFilePath(), PluginCommAPI.getCurrentPageNum()]);
  if (!pathRes?.success || typeof pageRes?.result !== 'number') return "couldn't tell which page is open";
  const cur = { path: String(pathRes.result), page: pageRes.result as number };
  const [a, b]: any[] = await Promise.all([PluginFileAPI.getPageSize(srcPath, srcPage), PluginFileAPI.getPageSize(cur.path, cur.page)]);
  const sa = a?.result, sb = b?.result;
  if (sa?.width > 0 && sb?.width > 0 && (sa.width !== sb.width || sa.height !== sb.height)) {
    return `the pages are different sizes (${sa.width}×${sa.height} and ${sb.width}×${sb.height}); insert it as a picture instead`;
  }
  const res: any = await PluginFileAPI.getElements(srcPage, srcPath);
  if (!res?.success || !Array.isArray(res.result)) return `that page couldn't be read (${errText(res)})`;
  const items = (res.result as any[]).filter(e => e && e.type !== 600 && e.type !== 501 && e.type !== 502);
  if (items.length === 0) return 'that page has nothing on it to copy';
  for (const e of items) {
    e.pageNum = cur.page;
    e.layerNum = 0;
  }
  await PluginNoteAPI.saveCurrentNote();
  let put = 0, failed = 0, last = '';
  const all: any = await PluginCommAPI.insertPageElements(items, cur.page, 0);
  if (all?.success && all.result !== false) put = items.length;
  else {
    last = errText(all);
    for (const e of items) {
      const one: any = await PluginCommAPI.insertPageElements([e], cur.page, 0);
      if (one?.success && one.result !== false) put++;
      else {
        failed++;
        last = errText(one);
      }
    }
  }
  try {
    await PluginCommAPI.reloadFile();
  } catch {
    // shown at the next redraw
  }
  insertDiag.copied = `copied ${put} of ${items.length} items${failed ? ` (${failed} refused: ${last})` : ''}`;
  if (put === 0) return `NOTE refused the copy (${last})`;
  return failed ? `copied ${put} items; ${failed} couldn't be (${last})` : null;
}

// ------------------------------------------------------------------ text files

const TEXT_FONT = '/system/fonts/DroidSansFallbackFull.ttf';
const TEXT_SIZE = 32;
const MAX_TEXT_PAGES = 30;

async function insertTextFile(path: string, w: number, h: number, addPage?: AddPage): Promise<string | null> {
  let text = '';
  try {
    text = await Toolbar.readTextFile(path);
  } catch (e) {
    return `the file couldn't be read (${String(e)})`;
  }
  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text) return 'the file is empty';
  // The page's real size, if NOTE tells it (else the screen's).
  let pw = w, ph = h;
  const [pathRes, pageRes]: any[] = await Promise.all([PluginCommAPI.getCurrentFilePath(), PluginCommAPI.getCurrentPageNum()]);
  const cur = pathRes?.success && typeof pageRes?.result === 'number' ? { path: String(pathRes.result), page: pageRes.result as number } : null;
  if (cur) {
    const size: any = await PluginFileAPI.getPageSize(cur.path, cur.page);
    if (size?.success && size.result?.width > 0) {
      pw = size.result.width;
      ph = size.result.height;
    }
  }
  // From the top margin to the bottom margin, most of the page wide.
  const left = Math.round(pw * 0.06), right = Math.round(pw * 0.94);
  const top = Math.round(ph * 0.05), bottom = Math.round(ph * 0.95);
  // Measured a little narrower and shorter than the box, so NOTE's own layout never runs longer.
  const parts = await Toolbar.splitText(text, TEXT_FONT, TEXT_SIZE, (right - left) - 40, (bottom - top) * 0.92, MAX_TEXT_PAGES);
  if (!parts.length) return 'the file is empty';
  if (parts.length > 1 && (!cur || !addPage)) return "the text needs more than one page, and new pages can't be added here";
  let place = cur;
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      await PluginNoteAPI.saveCurrentNote();
      const why = await addPage!(place!);
      if (why) return `page ${i} was filled, but the next page couldn't be added (${why})`;
      place = { path: place!.path, page: place!.page + 1 };
    }
    const res: any = await PluginNoteAPI.insertText({
      fontSize: TEXT_SIZE,
      fontPath: TEXT_FONT,
      textContentFull: parts[i],
      textRect: { left, top, right, bottom },
      textAlign: 0,
      textBold: 0,
      textItalics: 0,
      textFrameWidthType: 0,
      textFrameStyle: 0,
      textEditable: 0,
    });
    if (!res?.success || res.result === false) return `NOTE refused the text box${i ? ` on page ${i + 1} of the text` : ''} (${errText(res)})`;
    try {
      await PluginCommAPI.reloadFile();
    } catch {
      // shown at the next redraw
    }
  }
  if (parts.length > 1) insertDiag.pages = parts.length;
  return null;
}
