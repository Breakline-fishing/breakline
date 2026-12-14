// Turn the break lines for a day into GeoJSON, classed by how big the temperature jump is.
import { DEFAULTS, findBreaks } from './fronts';
import { cellKm, toCelsius, toLonLat, type Grid } from './sst';

/** Bump when the detection changes, so saved days are recalculated. */
export const BREAKS_VERSION = 1;

export type BreakClass = 'strong' | 'medium' | 'weak';
export const classOf = (jump: number): BreakClass => (jump >= 1 ? 'strong' : jump >= 0.5 ? 'medium' : 'weak');

export interface BreakProperties {
  class: BreakClass;
  jump: number;
  warm: number;
  cold: number;
}
export type BreakCollection = GeoJSON.FeatureCollection<GeoJSON.LineString, BreakProperties>;

const round = (v: number, places: number) => Number(v.toFixed(places));

export function detectBreaks(grid: Grid, options = DEFAULTS): BreakCollection {
  const found = findBreaks(toCelsius(grid), grid.width, grid.height, (row) => cellKm(grid, row), options);
  return {
    type: 'FeatureCollection',
    features: found
      .filter((b) => b.jump > 0)
      .map((b) => {
        const jump = round(b.jump, 1);
        return {
          type: 'Feature',
          // Classed on the rounded figure, so the class always agrees with the label.
          properties: { class: classOf(jump), jump, warm: round(b.warm, 1), cold: round(b.cold, 1) },
          geometry: { type: 'LineString', coordinates: b.line.map(([x, y]) => toLonLat(grid, x, y).map((c) => round(c, 5))) },
        };
      }),
  };
}
