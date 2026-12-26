// Plugin view: the toolbar's Settings (from the gear button or the plugin's settings entry).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Dimensions, Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { PluginManager, RattaFileSelector } from 'sn-plugin-lib';
import { defaultFree, FREE_IDS, placeFree, sameFree, shiftFree, snapFree, type FreeLayout, type XY } from './src/freeform';
import {
  activeIds,
  freeLayoutOf,
  getSettings,
  subscribeSettings,
  toolCount,
  toolsOn,
  updateSettings,
  userLayoutOf,
  USER_IDS,
  type CaptureTool,
  type CustomAction,
  type CustomButton,
  type QuickAction,
  type QuickRule,
  type QuickSymbol,
  type Settings,
  type ShapeChoice,
  type SizeLevel,
} from './src/settings';
import { SHAPE_PICTURES } from './src/shapePictures';
import { shapeSpots } from './src/shapelayout';
import {
  askMissingPermissions,
  getActionDiagnostics,
  getDiagnostics,
  getRefreshDiagnostics,
  isShown,
  onPermissionAsk,
  permissionAskDone,
  setSettingsOpen,
  followTab,
  takeFirstTab,
  type SettingsTab,
  setShown,
  setTestListener,
  setTestRecording,
  getScreenEventCount,
  takePermissionAsk,
  stickerTest,
} from './src/controller';
import { onQuickPad, onTestEvent, QuickPad, TestPad, Toolbar, type TestLine } from './src/native';
import { tooAlike, tooSmall, uneven, compact, oneDirection, withArrows, type Drawing } from './src/quickmatch';
import { isTool, MAX_SYMBOLS, QUICK_ACTIONS, QUICK_TIMES, quickDiag, quickOnToolbar, quickTapOn, readQuick, ruleWords, TAP_WORDS } from './src/quicktap';
import { waitDiag } from './src/notewait';
import { layerDiag } from './src/layers';
import { magDiag } from './src/magwrite';
import { cancelInsert, insertScreenOn, onInsertScreen } from './src/insertscreen';
import { DP_PER_MM, joinTaps, TAPS, type Tap, CAPTURE_EVENTS, CAPTURE_SECTIONS, CAPTURE_TOOL_NAMES, captureLines, captureRule, setAllQuick, experimentalOn, sectionOn, toolbarUses, inSection, isQuick, watchCaptureLines, type CaptureLine } from './src/capture';

const CAPTURE_GROUPS = [...new Set(CAPTURE_EVENTS.map(c => c.group))];
/** The Shortcuts tab's sub-tabs: its sections (each lists its groups), plus the log. */
const CAPTURE_SUBS: { key: string; title: string; groups: string[] }[] = [
  ...CAPTURE_SECTIONS.map(t => ({ key: t.key, title: t.title, groups: CAPTURE_GROUPS.filter(g => inSection(t, g)) })),
  { key: 'log', title: 'Log', groups: [] },
];

// Must match pluginID in PluginConfig.json.
const PLUGIN_ID = 'ftbar7k2q9xw4m1c';

function useSettings(): Settings {
  const [s, setS] = useState(getSettings());
  useEffect(() => subscribeSettings(setS), []);
  return s;
}

