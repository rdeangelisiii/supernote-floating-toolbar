// What the toolbar buttons do. Runs in the plugin's background JS runtime.
import { magToolChanged, toggleMagWrite } from './magwrite';
import { pagePicture, pluginFolder, templatePicture } from './pictures';
import { insertDiag, runInsert } from './insert';
import { PluginCommAPI, PluginFileAPI, PluginManager, PluginNoteAPI } from 'sn-plugin-lib';
import {
  Toolbar,
  onHostTool,
  onMenuClosed,
  onMoved,
  onOption,
  onTap,
  onVisible,
  showMenu,
  type ButtonId,
  type MenuEntry,
} from './native';
import {
  COLORS,
  ERASER,
  LASSO,
  REGION_ERASER,
  STROKE_ERASER,
  PEN_TYPES,
  defaultPen,
  setDevice,
  sizeLabel,
  sizesFor,
  snapWidth,
  toolOf,
  widthFromLog,
  argbOf,
  PEN_MARKER,
  PEN_NEEDLE,
  PEN_CALLIGRAPHY,
  isKnownPen,
  type Tool,
} from './pens';
import {
  getSettings,
  loadSettings,
  MAX_FAVORITES,
  shapeNumber,
  subscribeSettings,
  updateSettings,
  type CustomButton,
  type PenState,
  type Settings,
} from './settings';

const FILE_READ = 'plugin.permission.FILE:READ';
const FILE_WRITE = 'plugin.permission.FILE:WRITE';

/** A tool button: Pen, Lasso, Eraser, or a custom button set to a pen, eraser or favorite. */
type ToolId = Tool | CustomId;
type CustomId = 'custom1' | 'custom2' | 'custom3';
let activeTool: ToolId | null = null;

/** Remember the tool in use and ring its button. */
function setActive(tool: ToolId | null) {
  if (tool === activeTool) return;
  activeTool = tool;
  Toolbar.setActiveTool(tool ?? '');
  magToolChanged(tool);
}
let openMenu: 'pen' | 'lasso' | 'eraser' | 'eraseConfirm' | 'note' | null = null;
let shown = false; // what the user asked for: toolbar on or off
/** Whether the Settings screen is open (App.tsx reports it when it opens and closes). */
let settingsOpen = false;
export function setSettingsOpen(open: boolean) {
  // Closing Settings brings NOTE back, and NOTE then re-sends its own tool: don't follow that.
  if (settingsOpen && !open) refreshUntil = Date.now() + REFRESH_WINDOW_MS;
  settingsOpen = open;
  Toolbar.setSettingsInkBlock(open);
  applyVisibility();
}

/** Show the toolbar if the user turned it on, unless Settings is open and set to hide it. */
let appliedVisible: boolean | null = null;
function applyVisibility() {
  const want = shown && !(settingsOpen && getSettings().hideDuringSettings);
  if (want === appliedVisible) return; // settings change often (pen tracking, position)
  appliedVisible = want;
  Toolbar.setEnabled(want);
}
/** Screen size in pixels, used as the page size when the page can't be read. */
const screen = { width: 0, height: 0 };

function log(...args: unknown[]) {
  console.log('[toolbar]', ...args);
}

function pen(): PenState {
  return getSettings().lastPen ?? defaultPen();
}

function pushConfig(s: Settings = getSettings()) {
  const p = pen();
  Toolbar.configure({
    size: s.size,
    showSettings: s.showSettingsButton,
    moveMode: s.moveMode === 'longPress' ? 1 : s.moveMode === 'locked' ? 2 : 0,
    holdSettings: s.holdForSettings,
    shapeMode: s.shapeMode === 'live' ? 2 : 1,
    fixedShape: s.shapeChoice === 'auto' ? -1 : shapeNumber(s.shapeChoice, s.shapeTurn),
    autoAlt: s.autoAlt,
    autoTurn: s.autoTurn ?? 0,
    magnet: s.magnet,
    topGap: s.topGap,
    dragTab: s.dragTab,
    pullTab: !!s.pullTab,
    shape: s.shape,
    customs: customsForToolbar(s),
    userDesign: JSON.stringify(s.userDesign ?? {}),
    penLabel: sizeLabel(p.type, p.width),
    penType: p.type,
    penColor: p.color,
    x: s.x,
    y: s.y,
  });
}

// What the plugin last learned about NOTE's tools, shown in Settings > Diagnostics.
const diag = { log: 'no tool line seen yet', sdk: 'not read yet' };
export function getDiagnostics() {
  return { ...diag };
}

/** True once NOTE's tool changes have been seen in the system log (the reliable source). */
let logWorks = false;

function rememberPen(p: PenState) {
  const last = getSettings().lastPen;
  if (!last || last.type !== p.type || last.width !== p.width || last.color !== p.color) {
    // A pen chosen in NOTE: stop editing the selected favorite, so NOTE never changes it.
    updateSettings({ lastPen: p });
  }
  Toolbar.setPenDisplay(sizeLabel(p.type, p.width), p.type, p.color);
}

/*
 * NOTE re-sends its own tool whenever it refreshes (after Settings closes, for example). That must
 * not undo a tool chosen on this toolbar. A NOTE line counts as such a refresh, and the toolbar's
 * own tool is put back, when the toolbar's tool is in use and NOTE repeats the tool it last sent
 * without a touch just before it (so it isn't the user tapping NOTE's toolbar), or when it comes
 * right after Settings closes.
 */
const REFRESH_WINDOW_MS = 3000;
const TOUCH_WINDOW_MS = 1500;
let refreshUntil = 0; // until then, NOTE lines are taken as a refresh
let lastTouchAt = 0; // last finger or pen down anywhere
let noteSig: string | null = null; // the tool NOTE last sent
let toolbarToolInUse = false; // the pen does what this toolbar chose, not what NOTE shows
let restoring = false;
let refreshesUndone = 0;

function isNoteRefresh(sig: string): boolean {
  const prev = noteSig;
  noteSig = sig;
  if (!toolbarToolInUse || !activeTool) return false;
  const now = Date.now();
  if (now < refreshUntil) return true;
  return sig === prev && now - lastTouchAt > TOUCH_WINDOW_MS;
}

/** Put the toolbar's tool back after NOTE refreshed over it. */
async function restoreToolbarTool(): Promise<void> {
  if (restoring || !activeTool) return;
  restoring = true;
  try {
    refreshesUndone++;
    await selectTool(activeTool);
  } finally {
    restoring = false;
  }
}

export function getRefreshDiagnostics() {
  return { undone: refreshesUndone, toolbarToolInUse };
}

