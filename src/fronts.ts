// Find temperature breaks and isotherms in a grid, as smooth vector lines. Pure maths.

export type Point = [number, number];
export type Line = Point[];
/** Width and height of a grid cell in km, for a row. */
export type CellSize = (row: number) => [dxKm: number, dyKm: number];

/** Gaussian blur that ignores NaN (land) and leaves NaN where it was. */
export function smooth(v: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.ceil(sigma * 2.5);
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const sum = new Float64Array(v.length);
  const weight = new Float64Array(v.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let d = -r; d <= r; d++) {
        const xx = x + d;
        if (xx < 0 || xx >= w) continue;
        const s = v[y * w + xx];
        if (Number.isNaN(s)) continue;
        sum[y * w + x] += s * k[d + r];
        weight[y * w + x] += k[d + r];
      }
  const out = new Float32Array(v.length).fill(NaN);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (Number.isNaN(v[y * w + x])) continue;
      let s = 0;
      let n = 0;
      for (let d = -r; d <= r; d++) {
        const yy = y + d;
        if (yy < 0 || yy >= h) continue;
        s += sum[yy * w + x] * k[d + r];
        n += weight[yy * w + x] * k[d + r];
      }
      out[y * w + x] = s / n;
    }
  return out;
}

/** Douglas-Peucker: drop points that lie within `tolerance` of the line through their neighbours. */
export function simplify(line: Line, tolerance: number): Line {
  if (line.length < 3) return line.slice();
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = line[a];
    const dx = line[b][0] - ax;
    const dy = line[b][1] - ay;
    const length = Math.hypot(dx, dy);
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = line[i];
      const d = length ? Math.abs(dy * (px - ax) - dx * (py - ay)) / length : Math.hypot(px - ax, py - ay);
      if (d > worst) (worst = d), (at = i);
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

/** Chaikin corner cutting. The two ends stay where they are (closed loops stay closed). */
export function chaikin(line: Line, passes: number): Line {
  let out = line;
  for (let p = 0; p < passes && out.length > 2; p++) {
    const closed = out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1];
    const next: Line = closed ? [] : [out[0]];
    for (let i = 0; i < out.length - 1; i++) {
      const [ax, ay] = out[i];
      const [bx, by] = out[i + 1];
      next.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by], [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
    }
    next.push(closed ? next[0] : out[out.length - 1]);
    out = next;
  }
  return out;
}

/** Join neighbouring ridge pixels into lines, carrying straight on through junctions. */
function chain(ridge: Set<number>, w: number): number[][] {
  const links = new Map<number, number[]>();
  const link = (a: number, b: number) => (links.get(a) ?? links.set(a, []).get(a)!).push(b);
  for (const i of ridge)
    for (const o of [1, w, w - 1, w + 1]) {
      if (!ridge.has(i + o)) continue;
      // Skip a diagonal when two straight steps already join the same pixels.
      if (o === w - 1 && (ridge.has(i - 1) || ridge.has(i + w))) continue;
      if (o === w + 1 && (ridge.has(i + 1) || ridge.has(i + w))) continue;
      link(i, i + o);
      link(i + o, i);
    }
  const used = new Set<string>();
  const id = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const free = (a: number) => (links.get(a) ?? []).filter((b) => !used.has(id(a, b)));
  const paths: number[][] = [];
  const walk = (start: number) => {
    while (free(start).length) {
      const path = [start];
      let at = start;
      for (;;) {
        const options = free(at);
        if (!options.length) break;
        const back = path[Math.max(0, path.length - 4)];
        const hx = (at % w) - (back % w);
        const hy = Math.floor(at / w) - Math.floor(back / w);
        const ahead = (b: number) => {
          const sx = (b % w) - (at % w);
          const sy = Math.floor(b / w) - Math.floor(at / w);
          return (hx * sx + hy * sy) / (Math.hypot(sx, sy) * (Math.hypot(hx, hy) || 1));
        };
        const next = options.reduce((a, b) => (ahead(b) > ahead(a) ? b : a));
        used.add(id(at, next));
        path.push(next);
        at = next;
      }
      paths.push(path);
    }
  };
  for (const [node, to] of links) if (to.length === 1) walk(node); // from the loose ends first
  for (const node of links.keys()) walk(node); // then loops and leftovers
  return paths;
}

