import { describe, expect, it } from 'vitest';
import type { BreakCollection } from '../src/breaks';
import { breakProfile, cellAt, nearestMark, planRun, PRESETS, scoreWater, steepness, tempFit, WEIGHTS } from '../src/score';
import { NODATA, type Grid } from '../src/sst';

// 120 × 80 cells of 0.01°: cool water in the west, warm in the east, with a sharp step at x = 60.
const grid = (temp: (x: number, y: number) => number): Grid => ({
  width: 120,
  height: 80,
  west: 174,
  north: -35,
  step: 0.01,
  values: Int16Array.from({ length: 9600 }, (_, i) => {
    const t = temp(i % 120, Math.floor(i / 120));
    return Number.isNaN(t) ? NODATA : Math.round(t * 1000);
  }),
});
const step = grid((x) => (x < 60 ? 18 : 21));
const breakAt = (lon: number, jump = 3): BreakCollection => ({
  type: 'FeatureCollection',
  features: [{ type: 'Feature', properties: { class: 'strong', jump, warm: 21, cold: 18 }, geometry: { type: 'LineString', coordinates: [[lon, -35.05], [lon, -35.75]] } }],
});
const none: BreakCollection = { type: 'FeatureCollection', features: [] };
const striped = PRESETS[0];

describe('trolling score parts', () => {
  it('fits the temperature band with a 1 °C taper', () => {
    expect(tempFit(20, striped)).toBe(1);
    expect(tempFit(18, striped)).toBeCloseTo(0.5);
    expect(tempFit(17, striped)).toBe(0);
    expect(tempFit(23.25, striped)).toBeCloseTo(0.75);
  });
  it('peaks 0.5–2 nm from a break and fades by 4 nm', () => {
    expect(breakProfile(0)).toBeCloseTo(0.75);
    expect(breakProfile(1)).toBe(1);
    expect(breakProfile(3)).toBeCloseTo(0.5);
    expect(breakProfile(5)).toBe(0);
    expect(steepness(0.3)).toBe(1);
    expect(steepness(0)).toBeCloseTo(0.15);
  });
  it('finds the true distance to the nearest mark', () => {
    const marks = new Uint8Array(50 * 50);
    marks[25 * 50 + 25] = 1;
    const { dist, from } = nearestMark(marks, 50, 50, 1, 1);
    expect(dist[25 * 50 + 45]).toBeCloseTo(20);
    expect(dist[0]).toBeCloseTo(Math.hypot(25, 25));
    expect(from[0]).toBe(25 * 50 + 25);
  });
});

describe('trolling zones', () => {
  const input = { grid: step, breaks: breakAt(174.6), others: [breakAt(174.605), breakAt(174.6)], preset: striped, weights: WEIGHTS };

  it('highlights warm water beside the break and ranks it first', () => {
    const r = scoreWater(input);
    expect(r.zones.length).toBeGreaterThan(0);
    const [lon] = r.zones[0].at;
    expect(lon).toBeGreaterThan(174.58);
    expect(lon).toBeLessThan(174.66);
    expect(r.zones[0].why.stableDays).toBe(3);
    expect(r.zones[0].why.fit).toBe(1);
    // Far from the break, in cool water, nothing is highlighted.
    expect(r.zone[cellAt(r, 174.05, -35.4)]).toBe(0);
  });
  it('leaves out water beyond the range and too far outside the temperatures', () => {
    const near = scoreWater({ ...input, range: { lon: 174.1, lat: -35.4, nm: 5 } });
    expect(near.score[cellAt(near, 174.9, -35.4)]).toBe(255);
    expect(scoreWater({ ...input, breaks: breakAt(174.6, 0.3) }).zones).toHaveLength(0);
    const cold = scoreWater({ ...input, preset: { name: 'Blue', low: 25, high: 28 } });
    expect(cold.zones).toHaveLength(0);
  });
  it('plans a run along the break inside the best zone', () => {
    const r = scoreWater({ ...input, others: [] });
    const run = planRun(r, 1, step, breakAt(174.6))!;
    expect(run.length).toBeGreaterThan(2);
    for (const [lon] of run) expect(lon).toBeCloseTo(174.6, 2);
    expect(planRun(scoreWater({ ...input, breaks: none, others: [] }), 1, step, none)).toBeUndefined();
  });
});
