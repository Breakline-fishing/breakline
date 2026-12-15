import type * as maplibregl from 'maplibre-gl';
import { registerSW } from 'virtual:pwa-register';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/latin-ext-400.css';
import './style.css';
import { BASEMAP_URL, BASEMAP_VERSION, DAYS } from './config';
import { BREAKS_VERSION, detectBreaks, type BreakCollection } from './breaks';
import { isotherm, smooth } from './fronts';
import { bearingLabel, formatPosition, nearestOnLines, type LonLat, type PositionFormat } from './geo';
import { createMap } from './map';
import { createHelm } from './helm';
import { currentBoat, startGps, wakeLock } from './gps';
import { hourName, startMarks, type Reading } from './marks';
import { fetchSatellite, readingTime } from './satellite';
import { contourLines, fetchOcean, fieldAt, flow } from './ocean';
import { fetchCurrents, type Current } from './copernicus';
import { fastSpots, sample, streamlines, type View } from './currents';
import { fetchGrid, latestTime } from './noaa';
import { gradientAt, toCelsius, toLonLat, underCoast, valueAt, visibleRange, type Grid } from './sst';
import { NIGHT_PALETTE, PALETTE, SstLayer } from './sstLayer';
import { createTrolling } from './trolling';
import { get, put, type Trip } from './store';

registerSW({ immediate: true });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const DAY_MS = 86_400_000;
const utc = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-NZ', { ...options, timeZone: 'UTC' });
/** "Fri 11 Dec", or "Thu 10" without the month. */
const dayName = (date: string, month = true) =>
  `${utc(date, { weekday: 'short' })} ${utc(date, { day: 'numeric' })}${month ? ` ${utc(date, { month: 'short' })}` : ''}`;
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

const saved = await get<Trip>('trip');
let trip = saved?.format === 2 ? saved : undefined;
let day = 0;
const savedBase = await get<{ version: string; data: ArrayBuffer }>('basemap');
const map = createMap(savedBase?.data);
const sstLayer = new SstLayer();
const satLayer = new SstLayer('satellite');
const chlLayer = new SstLayer('chlorophyll');
// Clear blue water through to green, on a logarithmic scale.
const CHL_PALETTE = ['#0b2a8a', '#1557b0', '#1d86b8', '#27a99a', '#4fbf6a', '#9ccc3c', '#e0d030', '#c98a1e'];
const CHL_RANGE: [number, number] = [Math.log10(0.05), Math.log10(3)];
type Day = NonNullable<typeof trip>['days'][number];
const shownDay = (): Day | undefined => trip?.days[day];

// ---- Temperature colours ----
const satellite = () => (input('sat-on').checked ? trip?.satellite : undefined);

/** The satellite picture takes the place of the daily colour. Break lines stay from the daily map. */
function satLook() {
  if (!map.getLayer('satellite')) return;
  const shown = satellite();
  satLayer.setOpacity(shown ? Number(input('sat-opacity').value) : 0);
  sstLayer.setOpacity(!shown && input('sst-on').checked ? Number(input('sst-opacity').value) : 0);
  const note = $('satnote');
  note.hidden = !input('sat-on').checked;
  if (!shown) note.textContent = 'No satellite picture yet. Tap Download.';
  else {
    const newest = shown.times[0];
    const old = Date.now() - newest > DAY_MS;
    note.textContent = `${old ? '⚠ Old satellite' : 'Satellite'} · newest ${hourName(newest)} · blank = cloud`;
    satLayer.setData(shown.grid, toCelsius(shown.grid));
  }
}

const chlColour = () => (input('chl-colour').checked ? trip?.ocean?.chlorophyll : undefined);

/** Chlorophyll as a colour takes the place of temperature. */
function chlLook() {
  if (!map.getLayer('chlorophyll')) return;
  const shown = chlColour();
  chlLayer.setOpacity(shown ? Number(input('chl-opacity').value) : 0);
  if (shown) {
    chlLayer.setData(shown.field, shown.field.values.map((v) => (Number.isNaN(v) ? NaN : Math.log10(Math.max(v, 0.01)))));
    chlLayer.setRange(CHL_RANGE);
    sstLayer.setOpacity(0);
    satLayer.setOpacity(0);
  }
  $('legend').hidden = !trip;
  $('ramp').style.background = `linear-gradient(0deg, ${(shown ? CHL_PALETTE : PALETTE).join(',')})`;
}

