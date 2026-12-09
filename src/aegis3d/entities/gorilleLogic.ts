/**
 * Pure timing curves of the Gorille Titan (Africa boss), free of three.js so the game rules
 * and the Tripo model share them and they can be unit-tested.
 *
 * A hyperactive mechanical silverback: it never walks, it bounds; it hammers turrets with
 * both fists, sweeps them with its backhand, kicks them, blows them off with its breath, beats
 * its chest, gallops on all fours across the arena, chases the drone at a run, leaps to catch
 * it, boxes it when it comes close, and at the Tower leaps onto the dome to crush it with its
 * rump. Which one comes next is drawn at random among those physically possible (bossRules).
 *
 * Every action is a fixed timeline at speed 1 (seconds; the boxing combo's length varies); the
 * engine advances it faster while the boss is enraged (after a chest beat) and in phase 2.
 */

export type GorilleAction =
  | 'leap'
  | 'hammer'
  | 'kick'
  | 'swipe'
  | 'breath'
  | 'chest'
  | 'butt'
  | 'gallop'
  | 'chase'
  | 'grab'
  | 'box';

/** Every action of the catalogue, in a fixed order (tests, docs). */
export const GORILLE_ACTIONS: readonly GorilleAction[] = [
  'leap',
  'hammer',
  'kick',
  'swipe',
  'breath',
  'chest',
  'butt',
  'gallop',
  'chase',
  'grab',
  'box',
];

/** Bound: crouch, flight, landing squash. */
export const LEAP = { crouch: 0.28, air: 0.85, land: 0.27 } as const;
/** Double-fist hammer blow: both arms up, slam, recover. */
export const HAMMER = { raise: 0.42, slam: 0.16, recover: 0.5 } as const;
/** Front kick (« savate »): chamber the knee, snap the foot out, recover. */
export const KICK = { chamber: 0.26, snap: 0.14, recover: 0.42 } as const;
/** Breath blast: inhale (chest swells), blow, recover. */
export const BREATH = { inhale: 0.6, blow: 1.7, recover: 0.45 } as const;
/** Chest beating: rear up, drum, settle. */
export const CHEST = { rise: 0.3, drum: 1.3, settle: 0.3, beats: 6 } as const;
/** Rump slam on the dome: crouch, jump onto it, sit and bounce, hop back off, settle. */
export const BUTT = { crouch: 0.45, air: 1.0, sit: 0.75, hop: 0.7, settle: 0.3 } as const;
/** Backhand sweep: arm cocked out to the side, swept across the front at ground level. */
export const SWIPE = { windup: 0.35, sweep: 0.24, recover: 0.45 } as const;
/** Gallop on all fours across the arena: drops onto its knuckles, runs, rears back up. */
export const GALLOP = { drop: 0.3, run: 3.6, stop: 0.45 } as const;
/** Gallop strides per second (knuckles and feet, rotary gallop). */
export const GALLOP_STRIDE_HZ = 2.4;
/** Chase after the drone, on all fours: drops, runs at it, rears up. */
export const CHASE = { drop: 0.25, run: 2.6, stop: 0.4 } as const;
/** Jump to catch the drone overhead: crouch, flight arms up, landing. */
export const GRAB = { crouch: 0.3, air: 1.0, land: 0.3 } as const;
/**
 * Boxing on the drone (« pugilat »): guard up, a combo of 3 to 6 blows drawn at random
 * (`randomBoxCombo`), bobbing and weaving all along, then back down.
 */
export const BOX = { guard: 0.3, strike: 0.34, recover: 0.35 } as const;
export const BOX_MIN_BLOWS = 3;
export const BOX_MAX_BLOWS = 6;
export type BoxBlow = 'jab' | 'cross' | 'hook' | 'uppercut';
export interface BoxStep {
  blow: BoxBlow;
  side: 'L' | 'R';
}

/**
 * A boxing combo that a boxer can physically throw (lead hand = left): the jab is always the
 * lead left, the cross always the rear right and only after a lead blow; hooks and uppercuts on
 * either side; never three blows in a row with the same fist, never two uppercuts in a row;
 * it ends on a power blow (cross, hook or uppercut).
 */
