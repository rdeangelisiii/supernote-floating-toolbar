// Quick Tap: tells which saved symbol a drawing is. Each drawing becomes a cloud of evenly spaced
// points, so the order and direction of its lines, how many there are, its size and its place don't
// matter; how it is turned does (− and | differ). The clouds are compared point by point, as in the
// $P recognizer (Vatavu, Anthony and Wobbrock, 2012). A symbol with Match direction on also needs each
// line to go the way it was saved (sameWay); the order of the lines still doesn't matter.

/** Lines as [x, y, x, y, …], in hundredths of a millimeter (any unit does, except for `tooSmall`). */
export type Drawing = number[][];

const N = 32; // points in a cloud
/**
 * How far off a drawing can be and still match (the average distance between points, in symbol
 * sizes): SPREAD times as far as the symbol's own samples are from each other, within these.
 */
const LEAST = 0.065, MOST = 0.1, SPREAD = 2;
/** The next best symbol has to be this much farther off, or it's a guess between two. */
const CLEARER = 1.15;
/** Match direction: the most of a line that can go the other way. */
const BACK = 0.17;
/** Another symbol this much nearer in shape is the one that was meant, even when it was drawn the wrong way. */
const MEANT = 0.03;
/** Two saved symbols nearer to each other than this are easily mixed up. */
const ALIKE = 0.09;

const span = (d: Drawing) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of d) {
    for (let i = 0; i + 1 < l.length; i += 2) {
      x0 = Math.min(x0, l[i]); x1 = Math.max(x1, l[i]);
      y0 = Math.min(y0, l[i + 1]); y1 = Math.max(y1, l[i + 1]);
    }
  }
  return { x0, y0, x1, y1, size: Math.max(x1 - x0, y1 - y0) };
};

/** Under 1.5 mm both ways: a dot, not a symbol. */
export function tooSmall(d: Drawing): boolean {
  return !(span(d).size >= 150);
}

/** A drawing to keep: its lines in a box of 100 across, with no more points than needed. */
export function compact(d: Drawing): Drawing {
  const b = span(d), k = 100 / (b.size || 1);
  return d.map(l => {
    const out: number[] = [];
    for (let i = 0; i + 1 < l.length; i += 2) {
      const x = Math.round((l[i] - b.x0) * k), y = Math.round((l[i + 1] - b.y0) * k), n = out.length;
      const last = i + 3 >= l.length;
      if (n === 0 || Math.hypot(x - out[n - 2], y - out[n - 1]) >= (last ? 1 : 3)) out.push(x, y);
    }
    return out;
  });
}

/** A cloud, with which line each point is on and which way the pen went there (length 1, or 0 if unknown). */
interface Flow { pts: number[]; line: number[]; way: number[] }

/** N points evenly along all its lines, its longer side 1, around the middle of its points. */
export const cloud = (d: Drawing): number[] => flow(d).pts;

function flow(d: Drawing): Flow {
  const lines = d.filter(l => l.length >= 2);
  let total = 0;
  for (const l of lines) for (let i = 2; i + 1 < l.length; i += 2) total += Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]);
  const step = total / (N - 1), pts: number[] = [], line: number[] = [];
  let next = 0, gone = 0; // how far along the next point is, and how far we are
  lines.forEach((l, at) => {
    for (let i = 2; i + 1 < l.length; i += 2) {
      const ax = l[i - 2], ay = l[i - 1], len = Math.hypot(l[i] - ax, l[i + 1] - ay);
      while (len > 0 && next <= gone + len + 1e-9 && pts.length < 2 * N) {
        const f = Math.min(1, (next - gone) / len);
        pts.push(ax + (l[i] - ax) * f, ay + (l[i + 1] - ay) * f);
        line.push(at);
        next += step;
      }
      gone += len;
    }
  });
  if (pts.length === 0) pts.push(lines[0]?.[0] ?? 0, lines[0]?.[1] ?? 0);
  while (pts.length < 2 * N) pts.push(pts[pts.length - 2], pts[pts.length - 1]);
  while (line.length < N) line.push(line[line.length - 1] ?? 0);
  const way: number[] = [];
  for (let i = 0; i < N; i++) {
    const a = line[i - 1] === line[i] ? i - 1 : i, b = line[i + 1] === line[i] ? i + 1 : i;
    const dx = pts[2 * b] - pts[2 * a], dy = pts[2 * b + 1] - pts[2 * a + 1], len = Math.hypot(dx, dy) || 1;
    way.push(dx / len, dy / len);
  }
  const size = span([pts]).size || 1;
  let mx = 0, my = 0;
  for (let i = 0; i < 2 * N; i += 2) { mx += pts[i] / N; my += pts[i + 1] / N; }
  return { pts: pts.map((v, i) => (v - (i % 2 ? my : mx)) / size), line, way };
}

