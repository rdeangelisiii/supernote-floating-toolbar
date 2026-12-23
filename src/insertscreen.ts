/**
 * The plain "Insert" screen, shown over Settings while Insert runs from the toolbar.
 *
 * NOTE gives the file chooser's answer to the plugin whose screen was shown last, so before the
 * chooser opens the plugin's screen is shown and closed again (the chooser opens behind an open
 * one). When a file is chosen NOTE brings the screen up once more; it is closed right away. All of
 * that shows this screen, never Settings. Its Cancel button always gets you back to the note.
 */
import { PluginManager } from 'sn-plugin-lib';
import { Toolbar } from './native';

type Listener = (on: boolean) => void;

let on = false;
const listeners = new Set<Listener>();
let cancel: (() => void) | null = null;

function set(v: boolean) {
  on = v;
  listeners.forEach(l => l(v));
}

export function insertScreenOn(): boolean {
  return on;
}

export function onInsertScreen(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Make this plugin the one that gets the chooser's answer: show its screen, then close it. */
export async function claimChooser(): Promise<void> {
  set(true);
  try {
    await PluginManager.showPluginView();
    await Toolbar.delay(200);
    await PluginManager.closePluginView();
    await Toolbar.delay(300);
  } catch {
    // carry on: the chooser usually answers anyway
  }
}

/** Resolves when Cancel is tapped on the Insert screen. */
export function insertCanceled(): Promise<void> {
  return new Promise(resolve => {
    cancel = resolve;
  });
}

export function cancelInsert(): void {
  PluginManager.closePluginView().catch(() => {});
  cancel?.();
}

/** Settings is being opened: it always shows, so an Insert still waiting for a file is given up. */
export function dropInsert(): void {
  if (!on) return;
  set(false);
  cancel?.();
}

/** Back to the note. The screen changes back to Settings only once it's out of sight. */
export async function closeInsertScreen(): Promise<void> {
  cancel = null;
  if (!on) return; // given up for Settings, which is showing now
  try {
    await PluginManager.closePluginView();
  } catch {
    // not open
  }
  await Toolbar.delay(300);
  set(false);
}
