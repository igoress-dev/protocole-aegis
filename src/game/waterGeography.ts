import type { ApproachCorridor, CityPresetId, Vec2 } from './types';

/**
 * Pure, framework-agnostic maritime & terrain geography rules for Protocole AEGIS.
 *
 * Enforces two core tactical laws across all iconic cities:
 * 1. Ground enemies (Skitter, Sapper, Vanguard) NEVER traverse water bodies;
 *    on island/water-separated sectors (e.g., New York Liberty Island), ground troops are
 *    air-dropped onto verified dry land by Carrier VTOL dropships.
 * 2. Aquatic enemies (Manta stealth hydrofoils) traverse navigable rivers, bays, and harbors
 *    at high speed and bombard quay-side defenses and the HQ directly from the water.
 */

export interface NavalCorridor {
  id: number;
  name: string;
  /** Navigable water approach polyline leading to a quay-side bombardment zone */
  waypoints: Vec2[];
  /** Patrol/strafing track along the waterfront where Manta fires rocket salvos from water */
  loiterTrack: Vec2[];
}

export interface CityWaterProfile {
  cityId: CityPresetId;
  hasWater: boolean;
  waterName: string;
  /** True when the HQ sits on an island surrounded by water so ground troops must arrive via Carrier drop */
  isIslandMap: boolean;
  /** Land-only ground corridors guaranteed to never cross water */
  groundCorridors: ApproachCorridor[];
  /** High-speed naval attack lanes for Manta stealth hydrofoils */
  navalCorridors: NavalCorridor[];
  /** Curated dry-land Carrier VTOL drop zones outside HQ perimeter */
  carrierLandDropZones: Vec2[];
}

// ==================== WATER GEOMETRY PREDICATES ====================

const SEINE_CENTER_X = -108;
const SEINE_CENTER_Z = -125;
const SEINE_ANGLE = Math.PI * 0.24;
const SEINE_COS = Math.cos(SEINE_ANGLE);
const SEINE_SIN = Math.sin(SEINE_ANGLE);
const SEINE_HALF_WIDTH = 48; // Matches 96m river band in ParisFallbackWorld

const LIBERTY_ISLAND_DRY_RADIUS = 88; // Dry Liberty Island landmass around Statue of Liberty (0,0)

const THAMES_WEST_BANK_X = 64; // River Thames lies East of Westminster & Big Ben (x > 64)
const THAMES_EAST_BANK_X = 245;

/**
 * Returns true if local ENU point (x, z) lies inside a navigable water body for the given city.
 * Returns false for inland cities (Rome, Tokyo, Giza) and unknown custom sectors.
 */
export function isPointInWater(
  x: number,
  z: number,
  cityId?: CityPresetId
): boolean {
  if (cityId === 'paris') {
    const dx = x - SEINE_CENTER_X;
    const dz = z - SEINE_CENTER_Z;
    // Transform into Seine local frame (length along local X, width along local Z)
    const localZ = dx * SEINE_SIN + dz * SEINE_COS;
    return Math.abs(localZ) < SEINE_HALF_WIDTH;
  }

  if (cityId === 'new-york') {
    // Liberty Island is dry within radius 88m; Upper New York Bay water surrounds it completely!
    return x * x + z * z > LIBERTY_ISLAND_DRY_RADIUS * LIBERTY_ISLAND_DRY_RADIUS;
  }

  if (cityId === 'london') {
    // River Thames flows North-South along Westminster's Eastern embankment
    return x > THAMES_WEST_BANK_X && x < THAMES_EAST_BANK_X;
  }

  return false;
}

// ==================== PER-CITY TACTICAL PROFILES ====================

