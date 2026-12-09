/// <reference types="google.maps" />
import { importLibrary, setOptions } from '@googlemaps/js-api-loader';
import {
  buildCustomMissionLocation,
  parseCoordinateInput,
} from '../game/addressUtils';
import type { MissionLocation } from '../game/types';

// Mandatory Google Maps Platform usage attribution ID (Places API New)
// Docs: https://developers.google.com/maps/documentation/javascript/place-autocomplete-data?utm_campaign=gmp_mcp_codeassist_v1_aistudio
const USAGE_ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];

export interface AddressSuggestionItem {
  id: string;
  mainText: string;
  secondaryText: string;
  fullText: string;
  /** Native Places API (New) prediction object when sourced from Google Places */
  prediction?: google.maps.places.PlacePrediction;
  /** Direct parsed coordinate location when user enters lat, lng */
  directLocation?: MissionLocation;
}

let mapsOptionsConfigured = false;
let placesLibPromise: Promise<google.maps.PlacesLibrary> | null = null;
let elevationLibPromise: Promise<google.maps.ElevationLibrary> | null = null;
let activeSessionToken: google.maps.places.AutocompleteSessionToken | null = null;

function getMapsApiKey(): string {
  const key = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
  return key.trim();
}

export function hasGoogleMapsApiKey(): boolean {
  const key = getMapsApiKey();
  return key.length > 0 && key !== 'MY_GOOGLE_MAPS_API_KEY';
}

function ensureMapsOptions(): void {
  if (!mapsOptionsConfigured) {
    setOptions({
      key: getMapsApiKey(),
      v: 'weekly',
      language: 'fr',
    });
    mapsOptionsConfigured = true;
  }
}

async function loadPlacesLibrary(): Promise<google.maps.PlacesLibrary> {
  if (!hasGoogleMapsApiKey()) {
    throw new Error('NO_API_KEY');
  }
  ensureMapsOptions();
  if (!placesLibPromise) {
    placesLibPromise = importLibrary('places').catch((err) => {
      placesLibPromise = null;
      throw err;
    });
  }
  return placesLibPromise;
}

/**
 * Best-effort ground elevation lookup (meters above sea level) via Google Maps ElevationService.
 * Never throws or blocks longer than 1.8s — TilesManager also performs automatic 3-stage
 * 3D raycast calibration regardless of whether Elevation API is enabled.
 */
async function fetchElevationMeters(
  lat: number,
  lng: number
): Promise<number | null> {
  if (!hasGoogleMapsApiKey()) return null;
  try {
    ensureMapsOptions();
    if (!elevationLibPromise) {
      elevationLibPromise = importLibrary('elevation').catch((err) => {
        elevationLibPromise = null;
        throw err;
      });
    }
    const elevLib = await Promise.race([
      elevationLibPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    if (!elevLib) return null;

    const elevator = new elevLib.ElevationService();
    const res = await Promise.race([
      elevator.getElevationForLocations({ locations: [{ lat, lng }] }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1800)),
    ]);
    const elev = res?.results?.[0]?.elevation;
    return typeof elev === 'number' && Number.isFinite(elev) ? elev : null;
  } catch {
    return null;
  }
}

async function getOrCreateSessionToken(
  placesLib: google.maps.PlacesLibrary
): Promise<google.maps.places.AutocompleteSessionToken> {
  if (!activeSessionToken) {
    activeSessionToken = new placesLib.AutocompleteSessionToken();
  }
  return activeSessionToken;
}

export function resetAutocompleteSession(): void {
  activeSessionToken = null;
}

/**
 * Fetches live address & place autocomplete predictions via Google Maps Platform
 * Places API (New) (`AutocompleteSuggestion.fetchAutocompleteSuggestions`).
 * Also supports direct `lat, lng` coordinate entry with instant resolution.
 */
export async function fetchAddressSuggestions(
  rawQuery: string,
  origin?: { lat: number; lng: number }
): Promise<AddressSuggestionItem[]> {
  const query = rawQuery.trim();
  if (query.length < 2) return [];

  // Instant zero-latency resolution when user types GPS coordinates directly
  const parsedCoords = parseCoordinateInput(query);
  if (parsedCoords) {
    const loc = buildCustomMissionLocation({
      lat: parsedCoords.lat,
      lng: parsedCoords.lng,
    });
    return [
      {
        id: `coords-${parsedCoords.lat.toFixed(5)}-${parsedCoords.lng.toFixed(5)}`,
        mainText: `Coordonnées GPS (${parsedCoords.lat.toFixed(4)}, ${parsedCoords.lng.toFixed(4)})`,
        secondaryText: 'Position directe sur Google Maps 3D Tiles',
        fullText: loc.label,
        directLocation: loc,
      },
    ];
  }

  const placesLib = await loadPlacesLibrary();
  const sessionToken = await getOrCreateSessionToken(placesLib);

  // Per Places API (New) Autocomplete Data specification
  const request: google.maps.places.AutocompleteRequest & {
    internalUsageAttributionIds?: string[];
  } = {
    input: query,
    sessionToken,
    language: 'fr',
    internalUsageAttributionIds: USAGE_ATTRIBUTION_IDS,
  };

  if (origin) {
    request.origin = { lat: origin.lat, lng: origin.lng };
  }

  const { suggestions } =
    await placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);

  const items: AddressSuggestionItem[] = [];
  for (const s of suggestions ?? []) {
    const pred = s.placePrediction;
    if (!pred) continue;
    const mainText = pred.mainText?.text || pred.text?.text || '';
    const secondaryText = pred.secondaryText?.text || '';
    const fullText = pred.text?.text || [mainText, secondaryText].filter(Boolean).join(', ');
    if (!mainText) continue;
    items.push({
      id: pred.placeId || fullText,
      mainText,
      secondaryText,
      fullText,
      prediction: pred,
    });
  }

  return items;
}