function Toggle({
  label,
  hint,
  value,
  onChange,
  disabled,
  stacked,
  joined,
  sub,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean; // grayed out and can't be changed
  stacked?: boolean; // for a narrow column: the hint goes below, over the whole width
  joined?: boolean; // an option of this one follows: no line between them
  sub?: boolean; // an option of the one above (joined): smaller, set in beside a line
}) {
  const button = (
    <View style={[styles.switch, value && styles.switchOn]}>
      <Text style={[styles.switchText, value && styles.switchTextOn]}>{value ? 'On' : 'Off'}</Text>
    </View>
  );
  if (stacked) {
    return (
      <Pressable style={[styles.rowBlock, disabled && { opacity: 0.4 }]} disabled={disabled} onPress={() => onChange(!value)}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={[styles.label, { flex: 1, paddingRight: 8 }]}>{label}</Text>
          {button}
        </View>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </Pressable>
    );
  }
  if (sub) {
    return (
      <View style={[styles.row, { paddingTop: 0 }]}>
        <Pressable style={styles.subRow} disabled={disabled} onPress={() => onChange(!value)}>
          <View style={[styles.rowText, disabled && { opacity: 0.4 }]}>
            <Text style={[styles.label, { fontSize: 18 }]}>{label}</Text>
            {hint ? <Text style={styles.hint}>{hint}</Text> : null}
          </View>
          <View style={disabled && { opacity: 0.4 }}>{button}</View>
        </Pressable>
      </View>
    );
  }
  return (
    <Pressable style={[styles.row, joined && { borderBottomWidth: 0 }, disabled && { opacity: 0.4 }]} disabled={disabled} onPress={() => onChange(!value)}>
      <View style={styles.rowText}>
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      {button}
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
  disabled,
}: {
  label: string;
  hint?: React.ReactNode;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean; // grayed out and can't be changed
}) {
  return (
    <View style={[styles.row, disabled && { opacity: 0.4 }]}>
      <View style={styles.rowText}>
        <Text style={styles.label}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      <View style={styles.segment}>
        {options.map(o => (
          <Pressable key={String(o.value)} style={[styles.segBtn, value === o.value && styles.segOn]} disabled={disabled} onPress={() => onChange(o.value)}>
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

// Shape families for Settings > Layouts > Shapes; each tile has a Rotate button for its quarter turns.
const SHAPE_LIST: { value: Exclude<ShapeChoice, 'auto'>; label: string }[] = [
  { value: 'diamond', label: 'Diamond' },
  { value: 'diamondWide', label: 'Long diamond' },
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
 * Which extra buttons a picture shows, as in the picture keys: S Settings, then 1, 2 and 3 for the
 * custom buttons in the order they're turned on. Your own setup first; for another number of
 * buttons (preview), Settings and then custom buttons are added, or custom buttons and then
 * Settings left out.
 */
function extrasFor(s: Settings, k: number): string {
  let hasS = !!s.showSettingsButton;
  let c = (s.customButtons ?? []).filter(b => b.enabled).length;
  const want = k - toolsOn(s).length;
  while ((hasS ? 1 : 0) + c > want) {
    if (c > 0) c--;
    else hasS = false;
  }
  while ((hasS ? 1 : 0) + c < want) {
    if (!hasS) hasS = true;
    else c++;
  }
  return (hasS ? 'S' : '') + '123'.slice(0, c);
}

/**
 * Settings > Layouts > Shapes: a tile with a picture and name for each shape. Tapping a tile picks the
 * shape; its Rotate button turns it a quarter turn. Tapping the Automatic tile again switches
 * Normal/Alternate; its Rotate turns the middle shape (and the preview).
 */
// Shapes tiles: 5 across, sized from the width the tile area really has.
const TILES_ACROSS = 5;
const TILE_GAP = 8; // between neighbouring tiles
const TILE_PAD = 6;
const TILES_SIDE = 8;

const LAYOUTS: { value: Settings['layout']; label: string }[] = [
  { value: 'shapes', label: 'Shapes' },
  { value: 'user', label: 'User design' },
  { value: 'free', label: 'Freeform' },
];

/** Settings > Layouts: a sub-tab for each kind of layout; one of them is in use. */
function LayoutsTab({ s }: { s: Settings }) {
  const [sub, setSub] = useState(s.layout); // opens on the one in use
  const [areaW, setAreaW] = useState(Dimensions.get('window').width);
  const tileW = Math.max(120, Math.floor((areaW - 2 * TILES_SIDE) / TILES_ACROSS) - TILE_GAP - 1);
  const inUse = s.layout === sub;
  return (
    <View onLayout={e => setAreaW(e.nativeEvent.layout.width)}>
      <View style={styles.subBar}>
        {LAYOUTS.map((l, i) => (
          <Pressable key={l.value} style={[styles.subBtn, i > 0 && styles.tabDivider]} onPress={() => setSub(l.value)}>
            <Text style={[styles.subText, sub === l.value && styles.subTextOn]}>{l.label}</Text>
          </Pressable>
        ))}
      </View>
      <Toggle
        key={sub}
        label="Use this layout"
        hint={
          inUse
            ? 'The toolbar uses it now. To change that, turn on another one.'
            : `The toolbar uses ${LAYOUTS.find(l => l.value === s.layout)?.label} now. You can look around and change things here first.`
        }
        value={inUse}
        onChange={v => {
          if (v) updateSettings({ layout: sub });
        }}
      />
      {sub === 'shapes' ? <ShapesTab s={s} tileW={tileW} /> : sub === 'user' ? <UserDesignEditor s={s} tileW={tileW} /> : <FreeformEditor s={s} areaW={areaW} tileW={tileW} />}
    </View>
  );
}

function ShapesTab({ s, tileW }: { s: Settings; tileW: number }) {
  const n = toolCount(s);
  const rotate = (value: ShapeChoice) => {
    if (value === 'auto') updateSettings({ shapeChoice: 'auto', autoTurn: ((s.autoTurn ?? 0) + 1) % 4 });
    else if (s.shapeChoice !== value) updateSettings({ shapeChoice: value, shapeTurn: 1 });
    else updateSettings({ shapeTurn: (s.shapeTurn + 1) % 4 });
  };
  const tile = (value: ShapeChoice, label: string) => {
    const on = s.shapeChoice === value;
    const picW = tileW - 2 * TILE_PAD, picH = Math.round(picW * 0.8);
    const key = `${value}_${on ? s.shapeTurn : 0}_${extrasFor(s, n)}`;
    const pic = value === 'auto' || toolsOn(s).length < 3 ? null : SHAPE_PICTURES[key];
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
          ) : value !== 'auto' ? (
            <ShapeDrawing s={s} shape={key} w={picW - 8} h={picH - 8} />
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
        Pick the toolbar's shape, and tap Rotate to turn it. P Pen, L Lasso and E Eraser stay
        together; S is Settings, and 1, 2 and 3 are your custom buttons. The toolbar can have 1 to 7
        buttons, and the pictures show {toolCount(s) === 1 ? 'the 1 you have on' : `the ${toolCount(s)} you have on`}.
      </Text>
      <Text style={styles.tabHint}>
        Automatic changes the shape near the screen's edges. Normal: a Diamond in the middle, a row or
        column along an edge, a Full corner in a corner. Alternate (tap the Automatic tile again): a Long diamond in the
        middle, Tetris along an edge, and an L or J in a corner with its long arm along the longer
        screen edge. Rotate on the Automatic tile turns the middle shape; along edges and in corners
        the shape always follows the edge, though the preview shows every turn.
      </Text>
      <View style={styles.tiles}>
        {tile('auto', 'Automatic')}
        {SHAPE_LIST.map(o => tile(o.value, o.label))}
      </View>
      <ShapePreview s={s} />
      {s.shapeChoice !== 'auto' ? (
        <Toggle
          label="Auto rotate"
          hint="Near an edge, the shape turns so its widest side lies against it; in a corner it turns to fit the corner (an L or J with its long arm along the longer edge). In the middle it keeps the turn you chose with Rotate."
          value={!!s.autoRotate}
          onChange={v => updateSettings({ autoRotate: v })}
        />
      ) : null}
      {s.shapeChoice === 'auto' || s.autoRotate ? (
        <Choice
          label={s.shapeChoice === 'auto' ? 'Automatic shape changes' : 'Auto rotate changes'}
          hint="When released: it changes once you let go. While dragging: it changes as you move."
          options={SHAPE_MODES}
          value={s.shapeMode}
          onChange={v => updateSettings({ shapeMode: v })}
        />
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------ User design
// One arrangement for all 7 buttons (P, L, E, S, 1, 2, 3), in button steps (the distance between
// touching buttons). Buttons that aren't turned on keep their place for when they are.

type Pos = [number, number];

const BTN_FILL: Record<string, string> = { P: '#969696', L: '#cdcdcd', E: '#cdcdcd', S: '#ebebeb' };

/** A small picture of the design with the buttons that are on. */
function UserMini({ s, w, h, turn, layout }: { s: Settings; w: number; h: number; turn: number; layout?: Record<string, Pos> }) {
  const lay = layout ?? userLayoutOf(s);
  const on = activeIds(s);
  const ids = USER_IDS.filter(id => on.has(id));
  let pts = ids.map(id => lay[id]);
  for (let t = 0; t < turn; t++) pts = pts.map(([x, y]) => [-y, x] as Pos);
  return <ButtonsDrawing ids={ids} pts={pts} w={w} h={h} />;
}

/** A small picture of a shape with some of Pen, Lasso and Eraser turned off. shape: a key as in SHAPE_PICTURES. */
function ShapeDrawing({ s, shape, w, h }: { s: Settings; shape: string; w: number; h: number }) {
  const [fam, turn, extras] = shape.split('_');
  const spots = shapeSpots(
    fam as Parameters<typeof shapeSpots>[0],
    Number(turn),
    toolsOn(s).map(t => t[0].toUpperCase()),
    extras.includes('S'),
    extras.replace('S', '').split(''),
  );
  return <ButtonsDrawing ids={spots.map(p => p.id)} pts={spots.map(p => [p.x, p.y] as Pos)} w={w} h={h} />;
}

/** Buttons as lettered circles, fitted into w x h. pts in button steps. */
function ButtonsDrawing({ ids, pts, w, h }: { ids: readonly string[]; pts: Pos[]; w: number; h: number }) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const spanX = Math.max(...xs) - minX + 1, spanY = Math.max(...ys) - minY + 1;
  const u = Math.min(w / spanX, h / spanY, 40);
  return (
    <View style={{ width: spanX * u, height: spanY * u }}>
      {pts.map(([x, y], i) => (
        <View
          key={ids[i]}
          style={[
            styles.udBtn,
            { left: (x - minX) * u + u * 0.04, top: (y - minY) * u + u * 0.04, width: u * 0.92, height: u * 0.92, borderRadius: u * 0.46 },
            { backgroundColor: BTN_FILL[ids[i]] ?? '#fff' },
          ]}>
          <Text style={{ fontSize: Math.max(8, u * 0.4), color: '#000' }}>{ids[i]}</Text>
        </View>
      ))}
    </View>
  );
}

/** The 16 compass directions (every 22.5°), as unit steps. */
const COMPASS: Pos[] = Array.from({ length: 16 }, (_, i) => [Math.cos((i * Math.PI) / 8), Math.sin((i * Math.PI) / 8)] as Pos);
/** The magnet pulls a button into a compass spot once it's this close (in button steps). */
const SNAP = 1 / 3;

/**
 * Where a dragged button may go near `want`. With the magnet it clicks into the nearest of the 16
 * spots touching another button when it's within a third of a step of it; farther away it's
 * free. Never overlapping another button. null: it can't go there.
 */
function placeButton(pts: Pos[], i: number, want: Pos, magnet: boolean, blocked: (p: Pos) => boolean = () => false): Pos | null {
  const others = pts.filter((_, j) => j !== i);
  const free = (p: Pos) => !blocked(p) && others.every(o => Math.hypot(o[0] - p[0], o[1] - p[1]) >= 0.98);
  if (magnet) {
    let best: Pos | null = null;
    let bestD = Infinity;
    for (const o of others) {
      for (const [cx, cy] of COMPASS) {
        const p: Pos = [o[0] + cx, o[1] + cy];
        const d = Math.hypot(p[0] - want[0], p[1] - want[1]);
        if (d < bestD && free(p)) {
          best = p;
          bestD = d;
        }
      }
    }
    if (best && bestD <= SNAP) return best;
  }
  return free(want) ? want : null;
}

const UD_W = 11, UD_H = 7; // the editing area, in button steps
// The two saved-layout cards sit beside the area, on the right, so the whole area is free for buttons.
const CARDS_LEFT = UD_W, CARDS_TOP = UD_H;
/** Whether a button at area position (x, y) (its top-left, in steps) would cover the cards. */
const onCards = (x: number, y: number) => x + 0.96 > CARDS_LEFT && y + 0.96 > CARDS_TOP;
/** The free area's offset that centers a design in it (left of the cards, full height). */
function centerOff(list: Pos[]): Pos {
  const xs = list.map(p => p[0]), ys = list.map(p => p[1]);
  const w = Math.max(...xs) - Math.min(...xs) + 1, h = Math.max(...ys) - Math.min(...ys) + 1;
  // Narrow enough: center left of the cards; else above them, else the whole box.
  if (w <= CARDS_LEFT) return [(CARDS_LEFT - w) / 2 - Math.min(...xs), (UD_H - h) / 2 - Math.min(...ys)];
  if (h <= CARDS_TOP) return [(UD_W - w) / 2 - Math.min(...xs), (CARDS_TOP - h) / 2 - Math.min(...ys)];
  return [(UD_W - w) / 2 - Math.min(...xs), (UD_H - h) / 2 - Math.min(...ys)];
}
const sameLayout = (a: Record<string, Pos> | null | undefined, b: Record<string, Pos>) =>
  !!a && USER_IDS.every(id => a[id] && Math.abs(a[id][0] - b[id][0]) < 1e-3 && Math.abs(a[id][1] - b[id][1]) < 1e-3);

/**
 * Magnet turned on: buttons that nearly touch another (but aren't joined) click into the nearest
 * touching spot. Buttons far from all others stay where they are.
 */
function snapNear(list: Pos[], blocked: (p: Pos) => boolean): Pos[] {
  const out = list.map(p => [p[0], p[1]] as Pos);
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    out.forEach((p, i) => {
      const d = Math.min(...out.filter((_, j) => j !== i).map(o => Math.hypot(o[0] - p[0], o[1] - p[1])));
      if (d <= 1.02 || d > 1.5) return; // already touching, or on its own
      const q = placeButton(out, i, p, true, blocked);
      if (q && (q[0] !== p[0] || q[1] !== p[1]) && Math.hypot(q[0] - p[0], q[1] - p[1]) <= 0.6) {
        out[i] = q;
        moved = true;
      }
    });
    if (!moved) break;
  }
  return out;
}
/**
 * Magnet for a lassoed group: if one of its buttons is within the snap distance of a spot touching
 * a button left behind, the whole group shifts by that much. Otherwise it stays where it was let go.
 */
function snapGroup(list: Pos[], group: number[]): Pos[] {
  const rest = list.filter((_, j) => !group.includes(j));
  let best: Pos | null = null;
  let bestD = Infinity;
  for (const j of group) {
    const p = list[j];
    for (const o of rest) {
      for (const [cx, cy] of COMPASS) {
        const d: Pos = [o[0] + cx - p[0], o[1] + cy - p[1]];
        const len = Math.hypot(d[0], d[1]);
        if (len >= bestD || len > SNAP) continue;
        const moved = list.map((q, k) => (group.includes(k) ? ([q[0] + d[0], q[1] + d[1]] as Pos) : q));
        const ok = group.every(k => rest.every(r => Math.hypot(moved[k][0] - r[0], moved[k][1] - r[1]) >= 0.98));
        if (ok) {
          best = d;
          bestD = len;
        }
      }
    }
  }
  return best ? list.map((q, k) => (group.includes(k) ? ([q[0] + best![0], q[1] + best![1]] as Pos) : q)) : list;
}
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const lineLayout = (): Record<string, Pos> => Object.fromEntries(USER_IDS.map((id, i) => [id, [i, 0] as Pos]));

/**
 * Settings > Layouts > User design: all 7 buttons in one box; drag them with a finger or the pen.
 * Buttons that aren't turned on have an X but can still be placed. Magnet: a button near a spot
 * touching another clicks into it. Move all drags the whole design. Reset puts them in a Line. Rotate
 * turns the design on the note, not in the box (a wide one wouldn't fit it).
 */
function UserDesignEditor({ s, tileW }: { s: Settings; tileW: number }) {
  const [areaW, setAreaW] = useState(600);
  const u = Math.floor(Math.min(areaW / UD_W, 64));
  const [drag, setDrag] = useState<{ i: number; pts: Pos[] } | null>(null);
  const [moveAll, setMoveAll] = useState(false);
  // Lasso: drag a box around buttons to select them; dragging any selected button moves them all.
  const [lassoOn, setLassoOn] = useState(false);
  const [sel, setSel] = useState<number[]>([]);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const lay = userLayoutOf(s);
  const saved: Pos[] = USER_IDS.map(id => lay[id]);
  const pts = drag?.pts ?? saved;
  const on = activeIds(s);
  // Centered when the editor opens, then fixed (it doesn't jump while you arrange the buttons).
  const [off, setOff] = useState<Pos>(() => centerOff(saved));
  const stateRef = useRef({ s, pts, off, u, moveAll, lassoOn, sel });
  stateRef.current = { s, pts, off, u, moveAll, lassoOn, sel };
  const save = (list: Pos[]) => {
    const out: Record<string, [number, number]> = {};
    USER_IDS.forEach((id, i) => {
      out[id] = [round3(list[i][0]), round3(list[i][1])];
    });
    updateSettings({ userLayout: out });
  };
  const clampX = (x: number, o: number) => Math.max(-o, Math.min(UD_W - 1 - o, x));
  const responders = useRef<Record<number, ReturnType<typeof PanResponder.create>>>({}).current;
  const responder = (i: number) => {
    if (!responders[i]) {
      let start: Pos[] = [];
      let last: Pos[] = [];
      responders[i] = PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          const cur = stateRef.current;
          start = cur.pts.map(p => [p[0], p[1]] as Pos);
          last = start;
          setDrag({ i, pts: start });
        },
        onPanResponderMove: (_e, g) => {
          const cur = stateRef.current;
          const [ox, oy] = cur.off;
          let dx = g.dx / cur.u, dy = g.dy / cur.u;
          const blocked = (p: Pos) => onCards(p[0] + ox, p[1] + oy);
          const group = cur.moveAll ? null : cur.sel.includes(i) && cur.sel.length > 1 ? cur.sel : null;
          if (cur.moveAll || group) {
            // The whole design (Move all) or the lassoed buttons, kept inside the area.
            const moving = (j: number) => !group || group.includes(j);
            const mv = start.filter((_, j) => moving(j));
            const xs = mv.map(p => p[0]), ys = mv.map(p => p[1]);
            dx = Math.max(-ox - Math.min(...xs), Math.min(UD_W - 1 - ox - Math.max(...xs), dx));
            dy = Math.max(-oy - Math.min(...ys), Math.min(UD_H - 1 - oy - Math.max(...ys), dy));
            const next = start.map(([x, y], j) => (moving(j) ? ([x + dx, y + dy] as Pos) : ([x, y] as Pos)));
            if (next.some(blocked)) return;
            // A lassoed group never overlaps the buttons left behind.
            if (group && next.some((p, j) => group.includes(j) && next.some((q, k) => !group.includes(k) && Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.98))) return;
            last = next;
          } else {
            const want: Pos = [clampX(start[i][0] + dx, ox), Math.max(-oy, Math.min(UD_H - 1 - oy, start[i][1] + dy))];
            const p = placeButton(last, i, want, cur.s.userMagnet !== false, blocked);
            if (!p) return;
            last = last.map((q, j) => (j === i ? p : q));
          }
          setDrag({ i, pts: last });
        },
        onPanResponderRelease: (_e, g) => {
          const cur = stateRef.current;
          if (cur.lassoOn && Math.abs(g.dx) < 6 && Math.abs(g.dy) < 6) {
            // A tap in lasso mode adds the button to the selection or takes it out.
            setSel(cur.sel.includes(i) ? cur.sel.filter(j => j !== i) : [...cur.sel, i]);
            setDrag(null);
            return;
          }
          const group = cur.moveAll ? null : cur.sel.includes(i) && cur.sel.length > 1 ? cur.sel : null;
          if (group && cur.s.userMagnet !== false) last = snapGroup(last, group);
          save(last);
          setDrag(null);
        },
        onPanResponderTerminate: () => setDrag(null),
      });
    }
    return responders[i];
  };
  // The lasso box, dragged on the empty part of the area (lasso mode only).
  const lassoStart = useRef<Pos>([0, 0]);
  const areaResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => stateRef.current.lassoOn,
      onMoveShouldSetPanResponder: () => stateRef.current.lassoOn,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: e => {
        lassoStart.current = [e.nativeEvent.locationX, e.nativeEvent.locationY];
        const [x, y] = lassoStart.current;
        setBox({ x0: x, y0: y, x1: x, y1: y });
      },
      onPanResponderMove: (_e, g) => {
        const [x, y] = lassoStart.current;
        setBox({ x0: x, y0: y, x1: x + g.dx, y1: y + g.dy });
      },
      onPanResponderRelease: (_e, g) => {
        const cur = stateRef.current;
        const [x, y] = lassoStart.current;
        const l = Math.min(x, x + g.dx), r = Math.max(x, x + g.dx), t = Math.min(y, y + g.dy), b = Math.max(y, y + g.dy);
        const [ox2, oy2] = cur.off;
        const inside = cur.pts
          .map((p, j) => ({ j, cx: (p[0] + ox2 + 0.5) * cur.u, cy: (p[1] + oy2 + 0.5) * cur.u }))
          .filter(c => c.cx >= l && c.cx <= r && c.cy >= t && c.cy <= b)
          .map(c => c.j);
        setSel(inside);
        setBox(null);
      },
      onPanResponderTerminate: () => setBox(null),
    }),
  ).current;
  const [ox, oy] = off;
  return (
    <View>
      <Text style={styles.tabHint}>
        Arrange the buttons yourself. All 7 are here; the ones that aren't turned on have an X, but you
        can place them too, so they're ready when you turn them on (or push them aside). Drag a button
        with a finger or the pen. Buttons that touch share one outline; a button on its own gets its own
        tight outline, and they all move together as one toolbar. Lasso: drag a box around some
        buttons (or tap them) to select them, then drag any selected button to move them together.
        Save a layout in Slot 1 or 2 on the right, and Load it back later. Rotate turns the whole
        design a quarter turn on the note; in the box it stays as you arrange it.
      </Text>
      <Toggle
        label="Magnet"
        hint="A dragged button clicks into one of 16 places around a nearby button, touching it, like the points of a compass, once it's close to one. Pull it farther away and it moves freely. Turning it on also joins buttons that nearly touch. Off: it stays where you let go. Buttons never overlap."
        value={s.userMagnet !== false}
        onChange={v => {
          updateSettings({ userMagnet: v });
          if (v) {
            const snapped = snapNear(saved, p => onCards(p[0] + ox, p[1] + oy));
            if (snapped.some((p, i) => p[0] !== saved[i][0] || p[1] !== saved[i][1])) save(snapped);
          }
        }}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 16 }}>
        <Pressable
          style={[styles.udCount, moveAll && styles.udCountOn]}
          onPress={() => {
            setMoveAll(!moveAll);
            setLassoOn(false);
            setSel([]);
          }}>
          <Text style={styles.rotateText}>Move all{moveAll ? ' (on)' : ''}</Text>
        </Pressable>
        <Pressable
          style={[styles.udCount, lassoOn && styles.udCountOn]}
          onPress={() => {
            setLassoOn(!lassoOn);
            setMoveAll(false);
            if (lassoOn) setSel([]);
          }}>
          <Text style={styles.rotateText}>Lasso{lassoOn ? ` (on${sel.length ? `, ${sel.length} selected` : ''})` : ''}</Text>
        </Pressable>
        <Pressable
          style={styles.udCount}
          onPress={() => {
            const line = lineLayout();
            updateSettings({ userLayout: line });
            setOff(centerOff(USER_IDS.map(id => line[id])));
          }}>
          <Text style={styles.rotateText}>Reset</Text>
        </Pressable>
        <Pressable style={styles.udCount} onPress={() => setOff(centerOff(saved))}>
          <Text style={styles.rotateText}>Center in the box</Text>
        </Pressable>
        <Pressable style={styles.udCount} onPress={() => updateSettings({ userTurn: (s.userTurn + 1) % 4 })}>
          <Text style={styles.rotateText}>Rotate{s.userTurn ? ` (turned ${s.userTurn * 90}°)` : ''}</Text>
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
        <View
          style={[styles.udArea, { height: UD_H * u, flex: 1 }]}
          onLayout={e => setAreaW(e.nativeEvent.layout.width)}
          {...areaResponder.panHandlers}>
        {pts.map(([x, y], i) => {
          const id = USER_IDS[i];
          const off2 = !on.has(id);
          return (
            <View
              key={id}
              {...responder(i).panHandlers}
              style={[
                styles.udBtn,
                {
                  left: (x + ox) * u + u * 0.04,
                  top: (y + oy) * u + u * 0.04,
                  width: u * 0.92,
                  height: u * 0.92,
                  borderRadius: u * 0.46,
                  backgroundColor: BTN_FILL[id] ?? '#fff',
                  borderWidth: drag?.i === i || (moveAll && drag) || sel.includes(i) ? 3 : 1.2,
                  borderStyle: sel.includes(i) ? 'dashed' : 'solid',
                },
              ]}>
              <Text style={{ fontSize: u * 0.38, color: '#000' }}>{id}</Text>
              {off2 ? (
                <>
                  <View style={[styles.udX, { width: u * 0.9, transform: [{ rotate: '45deg' }] }]} />
                  <View style={[styles.udX, { width: u * 0.9, transform: [{ rotate: '-45deg' }] }]} />
                </>
              ) : null}
            </View>
          );
        })}
          {box ? (
            <View
              pointerEvents="none"
              style={[
                styles.udLasso,
                { left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) },
              ]}
            />
          ) : null}
        </View>
        <LayoutCards
          slots={s.userSlots ?? [null, null]}
          tileW={tileW}
          now={lay}
          same={sameLayout}
          picture={(k, w, h) => <UserMini s={s} w={w} h={h} turn={0} layout={k} />}
          onSlots={userSlots => updateSettings({ userSlots })}
          onLoad={k => {
            updateSettings({ userLayout: { ...k } });
            setOff(centerOff(USER_IDS.map(id => k[id] ?? [0, 0])));
          }}
        />
      </View>
    </View>
  );
}

