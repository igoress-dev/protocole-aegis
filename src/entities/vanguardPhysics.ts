/**
 * Pure heavy-tank vehicle physics, spring-damper suspension, 4-corner terrain
 * alignment, differential track kinematics, and turret angular tracking for
 * the OBSIDIAN "VANGUARD" autonomous battle tank (280 PV).
 *
 * Decoupled from Three.js scene objects so it can be unit-tested deterministically
 * and executed allocation-free at 60 FPS across 10+ Vanguards.
 */

export interface GroundHeightFn {
  (x: number, z: number): number;
}

export interface TerrainAlignmentResult {
  centerY: number;
  pitch: number;
  roll: number;
}

export interface DifferentialTrackResult {
  leftSpeed: number;
  rightSpeed: number;
  leftWheelOmega: number;
  rightWheelOmega: number;
}

export interface SuspensionState {
  pitchOffset: number;
  pitchVel: number;
  rollOffset: number;
  rollVel: number;
  heaveOffset: number;
  heaveVel: number;
}

export interface SuspensionStepInput {
  dt: number;
  linearAccel: number;
  turnRate: number;
  forwardSpeed: number;
  recoilPitchImpulse: number;
  enginePhase: number;
  isMoving: boolean;
}

export interface TurretStepInput {
  currentYaw: number;
  targetYaw: number;
  maxYawSpeed: number;
  currentPitch: number;
  targetPitch: number;
  maxPitchSpeed: number;
  minPitch?: number;
  maxPitch?: number;
  dt: number;
}

export interface TurretStepResult {
  yaw: number;
  pitch: number;
  yawError: number;
  aligned: boolean;
}

/** Wraps an angle in radians into [-PI, PI]. */
export function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Samples 4 hull contact corners (Front-Left, Front-Right, Rear-Left, Rear-Right)
 * in world space and derives hull center height, slope pitch, and slope roll.
 *
 * Tank local convention: +Z = forward, +X = left (right-handed Y-up: +Z cross +Y = -X,
 * so with yaw=0 facing +Z, local +X is to the tank's left and local -X is right).
 */
export function computeFourCornerTerrainAlignment(
  x: number,
  z: number,
  yaw: number,
  halfWidth: number,
  halfLength: number,
  getGroundHeight: GroundHeightFn
): TerrainAlignmentResult {
  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);

  // Local (+Z forward) -> world (sinY, cosY)
  // Local (+X left)    -> world (cosY, -sinY)
  const fx = sinY * halfLength;
  const fz = cosY * halfLength;
  const lx = cosY * halfWidth;
  const lz = -sinY * halfWidth;

  const hFL = getGroundHeight(x + fx + lx, z + fz + lz);
  const hFR = getGroundHeight(x + fx - lx, z + fz - lz);
  const hRL = getGroundHeight(x - fx + lx, z - fz + lz);
  const hRR = getGroundHeight(x - fx - lx, z - fz - lz);

  const frontAvg = (hFL + hFR) * 0.5;
  const rearAvg = (hRL + hRR) * 0.5;
  const leftAvg = (hFL + hRL) * 0.5;
  const rightAvg = (hFR + hRR) * 0.5;

  const centerY = (hFL + hFR + hRL + hRR) * 0.25;
  // Positive local X rotation pitches nose (+Z) DOWN, so climbing uphill (frontAvg > rearAvg) is negative pitch
  const pitch = -Math.atan2(frontAvg - rearAvg, halfLength * 2);
  // Positive local Z rotation rolls +X (left) UP, so left higher than right is positive roll
  const roll = Math.atan2(leftAvg - rightAvg, halfWidth * 2);

  return { centerY, pitch, roll };
}

/**
 * Computes differential track linear velocities and road-wheel angular speeds.
 * When `linearSpeed === 0` and `yawRate !== 0`, left & right tracks counter-rotate
 * equally in opposite directions (true neutral-steer tank pivot).
 */
export function computeDifferentialTracks(
  linearSpeed: number,
  yawRate: number,
  trackGauge: number,
  wheelRadius: number
): DifferentialTrackResult {
  const halfGauge = trackGauge * 0.5;
  // Turning left (+yawRate around +Y) slows left track and speeds right track
  const leftSpeed = linearSpeed - yawRate * halfGauge;
  const rightSpeed = linearSpeed + yawRate * halfGauge;
  const invR = wheelRadius > 1e-4 ? 1 / wheelRadius : 1;
  return {
    leftSpeed,
    rightSpeed,
    leftWheelOmega: leftSpeed * invR,
    rightWheelOmega: rightSpeed * invR,
  };
}

export function createInitialSuspensionState(): SuspensionState {
  return {
    pitchOffset: 0,
    pitchVel: 0,
    rollOffset: 0,
    rollVel: 0,
    heaveOffset: 0,
    heaveVel: 0,
  };
}

