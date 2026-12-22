import * as SunCalc from 'suncalc';
import type { LocalPoint, SunState } from '@/types/geo';

const DEG_TO_RAD = Math.PI / 180;
const MIN_ALT_CLAMP_DEG = 4.0;
const MAX_SHADOW_LEN_PER_M = 1 / Math.tan((MIN_ALT_CLAMP_DEG * Math.PI) / 180); // ~14.3 m/m

/**
 * Computes shadow displacement in local ENU (East, North) meters per 1 m of obstacle height
 * using SunCalc v1-style South-CW radians (0 = South, +pi/2 = West, -pi/2 = East, +-pi = North).
 *
 * Sanity checks:
 * - South sun (az = 0)     -> shadow casts North (0, +L)
 * - West sun  (az = +pi/2) -> shadow casts East  (+L, 0)
 * - East sun  (az = -pi/2) -> shadow casts West  (-L, 0)
 * - North sun (az = pi)    -> shadow casts South (0, -L)
 */
export function computeShadowVectorFromAngles(
  altitudeRad: number,
  azimuthRad: number
): [number, number] {
  if (altitudeRad <= 0) return [0, 0];
  const tanAlt = Math.tan(altitudeRad);
  const rawScale = 1 / Math.max(tanAlt, 1e-4);
  const scale = Math.min(rawScale, MAX_SHADOW_LEN_PER_M);
  return [Math.sin(azimuthRad) * scale, Math.cos(azimuthRad) * scale];
}

export function getSolarAttenuation(altitudeRad: number, cloudCoverPct: number): number {
  if (altitudeRad <= 0) return 0;
  // Clear-sky air-mass-like intensity ramp: low near horizon, peak near overhead
  const sinAlt = Math.sin(altitudeRad);
  const altitudeFactor = Math.min(1, Math.pow(sinAlt / 0.78, 0.55));
  const c = Math.max(0, Math.min(100, cloudCoverPct)) / 100;
  // Even overcast skies retain mild diffuse skylight contrast (~35%), while clear skies are 100%
  const cloudFactor = 1 - 0.65 * c * c;
  return Math.max(0.05, Math.min(1, altitudeFactor * cloudFactor));
}

export function getSunState(date: Date, lat: number, lng: number, cloudCoverPct = 15): SunState {
  // Note: suncalc v2.x returns { altitude, azimuth } in DEGREES,
  // with azimuth clockwise from North (0 = N, 90 = E, 180 = S, 270 = W).
  const pos = SunCalc.getPosition(date, lat, lng);
  const altitudeDeg = pos.altitude;
  const altitudeRad = altitudeDeg * DEG_TO_RAD;
  const compassAzimuthDeg = ((pos.azimuth % 360) + 360) % 360;
  // Convert North-CW compass azimuth to South-CW radians for computeShadowVectorFromAngles
  const azimuthRad = (compassAzimuthDeg - 180) * DEG_TO_RAD;
  const isNight = altitudeRad <= 0;
  const isLowSun = !isNight && altitudeDeg < 10;
  const shadowVectorPerM = computeShadowVectorFromAngles(altitudeRad, azimuthRad);
  const solarFactor = getSolarAttenuation(altitudeRad, cloudCoverPct);

  return {
    dateIso: date.toISOString(),
    altitudeRad,
    altitudeDeg,
    azimuthRad,
    compassAzimuthDeg,
    isNight,
    isLowSun,
    shadowVectorPerM,
    solarFactor,
  };
}

/** Projects a local ground-level point from an elevated roof vertex at height `effectiveHeightM` */
export function projectRoofPoint(
  pt: LocalPoint,
  effectiveHeightM: number,
  shadowVectorPerM: [number, number],
  maxShadowLenM = 240
): LocalPoint {
  if (effectiveHeightM <= 0) return [pt[0], pt[1]];
  let dx = effectiveHeightM * shadowVectorPerM[0];
  let dy = effectiveHeightM * shadowVectorPerM[1];
  const len = Math.hypot(dx, dy);
  if (len > maxShadowLenM) {
    const s = maxShadowLenM / len;
    dx *= s;
    dy *= s;
  }
  return [pt[0] + dx, pt[1] + dy];
}

/**
 * Returns a Date corresponding to a local wall-clock hour/minute on `dateStr` (YYYY-MM-DD)
 * adjusted approximately for the city's UTC offset in minutes (`tzOffsetMinutes`, e.g. -240 for EDT).
 */
export function buildCityDate(dateStr: string, minutesFromMidnight: number, utcOffsetMinutes: number): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const hours = Math.floor(minutesFromMidnight / 60);
  const mins = Math.floor(minutesFromMidnight % 60);
  // UTC ms = local ms - offset ms
  const utcMs = Date.UTC(y, (m || 7) - 1, d || 15, hours, mins, 0) - utcOffsetMinutes * 60_000;
  return new Date(utcMs);
}

export function getCityLocalParts(date: Date, utcOffsetMinutes: number): {
  dateStr: string;
  minutesFromMidnight: number;
} {
  const shifted = new Date(date.getTime() + utcOffsetMinutes * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = shifted.getUTCHours();
  const mm = shifted.getUTCMinutes();
  return {
    dateStr: `${y}-${m}-${d}`,
    minutesFromMidnight: hh * 60 + mm,
  };
}

/** Approximate standard solar offset in minutes from longitude (rounded to 15 min) when preset tz isn't supplied */
export function approxUtcOffsetMinutesFromLng(lng: number): number {
  return Math.round((lng / 15) * 4) * 15;
}

export function formatMinutesToClock(minutesFromMidnight: number): string {
  const clamped = ((Math.round(minutesFromMidnight) % 1440) + 1440) % 1440;
  const h24 = Math.floor(clamped / 60);
  const m = clamped % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function getSunDirectionLabel(compassAzimuthDeg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(((compassAzimuthDeg % 360) + 360) / 45) % 8;
  return dirs[idx];
}

export function isSummerDemoDate(lat: number): string {
  const year = new Date().getFullYear();
  // Peak summer: July 15 in Northern Hemisphere, January 15 in Southern Hemisphere
  return lat >= 0 ? `${year}-07-15` : `${year}-01-15`;
}

export function getDefaultSummerPeak(lat: number, utcOffsetMinutes: number): Date {
  return buildCityDate(isSummerDemoDate(lat), 14 * 60 + 30, utcOffsetMinutes);
}