/** NOTE sent a tool (from the system log): follow it, unless it is only NOTE refreshing. */
function onNoteTool(e: { kind: Tool; type?: number; size?: number; color?: number; line: string }) {
  logWorks = true;
  diag.log = e.line.replace(/^.*HandWriteClient[^:]*:\s*/, '');
  const sig = `${e.kind}|${e.type}|${e.size}|${e.color}`;
  if (e.kind === 'lasso' && Date.now() < ownLassoUntil) {
    // Erase All's own lasso work, not the user picking the lasso.
    noteSig = sig;
    return;
  }
  if (isNoteRefresh(sig)) {
    restoreToolbarTool().catch(err => log('restore tool failed', err));
    return;
  }
  toolbarToolInUse = false; // the user picked a tool in NOTE: NOTE's tool is the one in use now
  if (e.kind === 'pen') {
    if (typeof e.type === 'number' && isKnownPen(e.type)) {
      const width = typeof e.size === 'number' ? widthFromLog(e.type, e.size) : pen().width;
      rememberPen({ type: e.type, width, color: typeof e.color === 'number' ? e.color : pen().color });
    }
    setActive('pen');
  } else {
    setActive(e.kind);
  }
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/**
 * Fallback when the system log can't be read: NOTE's pen settings through the SDK. This does NOT
 * tell which tool is in use (it reports the pen even while the lasso or eraser is active).
 */
async function readHostPen(): Promise<void> {
  if (logWorks) return;
  try {
    const res: any = await PluginCommAPI.getPenInfo();
    diag.sdk = JSON.stringify(res);
    const info = res && typeof res === 'object' && 'result' in res ? res.result : res;
    const type = num(info?.type), width = num(info?.width), color = num(info?.color);
    if (type === undefined || width === undefined || !isKnownPen(type) || color === 255) return;
    rememberPen({ type, width: snapWidth(type, width), color: color ?? 0 });
  } catch (e) {
    diag.sdk = `failed: ${String(e)}`;
    log('getPenInfo failed', e);
  }
}

async function selectTool(tool: ToolId): Promise<void> {
  const t = tool === 'pen' ? pen() : tool === 'lasso' ? LASSO : tool === 'eraser' ? eraserPen() : customTool(tool);
  if (!t) return;
  const ok = await Toolbar.setPen(t.type, t.width, t.color);
  log('select', tool, ok);
  if (ok) {
    setActive(tool);
    toolbarToolInUse = true;
  }
}

/** The pen-service values of the eraser chosen in the eraser panel. */
function eraserPen() {
  return eraserFor(getSettings().eraserMode);
}

function eraserFor(mode: 'spot' | 'stroke' | 'region') {
  return mode === 'region' ? REGION_ERASER : mode === 'stroke' ? STROKE_ERASER : ERASER;
}

// ------------------------------------------------------------------ custom buttons
// Three buttons the user sets up in Settings. A pen, eraser or favorite button selects that tool
// (and gets the ring, like Pen/Lasso/Eraser); the others run an action at once. They have no
// options panel.

function customOf(id: CustomId): CustomButton | undefined {
  return getSettings().customButtons?.[Number(id.slice(6)) - 1];
}

/** Pen-service values for a custom button that selects a tool, or null (not a tool, or empty). */
function customTool(id: CustomId) {
  const c = customOf(id);
  if (!c) return null;
  if (c.action === 'eraser') return eraserFor(c.eraser);
  if (c.action === 'favorite') {
    const f = (getSettings().favorites ?? [])[c.slot];
    return f ? { ...f, width: snapWidth(f.type, f.width) } : null;
  }
  return null;
}

/** What the toolbar shows on the custom buttons that are turned on (sent to ToolbarView). */
function customsForToolbar(s: Settings): string {
  const symbols: Record<string, string> = {
    prevPage: '\u25C0', nextPage: '\u25B6', firstPage: '|\u25C0', lastPage: '\u25B6|',
    backPage: '\u21B6', insertPage: '+\u25A1',
  };
  const list = (s.customButtons ?? []).flatMap<Record<string, unknown>>((c, i) => {
    if (!c.enabled) return [];
    const base = { id: `custom${i + 1}` };
    if (c.action === 'favorite') {
      const p = (s.favorites ?? [])[c.slot];
      if (!p) return [{ ...base, icon: 'text', text: `\u2606${c.slot + 1}` }]; // empty favorite slot
      return [{ ...base, icon: 'pen', penType: p.type, penColor: p.color, label: sizeLabel(p.type, p.width) }];
    }
    if (c.action === 'eraser') return [{ ...base, icon: 'eraser', eraser: c.eraser }];
    if (c.action === 'rotate') return [{ ...base, icon: 'rotate' }];
    if (c.action === 'backPage') return [{ ...base, icon: 'back' }];
    if (c.action === 'insertPage') return [{ ...base, icon: 'insert' }];
    if (c.action === 'insert') return [{ ...base, icon: 'tray' }];
    if (c.action === 'magwrite') return [{ ...base, icon: 'magnify' }];
    return [{ ...base, icon: 'text', text: symbols[c.action] ?? '?' }];
  });
  return JSON.stringify(list);
}

/** A short message in a panel beside the toolbar (a custom action that didn't work). */
function showNote(text: string) {
  showMenu([{ type: 'note', label: text }]);
  openMenu = 'note';
}

async function onCustom(id: CustomId): Promise<void> {
  const c = customOf(id);
  if (!c?.enabled) return;
  if (c.action === 'eraser' || c.action === 'favorite') {
    if (activeTool === id) return; // a second tap does nothing
    if (!customTool(id)) {
      showNote(`Favorite slot ${c.slot + 1} is empty. Save a pen there in the pen panel first.`);
      return;
    }
    await selectTool(id);
    return;
  }
  if (c.action === 'magwrite') {
    if (!getSettings().magOn) {
      showNote('MagWrite is off. Turn it on in Settings > MagWrite.');
      return;
    }
    const why = await toggleMagWrite();
    if (why) showNote(why);
    return;
  }
  if (c.action === 'insert') {
    closeMenu();
    let why: string | null;
    try {
      why = await runInsert(screen);
    } catch (e) {
      why = String(e instanceof Error ? e.message : e);
    }
    actionDiag.custom = `insert: ${insertDiag.last}`;
    if (why) showNote(`Insert didn't work: ${why}`);
    return;
  }
  if (c.action === 'rotate') {
    // Fixed shape: a quarter turn clockwise. Automatic: in the middle a quarter turn; along an edge
    // it jumps to the opposite edge, in a corner to the other corner on the same edge (native).
    const s = getSettings();
    if (s.shapeChoice === 'auto') {
      const r = await Toolbar.autoRotate();
      if (r === 'middle') updateSettings({ autoTurn: ((s.autoTurn ?? 0) + 1) % 4 });
    } else updateSettings({ shapeTurn: (s.shapeTurn + 1) % 4 });
    return;
  }
  let why: string | null;
  try {
    why = await runPageAction(c.action);
  } catch (e) {
    why = String(e instanceof Error ? e.message : e);
  }
  actionDiag.custom = `${c.action}: ${why ?? 'done'}`;
  if (why) showNote(`${ACTION_NAMES[c.action] ?? c.action} didn't work: ${why}`);
}

const ACTION_NAMES: Record<string, string> = {
  prevPage: 'Previous page', nextPage: 'Next page', firstPage: 'First page', lastPage: 'Last page',
  backPage: 'Back', insertPage: 'Insert page', insert: 'Insert', magwrite: 'MagWrite', rotate: 'Rotate',
};

/** Page actions through the plugin SDK. Returns null when done, or why it didn't work. */
async function runPageAction(action: CustomButton['action']): Promise<string | null> {
  const cur = await currentPage();
  if (!cur) return pageError;
  notePage(cur.path, cur.page, true);
  if (action === 'backPage') return goBack(cur);
  if (action === 'insertPage') return insertPageAfter(cur);
  const totalRes: any = await PluginFileAPI.getNoteTotalPageNum(cur.path);
  const total = totalRes?.success && typeof totalRes.result === 'number' ? totalRes.result : -1;
  let to = cur.page;
  if (action === 'prevPage') to = cur.page - 1;
  else if (action === 'nextPage') to = cur.page + 1;
  else if (action === 'firstPage') to = 0;
  else if (action === 'lastPage') {
    if (total < 1) return `couldn't tell how many pages there are (${sdkError(totalRes)})`;
    to = total - 1;
  }
  if (to < 0) return 'This is the first page.';
  if (total > 0 && to >= total) return 'This is the last page.';
  if (to === cur.page) return null;
  const res: any = await PluginCommAPI.jumpToPage(to);
  if (!res?.success || res.result === false) return sdkError(res);
  notePage(cur.path, to, true);
  return null;
}

/**
 * Insert page: save the note, add a page after this one with the same background, reload the
 * note so NOTE shows it, and turn to it. NOTE wants the background as a file, so these are tried
 * in turn until one is accepted: a picture of this page's background, the page's template name,
 * then the matching built-in template (its name, then its picture).
 */
async function insertPageAfter(cur: { path: string; page: number }): Promise<string | null> {
  if (!(await ensureWrite())) return NO_PERMISSION;
  await PluginNoteAPI.saveCurrentNote();
  const tries: string[] = [];
  const bg = await templatePicture(cur.path, cur.page, 'insert-template.png');
  if (bg.path) tries.push(bg.path);
  let name = '';
  try {
    const t: any = await PluginFileAPI.getNotePageTemplate(cur.path, cur.page);
    if (t?.success && t.result?.name) name = String(t.result.name);
  } catch {
    // no template name
  }
  if (name) tries.push(name);
  try {
    const sys: any = await PluginCommAPI.getNoteSystemTemplates();
    const list: any[] = Array.isArray(sys) ? sys : Array.isArray(sys?.result) ? sys.result : [];
    const base = name.replace(/\.[a-z]+$/i, '').toLowerCase();
    const match = list.find(x => String(x?.name ?? '').replace(/\.[a-z]+$/i, '').toLowerCase() === base) ?? list[0];
    if (match) for (const v of [match.name, match.vUri]) if (v && !tries.includes(String(v))) tries.push(String(v));
  } catch {
    // no built-in list
  }
  let res: any = null;
  const failed: string[] = [];
  for (const template of tries) {
    res = await PluginFileAPI.insertNotePage({ notePath: cur.path, page: cur.page + 1, template });
    if (res?.success && res.result !== false) break;
    failed.push(`${template.split('/').pop()}: ${sdkError(res)}`);
    res = null;
  }
  if (!res) return tries.length ? `couldn't add the page (${failed.join('; ')})` : `couldn't read the page's background (${bg.error})`;
  await PluginCommAPI.reloadFile();
  const j: any = await PluginCommAPI.jumpToPage(cur.page + 1);
  if (!j?.success || j.result === false) return `the page was added, but turning to it failed (${sdkError(j)})`;
  notePage(cur.path, cur.page + 1, true);
  return null;
}

// ------------------------------------------------------------------ page history (Back)
// NOTE doesn't tell plugins when the page turns, so while the toolbar shows and a custom button
// is set to Back, the page is checked every second. A place (note and page) counts as "where you
// came from" once you've stayed on it for a check (about a second); the toolbar's own page actions
// count at once. One history for all notes: Back can switch notes too.

type Place = { path: string; page: number };
let here: Place | null = null;
let prevPlace: Place | null = null;
let pendingPlace: Place | null = null;
const samePlace = (a: Place | null, b: Place | null) => !!a && !!b && a.path === b.path && a.page === b.page;

/** Record that `page` of `path` is showing. now: count it at once (the toolbar went there). */
function notePage(path: string, page: number, now: boolean) {
  const p = { path, page };
  if (!here) {
    here = p;
    return;
  }
  if (samePlace(here, p)) {
    pendingPlace = null;
    return;
  }
  if (!now && !samePlace(pendingPlace, p)) {
    pendingPlace = p; // seen once: count it if it's still showing at the next check
    return;
  }
  const left = here;
  prevPlace = left;
  here = p;
  pendingPlace = null;
  if (left.path !== p.path) preparePreview(left);
}

// Instant preview: a picture of the other note's page, made soon after you leave it, shown while
// NOTE opens that note again.
let previewFor: Place | null = null;
let previewPath = '';
let previewTimer: ReturnType<typeof setTimeout> | null = null;

function preparePreview(place: Place) {
  previewFor = null;
  if (previewTimer) clearTimeout(previewTimer);
  // Wait a moment: NOTE saves the note it closed.
  previewTimer = setTimeout(async () => {
    previewTimer = null;
    try {
      const res = await pagePicture(place.path, place.page, 'back-preview.png');
      if (res.path) previewPath = res.path;
      if (res.path && samePlace(prevPlace, place)) previewFor = place;
      else log('back preview failed', res);
    } catch (e) {
      log('back preview failed', e);
    }
  }, 1500);
}

async function goBack(cur: Place): Promise<string | null> {
  const target = prevPlace;
  if (!target) return 'No previous page yet.';
  if (target.path === cur.path) {
    const res: any = await PluginCommAPI.jumpToPage(target.page);
    if (!res?.success || res.result === false) return sdkError(res);
    notePage(cur.path, target.page, true);
    return null;
  }
  // Another note: save this one, show the preview, and open the other at its page.
  try {
    await PluginNoteAPI.saveCurrentNote();
  } catch (e) {
    log('save before Back failed', e);
  }
  const preview = samePlace(previewFor, target) ? await Toolbar.previewShow(previewPath) : false;
  const res: any = await PluginFileAPI.openFile(target.path, target.page);
  if (!res?.success || res.result === false) {
    Toolbar.previewHide();
    const why = sdkError(res);
    return /not.?(found|exist)/i.test(why) ? "That note can't be found." : `couldn't open that note (${why})`;
  }
  notePage(target.path, target.page, true);
  if (preview === true) void hidePreviewWhenShown(target);
  return null;
}

/** Take the preview away once NOTE shows the page (checked often), or after 5 s at most. */
async function hidePreviewWhenShown(target: Place) {
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    await Toolbar.delay(150);
    try {
      const [pathRes, pageRes]: any[] = await Promise.all([
        PluginCommAPI.getCurrentFilePath(),
        PluginCommAPI.getCurrentPageNum(),
      ]);
      if (pathRes?.result === target.path && pageRes?.result === target.page) {
        await Toolbar.delay(250); // let NOTE draw the page first
        break;
      }
    } catch {
      // still loading
    }
  }
  Toolbar.previewHide();
}

