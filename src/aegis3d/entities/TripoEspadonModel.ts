import * as THREE from 'three';
import { loadEnemyGltf } from './enemyAssets';
import { eachVertex, redVertices } from './tripoParts';
import { applyObsidianFinish } from './obsidianFinish';
import { addInstanceTint } from './tripoHorde';
import { hordeLodGeometry } from './lod';

/**
 * P1c-3b — Espadon OBSIDIAN (ADDENDUM-NAUTIQUE #19), drawn as an instanced horde only (like
 * the far Skitters): one draw call for the whole school, the horde LOD mesh (decision 16).
 *
 * The Tripo mesh lies ~20° off the Z axis: its body axis is found by a principal-component
 * fit of the vertices in plan view and the geometry is turned so the bill points to +Z,
 * centred, in bible metres (3.2 m bill included). The swim is a tail sway in the vertex
 * shader (rear half of the body), phased per fish from its instance position: no skeleton,
 * no per-fish cost.
 */
export const ESPADON_BIBLE_LENGTH = 3.2;
/** Bible height (dorsal sail included), for the OBSIDIAN weave scale. */
const ESPADON_BIBLE_HEIGHT = 1.1;

export interface EspadonAsset {
  /** Horde mesh: bible metres, bill towards +Z, body centre at the origin. */
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  /** Red eye (weak point), bible metres in the same frame. */
  readonly eye: THREE.Vector3;
  /** Height of the body (bible metres, sail included). */
  readonly height: number;
}

/** Swim clock shared by every Espadon material (seconds); the engine advances it. */
export const espadonSwim = { uSwimTime: { value: 0 } };

function addTailSway<M extends THREE.Material>(mat: M, length: number): M {
  const base = mat.onBeforeCompile.bind(mat);
  const baseKey = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.uniforms.uSwimTime = espadonSwim.uSwimTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uSwimTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
float espPhase = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.29;
#else
float espPhase = 0.0;
#endif
// Rear half of the body sways, more and more towards the tail (travelling wave)
float espTail = smoothstep(0.0, ${(length * 0.5).toFixed(3)}, -transformed.z);
transformed.x += sin(uSwimTime * 11.0 + espPhase - transformed.z * ${(4 / length).toFixed(3)}) * ${(length * 0.06).toFixed(3)} * espTail;`
      );
  };
  mat.customProgramCacheKey = () => `${baseKey()}|espadon-sway`;
  return mat;
}

async function buildAsset(root: THREE.Object3D): Promise<EspadonAsset> {
  root.updateMatrixWorld(true);
  let found: THREE.Mesh | null = null;
  root.traverse((o) => {
    if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh;
  });
  if (!found) throw new Error('Espadon: no mesh');
  const mesh: THREE.Mesh = found;

  // Body axis in plan view (principal component), bill side = +Z of the raw mesh
  let n = 0;
  let mx = 0;
  let mz = 0;
  eachVertex(mesh, (v) => {
    mx += v.x;
    mz += v.z;
    n++;
  });
  mx /= n;
  mz /= n;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  eachVertex(mesh, (v) => {
    const x = v.x - mx;
    const z = v.z - mz;
    sxx += x * x;
    szz += z * z;
    sxz += x * z;
  });
  let axis = 0.5 * Math.atan2(2 * sxz, szz - sxx);
  if (Math.cos(axis) < 0) axis += Math.PI;

  const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  geo.translate(-mx, 0, -mz);
  geo.rotateY(-axis);
  geo.computeBoundingBox();
  // A copy: translate / scale below update the geometry's own box in place
  const box = geo.boundingBox!.clone();
  const length = box.max.z - box.min.z;
  const center = box.getCenter(new THREE.Vector3());
  const scale = ESPADON_BIBLE_LENGTH / length;
  geo.translate(-center.x, -center.y, -center.z);
  geo.scale(scale, scale, scale);
  geo.computeBoundingSphere();

  // Red eye: the red texels of the head (the flank lines stop well behind it)
  const toFrame = (v: THREE.Vector3) =>
    v
      .clone()
      .sub(new THREE.Vector3(mx, 0, mz))
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), -axis)
      .sub(center)
      .multiplyScalar(scale);
  const head = box.min.z + length * 0.575 - center.z;
  const eyes = redVertices(mesh, () => true)
    .map(toFrame)
    .filter((v) => v.z >= head * scale);
  const eye = new THREE.Vector3();
  if (eyes.length > 0) {
    for (const v of eyes) eye.add(v);
    eye.divideScalar(eyes.length);
  } else {
    eye.set(0, 0.1 * ESPADON_BIBLE_LENGTH, 0.2 * ESPADON_BIBLE_LENGTH);
  }

  const finished = root.clone(true);
  const [mat] = applyObsidianFinish(finished, {
    accent: 'crimson',
    worldScale: scale,
    heightMeters: ESPADON_BIBLE_HEIGHT,
    emissiveIntensity: 4,
  });
  const material = addTailSway(addInstanceTint(mat ?? new THREE.MeshStandardMaterial()), ESPADON_BIBLE_LENGTH);
  const lod = await hordeLodGeometry(geo);
  return { geometry: lod, material, eye, height: (box.max.y - box.min.y) * scale };
}

let assetPromise: Promise<EspadonAsset> | null = null;

/** Loads and analyses the Espadon once per session. */
export function loadTripoEspadonAsset(): Promise<EspadonAsset> {
  assetPromise ??= loadEnemyGltf('espadon')
    .then((gltf) => buildAsset(gltf.scene))
    .catch((err: unknown) => {
      assetPromise = null; // allow a retry
      throw err;
    });
  return assetPromise;
}
