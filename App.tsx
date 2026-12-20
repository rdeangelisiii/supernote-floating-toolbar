// Plugin view: the toolbar's Settings (from the gear button or the plugin's settings entry).
import React, { useEffect, useRef, useState } from 'react';
import { Dimensions, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PluginManager } from 'sn-plugin-lib';
import {
  getSettings,
  subscribeSettings,
  toolCount,
  updateSettings,
  type CaptureTool,
  type CustomAction,
  type CustomButton,
  type Settings,
  type ShapeChoice,
  type SizeLevel,
} from './src/settings';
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
  setTestListener,
  setTestRecording,
  getScreenEventCount,
  takePermissionAsk,
} from './src/controller';
import { onTestEvent, TestPad, Toolbar, type TestLine } from './src/native';
import { magDiag, watchMagDiag } from './src/magwrite';
import { CAPTURE_EVENTS, CAPTURE_TOOL_NAMES, captureLines, captureRule, watchCaptureLines, type CaptureLine } from './src/capture';

const CAPTURE_GROUPS = [...new Set(CAPTURE_EVENTS.map(c => c.group))];
/** Capture's sub-tabs: one per kind of input (each lists its groups), plus the log. */
const CAPTURE_SUBS: { key: string; title: string; groups: string[] }[] = [
  { key: 'button', title: 'Button', groups: CAPTURE_GROUPS.filter(g => g.startsWith('Stylus button')) },
  { key: 'tip', title: 'Pen tip', groups: CAPTURE_GROUPS.filter(g => g.startsWith('Pen tip')) },
  { key: 'eraser', title: 'Eraser', groups: CAPTURE_GROUPS.filter(g => g.startsWith('Eraser')) },
  { key: 'fingers', title: 'Fingers', groups: CAPTURE_GROUPS.filter(g => g.startsWith('Fingers')) },
  { key: 'sidebar', title: 'Side bar', groups: CAPTURE_GROUPS.filter(g => g.startsWith('Side bar')) },
  { key: 'log', title: 'Log', groups: [] },
];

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

/** The Automatic tile's two small pictures: Normal (6-button Diamond) and Alternate (4-button Tetris). */
const AUTO_MINIS = [
  { alt: false, key: 'diamond_0_S12' },
  { alt: true, key: 'tetris_0_S' },
];

/**
 * Which extra buttons a picture shows, as in the picture keys: S Settings, 1 and 2 the custom
 * buttons. Your own setup first; for another number of buttons (preview), missing ones are added
 * or the last ones left out.
 */
function extrasFor(s: Settings, k: number): string {
  const mine = [s.showSettingsButton ? 'S' : '', ...(s.customButtons ?? []).map((c, i) => (c.enabled ? String(i + 1) : ''))].filter(Boolean);
  const all = [...mine, ...['S', '1', '2'].filter(x => !mine.includes(x))].slice(0, k - 3);
  return ['S', '1', '2'].filter(x => all.includes(x)).join('');
}

/**
 * Settings > Shapes: a tile with a picture and name for each shape. Tapping a tile picks the
 * shape; its Rotate button turns it a quarter turn. Tapping the Automatic tile again switches
 * Normal/Alternate; its Rotate turns the middle shape (and the preview).
 */
// Shapes tiles: 5 across, sized from the width the tile area really has.
const TILES_ACROSS = 5;
const TILE_GAP = 8; // between neighbouring tiles
const TILE_PAD = 6;
const TILES_SIDE = 8;

