// The "Best trolling areas" overlay, for game fishing out of Whitianga: soft zones, the best three labelled with
// distance and bearing from home, the zone box, the planned run, local grounds, no-go areas, settings and saved routes.
import type * as maplibregl from 'maplibre-gl';
import { classOf, type BreakCollection } from './breaks';
import type { Current } from './copernicus';
import { smooth } from './fronts';
import { bearing, bearingLabel, distanceNm, type LonLat } from './geo';
import { boatPosition } from './gps';
import { el } from './marks';
import { cellAt, planRun, PRESETS, routeFromHome, TOP_SHARE, WEIGHTS, type Preset, type ScoreResult, type Weights, type Zone } from './score';
import type { Grid } from './sst';
import { get, put } from './store';
import { GROUNDS, HOME, HOME_SETTINGS, loadLocal, type Ground, type HomeSettings } from './whitianga';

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
/** Water out of range: dimmed with a dark blue-grey. */
const GREY: [number, number, number, number] = [20, 28, 40, 150];
const OVERLAY = [
  'troll-fill', 'no-go-fill', 'no-go-line', 'no-go-label', 'troll-grounds-line', 'troll-grounds-label', 'troll-home',
  'troll-transit', 'troll-run-casing', 'troll-run', 'troll-label-dots', 'troll-label-text', 'troll-label-info',
];
const HOME_AT: LonLat = [HOME.lon, HOME.lat];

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
let homeSettings = { ...HOME_SETTINGS, ...stored<Partial<HomeSettings>>('troll-home', {}) };
// The range used to be 40 nm: a saved 40 from then becomes the new 80, once.
if (localStorage.getItem('troll-range-80') === null) {
  if (homeSettings.maxNm === 40) homeSettings = { ...homeSettings, maxNm: HOME_SETTINGS.maxNm };
  if (localStorage.getItem('troll-home') !== null) store('troll-home', homeSettings);
  localStorage.setItem('troll-range-80', 'done');
}
let grounds = stored<Ground[]>('troll-grounds', GROUNDS);
const preset = () => presets.find((p) => p.name === chosen) ?? presets[0];

