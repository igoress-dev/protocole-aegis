import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approximateGeoidUndulationMeters,
  computeRobustGroundY,
  estimateInitialEllipsoidHeight,
  getTargetCalibrationStage,
  getTileLodSettings,
} from './tileCalibration';

test('approximateGeoidUndulationMeters reflects major regional WGS84 geoid offsets', () => {
  const parisGeoid = approximateGeoidUndulationMeters(48.8584, 2.2945);
  assert.ok(parisGeoid >= 38 && parisGeoid <= 56, `Paris geoid expected ~48m, got ${parisGeoid}`);

  const nycGeoid = approximateGeoidUndulationMeters(40.7128, -74.006);
  assert.ok(nycGeoid <= -20 && nycGeoid >= -40, `NYC geoid expected ~-31m, got ${nycGeoid}`);

  const tokyoGeoid = approximateGeoidUndulationMeters(35.6586, 139.7454);
  assert.ok(tokyoGeoid >= 25 && tokyoGeoid <= 45, `Tokyo geoid expected ~36m, got ${tokyoGeoid}`);
});

test('estimateInitialEllipsoidHeight uses MSL altitude + geoid for high-elevation public squares', () => {
  // Paris default remains 78m
  assert.equal(estimateInitialEllipsoidHeight(48.8584, 2.2945, 35, true), 78);

  // Plaza Mayor, Madrid (~650m MSL -> ~690m ellipsoidal)
  const madridH = estimateInitialEllipsoidHeight(40.4155, -3.7074, 650, false);
  assert.ok(madridH >= 675 && madridH <= 710, `Madrid ellipsoidal height expected ~690m, got ${madridH}`);

  // Place Bellecour, Lyon (~170m MSL -> ~218m ellipsoidal)
  const lyonH = estimateInitialEllipsoidHeight(45.7578, 4.832, 170, false);
  assert.ok(lyonH >= 205 && lyonH <= 230, `Lyon ellipsoidal height expected ~218m, got ${lyonH}`);

  // Missing MSL altitude gracefully falls back to reasonable regional baseline
  const fallbackNy = estimateInitialEllipsoidHeight(40.758, -73.9855, null, false);
  assert.ok(Number.isFinite(fallbackNy) && fallbackNy >= -10 && fallbackNy <= 20);
});

test('computeRobustGroundY snaps high-altitude city tiles and rejects impossible globe-chord sagitta hits', () => {
  // Single city-region hit at +645m (e.g. Madrid mounted at ~75m) -> implied ~720m (VALID!)
  assert.equal(computeRobustGroundY([645.2], 1, 9000, 75), 645.2);

  // Giant continent globe chord at -3140m (implied -3065m below sea level) -> REJECTED!
  assert.equal(computeRobustGroundY([-3140], 1, 9000, 75), null);

  // Multiple coarse hits with rooftops mixed in
  const coarse = computeRobustGroundY([642, 668, 646, 675], 1, 9000, 75);
  assert.equal(coarse, 642);
});

test('computeRobustGroundY ignores surrounding roofs AND rejects stray subterranean holes in stage 2/3', () => {
  // Plaza paving at ~2.0–2.4m, buildings at 22–28m, and one broken mesh skirt hole at -28m
  const samples = [-28.0, 2.0, 2.2, 2.5, 19.0, 24.5, 27.0];
  const ground = computeRobustGroundY(samples, 2, 9000, 218);
  assert.equal(ground, 2.2);

  // Without hole: plaza hits + buildings
  const cleanSamples = [1.4, 1.8, 2.0, 18.5, 22.0, 25.0];
  const cleanGround = computeRobustGroundY(cleanSamples, 3, 9000, 218);
  assert.equal(cleanGround, 1.8);

  // Rejects out-of-range / NaN samples cleanly
  assert.equal(computeRobustGroundY([Number.NaN, 12000], 2, 9000, 75), null);
});

test('getTargetCalibrationStage skips continent-scale chords (>250m error) and progresses 1 -> 2 -> 3', () => {
  assert.equal(getTargetCalibrationStage(0, 0, Infinity), 0);
  // Continent-scale root tile (geometricError = 12000) MUST NOT trigger calibration!
  assert.equal(getTargetCalibrationStage(1, 1, 12000), 0);
  assert.equal(getTargetCalibrationStage(2, 2, 180), 1);
  assert.equal(getTargetCalibrationStage(8, 4, 15), 2);
  assert.equal(getTargetCalibrationStage(24, 10, 4.2), 3);
});

test('getTileLodSettings provides sharp photorealistic errorTarget budgets', () => {
  const ultra = getTileLodSettings('ultra', false);
  const balanced = getTileLodSettings('balanced', false);
  const sw = getTileLodSettings('ultra', true);

  assert.ok(ultra.errorTarget <= 4.5);
  assert.ok(ultra.errorTarget < balanced.errorTarget);
  assert.ok(sw.errorTarget <= 10);
  assert.ok(ultra.parseMaxJobs >= 4);
});
