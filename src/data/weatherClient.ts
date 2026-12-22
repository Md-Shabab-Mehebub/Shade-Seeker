import type { SunState, WeatherConditions } from '@/types/geo';
import { getSeasonalFallbackWeather } from '@/core/thermal';

interface HourlyWeatherResponse {
  hourly?: {
    time: string[];
    temperature_2m?: number[];
    relative_humidity_2m?: number[];
    apparent_temperature?: number[];
    wind_speed_10m?: number[];
    cloud_cover?: number[];
    direct_radiation?: number[];
    diffuse_radiation?: number[];
    direct_normal_irradiance?: number[];
    shortwave_radiation?: number[];
    uv_index?: number[];
  };
}

const memoryCache = new Map<string, { fetchedAt: number; data: HourlyWeatherResponse }>();
const CACHE_TTL_MS = 20 * 60 * 1000;

export async function fetchWeatherForTime(
  lat: number,
  lng: number,
  targetDate: Date,
  sun: SunState
): Promise<WeatherConditions> {
  const now = new Date();
  const diffDays = (targetDate.getTime() - now.getTime()) / (24 * 3600 * 1000);

  // Open-Meteo free forecast covers roughly -10 to +14 days cleanly; for distant summer simulation dates use transparent seasonal estimate
  if (diffDays < -5 || diffDays > 14) {
    return {
      ...getSeasonalFallbackWeather(lat, sun),
      sourceLabel: 'Est. summer heat profile (sim date)',
    };
  }

  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  let data: HourlyWeatherResponse | null = null;
  const cached = memoryCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    data = cached.data;
  } else {
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}` +
        `&hourly=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,cloud_cover,direct_radiation,diffuse_radiation,direct_normal_irradiance,shortwave_radiation,uv_index` +
        `&timezone=GMT&past_days=1&forecast_days=7`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`Weather HTTP ${resp.status}`);
      data = (await resp.json()) as HourlyWeatherResponse;
      memoryCache.set(key, { fetchedAt: Date.now(), data });
    } catch {
      return getSeasonalFallbackWeather(lat, sun);
    }
  }

  const hourly = data?.hourly;
  if (!hourly?.time?.length) {
    return getSeasonalFallbackWeather(lat, sun);
  }

  // Find nearest UTC hour slot
  const targetMs = targetDate.getTime();
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < hourly.time.length; i++) {
    const slotMs = Date.parse(`${hourly.time[i]}Z`);
    const diff = Math.abs(slotMs - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }

  if (bestDiff > 36 * 3600 * 1000) {
    return getSeasonalFallbackWeather(lat, sun);
  }

  return {
    tempC: hourly.temperature_2m?.[bestIdx] ?? 26,
    apparentTempC: hourly.apparent_temperature?.[bestIdx] ?? hourly.temperature_2m?.[bestIdx] ?? 26,
    humidityPct: hourly.relative_humidity_2m?.[bestIdx] ?? 50,
    windKmh: hourly.wind_speed_10m?.[bestIdx] ?? 10,
    cloudCoverPct: hourly.cloud_cover?.[bestIdx] ?? 20,
    uvIndex: hourly.uv_index?.[bestIdx] ?? (sun.isNight ? 0 : 5),
    directRadiationWm2: hourly.direct_radiation?.[bestIdx] ?? 0,
    diffuseRadiationWm2: hourly.diffuse_radiation?.[bestIdx],
    directNormalIrradianceWm2: hourly.direct_normal_irradiance?.[bestIdx],
    shortwaveRadiationWm2: hourly.shortwave_radiation?.[bestIdx],
    isLive: true,
    sourceLabel: 'Open-Meteo live',
    updatedAtIso: `${hourly.time[bestIdx]}Z`,
  };
}
