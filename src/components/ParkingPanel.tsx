import React from 'react';
import { Car, Clock, MapPin, X } from 'lucide-react';
import type { ParkingSpot, UnitSystem } from '@/types/geo';
import { formatDistance } from '@/core/thermal';

interface ParkingPanelProps {
  isOpen: boolean;
  onClose: () => void;
  spots: ParkingSpot[];
  selectedSpotId: string | null;
  onSelectSpot: (spot: ParkingSpot) => void;
  radiusM: number;
  onChangeRadius: (r: number) => void;
  durationMin: number;
  onChangeDuration: (m: number) => void;
  destName: string;
  units: UnitSystem;
}

const DURATION_OPTIONS = [
  { label: '30m', value: 30 },
  { label: '1h', value: 60 },
  { label: '2h', value: 120 },
  { label: '4h', value: 240 },
  { label: 'Rest of day', value: 0 },
];

const RADIUS_OPTIONS = [150, 250, 400];

export const ParkingPanel: React.FC<ParkingPanelProps> = ({
  isOpen,
  onClose,
  spots,
  selectedSpotId,
  onSelectSpot,
  radiusM,
  onChangeRadius,
  durationMin,
  onChangeDuration,
  destName,
  units,
}) => {
  if (!isOpen) return null;

  return (
    <aside className="shade-panel pointer-events-auto fixed right-3 bottom-24 z-30 flex max-h-[62vh] w-[calc(100vw-24px)] max-w-[360px] flex-col overflow-hidden rounded-2xl shadow-xl sm:right-4 sm:bottom-6">
      <div className="flex items-center justify-between border-b border-slate-200/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-600 text-white">
            <Car className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-xs font-bold text-slate-900">Shaded Parking Finder</h2>
            <p className="max-w-[210px] truncate text-[10px] text-slate-500">
              Near {destName || 'map center'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          aria-label="Close parking finder"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Controls: stay duration & radius */}
      <div className="space-y-2 border-b border-slate-200/60 bg-slate-50/70 px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 text-[10px] font-semibold text-slate-600">
            <Clock className="h-3 w-3" /> Stay length
          </span>
          <div className="flex gap-1">
            {DURATION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChangeDuration(opt.value)}
                className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition ${
                  durationMin === opt.value
                    ? 'bg-teal-700 text-white'
                    : 'bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 text-[10px] font-semibold text-slate-600">
            <MapPin className="h-3 w-3" /> Search radius
          </span>
          <div className="flex gap-1">
            {RADIUS_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onChangeRadius(r)}
                className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
                  radiusM === r
                    ? 'bg-teal-700 text-white'
                    : 'bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                {formatDistance(r, units)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Ranked parking spots list */}
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {spots.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No legal on-street parking candidates found within {formatDistance(radiusM, units)}.
            Try expanding the search radius.
          </p>
        ) : (
          spots.map((spot) => {
            const isSelected = spot.id === selectedSpotId;
            const badgeClass =
              spot.badgeKind === 'now-and-stays'
                ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                : spot.badgeKind === 'soon-and-stays'
                  ? 'bg-teal-100 text-teal-800 border-teal-200'
                  : spot.badgeKind === 'mostly-shaded'
                    ? 'bg-sky-100 text-sky-800 border-sky-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200';

            return (
              <button
                key={spot.id}
                type="button"
                onClick={() => onSelectSpot(spot)}
                className={`w-full rounded-xl border p-2.5 text-left transition ${
                  isSelected
                    ? 'border-teal-600 bg-teal-50/70 ring-1 ring-teal-500/30'
                    : 'border-slate-200/80 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-900">{spot.roadName}</div>
                    <div className="text-[10px] text-slate-500">
                      {spot.compassSide} · {formatDistance(spot.walkDistM, units)} walk
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs font-extrabold text-teal-700">
                      {Math.round(spot.futureShadePct)}%
                    </div>
                    <div className="text-[9px] font-medium text-slate-400">future shade</div>
                  </div>
                </div>

                <div className="mt-1.5 flex items-center gap-1.5">
                  <span className={`inline-block rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass}`}>
                    {spot.label}
                  </span>
                </div>

                {/* Mini future-shade timeline bar */}
                <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-amber-200/70" title="Shade timeline across your stay">
                  {spot.timeline.map((slot, idx) => (
                    <div
                      key={idx}
                      className={`h-full flex-1 ${
                        slot.shade === 'tree' || slot.shade === 'both'
                          ? 'bg-emerald-600'
                          : slot.shade === 'building'
                            ? 'bg-teal-700'
                            : 'bg-amber-300'
                      }`}
                    />
                  ))}
                </div>
                <div className="mt-0.5 flex justify-between text-[9px] text-slate-400">
                  <span>Now</span>
                  <span>+{durationMin > 0 ? `${durationMin} min` : 'Evening'}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
