import { describe, expect, it } from 'vitest';
import { contourLines, currentArrows, fieldAt, flow, type Field } from '../src/ocean';

const field = (values: number[]): Field => ({ width: 3, height: 3, west: 175, north: -36, step: 0.25, values: Float32Array.from(values) });

describe('ocean layers', () => {
  it('reads the nearest point and knows where the water is heading', () => {
    const f = field([1, 2, 3, 4, 5, 6, 7, 8, NaN]);
    expect(fieldAt(f, 175.26, -36.24)).toBe(5);
    expect(fieldAt(f, 175.5, -36.5)).toBeUndefined();
    expect(fieldAt(f, 170, -36)).toBeUndefined();
    expect(flow(0.5, 0).toward).toBeCloseTo(90);
    expect(flow(0, -0.5).toward).toBeCloseTo(180);
    expect(flow(0.5, 0).knots).toBeCloseTo(0.972, 2);
  });
  it('draws an arrow per sea point and a line between low and high', () => {
    const u = field([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, NaN]);
    expect(currentArrows({ newest: '', east: u, north: u }).features).toHaveLength(8);
    const lines = contourLines(field([0, 1, 2, 0, 1, 2, 0, 1, 2]), [1], String).features[0].geometry as GeoJSON.MultiLineString;
    expect(lines.coordinates.length).toBeGreaterThan(0);
  });
});
