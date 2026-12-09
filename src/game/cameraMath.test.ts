import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMERA_LIMITS,
  DEFAULT_CAMERA_FOLLOW_SPEED,
  computeAutoCameraDamping,
  computeAutoFollowCameraTarget,
  getCameraSpeedLabel,
  nextCameraMode,
  stepCriticallyDampedSpring,
} from './cameraMath';

test('nextCameraMode cycles auto-tactical -> auto-cinematic -> free-rts -> auto-tactical', () => {
  assert.equal(nextCameraMode('auto-tactical'), 'auto-cinematic');
  assert.equal(nextCameraMode('auto-cinematic'), 'free-rts');
  assert.equal(nextCameraMode('free-rts'), 'auto-tactical');
});

test('stepCriticallyDampedSpring converges smoothly with zero overshoot', () => {
  let value = 0;
  let velocity = 0;
  const target = 100;
  for (let i = 0; i < 120; i++) {
    const step = stepCriticallyDampedSpring(value, velocity, target, 0.25, 1 / 60);
    value = step.value;
    velocity = step.velocity;
    assert.ok(value <= target + 1e-6, `Spring must not overshoot target (${value})`);
    assert.ok(value >= 0);
  }
  assert.ok(Math.abs(value - target) < 0.25, `Spring must converge near target (${value})`);
});

test('auto-tactical mode applies predictive velocity/cursor look-ahead and elevates when placing turrets', () => {
  const idle = computeAutoFollowCameraTarget({
    mode: 'auto-tactical',
    droneX: 40,
    droneZ: 20,
    droneVx: 0,
    droneVz: 0,
    droneYaw: 0,
    cursorX: 40,
    cursorZ: 20,
    currentYaw: CAMERA_LIMITS.defaultYaw,
    userZoomOffset: 0,
    placingTurret: false,
    bossPos: null,
  });

  const fast = computeAutoFollowCameraTarget({
    mode: 'auto-tactical',
    droneX: 40,
    droneZ: 20,
    droneVx: 75,
    droneVz: 0,
    droneYaw: 0,
    cursorX: 90,
    cursorZ: 20,
    currentYaw: CAMERA_LIMITS.defaultYaw,
    userZoomOffset: 0,
    placingTurret: false,
    bossPos: null,
  });

  assert.ok(fast.focusX > idle.focusX, 'Velocity + cursor should shift focus ahead');
  assert.ok(fast.targetDistance < idle.targetDistance, 'Fast strafe should dynamically dip closer for speed feel');
  assert.ok(fast.targetFov > idle.targetFov, 'Fast flight should widen FOV');
  assert.equal(fast.targetYaw, null, 'Tactical mode preserves user orbit yaw');

  const placing = computeAutoFollowCameraTarget({
    mode: 'auto-tactical',
    droneX: 40,
    droneZ: 20,
    droneVx: 0,
    droneVz: 0,
    droneYaw: 0,
    cursorX: 40,
    cursorZ: 20,
    currentYaw: CAMERA_LIMITS.defaultYaw,
    userZoomOffset: 0,
    placingTurret: true,
    bossPos: null,
  });
  assert.ok(placing.targetPitch > idle.targetPitch, 'Turret placement lifts camera pitch for clear rooftop view');
  assert.ok(placing.targetDistance > idle.targetDistance, 'Turret placement widens framing');
});

test('auto-cinematic mode flies closer with lower pitch and steers yaw when flying fast', () => {
  const tac = computeAutoFollowCameraTarget({
    mode: 'auto-tactical',
    droneX: 20,
    droneZ: 30,
    droneVx: 60,
    droneVz: 20,
    droneYaw: 0.4,
    cursorX: 45,
    cursorZ: 35,
    currentYaw: 0,
    userZoomOffset: 0,
    placingTurret: false,
    bossPos: null,
  });

  const cine = computeAutoFollowCameraTarget({
    mode: 'auto-cinematic',
    droneX: 20,
    droneZ: 30,
    droneVx: 60,
    droneVz: 20,
    droneYaw: 0.4,
    cursorX: 45,
    cursorZ: 35,
    currentYaw: 0,
    userZoomOffset: 0,
    placingTurret: false,
    bossPos: null,
  });

  assert.ok(cine.targetDistance < tac.targetDistance, 'Cinematic drone cam sits closer than tactical cam');
  assert.ok(cine.targetPitch < tac.targetPitch, 'Cinematic drone cam uses lower horizon angle');
  assert.ok(cine.targetYaw !== null, 'Cinematic cam aligns behind flight heading at speed');
});

test('boss Goliath gently pulls auto-tactical framing toward threat', () => {
  const noBoss = computeAutoFollowCameraTarget({
    mode: 'auto-tactical',
    droneX: 0,
    droneZ: 0,
    droneVx: 0,
    droneVz: 0,
    droneYaw: 0,
    cursorX: 0,
    cursorZ: 0,
    currentYaw: 0,
    userZoomOffset: 0,
    placingTurret: false,
    bossPos: null,
  });

  const withBoss = computeAutoFollowCameraTarget({
    mode: 'auto-tactical',
    droneX: 0,
    droneZ: 0,
    droneVx: 0,
    droneVz: 0,
    droneYaw: 0,
    cursorX: 0,
    cursorZ: 0,
    currentYaw: 0,
    userZoomOffset: 0,
    placingTurret: false,
    bossPos: { x: 140, z: -120 },
  });

  assert.ok(withBoss.focusX > noBoss.focusX);
  assert.ok(withBoss.focusZ < noBoss.focusZ);
});

test('camera & drone follow speed defaults to Moyen and scales damping monotonically', () => {
  assert.equal(DEFAULT_CAMERA_FOLLOW_SPEED, 0.65);
  assert.equal(getCameraSpeedLabel(DEFAULT_CAMERA_FOLLOW_SPEED), 'Moyen');
  assert.equal(getCameraSpeedLabel(0.3), 'Très lent');
  assert.equal(getCameraSpeedLabel(0.45), 'Lent');
  assert.equal(getCameraSpeedLabel(1.0), 'Dynamique');
  assert.equal(getCameraSpeedLabel(1.4), 'Rapide');

  const slowTac = computeAutoCameraDamping('auto-tactical', 0.35);
  const medTac = computeAutoCameraDamping('auto-tactical', DEFAULT_CAMERA_FOLLOW_SPEED);
  const fastTac = computeAutoCameraDamping('auto-tactical', 1.35);

  assert.ok(slowTac.springHalfLife > medTac.springHalfLife);
  assert.ok(medTac.springHalfLife > fastTac.springHalfLife);
  assert.ok(slowTac.droneTrackRate < medTac.droneTrackRate);
  assert.ok(medTac.droneTrackRate < fastTac.droneTrackRate);
  assert.ok(slowTac.rotRate < fastTac.rotRate);

  const medCine = computeAutoCameraDamping('auto-cinematic', DEFAULT_CAMERA_FOLLOW_SPEED);
  assert.ok(
    medCine.springHalfLife < medTac.springHalfLife,
    'Cinematic drone follow stays slightly tighter than wide tactical follow at the same slider setting'
  );
});

