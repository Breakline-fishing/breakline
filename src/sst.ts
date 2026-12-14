// The temperature grid as downloaded: exact values on MUR's own 0.01° points. Pure functions.

export const NODATA = -32768;

export interface Grid {
  width: number;
  height: number;
  /** Position of the first value: the north-west corner point. */
  west: number;
  north: number;
  step: number;
  /** Thousandths of a degree Celsius, rows from north to south. NODATA = land. */
  values: Int16Array;
}

export const toCelsius = (grid: Grid): Float32Array =>
  Float32Array.from(grid.values, (v) => (v === NODATA ? NaN : v / 1000));

/** The stored value at the nearest grid point, or undefined on land or outside the area. */
export function valueAt(grid: Grid, lon: number, lat: number): number | undefined {
  const col = Math.round((lon - grid.west) / grid.step);
  const row = Math.round((grid.north - lat) / grid.step);
  if (col < 0 || col >= grid.width || row < 0 || row >= grid.height) return undefined;
  const v = grid.values[row * grid.width + col];
  return v === NODATA ? undefined : v / 1000;
}

/** How fast the temperature changes around a point, in °C per km, over a 2 km stencil either way. */
export function gradientAt(grid: Grid, lon: number, lat: number): number | undefined {
  const [dx, dy] = cellKm(grid, Math.round((grid.north - lat) / grid.step));
  const reach = 2 * grid.step;
  const e = valueAt(grid, lon + reach, lat);
  const w = valueAt(grid, lon - reach, lat);
  const n = valueAt(grid, lon, lat + reach);
  const s = valueAt(grid, lon, lat - reach);
  if (e === undefined || w === undefined || n === undefined || s === undefined) return undefined;
  return Math.hypot((e - w) / (4 * dx), (n - s) / (4 * dy));
}

/** Longitude and latitude of a position in grid pixels, where pixel centres are at +0.5. */
export const toLonLat = (grid: Pick<Grid, 'west' | 'north' | 'step'>, x: number, y: number): [number, number] => [
  grid.west + (x - 0.5) * grid.step,
  grid.north - (y - 0.5) * grid.step,
];

/** Ground width and height of one grid cell in km, for a given row. */
export function cellKm(grid: Grid, row: number): [number, number] {
  const dy = grid.step * 111.195;
  return [dy * Math.cos(((grid.north - row * grid.step) * Math.PI) / 180), dy];
}

/** Push sea values a few cells under the land, so the colour reaches the drawn coastline. */
export function underCoast(temps: Float32Array, width: number, height: number, cells = 4): Float32Array {
  let out = temps.slice();
  for (let pass = 0; pass < cells; pass++) {
    const prev = out;
    out = prev.slice();
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (!Number.isNaN(prev[i])) continue;
        let sum = 0;
        let n = 0;
        for (const [xx, yy] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
          const v = prev[yy * width + xx];
          if (!Number.isNaN(v)) (sum += v), n++;
        }
        if (n) out[i] = sum / n;
      }
  }
  return out;
}

/** Colour-scale limits for the part of the grid on screen: 2nd to 98th percentile, at least 0.6 °C apart. */
export function visibleRange(
  grid: Grid,
  view: { west: number; south: number; east: number; north: number },
): [number, number] | undefined {
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
  const c0 = clamp(Math.floor((view.west - grid.west) / grid.step), grid.width - 1);
  const c1 = clamp(Math.ceil((view.east - grid.west) / grid.step), grid.width - 1);
  const r0 = clamp(Math.floor((grid.north - view.north) / grid.step), grid.height - 1);
  const r1 = clamp(Math.ceil((grid.north - view.south) / grid.step), grid.height - 1);
  const stride = Math.max(1, Math.floor(Math.sqrt(((c1 - c0) * (r1 - r0)) / 20000)));
  const found: number[] = [];
  for (let r = r0; r <= r1; r += stride)
    for (let c = c0; c <= c1; c += stride) {
      const v = grid.values[r * grid.width + c];
      if (v !== NODATA) found.push(v / 1000);
    }
  if (!found.length) return undefined;
  found.sort((a, b) => a - b);
  const lo = found[Math.floor((found.length - 1) * 0.02)];
  const hi = found[Math.floor((found.length - 1) * 0.98)];
  const pad = Math.max(0, 0.6 - (hi - lo)) / 2;
  return [lo - pad, hi + pad];
}
