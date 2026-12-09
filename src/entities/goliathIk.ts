/**
 * Pure 2-Bone Analytical Bipedal Inverse Kinematics (IK), heavy Colossus Stomp Gait,
 * rotary autocannon spin-up inertia, and Vanguard measured bullet/mortar fire-cycle
 * math. Decoupled from Three.js for deterministic unit testing and allocation-free
 * 60 FPS execution.
 */

export interface BipedalLegIkInput {
  /** Hip socket in pelvis-local space (+X left, +Y up, +Z forward) */
  hipX: number;
  hipY: number;
  hipZ: number;
  /** Target ankle/foot position in pelvis-local space */
  targetX: number;
  targetY: number;
  targetZ: number;
  /** Upper thigh length (m) */
  thighLength: number;
  /** Lower shin length (m) */
  shinLength: number;
}

export interface BipedalLegIkSolution {
  /** Computed knee joint position in pelvis-local space (bends FORWARD along +Z) */
  kneeX: number;
  kneeY: number;
  kneeZ: number;
  /** Reachable ankle/foot position in pelvis-local space */
  footX: number;
  footY: number;
  footZ: number;
  /** True if target exceeded max leg extension and had to be clamped */
  clamped: boolean;
}

/**
 * Solves 2-bone analytical IK for a humanoid/bipedal war-mech leg where the knee
 * bends forward (+Z) in the sagittal plane passing through hip and foot.
 */
export function solveBipedalLegIK(input: BipedalLegIkInput): BipedalLegIkSolution {
  const { hipX, hipY, hipZ, targetX, targetY, targetZ, thighLength, shinLength } = input;

  const dx = targetX - hipX;
  const dy = targetY - hipY;
  const dz = targetZ - hipZ;

  const rawDist = Math.hypot(dx, dy, dz);
  const maxReach = (thighLength + shinLength) * 0.992;
  const minReach = Math.abs(thighLength - shinLength) + 0.15;

  let clamped = false;
  let dist = rawDist;
  let nx = 0;
  let ny = -1;
  let nz = 0;

  if (rawDist > 1e-5) {
    nx = dx / rawDist;
    ny = dy / rawDist;
    nz = dz / rawDist;
  }

  if (dist > maxReach) {
    dist = maxReach;
    clamped = true;
  } else if (dist < minReach) {
    dist = minReach;
    clamped = true;
  }

  const footX = hipX + nx * dist;
  const footY = hipY + ny * dist;
  const footZ = hipZ + nz * dist;

  // Law of cosines for distance along hip->foot axis and perpendicular knee bend height
  const cosAlpha = Math.max(
    -1,
    Math.min(
      1,
      (thighLength * thighLength + dist * dist - shinLength * shinLength) /
        (2 * thighLength * dist)
    )
  );
  const along = thighLength * cosAlpha;
  const perp = Math.sqrt(Math.max(0, thighLength * thighLength - along * along));

  // Forward bend pole vector in pelvis-local space (+Z, slightly upward)
  const poleX = 0;
  const poleY = 0.08;
  const poleZ = 1.0;

  // Project pole vector orthogonal to hip->foot unit vector (n)
  const dotNP = nx * poleX + ny * poleY + nz * poleZ;
  let bx = poleX - nx * dotNP;
  let by = poleY - ny * dotNP;
  let bz = poleZ - nz * dotNP;
  const bLen = Math.hypot(bx, by, bz);

  if (bLen > 1e-5) {
    bx /= bLen;
    by /= bLen;
    bz /= bLen;
  } else {
    bx = 0;
    by = 0;
    bz = 1;
  }

  return {
    kneeX: hipX + nx * along + bx * perp,
    kneeY: hipY + ny * along + by * perp,
    kneeZ: hipZ + nz * along + bz * perp,
    footX,
    footY,
    footZ,
    clamped,
  };
}

export interface ColossusGaitOutput {
  /** Normalized gait phase [0, 1): [0, 0.5) = left leg swings & slams, [0.5, 1) = right leg swings & slams */
  phase: number;
  /** Left foot forward offset along local +Z (m) */
  leftFootZ: number;
  /** Right foot forward offset along local +Z (m) */
  rightFootZ: number;
  /** Left foot lift height above ground (m) */
  leftFootLift: number;
  /** Right foot lift height above ground (m) */
  rightFootLift: number;
  /** Pelvis lateral weight shift (+X toward left stance foot, -X toward right stance foot) */
  hipShiftX: number;
  /** Pelvis vertical drop/heave (m) */
  hipHeaveY: number;
  /** Pelvis roll (rad) tilting toward stance leg */
  hipRoll: number;
  /** Upper torso counter-rotation yaw (rad) */
  torsoTwistY: number;
  /** Emitted once on the exact frame a foot slams onto the street */
  footstepImpact: 'left' | 'right' | null;
}

/**
 * Evaluates Goliath's slow, earth-shaking bipedal Colossus Stomp Gait.
 * Each half-cycle has a brief heavy weight-transfer dwell, deliberate high knee lift,
 * rapid weighty downward slam, and impact trigger.
 */
