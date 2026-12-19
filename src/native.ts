// Typed wrapper around the native FloatingToolbar module (android/.../ToolbarModule.java).
import { NativeEventEmitter, NativeModules } from 'react-native';

interface NativeToolbar {
  configure(cfg: {
    size: number;
    showSettings: boolean;
    moveMode: number; // 0 drag, 1 long press, 2 locked
    holdSettings: boolean; // a 3 s finger hold opens Settings
    shapeMode: number; // Automatic shape changes: 1 when released, 2 while dragging
    fixedShape: number; // a shape chosen in Settings (family * 4 + turn), or -1 for Automatic
    autoAlt: boolean; // Automatic uses the alternate shapes
    magnet: boolean; // a release near an edge or corner clicks against it
    shape: number; // the saved Automatic shape (family * 4 + turn), with x/y
    customs: string; // JSON list of the custom buttons turned on (see ToolbarView.setCustoms)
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
  setPen(type: number, width: number, color: number): Promise<boolean>;
  showMenu(json: string): void;
  hideMenu(): void;
  getPrefs(): Promise<string | null>;
  setPrefs(json: string): void;
  /** Temporary undo/redo research: record the system log between start and stop. Read-only. */
  startCapture(): void;
  isCapturing(): Promise<boolean>;
  stopCapture(): Promise<{ lines: number; saved: string; matches: string[] }>;
  /** Pen hover events the toolbar has seen, for Diagnostics. */
  hoverStats(): Promise<{ events: number; near: boolean; fast?: string }>;
  deviceInfo(): Promise<{ model: string; board: string; density: number; width: number; height: number }>;
}

export const Toolbar: NativeToolbar = NativeModules.FloatingToolbar;

const emitter = new NativeEventEmitter(NativeModules.FloatingToolbar);

export type ButtonId = 'pen' | 'lasso' | 'eraser' | 'settings' | 'settingsHold' | 'custom1' | 'custom2';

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
  kind: 'pen' | 'eraser' | 'lasso';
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
  | { type: 'header'; label: string }
  | { type: 'note'; label: string }
  | { type: 'stroke'; mm: number; color: number; minusId: string; plusId: string; taper?: boolean }
  | { type: 'item'; id: string; label: string; checked?: boolean; enabled?: boolean }
  | { type: 'row'; options: { id: string; label: string; checked?: boolean; enabled?: boolean }[] }
  | { type: 'fixed'; key: string } // this panel never shrinks between updates (per key)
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
