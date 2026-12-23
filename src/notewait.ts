/**
 * Waiting for NOTE. NOTE crashes (a native memory error) when the page is changed while it is still
 * loading one: after adding a page, turning pages or reloading the note. Every change of that kind
 * goes through waitForNote first.
 */
import { PluginCommAPI, PluginNoteAPI } from 'sn-plugin-lib';
import { Toolbar } from './native';

/** How long to let NOTE finish drawing a page it has just opened. */
const SETTLE_MS = 700;

export const waitDiag = { last: 'not used yet' };

/** A promise that gives up after ms (resolves to `fallback`). */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise(resolve => {
    let done = false;
    // Not setTimeout: JS timers don't run while a note is showing, so it would never give up.
    void Toolbar.delay(ms).then(() => {
      if (!done) {
        done = true;
        resolve(fallback);
      }
    });
    p.then(
      v => {
        if (!done) {
          done = true;
          resolve(v);
        }
      },
      () => {
        if (!done) {
          done = true;
          resolve(fallback);
        }
      },
    );
  });
}

/**
 * Wait until NOTE shows `page` (0-based; any page if omitted) and has had time to load it.
 * Returns true when it got there, false if it gave up after `maxMs`.
 */
export async function waitForNote(page?: number, maxMs = 4000): Promise<boolean> {
  const t0 = Date.now();
  let ok = false;
  while (Date.now() - t0 < maxMs) {
    const res: any = await withTimeout(PluginCommAPI.getCurrentPageNum() as Promise<any>, 1500, null);
    if (res?.success && typeof res.result === 'number' && (page === undefined || res.result === page)) {
      ok = true;
      break;
    }
    await Toolbar.delay(150);
  }
  await Toolbar.delay(SETTLE_MS);
  waitDiag.last = `${ok ? 'ready' : 'gave up'} after ${Date.now() - t0} ms${page !== undefined ? ` (page ${page + 1})` : ''}`;
  return ok;
}

/** Save the note and give NOTE a moment to finish writing the file. */
export async function saveAndSettle(): Promise<void> {
  await withTimeout(PluginNoteAPI.saveCurrentNote() as Promise<any>, 5000, null);
  await Toolbar.delay(250);
}
