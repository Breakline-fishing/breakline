import { describe, expect, it } from 'vitest';
import { classOf } from '../src/breaks';
import { chaikin, DEFAULTS, findBreaks, isotherm, simplify, smooth } from '../src/fronts';
import { cellKm, gradientAt, NODATA, toCelsius, toLonLat, underCoast, valueAt, visibleRange, type Grid } from '../src/sst';

const W = 60;
const H = 60;
const grid = (f: (x: number, y: number) => number) =>
  Float32Array.from({ length: W * H }, (_, i) => f(i % W, Math.floor(i / W)));
const km = (): [number, number] => [1, 1];
const opt = { ...DEFAULTS, high: 0.3, low: 0.1, minLengthKm: 5 };
const run = (v: Float32Array, cell = km) => findBreaks(v, W, H, cell, opt);

describe('breaks', () => {
  it('finds a known front within one pixel, as one line with the right jump', () => {
    const found = run(grid((x) => (x < 30 ? 18 : 20)));
    expect(found).toHaveLength(1);
    for (const [x] of found[0].line) expect(Math.abs(x - 30)).toBeLessThanOrEqual(1);
    expect(found[0].jump).toBeCloseTo(2, 5);
    expect(found[0].warm).toBeCloseTo(20, 5);
    expect(found[0].cold).toBeCloseTo(18, 5);
  });
  it('gives a smooth line, not stairs, on a diagonal front', () => {
    const [found] = run(grid((x, y) => (x + 0.5 * y < 45 ? 18 : 20)));
    let worstTurn = 0;
    for (let i = 2; i < found.line.length; i++) {
      const [a, b, c] = [found.line[i - 2], found.line[i - 1], found.line[i]];
      const turn = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
      worstTurn = Math.max(worstTurn, Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))));
    }
    expect((worstTurn * 180) / Math.PI).toBeLessThan(25);
  });
  it('finds nothing in uniform water', () => {
    expect(run(grid(() => 19))).toEqual([]);
  });
  it('makes no false break around land or gaps', () => {
    expect(run(grid((x, y) => (Math.hypot(x - 30, y - 30) < 8 || x < 5 ? NaN : 19)))).toEqual([]);
  });
  it('drops lines shorter than the minimum length', () => {
    const step = grid((x) => (x < 30 ? 18 : 20));
    expect(findBreaks(step, W, H, km, { ...opt, minLengthKm: 100 })).toEqual([]);
  });
  it('measures gradient per km, not per pixel', () => {
    const peaked = grid((x) => 18 + 3 * Math.tanh((x - 30) / 10)); // 0.3 °C per pixel at most
    expect(run(peaked, () => [0.5, 0.5]).length).toBeGreaterThan(0); // 0.6 °C/km
    expect(run(peaked, () => [4, 4])).toEqual([]); // 0.075 °C/km
  });
  it('classes by temperature jump', () => {
    expect([1.2, 1, 0.9, 0.5, 0.4].map(classOf)).toEqual(['strong', 'strong', 'medium', 'medium', 'weak']);
  });
});

describe('lines, isotherms and smoothing', () => {
  it('simplifies a straight run to its ends and keeps a corner', () => {
    expect(simplify([[0, 0], [1, 0.1], [2, 0], [3, 0], [3, 3]], 0.3)).toEqual([[0, 0], [3, 0], [3, 3]]);
  });
  it('rounds a corner without moving the ends', () => {
    const out = chaikin([[0, 0], [4, 0], [4, 4]], 3);
    expect(out[0]).toEqual([0, 0]);
    expect(out[out.length - 1]).toEqual([4, 4]);
    expect(out).not.toContainEqual([4, 0]);
  });
  it('puts one continuous 19 °C line where the ramp crosses 19', () => {
    const lines = isotherm(grid((x) => 18 + 0.1 * x), W, H, 19.05);
    expect(lines).toHaveLength(1);
    for (const [x] of lines[0]) expect(x).toBeCloseTo(11, 4);
  });
  it('keeps land as land', () => {
    const s = smooth(grid((x) => (x < 10 ? NaN : 19)), W, H, 1.5);
    expect(s[0]).toBeNaN();
    expect(s[10]).toBeCloseTo(19, 5);
  });
});

describe('the stored grid', () => {
  // 3 x 2 points from 175°E, 36°S; the last one is land.
  const g: Grid = { width: 3, height: 2, west: 175, north: -36, step: 0.01, values: Int16Array.from([18000, 18500, 19000, 19500, 19828, NODATA]) };
  it('reads back the exact value at the nearest point', () => {
    expect(valueAt(g, 175.01, -36.01)).toBe(19.828);
    expect(valueAt(g, 175.0149, -36)).toBe(18.5);
    expect(valueAt(g, 175.02, -36.01)).toBeUndefined();
    expect(valueAt(g, 176, -36)).toBeUndefined();
  });
  it('places pixel centres on the data points', () => {
    expect(toLonLat(g, 1.5, 1.5)).toEqual([175.01, -36.01]);
  });
  it('has cells about 0.9 km wide and 1.1 km tall off Auckland', () => {
    const [dx, dy] = cellKm(g, 0);
    expect(dy).toBeCloseTo(1.112, 3);
    expect(dx).toBeCloseTo(0.9, 2);
  });
  it('spreads colour under the coast without changing sea values', () => {
    const filled = underCoast(toCelsius(g), 3, 2);
    expect(filled[5]).toBeCloseTo((19.828 + 19) / 2, 3);
    expect(filled[0]).toBe(18);
  });
  it('stretches the colours to what is on screen', () => {
    expect(visibleRange(g, { west: 175, south: -36.01, east: 175.02, north: -36 })).toEqual([18, expect.closeTo(19.5, 3)]);
    const [lo, hi] = visibleRange(g, { west: 175, south: -36, east: 175, north: -36 })!;
    expect(hi - lo).toBeCloseTo(0.6, 5);
  });
});

describe('gradient at a point', () => {
  it('reads °C per km from the stored values', () => {
    // Warms 0.01 °C per column, and columns are about 0.9 km wide here.
    const g: Grid = { width: 9, height: 9, west: 175, north: -36, step: 0.01, values: Int16Array.from({ length: 81 }, (_, i) => 18000 + 10 * (i % 9)) };
    expect(gradientAt(g, 175.04, -36.04)).toBeCloseTo(0.01 / 0.9, 4);
    expect(gradientAt(g, 175, -36)).toBeUndefined();
  });
});
