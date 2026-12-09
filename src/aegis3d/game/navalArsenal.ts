/**
 * P1c-3e — The AEGIS naval arsenal (ADDENDUM-NAUTIQUE #15, #16, #20), pure logic.
 *
 * - TRIDENT (#15): buoy-turret placed on the water; the engine runs it as a turret
 *   (`TURRET_SPECS.trident`); its torpedo rules live here.
 * - ORCA (#16): autonomous interceptor boat. Patrols a circle round the Relay, runs at the
 *   naval units, autocannon at range, flamethrower at contact (CEO, 2026-12-01: it burns the
 *   Mantas and the landed Skitters), micro-torpedoes on the big hulls. 2 per game.
 * - TURSIOPS (#20): pack of 3 dolphin-drones. Hunt the Espadons and the Mantas, ram them with
 *   their reinforced snout, and their sonar marks the targets nearby (the turrets fire on the
 *   marked ones first). They never touch air units. 1 pack per game.
 *
 * Rules (cost, HP, damage) are the addendum's proposal, to be judged in a test game by the CEO.
 * Everything here is in metres and seconds, in the sector's local frame (Relay at the origin).
 */

export type NavalCraftKind = 'orca' | 'tursiops';

/** What a naval ally sees of an enemy. */
export type NavalTargetClass =
  /** Espadon: small, fast, under the surface. */
  | 'swarm'
  /** Manta (boat). */
  | 'boat'
  /** Leviathan, Requin, naval boss: the big hulls (torpedoes). */
  | 'hull'
  /** A ground unit standing near the water (flames only). */
  | 'shore'
  /** Air unit: never a target of the naval craft. */
  | 'air';

export interface NavalTarget {
  /** Index in the engine's enemy list. */
  idx: number;
  cls: NavalTargetClass;
  x: number;
  z: number;
  /** Body radius (m). */
  radius: number;
}

export const NAVAL_ARSENAL = {
  trident: {
    /** Seconds between two torpedoes (one tube after the other). */
    torpedoInterval: 4.5,
    torpedoDamage: 140,
    torpedoSplash: 12,
    /** Torpedo reach (m): a bit more than the rails. */
    torpedoRange: 170,
    torpedoSpeed: 62,
    /**
     * Share of the buoy's height under the waterline: the weighted bottom below the fender
     * belt (in game, 2026-12-01: with the bible's 4.4 m out of the water it floated on top).
     */
    waterlineShare: 0.22,
    /** Hull diameter (m, in game: bible 4.6 m × 3.5). */
    hullDiameter: 16,
  },
  orca: {
    cost: 220,
    maxHp: 420,
    /** Deployments allowed per game. */
    cap: 2,
    cruiseSpeed: 18,
    sprintSpeed: 26,
    /** Turn rate (rad/s) at speed: a planing boat, wide but quick turns. */
    turnRate: 1.25,
    patrolRadius: 95,
    /** It looks for prey this far from the Relay. */
    huntRadius: 260,
    gunRange: 110,
    gunRate: 4,
    gunDamage: 11,
    flameRange: 34,
    flameDps: 70,
    torpedoRange: 160,
    torpedoInterval: 6,
    torpedoDamage: 90,
    /** Length (m, in game: bible 9 m × 3.5). */
    length: 31.5,
  },
  tursiops: {
    cost: 180,
    count: 3,
    maxHp: 160,
    /** Packs allowed per game. */
    cap: 1,
    cruiseSpeed: 22,
    sprintSpeed: 30,
    turnRate: 2.6,
    patrolRadius: 70,
    huntRadius: 240,
    /** Ram damage: an Espadon (35 HP) breaks at the first hit. */
    ramDamage: 45,
    /** After a ram it swims on before turning back (s). */
    ramCooldown: 1.4,
    /** Damage the dolphin takes from an Espadon's bill when it rams one. */
    ramRecoil: 6,
    sonarRange: 130,
    sonarInterval: 2,
    markDuration: 5,
    /** Length (m, in game: bible 3 m × 3.5). */
    length: 10.5,
  },
} as const;

/** Clearance (m) the craft keep from the Tower's dome. */
export const DOME_CLEARANCE = 14;
/** Width (m) of the band outside that clearance where inward headings bend round the dome. */
const DOME_BAND = 25;

