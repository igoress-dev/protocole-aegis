import * as THREE from 'three';
import { loadEnemyGltf } from './enemyAssets';
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import { eachVertex, radialTexture, redVertices } from './tripoParts';
import { RibbonTrail } from './ribbonTrail';
import { PLANE, POD, POD_PERIOD, carveBank, planeAmount, planeTrim, podExtension, rocketArc, rocketTime } from './mantaLogic';

/**
 * MANTA stealth raider (bible #06): 11.5 m, one rigid Tripo mesh (raider packs of 12 cost
 * 12 draw calls). Runs like an outboard speedboat (CEO decision: it never flies above the
 * water): sits in the water at rest, climbs onto the plane when it sprints (bow up, stern
 * squatting, +0.25 m only), slams on the waves at speed, leans inward up to 20° in turns;
 *  - twin rear thruster flames, stern wake ribbons, V-spreading foam, bow spray + rooster tail, red bow
 *    glow on the water;
 *  - dorsal 8-tube micro-rocket pod (built in code, it rises out of the dorsal fairing):
 *    6 staggered curved-arc rockets at a shore target, smoke trails, impacts (`onImpact`);
 *  - weak point = the crimson optical sensor strips on the bow (existing glowing feature).
 *
 * Object frame: forward +Z, up +Y, pivot on the waterline centre. Shoots shore targets only.
 *
 * Ported from `protocole-aegis/src/entities/MantaModel.ts` (asset lab), unchanged except:
 *  - the GLB comes from the shared cache (`enemyAssets.ts`), analysed once per session;
 *  - an ENGINE-DRIVEN mode (`syncExternalPose` / `fireSalvo`, same signatures as the
 *    procedural `MantaModel`): the game sails it and owns the rocket damage; the model rides
 *    the engine's swell (planing, carving bank) and plays the pod + rocket salvo visuals.
 *    The engine sizes it with the root scale (readability scale, decision 15).
 */

export type MantaState = 'IDLE' | 'SPRINT' | 'SLALOM' | 'SALVO' | 'FOLLOW_CURSOR';
export type HeightFn = (x: number, z: number) => number;

const LENGTH = 11.5;
/** Draft at rest: waterline this far (raw units) above the hull bottom. */
const DRAFT_RAW = 0.035;
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const clamp = THREE.MathUtils.clamp;
const damp = (c: number, t: number, l: number, dt: number) => THREE.MathUtils.damp(c, t, l, dt);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export interface MantaAsset {
  readonly template: THREE.Object3D;
  /** Raw: bow sensor strips centre, thruster nozzles, foil tips, dorsal fairing top. */
  readonly sensor: THREE.Vector3;
  readonly nozzles: THREE.Vector3[];
  readonly foils: THREE.Vector3[];
  readonly dorsal: THREE.Vector3;
  /** Hull bottom (raw y), struts excluded. */
  readonly hullBottom: number;
  readonly box: THREE.Box3;
  readonly textures: { soft: THREE.Texture; flame: THREE.Texture; glow: THREE.Texture };
}

