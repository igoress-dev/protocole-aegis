/**
 * Pure rules of the Manta stealth hydrofoil (bible #06). Free of three.js.
 */

const DEG = Math.PI / 180;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/**
 * Planing (CEO 2026-11-29: the Manta runs like an outboard speedboat, it does not fly over
 * the water): between these speeds (m/s) the hull climbs onto the plane. It only rises
 * 0.25 m, the bow lifts (with a "hump" at the transition) and the stern stays in the water.
 */
export const PLANE = { start: 4, full: 12, lift: 0.25, bowUp: 0.06, hump: 0.07, maxBank: 20 * DEG } as const;

export function planeAmount(speed: number): number {
  return smooth((speed - PLANE.start) / (PLANE.full - PLANE.start));
}

/** Bow-up trim (rad): settles at `bowUp` on the plane, peaks during the transition. */
export function planeTrim(plane: number): number {
  return PLANE.bowUp * plane + PLANE.hump * 4 * plane * (1 - plane);
}

/** Inward lean in turns (up to 20 deg), only when planing. */
export function carveBank(yawRate: number, speed: number, plane: number): number {
  const b = Math.atan((speed * yawRate) / 9.81) * 0.6 * plane;
  return Math.max(-PLANE.maxBank, Math.min(PLANE.maxBank, b));
}

/** Dorsal rocket pod: rise, 6 staggered rockets, hold, retract. */
export const POD = { rise: 0.6, gap: 0.18, rockets: 6, hold: 0.8, retract: 0.7 } as const;
export const POD_PERIOD = POD.rise + POD.rockets * POD.gap + POD.hold + POD.retract;

export function rocketTime(i: number): number {
  return POD.rise + i * POD.gap;
}

/** Pod extension 0..1 at salvo time t. */
export function podExtension(t: number): number {
  if (t < 0 || t >= POD_PERIOD) return 0;
  if (t < POD.rise) return smooth(t / POD.rise);
  const down = POD_PERIOD - POD.retract;
  if (t < down) return 1;
  return 1 - smooth((t - down) / POD.retract);
}

/**
 * Curved micro-rocket arc from a to b (xyz tuples): a lofted parabola plus a lateral bow
 * (`side` = ±1 alternates) so the salvo fans out and converges. Returns [x, y, z].
 */
export function rocketArc(a: readonly number[], b: readonly number[], side: number, u: number): [number, number, number] {
  const t = clamp01(u);
  const ax = a[0] ?? 0;
  const ay = a[1] ?? 0;
  const az = a[2] ?? 0;
  const dx = (b[0] ?? 0) - ax;
  const dy = (b[1] ?? 0) - ay;
  const dz = (b[2] ?? 0) - az;
  const d = Math.hypot(dx, dz) || 1;
  const bow = 4 * t * (1 - t);
  const lat = side * d * 0.12 * bow;
  return [ax + dx * t - (dz / d) * lat, ay + dy * t + bow * (6 + d * 0.12), az + dz * t + (dx / d) * lat];
}