export interface NavalCraft {
  kind: NavalCraftKind;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  hp: number;
  maxHp: number;
  /** Enemy index chased, -1 = patrol. */
  target: number;
  /** Patrol bearing (rad) round the Relay, advanced as it cruises. */
  patrolAngle: number;
  /** Patrol direction: +1 anticlockwise, -1 clockwise (the pack spreads out). */
  patrolDir: 1 | -1;
  gunCooldown: number;
  torpedoCooldown: number;
  ramCooldown: number;
  /** Seconds left of a turn forced by the bank (keeps the craft from dithering on a quay). */
  bankTurn: number;
  /**
   * Side it goes round the dome (+1 / -1, 0 = not round it): kept while it is close, so it
   * never hesitates, and chosen on the open side (never into a dead end against the bank).
   */
  orbitSide: number;
  /** Seconds spent nearly stopped (pressed on the bank); past `STALL_LIMIT` it gives up. */
  stallTime: number;
  /** Seconds left before it picks prey again after giving up (it patrols meanwhile). */
  huntDelay: number;
}

/** Nearly stopped this long (s): the craft drops its prey and turns back on its patrol. */
const STALL_LIMIT = 1.2;

export interface CraftContext {
  targets: readonly NavalTarget[];
  isWater: (x: number, z: number) => boolean;
  domeRadius: number;
}

export interface CraftActions {
  /** Enemy index hit by the autocannon this step (ORCA), -1 = none. */
  gun: number;
  /** Enemy index under the flames this step (ORCA), -1 = none. */
  flame: number;
  /** Enemy index a micro-torpedo is launched at (ORCA), -1 = none. */
  torpedo: number;
  /** Enemy index rammed this step (TURSIOPS), -1 = none. */
  ram: number;
}

function spec(kind: NavalCraftKind) {
  return kind === 'orca' ? NAVAL_ARSENAL.orca : NAVAL_ARSENAL.tursiops;
}

export function createCraft(kind: NavalCraftKind, x: number, z: number, yaw: number, patrolDir: 1 | -1 = 1): NavalCraft {
  const s = spec(kind);
  return {
    kind,
    x,
    z,
    yaw,
    speed: s.cruiseSpeed,
    hp: s.maxHp,
    maxHp: s.maxHp,
    target: -1,
    patrolAngle: Math.atan2(z, x),
    patrolDir,
    gunCooldown: 0.5,
    torpedoCooldown: 1.5,
    ramCooldown: 0,
    bankTurn: 0,
    orbitSide: 0,
    stallTime: 0,
    huntDelay: 0,
  };
}

/** Deployment check of a craft (ORCA, TURSIOPS pack): energy and the per-game cap. */
export function canDeployCraft(kind: NavalCraftKind, deployed: number, energy: number): 'ok' | 'cap' | 'energy' {
  const s = spec(kind);
  if (deployed >= s.cap) return 'cap';
  if (energy < s.cost) return 'energy';
  return 'ok';
}

/** Classes a craft chases. ORCA: boats, hulls, swarm, landed units; TURSIOPS: swarm and boats. */
export function craftHunts(kind: NavalCraftKind, cls: NavalTargetClass): boolean {
  if (cls === 'air') return false;
  if (kind === 'tursiops') return cls === 'swarm' || cls === 'boat';
  return true;
}

/**
 * Prey of a craft: ORCA goes for the boats and hulls first, then the swarm, then units on the
 * bank; TURSIOPS for the nearest Espadon or Manta. Only targets within the hunt radius of the
 * Relay (it defends the Tower, it does not roam the sea). -1 = none.
 */
