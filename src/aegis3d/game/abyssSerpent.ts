/**
 * P1c-3d — Serpent des Abysses (ADDENDUM-NAUTIQUE #17): level-5 boss of the naval battles, the
 * ultimate one. Pure rules, free of three.js: the engine owns every hit, the Tripo model only
 * lays its bones on the path this brain swims.
 *
 * The serpent's body follows its own wake: the brain swims one point, the base of the neck,
 * and records where it went (`SpineTrail`); the body lies along that path (a real snake moves
 * that way), the neck rises off its front end up to the head. So a weave of the head becomes a
 * travelling undulation of the whole body, a rise out of the water pulls the coils after it,
 * and circling the Tower wraps the body around it. Any sharp corner of that path would show on
 * the whole body as it slides along: the swim is smooth by construction (turn and climb rates
 * change with a bounded acceleration), and the head's height and gaze follow damped springs.
 *
 * Attacks are drawn at random, never the same manoeuvre twice in a row, and within each one its
 * head picks its next attack at random among those the manoeuvre allows, with irregular pauses
 * (CEO, 2026-12-01: « veille à ce que ces attaques soient variées et naturellement aléatoires,
 * difficiles à prévoir », « en respectant les lois de la physique »): it only spits fire or plasma
 * with its head out of the water, one of the two at a time (its tail lashes on its own), and
 * breathes fire only where the jet reaches the dome. Manoeuvres: plasma, fire, or both FROM AFAR
 * while it circles; a pass to LASH the dome with its tail; a CHARGE under the water or a RUSH at
 * the surface that ends COILED round the Tower, coiled to shoot only, to lash only, to burn only,
 * or two or three of them at once (plus bites when it does everything).
 *
 * Attacks (CEO, 2026-12-01: « il est féroce ! »): it RISES out of the abyss, the head coming
 * out smoothly (red lights under the surface first, filmed by the boss camera) → LASHES the dome
 * with its tail from a close pass → dives and CHARGES the Ponton without lifting its head out of
 * the water → COILS around the Tower (CEO, 2026-12-01: « il s'enroule autour de la tour pour
 * tirer et jeter ses flammes »): squeezing it and lashing the dome with its tail, its head reared
 * above the dome spits PLASMA salvos, bites, and BREATHES FIRE like a dragon (it rears back to
 * draw in, then thrusts and sweeps the dome with the jet), until the player hits its weak points
 * → lets go, dives away, rises again. If it wins, it DRAGS the Tower down into the abyss.
 * On a bank or a beach it crawls like a snake on dry land, its whole body in sight.
 *
 * Frame: x/z ground plane, y up; heading `yaw` with forward = (sin yaw, cos yaw).
 */

export type Vec3 = { x: number; y: number; z: number };
export type IsWater = (x: number, z: number) => boolean;
/** Height of the ground under (x, z) (null: unknown). */
export type GroundY = (x: number, z: number) => number | null;

/**
 * In-game size over the bible's 64 m × 3.5 (CEO, 2026-12-01: « augmente sa longueur pour bien
 * réussir » the coil around the Tower): 448 m, long enough to wrap the Tower once and lash it
 * with the rest of its tail.
 */
export const SERPENT_SIZE_FACTOR = 2;

/**
 * Thickness of its body and size of its head, on top of `SERPENT_SIZE_FACTOR` (CEO, 2026-12-01:
 * « diminue sa grosseur sans changer sa longueur »): the body's cross-section × 0.6 (Ø ≈ 11 m),
 * the head × 0.72, the length unchanged.
 */
export const SERPENT_THICKNESS = 0.6;
export const SERPENT_HEAD_SCALE = 0.72;

