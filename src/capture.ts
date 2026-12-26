// Capture (test bed for a future, separate plugin): screen-wide gestures, seen by the native input
// monitor (android/.../CaptureMonitor.java) and the side-bar log reader (SideBarWatcher.java),
// that switch NOTE's tool as set in Settings > Shortcuts. Kept apart from the toolbar's own code so
// it can move into its own plugin later.
import { captureBack, captureRestore, captureSelect, eraseSpots, toolNow, toolPick, watchPicks, type ToolNow } from './controller';
import { onCapture, Toolbar } from './native';
import { PixelRatio } from 'react-native';
import { getSettings, subscribeSettings, updateSettings, type CaptureTool, type Settings } from './settings';

/**
 * Every gesture Capture can name, by group, in the order the Shortcuts tab lists them. risky: one the
 * user chose to call experimental (only they decide which); these are under Experimental, at the bottom
 * of their section, and do nothing until that is turned on there. A section without any has no such part.
 */
export const CAPTURE_EVENTS: { id: string; group: string; label: string; hint?: string; risky?: boolean }[] = [
  { id: 'btnClick1', group: 'Stylus button, pen hovering', label: 'If single press, switch to' },
  { id: 'btnClick2', group: 'Stylus button, pen hovering', label: 'If double press, switch to' },
  { id: 'btnClick3', group: 'Stylus button, pen hovering', label: 'If triple press, switch to' },
  {
    id: 'penTap',
    risky: true,
    group: 'Pen tip',
    label: 'If single tap, switch to',
    hint: "The tap leaves a small dot of ink. Dots and very short marks in your writing count as taps, and so do taps on NOTE's own buttons.",
  },
  { id: 'penDouble', group: 'Pen tip', label: 'If double tap, switch to', hint: 'The taps leave small dots of ink.' },
  { id: 'penTriple', group: 'Pen tip', label: 'If triple tap, switch to', hint: 'The taps leave small dots of ink.' },
  { id: 'penHold', group: 'Pen tip', label: 'If pressed and held still 1 second, switch to', hint: 'Leaves a dot of ink.' },
  {
    id: 'eraserNear',
    risky: true,
    group: 'Eraser end',
    label: 'If brought close, switch to',
    hint: "Supernote already erases with this end; this replaces what it does.",
  },
  { id: 'eraserDouble', group: 'Eraser end', label: 'If double tap, switch to' },
  { id: 'eraserTriple', group: 'Eraser end', label: 'If triple tap, switch to' },
  { id: 'fTap1', risky: true, group: 'Fingers (pen away)', label: 'If single tap, switch to' },
  { id: 'fTap2', group: 'Fingers (pen away)', label: 'If double tap, switch to' },
  { id: 'fTap3', group: 'Fingers (pen away)', label: 'If triple tap, switch to' },
  { id: 'f2Tap', risky: true, group: 'Fingers (pen away)', label: 'If two-finger tap, switch to' },
  { id: 'f2Double', risky: true, group: 'Fingers (pen away)', label: 'If two-finger double tap, switch to' },
  { id: 'fLong', group: 'Fingers (pen away)', label: 'If long press 1 second, switch to' },
  { id: 'f3Double', group: 'Fingers (pen away)', label: 'If three-finger double tap, switch to' },
  { id: 'f4Double', group: 'Fingers (pen away)', label: 'If four-finger double tap, switch to' },
  ...(['L', 'R'] as const).flatMap(side => {
    const group = side === 'L' ? 'Left side bar' : 'Right side bar';
    // Its swipes are Supernote's own (undo and redo, refresh, side menu); they can't be kept from it.
    return [
      { id: `sb${side}Tap`, risky: true, group, label: 'If single tap, switch to' },
      { id: `sb${side}Double`, group, label: 'If double tap, switch to' },
      { id: `sb${side}Two`, group, label: 'If two-finger double tap, switch to' },
    ];
  }),
];

export const CAPTURE_TOOL_NAMES: Record<CaptureTool, string> = {
  off: 'Off',
  pen: 'Pen',
  lasso: 'Lasso',
  eraser: 'Eraser',
  region: 'Region eraser',
  stroke: 'Stroke eraser',
  fav1: 'Favorite pen 1',
  fav2: 'Favorite pen 2',
  fav3: 'Favorite pen 3',
  fav4: 'Favorite pen 4',
  fav5: 'Favorite pen 5',
  previous: 'Back to the previous tool',
};

export interface CaptureLine {
  t: number;
  text: string;
}

