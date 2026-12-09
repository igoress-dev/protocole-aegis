import type {
  ApproachCorridor,
  EnemySpec,
  EnemyType,
  MissionLocation,
  ModifiersState,
  OpticalMode,
  TurretSpec,
  TurretType,
  UpgradeCard,
  UpgradeId,
  Vec2,
  WaveDefinition,
} from './types';

/**
 * Axis of the Eiffel Tower, where the Relay stands. Measured on the 3D tiles (2026-12-01): the
 * tower's top (307 m above the street) was 14.3 m south and 0.7 m east of the former point
 * (48.8584, 2.2945), so the Relay stood off-centre between the legs (CEO).
 */
export const PARIS_CENTER = {
  lat: 48.85827,
  lng: 2.29451,
} as const;

/** Five levels per city, each closed by its boss (N45, CEO 2026-11-30). */
export const TOTAL_WAVES = 5;
export const HQ_MAX_HP = 1000;
export const STARTING_ENERGY = 300;
export const HQ_RADIUS = 38;
export const ARENA_RADIUS = 330;

export const DRONE_BASE_STATS = {
  altitude: 42,
  range: 105,
  fireRate: 5.5, // shots per second
  damage: 18,
  missileCooldown: 10,
  missileDamage: 95,
  missileSplashRadius: 22,
  missileBaseCount: 6,
  empCooldown: 15,
  empRadius: 88,
  empSlowFactor: 0.45, // enemy speed becomes 45% (55% slow)
  empDuration: 4.5,
  empDamage: 24,
} as const;

/**
 * Valkyrie orbital railgun strike (Epic card `orbital-strike`, key F). The marker lands under
 * the cursor, the impact follows after a short charge so the player commits to a spot.
 * The damage column hits ground and air units alike.
 */
export const ORBITAL_STRIKE = {
  cooldown: 25,
  chargeSeconds: 2,
  radius: 14,
  damage: 400,
  heavyMultiplier: 1.5,
  /** Damage fraction at the very edge of the radius (linear falloff from the centre). */
  edgeFalloff: 0.5,
} as const;

/** Heavy targets the railgun is designed against. */
export const ORBITAL_HEAVY_TYPES: ReadonlySet<EnemyType> = new Set<EnemyType>([
  'vanguard',
  'titan',
  'leviathan',
  'boss',
]);

/** Railgun damage to one enemy at `distance` metres (horizontal) from the impact point. */
export function orbitalStrikeDamage(distance: number, type: EnemyType): number {
  if (!(distance >= 0) || distance > ORBITAL_STRIKE.radius) return 0;
  const t = distance / ORBITAL_STRIKE.radius;
  const falloff = 1 - t * (1 - ORBITAL_STRIKE.edgeFalloff);
  const mult = ORBITAL_HEAVY_TYPES.has(type) ? ORBITAL_STRIKE.heavyMultiplier : 1;
  return ORBITAL_STRIKE.damage * falloff * mult;
}

/**
 * S2 — real OBSIDIAN energy shields. The Vanguard's front dome is up from spawn, the
 * Leviathan raises its overdrive shield under 35% hull. A raised shield absorbs part of
 * every hit except a weak-point critical, and EMP knocks it down for a few seconds.
 */
export const ENEMY_SHIELD = {
  /** Decision 11 (CEO, 2026-11-29): enemy shields are off at the start; the code stays. */
  enabled: false,
  /** Share of incoming damage absorbed while the shield is up. */
  damageReduction: 0.35,
  /** Shield outage after an EMP mortar impact (card `emp-mortars`). */
  mortarEmpDisableSeconds: 5,
  /** Shield outage after the drone's EMP pulse (key 1). */
  droneEmpDisableSeconds: 3,
  /** The Leviathan only raises its shield below this hull fraction. */
  leviathanHpThreshold: 0.35,
} as const;

/** Sapper EMP dome (bible U04): every player turret within the radius is cut for a while. */
export const SAPPER_EMP = {
  radius: 48,
  disableSeconds: 6,
} as const;

/** Whether this unit's shield generator is running (before any EMP outage). */
export function hasShieldGenerator(type: EnemyType, hp: number, maxHp: number): boolean {
  if (type === 'vanguard') return true;
  if (type === 'leviathan') return hp < maxHp * ENEMY_SHIELD.leviathanHpThreshold;
  return false;
}

/**
 * Whether the shield currently protects the unit: shields enabled (decision 11: off by
 * default), generator running and no EMP outage.
 */
