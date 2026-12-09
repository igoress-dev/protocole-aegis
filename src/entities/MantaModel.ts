import * as THREE from 'three';
import {
  computeHydrofoilDynamics,
  evaluateCurvedRocketTrajectory,
  sampleWaveField,
} from './mantaPhysics';

export type MantaBehaviorState =
  | 'IDLE_FLOATING'
  | 'FOIL_SPRINT'
  | 'SLALOM_CARVE'
  | 'ROCKET_SALVO'
  | 'FOLLOW_CURSOR';

export interface MantaModelOptions {
  scale?: number;
  enableLights?: boolean;
  enableWake?: boolean;
  enableSpray?: boolean;
  wakeSegments?: number;
  maxSprayParticles?: number;
}

export interface MantaUpdateOptions {
  speedMultiplier?: number; // Default 1.0 (0.4..2.0)
  waveChop?: number; // Default 1.0 (0..2.2)
  waterY?: number; // Mean water elevation (default 0)
  cursorTarget?: THREE.Vector3 | null;
  salvoTarget?: THREE.Vector3 | null;
  orbitCenter?: THREE.Vector3;
  formationIndex?: number;
  formationTotal?: number;
  onRocketImpact?: (worldPos: THREE.Vector3) => void;
}

interface WakeSample {
  x: number;
  y: number;
  z: number;
  rightX: number;
  rightZ: number;
  width: number;
  alpha: number;
}

interface SprayParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
}

interface ActiveRocket {
  active: boolean;
  start: THREE.Vector3;
  target: THREE.Vector3;
  lateralArc: number;
  apexHeight: number;
  t: number;
  duration: number;
  smokeAccum: number;
}

// Reusable scratch objects (Zero GC inside render loop)
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _vecC = new THREE.Vector3();
const _dummy = new THREE.Object3D();
const _colorScratch = new THREE.Color();

interface CachedMantaTextures {
  carbonAlbedo: THREE.CanvasTexture;
  carbonRoughness: THREE.CanvasTexture;
  carbonBump: THREE.CanvasTexture;
  wakeAlpha: THREE.CanvasTexture;
  flareSprite: THREE.CanvasTexture;
  mistSprite: THREE.CanvasTexture;
  flamePlumeTex: THREE.CanvasTexture;
}

let cachedMantaTextures: CachedMantaTextures | null = null;

function getMantaProceduralTextures(): CachedMantaTextures {
  if (cachedMantaTextures) return cachedMantaTextures;

  // 1. Procedural Carbon-Fiber Twill Weave + Stealth Armor Panel Texture Set (512x512)
  const size = 512;
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctxA = albedoCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const ctxR = roughCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const ctxB = bumpCanvas.getContext('2d')!;

  // Base obsidian carbon matte (#15181F)
  ctxA.fillStyle = '#15181F';
  ctxA.fillRect(0, 0, size, size);
  ctxR.fillStyle = '#5c5c5c'; // ~0.36 roughness
  ctxR.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#808080';
  ctxB.fillRect(0, 0, size, size);

  // Diagonal 2x2 carbon-fiber twill weave pattern
  const step = 8;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const diag = ((x / step) + (y / step)) % 4;
      if (diag === 0 || diag === 1) {
        ctxA.fillStyle = 'rgba(42, 48, 60, 0.55)';
        ctxA.fillRect(x, y, step - 1, step / 2);
        ctxR.fillStyle = 'rgba(72, 72, 72, 0.65)';
        ctxR.fillRect(x, y, step - 1, step / 2);
        ctxB.fillStyle = '#9a9a9a';
        ctxB.fillRect(x, y, step - 1, step / 2);
      } else {
        ctxA.fillStyle = 'rgba(10, 13, 19, 0.65)';
        ctxA.fillRect(x, y + step / 2, step - 1, step / 2);
        ctxR.fillStyle = 'rgba(115, 115, 115, 0.55)';
        ctxR.fillRect(x, y + step / 2, step - 1, step / 2);
        ctxB.fillStyle = '#686868';
        ctxB.fillRect(x, y + step / 2, step - 1, step / 2);
      }
    }
  }

  // Angular stealth composite panel seams, beveled highlights & micro-fasteners
  const drawStealthSeam = (pts: Array<[number, number]>) => {
    ctxA.strokeStyle = '#07090d';
    ctxA.lineWidth = 3;
    ctxA.beginPath();
    pts.forEach(([px, py], i) => (i === 0 ? ctxA.moveTo(px, py) : ctxA.lineTo(px, py)));
    ctxA.stroke();

    ctxA.strokeStyle = 'rgba(130, 152, 180, 0.25)';
    ctxA.lineWidth = 1;
    ctxA.beginPath();
    pts.forEach(([px, py], i) =>
      i === 0 ? ctxA.moveTo(px + 2, py + 2) : ctxA.lineTo(px + 2, py + 2)
    );
    ctxA.stroke();

    ctxB.strokeStyle = '#242424';
    ctxB.lineWidth = 4;
    ctxB.beginPath();
    pts.forEach(([px, py], i) => (i === 0 ? ctxB.moveTo(px, py) : ctxB.lineTo(px, py)));
    ctxB.stroke();
  };

  drawStealthSeam([
    [0, 112],
    [160, 112],
    [220, 168],
    [512, 168],
  ]);
  drawStealthSeam([
    [0, 344],
    [280, 344],
    [340, 290],
    [512, 290],
  ]);
  drawStealthSeam([
    [248, 0],
    [248, 512],
  ]);

  // Subtle naval stencil markings & salt-spray sheen streaks
  ctxA.fillStyle = 'rgba(165, 185, 210, 0.22)';
  ctxA.fillRect(28, 128, 34, 4);
  ctxA.fillRect(28, 136, 22, 3);
  ctxA.fillRect(390, 310, 42, 4);
  for (let i = 0; i < 18; i++) {
    const sx = (i * 97) % size;
    const sy = (i * 151) % size;
    ctxR.fillStyle = 'rgba(32, 32, 32, 0.35)';
    ctxR.fillRect(sx, sy, 36 + (i % 4) * 14, 4);
  }

  const makeTex = (canvas: HTMLCanvasElement, isSrgb: boolean, repeat = 2) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  // 2. Procedural Foaming V-Wake Ribbon Texture
  const wakeCanvas = document.createElement('canvas');
  wakeCanvas.width = 128;
  wakeCanvas.height = 128;
  const wCtx = wakeCanvas.getContext('2d')!;
  wCtx.clearRect(0, 0, 128, 128);
  // Twin V-arm foam ridges along U edges + softer turbulent churn in center
  const wGrad = wCtx.createLinearGradient(0, 0, 128, 0);
  wGrad.addColorStop(0.0, 'rgba(205, 232, 255, 0.0)');
  wGrad.addColorStop(0.14, 'rgba(235, 248, 255, 0.92)');
  wGrad.addColorStop(0.28, 'rgba(165, 205, 235, 0.42)');
  wGrad.addColorStop(0.5, 'rgba(145, 190, 225, 0.28)');
  wGrad.addColorStop(0.72, 'rgba(165, 205, 235, 0.42)');
  wGrad.addColorStop(0.86, 'rgba(235, 248, 255, 0.92)');
  wGrad.addColorStop(1.0, 'rgba(205, 232, 255, 0.0)');
  wCtx.fillStyle = wGrad;
  wCtx.fillRect(0, 0, 128, 128);
  // High-frequency seafoam speckles
  for (let i = 0; i < 420; i++) {
    const fx = ((i * 53) % 116) + 6;
    const fy = (i * 89) % 128;
    const edgeBoost = Math.abs(fx - 64) / 64;
    wCtx.fillStyle = `rgba(255, 255, 255, ${(0.18 + edgeBoost * 0.48).toFixed(2)})`;
    wCtx.fillRect(fx, fy, 2 + (i % 3), 5 + (i % 7));
  }
  const wakeAlpha = new THREE.CanvasTexture(wakeCanvas);
  wakeAlpha.wrapS = THREE.ClampToEdgeWrapping;
  wakeAlpha.wrapT = THREE.RepeatWrapping;
  wakeAlpha.colorSpace = THREE.SRGBColorSpace;
  wakeAlpha.needsUpdate = true;

  // 3. Horizontal Crimson Optical Lens-Flare Sprite
  const flareCanvas = document.createElement('canvas');
  flareCanvas.width = 256;
  flareCanvas.height = 64;
  const fCtx = flareCanvas.getContext('2d')!;
  const fGrad = fCtx.createRadialGradient(128, 32, 2, 128, 32, 122);
  fGrad.addColorStop(0, 'rgba(255, 220, 225, 0.95)');
  fGrad.addColorStop(0.22, 'rgba(255, 34, 72, 0.72)');
  fGrad.addColorStop(0.6, 'rgba(255, 18, 48, 0.2)');
  fGrad.addColorStop(1, 'rgba(255, 0, 30, 0)');
  fCtx.fillStyle = fGrad;
  fCtx.fillRect(0, 0, 256, 64);
  const flareSprite = new THREE.CanvasTexture(flareCanvas);
  flareSprite.colorSpace = THREE.SRGBColorSpace;
  flareSprite.needsUpdate = true;

  // 4. Soft Radial Water-Mist / Exhaust Plume Sprite
  const mistCanvas = document.createElement('canvas');
  mistCanvas.width = 128;
  mistCanvas.height = 128;
  const mCtx = mistCanvas.getContext('2d')!;
  const mGrad = mCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  mGrad.addColorStop(0, 'rgba(255, 240, 225, 0.85)');
  mGrad.addColorStop(0.45, 'rgba(255, 140, 72, 0.32)');
  mGrad.addColorStop(1, 'rgba(180, 95, 45, 0)');
  mCtx.fillStyle = mGrad;
  mCtx.fillRect(0, 0, 128, 128);
  const mistSprite = new THREE.CanvasTexture(mistCanvas);
  mistSprite.colorSpace = THREE.SRGBColorSpace;
  mistSprite.needsUpdate = true;

  // 5. Fiery Layered Exhaust Plume Texture (yellow-white core -> blazing orange -> feathered ember tip)
  const flameCanvas = document.createElement('canvas');
  flameCanvas.width = 128;
  flameCanvas.height = 256;
  const flCtx = flameCanvas.getContext('2d')!;
  flCtx.clearRect(0, 0, 128, 256);
  // Three.js ConeGeometry with flipY=true maps v=0 (nozzle base) to canvas bottom (y=256) and v=1 (tip) to top (y=0)
  const flGrad = flCtx.createLinearGradient(0, 256, 0, 0);
  flGrad.addColorStop(0.0, 'rgba(255, 244, 188, 0.98)');
  flGrad.addColorStop(0.22, 'rgba(255, 148, 36, 0.92)');
  flGrad.addColorStop(0.55, 'rgba(255, 68, 16, 0.62)');
  flGrad.addColorStop(0.82, 'rgba(220, 32, 10, 0.20)');
  flGrad.addColorStop(1.0, 'rgba(180, 18, 6, 0.0)');
  flCtx.fillStyle = flGrad;
  flCtx.fillRect(0, 0, 128, 256);

  // Subtle plasma jet streaks for organic roaring exhaust texture
  for (let i = 0; i < 24; i++) {
    const sx = (i / 24) * 128;
    const sw = 2 + (i % 3) * 2;
    const sh = 140 + ((i * 37) % 95);
    const sGrad = flCtx.createLinearGradient(0, 256, 0, 256 - sh);
    sGrad.addColorStop(0, 'rgba(255, 255, 230, 0.45)');
    sGrad.addColorStop(0.5, 'rgba(255, 110, 24, 0.25)');
    sGrad.addColorStop(1, 'rgba(255, 40, 10, 0)');
    flCtx.fillStyle = sGrad;
    flCtx.fillRect(sx, 256 - sh, sw, sh);
  }
  const flamePlumeTex = new THREE.CanvasTexture(flameCanvas);
  flamePlumeTex.colorSpace = THREE.SRGBColorSpace;
  flamePlumeTex.wrapS = THREE.RepeatWrapping;
  flamePlumeTex.wrapT = THREE.ClampToEdgeWrapping;
  flamePlumeTex.needsUpdate = true;

  cachedMantaTextures = {
    carbonAlbedo: makeTex(albedoCanvas, true, 2),
    carbonRoughness: makeTex(roughCanvas, false, 2),
    carbonBump: makeTex(bumpCanvas, false, 2),
    wakeAlpha,
    flareSprite,
    mistSprite,
    flamePlumeTex,
  };
  return cachedMantaTextures;
}