export function randomBoxCombo(rand: () => number): BoxStep[] {
  const n = BOX_MIN_BLOWS + Math.floor(rand() * (BOX_MAX_BLOWS - BOX_MIN_BLOWS + 1));
  const out: BoxStep[] = [];
  for (let i = 0; i < n; i++) {
    const last = out[i - 1];
    const twoSame = i >= 2 && out[i - 1]!.side === out[i - 2]!.side ? out[i - 1]!.side : null;
    const options: BoxStep[] = [];
    const push = (s: BoxStep) => {
      if (twoSame && s.side === twoSame) return;
      if (last?.blow === 'uppercut' && s.blow === 'uppercut') return;
      if (i === n - 1 && s.blow === 'jab') return;
      options.push(s);
    };
    push({ blow: 'jab', side: 'L' });
    if (last && last.side === 'L') push({ blow: 'cross', side: 'R' });
    push({ blow: 'hook', side: 'L' });
    push({ blow: 'hook', side: 'R' });
    if (i > 0) {
      push({ blow: 'uppercut', side: 'L' });
      push({ blow: 'uppercut', side: 'R' });
    }
    // Opening: mostly a jab
    const pick = i === 0 && rand() < 0.6 ? options[0]! : options[Math.floor(rand() * options.length)]!;
    out.push(pick);
  }
  return out;
}

export function boxDuration(blows: number): number {
  return BOX.guard + blows * BOX.strike + BOX.recover;
}

export const ACTION_DURATION: Readonly<Record<Exclude<GorilleAction, 'box'>, number>> = {
  leap: LEAP.crouch + LEAP.air + LEAP.land,
  hammer: HAMMER.raise + HAMMER.slam + HAMMER.recover,
  kick: KICK.chamber + KICK.snap + KICK.recover,
  breath: BREATH.inhale + BREATH.blow + BREATH.recover,
  chest: CHEST.rise + CHEST.drum + CHEST.settle,
  butt: BUTT.crouch + BUTT.air + BUTT.sit + BUTT.hop + BUTT.settle,
  swipe: SWIPE.windup + SWIPE.sweep + SWIPE.recover,
  gallop: GALLOP.drop + GALLOP.run + GALLOP.stop,
  chase: CHASE.drop + CHASE.run + CHASE.stop,
  grab: GRAB.crouch + GRAB.air + GRAB.land,
};

/** Duration (s) of an action; the boxing combo's depends on its number of blows. */
export function actionDuration(action: GorilleAction, boxBlows = BOX_MAX_BLOWS): number {
  return action === 'box' ? boxDuration(boxBlows) : ACTION_DURATION[action];
}

/** Moment of the blow (s): landing, fists on the ground, foot out, rump on the dome. */
export const LEAP_LAND_T = LEAP.crouch + LEAP.air;
export const HAMMER_IMPACT_T = HAMMER.raise + HAMMER.slam;
export const KICK_IMPACT_T = KICK.chamber + KICK.snap;
export const BUTT_IMPACT_T = BUTT.crouch + BUTT.air;
/** The sweeping hand crosses the front (the turrets in the arc are hit). */
export const SWIPE_IMPACT_T = SWIPE.windup + SWIPE.sweep * 0.5;
export const BUTT_HOP_T = BUTT.crouch + BUTT.air + BUTT.sit;
export const BREATH_BLOW_START = BREATH.inhale;
export const BREATH_BLOW_END = BREATH.inhale + BREATH.blow;
export const GRAB_LAND_T = GRAB.crouch + GRAB.air;

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const smooth = (x: number): number => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/** Times (s) of the chest blows, alternating hands (right first). */
export function chestBeatTimes(): number[] {
  const out: number[] = [];
  for (let i = 0; i < CHEST.beats; i++) out.push(CHEST.rise + ((i + 0.5) / CHEST.beats) * CHEST.drum);
  return out;
}

