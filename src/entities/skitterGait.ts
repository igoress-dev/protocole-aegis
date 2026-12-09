import {
  solveTwoBoneLegIK,
  type LegIkInput,
  type LegIkSolution,
} from './sapperIk';

export { solveTwoBoneLegIK, type LegIkInput, type LegIkSolution };

/**
 * Tripod group assignment for a 6-legged robotic arachnid:
 * - Group 0: Front-Left primary (0), Rear-Right primary (3), Front-Right secondary (5)
 * - Group 1: Front-Right primary (1), Rear-Left primary (2), Front-Left secondary (4)
 * Guarantees at least 3 legs are always firmly planted in a stable support triangle.
 */
export const SKITTER_TRIPOD_GROUPS: readonly (0 | 1)[] = [0, 1, 1, 0, 1, 0];

/**
 * Parabolic foot lift height curve peaking cleanly at `progress = 0.5`
 * and resting flush at `0` at liftoff (`0`) and touchdown (`1`).
 */
export function computeParabolicStepLift(
  progress: number,
  stepHeight: number
): number {
  const clamped = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  return Math.sin(clamped * Math.PI) * Math.max(0, stepHeight);
}

/**
 * Smoothstep easing used for horizontal foot swing so liftoff and planting
 * have zero harsh velocity discontinuity (zero foot-sliding feel).
 */
export function smoothStep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export interface StepPlanInput {
  plantedX: number;
  plantedZ: number;
  idealX: number;
  idealZ: number;
  velX: number;
  velZ: number;
  triggerDistance: number;
  leadTime: number;
  otherGroupStepping: boolean;
}

export interface StepPlanResult {
  shouldStep: boolean;
  targetX: number;
  targetZ: number;
  errorDistance: number;
}

/**
 * Evaluates whether an arachnid leg should initiate a step and computes
 * the predictive world-space landing spot ahead of body velocity.
 */
export function evaluateTripodStep(input: StepPlanInput): StepPlanResult {
  const dx = input.idealX - input.plantedX;
  const dz = input.idealZ - input.plantedZ;
  const errorDistance = Math.hypot(dx, dz);

  // Enforce alternating tripod discipline, except allow emergency catch-up
  // if a leg lags beyond 1.75× trigger distance during rapid turns or teleports.
  const canLift =
    !input.otherGroupStepping || errorDistance > input.triggerDistance * 1.75;

  if (!canLift || errorDistance < input.triggerDistance) {
    return {
      shouldStep: false,
      targetX: input.plantedX,
      targetZ: input.plantedZ,
      errorDistance,
    };
  }

  return {
    shouldStep: true,
    targetX: input.idealX + input.velX * input.leadTime,
    targetZ: input.idealZ + input.velZ * input.leadTime,
    errorDistance,
  };
}

/**
 * Computes damped organic secondary body motion (acceleration pitch + turn banking roll).
 */
export function computeBodyTiltAngles(params: {
  forwardAccel: number;
  yawRate: number;
  speedNorm: number;
  maxPitch?: number;
  maxRoll?: number;
}): { targetPitch: number; targetRoll: number } {
  const maxPitch = params.maxPitch ?? 0.24;
  const maxRoll = params.maxRoll ?? 0.26;

  // Forward acceleration pitches the nose down slightly; braking pitches slightly back
  const rawPitch =
    params.forwardAccel * 0.016 + params.speedNorm * 0.095;
  const targetPitch = Math.max(-maxPitch, Math.min(maxPitch, rawPitch));

  // Banking roll leans naturally into high-speed turns
  const rawRoll = -params.yawRate * (0.08 + params.speedNorm * 0.07);
  const targetRoll = Math.max(-maxRoll, Math.min(maxRoll, rawRoll));

  return { targetPitch, targetRoll };
}

/**
 * Computes normalized ballistic jump height (0 -> 1 -> 0) for Sapper's
 * periodic walking leaps ("marche mais saute par moment").
 */
export function computeBallisticJumpProfile(
  cycleProgress: number,
  crouchFrac = 0.14,
  airFrac = 0.62,
  landFrac = 0.14
): {
  altitudeNorm: number;
  crouchOffset: number;
  phase: 'walk' | 'crouch' | 'airborne' | 'land';
} {
  const t = ((cycleProgress % 1) + 1) % 1;
  if (t < crouchFrac) {
    const u = t / crouchFrac;
    return {
      altitudeNorm: 0,
      crouchOffset: -Math.sin(u * Math.PI * 0.5),
      phase: 'crouch',
    };
  }
  const airEnd = crouchFrac + airFrac;
  if (t < airEnd) {
    const u = (t - crouchFrac) / airFrac;
    // True parabolic ballistic trajectory: 4 * u * (1 - u)
    return {
      altitudeNorm: 4 * u * (1 - u),
      crouchOffset: 0,
      phase: 'airborne',
    };
  }
  const landEnd = airEnd + landFrac;
  if (t < landEnd) {
    const u = (t - airEnd) / landFrac;
    return {
      altitudeNorm: 0,
      crouchOffset: -Math.sin(u * Math.PI) * 0.85,
      phase: 'land',
    };
  }
  return { altitudeNorm: 0, crouchOffset: 0, phase: 'walk' };
}
