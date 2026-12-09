/**
 * Pure timing curves of the Sapper family (EMP Sapper unit + Giant Sapper level-2 boss),
 * free of three.js so the game simulation can share them and they can be unit-tested.
 */

const smooth = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** EMP discharge (bible: brace, 1.2 s overcharge, shockwave dome). */
export const EMP = { brace: 0.45, charge: 1.2, release: 0.5, recover: 1.0 } as const;
export const EMP_PERIOD = EMP.brace + EMP.charge + EMP.release + EMP.recover;
export const EMP_RELEASE_T = EMP.brace + EMP.charge;

/** brace 0..1 (low wide stance), charge 0..1 (coil overcharge), burst 0..1 (dome). */
export function empCurves(t: number): { brace: number; charge: number; burst: number } {
  if (t < 0 || t >= EMP_PERIOD) return { brace: 0, charge: 0, burst: 0 };
  if (t < EMP.brace) return { brace: smooth(t / EMP.brace), charge: 0, burst: 0 };
  if (t < EMP_RELEASE_T) return { brace: 1, charge: (t - EMP.brace) / EMP.charge, burst: 0 };
  if (t < EMP_RELEASE_T + EMP.release) {
    const k = (t - EMP_RELEASE_T) / EMP.release;
    return { brace: 1, charge: 1 - k, burst: Math.sin(Math.min(1, k * 1.5) * Math.PI * 0.5) * (1 - k * 0.3) };
  }
  const r = smooth((t - EMP_RELEASE_T - EMP.release) / EMP.recover);
  return { brace: 1 - r, charge: 0, burst: 0.7 * (1 - r) };
}

/** Seismic leap slam (bible: 0.6 s crouch, +12 m arc, violent landing). */
export const LEAP = { crouch: 0.6, air: 1.5, impact: 0.35, recover: 1.1 } as const;
export const LEAP_PERIOD = LEAP.crouch + LEAP.air + LEAP.impact + LEAP.recover;
export const LEAP_LAND_T = LEAP.crouch + LEAP.air;

export interface LeapPose {
  /** 0..1 crouch compression (before take-off and absorbing the landing). */
  crouch: number;
  /** 0..1 horizontal progress from take-off to landing point. */
  travel: number;
  /** 0..1 height on the arc (1 = apex). */
  height: number;
  /** 0..1 legs tucked under the body in flight. */
  tuck: number;
  airborne: boolean;
}

export function leapPose(t: number): LeapPose {
  if (t < 0 || t >= LEAP_PERIOD) return { crouch: 0, travel: 0, height: 0, tuck: 0, airborne: false };
  if (t < LEAP.crouch) return { crouch: smooth(t / LEAP.crouch), travel: 0, height: 0, tuck: 0, airborne: false };
  if (t < LEAP_LAND_T) {
    const s = (t - LEAP.crouch) / LEAP.air;
    return {
      crouch: Math.max(0, 1 - s * 6),
      travel: s,
      height: 4 * s * (1 - s), // parabola, apex at the middle
      tuck: Math.sin(s * Math.PI),
      airborne: true,
    };
  }
  if (t < LEAP_LAND_T + LEAP.impact) {
    const k = (t - LEAP_LAND_T) / LEAP.impact;
    return { crouch: Math.sin(k * Math.PI * 0.5), travel: 1, height: 0, tuck: 0, airborne: false };
  }
  const r = smooth((t - LEAP_LAND_T - LEAP.impact) / LEAP.recover);
  return { crouch: 1 - r, travel: 1, height: 0, tuck: 0, airborne: false };
}

/** Rear deployment ramp (Giant Sapper): lowers, Sappers march out, raises. */
export const RAMP = { open: 1.3, deploy: 2.0, close: 1.1 } as const;
export function rampOpening(t: number): number {
  if (t < 0) return 0;
  if (t < RAMP.open) return smooth(t / RAMP.open);
  if (t < RAMP.open + RAMP.deploy) return 1;
  if (t < RAMP.open + RAMP.deploy + RAMP.close) return 1 - smooth((t - RAMP.open - RAMP.deploy) / RAMP.close);
  return 0;
}
export function deployCycle(interval: number): number {
  return Math.max(RAMP.open + RAMP.deploy + RAMP.close + 0.5, interval);
}
