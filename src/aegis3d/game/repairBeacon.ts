/**
 * F4d — Repair Beacon (bible #07), pure logic (no three.js).
 *
 * A fixed module placed like a turret (150 ⚡), meant for a roof near the Relay (bible). It
 * never fires: its nanite swarm repairs the Relay and the turrets next to it. The bible gives
 * no repair range or rate (its "24 m" is the height of its light column), so these are the
 * CTO's proposal, to be judged in a test game by the CEO:
 * - the Relay, when the beacon stands within 75 m of its centre (the dome is 38 m: a beacon
 *   placed close to it), +5 HP/s;
 * - every turret (Pylon included) within 60 m of it, +10 HP/s, the beacon itself excepted;
 * - beacons do not stack on the same target (two beacons repair at the rate of one), so the
 *   Relay cannot be made immortal by piling them up;
 * - it repairs while the simulation runs (preparation and wave), not while a Sapper EMP has
 *   it short-circuited; the ground units attack it like any turret.
 * Everything in metres and seconds, sector frame (Relay at the origin).
 */

export const REPAIR_BEACON = {
  cost: 150,
  maxHp: 220,
  /** The Relay is repaired when the beacon's centre is this close to the Relay's centre. */
  relayReach: 75,
  relayRate: 5,
  /** Turrets repaired within this distance (centre to centre). */
  turretReach: 60,
  turretRate: 10,
  /** Height in game: bible pod 3.2 m × 3.5 (ground units share the × 3.5 rule). */
  gameHeight: 3.2 * 3.5,
  /** Its light column: bible 24 m × 3.5. */
  columnHeight: 24 * 3.5,
} as const;

/** A beacon as the repair rules see it. */
export interface BeaconSite {
  x: number;
  z: number;
  /** Working (not EMP-disabled). */
  active: boolean;
}

/** A turret that may be repaired (`isBeacon`: the beacons never repair themselves). */
export interface RepairableTurret {
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  isBeacon?: boolean;
}

/** Does this beacon reach the Relay? */
export function beaconReachesRelay(b: BeaconSite): boolean {
  return b.active && b.x * b.x + b.z * b.z <= REPAIR_BEACON.relayReach * REPAIR_BEACON.relayReach;
}

/** Repair rate (HP/s) of the Relay: one beacon's worth if any reaches it (no stacking). */
export function relayRepairRate(beacons: readonly BeaconSite[]): number {
  return beacons.some(beaconReachesRelay) ? REPAIR_BEACON.relayRate : 0;
}

/** Index of the beacon repairing this turret (the nearest working one in reach), or −1. */
export function beaconFor(t: RepairableTurret, beacons: readonly BeaconSite[]): number {
  if (t.isBeacon) return -1;
  let best = -1;
  let bestD = REPAIR_BEACON.turretReach * REPAIR_BEACON.turretReach;
  for (let i = 0; i < beacons.length; i++) {
    const b = beacons[i]!;
    if (!b.active) continue;
    const d = (b.x - t.x) ** 2 + (b.z - t.z) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** HP after `dt` seconds of repair at `rate`, never above the maximum. */
export function repaired(hp: number, maxHp: number, rate: number, dt: number): number {
  if (hp <= 0 || hp >= maxHp) return hp;
  return Math.min(maxHp, hp + rate * dt);
}
