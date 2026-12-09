/**
 * Pure 2-Bone Analytical Inverse Kinematics (IK) solver for heavy quadruped legs.
 * Decoupled from Three.js scene objects so it can be unit-tested deterministically
 * and executed allocation-free at 60 FPS across 12+ Sappers.
 */

export interface LegIkInput {
  /** Hip pivot position in chassis-local space */
  hipX: number;
  hipY: number;
  hipZ: number;
  /** Target foot position in chassis-local space */
  targetX: number;
  targetY: number;
  targetZ: number;
  /** Upper femur bone length */
  femurLength: number;
  /** Lower tibia + clamp bone length */
  tibiaLength: number;
  /** Knee bends upward (+1 for arachnid/industrial spider-quadruped arch) */
  bendUp?: boolean;
}

export interface LegIkSolution {
  /** Rotation around Y axis to point the leg plane toward the target (radians, +X = 0, +Z = -PI/2 or atan2(dz, dx)) */
  hipYaw: number;
  /** Angle of femur in the vertical leg plane relative to horizontal (+Y is positive pitch upward) */
  femurPitch: number;
  /** Interior flexion angle at the knee joint relative to femur extension (negative = bends downward) */
  kneePitch: number;
  /** Computed knee joint coordinates in chassis-local space */
  kneeX: number;
  kneeY: number;
  kneeZ: number;
  /** Clamped reachable foot coordinates in chassis-local space */
  footX: number;
  footY: number;
  footZ: number;
  /** True if target exceeded max reach and had to be clamped */
  clamped: boolean;
}

/**
 * Solves 2-bone analytical IK in a vertical plane passing through the hip and target foot.
 * The industrial Sapper leg arches upward at the knee ("spider/crab-quadruped" silhouette)
 * so `bendUp` defaults to `true`.
 */
export function solveTwoBoneLegIK(input: LegIkInput): LegIkSolution {
  const {
    hipX,
    hipY,
    hipZ,
    targetX,
    targetY,
    targetZ,
    femurLength,
    tibiaLength,
    bendUp = true,
  } = input;

  const dx = targetX - hipX;
  const dy = targetY - hipY;
  const dz = targetZ - hipZ;

  // Horizontal projection distance in XZ plane
  const horizRaw = Math.hypot(dx, dz);
  const horiz = Math.max(0.0001, horizRaw);

  // Direction unit vector in XZ plane (yaw aligns local +X of hipPivot toward foot)
  const dirX = horizRaw > 0.0001 ? dx / horizRaw : 1;
  const dirZ = horizRaw > 0.0001 ? dz / horizRaw : 0;
  // In Three.js right-handed coords, rotating local +X by yaw around +Y yields (cos(yaw), 0, -sin(yaw))
  const hipYaw = Math.atan2(-dirZ, dirX);

  const maxReach = (femurLength + tibiaLength) * 0.992;
  const minReach = Math.abs(femurLength - tibiaLength) + 0.06;

  const rawDist = Math.hypot(horiz, dy);
  let dist = rawDist;
  let clamped = false;
  if (dist > maxReach) {
    dist = maxReach;
    clamped = true;
  } else if (dist < minReach) {
    dist = minReach;
    clamped = true;
  }

  // Scale planar vector (horiz, dy) if distance was clamped
  const scale = rawDist > 0.0001 ? dist / rawDist : 1;
  const pHoriz = horiz * scale;
  const pY = dy * scale;

  // Law of cosines for shoulder (femur) and knee angles
  const cosShoulderOffset = clampUnit(
    (femurLength * femurLength + dist * dist - tibiaLength * tibiaLength) /
      (2 * femurLength * dist)
  );
  const cosKneeInterior = clampUnit(
    (femurLength * femurLength + tibiaLength * tibiaLength - dist * dist) /
      (2 * femurLength * tibiaLength)
  );

  const baseAngle = Math.atan2(pY, pHoriz);
  const shoulderOffset = Math.acos(cosShoulderOffset);
  const kneeInterior = Math.acos(cosKneeInterior);

  // If knee arches upward (above line from hip to foot), add shoulderOffset and bend knee downward
  const femurPitch = bendUp
    ? baseAngle + shoulderOffset
    : baseAngle - shoulderOffset;
  const kneePitch = bendUp
    ? -(Math.PI - kneeInterior)
    : Math.PI - kneeInterior;

  // Reconstruct exact 3D knee & foot coordinates in chassis-local space
  const kneePlanarH = Math.cos(femurPitch) * femurLength;
  const kneePlanarY = Math.sin(femurPitch) * femurLength;

  const tibiaWorldPitch = femurPitch + kneePitch;
  const footPlanarH = kneePlanarH + Math.cos(tibiaWorldPitch) * tibiaLength;
  const footPlanarY = kneePlanarY + Math.sin(tibiaWorldPitch) * tibiaLength;

  return {
    hipYaw,
    femurPitch,
    kneePitch,
    kneeX: hipX + dirX * kneePlanarH,
    kneeY: hipY + kneePlanarY,
    kneeZ: hipZ + dirZ * kneePlanarH,
    footX: hipX + dirX * footPlanarH,
    footY: hipY + footPlanarY,
    footZ: hipZ + dirZ * footPlanarH,
    clamped,
  };
}

function clampUnit(v: number): number {
  if (v > 1) return 1;
  if (v < -1) return -1;
  return v;
}
