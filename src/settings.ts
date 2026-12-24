// Toolbar settings, kept in the plugin's own storage so they survive a restart.
import { Toolbar } from './native';

export type SizeLevel = 0 | 1 | 2; // small, medium, large

export interface PenState {
  type: number; // NOTE pen type (10 needle, 16 ink, 11 marker, 15 calligraphy)
  width: number; // raw width NOTE uses
  color: number; // raw color (0 black, -101 dark gray, -102 light gray, 254 white)
}

/** What a Capture gesture switches to. */
export type CaptureTool =
  | 'off'
  | 'pen'
  | 'lasso'
  | 'eraser'
  | 'region'
  | 'stroke'
  | 'fav1'
  | 'fav2'
  | 'fav3'
  | 'fav4'
  | 'fav5'
  | 'previous';

export interface Settings {
  size: SizeLevel;
  showAtStartup: boolean;
  showSettingsButton: boolean;
  threeFingerToggle: boolean;
  fourFingerToggle: boolean;
  moveMode: 'drag' | 'longPress' | 'locked'; // how a finger moves the toolbar
  hideDuringSettings: boolean; // hide the toolbar while this Settings screen is open
  x: number; // -1 = default spot
  y: number;
  lastPen: PenState | null;
  favorites: (PenState | null)[]; // MAX_FAVORITES fixed slots; null = empty slot
  eraserMode: 'spot' | 'stroke' | 'region'; // which of Supernote's erasers the eraser button selects
  stylusButton: 'spot' | 'stroke' | 'region'; // the eraser NOTE uses with the stylus button held, as last seen
  stylusEnd: 'spot' | 'stroke' | 'region'; // and with the pen's eraser end
  defaultEraser: 'last' | 'spot' | 'stroke' | 'region'; // the eraser at plugin start
  holdForSettings: boolean; // a 3 s finger hold on the toolbar opens Settings
  shapeChoice: ShapeChoice; // 'auto' (changes near edges and corners) or a fixed shape family
  shapeTurn: number; // a fixed shape's quarter turns clockwise, 0-3
  autoTurn: number; // Automatic: the middle shape's quarter turns clockwise, 0-3
  // Capture (test bed for a future plugin): screen-wide gestures that switch NOTE's tool.
  captureOn: boolean;
  captureMap: Record<string, CaptureTool>; // gesture id (src/capture.ts CAPTURE_EVENTS) -> tool
  captureSeen: string[]; // gesture ids seen on this device
  captureReturn: boolean; // back to the previous tool when the pen leaves the screen
  captureSub?: string; // the Capture sub-tab last open
  magOn: boolean; // MagWrite (Settings > MagWrite)
  magScale: number; // how much bigger the writing box is than the frame (2: the frame is about half the page wide)
  magSize: 0 | 1 | 2; // writing box height: small, medium, large
  magRealPen: boolean; // lines are the pen's real size in the zoom window, so thinner on the page (off: magnified there)
  magThree: boolean; // three-finger spread opens it, pinch closes it
  magTwo: boolean; // ... and with two fingers
  magFingers: boolean; // the zoom window's buttons work with a finger too, not only the pen
  autoAlt: boolean; // Automatic uses the alternate shapes (wide diamond, Tetris, L/J)
  shapeMode: 'released' | 'live'; // Automatic: change when released, or while dragging
  magnet: boolean; // a toolbar released near an edge or corner clicks against it
  topGap: boolean; // keep a small space above the toolbar (so drags don't open Supernote's menu)
  dragTab: boolean; // a pull tab under the toolbar while it sits at the top
  pullTab: boolean; // the pull tab always showing (toward the middle of the screen)
  shape: number; // Automatic: its shape where it was left (native family * 4 + turn)
  customButtons: CustomButton[]; // the three user-set buttons
  /** User design: per number of buttons ('3'..'7'), [x, y] for each button (Pen, Lasso, Eraser, Settings, customs), in button steps. */
  userDesign: Record<string, [number, number][]>;
  userMagnet: boolean; // User design editor: buttons click into place touching another, 16 directions
  /** User design: one place for each of the 7 buttons by name (P, L, E, S, 1, 2, 3), in button steps. */
  userLayout: Record<string, [number, number]>;
  penKeepOpen: boolean; // the pen panel stays open while writing
  githubToken: string; // Test menu > Send to Claude: the user's GitHub token (only on the tablet)
  /** NOTE doubles circle/ellipse radii when a plugin puts shapes back: 'halve' them first, or 'none' once NOTE is fixed. */
  geoRadiusFix: 'halve' | 'none';
  fillDetail: 'coarse' | 'medium' | 'fine'; // Insert as handwriting: row spacing
  fillCleanup: boolean; // Insert as handwriting: remove shadows, ruled lines and specks first
  autoRotate: boolean; // a fixed shape turns to the nearest edge or corner (near the edges only)
  /** User design: two saved layouts (null = empty). */
  userSlots: (Record<string, [number, number]> | null)[];
}

