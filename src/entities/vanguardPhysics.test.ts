import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBarrelRecoil,
  computeDifferentialTracks,
  computeFourCornerTerrainAlignment,
  createInitialSuspensionState,
  stepChassisSuspension,
  stepTurretTracking,
} from './vanguardPhysics';

test('Differential tracks move equally straight ahead and counter-rotate on neutral turn', () => {
  const straight = computeDifferentialTracks(6.0, 0, 2.8, 0.45);
  assert.equal(straight.leftSpeed, 6.0);
  assert.equal(straight.rightSpeed, 6.0);
  assert.ok(straight.leftWheelOmega > 10);

  const pivot = computeDifferentialTracks(0, 1.4, 2.8, 0.45);
  assert.ok(pivot.leftSpeed < 0);
  assert.ok(pivot.rightSpeed > 0);
  assert.ok(Math.abs(pivot.leftSpeed + pivot.rightSpeed) < 1e-6);
});

test('Four-corner terrain alignment computes flush center height, pitch, and roll on sloped street', () => {
  // Street rising smoothly in +Z (uphill ahead) and sloping slightly up on +X (left)
  const slopedGround = (x: number, z: number) => 0.18 * z + 0.1 * x + 2.0;
  const align = computeFourCornerTerrainAlignment(0, 0, 0, 1.5, 2.4, slopedGround);

  assert.ok(Math.abs(align.centerY - 2.0) < 1e-5);
  // Climbing uphill -> negative X rotation (nose pitches up)
  assert.ok(align.pitch < -0.15);
  // Left higher than right -> positive Z roll
  assert.ok(align.roll > 0.08);
});

test('Chassis suspension pitches back on acceleration, dives on braking, and kicks back on recoil', () => {
  let susp = createInitialSuspensionState();
  for (let i = 0; i < 20; i++) {
    susp = stepChassisSuspension(susp, {
      dt: 0.02,
      linearAccel: 7.5,
      turnRate: 0,
      forwardSpeed: 4,
      recoilPitchImpulse: 0,
      enginePhase: i * 0.02,
      isMoving: true,
    });
  }
  // Accelerating -> nose lifts up (negative X rotation)
  assert.ok(susp.pitchOffset < -0.04);

  let brakeSusp = createInitialSuspensionState();
  for (let i = 0; i < 20; i++) {
    brakeSusp = stepChassisSuspension(brakeSusp, {
      dt: 0.02,
      linearAccel: -8.0,
      turnRate: 0,
      forwardSpeed: 2,
      recoilPitchImpulse: 0,
      enginePhase: i * 0.02,
      isMoving: true,
    });
  }
  // Braking -> nose dives down (positive X rotation)
  assert.ok(brakeSusp.pitchOffset > 0.04);

  let recoilSusp = createInitialSuspensionState();
  recoilSusp = stepChassisSuspension(recoilSusp, {
    dt: 0.02,
    linearAccel: 0,
    turnRate: 0,
    forwardSpeed: 0,
    recoilPitchImpulse: -0.95,
    enginePhase: 0.1,
    isMoving: false,
  });
  assert.ok(recoilSusp.pitchOffset < -0.01);
});

test('Turret tracking rotates along shortest arc respecting angular speed and clamps barrel pitch', () => {
  // Wrapping across +PI / -PI boundary (shortest arc = +0.2 rad; step = 3.0 * 0.05 = 0.15 rad)
  const step = stepTurretTracking({
    currentYaw: Math.PI - 0.1,
    targetYaw: -Math.PI + 0.1,
    maxYawSpeed: 3.0,
    currentPitch: 0,
    targetPitch: 0.8, // exceeds maxPitch (0.34)
    maxPitchSpeed: 2.0,
    dt: 0.05,
  });

  // Should rotate positively across PI into negative side
  assert.ok(step.yaw < 0 && step.yaw < -Math.PI + 0.15);
  assert.ok(step.pitch > 0 && step.pitch <= 0.34);
});

test('Barrel recoil peaks rapidly after fire and returns hydraulically to zero', () => {
  assert.equal(computeBarrelRecoil(-0.1), 0);
  assert.ok(computeBarrelRecoil(0.08) > 0.95);
  assert.ok(computeBarrelRecoil(0.35) < computeBarrelRecoil(0.08));
  assert.equal(computeBarrelRecoil(0.75), 0);
});