function ShapesTab({ s }: { s: Settings }) {
  const [areaW, setAreaW] = useState(Dimensions.get('window').width);
  const tileW = Math.max(120, Math.floor((areaW - 2 * TILES_SIDE) / TILES_ACROSS) - TILE_GAP - 1);
  const n = Math.min(6, Math.max(3, toolCount(s)));
  const rotate = (value: ShapeChoice) => {
    if (value === 'auto') updateSettings({ shapeChoice: 'auto', autoTurn: ((s.autoTurn ?? 0) + 1) % 4 });
    else if (s.shapeChoice !== value) updateSettings({ shapeChoice: value, shapeTurn: 1 });
    else updateSettings({ shapeTurn: (s.shapeTurn + 1) % 4 });
  };
  const tile = (value: ShapeChoice, label: string) => {
    const on = s.shapeChoice === value;
    const picW = tileW - 2 * TILE_PAD, picH = Math.round(picW * 0.8);
    const pic = value === 'auto' ? null : SHAPE_PICTURES[`${value}_${on ? s.shapeTurn : 0}_${extrasFor(s, n)}`];
    return (
      <Pressable
        key={value}
        style={[styles.tile, { width: tileW }, on && styles.tileOn]}
        onPress={() =>
          updateSettings(
            value === 'auto'
              ? on
                ? { autoAlt: !s.autoAlt } // the Automatic tile is a switch: Normal / Alternate
                : { shapeChoice: 'auto' }
              : on
                ? {}
                : { shapeChoice: value, shapeTurn: 0 },
          )
        }>
        <View style={[styles.tilePic, { width: picW, height: picH }]}>
          {pic ? (
            <Image source={{ uri: pic.uri }} style={{ width: pic.w, height: pic.h, maxWidth: picW - 8, maxHeight: picH - 8 }} resizeMode="contain" />
          ) : (
            <View style={{ alignItems: 'center' }}>
              <Text style={styles.autoPic}>Morphing</Text>
              <View style={{ flexDirection: 'row', marginTop: 6 }}>
                {AUTO_MINIS.map(m => {
                  const p = SHAPE_PICTURES[m.key];
                  const k = Math.min(1, 56 / p.w, 56 / p.h);
                  return (
                    <View key={m.key} style={[styles.autoMini, s.autoAlt === m.alt && styles.autoMiniOn]}>
                      <Image source={{ uri: p.uri }} style={{ width: p.w * k, height: p.h * k }} resizeMode="contain" />
                    </View>
                  );
                })}
              </View>
            </View>
          )}
        </View>
        <Text style={styles.tileText}>{label}</Text>
        <Pressable style={styles.rotateBtn} onPress={() => rotate(value)}>
          <Text style={styles.rotateText}>Rotate</Text>
        </Pressable>
      </Pressable>
    );
  };
  return (
    <View>
      <Text style={styles.tabHint}>
        Pick the toolbar's shape, and tap Rotate to turn it. P Pen, L Lasso and E Eraser always stay
        together; S is Settings, 1 and 2 your custom buttons. Pictures show your {toolCount(s)} buttons.
      </Text>
      <Text style={styles.tabHint}>
        Automatic changes the shape near the screen's edges. Normal: a Diamond in the middle, a row or
        column along an edge, a Full corner in a corner. Alternate (tap the Automatic tile again): a wide diamond in the
        middle, Tetris along an edge, and an L or J in a corner with its long arm along the longer
        screen edge. Rotate on the Automatic tile turns the middle shape; along edges and in corners
        the shape always follows the edge, though the preview shows every turn.
      </Text>
      <View style={styles.tiles} onLayout={e => setAreaW(e.nativeEvent.layout.width)}>
        {tile('auto', 'Automatic')}
        {SHAPE_LIST.map(o => tile(o.value, o.label))}
      </View>
      <ShapePreview s={s} />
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

/**
 * Preview under the shape tiles: how the shape looks with 3, 4, 5 and 6 buttons (in its current
 * turn). Automatic: a grid, one row each for the shape it uses in the middle, along an edge and in
 * a corner (Normal or Alternate). The column for your own number of buttons gets a thick border.
 */
function ShapePreview({ s }: { s: Settings }) {
  const n = Math.min(6, Math.max(3, toolCount(s)));
  const at = s.autoTurn ?? 0; // Automatic preview turn
  const rows: { label: string; key: (k: number) => string }[] =
    s.shapeChoice === 'auto'
      ? s.autoAlt
        ? [
            { label: 'Middle', key: k => `diamondWide_${at}_${extrasFor(s, k)}` },
            { label: 'Edge', key: k => `tetris_${at}_${extrasFor(s, k)}` },
            { label: 'Corner', key: k => `l_${at}_${extrasFor(s, k)}` },
          ]
        : [
            { label: 'Middle', key: k => `diamond_${at}_${extrasFor(s, k)}` },
            { label: 'Edge', key: k => `line_${at}_${extrasFor(s, k)}` },
            { label: 'Corner', key: k => `corner_${at}_${extrasFor(s, k)}` },
          ]
      : [{ label: '', key: k => `${s.shapeChoice}_${s.shapeTurn}_${extrasFor(s, k)}` }];
  const auto = s.shapeChoice === 'auto';
  const size = auto ? 110 : 150;
  return (
    <View>
      <Section title={auto ? `Preview: Automatic (${s.autoAlt ? 'Alternate' : 'Normal'})` : 'Preview'} />
      {rows.map(r => (
        <View key={r.label || 'one'} style={styles.previewRow}>
          {auto ? <Text style={styles.previewLabel}>{r.label}</Text> : null}
          {[3, 4, 5, 6].map(k => {
            const pic = SHAPE_PICTURES[r.key(k)];
            return (
              <View key={k} style={[styles.previewCell, k === n && styles.previewCellOn]}>
                <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
                  {pic ? (
                    <Image source={{ uri: pic.uri }} style={{ width: pic.w, height: pic.h, maxWidth: size, maxHeight: size }} resizeMode="contain" />
                  ) : null}
                </View>
                <Text style={styles.previewText}>{k} buttons</Text>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

// ------------------------------------------------------------------ custom buttons

const CUSTOM_ACTIONS: { value: CustomAction | 'off'; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'eraser', label: 'Eraser' },
  { value: 'favorite', label: 'Favorite slot' },
  { value: 'prevPage', label: 'Previous page' },
  { value: 'nextPage', label: 'Next page' },
  { value: 'firstPage', label: 'First page' },
  { value: 'lastPage', label: 'Last page' },
  { value: 'backPage', label: 'Back (previous page you were on)' },
  { value: 'insertPage', label: 'Insert page' },
  { value: 'magwrite', label: 'MagWrite (open/close)' },
  { value: 'rotate', label: 'Rotate toolbar' },
];

/** One custom button's settings: on/off, what it does, and its eraser or favorite slot. */
function CustomEditor({ s, index }: { s: Settings; index: number }) {
  const c = s.customButtons[index];
  const set = (patch: Partial<CustomButton>) => {
    const list = s.customButtons.map((b, i) => (i === index ? { ...b, ...patch } : b));
    updateSettings({ customButtons: list });
  };
  return (
    <View>
      <Dropdown
        label={`Custom button ${index + 1}`}
        hint={`An extra toolbar button. Erasers and favorites select that tool; the others act at once. Custom buttons sit at the far ends of the toolbar${index === 0 ? ' (button 1 on the Pen side when both are on)' : ''}.`}
        options={CUSTOM_ACTIONS}
        value={c.enabled ? c.action : 'off'}
        onChange={v => set(v === 'off' ? { enabled: false } : { enabled: true, action: v })}
      />
      {c.enabled ? (
        <>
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
          {c.action === 'backPage' ? (
            <Text style={styles.tabHint}>
              Switches between this page and the page you were on before it; tap again to go back.
              A page counts once you've stayed on it for about a second. Each note keeps its own.
            </Text>
          ) : null}
          {c.action === 'insertPage' ? (
            <Text style={styles.tabHint}>
              Saves the note, adds a new page after this one (with the same template when it can be
              read) and turns to it.
            </Text>
          ) : null}
          {c.action === 'rotate' ? (
            <Text style={styles.tabHint}>
              Each tap turns a fixed shape a quarter turn. With Automatic shapes: in the middle of the
              screen it turns a quarter turn; along an edge it jumps to the opposite edge; in a corner
              it jumps to the other corner on the same edge. The turn is remembered.
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** A label and hint above a wrapping set of choice buttons (for long lists). */
/**
 * A pull-down menu: a box with the current choice and an arrow. Tapping it opens the list just
 * below (inside the page, which shows reliably on e-ink); tapping a choice picks it and closes it.
 */
function Dropdown<T extends string>({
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
  const [open, setOpen] = useState(false);
  const current = options.find(o => o.value === value)?.label ?? '';
  return (
    <View style={styles.rowBlock}>
      <Text style={styles.label}>{label}</Text>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      <Pressable style={styles.dropBox} onPress={() => setOpen(!open)}>
        <Text style={styles.dropText}>{current}</Text>
        <Text style={styles.dropText}>{open ? '\u25B2' : '\u25BC'}</Text>
      </Pressable>
      {open ? (
        <View style={styles.dropList}>
          {options.map((o, i) => (
            <Pressable
              key={o.value}
              style={[styles.dropItem, i > 0 && styles.dropItemLine, o.value === value && styles.segOn]}
              onPress={() => {
                setOpen(false);
                onChange(o.value);
              }}>
              <Text style={[styles.dropText, o.value === value && styles.segTextOn]}>{o.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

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

/** Scrolling on e-ink: little coasting after the finger lifts, so there are fewer redraws. */
const SCROLL_PROPS = { decelerationRate: 'fast' as const, overScrollMode: 'never' as const };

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

// ------------------------------------------------------------------ Test menu

type TestFocus = 'all' | 'pen' | 'finger' | 'button' | 'proximity';
const TEST_FOCUS: { value: TestFocus; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pen', label: 'Pen' },
  { value: 'finger', label: 'Finger' },
  { value: 'button', label: 'Button' },
  { value: 'proximity', label: 'Proximity' },
];
const TEST_KEEP = 60; // lines kept
const TEST_SHOW = 15; // lines shown

function screenTool(t: any): { word: string; cat: TestLine['cat']; unknown: boolean } {
  if (t === 1) return { word: 'finger', cat: 'finger', unknown: false };
  if (t === 2) return { word: 'pen', cat: 'pen', unknown: false };
  if (t === 4) return { word: 'pen eraser end', cat: 'pen', unknown: false };
  if (t === 3) return { word: 'mouse', cat: 'unknown', unknown: true };
  return { word: `unknown tool ${t}`, cat: 'unknown', unknown: true };
}

/**
 * Settings > Test menu: a pad that reports, in words, what the pen, fingers and stylus button do
 * (TestPadView), plus what the screen-wide plugin listener sees anywhere. Record saves the raw
 * events and the system log to a file in EXPORT, to upload.
 */
function TestTab() {
  const [status, setStatus] = useState('Touch, draw or hover over the pad.');
  const [lines, setLines] = useState<TestLine[]>([]);
  const [focus, setFocus] = useState<TestFocus>('all');
  const [paused, setPaused] = useState(false);
  const [recAt, setRecAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [saved, setSaved] = useState('');
  const pausedRef = useRef(false);
  const screen = useRef({ tool: 0, at: 0, moves: 0, pointers: 0, hoverMoves: 0, hovering: false });

  const add = (ls: TestLine[]) => {
    if (pausedRef.current || ls.length === 0) return;
    setLines(old => {
      const out = [...old];
      for (const l of ls) {
        // The same line again: count it instead of repeating it.
        if (out.length && out[0].text === l.text) out[0] = { ...out[0], t: l.t, count: (out[0].count ?? 1) + 1 };
        else out.unshift(l);
      }
      return out.slice(0, TEST_KEEP);
    });
  };

  useEffect(() => {
    const sub = onTestEvent(e => {
      if (e.status && !pausedRef.current) setStatus(e.status);
      if (e.lines) add(e.lines);
    });
    // The screen-wide listener: summarise each touch and hover, note anything unknown.
    // A recording started earlier keeps going while you're away: show it again.
    Toolbar.testRecordState().then(at => {
      if (at > 0) {
        setRecAt(at);
        setNow(Date.now());
      }
    }, () => {});
    setTestListener((ev: any) => {
      const a = (ev?.action ?? -1) & 0xff;
      const st = screen.current;
      const t = Date.now();
      const tool = screenTool(ev?.toolType);
      const say = (text: string, cat: TestLine['cat'], unknown = false) =>
        add([{ t, text: (unknown ? '? ' : '') + 'Screen-wide: ' + text, cat, unknown }]);
      if (a === 0) {
        Object.assign(st, { tool: ev?.toolType, at: t, moves: 0, pointers: ev?.pointerCount ?? 1 });
        if (tool.unknown) say(`touch began with ${tool.word} (${JSON.stringify(ev).slice(0, 160)})`, 'unknown', true);
      } else if (a === 2) {
        st.moves++;
        st.pointers = Math.max(st.pointers, ev?.pointerCount ?? 1);
      } else if (a === 5 || a === 6) {
        st.pointers = Math.max(st.pointers, ev?.pointerCount ?? 1);
      } else if (a === 1) {
        const tt = screenTool(st.tool);
        const n = st.pointers > 1 ? `, ${st.pointers} fingers` : '';
        say(`${tt.word} touch ended (${((t - st.at) / 1000).toFixed(1)} s, ${st.moves} moves${n})`, tt.cat, tt.unknown);
      } else if (a === 3) {
        say(`${screenTool(st.tool).word} touch cancelled by the system`, screenTool(st.tool).cat);
      } else if (a === 9) {
        st.hovering = true;
        st.hoverMoves = 0;
        say(`${tool.word} hovering near the screen`, 'proximity', tool.unknown);
      } else if (a === 7) {
        if (!st.hovering) {
          st.hovering = true;
          st.hoverMoves = 0;
          say(`${tool.word} hovering near the screen`, 'proximity', tool.unknown);
        }
        st.hoverMoves++;
      } else if (a === 10) {
        st.hovering = false;
        say(`hover ended (${st.hoverMoves} hover moves)`, 'proximity');
      } else {
        say(`unknown action ${ev?.action} (${JSON.stringify(ev).slice(0, 160)})`, 'unknown', true);
      }
    });
    return () => {
      // Leaving the tab doesn't stop a recording: it runs on in NOTE until you come back to Stop.
      sub.remove();
      setTestListener(null);
    };
  }, []);

  // The recording timer (only while recording).
  useEffect(() => {
    if (recAt === null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [recAt]);

  const record = async () => {
    if (recAt === null) {
      setSaved('');
      Toolbar.testRecordStart();
      setTestRecording(true);
      setRecAt(Date.now());
      setNow(Date.now());
    } else {
      setTestRecording(false);
      setRecAt(null);
      setSaved('Saving…');
      try {
        setSaved('Saved: ' + (await Toolbar.testRecordStop()));
      } catch (e) {
        setSaved('Not saved: ' + String(e));
      }
    }
  };

  const shown = lines.filter(l => focus === 'all' || l.unknown || l.cat === focus).slice(0, TEST_SHOW);
  const padH = Math.round(Dimensions.get('window').height * 0.34);
  const btn = (label: string, on: boolean, onPress: () => void) => (
    <Pressable key={label} style={[styles.testBtn, on && styles.testBtnOn]} onPress={onPress}>
      <Text style={[styles.testBtnText, on && styles.testBtnTextOn]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ flex: 1 }}>
      <View style={styles.testRow}>
        {btn(recAt === null ? 'Record' : 'Stop', recAt !== null, record)}
        {btn(paused ? 'Resume' : 'Pause', paused, () => {
          pausedRef.current = !paused;
          setPaused(!paused);
        })}
        {btn('Clear', false, () => {
          setLines([]);
          Toolbar.testPadClear();
        })}
      </View>
      {recAt !== null ? (
        <Text style={styles.testNote}>
          Recording… {Math.floor((now - recAt) / 1000)} s. It keeps going if you leave Settings and write in a
          note; come back here and tap Stop to save the file.
        </Text>
      ) : saved ? (
        <Text style={styles.testNote}>{saved}</Text>
      ) : null}
      <TestPad style={{ height: padH, marginHorizontal: 16, marginTop: 8 }} />
      <Text style={styles.testStatus}>{status}</Text>
      <Text style={styles.testNote}>Screen-wide listener: {getScreenEventCount()} events received since the plugin started.</Text>
      <View style={styles.testRow}>{TEST_FOCUS.map(f => btn(f.label, focus === f.value, () => setFocus(f.value)))}</View>
      <ScrollView {...SCROLL_PROPS} style={{ flex: 1 }}>
        {shown.length === 0 ? (
          <Text style={styles.testLine}>Nothing yet. Lines marked ? are events the plugin can't name.</Text>
        ) : (
          shown.map((l, i) => (
            <Text key={`${l.t}-${i}`} style={[styles.testLine, l.unknown && styles.testUnknown]}>
              {new Date(l.t).toTimeString().slice(0, 8)}  {l.text}
              {l.count && l.count > 1 ? `  (×${l.count})` : ''}
            </Text>
          ))
        )}
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------ Capture (test bed)

const CAPTURE_TOOLS: { value: CaptureTool; label: string }[] = (Object.keys(CAPTURE_TOOL_NAMES) as CaptureTool[]).map(v => ({
  value: v,
  label: CAPTURE_TOOL_NAMES[v],
}));

/**
 * Settings > Capture: a test bed for a future, separate plugin. Screen-wide gestures, seen by an
 * input monitor, switch NOTE's tool, whether the toolbar is shown or not (src/capture.ts).
 */
function CaptureTab({ s }: { s: Settings }) {
  const [stats, setStats] = useState('Input monitor: not read yet');
  const [log, setLog] = useState<CaptureLine[]>(captureLines());
  useEffect(() => watchCaptureLines(setLog), []);
  const sub = CAPTURE_SUBS.find(t => t.key === s.captureSub) ?? CAPTURE_SUBS[0];
  useEffect(() => {
    const read = () => Toolbar.captureStats().then(setStats, () => {});
    read();
    const t = setInterval(read, 2000);
    return () => clearInterval(t);
  }, []);
  return (
    <View>
      <Text style={styles.tabHint}>
        Capture is a test bed for a future plugin. While it's on, gestures anywhere on the page switch
        NOTE's tool, whether the toolbar is shown or not. It uses an unofficial Android feature (an
        input monitor); the line below says whether it works on this device.
      </Text>
      <Toggle
        label="Screen-wide capture (experimental)"
        hint="Watches the pen, its button and your fingers across the whole screen while a note is open, without getting in NOTE's way."
        value={!!s.captureOn}
        onChange={v => updateSettings({ captureOn: v })}
      />
      <Text style={styles.diag}>{stats}</Text>
      <View style={styles.subBar}>
        {CAPTURE_SUBS.map((t, i) => (
          <Pressable
            key={t.key}
            style={[styles.subBtn, i > 0 && styles.tabDivider]}
            onPress={() => updateSettings({ captureSub: t.key })}>
            <Text style={[styles.subText, sub.key === t.key && styles.subTextOn]}>{t.title}</Text>
          </Pressable>
        ))}
      </View>
      {sub.key === 'log' ? (
        <>
          <Section title="After a switch" />
          <Toggle
            label="Return to the previous tool when the pen leaves the screen"
            hint="After a gesture switches the tool, taking the pen away from the screen switches back."
            value={!!s.captureReturn}
            onChange={v => updateSettings({ captureReturn: v })}
          />
          <Section title="Capture log" />
          {log.length === 0 ? (
            <Text style={styles.diag}>Nothing yet.</Text>
          ) : (
            log.slice(0, 12).map((l, i) => (
              <Text key={`${l.t}-${i}`} style={styles.diag}>
                {new Date(l.t).toTimeString().slice(0, 8)}  {l.text}
              </Text>
            ))
          )}
        </>
      ) : (
        <>
          <Text style={styles.tabHint}>
            Each input can switch to a tool. "Seen" means Capture has noticed that input on this
            device; "not seen yet" ones may not be detectable here. NOTE still gets every input too, so
            pen taps leave ink and side-bar swipes still do Supernote's own action.
            {sub.key === 'sidebar' ? ' Side-bar touches are named by a first guess: the Log shows what each one looked like.' : ''}
          </Text>
          {sub.groups.map(g => (
            <View key={g}>
              {sub.groups.length > 1 || g !== sub.title ? <Section title={g} /> : null}
              {CAPTURE_EVENTS.filter(c => c.group === g).map(c => {
                const toolbarUses =
                  (c.id === 'f3Double' && s.threeFingerToggle) || (c.id === 'f4Double' && s.fourFingerToggle);
                const seen = (s.captureSeen ?? []).includes(c.id) ? 'seen on this device' : 'not seen yet';
                return (
                  <Dropdown
                    key={c.id}
                    label={c.label}
                    hint={
                      toolbarUses
                        ? 'In use: this gesture shows and hides the toolbar (Settings tab).'
                        : `${c.hint ? c.hint + ' ' : ''}(${seen})`
                    }
                    options={CAPTURE_TOOLS}
                    value={toolbarUses ? 'off' : captureRule(s, c.id)}
                    onChange={v => {
                      if (!toolbarUses) updateSettings({ captureMap: { ...(s.captureMap ?? {}), [c.id]: v } });
                    }}
                  />
                );
              })}
            </View>
          ))}
        </>
      )}
      <View style={{ height: 40 }} />
    </View>
  );
}

const MAG_ZOOMS = [
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2×' },
  { value: '3', label: '3×' },
  { value: '4', label: '4×' },
];
const MAG_SIZES = [
  { value: '0', label: 'Small' },
  { value: '1', label: 'Medium' },
  { value: '2', label: 'Large' },
];

/**
 * Settings > MagWrite: a magnifying box to write small (src/magwrite.ts). A test bed for a
 * future separate plugin.
 */
function MagWriteTab({ s }: { s: Settings }) {
  const [, bump] = useState(0);
  const [stats, setStats] = useState('');
  useEffect(() => watchMagDiag(() => bump(n => n + 1)), []);
  useEffect(() => {
    const read = () => Toolbar.captureStats().then(t => setStats(t.split('\n')[0]), () => {});
    read();
    const t = setInterval(read, 2000);
    return () => clearInterval(t);
  }, []);
  return (
    <View>
      <Text style={styles.tabHint}>
        MagWrite opens a box that shows the page under it enlarged. Write in the box and your writing
        is added to the page at normal size, so you can fit tiny, neat writing into a small space.
        Erase in the box with the pen's eraser end, or with the eraser button on the box's bar (hold
        it to switch between the stroke and region eraser). Works in notes.
      </Text>
      <Toggle
        label="MagWrite"
        hint="Turns on the gestures below and the MagWrite custom button (choose it for a custom button in the Settings tab)."
        value={!!s.magOn}
        onChange={v => updateSettings({ magOn: v })}
      />
      <Section title="Open and close" />
      <Toggle
        label="Three fingers"
        hint="Spread three fingers apart to open the box there; pinch them together to close it."
        value={s.magThree !== false}
        onChange={v => updateSettings({ magThree: v })}
      />
      <Toggle
        label="Two fingers"
        hint="The same with two fingers. Off at first: NOTE may use two-finger pinches itself."
        value={!!s.magTwo}
        onChange={v => updateSettings({ magTwo: v })}
      />
      <Text style={styles.tabHint}>
        The gestures need Capture's input monitor. The ✕ on the box and the MagWrite custom button
        always work.
      </Text>
      <Text style={styles.diag}>{stats}</Text>
      <Section title="The box" />
      <Dropdown
        label="Zoom"
        hint="Change it on the box with − and +; the last one is remembered."
        options={MAG_ZOOMS}
        value={String(s.magZoom ?? 2)}
        onChange={v => updateSettings({ magZoom: Number(v) })}
      />
      <Dropdown
        label="Box size"
        options={MAG_SIZES}
        value={String(s.magSize ?? 1)}
        onChange={v => updateSettings({ magSize: Number(v) as 0 | 1 | 2 })}
      />
      <Toggle
        label="Region eraser in the box"
        hint="Off: the stroke eraser (removes any stroke it touches). On: draw a loop to remove what's inside it."
        value={!!s.magRegion}
        onChange={v => updateSettings({ magRegion: v })}
      />
      <Section title="For testing" />
      <Text style={styles.diag}>Opened: {magDiag.open}</Text>
      <Text style={styles.diag}>Stroke format: {magDiag.points}</Text>
      <Text style={styles.diag}>Writing: {magDiag.write}</Text>
      <Text style={styles.diag}>Erasing: {magDiag.erase}</Text>
      <Text style={styles.diag}>Last gesture: {magDiag.gesture}</Text>
      <View style={{ height: 40 }} />
    </View>
  );
}

function SettingsScreen(): React.JSX.Element {
  const s = useSettings();
  const [visible, setVisible] = useState(isShown());
  const [uninstallNote, setUninstallNote] = useState('');
  const [hover, setHover] = useState<{ events: number; near: boolean; fast?: string } | null>(null);
  const [tab, setTab] = useState<'settings' | 'shapes' | 'tests' | 'capture' | 'magwrite'>('settings');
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
        {(['settings', 'shapes', 'tests', 'capture', 'magwrite'] as const).map((t, i) => (
          <Pressable key={t} style={[styles.tabBtn, i > 0 && styles.tabDivider, tab === t && styles.tabOn]} onPress={() => setTab(t)}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>
              {t === 'settings' ? 'Settings' : t === 'shapes' ? 'Shapes' : t === 'tests' ? 'Test menu' : t === 'capture' ? 'Capture' : 'MagWrite'}
            </Text>
          </Pressable>
        ))}
      </View>
      {tab === 'tests' ? (
        <TestTab />
      ) : tab === 'capture' ? (
        <ScrollView {...SCROLL_PROPS}>
          <CaptureTab s={s} />
        </ScrollView>
      ) : tab === 'magwrite' ? (
        <ScrollView {...SCROLL_PROPS}>
          <MagWriteTab s={s} />
        </ScrollView>
      ) : tab === 'shapes' ? (
        <ScrollView {...SCROLL_PROPS}>
          <ShapesTab s={s} />
        </ScrollView>
      ) : (
      <ScrollView {...SCROLL_PROPS}>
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

        <Section title="Toolbar at the top of the screen" />
        <Text style={styles.tabHint}>
          Supernote opens its pull-down menu when a swipe starts at the very top of the screen, so a
          quick drag on a toolbar touching the top edge can open it. These two options make that
          less likely, and only matter while the toolbar is at the top; the drag tab is the most
          reliable. Turn on either one, both, or neither. With both off you can still move the
          toolbar from the top without opening the menu: press and hold it for a moment, then drag
          slowly.
        </Text>
        <Toggle
          label="Space at the top"
          hint="Keeps a small space between the toolbar and the top edge of the screen. This makes a drag on the toolbar less likely to open Supernote's pull-down menu, but it can still occur if swiping from too close to the edge."
          value={s.topGap}
          onChange={v => updateSettings({ topGap: v })}
        />
        <Toggle
          label="Drag tab at the top"
          hint="While the toolbar sits at the top, a small tab with a four-way arrow hangs under it: under its middle along the top edge, under its lowest button in a top corner. Drag the tab to move the toolbar, quickly or slowly. The tab goes away once the toolbar is moved down. Honestly, this is mostly a visual reminder of where to drag the toolbar from the top. The only difference: with Long press moving, dragging the tab skips the hold."
          value={s.dragTab}
          onChange={v => updateSettings({ dragTab: v })}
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
          Test build 0.5.27. Uses unofficial Supernote system calls; a firmware update may break them.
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
  tabDivider: { borderLeftWidth: 1, borderColor: '#8c8c8c' },
  subBar: { flexDirection: 'row', marginTop: 12, marginHorizontal: 12, borderBottomWidth: 1, borderColor: '#8c8c8c' },
  subBtn: { flex: 1, alignItems: 'center', paddingVertical: 8 },
  subText: { fontSize: 16, color: '#000' },
  subTextOn: { fontWeight: 'bold', textDecorationLine: 'underline' },
  tabOn: { backgroundColor: '#000' },
  tabText: { fontSize: 20, color: '#000' },
  tabTextOn: { color: '#fff', fontWeight: 'bold' },
  tabHint: { fontSize: 16, color: '#444', paddingHorizontal: 24, paddingTop: 16 },
  testRow: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingTop: 8 },
  testBtn: { borderWidth: 1.5, borderColor: '#000', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8, margin: 4 },
  testBtnOn: { backgroundColor: '#000' },
  testBtnText: { fontSize: 16, color: '#000' },
  testBtnTextOn: { color: '#fff' },
  testNote: { fontSize: 15, color: '#000', paddingHorizontal: 20, paddingTop: 4 },
  testStatus: { fontSize: 15, color: '#000', fontWeight: 'bold', paddingHorizontal: 20, paddingTop: 8 },
  testLine: { fontSize: 14, color: '#222', paddingHorizontal: 20, paddingVertical: 3 },
  testUnknown: { fontStyle: 'italic', color: '#000' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: TILES_SIDE, paddingVertical: 8 },
  tile: { margin: TILE_GAP / 2, padding: TILE_PAD, borderWidth: 1.2, borderColor: '#000', borderRadius: 10, alignItems: 'center' },
  tileOn: { borderWidth: 4 },
  tilePic: { alignItems: 'center', justifyContent: 'center' },
  autoPic: { fontSize: 18, color: '#000', textAlign: 'center' },
  autoMini: { width: 64, height: 64, margin: 3, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#d0d0d0', borderRadius: 6 },
  autoMiniOn: { borderWidth: 2, borderColor: '#000' },
  tileText: { fontSize: 16, color: '#000', textAlign: 'center', marginTop: 6 },
  rotateBtn: { position: 'absolute', top: 6, right: 6, backgroundColor: '#fff', borderWidth: 1.2, borderColor: '#000', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  rotateText: { fontSize: 14, color: '#000' },
  rowBlock: { paddingHorizontal: 24, paddingVertical: 18, borderBottomWidth: 1, borderColor: '#bbb' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 10, marginLeft: -8 },
  gridBtn: { borderWidth: 1.5, borderColor: '#000', paddingHorizontal: 14, paddingVertical: 8, marginLeft: 8, marginTop: 8, borderRadius: 8 },
  segBtn: { borderWidth: 1.5, borderColor: '#000', paddingHorizontal: 16, paddingVertical: 8, marginLeft: 8, borderRadius: 8 },
  segOn: { backgroundColor: '#000' },
  segText: { fontSize: 18, color: '#000' },
  segTextOn: { color: '#fff' },
  dropBox: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderWidth: 1.5, borderColor: '#000', borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10, marginTop: 10, maxWidth: 420 },
  dropList: { borderWidth: 1.5, borderColor: '#000', borderRadius: 8, marginTop: 4, maxWidth: 420, overflow: 'hidden' },
  dropItem: { paddingHorizontal: 16, paddingVertical: 12 },
  dropItemLine: { borderTopWidth: 1, borderColor: '#999' },
  dropText: { fontSize: 19, color: '#000' },
  previewRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  previewLabel: { width: 80, fontSize: 16, color: '#000', paddingLeft: 8 },
  previewText: { fontSize: 14, color: '#000', marginTop: 4 },
  previewCell: { margin: 8, padding: 8, borderWidth: 1, borderColor: '#999', borderRadius: 8, alignItems: 'center' },
  previewCellOn: { borderWidth: 3, borderColor: '#000' },
  diagTitle: { fontSize: 18, fontWeight: 'bold', color: '#000', paddingHorizontal: 24, paddingTop: 24 },
  diag: { fontSize: 15, color: '#333', paddingHorizontal: 24, paddingTop: 6 },
  section: { fontSize: 17, fontWeight: 'bold', color: '#000', paddingHorizontal: 24, paddingTop: 22, paddingBottom: 6, borderBottomWidth: 1.5, borderColor: '#000' },
  permText: { fontSize: 20, color: '#000', padding: 24 },
  footer: { fontSize: 15, color: '#555', padding: 24 },
});