/**
 * Whether every line of a goes the way b goes there. Each point looks at the nearest one of b, where one
 * that goes the other way counts as a bit farther off (a line drawn back over itself has both).
 */
function along(a: Flow, b: Flow): boolean {
  const sum: number[] = [], n: number[] = [];
  let back = 0;
  for (let i = 0; i < N; i++) {
    let best = Infinity, same = 0;
    for (let j = 0; j < N; j++) {
      const dx = a.pts[2 * i] - b.pts[2 * j], dy = a.pts[2 * i + 1] - b.pts[2 * j + 1];
      const dot = a.way[2 * i] * b.way[2 * j] + a.way[2 * i + 1] * b.way[2 * j + 1];
      const q = dx * dx + dy * dy + 0.005 * (1 - dot) * (1 - dot);
      if (q < best) { best = q; same = dot; }
    }
    if (same < -0.3) back++;
    sum[a.line[i]] = (sum[a.line[i]] ?? 0) + same;
    n[a.line[i]] = (n[a.line[i]] ?? 0) + 1;
  }
  // A line partly drawn over itself goes both ways there, so only some of it goes back when it's drawn
  // the other way (over 20% of the points; the right way it's under 13%). A dot has no direction.
  return back <= BACK * N && sum.every((v, l) => n[l] < 2 || v / n[l] > 0.2);
}

/** Whether two drawings of the same shape were drawn in the same direction. */
const sameWay = (a: Flow, b: Flow) => along(a, b) && along(b, a);

/** Whether the samples of one symbol were all drawn in the same direction. */
export function oneDirection(samples: Drawing[]): boolean {
  const f = samples.map(flow);
  return f.every((a, i) => f.slice(i + 1).every(b => sameWay(a, b)));
}

/** A kept drawing (see compact) with an arrowhead at the end of each line, to show its direction. */
export function withArrows(d: Drawing): Drawing {
  const heads = d.flatMap(l => {
    const n = l.length, x = l[n - 2], y = l[n - 1];
    let i = n - 4;
    while (i > 0 && Math.hypot(x - l[i], y - l[i + 1]) < 12) i -= 2; // the way it goes at its end
    if (i < 0 || (x === l[i] && y === l[i + 1])) return [];
    const a = Math.atan2(y - l[i + 1], x - l[i]);
    const side = (turn: number) => [Math.round(x - 20 * Math.cos(a + turn)), Math.round(y - 20 * Math.sin(a + turn))];
    return [[...side(0.55), x, y, ...side(-0.55)]];
  });
  return [...d, ...heads];
}

const WEIGHTS = (N * (N + 1)) / 2 / N; // of all points together

function oneWay(a: number[], b: number[], start: number, stop: number): number {
  const used = new Uint8Array(N);
  let sum = 0;
  for (let k = 0; k < N; k++) {
    const i = (start + k) % N;
    let best = Infinity, at = 0;
    for (let j = 0; j < N; j++) {
      if (used[j]) continue;
      const dx = a[2 * i] - b[2 * j], dy = a[2 * i + 1] - b[2 * j + 1], q = dx * dx + dy * dy;
      if (q < best) { best = q; at = j; }
    }
    used[at] = 1;
    sum += (1 - k / N) * Math.sqrt(best);
    if (sum >= stop) return stop;
  }
  return sum;
}

/** How far apart two clouds are: the average distance between their points, in symbol sizes. */
export function apart(a: number[], b: number[]): number {
  let best = Infinity;
  for (let s = 0; s < N; s += 5) best = Math.min(best, oneWay(a, b, s, best), oneWay(b, a, s, best));
  return best / WEIGHTS;
}

/** How near a match is, for people: 100% is exact; what's just near enough is 60%. */
export function percent(m: { distance: number; limit: number }): number {
  return Math.max(0, Math.min(100, Math.round(100 - (m.distance / m.limit) * 40)));
}

