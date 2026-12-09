import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Draw-call reduction for the detailed (multi-mesh, animated) unit models.
 *
 * Each heavy model is built from 90–200 small meshes; most are rigid decoration that never
 * moves relative to its animated pivot (rivets, plates, pipes, panels, ribs). Merging
 * unreferenced rigid meshes that share an animated ancestor ("rigid root") and a material
 * collapses their draw calls while keeping every animation, weak-point anchor and material
 * swap (FLIR, hit-flash) intact.
 *
 * Safety rule: a mesh or group is only merged/flattened if the model instance does NOT hold
 * a reference to it. Animated parts, visibility toggles and anchors are referenced from fields,
 * arrays or small records on the model, so they act as rigid boundaries and stay untouched.
 */

const KEEP_ATTRIBUTES = ['position', 'normal', 'uv', 'color'] as const;

/** Objects referenced from the model's own fields (scanned several levels deep). */
export function collectReferencedObjects(model: object, maxDepth = 6): Set<THREE.Object3D> {
  const found = new Set<THREE.Object3D>();
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if ((value as THREE.Object3D).isObject3D) {
      found.add(value as THREE.Object3D);
      return; // do not descend into the scene graph itself
    }
    if (depth <= 0) return;
    if (Array.isArray(value)) {
      for (const v of value) visit(v, depth - 1);
      return;
    }
    // Skip three.js resources, math primitives and typed arrays
    if (
      ArrayBuffer.isView(value) ||
      (value as THREE.Material).isMaterial ||
      (value as THREE.BufferGeometry).isBufferGeometry ||
      (value as THREE.Texture).isTexture ||
      (value as THREE.Vector3).isVector3 ||
      (value as THREE.Vector2).isVector2 ||
      (value as THREE.Quaternion).isQuaternion ||
      value instanceof THREE.Matrix4 ||
      (value as THREE.Color).isColor
    ) {
      return;
    }
    if (value instanceof Map) {
      for (const v of value.values()) visit(v, depth - 1);
      return;
    }
    if (value instanceof Set) {
      for (const v of value.values()) visit(v, depth - 1);
      return;
    }
    for (const key of Object.keys(value)) visit((value as Record<string, unknown>)[key], depth - 1);
  };
  for (const key of Object.keys(model)) visit((model as Record<string, unknown>)[key], maxDepth);
  return found;
}

