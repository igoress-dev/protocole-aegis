/**
 * Pure, framework-agnostic 360° spherical RTS/drone camera mathematics.
 * Decoupled from Three.js for deterministic unit testing and AAA tactical feel:
 * - Unbounded 360° yaw orbit with shortest-angle interpolation
 * - Logarithmic zoom (45m–420m) with cursor-anchored zoom-to-point
 * - Smart altitude-to-pitch curve (low cinematic angle up close, tactical overview high up)
 * - Camera-relative ground panning with smooth arena boundary clamping
 */

export interface TacticalCameraState {
  focusX: number;
  focusY: number;
  focusZ: number;
  yaw: number;      // radians, unbounded for seamless 360° rotation
  pitch: number;    // radians above ground plane (MIN_PITCH..MAX_PITCH)
  distance: number; // spherical distance from focus pivot (MIN_DISTANCE..MAX_DISTANCE)
}

export const CAMERA_LIMITS = {
  minDistance: 48,
  maxDistance: 440,
  defaultDistance: 268,
  minPitch: 0.30,       // ~17° cinematic low street-level angle
  maxPitch: 1.44,       // ~82.5° near top-down tactical overview
  defaultPitch: 0.72,   // ~41° aerial drone view (~178m altitude)
  defaultYaw: -0.68,
  maxFocusRadius: 270,
  minFov: 44,
  maxFov: 54,
} as const;

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Normalizes any angle to [0, 2π) for compass heading display (0° = North).
 */
export function normalizeAngle0To2Pi(angleRad: number): number {
  const twoPi = Math.PI * 2;
  return ((angleRad % twoPi) + twoPi) % twoPi;
}

/**
 * Returns shortest signed angular delta in [-π, π] from `from` to `to`.
 */
export function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/**
 * Clamps horizontal camera focus smoothly inside a circular Paris tactical perimeter.
 */
export function clampFocusToArena(
  x: number,
  z: number,
  maxRadius = CAMERA_LIMITS.maxFocusRadius
): { x: number; z: number } {
  const dist = Math.hypot(x, z);
  if (dist <= maxRadius || dist === 0) {
    return { x, z };
  }
  const scale = maxRadius / dist;
  return { x: x * scale, z: z * scale };
}

/**
 * Computes logarithmic zoom target distance from a normalized wheel delta.
 * Exponential scaling guarantees identical perceived zoom speed at 50m and 400m.
 */
export function applyLogarithmicZoom(
  currentDistance: number,
  normalizedWheelDelta: number,
  sensitivity = 0.00145
): number {
  const clampedDelta = clamp(normalizedWheelDelta, -260, 260);
  const factor = Math.exp(clampedDelta * sensitivity);
  return clamp(
    currentDistance * factor,
    CAMERA_LIMITS.minDistance,
    CAMERA_LIMITS.maxDistance
  );
}

/**
 * Computes the ideal tactical pitch angle for a given zoom distance:
 * - Close zoom (~50m): lower dramatic angle (~26°) to inspect 3D mechs & Eiffel Tower
 * - Far zoom (~420m): elevated strategic angle (~62°) for whole-sector command
 */
export function computeSmartPitchForDistance(distance: number): number {
  const t = clamp(
    (distance - CAMERA_LIMITS.minDistance) /
      (CAMERA_LIMITS.maxDistance - CAMERA_LIMITS.minDistance),
    0,
    1
  );
  // Smoothstep curve for graceful pitch bend
  const eased = t * t * (3 - 2 * t);
  const lowPitch = 0.44;  // ~25°
  const highPitch = 1.08; // ~62°
  return lowPitch + (highPitch - lowPitch) * eased;
}

/**
 * Blends user's current pitch gently toward the smart zoom pitch curve on zoom events
 * while respecting manual orbit tilt overrides.
 */
export function blendPitchOnZoom(
  currentPitch: number,
  newDistance: number,
  blendWeight = 0.22
): number {
  const smart = computeSmartPitchForDistance(newDistance);
  const blended = currentPitch + (smart - currentPitch) * blendWeight;
  return clamp(blended, CAMERA_LIMITS.minPitch, CAMERA_LIMITS.maxPitch);
}