export function isShieldUp(
  type: EnemyType,
  hp: number,
  maxHp: number,
  shieldDownTimer: number,
  shieldsEnabled: boolean = ENEMY_SHIELD.enabled
): boolean {
  return shieldsEnabled && shieldDownTimer <= 0 && hasShieldGenerator(type, hp, maxHp);
}

/** Damage after the shield: a weak-point critical goes through, any other hit is reduced. */
export function shieldedDamage(damage: number, shieldUp: boolean, isWeakPointCrit: boolean): number {
  if (!shieldUp || isWeakPointCrit) return damage;
  return damage * (1 - ENEMY_SHIELD.damageReduction);
}

export const TURRET_SPECS: Record<TurretType, TurretSpec> = {
  gatling: {
    type: 'gatling',
    name: 'Tourelle Gatling',
    shortName: 'Gatling',
    role: 'Tir rapide · Sol & Air',
    cost: 100,
    maxHp: 260,
    range: 98,
    fireRate: 7.5,
    damage: 13,
    splashRadius: 0,
    hitsAir: true,
    keyHint: '2',
  },
  mortar: {
    type: 'mortar',
    name: 'Mortier Plasma',
    shortName: 'Mortier',
    role: 'Artillerie AoE · Routes',
    cost: 175,
    maxHp: 320,
    range: 150,
    fireRate: 0.55,
    damage: 64,
    splashRadius: 26,
    hitsAir: false,
    keyHint: '3',
  },
  /**
   * P1c-3e — AEGIS-TRIDENT buoy-turret (ADDENDUM-NAUTIQUE #15): placed on the water only, twin
   * railguns on the naval units first (and low-flying Wasps), torpedoes on the big hulls
   * (`NAVAL_ARSENAL.trident`). Rules proposed by the addendum, to be judged in a test game.
   */
  trident: {
    type: 'trident',
    name: 'Bouée-tourelle TRIDENT',
    shortName: 'Trident',
    role: 'Rails-canons et torpilles · Mer',
    cost: 160,
    maxHp: 300,
    range: 140,
    fireRate: 1.6,
    damage: 30,
    splashRadius: 0,
    hitsAir: true,
    keyHint: '6',
  },
  /**
   * F4c — EMP Pylon (bible #06): placed like a land turret, never fires (`fireRate` 0). Its
   * range is the aura: −40 % speed within 45 m, an EMP pulse every 6 s (`empPylon.ts`).
   */
  emp_pylon: {
    type: 'emp_pylon',
    name: 'Pylône EMP',
    shortName: 'Pylône',
    role: 'Ralentit −40 % · 45 m',
    cost: 125,
    maxHp: 300,
    range: 45,
    fireRate: 0,
    damage: 0,
    splashRadius: 0,
    hitsAir: true,
    keyHint: '9',
  },
  /**
   * F4d — Repair Beacon (bible #07): placed like a land turret, never fires. Its range is the
   * turrets it repairs (60 m); it repairs the Relay too when placed close to it
   * (`repairBeacon.ts`).
   */
  repair_beacon: {
    type: 'repair_beacon',
    name: 'Balise réparatrice',
    shortName: 'Balise',
    role: 'Répare Relais et tourelles',
    cost: 150,
    maxHp: 220,
    range: 60,
    fireRate: 0,
    damage: 0,
    splashRadius: 0,
    hitsAir: false,
    keyHint: '0',
  },
};

/** Maximum elevation (m) for a turret to be classified as a ground-level defense targetable by melee ground enemies */
export const GROUND_DEFENSE_MAX_Y = 10;

