import { formatLatLngPair } from './rules';
import type { MissionLocation, RunSummary } from './types';

export const ADDRESS_HISTORY_STORAGE_KEY = 'aegis_custom_address_history_v1';
export const MATCH_HISTORY_STORAGE_KEY = 'aegis_match_history_v1';

export const MAX_ADDRESS_HISTORY = 12;
export const MAX_MATCH_HISTORY = 30;

export interface SavedAddressEntry {
  id: string;
  location: MissionLocation;
  savedAt: number;
  lastUsedAt: number;
  useCount: number;
}

export interface MatchHistoryEntry {
  id: string;
  playedAt: number;
  outcome: 'victory' | 'defeat';
  locationName: string;
  locationCoords: string;
  isCustomLocation: boolean;
  waveReached: number;
  totalWaves: number;
  score: number;
  kills: number;
  turretsBuilt: number;
  hqHp: number;
  hqMaxHp: number;
  elapsedSeconds: number;
}

export interface PlayerLifetimeStats {
  totalMatches: number;
  victories: number;
  defeats: number;
  winRatePct: number;
  bestScore: number;
  totalScore: number;
  avgScore: number;
  totalKills: number;
  totalTurretsBuilt: number;
  totalElapsedSeconds: number;
  favoriteSector: string | null;
}

function normalizeNameKey(value?: string | null): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isSameAddress(a: MissionLocation, b: MissionLocation): boolean {
  const closeCoords =
    Math.abs(a.lat - b.lat) < 0.00045 && Math.abs(a.lng - b.lng) < 0.00045;
  if (closeCoords) return true;
  const keyA = normalizeNameKey(a.label);
  const keyB = normalizeNameKey(b.label);
  return keyA.length > 0 && keyA === keyB;
}

/**
 * Inserts or updates a custom MissionLocation in the user's address history.
 * Deduplicates by geographic proximity (~50m) or identical label, bumps to top,
 * increments useCount, and caps list size cleanly.
 */
export function upsertAddressHistory(
  entries: readonly SavedAddressEntry[],
  location: MissionLocation,
  nowMs: number = Date.now(),
  maxEntries: number = MAX_ADDRESS_HISTORY
): SavedAddressEntry[] {
  if (
    !location.isCustom ||
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lng)
  ) {
    return [...entries];
  }

  const existing = entries.find((e) => isSameAddress(e.location, location));
  const others = entries.filter((e) => !isSameAddress(e.location, location));

  const nextEntry: SavedAddressEntry = existing
    ? {
        id: existing.id,
        location: {
          ...existing.location,
          ...location,
          altitude:
            typeof location.altitude === 'number' && Number.isFinite(location.altitude)
              ? location.altitude
              : existing.location.altitude ?? null,
        },
        savedAt: existing.savedAt,
        lastUsedAt: nowMs,
        useCount: existing.useCount + 1,
      }
    : {
        id: `addr-${nowMs}-${Math.abs(Math.round(location.lat * 10000))}-${Math.abs(Math.round(location.lng * 10000))}`,
        location: { ...location },
        savedAt: nowMs,
        lastUsedAt: nowMs,
        useCount: 1,
      };

  return [nextEntry, ...others].slice(0, Math.max(1, maxEntries));
}

export function removeAddressHistoryEntry(
  entries: readonly SavedAddressEntry[],
  id: string
): SavedAddressEntry[] {
  return entries.filter((e) => e.id !== id);
}

/**
 * Resolves a human-readable sector/location display title for match history logs.
 */
export function resolveLocationDisplayName(location: MissionLocation): string {
  if (location.isCustom) {
    return (
      location.cityName?.trim() ||
      location.monumentName?.trim() ||
      location.radarTag ||
      'Secteur Personnalisé'
    );
  }
  const city = location.cityName?.trim() || 'Paris';
  const monument = location.monumentName?.trim();
  return monument ? `${city} · ${monument}` : city;
}

/**
 * Prepends a finished match record to the player's match history, capped at maxEntries.
 */
export function appendMatchHistory(
  entries: readonly MatchHistoryEntry[],
  summary: RunSummary,
  location: MissionLocation,
  nowMs: number = Date.now(),
  maxEntries: number = MAX_MATCH_HISTORY
): MatchHistoryEntry[] {
  const coords = formatLatLngPair(location.lat, location.lng);
  const record: MatchHistoryEntry = {
    id: `match-${nowMs}-${summary.score}-${summary.kills}`,
    playedAt: nowMs,
    outcome: summary.outcome,
    locationName: resolveLocationDisplayName(location),
    locationCoords: coords.combined,
    isCustomLocation: Boolean(location.isCustom),
    waveReached: Math.max(1, Math.round(summary.waveReached)),
    totalWaves: Math.max(1, Math.round(summary.totalWaves)),
    score: Math.max(0, Math.round(summary.score)),
    kills: Math.max(0, Math.round(summary.kills)),
    turretsBuilt: Math.max(0, Math.round(summary.turretsBuilt)),
    hqHp: Math.max(0, Math.round(summary.hqHp)),
    hqMaxHp: Math.max(1, Math.round(summary.hqMaxHp)),
    elapsedSeconds: Math.max(0, Math.round(summary.elapsedSeconds)),
  };

  return [record, ...entries].slice(0, Math.max(1, maxEntries));
}

