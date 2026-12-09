import * as THREE from 'three';
import { AEGIS_MAPS, isAegisMaterial, mergedAegisMaterial, type AegisMaps } from './aegisFinish';

/**
 * Rigid parts drawn as one (CEO, 2026-12-04, rendering work, « pièces du camion fusionnées »).
 *
 * A segmented Tripo vehicle is 70 to 165 rigid parts, each a mesh with its own material and its
 * own four textures: on an integrated GPU the frame is spent telling the card about them one by
 * one, not drawing them (measured on an Intel UHD 620: the convoy's 566 parts cost 24 to 45 ms
 * of a 37 to 60 ms frame; the same parts under one material, 10 to 25 ms less).
 *
 * After a vehicle is built, the parts that share a parent cannot move apart: what moves (a
 * wheel, a turret, the dump bed, the Tower's legs) was put in a group of its own by its model.
 * So, per parent: the parts' textures are gathered side by side in one picture per kind (colour,
 * glow, relief, roughness) at their own definition, their triangles in one geometry whose UVs
 * point into that picture, and one mesh with one material replaces them. Same triangles, same
 * texels, same material settings: the image is the same; the originals are hidden, not removed
 * (measures and `show(false)` still find them).
 *
 * Game copy (PERF, 2026-12-04): the lab's file, plus `shared`. The game builds a unit the moment
 * it is deployed, in the middle of a fight: gathering its pictures then would stall that frame.
 * With `shared`, the clones of one model (same parts, same pivots) build each merged mesh once
 * and reuse its geometry and material afterwards (see `TripoDogModel.ts`).
 */
export const MERGE = {
  /** Largest side of a gathered picture (points); a group needing more is split in several meshes. */
  maxAtlas: 4096,
  /** Margin kept inside each part's square of the picture (texels), so that neighbours never bleed in. */
  inset: 0.5,
} as const;

/** Where a part's textures sit in the gathered picture: a square of `size` points at (x, y). */
export interface Tile {
  x: number;
  y: number;
  size: number;
}

const pow2 = (n: number): number => 2 ** Math.ceil(Math.log2(Math.max(1, n)));

/** Place `k` of a Z-order curve: its column and row. */
function zOrder(k: number): [number, number] {
  let x = 0;
  let y = 0;
  for (let bit = 0; k > 0; bit++, k = Math.floor(k / 4)) {
    x += (k % 2) * 2 ** bit;
    y += (Math.floor(k / 2) % 2) * 2 ** bit;
  }
  return [x, y];
}

/**
 * Packs squares (sides rounded up to a power of two) without a gap: biggest first along a
 * Z-order curve, each lands on a multiple of its own side, so its lower definitions (mipmaps)
 * never mix with a neighbour's. Returns the tiles in the order given and the picture's size.
 */
export function packTiles(sizes: readonly number[]): { width: number; height: number; tiles: Tile[] } {
  const order = sizes.map((s, i) => ({ i, size: pow2(s) })).sort((a, b) => b.size - a.size);
  const tiles: Tile[] = new Array<Tile>(sizes.length);
  let area = 0;
  let width = 1;
  let height = 1;
  for (const { i, size } of order) {
    const [cx, cy] = zOrder(area / (size * size));
    const t = { x: cx * size, y: cy * size, size };
    tiles[i] = t;
    area += size * size;
    width = Math.max(width, t.x + size);
    height = Math.max(height, t.y + size);
  }
  return { width: pow2(width), height: pow2(height), tiles };
}

/** Splits squares into lots that each fit a picture of `maxSide` points: indices, biggest first. */
export function binTiles(sizes: readonly number[], maxSide: number): number[][] {
  const order = sizes.map((s, i) => ({ i, area: pow2(s) ** 2 })).sort((a, b) => b.area - a.area);
  const bins: { left: number; items: number[] }[] = [];
  for (const { i, area } of order) {
    let bin = bins.find((b) => b.left >= area);
    if (!bin) {
      bin = { left: maxSide * maxSide, items: [] };
      bins.push(bin);
    }
    bin.left -= area;
    bin.items.push(i);
  }
  return bins.map((b) => b.items);
}

/** A part to merge: its geometry, where it stands in the common parent, its square of the picture. */
export interface PartToMerge {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  tile: Tile;
}

/**
 * One geometry for several parts, in their parent's frame: only the vertices their triangles use
 * (split parts share their attributes), positions and normals moved by each part's own matrix,
 * UVs pointing into the part's tile of a `width` × `height` picture, and `partPosition`, each
 * vertex's place in its own part (what the material's shimmer is drawn from).
 */
