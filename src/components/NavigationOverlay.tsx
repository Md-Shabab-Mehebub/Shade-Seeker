import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Building2,
  CornerUpLeft,
  CornerUpRight,
  Pause,
  Play,
  Square,
  Sun,
  Trees,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { RouteInstruction, RouteOption, ShadeKind, UnitSystem } from '@/types/geo';
import { formatDistance } from '@/core/thermal';

interface NavigationOverlayProps {
  route: RouteOption;
  progressRatio: number; // 0 -> 1
  currentShade: ShadeKind;
  activeInstruction: RouteInstruction | null;
  isPlaying: boolean;
  speedMultiplier: number;
  onTogglePlay: () => void;
  onCycleSpeed: () => void;
  onStop: () => void;
  units: UnitSystem;
}

export const NavigationOverlay: React.FC<NavigationOverlayProps> = ({
  route,
  progressRatio,
  currentShade,
  activeInstruction,
  isPlaying,
  speedMultiplier,
  onTogglePlay,
  onCycleSpeed,
  onStop,
  units,
}) => {
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const lastSpokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (!voiceEnabled || !activeInstruction?.text) return;
    if (lastSpokenRef.current === activeInstruction.text) return;
    lastSpokenRef.current = activeInstruction.text;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(activeInstruction.text);
      utter.rate = 1.0;
      window.speechSynthesis.speak(utter);
    }
  }, [activeInstruction?.text, voiceEnabled]);

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const remainingM = Math.max(0, route.metrics.distanceM * (1 - progressRatio));
  const shadeMeta =
    currentShade === 'tree' || currentShade === 'both'
      ? { label: 'In Tree Shade · Coolest', cls: 'bg-emerald-600 text-white', icon: <Trees className="h-3.5 w-3.5" /> }
      : currentShade === 'building'
        ? { label: 'In Building Shade', cls: 'bg-sky-700 text-white', icon: <Building2 className="h-3.5 w-3.5" /> }
        : { label: 'Direct Sun Ahead', cls: 'bg-amber-500 text-white', icon: <Sun className="h-3.5 w-3.5" /> };

  return (
    <div className="pointer-events-auto flex w-full max-w-[440px] flex-col gap-2">
      {/* Top maneuver banner */}
      <div className="rounded-2xl bg-slate-900/95 p-3.5 text-white shadow-2xl backdrop-blur-md">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-600">
            {activeInstruction?.kind === 'cross-side' ? (
              <ArrowLeftRight className="h-5 w-5" />
            ) : activeInstruction?.kind === 'turn-left' ? (
              <CornerUpLeft className="h-5 w-5" />
            ) : activeInstruction?.kind === 'turn-right' ? (
              <CornerUpRight className="h-5 w-5" />
            ) : (
              <ArrowRight className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-teal-300">
              {route.label} · {formatDistance(remainingM, units)} left
            </div>
            <div className="mt-0.5 text-sm font-bold leading-snug">
              {activeInstruction?.text ?? 'Follow the highlighted shaded side'}
            </div>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${shadeMeta.cls}`}>
            {shadeMeta.icon}
            {shadeMeta.label}
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setVoiceEnabled((v) => {
                  if (v && typeof window !== 'undefined' && 'speechSynthesis' in window) {
                    window.speechSynthesis.cancel();
                  }
                  return !v;
                });
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/15 hover:bg-white/25"
              title={voiceEnabled ? 'Mute voice guidance' : 'Unmute voice guidance'}
              aria-label={voiceEnabled ? 'Mute voice guidance' : 'Unmute voice guidance'}
            >
              {voiceEnabled ? <Volume2 className="h-3.5 w-3.5 text-teal-300" /> : <VolumeX className="h-3.5 w-3.5 text-slate-400" />}
            </button>
            <button
              type="button"
              onClick={onCycleSpeed}
              className="rounded-lg bg-white/10 px-2 py-1 text-[11px] font-bold text-white hover:bg-white/20"
              title="Change simulation speed"
            >
              {speedMultiplier}×
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/15 hover:bg-white/25"
              title={isPlaying ? 'Pause' : 'Resume'}
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onStop}
              className="flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-xs font-bold text-white hover:bg-rose-700"
            >
              <Square className="h-3 w-3 fill-current" /> Exit
            </button>
          </div>
        </div>

        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
          <div
            className="h-full rounded-full bg-teal-400 transition-all duration-150"
            style={{ width: `${Math.round(progressRatio * 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
};
