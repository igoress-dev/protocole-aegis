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

export const PARIS_CENTER = {
  lat: 48.8584,
  lng: 2.2945,
} as const;

export const TOTAL_WAVES = 5;
export const HQ_MAX_HP = 1000;
export const STARTING_ENERGY = 320;
export const HQ_RADIUS = 38;
export const ARENA_RADIUS = 330;

/**
 * Progressive per-level difficulty scaling (Level 1..5 per city):
 * Scales enemy HP and movement pace smoothly across all 5 levels.
 */
export function getWaveDifficultyMultiplier(waveNumber: number): {
  hpMult: number;
  speedMult: number;
  label: string;
} {
  const lvl = Math.max(1, Math.min(TOTAL_WAVES, Math.round(waveNumber)));
  const table = [
    { hpMult: 1.0, speedMult: 1.0, label: 'NIVEAU 1 · RECONNAISSANCE' },
    { hpMult: 1.08, speedMult: 1.04, label: 'NIVEAU 2 · SABOTAGE EMP' },
    { hpMult: 1.16, speedMult: 1.08, label: 'NIVEAU 3 · COLONNE BLINDÉE' },
    { hpMult: 1.24, speedMult: 1.12, label: 'NIVEAU 4 · SIÈGE AMPHIBIE' },
    { hpMult: 1.32, speedMult: 1.16, label: 'NIVEAU 5 · COLOSSE GOLIATH' },
  ] as const;
  return table[lvl - 1];
}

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
  carrier: {
    type: 'carrier',
    name: 'Carrier VTOL',
    maxHp: 350,
    speed: 22,
    hqDamage: 35,
    attackCooldown: 2.0,
    energyReward: 85,
    scoreValue: 500,
    isAir: true,
    flightAltitude: 42,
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
  manta: {
    type: 'manta',
    name: 'Manta Hydroptère',
    maxHp: 140,
    speed: 38,
    hqDamage: 22,
    attackCooldown: 3.4,
    energyReward: 34,
    scoreValue: 185,
    isAir: false,
    isNaval: true,
    flightAltitude: 0,
    radius: 4.8,
    weakPointOffsetY: 2.2,
    weakPointRadius: 2.8,
  },
  leviathan: {
    type: 'leviathan',
    name: 'Leviathan Croiseur',
    maxHp: 950,
    speed: 10.5,
    hqDamage: 58,
    attackCooldown: 5.2,
    energyReward: 165,
    scoreValue: 950,
    isAir: false,
    isNaval: true,
    isAmphibious: true,
    flightAltitude: 0,
    radius: 11.5,
    weakPointOffsetY: 6.2,
    weakPointRadius: 4.8,
  },
  goliath: {
    type: 'goliath',
    name: 'Goliath Colosse Boss',
    maxHp: 3500,
    speed: 6.8,
    hqDamage: 120,
    attackCooldown: 1.6,
    energyReward: 300,
    scoreValue: 2500,
    isAir: false,
    flightAltitude: 0,
    radius: 13.5,
    weakPointOffsetY: 16.5,
    weakPointRadius: 5.5,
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
    title: 'Niveau 1/5 — Reconnaissance & Essaims',
    radioMessage:
      'NIVEAU 1/5 — Essaims Skitter, éclaireurs aériens Wasp et hydroptère Manta détectés. Sécurisez les axes d’approche !',
    prepDuration: 15,
    activeCorridors: [0, 1],
    clearEnergyBonus: 110,
    batches: [
      { enemyType: 'manta', corridorIndex: 0, count: 1, startDelay: 3.0, interval: 4.5 },
      { enemyType: 'skitter', corridorIndex: 0, count: 10, startDelay: 1.0, interval: 0.85 },
      { enemyType: 'wasp', corridorIndex: 1, count: 3, startDelay: 3.8, interval: 1.8 },
      { enemyType: 'skitter', corridorIndex: 1, count: 10, startDelay: 5.5, interval: 0.85 },
      { enemyType: 'skitter', corridorIndex: 0, count: 8, startDelay: 12.0, interval: 0.78 },
    ],
  },
  {
    waveNumber: 2,
    title: 'Niveau 2/5 — Sabotage EMP & Largage Carrier',
    radioMessage:
      'NIVEAU 2/5 — Transporteur CARRIER VTOL (350 PV), Sappers EMP anti-tourelles et raid naval MANTA sur 3 axes !',
    prepDuration: 12,
    activeCorridors: [0, 1, 2],
    clearEnergyBonus: 135,
    batches: [
      { enemyType: 'carrier', corridorIndex: 0, count: 1, startDelay: 1.0, interval: 1.0 },
      { enemyType: 'manta', corridorIndex: 0, count: 2, startDelay: 2.5, interval: 4.2 },
      { enemyType: 'sapper', corridorIndex: 0, count: 2, startDelay: 2.8, interval: 4.4 },
      { enemyType: 'skitter', corridorIndex: 1, count: 14, startDelay: 1.6, interval: 0.72 },
      { enemyType: 'wasp', corridorIndex: 2, count: 6, startDelay: 4.2, interval: 1.25 },
      { enemyType: 'sapper', corridorIndex: 2, count: 2, startDelay: 9.0, interval: 4.2 },
      { enemyType: 'skitter', corridorIndex: 2, count: 14, startDelay: 9.5, interval: 0.68 },
      { enemyType: 'wasp', corridorIndex: 0, count: 5, startDelay: 13.5, interval: 1.1 },
    ],
  },
  {
    waveNumber: 3,
    title: 'Niveau 3/5 — Colonne Blindée Vanguard',
    radioMessage:
      'NIVEAU 3/5 — Blindés lourds VANGUARD (280 PV) appuyés par artillerie mortier, Carriers VTOL et essaims coordonnés !',
    prepDuration: 11,
    activeCorridors: [0, 1, 2],
    clearEnergyBonus: 165,
    batches: [
      { enemyType: 'carrier', corridorIndex: 2, count: 1, startDelay: 1.2, interval: 1.0 },
      { enemyType: 'vanguard', corridorIndex: 0, count: 2, startDelay: 0.9, interval: 4.6 },
      { enemyType: 'manta', corridorIndex: 0, count: 2, startDelay: 2.2, interval: 3.9 },
      { enemyType: 'manta', corridorIndex: 1, count: 1, startDelay: 9.5, interval: 4.0 },
      { enemyType: 'sapper', corridorIndex: 1, count: 3, startDelay: 3.0, interval: 4.0 },
      { enemyType: 'skitter', corridorIndex: 0, count: 16, startDelay: 1.8, interval: 0.62 },
      { enemyType: 'wasp', corridorIndex: 2, count: 8, startDelay: 4.0, interval: 1.0 },
      { enemyType: 'vanguard', corridorIndex: 1, count: 2, startDelay: 8.5, interval: 4.5 },
      { enemyType: 'sapper', corridorIndex: 2, count: 2, startDelay: 11.5, interval: 3.8 },
      { enemyType: 'skitter', corridorIndex: 2, count: 16, startDelay: 11.0, interval: 0.58 },
      { enemyType: 'wasp', corridorIndex: 1, count: 8, startDelay: 15.0, interval: 0.92 },
    ],
  },
  {
    waveNumber: 4,
    title: 'Niveau 4/5 — Siège Amphibie LEVIATHAN',
    radioMessage:
      'NIVEAU 4/5 — ALERTE PRIORITAIRE : Croiseur amphibie LEVIATHAN (950 PV) + double CARRIER sur les 4 corridors !',
    prepDuration: 10,
    activeCorridors: [0, 1, 2, 3],
    clearEnergyBonus: 200,
    batches: [
      { enemyType: 'leviathan', corridorIndex: 0, count: 1, startDelay: 2.8, interval: 1.0 },
      { enemyType: 'carrier', corridorIndex: 3, count: 2, startDelay: 1.0, interval: 10.5 },
      { enemyType: 'manta', corridorIndex: 0, count: 2, startDelay: 2.0, interval: 3.6 },
      { enemyType: 'manta', corridorIndex: 1, count: 2, startDelay: 8.5, interval: 3.8 },
      { enemyType: 'vanguard', corridorIndex: 3, count: 3, startDelay: 1.0, interval: 4.2 },
      { enemyType: 'sapper', corridorIndex: 0, count: 3, startDelay: 2.6, interval: 3.8 },
      { enemyType: 'skitter', corridorIndex: 0, count: 18, startDelay: 1.4, interval: 0.55 },
      { enemyType: 'wasp', corridorIndex: 3, count: 9, startDelay: 3.2, interval: 0.88 },
      { enemyType: 'vanguard', corridorIndex: 1, count: 3, startDelay: 7.5, interval: 4.2 },
      { enemyType: 'sapper', corridorIndex: 2, count: 3, startDelay: 10.0, interval: 3.6 },
      { enemyType: 'skitter', corridorIndex: 2, count: 18, startDelay: 9.0, interval: 0.52 },
      { enemyType: 'wasp', corridorIndex: 0, count: 9, startDelay: 13.5, interval: 0.84 },
    ],
  },
  {
    waveNumber: 5,
    title: 'Niveau 5/5 — Boss Colosse GOLIATH & Assaut Final',
    radioMessage:
      'NIVEAU 5/5 — ALERTE BOSS COLOSSE : Mécha GOLIATH (3 500 PV) + Croiseur LEVIATHAN en approche finale ! Visez le réacteur thoracique !',
    prepDuration: 10,
    activeCorridors: [0, 1, 2, 3],
    clearEnergyBonus: 250,
    batches: [
      { enemyType: 'goliath', corridorIndex: 1, count: 1, startDelay: 4.0, interval: 1.0 },
      { enemyType: 'carrier', corridorIndex: 3, count: 2, startDelay: 1.0, interval: 11.0 },
      { enemyType: 'leviathan', corridorIndex: 1, count: 1, startDelay: 3.5, interval: 1.0 },
      { enemyType: 'manta', corridorIndex: 0, count: 2, startDelay: 2.0, interval: 3.6 },
      { enemyType: 'manta', corridorIndex: 1, count: 2, startDelay: 9.0, interval: 3.6 },
      { enemyType: 'vanguard', corridorIndex: 3, count: 3, startDelay: 0.8, interval: 3.9 },
      { enemyType: 'sapper', corridorIndex: 0, count: 3, startDelay: 2.5, interval: 3.6 },
      { enemyType: 'skitter', corridorIndex: 0, count: 20, startDelay: 1.2, interval: 0.48 },
      { enemyType: 'wasp', corridorIndex: 3, count: 11, startDelay: 3.0, interval: 0.8 },
      { enemyType: 'vanguard', corridorIndex: 1, count: 3, startDelay: 6.5, interval: 4.0 },
      { enemyType: 'sapper', corridorIndex: 2, count: 3, startDelay: 9.5, interval: 3.5 },
      { enemyType: 'skitter', corridorIndex: 2, count: 20, startDelay: 8.5, interval: 0.46 },
      { enemyType: 'wasp', corridorIndex: 0, count: 11, startDelay: 12.0, interval: 0.78 },
      { enemyType: 'vanguard', corridorIndex: 2, count: 2, startDelay: 15.0, interval: 3.8 },
      { enemyType: 'skitter', corridorIndex: 3, count: 18, startDelay: 16.5, interval: 0.45 },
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
  'turret-overclock': {
    id: 'turret-overclock',
    rarity: 'common',
    rarityLabel: 'COMMUNE',
    title: 'Tourelles Surchargées',
    subtitle: 'BLINDAGE & CADENCE RÉSEAU',
    description:
      'Augmente la cadence de toutes les tourelles de +25% et renforce immédiatement leur intégrité blindée de +30%.',
    effectBadge: '+25% TIR · +30% PV TOURELLES',
  },
  'emp-mortars': {
    id: 'emp-mortars',
    rarity: 'rare',
    rarityLabel: 'RARE',
    title: 'Mortiers EMP',
    subtitle: 'OGIVES ÉLECTROMAGNÉTIQUES',
    description:
      'Chaque impact de Mortier Plasma génère une décharge EMP ralentissant les ennemis touchés de 45% pendant 3,5s.',
    effectBadge: 'RALENTISSEMENT EMP AoE',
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
  'orbital-railgun': {
    id: 'orbital-railgun',
    rarity: 'epic',
    rarityLabel: 'ÉPIQUE',
    title: 'Frappe Railgun Orbitale',
    subtitle: 'LASER SATELLITE HAUTE ÉNERGIE',
    description:
      'Chaque Salve de Missiles [Espace] déclenche un tir satellite orbital perforant (+45% dégâts missiles & faisceau orbital).',
    effectBadge: '+45% DÉGÂTS · FRAPPE ORBITALE',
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
};

export function createInitialModifiers(): ModifiersState {
  return {
    droneFireRateMult: 1,
    mortarEmpSlow: false,
    mortarRadiusMult: 1,
    missileCount: DRONE_BASE_STATS.missileBaseCount,
    missileDamageMult: 1,
    orbitalRailgun: false,
    turretFireRateMult: 1,
    turretHpMult: 1,
    appliedUpgrades: [],
  };
}

export function getRogueliteChoices(
  appliedUpgrades: UpgradeId[]
): UpgradeCard[] {
  const hasEmpMortars = appliedUpgrades.includes('emp-mortars');
  const hasOrbital = appliedUpgrades.includes('orbital-railgun');
  const droneCount = appliedUpgrades.filter((id) => id === 'drone-cadence').length;

  const commonCard =
    droneCount >= 1 && !appliedUpgrades.includes('turret-overclock')
      ? UPGRADE_CATALOG['turret-overclock']
      : UPGRADE_CATALOG['drone-cadence'];

  const rareCard = hasEmpMortars
    ? UPGRADE_CATALOG['emp-overdrive']
    : UPGRADE_CATALOG['emp-mortars'];

  const epicCard =
    !hasOrbital && appliedUpgrades.length >= 1
      ? UPGRADE_CATALOG['orbital-railgun']
      : UPGRADE_CATALOG['relay-surge'];

  return [commonCard, rareCard, epicCard];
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
    case 'turret-overclock':
      nextMods.turretFireRateMult = Number(
        (nextMods.turretFireRateMult * 1.25).toFixed(4)
      );
      nextMods.turretHpMult = Number(
        (nextMods.turretHpMult * 1.3).toFixed(4)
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
    case 'orbital-railgun':
      nextMods.orbitalRailgun = true;
      nextMods.missileDamageMult = Number(
        (nextMods.missileDamageMult * 1.45).toFixed(4)
      );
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
  existingTurrets: Vec2[];
  inWater?: boolean;
}

export interface PlacementValidationResult {
  valid: boolean;
  reason?:
    | 'no-energy'
    | 'steep-surface'
    | 'inside-hq'
    | 'out-of-bounds'
    | 'too-close'
    | 'in-water';
}

export function validateTurretPlacement(
  input: PlacementValidationInput
): PlacementValidationResult {
  const spec = TURRET_SPECS[input.turretType];
  if (input.energy < spec.cost) {
    return { valid: false, reason: 'no-energy' };
  }
  if (input.inWater) {
    return { valid: false, reason: 'in-water' };
  }
  if (input.normalY <= 0.85) {
    return { valid: false, reason: 'steep-surface' };
  }
  const distSqFromHq = input.x * input.x + input.z * input.z;
  if (distSqFromHq < (HQ_RADIUS + 8) * (HQ_RADIUS + 8)) {
    return { valid: false, reason: 'inside-hq' };
  }
  if (distSqFromHq > (ARENA_RADIUS - 35) * (ARENA_RADIUS - 35)) {
    return { valid: false, reason: 'out-of-bounds' };
  }
  const minSpacingSq = 18 * 18;
  for (const existing of input.existingTurrets) {
    const dx = existing.x - input.x;
    const dz = existing.z - input.z;
    if (dx * dx + dz * dz < minSpacingSq) {
      return { valid: false, reason: 'too-close' };
    }
  }
  return { valid: true };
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
  cityId: 'paris',
  cityName: 'Paris',
  monumentName: 'Tour Eiffel',
  lat: PARIS_CENTER.lat,
  lng: PARIS_CENTER.lng,
  altitude: 78,
  label: 'SECTEUR PARIS · TOUR EIFFEL & CHAMP-DE-MARS',
  radarTag: 'PARIS',
  isCustom: false,
};

/**
 * 6 iconic world cities with historic monuments (Paris + 5 global landmarks)
 * configured with real WGS84 coordinates for Google Maps Photorealistic 3D Tiles
 * and matching bespoke 3D fallback landmarks.
 */
export const ICONIC_CITIES: readonly MissionLocation[] = [
  DEFAULT_PARIS_LOCATION,
  {
    cityId: 'new-york',
    cityName: 'New York',
    monumentName: 'Statue de la Liberté',
    lat: 40.6892,
    lng: -74.0445,
    altitude: 22,
    label: 'SECTEUR NEW YORK · STATUE DE LA LIBERTÉ',
    radarTag: 'NYC',
    isCustom: false,
  },
  {
    cityId: 'london',
    cityName: 'Londres',
    monumentName: 'Big Ben & Westminster',
    lat: 51.5007,
    lng: -0.1246,
    altitude: 32,
    label: 'SECTEUR LONDRES · BIG BEN & WESTMINSTER',
    radarTag: 'LONDRES',
    isCustom: false,
  },
  {
    cityId: 'rome',
    cityName: 'Rome',
    monumentName: 'Le Colisée',
    lat: 41.8902,
    lng: 12.4922,
    altitude: 56,
    label: 'SECTEUR ROME · LE COLISÉE',
    radarTag: 'ROME',
    isCustom: false,
  },
  {
    cityId: 'tokyo',
    cityName: 'Tokyo',
    monumentName: 'Tour de Tokyo',
    lat: 35.6586,
    lng: 139.7454,
    altitude: 48,
    label: 'SECTEUR TOKYO · TOUR DE TOKYO & MINATO',
    radarTag: 'TOKYO',
    isCustom: false,
  },
  {
    cityId: 'giza',
    cityName: 'Gizeh',
    monumentName: 'Grandes Pyramides',
    lat: 29.9792,
    lng: 31.1342,
    altitude: 115,
    label: 'SECTEUR GIZEH · GRANDES PYRAMIDES & SPHINX',
    radarTag: 'GIZEH',
    isCustom: false,
  },
];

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