function backInUse(): boolean {
  return (getSettings().customButtons ?? []).some(c => c.enabled && c.action === 'backPage');
}

async function checkPage() {
  if (!backInUse()) return;
  try {
    const [pathRes, pageRes]: any[] = await Promise.all([
      PluginCommAPI.getCurrentFilePath(),
      PluginCommAPI.getCurrentPageNum(),
    ]);
    if (pathRes?.success && pathRes.result && pageRes?.success && typeof pageRes.result === 'number') {
      notePage(pathRes.result, pageRes.result, false);
    }
  } catch {
    // not in a note right now
  }
}

function closeMenu() {
  Toolbar.hideMenu();
  openMenu = null;
}

// ------------------------------------------------------------------ menus

function showPenMenu() {
  const p = pen();
  const favs = getSettings().favorites ?? [];
  // Favorites: MAX_FAVORITES fixed slots. A filled slot switches to its pen (it is never edited;
  // changes in this panel only change the pen in use) and has an x to empty it. An empty slot
  // shows a + and saves the pen in use there. The pen that matches the one in use is outlined.
  const same = (f: PenState) =>
    f.type === p.type && f.color === p.color && snapWidth(f.type, f.width) === snapWidth(p.type, p.width);
  const entries: MenuEntry[] = [
    { type: 'close', id: 'menuClose' }, // the pen panel stays open after a choice: a visible way to close it
    { type: 'header', label: 'Favorites', note: "(toolbar only, not NOTE's saved pens)" },
    {
      type: 'favs',
      options: Array.from({ length: MAX_FAVORITES }, (_, i) => {
        const f = favs[i];
        if (!f) return { id: `favAdd:${i}`, label: '', empty: true };
        return {
          id: `fav:${i}`,
          deleteId: `favDel:${i}`,
          label: sizeLabel(f.type, f.width),
          penType: f.type,
          penColor: f.color,
          mm: Number(sizeLabel(f.type, f.width)) || (f.type === PEN_MARKER ? 3.0 : 0.3),
          checked: same(f),
        };
      }),
    },
  ];
  entries.push(
    { type: 'header', label: 'Pen' },
    { type: 'row', options: PEN_TYPES.map(t => ({ id: `type:${t.type}`, label: t.label, checked: t.type === p.type })) },
  );
  const sizes = sizesFor(p.type);
  const current = snapWidth(p.type, p.width);
  if (p.type === PEN_MARKER) {
    // The marker has one size. Keep the size section, greyed out and laid out like the needle's
    // sizes, so the panel stays the same size and doesn't blink when switching to the marker.
    entries.push({ type: 'header', label: 'Size (Marker has one size)' });
    const grey = sizesFor(PEN_NEEDLE);
    for (let i = 0; i < grey.length; i += 6) {
      entries.push({
        type: 'row',
        options: grey.slice(i, i + 6).map(s => ({ id: '', label: s.label, enabled: false })),
      });
    }
  } else if (sizes.length > 1) {
    entries.push({ type: 'header', label: 'Size' });
    for (let i = 0; i < sizes.length; i += 6) {
      entries.push({
        type: 'row',
        options: sizes.slice(i, i + 6).map(s => ({ id: `size:${s.width}`, label: s.label, checked: s.width === current })),
      });
    }
  }
  // Wavy line at the pen's thickness and color, with - / + to step the size.
  const idx = Math.max(0, sizes.findIndex(z => z.width === current));
  entries.push({
    type: 'stroke',
    mm: Number(sizes[idx]?.label) || (p.type === PEN_MARKER ? 3.0 : 0.3),
    color: argbOf(p.color),
    minusId: idx > 0 ? `size:${sizes[idx - 1].width}` : '',
    plusId: idx < sizes.length - 1 ? `size:${sizes[idx + 1].width}` : '',
    taper: p.type === PEN_CALLIGRAPHY,
  });
  entries.push({ type: 'header', label: 'Color' });
  entries.push({ type: 'row', options: COLORS.map(c => ({ id: `color:${c.color}`, label: c.label, checked: c.color === p.color })) });
  // The pen panel keeps one size whatever is chosen in it (the native side never lets it shrink).
  entries.unshift({ type: 'fixed', key: 'pen' });
  showMenu(entries);
  openMenu = 'pen';
}

