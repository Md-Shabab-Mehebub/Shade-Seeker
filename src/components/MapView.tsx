import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, ImageSource, MapLayerMouseEvent } from 'maplibre-gl';
import type { LngLat, MapStyleId, RouteOption, ShadowRenderData } from '@/types/geo';
import type { CanopyRasterOverlay } from '@/data/canopyLoader';
import { ArrowLeftRight, Flag, Play } from 'lucide-react';

// Explicitly serve MapLibre GL v6 standalone ES module worker from /public
// so Vite dev & production bundles never hit a 504 on .vite/deps/maplibre-gl-worker.mjs
maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs');

export interface MapViewHandle {
  flyTo: (center: LngLat, zoom?: number, pitch?: number, bearing?: number) => void;
  fitBounds: (coords: LngLat[]) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  set3D: (enabled: boolean) => void;
  getCenter: () => LngLat;
}

interface MapViewProps {
  initialCenter: LngLat;
  initialZoom: number;
  initialPitch: number;
  initialBearing: number;
  mapStyle: MapStyleId;
  is3D: boolean;
  showShadows: boolean;
  showTrees: boolean;
  showRibbons: boolean;
  renderData: ShadowRenderData | null;
  canopyRaster: CanopyRasterOverlay | null;
  ribbons: GeoJSON.FeatureCollection<GeoJSON.LineString> | null;
  routes: RouteOption[];
  selectedRouteId: RouteOption['id'];
  origin: LngLat | null;
  dest: LngLat | null;
  inspectedCoords: { left: LngLat[]; right: LngLat[] } | null;
  navCoord: LngLat | null;
  navBearing?: number;
  onDragOrigin: (coord: LngLat) => void;
  onDragDest: (coord: LngLat) => void;
  onPickFromMap: (coord: LngLat) => void;
  onPickToMap: (coord: LngLat) => void;
  onInspectStreet: (params: { coord?: LngLat; pairGroupKey?: string }) => void;
  onMapIdle?: (center: LngLat) => void;
}

const SATELLITE_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    'esri-world-imagery': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [
    {
      id: 'esri-world-imagery-layer',
      type: 'raster',
      source: 'esri-world-imagery',
      minzoom: 0,
      maxzoom: 19,
    },
  ],
};

