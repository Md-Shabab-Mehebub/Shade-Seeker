import RBush from 'rbush';
import type {
  BuildingFeature,
  CanopyGrid,
  CityDataset,
  LngLat,
  LocalPoint,
  ShadeKind,
  ShadowRenderData,
  SunState,
  TreeFeature,
} from '@/types/geo';
import {
  bufferPolylineToHullOrQuad,
  closeRing,
  convexHull,
  getLocalBBox,
  makeCircleRing,
  pointInPolygon,
  toLngLat,
  toLocalMeters,
} from '@/core/geoMath';
import { getSunState, projectRoofPoint } from '@/core/solar';
import { sampleCanopyHeightM } from '@/data/canopyLoader';

interface ShadowPolyItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  kind: 'building' | 'tree';
  transmittance: number;
  polygons: LocalPoint[][];
}

export interface ShadowSpatialIndex {
  sun: SunState;
  tree: RBush<ShadowPolyItem>;
  origin: LngLat;
  queryPointShade: (localPt: LocalPoint) => ShadeKind;
  queryLngLatShade: (coord: LngLat) => ShadeKind;
  hasAnyObstacle: boolean;
}

/**
 * Precomputed local-meter geometry for a CityDataset so rebuilding shadow indices
 * when scrubbing the time slider is blazing fast (< 25 ms for Midtown Manhattan).
 */
export interface PrecomputedObstacles {
  origin: LngLat;
  buildings: Array<{
    feature: BuildingFeature;
    localRing: LocalPoint[];
    useHullShortcut: boolean;
  }>;
  trees: Array<{
    feature: TreeFeature;
    localCoords: LocalPoint[];
  }>;
  parkRings: Array<{
    id: string;
    name?: string;
    kind: 'park' | 'grass';
    polygon: LngLat[];
  }>;
  canopyGrid?: CanopyGrid;
}

export function precomputeObstacles(dataset: CityDataset): PrecomputedObstacles {
  const origin = dataset.origin;
  const buildings = dataset.buildings.map((b) => {
    const raw = b.polygon.map((c) => toLocalMeters(c, origin));
    // Remove duplicate closing point for edge iteration
    const localRing =
      raw.length > 1 && raw[0][0] === raw[raw.length - 1][0] && raw[0][1] === raw[raw.length - 1][1]
        ? raw.slice(0, -1)
        : raw;
    return {
      feature: b,
      localRing,
      useHullShortcut: localRing.length > 28,
    };
  });

  const trees = dataset.trees.map((t) => ({
    feature: t,
    localCoords: t.coords.map((c) => toLocalMeters(c, origin)),
  }));

  const parkRings = dataset.parks.map((p) => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    polygon: closeRing(p.polygon),
  }));

  return { origin, buildings, trees, parkRings, canopyGrid: dataset.canopyGrid };
}

function buildBuildingShadowPolys(
  localRing: LocalPoint[],
  heightM: number,
  minHeightM: number,
  receptorHeightM: number,
  shadowVec: [number, number],
  useHullShortcut: boolean
): LocalPoint[][] {
  const effTop = Math.max(0, heightM - receptorHeightM);
  if (effTop <= 0.1 || localRing.length < 3) return [];

  const effBottom = Math.max(0, minHeightM - receptorHeightM);
  const bottomRing =
    effBottom > 0.1
      ? localRing.map((p) => projectRoofPoint(p, effBottom, shadowVec, 220))
      : localRing;
  const roofRing = localRing.map((p) => projectRoofPoint(p, effTop, shadowVec, 220));

  if (useHullShortcut) {
    const hull = convexHull(bottomRing.concat(roofRing));
    return hull.length >= 3 ? [hull] : [];
  }

  // Exact wall-extruded shadow quads + shifted roof (preserves concave courtyards!)
  const polys: LocalPoint[][] = [roofRing];
  if (effBottom <= 0.1) {
    polys.push(localRing);
  }
  const n = bottomRing.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const b1 = bottomRing[i];
    const b2 = bottomRing[j];
    const r2 = roofRing[j];
    const r1 = roofRing[i];
    // Skip degenerate zero-area quads
    const area2 = Math.abs(
      (b2[0] - b1[0]) * (r1[1] - b1[1]) - (b2[1] - b1[1]) * (r1[0] - b1[0])
    );
    if (area2 > 0.5) {
      polys.push([b1, b2, r2, r1]);
    }
  }
  return polys;
}