// A message for the next time a panel opens (an action that failed). Shown once.
let lassoNote = '';
let eraserNote = '';

function showLassoMenu() {
  showMenu([
    { type: 'item', id: 'selectAll', label: 'Select All' },
    ...(lassoNote ? [{ type: 'note' as const, label: lassoNote }] : []),
  ]);
  lassoNote = '';
  openMenu = 'lasso';
}

function showEraserMenu(restore = false) {
  const mode = getSettings().eraserMode;
  showMenu([
    { type: 'item', id: 'spot', label: 'Spot Eraser', checked: mode === 'spot' },
    { type: 'item', id: 'stroke', label: 'Stroke Eraser', checked: mode === 'stroke' },
    { type: 'item', id: 'region', label: 'Region Eraser', checked: mode === 'region' },
    { type: 'item', id: 'eraseAll', label: 'Erase All' },
    ...(restore ? [{ type: 'item' as const, id: 'restorePage', label: 'Restore page' }] : []),
    ...(eraserNote ? [{ type: 'note' as const, label: eraserNote }] : []),
  ]);
  eraserNote = '';
  openMenu = 'eraser';
  // Restore page shows once a backup of this page is found (checked after the panel opens).
  if (!restore) {
    void (async () => {
      const cur = await currentPage();
      if (cur && openMenu === 'eraser' && (await backupFor(cur))) showEraserMenu(true);
    })();
  }
}

// ------------------------------------------------------------------ Erase All backup (Restore page)
// Before Erase All, the page can be kept: in memory (the page's elements as read from the note)
// or as a hidden copy of the whole note file in the plugin's own folder. Restore page puts the
// kept elements back. One backup per page: the last Erase All of it.

const memoryBackups = new Map<string, any[]>();
const pageKey = (cur: { path: string; page: number }) => `${cur.path}#${cur.page}`;