const MAX_LINES = 30;
let lines: CaptureLine[] = [];
/** Whether Quick use is on for this shortcut. */
export const isQuick = (s: Settings, id: string) => !!(s.captureQuick ?? {})[id];
/** Quick use toggle: every shortcut's switch on, or every one off. Each can still be changed after. */
export function setAllQuick(on: boolean) {
  updateSettings({ captureQuick: Object.fromEntries(CAPTURE_EVENTS.map(c => [c.id, on])), captureQuickAll: undefined });
}
/** Quick use, waiting for the tool to be used: the tool to go back to, unless another one is chosen first (pick). */
let quick: { back: ToolNow; pick: number } | null = null;
const watchers = new Set<(l: CaptureLine[]) => void>();
type Prev = Parameters<typeof captureRestore>[0];
let switchedFrom: { tool: Prev; pick: number } | null = null; // for "return to the previous tool", unless another is chosen first
let lastBefore: Prev = null; // the tool before the last gesture, for "Back to the previous tool"

function say(text: string) {
  lines = [{ t: Date.now(), text }, ...lines].slice(0, MAX_LINES);
  watchers.forEach(w => w(lines));
}

export function captureLines() {
  return lines;
}

export function watchCaptureLines(cb: (l: CaptureLine[]) => void): () => void {
  watchers.add(cb);
  return () => watchers.delete(cb);
}

/** The Shortcuts tab's sections: one per kind of input. */
export const CAPTURE_SECTIONS: { key: string; title: string; starts: string | string[] }[] = [
  { key: 'button', title: 'Stylus button', starts: 'Stylus button' },
  { key: 'tip', title: 'Pen tip', starts: 'Pen tip' },
  { key: 'eraser', title: 'Stylus eraser', starts: 'Eraser' },
  { key: 'fingers', title: 'Fingers', starts: 'Fingers' },
  { key: 'sidebar', title: 'Side bar', starts: ['Left side bar', 'Right side bar'] },
];

/** Whether a section has this group. */
export function inSection(t: { starts: string | string[] }, group: string): boolean {
  return (Array.isArray(t.starts) ? t.starts : [t.starts]).some(x => group.startsWith(x));
}

/** The section a group is in. */
const sectionOf = (group: string) => CAPTURE_SECTIONS.find(t => inSection(t, group));

/** Whether a section is on as a whole. */
export function sectionOn(s: Settings, section: string): boolean {
  return !(s.captureOff ?? {})[section];
}

/** Whether a section's Experimental shortcuts are turned on. */
export function experimentalOn(s: Settings, section: string): boolean {
  return !!(s.captureExperimental ?? {})[section];
}

/** Whether the toolbar uses this gesture itself, to show and hide (Settings tab): it does nothing else then. */
export function toolbarUses(s: Settings, id: string): boolean {
  return (id === 'f3Double' && !!s.threeFingerToggle) || (id === 'f4Double' && !!s.fourFingerToggle);
}

/**
 * What a gesture does now: Off when not set, when the toolbar uses it, when its section is off, or when it's an experimental one and
 * those are off (its choice is kept). chosen: what's chosen for it, though its section may be off.
 */
export function captureRule(s: Settings, id: string, chosen = false): CaptureTool {
  const e = CAPTURE_EVENTS.find(c => c.id === id);
  if (!e) return 'off'; // one that was taken out, still in the saved settings
  const section = sectionOf(e.group);
  if (!section || (!chosen && !sectionOn(s, section.key))) return 'off';
  if (toolbarUses(s, id)) return 'off';
  if (e.risky && !experimentalOn(s, section.key)) return 'off';
  return (s.captureMap ?? {})[id] ?? 'off';
}

async function onGesture(e: { gesture: string; words: string; taps?: string }) {
  const s = getSettings();
  if (e.gesture === 'used') { // also for Quick Tap, with Shortcuts off
    const q = quick;
    quick = null;
    if (!q || q.pick !== toolPick()) return; // another tool was chosen since: that one stays
    switchedFrom = null;
    await captureBack(q.back);
    say(`${e.words} → back to the tool before (Quick use)`);
    return;
  }
  if (!s.captureOn) return;
  if (e.gesture === 'away') {
    if (s.captureReturn && switchedFrom) {
      const { tool: back, pick } = switchedFrom;
      switchedFrom = null;
      if (pick !== toolPick()) return; // another tool was chosen since: that one stays
      await captureRestore(back);
      say(`${e.words} → back to the previous tool`);
    }
    return;
  }
  // "Seen on this device", for the Capture tab.
  if (!(s.captureSeen ?? []).includes(e.gesture) && CAPTURE_EVENTS.some(c => c.id === e.gesture)) {
    updateSettings({ captureSeen: [...(s.captureSeen ?? []), e.gesture] });
  }
  const tool = captureRule(s, e.gesture);
  if (tool === 'off') {
    const section = sectionOf(CAPTURE_EVENTS.find(c => c.id === e.gesture)?.group ?? '');
    say(`${e.words} (${section && !sectionOn(s, section.key) ? `${section.title} shortcuts are off` : toolbarUses(s, e.gesture) ? 'the toolbar uses this one' : 'no action set'})`);
    return;
  }
  const taps = s.tapErase !== false ? e.taps : undefined; // a pen tip double or triple tap
  const width = toolNow().pen.width; // the pen that made its spots
  const pickBefore = toolPick();
  const before = await switchTo(tool, isQuick(s, e.gesture), e.words);
  if (tool !== 'previous') switchedFrom = { tool: switchedFrom && switchedFrom.pick === pickBefore ? switchedFrom.tool : before, pick: toolPick() };
  if (taps) say(await eraseSpots(taps, width)); // after the switch, so that isn't held up
}

