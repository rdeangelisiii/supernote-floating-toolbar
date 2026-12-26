// Typed wrapper around the native FloatingToolbar module (android/.../ToolbarModule.java).
import { DeviceEventEmitter, NativeEventEmitter, NativeModules, requireNativeComponent, ViewStyle } from 'react-native';

interface NativeToolbar {
  configure(cfg: {
    size: number;
    showSettings: boolean;
    tools: string; // which of pen, lasso and eraser are on the toolbar, with commas between them
    moveMode: number; // 0 drag, 1 long press, 2 locked
    holdSettings: boolean; // a 3 s finger hold opens Settings
    tabSettings: boolean; // a double tap on the pull tab opens or closes Settings
    shapeMode: number; // Automatic shape changes: 1 when released, 2 while dragging
    fixedShape: number; // a shape chosen in Settings (family * 4 + turn), or -1 for Automatic
    autoAlt: boolean; // Automatic uses the alternate shapes
    autoRotate: boolean; // a fixed shape turns to fit the edge or corner it's near
    autoTurn: number; // Automatic: the middle shape's quarter turns
    magnet: boolean; // a release near an edge or corner clicks against it
    topGap: boolean; // keep a small space above the toolbar
    dragTab: boolean; // pull tab under the toolbar while it's at the top
    pullTab: boolean; // pull tab always showing
    shape: number; // the saved Automatic shape (family * 4 + turn), with x/y
    customs: string; // JSON list of the custom buttons turned on (see ToolbarView.setCustoms)
    userDesign: string; // JSON: the user's own shapes (see ToolbarView.setUserDesign)
    free: string; // JSON: the Freeform layout (see FreeToolbar.configure), or '' when it's not in use
    penLabel: string;
    penType: number;
    penColor: number;
    x: number;
    y: number;
  }): void;
  setPenDisplay(label: string, type: number, color: number): void;
  setActiveTool(tool: string): void;
  setEraserRegion(region: boolean): void;
  watchHostTool(): void;
  /** Resolves after ms (JS timers don't run while the plugin is in the background). */
  delay(ms: number): Promise<void>;
  setEnabled(on: boolean): void;
  openPluginPage(pluginId: string): Promise<string>;
  isEnabled(): Promise<boolean>;
  canDrawOverlays(): Promise<boolean>;
  /** Rotate custom button on Automatic: 'middle' (JS turns it) or 'moved' (to the opposite edge/corner). */
  autoRotate(): Promise<string>;
  setPen(type: number, width: number, color: number): Promise<boolean>;
  showMenu(json: string): void;
  hideMenu(): void;
  getPrefs(): Promise<string | null>;
  setPrefs(json: string): void;
  /** Pen hover events the toolbar has seen, for Diagnostics. */
  hoverStats(): Promise<{ events: number; near: boolean; fast?: string }>;
  /** Test menu: record raw events and the system log, then save to EXPORT. */
  testRecordStart(): void;
  testRecordStop(): Promise<string>;
  testRaw(lines: string[]): void;
  testPadClear(): void;
  testRecordState(): Promise<number>;
  /** Send to Claude: upload the report (+ recent system log) and a recording to the test repository. */
  sendToGitHub(token: string, report: string, recordingPath: string): Promise<string>;
  /** Capture: start/stop the screen-wide input monitor; waitForDouble delays single clicks. */
  captureConfig(on: boolean, enabled: string): void;
  /** Quick use: report the next stroke on the page once it's finished (gesture "used"). */
  captureQuick(on: boolean): void;
  /** Pen tip taps count together within this time (ms, touch to touch) and distance (screen pixels, between any two). */
  captureTaps(gapMs: number, nearPx: number, eraserMs: number): void;
  /** Pen strokes made since the count was `before`; -1: not known, -2: the pen has touched again since the taps. */
  captureMarks(before: number): Promise<number>;
  captureStats(): Promise<string>;
  /** Quick Tap: watch: a use of the page's tool has to be told (Quick use); times in ms; the most taps that do something. */
  quickTapConfig(watch: boolean, tapMs: number, pauseMs: number, topTaps: number): void;
  /** Clears what Quick Tap read, or shows "?" first if it isn't known. try: the circle in Settings. */
  quickTapDone(id: number, known: boolean, where: QuickPlace | 'try'): void;
  /** Quick Tap's own button. x, y: the middle of its big circle on the screen, or -1 for the usual place. */
  quickBubble(on: boolean, size: number, moveMode: number, x: number, y: number): void;
  deviceInfo(): Promise<{ model: string; board: string; density: number; width: number; height: number }>;
  /** Back: a full-screen picture of the page being opened, until previewHide (or 5 s). */
  previewShow(path: string): Promise<true | string>;
  previewHide(): void;
  /** Settings open: no ink anywhere on the note under it. */
  setSettingsInkBlock(on: boolean): void;
  /** Make folder dir if needed; the full path of name in it ('' if it can't be made). */
  picturePath(dir: string, name: string): Promise<string>;
  /** Copy a file (true when done). */
  copyFile(src: string, dst: string): Promise<boolean>;
  fileExists(path: string): Promise<boolean>;
  /** Insert: an image shrunk to fit and saved as PNG at dst (dst, or "error: …"). */
  prepareImage(src: string, dst: string, maxW: number, maxH: number): Promise<string>;
  prepareTiming(): Promise<string>;
  setPrepareJpeg(ok: boolean): void;
  injectDoubleTap(x: number, y: number): Promise<string>;
  pdfPageCount(path: string): Promise<number>;
  renderPdfPage(path: string, page: number, dst: string, maxW: number, maxH: number): Promise<string>;
  readTextFile(path: string): Promise<string>;
  /** Text split into parts that each fit a box of widthPx x heightPx (NOTE's font and size). */
  splitText(text: string, fontPath: string, sizePx: number, widthPx: number, heightPx: number, maxParts: number): Promise<string[]>;
  /** Test: files under these folders (name, size, time), one per line. */
  listFolders(dirs: string[], maxLines: number): Promise<string>;
  /** The clipboard's text ("" when empty). */
  readClipboard(): Promise<string>;
  /** Insert's page chooser (events: onPickerEvent). */
  /** inkToo: offer Insert as handwriting beside Insert as picture. */
  pickerOpen(title: string, count: number, start: number, inkToo: boolean): void;
  pickerSetPicture(page: number, path: string): void;
  pickerClose(): void;
  // MagWrite (src/magwrite.ts): the frame on the page and the box that magnifies it.
  /** x, y: where the frame's center goes (-1: its usual place). realPen: see magRealPen in the settings. */
  magOpen(height: number, zoom: number, x: number, y: number, realPen: boolean): Promise<true | string>;
  magClose(): void;
  magIsOpen(): Promise<boolean>;
  /** Whether the touch that began at this time (its downTime) was on one of our own windows. */
  ownTouch(downTime: number): Promise<boolean>;
  /** For the report: how long the box takes to draw what the pen writes. */
  magTiming(): Promise<string>;
  magSetPen(mm: number, color: number, marker: boolean): void;
  /** Which finger gestures it answers to (events: magGesture). */
  magGestureConfig(on: boolean, two: boolean, three: boolean): void;
  /** Its height (0 small, 1 medium, 2 large) or zoom was changed while it's open. */
  magConfigure(height: number, zoom: number): void;
  /** Which eraser (0 spot, 1 stroke, 2 region) its Eraser, the stylus button and the eraser end are. */
  magSetErasers(main: number, button: number, end: number): void;
  /** What the pen's tip does on the page: 0 writes, 10 / 11 / 12 erases (spot, stroke, region), -1 neither. */
  magSetPageTool(tool: number): void;
  /** A picture of the whole page; strokes numbered up to upTo (since the box opened) are in it, and what was written on the page before asOf. */
  magSetPage(path: string, upTo: number, asOf: number): void;
  /** The real shape of a line in the box: parts [x, y, x, y, …] in screen pixels (id: the stroke's number; below 0: written on the page). */
  magOutline(id: number, parts: number[][]): void;
  /** Strokes made on the page itself that the box followed (for the report). */
  magPagePen(): Promise<string>;
  magNewPage(upTo: number): void;
  magMessage(m: string): void;
  /** Erased strokes, each [width, x, y, x, y, …] in screen pixels, painted out of the box. */
  magErased(strokes: number[][]): void;
  /** Whether the box's Undo and Redo have something to do (gray if not). */
  magSetSteps(undo: boolean, redo: boolean): void;
  /** Undo took these off the page, each [id, width, x, y, …]: the box's line with that number goes; one it doesn't have is painted out. */
  magTakeBack(strokes: number[][]): void;
  /** Undo put these on the page again: their line (screen pixels), and their real shape if there are parts (as in magOutline). */
  magShow(strokes: { id: number; width: number; color: number; marker: boolean; points: number[]; parts: number[][] }[]): void;
  /** A short message in the box, for a few seconds. */
  magNotice(m: string): void;
}