function drawOcean() {
  const ocean = trip?.ocean;
  const set = (id: string, data?: GeoJSON.FeatureCollection) =>
    (map.getSource(id) as maplibregl.GeoJSONSource).setData(data ?? { type: 'FeatureCollection', features: [] });
  // Every 5 cm from 30 below to 50 above usual.
  const heights = Array.from({ length: 17 }, (_, i) => (i - 6) * 0.05);
  set('height-lines', ocean?.height && contourLines(ocean.height.field, heights, (m) => `${m > 0.001 ? '+' : ''}${Math.round(m * 100)} cm`));
  set('chl-lines', ocean?.chlorophyll && contourLines(ocean.chlorophyll.field, [0.2, 0.5, 1], (v) => `chl ${v}`));
  const dated = (id: string, iso: string | undefined, what: string) =>
    ($(id).textContent = iso ? `${what} Newest ${dayName(iso.slice(0, 10))}.` : 'Tap Download to get this.');
  dated('height-date', ocean?.height?.newest, 'Lines every 5 cm; dashed is lower than usual.');
  dated('chl-date', ocean?.chlorophyll?.newest, 'Lines at 0.2, 0.5 and 1 mg/m³, from the last 7 days.');
}

/** The currents for the day shown; if that day is missing, the newest there is. */
function shownCurrent(): Current | undefined {
  const all = trip?.ocean?.currents;
  const date = shownDay()?.date;
  return all && ((date && all[date]) || all[Object.keys(all).sort().at(-1)!]);
}

const fast = new WeakMap<Current, Float32Array>();
let drawn: (View & { current: Current }) | undefined;

/** Lines are redrawn only on a new day or zoom, or when the screen leaves the drawn area. */
function drawCurrents() {
  if (!map.getSource('currents')) return;
  const current = shownCurrent();
  $('current-date').textContent = current
    ? `Computer model, about 8 km, without tide. ${dayName(current.time.slice(0, 10))}, early afternoon.`
    : 'Tap Download to get this.';
  const set = (id: string, data: GeoJSON.FeatureCollection) => (map.getSource(id) as maplibregl.GeoJSONSource).setData(data);
  if (!current || !input('current-on').checked) {
    drawn = undefined;
    set('currents', { type: 'FeatureCollection', features: [] });
    set('current-arrows', { type: 'FeatureCollection', features: [] });
    return;
  }
  const b = map.getBounds();
  const zoom = map.getZoom();
  if (
    drawn?.current === current && Math.abs(drawn.zoom - zoom) < 0.25 &&
    b.getWest() >= drawn.west && b.getEast() <= drawn.east && b.getSouth() >= drawn.south && b.getNorth() <= drawn.north
  )
    return;
  const dx = (b.getEast() - b.getWest()) * 0.25;
  const dy = (b.getNorth() - b.getSouth()) * 0.25;
  drawn = { current, zoom, west: b.getWest() - dx, east: b.getEast() + dx, south: b.getSouth() - dy, north: b.getNorth() + dy };
  if (!fast.has(current)) fast.set(current, fastSpots(current.u, current.v));
  const { lines, arrows } = streamlines(current, fast.get(current)!, drawn);
  set('currents', lines);
  set('current-arrows', arrows);
}

/** What the ocean layers that are switched on say about a point. */
function oceanAt(lon: number, lat: number): string[] {
  const ocean = trip?.ocean;
  const lines: string[] = [];
  if (ocean?.chlorophyll && (input('chl-on').checked || input('chl-colour').checked)) {
    const v = fieldAt(ocean.chlorophyll.field, lon, lat);
    lines.push(v === undefined ? 'Chlorophyll: no reading' : `Chlorophyll ${v.toFixed(2)} mg/m³`);
  }
  if (ocean?.height && input('height-on').checked) {
    const v = fieldAt(ocean.height.field, lon, lat);
    if (v !== undefined) lines.push(`Sea height ${v > 0 ? '+' : ''}${Math.round(v * 100)} cm`);
  }
  const current = shownCurrent();
  if (current && input('current-on').checked) {
    const at = sample(current, lon, lat);
    if (at) {
      const { knots, toward } = flow(at.u, at.v);
      lines.push(`Current ${knots.toFixed(1)} kn toward ${bearingLabel(toward)}`);
    }
  }
  return lines;
}

