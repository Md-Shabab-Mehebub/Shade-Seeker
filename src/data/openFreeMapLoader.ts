import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import RBush from 'rbush';
import type {
  BBox,
  BuildingFeature,
  CityDataset,
  LngLat,
  LocalPoint,
  ParkFeature,
  RoadWay,
  TreeFeature,
} from '@/types/geo';
import { bboxContains, pointToSegmentDistM, toLngLat, toLocalMeters } from '@/core/geoMath';

const TILE_Z = 14;
const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';

let cachedTileTemplate: { url: string; fetchedAt: number } | null = null;

async function getTileUrlTemplate(signal?: AbortSignal): Promise<string> {
  if (cachedTileTemplate && Date.now() - cachedTileTemplate.fetchedAt < 30 * 60_000) {
    return cachedTileTemplate.url;
  }
  const resp = await fetch(TILEJSON_URL, { signal });
  if (!resp.ok) throw new Error(`OpenFreeMap metadata HTTP ${resp.status}`);
  const tj = (await resp.json()) as { tiles?: string[] };
  const tpl = tj.tiles?.[0];
  if (!tpl) throw new Error('OpenFreeMap TileJSON missing tiles URL');
  cachedTileTemplate = { url: tpl, fetchedAt: Date.now() };
  return tpl;
}

function lngLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = Math.pow(2, z);
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return { x, y };
}

function coordNodeKey(c: LngLat): string {
  // ~1.5 m snapping merges tile-boundary vertices & road intersections reliably
  return `vt:${Math.round(c[0] * 60000)},${Math.round(c[1] * 60000)}`;
}

function classToHighway(cls: string, subclass: string): string | null {
  if (cls === 'motorway' || cls === 'trunk' || cls === 'rail' || cls === 'ferry' || cls === 'transit' || cls === 'busway') {
    return null;
  }
  if (cls === 'path') {
    if (subclass === 'cycleway') return 'cycleway';
    if (subclass === 'steps') return 'steps';
    if (subclass === 'pedestrian') return 'pedestrian';
    return 'footway';
  }
  if (cls === 'minor') return 'residential';
  if (cls === 'service') return 'service';
  if (cls === 'track') return 'path';
  if (cls === 'primary' || cls === 'secondary' || cls === 'tertiary') return cls;
  if (cls === 'living_street' || cls === 'pedestrian') return cls;
  return 'residential';
}

function offsetForHighway(hw: string): { widthM: number; offsetM: number } {
  switch (hw) {
    case 'primary':
      return { widthM: 9.5, offsetM: 5.2 };
    case 'secondary':
      return { widthM: 8.5, offsetM: 4.6 };
    case 'tertiary':
      return { widthM: 7.0, offsetM: 3.8 };
    case 'residential':
      return { widthM: 5.5, offsetM: 2.8 };
    case 'living_street':
      return { widthM: 4.2, offsetM: 2.2 };
    default:
      return { widthM: 3.5, offsetM: 1.8 };
  }
}

interface NameSegItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  a: LocalPoint;
  b: LocalPoint;
  name: string;
}

/**
 * Fetches real global buildings (with heights), woods/grass, and roads directly
 * from OpenFreeMap's CDN-backed z14 vector tiles. Zero API keys, zero Overpass rate limits!
 */