/**
 * Shifts the camera focus point proportionally toward the hovered ground point
 * during zoom-in so the inspected rooftop or enemy stays anchored under the cursor.
 */
export function computeZoomToCursorFocus(
  focusX: number,
  focusZ: number,
  cursorWorldX: number,
  cursorWorldZ: number,
  oldDistance: number,
  newDistance: number
): { x: number; z: number } {
  if (oldDistance <= 0) return { x: focusX, z: focusZ };
  const zoomRatio = newDistance / oldDistance;
  // When zooming IN (zoomRatio < 1), pull focus toward cursor; zooming OUT pulls slightly back
  const pull = clamp(1 - zoomRatio, -0.35, 0.45);
  const nextX = focusX + (cursorWorldX - focusX) * pull;
  const nextZ = focusZ + (cursorWorldZ - focusZ) * pull;
  return clampFocusToArena(nextX, nextZ);
}

/**
 * Converts spherical camera state (focus, yaw, pitch, distance) to 3D world eye position.
 * Altitude above focus = distance * sin(pitch); horizontal radius = distance * cos(pitch).
 */
export function sphericalToEyePosition(state: TacticalCameraState): {
  x: number;
  y: number;
  z: number;
  altitude: number;
} {
  const horiz = state.distance * Math.cos(state.pitch);
  const altitude = state.distance * Math.sin(state.pitch);
  const x = state.focusX + Math.sin(state.yaw) * horiz;
  const z = state.focusZ + Math.cos(state.yaw) * horiz;
  const y = state.focusY + altitude;
  return { x, y, z, altitude };
}

/**
 * Dynamic subtle FOV breathing: tighter telephoto feel when zoomed in,
 * slightly wider tactical command FOV when zoomed out.
 */
export function computeDynamicFov(distance: number): number {
  const t = clamp(
    (distance - CAMERA_LIMITS.minDistance) /
      (CAMERA_LIMITS.maxDistance - CAMERA_LIMITS.minDistance),
    0,
    1
  );
  return CAMERA_LIMITS.minFov + (CAMERA_LIMITS.maxFov - CAMERA_LIMITS.minFov) * t;
}

/**
 * Computes camera-relative XZ ground pan displacement for keyboard movement.
 */
export function computeCameraRelativePan(
  yaw: number,
  moveForward: number,
  moveRight: number,
  distance: number,
  dt: number
): { dx: number; dz: number } {
  if (moveForward === 0 && moveRight === 0) return { dx: 0, dz: 0 };
  const norm = Math.hypot(moveForward, moveRight) || 1;
  const nf = moveForward / norm;
  const nr = moveRight / norm;
  // Pan speed scales linearly with distance so screen-space scroll velocity stays constant
  const speed = (65 + distance * 0.72) * dt;
  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  return {
    dx: (forwardX * nf + rightX * nr) * speed,
    dz: (forwardZ * nf + rightZ * nr) * speed,
  };
}

/**
 * Returns compass heading in degrees [0, 360) where 0° = looking North (-Z),
 * 90° = East (+X), 180° = South (+Z), 270° = West (-X).
 */
export function yawToHeadingDegrees(yaw: number): number {
  // When yaw = 0, camera is at +Z looking toward -Z (North = 0°)
  const deg = (normalizeAngle0To2Pi(-yaw) * 180) / Math.PI;
  return Math.round(deg) % 360;
}

export type AutoCameraMode = 'auto-tactical' | 'auto-cinematic' | 'free-rts';

export const CAMERA_FOLLOW_SPEED_RANGE = {
  min: 0.25,
  max: 1.5,
  step: 0.05,
} as const;

/** Default "Moyen" camera & drone follow speed — calm, cinematic, zero jitter. */
export const DEFAULT_CAMERA_FOLLOW_SPEED = 0.65;

