// "Best trolling areas": a 0–100 score for every temperature grid cell, from the downloaded data only. Pure maths.
import type { BreakCollection } from './breaks';
import type { Current } from './copernicus';
import { isotherm, smooth } from './fronts';
import type { LonLat } from './geo';
import { NODATA, toLonLat, type Grid } from './sst';

export interface Preset {
  name: string;
  low: number;
  high: number;
}
export const PRESETS: Preset[] = [
  { name: 'Striped marlin', low: 18.5, high: 23 },
  { name: 'Blue marlin', low: 21.5, high: 26 },
  { name: 'Yellowfin / mahimahi', low: 22, high: 27 },
];
/** Each 0–100. Only their sizes relative to each other matter. */
export interface Weights {
  temp: number;
  breaks: number;
  currents: number;
  stable: number;
}
export const WEIGHTS: Weights = { temp: 35, breaks: 30, currents: 20, stable: 15 };
export interface Range {
  lon: number;
  lat: number;
  nm: number;
}

export interface ScoreInput {
  grid: Grid;
  /** The day shown, then the other downloaded days. */
  breaks: BreakCollection;
  others: BreakCollection[];
  current?: Current;
  preset: Preset;
  weights: Weights;
  range?: Range;
}

/** Why a spot scored as it did. */
export interface Why {
  temp: number;
  /** 1 inside the band, falling to 0 at 1 °C outside it. */
  fit: number;
  /** Distance to the nearest break, and its size (°C across) and steepness (°C per km). */
  breakNm?: number;
  breakJump?: number;
  gradient?: number;
  /** 0–1, how sharply the current changes here. */
  edge: number;
  /** A current edge on a temperature break. */
  aligned: boolean;
  /** Downloaded days with a break in about the same place, this day included. */
  stableDays: number;
  days: number;
}
export interface Zone {
  /** 1 = best. */
  rank: number;
  score: number;
  at: LonLat;
  cells: number;
  why: Why;
}
export interface ScoreResult {
  width: number;
  height: number;
  west: number;
  north: number;
  step: number;
  /** 0–100 for each cell; 255 = land or outside the range. */
  score: Uint8Array;
  /** Zone rank of each highlighted cell, 0 = not highlighted. */
  zone: Uint16Array;
  threshold: number;
  zones: Zone[];
}

/** Highlight the top part of the water, but never water scoring under this: target temperature alone is not enough. */
export const TOP_SHARE = 0.1;
export const MIN_SCORE = 55;
/** Breaks smaller than this (°C across) are left out, as they are on the map by default. */
const MIN_JUMP = 0.5;
const shown = (c: BreakCollection): BreakCollection => ({ ...c, features: c.features.filter((f) => f.properties.jump >= MIN_JUMP) });
/** Smaller patches than this many cells (about 1 km² each) are left out. */
const MIN_CELLS = 30;
/** Breaks this close on another day count as "in the same place". */
const SAME_PLACE_KM = 3.7;
const KM_PER_NM = 1.852;

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

/** 1 inside the band, tapering to 0 over 1 °C outside it. */
export const tempFit = (t: number, { low, high }: Preset) => clamp(1 - Math.max(low - t, t - high, 0));

/** Strongest 0.5–2 nm from a break, a little less right on it, gone by 4 nm. */
export function breakProfile(nm: number) {
  if (nm < 0.5) return 0.75 + nm / 2;
  if (nm <= 2) return 1;
  return clamp(1 - (nm - 2) / 2);
}

/** Steeper breaks count for more: 0.05 °C/km is faint, 0.25 °C/km or more counts in full. */
export const steepness = (gradient: number) => clamp((gradient - 0.05) / 0.2, 0.15, 1);

/**
 * For every cell, the nearest of the marked cells and how far away it is in km.
 * Two passes that pass each neighbour's nearest mark along, checking the true distance each time.
 */