async function loadAsset(): Promise<MantaAsset> {
  const gltf = await loadEnemyGltf('manta');
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const len = box.max.z - box.min.z;
  const wid = box.max.x - box.min.x;
  let mesh: THREE.Mesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh;
  });
  if (!mesh) throw new Error('Manta: no mesh');
  const m: THREE.Mesh = mesh;
  const reds = redVertices(m, (v) => v.z > box.max.z - len * 0.45 && v.y > box.min.y + (box.max.y - box.min.y) * 0.4);
  const sensor = new THREE.Vector3();
  if (reds.length) {
    for (const p of reds) sensor.add(p);
    sensor.divideScalar(reds.length);
    sensor.x = 0;
  } else sensor.set(0, 0.02, box.max.z - len * 0.2);
  // Thrusters: rear-most vertices above the deck line, one cluster per side.
  const l = new THREE.Vector3();
  const r = new THREE.Vector3();
  let nl = 0;
  let nr = 0;
  eachVertex(m, (v) => {
    if (v.z > box.min.z + len * 0.04 || v.y < 0) return;
    if (v.x < 0) {
      l.add(v);
      nl++;
    } else {
      r.add(v);
      nr++;
    }
  });
  const nozzles = nl && nr ? [l.divideScalar(nl), r.divideScalar(nr)] : [new THREE.Vector3(-wid * 0.12, 0.05, box.min.z), new THREE.Vector3(wid * 0.12, 0.05, box.min.z)];
  for (const n of nozzles) n.z = box.min.z;
  // Foil tips: lowest vertices, front and rear clusters.
  const foils: THREE.Vector3[] = [];
  const low = box.min.y + (box.max.y - box.min.y) * 0.08;
  for (const front of [true, false]) {
    const c = new THREE.Vector3();
    let n = 0;
    eachVertex(m, (v) => {
      if (v.y > low || v.z > 0 !== front) return;
      c.add(v);
      n++;
    });
    if (n) foils.push(c.divideScalar(n));
  }
  // Hull bottom: median of the lowest vertex of each (x, z) cell (the thin struts are outliers).
  const N = 20;
  const cellMin = new Float32Array(N * N).fill(Infinity);
  eachVertex(m, (v) => {
    const i = Math.min(N - 1, Math.floor(((v.x - box.min.x) / wid) * N)) * N + Math.min(N - 1, Math.floor(((v.z - box.min.z) / len) * N));
    cellMin[i] = Math.min(cellMin[i]!, v.y);
  });
  const mins = Array.from(cellMin).filter((y) => Number.isFinite(y)).sort((a, b) => a - b);
  const hullBottom = mins[Math.floor(mins.length * 0.5)] ?? box.min.y;
  // Dorsal fairing top (the rocket pod rises out of it).
  const dorsal = new THREE.Vector3(0, -Infinity, 0);
  let nd = 0;
  const dz = new THREE.Vector3();
  eachVertex(m, (v) => {
    if (v.y > box.max.y - (box.max.y - box.min.y) * 0.12) {
      dz.add(v);
      nd++;
      dorsal.y = Math.max(dorsal.y, v.y);
    }
  });
  if (nd) {
    dz.divideScalar(nd);
    dorsal.x = 0;
    dorsal.z = dz.z;
  } else dorsal.set(0, box.max.y, 0);
  return {
    template: root,
    sensor,
    nozzles,
    foils,
    dorsal,
    hullBottom,
    box,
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
      glow: radialTexture([
        [0, 'rgba(255,40,70,0.9)'],
        [0.5, 'rgba(255,20,50,0.25)'],
        [1, 'rgba(255,0,40,0)'],
      ]),
    },
  };
}

export interface MantaOptions {
  getWaveHeight?: HeightFn;
  castShadow?: boolean;
  castLight?: boolean;
  seed?: number;
  onImpact?: (position: THREE.Vector3) => void;
}

export interface MantaParams {
  speedMultiplier: number;
}

interface Fx {
  s: THREE.Sprite;
  t: number;
  life: number;
  vel: THREE.Vector3;
  size: number;
  grow: number;
  alpha: number;
}
interface Rocket {
  m: THREE.Mesh;
  glow: THREE.Sprite;
  t: number;
  dur: number;
  side: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
}

let assetPromise: Promise<MantaAsset> | null = null;

/** Loads and analyses the Manta once per session (shared by the whole pool). */
export function loadTripoMantaAsset(): Promise<MantaAsset> {
  assetPromise ??= loadAsset().catch((err: unknown) => {
    assetPromise = null; // allow a retry
    throw err;
  });
  return assetPromise;
}

export class TripoMantaModel {
  readonly object = new THREE.Group();
  readonly params: MantaParams = { speedMultiplier: 1 };

