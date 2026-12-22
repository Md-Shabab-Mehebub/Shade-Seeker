import React from 'react';
import { Building2, CheckCircle2, Moon, Sun, Trees, X } from 'lucide-react';
import type { SidePreference, StreetSideComparison, UnitSystem } from '@/types/geo';
import { formatTempDelta } from '@/core/thermal';

interface StreetSideInspectorProps {
  comparison: StreetSideComparison;
  currentHour: number;
  units: UnitSystem;
  onChooseSide: (side: SidePreference) => void;
  onClose: () => void;
}

export const StreetSideInspector: React.FC<StreetSideInspectorProps> = ({
  comparison,
  currentHour,
  units,
  onChooseSide,
  onClose,
}) => {
  const { current, hourly } = comparison;
  const chartW = 292;
  const chartH = 74;
  const padL = 22;
  const padB = 16;
  const plotW = chartW - padL - 6;
  const plotH = chartH - padB - 6;

  const toX = (idx: number) => padL + (idx / Math.max(1, hourly.length - 1)) * plotW;
  const toY = (pct: number) => 6 + plotH - (pct / 100) * plotH;

  const leftLine = hourly.map((h, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(h.leftShadePct).toFixed(1)}`).join(' ');
  const rightLine = hourly.map((h, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(h.rightShadePct).toFixed(1)}`).join(' ');

  const clampedHour = Math.max(6, Math.min(20, currentHour));
  const curX = padL + ((clampedHour - 6) / 14) * plotW;

  return (
    <div className="shade-panel pointer-events-auto w-full max-w-[336px] rounded-2xl p-3.5 text-slate-800">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
            Side-of-Road Comparison
          </div>
          <h3 className="font-display text-sm font-extrabold text-slate-900">
            {comparison.roadName}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          aria-label="Close street comparison"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Side-by-side cards */}
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <SideMetricCard
          title="Left Side"
          compass={comparison.leftCompassLabel}
          shadePct={current.leftShadePct}
          treePct={current.leftTreePct}
          buildingPct={current.leftBuildingPct}
          isBest={current.recommended === 'left'}
          isNight={current.recommended === 'night'}
          accentColor="emerald"
          onPick={() => onChooseSide('left')}
        />
        <SideMetricCard
          title="Right Side"
          compass={comparison.rightCompassLabel}
          shadePct={current.rightShadePct}
          treePct={current.rightTreePct}
          buildingPct={current.rightBuildingPct}
          isBest={current.recommended === 'right'}
          isNight={current.recommended === 'night'}
          accentColor="sky"
          onPick={() => onChooseSide('right')}
        />
      </div>

      {current.recommended !== 'night' && current.feelsLikeDiffC >= 0.2 && (
        <div className="mt-2 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-900">
          Recommended side is est.{' '}
          <strong className="font-bold">
            {formatTempDelta(-current.feelsLikeDiffC, units)} cooler
          </strong>{' '}
          right now.
        </div>
      )}

      {current.recommended === 'night' && (
        <div className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-100">
          <Moon className="h-3 w-3" /> Nighttime — both sides shaded
        </div>
      )}

      {/* Hourly Shade-Flip SVG Chart */}
      <div className="mt-3">
        <div className="mb-1 flex items-center justify-between text-[10px] font-semibold text-slate-500">
          <span>Hourly Shade Flip (6 AM – 8 PM)</span>
          <span className="inline-flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-emerald-700">
              <span className="h-1.5 w-2.5 rounded-full bg-emerald-600" /> L
            </span>
            <span className="inline-flex items-center gap-1 text-sky-700">
              <span className="h-1.5 w-2.5 rounded-full bg-sky-600" /> R
            </span>
          </span>
        </div>

        <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full overflow-visible rounded-lg bg-slate-50 p-1">
          {[0, 50, 100].map((pct) => (
            <g key={pct}>
              <line
                x1={padL}
                x2={chartW - 6}
                y1={toY(pct)}
                y2={toY(pct)}
                stroke="#cbd5e1"
                strokeDasharray={pct === 50 ? '2 2' : undefined}
                strokeWidth="0.7"
              />
              <text x={padL - 4} y={toY(pct) + 3} fontSize="7.5" textAnchor="end" fill="#64748b">
                {pct}%
              </text>
            </g>
          ))}
          <line
            x1={curX}
            x2={curX}
            y1={4}
            y2={chartH - padB}
            stroke="#f59e0b"
            strokeWidth="1.5"
            strokeDasharray="3 2"
          />
          <path d={leftLine} fill="none" stroke="#059669" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d={rightLine} fill="none" stroke="#0284c7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          {[6, 9, 12, 15, 18, 20].map((hr) => {
            const x = padL + ((hr - 6) / 14) * plotW;
            const lbl = hr === 12 ? '12p' : hr > 12 ? `${hr - 12}p` : `${hr}a`;
            return (
              <text key={hr} x={x} y={chartH - 3} fontSize="7.5" textAnchor="middle" fill="#64748b">
                {lbl}
              </text>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

const SideMetricCard: React.FC<{
  title: string;
  compass: string;
  shadePct: number;
  treePct: number;
  buildingPct: number;
  isBest: boolean;
  isNight: boolean;
  accentColor: 'emerald' | 'sky';
  onPick: () => void;
}> = ({ title, compass, shadePct, treePct, buildingPct, isBest, isNight, accentColor, onPick }) => {
  const ringClass = isBest
    ? accentColor === 'emerald'
      ? 'border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500/30'
      : 'border-sky-500 bg-sky-50/70 ring-1 ring-sky-500/30'
    : 'border-slate-200 bg-white';

  return (
    <div className={`flex flex-col rounded-xl border p-2.5 ${ringClass}`}>
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-bold text-slate-900">{title}</span>
        {isBest && !isNight && (
          <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[8px] font-bold text-white">
            <CheckCircle2 className="h-2.5 w-2.5" /> Best
          </span>
        )}
      </div>
      <div className="text-[10px] font-medium text-slate-500">{compass}</div>
      <div className="mt-1.5 font-display text-lg font-extrabold leading-none text-slate-900 tabular-nums">
        {shadePct}%
        <span className="ml-1 text-[10px] font-medium text-slate-500">shade</span>
      </div>
      <div className="mt-1.5 flex items-center gap-2 text-[9.5px] text-slate-600">
        <span className="inline-flex items-center gap-0.5">
          <Trees className="h-2.5 w-2.5 text-emerald-700" /> {treePct}%
        </span>
        <span className="inline-flex items-center gap-0.5">
          <Building2 className="h-2.5 w-2.5 text-sky-700" /> {buildingPct}%
        </span>
        <span className="inline-flex items-center gap-0.5">
          <Sun className="h-2.5 w-2.5 text-amber-500" /> {Math.max(0, 100 - shadePct)}%
        </span>
      </div>
      <button
        type="button"
        onClick={onPick}
        className="mt-2 rounded-lg bg-slate-900/5 py-1 text-[10px] font-bold text-slate-800 transition hover:bg-teal-700 hover:text-white"
      >
        Bias Route {title.split(' ')[0]}
      </button>
    </div>
  );
};
