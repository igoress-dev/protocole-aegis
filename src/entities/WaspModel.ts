import * as THREE from 'three';
import { getStealthPbrTextures } from '../core/GraphicsPipeline';

export type WaspFlightState =
  | 'ORBIT_SWOOP'
  | 'FIGURE_EIGHT'
  | 'KAMIKAZE_DIVE'
  | 'BARREL_ROLL'
  | 'FOLLOW_CURSOR';

export interface WaspUpdateOptions {
  airspeed?: number; // Multiplier 0.5..2.2 (default 1.0)
  bankAggressiveness?: number; // Multiplier 0.4..1.8 (default 1.0)
  center?: THREE.Vector3;
  orbitRadius?: number;
  cruiseAltitude?: number;
  groundY?: number;
  diveTarget?: THREE.Vector3;
  cursorTarget?: THREE.Vector3 | null;
  phaseOffset?: number;
  swarmNeighbors?: WaspModel[];
  onDetonate?: (impactPos: THREE.Vector3) => void;
}

interface RibbonHistoryPoint {
  pos: THREE.Vector3;
  side: THREE.Vector3;
}

interface SparkParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  isDebris: boolean;
}

// Reusable scratch objects (zero per-frame GC)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vSide = new THREE.Vector3();
const _colScratch = new THREE.Color();

// Cached shared geometries & procedural textures across all Wasp instances (enables 30+ Wasps at 60 FPS)
interface SharedWaspAssets {
  deltaWingGeo: THREE.BufferGeometry;
  spineGeo: THREE.BufferGeometry;
  tailFinGeo: THREE.BufferGeometry;
  pipeGeo: THREE.BufferGeometry;
  noseConeGeo: THREE.BufferGeometry;
  strutGeo: THREE.BufferGeometry;
  warheadCoreGeo: THREE.BufferGeometry;
  nozzleOuterGeo: THREE.BufferGeometry;
  nozzleInnerGeo: THREE.BufferGeometry;
  plumeOuterGeo: THREE.BufferGeometry;
  plumeInnerGeo: THREE.BufferGeometry;
  strobeGeo: THREE.BufferGeometry;
  flareTexture: THREE.CanvasTexture;
  sparkTexture: THREE.CanvasTexture;
  shockwaveGeo: THREE.BufferGeometry;
}

let cachedWaspAssets: SharedWaspAssets | null = null;

function getSharedWaspAssets(): SharedWaspAssets {
  if (cachedWaspAssets) return cachedWaspAssets;

  // 1. Razor-sharp stealth delta-wing planform (ExtrudeGeometry in XZ after rotateX(-PI/2))
  // Shape X = lateral width, Shape Y = forward (+Z after rotateX(-PI/2) maps +Y -> -Z, so flip sign)
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, -2.55); // Forward nose root (+Z)
  wingShape.lineTo(0.72, -1.65); // Forward stealth chine
  wingShape.lineTo(1.18, -0.75); // Strake kink
  wingShape.lineTo(3.45, 1.55); // Swept razor right wingtip
  wingShape.lineTo(3.15, 2.02); // Wingtip trailing notch
  wingShape.lineTo(1.42, 1.38); // Sawtooth stealth trailing edge
  wingShape.lineTo(0.86, 1.88); // Rear thruster fairing outer
  wingShape.lineTo(-0.86, 1.88);
  wingShape.lineTo(-1.42, 1.38);
  wingShape.lineTo(-3.15, 2.02);
  wingShape.lineTo(-3.45, 1.55); // Swept razor left wingtip
  wingShape.lineTo(-1.18, -0.75);
  wingShape.lineTo(-0.72, -1.65);
  wingShape.closePath();

  const deltaWingGeo = new THREE.ExtrudeGeometry(wingShape, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.09,
    bevelSize: 0.08,
    bevelSegments: 2,
  });
  deltaWingGeo.rotateX(Math.PI / 2);
  deltaWingGeo.translate(0, 0.12, 0);

  // 2. Sculpted upper stealth dorsal spine ridge
  const spineShape = new THREE.Shape();
  spineShape.moveTo(-2.1, -0.05); // Rear (-Z)
  spineShape.lineTo(-1.6, 0.56);
  spineShape.lineTo(0.7, 0.62);
  spineShape.lineTo(2.45, 0.24); // Nose cowl join (+Z)
  spineShape.lineTo(2.3, -0.18);
  spineShape.lineTo(-2.0, -0.2);
  spineShape.closePath();

  const spineGeo = new THREE.ExtrudeGeometry(spineShape, {
    depth: 0.92,
    bevelEnabled: true,
    bevelThickness: 0.22,
    bevelSize: 0.14,
    bevelSegments: 2,
  });
  spineGeo.translate(0, 0, -0.46);
  spineGeo.rotateY(-Math.PI / 2);

  // 3. Canted swept V-tail stabilizer fin
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(1.15, 0);
  finShape.lineTo(0.45, 1.18);
  finShape.lineTo(-0.18, 1.05);
  finShape.closePath();
  const tailFinGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.07,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.025,
    bevelSegments: 1,
  });
  tailFinGeo.translate(-0.55, 0, -0.035);
  tailFinGeo.rotateY(-Math.PI / 2);

  // 4. Lateral mechanical conduit piping
  const pipeGeo = new THREE.CylinderGeometry(0.065, 0.065, 2.35, 8);
  pipeGeo.rotateX(Math.PI / 2);

  // 5. Exposed explosive warhead nose cone + 4 titanium structural struts + glowing plasma core
  const noseConeGeo = new THREE.ConeGeometry(0.42, 1.28, 6);
  noseConeGeo.rotateX(Math.PI / 2);

  const strutGeo = new THREE.BoxGeometry(0.055, 0.055, 1.05);
  const warheadCoreGeo = new THREE.OctahedronGeometry(0.36, 1);

  // 6. Sculpted twin rear afterburner jet nozzles (LatheGeometry rotated to face -Z)
  const nozzleProfile = [
    new THREE.Vector2(0.28, -0.42),
    new THREE.Vector2(0.35, -0.42),
    new THREE.Vector2(0.42, -0.15),
    new THREE.Vector2(0.45, 0.32),
    new THREE.Vector2(0.38, 0.55),
  ];
  const nozzleOuterGeo = new THREE.LatheGeometry(nozzleProfile, 14);
  nozzleOuterGeo.rotateX(Math.PI / 2);

  const nozzleInnerGeo = new THREE.CylinderGeometry(0.26, 0.23, 0.4, 12, 1, true);
  nozzleInnerGeo.rotateX(Math.PI / 2);

  // 7. Dual-layer afterburner plasma flame cones (pointing toward -Z)
  const plumeOuterGeo = new THREE.ConeGeometry(0.34, 2.8, 12, 1, true);
  plumeOuterGeo.rotateX(-Math.PI / 2);
  plumeOuterGeo.translate(0, 0, -1.4);

  const plumeInnerGeo = new THREE.ConeGeometry(0.19, 1.9, 10);
  plumeInnerGeo.rotateX(-Math.PI / 2);
  plumeInnerGeo.translate(0, 0, -0.95);

  // 8. Wingtip navigation strobe bulb
  const strobeGeo = new THREE.SphereGeometry(0.095, 8, 6);

  // 9. Procedural horizontal anamorphic crimson lens flare texture for exposed warhead nose
  const flareCanvas = document.createElement('canvas');
  flareCanvas.width = 256;
  flareCanvas.height = 64;
  const fCtx = flareCanvas.getContext('2d')!;
  const hGrad = fCtx.createLinearGradient(0, 32, 256, 32);
  hGrad.addColorStop(0, 'rgba(255, 24, 64, 0)');
  hGrad.addColorStop(0.25, 'rgba(255, 30, 68, 0.35)');
  hGrad.addColorStop(0.45, 'rgba(255, 110, 120, 0.85)');
  hGrad.addColorStop(0.5, 'rgba(255, 245, 240, 1.0)');
  hGrad.addColorStop(0.55, 'rgba(255, 110, 120, 0.85)');
  hGrad.addColorStop(0.75, 'rgba(255, 30, 68, 0.35)');
  hGrad.addColorStop(1, 'rgba(255, 24, 64, 0)');
  fCtx.fillStyle = hGrad;
  fCtx.fillRect(0, 26, 256, 12);

  const rGrad = fCtx.createRadialGradient(128, 32, 2, 128, 32, 30);
  rGrad.addColorStop(0, 'rgba(255, 245, 235, 1)');
  rGrad.addColorStop(0.35, 'rgba(255, 38, 72, 0.72)');
  rGrad.addColorStop(1, 'rgba(255, 18, 48, 0)');
  fCtx.fillStyle = rGrad;
  fCtx.fillRect(0, 0, 256, 64);

  const flareTexture = new THREE.CanvasTexture(flareCanvas);
  flareTexture.colorSpace = THREE.SRGBColorSpace;

  // 10. Soft radial spark/debris sprite texture
  const spCanvas = document.createElement('canvas');
  spCanvas.width = 64;
  spCanvas.height = 64;
  const spCtx = spCanvas.getContext('2d')!;
  const spGrad = spCtx.createRadialGradient(32, 32, 2, 32, 32, 28);
  spGrad.addColorStop(0, 'rgba(255,255,255,1)');
  spGrad.addColorStop(0.38, 'rgba(255,220,160,0.65)');
  spGrad.addColorStop(1, 'rgba(255,60,20,0)');
  spCtx.fillStyle = spGrad;
  spCtx.fillRect(0, 0, 64, 64);
  const sparkTexture = new THREE.CanvasTexture(spCanvas);

  // 11. Kamikaze impact shockwave ring
  const shockwaveGeo = new THREE.RingGeometry(0.68, 1.0, 44);
  shockwaveGeo.rotateX(-Math.PI / 2);

  cachedWaspAssets = {
    deltaWingGeo,
    spineGeo,
    tailFinGeo,
    pipeGeo,
    noseConeGeo,
    strutGeo,
    warheadCoreGeo,
    nozzleOuterGeo,
    nozzleInnerGeo,
    plumeOuterGeo,
    plumeInnerGeo,
    strobeGeo,
    flareTexture,
    sparkTexture,
    shockwaveGeo,
  };
  return cachedWaspAssets;
}