export const ENEMY_SPECS: Record<EnemyType, EnemySpec> = {
  skitter: {
    type: 'skitter',
    name: 'Skitter',
    maxHp: 30,
    speed: 26,
    hqDamage: 14,
    attackCooldown: 1.0,
    energyReward: 9,
    scoreValue: 50,
    isAir: false,
    flightAltitude: 0,
    radius: 3.4,
    weakPointOffsetY: 3.1,
    weakPointRadius: 2.2,
  },
  vanguard: {
    type: 'vanguard',
    name: 'Vanguard',
    maxHp: 280,
    speed: 12.5,
    hqDamage: 48,
    attackCooldown: 1.8,
    energyReward: 38,
    scoreValue: 220,
    isAir: false,
    flightAltitude: 0,
    radius: 6.2,
    weakPointOffsetY: 11.2,
    weakPointRadius: 3.4,
  },
  wasp: {
    type: 'wasp',
    name: 'Wasp',
    maxHp: 45,
    speed: 35,
    hqDamage: 32,
    attackCooldown: 1.0,
    energyReward: 15,
    scoreValue: 110,
    isAir: true,
    flightAltitude: 28,
    radius: 3.8,
    weakPointOffsetY: 1.1,
    weakPointRadius: 2.6,
  },
  // Titan Carrier pass (bible #12, decisions 13 and 17): flight in src/game/carrierPass.ts.
  // Default hit volumes; the Tripo Titan sets its own in the engine once loaded.
  titan: {
    type: 'titan',
    name: 'Titan Carrier',
    maxHp: 3200,
    speed: 26,
    hqDamage: 0,
    attackCooldown: 0,
    energyReward: 85,
    scoreValue: 500,
    isAir: true,
    // The drone's level (CEO, 2026-11-29): it charges the drone on level 4
    flightAltitude: DRONE_BASE_STATS.altitude,
    radius: 13.0,
    weakPointOffsetY: 3.8,
    weakPointRadius: 5.2,
  },
  sapper: {
    type: 'sapper',
    name: 'Sapper EMP',
    maxHp: 110,
    speed: 19,
    hqDamage: 24,
    attackCooldown: 1.5,
    energyReward: 26,
    scoreValue: 165,
    isAir: false,
    flightAltitude: 0,
    radius: 4.4,
    weakPointOffsetY: 3.6,
    weakPointRadius: 2.8,
  },
  // Naval raider: only spawns on sectors with water; harasses quay turrets with rockets
  manta: {
    type: 'manta',
    name: 'Manta',
    maxHp: 140,
    speed: 21,
    hqDamage: 28,
    attackCooldown: 4.2,
    energyReward: 30,
    scoreValue: 210,
    isAir: false,
    flightAltitude: 0,
    radius: 5.5,
    weakPointOffsetY: 1.2,
    weakPointRadius: 1.8,
  },
  // P1c-3b: the « Skitter of the sea » (ADDENDUM-NAUTIQUE #19): swims to the pontoon and leaps
  // bill first onto the dome, where it breaks. Hit volumes: centre just under the surface,
  // the red eye level with it (the engine refines them from the Tripo model)
  espadon: {
    type: 'espadon',
    name: 'Espadon',
    maxHp: 35,
    speed: 24,
    hqDamage: 16,
    attackCooldown: 1.0,
    energyReward: 10,
    scoreValue: 60,
    isAir: false,
    flightAltitude: 0,
    radius: 3.0,
    weakPointOffsetY: 0.3,
    weakPointRadius: 1.6,
  },
  // P1c-3c: the Requin Dévoreur on a pass (passes in src/game/devourerShark.ts), the same
  // craft as the naval level-4 boss: its HP, the Carrier pass's reward. Default hit volumes
  // (back and head at the surface); the engine sets its own from the Tripo model once loaded
  requin: {
    type: 'requin',
    name: 'Requin Dévoreur',
    maxHp: 3200,
    speed: 24,
    hqDamage: 0,
    attackCooldown: 0,
    energyReward: 85,
    scoreValue: 500,
    isAir: false,
    flightAltitude: 0,
    radius: 40,
    weakPointOffsetY: 4,
    weakPointRadius: 5,
  },
  // Amphibious siege dreadnought: shells the HQ from long range, lands on the quays if not sunk
  leviathan: {
    type: 'leviathan',
    name: 'Leviathan',
    maxHp: 950,
    speed: 6,
    // ~40 per salvo every 6.5 s: an unanswered Leviathan costs ~60 % of the HQ in 2 minutes
    hqDamage: 40,
    attackCooldown: 6.5,
    energyReward: 120,
    scoreValue: 900,
    isAir: false,
    flightAltitude: 0,
    radius: 15,
    weakPointOffsetY: 7.5,
    weakPointRadius: 3.2,
  },
  // End-of-level boss (tranche B): one at a time. The engine fills its name, HP, speed,
  // rewards and hit volumes from `BOSS_SPECS` and its model when it arrives.
  boss: {
    type: 'boss',
    name: 'Boss',
    maxHp: 1800,
    speed: 0,
    hqDamage: 0,
    attackCooldown: 0,
    energyReward: 0,
    scoreValue: 0,
    isAir: false,
    flightAltitude: 0,
    radius: 16,
    weakPointOffsetY: 12,
    weakPointRadius: 8,
  },
  // E3b landing craft (CEO, 2026-11-30: "on doit pouvoir les attaquer dès que possible"): a
  // Couveuse or Giant Sapper carrying troops ashore. Both stand ~29 m tall at the game scale.
  // Killed before it unloads, its remaining troops never land. Starting values, balanced in S7.
  craft: {
    type: 'craft',
    name: 'Transport OBSIDIAN',
    maxHp: 500,
    speed: 0,
    hqDamage: 0,
    attackCooldown: 0,
    energyReward: 60,
    scoreValue: 500,
    isAir: false,
    flightAltitude: 0,
    radius: 14,
    weakPointOffsetY: 13,
    weakPointRadius: 4,
  },
  // Season 2, level 5 finale: OBSIDIAN-STINGER heavy assault drone (11.2 m long, 2x convoy HP = 760,
  // invulnerable under crimson hex dome, vulnerable during its 2.4 s firing window).
  stinger: {
    type: 'stinger',
    name: 'OBSIDIAN-STINGER',
    maxHp: 760,
    speed: 24,
    hqDamage: 0,
    attackCooldown: 0,
    energyReward: 45,
    scoreValue: 300,
    isAir: true,
    flightAltitude: 28,
    radius: 5.8,
    weakPointOffsetY: 0,
    weakPointRadius: 4.5,
  },
};

