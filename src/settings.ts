// Toolbar settings, kept in the plugin's own storage so they survive a restart.
import { Toolbar } from './native';

export type SizeLevel = 0 | 1 | 2; // small, medium, large

export interface PenState {
  type: number; // NOTE pen type (10 needle, 16 ink, 11 marker, 15 calligraphy)
  width: number; // raw width NOTE uses
  color: number; // raw color (0 black, -101 dark gray, -102 light gray, 254 white)
}

export interface Settings {
  size: SizeLevel;
  showAtStartup: boolean;
  showSettingsButton: boolean;
  threeFingerToggle: boolean;
  fourFingerToggle: boolean;
  moveMode: 'drag' | 'longPress' | 'locked'; // how a finger moves the toolbar
  hideDuringSettings: boolean; // hide the toolbar while this Settings screen is open
  eraseAllMode: 'undoable' | 'direct'; // Erase All through the lasso (undoable) or by number
  x: number; // -1 = default spot
  y: number;
  lastPen: PenState | null;
  favorites: (PenState | null)[]; // MAX_FAVORITES fixed slots; null = empty slot
  eraserMode: 'spot' | 'stroke' | 'region'; // which of Supernote's erasers the eraser button selects
  defaultEraser: 'last' | 'spot' | 'stroke' | 'region'; // the eraser at plugin start
  holdForSettings: boolean; // a 3 s finger hold on the toolbar opens Settings
  shapeChoice: ShapeChoice; // 'auto' (changes near edges and corners) or a fixed shape family
  shapeTurn: number; // a fixed shape's quarter turns clockwise, 0-3
  autoAlt: boolean; // Automatic uses the alternate shapes (wide diamond, Tetris, L/J)
  shapeMode: 'released' | 'live'; // Automatic: change when released, or while dragging
  magnet: boolean; // a toolbar released near an edge or corner clicks against it
  shape: number; // Automatic: its shape where it was left (native family * 4 + turn)
  customButtons: CustomButton[]; // the two user-set buttons
}

/** What a custom button does when tapped. */
export type CustomAction =
  | 'pen' | 'eraser' | 'favorite'
  | 'prevPage' | 'nextPage' | 'firstPage' | 'lastPage'
  | 'addPage' | 'star' | 'save' | 'rotate';

export interface CustomButton {
  enabled: boolean;
  action: CustomAction;
  pen: PenState | null; // for 'pen' (null: the default pen)
  eraser: 'spot' | 'stroke' | 'region'; // for 'eraser'
  slot: number; // for 'favorite': 0-4
  position: 'afterPen' | 'afterLasso' | 'afterEraser' | 'end'; // where it sits in the toolbar
}

export const DEFAULT_CUSTOM: CustomButton = {
  enabled: false,
  action: 'pen',
  pen: null,
  eraser: 'spot',
  slot: 0,
  position: 'end',
};

/** How many buttons the toolbar has: Pen, Lasso, Eraser, the custom ones turned on, Settings. */
export function toolCount(s: Settings): number {
  return 3 + (s.showSettingsButton ? 1 : 0) + (s.customButtons ?? []).filter(c => c.enabled).length;
}

export const MAX_FAVORITES = 5;

/** Shape families chosen in Settings, with the native family numbers (ToolbarView.FAM_*). */
export const SHAPE_FAMILIES = {
  diamond: 0, // Pen on top; with 3 tools a triangle
  diamondWide: 1, // Pen on the left
  block: 2, // two across
  line: 3, // a row (turned once: a column)
  corner: 4, // Full corner: top-left, top-right, bottom-right, bottom-left
  l: 5, // the Pen at the end of the long arm
  j: 6, // the Pen at the end of the short arm
  tetris: 7, // pointing up, right, down, left
} as const;
export type ShapeChoice = 'auto' | keyof typeof SHAPE_FAMILIES;

/** The native shape number for a family and turn. */
export function shapeNumber(c: keyof typeof SHAPE_FAMILIES, turn: number): number {
  return SHAPE_FAMILIES[c] * 4 + (((turn % 4) + 4) % 4);
}

