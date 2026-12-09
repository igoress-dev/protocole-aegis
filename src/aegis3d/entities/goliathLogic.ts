/**
 * Pure timing curves of the Goliath (level-5 final boss), free of three.js so the game
 * simulation can share them and they can be unit-tested.
 */

/** Anti-drone arm swat, at speed 1 (seconds). `speed` > 1 makes every phase shorter. */
export const SWAT = {
  /** Arm cocks back and up, torso twists away. */
  windup: 0.75,
  /** Fast swing through the drone. */
  strike: 0.28,
  /** Follow-through and return to the guard pose. */
  recover: 0.9,
} as const;
export const SWAT_PERIOD = SWAT.windup + SWAT.strike + SWAT.recover;

const smooth = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

export interface SwatPose {
  /** 0..1 weight of the cocked-back pose. */
  windup: number;
  /** 0..1 progress of the swing arc (0 = cocked, 1 = follow-through). */
  swing: number;
  /** 0..1 overall arm control weight (blends in/out of the guard pose). */
  weight: number;
  /** True while the fist can hit (middle of the swing). */
  lethal: boolean;
}

/** Swat curves at local time t (seconds since the swat started, already speed-scaled). */
export function swatPose(t: number): SwatPose {
  if (t < 0 || t >= SWAT_PERIOD) return { windup: 0, swing: 0, weight: 0, lethal: false };
  if (t < SWAT.windup) {
    const k = smooth(t / SWAT.windup);
    return { windup: k, swing: 0, weight: k, lethal: false };
  }
  if (t < SWAT.windup + SWAT.strike) {
    const s = (t - SWAT.windup) / SWAT.strike;
    // Ease-in: the arm accelerates through the target.
    return { windup: 1 - s, swing: s * s * (2 - s), weight: 1, lethal: s > 0.25 && s < 0.85 };
  }
  const r = smooth((t - SWAT.windup - SWAT.strike) / SWAT.recover);
  return { windup: 0, swing: 1, weight: 1 - r, lethal: false };
}

/**
 * Progressive swat speed: easy to dodge at the start of the fight, hard at the end
 * (CEO rule: enemy attack speed on the drone ramps up). `progress` 0..1 = fight progress.
 */
export function swatSpeedFor(progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return 0.7 + 0.9 * p * p;
}

/** Overdrive shockwave (phase 2): charge, release, recover. */
export const OVERDRIVE = { charge: 1.6, release: 0.35, recover: 1.8 } as const;
export const OVERDRIVE_PERIOD = OVERDRIVE.charge + OVERDRIVE.release + OVERDRIVE.recover;
export const OVERDRIVE_RELEASE_T = OVERDRIVE.charge;

/** 0..1 charge (feet wide, arms back, reactor rising) and 0..1 release burst. */
export function overdriveCurves(t: number): { charge: number; burst: number } {
  if (t < 0 || t >= OVERDRIVE_PERIOD) return { charge: 0, burst: 0 };
  if (t < OVERDRIVE.charge) return { charge: smooth(t / OVERDRIVE.charge), burst: 0 };
  if (t < OVERDRIVE.charge + OVERDRIVE.release) {
    const k = (t - OVERDRIVE.charge) / OVERDRIVE.release;
    return { charge: 1, burst: Math.sin(k * Math.PI * 0.5) };
  }
  const r = smooth((t - OVERDRIVE.charge - OVERDRIVE.release) / OVERDRIVE.recover);
  return { charge: 1 - r, burst: 1 - r };
}

/** Rotary cannons: spin-up 0.5 s (bible), then fire; spin-down when released. */
export const GATLING_SPINUP = 0.5;

export type GoliathSide = 'L' | 'R';

/**
 * Engine-owned state of one frame (game, driven mode `syncExternalPose`, tranche B4b).
 * Plain points: this module stays free of three.js.
 */
export interface GoliathDrive {
  /** Gatling target (Tower or turret); null = none (the arms ease back to their guard). */
  aim: { x: number; y: number; z: number } | null;
  /** A burst is on: the barrels spin up and fire. */
  gatling: boolean;
  /** Overdrive cycle time (−1 = none), and its release this frame (ring + embers). */
  overT: number;
  overdriveRelease: boolean;
  /** Swat time, already speed-scaled (−1 = none), and the swatting arm. */
  swatT: number;
  swatSide: GoliathSide;
  /** Player drone (the fist tracks it until the strike); null = none. */
  drone: { x: number; y: number; z: number } | null;
}