export function pickCraftTarget(c: NavalCraft, targets: readonly NavalTarget[]): number {
  const s = spec(c.kind);
  const hunt2 = s.huntRadius * s.huntRadius;
  let best = -1;
  let bestScore = Infinity;
  for (const t of targets) {
    if (!craftHunts(c.kind, t.cls)) continue;
    if (t.x * t.x + t.z * t.z > hunt2) continue;
    const d = Math.hypot(t.x - c.x, t.z - c.z);
    // Class rank, then distance (ORCA: a Manta 150 m away beats an Espadon at 40 m)
    let rank = 0;
    if (c.kind === 'orca') rank = t.cls === 'boat' || t.cls === 'hull' ? 0 : t.cls === 'swarm' ? 1 : 2;
    const score = rank * 1000 + d;
    if (score < bestScore) {
      bestScore = score;
      best = t.idx;
    }
  }
  return best;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Heading (rad, atan2(dx, dz) like the engine's yaw) from (x, z) to (tx, tz). */
export function headingTo(x: number, z: number, tx: number, tz: number): number {
  return Math.atan2(tx - x, tz - z);
}

/**
 * Water ahead along `yaw` for `dist` metres (3 samples): a craft never runs onto the bank.
 */
function clearAhead(x: number, z: number, yaw: number, dist: number, isWater: CraftContext['isWater']): boolean {
  const sx = Math.sin(yaw);
  const sz = Math.cos(yaw);
  // Close samples too: the hull must not clip the corner of a bank cell the far ones skip
  for (const d of [3, 7, dist * 0.35, dist * 0.7, dist]) {
    if (!isWater(x + sx * d, z + sz * d)) return false;
  }
  return true;
}

/**
 * Turns the wanted heading into one with water ahead: the nearest heading on either side
 * (steps of 15°) whose look-ahead is all water; the wanted one if none is (it then stops).
 */
export function steerOnWater(
  x: number,
  z: number,
  wanted: number,
  lookAhead: number,
  isWater: CraftContext['isWater']
): { yaw: number; blocked: boolean } {
  if (clearAhead(x, z, wanted, lookAhead, isWater)) return { yaw: wanted, blocked: false };
  const step = Math.PI / 12;
  for (let i = 1; i <= 12; i++) {
    for (const sgn of [1, -1]) {
      const y = wrapAngle(wanted + sgn * step * i);
      if (clearAhead(x, z, y, lookAhead, isWater)) return { yaw: y, blocked: false };
    }
  }
  return { yaw: wanted, blocked: true };
}

/** Where the craft wants to go this step, and how fast. */
function goal(
  c: NavalCraft,
  target: NavalTarget | undefined,
  dt: number,
  isWater: CraftContext['isWater']
): { x: number; z: number; speed: number } {
  const s = spec(c.kind);
  if (!target) {
    // Patrol: a point ahead on the circle round the Relay; where the circle crosses land (an
    // island, a pier) it turns back and patrols its stretch of water to and fro
    const R = s.patrolRadius;
    const leadOf = () => c.patrolAngle + c.patrolDir * 0.45;
    if (!isWater(Math.cos(leadOf()) * R, Math.sin(leadOf()) * R)) c.patrolDir = c.patrolDir === 1 ? -1 : 1;
    c.patrolAngle += (c.patrolDir * s.cruiseSpeed * dt) / R;
    const lead = leadOf();
    return { x: Math.cos(lead) * R, z: Math.sin(lead) * R, speed: s.cruiseSpeed };
  }
  if (c.kind === 'tursiops') {
    // Straight at it (it rams); after a ram it swims on for a moment, then turns back
    if (c.ramCooldown > 0) {
      return { x: c.x + Math.sin(c.yaw) * 40, z: c.z + Math.cos(c.yaw) * 40, speed: s.sprintSpeed };
    }
    return { x: target.x, z: target.z, speed: s.sprintSpeed };
  }
  // ORCA: closes to flame range on boats, swarm and the bank; stands off big hulls (gun, torpedoes)
  const o = NAVAL_ARSENAL.orca;
  const d = Math.hypot(target.x - c.x, target.z - c.z);
  if (target.cls === 'swarm' && d > o.flameRange) {
    // An Espadon swims as fast as the boat: cut it off on its line to the Tower instead of
    // chasing it (the point of that line at the boat's own distance from the Relay)
    const rt = Math.hypot(target.x, target.z);
    const rc = Math.min(rt, Math.max(Math.hypot(c.x, c.z), DOME_CLEARANCE + 50));
    const k = rt > 1e-6 ? rc / rt : 0;
    return { x: target.x * k, z: target.z * k, speed: s.sprintSpeed };
  }
  const standOff = target.cls === 'hull' ? o.gunRange * 0.75 + target.radius : o.flameRange * 0.55 + target.radius;
  if (d <= standOff) {
    // In position: circle the target (keeps the boat moving, flames on the side)
    const around = headingTo(target.x, target.z, c.x, c.z) + Math.PI / 2;
    return { x: target.x + Math.sin(around) * standOff, z: target.z + Math.cos(around) * standOff, speed: s.cruiseSpeed };
  }
  return { x: target.x, z: target.z, speed: s.sprintSpeed };
}

/**
 * One step of a naval craft: picks or keeps its prey, steers on the water only (never onto the
 * bank, never into the dome), and says which weapons fire this step.
 */
export function stepCraft(c: NavalCraft, dt: number, ctx: CraftContext): CraftActions {
  const s = spec(c.kind);
  const actions: CraftActions = { gun: -1, flame: -1, torpedo: -1, ram: -1 };
  c.gunCooldown = Math.max(0, c.gunCooldown - dt);
  c.torpedoCooldown = Math.max(0, c.torpedoCooldown - dt);
  c.ramCooldown = Math.max(0, c.ramCooldown - dt);
  c.bankTurn = Math.max(0, c.bankTurn - dt);

  c.huntDelay = Math.max(0, c.huntDelay - dt);
  let target = c.target >= 0 ? ctx.targets.find((t) => t.idx === c.target) : undefined;
  if (c.huntDelay > 0) {
    c.target = -1;
    target = undefined;
  } else if (!target || !craftHunts(c.kind, target.cls)) {
    c.target = pickCraftTarget(c, ctx.targets);
    target = c.target >= 0 ? ctx.targets.find((t) => t.idx === c.target) : undefined;
  } else if (c.kind === 'orca' && target.cls !== 'boat' && target.cls !== 'hull') {
    // A boat or hull that comes in takes over from small prey
    const better = pickCraftTarget(c, ctx.targets);
    const b = ctx.targets.find((t) => t.idx === better);
    if (b && (b.cls === 'boat' || b.cls === 'hull')) {
      c.target = better;
      target = b;
    }
  }
  if (!target) c.target = -1;

  const g = goal(c, target, dt, ctx.isWater);
  let wanted = headingTo(c.x, c.z, g.x, g.z);
  // Never into the dome: an inward heading bends toward the tangent of the dome, more and more
  // as the craft gets closer (continuous: no flip-flop at the edge of the band)
  const keep = ctx.domeRadius + DOME_CLEARANCE;
  const r = Math.hypot(c.x, c.z);
  const lookAhead = Math.max(12, s.length * 1.2);
  if (r < keep + DOME_BAND) {
    const out = Math.atan2(c.x, c.z);
    const rel = wrapAngle(wanted - out);
    if (r < keep) {
      wanted = out;
    } else if (Math.cos(rel) < 0) {
      // Round the dome on the side of its goal, unless the bank closes that side (then the
      // other side is kept until it is clear of the dome: no dithering at the dead end)
      let side = c.orbitSide !== 0 ? c.orbitSide : rel >= 0 ? 1 : -1;
      const tangent = (sd: number) => wrapAngle(out + (sd * Math.PI) / 2);
      if (!clearAhead(c.x, c.z, tangent(side), lookAhead, ctx.isWater) && clearAhead(c.x, c.z, tangent(-side), lookAhead, ctx.isWater)) {
        side = -side;
        c.orbitSide = side;
      }
      const w = Math.min(1, (keep + DOME_BAND - r) / DOME_BAND);
      wanted = wrapAngle(wanted + wrapAngle(tangent(side) - wanted) * w);
    }
  } else {
    c.orbitSide = 0;
  }
  let steer = steerOnWater(c.x, c.z, wanted, lookAhead, ctx.isWater);
  // In a corner of the bank no heading has its full look-ahead: look closer
  if (steer.blocked) steer = steerOnWater(c.x, c.z, wanted, lookAhead * 0.3, ctx.isWater);
  if (steer.yaw !== wanted) c.bankTurn = 0.6;
  const turn = wrapAngle(steer.yaw - c.yaw);
  const maxTurn = s.turnRate * dt;
  c.yaw = wrapAngle(c.yaw + Math.max(-maxTurn, Math.min(maxTurn, turn)));

  // Slower in tight turns and blocked against the bank
  const wantSpeed = steer.blocked ? 0 : g.speed * (Math.abs(turn) > 1.2 ? 0.55 : 1);
  c.speed += (wantSpeed - c.speed) * (1 - Math.exp(-2.2 * dt));
  // Along its heading; against the bank it slides along the steered heading, else along the
  // bank itself (the nearest open heading either side)
  let moved = false;
  const slide = [c.yaw, steer.yaw];
  for (let k = 1; k <= 4; k++) slide.push(wrapAngle(c.yaw + (k * Math.PI) / 8), wrapAngle(c.yaw - (k * Math.PI) / 8));
  for (const yaw of slide) {
    const nx = c.x + Math.sin(yaw) * c.speed * dt;
    const nz = c.z + Math.cos(yaw) * c.speed * dt;
    if (ctx.isWater(nx, nz) && Math.hypot(nx, nz) >= keep - 2) {
      c.x = nx;
      c.z = nz;
      moved = true;
      break;
    }
  }
  if (!moved) c.speed *= 0.3;
  // Pressed on the bank for too long: drop the prey, turn back and patrol a moment
  c.stallTime = c.speed < 3 && g.speed > 3 ? c.stallTime + dt : 0;
  if (c.stallTime > STALL_LIMIT) {
    c.stallTime = 0;
    c.target = -1;
    target = undefined;
    c.huntDelay = 3;
    c.patrolDir = c.patrolDir === 1 ? -1 : 1;
    c.patrolAngle = Math.atan2(c.z, c.x);
  }

  if (!target) return actions;
  const d = Math.hypot(target.x - c.x, target.z - c.z) - target.radius;
  if (c.kind === 'tursiops') {
    if (c.ramCooldown <= 0 && d < 6) {
      actions.ram = target.idx;
      c.ramCooldown = NAVAL_ARSENAL.tursiops.ramCooldown;
      c.target = -1;
    }
    return actions;
  }
  const o = NAVAL_ARSENAL.orca;
  if (d <= o.flameRange) actions.flame = target.idx;
  if (d <= o.gunRange && c.gunCooldown <= 0) {
    actions.gun = target.idx;
    c.gunCooldown = 1 / o.gunRate;
  }
  if (target.cls === 'hull' && d <= o.torpedoRange && c.torpedoCooldown <= 0) {
    actions.torpedo = target.idx;
    c.torpedoCooldown = o.torpedoInterval;
  }
  return actions;
}

/**
 * Keeps the craft apart (the pack fans out, two boats never overlap): each pair closer than
 * 0.65 × the sum of their lengths is pushed apart, never onto the bank nor into the dome.
 */
export function separateCraft(list: readonly NavalCraft[], isWater: CraftContext['isWater'], domeRadius: number): void {
  const keep = domeRadius + DOME_CLEARANCE - 2;
  const ok = (x: number, z: number) => isWater(x, z) && Math.hypot(x, z) >= keep;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      // A boat length and a bit between two ORCA (in game they sailed nose to tail at 0.45)
      const min = (spec(a.kind).length + spec(b.kind).length) * 0.65;
      let dx = b.x - a.x;
      let dz = b.z - a.z;
      let d = Math.hypot(dx, dz);
      if (d >= min) continue;
      if (d < 1e-3) {
        // Exactly together: split them across their heading
        dx = Math.cos(a.yaw);
        dz = -Math.sin(a.yaw);
        d = 1;
      }
      const push = (min - Math.hypot(b.x - a.x, b.z - a.z)) * 0.5;
      const ux = dx / d;
      const uz = dz / d;
      if (ok(a.x - ux * push, a.z - uz * push)) {
        a.x -= ux * push;
        a.z -= uz * push;
      }
      if (ok(b.x + ux * push, b.z + uz * push)) {
        b.x += ux * push;
        b.z += uz * push;
      }
    }
  }
}

