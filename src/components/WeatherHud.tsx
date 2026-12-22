import React, { useState } from 'react';
import { ChevronDown, Cloud, Database, Info, MapPin, Sun, Thermometer, Trees, Wind } from 'lucide-react';
import type { CityPreset, OsmCoverageStats, ThermalSummary, UnitSystem, WeatherConditions } from '@/types/geo';
import { formatTemp, formatTempDelta } from '@/core/thermal';

interface WeatherHudProps {
  presets: CityPreset[];
  activePresetId: string | null;
  onSelectPreset: (preset: CityPreset) => void;
  weather: WeatherConditions | null;
  thermal: ThermalSummary;
  stats: OsmCoverageStats | null;
  units: UnitSystem;
  onToggleUnits: () => void;
  loadingLabel: string | null;
}

export const WeatherHud: React.FC<WeatherHudProps> = ({
  presets,
  activePresetId,
  onSelectPreset,
  weather,
  thermal,
  stats,
  units,
  onToggleUnits,
  loadingLabel,
}) => {
  const [presetOpen, setPresetOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const activePreset = presets.find((p) => p.id === activePresetId);

  return (
    <div className="pointer-events-auto flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/* City Preset Switcher */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setPresetOpen((v) => !v)}
            className="shade-panel flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-white"
          >
            <MapPin className="h-3.5 w-3.5 text-teal-700" />
            <span className="max-w-[140px] truncate">{activePreset?.name ?? 'Custom Area'}</span>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>

          {presetOpen && (
            <div className="absolute right-0 top-full z-50 mt-1.5 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
              <div className="border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Jump to city
              </div>
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setPresetOpen(false);
                    onSelectPreset(p);
                  }}
                  className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs transition hover:bg-teal-50 ${
                    p.id === activePresetId ? 'bg-teal-50/70 font-semibold text-teal-900' : 'text-slate-700'
                  }`}
                >
                  <div>
                    <div>{p.name}</div>
                    <div className="text-[10px] font-normal text-slate-500">{p.region}</div>
                  </div>
                  {p.hasBundledSnapshot && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700">
                      Instant
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Unit Toggle */}
        <button
          type="button"
          onClick={onToggleUnits}
          className="shade-panel rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 transition hover:bg-white"
          title="Switch Metric / Imperial units"
        >
          {units === 'metric' ? '°C / km' : '°F / mi'}
        </button>

        {/* Live Heat & Shade Delta Card */}
        <div className="shade-panel flex items-center gap-3 rounded-xl px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <Thermometer className="h-4 w-4 text-orange-500" />
            <div>
              <div className="flex items-center gap-1 text-xs font-bold text-slate-900 tabular-nums">
                <span>Sun {formatTemp(thermal.feelsLikeSunC, units)}</span>
                <span className="text-slate-300">·</span>
                <span className="text-emerald-700">
                  Shade {formatTemp(thermal.feelsLikeTreeShadeC, units)}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[10px] text-slate-500">
                <span className="inline-flex items-center gap-0.5">
                  <Sun className="h-2.5 w-2.5 text-amber-500" /> UV {thermal.uvAtTime.toFixed(0)}
                </span>
                {weather && (
                  <>
                    <span className="inline-flex items-center gap-0.5">
                      <Cloud className="h-2.5 w-2.5" /> {Math.round(weather.cloudCoverPct)}%
                    </span>
                    <span className="inline-flex items-center gap-0.5">
                      <Wind className="h-2.5 w-2.5" /> {Math.round(weather.windKmh)} km/h
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {thermal.maxCoolingC > 0.2 && (
            <div className="hidden rounded-lg bg-emerald-50 px-2 py-1 text-center sm:block">
              <div className="text-[11px] font-bold text-emerald-700 tabular-nums">
                {formatTempDelta(-thermal.maxCoolingC, units)}
              </div>
              <div className="text-[9px] font-semibold text-emerald-600">Est. cooler</div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setInfoOpen((v) => !v)}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title="Data sources & coverage"
          >
            <Info className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Status pill when loading OSM */}
      {loadingLabel && (
        <div className="shade-panel inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-medium text-teal-800">
          <span className="h-2 w-2 animate-pulse rounded-full bg-teal-600" />
          {loadingLabel}
        </div>
      )}

      {/* Expandable Data Transparency & Coverage Card */}
      {infoOpen && stats && (
        <div className="shade-panel w-72 rounded-2xl p-3 text-xs text-slate-700">
          <div className="mb-2 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-bold text-slate-900">
              <Database className="h-3.5 w-3.5 text-teal-700" /> Data Coverage
            </span>
            <button
              type="button"
              onClick={() => setInfoOpen(false)}
              className="text-[10px] font-semibold text-slate-400 hover:text-slate-700"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-lg bg-slate-50 p-2">
              <div className="text-slate-500">Buildings</div>
              <div className="font-bold text-slate-900">{stats.buildingCount.toLocaleString()}</div>
              <div className="text-[10px] text-slate-500">
                {stats.measuredHeightPct}% measured · {stats.levelsHeightPct}% levels
              </div>
            </div>
            <div className="rounded-lg bg-emerald-50/70 p-2">
              <div className="inline-flex items-center gap-1 text-emerald-700">
                <Trees className="h-3 w-3" /> Tree Canopy
              </div>
              <div className="font-bold text-emerald-950">
                {stats.canopyPct !== undefined
                  ? `${stats.canopyPct}% cover`
                  : (stats.treeCount + stats.treeRowCount + stats.woodCount).toLocaleString()}
              </div>
              <div className="text-[10px] text-emerald-700">
                {stats.canopySource ? '1m satellite CHM' : `${stats.treeCount} nodes · ${stats.woodCount} woods`}
              </div>
            </div>
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            Weather: <strong>{weather?.sourceLabel ?? 'Estimating'}</strong>. Map & obstacles from © OpenStreetMap contributors.
            Feels-like savings are informational comfort estimates, not medical heat-safety advice.
          </p>
        </div>
      )}
    </div>
  );
};
