import * as THREE from 'three';

/**
 * Tesla-coil FX shared by the Sapper family:
 * - TeslaArcs: N jagged lightning bolts crackling over a spherical cage, regenerated every
 *   ~40-60 ms (bible), additive, in a small palette (magenta / crimson / orange for the EMP
 *   Sapper, orange / amber-gold for the Giant Sapper). One LineSegments draw call.
 * - EmpDome: expanding translucent electromagnetic dome + ground ring (one draw call each).
 */

export interface ArcPalette {
  colors: number[];
}
export const SAPPER_ARCS: ArcPalette = { colors: [0xe024ff, 0xff1e42, 0xff8800] };
export const GIANT_SAPPER_ARCS: ArcPalette = { colors: [0xff6b00, 0xffb020, 0xffd27a] };

const SEGMENTS = 9; // per bolt

export class TeslaArcs {
  readonly object: THREE.LineSegments;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly palette: THREE.Color[];
  private timer = 0;
  private seed: number;
  /** 0..1 — more and brighter bolts. */
  intensity = 0.5;

  constructor(
    private readonly radius: number,
    private readonly maxBolts: number,
    palette: ArcPalette,
    seed = 1,
  ) {
    this.seed = seed;
    this.palette = palette.colors.map((c) => new THREE.Color(c));
    const vertCount = maxBolts * SEGMENTS * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.colors = new Float32Array(vertCount * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 1.6);
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.object = new THREE.LineSegments(geo, mat);
    this.object.frustumCulled = false;
    this.object.renderOrder = 6;
    this.regenerate();
  }

  private rand(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  private randomOnSphere(out: THREE.Vector3, r: number): THREE.Vector3 {
    const u = this.rand() * 2 - 1;
    const a = this.rand() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    return out.set(Math.cos(a) * s * r, u * r, Math.sin(a) * s * r);
  }

  /** New random bolts (call every ~50 ms). */
  regenerate(): void {
    const bolts = Math.max(1, Math.round(this.maxBolts * (0.45 + 0.55 * this.intensity)));
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const p = new THREE.Vector3();
    const prev = new THREE.Vector3();
    let v = 0;
    const r = this.radius;
    for (let i = 0; i < this.maxBolts; i++) {
      const live = i < bolts;
      this.randomOnSphere(a, r * (0.15 + this.rand() * 0.35)); // from near the core…
      this.randomOnSphere(b, r * (0.95 + this.rand() * 0.25)); // …to the cage ribs
      const col = this.palette[Math.floor(this.rand() * this.palette.length)]!;
      const k = (live ? 1.6 + this.intensity * 2.6 : 0) * (0.6 + this.rand() * 0.6);
      prev.copy(a);
      for (let s = 1; s <= SEGMENTS; s++) {
        const t = s / SEGMENTS;
        p.lerpVectors(a, b, t);
        if (s < SEGMENTS) {
          const j = r * 0.22 * Math.sin(t * Math.PI);
          p.x += (this.rand() - 0.5) * j;
          p.y += (this.rand() - 0.5) * j;
          p.z += (this.rand() - 0.5) * j;
        }
        this.positions.set([prev.x, prev.y, prev.z, p.x, p.y, p.z], v * 3);
        this.colors.set([col.r * k, col.g * k, col.b * k, col.r * k, col.g * k, col.b * k], v * 3);
        v += 2;
        prev.copy(p);
      }
    }
    const geo = this.object.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number): void {
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.04 + this.rand() * 0.02;
      this.regenerate();
    }
  }

  dispose(): void {
    this.object.geometry.dispose();
    (this.object.material as THREE.Material).dispose();
    this.object.removeFromParent();
  }
}

/** Expanding EM shockwave: translucent dome with a scrolling energy band + a ground ring. */
export class EmpDome {
  readonly object = new THREE.Group();
  private readonly dome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private t = -1;

  constructor(
    private readonly maxRadius: number,
    color: number,
    private readonly duration = 1.1,
  ) {
    const c = new THREE.Color(color);
    this.dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.ShaderMaterial({
        uniforms: { uColor: { value: c }, uFade: { value: 0 }, uTime: { value: 0 } },
        vertexShader: `
          varying vec3 vN; varying vec3 vV; varying float vH;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vN = normalize(mat3(modelMatrix) * normal);
            vV = normalize(cameraPosition - wp.xyz);
            vH = position.y;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }`,
        fragmentShader: `
          uniform vec3 uColor; uniform float uFade; uniform float uTime;
          varying vec3 vN; varying vec3 vV; varying float vH;
          void main() {
            float fres = pow(1.0 - abs(dot(vN, vV)), 2.2);
            float bands = 0.5 + 0.5 * sin(vH * 38.0 - uTime * 22.0);
            float a = (0.05 + fres * 0.75 + bands * 0.07) * uFade;
            gl_FragColor = vec4(uColor * (1.4 + fres * 2.5), a);
          }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    const rg = new THREE.RingGeometry(0.9, 1, 96);
    rg.rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(
      rg,
      new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(3), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
    );
    this.object.add(this.dome, this.ring);
    this.object.visible = false;
  }

  trigger(): void {
    this.t = 0;
    this.object.visible = true;
  }

  get active(): boolean {
    return this.t >= 0;
  }

  /** Current dome radius (0 when idle) — for gameplay checks. */
  get radius(): number {
    return this.t < 0 ? 0 : this.maxRadius * Math.min(1, Math.pow(this.t / this.duration, 0.5));
  }

  update(dt: number): void {
    if (this.t < 0) return;
    this.t += dt;
    const k = this.t / this.duration;
    if (k >= 1) {
      this.t = -1;
      this.object.visible = false;
      return;
    }
    const r = this.maxRadius * Math.pow(k, 0.5);
    this.dome.scale.set(r, r * 0.75, r);
    this.dome.material.uniforms.uFade!.value = (1 - k) * (k < 0.08 ? k / 0.08 : 1);
    this.dome.material.uniforms.uTime!.value += dt;
    this.ring.scale.setScalar(r * 1.15);
    this.ring.material.opacity = 1 - k;
  }

  dispose(): void {
    this.dome.geometry.dispose();
    this.dome.material.dispose();
    this.ring.geometry.dispose();
    this.ring.material.dispose();
    this.object.removeFromParent();
  }
}