export function mergePartGeometries(parts: readonly PartToMerge[], width: number, height: number, inset: number = MERGE.inset): THREE.BufferGeometry {
  const plans = parts.map((p) => {
    const pos = p.geometry.getAttribute('position');
    const index = p.geometry.getIndex();
    const count = index ? index.count : pos.count;
    const at = (k: number): number => (index ? index.getX(k) : k);
    const slot = new Int32Array(pos.count).fill(-1);
    let used = 0;
    for (let k = 0; k < count; k++) if (slot[at(k)] === -1) slot[at(k)] = used++;
    return { ...p, at, count, slot, used };
  });
  const vertices = plans.reduce((n, p) => n + p.used, 0);
  const position = new Float32Array(vertices * 3);
  const normal = new Float32Array(vertices * 3);
  const partPosition = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const indices = new Uint32Array(plans.reduce((n, p) => n + p.count, 0));
  const v = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  let base = 0;
  let written = 0;
  for (const p of plans) {
    const pos = p.geometry.getAttribute('position');
    const nor = p.geometry.getAttribute('normal');
    const tex = p.geometry.getAttribute('uv');
    normalMatrix.getNormalMatrix(p.matrix);
    const span = p.tile.size - 2 * inset;
    for (let i = 0; i < pos.count; i++) {
      const s = p.slot[i]!;
      if (s === -1) continue;
      const o = base + s;
      v.fromBufferAttribute(pos, i);
      partPosition.set([v.x, v.y, v.z], o * 3);
      v.applyMatrix4(p.matrix);
      position.set([v.x, v.y, v.z], o * 3);
      v.fromBufferAttribute(nor, i).applyMatrix3(normalMatrix).normalize();
      normal.set([v.x, v.y, v.z], o * 3);
      uv[o * 2] = (p.tile.x + inset + tex.getX(i) * span) / width;
      uv[o * 2 + 1] = (p.tile.y + inset + tex.getY(i) * span) / height;
    }
    // a mirrored part would show its back: its triangles are wound the other way
    const flip = p.matrix.determinant() < 0;
    for (let k = 0; k + 2 < p.count; k += 3) {
      indices[written + k] = base + p.slot[p.at(k)]!;
      indices[written + k + 1] = base + p.slot[p.at(flip ? k + 2 : k + 1)]!;
      indices[written + k + 2] = base + p.slot[p.at(flip ? k + 1 : k + 2)]!;
    }
    written += p.count;
    base += p.used;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('partPosition', new THREE.BufferAttribute(partPosition, 3));
  g.setIndex(new THREE.BufferAttribute(indices, 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

type Slot = (typeof AEGIS_MAPS)[number];
type Sized = CanvasImageSource & { width: number; height: number };
const imageOf = (t: THREE.Texture | null): Sized | null => (t?.image as Sized | undefined) ?? null;

/** What must be the same for two parts to be drawn with one material (their textures aside). */
function signature(mesh: THREE.Mesh, m: THREE.MeshPhysicalMaterial): string {
  const settings = (t: THREE.Texture | null): string => (t ? [t.flipY, t.colorSpace, t.minFilter, t.magFilter, t.anisotropy, t.channel, t.generateMipmaps].join(',') : '-');
  return [
    m.roughness, m.metalness, m.normalScale.x, m.normalScale.y, m.emissive.getHex(), m.emissiveIntensity,
    m.clearcoat, m.clearcoatRoughness, m.envMapIntensity, m.side, m.opacity, m.color.getHex(),
    JSON.stringify(m.userData.aegis), m.roughnessMap === m.metalnessMap,
    ...AEGIS_MAPS.map((k) => settings(m[k])),
    mesh.castShadow, mesh.receiveShadow, mesh.renderOrder, mesh.layers.mask, mesh.frustumCulled,
  ].join('|');
}

/** A part that can be merged: a visible, plain AEGIS mesh whose UVs stay inside its textures. */
function mergeable(o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial> {
  const mesh = o as THREE.Mesh;
  if (!mesh.isMesh || !mesh.visible || (mesh as THREE.SkinnedMesh).isSkinnedMesh || Array.isArray(mesh.material)) return false;
  const m = mesh.material;
  if (!isAegisMaterial(m) || m.transparent || !imageOf(m.map)) return false;
  const g = mesh.geometry;
  const names = Object.keys(g.attributes).sort().join();
  if (names !== 'normal,position,uv' || Object.keys(g.morphAttributes).length > 0) return false;
  const uv = g.getAttribute('uv');
  const index = g.getIndex();
  const count = index ? index.count : uv.count;
  for (let k = 0; k < count; k++) {
    const i = index ? index.getX(k) : k;
    const u = uv.getX(i);
    const w = uv.getY(i);
    if (u < -1e-3 || u > 1.001 || w < -1e-3 || w > 1.001) return false;
  }
  return true;
}

/** The parts' textures of one kind, side by side in one picture, with the settings of `like`. */
function gather(textures: readonly (THREE.Texture | null)[], tiles: readonly Tile[], width: number, height: number, like: THREE.Texture): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[mergedParts] no 2D canvas');
  ctx.imageSmoothingQuality = 'high';
  textures.forEach((t, i) => {
    const img = imageOf(t);
    const tile = tiles[i]!;
    if (img) ctx.drawImage(img, tile.x, tile.y, tile.size, tile.size);
  });
  const out = new THREE.CanvasTexture(canvas);
  out.flipY = like.flipY;
  out.colorSpace = like.colorSpace;
  out.channel = like.channel;
  out.minFilter = like.minFilter;
  out.magFilter = like.magFilter;
  out.anisotropy = like.anisotropy;
  out.generateMipmaps = like.generateMipmaps;
  out.name = `merged_${like.name}`;
  return out;
}

/** Merged geometries and materials of one model, reused by its clones (key: parent path + parts). */
export type MergedPartsCache = Map<string, { geometry: THREE.BufferGeometry; material: THREE.MeshPhysicalMaterial }>;

/** Names from `root` down to `o`: the same for every clone of a model. */
function pathOf(o: THREE.Object3D, root: THREE.Object3D): string {
  const names: string[] = [];
  for (let x: THREE.Object3D | null = o; x && x !== root; x = x.parent) names.push(x.name);
  return names.reverse().join('/');
}

export interface MergedParts {
  /** The meshes that replace the parts, and the parts they replace (hidden, still in place). */
  readonly meshes: readonly THREE.Mesh[];
  readonly parts: readonly THREE.Mesh[];
  /** Draws the merged meshes (true) or the original parts (false), to compare. */
  show(merged: boolean): void;
  dispose(): void;
}

/**
 * Merges, parent by parent, the AEGIS parts under `root` that can be (two or more with the same
 * material settings). Call it once the vehicle is fully built and measured: from then on its
 * parts are hidden, and what looks for visible meshes finds the merged ones.
 */
export function mergeRigidParts(root: THREE.Object3D, maxAtlas: number = MERGE.maxAtlas, shared?: MergedPartsCache): MergedParts {
  const groups = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>[]>();
  root.traverse((o) => {
    if (!mergeable(o) || !o.parent) return;
    const key = `${o.parent.uuid}|${signature(o, o.material)}`;
    const list = groups.get(key);
    if (list) list.push(o);
    else groups.set(key, [o]);
  });
  const meshes: THREE.Mesh[] = [];
  const parts: THREE.Mesh[] = [];
  for (const group of groups.values()) {
    const side = (m: THREE.MeshPhysicalMaterial): number => Math.max(...AEGIS_MAPS.map((k) => Math.max(imageOf(m[k])?.width ?? 0, imageOf(m[k])?.height ?? 0)));
    const sizes = group.map((p) => side(p.material));
    for (const lot of binTiles(sizes, maxAtlas)) {
      if (lot.length < 2) continue;
      const members = lot.map((i) => group[i]!);
      const src = members[0]!.material;
      const key = `${pathOf(members[0]!.parent!, root)}|${members.map((p) => p.name).join(',')}`;
      let built = shared?.get(key);
      if (!built) {
        const { width, height, tiles } = packTiles(lot.map((i) => sizes[i]!));
        const made = new Map<THREE.Texture, THREE.Texture>();
        const maps = {} as AegisMaps;
        for (const slot of AEGIS_MAPS as readonly Slot[]) {
          const like = src[slot];
          // roughness and metal are one texture in a glTF: gathered once
          const twin = like ? made.get(like) : undefined;
          maps[slot] = !like ? null : (twin ?? gather(members.map((p) => p.material[slot]), tiles, width, height, like));
          if (like && !twin) made.set(like, maps[slot]!);
        }
        const material = mergedAegisMaterial(src, maps);
        for (const p of members) p.updateMatrix();
        const geometry = mergePartGeometries(members.map((p, i) => ({ geometry: p.geometry, matrix: p.matrix, tile: tiles[i]! })), width, height);
        built = { geometry, material };
        shared?.set(key, built);
      }
      const { geometry, material } = built;
      const mesh = new THREE.Mesh(geometry, material);
      const first = members[0]!;
      mesh.name = `merged_${first.parent!.name || 'parts'}_${members.length}`;
      mesh.castShadow = first.castShadow;
      mesh.receiveShadow = first.receiveShadow;
      mesh.renderOrder = first.renderOrder;
      mesh.layers.mask = first.layers.mask;
      mesh.frustumCulled = first.frustumCulled;
      first.parent!.add(mesh);
      // what a model drives on its parts' materials (the Tower's glow) goes on driving the merged one
      mesh.onBeforeRender = () => {
        material.emissiveIntensity = src.emissiveIntensity;
        material.emissive.copy(src.emissive);
      };
      meshes.push(mesh);
      parts.push(...members);
    }
  }
  const show = (merged: boolean): void => {
    for (const m of meshes) m.visible = merged;
    for (const p of parts) p.visible = !merged;
  };
  show(true);
  return {
    meshes,
    parts,
    show,
    dispose() {
      show(false);
      for (const m of meshes) {
        m.removeFromParent();
        // what the clones share stays alive for the next one
        if (shared) continue;
        m.geometry.dispose();
        const mat = m.material as THREE.MeshPhysicalMaterial;
        for (const slot of AEGIS_MAPS) mat[slot]?.dispose();
        mat.dispose();
      }
    },
  };
}