const PARIS_PROFILE: CityWaterProfile = {
  cityId: 'paris',
  hasWater: true,
  waterName: 'La Seine',
  isIslandMap: false,
  // All 4 ground corridors stay strictly on the Left Bank (dry Parisian streets, NEVER crossing the Seine!)
  groundCorridors: [
    {
      id: 0,
      name: 'Quai Branly Ouest',
      waypoints: [
        { x: -240, z: 95 },
        { x: -165, z: 58 },
        { x: -95, z: 22 },
        { x: -34, z: 4 },
      ],
    },
    {
      id: 1,
      name: 'Champ-de-Mars Sud-Est',
      waypoints: [
        { x: 180, z: 200 },
        { x: 118, z: 132 },
        { x: 64, z: 72 },
        { x: 24, z: 26 },
      ],
    },
    {
      id: 2,
      name: 'Avenue de la Bourdonnais',
      waypoints: [
        { x: 235, z: -72 },
        { x: 158, z: -48 },
        { x: 92, z: -26 },
        { x: 32, z: -10 },
      ],
    },
    {
      id: 3,
      name: 'Avenue de Suffren Sud-Ouest',
      waypoints: [
        { x: -120, z: 220 },
        { x: -78, z: 148 },
        { x: -42, z: 84 },
        { x: -18, z: 32 },
      ],
    },
  ],
  // Seine naval corridors: Manta hydrofoils race SW->NE and NE->SW along the river!
  navalCorridors: [
    {
      id: 0,
      name: 'Seine Aval (Bir-Hakeim)',
      waypoints: [
        { x: -290, z: 45 },
        { x: -215, z: -25 },
        { x: -138, z: -98 },
        { x: -86, z: -128 },
      ],
      loiterTrack: [
        { x: -158, z: -74 },
        { x: -102, z: -118 },
        { x: -42, z: -168 },
        { x: -108, z: -125 },
      ],
    },
    {
      id: 1,
      name: 'Seine Amont (Pont de l’Alma)',
      waypoints: [
        { x: 75, z: -290 },
        { x: 5, z: -222 },
        { x: -58, z: -164 },
        { x: -102, z: -120 },
      ],
      loiterTrack: [
        { x: -42, z: -172 },
        { x: -102, z: -122 },
        { x: -165, z: -68 },
        { x: -108, z: -125 },
      ],
    },
  ],
  carrierLandDropZones: [
    { x: 88, z: 96 },
    { x: -105, z: 42 },
    { x: 112, z: -34 },
    { x: -64, z: 112 },
  ],
};

const NEW_YORK_PROFILE: CityWaterProfile = {
  cityId: 'new-york',
  hasWater: true,
  waterName: 'Upper New York Bay',
  isIslandMap: true,
  // Dry Liberty Island interior corridors (all inside radius <= 78m; ground units are Carrier-dropped here!)
  groundCorridors: [
    {
      id: 0,
      name: 'Liberty Plaza Ouest',
      waypoints: [
        { x: -72, z: 12 },
        { x: -54, z: 8 },
        { x: -34, z: 4 },
      ],
    },
    {
      id: 1,
      name: 'Promenade Sud-Est',
      waypoints: [
        { x: 54, z: 54 },
        { x: 40, z: 40 },
        { x: 24, z: 24 },
      ],
    },
    {
      id: 2,
      name: 'Quai Nord-Est',
      waypoints: [
        { x: 66, z: -26 },
        { x: 48, z: -18 },
        { x: 30, z: -10 },
      ],
    },
    {
      id: 3,
      name: 'Esplanade Nord-Ouest',
      waypoints: [
        { x: -52, z: -52 },
        { x: -38, z: -38 },
        { x: -24, z: -24 },
      ],
    },
  ],
  // Upper New York Bay 360° naval assault lanes encircling Liberty Island at 112..260m
  navalCorridors: [
    {
      id: 0,
      name: 'Chenal Hudson Nord-Est',
      waypoints: [
        { x: 240, z: -180 },
        { x: 185, z: -120 },
        { x: 132, z: -66 },
        { x: 116, z: 18 },
      ],
      loiterTrack: [
        { x: 124, z: -64 },
        { x: 132, z: 46 },
        { x: 64, z: 122 },
        { x: 126, z: -14 },
      ],
    },
    {
      id: 1,
      name: 'Baie Sud-Ouest (Ellis)',
      waypoints: [
        { x: -250, z: 165 },
        { x: -180, z: 118 },
        { x: -130, z: 62 },
        { x: -122, z: -24 },
      ],
      loiterTrack: [
        { x: -124, z: 62 },
        { x: -130, z: -52 },
        { x: -52, z: -126 },
        { x: -124, z: 12 },
      ],
    },
  ],
  // Guaranteed dry-land Carrier drop zones right on Liberty Island (radius 64..76m, outside HQ 38m)
  carrierLandDropZones: [
    { x: 62, z: 36 },
    { x: -64, z: 30 },
    { x: 56, z: -44 },
    { x: -52, z: -48 },
  ],
};