export interface Break {
  /** Pixel coordinates; pixel centres are at +0.5. */
  line: Line;
  lengthKm: number;
  /** Typical temperatures either side of the line, and the difference. */
  warm: number;
  cold: number;
  jump: number;
}

export interface BreakOptions {
  sigma: number;
  /** °C per km needed to start a line, and to keep following it. */
  high: number;
  low: number;
  minLengthKm: number;
  /** How far either side of the line the temperatures are compared. */
  sideKm: number;
}

// high, low and sideKm were tuned on MUR for 11 Dec 2026 to give a handful of lines, not a web of them.
export const DEFAULTS: BreakOptions = { sigma: 1.5, high: 0.1, low: 0.05, minLengthKm: 3 * 1.852, sideKm: 8 };

const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];

/** Canny-style breaks: smooth, gradient in °C/km, thin to the ridge, hysteresis, chain, smooth the lines. */
export function findBreaks(temps: Float32Array, w: number, h: number, cell: CellSize, opt = DEFAULTS): Break[] {
  const t = smooth(temps, w, h, opt.sigma);
  const gx = new Float32Array(t.length);
  const gy = new Float32Array(t.length);
  const mag = new Float32Array(t.length);
  for (let y = 2; y < h - 2; y++) {
    const [dx, dy] = cell(y);
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      // Keep two cells clear of land, so coastlines never look like breaks.
      let land = false;
      for (let j = -2; j <= 2 && !land; j++)
        for (let k = -2; k <= 2; k++) if (Number.isNaN(temps[i + j * w + k])) { land = true; break; }
      if (land) continue;
      const a = t[i - w - 1], b = t[i - w], c = t[i - w + 1];
      const d = t[i - 1], f = t[i + 1];
      const g = t[i + w - 1], k = t[i + w], l = t[i + w + 1];
      gx[i] = (c + 2 * f + l - a - 2 * d - g) / (8 * dx);
      gy[i] = (g + 2 * k + l - a - 2 * b - c) / (8 * dy);
      mag[i] = Math.hypot(gx[i], gy[i]);
    }
  }

  // Keep only the crest of each gradient, and note where the peak sits between pixels.
  const crest = new Uint8Array(t.length);
  const px = new Float32Array(t.length);
  const py = new Float32Array(t.length);
  for (let y = 3; y < h - 3; y++) {
    const [dx, dy] = cell(y);
    for (let x = 3; x < w - 3; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < opt.low) continue;
      const angle = ((Math.atan2(gy[i] * dy, gx[i] * dx) * 180) / Math.PI + 180) % 180;
      const [sx, sy] = angle < 22.5 || angle >= 157.5 ? [1, 0] : angle < 67.5 ? [1, 1] : angle < 112.5 ? [0, 1] : [-1, 1];
      const before = mag[i - sy * w - sx];
      const after = mag[i + sy * w + sx];
      if (m < before || m <= after) continue;
      const shift = (0.5 * (before - after)) / (before - 2 * m + after || 1);
      crest[i] = 1;
      px[i] = x + 0.5 + shift * sx;
      py[i] = y + 0.5 + shift * sy;
    }
  }

  // Hysteresis: follow weaker crest only where it connects to a strong one.
  const ridge = new Set<number>();
  const queue: number[] = [];
  for (let i = 0; i < t.length; i++) if (crest[i] && mag[i] >= opt.high) ridge.add(i), queue.push(i);
  while (queue.length) {
    const i = queue.pop()!;
    for (const o of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1])
      if (crest[i + o] && !ridge.has(i + o)) ridge.add(i + o), queue.push(i + o);
  }

  const sample = (x: number, y: number) => {
    const col = Math.floor(x);
    const row = Math.floor(y);
    return col < 0 || col >= w || row < 0 || row >= h ? NaN : temps[row * w + col];
  };

  const breaks: Break[] = [];
  for (const path of chain(ridge, w)) {
    const line: Line = path.map((i) => [px[i], py[i]]);
    let lengthKm = 0;
    for (let n = 1; n < line.length; n++) {
      const [dx, dy] = cell(Math.floor(line[n][1]));
      lengthKm += Math.hypot((line[n][0] - line[n - 1][0]) * dx, (line[n][1] - line[n - 1][1]) * dy);
    }
    if (lengthKm < opt.minLengthKm) continue;
    const warm: number[] = [];
    const cold: number[] = [];
    const jump: number[] = [];
    for (const i of path) {
      const [dx, dy] = cell(Math.floor(py[i]));
      // Step across the line, towards warmer water and then towards colder.
      const sx = (opt.sideKm * gx[i]) / mag[i] / dx;
      const sy = (opt.sideKm * gy[i]) / mag[i] / dy;
      const a = sample(px[i] + sx, py[i] + sy);
      const b = sample(px[i] - sx, py[i] - sy);
      if (Number.isNaN(a) || Number.isNaN(b)) continue;
      warm.push(a);
      cold.push(b);
      jump.push(a - b);
    }
    if (jump.length < 3) continue;
    breaks.push({ line: chaikin(simplify(line, 0.3), 3), lengthKm, warm: median(warm), cold: median(cold), jump: median(jump) });
  }
  return breaks;
}

