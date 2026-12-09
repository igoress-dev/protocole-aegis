/**
 * Pure timing curves of the Couveuse (Skitter Queen) boss, kept free of three.js so
 * they can be unit-tested and reused by the game simulation (server-side checks).
 */

/** Tower-assault slam timeline (seconds). */
export const SLAM = {
  /** Charge + rear-up (front carapace high, eye overcharging). */
  rear: 1.1,
  /** Hold at the top. */
  hold: 0.35,
  /** Downward strike. */
  strike: 0.22,
  /** Recovery back to the walking pose. */
  recover: 1.25,
} as const;
export const SLAM_PERIOD = SLAM.rear + SLAM.hold + SLAM.strike + SLAM.recover;
/** Time (from the start of a cycle) at which the front legs hit the ground. */
export const SLAM_IMPACT_T = SLAM.rear + SLAM.hold + SLAM.strike;

const smooth = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/**
 * Slam curves for a time t in [0, SLAM_PERIOD) (negative = inactive).
 * rear: 0..1 rear-up weight · strike: 0..1 downward slam weight (1 at impact).
 */
export function slamCurves(t: number): { rear: number; strike: number } {
  if (t < 0) return { rear: 0, strike: 0 };
  if (t < SLAM.rear) return { rear: smooth(t / SLAM.rear), strike: 0 };
  if (t < SLAM.rear + SLAM.hold) return { rear: 1, strike: 0 };
  if (t < SLAM_IMPACT_T) {
    const k = smooth((t - SLAM.rear - SLAM.hold) / SLAM.strike);
    return { rear: 1 - k, strike: k };
  }
  const k = smooth((t - SLAM_IMPACT_T) / SLAM.recover);
  return { rear: 0, strike: 1 - k };
}

/** Brood-bay timeline: doors open, clutch released, doors close. */
export const BROOD = {
  /** Brace + doors swing open. */
  open: 1.4,
  /** Skitters pour out over this window (clutch released at its start). */
  pour: 1.6,
  /** Doors close. */
  close: 1.2,
} as const;

/**
 * Hatch opening 0..1 for the time spent inside the current clutch cycle.
 * Doors open during `open`, stay open while pouring, close afterwards, stay shut
 * until the next cycle.
 */
export function hatchOpening(cycleT: number): number {
  if (cycleT < 0) return 0;
  if (cycleT < BROOD.open) return smooth(cycleT / BROOD.open);
  if (cycleT < BROOD.open + BROOD.pour) return 1;
  if (cycleT < BROOD.open + BROOD.pour + BROOD.close) return 1 - smooth((cycleT - BROOD.open - BROOD.pour) / BROOD.close);
  return 0;
}

/** Shortest legal clutch cycle (a cycle must fit open + pour + close). */
export function clutchCycle(interval: number): number {
  return Math.max(BROOD.open + BROOD.pour + BROOD.close + 0.4, interval);
}
