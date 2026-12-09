import * as THREE from 'three';
import { poseDog, spinRotor, type DogPose, type DogRig } from './dogRig';
import {
  FENRIR_SMALL,
  ROTOR,
  clampGunPitch,
  diagonalGroup,
  empResist,
  gaitFrequency,
  hammerCrossings,
  isSmallTarget,
  rampRpm,
  recoilKick,
  roundsBetween,
  rpmToRadPerS,
  trotLeg,
} from './dogLogic';

/**
 * AEGIS robot dogs (bible Arsenal v4, CEO rules 2026-11-30), driven on top of the
 * rigid-part rig of `dogRig.ts`:
 * - IDLE   : ready stance, servo breathing (Fenrir rotor at rest, Lynx lasers scanning);
 * - CHARGE : diagonal trot at the ground speed set by the caller; Fenrir pre-spins its
 *            rotor, Lynx opens fire when the target is within `fireRange`;
 * - STRIKE : Fenrir only — rotor to 420 rpm; against a small enemy it crouches and tilts
 *            the disc 22° toward it, against a big one it stays upright (legs height);
 *            each hammer head crossing the target triggers `onHit` (hit-stop, sparks);
 * - FIRE   : Lynx only — never crouches, the rail-gun yaws / depresses onto the target
 *            (−35° … +15°) and fires 4-round bursts with recoil, flash and tracers;
 * - `triggerEmp()`: 0.8 s of Faraday arcs grounded through the legs, weapons stay on.
 *
 * The caller moves / turns the holder (heading toward the target); this class only animates
 * the model and reports events. Everything lives under `root` (raw Tripo units).
 */

export type DogKind = 'fenrir' | 'lynx';
export type DogState = 'IDLE' | 'CHARGE' | 'STRIKE' | 'FIRE';

export interface DogTarget {
  /** World position of the aim point (Lynx: weak point; Fenrir: body centre). */
  position: THREE.Vector3;
  /** Enemy height (m) — decides crouch vs upright for the Fenrir. */
  heightM: number;
  /** Enemy body radius (m) — how close the hammers must pass. */
  radiusM: number;
}

const DEG = Math.PI / 180;
const CYAN = 0x00f0ff;
const approach = (cur: number, to: number, rate: number, dt: number) => cur + (to - cur) * (1 - Math.exp(-rate * dt));
const angleY = (v: THREE.Vector3) => Math.atan2(v.x, v.z);

export class DogModel {
  state: DogState = 'IDLE';
  /** Ground speed (m/s) set by the caller while it moves the holder. */
  speed = 0;
  target: DogTarget | null = null;
  /** Lynx opens fire inside this range (m): bible 10-12 m, ×3.5 in game. */
  fireRange = 42;
  onHit?: (world: THREE.Vector3) => void;
  onShot?: (from: THREE.Vector3, to: THREE.Vector3) => void;

  rpm = 0;
  hits = 0;
  shots = 0;

  private t = 0;
  private phase = 0;
  private crouch = 0;
  private gait = 0;
  private tilt = 0;
  private gunDown = 0;
  private gunYaw = 0;
  private spinAngle = 0;
  private hitStop = 0;
  private fireT = -1;
  private lastShot = -1;
  private empT = -1;
  private arcTimer = 0;
  private seed = 7;
  /** Lowest hammer point above the feet at rest (raw units). */
  private readonly hammerLowRaw: number;
  /** Rest bar direction (rotor at spin 0) in the tilt frame. */
  private readonly barDir0 = new THREE.Vector3();

  private readonly halo?: THREE.Mesh;
  private readonly sparks?: THREE.Points;
  private readonly sparkVel: THREE.Vector3[] = [];
  private readonly sparkLife: number[] = [];
  private readonly lasers?: THREE.LineSegments;
  private readonly tracer?: THREE.LineSegments;
  private readonly flash?: THREE.Mesh;
  private readonly arcs: THREE.LineSegments;
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();