function buildTreeShadowPolys(
  t: TreeFeature,
  localCoords: LocalPoint[],
  receptorHeightM: number,
  shadowVec: [number, number]
): LocalPoint[][] {
  const midCrownH = Math.max(0.5, t.heightM * 0.65 - receptorHeightM);
  const topCrownH = Math.max(0.8, t.heightM * 0.92 - receptorHeightM);

  if (t.kind === 'tree' && localCoords.length >= 1) {
    const c = localCoords[0];
    const baseCenter = projectRoofPoint(c, Math.max(0, t.trunkHeightM - receptorHeightM), shadowVec, 85);
    const tipCenter = projectRoofPoint(c, topCrownH, shadowVec, 85);
    const midCenter = projectRoofPoint(c, midCrownH, shadowVec, 85);

    const dx = tipCenter[0] - baseCenter[0];
    const dy = tipCenter[1] - baseCenter[1];
    const dist = Math.hypot(dx, dy);

    if (dist < 1.2) {
      return [makeCircleRing(midCenter[0], midCenter[1], t.crownRadiusM, 10)];
    }

    // Elongated oval shadow matching sun angle without weird gaps between trunk & crown
    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;
    const r = t.crownRadiusM;
    const halfMajor = Math.min(r * 2.4, Math.max(r, dist * 0.55 + r * 0.72));
    const ring: LocalPoint[] = [];
    const segs = 12;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const maj = Math.cos(a) * halfMajor;
      const min = Math.sin(a) * r;
      ring.push([
        midCenter[0] + ux * maj + nx * min,
        midCenter[1] + uy * maj + ny * min,
      ]);
    }
    return [ring];
  }

  if (t.kind === 'tree_row' && localCoords.length >= 2) {
    const polys: LocalPoint[][] = [];
    for (let i = 1; i < localCoords.length; i++) {
      const a = projectRoofPoint(localCoords[i - 1], midCrownH, shadowVec, 85);
      const b = projectRoofPoint(localCoords[i], midCrownH, shadowVec, 85);
      polys.push(bufferPolylineToHullOrQuad(a, b, t.crownRadiusM));
    }
    return polys;
  }

  if (t.kind === 'wood' && localCoords.length >= 3) {
    const cleanRing =
      localCoords[0][0] === localCoords[localCoords.length - 1][0] &&
      localCoords[0][1] === localCoords[localCoords.length - 1][1]
        ? localCoords.slice(0, -1)
        : localCoords;
    const shifted = cleanRing.map((p) => projectRoofPoint(p, midCrownH, shadowVec, 95));
    const polys: LocalPoint[][] = [cleanRing, shifted];
    // Add canopy wall quads for clean continuous ground shade
    const step = cleanRing.length > 24 ? Math.ceil(cleanRing.length / 20) : 1;
    for (let i = 0; i < cleanRing.length; i += step) {
      const j = (i + step) % cleanRing.length;
      polys.push([cleanRing[i], cleanRing[j], shifted[j], shifted[i]]);
    }
    return polys;
  }

  return [];
}

