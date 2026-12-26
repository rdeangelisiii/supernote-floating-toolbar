// Quick Tap: a custom button, or a button on its own, that is a small clear space. The pen's taps in it, or a symbol written in
// it, switch to a tool or do a custom button's action, as set in Settings > Quick Tap. The native side
// (QuickTapPad.java) gathers what the pen does until a pause; here it's told what it is, and done.
import { keepTool, switchTo } from './capture';
import { quickAction, quickToolReady } from './controller';
import { onQuickTap, Toolbar, type QuickPlace } from './native';
import { match, percent, type Drawing } from './quickmatch';
import { getSettings, subscribeSettings, type QuickAction, type QuickRule, type Settings } from './settings';

export const MAX_SYMBOLS = 10;
/** Limits and steps: the time between taps, and the wait before a symbol is read (ms). */
export const QUICK_TIMES = { tap: [150, 800, 50], pause: [300, 1500, 100] } as const;
export const TAP_WORDS = ['Single tap', 'Double tap', 'Triple tap', 'Quadruple tap'];

/** What a Quick Tap can do: alphabetical, Off first. */
export const QUICK_ACTIONS: { value: QuickAction; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'backPage', label: 'Back (previous page you were on)' },
  { value: 'previous', label: 'Back to the previous tool' },
  { value: 'fav1', label: 'Favorite pen 1' },
  { value: 'fav2', label: 'Favorite pen 2' },
  { value: 'fav3', label: 'Favorite pen 3' },
  { value: 'fav4', label: 'Favorite pen 4' },
  { value: 'fav5', label: 'Favorite pen 5' },
  { value: 'firstPage', label: 'First page' },
  { value: 'insert', label: 'Insert (picture, PDF or note page, text file)' },
  { value: 'insertPage', label: 'Insert page' },
  { value: 'lasso', label: 'Lasso' },
  { value: 'lastPage', label: 'Last page' },
  { value: 'magwrite', label: 'MagWrite (open/close)' },
  { value: 'nextPage', label: 'Next page' },
  { value: 'pen', label: 'Pen' },
  { value: 'prevPage', label: 'Previous page' },
  { value: 'region', label: 'Region eraser' },
  { value: 'rotate', label: 'Rotate toolbar' },
  { value: 'spot', label: 'Spot eraser' },
  { value: 'stroke', label: 'Stroke eraser' },
  { value: 'textBox', label: 'Text box' },
];

const TOOLS = ['fav1', 'fav2', 'fav3', 'fav4', 'fav5', 'lasso', 'pen', 'region', 'spot', 'stroke'] as const;
type QuickTool = (typeof TOOLS)[number];
/** The tools: these have Quick use. */
export const isTool = (a: QuickAction): a is QuickTool => (TOOLS as readonly string[]).includes(a);

export const actionName = (a: QuickAction) => QUICK_ACTIONS.find(x => x.value === a)?.label ?? a;

/** Whether one of the custom buttons is Quick Tap. */
export const quickOnToolbar = (s: Settings) => s.customButtons.some(c => c.enabled && c.action === 'quickTap');
/** ... or it's on by its own (QuickBubble.java). */
export const quickTapOn = (s: Settings) => s.quickAlone || quickOnToolbar(s);

/** What was read: rule is what to do (undefined: nothing). known: false shows "?". */
export interface QuickRead { known: boolean; what: string; rule?: QuickRule }

export function readQuick(e: { taps: number; strokes: string }, s: Settings): QuickRead {
  if (e.taps > 0) {
    const n = Math.min(4, e.taps);
    return { known: true, what: TAP_WORDS[n - 1], rule: s.quickTaps[n] };
  }
  const m = match(JSON.parse(e.strokes) as Drawing, s.quickSymbols);
  if (m.why === 'small') return { known: false, what: 'Too small to read' };
  if (m.why === 'none') return { known: false, what: 'No symbols saved yet' };
  const near = `symbol ${m.nearest + 1}, ${percent(m)}% match`;
  if (m.why === 'far') return { known: false, what: `No symbol is close enough (nearest: ${near})` };
  if (m.why === 'direction') return { known: false, what: `Shape of symbol ${m.nearest + 1}, but drawn in another direction` };
  if (m.why === 'between') return { known: false, what: `Too close to call between two symbols (nearest: ${near})` };
  return { known: true, what: `Symbol ${m.index + 1}, ${percent(m)}% match`, rule: s.quickSymbols[m.index] };
}

/** In words: what it does. */
export function ruleWords(r: QuickRule | undefined): string {
  if (!r || r.action === 'off') return 'nothing is set for it';
  return actionName(r.action) + (r.once && isTool(r.action) ? ', for one use' : '');
}

export const quickDiag = { last: 'nothing yet' };

async function onRead(e: { id: number; taps: number; strokes: string; where?: QuickPlace }): Promise<void> {
  let r: QuickRead;
  try {
    r = readQuick(e, getSettings());
  } catch (err) {
    r = { known: false, what: `Error: ${String(err)}` };
  }
  Toolbar.quickTapDone(e.id, r.known, e.where ?? 'toolbar'); // clear at once: the next one can be written meanwhile
  const at = new Date().toTimeString().slice(0, 8);
  quickDiag.last = `${at}  ${r.what}${r.known ? ': ' + ruleWords(r.rule) : ''}`;
  const a = r.rule?.action;
  if (!r.known || !a || a === 'off') return;
  if (a !== 'previous' && !isTool(a)) {
    await quickAction(a);
    return;
  }
  if (!quickToolReady(a)) return;
  await switchTo(a, a !== 'previous' && !!r.rule?.once, `Quick Tap: ${r.what}`);
  keepTool();
}

let told = '';
function configure(s: Settings) {
  const on = quickTapOn(s);
  const rules = [...Object.values(s.quickTaps), ...s.quickSymbols];
  const watch = on && rules.some(r => !!r.once && isTool(r.action));
  const top = Math.max(0, ...Object.keys(s.quickTaps).filter(n => s.quickTaps[n].action !== 'off').map(Number));
  const key = [watch, s.quickTapMs, s.quickPauseMs, top].join();
  if (key === told) return; // settings change often
  told = key;
  Toolbar.quickTapConfig(watch, s.quickTapMs, s.quickPauseMs, top);
}

let started = false;
/** Called once at plugin start. */
export function startQuickTap() {
  if (started) return;
  started = true;
  onQuickTap(e => {
    onRead(e).catch(err => {
      quickDiag.last = `Error: ${String(err)}`;
    });
  });
  configure(getSettings());
  subscribeSettings(configure);
}
