import * as THREE from 'three';
import { loadEnemyGltf } from './enemyAssets';
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import { eachVertex, radialTexture, redVertices } from './tripoParts';
import { addInstanceTint } from './tripoHorde';
import { corePulseHz, strobe } from './waspLogic';

/**
 * WASP (Tripo) — kamikaze delta drone from the OBSIDIAN bible (4.5 m long, 45 HP).
 * One rigid Tripo mesh with the OBSIDIAN finish, twin afterburners, world-space ribbon
 * trails, warhead core flare (weak point) and wingtip strobes.
 *
 * Ported from `protocole-aegis/src/entities/WaspModel.ts` (asset lab). Differences:
 *  - the game ENGINE flies it (`syncExternalPose`, same signature as the procedural
 *    `WaspModel`): position, velocity, yaw / pitch / roll come from the simulation; the
 *    engine also owns the dive, the blast and the damage, so the lab's own kamikaze
 *    (lock laser, detonation, respawn) is left out;
 *  - the asset bakes a static horde mesh (metres, -Z forward, centre-of-mass pivot) with a
 *    shared OBSIDIAN material whose instance colour is an emissive tint.
 *
 * Object frame: forward +Z, up +Y, pivot at the centre of mass.
 */

export type WaspVisualMode = 'full' | 'skip-heavy' | 'hidden';

/** Bible length (m). */
export const TRIPO_WASP_LENGTH = 4.5;
/** Cruise airspeed of the lab model (m/s): flames, trails and pulse are scaled on it. */
const CRUISE = 40;
const TRAIL = 28;

export interface TripoWaspAsset {
  readonly template: THREE.Object3D;
  /** Raw-space mount points. */
  readonly core: THREE.Vector3;
  readonly coreRadius: number;
  readonly nozzles: readonly THREE.Vector3[];
  readonly nozzleRadius: number;
  readonly wingtips: readonly THREE.Vector3[];
  /** Raw units → metres (bible length). */
  readonly fitScale: number;
  /** Raw centre of mass (pivot). */
  readonly center: THREE.Vector3;
  readonly textures: { soft: THREE.Texture; flame: THREE.Texture; core: THREE.Texture };
  /** Static horde mesh: metres, -Z forward (the engine adds yaw + PI), centre pivot. */
  readonly hordeGeometry: THREE.BufferGeometry;
  readonly hordeMaterial: THREE.Material;
  /** Warhead core height above the pivot (m, bible size). */
  readonly coreHeight: number;
}

function firstMesh(root: THREE.Object3D): THREE.Mesh {
  let mesh: THREE.Mesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh;
  });
  if (!mesh) throw new Error('[TripoWasp] no mesh in asset');
  return mesh;
}

