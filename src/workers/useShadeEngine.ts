import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CityDataset,
  LngLat,
  RouteOption,
  ShadePreferences,
  ShadowRenderData,
  StreetSideComparison,
  ThermalSummary,
} from '@/types/geo';
import type { WorkerResponse } from '@/workers/shadeEngine.worker';

export interface EngineState {
  ready: boolean;
  graphStats: { nodeCount: number; edgeCount: number; pairGroupCount: number } | null;
  renderData: ShadowRenderData | null;
  ribbons: GeoJSON.FeatureCollection<GeoJSON.LineString> | null;
  routes: RouteOption[];
  isRouting: boolean;
  isUpdatingTime: boolean;
  lastComputeMs: number;
  inspectedStreet: StreetSideComparison | null;
  error: string | null;
}

export function useShadeEngine() {
  const workerRef = useRef<Worker | null>(null);
  const nextIdRef = useRef(1);
  const latestTimeReqRef = useRef(0);
  const latestRouteReqRef = useRef(0);

  const [state, setState] = useState<EngineState>({
    ready: false,
    graphStats: null,
    renderData: null,
    ribbons: null,
    routes: [],
    isRouting: false,
    isUpdatingTime: false,
    lastComputeMs: 0,
    inspectedStreet: null,
    error: null,
  });

  useEffect(() => {
    const worker = new Worker(new URL('./shadeEngine.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg.type === 'DATASET_READY') {
        setState((prev) => ({
          ...prev,
          ready: true,
          graphStats: {
            nodeCount: msg.nodeCount,
            edgeCount: msg.edgeCount,
            pairGroupCount: msg.pairGroupCount,
          },
          error: null,
        }));
      } else if (msg.type === 'TIME_UPDATED') {
        if (msg.requestId < latestTimeReqRef.current) return;
        setState((prev) => ({
          ...prev,
          renderData: msg.renderData,
          ribbons: msg.ribbons ?? prev.ribbons,
          isUpdatingTime: false,
          lastComputeMs: msg.computeMs,
        }));
      } else if (msg.type === 'ROUTES_COMPUTED') {
        if (msg.requestId < latestRouteReqRef.current) return;
        setState((prev) => ({
          ...prev,
          routes: msg.routes,
          isRouting: false,
          lastComputeMs: msg.computeMs,
        }));
      } else if (msg.type === 'STREET_INSPECTED') {
        setState((prev) => ({
          ...prev,
          inspectedStreet: msg.comparison,
        }));
      } else if (msg.type === 'ERROR') {
        setState((prev) => ({
          ...prev,
          isRouting: false,
          isUpdatingTime: false,
          error: msg.message,
        }));
      }
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  const initDataset = useCallback((dataset: CityDataset) => {
    if (!workerRef.current) return;
    const requestId = nextIdRef.current++;
    setState((prev) => ({ ...prev, ready: false, routes: [], inspectedStreet: null, error: null }));
    workerRef.current.postMessage({ type: 'INIT_DATASET', requestId, dataset });
  }, []);

  const updateTime = useCallback((dateIso: string, cloudCoverPct: number, includeRibbons = true) => {
    if (!workerRef.current) return;
    const requestId = nextIdRef.current++;
    latestTimeReqRef.current = requestId;
    setState((prev) => ({ ...prev, isUpdatingTime: true }));
    workerRef.current.postMessage({
      type: 'UPDATE_TIME',
      requestId,
      dateIso,
      cloudCoverPct,
      includeRibbons,
    });
  }, []);

  const computeRoutes = useCallback(
    (params: {
      origin: LngLat;
      dest: LngLat;
      originName: string;
      destName: string;
      prefs: ShadePreferences;
      dateIso: string;
      cloudCoverPct: number;
      thermal: ThermalSummary;
    }) => {
      if (!workerRef.current) return;
      const requestId = nextIdRef.current++;
      latestRouteReqRef.current = requestId;
      setState((prev) => ({ ...prev, isRouting: true }));
      workerRef.current.postMessage({ type: 'COMPUTE_ROUTES', requestId, ...params });
    },
    []
  );

  const inspectStreet = useCallback(
    (params: {
      coord?: LngLat;
      pairGroupKey?: string;
      dateIso: string;
      dateStr: string;
      utcOffsetMinutes: number;
      cloudCoverPct: number;
      thermal: ThermalSummary;
    }) => {
      if (!workerRef.current) return;
      const requestId = nextIdRef.current++;
      workerRef.current.postMessage({ type: 'INSPECT_STREET', requestId, ...params });
    },
    []
  );

  const clearInspectedStreet = useCallback(() => {
    setState((prev) => ({ ...prev, inspectedStreet: null }));
  }, []);

  const clearRoutes = useCallback(() => {
    setState((prev) => ({ ...prev, routes: [] }));
  }, []);

  return {
    ...state,
    initDataset,
    updateTime,
    computeRoutes,
    inspectStreet,
    clearInspectedStreet,
    clearRoutes,
  };
}
