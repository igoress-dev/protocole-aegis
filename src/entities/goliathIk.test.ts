import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveBipedalLegIK,
  stepColossusGait,
  stepRotarySpinUp,
  stepVanguardMeasuredWeapons,
} from './goliathIk';

test('solveBipedalLegIK plants Goliath foot accurately with forward-bending knee (+Z)', () => {
  const sol = solveBipedalLegIK({
    hipX: 2.6,
    hipY: 11.0,
    hipZ: 0,
    targetX: 2.9,
    targetY: 1.4,
    targetZ: 1.2,
    thighLength: 5.7,
    shinLength: 5.7,
  });

  assert.equal(sol.clamped, false);
  assert.ok(Math.abs(sol.footX - 2.9) < 1e-4);
  assert.ok(Math.abs(sol.footY - 1.4) < 1e-4);
  assert.ok(Math.abs(sol.footZ - 1.2) < 1e-4);
  // Humanoid/mech knee must bend cleanly forward (+Z) ahead of hip & foot midpoint
  assert.ok(sol.kneeZ > 2.0);
});

test('solveBipedalLegIK clamps safely without NaN when target exceeds max reach', () => {
  const sol = solveBipedalLegIK({
    hipX: -2.6,
    hipY: 11.0,
    hipZ: 0,
    targetX: -2.6,
    targetY: -10.0,
    targetZ: 0,
    thighLength: 5.7,
    shinLength: 5.7,
  });

  assert.equal(sol.clamped, true);
  assert.ok(Number.isFinite(sol.kneeY) && Number.isFinite(sol.footY));
});

test('stepColossusGait alternates left and right foot slam impacts with lateral hip weight shift', () => {
  let phase = 0;
  let leftImpacts = 0;
  let rightImpacts = 0;
  let maxShift = 0;

  for (let i = 0; i < 120; i++) {
    const out = stepColossusGait(phase, 0.025, 0.36);
    phase = out.phase;
    if (out.footstepImpact === 'left') leftImpacts++;
    if (out.footstepImpact === 'right') rightImpacts++;
    maxShift = Math.max(maxShift, Math.abs(out.hipShiftX));
  }

  assert.ok(leftImpacts >= 1);
  assert.ok(rightImpacts >= 1);
  assert.ok(maxShift > 0.8);
});

test('stepRotarySpinUp requires ~0.5s spin-up before allowing autocannon fire', () => {
  let spin = 0;
  let firedEarly = false;
  // 0.30s -> should still be spinning up, not firing yet
  for (let i = 0; i < 6; i++) {
    const res = stepRotarySpinUp(spin, true, 0.05);
    spin = res.spin;
    if (res.canFire) firedEarly = true;
  }
  assert.equal(firedEarly, false);

  // Additional 0.25s -> total 0.55s -> ready to fire!
  let ready = false;
  for (let i = 0; i < 5; i++) {
    const res = stepRotarySpinUp(spin, true, 0.05);
    spin = res.spin;
    ready = res.canFire;
  }
  assert.equal(ready, true);
});

test('stepVanguardMeasuredWeapons fires disciplined 3-round bullet bursts and periodic mortars', () => {
  let timers = {
    bulletCooldown: 0,
    burstRemaining: 0,
    burstShotTimer: 0,
    mortarCooldown: 0,
  };
  let bullets = 0;
  let mortars = 0;

  // Simulate 6.0 seconds at 75m range (inside both bullet & mortar range)
  for (let i = 0; i < 120; i++) {
    const res = stepVanguardMeasuredWeapons(timers, 0.05, 75);
    timers = res.timers;
    if (res.fireBullet) bullets++;
    if (res.fireMortar) mortars++;
  }

  // Over 6s: ~3 bursts (7-9 bullets) and 2 mortars (at t=0 and t=5.2s) — measured, never spammy!
  assert.ok(bullets >= 6 && bullets <= 10);
  assert.equal(mortars, 2);
});
