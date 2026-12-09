import type { ApproachCorridor, Vec2 } from './types';

/**
 * Pure, framework-agnostic map-aware street routing & weak-point critical hit math.
 * Given an elevation grid sampled from real Google Maps 3D Tiles (Paris or any user neighborhood),
 * classifies low open street canyons vs elevated buildings and computes A* street-following
 * approach corridors to the HQ.
 */

export interface ElevationGridConfig {
  gridRadius: number; // Half-width in world meters (e.g., 260)
  cellSize: number;   // Resolution in meters per cell (e.g., 20)
}

export const STREET_GRID_CONFIG: ElevationGridConfig = {
  gridRadius: 260,
  cellSize: 20,
};

export interface GridCoords {
  gx: number;
  gz: number;
}

export function getGridDimension(cfg: ElevationGridConfig = STREET_GRID_CONFIG): number {
  return Math.floor((cfg.gridRadius * 2) / cfg.cellSize) + 1;
}

export function worldToGrid(
  x: number,
  z: number,
  cfg: ElevationGridConfig = STREET_GRID_CONFIG
): GridCoords {
  const dim = getGridDimension(cfg);
  const gx = Math.max(0, Math.min(dim - 1, Math.round((x + cfg.gridRadius) / cfg.cellSize)));
  const gz = Math.max(0, Math.min(dim - 1, Math.round((z + cfg.gridRadius) / cfg.cellSize)));
  return { gx, gz };
}

export function gridToWorld(
  gx: number,
  gz: number,
  cfg: ElevationGridConfig = STREET_GRID_CONFIG
): Vec2 {
  return {
    x: -cfg.gridRadius + gx * cfg.cellSize,
    z: -cfg.gridRadius + gz * cfg.cellSize,
  };
}

/**
 * Converts a sampled elevation array (height above street level y = 0) into traversal costs:
 * - Open street/plaza (height <= 3.5m): cost 1.0
 * - Low curb / tree canopy (3.5..7.5m): cost 4.5
 * - Building roof (> 7.5m): cost 42.0 (heavily avoided so ground units channel down real streets!)
 */
export function buildStreetCostMap(
  elevations: Float32Array,
  cfg: ElevationGridConfig = STREET_GRID_CONFIG,
  isWaterFn?: (x: number, z: number) => boolean
): Float32Array {
  const dim = getGridDimension(cfg);
  const costs = new Float32Array(elevations.length);
  for (let i = 0; i < elevations.length; i++) {
    if (isWaterFn) {
      const gx = i % dim;
      const gz = Math.floor(i / dim);
      const world = gridToWorld(gx, gz, cfg);
      if (isWaterFn(world.x, world.z)) {
        // Impassable water barrier for ground units!
        costs[i] = 10000;
        continue;
      }
    }
    const h = elevations[i];
    if (!Number.isFinite(h) || h <= 3.5) {
      costs[i] = 1.0;
    } else if (h <= 7.5) {
      costs[i] = 4.5;
    } else {
      costs[i] = 42.0;
    }
  }
  return costs;
}

/**
 * Runs 8-connected A* on the street cost grid from `start` to `goal` and simplifies
 * collinear waypoints into a clean ApproachCorridor polyline.
 */
