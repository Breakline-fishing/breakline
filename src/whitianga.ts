// Fishing out of Whitianga: the home port, local grounds, and the two bundled files (no-go areas and depth).
import type { LonLat } from './geo';

export const HOME = { name: 'Whitianga', lon: 175.7086, lat: -36.8326 };

export interface Ground {
  id: string;
  name: string;
  lon: number;
  lat: number;
  radiusNm: number;
}
export const GROUNDS: Ground[] = [
  { id: 'mercury', name: 'Mercury Islands', lon: 175.867, lat: -36.62, radiusNm: 3 },
  { id: 'aldermen', name: 'Aldermen Islands', lon: 176.081, lat: -36.958, radiusNm: 3 },
  { id: 'cuvier', name: 'Cuvier Island', lon: 175.77, lat: -36.435, radiusNm: 3 },
  { id: 'slipper', name: 'Slipper Island', lon: 175.945, lat: -37.049, radiusNm: 3 },
  { id: 'mayor', name: 'Mayor Island', lon: 176.255, lat: -37.289, radiusNm: 3 },
];

/** How far out, how close in, and whether nearer water ranks higher. */
export interface HomeSettings {
  maxNm: number;
  minOffshoreNm: number;
  penalty: boolean;
}
export const HOME_SETTINGS: HomeSettings = { maxNm: 80, minOffshoreNm: 2, penalty: true };

/** NOAA NCEI ETOPO 2022, 15 arc-seconds, metres (below sea level is negative), rows north to south. */
export const DEPTH_GRID = { west: 174.0, north: -35.45, step: 1 / 240, width: 817, height: 661 };
export type Depth = typeof DEPTH_GRID & { values: Int16Array };

export interface NoGoArea {
  name: string;
  /** reserve: marine reserve. hpa: Hauraki Gulf High Protection Area. */
  kind: 'reserve' | 'hpa';
  /** Polygons, each a list of rings (the first is the outside). */
  polygons: LonLat[][][];
}

/**
 * The first, 40 nm depth grid's corner. Temperature cell centres can fall exactly on a depth cell's edge, where
 * rounding picks one side or the other depending on where the counting starts. Counting from this corner, as the
 * first version did, keeps every spot on the same depth cell, so scores within 40 nm stay exactly as they were.
 */
const ANCHOR = { west: 175.2, north: -36.1 };

/** The depth cell a spot is in, or -1 off the grid. */
export function depthCell(d: typeof DEPTH_GRID, lon: number, lat: number) {
  const x = Math.floor((lon - ANCHOR.west) / d.step) + Math.round((ANCHOR.west - d.west) / d.step);
  const y = Math.floor((ANCHOR.north - lat) / d.step) + Math.round((d.north - ANCHOR.north) / d.step);
  return x < 0 || y < 0 || x >= d.width || y >= d.height ? -1 : y * d.width + x;
}

/** Metres below sea level at a spot, or undefined off the grid. Land is negative. */
export function depthAt(d: Depth, lon: number, lat: number): number | undefined {
  const c = depthCell(d, lon, lat);
  return c < 0 ? undefined : -d.values[c];
}

/** Even-odd test against one polygon's rings. */
function inRings(rings: LonLat[][], lon: number, lat: number) {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}
/** Each polygon's outline box, worked out once, so most spots skip the full test. */
const boxes = new WeakMap<LonLat[][], [number, number, number, number]>();
function boxOf(rings: LonLat[][]) {
  let b = boxes.get(rings);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of rings[0]) (b[0] = Math.min(b[0], x)), (b[1] = Math.min(b[1], y)), (b[2] = Math.max(b[2], x)), (b[3] = Math.max(b[3], y));
    boxes.set(rings, b);
  }
  return b;
}
export const noGoAt = (areas: NoGoArea[], lon: number, lat: number) =>
  areas.find((a) =>
    a.polygons.some((rings) => {
      const [w, s, e, n] = boxOf(rings);
      return lon >= w && lon <= e && lat >= s && lat <= n && inRings(rings, lon, lat);
    }),
  );

let loaded: Promise<{ depth?: Depth; noGo: NoGoArea[]; geojson?: GeoJSON.FeatureCollection }> | undefined;
/** The bundled files, read once. They are part of the app, so they are there offline. */
export function loadLocal() {
  loaded ??= (async () => {
    const url = (path: string) => new URL(path, document.baseURI).href;
    const [depth, geojson] = await Promise.all([
      fetch(url('whitianga-depth.bin'))
        .then((r) => (r.ok ? r.arrayBuffer() : undefined))
        .then((b) => (b && b.byteLength === DEPTH_GRID.width * DEPTH_GRID.height * 2 ? { ...DEPTH_GRID, values: new Int16Array(b) } : undefined))
        .catch(() => undefined),
      fetch(url('no-go.geojson'))
        .then((r) => (r.ok ? (r.json() as Promise<GeoJSON.FeatureCollection>) : undefined))
        .catch(() => undefined),
    ]);
    const noGo: NoGoArea[] = (geojson?.features ?? []).map((f) => {
      const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
      return {
        name: String(f.properties?.name),
        kind: f.properties?.kind === 'hpa' ? 'hpa' : 'reserve',
        polygons: (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as LonLat[][][],
      };
    });
    return { depth, noGo, geojson };
  })();
  return loaded;
}
