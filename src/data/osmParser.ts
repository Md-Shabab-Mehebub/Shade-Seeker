import type {
  BBox,
  BuildingFeature,
  CityDataset,
  CrossingNode,
  HeightSource,
  LngLat,
  OsmCoverageStats,
  ParkFeature,
  RawOverpassPayload,
  RoadWay,
  TreeFeature,
} from '@/types/geo';

const BUILDING_HEIGHT_HEURISTICS: Record<string, number> = {
  skyscraper: 95,
  tower: 50,
  hotel: 36,
  office: 24,
  commercial: 18,
  apartments: 18,
  hospital: 22,
  university: 16,
  school: 12,
  public: 15,
  civic: 15,
  train_station: 18,
  cathedral: 30,
  church: 18,
  retail: 7,
  warehouse: 9,
  industrial: 10,
  house: 7,
  detached: 7,
  semidetached_house: 7,
  terrace: 9,
  residential: 10,
  garage: 3.5,
  garages: 3.5,
  shed: 3,
  kiosk: 3.2,
  roof: 4.5,
  yes: 12,
};

const ROAD_DEFAULT_OFFSETS_M: Record<string, number> = {
  trunk_link: 7.5,
  primary: 7.5,
  primary_link: 6.5,
  secondary: 6.5,
  secondary_link: 5.5,
  tertiary: 5.5,
  tertiary_link: 5.0,
  residential: 4.5,
  unclassified: 4.5,
  living_street: 3.5,
  service: 3.0,
};

const NON_ROUTABLE_HIGHWAYS = new Set([
  'motorway',
  'motorway_link',
  'trunk',
  'proposed',
  'construction',
  'raceway',
  'bus_guideway',
  'abandoned',
  'razed',
  'elevator',
  'platform',
]);

/** Parse OSM length/height values like "18", "18.5 m", "60 ft", "40'6\"", "12m" into meters */
export function parseLengthMeters(raw?: string): number | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;

  // Feet & inches: e.g. 40'6" or 40'
  const ftInMatch = s.match(/^(\d+(?:\.\d+)?)\s*'\s*(?:(\d+(?:\.\d+)?)\s*"?)?$/);
  if (ftInMatch) {
    const ft = parseFloat(ftInMatch[1]);
    const inches = ftInMatch[2] ? parseFloat(ftInMatch[2]) : 0;
    const m = ft * 0.3048 + inches * 0.0254;
    return Number.isFinite(m) && m > 0 ? m : null;
  }

  // Feet explicit: e.g. "65 ft" or "65ft"
  const ftMatch = s.match(/^(\d+(?:\.\d+)?)\s*(?:ft|feet|foot)$/);
  if (ftMatch) {
    const m = parseFloat(ftMatch[1]) * 0.3048;
    return Number.isFinite(m) && m > 0 ? m : null;
  }

  // Meters explicit or bare number
  const mMatch = s.match(/^(\d+(?:\.\d+)?)\s*(?:m|meter|meters|metre|metres)?$/);
  if (mMatch) {
    const m = parseFloat(mMatch[1]);
    return Number.isFinite(m) && m > 0 ? m : null;
  }

  return null;
}

export function resolveBuildingHeight(tags: Record<string, string>): {
  heightM: number;
  minHeightM: number;
  source: HeightSource;
} {
  const minHeightM = Math.max(0, parseLengthMeters(tags['min_height']) ?? 0);
  const explicit =
    parseLengthMeters(tags['height']) ?? parseLengthMeters(tags['building:height']);
  if (explicit && explicit > 1 && explicit < 900) {
    return { heightM: explicit, minHeightM, source: 'measured' };
  }

  const levelsRaw = tags['building:levels'];
  if (levelsRaw) {
    const lv = parseFloat(levelsRaw);
    if (Number.isFinite(lv) && lv > 0 && lv < 200) {
      return { heightM: Math.max(3, lv * 3.5), minHeightM, source: 'levels' };
    }
  }

  const bType = (tags['building'] || 'yes').toLowerCase();
  const heuristic = BUILDING_HEIGHT_HEURISTICS[bType] ?? 11;
  return { heightM: heuristic, minHeightM, source: 'heuristic' };
}

