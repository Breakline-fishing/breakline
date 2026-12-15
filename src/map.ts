// The chart: offline base map, temperature image, breaks, isotherms, seamarks, track and boat.
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { PMTiles, Protocol, type Source } from 'pmtiles';
import { layers, namedFlavor } from '@protomaps/basemaps';
import { AREA, BASEMAP_URL, DATA } from './config';

maplibregl.setWorkerUrl(workerUrl);

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const asset = (path: string) => new URL(path, document.baseURI).href;

/** Serve the base map from the downloaded copy if there is one, otherwise from the web. */
function addBasemapProtocol(saved: ArrayBuffer | undefined) {
  const protocol = new Protocol();
  const source: Source | string = saved
    ? { getKey: () => 'basemap', getBytes: async (o, n) => ({ data: saved.slice(o, o + n) }) }
    : asset(BASEMAP_URL);
  const archive = new PMTiles(source);
  protocol.add(archive);
  maplibregl.addProtocol('pmtiles', protocol.tile);
  return archive.source.getKey();
}

/** Strong 2.5 px, medium 2 px, weak 1.5 px at zoom 8, growing a little with zoom. `extra` widens the casing. */
function breakWidth(extra: number): maplibregl.ExpressionSpecification {
  const at = (scale: number): maplibregl.ExpressionSpecification =>
    ['match', ['get', 'class'], 'strong', 2.5 * scale + extra, 'medium', 2 * scale + extra, 1.5 * scale + extra];
  return ['interpolate', ['linear'], ['zoom'], 6, at(0.9), 8, at(1), 13, at(1.6)];
}

/** Thin diagonal lines for no-go areas. */
function addHatch(map: maplibregl.Map) {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(255, 90, 90, 0.12)';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(255, 200, 200, 0.6)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const o of [-size, 0, size]) {
    ctx.moveTo(o, size);
    ctx.lineTo(o + size, 0);
  }
  ctx.stroke();
  map.addImage('hatch', ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
}

/** A small dark rounded label that stretches to fit its text. */
function addPill(map: maplibregl.Map) {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 40;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(6, 18, 28, 0.9)';
  ctx.beginPath();
  ctx.roundRect(0, 0, 48, 40, 20);
  ctx.fill();
  map.addImage('pill', ctx.getImageData(0, 0, 48, 40), {
    pixelRatio: 2,
    stretchX: [[20, 28]],
    stretchY: [[18, 22]],
    content: [14, 8, 34, 32],
  });
}

/** Small arrowheads pointing north, turned by the current's direction. */
function addArrows(map: maplibregl.Map) {
  for (const [name, fill] of [['flow', '#ffffff'], ['flow-fast', '#ff5ce6']] as const) {
    if (map.hasImage(name)) continue;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    ctx.beginPath();
    for (const [x, y] of [[16, 5], [27, 25], [16, 19], [5, 25]]) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#04101c';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.fill();
    map.addImage(name, ctx.getImageData(0, 0, 32, 32), { pixelRatio: 2 });
  }
}

/** Width by speed in knots, much wider where the water is unusually fast. */
const flowWidth = (extra: number): maplibregl.ExpressionSpecification => [
  'interpolate', ['linear'], ['get', 'knots'],
  0, ['case', ['get', 'fast'], 4.5 + extra, 0.8 + extra],
  0.5, ['case', ['get', 'fast'], 4.5 + extra, 1.8 + extra],
  1.5, ['case', ['get', 'fast'], 6 + extra, 3.4 + extra],
];