/** Stretch the colours to the water on screen. */
function stretch() {
  const current = shownDay();
  if (!current) return;
  const b = map.getBounds();
  const range = visibleRange(satellite()?.grid ?? current.grid, { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() });
  if (!range) return;
  sstLayer.setRange(range);
  satLayer.setRange(range);
  $('legend').hidden = false;
  const chl = chlColour();
  $('hi').textContent = chl ? '3' : `${range[1].toFixed(1)}°`;
  $('mid').textContent = chl ? '0.4' : `${((range[0] + range[1]) / 2).toFixed(1)}°`;
  $('lo').textContent = chl ? '0.05' : `${range[0].toFixed(1)}°`;
  $('helm-lo').textContent = `${range[0].toFixed(1)}°`;
  $('helm-hi').textContent = `${range[1].toFixed(1)}°`;
}

// ---- Breaks and isotherms ----
/** Days saved by an earlier version have no break lines yet, or out-of-date ones. */
async function ensureBreaks() {
  if (!trip || trip.days.every((d) => d.breaksVersion === BREAKS_VERSION)) return;
  for (const d of trip.days) {
    d.breaks = detectBreaks(d.grid);
    d.breaksVersion = BREAKS_VERSION;
  }
  await put('trip', trip);
}

const strength = () => input('strength').value;
const shownLines = (): BreakCollection['features'] =>
  (shownDay()?.breaks?.features ?? []).filter(
    (f) => strength() === 'all' || f.properties.class === 'strong' || (strength() === 'medium' && f.properties.class === 'medium'),
  );

let trolling: ReturnType<typeof createTrolling> | undefined;

const helm = createHelm(map, {
  shown: shownLines,
  strong: () => (shownDay()?.breaks?.features ?? []).filter((f) => f.properties.class === 'strong'),
  grid: () => shownDay()?.grid,
});

function drawBreaks() {
  (map.getSource('breaks') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features: shownLines() });
  labelBreaks();
  updateBar();
}

/** One label for each strong break, in the middle of the part of it that is on screen. */
function labelBreaks() {
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const features: GeoJSON.Feature[] = [];
  for (const line of shownLines()) {
    if (line.properties.class !== 'strong') continue;
    const visible = line.geometry.coordinates.filter((c) => {
      const p = map.project(c as [number, number]);
      // Stay clear of the bars and the round buttons.
      return p.x > 40 && p.x < width - 100 && p.y > 90 && p.y < height - 90;
    });
    if (!visible.length) continue;
    features.push({
      type: 'Feature',
      properties: { label: `+${line.properties.jump.toFixed(1)}°` },
      geometry: { type: 'Point', coordinates: visible[visible.length >> 1] },
    });
  }
  (map.getSource('break-labels') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features });
}

function drawIsotherms() {
  const grid: Grid | undefined = shownDay()?.grid;
  const levels = input('levels').value.split(/[,\s]+/).map(Number).filter((n) => n > 0);
  const soft = grid && levels.length ? smooth(toCelsius(grid), grid.width, grid.height, 1.5) : undefined;
  (map.getSource('isotherms') as maplibregl.GeoJSONSource).setData({
    type: 'FeatureCollection',
    features: (soft ? levels : []).map((level) => ({
      type: 'Feature',
      properties: { label: `${level}°` },
      geometry: {
        type: 'MultiLineString',
        coordinates: isotherm(soft!, grid!.width, grid!.height, level).map((l) => l.map(([x, y]) => toLonLat(grid!, x, y))),
      },
    })),
  });
}

/** Dark lines read best by day; on the red night screen they need to be light. */
function contourLook() {
  if (!map.getLayer('contour-names')) return;
  const night = document.documentElement.classList.contains('night');
  for (const id of ['contours-far', 'contours-near']) map.setPaintProperty(id, 'line-color', night ? '#b0b0b0' : '#04101c');
  map.setPaintProperty('contour-names', 'text-color', night ? '#c8c8c8' : '#04101c');
  map.setPaintProperty('contour-names', 'text-halo-color', night ? '#000000' : 'rgba(255, 255, 255, 0.6)');
}

