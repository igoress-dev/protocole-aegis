import * as THREE from 'three';

/**
 * Rigid-part "skeleton" for the AEGIS robot dogs (Fenrir, Lynx), built at load time
 * from Tripo segmented GLBs (`tripo_part_N` meshes). A robot is made of rigid parts, so
 * instead of a skinned rig (Tripo's auto-rig missed a leg on the Fenrir and tied half
 * the hammer bar to a hip bone) every moving part hangs from a pivot group:
 *
 *   model ─ body ─┬─ torso parts
 *                 ├─ hip[i] ─ thigh ─ knee[i] ─ shin           (×4 legs)
 *                 ├─ tilt ─ housing parts ─ spin ─ rotor parts  (Fenrir)
 *                 └─ gunYaw ─ gunPitch ─ gun parts              (Lynx)
 *
 * Everything is computed in the GLB's own (raw Tripo) frame, so the caller can still
 * rotate / scale / place the scene afterwards. `forward` and `lateral` give the raw
 * axes: hips, knees, rotor tilt and gun pitch turn about `lateral`.
 */

export interface DogLegSpec {
  thigh: number[];
  shin: number[];
}

export interface DogRigSpec {
  /** Raw unit vector pointing to the dog's nose. */
  forward: THREE.Vector3;
  /** Raw unit vector across the body (hip / knee hinge axis). */
  lateral: THREE.Vector3;
  torso: number[];
  legs: DogLegSpec[];
  /** Fenrir: parts that tilt with the rotor (motor housing) and parts that spin. */
  housing?: number[];
  rotor?: number[];
  /** Part whose centre is the rotor hub. */
  rotorHub?: number;
  /** Lynx: rail-gun parts (yaw + pitch about the receiver). */
  gun?: number[];
  /** Part whose lower centre is the gun mount. */
  gunMount?: number;
}

export interface DogLeg {
  hip: THREE.Group;
  knee: THREE.Group;
  shin: THREE.Object3D[];
  /** +1 / −1: hip rotation sign (about `lateral`) that folds this leg (knee −2×). */
  fold: number;
  /** Front leg (hip ahead of the body centre)? */
  front: boolean;
  /** Side of the body: sign of the hip along `lateral`. */
  side: number;
}

export interface DogRig {
  body: THREE.Group;
  legs: DogLeg[];
  tilt?: THREE.Group;
  spin?: THREE.Group;
  gunYaw?: THREE.Group;
  gunPitch?: THREE.Group;
  /** Lynx: slides back along the barrel on recoil (child of gunPitch, holds the gun). */
  gunRecoil?: THREE.Group;
  /** Lynx: muzzle and optical scope, in gunRecoil-local coordinates. */
  muzzle?: THREE.Vector3;
  scope?: THREE.Vector3;
  /** Fenrir: hammer sweep radius in spin-local units (raw). */
  rotorRadius?: number;
  spec: DogRigSpec;
  /** Lowest point of the feet at rest, in the model frame (for re-grounding). */
  restFootY: number;
  restBodyY: number;
  /** +1 or -1: sign of a `lateral` rotation that lowers the front (nose down). */
  noseDownSign: number;
}

/** Fenrir, `fenrir_rotor_seg_detailed.glb` (34 parts). Nose (twin cyan brow strips) = raw +X, lateral = Z. */
export const FENRIR_RIG: DogRigSpec = {
  forward: new THREE.Vector3(1, 0, 0),
  lateral: new THREE.Vector3(0, 0, 1),
  torso: [0, 17, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32],
  legs: [
    { thigh: [1], shin: [5] }, // rear (−X), −Z side
    { thigh: [2], shin: [11] }, // rear (−X), +Z side
    { thigh: [3], shin: [6] }, // front (+X), +Z side
    { thigh: [4], shin: [14] }, // front (+X), −Z side
  ],
  housing: [7, 15, 16, 18, 33],
  rotor: [8, 9, 10, 12, 13],
  rotorHub: 10,
};