/** Behaviour of the Serpent des Abysses, in game metres and seconds (starting values, PLAN §9.12). */
export const ABYSS_SERPENT = {
  /** The neck (rising off the swim path) is this share of the length; the free tail this share. */
  neckFraction: 0.14,
  tailFraction: 0.26,
  /** Spacing of the recorded path (m). */
  sampleStep: 2,
  /** Cruise speed (m/s) and acceleration (m/s²). */
  cruise: 26,
  accel: 7,
  /** Turn rate (rad/s) and how fast the turn rate itself may change (rad/s²): smooth bends. */
  maxYawRate: 0.36,
  yawAccel: 0.55,
  /** Climb or dive angle (rad), its rate (rad/s) and that rate's change (rad/s²). */
  maxPitch: 1.15,
  pitchRate: 0.6,
  pitchAccel: 0.9,
  /** Lateral weave of the swim (rad of heading, wavelength m): the body's undulation. */
  weaveAmp: 0.22,
  weaveLength: 150,
  /** Humps out of the water (m, wavelength m): the coils of a sea serpent. */
  humpAmp: 6,
  humpLength: 180,
  /** Head above the swim path while it cruises (m), and the stiffness of that spring (1/s). */
  cruiseRear: 28,
  rearOmega: 2.2,
  /**
   * On a bank or a beach (CEO, 2026-12-01): allowed up to `reach` m from the water, it crawls
   * on the ground (body resting on it, lifted `lift` × its radius) in wide S-curves.
   */
  land: { reach: 70, speed: 16, weaveAmp: 0.55, weaveLength: 95, lift: 0.75 },
  /** Arrival: this far from the Tower (m), on its corridor's side, on open water. */
  spawnDistance: 340,
  rise: {
    /** Red lights growing under the surface before the head comes up (s). */
    glow: 1.0,
    /** Depth of the swim path when it appears (m under the surface). */
    deep: 46,
    /** The swim path climbs to this height above the surface (m), the head this high above it. */
    top: 16,
    rear: 44,
    /** Arc back down to the water after the top (s), then it circles. */
    settle: 4,
  },
  /** It cruises this far from the Tower once risen (m). */
  cruiseRadius: 230,
  /**
   * Manoeuvres and their weights (never the same twice in a row): attacks from afar (plasma,
   * fire, both), a tail-lashing pass, a charge under water or a rush at the surface into a coil.
   */
  manoeuvres: {
    'ranged-plasma': 2,
    'ranged-flame': 2,
    'ranged-mix': 2,
    whip: 2,
    charge: 2,
    rush: 1.5,
  },
  /** From afar: the circle it swims (m; fire needs the jet to reach the dome), for how long (s). */
  ranged: {
    plasmaRadius: [170, 240],
    flameRadius: [112, 132],
    seconds: [9, 15],
    /** Slows to this speed (m/s) while its head attacks. */
    attackSpeed: 12,
  },
  /** Pause between two attacks of its head (s, random in this range). */
  headGap: [0.35, 1.5],
  /** Plasma salvo spat down at the dome from its coil round the Tower. */
  salvo: {
    /** Bolts leave the mouth at `aim` + i × `gap` (s into the salvo), the salvo ends at `end`. */
    aim: 0.6,
    bolts: 3,
    gap: 0.3,
    end: 1.8,
    /** Tower damage of one bolt, bolt speed (m/s). */
    damage: 15,
    speed: 110,
  },
  /**
   * Fire breathed on the dome from its coil, like a dragon: it rears back and draws in
   * (`windup`), then thrusts and sweeps the dome (± `sweep` rad every `sweepPeriod` s).
   */
  flame: {
    windup: 0.7,
    burn: 3.2,
    cool: 0.6,
    sweep: 0.75,
    /** Narrower sweep from afar (the dome is a smaller target there). */
    farSweep: 0.22,
    sweepPeriod: 2.4,
    /** Tower damage per second while the jet reaches the dome; jet reach from the mouth (m). */
    dps: 22,
    reach: 130,
  },
  /** Tail lashed onto the dome from a close pass (CEO: « ajoute le coup de queue »). */
  whip: {
    radius: 110,
    minRadius: 85,
    /** Slows to this speed (m/s) once its tail can reach the dome. */
    slow: 12,
    /** Lashes per pass (random in this range). */
    count: [1, 3],
    gap: 1.2,
    damage: 80,
    /** Lashes anyway after this long on the pass (s; its tail needs ~15 s to come round). */
    maxWait: 22,
  },
  /** Charge on the Ponton, its head never out of the water. */
  charge: {
    /**
     * Run-up start this far out (m), at this depth of the swim path, the head level with it: the
     * skull (26 m above its joint at twice the bible's size) stays under the surface.
     */
    runUp: 320,
    depth: 30,
    rear: 0,
    speed: 44,
    /** A rush at the surface: head up, a little slower. */
    rushSpeed: 36,
    rushRear: 30,
    damage: 110,
    maxRunUp: 14,
    maxRush: 12,
  },
  /** Coiled around the Tower: it squeezes, lashes the dome with its tail, bites and burns it. */
  coil: {
    speed: 28,
    /** The coil climbs this high above the surface (m); the head rears this high above it. */
    rise: 26,
    rear: 54,
    dps: 8,
    /** Time between two tail blows (s, random in this range). */
    tailEvery: [1.8, 3.4],
    tailDamage: 45,
    bite: 0.7,
    biteDamage: 25,
    /**
     * What it does once wrapped, drawn with these weights: shoot only, lash only, burn only, two
     * of them, or all three (then it bites as well).
     */
    modes: [
      { salvo: true, flame: false, tail: false, weight: 1 },
      { salvo: false, flame: false, tail: true, weight: 1 },
      { salvo: false, flame: true, tail: false, weight: 1 },
      { salvo: true, flame: false, tail: true, weight: 1 },
      { salvo: false, flame: true, tail: true, weight: 1 },
      { salvo: true, flame: true, tail: false, weight: 1 },
      { salvo: true, flame: true, tail: true, weight: 1.3 },
    ],
    /** It lets go after this long at most (s, random in this range). */
    hold: [16, 28],
    /**
     * Critical hits on its weak points, once it is wrapped, that make it let go (the drone's
     * own fire lands ~1 a second when it faces the head: ~12 s of squeeze without help).
     */
    breakCrits: 12,
  },
  /** Tail blow: lifted, thrown onto the dome, dropped back (s). */
  tail: { windup: 0.7, strike: 0.3, recover: 0.8 },
  release: { speed: 22, distance: 250, depth: 45 },
  /** It won: it wraps the Tower and dives with it (s, m). */
  drag: { seconds: 6.5, depth: 140 },
} as const;

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = (t: number) => {
  const k = clamp(t, 0, 1);
  return k * k * (3 - 2 * k);
};
const approach = (v: number, target: number, rate: number, dt: number) =>
  v < target ? Math.min(target, v + rate * dt) : Math.max(target, v - rate * dt);

// ------------------------------------------------------------------ path of the body

/**
 * Path swum by the base of the neck, newest point first, one point every `step` metres (a ring
 * buffer). The body lies along it: `sample` gives the points at given arc lengths behind the
 * current position, past the oldest point it carries on in the last direction.
 */
export class SpineTrail {
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly zs: Float64Array;
  /** Index of the newest point; `count` points are stored. */
  private head = -1;
  private count = 0;

  constructor(
    readonly capacity: number,
    readonly step: number = ABYSS_SERPENT.sampleStep
  ) {
    this.xs = new Float64Array(capacity);
    this.ys = new Float64Array(capacity);
    this.zs = new Float64Array(capacity);
  }

  get size(): number {
    return this.count;
  }

  clear(): void {
    this.head = -1;
    this.count = 0;
  }

  /** Point `i` back from the newest (0 = newest). */
  point(i: number, out: Vec3): Vec3 {
    const k = (this.head - i + this.capacity * 2) % this.capacity;
    out.x = this.xs[k]!;
    out.y = this.ys[k]!;
    out.z = this.zs[k]!;
    return out;
  }

  /** Adds (x, y, z) as the newest point. */
  add(x: number, y: number, z: number): void {
    this.head = (this.head + 1) % this.capacity;
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.zs[this.head] = z;
    this.count = Math.min(this.capacity, this.count + 1);
  }

  /** Records the swimmer at (x, y, z): a new point once it is `step` from the newest one. */
  push(x: number, y: number, z: number): void {
    if (this.count === 0) {
      this.add(x, y, z);
      return;
    }
    const h = this.head;
    const d = Math.hypot(x - this.xs[h]!, y - this.ys[h]!, z - this.zs[h]!);
    if (d >= this.step) this.add(x, y, z);
  }

  /** Moves every recorded point down by `dy` (the body dragged into the abyss). */
  sink(dy: number): void {
    for (let i = 0; i < this.count; i++) {
      const k = (this.head - i + this.capacity * 2) % this.capacity;
      this.ys[k] = this.ys[k]! - dy;
    }
  }

  /**
   * Points of the body at the arc lengths `arcs` (ascending, m) behind (hx, hy, hz), the
   * swimmer's current position: written to `out` (x, y, z per arc).
   */
  sample(hx: number, hy: number, hz: number, arcs: ArrayLike<number>, out: Float64Array): void {
    let ax = hx;
    let ay = hy;
    let az = hz;
    let acc = 0;
    let i = 0;
    let dx = 0;
    let dy = 0;
    let dz = -1;
    let k = 0;
    for (let j = 0; j < arcs.length; j++) {
      const s = arcs[j]!;
      // Walk segments until the one that holds arc s
      for (;;) {
        if (i >= this.count) {
          // Past the oldest point: carry on in the last direction
          const over = s - acc;
          out[k] = ax + dx * over;
          out[k + 1] = ay + dy * over;
          out[k + 2] = az + dz * over;
          break;
        }
        const idx = (this.head - i + this.capacity * 2) % this.capacity;
        const bx = this.xs[idx]!;
        const by = this.ys[idx]!;
        const bz = this.zs[idx]!;
        const len = Math.hypot(bx - ax, by - ay, bz - az);
        if (len > 1e-6) {
          dx = (bx - ax) / len;
          dy = (by - ay) / len;
          dz = (bz - az) / len;
        }
        if (acc + len >= s) {
          const f = len > 1e-6 ? (s - acc) / len : 0;
          out[k] = ax + (bx - ax) * f;
          out[k + 1] = ay + (by - ay) * f;
          out[k + 2] = az + (bz - az) * f;
          break;
        }
        acc += len;
        ax = bx;
        ay = by;
        az = bz;
        i++;
      }
      k += 3;
    }
  }

