import type { EnemyType, ModifiersState, UpgradeCard, UpgradeId } from './types';
import { DRONE_BASE_STATS, createInitialModifiers, getRogueliteChoices } from './rules';
import { KESTREL_GAME_SPAN } from '../entities/allyRenderMode';
import { CONVOY_SIZE } from './convoyProof';

/**
 * F4e — the player's drone (one slot, chosen in the Armory; the Kestrel stays the default).
 * Arsenal bible v4 #01 Kestrel, #02 Specter, #03 Valkyrie. Numbers not given by the bible
 * (damage, ranges, cooldowns of the Valkyrie barrage) are CTO proposals, tuned in test games.
 *
 * Same keys for every drone, so muscle memory survives a change of drone:
 * - Space: Kestrel missile salvo, Valkyrie barrage (the Specter has none);
 * - 1: Kestrel EMP (slows), Specter EMP (freezes) (the Valkyrie has none);
 * - F: orbital strike (Epic card for the Kestrel and the Specter, built into the Valkyrie).
 */

export type DroneId = 'kestrel' | 'specter' | 'valkyrie';

export type DronePrimary = 'autocannon' | 'laser' | 'howitzer';
export type DroneSpaceAbility = 'missiles' | 'barrage' | null;
export type DroneEmpAbility = 'emp-slow' | 'emp-freeze' | null;

export interface DroneProfile {
  id: DroneId;
  name: string;
  /** Bible wingspan (m). */
  bibleSpan: number;
  primary: DronePrimary;
  /** Horizontal reach of the primary weapon (m). */
  range: number;
  space: DroneSpaceAbility;
  emp: DroneEmpAbility;
  /** The orbital strike is part of the drone (no Epic card needed). */
  orbitalInnate: boolean;
  /** Follow responsiveness toward the cursor (1/s): the Valkyrie is heavy, the Specter glides. */
  followDamp: number;
  /** Bank limit (rad) when turning. */
  maxRoll: number;
  /**
   * Cruise altitude (m). The Kestrel keeps the game's 42 m; the others follow the bible's
   * altitude bands in proportion (Kestrel 60–85 m, Specter 75–95 m, Valkyrie 90–120 m), which
   * also keeps the 91 m Valkyrie above the dome (38 m).
   */
  altitude: number;
}

/**
 * Bible → game factor of the drones: × 3.5, like the enemies and the ground units (CEO,
 * 2026-12-02; until then × 2.39, the span of the procedural Kestrel). The three drones keep
 * the bible's proportions: Kestrel 33.25 m, Specter 50.75 m, Valkyrie 91 m.
 */
export const DRONE_GAME_SCALE = KESTREL_GAME_SPAN / 9.5;

export const DRONE_PROFILES: Readonly<Record<DroneId, DroneProfile>> = {
  kestrel: {
    id: 'kestrel',
    name: 'Kestrel',
    bibleSpan: 9.5,
    primary: 'autocannon',
    range: DRONE_BASE_STATS.range,
    space: 'missiles',
    emp: 'emp-slow',
    orbitalInnate: false,
    followDamp: 5.4,
    maxRoll: 0.45,
    altitude: DRONE_BASE_STATS.altitude,
  },
  specter: {
    id: 'specter',
    name: 'Specter',
    bibleSpan: 14.5,
    primary: 'laser',
    range: 110,
    space: null,
    emp: 'emp-freeze',
    orbitalInnate: false,
    followDamp: 4.4,
    // Bible: wide graceful banking, up to 42°
    maxRoll: 0.62,
    altitude: Math.round((DRONE_BASE_STATS.altitude * 85) / 72.5),
  },
  valkyrie: {
    id: 'valkyrie',
    name: 'Valkyrie',
    bibleSpan: 26,
    primary: 'howitzer',
    range: 125,
    space: 'barrage',
    emp: null,
    orbitalInnate: true,
    // Bible: heavy AC-130 momentum, steady 18–28° banks
    followDamp: 2.6,
    maxRoll: 0.42,
    altitude: Math.round((DRONE_BASE_STATS.altitude * 105) / 72.5),
  },
};

export function isDroneId(id: unknown): id is DroneId {
  return id === 'kestrel' || id === 'specter' || id === 'valkyrie';
}

/**
 * Lot M (CEO, 2026-12-05, option A): with the convoy the drone is at the convoy's scale, 1.5
 * times the bible (ADR-009) instead of the game's 3.5: Kestrel 14.25 m, Specter 21.75 m,
 * Valkyrie 39 m, beside an Atlas of 27 m. Its weapons, reach and cruise height are unchanged.
 */
export const CONVOY_DRONE_SHRINK = CONVOY_SIZE / DRONE_GAME_SCALE;