/** Where the backup file of a page goes ('' if the plugin's folder is unknown). */
async function backupFile(cur: { path: string; page: number }): Promise<string> {
  const dir = await pluginFolder();
  if (!dir) return '';
  let h = 0;
  for (let i = 0; i < cur.path.length; i++) h = (h * 31 + cur.path.charCodeAt(i)) | 0;
  const name = cur.path.split('/').pop()!.replace(/\.note$/i, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
  return Toolbar.picturePath(`${dir}/backups`, `${name}-${(h >>> 0).toString(16)}-p${cur.page}.note`);
}

/** 'memory', 'file' or null: the backup that exists for this page. */
async function backupFor(cur: { path: string; page: number }): Promise<'memory' | 'file' | null> {
  if (memoryBackups.has(pageKey(cur))) return 'memory';
  const f = await backupFile(cur);
  return f && (await Toolbar.fileExists(f)) ? 'file' : null;
}

/** Keep the page before Erase All (as set in Settings). Returns why it couldn't, or null. */
async function backUpPage(cur: { path: string; page: number }): Promise<string | null> {
  const how = getSettings().eraseBackup ?? 'off';
  if (how === 'off') return null;
  await PluginNoteAPI.saveCurrentNote();
  if (how === 'memory') {
    if (!(await ensureRead())) return 'no permission to read the page';
    const res: any = await PluginFileAPI.getElements(cur.page, cur.path);
    if (!res?.success || !Array.isArray(res.result)) return `reading the page failed (${sdkError(res)})`;
    memoryBackups.set(pageKey(cur), res.result);
    return null;
  }
  const f = await backupFile(cur);
  if (!f) return "the plugin's folder isn't known";
  if (!(await Toolbar.copyFile(cur.path, f))) return "the note couldn't be copied";
  memoryBackups.delete(pageKey(cur)); // the file is the newer backup
  return null;
}

/** Restore page: put the kept elements back on the page. */
async function restorePage(): Promise<string | null> {
  const cur = await currentPage();
  if (!cur) return pageError;
  const which = await backupFor(cur);
  if (!which) return 'No backup of this page.';
  let elements: any[] = [];
  if (which === 'memory') {
    elements = memoryBackups.get(pageKey(cur)) ?? [];
  } else {
    const f = await backupFile(cur);
    const res: any = await PluginFileAPI.getElements(cur.page, f);
    if (!res?.success || !Array.isArray(res.result)) return `reading the backup failed (${sdkError(res)})`;
    elements = res.result;
  }
  if (elements.length === 0) return 'The backup of this page is empty.';
  if (!(await ensureWrite())) return NO_PERMISSION;
  // One insert per layer; if a layer's insert is refused, its elements go one at a time.
  const byLayer = new Map<number, any[]>();
  for (const e of elements) {
    const l = typeof e?.layerNum === 'number' ? e.layerNum : 0;
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l)!.push(e);
  }
  let put = 0, failed = 0, lastErr = '';
  for (const [layer, list] of byLayer) {
    const res: any = await PluginCommAPI.insertPageElements(list, cur.page, layer);
    if (res?.success && res.result !== false) {
      put += list.length;
      continue;
    }
    lastErr = sdkError(res);
    for (const e of list) {
      const one: any = await PluginCommAPI.insertPageElements([e], cur.page, layer);
      if (one?.success && one.result !== false) put++;
      else {
        failed++;
        lastErr = sdkError(one);
      }
    }
  }
  log('restore page', which, put, failed, lastErr);
  actionDiag.restore = `${which}: put back ${put}, failed ${failed}${failed ? ` (${lastErr})` : ''}`;
  if (put === 0) return `nothing could be put back (${lastErr})`;
  if (which === 'memory') memoryBackups.delete(pageKey(cur));
  try {
    await PluginCommAPI.reloadFile();
    await PluginCommAPI.jumpToPage(cur.page);
  } catch {
    // shown at the next redraw
  }
  return failed ? `Put back ${put}; ${failed} couldn't be (${lastErr}).` : null;
}

// ------------------------------------------------------------------ lasso helpers (Erase All, Select All)

/** NOTE's lasso log lines up to this time come from Erase All's own lasso work. */
let ownLassoUntil = 0;

/** After an erase, make sure the lasso box is gone (NOTE treats pen strokes in a box as moving it). */
async function clearLassoBox(): Promise<void> {
  try {
    await PluginCommAPI.setLassoBoxState(2);
  } catch (e) {
    log('clear lasso box failed', e);
  }
}

async function showEraseConfirm() {
  const direct = getSettings().eraseAllMode === 'direct';
  // Like NOTE's own erase page: everything goes (handwriting, text boxes, pictures, titles).
  const warning = direct ? "This can't be undone (Erase All is set to Direct in the toolbar's Settings)." : '';
  showMenu([
    { type: 'header', label: 'Erase everything on this page?' },
    ...(warning ? [{ type: 'note' as const, label: warning }] : []),
    { type: 'item', id: 'eraseAllYes', label: 'Erase page' },
    { type: 'item', id: 'eraseAllNo', label: 'Cancel' },
  ]);
  openMenu = 'eraseConfirm';
}

// ------------------------------------------------------------------ actions

/**
 * A file permission (declared in PluginConfig.json "uses-permissions"): checks it, and asks the
 * user once if it isn't granted yet.
 */
async function hasPerm(perm: string): Promise<boolean> {
  const has = await PluginManager.hasPermission(perm);
  return has === 1 || has === 2;
}

/*
 * NOTE shows the permission prompt only while the plugin has a screen of its own open. So when a
 * permission is missing and Settings is closed, the plugin opens its screen just to ask (App.tsx
 * sees the request, asks for both permissions, then closes itself again).
 */
const PERMS = [
  { perm: FILE_READ, why: 'The toolbar reads the open page for Select All and Erase All.', key: 'permission' as const },
  { perm: FILE_WRITE, why: 'The toolbar deletes handwriting for Erase All.', key: 'writePermission' as const },
];
let permissionAsk: { resolve: () => void } | null = null;
const permissionAskListeners = new Set<() => void>();
/** App.tsx listens, in case its screen was already mounted when the ask comes. */
export function onPermissionAsk(cb: () => void): () => void {
  permissionAskListeners.add(cb);
  return () => permissionAskListeners.delete(cb);
}
let permissionAskTaken = false;
let firstRunChecked = false;

/** App.tsx, when it opens: true if it was opened only to ask for permissions. */
export function takePermissionAsk(): boolean {
  if (!permissionAsk || permissionAskTaken) return false;
  permissionAskTaken = true;
  return true;
}

/** Ask for every permission that is missing (the plugin's screen must be open). */
export async function askMissingPermissions(): Promise<void> {
  for (const p of PERMS) {
    try {
      if (await hasPerm(p.perm)) {
        actionDiag[p.key] = 'granted';
        continue;
      }
      const got = await PluginManager.requestPermission(p.perm, p.why);
      actionDiag[p.key] = `asked, answer ${got}`;
    } catch (e) {
      actionDiag[p.key] = `check failed: ${String(e)}`;
    }
  }
}

/** App.tsx finished asking. */
export function permissionAskDone() {
  const ask = permissionAsk;
  permissionAsk = null;
  permissionAskTaken = false;
  ask?.resolve();
}