const LONDON_PROFILE: CityWaterProfile = {
  cityId: 'london',
  hasWater: true,
  waterName: 'La Tamise',
  isIslandMap: false,
  // Ground corridors approach ONLY from dry West/North/South Westminster streets (x <= 48, never crossing Thames!)
  groundCorridors: [
    {
      id: 0,
      name: 'Victoria Street Ouest',
      waypoints: [
        { x: -235, z: 88 },
        { x: -158, z: 54 },
        { x: -90, z: 22 },
        { x: -34, z: 6 },
      ],
    },
    {
      id: 1,
      name: 'Abingdon Street Sud',
      waypoints: [
        { x: -32, z: 230 },
        { x: -20, z: 155 },
        { x: -12, z: 86 },
        { x: -6, z: 34 },
      ],
    },
    {
      id: 2,
      name: 'Whitehall Nord',
      waypoints: [
        { x: -28, z: -230 },
        { x: -18, z: -152 },
        { x: -12, z: -84 },
        { x: -6, z: -34 },
      ],
    },
    {
      id: 3,
      name: 'Birdcage Walk Nord-Ouest',
      waypoints: [
        { x: -195, z: -155 },
        { x: -130, z: -102 },
        { x: -72, z: -54 },
        { x: -26, z: -22 },
      ],
    },
  ],
  // River Thames high-speed naval approach lanes (x ≈ 115..160)
  navalCorridors: [
    {
      id: 0,
      name: 'Tamise Nord (Waterloo)',
      waypoints: [
        { x: 145, z: -280 },
        { x: 132, z: -185 },
        { x: 118, z: -92 },
        { x: 112, z: 12 },
      ],
      loiterTrack: [
        { x: 112, z: -108 },
        { x: 118, z: -16 },
        { x: 114, z: 96 },
        { x: 138, z: 4 },
      ],
    },
    {
      id: 1,
      name: 'Tamise Sud (Lambeth)',
      waypoints: [
        { x: 140, z: 280 },
        { x: 126, z: 180 },
        { x: 116, z: 86 },
        { x: 112, z: -18 },
      ],
      loiterTrack: [
        { x: 114, z: 102 },
        { x: 116, z: 12 },
        { x: 112, z: -102 },
        { x: 138, z: 0 },
      ],
    },
  ],
  carrierLandDropZones: [
    { x: -96, z: 48 },
    { x: -92, z: -54 },
    { x: -42, z: 108 },
    { x: -44, z: -108 },
  ],
};

const INLAND_CORRIDORS: ApproachCorridor[] = [
  {
    id: 0,
    name: 'Axe Ouest',
    waypoints: [
      { x: -240, z: 95 },
      { x: -165, z: 58 },
      { x: -95, z: 22 },
      { x: -34, z: 4 },
    ],
  },
  {
    id: 1,
    name: 'Axe Sud-Est',
    waypoints: [
      { x: 180, z: 200 },
      { x: 118, z: 132 },
      { x: 64, z: 72 },
      { x: 24, z: 26 },
    ],
  },
  {
    id: 2,
    name: 'Axe Nord-Est',
    waypoints: [
      { x: 235, z: -72 },
      { x: 158, z: -48 },
      { x: 92, z: -26 },
      { x: 32, z: -10 },
    ],
  },
  {
    id: 3,
    name: 'Axe Nord-Ouest',
    waypoints: [
      { x: -175, z: -185 },
      { x: -115, z: -120 },
      { x: -62, z: -64 },
      { x: -22, z: -24 },
    ],
  },
];

const INLAND_DROP_ZONES: Vec2[] = [
  { x: 96, z: 86 },
  { x: -102, z: 68 },
  { x: 105, z: -62 },
  { x: -90, z: -88 },
];

