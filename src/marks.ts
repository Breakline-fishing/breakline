// Tap readout, waypoints, measuring and GPX export.
import type * as maplibregl from 'maplibre-gl';
import { bearing, bearingLabel, distanceNm, formatPosition, toGpx, type LonLat, type Waypoint } from './geo';
import { boatPosition } from './gps';
import { get, keys, put, type TrackPoint } from './store';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
};

/** What the chart knows about a tapped point. */
export interface Reading {
  temp?: number;
  /** °C per km around the point. */
  gradient?: number;
  /** Set while the satellite layer is showing. No temperature means cloud. */
  satellite?: { temp?: number; time?: number };
  /** Lines of text for whichever ocean layers are showing. */
  extra?: string[];
}

export const hourName = (time: number) => new Date(time).toLocaleString('en-NZ', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const degrees = (t: number) => `${t.toFixed(1)} °C`;

const range = (from: LonLat | undefined, to: LonLat) =>
  from ? `${distanceNm(from, to).toFixed(1)} nm ${bearingLabel(bearing(from, to))}` : 'no GPS yet';

export interface MarkOptions {
  /** Takes over a tap first, for trolling zones and saved routes. */
  tap?: (at: LonLat, point: { x: number; y: number }) => HTMLElement[] | undefined;
  /** The trolling score at a spot, saved with fish marks. */
  scoreAt?: (at: LonLat) => Promise<number | undefined>;
}

export async function startMarks(map: maplibregl.Map, read: (at: LonLat) => Reading, options: MarkOptions = {}) {
  let waypoints = (await get<Waypoint[]>('waypoints')) ?? [];
  const source = (id: string) => map.getSource(id) as maplibregl.GeoJSONSource;

  // ---- The small box beside a tapped point ----
  const box = $('readout');
  const cross = $('cross');
  let anchor: LonLat | undefined;
  let timer: number | undefined;

  const place = () => {
    if (!anchor) return;
    const p = map.project(anchor);
    cross.style.left = `${p.x}px`;
    cross.style.top = `${p.y}px`;
    // Never over the bars or buttons.
    const night = document.documentElement.classList.contains('night');
    const top = night ? 8 : $('toolbar').getBoundingClientRect().bottom + 8;
    const bottom = $(night ? 'helm-actions' : 'databar').getBoundingClientRect().top - 8;
    const right = night ? window.innerWidth - 8 : $('tools').getBoundingClientRect().left - 8;
    const { offsetWidth: w, offsetHeight: h } = box;
    const x = p.x + 18 + w > right ? p.x - 18 - w : p.x + 18;
    const left = Math.max(8, Math.min(x, right - w));
    let y = Math.max(top, Math.min(p.y + 18, bottom - h));
    if (night)
      for (const id of ['helm-card', 'helm-right']) {
        const r = $(id).getBoundingClientRect();
        if (left < r.right && left + w > r.left && y < r.bottom) y = r.bottom + 8;
      }
    box.style.left = `${left}px`;
    box.style.top = `${y}px`;
  };
  const hide = () => {
    window.clearTimeout(timer);
    anchor = undefined;
    box.hidden = cross.hidden = true;
  };
  /** `seconds` = 0 keeps the box until it is closed. */
  const show = (at: LonLat, content: HTMLElement[], seconds = 6) => {
    window.clearTimeout(timer);
    anchor = at;
    box.replaceChildren(...content);
    if (!seconds) {
      const close = el('button', '✕', 'close');
      close.setAttribute('aria-label', 'Close');
      // Closing a measurement also ends measuring.
      close.onclick = () => (measuring ? measureButton.click() : hide());
      box.append(close);
    }
    box.hidden = cross.hidden = false;
    place();
    if (seconds) timer = window.setTimeout(hide, seconds * 1000);
  };
  map.on('move', place);

  // ---- Waypoints ----
  const drawWaypoints = () =>
    source('waypoints').setData({
      type: 'FeatureCollection',
      features: waypoints.map((w) => ({
        type: 'Feature',
        properties: { id: w.id, name: w.name },
        geometry: { type: 'Point', coordinates: [w.lon, w.lat] },
      })),
    });
  const save = async (next: Waypoint[]) => {
    await put('waypoints', next);
    waypoints = next;
    drawWaypoints();
  };
  drawWaypoints();

  const showWaypoint = (w: Waypoint) => {
    const at: LonLat = [w.lon, w.lat];
    const name = el('input');
    name.value = w.name;
    name.setAttribute('aria-label', 'Waypoint name');
    name.onchange = () => void save(waypoints.map((o) => (o.id === w.id ? { ...o, name: name.value.trim() || o.name } : o)));
    const remove = el('button', 'Delete');
    remove.onclick = () => {
      // Two taps, so a wet screen cannot delete a mark by accident.
      if (remove.textContent === 'Delete') return void (remove.textContent = 'Tap again to delete');
      hide();
      void save(waypoints.filter((o) => o.id !== w.id));
    };
    const score = w.score === undefined ? [] : [el('div', `Trolling score ${w.score} when marked`, 'sub')];
    show(at, [name, el('div', formatPosition(at, 'dm'), 'sub'), el('div', range(boatPosition(), at), 'sub'), ...score, remove], 0);
  };
  const dropWaypoint = async ([lon, lat]: LonLat) => {
    let n = waypoints.length + 1;
    while (waypoints.some((w) => w.name === `WP${n}`)) n++;
    const w: Waypoint = { id: crypto.randomUUID(), name: `WP${n}`, lon, lat, time: Date.now() };
    await save([...waypoints, w]);
    showWaypoint(w);
  };

  /** One tap at the helm: a waypoint at the boat, with no typing. */
  const markFish = async () => {
    const at = boatPosition();
    if (!at) return false;
    let n = 1;
    while (waypoints.some((w) => w.name === `Fish ${n}`)) n++;
    const name = `Fish ${n}`;
    const id = crypto.randomUUID();
    await save([...waypoints, { id, name, lon: at[0], lat: at[1], time: Date.now() }]);
    // The trolling score is added once it is worked out, so it never holds up the mark.
    void options.scoreAt?.(at).then(
      async (score) => {
        if (score !== undefined) await save(waypoints.map((o) => (o.id === id ? { ...o, score } : o)));
      },
      () => {},
    );
    show(at, [el('div', `${name} marked`, 'big'), el('div', formatPosition(at, 'dm'), 'sub')], 4);
    return true;
  };

  // ---- Measuring ----
  let measuring: LonLat[] | undefined;
  const drawMeasure = () =>
    source('measure').setData({
      type: 'FeatureCollection',
      features: [
        ...(measuring ?? []).map((c): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } })),
        ...((measuring?.length ?? 0) > 1
          ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: measuring! } } as GeoJSON.Feature]
          : []),
      ],
    });
  const measureTap = (at: LonLat) => {
    measuring!.push(at);
    drawMeasure();
    const n = measuring!.length;
    if (n === 1) return show(at, [el('div', 'Tap the next point', 'sub')], 0);
    let total = 0;
    for (let i = 1; i < n; i++) total += distanceNm(measuring![i - 1], measuring![i]);
    const content = [el('div', range(measuring![n - 2], at), 'big')];
    if (n > 2) content.push(el('div', `Total ${total.toFixed(1)} nm`, 'sub'));
    show(at, content, 0);
  };
  const measureButton = $('measure');
  measureButton.addEventListener('click', () => {
    measuring = measuring ? undefined : [];
    measureButton.classList.toggle('on', !!measuring);
    hide();
    drawMeasure();
  });
  $('waypoint').addEventListener('click', () => {
    const c = map.getCenter();
    void dropWaypoint(boatPosition() ?? [c.lng, c.lat]);
  });

  // ---- Touches on the chart ----
  // iPadOS sends no "contextmenu" event for a long press, so time the touch ourselves.
  let hold: number | undefined;
  let start: maplibregl.Point | undefined;
  let longPressed = false;
  const cancel = () => window.clearTimeout(hold);
  map.on('touchstart', (e) => {
    cancel();
    longPressed = false;
    if (e.originalEvent.touches.length !== 1) return;
    start = e.point;
    const at: LonLat = [e.lngLat.lng, e.lngLat.lat];
    hold = window.setTimeout(() => {
      longPressed = true;
      void dropWaypoint(at);
    }, 650);
  });
  map.on('touchmove', (e) => {
    if (start && e.point.dist(start) > 12) cancel();
  });
  map.on('touchend', (e) => {
    cancel();
    // Stop the lift-off from also counting as a tap, which would replace the new box.
    if (longPressed) e.originalEvent.preventDefault();
  });
  map.on('touchcancel', cancel);
  // Right-click on a computer.
  map.on('contextmenu', (e) => {
    if (!longPressed) void dropWaypoint([e.lngLat.lng, e.lngLat.lat]);
  });

  map.on('click', (e) => {
    if (longPressed) return void (longPressed = false);
    const at: LonLat = [e.lngLat.lng, e.lngLat.lat];
    if (measuring) return measureTap(at);
    const { x, y } = e.point;
    const near = (reach: number, layers: string[]) =>
      map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers: layers.filter((id) => map.getLayer(id)) });
    const mark = near(22, ['waypoints'])[0];
    const w = mark && waypoints.find((o) => o.id === mark.properties.id);
    if (w) return showWaypoint(w);
    const taken = options.tap?.(at, e.point);
    if (taken) return show(at, taken, 0);

    const { temp, gradient, satellite, extra = [] } = read(at);
    const content = satellite
      ? [
          el('div', satellite.temp === undefined ? 'Cloud here' : degrees(satellite.temp), 'big'),
          el('div', satellite.time === undefined ? 'No satellite reading' : `Satellite, ${hourName(satellite.time)}`, 'sub'),
          el('div', temp === undefined ? 'No daily map value' : `Daily map ${degrees(temp)}`, 'sub'),
        ]
      : [el('div', temp === undefined ? 'No temperature here' : degrees(temp), 'big')];
    const line = near(14, ['breaks'])[0];
    if (line) {
      const { jump, warm, cold } = line.properties;
      content.push(
        el('div', `Break +${Number(jump).toFixed(1)}° · warm ${Number(warm).toFixed(1)}° · cold ${Number(cold).toFixed(1)}°`, 'sub'),
        el('div', range(boatPosition(), at), 'sub'),
      );
    } else {
      const strength = gradient === undefined ? '' : `Break ${gradient.toFixed(2)} °C/km · `;
      content.push(el('div', strength + range(boatPosition(), at), 'sub'));
    }
    content.push(...extra.map((text) => el('div', text, 'sub')));
    show(at, content);
  });

  // ---- GPX export ----
  // The file is built before the second tap, because iPadOS only allows sharing straight from a tap.
  const button = $<HTMLButtonElement>('export');
  const note = $('export-note');
  let file: File | undefined;
  const reset = () => {
    button.dataset.ready = '';
    button.textContent = 'Export GPX';
  };
  button.onclick = async () => {
    if (button.dataset.ready !== 'yes') {
      const tracks = [];
      for (const key of await keys('track:')) tracks.push({ name: `Track ${key.slice(6)}`, points: (await get<TrackPoint[]>(key)) ?? [] });
      const days = tracks.filter((t) => t.points.length > 1).length;
      const routes = (await get<{ name: string; points: LonLat[] }[]>('routes')) ?? [];
      if (!waypoints.length && !days && !routes.length) return void (note.textContent = 'No waypoints or track to export yet.');
      file = new File([toGpx(waypoints, tracks, routes)], `breakline-${new Date().toLocaleDateString('en-CA')}.gpx`, { type: 'application/gpx+xml' });
      note.textContent = `${waypoints.length} waypoint(s), ${routes.length ? `${routes.length} route(s), ` : ''}${days} day(s) of track.`;
      button.dataset.ready = 'yes';
      button.textContent = 'Save GPX file';
      return;
    }
    reset();
    if (navigator.canShare?.({ files: [file!] })) {
      await navigator.share({ files: [file!] }).catch(() => {});
    } else {
      const link = el('a');
      link.href = URL.createObjectURL(file!);
      link.download = file!.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    }
  };
  // Opening Settings again throws the prepared file away, so it is never out of date.
  $('settings-button').addEventListener('click', () => {
    reset();
    note.textContent = '';
  });

  return { markFish, show, hide };
}
