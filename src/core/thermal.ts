import type { SunState, ThermalSummary, UnitSystem, WeatherConditions } from '@/types/geo';

/**
 * Computes estimated apparent temperature (Australian BOM / Steadman approximation) in shaded air,
 * plus estimated solar radiant heat load in direct sun and additional tree evapotranspiration cooling.
 *
 * Clearly informational — not medical heat safety advice.
 */
export function computeThermalSummary(weather: WeatherConditions, sun: SunState): ThermalSummary {
  const t = weather.tempC;
  const rh = Math.max(0, Math.min(100, weather.humidityPct));
  const windMs = Math.max(0, weather.windKmh / 3.6);

  // Water vapor pressure (hPa)
  const e = (rh / 100) * 6.105 * Math.exp((17.27 * t) / (237.7 + t));
  // Baseline shaded apparent temperature (no direct shortwave solar load)
  const baseShadeAt = t + 0.33 * e - 0.7 * windMs - 4.0;
  // Blend slightly with Open-Meteo's apparent temp when live so it matches user expectation
  const feelsLikeBuildingShadeC = weather.isLive
    ? round1(baseShadeAt * 0.45 + (weather.apparentTempC - (sun.isNight ? 0 : 1.5 * sun.solarFactor)) * 0.55)
    : round1(baseShadeAt);

  if (sun.isNight) {
    return {
      feelsLikeSunC: feelsLikeBuildingShadeC,
      feelsLikeBuildingShadeC,
      feelsLikeTreeShadeC: feelsLikeBuildingShadeC,
      maxCoolingC: 0,
      uvAtTime: 0,
    };
  }

  // Solar radiant gain in direct sun (+0 to +7.2°C depending on sun altitude, cloud cover, direct radiation)
  const radNorm =
    weather.directRadiationWm2 > 10
      ? Math.min(1, weather.directRadiationWm2 / 850)
      : sun.solarFactor;
  const blendedSolar = Math.max(0.05, Math.min(1, sun.solarFactor * 0.55 + radNorm * 0.45));
  const windMitigation = Math.max(0.75, 1 - windMs * 0.03);
  const directSunLoadC = 6.8 * blendedSolar * windMitigation;

  // Tree canopy cooling credit (evapotranspiration + lower surface re-radiation vs. asphalt/concrete)
  const warmWeatherFactor = Math.max(0.25, Math.min(1, (t - 12) / 18));
  const treeExtraCoolingC = (1.6 * blendedSolar + 0.6) * warmWeatherFactor;

  const feelsLikeSunC = round1(feelsLikeBuildingShadeC + directSunLoadC);
  const feelsLikeTreeShadeC = round1(feelsLikeBuildingShadeC - treeExtraCoolingC);

  return {
    feelsLikeSunC,
    feelsLikeBuildingShadeC,
    feelsLikeTreeShadeC,
    maxCoolingC: round1(feelsLikeSunC - feelsLikeTreeShadeC),
    uvAtTime: round1(weather.isLive ? weather.uvIndex : Math.max(0, 10.5 * sun.solarFactor)),
  };
}

export function estimateRouteFeelsLikeC(
  thermal: ThermalSummary,
  treeShadePct: number,
  buildingShadePct: number,
  sunPct: number
): number {
  const total = Math.max(1, treeShadePct + buildingShadePct + sunPct);
  const wTree = treeShadePct / total;
  const wBldg = buildingShadePct / total;
  const wSun = sunPct / total;
  return round1(
    wTree * thermal.feelsLikeTreeShadeC +
      wBldg * thermal.feelsLikeBuildingShadeC +
      wSun * thermal.feelsLikeSunC
  );
}

export function formatTemp(tempC: number, units: UnitSystem, includePlus = false): string {
  const val = units === 'imperial' ? (tempC * 9) / 5 + 32 : tempC;
  const sign = includePlus && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(1)}°${units === 'imperial' ? 'F' : 'C'}`;
}

export function formatTempDelta(deltaC: number, units: UnitSystem): string {
  const val = units === 'imperial' ? deltaC * 1.8 : deltaC;
  const abs = Math.abs(val);
  if (abs < 0.05) return `0°${units === 'imperial' ? 'F' : 'C'}`;
  const sign = val < 0 ? '−' : '+';
  return `${sign}${abs.toFixed(1)}°${units === 'imperial' ? 'F' : 'C'}`;
}

export function formatDistance(meters: number, units: UnitSystem): string {
  if (units === 'imperial') {
    const feet = meters * 3.28084;
    if (feet < 950) return `${Math.round(feet / 10) * 10} ft`;
    return `${(meters / 1609.344).toFixed(2)} mi`;
  }
  if (meters < 1000) return `${Math.round(meters / 5) * 5} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

export function formatDuration(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

export function getSeasonalFallbackWeather(lat: number, sun: SunState): WeatherConditions {
  // Transparent seasonal summer-style baseline when Open-Meteo is unavailable or date is far out
  const absLat = Math.abs(lat);
  const basePeak = absLat < 25 ? 34 : absLat < 40 ? 32 : absLat < 55 ? 28 : 23;
  const diurnal = sun.isNight ? -7 : -3 + 7 * Math.sin(Math.max(0, sun.altitudeRad));
  const tempC = round1(basePeak + diurnal);
  return {
    tempC,
    apparentTempC: round1(tempC + 2.5),
    humidityPct: 52,
    windKmh: 11,
    cloudCoverPct: 15,
    uvIndex: sun.isNight ? 0 : round1(9.5 * sun.solarFactor),
    directRadiationWm2: sun.isNight ? 0 : Math.round(780 * sun.solarFactor),
    isLive: false,
    sourceLabel: 'Est. clear summer day',
  };
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