export function computeStreetPath(
  costMap: Float32Array,
  startWorld: Vec2,
  goalWorld: Vec2,
  cfg: ElevationGridConfig = STREET_GRID_CONFIG
): Vec2[] {
  const dim = getGridDimension(cfg);
  const start = worldToGrid(startWorld.x, startWorld.z, cfg);
  const goal = worldToGrid(goalWorld.x, goalWorld.z, cfg);

  const idx = (gx: number, gz: number) => gz * dim + gx;
  const startIdx = idx(start.gx, start.gz);
  const goalIdx = idx(goal.gx, goal.gz);

  const gScore = new Float32Array(dim * dim).fill(Infinity);
  const fScore = new Float32Array(dim * dim).fill(Infinity);
  const cameFrom = new Int32Array(dim * dim).fill(-1);
  const closed = new Uint8Array(dim * dim);

  const open: number[] = [startIdx];
  gScore[startIdx] = 0;
  fScore[startIdx] = Math.hypot(goal.gx - start.gx, goal.gz - start.gz);

  const dirs = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, -1, Math.SQRT2],
  ];

  let found = false;
  while (open.length > 0) {
    // Pick lowest fScore in open set
    let bestPos = 0;
    let bestF = fScore[open[0]];
    for (let i = 1; i < open.length; i++) {
      const f = fScore[open[i]];
      if (f < bestF) {
        bestF = f;
        bestPos = i;
      }
    }
    const current = open[bestPos];
    open.splice(bestPos, 1);

    if (current === goalIdx) {
      found = true;
      break;
    }
    if (closed[current]) continue;
    closed[current] = 1;

    const cx = current % dim;
    const cz = Math.floor(current / dim);

    for (const [dx, dz, stepDist] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nx >= dim || nz < 0 || nz >= dim) continue;
      const nIdx = idx(nx, nz);
      if (closed[nIdx]) continue;

      const stepCost = stepDist * (costMap[nIdx] ?? 1);
      const tentativeG = gScore[current] + stepCost;
      if (tentativeG < gScore[nIdx]) {
        cameFrom[nIdx] = current;
        gScore[nIdx] = tentativeG;
        fScore[nIdx] = tentativeG + Math.hypot(goal.gx - nx, goal.gz - nz);
        if (!open.includes(nIdx)) {
          open.push(nIdx);
        }
      }
    }
  }

  if (!found) {
    return [startWorld, goalWorld];
  }

  // Reconstruct cell sequence
  const rawPts: Vec2[] = [];
  let cur = goalIdx;
  while (cur !== -1) {
    const gx = cur % dim;
    const gz = Math.floor(cur / dim);
    rawPts.push(gridToWorld(gx, gz, cfg));
    cur = cameFrom[cur];
  }
  rawPts.reverse();

  // Simplify waypoints: keep start, turns, and goal (stride/angle pruning)
  const simplified: Vec2[] = [rawPts[0]];
  for (let i = 1; i < rawPts.length - 1; i++) {
    const prev = simplified[simplified.length - 1];
    const curr = rawPts[i];
    const next = rawPts[i + 1];
    const d1x = curr.x - prev.x;
    const d1z = curr.z - prev.z;
    const d2x = next.x - curr.x;
    const d2z = next.z - curr.z;
    const cross = Math.abs(d1x * d2z - d1z * d2x);
    const distPrev = Math.hypot(d1x, d1z);
    if (cross > 15 || distPrev >= 58) {
      simplified.push(curr);
    }
  }
  simplified.push(rawPts[rawPts.length - 1]);
  return simplified;
}

/**
 * Generates 4 street-following approach corridors from the 4 cardinal/diagonal
 * outer perimeter sectors into the HQ perimeter.
 */
export function buildMapAwareCorridors(
  elevations: Float32Array,
  cfg: ElevationGridConfig = STREET_GRID_CONFIG,
  isWaterFn?: (x: number, z: number) => boolean,
  baseCorridors?: ApproachCorridor[]
): ApproachCorridor[] {
  const costMap = buildStreetCostMap(elevations, cfg, isWaterFn);
  const sectorAnchors: Array<{ id: number; name: string; start: Vec2; goal: Vec2 }> =
    baseCorridors && baseCorridors.length > 0
      ? baseCorridors.map((c) => ({
          id: c.id,
          name: c.name,
          start: c.waypoints[0],
          goal: c.waypoints[c.waypoints.length - 1],
        }))
      : [
          { id: 0, name: 'Axe Ouest', start: { x: -240, z: 80 }, goal: { x: -34, z: 8 } },
          { id: 1, name: 'Axe Sud-Est', start: { x: 180, z: 200 }, goal: { x: 24, z: 26 } },
          { id: 2, name: 'Axe Nord-Est', start: { x: 230, z: -80 }, goal: { x: 32, z: -10 } },
          { id: 3, name: 'Axe Nord-Ouest', start: { x: -175, z: -185 }, goal: { x: -22, z: -24 } },
        ];

  return sectorAnchors.map((sec) => ({
    id: sec.id,
    name: sec.name,
    waypoints: computeStreetPath(costMap, sec.start, sec.goal, cfg),
  }));
}

/**
 * Evaluates whether a weapon impact hits an enemy's luminous vulnerability weak-point node
 * for 2.0x critical damage.
 */
export function evaluateWeakPointHit(
  hitX: number,
  hitY: number,
  hitZ: number,
  weakX: number,
  weakY: number,
  weakZ: number,
  weakRadius: number,
  baseDamage: number
): { damage: number; isCritical: boolean } {
  const dx = hitX - weakX;
  const dy = hitY - weakY;
  const dz = hitZ - weakZ;
  const isCritical = dx * dx + dy * dy + dz * dz <= weakRadius * weakRadius;
  return {
    damage: isCritical ? Math.round(baseDamage * 2.0) : baseDamage,
    isCritical,
  };
}