export const Toolbar: NativeToolbar = NativeModules.FloatingToolbar;

export const emitter = new NativeEventEmitter(NativeModules.FloatingToolbar);

/** The Test menu's pad (android/.../TestPadView.java). */
export const TestPad = requireNativeComponent<{ style?: ViewStyle }>('FTTestPad');

/**
 * A box to draw a symbol in (draw), a saved one's picture (show), or Quick Tap's button to try (try), at
 * the real size if it's given that (android/.../QuickPadView.java). strokes: JSON, for draw and show.
 */
export const QuickPad = requireNativeComponent<{ mode: 'draw' | 'show' | 'try'; name?: string; strokes?: string; style?: ViewStyle }>('FTQuickPad');

/** Where Quick Tap was used: its button on the toolbar, or the one on its own. */
export type QuickPlace = 'toolbar' | 'alone';

/** What was drawn in a QuickPad so far, or what the one to try has read (with id and taps, as in onQuickTap). */
export function onQuickPad(cb: (e: { name: string; strokes: string; id?: number; taps?: number }) => void) {
  return DeviceEventEmitter.addListener('ftQuickPad', cb);
}

/** Quick Tap's button has read a number of taps, or a symbol (taps 0): JSON lines in hundredths of a millimeter. */
export function onQuickTap(cb: (e: { id: number; taps: number; strokes: string; where?: QuickPlace }) => void) {
  return emitter.addListener('ftQuickTap', cb);
}

