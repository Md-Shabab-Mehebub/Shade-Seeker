import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CityDataset,
  CityPreset,
  LngLat,
  MapStyleId,
  ParkingSpot,
  RouteInstruction,
  RouteOption,
  ShadeKind,
  ShadePreferences,
  UnitSystem,
  WeatherConditions,
} from '@/types/geo';
import { bboxContains, bboxForPoints, haversineMeters } from '@/core/geoMath';
import { findShadedParkingSpots } from '@/core/parkingFinder';
import { buildDualEdgeGraph } from '@/core/graphBuilder';
import { precomputeObstacles } from '@/core/shadowEngine';
import {
  approxUtcOffsetMinutesFromLng,
  buildCityDate,
  getCityLocalParts,
  getSunState,
  isSummerDemoDate,
} from '@/core/solar';
import { computeThermalSummary, getSeasonalFallbackWeather } from '@/core/thermal';
import { CITY_PRESETS, getCityUtcOffsetMinutes } from '@/data/presets';
import { fetchOsmDatasetForBBox, loadBundledMidtownSnapshot } from '@/data/overpassClient';
import { fetchOpenFreeMapDataset } from '@/data/openFreeMapLoader';
import { fetchCanopyGrid, renderCanopyToDataUrl } from '@/data/canopyLoader';
import { fetchLidarElevationGrid } from '@/data/lidarLoader';
import { reverseGeocode } from '@/data/geocoder';
import { fetchWeatherForTime } from '@/data/weatherClient';
import { useShadeEngine } from '@/workers/useShadeEngine';
import { MapView, type MapViewHandle } from '@/components/MapView';
import { DirectionsPanel } from '@/components/DirectionsPanel';
import { SunTimeControl } from '@/components/SunTimeControl';
import { WeatherHud } from '@/components/WeatherHud';
import { LayerControls } from '@/components/LayerControls';
import { StreetSideInspector } from '@/components/StreetSideInspector';
import { NavigationOverlay } from '@/components/NavigationOverlay';
import { ParkingPanel } from '@/components/ParkingPanel';

const DEFAULT_PRESET = CITY_PRESETS[0]; // Denton, TX