export const CITY_WATER_PROFILES: Record<CityPresetId, CityWaterProfile> = {
  paris: PARIS_PROFILE,
  'new-york': NEW_YORK_PROFILE,
  london: LONDON_PROFILE,
  rome: {
    cityId: 'rome',
    hasWater: false,
    waterName: '',
    isIslandMap: false,
    groundCorridors: INLAND_CORRIDORS,
    navalCorridors: [],
    carrierLandDropZones: INLAND_DROP_ZONES,
  },
  tokyo: {
    cityId: 'tokyo',
    hasWater: false,
    waterName: '',
    isIslandMap: false,
    groundCorridors: INLAND_CORRIDORS,
    navalCorridors: [],
    carrierLandDropZones: INLAND_DROP_ZONES,
  },
  giza: {
    cityId: 'giza',
    hasWater: false,
    waterName: '',
    isIslandMap: false,
    groundCorridors: INLAND_CORRIDORS,
    navalCorridors: [],
    carrierLandDropZones: INLAND_DROP_ZONES,
  },
};

export function getCityWaterProfile(cityId?: CityPresetId): CityWaterProfile {
  return CITY_WATER_PROFILES[cityId ?? 'paris'] ?? PARIS_PROFILE;
}

export function getCityGroundCorridors(cityId?: CityPresetId): ApproachCorridor[] {
  return getCityWaterProfile(cityId).groundCorridors;
}

export function getCityNavalCorridors(cityId?: CityPresetId): NavalCorridor[] {
  return getCityWaterProfile(cityId).navalCorridors;
}

/**
 * Returns true if ground units in this sector must be air-dropped onto dry land by Carrier VTOLs
 * rather than spawning at outer map perimeter (e.g., island maps like New York Liberty Island).
 */
export function requiresCarrierLandDrop(cityId?: CityPresetId): boolean {
  return getCityWaterProfile(cityId).isIslandMap;
}

/**
 * Selects a guaranteed dry-land drop coordinate for Carrier VTOL dropships so ground reinforcements
 * are ALWAYS deployed onto solid ground and never dropped into rivers or harbors.
 */
export function findDryLandDropZone(
  preferredX: number,
  preferredZ: number,
  cityId?: CityPresetId,
  minHqDist = 52
): Vec2 {
  const profile = getCityWaterProfile(cityId);
  const distFromHq = Math.hypot(preferredX, preferredZ);

  // If preferred point is already on dry land and safely outside HQ dome, use it directly
  if (
    !isPointInWater(preferredX, preferredZ, cityId) &&
    distFromHq >= minHqDist &&
    distFromHq <= (profile.isIslandMap ? LIBERTY_ISLAND_DRY_RADIUS - 12 : 155)
  ) {
    return { x: preferredX, z: preferredZ };
  }

  // Otherwise pick the nearest verified dry-land drop zone from the city's curated zones
  let best = profile.carrierLandDropZones[0] ?? { x: 64, z: 36 };
  let bestDistSq = Infinity;
  for (const zone of profile.carrierLandDropZones) {
    if (isPointInWater(zone.x, zone.z, cityId)) continue;
    const dx = zone.x - preferredX;
    const dz = zone.z - preferredZ;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = zone;
    }
  }
  return { x: best.x, z: best.z };
}

/**
 * Hard safety guard preventing any ground unit from crossing into a water body during combat steering.
 * If `(nextX, nextZ)` enters water, projects smoothly back along the dry shoreline / previous position.
 */
export function clampGroundPositionToLand(
  prevX: number,
  prevZ: number,
  nextX: number,
  nextZ: number,
  cityId?: CityPresetId
): Vec2 {
  if (!isPointInWater(nextX, nextZ, cityId)) {
    return { x: nextX, z: nextZ };
  }

  // Try sliding along X or Z independently so unit follows embankment cleanly
  if (!isPointInWater(nextX, prevZ, cityId)) {
    return { x: nextX, z: prevZ };
  }
  if (!isPointInWater(prevX, nextZ, cityId)) {
    return { x: prevX, z: nextZ };
  }

  // On Liberty Island, clamp gently inside the dry stone seawall
  if (cityId === 'new-york') {
    const r = Math.hypot(nextX, nextZ) || 1;
    const safeR = LIBERTY_ISLAND_DRY_RADIUS - 5;
    return { x: (nextX / r) * safeR, z: (nextZ / r) * safeR };
  }

  return { x: prevX, z: prevZ };
}
