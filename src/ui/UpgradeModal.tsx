import type { UpgradeCard, UpgradeId, UpgradeRarity } from '../game/types';

interface UpgradeModalProps {
  waveCleared: number;
  choices: UpgradeCard[];
  onChoose: (id: UpgradeId) => void;
}

const RARITY_STYLES: Record<
  UpgradeRarity,
  {
    cardClass: string;
    headerColor: string;
    accentText: string;
    btnClass: string;
    innerLine: string;
  }
> = {
  common: {
    cardClass: 'aegis-upgrade-common',
    headerColor: 'text-[#5ef6ff] border-[#00F0FF]/45 bg-[#00F0FF]/10',
    accentText: 'text-[#00F0FF]',
    btnClass:
      'border-[#00F0FF]/65 bg-[#00F0FF]/14 text-cyan-100 group-hover:bg-[#00F0FF] group-hover:text-[#041018]',
    innerLine: 'border-[#00F0FF]/25',
  },
  rare: {
    cardClass: 'aegis-upgrade-rare',
    headerColor: 'text-[#93C5FD] border-[#3B82F6]/55 bg-[#3B82F6]/14',
    accentText: 'text-[#60A5FA]',
    btnClass:
      'border-[#3B82F6]/75 bg-[#3B82F6]/16 text-blue-100 group-hover:bg-[#3B82F6] group-hover:text-white',
    innerLine: 'border-[#3B82F6]/30',
  },
  epic: {
    cardClass: 'aegis-upgrade-epic',
    headerColor: 'text-[#FFE082] border-[#FFB800]/65 bg-[#FFB800]/16',
    accentText: 'text-[#FFB800]',
    btnClass:
      'border-[#FFB800]/80 bg-[#FFB800]/18 text-amber-100 group-hover:bg-[#FFB800] group-hover:text-[#0B0802]',
    innerLine: 'border-[#FFB800]/35',
  },
};

