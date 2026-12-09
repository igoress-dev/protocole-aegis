import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STREET_GRID_CONFIG,
  buildStreetCostMap,
  computeStreetPath,
  evaluateWeakPointHit,
  getGridDimension,
  worldToGrid,
} from './streetPathfinding';

test('street pathfinder routes around tall buildings through open streets', () => {
  const dim = getGridDimension(STREET_GRID_CONFIG);
  const elevations = new Float32Array(dim * dim).fill(0);

  // Place a solid 25m-tall city block directly between West start (-140, 0) and HQ (-20, 0)
  for (let gx = 8; gx <= 11; gx++) {
    for (let gz = 10; gz <= 16; gz++) {
      elevations[gz * dim + gx] = 25;
    }
  }

  const costMap = buildStreetCostMap(elevations);
  const path = computeStreetPath(
    costMap,
    { x: -160, z: 0 },
    { x: -20, z: 0 },
    STREET_GRID_CONFIG
  );

  assert.ok(path.length >= 3, 'Expected path to detour around city block');

  // Verify no intermediate waypoint steps onto the 25m tall building block
  for (const pt of path) {
    const g = worldToGrid(pt.x, pt.z, STREET_GRID_CONFIG);
    const elev = elevations[g.gz * dim + g.gx];
    assert.ok(elev < 7.5, `Waypoint (${pt.x}, ${pt.z}) clipped building of height ${elev}m`);
  }
});

test('weak-point hit evaluator awards 2.0x critical damage inside luminous core radius', () => {
  const crit = evaluateWeakPointHit(10, 5, 10, 10.6, 5.2, 10.3, 2.2, 20);
  assert.equal(crit.isCritical, true);
  assert.equal(crit.damage, 40);

  const normal = evaluateWeakPointHit(10, 5, 10, 15, 5, 15, 2.2, 20);
  assert.equal(normal.isCritical, false);
  assert.equal(normal.damage, 20);
});
