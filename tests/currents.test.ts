import { describe, expect, it } from 'vitest';
import { blosc, lz4 } from '../src/copernicus';
import { fastSpots, sample, streamlines } from '../src/currents';
import type { Field } from '../src/ocean';

const field = (value: (x: number, y: number) => number): Field => ({
  width: 25,
  height: 25,
  west: 174,
  north: -35,
  step: 1 / 12,
  values: Float32Array.from({ length: 625 }, (_, i) => value(i % 25, Math.floor(i / 25))),
});

describe('current lines', () => {
  it('unpacks compressed blocks', () => {
    // Two literals then a 6-byte repeat of them.
    const out = new Uint8Array(8);
    lz4(Uint8Array.from([0x22, 7, 9, 2, 0]), out);
    expect([...out]).toEqual([7, 9, 7, 9, 7, 9, 7, 9]);
    // A stored (uncompressed) Blosc block.
    expect([...blosc(Uint8Array.from([2, 1, 2, 4, 3, 0, 0, 0, 3, 0, 0, 0, 19, 0, 0, 0, 1, 2, 3]))]).toEqual([1, 2, 3]);
  });
  it('blends between grid points and stays off land', () => {
    const flows = { u: field((x) => (x > 20 ? NaN : x * 0.1)), v: field(() => 0) };
    expect(sample(flows, 174 + 1.5 / 12, -35.5)?.u).toBeCloseTo(0.15);
    expect(sample(flows, 174 + 23 / 12, -35.5)).toBeUndefined();
  });
  it('marks only the water that is faster than its surroundings', () => {
    const u = field((_, y) => (y === 12 ? 0.6 : 0.1));
    const spots = fastSpots(u, field(() => 0));
    expect(spots[12 * 25 + 12]).toBe(1);
    expect(spots[2 * 25 + 12]).toBe(0);
  });
  it('fills the screen with evenly spaced lines at any zoom', () => {
    const current = { time: '', u: field(() => 0.2), v: field(() => 0) };
    for (const zoom of [7, 10, 13]) {
      const span = 900 / (512 * 2 ** zoom) * 360; // degrees across a 900 px screen
      const { lines, arrows } = streamlines(current, fastSpots(current.u, current.v), {
        west: 175 - span / 2, east: 175 + span / 2, south: -36 - span / 3, north: -36 + span / 3, zoom,
      });
      const lats = new Set(lines.features.map((f) => (f.geometry as GeoJSON.LineString).coordinates[0][1].toFixed(6)));
      expect(lats.size).toBeGreaterThan(8);
      expect(arrows.features.length).toBeGreaterThan(8);
    }
  });
});