function isMergeable(mesh: THREE.Mesh, keep: Set<THREE.Object3D>): boolean {
  if (keep.has(mesh) || mesh.children.length > 0) return false;
  if ((mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return false;
  if ((mesh as THREE.BatchedMesh).isBatchedMesh) return false;
  if (Array.isArray(mesh.material)) return false;
  const mat = mesh.material as THREE.Material;
  // Translucent parts depend on per-object sorting: leave them alone
  if (!mat || mat.transparent) return false;
  const geo = mesh.geometry;
  if (!geo?.attributes?.position || Object.keys(geo.morphAttributes).length > 0) return false;
  return true;
}

function attributeSignature(geo: THREE.BufferGeometry): string {
  // bakePart guarantees a 'normal' attribute via computeVertexNormals() if missing
  return KEEP_ATTRIBUTES.filter((n) => n === 'normal' || n in geo.attributes).join('+');
}

function relativeMatrix(node: THREE.Object3D, ancestor: THREE.Object3D): THREE.Matrix4 {
  const chain: THREE.Object3D[] = [];
  for (let cur: THREE.Object3D | null = node; cur && cur !== ancestor; cur = cur.parent) {
    chain.push(cur);
  }
  const m = new THREE.Matrix4();
  for (let i = chain.length - 1; i >= 0; i--) {
    chain[i].updateMatrix();
    m.multiply(chain[i].matrix);
  }
  return m;
}

/** Reverses triangle winding in a non-indexed geometry (compensates for negative-scale mirroring). */
function reverseNonIndexedWinding(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position;
  if (!pos) return;
  const vertCount = pos.count;
  for (const attr of Object.values(geo.attributes)) {
    const ba = attr as THREE.BufferAttribute;
    const itemSize = ba.itemSize;
    const arr = ba.array as Float32Array;
    for (let v = 0; v + 2 < vertCount; v += 3) {
      const i1 = (v + 1) * itemSize;
      const i2 = (v + 2) * itemSize;
      for (let k = 0; k < itemSize; k++) {
        const tmp = arr[i1 + k];
        arr[i1 + k] = arr[i2 + k];
        arr[i2 + k] = tmp;
      }
    }
    ba.needsUpdate = true;
  }
}

/** Geometry baked into `rigidRoot`'s local space, non-indexed, only the shared attribute set. */
function bakePart(mesh: THREE.Mesh, rigidRoot: THREE.Object3D): THREE.BufferGeometry {
  const src = mesh.geometry;
  const g = (src.index ? src.toNonIndexed() : src.clone()) as THREE.BufferGeometry;
  for (const name of Object.keys(g.attributes)) {
    if (!(KEEP_ATTRIBUTES as readonly string[]).includes(name)) g.deleteAttribute(name);
  }
  g.clearGroups();
  const rel = relativeMatrix(mesh, rigidRoot);
  g.applyMatrix4(rel);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (rel.determinant() < 0) reverseNonIndexedWinding(g);
  return g;
}

export interface MergeReport {
  meshesBefore: number;
  meshesAfter: number;
  /** Newly created merged BufferGeometries (caller should dispose these in model.dispose()). */
  mergedGeometries: THREE.BufferGeometry[];
}

interface BucketEntry {
  mesh: THREE.Mesh;
  rigidRoot: THREE.Object3D;
}

/**
 * Merges unreferenced, rigid meshes that share an animated ancestor (`rigidRoot`), a material
 * and compatible render flags. Returns mesh counts before/after and all newly allocated
 * geometries so the model can dispose them cleanly.
 */
export function mergeStaticMeshes(root: THREE.Object3D, keep: Set<THREE.Object3D>): MergeReport {
  let meshesBefore = 0;
  const buckets = new Map<string, BucketEntry[]>();
  const candidateEmptyGroups = new Set<THREE.Object3D>();

  const walk = (node: THREE.Object3D, rigidRoot: THREE.Object3D, ancestorVisible: boolean) => {
    const isBoundary = node === root || keep.has(node);
    const currentRoot = isBoundary ? node : rigidRoot;
    const effectiveVisible = isBoundary ? true : ancestorVisible && node.visible;

    for (const child of node.children) {
      const childMesh = child as THREE.Mesh;
      if (childMesh.isMesh) {
        meshesBefore++;
        if (effectiveVisible && isMergeable(childMesh, keep)) {
          const mat = childMesh.material as THREE.Material;
          const key = [
            currentRoot.uuid,
            mat.uuid,
            attributeSignature(childMesh.geometry),
            childMesh.visible ? 1 : 0,
            childMesh.renderOrder,
            childMesh.layers.mask,
            childMesh.frustumCulled ? 1 : 0,
          ].join('|');
          const list = buckets.get(key);
          const entry: BucketEntry = { mesh: childMesh, rigidRoot: currentRoot };
          if (list) list.push(entry);
          else buckets.set(key, [entry]);
        } else if (child.children.length > 0) {
          walk(child, child, true);
        }
      } else if (
        (child as THREE.Light).isLight ||
        (child as THREE.Sprite).isSprite ||
        (child as THREE.Points).isPoints ||
        (child as THREE.Line).isLine
      ) {
        if (child.children.length > 0) walk(child, child, true);
      } else {
        walk(child, currentRoot, effectiveVisible);
      }
    }
  };

  if ((root as THREE.Mesh).isMesh) meshesBefore++;
  walk(root, root, true);

  const mergedGeometries: THREE.BufferGeometry[] = [];

  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const rigidRoot = list[0].rigidRoot;
    const parts = list.map((e) => bakePart(e.mesh, rigidRoot));
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) continue;

    mergedGeometries.push(merged);
    const first = list[0].mesh;
    const mesh = new THREE.Mesh(merged, first.material);
    mesh.name = `${rigidRoot.name || 'part'}_merged`;
    mesh.castShadow = list.some((e) => e.mesh.castShadow);
    mesh.receiveShadow = list.some((e) => e.mesh.receiveShadow);
    mesh.renderOrder = first.renderOrder;
    mesh.layers.mask = first.layers.mask;
    mesh.frustumCulled = first.frustumCulled;
    mesh.visible = first.visible;

    for (const e of list) {
      const p = e.mesh.parent;
      if (p) {
        p.remove(e.mesh);
        if (p !== rigidRoot && !keep.has(p)) candidateEmptyGroups.add(p);
      }
    }
    rigidRoot.add(mesh);
  }

  // Prune intermediate unreferenced groups that became completely empty
  for (const g of candidateEmptyGroups) {
    let cur: THREE.Object3D | null = g;
    while (cur && cur !== root && !keep.has(cur) && cur.children.length === 0 && cur.parent) {
      const parent: THREE.Object3D = cur.parent;
      parent.remove(cur);
      cur = parent;
    }
  }

  let meshesAfter = 0;
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshesAfter++;
  });
  return { meshesBefore, meshesAfter, mergedGeometries };
}
