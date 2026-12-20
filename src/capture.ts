// Capture (test bed for a future, separate plugin): screen-wide gestures, seen by the native input
// monitor (android/.../CaptureMonitor.java) and the side-bar log reader (SideBarWatcher.java),
// that switch NOTE's tool as set in Settings > Capture. Kept apart from the toolbar's own code so
// it can move into its own plugin later.
import { captureRestore, captureSelect } from './controller';
import { onCapture, Toolbar } from './native';
import { getSettings, subscribeSettings, updateSettings, type CaptureTool, type Settings } from './settings';

/** Every gesture Capture can name, by group, in the order the Capture tab lists them. */
export const CAPTURE_EVENTS: { id: string; group: string; label: string; hint?: string }[] = [
  { id: 'btnClick1', group: 'Stylus button, pen hovering', label: 'If single press, switch to' },
  { id: 'btnClick2', group: 'Stylus button, pen hovering', label: 'If double press, switch to' },
  { id: 'btnClick3', group: 'Stylus button, pen hovering', label: 'If triple press, switch to' },
  { id: 'btnHold', group: 'Stylus button, pen hovering', label: 'If pressed and held 2 seconds, switch to' },
  {
    id: 'arriveHeld',
    group: 'Stylus button, pen hovering',
    label: 'If already held when the pen is brought close, switch to',
    hint: 'The tool switches before the pen touches.',
  },
  {
    id: 'btnStroke',
    group: 'Stylus button while writing',
    label: 'If pressed during a stroke, switch to',
    hint: 'Switches when the stroke ends.',
  },
  { id: 'penDouble', group: 'Pen tip', label: 'If double tap, switch to', hint: 'The taps leave small dots of ink.' },
  { id: 'penTriple', group: 'Pen tip', label: 'If triple tap, switch to', hint: 'The taps leave small dots of ink.' },
  { id: 'penHold', group: 'Pen tip', label: 'If pressed and held still 1 second, switch to', hint: 'Leaves a dot of ink.' },
  {
    id: 'eraserNear',
    group: 'Eraser end',
    label: 'If brought close, switch to',
    hint: "Supernote already erases with this end; this replaces what it does.",
  },
  { id: 'eraserDouble', group: 'Eraser end', label: 'If double tap, switch to' },
  { id: 'fTap1', group: 'Fingers (pen away)', label: 'If single tap, switch to' },
  { id: 'fTap2', group: 'Fingers (pen away)', label: 'If double tap, switch to' },
  { id: 'fTap3', group: 'Fingers (pen away)', label: 'If triple tap, switch to' },
  { id: 'f2Tap', group: 'Fingers (pen away)', label: 'If two-finger tap, switch to' },
  { id: 'f2Double', group: 'Fingers (pen away)', label: 'If two-finger double tap, switch to' },
  { id: 'fLong', group: 'Fingers (pen away)', label: 'If long press 1 second, switch to' },
  { id: 'f3Double', group: 'Fingers (pen away)', label: 'If three-finger double tap, switch to' },
  { id: 'f4Double', group: 'Fingers (pen away)', label: 'If four-finger double tap, switch to' },
  { id: 'sbTap', group: 'Side bar', label: 'If tap, switch to' },
  { id: 'sbDouble', group: 'Side bar', label: 'If double tap, switch to' },
  { id: 'sbHold', group: 'Side bar', label: 'If press and hold, switch to' },
  {
    id: 'sbUp',
    group: 'Side bar',
    label: 'If swipe up, switch to',
    hint: "Supernote may also act on this swipe (undo or redo): set it to none in Supernote's gesture settings first.",
  },
  {
    id: 'sbDown',
    group: 'Side bar',
    label: 'If swipe down, switch to',
    hint: "Supernote may also act on this swipe (undo or redo): set it to none in Supernote's gesture settings first.",
  },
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
const watchers = new Set<(l: CaptureLine[]) => void>();
type Prev = Parameters<typeof captureRestore>[0];
let switchedFrom: { tool: Prev } | null = null; // for "return to the previous tool"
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

/** A gesture's setting (Off when not set). */
export function captureRule(s: Settings, id: string): CaptureTool {
  return (s.captureMap ?? {})[id] ?? 'off';
}

async function onGesture(e: { gesture: string; words: string }) {
  const s = getSettings();
  if (!s.captureOn) return;
  if (e.gesture === 'away') {
    if (s.captureReturn && switchedFrom) {
      const back = switchedFrom.tool;
      switchedFrom = null;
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
    say(`${e.words} (no action set)`);
    return;
  }
  if (tool === 'previous') {
    const back = lastBefore;
    lastBefore = await captureSelectAny(back);
    say(`${e.words} → back to the previous tool`);
    return;
  }
  const before = await captureSelectAny(tool);
  lastBefore = before;
  if (!switchedFrom) switchedFrom = { tool: before };
  say(`${e.words} → switched to ${CAPTURE_TOOL_NAMES[tool]}`);
}

function captureSelectAny(tool: string | null): Promise<Prev> {
  return captureSelect(tool);
}

function configure(s: Settings) {
  const enabled = Object.entries(s.captureMap ?? {})
    .filter(([, v]) => v && v !== 'off')
    .map(([k]) => k);
  Toolbar.captureConfig(!!s.captureOn, enabled.join(','));
}

let started = false;

/** Called once at plugin start. */
export function startCapture() {
  if (started) return;
  started = true;
  onCapture(e => {
    onGesture(e).catch(err => say(`Error: ${String(err)}`));
  });
  configure(getSettings());
  let wasOn = getSettings().captureOn;
  subscribeSettings(s => {
    configure(s);
    if (s.captureOn !== wasOn) say(s.captureOn ? 'Capture turned on' : 'Capture turned off');
    wasOn = s.captureOn;
  });
}