/**
 * The two saved layouts beside an editor, each a card with Save, Load and an X to empty it. A fixed one
 * can come first: it can only be loaded. Asks before anything that isn't saved is lost.
 */
function LayoutCards<T>({ slots, fixed, tileW, now, same, picture, onSlots, onLoad }: {
  slots: (T | null)[];
  fixed?: { label: string; layout: T };
  tileW: number;
  now: T; // the layout in the editor
  same: (a: T | null, b: T) => boolean;
  picture: (layout: T, w: number, h: number) => React.ReactNode;
  onSlots: (slots: (T | null)[]) => void;
  onLoad: (layout: T) => void;
}) {
  // A card waiting for a yes: replace a saved layout, load over unsaved changes, or empty it.
  const [ask, setAsk] = useState<{ slot: number; what: 'save' | 'load' | 'clear' } | null>(null);
  const unsaved = ![...slots, fixed?.layout ?? null].some(k => same(k, now));
  const picW = tileW - 2 * TILE_PAD, picH = Math.round(picW * 0.8);
  const card = (slot: number, label: string, kept: T | null) => {
    const asking = ask?.slot === slot ? ask.what : null;
    const own = slot >= 0; // not the fixed one
    const put = (v: T | null) => {
      onSlots([0, 1].map(k => (k === slot ? v : slots[k] ?? null)));
      setAsk(null);
    };
    const doLoad = () => {
      if (kept) onLoad(kept);
      setAsk(null);
    };
    return (
      <View key={label} style={[styles.tile, { width: tileW }]}>
        <View style={[styles.tilePic, { width: picW, height: picH }]}>
          {asking ? (
            <View style={{ alignItems: 'center' }}>
              <Text style={styles.udCardText}>
                {asking === 'save' ? 'Replace this layout?' : asking === 'load' ? 'Your changes aren’t saved. Load anyway?' : 'Empty this slot?'}
              </Text>
              <View style={{ flexDirection: 'row' }}>
                <Pressable style={styles.udCardBtn} onPress={asking === 'save' ? () => put(now) : asking === 'load' ? doLoad : () => put(null)}>
                  <Text style={styles.udCardText}>Yes</Text>
                </Pressable>
                <Pressable style={styles.udCardBtn} onPress={() => setAsk(null)}>
                  <Text style={styles.udCardText}>No</Text>
                </Pressable>
              </View>
            </View>
          ) : kept ? (
            picture(kept, picW - 8, picH - 8)
          ) : (
            <Text style={styles.tileText}>Empty</Text>
          )}
        </View>
        <Text style={styles.tileText}>{label}</Text>
        {asking ? null : (
          <>
            {own ? (
              <Pressable style={[styles.cardCorner, { left: 6 }]} onPress={() => (kept ? setAsk({ slot, what: 'save' }) : put(now))}>
                <Text style={styles.rotateText}>Save</Text>
              </Pressable>
            ) : null}
            <Pressable
              style={[styles.cardCorner, { right: 6 }, !kept && { borderColor: '#ccc' }]}
              onPress={() => (kept ? (unsaved ? setAsk({ slot, what: 'load' }) : doLoad()) : undefined)}>
              <Text style={[styles.rotateText, !kept && { color: '#bbb' }]}>Load</Text>
            </Pressable>
            {kept && own ? (
              <Pressable style={styles.udCardX} hitSlop={10} onPress={() => setAsk({ slot, what: 'clear' })}>
                <Text style={{ fontSize: 14, color: '#000' }}>✕</Text>
              </Pressable>
            ) : null}
          </>
        )}
      </View>
    );
  };
  return (
    <View style={{ marginLeft: 6, marginTop: 8 - TILE_GAP / 2 }}>
      {fixed ? card(-1, fixed.label, fixed.layout) : null}
      {[0, 1].map(k => card(k, `Slot ${k + 1}`, slots[k] ?? null))}
    </View>
  );
}

// ------------------------------------------------------------------ Freeform

/** A small picture of the screen with the buttons that are on. */
function FreeMini({ s, layout, w, h }: { s: Settings; layout: FreeLayout; w: number; h: number }) {
  const l = freeLayoutOf(s, layout);
  const k = Math.min(w / l.w, h / l.h), on = activeIds(s);
  const d = l.d * k;
  return (
    <View style={{ width: l.w * k, height: l.h * k, borderWidth: 1, borderColor: '#8c8c8c', borderRadius: 3 }}>
      {FREE_IDS.filter(id => on.has(id)).map(id => (
        <View
          key={id}
          style={[styles.udBtn, { left: l.at[id][0] * k - d / 2 - 1, top: l.at[id][1] * k - d / 2 - 1, width: d, height: d, borderRadius: d / 2, borderWidth: 1, backgroundColor: BTN_FILL[id] ?? '#fff' }]}
        />
      ))}
    </View>
  );
}

/**
 * Settings > Layouts > Freeform: the whole screen in small, with all 7 buttons to scale. Drag them with a
 * finger or the pen; those that aren't turned on have an X. They never overlap (src/freeform.ts).
 */