/**
 * Bound curves at time t: `crouch` 0..1 (gathering, then landing squash), `progress` 0..1 of
 * the flight (ground track), `arc` 0..1 height of the parabola, `airborne` while flying.
 */
export function leapCurves(t: number): { crouch: number; progress: number; arc: number; airborne: boolean } {
  if (t < 0 || t >= ACTION_DURATION.leap) return { crouch: 0, progress: t < 0 ? 0 : 1, arc: 0, airborne: false };
  if (t < LEAP.crouch) return { crouch: smooth(t / LEAP.crouch), progress: 0, arc: 0, airborne: false };
  if (t < LEAP_LAND_T) {
    const p = (t - LEAP.crouch) / LEAP.air;
    return { crouch: Math.max(0, 1 - p * 5), progress: p, arc: 4 * p * (1 - p), airborne: true };
  }
  const l = (t - LEAP_LAND_T) / LEAP.land;
  return { crouch: Math.sin(clamp01(l) * Math.PI) * 0.9, progress: 1, arc: 0, airborne: false };
}

/** Hammer curves: `raise` 0..1 (both fists above the head), `slam` 0..1 (down to the ground). */
export function hammerCurves(t: number): { raise: number; slam: number; weight: number } {
  if (t < 0 || t >= ACTION_DURATION.hammer) return { raise: 0, slam: 0, weight: 0 };
  if (t < HAMMER.raise) {
    const k = smooth(t / HAMMER.raise);
    return { raise: k, slam: 0, weight: k };
  }
  if (t < HAMMER_IMPACT_T) {
    const s = (t - HAMMER.raise) / HAMMER.slam;
    return { raise: 1 - s, slam: s * s, weight: 1 };
  }
  const r = smooth((t - HAMMER_IMPACT_T) / HAMMER.recover);
  return { raise: 0, slam: 1 - r * 0.3, weight: 1 - r };
}

/** Kick curves: `chamber` 0..1 (knee up), `extend` 0..1 (foot out), `weight` blend. */
export function kickCurves(t: number): { chamber: number; extend: number; weight: number } {
  if (t < 0 || t >= ACTION_DURATION.kick) return { chamber: 0, extend: 0, weight: 0 };
  if (t < KICK.chamber) {
    const k = smooth(t / KICK.chamber);
    return { chamber: k, extend: 0, weight: k };
  }
  if (t < KICK_IMPACT_T) {
    const s = (t - KICK.chamber) / KICK.snap;
    return { chamber: 1, extend: s * (2 - s), weight: 1 };
  }
  const r = smooth((t - KICK_IMPACT_T) / KICK.recover);
  return { chamber: 1 - r, extend: 1 - r, weight: 1 - r };
}

/** Breath curves: `inhale` 0..1 (rears back, chest swells), `blow` 0..1 (blast strength). */
export function breathCurves(t: number): { inhale: number; blow: number } {
  if (t < 0 || t >= ACTION_DURATION.breath) return { inhale: 0, blow: 0 };
  if (t < BREATH_BLOW_START) return { inhale: smooth(t / BREATH.inhale), blow: 0 };
  if (t < BREATH_BLOW_END) {
    const b = (t - BREATH_BLOW_START) / BREATH.blow;
    // Hits full strength at once, gusts, then tails off
    return { inhale: 1 - smooth(b * 4), blow: Math.min(1, b * 8) * (1 - 0.35 * b) * (0.88 + 0.12 * Math.sin(b * 40)) };
  }
  const r = smooth((t - BREATH_BLOW_END) / BREATH.recover);
  return { inhale: 0, blow: (1 - r) * 0.2 };
}

/**
 * Chest curves: `upright` 0..1 (rears up on its legs), `beat` 0..1 of the current blow
 * (1 = fist on the chest), `side` of the drumming hand.
 */
