import * as THREE from 'three';

/**
 * Crimson hexagonal energy shield (Vanguard family, Leviathans): a translucent partial
 * ellipsoid with a crisp hex grid, Fresnel rim glow, a slow vertical scan pulse and up to
 * 4 simultaneous impact ripples. Supports break (collapse) and recharge.
 *
 * Usage: const s = new HexShield({ radius, color }); parent.add(s.object);
 *        s.hit(worldPoint); s.update(dt); s.setEnabled(false/true);
 *
 * Also the AEGIS HQ dome (tranche F2b, cyan): same look, raised by the Relay Tower with
 * `deploy(seconds)` (revealed from the top down, bright leading edge) and recoloured with
 * the HQ's integrity through `setColor`. Enemies never call either: their look is unchanged.
 *
 * `shape: 'cylinder'` (convoy, lab 2026-12-02, CEO: cylinder for the outline, closed by a
 * round dome, not a point): an upright cylinder capped by a rounded dome, around the Relay
 * Tower riding the Atlas (radii.x = radius, radii.y = wall height, `roofHeight` = dome cap
 * height, base at y = 0). Same look: hex grid wrapped around wall and cap, deploy from the top.
 * The default shape is unchanged (to port to the game copy with the convoy, lot M).
 */

export interface HexShieldOptions {
  /** Radii of the ellipsoid (x, y, z) in the parent's units. */
  radii: THREE.Vector3;
  color?: number;
  /** Portion of the sphere kept: theta from 0 (top) to `thetaMax`, phi range around the front. */
  thetaMax?: number;
  phiLength?: number;
  /** Hex cells across one radius. */
  cells?: number;
  /** 'ellipsoid' (default) or an upright 'cylinder' closed by a round dome. */
  shape?: 'ellipsoid' | 'cylinder';
  /** Height of the round cap on top of the cylinder wall (cylinder only). */
  roofHeight?: number;
  /**
   * How fast the shield comes back once enabled (damping rate, 1/s; default 1.5, a slow recharge).
   * OBSIDIAN-STINGER raises its dome at once after a salvo (bible): it passes a high rate.
   */
  riseRate?: number;
}

const MAX_HITS = 4;
/** `uReveal` value that clips nothing, even below the equator (Leviathan shields). */
const REVEAL_OFF = 2;

export class HexShield {
  readonly object: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly hits: THREE.Vector4[] = [];
  private hitCursor = 0;
  private time = 0;
  /** 0 = gone, 1 = full. */
  private strength = 1;
  private enabled = true;
  private flash = 0;
  /** Revealed share from the top (0..1); `REVEAL_OFF` = no clipping (default). */
  private reveal = REVEAL_OFF;
  private revealSpeed = 0;
  private readonly riseRate: number;