/**
 * Four tactical Parisian approach corridors in local ENU coordinates centered at Eiffel Tower (0, 0):
 * +X = East, -X = West, -Z = North, +Z = South
 */
export const APPROACH_CORRIDORS: ApproachCorridor[] = [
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
    name: "Pont d'Iéna — Seine",
    waypoints: [
      { x: -175, z: -185 },
      { x: -115, z: -120 },
      { x: -62, z: -64 },
      { x: -22, z: -24 },
    ],
  },
];

export const WAVES: WaveDefinition[] = [
  {
    waveNumber: 1,
    title: 'Incursion Quai Branly, Titan Carrier & Wasps',
    radioMessage:
      'NIVEAU 1/5 — Le TITAN CARRIER (3 200 PV) catapulte des drones kamikazes WASP (45 PV), essaims Skitter détectés ! Visez leurs points lumineux !',
    prepDuration: 15,
    activeCorridors: [0, 1],
    clearEnergyBonus: 120,
    batches: [
      { enemyType: 'titan', corridorIndex: 0, count: 1, startDelay: 0.8, interval: 1.0 },
      { enemyType: 'skitter', corridorIndex: 0, count: 12, startDelay: 1.2, interval: 0.78 },
      { enemyType: 'wasp', corridorIndex: 1, count: 3, startDelay: 3.5, interval: 1.8 },
      { enemyType: 'sapper', corridorIndex: 0, count: 2, startDelay: 5.5, interval: 4.5 },
      { enemyType: 'skitter', corridorIndex: 1, count: 12, startDelay: 4.5, interval: 0.82 },
      { enemyType: 'skitter', corridorIndex: 0, count: 10, startDelay: 12.5, interval: 0.7 },
      { enemyType: 'skitter', corridorIndex: 1, count: 10, startDelay: 15.0, interval: 0.7 },
    ],
  },
  {
    waveNumber: 2,
    title: 'Blindés, Sappers EMP & Escadrilles',
    radioMessage:
      'NIVEAU 2/5 — Passage du Titan Carrier, unités EMP Sapper anti-tourelles, blindés Vanguard et intercepteurs Wasp à 360° !',
    prepDuration: 10,
    activeCorridors: [0, 1, 2],
    clearEnergyBonus: 150,
    batches: [
      { enemyType: 'titan', corridorIndex: 2, count: 1, startDelay: 1.2, interval: 1.0 },
      { enemyType: 'vanguard', corridorIndex: 0, count: 2, startDelay: 0.8, interval: 4.5 },
      { enemyType: 'sapper', corridorIndex: 1, count: 2, startDelay: 3.2, interval: 4.2 },
      { enemyType: 'skitter', corridorIndex: 0, count: 15, startDelay: 1.8, interval: 0.62 },
      { enemyType: 'wasp', corridorIndex: 2, count: 9, startDelay: 4.0, interval: 1.05 },
      { enemyType: 'vanguard', corridorIndex: 1, count: 2, startDelay: 8.5, interval: 4.8 },
      { enemyType: 'sapper', corridorIndex: 2, count: 2, startDelay: 11.0, interval: 4.0 },
      { enemyType: 'skitter', corridorIndex: 2, count: 15, startDelay: 10.5, interval: 0.6 },
      { enemyType: 'wasp', corridorIndex: 1, count: 8, startDelay: 15.0, interval: 0.95 },
    ],
  },
  {
    waveNumber: 3,
    title: 'Assaut Général OBSIDIAN',
    radioMessage:
      "NIVEAU 3/5 — Deux passages du TITAN CARRIER, escouades EMP Sapper et assaut général depuis les 4 axes. Tenez le Relais !",
    prepDuration: 10,
    activeCorridors: [0, 1, 2, 3],
    clearEnergyBonus: 200,
    batches: [
      // Two passes of the single Titan Carrier: the second waits until the first has left
      { enemyType: 'titan', corridorIndex: 3, count: 2, startDelay: 1.0, interval: 11.5 },
      { enemyType: 'vanguard', corridorIndex: 3, count: 3, startDelay: 0.8, interval: 4.0 },
      { enemyType: 'sapper', corridorIndex: 0, count: 3, startDelay: 2.5, interval: 3.8 },
      { enemyType: 'skitter', corridorIndex: 0, count: 18, startDelay: 1.2, interval: 0.52 },
      { enemyType: 'wasp', corridorIndex: 3, count: 10, startDelay: 3.0, interval: 0.85 },
      { enemyType: 'vanguard', corridorIndex: 1, count: 3, startDelay: 6.5, interval: 4.2 },
      { enemyType: 'sapper', corridorIndex: 2, count: 3, startDelay: 10.0, interval: 3.6 },
      { enemyType: 'skitter', corridorIndex: 2, count: 18, startDelay: 8.5, interval: 0.5 },
      { enemyType: 'wasp', corridorIndex: 0, count: 10, startDelay: 12.0, interval: 0.8 },
      { enemyType: 'vanguard', corridorIndex: 2, count: 2, startDelay: 15.5, interval: 4.0 },
      { enemyType: 'skitter', corridorIndex: 3, count: 16, startDelay: 17.0, interval: 0.48 },
    ],
  },
  {
    waveNumber: 4,
    title: 'Pont aérien du Titan Carrier',
    radioMessage:
      'NIVEAU 4/5 — Le TITAN CARRIER engage le combat : escadrilles de Wasps, charges sur le Relais et chasse du drone. Blindés sur les 4 axes !',
    prepDuration: 12,
    activeCorridors: [0, 1, 2, 3],
    clearEnergyBonus: 250,
    batches: [
      // The Titan Carrier is this wave's boss: these passes only fly if its model fails to load
      { enemyType: 'titan', corridorIndex: 1, count: 1, startDelay: 1.0, interval: 1.0 },
      { enemyType: 'skitter', corridorIndex: 0, count: 16, startDelay: 1.0, interval: 0.5 },
      { enemyType: 'wasp', corridorIndex: 1, count: 10, startDelay: 2.5, interval: 0.8 },
      { enemyType: 'vanguard', corridorIndex: 2, count: 4, startDelay: 3.0, interval: 4.0 },
      { enemyType: 'sapper', corridorIndex: 3, count: 3, startDelay: 4.0, interval: 3.5 },
      { enemyType: 'skitter', corridorIndex: 2, count: 16, startDelay: 7.0, interval: 0.48 },
      { enemyType: 'wasp', corridorIndex: 3, count: 10, startDelay: 9.0, interval: 0.75 },
      { enemyType: 'vanguard', corridorIndex: 0, count: 4, startDelay: 10.0, interval: 4.0 },
      { enemyType: 'sapper', corridorIndex: 1, count: 3, startDelay: 12.0, interval: 3.4 },
      { enemyType: 'skitter', corridorIndex: 1, count: 18, startDelay: 14.5, interval: 0.45 },
      { enemyType: 'vanguard', corridorIndex: 3, count: 3, startDelay: 17.0, interval: 3.8 },
      { enemyType: 'wasp', corridorIndex: 0, count: 6, startDelay: 19.0, interval: 0.7 },
    ],
  },
  {
    waveNumber: 5,
    title: 'Le Goliath',
    radioMessage:
      'NIVEAU 5/5 — Le GOLIATH marche sur le Relais, escorté par deux passages du Titan Carrier et l’assaut final OBSIDIAN. Visez le réacteur de sa poitrine !',
    prepDuration: 12,
    activeCorridors: [0, 1, 2, 3],
    clearEnergyBonus: 300,
    batches: [
      // Two passes of the single Titan Carrier: the second waits until the first has left
      { enemyType: 'titan', corridorIndex: 3, count: 2, startDelay: 1.0, interval: 11.5 },
      { enemyType: 'vanguard', corridorIndex: 0, count: 5, startDelay: 0.8, interval: 3.8 },
      { enemyType: 'skitter', corridorIndex: 1, count: 18, startDelay: 1.2, interval: 0.46 },
      { enemyType: 'sapper', corridorIndex: 2, count: 3, startDelay: 2.5, interval: 3.4 },
      { enemyType: 'wasp', corridorIndex: 3, count: 10, startDelay: 3.5, interval: 0.75 },
      { enemyType: 'skitter', corridorIndex: 3, count: 18, startDelay: 7.5, interval: 0.44 },
      { enemyType: 'vanguard', corridorIndex: 2, count: 5, startDelay: 8.0, interval: 3.8 },
      { enemyType: 'sapper', corridorIndex: 0, count: 3, startDelay: 10.5, interval: 3.2 },
      { enemyType: 'wasp', corridorIndex: 1, count: 10, startDelay: 12.0, interval: 0.7 },
      { enemyType: 'skitter', corridorIndex: 0, count: 18, startDelay: 15.0, interval: 0.42 },
      { enemyType: 'vanguard', corridorIndex: 1, count: 4, startDelay: 17.5, interval: 3.6 },
      { enemyType: 'sapper', corridorIndex: 3, count: 2, startDelay: 19.0, interval: 3.0 },
    ],
  },
];

