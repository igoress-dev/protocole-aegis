/**
 * Pure timing / geometry of the Leviathan family (bible #07 Leviathan, #11 Giant Leviathan).
 * Free of three.js (testable).
 */

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number): number => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/**
 * Siege salvo: barrels + reactor overcharge (0.8 s, 1.0 s in 2× double power), then a
 * staggered double barrage (each turret fires its two barrels one after the other, turrets
 * offset), recovery, reload.
 */
export const SALVO = { charge: 0.8, powerCharge: 1.0, barrelGap: 0.16, turretGap: 0.3, recover: 1.4, reload: 2.4 } as const;

export function salvoCharge(power: boolean): number {
  return power ? SALVO.powerCharge : SALVO.charge;
}

/** Firing time (from the start of the cycle) of barrel `barrel` of turret `turret`. */
export function shotTime(turret: number, barrel: number, power: boolean): number {
  // Double power fires every turret together (synchronised barrage).
  return salvoCharge(power) + (power ? 0 : turret * SALVO.turretGap) + barrel * SALVO.barrelGap;
}

export function salvoPeriod(turrets: number, power: boolean): number {
  return shotTime(Math.max(0, turrets - 1), 1, power) + SALVO.recover + SALVO.reload;
}

/** Charge glow 0..1 (rises during the charge, drops after the last shot). */
export function salvoGlow(t: number, turrets: number, power: boolean): number {
  if (t < 0) return 0;
  const c = salvoCharge(power);
  if (t < c) return smooth(t / c);
  const end = shotTime(Math.max(0, turrets - 1), 1, power);
  if (t < end) return 1;
  return 1 - smooth((t - end) / 0.5);
}

/**
 * Parabolic artillery arc from `a` to `b` (xyz tuples) with a given apex height above the
 * straight line, at u in [0, 1]. Returns [x, y, z].
 */
export function shellArc(a: readonly number[], b: readonly number[], apex: number, u: number): [number, number, number] {
  const t = clamp01(u);
  const lerp = (i: number) => (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * t;
  return [lerp(0), lerp(1) + 4 * apex * t * (1 - t), lerp(2)];
}

/** Apex height and flight time of a siege shell for a horizontal distance (m). */
export function shellFlight(distance: number, power: boolean): { apex: number; duration: number } {
  return { apex: 8 + distance * (power ? 0.22 : 0.3), duration: 1.1 + distance / (power ? 75 : 60) };
}

/**
 * Amphibious blend: 0 = floating (hull on the water), 1 = crawling (tread pods on the
 * ground). `floatY` is where the waterline puts the pivot, `crawlY` where the extended pods
 * put it; whichever is higher carries the hull, blended over `band` metres.
 */
export function landFactor(floatY: number, crawlY: number, band = 1.2): number {
  return smooth((crawlY - floatY) / (2 * band) + 0.5);
}

/** Bow landing bay (Giant): doors swing, ramp lowers, hold while units leave, close. */
export const BAY = { doors: 1.2, ramp: 1.6, hold: 4.5, close: 2.0 } as const;
export const BAY_PERIOD = BAY.doors + BAY.ramp + BAY.hold + BAY.close;
/** Moment the ramp touches the quay (units start leaving). */
export const BAY_DEPLOY_T = BAY.doors + BAY.ramp;

/** doors 0..1 (open), ramp 0..1 (down) at bay cycle time t. */
export function bayOpening(t: number): { doors: number; ramp: number } {
  if (t < 0 || t >= BAY_PERIOD) return { doors: 0, ramp: 0 };
  if (t < BAY.doors) return { doors: smooth(t / BAY.doors), ramp: 0 };
  const a = t - BAY.doors;
  if (a < BAY.ramp) return { doors: 1, ramp: smooth(a / BAY.ramp) };
  const b = a - BAY.ramp;
  if (b < BAY.hold) return { doors: 1, ramp: 1 };
  const c = (b - BAY.hold) / BAY.close;
  // Ramp first, doors last.
  return { doors: 1 - smooth((c - 0.45) / 0.55), ramp: 1 - smooth(c / 0.6) };
}