function FreeformEditor({ s, areaW, tileW }: { s: Settings; areaW: number; tileW: number }) {
  const lay = freeLayoutOf(s);
  // As big as fits beside the cards, and low enough to see all of it at once.
  const k = Math.min((areaW - tileW - TILE_GAP - 40) / lay.w, (Dimensions.get('window').height * 0.64) / lay.h);
  const [drag, setDrag] = useState<{ i: number; pts: XY[] } | null>(null);
  const [lassoOn, setLassoOn] = useState(false);
  const [sel, setSel] = useState<number[]>([]);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const pts = drag?.pts ?? FREE_IDS.map(id => lay.at[id]);
  const on = activeIds(s);
  const magnet = s.freeMagnet !== false;
  const now = { lay, pts, k, lassoOn, sel, magnet };
  const ref = useRef(now);
  ref.current = now;
  const responders = useRef<Record<number, ReturnType<typeof PanResponder.create>>>({}).current;
  const responder = (i: number) => {
    if (!responders[i]) {
      let start: XY[] = [];
      let last: XY[] = [];
      /** The buttons that move: the lassoed ones if this is one of them, else just this one. */
      const moving = () => (ref.current.sel.includes(i) ? ref.current.sel : [i]);
      responders[i] = PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          start = last = ref.current.pts;
          setDrag({ i, pts: start });
        },
        onPanResponderMove: (_e, g) => {
          const cur = ref.current, group = moving();
          if (cur.lassoOn && Math.hypot(g.dx, g.dy) < 6) return; // a tap: see below
          const rest = start.filter((_, j) => !group.includes(j));
          let next: XY[] | null;
          if (group.length === 1) {
            const p = placeFree([start[i][0] + g.dx / cur.k, start[i][1] + g.dy / cur.k], rest, cur.lay, cur.magnet);
            next = p && [p];
          } else next = shiftFree(group.map(j => start[j]), rest, cur.lay, g.dx / cur.k, g.dy / cur.k);
          if (!next) return; // it would cover another one: it waits where it is
          last = start.map((p, j) => (group.includes(j) ? next![group.indexOf(j)] : p));
          setDrag({ i, pts: last });
        },
        onPanResponderRelease: (_e, g) => {
          const cur = ref.current, group = moving();
          setDrag(null);
          if (cur.lassoOn && Math.hypot(g.dx, g.dy) < 6) {
            // A tap in lasso mode adds the button to the selection or takes it out.
            setSel(cur.sel.includes(i) ? cur.sel.filter(j => j !== i) : [...cur.sel, i]);
            return;
          }
          if (last === start) return;
          if (group.length > 1 && cur.magnet) {
            const to = snapFree(group.map(j => last[j]), last.filter((_, j) => !group.includes(j)), cur.lay);
            last = last.map((p, j) => (group.includes(j) ? to[group.indexOf(j)] : p));
          }
          updateSettings({ freeLayout: { ...cur.lay, at: Object.fromEntries(FREE_IDS.map((id, j) => [id, [Math.round(last[j][0]), Math.round(last[j][1])] as XY])) } });
        },
        onPanResponderTerminate: () => setDrag(null),
      });
    }
    return responders[i];
  };
  // The lasso box, dragged on the empty part of the screen (lasso mode only).
  const from = useRef<XY>([0, 0]);
  const areaResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => ref.current.lassoOn,
      onMoveShouldSetPanResponder: () => ref.current.lassoOn,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: e => {
        const [x, y] = (from.current = [e.nativeEvent.locationX, e.nativeEvent.locationY]);
        setBox({ x0: x, y0: y, x1: x, y1: y });
      },
      onPanResponderMove: (_e, g) => {
        const [x, y] = from.current;
        setBox({ x0: Math.min(x, x + g.dx), y0: Math.min(y, y + g.dy), x1: Math.max(x, x + g.dx), y1: Math.max(y, y + g.dy) });
      },
      onPanResponderRelease: (_e, g) => {
        const cur = ref.current, [x, y] = from.current;
        const between = (v: number, a: number, b: number) => v * cur.k >= Math.min(a, b) && v * cur.k <= Math.max(a, b);
        setSel(cur.pts.flatMap((p, j) => (between(p[0], x, x + g.dx) && between(p[1], y, y + g.dy) ? [j] : [])));
        setBox(null);
      },
      onPanResponderTerminate: () => setBox(null),
    }),
  ).current;
  const d = lay.d * k;
  return (
    <View>
      <Text style={styles.tabHint}>
        The box is the whole screen, with the buttons in their real proportions. Drag each button to
        where you want it, with a finger or the pen. All 7 are here; the ones that aren't turned on
        have an X, but you can place them too, so they're ready when you turn them on. On the note each
        button is on its own, and you can write everywhere between them. Lasso: drag a box around some
        buttons (or tap them) to select them, then drag any selected button to move them together.
      </Text>
      <Toggle
        label="Move buttons on the note"
        hint={`Hold any button with one finger, and drag a different one with another finger. Letting go of either one ends the move, and the new place shows here too. With one finger a button works as usual and never moves.${s.holdForSettings ? ' Holding a button for 2 seconds still opens Settings; touching another button before that cancels it.' : ''}`}
        value={!!s.freeMove}
        onChange={v => updateSettings({ freeMove: v })}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8 }}>
        <Pressable
          style={[styles.udCount, lassoOn && styles.udCountOn]}
          onPress={() => {
            setLassoOn(!lassoOn);
            if (lassoOn) setSel([]);
          }}>
          <Text style={styles.rotateText}>Lasso{lassoOn ? ` (on${sel.length ? `, ${sel.length} selected` : ''})` : ''}</Text>
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingLeft: 24, paddingRight: 4 }}>
        <View style={[styles.udArea, { borderRadius: 4, width: lay.w * k + 2.4, height: lay.h * k + 2.4 }]} {...areaResponder.panHandlers}>
          {FREE_IDS.map((id, i) => (
            <View
              key={id}
              hitSlop={4}
              {...responder(i).panHandlers}
              style={[
                styles.udBtn,
                {
                  left: pts[i][0] * k - d / 2,
                  top: pts[i][1] * k - d / 2,
                  width: d,
                  height: d,
                  borderRadius: d / 2,
                  backgroundColor: BTN_FILL[id] ?? '#fff',
                  borderWidth: drag?.i === i || sel.includes(i) ? 3 : 1.2,
                  borderStyle: sel.includes(i) ? 'dashed' : 'solid',
                },
              ]}>
              <Text style={{ fontSize: d * 0.55, lineHeight: d * 0.72, color: '#000' }}>{id}</Text>
              {on.has(id) ? null : (
                <>
                  <View style={[styles.udX, { height: 1.8, width: d * 0.95, transform: [{ rotate: '45deg' }] }]} />
                  <View style={[styles.udX, { height: 1.8, width: d * 0.95, transform: [{ rotate: '-45deg' }] }]} />
                </>
              )}
            </View>
          ))}
          {box ? (
            <View pointerEvents="none" style={[styles.udLasso, { left: box.x0, top: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0 }]} />
          ) : null}
        </View>
        <LayoutCards
          slots={s.freeSlots ?? [null, null]}
          fixed={{ label: 'Default', layout: defaultFree(lay.w, lay.h, lay.d) }}
          tileW={tileW}
          now={lay}
          same={(a, b) => !!a && sameFree(freeLayoutOf(s, a), b)}
          picture={(l, w, h) => <FreeMini s={s} layout={l} w={w} h={h} />}
          onSlots={freeSlots => updateSettings({ freeSlots })}
          onLoad={l => updateSettings({ freeLayout: l })}
        />
      </View>
      <Toggle
        label="Magnet"
        hint="A button you move clicks into place beside another one, or against the edges and corners of the screen, once it's close. Off: it stays where you let go. Buttons never overlap."
        value={magnet}
        onChange={v => updateSettings({ freeMagnet: v })}
      />
    </View>
  );
}

/**
 * Preview under the shape tiles: how the shape looks with 3 to 7 buttons (in its current
 * turn). Automatic: a grid, one row each for the shape it uses in the middle, along an edge and in
 * a corner (Normal or Alternate). The column for your own number of buttons gets a thick border.
 */
