import React from 'react';
import { Box, Eye, EyeOff, Layers, LocateFixed, Minus, Plus, Route, Trees } from 'lucide-react';
import type { MapStyleId } from '@/types/geo';

interface LayerControlsProps {
  mapStyle: MapStyleId;
  onChangeStyle: (style: MapStyleId) => void;
  is3D: boolean;
  onToggle3D: () => void;
  showShadows: boolean;
  onToggleShadows: () => void;
  showTrees: boolean;
  onToggleTrees: () => void;
  showRibbons: boolean;
  onToggleRibbons: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onLocateMe: () => void;
}

export const LayerControls: React.FC<LayerControlsProps> = ({
  mapStyle,
  onChangeStyle,
  is3D,
  onToggle3D,
  showShadows,
  onToggleShadows,
  showTrees,
  onToggleTrees,
  showRibbons,
  onToggleRibbons,
  onZoomIn,
  onZoomOut,
  onLocateMe,
}) => {
  const [open, setOpen] = React.useState(false);

  return (
    <div className="pointer-events-auto flex flex-col items-end gap-2">
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className={`shade-panel flex h-10 w-10 items-center justify-center rounded-xl transition ${
            open ? 'text-teal-700 ring-2 ring-teal-500/40' : 'text-slate-700 hover:bg-white'
          }`}
          title="Map styles & shade layers"
        >
          <Layers className="h-4.5 w-4.5" />
        </button>

        {open && (
          <div className="shade-panel absolute bottom-0 right-12 w-52 rounded-2xl p-3 text-xs">
            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Basemap
            </div>
            <div className="mb-3 grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
              {(
                [
                  { id: 'liberty', label: 'Street' },
                  { id: 'satellite', label: 'Sat' },
                  { id: 'bright', label: 'Light' },
                  { id: 'dark', label: 'Dark' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onChangeStyle(s.id)}
                  className={`rounded-lg py-1 text-[11px] font-semibold transition ${
                    mapStyle === s.id
                      ? 'bg-white text-teal-800 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Shade Layers
            </div>
            <div className="flex flex-col gap-1">
              <ToggleRow
                icon={showShadows ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                label="Ground Shadows"
                active={showShadows}
                onClick={onToggleShadows}
              />
              <ToggleRow
                icon={<Trees className="h-3.5 w-3.5" />}
                label="Tree Canopy"
                active={showTrees}
                onClick={onToggleTrees}
              />
              <ToggleRow
                icon={<Route className="h-3.5 w-3.5" />}
                label="Side-of-Road Overlay"
                active={showRibbons}
                onClick={onToggleRibbons}
              />
              <ToggleRow
                icon={<Box className="h-3.5 w-3.5" />}
                label="3D Buildings"
                active={is3D}
                onClick={onToggle3D}
              />
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onToggle3D}
        className={`flex h-10 w-10 items-center justify-center rounded-xl text-[11px] font-extrabold shadow-md transition ${
          is3D
            ? 'border border-teal-800 bg-teal-700 text-white hover:bg-teal-800'
            : 'shade-panel text-slate-800 hover:bg-white'
        }`}
        title="Toggle 3D tilt view"
      >
        3D
      </button>

      <button
        type="button"
        onClick={onLocateMe}
        className="shade-panel flex h-10 w-10 items-center justify-center rounded-xl text-slate-700 transition hover:bg-white hover:text-teal-700"
        title="Center on my location"
      >
        <LocateFixed className="h-4 w-4" />
      </button>

      <div className="shade-panel flex flex-col overflow-hidden rounded-xl">
        <button
          type="button"
          onClick={onZoomIn}
          className="flex h-9 w-10 items-center justify-center border-b border-slate-200/70 text-slate-700 transition hover:bg-white"
          title="Zoom in"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onZoomOut}
          className="flex h-9 w-10 items-center justify-center text-slate-700 transition hover:bg-white"
          title="Zoom out"
        >
          <Minus className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

const ToggleRow: React.FC<{
  icon: React.ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
}> = ({ icon, label, active, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex items-center justify-between rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
      active ? 'bg-teal-50 text-teal-900' : 'text-slate-500 hover:bg-slate-50'
    }`}
  >
    <span className="inline-flex items-center gap-1.5">
      {icon}
      {label}
    </span>
    <span
      className={`h-3.5 w-6 rounded-full p-0.5 transition ${
        active ? 'bg-teal-600' : 'bg-slate-300'
      }`}
    >
      <span
        className={`block h-2.5 w-2.5 rounded-full bg-white shadow-xs transition ${
          active ? 'translate-x-2.5' : 'translate-x-0'
        }`}
      />
    </span>
  </button>
);