/** Open the plugin's screen to ask for the missing permissions; resolves once it is done. */
async function askThroughScreen(): Promise<void> {
  if (settingsOpen) {
    await askMissingPermissions();
    return;
  }
  if (permissionAsk) return; // already asking
  const done = new Promise<void>(resolve => {
    permissionAsk = { resolve };
  });
  closeMenu();
  permissionAskListeners.forEach(l => l());
  try {
    await PluginManager.showPluginView();
  } catch (e) {
    log('could not open the permission screen', e);
    permissionAskDone();
  }
  // Give up after a minute, so a feature never waits forever.
  await Promise.race([done, Toolbar.delay(60000)]);
}

/** First time the toolbar shows in a note: ask for any missing permission straight away. */
async function checkPermissionsOnce(): Promise<void> {
  if (firstRunChecked) return;
  firstRunChecked = true;
  try {
    const missing = !(await hasPerm(FILE_READ)) || !(await hasPerm(FILE_WRITE));
    if (missing) await askThroughScreen();
  } catch (e) {
    log('permission check failed', e);
  }
}

async function ensurePermission(perm: string, why: string, key: 'permission' | 'writePermission'): Promise<boolean> {
  void why;
  try {
    if (await hasPerm(perm)) {
      actionDiag[key] = 'granted';
      return true;
    }
    await askThroughScreen();
    const ok = await hasPerm(perm);
    if (ok) actionDiag[key] = 'granted';
    return ok;
  } catch (e) {
    actionDiag[key] = `check failed: ${String(e)}`;
    log('permission check failed', perm, e);
    return false;
  }
}

function ensureRead(): Promise<boolean> {
  return ensurePermission(FILE_READ, 'The toolbar reads the open page for Select All and Erase All.', 'permission');
}

/** Needed to delete strokes by number (Erase All on pages with pictures or text boxes, or in Direct mode). */
function ensureWrite(): Promise<boolean> {
  return ensurePermission(FILE_WRITE, 'The toolbar deletes handwriting for Erase All.', 'writePermission');
}

/** "code N: message" from an SDK response that failed. */
function sdkError(res: any): string {
  if (!res) return 'no answer';
  const e = res.error;
  if (e) return `code ${e.code ?? '?'}: ${e.message ?? 'no message'}`;
  if (res.success && res.result === false) return 'it answered false';
  return JSON.stringify(res).slice(0, 120);
}

/** Last result of Select All and Erase All, for Settings > Diagnostics. */
const actionDiag = {
  custom: 'not used yet',
  selectAll: 'not used yet',
  eraseAll: 'not used yet',
  restore: 'not used yet',
  permission: 'not asked yet',
  writePermission: 'not asked yet',
};
export function getActionDiagnostics() {
  return { ...actionDiag };
}

let pageError = '';
async function currentPage(): Promise<{ path: string; page: number } | null> {
  const [pathRes, pageRes]: any[] = await Promise.all([
    PluginCommAPI.getCurrentFilePath(),
    PluginCommAPI.getCurrentPageNum(),
  ]);
  if (!pathRes?.success || !pathRes.result) {
    pageError = `couldn't tell which note is open (${sdkError(pathRes)})`;
    return null;
  }
  if (!pageRes?.success || typeof pageRes.result !== 'number') {
    pageError = `couldn't tell which page is open (${sdkError(pageRes)})`;
    return null;
  }
  return { path: pathRes.result, page: pageRes.result };
}

const NO_PERMISSION =
  "the plugin isn't allowed to read notes. Allow it in Settings > Apps > Plugins > FloatingToolbar.";

/** Select everything on the page with NOTE's lasso. Returns null when done, or why it failed. */
async function selectAll(): Promise<string | null> {
  const canRead = await ensureRead();
  const cur = await currentPage();
  if (!cur) return pageError;
  let width = screen.width;
  let height = screen.height;
  if (canRead) {
    const countRes: any = await PluginFileAPI.getElementCounts(cur.path, cur.page);
    if (countRes?.success && countRes.result === 0) return 'Nothing on this page to select.';
    const sizeRes: any = await PluginFileAPI.getPageSize(cur.path, cur.page);
    if (sizeRes?.success && sizeRes.result?.width > 0 && sizeRes.result?.height > 0) {
      width = sizeRes.result.width;
      height = sizeRes.result.height;
    } else {
      log('page size unknown, using the screen size', sizeRes);
    }
  }
  if (!(width > 0 && height > 0)) return "couldn't tell the page size.";
  await Toolbar.delay(150); // let the panel close first
  const rect = { left: 0, top: 0, right: Math.max(1, Math.floor(width)), bottom: Math.max(1, Math.floor(height)) };
  const res: any = await PluginCommAPI.lassoElements(rect);
  log('select all', rect, res);
  if (!res?.success || res.result === false) {
    return `NOTE refused the lasso (${sdkError(res)})` + (canRead ? '.' : `; also, ${NO_PERMISSION}`);
  }
  const show: any = await PluginCommAPI.setLassoBoxState(0);
  if (show && !show.success) log('select all: could not show the box', show);
  return null;
}

/**
 * Delete the handwriting (strokes and shapes) on the current page, keeping pictures and text boxes.
 * Uses the lasso like Select All, so it needs no permission to read the note file.
 * Returns null when done, or why not.
 */
async function eraseAll(): Promise<string | null> {
  eraseAllRoute = '';
  const here = await currentPage();
  if (here && (getSettings().eraseBackup ?? 'off') !== 'off') {
    const why = await backUpPage(here);
    if (why) return `the backup failed (${why}), so nothing was erased`;
  }
  // "Undoable" (default): select the whole page and use the lasso's delete, which NOTE records in
  // its undo history. With pictures or text boxes on the page, only the handwriting is deleted, by
  // number, which can't be undone.
  if (getSettings().eraseAllMode !== 'direct') return eraseAllByLasso();
  // "Direct": read the page and delete its strokes by number. No selection flashes on screen, but
  // NOTE's undo can't bring them back.
  const cur = await currentPage();
  if (!cur) return pageError;
  if (await ensureRead()) {
    const res: any = await PluginFileAPI.getElements(cur.page, cur.path);
    if (res?.success && Array.isArray(res.result)) {
      const nums = (res.result as any[])
        .map(e => e?.numInPage) // everything, like NOTE's own erase page
        .filter((n): n is number => typeof n === 'number' && n >= 0);
      if (nums.length === 0) return 'Nothing on this page to erase.';
      await ensureWrite();
      const del: any = await PluginCommAPI.deletePageElements(nums, cur.page);
      log('erase all', nums.length, del);
      if (del?.success && del.result !== false) {
        eraseAllRoute = 'directly (not undoable)';
        return null;
      }
      eraseAllRoute = `with the lasso (direct delete refused: ${sdkError(del)})`;
    } else {
      eraseAllRoute = `with the lasso (reading the page failed: ${sdkError(res)})`;
    }
  } else {
    eraseAllRoute = 'with the lasso (no read permission)';
  }
  return eraseAllByLasso();
}
/** How the last Erase All went about it, for Diagnostics. */
let eraseAllRoute = '';