export function chestCurves(t: number): { upright: number; beat: number; side: 'L' | 'R' } {
  if (t < 0 || t >= ACTION_DURATION.chest) return { upright: 0, beat: 0, side: 'R' };
  const end = CHEST.rise + CHEST.drum;
  const upright = t < CHEST.rise ? smooth(t / CHEST.rise) : t < end ? 1 : 1 - smooth((t - end) / CHEST.settle);
  if (t < CHEST.rise || t >= end) return { upright, beat: 0, side: 'R' };
  const per = CHEST.drum / CHEST.beats;
  const i = Math.floor((t - CHEST.rise) / per);
  const f = ((t - CHEST.rise) % per) / per;
  return { upright, beat: Math.sin(f * Math.PI), side: i % 2 === 0 ? 'R' : 'L' };
}

/**
 * Rump slam curves: `crouch` 0..1, `progress` 0..1 of the jump onto the dome, `arc` 0..1
 * height of the jump, `seated` 0..1 (sitting pose), `squash` 0..1 at impact, `back` 0..1
 * of the hop back down to the ground.
 */
export function buttCurves(t: number): {
  crouch: number;
  progress: number;
  arc: number;
  seated: number;
  squash: number;
  back: number;
  backArc: number;
} {
  const none = { crouch: 0, progress: 0, arc: 0, seated: 0, squash: 0, back: 0, backArc: 0 };
  if (t < 0 || t >= ACTION_DURATION.butt) return none;
  if (t < BUTT.crouch) return { ...none, crouch: smooth(t / BUTT.crouch) };
  if (t < BUTT_IMPACT_T) {
    const p = (t - BUTT.crouch) / BUTT.air;
    // Higher than it is far: up over the dome, then straight down on it
    return { ...none, crouch: Math.max(0, 1 - p * 4), progress: smooth(p), arc: Math.sin(p * Math.PI), seated: smooth((p - 0.35) / 0.5) };
  }
  if (t < BUTT_HOP_T) {
    const s = (t - BUTT_IMPACT_T) / BUTT.sit;
    // Impact squash, then a smaller bounce on the dome
    return { ...none, progress: 1, seated: 1, squash: Math.max(0, 1 - s * 3), arc: 0.18 * Math.max(0, Math.sin(((s - 0.3) / 0.55) * Math.PI)) };
  }
  const h = t - BUTT_HOP_T;
  if (h < BUTT.hop) {
    const b = h / BUTT.hop;
    return { ...none, progress: 1, seated: 1 - smooth(b * 1.6), back: smooth(b), backArc: Math.sin(b * Math.PI) };
  }
  const st = (h - BUTT.hop) / BUTT.settle;
  return { ...none, progress: 1, back: 1, crouch: Math.sin(clamp01(st) * Math.PI) * 0.7 };
}

/**
 * Backhand curves: `cock` 0..1 (arm out and back on its side), `sweep` 0..1 of the arc across
 * the front, `weight` blend.
 */
export function swipeCurves(t: number): { cock: number; sweep: number; weight: number } {
  if (t < 0 || t >= ACTION_DURATION.swipe) return { cock: 0, sweep: 0, weight: 0 };
  if (t < SWIPE.windup) {
    const k = smooth(t / SWIPE.windup);
    return { cock: k, sweep: 0, weight: k };
  }
  if (t < SWIPE.windup + SWIPE.sweep) {
    const s = (t - SWIPE.windup) / SWIPE.sweep;
    return { cock: 1 - s, sweep: s * s * (3 - 2 * s), weight: 1 };
  }
  const r = smooth((t - SWIPE.windup - SWIPE.sweep) / SWIPE.recover);
  return { cock: 0, sweep: 1, weight: 1 - r };
}

/**
 * Gallop curves: `fours` 0..1 (down on its knuckles), `progress` 0..1 along the run (eased in
 * and out), `stride` phase 0..1 of the gait.
 */