/** Lynx, `lynx_gun_seg.glb` (12 parts). Nose = raw −Z, lateral = X. */
export const LYNX_RIG: DogRigSpec = {
  forward: new THREE.Vector3(0, 0, -1),
  lateral: new THREE.Vector3(1, 0, 0),
  torso: [1],
  legs: [
    { thigh: [2], shin: [6] }, // front, +X side
    { thigh: [9], shin: [8] }, // front, −X side
    { thigh: [4], shin: [7] }, // rear, +X side
    { thigh: [5], shin: [10] }, // rear, −X side
  ],
  gun: [0, 3, 11],
  gunMount: 0,
};

function partsByIndex(root: THREE.Object3D): Map<number, THREE.Object3D> {
  const map = new Map<number, THREE.Object3D>();
  root.traverse((o) => {
    const m = /^tripo_part_(\d+)$/.exec(o.name);
    if (m && (o as THREE.Mesh).isMesh) map.set(Number(m[1]), o);
  });
  return map;
}

/** World-space vertex samples of some meshes (at most ~`max` points). */
function samples(objs: THREE.Object3D[], max = 600): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  let total = 0;
  for (const o of objs) total += ((o as THREE.Mesh).geometry?.attributes.position?.count ?? 0);
  const step = Math.max(1, Math.floor(total / max));
  for (const o of objs) {
    const pos = (o as THREE.Mesh).geometry?.attributes.position;
    if (!pos) continue;
    for (let i = 0; i < pos.count; i += step) out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
  }
  return out;
}

/** Where two parts touch: mean of the closest vertex pairs (joint centre). */
function contact(a: THREE.Object3D[], b: THREE.Object3D[]): THREE.Vector3 {
  const pa = samples(a);
  const pb = samples(b);
  const pairs: { d: number; m: THREE.Vector3 }[] = [];
  for (const p of pa) {
    let best = Infinity;
    let q: THREE.Vector3 | null = null;
    for (const r of pb) {
      const d = p.distanceToSquared(r);
      if (d < best) { best = d; q = r; }
    }
    if (q) pairs.push({ d: best, m: p.clone().add(q).multiplyScalar(0.5) });
  }
  pairs.sort((x, y) => x.d - y.d);
  const keep = pairs.slice(0, Math.max(8, Math.floor(pairs.length * 0.05)));
  const c = new THREE.Vector3();
  for (const k of keep) c.add(k.m);
  return c.divideScalar(keep.length);
}

function boxOf(objs: THREE.Object3D[]): THREE.Box3 {
  const b = new THREE.Box3();
  for (const o of objs) b.expandByObject(o);
  return b;
}

/** A pivot group placed at `world` (model frame) under `parent`. */
function pivot(parent: THREE.Object3D, world: THREE.Vector3, name: string): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  parent.add(g);
  parent.updateMatrixWorld(true);
  g.position.copy(parent.worldToLocal(world.clone()));
  g.updateMatrixWorld(true);
  return g;
}

