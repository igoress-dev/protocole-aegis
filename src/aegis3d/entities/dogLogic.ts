/**
 * Pure timing / kinematics of the AEGIS robot dogs (Fenrir, Lynx), free of three.js so
 * the game simulation can share them and they can be unit-tested.
 *
 * Bible Arsenal v4 + CEO rules (2026-11-30):
 * - both dogs trot in diagonal pairs (robot quadruped gait);
 * - Fenrir: 7 m horizontal hammer-rotor, 0 → 420 rpm; against small enemies (Skitter) it
 *   crouches and tilts its rotor disc ~22° toward the target so the front hammer sweeps
 *   at Skitter height; against big ones it stays upright (hammers at leg height);
 * - Lynx never crouches: its rail-gun depresses (−35° … +15°) and fires 3-5 round bursts.
 */

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/** Leg command for one frame: swing (rad, + = foot toward the tail) and lift (0..1). */
export interface LegCommand {
  swing: number;
  lift: number;
}

/**
 * Trot: diagonal pairs alternate. `phase` is the gait cycle 0..1, `group` 0 or 1 is the
 * diagonal pair, `stride` the hip swing amplitude (rad). During stance (first half of the
 * leg's own cycle) the planted foot travels from the front (−stride) to the back
 * (+stride); during swing it lifts and returns to the front.
 */
export function trotLeg(phase: number, group: 0 | 1, stride: number): LegCommand {
  const q = (((phase + group * 0.5) % 1) + 1) % 1;
  if (q < 0.5) return { swing: -stride + 2 * stride * (q / 0.5), lift: 0 };
  const k = (q - 0.5) / 0.5;
  return { swing: stride - 2 * stride * smooth(k), lift: Math.sin(Math.PI * k) };
}

/** Diagonal pair of a leg: front-left + rear-right = 0, front-right + rear-left = 1. */
export function diagonalGroup(front: boolean, side: number): 0 | 1 {
  return (front === side > 0 ? 0 : 1) as 0 | 1;
}

/** Gait cycle frequency (Hz) for a ground speed (m/s), dog scaled to `heightM` metres. */
export function gaitFrequency(speed: number, heightM: number): number {
  if (speed <= 0.05) return 0;
  // One stride ≈ 0.9 × the dog's height; clamp to a believable robot cadence.
  return Math.min(3.2, Math.max(0.8, speed / (0.9 * heightM)));
}

/** Fenrir rotor (bible: 0 → 420 rpm). */
export const ROTOR = { maxRpm: 420, spinUpS: 1.2, spinDownS: 2.0, chargeRpm: 160, hitStopS: 0.09, hitStopDrop: 0.35 } as const;

/** Move `rpm` toward `target`: spin-up takes `spinUpS` to max, spin-down `spinDownS`. */
export function rampRpm(rpm: number, target: number, dt: number): number {
  const up = (ROTOR.maxRpm / ROTOR.spinUpS) * dt;
  const down = (ROTOR.maxRpm / ROTOR.spinDownS) * dt;
  return target > rpm ? Math.min(target, rpm + up) : Math.max(target, rpm - down);
}

export const rpmToRadPerS = (rpm: number) => (rpm / 60) * Math.PI * 2;

const TAU = Math.PI * 2;
const wrap = (a: number) => ((a % TAU) + TAU) % TAU;

/**
 * Did a two-headed bar (heads at `angle` and `angle + π`) sweep across `bearing` while
 * turning from `prev` to `curr` (radians, increasing)? Returns how many heads crossed.
 */
export function hammerCrossings(prev: number, curr: number, bearing: number): number {
  if (!(curr > prev)) return 0;
  let n = 0;
  for (const offset of [0, Math.PI]) {
    const start = wrap(prev + offset - bearing);
    const travel = curr - prev;
    // Head crosses `bearing` when start + s ≡ 0 (mod 2π) for some s in (0, travel].
    const toZero = start === 0 ? TAU : TAU - start;
    if (toZero <= travel) n += 1 + Math.floor((travel - toZero) / TAU);
  }
  return n;
}

/** Fenrir posture against a target: small enemies → crouch + tilted rotor. */
export const FENRIR_SMALL = { crouch: 1, tiltDeg: 22 } as const;

/** Is this enemy "small" for the Fenrir (top below the hammer sweep when standing)? */
export function isSmallTarget(targetHeightM: number, hammerLowM: number): boolean {
  return targetHeightM < hammerLowM;
}

/** Lynx rail-gun (bible: opens fire at 10-12 m, closes to 3-4 m, 3-5 round bursts). */
export const LYNX = { minPitchDeg: -35, maxPitchDeg: 15, rounds: 4, rate: 12, burstGapS: 0.75, recoilS: 0.12 } as const;
export const BURST_S = LYNX.rounds / LYNX.rate;
export const BURST_PERIOD = BURST_S + LYNX.burstGapS;

/** Number of rounds fired so far in the burst cycle at time `t` (cycle-local seconds). */
export function roundsFired(t: number): number {
  if (t < 0) return 0;
  const c = t % BURST_PERIOD;
  return Math.min(LYNX.rounds, Math.floor(c * LYNX.rate) + 1);
}

/** Rounds fired between `t0` (exclusive) and `t1` (inclusive), burst cycles included. */
export function roundsBetween(t0: number, t1: number): number {
  if (!(t1 > t0)) return 0;
  const count = (t: number) => (t < 0 ? 0 : Math.floor(t / BURST_PERIOD) * LYNX.rounds + roundsFired(t));
  return count(t1) - count(t0);
}

/** Recoil kick 0..1 after a shot fired `since` seconds ago (sharp kick, damped return). */
export function recoilKick(since: number): number {
  if (since < 0 || since >= LYNX.recoilS) return 0;
  const k = since / LYNX.recoilS;
  return k < 0.15 ? k / 0.15 : 1 - smooth((k - 0.15) / 0.85);
}

/** Clamp the gun elevation (deg, + = up) to the Lynx mount range. */
export function clampGunPitch(deg: number): number {
  return Math.min(LYNX.maxPitchDeg, Math.max(LYNX.minPitchDeg, deg));
}

/** EMP resist (bible: Faraday arcs grounded through the legs for 0.8 s, −20 % speed). */
export const EMP_RESIST = { duration: 0.8, slow: 0.2 } as const;

/** Arc intensity 0..1 during the 0.8 s resist window. */
export function empResist(t: number): number {
  if (t < 0 || t >= EMP_RESIST.duration) return 0;
  return 1 - smooth(t / EMP_RESIST.duration) * 0.6;
}