/** What a custom button does when tapped. */
export type CustomAction =
  | 'eraser' | 'favorite'
  | 'prevPage' | 'nextPage' | 'firstPage' | 'lastPage' | 'backPage' | 'insertPage' | 'insert' | 'textBox' | 'magwrite'
  | 'rotate';

export interface CustomButton {
  enabled: boolean;
  action: CustomAction;
  eraser: 'spot' | 'stroke' | 'region'; // for 'eraser'
  slot: number; // for 'favorite': 0-4
}

export const DEFAULT_CUSTOM: CustomButton = {
  enabled: false,
  action: 'favorite',
  eraser: 'spot',
  slot: 0,
};

/** How many buttons the toolbar has: Pen, Lasso, Eraser, the custom ones turned on, Settings. */
export function toolCount(s: Settings): number {
  return 3 + (s.showSettingsButton ? 1 : 0) + (s.customButtons ?? []).filter(c => c.enabled).length;
}

export const MAX_FAVORITES = 5;

/** Shape families chosen in Settings, with the native family numbers (ToolbarView.FAM_*). */
export const SHAPE_FAMILIES = {
  diamond: 0, // Diamond Fish: Pen on top; with 3 tools a triangle
  diamondWide: 1, // Pen on the left
  block: 2, // two across
  line: 3, // a row (turned once: a column)
  corner: 4, // Full corner: top-left, top-right, bottom-right, bottom-left
  l: 5, // the Pen at the end of the long arm
  j: 6, // the Pen at the end of the short arm
  tetris: 7, // pointing up, right, down, left
  user: 8, // User design: the user's own arrangement for each number of buttons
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
  x: -1,
  y: -1,
  lastPen: null,
  favorites: [null, null, null, null, null],
  eraserMode: 'spot',
  stylusButton: 'region',
  stylusEnd: 'stroke',
  defaultEraser: 'last',
  holdForSettings: true,
  shapeChoice: 'auto',
  shapeTurn: 0,
  autoTurn: 0,
  captureOn: false,
  captureMap: { arriveHeld: 'stroke', btnClick2: 'region', btnClick1: 'lasso', fTap3: 'lasso' },
  captureSeen: [],
  captureReturn: false,
  magOn: false,
  magScale: 2,
  magSize: 1,
  magRealPen: false,
  magThree: true,
  magTwo: false,
  magFingers: false,
  autoAlt: false,
  shapeMode: 'released',
  magnet: false,
  topGap: false,
  dragTab: true,
  pullTab: false,
  shape: 0,
  customButtons: [{ ...DEFAULT_CUSTOM }, { ...DEFAULT_CUSTOM }, { ...DEFAULT_CUSTOM }],
  userDesign: {},
  userMagnet: true,
  userLayout: {},
  penKeepOpen: false,
  githubToken: '',
  geoRadiusFix: 'halve',
  fillDetail: 'medium',
  fillCleanup: true,
  autoRotate: false,
  userSlots: [null, null],
};

/** The User design's button names, in Line order for Reset. */
export const USER_IDS = ['1', 'P', 'L', 'E', 'S', '2', '3'] as const;

