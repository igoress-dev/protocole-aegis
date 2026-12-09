import { memo } from 'react';
import { TURRET_SPECS, formatLatLngPair, formatTimerMMSS } from '../game/rules';
import type {
  CameraMode,
  HudSnapshot,
  OpticalMode,
  TurretType,
} from '../game/types';
import { TacticalRadar } from './TacticalRadar';

interface HUDProps {
  hud: HudSnapshot;
  onSelectTurret: (type: TurretType | null) => void;
  onTriggerMissiles: () => void;
  onTriggerEmp: () => void;
  onCycleOptical: () => void;
  onCycleCameraMode: () => void;
  onOpenSettings: () => void;
  onSkipPrep: () => void;
  onToggleMute: () => void;
  onTogglePause: () => void;
  onZoom: (dir: 'in' | 'out') => void;
  onOrbit: (deltaDeg: number) => void;
  onResetCamera: () => void;
  onPanToWorld: (x: number, z: number) => void;
}

const OPTICAL_LABELS: Record<OpticalMode, { label: string; short: string }> = {
  night: { label: 'NUIT', short: 'NUIT' },
  flir: { label: 'FLIR', short: 'FLIR' },
  day: { label: 'JOUR', short: 'JOUR' },
};

const CAMERA_MODE_LABELS: Record<
  CameraMode,
  { label: string; short: string; isAuto: boolean }
> = {
  'auto-tactical': { label: 'AUTO', short: 'AUTO', isAuto: true },
  'auto-cinematic': { label: 'CINÉ', short: 'CINÉ', isAuto: true },
  'free-rts': { label: 'LIBRE', short: 'LIBRE', isAuto: false },
};

function RadialCooldownRing({
  cooldown,
  maxCooldown,
  color,
}: {
  cooldown: number;
  maxCooldown: number;
  color: string;
}) {
  const ratio =
    maxCooldown > 0 ? Math.max(0, Math.min(1, cooldown / maxCooldown)) : 0;
  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - ratio);

  return (
    <svg
      className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
      viewBox="0 0 36 36"
      aria-hidden="true"
    >
      <circle
        cx="18"
        cy="18"
        r={radius}
        fill="none"
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="2.2"
      />
      {ratio > 0 ? (
        <circle
          cx="18"
          cy="18"
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth="2.6"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="butt"
        />
      ) : (
        <circle
          cx="18"
          cy="18"
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeOpacity="0.85"
        />
      )}
    </svg>
  );
}

