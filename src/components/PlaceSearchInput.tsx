import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Loader2, MapPin, Search, X } from 'lucide-react';
import type { LngLat } from '@/types/geo';
import { searchPlaces, type GeocoderResult } from '@/data/geocoder';

interface PlaceSearchInputProps {
  value: string;
  placeholder: string;
  markerColor: 'emerald' | 'rose';
  biasCenter: LngLat;
  onSelectPlace: (coord: LngLat, label: string) => void;
  onClear?: () => void;
  onUseGps?: () => void;
  isGpsLoading?: boolean;
}

export const PlaceSearchInput: React.FC<PlaceSearchInputProps> = ({
  value,
  placeholder,
  markerColor,
  biasCenter,
  onSelectPlace,
  onClear,
  onUseGps,
  isGpsLoading,
}) => {
  const [query, setQuery] = useState(value);
  const [results, setResults] = useState<GeocoderResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const userTypingRef = useRef(false);

  useEffect(() => {
    if (!userTypingRef.current) {
      setQuery(value);
    }
  }, [value]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        userTypingRef.current = false;
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    if (!userTypingRef.current || query.trim().length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const hits = await searchPlaces(query, biasCenter, controller.signal);
        setResults(hits);
        setOpen(true);
      } catch {
        if (!controller.signal.aborted) setResults([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 280);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, biasCenter]);

  return (
    <div ref={containerRef} className="relative">
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-2.5 py-2 shadow-xs transition focus-within:border-teal-600 focus-within:ring-2 focus-within:ring-teal-500/20">
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
            markerColor === 'emerald'
              ? 'bg-emerald-100 text-emerald-700'
              : 'bg-rose-100 text-rose-700'
          }`}
        >
          {markerColor === 'emerald' ? (
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
          ) : (
            <MapPin className="h-3.5 w-3.5" />
          )}
        </span>
        <input
          type="text"
          value={query}
          onChange={(e) => {
            userTypingRef.current = true;
            setQuery(e.target.value);
          }}
          onFocus={() => {
            if (results.length > 0) setOpen(true);
          }}
          placeholder={placeholder}
          className="w-full bg-transparent text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none"
        />
        {loading && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-400" />}
        {!loading && query && onClear && (
          <button
            type="button"
            onClick={() => {
              userTypingRef.current = false;
              setQuery('');
              setResults([]);
              setOpen(false);
              onClear();
            }}
            className="rounded-md p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            title="Clear"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        {onUseGps && (
          <button
            type="button"
            onClick={onUseGps}
            disabled={isGpsLoading}
            className="rounded-lg p-1 text-slate-500 transition hover:bg-teal-50 hover:text-teal-700 disabled:opacity-40"
            title="Use my GPS location"
          >
            {isGpsLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Crosshair className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>

      {open && results.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          {results.map((hit) => (
            <button
              key={hit.id}
              type="button"
              onClick={() => {
                userTypingRef.current = false;
                setQuery(hit.label);
                setOpen(false);
                onSelectPlace(hit.coord, hit.label);
              }}
              className="flex w-full items-start gap-2.5 border-b border-slate-100 px-3 py-2 text-left transition last:border-b-0 hover:bg-teal-50/70"
            >
              <Search className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-slate-800">{hit.label}</div>
                {hit.secondary && (
                  <div className="truncate text-xs text-slate-500">{hit.secondary}</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
