// Plugin view: the toolbar's Settings (from the gear button or the plugin's settings entry).
import React, { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PluginManager } from 'sn-plugin-lib';
import {
  getSettings,
  subscribeSettings,
  toolCount,
  updateSettings,
  type CustomAction,
  type CustomButton,
  type Settings,
  type ShapeChoice,
  type SizeLevel,
} from './src/settings';
import { COLORS, PEN_TYPES, defaultPen, sizesFor, snapWidth } from './src/pens';
import { SHAPE_PICTURES } from './src/shapePictures';
import {
  askMissingPermissions,
  getActionDiagnostics,
  getDiagnostics,
  getRefreshDiagnostics,
  isShown,
  onPermissionAsk,
  permissionAskDone,
  setSettingsOpen,
  setShown,
  takePermissionAsk,
} from './src/controller';
import { Toolbar } from './src/native';

// Must match pluginID in PluginConfig.json.
const PLUGIN_ID = 'ftbar7k2q9xw4m1c';

function useSettings(): Settings {
  const [s, setS] = useState(getSettings());
  useEffect(() => subscribeSettings(setS), []);
  return s;
}

function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable style={styles.row} onPress={() => onChange(!value)}>
      <View style={styles.rowText}>
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      <View style={[styles.switch, value && styles.switchOn]}>
        <Text style={[styles.switchText, value && styles.switchTextOn]}>{value ? 'On' : 'Off'}</Text>
      </View>
    </Pressable>
  );
}

