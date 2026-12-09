import { useEffect, useMemo, useState } from 'react';
import {
  CAMERA_FOLLOW_SPEED_RANGE,
  DEFAULT_CAMERA_FOLLOW_SPEED,
  getCameraSpeedLabel,
} from '../game/cameraMath';
import {
  type MatchHistoryEntry,
  computeLifetimeStats,
  formatDurationCompact,
  formatRelativeDateFr,
} from '../game/historyStore';
import type {
  CameraMode,
  GraphicsQuality,
  OpticalMode,
} from '../game/types';

export type HangarUnitId =
  | 'carrier'
  | 'wasp'
  | 'skitter'
  | 'sapper'
  | 'vanguard'
  | 'manta'
  | 'leviathan'
  | 'goliath';

interface SettingsModalProps {
  cameraMode: CameraMode;
  cameraFollowSpeed: number;
  graphicsQuality: GraphicsQuality;
  opticalMode: OpticalMode;
  muted: boolean;
  matchHistory: MatchHistoryEntry[];
  onSelectCameraMode: (mode: CameraMode) => void;
  onChangeCameraFollowSpeed: (speed: number) => void;
  onSelectGraphicsQuality: (quality: GraphicsQuality) => void;
  onCycleOptical: () => void;
  onToggleMute: () => void;
  onOpenHangar: (unit: HangarUnitId) => void;
  onClearMatchHistory: () => void;
  onClose: () => void;
}

const CAMERA_PLANS: Array<{
  id: CameraMode;
  title: string;
  tag: string;
  description: string;
}> = [
  {
    id: 'auto-tactical',
    title: 'AUTO · SUIVI DYNAMIQUE',
    tag: 'RECOMMANDÉ',
    description:
      'Ressort amorti avec anticipation drone/curseur et cadrage dégagé pour poser vos tourelles.',
  },
  {
    id: 'auto-cinematic',
    title: 'AUTO · CINÉMATIQUE DRONE',
    tag: 'IMMERSION',
    description:
      'Vue rapprochée derrière le Kestrel, alignement progressif en virage et FOV dynamique.',
  },
  {
    id: 'free-rts',
    title: 'TACTIQUE LIBRE (RTS)',
    tag: 'MANUEL',
    description:
      'Contrôle complet ZQSD / Glisser, orbite 360° au clic droit et zoom-curseur.',
  },
];

const SPEED_PRESETS = [
  { label: 'Lent', value: 0.4 },
  { label: 'Moyen', value: DEFAULT_CAMERA_FOLLOW_SPEED },
  { label: 'Rapide', value: 1.25 },
];

const HANGAR_GROUPS: Array<{
  category: string;
  accent: string;
  units: Array<{
    id: HangarUnitId;
    name: string;
    role: string;
    hp: string;
    dataAttr: string;
    borderHover: string;
    badgeColor: string;
  }>;
}> = [
  {
    category: 'Forces Aériennes',
    accent: 'text-rose-300',
    units: [
      {
        id: 'carrier',
        name: 'CARRIER VTOL',
        role: 'Transporteur largage',
        hp: '350 PV',
        dataAttr: 'data-carrier-showcase',
        borderHover: 'hover:border-[#FF2A4B]',
        badgeColor: 'text-rose-300',
      },
      {
        id: 'wasp',
        name: 'WASP',
        role: 'Drone kamikaze',
        hp: '45 PV',
        dataAttr: 'data-wasp-showcase',
        borderHover: 'hover:border-amber-400',
        badgeColor: 'text-amber-300',
      },
    ],
  },
  {
    category: 'Forces Terrestres',
    accent: 'text-orange-300',
    units: [
      {
        id: 'skitter',
        name: 'SKITTER',
        role: 'Araignée d’essaim',
        hp: '30 PV',
        dataAttr: 'data-skitter-showcase',
        borderHover: 'hover:border-[#FF4500]',
        badgeColor: 'text-orange-300',
      },
      {
        id: 'sapper',
        name: 'SAPPER EMP',
        role: 'Disrupteur tourelles',
        hp: '110 PV',
        dataAttr: 'data-sapper-showcase',
        borderHover: 'hover:border-[#E024FF]',
        badgeColor: 'text-fuchsia-300',
      },
      {
        id: 'vanguard',
        name: 'VANGUARD',
        role: 'Char blindé · Bouclier',
        hp: '280 PV',
        dataAttr: 'data-vanguard-showcase',
        borderHover: 'hover:border-[#FF1E42]',
        badgeColor: 'text-red-300',
      },
    ],
  },
  {
    category: 'Naval & Amphibie',
    accent: 'text-cyan-300',
    units: [
      {
        id: 'manta',
        name: 'MANTA',
        role: 'Hydroptère furtif',
        hp: '140 PV',
        dataAttr: 'data-manta-showcase',
        borderHover: 'hover:border-[#00F0FF]',
        badgeColor: 'text-cyan-300',
      },
      {
        id: 'leviathan',
        name: 'LEVIATHAN',
        role: 'Croiseur siège · Niv. 4',
        hp: '950 PV',
        dataAttr: 'data-leviathan-showcase',
        borderHover: 'hover:border-[#FF5500]',
        badgeColor: 'text-orange-200',
      },
    ],
  },
  {
    category: 'Boss Colosse · Niveau 5',
    accent: 'text-amber-300',
    units: [
      {
        id: 'goliath',
        name: 'BOSS · GOLIATH',
        role: 'Mécha 25m · Overdrive',
        hp: '3 500 PV',
        dataAttr: 'data-goliath-showcase',
        borderHover: 'hover:border-[#FF3B1F]',
        badgeColor: 'text-amber-200',
      },
    ],
  },
];