  /** One point at arc `s` behind (hx, hy, hz). */
  at(hx: number, hy: number, hz: number, s: number, out: Vec3): Vec3 {
    _arc[0] = s;
    this.sample(hx, hy, hz, _arc, _one);
    out.x = _one[0]!;
    out.y = _one[1]!;
    out.z = _one[2]!;
    return out;
  }
}
const _arc = new Float64Array(1);
const _one = new Float64Array(3);

// ------------------------------------------------------------------ open water

/**
 * Open water for the serpent around the Tower at `distance` m: the first bearing, from
 * `bearing` outwards in alternating steps, where the spot and a ring of `clear` m around it are
 * water. Null if there is none at that distance.
 */
export function serpentWaterSpot(
  bearing: number,
  distance: number,
  clear: number,
  isWater: IsWater
): { x: number; z: number } | null {
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const k = Math.ceil(i / 2) * (i % 2 === 0 ? 1 : -1);
    const a = bearing + (k * TAU) / steps;
    const x = Math.cos(a) * distance;
    const z = Math.sin(a) * distance;
    if (!isWater(x, z)) continue;
    let wet = true;
    for (let j = 0; j < 8 && wet; j++) {
      const b = (j / 8) * TAU;
      wet = isWater(x + Math.cos(b) * clear, z + Math.sin(b) * clear);
    }
    if (wet) return { x, z };
  }
  return null;
}

/** Same, trying `distances` in turn. */
export function serpentWaterSpotAny(
  bearing: number,
  distances: readonly number[],
  clear: number,
  isWater: IsWater
): { x: number; z: number } | null {
  for (const d of distances) {
    const spot = serpentWaterSpot(bearing, d, clear, isWater);
    if (spot) return spot;
  }
  return null;
}

/**
 * Open water (`clear` m of water all round) in plain sight of the Tower (water all along the
 * line from the Ponton): where it rises on arrival (the boss camera films it coming up rather
 * than behind an island) and where it starts its charges. Bearings from `bearing` outwards,
 * each at `distances` in turn. Null if there is none.
 */
export function serpentArrivalSpot(
  bearing: number,
  distances: readonly number[],
  clear: number,
  isWater: IsWater
): { x: number; z: number } | null {
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const k = Math.ceil(i / 2) * (i % 2 === 0 ? 1 : -1);
    const a = bearing + (k * TAU) / steps;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (const d of distances) {
      const x = ca * d;
      const z = sa * d;
      if (!isWater(x, z)) continue;
      let ok = true;
      for (let j = 0; j < 12 && ok; j++) {
        const b = (j / 12) * TAU;
        ok = isWater(x + Math.cos(b) * clear, z + Math.sin(b) * clear);
      }
      for (let r = 70; r < d && ok; r += 15) ok = isWater(ca * r, sa * r);
      if (ok) return { x, z };
    }
  }
  return null;
}