export const UPGRADE_CATALOG: Record<UpgradeId, UpgradeCard> = {
  'drone-cadence': {
    id: 'drone-cadence',
    rarity: 'common',
    rarityLabel: 'COMMUNE',
    title: 'Cadence Kestrel +35%',
    subtitle: 'SURCADENÇAGE PLASMA',
    description:
      'Optimise les condensateurs du canon principal AEGIS-1 Kestrel pour une cadence de tir plasma augmentée de 35%.',
    effectBadge: '+35% CADENCE DRONE',
  },
  'emp-mortars': {
    id: 'emp-mortars',
    rarity: 'rare',
    rarityLabel: 'RARE',
    title: 'Mortiers EMP',
    subtitle: 'OGIVES ÉLECTROMAGNÉTIQUES',
    description:
      'Chaque impact de Mortier Plasma génère une décharge EMP qui ralentit les ennemis touchés de 55% pendant 3,5s et coupe leurs boucliers pendant 5s.',
    effectBadge: 'EMP AoE · COUPE BOUCLIERS',
  },
  'emp-overdrive': {
    id: 'emp-overdrive',
    rarity: 'rare',
    rarityLabel: 'RARE',
    title: 'Surcharge Missiles & EMP',
    subtitle: 'PROTOCOLE DE SATURATION',
    description:
      'Ajoute +3 ogives guidées à chaque Salve de Missiles et élargit de 30% le rayon des Mortiers Plasma.',
    effectBadge: '+3 MISSILES · +30% AoE',
  },
  'relay-surge': {
    id: 'relay-surge',
    rarity: 'epic',
    rarityLabel: 'ÉPIQUE',
    title: 'Surcharge Relais +200⚡',
    subtitle: 'INJECTION & RÉPARATION QG',
    description:
      'Injecte immédiatement +200 Énergie tactique dans le réseau et répare le Relais Énergétique de +300 PV.',
    effectBadge: '+200 ÉNERGIE · +300 PV QG',
  },
  'orbital-strike': {
    id: 'orbital-strike',
    rarity: 'epic',
    rarityLabel: 'ÉPIQUE',
    title: 'Frappe orbitale railgun',
    subtitle: 'SATELLITE VALKYRIE',
    description:
      'Touche F : marque une zone sous le curseur. 2 s plus tard, le railgun orbital frappe : 400 dégâts, ×1,5 contre les blindés, les Carriers et le Leviathan. Recharge 25 s.',
    effectBadge: 'TOUCHE F · 400 DÉGÂTS',
  },
};

