import type { BBox, CityDataset, RawOverpassPayload } from '@/types/geo';
import { getCachedOsm, setCachedOsm } from '@/data/cacheDb';
import { parseOverpassToDataset } from '@/data/osmParser';

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

function bboxKey(bbox: BBox): string {
  return bbox.map((v) => v.toFixed(3)).join(',');
}

function buildOverpassQuery(bbox: BBox): string {
  const b = `${bbox[0].toFixed(5)},${bbox[1].toFixed(5)},${bbox[2].toFixed(5)},${bbox[3].toFixed(5)}`;
  return `[out:json][timeout:30];
(
  way["building"](${b});
  node["natural"="tree"](${b});
  way["natural"="tree_row"](${b});
  way["natural"="wood"](${b});
  way["landuse"="forest"](${b});
  way["leisure"="park"](${b});
  way["landuse"="grass"](${b});
  way["highway"](${b});
  node["highway"="crossing"](${b});
);
out body;
>;
out skel qt;`;
}

export async function loadBundledMidtownSnapshot(): Promise<CityDataset> {
  const resp = await fetch('/data/demo-midtown-nyc.json');
  if (!resp.ok) {
    throw new Error(`Failed to load starter Midtown NYC map snapshot (${resp.status})`);
  }
  const payload = (await resp.json()) as RawOverpassPayload;
  return parseOverpassToDataset(payload, 'midtown-nyc', 'Midtown Manhattan, NYC', [
    40.7475, -73.9905, 40.7585, -73.9755,
  ]);
}

export interface FetchOsmOptions {
  signal?: AbortSignal;
  label?: string;
  onStatus?: (msg: string) => void;
}

export async function fetchOsmDatasetForBBox(
  bbox: BBox,
  options: FetchOsmOptions = {}
): Promise<CityDataset> {
  const key = bboxKey(bbox);
  const cached = await getCachedOsm(key);
  if (cached) {
    return parseOverpassToDataset(cached, `osm:${key}`, options.label ?? 'Loaded Area', bbox);
  }

  const query = buildOverpassQuery(bbox);
  let lastError: Error | null = null;

  for (let i = 0; i < OVERPASS_MIRRORS.length; i++) {
    const mirror = OVERPASS_MIRRORS[i];
    try {
      options.onStatus?.(
        i === 0
          ? 'Loading buildings, trees & sidewalks from OpenStreetMap...'
          : 'Primary OSM server busy — trying backup mirror...'
      );
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9_000);
      const onOuterAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const resp = await fetch(mirror, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal,
        });
        if (!resp.ok) {
          throw new Error(
            resp.status === 502 || resp.status === 504 || resp.status === 429
              ? `busy (HTTP ${resp.status})`
              : `HTTP ${resp.status}`
          );
        }
        const text = await resp.text();
        if (!text.trim().startsWith('{')) {
          throw new Error('non-JSON response from Overpass mirror');
        }
        const json = JSON.parse(text) as RawOverpassPayload;
        if (!Array.isArray(json.elements) || json.elements.length === 0) {
          throw new Error('Overpass returned empty dataset');
        }
        const payload: RawOverpassPayload = {
          meta: {
            id: `osm:${key}`,
            name: options.label ?? 'Selected Area',
            bbox,
            fetchedAt: new Date().toISOString(),
            source: mirror,
            attribution: '© OpenStreetMap contributors',
          },
          elements: json.elements,
        };
        await setCachedOsm(key, payload);
        return parseOverpassToDataset(payload, `osm:${key}`, options.label ?? 'Selected Area', bbox);
      } finally {
        clearTimeout(timeout);
        options.signal?.removeEventListener('abort', onOuterAbort);
      }
    } catch (err) {
      if (options.signal?.aborted) throw err;
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('Unable to reach OpenStreetMap Overpass API');
}

/** Merge two CityDatasets by deduplicating feature IDs (used for chunked corridors) */
export function mergeDatasets(base: CityDataset, extra: CityDataset): CityDataset {
  const bMap = new Map(base.buildings.map((x) => [x.id, x]));
  for (const x of extra.buildings) bMap.set(x.id, x);
  const tMap = new Map(base.trees.map((x) => [x.id, x]));
  for (const x of extra.trees) tMap.set(x.id, x);
  const pMap = new Map(base.parks.map((x) => [x.id, x]));
  for (const x of extra.parks) pMap.set(x.id, x);
  const rMap = new Map(base.roads.map((x) => [x.id, x]));
  for (const x of extra.roads) rMap.set(x.id, x);
  const cMap = new Map(base.crossings.map((x) => [x.id, x]));
  for (const x of extra.crossings) cMap.set(x.id, x);

  const bbox: BBox = [
    Math.min(base.bbox[0], extra.bbox[0]),
    Math.min(base.bbox[1], extra.bbox[1]),
    Math.max(base.bbox[2], extra.bbox[2]),
    Math.max(base.bbox[3], extra.bbox[3]),
  ];
  const buildings = Array.from(bMap.values());
  const trees = Array.from(tMap.values());
  const roads = Array.from(rMap.values());
  const totalB = Math.max(1, buildings.length);
  const measured = buildings.filter((b) => b.heightSource === 'measured').length;
  const levels = buildings.filter((b) => b.heightSource === 'levels').length;

  return {
    id: `${base.id}+${extra.id}`,
    name: base.name,
    bbox,
    origin: [(bbox[1] + bbox[3]) * 0.5, (bbox[0] + bbox[2]) * 0.5],
    buildings,
    trees,
    parks: Array.from(pMap.values()),
    roads,
    crossings: Array.from(cMap.values()),
    stats: {
      buildingCount: buildings.length,
      measuredHeightPct: Math.round((measured / totalB) * 100),
      levelsHeightPct: Math.round((levels / totalB) * 100),
      heuristicHeightPct: Math.max(0, 100 - Math.round((measured / totalB) * 100) - Math.round((levels / totalB) * 100)),
      treeCount: trees.filter((t) => t.kind === 'tree').length,
      treeRowCount: trees.filter((t) => t.kind === 'tree_row').length,
      woodCount: trees.filter((t) => t.kind === 'wood').length,
      roadCount: roads.length,
      explicitSidewalkCount: roads.filter((r) => r.isExplicitSidewalk).length,
      explicitCyclewayCount: roads.filter((r) => r.isExplicitCycleway).length,
      fetchedAt: extra.stats.fetchedAt ?? base.stats.fetchedAt,
      source: base.stats.source,
    },
  };
}