/** Rebuild `root` (a freshly loaded / cloned segmented GLB scene) into a rigid rig. */
export function buildDogRig(root: THREE.Object3D, spec: DogRigSpec): DogRig {
  // Work in the raw frame: no transform on the root while we measure.
  const saved = { p: root.position.clone(), q: root.quaternion.clone(), s: root.scale.clone() };
  root.position.set(0, 0, 0);
  root.quaternion.identity();
  root.scale.set(1, 1, 1);
  root.updateMatrixWorld(true);

  const parts = partsByIndex(root);
  const get = (ids: number[]) => ids.map((i) => {
    const p = parts.get(i);
    if (!p) throw new Error(`dogRig: tripo_part_${i} missing`);
    return p;
  });

  const torso = get(spec.torso);
  const torsoBox = boxOf(torso);
  const body = pivot(root, torsoBox.getCenter(new THREE.Vector3()), 'dogBody');
  for (const t of torso) body.attach(t);

  const legs: DogLeg[] = spec.legs.map((l, i) => {
    const thigh = get(l.thigh);
    const shin = get(l.shin);
    // Joints where the parts actually touch: hip = thigh ↔ torso, knee = thigh ↔ shin.
    const hip = pivot(body, contact(thigh, torso), `hip${i}`);
    const knee = pivot(hip, contact(thigh, shin), `knee${i}`);
    for (const t of thigh) hip.attach(t);
    for (const s of shin) knee.attach(s);
    // Fold direction: the hip sign (knee −2×) that shortens the leg's vertical reach.
    const reach = (sgn: number) => {
      hip.quaternion.setFromAxisAngle(spec.lateral, sgn * 0.25);
      knee.quaternion.setFromAxisAngle(spec.lateral, -2 * sgn * 0.25);
      root.updateMatrixWorld(true);
      const y = boxOf(shin).min.y;
      hip.quaternion.identity();
      knee.quaternion.identity();
      return y;
    };
    const fold = reach(1) > reach(-1) ? 1 : -1;
    root.updateMatrixWorld(true);
    const hipRel = hip.position.clone().applyMatrix4(body.matrix);
    const centre = torsoBox.getCenter(new THREE.Vector3());
    const front = hipRel.clone().sub(centre).dot(spec.forward) > 0;
    const side = Math.sign(hipRel.clone().sub(centre).dot(spec.lateral)) || 1;
    return { hip, knee, shin, fold, front, side };
  });

  let tilt: THREE.Group | undefined;
  let spin: THREE.Group | undefined;
  let rotorRadius: number | undefined;
  if (spec.rotor && spec.rotorHub !== undefined) {
    const housing = get(spec.housing ?? []);
    const hub = boxOf(get([spec.rotorHub]));
    const hb = housing.length ? boxOf(housing) : hub;
    const hubC = hub.getCenter(new THREE.Vector3());
    // Tilt about the base of the motor housing, under the hub.
    tilt = pivot(body, new THREE.Vector3(hubC.x, hb.min.y, hubC.z), 'rotorTilt');
    for (const h of housing) tilt.attach(h);
    spin = pivot(tilt, hubC, 'rotorSpin');
    const rotorParts = get(spec.rotor);
    for (const r of rotorParts) spin.attach(r);
    root.updateMatrixWorld(true);
    const hubW = spin.getWorldPosition(new THREE.Vector3());
    rotorRadius = 0;
    for (const p of samples(rotorParts, 800)) rotorRadius = Math.max(rotorRadius, Math.hypot(p.x - hubW.x, p.z - hubW.z));
  }

  let gunYaw: THREE.Group | undefined;
  let gunPitch: THREE.Group | undefined;
  let gunRecoil: THREE.Group | undefined;
  let muzzle: THREE.Vector3 | undefined;
  let scope: THREE.Vector3 | undefined;
  if (spec.gun && spec.gunMount !== undefined) {
    const mb = boxOf(get([spec.gunMount]));
    const mount = mb.getCenter(new THREE.Vector3());
    mount.y = mb.min.y + (mb.max.y - mb.min.y) * 0.2;
    gunYaw = pivot(body, mount, 'gunYaw');
    gunPitch = pivot(gunYaw, mount, 'gunPitch');
    gunRecoil = pivot(gunPitch, mount, 'gunRecoil');
    const gunParts = get(spec.gun);
    for (const g of gunParts) gunRecoil.attach(g);
    root.updateMatrixWorld(true);
    // Muzzle: the gun vertices furthest along `forward`; scope: the highest ones.
    const pts = samples(gunParts, 1500);
    let best = -Infinity;
    let top = -Infinity;
    const m = new THREE.Vector3();
    const sc = new THREE.Vector3();
    for (const p of pts) {
      const f = p.dot(spec.forward);
      if (f > best) { best = f; m.copy(p); }
      if (p.y > top) { top = p.y; sc.copy(p); }
    }
    const tip = pts.filter((p) => p.dot(spec.forward) > best - 0.01);
    if (tip.length) m.set(0, 0, 0).add(tip.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(tip.length));
    muzzle = gunRecoil.worldToLocal(m.clone());
    scope = gunRecoil.worldToLocal(sc.clone());
  }

  // Sign of a lateral rotation that brings the nose down.
  const probe = spec.forward.clone().applyAxisAngle(spec.lateral, 0.1);
  const noseDownSign = probe.y < 0 ? 1 : -1;

  root.updateMatrixWorld(true);
  const restFootY = boxOf(legs.flatMap((l) => l.shin)).min.y;
  const rig: DogRig = {
    body, legs, tilt, spin, gunYaw, gunPitch, gunRecoil, muzzle, scope, rotorRadius,
    spec, restFootY, restBodyY: body.position.y, noseDownSign,
  };

  root.position.copy(saved.p);
  root.quaternion.copy(saved.q);
  root.scale.copy(saved.s);
  root.updateMatrixWorld(true);
  return rig;
}