export function nearestMark(marks: Uint8Array, w: number, h: number, kmX: number, kmY: number) {
  const from = new Int32Array(w * h).fill(-1);
  const dist = new Float32Array(w * h).fill(Infinity);
  for (let i = 0; i < marks.length; i++) if (marks[i]) (from[i] = i), (dist[i] = 0);
  const pass = (offsets: number[][], y0: number, y1: number, dy: number, x0: number, x1: number, dx: number) => {
    for (let y = y0; y !== y1; y += dy)
      for (let x = x0; x !== x1; x += dx) {
        const i = y * w + x;
        for (const [ox, oy] of offsets) {
          const xx = x + ox;
          const yy = y + oy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const source = from[yy * w + xx];
          if (source < 0) continue;
          const d = Math.hypot((x - (source % w)) * kmX, (y - Math.floor(source / w)) * kmY);
          if (d < dist[i]) (dist[i] = d), (from[i] = source);
        }
      }
  };
  pass([[-1, 0], [-1, -1], [0, -1], [1, -1]], 0, h, 1, 0, w, 1);
  pass([[1, 0], [1, 1], [0, 1], [-1, 1]], h - 1, -1, -1, w - 1, -1, -1);
  // Once more each way catches the odd cell the first two passes miss.
  pass([[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]], 0, h, 1, 0, w, 1);
  pass([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]], h - 1, -1, -1, w - 1, -1, -1);
  return { from, dist };
}

/** Grid position (pixel centres at +0.5) of a longitude and latitude. */
const toPixel = (grid: Pick<Grid, 'west' | 'north' | 'step'>, lon: number, lat: number) => [
  (lon - grid.west) / grid.step + 0.5,
  (grid.north - lat) / grid.step + 0.5,
];

/** Mark the cells each break line passes through, with that line's number. */
function drawLines(grid: Grid, breaks: BreakCollection, line?: Int32Array) {
  const { width: w, height: h } = grid;
  const marks = new Uint8Array(w * h);
  breaks.features.forEach((f, n) => {
    const c = f.geometry.coordinates;
    for (let i = 1; i < c.length; i++) {
      const [x0, y0] = toPixel(grid, c[i - 1][0], c[i - 1][1]);
      const [x1, y1] = toPixel(grid, c[i][0], c[i][1]);
      const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2) + 1;
      for (let s = 0; s <= steps; s++) {
        const x = Math.floor(x0 + ((x1 - x0) * s) / steps);
        const y = Math.floor(y0 + ((y1 - y0) * s) / steps);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        marks[y * w + x] = 1;
        if (line) line[y * w + x] = n;
      }
    }
  });
  return marks;
}

/** 0–1 at each current grid point: how sharply speed or direction changes, plus water meeting. */
export function currentEdges({ u, v }: Pick<Current, 'u' | 'v'>): Float32Array {
  const { width: w, height: h, north, step } = u;
  const raw = new Float32Array(w * h).fill(NaN);
  const at = (f: Float32Array, x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? NaN : f[y * w + x]);
  for (let y = 0; y < h; y++) {
    const kmY = step * 111.195;
    const kmX = kmY * Math.cos(((north - y * step) * Math.PI) / 180);
    for (let x = 0; x < w; x++) {
      if (Number.isNaN(u.values[y * w + x])) continue;
      // Next to land the model's currents bend round the coast, which is not an edge worth fishing.
      let coast = false;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (Number.isNaN(at(u.values, x + i, y + j))) coast = true;
      if (coast) continue;
      // Differences across the point, falling back to one side next to land.
      const slope = (f: Float32Array, ax: number, ay: number, km: number) => {
        const here = f[y * w + x];
        const a = at(f, x + ax, y + ay);
        const b = at(f, x - ax, y - ay);
        if (!Number.isNaN(a) && !Number.isNaN(b)) return (a - b) / (2 * km);
        if (!Number.isNaN(a)) return (a - here) / km;
        if (!Number.isNaN(b)) return (here - b) / km;
        return 0;
      };
      const dudx = slope(u.values, 1, 0, kmX);
      const dvdx = slope(v.values, 1, 0, kmX);
      // Rows run north to south, so a step down the rows is a step south.
      const dudy = -slope(u.values, 0, 1, kmY);
      const dvdy = -slope(v.values, 0, 1, kmY);
      raw[y * w + x] = Math.hypot(dudx, dudy, dvdx, dvdy) + Math.max(0, -(dudx + dvdy));
    }
  }
  // Only the sharpest edges in this area count much: the sharpest twentieth in full, half as sharp a quarter.
  const sorted = Array.from(raw).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b);
  const top = sorted[Math.floor(sorted.length * 0.95)] || 1;
  return raw.map((n, i) => (Number.isNaN(u.values[i]) ? NaN : Number.isNaN(n) ? 0 : clamp(n / top) ** 2));
}