export function createInitialModifiers(): ModifiersState {
  return {
    droneFireRateMult: 1,
    mortarEmpSlow: false,
    mortarRadiusMult: 1,
    missileCount: DRONE_BASE_STATS.missileBaseCount,
    orbitalStrikeUnlocked: false,
    appliedUpgrades: [],
  };
}

export function getRogueliteChoices(
  appliedUpgrades: UpgradeId[]
): UpgradeCard[] {
  const hasEmpMortars = appliedUpgrades.includes('emp-mortars');
  const hasOrbital = appliedUpgrades.includes('orbital-strike');
  return [
    UPGRADE_CATALOG['drone-cadence'],
    hasEmpMortars
      ? UPGRADE_CATALOG['emp-overdrive']
      : UPGRADE_CATALOG['emp-mortars'],
    // Epic slot: the orbital strike until owned, then the relay surge
    hasOrbital ? UPGRADE_CATALOG['relay-surge'] : UPGRADE_CATALOG['orbital-strike'],
  ];
}

export function applyRogueliteUpgrade(
  upgradeId: UpgradeId,
  modifiers: ModifiersState,
  currentEnergy: number,
  currentHqHp: number,
  hqMaxHp = HQ_MAX_HP
): { modifiers: ModifiersState; energy: number; hqHp: number } {
  const nextMods: ModifiersState = {
    ...modifiers,
    appliedUpgrades: [...modifiers.appliedUpgrades, upgradeId],
  };
  let nextEnergy = currentEnergy;
  let nextHqHp = currentHqHp;

  switch (upgradeId) {
    case 'drone-cadence':
      nextMods.droneFireRateMult = Number(
        (nextMods.droneFireRateMult * 1.35).toFixed(4)
      );
      break;
    case 'emp-mortars':
      nextMods.mortarEmpSlow = true;
      break;
    case 'emp-overdrive':
      nextMods.missileCount += 3;
      nextMods.mortarRadiusMult = Number(
        (nextMods.mortarRadiusMult * 1.3).toFixed(4)
      );
      break;
    case 'orbital-strike':
      nextMods.orbitalStrikeUnlocked = true;
      break;
    case 'relay-surge':
      nextEnergy += 200;
      nextHqHp = Math.min(hqMaxHp, nextHqHp + 300);
      break;
  }

  return {
    modifiers: nextMods,
    energy: nextEnergy,
    hqHp: nextHqHp,
  };
}