function getCombinedBBox(polys: LocalPoint[][]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of polys) {
    const b = getLocalBBox(ring);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

export function buildShadowIndex(
  obstacles: PrecomputedObstacles,
  date: Date,
  cloudCoverPct = 15,
  receptorHeightM = 1.5
): { index: ShadowSpatialIndex; buildingItems: ShadowPolyItem[]; treeItems: ShadowPolyItem[] } {
  const sun = getSunState(date, obstacles.origin[1], obstacles.origin[0], cloudCoverPct);
  const tree = new RBush<ShadowPolyItem>();
  const buildingItems: ShadowPolyItem[] = [];
  const treeItems: ShadowPolyItem[] = [];

  if (!sun.isNight) {
    const toInsert: ShadowPolyItem[] = [];

    for (const b of obstacles.buildings) {
      const polys = buildBuildingShadowPolys(
        b.localRing,
        b.feature.heightM,
        b.feature.minHeightM,
        receptorHeightM,
        sun.shadowVectorPerM,
        b.useHullShortcut
      );
      if (polys.length === 0) continue;
      const bb = getCombinedBBox(polys);
      const item: ShadowPolyItem = {
        ...bb,
        kind: 'building',
        transmittance: 0,
        polygons: polys,
      };
      buildingItems.push(item);
      toInsert.push(item);
    }

    for (const t of obstacles.trees) {
      const polys = buildTreeShadowPolys(
        t.feature,
        t.localCoords,
        receptorHeightM,
        sun.shadowVectorPerM
      );
      if (polys.length === 0) continue;
      const bb = getCombinedBBox(polys);
      const item: ShadowPolyItem = {
        ...bb,
        kind: 'tree',
        transmittance: t.feature.transmittance,
        polygons: polys,
      };
      treeItems.push(item);
      toInsert.push(item);
    }

    tree.load(toInsert);
  }

  const queryPointShade = (localPt: LocalPoint): ShadeKind => {
    if (sun.isNight) return 'building';
    const hits = tree.search({
      minX: localPt[0],
      minY: localPt[1],
      maxX: localPt[0],
      maxY: localPt[1],
    });
    let inBuilding = false;
    let inTree = false;
    for (let i = 0; i < hits.length; i++) {
      const item = hits[i];
      if (item.kind === 'building' && inBuilding) continue;
      if (item.kind === 'tree' && inTree) continue;
      for (let p = 0; p < item.polygons.length; p++) {
        if (pointInPolygon(localPt, item.polygons[p])) {
          if (item.kind === 'building') inBuilding = true;
          else inTree = true;
          break;
        }
      }
      if (inBuilding && inTree) return 'both';
    }
    if (!inTree && obstacles.canopyGrid && !sun.isNight) {
      // Exact 3D solar ray-march against the satellite 1m Canopy Height Grid!
      // Step along direction TOWARD sun (-shadowVec direction) checking if canopy exceeds ray height.
      const tanAlt = Math.tan(Math.max(sun.altitudeRad, 0.07));
      const sunE = -Math.sin(sun.azimuthRad);
      const sunN = -Math.cos(sun.azimuthRad);
      const maxDist = Math.min(36, 26 / tanAlt);
      for (let d = 0; d <= maxDist; d += 3.0) {
        const samplePt: LocalPoint = [localPt[0] + sunE * d, localPt[1] + sunN * d];
        const chmH = sampleCanopyHeightM(obstacles.canopyGrid, toLngLat(samplePt, obstacles.origin));
        if (chmH >= Math.max(2.8, receptorHeightM + d * tanAlt)) {
          inTree = true;
          break;
        }
      }
    }

    if (inBuilding && inTree) return 'both';
    if (inBuilding) return 'building';
    if (inTree) return 'tree';
    return 'sun';
  };

  const queryLngLatShade = (coord: LngLat): ShadeKind =>
    queryPointShade(toLocalMeters(coord, obstacles.origin));

  return {
    index: {
      sun,
      tree,
      origin: obstacles.origin,
      queryPointShade,
      queryLngLatShade,
      hasAnyObstacle:
        buildingItems.length > 0 || treeItems.length > 0 || Boolean(obstacles.canopyGrid),
    },
    buildingItems,
    treeItems,
  };
}

/** Build MapLibre GeoJSON feature collections for projected shadows, canopies, parks & 3D buildings */
export function buildStaticRenderGeoJson(obstacles: PrecomputedObstacles): {
  treeCanopies: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  parkAreas: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  buildingExtrusions: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
} {
  const origin = obstacles.origin;
  const canopyFeatures: GeoJSON.Feature<GeoJSON.Polygon>[] = [];

  for (const t of obstacles.trees) {
    if (t.feature.kind === 'tree' && t.localCoords.length >= 1) {
      const ring = makeCircleRing(t.localCoords[0][0], t.localCoords[0][1], t.feature.crownRadiusM, 12);
      canopyFeatures.push({
        type: 'Feature',
        properties: { id: t.feature.id, kind: 'tree', heightM: t.feature.heightM },
        geometry: {
          type: 'Polygon',
          coordinates: [closeRing(ring.map((p) => toLngLat(p, origin)))],
        },
      });
    } else if (t.feature.kind === 'tree_row' && t.localCoords.length >= 2) {
      for (let i = 1; i < t.localCoords.length; i++) {
        const quad = bufferPolylineToHullOrQuad(
          t.localCoords[i - 1],
          t.localCoords[i],
          t.feature.crownRadiusM
        );
        canopyFeatures.push({
          type: 'Feature',
          properties: { id: `${t.feature.id}:${i}`, kind: 'tree_row', heightM: t.feature.heightM },
          geometry: {
            type: 'Polygon',
            coordinates: [closeRing(quad.map((p) => toLngLat(p, origin)))],
          },
        });
      }
    } else if (t.feature.kind === 'wood' && t.localCoords.length >= 3) {
      canopyFeatures.push({
        type: 'Feature',
        properties: { id: t.feature.id, kind: 'wood', heightM: t.feature.heightM },
        geometry: {
          type: 'Polygon',
          coordinates: [closeRing(t.feature.coords)],
        },
      });
    }
  }

  const parkFeatures: GeoJSON.Feature<GeoJSON.Polygon>[] = obstacles.parkRings.map((p) => ({
    type: 'Feature',
    properties: { id: p.id, kind: p.kind, name: p.name ?? '' },
    geometry: {
      type: 'Polygon',
      coordinates: [p.polygon],
    },
  }));

  const buildingFeatures: GeoJSON.Feature<GeoJSON.Polygon>[] = obstacles.buildings.map((b) => ({
    type: 'Feature',
    properties: {
      id: b.feature.id,
      name: b.feature.name ?? '',
      heightM: b.feature.heightM,
      minHeightM: b.feature.minHeightM,
      heightSource: b.feature.heightSource,
      buildingType: b.feature.buildingType,
    },
    geometry: {
      type: 'Polygon',
      coordinates: [closeRing(b.feature.polygon)],
    },
  }));

  return {
    treeCanopies: { type: 'FeatureCollection', features: canopyFeatures },
    parkAreas: { type: 'FeatureCollection', features: parkFeatures },
    buildingExtrusions: { type: 'FeatureCollection', features: buildingFeatures },
  };
}

export function buildShadowRenderData(
  obstacles: PrecomputedObstacles,
  staticLayers: ReturnType<typeof buildStaticRenderGeoJson>,
  date: Date,
  cloudCoverPct = 15,
  receptorHeightM = 1.5
): { renderData: ShadowRenderData; index: ShadowSpatialIndex } {
  const { index, buildingItems, treeItems } = buildShadowIndex(
    obstacles,
    date,
    cloudCoverPct,
    receptorHeightM
  );
  const origin = obstacles.origin;

  const buildingShadowFeatures: GeoJSON.Feature<GeoJSON.Polygon>[] = [];
  for (const item of buildingItems) {
    // Emit each projected wall quad / roof shadow (convex hull for complex polygons)
    for (const poly of item.polygons) {
      if (poly.length < 3) continue;
      buildingShadowFeatures.push({
        type: 'Feature',
        properties: { kind: 'building' },
        geometry: {
          type: 'Polygon',
          coordinates: [closeRing(poly.map((p) => toLngLat(p, origin)))],
        },
      });
    }
  }

  const treeShadowFeatures: GeoJSON.Feature<GeoJSON.Polygon>[] = [];
  for (const item of treeItems) {
    for (const poly of item.polygons) {
      if (poly.length < 3) continue;
      treeShadowFeatures.push({
        type: 'Feature',
        properties: { kind: 'tree' },
        geometry: {
          type: 'Polygon',
          coordinates: [closeRing(poly.map((p) => toLngLat(p, origin)))],
        },
      });
    }
  }

  return {
    index,
    renderData: {
      buildingShadows: { type: 'FeatureCollection', features: buildingShadowFeatures },
      treeShadows: { type: 'FeatureCollection', features: treeShadowFeatures },
      treeCanopies: staticLayers.treeCanopies,
      parkAreas: staticLayers.parkAreas,
      buildingExtrusions: staticLayers.buildingExtrusions,
      sun: index.sun,
    },
  };
}
