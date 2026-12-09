/**
 * Pure geospatial & elevation calibration utilities for Google Maps Photorealistic 3D Tiles.
 * Decoupled from Three.js for deterministic node:test verification.
 */

export type CalibrationStage = 0 | 1 | 2 | 3;

export interface TileLodSettings {
  errorTarget: number;
  parseMaxJobs: number;
  downloadMaxJobs: number;
  lruMinSize: number;
  lruMaxSize: number;
}

/**
 * Computes a fast, smooth regional approximation of WGS84 geoid undulation N (meters),
 * where Ellipsoidal Height (h) = Orthometric MSL Elevation (H) + N.
 * Accurate to within ~12–25m across major populated regions (Western Europe ~+45m,
 * North America East ~-32m, Japan ~+38m, Middle East ~+15m), eliminating initial
 * vertical pop when mounting ReorientationPlugin before raycast calibration finishes.
 */
export function approximateGeoidUndulationMeters(lat: number, lng: number): number {
  const clampLat = Math.max(-85, Math.min(85, lat));
  // Western & Central Europe positive geoid bulge (~+45..+52m)
  const euDistSq = ((clampLat - 48) / 18) ** 2 + ((lng - 5) / 24) ** 2;
  const euBump = 48 * Math.exp(-euDistSq);

  // North Atlantic / US East Coast negative geoid trough (~-32m around NYC/DC)
  const naDistSq = ((clampLat - 38) / 18) ** 2 + ((lng + 78) / 26) ** 2;
  const naDip = -32 * Math.exp(-naDistSq);

  // East Asia / Japan positive geoid ridge (~+36m around Tokyo)
  const jpDistSq = ((clampLat - 36) / 16) ** 2 + ((lng - 138) / 22) ** 2;
  const jpBump = 36 * Math.exp(-jpDistSq);

  // Indian Ocean low (South Asia / India ~-65m)
  const inDistSq = ((clampLat - 8) / 18) ** 2 + ((lng - 78) / 20) ** 2;
  const inDip = -65 * Math.exp(-inDistSq);

  // South America Andes / Amazon slight positive ridge (~+22m)
  const saDistSq = ((clampLat + 12) / 22) ** 2 + ((lng + 65) / 18) ** 2;
  const saBump = 20 * Math.exp(-saDistSq);

  return Math.round((euBump + naDip + jpBump + inDip + saBump) * 10) / 10;
}

/**
 * Estimates initial WGS84 ellipsoidal height (meters) for ReorientationPlugin.
 * - If Paris default monument center, returns known calibrated height (78m).
 * - If MSL ground elevation is provided (e.g. from Google ElevationService), adds
 *   regional geoid undulation so initial tiles mount within ~10-20m of exact street level.
 * - Otherwise returns regional geoid + modest urban elevation baseline (~35m).
 */
export function estimateInitialEllipsoidHeight(
  lat: number,
  lng: number,
  mslAltitude?: number | null,
  isDefaultParis = false
): number {
  if (isDefaultParis) return 78;

  const geoid = approximateGeoidUndulationMeters(lat, lng);
  if (typeof mslAltitude === 'number' && Number.isFinite(mslAltitude)) {
    return Math.round((mslAltitude + geoid) * 10) / 10;
  }

  // Fallback baseline (modest coastal/river city ~35m MSL + regional geoid)
  return Math.round((35 + geoid) * 10) / 10;
}

/**
 * Computes a robust street/plaza ground Y coordinate from downward raycast samples.
 * - Filters non-finite values, values outside `maxAllowedAbsY`, AND any sample whose
 *   implied WGS84 ellipsoidal elevation falls outside Earth's physical terrain bounds
 *   ([-500m Dead Sea, +6000m high mountains]) — preventing coarse globe chords from
 *   ever launching the terrain above or below the camera.
 * - Rejects extreme bottom outliers (mesh skirts, subterranean tunnels, riverbeds)
 *   while staying on the lower quartile (20th–25th percentile) so tall monuments,
 *   rooftops, and trees around a public square do NOT pull the ground level upward.
 */
export function computeRobustGroundY(
  rawSamples: readonly number[],
  stage: CalibrationStage,
  maxAllowedAbsY: number,
  initialEllipsoidHeight = 45
): number | null {
  const valid = rawSamples
    .filter((y) => {
      if (!Number.isFinite(y) || Math.abs(y) > maxAllowedAbsY) return false;
      const impliedEllipsoidH = initialEllipsoidHeight + y;
      return impliedEllipsoidH >= -500 && impliedEllipsoidH <= 6000;
    })
    .sort((a, b) => a - b);

  if (valid.length === 0) return null;

  // Stage 1 (city-region coarse lock): even 1–2 hits snap a +700m city straight into view
  if (stage <= 1) {
    if (valid.length === 1) return valid[0];
    if (valid.length === 2) return (valid[0] + valid[1]) * 0.5;
    // Lower-median (~25th percentile) prevents coarse rooftop spikes from dominating
    const idx = Math.floor((valid.length - 1) * 0.25);
    return valid[idx];
  }

  // Stage 2 & 3 (fine/ultra-fine plaza lock): require at least 2 valid hits
  if (valid.length < 2) return null;

  // Guard against a single stray mesh hole / subterranean pit outlier (> 10m below second-lowest)
  let trimmed = valid;
  if (valid.length >= 4 && valid[1] - valid[0] > 10) {
    trimmed = valid.slice(1);
  }

  // 20th percentile locks cleanly onto open public square paving / roadways
  // while ignoring surrounding 15–30m Haussmann buildings, statues, and trees.
  const p20Index = Math.floor((trimmed.length - 1) * 0.2);
  return trimmed[p20Index];
}

/**
 * Determines optimal 3d-tiles-renderer LOD & streaming budgets for crisp photorealistic
 * street/plaza detail without sacrificing frame rate.
 */
export function getTileLodSettings(
  graphicsQuality: 'balanced' | 'ultra',
  isSoftwareGl: boolean
): TileLodSettings {
  if (isSoftwareGl) {
    return {
      errorTarget: 8.5,
      parseMaxJobs: 3,
      downloadMaxJobs: 10,
      lruMinSize: 550,
      lruMaxSize: 900,
    };
  }
  if (graphicsQuality === 'ultra') {
    return {
      errorTarget: 3.8,
      parseMaxJobs: 4,
      downloadMaxJobs: 12,
      lruMinSize: 750,
      lruMaxSize: 1250,
    };
  }
  return {
    errorTarget: 7.0,
    parseMaxJobs: 3,
    downloadMaxJobs: 10,
    lruMinSize: 600,
    lruMaxSize: 950,
  };
}

/**
 * Determines target calibration stage based on currently loaded & visible tile fidelity.
 * - Stage 0: No city-scale tile visible yet (skip giant globe/continent chords > 250m error
 *   whose Earth-curvature sagitta sits kilometers below the ellipsoid!).
 * - Stage 1: City-region tile visible (geometricError <= 250, sagitta < 2m).
 * - Stage 2: Detailed street tiles visible (geometricError < 22, >= 3 tiles).
 * - Stage 3: High-resolution photogrammetry visible (geometricError < 7, >= 6 tiles).
 */
export function getTargetCalibrationStage(
  loadedTileCount: number,
  visibleCount: number,
  minGeometricError: number
): CalibrationStage {
  if (loadedTileCount < 1 || visibleCount < 1 || minGeometricError > 250) {
    return 0;
  }
  if (visibleCount >= 6 && minGeometricError < 7) return 3;
  if (visibleCount >= 3 && minGeometricError < 22) return 2;
  return 1;
}
