/**
 * The plain "Insert" screen shown behind the file chooser (instead of Settings). NOTE needs the
 * plugin's screen up for the chooser's answer to arrive; this is what that screen shows.
 */
type Listener = (on: boolean) => void;

let on = false;
const listeners = new Set<Listener>();
let mounted: (() => void) | null = null;

export function insertScreenOn(): boolean {
  return on;
}

export function onInsertScreen(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Switch the plugin's screen to the Insert screen. Resolves once it shows (or after 1.5 s). */
export function showInsertScreen(): Promise<void> {
  on = true;
  listeners.forEach(l => l(true));
  return new Promise(resolve => {
    const t = setTimeout(() => {
      mounted = null;
      resolve();
    }, 1500);
    mounted = () => {
      clearTimeout(t);
      mounted = null;
      resolve();
    };
  });
}

/** Called by the Insert screen once it is on screen. */
export function insertScreenShown(): void {
  mounted?.();
}

export function hideInsertScreen(): void {
  if (!on) return;
  on = false;
  listeners.forEach(l => l(false));
}
