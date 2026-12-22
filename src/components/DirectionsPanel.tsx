import React, { useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpDown,
  Bike,
  Building2,
  Car,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Footprints,
  Loader2,
  MapPin,
  Navigation,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Trees,
} from 'lucide-react';
import type {
  CityPreset,
  LngLat,
  RouteInstruction,
  RouteOption,
  ShadePreferences,
  ShadeSourcePreference,
  SidePreference,
  UnitSystem,
} from '@/types/geo';
import { formatDistance, formatDuration, formatTemp, formatTempDelta } from '@/core/thermal';
import { PlaceSearchInput } from '@/components/PlaceSearchInput';

interface DirectionsPanelProps {
  originName: string;
  destName: string;
  biasCenter: LngLat;
  prefs: ShadePreferences;
  onChangePrefs: (patch: Partial<ShadePreferences>) => void;
  onSetOrigin: (coord: LngLat, label: string) => void;
  onSetDest: (coord: LngLat, label: string) => void;
  onClearOrigin: () => void;
  onClearDest: () => void;
  onSwap: () => void;
  onUseGpsOrigin: () => void;
  isGpsLoading: boolean;
  routes: RouteOption[];
  selectedRouteId: RouteOption['id'];
  onSelectRoute: (id: RouteOption['id']) => void;
  isRouting: boolean;
  routeError: string | null;
  treeDataStatus: {
    kind: 'loading' | 'satellite' | 'osm';
    label: string;
  };
  activePreset: CityPreset | null;
  onSelectDemoTrip: (trip: CityPreset['demoTrips'][number]) => void;
  onStartNavigation: () => void;
  onFocusInstruction: (inst: RouteInstruction) => void;
  units: UnitSystem;
  isParkingOpen?: boolean;
  onToggleParking?: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}

