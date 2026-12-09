import { formatLatLngPair } from './rules';
import type { MissionLocation } from './types';

export interface ParsedCoordinates {
  lat: number;
  lng: number;
}

/**
 * Parses direct latitude/longitude input entered by the user.
 * Supports:
 * - "48.8738, 2.2950"
 * - "48.8738 2.2950"
 * - "-33.8568, 151.2153"
 * - "48.8738° N, 2.2950° E" / "40.7484 N, 73.9857 W"
 */
export function parseCoordinateInput(raw: string): ParsedCoordinates | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Match optional signed decimals + optional N/S and E/W hemisphere markers
  const regex =
    /^([+-]?\d{1,2}(?:\.\d+)?)\s*°?\s*([NSns])?[\s,;]+([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([EWew])?$/;
  const match = trimmed.match(regex);
  if (!match) return null;

  let lat = Number.parseFloat(match[1]);
  const latHem = match[2]?.toUpperCase();
  let lng = Number.parseFloat(match[3]);
  const lngHem = match[4]?.toUpperCase();

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  if (latHem === 'S') lat = -Math.abs(lat);
  else if (latHem === 'N') lat = Math.abs(lat);

  if (lngHem === 'W') lng = -Math.abs(lng);
  else if (lngHem === 'E') lng = Math.abs(lng);

  // Exclude extreme polar latitudes where 3D tiles projection degenerates
  if (lat < -85 || lat > 85 || lng < -180 || lng > 180) {
    return null;
  }

  return { lat, lng };
}

/**
 * Extracts a concise, readable tactical title for CTA buttons and radar tags.
 */
export function extractShortPlaceTitle(
  displayName?: string | null,
  formattedAddress?: string | null,
  fallback = 'SECTEUR CUSTOM'
): string {
  const rawName = (displayName ?? '').trim();
  if (rawName.length > 0) {
    return rawName.length > 26 ? `${rawName.slice(0, 24).trim()}…` : rawName;
  }

  const rawAddr = (formattedAddress ?? '').trim();
  if (rawAddr.length > 0) {
    const firstPart = rawAddr.split(',')[0]?.trim() || rawAddr;
    return firstPart.length > 26
      ? `${firstPart.slice(0, 24).trim()}…`
      : firstPart;
  }

  return fallback;
}

/**
 * Builds a compact uppercase radar tag (max 14 characters) for the TacticalRadar header.
 */
export function buildCompactRadarTag(title: string): string {
  const clean = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  if (!clean) return 'CUSTOM';
  return clean.length > 14 ? clean.slice(0, 14).trim() : clean;
}

/**
 * Constructs a validated MissionLocation for any custom searched address or coordinate pair.
 */
export function buildCustomMissionLocation(params: {
  lat: number;
  lng: number;
  altitude?: number | null;
  displayName?: string | null;
  formattedAddress?: string | null;
}): MissionLocation {
  const coords = formatLatLngPair(params.lat, params.lng);
  const shortTitle = extractShortPlaceTitle(
    params.displayName,
    params.formattedAddress,
    coords.combined
  );
  const addrClean = (params.formattedAddress ?? '').trim();
  const displayClean = (params.displayName ?? '').trim();

  let detailLine = coords.combined;
  if (displayClean && addrClean && !addrClean.toLowerCase().startsWith(displayClean.toLowerCase())) {
    detailLine = `${displayClean} · ${addrClean}`;
  } else if (addrClean) {
    detailLine = addrClean;
  } else if (displayClean) {
    detailLine = `${displayClean} · ${coords.combined}`;
  }

  const truncatedDetail =
    detailLine.length > 68 ? `${detailLine.slice(0, 65).trim()}…` : detailLine;

  return {
    lat: params.lat,
    lng: params.lng,
    altitude:
      typeof params.altitude === 'number' && Number.isFinite(params.altitude)
        ? params.altitude
        : null,
    cityName: shortTitle,
    monumentName: addrClean || coords.combined,
    label: `SECTEUR CUSTOM · ${truncatedDetail.toUpperCase()}`,
    radarTag: buildCompactRadarTag(shortTitle),
    isCustom: true,
  };
}