function ShapePreview({ s }: { s: Settings }) {
  const n = toolCount(s);
  const fewest = Math.max(1, toolsOn(s).length);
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
  const size = auto ? 100 : 130;
  return (
    <View>
      <Section title={auto ? `Preview: Automatic (${s.autoAlt ? 'Alternate' : 'Normal'})` : 'Preview'} />
      {rows.map(r => (
        <View key={r.label || 'one'} style={styles.previewRow}>
          {auto ? <Text style={styles.previewLabel}>{r.label}</Text> : null}
          {[0, 1, 2, 3, 4].map(i => fewest + i).filter(k => k <= toolsOn(s).length + 4).map(k => {
            const pic = toolsOn(s).length === 3 ? SHAPE_PICTURES[r.key(k)] : null;
            return (
              <View key={k} style={[styles.previewCell, k === n && styles.previewCellOn]}>
                <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
                  {pic ? (
                    <Image source={{ uri: pic.uri }} style={{ width: pic.w, height: pic.h, maxWidth: size, maxHeight: size }} resizeMode="contain" />
                  ) : (
                    <ShapeDrawing s={s} shape={r.key(k)} w={size} h={size} />
                  )}
                </View>
                <Text style={styles.previewText}>{k === 1 ? '1 button' : `${k} buttons`}</Text>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

// ------------------------------------------------------------------ custom buttons

// Alphabetical, Off first.
const CUSTOM_ACTIONS: { value: CustomAction | 'off'; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'backPage', label: 'Back (previous page you were on)' },
  { value: 'eraser', label: 'Eraser' },
  { value: 'favorite', label: 'Favorite slot' },
  { value: 'firstPage', label: 'First page' },
  { value: 'insert', label: 'Insert (picture, PDF or note page, text file)' },
  { value: 'insertPage', label: 'Insert page' },
  { value: 'lastPage', label: 'Last page' },
  { value: 'magwrite', label: 'MagWrite (open/close)' },
  { value: 'nextPage', label: 'Next page' },
  { value: 'prevPage', label: 'Previous page' },
  { value: 'quickTap', label: 'Quick Tap (tap or write a symbol)' },
  { value: 'rotate', label: 'Rotate toolbar' },
  { value: 'textBox', label: 'Text box' },
];

/**
 * One custom button's settings: on/off, what it does, and its eraser or favorite slot. Shown in a column
 * a third of the screen wide, so text takes the whole width and buttons go below it (ChoiceGrid, stacked).
 */
function CustomEditor({ s, index }: { s: Settings; index: number }) {
  const c = s.customButtons[index];
  const [error, setError] = useState(false);
  useEffect(() => {
    if (toolCount(s) > 1) setError(false);
  }, [s]);
  const set = (patch: Partial<CustomButton>) => {
    const list = s.customButtons.map((b, i) => (i === index ? { ...b, ...patch } : b));
    updateSettings({ customButtons: list });
  };
  return (
    <View>
      <Dropdown
        label={`Custom button ${index + 1}`}
        options={CUSTOM_ACTIONS}
        value={c.enabled ? c.action : 'off'}
        onChange={v => {
          const last = v === 'off' && c.enabled && toolCount(s) <= 1;
          setError(last);
          if (!last) set(v === 'off' ? { enabled: false } : { enabled: true, action: v });
        }}
      />
      {error && toolCount(s) <= 1 ? <Text style={[styles.tabHint, { color: '#000', fontWeight: 'bold' }]}>{ONE_BUTTON}</Text> : null}
      {c.enabled ? (
        <>
          {c.action === 'eraser' ? (
            <ChoiceGrid
              label="Eraser"
              options={[
                { value: 'region' as const, label: 'Region' },
                { value: 'spot' as const, label: 'Spot' },
                { value: 'stroke' as const, label: 'Stroke' },
              ]}
              value={c.eraser}
              onChange={v => set({ eraser: v })}
            />
          ) : null}
          {c.action === 'favorite' ? (
            <ChoiceGrid
              label="Favorite slot"
              hint="Uses whichever pen is saved in that slot of the pen panel's favorites."
              options={[0, 1, 2, 3, 4].map(i => ({ value: String(i), label: String(i + 1) }))}
              value={String(c.slot)}
              onChange={v => set({ slot: Number(v) })}
            />
          ) : null}
          {c.action === 'backPage' ? (
            <Text style={styles.tabHint}>
              Switches between this page and the page you were on before it, even in another note; tap
              again to go back. A page counts once you've stayed on it for about a second. When it opens
              another note, a picture of that page shows at once while the note loads.
            </Text>
          ) : null}
          {c.action === 'insertPage' ? (
            <Text style={styles.tabHint}>
              Saves the note, adds a new page after this one (with the same template when it can be
              read) and turns to it.
            </Text>
          ) : null}
          {c.action === 'textBox' ? (
            <Text style={styles.tabHint}>
              Puts an empty text box in the middle of the screen with NOTE's text settings. Tap it to
              type or write in it. If it's still empty when you move on (another tool, page or note),
              it's deleted.
            </Text>
          ) : null}
          {c.action === 'insert' ? (
            <Text style={styles.tabHint}>
              Pick a picture, a PDF page, a note page or a text file. Pictures and pages go in as a picture,
              and NOTE's undo can take it off. A note page can also go in as handwriting: its own pen strokes
              are copied, so you can erase and change them. Remove last insert in the eraser panel takes
              those off again while the page is unchanged.
            </Text>
          ) : null}
          {c.action === 'quickTap' ? (
            <Text style={styles.tabHint}>
              A clear space on the toolbar. Tap in it with the pen, or write a symbol in it. What each one
              does is set in the Quick Tap tab at the top.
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
  disabled,
  beside,
}: {
  label: string;
  hint?: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean; // grayed out and can't be changed
  beside?: React.ReactNode; // shown to the right of the box
}) {
  const [opened, setOpen] = useState(false);
  const open = opened && !disabled;
  const current = options.find(o => o.value === value)?.label ?? '';
  return (
    <View style={[styles.rowBlock, disabled && { opacity: 0.4 }]}>
      <Text style={styles.label}>{label}</Text>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable style={[styles.dropBox, { flex: 1 }]} disabled={disabled} onPress={() => setOpen(!open)}>
          <Text style={styles.dropText}>{current}</Text>
          <Text style={styles.dropText}>{open ? '\u25B2' : '\u25BC'}</Text>
        </Pressable>
        {beside}
      </View>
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
  { value: 'region', label: 'Region' },
  { value: 'spot', label: 'Spot' },
  { value: 'stroke', label: 'Stroke' },
];

const MOVE_MODES: { value: Settings['moveMode']; label: string }[] = [
  { value: 'drag', label: 'Drag' },
  { value: 'locked', label: 'Locked' },
  { value: 'longPress', label: 'Long press' },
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
  const [inserting, setInserting] = useState(insertScreenOn);
  useEffect(() => onInsertScreen(setInserting), []);
  // Set once this screen was opened only to ask for permissions: it closes when that's done.
  const onlyAsked = useRef(false);
  const asked = useCallback(() => {
    onlyAsked.current = true;
    setAsking(false);
  }, []);
  if (asking) return <PermissionScreen onDone={asked} />;
  // Over Settings, not instead of it: Settings starting anew would count as Settings being open.
  return (
    <View style={{ flex: 1 }}>
      <SettingsScreen closing={onlyAsked.current} />
      {inserting ? <InsertScreen /> : null}
    </View>
  );
}

/** Covers Settings whenever Insert brings the plugin screen up. Cancel always leads back to the note. */
function InsertScreen(): React.JSX.Element {
  return (
    <View style={[styles.root, StyleSheet.absoluteFill]}>
      <View style={styles.titleBar}>
        <Text style={styles.title}>Insert</Text>
        <View style={{ flex: 1 }} />
        <Pressable style={styles.close} onPress={cancelInsert}>
          <Text style={styles.closeText}>Cancel</Text>
        </Pressable>
      </View>
      <Text style={styles.permText}>Opening the file chooser…</Text>
    </View>
  );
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
        The toolbar needs to read and change files for Select All, Erase All, Clear page and Insert. Please allow
        both when asked.{'\n\n'}
        Internet: used only by Send to Claude (Test menu), to upload a test report to your private GitHub
        repository. Nothing else goes online.{'\n\n'}
        Choose "Always allow" so you aren't asked again. This screen closes by itself.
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
/** Test: the hidden .data folder on the tablet's storage (where NOTE may keep its lasso clipboard). */
const NOTE_FOLDERS = ['/storage/emulated/0/.data'];
let cacheListing = '';

/** Everything the plugin knows that helps testing, as text (Send to Claude). Never the token. */
async function buildReport(note: string, testLines: TestLine[]): Promise<string> {
  const s = getSettings();
  // The symbols' drawings stay on the tablet too: only how many lines each has.
  const { githubToken, ...rest } = { ...s, quickSymbols: s.quickSymbols.map(q => ({ ...q, samples: q.samples.map(d => d.length) })) };
  void githubToken;
  const out: string[] = [];
  out.push('Floating Toolbar report, build 0.5.58, ' + new Date().toString());
  if (note.trim()) out.push('', 'User note: ' + note.trim());
  const d = getDiagnostics(), r = getRefreshDiagnostics(), a = getActionDiagnostics();
  out.push('', '===== Diagnostics =====');
  out.push('Last tool from NOTE: ' + d.log, 'Pen info from SDK: ' + d.sdk);
  out.push(`NOTE refreshes undone: ${r.undone} (toolbar's tool in use: ${r.toolbarToolInUse ? 'yes' : 'no'})`);
  for (const [k, v] of Object.entries(a)) out.push(`${k}: ${v}`);
  try {
    const h = await Toolbar.hoverStats();
    out.push(`Pen hover over toolbar: ${h.events} events; fast mode: ${h.fast ?? '?'}`);
  } catch {}
  try {
    out.push('', '===== Shortcuts / input monitor =====', await Toolbar.captureStats());
  } catch {}
  try {
    out.push('Wait for NOTE (last): ' + waitDiag.last);
    out.push('Layers (last insert): ' + layerDiag.last);
    out.push('', '===== MagWrite =====', `Opened: ${magDiag.open}`, `Erasers: ${magDiag.erasers}`, `Layer in use: ${magDiag.layer}`, `Page picture: ${magDiag.picture}`, `Finger gesture: ${magDiag.gesture}`, `Strokes read: ${magDiag.read}`, `Touches: ${magDiag.touches}`, `Writing: ${magDiag.write}`, `Pen to box: ${await Toolbar.magTiming()}`, `Pen on the page: ${await Toolbar.magPagePen()}`, `Real shape of Ink and Calligraphy lines: ${magDiag.shape}`, `Box to note, last groups (strokes: ms in all): ${magDiag.speed}`, `Erasing: ${magDiag.erase}`, `Undo and redo: ${magDiag.undo}`, `Eraser to box: ${magDiag.rubSpeed}`, `Erase times, last groups (strokes: ms in all): ${magDiag.eraseSpeed}`);
  } catch {}
  out.push('', '===== Quick Tap =====', `Standalone button: ${s.quickAlone ? ['small', 'medium', 'large'][s.quickAloneSize] : 'off'}`, `Last: ${quickDiag.last}`);
  out.push('', '===== Shortcuts log =====');
  for (const l of captureLines().slice(0, 30)) out.push(new Date(l.t).toTimeString().slice(0, 8) + '  ' + l.text);
  out.push('', '===== Test menu lines (newest first) =====');
  for (const l of testLines.slice(0, 60)) out.push(new Date(l.t).toTimeString().slice(0, 8) + '  ' + l.text + (l.count && l.count > 1 ? ` (x${l.count})` : ''));
  try {
    const dev = await Toolbar.deviceInfo();
    out.push('', '===== Device =====', JSON.stringify(dev));
  } catch {}
  try {
    if (cacheListing) out.push('', '===== The .data folder, newest first (from the Test menu) =====', cacheListing);
  } catch {}
  out.push('', '===== Settings (no token) =====', JSON.stringify(rest, null, 1));
  return out.join('\n');
}

const INTERNET = 'plugin.permission.INTERNET';
/** Send to Claude needs the internet permission; asks for it when it isn't granted. */
async function internetAllowed(): Promise<boolean> {
  try {
    if ((await PluginManager.hasPermission(INTERNET)) === 1) return true;
  } catch {
    // ask below
  }
  try {
    const got = await PluginManager.requestPermission(INTERNET, 'Send to Claude uploads a test report to your private GitHub repository.');
    return got === 1 || got === 2;
  } catch {
    return false;
  }
}

/** Result of the last token file read, shown by the Send panel. */
let tokenFileStatus = '';
/**
 * Pick the token file and save the token. Supernote's chooser opens behind the plugin's screen, so
 * Settings is closed first and opened again afterwards.
 */
async function tokenFromFile(): Promise<void> {
  try {
    await PluginManager.closePluginView();
  } catch {
    // not open
  }
  await Toolbar.delay(300);
  try {
    const files = await RattaFileSelector.selectFile({ selectType: 1, suffixList: ['txt', '.txt'], maxNum: 1, title: 'Token file' });
    const path = files?.[0];
    if (!path) {
      tokenFileStatus = 'No file chosen.';
    } else {
      const text = await Toolbar.readTextFile(path);
      const words = text.split(/\s+/).filter(Boolean);
      const t = words.find(w => /^(github_pat_|ghp_)/.test(w)) ?? words[0] ?? '';
      if (!t) {
        tokenFileStatus = 'That file is empty.';
      } else {
        updateSettings({ githubToken: t });
        tokenFileStatus = `Token read from ${path.split('/').pop()} and saved. You can delete that file now.`;
      }
    }
  } catch (e: any) {
    tokenFileStatus = 'Could not read the token file: ' + String(e?.message ?? e);
  }
  await Toolbar.delay(200);
  try {
    await PluginManager.showPluginView();
  } catch {
    // stays closed; the status shows next time
  }
}

/**
 * Test menu > Send to Claude: uploads a report and the recent system log (and the last recording)
 * to the private GitHub repository for testing, with your token. Testing only.
 */
function SendPanel({ lines, recording }: { lines: TestLine[]; recording: string }) {
  const s = useSettings();
  const [token, setToken] = useState('');
  const [editing, setEditing] = useState(!s.githubToken);
  const [note, setNote] = useState('');
  const [withRec, setWithRec] = useState(true);
  const [status, setStatus] = useState(() => {
    const t = tokenFileStatus;
    tokenFileStatus = '';
    return t;
  });
  const [busy, setBusy] = useState(false);
  /** Read the token from a .txt file (Settings is closed while the chooser is open). */
  const fromFile = async () => {
    await tokenFromFile();
    try {
      setStatus(tokenFileStatus);
      if (getSettings().githubToken) {
        setToken('');
        setEditing(false);
      }
    } catch {
      // the screen was rebuilt; it shows the status when it opens
    }
  };
  /** Paste the token from the clipboard into the box. */
  const paste = async () => {
    try {
      const t = (await Toolbar.readClipboard()).trim();
      if (t) setToken(t);
      setStatus(t ? 'Pasted. Tap Save token.' : 'The clipboard is empty.');
    } catch (e: any) {
      setStatus('Could not read the clipboard: ' + String(e?.message ?? e));
    }
  };
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setStatus('Sending…');
    try {
      if (!(await internetAllowed())) {
        setStatus('Not sent: the plugin may not use the internet. Tap Send again and choose "Always allow".');
        setBusy(false);
        return;
      }
      const report = await buildReport(note, lines);
      const r = await Toolbar.sendToGitHub(s.githubToken, report, withRec && recording ? recording : '');
      setStatus(r + ' Tell Claude "sent".');
      setNote('');
    } catch (e: any) {
      setStatus('Not sent: ' + String(e?.message ?? e));
    }
    setBusy(false);
  };
  return (
    <View style={styles.sendBox}>
      <Text style={styles.testStatus}>Send to Claude</Text>
      {editing ? (
        <View style={styles.testRow}>
          <TextInput
            style={styles.sendInput}
            value={token}
            onChangeText={setToken}
            placeholder="Paste your GitHub token"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable
            style={styles.testBtn}
            onPress={() => {
              if (!token.trim()) return;
              updateSettings({ githubToken: token.trim() });
              setToken('');
              setEditing(false);
            }}>
            <Text style={styles.testBtnText}>Save token</Text>
          </Pressable>
          <Pressable style={styles.testBtn} onPress={paste}>
            <Text style={styles.testBtnText}>Paste</Text>
          </Pressable>
          <Pressable style={styles.testBtn} onPress={fromFile}>
            <Text style={styles.testBtnText}>Read from a .txt file</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <View style={styles.noteRow}>
            <Text style={styles.noteLabel}>User note:</Text>
            <TextInput
              style={styles.noteInput}
              value={note}
              onChangeText={setNote}
              placeholder="What happened? (optional)"
              multiline
              textAlignVertical="top"
            />
          </View>
          <View style={styles.testRow}>
            <Pressable style={[styles.testBtn, busy && styles.testBtnOn]} onPress={send}>
              <Text style={[styles.testBtnText, busy && styles.testBtnTextOn]}>Send</Text>
            </Pressable>
            {recording ? (
              <Pressable style={[styles.testBtn, withRec && styles.testBtnOn]} onPress={() => setWithRec(!withRec)}>
                <Text style={[styles.testBtnText, withRec && styles.testBtnTextOn]}>With the recording</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.testBtn} onPress={() => setEditing(true)}>
              <Text style={styles.testBtnText}>Change token</Text>
            </Pressable>
          </View>
        </>
      )}
      {status ? <Text style={styles.testNote}>{status}</Text> : null}
    </View>
  );
}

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
  const [recFile, setRecFile] = useState('');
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
        say(`${screenTool(st.tool).word} touch canceled by the system`, screenTool(st.tool).cat);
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
        const f = await Toolbar.testRecordStop();
        setSaved('Saved: ' + f);
        if (f.startsWith('/')) setRecFile(f);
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
        {btn('Sticker copy test', false, async () => {
          setStatus('Sticker test: going to the note…');
          try {
            setSettingsOpen(false);
            await PluginManager.closePluginView();
            await Toolbar.delay(800);
            const r = await stickerTest();
            setStatus('Sticker test: ' + r);
          } catch (e: any) {
            setStatus('Sticker test failed: ' + String(e?.message ?? e));
          }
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
      <SendPanel lines={lines} recording={recFile} />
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
 * Settings > Shortcuts (called Capture in the code): a test bed for a future, separate plugin. Screen-wide gestures, seen by an
 * input monitor, switch NOTE's tool, whether the toolbar is shown or not (src/capture.ts).
 */
/** A number changed in steps by − and +. picture: shown under it. */
function Stepper({ label, hint, value, unit, limits, onChange, picture, disabled }: {
  label: string;
  hint: string;
  value: number;
  unit: (v: number) => string;
  limits: readonly [number, number, number]; // least, most, step
  onChange: (v: number) => void;
  picture?: React.ReactNode; // shown right under the buttons, so it's seen while pressing them
  disabled?: boolean; // all of it gray
}) {
  const [least, most, step] = limits;
  const button = (sign: string, v: number) => (
    <Pressable style={[styles.stepBtn, !disabled && (v < least || v > most) && { opacity: 0.4 }]} disabled={disabled || v < least || v > most} onPress={() => onChange(v)}>
      <Text style={styles.stepText}>{sign}</Text>
    </Pressable>
  );
  return (
    <View style={[styles.rowBlock, disabled && { opacity: 0.4 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1, paddingRight: 16 }}>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.hint}>{hint}</Text>
        </View>
        <View style={{ alignItems: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {button('\u2212', value - step)}
            <Text style={styles.stepValue}>{unit(value)}</Text>
            {button('+', value + step)}
          </View>
          {picture}
        </View>
      </View>
    </View>
  );
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
const TRY_DOT = 3; // small: the taps can be set to be 0.25 mm (1.6 dp) apart

/** The pen tip's tap settings, and a small window to try them. */
function TapSettings({ s, off }: { s: Settings; off: boolean }) {
  const [taps, setTaps] = useState<Tap[]>([]); // the ones that count together so far
  const [said, setSaid] = useState('Tap here with the pen.');
  const [measured, setMeasured] = useState(' '); // the speed and distance, whether they counted or not
  const down = useRef<(Tap & { far: number }) | null>(null);
  const apart = s.tapMm * DP_PER_MM;
  useEffect(() => {
    setTaps([]);
    setSaid('Tap here with the pen.');
    setMeasured(' ');
  }, [s.tapMs, s.tapMm]);

  const tapped = (tap: Tap) => {
    const j = taps.length > 0 ? joinTaps(taps, tap, s) : null;
    if (!j || j.ms > 2000) {
      setTaps([tap]);
      setSaid('One tap');
      setMeasured('Tap again to see the speed and distance.');
      return;
    }
    if (taps.length >= 3) {
      setTaps([tap]);
      setSaid('One tap (a new count, after three)');
      setMeasured(`Speed: ${seconds(j.ms)}`);
      return;
    }
    // Every speed, and the farthest any two are apart.
    const all = [...taps, tap];
    const speeds = all.slice(1).map((t, i) => seconds(t.t - all[i].t)).join(', then ');
    const widest = Math.max(...all.slice(1).map((t, i) => joinTaps(all.slice(0, i + 1), t, s).mm));
    setMeasured(`Speed: ${speeds}. Distance: ${widest.toFixed(2)} mm`);
    if (j.slow || j.far) {
      setTaps([tap]);
      setSaid(`${taps.length === 2 ? 'Third tap not counted' : 'Not a double tap'}: ${[j.slow && 'too slow', j.far && 'too far apart'].filter(Boolean).join(' and ')}`);
    } else {
      setTaps(all);
      setSaid(all.length === 2 ? 'Double tap' : 'Triple tap');
    }
  };
  const dot = (x: number, y: number, key?: number) => (
    <View key={key} pointerEvents="none" style={[styles.tryDot, { left: x - TRY_DOT / 2, top: y - TRY_DOT / 2 }]} />
  );
  return (
    <>
      <Section title="Double and triple tap" />
      <Stepper
        label="Time between taps"
        hint="The longest time from one tap to the next. Shorter: you have to tap faster, and dots in your writing are less likely to count."
        value={s.tapMs}
        unit={seconds}
        limits={TAPS.ms}
        disabled={off}
        onChange={v => updateSettings({ tapMs: v })}
      />
      <Stepper
        label="Distance between taps"
        hint="The farthest any two of the taps can be from each other, whether there are two or three. The dots under the buttons are that far apart, at their real size."
        value={s.tapMm}
        unit={v => `${v.toFixed(2)} mm`}
        limits={TAPS.mm}
        disabled={off}
        onChange={v => updateSettings({ tapMm: v })}
        picture={
          <View style={{ height: 20, width: apart, marginTop: 6 }}>
            <View style={{ position: 'absolute', left: 0, top: 9.5, width: apart, height: 1, backgroundColor: '#999' }} />
            {dot(0, 10)}
            {dot(apart, 10)}
          </View>
        }
      />
      <Toggle
        label="Auto-erase tap spots"
        hint="Erases the small ink spots a double or triple tap leaves on the page. Dots you meant to write, like a colon, can go too if you make them that fast and that close. Note: turn this off if it interferes with other tablet functions, like undo and redo."
        value={s.tapErase !== false}
        disabled={off}
        onChange={v => updateSettings({ tapErase: v })}
        joined
      />
      <Toggle
        label="Direct erase"
        hint="Erases the spots without NOTE's selection box showing. Warning: this resets NOTE's undo function each time, so you can't undo anything from before the taps. Use at your own risk."
        value={s.tapDirect === true}
        disabled={off || s.tapErase === false}
        onChange={v => updateSettings({ tapDirect: v })}
        sub
      />
      <View style={[styles.rowBlock, off && { opacity: 0.4 }]} pointerEvents={off ? 'none' : 'auto'}>
        <Text style={styles.label}>Try it</Text>
        <Text style={styles.hint}>Tap in the box the way you would on a note. The next tap has to land inside the circle. After two taps there are two circles, and the third has to land inside both.</Text>
        <View
          style={styles.tryBox}
          onStartShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderGrant={({ nativeEvent: e }) => {
            down.current = { t: e.timestamp, x: e.locationX, y: e.locationY, far: 0 };
          }}
          onResponderMove={({ nativeEvent: e }) => {
            const d = down.current;
            if (d) d.far = Math.max(d.far, Math.hypot(e.locationX - d.x, e.locationY - d.y));
          }}
          onResponderRelease={({ nativeEvent: e }) => {
            const d = down.current;
            down.current = null;
            if (!d) return;
            if (e.timestamp - d.t < TAPS.longest && d.far < TAPS.still * DP_PER_MM) tapped({ t: d.t, x: d.x, y: d.y });
            else {
              setTaps([]);
              setSaid('That was a line or a press, not a tap.');
              setMeasured(' ');
            }
          }}
          onResponderTerminate={() => {
            down.current = null;
          }}>
          {taps.length < 3
            ? taps.map((t, i) => (
                <View key={`c${i}`} pointerEvents="none" style={{ position: 'absolute', left: t.x - apart, top: t.y - apart, width: 2 * apart, height: 2 * apart, borderRadius: apart, borderWidth: 1, borderColor: '#999' }} />
              ))
            : null}
          {taps.map((t, i) => dot(t.x, t.y, i))}
        </View>
        <Text style={[styles.label, { marginTop: 10 }]}>{said}</Text>
        <Text style={styles.label}>{measured}</Text>
      </View>
    </>
  );
}

const ONE_BUTTON = 'At least 1 button must be turned on.';

/** Settings > Toolbar: which buttons are on it. The last one can't be turned off (custom buttons count too). */
function ToolbarButtons({ s }: { s: Settings }) {
  const [error, setError] = useState(false);
  useEffect(() => {
    if (toolCount(s) > 1) setError(false);
  }, [s]);
  const hidden = s.hiddenTools ?? [];
  const item = (label: string, on: boolean, set: (v: boolean) => void) => (
    <Pressable
      key={label}
      style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12, marginRight: 36 }}
      onPress={() => {
        const last = on && toolCount(s) <= 1;
        setError(last);
        if (!last) set(!on);
      }}>
      <Text style={[styles.label, { marginRight: 12 }]}>{label}</Text>
      <View style={[styles.switch, on && styles.switchOn]}>
        <Text style={[styles.switchText, on && styles.switchTextOn]}>{on ? 'On' : 'Off'}</Text>
      </View>
    </Pressable>
  );
  const tool = (t: (typeof hidden)[number], label: string) =>
    item(label, !hidden.includes(t), v => updateSettings({ hiddenTools: v ? hidden.filter(x => x !== t) : [...hidden, t] }));
  return (
    <View style={styles.rowBlock}>
      <Text style={styles.label}>Toolbar buttons</Text>
      <Text style={styles.hint}>Turn each button on the toolbar on or off. Custom buttons have their own section below.</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {tool('pen', 'Pen')}
        {tool('lasso', 'Lasso')}
        {tool('eraser', 'Eraser')}
        {item('Settings', s.showSettingsButton, v => updateSettings({ showSettingsButton: v }))}
      </View>
      {error && toolCount(s) <= 1 ? <Text style={[styles.label, { fontWeight: 'bold', marginTop: 12 }]}>{ONE_BUTTON}</Text> : null}
    </View>
  );
}

/** The Quick use switch beside a pull-down. */
function QuickUse({ on, disabled, gray, onPress }: { on: boolean; disabled: boolean; gray: boolean; onPress: () => void }) {
  return (
    <Pressable style={[styles.quick, gray && { opacity: 0.4 }]} disabled={disabled} onPress={onPress}>
      <Text style={[styles.label, { marginRight: 12 }]}>Quick use</Text>
      <View style={[styles.switch, on && styles.switchOn]}>
        <Text style={[styles.switchText, on && styles.switchTextOn]}>{on ? 'On' : 'Off'}</Text>
      </View>
    </Pressable>
  );
}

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
  const experimental = experimentalOn(s, sub.key);
  const off = !sectionOn(s, sub.key); // the whole section: gray, its choices still showing
  const risky = CAPTURE_EVENTS.filter(c => c.risky && sub.groups.includes(c.group));
  /** The Quick use switch beside a shortcut. Gray while the shortcut is Off (nothing to go back from). */
  const quickUse = (id: string, rowOff: boolean) => {
    const on = isQuick(s, id), none = rowOff || captureRule(s, id, true) === 'off';
    return <QuickUse on={on} disabled={none} gray={none && !rowOff} onPress={() => updateSettings({ captureQuick: { ...(s.captureQuick ?? {}), [id]: !on } })} />;
  };
  const shortcut = (c: (typeof CAPTURE_EVENTS)[number], disabled: boolean) => {
    const inUse = toolbarUses(s, c.id);
    const gray = disabled || inUse;
    const seen = (s.captureSeen ?? []).includes(c.id) ? 'seen on this device' : 'not seen yet';
    return (
      <Dropdown
        key={c.id}
        label={c.label}
        hint={inUse ? 'In use: this gesture shows and hides the toolbar. To use it here, turn that off in the Settings tab.' : `${c.hint ? c.hint + ' ' : ''}(${seen})`}
        options={CAPTURE_TOOLS}
        value={captureRule(s, c.id, true)}
        disabled={gray}
        beside={quickUse(c.id, gray)}
        onChange={v => updateSettings({ captureMap: { ...(s.captureMap ?? {}), [c.id]: v } })}
      />
    );
  };
  return (
    <View>
      <Text style={styles.tabHint}>
        Shortcuts is a test bed for a future plugin. While it's on, gestures anywhere on the page switch
        NOTE's tool, whether the toolbar is shown or not. It uses an unofficial Android feature (an
        input monitor); the line below says whether it works on this device.
      </Text>
      <Toggle
        label="Screen-wide shortcuts (experimental)"
        hint="Watches the pen, its button and your fingers across the whole screen while a note is open, without getting in NOTE's way."
        value={!!s.captureOn}
        onChange={v => updateSettings({ captureOn: v })}
      />
      <View style={styles.row}>
        <View style={styles.rowText}>
          <Text style={styles.label}>Quick use toggle</Text>
          <Text style={styles.hint}>Turns every shortcut's Quick use switch on or off at once. You can still change each one after that.</Text>
        </View>
        <View style={styles.segment}>
          {[true, false].map(on => (
            <Pressable key={String(on)} style={styles.segBtn} onPress={() => setAllQuick(on)}>
              <Text style={styles.segText}>{on ? 'All on' : 'All off'}</Text>
            </Pressable>
          ))}
        </View>
      </View>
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
          <Section title="Shortcuts log" />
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
        <View key={`${sub.key}${off}`}>
          <Toggle
            label={`${sub.title} shortcuts`}
            hint="Turns this whole section on or off. What you've set below is kept."
            value={!off}
            onChange={v => updateSettings({ captureOff: { ...(s.captureOff ?? {}), [sub.key]: !v } })}
          />
          <Text style={styles.tabHint}>
            Each input can switch to a tool. "Seen" means Shortcuts has noticed that input on this
            device; "not seen yet" ones may not be detectable here. NOTE still gets every input too, so
            pen taps leave ink{sub.key === 'tip' ? ' (Auto-erase tap spots, below, removes it)' : ''}.
            {sub.key === 'sidebar' ? " Swipes on the side bars are left to Supernote (undo, redo, refresh and its side menu). The Log shows what each touch looked like." : ''}
          </Text>
          <Text style={styles.tabHint}>
            Quick use: the tool is for one use. When you lift the pen, it goes back to the tool you had before.
            {sub.key === 'eraser' ? ' After using the eraser end, it goes back once you take that end away from the screen.' : ''}
          </Text>
          {sub.groups.map(g => {
            const list = CAPTURE_EVENTS.filter(c => c.group === g && !c.risky);
            return list.length === 0 ? null : (
              <View key={g}>
                {sub.groups.length > 1 || g !== sub.title ? <Section title={g} /> : null}
                {list.map(c => shortcut(c, off))}
              </View>
            );
          })}
          {sub.key === 'tip' ? <TapSettings s={s} off={off} /> : null}
          {risky.length > 0 ? (
            <>
              <Section title="Experimental" />
              <Toggle
                label="Use experimental shortcuts"
                hint="These are more likely to be triggered by accident, or to get in the way of how the tablet normally works. Use them with caution."
                value={experimental}
                disabled={off}
                onChange={v => updateSettings({ captureExperimental: { ...(s.captureExperimental ?? {}), [sub.key]: v } })}
              />
              {risky.map((c, i) => (
                <View key={c.id}>
                  {sub.key === 'sidebar' && risky[i - 1]?.group !== c.group ? <Section title={c.group} /> : null}
                  {shortcut(c, off || !experimental)}
                  {c.id === 'eraserNear' ? (
                    <Stepper
                      label="Time held close"
                      hint="How long to hold the eraser end close to the screen, without touching, before it switches. If it touches first, it just erases."
                      value={s.eraserNearMs}
                      unit={v => (v > 0 ? seconds(v) : 'At once')}
                      limits={[0, 2000, 250]}
                      disabled={off || !experimental || captureRule(s, c.id, true) === 'off'}
                      onChange={v => updateSettings({ eraserNearMs: v })}
                    />
                  ) : null}
                </View>
              ))}
            </>
          ) : null}
        </View>
      )}
      <View style={{ height: 40 }} />
    </View>
  );
}

/** Settings > MagWrite: write big in a box, small on the page (src/magwrite.ts). */
function MagWriteTab({ s }: { s: Settings }) {
  const [, bump] = useState(0);
  useEffect(() => {
    const t = setInterval(() => bump(n => n + 1), 2000);
    return () => clearInterval(t);
  }, []);
  return (
    <View>
      <Text style={styles.tabHint}>
        MagWrite helps you write small. A black frame hovers over the page: drag it
        by its tab or anywhere inside, with a finger or the pen, and a big box shows what's in it, magnified. The frame never marks the
        page, and a line you start beside it keeps going behind it. Write
        in the box with the pen; each stroke lands in the frame, shrunk by the zoom. The box moves to the
        top of the screen while the frame is in the bottom quarter, and back down when it isn't. The buttons on its bar: move the
        box, frame up a row, left, right, new row, Pen or Eraser, pen size, undo, redo, zoom, height (S, M or L), and close. They work with a finger or the pen; writing is always with the pen. Pen size: a thick line means the pen is magnified like the
        page; a thin line means it's the pen's real size in the box, so it comes out thinner on the page.
        Undo and redo are for what you write and erase in the box, until you close it or turn the page. NOTE's own undo doesn't cover that.
        Open it with a custom button set to MagWrite (Settings tab), or with your fingers (below).
      </Text>
      <Toggle label="MagWrite" hint="Turns on the MagWrite custom button and the finger gestures below." value={!!s.magOn} onChange={v => updateSettings({ magOn: v })} />
      <Toggle
        label="Three fingers"
        hint="Spread three fingers apart to open MagWrite with the frame there. Pinch three fingers together to close it."
        value={s.magThree !== false}
        onChange={v => updateSettings({ magThree: v })}
      />
      <Toggle
        label="Two fingers"
        hint="The same with two fingers. NOTE may use two-finger pinches itself."
        value={!!s.magTwo}
        onChange={v => updateSettings({ magTwo: v })}
      />
      <Choice
        label="Zoom window height"
        hint="The frame's height changes with it. Also changed with the S, M or L button on the zoom window."
        options={[
          { value: '0', label: 'Small' },
          { value: '1', label: 'Medium' },
          { value: '2', label: 'Large' },
        ]}
        value={String(s.magSize ?? 1)}
        onChange={v => updateSettings({ magSize: Number(v) as 0 | 1 | 2 })}
      />
      <Section title="Last results" />
      <Text style={styles.diag}>Opened: {magDiag.open}</Text>
      <Text style={styles.diag}>Page picture: {magDiag.picture}</Text>
      <Text style={styles.diag}>Finger gesture: {magDiag.gesture}</Text>
      <Text style={styles.diag}>Writing: {magDiag.write}</Text>
      <Text style={styles.diag}>Erasers: {magDiag.erasers}</Text>
      <Text style={styles.diag}>Erasing: {magDiag.erase}</Text>
      <Text style={styles.diag}>Undo and redo: {magDiag.undo}</Text>
      <Text style={styles.tabHint}>
        The Eraser button in the box removes whole strokes (Stroke Eraser). The stylus button and the pen's
        eraser end erase as they do on the page: Spot and Region cut strokes. Handwriting only, older
        writing too, on the current layer.
      </Text>
    </View>
  );
}

/** What a tap or symbol does: the pull-down, with its Quick use switch (gray unless it's a tool). */
function QuickRuleRow({ label, rule, onChange }: { label: string; rule: QuickRule; onChange: (r: QuickRule) => void }) {
  const tool = isTool(rule.action), on = tool && !!rule.once;
  return (
    <Dropdown
      label={label}
      options={QUICK_ACTIONS}
      value={rule.action}
      beside={<QuickUse on={on} disabled={!tool} gray={!tool} onPress={() => onChange({ ...rule, once: !on })} />}
      onChange={(v: QuickAction) => onChange({ ...rule, action: v })}
    />
  );
}

const DRAW_BOX = 130; // dp: about 20 mm, big enough to write in comfortably
const NO_LINES: Drawing[] = [[], [], []];

/** Settings > Quick Tap: what taps and symbols in its button do (src/quicktap.ts). */
function QuickTapTab({ s }: { s: Settings }) {
  // The symbol being drawn: a new one (id 0), or a saved one drawn again.
  const [draft, setDraft] = useState<{ id: number; lines: Drawing[]; rule: QuickRule; directed: boolean } | null>(null);
  const [tried, setTried] = useState('Tap or write in the circle with the pen.');
  const [, bump] = useState(0);
  useEffect(() => {
    const t = setInterval(() => bump(n => n + 1), 2000); // the last one read
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const sub = onQuickPad(e => {
      if (e.name === 'try') {
        const r = readQuick({ taps: e.taps ?? 0, strokes: e.strokes }, getSettings());
        Toolbar.quickTapDone(e.id ?? 0, r.known, 'try');
        setTried(r.known ? `${r.what}: ${ruleWords(r.rule)}` : r.what);
      } else {
        const lines = JSON.parse(e.strokes) as Drawing;
        setDraft(d => (d ? { ...d, lines: d.lines.map((l, i) => (e.name === `draw${i}` ? lines : l)) } : d));
      }
    });
    return () => sub.remove();
  }, []);
  const symbols = s.quickSymbols;
  const change = (id: number, patch: Partial<QuickSymbol>) => updateSettings({ quickSymbols: symbols.map(q => (q.id === id ? { ...q, ...patch } : q)) });

  const all = draft ? draft.lines.every(l => l.length > 0) : false;
  const small = draft ? draft.lines.some(l => l.length > 0 && tooSmall(l)) : false;
  const others = symbols.filter(q => q.id !== draft?.id);
  const alike = draft && all && !small ? tooAlike(draft.lines, others, draft.directed) : -1;
  const mixed = !!draft && draft.directed && all && !small && !oneDirection(draft.lines);
  let note = 'Draw the symbol once in each box.';
  if (small) note = 'One of them is too small to read. Clear it and draw it bigger.';
  else if (draft && all && uneven(draft.lines)) note = "One of them doesn't look like the others. Clear it and draw it again, or save it as it is.";
  else if (mixed) note = "They weren't all drawn in the same direction. Clear the one that's different and draw it again.";
  else if (draft && alike >= 0 && draft.directed !== !!others[alike].directed) {
    const n = symbols.indexOf(others[alike]) + 1;
    note = draft.directed
      ? `Symbol ${n} looks a lot like this in any direction. Drawn in this direction, it will count as this one.`
      : `Symbol ${n} looks a lot like this, but in one direction only. Drawn in that direction, it will count as symbol ${n}.`;
  } else if (alike >= 0) note = `This looks a lot like symbol ${symbols.indexOf(others[alike]) + 1}. The two could get mixed up. You can still save it.`;
  else if (all) note = 'All three look good.';
  const save = () => {
    if (!draft) return;
    const samples = draft.lines.map(compact);
    if (draft.id > 0) change(draft.id, { ...draft.rule, directed: draft.directed, samples });
    else updateSettings({ quickSymbols: [...symbols, { ...draft.rule, directed: draft.directed, id: Math.max(0, ...symbols.map(q => q.id)) + 1, samples }] });
    setDraft(null);
  };
  const button = (label: string, onPress: () => void, disabled = false) => (
    <Pressable style={[styles.testBtn, disabled && { opacity: 0.4 }]} disabled={disabled} onPress={onPress}>
      <Text style={styles.testBtnText}>{label}</Text>
    </Pressable>
  );
  const editor = draft ? (
    <View style={styles.rowBlock}>
      <Text style={styles.label}>{draft.id > 0 ? `Draw symbol ${symbols.findIndex(q => q.id === draft.id) + 1} again` : 'New symbol'}</Text>
      <Text style={styles.hint}>Draw it the same way in all three boxes, the way you'd write it on the toolbar. It can have more than one line.</Text>
      <View style={{ flexDirection: 'row', marginTop: 10 }}>
        {draft.lines.map((l, i) => (
          <View key={i} style={{ marginRight: 16, alignItems: 'center' }}>
            <View style={styles.drawBox}>
              <QuickPad mode="draw" name={`draw${i}`} strokes={JSON.stringify(l)} style={{ width: DRAW_BOX, height: DRAW_BOX }} />
            </View>
            {button('Clear', () => setDraft({ ...draft, lines: draft.lines.map((x, k) => (k === i ? [] : x)) }), l.length === 0)}
          </View>
        ))}
      </View>
      <Text style={[styles.label, { marginTop: 8 }]}>{note}</Text>
      <View style={{ marginHorizontal: -24 }}>
        <Toggle
          label="Match direction"
          hint="On: each line also has to go the same way you drew it, so a swipe from left to right is a different symbol than one from right to left. Off: only the shape has to match."
          value={draft.directed}
          onChange={directed => setDraft({ ...draft, directed })}
        />
        <QuickRuleRow label="What it does" rule={draft.rule} onChange={rule => setDraft({ ...draft, rule })} />
      </View>
      <View style={{ flexDirection: 'row', marginTop: 10, marginLeft: -4 }}>
        {button('Save', save, !all || small || mixed)}
        {button('Cancel', () => setDraft(null))}
      </View>
    </View>
  ) : null;
  // The button's size on the toolbar, or on its own if it's only there (46 dp, times the size chosen).
  const real = 46 * [0.8, 1, 1.25][s.quickAlone && !quickOnToolbar(s) ? s.quickAloneSize : s.size];
  return (
    <View>
      <Text style={styles.tabHint}>
        Quick Tap is a clear space, on the toolbar or on its own. Tap in it with the pen, or write a symbol in it,
        and it does what you set here. Then it clears for the next one. A "?" means it wasn't sure what you wrote, so it did
        nothing. A line can run past the edge, as long as it starts inside.
      </Text>
      {quickTapOn(s) ? null : (
        <Text style={[styles.tabHint, { color: '#000', fontWeight: 'bold' }]}>
          It isn't on yet. Turn on the standalone button below, or set one of the custom buttons to Quick Tap in the
          Settings tab.
        </Text>
      )}
      <Text style={styles.tabHint}>
        Quick use: the tool is for one use. When you lift the pen, it goes back to the tool you had before.
      </Text>
      <Section title="Standalone Quick Tap" />
      <Toggle
        label="Standalone button"
        hint="Quick Tap as a floating button of its own, even when the toolbar is off. It does the same as the one on the toolbar. Drag it by the pull tab with a finger or the pen. The gear opens this page."
        value={s.quickAlone}
        onChange={v => updateSettings({ quickAlone: v })}
      />
      <Choice label="Button size" options={SIZES} value={s.quickAloneSize} onChange={v => updateSettings({ quickAloneSize: v })} />
      <Section title="Taps" />
      {TAP_WORDS.map((w, i) => (
        <QuickRuleRow
          key={w}
          label={`If ${w.toLowerCase()}`}
          rule={s.quickTaps[i + 1] ?? { action: 'off' }}
          onChange={r => updateSettings({ quickTaps: { ...s.quickTaps, [i + 1]: r } })}
        />
      ))}
      <Stepper
        label="Time between taps"
        hint="The longest time from one tap to the next. A shorter time also makes single taps react sooner when more taps are set."
        value={s.quickTapMs}
        unit={seconds}
        limits={QUICK_TIMES.tap}
        onChange={v => updateSettings({ quickTapMs: v })}
      />
      <Section title="Symbols" />
      {symbols.length === 0 && !draft ? <Text style={styles.tabHint}>None yet. Add one, like a P for a favorite pen.</Text> : null}
      {symbols.map((q, i) =>
        draft?.id === q.id ? (
          <View key={q.id}>{editor}</View>
        ) : (
          <View key={q.id} style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 24, borderBottomWidth: 1, borderColor: '#bbb' }}>
            <View style={styles.drawBox}>
              <QuickPad mode="show" strokes={JSON.stringify(q.directed ? withArrows(q.samples[0]) : q.samples[0])} style={{ width: 84, height: 84 }} />
            </View>
            <View style={{ flex: 1, marginBottom: -1 }}>
              <QuickRuleRow label={`Symbol ${i + 1}`} rule={{ action: q.action, once: q.once }} onChange={r => change(q.id, r)} />
            </View>
            <View style={{ marginRight: 20 }}>
              {button('Draw again', () => setDraft({ id: q.id, lines: NO_LINES, rule: { action: q.action, once: q.once }, directed: !!q.directed }), !!draft)}
              {button('Delete', () => updateSettings({ quickSymbols: symbols.filter(x => x.id !== q.id) }), !!draft)}
            </View>
          </View>
        ),
      )}
      {draft?.id === 0 ? editor : null}
      {draft ? null : (
        <View style={[styles.testRow, { paddingHorizontal: 20 }]}>
          {button('Add a symbol', () => setDraft({ id: 0, lines: NO_LINES, rule: { action: 'off' }, directed: false }), symbols.length >= MAX_SYMBOLS)}
          <Text style={[styles.hint, { alignSelf: 'center', marginLeft: 8 }]}>{`${symbols.length} of ${MAX_SYMBOLS}`}</Text>
        </View>
      )}
      <Stepper
        label="Wait before reading a symbol"
        hint="How long after you lift the pen. Longer gives you more time between the lines of one symbol; shorter reacts sooner."
        value={s.quickPauseMs}
        unit={seconds}
        limits={QUICK_TIMES.pause}
        onChange={v => updateSettings({ quickPauseMs: v })}
      />
      <Section title="Try it" />
      <View style={styles.rowBlock}>
        <Text style={styles.hint}>This circle is the same size as the button. It shows what it read and what that would do, without doing it.</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12 }}>
          <QuickPad mode="try" name="try" style={{ width: real, height: real }} />
          <Text style={[styles.label, { flex: 1, marginLeft: 24 }]}>{tried}</Text>
        </View>
      </View>
      <Section title="Last result" />
      <Text style={styles.diag}>{quickDiag.last}</Text>
      <View style={{ height: 40 }} />
    </View>
  );
}

/** closing: it starts behind a screen that is just closing (the permission questions'), so Settings isn't open. */
function SettingsScreen({ closing }: { closing: boolean }): React.JSX.Element {
  const s = useSettings();
  const [visible, setVisible] = useState(isShown());
  const [uninstallNote, setUninstallNote] = useState('');
  const [hover, setHover] = useState<{ events: number; near: boolean; fast?: string } | null>(null);
  const [tab, setTab] = useState<SettingsTab>(takeFirstTab);
  useEffect(() => {
    Toolbar.hoverStats().then(setHover, () => {});
  }, []);
  useEffect(() => {
    followTab(setTab);
    return () => followTab(null);
  }, []);
  // Tell the toolbar this screen is open, so its gear button closes it.
  useEffect(() => {
    // Counting as open blocks the pen on the page, so not when Insert brought the screen up either.
    if (!closing && !insertScreenOn()) setSettingsOpen(true);
    return () => setSettingsOpen(false);
    // Only how it started counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Uninstall (also a temporary button in the title bar, until 1.0.0).
  const startUninstall = async () => {
              setShown(false);
              setVisible(false);
              try {
                const page = await Toolbar.openPluginPage(PLUGIN_ID);
                if (page === 'detail') {
                  setSettingsOpen(false);
                  PluginManager.closePluginView();
                } else if (page === 'list' || page === 'settings') {
                  setUninstallNote('Opened Settings. Go to Apps → Plugins → FloatingToolbar → Uninstall.');
                  setSettingsOpen(false);
                  PluginManager.closePluginView();
                } else {
                  setUninstallNote('Could not open Settings (' + page + '). Use Settings → Apps → Plugins.');
                }
              } catch (e) {
                setUninstallNote('Could not open Settings: ' + String(e));
              }
            };

  const free = s.layout === 'free';
  return (
    <View style={styles.root}>
      <View style={styles.titleBar}>
        <Text style={styles.title}>Floating Toolbar</Text>
        <View style={{ flex: 1 }} />
        <Pressable style={[styles.close, { marginRight: 28 }]} onPress={startUninstall}>
          <Text style={styles.closeText}>Uninstall…</Text>
        </Pressable>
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
        {(['settings', 'shapes', 'tests', 'capture', 'magwrite', 'quicktap'] as const).map((t, i) => (
          <Pressable key={t} style={[styles.tabBtn, i > 0 && styles.tabDivider, tab === t && styles.tabOn]} onPress={() => setTab(t)}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>
              {t === 'settings' ? 'Settings' : t === 'shapes' ? 'Layouts' : t === 'tests' ? 'Test menu' : t === 'capture' ? 'Shortcuts' : t === 'magwrite' ? 'MagWrite' : 'Quick Tap'}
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
      ) : tab === 'quicktap' ? (
        <ScrollView {...SCROLL_PROPS}>
          <QuickTapTab s={s} />
        </ScrollView>
      ) : tab === 'shapes' ? (
        <ScrollView {...SCROLL_PROPS}>
          <LayoutsTab s={s} />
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
        <ToolbarButtons s={s} />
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
          hint="Double tap with exactly four fingers anywhere to turn the toolbar on or off."
          value={s.fourFingerToggle}
          onChange={v => updateSettings({ fourFingerToggle: v })}
        />

        <Section title="Moving" />
        {free ? (
          <Text style={styles.tabHint}>
            The Freeform layout is in use. Its buttons are moved in Layouts, so what's gray here and
            below has no effect with it.
          </Text>
        ) : null}
        <Choice
          label="Moving the toolbar"
          hint="Drag: move it with a finger right away. Long press: hold a finger on it for half a second first. Locked: it stays put. The pen never moves it."
          options={MOVE_MODES}
          value={s.moveMode}
          disabled={free && !s.quickAlone}
          onChange={v => updateSettings({ moveMode: v })}
        />

        <Toggle
          label="Magnet"
          hint="Let go near an edge or corner and the toolbar snaps flush against it. Off: it stays exactly where you drop it."
          value={s.magnet}
          disabled={free}
          onChange={v => updateSettings({ magnet: v })}
        />

        <Section title="Toolbar at the top of the screen" />
        <Text style={styles.tabHint}>
          Supernote opens its pull-down menu when a swipe starts at the very top of the screen, so a
          quick drag on a toolbar touching the top edge can open it. These two options make that
          less likely, and only matter while the toolbar is at the top. Turn on either one, both, or
          neither. With both off you can still move the toolbar from the top without opening the
          menu: press and hold it for half a second first before dragging.
        </Text>
        <Toggle
          label="Space at the top"
          hint="Keeps a small space between the toolbar and the top edge of the screen. This makes a drag on the toolbar less likely to open Supernote's pull-down menu, but it can still occur if swiping from too close to the edge."
          value={s.topGap}
          disabled={free}
          onChange={v => updateSettings({ topGap: v })}
        />
        <Toggle
          label="Pull tab at the top"
          hint="While the toolbar sits at the top, a small tab with a four-way arrow hangs under it. The tab goes away once the toolbar is moved down, unless Pull tab below is on. This is mostly a visual reminder of where to drag the toolbar from the top. The only differences: with Long press moving, dragging the tab skips the hold, and the tab is the only place the pen can drag the toolbar from."
          value={s.dragTab || !!s.pullTab}
          disabled={free || !!s.pullTab}
          onChange={v => updateSettings({ dragTab: v })}
        />
        <Toggle
          label="Pull tab"
          hint="(Wait! I actually like the pull tab! Please have it always showing.)"
          value={!!s.pullTab}
          disabled={free}
          onChange={v => updateSettings({ pullTab: v })}
        />

        <Section title="Settings screen" />
        <Toggle
          label="Double tap pull tab for Settings"
          hint={
            free
              ? 'The Freeform layout has no pull tab.'
              : s.dragTab || s.pullTab
              ? `Double tap the toolbar's pull tab with a finger or the pen to open this screen, or to close it again.${s.pullTab ? '' : ' With only Pull tab at the top on, the tab shows while the toolbar is at the top.'}`
              : 'Turn on Pull tab or Pull tab at the top first.'
          }
          value={s.tabForSettings}
          disabled={free || (!s.dragTab && !s.pullTab)}
          onChange={v => updateSettings({ tabForSettings: v })}
        />
        <Toggle
          label="Hold 2 seconds to open Settings"
          hint="Hold a finger still on the toolbar for 2 seconds to open this screen. Moving the finger first drags as usual."
          value={s.holdForSettings}
          onChange={v => updateSettings({ holdForSettings: v })}
        />
        <Toggle
          label="Hide toolbar while Settings is open"
          hint="The toolbar will stay visible over the Settings screen unless it's hidden. Having the toolbar visible can help with seeing changes made to the toolbar while still in Settings, without having to open and close Settings. The Settings page can be quickly toggled on and off with the Gear icon. This also counts for the standalone Quick Tap button."
          value={s.hideDuringSettings}
          onChange={v => updateSettings({ hideDuringSettings: v })}
        />

        <Section title="Eraser" />
        <Choice
          label="Default Eraser"
          hint="The eraser the toolbar starts with each time the plugin starts."
          options={DEFAULT_ERASERS}
          value={s.defaultEraser}
          onChange={v => updateSettings({ defaultEraser: v })}
        />
        <Text style={styles.hint}>
          {'The eraser panel (a second tap on the Eraser) has Erase All (undoable): NOTE\'s undo brings the page back; the selection box shows for a moment. ' +
            'And Clear page: everything goes at once, including hidden and off-page items. NOTE\'s undo can\'t bring it back, but Restore page in the same panel can, until the plugin restarts.'}
        </Text>

        <Section title="Custom buttons" />
        <View style={{ flexDirection: 'row' }}>
          {[0, 1, 2].map(i => (
            <View key={i} style={{ flex: 1, minWidth: 0, paddingRight: i < 2 ? 8 : 0 }}>
              <CustomEditor s={s} index={i} />
            </View>
          ))}
        </View>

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
            onPress={startUninstall}>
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
        <Text style={styles.diag}>Restore page: {getActionDiagnostics().restore}</Text>
        <Text style={styles.diag}>Restored shapes: {getActionDiagnostics().restoreShapes}</Text>
        <Text style={styles.diag}>Read permission: {getActionDiagnostics().permission}</Text>
        <Text style={styles.diag}>Write permission: {getActionDiagnostics().writePermission}</Text>
        <Text style={styles.diag}>Internet permission: {getActionDiagnostics().internetPermission}</Text>
        <Text style={styles.diag}>
          Pen hover over toolbar: {hover ? `${hover.events} events seen` : 'not read yet'}
        </Text>
        <Text style={styles.diag}>Fast screen mode while dragging: {hover?.fast ?? 'not read yet'}</Text>
        <Text style={styles.footer}>
          Test build 0.5.58. Uses unofficial Supernote system calls; a firmware update may break them.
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
  subRow: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginLeft: 12, paddingLeft: 20, borderLeftWidth: 2, borderColor: '#000' },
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
  stepBtn: { borderWidth: 1.5, borderColor: '#000', borderRadius: 8, width: 56, height: 48, alignItems: 'center', justifyContent: 'center' },
  stepText: { fontSize: 24, color: '#000' },
  stepValue: { fontSize: 20, color: '#000', width: 104, textAlign: 'center' },
  tryBox: { height: 170, maxWidth: 420, borderWidth: 1.5, borderColor: '#000', borderRadius: 8, marginTop: 10, overflow: 'hidden' },
  tryDot: { position: 'absolute', width: TRY_DOT, height: TRY_DOT, borderRadius: TRY_DOT / 2, backgroundColor: '#000' },
  drawBox: { borderWidth: 1.5, borderColor: '#000', borderRadius: 8, overflow: 'hidden' },
  tabHint: { fontSize: 16, color: '#444', paddingHorizontal: 24, paddingTop: 16 },
  testRow: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingTop: 8 },
  testBtn: { borderWidth: 1.5, borderColor: '#000', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8, margin: 4 },
  testBtnOn: { backgroundColor: '#000' },
  testBtnText: { fontSize: 16, color: '#000' },
  testBtnTextOn: { color: '#fff' },
  testNote: { fontSize: 15, color: '#000', paddingHorizontal: 20, paddingTop: 4 },
  testStatus: { fontSize: 15, color: '#000', fontWeight: 'bold', paddingHorizontal: 20, paddingTop: 8 },
  sendBox: { borderWidth: 1.2, borderColor: '#000', borderRadius: 8, marginHorizontal: 16, marginTop: 8, paddingBottom: 6 },
  noteRow: { flexDirection: 'row', alignItems: 'flex-start', marginHorizontal: 16, marginVertical: 4 },
  noteLabel: { fontSize: 16, color: '#000', paddingTop: 10, marginRight: 8 },
  noteInput: { flex: 1, minHeight: 96, borderWidth: 1.2, borderColor: '#000', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, fontSize: 16, color: '#000' },
  sendInput: { flex: 1, minWidth: 260, borderWidth: 1.2, borderColor: '#000', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, fontSize: 16, color: '#000', margin: 4 },
  testLine: { fontSize: 14, color: '#222', paddingHorizontal: 20, paddingVertical: 3 },
  testUnknown: { fontStyle: 'italic', color: '#000' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: TILES_SIDE, paddingVertical: 8 },
  tile: { margin: TILE_GAP / 2, padding: TILE_PAD, borderWidth: 1.2, borderColor: '#000', borderRadius: 10, alignItems: 'center' },
  tileOn: { borderWidth: 4 },
  tilePic: { alignItems: 'center', justifyContent: 'center' },
  autoPic: { fontSize: 18, color: '#000', textAlign: 'center' },
  udBtn: { position: 'absolute', borderColor: '#000', borderWidth: 1.2, alignItems: 'center', justifyContent: 'center' },
  udCount: { margin: 4, paddingVertical: 6, paddingHorizontal: 10, borderWidth: 1.2, borderColor: '#000', borderRadius: 8 },
  udCountOn: { borderWidth: 3.5 },
  udX: { position: 'absolute', height: 3, backgroundColor: '#000' },
  udCard: { position: 'absolute', borderWidth: 1.2, borderColor: '#000', borderRadius: 8, backgroundColor: '#fff', padding: 4 },
  udCardText: { fontSize: 13, color: '#000', textAlign: 'center' },
  udCardBtn: { marginHorizontal: 3, marginTop: 3, paddingVertical: 3, paddingHorizontal: 8, borderWidth: 1.2, borderColor: '#000', borderRadius: 6 },
  udCardX: { position: 'absolute', top: 6, right: 6, width: 26, height: 26, borderRadius: 13, borderWidth: 1.2, borderColor: '#000', backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  cardCorner: { position: 'absolute', bottom: 6, backgroundColor: '#fff', borderWidth: 1.2, borderColor: '#000', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  udLasso: { position: 'absolute', borderWidth: 2, borderColor: '#000', borderStyle: 'dashed' },
  udArea: { marginVertical: 8, borderWidth: 1.2, borderColor: '#000', borderRadius: 10, overflow: 'hidden' },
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
  quick: { flexDirection: 'row', alignItems: 'center', marginTop: 10, marginLeft: 24 },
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