export async function fetchOpenFreeMapDataset(
  bbox: BBox,
  options: { label?: string; signal?: AbortSignal } = {}
): Promise<CityDataset> {
  const tpl = await getTileUrlTemplate(options.signal);
  const nw = lngLatToTile(bbox[1], bbox[2], TILE_Z);
  const se = lngLatToTile(bbox[3], bbox[0], TILE_Z);

  const tilesToFetch: Array<{ x: number; y: number }> = [];
  for (let x = nw.x; x <= se.x; x++) {
    for (let y = nw.y; y <= se.y; y++) {
      tilesToFetch.push({ x, y });
    }
  }
  // Safety cap against huge boxes (max 9 z14 tiles ~ 6 km x 6 km)
  const limitedTiles = tilesToFetch.slice(0, 9);

  const origin: LngLat = [(bbox[1] + bbox[3]) * 0.5, (bbox[0] + bbox[2]) * 0.5];
  const buildings: BuildingFeature[] = [];
  const trees: TreeFeature[] = [];
  const parks: ParkFeature[] = [];
  const rawRoads: Array<{
    id: string;
    highway: string;
    coords: LngLat[];
    oneway: 'no' | 'yes' | 'reverse';
    isCovered: boolean;
  }> = [];
  const nameSegItems: NameSegItem[] = [];
  const seenBldgKeys = new Set<string>();
  const seenRoadKeys = new Set<string>();

  await Promise.all(
    limitedTiles.map(async ({ x, y }) => {
      const url = tpl
        .replace('{z}', String(TILE_Z))
        .replace('{x}', String(x))
        .replace('{y}', String(y));
      const resp = await fetch(url, { signal: options.signal });
      if (!resp.ok) return;
      const buf = await resp.arrayBuffer();
      const vt = new VectorTile(new PbfReader(new Uint8Array(buf)));

      // 1. Buildings (with render_height & render_min_height)
      const bLayer = vt.layers['building'];
      if (bLayer) {
        for (let i = 0; i < bLayer.length; i++) {
          const f = bLayer.feature(i);
          const geo = f.toGeoJSON(x, y, TILE_Z);
          const p = f.properties as Record<string, unknown>;
          const rawH = Number(p['render_height'] ?? p['height'] ?? 8);
          const heightM = Number.isFinite(rawH) && rawH >= 2.5 ? rawH : 8;
          const minH = Math.max(0, Number(p['render_min_height'] ?? 0) || 0);
          const hasMeasured = p['render_height'] !== undefined || p['height'] !== undefined;

          const polys =
            geo.geometry.type === 'Polygon'
              ? [geo.geometry.coordinates]
              : geo.geometry.type === 'MultiPolygon'
                ? geo.geometry.coordinates
                : [];

          for (let k = 0; k < polys.length; k++) {
            const outer = polys[k][0] as LngLat[];
            if (!outer || outer.length < 4) continue;
            // Keep features that intersect or lie near our requested bbox (pad 150m margin)
            const c = outer[0];
            if (
              c[1] < bbox[0] - 0.004 ||
              c[1] > bbox[2] + 0.004 ||
              c[0] < bbox[1] - 0.005 ||
              c[0] > bbox[3] + 0.005
            ) {
              continue;
            }
            const midV = outer[Math.floor(outer.length / 2)];
            const dedup = `${outer.length}:${c[0].toFixed(5)},${c[1].toFixed(5)}:${midV[0].toFixed(5)},${midV[1].toFixed(5)}`;
            if (seenBldgKeys.has(dedup)) continue;
            seenBldgKeys.add(dedup);

            buildings.push({
              id: `ofm:b:${x}:${y}:${i}:${k}`,
              polygon: outer,
              heightM,
              minHeightM: minH,
              heightSource: hasMeasured && heightM !== 5 ? 'levels' : 'heuristic',
              buildingType: 'yes',
            });
          }
        }
      }

      // 2. Woods / Forests (overhead tree canopy polygons) & grass
      const lcLayer = vt.layers['landcover'];
      if (lcLayer) {
        for (let i = 0; i < lcLayer.length; i++) {
          const f = lcLayer.feature(i);
          const p = f.properties as Record<string, unknown>;
          const cls = String(p['class'] ?? '');
          if (cls !== 'wood' && cls !== 'grass') continue;
          const geo = f.toGeoJSON(x, y, TILE_Z);
          const polys =
            geo.geometry.type === 'Polygon'
              ? [geo.geometry.coordinates]
              : geo.geometry.type === 'MultiPolygon'
                ? geo.geometry.coordinates
                : [];
          for (let k = 0; k < polys.length; k++) {
            const outer = polys[k][0] as LngLat[];
            if (!outer || outer.length < 4) continue;
            if (!outer.some((pt) => bboxContains([bbox[0] - 0.004, bbox[1] - 0.005, bbox[2] + 0.004, bbox[3] + 0.005], pt))) {
              continue;
            }
            if (cls === 'wood') {
              trees.push({
                id: `ofm:w:${x}:${y}:${i}:${k}`,
                kind: 'wood',
                coords: outer,
                crownRadiusM: 0,
                heightM: 11.5,
                trunkHeightM: 2.8,
                transmittance: 0.16,
                heightSource: 'estimated',
              });
            } else {
              parks.push({
                id: `ofm:g:${x}:${y}:${i}:${k}`,
                polygon: outer,
                kind: 'grass',
              });
            }
          }
        }
      }

      // 3. Parks
      const parkLayer = vt.layers['park'];
      if (parkLayer) {
        for (let i = 0; i < parkLayer.length; i++) {
          const f = parkLayer.feature(i);
          const geo = f.toGeoJSON(x, y, TILE_Z);
          if (geo.geometry.type === 'Polygon') {
            const outer = geo.geometry.coordinates[0] as LngLat[];
            if (outer && outer.length >= 4) {
              parks.push({
                id: `ofm:p:${x}:${y}:${i}`,
                polygon: outer,
                kind: 'park',
                name: String((f.properties as Record<string, unknown>)['name'] ?? ''),
              });
            }
          }
        }
      }

      // 4. Transportation names index (for street names!)
      const tnLayer = vt.layers['transportation_name'];
      if (tnLayer) {
        for (let i = 0; i < tnLayer.length; i++) {
          const f = tnLayer.feature(i);
          const p = f.properties as Record<string, unknown>;
          const name = String(p['name:en'] ?? p['name:latin'] ?? p['name'] ?? '').trim();
          if (!name) continue;
          const geo = f.toGeoJSON(x, y, TILE_Z);
          const lines =
            geo.geometry.type === 'LineString'
              ? [geo.geometry.coordinates]
              : geo.geometry.type === 'MultiLineString'
                ? geo.geometry.coordinates
                : [];
          for (const line of lines) {
            for (let k = 1; k < line.length; k++) {
              const a = toLocalMeters(line[k - 1] as LngLat, origin);
              const b = toLocalMeters(line[k] as LngLat, origin);
              nameSegItems.push({
                minX: Math.min(a[0], b[0]),
                minY: Math.min(a[1], b[1]),
                maxX: Math.max(a[0], b[0]),
                maxY: Math.max(a[1], b[1]),
                a,
                b,
                name,
              });
            }
          }
        }
      }

      // 5. Roads, footways, paths & cycleways
      const trLayer = vt.layers['transportation'];
      if (trLayer) {
        for (let i = 0; i < trLayer.length; i++) {
          const f = trLayer.feature(i);
          const p = f.properties as Record<string, unknown>;
          if (p['brunnel'] === 'tunnel') continue;
          const cls = String(p['class'] ?? '');
          const subclass = String(p['subclass'] ?? '');
          const hw = classToHighway(cls, subclass);
          if (!hw) continue;

          const onewayRaw = Number(p['oneway'] ?? 0);
          const oneway: 'no' | 'yes' | 'reverse' =
            onewayRaw === 1 ? 'yes' : onewayRaw === -1 ? 'reverse' : 'no';

          const geo = f.toGeoJSON(x, y, TILE_Z);
          const lines =
            geo.geometry.type === 'LineString'
              ? [geo.geometry.coordinates]
              : geo.geometry.type === 'MultiLineString'
                ? geo.geometry.coordinates
                : [];
          for (let k = 0; k < lines.length; k++) {
            const coords = lines[k] as LngLat[];
            if (!coords || coords.length < 2) continue;
            if (
              !coords.some((pt) =>
                bboxContains([bbox[0] - 0.004, bbox[1] - 0.005, bbox[2] + 0.004, bbox[3] + 0.005], pt)
              )
            ) {
              continue;
            }
            const dedup = `${hw}:${coords[0][0].toFixed(5)},${coords[0][1].toFixed(5)}:${coords[coords.length - 1][0].toFixed(5)},${coords[coords.length - 1][1].toFixed(5)}`;
            if (seenRoadKeys.has(dedup)) continue;
            seenRoadKeys.add(dedup);

            rawRoads.push({
              id: `ofm:r:${x}:${y}:${i}:${k}`,
              highway: hw,
              coords,
              oneway,
              isCovered: false,
            });
          }
        }
      }
    })
  );

  // Match street names from transportation_name spatial index
  const nameIndex = new RBush<NameSegItem>();
  nameIndex.load(nameSegItems);

  const lookupRoadName = (coords: LngLat[], hw: string): string => {
    const mid = coords[Math.floor(coords.length / 2)];
    const m = toLocalMeters(mid, origin);
    const hits = nameIndex.search({
      minX: m[0] - 28,
      minY: m[1] - 28,
      maxX: m[0] + 28,
      maxY: m[1] + 28,
    });
    let bestName = '';
    let bestDist = 26;
    for (const h of hits) {
      const d = pointToSegmentDistM(m, h.a, h.b);
      if (d < bestDist) {
        bestDist = d;
        bestName = h.name;
      }
    }
    if (bestName) return bestName;
    if (hw === 'footway' || hw === 'path') return 'Footpath';
    if (hw === 'cycleway') return 'Bike path';
    if (hw === 'steps') return 'Steps';
    if (hw === 'pedestrian') return 'Pedestrian plaza';
    return 'Street';
  };

  const roads: RoadWay[] = rawRoads.map((rr) => {
    const { widthM, offsetM } = offsetForHighway(rr.highway);
    const isPedOnly = rr.highway === 'footway' || rr.highway === 'steps' || rr.highway === 'pedestrian';
    const isCycleway = rr.highway === 'cycleway';
    return {
      id: rr.id,
      name: lookupRoadName(rr.coords, rr.highway),
      highway: rr.highway,
      coords: rr.coords,
      nodeIds: rr.coords.map((c) => coordNodeKey(c)),
      widthM,
      offsetM,
      isExplicitSidewalk: false,
      isExplicitCycleway: isCycleway,
      isCrossing: false,
      isSteps: rr.highway === 'steps',
      isCovered: rr.isCovered,
      isTunnel: false,
      sidewalkTag: 'both',
      oneway: rr.oneway,
      onewayBicycle: rr.oneway !== 'no' && !isPedOnly && rr.highway !== 'path',
      cyclewayLeft: false,
      cyclewayRight: false,
      walkAllowed: !isCycleway,
      bikeAllowed: !isPedOnly && rr.highway !== 'steps',
    };
  });

  // Planar intersection & T-junction splitter for OpenMapTiles z14 vector lines!
  // Vector tiles drop OSM node IDs and sometimes cross without shared vertices.
  // Inserting shared intersection vertices ensures routing strictly follows real street grids.
  stitchVectorTileIntersections(roads, origin);

  const totalB = Math.max(1, buildings.length);
  const levelsCount = buildings.filter((b) => b.heightSource === 'levels').length;
  const heuristicCount = buildings.length - levelsCount;

  return {
    id: `ofm:${bbox.map((v) => v.toFixed(3)).join(',')}`,
    name: options.label ?? 'Selected Area',
    bbox,
    origin,
    buildings,
    trees,
    parks,
    roads,
    crossings: [],
    stats: {
      buildingCount: buildings.length,
      measuredHeightPct: 0,
      levelsHeightPct: Math.round((levelsCount / totalB) * 100),
      heuristicHeightPct: Math.round((heuristicCount / totalB) * 100),
      treeCount: 0,
      treeRowCount: 0,
      woodCount: trees.length,
      roadCount: roads.length,
      explicitSidewalkCount: 0,
      explicitCyclewayCount: roads.filter((r) => r.isExplicitCycleway).length,
      fetchedAt: new Date().toISOString(),
      source: 'OpenFreeMap vector tiles (buildings, woods & roads)',
      isFallback: true,
    },
  };
}