/** A row with a label, an optional hint and a choice of buttons, one of them selected. */
function Choice<T extends string | number>({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint?: React.ReactNode;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      <View style={styles.segment}>
        {options.map(o => (
          <Pressable key={String(o.value)} style={[styles.segBtn, value === o.value && styles.segOn]} onPress={() => onChange(o.value)}>
            <Text style={[styles.segText, value === o.value && styles.segTextOn]}>{o.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** A small heading over a group of related settings. */
function Section({ title }: { title: string }) {
  return <Text style={styles.section}>{title}</Text>;
}

const SHAPE_MODES: { value: Settings['shapeMode']; label: string }[] = [
  { value: 'released', label: 'When released' },
  { value: 'live', label: 'While dragging' },
];

// Shape families for Settings > Shapes; each tile has a Rotate button for its quarter turns.
const SHAPE_LIST: { value: Exclude<ShapeChoice, 'auto'>; label: string }[] = [
  { value: 'diamond', label: 'Diamond' },
  { value: 'diamondWide', label: 'Wide diamond' },
  { value: 'block', label: 'Block' },
  { value: 'line', label: 'Line' },
  { value: 'corner', label: 'Full corner' },
  { value: 'l', label: 'L' },
  { value: 'j', label: 'J' },
  { value: 'tetris', label: 'Tetris' },
];

/**
 * Settings > Shapes: a tile with a picture and name for each shape. Tapping a tile picks the
 * shape; its Rotate button turns it a quarter turn (on Automatic: switches Normal/Alternate).
 */
function ShapesTab({ s }: { s: Settings }) {
  const n = Math.min(6, Math.max(3, toolCount(s)));
  const rotate = (value: ShapeChoice) => {
    if (value === 'auto') updateSettings({ shapeChoice: 'auto', autoAlt: s.shapeChoice === 'auto' ? !s.autoAlt : s.autoAlt });
    else if (s.shapeChoice !== value) updateSettings({ shapeChoice: value, shapeTurn: 1 });
    else updateSettings({ shapeTurn: (s.shapeTurn + 1) % 4 });
  };
  const tile = (value: ShapeChoice, label: string) => {
    const on = s.shapeChoice === value;
    const pic = value === 'auto' ? null : SHAPE_PICTURES[`${value}_${on ? s.shapeTurn : 0}_${n}`];
    return (
      <Pressable
        key={value}
        style={[styles.tile, on && styles.tileOn]}
        onPress={() => updateSettings(value === s.shapeChoice ? {} : { shapeChoice: value, shapeTurn: 0 })}>
        <View style={styles.tilePic}>
          {pic ? (
            <Image source={{ uri: pic.uri }} style={{ width: pic.w, height: pic.h, maxWidth: 160, maxHeight: 130 }} resizeMode="contain" />
          ) : (
            <Text style={styles.autoPic}>
              Changes{'\n'}near edges{'\n\n'}
              {s.autoAlt ? 'Alternate' : 'Normal'}
            </Text>
          )}
        </View>
        <View style={styles.tileRow}>
          <Text style={styles.tileText}>{label}</Text>
          <Pressable style={styles.rotateBtn} onPress={() => rotate(value)}>
            <Text style={styles.rotateText}>{value === 'auto' ? 'Switch' : 'Rotate'}</Text>
          </Pressable>
        </View>
      </Pressable>
    );
  };
  return (
    <View>
      <Text style={styles.tabHint}>
        Pick the toolbar's shape, and tap Rotate to turn it. The shaded circle is the Pen. Pictures
        show your {toolCount(s)} buttons{toolCount(s) > 4 ? ' (custom buttons sit where you placed them)' : ''}.
      </Text>
      <Text style={styles.tabHint}>
        Automatic changes the shape near the screen's edges. Normal: a diamond in the middle, a row or
        column along an edge, a Full corner in a corner. Alternate (tap Switch): a wide diamond in the
        middle, Tetris along an edge, and an L or J in a corner with its long arm along the longer
        screen edge.
      </Text>
      <View style={styles.tiles}>
        {tile('auto', 'Automatic')}
        {SHAPE_LIST.map(o => tile(o.value, o.label))}
      </View>
      {s.shapeChoice === 'auto' ? (
        <Choice
          label="Automatic shape changes"
          hint="When released: it changes once you let go. While dragging: it changes as you move."
          options={SHAPE_MODES}
          value={s.shapeMode}
          onChange={v => updateSettings({ shapeMode: v })}
        />
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------ custom buttons

const CUSTOM_ACTIONS: { value: CustomAction; label: string }[] = [
  { value: 'pen', label: 'A pen' },
  { value: 'eraser', label: 'An eraser' },
  { value: 'favorite', label: 'Favorite slot' },
  { value: 'prevPage', label: 'Previous page' },
  { value: 'nextPage', label: 'Next page' },
  { value: 'firstPage', label: 'First page' },
  { value: 'lastPage', label: 'Last page' },
  { value: 'addPage', label: 'Add page (test)' },
  { value: 'star', label: 'Star mark (test)' },
  { value: 'save', label: 'Save note' },
  { value: 'rotate', label: 'Rotate toolbar' },
];

const CUSTOM_POSITIONS: { value: CustomButton['position']; label: string }[] = [
  { value: 'afterPen', label: 'After Pen' },
  { value: 'afterLasso', label: 'After Lasso' },
  { value: 'afterEraser', label: 'After Eraser' },
  { value: 'end', label: 'At the end' },
];

/** One custom button's settings: on/off, what it does, its pen/eraser/slot, and its position. */
function CustomEditor({ s, index }: { s: Settings; index: number }) {
  const c = s.customButtons[index];
  const set = (patch: Partial<CustomButton>) => {
    const list = s.customButtons.map((b, i) => (i === index ? { ...b, ...patch } : b));
    updateSettings({ customButtons: list });
  };
  const p = c.pen ?? defaultPen();
  const sizes = sizesFor(p.type);
  return (
    <View>
      <Toggle
        label={`Custom button ${index + 1}`}
        hint="An extra toolbar button you set up below. Pens, erasers and favorites select that tool; the others act at once."
        value={c.enabled}
        onChange={v => set({ enabled: v })}
      />
      {c.enabled ? (
        <>
          <ChoiceGrid label="Does" options={CUSTOM_ACTIONS} value={c.action} onChange={v => set({ action: v })} />
          {c.action === 'pen' ? (
            <>
              <ChoiceGrid
                label="Pen type"
                options={PEN_TYPES.map(t => ({ value: String(t.type), label: t.label }))}
                value={String(p.type)}
                onChange={v => {
                  const type = Number(v);
                  set({ pen: { ...p, type, width: snapWidth(type, p.width) } });
                }}
              />
              {sizes.length > 1 ? (
                <ChoiceGrid
                  label="Size"
                  options={sizes.map(z => ({ value: String(z.width), label: z.label }))}
                  value={String(snapWidth(p.type, p.width))}
                  onChange={v => set({ pen: { ...p, width: Number(v) } })}
                />
              ) : null}
              <ChoiceGrid
                label="Color"
                options={COLORS.map(k => ({ value: String(k.color), label: k.label }))}
                value={String(p.color)}
                onChange={v => set({ pen: { ...p, color: Number(v) } })}
              />
            </>
          ) : null}
          {c.action === 'eraser' ? (
            <Choice
              label="Eraser"
              options={[
                { value: 'spot' as const, label: 'Spot' },
                { value: 'stroke' as const, label: 'Stroke' },
                { value: 'region' as const, label: 'Region' },
              ]}
              value={c.eraser}
              onChange={v => set({ eraser: v })}
            />
          ) : null}
          {c.action === 'favorite' ? (
            <Choice
              label="Favorite slot"
              hint="Uses whichever pen is saved in that slot of the pen panel's favorites."
              options={[0, 1, 2, 3, 4].map(i => ({ value: String(i), label: String(i + 1) }))}
              value={String(c.slot)}
              onChange={v => set({ slot: Number(v) })}
            />
          ) : null}
          {c.action === 'rotate' ? (
            <Text style={styles.tabHint}>
              Each tap turns a fixed shape a quarter turn. With Automatic shapes it switches between
              Normal and Alternate. Either way it's remembered, as in the Shapes tab.
            </Text>
          ) : null}
          <ChoiceGrid label="Position on the toolbar" options={CUSTOM_POSITIONS} value={c.position} onChange={v => set({ position: v })} />
        </>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------ undo/redo capture (temporary)

function UndoCapture() {
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ lines: number; saved: string; matches: string[] } | null>(null);
  useEffect(() => {
    Toolbar.isCapturing().then(setRunning, () => {});
  }, []);
  const start = () => {
    setResult(null);
    Toolbar.startCapture();
    setRunning(true);
  };
  const stop = async () => {
    setBusy(true);
    try {
      setResult(await Toolbar.stopCapture());
    } catch (e) {
      setResult({ lines: 0, saved: `capture failed: ${String(e)}`, matches: [] });
    }
    setRunning(false);
    setBusy(false);
  };
  return (
    <View>
      <Text style={styles.diagTitle}>Undo/redo capture (test)</Text>
      <Text style={styles.diag}>
        Only records the system log; it sends nothing to NOTE. 1. Tap Start, then Done. 2. In a note, write a
        few strokes, swipe undo on the side bar, wait 3 seconds, swipe redo; do that twice. 3. Come back here
        and tap Stop. Upload the saved file.
      </Text>
      <View style={styles.capRow}>
        <Pressable style={[styles.segBtn, running && styles.segOn]} disabled={busy} onPress={running ? stop : start}>
          <Text style={[styles.segText, running && styles.segTextOn]}>
            {busy ? 'Reading the log…' : running ? 'Stop capture' : 'Start capture'}
          </Text>
        </Pressable>
        {running ? <Text style={styles.diag}>Recording…</Text> : null}
      </View>
      {result ? (
        <View>
          <Text style={styles.diag}>
            {result.lines} lines recorded. Saved: {result.saved}
          </Text>
          {result.matches.map((l, i) => (
            <Text key={i} style={styles.capLine}>
              {l}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A label and hint above a wrapping set of choice buttons (for long lists). */
function ChoiceGrid<T extends string>({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={styles.rowBlock}>
      <Text style={styles.label}>{label}</Text>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      <View style={styles.grid}>
        {options.map(o => (
          <Pressable key={o.value} style={[styles.gridBtn, value === o.value && styles.segOn]} onPress={() => onChange(o.value)}>
            <Text style={[styles.segText, value === o.value && styles.segTextOn]}>{o.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const DEFAULT_ERASERS: { value: Settings['defaultEraser']; label: string }[] = [
  { value: 'last', label: 'Last used' },
  { value: 'spot', label: 'Spot' },
  { value: 'stroke', label: 'Stroke' },
  { value: 'region', label: 'Region' },
];

const MOVE_MODES: { value: Settings['moveMode']; label: string }[] = [
  { value: 'drag', label: 'Drag' },
  { value: 'longPress', label: 'Long press' },
  { value: 'locked', label: 'Locked' },
];

const ERASE_ALL_MODES: { value: 'undoable' | 'direct'; label: string }[] = [
  { value: 'undoable', label: 'Undoable' },
  { value: 'direct', label: 'Direct' },
];

const SIZES: { value: SizeLevel; label: string }[] = [
  { value: 0, label: 'Small' },
  { value: 1, label: 'Medium' },
  { value: 2, label: 'Large' },
];

/** The plugin's screen: Settings, or a short permission request when opened just for that. */
export default function App(): React.JSX.Element {
  const [asking, setAsking] = useState(() => takePermissionAsk());
  useEffect(
    () =>
      onPermissionAsk(() => {
        if (takePermissionAsk()) setAsking(true);
      }),
    [],
  );
  return asking ? <PermissionScreen onDone={() => setAsking(false)} /> : <SettingsScreen />;
}

function PermissionScreen({ onDone }: { onDone: () => void }): React.JSX.Element {
  useEffect(() => {
    let live = true;
    (async () => {
      setSettingsOpen(true); // closing then counts as NOTE refreshing, so the toolbar keeps its tool
      await askMissingPermissions();
      if (!live) return;
      permissionAskDone();
      onDone();
      setSettingsOpen(false);
      PluginManager.closePluginView();
    })();
    return () => {
      live = false;
    };
  }, [onDone]);
  return (
    <View style={styles.root}>
      <View style={styles.titleBar}>
        <Text style={styles.title}>Floating Toolbar</Text>
      </View>
      <Text style={styles.permText}>
        The toolbar needs to read and change files for Select All, Erase All and the Region Eraser. Please allow
        both when asked. This screen closes by itself.
      </Text>
    </View>
  );
}

function SettingsScreen(): React.JSX.Element {
  const s = useSettings();
  const [visible, setVisible] = useState(isShown());
  const [uninstallNote, setUninstallNote] = useState('');
  const [hover, setHover] = useState<{ events: number; near: boolean; fast?: string } | null>(null);
  const [tab, setTab] = useState<'settings' | 'shapes'>('settings');
  useEffect(() => {
    Toolbar.hoverStats().then(setHover, () => {});
  }, []);
  // Tell the toolbar this screen is open, so its gear button closes it.
  useEffect(() => {
    setSettingsOpen(true);
    return () => setSettingsOpen(false);
  }, []);

  return (
    <View style={styles.root}>
      <View style={styles.titleBar}>
        <Text style={styles.title}>Floating Toolbar</Text>
        <Pressable
          style={styles.close}
          onPress={() => {
            setSettingsOpen(false);
            PluginManager.closePluginView();
          }}>
          <Text style={styles.closeText}>Done</Text>
        </Pressable>
      </View>
      <View style={styles.tabBar}>
        {(['settings', 'shapes'] as const).map(t => (
          <Pressable key={t} style={[styles.tabBtn, tab === t && styles.tabOn]} onPress={() => setTab(t)}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>{t === 'settings' ? 'Settings' : 'Shapes'}</Text>
          </Pressable>
        ))}
      </View>
      {tab === 'shapes' ? (
        <ScrollView>
          <ShapesTab s={s} />
        </ScrollView>
      ) : (
      <ScrollView>
        <Section title="Toolbar" />
        <Toggle
          label="Toolbar on"
          value={visible}
          onChange={v => {
            setShown(v);
            setVisible(v);
          }}
        />
        <Choice label="Toolbar size" options={SIZES} value={s.size} onChange={v => updateSettings({ size: v })} />
        <Toggle
          label="Show toolbar at startup"
          hint="Appears in notes after the tablet starts, without opening the plugin."
          value={s.showAtStartup}
          onChange={v => updateSettings({ showAtStartup: v })}
        />
        <Toggle
          label="Three-finger double tap"
          hint="Double tap with exactly three fingers anywhere to turn the toolbar on or off."
          value={s.threeFingerToggle}
          onChange={v => updateSettings({ threeFingerToggle: v })}
        />
        <Toggle
          label="Four-finger double tap"
          hint="Double tap with exactly four fingers anywhere to turn the toolbar on or off. Turn on either or both, so they don't clash with taps other plugins use."
          value={s.fourFingerToggle}
          onChange={v => updateSettings({ fourFingerToggle: v })}
        />

        <Section title="Moving" />
        <Choice
          label="Moving the toolbar"
          hint="Drag: move it with a finger right away. Long press: hold a finger on it for half a second first. Locked: it stays put. The pen never moves it."
          options={MOVE_MODES}
          value={s.moveMode}
          onChange={v => updateSettings({ moveMode: v })}
        />

        <Toggle
          label="Magnet"
          hint="Let go near an edge or corner and the toolbar snaps flush against it. Off: it stays exactly where you drop it."
          value={s.magnet}
          onChange={v => updateSettings({ magnet: v })}
        />

        <Section title="Settings screen" />
        <Toggle
          label="Show Settings button"
          hint="Off: the toolbar becomes a 3-button triangle. Settings stay in the plugin's entry in Supernote's plugin settings."
          value={s.showSettingsButton}
          onChange={v => updateSettings({ showSettingsButton: v })}
        />
        <Toggle
          label="Hold 2 seconds to open Settings"
          hint="Hold a finger still on the toolbar for 2 seconds to open this screen. Moving the finger first drags as usual."
          value={s.holdForSettings}
          onChange={v => updateSettings({ holdForSettings: v })}
        />
        <Toggle
          label="Hide toolbar while Settings is open"
          hint="Off: the toolbar stays on top, and its gear button closes Settings. On: close Settings with Done."
          value={s.hideDuringSettings}
          onChange={v => updateSettings({ hideDuringSettings: v })}
        />

        <Section title="Eraser" />
        <Choice
          label="Default Eraser"
          hint="The eraser the toolbar starts with each time the plugin starts. Last used: the one you picked last."
          options={DEFAULT_ERASERS}
          value={s.defaultEraser}
          onChange={v => updateSettings({ defaultEraser: v })}
        />
        <Choice
          label="Erase All"
          hint={
            'Undoable: selects the page with the lasso and deletes it, so NOTE\'s undo brings it back. The selection shows for a moment, and on pages with pictures or text boxes it can\'t be undone.\n' +
            'Direct: erases at once with no selection showing, but can\'t be undone.'
          }
          options={ERASE_ALL_MODES}
          value={s.eraseAllMode}
          onChange={v => updateSettings({ eraseAllMode: v })}
        />

        <Section title="Custom buttons" />
        <CustomEditor s={s} index={0} />
        <CustomEditor s={s} index={1} />

        <Section title="Plugin" />
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text style={styles.label}>Uninstall plugin</Text>
            <Text style={styles.hint}>
              Hides the toolbar and opens this plugin's page in Supernote Settings. Tap Uninstall there.
            </Text>
            {uninstallNote ? <Text style={styles.hint}>{uninstallNote}</Text> : null}
          </View>
          <Pressable
            style={styles.segBtn}
            onPress={async () => {
              setShown(false);
              setVisible(false);
              try {
                const page = await Toolbar.openPluginPage(PLUGIN_ID);
                if (page === 'detail') {
                  PluginManager.closePluginView();
                } else if (page === 'list' || page === 'settings') {
                  setUninstallNote('Opened Settings. Go to Apps → Plugins → FloatingToolbar → Uninstall.');
                  PluginManager.closePluginView();
                } else {
                  setUninstallNote('Could not open Settings (' + page + '). Use Settings → Apps → Plugins.');
                }
              } catch (e) {
                setUninstallNote('Could not open Settings: ' + String(e));
              }
            }}>
            <Text style={styles.segText}>Uninstall…</Text>
          </Pressable>
        </View>

        <UndoCapture />

        <Text style={styles.diagTitle}>Diagnostics</Text>
        <Text style={styles.diag}>Last tool from NOTE: {getDiagnostics().log}</Text>
        <Text style={styles.diag}>Pen info from SDK: {getDiagnostics().sdk}</Text>
        <Text style={styles.diag}>
          NOTE refreshes undone: {getRefreshDiagnostics().undone} (toolbar's tool in use:{' '}
          {getRefreshDiagnostics().toolbarToolInUse ? 'yes' : 'no'})
        </Text>
        <Text style={styles.diag}>Custom button: {getActionDiagnostics().custom}</Text>
        <Text style={styles.diag}>Select All: {getActionDiagnostics().selectAll}</Text>
        <Text style={styles.diag}>Erase All: {getActionDiagnostics().eraseAll}</Text>
        <Text style={styles.diag}>Read permission: {getActionDiagnostics().permission}</Text>
        <Text style={styles.diag}>Write permission: {getActionDiagnostics().writePermission}</Text>
        <Text style={styles.diag}>
          Pen hover over toolbar: {hover ? `${hover.events} events seen` : 'not read yet'}
        </Text>
        <Text style={styles.diag}>Fast screen mode while dragging: {hover?.fast ?? 'not read yet'}</Text>
        <Text style={styles.footer}>
          Test build 0.5.12. Uses unofficial Supernote system calls; a firmware update may break them.
        </Text>
      </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#fff' },
  titleBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 16,
    borderBottomWidth: 1.5,
    borderColor: '#000',
  },
  title: { fontSize: 26, fontWeight: 'bold', color: '#000' },
  close: { borderWidth: 1.5, borderColor: '#000', borderRadius: 8, paddingHorizontal: 18, paddingVertical: 8 },
  closeText: { fontSize: 20, color: '#000' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderColor: '#bbb',
  },
  rowText: { flex: 1, paddingRight: 16 },
  label: { fontSize: 21, color: '#000' },
  hint: { fontSize: 16, color: '#444', marginTop: 4 },
  switch: { borderWidth: 1.5, borderColor: '#000', borderRadius: 18, width: 76, paddingVertical: 6, alignItems: 'center' },
  switchOn: { backgroundColor: '#000' },
  switchText: { fontSize: 18, color: '#000' },
  switchTextOn: { color: '#fff' },
  segment: { flexDirection: 'row' },
  tabBar: { flexDirection: 'row', borderBottomWidth: 1.5, borderColor: '#000' },
  tabBtn: { flex: 1, alignItems: 'center', paddingVertical: 12 },
  tabOn: { backgroundColor: '#000' },
  tabText: { fontSize: 20, color: '#000' },
  tabTextOn: { color: '#fff', fontWeight: 'bold' },
  tabHint: { fontSize: 16, color: '#444', paddingHorizontal: 24, paddingTop: 16 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 16, paddingVertical: 8 },
  tile: { width: 190, margin: 8, padding: 8, borderWidth: 1.2, borderColor: '#000', borderRadius: 10, alignItems: 'center' },
  tileOn: { borderWidth: 4 },
  tilePic: { height: 140, width: 170, alignItems: 'center', justifyContent: 'center' },
  autoPic: { fontSize: 18, color: '#000', textAlign: 'center' },
  tileText: { fontSize: 16, color: '#000', textAlign: 'center' },
  tileRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', alignSelf: 'stretch', marginTop: 6 },
  rotateBtn: { borderWidth: 1.2, borderColor: '#000', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  rotateText: { fontSize: 14, color: '#000' },
  capLine: { fontSize: 12, color: '#000', paddingHorizontal: 24, paddingTop: 2 },
  capRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 10 },
  rowBlock: { paddingHorizontal: 24, paddingVertical: 18, borderBottomWidth: 1, borderColor: '#bbb' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 10, marginLeft: -8 },
  gridBtn: { borderWidth: 1.5, borderColor: '#000', paddingHorizontal: 14, paddingVertical: 8, marginLeft: 8, marginTop: 8, borderRadius: 8 },
  segBtn: { borderWidth: 1.5, borderColor: '#000', paddingHorizontal: 16, paddingVertical: 8, marginLeft: 8, borderRadius: 8 },
  segOn: { backgroundColor: '#000' },
  segText: { fontSize: 18, color: '#000' },
  segTextOn: { color: '#fff' },
  diagTitle: { fontSize: 18, fontWeight: 'bold', color: '#000', paddingHorizontal: 24, paddingTop: 24 },
  diag: { fontSize: 15, color: '#333', paddingHorizontal: 24, paddingTop: 6 },
  section: { fontSize: 17, fontWeight: 'bold', color: '#000', paddingHorizontal: 24, paddingTop: 22, paddingBottom: 6, borderBottomWidth: 1.5, borderColor: '#000' },
  permText: { fontSize: 20, color: '#000', padding: 24 },
  footer: { fontSize: 15, color: '#555', padding: 24 },
});