function FlirViewfinderOverlay({
  altitude,
  pitchDeg,
  heading,
  zoomFactor,
  lat,
  lng,
}: {
  altitude: number;
  pitchDeg: number;
  heading: number;
  zoomFactor: number;
  lat: number;
  lng: number;
}) {
  const ticks = [-3, -2, -1, 0, 1, 2, 3];
  const coords = formatLatLngPair(lat, lng);

  return (
    <div className="pointer-events-none fixed inset-0 flir-scanlines">
      <div className="absolute top-2.5 left-2.5 w-5 h-5 border-t border-l border-amber-300/60" />
      <div className="absolute top-2.5 right-2.5 w-5 h-5 border-t border-r border-amber-300/60" />
      <div className="absolute bottom-7 left-2.5 w-5 h-5 border-b border-l border-amber-300/60" />
      <div className="absolute bottom-7 right-2.5 w-5 h-5 border-b border-r border-amber-300/60" />

      <div className="absolute bottom-8 right-4 font-mono-num text-[9.5px] tracking-[0.2em] text-amber-200/90 uppercase">
        OPTIQUE : <span className="text-amber-300 font-bold">FLIR IR</span> [T]
      </div>

      <div className="hidden md:flex flex-col items-start gap-2 absolute left-4 top-1/2 -translate-y-1/2 font-mono-num text-[9.5px] text-amber-200/80">
        <div className="leading-tight">
          <div>ALT: {altitude}m</div>
          <div>INCL: -{pitchDeg}°</div>
        </div>
        <div className="flex flex-col gap-1 py-0.5">
          {ticks.map((t) => (
            <div
              key={`l-${t}`}
              className="h-px bg-amber-300/55"
              style={{ width: t === 0 ? 14 : t % 2 === 0 ? 10 : 6 }}
            />
          ))}
        </div>
        <div className="leading-tight text-amber-300/75">
          <div>WHOT · IR</div>
          <div>ZOOM: {zoomFactor.toFixed(1)}x</div>
        </div>
      </div>

      <div className="hidden md:flex flex-col items-end gap-2 absolute right-4 top-1/2 -translate-y-1/2 font-mono-num text-[9.5px] text-amber-200/80 text-right">
        <div className="leading-tight">
          <div>CAP: {String(heading).padStart(3, '0')}°</div>
          <div>ZOOM: {zoomFactor.toFixed(1)}x</div>
        </div>
        <div className="flex flex-col items-end gap-1 py-0.5">
          {ticks.map((t) => (
            <div
              key={`r-${t}`}
              className="h-px bg-amber-300/55"
              style={{ width: t === 0 ? 14 : t % 2 === 0 ? 10 : 6 }}
            />
          ))}
        </div>
        <div className="leading-tight text-amber-300/75">
          <div>{coords.latStr}</div>
          <div>{coords.lngStr}</div>
        </div>
      </div>

      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 opacity-45">
        <svg width="210" height="72" viewBox="0 0 260 84" fill="none" aria-hidden="true">
          <line x1="0" y1="42" x2="88" y2="42" stroke="#FFD080" strokeWidth="0.8" strokeOpacity="0.55" />
          <line x1="172" y1="42" x2="260" y2="42" stroke="#FFD080" strokeWidth="0.8" strokeOpacity="0.55" />
          <path d="M98 22V10H112M148 10H162V22M162 62V74H148M112 74H98V62" stroke="#FFD080" strokeWidth="1.2" />
          <line x1="130" y1="29" x2="130" y2="38" stroke="#FFD080" strokeWidth="1.1" />
          <line x1="130" y1="46" x2="130" y2="55" stroke="#FFD080" strokeWidth="1.1" />
          <line x1="117" y1="42" x2="126" y2="42" stroke="#FFD080" strokeWidth="1.1" />
          <line x1="134" y1="42" x2="143" y2="42" stroke="#FFD080" strokeWidth="1.1" />
        </svg>
      </div>
    </div>
  );
}

