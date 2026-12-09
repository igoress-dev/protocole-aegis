import * as THREE from 'three';

/**
 * Shared helpers of the Tripo biped rigs driven by procedural IK (Goliath, Gorille Titan):
 * bone lookup, world-space bone rotations and an analytical 2-bone IK with a pole constraint.
 * Each function keeps its own scratch objects: callers may pass any vector they own.
 */

const sanitize = (n: string): string => THREE.PropertyBinding.sanitizeNodeName(n);
const clamp = THREE.MathUtils.clamp;

export function findBone(root: THREE.Object3D, name: string, owner = 'BipedRig'): THREE.Bone {
  const wanted = sanitize(name);
  let found: THREE.Bone | null = null;
  root.traverse((o) => {
    if (!found && (o as THREE.Bone).isBone && o.name === wanted) found = o as THREE.Bone;
  });
  if (!found) throw new Error(`[${owner}] bone not found: ${name}`);
  return found;
}

export function findSkinnedMesh(root: THREE.Object3D, owner = 'BipedRig'): THREE.SkinnedMesh {
  let mesh: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
  });
  if (!mesh) throw new Error(`[${owner}] no skinned mesh in asset`);
  return mesh;
}

export function isDescendantOrSelf(o: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

/** Soft radial sprite texture (flames, dust, glows). */
export function radialTexture(stops: [number, string][], size = 128): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [o, col] of stops) g.addColorStop(o, col);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _qp = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();

export function worldQuat(o: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
  o.matrixWorld.decompose(_pos, out, _scale);
  return out;
}

/** Applies a world-space rotation on top of the bone's current orientation. */
export function rotateBoneWorld(bone: THREE.Object3D, qWorld: THREE.Quaternion): void {
  const parent = bone.parent;
  if (!parent) return;
  worldQuat(parent, _qp);
  _q1.copy(_qp).invert().multiply(qWorld).multiply(_qp);
  bone.quaternion.premultiply(_q1);
  bone.updateMatrixWorld(true);
}

/** Sets a bone's world orientation (keeps its position). */
export function setBoneWorldQuat(bone: THREE.Object3D, qWorld: THREE.Quaternion): void {
  const parent = bone.parent;
  if (!parent) return;
  worldQuat(parent, _qp);
  bone.quaternion.copy(_qp.invert().multiply(qWorld));
  bone.updateMatrixWorld(true);
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _q0 = new THREE.Quaternion();

/** Analytical 2-bone IK: rotates `upper` and `lower` so that `tip` (world) reaches `target`. */
export function solveTwoBone(
  upper: THREE.Bone,
  lower: THREE.Bone,
  tipOf: (out: THREE.Vector3) => THREE.Vector3,
  target: THREE.Vector3,
  up: THREE.Vector3
): void {
  upper.getWorldPosition(_a);
  lower.getWorldPosition(_b);
  tipOf(_c);
  const lab = _a.distanceTo(_b);
  const lcb = _b.distanceTo(_c);
  const lat = clamp(_a.distanceTo(target), 0.01, lab + lcb - 1e-3);
  _v0.subVectors(_c, _a).normalize();
  _v1.subVectors(_b, _a).normalize();
  _v2.subVectors(_a, _b).normalize();
  _v3.subVectors(_c, _b).normalize();
  const acab0 = Math.acos(clamp(_v0.dot(_v1), -1, 1));
  const babc0 = Math.acos(clamp(_v2.dot(_v3), -1, 1));
  const acab1 = Math.acos(clamp((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat), -1, 1));
  const babc1 = Math.acos(clamp((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb), -1, 1));
  _axis.crossVectors(_v0, _v1);
  if (_axis.lengthSq() < 1e-10) _axis.crossVectors(_v0, up);
  _axis.normalize();
  rotateBoneWorld(upper, _q0.setFromAxisAngle(_axis, acab1 - acab0));
  rotateBoneWorld(lower, _q0.setFromAxisAngle(_axis, babc1 - babc0));
  upper.getWorldPosition(_a);
  tipOf(_c);
  _v0.subVectors(_c, _a).normalize();
  _v1.subVectors(target, _a).normalize();
  rotateBoneWorld(upper, _q0.setFromUnitVectors(_v0, _v1));
}

const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _cross = new THREE.Vector3();
const _pq = new THREE.Quaternion();

/**
 * Pole constraint: spins the solved chain around the root → target line so the middle joint
 * points along `pole` (knees forward, elbows back/out), whatever the rest pose.
 */
export function applyPole(upper: THREE.Bone, lower: THREE.Bone, target: THREE.Vector3, pole: THREE.Vector3): void {
  upper.getWorldPosition(_p0);
  _p1.subVectors(target, _p0).normalize(); // chain axis
  lower.getWorldPosition(_p2).sub(_p0);
  _p2.addScaledVector(_p1, -_p2.dot(_p1)); // joint offset ⟂ axis
  const pole2 = _pole.copy(pole).addScaledVector(_p1, -pole.dot(_p1));
  if (_p2.lengthSq() < 1e-8 || pole2.lengthSq() < 1e-8) return;
  _p2.normalize();
  pole2.normalize();
  let ang = Math.acos(clamp(_p2.dot(pole2), -1, 1));
  if (_cross.crossVectors(_p2, pole2).dot(_p1) < 0) ang = -ang;
  rotateBoneWorld(upper, _pq.setFromAxisAngle(_p1, ang));
}
