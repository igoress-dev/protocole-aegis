/** Pure rules of the Tripo Skitter (kept apart from Three.js for Node tests). */

export type TripoSkitterGait = 'IDLE' | 'WALK' | 'SWARM_RUN' | 'ATTACK';

/** Above this ground speed (m/s) the Skitter runs crouched with a lower step. */
export const SKITTER_RUN_SPEED = 3;
const STILL_SPEED = 0.05;

/** Animation state from the simulation: attacking wins, then ground speed. */
export function skitterGaitState(speed: number, isAttacking: boolean): TripoSkitterGait {
  if (isAttacking) return 'ATTACK';
  if (speed > SKITTER_RUN_SPEED) return 'SWARM_RUN';
  if (speed > STILL_SPEED) return 'WALK';
  return 'IDLE';
}

/**
 * The Skitter's blow is its Couveuse's slam on its own scale (CEO, 2026-12-08: « reproduire le
 * geste de cognement ou chargement de leurs Couveuse »): it rears its front high, holds, slams
 * its front legs and mandibles down, recovers. One cycle a strike (`ENEMY_SPECS.skitter.attackCooldown`).
 */
export const SKITTER_SLAM = { rear: 0.36, hold: 0.1, strike: 0.12, recover: 0.42 } as const;
export const SKITTER_SLAM_PERIOD = SKITTER_SLAM.rear + SKITTER_SLAM.hold + SKITTER_SLAM.strike + SKITTER_SLAM.recover;
/** Time from the start of a cycle at which the front legs hit (the damage lands then). */
export const SKITTER_SLAM_IMPACT_T = SKITTER_SLAM.rear + SKITTER_SLAM.hold + SKITTER_SLAM.strike;

const smooth = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** Slam weights at `t` in a cycle (negative: none): `rear` 0..1 up, `strike` 0..1 down (1 at impact). */
export function skitterSlamCurves(t: number): { rear: number; strike: number } {
  if (t < 0) return { rear: 0, strike: 0 };
  if (t < SKITTER_SLAM.rear) return { rear: smooth(t / SKITTER_SLAM.rear), strike: 0 };
  if (t < SKITTER_SLAM.rear + SKITTER_SLAM.hold) return { rear: 1, strike: 0 };
  if (t < SKITTER_SLAM_IMPACT_T) {
    const k = smooth((t - SKITTER_SLAM.rear - SKITTER_SLAM.hold) / SKITTER_SLAM.strike);
    return { rear: 1 - k, strike: k };
  }
  return { rear: 0, strike: 1 - smooth((t - SKITTER_SLAM_IMPACT_T) / SKITTER_SLAM.recover) };
}