export function parseRoadOffsetM(tags: Record<string, string>, highway: string): {
  widthM: number;
  offsetM: number;
} {
  const explicitWidth = parseLengthMeters(tags['width']);
  if (explicitWidth && explicitWidth >= 3 && explicitWidth <= 40) {
    return { widthM: explicitWidth, offsetM: explicitWidth * 0.5 + 1.4 };
  }
  const lanesRaw = tags['lanes'];
  if (lanesRaw) {
    const lanes = parseFloat(lanesRaw);
    if (Number.isFinite(lanes) && lanes >= 1 && lanes <= 12) {
      const widthM = lanes * 3.2;
      return { widthM, offsetM: Math.min(12, Math.max(3.2, widthM * 0.5 + 1.5)) };
    }
  }
  const offsetM = ROAD_DEFAULT_OFFSETS_M[highway] ?? 4.5;
  return { widthM: Math.max(2.5, (offsetM - 1.4) * 2), offsetM };
}

export function parseOverpassToDataset(
  payload: RawOverpassPayload,
  fallbackId: string,
  fallbackName: string,
  fallbackBBox?: BBox
): CityDataset {
  const nodeMap = new Map<number, LngLat>();
  const crossings: CrossingNode[] = [];

  for (const el of payload.elements) {
    if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
      const coord: LngLat = [el.lon, el.lat];
      nodeMap.set(el.id, coord);
      if (el.tags?.['highway'] === 'crossing') {
        crossings.push({
          id: `n:${el.id}`,
          coord,
          crossingType: el.tags['crossing'],
        });
      }
    }
  }

  const bbox: BBox = payload.meta?.bbox ?? fallbackBBox ?? inferBBoxFromNodes(nodeMap);
  const origin: LngLat = [(bbox[1] + bbox[3]) * 0.5, (bbox[0] + bbox[2]) * 0.5];

  const buildings: BuildingFeature[] = [];
  const trees: TreeFeature[] = [];
  const parks: ParkFeature[] = [];
  const roads: RoadWay[] = [];

  let measuredCount = 0;
  let levelsCount = 0;
  let heuristicCount = 0;
  let explicitSidewalkCount = 0;
  let explicitCyclewayCount = 0;
  let treeCount = 0;
  let treeRowCount = 0;
  let woodCount = 0;

  // Point trees
  for (const el of payload.elements) {
    if (el.type === 'node' && el.tags?.['natural'] === 'tree' && typeof el.lat === 'number' && typeof el.lon === 'number') {
      const crownDiam = parseLengthMeters(el.tags['diameter_crown']);
      const explicitH = parseLengthMeters(el.tags['height']);
      const circumference = parseLengthMeters(el.tags['circumference']);
      const radiusFromCirc = circumference ? Math.max(2.0, Math.min(8.5, circumference * 2.1)) : null;
      const crownRadiusM = crownDiam
        ? Math.max(1.5, Math.min(12, crownDiam * 0.5))
        : (radiusFromCirc ?? 3.4);
      const heightM = explicitH ? Math.max(3, Math.min(45, explicitH)) : Math.max(6.5, crownRadiusM * 2.6);
      const isNeedle = el.tags['leaf_type'] === 'needleleaved';
      trees.push({
        id: `t:${el.id}`,
        kind: 'tree',
        coords: [[el.lon, el.lat]],
        crownRadiusM,
        heightM,
        trunkHeightM: Math.min(heightM * 0.35, 3.0),
        transmittance: isNeedle ? 0.14 : 0.2,
        heightSource: explicitH ? 'measured' : 'estimated',
      });
      treeCount++;
    }
  }

  // Ways
  for (const el of payload.elements) {
    if (el.type !== 'way' || !el.nodes || !el.tags) continue;
    const tags = el.tags;
    const coords: LngLat[] = [];
    const nodeIds: string[] = [];
    for (const nid of el.nodes) {
      const c = nodeMap.get(nid);
      if (c) {
        coords.push(c);
        nodeIds.push(`n:${nid}`);
      }
    }
    if (coords.length < 2) continue;

    // 1. Buildings
    if (tags['building'] && tags['building'] !== 'no' && coords.length >= 4) {
      const isClosed =
        coords[0][0] === coords[coords.length - 1][0] && coords[0][1] === coords[coords.length - 1][1];
      if (isClosed && tags['layer'] !== '-1' && !tags['tunnel']) {
        const { heightM, minHeightM, source } = resolveBuildingHeight(tags);
        if (source === 'measured') measuredCount++;
        else if (source === 'levels') levelsCount++;
        else heuristicCount++;

        buildings.push({
          id: `b:${el.id}`,
          polygon: coords,
          heightM,
          minHeightM,
          heightSource: source,
          buildingType: tags['building'],
          name: tags['name'],
        });
      }
      continue;
    }

    // 2. Tree rows
    if (tags['natural'] === 'tree_row') {
      const explicitH = parseLengthMeters(tags['height']);
      trees.push({
        id: `tr:${el.id}`,
        kind: 'tree_row',
        coords,
        crownRadiusM: 3.3,
        heightM: explicitH ? Math.max(4, Math.min(35, explicitH)) : 9.5,
        trunkHeightM: 2.5,
        transmittance: 0.2,
        heightSource: explicitH ? 'measured' : 'estimated',
      });
      treeRowCount++;
      continue;
    }

    // 3. Wood / Forest canopy polygons
    if (
      (tags['natural'] === 'wood' || tags['landuse'] === 'forest') &&
      coords.length >= 4
    ) {
      const explicitH = parseLengthMeters(tags['height']);
      trees.push({
        id: `w:${el.id}`,
        kind: 'wood',
        coords,
        crownRadiusM: 0,
        heightM: explicitH ? Math.max(5, Math.min(38, explicitH)) : 12.0,
        trunkHeightM: 3.0,
        transmittance: 0.15,
        heightSource: explicitH ? 'measured' : 'estimated',
      });
      woodCount++;
      continue;
    }

    // 4. Parks & grass (visual + ambient context, NOT falsely treated as opaque overhead canopy!)
    if ((tags['leisure'] === 'park' || tags['landuse'] === 'grass') && coords.length >= 4) {
      parks.push({
        id: `p:${el.id}`,
        polygon: coords,
        kind: tags['leisure'] === 'park' ? 'park' : 'grass',
        name: tags['name'],
      });
      continue;
    }

    // 5. Roads, sidewalks, cycleways, crossings
    const highway = tags['highway'];
    if (highway && !NON_ROUTABLE_HIGHWAYS.has(highway) && tags['area'] !== 'yes') {
      if (tags['access'] === 'private' && tags['foot'] !== 'yes' && tags['bicycle'] !== 'yes') continue;
      if (tags['indoor'] === 'yes') continue;
      // Exclude underground road/subway tunnels (keep surface building passages)
      if (tags['tunnel'] === 'yes') continue;
      if (tags['layer'] && parseFloat(tags['layer']) < 0 && tags['tunnel'] !== 'building_passage') continue;

      const isExplicitSidewalk = highway === 'footway' && tags['footway'] === 'sidewalk';
      const isCrossing = highway === 'footway' && tags['footway'] === 'crossing';
      const isExplicitCycleway = highway === 'cycleway';
      const isSteps = highway === 'steps';
      const isCovered = tags['covered'] === 'yes' || tags['covered'] === 'arcade' || Boolean(tags['tunnel'] === 'building_passage');
      const isTunnel = tags['tunnel'] === 'yes';

      if (isExplicitSidewalk) explicitSidewalkCount++;
      if (isExplicitCycleway) explicitCyclewayCount++;

      const footTag = tags['foot'] ?? '';
      const bikeTag = tags['bicycle'] ?? '';
      const sidewalkTag = tags['sidewalk'] ?? tags['sidewalk:both'] ?? '';

      const isPurePed =
        highway === 'footway' || highway === 'pedestrian' || highway === 'steps';
      const isPath = highway === 'path';

      const walkAllowed =
        footTag !== 'no' &&
        footTag !== 'private' &&
        !(isExplicitCycleway && footTag === 'no') &&
        sidewalkTag !== 'no' &&
        highway !== 'cycleway'
          ? true
          : footTag === 'yes' || footTag === 'designated' || isExplicitCycleway;

      const bikeAllowed =
        !isSteps &&
        bikeTag !== 'no' &&
        bikeTag !== 'dismount' &&
        bikeTag !== 'private' &&
        (!isPurePed || bikeTag === 'yes' || bikeTag === 'designated' || isCrossing) &&
        (!isPath || bikeTag !== 'no');

      if (!walkAllowed && !bikeAllowed) continue;

      const onewayRaw = tags['oneway'] ?? 'no';
      const oneway: 'no' | 'yes' | 'reverse' =
        onewayRaw === 'yes' || onewayRaw === '1' || onewayRaw === 'true'
          ? 'yes'
          : onewayRaw === '-1'
            ? 'reverse'
            : 'no';

      const onewayBicycleTag = tags['oneway:bicycle'] ?? '';
      const cyclewayBoth = tags['cycleway'] ?? tags['cycleway:both'] ?? '';
      const hasOppositeBike =
        onewayBicycleTag === 'no' ||
        cyclewayBoth.includes('opposite') ||
        (tags['cycleway:left'] ?? '').includes('opposite') ||
        (tags['cycleway:right'] ?? '').includes('opposite');
      const onewayBicycle = oneway !== 'no' && !hasOppositeBike && !isPurePed && !isPath;

      const { widthM, offsetM } = parseRoadOffsetM(tags, highway);

      roads.push({
        id: `r:${el.id}`,
        name: tags['name'] ?? formatFallbackRoadName(highway, isExplicitSidewalk, isCrossing, isExplicitCycleway),
        highway,
        coords,
        nodeIds,
        widthM,
        offsetM,
        isExplicitSidewalk,
        isExplicitCycleway,
        isCrossing,
        isSteps,
        isCovered,
        isTunnel,
        sidewalkTag,
        oneway,
        onewayBicycle,
        cyclewayLeft: Boolean(tags['cycleway:left'] && tags['cycleway:left'] !== 'no') || cyclewayBoth === 'lane' || cyclewayBoth === 'track',
        cyclewayRight: Boolean(tags['cycleway:right'] && tags['cycleway:right'] !== 'no') || cyclewayBoth === 'lane' || cyclewayBoth === 'track',
        walkAllowed,
        bikeAllowed,
        surface: tags['surface'],
      });
    }
  }

  const totalBldgs = Math.max(1, buildings.length);
  const stats: OsmCoverageStats = {
    buildingCount: buildings.length,
    measuredHeightPct: Math.round((measuredCount / totalBldgs) * 100),
    levelsHeightPct: Math.round((levelsCount / totalBldgs) * 100),
    heuristicHeightPct: Math.round((heuristicCount / totalBldgs) * 100),
    treeCount,
    treeRowCount,
    woodCount,
    roadCount: roads.length,
    explicitSidewalkCount,
    explicitCyclewayCount,
    fetchedAt: payload.meta?.fetchedAt,
    source: payload.meta?.source,
    isFallback: payload.meta?.isFallback,
  };

  return {
    id: payload.meta?.id ?? fallbackId,
    name: payload.meta?.name ?? fallbackName,
    bbox,
    origin,
    buildings,
    trees,
    parks,
    roads,
    crossings,
    stats,
  };
}

function formatFallbackRoadName(
  highway: string,
  isSidewalk: boolean,
  isCrossing: boolean,
  isCycleway: boolean
): string {
  if (isCrossing) return 'Crosswalk';
  if (isSidewalk) return 'Sidewalk';
  if (isCycleway) return 'Bike path';
  if (highway === 'footway' || highway === 'path') return 'Footpath';
  if (highway === 'pedestrian') return 'Pedestrian plaza';
  if (highway === 'steps') return 'Steps';
  return 'Unnamed street';
}

function inferBBoxFromNodes(nodeMap: Map<number, LngLat>): BBox {
  let s = Infinity;
  let w = Infinity;
  let n = -Infinity;
  let e = -Infinity;
  for (const [lng, lat] of nodeMap.values()) {
    if (lat < s) s = lat;
    if (lat > n) n = lat;
    if (lng < w) w = lng;
    if (lng > e) e = lng;
  }
  if (!Number.isFinite(s)) return [40.7475, -73.9905, 40.7585, -73.9755];
  return [s, w, n, e];
}
