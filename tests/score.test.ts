import { describe, expect, it } from 'vitest';
import type { BreakCollection } from '../src/breaks';
import { breakProfile, cellAt, depthScore, nearestMark, planRun, PRESETS, routeFromHome, scoreWater, seaDistance, steepness, tempFit, WEIGHTS } from '../src/score';
import type { LonLat } from '../src/geo';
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
    const near = scoreWater({ ...input, home: { lon: 174.1, lat: -35.4, maxNm: 5, minOffshoreNm: 0, penalty: false } });
    expect(near.score[cellAt(near, 174.9, -35.4)]).toBe(255);
    expect(near.score[cellAt(near, 174.12, -35.4)]).not.toBe(255);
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

describe('fishing from a home port', () => {
  // Land (no temperature) in a wall down x = 30 to 32, open only at the bottom (y 70 and below).
  const walled = grid((x, y) => (x >= 30 && x <= 32 && y < 70 ? NaN : x < 60 ? 18 : 21));
  const home = { lon: 174.1, lat: -35.2, maxNm: 40, minOffshoreNm: 0, penalty: false };
  const input = { grid: walled, breaks: breakAt(174.6), others: [], preset: striped, weights: WEIGHTS, home };

  it('measures distance by sea, round the land', () => {
    const water = Uint8Array.from(walled.values, (v) => (v === NODATA ? 0 : 1));
    const { dist, start } = seaDistance(water, walled, home, 100);
    expect(seaDistance(water, walled, home, 40).dist[cellAt(walled, 174.4, -35.2)]).toBeNaN();
    expect(dist[start]).toBeLessThan(0.5);
    const across = dist[cellAt(walled, 174.4, -35.2)];
    // Straight across is about 15 nm; round the end of the wall is much further.
    expect(across).toBeGreaterThan(40);
    expect(dist[cellAt(walled, 174.2, -35.2)]).toBeLessThan(6);
  });
  it('keeps a distance offshore and stays out of no-go areas', () => {
    const r = scoreWater({ ...input, home: { ...home, maxNm: 80, minOffshoreNm: 2 } });
    expect(r.score[cellAt(r, 174.34, -35.3)]).toBe(0);
    const box: LonLat[] = [[174.55, -35.2], [174.65, -35.2], [174.65, -35.5], [174.55, -35.5], [174.55, -35.2]];
    const barred = scoreWater({ ...input, home: { ...home, maxNm: 80 }, noGo: [{ name: 'Reserve', kind: 'reserve', polygons: [[box]] }] });
    const inside = cellAt(barred, 174.6, -35.35);
    expect(barred.score[inside]).toBe(0);
    expect(barred.zone[inside]).toBe(0);
  });
  it('adds points for a local ground and takes some off for distance', () => {
    const plain = scoreWater({ ...input, home: { ...home, maxNm: 80 } });
    const at = cellAt(plain, 174.65, -35.4);
    const ground = scoreWater({ ...input, home: { ...home, maxNm: 80 }, grounds: [{ id: 'g', name: 'Reef', lon: 174.65, lat: -35.4, radiusNm: 3 }] });
    expect(ground.score[at]).toBeGreaterThan(plain.score[at]);
    const far = scoreWater({ ...input, home: { ...home, maxNm: 80, penalty: true } });
    expect(far.score[at]).toBeLessThan(plain.score[at]);
  });
  it('scores the shelf edge and steep drop-offs for depth', () => {
    expect(depthScore(200, 0)).toBe(1);
    expect(depthScore(40, 0)).toBe(0);
    expect(depthScore(1000, 80)).toBe(1);
    expect(depthScore(1000, 5)).toBe(0);
  });
  it('plans the way out round the land', () => {
    const r = scoreWater({ ...input, home: { ...home, maxNm: 80 } });
    const route = routeFromHome(r, [174.1, -35.2], [174.5, -35.2])!;
    expect(route[0]).toEqual([174.1, -35.2]);
    expect(route.at(-1)).toEqual([174.5, -35.2]);
    // It has to go south of the wall's end.
    expect(Math.min(...route.map(([, lat]) => lat))).toBeLessThan(-35.69);
  });
});