export function nextOpticalMode(current: OpticalMode): OpticalMode {
  if (current === 'night') return 'flir';
  if (current === 'flir') return 'day';
  return 'night';
}

export interface PlacementValidationInput {
  x: number;
  z: number;
  normalY: number;
  turretType: TurretType;
  energy: number;
  /** `footprint`: ground radius (m) of that turret's model, when the renderer provides one. */
  existingTurrets: Array<Vec2 & { footprint?: number }>;
  /**
   * Ground radius (m) of the turret being placed: the widest point of its model (legs) from
   * its centre. Provided by the Tripo turrets (tranche F3, CEO: no overlap); the procedural
   * ones leave it out and the historical rules apply unchanged.
   */
  footprint?: number;
  /**
   * P1c-3e: the point is on open water (navigable water, at the water surface, not a bridge
   * or roof over it). The TRIDENT needs it; the land turrets refuse it. Absent = dry land.
   */
  onWater?: boolean;
}

/** Minimum centre distance (m) between two turrets, whatever their size. */
export const TURRET_MIN_SPACING = 18;
/** Minimum gap (m) between a turret's centre and the HQ dome edge. */
export const TURRET_HQ_CLEARANCE = 8;

export interface PlacementValidationResult {
  valid: boolean;
  reason?:
    | 'no-energy'
    | 'steep-surface'
    | 'inside-hq'
    | 'out-of-bounds'
    | 'too-close'
    /** P1c-3e: a TRIDENT on dry land. */
    | 'needs-water'
    /** P1c-3e: a land turret on the water. */
    | 'on-water';
}

export function validateTurretPlacement(
  input: PlacementValidationInput
): PlacementValidationResult {
  const spec = TURRET_SPECS[input.turretType];
  if (input.energy < spec.cost) {
    return { valid: false, reason: 'no-energy' };
  }
  if (input.normalY <= 0.85) {
    return { valid: false, reason: 'steep-surface' };
  }
  const onWater = input.onWater === true;
  if (input.turretType === 'trident' && !onWater) return { valid: false, reason: 'needs-water' };
  if (input.turretType !== 'trident' && onWater) return { valid: false, reason: 'on-water' };
  const footprint = input.footprint ?? 0;
  const distSqFromHq = input.x * input.x + input.z * input.z;
  // The legs must stay out of the dome too: clearance grows with a wide footprint.
  const hqMin = HQ_RADIUS + Math.max(TURRET_HQ_CLEARANCE, footprint);
  if (distSqFromHq < hqMin * hqMin) {
    return { valid: false, reason: 'inside-hq' };
  }
  if (distSqFromHq > (ARENA_RADIUS - 35) * (ARENA_RADIUS - 35)) {
    return { valid: false, reason: 'out-of-bounds' };
  }
  for (const existing of input.existingTurrets) {
    const dx = existing.x - input.x;
    const dz = existing.z - input.z;
    // No overlap (CEO, 2026-11-30): never closer than the two footprints side by side.
    const minSpacing = Math.max(TURRET_MIN_SPACING, footprint + (existing.footprint ?? 0));
    if (dx * dx + dz * dz < minSpacing * minSpacing) {
      return { valid: false, reason: 'too-close' };
    }
  }
  return { valid: true };
}

