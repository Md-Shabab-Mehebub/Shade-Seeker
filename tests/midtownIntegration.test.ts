import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { RawOverpassPayload } from '@/types/geo';
import { parseOverpassToDataset } from '@/data/osmParser';
import { buildDualEdgeGraph } from '@/core/graphBuilder';
import { buildShadowIndex, precomputeObstacles } from '@/core/shadowEngine';
import { computeRouteOptions } from '@/core/router';
import { buildCityDate, getSunState } from '@/core/solar';
import { computeThermalSummary, getSeasonalFallbackWeather } from '@/core/thermal';
import { compareStreetSides } from '@/core/sideComparator';

describe('Real Midtown Manhattan OSM snapshot integration', () => {
  it('parses Midtown NYC, builds dual-edge graph, routes Walk & Bike with shade stats, and compares road sides', () => {
    const filePath = path.resolve('public/data/demo-midtown-nyc.json');
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as RawOverpassPayload;
    const ds = parseOverpassToDataset(raw, 'midtown-nyc', 'Midtown Manhattan');

    expect(ds.stats.buildingCount).toBeGreaterThan(800);
    expect(ds.stats.treeCount).toBeGreaterThan(300);
    expect(ds.stats.roadCount).toBeGreaterThan(1000);

    const t0 = performance.now();
    const graph = buildDualEdgeGraph(ds);
    const graphMs = Math.round(performance.now() - t0);
    const obs = precomputeObstacles(ds);

    const dt = buildCityDate('2026-07-15', 14 * 60 + 30, -240);
    const t1 = performance.now();
    const { index } = buildShadowIndex(obs, dt, 15);
    const shadowMs = Math.round(performance.now() - t1);

    const sun = getSunState(dt, ds.origin[1], ds.origin[0], 15);
    const thermal = computeThermalSummary(getSeasonalFallbackWeather(ds.origin[1], sun), sun);

    const from: [number, number] = [-73.9881, 40.7495]; // Herald Sq
    const to: [number, number] = [-73.9773, 40.7527]; // Grand Central

    const t2 = performance.now();
    const walkRes = computeRouteOptions(
      graph,
      from,
      to,
      {
        mode: 'walk',
        shadePriority: 0.95,
        sidePreference: 'auto',
        shadeSource: 'all',
        dynamicArrivalTime: false,
      },
      {
        shadowIndices: [{ offsetSec: 0, index }],
        edgeShadeCache: new Map(),
        thermal,
        originName: 'Herald Square',
        destName: 'Grand Central',
      }
    );
    const routeMs = Math.round(performance.now() - t2);

    const bikeRes = computeRouteOptions(
      graph,
      from,
      to,
      {
        mode: 'bike',
        shadePriority: 0.95,
        sidePreference: 'auto',
        shadeSource: 'all',
        dynamicArrivalTime: false,
      },
      {
        shadowIndices: [{ offsetSec: 0, index }],
        edgeShadeCache: new Map(),
        thermal,
        originName: 'Herald Square',
        destName: 'Grand Central',
      }
    );

    const firstKey = Array.from(graph.pairGroups.keys())[0];
    const sideCmp = compareStreetSides(graph, obs, firstKey, dt, '2026-07-15', -240, 15, thermal);

    console.log(
      `MIDTOWN BENCH | nodes=${graph.nodes.size} edges=${graph.edges.size} pairs=${graph.pairGroups.size} | graph=${graphMs}ms shadow=${shadowMs}ms route=${routeMs}ms`
    );
    console.log(
      'WALK ROUTES:',
      walkRes.routes.map((r) => `${r.id}: ${Math.round(r.metrics.distanceM)}m ${r.metrics.shadePct}% shade (tree ${r.metrics.treeShadePct}%, bldg ${r.metrics.buildingShadePct}%)`)
    );
    console.log(
      'BIKE ROUTES:',
      bikeRes.routes.map((r) => `${r.id}: ${Math.round(r.metrics.distanceM)}m ${r.metrics.shadePct}% shade`)
    );
    console.log(
      `SIDE INSPECT (${sideCmp?.roadName}): L=${sideCmp?.current.leftShadePct}% (${sideCmp?.leftCompassLabel}) vs R=${sideCmp?.current.rightShadePct}% (${sideCmp?.rightCompassLabel})`
    );

    expect(walkRes.routes.length).toBeGreaterThan(0);
    expect(bikeRes.routes.length).toBeGreaterThan(0);
    expect(walkRes.routes[0].instructions.length).toBeGreaterThan(2);
    expect(sideCmp).not.toBeNull();
    expect(sideCmp!.hourly.length).toBe(15);
  });
});
