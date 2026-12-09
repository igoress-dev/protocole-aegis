import * as THREE from 'three';

/**
 * Shared tools for animating Tripo *segmented* meshes (rigid parts, no rig): vertex
 * iteration that respects split indices, part splitting, pivot groups, tread scrolling,
 * and small canvas textures. Raw space = the GLB scene space (template root is identity).
 */

/** Raw forward axis of a Tripo mesh. */
export interface Axis {
  forward: 'x' | 'z';
}

const _v0 = new THREE.Vector3();

/** Lateral coordinate (the horizontal axis perpendicular to forward). */
export function latOf(spec: Axis, v: THREE.Vector3): number {
  return spec.forward === 'x' ? v.z : v.x;
}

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

/** Horizontal anamorphic lens streak (light bars). */
export function streakTexture(): THREE.Texture {
  const w = 256;
  const h = 64;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const u = (x / (w - 1)) * 2 - 1;
        const v = (y / (h - 1)) * 2 - 1;
        const core = Math.exp(-(u * u) / 0.02 - (v * v) / 0.05);
        const line = Math.exp(-(v * v) / 0.004) * Math.pow(1 - Math.abs(u), 1.6);
        const a = Math.min(1, core * 1.2 + line * 0.9);
        const i = (y * w + x) * 4;
        img.data[i] = 255;
        img.data[i + 1] = 90 + 140 * core;
        img.data[i + 2] = 110 + 120 * core;
        img.data[i + 3] = a * 255;
      }
    ctx.putImageData(img, 0, 0);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function fwdOf(spec: Axis, v: THREE.Vector3): number {
  return spec.forward === 'x' ? v.x : v.z;
}

/**
 * Raw-space vertices of a mesh (template root is identity). Only the vertices referenced by
 * the index: split meshes share their attributes, so `geometry.boundingBox` would be wrong.
 */
export function eachVertex(mesh: THREE.Mesh, fn: (v: THREE.Vector3, i: number) => void): void {
  mesh.updateMatrixWorld(true);
  const pos = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.getIndex();
  let used: Uint8Array | null = null;
  if (index) {
    used = new Uint8Array(pos.count);
    for (let k = 0; k < index.count; k++) used[index.getX(k)] = 1;
  }
  for (let i = 0; i < pos.count; i++) {
    if (used && !used[i]) continue;
    fn(_v0.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld), i);
  }
}

/** Raw-space bounding box of the vertices actually drawn by `mesh`. */
export function meshBox(mesh: THREE.Mesh): THREE.Box3 {
  const b = new THREE.Box3();
  eachVertex(mesh, (v) => b.expandByPoint(v));
  return b;
}

/**
 * Moves the triangles of `part` whose 3 vertices pass `keep` into a new mesh (same
 * attributes, same material, same local transform). Returns null when nothing matches.
 */
export function splitPart(part: THREE.Mesh, keep: (raw: THREE.Vector3) => boolean, name: string): THREE.Mesh | null {
  const geo = part.geometry;
  const pos = geo.getAttribute('position');
  const index = geo.getIndex();
  const inside = new Uint8Array(pos.count);
  eachVertex(part, (v, i) => (inside[i] = keep(v) ? 1 : 0));
  const n = index ? index.count : pos.count;
  const at = (i: number) => (index ? index.getX(i) : i);
  const rest: number[] = [];
  const cut: number[] = [];
  for (let t = 0; t + 2 < n; t += 3) {
    const a = at(t);
    const b = at(t + 1);
    const c = at(t + 2);
    (inside[a] && inside[b] && inside[c] ? cut : rest).push(a, b, c);
  }
  if (cut.length === 0) return null;
  const g2 = new THREE.BufferGeometry();
  for (const [k, attr] of Object.entries(geo.attributes)) g2.setAttribute(k, attr);
  g2.setIndex(cut);
  g2.computeBoundingBox();
  g2.computeBoundingSphere();
  geo.setIndex(rest);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const m = new THREE.Mesh(g2, part.material);
  m.name = name;
  m.position.copy(part.position);
  m.quaternion.copy(part.quaternion);
  m.scale.copy(part.scale);
  part.parent?.add(m);
  return m;
}

/** Centroid of the raw vertices of `mesh` within `band` of its forward tip, and the tip coordinate. */
export function tipOf(spec: Axis, mesh: THREE.Mesh, band: number): THREE.Vector3 {
  let tip = -Infinity;
  eachVertex(mesh, (v) => (tip = Math.max(tip, fwdOf(spec, v))));
  const c = new THREE.Vector3();
  let n = 0;
  eachVertex(mesh, (v) => {
    if (fwdOf(spec, v) >= tip - band) {
      c.add(v);
      n++;
    }
  });
  c.divideScalar(Math.max(1, n));
  if (spec.forward === 'x') c.x = tip;
  else c.z = tip;
  return c;
}

/** Group placed at `at` (raw) under `parent`, adopting `children` without moving them. */
export function pivotGroup(name: string, parent: THREE.Object3D, at: THREE.Vector3, children: THREE.Object3D[]): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  parent.add(g);
  parent.updateMatrixWorld(true);
  g.position.copy(parent.worldToLocal(at.clone()));
  g.updateMatrixWorld(true);
  for (const c of children) g.attach(c);
  return g;
}