// Builds before 0.5.12 saved one name per shape and turn; [family, turn] for each.
const OLD_SHAPES: Record<string, [keyof typeof SHAPE_FAMILIES, number]> = {
  diamond: ['diamond', 0], triUp: ['diamond', 0], triDown: ['diamond', 2],
  diamondWide: ['diamondWide', 0], triLeft: ['diamondWide', 0], triRight: ['diamondWide', 2],
  square: ['block', 0], row: ['line', 0], column: ['line', 1], arcUp: ['line', 0], arcDown: ['line', 0],
  cornerTL: ['corner', 0], cornerTR: ['corner', 1], cornerBR: ['corner', 2], cornerBL: ['corner', 3],
  l1: ['l', 0], l2: ['l', 1], l3: ['l', 2], l4: ['l', 3],
  bl1: ['j', 0], bl2: ['j', 1], bl3: ['j', 2], bl4: ['j', 3],
  tUp: ['tetris', 0], tRight: ['tetris', 1], tDown: ['tetris', 2], tLeft: ['tetris', 3],
};
// The old Automatic shape numbers (0 diamond, 1 row, 2 column, 3-6 corners TL, TR, BL, BR).
const OLD_AUTO = [0, 12, 13, 16, 17, 19, 18];

export const DEFAULTS: Settings = {
  size: 1,
  showAtStartup: true,
  showSettingsButton: true,
  threeFingerToggle: false,
  fourFingerToggle: false,
  moveMode: 'drag',
  hideDuringSettings: false,
  eraseAllMode: 'undoable',
  x: -1,
  y: -1,
  lastPen: null,
  favorites: [null, null, null, null, null],
  eraserMode: 'spot',
  defaultEraser: 'last',
  holdForSettings: true,
  shapeChoice: 'auto',
  shapeTurn: 0,
  autoAlt: false,
  shapeMode: 'released',
  magnet: false,
  shape: 0,
  customButtons: [{ ...DEFAULT_CUSTOM }, { ...DEFAULT_CUSTOM }],
};

let current: Settings = { ...DEFAULTS };
const listeners = new Set<(s: Settings) => void>();

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await Toolbar.getPrefs();
    if (raw) {
      const { lockPosition, strokesUnderToolbar, activeFavorite, ...saved } = JSON.parse(raw);
      current = { ...DEFAULTS, ...saved };
      // Builds before 0.4.6 had a Lock position switch instead of the move mode.
      if (lockPosition === true && saved.moveMode === undefined) current.moveMode = 'locked';
      // Before 0.5.2: 'regular' is now called spot, and the lasso stand-in became the real one.
      if (saved.eraserMode === 'regular') current.eraserMode = 'spot';
      if (saved.eraserMode === 'regionLasso') current.eraserMode = 'region';
      // Favorites are always MAX_FAVORITES slots (older builds kept a shorter list).
      const favs = Array.isArray(current.favorites) ? current.favorites : [];
      current.favorites = Array.from({ length: MAX_FAVORITES }, (_, i) => favs[i] ?? null);
      // 0.5.8/0.5.9 had an Off choice for shape changes: that is the fixed diamond now.
      if ((saved.shapeMode as string) === 'off') {
        current.shapeMode = 'released';
        if (saved.shapeChoice === undefined) current.shapeChoice = 'diamond';
      }
      if (saved.shapeTurn === undefined) {
        // From before 0.5.12: one name per shape and turn, and the old Automatic numbers.
        const old = OLD_SHAPES[saved.shapeChoice as string];
        if (old) {
          current.shapeChoice = old[0];
          current.shapeTurn = old[1];
        }
        current.shape = OLD_AUTO[saved.shape as number] ?? 0;
      }
      if (current.shapeChoice !== 'auto' && !(current.shapeChoice in SHAPE_FAMILIES)) current.shapeChoice = 'auto';
      const cb = Array.isArray(current.customButtons) ? current.customButtons : [];
      current.customButtons = [0, 1].map(i => ({ ...DEFAULT_CUSTOM, ...(cb[i] ?? {}) }));
      void strokesUnderToolbar;
      void activeFavorite;
    }
  } catch (e) {
    console.warn('[toolbar] could not read settings', e);
  }
  return current;
}

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  current = { ...current, ...patch };
  Toolbar.setPrefs(JSON.stringify(current));
  listeners.forEach(l => l(current));
  return current;
}

export function subscribeSettings(l: (s: Settings) => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