/** Smooth contour lines at one temperature (marching squares), in pixel coordinates. */
export function isotherm(v: Float32Array, w: number, h: number, level: number): Line[] {
  // A crossing is identified by the grid edge it sits on, so neighbouring cells join up exactly.
  const points = new Map<number, Point>();
  const links = new Map<number, number[]>();
  const cross = (x0: number, y0: number, x1: number, y1: number) => {
    const a = v[y0 * w + x0];
    const b = v[y1 * w + x1];
    if (a >= level === b >= level) return undefined;
    const key = 2 * (Math.min(y0, y1) * w + Math.min(x0, x1)) + (y0 === y1 ? 0 : 1);
    const f = (level - a) / (b - a);
    points.set(key, [x0 + f * (x1 - x0) + 0.5, y0 + f * (y1 - y0) + 0.5]);
    return key;
  };
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const corners = [v[y * w + x], v[y * w + x + 1], v[(y + 1) * w + x], v[(y + 1) * w + x + 1]];
      if (corners.some(Number.isNaN)) continue;
      const cuts = [cross(x, y, x + 1, y), cross(x + 1, y, x + 1, y + 1), cross(x + 1, y + 1, x, y + 1), cross(x, y + 1, x, y)]
        .filter((c) => c !== undefined);
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        for (const [a, b] of [[cuts[c], cuts[c + 1]], [cuts[c + 1], cuts[c]]])
          (links.get(a) ?? links.set(a, []).get(a)!).push(b);
      }
    }
  const lines: Line[] = [];
  const walk = (start: number) => {
    const line: Line = [points.get(start)!];
    let at = start;
    for (let next = links.get(at)?.pop(); next !== undefined; next = links.get(at)?.pop()) {
      const back = links.get(next)!;
      back.splice(back.indexOf(at), 1);
      line.push(points.get(next)!);
      at = next;
    }
    if (line.length > 1) lines.push(chaikin(simplify(line, 0.3), 2));
  };
  for (const [node, to] of links) if (to.length === 1) walk(node);
  for (const [node, to] of links) if (to.length) walk(node);
  return lines;
}