/** How far off a drawing can be and still be this symbol. */
function limitOf(clouds: number[][]): number {
  const all: number[] = [];
  clouds.forEach((a, i) => clouds.slice(i + 1).forEach(b => all.push(apart(a, b))));
  const mean = all.length ? all.reduce((x, y) => x + y, 0) / all.length : MOST / SPREAD;
  return Math.max(LEAST, Math.min(MOST, SPREAD * mean));
}

// The clouds of saved symbols, worked out once: their samples don't change.
const ready = new WeakMap<Drawing[], { flows: Flow[]; clouds: number[][]; limit: number }>();
function prepared(s: Saved) {
  let p = ready.get(s.samples);
  if (!p) {
    const flows = s.samples.map(flow), clouds = flows.map(f => f.pts);
    p = { flows, clouds, limit: limitOf(clouds) };
    ready.set(s.samples, p);
  }
  return p;
}

export interface Saved {
  samples: Drawing[];
  directed?: boolean; // Match direction: the lines have to go the same way too
}
export interface Match {
  index: number; // the symbol it is, or -1
  nearest: number; // the one it's most like, even if not enough (-1: none saved)
  distance: number;
  limit: number; // the farthest it could be off
  why?: 'small' | 'none' | 'far' | 'between' | 'direction'; // direction: the nearest one's shape, drawn another way
}

/** Which of the saved symbols a drawing is. */
export function match(d: Drawing, saved: Saved[]): Match {
  if (tooSmall(d)) return { index: -1, nearest: -1, distance: 1, limit: MOST, why: 'small' };
  if (saved.length === 0) return { index: -1, nearest: -1, distance: 1, limit: MOST, why: 'none' };
  const f = flow(d);
  const all = saved.map((s, index) => {
    const p = prepared(s);
    return {
      index, limit: p.limit, directed: !!s.directed,
      distance: Math.min(...p.clouds.map(x => apart(f.pts, x))),
      right: !s.directed || p.flows.some(x => sameWay(f, x)), // drawn the right way for it
    };
  }).sort((a, b) => a.distance - b.distance);
  type One = (typeof all)[number];
  const alike = (a: One, b: One) => prepared(saved[a.index]).clouds.some(x => prepared(saved[b.index]).clouds.some(y => apart(x, y) < ALIKE));
  const answer = (o: One, why?: Match['why']): Match => ({ index: why ? -1 : o.index, nearest: o.index, distance: o.distance, limit: o.limit, why });
  const near = all.filter(o => o.distance <= o.limit);
  const wrongWay = near.find(o => !o.right), fits = near.filter(o => o.right);
  if (fits.length === 0) return wrongWay ? answer(wrongWay, 'direction') : answer(all[0], 'far');
  let best = fits[0];
  // Another symbol isn't meant when it's really this one's shape, only drawn the wrong way.
  if (wrongWay && wrongWay.distance < best.distance && (best.distance - wrongWay.distance > MEANT || !alike(wrongWay, best))) return answer(wrongWay, 'direction');
  // Of two with the same shape, the one that asks for this direction.
  if (!best.directed) {
    const closer = fits.find(o => o.directed && alike(o, best));
    if (closer) best = closer;
  }
  const rival = all.find(o => o.index !== best.index && o.right && !(best.directed && !o.directed && alike(o, best)));
  const between = rival && rival.distance < best.distance * CLEARER && rival.distance - best.distance < 0.02;
  return answer(best, between ? 'between' : undefined);
}

/** The saved symbol that new samples are too much like, or -1. With Match direction on for both, one drawn another way isn't. */
export function tooAlike(samples: Drawing[], saved: Saved[], directed = false): number {
  const flows = samples.map(flow), mine = flows.map(f => f.pts);
  let best: number = ALIKE, at = -1;
  saved.forEach((s, i) => {
    if (directed && s.directed && !prepared(s).flows.some(a => flows.some(b => sameWay(a, b)))) return;
    for (const c of prepared(s).clouds) {
      for (const m of mine) {
        const q = apart(m, c);
        if (q < best) { best = q; at = i; }
      }
    }
  });
  return at;
}

/** Whether the samples of one symbol don't look like each other: one of them isn't near any other. */
export function uneven(samples: Drawing[]): boolean {
  const c = samples.map(cloud);
  return c.some((a, i) => Math.min(...c.filter((_, j) => j !== i).map(b => apart(a, b))) > MOST);
}