function buildAsset(root: THREE.Object3D): TripoWaspAsset {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const len = box.max.z - box.min.z;
  const m = firstMesh(root);
  // Warhead core: red texels in the front 40 %, near the midline.
  const reds = redVertices(m, (v) => v.z > box.max.z - len * 0.4 && Math.abs(v.x) < (box.max.x - box.min.x) * 0.12);
  const core = new THREE.Vector3();
  if (reds.length > 0) {
    for (const p of reds) core.add(p);
    core.divideScalar(reds.length);
  } else core.set(0, 0, box.max.z - len * 0.22);
  let coreRadius = 0;
  for (const p of reds) coreRadius = Math.max(coreRadius, Math.hypot(p.x - core.x, p.y - core.y));
  coreRadius = THREE.MathUtils.clamp(coreRadius, len * 0.025, len * 0.08);
  // Nozzles: rear-most vertices, one cluster per side.
  const left = new THREE.Vector3();
  const right = new THREE.Vector3();
  let nl = 0;
  let nr = 0;
  let rad = 0;
  eachVertex(m, (v) => {
    if (v.z > box.min.z + len * 0.05) return;
    if (v.x < 0) {
      left.add(v);
      nl++;
    } else {
      right.add(v);
      nr++;
    }
  });
  left.divideScalar(Math.max(1, nl));
  right.divideScalar(Math.max(1, nr));
  eachVertex(m, (v) => {
    if (v.z > box.min.z + len * 0.05) return;
    const c = v.x < 0 ? left : right;
    rad = Math.max(rad, Math.hypot(v.x - c.x, v.y - c.y));
  });
  const nozzles = nl > 3 && nr > 3 ? [left, right] : [new THREE.Vector3(-len * 0.08, 0, box.min.z), new THREE.Vector3(len * 0.08, 0, box.min.z)];
  for (const n of nozzles) n.z = box.min.z;
  // Wingtips: extreme span vertices.
  const tipL = new THREE.Vector3(Infinity, 0, 0);
  const tipR = new THREE.Vector3(-Infinity, 0, 0);
  eachVertex(m, (v) => {
    if (v.x < tipL.x) tipL.copy(v);
    if (v.x > tipR.x) tipR.copy(v);
  });

  const fitScale = TRIPO_WASP_LENGTH / len;
  const center = box.getCenter(new THREE.Vector3());

  // Horde: world-space mesh → centred, metres, turned to face -Z.
  const hordeGeometry = m.geometry.clone().applyMatrix4(m.matrixWorld);
  hordeGeometry.translate(-center.x, -center.y, -center.z);
  hordeGeometry.scale(fitScale, fitScale, fitScale);
  hordeGeometry.rotateY(Math.PI);
  hordeGeometry.computeBoundingSphere();
  const finished = root.clone(true);
  const [hordeMat] = applyObsidianFinish(finished, { accent: 'crimson', worldScale: fitScale, heightMeters: 1.4, emissiveIntensity: 4 });
  const hordeMaterial = addInstanceTint(hordeMat ?? new THREE.MeshStandardMaterial());

  return {
    template: root,
    core,
    coreRadius,
    nozzles,
    nozzleRadius: THREE.MathUtils.clamp(rad * 0.9, len * 0.015, len * 0.05),
    wingtips: [tipL, tipR],
    fitScale,
    center,
    textures: {
      soft: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.45, 'rgba(255,255,255,0.35)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
      flame: radialTexture([
        [0, 'rgba(255,250,235,1)'],
        [0.2, 'rgba(255,170,90,0.95)'],
        [0.5, 'rgba(255,60,40,0.45)'],
        [1, 'rgba(255,0,40,0)'],
      ]),
      core: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.2, 'rgba(255,110,130,0.95)'],
        [0.5, 'rgba(255,30,66,0.4)'],
        [1, 'rgba(255,0,40,0)'],
      ]),
    },
    hordeGeometry,
    hordeMaterial,
    coreHeight: (core.y - center.y) * fitScale,
  };
}

let assetPromise: Promise<TripoWaspAsset> | null = null;

/** Loads and analyses the Wasp once per session (shared by the pool and the horde). */
export function loadTripoWaspAsset(): Promise<TripoWaspAsset> {
  assetPromise ??= loadEnemyGltf('wasp')
    .then((gltf) => buildAsset(gltf.scene))
    .catch((err: unknown) => {
      assetPromise = null; // allow a retry
      throw err;
    });
  return assetPromise;
}