/**
 * Chains a moving tread-link pattern onto an OBSIDIAN material (track belts only): dark
 * grooves between steel links, polished link tops, scrolled by `offset` (raw units).
 */
export function addTreads(mat: THREE.MeshPhysicalMaterial, offset: { value: number }, pitch: number): void {
  const base = mat.onBeforeCompile.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.uniforms.uTreadOffset = offset;
    shader.uniforms.uTreadPitch = { value: pitch };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 trackSM;\nvarying vec2 vTrack;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTrack = trackSM;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vTrack;\nuniform float uTreadOffset;\nuniform float uTreadPitch;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float tq = (vTrack.x - uTreadOffset) / uTreadPitch;
float tg = fract(tq);
float tw = fwidth(tq);
// Link body with anti-aliased grooves, and a raised cleat in the middle of each link.
float tLink = smoothstep(0.0, 0.12 + tw, tg) * smoothstep(1.0, 0.88 - tw, tg);
float tCleat = smoothstep(0.3 - tw, 0.36, tg) * smoothstep(0.7 + tw, 0.64, tg);
float tEdge = smoothstep(0.1, 0.16 + tw, tg) * smoothstep(0.26 + tw, 0.18, tg);
float tMask = vTrack.y * (1.0 - smoothstep(0.35, 0.8, tw));
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * (0.08 + 0.85 * tLink + 0.45 * tCleat) + vec3(0.06) * tEdge, tMask);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, mix(0.85, 0.32, tCleat) , tMask * 0.7);`,
      );
  };
  mat.customProgramCacheKey = () => 'obsidian-weave-shimmer-treads';
}

/**
 * Tread scrolling: the Tripo UVs are an atlas, so the texture cannot scroll. Instead each
 * vertex of the track belts gets its arc-length position `s` along the belt loop (a stadium
 * wrapped around the wheels, in the forward/up plane) + a mask (1 on the belt surface, 0 on
 * the wheels merged into the same part). The shader draws moving links from `s`.
 * Loop direction = motion of the belt when driving forward: bottom run backwards, rear arc
 * upwards, top run forwards, front arc downwards.
 */
export function bakeTrackLoop(spec: Axis, tracks: THREE.Mesh[]): void {
  if (tracks.length === 0) return;
  let fMin = Infinity;
  let fMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const t of tracks)
    eachVertex(t, (v) => {
      const f = fwdOf(spec, v);
      fMin = Math.min(fMin, f);
      fMax = Math.max(fMax, f);
      yMin = Math.min(yMin, v.y);
      yMax = Math.max(yMax, v.y);
    });
  const r = (yMax - yMin) / 2;
  const yc = (yMax + yMin) / 2;
  const rear = fMin + r;
  const front = fMax - r;
  const run = Math.max(0, front - rear);
  for (const t of tracks) {
    const pos = t.geometry.getAttribute('position');
    const data = new Float32Array(pos.count * 2);
    eachVertex(t, (v, i) => {
      const f = fwdOf(spec, v);
      const dy = v.y - yc;
      let sArc: number;
      let d: number; // distance from the stadium core segment
      if (f < rear) {
        const df = f - rear;
        sArc = run + r * Math.atan2(-df, -dy);
        d = Math.hypot(df, dy);
      } else if (f > front) {
        const df = f - front;
        sArc = 2 * run + Math.PI * r + r * Math.atan2(df, dy);
        d = Math.hypot(df, dy);
      } else {
        sArc = dy < 0 ? front - f : run + Math.PI * r + (f - rear);
        d = Math.abs(dy);
      }
      const mask = THREE.MathUtils.smoothstep((d - r) / r, -0.24, -0.12);
      data[i * 2] = sArc;
      data[i * 2 + 1] = mask;
    });
    t.geometry.setAttribute('trackSM', new THREE.BufferAttribute(data, 2));
  }
}

/** Red texels of a mesh's base map, sampled at its vertices (raw positions). */
export function redVertices(mesh: THREE.Mesh, filter: (v: THREE.Vector3) => boolean): THREE.Vector3[] {
  const mat = mesh.material as THREE.MeshStandardMaterial;
  const img = mat.map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  const uv = mesh.geometry.getAttribute('uv');
  const out: THREE.Vector3[] = [];
  if (!img || !uv) return out;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return out;
  const size = Math.min(1024, img.width || 1024);
  canvas.width = canvas.height = size;
  ctx.drawImage(img, 0, 0, size, size);
  const px = ctx.getImageData(0, 0, size, size).data;
  const flipY = mat.map!.flipY;
  eachVertex(mesh, (v, i) => {
    if (!filter(v)) return;
    const u = THREE.MathUtils.euclideanModulo(uv.getX(i), 1);
    const w = THREE.MathUtils.euclideanModulo(uv.getY(i), 1);
    const x = Math.min(size - 1, Math.floor(u * size));
    const y = Math.min(size - 1, Math.floor((flipY ? 1 - w : w) * size));
    const k = (y * size + x) * 4;
    const r = px[k] ?? 0;
    const g = px[k + 1] ?? 0;
    const b = px[k + 2] ?? 0;
    if (r > 130 && r > g * 1.8 && r > b * 1.5) out.push(v.clone());
  });
  return out;
}
