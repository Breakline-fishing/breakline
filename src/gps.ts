// The boat: live position and heading, the day's track, course line, course-up and screen wake lock.
import * as maplibregl from 'maplibre-gl';
import { get, put, type TrackPoint } from './store';

export interface Boat {
  at: [number, number];
  /** Speed over ground in knots. */
  sog: number;
  /** Course over ground, only known while moving. */
  cog?: number;
  accuracy: number;
}

const metres = (a: [number, number, ...number[]], b: [number, number, ...number[]]) =>
  Math.hypot((b[1] - a[1]) * 111_195, (b[0] - a[0]) * 111_195 * Math.cos((a[1] * Math.PI) / 180));
const trackKey = () => `track:${new Date().toLocaleDateString('en-CA')}`;

let boat: Boat | undefined;
export const currentBoat = () => boat;
export const boatPosition = () => boat?.at;

export async function startGps(map: maplibregl.Map, changed: (problem?: string) => void) {
  const el = document.createElement('div');
  el.className = 'boat no-heading';
  el.innerHTML = '<svg viewBox="-20 -20 40 40"><circle r="8"/><path d="M0 -18 L12 13 L0 6 L-12 13 Z"/></svg>';
  const marker = new maplibregl.Marker({ element: el, rotationAlignment: 'map' });
  let key = trackKey();
  let track: TrackPoint[] = (await get<TrackPoint[]>(key)) ?? [];
  let compass: number | undefined;
  let shown = false;
  let courseUp = false;
  /** In course-up the chart follows the boat until it is dragged away. */
  let follow = false;

  const source = (id: string) => map.getSource(id) as maplibregl.GeoJSONSource;
  const heading = () => boat?.cog ?? compass;
  const line = (coordinates: number[][]): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
  // A gap of over 5 minutes (screen locked, app closed) breaks the line instead of drawing straight across.
  const drawTrack = () => {
    const parts: number[][][] = [];
    let last = -Infinity;
    for (const [lon, lat, time] of track) {
      if (time - last > 300_000) parts.push([]);
      last = time;
      parts[parts.length - 1].push([lon, lat]);
    }
    source('track').setData({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: parts.filter((p) => p.length > 1) } });
  };

  /** A short dashed line ahead of the boat, a fixed length on screen. */
  const drawCourse = () => {
    const h = heading();
    if (!boat || h === undefined) return void source('course').setData({ type: 'FeatureCollection', features: [] });
    const from = map.project(boat.at);
    const angle = ((h - map.getBearing()) * Math.PI) / 180;
    const to = map.unproject([from.x + 150 * Math.sin(angle), from.y - 150 * Math.cos(angle)]);
    source('course').setData(line([boat.at, [to.lng, to.lat]]));
  };
  const steer = () => {
    if (!courseUp || !follow || !boat || map.isZooming()) return;
    const h = heading();
    // Ignore compass jitter.
    const turn = h === undefined ? 0 : Math.abs(((h - map.getBearing() + 540) % 360) - 180);
    map.easeTo({ center: boat.at, bearing: turn > 3 ? h! : map.getBearing(), duration: 600 }, { follow: true });
  };
  const drawBoat = () => {
    const h = heading();
    el.classList.toggle('no-heading', h === undefined);
    marker.setRotation(h ?? 0);
    drawCourse();
    steer();
  };
  drawTrack();
  map.on('moveend', drawCourse);
  map.on('dragstart', () => (follow = false));

  if (!navigator.geolocation) changed('No GPS');
  else
    navigator.geolocation.watchPosition(
      ({ coords, timestamp }) => {
        const speed = coords.speed ?? 0;
        boat = {
          at: [coords.longitude, coords.latitude],
          sog: speed * 1.94384,
          cog: speed > 0.7 && coords.heading !== null && !Number.isNaN(coords.heading) ? coords.heading : undefined,
          accuracy: coords.accuracy,
        };
        marker.setLngLat(boat.at);
        if (!shown) marker.addTo(map);
        shown = true;
        drawBoat();
        changed();
        if (trackKey() !== key) {
          key = trackKey();
          track = [];
        }
        const last = track[track.length - 1];
        const point: TrackPoint = [boat.at[0], boat.at[1], timestamp];
        if (coords.accuracy < 50 && (!last || metres(last, point) > 20)) {
          track.push(point);
          drawTrack();
          void put(key, track);
        }
      },
      (err) => changed(err.code === err.PERMISSION_DENIED ? 'Location off' : 'Waiting for GPS'),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 },
    );

  const onOrientation = (e: DeviceOrientationEvent & { webkitCompassHeading?: number }) => {
    if (e.webkitCompassHeading === undefined) return;
    compass = (e.webkitCompassHeading + (screen.orientation?.angle ?? 0)) % 360;
    drawBoat();
  };
  let compassAsked = false;
  /** iPadOS only gives compass access after a tap. */
  const askCompass = async () => {
    if (compassAsked) return;
    compassAsked = true;
    const api = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (api.requestPermission && (await api.requestPermission().catch(() => 'denied')) !== 'granted') return;
    window.addEventListener('deviceorientation', onOrientation);
  };

  return {
    /** Returns false if there is no position yet. */
    centre(): boolean {
      void askCompass();
      if (!boat) return false;
      follow = true;
      map.easeTo({ center: boat.at, zoom: Math.max(map.getZoom(), 10), bearing: courseUp ? (heading() ?? 0) : 0 });
      return true;
    },
    toggleCourseUp(): boolean {
      void askCompass();
      courseUp = !courseUp;
      follow = courseUp;
      // Zoomed right out, a turned chart would show past the downloaded data.
      map.easeTo(
        courseUp
          ? { center: boat?.at ?? map.getCenter(), zoom: Math.max(map.getZoom(), 9), bearing: heading() ?? 0 }
          : { bearing: 0 },
      );
      return courseUp;
    },
  };
}

/** Keeps the screen on while wanted, asking again after the app comes back to the front. */
export function wakeLock(changed: (on: boolean, problem?: string) => void) {
  let wanted = false;
  let lock: WakeLockSentinel | undefined;
  const report = (problem?: string) => changed(!!lock && !lock.released, problem);
  const acquire = async () => {
    try {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => report());
      report();
    } catch {
      report('This iPad would not keep the screen on; set Auto-Lock to Never');
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (wanted && document.visibilityState === 'visible') void acquire();
  });
  return (on: boolean) => {
    wanted = on;
    if (on) void acquire();
    else void lock?.release();
  };
}
