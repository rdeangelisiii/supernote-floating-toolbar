/**
 * Strokes and other items read from a page (or made for one) are kept by the plugin library, outside
 * JavaScript, until they're given back. It has room for about 30 MB: when that's full, NOTE refuses to
 * read a page or make a stroke. So whoever reads or makes items gives them back here when done.
 */
import { PluginCommAPI } from 'sn-plugin-lib';

/** Give items back (they can't be used afterwards). Their own recycle() isn't there: they're plain objects. */
export function freeElements(list: unknown): void {
  if (!Array.isArray(list)) return;
  for (const e of list) {
    if (typeof e?.uuid !== 'string' || !e.uuid) continue;
    try {
      PluginCommAPI.recycleElement(e.uuid);
    } catch {
      // already gone
    }
  }
}
