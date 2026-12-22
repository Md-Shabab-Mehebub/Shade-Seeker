import type {
  CityDataset,
  LngLat,
  RouteOption,
  ShadePreferences,
  ShadowRenderData,
  StreetSideComparison,
  ThermalSummary,
} from '@/types/geo';
import {
  buildShadowIndex,
  buildShadowRenderData,
  buildStaticRenderGeoJson,
  precomputeObstacles,
  type PrecomputedObstacles,
  type ShadowSpatialIndex,
} from '@/core/shadowEngine';
import {
  buildDualEdgeGraph,
  findNearestPairGroup,
  type RoutingGraph,
} from '@/core/graphBuilder';
import { computeRouteOptions } from '@/core/router';
import { buildShadeRibbonsGeoJson, compareStreetSides } from '@/core/sideComparator';

export type WorkerRequest =
  | { type: 'INIT_DATASET'; requestId: number; dataset: CityDataset }
  | {
      type: 'UPDATE_TIME';
      requestId: number;
      dateIso: string;
      cloudCoverPct: number;
      includeRibbons: boolean;
    }
  | {
      type: 'COMPUTE_ROUTES';
      requestId: number;
      origin: LngLat;
      dest: LngLat;
      originName: string;
      destName: string;
      prefs: ShadePreferences;
      dateIso: string;
      cloudCoverPct: number;
      thermal: ThermalSummary;
    }
  | {
      type: 'INSPECT_STREET';
      requestId: number;
      coord?: LngLat;
      pairGroupKey?: string;
      dateIso: string;
      dateStr: string;
      utcOffsetMinutes: number;
      cloudCoverPct: number;
      thermal: ThermalSummary;
    };

export type WorkerResponse =
  | {
      type: 'DATASET_READY';
      requestId: number;
      nodeCount: number;
      edgeCount: number;
      pairGroupCount: number;
      staticLayers: ReturnType<typeof buildStaticRenderGeoJson>;
    }
  | {
      type: 'TIME_UPDATED';
      requestId: number;
      renderData: ShadowRenderData;
      ribbons?: GeoJSON.FeatureCollection<GeoJSON.LineString>;
      computeMs: number;
    }
  | {
      type: 'ROUTES_COMPUTED';
      requestId: number;
      routes: RouteOption[];
      startNode: LngLat | null;
      endNode: LngLat | null;
      computeMs: number;
    }
  | {
      type: 'STREET_INSPECTED';
      requestId: number;
      comparison: StreetSideComparison | null;
    }
  | { type: 'ERROR'; requestId: number; message: string };

let obstacles: PrecomputedObstacles | null = null;
let staticLayers: ReturnType<typeof buildStaticRenderGeoJson> | null = null;
let graph: RoutingGraph | null = null;
let lastIndexKey = '';
let lastIndex: ShadowSpatialIndex | null = null;

function getOrBuildIndex(dateIso: string, cloudCoverPct: number): ShadowSpatialIndex {
  if (!obstacles) throw new Error('Dataset not initialized');
  const key = `${dateIso}|${Math.round(cloudCoverPct)}`;
  if (lastIndex && lastIndexKey === key) return lastIndex;
  const { index } = buildShadowIndex(obstacles, new Date(dateIso), cloudCoverPct);
  lastIndexKey = key;
  lastIndex = index;
  return index;
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'INIT_DATASET') {
      obstacles = precomputeObstacles(msg.dataset);
      staticLayers = buildStaticRenderGeoJson(obstacles);
      graph = buildDualEdgeGraph(msg.dataset);
      lastIndex = null;
      lastIndexKey = '';

      const resp: WorkerResponse = {
        type: 'DATASET_READY',
        requestId: msg.requestId,
        nodeCount: graph.nodes.size,
        edgeCount: graph.edges.size,
        pairGroupCount: graph.pairGroups.size,
        staticLayers,
      };
      self.postMessage(resp);
      return;
    }

    if (!obstacles || !staticLayers || !graph) {
      throw new Error('Shade engine dataset is not loaded yet');
    }

    if (msg.type === 'UPDATE_TIME') {
      const t0 = performance.now();
      const { renderData, index } = buildShadowRenderData(
        obstacles,
        staticLayers,
        new Date(msg.dateIso),
        msg.cloudCoverPct
      );
      lastIndex = index;
      lastIndexKey = `${msg.dateIso}|${Math.round(msg.cloudCoverPct)}`;

      const ribbons = msg.includeRibbons ? buildShadeRibbonsGeoJson(graph, index) : undefined;
      const resp: WorkerResponse = {
        type: 'TIME_UPDATED',
        requestId: msg.requestId,
        renderData,
        ribbons,
        computeMs: Math.round(performance.now() - t0),
      };
      self.postMessage(resp);
      return;
    }

    if (msg.type === 'COMPUTE_ROUTES') {
      const t0 = performance.now();
      const baseMs = Date.parse(msg.dateIso);
      const baseIndex = getOrBuildIndex(msg.dateIso, msg.cloudCoverPct);
      const shadowIndices: Array<{ offsetSec: number; index: ShadowSpatialIndex }> = [
        { offsetSec: 0, index: baseIndex },
      ];

      if (msg.prefs.dynamicArrivalTime && !baseIndex.sun.isNight) {
        // Sample sun progression every 12 minutes up to 36 minutes ahead
        for (const mins of [12, 24, 36]) {
          const dt = new Date(baseMs + mins * 60_000);
          const { index } = buildShadowIndex(obstacles, dt, msg.cloudCoverPct);
          shadowIndices.push({ offsetSec: mins * 60, index });
        }
      }

      const result = computeRouteOptions(graph, msg.origin, msg.dest, msg.prefs, {
        shadowIndices,
        edgeShadeCache: new Map(),
        thermal: msg.thermal,
        originName: msg.originName,
        destName: msg.destName,
      });

      const resp: WorkerResponse = {
        type: 'ROUTES_COMPUTED',
        requestId: msg.requestId,
        routes: result.routes,
        startNode: result.startNode,
        endNode: result.endNode,
        computeMs: Math.round(performance.now() - t0),
      };
      self.postMessage(resp);
      return;
    }

    if (msg.type === 'INSPECT_STREET') {
      let key = msg.pairGroupKey;
      if (!key && msg.coord) {
        const hit = findNearestPairGroup(graph, msg.coord);
        key = hit?.pairGroupKey;
      }
      const comparison = key
        ? compareStreetSides(
            graph,
            obstacles,
            key,
            new Date(msg.dateIso),
            msg.dateStr,
            msg.utcOffsetMinutes,
            msg.cloudCoverPct,
            msg.thermal
          )
        : null;
      const resp: WorkerResponse = {
        type: 'STREET_INSPECTED',
        requestId: msg.requestId,
        comparison,
      };
      self.postMessage(resp);
    }
  } catch (err) {
    const resp: WorkerResponse = {
      type: 'ERROR',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
