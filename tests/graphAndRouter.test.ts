import { describe, expect, it } from 'vitest';
import type { CityDataset, LngLat, ShadePreferences } from '@/types/geo';
import { buildDualEdgeGraph } from '@/core/graphBuilder';
import { buildShadowIndex, precomputeObstacles } from '@/core/shadowEngine';
import { computeEdgeCostSec, computeRouteOptions, evaluateEdgeShade } from '@/core/router';
import { buildCityDate } from '@/core/solar';
import { toLngLat } from '@/core/geoMath';

function makeSyntheticCanyon(): CityDataset {
  const origin: LngLat = [-73.9832, 40.7536];
  const p = (e: number, n: number): LngLat => toLngLat([e, n], origin);

  // Single North-South street x=0, y=0..200m, flanked on the WEST (-30..-8) by a tall 80m building!
  // Morning sun (from East) -> shadow falls West -> WEST sidewalk shaded (also next to wall!)
  // Wait: let's place the tall tower right at (-35..-10) on WEST side:
  // - Afternoon sun (from West) -> shadow shoots EAST across BOTH sidewalks, OR shorter 18m tower:
  //   At 3:00 PM (West-SW sun), a 20m tower at (-28..-10) casts shadow East ~15m to x=+5 (covers West sidewalk at x=-5.5, leaves East sidewalk at x=+5.5 in sun!).
  //   And a mirror 20m tower on EAST side isn't there, so let's compare TWO parallel avenues or one avenue!
  return {
    id: 'synthetic-canyon',
    name: 'Synthetic Test Canyon',
    bbox: [40.751, -73.986, 40.757, -73.980],
    origin,
    buildings: [
      {
        id: 'b:west',
        polygon: [p(-28, 10), p(-10, 10), p(-10, 190), p(-28, 190), p(-28, 10)],
        heightM: 22,
        minHeightM: 0,
        heightSource: 'measured',
        buildingType: 'office',
      },
      {
        id: 'b:east-alt',
        polygon: [p(88, 10), p(106, 10), p(106, 190), p(88, 190), p(88, 10)],
        heightM: 26,
        minHeightM: 0,
        heightSource: 'measured',
        buildingType: 'office',
      },
    ],
    trees: [],
    parks: [],
    crossings: [],
    roads: [
      {
        id: 'r:main',
        name: 'Canyon Ave',
        highway: 'tertiary',
        coords: [p(0, 0), p(0, 200)],
        nodeIds: ['n:1', 'n:2'],
        widthM: 8,
        offsetM: 5.5,
        isExplicitSidewalk: false,
        isExplicitCycleway: false,
        isCrossing: false,
        isSteps: false,
        isCovered: false,
        isTunnel: false,
        sidewalkTag: 'both',
        oneway: 'no',
        onewayBicycle: false,
        cyclewayLeft: false,
        cyclewayRight: false,
        walkAllowed: true,
        bikeAllowed: true,
      },
    ],
    stats: {
      buildingCount: 2,
      measuredHeightPct: 100,
      levelsHeightPct: 0,
      heuristicHeightPct: 0,
      treeCount: 0,
      treeRowCount: 0,
      woodCount: 0,
      roadCount: 1,
      explicitSidewalkCount: 0,
      explicitCyclewayCount: 0,
    },
  };
}

const dummyThermal = {
  feelsLikeSunC: 36,
  feelsLikeBuildingShadeC: 30,
  feelsLikeTreeShadeC: 28,
  maxCoolingC: 8,
  uvAtTime: 9,
};