function showDay() {
  helm.clear();
  document.querySelectorAll<HTMLButtonElement>('#days button').forEach((b) => b.classList.toggle('on', Number(b.dataset.day) === day));
  const current = shownDay();
  if (!current) return;
  sstLayer.setData(current.grid, underCoast(toCelsius(current.grid), current.grid.width, current.grid.height));
  stretch();
  drawBreaks();
  drawIsotherms();
  drawCurrents();
  trolling?.refresh();
  void showStatus();
}

function read([lon, lat]: LonLat): Reading {
  const grid = shownDay()?.grid;
  if (!grid) return {};
  const sat = satellite();
  return {
    temp: valueAt(grid, lon, lat),
    gradient: gradientAt(grid, lon, lat),
    satellite: sat && { temp: valueAt(sat.grid, lon, lat), time: readingTime(sat, lon, lat) },
    extra: oceanAt(lon, lat),
  };
}

// ---- Bottom data bar ----
let positionFormat = (localStorage.getItem('position-format') as PositionFormat | null) ?? 'dm';
let gpsProblem: string | undefined = 'Waiting for GPS';

const reading = (id: string, value: string, unit = '') => {
  $(id).replaceChildren(value, Object.assign(document.createElement('small'), { textContent: unit }));
};

function updateBar() {
  const boat = currentBoat();
  reading('sog', boat ? boat.sog.toFixed(1) : '—', boat ? ' kn' : '');
  const cog = boat?.cog === undefined ? undefined : bearingLabel(boat.cog);
  reading('cog', cog ? cog.slice(0, -1) : '—', cog ? 'T' : '');
  const temp = boat && read(boat.at).temp;
  reading('boat-sst', temp === undefined ? '—' : temp.toFixed(1), temp === undefined ? '' : ' °C');
  const nearest = boat && nearestOnLines(boat.at, shownLines().map((f) => f.geometry.coordinates));
  reading('nearest', nearest ? `${nearest.nm.toFixed(1)} nm` : '—', nearest ? ` ${bearingLabel(nearest.bearing)}` : '');
  $('position').textContent = boat ? formatPosition(boat.at, positionFormat) : (gpsProblem ?? 'Waiting for GPS');
  helm.update();
  if (!boat && gpsProblem) $('helm-course').textContent = gpsProblem;
}

// ---- Offline status and download ----
let progress = '';
let failure = '';
/** True when only the extra layers missed out, not the temperatures. */
const extrasOnly = () => failure.startsWith('not all');

/** True once the app itself is saved for offline. Without that, saved data is no use. */
async function appSaved(waitMs: number) {
  if (!import.meta.env.PROD) return true;
  if (!('serviceWorker' in navigator)) return false;
  return Promise.race([
    navigator.serviceWorker.ready.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), waitMs)),
  ]);
}

async function showStatus() {
  const app = progress ? true : await appSaved(8000);
  const downloadAge = trip ? (Date.now() - trip.downloadedAt) / DAY_MS : 0;
  // Calendar days between the newest data and today, on the iPad's own clock.
  const dataAge = trip ? (Date.parse(new Date().toLocaleDateString('en-CA')) - Date.parse(trip.days[0].date)) / DAY_MS : 0;
  const old = dataAge > 2 || downloadAge > 2;
  const [text, warn] = progress ? ['Downloading…', false]
    : failure && !extrasOnly() ? ['Download failed', true]
    : !trip ? ['Not downloaded', true]
    : !app ? ['Not offline', true]
    : old ? ['Old data', true]
    : ['Offline ready', false];
  const chip = $('chip');
  chip.textContent = `${warn ? '⚠' : progress ? '↓' : '✓'} ${text}`;
  chip.classList.toggle('warn', warn as boolean);
  $('helm-data').textContent = trip
    ? `${dayName(shownDay()!.date)} · ${old ? '⚠ old data' : !app || progress || failure ? text.toLowerCase() : 'offline'}`
    : text;

  const lines = progress ? [progress]
    : [
        ...(!failure ? [] : extrasOnly()
          ? [`Note: ${failure}.`]
          : [`Download failed: ${failure}.${trip ? ' Your previous download is still here.' : ''}`]),
        ...(trip
          ? [
              `Temperatures: ${dayName(trip.days[trip.days.length - 1].date)} to ${dayName(trip.days[0].date)}`,
              `Downloaded ${new Date(trip.downloadedAt).toLocaleString('en-NZ', { weekday: 'short', hour: 'numeric', minute: '2-digit' })} · ${mb(trip.bytes)}`,
              ...(old ? ['This is old. Download again while you have internet.'] : []),
            ]
          : [saved ? 'The app has been updated. Tap Download while you have internet.' : 'Tap Download while you have internet.']),
        ...(app ? [] : ['The app itself is not saved yet. Close it, reopen with internet and download again.']),
      ];
  $('details').replaceChildren(...lines.map((t) => Object.assign(document.createElement('div'), { textContent: t })));
}