/** In-game wingspan (m) of a drone model as Tripo delivered it. */
export function droneGameSpan(id: DroneId): number {
  return DRONE_PROFILES[id].bibleSpan * DRONE_GAME_SCALE;
}

// ---------------------------------------------------------------------------------------------
// AEGIS-2 Specter — continuous heat-ramping laser and freezing EMP pulse (bible #02)
// ---------------------------------------------------------------------------------------------

export const SPECTER_LASER = {
  /** Damage per second the moment the beam locks on. */
  dpsStart: 70,
  /** Damage per second once the beam has held the same target for `rampSeconds` (bible: 3 s). */
  dpsMax: 170,
  rampSeconds: 3,
  /**
   * Share of the heat kept when the target dies and the beam swings to the next one (CEO,
   * 2026-12-02: without it a Skitter died before the beam heated and every swarm restarted it
   * from zero). A target lost out of reach still resets the heat.
   */
  killCarry: 0.5,
};

/**
 * Laser heat after `dt` seconds: it climbs while the beam stays on the same target and drops
 * back to zero on a new target or with no target.
 */
export function stepLaserHeat(heat: number, dt: number, sameTarget: boolean): number {
  if (!sameTarget) return 0;
  return Math.min(SPECTER_LASER.rampSeconds, Math.max(0, heat) + Math.max(0, dt));
}

/** Heat the beam starts with on a new target: half of it after a kill, none otherwise. */
export function laserHeatOnNewTarget(heat: number, killed: boolean): number {
  return killed ? Math.max(0, heat) * SPECTER_LASER.killCarry : 0;
}

/** Beam damage per second at this heat, times the drone fire-rate card multiplier. */
export function laserDps(heat: number, fireRateMult = 1): number {
  const t = Math.min(1, Math.max(0, heat) / SPECTER_LASER.rampSeconds);
  return (SPECTER_LASER.dpsStart + (SPECTER_LASER.dpsMax - SPECTER_LASER.dpsStart) * t) * fireRateMult;
}

export const SPECTER_EMP = {
  /** Bible: CD 18 s, freezes the enemies 4 s. */
  cooldown: 18,
  freezeSeconds: 4,
  radius: DRONE_BASE_STATS.empRadius,
  damage: DRONE_BASE_STATS.empDamage,
} as const;

/** Units the freeze stops dead; everything bigger (bosses, Carrier, naval units) is only slowed. */
const FREEZABLE: ReadonlySet<EnemyType> = new Set<EnemyType>(['skitter', 'sapper', 'vanguard', 'wasp']);

/**
 * What the Specter's pulse does to one enemy: speed factor while it lasts, and whether its
 * attacks are held too. Frozen units neither move nor attack; the others get the Kestrel's slow.
 */
export function specterEmpEffect(type: EnemyType): { speedFactor: number; holdAttacks: boolean } {
  return FREEZABLE.has(type)
    ? { speedFactor: 0, holdAttacks: true }
    : { speedFactor: DRONE_BASE_STATS.empSlowFactor, holdAttacks: false };
}

// ---------------------------------------------------------------------------------------------
// AEGIS-3 Valkyrie — heavy howitzer, gunship barrage and built-in orbital strike (bible #03)
// ---------------------------------------------------------------------------------------------

/**
 * Valkyrie guns (CEO, 2026-12-02: « par défaut il tire des rafales et à intervalle régulier
 * lance des obus »): bursts from the nose guns on the nearest enemy, like the Kestrel's
 * autocannon but in salvos (5 shots at 9 /s, then 0.6 s) — about 104 damage per second,
 * criticals on weak points like any drone bolt.
 */
export const VALKYRIE_GUNS = {
  burstShots: 5,
  shotRate: 9,
  burstPause: 0.6,
  damage: 24,
} as const;

/** Burst clock of the Valkyrie guns: shots left in the burst, seconds to the next shot. */
export interface BurstState {
  left: number;
  timer: number;
}

export function createBurst(): BurstState {
  return { left: VALKYRIE_GUNS.burstShots, timer: 0 };
}

/**
 * Advances the burst clock by `dt` and returns how many shots go off. Without a target the
 * guns rearm a full burst at once. The fire-rate card speeds up shots and pauses alike.
 */
export function stepBurst(s: BurstState, dt: number, firing: boolean, fireRateMult = 1): number {
  if (!firing) {
    s.left = VALKYRIE_GUNS.burstShots;
    s.timer = Math.min(s.timer, 0);
    return 0;
  }
  const k = Math.max(0.01, fireRateMult);
  s.timer -= dt;
  let shots = 0;
  while (s.timer <= 0) {
    shots++;
    s.left--;
    s.timer += 1 / (VALKYRIE_GUNS.shotRate * k);
    if (s.left <= 0) {
      s.left = VALKYRIE_GUNS.burstShots;
      s.timer += VALKYRIE_GUNS.burstPause / k;
    }
  }
  return shots;
}

