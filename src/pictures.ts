/**
 * Page pictures (MagWrite's box, Back's instant preview). NOTE only writes pictures into some
 * folders (else "code 1204: Invalid file path"), so the folders are tried in order and the first
 * that works is kept: the plugin's own folder, a hidden folder in EXPORT, then EXPORT itself.
 */
import { PluginFileAPI, PluginManager } from 'sn-plugin-lib';
import { Toolbar } from './native';

let dirs: string[] | null = null;
let good = 0; // index of the folder that worked last
/** The folder in use, for the MagWrite tab. */
export let pictureFolder = 'not tried yet';

/** The folders pictures can be written to, best first. */
export async function pictureFolders(): Promise<string[]> {
  const list = await folders();
  return [...list.slice(good), ...list.slice(0, good)];
}

/** The plugin's own folder ('' if unknown). */
export async function pluginFolder(): Promise<string> {
  return (await folders())[0]?.startsWith('/sdcard/EXPORT') ? '' : (await folders())[0] ?? '';
}

async function folders(): Promise<string[]> {
  if (dirs) return dirs;
  let own = '';
  try {
    own = (await PluginManager.getPluginDirPath()) || '';
  } catch {
    // no plugin folder
  }
  dirs = [own.replace(/\/+$/, ''), '/sdcard/EXPORT/.FloatingToolbar', '/sdcard/EXPORT'].filter(Boolean);
  return dirs;
}

function errText(res: any): string {
  if (!res) return 'no answer';
  if (res.error) return `code ${res.error.code ?? '?'}: ${res.error.message ?? 'no message'}`;
  if (res.success && res.result === false) return 'it answered false';
  return JSON.stringify(res).slice(0, 120);
}

/** Make a PNG of a note page named `name`. Gives its path, or an error text. */
export function pagePicture(notePath: string, page: number, name: string): Promise<{ path?: string; error?: string }> {
  return savePicture(name, file => PluginFileAPI.generateNotePng({ notePath, page, times: 1, pngPath: file, type: 1 } as any));
}

/** Make a PNG of a note page's background (its template) named `name`. */
export function templatePicture(notePath: string, page: number, name: string): Promise<{ path?: string; error?: string }> {
  return savePicture(name, file => PluginFileAPI.generateNoteTemplatePng(notePath, page, file));
}

async function savePicture(name: string, make: (file: string) => Promise<any>): Promise<{ path?: string; error?: string }> {
  const list = await folders();
  let lastErr = 'no folder';
  for (let k = 0; k < list.length; k++) {
    const i = (good + k) % list.length;
    const file = await Toolbar.picturePath(list[i], name);
    if (!file) {
      lastErr = `couldn't make ${list[i]}`;
      continue;
    }
    try {
      const res: any = await make(file);
      if (res?.success && res.result !== false) {
        good = i;
        pictureFolder = list[i];
        return { path: file };
      }
      lastErr = errText(res);
      if (res?.error?.code !== 1204) return { error: lastErr }; // not a folder problem
    } catch (e) {
      lastErr = String(e);
    }
  }
  pictureFolder = `none worked (${lastErr})`;
  return { error: lastErr };
}