/** The User design for all 7 buttons: the saved one, else from an older per-count design, else a Line. */
export function userLayoutOf(s: Settings): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  const saved = s.userLayout ?? {};
  USER_IDS.forEach((id, i) => {
    const p = saved[id];
    out[id] = Array.isArray(p) && p.length === 2 ? [p[0], p[1]] : [i, 0];
  });
  return out;
}

let current: Settings = { ...DEFAULTS };
const listeners = new Set<(s: Settings) => void>();

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await Toolbar.getPrefs();
    if (raw) {
      const { lockPosition, strokesUnderToolbar, activeFavorite, magZoom, magRegion, magFingerMove, mv2On, mv2Size, mv2Scale, mv2Fingers, mv2Three, mv2Two, mv2Advance, mv2Zoom, mv2LivePen, ...saved } = JSON.parse(raw);
      current = { ...DEFAULTS, ...saved };
      // 0.5.36-0.5.42 had two of them, MagWrite and MV2. MV2 is MagWrite now: its height, zoom and
      // finger taps are kept, and MagWrite's own finger gestures.
      if (mv2On !== undefined) {
        current.magOn = !!saved.magOn || !!mv2On;
        current.magSize = mv2Size ?? DEFAULTS.magSize;
        current.magScale = mv2Scale ?? DEFAULTS.magScale;
        current.magFingers = !!mv2Fingers;
      }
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
      current.customButtons = [0, 1, 2].map(i => migrateCustom({ ...DEFAULT_CUSTOM, ...(cb[i] ?? {}) }, current.favorites));
      // Before 0.5.31 the User design was kept per number of buttons: take the largest one.
      if (!saved.userLayout && saved.userDesign && typeof saved.userDesign === 'object') {
        const keys = Object.keys(saved.userDesign).filter(k => Array.isArray(saved.userDesign[k])).sort();
        const k = keys[keys.length - 1];
        if (k) {
          const pts: [number, number][] = saved.userDesign[k];
          // That design was in the order Pen, Lasso, Eraser, then Settings and custom buttons in use.
          const order = ['P', 'L', 'E', ...(current.showSettingsButton ? ['S'] : []), '1', '2', '3'];
          const lay: Record<string, [number, number]> = {};
          pts.forEach((p, i) => {
            if (order[i]) lay[order[i]] = p;
          });
          // The rest go in a row under it.
          const maxY = Math.max(...pts.map(p => p[1])) + 1.5;
          let x = Math.min(...pts.map(p => p[0]));
          for (const id of USER_IDS) if (!lay[id]) lay[id] = [x++, maxY];
          current.userLayout = lay;
        }
      }
      void strokesUnderToolbar;
      void activeFavorite;
    }
  } catch (e) {
    console.warn('[toolbar] could not read settings', e);
  }
  return current;
}

/**
 * Before 0.5.13 a custom button could hold its own pen, add a page, draw a star or save the note.
 * A pen button becomes a favorite slot: the slot with the same pen, else the pen is saved into the
 * first empty slot, else slot 1. The page actions that were removed become Next page.
 */
function migrateCustom(c: CustomButton & { pen?: PenState | null; position?: string }, favorites: (PenState | null)[]): CustomButton {
  // Before 0.5.14 a custom button also had a position; now custom 1 and 2 always sit at the ends.
  const { pen, position, ...rest } = c;
  void position;
  const action = rest.action as string;
  if (action === 'pen') {
    const p = pen ?? null;
    let slot = p ? favorites.findIndex(f => f && f.type === p.type && f.width === p.width && f.color === p.color) : -1;
    if (slot < 0 && p) {
      slot = favorites.findIndex(f => !f);
      if (slot >= 0) favorites[slot] = { ...p };
    }
    return { ...rest, action: 'favorite', slot: Math.max(0, slot) };
  }
  if (action === 'addPage' || action === 'star' || action === 'save') return { ...rest, action: 'nextPage' };
  if (action === 'mv2') return { ...rest, action: 'magwrite' }; // 0.5.36-0.5.42 had both
  // 0.5.34 had Erase All and Clear page as button actions; they live in the Eraser panel now.
  if (action === 'eraseAll' || action === 'clearPage') return { ...rest, enabled: false, action: 'favorite' };
  return rest;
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