  private readonly asset: MantaAsset;
  private readonly opts: MantaOptions;
  private wave: HeightFn;
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly scale: number;
  private readonly rand: () => number;
  private readonly fxRoot = new THREE.Group();
  private readonly flames: THREE.Mesh[] = [];
  private readonly pod = new THREE.Group();
  private readonly podYaw = new THREE.Group();
  private readonly tubes: THREE.Vector3[] = [];
  private readonly wake: RibbonTrail[] = [];
  private readonly bowGlow: THREE.Mesh;
  private readonly sensorFlare: THREE.Sprite;
  private readonly light: THREE.PointLight | null;
  private readonly rockets: Rocket[] = [];
  private readonly foam: Fx[] = [];
  private readonly spray: Fx[] = [];
  private readonly smoke: Fx[] = [];
  private readonly booms: Fx[] = [];
  private readonly disposables: { dispose(): void }[] = [];

  private target: THREE.Vector3 | null = null;
  private aim: THREE.Vector3 | null = null;
  private heading = 0;
  private hitFlash = 0;
  private yawRate = 0;
  private speed = 0;
  private accel = 0;
  private plane = 0;
  private vy = 0;
  private pitch = 0;
  private roll = 0;
  private time = 0;
  private salvoT = -1;
  private salvoCooldown = 0;
  private foamTimer = 0;
  private sprayTimer = 0;

  static load(): Promise<MantaAsset> {
    return loadTripoMantaAsset();
  }