export function gallopCurves(t: number): { fours: number; progress: number; stride: number } {
  if (t < 0 || t >= ACTION_DURATION.gallop) return { fours: 0, progress: t < 0 ? 0 : 1, stride: 0 };
  const stride = (Math.max(0, t - GALLOP.drop * 0.5) * GALLOP_STRIDE_HZ) % 1;
  if (t < GALLOP.drop) return { fours: smooth(t / GALLOP.drop), progress: 0, stride };
  if (t < GALLOP.drop + GALLOP.run) {
    const u = (t - GALLOP.drop) / GALLOP.run;
    // Accelerates over the first 15 %, brakes over the last 15 %, constant speed between
    const a = 0.15;
    const v = 1 / (1 - a);
    const p = u < a ? (v * u * u) / (2 * a) : u > 1 - a ? 1 - (v * (1 - u) * (1 - u)) / (2 * a) : v * (u - a / 2);
    return { fours: 1, progress: Math.min(1, Math.max(0, p)), stride };
  }
  const st = (t - GALLOP.drop - GALLOP.run) / GALLOP.stop;
  return { fours: 1 - smooth(st), progress: 1, stride };
}

/**
 * Boxing curves: `guard` 0..1 (fists up), the current blow (index in the combo, −1 outside),
 * its `extend` 0..1 (fist out and back), `lethal` while the fist is out, `bob` −1..1 (weave).
 */
export function boxCurves(
  t: number,
  blows: number
): {
  guard: number;
  blow: number;
  extend: number;
  lethal: boolean;
  bob: number;
} {
  const total = boxDuration(blows);
  if (t < 0 || t >= total) return { guard: 0, blow: -1, extend: 0, lethal: false, bob: 0 };
  const end = BOX.guard + blows * BOX.strike;
  const guard = t < BOX.guard ? smooth(t / BOX.guard) : t < end ? 1 : 1 - smooth((t - end) / BOX.recover);
  // Bobs and weaves all along (head off the line between the blows)
  const bob = Math.sin(t * 9.5) * guard;
  if (t < BOX.guard || t >= end) return { guard, blow: -1, extend: 0, lethal: false, bob };
  const blow = Math.floor((t - BOX.guard) / BOX.strike);
  const f = (t - BOX.guard - blow * BOX.strike) / BOX.strike;
  // Snaps out over the first 45 %, comes back to the guard
  const extend = f < 0.45 ? Math.sin((f / 0.45) * Math.PI * 0.5) : 1 - smooth((f - 0.45) / 0.55);
  return { guard, blow, extend, lethal: f > 0.25 && f < 0.6, bob };
}

/**
 * Chase curves: `fours` 0..1 (down on its knuckles), `speed` 0..1 of its running speed,
 * `stride` phase 0..1 of the gait (same gallop as across the arena).
 */
export function chaseCurves(t: number): { fours: number; speed: number; stride: number } {
  const total = ACTION_DURATION.chase;
  if (t < 0 || t >= total) return { fours: 0, speed: 0, stride: 0 };
  const stride = (Math.max(0, t - CHASE.drop * 0.5) * GALLOP_STRIDE_HZ) % 1;
  if (t < CHASE.drop) return { fours: smooth(t / CHASE.drop), speed: 0, stride };
  if (t < CHASE.drop + CHASE.run) {
    const u = t - CHASE.drop;
    return { fours: 1, speed: Math.min(1, u / 0.4), stride };
  }
  const st = (t - CHASE.drop - CHASE.run) / CHASE.stop;
  return { fours: 1 - smooth(st), speed: Math.max(0, 1 - st * 2), stride };
}

/**
 * Catch-jump curves: `crouch` 0..1, `progress` 0..1 of the flight, `arc` 0..1 height,
 * `reach` 0..1 (both arms stretched up at the drone), `lethal` around the top of the jump.
 */