/**
 * Concludes the Places Autocomplete session by calling `place.fetchFields`
 * with a minimal field mask (`displayName`, `formattedAddress`, `location`),
 * enriches ground altitude via ElevationService when available,
 * then rotates the session token for the next search.
 */
export async function resolveSuggestionToLocation(
  item: AddressSuggestionItem
): Promise<MissionLocation> {
  if (item.directLocation) {
    const altitude = await fetchElevationMeters(
      item.directLocation.lat,
      item.directLocation.lng
    );
    return { ...item.directLocation, altitude };
  }
  if (!item.prediction) {
    throw new Error('INVALID_SUGGESTION');
  }

  const place = item.prediction.toPlace();
  await place.fetchFields({
    fields: ['displayName', 'formattedAddress', 'location'],
  });

  // Always rotate session token immediately after fetchFields concludes the session
  resetAutocompleteSession();

  const loc = place.location;
  if (!loc) {
    throw new Error('NO_COORDINATES');
  }

  const lat = loc.lat();
  const lng = loc.lng();
  const altitude = await fetchElevationMeters(lat, lng);

  return buildCustomMissionLocation({
    lat,
    lng,
    altitude,
    displayName: place.displayName ?? item.mainText,
    formattedAddress: place.formattedAddress ?? item.fullText,
  });
}

/**
 * Resolves a submitted free-text address or landmark query via Places API (New)
 * `Place.searchByText` (or direct coordinate parsing).
 */
export async function searchCustomAddress(
  rawQuery: string,
  biasOrigin?: { lat: number; lng: number }
): Promise<MissionLocation[]> {
  const query = rawQuery.trim();
  if (!query) return [];

  const parsedCoords = parseCoordinateInput(query);
  if (parsedCoords) {
    const altitude = await fetchElevationMeters(parsedCoords.lat, parsedCoords.lng);
    return [
      buildCustomMissionLocation({
        lat: parsedCoords.lat,
        lng: parsedCoords.lng,
        altitude,
      }),
    ];
  }

  const placesLib = await loadPlacesLibrary();
  const request: google.maps.places.SearchByTextRequest & {
    internalUsageAttributionIds?: string[];
  } = {
    textQuery: query,
    fields: ['displayName', 'formattedAddress', 'location'],
    maxResultCount: 5,
    language: 'fr',
    internalUsageAttributionIds: USAGE_ATTRIBUTION_IDS,
  };

  if (biasOrigin) {
    request.locationBias = { lat: biasOrigin.lat, lng: biasOrigin.lng };
  }

  const { places } = await placesLib.Place.searchByText(request);
  const resolved: MissionLocation[] = [];

  for (let i = 0; i < (places ?? []).length; i++) {
    const place = places![i];
    if (!place.location) continue;
    const lat = place.location.lat();
    const lng = place.location.lng();
    const altitude = i === 0 ? await fetchElevationMeters(lat, lng) : null;
    resolved.push(
      buildCustomMissionLocation({
        lat,
        lng,
        altitude,
        displayName: place.displayName,
        formattedAddress: place.formattedAddress,
      })
    );
  }

  return resolved;
}
