// Surface currents from the Copernicus Marine model (about 8 km, updated daily).
// Its files are Zarr: blocks of numbers packed with Blosc/LZ4, read directly here. No tide: `uo`/`vo`.
// Read without a login as of 13 Dec 2026; Copernicus asks users to register and could require it.
import { DATA } from './config';
import type { Field } from './ocean';

export interface Current {
  /** The model hour shown, ISO. */
  time: string;
  /** Metres per second, eastward and northward. */
  u: Field;
  v: Field;
}
/** By day, matching the temperature days. */
export type Currents = Record<string, Current>;

const STORE =
  'https://s3.waw3-1.cloudferro.com/mdl-arco-time-015/arco/GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy_anfc_merged-uv_PT1H-i_202211/timeChunked.zarr';

export function lz4(src: Uint8Array, out: Uint8Array) {
  let i = 0;
  let o = 0;
  const length = (n: number) => {
    if (n === 15) {
      let b: number;
      do n += b = src[i++];
      while (b === 255);
    }
    return n;
  };
  while (i < src.length) {
    const token = src[i++];
    const literals = length(token >> 4);
    out.set(src.subarray(i, i + literals), o);
    i += literals;
    o += literals;
    if (i >= src.length) break;
    const back = src[i] | (src[i + 1] << 8);
    i += 2;
    const match = length(token & 15) + 4;
    if (!back || back > o) throw new Error('bad compressed data');
    for (let k = 0; k < match; k++, o++) out[o] = out[o - back];
  }
  if (o !== out.length) throw new Error('compressed data was cut short');
}

export function blosc(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const flags = data[2];
  const size = data[3];
  const total = view.getUint32(4, true);
  const block = view.getUint32(8, true);
  const out = new Uint8Array(total);
  if (flags & 0x2) {
    out.set(data.subarray(16, 16 + total));
    return out;
  }
  if (flags >> 5 !== 1) throw new Error('unknown compression');
  const temp = new Uint8Array(block);
  for (let b = 0; b * block < total; b++) {
    const length = Math.min(block, total - b * block);
    // Full blocks are cut into one stream per byte of a number, unless flagged otherwise.
    const splits = !(flags & 0x10) && size <= 16 && block / size >= 128 && length === block ? size : 1;
    const each = length / splits;
    const raw = temp.subarray(0, length);
    let at = view.getInt32(16 + 4 * b, true);
    for (let s = 0; s < splits; s++) {
      const packed = view.getInt32(at, true);
      const stream = data.subarray(at + 4, at + 4 + packed);
      if (packed === each) raw.set(stream, s * each);
      else lz4(stream, raw.subarray(s * each, (s + 1) * each));
      at += 4 + packed;
    }
    const target = out.subarray(b * block, b * block + length);
    if (flags & 0x1) {
      // Undo the byte shuffle.
      const count = Math.floor(length / size);
      for (let n = 0; n < count; n++) for (let k = 0; k < size; k++) target[n * size + k] = raw[k * count + n];
      target.set(raw.subarray(count * size), count * size);
    } else target.set(raw);
  }
  return out;
}

async function request(path: string): Promise<Response> {
  const abort = new AbortController();
  const timer = window.setTimeout(() => abort.abort(), 90_000);
  try {
    const res = await fetch(`${STORE}/${path}`, { signal: abort.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Copernicus: HTTP ${res.status}`);
    return new Response(await res.arrayBuffer());
  } finally {
    window.clearTimeout(timer);
  }
}
const numbers = async (path: string) => new Float32Array(blosc(new Uint8Array(await (await request(path)).arrayBuffer())).buffer);

/** Where the axes start and how the blocks are laid out. */
async function layout() {
  const meta = (await (await request('.zmetadata')).json()).metadata;
  const chunks = meta['uo/.zarray'].chunks as number[]; // time, depth, latitude, longitude
  const [time, lat, lon] = await Promise.all([numbers('time/0'), numbers('latitude/0'), numbers('longitude/0')]);
  return { t0: time[0], lat, lon, rows: chunks[2], cols: chunks[3] };
}

const HOUR = 3_600_000;

async function fetchDay(date: string, grid: Awaited<ReturnType<typeof layout>>): Promise<Current> {
  // 00:00 UTC is early afternoon in New Zealand on the same date.
  const time = `${date}T00:00:00Z`;
  const t = Math.round((Date.parse(time) - Date.UTC(1950, 0, 1)) / HOUR - grid.t0);
  const step = 1 / 12;
  const index = (axis: Float32Array, value: number) => Math.max(0, Math.min(axis.length - 1, Math.round((value - axis[0]) / step)));
  const x0 = index(grid.lon, DATA.west);
  const x1 = index(grid.lon, DATA.east);
  const y0 = index(grid.lat, DATA.south);
  const y1 = index(grid.lat, DATA.north);
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;

  const field = async (variable: string): Promise<Field> => {
    const values = new Float32Array(width * height).fill(NaN);
    for (let cy = Math.floor(y0 / grid.rows); cy <= Math.floor(y1 / grid.rows); cy++) {
      for (let cx = Math.floor(x0 / grid.cols); cx <= Math.floor(x1 / grid.cols); cx++) {
        const block = await numbers(`${variable}/${t}.0.${cy}.${cx}`);
        for (let y = Math.max(y0, cy * grid.rows); y <= Math.min(y1, (cy + 1) * grid.rows - 1); y++) {
          for (let x = Math.max(x0, cx * grid.cols); x <= Math.min(x1, (cx + 1) * grid.cols - 1); x++) {
            const value = block[(y - cy * grid.rows) * grid.cols + (x - cx * grid.cols)];
            // Rows run north to south here; the file runs south to north.
            if (Math.abs(value) < 10) values[(y1 - y) * width + (x - x0)] = value;
          }
        }
      }
    }
    return { width, height, west: grid.lon[x0], north: grid.lat[y1], step, values };
  };
  const u = await field('uo');
  const v = await field('vo');
  if (!u.values.some((n) => !Number.isNaN(n))) throw new Error('no currents for this day');
  return { time, u, v };
}

/** Each day on its own. If any is missing, earlier copies are kept and `missed` is set. */
export async function fetchCurrents(dates: string[], previous: Currents | undefined, say: (done: number, of: number) => void) {
  const fresh: Currents = {};
  let missed = false;
  try {
    say(0, dates.length);
    const grid = await layout();
    for (const [i, date] of dates.entries()) {
      say(i + 1, dates.length);
      await fetchDay(date, grid).then(
        (current) => (fresh[date] = current),
        () => (missed = true),
      );
    }
  } catch {
    missed = true;
  }
  return { currents: missed ? { ...previous, ...fresh } : fresh, missed };
}