/**
 * Dynamic world-space glowing orange-red plasma ribbon trail (Triangle strip built via indexed quads).
 * Streams behind a rear afterburner thruster so the Wasp is instantly readable from 200 m altitude.
 */
class PlasmaRibbonTrail {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly maxSegments: number;
  private readonly halfWidth: number;
  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;
  private readonly history: RibbonHistoryPoint[] = [];
  private headCount = 0;
  private sampleAccum = 0;

  constructor(maxSegments: number, halfWidth: number) {
    this.maxSegments = maxSegments;
    this.halfWidth = halfWidth;

    const vertCount = maxSegments * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);

    for (let i = 0; i < maxSegments; i++) {
      const t = i / (maxSegments - 1);
      const vi = i * 4;
      this.uvs[vi] = t;
      this.uvs[vi + 1] = 0;
      this.uvs[vi + 2] = t;
      this.uvs[vi + 3] = 1;
      this.history.push({
        pos: new THREE.Vector3(),
        side: new THREE.Vector3(1, 0, 0),
      });
    }

    const indices: number[] = [];
    for (let i = 0; i < maxSegments - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.positions, 3)
    );
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(indices);
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uIntensity: { value: 1.0 },
        uFlir: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uIntensity;
        uniform float uFlir;
        varying vec2 vUv;
        void main() {
          // vUv.x = 0 at hot thruster nozzle, 1 at fading tail end
          float along = clamp(vUv.x, 0.0, 1.0);
          float across = abs(vUv.y - 0.5) * 2.0; // 0 center, 1 edge
          float coreProfile = pow(max(0.0, 1.0 - across), 1.55);
          float lengthFade = pow(max(0.0, 1.0 - along), 1.65);

          vec3 headCol = vec3(1.0, 0.78, 0.32);
          vec3 midCol = vec3(1.0, 0.28, 0.05);
          vec3 tailCol = vec3(0.95, 0.05, 0.14);
          vec3 col = mix(headCol, midCol, smoothstep(0.0, 0.28, along));
          col = mix(col, tailCol, smoothstep(0.28, 0.88, along));
          col = mix(col, vec3(1.0, 0.96, 0.85), uFlir * 0.55);

          float alpha = coreProfile * lengthFade * 0.92 * uIntensity;
          gl_FragColor = vec4(col * (1.42 * uIntensity), alpha);
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  public reset(): void {
    this.headCount = 0;
    this.sampleAccum = 0;
    this.geometry.setDrawRange(0, 0);
  }

  public setFlir(isFlir: boolean): void {
    this.material.uniforms.uFlir.value = isFlir ? 1.0 : 0.0;
  }

  public pushPoint(
    worldPos: THREE.Vector3,
    worldSideDir: THREE.Vector3,
    dt: number,
    intensity: number,
    widthScale = 1.0
  ): void {
    this.material.uniforms.uIntensity.value = intensity;
    this.sampleAccum += dt;

    if (this.headCount === 0) {
      this.history[0].pos.copy(worldPos);
      this.history[0].side.copy(worldSideDir);
      this.headCount = 1;
      return;
    }

    // Shift history at ~70Hz for silk-smooth ribbon curves regardless of frame rate
    if (this.sampleAccum >= 0.014) {
      this.sampleAccum = 0;
      const limit = Math.min(this.headCount, this.maxSegments - 1);
      for (let i = limit; i >= 1; i--) {
        this.history[i].pos.copy(this.history[i - 1].pos);
        this.history[i].side.copy(this.history[i - 1].side);
      }
      if (this.headCount < this.maxSegments) {
        this.headCount++;
      }
    }

    // Always pin segment 0 right to the live nozzle tip
    this.history[0].pos.copy(worldPos);
    this.history[0].side.copy(worldSideDir);

    if (this.headCount < 2) return;

    for (let i = 0; i < this.headCount; i++) {
      const t = i / Math.max(1, this.headCount - 1);
      // Slight taper down toward tail tip
      const hw = this.halfWidth * widthScale * (1.0 - t * 0.65);
      const pt = this.history[i];
      const v0 = i * 6;
      this.positions[v0] = pt.pos.x - pt.side.x * hw;
      this.positions[v0 + 1] = pt.pos.y - pt.side.y * hw;
      this.positions[v0 + 2] = pt.pos.z - pt.side.z * hw;

      this.positions[v0 + 3] = pt.pos.x + pt.side.x * hw;
      this.positions[v0 + 4] = pt.pos.y + pt.side.y * hw;
      this.positions[v0 + 5] = pt.pos.z + pt.side.z * hw;
    }

    this.geometry.setDrawRange(0, (this.headCount - 1) * 6);
    (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate =
      true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Standalone, ultra-detailed, 60 FPS PBR Kamikaze Attack Drone "WASP" (45 PV).
 * Features razor-sharp beveled delta-wing stealth fuselage, exposed glowing crimson unstable
 * warhead nose with anamorphic flare, blinking wingtip strobes, twin rear afterburners,
 * dual world-space plasma ribbon trails, and 6-DoF aerodynamic flight & kamikaze dive-bomb physics.
 */
export class WaspModel {
  public readonly group = new THREE.Group();
  public readonly bodyGroup = new THREE.Group();
  public readonly fxWorldGroup = new THREE.Group();
  public readonly weakPointMesh: THREE.Mesh;

  // Dynamic visuals
  private readonly hullMat: THREE.MeshPhysicalMaterial;
  private readonly darkMetalMat: THREE.MeshStandardMaterial;
  private readonly warheadMat: THREE.MeshStandardMaterial;
  private readonly strobeLeftMat: THREE.MeshBasicMaterial;
  private readonly strobeRightMat: THREE.MeshBasicMaterial;
  private readonly warheadFlare: THREE.Sprite;
  private readonly plumeOuterMeshes: THREE.Mesh[] = [];
  private readonly plumeInnerMeshes: THREE.Mesh[] = [];
  private readonly plumeUniforms = { uTime: { value: 0 }, uThrottle: { value: 1.0 } };
  private readonly thrusterLight: THREE.PointLight | null = null;
  private readonly trails: [PlasmaRibbonTrail, PlasmaRibbonTrail] | null = null;

  // Targeting laser & Kamikaze detonation VFX (parented in fxWorldGroup)
  private readonly targetingLaser: THREE.Line;
  private readonly targetingLaserMat: THREE.LineBasicMaterial;
  private readonly detonationRing: THREE.Mesh;
  private readonly detonationRingMat: THREE.MeshBasicMaterial;
  private readonly detonationFlash: THREE.Mesh;
  private readonly detonationFlashMat: THREE.MeshBasicMaterial;

  // Ember sparks & kamikaze explosion debris pool
  private readonly sparkPoints: THREE.Points | null = null;
  private readonly sparkPositions: Float32Array;
  private readonly sparkColors: Float32Array;
  private readonly sparks: SparkParticle[] = [];
  private readonly maxSparks: number;

  // 6-DoF aerodynamic flight kinematics
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3(0, 0, 20);
  public yaw = 0;
  public pitch = 0;
  public roll = 0;

  private readonly scaleFactor: number;
  private elapsed = 0;
  private patrolPhase = 0;
  private lastState: WaspFlightState = 'ORBIT_SWOOP';
  private barrelRollTimer = -1;
  private hitFlashTimer = 0;
  private isFlir = false;

  // KAMIKAZE_DIVE sub-state
  private divePhase: 'climb' | 'lock' | 'dive' | 'detonated' = 'climb';
  private diveTimer = 0;
  private detonationTimer = 0;
  private readonly detonationPos = new THREE.Vector3();

  constructor(options?: {
    scale?: number;
    enablePointLight?: boolean;
    enableRibbonTrails?: boolean;
    trailSegments?: number;
    enableSparks?: boolean;
  }) {
    this.scaleFactor = options?.scale ?? 1.0;
    const enableLight = options?.enablePointLight ?? true;
    const enableTrails = options?.enableRibbonTrails ?? true;
    const trailSegments = options?.trailSegments ?? 26;
    const enableSparks = options?.enableSparks ?? true;
    this.maxSparks = enableSparks ? 90 : 0;

    this.group.name = 'OBSIDIAN_Wasp_Kamikaze';
    this.group.add(this.bodyGroup);
    this.bodyGroup.scale.setScalar(this.scaleFactor);

    const assets = getSharedWaspAssets();
    const pbr = getStealthPbrTextures(8);

    // Matte obsidian-black stealth metal (#15181E base via PBR map, roughness 0.35, metalness 0.78)
    this.hullMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2ecfa,
      map: pbr.map,
      normalMap: pbr.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: pbr.roughnessMap,
      metalnessMap: pbr.metalnessMap,
      roughness: 0.35,
      metalness: 0.78,
      clearcoat: 0.38,
      clearcoatRoughness: 0.22,
      envMapIntensity: 1.75,
    });

    this.darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x202836,
      normalMap: pbr.normalMap,
      roughness: 0.44,
      metalness: 0.82,
      envMapIntensity: 1.4,
    });

    // Exposed unstable crimson explosive warhead core (#FF1E42, emissiveIntensity 4.0)
    this.warheadMat = new THREE.MeshStandardMaterial({
      color: 0xff2848,
      emissive: 0xff1e42,
      emissiveIntensity: 4.0,
      roughness: 0.14,
      metalness: 0.12,
    });

    // ================= 1. RAZOR STEALTH DELTA-WING FUSELAGE (+Z = nose, -Z = rear) =================
    const wings = new THREE.Mesh(assets.deltaWingGeo, this.hullMat);
    wings.castShadow = true;
    wings.receiveShadow = true;
    this.bodyGroup.add(wings);

    const spine = new THREE.Mesh(assets.spineGeo, this.hullMat);
    spine.castShadow = true;
    this.bodyGroup.add(spine);

    // Subtle glowing crimson tactical spine accent strip
    const spineLed = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.05, 2.35),
      this.warheadMat
    );
    spineLed.position.set(0, 0.65, -0.35);
    this.bodyGroup.add(spineLed);

    // Twin canted V-tail stabilizer fins + recessed lateral mechanical piping
    for (const side of [-1, 1]) {
      const fin = new THREE.Mesh(assets.tailFinGeo, this.hullMat);
      fin.position.set(side * 0.92, 0.18, -1.48);
      fin.rotation.z = side * -0.44;
      this.bodyGroup.add(fin);

      // Recessed lateral mechanical conduit piping flanking fuselage
      const pipe = new THREE.Mesh(assets.pipeGeo, this.darkMetalMat);
      pipe.position.set(side * 0.78, 0.12, -0.2);
      this.bodyGroup.add(pipe);

      // Lateral armored air-intake scoop
      const scoop = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.24, 0.95),
        this.darkMetalMat
      );
      scoop.position.set(side * 0.86, 0.22, 0.82);
      scoop.rotation.y = side * -0.14;
      this.bodyGroup.add(scoop);
    }

    // Blinking crimson navigation strobe lights on both razor wingtips
    this.strobeLeftMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 0.16, 0.3),
    });
    this.strobeRightMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 0.16, 0.3),
    });

    const leftStrobe = new THREE.Mesh(assets.strobeGeo, this.strobeLeftMat);
    leftStrobe.position.set(-3.42, 0.08, -1.55);
    this.bodyGroup.add(leftStrobe);

    const rightStrobe = new THREE.Mesh(assets.strobeGeo, this.strobeRightMat);
    rightStrobe.position.set(3.42, 0.08, -1.55);
    this.bodyGroup.add(rightStrobe);

    // ================= 2. EXPOSED EXPLOSIVE WARHEAD NOSE (LUMINOUS WEAK POINT) =================
    // Sharp metallic nose cone held ahead of the fuselage by 4 slim titanium struts
    const noseCone = new THREE.Mesh(assets.noseConeGeo, this.darkMetalMat);
    noseCone.position.set(0, 0.06, 3.68);
    this.bodyGroup.add(noseCone);

    const strutAngles = [
      Math.PI * 0.25,
      Math.PI * 0.75,
      Math.PI * 1.25,
      Math.PI * 1.75,
    ];
    for (const ang of strutAngles) {
      const strut = new THREE.Mesh(assets.strutGeo, this.darkMetalMat);
      strut.position.set(
        Math.cos(ang) * 0.34,
        0.08 + Math.sin(ang) * 0.26,
        2.78
      );
      strut.rotation.z = ang;
      this.bodyGroup.add(strut);
    }

    // Glowing unstable crimson plasma warhead core (also serves as the Wasp's targetable weak point!)
    this.weakPointMesh = new THREE.Mesh(assets.warheadCoreGeo, this.warheadMat);
    this.weakPointMesh.scale.set(0.95, 0.85, 1.35);
    this.weakPointMesh.position.set(0, 0.08, 2.75);
    this.bodyGroup.add(this.weakPointMesh);

    // Horizontal anamorphic crimson lens flare sprite around exposed warhead core
    const flareMat = new THREE.SpriteMaterial({
      map: assets.flareTexture,
      color: 0xff3055,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.warheadFlare = new THREE.Sprite(flareMat);
    this.warheadFlare.position.set(0, 0.08, 2.86);
    this.warheadFlare.scale.set(4.2, 0.96, 1);
    this.bodyGroup.add(this.warheadFlare);

    // ================= 3. TWIN REAR AFTERBURNER THRUSTERS =================
    const createPlumeShader = (isInner: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.plumeUniforms.uTime,
          uThrottle: this.plumeUniforms.uThrottle,
          uIsInner: { value: isInner ? 1.0 : 0.0 },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vUv = uv;
            vNormal = normalize(normalMatrix * normal);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mvPos.xyz;
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uThrottle;
          uniform float uIsInner;
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            float along = clamp(vUv.y, 0.0, 1.0);
            float ndotv = abs(dot(normalize(vNormal), normalize(vViewPos)));
            float softEdge = pow(ndotv, 1.2);
            float flicker = 0.82 + 0.18 * sin(uTime * 58.0 - along * 26.0 + vUv.x * 12.56);
            float longitudinal = smoothstep(0.0, 0.52, along) * smoothstep(1.0, 0.82, along);
            float alpha = softEdge * longitudinal * flicker * (uIsInner > 0.5 ? 0.96 : 0.78);

            vec3 tailCol = vec3(1.0, 0.16, 0.04);
            vec3 midCol = vec3(1.0, 0.52, 0.12);
            vec3 coreCol = vec3(1.0, 0.96, 0.84);
            vec3 col = mix(tailCol, midCol, smoothstep(0.05, 0.55, along));
            col = mix(col, coreCol, smoothstep(0.46, 0.94, along) * (0.65 + 0.35 * uIsInner));

            gl_FragColor = vec4(col * (1.45 + uThrottle * 0.45 + uIsInner * 0.5), alpha);
          }
        `,
      });

    const plumeOuterMat = createPlumeShader(false);
    const plumeInnerMat = createPlumeShader(true);

    const innerNozzleGlowMat = new THREE.MeshStandardMaterial({
      color: 0x3b1008,
      emissive: 0xff5a16,
      emissiveIntensity: 3.4,
      roughness: 0.25,
      side: THREE.DoubleSide,
    });

    for (const side of [-1, 1]) {
      const nx = side * 0.52;
      const nz = -2.05;

      const outerNozzle = new THREE.Mesh(assets.nozzleOuterGeo, this.darkMetalMat);
      outerNozzle.position.set(nx, 0.08, nz);
      this.bodyGroup.add(outerNozzle);

      const innerNozzle = new THREE.Mesh(assets.nozzleInnerGeo, innerNozzleGlowMat);
      innerNozzle.position.set(nx, 0.08, nz - 0.1);
      this.bodyGroup.add(innerNozzle);

      const outerPlume = new THREE.Mesh(assets.plumeOuterGeo, plumeOuterMat);
      outerPlume.position.set(nx, 0.08, nz - 0.32);
      this.bodyGroup.add(outerPlume);
      this.plumeOuterMeshes.push(outerPlume);

      const innerPlume = new THREE.Mesh(assets.plumeInnerGeo, plumeInnerMat);
      innerPlume.position.set(nx, 0.08, nz - 0.28);
      this.bodyGroup.add(innerPlume);
      this.plumeInnerMeshes.push(innerPlume);
    }

    if (enableLight) {
      this.thrusterLight = new THREE.PointLight(0xff5216, 26, 28, 1.55);
      this.thrusterLight.position.set(0, 0.1, -3.4);
      this.bodyGroup.add(this.thrusterLight);
    }

    // ================= 4. DYNAMIC DUAL WORLD-SPACE PLASMA RIBBON TRAILS =================
    if (enableTrails) {
      const leftTrail = new PlasmaRibbonTrail(trailSegments, 0.42 * this.scaleFactor);
      const rightTrail = new PlasmaRibbonTrail(trailSegments, 0.42 * this.scaleFactor);
      this.trails = [leftTrail, rightTrail];
      this.fxWorldGroup.add(leftTrail.mesh);
      this.fxWorldGroup.add(rightTrail.mesh);
    }

    // ================= 5. TARGETING LASER & KAMIKAZE DETONATION VFX =================
    const laserGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(0, -1, 0),
    ]);
    this.targetingLaserMat = new THREE.LineBasicMaterial({
      color: 0xff1e42,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    });
    this.targetingLaser = new THREE.Line(laserGeo, this.targetingLaserMat);
    this.targetingLaser.visible = false;
    this.targetingLaser.frustumCulled = false;
    this.fxWorldGroup.add(this.targetingLaser);

    this.detonationRingMat = new THREE.MeshBasicMaterial({
      color: 0xff3b1f,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.detonationRing = new THREE.Mesh(
      assets.shockwaveGeo,
      this.detonationRingMat
    );
    this.detonationRing.visible = false;
    this.fxWorldGroup.add(this.detonationRing);

    this.detonationFlashMat = new THREE.MeshBasicMaterial({
      color: 0xffb85c,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.detonationFlash = new THREE.Mesh(
      new THREE.SphereGeometry(1, 14, 12),
      this.detonationFlashMat
    );
    this.detonationFlash.visible = false;
    this.fxWorldGroup.add(this.detonationFlash);

    // ================= 6. TRAILING EMBER SPARKS & IMPACT DEBRIS POOL =================
    this.sparkPositions = new Float32Array(Math.max(1, this.maxSparks) * 3);
    this.sparkColors = new Float32Array(Math.max(1, this.maxSparks) * 3);
    if (this.maxSparks > 0) {
      const spGeo = new THREE.BufferGeometry();
      spGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(this.sparkPositions, 3)
      );
      spGeo.setAttribute(
        'color',
        new THREE.BufferAttribute(this.sparkColors, 3)
      );
      spGeo.setDrawRange(0, 0);

      const spMat = new THREE.PointsMaterial({
        size: 0.46 * this.scaleFactor,
        map: assets.sparkTexture,
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
      });
      this.sparkPoints = new THREE.Points(spGeo, spMat);
      this.sparkPoints.frustumCulled = false;
      this.fxWorldGroup.add(this.sparkPoints);

      for (let i = 0; i < this.maxSparks; i++) {
        this.sparks.push({
          active: false,
          x: 0,
          y: 0,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          life: 0,
          maxLife: 1,
          isDebris: false,
        });
      }
    }
  }

  public setFlirMode(isFlir: boolean): void {
    if (this.isFlir === isFlir) return;
    this.isFlir = isFlir;
    if (this.trails) {
      this.trails[0].setFlir(isFlir);
      this.trails[1].setFlir(isFlir);
    }
    if (isFlir) {
      this.hullMat.emissive.setHex(0xff8e24);
      this.hullMat.emissiveIntensity = 1.45;
      this.darkMetalMat.emissive.setHex(0xff6b14);
      this.darkMetalMat.emissiveIntensity = 1.1;
      this.warheadMat.emissive.setHex(0xffffff);
    } else {
      this.hullMat.emissive.setHex(0x000000);
      this.hullMat.emissiveIntensity = 0;
      this.darkMetalMat.emissive.setHex(0x000000);
      this.darkMetalMat.emissiveIntensity = 0;
      this.warheadMat.emissive.setHex(0xff1e42);
    }
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.08;
  }

  public triggerBarrelRoll(): void {
    this.barrelRollTimer = 0;
  }

  public startKamikazeDive(): void {
    this.divePhase = 'lock';
    this.diveTimer = 0;
    this.bodyGroup.visible = true;
    this.targetingLaser.visible = false;
  }

  public resetTrails(): void {
    if (this.trails) {
      this.trails[0].reset();
      this.trails[1].reset();
    }
    for (const sp of this.sparks) sp.active = false;
    this.sparkPoints?.geometry.setDrawRange(0, 0);
  }

  public getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.weakPointMesh.getWorldPosition(out);
  }

  /**
   * Direct external pose synchronization for seamless 60 FPS integration inside Protocole AEGIS
   * (drives twin afterburners, dual plasma ribbon trails, blinking wingtip strobes, and pulsing warhead nose).
   */
  public syncExternalPose(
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
    urgency = 0.35
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.0001, dt));
    this.elapsed += safeDt;
    this.position.set(x, y, z);
    this.velocity.set(vx, vy, vz);
    this.yaw = yaw;
    this.pitch = pitch;
    this.roll = roll;

    this.bodyGroup.visible = true;
    this.targetingLaser.visible = false;
    this.group.position.copy(this.position);
    this.bodyGroup.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');

    const speed = Math.hypot(vx, vy, vz);
    const speedRatio = THREE.MathUtils.clamp(speed / 30, 0.55, 2.1);
    this.animateVisualEffects(safeDt, speedRatio, urgency, true);
  }

  /**
   * Advances 6-DoF aerodynamic flight interpolation, automatic 55° turn banking,
   * dual ribbon trails, exposed warhead pulse, and all 5 interactive flight states.
   */
  public update(
    dt: number,
    state: WaspFlightState,
    options: WaspUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.0001, dt));
    this.elapsed += safeDt;

    const airspeed = options.airspeed ?? 1.0;
    const bankAgg = options.bankAggressiveness ?? 1.0;
    const center = options.center ?? _vD.set(0, 0, 0);
    const orbitRadius = options.orbitRadius ?? 28;
    const cruiseAlt = options.cruiseAltitude ?? 22;
    const groundY = options.groundY ?? 0;
    const phaseOffset = options.phaseOffset ?? 0;
    const diveTarget =
      options.diveTarget ?? _vC.set(center.x, groundY + 0.3, center.z);

    if (state !== this.lastState) {
      if (state === 'BARREL_ROLL') {
        this.triggerBarrelRoll();
      } else if (state === 'KAMIKAZE_DIVE') {
        this.startKamikazeDive();
      } else {
        this.bodyGroup.visible = true;
        this.targetingLaser.visible = false;
      }
      this.lastState = state;
    }

    // Update active kamikaze shockwave/flash decay even if state switches
    this.updateDetonationVfx(safeDt);

    let desiredPos = _vA.set(center.x, cruiseAlt, center.z);
    let desiredSpeed = 28 * airspeed;
    let urgency = 0.25;
    let showLaser = false;

    // ================= 1. STATE-DRIVEN 6-DOF FLIGHT TARGETING =================
    if (state === 'ORBIT_SWOOP' || state === 'BARREL_ROLL') {
      this.patrolPhase += safeDt * 0.95 * airspeed;
      const a = this.patrolPhase + phaseOffset;
      desiredPos.set(
        center.x + Math.cos(a) * orbitRadius,
        cruiseAlt + Math.sin(a * 2.0) * 4.5,
        center.z + Math.sin(a) * orbitRadius
      );
      desiredSpeed = 30 * airspeed;
      if (state === 'BARREL_ROLL' && this.barrelRollTimer < 0) {
        this.barrelRollTimer = 0;
      }
    } else if (state === 'FIGURE_EIGHT') {
      this.patrolPhase += safeDt * 0.82 * airspeed;
      const t = this.patrolPhase + phaseOffset;
      const sx = Math.sin(t) * (orbitRadius * 1.18);
      const sz = Math.sin(t * 2.0) * (orbitRadius * 0.65);
      // Swoop dramatically low through canyons and climb high on turns
      const sy = Math.max(
        groundY + 7.5,
        cruiseAlt + Math.cos(t * 2.0) * 9.5
      );
      desiredPos.set(center.x + sx, sy, center.z + sz);
      desiredSpeed = 33 * airspeed;
      urgency = 0.45;
    } else if (state === 'FOLLOW_CURSOR') {
      const target = options.cursorTarget ?? center;
      desiredPos.set(
        target.x,
        Math.max(groundY + 8.5, target.y),
        target.z
      );
      const dist = this.position.distanceTo(desiredPos);
      desiredSpeed = THREE.MathUtils.clamp(18 + dist * 0.72, 20, 48) * airspeed;
      urgency = THREE.MathUtils.clamp(1 - dist / 40, 0.2, 0.85);
    } else if (state === 'KAMIKAZE_DIVE') {
      this.diveTimer += safeDt;

      if (this.divePhase === 'climb') {
        // High-altitude setup loop before locking on
        this.patrolPhase += safeDt * 1.1 * airspeed;
        const a = this.patrolPhase + phaseOffset;
        desiredPos.set(
          diveTarget.x + Math.cos(a) * (orbitRadius * 0.88),
          cruiseAlt + 16,
          diveTarget.z + Math.sin(a) * (orbitRadius * 0.88)
        );
        desiredSpeed = 32 * airspeed;
        urgency = 0.55;
        if (this.diveTimer >= 1.25) {
          this.divePhase = 'lock';
          this.diveTimer = 0;
        }
      } else if (this.divePhase === 'lock') {
        // Brief red targeting laser lock-on before steep dive
        this.patrolPhase += safeDt * 0.75 * airspeed;
        const a = this.patrolPhase + phaseOffset;
        desiredPos.set(
          diveTarget.x + Math.cos(a) * (orbitRadius * 0.72),
          cruiseAlt + 14,
          diveTarget.z + Math.sin(a) * (orbitRadius * 0.72)
        );
        desiredSpeed = 28 * airspeed;
        urgency = 0.85;
        showLaser = true;
        if (this.diveTimer >= 0.75) {
          this.divePhase = 'dive';
          this.diveTimer = 0;
        }
      } else if (this.divePhase === 'dive') {
        // Full-afterburner aggressive kamikaze dive straight into target beacon!
        desiredPos.copy(diveTarget);
        desiredSpeed = 62 * airspeed;
        urgency = 1.0;
        showLaser = true;

        const distToImpact = this.position.distanceTo(diveTarget);
        if (distToImpact < 2.8 || this.position.y <= groundY + 1.1) {
          this.triggerKamikazeDetonation(diveTarget, options.onDetonate);
          this.divePhase = 'detonated';
          this.diveTimer = 0;
        }
      } else {
        // Detonated -> brief explosion hang, then clean respawn at high altitude
        this.bodyGroup.visible = false;
        this.targetingLaser.visible = false;
        this.updateSparks(safeDt, groundY);
        if (this.diveTimer >= 1.45) {
          const respawnAng = this.patrolPhase + phaseOffset + Math.PI * 0.65;
          this.position.set(
            diveTarget.x + Math.cos(respawnAng) * (orbitRadius * 1.1),
            cruiseAlt + 17,
            diveTarget.z + Math.sin(respawnAng) * (orbitRadius * 1.1)
          );
          const toCenter = _vB.subVectors(diveTarget, this.position).normalize();
          this.velocity.copy(toCenter).multiplyScalar(28 * airspeed);
          this.yaw = Math.atan2(this.velocity.x, this.velocity.z);
          this.pitch = 0;
          this.roll = 0;
          this.resetTrails();
          this.bodyGroup.visible = true;
          this.divePhase = 'lock';
          this.diveTimer = 0;
        }
        return;
      }
    }

    // ================= 2. BOIDS-LIKE SWARM COHESION / SEPARATION (FOR ×30 STRESS TEST) =================
    _vB.subVectors(desiredPos, this.position);
    const distGoal = _vB.length();
    if (distGoal > 0.01) _vB.multiplyScalar(1 / distGoal);

    if (options.swarmNeighbors && options.swarmNeighbors.length > 1) {
      let sepX = 0;
      let sepY = 0;
      let sepZ = 0;
      let alignX = 0;
      let alignY = 0;
      let alignZ = 0;
      let count = 0;

      for (const other of options.swarmNeighbors) {
        if (other === this || !other.bodyGroup.visible) continue;
        const dx = this.position.x - other.position.x;
        const dy = this.position.y - other.position.y;
        const dz = this.position.z - other.position.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq > 0.01 && dSq < 110) {
          const d = Math.sqrt(dSq);
          if (d < 6.8) {
            const push = (6.8 - d) / 6.8;
            sepX += (dx / d) * push * 1.65;
            sepY += (dy / d) * push * 1.25;
            sepZ += (dz / d) * push * 1.65;
          }
          alignX += other.velocity.x;
          alignY += other.velocity.y;
          alignZ += other.velocity.z;
          count++;
        }
      }

      if (count > 0) {
        alignX /= count;
        alignY /= count;
        alignZ /= count;
        const aLen = Math.hypot(alignX, alignY, alignZ) || 1;
        _vB.x += sepX + (alignX / aLen) * 0.25;
        _vB.y += sepY + (alignY / aLen) * 0.15;
        _vB.z += sepZ + (alignZ / aLen) * 0.25;
        _vB.normalize();
      }
    }

    // ================= 3. 6-DOF AERODYNAMIC VELOCITY STEERING & 55° AUTO-BANKING =================
    const desiredVelX = _vB.x * desiredSpeed;
    const desiredVelY = _vB.y * desiredSpeed;
    const desiredVelZ = _vB.z * desiredSpeed;

    const steerLambda = state === 'KAMIKAZE_DIVE' && this.divePhase === 'dive' ? 6.8 : 3.4;
    const alpha = 1 - Math.exp(-steerLambda * safeDt);
    this.velocity.x += (desiredVelX - this.velocity.x) * alpha;
    this.velocity.y += (desiredVelY - this.velocity.y) * alpha;
    this.velocity.z += (desiredVelZ - this.velocity.z) * alpha;

    this.position.addScaledVector(this.velocity, safeDt);
    if (this.position.y < groundY + 1.2 && state !== 'KAMIKAZE_DIVE') {
      this.position.y = groundY + 1.2;
      if (this.velocity.y < 0) this.velocity.y *= -0.35;
    }

    const horizSpd = Math.hypot(this.velocity.x, this.velocity.z);
    const totalSpd = Math.hypot(horizSpd, this.velocity.y);
    const prevYaw = this.yaw;

    if (horizSpd > 0.5) {
      const targetYaw = Math.atan2(this.velocity.x, this.velocity.z);
      let dYaw = targetYaw - this.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      this.yaw += dYaw * (1 - Math.exp(-8.5 * safeDt));
    }

    // Smooth aerodynamic pitch aligned to climb/dive angle (Three.js +X rotation pitches nose DOWN)
    const targetPitch = THREE.MathUtils.clamp(
      -Math.atan2(this.velocity.y, Math.max(1, horizSpd)),
      -1.15,
      1.15
    );
    this.pitch += (targetPitch - this.pitch) * (1 - Math.exp(-7.5 * safeDt));

    // Automatic banking roll up to 55° (0.96 rad) proportional to yaw turn rate
    let yawDelta = this.yaw - prevYaw;
    while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
    while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
    const yawRate = yawDelta / safeDt;
    const maxBank = (55 * Math.PI) / 180; // 55° aerodynamic bank limit
    const baseRoll = THREE.MathUtils.clamp(
      -yawRate * 0.58 * bankAgg,
      -maxBank,
      maxBank
    );

    // Evasive 360° Barrel Roll overlay
    let barrelOffset = 0;
    if (this.barrelRollTimer >= 0) {
      this.barrelRollTimer += safeDt;
      const rollDuration = 0.78;
      const p = Math.min(1, this.barrelRollTimer / rollDuration);
      // Smooth ease-in-out 360° roll
      const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      barrelOffset = eased * Math.PI * 2;
      if (p >= 1) {
        this.barrelRollTimer = state === 'BARREL_ROLL' ? -0.45 : -1;
      }
    } else if (state === 'BARREL_ROLL') {
      // Repeat evasive barrel roll periodically while in BARREL_ROLL showcase state
      this.barrelRollTimer += safeDt;
      if (this.barrelRollTimer >= 0) this.barrelRollTimer = 0;
    }

    this.roll += (baseRoll - this.roll) * (1 - Math.exp(-7.0 * safeDt));

    // Subtle high-speed airflow micro-vibration
    const speedRatio = THREE.MathUtils.clamp(totalSpd / 28, 0.55, 2.25);
    const vibAmp = 0.014 * speedRatio;
    const vibPitch = Math.sin(this.elapsed * 46 + phaseOffset) * vibAmp;
    const vibRoll = Math.cos(this.elapsed * 53 + phaseOffset) * vibAmp * 1.4;

    this.group.position.copy(this.position);
    this.bodyGroup.rotation.set(
      this.pitch + vibPitch,
      this.yaw,
      this.roll + barrelOffset + vibRoll,
      'YXZ'
    );

    // Update targeting laser during KAMIKAZE_DIVE lock/dive
    if (showLaser && this.bodyGroup.visible) {
      this.group.updateMatrixWorld(true);
      this.weakPointMesh.getWorldPosition(_vA);
      const posAttr = this.targetingLaser.geometry.getAttribute(
        'position'
      ) as THREE.BufferAttribute;
      posAttr.setXYZ(0, _vA.x, _vA.y, _vA.z);
      posAttr.setXYZ(1, diveTarget.x, diveTarget.y, diveTarget.z);
      posAttr.needsUpdate = true;
      this.targetingLaser.visible = true;
      this.targetingLaserMat.opacity = 0.55 + Math.sin(this.elapsed * 32) * 0.35;
    } else {
      this.targetingLaser.visible = false;
    }

    // ================= 4. VISUAL FX (WARHEAD PULSE, STROBES, AFTERBURNERS, TRAILS, SPARKS) =================
    this.animateVisualEffects(safeDt, speedRatio, urgency, true);
    this.updateSparks(safeDt, groundY);
  }

  private animateVisualEffects(
    dt: number,
    speedRatio: number,
    urgency: number,
    emitTrails: boolean
  ): void {
    this.plumeUniforms.uTime.value = this.elapsed;
    this.plumeUniforms.uThrottle.value = speedRatio;

    // 1. Exposed warhead nose pulse + anamorphic lens flare intensifies with speed & dive urgency
    const pulseFreq = 6.5 + urgency * 24.0;
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * pulseFreq);
    this.warheadMat.emissiveIntensity =
      (3.0 + urgency * 2.4) * (0.78 + pulse * 0.48);

    const flareScale = (0.85 + urgency * 0.85) * (0.85 + pulse * 0.35);
    this.warheadFlare.scale.set(3.2 * flareScale, 0.82 * flareScale, 1);
    (this.warheadFlare.material as THREE.SpriteMaterial).opacity =
      0.58 + urgency * 0.36;

    // 2. Blinking crimson navigation strobe lights on both wingtips (alternating double-flash)
    const strobeCycle = (this.elapsed * 2.6) % 1.0;
    const leftFlash = strobeCycle < 0.1 || (strobeCycle > 0.18 && strobeCycle < 0.26);
    const rightFlash =
      (strobeCycle > 0.5 && strobeCycle < 0.6) ||
      (strobeCycle > 0.68 && strobeCycle < 0.76);
    this.strobeLeftMat.color.setRGB(
      leftFlash ? 2.8 : 0.25,
      leftFlash ? 0.14 : 0.02,
      leftFlash ? 0.28 : 0.04
    );
    this.strobeRightMat.color.setRGB(
      rightFlash ? 2.8 : 0.25,
      rightFlash ? 0.14 : 0.02,
      rightFlash ? 0.28 : 0.04
    );

    // 3. Twin afterburner flame scaling coupled to current airspeed
    for (let i = 0; i < 2; i++) {
      const flicker = 0.88 + Math.sin(this.elapsed * 55 + i * 2.3) * 0.14;
      const lenScale = THREE.MathUtils.clamp(speedRatio * 0.92, 0.65, 1.95) * flicker;
      this.plumeOuterMeshes[i].scale.set(1.0, 1.0, lenScale);
      this.plumeInnerMeshes[i].scale.set(1.0, 1.0, lenScale * 0.94);
    }

    if (this.thrusterLight) {
      this.thrusterLight.intensity = 18 + speedRatio * 14 + urgency * 10;
    }

    // Hit flash feedback
    this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    if (!this.isFlir) {
      this.hullMat.emissive.setHex(this.hitFlashTimer > 0 ? 0xffffff : 0x000000);
      this.hullMat.emissiveIntensity = this.hitFlashTimer > 0 ? 0.9 : 0;
    }

    // 4. Stream dual world-space glowing orange-red plasma ribbon trails behind both thrusters
    if (emitTrails && this.trails && this.bodyGroup.visible) {
      this.group.updateMatrixWorld(true);
      // Extract local wing-right axis in world space so ribbon stays nicely aligned with banked wings
      _vSide
        .set(1, 0, 0)
        .transformDirection(this.bodyGroup.matrixWorld)
        .normalize();

      const trailIntensity = THREE.MathUtils.clamp(
        0.65 + speedRatio * 0.42 + urgency * 0.35,
        0.6,
        1.55
      );
      const widthScale = 0.88 + urgency * 0.35;

      for (let i = 0; i < 2; i++) {
        const sideSign = i === 0 ? -1 : 1;
        _vA
          .set(sideSign * 0.52, 0.08, -2.55)
          .applyMatrix4(this.bodyGroup.matrixWorld);
        this.trails[i].pushPoint(_vA, _vSide, dt, trailIntensity, widthScale);

        // Emit trailing hot afterburner ember sparks
        if (this.maxSparks > 0 && Math.random() < dt * 26 * speedRatio) {
          this.spawnSpark(
            _vA.x + (Math.random() - 0.5) * 0.25,
            _vA.y + (Math.random() - 0.5) * 0.25,
            _vA.z + (Math.random() - 0.5) * 0.25,
            -this.velocity.x * 0.22 + (Math.random() - 0.5) * 3.5,
            -this.velocity.y * 0.22 + (Math.random() - 0.5) * 3.5,
            -this.velocity.z * 0.22 + (Math.random() - 0.5) * 3.5,
            0.38 + Math.random() * 0.28,
            false
          );
        }
      }
    }
  }

  private triggerKamikazeDetonation(
    impactPos: THREE.Vector3,
    onDetonate?: (pos: THREE.Vector3) => void
  ): void {
    this.detonationPos.copy(impactPos);
    this.detonationTimer = 0.85;
    this.detonationRing.position.set(impactPos.x, impactPos.y + 0.35, impactPos.z);
    this.detonationRing.scale.setScalar(1);
    this.detonationRing.visible = true;

    this.detonationFlash.position.set(impactPos.x, impactPos.y + 1.2, impactPos.z);
    this.detonationFlash.scale.setScalar(1.4);
    this.detonationFlash.visible = true;

    // Fiery crimson-orange radial explosion debris burst
    for (let i = 0; i < Math.min(48, this.maxSparks); i++) {
      const ang = Math.random() * Math.PI * 2;
      const elev = Math.random() * 0.85;
      const spd = 12 + Math.random() * 28;
      this.spawnSpark(
        impactPos.x,
        impactPos.y + 0.8,
        impactPos.z,
        Math.cos(ang) * Math.cos(elev) * spd,
        Math.sin(elev) * spd + 6,
        Math.sin(ang) * Math.cos(elev) * spd,
        0.55 + Math.random() * 0.55,
        true
      );
    }

    onDetonate?.(impactPos.clone());
  }

  private updateDetonationVfx(dt: number): void {
    if (this.detonationTimer <= 0) {
      this.detonationRing.visible = false;
      this.detonationFlash.visible = false;
      return;
    }
    this.detonationTimer = Math.max(0, this.detonationTimer - dt);
    const p = 1 - this.detonationTimer / 0.85;
    const radius = (1.5 + p * 24) * this.scaleFactor;
    this.detonationRing.scale.setScalar(radius);
    this.detonationRingMat.opacity = Math.max(0, (1 - p) * 0.92);

    const flashP = Math.min(1, p * 2.4);
    this.detonationFlash.scale.setScalar((1.6 + flashP * 7.5) * this.scaleFactor);
    this.detonationFlashMat.opacity = Math.max(0, (1 - flashP) * 0.95);
  }

  private spawnSpark(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxLife: number,
    isDebris: boolean
  ): void {
    const sp = this.sparks.find((s) => !s.active);
    if (!sp) return;
    sp.active = true;
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.vx = vx;
    sp.vy = vy;
    sp.vz = vz;
    sp.life = 0;
    sp.maxLife = maxLife;
    sp.isDebris = isDebris;
  }

  private updateSparks(dt: number, groundY: number): void {
    if (!this.sparkPoints) return;
    let count = 0;
    for (const sp of this.sparks) {
      if (!sp.active) continue;
      sp.life += dt;
      if (sp.life >= sp.maxLife) {
        sp.active = false;
        continue;
      }
      if (sp.isDebris) {
        sp.vy -= 26 * dt;
      }
      sp.x += sp.vx * dt;
      sp.y = Math.max(groundY + 0.15, sp.y + sp.vy * dt);
      sp.z += sp.vz * dt;

      const t = sp.life / sp.maxLife;
      const fade = 1 - t;
      const i3 = count * 3;
      this.sparkPositions[i3] = sp.x;
      this.sparkPositions[i3 + 1] = sp.y;
      this.sparkPositions[i3 + 2] = sp.z;

      if (sp.isDebris) {
        _colScratch
          .setHex(t < 0.35 ? 0xffe8a6 : t < 0.7 ? 0xff4c18 : 0xff1638)
          .multiplyScalar(fade * 1.45);
      } else {
        _colScratch
          .setHex(t < 0.4 ? 0xffdfa0 : 0xff4616)
          .multiplyScalar(fade * 1.25);
      }

      this.sparkColors[i3] = _colScratch.r;
      this.sparkColors[i3 + 1] = _colScratch.g;
      this.sparkColors[i3 + 2] = _colScratch.b;
      count++;
    }

    const geo = this.sparkPoints.geometry;
    geo.setDrawRange(0, count);
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.hullMat.dispose();
    this.darkMetalMat.dispose();
    this.warheadMat.dispose();
    this.strobeLeftMat.dispose();
    this.strobeRightMat.dispose();
    (this.warheadFlare.material as THREE.Material).dispose();
    this.targetingLaser.geometry.dispose();
    this.targetingLaserMat.dispose();
    this.detonationRingMat.dispose();
    this.detonationFlash.geometry.dispose();
    this.detonationFlashMat.dispose();
    if (this.trails) {
      this.trails[0].dispose();
      this.trails[1].dispose();
    }
    if (this.sparkPoints) {
      this.sparkPoints.geometry.dispose();
      (this.sparkPoints.material as THREE.Material).dispose();
    }
  }
}