interface SegBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  roadIdx: number;
  segIdx: number;
  a: LocalPoint;
  b: LocalPoint;
}

function segmentIntersectionT(
  a: LocalPoint,
  b: LocalPoint,
  c: LocalPoint,
  d: LocalPoint
): { t: number; u: number; pt: LocalPoint } | null {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-6) return null;
  const cx = c[0] - a[0];
  const cy = c[1] - a[1];
  const t = (cx * sy - cy * sx) / denom;
  const u = (cx * ry - cy * rx) / denom;
  if (t >= 0.001 && t <= 0.999 && u >= 0.001 && u <= 0.999) {
    return { t, u, pt: [a[0] + t * rx, a[1] + t * ry] };
  }
  return null;
}

function stitchVectorTileIntersections(roads: RoadWay[], origin: LngLat): void {
  const items: SegBox[] = [];
  for (let ri = 0; ri < roads.length; ri++) {
    const r = roads[ri];
    for (let si = 0; si < r.coords.length - 1; si++) {
      const a = toLocalMeters(r.coords[si], origin);
      const b = toLocalMeters(r.coords[si + 1], origin);
      items.push({
        minX: Math.min(a[0], b[0]) - 2.0,
        minY: Math.min(a[1], b[1]) - 2.0,
        maxX: Math.max(a[0], b[0]) + 2.0,
        maxY: Math.max(a[1], b[1]) + 2.0,
        roadIdx: ri,
        segIdx: si,
        a,
        b,
      });
    }
  }

  const tree = new RBush<SegBox>();
  tree.load(items);

  // Per-(roadIdx, segIdx) list of split insertions sorted by parameter t
  const splits = new Map<string, Array<{ t: number; coord: LngLat; nodeId: string }>>();
  const addSplit = (roadIdx: number, segIdx: number, t: number, coord: LngLat, nodeId: string) => {
    const key = `${roadIdx}:${segIdx}`;
    let list = splits.get(key);
    if (!list) {
      list = [];
      splits.set(key, list);
    }
    if (!list.some((x) => Math.abs(x.t - t) < 0.005 || x.nodeId === nodeId)) {
      list.push({ t, coord, nodeId });
    }
  };

  let ixCounter = 0;
  for (let i = 0; i < items.length; i++) {
    const s1 = items[i];
    const hits = tree.search(s1);
    for (let j = 0; j < hits.length; j++) {
      const s2 = hits[j];
      if (s2.roadIdx <= s1.roadIdx) continue;
      // Skip crossing check if already sharing an endpoint nodeId
      const r1 = roads[s1.roadIdx];
      const r2 = roads[s2.roadIdx];
      const r1a = r1.nodeIds[s1.segIdx];
      const r1b = r1.nodeIds[s1.segIdx + 1];
      const r2a = r2.nodeIds[s2.segIdx];
      const r2b = r2.nodeIds[s2.segIdx + 1];
      if (r1a === r2a || r1a === r2b || r1b === r2a || r1b === r2b) continue;

      // 1. Proper interior crossing
      const ix = segmentIntersectionT(s1.a, s1.b, s2.a, s2.b);
      if (ix) {
        const lngLat = toLngLat(ix.pt, origin);
        const nid = `ix:${ixCounter++}`;
        addSplit(s1.roadIdx, s1.segIdx, ix.t, lngLat, nid);
        addSplit(s2.roadIdx, s2.segIdx, ix.u, lngLat, nid);
        continue;
      }

      // 2. Endpoint-to-segment T-junction snap (<= 2.5 m)
      const dx1 = s1.b[0] - s1.a[0];
      const dy1 = s1.b[1] - s1.a[1];
      const lenSq1 = dx1 * dx1 + dy1 * dy1;
      if (lenSq1 > 1) {
        for (const [endPt, endNodeId] of [
          [s2.a, r2a],
          [s2.b, r2b],
        ] as Array<[LocalPoint, string]>) {
          const t = ((endPt[0] - s1.a[0]) * dx1 + (endPt[1] - s1.a[1]) * dy1) / lenSq1;
          if (t > 0.02 && t < 0.98) {
            const projX = s1.a[0] + t * dx1;
            const projY = s1.a[1] + t * dy1;
            if (Math.hypot(endPt[0] - projX, endPt[1] - projY) <= 2.5) {
              addSplit(s1.roadIdx, s1.segIdx, t, toLngLat([projX, projY], origin), endNodeId);
            }
          }
        }
      }
      const dx2 = s2.b[0] - s2.a[0];
      const dy2 = s2.b[1] - s2.a[1];
      const lenSq2 = dx2 * dx2 + dy2 * dy2;
      if (lenSq2 > 1) {
        for (const [endPt, endNodeId] of [
          [s1.a, r1a],
          [s1.b, r1b],
        ] as Array<[LocalPoint, string]>) {
          const u = ((endPt[0] - s2.a[0]) * dx2 + (endPt[1] - s2.a[1]) * dy2) / lenSq2;
          if (u > 0.02 && u < 0.98) {
            const projX = s2.a[0] + u * dx2;
            const projY = s2.a[1] + u * dy2;
            if (Math.hypot(endPt[0] - projX, endPt[1] - projY) <= 2.5) {
              addSplit(s2.roadIdx, s2.segIdx, u, toLngLat([projX, projY], origin), endNodeId);
            }
          }
        }
      }
    }
  }

  // Apply collected splits back onto road polylines
  for (let ri = 0; ri < roads.length; ri++) {
    const r = roads[ri];
    let hasAny = false;
    for (let si = 0; si < r.coords.length - 1; si++) {
      if (splits.has(`${ri}:${si}`)) {
        hasAny = true;
        break;
      }
    }
    if (!hasAny) continue;

    const newCoords: LngLat[] = [r.coords[0]];
    const newNodeIds: string[] = [r.nodeIds[0]];
    for (let si = 0; si < r.coords.length - 1; si++) {
      const segSplits = splits.get(`${ri}:${si}`);
      if (segSplits) {
        segSplits.sort((a, b) => a.t - b.t);
        for (const sp of segSplits) {
          newCoords.push(sp.coord);
          newNodeIds.push(sp.nodeId);
        }
      }
      newCoords.push(r.coords[si + 1]);
      newNodeIds.push(r.nodeIds[si + 1]);
    }
    r.coords = newCoords;
    r.nodeIds = newNodeIds;
  }
}
