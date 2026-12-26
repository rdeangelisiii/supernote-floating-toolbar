// Toolbar settings, kept in the plugin's own storage so they survive a restart.
import { Dimensions, PixelRatio } from 'react-native';
import { defaultFree, fitFree, FREE_IDS, freeSize, type FreeLayout } from './freeform';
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
  hiddenTools: ('pen' | 'lasso' | 'eraser')[]; // these buttons aren't on the toolbar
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
  tabForSettings: boolean; // a double tap on the pull tab opens or closes Settings
  holdForSettings: boolean; // a 3 s finger hold on the toolbar opens Settings
  layout: 'shapes' | 'user' | 'free'; // the one in use of Settings > Layouts: Shapes, User design or Freeform
  shapeChoice: ShapeChoice; // Shapes: 'auto' (changes near edges and corners) or a fixed shape family
  shapeTurn: number; // a fixed shape's quarter turns clockwise, 0-3
  autoTurn: number; // Automatic: the middle shape's quarter turns clockwise, 0-3
  // Capture (test bed for a future plugin): screen-wide gestures that switch NOTE's tool.
  captureOn: boolean;
  captureMap: Record<string, CaptureTool>; // gesture id (src/capture.ts CAPTURE_EVENTS) -> tool
  captureOff?: Record<string, boolean>; // Shortcuts sections turned off as a whole (none at first); their choices are kept
  captureExperimental?: Record<string, boolean>; // Shortcuts sections whose experimental ones are on (none at first)
  captureQuickAll?: boolean; // 0.5.51-0.5.54 only: Quick use for every shortcut (startCapture turns their own switches on instead)
  captureQuick?: Record<string, boolean>; // gesture ids with Quick use: back to the tool before after one use
  tapMs: number; // pen tip double and triple tap: the longest time from one tap to the next
  tapMm: number; // ... and the farthest any two of its taps can be apart
  eraserNearMs: number; // eraser end brought close: how long it's held there before it switches (0: at once)
  tapErase: boolean; // erase the ink spots such a tap leaves, once it has switched the tool (src/tapspots.ts)
  tapDirect: boolean; // ... by number instead of with NOTE's lasso: no selection box, but it resets NOTE's undo
  captureSeen: string[]; // gesture ids seen on this device
  // Quick Tap (a custom button to tap or write a symbol in; Settings > Quick Tap).
  // Quick Tap on its own, whether the toolbar is on or not: its size (as for the toolbar) and place (-1: the usual one).
  quickAlone: boolean;
  quickAloneSize: number;
  quickAloneX: number;
  quickAloneY: number;
  quickTaps: Record<string, QuickRule>; // for '1' to '4' taps
  quickSymbols: QuickSymbol[];
  quickTapMs: number; // the longest time from one tap to the next
  quickPauseMs: number; // a symbol is read once the pen has been up this long
  captureReturn: boolean; // back to the previous tool when the pen leaves the screen
  captureSub?: string; // the Capture sub-tab last open
  magOn: boolean; // MagWrite (Settings > MagWrite)
  magScale: number; // how much bigger the writing box is than the frame (2: the frame is about half the page wide)
  magSize: 0 | 1 | 2; // writing box height: small, medium, large
  magRealPen: boolean; // lines are the pen's real size in the zoom window, so thinner on the page (off: magnified there)
  magThree: boolean; // three-finger spread opens it, pinch closes it
  magTwo: boolean; // ... and with two fingers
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
  userTurn: number; // User design: its quarter turns clockwise, 0-3
  penKeepOpen: boolean; // the pen panel stays open while writing
  githubToken: string; // Test menu > Send to Claude: the user's GitHub token (only on the tablet)
  /** NOTE doubles circle/ellipse radii when a plugin puts shapes back: 'halve' them first, or 'none' once NOTE is fixed. */
  geoRadiusFix: 'halve' | 'none';
  autoRotate: boolean; // a fixed shape turns to the nearest edge or corner (near the edges only)
  /** User design: two saved layouts (null = empty). */
  userSlots: (Record<string, [number, number]> | null)[];
  // Freeform (src/freeform.ts): each button on its own.
  freeLayout: FreeLayout | null; // null: the default places
  freeSlots: (FreeLayout | null)[]; // two saved layouts (null = empty)
  freeMagnet: boolean; // a moved button clicks into place beside another one, or against the edges
  freeMove: boolean; // on the note: hold one button and drag another to move it
}

/** What a custom button does when tapped. */
export type CustomAction =
  | 'eraser' | 'favorite'
  | 'prevPage' | 'nextPage' | 'firstPage' | 'lastPage' | 'backPage' | 'insertPage' | 'insert' | 'textBox' | 'magwrite'
  | 'rotate' | 'quickTap';

/** What a Quick Tap does: switch to a tool, or a custom button's action. */
export type QuickAction =
  | Exclude<CaptureTool, 'eraser'> | 'spot'
  | Exclude<CustomAction, 'eraser' | 'favorite' | 'quickTap'>;

export interface QuickRule {
  action: QuickAction;
  once?: boolean; // Quick use: back to the tool from before after one use
}

/** A symbol drawn by the user: the same one a few times, each drawing a list of lines (src/quickmatch.ts). */
export interface QuickSymbol extends QuickRule {
  id: number;
  directed?: boolean; // Match direction: each line has to go the way it was drawn, not just have the shape
  samples: number[][][];
}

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

/** Which of Pen, Lasso and Eraser are on the toolbar, in its order. */
export function toolsOn(s: Settings) {
  return (['pen', 'lasso', 'eraser'] as const).filter(t => !(s.hiddenTools ?? []).includes(t));
}

