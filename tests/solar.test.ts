import { describe, expect, it } from 'vitest';
import {
  buildCityDate,
  computeShadowVectorFromAngles,
  getSolarAttenuation,
  getSunState,
  projectRoofPoint,
} from '@/core/solar';

describe('Solar geometry & ENU shadow projection', () => {
  it('casts shadows opposite the sun across all four cardinal directions', () => {
    const alt45 = Math.PI / 4; // tan(45) = 1 -> 1m shadow per 1m height

    // South sun (azimuth = 0) -> shadow falls North (0, +1)
    const [sDx, sDy] = computeShadowVectorFromAngles(alt45, 0);
    expect(sDx).toBeCloseTo(0, 5);
    expect(sDy).toBeCloseTo(1, 5);

    // West sun (azimuth = +pi/2) -> shadow falls East (+1, 0)
    const [wDx, wDy] = computeShadowVectorFromAngles(alt45, Math.PI / 2);
    expect(wDx).toBeCloseTo(1, 5);
    expect(wDy).toBeCloseTo(0, 5);

    // East sun (azimuth = -pi/2) -> shadow falls West (-1, 0)
    const [eDx, eDy] = computeShadowVectorFromAngles(alt45, -Math.PI / 2);
    expect(eDx).toBeCloseTo(-1, 5);
    expect(eDy).toBeCloseTo(0, 5);

    // North sun (azimuth = pi) -> shadow falls South (0, -1)
    const [nDx, nDy] = computeShadowVectorFromAngles(alt45, Math.PI);
    expect(nDx).toBeCloseTo(0, 5);
    expect(nDy).toBeCloseTo(-1, 5);
  });

  it('clamps shadow vector at very low sun angles and returns zero at night', () => {
    const [lowDx, lowDy] = computeShadowVectorFromAngles((0.5 * Math.PI) / 180, Math.PI / 2);
    expect(Math.hypot(lowDx, lowDy)).toBeLessThan(15);

    const [nightDx, nightDy] = computeShadowVectorFromAngles(-0.1, 0);
    expect(nightDx).toBe(0);
    expect(nightDy).toBe(0);
  });

  it('computes NYC summer solstice solar noon near ~72.7 degrees', () => {
    // Solar noon in NYC (~74°W) on June 21 is ~1:00 PM EDT (UTC-4)
    const noon = buildCityDate('2026-06-21', 12 * 60 + 58, -240);
    const sun = getSunState(noon, 40.7536, -73.9832, 0);
    expect(sun.isNight).toBe(false);
    expect(sun.altitudeDeg).toBeGreaterThan(71.5);
    expect(sun.altitudeDeg).toBeLessThan(73.5);
    // Sun in the south -> shadow points north
    expect(sun.shadowVectorPerM[1]).toBeGreaterThan(0);
  });

  it('flips morning shadow West and afternoon shadow East in Midtown NYC', () => {
    const morning = buildCityDate('2026-07-15', 9 * 60, -240);
    const afternoon = buildCityDate('2026-07-15', 16 * 60, -240);
    const mSun = getSunState(morning, 40.7536, -73.9832, 10);
    const aSun = getSunState(afternoon, 40.7536, -73.9832, 10);
    expect(mSun.shadowVectorPerM[0]).toBeLessThan(0); // casts West
    expect(aSun.shadowVectorPerM[0]).toBeGreaterThan(0); // casts East
  });

  it('caps maximum projected roof displacement and attenuates overcast solar factor', () => {
    const pt = projectRoofPoint([0, 0], 500, [10, 0], 220);
    expect(pt[0]).toBeCloseTo(220, 4);

    const clear = getSolarAttenuation(Math.PI / 3, 0);
    const overcast = getSolarAttenuation(Math.PI / 3, 100);
    expect(clear).toBeGreaterThan(overcast);
    expect(getSolarAttenuation(-0.2, 0)).toBe(0);
  });
});
