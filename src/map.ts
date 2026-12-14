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

/** An arrow pointing north, turned by each current's direction. */
function addArrow(map: maplibregl.Map) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  ctx.beginPath();
  for (const [x, y] of [[24, 3], [37, 21], [28, 21], [28, 45], [20, 45], [20, 21], [11, 21]]) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.strokeStyle = '#06121c';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  map.addImage('arrow', ctx.getImageData(0, 0, 48, 48), { pixelRatio: 2 });
}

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
        attribution: '© OpenStreetMap, Protomaps · SST: NASA JPL MUR via NOAA ERDDAP · Sea height, currents, chlorophyll: NOAA, NASA',
      },
      contours: { type: 'geojson', data: asset('contours.geojson'), attribution: 'Depth contours: LINZ, CC BY 4.0' },
      'chl-lines': geo(),
      'height-lines': geo(),
      currents: geo(),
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
      // Below the line names, so arrows make way for them.
      {
        id: 'current-arrows', type: 'symbol', source: 'currents',
        layout: {
          visibility: 'none', 'icon-image': 'arrow', 'icon-rotate': ['get', 'toward'], 'icon-rotation-alignment': 'map',
          // Longer arrows for faster water; crowded ones drop out until you zoom in.
          'icon-size': ['interpolate', ['linear'], ['get', 'knots'], 0, 0.45, 2, 1.4], 'icon-padding': 8,
        },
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
        id: 'current-names', type: 'symbol', source: 'currents', minzoom: 8,
        layout: { visibility: 'none', 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 2] },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#06121c', 'text-halo-width': 1.2 },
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
    if (e.id === 'arrow' && !map.hasImage('arrow')) addArrow(map);
  });
  map.once('load', () => !map.hasImage('arrow') && addArrow(map));
  map.once('load', () => !map.hasImage('pill') && addPill(map));
  map.addControl(new maplibregl.ScaleControl({ unit: 'nautical' }), 'bottom-left');
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
  // Credits start folded away behind the "i".
  map.once('load', () => map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
  return map;
}
