// The "Best trolling areas" overlay: soft zones, numbered best three, the zone box, its settings and saved routes.
import type * as maplibregl from 'maplibre-gl';
import { classOf, type BreakCollection } from './breaks';
import { DATA } from './config';
import type { Current } from './copernicus';
import { smooth } from './fronts';
import { bearing, bearingLabel, distanceNm, type LonLat } from './geo';
import { boatPosition } from './gps';
import { el } from './marks';
import { cellAt, planRun, PRESETS, TOP_SHARE, WEIGHTS, type Preset, type Range, type ScoreResult, type Weights, type Zone } from './score';
import type { Grid } from './sst';
import { get, put } from './store';

export interface Route {
  id: string;
  name: string;
  points: LonLat[];
  time: number;
}

interface Data {
  day: () => { date: string; grid: Grid; breaks?: BreakCollection } | undefined;
  /** Break lines of the other downloaded days. */
  others: () => BreakCollection[];
  current: () => Current | undefined;
  dayName: (date: string) => string;
}
interface Box {
  show: (at: LonLat, content: HTMLElement[], seconds?: number) => void;
  hide: () => void;
}
interface Helm {
  goTo: (point: LonLat, title: string) => string | undefined;
  target: () => LonLat | undefined;
  clear: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
/** Violet stands out on every sea colour, and from the white breaks and pink currents. */
const ZONE: [number, number, number] = [150, 110, 255];
const OVERLAY = ['troll-fill', 'troll-range', 'troll-range-edge', 'troll-run-casing', 'troll-run', 'troll-label-dots', 'troll-label-text'];
const GREY_RANGE = 0.55;

// ---- Settings, kept on the iPad ----
const stored = <T>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

let presets = stored<Preset[]>('troll-presets', PRESETS);
let chosen = stored<string>('troll-preset', PRESETS[0].name);
let weights = { ...WEIGHTS, ...stored<Partial<Weights>>('troll-weights', {}) };
let range = stored<{ on: boolean; nm: number; lon?: number; lat?: number }>('troll-range', { on: false, nm: 30 });
const preset = () => presets.find((p) => p.name === chosen) ?? presets[0];
const activeRange = (): Range | undefined =>
  range.on && range.lon !== undefined && range.lat !== undefined && range.nm > 0 ? { lon: range.lon, lat: range.lat, nm: range.nm } : undefined;

export function createTrolling(map: maplibregl.Map, data: Data, helm: Helm, box: () => Box | undefined) {
  const worker = new Worker(new URL('./score.worker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<number, (r: ScoreResult | undefined) => void>();
  worker.onmessage = (e: MessageEvent<{ id: number; result?: ScoreResult }>) => {
    waiting.get(e.data.id)?.(e.data.result);
    waiting.delete(e.data.id);
  };
  let next = 0;
  let result: ScoreResult | undefined;
  let resultKey = '';
  let pending: Promise<ScoreResult | undefined> | undefined;
  let pendingKey = '';
  let routes: Route[] = [];
  let plan: { points: LonLat[]; along: string } | undefined;

  const on = () => input('troll-on').checked;
  const key = () => JSON.stringify([data.day()?.date, data.others().length, !!data.current(), preset(), weights, activeRange()]);
  const source = (id: string) => map.getSource(id) as maplibregl.GeoJSONSource;
  const collection = (features: GeoJSON.Feature[] = []): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });

  /** The score for the day and settings shown, worked out once and then reused. */
  function compute(): Promise<ScoreResult | undefined> {
    const day = data.day();
    if (!day?.breaks) return Promise.resolve(undefined);
    const k = key();
    if (k === resultKey) return Promise.resolve(result);
    if (k === pendingKey && pending) return pending;
    const id = ++next;
    pendingKey = k;
    pending = new Promise<ScoreResult | undefined>((resolve) => waiting.set(id, resolve)).then((r) => {
      if (pendingKey === k) (result = r), (resultKey = k), (pending = undefined), (pendingKey = '');
      return r;
    });
    worker.postMessage({
      id,
      input: { grid: day.grid, breaks: day.breaks, others: data.others(), current: data.current(), preset: preset(), weights, range: activeRange() },
    });
    return pending;
  }

  // ---- Drawing ----
  /** Soft shading with a glow at the edges, brighter where the score is higher. */
  function paint(r: ScoreResult) {
    const { width: w, height: h } = r;
    const mask = new Float32Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = r.zone[i] ? 1 : 0;
    const core = smooth(mask, w, h, 1);
    const glow = smooth(mask, w, h, 3.5);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const image = ctx.createImageData(w, h);
    // The picture is stretched evenly between its corners on the chart, so its rows are spaced as the chart's are.
    const mercator = (lat: number) => Math.asinh(Math.tan((lat * Math.PI) / 180));
    const top = mercator(r.north + r.step / 2);
    const bottom = mercator(r.north - (h - 0.5) * r.step);
    for (let j = 0; j < h; j++) {
      const lat = (Math.atan(Math.sinh(top + ((bottom - top) * (j + 0.5)) / h)) * 180) / Math.PI;
      const row = Math.min(h - 1, Math.max(0, Math.round((r.north - lat) / r.step)));
      for (let x = 0; x < w; x++) {
        const i = row * w + x;
        const a = core[i];
        const g = glow[i];
        if (a < 0.01 && g < 0.01) continue;
        const s = r.score[i] === 255 ? 0 : Math.max(0, (r.score[i] - r.threshold) / (100 - r.threshold || 1));
        // A brighter rim where the zone ends, soft shading inside and a glow just outside.
        const rim = Math.max(0, 1 - Math.abs(2 * a - 1) * 1.6);
        const alpha = Math.min(1, a * (0.55 + 0.3 * s) + 0.75 * g * (1 - a) + 0.35 * rim);
        const light = 0.55 * rim;
        const o = (j * w + x) * 4;
        image.data.set([...ZONE.map((c) => Math.round(c + (255 - c) * light)), Math.round(alpha * 255)], o);
      }
    }
    ctx.putImageData(image, 0, 0);
    const west = r.west - r.step / 2;
    const east = r.west + (w - 0.5) * r.step;
    const north = r.north + r.step / 2;
    const south = r.north - (h - 0.5) * r.step;
    const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [[west, north], [east, north], [east, south], [west, south]];
    const url = canvas.toDataURL('image/png');
    const existing = map.getSource('troll') as maplibregl.ImageSource | undefined;
    if (existing) existing.updateImage({ url, coordinates });
    else {
      map.addSource('troll', { type: 'image', url, coordinates });
      // Above the sea colour, below the current lines and breaks.
      map.addLayer(
        { id: 'troll-fill', type: 'raster', source: 'troll', paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' } },
        'current-glow',
      );
    }
    source('troll-labels').setData(
      collection(r.zones.slice(0, 3).map((z) => ({ type: 'Feature', properties: { rank: z.rank }, geometry: { type: 'Point', coordinates: z.at } }))),
    );
    look();
  }

  function clearDrawing() {
    if (map.getSource('troll')) (map.getSource('troll') as maplibregl.ImageSource).updateImage({ url: blank, coordinates: whole });
    source('troll-labels').setData(collection());
  }
  /** A clear picture, made here so it is certainly see-through. */
  const blank = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    return c.toDataURL('image/png');
  })();
  const whole: [[number, number], [number, number], [number, number], [number, number]] = [
    [DATA.west, DATA.north], [DATA.east, DATA.north], [DATA.east, DATA.south], [DATA.west, DATA.south],
  ];