  constructor(asset: MantaAsset, options: MantaOptions = {}) {
    this.asset = asset;
    this.opts = options;
    this.wave = options.getWaveHeight ?? (() => 0);
    let seed = (options.seed ?? Math.floor(Math.random() * 1e9)) >>> 0;
    this.rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const model = asset.template.clone(true);
    const box = asset.box;
    this.scale = LENGTH / (box.max.z - box.min.z);
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.castShadow = options.castShadow ?? false;
    });
    this.materials = applyObsidianFinish(model, { accent: 'crimson', worldScale: this.scale, heightMeters: 2.8, emissiveIntensity: 3.8 });
    this.inner.add(model);
    this.inner.scale.setScalar(this.scale);
    // Pivot on the waterline (floating), centred.
    // Pivot on the waterline at rest: the hull sits in the water by its draft.
    this.inner.position.set(-((box.min.x + box.max.x) / 2) * this.scale, -(asset.hullBottom + DRAFT_RAW) * this.scale, -((box.min.z + box.max.z) / 2) * this.scale);
    this.object.add(this.inner);
    this.object.name = 'Manta';
    const tx = asset.textures;

    // Thruster flames (raw space, pointing −Z).
    const cone = new THREE.ConeGeometry(1, 1, 14, 1, true);
    cone.translate(0, -0.5, 0);
    cone.rotateX(-Math.PI / 2);
    const outer = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff5a20).multiplyScalar(3), transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const core = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0d0).multiplyScalar(4), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.disposables.push(cone, outer, core);
    for (const n of asset.nozzles)
      for (const [mat, k] of [
        [outer, 1],
        [core, 0.55],
      ] as const) {
        const f = new THREE.Mesh(cone, mat);
        f.position.copy(n);
        f.userData.k = k;
        model.add(f);
        this.flames.push(f);
      }

    // Dorsal 8-tube rocket pod (raw space), hidden inside the fairing when retracted.
    const podMat = new THREE.MeshPhysicalMaterial({ color: 0x15181f, roughness: 0.38, metalness: 0.78, clearcoat: 0.4 });
    const tipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3a30).multiplyScalar(3), toneMapped: false });
    const s = (box.max.x - box.min.x) * 0.075;
    const body = new THREE.Mesh(new THREE.BoxGeometry(s * 2.2, s * 1.1, s * 2.6), podMat);
    body.position.y = s * 0.55;
    this.podYaw.add(body);
    const tubeGeo = new THREE.CylinderGeometry(s * 0.2, s * 0.2, s * 2.6, 10);
    tubeGeo.rotateX(Math.PI / 2);
    const tipGeo = new THREE.CircleGeometry(s * 0.15, 10);
    for (let row = 0; row < 2; row++)
      for (let col = 0; col < 4; col++) {
        const x = (col - 1.5) * s * 0.5;
        const y = s * (0.35 + row * 0.45);
        const t = new THREE.Mesh(tubeGeo, podMat);
        t.position.set(x, y, 0);
        this.podYaw.add(t);
        const tip = new THREE.Mesh(tipGeo, tipMat);
        tip.position.set(x, y, s * 1.31);
        this.podYaw.add(tip);
        this.tubes.push(new THREE.Vector3(x, y, s * 1.35));
      }
    this.disposables.push(podMat, tipMat, body.geometry, tubeGeo, tipGeo);
    this.pod.add(this.podYaw);
    this.pod.position.copy(asset.dorsal);
    this.pod.visible = false;
    model.add(this.pod);

    // Bow sensor flare (weak point) + red glow on the water ahead.
    this.sensorFlare = new THREE.Sprite(new THREE.SpriteMaterial({ map: tx.glow, color: 0xff3050, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
    this.sensorFlare.position.copy(asset.sensor);
    model.add(this.sensorFlare);
    this.disposables.push(this.sensorFlare.material);
    const gm = new THREE.MeshBasicMaterial({ map: tx.glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, opacity: 0.4 });
    this.bowGlow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), gm);
    this.bowGlow.rotation.x = -Math.PI / 2;
    this.bowGlow.scale.set(6, 9, 1);
    this.fxRoot.add(this.bowGlow);
    this.disposables.push(gm, this.bowGlow.geometry);
    this.light = options.castLight ? new THREE.PointLight(0xff6030, 0, 18, 2) : null;
    if (this.light) this.object.add(this.light);

    // Wake ribbons from the stern corners.
    for (let i = 0; i < 2; i++) {
      const w = new RibbonTrail(34, 0xbfd8e6, 0.05, 0.28);
      this.wake.push(w);
      this.fxRoot.add(w.mesh);
    }
    const sprite = (map: THREE.Texture, color: number, additive: boolean) => {
      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({ map, color, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false, transparent: true, toneMapped: !additive, opacity: 0 }),
      );
      sp.visible = false;
      this.fxRoot.add(sp);
      this.disposables.push(sp.material);
      return sp;
    };
    const fx = (pool: Fx[], n: number, map: THREE.Texture, color: number, additive: boolean) => {
      for (let i = 0; i < n; i++) pool.push({ s: sprite(map, color, additive), t: -1, life: 1, vel: new THREE.Vector3(), size: 1, grow: 0, alpha: 1 });
    };
    fx(this.foam, 26, tx.soft, 0xdfe8ee, false);
    fx(this.spray, 48, tx.soft, 0xe8f2ff, false);
    fx(this.smoke, 30, tx.soft, 0x6a6e76, false);
    fx(this.booms, 6, tx.flame, 0xffc090, true);
    const rGeo = new THREE.SphereGeometry(0.5, 8, 6);
    rGeo.translate(0, 0, 0.5);
    const rMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff6a3a).multiplyScalar(4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.disposables.push(rGeo, rMat);
    for (let i = 0; i < POD.rockets; i++) {
      const rm = new THREE.Mesh(rGeo, rMat);
      rm.visible = false;
      rm.frustumCulled = false;
      this.fxRoot.add(rm);
      this.rockets.push({ m: rm, glow: sprite(tx.flame, 0xff7040, true), t: -1, dur: 1, side: 1, from: new THREE.Vector3(), to: new THREE.Vector3() });
    }
    this.fxRoot.name = 'Manta_fx';
  }

  // ---------------------------------------------------------------- API

  get position(): THREE.Vector3 {
    return this.object.position;
  }
  get currentHeading(): number {
    return this.heading;
  }
  /** 0 = floating, 1 = fully on the plane. */
  get planing(): number {
    return this.plane;
  }
  setTarget(p: THREE.Vector3 | null): void {
    if (p) (this.target ??= new THREE.Vector3()).copy(p);
    else this.target = null;
  }
  /** Shore target of the rocket salvo. */
  setAimTarget(p: THREE.Vector3 | null): void {
    if (p) (this.aim ??= new THREE.Vector3()).copy(p);
    else this.aim = null;
  }
  getWeakPoint(out = new THREE.Vector3()): THREE.Vector3 {
    return this.inner.localToWorld(out.copy(this.asset.sensor));
  }
  get weakPointRadius(): number {
    return 0.9;
  }
  placeAt(x: number, z: number, yaw: number): void {
    this.object.position.set(x, this.wave(x, z), z);
    this.heading = yaw;
    this.speed = 0;
    for (const w of this.wake) w.reset();
  }
  setVisible(on: boolean): void {
    this.object.visible = on;
    this.fxRoot.visible = on;
  }

  update(dt: number, state: MantaState): void {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    const parent = this.object.parent;
    if (parent && this.fxRoot.parent !== parent) parent.add(this.fxRoot);
    this.drive(dt, state);
    this.ride(dt);
    this.object.updateMatrixWorld(true);
    this.salvo(dt, state);
    this.updateFx(dt);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    for (const w of this.wake) w.dispose();
    this.light?.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  // ---------------------------------------------------------------- engine interface
  // (same members the engine uses on the procedural MantaModel)

  get group(): THREE.Group {
    return this.object;
  }
  /** World-space effects (wake, spray, rockets): added to the scene next to `group`. */
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
  }
  get yaw(): number {
    return this.heading;
  }
  set yaw(value: number) {
    this.heading = value;
    this.object.rotation.set(0, value, 0);
  }
  setFlirMode(enabled: boolean): void {
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }
  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }
  getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.getWeakPoint(out);
  }
  /** The engine fired a salvo at `target`: pod rises, six rockets arc to it (visual only). */
  fireSalvo(target: THREE.Vector3): void {
    this.setAimTarget(target);
    if (this.salvoT < 0) this.salvoT = 0;
  }
  /** Clears every transient effect (respawn from the pool). */
  resetFx(): void {
    this.salvoT = -1;
    this.salvoCooldown = 0;
    this.pod.visible = false;
    for (const w of this.wake) w.reset();
    for (const r of this.rockets) {
      r.t = -1;
      r.m.visible = false;
      r.glow.visible = false;
    }
    for (const pool of [this.foam, this.spray, this.smoke, this.booms])
      for (const p of pool) {
        p.t = -1;
        p.s.visible = false;
      }
  }

  /** Engine-driven update: position and velocity from the simulation, swell `wave(x, z, t)`. */
  syncExternalPose(dt: number, x: number, z: number, vx: number, vz: number, time: number, wave: (x: number, z: number, t: number) => number): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.wave = (wx, wz) => wave(wx, wz, time);
    const p = this.object.position;
    p.x = x;
    p.z = z;
    const sp = Math.hypot(vx, vz);
    const head = sp > 0.5 ? Math.atan2(vx, vz) : this.heading;
    const turn = wrap(head - this.heading);
    this.heading = head;
    this.yawRate = damp(this.yawRate, turn / safeDt, 5, safeDt);
    const prev = this.speed;
    this.speed = sp;
    this.accel = damp(this.accel, (sp - prev) / safeDt, 4, safeDt);
    this.time += safeDt;
    tickObsidianFinish(performance.now() / 1000);
    this.ride(safeDt);
    this.object.updateMatrixWorld(true);
    this.salvo(safeDt, 'SPRINT');
    this.updateFx(safeDt);
  }

  // ---------------------------------------------------------------- motion

  private drive(dt: number, state: MantaState): void {
    const p = this.object.position;
    let want = 0;
    let head = this.heading;
    if (this.target && state !== 'IDLE' && state !== 'SALVO') {
      const dx = this.target.x - p.x;
      const dz = this.target.z - p.z;
      const dist = Math.hypot(dx, dz);
      head = Math.atan2(dx, dz);
      const vmax = (state === 'FOLLOW_CURSOR' ? clamp(dist / 4, 0, 22) : state === 'SLALOM' ? 20 : 22) * this.params.speedMultiplier;
      want = dist > 6 ? vmax : 0;
    }
    const err = wrap(head - this.heading);
    // Tighter turns on the plane (carving), lazy while floating.
    const maxTurn = THREE.MathUtils.lerp(0.5, 1.0, this.plane);
    const yr = clamp(err * 1.8, -maxTurn, maxTurn);
    this.heading = wrap(this.heading + yr * dt);
    this.yawRate = damp(this.yawRate, yr, 5, dt);
    const prev = this.speed;
    this.speed += clamp(want - this.speed, -7 * dt, 5 * dt);
    this.accel = damp(this.accel, (this.speed - prev) / Math.max(dt, 1e-4), 4, dt);
    p.x += Math.sin(this.heading) * this.speed * dt;
    p.z += Math.cos(this.heading) * this.speed * dt;
  }

  private ride(dt: number): void {
    const p = this.object.position;
    const hz = LENGTH * 0.4;
    const hx = 2.2;
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    const at = (lx: number, lz: number) => this.wave(p.x + lx * c + lz * s, p.z - lx * s + lz * c);
    const f = at(0, hz);
    const b = at(0, -hz);
    const l = at(-hx, 0);
    const r = at(hx, 0);
    this.plane = damp(this.plane, planeAmount(this.speed), 1.8, dt);
    const sea = (f + b + l + r) / 4;
    // Hull on the water: stiff vertical spring towards the surface (+0.25 m on the plane), so
    // at speed it bounces and slams on the swell instead of gliding above it.
    const k = 45;
    const cd = 2 * Math.sqrt(k) * 0.35;
    this.vy += (k * (sea + PLANE.lift * this.plane - p.y) - cd * this.vy) * dt;
    p.y += this.vy * dt;
    const slope = Math.atan2(f - b, hz * 2);
    // Bow up on the plane (transition hump), stern squats under hard acceleration.
    const pitchT = slope * (1 - 0.35 * this.plane) + planeTrim(this.plane) + clamp(this.accel * 0.012, -0.04, 0.05) + Math.sin(this.time * 1.3) * 0.008;
    const rollT = Math.atan2(r - l, hx * 2) * (1 - 0.4 * this.plane) + carveBank(this.yawRate, this.speed, this.plane);
    this.pitch = damp(this.pitch, pitchT, 3, dt);
    this.roll = damp(this.roll, rollT, 3, dt);
    _e.set(-this.pitch, this.heading, -this.roll);
    this.object.quaternion.setFromEuler(_e);
  }

  // ---------------------------------------------------------------- rockets

  private salvo(dt: number, state: MantaState): void {
    this.salvoCooldown = Math.max(0, this.salvoCooldown - dt);
    const prev = this.salvoT;
    if (this.salvoT >= 0) {
      this.salvoT += dt;
      if (this.salvoT >= POD_PERIOD) {
        this.salvoT = -1;
        this.salvoCooldown = 1.6;
      }
    } else if (state === 'SALVO' && this.aim && this.salvoCooldown <= 0) this.salvoT = 0;
    const ext = podExtension(this.salvoT);
    this.pod.visible = ext > 0.01;
    // Rises out of the fairing (raw units).
    this.pod.position.copy(this.asset.dorsal).add(_v0.set(0, (ext - 1) * (this.asset.box.max.x - this.asset.box.min.x) * 0.11, 0));
    if (this.aim && ext > 0) {
      const local = this.object.worldToLocal(_v1.copy(this.aim));
      this.podYaw.rotation.set(-0.35 * ext, clamp(Math.atan2(local.x, local.z), -0.6, 0.6), 0);
    }
    if (prev >= 0 || this.salvoT >= 0) {
      const now = this.salvoT < 0 ? Infinity : this.salvoT;
      for (let i = 0; i < POD.rockets; i++) {
        const t = rocketTime(i);
        if (prev < t && now >= t) this.fire(i);
      }
    }
  }

  private fire(i: number): void {
    if (!this.aim) return;
    const r = this.rockets[i]!;
    this.pod.updateMatrixWorld(true);
    this.podYaw.localToWorld(r.from.copy(this.tubes[i % this.tubes.length]!));
    const d = Math.hypot(this.aim.x - r.from.x, this.aim.z - r.from.z);
    r.to.set(this.aim.x + (this.rand() - 0.5) * 6, this.aim.y, this.aim.z + (this.rand() - 0.5) * 6);
    r.t = 0;
    r.dur = 0.8 + d / 70;
    r.side = i % 2 === 0 ? 1 : -1;
    r.m.visible = true;
    r.glow.visible = true;
    this.spawn(this.booms, r.from, 0.15, 1.6, 2, _v0.set(0, 0, 0), 1);
  }

  // ---------------------------------------------------------------- fx

  private spawn(pool: Fx[], at: THREE.Vector3, life: number, size: number, grow: number, vel: THREE.Vector3, alpha: number): void {
    const p = pool.find((x) => x.t < 0);
    if (!p) return;
    p.t = 0;
    p.life = life;
    p.size = size;
    p.grow = grow;
    p.alpha = alpha;
    p.vel.copy(vel);
    p.s.position.copy(at);
    p.s.visible = true;
  }

  private updateFx(dt: number): void {
    const t = this.time;
    const sp = this.speed / 22;
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    for (const m of this.materials) m.emissiveIntensity = 3.8 + (this.hitFlash > 0 ? 6 : 0);
    // Flames.
    for (let i = 0; i < this.flames.length; i++) {
      const f = this.flames[i]!;
      const k = f.userData.k as number;
      const flick = 0.85 + 0.15 * Math.sin(t * 67 + i * 2) + 0.08 * Math.sin(t * 113 + i);
      const r = (this.asset.box.max.x - this.asset.box.min.x) * 0.035;
      f.scale.set(r * k, r * k, r * (2 + 9 * sp) * k * flick);
    }
    // Bow sensor: steady crimson with a slow breath; red glow on the water ahead.
    const pulse = 0.85 + 0.15 * Math.sin(t * 2.1);
    this.sensorFlare.scale.set(0.5 * pulse, 0.12 * pulse, 1);
    const ahead = this.object.localToWorld(_v0.set(0, 0, LENGTH * 0.8));
    this.bowGlow.position.set(ahead.x, this.wave(ahead.x, ahead.z) + 0.15, ahead.z);
    this.bowGlow.rotation.set(-Math.PI / 2, 0, this.heading);
    (this.bowGlow.material as THREE.MeshBasicMaterial).opacity = 0.35 * pulse;
    if (this.light) {
      this.light.position.set(0, 0.5, -LENGTH * 0.55);
      this.light.intensity = 40 + 120 * sp;
    }
    // Wake ribbons from the stern corners (on the water).
    const right = _v1.set(1, 0, 0).applyQuaternion(this.object.getWorldQuaternion(_q));
    right.y = 0;
    right.normalize().multiplyScalar(0.5 + 1.2 * sp);
    const moving = this.speed > 1.5;
    this.wake.forEach((w, i) => {
      const p = this.object.localToWorld(_v0.set(i === 0 ? -1.6 : 1.6, 0, -LENGTH * 0.48));
      p.y = this.wave(p.x, p.z) + 0.08;
      w.opacity = clamp(sp * 1.3, 0, 1);
      w.update(dt, p, right, moving);
    });
    // V-spreading foam.
    if (moving) {
      this.foamTimer -= dt * (4 + 10 * sp);
      while (this.foamTimer <= 0) {
        this.foamTimer += 1;
        const side = this.rand() < 0.5 ? -1 : 1;
        const p = this.object.localToWorld(_v0.set(side * 1.8, 0, -LENGTH * (0.3 + this.rand() * 0.25)));
        p.y = this.wave(p.x, p.z) + 0.2;
        const v = _v1.set(side * (2 + 4 * sp), 0.4, -2).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.heading);
        this.spawn(this.foam, p, 2.2, 1.2, 4 + 4 * sp, v, 0.5);
      }
    }
    if (this.plane > 0.15) {
      // Speedboat spray: sheets peeling off both sides of the bow + a rooster tail at the stern.
      this.sprayTimer -= dt * 40 * this.plane;
      while (this.sprayTimer <= 0) {
        this.sprayTimer += 1;
        const tail = this.rand() < 0.35;
        const side = this.rand() < 0.5 ? -1 : 1;
        const p = this.object.localToWorld(_v0.set(tail ? (this.rand() - 0.5) * 0.8 : side * 1.4, 0, tail ? -LENGTH * 0.5 : LENGTH * (0.12 + this.rand() * 0.12)));
        p.y = this.wave(p.x, p.z) + 0.15;
        const v = tail
          ? _v1.set((this.rand() - 0.5) * 1.5, 4 + this.rand() * 4 * this.plane, -this.speed * 0.45)
          : _v1.set(side * (3 + this.rand() * 3), 1.5 + this.rand() * 2.5, -this.speed * 0.25);
        v.applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.heading);
        this.spawn(this.spray, p, tail ? 1.3 : 0.8, tail ? 1.0 : 0.6, tail ? 3.5 : 2.2, v, 0.55);
      }
    }
    // Rockets: curved arcs, smoke trails, impacts.
    for (const r of this.rockets) {
      if (r.t < 0) continue;
      r.t += dt;
      const u = r.t / r.dur;
      if (u >= 1) {
        r.t = -1;
        r.m.visible = false;
        r.glow.visible = false;
        this.spawn(this.booms, r.to, 0.5, 3, 6, _v0.set(0, 2, 0), 1);
        this.opts.onImpact?.(r.to.clone());
        continue;
      }
      const a = [r.from.x, r.from.y, r.from.z];
      const b = [r.to.x, r.to.y, r.to.z];
      const h = rocketArc(a, b, r.side, u);
      const tl = rocketArc(a, b, r.side, Math.max(0, u - 0.02));
      r.m.position.set(h[0], h[1], h[2]);
      r.m.lookAt(tl[0], tl[1], tl[2]);
      r.m.scale.set(0.25, 0.25, Math.max(0.6, Math.hypot(h[0] - tl[0], h[1] - tl[1], h[2] - tl[2])));
      r.glow.position.copy(r.m.position);
      r.glow.scale.setScalar(1.6);
      r.glow.material.opacity = 1;
      if (this.rand() < dt * 40) this.spawn(this.smoke, r.m.position, 1.2, 0.6, 2.2, _v0.set(0, 0.4, 0), 0.4);
    }
    const age = (pool: Fx[], gravity: number, fade: (u: number) => number) => {
      for (const p of pool) {
        if (p.t < 0) continue;
        p.t += dt;
        const u = p.t / p.life;
        if (u >= 1) {
          p.t = -1;
          p.s.visible = false;
          continue;
        }
        p.vel.y -= gravity * dt;
        p.s.position.addScaledVector(p.vel, dt);
        const sz = Math.max(0.01, p.size + p.grow * u);
        p.s.scale.set(sz, sz, 1);
        p.s.material.opacity = p.alpha * fade(u);
      }
    };
    age(this.foam, 0, (u) => (1 - u) * Math.min(1, u * 6));
    age(this.spray, 9.8, (u) => 1 - u);
    age(this.smoke, -0.2, (u) => (1 - u) * Math.min(1, u * 8));
    age(this.booms, 0, (u) => (1 - u) * (1 - u));
  }
}
