// Layers: which one is in use, putting Main back in use before a picture insert, and a hint for
// the "nothing found" messages when the items are on another layer.
import { PluginFileAPI, PluginCommAPI } from 'sn-plugin-lib';
import { withTimeout } from './notewait';

export const layerDiag = { last: 'not used yet' };

type LayerInfo = { layerId: number; name: string; isCurrentLayer: boolean; isVisible: boolean };

async function layersOf(path: string, page: number): Promise<LayerInfo[] | null> {
  try {
    const res: any = await withTimeout<any>(PluginFileAPI.getLayers(path, page), 2000, null);
    const list = res?.success && Array.isArray(res.result) ? (res.result as LayerInfo[]) : null;
    return list && list.length ? list : null;
  } catch {
    return null;
  }
}

/** The number of the layer in use, as strokes have it (0: Main). Null: couldn't tell. */
export async function layerInUse(path: string, page: number): Promise<number | null> {
  const cur = (await layersOf(path, page))?.find(l => l.isCurrentLayer);
  return typeof cur?.layerId === 'number' ? cur.layerId : null;
}

function isMain(l: LayerInfo): boolean {
  return l.layerId === 0 || /main/i.test(String(l.name ?? ''));
}

function nameOf(l: LayerInfo): string {
  const n = String(l.name ?? '').trim();
  if (/^bg|background/i.test(n) || l.layerId === -1) return 'Background';
  if (isMain(l)) return 'Main';
  return n || `Layer ${l.layerId}`;
}

/**
 * Before a picture insert: if a layer other than Main is in use, make Main the one in use (NOTE puts
 * an inserted picture on the layer in use). Returns true when it switched. Never throws.
 */
export async function useMainLayer(path: string, page: number): Promise<boolean> {
  const list = await layersOf(path, page);
  if (!list) {
    layerDiag.last = "couldn't read the layers";
    return false;
  }
  const cur = list.find(l => l.isCurrentLayer);
  const main = list.find(isMain);
  if (!main || !cur || cur === main) {
    layerDiag.last = `in use: ${cur ? nameOf(cur) : '?'}; nothing to change`;
    return false;
  }
  try {
    const changed = list.map(l => ({ ...l, isCurrentLayer: l === main }));
    const res: any = await withTimeout<any>(PluginFileAPI.modifyLayers(path, page, changed), 2000, null);
    if (!res?.success || res.result === false) {
      layerDiag.last = `${nameOf(cur)} in use; switching to Main was refused`;
      return false;
    }
    await withTimeout<any>(PluginCommAPI.reloadFile(), 3000, null);
    layerDiag.last = `${nameOf(cur)} was in use; switched to Main for the insert`;
    return true;
  } catch (e) {
    layerDiag.last = `switching to Main failed (${String(e)})`;
    return false;
  }
}

/**
 * For a "nothing found" message: '' when there's nothing to add, else a sentence naming the layer
 * in use and any other layers, with NOTE's own item count for the page.
 */
export async function otherLayersHint(path: string, page: number): Promise<string> {
  const list = await layersOf(path, page);
  let count = -1;
  try {
    const res: any = await withTimeout<any>(PluginFileAPI.getElementCounts(path, page), 2000, null);
    if (res?.success && typeof res.result === 'number') count = res.result;
  } catch {
    // count unknown
  }
  if (!list || list.length < 2) {
    return count > 0 ? ` NOTE still counts ${count} item${count === 1 ? '' : 's'} on this page; one may be part of the page's background.` : '';
  }
  const cur = list.find(l => l.isCurrentLayer);
  const others = list.filter(l => l !== cur).map(nameOf);
  return ` Only the ${cur ? nameOf(cur) : 'current'} layer was checked. This page also has: ${others.join(', ')}${
    count > 0 ? ` (NOTE counts ${count} item${count === 1 ? '' : 's'} on the page)` : ''
  }. Switch layers in NOTE's Layers panel to reach them.`;
}