/** A starting level the game can begin at (1..TOTAL_WAVES); anything else gives level 1. */
export function clampStartLevel(level: unknown): number {
  const n = typeof level === 'number' && Number.isFinite(level) ? Math.floor(level) : 1;
  return Math.min(TOTAL_WAVES, Math.max(1, n));
}

/**
 * Energy when starting directly at `level` (CEO, 2026-11-30: reach levels 4 and 5 without
 * replaying 1–3): the starting energy plus the clear bonuses of the levels skipped.
 */
export function startingEnergyForLevel(level: number): number {
  const lvl = clampStartLevel(level);
  let energy = STARTING_ENERGY;
  for (let i = 0; i < lvl - 1; i++) energy += WAVES[i].clearEnergyBonus;
  return energy;
}

export function getTotalWaveEnemyCount(wave: WaveDefinition): number {
  return wave.batches.reduce((sum, b) => sum + b.count, 0);
}

export function calculateFinalScore(params: {
  killsScore: number;
  hqHp: number;
  energyRemaining: number;
  waveReached: number;
  victory: boolean;
}): number {
  const hpBonus = Math.max(0, Math.round(params.hqHp)) * 4;
  const energyBonus = Math.max(0, Math.round(params.energyRemaining)) * 2;
  const waveBonus = params.waveReached * 500;
  const victoryBonus = params.victory ? 2500 : 0;
  return Math.max(
    0,
    Math.round(params.killsScore + hpBonus + energyBonus + waveBonus + victoryBonus)
  );
}

/**
 * Aggregates and sorts copyright attributions from visible glTF tile assets
 * per Google Map Tiles API attribution policy.
 */
export function formatTileAttributions(copyrightStrings: string[]): string {
  const counts = new Map<string, number>();

  for (const rawString of copyrightStrings) {
    if (!rawString) continue;
    const sources = rawString
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const source of sources) {
      counts.set(source, (counts.get(source) ?? 0) + 1);
    }
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map((entry) => entry[0])
    .join('; ');
}

export function formatTimerMMSS(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const DEFAULT_PARIS_LOCATION: MissionLocation = {
  lat: PARIS_CENTER.lat,
  lng: PARIS_CENTER.lng,
  altitude: 78,
  label: 'SECTEUR PARIS · TOUR EIFFEL & CHAMP-DE-MARS',
  radarTag: 'PARIS',
  isCustom: false,
};

export function formatLatLngPair(
  lat: number,
  lng: number
): { latStr: string; lngStr: string; combined: string } {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lngDir = lng >= 0 ? 'E' : 'O';
  const latStr = `${Math.abs(lat).toFixed(4)}° ${latDir}`;
  const lngStr = `${Math.abs(lng).toFixed(4)}° ${lngDir}`;
  return { latStr, lngStr, combined: `${latStr}, ${lngStr}` };
}

export interface DefenseTargetCandidate {
  x: number;
  y: number;
  z: number;
  hp: number;
}

/**
 * Ground enemies prioritize attacking ground-placed defenses (turrets on street/plaza level,
 * y <= GROUND_DEFENSE_MAX_Y) within their tactical aggro radius before pushing onto the HQ.
 * Rooftop turrets positioned high above street level remain out of melee reach.
 */
export function findGroundDefenseTarget(
  enemyX: number,
  enemyZ: number,
  turrets: readonly DefenseTargetCandidate[],
  aggroRadius = 68,
  maxGroundY = GROUND_DEFENSE_MAX_Y
): number {
  let bestIdx = -1;
  let bestDistSq = aggroRadius * aggroRadius;
  for (let i = 0; i < turrets.length; i++) {
    const t = turrets[i];
    if (t.hp <= 0 || t.y > maxGroundY) continue;
    const dx = t.x - enemyX;
    const dz = t.z - enemyZ;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bestIdx;
}

