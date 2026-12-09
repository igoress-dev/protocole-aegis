/**
 * Pure flight / attack rules of the Wasp kamikaze drone (bible #03). Free of three.js.
 */

const DEG = Math.PI / 180;

/** Max bank (bible: up to 55°). */
export const MAX_BANK = 55 * DEG;

/**
 * Coordinated-turn bank angle: tan(bank) = v·ω / g, scaled by an aggressiveness factor,
 * clamped to ±55°. Positive yaw rate (turning towards +X) banks right wing down.
 */
export function bankFor(yawRate: number, speed: number, aggressiveness = 1): number {
  const b = Math.atan((speed * yawRate * aggressiveness) / 9.81);
  return Math.max(-MAX_BANK, Math.min(MAX_BANK, b));
}

/** Kamikaze: target lock (red laser) then dive; respawn delay after the blast. */
export const DIVE = { lock: 0.7, respawn: 1.6, maxSpeedMul: 2.2 } as const;

/** Warhead core pulse frequency (Hz): faster with speed and proximity (bible). */
export function corePulseHz(speed: number, cruise: number, distance: number): number {
  const fast = Math.max(0, speed / Math.max(1, cruise) - 1);
  const near = Math.max(0, 1 - distance / 120);
  return 1.2 + fast * 3 + near * 9;
}

/** Wingtip navigation strobe: double flash every 1.3 s (phase-shifted per unit). */
export function strobe(t: number, phase: number): number {
  const u = (((t + phase) % 1.3) + 1.3) % 1.3;
  return u < 0.05 || (u > 0.16 && u < 0.21) ? 1 : 0;
}

/** Barrel roll: a crisp 360° in 0.9 s, every `period` seconds. Returns the extra roll angle. */
export function barrelRoll(t: number, period = 3.2): number {
  const u = ((t % period) + period) % period;
  if (u > 0.9) return 0;
  const x = u / 0.9;
  return 2 * Math.PI * x * x * (3 - 2 * x);
}