/** Bilinear blend of a coarse field, ignoring land points. */
function blend(values: Float32Array, field: Current['u'], lon: number, lat: number) {
  const x = (lon - field.west) / field.step;
  const y = (field.north - lat) / field.step;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  let sum = 0;
  let total = 0;
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const xx = x0 + i;
      const yy = y0 + j;
      if (xx < 0 || yy < 0 || xx >= field.width || yy >= field.height) continue;
      const v = values[yy * field.width + xx];
      if (Number.isNaN(v)) continue;
      const weight = (1 - Math.abs(x - xx)) * (1 - Math.abs(y - yy));
      sum += weight * v;
      total += weight;
    }
  return total > 0 ? sum / total : 0;
}

const nmBetween = (a: LonLat, b: LonLat) => {
  const k = Math.cos(((a[1] + b[1]) * Math.PI) / 360);
  return (Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * 60);
};

export function scoreWater(given: ScoreInput): ScoreResult {
  const input = { ...given, breaks: shown(given.breaks), others: given.others.map(shown) };
  const { grid, preset, weights, range } = input;
  const { width: w, height: h } = grid;
  const n = w * h;
  const midRow = h / 2;
  const kmY = grid.step * 111.195;
  const kmX = kmY * Math.cos(((grid.north - midRow * grid.step) * Math.PI) / 180);
  const temps = Float32Array.from(grid.values, (v) => (v === NODATA ? NaN : v / 1000));
  const soft = smooth(temps, w, h, 1.5);

  // Breaks on the day shown: which cells they cross, how steep they are there, and whether they stay put.
  const lineOf = new Int32Array(n).fill(-1);
  const marks = drawLines(grid, input.breaks, lineOf);
  const steep = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!marks[i]) continue;
    const x = i % w;
    const y = Math.floor(i / w);
    const at = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? NaN : soft[yy * w + xx]);
    const gx = (at(x + 2, y) - at(x - 2, y)) / (4 * kmX);
    const gy = (at(x, y + 2) - at(x, y - 2)) / (4 * kmY);
    steep[i] = Number.isNaN(gx) || Number.isNaN(gy) ? 0.1 : Math.hypot(gx, gy);
  }
  const stays = new Uint8Array(n);
  for (const other of input.others) {
    const near = nearestMark(drawLines(grid, other), w, h, kmX, kmY).dist;
    for (let i = 0; i < n; i++) if (marks[i] && near[i] <= SAME_PLACE_KM) stays[i]++;
  }
  const { from, dist } = nearestMark(marks, w, h, kmX, kmY);

  const edges = input.current && currentEdges(input.current);
  const total = weights.temp + weights.breaks + weights.currents + weights.stable || 1;
  const others = input.others.length;

  const score = new Uint8Array(n).fill(255);
  const parts = (i: number): Why & { value: number } => {
    const [lon, lat] = toLonLat(grid, (i % w) + 0.5, Math.floor(i / w) + 0.5);
    const fit = tempFit(temps[i], preset);
    const source = from[i];
    const nm = source < 0 ? Infinity : dist[i] / KM_PER_NM;
    const near = source < 0 ? 0 : breakProfile(nm);
    const line = source >= 0 ? input.breaks.features[lineOf[source]] : undefined;
    // Both how steep the break is here and how big a jump it is overall.
    const breakPart = line ? near * steepness(steep[source]) * clamp(line.properties.jump, 0.5, 1) : 0;
    const stablePart = others && source >= 0 ? (near * stays[source]) / others : 0;
    const edge = edges ? blend(edges, input.current!.u, lon, lat) : 0;
    const aligned = edge >= 0.5 && near >= 0.5;
    const currentPart = clamp(edge * (0.75 + 0.5 * near));
    let value =
      (weights.temp * fit + weights.breaks * breakPart + weights.currents * currentPart + weights.stable * stablePart) / total;
    // Water well outside the chosen temperatures never counts.
    if (weights.temp > 0 && fit === 0) value = 0;
    return {
      value: Math.round(value * 100),
      temp: temps[i],
      fit,
      breakNm: Number.isFinite(nm) ? nm : undefined,
      breakJump: line?.properties.jump,
      gradient: source >= 0 ? steep[source] : undefined,
      edge,
      aligned,
      stableDays: source >= 0 && near > 0 ? 1 + stays[source] : 1,
      days: others + 1,
    };
  };
  const inRange = (i: number) => {
    if (!range) return true;
    return nmBetween([range.lon, range.lat], toLonLat(grid, (i % w) + 0.5, Math.floor(i / w) + 0.5)) <= range.nm;
  };
  const raw = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) if (!Number.isNaN(temps[i]) && inRange(i)) raw[i] = parts(i).value;
  // Blended over a couple of km, so the zones are whole patches rather than speckle.
  const blended = smooth(raw, w, h, 2);
  const counted: number[] = [];
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(blended[i])) continue;
    score[i] = Math.round(blended[i]);
    counted.push(score[i]);
  }
  counted.sort((a, b) => a - b);
  const threshold = Math.max(MIN_SCORE, counted[Math.floor(counted.length * (1 - TOP_SHARE))] ?? 100);

  // Joined patches of the best water, best first.
  const zone = new Uint16Array(n);
  const found: { cells: number[]; best: number }[] = [];
  const seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (seen[i] || score[i] === 255 || score[i] < threshold) continue;
    const cells = [i];
    seen[i] = 1;
    let best = i;
    for (let k = 0; k < cells.length; k++) {
      const c = cells[k];
      if (score[c] > score[best]) best = c;
      const x = c % w;
      const y = Math.floor(c / w);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = yy * w + xx;
          if (seen[j] || score[j] === 255 || score[j] < threshold) continue;
          seen[j] = 1;
          cells.push(j);
        }
    }
    if (cells.length >= MIN_CELLS) found.push({ cells, best });
  }
  // Ranked by their best score, then by size.
  found.sort((a, b) => score[b.best] - score[a.best] || b.cells.length - a.cells.length);
  const zones = found.map(({ cells, best }, k): Zone => {
    for (const c of cells) zone[c] = k + 1;
    const { value: _raw, ...why } = parts(best);
    return { rank: k + 1, score: score[best], at: toLonLat(grid, (best % w) + 0.5, Math.floor(best / w) + 0.5), cells: cells.length, why };
  });
  return { width: w, height: h, west: grid.west, north: grid.north, step: grid.step, score, zone, threshold, zones };
}