const STYLE_URLS: Record<MapStyleId, string | maplibregl.StyleSpecification> = {
  liberty: 'https://tiles.openfreemap.org/styles/liberty',
  bright: 'https://tiles.openfreemap.org/styles/bright',
  dark: 'https://tiles.openfreemap.org/styles/dark',
  satellite: SATELLITE_STYLE,
};

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export const MapView = React.forwardRef<MapViewHandle, MapViewProps>(
  (
    {
      initialCenter,
      initialZoom,
      initialPitch,
      initialBearing,
      mapStyle,
      is3D,
      showShadows,
      showTrees,
      showRibbons,
      renderData,
      canopyRaster,
      ribbons,
      routes,
      selectedRouteId,
      origin,
      dest,
      inspectedCoords,
      navCoord,
      onDragOrigin,
      onDragDest,
      onPickFromMap,
      onPickToMap,
      onInspectStreet,
      onMapIdle,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const mapRef = useRef<maplibregl.Map | null>(null);
    const originMarkerRef = useRef<maplibregl.Marker | null>(null);
    const destMarkerRef = useRef<maplibregl.Marker | null>(null);
    const navMarkerRef = useRef<maplibregl.Marker | null>(null);
    const styleReadyRef = useRef(false);
    const activeStyleRef = useRef<MapStyleId>(mapStyle);

    // Keep latest callbacks in refs for stable MapLibre event handlers
    const cbRef = useRef({
      onInspectStreet,
      onDragOrigin,
      onDragDest,
      onMapIdle,
    });
    cbRef.current = { onInspectStreet, onDragOrigin, onDragDest, onMapIdle };

    // Keep latest data in refs so style switches immediately repopulate
    const dataRef = useRef({
      renderData,
      canopyRaster,
      ribbons,
      routes,
      selectedRouteId,
      inspectedCoords,
      showShadows,
      showTrees,
      showRibbons,
      is3D,
    });
    dataRef.current = {
      renderData,
      canopyRaster,
      ribbons,
      routes,
      selectedRouteId,
      inspectedCoords,
      showShadows,
      showTrees,
      showRibbons,
      is3D,
    };

    const [contextMenu, setContextMenu] = useState<{
      x: number;
      y: number;
      coord: LngLat;
      pairGroupKey?: string;
    } | null>(null);

    useImperativeHandle(ref, () => ({
      flyTo: (center, zoom, pitch, bearing) => {
        mapRef.current?.flyTo({
          center,
          zoom: zoom ?? mapRef.current.getZoom(),
          pitch: pitch ?? mapRef.current.getPitch(),
          bearing: bearing ?? mapRef.current.getBearing(),
          duration: 1100,
        });
      },
      fitBounds: (coords) => {
        const map = mapRef.current;
        if (!map || coords.length < 2) return;
        const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
        for (const c of coords) bounds.extend(c);
        map.fitBounds(bounds, {
          padding: { top: 90, right: 80, bottom: 160, left: window.innerWidth >= 640 ? 410 : 40 },
          maxZoom: 17.5,
          duration: 900,
        });
      },
      zoomIn: () => mapRef.current?.zoomIn({ duration: 250 }),
      zoomOut: () => mapRef.current?.zoomOut({ duration: 250 }),
      set3D: (enabled) => {
        mapRef.current?.easeTo({ pitch: enabled ? 46 : 0, duration: 500 });
      },
      getCenter: () => {
        const c = mapRef.current?.getCenter();
        return c ? [c.lng, c.lat] : initialCenter;
      },
    }));

    const syncSourcesAndVisibility = React.useCallback((map: maplibregl.Map) => {
      if (!styleReadyRef.current || !map.getSource('sp-bldg-shadows')) return;
      const d = dataRef.current;

      (map.getSource('sp-parks') as GeoJSONSource)?.setData(d.renderData?.parkAreas ?? EMPTY_FC);
      (map.getSource('sp-bldg-shadows') as GeoJSONSource)?.setData(
        d.showShadows && d.renderData ? d.renderData.buildingShadows : EMPTY_FC
      );
      (map.getSource('sp-tree-shadows') as GeoJSONSource)?.setData(
        d.showShadows && d.renderData ? d.renderData.treeShadows : EMPTY_FC
      );
      (map.getSource('sp-tree-canopies') as GeoJSONSource)?.setData(
        d.showTrees && d.renderData ? d.renderData.treeCanopies : EMPTY_FC
      );
      // Smooth satellite 1m canopy raster overlay (zero seams!)
      const existingRaster = map.getSource('sp-canopy-raster') as ImageSource | undefined;
      if (d.showTrees && d.canopyRaster) {
        if (existingRaster) {
          existingRaster.updateImage({
            url: d.canopyRaster.url,
            coordinates: d.canopyRaster.coordinates,
          });
        } else {
          map.addSource('sp-canopy-raster', {
            type: 'image',
            url: d.canopyRaster.url,
            coordinates: d.canopyRaster.coordinates,
          });
          const beforeId = map.getLayer('sp-buildings-3d') ? 'sp-buildings-3d' : undefined;
          map.addLayer(
            {
              id: 'sp-canopy-raster-layer',
              type: 'raster',
              source: 'sp-canopy-raster',
              paint: {
                'raster-opacity': activeStyleRef.current === 'dark' ? 0.42 : 0.34,
                'raster-resampling': 'linear',
                'raster-fade-duration': 0,
              },
            },
            beforeId
          );
        }
        if (map.getLayer('sp-canopy-raster-layer')) {
          map.setLayoutProperty('sp-canopy-raster-layer', 'visibility', 'visible');
        }
      } else if (map.getLayer('sp-canopy-raster-layer')) {
        map.setLayoutProperty('sp-canopy-raster-layer', 'visibility', 'none');
      }
      (map.getSource('sp-buildings') as GeoJSONSource)?.setData(
        d.is3D && d.renderData ? d.renderData.buildingExtrusions : EMPTY_FC
      );
      (map.getSource('sp-ribbons') as GeoJSONSource)?.setData(
        d.showRibbons && d.ribbons ? d.ribbons : EMPTY_FC
      );

      // Inspected road highlight
      const inspFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      if (d.inspectedCoords) {
        inspFeatures.push(
          {
            type: 'Feature',
            properties: { side: 'left' },
            geometry: { type: 'LineString', coordinates: d.inspectedCoords.left },
          },
          {
            type: 'Feature',
            properties: { side: 'right' },
            geometry: { type: 'LineString', coordinates: d.inspectedCoords.right },
          }
        );
      }
      (map.getSource('sp-inspected') as GeoJSONSource)?.setData({
        type: 'FeatureCollection',
        features: inspFeatures,
      });

      // Routes (alt dashed + active shade-colored!)
      const altFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      const activeFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      for (const route of d.routes) {
        if (route.id === d.selectedRouteId) {
          for (const seg of route.segments) {
            activeFeatures.push({
              type: 'Feature',
              properties: { shade: seg.shade },
              geometry: { type: 'LineString', coordinates: seg.coords },
            });
          }
        } else if (route.coords.length >= 2) {
          altFeatures.push({
            type: 'Feature',
            properties: { id: route.id },
            geometry: { type: 'LineString', coordinates: route.coords },
          });
        }
      }
      (map.getSource('sp-routes-alt') as GeoJSONSource)?.setData({
        type: 'FeatureCollection',
        features: altFeatures,
      });
      (map.getSource('sp-routes-active') as GeoJSONSource)?.setData({
        type: 'FeatureCollection',
        features: activeFeatures,
      });

      // Adjust 3D building opacity slightly when a route is active so path stays easy to read
      if (map.getLayer('sp-buildings-3d')) {
        map.setPaintProperty('sp-buildings-3d', 'fill-extrusion-opacity', d.routes.length > 0 ? 0.62 : 0.8);
      }
    }, []);

    const ensureCustomLayers = React.useCallback((map: maplibregl.Map) => {
      if (map.getSource('sp-bldg-shadows')) {
        styleReadyRef.current = true;
        syncSourcesAndVisibility(map);
        return;
      }

      // Find first symbol/label layer so street names remain crisp above ground shadows!
      const layers = map.getStyle()?.layers ?? [];
      let beforeLabelId: string | undefined;
      for (const l of layers) {
        if (l.type === 'symbol') {
          beforeLabelId = l.id;
          break;
        }
      }

      const emptyGeo: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
      const addSrc = (id: string) => map.addSource(id, { type: 'geojson', data: emptyGeo });
      [
        'sp-parks',
        'sp-bldg-shadows',
        'sp-tree-shadows',
        'sp-ribbons',
        'sp-inspected',
        'sp-routes-alt',
        'sp-routes-active',
        'sp-tree-canopies',
        'sp-buildings',
      ].forEach(addSrc);

      const isDark = activeStyleRef.current === 'dark';

      // Subtle park tint (distinct from actual canopy)
      map.addLayer(
        {
          id: 'sp-parks-fill',
          type: 'fill',
          source: 'sp-parks',
          paint: {
            'fill-color': isDark ? '#064e3b' : '#bbf7d0',
            'fill-opacity': isDark ? 0.25 : 0.26,
          },
        },
        beforeLabelId
      );

      // Projected building ground shadows
      map.addLayer(
        {
          id: 'sp-bldg-shadows-fill',
          type: 'fill',
          source: 'sp-bldg-shadows',
          paint: {
            'fill-color': isDark ? '#020617' : '#1e3a5f',
            'fill-opacity': isDark ? 0.56 : 0.34,
          },
        },
        beforeLabelId
      );

      // Projected tree canopy ground shadows
      map.addLayer(
        {
          id: 'sp-tree-shadows-fill',
          type: 'fill',
          source: 'sp-tree-shadows',
          paint: {
            'fill-color': isDark ? '#064e3b' : '#0f766e',
            'fill-opacity': isDark ? 0.34 : 0.2,
            'fill-antialias': false,
          },
        },
        beforeLabelId
      );

      // Dual-edge side-of-road shade ribbons (shows left vs right sidewalk color!)
      map.addLayer(
        {
          id: 'sp-ribbons-line',
          type: 'line',
          source: 'sp-ribbons',
          minzoom: 14.2,
          layout: {
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-width': ['interpolate', ['linear'], ['zoom'], 14.2, 1.5, 16, 3.2, 18, 5.2],
            'line-color': [
              'match',
              ['get', 'shadeKind'],
              'tree', '#059669',
              'building', '#0284c7',
              'night', '#475569',
              '#f59e0b',
            ],
            'line-opacity': ['case', ['get', 'isCoolerSide'], 0.92, 0.62],
          },
        },
        beforeLabelId
      );

      // Highlight inspected street pair
      map.addLayer(
        {
          id: 'sp-inspected-line',
          type: 'line',
          source: 'sp-inspected',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-width': 8,
            'line-color': ['match', ['get', 'side'], 'left', '#10b981', '#0ea5e9'],
            'line-opacity': 0.55,
          },
        },
        beforeLabelId
      );

      // Alternative routes (dashed slate)
      map.addLayer(
        {
          id: 'sp-routes-alt-line',
          type: 'line',
          source: 'sp-routes-alt',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-width': 4.5,
            'line-color': isDark ? '#94a3b8' : '#64748b',
            'line-opacity': 0.68,
            'line-dasharray': [2, 1.6],
          },
        },
        beforeLabelId
      );

      // Active route white/dark casing
      map.addLayer(
        {
          id: 'sp-routes-active-casing',
          type: 'line',
          source: 'sp-routes-active',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-width': 10.5,
            'line-color': isDark ? '#0f172a' : '#ffffff',
            'line-opacity': 0.95,
          },
        },
        beforeLabelId
      );

      // Active route color-coded by shadow type (Tree emerald / Building sky / Sun amber!)
      map.addLayer(
        {
          id: 'sp-routes-active-line',
          type: 'line',
          source: 'sp-routes-active',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-width': 6.5,
            'line-color': [
              'match',
              ['get', 'shade'],
              'tree', '#059669',
              'both', '#047857',
              'building', '#0284c7',
              '#f59e0b',
            ],
            'line-opacity': 0.98,
          },
        },
        beforeLabelId
      );

      // Soft overhead tree canopy layer (seamless without strip outlines)
      map.addLayer(
        {
          id: 'sp-tree-canopies-fill',
          type: 'fill',
          source: 'sp-tree-canopies',
          paint: {
            'fill-color': isDark ? '#15803d' : '#16a34a',
            'fill-opacity': isDark ? 0.26 : 0.18,
            'fill-antialias': false,
          },
        },
        beforeLabelId
      );

      // 3D building extrusions (placed below symbol labels for clean map legibility)
      map.addLayer(
        {
          id: 'sp-buildings-3d',
          type: 'fill-extrusion',
          source: 'sp-buildings',
          minzoom: 13.5,
          paint: {
            'fill-extrusion-color': isDark ? '#334155' : '#e2e8f0',
            'fill-extrusion-height': ['get', 'heightM'],
            'fill-extrusion-base': ['get', 'minHeightM'],
            'fill-extrusion-opacity': 0.8,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        beforeLabelId
      );

      // Hide default basemap building extrusion if OpenFreeMap style adds a duplicate flat/3D layer
      for (const l of layers) {
        if (l.id !== 'sp-buildings-3d' && l.type === 'fill-extrusion' && l.id.includes('building')) {
          map.setLayoutProperty(l.id, 'visibility', 'none');
        }
      }

      styleReadyRef.current = true;
      syncSourcesAndVisibility(map);
    }, [syncSourcesAndVisibility]);

    // Initialize MapLibre once
    useEffect(() => {
      if (!containerRef.current || mapRef.current) return;

      const map = new maplibregl.Map({
        container: containerRef.current,
        style: STYLE_URLS[mapStyle],
        center: initialCenter,
        zoom: initialZoom,
        pitch: initialPitch,
        bearing: initialBearing,
        attributionControl: { compact: true },
      });
      mapRef.current = map;

      map.on('style.load', () => {
        ensureCustomLayers(map);
      });

      map.on('moveend', () => {
        const c = map.getCenter();
        cbRef.current.onMapIdle?.([c.lng, c.lat]);
      });

      map.on('mouseenter', 'sp-ribbons-line', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'sp-ribbons-line', () => {
        map.getCanvas().style.cursor = '';
      });

      map.on('click', (e: MapLayerMouseEvent) => {
        const feats = map.getLayer('sp-ribbons-line')
          ? map.queryRenderedFeatures(e.point, { layers: ['sp-ribbons-line'] })
          : [];
        if (feats.length > 0) {
          const pgKey = feats[0].properties?.pairGroupKey as string | undefined;
          if (pgKey) {
            setContextMenu(null);
            cbRef.current.onInspectStreet({ pairGroupKey: pgKey });
            return;
          }
        }
        // Regular click opens compact Google Maps–style action popup
        setContextMenu({
          x: Math.min(e.point.x, window.innerWidth - 220),
          y: Math.min(e.point.y, window.innerHeight - 150),
          coord: [e.lngLat.lng, e.lngLat.lat],
        });
      });

      map.on('contextmenu', (e: MapLayerMouseEvent) => {
        e.preventDefault();
        const feats = map.getLayer('sp-ribbons-line')
          ? map.queryRenderedFeatures(e.point, { layers: ['sp-ribbons-line'] })
          : [];
        setContextMenu({
          x: Math.min(e.point.x, window.innerWidth - 220),
          y: Math.min(e.point.y, window.innerHeight - 150),
          coord: [e.lngLat.lng, e.lngLat.lat],
          pairGroupKey: feats[0]?.properties?.pairGroupKey as string | undefined,
        });
      });

      return () => {
        map.remove();
        mapRef.current = null;
        styleReadyRef.current = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Handle basemap style switch
    useEffect(() => {
      const map = mapRef.current;
      if (!map || activeStyleRef.current === mapStyle) return;
      activeStyleRef.current = mapStyle;
      styleReadyRef.current = false;
      map.setStyle(STYLE_URLS[mapStyle]);
    }, [mapStyle]);

    // Sync GeoJSON data & layer toggles
    useEffect(() => {
      const map = mapRef.current;
      if (!map || !styleReadyRef.current) return;
      syncSourcesAndVisibility(map);
    }, [
      renderData,
      canopyRaster,
      ribbons,
      routes,
      selectedRouteId,
      inspectedCoords,
      showShadows,
      showTrees,
      showRibbons,
      is3D,
      syncSourcesAndVisibility,
    ]);

    // Origin marker
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      if (!origin) {
        originMarkerRef.current?.remove();
        originMarkerRef.current = null;
        return;
      }
      if (!originMarkerRef.current) {
        const el = document.createElement('div');
        el.className = 'flex h-6 w-6 cursor-grab items-center justify-center rounded-full border-2 border-white bg-emerald-600 text-[10px] font-extrabold text-white shadow-lg';
        el.textContent = 'A';
        const marker = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat(origin)
          .addTo(map);
        marker.on('dragend', () => {
          const p = marker.getLngLat();
          cbRef.current.onDragOrigin([p.lng, p.lat]);
        });
        originMarkerRef.current = marker;
      } else {
        originMarkerRef.current.setLngLat(origin);
      }
    }, [origin]);

    // Destination marker
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      if (!dest) {
        destMarkerRef.current?.remove();
        destMarkerRef.current = null;
        return;
      }
      if (!destMarkerRef.current) {
        const el = document.createElement('div');
        el.className = 'flex h-6 w-6 cursor-grab items-center justify-center rounded-full border-2 border-white bg-rose-600 text-[10px] font-extrabold text-white shadow-lg';
        el.textContent = 'B';
        const marker = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat(dest)
          .addTo(map);
        marker.on('dragend', () => {
          const p = marker.getLngLat();
          cbRef.current.onDragDest([p.lng, p.lat]);
        });
        destMarkerRef.current = marker;
      } else {
        destMarkerRef.current.setLngLat(dest);
      }
    }, [dest]);

    // Navigation moving dot marker
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      if (!navCoord) {
        navMarkerRef.current?.remove();
        navMarkerRef.current = null;
        return;
      }
      if (!navMarkerRef.current) {
        const el = document.createElement('div');
        el.className = 'relative flex h-6 w-6 items-center justify-center';
        el.innerHTML =
          '<span class="absolute h-6 w-6 animate-ping rounded-full bg-teal-400/60"></span>' +
          '<span class="relative h-4 w-4 rounded-full border-2 border-white bg-teal-700 shadow-lg"></span>';
        navMarkerRef.current = new maplibregl.Marker({ element: el }).setLngLat(navCoord).addTo(map);
      } else {
        navMarkerRef.current.setLngLat(navCoord);
      }
    }, [navCoord]);

    return (
      <div className="relative h-full w-full">
        <div ref={containerRef} className="h-full w-full" />

        {contextMenu && (
          <div
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className="shade-panel absolute z-40 w-48 overflow-hidden rounded-xl py-1 text-xs shadow-2xl"
            onMouseLeave={() => setContextMenu(null)}
          >
            <button
              type="button"
              onClick={() => {
                onPickFromMap(contextMenu.coord);
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left font-semibold text-slate-800 hover:bg-emerald-50"
            >
              <Play className="h-3.5 w-3.5 text-emerald-600" />
              Directions from here
            </button>
            <button
              type="button"
              onClick={() => {
                onPickToMap(contextMenu.coord);
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left font-semibold text-slate-800 hover:bg-rose-50"
            >
              <Flag className="h-3.5 w-3.5 text-rose-600" />
              Directions to here
            </button>
            <button
              type="button"
              onClick={() => {
                onInspectStreet({
                  coord: contextMenu.coord,
                  pairGroupKey: contextMenu.pairGroupKey,
                });
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 border-t border-slate-100 px-3 py-2 text-left font-semibold text-teal-800 hover:bg-teal-50"
            >
              <ArrowLeftRight className="h-3.5 w-3.5 text-teal-700" />
              Compare road sides
            </button>
          </div>
        )}
      </div>
    );
  }
);
MapView.displayName = 'MapView';