/**
 * Aggregates lifetime combat & tactical performance stats from stored match history.
 */
export function computeLifetimeStats(
  entries: readonly MatchHistoryEntry[]
): PlayerLifetimeStats {
  if (entries.length === 0) {
    return {
      totalMatches: 0,
      victories: 0,
      defeats: 0,
      winRatePct: 0,
      bestScore: 0,
      totalScore: 0,
      avgScore: 0,
      totalKills: 0,
      totalTurretsBuilt: 0,
      totalElapsedSeconds: 0,
      favoriteSector: null,
    };
  }

  let victories = 0;
  let defeats = 0;
  let bestScore = 0;
  let totalScore = 0;
  let totalKills = 0;
  let totalTurretsBuilt = 0;
  let totalElapsedSeconds = 0;
  const sectorCounts = new Map<string, number>();

  for (const m of entries) {
    if (m.outcome === 'victory') victories += 1;
    else defeats += 1;

    if (m.score > bestScore) bestScore = m.score;
    totalScore += m.score;
    totalKills += m.kills;
    totalTurretsBuilt += m.turretsBuilt;
    totalElapsedSeconds += m.elapsedSeconds;

    const sector = m.locationName.trim();
    if (sector) {
      sectorCounts.set(sector, (sectorCounts.get(sector) ?? 0) + 1);
    }
  }

  let favoriteSector: string | null = null;
  let maxSectorCount = 0;
  for (const [sector, count] of sectorCounts.entries()) {
    if (count > maxSectorCount) {
      maxSectorCount = count;
      favoriteSector = sector;
    }
  }

  const totalMatches = entries.length;
  return {
    totalMatches,
    victories,
    defeats,
    winRatePct: Math.round((victories / totalMatches) * 100),
    bestScore,
    totalScore,
    avgScore: Math.round(totalScore / totalMatches),
    totalKills,
    totalTurretsBuilt,
    totalElapsedSeconds,
    favoriteSector,
  };
}

export function formatDurationCompact(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

export function formatRelativeDateFr(
  timestampMs: number,
  nowMs: number = Date.now()
): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return 'À l’instant';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Il y a ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `Il y a ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Hier';
  if (diffDays < 7) return `Il y a ${diffDays} j`;
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: 'short',
    }).format(new Date(timestampMs));
  } catch {
    return `${diffDays}j`;
  }
}

function isValidAddressEntry(raw: unknown): raw is SavedAddressEntry {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  const loc = obj.location as Record<string, unknown> | undefined;
  return (
    typeof obj.id === 'string' &&
    obj.id.length > 0 &&
    typeof obj.savedAt === 'number' &&
    typeof obj.lastUsedAt === 'number' &&
    typeof obj.useCount === 'number' &&
    Boolean(loc) &&
    typeof loc?.lat === 'number' &&
    Number.isFinite(loc.lat) &&
    typeof loc?.lng === 'number' &&
    Number.isFinite(loc.lng) &&
    typeof loc?.label === 'string'
  );
}

function isValidMatchEntry(raw: unknown): raw is MatchHistoryEntry {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    typeof obj.playedAt === 'number' &&
    (obj.outcome === 'victory' || obj.outcome === 'defeat') &&
    typeof obj.locationName === 'string' &&
    typeof obj.score === 'number' &&
    typeof obj.kills === 'number' &&
    typeof obj.waveReached === 'number' &&
    typeof obj.totalWaves === 'number'
  );
}

export function parseAddressHistoryJson(raw: string | null): SavedAddressEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidAddressEntry).slice(0, MAX_ADDRESS_HISTORY);
  } catch {
    return [];
  }
}

export function parseMatchHistoryJson(raw: string | null): MatchHistoryEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidMatchEntry).slice(0, MAX_MATCH_HISTORY);
  } catch {
    return [];
  }
}

export function loadAddressHistory(): SavedAddressEntry[] {
  try {
    return parseAddressHistoryJson(
      window.localStorage.getItem(ADDRESS_HISTORY_STORAGE_KEY)
    );
  } catch {
    return [];
  }
}

export function saveAddressHistory(entries: readonly SavedAddressEntry[]): void {
  try {
    window.localStorage.setItem(
      ADDRESS_HISTORY_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_ADDRESS_HISTORY))
    );
  } catch {
    // Ignore quota / private browsing errors
  }
}

export function clearAddressHistory(): void {
  try {
    window.localStorage.removeItem(ADDRESS_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadMatchHistory(): MatchHistoryEntry[] {
  try {
    return parseMatchHistoryJson(
      window.localStorage.getItem(MATCH_HISTORY_STORAGE_KEY)
    );
  } catch {
    return [];
  }
}

export function saveMatchHistory(entries: readonly MatchHistoryEntry[]): void {
  try {
    window.localStorage.setItem(
      MATCH_HISTORY_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_MATCH_HISTORY))
    );
  } catch {
    // Ignore quota / private browsing errors
  }
}

export function clearMatchHistory(): void {
  try {
    window.localStorage.removeItem(MATCH_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