describe('Dual-edge graph & shade-aware A* router', () => {
  it('picks the shaded West sidewalk in late afternoon when the West building shades x=-5.5m', () => {
    const ds = makeSyntheticCanyon();
    const graph = buildDualEdgeGraph(ds);
    const obstacles = precomputeObstacles(ds);

    // 4:30 PM EDT July 15 -> sun in the West casting shadows East from West building (-28..-10 -> ~+18m!)
    const afternoon = buildCityDate('2026-07-15', 16 * 60 + 30, -240);
    // Use a 10m tall West building? With 22m tall at ~30 deg alt, shadow reaches ~28m East covering both sides.
    // Let's tweak to 10m height so West sidewalk (-5.5m) is shaded and East sidewalk (+5.5m) is SUNNY!
    const tunedObs = precomputeObstacles({
      ...ds,
      buildings: [
        { ...ds.buildings[0], heightM: 10 },
      ],
    });
    const { index } = buildShadowIndex(tunedObs, afternoon, 0);

    const leftEdge = graph.edges.get('r:main:s0:L:f')!;
    const rightEdge = graph.edges.get('r:main:s0:R:f')!;
    const lShade = evaluateEdgeShade(leftEdge, index);
    const rShade = evaluateEdgeShade(rightEdge, index);

    // Sanity check our canyon geometry created clear left-vs-right contrast
    expect(lShade.shadedFrac).toBeGreaterThan(0.8);
    expect(rShade.shadedFrac).toBeLessThan(0.2);

    const prefs: ShadePreferences = {
      mode: 'walk',
      shadePriority: 1.0,
      sidePreference: 'auto',
      shadeSource: 'all',
      dynamicArrivalTime: false,
    };

    const startPt = toLngLat([5.5, 0], ds.origin); // Start on sunny East side
    const endPt = toLngLat([5.5, 200], ds.origin); // End on sunny East side
    const res = computeRouteOptions(graph, startPt, endPt, prefs, {
      shadowIndices: [{ offsetSec: 0, index }],
      edgeShadeCache: new Map(),
      thermal: dummyThermal,
      originName: 'South',
      destName: 'North',
    });

    const coolest = res.routes.find((r) => r.id === 'coolest')!;
    expect(coolest).toBeDefined();
    expect(coolest.edgeIds.some((id) => id.includes(':L:'))).toBe(true);
    expect(coolest.metrics.shadePct).toBeGreaterThan(70);

    // Keep unused variable check happy
    expect(obstacles.buildings.length).toBe(2);
  });

  it('guarantees strictly admissible edge costs (>= baseTimeSec) for all weights', () => {
    const ds = makeSyntheticCanyon();
    const graph = buildDualEdgeGraph(ds);
    const obs = precomputeObstacles(ds);
    const { index } = buildShadowIndex(obs, buildCityDate('2026-07-15', 13 * 60, -240), 0);
    const edge = graph.edges.get('r:main:s0:L:f')!;
    const ev = evaluateEdgeShade(edge, index);

    for (const mode of ['walk', 'bike'] as const) {
      const baseTime = edge.lengthM / (mode === 'bike' ? 4.5 : 1.35);
      for (const wShade of [0, 0.25, 0.5, 0.9, 1.0]) {
        const cost = computeEdgeCostSec(edge, ev, index.sun.solarFactor, wShade, {
          mode,
          shadePriority: wShade,
          sidePreference: 'auto',
          shadeSource: 'trees',
          dynamicArrivalTime: false,
        });
        expect(cost).toBeGreaterThanOrEqual(baseTime - 1e-6);
      }
    }
  });

  it('enforces bike one-way compliance (blocks wrong-way travel)', () => {
    const ds = makeSyntheticCanyon();
    ds.roads[0].oneway = 'yes';
    ds.roads[0].onewayBicycle = true;

    const graph = buildDualEdgeGraph(ds);
    const fwdEdge = graph.edges.get('r:main:s0:L:f')!;
    const revEdge = graph.edges.get('r:main:s0:L:r')!;
    expect(fwdEdge.bikeAllowed).toBe(true);
    expect(revEdge.bikeAllowed).toBe(false);
    // Walking remains bidirectional
    expect(revEdge.walkAllowed).toBe(true);
  });

  it('prefers tree-lined avenue over equally shaded building-only avenue when Trees First is selected', () => {
    const origin: LngLat = [-73.9832, 40.7536];
    const p = (e: number, n: number): LngLat => toLngLat([e, n], origin);

    const ds: CityDataset = {
      id: 'tree-vs-bldg',
      name: 'Tree vs Bldg',
      bbox: [40.751, -73.986, 40.757, -73.980],
      origin,
      buildings: [
        // Covers West Ave (x = -40) with building shade
        {
          id: 'b:canyon',
          polygon: [p(-60, 0), p(-35, 0), p(-35, 160), p(-60, 160), p(-60, 0)],
          heightM: 40,
          minHeightM: 0,
          heightSource: 'measured',
          buildingType: 'office',
        },
      ],
      trees: [
        // Covers East Ave (x = +40) with tree canopy shade
        {
          id: 't:avenue',
          kind: 'tree_row',
          coords: [p(40, 0), p(40, 160)],
          crownRadiusM: 12,
          heightM: 12,
          trunkHeightM: 2.5,
          transmittance: 0.15,
          heightSource: 'measured',
        },
      ],
      parks: [],
      crossings: [],
      roads: [
        {
          id: 'r:bldg-ave',
          name: 'Concrete Ave',
          highway: 'tertiary',
          coords: [p(-40, 0), p(-40, 160)],
          nodeIds: ['n:bw0', 'n:bw1'],
          widthM: 6,
          offsetM: 3.5,
          isExplicitSidewalk: false,
          isExplicitCycleway: false,
          isCrossing: false,
          isSteps: false,
          isCovered: false,
          isTunnel: false,
          sidewalkTag: 'both',
          oneway: 'no',
          onewayBicycle: false,
          cyclewayLeft: false,
          cyclewayRight: false,
          walkAllowed: true,
          bikeAllowed: true,
        },
        {
          id: 'r:tree-ave',
          name: 'Tree Canopy Ave',
          highway: 'tertiary',
          coords: [p(40, 0), p(40, 160)],
          nodeIds: ['n:te0', 'n:te1'],
          widthM: 6,
          offsetM: 3.5,
          isExplicitSidewalk: false,
          isExplicitCycleway: false,
          isCrossing: false,
          isSteps: false,
          isCovered: false,
          isTunnel: false,
          sidewalkTag: 'both',
          oneway: 'no',
          onewayBicycle: false,
          cyclewayLeft: false,
          cyclewayRight: false,
          walkAllowed: true,
          bikeAllowed: true,
        },
        {
          id: 'r:south',
          name: 'South St',
          highway: 'tertiary',
          coords: [p(-40, 0), p(0, 0), p(40, 0)],
          nodeIds: ['n:bw0', 'n:s0', 'n:te0'],
          widthM: 6,
          offsetM: 3.5,
          isExplicitSidewalk: false,
          isExplicitCycleway: false,
          isCrossing: false,
          isSteps: false,
          isCovered: false,
          isTunnel: false,
          sidewalkTag: 'both',
          oneway: 'no',
          onewayBicycle: false,
          cyclewayLeft: false,
          cyclewayRight: false,
          walkAllowed: true,
          bikeAllowed: true,
        },
        {
          id: 'r:north',
          name: 'North St',
          highway: 'tertiary',
          coords: [p(-40, 160), p(0, 160), p(40, 160)],
          nodeIds: ['n:bw1', 'n:n0', 'n:te1'],
          widthM: 6,
          offsetM: 3.5,
          isExplicitSidewalk: false,
          isExplicitCycleway: false,
          isCrossing: false,
          isSteps: false,
          isCovered: false,
          isTunnel: false,
          sidewalkTag: 'both',
          oneway: 'no',
          onewayBicycle: false,
          cyclewayLeft: false,
          cyclewayRight: false,
          walkAllowed: true,
          bikeAllowed: true,
        },
      ],
      stats: {
        buildingCount: 1,
        measuredHeightPct: 100,
        levelsHeightPct: 0,
        heuristicHeightPct: 0,
        treeCount: 0,
        treeRowCount: 1,
        woodCount: 0,
        roadCount: 4,
        explicitSidewalkCount: 0,
        explicitCyclewayCount: 0,
      },
    };

    const graph = buildDualEdgeGraph(ds);
    const obs = precomputeObstacles(ds);
    const { index } = buildShadowIndex(obs, buildCityDate('2026-07-15', 14 * 60, -240), 0);

    const res = computeRouteOptions(
      graph,
      p(0, 0),
      p(0, 160),
      {
        mode: 'walk',
        shadePriority: 1.0,
        sidePreference: 'auto',
        shadeSource: 'trees',
        dynamicArrivalTime: false,
      },
      {
        shadowIndices: [{ offsetSec: 0, index }],
        edgeShadeCache: new Map(),
        thermal: dummyThermal,
        originName: 'S',
        destName: 'N',
      }
    );
    const coolest = res.routes.find((r) => r.id === 'coolest')!;
    expect(coolest.edgeIds.some((id) => id.startsWith('r:tree-ave'))).toBe(true);
    expect(coolest.metrics.treeShadePct).toBeGreaterThan(40);
  });

  it('preserves intermediate turn vertices in colored segments (never draws diagonal cross-block chords)', () => {
    const origin: LngLat = [-73.9832, 40.7536];
    const p = (e: number, n: number): LngLat => toLngLat([e, n], origin);
    const ds: CityDataset = {
      id: 'l-turn',
      name: 'L Turn',
      bbox: [40.751, -73.986, 40.757, -73.980],
      origin,
      buildings: [],
      trees: [],
      parks: [],
      crossings: [],
      roads: [
        {
          id: 'r:south',
          name: 'South St',
          highway: 'residential',
          coords: [p(0, 0), p(100, 0)],
          nodeIds: ['n:0', 'n:1'],
          widthM: 6,
          offsetM: 3.5,
          isExplicitSidewalk: false,
          isExplicitCycleway: false,
          isCrossing: false,
          isSteps: false,
          isCovered: false,
          isTunnel: false,
          sidewalkTag: 'both',
          oneway: 'no',
          onewayBicycle: false,
          cyclewayLeft: false,
          cyclewayRight: false,
          walkAllowed: true,
          bikeAllowed: true,
        },
        {
          id: 'r:east',
          name: 'East Ave',
          highway: 'residential',
          coords: [p(100, 0), p(100, 100)],
          nodeIds: ['n:1', 'n:2'],
          widthM: 6,
          offsetM: 3.5,
          isExplicitSidewalk: false,
          isExplicitCycleway: false,
          isCrossing: false,
          isSteps: false,
          isCovered: false,
          isTunnel: false,
          sidewalkTag: 'both',
          oneway: 'no',
          onewayBicycle: false,
          cyclewayLeft: false,
          cyclewayRight: false,
          walkAllowed: true,
          bikeAllowed: true,
        },
      ],
      stats: {
        buildingCount: 0,
        measuredHeightPct: 0,
        levelsHeightPct: 0,
        heuristicHeightPct: 0,
        treeCount: 0,
        treeRowCount: 0,
        woodCount: 0,
        roadCount: 2,
        explicitSidewalkCount: 0,
        explicitCyclewayCount: 0,
      },
    };
    const g = buildDualEdgeGraph(ds);
    const obs = precomputeObstacles(ds);
    const { index } = buildShadowIndex(obs, buildCityDate('2026-07-15', 14 * 60, -240), 0);
    const res = computeRouteOptions(
      g,
      p(0, 0),
      p(100, 100),
      { mode: 'walk', shadePriority: 0.9, sidePreference: 'auto', shadeSource: 'all', dynamicArrivalTime: false },
      { shadowIndices: [{ offsetSec: 0, index }], edgeShadeCache: new Map(), thermal: dummyThermal, originName: 'A', destName: 'B' }
    );
    const r = res.routes[0];
    const totalPts = r.segments.reduce((acc, s) => acc + s.coords.length, 0);
    // An L-shaped 200m route sampled at ~6m must preserve > 20 vertices (NEVER collapse to 2!)
    expect(totalPts).toBeGreaterThan(20);
  });
});
