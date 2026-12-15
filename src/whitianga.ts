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
export const HOME_SETTINGS: HomeSettings = { maxNm: 40, minOffshoreNm: 2, penalty: true };

/** NOAA NCEI ETOPO 2022, 15 arc-seconds, metres (below sea level is negative), rows north to south. */
export const DEPTH_GRID = { west: 175.2, north: -36.1, step: 1 / 240, width: 373, height: 348 };
export type Depth = typeof DEPTH_GRID & { values: Int16Array };

export interface NoGoArea {
  name: string;
  /** reserve: marine reserve. hpa: Hauraki Gulf High Protection Area. */
  kind: 'reserve' | 'hpa';
  /** Polygons, each a list of rings (the first is the outside). */
  polygons: LonLat[][][];
}

/** Metres below sea level at a spot, or undefined off the grid. Land is negative. */
export function depthAt(d: Depth, lon: number, lat: number): number | undefined {
  const x = Math.floor((lon - d.west) / d.step);
  const y = Math.floor((d.north - lat) / d.step);
  if (x < 0 || y < 0 || x >= d.width || y >= d.height) return undefined;
  return -d.values[y * d.width + x];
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
export const noGoAt = (areas: NoGoArea[], lon: number, lat: number) =>
  areas.find((a) => a.polygons.some((rings) => inRings(rings, lon, lat)));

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