export const DirectionsPanel: React.FC<DirectionsPanelProps> = ({
  originName,
  destName,
  biasCenter,
  prefs,
  onChangePrefs,
  onSetOrigin,
  onSetDest,
  onClearOrigin,
  onClearDest,
  onSwap,
  onUseGpsOrigin,
  isGpsLoading,
  routes,
  selectedRouteId,
  onSelectRoute,
  isRouting,
  routeError,
  treeDataStatus,
  activePreset: _activePreset,
  onSelectDemoTrip: _onSelectDemoTrip,
  onStartNavigation,
  onFocusInstruction,
  units,
  isParkingOpen,
  onToggleParking,
  collapsed,
  onToggleCollapsed,
}) => {
  const [showSteps, setShowSteps] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(true);
  const selectedRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0];

  if (collapsed) {
    return (
      <div className="pointer-events-auto flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleCollapsed}
          className="shade-panel flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-sm font-bold text-slate-900 transition hover:bg-white"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-700 text-white">
            <Trees className="h-4 w-4" />
          </span>
          <span>Shade Seeker</span>
          <PanelLeftOpen className="h-4 w-4 text-slate-500" />
        </button>
      </div>
    );
  }

  return (
    <aside className="shade-panel pointer-events-auto flex max-h-[calc(100vh-220px)] w-[calc(100vw-24px)] max-w-[410px] flex-col overflow-hidden rounded-3xl sm:max-h-[calc(100vh-156px)] sm:w-[410px]">
      {/* Brand Header + Mode Toggle */}
      <div className="flex items-center justify-between border-b border-slate-200/70 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-teal-700 to-emerald-600 text-white shadow-sm">
            <Trees className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="font-display text-base font-extrabold leading-tight tracking-tight text-slate-900">
              Shade Seeker
            </h1>
            <p className="text-[10px] font-medium text-slate-500">
              Walk, bike & park in the shade
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="flex rounded-xl bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => onChangePrefs({ mode: 'walk' })}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                prefs.mode === 'walk'
                  ? 'bg-white text-teal-800 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
              aria-pressed={prefs.mode === 'walk'}
            >
              <Footprints className="h-3.5 w-3.5" /> Walk
            </button>
            <button
              type="button"
              onClick={() => onChangePrefs({ mode: 'bike' })}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                prefs.mode === 'bike'
                  ? 'bg-white text-teal-800 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
              aria-pressed={prefs.mode === 'bike'}
            >
              <Bike className="h-3.5 w-3.5" /> Bike
            </button>
            {onToggleParking && (
              <button
                type="button"
                onClick={onToggleParking}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                  isParkingOpen
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
                aria-pressed={Boolean(isParkingOpen)}
              >
                <Car className="h-3.5 w-3.5" /> Park
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onToggleCollapsed}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            title="Collapse panel"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Content */}
      <div className="thin-scroll flex-1 overflow-y-auto px-4 py-3">
        {/* Search Inputs */}
        <div className="relative flex flex-col gap-2 pr-7">
          <PlaceSearchInput
            value={originName}
            placeholder="Start point or click map..."
            markerColor="emerald"
            biasCenter={biasCenter}
            onSelectPlace={onSetOrigin}
            onClear={onClearOrigin}
            onUseGps={onUseGpsOrigin}
            isGpsLoading={isGpsLoading}
          />
          <PlaceSearchInput
            value={destName}
            placeholder="Choose destination..."
            markerColor="rose"
            biasCenter={biasCenter}
            onSelectPlace={onSetDest}
            onClear={onClearDest}
          />
          <button
            type="button"
            onClick={onSwap}
            className="absolute right-0 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 shadow-xs transition hover:border-teal-500 hover:text-teal-700"
            title="Swap start and destination"
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Shade Controls */}
        <div className="mt-3 rounded-xl border border-slate-200/75 bg-slate-50/70 p-2.5">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex w-full items-center justify-between text-[11px] font-bold text-slate-700"
          >
            <span>Shade & Road-Side Preferences</span>
            {showAdvanced ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          {showAdvanced && (
            <div className="mt-2.5 space-y-2.5">
              {/* Shade priority slider */}
              <div>
                <div className="mb-1 flex items-center justify-between text-[10px] font-semibold">
                  <span className="inline-flex items-center gap-0.5 text-amber-700">
                    <Sun className="h-3 w-3" /> Fastest
                  </span>
                  <span className="text-slate-600">
                    Shade Priority: {Math.round(prefs.shadePriority * 100)}%
                  </span>
                  <span className="inline-flex items-center gap-0.5 text-teal-800">
                    <Trees className="h-3 w-3" /> Shadiest
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={prefs.shadePriority}
                  onChange={(e) => onChangePrefs({ shadePriority: Number(e.target.value) })}
                  className="shade-priority-slider w-full cursor-pointer"
                />
              </div>

              {/* Side of road preference */}
              <div>
                <div className="mb-1 text-[10px] font-semibold text-slate-600">
                  Side of Road Preference
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-200/70 p-0.5">
                  {(
                    [
                      { id: 'auto', label: 'Auto Coolest' },
                      { id: 'left', label: 'Prefer Left' },
                      { id: 'right', label: 'Prefer Right' },
                    ] as Array<{ id: SidePreference; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangePrefs({ sidePreference: opt.id })}
                      className={`rounded-md py-1 text-[10px] font-semibold transition ${
                        prefs.sidePreference === opt.id
                          ? 'bg-white text-teal-800 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Shade source preference */}
              <div className="flex items-center justify-between gap-2">
                <div className="grid flex-1 grid-cols-3 gap-1 rounded-lg bg-slate-200/70 p-0.5">
                  {(
                    [
                      { id: 'all', label: 'All Shade' },
                      { id: 'trees', label: 'Trees First' },
                      { id: 'buildings', label: 'Buildings' },
                    ] as Array<{ id: ShadeSourcePreference; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangePrefs({ shadeSource: opt.id })}
                      className={`rounded-md py-1 text-[10px] font-semibold transition ${
                        prefs.shadeSource === opt.id
                          ? 'bg-white text-emerald-800 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Dynamic sun progression toggle */}
              <label className="flex cursor-pointer items-center justify-between text-[10px] font-medium text-slate-600">
                <span>Account for moving sun during longer trips</span>
                <input
                  type="checkbox"
                  checked={prefs.dynamicArrivalTime}
                  onChange={(e) => onChangePrefs({ dynamicArrivalTime: e.target.checked })}
                  className="h-3.5 w-3.5 rounded accent-teal-700"
                />
              </label>

              {/* Bike-Friendly low-traffic preference */}
              {prefs.mode === 'bike' && (
                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-emerald-200/80 bg-emerald-50/70 px-2.5 py-1.5 text-[10px] font-semibold text-emerald-900">
                  <span>Bike-friendly route (prefer quiet streets & bike paths)</span>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs.bikeFriendly)}
                    onChange={(e) => onChangePrefs({ bikeFriendly: e.target.checked })}
                    className="h-3.5 w-3.5 rounded accent-emerald-700"
                  />
                </label>
              )}
            </div>
          )}
        </div>

        {/* Tree Data Status Pill */}
        <div
          className={`mt-2.5 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[10px] font-semibold ${
            treeDataStatus.kind === 'satellite'
              ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
              : treeDataStatus.kind === 'loading'
                ? 'border border-sky-200 bg-sky-50 text-sky-800'
                : 'border border-slate-200 bg-slate-50 text-slate-600'
          }`}
        >
          {treeDataStatus.kind === 'loading' ? (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
          ) : (
            <Trees className="h-3 w-3 shrink-0" />
          )}
          <span className="truncate">{treeDataStatus.label}</span>
        </div>

        {/* Loading / Error State */}
        {isRouting && (
          <div className="mt-3 flex items-center justify-center gap-2 rounded-xl border border-teal-100 bg-teal-50/70 py-3 text-xs font-medium text-teal-800">
            <Loader2 className="h-4 w-4 animate-spin" />
            Evaluating shadows on left & right sides...
          </div>
        )}

        {routeError && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {routeError}
          </div>
        )}

        {/* Route Comparison Cards */}
        {!isRouting && routes.length > 0 && (
          <div className="mt-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Route Options
              </span>
              {selectedRoute && selectedRoute.metrics.heatSavedVsFastestC > 0.1 && (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                  Est. {formatTempDelta(-selectedRoute.metrics.heatSavedVsFastestC, units)} cooler
                </span>
              )}
            </div>

            {routes.map((route) => {
              const isSelected = route.id === selectedRoute?.id;
              const m = route.metrics;
              return (
                <button
                  key={route.id}
                  type="button"
                  onClick={() => onSelectRoute(route.id)}
                  className={`w-full rounded-xl border p-3 text-left transition ${
                    isSelected
                      ? 'border-teal-600 bg-teal-50/60 ring-2 ring-teal-500/20'
                      : 'border-slate-200 bg-white hover:border-teal-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-display text-sm font-bold text-slate-900">
                          {route.label}
                        </span>
                        {route.id === 'coolest' && (
                          <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                            {m.shadePct}% Shaded
                          </span>
                        )}
                        {route.id === 'fastest' && (
                          <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">
                            {m.shadePct}% Shaded
                          </span>
                        )}
                        {route.id === 'balanced' && (
                          <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-800">
                            {m.shadePct}% Shaded
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500">{route.subtitle}</div>
                    </div>

                    <div className="text-right">
                      <div className="font-display text-sm font-extrabold text-slate-900 tabular-nums">
                        {formatDuration(m.durationSec)}
                      </div>
                      <div className="text-[10px] font-medium text-slate-500 tabular-nums">
                        {formatDistance(m.distanceM, units)}
                        {m.extraDurationSec >= 30 && route.id !== 'fastest' && (
                          <span className="ml-1 text-amber-700">
                            (+{Math.round(m.extraDurationSec / 60)}m)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Shade breakdown bar */}
                  <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="bg-emerald-600 transition-all"
                      style={{ width: `${m.treeShadePct}%` }}
                      title={`Tree shade: ${m.treeShadePct}%`}
                    />
                    <div
                      className="bg-sky-700 transition-all"
                      style={{ width: `${m.buildingShadePct}%` }}
                      title={`Building shade: ${m.buildingShadePct}%`}
                    />
                    <div
                      className="bg-amber-400 transition-all"
                      style={{ width: `${m.sunPct}%` }}
                      title={`Direct sun: ${m.sunPct}%`}
                    />
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 text-[10px] text-slate-600">
                    <span className="inline-flex items-center gap-2">
                      <span className="inline-flex items-center gap-0.5">
                        <Trees className="h-2.5 w-2.5 text-emerald-700" /> {m.treeShadePct}%
                      </span>
                      <span className="inline-flex items-center gap-0.5">
                        <Building2 className="h-2.5 w-2.5 text-sky-700" /> {m.buildingShadePct}%
                      </span>
                      <span className="inline-flex items-center gap-0.5">
                        <Sun className="h-2.5 w-2.5 text-amber-500" /> {m.sunPct}%
                      </span>
                    </span>
                    <span className="font-semibold text-slate-700 tabular-nums">
                      Est. {formatTemp(m.estFeelsLikeC, units)} · {m.crossingsCount} cross
                    </span>
                  </div>
                </button>
              );
            })}

            {/* Start Navigation CTA */}
            {selectedRoute && (
              <button
                type="button"
                onClick={onStartNavigation}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-teal-700 to-emerald-600 py-3 text-sm font-bold text-white shadow-lg shadow-teal-900/20 transition hover:brightness-105 active:scale-[0.99]"
              >
                <Navigation className="h-4 w-4" />
                Start Route
              </button>
            )}

            {/* Turn-by-turn steps */}
            {selectedRoute && selectedRoute.instructions.length > 0 && (
              <div className="mt-2 rounded-xl border border-slate-200/80 bg-white">
                <button
                  type="button"
                  onClick={() => setShowSteps((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-2 text-xs font-bold text-slate-800"
                >
                  <span>Turn-by-Turn & Side-of-Road Cues ({selectedRoute.instructions.length})</span>
                  {showSteps ? (
                    <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  )}
                </button>

                {showSteps && (
                  <ol className="divide-y divide-slate-100 border-t border-slate-100">
                    {selectedRoute.instructions.map((inst) => (
                      <li key={inst.id}>
                        <button
                          type="button"
                          onClick={() => onFocusInstruction(inst)}
                          className={`flex w-full items-start gap-2.5 px-3 py-2 text-left transition hover:bg-slate-50 ${
                            inst.kind === 'cross-side' ? 'bg-amber-50/45' : ''
                          }`}
                        >
                          <span
                            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                              inst.kind === 'cross-side'
                                ? 'bg-amber-100 text-amber-800'
                                : inst.kind === 'depart'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : inst.kind === 'arrive'
                                    ? 'bg-rose-100 text-rose-700'
                                    : inst.dominantShade === 'tree'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : inst.dominantShade === 'building'
                                        ? 'bg-sky-100 text-sky-800'
                                        : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {inst.kind === 'cross-side' ? (
                              <ArrowLeftRight className="h-3 w-3" />
                            ) : inst.kind === 'turn-left' ? (
                              <CornerUpLeft className="h-3 w-3" />
                            ) : inst.kind === 'turn-right' ? (
                              <CornerUpRight className="h-3 w-3" />
                            ) : inst.kind === 'arrive' ? (
                              <MapPin className="h-3 w-3" />
                            ) : (
                              <ArrowRight className="h-3 w-3" />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-[11px] font-medium leading-snug text-slate-800">
                              {inst.text}
                            </div>
                            {inst.distanceM > 0 && (
                              <div className="mt-0.5 text-[10px] text-slate-400">
                                {formatDistance(inst.distanceM, units)} ·{' '}
                                <span
                                  className={
                                    inst.shadePct >= 70
                                      ? 'font-semibold text-emerald-700'
                                      : inst.shadePct >= 35
                                        ? 'font-semibold text-sky-700'
                                        : 'font-semibold text-amber-700'
                                  }
                                >
                                  {inst.shadePct}% shaded
                                </span>
                              </div>
                            )}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
