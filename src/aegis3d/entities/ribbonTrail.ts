import * as THREE from 'three';

/**
 * World-space ribbon trail (triangle strip with alpha fade along its length): vapour trails,
 * plasma exhaust ribbons. Push a point + half-width side vector at a fixed rate; the strip
 * head follows the emitter between samples.
 */
export class RibbonTrail {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly pts: THREE.Vector3[];
  private readonly side: THREE.Vector3[];
  private count = 0;
  private timer = 0;

  constructor(
    private readonly length: number,
    color: number,
    private readonly sampleEvery = 0.03,
    intensity = 2,
  ) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(length * 6), 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(length * 2), 1));
    const idx: number[] = [];
    for (let k = 0; k < length - 1; k++) idx.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
    geo.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(color) }, uI: { value: intensity }, uOpacity: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float aAlpha; varying float vA;
        void main() { vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uI; uniform float uOpacity; varying float vA;
        void main() { gl_FragColor = vec4(uColor * uI * (0.6 + vA), vA * vA * uOpacity); }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.pts = Array.from({ length }, () => new THREE.Vector3());
    this.side = Array.from({ length }, () => new THREE.Vector3());
  }

  set opacity(v: number) {
    this.mesh.material.uniforms.uOpacity!.value = v;
  }

  reset(): void {
    this.count = 0;
  }

  /** Emitter at `p` with half-width vector `side`; `emit` false lets the ribbon shrink away. */
  update(dt: number, p: THREE.Vector3, side: THREE.Vector3, emit: boolean): void {
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = this.sampleEvery;
      if (emit) {
        for (let k = this.length - 1; k > 0; k--) {
          this.pts[k]!.copy(this.pts[k - 1]!);
          this.side[k]!.copy(this.side[k - 1]!);
        }
        this.pts[0]!.copy(p);
        this.side[0]!.copy(side);
        this.count = Math.min(this.length, this.count + 1);
      } else this.count = Math.max(0, this.count - 1);
    } else if (emit && this.count > 0) this.pts[0]!.copy(p);
    const pos = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const al = this.mesh.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    const last = Math.max(0, this.count - 1);
    for (let k = 0; k < this.length; k++) {
      const q = this.pts[Math.min(k, last)]!;
      const s = this.side[Math.min(k, last)]!;
      const f = k < this.count ? 1 - k / this.length : 0;
      pos.setXYZ(k * 2, q.x - s.x * f, q.y - s.y * f, q.z - s.z * f);
      pos.setXYZ(k * 2 + 1, q.x + s.x * f, q.y + s.y * f, q.z + s.z * f);
      al.setX(k * 2, f);
      al.setX(k * 2 + 1, f);
    }
    pos.needsUpdate = true;
    al.needsUpdate = true;
    this.mesh.visible = this.count > 1;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.removeFromParent();
  }
}