  constructor(
    readonly root: THREE.Object3D,
    readonly rig: DogRig,
    readonly kind: DogKind,
  ) {
    root.updateMatrixWorld(true);
    const inv = root.matrixWorld.clone().invert();

    if (rig.spin && rig.tilt && rig.rotorRadius) {
      const b = new THREE.Box3().setFromObject(rig.spin).applyMatrix4(inv);
      this.hammerLowRaw = b.min.y - rig.restFootY;
      // Bar direction: the rotor's longest horizontal extent, in the tilt frame.
      const lb = new THREE.Box3();
      for (const c of rig.spin.children) lb.expandByObject(c);
      lb.applyMatrix4(rig.tilt.matrixWorld.clone().invert());
      const sx = lb.max.x - lb.min.x;
      const sz = lb.max.z - lb.min.z;
      this.barDir0.set(sx > sz ? 1 : 0, 0, sx > sz ? 0 : 1);
      const ring = new THREE.RingGeometry(rig.rotorRadius * 0.86, rig.rotorRadius * 1.02, 72);
      ring.rotateX(-Math.PI / 2);
      this.halo = new THREE.Mesh(
        ring,
        new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
      );
      this.halo.position.copy(rig.spin.position);
      this.halo.renderOrder = 5;
      rig.tilt.add(this.halo);
      const n = 48;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
      this.sparks = new THREE.Points(
        g,
        new THREE.PointsMaterial({ color: 0xffb060, size: rig.rotorRadius * 0.035, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
      );
      this.sparks.frustumCulled = false;
      for (let i = 0; i < n; i++) {
        this.sparkVel.push(new THREE.Vector3());
        this.sparkLife.push(0);
      }
      root.add(this.sparks);
    } else {
      this.hammerLowRaw = 0;
    }

    if (rig.gunRecoil && rig.muzzle) {
      const lineMat = (color: number, opacity: number) =>
        new THREE.LineBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3).setUsage(THREE.DynamicDrawUsage));
      this.lasers = new THREE.LineSegments(lg, lineMat(CYAN, 0.9));
      this.lasers.frustumCulled = false;
      this.lasers.visible = false;
      root.add(this.lasers);
      const tg = new THREE.BufferGeometry();
      tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3).setUsage(THREE.DynamicDrawUsage));
      this.tracer = new THREE.LineSegments(tg, lineMat(0xd8fdff, 0));
      this.tracer.frustumCulled = false;
      root.add(this.tracer);
      this.flash = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.03, 1),
        new THREE.MeshBasicMaterial({ color: 0xe8ffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
      );
      this.flash.position.copy(rig.muzzle);
      rig.gunRecoil.add(this.flash);
    }

    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 7 * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.arcs = new THREE.LineSegments(
      ag,
      new THREE.LineBasicMaterial({ color: 0xbfe6ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
    );
    this.arcs.frustumCulled = false;
    root.add(this.arcs);
  }

  /** World scale of the model (raw unit → metres). */
  private scale(): number {
    return this.root.getWorldScale(this.tmp).y;
  }

  /** Height (m) of the lowest hammer point with the dog standing. */
  hammerLowM(): number {
    return this.hammerLowRaw * this.scale();
  }

  /** Sapper EMP wave: 0.8 s of grounded Faraday arcs, weapons keep working. */
  triggerEmp(): void {
    this.empT = 0;
  }

  update(dt: number): void {
    this.t += dt;
    const fenrir = this.kind === 'fenrir';
    const target = this.target;
    const s = this.scale();

    // --- Gait --------------------------------------------------------------------
    const moving = this.state === 'CHARGE' && this.speed > 0.05;
    const restH = 11.9;
    if (moving) this.phase = (this.phase + gaitFrequency(this.speed, restH) * dt) % 1;
    const stride = moving ? 0.22 : 0;
    // Standing still: all four feet down (no leg left hanging mid-swing).
    const legs = moving ? this.rig.legs.map((l) => trotLeg(this.phase, diagonalGroup(l.front, l.side), stride)) : undefined;

    // --- Fenrir rotor ------------------------------------------------------------
    let small = false;
    if (fenrir) {
      const wantRpm = this.state === 'STRIKE' ? ROTOR.maxRpm : this.state === 'CHARGE' ? ROTOR.chargeRpm : 0;
      this.rpm = rampRpm(this.rpm, wantRpm, dt);
      small = this.state === 'STRIKE' && !!target && isSmallTarget(target.heightM, this.hammerLowM());
      this.crouch = approach(this.crouch, small ? FENRIR_SMALL.crouch : 0, 6, dt);
      this.tilt = approach(this.tilt, small ? FENRIR_SMALL.tiltDeg * DEG : 0, 6, dt);
      if (this.hitStop > 0) this.hitStop -= dt;
      const omega = rpmToRadPerS(this.rpm) * (this.hitStop > 0 ? 1 - ROTOR.hitStopDrop : 1);
      const prev = this.spinAngle;
      this.spinAngle += omega * dt;
      spinRotor(this.rig, omega * dt);
      if (this.state === 'STRIKE' && target && this.rig.tilt && this.rig.rotorRadius) {
        const local = this.rig.tilt.worldToLocal(this.tmp2.copy(target.position)).sub(this.rig.spin!.position);
        const reachRaw = this.rig.rotorRadius + target.radiusM / s;
        if (Math.hypot(local.x, local.z) <= reachRaw && this.rpm > ROTOR.maxRpm * 0.5) {
          const bearing = angleY(local) - angleY(this.barDir0);
          const n = hammerCrossings(prev, this.spinAngle, bearing);
          if (n > 0) this.registerHit(local, n);
        }
      }
      if (this.halo) (this.halo.material as THREE.MeshBasicMaterial).opacity = 0.55 * (this.rpm / ROTOR.maxRpm) ** 2;
      this.updateSparks(dt);
    }

    // --- Lynx rail-gun -------------------------------------------------------------
    let recoil = 0;
    let bob = moving ? Math.abs(Math.sin(this.phase * Math.PI * 2)) * 0.006 : Math.sin(this.t * 1.7) * 0.0035;
    if (!fenrir) {
      const firing = !!target && (this.state === 'FIRE' || (this.state === 'CHARGE' && target.position.distanceTo(this.root.getWorldPosition(this.tmp)) < this.fireRange));
      let yaw = 0;
      let down = 0;
      if (target && this.rig.gunYaw && this.rig.body) {
        const local = this.rig.body.worldToLocal(this.tmp2.copy(target.position)).sub(this.rig.gunYaw.position);
        yaw = angleY(local) - angleY(this.rig.spec.forward);
        yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
        const elev = Math.atan2(local.y, Math.hypot(local.x, local.z)) / DEG;
        down = -clampGunPitch(elev) * DEG;
      }
      this.gunYaw = approach(this.gunYaw, yaw, 10, dt);
      this.gunDown = approach(this.gunDown, down, 10, dt);
      if (firing) {
        if (this.fireT < 0) this.fireT = 0;
        const t0 = this.fireT;
        this.fireT += dt;
        const n = roundsBetween(t0 - 1e-9, this.fireT);
        if (n > 0) this.registerShot(n);
      } else this.fireT = -1;
      const since = this.lastShot < 0 ? -1 : this.t - this.lastShot;
      const kick = recoilKick(since);
      recoil = kick * 0.035;
      bob -= kick * 0.006; // legs compress under the recoil
      this.updateGunFx(since, !!target);
    }
    if (fenrir && this.hitStop > 0) bob += Math.sin(this.t * 90) * 0.004; // chassis shudder

    // A trotting dog lowers its stance slightly (the swing would otherwise straighten the legs).
    this.gait = approach(this.gait, moving ? 0.28 : 0, 5, dt);
    const pose: DogPose = { crouch: Math.max(this.crouch, this.gait), rotorTilt: this.tilt, gunDown: this.gunDown, gunYaw: this.gunYaw, legs, bob, recoil };
    poseDog(this.root, this.rig, pose);

    this.updateEmp(dt);
  }

  private registerHit(localInTilt: THREE.Vector3, n: number): void {
    this.hits += n;
    this.hitStop = ROTOR.hitStopS;
    const r = this.rig.rotorRadius!;
    const dir = localInTilt.clone().setY(0).normalize();
    const hitTilt = dir.multiplyScalar(r).add(this.rig.spin!.position);
    const world = this.rig.tilt!.localToWorld(hitTilt.clone());
    this.burstSparks(this.root.worldToLocal(world.clone()));
    this.onHit?.(world);
  }

  private burstSparks(at: THREE.Vector3): void {
    if (!this.sparks) return;
    const pos = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const r = this.rig.rotorRadius ?? 0.5;
    let spawned = 0;
    for (let i = 0; i < this.sparkLife.length && spawned < 16; i++) {
      if (this.sparkLife[i]! > 0) continue;
      pos.setXYZ(i, at.x, at.y, at.z);
      this.sparkVel[i]!.set(this.rand() - 0.5, this.rand() * 0.8, this.rand() - 0.5).normalize().multiplyScalar(r * (1.5 + this.rand() * 2));
      this.sparkLife[i] = 0.35 + this.rand() * 0.25;
      spawned++;
    }
    pos.needsUpdate = true;
  }

  private updateSparks(dt: number): void {
    if (!this.sparks) return;
    const pos = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const g = (this.rig.rotorRadius ?? 0.5) * 6;
    for (let i = 0; i < this.sparkLife.length; i++) {
      if (this.sparkLife[i]! <= 0) {
        pos.setXYZ(i, 0, -1e3, 0);
        continue;
      }
      this.sparkLife[i]! -= dt;
      const v = this.sparkVel[i]!;
      v.y -= g * dt;
      pos.setXYZ(i, pos.getX(i) + v.x * dt, pos.getY(i) + v.y * dt, pos.getZ(i) + v.z * dt);
    }
    pos.needsUpdate = true;
  }

  private registerShot(n: number): void {
    this.shots += n;
    this.lastShot = this.t;
    if (this.target && this.rig.gunRecoil && this.rig.muzzle) {
      const from = this.rig.gunRecoil.localToWorld(this.rig.muzzle.clone());
      this.onShot?.(from, this.target.position.clone());
    }
  }

  private updateGunFx(since: number, hasTarget: boolean): void {
    const { gunRecoil, muzzle, scope } = this.rig;
    if (!gunRecoil || !muzzle || !scope || !this.lasers || !this.tracer || !this.flash) return;
    this.root.updateMatrixWorld(true);
    const toRoot = (v: THREE.Vector3) => this.root.worldToLocal(gunRecoil.localToWorld(v.clone()));
    const tgt = this.target ? this.root.worldToLocal(this.target.position.clone()) : null;
    // Twin weak-point lasers from the scope (bible), a hair apart.
    this.lasers.visible = hasTarget && !!tgt;
    if (tgt) {
      const p = this.lasers.geometry.attributes.position as THREE.BufferAttribute;
      const lat = this.rig.spec.lateral.clone().multiplyScalar(0.006);
      const a = toRoot(scope.clone().add(lat));
      const b = toRoot(scope.clone().sub(lat));
      p.setXYZ(0, a.x, a.y, a.z);
      p.setXYZ(1, tgt.x + lat.x, tgt.y, tgt.z + lat.z);
      p.setXYZ(2, b.x, b.y, b.z);
      p.setXYZ(3, tgt.x - lat.x, tgt.y, tgt.z - lat.z);
      p.needsUpdate = true;
    }
    // Muzzle flash + tracer for ~60 ms after each round.
    const live = since >= 0 && since < 0.06;
    (this.flash.material as THREE.MeshBasicMaterial).opacity = live ? 1 - since / 0.06 : 0;
    this.flash.scale.setScalar(live ? 1 + this.rand() * 0.8 : 1);
    const tm = this.tracer.material as THREE.LineBasicMaterial;
    tm.opacity = live && tgt ? 1 - since / 0.06 : 0;
    if (live && tgt) {
      const m = toRoot(muzzle);
      const p = this.tracer.geometry.attributes.position as THREE.BufferAttribute;
      p.setXYZ(0, m.x, m.y, m.z);
      p.setXYZ(1, tgt.x, tgt.y, tgt.z);
      p.needsUpdate = true;
    }
  }

  private updateEmp(dt: number): void {
    const mat = this.arcs.material as THREE.LineBasicMaterial;
    if (this.empT < 0) {
      mat.opacity = 0;
      return;
    }
    const k = empResist(this.empT);
    this.empT += dt;
    if (k <= 0) {
      this.empT = -1;
      mat.opacity = 0;
      return;
    }
    mat.opacity = k;
    this.arcTimer -= dt;
    if (this.arcTimer > 0) return;
    this.arcTimer = 0.045; // regenerated every ~45 ms
    const p = this.arcs.geometry.attributes.position as THREE.BufferAttribute;
    const segs = 7;
    let v = 0;
    this.root.updateMatrixWorld(true);
    for (const l of this.rig.legs) {
      const a = this.root.worldToLocal(l.hip.getWorldPosition(new THREE.Vector3()));
      const fb = new THREE.Box3();
      for (const sh of l.shin) fb.expandByObject(sh);
      const b = this.root.worldToLocal(new THREE.Vector3((fb.min.x + fb.max.x) / 2, fb.min.y, (fb.min.z + fb.max.z) / 2));
      const jitter = a.distanceTo(b) * 0.08;
      let prev = a.clone();
      for (let i = 1; i <= segs; i++) {
        const q = a.clone().lerp(b, i / segs);
        if (i < segs) q.add(new THREE.Vector3(this.rand() - 0.5, this.rand() - 0.5, this.rand() - 0.5).multiplyScalar(jitter * 2));
        p.setXYZ(v++, prev.x, prev.y, prev.z);
        p.setXYZ(v++, q.x, q.y, q.z);
        prev = q;
      }
    }
    p.needsUpdate = true;
  }

  private rand(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
}
