import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUAY_DECK_Y,
  QUAY_RAMP_END_X,
  QUAY_RAMP_START_X,
  computeLeviathanAmphibiousKinematics,
  evaluateSiegeShellTrajectory,
  getHarborTerrainHeight,
  getStormWaveHeight,
  sampleStormWaveField,
} from './leviathanPhysics';

test('getStormWaveHeight returns 0 when waveHeightScale is 0 and matches sampleStormWaveField', () => {
  assert.equal(getStormWaveHeight(12, -8, 4.5, 0), 0);
  const sample = sampleStormWaveField(12, -8, 4.5, 1.2);
  assert.equal(getStormWaveHeight(12, -8, 4.5, 1.2), sample.height);
  assert.ok(Math.abs(sample.height) <= 1.9);
});

test('getHarborTerrainHeight transitions cleanly from deep water up concrete landing ramp onto quay deck', () => {
  const deep = getHarborTerrainHeight(-20, 0);
  assert.equal(deep.isLand, false);
  assert.equal(deep.isRamp, false);
  assert.ok(deep.height < -5);

  const midRampX = (QUAY_RAMP_START_X + QUAY_RAMP_END_X) * 0.5;
  const ramp = getHarborTerrainHeight(midRampX, 0);
  assert.equal(ramp.isRamp, true);
  assert.ok(ramp.slopeX > 0.15, 'Ramp should have positive uphill slope toward quay');
  assert.ok(ramp.height > -2.2 && ramp.height < QUAY_DECK_Y);

  const dock = getHarborTerrainHeight(QUAY_RAMP_END_X + 10, 0);
  assert.equal(dock.isLand, true);
  assert.equal(dock.isRamp, false);
  assert.equal(dock.height, QUAY_DECK_Y);
  assert.equal(dock.slopeX, 0);
});

test('computeLeviathanAmphibiousKinematics stays buoyant in water and extends crawler treads onto sloped ramp & dock', () => {
  const deepTerrain = getHarborTerrainHeight(-15, 0);
  const waterState = computeLeviathanAmphibiousKinematics({
    x: -15,
    z: 0,
    yaw: Math.PI / 2,
    speed: 7,
    waveTime: 2.0,
    waveHeightScale: 1.0,
    waterY: 0,
    terrainHeight: deepTerrain.height,
    terrainSlopeX: deepTerrain.slopeX,
    terrainSlopeZ: deepTerrain.slopeZ,
    recoilPitchImpulse: 0,
  });
  assert.equal(waterState.landBlend, 0);
  assert.equal(waterState.treadDeploy, 0);
  assert.ok(waterState.bowSprayIntensity > 0.5);
  assert.ok(waterState.wakeIntensity > 0.5);

  // Mid-ramp climbing toward +X (yaw = +PI/2)
  const rampTerrain = getHarborTerrainHeight(34, 0);
  const rampState = computeLeviathanAmphibiousKinematics({
    x: 34,
    z: 0,
    yaw: Math.PI / 2,
    speed: 5,
    waveTime: 2.0,
    waveHeightScale: 1.0,
    waterY: 0,
    terrainHeight: rampTerrain.height,
    terrainSlopeX: rampTerrain.slopeX,
    terrainSlopeZ: rampTerrain.slopeZ,
    recoilPitchImpulse: 0,
  });
  assert.ok(rampState.treadDeploy > 0.9, 'Treads must extend fully on ramp');
  assert.ok(rampState.landBlend > 0.5, 'Hull must be supported by ramp');
  assert.ok(rampState.pitch < -0.1, 'Bow must pitch upward when climbing +X ramp');

  // Fully up on dry concrete dock
  const dockTerrain = getHarborTerrainHeight(56, 0);
  const dockState = computeLeviathanAmphibiousKinematics({
    x: 56,
    z: 0,
    yaw: Math.PI / 2,
    speed: 5,
    waveTime: 2.0,
    waveHeightScale: 1.0,
    waterY: 0,
    terrainHeight: dockTerrain.height,
    terrainSlopeX: dockTerrain.slopeX,
    terrainSlopeZ: dockTerrain.slopeZ,
    recoilPitchImpulse: 0,
  });
  assert.equal(dockState.landBlend, 1);
  assert.equal(dockState.treadDeploy, 1);
  assert.equal(dockState.wakeIntensity, 0);
  assert.ok(dockState.hullY > QUAY_DECK_Y + 2.5);
});

test('evaluateSiegeShellTrajectory hits exact start/target endpoints and reaches high parabolic apex', () => {
  const start = { x: 0, y: 8, z: 0 };
  const target = { x: 80, y: 4, z: -40 };
  const p0 = evaluateSiegeShellTrajectory(start, target, 32, 0);
  const pMid = evaluateSiegeShellTrajectory(start, target, 32, 0.5);
  const p1 = evaluateSiegeShellTrajectory(start, target, 32, 1);

  assert.deepEqual(p0.pos, start);
  assert.deepEqual(p1.pos, target);
  assert.equal(pMid.pos.x, 40);
  assert.equal(pMid.pos.z, -20);
  assert.equal(pMid.pos.y, 6 + 32);
});