/** Switch to a tool, for a shortcut or a Quick Tap (words: what the user did). once: Quick use. Returns the one before. */
export async function switchTo(tool: Exclude<CaptureTool, 'off'> | 'spot', once: boolean, words: string): Promise<Prev> {
  // Pressed again before the tool was used: it still goes back to the one before both.
  const back = quick && quick.pick === toolPick() ? quick.back : toolNow();
  const before = await captureSelectAny(tool === 'previous' ? lastBefore : tool);
  lastBefore = before;
  waitForUse(once, back);
  say(tool === 'previous' ? `${words} → back to the previous tool` : `${words} → switched to ${tool === 'spot' ? 'Spot eraser' : CAPTURE_TOOL_NAMES[tool]}`);
  return before;
}

/** A Quick Tap chose a tool: taking the pen away doesn't switch back from it. */
export function keepTool() {
  switchedFrom = null;
}

/** A tool was chosen, on the toolbar or in NOTE: the shortcut before it is over, nothing goes back from this one. */
function dropQuick() {
  if (!quick) return;
  quick = null;
  Toolbar.captureQuick(false);
}

/** After a shortcut's switch: with Quick use, go back once the tool has been used. */
function waitForUse(once: boolean, back: ToolNow) {
  if (!once && !quick) return;
  quick = once ? { back, pick: toolPick() } : null;
  Toolbar.captureQuick(once);
}

function captureSelectAny(tool: string | null): Promise<Prev> {
  return captureSelect(tool);
}

/** Limits and steps for the pen tip's tap settings, and what a tap is (as in CaptureMonitor.java). */
export const TAPS = { ms: [150, 800, 50], mm: [0.25, 2, 0.25], longest: 400, still: 2 } as const;
/** Millimeters to dp, at their true size on the screen (its density is its real one). */
export const DP_PER_MM = 160 / 25.4;

export type Tap = { t: number; x: number; y: number }; // when it touched down (ms) and where (dp)

/**
 * Whether a pen tip tap counts together with the ones before it (the rule in CaptureMonitor.tipTap):
 * soon enough after the last, and near enough to every one of them. ms and mm: since the last, and
 * from the farthest.
 */
export function joinTaps(before: Tap[], b: Tap, s: Settings): { slow: boolean; far: boolean; ms: number; mm: number } {
  const ms = b.t - before[before.length - 1].t;
  const mm = Math.max(...before.map(a => Math.hypot(b.x - a.x, b.y - a.y))) / DP_PER_MM;
  return { slow: ms > s.tapMs, far: mm > s.tapMm, ms, mm };
}

function configure(s: Settings) {
  Toolbar.captureTaps(s.tapMs, s.tapMm * DP_PER_MM * PixelRatio.get(), s.eraserNearMs);
  const enabled = Object.keys(s.captureMap ?? {}).filter(id => captureRule(s, id) !== 'off');
  Toolbar.captureConfig(!!s.captureOn, enabled.join(','));
}

let started = false;

/** Called once at plugin start. */
export function startCapture() {
  if (started) return;
  started = true;
  if (getSettings().captureQuickAll) setAllQuick(true); // from before 0.5.55
  watchPicks(dropQuick);
  onCapture(e => {
    onGesture(e).catch(err => say(`Error: ${String(err)}`));
  });
  configure(getSettings());
  let wasOn = getSettings().captureOn;
  subscribeSettings(s => {
    configure(s);
    if (s.captureOn !== wasOn) say(s.captureOn ? 'Shortcuts turned on' : 'Shortcuts turned off');
    wasOn = s.captureOn;
  });
}
