export interface StormWaveSample {
  height: number;
  slopeX: number;
  slopeZ: number;
}

export interface TerrainHeightSample {
  height: number;
  slopeX: number;
  slopeZ: number;
  isLand: boolean;
  isRamp: boolean;
}

export interface LeviathanKinematicsInput {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  waveTime: number;
  waveHeightScale: number; // 0.0 .. 2.0 (default 1.0)
  waterY: number;
  terrainHeight: number;
  terrainSlopeX: number;
  terrainSlopeZ: number;
  recoilPitchImpulse: number; // transient rock-back angle (radians)
  forceTreadDeploy?: boolean;
}

export interface LeviathanKinematicsOutput {
  hullY: number;
  pitch: number;
  roll: number;
  treadDeploy: number; // 0 = partially retracted naval cruise, 1 = fully extended crawler treads on land
  landBlend: number; // 0 = deep water buoyant catamaran, 1 = grounded on ramp/quay
  bowSprayIntensity: number; // 0..1
  wakeIntensity: number; // 0..1
  drainSprayIntensity: number; // 0..1 water pouring off hull while climbing ramp
}

/**
 * Heavy Gerstner-inspired stormy harbor wave field (synchronized identically with GLSL water shader).
 * Uses 4 non-orthogonal, incommensurate wave vectors for organic rolling ocean swells.
 */
export function sampleStormWaveField(
  x: number,
  z: number,
  time: number,
  waveHeightScale = 1.0
): StormWaveSample {
  const amp = Math.max(0, waveHeightScale);
  if (amp <= 0.0001) {
    return { height: 0, slopeX: 0, slopeZ: 0 };
  }

  // Wave 1: Primary heavy ocean swell
  const p1 = (x * 0.86 + z * 0.51) * 0.095 + time * 1.35;
  // Wave 2: Secondary cross-chop swell
  const p2 = (-x * 0.42 + z * 0.91) * 0.145 + time * 1.85 + 1.2;
  // Wave 3: Steep harbor wind chop
  const p3 = (x * 0.95 - z * 0.31) * 0.24 - time * 2.45 + 2.6;
  // Wave 4: Fast surface cresting wave
  const p4 = (-x * 0.78 - z * 0.62) * 0.36 + time * 3.1 + 0.7;

  const a1 = 0.72 * amp;
  const a2 = 0.42 * amp;
  const a3 = 0.19 * amp;
  const a4 = 0.08 * amp;

  const height =
    Math.sin(p1) * a1 +
    Math.sin(p2) * a2 +
    Math.cos(p3) * a3 +
    Math.sin(p4) * a4;

  const c1 = Math.cos(p1) * a1 * 0.095;
  const c2 = Math.cos(p2) * a2 * 0.145;
  const s3 = -Math.sin(p3) * a3 * 0.24;
  const c4 = Math.cos(p4) * a4 * 0.36;

  const slopeX = c1 * 0.86 - c2 * 0.42 + s3 * 0.95 - c4 * 0.78;
  const slopeZ = c1 * 0.51 + c2 * 0.91 - s3 * 0.31 - c4 * 0.62;

  return { height, slopeX, slopeZ };
}

export function getStormWaveHeight(
  x: number,
  z: number,
  time: number,
  waveHeightScale = 1.0
): number {
  return sampleStormWaveField(x, z, time, waveHeightScale).height;
}

/**
 * Showcase harbor terrain heightfield (`getTerrainHeight(x, z)`):
 * - Deep harbor ocean for x < 18: seabed at y = -7.5
 * - Sloped concrete amphibious landing ramp for x in [18, 46] and |z| <= 26:
 *   rises smoothly from y = -2.2 underwater up to y = +3.6 quay deck level.
 * - Elevated wet concrete port quay deck for x >= 46 (or flanking quay walls): y = +3.6.
 */
export const QUAY_RAMP_START_X = 18;
export const QUAY_RAMP_END_X = 46;
export const QUAY_DECK_Y = 3.6;
export const QUAY_RAMP_BOTTOM_Y = -2.2;
export const QUAY_RAMP_HALF_Z = 26;

export function getHarborTerrainHeight(x: number, z: number): TerrainHeightSample {
  const inRampCorridor = Math.abs(z) <= QUAY_RAMP_HALF_Z;

  // Flat concrete dock plateau behind x >= QUAY_RAMP_END_X
  if (x >= QUAY_RAMP_END_X) {
    return {
      height: QUAY_DECK_Y,
      slopeX: 0,
      slopeZ: 0,
      isLand: true,
      isRamp: false,
    };
  }

  // Flanking concrete quay seawalls north & south of the landing ramp for x >= 32
  if (!inRampCorridor && x >= 32) {
    return {
      height: QUAY_DECK_Y,
      slopeX: 0,
      slopeZ: 0,
      isLand: true,
      isRamp: false,
    };
  }

  // Sloped amphibious concrete ramp leading smoothly from underwater into the dock
  if (inRampCorridor && x >= QUAY_RAMP_START_X && x < QUAY_RAMP_END_X) {
    const span = QUAY_RAMP_END_X - QUAY_RAMP_START_X;
    const t = (x - QUAY_RAMP_START_X) / span;
    const height = QUAY_RAMP_BOTTOM_Y + t * (QUAY_DECK_Y - QUAY_RAMP_BOTTOM_Y);
    const slopeX = (QUAY_DECK_Y - QUAY_RAMP_BOTTOM_Y) / span; // +0.207 rad (~11.7° climb)
    return {
      height,
      slopeX,
      slopeZ: 0,
      isLand: height > -0.35,
      isRamp: true,
    };
  }

  // Deep stormy harbor seabed
  return {
    height: -7.5,
    slopeX: 0,
    slopeZ: 0,
    isLand: false,
    isRamp: false,
  };
}