/** Whether (x, z) is water or a bank within `reach` m of it (where the serpent may crawl). */
export function serpentMayGo(x: number, z: number, isWater: IsWater, reach: number = ABYSS_SERPENT.land.reach): boolean {
  if (isWater(x, z)) return true;
  for (const r of [reach * 0.5, reach]) {
    for (let j = 0; j < 8; j++) {
      const b = (j / 8) * TAU;
      if (isWater(x + Math.cos(b) * r, z + Math.sin(b) * r)) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------ hit volumes

/**
 * Hit volumes of the serpent's head (the engine's aim point is the centre of its skull): a
 * sphere of `radius` around it; a detonation on it (radius + the engine's 3.8 m margin) is a
 * critical within the chord of a cone of half-angle `critHalfAngle` around a weak point that sits
 * `weakPointDistance` m from the centre (eyes, throat).
 */
export function serpentHitVolumes(
  weakPointDistance: number,
  radius: number,
  critHalfAngle = (40 * Math.PI) / 180
): { radius: number; weakPointOffsetY: number; weakPointRadius: number } {
  const r = radius + 3.8;
  const w = Math.max(0, weakPointDistance);
  return {
    radius,
    weakPointOffsetY: 0,
    weakPointRadius: Math.max(1.5, Math.sqrt(r * r + w * w - 2 * r * w * Math.cos(critHalfAngle))),
  };
}

// ------------------------------------------------------------------ brain

export type SerpentPhase = 'rise' | 'ranged' | 'whip' | 'charge' | 'coil' | 'release' | 'drag';

/** What its head does: spit plasma, bite, breathe fire. */
export type SerpentHeadAttack = 'salvo' | 'bite' | 'flame';

export type SerpentManoeuvre = keyof typeof ABYSS_SERPENT.manoeuvres;

/** What it does once coiled round the Tower. */
export interface SerpentCoilMode {
  salvo: boolean;
  flame: boolean;
  tail: boolean;
}

export interface SerpentState {
  phase: SerpentPhase;
  /** Seconds in the current phase. */
  t: number;
  /** Base of the neck: the point the brain swims (its path is the body). */
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Climb angle (rad, + up) and the rates of turn and climb (rad/s). */
  pitch: number;
  yawRate: number;
  pitchRate: number;
  /** Speed along the path (m/s). */
  speed: number;
  /** Phases of the weave and of the humps (rad). */
  weave: number;
  hump: number;
  /** Way round the Tower (+1 = counter-clockwise in bearing). */
  dir: 1 | -1;
  /** On dry land this step (crawling). */
  onLand: boolean;
  readonly trail: SpineTrail;
  /** Body length, neck and free tail lengths, body radius (m). */
  readonly length: number;
  readonly neck: number;
  readonly tail: number;
  readonly bodyRadius: number;

  // ---- pose read by the model
  /** Head above the swim path (m), its spring's speed and target. */
  rear: number;
  rearV: number;
  rearTarget: number;
  /** Point the head looks at (null: straight ahead). */
  look: Vec3 | null;
  /** Red lights under the surface (0..1). */
  glow: number;
  /** Tail: lifted out of the water (0..1) and thrown from cocked (0) onto `whipTarget` (1). */
  whipLift: number;
  whipReach: number;
  whipTarget: Vec3;
  /** Flames from the mouth (0..1) and whether they burn now (damage). */
  flame: number;
  flaming: boolean;
  /** 0 calm … 1 fury (glow of its seams). */
  frenzy: number;

  // ---- phase memory
  stage: number;
  /** Random draws (a small seeded generator: varied, yet reproducible in tests). */
  seed: number;
  manoeuvre: SerpentManoeuvre | null;
  /** From afar: its circle, how long it stays, what its head may do. */
  rangedRadius: number;
  rangedTime: number;
  headAllowed: SerpentHeadAttack[];
  /** Coiled: what it does, and how long it holds at most. */
  coilMode: SerpentCoilMode;
  coilHold: number;
  /** The charge is a rush at the surface (head up) rather than under the water. */
  surfaceRush: boolean;
  /** Coiled: the head's current attack, time into it (−1 = pausing), next in sequence, pause left. */
  headAttack: SerpentHeadAttack;
  headT: number;
  headIdx: number;
  headGap: number;
  whipsLeft: number;
  whipWait: number;
  whipHit: boolean;
  /** Rise: the swim path reached its top at this phase time (−1 = not yet). */
  riseTop: number;
  breached: boolean;
  salvoTimer: number;
  /** Time into the salvo (−1 = none) and bolts fired. */
  salvoT: number;
  bolts: number;
  flameT: number;
  goalX: number;
  goalZ: number;
  coilTravel: number;
  coilT: number;
  coilCrits: number;
  tailT: number;
  tailTimer: number;
  biteT: number;
  biteTimer: number;
  flameTimer: number;
  releaseTravel: number;
  submerged: boolean;
}

/** Where the serpent swims, from the engine. */
export interface SerpentInput {
  /** Height of the water surface and of the Ponton's deck (m). */
  surfaceY: number;
  deckY: number;
  /** Radius of the Tower's dome (m). */
  domeRadius: number;
  isWater: IsWater;
  /** Ground under a bank or a beach (crawling); without it, land is out of bounds. */
  groundY?: GroundY;
  /** Critical hits on its weak points since the last step. */
  crits: number;
}

export interface SerpentEvents {
  /** The head broke the surface (splash, x/z of the head). */
  breach: Vec3 | null;
  /** The head went under. */
  submerge: Vec3 | null;
  salvoStart: boolean;
  whipStart: boolean;
  /** A plasma bolt leaves the mouth now. */
  bolt: boolean;
  flameStart: boolean;
  chargeStart: boolean;
  /** It rams the Ponton now (point of impact). */
  ram: Vec3 | null;
  coilStart: boolean;
  /** Constriction damage on the Tower this step. */
  coilDamage: number;
  /** The tail lands now: on the dome (`hit`) or short of it in the water. */
  tailImpact: (Vec3 & { hit: boolean }) | null;
  /** A bite on the dome now (point of impact). */
  bite: Vec3 | null;
  /** It lets go of the Tower (`broken`: forced by its weak points). */
  release: { broken: boolean } | null;
  /** It starts a manoeuvre (radio), and, coiled, what it will do there. */
  manoeuvre: SerpentManoeuvre | null;
  coilMode: SerpentCoilMode | null;
}

function noEvents(): SerpentEvents {
  return {
    breach: null,
    submerge: null,
    salvoStart: false,
    whipStart: false,
    bolt: false,
    flameStart: false,
    chargeStart: false,
    ram: null,
    coilStart: false,
    coilDamage: 0,
    tailImpact: null,
    bite: null,
    release: null,
    manoeuvre: null,
    coilMode: null,
  };
}

/**
 * The serpent appears deep under (x, z), facing the Tower; its body trails away down into the
 * abyss. `length` and `bodyRadius` come from the model (game metres).
 */
export function createSerpentBoss(
  x: number,
  z: number,
  length: number,
  bodyRadius: number,
  surfaceY: number,
  dir: 1 | -1,
  seed = 0x5e3f
): SerpentState {
  const S = ABYSS_SERPENT;
  const trail = new SpineTrail(Math.ceil((length / S.sampleStep) * 1.6) + 40);
  const yaw = Math.atan2(-x, -z);
  const y = surfaceY - S.rise.deep;
  // The body hangs behind and below it, down into the abyss, along the climb it starts on
  const pitch = 0.8;
  const fx = Math.sin(yaw) * Math.cos(pitch);
  const fz = Math.cos(yaw) * Math.cos(pitch);
  const fy = Math.sin(pitch);
  const n = Math.ceil((length * 1.1) / S.sampleStep);
  for (let i = n; i >= 0; i--) {
    const d = i * S.sampleStep;
    trail.add(x - fx * d, y - fy * d, z - fz * d);
  }
  return {
    phase: 'rise',
    t: 0,
    x,
    y,
    z,
    yaw,
    pitch,
    yawRate: 0,
    pitchRate: 0,
    speed: 3,
    weave: 0,
    hump: 0,
    dir,
    onLand: false,
    trail,
    length,
    neck: length * S.neckFraction,
    tail: length * S.tailFraction,
    bodyRadius,
    rear: 10,
    rearV: 0,
    rearTarget: 10,
    look: null,
    glow: 0,
    whipLift: 0,
    whipReach: 0,
    whipTarget: { x: 0, y: 0, z: 0 },
    flame: 0,
    flaming: false,
    frenzy: 0.4,
    stage: 0,
    seed: seed >>> 0 || 1,
    manoeuvre: null,
    rangedRadius: S.cruiseRadius,
    rangedTime: 0,
    headAllowed: [],
    coilMode: { salvo: true, flame: true, tail: true },
    coilHold: 20,
    surfaceRush: false,
    headAttack: 'salvo',
    headT: -1,
    headIdx: 0,
    headGap: 0,
    whipsLeft: 0,
    whipWait: 0,
    whipHit: false,
    riseTop: -1,
    breached: false,
    salvoTimer: 0,
    salvoT: -1,
    bolts: 0,
    flameT: -1,
    goalX: 0,
    goalZ: 0,
    coilTravel: 0,
    coilT: 0,
    coilCrits: 0,
    tailT: -1,
    tailTimer: 0,
    biteT: -1,
    biteTimer: 0,
    flameTimer: 0,
    releaseTravel: 0,
    submerged: true,
  };
}

/** Height of the head (approximate: the swim path plus the rear). */
export function serpentHeadY(s: SerpentState): number {
  return s.y + s.rear;
}

/** Whether its head is out of the water and the weak points can be aimed (eyes, throat). */
export function serpentHeadExposed(s: SerpentState, surfaceY: number): boolean {
  return serpentHeadY(s) > surfaceY + 2;
}

/** Arc of the free tail's base along the swim path (m behind the neck's base). */
export function serpentTailBaseArc(s: SerpentState): number {
  return s.length - s.tail - s.neck;
}

/** Radius of its coil around the Tower: just outside the dome. */
export function serpentCoilRadius(s: SerpentState, domeRadius: number): number {
  return domeRadius + s.bodyRadius * 0.7;
}

/** Cruise height of the swim path: the back just out of the water. */
function cruiseY(s: SerpentState, surfaceY: number): number {
  return surfaceY - s.bodyRadius * 0.3;
}

interface SwimOrder {
  gx: number;
  gz: number;
  speed: number;
  y: number;
  weave: boolean;
  /** Turn and climb rates × this (a coil turns tighter). */
  turn?: number;
}

/**
 * One step of the swim towards (gx, gz) at height `y`: the turn and climb rates change
 * smoothly (no corner in the path, so none on the body). On a bank it crawls on the ground in
 * wide S-curves; it never goes farther inland than `land.reach`. Returns the distance swum.
 */
function swim(s: SerpentState, dt: number, o: SwimOrder, input: SerpentInput): number {
  const S = ABYSS_SERPENT;
  const L = S.land;
  const isWater = input.isWater;
  // It takes to a bank only from the surface (never up through the ground from the deep)
  const crawl = !!input.groundY && s.y > input.surfaceY - s.bodyRadius * 0.8;
  const mayGo = (x: number, z: number) => (crawl ? serpentMayGo(x, z, isWater) : isWater(x, z));
  s.onLand = !isWater(s.x, s.z) && !!input.groundY;
  const weaveAmp = s.onLand ? L.weaveAmp : S.weaveAmp;
  let desired = Math.atan2(o.gx - s.x, o.gz - s.z);
  if (o.weave || s.onLand) desired += weaveAmp * Math.sin(s.weave);
  // Out of bounds ahead: the nearest heading that stays on the water (or its banks)
  const probe = 40;
  if (!mayGo(s.x + Math.sin(desired) * probe, s.z + Math.cos(desired) * probe)) {
    for (const off of [0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.7, -1.7, 2.3, -2.3, Math.PI]) {
      const a = desired + off;
      if (mayGo(s.x + Math.sin(a) * probe, s.z + Math.cos(a) * probe)) {
        desired = a;
        break;
      }
    }
  }
  const turn = o.turn ?? 1;
  const grip = clamp(s.speed / 6, 0.15, 1);
  const maxRate = S.maxYawRate * turn * grip;
  const wantRate = clamp(wrap(desired - s.yaw) * 1.1, -maxRate, maxRate);
  s.yawRate = approach(s.yawRate, wantRate, S.yawAccel * turn, dt);
  s.yaw = wrap(s.yaw + s.yawRate * dt);

  // Height: on a bank, the body rests on the ground
  let y = o.y;
  let ashore = false;
  if (input.groundY) {
    // Looks ahead for the bank: it starts climbing before it reaches it
    const ax = s.x + Math.sin(s.yaw) * 35;
    const az = s.z + Math.cos(s.yaw) * 35;
    const bankAhead = !isWater(ax, az);
    if (bankAhead || s.onLand) {
      const g = input.groundY(bankAhead ? ax : s.x, bankAhead ? az : s.z);
      if (g !== null && g + s.bodyRadius * L.lift > y) {
        y = g + s.bodyRadius * L.lift;
        ashore = true;
      }
    }
  }
  const lookAhead = ashore ? 14 : Math.max(30, s.speed * 1.8);
  const maxPitch = S.maxPitch;
  const wantPitch = clamp(Math.atan2(y - s.y, lookAhead), -maxPitch, maxPitch);
  const climb = Math.max(1, turn * 0.7, ashore ? 2 : 1);
  const pRate = S.pitchRate * climb;
  const wantPRate = clamp((wantPitch - s.pitch) * 1.6, -pRate, pRate);
  s.pitchRate = approach(s.pitchRate, wantPRate, S.pitchAccel * climb, dt);
  s.pitch = clamp(s.pitch + s.pitchRate * dt, -maxPitch, maxPitch);
  const speed = s.onLand ? Math.min(o.speed, L.speed) : o.speed;
  s.speed = approach(s.speed, speed, S.accel, dt);

  const h = s.speed * Math.cos(s.pitch) * dt;
  const dx = Math.sin(s.yaw) * h;
  const dz = Math.cos(s.yaw) * h;
  const dy = s.speed * Math.sin(s.pitch) * dt;
  let moved = 0;
  if (mayGo(s.x + dx, s.z + dz) || !mayGo(s.x, s.z)) {
    s.x += dx;
    s.z += dz;
    moved = h;
  } else {
    // Against the limit: it bends away harder (still smoothly) and loses speed
    s.yawRate = approach(s.yawRate, s.dir * maxRate * 1.6, S.yawAccel * 3, dt);
    s.speed = approach(s.speed, 4, S.accel * 2, dt);
  }
  s.y += dy;
  const wl = s.onLand ? L.weaveLength : S.weaveLength;
  s.weave += (moved * TAU) / wl;
  s.hump += (moved * TAU) / S.humpLength;
  s.trail.push(s.x, s.y, s.z);
  return Math.hypot(moved, dy);
}

/**
 * Point ahead on its circle around the Tower (`radius`, down to `minRadius` where the water is
 * narrower); turns back when there is no water ahead.
 */
function orbitTarget(s: SerpentState, radius: number, minRadius: number, isWater: IsWater, ahead = 0.4): { x: number; z: number } {
  const clear = s.bodyRadius * 2.5;
  for (let attempt = 0; attempt < 2; attempt++) {
    const b = Math.atan2(s.z, s.x) + s.dir * ahead;
    const cb = Math.cos(b);
    const sb = Math.sin(b);
    for (let r = radius; r >= minRadius; r -= 10) {
      const x = cb * r;
      const z = sb * r;
      if (isWater(x, z) && isWater(x + cb * clear, z + sb * clear) && isWater(x - cb * clear, z - sb * clear)) return { x, z };
    }
    s.dir = s.dir === 1 ? -1 : 1;
  }
  // No water ahead either way: back out to open water
  const d = Math.hypot(s.x, s.z) || 1;
  return { x: (s.x / d) * radius, z: (s.z / d) * radius };
}

/** Point of the dome facing (x, z), `up` m above the deck. */
function domePoint(x: number, z: number, input: SerpentInput, inward: number, up: number): Vec3 {
  const d = Math.hypot(x, z) || 1;
  const r = input.domeRadius * inward;
  return { x: (x / d) * r, y: input.deckY + up, z: (z / d) * r };
}

function startPhase(s: SerpentState, phase: SerpentPhase): void {
  s.phase = phase;
  s.t = 0;
  s.stage = 0;
}

/** Critically damped spring of the head's height (smooth starts and stops). */
function stepRear(s: SerpentState, dt: number): void {
  const w = ABYSS_SERPENT.rearOmega;
  const x = s.rear - s.rearTarget;
  const e = Math.exp(-w * dt);
  const tmp = (s.rearV + w * x) * dt;
  s.rearV = (s.rearV - w * tmp) * e;
  s.rear = s.rearTarget + (x + tmp) * e;
}

const _tb: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * One step of the Serpent des Abysses. `speedMult` speeds its swim (progressive attack speed);
 * its timings stay the same.
 */
export function stepSerpentBoss(s: SerpentState, dt: number, input: SerpentInput, speedMult = 1): SerpentEvents {
  const S = ABYSS_SERPENT;
  const ev = noEvents();
  if (!(dt > 0)) return ev;
  s.t += dt;
  const surface = input.surfaceY;
  const headWas = serpentHeadY(s);
  const domeLook: Vec3 = { x: 0, y: input.deckY + 24, z: 0 };
  s.flaming = false;
  let flameWant = 0;

  switch (s.phase) {
    case 'rise': {
      const R = S.rise;
      if (s.t < R.glow) {
        // Red lights grow under the surface while it comes up from the abyss
        swim(s, dt, { gx: 0, gz: 0, speed: 7 * speedMult, y: surface - R.deep * 0.4, weave: false, turn: 1.8 }, input);
        s.glow = smooth(s.t / R.glow);
        s.rearTarget = 10;
      } else if (s.riseTop < 0) {
        // Comes up: the head rises out of the water, the coils follow
        swim(s, dt, { gx: 0, gz: 0, speed: 28 * speedMult, y: surface + R.top, weave: false, turn: 1.8 }, input);
        s.rearTarget = R.rear;
        if (s.y >= surface + R.top - 3 || s.t > R.glow + 6) s.riseTop = s.t;
      } else {
        // Arcs back down into the water and gathers speed
        const target = orbitTarget(s, S.cruiseRadius, S.cruiseRadius * 0.65, input.isWater);
        swim(s, dt, { gx: target.x, gz: target.z, speed: S.cruise * speedMult, y: cruiseY(s, surface), weave: true }, input);
        s.rearTarget = S.cruiseRear;
        if (s.t >= s.riseTop + R.settle) nextManoeuvre(s, input, ev);
      }
      s.look = s.riseTop < 0 || s.t < s.riseTop + 1.5 ? domeLook : null;
      if (s.breached) s.glow = approach(s.glow, 0, 1.2, dt);
      s.frenzy = 0.6;
      break;
    }

    case 'ranged': {
      // From afar, circling: plasma, fire or both, while its head is out of the water
      const target = orbitTarget(s, s.rangedRadius, s.rangedRadius * 0.8, input.isWater);
      const attacking = s.headT >= 0;
      const y = cruiseY(s, surface) + (attacking ? 0 : S.humpAmp * Math.sin(s.hump));
      swim(s, dt, { gx: target.x, gz: target.z, speed: (attacking ? S.ranged.attackSpeed : S.cruise) * speedMult, y, weave: !attacking }, input);
      s.frenzy = attacking ? 1 : 0.6;
      flameWant = stepHead(s, dt, input, ev, 'ranged');
      if (s.t >= s.rangedTime && s.headT < 0) nextManoeuvre(s, input, ev);
      break;
    }

    case 'whip': {
      const W = S.whip;
      const T = S.tail;
      const target = orbitTarget(s, W.radius, W.minRadius, input.isWater);
      s.trail.at(s.x, s.y, s.z, serpentTailBaseArc(s), _tb);
      const reach = input.domeRadius + s.tail * 0.8;
      const inReach = Math.hypot(_tb.x, _tb.z) <= reach;
      // Full speed until its tail can reach the dome, then it slows to lash it
      const speed = (s.tailT >= 0 || inReach ? W.slow : S.cruise) * speedMult;
      swim(s, dt, { gx: target.x, gz: target.z, speed, y: cruiseY(s, surface), weave: s.tailT < 0 }, input);
      s.rearTarget = S.cruiseRear + 8;
      s.look = domeLook;
      s.frenzy = 0.9;
      if (s.tailT < 0) {
        s.whipWait = Math.max(0, s.whipWait - dt);
        if (s.whipWait <= 0 && (inReach || s.t >= W.maxWait)) {
          s.tailT = 0;
          s.whipHit = Math.hypot(_tb.x, _tb.z) <= input.domeRadius + s.tail * 0.95;
          const p = domePoint(_tb.x, _tb.z, input, 0.72, input.domeRadius * 0.5);
          s.whipTarget.x = p.x;
          s.whipTarget.y = p.y;
          s.whipTarget.z = p.z;
          ev.whipStart = true;
        }
      } else {
        const prev = s.tailT;
        s.tailT += dt;
        const impact = T.windup + T.strike;
        if (prev < impact && s.tailT >= impact) {
          ev.tailImpact = { x: s.whipTarget.x, y: s.whipTarget.y, z: s.whipTarget.z, hit: s.whipHit };
        }
        if (s.tailT >= impact + T.recover) {
          s.tailT = -1;
          s.whipsLeft -= 1;
          s.whipWait = W.gap;
          if (s.whipsLeft <= 0) nextManoeuvre(s, input, ev);
        }
      }
      break;
    }

    case 'charge': {
      const C = S.charge;
      const depth = s.surfaceRush ? cruiseY(s, surface) : surface - C.depth;
      s.rearTarget = s.surfaceRush ? C.rushRear : C.rear;
      s.look = s.surfaceRush ? domeLook : null;
      s.frenzy = 0.9;
      if (s.stage === 0) {
        // Run-up out to sea (under the surface for a charge)
        swim(s, dt, { gx: s.goalX, gz: s.goalZ, speed: S.cruise * speedMult, y: depth, weave: true }, input);
        if (Math.hypot(s.goalX - s.x, s.goalZ - s.z) < 60 || s.t >= C.maxRunUp) {
          s.stage = 1;
          s.t = 0;
        }
      } else {
        // Rush at the Ponton, head under the water: only the bow wave and the red lights show
        const speed = s.surfaceRush ? C.rushSpeed : C.speed;
        swim(s, dt, { gx: 0, gz: 0, speed: speed * speedMult, y: depth, weave: false, turn: 1.6 }, input);
        const reach = input.domeRadius + s.bodyRadius + 12;
        if (Math.hypot(s.x, s.z) <= reach || s.t >= C.maxRush) {
          if (Math.hypot(s.x, s.z) <= reach + 20) ev.ram = domePoint(s.x, s.z, input, 0.95, -4);
          beginCoil(s, ev);
        }
      }
      break;
    }

    case 'coil': {
      const C = S.coil;
      const rc = serpentCoilRadius(s, input.domeRadius);
      const wrapLen = s.length - s.neck - s.tail * 0.9;
      const wrapped = s.coilTravel >= wrapLen;
      const onRing = Math.abs(Math.hypot(s.x, s.z) - rc) < 12;
      const target = orbitTarget(s, rc, rc, () => true, 0.5);
      const climb = surface + C.rise * Math.min(1, s.coilTravel / wrapLen);
      const moved = swim(s, dt, { gx: target.x, gz: target.z, speed: wrapped ? 0 : C.speed * speedMult, y: climb, weave: false, turn: 3 }, input);
      if (onRing) s.coilTravel += moved;
      s.look = { x: 0, y: input.deckY + 30, z: 0 };
      s.rearTarget = C.rear * 0.8;
      s.frenzy = 1;
      if (wrapped) {
        if (s.coilT === 0) ev.coilStart = true;
        s.coilT += dt;
        s.coilCrits += input.crits;
        ev.coilDamage = C.dps * dt;
        if (s.coilT === dt) ev.coilMode = { ...s.coilMode };
        flameWant = stepCoilAttacks(s, dt, input, ev);
      }
      const broken = s.coilCrits >= C.breakCrits;
      if (wrapped && (broken || s.coilT >= s.coilHold)) {
        ev.release = { broken };
        startPhase(s, 'release');
        const away = Math.atan2(s.z, s.x) + s.dir * 0.6;
        const spot =
          serpentWaterSpotAny(away, [S.release.distance, S.release.distance * 0.8, S.release.distance * 0.6], s.bodyRadius * 2.5, input.isWater) ??
          { x: Math.cos(away) * S.release.distance, z: Math.sin(away) * S.release.distance };
        s.goalX = spot.x;
        s.goalZ = spot.z;
        s.releaseTravel = 0;
        s.headT = -1;
        s.tailT = -1;
        flameWant = 0;
        s.flaming = false;
      }
      break;
    }

    case 'release': {
      const L = S.release;
      const y = s.releaseTravel < 50 ? s.y : surface - L.depth;
      s.releaseTravel += swim(s, dt, { gx: s.goalX, gz: s.goalZ, speed: L.speed * speedMult, y, weave: true }, input);
      s.rearTarget = 16;
      s.look = null;
      s.frenzy = 0.5;
      const near = Math.hypot(s.goalX - s.x, s.goalZ - s.z) < 40;
      if ((s.releaseTravel >= s.length + 30 && (near || s.y < surface - L.depth * 0.6)) || s.t > 30) {
        // Rises again from where it went under, and starts over
        startPhase(s, 'rise');
        s.riseTop = -1;
        s.breached = false;
        s.glow = 0;
      }
      break;
    }

    case 'drag': {
      // It won: wrapped round the Tower, it dives with it into the abyss
      const D = S.drag;
      const rc = serpentCoilRadius(s, input.domeRadius);
      const target = orbitTarget(s, rc, rc, () => true, 0.5);
      swim(s, dt, { gx: target.x, gz: target.z, speed: 24, y: surface - D.depth, weave: false, turn: 3 }, input);
      s.rearTarget = 40;
      s.look = { x: 0, y: input.deckY, z: 0 };
      s.frenzy = 1;
      break;
    }
  }

  // Tail pose: lifted, thrown onto the dome, dropped back
  if (s.tailT >= 0) {
    const T = S.tail;
    const t = s.tailT;
    if (t < T.windup) {
      s.whipLift = smooth(t / T.windup);
      s.whipReach = 0;
    } else if (t < T.windup + T.strike) {
      s.whipLift = 1;
      s.whipReach = smooth((t - T.windup) / T.strike);
    } else {
      s.whipLift = 1 - smooth((t - T.windup - T.strike) / T.recover);
      s.whipReach = 1;
    }
  } else {
    s.whipLift = approach(s.whipLift, 0, 1.5, dt);
  }
  s.flame = approach(s.flame, flameWant, flameWant > s.flame ? 4 : 2.5, dt);

  stepRear(s, dt);
  const deep = serpentHeadY(s) < surface - 3;
  if (s.phase === 'charge' || s.phase === 'release' || s.phase === 'drag') {
    // Red lights under the water while it swims deep (the player can follow it)
    s.glow = approach(s.glow, deep ? 0.85 : 0, 1.5, dt);
  } else if (s.phase !== 'rise') {
    s.glow = approach(s.glow, 0, 1.2, dt);
  }

  // The head breaks the surface / goes under
  const headNow = serpentHeadY(s);
  const hx = s.x + Math.sin(s.yaw) * 14;
  const hz = s.z + Math.cos(s.yaw) * 14;
  if (headWas < surface + 1 && headNow >= surface + 1 && !s.onLand) {
    ev.breach = { x: hx, y: surface, z: hz };
    s.breached = true;
    s.submerged = false;
  } else if (headWas >= surface - 1 && headNow < surface - 1) {
    ev.submerge = { x: hx, y: surface, z: hz };
    s.submerged = true;
  }
  return ev;
}

/** Uniform in [0, 1) from the serpent's own generator (mulberry32). */
function rand(s: SerpentState): number {
  s.seed = (s.seed + 0x6d2b79f5) >>> 0;
  let t = s.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function between(s: SerpentState, range: readonly [number, number]): number {
  return range[0] + (range[1] - range[0]) * rand(s);
}

function pickWeighted<T>(s: SerpentState, items: readonly T[], weight: (item: T) => number): T {
  let total = 0;
  for (const it of items) total += weight(it);
  let r = rand(s) * total;
  for (const it of items) {
    r -= weight(it);
    if (r <= 0) return it;
  }
  return items[items.length - 1]!;
}

/** Draws its next manoeuvre (never the one it just did) and starts it. */
function nextManoeuvre(s: SerpentState, input: SerpentInput, ev: SerpentEvents): void {
  const S = ABYSS_SERPENT;
  const all = Object.keys(S.manoeuvres) as SerpentManoeuvre[];
  const choices = all.filter((m) => m !== s.manoeuvre);
  const m = pickWeighted(s, choices, (k) => S.manoeuvres[k]);
  s.manoeuvre = m;
  ev.manoeuvre = m;
  s.headT = -1;
  s.headGap = between(s, S.headGap);
  if (m === 'ranged-plasma' || m === 'ranged-flame' || m === 'ranged-mix') {
    startPhase(s, 'ranged');
    const fire = m !== 'ranged-plasma';
    s.rangedRadius = between(s, fire ? S.ranged.flameRadius : S.ranged.plasmaRadius);
    s.rangedTime = between(s, S.ranged.seconds);
    s.headAllowed = m === 'ranged-plasma' ? ['salvo'] : m === 'ranged-flame' ? ['flame'] : ['salvo', 'flame'];
  } else if (m === 'whip') {
    startPhase(s, 'whip');
    s.whipsLeft = Math.round(between(s, S.whip.count));
    s.whipWait = 0;
    s.tailT = -1;
  } else {
    s.surfaceRush = m === 'rush';
    beginCharge(s, input, ev);
  }
}

/**
 * Its head: draws its next attack among those allowed (`s.headAllowed`), runs it, pauses a random
 * while, and so on. Plasma and fire only with the head out of the water, fire only where the jet
 * reaches the dome. Coiled above the dome (`coil`) or swimming round it (`ranged`). Returns the
 * flame wanted (0..1).
 */
function stepHead(s: SerpentState, dt: number, input: SerpentInput, ev: SerpentEvents, where: 'coil' | 'ranged'): number {
  const S = ABYSS_SERPENT;
  const C = S.coil;
  const V = S.salvo;
  const F = S.flame;
  const coiled = where === 'coil';
  const baseRear = coiled ? C.rear : S.cruiseRear + 12;
  const watch: Vec3 = coiled ? { x: 0, y: input.deckY + 30, z: 0 } : { x: 0, y: input.deckY + 24, z: 0 };
  s.rearTarget = baseRear;
  s.look = watch;
  if (s.headAllowed.length === 0) return 0;
  const headOut = serpentHeadY(s) > input.surfaceY + 8;
  // The jet reaches the dome from here (the mouth is about a neck ahead of the swim path)
  const fireReach = Math.hypot(s.x, s.z) - input.domeRadius - s.neck * 0.5 <= F.reach;
  if (s.headT < 0) {
    s.headGap -= dt;
    if (s.headGap > 0) return 0;
    let options = s.headAllowed.filter((a) => (a === 'flame' ? fireReach : true));
    if (!headOut) options = options.filter((a) => a === 'bite' && coiled);
    if (options.length === 0) {
      s.headGap = 0.3;
      return 0;
    }
    // Rarely the same attack twice in a row when it has a choice
    let a = options[Math.floor(rand(s) * options.length)]!;
    if (options.length > 1 && a === s.headAttack && rand(s) < 0.7) {
      const others = options.filter((o) => o !== a);
      a = others[Math.floor(rand(s) * others.length)]!;
    }
    s.headAttack = a;
    s.headT = 0;
    s.bolts = 0;
    if (a === 'salvo') ev.salvoStart = true;
    if (a === 'flame') ev.flameStart = true;
  }
  const prev = s.headT;
  s.headT += dt;
  const t = s.headT;
  let flame = 0;
  let end = 0;
  const b = Math.atan2(s.z, s.x);
  if (s.headAttack === 'salvo') {
    // Rears up and spits plasma at the dome
    s.rearTarget = baseRear + 10;
    s.look = coiled ? { x: 0, y: input.deckY + 8, z: 0 } : watch;
    if (s.bolts < V.bolts && t >= V.aim + s.bolts * V.gap) {
      s.bolts += 1;
      ev.bolt = true;
    }
    end = V.end;
  } else if (s.headAttack === 'bite') {
    const lunge = Math.sin((Math.PI * Math.min(t, C.bite)) / C.bite);
    s.rearTarget = baseRear - 18 * lunge;
    s.look = { x: 0, y: input.deckY + 30 - 14 * lunge, z: 0 };
    if (prev < C.bite * 0.5 && t >= C.bite * 0.5) ev.bite = domePoint(s.x, s.z, input, 0.35, input.domeRadius * 0.85);
    end = C.bite;
  } else {
    // Like a dragon: rears back and draws in, then thrusts and sweeps the dome with fire
    if (t < F.windup) {
      s.rearTarget = baseRear + 14 * smooth(t / F.windup);
      s.look = { x: Math.cos(b) * input.domeRadius, y: input.deckY + 55, z: Math.sin(b) * input.domeRadius };
    } else if (t < F.windup + F.burn) {
      const u = t - F.windup;
      const sweep = coiled ? F.sweep : F.farSweep;
      const a = b + sweep * Math.sin((TAU * u) / F.sweepPeriod);
      const r = input.domeRadius * (coiled ? 0.55 : 0.5);
      s.look = { x: Math.cos(a) * r, y: input.deckY + (coiled ? 12 : 16) + 8 * Math.sin(u * 3.3), z: Math.sin(a) * r };
      // Thrusts with each gout of fire
      s.rearTarget = baseRear + 6 - 10 * Math.abs(Math.sin(u * 2.1));
      flame = 0.8 + 0.2 * Math.sin(u * 9);
      s.flaming = headOut;
      if (!headOut) flame = 0;
    }
    end = F.windup + F.burn + F.cool;
  }
  if (t >= end) {
    s.headT = -1;
    s.headGap = between(s, S.headGap);
  }
  return flame;
}

/**
 * Wrapped round the Tower, as its drawn mode says: its tail lashes the dome on its own random
 * clock, while its head, reared above the dome, attacks in turn. Returns the flame wanted (0..1).
 */
function stepCoilAttacks(s: SerpentState, dt: number, input: SerpentInput, ev: SerpentEvents): number {
  const C = ABYSS_SERPENT.coil;
  const T = ABYSS_SERPENT.tail;
  if (s.coilMode.tail) {
    if (s.tailT >= 0) {
      const prev = s.tailT;
      s.tailT += dt;
      const impact = T.windup + T.strike;
      if (prev < impact && s.tailT >= impact) ev.tailImpact = { x: s.whipTarget.x, y: s.whipTarget.y, z: s.whipTarget.z, hit: true };
      if (s.tailT >= T.windup + T.strike + T.recover) s.tailT = -1;
    } else {
      s.tailTimer -= dt;
      if (s.tailTimer <= 0) {
        s.tailTimer = between(s, C.tailEvery);
        s.tailT = 0;
        s.trail.at(s.x, s.y, s.z, serpentTailBaseArc(s), _tb);
        const p = domePoint(_tb.x, _tb.z, input, 0.7, input.domeRadius * 0.55);
        s.whipTarget.x = p.x;
        s.whipTarget.y = p.y;
        s.whipTarget.z = p.z;
      }
    }
  }
  return stepHead(s, dt, input, ev, 'coil');
}

function beginCharge(s: SerpentState, input: SerpentInput, ev: SerpentEvents): void {
  const C = ABYSS_SERPENT.charge;
  startPhase(s, 'charge');
  ev.chargeStart = true;
  s.flaming = false;
  const b = Math.atan2(s.z, s.x) + s.dir * 0.5;
  const spot =
    serpentArrivalSpot(b, [C.runUp, C.runUp * 0.8, C.runUp * 0.6], s.bodyRadius * 4, input.isWater) ??
    serpentWaterSpotAny(b, [C.runUp, C.runUp * 0.7], s.bodyRadius * 2, input.isWater) ??
    { x: Math.cos(b) * C.runUp, z: Math.sin(b) * C.runUp };
  s.goalX = spot.x;
  s.goalZ = spot.z;
}

function beginCoil(s: SerpentState, ev: SerpentEvents): void {
  const C = ABYSS_SERPENT.coil;
  startPhase(s, 'coil');
  s.coilTravel = 0;
  s.coilT = 0;
  s.coilCrits = 0;
  // What it will do once wrapped: shoot, lash, burn, two or three of them (and bite with all)
  const mode = pickWeighted(s, C.modes, (m) => m.weight);
  s.coilMode = { salvo: mode.salvo, flame: mode.flame, tail: mode.tail };
  const head: SerpentHeadAttack[] = [];
  if (mode.salvo) head.push('salvo');
  if (mode.flame) head.push('flame');
  if (mode.salvo && mode.flame && mode.tail) head.push('bite');
  s.headAllowed = head;
  s.coilHold = between(s, C.hold);
  s.tailT = -1;
  s.tailTimer = between(s, [0.6, 1.6]);
  s.headT = -1;
  s.headGap = between(s, [0.6, 1.4]);
  void ev;
}

/**
 * It won (the Tower falls while it lives): it wraps the Tower and dives with it. The engine
 * sinks the Tower meanwhile (`serpentDragDepth`).
 */
export function startSerpentDrag(s: SerpentState): void {
  startPhase(s, 'drag');
  s.tailT = -1;
  s.biteT = -1;
  s.salvoT = -1;
  s.flaming = false;
}

/** How deep the Tower has been dragged `t` s after the serpent won (m, eased in). */
export function serpentDragDepth(t: number, towerHeight: number): number {
  const D = ABYSS_SERPENT.drag;
  const k = clamp(t / D.seconds, 0, 1);
  return (towerHeight + 40) * k * k * (1.6 - 0.6 * k);
}
