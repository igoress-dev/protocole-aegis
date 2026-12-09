import { formatTimerMMSS } from '../game/rules';
import type { GamePhase, RunSummary } from '../game/types';

interface EndScreenModalProps {
  phase: GamePhase;
  runSummary: RunSummary | null;
  isCustomLocation: boolean;
  onReplay: () => void;
  onResume: () => void;
  onReturnTitle: () => void;
}

export function EndScreenModal({
  phase,
  runSummary,
  isCustomLocation,
  onReplay,
  onResume,
  onReturnTitle,
}: EndScreenModalProps) {
  if (phase === 'paused') {
    return (
      <div
        role="dialog"
        aria-modal="false"
        aria-label="Mission en pause"
        data-testid="pause-panel"
        className="pointer-events-auto fixed top-12 left-2.5 z-30 w-[236px]"
      >
        <div className="aegis-panel aegis-chamfer-sm w-full p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.75)]">
          <p className="font-mono-num text-[9px] tracking-[0.2em] uppercase text-cyan-300/90 mb-0.5">
            LIAISON EN VEILLE
          </p>
          <h2 className="font-display text-sm font-bold tracking-[0.18em] uppercase text-white mb-3">
            PAUSE TACTIQUE
          </h2>
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={onResume}
              className="aegis-chamfer-sm w-full py-1.5 font-display text-[10.5px] font-bold tracking-[0.16em] uppercase bg-[#00F0FF] hover:bg-[#66f8ff] text-[#051018] cursor-pointer transition-colors"
            >
              REPRENDRE
            </button>
            <button
              type="button"
              onClick={onReplay}
              className="w-full py-1.5 font-display text-[10px] font-semibold tracking-[0.15em] uppercase border border-white/20 hover:border-cyan-400/60 text-slate-200 bg-slate-900/80 cursor-pointer transition-colors"
            >
              RECOMMENCER
            </button>
            <button
              type="button"
              onClick={onReturnTitle}
              className="w-full py-1.5 font-display text-[10px] font-semibold tracking-[0.15em] uppercase border border-white/10 hover:border-white/30 text-slate-400 hover:text-slate-200 bg-transparent cursor-pointer transition-colors"
            >
              ÉCRAN TITRE
            </button>
          </div>
        </div>
      </div>
    );
  }

  if ((phase !== 'victory' && phase !== 'defeat') || !runSummary) {
    return null;
  }

  const isVictory = phase === 'victory';

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={isVictory ? 'Victoire Secteur Libéré' : 'Défaite Relais détruit'}
      data-testid="score-panel"
      className="pointer-events-auto fixed top-3 left-2.5 z-30 w-[268px]"
    >
      <div
        className={`aegis-chamfer-sm w-full p-3.5 bg-[#080e1b]/95 border shadow-[0_14px_40px_rgba(0,0,0,0.8)] ${
          isVictory ? 'border-[#00F0FF]/70' : 'border-[#FF2A4B]/70'
        }`}
      >
        <div className="mb-2.5">
          <p
            className={`font-mono-num text-[9px] tracking-[0.2em] uppercase mb-0.5 ${
              isVictory ? 'text-cyan-300' : 'text-rose-400'
            }`}
          >
            {isVictory
              ? isCustomLocation
                ? 'SECTEUR LOCAL LIBÉRÉ'
                : 'SECTEUR LIBÉRÉ'
              : 'RELAIS QG DÉTRUIT'}
          </p>
          <h2
            className={`font-display text-lg font-bold tracking-[0.18em] uppercase ${
              isVictory ? 'text-[#00F0FF]' : 'text-[#FF2A4B]'
            }`}
          >
            {isVictory ? 'VICTOIRE' : 'DÉFAITE'}
          </h2>
        </div>

        {/* Compact Score Summary */}
        <div className="mb-2.5 py-2 px-2.5 bg-[#050811] border border-white/10 flex items-center justify-between">
          <div>
            <div className="font-display text-[8.5px] tracking-[0.18em] uppercase text-slate-400">
              SCORE FINAL
            </div>
            <div className="font-mono-num text-xl font-bold text-[#FFB800]">
              {runSummary.score.toLocaleString('fr-FR')}
            </div>
          </div>
          <div className="text-right">
            <div className="font-display text-[8.5px] tracking-[0.16em] uppercase text-slate-500">
              RECORD
            </div>
            <div className="font-mono-num text-xs font-semibold text-slate-200">
              {runSummary.bestScore.toLocaleString('fr-FR')}
            </div>
          </div>
        </div>

        {/* Compact Stats Grid */}
        <div className="grid grid-cols-3 gap-1.5 mb-3">
          <div className="p-1.5 bg-slate-900/75 border border-white/10 text-center">
            <div className="font-display text-[8px] tracking-wider uppercase text-slate-400">
              PV QG
            </div>
            <div className="font-mono-num text-xs font-bold text-cyan-300">
              {runSummary.hqHp}
            </div>
          </div>
          <div className="p-1.5 bg-slate-900/75 border border-white/10 text-center">
            <div className="font-display text-[8px] tracking-wider uppercase text-slate-400">
              KILLS
            </div>
            <div className="font-mono-num text-xs font-bold text-rose-400">
              {runSummary.kills}
            </div>
          </div>
          <div className="p-1.5 bg-slate-900/75 border border-white/10 text-center">
            <div className="font-display text-[8px] tracking-wider uppercase text-slate-400">
              {isVictory ? 'TEMPS' : 'NIVEAU'}
            </div>
            <div className="font-mono-num text-xs font-bold text-slate-100">
              {isVictory
                ? formatTimerMMSS(runSummary.elapsedSeconds)
                : `${runSummary.waveReached}/${runSummary.totalWaves}`}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-start="true"
            onClick={onReplay}
            className={`aegis-chamfer-sm flex-1 py-2 font-display text-[10.5px] font-bold tracking-[0.18em] uppercase cursor-pointer transition-colors ${
              isVictory
                ? 'bg-[#00F0FF] hover:bg-[#66f8ff] text-[#051018]'
                : 'bg-[#FF2A4B] hover:bg-[#ff4e6a] text-white'
            }`}
          >
            REJOUER
          </button>
          <button
            type="button"
            onClick={onReturnTitle}
            className="px-3 py-2 font-display text-[10px] font-semibold tracking-[0.14em] uppercase border border-white/20 hover:border-white/40 text-slate-300 hover:text-white cursor-pointer transition-colors"
          >
            MENU
          </button>
        </div>
      </div>
    </div>
  );
}