/** Erase All: lasso the whole page and delete the handwriting in it. */
async function eraseAllByLasso(): Promise<string | null> {
  // The lasso calls need NOTE's lasso tool; the eraser comes back afterwards.
  ownLassoUntil = Date.now() + 3000;
  await Toolbar.setPen(LASSO.type, LASSO.width, LASSO.color);
  try {
    const rect = { left: 0, top: 0, right: Math.max(1, screen.width), bottom: Math.max(1, screen.height) };
    const sel: any = await PluginCommAPI.lassoElements(rect);
    if (!sel?.success || sel.result === false) return `NOTE refused the lasso (${sdkError(sel)}).`;
    // "Undoable, hidden": hide the selection box at once, to shorten the flash.
    if (getSettings().eraseAllMode === 'hidden') await PluginCommAPI.setLassoBoxState(1);
    const res: any = await PluginCommAPI.getLassoElementTypeCounts();
    const counts = res?.success ? res.result : null;
    const total = counts ? Object.values(counts).reduce<number>((a, v) => a + (typeof v === 'number' ? v : 0), 0) : 0;
    if (!counts || total === 0) {
      await PluginCommAPI.setLassoBoxState(2);
      return 'Nothing on this page to erase.';
    }
    // Everything selected, deleted the way NOTE's lasso deletes: NOTE's undo brings it back.
    const del: any = await PluginCommAPI.deleteLassoElements();
    if (!del?.success || del.result === false) throw new Error(`delete refused: ${sdkError(del)}`);
    eraseAllRoute = getSettings().eraseAllMode === 'hidden' ? 'with the hidden lasso (undoable)' : 'with the lasso (undoable)';
    return null;
  } catch (e) {
    return String(e instanceof Error ? e.message : e);
  } finally {
    await selectTool('eraser');
  }
}

async function onButton(button: ButtonId): Promise<void> {
  if (button === 'settingsHold') {
    // A 3 s finger hold on the toolbar: open Settings (never closes it).
    closeMenu();
    if (!settingsOpen) {
      setSettingsOpen(true);
      await PluginManager.showPluginView();
    }
    return;
  }
  if (button === 'custom1' || button === 'custom2' || button === 'custom3') {
    closeMenu();
    await onCustom(button);
    return;
  }
  if (button === 'settings') {
    closeMenu();
    // The gear opens Settings, and closes it again when it's already open (like Done).
    if (settingsOpen) {
      setSettingsOpen(false);
      await PluginManager.closePluginView();
    } else {
      setSettingsOpen(true);
      await PluginManager.showPluginView();
    }
    return;
  }
  // A tap on the button whose panel is open just closes it.
  if (openMenu && (openMenu === button || (openMenu === 'eraseConfirm' && button === 'eraser'))) {
    closeMenu();
    return;
  }
  closeMenu();
  // First tap engages the tool; only a tap on the tool this toolbar already selected opens options.
  if (activeTool !== button) {
    if (button === 'pen') await readHostPen(); // pick up pen changes made in NOTE's own panel
    await selectTool(button);
    return;
  }
  // Second tap on the active tool: its options, showing NOTE's current pen.
  if (button === 'pen') {
    await readHostPen();
    showPenMenu();
  }
  else if (button === 'lasso') showLassoMenu();
  else showEraserMenu();
}

async function onMenuOption(id: string): Promise<void> {
  if (id === 'menuClose') {
    closeMenu();
    return;
  }
  if (id.startsWith('type:') || id.startsWith('size:') || id.startsWith('color:')) {
    const p = { ...pen() };
    const v = Number(id.split(':')[1]);
    if (id.startsWith('type:')) {
      p.type = v;
      p.width = snapWidth(v, p.width);
    } else if (id.startsWith('size:')) p.width = v;
    else p.color = v;
    updateSettings({ lastPen: p });
    Toolbar.setPenDisplay(sizeLabel(p.type, p.width), p.type, p.color);
    await selectTool('pen');
    showPenMenu(); // stays open, like NOTE's pen panel
    return;
  }
  if (id.startsWith('fav:')) {
    // Use a favorite: switch to its pen. The favorite itself never changes here.
    const f = (getSettings().favorites ?? [])[Number(id.slice(4))];
    if (f) {
      const p = { type: f.type, width: snapWidth(f.type, f.width), color: f.color };
      updateSettings({ lastPen: p });
      Toolbar.setPenDisplay(sizeLabel(p.type, p.width), p.type, p.color);
      await selectTool('pen');
    }
    showPenMenu(); // stays open
    return;
  }
  if (id.startsWith('favAdd:') || id.startsWith('favDel:')) {
    // + saves the pen in use into that empty slot; x empties the slot again.
    const i = Number(id.split(':')[1]);
    const favs = [...(getSettings().favorites ?? [])];
    const p = pen();
    favs[i] = id.startsWith('favAdd:') ? { ...p, width: snapWidth(p.type, p.width) } : null;
    updateSettings({ favorites: favs });
    showPenMenu();
    return;
  }
  switch (id) {
    case 'selectAll': {
      closeMenu();
      let why: string | null;
      try {
        why = await selectAll();
      } catch (e) {
        why = `it failed: ${String(e)}`;
      }
      actionDiag.selectAll = why ?? 'selected the page';
      if (why) {
        lassoNote = why.startsWith('Nothing') ? why : `Select All didn't work: ${why}`;
        showLassoMenu();
      }
      return;
    }
    case 'spot':
    case 'stroke':
    case 'region':
      updateSettings({ eraserMode: id });
      Toolbar.setEraserRegion(id === 'region');
      closeMenu();
      await selectTool('eraser');
      return;
    case 'eraseAll':
      await showEraseConfirm();
      return;
    case 'restorePage': {
      closeMenu();
      let why: string | null;
      try {
        why = await restorePage();
      } catch (e) {
        why = `it failed: ${String(e)}`;
      }
      if (why) {
        eraserNote = why.startsWith('Put back') || why.startsWith('No backup') ? why : `Restore page didn't work: ${why}`;
        showEraserMenu();
      }
      return;
    }
    case 'eraseAllYes': {
      closeMenu();
      let why: string | null;
      try {
        why = await eraseAll();
      } catch (e) {
        why = `it failed: ${String(e)}`;
      }
      actionDiag.eraseAll = (why ?? 'erased the page') + (eraseAllRoute ? `, ${eraseAllRoute}` : '');
      if (!why) await clearLassoBox();
      if (why) {
        eraserNote = why.startsWith('Nothing') ? why : `Erase All didn't work: ${why}`;
        showEraserMenu();
      }
      return;
    }
    default:
      closeMenu();
  }
}