export function getCameraSpeedLabel(speed: number): string {
  const s = clamp(speed, CAMERA_FOLLOW_SPEED_RANGE.min, CAMERA_FOLLOW_SPEED_RANGE.max);
  if (s <= 0.4) return 'Très lent';
  if (s <= 0.55) return 'Lent';
  if (s <= 0.85) return 'Moyen';
  if (s <= 1.15) return 'Dynamique';
  return 'Rapide';
}

export interface AutoCameraDampingProfile {
  springHalfLife: number;
  rotRate: number;
  yawAlignRate: number;
  zoomRate: number;
  droneTrackRate: number;
}

/**
 * Maps user cameraFollowSpeed [0.25..1.50] (default 0.65 = Moyen) into smooth,
 * critically-damped half-life & angular tracking rates for follow & drone rigs.
 */
export function computeAutoCameraDamping(
  mode: AutoCameraMode,
  followSpeed: number
): AutoCameraDampingProfile {
  const s = clamp(
    followSpeed,
    CAMERA_FOLLOW_SPEED_RANGE.min,
    CAMERA_FOLLOW_SPEED_RANGE.max
  );
  // Normalized 0..1 across slider range (0.65 sits cleanly in the middle-calm zone)
  const t =
    (s - CAMERA_FOLLOW_SPEED_RANGE.min) /
    (CAMERA_FOLLOW_SPEED_RANGE.max - CAMERA_FOLLOW_SPEED_RANGE.min);

  const isCine = mode === 'auto-cinematic';
  // Higher half-life = calmer, slower camera glide (Moyen ~0.48s tactical / ~0.38s cinematic)
  const springHalfLife = isCine
    ? 0.64 - t * 0.46
    : 0.78 - t * 0.54;
  const rotRate = 2.4 + t * 5.8;
  const yawAlignRate = 0.85 + t * 2.4;
  const zoomRate = 2.6 + t * 5.2;
  const droneTrackRate = 2.5 + t * 4.2;

  return {
    springHalfLife: clamp(springHalfLife, 0.16, 0.9),
    rotRate,
    yawAlignRate,
    zoomRate,
    droneTrackRate,
  };
}

export function nextCameraMode(current: AutoCameraMode): AutoCameraMode {
  if (current === 'auto-tactical') return 'auto-cinematic';
  if (current === 'auto-cinematic') return 'free-rts';
  return 'auto-tactical';
}

export interface SpringScalarState {
  value: number;
  velocity: number;
}

/**
 * Exact, unconditionally stable Critically Damped Spring-Damper (Ryan Juckett / GDC standard).
 * Converges to `target` smoothly in `halfLife` seconds with zero overshoot and organic momentum.
 */
export function stepCriticallyDampedSpring(
  current: number,
  velocity: number,
  target: number,
  halfLife: number,
  dt: number
): SpringScalarState {
  const safeDt = clamp(dt, 0, 0.08);
  if (safeDt <= 1e-6) return { value: current, velocity };
  const safeHalfLife = Math.max(0.02, halfLife);
  // Natural angular frequency omega derived from half-life for critical damping (zeta = 1)
  const omega = (2 * Math.LN2) / safeHalfLife;
  const x = current - target;
  const expTerm = Math.exp(-omega * safeDt);
  const nextX = (x + (velocity + omega * x) * safeDt) * expTerm;
  const nextVel = (velocity - (velocity + omega * x) * omega * safeDt) * expTerm;
  return {
    value: target + nextX,
    velocity: nextVel,
  };
}

export interface AutoFollowInput {
  mode: AutoCameraMode;
  droneX: number;
  droneZ: number;
  droneVx: number;
  droneVz: number;
  droneYaw: number;
  cursorX: number;
  cursorZ: number;
  currentYaw: number;
  userZoomOffset: number;
  placingTurret: boolean;
  bossPos: { x: number; z: number } | null;
}

export interface AutoFollowOutput {
  focusX: number;
  focusZ: number;
  targetDistance: number;
  targetPitch: number;
  targetYaw: number | null; // null = keep user's current manual yaw
  targetFov: number;
}

/**
 * Computes AAA predictive look-ahead framing, speed-reactive altitude/pitch breathing,
 * and dynamic threat framing for the two Auto-Follow camera rigs.
 */