const OPTICAL_NAMES: Record<OpticalMode, string> = {
  night: 'NUIT',
  flir: 'FLIR IR',
  day: 'JOUR',
};

export function SettingsModal({
  cameraMode,
  cameraFollowSpeed,
  graphicsQuality,
  opticalMode,
  muted,
  matchHistory,
  onSelectCameraMode,
  onChangeCameraFollowSpeed,
  onSelectGraphicsQuality,
  onCycleOptical,
  onToggleMute,
  onOpenHangar,
  onClearMatchHistory,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<'settings' | 'stats'>('settings');
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const speedLabel = getCameraSpeedLabel(cameraFollowSpeed);
  const stats = useMemo(() => computeLifetimeStats(matchHistory), [matchHistory]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Paramètres Tactiques, Hangar 3D et Statistiques"
      data-testid="settings-modal"
      className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-[#030710]/76 p-3"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="aegis-panel w-full max-w-3xl max-h-[86vh] overflow-y-auto border border-cyan-400/45 shadow-[0_0_44px_rgba(0,0,0,0.85)]">
        {/* Compact Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-cyan-400/25 bg-[#060c18]">
          <div className="flex items-center gap-2">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              className="text-[#00F0FF]"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3.2" stroke="currentColor" strokeWidth="1.8" />
              <path
                d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
            <div>
              <h2 className="font-display text-xs sm:text-sm font-bold tracking-[0.18em] uppercase text-white">
                PARAMÈTRES & HANGAR 3D
              </h2>
              <p className="font-mono-num text-[9px] tracking-[0.14em] uppercase text-cyan-300/80">
                CAMÉRA · RENDU 3D · 8 UNITÉS · HISTORIQUE & STATS
              </p>
            </div>
          </div>

          <button
            type="button"
            data-close-settings="true"
            onClick={onClose}
            className="px-2.5 py-1 border border-slate-600/70 bg-slate-900/80 hover:border-[#00F0FF] hover:text-white text-slate-300 font-display text-[9.5px] font-bold tracking-[0.14em] uppercase cursor-pointer transition-colors"
          >
            FERMER [ÉCHAP]
          </button>
        </div>

        {/* Compact Section Tabs */}
        <div
          role="tablist"
          aria-label="Sections des paramètres"
          className="flex items-center border-b border-slate-800 bg-[#050a14] px-3.5 pt-2 gap-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'settings'}
            data-settings-tab="settings"
            onClick={() => {
              setActiveTab('settings');
              setConfirmClear(false);
            }}
            className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border-b-2 transition-colors cursor-pointer ${
              activeTab === 'settings'
                ? 'border-[#00F0FF] text-white bg-[#00F0FF]/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            PARAMÈTRES & HANGAR
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'stats'}
            data-settings-tab="stats"
            onClick={() => setActiveTab('stats')}
            className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'stats'
                ? 'border-[#FFB800] text-white bg-[#FFB800]/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>HISTORIQUE & STATS</span>
            <span className="font-mono-num text-[9px] px-1 py-0.2 bg-slate-800/90 text-cyan-200 border border-slate-700/70">
              {matchHistory.length}
            </span>
          </button>
        </div>

        {activeTab === 'settings' ? (
        /* Compact 2-Column Tactical Grid */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 p-3.5">
          {/* LEFT COLUMN: Camera Plans + Speed Slider + Graphics & Audio */}
          <div className="lg:col-span-6 flex flex-col gap-3">
            {/* Section 1: 3D Camera Auto-Follow Modes */}
            <section>
              <div className="flex items-center justify-between mb-1.5">
                <h3 className="font-display text-[10px] font-bold tracking-[0.18em] uppercase text-[#00F0FF]">
                  PLAN DE CAMÉRA 3D
                </h3>
                <span className="font-mono-num text-[9px] text-slate-400">
                  TOUCHE <kbd className="px-1 bg-white/10 text-cyan-200">V</kbd>
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                {CAMERA_PLANS.map((plan) => {
                  const active = cameraMode === plan.id;
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      data-camera-plan={plan.id}
                      onClick={() => onSelectCameraMode(plan.id)}
                      className={`text-left px-2.5 py-2 border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#00F0FF]/14 border-[#00F0FF] shadow-[0_0_14px_rgba(0,240,255,0.16)]'
                          : 'bg-[#091120]/85 border-slate-700/70 hover:border-cyan-400/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-0.5">
                        <span className="font-display text-[10.5px] font-bold tracking-[0.12em] uppercase text-white">
                          {plan.title}
                        </span>
                        <span
                          className={`font-mono-num text-[8.5px] font-bold tracking-[0.12em] px-1.5 py-0.5 border ${
                            active
                              ? 'border-[#00F0FF] bg-[#00F0FF]/20 text-cyan-100'
                              : 'border-slate-600/70 bg-slate-900/70 text-slate-300'
                          }`}
                        >
                          {active ? 'ACTIF' : plan.tag}
                        </span>
                      </div>
                      <p className="text-[10px] leading-snug text-slate-300/85">
                        {plan.description}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Camera & Drone Follow Speed Slider */}
              <div className="mt-2 p-2.5 border border-slate-700/70 bg-[#080f1d]/90">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="camera-follow-speed"
                    className="font-display text-[9.5px] font-bold tracking-[0.14em] uppercase text-cyan-200"
                  >
                    VITESSE SUIVI CAMÉRA & DRONE
                  </label>
                  <span
                    data-testid="camera-speed-label"
                    className="font-mono-num text-[10px] font-bold text-[#00F0FF]"
                  >
                    {speedLabel} · {cameraFollowSpeed.toFixed(2)}×
                  </span>
                </div>

                <input
                  id="camera-follow-speed"
                  type="range"
                  data-camera-speed-slider="true"
                  min={CAMERA_FOLLOW_SPEED_RANGE.min}
                  max={CAMERA_FOLLOW_SPEED_RANGE.max}
                  step={CAMERA_FOLLOW_SPEED_RANGE.step}
                  value={cameraFollowSpeed}
                  onChange={(e) =>
                    onChangeCameraFollowSpeed(parseFloat(e.target.value))
                  }
                  className="w-full h-1.5 accent-[#00F0FF] bg-slate-800 cursor-pointer"
                />

                <div className="mt-1.5 flex items-center justify-between gap-1">
                  {SPEED_PRESETS.map((preset) => {
                    const isCurrent = Math.abs(cameraFollowSpeed - preset.value) < 0.04;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => onChangeCameraFollowSpeed(preset.value)}
                        className={`flex-1 py-0.5 font-mono-num text-[9px] uppercase border transition-colors cursor-pointer ${
                          isCurrent
                            ? 'border-[#00F0FF]/80 bg-[#00F0FF]/18 text-cyan-100'
                            : 'border-slate-700/70 bg-slate-900/70 text-slate-400 hover:text-white hover:border-cyan-400/50'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Section 2: Photorealistic 3D Quality, Optical & Audio */}
            <section>
              <h3 className="font-display text-[10px] font-bold tracking-[0.18em] uppercase text-[#FFB800] mb-1.5">
                RENDU 3D & SYSTÈME
              </h3>

              <div className="grid grid-cols-2 gap-1.5 mb-1.5">
                <button
                  type="button"
                  data-quality-preset="ultra"
                  onClick={() => onSelectGraphicsQuality('ultra')}
                  className={`p-2 border text-left transition-colors cursor-pointer ${
                    graphicsQuality === 'ultra'
                      ? 'bg-amber-400/16 border-[#FFB800] text-white'
                      : 'bg-[#091120]/85 border-slate-700/70 text-slate-300 hover:border-amber-400/50'
                  }`}
                >
                  <div className="font-display text-[10px] font-bold tracking-[0.12em] uppercase">
                    ULTRA WEB 3D
                  </div>
                  <div className="font-mono-num text-[9px] text-slate-300/80 mt-0.5">
                    Asphalte · Lampadaires · Bloom
                  </div>
                </button>

                <button
                  type="button"
                  data-quality-preset="balanced"
                  onClick={() => onSelectGraphicsQuality('balanced')}
                  className={`p-2 border text-left transition-colors cursor-pointer ${
                    graphicsQuality === 'balanced'
                      ? 'bg-cyan-400/16 border-[#00F0FF] text-white'
                      : 'bg-[#091120]/85 border-slate-700/70 text-slate-300 hover:border-cyan-400/50'
                  }`}
                >
                  <div className="font-display text-[10px] font-bold tracking-[0.12em] uppercase">
                    ÉQUILIBRÉ 60 FPS
                  </div>
                  <div className="font-mono-num text-[9px] text-slate-300/80 mt-0.5">
                    DPR 1.25× · Tuiles optimisées
                  </div>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onCycleOptical}
                  className="px-2.5 py-1.5 border border-slate-700/70 bg-[#091120]/85 hover:border-cyan-400/60 flex items-center justify-between cursor-pointer transition-colors"
                >
                  <span className="font-display text-[9px] tracking-[0.12em] uppercase text-slate-400">
                    OPTIQUE [T]
                  </span>
                  <span className="font-mono-num text-[10px] font-bold text-cyan-200">
                    {OPTICAL_NAMES[opticalMode]}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onToggleMute}
                  className="px-2.5 py-1.5 border border-slate-700/70 bg-[#091120]/85 hover:border-cyan-400/60 flex items-center justify-between cursor-pointer transition-colors"
                >
                  <span className="font-display text-[9px] tracking-[0.12em] uppercase text-slate-400">
                    AUDIO [M]
                  </span>
                  <span
                    className={`font-mono-num text-[10px] font-bold ${
                      muted ? 'text-rose-400' : 'text-emerald-300'
                    }`}
                  >
                    {muted ? 'MUET' : 'ACTIF'}
                  </span>
                </button>
              </div>
            </section>
          </div>

          {/* RIGHT COLUMN: Organized 3D Hangar (All 8 OBSIDIAN Units) */}
          <div className="lg:col-span-6 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-[10px] font-bold tracking-[0.16em] uppercase text-rose-300 whitespace-nowrap">
                HANGAR 3D · 8 UNITÉS OBSIDIAN
              </h3>
              <span className="font-mono-num text-[9px] text-slate-400 whitespace-nowrap">
                PBR TEMPS RÉEL
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              {HANGAR_GROUPS.map((group) => (
                <div
                  key={group.category}
                  className="border border-slate-700/60 bg-[#080f1d]/85 p-2"
                >
                  <div
                    className={`font-display text-[9px] font-bold tracking-[0.16em] uppercase mb-1.5 ${group.accent}`}
                  >
                    {group.category}
                  </div>
                  <div
                    className={`grid gap-1.5 ${
                      group.units.length === 1
                        ? 'grid-cols-1'
                        : 'grid-cols-1 sm:grid-cols-2'
                    }`}
                  >
                    {group.units.map((unit, idx) => {
                      const dataProps = { [unit.dataAttr]: 'true' };
                      const spanFull =
                        group.units.length === 3 && idx === 2 ? 'sm:col-span-2' : '';
                      return (
                        <button
                          key={unit.id}
                          type="button"
                          {...dataProps}
                          onClick={() => onOpenHangar(unit.id)}
                          className={`group text-left px-2.5 py-1.5 border border-slate-700/70 bg-[#0c1628]/90 ${unit.borderHover} hover:bg-[#112039] transition-colors cursor-pointer flex items-center justify-between gap-2 ${spanFull}`}
                        >
                          <div className="min-w-0">
                            <div className="font-display text-[10px] font-bold tracking-[0.1em] uppercase text-white whitespace-nowrap">
                              {unit.name}
                            </div>
                            <div className="text-[9px] text-slate-400 truncate">
                              {unit.role}
                            </div>
                          </div>
                          <div className="flex flex-col items-end shrink-0">
                            <span
                              className={`font-mono-num text-[9.5px] font-bold whitespace-nowrap ${unit.badgeColor}`}
                            >
                              {unit.hp}
                            </span>
                            <span className="font-mono-num text-[8px] text-slate-500 group-hover:text-cyan-300 uppercase whitespace-nowrap">
                              VOIR →
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
        ) : (
        /* TAB 2: Match History & Lifetime Tactical Stats */
        <div
          data-testid="match-history-panel"
          className="p-3.5 flex flex-col gap-3"
        >
          {/* Lifetime KPI Grid */}
          <section aria-label="Statistiques globales du pilote">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <h3 className="font-display text-[10px] font-bold tracking-[0.18em] uppercase text-[#FFB800]">
                STATISTIQUES CUMULÉES
              </h3>
              {stats.favoriteSector && (
                <span className="font-mono-num text-[9px] text-cyan-300 truncate max-w-[60%]">
                  SECTEUR FAVORI : {stats.favoriteSector}
                </span>
              )}
            </div>

            <div
              data-testid="lifetime-stats-grid"
              className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5"
            >
              <div className="p-2 border border-slate-700/70 bg-[#080f1d]/90">
                <div className="font-display text-[8.5px] tracking-[0.14em] uppercase text-slate-400">
                  PARTIES
                </div>
                <div className="font-mono-num text-sm font-bold text-white mt-0.5">
                  {stats.totalMatches}
                </div>
                <div className="font-mono-num text-[8.5px] text-slate-400">
                  {stats.victories}V · {stats.defeats}D
                </div>
              </div>

              <div className="p-2 border border-slate-700/70 bg-[#080f1d]/90">
                <div className="font-display text-[8.5px] tracking-[0.14em] uppercase text-slate-400">
                  VICTOIRES
                </div>
                <div className="font-mono-num text-sm font-bold text-emerald-300 mt-0.5">
                  {stats.winRatePct}%
                </div>
                <div className="font-mono-num text-[8.5px] text-slate-400">
                  Taux réussite
                </div>
              </div>

              <div className="p-2 border border-slate-700/70 bg-[#080f1d]/90">
                <div className="font-display text-[8.5px] tracking-[0.14em] uppercase text-slate-400">
                  RECORD
                </div>
                <div className="font-mono-num text-sm font-bold text-[#FFB800] mt-0.5">
                  {stats.bestScore.toLocaleString('fr-FR')}
                </div>
                <div className="font-mono-num text-[8.5px] text-slate-400">
                  Moy. {stats.avgScore.toLocaleString('fr-FR')}
                </div>
              </div>

              <div className="p-2 border border-slate-700/70 bg-[#080f1d]/90">
                <div className="font-display text-[8.5px] tracking-[0.14em] uppercase text-slate-400">
                  ÉLIMINATIONS
                </div>
                <div className="font-mono-num text-sm font-bold text-rose-300 mt-0.5">
                  {stats.totalKills.toLocaleString('fr-FR')}
                </div>
                <div className="font-mono-num text-[8.5px] text-slate-400">
                  OBSIDIAN détruits
                </div>
              </div>

              <div className="p-2 border border-slate-700/70 bg-[#080f1d]/90">
                <div className="font-display text-[8.5px] tracking-[0.14em] uppercase text-slate-400">
                  TOURELLES
                </div>
                <div className="font-mono-num text-sm font-bold text-[#00F0FF] mt-0.5">
                  {stats.totalTurretsBuilt}
                </div>
                <div className="font-mono-num text-[8.5px] text-slate-400">
                  Déployées
                </div>
              </div>

              <div className="p-2 border border-slate-700/70 bg-[#080f1d]/90">
                <div className="font-display text-[8.5px] tracking-[0.14em] uppercase text-slate-400">
                  TEMPS TOTAL
                </div>
                <div className="font-mono-num text-sm font-bold text-slate-100 mt-0.5">
                  {formatDurationCompact(stats.totalElapsedSeconds)}
                </div>
                <div className="font-mono-num text-[8.5px] text-slate-400">
                  En mission
                </div>
              </div>
            </div>
          </section>

          {/* Match History List */}
          <section aria-label="Historique des parties jouées">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <h3 className="font-display text-[10px] font-bold tracking-[0.18em] uppercase text-[#00F0FF]">
                HISTORIQUE DES PARTIES ({matchHistory.length})
              </h3>

              {matchHistory.length > 0 && (
                <div className="flex items-center gap-1.5">
                  {confirmClear ? (
                    <>
                      <button
                        type="button"
                        data-confirm-clear-matches="true"
                        onClick={() => {
                          onClearMatchHistory();
                          setConfirmClear(false);
                        }}
                        className="px-2 py-0.5 border border-rose-400 bg-rose-500/20 text-rose-200 font-display text-[8.5px] font-bold tracking-[0.12em] uppercase cursor-pointer"
                      >
                        CONFIRMER EFFACEMENT
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        className="px-2 py-0.5 border border-slate-600 text-slate-300 font-display text-[8.5px] uppercase cursor-pointer"
                      >
                        ANNULER
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-clear-match-history="true"
                      onClick={() => setConfirmClear(true)}
                      className="font-mono-num text-[9px] uppercase tracking-[0.1em] text-slate-400 hover:text-rose-300 cursor-pointer transition-colors"
                    >
                      RÉINITIALISER
                    </button>
                  )}
                </div>
              )}
            </div>

            {matchHistory.length === 0 ? (
              <div
                data-testid="match-history-empty"
                className="p-5 border border-slate-800 bg-[#080f1d]/80 text-center"
              >
                <p className="font-display text-[11px] font-bold tracking-[0.14em] uppercase text-slate-300">
                  AUCUNE MISSION ENREGISTRÉE
                </p>
                <p className="font-mono-num text-[10px] text-slate-400 mt-1">
                  Terminez une partie (victoire ou défaite) pour consulter votre historique de déploiements et vos statistiques.
                </p>
              </div>
            ) : (
              <ul
                data-testid="match-history-list"
                className="border border-slate-800 bg-[#070d1a]/90 divide-y divide-slate-800/80 max-h-72 overflow-y-auto"
              >
                {matchHistory.map((m) => {
                  const isWin = m.outcome === 'victory';
                  return (
                    <li
                      key={m.id}
                      data-match-history-item={m.id}
                      className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 border font-display text-[8.5px] font-bold tracking-[0.12em] uppercase shrink-0 ${
                            isWin
                              ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-200'
                              : 'border-rose-400/70 bg-rose-500/15 text-rose-200'
                          }`}
                        >
                          {isWin ? 'VICTOIRE' : 'DÉFAITE'}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-display text-[11px] font-bold text-white truncate">
                              {m.locationName}
                            </span>
                            {m.isCustomLocation && (
                              <span className="font-mono-num text-[8px] px-1 border border-cyan-400/40 bg-cyan-400/10 text-cyan-200 uppercase shrink-0">
                                CUSTOM
                              </span>
                            )}
                          </div>
                          <div className="font-mono-num text-[9px] text-slate-400 truncate">
                            NIV {m.waveReached}/{m.totalWaves} · {m.kills} KILLS · {m.turretsBuilt} TOURELLES · {formatDurationCompact(m.elapsedSeconds)} · {formatRelativeDateFr(m.playedAt)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center sm:flex-col sm:items-end justify-between shrink-0 gap-1">
                        <span className="font-mono-num text-xs font-bold text-[#FFB800]">
                          {m.score.toLocaleString('fr-FR')} PTS
                        </span>
                        <span className="font-mono-num text-[8.5px] text-slate-400">
                          QG {m.hqHp}/{m.hqMaxHp} PV
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
        )}
      </div>
    </div>
  );
}
