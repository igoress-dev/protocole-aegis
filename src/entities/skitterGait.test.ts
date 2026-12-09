import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SKITTER_TRIPOD_GROUPS,
  computeBallisticJumpProfile,
  computeBodyTiltAngles,
  computeParabolicStepLift,
  evaluateTripodStep,
  solveTwoBoneLegIK,
} from './skitterGait';

test('Skitter 6-leg tripod groups split evenly into 3 vs 3 opposite legs', () => {
  assert.equal(SKITTER_TRIPOD_GROUPS.length, 6);
  const groupA = SKITTER_TRIPOD_GROUPS.filter((g) => g === 0).length;
  const groupB = SKITTER_TRIPOD_GROUPS.filter((g) => g === 1).length;
  assert.equal(groupA, 3);
  assert.equal(groupB, 3);
  // Front-Left (0) and Front-Right (1) must be in opposite tripod groups
  assert.notEqual(SKITTER_TRIPOD_GROUPS[0], SKITTER_TRIPOD_GROUPS[1]);
  // Rear-Left (2) and Rear-Right (3) must be in opposite tripod groups
  assert.notEqual(SKITTER_TRIPOD_GROUPS[2], SKITTER_TRIPOD_GROUPS[3]);
});

test('Parabolic step lift starts/ends flush on ground and peaks at stepHeight', () => {
  assert.equal(computeParabolicStepLift(0, 0.75), 0);
  assert.ok(Math.abs(computeParabolicStepLift(0.5, 0.75) - 0.75) < 1e-6);
  assert.ok(Math.abs(computeParabolicStepLift(1, 0.75)) < 1e-6);
});

test('2-bone analytical IK plants Skitter leg claw accurately on sloped ground target', () => {
  const sol = solveTwoBoneLegIK({
    hipX: 0.9,
    hipY: 1.45,
    hipZ: 0.7,
    targetX: 2.35,
    targetY: 0.42, // Uneven slope elevation
    targetZ: 1.65,
    femurLength: 1.75,
    tibiaLength: 2.15,
    bendUp: true,
  });

  assert.equal(sol.clamped, false);
  assert.ok(Math.abs(sol.footX - 2.35) < 1e-4);
  assert.ok(Math.abs(sol.footY - 0.42) < 1e-4);
  assert.ok(Math.abs(sol.footZ - 1.65) < 1e-4);
  // Arachnid knee arches clearly above both hip (1.45) and foot (0.42)
  assert.ok(sol.kneeY > 1.45 + 0.3 && sol.kneeY > sol.footY);
});

test('Tripod step planner enforces alternating groups and predicts forward stride', () => {
  const blocked = evaluateTripodStep({
    plantedX: 0,
    plantedZ: 0,
    idealX: 0.9,
    idealZ: 0,
    velX: 5,
    velZ: 0,
    triggerDistance: 0.7,
    leadTime: 0.14,
    otherGroupStepping: true,
  });
  assert.equal(blocked.shouldStep, false);

  const allowed = evaluateTripodStep({
    plantedX: 0,
    plantedZ: 0,
    idealX: 0.9,
    idealZ: 0,
    velX: 5,
    velZ: 0,
    triggerDistance: 0.7,
    leadTime: 0.14,
    otherGroupStepping: false,
  });
  assert.equal(allowed.shouldStep, true);
  assert.ok(allowed.targetX > 0.9);
});

test('Secondary body tilt pitches forward on acceleration and banks into turns', () => {
  const accel = computeBodyTiltAngles({
    forwardAccel: 8,
    yawRate: 1.8,
    speedNorm: 0.9,
  });
  assert.ok(accel.targetPitch > 0.1);
  assert.ok(accel.targetRoll < -0.1);
});

test('Sapper ballistic jump profile crouches, arcs parabolically to 1.0, lands, then walks', () => {
  const crouch = computeBallisticJumpProfile(0.08);
  assert.equal(crouch.phase, 'crouch');
  assert.equal(crouch.altitudeNorm, 0);
  assert.ok(crouch.crouchOffset < 0);

  const apex = computeBallisticJumpProfile(0.14 + 0.31);
  assert.equal(apex.phase, 'airborne');
  assert.ok(Math.abs(apex.altitudeNorm - 1.0) < 1e-6);

  const land = computeBallisticJumpProfile(0.8);
  assert.equal(land.phase, 'land');
  assert.equal(land.altitudeNorm, 0);
  assert.ok(land.crouchOffset < 0);

  const walk = computeBallisticJumpProfile(0.95);
  assert.equal(walk.phase, 'walk');
  assert.equal(walk.altitudeNorm, 0);
  assert.equal(walk.crouchOffset, 0);
});
