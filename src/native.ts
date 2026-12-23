// Typed wrapper around the native FloatingToolbar module (android/.../ToolbarModule.java).
import { DeviceEventEmitter, NativeEventEmitter, NativeModules, requireNativeComponent, ViewStyle } from 'react-native';

interface NativeToolbar {
  configure(cfg: {
    size: number;
    showSettings: boolean;
    moveMode: number; // 0 drag, 1 long press, 2 locked
    holdSettings: boolean; // a 3 s finger hold opens Settings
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
  captureStats(): Promise<string>;
  deviceInfo(): Promise<{ model: string; board: string; density: number; width: number; height: number }>;
  /** MagWrite (src/magwrite.ts): gestures on/off, the box, its page picture. */
  /** Back: a full-screen picture of the page being opened, until previewHide (or 5 s). */
  previewShow(path: string): Promise<true | string>;
  previewHide(): void;
  /** Settings open: no ink anywhere on the note under it. */
  setSettingsInkBlock(on: boolean): void;
  magConfig(on: boolean, two: boolean, three: boolean): void;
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
  fillImage(src: string, maxW: number, maxH: number, step: number, cleanup: boolean, maxStrokes: number, maxPoints: number): Promise<string>;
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
  pickerOpen(title: string, count: number, start: number, isNote: boolean): void;
  pickerSetPicture(page: number, path: string): void;
  pickerClose(): void;
  /** The pen MagWrite's box draws with (width in mm, NOTE color code, marker look); fingerMove: a finger drag moves the box. */
  magSetPen(mm: number, color: number, marker: boolean, fingerMove: boolean): void;
  /** The tool the box follows. */
  magSetTool(tool: 'pen' | 'erase' | 'region' | 'lasso'): void;
  /** Whether Capture's input monitor is running. */
  monitorRunning(): Promise<boolean>;
  magOpen(cx: number, cy: number, size: number, zoom: number, regionErase: boolean): Promise<true | string>;
  /** upTo: strokes numbered up to this (since the box opened) are in the picture now. */
  magSetPage(path: string, pageW: number, pageH: number, upTo: number): void;
  magErased(strokes: number[][], widthPagePx: number): void;
  magClose(): void;
  magIsOpen(): Promise<boolean>;
  mv2Open(height: number, zoom: number, live: boolean, autoAdvance: boolean): Promise<true | string>;
  mv2Close(): void;
  mv2IsOpen(): Promise<boolean>;
  mv2SetPen(mm: number, color: number, marker: boolean): void;
  /** A picture of the whole page; strokes numbered up to upTo (since the box opened) are in it. */
  mv2SetPage(path: string, upTo: number): void;
  mv2NewPage(upTo: number): void;
  mv2Message(m: string): void;
  /** Erased strokes, each [width, x, y, x, y, …] in screen pixels, painted out of the box. */
  mv2Erased(strokes: number[][]): void;
  mv2Stats(): Promise<string>;
  magBoxLog(): Promise<string>;
  magMessage(m: string): void;
}

export const Toolbar: NativeToolbar = NativeModules.FloatingToolbar;

export const emitter = new NativeEventEmitter(NativeModules.FloatingToolbar);

/** The Test menu's pad (android/.../TestPadView.java). */
export const TestPad = requireNativeComponent<{ style?: ViewStyle }>('FTTestPad');

export interface TestLine {
  t: number;
  text: string;
  cat: 'pen' | 'finger' | 'button' | 'proximity' | 'unknown' | 'screen';
  unknown: boolean;
  count?: number;
}

export type MagEvent =
  | { kind: 'stroke'; points: number[] }
  | { kind: 'erase'; points: number[]; region: boolean }
  | { kind: 'prefs'; zoom: number; region: boolean }
  | { kind: 'lasso'; points: number[] }
  | { kind: 'outside' }
  | { kind: 'moved' }
  | { kind: 'pen'; near: boolean }
  | { kind: 'closed'; why: string };

/** Insert's page chooser: show a page, insert one, or cancel. */
export function onPickerEvent(cb: (e: { kind: 'page' | 'pick' | 'pickInk' | 'cancel'; page: number }) => void) {
  return emitter.addListener('pkEvent', cb);
}

/** MagWrite: something happened in the box. */
export function onMagEvent(cb: (e: MagEvent) => void) {
  return emitter.addListener('mwEvent', cb);
}

/** MagWrite: a spread (open) or pinch (close), x/y its center on screen. */
export function onMagGesture(cb: (e: { gesture: 'open' | 'close'; x: number; y: number }) => void) {
  return emitter.addListener('mwGesture', cb);
}

/** Capture: a screen-wide gesture (arriveHeld, click, doubleClick, fingerTriple, away). */
export function onCapture(cb: (e: { gesture: string; words: string }) => void) {
  return emitter.addListener('ftCapture', cb);
}

/** What the test pad saw, in words, at most every 200 ms. */
export function onTestEvent(cb: (e: { status?: string; lines?: TestLine[] }) => void) {
  return DeviceEventEmitter.addListener('ftTest', cb);
}

export type ButtonId = 'pen' | 'lasso' | 'eraser' | 'settings' | 'settingsHold' | 'custom1' | 'custom2' | 'custom3';

export function onTap(cb: (button: ButtonId) => void) {
  return emitter.addListener('ftTap', (e: { button: ButtonId }) => cb(e.button));
}

export function onMoved(cb: (x: number, y: number, shape: number) => void) {
  return emitter.addListener('ftMoved', (e: { x: number; y: number; shape?: number }) => cb(e.x, e.y, e.shape ?? 0));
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
  kind: 'pen' | 'eraser' | 'lasso' | 'gesture'; // gesture: NOTE's two-finger hold, type 1 start / 0 end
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
