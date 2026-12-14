// Streamlines: lines that follow the water, evenly spaced on screen at every zoom.
import type { Current } from './copernicus';
import type { Field } from './ocean';

const KNOTS = 1.94384;
/** Screen pixels between neighbouring lines, and along each step of a line. */
const SPACING = 46;
const STEP = 4;
/** "Unusually fast": in the top tenth within this distance, and at least this quick. */
const NEARBY_KM = 50;
const MIN_STRONG_KN = 0.3;

/** Speed and direction between grid points. Undefined on land (nearest point has no value). */
export function sample({ u, v }: Pick<Current, 'u' | 'v'>, lon: number, lat: number): { u: number; v: number } | undefined {
  const { width, height, west, north, step } = u;
  const x = (lon - west) / step;
  const y = (north - lat) / step;
  const col = Math.round(x);
  const row = Math.round(y);
  if (col < 0 || col >= width || row < 0 || row >= height || Number.isNaN(u.values[row * width + col])) return undefined;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  let east = 0;
  let north_ = 0;
  let total = 0;
  for (const [i, j] of [[x0, y0], [x0 + 1, y0], [x0, y0 + 1], [x0 + 1, y0 + 1]]) {
    if (i < 0 || i >= width || j < 0 || j >= height) continue;
    const at = j * width + i;
    if (Number.isNaN(u.values[at])) continue;
    const weight = (1 - Math.abs(x - i)) * (1 - Math.abs(y - j));
    east += weight * u.values[at];
    north_ += weight * v.values[at];
    total += weight;
  }
  return total > 0 ? { u: east / total, v: north_ / total } : undefined;
}

/** 1 where the water is noticeably faster than the water around it. */
export function fastSpots(u: Field, v: Field): Float32Array {
  const { width, height, north, step, values } = u;
  const speed = values.map((e, i) => Math.hypot(e, v.values[i]) * KNOTS);
  const rows = Math.round(NEARBY_KM / (step * 111));
  const cols = Math.round(NEARBY_KM / (step * 111 * Math.cos(((north - (height * step) / 2) * Math.PI) / 180)));
  return speed.map((mine, at) => {
    if (!(mine >= MIN_STRONG_KN)) return 0;
    const x = at % width;
    const y = Math.floor(at / width);
    let sea = 0;
    let faster = 0;
    for (let j = Math.max(0, y - rows); j <= Math.min(height - 1, y + rows); j++) {
      for (let i = Math.max(0, x - cols); i <= Math.min(width - 1, x + cols); i++) {
        const other = speed[j * width + i];
        if (Number.isNaN(other)) continue;
        sea++;
        if (other > mine) faster++;
      }
    }
    return faster <= sea * 0.1 ? 1 : 0;
  });
}

export interface View {
  west: number;
  south: number;
  east: number;
  north: number;
  zoom: number;
}
interface Point {
  x: number;
  y: number;
  lon: number;
  lat: number;
  knots: number;
  toward: number;
}