export function computeAutoFollowCameraTarget(
  input: AutoFollowInput
): AutoFollowOutput {
  const speed = Math.hypot(input.droneVx, input.droneVz);
  const speedNorm = clamp(speed / 95, 0, 1);

  if (input.mode === 'auto-cinematic') {
    // Low dramatic 3/4 trailing chase camera (inspired by Ace Combat / Rome & Paris drone flyovers)
    const leadX = input.droneVx * 0.48 + (input.cursorX - input.droneX) * 0.24;
    const leadZ = input.droneVz * 0.48 + (input.cursorZ - input.droneZ) * 0.24;
    let rawFocusX = input.droneX + clamp(leadX, -58, 58);
    let rawFocusZ = input.droneZ + clamp(leadZ, -58, 58);

    // Subtle 14% framing pull toward Boss Goliath or HQ when nearby
    if (input.bossPos) {
      rawFocusX = rawFocusX * 0.84 + input.bossPos.x * 0.16;
      rawFocusZ = rawFocusZ * 0.84 + input.bossPos.z * 0.16;
    }

    const clamped = clampFocusToArena(rawFocusX, rawFocusZ);

    // Smoothly align camera behind Kestrel heading when cruising (> 10 m/s), hold steady when hovering
    let targetYaw: number | null = null;
    if (speed > 10 && !input.placingTurret) {
      // Kestrel forward vector is (+sin(yaw), +cos(yaw)); eye behind drone is at yaw + PI (offset slightly 16° for 3/4 drama)
      targetYaw = input.droneYaw + Math.PI + 0.24;
    }

    const baseDist = input.placingTurret ? 210 : 148 - speedNorm * 18;
    const targetDistance = clamp(
      baseDist + input.userZoomOffset,
      CAMERA_LIMITS.minDistance + 18,
      320
    );
    const targetPitch = input.placingTurret
      ? 0.72
      : clamp(0.50 - speedNorm * 0.08, 0.36, 0.78);
    const targetFov = input.placingTurret ? 49 : 51 + speedNorm * 6;

    return {
      focusX: clamped.x,
      focusZ: clamped.z,
      targetDistance,
      targetPitch,
      targetYaw,
      targetFov,
    };
  }

  // Default AUTO · POURSUITE DYNAMIQUE (Helldivers 2 / AirMech tactical hybrid):
  // Keeps full tactical readability while fluidly following Kestrel with cursor & velocity look-ahead
  const lookAheadX = input.droneVx * 0.36 + (input.cursorX - input.droneX) * 0.28;
  const lookAheadZ = input.droneVz * 0.36 + (input.cursorZ - input.droneZ) * 0.28;

  // Softly anchor 18% toward HQ center so the Eiffel Tower / monument stays grounded in frame
  let rawFocusX = (input.droneX + clamp(lookAheadX, -52, 52)) * 0.84;
  let rawFocusZ = (input.droneZ + clamp(lookAheadZ, -52, 52)) * 0.84;

  if (input.bossPos && !input.placingTurret) {
    rawFocusX = rawFocusX * 0.86 + input.bossPos.x * 0.14;
    rawFocusZ = rawFocusZ * 0.86 + input.bossPos.z * 0.14;
  }

  const clamped = clampFocusToArena(rawFocusX, rawFocusZ);

  // Speed-reactive breathing: dips closer on fast strafes, rises slightly when placing turrets
  const baseDist = input.placingTurret ? 255 : 228 - speedNorm * 34;
  const targetDistance = clamp(
    baseDist + input.userZoomOffset,
    CAMERA_LIMITS.minDistance + 24,
    370
  );
  const targetPitch = input.placingTurret
    ? 0.78
    : clamp(0.68 - speedNorm * 0.10, 0.48, 0.88);
  const targetFov = computeDynamicFov(targetDistance) + speedNorm * 3.2;

  return {
    focusX: clamped.x,
    focusZ: clamped.z,
    targetDistance,
    targetPitch,
    targetYaw: null, // Respects user's chosen orbit angle!
    targetFov,
  };
}