const trailMaterial = (() => {
  let mat: THREE.ShaderMaterial | null = null;
  return () =>
    (mat ??= new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0xff5a2a) } },
      vertexShader: /* glsl */ `
        attribute float aAlpha; varying float vA;
        void main() { vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; varying float vA;
        void main() { gl_FragColor = vec4(uColor * (0.7 + 1.5 * vA), vA * vA * vA * 0.7); }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    }));
})();

interface Trail {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  pts: THREE.Vector3[];
  side: THREE.Vector3[];
  count: number;
}

const _v0 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const clamp = THREE.MathUtils.clamp;

export interface TripoWaspOptions {
  /** Readability scale over the bible size (decision 15). */
  gameScale?: number;
  castShadow?: boolean;
  seed?: number;
}

export class TripoWaspModel {
  /** Body root (its scale is the death-shrink factor, 1 = alive). */
  readonly group = new THREE.Group();
  /** World-space effects (ribbon trails): added to the scene next to `group`. */
  readonly fxWorldGroup = new THREE.Group();

  private readonly asset: TripoWaspAsset;
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly scale: number;
  private readonly gameScale: number;
  private readonly phase: number;
  private readonly flames: THREE.Mesh[] = [];
  private readonly trails: Trail[] = [];
  private readonly coreFlare: THREE.Sprite;
  private readonly strobes: THREE.Sprite[] = [];
  private readonly disposables: { dispose(): void }[] = [];
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');

  private speed = CRUISE;
  private time = 0;
  private trailTimer = 0;
  private hitFlash = 0;

  constructor(asset: TripoWaspAsset, options: TripoWaspOptions = {}) {
    this.asset = asset;
    this.gameScale = options.gameScale ?? 1;
    this.scale = asset.fitScale * this.gameScale;
    let seed = (options.seed ?? Math.floor(Math.random() * 1e9)) >>> 0;
    seed = (seed + 0x6d2b79f5) >>> 0;
    this.phase = ((Math.imul(seed ^ (seed >>> 15), seed | 1) >>> 0) / 4294967296) * 1.3;

    const model = asset.template.clone(true);
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.castShadow = options.castShadow ?? false;
    });
    this.materials = applyObsidianFinish(model, { accent: 'crimson', worldScale: this.scale, heightMeters: 1.4, emissiveIntensity: 4 });
    this.inner.add(model);
    this.inner.scale.setScalar(this.scale);
    this.inner.position.copy(asset.center).multiplyScalar(-this.scale);
    this.group.add(this.inner);
    this.group.name = 'TripoWasp';
    this.fxWorldGroup.name = 'TripoWasp_fx';

    const tx = asset.textures;
    const additive = (map: THREE.Texture, color: number) =>
      new THREE.SpriteMaterial({ map, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false });
    // Afterburners: two nested cones per nozzle (orange sheath, white-hot core), pointing -Z.
    const cone = new THREE.ConeGeometry(1, 1, 14, 1, true);
    cone.translate(0, -0.5, 0);
    cone.rotateX(-Math.PI / 2);
    const outer = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff6a20).multiplyScalar(3), transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const hot = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0d0).multiplyScalar(4), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.disposables.push(cone, outer, hot);
    for (const n of asset.nozzles) {
      for (const [mat, k] of [
        [outer, 1],
        [hot, 0.55],
      ] as const) {
        const f = new THREE.Mesh(cone, mat);
        f.position.copy(n);
        f.userData.k = k;
        model.add(f);
        this.flames.push(f);
      }
    }
    this.coreFlare = new THREE.Sprite(additive(tx.core, 0xff3050));
    this.coreFlare.position.copy(asset.core);
    model.add(this.coreFlare);
    this.disposables.push(this.coreFlare.material);
    for (const w of asset.wingtips) {
      const s = new THREE.Sprite(additive(tx.soft, 0xff2040));
      s.position.copy(w);
      model.add(s);
      this.strobes.push(s);
      this.disposables.push(s.material);
    }
    for (let i = 0; i < asset.nozzles.length; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 2 * 3), 3));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(TRAIL * 2), 1));
      const idx: number[] = [];
      for (let k = 0; k < TRAIL - 1; k++) idx.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, trailMaterial());
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      mesh.visible = false;
      this.fxWorldGroup.add(mesh);
      this.disposables.push(geo);
      this.trails.push({ mesh, pts: Array.from({ length: TRAIL }, () => new THREE.Vector3()), side: Array.from({ length: TRAIL }, () => new THREE.Vector3()), count: 0 });
    }
  }

  // ------------------------------------------------------------ engine interface
  // (same members the engine uses on the procedural WaspModel)

  get position(): THREE.Vector3 {
    return this.group.position;
  }

  resetTrails(): void {
    for (const tr of this.trails) {
      tr.count = 0;
      tr.mesh.visible = false;
    }
  }

  /** Boss interface (P1c-3a giant Wasp): back to a clean state before it appears. */
  resetFx(): void {
    this.resetTrails();
    this.hitFlash = 0;
    this.group.scale.setScalar(1);
  }

  setFlirMode(enabled: boolean): void {
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }

  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }

  /** World position of the crimson warhead core (weak point). */
  getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.inner.localToWorld(out.copy(this.asset.core));
  }

  /**
   * Engine-driven update. Rotation order 'YXZ' with the engine's pitch (positive = nose
   * down) and roll, as on the procedural Wasp. `skip-heavy` / `hidden` skip the effects.
   */
  syncExternalPose(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    yaw: number,
    pitch: number,
    roll: number,
    dt: number,
    urgency = 0.35,
    visualMode: WaspVisualMode = 'full',
    heavyDt?: number,
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.0001, dt));
    this.group.position.set(x, y, z);
    this.euler.set(pitch, yaw, roll);
    this.group.quaternion.setFromEuler(this.euler);
    this.hitFlash = Math.max(0, this.hitFlash - safeDt);
    this.speed = Math.hypot(vx, vy, vz);
    if (visualMode !== 'full') return;
    const hDt = heavyDt !== undefined ? Math.min(0.1, Math.max(0.0001, heavyDt)) : safeDt;
    this.time += hDt;
    tickObsidianFinish(performance.now() / 1000);
    this.updateFx(hDt, urgency);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    this.fxWorldGroup.removeFromParent();
    this.group.removeFromParent();
  }

  // ------------------------------------------------------------ fx

  private updateFx(dt: number, urgency: number): void {
    const t = this.time;
    const speedK = this.speed / CRUISE;
    // Flames: length with airspeed, high-frequency flicker.
    const burn = clamp(0.55 + 0.45 * speedK + urgency * 0.4, 0.4, 2.4);
    const r = this.asset.nozzleRadius;
    for (let i = 0; i < this.flames.length; i++) {
      const f = this.flames[i]!;
      const k = f.userData.k as number;
      const flick = 0.85 + 0.15 * Math.sin(t * 73 + i * 2.1) + 0.1 * Math.sin(t * 131 + i);
      f.scale.set(r * k * 1.05, r * k * 1.05, r * 9 * k * burn * flick);
    }
    // Warhead core: pulses faster with speed and with the dive urgency (proximity).
    const hz = corePulseHz(this.speed, CRUISE, 120 * (1 - clamp(urgency, 0, 1)));
    const pulse = 0.65 + 0.35 * Math.sin(t * hz * Math.PI * 2);
    const cs = this.asset.coreRadius * (2.2 + 1.2 * pulse + urgency * 1.5);
    this.coreFlare.scale.set(cs * 1.5, cs, 1);
    this.coreFlare.material.opacity = 0.7 + 0.3 * pulse;
    const flash = this.hitFlash > 0 ? 6 : 0;
    for (const m of this.materials) m.emissiveIntensity = 4 * (0.8 + 0.4 * pulse) + flash;
    // Wingtip strobes.
    this.strobes.forEach((s, i) => {
      s.visible = strobe(t, this.phase + i * 0.08) > 0;
      s.scale.setScalar(this.asset.coreRadius * 6);
    });
    this.updateTrails(dt);
  }

  private updateTrails(dt: number): void {
    this.trailTimer -= dt;
    const sample = this.trailTimer <= 0;
    if (sample) this.trailTimer = 0.025;
    this.group.updateMatrixWorld(true);
    const right = _v0.set(1, 0, 0).applyQuaternion(this.group.getWorldQuaternion(_q));
    const w = (0.16 + 0.1 * (this.speed / CRUISE)) * this.gameScale;
    this.trails.forEach((tr, i) => {
      if (sample) {
        for (let k = TRAIL - 1; k > 0; k--) {
          tr.pts[k]!.copy(tr.pts[k - 1]!);
          tr.side[k]!.copy(tr.side[k - 1]!);
        }
        this.inner.localToWorld(tr.pts[0]!.copy(this.asset.nozzles[i]!));
        tr.side[0]!.copy(right).multiplyScalar(w);
        tr.count = Math.min(TRAIL, tr.count + 1);
      } else if (tr.count > 0) {
        this.inner.localToWorld(tr.pts[0]!.copy(this.asset.nozzles[i]!));
      }
      const pos = tr.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const al = tr.mesh.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
      for (let k = 0; k < TRAIL; k++) {
        const p = tr.pts[Math.min(k, Math.max(0, tr.count - 1))]!;
        const s = tr.side[Math.min(k, Math.max(0, tr.count - 1))]!;
        const fade = k < tr.count ? 1 - k / TRAIL : 0;
        pos.setXYZ(k * 2, p.x - s.x * fade, p.y - s.y * fade, p.z - s.z * fade);
        pos.setXYZ(k * 2 + 1, p.x + s.x * fade, p.y + s.y * fade, p.z + s.z * fade);
        al.setX(k * 2, fade);
        al.setX(k * 2 + 1, fade);
      }
      pos.needsUpdate = true;
      al.needsUpdate = true;
      tr.mesh.visible = tr.count > 1;
    });
  }
}
