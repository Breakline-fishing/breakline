// Night/helm mode: the big readouts and the "Go to break" course line.
import type * as maplibregl from 'maplibre-gl';
import type { BreakCollection } from './breaks';
import { bearing, bearingLabel, beyond, distanceNm, duration, nearestOnLines, type LonLat, type NearestPoint } from './geo';
import { currentBoat } from './gps';
import { valueAt, type Grid } from './sst';

type BreakFeature = BreakCollection['features'][number];
interface Found {
  near: NearestPoint;
  line: BreakFeature;
}
/** A break found from the boat, or a spot picked on the chart such as a trolling zone. */
type Target = Found | { near: { point: LonLat }; line?: undefined; title: string };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function nearest(from: LonLat, lines: BreakFeature[]): Found | undefined {
  const near = nearestOnLines(from, lines.map((f) => f.geometry.coordinates));
  return near && { near, line: lines[near.line] };
}

export function createHelm(
  map: maplibregl.Map,
  breaks: { shown: () => BreakFeature[]; strong: () => BreakFeature[]; grid: () => Grid | undefined },
) {
  /** Fixed when "Go to break" is pressed, so the course does not jump about as the boat moves. */
  let target: Target | undefined;
  const button = $('goto');

  const temp = (at: LonLat) => {
    const grid = breaks.grid();
    return grid && valueAt(grid, at[0], at[1]);
  };
  const degrees = (t: number | undefined) => (t === undefined ? '—' : `${t.toFixed(1)}°`);

  /** The water on the far side of the line from the boat. */
  function over(from: LonLat, found: Target, here: number | undefined) {
    if (!found.line) return temp(found.near.point);
    const { near, line } = found;
    const sampled = temp(beyond(from, near, 8)) ?? temp(beyond(from, near, 3));
    if (sampled !== undefined || here === undefined) return sampled;
    // Land on the far side: use the line's own figures.
    const { warm, cold } = line.properties;
    return Math.abs(here - warm) > Math.abs(here - cold) ? warm : cold;
  }

  function drawCourse(from: LonLat | undefined) {
    const source = map.getSource('goto') as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const point = target?.near.point;
    const features: GeoJSON.Feature[] = [];
    if (point) features.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: point } });
    if (point && from) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [from, point] } });
    source.setData({ type: 'FeatureCollection', features });
    // Two dashed lines from the boat would be confusing.
    map.setLayoutProperty('course', 'visibility', target ? 'none' : 'visible');
  }

  function update() {
    const boat = currentBoat();
    const found = boat && (target ?? nearest(boat.at, breaks.shown()));
    const nm = found && distanceNm(boat.at, found.near.point);
    const here = boat && temp(boat.at);
    $('helm-title').textContent = target?.line === undefined && target ? target.title : target ? 'GO TO BREAK' : 'NEAREST BREAK';
    $('helm-distance').textContent = nm === undefined ? '—' : nm.toFixed(1);
    $('helm-course').textContent = found
      ? `${bearingLabel(bearing(boat.at, found.near.point))} · ${duration(nm!, boat.sog)}`
      : boat ? 'No breaks on this day' : 'Waiting for GPS';
    $('helm-here').textContent = degrees(here);
    $('helm-over-label').textContent = target && !target.line ? 'SST THERE' : 'OVER BREAK';
    $('helm-over').textContent = degrees(found && over(boat.at, found, here));
    $('helm-sog').textContent = boat ? boat.sog.toFixed(1) : '—';
    $('helm-cog').textContent = boat?.cog === undefined ? '—' : bearingLabel(boat.cog).slice(0, -1);
    drawCourse(boat?.at);
  }

  function clear() {
    target = undefined;
    button.classList.remove('on');
    button.textContent = 'Go to break';
    update();
  }

  /** Returns a message if there is nothing to go to. */
  function toggle(): string | undefined {
    if (target) return void clear();
    const boat = currentBoat();
    if (!boat) return 'No GPS yet';
    target = nearest(boat.at, breaks.strong());
    if (!target) return 'No strong break on this day';
    button.classList.add('on');
    button.textContent = 'Stop going';
    update();
    // Bring the target on screen, unless course-up is steering the chart.
    const p = map.project(target.near.point);
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    if (!$('orient').classList.contains('on') && (p.x < 370 || p.x > w - 220 || p.y < 40 || p.y > h - 130)) {
      const [lon, lat] = target.near.point;
      map.fitBounds(
        [[Math.min(lon, boat.at[0]), Math.min(lat, boat.at[1])], [Math.max(lon, boat.at[0]), Math.max(lat, boat.at[1])]],
        { padding: { top: 100, bottom: 160, left: 380, right: 230 }, maxZoom: map.getZoom() },
      );
    }
  }

  /** Head for a spot picked on the chart. Returns a message if there is no GPS. */
  function goTo(point: LonLat, title: string): string | undefined {
    if (!currentBoat()) return 'No GPS yet';
    target = { near: { point }, title };
    button.classList.add('on');
    button.textContent = 'Stop going';
    update();
  }

  return { update, clear, toggle, goTo, target: () => target?.near.point };
}
