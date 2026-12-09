import * as THREE from 'three';

/**
 * P1c-3d — the Serpent des Abysses' flamethrower (CEO, 2026-12-01: « la flamme doit bien
 * ressembler à un lance-flammes »). Three parts, three draw calls:
 * - the JET: a narrow, dense, white-hot cone leaving the mouth, its fire flowing along it
 *   (noise scrolled down the jet), cut where it meets the dome;
 * - the FLAMES: burning puffs shot along the jet at high speed, small and yellow at the mouth,
 *   slowing, widening and reddening; where they meet the dome they spread over it;
 * - the SMOKE: dark billows rising from the end of the jet and from the burning dome.
 * Fire colours are HDR and not tone-mapped, so the bloom makes it glow.
 */

const NOISE = /* glsl */ `
float fjHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fjNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(fjHash(i), fjHash(i + vec2(1.0, 0.0)), u.x), mix(fjHash(i + vec2(0.0, 1.0)), fjHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fjFbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * fjNoise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return s;
}
`;

const JET_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

const JET_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
${NOISE}
void main() {
  float a = vUv.y;
  float n = fjFbm(vec2(vUv.x * 9.0, a * 6.0 - uTime * 11.0));
  float n2 = fjFbm(vec2(vUv.x * 17.0 + 3.1, a * 13.0 - uTime * 17.0));
  float edge = pow(abs(dot(normalize(vN), normalize(vV))), 1.3);
  vec3 col = mix(vec3(9.0, 7.5, 4.2), vec3(6.5, 2.4, 0.5), smoothstep(0.0, 0.45, a));
  col = mix(col, vec3(2.6, 0.45, 0.08), smoothstep(0.45, 1.0, a));
  float body = 0.35 + 0.8 * n + 0.35 * n2;
  float alpha = edge * body * smoothstep(0.0, 0.04, a) * (1.0 - smoothstep(0.7, 1.0, a)) * uIntensity;
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

const PUFF_VERTEX = /* glsl */ `
attribute float aAge;
attribute float aSize;
varying float vAge;
void main() {
  vAge = aAge;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * (900.0 / max(1.0, -mv.z));
}
`;

const FIRE_FRAGMENT = /* glsl */ `
varying float vAge;
${NOISE}
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c) * 2.0;
  if (r > 1.0) discard;
  // Ragged, licking edges rather than round dots
  float n = fjNoise(gl_PointCoord * 5.0 + vAge * 7.0);
  float soft = smoothstep(1.0, 0.25, r + (n - 0.5) * 0.55);
  vec3 hot = vec3(8.0, 6.0, 3.0);
  vec3 orange = vec3(5.5, 1.7, 0.3);
  vec3 red = vec3(1.8, 0.22, 0.05);
  vec3 col = vAge < 0.22 ? mix(hot, orange, vAge / 0.22) : mix(orange, red, (vAge - 0.22) / 0.78);
  float alpha = soft * (1.0 - smoothstep(0.5, 1.0, vAge));
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

const SMOKE_FRAGMENT = /* glsl */ `
varying float vAge;
${NOISE}
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c) * 2.0;
  if (r > 1.0) discard;
  float n = fjNoise(gl_PointCoord * 3.0 + vAge * 2.0);
  float soft = smoothstep(1.0, 0.2, r + (n - 0.5) * 0.5);
  float alpha = soft * 0.42 * smoothstep(0.0, 0.15, vAge) * (1.0 - smoothstep(0.45, 1.0, vAge));
  gl_FragColor = vec4(vec3(0.06, 0.055, 0.05), alpha);
}
`;

/** A pool of puffs (fire or smoke) drawn as one point cloud. */
class Puffs {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly age: Float32Array;
  readonly life: Float32Array;
  readonly size: Float32Array;
  readonly grow: Float32Array;
  private readonly ageAttr: Float32Array;
  private readonly sizeAttr: Float32Array;
  private next = 0;

  constructor(
    readonly max: number,
    fragment: string,
    additive: boolean
  ) {
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.age = new Float32Array(max);
    this.life = new Float32Array(max);
    this.size = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.ageAttr = new Float32Array(max);
    this.sizeAttr = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
    g.setAttribute('aAge', new THREE.BufferAttribute(this.ageAttr, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.sizeAttr, 1));
    g.setDrawRange(0, 0);
    const m = new THREE.ShaderMaterial({
      vertexShader: PUFF_VERTEX,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      toneMapped: false,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, grow: number): number {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.size[i] = size;
    this.grow[i] = grow;
    return i;
  }

  /** Writes the live puffs to the GPU buffers. */
  flush(): void {
    const out = this.points.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = out.array as Float32Array;
    let n = 0;
    for (let i = 0; i < this.max; i++) {
      const life = this.life[i]!;
      if (!(life > 0)) continue;
      const k = this.age[i]! / life;
      arr[n * 3] = this.pos[i * 3]!;
      arr[n * 3 + 1] = this.pos[i * 3 + 1]!;
      arr[n * 3 + 2] = this.pos[i * 3 + 2]!;
      this.ageAttr[n] = k;
      this.sizeAttr[n] = this.size[i]! * (1 + k * this.grow[i]!);
      n++;
    }
    const g = this.points.geometry;
    g.setDrawRange(0, n);
    out.needsUpdate = n > 0;
    (g.getAttribute('aAge') as THREE.BufferAttribute).needsUpdate = n > 0;
    (g.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = n > 0;
    this.points.visible = n > 0;
  }

  reset(): void {
    this.life.fill(0);
    this.points.geometry.setDrawRange(0, 0);
    this.points.visible = false;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

export class FlameJet {
  readonly group = new THREE.Group();
  private readonly jet: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly fire = new Puffs(900, FIRE_FRAGMENT, true);
  private readonly smoke = new Puffs(160, SMOKE_FRAGMENT, false);
  private readonly uniforms = { uTime: { value: 0 }, uIntensity: { value: 0 } };
  private readonly obstacle = new THREE.Vector3();
  private obstacleRadius = 0;
  private fireAcc = 0;
  private smokeAcc = 0;
  private time = 0;
  private jetOn = 0;
  /** Size of the flames relative to the Serpent's (P1c-3e: the ORCA's bow flamethrower is smaller). */
  private readonly k: number;

  constructor(scale = 1) {
    this.k = scale;
    // Unit-long open cone along +Y from its base (the mouth), radii in metres
    const geo = new THREE.CylinderGeometry(6 * scale, 1.4 * scale, 1, 24, 1, true);
    geo.translate(0, 0.5, 0);
    this.jet = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        vertexShader: JET_VERTEX,
        fragmentShader: JET_FRAGMENT,
        uniforms: this.uniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      })
    );
    this.jet.frustumCulled = false;
    this.jet.visible = false;
    this.jet.renderOrder = 6;
    this.fire.points.renderOrder = 6;
    this.smoke.points.renderOrder = 5;
    this.group.add(this.jet, this.fire.points, this.smoke.points);
    this.group.name = 'SerpentFlamethrower';
  }

  /** A sphere the flames splash on and spread over (the Tower's dome). */
  setObstacle(x: number, y: number, z: number, radius: number): void {
    this.obstacle.set(x, y, z);
    this.obstacleRadius = radius;
  }

  /** Distance along the ray (origin, unit dir) to the obstacle, or Infinity. */
  private hitDistance(o: THREE.Vector3, d: THREE.Vector3): number {
    if (this.obstacleRadius <= 0) return Infinity;
    const ox = o.x - this.obstacle.x;
    const oy = o.y - this.obstacle.y;
    const oz = o.z - this.obstacle.z;
    const b = ox * d.x + oy * d.y + oz * d.z;
    const c = ox * ox + oy * oy + oz * oz - this.obstacleRadius * this.obstacleRadius;
    const disc = b * b - c;
    if (disc < 0) return Infinity;
    const t = -b - Math.sqrt(disc);
    return t > 0 ? t : Infinity;
  }

  /**
   * Breathes from `origin` along `dir` (unit) at `intensity` 0..1 for `dt` s; `reach` is how far
   * the jet carries (m).
   */
  emit(origin: THREE.Vector3, dir: THREE.Vector3, intensity: number, dt: number, reach: number): void {
    this.jetOn = intensity;
    if (intensity <= 0.02) return;
    const hit = this.hitDistance(origin, dir);
    // The dense jet: straight, cut on the dome
    const len = Math.max(4, Math.min(reach * 0.6, hit) * Math.min(1, intensity * 1.3));
    this.jet.position.copy(origin);
    this.jet.quaternion.setFromUnitVectors(_up, dir);
    this.jet.scale.set(1, len, 1);
    // Flames: shot fast along the jet, a narrow cone
    const speed = reach * 2.2;
    this.fireAcc += dt * 700 * intensity;
    while (this.fireAcc >= 1) {
      this.fireAcc -= 1;
      const v = speed * (0.8 + Math.random() * 0.3);
      const sx = (Math.random() - 0.5) * 0.14;
      const sy = (Math.random() - 0.5) * 0.14;
      const sz = (Math.random() - 0.5) * 0.14;
      const lead = Math.random() * 3;
      this.fire.spawn(
        origin.x + dir.x * lead,
        origin.y + dir.y * lead,
        origin.z + dir.z * lead,
        (dir.x + sx) * v,
        (dir.y + sy) * v,
        (dir.z + sz) * v,
        0.55 + Math.random() * 0.35,
        (1.2 + Math.random() * 1.2) * this.k,
        (7 + Math.random() * 4) * this.k
      );
    }
    // Smoke from the end of the flames, or where they burn the dome
    const end = Math.min(hit, reach * 0.9);
    this.smokeAcc += dt * 45 * intensity;
    while (this.smokeAcc >= 1) {
      this.smokeAcc -= 1;
      const k = end * (0.75 + Math.random() * 0.3);
      this.smoke.spawn(
        origin.x + dir.x * k + (Math.random() - 0.5) * 10,
        origin.y + dir.y * k + (Math.random() - 0.5) * 6,
        origin.z + dir.z * k + (Math.random() - 0.5) * 10,
        dir.x * 6 + (Math.random() - 0.5) * 4,
        7 + Math.random() * 5,
        dir.z * 6 + (Math.random() - 0.5) * 4,
        2.2 + Math.random() * 1.2,
        (7 + Math.random() * 5) * this.k,
        3.5 * this.k
      );
    }
  }

  update(dt: number): void {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uIntensity.value = this.jetOn;
    this.jet.visible = this.jetOn > 0.02;
    this.jetOn = 0;

    const f = this.fire;
    const drag = Math.exp(-1.8 * dt);
    const R = this.obstacleRadius;
    for (let i = 0; i < f.max; i++) {
      const life = f.life[i]!;
      if (!(life > 0)) continue;
      const a = (f.age[i] = f.age[i]! + dt);
      if (a >= life) {
        f.life[i] = 0;
        continue;
      }
      let vx = f.vel[i * 3]! * drag;
      let vy = f.vel[i * 3 + 1]! * drag + 11 * dt;
      let vz = f.vel[i * 3 + 2]! * drag;
      let px = f.pos[i * 3]! + vx * dt;
      let py = f.pos[i * 3 + 1]! + vy * dt;
      let pz = f.pos[i * 3 + 2]! + vz * dt;
      if (R > 0) {
        // On the dome: the flame splashes and spreads over its surface
        const dx = px - this.obstacle.x;
        const dy = py - this.obstacle.y;
        const dz = pz - this.obstacle.z;
        const d = Math.hypot(dx, dy, dz);
        if (d < R && d > 1e-3) {
          const nx = dx / d;
          const ny = dy / d;
          const nz = dz / d;
          px = this.obstacle.x + nx * R;
          py = this.obstacle.y + ny * R;
          pz = this.obstacle.z + nz * R;
          const vn = vx * nx + vy * ny + vz * nz;
          if (vn < 0) {
            vx = (vx - vn * nx) * 1.15 + nx * 3;
            vy = (vy - vn * ny) * 1.15 + ny * 3;
            vz = (vz - vn * nz) * 1.15 + nz * 3;
          }
        }
      }
      f.vel[i * 3] = vx;
      f.vel[i * 3 + 1] = vy;
      f.vel[i * 3 + 2] = vz;
      f.pos[i * 3] = px;
      f.pos[i * 3 + 1] = py;
      f.pos[i * 3 + 2] = pz;
    }
    f.flush();

    const s = this.smoke;
    const sdrag = Math.exp(-0.5 * dt);
    for (let i = 0; i < s.max; i++) {
      const life = s.life[i]!;
      if (!(life > 0)) continue;
      const a = (s.age[i] = s.age[i]! + dt);
      if (a >= life) {
        s.life[i] = 0;
        continue;
      }
      s.vel[i * 3]! *= sdrag;
      s.vel[i * 3 + 2]! *= sdrag;
      s.pos[i * 3] = s.pos[i * 3]! + s.vel[i * 3]! * dt;
      s.pos[i * 3 + 1] = s.pos[i * 3 + 1]! + s.vel[i * 3 + 1]! * dt;
      s.pos[i * 3 + 2] = s.pos[i * 3 + 2]! + s.vel[i * 3 + 2]! * dt;
    }
    s.flush();
  }

  reset(): void {
    this.fire.reset();
    this.smoke.reset();
    this.jet.visible = false;
    this.fireAcc = 0;
    this.smokeAcc = 0;
    this.jetOn = 0;
  }

  dispose(): void {
    this.fire.dispose();
    this.smoke.dispose();
    this.jet.geometry.dispose();
    this.jet.material.dispose();
    this.group.removeFromParent();
  }
}

const _up = new THREE.Vector3(0, 1, 0);