/** The cell of a position, or -1 outside the grid. */
export function cellAt(r: Pick<ScoreResult, 'width' | 'height' | 'west' | 'north' | 'step'>, lon: number, lat: number) {
  const x = Math.round((lon - r.west) / r.step);
  const y = Math.round((r.north - lat) / r.step);
  return x < 0 || y < 0 || x >= r.width || y >= r.height ? -1 : y * r.width + x;
}

/** The parts of the lines that stay inside, longest first. */
function piecesInside(lines: LonLat[][], inside: (p: LonLat) => boolean) {
  const pieces: LonLat[][] = [];
  for (const line of lines) {
    let piece: LonLat[] = [];
    // Extra points every tenth of a mile or so, so long straight stretches are cut at the zone's edge.
    const dense: LonLat[] = line.slice(0, 1);
    for (let i = 1; i < line.length; i++) {
      const parts = Math.ceil(nmBetween(line[i - 1], line[i]) / 0.1);
      for (let k = 1; k <= parts; k++)
        dense.push([line[i - 1][0] + ((line[i][0] - line[i - 1][0]) * k) / parts, line[i - 1][1] + ((line[i][1] - line[i - 1][1]) * k) / parts]);
    }
    for (const p of dense) {
      if (inside(p)) piece.push(p);
      else if (piece.length) pieces.push(piece), (piece = []);
    }
    if (piece.length) pieces.push(piece);
  }
  const length = (l: LonLat[]) => l.reduce((s, p, i) => (i ? s + nmBetween(l[i - 1], p) : 0), 0);
  return pieces.filter((p) => p.length > 1).sort((a, b) => length(b) - length(a));
}

