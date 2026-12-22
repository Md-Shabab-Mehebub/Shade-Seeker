import { describe, expect, it } from 'vitest';
import {
  bearingDegrees,
  convexHull,
  getCompassSideLabel,
  offsetPolyline,
  pointInPolygon,
  toLocalMeters,
} from '@/core/geoMath';

describe('geoMath spatial helpers', () => {
  const origin: [number, number] = [-73.9832, 40.7536];

  it('offsets North-bound polyline to West (left) and East (right)', () => {
    const northLine: Array<[number, number]> = [
      [-73.9832, 40.7530],
      [-73.9832, 40.7540],
    ];
    const left = offsetPolyline(northLine, -5, origin);
    const right = offsetPolyline(northLine, +5, origin);
    const l0 = toLocalMeters(left[0], origin);
    const r0 = toLocalMeters(right[0], origin);

    expect(l0[0]).toBeCloseTo(-5, 1); // West
    expect(r0[0]).toBeCloseTo(+5, 1); // East
  });

  it('clamps miter offset on sharp hairpin turns without spiking', () => {
    const hairpin: Array<[number, number]> = [
      [-73.9832, 40.7530],
      [-73.9832, 40.7536],
      [-73.98319, 40.7530],
    ];
    const off = offsetPolyline(hairpin, 5, origin);
    const mid = toLocalMeters(off[1], origin);
    const origMid = toLocalMeters(hairpin[1], origin);
    const dist = Math.hypot(mid[0] - origMid[0], mid[1] - origMid[1]);
    expect(dist).toBeLessThanOrEqual(10.5); // <= 2x offsetM miter clamp
  });

  it('labels compass sides correctly for heading North and East', () => {
    const northBearing = bearingDegrees([-73.9832, 40.753], [-73.9832, 40.754]);
    expect(getCompassSideLabel(northBearing, 'left')).toBe('West side');
    expect(getCompassSideLabel(northBearing, 'right')).toBe('East side');

    const eastBearing = bearingDegrees([-73.984, 40.7536], [-73.982, 40.7536]);
    expect(getCompassSideLabel(eastBearing, 'left')).toBe('North side');
    expect(getCompassSideLabel(eastBearing, 'right')).toBe('South side');
  });

  it('computes point-in-polygon and convex hull accurately', () => {
    const square: Array<[number, number]> = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    expect(pointInPolygon([5, 5], square)).toBe(true);
    expect(pointInPolygon([15, 5], square)).toBe(false);

    const hull = convexHull([
      [0, 0],
      [10, 0],
      [5, 5],
      [10, 10],
      [0, 10],
    ]);
    expect(hull.length).toBe(4);
  });
});