function shortestAngleDiff(current: number, target: number): number {
  let diff = (target - current + Math.PI) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff - Math.PI;
}

/**
 * Standalone, ultra-detailed, 60 FPS Three.js + TypeScript stealth hydrofoil attack boat "MANTA" (140 PV).
 * Decoupled for both the Night Waterfront Showcase (`MantaShowcase.tsx`) and live Protocole AEGIS combat (`GameEngine.ts`).
 */
export class MantaModel {
  public readonly group = new THREE.Group();
  public readonly fxWorldGroup = new THREE.Group();

  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public yaw = 0;
  public pitch = 0;
  public roll = 0;
  public currentSpeed = 0;
  public foilFactor = 0;

  private readonly scaleFactor: number;
  private readonly hullGroup = new THREE.Group();
  private readonly bowWeakAnchor = new THREE.Object3D();

  // Retractable 8-tube dorsal rocket launcher hierarchy
  private readonly rocketPodLift = new THREE.Group();
  private readonly rocketTurretYaw = new THREE.Group();
  private readonly rocketTurretPitch = new THREE.Group();
  private readonly bayDoorLeft = new THREE.Group();
  private readonly bayDoorRight = new THREE.Group();
  private readonly rocketTubeMuzzles: THREE.Object3D[] = [];
  private readonly rocketWarheadMeshes: THREE.Mesh[] = [];

  // Hydrofoil strut pierce anchors for dynamic spray emission
  private readonly bowFoilStrut = new THREE.Group();
  private readonly leftFoilStrut = new THREE.Group();
  private readonly rightFoilStrut = new THREE.Group();

  // Thruster flames & glowing water-mist plumes
  private readonly thrusterOuterCones: THREE.Mesh[] = [];
  private readonly thrusterCoreCones: THREE.Mesh[] = [];
  private readonly sternMistSprites: THREE.Sprite[] = [];
  private readonly wingNavMats: THREE.MeshStandardMaterial[] = [];

  // Materials for hit-flash & FLIR thermal mode support
  private readonly armorMat: THREE.MeshPhysicalMaterial;
  private readonly darkMetalMat: THREE.MeshStandardMaterial;
  private readonly bowSensorMat: THREE.MeshStandardMaterial;
  private readonly thrusterGlowMat: THREE.MeshBasicMaterial;
  private readonly bowFlareLeft: THREE.Sprite;
  private readonly bowFlareRight: THREE.Sprite;
  private readonly bowWaterLight: THREE.PointLight | null;
  private readonly sternWaterLight: THREE.PointLight | null;

  // Dynamic V-shaped foaming wake ribbon
  private readonly enableWake: boolean;
  private readonly wakeSegments: number;
  private readonly wakeHistory: WakeSample[] = [];
  private readonly wakeGeo: THREE.BufferGeometry | null;
  private readonly wakeMat: THREE.MeshBasicMaterial | null;
  private readonly wakeMesh: THREE.Mesh | null;
  private wakeSampleAccum = 0;

  // Pooled hydrofoil water-spray & rocket smoke particles
  private readonly enableSpray: boolean;
  private readonly sprayParticles: SprayParticle[] = [];
  private readonly sprayMesh: THREE.InstancedMesh | null;
  private spraySpawnAccum = 0;

  // Pooled 6-rocket curved-arc salvo system
  private readonly activeRockets: ActiveRocket[] = [];
  private readonly rocketMesh: THREE.InstancedMesh;
  private podOpenAmount = 0; // 0 = retracted flush, 1 = fully raised
  private salvoActive = false;
  private salvoPhase: 'idle' | 'opening' | 'firing' | 'closing' = 'idle';
  private salvoFiredCount = 0;
  private salvoFireCooldown = 0;
  private salvoHoldTimer = 0;
  private readonly salvoTargetWorld = new THREE.Vector3(24, 1.2, -32);
  private muzzleFlashTimer = 0;
  private readonly muzzleFlashSprite: THREE.Sprite;

  // Internal animation & steering state
  private simTime = 0;
  private hitFlashTimer = 0;
  private flirMode = false;
  private slalomClock = 0;
  private turnRateSmoothed = 0;

  // Track owned geometries & materials for clean dispose()
  private readonly ownGeos: THREE.BufferGeometry[] = [];
  private readonly ownMats: THREE.Material[] = [];

