import type {
  HourlySideShade,
  StreetSideComparison,
  ThermalSummary,
} from '@/types/geo';
import { buildCityDate } from '@/core/solar';
import type { RoutingGraph } from '@/core/graphBuilder';
import { buildShadowIndex, type PrecomputedObstacles } from '@/core/shadowEngine';
import { evaluateEdgeShade } from '@/core/router';

export function compareStreetSides(
  graph: RoutingGraph,
  obstacles: PrecomputedObstacles,
  pairGroupKey: string,
  currentDate: Date,
  dateStr: string,
  utcOffsetMinutes: number,
  cloudCoverPct: number,
  thermal: ThermalSummary
): StreetSideComparison | null {
  const pg = graph.pairGroups.get(pairGroupKey);
  if (!pg || pg.leftEdgeIds.length === 0 || pg.rightEdgeIds.length === 0) return null;

  const leftEdge = graph.edges.get(pg.leftEdgeIds[0]);
  const rightEdge = graph.edges.get(pg.rightEdgeIds[0]);
  if (!leftEdge || !rightEdge) return null;

  const { index: curIdx } = buildShadowIndex(obstacles, currentDate, cloudCoverPct);
  const curL = evaluateEdgeShade(leftEdge, curIdx, 5.0);
  const curR = evaluateEdgeShade(rightEdge, curIdx, 5.0);

  const lPct = Math.round(curL.shadedFrac * 100);
  const rPct = Math.round(curR.shadedFrac * 100);
  const lTree = Math.round((curL.treeFrac + curL.bothFrac) * 100);
  const lBldg = Math.round(curL.buildingFrac * 100);
  const rTree = Math.round((curR.treeFrac + curR.bothFrac) * 100);
  const rBldg = Math.round(curR.buildingFrac * 100);

  const recommended: 'left' | 'right' | 'tie' | 'night' = curIdx.sun.isNight
    ? 'night'
    : Math.abs(lPct - rPct) < 5
      ? 'tie'
      : lPct > rPct
        ? 'left'
        : 'right';

  const feelL =
    (lTree / 100) * thermal.feelsLikeTreeShadeC +
    (lBldg / 100) * thermal.feelsLikeBuildingShadeC +
    ((100 - lPct) / 100) * thermal.feelsLikeSunC;
  const feelR =
    (rTree / 100) * thermal.feelsLikeTreeShadeC +
    (rBldg / 100) * thermal.feelsLikeBuildingShadeC +
    ((100 - rPct) / 100) * thermal.feelsLikeSunC;

  // Hourly 6 AM -> 8 PM shade-flip timeline
  const hourly: HourlySideShade[] = [];
  for (let hour = 6; hour <= 20; hour++) {
    const dt = buildCityDate(dateStr, hour * 60, utcOffsetMinutes);
    const { index } = buildShadowIndex(obstacles, dt, cloudCoverPct);
    if (index.sun.isNight) {
      hourly.push({
        hour,
        leftShadePct: 100,
        leftTreePct: 0,
        leftBuildingPct: 100,
        rightShadePct: 100,
        rightTreePct: 0,
        rightBuildingPct: 100,
        sunAltitudeDeg: index.sun.altitudeDeg,
        recommended: 'night',
      });
      continue;
    }
    const evL = evaluateEdgeShade(leftEdge, index, 8.0);
    const evR = evaluateEdgeShade(rightEdge, index, 8.0);
    const lh = Math.round(evL.shadedFrac * 100);
    const rh = Math.round(evR.shadedFrac * 100);
    hourly.push({
      hour,
      leftShadePct: lh,
      leftTreePct: Math.round((evL.treeFrac + evL.bothFrac) * 100),
      leftBuildingPct: Math.round(evL.buildingFrac * 100),
      rightShadePct: rh,
      rightTreePct: Math.round((evR.treeFrac + evR.bothFrac) * 100),
      rightBuildingPct: Math.round(evR.buildingFrac * 100),
      sunAltitudeDeg: index.sun.altitudeDeg,
      recommended: Math.abs(lh - rh) < 5 ? 'tie' : lh > rh ? 'left' : 'right',
    });
  }

  return {
    pairGroupKey,
    roadId: pg.roadId,
    roadName: pg.roadName,
    highway: pg.highway,
    centerCoords: pg.centerCoords,
    leftCoords: pg.leftCoords,
    rightCoords: pg.rightCoords,
    leftCompassLabel: pg.leftCompassLabel,
    rightCompassLabel: pg.rightCompassLabel,
    current: {
      leftShadePct: lPct,
      leftTreePct: lTree,
      leftBuildingPct: lBldg,
      rightShadePct: rPct,
      rightTreePct: rTree,
      rightBuildingPct: rBldg,
      recommended,
      feelsLikeDiffC: Math.round(Math.abs(feelL - feelR) * 10) / 10,
      leftNodeCoord: pg.leftCoords[Math.floor(pg.leftCoords.length / 2)],
      rightNodeCoord: pg.rightCoords[Math.floor(pg.rightCoords.length / 2)],
    },
    hourly,
  };
}

/** Build street-level dual-side colored shade ribbon GeoJSON for map rendering */
export function buildShadeRibbonsGeoJson(
  graph: RoutingGraph,
  shadowIndex: ReturnType<typeof buildShadowIndex>['index'],
  maxGroups = 650
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  let count = 0;

  for (const [key, pg] of graph.pairGroups.entries()) {
    if (count++ >= maxGroups) break;
    const leftEdge = graph.edges.get(pg.leftEdgeIds[0]);
    const rightEdge = graph.edges.get(pg.rightEdgeIds[0]);
    if (!leftEdge || !rightEdge) continue;

    const evL = evaluateEdgeShade(leftEdge, shadowIndex, 10.0);
    const evR = evaluateEdgeShade(rightEdge, shadowIndex, 10.0);
    const lPct = Math.round(evL.shadedFrac * 100);
    const rPct = Math.round(evR.shadedFrac * 100);

    const dominant = (ev: typeof evL) =>
      shadowIndex.sun.isNight
        ? 'night'
        : ev.shadedFrac < 0.35
          ? 'sun'
          : ev.treeFrac + ev.bothFrac >= ev.buildingFrac
            ? 'tree'
            : 'building';

    features.push({
      type: 'Feature',
      properties: {
        pairGroupKey: key,
        roadName: pg.roadName,
        side: 'left',
        shadePct: lPct,
        shadeKind: dominant(evL),
        isCoolerSide: lPct > rPct + 4,
      },
      geometry: {
        type: 'LineString',
        coordinates: pg.leftCoords,
      },
    });
    features.push({
      type: 'Feature',
      properties: {
        pairGroupKey: key,
        roadName: pg.roadName,
        side: 'right',
        shadePct: rPct,
        shadeKind: dominant(evR),
        isCoolerSide: rPct > lPct + 4,
      },
      geometry: {
        type: 'LineString',
        coordinates: pg.rightCoords,
      },
    });
  }

  return { type: 'FeatureCollection', features };
}
