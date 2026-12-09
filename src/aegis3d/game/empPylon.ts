/**
 * F4c — EMP Pylon (bible #06), pure logic (no three.js).
 *
 * A fixed module placed like a turret (125 ⚡, 300 HP). It never fires: every enemy within
 * 45 m of it (aura Ø 90 m, bible) moves 40 % slower, and every 6 s it releases an EMP pulse
 * over the same disc (small damage, raised shields knocked down for 2 s). Rules are the CTO's
 * proposal from the bible, to be judged in a test game by the CEO:
 * - auras do not stack (two pylons slow 40 %, not 64 %); the drone's EMP (−55 %) and the aura
 *   do not stack either: the stronger slow wins;
 * - the bosses are slowed half as much (−20 %), so a pylon does not pin them down;
 * - the aura reaches 45 m up from the pylon (its light curtain): low Wasps, not the Titan;
 * - a Sapper EMP short-circuits it like any turret (aura and pulse off while disabled), and the
 *   ground units attack it like any turret.
 * Everything in metres and seconds, sector frame (Relay at the origin).
 */

export const EMP_PYLON = {
  cost: 125,
  maxHp: 300,
  /** Aura radius (bible: Ø 90 m). */
  radius: 45,
  /** Height of the aura above (and below) the pylon's foot. */
  ceiling: 45,
  /** Speed lost inside the aura (bible: −40 %). */
  slow: 0.4,
  /** Speed lost by a boss inside the aura. */
  bossSlow: 0.2,
  /** Seconds between two EMP pulses, and the first one after deployment. */
  pulseInterval: 6,
  firstPulse: 2,
  pulseDamage: 8,
  /** Raised shields knocked down by a pulse (s). */
  shieldDownS: 2,
  /** Height in game: bible 11 m × 3.5 (ground units share the × 3.5 rule). */
  gameHeight: 11 * 3.5,
} as const;

/** A pylon as the aura sees it: where it stands and whether it works (not EMP-disabled). */
export interface PylonField {
  x: number;
  y: number;
  z: number;
  active: boolean;
}

/** Is (x, y, z) inside this pylon's aura? */
export function inPylonField(p: PylonField, x: number, y: number, z: number): boolean {
  if (!p.active) return false;
  const dx = x - p.x;
  const dz = z - p.z;
  return dx * dx + dz * dz <= EMP_PYLON.radius * EMP_PYLON.radius && Math.abs(y - p.y) <= EMP_PYLON.ceiling;
}

/**
 * Speed multiplier of an enemy at (x, y, z) from the pylons: 1 outside every aura, 0.6 inside
 * one or more (no stacking), 0.8 for a boss.
 */
export function pylonSpeedFactor(pylons: readonly PylonField[], x: number, y: number, z: number, isBoss = false): number {
  for (const p of pylons) {
    if (inPylonField(p, x, y, z)) return 1 - (isBoss ? EMP_PYLON.bossSlow : EMP_PYLON.slow);
  }
  return 1;
}

/** The drone's EMP and the aura do not stack: the stronger slow wins. */
export function combineSlows(...factors: number[]): number {
  return Math.min(1, ...factors);
}

/**
 * Pulse clock of a pylon: counts down while it works, returns true (and restarts) when a pulse
 * goes off. A disabled pylon keeps its clock where it was (it pulses once back on).
 */
export function stepPylonPulse(clock: number, dt: number, active: boolean): { clock: number; pulse: boolean } {
  if (!active) return { clock, pulse: false };
  const next = clock - dt;
  if (next > 0) return { clock: next, pulse: false };
  return { clock: next + EMP_PYLON.pulseInterval, pulse: true };
}
