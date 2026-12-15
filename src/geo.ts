// Distance, bearing and GPX. Pure functions.
import type { TrackPoint } from './store';

export type LonLat = [number, number];
export interface Waypoint {
  id: string;
  name: string;
  lon: number;
  lat: number;
  time: number;
  /** Trolling score at the spot when it was marked, if one could be worked out. */
  score?: number;
}

const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in nautical miles. */
export function distanceNm(a: LonLat, b: LonLat): number {
  const h =
    Math.sin(rad(b[1] - a[1]) / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return (2 * 6371.0088 * Math.asin(Math.sqrt(h))) / 1.852;
}

/** Initial true bearing from a to b, 0–360°. */
export function bearing(a: LonLat, b: LonLat): number {
  const dLon = rad(b[0] - a[0]);
  const y = Math.sin(dLon) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export const degMin = (v: number, pos: string, neg: string) => {
  // Round in whole thousandths of a minute so 59.9999′ carries into the next degree.
  const total = Math.round(Math.abs(v) * 60000);
  return `${Math.floor(total / 60000)}° ${((total % 60000) / 1000).toFixed(3)}′ ${v >= 0 ? pos : neg}`;
};

export const bearingLabel = (deg: number) => `${String(Math.round(deg) % 360).padStart(3, '0')}°T`;

export type PositionFormat = 'dm' | 'decimal';
/** "36°08.4′S 175°02.6′E", or decimal degrees. */
export function formatPosition([lon, lat]: LonLat, format: PositionFormat): string {
  if (format === 'decimal') return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  const part = (v: number, pos: string, neg: string) => {
    const tenths = Math.round(Math.abs(v) * 600); // tenths of a minute, so 59.96′ carries over
    return `${Math.floor(tenths / 600)}°${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}′${v >= 0 ? pos : neg}`;
  };
  return `${part(lat, 'N', 'S')} ${part(lon, 'E', 'W')}`;
}

export interface NearestPoint {
  point: LonLat;
  nm: number;
  bearing: number;
  /** Which line it is on, and the ends of the stretch of that line. */
  line: number;
  segment: [LonLat, LonLat];
}

/** The closest point on any of the lines. Flat-earth maths, good over fishing distances. */
export function nearestOnLines(from: LonLat, lines: number[][][]): NearestPoint | undefined {
  const k = Math.cos(rad(from[1]));
  let best = Infinity;
  let found: Pick<NearestPoint, 'point' | 'line' | 'segment'> | undefined;
  lines.forEach((line, index) => {
    for (let i = 1; i < line.length; i++) {
      const ax = (line[i - 1][0] - from[0]) * k;
      const ay = line[i - 1][1] - from[1];
      const dx = (line[i][0] - line[i - 1][0]) * k;
      const dy = line[i][1] - line[i - 1][1];
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      const d = (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
      if (d < best) {
        best = d;
        found = {
          point: [from[0] + (ax + t * dx) / k, from[1] + ay + t * dy],
          line: index,
          segment: [line[i - 1] as LonLat, line[i] as LonLat],
        };
      }
    }
  });
  return found && { ...found, nm: distanceNm(from, found.point), bearing: bearing(from, found.point) };
}

/** A position `km` past the line, square to it, on the far side from `from`. */
export function beyond(from: LonLat, { point, segment: [a, b] }: NearestPoint, km: number): LonLat {
  const k = Math.cos(rad(point[1]));
  const dx = (b[0] - a[0]) * k;
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / length, dx / length];
  const side = Math.sign((from[0] - point[0]) * k * nx + (from[1] - point[1]) * ny) || 1;
  const d = (side * km) / 111.195;
  return [point[0] - (nx * d) / k, point[1] - ny * d];
}

/** Time to cover `nm` at `knots`, such as "19 min" or "1 h 05 min". */
export function duration(nm: number, knots: number): string {
  if (knots < 0.5) return 'not moving';
  const minutes = Math.round((nm / knots) * 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const iso = (t: number) => new Date(t).toISOString();

export function toGpx(
  waypoints: Waypoint[],
  tracks: { name: string; points: TrackPoint[] }[],
  routes: { name: string; points: LonLat[] }[] = [],
): string {
  const wpts = waypoints.map(
    (w) => `<wpt lat="${w.lat.toFixed(6)}" lon="${w.lon.toFixed(6)}"><time>${iso(w.time)}</time><name>${escape(w.name)}</name>` +
      `${w.score === undefined ? '' : `<desc>Trolling score ${w.score}</desc>`}</wpt>`,
  );
  const rtes = routes
    .filter((r) => r.points.length > 1)
    .map((r) => `<rte><name>${escape(r.name)}</name>${r.points.map(([lon, lat]) => `<rtept lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`).join('')}</rte>`);
  const trks = tracks
    .filter((t) => t.points.length > 1)
    .map((t) => {
      // A gap of over 5 minutes (screen locked, app closed) starts a new segment.
      const segments: string[][] = [];
      let last = -Infinity;
      for (const [lon, lat, time] of t.points) {
        if (time - last > 300_000) segments.push([]);
        last = time;
        segments[segments.length - 1].push(`<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><time>${iso(time)}</time></trkpt>`);
      }
      return `<trk><name>${escape(t.name)}</name>${segments.map((s) => `<trkseg>${s.join('')}</trkseg>`).join('')}</trk>`;
    });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Breakline" xmlns="http://www.topografix.com/GPX/1/1">\n${[...wpts, ...rtes, ...trks].join('\n')}\n</gpx>\n`;
}