export function stepColossusGait(
  prevPhase: number,
  dt: number,
  cyclesPerSecond: number,
  strideLength = 6.2,
  stepLiftHeight = 3.1
): ColossusGaitOutput {
  const safeDt = Math.min(0.05, Math.max(0, dt));
  const rawNext = prevPhase + safeDt * Math.max(0, cyclesPerSecond);
  const phase = ((rawNext % 1) + 1) % 1;

  // Detect foot-slam impact crossings at phase = 0.44 (left slams) and 0.94 (right slams)
  let footstepImpact: 'left' | 'right' | null = null;
  const crossed = (mark: number) => {
    if (prevPhase <= rawNext) {
      return prevPhase < mark && rawNext >= mark;
    }
    return false;
  };
  if (crossed(0.44) || crossed(1.44)) {
    footstepImpact = 'left';
  } else if (crossed(0.94) || crossed(1.94)) {
    footstepImpact = 'right';
  }

  const evalLeg = (localT: number): { z: number; lift: number } => {
    // [0.00, 0.44]: heavy swing phase with deliberate lift & sharp stomp drop
    // [0.44, 1.00]: planted stance phase sliding backward from +stride/2 to -stride/2
    if (localT < 0.44) {
      const u = localT / 0.44;
      // Ease-in-out forward swing, slightly front-loaded before slam
      const swingCurve = u < 0.72
        ? Math.sin((u / 0.72) * Math.PI * 0.5) * 0.92
        : 0.92 + ((u - 0.72) / 0.28) * 0.08;
      const z = (-0.5 + swingCurve) * strideLength;
      // Asymmetric lift: heavy rise, heavier fast downward slam at u -> 1
      const lift =
        u < 0.62
          ? Math.sin((u / 0.62) * Math.PI * 0.5) * stepLiftHeight
          : Math.pow(Math.cos(((u - 0.62) / 0.38) * Math.PI * 0.5), 1.45) * stepLiftHeight;
      return { z, lift };
    }
    const stanceU = (localT - 0.44) / 0.56;
    return {
      z: (0.5 - stanceU) * strideLength,
      lift: 0,
    };
  };

  const left = evalLeg(phase);
  const right = evalLeg((phase + 0.5) % 1);

  // Lateral weight shift: shift hips onto the planted right foot (-X) while left swings, and vice versa
  const weightWave = Math.sin(phase * Math.PI * 2);
  const hipShiftX = -weightWave * 1.15;
  const hipRoll = weightWave * 0.055;

  // Vertical double-frequency heave: slight rise mid-step, heavy compression right after foot slam
  const doubleWave = Math.sin(phase * Math.PI * 4 - 0.4);
  const hipHeaveY = doubleWave * 0.42;

  // Counter-rotating torso twist (opposite to pelvis/leg swing)
  const torsoTwistY = -Math.cos(phase * Math.PI * 2) * 0.16;

  return {
    phase,
    leftFootZ: left.z,
    rightFootZ: right.z,
    leftFootLift: left.lift,
    rightFootLift: right.lift,
    hipShiftX,
    hipHeaveY,
    hipRoll,
    torsoTwistY,
    footstepImpact,
  };
}

/**
 * Advances rotary minigun spin-up speed [0..1] with heavy 0.5s spin-up inertia
 * and slower 0.9s momentum spin-down.
 */
export function stepRotarySpinUp(
  currentSpin: number,
  triggerHeld: boolean,
  dt: number
): { spin: number; canFire: boolean } {
  const safeDt = Math.min(0.05, Math.max(0, dt));
  const next = triggerHeld
    ? Math.min(1, currentSpin + safeDt / 0.5)
    : Math.max(0, currentSpin - safeDt / 0.9);
  return {
    spin: next,
    canFire: triggerHeld && next >= 0.96,
  };
}

export interface VanguardWeaponTimers {
  bulletCooldown: number;
  burstRemaining: number;
  burstShotTimer: number;
  mortarCooldown: number;
}

export interface VanguardWeaponEvents {
  timers: VanguardWeaponTimers;
  fireBullet: boolean;
  fireMortar: boolean;
}

/**
 * Measured dual-weapon fire controller for Vanguard tanks in Protocole AEGIS:
 * - Fires disciplined 3-round ballistic bursts every ~2.1s at medium range
 * - Launches measured arcing high-explosive mortar shells every ~5.2s at long/medium range
 */
export function stepVanguardMeasuredWeapons(
  timers: VanguardWeaponTimers,
  dt: number,
  targetDist: number,
  bulletRange = 92,
  mortarMinRange = 28,
  mortarMaxRange = 148
): VanguardWeaponEvents {
  const safeDt = Math.min(0.05, Math.max(0, dt));
  let { bulletCooldown, burstRemaining, burstShotTimer, mortarCooldown } = timers;
  let fireBullet = false;
  let fireMortar = false;

  bulletCooldown = Math.max(0, bulletCooldown - safeDt);
  mortarCooldown = Math.max(0, mortarCooldown - safeDt);

  // Measured 3-round ballistic burst
  if (burstRemaining > 0) {
    burstShotTimer -= safeDt;
    if (burstShotTimer <= 0 && targetDist <= bulletRange) {
      fireBullet = true;
      burstRemaining--;
      burstShotTimer = 0.22; // measured 0.22s spacing between rounds in a 3-round burst
    }
  } else if (bulletCooldown <= 0 && targetDist <= bulletRange) {
    fireBullet = true;
    burstRemaining = 2; // 1 fired now + 2 more = 3-round measured burst
    burstShotTimer = 0.22;
    bulletCooldown = 2.15; // measured pause between bursts
  }

  // Measured arcing mortar salvo
  if (
    mortarCooldown <= 0 &&
    targetDist >= mortarMinRange &&
    targetDist <= mortarMaxRange
  ) {
    fireMortar = true;
    mortarCooldown = 5.2; // measured artillery reload cadence
  }

  return {
    timers: { bulletCooldown, burstRemaining, burstShotTimer, mortarCooldown },
    fireBullet,
    fireMortar,
  };
}
