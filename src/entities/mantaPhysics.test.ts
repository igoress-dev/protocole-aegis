import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANTA_MAX_CARVE_ROLL_RAD,
  computeHydrofoilDynamics,
  evaluateCurvedRocketTrajectory,
  getWaveHeight,
  sampleWaveField,
} from './mantaPhysics';

test('getWaveHeight returns 0 when chopScale is 0 and matches sampleWaveField height', () => {
  assert.equal(getWaveHeight(12, -8, 4.5, 0), 0);
  const s = sampleWaveField(14.2, -9.7, 3.1, 1.2);
  const h = getWaveHeight(14.2, -9.7, 3.1, 1.2);
  assert.ok(Math.abs(s.height - h) < 1e-6);
  assert.ok(Number.isFinite(s.slopeX) && Number.isFinite(s.slopeZ));
});

test('computeHydrofoilDynamics transitions cleanly from low floating to high hydrofoil lift', () => {
  const idle = computeHydrofoilDynamics({
    speed: 1.0,
    maxSpeed: 32,
    turnRate: 0,
    waveHeight: 0.3,
    waveSlopeX: 0.1,
    waveSlopeZ: 0.05,
    headingYaw: 0,
  });

  const sprint = computeHydrofoilDynamics({
    speed: 28.0,
    maxSpeed: 32,
    turnRate: 0,
    waveHeight: 0.3,
    waveSlopeX: 0.1,
    waveSlopeZ: 0.05,
    headingYaw: 0,
  });

  assert.equal(idle.foilFactor, 0);
  assert.equal(sprint.foilFactor, 1);
  assert.ok(sprint.hullY > idle.hullY + 1.0, 'Foiling craft must ride distinctly higher than floating');
  assert.ok(sprint.sprayIntensity > idle.sprayIntensity);
});

test('computeHydrofoilDynamics banks aggressively inward on turns up to 35 degrees and drops foils when EMP slowed', () => {
  const carving = computeHydrofoilDynamics({
    speed: 30,
    maxSpeed: 32,
    turnRate: 2.2,
    waveHeight: 0,
    waveSlopeX: 0,
    waveSlopeZ: 0,
    headingYaw: 0,
  });

  assert.ok(Math.abs(carving.roll) > 0.35, 'High-speed turn should bank dramatically');
  assert.ok(
    Math.abs(carving.roll) <= MANTA_MAX_CARVE_ROLL_RAD + 1e-6,
    'Carving roll must not exceed 35 degrees'
  );

  const emped = computeHydrofoilDynamics({
    speed: 22,
    maxSpeed: 32,
    turnRate: 0,
    waveHeight: 0,
    waveSlopeX: 0,
    waveSlopeZ: 0,
    headingYaw: 0,
    empSlowed: true,
  });
  assert.ok(emped.foilFactor < 0.25, 'EMP must collapse hydrofoil lift back toward the water');
});

test('evaluateCurvedRocketTrajectory hits exact start/target endpoints and rises above chord at midpoint', () => {
  const start = { x: 0, y: 2, z: 0 };
  const target = { x: 40, y: 1, z: -30 };

  const p0 = evaluateCurvedRocketTrajectory(start, target, 8, 14, 0);
  const pMid = evaluateCurvedRocketTrajectory(start, target, 8, 14, 0.5);
  const p1 = evaluateCurvedRocketTrajectory(start, target, 8, 14, 1);

  assert.ok(Math.hypot(p0.pos.x - start.x, p0.pos.y - start.y, p0.pos.z - start.z) < 1e-6);
  assert.ok(Math.hypot(p1.pos.x - target.x, p1.pos.y - target.y, p1.pos.z - target.z) < 1e-6);
  assert.ok(pMid.pos.y > Math.max(start.y, target.y) + 5, 'Rocket arc should climb clearly at midpoint');
  const dirLen = Math.hypot(pMid.dir.x, pMid.dir.y, pMid.dir.z);
  assert.ok(Math.abs(dirLen - 1) < 1e-5, 'Trajectory tangent direction must be unit length');
});
