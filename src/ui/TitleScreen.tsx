import { ICONIC_CITIES } from '../game/rules';
import type { MissionLocation } from '../game/types';

interface TitleScreenProps {
  location: MissionLocation;
  geoStatus: 'idle' | 'locating' | 'error';
  geoMessage: string | null;
  onSelectCity: (city: MissionLocation) => void;
  onDeployCity: (city: MissionLocation) => void;
  onDefendNeighborhood: () => void;
  onOpenCustomAddress: () => void;
  onOpenSettings: () => void;
}

export function TitleScreen({
  location,
  geoStatus,
  geoMessage,
  onSelectCity,
  onDeployCity,
  onDefendNeighborhood,
  onOpenCustomAddress,
  onOpenSettings,
}: TitleScreenProps) {
  const isLocating = geoStatus === 'locating';
  const activeCity =
    ICONIC_CITIES.find((c) => c.cityId === location.cityId) ?? ICONIC_CITIES[0];
  const deployTarget = location.isCustom ? location : activeCity;
  const deployLabel = (
    location.isCustom
      ? location.cityName ?? location.radarTag ?? 'SECTEUR CUSTOM'
      : activeCity.cityName ?? 'PARIS'
  ).toUpperCase();

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col items-center justify-between pt-5 pb-7 px-4">
      {/* Top-Right Icon-Only Settings & Hangar Trigger */}
      <div className="pointer-events-auto fixed top-3 right-3 z-30 flex items-center">
        <button
          type="button"
          data-open-settings="true"
          aria-label="Paramètres et Hangar 3D"
          title="Paramètres & Hangar 3D"
          onClick={(e) => {
            e.currentTarget.blur();
            onOpenSettings();
          }}
          className="aegis-panel w-8 h-8 flex items-center justify-center text-cyan-200 hover:text-white hover:border-[#00F0FF] cursor-pointer transition-colors"
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            className="text-[#00F0FF]"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3.2" stroke="currentColor" strokeWidth="1.9" />
            <path
              d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
              stroke="currentColor"
              strokeWidth="1.5"
            />
          </svg>
        </button>
      </div>

      {/* Compact Upper Minimalist Logo & Title Lockup */}
      <div className="flex flex-col items-center text-center">
        <div className="flex items-center gap-2 mb-0.5">
          <svg
            width="24"
            height="24"
            viewBox="0 0 40 40"
            fill="none"
            aria-hidden="true"
          >
            <polygon
              points="20,2 36,11 36,29 20,38 4,29 4,11"
              fill="rgba(7,11,20,0.88)"
              stroke="#00F0FF"
              strokeWidth="2"
            />
            <polygon
              points="20,7 31,13.5 31,26.5 20,33 9,26.5 9,13.5"
              fill="none"
              stroke="rgba(0,240,255,0.45)"
              strokeWidth="1.1"
            />
            <path
              d="M20 10L27 27H23.2L21.7 23.2H18.3L16.8 27H13L20 10ZM19.2 20.2H20.8L20 17.6L19.2 20.2Z"
              fill="#00F0FF"
            />
          </svg>
          <h1
            className="font-display text-lg sm:text-2xl font-bold tracking-[0.22em] text-white"
            style={{
              textShadow:
                '0 1px 14px rgba(0, 240, 255, 0.38), 0 2px 10px rgba(0, 0, 0, 0.95)',
            }}
          >
            PROTOCOLE AEGIS
          </h1>
        </div>
        <p
          className="font-display text-[9.5px] sm:text-[10.5px] tracking-[0.24em] uppercase text-cyan-300/90 max-w-[90vw] truncate"
          style={{ textShadow: '0 1px 8px rgba(0,0,0,0.95)' }}
          title={location.label}
        >
          {location.label}
        </p>
      </div>

      {/* Compact Lower City Selector & Deployment CTAs */}
      <div className="flex flex-col items-center gap-2 w-full max-w-[94vw]">
        <div
          role="tablist"
          aria-label="Choisir une ville et son monument historique"
          className="pointer-events-auto aegis-panel px-1.5 py-1 flex flex-wrap items-center justify-center gap-1"
        >
          {ICONIC_CITIES.map((city) => {
            const isSelected = !location.isCustom && activeCity.cityId === city.cityId;
            return (
              <button
                key={city.cityId}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-city-preset={city.cityId}
                disabled={isLocating}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSelectCity(city);
                }}
                className={`px-2 py-1 text-left transition-colors cursor-pointer border whitespace-nowrap shrink-0 flex items-center gap-1 ${
                  isSelected
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white shadow-[0_0_12px_rgba(0,240,255,0.24)]'
                    : 'bg-[#091222]/80 border-slate-700/70 text-slate-300 hover:text-white hover:border-cyan-400/60'
                }`}
              >
                <span className="font-display text-[9.5px] font-bold tracking-[0.08em] uppercase">
                  {city.cityName}
                </span>
                <span className="text-slate-500 text-[9px]" aria-hidden="true">
                  ·
                </span>
                <span
                  className={`font-mono-num text-[9px] tracking-wide ${
                    isSelected ? 'text-cyan-200' : 'text-slate-400'
                  }`}
                >
                  {city.cityId === 'london' ? 'Big Ben' : city.monumentName}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 w-full">
          <button
            type="button"
            data-start="true"
            disabled={isLocating}
            onClick={(e) => {
              e.currentTarget.blur();
              onDeployCity(deployTarget);
            }}
            className="pointer-events-auto group relative whitespace-nowrap max-w-[260px] truncate px-5 py-2 font-display text-[11px] font-bold tracking-[0.16em] uppercase text-[#041018] bg-[#00F0FF] hover:bg-[#66f8ff] active:scale-[0.98] disabled:opacity-60 transition-all cursor-pointer border border-cyan-100/85 shadow-[0_0_22px_rgba(0,240,255,0.4)]"
            style={{
              clipPath:
                'polygon(9px 0, 100% 0, 100% calc(100% - 9px), calc(100% - 9px) 100%, 0 100%, 0 9px)',
            }}
          >
            DÉPLOYER — {deployLabel}
          </button>

          <button
            type="button"
            data-custom-address-btn="true"
            disabled={isLocating}
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenCustomAddress();
            }}
            className={`pointer-events-auto aegis-panel group relative flex items-center justify-center gap-1.5 whitespace-nowrap px-4 py-2 font-display text-[11px] font-bold tracking-[0.14em] uppercase active:scale-[0.98] disabled:opacity-75 transition-all cursor-pointer shadow-[0_0_18px_rgba(0,0,0,0.6)] ${
              location.isCustom
                ? 'border-[#00F0FF] text-white bg-[#00F0FF]/16'
                : 'text-cyan-200 hover:text-white hover:border-[#00F0FF]'
            }`}
            style={{
              clipPath:
                'polygon(9px 0, 100% 0, 100% calc(100% - 9px), calc(100% - 9px) 100%, 0 100%, 0 9px)',
            }}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              className="text-[#00F0FF]"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="1.9" />
              <path d="M16 16L20.5 20.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
            </svg>
            <span>ADRESSE CUSTOM</span>
          </button>

          <button
            type="button"
            data-geolocate="true"
            disabled={isLocating}
            onClick={(e) => {
              e.currentTarget.blur();
              onDefendNeighborhood();
            }}
            className="pointer-events-auto aegis-panel group relative flex items-center justify-center gap-1.5 whitespace-nowrap px-4 py-2 font-display text-[11px] font-bold tracking-[0.14em] uppercase text-cyan-200 hover:text-white hover:border-[#00F0FF] active:scale-[0.98] disabled:opacity-75 transition-all cursor-pointer shadow-[0_0_18px_rgba(0,0,0,0.6)]"
            style={{
              clipPath:
                'polygon(9px 0, 100% 0, 100% calc(100% - 9px), calc(100% - 9px) 100%, 0 100%, 0 9px)',
            }}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              className={isLocating ? 'animate-spin text-[#00F0FF]' : 'text-[#00F0FF]'}
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="6.5" stroke="currentColor" strokeWidth="1.8" />
              <circle cx="12" cy="12" r="2.2" fill="currentColor" />
              <line x1="12" y1="2" x2="12" y2="5.5" stroke="currentColor" strokeWidth="1.8" />
              <line x1="12" y1="18.5" x2="12" y2="22" stroke="currentColor" strokeWidth="1.8" />
              <line x1="2" y1="12" x2="5.5" y2="12" stroke="currentColor" strokeWidth="1.8" />
              <line x1="18.5" y1="12" x2="22" y2="12" stroke="currentColor" strokeWidth="1.8" />
            </svg>
            <span>
              {isLocating ? 'LOCALISATION GPS...' : 'MON QUARTIER'}
            </span>
          </button>
        </div>

        {/* Inline Geolocation Permission / Error Feedback */}
        {geoMessage && (
          <div
            role="status"
            aria-live="polite"
            className={`pointer-events-auto px-3 py-1 font-mono-num text-[10px] tracking-wide border text-center max-w-md ${
              geoStatus === 'error'
                ? 'bg-[#1a0a10]/92 border-rose-400/55 text-rose-200'
                : 'bg-[#071322]/92 border-cyan-400/55 text-cyan-200'
            }`}
          >
            {geoMessage}
          </div>
        )}

        <p
          className="text-[9.5px] font-mono-num tracking-wide text-slate-300/85 text-center sm:whitespace-nowrap"
          style={{ textShadow: '0 1px 5px rgba(0,0,0,0.98)' }}
        >
          5 Niveaux · V Caméra · ZQSD · Molette Zoom · Clic Droit Orbite · Espace Missiles · 1 EMP · T Optique
        </p>
      </div>
    </div>
  );
}