function showDayButtons() {
  // Oldest on the left, newest on the right.
  const buttons = (trip?.days ?? []).map((d, i) => {
    const b = document.createElement('button');
    b.textContent = dayName(d.date, i === 0);
    b.dataset.day = String(i);
    b.onclick = () => ((day = i), showDay());
    return b;
  });
  $('days').replaceChildren(...buttons.reverse());
}

async function download() {
  const button = $<HTMLButtonElement>('download');
  button.disabled = true;
  failure = '';
  let bytes = 0;
  const say = (step: string) => {
    progress = `Downloading ${step} · ${mb(bytes)}`;
    void showStatus();
  };
  openPanel('details');
  try {
    await navigator.storage?.persist?.();
    say('app files');
    if (!(await appSaved(30_000))) throw new Error('the app could not be saved for offline; close it, reopen and try again');

    let base = await get<{ version: string; data: ArrayBuffer }>('basemap');
    if (base?.version !== BASEMAP_VERSION) {
      const res = await fetch(BASEMAP_URL, { cache: 'no-store' });
      if (!res.ok || !res.body) throw new Error(`base map: HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length'));
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      const reader = res.body.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        chunks.push(r.value);
        bytes += r.value.length;
        say(`map${total ? ` (${mb(total)})` : ''}`);
      }
      base = { version: BASEMAP_VERSION, data: await new Blob(chunks).arrayBuffer() };
      await put('basemap', base);
    } else bytes += base.data.byteLength;

    say('the latest date from NOAA');
    const newest = Date.parse(await latestTime());
    const days: Trip['days'] = [];
    for (let back = 0; back < DAYS; back++) {
      const time = new Date(newest - back * DAY_MS).toISOString().replace('.000Z', 'Z');
      const date = time.slice(0, 10);
      say(`temperature for ${dayName(date)} (${back + 1} of ${DAYS})`);
      const grid = await fetchGrid(time);
      bytes += grid.values.byteLength;
      say(`break lines for ${dayName(date)}`);
      days.push({ date, grid, breaks: detectBreaks(grid), breaksVersion: BREAKS_VERSION });
    }

    // Extra to the trip: if it fails, keep any earlier picture (it is labelled with its own time).
    let sat = trip?.satellite;
    try {
      say('satellite picture');
      sat = await fetchSatellite((done, of) => say(`satellite picture (${done} of ${of})`));
    } catch {
      failure = 'satellite';
    }
    if (sat) bytes += sat.grid.values.byteLength + sat.from.byteLength;

    const { ocean, missed } = await fetchOcean(trip?.ocean, say);
    if (failure) missed.unshift('the satellite picture');
    if (missed.length) failure = `not all layers arrived (missing: ${missed.join(', ')}); everything else did`;
    const flows = await fetchCurrents(
      days.map((d) => d.date),
      trip?.ocean?.currents,
      (done, of) => say(done ? `currents (${done} of ${of})` : 'currents'),
    );
    ocean.currents = flows.currents;
    if (flows.missed) {
      failure = `not all layers arrived (missing: ${[...(failure ? missed : []), 'currents'].join(', ')}); everything else did`;
    }
    for (const f of [ocean.height?.field, ...Object.values(ocean.currents).flatMap((c) => [c.u, c.v]), ocean.chlorophyll?.field])
      bytes += f?.values.byteLength ?? 0;

    const next: Trip = { format: 2, downloadedAt: Date.now(), bytes, days, satellite: sat, ocean };
    await put('trip', next); // replaces the old download only now that everything arrived
    trip = next;
    day = 0;
    // The first time, reload so the map reads the saved copy instead of the web.
    if (!savedBase) return location.reload();
    showDayButtons();
    drawOcean();
    satLook();
    chlLook();
    showDay();
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  } finally {
    progress = '';
    button.disabled = false;
    void showStatus();
  }
}

// ---- Panels, layers and settings ----
const PANELS = ['layers', 'settings', 'details'] as const;
function openPanel(name: (typeof PANELS)[number] | undefined) {
  for (const id of PANELS) $(id).classList.toggle('open', id === name);
  $('layers-button').classList.toggle('on', name === 'layers');
  $('helm-layers').classList.toggle('on', name === 'layers');
  $('settings-button').classList.toggle('on', name === 'settings');
  // A tap readout would sit half under the panel.
  if (name) $('readout').hidden = $('cross').hidden = true;
}
const togglePanel = (name: (typeof PANELS)[number]) => openPanel($(name).classList.contains('open') ? undefined : name);

/** A control whose value is kept between visits. */
function remembered(id: string, apply: () => void) {
  const control = input(id);
  const key = `setting-${id}`;
  const stored = localStorage.getItem(key);
  if (stored !== null) {
    if (control.type === 'checkbox') control.checked = stored === 'true';
    else control.value = stored;
  }
  control.addEventListener(control.type === 'range' ? 'input' : 'change', () => {
    localStorage.setItem(key, control.type === 'checkbox' ? String(control.checked) : control.value);
    apply();
  });
  return apply;
}

/** Each layer: its map layers and the paint settings its opacity slider drives. */
type Paint = Parameters<maplibregl.Map["setPaintProperty"]>[1];
const LAYERS: Record<string, [layer: string, property: Paint, full: number][]> = {
  chl: [['chl-lines', 'line-opacity', 1], ['chl-names', 'text-opacity', 1]],
  height: [['height-lines', 'line-opacity', 1], ['height-names', 'text-opacity', 1]],
  current: [['current-glow', 'line-opacity', 1], ['current-casing', 'line-opacity', 1], ['current-lines', 'line-opacity', 1], ['current-heads', 'icon-opacity', 1]],
  breaks: [['breaks', 'line-opacity', 1], ['breaks-casing', 'line-opacity', 0.7], ['break-labels', 'text-opacity', 1], ['break-labels', 'icon-opacity', 1]],
  iso: [['isotherms', 'line-opacity', 0.75], ['isotherm-names', 'text-opacity', 1]],
  depth: [['contours-far', 'line-opacity', 0.7], ['contours-near', 'line-opacity', 0.7], ['contour-names', 'text-opacity', 1]],
  seamarks: [['seamarks', 'circle-opacity', 1], ['seamarks', 'circle-stroke-opacity', 1], ['seamark-names', 'text-opacity', 1]],
  track: [['track', 'line-opacity', 1]],
};

function wireLayers() {
  const apply: (() => void)[] = [];
  const colour = () => {
    satLook();
    chlLook();
    stretch();
  };
  for (const id of ['sst-on', 'sst-opacity', 'sat-on', 'sat-opacity', 'chl-colour']) apply.push(remembered(id, colour));
  for (const [name, targets] of Object.entries(LAYERS)) {
    const update = () => {
      for (const [layer, property, full] of targets) {
        if (!map.getLayer(layer)) continue;
        map.setLayoutProperty(layer, 'visibility', input(`${name}-on`).checked ? 'visible' : 'none');
        map.setPaintProperty(layer, property, full * Number(input(`${name}-opacity`).value));
      }
    };
    apply.push(remembered(`${name}-on`, update), remembered(`${name}-opacity`, update));
  }
  input('chl-opacity').addEventListener('input', chlLook);
  input('current-on').addEventListener('change', drawCurrents);
  remembered('strength', drawBreaks);
  remembered('levels', drawIsotherms);
  return () => apply.forEach((f) => f());
}

function wireSettings() {
  const awake = input('awake');
  const keep = wakeLock((on, problem) => {
    awake.checked = on;
    $('awake-note').textContent = problem ?? '';
  });
  awake.addEventListener('change', () => keep(awake.checked));

}

// ---- Night/helm mode ----
function setNight(night: boolean) {
  openPanel(undefined);
  // Measuring and the course line have no off switch on the other screen.
  if ($('measure').classList.contains('on')) $('measure').click();
  helm.clear();
  $('readout').hidden = $('cross').hidden = true;
  document.documentElement.classList.toggle('night', night);
  localStorage.setItem('night', night ? '1' : '');
  sstLayer.setPalette(night ? NIGHT_PALETTE : PALETTE);
  satLayer.setPalette(night ? NIGHT_PALETTE : PALETTE);
  contourLook();
}

const applyLayers = wireLayers();
wireSettings();
if (localStorage.getItem('night') === '1') setNight(true);
$('helm-layers').addEventListener('click', () => togglePanel('layers'));
for (const id of ['waypoint', 'measure']) $(id).addEventListener('click', () => openPanel(undefined));
$('layers-button').addEventListener('click', () => togglePanel('layers'));
$('settings-button').addEventListener('click', () => togglePanel('settings'));
$('chip').addEventListener('click', () => togglePanel('details'));
$('download').addEventListener('click', () => void download());
$('zoom-in').addEventListener('click', () => map.zoomIn());
$('zoom-out').addEventListener('click', () => map.zoomOut());
$('position').addEventListener('click', () => {
  positionFormat = positionFormat === 'dm' ? 'decimal' : 'dm';
  localStorage.setItem('position-format', positionFormat);
  updateBar();
});
$('ramp').style.background = `linear-gradient(0deg, ${PALETTE.join(',')})`;
showDayButtons();
updateBar();
void showStatus();

map.on('load', async () => {
  // Above the sea colour, below the land.
  const belowLand = map.getStyle().layers[1].id;
  map.addLayer(sstLayer, belowLand);
  map.addLayer(satLayer, belowLand);
  map.addLayer(chlLayer, belowLand);
  chlLayer.setPalette(CHL_PALETTE);
  applyLayers();
  contourLook();
  map.on('moveend', () => {
    stretch();
    labelBreaks();
    drawCurrents();
  });
  // Touching the chart closes any open panel.
  map.on('click', () => openPanel(undefined));
  await ensureBreaks();
  let marks: Awaited<ReturnType<typeof startMarks>> | undefined;
  trolling = createTrolling(
    map,
    {
      day: shownDay,
      others: () => (trip?.days ?? []).filter((_, i) => i !== day).flatMap((d) => (d.breaks ? [d.breaks] : [])),
      current: shownCurrent,
      dayName,
    },
    helm,
    () => marks,
  );
  drawOcean();
  showDay();
  const shown = (marks = await startMarks(map, read, { tap: trolling.tap, scoreAt: trolling.scoreAt }));
  const boat = await startGps(map, (problem) => {
    gpsProblem = problem;
    updateBar();
  });
  $('centre').addEventListener('click', () => {
    if (!boat.centre()) updateBar();
  });
  /** A short message beside the boat, or in the middle of the screen. */
  const say = (text: string) => {
    const c = map.getCenter();
    const note = Object.assign(document.createElement('div'), { textContent: text, className: 'big' });
    shown.show(currentBoat()?.at ?? [c.lng, c.lat], [note], 4);
  };
  $('night-button').addEventListener('click', () => {
    setNight(true);
    boat.centre();
  });
  $('day-mode').addEventListener('click', () => setNight(false));
  $('helm-centre').addEventListener('click', () => {
    if (!boat.centre()) say('No GPS yet');
  });
  $('mark-fish').addEventListener('click', async () => {
    if (!(await shown.markFish())) say('No GPS yet');
  });
  $('goto').addEventListener('click', () => {
    shown.hide();
    const problem = helm.toggle();
    if (problem) say(problem);
  });
  const orient = $('orient');
  orient.addEventListener('click', () => {
    const courseUp = boat.toggleCourseUp();
    orient.textContent = courseUp ? 'C-UP' : 'N-UP';
    orient.classList.toggle('on', courseUp);
  });
});