/** The lines and arrowheads for one view. */
export function streamlines(current: Current, fast: Float32Array, view: View) {
  const world = 512 * 2 ** view.zoom;
  const toX = (lon: number) => ((lon + 180) / 360) * world;
  const toY = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world;
  const left = toX(view.west);
  const right = toX(view.east);
  const top = toY(view.north);
  const bottom = toY(view.south);

  const point = (x: number, y: number): (Point & { dx: number; dy: number }) | undefined => {
    if (x < left || x > right || y < top || y > bottom) return undefined;
    const lon = (x / world) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) * 180) / Math.PI;
    const flow = sample(current, lon, lat);
    if (!flow) return undefined;
    const speed = Math.hypot(flow.u, flow.v);
    if (speed < 0.005) return undefined;
    const toward = ((Math.atan2(flow.u, flow.v) * 180) / Math.PI + 360) % 360;
    return { x, y, lon, lat, knots: speed * KNOTS, toward, dx: flow.u / speed, dy: -flow.v / speed };
  };

  // Points already drawn, bucketed so near neighbours are quick to find.
  const buckets = new Map<string, { x: number; y: number; line: number; i: number }[]>();
  const crowded = (x: number, y: number, gap: number, line = -1, i = 0) => {
    const bx = Math.floor(x / SPACING);
    const by = Math.floor(y / SPACING);
    for (let a = bx - 1; a <= bx + 1; a++) {
      for (let b = by - 1; b <= by + 1; b++) {
        for (const p of buckets.get(`${a},${b}`) ?? []) {
          // A line may sit beside its own last few steps, but not circle back onto itself.
          if (p.line === line && Math.abs(p.i - i) < SPACING / STEP) continue;
          if ((p.x - x) ** 2 + (p.y - y) ** 2 < gap * gap) return true;
        }
      }
    }
    return false;
  };
  const remember = (x: number, y: number, line: number, i: number) => {
    const key = `${Math.floor(x / SPACING)},${Math.floor(y / SPACING)}`;
    const list = buckets.get(key);
    if (list) list.push({ x, y, line, i });
    else buckets.set(key, [{ x, y, line, i }]);
  };

  const lines: Point[][] = [];
  const trace = (sx: number, sy: number) => {
    const seed = point(sx, sy);
    if (!seed || crowded(sx, sy, SPACING * 0.95)) return;
    const id = lines.length;
    remember(sx, sy, id, 0);
    const half = (sign: 1 | -1) => {
      const out: Point[] = [];
      let p = seed;
      for (let n = 1; n <= 150; n++) {
        const mid = point(p.x + (sign * p.dx * STEP) / 2, p.y + (sign * p.dy * STEP) / 2);
        const next = mid && point(p.x + sign * mid.dx * STEP, p.y + sign * mid.dy * STEP);
        if (!next || crowded(next.x, next.y, SPACING * 0.5, id, sign * n)) break;
        remember(next.x, next.y, id, sign * n);
        out.push((p = next));
      }
      return out;
    };
    const line = [...half(-1).reverse(), seed, ...half(1)];
    if (line.length > 4) lines.push(line);
  };

  // Seeds on a grid fixed to the chart, then beside each new line so the gaps fill evenly.
  let done = 0;
  for (let y = Math.ceil(top / SPACING) * SPACING; y <= bottom; y += SPACING) {
    for (let x = Math.ceil(left / SPACING) * SPACING; x <= right; x += SPACING) {
      trace(x, y);
      for (; done < lines.length; done++) {
        const line = lines[done];
        for (let i = 0; i < line.length; i += SPACING / 4) {
          const p = line[Math.floor(i)];
          const a = (p.toward * Math.PI) / 180;
          for (const side of [1, -1]) trace(p.x + side * Math.cos(a) * SPACING, p.y + side * Math.sin(a) * SPACING);
        }
      }
    }
  }

  const speeds: GeoJSON.Feature[] = [];
  const arrows: GeoJSON.Feature[] = [];
  const isFast = (p: Point) => (sample({ u: { ...current.u, values: fast }, v: current.v }, p.lon, p.lat)?.u ?? 0) >= 0.5;
  for (const line of lines) {
    const strong = line.map(isFast);
    // Short pieces, so colour and width can change along the line.
    for (let from = 0; from < line.length - 1; ) {
      let to = from + 1;
      while (to < line.length - 1 && to - from < 6 && strong[to] === strong[from]) to++;
      const piece = line.slice(from, to + 1);
      speeds.push({
        type: 'Feature',
        properties: { knots: piece.reduce((s, p) => s + p.knots, 0) / piece.length, fast: strong[from] },
        geometry: { type: 'LineString', coordinates: piece.map((p) => [p.lon, p.lat]) },
      });
      from = to;
    }
    for (let i = Math.min(18, Math.floor(line.length / 2)); i < line.length; i += 36) {
      const p = line[i];
      arrows.push({
        type: 'Feature',
        properties: { knots: p.knots, toward: p.toward, fast: strong[i] },
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      });
    }
  }
  const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
  return { lines: collection(speeds), arrows: collection(arrows) };
}