  constructor(options: MantaModelOptions = {}) {
    this.scaleFactor = options.scale ?? 1.0;
    this.enableWake = options.enableWake ?? true;
    this.enableSpray = options.enableSpray ?? true;
    this.wakeSegments = options.wakeSegments ?? 36;

    this.group.name = 'MantaHydrofoilUnit';
    this.fxWorldGroup.name = 'MantaWorldFX';
    this.group.scale.setScalar(this.scaleFactor);

    const tex = getMantaProceduralTextures();

    // 1. PBR Materials matching Manta_986b9262.jpg (matte obsidian carbon-fiber + dark carbon steel + blazing crimson bow)
    this.armorMat = new THREE.MeshPhysicalMaterial({
      color: 0x1a1e28,
      map: tex.carbonAlbedo,
      roughnessMap: tex.carbonRoughness,
      bumpMap: tex.carbonBump,
      bumpScale: 0.045,
      roughness: 0.35,
      metalness: 0.78,
      clearcoat: 0.28,
      clearcoatRoughness: 0.36,
      envMapIntensity: 1.45,
    });

    this.darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x101319,
      roughness: 0.46,
      metalness: 0.84,
      envMapIntensity: 1.2,
    });

    this.bowSensorMat = new THREE.MeshStandardMaterial({
      color: 0xff284d,
      emissive: 0xff1e42,
      emissiveIntensity: 3.8,
      roughness: 0.15,
      metalness: 0.1,
    });

    this.thrusterGlowMat = new THREE.MeshBasicMaterial({
      map: tex.flamePlumeTex,
      color: 0xff7e26,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.ownMats.push(
      this.armorMat,
      this.darkMetalMat,
      this.bowSensorMat,
      this.thrusterGlowMat
    );

    // 2. Construct High-Detail Composite Manta-Ray Stealth Hull & Sub-Assemblies
    this.buildHullAndWings();
    this.buildBowOpticalStrips();
    this.buildHydrofoilStruts();
    this.buildRetractableRocketPod();
    this.buildTwinHydrojetThrusters();

    // Subtle horizontal additive crimson lens-flare sprites on bow strips
    const flareMat = new THREE.SpriteMaterial({
      map: tex.flareSprite,
      color: 0xff264a,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownMats.push(flareMat);
    this.bowFlareLeft = new THREE.Sprite(flareMat);
    this.bowFlareLeft.position.set(0.72, 0.22, 3.05);
    this.bowFlareLeft.scale.set(2.8, 0.55, 1);
    this.hullGroup.add(this.bowFlareLeft);

    this.bowFlareRight = new THREE.Sprite(flareMat);
    this.bowFlareRight.position.set(-0.72, 0.22, 3.05);
    this.bowFlareRight.scale.set(2.8, 0.55, 1);
    this.hullGroup.add(this.bowFlareRight);

    // Muzzle flash sprite attached to dorsal launcher
    const flashMat = new THREE.SpriteMaterial({
      map: tex.mistSprite,
      color: 0xff7c2e,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownMats.push(flashMat);
    this.muzzleFlashSprite = new THREE.Sprite(flashMat);
    this.muzzleFlashSprite.position.set(0, 0.2, 0.95);
    this.muzzleFlashSprite.scale.set(2.4, 2.4, 1);
    this.rocketTurretPitch.add(this.muzzleFlashSprite);

    // Optional Showcase PointLights casting vivid crimson bow + orange stern glow onto water
    if (options.enableLights) {
      this.bowWaterLight = new THREE.PointLight(0xff1e42, 16, 18, 1.6);
      this.bowWaterLight.position.set(0, -0.35, 3.2);
      this.hullGroup.add(this.bowWaterLight);

      this.sternWaterLight = new THREE.PointLight(0xff5a18, 22, 22, 1.5);
      this.sternWaterLight.position.set(0, 0.15, -3.9);
      this.hullGroup.add(this.sternWaterLight);
    } else {
      this.bowWaterLight = null;
      this.sternWaterLight = null;
    }

    // Weak-point anchor right above dorsal launcher / bow reactor core
    this.bowWeakAnchor.position.set(0, 0.92, 0.65);
    this.hullGroup.add(this.bowWeakAnchor);
    this.group.add(this.hullGroup);

    // 3. Dynamic V-Shaped Foaming Wake Ribbon Mesh (World Space)
    if (this.enableWake) {
      const vertCount = this.wakeSegments * 2;
      const positions = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const colors = new Float32Array(vertCount * 3);
      const indices: number[] = [];

      for (let i = 0; i < this.wakeSegments; i++) {
        const v = i / Math.max(1, this.wakeSegments - 1);
        uvs[i * 4 + 0] = 0;
        uvs[i * 4 + 1] = v * 4.0;
        uvs[i * 4 + 2] = 1;
        uvs[i * 4 + 3] = v * 4.0;

        if (i < this.wakeSegments - 1) {
          const a = i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          indices.push(a, c, b, b, c, d);
        }
      }

      this.wakeGeo = new THREE.BufferGeometry();
      this.wakeGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      this.wakeGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      this.wakeGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      this.wakeGeo.setIndex(indices);
      this.ownGeos.push(this.wakeGeo);

      this.wakeMat = new THREE.MeshBasicMaterial({
        map: tex.wakeAlpha,
        vertexColors: true,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.ownMats.push(this.wakeMat);

      this.wakeMesh = new THREE.Mesh(this.wakeGeo, this.wakeMat);
      this.wakeMesh.frustumCulled = false;
      this.wakeMesh.renderOrder = 3;
      this.fxWorldGroup.add(this.wakeMesh);
    } else {
      this.wakeGeo = null;
      this.wakeMat = null;
      this.wakeMesh = null;
    }

    // 4. Pooled Hydrofoil Spray & Rocket Smoke Particle InstancedMesh (World Space)
    const maxSpray = options.maxSprayParticles ?? 120;
    if (this.enableSpray) {
      const sprayGeo = new THREE.IcosahedronGeometry(0.13, 0);
      const sprayMat = new THREE.MeshBasicMaterial({
        color: 0xdff2ff,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.ownGeos.push(sprayGeo);
      this.ownMats.push(sprayMat);

      this.sprayMesh = new THREE.InstancedMesh(sprayGeo, sprayMat, maxSpray);
      this.sprayMesh.frustumCulled = false;
      this.sprayMesh.count = 0;
      this.fxWorldGroup.add(this.sprayMesh);

      for (let i = 0; i < maxSpray; i++) {
        this.sprayParticles.push({
          active: false,
          x: 0,
          y: 0,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          life: 0,
          maxLife: 1,
          size: 1,
          color: new THREE.Color(0xcceeff),
        });
      }
    } else {
      this.sprayMesh = null;
    }

    // 5. Pooled Staggered 6-Rocket Curved-Arc Micro-Rocket InstancedMesh (World Space)
    const rocketGeo = new THREE.ConeGeometry(0.14, 1.05, 6);
    rocketGeo.rotateX(Math.PI / 2); // Point along +Z for lookAt alignment
    const rocketMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 0.55, 0.25),
    });
    this.ownGeos.push(rocketGeo);
    this.ownMats.push(rocketMat);

    this.rocketMesh = new THREE.InstancedMesh(rocketGeo, rocketMat, 12);
    this.rocketMesh.frustumCulled = false;
    this.rocketMesh.count = 0;
    this.fxWorldGroup.add(this.rocketMesh);

    for (let i = 0; i < 12; i++) {
      this.activeRockets.push({
        active: false,
        start: new THREE.Vector3(),
        target: new THREE.Vector3(),
        lateralArc: 0,
        apexHeight: 10,
        t: 0,
        duration: 1,
        smokeAccum: 0,
      });
    }
  }

  // ==================== 3D PROCEDURAL PBR GEOMETRY BUILDERS ====================

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.ownGeos.push(g);
    return g;
  }

  private buildHullAndWings(): void {
    // 1. Primary Manta-Ray Faceted Stealth Planform Hull (ExtrudeGeometry with crisp chamfered bevels)
    // Shape XY maps to world (X, -Z) after rotateX(Math.PI / 2), so +Y in shape -> +Z bow!
    const hullShape = new THREE.Shape();
    hullShape.moveTo(0, 4.35); // Needle bow tip
    hullShape.lineTo(0.88, 2.55); // Forward chine
    hullShape.lineTo(1.52, 1.05); // Shoulder flare
    hullShape.lineTo(3.38, -1.65); // Swept starboard manta delta wingtip
    hullShape.lineTo(3.22, -2.28); // Wing trailing tip
    hullShape.lineTo(1.58, -1.85); // Wing trailing root
    hullShape.lineTo(1.12, -2.55); // Stern thruster cheek
    hullShape.lineTo(0, -2.18); // Center stern notch
    hullShape.lineTo(-1.12, -2.55);
    hullShape.lineTo(-1.58, -1.85);
    hullShape.lineTo(-3.22, -2.28);
    hullShape.lineTo(-3.38, -1.65); // Swept port manta delta wingtip
    hullShape.lineTo(-1.52, 1.05);
    hullShape.lineTo(-0.88, 2.55);
    hullShape.closePath();

    const hullGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(hullShape, {
        depth: 0.42,
        bevelEnabled: true,
        bevelThickness: 0.18,
        bevelSize: 0.14,
        bevelSegments: 2,
      })
    );
    hullGeo.rotateX(Math.PI / 2);
    // Align top of main deck around y = +0.42, bottom around y = -0.18
    hullGeo.translate(0, 0.34, 0);
    const mainHull = new THREE.Mesh(hullGeo, this.armorMat);
    mainHull.castShadow = true;
    mainHull.receiveShadow = true;
    this.hullGroup.add(mainHull);

    // 2. Sculpted Sloping Upper Superstructure Canopy / Dorsal Spine
    const spineShape = new THREE.Shape();
    spineShape.moveTo(0, 3.65);
    spineShape.lineTo(0.68, 1.65);
    spineShape.lineTo(1.12, -0.35);
    spineShape.lineTo(0.95, -2.05);
    spineShape.lineTo(-0.95, -2.05);
    spineShape.lineTo(-1.12, -0.35);
    spineShape.lineTo(-0.68, 1.65);
    spineShape.closePath();

    const spineGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(spineShape, {
        depth: 0.44,
        bevelEnabled: true,
        bevelThickness: 0.22,
        bevelSize: 0.2,
        bevelSegments: 2,
      })
    );
    spineGeo.rotateX(Math.PI / 2);
    spineGeo.translate(0, 0.82, 0);
    const spineMesh = new THREE.Mesh(spineGeo, this.armorMat);
    spineMesh.castShadow = true;
    this.hullGroup.add(spineMesh);

    // 3. Underside V-Keel Hydrodynamic Belly (clearly visible when hull lifts onto hydrofoils!)
    const keelGeo = this.trackGeo(new THREE.ConeGeometry(1.15, 5.6, 4));
    keelGeo.rotateY(Math.PI / 4);
    keelGeo.rotateX(Math.PI / 2);
    keelGeo.scale(1.1, 0.44, 1.0);
    const keelMesh = new THREE.Mesh(keelGeo, this.darkMetalMat);
    keelMesh.position.set(0, -0.18, 0.72);
    this.hullGroup.add(keelMesh);

    // 4. Angled Stealth Air Intakes flanking the dorsal shoulders (port & starboard)
    const intakeOuterGeo = this.trackGeo(new THREE.BoxGeometry(0.62, 0.36, 1.48));
    const intakeCavityGeo = this.trackGeo(new THREE.BoxGeometry(0.46, 0.22, 0.25));
    const intakeFinGeo = this.trackGeo(new THREE.BoxGeometry(0.48, 0.04, 0.65));

    for (const side of [-1, 1]) {
      const intakeGroup = new THREE.Group();
      intakeGroup.position.set(side * 1.24, 0.42, -0.18);
      intakeGroup.rotation.y = side * -0.26;
      intakeGroup.rotation.z = side * -0.18;

      const shroud = new THREE.Mesh(intakeOuterGeo, this.armorMat);
      intakeGroup.add(shroud);

      const cavity = new THREE.Mesh(intakeCavityGeo, this.darkMetalMat);
      cavity.position.set(0, 0, 0.64);
      intakeGroup.add(cavity);

      const fin = new THREE.Mesh(intakeFinGeo, this.darkMetalMat);
      fin.position.set(0, 0.01, 0.35);
      intakeGroup.add(fin);

      this.hullGroup.add(intakeGroup);

      // 5. Upturned Stealth Winglets + Tiny Blinking Crimson Navigation Lights on Both Wingtips
      const wingletGeo = this.trackGeo(new THREE.BoxGeometry(0.1, 0.42, 0.85));
      const winglet = new THREE.Mesh(wingletGeo, this.armorMat);
      winglet.position.set(side * 3.38, 0.36, -1.94);
      winglet.rotation.z = side * -0.34;
      winglet.rotation.y = side * -0.18;
      this.hullGroup.add(winglet);

      const navMat = new THREE.MeshStandardMaterial({
        color: 0xff2644,
        emissive: 0xff1e42,
        emissiveIntensity: 3.4,
        roughness: 0.2,
      });
      this.ownMats.push(navMat);
      this.wingNavMats.push(navMat);

      const navLight = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.075, 8, 6)),
        navMat
      );
      navLight.position.set(side * 3.44, 0.52, -1.86);
      this.hullGroup.add(navLight);

      // Dorsal armored access louver hatch detail on wing root
      const hatch = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.48, 0.08, 0.66)),
        this.darkMetalMat
      );
      hatch.position.set(side * 1.38, 0.64, -0.82);
      hatch.rotation.y = side * 0.25;
      this.hullGroup.add(hatch);
    }
  }

  private buildBowOpticalStrips(): void {
    // Intense glowing crimson-red optical sensor strips inlaid along both flanks of the needle bow
    for (const side of [-1, 1]) {
      const stripCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.08, 0.22, 4.38),
        new THREE.Vector3(side * 0.46, 0.23, 3.45),
        new THREE.Vector3(side * 0.86, 0.24, 2.52),
        new THREE.Vector3(side * 1.12, 0.25, 1.88),
      ]);
      const stripGeo = this.trackGeo(
        new THREE.TubeGeometry(stripCurve, 14, 0.052, 6, false)
      );
      const stripMesh = new THREE.Mesh(stripGeo, this.bowSensorMat);
      this.hullGroup.add(stripMesh);

      // Recessed dark bezel housing framing the glowing optical strip
      const bezelGeo = this.trackGeo(
        new THREE.TubeGeometry(stripCurve, 14, 0.072, 6, false)
      );
      const bezelMesh = new THREE.Mesh(bezelGeo, this.darkMetalMat);
      bezelMesh.position.set(-side * 0.03, 0, -0.02);
      this.hullGroup.add(bezelMesh);
    }

    // Center razor-sharp crimson bow apex slit
    const noseTip = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.24, 0.065, 0.24)),
      this.bowSensorMat
    );
    noseTip.position.set(0, 0.22, 4.36);
    this.hullGroup.add(noseTip);
  }

  private buildHydrofoilStruts(): void {
    // Dark vertical carbon-steel hydrofoil knife blades + submerged horizontal lifting wings
    const createStrutAssembly = (
      strutHeight: number,
      foilSpan: number,
      chord: number
    ) => {
      const g = new THREE.Group();

      // Knife-edged vertical hydrofoil strut (swept slightly aft)
      const bladeShape = new THREE.Shape();
      bladeShape.moveTo(0, 0.55);
      bladeShape.lineTo(0.085, 0.1);
      bladeShape.lineTo(0, -0.45);
      bladeShape.lineTo(-0.085, 0.1);
      bladeShape.closePath();

      const bladeGeo = this.trackGeo(
        new THREE.ExtrudeGeometry(bladeShape, {
          depth: strutHeight,
          bevelEnabled: false,
        })
      );
      bladeGeo.rotateX(Math.PI / 2); // Extrude downward along -Y
      const blade = new THREE.Mesh(bladeGeo, this.darkMetalMat);
      blade.scale.set(1, 1, chord);
      blade.castShadow = true;
      g.add(blade);

      // Submerged horizontal lifting hydrofoil wing at bottom of blade
      const wingGeo = this.trackGeo(
        new THREE.BoxGeometry(foilSpan, 0.07, chord * 0.72)
      );
      const wing = new THREE.Mesh(wingGeo, this.armorMat);
      wing.position.set(0, -strutHeight + 0.06, -0.08);
      g.add(wing);

      // Hydrodynamic bullet torpedo fairing pod at blade/foil junction
      const podGeo = this.trackGeo(
        new THREE.CylinderGeometry(0.09, 0.06, chord * 1.18, 8)
      );
      podGeo.rotateX(Math.PI / 2);
      const pod = new THREE.Mesh(podGeo, this.darkMetalMat);
      pod.position.set(0, -strutHeight + 0.06, 0.02);
      g.add(pod);

      return g;
    };

    // 1. Forward bow centerline hydrofoil strut (prominently visible slicing water in reference image!)
    this.bowFoilStrut.add(createStrutAssembly(1.95, 1.55, 0.76));
    this.bowFoilStrut.position.set(0, -0.15, 1.85);
    this.hullGroup.add(this.bowFoilStrut);

    // 2. Twin rear wing-mounted hydrofoil struts
    this.leftFoilStrut.add(createStrutAssembly(1.9, 1.35, 0.68));
    this.leftFoilStrut.position.set(1.98, -0.08, -1.22);
    this.hullGroup.add(this.leftFoilStrut);

    this.rightFoilStrut.add(createStrutAssembly(1.9, 1.35, 0.68));
    this.rightFoilStrut.position.set(-1.98, -0.08, -1.22);
    this.hullGroup.add(this.rightFoilStrut);
  }

  private buildRetractableRocketPod(): void {
    // Sleek armored dorsal compartment at z = +0.25, y = +0.86
    const bayWell = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(1.16, 0.24, 1.56)),
      this.darkMetalMat
    );
    bayWell.position.set(0, 0.8, 0.22);
    this.hullGroup.add(bayWell);

    // Split armored clam-shell bay hatch doors that hinge open smoothly
    const doorGeo = this.trackGeo(new THREE.BoxGeometry(0.56, 0.07, 1.48));
    this.bayDoorLeft.position.set(0.58, 0.94, 0.22);
    const doorL = new THREE.Mesh(doorGeo, this.armorMat);
    doorL.position.set(-0.28, 0, 0);
    this.bayDoorLeft.add(doorL);
    this.hullGroup.add(this.bayDoorLeft);

    this.bayDoorRight.position.set(-0.58, 0.94, 0.22);
    const doorR = new THREE.Mesh(doorGeo, this.armorMat);
    doorR.position.set(0.28, 0, 0);
    this.bayDoorRight.add(doorR);
    this.hullGroup.add(this.bayDoorRight);

    // Hydraulic lift pedestal -> yaw ring -> pitch 8-tube launcher block
    this.rocketPodLift.position.set(0, 0.66, 0.22);
    this.hullGroup.add(this.rocketPodLift);

    const hydraulicStem = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.16, 0.2, 0.68, 8)),
      this.darkMetalMat
    );
    hydraulicStem.position.y = -0.22;
    this.rocketPodLift.add(hydraulicStem);

    this.rocketPodLift.add(this.rocketTurretYaw);
    this.rocketTurretYaw.add(this.rocketTurretPitch);

    // Armored 8-tube launcher pod casing (matches Manta_986b9262.jpg!)
    const podHousing = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.98, 0.46, 1.38)),
      this.armorMat
    );
    podHousing.position.set(0, 0.22, 0.06);
    podHousing.castShadow = true;
    this.rocketTurretPitch.add(podHousing);

    // Upper armored cap rib on launcher pod
    const podTopCap = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.84, 0.08, 1.24)),
      this.darkMetalMat
    );
    podTopCap.position.set(0, 0.47, 0.02);
    this.rocketTurretPitch.add(podTopCap);

    // 8-tube recessed cylindrical launcher matrix (2 rows × 4 columns) with glowing crimson warhead tips
    const tubeGeo = this.trackGeo(
      new THREE.CylinderGeometry(0.082, 0.082, 0.26, 8)
    );
    tubeGeo.rotateX(Math.PI / 2);
    const warheadGeo = this.trackGeo(new THREE.SphereGeometry(0.056, 8, 6));

    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 4; col++) {
        const tx = -0.315 + col * 0.21;
        const ty = 0.13 + row * 0.18;
        const tz = 0.72;

        const tube = new THREE.Mesh(tubeGeo, this.darkMetalMat);
        tube.position.set(tx, ty, tz - 0.06);
        this.rocketTurretPitch.add(tube);

        const warhead = new THREE.Mesh(warheadGeo, this.bowSensorMat);
        warhead.position.set(tx, ty, tz + 0.04);
        this.rocketTurretPitch.add(warhead);
        this.rocketWarheadMeshes.push(warhead);

        const muzzle = new THREE.Object3D();
        muzzle.position.set(tx, ty, tz + 0.16);
        this.rocketTurretPitch.add(muzzle);
        this.rocketTubeMuzzles.push(muzzle);
      }
    }
  }

  private buildTwinHydrojetThrusters(): void {
    const tex = getMantaProceduralTextures();

    const podGeo = this.trackGeo(
      new THREE.CylinderGeometry(0.32, 0.42, 1.55, 14)
    );
    podGeo.rotateX(Math.PI / 2);

    const nozzleRingGeo = this.trackGeo(
      new THREE.TorusGeometry(0.28, 0.055, 8, 16)
    );

    const outerConeGeo = this.trackGeo(
      new THREE.ConeGeometry(0.32, 2.35, 12, 1, true)
    );
    outerConeGeo.rotateX(-Math.PI / 2); // Apex points -Z (aft exhaust)
    outerConeGeo.translate(0, 0, -1.17);

    const coreConeGeo = this.trackGeo(
      new THREE.ConeGeometry(0.17, 1.55, 10, 1, true)
    );
    coreConeGeo.rotateX(-Math.PI / 2);
    coreConeGeo.translate(0, 0, -0.77);

    const coreMat = new THREE.MeshBasicMaterial({
      map: tex.flamePlumeTex,
      color: 0xffd27a,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.ownMats.push(coreMat);

    const sternMistMat = new THREE.SpriteMaterial({
      map: tex.mistSprite,
      color: 0xff7028,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownMats.push(sternMistMat);

    for (const side of [-1, 1]) {
      const tx = side * 0.96;
      const ty = 0.56;
      const tz = -2.02;

      const nacelle = new THREE.Mesh(podGeo, this.armorMat);
      nacelle.position.set(tx, ty, tz);
      nacelle.castShadow = true;
      this.hullGroup.add(nacelle);

      const nozzle = new THREE.Mesh(nozzleRingGeo, this.darkMetalMat);
      nozzle.position.set(tx, ty, tz - 0.78);
      this.hullGroup.add(nozzle);

      // Glowing hot thruster interior disc
      const burner = new THREE.Mesh(
        this.trackGeo(new THREE.CircleGeometry(0.26, 12)),
        coreMat
      );
      burner.position.set(tx, ty, tz - 0.76);
      burner.rotation.y = Math.PI;
      this.hullGroup.add(burner);

      const outerFlame = new THREE.Mesh(outerConeGeo, this.thrusterGlowMat);
      outerFlame.position.set(tx, ty, tz - 0.78);
      this.hullGroup.add(outerFlame);
      this.thrusterOuterCones.push(outerFlame);

      const coreFlame = new THREE.Mesh(coreConeGeo, coreMat);
      coreFlame.position.set(tx, ty, tz - 0.78);
      this.hullGroup.add(coreFlame);
      this.thrusterCoreCones.push(coreFlame);

      const mist = new THREE.Sprite(sternMistMat);
      mist.position.set(tx, ty - 0.12, tz - 2.3);
      mist.scale.set(2.4, 1.6, 1);
      this.hullGroup.add(mist);
      this.sternMistSprites.push(mist);
    }
  }

  // ==================== PUBLIC CONTROL & COMBAT HOOKS ====================

  public triggerRocketSalvo(targetWorld?: THREE.Vector3): void {
    if (targetWorld) {
      this.salvoTargetWorld.copy(targetWorld);
    }
    this.salvoActive = true;
    this.salvoPhase = 'opening';
    this.salvoFiredCount = 0;
    this.salvoFireCooldown = 0.08;
    this.salvoHoldTimer = 0;
  }

  public isSalvoActive(): boolean {
    return this.salvoActive;
  }

  public resetWake(): void {
    this.wakeHistory.length = 0;
    if (this.wakeGeo) {
      const posAttr = this.wakeGeo.getAttribute('position') as THREE.BufferAttribute;
      (posAttr.array as Float32Array).fill(0);
      posAttr.needsUpdate = true;
    }
    for (const p of this.sprayParticles) p.active = false;
    if (this.sprayMesh) this.sprayMesh.count = 0;
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.11;
  }

  public setFlirMode(isFlir: boolean): void {
    this.flirMode = isFlir;
    if (isFlir) {
      this.armorMat.color.setHex(0xffb454);
      this.armorMat.emissive.setHex(0xff7e20);
      this.armorMat.emissiveIntensity = 1.4;
      this.bowSensorMat.emissive.setHex(0xffffff);
      this.bowSensorMat.emissiveIntensity = 4.5;
    } else {
      this.armorMat.color.setHex(0x1a1e28);
      this.armorMat.emissive.setHex(0x000000);
      this.armorMat.emissiveIntensity = 0;
      this.bowSensorMat.emissive.setHex(0xff1e42);
      this.bowSensorMat.emissiveIntensity = 3.8;
    }
  }

  public getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.bowWeakAnchor.getWorldPosition(out);
  }

  /**
   * Direct pose synchronization API for Protocole AEGIS (`GameEngine.ts`) when the naval craft
   * is steered by the main game simulation along river/harbor corridors.
   */
  public syncExternalPose(
    x: number,
    waterY: number,
    z: number,
    vx: number,
    vz: number,
    yaw: number,
    turnRate: number,
    dt: number,
    empSlowed: boolean,
    waveChop = 0.85,
    onRocketImpact?: (worldPos: THREE.Vector3) => void
  ): void {
    this.simTime += dt;
    this.position.set(x, waterY, z);
    this.velocity.set(vx, 0, vz);
    this.yaw = yaw;
    this.currentSpeed = Math.hypot(vx, vz);

    this.applyHydrofoilPoseAndVfx(
      dt,
      turnRate,
      waterY,
      waveChop,
      empSlowed,
      38,
      onRocketImpact
    );
  }

  /**
   * Standalone 5-state interactive update loop for `MantaShowcase.tsx`:
   * 1) `IDLE_FLOATING`
   * 2) `FOIL_SPRINT`
   * 3) `SLALOM_CARVE`
   * 4) `ROCKET_SALVO`
   * 5) `FOLLOW_CURSOR`
   */
  public update(
    dt: number,
    state: MantaBehaviorState,
    options: MantaUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.simTime += safeDt;

    const speedMult = options.speedMultiplier ?? 1.0;
    const waveChop = options.waveChop ?? 1.0;
    const waterY = options.waterY ?? 0;
    const formIdx = options.formationIndex ?? 0;
    const formTotal = Math.max(1, options.formationTotal ?? 1);
    const phaseOff = (formIdx / formTotal) * Math.PI * 2;
    const maxSpeed = 30 * speedMult;

    let desiredSpeed = 0;
    let desiredYaw = this.yaw;

    if (state === 'IDLE_FLOATING') {
      desiredSpeed = 1.2 * speedMult;
      // Gentle water-drift yaw sway while sitting low in waves
      desiredYaw = this.yaw + Math.sin(this.simTime * 0.45 + phaseOff) * 0.08 * safeDt;
    } else if (state === 'FOIL_SPRINT') {
      desiredSpeed = 28.5 * speedMult;
      // Wide high-speed oval harbor run so it stays within the dramatic skyline/bridge arena
      const center = options.orbitCenter ?? _vecA.set(0, 0, 0);
      const radiusX = 34 + (formIdx % 4) * 7.5;
      const radiusZ = 24 + (formIdx % 3) * 6.5;
      const angSpeed = (desiredSpeed / 32) * 0.72;
      const theta = this.simTime * angSpeed + phaseOff;
      const tx = center.x + Math.cos(theta) * radiusX;
      const tz = center.z + Math.sin(theta) * radiusZ;
      desiredYaw = Math.atan2(tx - this.position.x, tz - this.position.z);
    } else if (state === 'SLALOM_CARVE') {
      this.slalomClock += safeDt * (1.25 + speedMult * 0.45);
      desiredSpeed = 27.0 * speedMult;
      // Aggressive figure-S river weaving carving with dramatic up-to-35° inward banking!
      const center = options.orbitCenter ?? _vecA.set(0, 0, 0);
      const u = this.slalomClock + phaseOff;
      const scaleR = 32 + (formIdx % 3) * 6;
      const tx = center.x + Math.sin(u) * scaleR;
      const tz = center.z + Math.sin(u * 2.0) * (scaleR * 0.52);
      desiredYaw = Math.atan2(tx - this.position.x, tz - this.position.z);
    } else if (state === 'ROCKET_SALVO') {
      // Smooth tactical foiling cruise while unleashing dorsal 6-rocket salvo at shore target
      desiredSpeed = 18.5 * speedMult;
      const center = options.orbitCenter ?? _vecA.set(0, 0, 0);
      const radius = 26 + (formIdx % 4) * 6;
      const theta = this.simTime * 0.48 + phaseOff;
      const tx = center.x + Math.cos(theta) * radius;
      const tz = center.z + Math.sin(theta) * radius;
      desiredYaw = Math.atan2(tx - this.position.x, tz - this.position.z);

      if (options.salvoTarget) {
        this.salvoTargetWorld.copy(options.salvoTarget);
      }
      if (!this.salvoActive) {
        this.triggerRocketSalvo(this.salvoTargetWorld);
      }
    } else if (state === 'FOLLOW_CURSOR') {
      const target = options.cursorTarget;
      if (target) {
        const dx = target.x - this.position.x;
        const dz = target.z - this.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 3.2) {
          desiredYaw = Math.atan2(dx, dz);
          // Automatically drops to floating when near cursor, sprints onto hydrofoils when chasing far!
          desiredSpeed =
            THREE.MathUtils.clamp((dist - 2.5) * 1.15, 1.5, 29.0) * speedMult;
        } else {
          desiredSpeed = 0.9 * speedMult;
        }
      } else {
        desiredSpeed = 1.2;
      }
    }

    // Smooth acceleration & turn-rate dynamics
    const accelRate = desiredSpeed > this.currentSpeed ? 3.2 : 2.6;
    this.currentSpeed +=
      (desiredSpeed - this.currentSpeed) * (1 - Math.exp(-accelRate * safeDt));

    const maxTurnRate =
      state === 'SLALOM_CARVE' ? 2.55 : state === 'IDLE_FLOATING' ? 0.55 : 1.95;
    const yawDiff = shortestAngleDiff(this.yaw, desiredYaw);
    const rawTurnRate = THREE.MathUtils.clamp(
      yawDiff * 3.2,
      -maxTurnRate,
      maxTurnRate
    );
    this.turnRateSmoothed +=
      (rawTurnRate - this.turnRateSmoothed) * (1 - Math.exp(-7.5 * safeDt));

    this.yaw += this.turnRateSmoothed * safeDt;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.velocity.set(fx * this.currentSpeed, 0, fz * this.currentSpeed);
    this.position.x += this.velocity.x * safeDt;
    this.position.z += this.velocity.z * safeDt;

    this.applyHydrofoilPoseAndVfx(
      safeDt,
      this.turnRateSmoothed,
      waterY,
      waveChop,
      false,
      maxSpeed,
      options.onRocketImpact
    );
  }

  // ==================== HYDROFOIL KINEMATICS, WAKE, SPRAY & SALVO TICK ====================

  private applyHydrofoilPoseAndVfx(
    dt: number,
    turnRate: number,
    waterY: number,
    waveChop: number,
    empSlowed: boolean,
    maxSpeed: number,
    onRocketImpact?: (worldPos: THREE.Vector3) => void
  ): void {
    // 1. Sample synchronized wave field & compute Floating-to-Foiling transition physics
    const wave = sampleWaveField(
      this.position.x,
      this.position.z,
      this.simTime,
      waveChop
    );
    const dyn = computeHydrofoilDynamics({
      speed: this.currentSpeed,
      maxSpeed,
      turnRate,
      waveHeight: wave.height,
      waveSlopeX: wave.slopeX,
      waveSlopeZ: wave.slopeZ,
      headingYaw: this.yaw,
      empSlowed,
      foilHeight: 1.45,
    });

    const damp = 1 - Math.exp(-9.0 * dt);
    this.foilFactor += (dyn.foilFactor - this.foilFactor) * damp;
    this.pitch += (dyn.pitch - this.pitch) * damp;
    this.roll += (dyn.roll - this.roll) * damp;

    const targetWorldY = waterY + dyn.hullY * this.scaleFactor;
    if (Math.abs(this.group.position.y - targetWorldY) > 6) {
      this.group.position.y = targetWorldY;
    } else {
      this.group.position.y += (targetWorldY - this.group.position.y) * damp;
    }
    this.group.position.x = this.position.x;
    this.group.position.z = this.position.z;
    this.position.y = this.group.position.y;

    this.group.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');

    // Subtle steering articulation on forward bow hydrofoil rudder strut
    this.bowFoilStrut.rotation.y = THREE.MathUtils.clamp(turnRate * 0.22, -0.32, 0.32);

    // 2. Twin Rear Hydrojet / Plasma Thruster Flames & Flicker
    const thrustNorm = THREE.MathUtils.clamp(this.currentSpeed / Math.max(1, maxSpeed), 0, 1.3);
    const flicker =
      0.86 +
      Math.sin(this.simTime * 46) * 0.1 +
      Math.cos(this.simTime * 73) * 0.06;
    const flameLen = (0.28 + thrustNorm * 1.22) * flicker;
    const flameRad = 0.65 + thrustNorm * 0.48;

    for (let i = 0; i < this.thrusterOuterCones.length; i++) {
      this.thrusterOuterCones[i].scale.set(flameRad, flameRad, flameLen);
      this.thrusterCoreCones[i].scale.set(
        flameRad * 0.9,
        flameRad * 0.9,
        flameLen * 0.95
      );
      this.sternMistSprites[i].material.opacity = 0.16 + thrustNorm * 0.42;
      const mScale = 1.4 + thrustNorm * 2.1;
      this.sternMistSprites[i].scale.set(mScale * 1.3, mScale * 0.85, 1);
    }

    if (this.sternWaterLight) {
      this.sternWaterLight.intensity = (8 + thrustNorm * 24) * flicker;
    }

    // 3. Blinking Crimson Wingtip Navigation Strobes & Bow Sensor Pulse / Hit Flash
    const strobe = Math.sin(this.simTime * 8.5) > 0.35 ? 4.2 : 0.6;
    for (const nm of this.wingNavMats) {
      nm.emissiveIntensity = strobe;
    }

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
      this.armorMat.emissive.setHex(0xffffff);
      this.armorMat.emissiveIntensity = 1.6;
    } else if (!this.flirMode) {
      this.armorMat.emissive.setHex(0x000000);
      this.armorMat.emissiveIntensity = 0;
    }

    const bowPulse = 3.4 + Math.sin(this.simTime * 5.2) * 0.5 + this.foilFactor * 0.65;
    if (!this.flirMode) {
      this.bowSensorMat.emissiveIntensity = bowPulse;
    }
    const flareScale = 2.4 + this.foilFactor * 0.9;
    this.bowFlareLeft.scale.set(flareScale, 0.52, 1);
    this.bowFlareRight.scale.set(flareScale, 0.52, 1);

    // 4. Retractable Dorsal 8-Tube Rocket Pod & Staggered 6-Rocket Curved-Arc Salvo
    this.updateRocketPodAndSalvo(dt, onRocketImpact);

    // 5. Continuous V-Shaped Foaming Wake Ribbon & Hydrofoil Spray Particles
    this.updateWakeRibbon(dt, waterY, dyn.wakeIntensity);
    this.updateSprayParticles(dt, waterY, dyn.sprayIntensity);
  }

  private updateRocketPodAndSalvo(
    dt: number,
    onRocketImpact?: (worldPos: THREE.Vector3) => void
  ): void {
    const targetOpen =
      this.salvoPhase === 'opening' || this.salvoPhase === 'firing'
        ? 1.0
        : this.foilFactor > 0.45
          ? 0.74
          : 0.0;
    const openSpeed = targetOpen > this.podOpenAmount ? 3.2 : 2.1;
    this.podOpenAmount = THREE.MathUtils.clamp(
      this.podOpenAmount + (targetOpen > this.podOpenAmount ? 1 : -1) * openSpeed * dt,
      0,
      1
    );

    // Smooth clam-shell doors & hydraulic vertical rise
    const doorEase = Math.min(1, this.podOpenAmount * 1.45);
    this.bayDoorLeft.rotation.z = -doorEase * 1.32;
    this.bayDoorRight.rotation.z = doorEase * 1.32;
    const liftEase = THREE.MathUtils.smoothstep(this.podOpenAmount, 0.15, 1.0);
    this.rocketPodLift.position.y = 0.56 + liftEase * 0.54;

    // Slight yaw & pitch aiming of 8-tube launcher turret toward shore target
    if (this.podOpenAmount > 0.1) {
      const dx = this.salvoTargetWorld.x - this.position.x;
      const dz = this.salvoTargetWorld.z - this.position.z;
      const worldAimYaw = Math.atan2(dx, dz);
      const localAimYaw = THREE.MathUtils.clamp(
        shortestAngleDiff(this.yaw, worldAimYaw),
        -0.95,
        0.95
      );
      this.rocketTurretYaw.rotation.y +=
        (localAimYaw - this.rocketTurretYaw.rotation.y) * Math.min(1, dt * 7);
      const targetPitch = -0.26 * liftEase; // Elevated upward launch pitch
      this.rocketTurretPitch.rotation.x +=
        (targetPitch - this.rocketTurretPitch.rotation.x) * Math.min(1, dt * 8);
    } else {
      this.rocketTurretYaw.rotation.y *= Math.max(0, 1 - dt * 6);
      this.rocketTurretPitch.rotation.x *= Math.max(0, 1 - dt * 6);
    }

    // Salvo state machine: open -> fire 6 staggered micro-rockets -> brief hold -> retract
    if (this.salvoPhase === 'opening' && this.podOpenAmount >= 0.96) {
      this.salvoPhase = 'firing';
      this.salvoFireCooldown = 0.04;
    } else if (this.salvoPhase === 'firing') {
      this.salvoFireCooldown -= dt;
      if (this.salvoFireCooldown <= 0 && this.salvoFiredCount < 6) {
        this.launchSingleMicroRocket(this.salvoFiredCount);
        this.salvoFiredCount++;
        this.salvoFireCooldown = 0.135; // Crisp staggered salvo cadence!
      }
      if (this.salvoFiredCount >= 6) {
        this.salvoHoldTimer += dt;
        if (this.salvoHoldTimer >= 0.45) {
          this.salvoPhase = 'closing';
        }
      }
    } else if (this.salvoPhase === 'closing' && this.podOpenAmount <= 0.76) {
      this.salvoPhase = 'idle';
      this.salvoActive = false;
      // Reload warhead glow visuals
      for (const wh of this.rocketWarheadMeshes) wh.visible = true;
    }

    // Muzzle flash fade
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - dt);
      const t = this.muzzleFlashTimer / 0.12;
      this.muzzleFlashSprite.material.opacity = t * 0.95;
      this.muzzleFlashSprite.scale.setScalar(1.6 + (1 - t) * 1.4);
    } else {
      this.muzzleFlashSprite.material.opacity = 0;
    }

    // Advance active curved-arc micro-rockets
    let count = 0;
    for (const r of this.activeRockets) {
      if (!r.active) continue;
      r.t += dt / r.duration;
      if (r.t >= 1) {
        r.active = false;
        // Shore impact explosion burst
        this.spawnSprayBurst(
          r.target.x,
          r.target.y + 0.6,
          r.target.z,
          10,
          0xff5a1f,
          9.5
        );
        if (onRocketImpact) onRocketImpact(r.target);
        continue;
      }

      const evalPt = evaluateCurvedRocketTrajectory(
        r.start,
        r.target,
        r.lateralArc,
        r.apexHeight,
        r.t
      );

      _dummy.position.set(evalPt.pos.x, evalPt.pos.y, evalPt.pos.z);
      _dummy.lookAt(
        evalPt.pos.x + evalPt.dir.x,
        evalPt.pos.y + evalPt.dir.y,
        evalPt.pos.z + evalPt.dir.z
      );
      _dummy.scale.setScalar(this.scaleFactor * 1.15);
      _dummy.updateMatrix();
      this.rocketMesh.setMatrixAt(count, _dummy.matrix);
      count++;

      // Emit glowing orange-crimson smoke trail droplets behind each flying micro-rocket
      r.smokeAccum += dt;
      if (r.smokeAccum >= 0.032) {
        r.smokeAccum = 0;
        this.spawnSingleParticle(
          evalPt.pos.x,
          evalPt.pos.y,
          evalPt.pos.z,
          -evalPt.dir.x * 2.5 + (Math.random() - 0.5) * 1.2,
          -evalPt.dir.y * 2.5 + 0.8,
          -evalPt.dir.z * 2.5 + (Math.random() - 0.5) * 1.2,
          0.32,
          0.42 * this.scaleFactor,
          r.t < 0.35 ? 0xff7c2c : 0xff3b24
        );
      }
    }
    this.rocketMesh.count = count;
    if (count > 0) {
      this.rocketMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private launchSingleMicroRocket(salvoIdx: number): void {
    const slot = this.activeRockets.find((r) => !r.active);
    if (!slot) return;

    this.group.updateMatrixWorld(true);
    const muzzle = this.rocketTubeMuzzles[salvoIdx % this.rocketTubeMuzzles.length];
    muzzle.getWorldPosition(_vecB);

    if (this.rocketWarheadMeshes[salvoIdx]) {
      this.rocketWarheadMeshes[salvoIdx].visible = false;
    }

    const spreadAngle = (salvoIdx - 2.5) * 0.55;
    slot.active = true;
    slot.start.copy(_vecB);
    slot.target.set(
      this.salvoTargetWorld.x + Math.cos(spreadAngle) * 3.8,
      this.salvoTargetWorld.y,
      this.salvoTargetWorld.z + Math.sin(spreadAngle) * 3.8
    );
    slot.lateralArc = (salvoIdx % 2 === 0 ? 1 : -1) * (4.5 + (salvoIdx % 3) * 2.2) * this.scaleFactor;
    slot.apexHeight = (8.5 + (salvoIdx % 3) * 2.6) * this.scaleFactor;
    slot.t = 0;
    slot.duration = 0.88 + (salvoIdx % 3) * 0.08;
    slot.smokeAccum = 0;

    this.muzzleFlashTimer = 0.12;
  }

  private updateWakeRibbon(dt: number, waterY: number, wakeIntensity: number): void {
    if (!this.enableWake || !this.wakeGeo || !this.wakeMat) return;

    this.wakeSampleAccum += dt;
    if (this.wakeSampleAccum >= 0.028) {
      this.wakeSampleAccum = 0;

      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);

      // Anchor wake origin right behind the rear hydrofoil struts
      const originX = this.position.x - fx * 1.9 * this.scaleFactor;
      const originZ = this.position.z - fz * 1.9 * this.scaleFactor;

      this.wakeHistory.unshift({
        x: originX,
        y: waterY + 0.12,
        z: originZ,
        rightX: rx,
        rightZ: rz,
        width: (1.55 + this.foilFactor * 0.65) * this.scaleFactor,
        alpha: wakeIntensity,
      });

      if (this.wakeHistory.length > this.wakeSegments) {
        this.wakeHistory.pop();
      }
    }

    const posAttr = this.wakeGeo.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.wakeGeo.getAttribute('color') as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const colArr = colAttr.array as Float32Array;

    const count = this.wakeHistory.length;
    if (count < 2) return;

    for (let i = 0; i < this.wakeSegments; i++) {
      const sample = this.wakeHistory[Math.min(i, count - 1)];
      const age = i / Math.max(1, this.wakeSegments - 1);
      // V-shape widens progressively downstream behind the craft
      const halfW = sample.width * (0.65 + age * 2.65);
      const fade = Math.pow(1 - age, 1.45) * sample.alpha;

      const lx = sample.x - sample.rightX * halfW;
      const lz = sample.z - sample.rightZ * halfW;
      const rvx = sample.x + sample.rightX * halfW;
      const rvz = sample.z + sample.rightZ * halfW;

      const vi = i * 6;
      posArr[vi + 0] = lx;
      posArr[vi + 1] = sample.y;
      posArr[vi + 2] = lz;
      posArr[vi + 3] = rvx;
      posArr[vi + 4] = sample.y;
      posArr[vi + 5] = rvz;

      // Subtle orange-crimson backlight near stern transitioning into cool foaming moonlight white-cyan
      const sternGlow = Math.max(0, 1 - age * 4.5);
      const r = (0.72 + sternGlow * 0.55) * fade;
      const g = (0.86 + sternGlow * 0.1) * fade;
      const b = (1.0 - sternGlow * 0.35) * fade;

      colArr[vi + 0] = r;
      colArr[vi + 1] = g;
      colArr[vi + 2] = b;
      colArr[vi + 3] = r;
      colArr[vi + 4] = g;
      colArr[vi + 5] = b;
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  private spawnSingleParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxLife: number,
    size: number,
    colorHex: number
  ): void {
    if (!this.enableSpray) return;
    for (const p of this.sprayParticles) {
      if (p.active) continue;
      p.active = true;
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = vx;
      p.vy = vy;
      p.vz = vz;
      p.life = 0;
      p.maxLife = maxLife;
      p.size = size;
      p.color.setHex(colorHex);
      return;
    }
  }

  private spawnSprayBurst(
    x: number,
    y: number,
    z: number,
    count: number,
    colorHex: number,
    speed: number
  ): void {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.75) * speed;
      this.spawnSingleParticle(
        x,
        y,
        z,
        Math.cos(ang) * spd,
        2.5 + Math.random() * speed * 0.65,
        Math.sin(ang) * spd,
        0.35 + Math.random() * 0.35,
        (0.55 + Math.random() * 0.75) * this.scaleFactor,
        colorHex
      );
    }
  }

  private updateSprayParticles(
    dt: number,
    waterY: number,
    sprayIntensity: number
  ): void {
    if (!this.enableSpray || !this.sprayMesh) return;

    // Emit frothy mist & foam droplets off all 3 submerged hydrofoil struts piercing the water
    const spawnRate = 18 + sprayIntensity * 68;
    this.spraySpawnAccum += dt * spawnRate;

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);

    while (this.spraySpawnAccum >= 1) {
      this.spraySpawnAccum -= 1;
      const pick = Math.random();
      let sx: number;
      let sz: number;
      let sideSign: number;
      let tintHex: number;

      if (pick < 0.42) {
        // Bow hydrofoil strut: subtly tinted by crimson bow sensor glow + bright white foam!
        sx = this.position.x + fx * 1.85 * this.scaleFactor;
        sz = this.position.z + fz * 1.85 * this.scaleFactor;
        sideSign = Math.random() > 0.5 ? 1 : -1;
        tintHex = Math.random() < 0.36 ? 0xff7a92 : 0xdaf2ff;
      } else if (pick < 0.71) {
        // Port rear hydrofoil strut: catches fiery orange stern thruster backlight!
        sx = this.position.x + (-fx * 1.2 + rx * 1.95) * this.scaleFactor;
        sz = this.position.z + (-fz * 1.2 + rz * 1.95) * this.scaleFactor;
        sideSign = 1;
        tintHex = Math.random() < 0.42 ? 0xff9a58 : 0xd6eeff;
      } else {
        // Starboard rear hydrofoil strut
        sx = this.position.x + (-fx * 1.2 - rx * 1.95) * this.scaleFactor;
        sz = this.position.z + (-fz * 1.2 - rz * 1.95) * this.scaleFactor;
        sideSign = -1;
        tintHex = Math.random() < 0.42 ? 0xff9a58 : 0xd6eeff;
      }

      const outVel = (2.6 + sprayIntensity * 4.5) * sideSign * (0.65 + Math.random() * 0.7);
      const backVel = -(3.2 + this.currentSpeed * 0.28);
      this.spawnSingleParticle(
        sx + (Math.random() - 0.5) * 0.4,
        waterY + 0.16,
        sz + (Math.random() - 0.5) * 0.4,
        rx * outVel + fx * backVel,
        1.6 + sprayIntensity * 3.4 + Math.random() * 1.8,
        rz * outVel + fz * backVel,
        0.32 + Math.random() * 0.3,
        (0.26 + Math.random() * 0.44) * this.scaleFactor,
        tintHex
      );
    }

    let count = 0;
    for (const p of this.sprayParticles) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        continue;
      }
      p.vy -= 11.5 * dt;
      p.x += p.vx * dt;
      p.y = Math.max(waterY + 0.05, p.y + p.vy * dt);
      p.z += p.vz * dt;

      const norm = p.life / p.maxLife;
      const scale = p.size * (1 - norm * 0.75);
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(p.life * 4, p.life * 3, 0);
      _dummy.scale.setScalar(Math.max(0.04, scale));
      _dummy.updateMatrix();
      this.sprayMesh.setMatrixAt(count, _dummy.matrix);
      _colorScratch.copy(p.color).multiplyScalar(1 - norm * 0.45);
      this.sprayMesh.setColorAt(count, _colorScratch);
      count++;
    }

    this.sprayMesh.count = count;
    if (count > 0) {
      this.sprayMesh.instanceMatrix.needsUpdate = true;
      if (this.sprayMesh.instanceColor) {
        this.sprayMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  public dispose(): void {
    for (const g of this.ownGeos) g.dispose();
    for (const m of this.ownMats) m.dispose();
  }
}
