/**
 * Pure, deterministic hydrofoil physics, layered Gerstner-style wave heightfield,
 * floating-to-foiling lift dynamics, carving roll banking, and curved rocket salvo trajectories
 * for the OBSIDIAN "MANTA" stealth hydrofoil attack craft (140 PV).
 *
 * Shared identically between MantaModel.ts (CPU buoyancy & foil physics),
 * MantaShowcase.tsx (GLSL water surface shader), and unit tests.
 */

export interface WaveSample {
  height: number;
  slopeX: number;
  slopeZ: number;
}

export interface HydrofoilDynamicsInput {
  speed: number;
  maxSpeed: number;
  turnRate: number; // rad/s (positive = turning left / CCW)
  waveHeight: number;
  waveSlopeX: number;
  waveSlopeZ: number;
  headingYaw: number;
  empSlowed?: boolean;
  foilHeight?: number; // Lift height above mean waterline when fully foiling (default 1.38m)
}

export interface HydrofoilDynamicsOutput {
  foilFactor: number; // 0 = floating in water, 1 = fully airborne on hydrofoil blades
  hullY: number; // World Y of hull waterline reference
  pitch: number; // Radians (+nose up / -nose down)
  roll: number; // Radians (inward carving bank, clamped to +-35 deg)
  sprayIntensity: number; // 0..1 intensity of hydrofoil spray plumes
  wakeIntensity: number; // 0..1 intensity of foaming V-wake ribbon
}

export const MANTA_MAX_CARVE_ROLL_RAD = (35 * Math.PI) / 180; // 35° aggressive inward banking
export const MANTA_FOIL_TAKEOFF_SPEED = 8.5; // Speed where hydrofoils begin lifting hull
export const MANTA_FOIL_FULL_SPEED = 20.0; // Speed where hull rides fully on foils

/**
 * Multi-directional layered wave height function synchronized with the GLSL harbor water shader.
 */
export function getWaveHeight(
  x: number,
  z: number,
  t: number,
  chopScale = 1.0
): number {
  const amp = Math.max(0, chopScale);
  if (amp <= 0.0001) return 0;

  const w1 = Math.sin(x * 0.14 + z * 0.08 + t * 1.85) * 0.34;
  const w2 = Math.sin(-x * 0.09 + z * 0.17 + t * 2.35 + 1.1) * 0.22;
  const w3 = Math.cos(x * 0.27 - z * 0.21 + t * 3.15 + 2.4) * 0.11;
  const w4 = Math.sin((x + z) * 0.42 - t * 4.1) * 0.045;
  return (w1 + w2 + w3 + w4) * amp;
}

/**
 * Samples both wave elevation and analytical surface slopes (dH/dx, dH/dz) for authentic hull pitching/rolling.
 */