export const App: React.FC = () => {
  const mapRef = useRef<MapViewHandle | null>(null);
  const engine = useShadeEngine();

  const [activePreset, setActivePreset] = useState<CityPreset | null>(DEFAULT_PRESET);
  const [dataset, setDataset] = useState<CityDataset | null>(null);
  const [loadingLabel, setLoadingLabel] = useState<string | null>('Loading map...');
  const [routeError, setRouteError] = useState<string | null>(null);

  // Default to a peak summer afternoon so users immediately see dramatic tree & building shadows
  const initialDateStr = useMemo(() => isSummerDemoDate(DEFAULT_PRESET.center[1]), []);
  const [dateStr, setDateStr] = useState(initialDateStr);
  const [minutesFromMidnight, setMinutesFromMidnight] = useState(14 * 60 + 30); // 2:30 PM
  const [isSunPlaying, setIsSunPlaying] = useState(false);

  const [mapStyle, setMapStyle] = useState<MapStyleId>('liberty');
  const [is3D, setIs3D] = useState(true);
  const [showShadows, setShowShadows] = useState(true);
  const [showTrees, setShowTrees] = useState(true);
  const [showRibbons, setShowRibbons] = useState(true);
  const [units, setUnits] = useState<UnitSystem>('metric');
  const [panelCollapsed, setPanelCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 640
  );

  // Start with empty origin/destination; user can use GPS or search any address
  const [origin, setOrigin] = useState<LngLat | null>(null);
  const [originName, setOriginName] = useState('');
  const [dest, setDest] = useState<LngLat | null>(null);
  const [destName, setDestName] = useState('');
  const [isGpsLoading, setIsGpsLoading] = useState(false);

  const [prefs, setPrefs] = useState<ShadePreferences>({
    mode: 'walk',
    shadePriority: 0.9,
    sidePreference: 'auto',
    shadeSource: 'all',
    dynamicArrivalTime: false,
  });

  const [selectedRouteId, setSelectedRouteId] = useState<RouteOption['id']>('coolest');
  const [weather, setWeather] = useState<WeatherConditions | null>(null);
  const [biasCenter, setBiasCenter] = useState<LngLat>(DEFAULT_PRESET.center);
  const [isCanopyLoading, setIsCanopyLoading] = useState(false);
  const [isParkingOpen, setIsParkingOpen] = useState(false);
  const [parkingRadiusM, setParkingRadiusM] = useState(250);
  const [parkingDurationMin, setParkingDurationMin] = useState(120);
  const [selectedParkingId, setSelectedParkingId] = useState<string | null>(null);

  // Simulated navigation state
  const [navActive, setNavActive] = useState(false);
  const [navPlaying, setNavPlaying] = useState(false);
  const [navProgress, setNavProgress] = useState(0);
  const [navSpeed, setNavSpeed] = useState(1);
  const initialFitDoneRef = useRef(false);

  const activeCenter = dataset?.origin ?? activePreset?.center ?? DEFAULT_PRESET.center;
  const utcOffsetMinutes = useMemo(() => {
    const sampleDate = new Date();
    if (activePreset) return getCityUtcOffsetMinutes(activePreset.timezone, sampleDate);
    return approxUtcOffsetMinutesFromLng(activeCenter[0]);
  }, [activePreset, activeCenter]);

  const currentDate = useMemo(
    () => buildCityDate(dateStr, minutesFromMidnight, utcOffsetMinutes),
    [dateStr, minutesFromMidnight, utcOffsetMinutes]
  );

  const cloudCoverPct = weather?.cloudCoverPct ?? 15;

  const sunState = useMemo(
    () => getSunState(currentDate, activeCenter[1], activeCenter[0], cloudCoverPct),
    [currentDate, activeCenter, cloudCoverPct]
  );

  const thermal = useMemo(
    () => computeThermalSummary(weather ?? getSeasonalFallbackWeather(activeCenter[1], sunState), sunState),
    [weather, activeCenter, sunState]
  );

  const canopyRaster = useMemo(
    () => (dataset?.canopyGrid ? renderCanopyToDataUrl(dataset.canopyGrid) : null),
    [dataset?.canopyGrid]
  );

  const parkingSpots: ParkingSpot[] = useMemo(() => {
    if (!isParkingOpen || !dataset) return [];
    const target = dest ?? activeCenter;
    const graph = buildDualEdgeGraph(dataset);
    const obstacles = precomputeObstacles(dataset);
    return findShadedParkingSpots(graph, obstacles, target, currentDate, cloudCoverPct, {
      radiusM: parkingRadiusM,
      durationMin: parkingDurationMin,
      stepMin: 15,
      maxResults: 10,
    });
  }, [isParkingOpen, dataset, dest, activeCenter, currentDate, cloudCoverPct, parkingRadiusM, parkingDurationMin]);

  const treeDataStatus = useMemo<{ kind: 'loading' | 'satellite' | 'osm'; label: string }>(() => {
    if (isCanopyLoading) {
      return { kind: 'loading', label: 'Loading 1m satellite tree canopy...' };
    }
    if (dataset?.canopyGrid) {
      return {
        kind: 'satellite',
        label: `1m Satellite Canopy Active · ${dataset.canopyGrid.coveragePct}% tree cover`,
      };
    }
    const osmTrees =
      (dataset?.stats.treeCount ?? 0) +
      (dataset?.stats.treeRowCount ?? 0) +
      (dataset?.stats.woodCount ?? 0);
    return {
      kind: 'osm',
      label: osmTrees > 0 ? `OSM mapped trees only (${osmTrees})` : 'No tree canopy loaded',
    };
  }, [isCanopyLoading, dataset]);

  // 1. Load bundled Midtown NYC snapshot on first launch + enrich with 1m satellite canopy
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ds = await loadBundledMidtownSnapshot();
        if (cancelled) return;
        setDataset(ds);
        engine.initDataset(ds);
        setLoadingLabel(null);

        setIsCanopyLoading(true);
        const canopyGrid = await fetchCanopyGrid(ds.bbox);
        if (cancelled) return;
        setIsCanopyLoading(false);
        if (canopyGrid) {
          const enriched: CityDataset = {
            ...ds,
            canopyGrid,
            stats: {
              ...ds.stats,
              canopyPct: canopyGrid.coveragePct,
              canopySource: canopyGrid.source,
            },
          };
          setDataset(enriched);
          engine.initDataset(enriched);
        }
      } catch {
        if (!cancelled) {
          setLoadingLabel(null);
          setIsCanopyLoading(false);
          setRouteError('Could not load starter map data.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2. Fetch live / hourly Open-Meteo weather when city or date/hour changes
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const w = await fetchWeatherForTime(activeCenter[1], activeCenter[0], currentDate, sunState);
      if (!cancelled) setWeather(w);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCenter[0], activeCenter[1], dateStr, Math.floor(minutesFromMidnight / 60)]);

  const enrichAbortRef = useRef<AbortController | null>(null);

  // 3. Ensure live map/shadow data covers any Origin/Dest worldwide.
  // Fast path: OpenFreeMap CDN vector tiles (~250ms, zero rate limits, real buildings/heights/woods/roads).
  // Background enrichment: silently attempt Overpass API for individual street trees & explicit sidewalks.
  const ensureDatasetCovers = useCallback(
    async (pts: LngLat[], label?: string): Promise<boolean> => {
      if (dataset && pts.every((p) => bboxContains(dataset.bbox, p))) {
        const canopyCoversAll =
          dataset.canopyGrid && pts.every((p) => bboxContains(dataset.canopyGrid!.bbox, p));
        if (!canopyCoversAll && !isCanopyLoading) {
          const fullBbox = bboxForPoints(pts, pts.length === 1 ? 520 : 420);
          setIsCanopyLoading(true);
          fetchCanopyGrid(fullBbox)
            .then((canopyGrid) => {
              setIsCanopyLoading(false);
              if (!canopyGrid) return;
              setDataset((prev) => {
                if (!prev) return prev;
                const enriched: CityDataset = {
                  ...prev,
                  canopyGrid,
                  stats: {
                    ...prev.stats,
                    canopyPct: canopyGrid.coveragePct,
                    canopySource: canopyGrid.source,
                  },
                };
                engine.initDataset(enriched);
                return enriched;
              });
            })
            .catch(() => setIsCanopyLoading(false));
        }
        return true;
      }
      if (pts.length >= 2) {
        const d = haversineMeters(pts[0], pts[1]);
        if (d > 6000) {
          setRouteError(
            `Trip distance is ${(d / 1000).toFixed(1)} km. Live shadow routing supports walking/biking corridors up to 6 km.`
          );
          engine.clearRoutes();
          return false;
        }
      }
      enrichAbortRef.current?.abort();
      const bbox = bboxForPoints(pts, pts.length === 1 ? 520 : 380);
      setLoadingLabel('Loading buildings, trees & roads...');
      setRouteError(null);
      engine.clearRoutes();
      try {
        const ofmDs = await fetchOpenFreeMapDataset(bbox, { label: label ?? 'Selected Area' });
        if (ofmDs.roads.length === 0) {
          throw new Error('No routable roads found in this area');
        }
        setDataset(ofmDs);
        engine.initDataset(ofmDs);
        setLoadingLabel(null);
        setIsCanopyLoading(true);

        // Enrich with real Meta/WRI 1m global satellite canopy height + USGS 3DEP LiDAR elevation!
        const enrichController = new AbortController();
        enrichAbortRef.current = enrichController;
        Promise.all([fetchCanopyGrid(bbox), fetchLidarElevationGrid(bbox)])
          .then(([canopyGrid, elevationGrid]) => {
            if (enrichController.signal.aborted) return;
            setIsCanopyLoading(false);
            if (!canopyGrid && !elevationGrid) return;
            const enriched: CityDataset = {
              ...ofmDs,
              canopyGrid: canopyGrid ?? ofmDs.canopyGrid,
              elevationGrid: elevationGrid ?? ofmDs.elevationGrid,
              stats: {
                ...ofmDs.stats,
                canopyPct: canopyGrid?.coveragePct ?? ofmDs.stats.canopyPct,
                canopySource: canopyGrid?.source ?? ofmDs.stats.canopySource,
              },
            };
            setDataset(enriched);
            engine.initDataset(enriched);
          })
          .catch(() => {
            if (!enrichController.signal.aborted) setIsCanopyLoading(false);
          });

        return true;
      } catch (err) {
        // Fallback: try Overpass directly if tile CDN failed
        try {
          const richDs = await fetchOsmDatasetForBBox(bbox, {
            label: label ?? 'Selected Area',
            onStatus: (m) => setLoadingLabel(m),
          });
          setDataset(richDs);
          engine.initDataset(richDs);
          setLoadingLabel(null);
          return true;
        } catch {
          setLoadingLabel(null);
          setRouteError(
            err instanceof Error
              ? `Could not load street & building data for this area (${err.message}).`
              : 'Failed to load map data for this area.'
          );
          return false;
        }
      }
    },
    [dataset, engine]
  );

  // 4. Push sun time updates to Web Worker whenever time or cloud cover changes
  useEffect(() => {
    if (!engine.ready) return;
    engine.updateTime(currentDate.toISOString(), cloudCoverPct, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine.ready, currentDate.getTime(), Math.round(cloudCoverPct / 5)]);

  // 5. Recompute shaded routes when endpoints, mode, prefs, or sun time change
  useEffect(() => {
    if (!engine.ready || !origin || !dest || !dataset) return;
    if (!bboxContains(dataset.bbox, origin) || !bboxContains(dataset.bbox, dest)) return;

    const timer = setTimeout(() => {
      engine.computeRoutes({
        origin,
        dest,
        originName: originName || 'Start',
        destName: destName || 'Destination',
        prefs,
        dateIso: currentDate.toISOString(),
        cloudCoverPct,
        thermal,
      });
    }, 90);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    engine.ready,
    dataset?.id,
    origin?.[0],
    origin?.[1],
    dest?.[0],
    dest?.[1],
    originName,
    destName,
    prefs.mode,
    prefs.shadePriority,
    prefs.sidePreference,
    prefs.shadeSource,
    prefs.dynamicArrivalTime,
    currentDate.getTime(),
  ]);

  // Keep selectedRouteId valid if route count shrinks (e.g. identical at night)
  useEffect(() => {
    if (engine.routes.length > 0 && !engine.routes.some((r) => r.id === selectedRouteId)) {
      setSelectedRouteId(engine.routes[0].id);
    }
    if (!initialFitDoneRef.current && engine.routes.length > 0 && engine.routes[0].coords.length >= 2) {
      initialFitDoneRef.current = true;
      mapRef.current?.fitBounds(engine.routes[0].coords);
    }
  }, [engine.routes, selectedRouteId]);

  // Refresh inspected street card if time scrubs
  useEffect(() => {
    if (!engine.inspectedStreet || !engine.ready) return;
    engine.inspectStreet({
      pairGroupKey: engine.inspectedStreet.pairGroupKey,
      dateIso: currentDate.toISOString(),
      dateStr,
      utcOffsetMinutes,
      cloudCoverPct,
      thermal,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDate.getTime()]);

  // Solar sweep animation timer
  useEffect(() => {
    if (!isSunPlaying) return;
    const id = window.setInterval(() => {
      setMinutesFromMidnight((m) => (m + 15 > 1290 ? 300 : m + 15));
    }, 320);
    return () => window.clearInterval(id);
  }, [isSunPlaying]);

  // Navigation playback simulation
  const selectedRoute = useMemo(
    () => engine.routes.find((r) => r.id === selectedRouteId) ?? engine.routes[0] ?? null,
    [engine.routes, selectedRouteId]
  );

  useEffect(() => {
    if (!navActive || !navPlaying || !selectedRoute) return;
    const stepPerTick = (0.008 * navSpeed);
    const id = window.setInterval(() => {
      setNavProgress((p) => {
        if (p + stepPerTick >= 1) {
          setNavPlaying(false);
          return 1;
        }
        return p + stepPerTick;
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [navActive, navPlaying, navSpeed, selectedRoute]);

  const navState = useMemo<{
    coord: LngLat | null;
    shade: ShadeKind;
    instruction: RouteInstruction | null;
  }>(() => {
    if (!navActive || !selectedRoute || selectedRoute.coords.length < 2) {
      return { coord: null, shade: 'sun', instruction: null };
    }
    const coords = selectedRoute.coords;
    const idxFloat = navProgress * (coords.length - 1);
    const idx = Math.min(coords.length - 2, Math.floor(idxFloat));
    const frac = idxFloat - idx;
    const coord: LngLat = [
      coords[idx][0] + (coords[idx + 1][0] - coords[idx][0]) * frac,
      coords[idx][1] + (coords[idx + 1][1] - coords[idx][1]) * frac,
    ];

    // Pick approximate segment shade
    const segIdx = Math.min(
      selectedRoute.segments.length - 1,
      Math.floor(navProgress * selectedRoute.segments.length)
    );
    const shade: ShadeKind = selectedRoute.segments[segIdx]?.shade ?? 'sun';

    const instIdx = Math.min(
      selectedRoute.instructions.length - 1,
      Math.floor(navProgress * selectedRoute.instructions.length)
    );
    return {
      coord,
      shade,
      instruction: selectedRoute.instructions[instIdx] ?? null,
    };
  }, [navActive, selectedRoute, navProgress]);

  const handleSelectPreset = async (preset: CityPreset) => {
    setActivePreset(preset);
    setNavActive(false);
    setRouteError(null);
    engine.clearInspectedStreet();
    mapRef.current?.flyTo(preset.center, preset.zoom, preset.pitch, preset.bearing);
    setBiasCenter(preset.center);

    const trip = preset.demoTrips[0];
    if (trip) {
      setOrigin(trip.from);
      setOriginName(trip.fromName);
      setDest(trip.to);
      setDestName(trip.toName);
    }

    if (preset.hasBundledSnapshot) {
      const ds = await loadBundledMidtownSnapshot();
      setDataset(ds);
      engine.initDataset(ds);
      return;
    }

    const ok = await ensureDatasetCovers(trip ? [trip.from, trip.to] : [preset.center], preset.name);
    if (ok && trip) {
      setTimeout(() => mapRef.current?.fitBounds([trip.from, trip.to]), 300);
    } else if (!ok) {
      engine.clearRoutes();
    }
  };

  const handleSetOrigin = async (coord: LngLat, label: string) => {
    setOrigin(coord);
    setOriginName(label);
    setRouteError(null);
    if (!CITY_PRESETS.some((p) => haversineMeters(p.center, coord) < 3500)) {
      setActivePreset(null);
    }
    if (dest) {
      const ok = await ensureDatasetCovers([coord, dest], label);
      if (ok) mapRef.current?.fitBounds([coord, dest]);
    } else {
      mapRef.current?.flyTo(coord, 16.5);
    }
  };

  const handleSetDest = async (coord: LngLat, label: string) => {
    setDest(coord);
    setDestName(label);
    setRouteError(null);
    if (!CITY_PRESETS.some((p) => haversineMeters(p.center, coord) < 3500)) {
      setActivePreset(null);
    }
    if (origin) {
      const ok = await ensureDatasetCovers([origin, coord], label);
      if (ok) mapRef.current?.fitBounds([origin, coord]);
    } else {
      mapRef.current?.flyTo(coord, 16.5);
    }
  };

  const handlePickFromMap = async (coord: LngLat) => {
    const label = await reverseGeocode(coord);
    await handleSetOrigin(coord, label);
  };

  const handlePickToMap = async (coord: LngLat) => {
    const label = await reverseGeocode(coord);
    await handleSetDest(coord, label);
  };

  const handleDragOrigin = async (coord: LngLat) => {
    setOrigin(coord);
    const label = await reverseGeocode(coord);
    setOriginName(label);
    if (dest) await ensureDatasetCovers([coord, dest]);
  };

  const handleDragDest = async (coord: LngLat) => {
    setDest(coord);
    const label = await reverseGeocode(coord);
    setDestName(label);
    if (origin) await ensureDatasetCovers([origin, coord]);
  };

  const handleSwap = () => {
    setOrigin(dest);
    setOriginName(destName);
    setDest(origin);
    setDestName(originName);
  };

  const handleUseGpsOrigin = () => {
    if (!navigator.geolocation) {
      setRouteError('Geolocation is not supported in this browser.');
      return;
    }
    setRouteError(null);
    setIsGpsLoading(true);

    const onSuccess = async (pos: GeolocationPosition) => {
      const coord: LngLat = [pos.coords.longitude, pos.coords.latitude];
      setActivePreset(null);
      setOrigin(coord);
      setOriginName('My location');
      mapRef.current?.flyTo(coord, 16.5);
      setIsGpsLoading(false);
      await ensureDatasetCovers([coord], 'My location');
      reverseGeocode(coord)
        .then((label) => {
          if (label) setOriginName(label);
        })
        .catch(() => undefined);
    };

    const onFinalError = (err: GeolocationPositionError) => {
      setIsGpsLoading(false);
      if (err.code === err.PERMISSION_DENIED) {
        setRouteError('Location permission denied. Allow location access in browser/iOS Settings, or search an address.');
      } else if (err.code === err.TIMEOUT) {
        setRouteError('Location lookup timed out. Try again or search an address.');
      } else {
        setRouteError('Could not get your current location. Search an address or tap on the map instead.');
      }
    };

    // Try high-accuracy GPS first; fall back automatically to network/Wi-Fi location if it times out
    navigator.geolocation.getCurrentPosition(
      onSuccess,
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          onFinalError(err);
          return;
        }
        navigator.geolocation.getCurrentPosition(onSuccess, onFinalError, {
          enableHighAccuracy: false,
          timeout: 10000,
          maximumAge: 300000,
        });
      },
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
    );
  };

  const handleInspectStreet = (params: { coord?: LngLat; pairGroupKey?: string }) => {
    if (!engine.ready) return;
    engine.inspectStreet({
      ...params,
      dateIso: currentDate.toISOString(),
      dateStr,
      utcOffsetMinutes,
      cloudCoverPct,
      thermal,
    });
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-200">
      {/* Full-bleed MapLibre GL JS Canvas */}
      <MapView
        ref={mapRef}
        initialCenter={DEFAULT_PRESET.center}
        initialZoom={DEFAULT_PRESET.zoom}
        initialPitch={DEFAULT_PRESET.pitch}
        initialBearing={DEFAULT_PRESET.bearing}
        mapStyle={mapStyle}
        is3D={is3D}
        showShadows={showShadows}
        showTrees={showTrees}
        showRibbons={showRibbons}
        renderData={engine.renderData}
        canopyRaster={canopyRaster}
        ribbons={engine.ribbons}
        routes={engine.routes}
        selectedRouteId={selectedRouteId}
        origin={origin}
        dest={dest}
        inspectedCoords={
          engine.inspectedStreet
            ? {
                left: engine.inspectedStreet.leftCoords,
                right: engine.inspectedStreet.rightCoords,
              }
            : null
        }
        navCoord={navState.coord}
        onDragOrigin={handleDragOrigin}
        onDragDest={handleDragDest}
        onPickFromMap={handlePickFromMap}
        onPickToMap={handlePickToMap}
        onInspectStreet={handleInspectStreet}
        onMapIdle={setBiasCenter}
      />

      {/* Overlay UI Shell: independently anchored panels so no panel ever pushes another off-screen */}
      <div className="pointer-events-none fixed inset-0 z-20">
        {/* Top-Left: Directions Panel or Active Navigation Banner */}
        <div
          className={`absolute left-3 top-3 sm:left-4 sm:top-4 sm:max-w-[376px] ${
            panelCollapsed ? 'z-20 max-w-[calc(100vw-72px)]' : 'z-30 max-w-[calc(100vw-24px)]'
          }`}
        >
          {navActive && selectedRoute ? (
            <NavigationOverlay
              route={selectedRoute}
              progressRatio={navProgress}
              currentShade={navState.shade}
              activeInstruction={navState.instruction}
              isPlaying={navPlaying}
              speedMultiplier={navSpeed}
              onTogglePlay={() => setNavPlaying((p) => !p)}
              onCycleSpeed={() => setNavSpeed((s) => (s === 1 ? 3 : s === 3 ? 5 : 1))}
              onStop={() => {
                setNavActive(false);
                setNavProgress(0);
              }}
              units={units}
            />
          ) : (
            <DirectionsPanel
              originName={originName}
              destName={destName}
              biasCenter={biasCenter}
              prefs={prefs}
              onChangePrefs={(patch) => setPrefs((p) => ({ ...p, ...patch }))}
              onSetOrigin={handleSetOrigin}
              onSetDest={handleSetDest}
              onClearOrigin={() => {
                setOrigin(null);
                setOriginName('');
                engine.clearRoutes();
              }}
              onClearDest={() => {
                setDest(null);
                setDestName('');
                engine.clearRoutes();
              }}
              onSwap={handleSwap}
              onUseGpsOrigin={handleUseGpsOrigin}
              isGpsLoading={isGpsLoading}
              routes={engine.routes}
              selectedRouteId={selectedRouteId}
              onSelectRoute={setSelectedRouteId}
              isRouting={engine.isRouting}
              routeError={routeError}
              treeDataStatus={treeDataStatus}
              activePreset={activePreset}
              onSelectDemoTrip={async (trip) => {
                setOrigin(trip.from);
                setOriginName(trip.fromName);
                setDest(trip.to);
                setDestName(trip.toName);
                setRouteError(null);
                const ok = await ensureDatasetCovers([trip.from, trip.to]);
                if (ok) mapRef.current?.fitBounds([trip.from, trip.to]);
              }}
              onStartNavigation={() => {
                if (!selectedRoute) return;
                setNavProgress(0);
                setNavPlaying(false);
                setNavActive(true);
                mapRef.current?.flyTo(selectedRoute.coords[0], 17.3, 52);
              }}
              onFocusInstruction={(inst) => {
                mapRef.current?.flyTo(inst.coord, 17.8, 50);
              }}
              units={units}
              isParkingOpen={isParkingOpen}
              onToggleParking={() => setIsParkingOpen((v) => !v)}
              collapsed={panelCollapsed}
              onToggleCollapsed={() => setPanelCollapsed((v) => !v)}
            />
          )}
        </div>

        {/* Top-Right: Weather / City HUD & Street-Side Inspector */}
        <div className="absolute right-3 top-3 flex flex-col items-end gap-2 sm:right-4 sm:top-4">
          <div className="hidden xl:flex xl:flex-col xl:items-end xl:gap-2">
            <WeatherHud
              presets={CITY_PRESETS}
              activePresetId={activePreset?.id ?? null}
              onSelectPreset={handleSelectPreset}
              weather={weather}
              thermal={thermal}
              stats={dataset?.stats ?? null}
              units={units}
              onToggleUnits={() => setUnits((u) => (u === 'metric' ? 'imperial' : 'metric'))}
              loadingLabel={loadingLabel}
            />

            {engine.inspectedStreet && (
              <StreetSideInspector
                comparison={engine.inspectedStreet}
                currentHour={minutesFromMidnight / 60}
                units={units}
                onChooseSide={(side) => {
                  setPrefs((p) => ({ ...p, sidePreference: side }));
                }}
                onClose={() => engine.clearInspectedStreet()}
              />
            )}
          </div>
          {/* Compact unit toggle only on narrow mobile when panel is collapsed */}
          {panelCollapsed && (
            <button
              type="button"
              onClick={() => setUnits((u) => (u === 'metric' ? 'imperial' : 'metric'))}
              className="shade-panel pointer-events-auto rounded-xl px-2.5 py-2 text-[11px] font-bold text-slate-800 xl:hidden"
            >
              {units === 'metric' ? '°C / km' : '°F / mi'}
            </button>
          )}
        </div>

        {/* Bottom-Center: Solar Time Control (safely cleared above MapLibre attribution & beside LayerControls) */}
        <div
          className={`absolute bottom-8 left-3 right-16 flex justify-center sm:bottom-8 ${
            panelCollapsed ? 'sm:left-4' : 'sm:left-[404px]'
          } sm:right-16`}
        >
          <SunTimeControl
            dateStr={dateStr}
            minutesFromMidnight={minutesFromMidnight}
            sun={engine.renderData?.sun ?? sunState}
            isPlaying={isSunPlaying}
            onChangeDateStr={setDateStr}
            onChangeMinutes={setMinutesFromMidnight}
            onTogglePlay={() => setIsSunPlaying((v) => !v)}
            onPresetNow={() => {
              setIsSunPlaying(false);
              const nowParts = getCityLocalParts(new Date(), utcOffsetMinutes);
              setDateStr(nowParts.dateStr);
              setMinutesFromMidnight(nowParts.minutesFromMidnight);
            }}
            onPresetPeakToday={() => {
              setIsSunPlaying(false);
              const nowParts = getCityLocalParts(new Date(), utcOffsetMinutes);
              setDateStr(nowParts.dateStr);
              setMinutesFromMidnight(14 * 60);
            }}
            onPresetSummerPeak={() => {
              setIsSunPlaying(false);
              setDateStr(isSummerDemoDate(activeCenter[1]));
              setMinutesFromMidnight(14 * 60 + 30);
            }}
            units={units}
          />
        </div>

        {/* Bottom-Right: Layer & Zoom Controls (safely cleared above MapLibre attribution) */}
        <div className="absolute bottom-8 right-3 sm:bottom-8 sm:right-4">
          <LayerControls
            mapStyle={mapStyle}
            onChangeStyle={setMapStyle}
            is3D={is3D}
            onToggle3D={() => {
              const next = !is3D;
              setIs3D(next);
              mapRef.current?.set3D(next);
            }}
            showShadows={showShadows}
            onToggleShadows={() => setShowShadows((v) => !v)}
            showTrees={showTrees}
            onToggleTrees={() => setShowTrees((v) => !v)}
            showRibbons={showRibbons}
            onToggleRibbons={() => setShowRibbons((v) => !v)}
            onZoomIn={() => mapRef.current?.zoomIn()}
            onZoomOut={() => mapRef.current?.zoomOut()}
            onLocateMe={handleUseGpsOrigin}
          />
        </div>
      </div>

      <ParkingPanel
        isOpen={isParkingOpen}
        onClose={() => setIsParkingOpen(false)}
        spots={parkingSpots}
        selectedSpotId={selectedParkingId}
        onSelectSpot={(spot) => {
          setSelectedParkingId(spot.id);
          mapRef.current?.flyTo(spot.coord, 18);
        }}
        radiusM={parkingRadiusM}
        onChangeRadius={setParkingRadiusM}
        durationMin={parkingDurationMin}
        onChangeDuration={setParkingDurationMin}
        destName={destName || activePreset?.name || 'Destination'}
        units={units}
      />

      {/* Mobile/tablet floating street-side inspector */}
      {engine.inspectedStreet && (
        <div className="pointer-events-none fixed inset-x-3 bottom-36 z-30 flex justify-center xl:hidden">
          <StreetSideInspector
            comparison={engine.inspectedStreet}
            currentHour={minutesFromMidnight / 60}
            units={units}
            onChooseSide={(side) => {
              setPrefs((p) => ({ ...p, sidePreference: side }));
            }}
            onClose={() => engine.clearInspectedStreet()}
          />
        </div>
      )}
    </div>
  );
};

export default App;