export interface DogPose {
  /** 0 = standing, 1 = full crouch (hips and knees folded, body lowered). */
  crouch: number;
  /** Rotor disc tilt toward the nose, radians (Fenrir). */
  rotorTilt: number;
  /** Gun depression (+ = down), radians (Lynx). */
  gunDown: number;
  gunYaw: number;
  /** Per-leg gait command (same order as `rig.legs`): swing + = foot toward the tail, lift 0..1. */
  legs?: { swing: number; lift: number }[];
  /** Extra body height (raw units) after re-grounding: breathing, bounce, hit shudder. */
  bob?: number;
  /** Gun slide back along the barrel, raw units (recoil). */
  recoil?: number;
}

/** Extra fold (rad) of a leg lifted in swing. */
export const LIFT_HIP = 0.32;

/** Hip fold at full crouch; the knee folds twice as much so the feet stay under the hips. */
export const CROUCH_HIP = 0.55;

/** Apply a pose and re-ground the feet. `root` is the rig's GLB scene (any transform). */
export function poseDog(root: THREE.Object3D, rig: DogRig, pose: DogPose): void {
  const ax = rig.spec.lateral;
  const a = CROUCH_HIP * THREE.MathUtils.clamp(pose.crouch, 0, 1);
  rig.legs.forEach((l, i) => {
    const cmd = pose.legs?.[i];
    const f = a + (cmd ? cmd.lift * LIFT_HIP : 0);
    // Hip one way, knee twice the other way: the foot stays under the hip as it folds.
    // A nose-down hip rotation moves the foot toward the tail: that is the gait swing.
    const swing = cmd ? cmd.swing * rig.noseDownSign : 0;
    l.hip.quaternion.setFromAxisAngle(ax, l.fold * f + swing);
    l.knee.quaternion.setFromAxisAngle(ax, -2 * l.fold * f);
  });
  if (rig.tilt) rig.tilt.quaternion.setFromAxisAngle(ax, pose.rotorTilt * rig.noseDownSign);
  if (rig.gunPitch) rig.gunPitch.quaternion.setFromAxisAngle(ax, pose.gunDown * rig.noseDownSign);
  if (rig.gunYaw) rig.gunYaw.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), pose.gunYaw);
  if (rig.gunRecoil) rig.gunRecoil.position.copy(rig.spec.forward).multiplyScalar(-(pose.recoil ?? 0));

  // Re-ground: measure the feet in the model frame and drop the body to keep them down.
  rig.body.position.y = rig.restBodyY;
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const feet = new THREE.Box3();
  for (const l of rig.legs) for (const s of l.shin) feet.expandByObject(s);
  feet.applyMatrix4(inv);
  rig.body.position.y -= feet.min.y - rig.restFootY;
  rig.body.position.y += pose.bob ?? 0;
  root.updateMatrixWorld(true);
}

/** Spin the rotor (Fenrir) by `dAngle` radians about its hub. */
export function spinRotor(rig: DogRig, dAngle: number): void {
  if (rig.spin) rig.spin.rotateY(dAngle);
}