/**
 * Computes weighty dreadnought water buoyancy & amphibious land-crawler kinematics.
 * Handles seamless transition from deep stormy ocean swells -> hydraulic tread extension -> climbing the concrete ramp.
 */
export function computeLeviathanAmphibiousKinematics(
  input: LeviathanKinematicsInput
): LeviathanKinematicsOutput {
  const wave = sampleStormWaveField(
    input.x,
    input.z,
    input.waveTime,
    input.waveHeightScale
  );

  // Catamaran buoyant resting waterline height (heavy draft, hulls ride low & imposing in water)
  const waterHullY = input.waterY + 1.55 + wave.height * 0.62;
  // Crawler grounded hull height (tracks sit flush on terrain with hull clearance above treads)
  const crawlerHullY = input.terrainHeight + 3.05;

  // Hydraulic tread extension begins early in shallow approach water (terrainHeight > -3.2)
  const shallowProgress = Math.max(
    0,
    Math.min(1, (input.terrainHeight - (input.waterY - 3.2)) / 2.6)
  );
  const treadDeploy = input.forceTreadDeploy
    ? Math.max(0.85, shallowProgress)
    : shallowProgress;

  // Ground contact blend: 0 in deep water, smoothly transitions to 1 as crawler treads bear weight on ramp/dock
  const contactDelta = crawlerHullY - waterHullY;
  const landBlend = Math.max(0, Math.min(1, (contactDelta + 0.9) / 1.8));

  const hullY =
    waterHullY * (1 - landBlend) +
    Math.max(waterHullY, crawlerHullY) * landBlend;

  // Project wave slope and terrain slope into the dreadnought's local heading frame
  const fx = Math.sin(input.yaw);
  const fz = Math.cos(input.yaw);
  const rx = Math.cos(input.yaw);
  const rz = -Math.sin(input.yaw);

  // Heavy sluggish wave pitch & roll (massive 950-ton inertia damps high-frequency chop)
  const waveFwdSlope = wave.slopeX * fx + wave.slopeZ * fz;
  const waveRightSlope = wave.slopeX * rx + wave.slopeZ * rz;
  const waterPitch = Math.max(-0.14, Math.min(0.14, -waveFwdSlope * 0.52));
  const waterRoll = Math.max(-0.16, Math.min(0.16, waveRightSlope * 0.58));

  // Ramp/dock slope alignment when treads are climbing concrete ramp
  const landFwdSlope = input.terrainSlopeX * fx + input.terrainSlopeZ * fz;
  const landRightSlope = input.terrainSlopeX * rx + input.terrainSlopeZ * rz;
  const landPitch = Math.max(-0.32, Math.min(0.32, -Math.atan(landFwdSlope)));
  const landRoll = Math.max(-0.24, Math.min(0.24, Math.atan(landRightSlope)));

  const pitch =
    waterPitch * (1 - landBlend) + landPitch * landBlend + input.recoilPitchImpulse;
  const roll = waterRoll * (1 - landBlend) + landRoll * landBlend;

  const speedNorm = Math.max(0, Math.min(1, Math.abs(input.speed) / 11));
  const waterFactor = 1 - landBlend;
  const bowSprayIntensity =
    waterFactor * Math.min(1, 0.25 + speedNorm * 0.65 + input.waveHeightScale * 0.25);
  const wakeIntensity = waterFactor * Math.min(1, 0.18 + speedNorm * 0.82);

  // Dramatic cascading water pouring off the hulls as the dreadnought emerges from water onto the ramp
  const emergingBand =
    treadDeploy > 0.25 && landBlend > 0.08 && landBlend < 0.96
      ? Math.sin(landBlend * Math.PI)
      : 0;
  const drainSprayIntensity = Math.max(0, Math.min(1, emergingBand));

  return {
    hullY,
    pitch,
    roll,
    treadDeploy,
    landBlend,
    bowSprayIntensity,
    wakeIntensity,
    drainSprayIntensity,
  };
}

export interface SiegeShellPoint {
  pos: { x: number; y: number; z: number };
  dir: { x: number; y: number; z: number };
}

/**
 * Evaluates a high-arc ballistic plasma siege mortar trajectory from barrel muzzle to distant target.
 */
export function evaluateSiegeShellTrajectory(
  start: { x: number; y: number; z: number },
  target: { x: number; y: number; z: number },
  apexHeight: number,
  tRaw: number
): SiegeShellPoint {
  const t = Math.max(0, Math.min(1, tRaw));
  const x = start.x + (target.x - start.x) * t;
  const z = start.z + (target.z - start.z) * t;
  const baseY = start.y + (target.y - start.y) * t;
  const arcY = 4 * apexHeight * t * (1 - t);
  const y = baseY + arcY;

  const dx = target.x - start.x;
  const dz = target.z - start.z;
  const dy = target.y - start.y + 4 * apexHeight * (1 - 2 * t);
  const len = Math.hypot(dx, dy, dz) || 1;

  return {
    pos: { x, y, z },
    dir: { x: dx / len, y: dy / len, z: dz / len },
  };
}