/**
 * Valkyrie howitzer: one heavy shell at regular intervals, fast (CEO: the 150 m/s shell was too
 * slow and missed the fast Skitters), aimed where the enemies are packed, ahead of their move.
 */
export const VALKYRIE_HOWITZER = {
  /** Seconds between two shells (the drone fire-rate card shortens it). */
  interval: 3,
  damage: 160,
  splashRadius: 18,
  shellSpeed: 340,
  /** The shell bursts this close to its target (it splashes anyway). */
  proximity: 7,
} as const;

/**
 * Index of the point with the most others within `radius` (where a splash hits the most), the
 * first one on a tie (callers pass the points nearest first). -1 for no point.
 */
export function densestPoint(points: ReadonlyArray<{ x: number; z: number }>, radius: number): number {
  let best = -1;
  let bestN = -1;
  const r2 = radius * radius;
  for (let i = 0; i < points.length; i++) {
    let n = 0;
    for (let j = 0; j < points.length; j++) {
      const dx = points[i]!.x - points[j]!.x;
      const dz = points[i]!.z - points[j]!.z;
      if (dx * dx + dz * dz <= r2) n++;
    }
    if (n > bestN) {
      bestN = n;
      best = i;
    }
  }
  return best;
}

/** Where to aim a shell at a moving target: ahead by its speed × the shell's flight time. */
export function leadPoint(
  from: { x: number; z: number },
  target: { x: number; z: number; vx: number; vz: number },
  speed: number
): { x: number; z: number } {
  const t = Math.hypot(target.x - from.x, target.z - from.z) / Math.max(1, speed);
  return { x: target.x + target.vx * t, z: target.z + target.vz * t };
}

export const VALKYRIE_BARRAGE = {
  cooldown: 14,
  duration: 4,
  /** All nose and under-wing guns together. */
  shotsPerSecond: 12,
  damage: 14,
} as const;

/** Seconds between two howitzer shells with the fire-rate card multiplier. */
export function howitzerInterval(fireRateMult = 1): number {
  return VALKYRIE_HOWITZER.interval / Math.max(0.01, fireRateMult);
}

// ---------------------------------------------------------------------------------------------
// Roguelite cards with the chosen drone
// ---------------------------------------------------------------------------------------------

/** Modifiers at the start of a run: the Valkyrie carries its orbital strike from the start. */
export function initialModifiersFor(drone: DroneId): ModifiersState {
  const m = createInitialModifiers();
  if (DRONE_PROFILES[drone].orbitalInnate) m.orbitalStrikeUnlocked = true;
  return m;
}

/**
 * The three cards offered after a level, worded for the drone in the slot. The Valkyrie never
 * draws the orbital strike card (she already has it): its Epic slot is the Relay surge. Cards
 * naming the Kestrel's weapons speak of the Specter's laser or the Valkyrie's howitzer instead,
 * and the missile part of the saturation card is left out for drones without missiles.
 */
export function droneUpgradeChoices(applied: readonly UpgradeId[], drone: DroneId): UpgradeCard[] {
  const p = DRONE_PROFILES[drone];
  const owned: UpgradeId[] = p.orbitalInnate && !applied.includes('orbital-strike') ? [...applied, 'orbital-strike'] : [...applied];
  return getRogueliteChoices(owned).map((card) => droneCard(card, drone));
}

function droneCard(card: UpgradeCard, drone: DroneId): UpgradeCard {
  if (drone === 'kestrel') return card;
  if (card.id === 'drone-cadence') {
    return drone === 'specter'
      ? {
          ...card,
          title: 'Laser Specter +35%',
          subtitle: 'SURCHAUFFE CONTRÔLÉE',
          description: 'Optimise les lentilles du laser continu AEGIS-2 Specter : +35% de dégâts par seconde, à chaque palier de chauffe.',
          effectBadge: '+35% DÉGÂTS LASER',
        }
      : {
          ...card,
          title: 'Cadence Valkyrie +35%',
          subtitle: 'CHARGEUR AUTOMATIQUE',
          description: 'Accélère le chargeur de l’obusier et des canons de l’AEGIS-3 Valkyrie : +35% de cadence de tir, barrage compris.',
          effectBadge: '+35% CADENCE DRONE',
        };
  }
  if (card.id === 'emp-overdrive') {
    return {
      ...card,
      title: 'Surcharge Mortiers',
      description: 'Élargit de 30% le rayon des Mortiers Plasma.',
      effectBadge: '+30% AoE MORTIERS',
    };
  }
  return card;
}