function style(key: string): maplibregl.StyleSpecification {
  const flavor = namedFlavor('dark');
  const base = (layers('base', flavor, { lang: 'en' }) as maplibregl.LayerSpecification[])
    // No icon sheet is bundled: drop icon-only layers, and show town names as plain text.
    .filter((l) => l.id !== 'pois' && !(l.type === 'symbol' && !l.layout?.['text-field']))
    .map((l) => {
      if (l.type !== 'symbol') return l;
      const { 'icon-image': _image, 'icon-size': _size, ...layout } = l.layout ?? {};
      return { ...l, layout };
    })
    // The sea comes from the background, so the temperature image can sit between it and the land.
    .map((l) => (l.id === 'water' ? { ...l, filter: ['!=', ['get', 'kind'], 'ocean'] } : l))
    .filter((l) => l.id !== 'background') as maplibregl.LayerSpecification[];
  const firstLabel = base.findIndex((l) => l.type === 'symbol');
  const geo = (data: GeoJSON.GeoJSON | string = EMPTY): maplibregl.SourceSpecification => ({ type: 'geojson', data });

  return {
    version: 8,
    glyphs: asset('fonts/') + '{fontstack}/{range}.pbf',
    sources: {
      base: {
        type: 'vector',
        url: `pmtiles://${key}`,
        attribution: '© OpenStreetMap, Protomaps · SST: NASA JPL MUR via NOAA ERDDAP · Sea height, chlorophyll: NOAA, NASA · Currents generated using E.U. Copernicus Marine Service information',
      },
      contours: { type: 'geojson', data: asset('contours.geojson'), attribution: 'Depth contours: LINZ, CC BY 4.0' },
      'chl-lines': geo(),
      'height-lines': geo(),
      currents: geo(),
      'current-arrows': geo(),
      'no-go': {
        type: 'geojson', data: asset('no-go.geojson'),
        attribution: 'Marine reserves and protection areas: DOC, CC BY 4.0 · Trolling depth: NOAA NCEI ETOPO 2022',
      },
      'troll-grounds': geo(),
      'troll-home': geo(),
      'troll-labels': geo(),
      'troll-run': geo(),
      routes: geo(),
      breaks: geo(),
      isotherms: geo(),
      'break-labels': geo(),
      seamarks: geo(asset('seamarks.geojson')),
      track: geo(),
      waypoints: geo(),
      course: geo(),
      goto: geo(),
      measure: geo(),
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': '#0d2230' } },
      // Trolling: marine reserves and High Protection Areas, hatched. The colour layers and the trolling
      // zones are added just below this.
      {
        id: 'no-go-fill', type: 'fill', source: 'no-go', layout: { visibility: 'none' },
        paint: { 'fill-pattern': 'hatch' },
      },
      {
        id: 'no-go-line', type: 'line', source: 'no-go', layout: { visibility: 'none' },
        paint: { 'line-color': '#ffd0d0', 'line-width': 1.2, 'line-opacity': 0.8 },
      },
      // Current lines sit under the land, so the coast trims them. The colour layers are added just below these.
      {
        id: 'current-glow', type: 'line', source: 'currents', filter: ['get', 'fast'],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': 'rgba(255, 70, 225, 0.75)', 'line-width': 15, 'line-blur': 9 },
      },
      {
        id: 'current-casing', type: 'line', source: 'currents', layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['interpolate', ['linear'], ['get', 'knots'], 0, 'rgba(4, 16, 28, 0.35)', 0.5, 'rgba(4, 16, 28, 0.85)'],
          'line-width': flowWidth(2),
        },
      },
      {
        id: 'current-lines', type: 'line', source: 'currents', layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'case', ['get', 'fast'], '#ff5ce6',
            ['interpolate', ['linear'], ['get', 'knots'],
              0, 'rgba(255, 255, 255, 0.4)', 0.3, 'rgba(255, 235, 250, 0.75)', 0.8, 'rgba(255, 170, 235, 1)', 1.5, 'rgba(255, 110, 225, 1)'],
          ],
          'line-width': flowWidth(0),
        },
      },
      {
        id: 'current-heads', type: 'symbol', source: 'current-arrows',
        layout: {
          visibility: 'none', 'icon-image': ['case', ['get', 'fast'], 'flow-fast', 'flow'], 'icon-rotate': ['get', 'toward'],
          'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
          'icon-size': ['interpolate', ['linear'], ['get', 'knots'], 0, 0.65, 1.5, 1.15],
        },
      },
      ...base.slice(0, firstLabel),
      ...(['far', 'near'] as const).map((band): maplibregl.LayerSpecification => ({
        id: `contours-${band}`, type: 'line', source: 'contours',
        ...(band === 'far' ? { maxzoom: 8 } : { minzoom: 8 }),
        filter: ['==', ['get', 'band'], band],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#04101c', 'line-opacity': 0.7, 'line-width': ['match', ['get', 'depth'], [200, 1000], 1.8, 1] },
      })),
      {
        id: 'isotherms', type: 'line', source: 'isotherms', layout: { 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 1, 'line-opacity': 0.75, 'line-dasharray': [4, 4] },
      },
      ...([['chl', '#0f7a2a'], ['height', '#5b1a8c']] as const).flatMap(([name, colour]): maplibregl.LayerSpecification[] => [
        {
          id: `${name}-lines`, type: 'line', source: `${name}-lines`, layout: { visibility: 'none', 'line-join': 'round' },
          paint: {
            'line-color': colour, 'line-width': 2.2,
            // Sea lower than usual is dashed.
            ...(name === 'height' ? { 'line-dasharray': ['step', ['get', 'level'], ['literal', [3, 2]], 0, ['literal', [1, 0]]] } : {}),
          },
        },
        {
          id: `${name}-names`, type: 'symbol', source: `${name}-lines`,
          layout: { visibility: 'none', 'symbol-placement': 'line', 'symbol-spacing': 300, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 12 },
          paint: { 'text-color': '#ffffff', 'text-halo-color': colour, 'text-halo-width': 2 },
        },
      ]),
      {
        id: 'breaks-casing', type: 'line', source: 'breaks', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#06121c', 'line-opacity': 0.7, 'line-width': breakWidth(2.5) },
      },
      {
        id: 'breaks', type: 'line', source: 'breaks', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['match', ['get', 'class'], 'medium', '#ffe66d', '#ffffff'], 'line-width': breakWidth(0) },
      },
      ...base.slice(firstLabel),
      {
        id: 'seamarks', type: 'circle', source: 'seamarks', minzoom: 9,
        filter: ['in', ['get', 'type'], ['literal', [
          'rock', 'wreck', 'obstruction', 'marine_farm', 'harbour',
          'light_major', 'light_minor', 'buoy_lateral', 'buoy_cardinal', 'buoy_isolated_danger', 'buoy_safe_water',
          'buoy_special_purpose', 'beacon_lateral', 'beacon_cardinal', 'beacon_isolated_danger',
        ]]],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2, 13, 6],
          'circle-color': [
            'match', ['get', 'type'],
            ['rock', 'wreck', 'obstruction'], '#ff5d5d',
            ['light_major', 'light_minor'], '#ffe45c',
            'marine_farm', '#c79cff',
            '#7ee0a0',
          ],
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1,
        },
      },
      {
        id: 'seamark-names', type: 'symbol', source: 'seamarks', minzoom: 11,
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 1], 'text-anchor': 'top' },
        paint: { 'text-color': '#cfe3ea', 'text-halo-color': '#000000', 'text-halo-width': 1 },
      },
      {
        id: 'isotherm-names', type: 'symbol', source: 'isotherms',
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 350, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 13 },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#06121c', 'text-halo-width': 1.5 },
      },
      {
        id: 'contour-names', type: 'symbol', source: 'contours', minzoom: 7,
        filter: ['step', ['zoom'], ['==', ['get', 'band'], 'far'], 8, ['==', ['get', 'band'], 'near']],
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 13 },
        paint: { 'text-color': '#04101c', 'text-halo-color': 'rgba(255, 255, 255, 0.6)', 'text-halo-width': 1.2 },
      },
      {
        id: 'break-labels', type: 'symbol', source: 'break-labels',
        layout: {
          'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 14,
          'icon-image': 'pill', 'icon-text-fit': 'both', 'icon-text-fit-padding': [1, 4, 1, 4],
        },
        paint: { 'text-color': '#ffffff' },
      },
      {
        id: 'no-go-label', type: 'symbol', source: 'no-go',
        layout: {
          visibility: 'none', 'text-field': ['concat', ['get', 'name'], '\nno fishing'], 'text-font': ['Noto Sans Italic'], 'text-size': 12,
          'symbol-placement': 'point', 'text-max-width': 9,
        },
        paint: { 'text-color': '#ffe0e0', 'text-halo-color': '#06121c', 'text-halo-width': 1.5 },
      },
      {
        id: 'troll-grounds-line', type: 'line', source: 'troll-grounds', filter: ['==', ['geometry-type'], 'LineString'],
        layout: { visibility: 'none' }, paint: { 'line-color': '#ffffff', 'line-width': 1.2, 'line-opacity': 0.75, 'line-dasharray': [3, 3] },
      },
      {
        id: 'troll-grounds-label', type: 'symbol', source: 'troll-grounds', filter: ['==', ['geometry-type'], 'Point'],
        layout: { visibility: 'none', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': 12, 'text-anchor': 'top' },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#06121c', 'text-halo-width': 1.5 },
      },
      {
        id: 'troll-home', type: 'symbol', source: 'troll-home',
        layout: {
          visibility: 'none', 'text-field': ['concat', '⚓ ', ['get', 'name']], 'text-font': ['Noto Sans Medium'], 'text-size': 13,
          'text-anchor': 'right', 'text-offset': [-0.4, 0], 'text-allow-overlap': true,
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#06121c', 'text-halo-width': 2 },
      },
      {
        id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#9b74ff', 'line-width': 3, 'line-dasharray': [2, 1.5] },
      },
      {
        id: 'troll-transit', type: 'line', source: 'troll-run', filter: ['==', ['get', 'kind'], 'transit'],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 2.5, 'line-dasharray': [2, 2] },
      },
      {
        id: 'troll-run-casing', type: 'line', source: 'troll-run', filter: ['!=', ['get', 'kind'], 'transit'],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#06121c', 'line-width': 9 },
      },
      {
        id: 'troll-run', type: 'line', source: 'troll-run', filter: ['!=', ['get', 'kind'], 'transit'],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#d2c2ff', 'line-width': 5 },
      },
      {
        id: 'troll-label-dots', type: 'circle', source: 'troll-labels', layout: { visibility: 'none' },
        paint: { 'circle-radius': 12, 'circle-color': '#9b74ff', 'circle-stroke-color': '#06121c', 'circle-stroke-width': 2 },
      },
      {
        id: 'troll-label-text', type: 'symbol', source: 'troll-labels',
        layout: {
          visibility: 'none', 'text-field': ['to-string', ['get', 'rank']], 'text-font': ['Noto Sans Medium'], 'text-size': 15,
          'text-allow-overlap': true, 'text-ignore-placement': true,
        },
        paint: { 'text-color': '#ffffff' },
      },
      {
        id: 'troll-label-info', type: 'symbol', source: 'troll-labels',
        layout: {
          visibility: 'none', 'text-field': ['get', 'info'], 'text-font': ['Noto Sans Medium'], 'text-size': 13,
          'text-anchor': 'left', 'text-offset': [1.3, 0], 'icon-image': 'pill', 'icon-text-fit': 'both',
          'icon-text-fit-padding': [1, 5, 1, 5], 'text-allow-overlap': true, 'icon-allow-overlap': true,
        },
        paint: { 'text-color': '#ffffff' },
      },
      {
        id: 'track', type: 'line', source: 'track', layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 3, 'line-dasharray': [0.1, 2] },
      },
      {
        id: 'course', type: 'line', source: 'course',
        paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-dasharray': [4, 3] },
      },
      {
        id: 'goto', type: 'line', source: 'goto', filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': '#ffffff', 'line-width': 3.5, 'line-dasharray': [3, 2] },
      },
      {
        id: 'goto-target', type: 'circle', source: 'goto', filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 15, 'circle-opacity': 0, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 4 },
      },
      {
        id: 'measure', type: 'line', source: 'measure', filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': '#7fd8e8', 'line-width': 3 },
      },
      {
        id: 'measure-points', type: 'circle', source: 'measure', filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 6, 'circle-color': '#0b1520', 'circle-stroke-color': '#7fd8e8', 'circle-stroke-width': 3 },
      },
      {
        id: 'waypoints', type: 'circle', source: 'waypoints',
        paint: { 'circle-radius': 9, 'circle-color': '#ff3df0', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 },
      },
      {
        id: 'waypoint-names', type: 'symbol', source: 'waypoints',
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': 14, 'text-offset': [0, 1], 'text-anchor': 'top', 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.5 },
      },
    ],
  };
}

export function createMap(saved: ArrayBuffer | undefined) {
  const key = addBasemapProtocol(saved);
  const map = new maplibregl.Map({
    container: 'map',
    style: style(key),
    bounds: [AREA.west, AREA.south, AREA.east, AREA.north],
    // The view can never leave the downloaded data, so there are no empty edges.
    maxBounds: [DATA.west, DATA.south, DATA.east, DATA.north],
    maxZoom: 13,
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: false,
  });
  map.touchZoomRotate.disableRotation();
  map.on('styleimagemissing', (e) => {
    if (e.id === 'pill' && !map.hasImage('pill')) addPill(map);
    if (e.id === 'hatch' && !map.hasImage('hatch')) addHatch(map);
    if (e.id.startsWith('flow')) addArrows(map);
  });
  map.once('load', () => addArrows(map));
  map.once('load', () => !map.hasImage('pill') && addPill(map));
  map.addControl(new maplibregl.ScaleControl({ unit: 'nautical' }), 'bottom-left');
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
  // Credits start folded away behind the "i".
  map.once('load', () => map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
  return map;
}