export const HUD = memo(function HUD({
  hud,
  onSelectTurret,
  onTriggerMissiles,
  onTriggerEmp,
  onCycleOptical,
  onCycleCameraMode,
  onOpenSettings,
  onSkipPrep,
  onToggleMute,
  onTogglePause,
  onZoom,
  onOrbit,
  onResetCamera,
  onPanToWorld,
}: HUDProps) {
  const panelClass =
    hud.opticalMode === 'flir'
      ? 'aegis-panel-flir'
      : hud.opticalMode === 'day'
        ? 'aegis-panel-day'
        : 'aegis-panel';

  const hpPct = Math.max(
    0,
    Math.min(100, Math.round((hud.hqHp / hud.hqMaxHp) * 100))
  );
  const hpColor =
    hud.opticalMode === 'flir'
      ? '#FFB84D'
      : hpPct <= 35
        ? '#FF2A4B'
        : '#00F0FF';

  const gatling = TURRET_SPECS.gatling;
  const mortar = TURRET_SPECS.mortar;
  const canAffordGatling = hud.energy >= gatling.cost;
  const canAffordMortar = hud.energy >= mortar.cost;

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between">
      {hud.opticalMode === 'flir' && (
        <FlirViewfinderOverlay
          altitude={hud.cameraAltitude}
          pitchDeg={hud.cameraPitchDeg}
          heading={hud.cameraHeading}
          zoomFactor={hud.cameraZoomFactor}
          lat={hud.location.lat}
          lng={hud.location.lng}
        />
      )}

      {hpPct <= 30 && (
        <div
          className="pointer-events-none fixed inset-0"
          style={{
            boxShadow: 'inset 0 0 80px rgba(255, 42, 75, 0.34)',
          }}
        />
      )}

      {/* TOP ROW: Compact Status & Score Anchored Top-Left (Center 100% Unobstructed) + Compact Controls Top-Right */}
      <div className="relative w-full">
        {/* TOP-LEFT COMPACT TACTICAL STATUS, SCORE, BOSS BAR & TRANSMISSION */}
        <div
          data-testid="hud-status-left"
          className="absolute top-2.5 left-2.5 flex flex-col items-start gap-1 max-w-[calc(100vw-260px)]"
        >
          <div
            className={`pointer-events-auto ${panelClass} aegis-chamfer-sm flex flex-wrap items-center gap-2 sm:gap-3 px-2.5 py-1`}
          >
            {/* Level */}
            <div className="flex items-baseline gap-1">
              <span className="font-display text-[8.5px] uppercase tracking-wider text-slate-400">
                NIV
              </span>
              <span className="font-mono-num text-[11px] font-bold text-white">
                {hud.wave}/{hud.totalWaves}
              </span>
            </div>

            <div className="h-3 w-px bg-white/15" />

            {/* HQ HP */}
            <div className="flex items-center gap-1.5">
              <span className="font-display text-[8.5px] uppercase tracking-wider text-slate-400">
                QG
              </span>
              <div className="flex flex-col gap-0.5">
                <div className="flex items-baseline gap-1">
                  <span
                    className="font-mono-num text-[11px] font-bold leading-none"
                    style={{ color: hpColor }}
                  >
                    {hud.hqHp}
                  </span>
                  <span className="font-mono-num text-[8px] text-slate-400 leading-none">
                    PV
                  </span>
                </div>
                <div className="w-14 h-0.5 bg-slate-800/90 overflow-hidden">
                  <div
                    className="h-full transition-all duration-150"
                    style={{
                      width: `${hpPct}%`,
                      backgroundColor: hpColor,
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="h-3 w-px bg-white/15" />

            {/* Energy */}
            <div className="flex items-baseline gap-1">
              <span className="font-display text-[8.5px] uppercase tracking-wider text-amber-400/90">
                ⚡
              </span>
              <span className="font-mono-num text-[11px] font-bold text-[#FFB800]">
                {hud.energy}
              </span>
            </div>

            <div className="h-3 w-px bg-white/15" />

            {/* Live Score */}
            <div className="flex items-baseline gap-1">
              <span className="font-display text-[8.5px] uppercase tracking-wider text-slate-400">
                PTS
              </span>
              <span className="font-mono-num text-[11px] font-bold text-cyan-200">
                {hud.score.toLocaleString('fr-FR')}
              </span>
            </div>

            <div className="h-3 w-px bg-white/15" />

            {/* Timer / Prep Skip / Hostiles */}
            <div className="flex items-center gap-1.5">
              <span className="font-display text-[8.5px] uppercase tracking-wider text-slate-400 hidden sm:inline">
                {hud.phase === 'prep' ? 'PRÉP' : 'TIME'}
              </span>
              <span
                className={`font-mono-num text-[11px] font-bold ${
                  hud.phase === 'prep' ? 'text-rose-400' : 'text-slate-100'
                }`}
              >
                {formatTimerMMSS(hud.timerSeconds)}
              </span>

              {hud.phase === 'prep' && (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onSkipPrep();
                  }}
                  className="px-1.5 py-0.5 text-[8.5px] font-display font-bold tracking-wider uppercase bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 border border-rose-400/55 cursor-pointer"
                >
                  LANCER
                </button>
              )}
              {hud.phase === 'wave' && (
                <span className="hidden md:inline font-mono-num text-[9.5px] text-rose-300/90">
                  · {hud.enemiesRemaining} HOSTILES
                </span>
              )}
            </div>
          </div>

          {/* Compact Boss Health Bar (Top-Left) */}
          {hud.activeBoss && (
            <div
              data-testid="hud-boss-bar"
              className={`w-[min(86vw,270px)] ${panelClass} px-2.5 py-1.5 border-t-2 border-t-[#FF1E42]`}
            >
              <div className="flex items-center justify-between gap-2 text-[9.5px] font-display font-bold tracking-[0.14em] text-white">
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <span className="inline-block w-1.5 h-1.5 bg-[#FF1E42] animate-pulse" />
                  BOSS · {hud.activeBoss.name.toUpperCase()}
                </span>
                <span className="font-mono-num text-[#FF4D6A] whitespace-nowrap">
                  {hud.activeBoss.hp}/{hud.activeBoss.maxHp}
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full bg-[#16070d] border border-[#FF1E42]/50 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#b80e2b] via-[#FF1E42] to-[#ff7b29] transition-all duration-150"
                  style={{
                    width: `${Math.max(0, Math.min(100, (hud.activeBoss.hp / Math.max(1, hud.activeBoss.maxHp)) * 100))}%`,
                  }}
                />
              </div>
              <div className="mt-0.5 flex items-center justify-between text-[8px] font-mono-num tracking-[0.08em] uppercase text-slate-300/90 whitespace-nowrap">
                <span>
                  {hud.activeBoss.phase2
                    ? 'PHASE 2 · OVERDRIVE'
                    : 'PHASE 1 · RÉACTEUR ×2'}
                </span>
                <span className="text-amber-300">25M</span>
              </div>
            </div>
          )}

          {/* Compact Placement Hint or Radio Toast (Top-Left, never blocks center) */}
          {hud.phase !== 'paused' &&
            (hud.selectedTurret ? (
              <div
                className={`px-2.5 py-0.5 text-[9.5px] font-mono-num bg-[#060b15]/92 border max-w-[450px] text-left ${
                  hud.opticalMode === 'flir'
                    ? 'text-amber-200 border-amber-400/50'
                    : 'text-cyan-200 border-cyan-400/50'
                }`}
              >
                POSE : {TURRET_SPECS[hud.selectedTurret].shortName} ({TURRET_SPECS[hud.selectedTurret].cost} ⚡) · Clic gauche poser · Clic droit annuler
              </div>
            ) : (
              hud.radioBanner && (
                <div
                  className={`px-2.5 py-0.5 text-[9.5px] font-mono-num tracking-wide bg-[#060b15]/88 border max-w-[450px] text-left truncate ${
                    hud.opticalMode === 'flir'
                      ? 'text-amber-200/95 border-amber-400/45'
                      : 'text-cyan-200/95 border-cyan-400/35'
                  }`}
                  title={hud.radioBanner}
                >
                  {hud.radioBanner}
                </div>
              )
            ))}
        </div>

        {/* TOP-RIGHT COMPACT CONTROLS & COMPASS */}
        <div className="pointer-events-auto absolute top-2.5 right-2.5 flex flex-col items-end gap-1">
          <div className="flex items-center gap-1">
            {/* Camera Mode Toggle [V] */}
            <button
              type="button"
              tabIndex={-1}
              data-camera-mode-btn="true"
              aria-label={`Changer plan caméra : ${CAMERA_MODE_LABELS[hud.cameraMode].label}`}
              title="Caméra Auto-Suivi / Cinématique / Libre (V)"
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleCameraMode();
              }}
              className={`${panelClass} h-7 flex items-center gap-1 px-2 text-[9.5px] font-display font-semibold tracking-wider uppercase cursor-pointer transition-colors ${
                CAMERA_MODE_LABELS[hud.cameraMode].isAuto
                  ? 'text-[#00F0FF] border-[#00F0FF]/60 hover:border-cyan-200'
                  : 'text-slate-200 hover:border-cyan-300'
              }`}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="2.5" y="6.5" width="13.5" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.9" />
                <path d="M16 10L21.5 7V17L16 14V10Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
              </svg>
              <span>{CAMERA_MODE_LABELS[hud.cameraMode].short}</span>
              <kbd className="font-mono-num text-[8.5px] px-1 bg-white/10 text-slate-200">
                V
              </kbd>
            </button>

            {/* Optical Toggle [T] */}
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Changer mode optique : ${OPTICAL_LABELS[hud.opticalMode].label}`}
              title="Optique Nuit / FLIR / Jour (T)"
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleOptical();
              }}
              className={`${panelClass} h-7 flex items-center gap-1 px-2 text-[9.5px] font-display font-semibold tracking-wider uppercase text-cyan-200 hover:border-cyan-300 cursor-pointer`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M2 12C4.6 7.5 8.1 5.5 12 5.5C15.9 5.5 19.4 7.5 22 12C19.4 16.5 15.9 18.5 12 18.5C8.1 18.5 4.6 16.5 2 12Z"
                  stroke="currentColor"
                  strokeWidth="1.9"
                />
                <circle cx="12" cy="12" r="3" fill="currentColor" />
              </svg>
              <span>{OPTICAL_LABELS[hud.opticalMode].short}</span>
              <kbd className="font-mono-num text-[8.5px] px-1 bg-white/10 text-slate-200">
                T
              </kbd>
            </button>

            {/* Mute */}
            <button
              type="button"
              tabIndex={-1}
              aria-label={hud.muted ? 'Activer le son' : 'Couper le son'}
              title={hud.muted ? 'Activer le son (M)' : 'Couper le son (M)'}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleMute();
              }}
              className={`${panelClass} w-7 h-7 flex items-center justify-center text-slate-200 hover:text-cyan-300 cursor-pointer`}
            >
              {hud.muted ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M11 5L6 9H3V15H6L11 19V5Z" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M16 9L21 15M21 9L16 15" stroke="#FF2A4B" strokeWidth="1.8" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M11 5L6 9H3V15H6L11 19V5Z" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M15.5 8.5C17 10 17 14 15.5 15.5M18.5 6C21 8.5 21 15.5 18.5 18" stroke="currentColor" strokeWidth="1.6" />
                </svg>
              )}
            </button>

            {/* Icon-only Settings & Hangar Trigger */}
            <button
              type="button"
              tabIndex={-1}
              data-open-settings="true"
              aria-label="Paramètres et Hangar 3D"
              title="Paramètres & Hangar 3D"
              onClick={(e) => {
                e.currentTarget.blur();
                onOpenSettings();
              }}
              className={`${panelClass} w-7 h-7 flex items-center justify-center text-slate-200 hover:text-cyan-300 cursor-pointer`}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
                <path
                  d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
              </svg>
            </button>

            {/* Pause */}
            <button
              type="button"
              tabIndex={-1}
              aria-label="Pause"
              title="Pause (P)"
              onClick={(e) => {
                e.currentTarget.blur();
                onTogglePause();
              }}
              className={`${panelClass} w-7 h-7 flex items-center justify-center text-slate-200 hover:text-cyan-300 cursor-pointer`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="6" y="5" width="4" height="14" fill="currentColor" />
                <rect x="14" y="5" width="4" height="14" fill="currentColor" />
              </svg>
            </button>
          </div>

          {/* Ultra-Compact 360° Compass & Zoom Strip */}
          <div
            className={`${panelClass} hidden sm:flex items-center gap-0.5 px-1.5 py-0.5 text-[9px] font-mono-num text-slate-200`}
          >
            <button
              type="button"
              tabIndex={-1}
              aria-label="Orbite caméra -45° (C)"
              title="Rotation gauche (C)"
              onClick={(e) => {
                e.currentTarget.blur();
                onOrbit(45);
              }}
              className="w-5 h-5 flex items-center justify-center text-slate-300 hover:text-cyan-300 hover:bg-white/10 cursor-pointer"
            >
              ↶
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Recentrer la caméra sur le QG (R)"
              title="Recentrer caméra sur le QG (R)"
              onClick={(e) => {
                e.currentTarget.blur();
                onResetCamera();
              }}
              className="flex items-center gap-1 px-1 py-0.5 hover:bg-white/10 cursor-pointer"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                style={{ transform: `rotate(${-hud.cameraHeading}deg)` }}
                className="transition-transform duration-100"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9.5" stroke="rgba(0,240,255,0.4)" strokeWidth="1.2" />
                <polygon points="12,3 14.6,12 12,10.5 9.4,12" fill="#00F0FF" />
                <polygon points="12,21 14,12 12,13.5 10,12" fill="rgba(255,255,255,0.35)" />
              </svg>
              <span className="text-cyan-200 w-7 text-center">
                {String(hud.cameraHeading).padStart(3, '0')}°
              </span>
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Orbite caméra +45° (E)"
              title="Rotation droite (E)"
              onClick={(e) => {
                e.currentTarget.blur();
                onOrbit(-45);
              }}
              className="w-5 h-5 flex items-center justify-center text-slate-300 hover:text-cyan-300 hover:bg-white/10 cursor-pointer"
            >
              ↷
            </button>

            <div className="h-3 w-px bg-white/15 mx-0.5" />

            <button
              type="button"
              tabIndex={-1}
              aria-label="Dézoomer (-)"
              title="Dézoomer (-)"
              onClick={(e) => {
                e.currentTarget.blur();
                onZoom('out');
              }}
              className="w-5 h-5 flex items-center justify-center text-slate-300 hover:text-cyan-300 hover:bg-white/10 cursor-pointer font-bold"
            >
              −
            </button>
            <span className="text-[9px] text-slate-300 px-0.5">
              {hud.cameraAltitude}m
            </span>
            <button
              type="button"
              tabIndex={-1}
              aria-label="Zoomer (+)"
              title="Zoomer (+)"
              onClick={(e) => {
                e.currentTarget.blur();
                onZoom('in');
              }}
              className="w-5 h-5 flex items-center justify-center text-slate-300 hover:text-cyan-300 hover:bg-white/10 cursor-pointer font-bold"
            >
              +
            </button>
          </div>
        </div>
      </div>

      {/* BOTTOM ROW: Compact Tactical Radar (Bottom-Left) + Compact Dock (Bottom-Center) */}
      <div className="relative flex items-end justify-center pb-7 px-2.5">
        <div className="absolute bottom-7 left-2.5">
          <TacticalRadar
            opticalMode={hud.opticalMode}
            radarTag={hud.location.radarTag}
            cameraHeading={hud.cameraHeading}
            radarDrone={hud.radarDrone}
            radarFocus={hud.radarFocus}
            radarEntities={hud.radarEntities}
            onPanToWorld={onPanToWorld}
          />
        </div>

        <div
          className={`pointer-events-auto ${panelClass} aegis-chamfer-sm flex items-center gap-1.5 sm:gap-2 px-2 py-1`}
        >
          {/* Turret 1: Gatling */}
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Déployer ${gatling.name} (${gatling.cost} Énergie)`}
            onClick={(e) => {
              e.currentTarget.blur();
              onSelectTurret('gatling');
            }}
            className={`relative flex items-center gap-1.5 px-2 py-1 border transition-colors cursor-pointer ${
              hud.selectedTurret === 'gatling'
                ? 'bg-cyan-400/20 border-[#00F0FF] text-white'
                : canAffordGatling
                  ? 'bg-slate-900/75 border-white/15 hover:border-cyan-400/65 text-slate-100'
                  : 'bg-slate-950/75 border-white/10 text-slate-500 opacity-65'
            }`}
          >
            <svg width="20" height="20" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <path d="M7 22H21L19 17H9L7 22Z" fill="#0d1b2a" stroke="#00F0FF" strokeWidth="1.5" />
              <rect x="10" y="10" width="8" height="7" fill="#1b3048" stroke="#00F0FF" strokeWidth="1.4" />
              <line x1="11.5" y1="3.5" x2="11.5" y2="10" stroke="#00F0FF" strokeWidth="1.8" />
              <line x1="14" y1="3" x2="14" y2="10" stroke="#9cf8ff" strokeWidth="1.6" />
              <line x1="16.5" y1="3.5" x2="16.5" y2="10" stroke="#00F0FF" strokeWidth="1.8" />
            </svg>
            <div className="text-left leading-tight">
              <div className="flex items-center gap-1">
                <span className="font-display text-[10px] font-bold tracking-wider uppercase">
                  {gatling.shortName}
                </span>
                <kbd className="font-mono-num text-[8px] px-1 bg-white/10 text-slate-300">
                  {gatling.keyHint}
                </kbd>
              </div>
              <div className="font-mono-num text-[9.5px] font-semibold text-[#FFB800]">
                {gatling.cost} ⚡
              </div>
            </div>
          </button>

          {/* Turret 2: Plasma Mortar */}
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Déployer ${mortar.name} (${mortar.cost} Énergie)`}
            onClick={(e) => {
              e.currentTarget.blur();
              onSelectTurret('mortar');
            }}
            className={`relative flex items-center gap-1.5 px-2 py-1 border transition-colors cursor-pointer ${
              hud.selectedTurret === 'mortar'
                ? 'bg-amber-400/20 border-[#FFB800] text-white'
                : canAffordMortar
                  ? 'bg-slate-900/75 border-white/15 hover:border-amber-400/65 text-slate-100'
                  : 'bg-slate-950/75 border-white/10 text-slate-500 opacity-65'
            }`}
          >
            <svg width="20" height="20" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <path d="M6 22H22L20 18H8L6 22Z" fill="#0d1b2a" stroke="#FFB800" strokeWidth="1.5" />
              <path d="M12 18L17 5L21 7L16 18H12Z" fill="#1b2c3d" stroke="#FFB800" strokeWidth="1.4" />
              <circle cx="17.5" cy="11" r="2.2" fill="#00F0FF" />
            </svg>
            <div className="text-left leading-tight">
              <div className="flex items-center gap-1">
                <span className="font-display text-[10px] font-bold tracking-wider uppercase">
                  {mortar.shortName}
                </span>
                <kbd className="font-mono-num text-[8px] px-1 bg-white/10 text-slate-300">
                  {mortar.keyHint}
                </kbd>
              </div>
              <div className="font-mono-num text-[9.5px] font-semibold text-[#FFB800]">
                {mortar.cost} ⚡
              </div>
            </div>
          </button>

          <div className="h-7 w-px bg-white/15 mx-0.5" />

          {/* Ability 1: [Space] Missile Barrage */}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Salve de missiles guidés (Espace)"
            disabled={hud.missileCooldown > 0}
            onClick={(e) => {
              e.currentTarget.blur();
              onTriggerMissiles();
            }}
            className={`relative flex items-center gap-1.5 pr-2 pl-1 py-0.5 border transition-colors ${
              hud.missileCooldown > 0
                ? 'border-white/10 bg-slate-950/80 text-slate-400 cursor-not-allowed'
                : 'border-cyan-400/45 bg-cyan-950/35 hover:border-[#00F0FF] text-white cursor-pointer'
            }`}
          >
            <div className="relative w-8 h-8 flex items-center justify-center">
              <RadialCooldownRing
                cooldown={hud.missileCooldown}
                maxCooldown={hud.missileMaxCooldown}
                color="#00F0FF"
              />
              {hud.missileCooldown > 0 ? (
                <span className="font-mono-num text-[9.5px] font-bold text-cyan-200">
                  {hud.missileCooldown.toFixed(1)}
                </span>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M12 3L16 11L14 13V19L12 21L10 19V13L8 11L12 3Z"
                    fill="#00F0FF"
                    fillOpacity="0.25"
                    stroke="#00F0FF"
                    strokeWidth="1.6"
                  />
                </svg>
              )}
            </div>
            <div className="text-left leading-tight hidden sm:block">
              <div className="font-display text-[9.5px] font-bold tracking-wider uppercase">
                MISSILES
              </div>
              <kbd className="font-mono-num text-[8px] text-cyan-300/90">
                ESPACE
              </kbd>
            </div>
          </button>

          {/* Ability 2: [1] EMP Pulse */}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Impulsion EMP de zone (Touche 1)"
            disabled={hud.empCooldown > 0}
            onClick={(e) => {
              e.currentTarget.blur();
              onTriggerEmp();
            }}
            className={`relative flex items-center gap-1.5 pr-2 pl-1 py-0.5 border transition-colors ${
              hud.empCooldown > 0
                ? 'border-white/10 bg-slate-950/80 text-slate-400 cursor-not-allowed'
                : 'border-blue-400/50 bg-blue-950/35 hover:border-blue-300 text-white cursor-pointer'
            }`}
          >
            <div className="relative w-8 h-8 flex items-center justify-center">
              <RadialCooldownRing
                cooldown={hud.empCooldown}
                maxCooldown={hud.empMaxCooldown}
                color="#3B82F6"
              />
              {hud.empCooldown > 0 ? (
                <span className="font-mono-num text-[9.5px] font-bold text-blue-200">
                  {hud.empCooldown.toFixed(1)}
                </span>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="8" stroke="#60A5FA" strokeWidth="1.4" strokeDasharray="3 2" />
                  <path d="M13 6L8.5 13H12L11 18L15.5 11H12L13 6Z" fill="#60A5FA" />
                </svg>
              )}
            </div>
            <div className="text-left leading-tight hidden sm:block">
              <div className="font-display text-[9.5px] font-bold tracking-wider uppercase">
                EMP
              </div>
              <kbd className="font-mono-num text-[8px] text-blue-300/90">
                TOUCHE 1
              </kbd>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
});