/** "18 nm 095°T" from Whitianga: by sea if known, and the straight bearing. */
const fromHome = (to: LonLat, seaNm?: number) => `${Math.round(seaNm ?? distanceNm(HOME_AT, to))} nm ${bearingLabel(bearing(HOME_AT, to))}`;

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
  const key = () => JSON.stringify([data.day()?.date, data.others().length, !!data.current(), preset(), weights, homeSettings, grounds]);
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
    const breaks = day.breaks;
    pending = loadLocal()
      .then(
        (local) =>
          new Promise<ScoreResult | undefined>((resolve) => {
            waiting.set(id, resolve);
            worker.postMessage({
              id,
              input: {
                grid: day.grid, breaks, others: data.others(), current: data.current(), preset: preset(), weights,
                home: { ...homeSettings, lon: HOME.lon, lat: HOME.lat }, grounds, noGo: local.noGo, depth: local.depth,
              },
            });
          }),
      )
      .then((r) => {
        if (pendingKey === k) (result = r), (resultKey = k), (pending = undefined), (pendingKey = '');
        return r;
      });
    return pending;
  }

  // ---- Drawing ----
  /** Soft shading with a glow at the edges, brighter where the score is higher; water out of range greyed. */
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
        const o = (j * w + x) * 4;
        // Land is also 255, but the land layers cover it.
        if (r.score[i] === 255) {
          image.data.set(GREY, o);
          continue;
        }
        const a = core[i];
        const g = glow[i];
        if (a < 0.01 && g < 0.01) continue;
        const s = Math.max(0, (r.score[i] - r.threshold) / (100 - r.threshold || 1));
        // A brighter rim where the zone ends, soft shading inside and a glow just outside.
        const rim = Math.max(0, 1 - Math.abs(2 * a - 1) * 1.6);
        const alpha = Math.min(1, a * (0.55 + 0.3 * s) + 0.75 * g * (1 - a) + 0.35 * rim);
        const light = 0.55 * rim;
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
      // Above the sea colour, below the no-go hatching, current lines and breaks.
      map.addLayer(
        { id: 'troll-fill', type: 'raster', source: 'troll', paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' } },
        'no-go-fill',
      );
    }
    source('troll-labels').setData(
      collection(
        r.zones.slice(0, 3).map((z) => ({
          type: 'Feature',
          properties: { rank: z.rank, info: fromHome(z.at, z.why.homeNm) },
          geometry: { type: 'Point', coordinates: z.at },
        })),
      ),
    );
    look();
  }

  /** The local grounds: a dashed ring each, and the name. */
  function drawGrounds() {
    const features: GeoJSON.Feature[] = [];
    for (const g of grounds) {
      const k = Math.cos((g.lat * Math.PI) / 180);
      const ring = Array.from({ length: 65 }, (_, i) => {
        const a = (i / 64) * 2 * Math.PI;
        return [g.lon + (Math.sin(a) * g.radiusNm) / 60 / k, g.lat + (Math.cos(a) * g.radiusNm) / 60];
      });
      features.push({ type: 'Feature', properties: { name: g.name }, geometry: { type: 'LineString', coordinates: ring } });
      features.push({ type: 'Feature', properties: { name: g.name }, geometry: { type: 'Point', coordinates: [g.lon, g.lat - g.radiusNm / 60] } });
    }
    source('troll-grounds').setData(collection(features));
  }

  /** Shown or hidden, and how strongly. */
  function look() {
    const opacity = Number(input('troll-opacity').value);
    for (const id of OVERLAY) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on() ? 'visible' : 'none');
    if (map.getLayer('troll-fill')) map.setPaintProperty('troll-fill', 'raster-opacity', opacity);
    map.setPaintProperty('troll-label-dots', 'circle-opacity', opacity);
    map.setPaintProperty('troll-label-dots', 'circle-stroke-opacity', opacity);
    map.setPaintProperty('troll-label-text', 'text-opacity', opacity);
    map.setPaintProperty('troll-label-info', 'text-opacity', opacity);
  }

  const note = (text: string) => ($('troll-note').textContent = text);

  /** Redraw for the day and settings shown. Called on every change. */
  async function refresh() {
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
    paint(r);
    const where = `within ${homeSettings.maxNm} nm of ${HOME.name} by sea`;
    if (!r.zones.length) return note(`${data.dayName(day.date)} · ${preset().name}: no water ${where} scores ${r.threshold}+.`);
    note(
      `${data.dayName(day.date)} · ${preset().name}: ${r.zones.length} zone${r.zones.length === 1 ? '' : 's'} ${where}, scoring ${r.threshold}–100 ` +
        `(never more than the best ${Math.round(TOP_SHARE * 100)}% of that water). Best 3 labelled with distance by sea and bearing from ${HOME.name}. ` +
        'Tap a zone for details. Settings has the rest.' +
        (r.zones.some((z) => z.why.breakNm !== undefined && z.why.breakNm <= 4)
          ? ''
          : ' No temperature break is within range today, so these come from temperature, current edges, depth and grounds only.'),
    );
  }

  /** The area that can be scored, on screen. */
  function showArea() {
    const dLat = homeSettings.maxNm / 60;
    const dLon = dLat / Math.cos((HOME.lat * Math.PI) / 180);
    map.fitBounds(
      [[HOME.lon - dLon * 0.6, HOME.lat - dLat], [HOME.lon + dLon, HOME.lat + dLat]],
      { padding: { top: 70, bottom: 80, left: 40, right: 120 }, duration: 800 },
    );
  }

  // ---- The zone box ----
  const groundsNear = (at: LonLat) =>
    grounds
      .map((g) => ({ g, nm: distanceNm([g.lon, g.lat], at) }))
      .filter(({ g, nm }) => nm <= g.radiusNm + 2)
      .sort((a, b) => a.nm - b.nm);

  function reasons({ why, at }: Zone): string[] {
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
    if (why.depthM !== undefined && why.depthM >= 100 && why.depthM <= 400) out.push(`shelf edge (${Math.round(why.depthM)} m)`);
    else if (why.slope !== undefined && why.slope >= 40) out.push(`steep drop-off (${Math.round(why.depthM ?? 0)} m)`);
    for (const { g, nm } of groundsNear(at)) out.push(nm <= g.radiusNm ? `at ${g.name}` : `${nm.toFixed(1)} nm from ${g.name}`);
    return out;
  }
  const fromBoat = (to: LonLat) => {
    const boat = boatPosition();
    return boat ? `${distanceNm(boat, to).toFixed(1)} nm ${bearingLabel(bearing(boat, to))}` : 'no GPS yet';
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
    const sea = zone.why.homeNm;
    return [
      el('div', `Zone ${zone.rank} · score ${zone.score}`, 'big'),
      el('div', reasons(zone).join(' · '), 'sub'),
      el('div', `From ${HOME.name}: ${sea === undefined ? '' : `${sea.toFixed(1)} nm by sea, `}${bearingLabel(bearing(HOME_AT, zone.at))}`, 'sub'),
      el('div', `From boat: ${fromBoat(zone.at)}`, 'sub'),
      go,
      run,
    ];
  }

  const lengthNm = (points: LonLat[]) => points.reduce((s, p, i) => (i ? s + distanceNm(points[i - 1], p) : 0), 0);

  function planBox(zone: Zone, at: LonLat) {
    const day = data.day();
    let troll = result && day?.breaks && planRun(result, zone.rank, day.grid, day.breaks);
    if (!result || !troll || troll.length < 2) return box()?.show(at, [el('div', 'No clear edge to follow in this zone.', 'big')]);
    // Start trolling at the end nearer home by sea.
    const seaAt = ([lon, lat]: LonLat) => {
      const c = cellAt(result!, lon, lat);
      const d = c >= 0 && result!.homeNm ? result!.homeNm[c] : NaN;
      return Number.isNaN(d) ? distanceNm(HOME_AT, [lon, lat]) : d;
    };
    if (seaAt(troll[troll.length - 1]) < seaAt(troll[0])) troll = troll.slice().reverse();
    const out = routeFromHome(result, HOME_AT, troll[0]);
    const points = out ? [...out, ...troll.slice(1)] : troll;
    const outNm = out ? lengthNm(out) : 0;
    const trollNm = lengthNm(troll);
    plan = { points, along: `Zone ${zone.rank}` };
    source('troll-run').setData(
      collection([
        ...(out ? [{ type: 'Feature' as const, properties: { kind: 'transit' }, geometry: { type: 'LineString' as const, coordinates: out } }] : []),
        { type: 'Feature', properties: { kind: 'troll' }, geometry: { type: 'LineString', coordinates: troll } },
      ]),
    );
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
        el('div', `Trolling run · ${trollNm.toFixed(1)} nm`, 'big'),
        el(
          'div',
          out
            ? `${outNm.toFixed(1)} nm out from ${HOME.name} (dashed), then along zone ${zone.rank}'s best temperature edge. ${(outNm + trollNm).toFixed(1)} nm in all.`
            : `Along zone ${zone.rank}'s best temperature edge.`,
          'sub',
        ),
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
    const remove = el('button', 'Delete');
    remove.onclick = () => {
      if (remove.textContent === 'Delete') return void (remove.textContent = 'Tap again to delete');
      box()?.hide();
      void saveRoutes(routes.filter((r) => r.id !== route.id));
    };
    return [
      el('div', route.name, 'big'),
      el('div', `Route · ${lengthNm(route.points).toFixed(1)} nm${boatPosition() ? ` · starts ${fromBoat(route.points[0])} from boat` : ''}`, 'sub'),
      remove,
    ];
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

  const field = (value: string, label: string, kind: 'text' | 'number', stepBy = '0.5') => {
    const f = Object.assign(document.createElement('input'), { value, type: kind });
    if (kind === 'number') Object.assign(f, { step: stepBy, inputMode: 'decimal' });
    f.setAttribute('aria-label', label);
    return f;
  };

  function presetRows() {
    $('troll-presets').replaceChildren(
      ...presets.map((p, i) => {
        const row = el('div', '', 'preset');
        const name = field(p.name, 'Preset name', 'text');
        const low = field(String(p.low), `${p.name} lowest °C`, 'number');
        const high = field(String(p.high), `${p.name} highest °C`, 'number');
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
        for (const f of [name, low, high]) f.addEventListener('change', change);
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

  const parts = ['temp', 'breaks', 'currents', 'stable', 'depth'] as const;
  const showWeights = () => {
    for (const part of parts) {
      input(`w-${part}`).value = String(weights[part]);
      $(`w-${part}-value`).textContent = `${weights[part]}%`;
    }
  };
  let settle: number | undefined;
  /** Wait until a slider or field stops changing before working it all out again. */
  const later = () => {
    window.clearTimeout(settle);
    settle = window.setTimeout(() => void refresh(), 400);
  };
  for (const part of parts)
    input(`w-${part}`).addEventListener('input', () => {
      weights = { ...weights, [part]: Number(input(`w-${part}`).value) };
      store('troll-weights', weights);
      showWeights();
      later();
    });
  $('troll-reset').addEventListener('click', () => {
    weights = { ...WEIGHTS };
    store('troll-weights', weights);
    showWeights();
    void refresh();
  });

  // Whitianga: range, offshore distance, distance penalty.
  const showHome = () => {
    input('home-max').value = String(homeSettings.maxNm);
    input('home-offshore').value = String(homeSettings.minOffshoreNm);
    input('home-penalty').checked = homeSettings.penalty;
  };
  const saveHome = (change: Partial<HomeSettings>) => {
    homeSettings = { ...homeSettings, ...change };
    store('troll-home', homeSettings);
    showHome();
    void refresh();
  };
  input('home-max').addEventListener('change', () => {
    const nm = Number(input('home-max').value);
    saveHome(nm >= 5 && nm <= 120 ? { maxNm: nm } : {});
  });
  input('home-offshore').addEventListener('change', () => {
    const nm = Number(input('home-offshore').value);
    saveHome(nm >= 0 && nm <= 20 ? { minOffshoreNm: nm } : {});
  });
  input('home-penalty').addEventListener('change', () => saveHome({ penalty: input('home-penalty').checked }));

  // Local grounds: rename, move, resize, add, delete.
  function groundRows() {
    $('troll-grounds').replaceChildren(
      ...grounds.map((g, i) => {
        const row = el('div', '', 'preset ground');
        const name = field(g.name, 'Ground name', 'text');
        const lat = field(Math.abs(g.lat).toFixed(3), `${g.name} latitude, degrees south`, 'number', '0.001');
        const lon = field(g.lon.toFixed(3), `${g.name} longitude, degrees east`, 'number', '0.001');
        const radius = field(String(g.radiusNm), `${g.name} radius, nm`, 'number', '0.5');
        const here = el('button', 'Map centre', 'small wide');
        here.setAttribute('aria-label', `Move ${g.name} to the map centre`);
        const remove = el('button', '✕', 'small');
        remove.setAttribute('aria-label', `Delete ${g.name}`);
        const change = () => {
          const la = -Math.abs(Number(lat.value));
          const lo = Number(lon.value);
          const r = Number(radius.value);
          if (!Number.isFinite(la) || !Number.isFinite(lo) || !(r > 0 && r <= 20) || la < -48 || la > -33 || lo < 165 || lo > 180) return groundRows();
          saveGrounds(grounds.map((o, j) => (j === i ? { ...o, name: name.value.trim() || o.name, lat: la, lon: lo, radiusNm: r } : o)));
        };
        for (const f of [name, lat, lon, radius]) f.addEventListener('change', change);
        here.onclick = () => {
          const c = map.getCenter();
          saveGrounds(grounds.map((o, j) => (j === i ? { ...o, lon: c.lng, lat: c.lat } : o)));
        };
        remove.onclick = () => saveGrounds(grounds.filter((_, j) => j !== i));
        const unit = (f: HTMLInputElement, label: string) => {
          const u = el('span', '', 'unit');
          u.append(f, el('span', label));
          return u;
        };
        row.append(name, unit(lat, '°S'), unit(lon, '°E'), unit(radius, 'nm'), here, remove);
        return row;
      }),
    );
  }
  function saveGrounds(next: Ground[]) {
    grounds = next;
    store('troll-grounds', grounds);
    groundRows();
    drawGrounds();
    later();
  }
  $('ground-add').addEventListener('click', () => {
    const c = map.getCenter();
    let n = 1;
    while (grounds.some((g) => g.name === `My ground ${n}`)) n++;
    saveGrounds([...grounds, { id: crypto.randomUUID(), name: `My ground ${n}`, lon: c.lng, lat: c.lat, radiusNm: 3 }]);
  });
  $('ground-reset').addEventListener('click', () => saveGrounds(GROUNDS));

  const toggle = input('troll-on');
  const opacity = input('troll-opacity');
  toggle.checked = localStorage.getItem('setting-troll-on') === 'true';
  opacity.value = localStorage.getItem('setting-troll-opacity') ?? '1';
  toggle.addEventListener('change', () => {
    localStorage.setItem('setting-troll-on', String(toggle.checked));
    if (toggle.checked) showArea();
    else box()?.hide();
    void refresh();
  });
  opacity.addEventListener('input', () => {
    localStorage.setItem('setting-troll-opacity', opacity.value);
    look();
  });

  source('troll-home').setData(collection([{ type: 'Feature', properties: { name: HOME.name }, geometry: { type: 'Point', coordinates: HOME_AT } }]));
  fillPicker();
  presetRows();
  showWeights();
  showHome();
  groundRows();
  drawGrounds();
  void refresh();

  return { refresh, tap, scoreAt, plan: () => plan };
}
