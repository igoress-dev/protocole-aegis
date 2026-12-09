/**
 * Pure timing of the Vanguard family weapons (bible): railgun / siege cannon charge 0.35 s
 * → shot → barrel recoil; rotary gatling spin-up then bursts. Free of three.js (testable).
 */

const smooth = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

export const CANNON = { charge: 0.35, recoil: 0.12, recover: 0.9, reload: 1.6 } as const;
export const CANNON_PERIOD = CANNON.charge + CANNON.recoil + CANNON.recover + CANNON.reload;
export const CANNON_FIRE_T = CANNON.charge;

/** charge 0..1 (rails brighten), recoil 0..1 (barrel kicked back), at cycle time t. */
export function cannonCurves(t: number): { charge: number; recoil: number } {
  if (t < 0 || t >= CANNON_PERIOD) return { charge: 0, recoil: 0 };
  if (t < CANNON.charge) return { charge: smooth(t / CANNON.charge), recoil: 0 };
  const a = t - CANNON.charge;
  if (a < CANNON.recoil) return { charge: 1 - a / CANNON.recoil, recoil: a / CANNON.recoil };
  const b = a - CANNON.recoil;
  if (b < CANNON.recover) return { charge: 0, recoil: 1 - smooth(b / CANNON.recover) };
  return { charge: 0, recoil: 0 };
}

/** Gatling: spin-up time and rounds per second (bible: rapid crimson-orange tracers). */
export const GATLING = { spinup: 0.6, spindown: 1.4, rps: 16 } as const;