// ------------------------------------------------------------------ show / hide

export function setShown(on: boolean) {
  shown = on;
  if (!on) closeMenu();
  applyVisibility();
}

export function toggleShown() {
  setShown(!shown);
}

export function isShown() {
  return shown;
}

// ------------------------------------------------------------------ three/four-finger double tap

let motionSub: { remove: () => void } | null = null;
let gestureFingers = 0; // most fingers on the screen at once in the current touch
let lastTap = { fingers: 0, at: 0 };

let tapFingers = new Set<number>(); // finger counts whose double tap toggles the toolbar

/** Test menu: sees every event of the screen-wide listener while it's open. */
let testListener: ((ev: any) => void) | null = null;
export function setTestListener(fn: ((ev: any) => void) | null) {
  testListener = fn;
}

// Test menu recording of the screen-wide listener. It keeps going while you're in a note (JS timers
// don't run then, so raw lines are sent in batches from the listener itself).
let testRecording = false;
let rawBuf: string[] = [];
let rawSentAt = 0;
let screenEvents = 0;
export function setTestRecording(on: boolean) {
  testRecording = on;
  if (!on) flushRaw();
}
export function getScreenEventCount() {
  return screenEvents;
}
function flushRaw() {
  if (rawBuf.length) Toolbar.testRaw(rawBuf);
  rawBuf = [];
  rawSentAt = Date.now();
}

// ------------------------------------------------------------------ Capture (test bed)

/**
 * Capture: switch NOTE's tool. tool: pen, lasso, eraser, region, stroke, fav1-fav5, or a toolbar
 * tool from before (null: the Pen). Returns the tool in use before, for "previous".
 */
export async function captureSelect(tool: string | null): Promise<ToolId | null> {
  const before = activeTool;
  const t = tool ?? 'pen';
  if (t === 'pen' || t === 'lasso' || t === 'eraser' || t === 'custom1' || t === 'custom2' || t === 'custom3') {
    await selectTool(t);
  } else if (t === 'region' || t === 'stroke') {
    const e = eraserFor(t);
    if (await Toolbar.setPen(e.type, e.width, e.color)) {
      setActive('eraser');
      toolbarToolInUse = true;
    }
  } else if (t.startsWith('fav')) {
    const f = (getSettings().favorites ?? [])[Number(t.slice(3)) - 1];
    if (!f) return before; // an empty favorite slot does nothing
    const p = { type: f.type, width: snapWidth(f.type, f.width), color: f.color };
    updateSettings({ lastPen: p });
    Toolbar.setPenDisplay(sizeLabel(p.type, p.width), p.type, p.color);
    await selectTool('pen');
  }
  return before;
}

/** Capture: back to a tool from before (null: the Pen). */
export async function captureRestore(tool: ToolId | null): Promise<void> {
  await selectTool(tool ?? 'pen');
}

function setFingerTaps(s: Settings) {
  tapFingers = new Set<number>();
  if (s.threeFingerToggle) tapFingers.add(3);
  if (s.fourFingerToggle) tapFingers.add(4);
}

/**
 * A finger touch has ended; it used `fingers` fingers at most. Only an exact count that is turned
 * on counts, so a four-finger tap never sets off the three-finger option, and two taps in a row
 * must use the same number of fingers.
 */
function fingerTapEnded(fingers: number) {
  if (!tapFingers.has(fingers)) {
    lastTap = { fingers: 0, at: 0 };
    return;
  }
  const now = Date.now();
  if (lastTap.fingers === fingers && now - lastTap.at < 600) {
    lastTap = { fingers: 0, at: 0 };
    toggleShown();
  } else {
    lastTap = { fingers, at: now };
  }
}

/** One touch listener: the three/four-finger double taps and the last-touch time. */
function listenToTouches() {
  if (!motionSub) {
    motionSub = PluginManager.registerMotionListener(1, {
      onMsg(ev: any) {
        screenEvents++;
        if (testRecording) {
          try {
            rawBuf.push(JSON.stringify(ev));
          } catch {}
          if (rawBuf.length >= 40 || Date.now() - rawSentAt > 250) flushRaw();
        }
        if (testListener) {
          try {
            testListener(ev);
          } catch {}
        }
        const action = (ev?.action ?? -1) & 0xff;
        if (action === 0) lastTouchAt = Date.now();
        if (tapFingers.size === 0 || ev?.toolType !== 1) return;
        if (action === 0) gestureFingers = 0; // first finger down: new touch
        gestureFingers = Math.max(gestureFingers, ev?.pointerCount ?? 0);
        if (action === 1) {
          // Last finger up: the touch is over, so its finger count is final.
          const fingers = gestureFingers;
          gestureFingers = 0;
          fingerTapEnded(fingers);
        }
      },
    });
  }
}

// ------------------------------------------------------------------ start

export async function startToolbar(): Promise<void> {
  const info = await Toolbar.deviceInfo();
  setDevice(info.model, info.board);
  // Pages are portrait: use the short side as the width.
  screen.width = Math.min(info.width, info.height);
  screen.height = Math.max(info.width, info.height);
  log('device', info);
  let s = await loadSettings();
  // Default Eraser: start on the chosen eraser, or keep the last one used.
  if (s.defaultEraser && s.defaultEraser !== 'last' && s.defaultEraser !== s.eraserMode) {
    s = updateSettings({ eraserMode: s.defaultEraser });
  }
  pushConfig(s);
  Toolbar.setEraserRegion(s.eraserMode === 'region');
  subscribeSettings(next => {
    pushConfig(next);
    applyVisibility(); // "Hide toolbar while Settings is open" takes effect at once
    setFingerTaps(next);
  });
  setFingerTaps(s);
  listenToTouches();

  onTap(b => {
    onButton(b).catch(e => log('tap failed', e));
  });
  onOption(id => {
    onMenuOption(id).catch(e => {
      log('option failed', e);
    });
  });
  onMenuClosed(() => {
    openMenu = null;
  });
  onMoved((x, y, shape) => updateSettings({ x, y, shape }));
  onHostTool(onNoteTool);
  Toolbar.watchHostTool();

  // Keep the pen size label current while the toolbar is on screen.
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let pageTimer: ReturnType<typeof setInterval> | null = null;
  onVisible(e => {
    if (e.visible && !pageTimer) pageTimer = setInterval(() => void checkPage(), 1000);
    else if (!e.visible && pageTimer) {
      clearInterval(pageTimer);
      pageTimer = null;
    }
    if (e.visible) checkPermissionsOnce().catch(err => log('permission check failed', err));
    if (e.visible && !pollTimer) {
      readHostPen();
      pollTimer = setInterval(() => {
        readHostPen();
      }, 3000);
    } else if (!e.visible) {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      // Without the log we can't follow NOTE meanwhile: start unselected, first tap engages.
      if (!logWorks) {
        setActive(null);
      }
      openMenu = null;
    }
  });

  setShown(s.showAtStartup);
}