/**
 * Sonar of the pack: every swarm or boat target within range of a live dolphin is marked (its
 * index). The engine keeps each mark `markDuration` seconds.
 */
export function sonarContacts(
  dolphins: ReadonlyArray<{ x: number; z: number; hp: number }>,
  targets: readonly NavalTarget[]
): number[] {
  const r2 = NAVAL_ARSENAL.tursiops.sonarRange ** 2;
  const out: number[] = [];
  for (const t of targets) {
    if (t.cls !== 'swarm' && t.cls !== 'boat' && t.cls !== 'hull') continue;
    for (const d of dolphins) {
      if (d.hp <= 0) continue;
      if ((t.x - d.x) ** 2 + (t.z - d.z) ** 2 <= r2) {
        out.push(t.idx);
        break;
      }
    }
  }
  return out;
}

/**
 * Launch spot of a craft: on the water just off the pontoon, on the side facing the nearest
 * threat (else the open water); null when no water round the pontoon.
 */
export function launchPoint(
  domeRadius: number,
  towardX: number,
  towardZ: number,
  isWater: CraftContext['isWater']
): { x: number; z: number; yaw: number } | null {
  const r = domeRadius + DOME_CLEARANCE + 4;
  const base = Math.atan2(towardZ, towardX);
  for (let i = 0; i < 24; i++) {
    const a = base + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 12);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (isWater(x, z) && isWater(x * 1.4, z * 1.4)) return { x, z, yaw: Math.atan2(x, z) };
  }
  return null;
}