/**
 * Advances a 2nd-order damped spring suspension for the armored hull:
 * - Pitch-back (nose up -> negative X rotation) on acceleration, nose-dive (positive X) on braking
 * - Lateral roll outward on turning
 * - Heavy recoil kickback impulse when main cannon fires
 * - Subtle high-frequency idle diesel/turbine thrum + low-frequency rolling suspension heave
 */
export function stepChassisSuspension(
  state: SuspensionState,
  input: SuspensionStepInput
): SuspensionState {
  const dt = Math.min(0.05, Math.max(0.0005, input.dt));

  // Target steady deflections from inertia (clamped for realistic armored weight)
  const targetPitch = Math.max(
    -0.11,
    Math.min(0.11, -input.linearAccel * 0.0115)
  );
  const targetRoll = Math.max(
    -0.09,
    Math.min(0.09, -input.turnRate * Math.min(1.6, Math.abs(input.forwardSpeed) * 0.14 + 0.35) * 0.055)
  );

  const idleThrum = Math.sin(input.enginePhase * 28.0) * 0.0045;
  const moveBounce = input.isMoving
    ? Math.sin(input.enginePhase * 7.8) * 0.022 * Math.min(1.4, Math.abs(input.forwardSpeed) * 0.16)
    : 0;
  const targetHeave = idleThrum + moveBounce;

  // Heavy tank torsion-bar spring stiffness & damping
  const kPitch = 36;
  const cPitch = 8.4;
  const kRoll = 42;
  const cRoll = 9.0;
  const kHeave = 54;
  const cHeave = 10.5;

  const pitchVel =
    state.pitchVel +
    input.recoilPitchImpulse +
    ((targetPitch - state.pitchOffset) * kPitch - state.pitchVel * cPitch) * dt;
  const pitchOffset = Math.max(
    -0.18,
    Math.min(0.18, state.pitchOffset + pitchVel * dt)
  );

  const rollVel =
    state.rollVel +
    ((targetRoll - state.rollOffset) * kRoll - state.rollVel * cRoll) * dt;
  const rollOffset = Math.max(
    -0.14,
    Math.min(0.14, state.rollOffset + rollVel * dt)
  );

  const heaveVel =
    state.heaveVel +
    ((targetHeave - state.heaveOffset) * kHeave - state.heaveVel * cHeave) * dt;
  const heaveOffset = Math.max(
    -0.16,
    Math.min(0.16, state.heaveOffset + heaveVel * dt)
  );

  return {
    pitchOffset,
    pitchVel,
    rollOffset,
    rollVel,
    heaveOffset,
    heaveVel,
  };
}

/**
 * Steps independent turret yaw & main barrel elevation with heavy angular-rate limits
 * and shortest-arc wrapping.
 */
export function stepTurretTracking(input: TurretStepInput): TurretStepResult {
  const dt = Math.min(0.05, Math.max(0.0005, input.dt));
  const minPitch = input.minPitch ?? -0.14;
  const maxPitch = input.maxPitch ?? 0.34;

  const yawErr = wrapAngleRad(input.targetYaw - input.currentYaw);
  const maxYawDelta = input.maxYawSpeed * dt;
  const yawStep = Math.max(-maxYawDelta, Math.min(maxYawDelta, yawErr));
  const yaw = wrapAngleRad(input.currentYaw + yawStep);

  const clampedTargetPitch = Math.max(minPitch, Math.min(maxPitch, input.targetPitch));
  const pitchErr = clampedTargetPitch - input.currentPitch;
  const maxPitchDelta = input.maxPitchSpeed * dt;
  const pitchStep = Math.max(-maxPitchDelta, Math.min(maxPitchDelta, pitchErr));
  const pitch = input.currentPitch + pitchStep;

  const remainingYawErr = wrapAngleRad(input.targetYaw - yaw);
  return {
    yaw,
    pitch,
    yawError: remainingYawErr,
    aligned: Math.abs(remainingYawErr) < 0.075,
  };
}

/**
 * Evaluates barrel recoil displacement (0..1) over time since firing:
 * rapid sharp kickback during first 0.08s, followed by heavy hydraulic return over 0.52s.
 */
export function computeBarrelRecoil(timeSinceFire: number): number {
  if (timeSinceFire < 0 || timeSinceFire > 0.65) return 0;
  if (timeSinceFire < 0.08) {
    const t = timeSinceFire / 0.08;
    // Fast ease-out kickback
    return 1 - (1 - t) * (1 - t);
  }
  const t = (timeSinceFire - 0.08) / 0.57;
  // Smooth critically-damped hydraulic slide return
  return Math.max(0, Math.pow(1 - t, 2.2));
}
