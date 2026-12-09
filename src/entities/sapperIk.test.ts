import test from 'node:test';
import assert from 'node:assert/strict';
import { solveTwoBoneLegIK } from './sapperIk';

test('solveTwoBoneLegIK reaches exact reachable foot target with upward-arching knee', () => {
  const sol = solveTwoBoneLegIK({
    hipX: 1.0,
    hipY: 1.5,
    hipZ: 0.8,
    targetX: 2.8,
    targetY: 0.0,
    targetZ: 1.9,
    femurLength: 1.75,
    tibiaLength: 2.15,
    bendUp: true,
  });

  assert.equal(sol.clamped, false);
  assert.ok(Math.abs(sol.footX - 2.8) < 1e-4, `footX mismatch: ${sol.footX}`);
  assert.ok(Math.abs(sol.footY - 0.0) < 1e-4, `footY mismatch: ${sol.footY}`);
  assert.ok(Math.abs(sol.footZ - 1.9) < 1e-4, `footZ mismatch: ${sol.footZ}`);
  // Arachnid/industrial arch places knee higher than hip
  assert.ok(sol.kneeY > 1.5, `Expected arched knee above hip, got ${sol.kneeY}`);
});

test('solveTwoBoneLegIK clamps cleanly without NaN when target exceeds max reach', () => {
  const sol = solveTwoBoneLegIK({
    hipX: 0,
    hipY: 1.6,
    hipZ: 0,
    targetX: 12,
    targetY: -5,
    targetZ: 8,
    femurLength: 1.6,
    tibiaLength: 2.0,
    bendUp: true,
  });

  assert.equal(sol.clamped, true);
  assert.ok(Number.isFinite(sol.hipYaw));
  assert.ok(Number.isFinite(sol.femurPitch));
  assert.ok(Number.isFinite(sol.kneePitch));
  const reachDist = Math.hypot(
    sol.footX - 0,
    sol.footY - 1.6,
    sol.footZ - 0
  );
  assert.ok(reachDist <= 3.6 && reachDist > 3.5, `Unexpected clamped reach: ${reachDist}`);
});

test('solveTwoBoneLegIK handles degenerate zero-horizontal target safely', () => {
  const sol = solveTwoBoneLegIK({
    hipX: 0,
    hipY: 1.5,
    hipZ: 0,
    targetX: 0,
    targetY: 1.5,
    targetZ: 0,
    femurLength: 1.5,
    tibiaLength: 1.8,
  });

  assert.equal(sol.clamped, true);
  assert.ok(Number.isFinite(sol.kneeX));
  assert.ok(Number.isFinite(sol.kneeY));
  assert.ok(Number.isFinite(sol.footY));
});