  constructor(opts: HexShieldOptions) {
    this.riseRate = opts.riseRate ?? 1.5;
    const cyl = opts.shape === 'cylinder';
    let geo: THREE.BufferGeometry;
    const r = opts.radii.x;
    const height = cyl ? opts.radii.y + (opts.roofHeight ?? 0) : opts.radii.y;
    if (cyl) {
      // Profile turned about Y: wall from the ground up, then a quarter ellipse to the top.
      const wall = opts.radii.y;
      const profile: THREE.Vector2[] = [];
      for (let k = 0; k <= 8; k++) profile.push(new THREE.Vector2(r, (wall * k) / 8));
      for (let k = 1; k <= 16; k++) {
        const a = (k / 16) * (Math.PI / 2);
        profile.push(new THREE.Vector2(r * Math.cos(a), wall + (height - wall) * Math.sin(a)));
      }
      geo = new THREE.LatheGeometry(profile, 64);
    } else {
      const phiLength = opts.phiLength ?? Math.PI;
      geo = new THREE.SphereGeometry(1, 64, 32, -phiLength / 2 + Math.PI / 2, phiLength, 0, opts.thetaMax ?? Math.PI / 2);
      geo.scale(opts.radii.x, opts.radii.y, opts.radii.z);
    }
    for (let i = 0; i < MAX_HITS; i++) this.hits.push(new THREE.Vector4(0, 0, 0, -1));
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(opts.color ?? 0xff1e42) },
        uTime: { value: 0 },
        uStrength: { value: 1 },
        uFlash: { value: 0 },
        uCells: { value: opts.cells ?? 9 },
        uRadius: { value: cyl ? r : Math.max(opts.radii.x, opts.radii.y, opts.radii.z) },
        uCyl: { value: cyl ? 1 : 0 },
        uHeight: { value: height },
        uHits: { value: this.hits },
        uReveal: { value: REVEAL_OFF },
      },
      vertexShader: /* glsl */ `
        varying vec3 vLocal; varying vec3 vN; varying vec3 vV;
        void main() {
          vLocal = position;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vN = normalize(mat3(modelMatrix) * normal);
          vV = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uTime; uniform float uStrength; uniform float uFlash;
        uniform float uCells; uniform float uRadius; uniform vec4 uHits[${MAX_HITS}];
        uniform float uReveal; uniform float uCyl; uniform float uHeight;
        varying vec3 vLocal; varying vec3 vN; varying vec3 vV;
        // Distance to the nearest hex edge (0 on the edge) for a point on a hex grid.
        float hexEdge(vec2 p) {
          const vec2 s = vec2(1.0, 1.7320508);
          vec4 hc = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
          vec4 h = vec4(p - hc.xy * s, p - (hc.zw + 0.5) * s);
          vec2 q = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? h.xy : h.zw;
          q = abs(q);
          return 0.5 - max(dot(q, s * 0.5), q.x);
        }
        void main() {
          vec3 n = normalize(vLocal);
          // Height share: 1 at the top, 0 at the base.
          float up = uCyl > 0.5 ? clamp(vLocal.y / uHeight, 0.0, 1.0) : n.y;
          // Deploy: revealed from the top down (1 - up), bright leading edge.
          float fromTop = 1.0 - up;
          if (fromTop > uReveal) discard;
          float front = uReveal < 1.5 ? smoothstep(0.07, 0.0, uReveal - fromTop) : 0.0;
          // Spherical mapping of the hex grid (cells stay roughly square on the dome).
          vec2 uv = vec2(atan(n.z, n.x), acos(clamp(n.y, -1.0, 1.0))) * uCells;
          // Cylinder + round cap: wrapped around the axis (arc length / radius, height / radius).
          if (uCyl > 0.5) uv = vec2(atan(vLocal.z, vLocal.x), vLocal.y / uRadius) * uCells;
          float e = hexEdge(uv);
          float grid = 1.0 - smoothstep(0.0, 0.07, e);
          float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.4);
          float scan = smoothstep(0.08, 0.0, abs(fract(up * 1.5 - uTime * 0.35) - 0.5) - 0.42);
          float ripple = 0.0;
          for (int i = 0; i < ${MAX_HITS}; i++) {
            float age = uHits[i].w;
            if (age < 0.0) continue;
            float d = distance(vLocal, uHits[i].xyz) / uRadius;
            float ring = age * 1.4;
            ripple += smoothstep(0.12, 0.0, abs(d - ring)) * (1.0 - age) * 1.6 + smoothstep(0.25, 0.0, d) * max(0.0, 1.0 - age * 4.0) * 1.5;
          }
          // Translucent: faint fill, crisp cells, bright rim; impacts flare up locally.
          float a = (0.01 + grid * 0.11 + fres * 0.26 + scan * 0.05 + ripple * (0.45 + grid)) * uStrength + uFlash * (0.25 + grid * 0.5) + front * (0.35 + grid * 0.5);
          vec3 col = uColor * (0.9 + grid * 1.0 + ripple * 3.0 + uFlash * 2.5 + front * 2.5) + vec3(1.0, 0.85, 0.85) * ripple * 0.6;
          gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.object = new THREE.Mesh(geo, mat);
    this.object.renderOrder = 7;
  }

  /** Registers an impact at a world-space point (starts a ripple). */
  hit(world: THREE.Vector3): void {
    if (!this.enabled || this.strength < 0.2) return;
    const local = this.object.worldToLocal(world.clone());
    this.hits[this.hitCursor]!.set(local.x, local.y, local.z, 0);
    this.hitCursor = (this.hitCursor + 1) % MAX_HITS;
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) this.flash = 1; // collapse flash
  }

  /** Raises the shield from the top down over `seconds` (AEGIS HQ dome). */
  deploy(seconds: number): void {
    this.reveal = 0;
    this.revealSpeed = 1 / Math.max(0.1, seconds);
  }

  setColor(hex: number): void {
    this.object.material.uniforms.uColor!.value.setHex(hex);
  }

  get isUp(): boolean {
    return this.enabled && this.strength > 0.5;
  }

  update(dt: number): void {
    this.time += dt;
    this.strength = THREE.MathUtils.damp(this.strength, this.enabled ? 1 : 0, this.enabled ? this.riseRate : 7, dt);
    this.flash = Math.max(0, this.flash - dt * 2.5);
    for (const h of this.hits) if (h.w >= 0) h.w = h.w + dt * 1.1 > 1 ? -1 : h.w + dt * 1.1;
    const u = this.object.material.uniforms;
    u.uTime!.value = this.time;
    u.uStrength!.value = this.strength * (0.9 + 0.1 * Math.sin(this.time * 2.2));
    u.uFlash!.value = this.flash;
    if (this.reveal < REVEAL_OFF) {
      this.reveal += dt * this.revealSpeed;
      // A little past the equator, then no clipping at all.
      if (this.reveal >= 1.1) this.reveal = REVEAL_OFF;
    }
    u.uReveal!.value = this.reveal;
    this.object.visible = this.strength > 0.01 || this.flash > 0;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.object.material.dispose();
    this.object.removeFromParent();
  }
}
