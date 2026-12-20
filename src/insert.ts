/**
 * Insert (a custom button action): pick a file with Supernote's file chooser and put it on the
 * page.
 * - Pictures (PNG, JPG, WEBP, BMP, GIF's first frame, HEIC): shrunk to fit the page, as a picture.
 * - PDF and note pages: a page chooser with a preview, then that page as a picture.
 * - Text files (.txt): a text box near the middle of the page.
 * NOTE only reads pictures from some folders, so they're written to the first folder that works.
 */
import { PluginCommAPI, PluginFileAPI, PluginNoteAPI, RattaFileSelector } from 'sn-plugin-lib';
import { onPickerEvent, Toolbar } from './native';
import { pagePicture, pictureFolders } from './pictures';

const IMAGES = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.heic', '.heif'];
const ALL = [...IMAGES, '.pdf', '.note', '.txt'];

/** Last result, for Diagnostics. */
export const insertDiag = { last: 'not used yet' };

function errText(res: any): string {
  if (!res) return 'no answer';
  if (res.error) return `code ${res.error.code ?? '?'}: ${res.error.message ?? 'no message'}`;
  if (res.success && res.result === false) return 'it answered false';
  return JSON.stringify(res).slice(0, 120);
}

/** Run Insert. Returns null when done or cancelled, or why it didn't work. */
export async function runInsert(screen: { width: number; height: number }): Promise<string | null> {
  let files: string[] | null | undefined;
  try {
    files = await RattaFileSelector.selectFile({ selectType: 1, suffixList: ALL, maxNum: 1, title: 'Insert' });
  } catch (e) {
    insertDiag.last = `file chooser failed (${String(e)})`;
    return `the file chooser didn't open (${String(e)})`;
  }
  const path = files?.[0];
  if (!path) {
    insertDiag.last = 'cancelled';
    return null;
  }
  const ext = (path.match(/\.[^./]+$/)?.[0] ?? '').toLowerCase();
  const w = Math.max(1, screen.width), h = Math.max(1, screen.height);
  let why: string | null;
  if (IMAGES.includes(ext)) why = await insertImageFile(path, w, h);
  else if (ext === '.pdf') why = await insertFromPages(path, 'pdf', w, h);
  else if (ext === '.note') why = await insertFromPages(path, 'note', w, h);
  else if (ext === '.txt') why = await insertTextFile(path, w, h);
  else why = `${ext || 'this kind of'} files can't be inserted`;
  insertDiag.last = `${path.split('/').pop()}: ${why ?? 'inserted'}`;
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

let pickerWaiter: ((page: number) => void) | null = null;
let pickerSource: { path: string; kind: 'pdf' | 'note'; w: number; h: number } | null = null;

onPickerEvent(e => {
  if (e.kind === 'page') void showPickerPage(e.page);
  else if (e.kind === 'pick' || e.kind === 'cancel') {
    const done = pickerWaiter;
    pickerWaiter = null;
    done?.(e.kind === 'pick' ? e.page : -1);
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
  const picked = await new Promise<number>(resolve => {
    pickerWaiter = resolve;
    Toolbar.pickerOpen(path.split('/').pop() ?? 'Insert', count, 0);
  });
  Toolbar.pickerClose();
  if (picked < 0) {
    pickerSource = null;
    return null; // cancelled
  }
  // The page at full size, then shrunk to fit the page like any picture.
  const full = await pageImage(picked, 'insert-page.png', w, h);
  pickerSource = null;
  if (!full) return "that page couldn't be made into a picture";
  return insertImageFile(full, w, h);
}

// ------------------------------------------------------------------ text files

async function insertTextFile(path: string, w: number, h: number): Promise<string | null> {
  let text = '';
  try {
    text = await Toolbar.readTextFile(path);
  } catch (e) {
    return `the file couldn't be read (${String(e)})`;
  }
  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text) return 'the file is empty';
  // About two thirds of the page wide, near the middle.
  const left = Math.round(w / 6), right = Math.round((w * 5) / 6);
  const top = Math.round(h / 3), bottom = Math.round(h * 0.75);
  const res: any = await PluginNoteAPI.insertText({
    fontSize: 32,
    textContentFull: text,
    textRect: { left, top, right, bottom },
    textAlign: 0,
    textBold: 0,
    textItalics: 0,
    textFrameWidthType: 0,
    textFrameStyle: 0,
    textEditable: 0,
  });
  if (!res?.success || res.result === false) return `NOTE refused the text box (${errText(res)})`;
  try {
    await PluginCommAPI.reloadFile();
  } catch {
    // shown at the next redraw
  }
  return null;
}
