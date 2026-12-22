import type { LngLat } from '@/types/geo';
import { haversineMeters } from '@/core/geoMath';

export interface GeocoderResult {
  id: string;
  label: string;
  secondary: string;
  coord: LngLat;
  hasExactHouseNumber?: boolean;
  source: 'photon' | 'nominatim';
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    osm_id?: number;
    name?: string;
    housenumber?: string;
    street?: string;
    district?: string;
    city?: string;
    state?: string;
    country?: string;
    postcode?: string;
    type?: string;
  };
}

interface NominatimItem {
  place_id: number;
  lat: string;
  lon: string;
  display_name: string;
  address?: {
    house_number?: string;
    road?: string;
    suburb?: string;
    city?: string;
    town?: string;
    state?: string;
    postcode?: string;
    country?: string;
    amenity?: string;
    building?: string;
  };
}

function formatPhotonFeature(f: PhotonFeature, idx: number): GeocoderResult {
  const p = f.properties;
  const streetPart = [p.housenumber, p.street].filter(Boolean).join(' ');
  const primary = p.name || streetPart || p.district || p.city || 'Selected location';
  const secondary = [
    p.name && streetPart && p.name !== streetPart ? streetPart : null,
    p.district,
    p.city,
    p.state,
    p.postcode,
    p.country,
  ]
    .filter(Boolean)
    .join(', ');

  return {
    id: `ph:${p.osm_id ?? idx}:${f.geometry.coordinates[0].toFixed(4)}`,
    label: primary,
    secondary,
    coord: [f.geometry.coordinates[0], f.geometry.coordinates[1]],
    hasExactHouseNumber: Boolean(p.housenumber),
    source: 'photon',
  };
}

function formatNominatimItem(item: NominatimItem): GeocoderResult {
  const a = item.address ?? {};
  const streetPart = [a.house_number, a.road].filter(Boolean).join(' ');
  const title = a.amenity || a.building || streetPart || item.display_name.split(',')[0];
  const secondary = [
    title !== streetPart && streetPart ? streetPart : null,
    a.city || a.town || a.suburb,
    a.state,
    a.postcode,
    a.country,
  ]
    .filter(Boolean)
    .join(', ');

  return {
    id: `nom:${item.place_id}`,
    label: title,
    secondary: secondary || item.display_name,
    coord: [parseFloat(item.lon), parseFloat(item.lat)],
    hasExactHouseNumber: Boolean(a.house_number),
    source: 'nominatim',
  };
}

async function queryNominatim(
  query: string,
  biasCenter?: LngLat,
  signal?: AbortSignal
): Promise<GeocoderResult[]> {
  try {
    const params = new URLSearchParams({
      q: query,
      format: 'json',
      addressdetails: '1',
      limit: '5',
      'accept-language': 'en',
    });
    if (biasCenter) {
      // ~35 km local viewbox around the user so "808 ..." matches nearby streets first (Google Maps style)
      const [lon, lat] = biasCenter;
      const d = 0.35;
      params.set('viewbox', `${(lon - d).toFixed(4)},${(lat + d).toFixed(4)},${(lon + d).toFixed(4)},${(lat - d).toFixed(4)}`);
      params.set('bounded', '0');
    }
    const resp = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      signal,
    });
    if (!resp.ok) return [];
    const items = (await resp.json()) as NominatimItem[];
    return items.map(formatNominatimItem);
  } catch {
    return [];
  }
}

function dedupeAndRank(
  results: GeocoderResult[],
  query: string,
  biasCenter?: LngLat
): GeocoderResult[] {
  const leadingNum = query.trim().match(/^(\d+)\s*/);
  const queryHouse = leadingNum ? leadingNum[1] : null;
  const deduped: GeocoderResult[] = [];

  for (const r of results) {
    const isDup = deduped.some((existing) => haversineMeters(existing.coord, r.coord) < 35);
    if (!isDup) deduped.push(r);
  }

  deduped.sort((a, b) => {
    const aExact =
      queryHouse && (a.label.startsWith(`${queryHouse} `) || a.secondary.includes(`${queryHouse} `))
        ? 1
        : 0;
    const bExact =
      queryHouse && (b.label.startsWith(`${queryHouse} `) || b.secondary.includes(`${queryHouse} `))
        ? 1
        : 0;
    if (aExact !== bExact) return bExact - aExact;

    // Strongly prefer nearby results (within ~40 km) just like Google Maps
    if (biasCenter) {
      const da = haversineMeters(a.coord, biasCenter);
      const db = haversineMeters(b.coord, biasCenter);
      const aNear = da < 40_000 ? 1 : 0;
      const bNear = db < 40_000 ? 1 : 0;
      if (aNear !== bNear) return bNear - aNear;
      if (Math.abs(da - db) > 500) return da - db;
    }

    const aNum = a.hasExactHouseNumber ? 1 : 0;
    const bNum = b.hasExactHouseNumber ? 1 : 0;
    if (aNum !== bNum) return bNum - aNum;
    if (a.source !== b.source) return a.source === 'nominatim' ? -1 : 1;
    return 0;
  });

  return deduped.slice(0, 6);
}

export async function searchPlaces(
  query: string,
  biasCenter?: LngLat,
  signal?: AbortSignal
): Promise<GeocoderResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  // Run Photon autocomplete immediately; when the user enters a street number (e.g. "808 North Austin St"),
  // also query Nominatim in parallel because Photon often misses exact US house numbers!
  const looksLikeAddress = /^\d+\s+/.test(trimmed) || trimmed.includes(',');

  const photonPromise = (async () => {
    try {
      const params = new URLSearchParams({
        q: trimmed,
        limit: '6',
        lang: 'en',
      });
      if (biasCenter) {
        params.set('lon', biasCenter[0].toFixed(4));
        params.set('lat', biasCenter[1].toFixed(4));
        params.set('location_bias_scale', '0.35');
      }
      const resp = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, { signal });
      if (!resp.ok) return [];
      const data = (await resp.json()) as { features?: PhotonFeature[] };
      return (data.features ?? []).map(formatPhotonFeature);
    } catch {
      return [];
    }
  })();

  const [photonHits, nomHits] = await Promise.all([
    photonPromise,
    looksLikeAddress ? queryNominatim(trimmed, biasCenter, signal) : Promise.resolve([]),
  ]);

  let combined = [...nomHits, ...photonHits];
  // If Photon returned zero exact house-number hits for a longer query, fall back to Nominatim too
  if (!looksLikeAddress && combined.length === 0 && trimmed.length >= 4) {
    combined = await queryNominatim(trimmed, biasCenter, signal);
  }

  return dedupeAndRank(combined, trimmed, biasCenter);
}

export async function reverseGeocode(coord: LngLat, signal?: AbortSignal): Promise<string> {
  try {
    const resp = await fetch(
      `https://photon.komoot.io/reverse?lon=${coord[0].toFixed(5)}&lat=${coord[1].toFixed(5)}&lang=en`,
      { signal }
    );
    if (!resp.ok) return `${coord[1].toFixed(4)}, ${coord[0].toFixed(4)}`;
    const data = (await resp.json()) as { features?: PhotonFeature[] };
    const first = data.features?.[0];
    if (!first) return `${coord[1].toFixed(4)}, ${coord[0].toFixed(4)}`;
    const res = formatPhotonFeature(first, 0);
    return res.label;
  } catch {
    return `${coord[1].toFixed(4)}, ${coord[0].toFixed(4)}`;
  }
}
