import type { CityPreset } from '@/types/geo';

export const CITY_PRESETS: CityPreset[] = [
  {
    id: 'denton-tx',
    name: 'Denton, TX',
    region: 'Texas, USA',
    center: [-97.1293, 33.2219],
    zoom: 16.0,
    pitch: 44,
    bearing: 0,
    timezone: 'America/Chicago',
    demoTrips: [
      {
        label: '808 N Austin St → 1000 Old Main Cir',
        from: [-97.1310139, 33.2210631],
        fromName: '808 North Austin St, Denton, TX',
        to: [-97.1276441, 33.2227104],
        toName: '1000 Old Main Circle, Denton, TX',
      },
      {
        label: '808 N Austin St → Denton Square',
        from: [-97.1310139, 33.2210631],
        fromName: '808 North Austin St, Denton, TX',
        to: [-97.1331, 33.2148],
        toName: 'Denton Courthouse Square',
      },
    ],
  },
  {
    id: 'midtown-nyc',
    name: 'Midtown Manhattan',
    region: 'New York, USA',
    center: [-73.9832, 40.7536],
    zoom: 16.0,
    pitch: 46,
    bearing: -29,
    timezone: 'America/New_York',
    hasBundledSnapshot: true,
    demoTrips: [
      {
        label: 'Herald Sq → Grand Central',
        from: [-73.9881, 40.7495],
        fromName: 'Herald Square (34th & 6th)',
        to: [-73.9773, 40.7527],
        toName: 'Grand Central Terminal',
      },
      {
        label: 'Bryant Park → Rockefeller Ctr',
        from: [-73.9838, 40.7536],
        fromName: 'Bryant Park',
        to: [-73.9792, 40.7575],
        toName: 'Rockefeller Plaza',
      },
      {
        label: 'Times Sq S → Morgan Library',
        from: [-73.9866, 40.7556],
        fromName: 'Times Square (42nd St)',
        to: [-73.9813, 40.7493],
        toName: '36th St & Madison Ave',
      },
    ],
  },
  {
    id: 'austin-downtown',
    name: 'Downtown Austin',
    region: 'Texas, USA',
    center: [-97.7431, 30.2672],
    zoom: 16.0,
    pitch: 45,
    bearing: 0,
    timezone: 'America/Chicago',
    demoTrips: [
      {
        label: 'Congress Ave → Capitol',
        from: [-97.7438, 30.2643],
        fromName: '2nd & Congress Ave',
        to: [-97.7404, 30.2747],
        toName: 'Texas State Capitol',
      },
    ],
  },
  {
    id: 'phoenix-downtown',
    name: 'Downtown Phoenix',
    region: 'Arizona, USA',
    center: [-112.074, 33.4484],
    zoom: 16.0,
    pitch: 44,
    bearing: 0,
    timezone: 'America/Phoenix',
    demoTrips: [
      {
        label: 'Central Ave → Footprint Ctr',
        from: [-112.074, 33.4525],
        fromName: 'Van Buren & Central',
        to: [-112.0713, 33.4458],
        toName: 'Footprint Center',
      },
    ],
  },
  {
    id: 'tokyo-shinjuku',
    name: 'Shinjuku',
    region: 'Tokyo, Japan',
    center: [139.6989, 35.6909],
    zoom: 16.0,
    pitch: 48,
    bearing: 0,
    timezone: 'Asia/Tokyo',
    demoTrips: [
      {
        label: 'Shinjuku Stn → Metro Gov Bldg',
        from: [139.6997, 35.6897],
        fromName: 'Shinjuku Station West',
        to: [139.6917, 35.6896],
        toName: 'Tokyo Metropolitan Gov Bldg',
      },
    ],
  },
  {
    id: 'london-soho',
    name: 'Soho & Covent Garden',
    region: 'London, UK',
    center: [-0.1306, 51.5131],
    zoom: 16.0,
    pitch: 44,
    bearing: 0,
    timezone: 'Europe/London',
    demoTrips: [
      {
        label: 'Oxford Circus → Covent Garden',
        from: [-0.1419, 51.5152],
        fromName: 'Oxford Circus',
        to: [-0.1235, 51.5117],
        toName: 'Covent Garden Piazza',
      },
    ],
  },
];

export function getCityUtcOffsetMinutes(timezone: string, date: Date): number {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const h = get('hour') === 24 ? 0 : get('hour');
    const localAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), h, get('minute'), get('second'));
    return Math.round((localAsUtc - date.getTime()) / 60_000);
  } catch {
    return -date.getTimezoneOffset();
  }
}
