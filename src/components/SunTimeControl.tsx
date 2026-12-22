import React from 'react';
import {
  CloudSun,
  Compass,
  Droplets,
  Moon,
  Pause,
  Play,
  Sun,
  Sunrise,
  Trees,
} from 'lucide-react';
import type { SunState, UnitSystem } from '@/types/geo';
import { formatMinutesToClock, getSunDirectionLabel } from '@/core/solar';

interface SunTimeControlProps {
  dateStr: string;
  minutesFromMidnight: number;
  sun: SunState | null;
  isPlaying: boolean;
  onChangeDateStr: (dateStr: string) => void;
  onChangeMinutes: (mins: number) => void;
  onTogglePlay: () => void;
  onPresetNow: () => void;
  onPresetPeakToday: () => void;
  onPresetSummerPeak: () => void;
  units: UnitSystem;
}

export const SunTimeControl: React.FC<SunTimeControlProps> = ({
  dateStr,
  minutesFromMidnight,
  sun,
  isPlaying,
  onChangeDateStr,
  onChangeMinutes,
  onTogglePlay,
  onPresetNow,
  onPresetPeakToday,
  onPresetSummerPeak,
}) => {
  const isNight = sun?.isNight ?? false;
  const sunDir = sun ? getSunDirectionLabel(sun.compassAzimuthDeg) : '—';

  return (
    <div className="shade-panel pointer-events-auto flex w-full max-w-[660px] flex-col gap-2 rounded-2xl px-3.5 py-2.5 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm transition hover:bg-amber-600 active:scale-95"
            title={isPlaying ? 'Pause sun sweep' : 'Animate shadows across the day'}
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3.5 w-3.5" />}
          </button>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="font-display text-sm font-bold text-slate-900 tabular-nums">
                {formatMinutesToClock(minutesFromMidnight)}
              </span>
              {isNight ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-100">
                  <Moon className="h-2.5 w-2.5" /> Night
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  <Sun className="h-2.5 w-2.5" /> {Math.round(sun?.altitudeDeg ?? 0)}° {sunDir}
                </span>
              )}
            </div>
            <div className="hidden items-center gap-2 text-[10px] text-slate-500 sm:flex">
              <span className="inline-flex items-center gap-0.5">
                <Compass className="h-2.5 w-2.5" /> Shadows shift live as you drag
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="date"
            value={dateStr}
            onChange={(e) => e.target.value && onChangeDateStr(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 focus:border-teal-600 focus:outline-none"
            aria-label="Simulation date"
          />
          <button
            type="button"
            onClick={onPresetNow}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-teal-500 hover:bg-teal-50 hover:text-teal-800"
          >
            Now
          </button>
          <button
            type="button"
            onClick={onPresetPeakToday}
            className="hidden rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-amber-500 hover:bg-amber-50 hover:text-amber-800 sm:inline-flex items-center gap-1"
          >
            <Sunrise className="h-3 w-3" /> 2 PM
          </button>
          <button
            type="button"
            onClick={onPresetSummerPeak}
            className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 px-2.5 py-1 text-[11px] font-semibold text-white shadow-xs transition hover:brightness-105"
          >
            <Trees className="h-3 w-3" /> Summer Peak
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2.5">
        <span className="shrink-0 whitespace-nowrap text-[10px] font-semibold text-slate-500">
          5 AM
        </span>
        <input
          type="range"
          min={300}
          max={1290}
          step={5}
          value={Math.max(300, Math.min(1290, minutesFromMidnight))}
          onChange={(e) => onChangeMinutes(Number(e.target.value))}
          className="sun-slider min-w-0 flex-1 cursor-pointer"
          aria-label="Time of day"
        />
        <span className="shrink-0 whitespace-nowrap text-right text-[10px] font-semibold text-slate-500">
          9:30 PM
        </span>
      </div>

      {/* Tiny inline color legend */}
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 text-[10px] font-medium text-slate-600">
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-emerald-600" /> Tree Shade
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-sky-700" /> Building Shade
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-amber-500" /> Direct Sun
        </span>
        <span className="hidden items-center gap-1 text-slate-400 sm:inline-flex">
          <CloudSun className="h-3 w-3" />
          <Droplets className="h-3 w-3" />
          Click any street to compare sides
        </span>
      </div>
    </div>
  );
};