export function grabCurves(t: number): { crouch: number; progress: number; arc: number; reach: number; lethal: boolean } {
  if (t < 0 || t >= ACTION_DURATION.grab) return { crouch: 0, progress: t < 0 ? 0 : 1, arc: 0, reach: 0, lethal: false };
  if (t < GRAB.crouch) return { crouch: smooth(t / GRAB.crouch), progress: 0, arc: 0, reach: 0, lethal: false };
  if (t < GRAB_LAND_T) {
    const p = (t - GRAB.crouch) / GRAB.air;
    return {
      crouch: Math.max(0, 1 - p * 5),
      progress: p,
      arc: 4 * p * (1 - p),
      reach: Math.sin(Math.min(1, p * 1.6) * Math.PI * 0.5) * (p > 0.8 ? 1 - (p - 0.8) * 5 : 1),
      lethal: p > 0.35 && p < 0.65,
    };
  }
  const l = (t - GRAB_LAND_T) / GRAB.land;
  return { crouch: Math.sin(clamp01(l) * Math.PI) * 0.8, progress: 1, arc: 0, reach: 0, lethal: false };
}

/**
 * Victory celebrations once the Tower has fallen (CEO, 2026-12-02), before the defeat screen:
 * - `chest3`: rears up and beats its chest three huge blows, roaring;
 * - `laugh`: throws its head back and laughs, shoulders shaking, a fist on its belly;
 * - `victory`: both arms up, two fingers spread in a V on each hand;
 * - `dance`: hips swaying, arms pumping, stepping side to side.
 */
export type GorilleCelebration = 'chest3' | 'laugh' | 'victory' | 'dance';
export const GORILLE_CELEBRATIONS: readonly GorilleCelebration[] = ['chest3', 'laugh', 'victory', 'dance'];
export const CELEBRATION_DURATION: Readonly<Record<GorilleCelebration, number>> = {
  chest3: 2.4,
  laugh: 2.6,
  victory: 2.4,
  dance: 3.2,
};
/** Blend between two scenes (s). */
export const CELEBRATION_BLEND = 0.35;

/** Two or three different scenes in a drawn order (never the same show twice in a row). */
export function randomCelebration(rand: () => number): GorilleCelebration[] {
  const pool = [...GORILLE_CELEBRATIONS];
  const n = rand() < 0.3 ? 3 : 2;
  const out: GorilleCelebration[] = [];
  for (let i = 0; i < n; i++) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]!);
  return out;
}

export function celebrationDuration(scenes: readonly GorilleCelebration[]): number {
  return scenes.reduce((a, s) => a + CELEBRATION_DURATION[s], 0);
}

/** Scene playing at time t of the show, its local time, and its 0..1 blend-in weight. */
export function celebrationAt(
  scenes: readonly GorilleCelebration[],
  t: number
): { scene: GorilleCelebration; local: number; weight: number } | null {
  let start = 0;
  for (const s of scenes) {
    const d = CELEBRATION_DURATION[s];
    if (t < start + d) {
      const local = Math.max(0, t - start);
      return { scene: s, local, weight: smooth(Math.min(local, d - local) / CELEBRATION_BLEND) };
    }
    start += d;
  }
  return null;
}

/** Times (s, local) of the three huge chest blows of `chest3`, alternating fists. */
export const CHEST3_BEATS = [0.7, 1.15, 1.6] as const;

/**
 * Engine-owned state of one frame (driven mode `syncExternalPose`). Plain points: this
 * module stays free of three.js.
 */
export interface GorilleDrive {
  /** Current action (null = hyperactive idle on its knuckles) and its time (s, rage-scaled). */
  action: GorilleAction | null;
  actionT: number;
  /** World point the blow lands on (turret, dome, drone), if any. */
  target: { x: number; y: number; z: number } | null;
  /** Kicking leg / sweeping arm. */
  side: 'L' | 'R';
  /** Boxing combo being thrown (empty outside `box`). */
  combo: readonly BoxStep[];
  /** Height (m) of the pivot above the ground below it (bounds, rump slam). */
  lift: number;
  /** 0..1 rage (after a chest beat, phase 2): faster fidgets, brighter reactor. */
  rage: number;
  /** Victory show after the Tower's fall (its scenes and time), else null. */
  celebration: { scenes: readonly GorilleCelebration[]; t: number } | null;
  /** Player drone (the head follows it); null = none. */
  drone: { x: number; y: number; z: number } | null;
}
