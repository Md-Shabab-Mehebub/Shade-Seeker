import { describe, expect, it } from 'vitest';
import { computeThermalSummary } from '@/core/thermal';
import { buildCityDate, getSunState } from '@/core/solar';
import type { WeatherConditions } from '@/types/geo';

describe('Thermal comfort estimates', () => {
  const hotSunnyWeather: WeatherConditions = {
    tempC: 33,
    apparentTempC: 36,
    humidityPct: 55,
    windKmh: 8,
    cloudCoverPct: 5,
    uvIndex: 9,
    directRadiationWm2: 820,
    isLive: true,
    sourceLabel: 'Test',
  };

  it('orders tree shade coolest < building shade < direct sun on clear summer afternoon', () => {
    const dt = buildCityDate('2026-07-15', 14 * 60, -240);
    const sun = getSunState(dt, 40.7536, -73.9832, 5);
    const summary = computeThermalSummary(hotSunnyWeather, sun);

    expect(summary.feelsLikeTreeShadeC).toBeLessThan(summary.feelsLikeBuildingShadeC);
    expect(summary.feelsLikeBuildingShadeC).toBeLessThan(summary.feelsLikeSunC);
    expect(summary.maxCoolingC).toBeGreaterThan(3);
  });

  it('gives zero cooling delta at night', () => {
    const dt = buildCityDate('2026-07-15', 2 * 60, -240);
    const sun = getSunState(dt, 40.7536, -73.9832, 0);
    const summary = computeThermalSummary(
      { ...hotSunnyWeather, directRadiationWm2: 0, uvIndex: 0 },
      sun
    );
    expect(summary.maxCoolingC).toBe(0);
    expect(summary.feelsLikeSunC).toBe(summary.feelsLikeTreeShadeC);
  });
});
