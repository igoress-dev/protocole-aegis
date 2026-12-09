/**
 * Pure rules of the Titan Carrier (bible #12, boss N4 — the only Carrier: levels 1-3 it only
 * flies over to drop Wasps; it only ever launches Wasps). Free of three.js.
 */

const DEG = Math.PI / 180;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/** Nacelle tilt (bible): 0° hover, −45° cruise, −75° max-afterburner charge, +20° air-brake. */
export const TILT = { hover: 0, cruise: -45 * DEG, charge: -75 * DEG, brake: 20 * DEG } as const;

/**
 * Nacelle tilt from the flight situation: speed fraction (0..1 of cruise), braking (0..1)
 * and charging (afterburner dive).
 */
export function nacelleTilt(speedFrac: number, braking: number, charging: boolean): number {
  if (charging) return TILT.charge;
  const cruise = TILT.cruise * smooth(speedFrac);
  return cruise + (TILT.brake - cruise) * smooth(braking);
}

/** Ventral bay: doors open (0° → 48°), Wasps catapulted one by one, doors close. */
export const BAY = { open: 1.2, interval: 0.32, close: 1.4, doorAngle: 48 * DEG } as const;

export function bayPeriod(count: number): number {
  return BAY.open + count * BAY.interval + 0.6 + BAY.close;
}

/** Launch time of Wasp `i` from the start of the bay cycle. */
export function launchTime(i: number): number {
  return BAY.open + 0.15 + i * BAY.interval;
}

/** Door opening 0..1 at bay cycle time t. */
export function bayDoors(t: number, count: number): number {
  const p = bayPeriod(count);
  if (t < 0 || t >= p) return 0;
  if (t < BAY.open) return smooth(t / BAY.open);
  if (t < p - BAY.close) return 1;
  return 1 - smooth((t - (p - BAY.close)) / BAY.close);
}

/** Ram on the player drone (event attack): contact radius in metres for the 45 m hull. */
export const RAM_RADIUS = 14;

/** Squadron size for a launch (bible: 6-8). */
export function squadronSize(roll: number): number {
  return 6 + Math.min(2, Math.floor(clamp01(roll) * 3));
}
