import { describe, expect, it } from 'vitest';
import { bearing, bearingLabel, beyond, degMin, distanceNm, duration, formatPosition, nearestOnLines, toGpx } from '../src/geo';

describe('distance and bearing', () => {
  it('gives about 60 nm for one degree of latitude', () => {
    expect(distanceNm([175, -37], [175, -36])).toBeCloseTo(60.04, 1);
  });
  it('shrinks a degree of longitude with latitude', () => {
    expect(distanceNm([175, -36], [176, -36])).toBeCloseTo(60.04 * Math.cos((36 * Math.PI) / 180), 1);
  });
  it('points the right way, including across 180°', () => {
    expect(bearing([175, -37], [175, -36])).toBeCloseTo(0, 5);
    expect(bearing([175, -36], [175, -37])).toBeCloseTo(180, 5);
    expect(bearing([175, 0], [176, 0])).toBeCloseTo(90, 5);
    expect(bearing([179.5, 0], [-179.5, 0])).toBeCloseTo(90, 5);
  });
  it('writes degrees and minutes', () => {
    expect(degMin(-36.5, 'N', 'S')).toBe('36° 30.000′ S');
    expect(degMin(174.99999999, 'E', 'W')).toBe('175° 0.000′ E');
  });
});

describe('GPX', () => {
  const t = Date.UTC(2026, 11, 13, 0, 0, 0);
  const gpx = toGpx(
    [{ id: 'a', name: 'Marlin <1> & co', lon: 175.5, lat: -36.25, time: t }],
    [{ name: 'Track', points: [[175, -36, t], [175.001, -36, t + 60_000], [175.2, -36, t + 3_600_000]] }],
  );
  it('has the waypoint, escaped', () => {
    expect(gpx).toContain('<wpt lat="-36.250000" lon="175.500000">');
    expect(gpx).toContain('<name>Marlin &lt;1&gt; &amp; co</name>');
  });
  it('splits the track where recording stopped', () => {
    expect(gpx.match(/<trkseg>/g)).toHaveLength(2);
    expect(gpx.match(/<trkpt /g)).toHaveLength(3);
  });
  it('adds routes and the trolling score of fish marks', () => {
    const withRoute = toGpx(
      [{ id: 'b', name: 'Fish 1', lon: 175, lat: -36, time: t, score: 72 }],
      [],
      [{ name: 'Run 1', points: [[175, -36], [175.1, -36.05]] }],
    );
    expect(withRoute).toContain('<desc>Trolling score 72</desc>');
    expect(withRoute).toContain('<rte><name>Run 1</name><rtept lat="-36.000000" lon="175.000000"/>');
    expect(withRoute.match(/<rtept /g)).toHaveLength(2);
    expect(gpx).not.toContain('<rte>');
    expect(gpx).not.toContain('<desc>');
  });
});

describe('screen formats and nearest break', () => {
  it('writes short positions and bearings', () => {
    expect(formatPosition([175.04333, -36.14], 'dm')).toBe('36°08.4′S 175°02.6′E');
    expect(formatPosition([175, -36.99999], 'dm')).toBe('37°00.0′S 175°00.0′E');
    expect(formatPosition([175.04333, -36.14], 'decimal')).toBe('-36.1400, 175.0433');
    expect(bearingLabel(38.2)).toBe('038°T');
    expect(bearingLabel(359.8)).toBe('000°T');
  });
  it('finds the closest point on a line, between its vertices', () => {
    // A north-south line one tenth of a degree east of us.
    const found = nearestOnLines([175, -36], [[[175.1, -36.2], [175.1, -35.8]]])!;
    expect(found.point[0]).toBeCloseTo(175.1, 6);
    expect(found.point[1]).toBeCloseTo(-36, 6);
    expect(found.nm).toBeCloseTo(0.1 * 60.04 * Math.cos((36 * Math.PI) / 180), 2);
    expect(found.bearing).toBeCloseTo(90, 1);
    expect(nearestOnLines([175, -36], [])).toBeUndefined();
  });
});

describe('helm readouts', () => {
  it('samples the far side of a break', () => {
    const found = nearestOnLines([175, -36], [[[175.1, -36.2], [175.1, -35.8]]])!;
    const [lon, lat] = beyond([175, -36], found, 8);
    expect(lon).toBeGreaterThan(175.1); // we are west of the line, so "over" is east
    expect(lat).toBeCloseTo(-36, 6);
    expect(beyond([175.2, -36], found, 8)[0]).toBeLessThan(175.1);
  });
  it('gives time to run at the current speed', () => {
    expect(duration(2.4, 7.5)).toBe('19 min');
    expect(duration(7, 6.5)).toBe('1 h 05 min');
    expect(duration(3, 0.2)).toBe('not moving');
  });
});