export interface TestLine {
  t: number;
  text: string;
  cat: 'pen' | 'finger' | 'button' | 'proximity' | 'unknown' | 'screen';
  unknown: boolean;
  count?: number;
}

/** Insert's page chooser: show a page, insert one, or cancel. */
export function onPickerEvent(cb: (e: { kind: 'page' | 'pick' | 'pickInk' | 'cancel'; page: number }) => void) {
  return emitter.addListener('pkEvent', cb);
}

/** Capture: a screen-wide gesture (btnClick1, penDouble, fTap3, away; src/capture.ts lists them). */
export function onCapture(cb: (e: { gesture: string; words: string; taps?: string }) => void) {
  return emitter.addListener('ftCapture', cb);
}

/** What the test pad saw, in words, at most every 200 ms. */
export function onTestEvent(cb: (e: { status?: string; lines?: TestLine[] }) => void) {
  return DeviceEventEmitter.addListener('ftTest', cb);
}

export type ButtonId = 'pen' | 'lasso' | 'eraser' | 'settings' | 'settingsHold' | 'quickSettings' | 'custom1' | 'custom2' | 'custom3';

export function onTap(cb: (button: ButtonId) => void) {
  return emitter.addListener('ftTap', (e: { button: ButtonId }) => cb(e.button));
}

export function onMoved(cb: (x: number, y: number, shape: number) => void) {
  return emitter.addListener('ftMoved', (e: { x: number; y: number; shape?: number }) => cb(e.x, e.y, e.shape ?? 0));
}

/** Freeform: a button (P, L, E, S, 1, 2 or 3) was dragged on the note. Its middle, and the screen's size as it's held. */
export function onFreeMoved(cb: (e: { button: string; x: number; y: number; w: number; h: number }) => void) {
  return emitter.addListener('ftFreeMoved', cb);
}

/** Quick Tap's own button was dragged: the middle of its big circle now. */
export function onBubbleMoved(cb: (x: number, y: number) => void) {
  return emitter.addListener('ftBubbleMoved', (e: { x: number; y: number }) => cb(e.x, e.y));
}

export function onOption(cb: (id: string) => void) {
  return emitter.addListener('ftOption', (e: { id: string }) => cb(e.id));
}

export function onMenuClosed(cb: () => void) {
  return emitter.addListener('ftMenuClosed', () => cb());
}

export function onVisible(cb: (e: { visible: boolean; pkg: string; activity: string }) => void) {
  return emitter.addListener('ftVisible', cb);
}

export interface HostToolEvent {
  kind: 'pen' | 'eraser' | 'lasso' | 'gesture' | 'penEnd' | 'penEraser'; // the last two: see HostLog.java; gesture: NOTE's two-finger hold, type 1 start / 0 end
  type?: number;
  size?: number;
  color?: number;
  line: string;
}

/** NOTE changed tool (read from the system log). */
export function onHostTool(cb: (e: HostToolEvent) => void) {
  return emitter.addListener('ftHostTool', cb);
}

/** Menu entries for Toolbar.showMenu (see OptionMenu.java). */
export type MenuEntry =
  | { type: 'header'; label: string; note?: string }
  | { type: 'close'; id: string }
  | { type: 'note'; label: string }
  | { type: 'grip' }
  | { type: 'width'; dp: number } // the panel's width
  | { type: 'divider' }
  | { type: 'topbar'; id: string; label?: string; checked: boolean } // Keep open + drag half
  | { type: 'segments'; options: { id: string; label: string; checked?: boolean }[] }
  | { type: 'grid'; cols: number; options: { id: string; label: string; checked?: boolean; enabled?: boolean }[] }
  | { type: 'stroke'; mm: number; color: number; minusId: string; plusId: string; taper?: boolean }
  | { type: 'item'; id: string; label: string; checked?: boolean; enabled?: boolean }
  | { type: 'row'; options: { id: string; label: string; checked?: boolean; enabled?: boolean }[] }
  | { type: 'fixed'; key: string } // this panel never shrinks between updates (per key)
  | { type: 'check'; id: string; label: string; checked: boolean }
  | { type: 'keepOpen' } // touches outside don't close the panel
  | {
      type: 'favs';
      options: (
        | { id: string; label: string; empty: true }
        | { id: string; deleteId: string; label: string; penType: number; penColor: number; mm: number; checked?: boolean }
      )[];
    };

export function showMenu(entries: MenuEntry[]): void {
  Toolbar.showMenu(JSON.stringify(entries));
}
