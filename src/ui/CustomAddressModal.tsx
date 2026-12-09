import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  type SavedAddressEntry,
  formatRelativeDateFr,
} from '../game/historyStore';
import { formatLatLngPair } from '../game/rules';
import type { MissionLocation } from '../game/types';
import {
  type AddressSuggestionItem,
  fetchAddressSuggestions,
  hasGoogleMapsApiKey,
  resetAutocompleteSession,
  resolveSuggestionToLocation,
  searchCustomAddress,
} from '../world/placesSearchService';

interface CustomAddressModalProps {
  currentLocation: MissionLocation;
  addressHistory: SavedAddressEntry[];
  onPreviewLocation: (loc: MissionLocation) => void;
  onDeployLocation: (loc: MissionLocation) => void;
  onRemoveHistoryItem: (id: string) => void;
  onClearHistory: () => void;
  onClose: () => void;
}

export function CustomAddressModal({
  currentLocation,
  addressHistory,
  onPreviewLocation,
  onDeployLocation,
  onRemoveHistoryItem,
  onClearHistory,
  onClose,
}: CustomAddressModalProps) {
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<AddressSuggestionItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [status, setStatus] = useState<'idle' | 'loading' | 'resolving' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedLoc, setSelectedLoc] = useState<MissionLocation | null>(
    currentLocation.isCustom ? currentLocation : null
  );

  const inputRef = useRef<HTMLInputElement | null>(null);
  const newestReqIdRef = useRef(0);
  const skipNextFetchRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    const onGlobalKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onGlobalKey, true);
    return () => {
      window.removeEventListener('keydown', onGlobalKey, true);
      resetAutocompleteSession();
    };
  }, [onClose]);

  // Debounced live autocomplete predictions via Places API (New)
  useEffect(() => {
    if (skipNextFetchRef.current) {
      skipNextFetchRef.current = false;
      return;
    }
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      setActiveIndex(-1);
      if (status === 'loading') setStatus('idle');
      return;
    }

    const reqId = ++newestReqIdRef.current;
    const timer = window.setTimeout(async () => {
      setStatus('loading');
      setErrorMsg(null);
      try {
        const items = await fetchAddressSuggestions(trimmed, {
          lat: currentLocation.lat,
          lng: currentLocation.lng,
        });
        if (reqId !== newestReqIdRef.current) return;
        setSuggestions(items);
        setActiveIndex(items.length > 0 ? 0 : -1);
        setStatus('idle');
      } catch (err) {
        if (reqId !== newestReqIdRef.current) return;
        setSuggestions([]);
        setActiveIndex(-1);
        setStatus('error');
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'NO_API_KEY') {
          setErrorMsg(
            'Clé Google Maps absente pour la recherche d’adresse. Saisissez des coordonnées GPS (ex : 48.8738, 2.2950).'
          );
        } else {
          setErrorMsg(
            'Recherche Places indisponible pour cette requête. Vérifiez le réseau ou saisissez des coordonnées GPS (ex : 48.8738, 2.2950).'
          );
        }
      }
    }, 280);

    return () => window.clearTimeout(timer);
  }, [query, currentLocation.lat, currentLocation.lng]);

  const handleSelectSuggestion = async (item: AddressSuggestionItem) => {
    setStatus('resolving');
    setErrorMsg(null);
    try {
      const loc = await resolveSuggestionToLocation(item);
      skipNextFetchRef.current = true;
      setSelectedLoc(loc);
      setQuery(item.mainText);
      setSuggestions([]);
      setActiveIndex(-1);
      setStatus('idle');
      onPreviewLocation(loc);
    } catch {
      setStatus('error');
      setErrorMsg(
        'Impossible de récupérer les coordonnées de ce lieu. Essayez une autre adresse ou des coordonnées GPS.'
      );
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    // If user highlighted an autocomplete suggestion, resolve it directly
    if (activeIndex >= 0 && suggestions[activeIndex]) {
      await handleSelectSuggestion(suggestions[activeIndex]);
      return;
    }

    setStatus('resolving');
    setErrorMsg(null);
    try {
      const results = await searchCustomAddress(trimmed, {
        lat: currentLocation.lat,
        lng: currentLocation.lng,
      });
      if (results.length === 0) {
        setStatus('error');
        setErrorMsg(
          'Aucune adresse trouvée. Essayez avec le nom de la ville ou des coordonnées GPS (ex : 48.8738, 2.2950).'
        );
        return;
      }
      const best = results[0];
      setSelectedLoc(best);
      setSuggestions([]);
      setActiveIndex(-1);
      setStatus('idle');
      onPreviewLocation(best);
    } catch (err) {
      setStatus('error');
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'NO_API_KEY') {
        setErrorMsg(
          'Clé Google Maps non configurée. Vous pouvez saisir des coordonnées GPS directement (ex : 48.8738, 2.2950).'
        );
      } else {
        setErrorMsg(
          'Impossible de rechercher cette adresse actuellement. Vérifiez votre connexion ou saisissez lat, lng (ex : 48.8738, 2.2950).'
        );
      }
    }
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    }
  };

  const selectedCoords = selectedLoc
    ? formatLatLngPair(selectedLoc.lat, selectedLoc.lng)
    : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Rechercher une adresse personnalisée"
      data-testid="custom-address-modal"
      className="pointer-events-auto fixed inset-0 z-40 flex items-start justify-center pt-16 px-3 bg-[#030710]/55"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="aegis-panel w-full max-w-lg border border-cyan-400/50 shadow-[0_14px_46px_rgba(0,0,0,0.85)] overflow-hidden">
        {/* Compact Header */}
        <div className="flex items-center justify-between px-3.5 py-2 border-b border-cyan-400/25 bg-[#060c18]">
          <div className="flex items-center gap-2">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              className="text-[#00F0FF]"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
              <path d="M16.5 16.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <h2 className="font-display text-xs font-bold tracking-[0.18em] uppercase text-white">
              ADRESSE PERSONNALISÉE
            </h2>
          </div>

          <button
            type="button"
            data-close-address="true"
            onClick={onClose}
            className="px-2 py-0.5 border border-slate-600/70 bg-slate-900/80 hover:border-[#00F0FF] hover:text-white text-slate-300 font-display text-[9px] font-bold tracking-[0.14em] uppercase cursor-pointer transition-colors"
          >
            FERMER [ÉCHAP]
          </button>
        </div>

        {/* Search Form */}
        <div className="p-3.5 flex flex-col gap-2.5">
          <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                data-address-input="true"
                autoComplete="off"
                placeholder="Adresse, monument, ville ou lat, lng (ex : 48.8738, 2.2950)"
                aria-label="Saisir une adresse ou des coordonnées GPS"
                className="w-full px-3 py-2 pr-7 bg-[#050a14] border border-cyan-400/40 focus:border-[#00F0FF] focus:outline-none text-xs text-white placeholder:text-slate-500 font-sans"
              />
              {query.length > 0 && (
                <button
                  type="button"
                  aria-label="Effacer la recherche"
                  onClick={() => {
                    setQuery('');
                    setSuggestions([]);
                    setActiveIndex(-1);
                    setErrorMsg(null);
                    inputRef.current?.focus();
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            <button
              type="submit"
              data-address-submit="true"
              disabled={!query.trim() || status === 'resolving'}
              className="px-3.5 py-2 bg-[#00F0FF] hover:bg-[#66f8ff] disabled:opacity-50 text-[#041018] font-display text-[10px] font-bold tracking-[0.16em] uppercase cursor-pointer transition-colors shrink-0"
            >
              {status === 'resolving' ? '...' : 'CHERCHER'}
            </button>
          </form>

          {/* Helper Hint */}
          <div className="flex items-center justify-between text-[9px] font-mono-num text-slate-400">
            <span>
              {hasGoogleMapsApiKey()
                ? 'Autocomplétion Google Places (New) + coordonnées GPS directes'
                : 'Mode coordonnées GPS directes actif'}
            </span>
            {status === 'loading' && (
              <span className="text-cyan-300">RECHERCHE…</span>
            )}
          </div>

          {/* Live Autocomplete Suggestions List */}
          {suggestions.length > 0 && (
            <ul
              role="listbox"
              aria-label="Suggestions d’adresses"
              data-testid="address-suggestions"
              className="border border-cyan-400/30 bg-[#070d1a] divide-y divide-slate-800/80 max-h-48 overflow-y-auto"
            >
              {suggestions.map((item, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <li key={item.id} role="option" aria-selected={isActive}>
                    <button
                      type="button"
                      data-address-suggestion-idx={idx}
                      onClick={() => void handleSelectSuggestion(item)}
                      onMouseEnter={() => setActiveIndex(idx)}
                      className={`w-full text-left px-3 py-2 flex items-start gap-2 transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#00F0FF]/16 text-white'
                          : 'text-slate-200 hover:bg-white/5'
                      }`}
                    >
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        className="text-[#00F0FF] mt-0.5 shrink-0"
                        aria-hidden="true"
                      >
                        <path
                          d="M12 2C8.1 2 5 5.1 5 9c0 5.3 7 13 7 13s7-7.7 7-13c0-3.9-3.1-7-7-7Z"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        />
                        <circle cx="12" cy="9" r="2.2" fill="currentColor" />
                      </svg>
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-white truncate">
                          {item.mainText}
                        </div>
                        {item.secondaryText && (
                          <div className="text-[9.5px] text-slate-400 truncate">
                            {item.secondaryText}
                          </div>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Error Feedback */}
          {errorMsg && (
            <div
              role="alert"
              className="px-2.5 py-1.5 bg-[#1b0a11]/92 border border-rose-400/50 text-rose-200 font-mono-num text-[10px]"
            >
              {errorMsg}
            </div>
          )}

          {/* Selected Location Preview Card & Instant Deploy */}
          {selectedLoc && selectedCoords && (
            <div
              data-testid="selected-custom-location"
              className="p-2.5 border border-[#00F0FF]/55 bg-[#061524]/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
            >
              <div className="min-w-0">
                <div className="font-mono-num text-[8.5px] uppercase tracking-[0.16em] text-cyan-300">
                  SECTEUR CHARGÉ EN 3D
                </div>
                <div className="font-display text-xs font-bold text-white truncate">
                  {selectedLoc.cityName ?? selectedLoc.radarTag}
                </div>
                <div className="font-mono-num text-[9.5px] text-slate-300 truncate">
                  {selectedLoc.monumentName || selectedCoords.combined} · {selectedCoords.combined}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-2.5 py-1.5 border border-slate-600/70 bg-slate-900/80 hover:border-cyan-300 text-slate-200 font-display text-[9.5px] font-bold tracking-[0.12em] uppercase cursor-pointer"
                >
                  VOIR 3D
                </button>
                <button
                  type="button"
                  data-deploy-custom="true"
                  onClick={() => onDeployLocation(selectedLoc)}
                  className="px-3 py-1.5 bg-[#00F0FF] hover:bg-[#66f8ff] text-[#041018] font-display text-[9.5px] font-bold tracking-[0.14em] uppercase cursor-pointer"
                >
                  DÉPLOYER ICI
                </button>
              </div>
            </div>
          )}

          {/* Saved Custom Address History (1-click Preview or Instant Replay) */}
          {suggestions.length === 0 && (
            <section
              aria-label="Historique des adresses personnalisées"
              data-testid="address-history-section"
              className="border-t border-slate-800/90 pt-2.5"
            >
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="font-display text-[9.5px] font-bold tracking-[0.16em] uppercase text-cyan-300/90">
                    ADRESSES RÉCENTES
                  </span>
                  {addressHistory.length > 0 && (
                    <span className="font-mono-num text-[9px] text-slate-400">
                      ({addressHistory.length})
                    </span>
                  )}
                </div>

                {addressHistory.length > 0 && (
                  <button
                    type="button"
                    data-clear-address-history="true"
                    onClick={onClearHistory}
                    className="font-mono-num text-[9px] uppercase tracking-[0.1em] text-slate-400 hover:text-rose-300 cursor-pointer transition-colors"
                  >
                    EFFACER TOUT
                  </button>
                )}
              </div>

              {addressHistory.length === 0 ? (
                <p className="text-[10px] text-slate-400/90 font-mono-num py-1">
                  Vos adresses recherchées seront enregistrées ici pour les rejouer en un clic.
                </p>
              ) : (
                <ul
                  data-testid="address-history-list"
                  className="border border-slate-800/90 bg-[#060c18]/90 divide-y divide-slate-800/80 max-h-44 overflow-y-auto"
                >
                  {addressHistory.map((entry) => {
                    const entryCoords = formatLatLngPair(
                      entry.location.lat,
                      entry.location.lng
                    );
                    const entryTitle =
                      entry.location.cityName ?? entry.location.radarTag;
                    const entrySub =
                      entry.location.monumentName || entryCoords.combined;
                    return (
                      <li
                        key={entry.id}
                        data-address-history-item={entry.id}
                        className="px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-white/[0.03] transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedLoc(entry.location);
                            onPreviewLocation(entry.location);
                          }}
                          className="min-w-0 flex-1 text-left cursor-pointer group"
                          title={`Aperçu 3D : ${entryTitle}`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[11px] font-semibold text-white group-hover:text-[#00F0FF] truncate transition-colors">
                              {entryTitle}
                            </span>
                            {entry.useCount > 1 && (
                              <span className="font-mono-num text-[8.5px] px-1 bg-cyan-400/15 border border-cyan-400/30 text-cyan-200 shrink-0">
                                ×{entry.useCount}
                              </span>
                            )}
                          </div>
                          <div className="font-mono-num text-[9px] text-slate-400 truncate">
                            {entrySub} · {formatRelativeDateFr(entry.lastUsedAt)}
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            data-replay-history-id={entry.id}
                            onClick={() => onDeployLocation(entry.location)}
                            className="px-2 py-1 bg-[#00F0FF]/16 hover:bg-[#00F0FF] border border-[#00F0FF]/55 text-cyan-100 hover:text-[#041018] font-display text-[8.5px] font-bold tracking-[0.12em] uppercase cursor-pointer transition-colors"
                          >
                            REJOUER
                          </button>
                          <button
                            type="button"
                            aria-label={`Supprimer ${entryTitle} de l’historique`}
                            onClick={() => onRemoveHistoryItem(entry.id)}
                            className="w-6 h-6 flex items-center justify-center border border-slate-700/70 bg-slate-900/70 hover:border-rose-400/70 hover:text-rose-300 text-slate-400 text-[10px] cursor-pointer transition-colors"
                          >
                            ✕
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