export function sampleWaveField(
  x: number,
  z: number,
  t: number,
  chopScale = 1.0
): WaveSample {
  const amp = Math.max(0, chopScale);
  if (amp <= 0.0001) {
    return { height: 0, slopeX: 0, slopeZ: 0 };
  }

  const p1 = x * 0.14 + z * 0.08 + t * 1.85;
  const p2 = -x * 0.09 + z * 0.17 + t * 2.35 + 1.1;
  const p3 = x * 0.27 - z * 0.21 + t * 3.15 + 2.4;
  const p4 = (x + z) * 0.42 - t * 4.1;

  const height =
    (Math.sin(p1) * 0.34 +
      Math.sin(p2) * 0.22 +
      Math.cos(p3) * 0.11 +
      Math.sin(p4) * 0.045) *
    amp;

  const c1 = Math.cos(p1) * 0.34;
  const c2 = Math.cos(p2) * 0.22;
  const s3 = -Math.sin(p3) * 0.11;
  const c4 = Math.cos(p4) * 0.045;

  const slopeX = (c1 * 0.14 - c2 * 0.09 + s3 * 0.27 + c4 * 0.42) * amp;
  const slopeZ = (c1 * 0.08 + c2 * 0.17 - s3 * 0.21 + c4 * 0.42) * amp;

  return { height, slopeX, slopeZ };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes physically grounded Floating-to-Foiling transition dynamics:
 * - Low speed (`IDLE_FLOATING`): sits deep in the chop, bobbing & pitching with waves.
 * - High speed (`FOIL_SPRINT` / `SLALOM_CARVE`): smoothly rises onto its submerged hydrofoil
 *   struts above the chop, stabilizes vertically, and banks aggressively inward (up to 35°) on turns.
 * - EMP disrupted: hydrofoil control destabilizes and craft drops back into heavy water drag.
 */
export function computeHydrofoilDynamics(
  input: HydrofoilDynamicsInput
): HydrofoilDynamicsOutput {
  const safeMax = Math.max(1, input.maxSpeed);
  const effectiveSpeed = Math.max(0, input.speed);
  const speedRatio = clamp(effectiveSpeed / safeMax, 0, 1.5);

  const rawFoil = smoothstep(
    MANTA_FOIL_TAKEOFF_SPEED,
    MANTA_FOIL_FULL_SPEED,
    effectiveSpeed
  );
  const foilFactor = input.empSlowed ? rawFoil * 0.18 : rawFoil;

  const targetFoilHeight = input.foilHeight ?? 1.42;

  // Floating sits slightly recessed in water; foiling lifts cleanly above chop and dampens wave heave by 78%
  const floatHullY = input.waveHeight - 0.12;
  const foilHullY = targetFoilHeight + input.waveHeight * 0.22;
  const hullY = floatHullY + (foilHullY - floatHullY) * foilFactor;

  // Project world wave slope onto craft's forward (+sin(yaw), +cos(yaw)) & right (+cos(yaw), -sin(yaw)) axes
  const fx = Math.sin(input.headingYaw);
  const fz = Math.cos(input.headingYaw);
  const rx = Math.cos(input.headingYaw);
  const rz = -Math.sin(input.headingYaw);

  const forwardSlope = input.waveSlopeX * fx + input.waveSlopeZ * fz;
  const sideSlope = input.waveSlopeX * rx + input.waveSlopeZ * rz;

  // Slight bow-up trim when accelerating onto foils, leveling out smoothly at top speed
  const takeoffTrim = Math.sin(foilFactor * Math.PI) * 0.085;
  const wavePitchCoupling = 1 - foilFactor * 0.76;
  const pitch = clamp(
    -forwardSlope * 0.95 * wavePitchCoupling - takeoffTrim - speedRatio * 0.02,
    -0.28,
    0.26
  );

  // Aggressive inward carving roll (motorcycle/hydrofoil banking into turns up to 35°)
  const carveBank = clamp(
    -input.turnRate * (0.28 + foilFactor * 0.36) * clamp(speedRatio, 0.25, 1.25),
    -MANTA_MAX_CARVE_ROLL_RAD,
    MANTA_MAX_CARVE_ROLL_RAD
  );
  const waveRoll = sideSlope * 0.85 * (1 - foilFactor * 0.82);
  const roll = clamp(
    carveBank + waveRoll,
    -MANTA_MAX_CARVE_ROLL_RAD,
    MANTA_MAX_CARVE_ROLL_RAD
  );

  const sprayIntensity = clamp(
    speedRatio * 0.72 + foilFactor * 0.38 + Math.abs(carveBank) * 0.45,
    0,
    1.25
  );
  const wakeIntensity = clamp(speedRatio * 0.85 + foilFactor * 0.25, 0.08, 1.2);

  return {
    foilFactor,
    hullY,
    pitch,
    roll,
    sprayIntensity,
    wakeIntensity,
  };
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * Evaluates a curved-arc micro-rocket position & tangent direction at normalized flight progress t in [0, 1].
 * Creates dramatic upward-popping, lateral-curving plasma micro-rocket trajectories from the dorsal pod onto shore targets.
 */
export function evaluateCurvedRocketTrajectory(
  start: Vec3Like,
  target: Vec3Like,
  lateralArc: number,
  apexHeight: number,
  tRaw: number
): { pos: Vec3Like; dir: Vec3Like } {
  const t = clamp(tRaw, 0, 1);
  const inv = 1 - t;

  const dx = target.x - start.x;
  const dz = target.z - start.z;
  const horizDist = Math.hypot(dx, dz) || 1;
  const perpX = -dz / horizDist;
  const perpZ = dx / horizDist;

  // Quadratic Bezier control point lifted skyward and fanned slightly outward
  const ctrlX = (start.x + target.x) * 0.5 + perpX * lateralArc;
  const ctrlY = Math.max(start.y, target.y) + apexHeight;
  const ctrlZ = (start.z + target.z) * 0.5 + perpZ * lateralArc;

  const x = inv * inv * start.x + 2 * inv * t * ctrlX + t * t * target.x;
  const y = inv * inv * start.y + 2 * inv * t * ctrlY + t * t * target.y;
  const z = inv * inv * start.z + 2 * inv * t * ctrlZ + t * t * target.z;

  // Exact analytical derivative of Quadratic Bezier for tangent alignment
  const vx = 2 * inv * (ctrlX - start.x) + 2 * t * (target.x - ctrlX);
  const vy = 2 * inv * (ctrlY - start.y) + 2 * t * (target.y - ctrlY);
  const vz = 2 * inv * (ctrlZ - start.z) + 2 * t * (target.z - ctrlZ);
  const vLen = Math.hypot(vx, vy, vz) || 1;

  return {
    pos: { x, y, z },
    dir: { x: vx / vLen, y: vy / vLen, z: vz / vLen },
  };
}