function UpgradeEmblem({ id }: { id: UpgradeId }) {
  if (id === 'drone-cadence') {
    return (
      <svg width="56" height="44" viewBox="0 0 96 76" fill="none" aria-hidden="true">
        <line x1="12" y1="22" x2="36" y2="22" stroke="#00F0FF" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="60" y1="22" x2="84" y2="22" stroke="#00F0FF" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="24" y1="22" x2="24" y2="30" stroke="#00F0FF" strokeWidth="2.2" />
        <line x1="72" y1="22" x2="72" y2="30" stroke="#00F0FF" strokeWidth="2.2" />
        <path
          d="M20 30L37 32L48 25L59 32L76 30L64 38L58 46H38L32 38L20 30Z"
          fill="#00F0FF"
          fillOpacity="0.2"
          stroke="#00F0FF"
          strokeWidth="2"
        />
        <circle cx="48" cy="37" r="4" fill="#00F0FF" />
        <path d="M36 53C41 58 55 58 60 53" stroke="#00F0FF" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M40 59C44 63 52 63 56 59" stroke="#00F0FF" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.7" />
      </svg>
    );
  }
  if (id === 'relay-surge') {
    return (
      <svg width="56" height="44" viewBox="0 0 96 76" fill="none" aria-hidden="true">
        <g transform="rotate(-35 48 38)">
          <rect x="42" y="20" width="12" height="30" rx="1.5" fill="rgba(255,184,0,0.22)" stroke="#FFB800" strokeWidth="2" />
          <rect x="16" y="27" width="21" height="14" stroke="#FFB800" strokeWidth="1.7" fill="rgba(255,184,0,0.1)" />
          <line x1="23" y1="27" x2="23" y2="41" stroke="#FFB800" strokeWidth="1.2" />
          <line x1="30" y1="27" x2="30" y2="41" stroke="#FFB800" strokeWidth="1.2" />
          <line x1="16" y1="34" x2="37" y2="34" stroke="#FFB800" strokeWidth="1.2" />
          <rect x="59" y="27" width="21" height="14" stroke="#FFB800" strokeWidth="1.7" fill="rgba(255,184,0,0.1)" />
          <line x1="66" y1="27" x2="66" y2="41" stroke="#FFB800" strokeWidth="1.2" />
          <line x1="73" y1="27" x2="73" y2="41" stroke="#FFB800" strokeWidth="1.2" />
          <line x1="59" y1="34" x2="80" y2="34" stroke="#FFB800" strokeWidth="1.2" />
          <path d="M48 6L52 20H44L48 6Z" fill="#FFE082" />
          <path d="M41 53C44 58 52 58 55 53" stroke="#FFB800" strokeWidth="2" strokeLinecap="round" />
        </g>
      </svg>
    );
  }
  if (id === 'orbital-railgun') {
    return (
      <svg width="56" height="44" viewBox="0 0 96 76" fill="none" aria-hidden="true">
        <line x1="48" y1="6" x2="48" y2="62" stroke="#FFE082" strokeWidth="4.5" strokeLinecap="round" />
        <line x1="48" y1="6" x2="48" y2="62" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
        <ellipse cx="48" cy="60" rx="22" ry="7" stroke="#FFB800" strokeWidth="2" fill="rgba(255,184,0,0.16)" />
        <ellipse cx="48" cy="60" rx="11" ry="3.5" fill="#FFE082" fillOpacity="0.65" />
        <path d="M32 18L48 26L64 18" stroke="#FFB800" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M24 28L48 39L72 28" stroke="#FFB800" strokeWidth="1.4" strokeOpacity="0.65" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === 'turret-overclock') {
    return (
      <svg width="56" height="44" viewBox="0 0 96 76" fill="none" aria-hidden="true">
        <path d="M26 60H70L63 46H33L26 60Z" fill="rgba(0,240,255,0.14)" stroke="#00F0FF" strokeWidth="2" />
        <rect x="34" y="28" width="28" height="18" rx="2" fill="rgba(0,240,255,0.22)" stroke="#00F0FF" strokeWidth="2" />
        <line x1="42" y1="10" x2="42" y2="28" stroke="#5EF6FF" strokeWidth="3" strokeLinecap="round" />
        <line x1="54" y1="10" x2="54" y2="28" stroke="#5EF6FF" strokeWidth="3" strokeLinecap="round" />
        <path d="M20 38C20 26 28 18 36 16" stroke="#00F0FF" strokeWidth="1.5" strokeDasharray="3 2" />
        <path d="M76 38C76 26 68 18 60 16" stroke="#00F0FF" strokeWidth="1.5" strokeDasharray="3 2" />
      </svg>
    );
  }
  return (
    <svg width="56" height="44" viewBox="0 0 96 76" fill="none" aria-hidden="true">
      <g transform="rotate(-38 48 38)">
        <rect x="20" y="29" width="44" height="16" rx="2" fill="rgba(59,130,246,0.22)" stroke="#60A5FA" strokeWidth="2" />
        <rect x="64" y="31" width="16" height="12" fill="rgba(96,165,250,0.35)" stroke="#93C5FD" strokeWidth="1.8" />
        <line x1="31" y1="29" x2="31" y2="45" stroke="#60A5FA" strokeWidth="1.6" />
        <line x1="42" y1="29" x2="42" y2="45" stroke="#60A5FA" strokeWidth="1.6" />
        <line x1="53" y1="29" x2="53" y2="45" stroke="#60A5FA" strokeWidth="1.6" />
        <rect x="26" y="45" width="10" height="11" stroke="#60A5FA" strokeWidth="1.8" />
        <circle cx="72" cy="37" r="2.5" fill="#DBEAFE" />
      </g>
    </svg>
  );
}

export function UpgradeModal({
  waveCleared,
  choices,
  onChoose,
}: UpgradeModalProps) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Protocole Roguelite — Choisir une amélioration"
      className="pointer-events-auto fixed inset-0 z-30 flex flex-col items-center justify-center bg-[#04070E]/72 px-4 py-6"
    >
      <div className="max-w-2xl w-full flex flex-col items-center">
        <div className="w-full flex items-center justify-center gap-3 mb-0.5">
          <div className="hidden sm:block h-px flex-1 max-w-28 bg-gradient-to-r from-transparent to-cyan-400/55" />
          <h2 className="font-display text-lg sm:text-2xl font-bold tracking-[0.18em] uppercase text-white text-center">
            NIVEAU {waveCleared} TERMINÉ
          </h2>
          <div className="hidden sm:block h-px flex-1 max-w-28 bg-gradient-to-l from-transparent to-cyan-400/55" />
        </div>

        <p className="font-display text-[10px] sm:text-[11px] font-semibold tracking-[0.24em] uppercase text-[#4beeff] mb-4 text-center">
          CHOISISSEZ UNE AMÉLIORATION TACTIQUE
        </p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 w-full">
          {choices.map((card, idx) => {
            const style = RARITY_STYLES[card.rarity];
            return (
              <button
                key={card.id}
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onChoose(card.id);
                }}
                className={`group relative flex flex-col items-center justify-between text-center p-3.5 pt-0 transition-all duration-150 hover:-translate-y-1 cursor-pointer ${style.cardClass}`}
              >
                <div
                  className={`px-4 py-1 border-b border-x font-display text-[9.5px] font-bold tracking-[0.22em] uppercase mb-3 ${style.headerColor}`}
                >
                  {card.rarityLabel}
                </div>

                <kbd className="absolute top-2 right-2 font-mono-num text-[9px] px-1 py-0.5 bg-white/8 text-slate-300 border border-white/10">
                  {idx + 1}
                </kbd>

                <div
                  className={`w-full py-3 mb-2.5 flex items-center justify-center border-y ${style.innerLine}`}
                >
                  <UpgradeEmblem id={card.id} />
                </div>

                <div className="flex-1 flex flex-col items-center">
                  <h3 className="font-display text-sm font-bold tracking-[0.08em] uppercase text-white mb-1">
                    {card.title}
                  </h3>
                  <div
                    className={`font-mono-num text-[10px] font-semibold tracking-wider uppercase mb-1.5 ${style.accentText}`}
                  >
                    {card.effectBadge}
                  </div>
                  <p className="text-[10.5px] leading-snug text-slate-300/90 max-w-[190px]">
                    {card.description}
                  </p>
                </div>

                <div
                  className={`mt-3.5 w-full py-1.5 border font-display text-[10px] font-bold tracking-[0.2em] uppercase transition-colors ${style.btnClass}`}
                >
                  SÉLECTIONNER
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