  /** Grey over everything beyond the range, with a dashed edge. */
  function drawRange() {
    const r = activeRange();
    if (!r) return source('troll-range').setData(collection());
    const k = Math.cos((r.lat * Math.PI) / 180);
    const circle: LonLat[] = Array.from({ length: 97 }, (_, i) => {
      const a = (i / 96) * 2 * Math.PI;
      return [r.lon + (Math.sin(a) * r.nm) / 60 / k, r.lat + (Math.cos(a) * r.nm) / 60];
    });
    const pad = 2;
    source('troll-range').setData(
      collection([
        {
          type: 'Feature',
          properties: { kind: 'outside' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [[DATA.west - pad, DATA.north + pad], [DATA.east + pad, DATA.north + pad], [DATA.east + pad, DATA.south - pad], [DATA.west - pad, DATA.south - pad], [DATA.west - pad, DATA.north + pad]],
              circle.slice().reverse(),
            ],
          },
        },
        { type: 'Feature', properties: { kind: 'edge' }, geometry: { type: 'LineString', coordinates: circle } },
      ]),
    );
  }

  /** Shown or hidden, and how strongly. */
  function look() {
    const opacity = Number(input('troll-opacity').value);
    for (const id of OVERLAY) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on() ? 'visible' : 'none');
    if (map.getLayer('troll-fill')) map.setPaintProperty('troll-fill', 'raster-opacity', opacity);
    map.setPaintProperty('troll-label-dots', 'circle-opacity', opacity);
    map.setPaintProperty('troll-label-dots', 'circle-stroke-opacity', opacity);
    map.setPaintProperty('troll-label-text', 'text-opacity', opacity);
    map.setPaintProperty('troll-range', 'fill-opacity', GREY_RANGE * opacity);
  }

  const note = (text: string) => ($('troll-note').textContent = text);

  /** Redraw for the day and settings shown. Called on every change. */
  async function refresh() {
    drawRange();
    look();
    if (!on()) return;
    const day = data.day();
    if (!day) return note('Tap Download to get this.');
    note(`Working out ${data.dayName(day.date)}…`);
    const r = await compute();
    // Something changed while it worked: a newer refresh will draw.
    if (!on() || key() !== resultKey) return;
    if (!r) return note('Could not work out the scores for this day.');
    plan = undefined;
    source('troll-run').setData(collection());
    if (!r.zones.length) {
      clearDrawing();
      return note(`No water scores ${r.threshold}+ for ${preset().name} on ${data.dayName(day.date)}.`);
    }
    paint(r);
    note(
      `${data.dayName(day.date)} · ${preset().name}: ${r.zones.length} zone${r.zones.length === 1 ? '' : 's'} scoring ${r.threshold}–100 ` +
        `(never more than the best ${Math.round(TOP_SHARE * 100)}% of the water). Best 3 numbered. Tap a zone for details. Weights are in Settings.`,
    );
  }

  // ---- The zone box ----
  function reasons({ why }: Zone): string[] {
    const out: string[] = [];
    const p = preset();
    if (why.fit === 1) out.push(`In target temp (${why.temp.toFixed(1)} °C)`);
    else {
      const off = why.temp < p.low ? p.low - why.temp : why.temp - p.high;
      out.push(`${why.temp.toFixed(1)} °C, ${off.toFixed(1)} °C ${why.temp < p.low ? 'below' : 'above'} target`);
    }
    if (why.breakNm !== undefined && why.breakNm <= 4) {
      const size = why.breakJump === undefined ? '' : `${classOf(why.breakJump)} `;
      out.push(why.breakNm < 0.25 ? `on a ${size}break` : `${why.breakNm.toFixed(1)} nm from ${size}break`);
    }
    if (why.edge >= 0.5) out.push(why.aligned ? 'current edge on the break' : 'current edge');
    if (why.stableDays > 1) out.push(`break stable ${why.stableDays} of ${why.days} days`);
    return out;
  }
  const fromBoat = (to: LonLat) => {
    const boat = boatPosition();
    return boat ? `${distanceNm(boat, to).toFixed(1)} nm ${bearingLabel(bearing(boat, to))} from boat` : 'No GPS yet';
  };
  const same = (a?: LonLat, b?: LonLat) => !!a && !!b && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

  function zoneBox(zone: Zone, at: LonLat): HTMLElement[] {
    const going = same(helm.target(), zone.at);
    const go = el('button', going ? 'Stop going' : 'Go to');
    go.onclick = () => {
      if (going) helm.clear();
      else {
        const problem = helm.goTo(zone.at, `GO TO ZONE ${zone.rank}`);
        if (problem) return void box()?.show(at, [el('div', problem, 'big')]);
      }
      box()?.show(at, zoneBox(zone, at), 0);
    };
    const run = el('button', 'Plan trolling run');
    run.onclick = () => planBox(zone, at);
    return [
      el('div', `Zone ${zone.rank} · score ${zone.score}`, 'big'),
      el('div', reasons(zone).join(' · '), 'sub'),
      el('div', fromBoat(zone.at), 'sub'),
      go,
      run,
    ];
  }

  function planBox(zone: Zone, at: LonLat) {
    const day = data.day();
    const points = result && day?.breaks && planRun(result, zone.rank, day.grid, day.breaks);
    if (!points || points.length < 2) return box()?.show(at, [el('div', 'No clear edge to follow in this zone.', 'big')]);
    let nm = 0;
    for (let i = 1; i < points.length; i++) nm += distanceNm(points[i - 1], points[i]);
    plan = { points, along: `Zone ${zone.rank}` };
    source('troll-run').setData(collection([{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: points } }]));
    const save = el('button', 'Save route');
    save.onclick = async () => {
      let n = routes.length + 1;
      while (routes.some((r) => r.name === `Run ${n}`)) n++;
      const route: Route = { id: crypto.randomUUID(), name: `Run ${n}`, points, time: Date.now() };
      await saveRoutes([...routes, route]);
      plan = undefined;
      source('troll-run').setData(collection());
      box()?.show(at, [el('div', `${route.name} saved`, 'big'), el('div', 'It goes out with Export GPX in Settings.', 'sub')], 4);
    };
    const clear = el('button', 'Clear');
    clear.onclick = () => {
      plan = undefined;
      source('troll-run').setData(collection());
      box()?.hide();
    };
    box()?.show(
      at,
      [
        el('div', `Trolling run · ${nm.toFixed(1)} nm`, 'big'),
        el('div', `Zone ${zone.rank}, along its best temperature edge.${boatPosition() ? ` Starts ${fromBoat(points[0])}.` : ''}`, 'sub'),
        save,
        clear,
      ],
      0,
    );
  }

  // ---- Saved routes ----
  const drawRoutes = () =>
    source('routes').setData(
      collection(routes.map((r) => ({ type: 'Feature', properties: { id: r.id, name: r.name }, geometry: { type: 'LineString', coordinates: r.points } }))),
    );
  async function saveRoutes(next: Route[]) {
    await put('routes', next);
    routes = next;
    drawRoutes();
  }
  void get<Route[]>('routes').then((r) => {
    routes = r ?? [];
    drawRoutes();
  });

  function routeBox(route: Route, at: LonLat): HTMLElement[] {
    let nm = 0;
    for (let i = 1; i < route.points.length; i++) nm += distanceNm(route.points[i - 1], route.points[i]);
    const remove = el('button', 'Delete');
    remove.onclick = () => {
      if (remove.textContent === 'Delete') return void (remove.textContent = 'Tap again to delete');
      box()?.hide();
      void saveRoutes(routes.filter((r) => r.id !== route.id));
    };
    return [el('div', route.name, 'big'), el('div', `Route · ${nm.toFixed(1)} nm${boatPosition() ? ` · starts ${fromBoat(route.points[0])}` : ''}`, 'sub'), remove];
  }

  /** A tap on a saved route, or inside a zone while the overlay is on. */
  function tap(at: LonLat, point: { x: number; y: number }): HTMLElement[] | undefined {
    const reach = 14;
    const hit = map.getLayer('routes')
      ? map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: ['routes'] })[0]
      : undefined;
    const route = hit && routes.find((r) => r.id === hit.properties.id);
    if (route) return routeBox(route, at);
    if (!on() || !result || key() !== resultKey) return undefined;
    // A fingertip's width around the tap counts, as zones can be narrow.
    const r = result;
    const reachDeg = Math.abs(map.unproject([point.x + reach, point.y]).lng - at[0]);
    const k = Math.min(6, Math.ceil(reachDeg / r.step));
    const cx = Math.round((at[0] - r.west) / r.step);
    const cy = Math.round((r.north - at[1]) / r.step);
    let rank = 0;
    let best = Infinity;
    for (let j = -k; j <= k; j++)
      for (let i = -k; i <= k; i++) {
        const x = cx + i;
        const y = cy + j;
        if (x < 0 || y < 0 || x >= r.width || y >= r.height || i * i + j * j > k * k) continue;
        const z = r.zone[y * r.width + x];
        if (z && i * i + j * j < best) (best = i * i + j * j), (rank = z);
      }
    return rank ? zoneBox(r.zones[rank - 1], at) : undefined;
  }

  /** The score at a spot, worked out if need be, for fish marks. */
  async function scoreAt([lon, lat]: LonLat): Promise<number | undefined> {
    const r = await compute();
    const cell = r ? cellAt(r, lon, lat) : -1;
    return cell < 0 || r!.score[cell] === 255 ? undefined : r!.score[cell];
  }

  // ---- Layers panel and Settings ----
  const presetPicker = $<HTMLSelectElement>('troll-preset');
  const fillPicker = () => {
    presetPicker.replaceChildren(
      ...presets.map((p) => Object.assign(document.createElement('option'), { value: p.name, textContent: `${p.name} (${p.low}–${p.high} °C)` })),
    );
    presetPicker.value = preset().name;
  };
  presetPicker.addEventListener('change', () => {
    chosen = presetPicker.value;
    store('troll-preset', chosen);
    void refresh();
  });

  function presetRows() {
    $('troll-presets').replaceChildren(
      ...presets.map((p, i) => {
        const row = el('div', '', 'preset');
        const name = Object.assign(document.createElement('input'), { value: p.name, type: 'text' });
        name.setAttribute('aria-label', 'Preset name');
        const low = Object.assign(document.createElement('input'), { value: String(p.low), type: 'number', step: '0.5', inputMode: 'decimal' });
        low.setAttribute('aria-label', `${p.name} lowest °C`);
        const high = Object.assign(document.createElement('input'), { value: String(p.high), type: 'number', step: '0.5', inputMode: 'decimal' });
        high.setAttribute('aria-label', `${p.name} highest °C`);
        const remove = el('button', '✕', 'small');
        remove.setAttribute('aria-label', `Delete ${p.name}`);
        remove.disabled = presets.length === 1;
        const change = () => {
          const a = Number(low.value);
          const b = Number(high.value);
          const label = name.value.trim() || p.name;
          if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b || presets.some((o, j) => j !== i && o.name === label)) return presetRows();
          if (chosen === p.name) chosen = label;
          presets = presets.map((o, j) => (j === i ? { name: label, low: a, high: b } : o));
          savePresets();
        };
        for (const field of [name, low, high]) field.addEventListener('change', change);
        remove.onclick = () => {
          presets = presets.filter((_, j) => j !== i);
          savePresets();
        };
        row.append(name, low, el('span', '–'), high, el('span', '°C'), remove);
        return row;
      }),
    );
  }
  function savePresets() {
    if (!presets.some((p) => p.name === chosen)) chosen = presets[0].name;
    store('troll-presets', presets);
    store('troll-preset', chosen);
    presetRows();
    fillPicker();
    void refresh();
  }
  $('troll-add').addEventListener('click', () => {
    let n = 1;
    while (presets.some((p) => p.name === `My preset ${n}`)) n++;
    presets = [...presets, { name: `My preset ${n}`, low: 19, high: 23 }];
    savePresets();
  });

  const parts = ['temp', 'breaks', 'currents', 'stable'] as const;
  const showWeights = () => {
    for (const part of parts) {
      input(`w-${part}`).value = String(weights[part]);
      $(`w-${part}-value`).textContent = `${weights[part]}%`;
    }
  };
  let settle: number | undefined;
  for (const part of parts)
    input(`w-${part}`).addEventListener('input', () => {
      weights = { ...weights, [part]: Number(input(`w-${part}`).value) };
      store('troll-weights', weights);
      showWeights();
      // Wait until the slider stops before working it all out again.
      window.clearTimeout(settle);
      settle = window.setTimeout(() => void refresh(), 400);
    });
  $('troll-reset').addEventListener('click', () => {
    weights = { ...WEIGHTS };
    store('troll-weights', weights);
    showWeights();
    void refresh();
  });

  const showRange = () => {
    input('range-on').checked = range.on;
    input('range-nm').value = String(range.nm);
    $('range-note').textContent =
      range.lon === undefined || range.lat === undefined
        ? 'Set a start point, such as your marina.'
        : `Start ${Math.abs(range.lat).toFixed(3)}°S ${range.lon.toFixed(3)}°E. Water beyond ${range.nm} nm is greyed out and left out.`;
  };
  const saveRange = () => {
    store('troll-range', range);
    showRange();
    void refresh();
  };
  input('range-on').addEventListener('change', () => {
    range = { ...range, on: input('range-on').checked };
    saveRange();
  });
  input('range-nm').addEventListener('change', () => {
    const nm = Number(input('range-nm').value);
    if (nm > 0) range = { ...range, nm };
    saveRange();
  });
  $('range-boat').addEventListener('click', () => {
    const boat = boatPosition();
    if (!boat) return void ($('range-note').textContent = 'No GPS yet. Try "Start from map centre".');
    range = { ...range, on: true, lon: boat[0], lat: boat[1] };
    saveRange();
  });
  $('range-centre').addEventListener('click', () => {
    const c = map.getCenter();
    range = { ...range, on: true, lon: c.lng, lat: c.lat };
    saveRange();
  });

  const toggle = input('troll-on');
  const opacity = input('troll-opacity');
  toggle.checked = localStorage.getItem('setting-troll-on') === 'true';
  opacity.value = localStorage.getItem('setting-troll-opacity') ?? '1';
  toggle.addEventListener('change', () => {
    localStorage.setItem('setting-troll-on', String(toggle.checked));
    if (!toggle.checked) box()?.hide();
    void refresh();
  });
  opacity.addEventListener('input', () => {
    localStorage.setItem('setting-troll-opacity', opacity.value);
    look();
  });

  fillPicker();
  presetRows();
  showWeights();
  showRange();
  void refresh();

  return { refresh, tap, scoreAt, plan: () => plan };
}