/** Trim a line to at most `nm` long, centred on the point nearest `centre`. */
function trim(line: LonLat[], centre: LonLat, nm: number): LonLat[] {
  let middle = 0;
  line.forEach((p, i) => nmBetween(p, centre) < nmBetween(line[middle], centre) && (middle = i));
  let a = middle;
  let b = middle;
  let length = 0;
  while (length < nm && (a > 0 || b < line.length - 1)) {
    const back = a > 0 ? nmBetween(line[a - 1], line[a]) : Infinity;
    const ahead = b < line.length - 1 ? nmBetween(line[b], line[b + 1]) : Infinity;
    if (back <= ahead) (length += back), a--;
    else (length += ahead), b++;
  }
  return line.slice(a, b + 1);
}

/**
 * A suggested run through a zone: along the best temperature break in it, or else along the
 * temperature edge through its best spot. At most 12 nm.
 */
export function planRun(result: ScoreResult, rank: number, grid: Grid, breaks: BreakCollection): LonLat[] | undefined {
  const zone = result.zones[rank - 1];
  if (!zone) return undefined;
  const { width: w, height: h } = result;
  // The zone, widened by about a mile so an edge along its side still counts.
  const near = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (result.zone[i] !== rank) continue;
    const x = i % w;
    const y = Math.floor(i / w);
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) near[yy * w + xx] = 1;
      }
  }
  const inside = ([lon, lat]: LonLat) => {
    const c = cellAt(result, lon, lat);
    return c >= 0 && near[c] === 1;
  };
  // Stronger breaks first, then longer.
  const lines = [...shown(breaks).features]
    .sort((a, b) => b.properties.jump - a.properties.jump)
    .map((f) => f.geometry.coordinates as LonLat[]);
  for (const line of lines) {
    const piece = piecesInside([line], inside)[0];
    if (piece && piece.length > 2) return trim(piece, zone.at, 12);
  }
  // No break: follow the temperature of the best spot across the zone.
  const temps = Float32Array.from(grid.values, (v) => (v === NODATA ? NaN : v / 1000));
  const c = cellAt(grid, zone.at[0], zone.at[1]);
  const level = temps[c];
  if (Number.isNaN(level)) return undefined;
  const soft = smooth(temps, grid.width, grid.height, 2);
  const edges = isotherm(soft, grid.width, grid.height, level).map((l) => l.map(([x, y]) => toLonLat(grid, x, y)));
  const piece = piecesInside(edges, inside)[0];
  return piece && trim(piece, zone.at, 12);
}
