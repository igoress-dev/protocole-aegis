import { memo } from 'react';
import { formatLatLngPair } from '../game/rules';
import type { MissionLocation, OpticalMode } from '../game/types';

interface AttributionBarProps {
  attributions: string;
  tilesLoaded: boolean;
  opticalMode: OpticalMode;
  location: MissionLocation;
}

export const AttributionBar = memo(function AttributionBar({
  attributions,
  tilesLoaded,
  opticalMode,
  location,
}: AttributionBarProps) {
  const isDay = opticalMode === 'day';
  const coords = formatLatLngPair(location.lat, location.lng);

  return (
    <div
      className={`pointer-events-auto fixed bottom-0 left-0 right-0 z-30 flex items-center justify-between px-2.5 py-0.5 text-[9.5px] tracking-wide ${
        isDay
          ? 'bg-[#08101c]/80 text-slate-200 border-t border-white/15'
          : 'bg-[#050810]/85 text-slate-400 border-t border-cyan-400/15'
      }`}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="font-semibold tracking-tight text-[10px] shrink-0 text-white">
          Google
        </span>
        <span className="text-slate-500 shrink-0">|</span>
        <span className="truncate" title={attributions}>
          {tilesLoaded
            ? `Données 3D : ${attributions}`
            : attributions}
        </span>
      </div>

      <div className="hidden sm:flex items-center gap-2.5 shrink-0 ml-3 font-mono-num text-[9.5px] text-slate-400">
        <span>{coords.combined}</span>
        <a
          href="https://cloud.google.com/maps-platform/terms?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-cyan-300 underline decoration-slate-600 underline-offset-2"
        >
          Conditions Google Maps
        </a>
      </div>
    </div>
  );
});