/** How many buttons the toolbar has: Pen, Lasso, Eraser, the custom ones turned on, Settings. At least 1. */
export function toolCount(s: Settings): number {
  return toolsOn(s).length + (s.showSettingsButton ? 1 : 0) + (s.customButtons ?? []).filter(c => c.enabled).length;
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
  user: 8, // User design: the user's own arrangement (Settings.layout 'user')
} as const;
export type ShapeChoice = 'auto' | Exclude<keyof typeof SHAPE_FAMILIES, 'user'>;

/** The native shape number for a family and turn. */
export function shapeNumber(c: keyof typeof SHAPE_FAMILIES, turn: number): number {
  return SHAPE_FAMILIES[c] * 4 + (((turn % 4) + 4) % 4);
}

// Builds before 0.5.12 saved one name per shape and turn; [family, turn] for each.
const OLD_SHAPES: Record<string, [ShapeChoice, number]> = {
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
  hiddenTools: [],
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
  tabForSettings: false,
  holdForSettings: true,
  layout: 'shapes',
  shapeChoice: 'auto',
  shapeTurn: 0,
  autoTurn: 0,
  captureOn: false,
  captureMap: { btnClick2: 'region', btnClick1: 'lasso', fTap3: 'lasso' },
  tapMs: 250,
  tapMm: 2,
  eraserNearMs: 0,
  tapErase: true,
  tapDirect: false,
  captureSeen: [],
  quickAlone: false,
  quickAloneSize: 1,
  quickAloneX: -1,
  quickAloneY: -1,
  quickTaps: {},
  quickSymbols: [],
  quickTapMs: 300,
  quickPauseMs: 500,
  captureReturn: false,
  magOn: false,
  magScale: 2,
  magSize: 1,
  magRealPen: false,
  magThree: true,
  magTwo: false,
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
  userTurn: 0,
  penKeepOpen: false,
  githubToken: '',
  geoRadiusFix: 'halve',
  autoRotate: false,
  userSlots: [null, null],
  freeLayout: null,
  freeSlots: [null, null],
  freeMagnet: true,
  freeMove: false,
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

/** The names (P, L, E, S, 1, 2, 3) of the buttons that are turned on. */
export function activeIds(s: Settings): Set<string> {
  const on = new Set<string>(toolsOn(s).map(t => t[0].toUpperCase()));
  if (s.showSettingsButton) on.add('S');
  (s.customButtons ?? []).forEach((c, i) => {
    if (c.enabled) on.add(String(i + 1));
  });
  return on;
}

/** Freeform: a layout (the one in use) for the button size now, on the screen held upright, or turned. */
export function freeLayoutOf(s: Settings, l: FreeLayout | null = s.freeLayout, turned = false): FreeLayout {
  const k = PixelRatio.get(), scr = Dimensions.get('screen');
  const a = Math.round(Math.min(scr.width, scr.height) * k), b = Math.round(Math.max(scr.width, scr.height) * k);
  const [w, h] = turned ? [b, a] : [a, b];
  const d = freeSize(s.size, k);
  return l && FREE_IDS.every(id => l.at?.[id]) ? fitFree(l, w, h, d) : defaultFree(w, h, d);
}

let current: Settings = { ...DEFAULTS };
const listeners = new Set<(s: Settings) => void>();

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await Toolbar.getPrefs();
    if (raw) {
      const { lockPosition, strokesUnderToolbar, activeFavorite, magZoom, magRegion, magFingerMove, magFingers, mv2On, mv2Size, mv2Scale, mv2Fingers, mv2Three, mv2Two, mv2Advance, mv2Zoom, mv2LivePen, fillDetail, fillCleanup, ...saved } = JSON.parse(raw);
      current = { ...DEFAULTS, ...saved };
      // 0.5.36-0.5.42 had two of them, MagWrite and MV2. MV2 is MagWrite now: its height and
      // zoom are kept, and MagWrite's own finger gestures.
      if (mv2On !== undefined) {
        current.magOn = !!saved.magOn || !!mv2On;
        current.magSize = mv2Size ?? DEFAULTS.magSize;
        current.magScale = mv2Scale ?? DEFAULTS.magScale;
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
      if ((saved.shapeChoice as string) === 'user') {
        // Before 0.5.57 the User design was one of the shapes.
        if (saved.layout === undefined) {
          current.layout = 'user';
          current.userTurn = saved.shapeTurn ?? 0;
        }
        current.shapeChoice = 'auto';
        current.shapeTurn = 0;
      }
      if (current.shapeChoice !== 'auto' && !(current.shapeChoice in SHAPE_FAMILIES)) current.shapeChoice = 'auto';
      // 0.5.52 went up to 15 mm; 2 is the most now.
      current.tapMm = Math.max(0.25, Math.min(2, current.tapMm));
      // Before 0.5.50 the side bars weren't told apart: what was chosen goes for both.
      const map: Record<string, CaptureTool> = { ...current.captureMap };
      for (const g of ['Tap', 'Double']) {
        const was = map[`sb${g}`];
        delete map[`sb${g}`];
        if (was) for (const side of ['L', 'R']) map[`sb${side}${g}`] ??= was;
      }
      // The side bars' press and hold and swipes were removed in 0.5.56.
      for (const side of ['', 'L', 'R']) for (const g of ['Hold', 'Up', 'Down']) delete map[`sb${side}${g}`];
      current.captureMap = map;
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
      if (toolCount(current) === 0) current.hiddenTools = []; // never an empty toolbar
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
