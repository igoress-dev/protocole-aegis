import * as THREE from 'three';
import { getStealthPbrTextures } from '../core/GraphicsPipeline';
import { solveTwoBoneLegIK } from './sapperIk';
import { computeBallisticJumpProfile } from './skitterGait';

export type SapperState =
  | 'IDLE'
  | 'WALK'
  | 'EMP_DISCHARGE'
  | 'SHORT_CIRCUIT'
  | 'FOLLOW_CURSOR'
  | 'HOVER_LEAP';

export interface SapperUpdateOptions {
  /** Walk speed multiplier (default 1.0) */
  walkSpeed?: number;
  /** Electrical arc density/intensity multiplier (default 1.0) */
  arcIntensity?: number;
  /** Optional terrain elevation query for uneven streets */
  getGroundHeight?: (x: number, z: number) => number;
  /** World-space cursor point for FOLLOW_CURSOR state */
  cursorTarget?: THREE.Vector3 | null;
  /** Optional patrol radius / loop bounds for WALK showcase */
  patrolRadius?: number;
  /** Optional world position of a nearby turret/target to draw radial EMP lightning toward */
  empTargetWorldPos?: THREE.Vector3 | null;
  /** Callback fired at the exact instant the EMP shockwave detonates */
  onEmpDetonate?: (origin: THREE.Vector3, radius: number) => void;
  /** Phase offset for squad stress tests so 12 Sappers don't step identically */
  phaseOffset?: number;
}

export interface SapperModelOptions {
  scale?: number;
  enablePointLight?: boolean;
  arcCount?: number;
  maxSparks?: number;
}

interface SharedSapperAssets {
  chassisHullGeo: THREE.ExtrudeGeometry;
  sideCheekGeo: THREE.BoxGeometry;
  hazardPanelGeo: THREE.PlaneGeometry;
  decalPlaneGeo: THREE.PlaneGeometry;
  rollBarGeo: THREE.TubeGeometry;
  cableGeos: THREE.TubeGeometry[];
  femurGeo: THREE.ExtrudeGeometry;
  tibiaGeo: THREE.BoxGeometry;
  hipDrumGeo: THREE.CylinderGeometry;
  kneeDrumGeo: THREE.CylinderGeometry;
  pistonOuterGeo: THREE.CylinderGeometry;
  pistonInnerGeo: THREE.CylinderGeometry;
  footProngGeo: THREE.BoxGeometry;
  cageRibGeo: THREE.TorusGeometry;
  cageCollarGeo: THREE.TorusGeometry;
  wireMeshSphereGeo: THREE.SphereGeometry;
  coreSphereGeo: THREE.SphereGeometry;
  coreCoilGeo: THREE.TorusGeometry;
  empDomeGeo: THREE.SphereGeometry;
  empRingGeo: THREE.RingGeometry;
  repulsorRingGeo: THREE.RingGeometry;
  hazardTex: THREE.CanvasTexture;
  warningDecalTex: THREE.CanvasTexture;
  wireMeshAlphaTex: THREE.CanvasTexture;
  sparkTex: THREE.CanvasTexture;
}

interface QuadrupedLegRig {
  index: number;
  sideSign: number; // -1 left (-X), +1 right (+X)
  frontSign: number; // +1 front (+Z), -1 rear (-Z)
  hipLocal: THREE.Vector3;
  restOffsetLocal: THREE.Vector3;
  braceOffsetLocal: THREE.Vector3;
  tuckOffsetLocal: THREE.Vector3;
  hipPivot: THREE.Group;
  femurPivot: THREE.Group;
  kneePivot: THREE.Group;
  footPivot: THREE.Group;
  pistonRod: THREE.Mesh;
  plantedWorld: THREE.Vector3;
  stepStartWorld: THREE.Vector3;
  stepTargetWorld: THREE.Vector3;
  stepProgress: number;
  isStepping: boolean;
  diagonalPair: 0 | 1;
}

interface LightningBolt {
  mesh: THREE.Mesh;
  positions: Float32Array;
  spine: Float32Array;
  material: THREE.MeshBasicMaterial;
  vertexCount: number;
  halfWidth: number;
  baseColor: THREE.Color;
}

interface SparkParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  r: number;
  g: number;
  b: number;
}

const FEMUR_LEN = 1.85;
const TIBIA_LEN = 2.22;
const ARC_PALETTE = [
  new THREE.Color(0xe024ff), // Electric magenta
  new THREE.Color(0xff1e42), // Crimson
  new THREE.Color(0xff8800), // Hot orange
];

let cachedSapperAssets: SharedSapperAssets | null = null;

function createHazardStripeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#E5AA14';
  ctx.fillRect(0, 0, 256, 64);

  ctx.fillStyle = '#181B20';
  for (let x = -64; x < 320; x += 36) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 18, 0);
    ctx.lineTo(x + 42, 64);
    ctx.lineTo(x + 24, 64);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle industrial wear/grime smudges
  ctx.fillStyle = 'rgba(18, 22, 28, 0.34)';
  for (let i = 0; i < 42; i++) {
    const sx = (i * 59) % 256;
    const sy = (i * 23) % 64;
    ctx.fillRect(sx, sy, 6 + (i % 10), 2 + (i % 4));
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createWarningTriangleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  // Dark weathered plate backing
  ctx.fillStyle = '#1D2128';
  ctx.fillRect(8, 8, 112, 112);
  ctx.strokeStyle = '#4B5563';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 112, 112);

  // Yellow high-voltage warning triangle
  ctx.beginPath();
  ctx.moveTo(64, 22);
  ctx.lineTo(108, 102);
  ctx.lineTo(20, 102);
  ctx.closePath();
  ctx.fillStyle = '#EAB308';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#14171D';
  ctx.stroke();

  // Crisp black lightning bolt glyph
  ctx.beginPath();
  ctx.moveTo(68, 42);
  ctx.lineTo(52, 70);
  ctx.lineTo(64, 70);
  ctx.lineTo(56, 94);
  ctx.lineTo(76, 64);
  ctx.lineTo(64, 64);
  ctx.closePath();
  ctx.fillStyle = '#14171D';
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWireMeshAlphaTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 2.5;
  const step = 16;
  for (let i = -256; i < 512; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 256, 256);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i + 256, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2.5);
  return tex;
}

function createSparkSpriteTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 28);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.32, 'rgba(255,190,255,0.82)');
  grad.addColorStop(0.7, 'rgba(255,50,120,0.28)');
  grad.addColorStop(1, 'rgba(255,20,60,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

function getSharedSapperAssets(): SharedSapperAssets {
  if (cachedSapperAssets) return cachedSapperAssets;

  // 1. Sloped Armored Front Chassis (extruded side profile centered along X)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(-1.18, -0.42);
  hullShape.lineTo(1.22, -0.42);
  hullShape.lineTo(1.52, -0.04);
  hullShape.lineTo(1.38, 0.42);
  hullShape.lineTo(0.42, 0.92);
  hullShape.lineTo(-0.88, 0.92);
  hullShape.lineTo(-1.26, 0.45);
  hullShape.closePath();

  const chassisHullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 1.84,
    bevelEnabled: true,
    bevelThickness: 0.14,
    bevelSize: 0.12,
    bevelSegments: 2,
  });
  // Rotate so shape +X becomes forward (+Z) and extrusion runs symmetrically along X
  chassisHullGeo.translate(0, 0, -0.92);
  chassisHullGeo.rotateY(-Math.PI / 2);

  const sideCheekGeo = new THREE.BoxGeometry(0.34, 0.72, 1.38);
  const hazardPanelGeo = new THREE.PlaneGeometry(1.12, 0.16);
  const decalPlaneGeo = new THREE.PlaneGeometry(0.34, 0.34);

  // 2. Front Tubular Roll-Bar / Chin Bumper
  const rollBarCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.72, -0.26, 1.32),
    new THREE.Vector3(-0.56, -0.48, 1.78),
    new THREE.Vector3(0.0, -0.5, 1.86),
    new THREE.Vector3(0.56, -0.48, 1.78),
    new THREE.Vector3(0.72, -0.26, 1.32),
  ]);
  const rollBarGeo = new THREE.TubeGeometry(rollBarCurve, 20, 0.055, 8, false);

  // 3. Thick Bundled High-Voltage Power Cables looping from chassis flanks into dorsal Tesla base
  const cableGeos: THREE.TubeGeometry[] = [];
  for (const side of [-1, 1]) {
    for (let c = 0; c < 3; c++) {
      const zOff = -0.28 - c * 0.18;
      const yDrop = -0.35 - c * 0.18;
      const xOut = side * (1.06 + c * 0.08);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.94, 0.24 - c * 0.09, zOff),
        new THREE.Vector3(xOut + side * 0.22, yDrop * 0.4, zOff - 0.52),
        new THREE.Vector3(side * (0.98 + c * 0.09), yDrop, -1.78 - c * 0.1),
        new THREE.Vector3(side * (0.48 + c * 0.12), 0.12 + c * 0.08, -2.05),
      ]);
      cableGeos.push(new THREE.TubeGeometry(curve, 16, 0.048, 7, false));
    }
  }

  // 4. Heavy Industrial Quadruped Leg Parts (aligned along +X for clean IK rotation)
  const femurShape = new THREE.Shape();
  femurShape.moveTo(0.0, -0.18);
  femurShape.lineTo(FEMUR_LEN * 0.25, -0.22);
  femurShape.lineTo(FEMUR_LEN * 0.88, -0.16);
  femurShape.lineTo(FEMUR_LEN, -0.1);
  femurShape.lineTo(FEMUR_LEN, 0.14);
  femurShape.lineTo(FEMUR_LEN * 0.72, 0.24);
  femurShape.lineTo(FEMUR_LEN * 0.15, 0.22);
  femurShape.lineTo(0.0, 0.16);
  femurShape.closePath();

  const femurGeo = new THREE.ExtrudeGeometry(femurShape, {
    depth: 0.34,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
  });
  femurGeo.translate(0, 0, -0.17);

  const tibiaGeo = new THREE.BoxGeometry(TIBIA_LEN * 0.86, 0.24, 0.28);
  tibiaGeo.translate(TIBIA_LEN * 0.43, 0, 0);

  const hipDrumGeo = new THREE.CylinderGeometry(0.28, 0.3, 0.46, 14);
  const kneeDrumGeo = new THREE.CylinderGeometry(0.25, 0.25, 0.42, 14);
  kneeDrumGeo.rotateX(Math.PI / 2);

  const pistonOuterGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.75, 10);
  pistonOuterGeo.rotateZ(Math.PI / 2);
  const pistonInnerGeo = new THREE.CylinderGeometry(0.042, 0.042, 0.78, 10);
  pistonInnerGeo.rotateZ(Math.PI / 2);

  const footProngGeo = new THREE.BoxGeometry(0.46, 0.14, 0.11);

  // 5. Rear Angled EMP Tesla Coil Sphere Containment Cage & Glowing Core
  const cageRibGeo = new THREE.TorusGeometry(1.52, 0.065, 8, 32);
  const cageCollarGeo = new THREE.TorusGeometry(0.95, 0.11, 10, 24);
  const wireMeshSphereGeo = new THREE.SphereGeometry(1.44, 24, 18);
  const coreSphereGeo = new THREE.SphereGeometry(0.86, 20, 16);
  const coreCoilGeo = new THREE.TorusGeometry(1.06, 0.1, 10, 28);

  // 6. EMP Shockwave Dome & Ground Pulse Ring + Ventral Hover Repulsor Ring
  const empDomeGeo = new THREE.SphereGeometry(1.0, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const empRingGeo = new THREE.RingGeometry(0.82, 1.0, 48);
  empRingGeo.rotateX(-Math.PI / 2);
  const repulsorRingGeo = new THREE.RingGeometry(0.45, 0.92, 28);
  repulsorRingGeo.rotateX(-Math.PI / 2);

  cachedSapperAssets = {
    chassisHullGeo,
    sideCheekGeo,
    hazardPanelGeo,
    decalPlaneGeo,
    rollBarGeo,
    cableGeos,
    femurGeo,
    tibiaGeo,
    hipDrumGeo,
    kneeDrumGeo,
    pistonOuterGeo,
    pistonInnerGeo,
    footProngGeo,
    cageRibGeo,
    cageCollarGeo,
    wireMeshSphereGeo,
    coreSphereGeo,
    coreCoilGeo,
    empDomeGeo,
    empRingGeo,
    repulsorRingGeo,
    hazardTex: createHazardStripeTexture(),
    warningDecalTex: createWarningTriangleTexture(),
    wireMeshAlphaTex: createWireMeshAlphaTexture(),
    sparkTex: createSparkSpriteTexture(),
  };
  return cachedSapperAssets;
}

/**
 * Standalone, ultra-detailed 60 FPS Three.js unit module for the specialized
 * OBSIDIAN EMP disrupter quadruped "SAPPER" (110 PV · Ground + intermittent EMP Hover-Leap).
 */
export class SapperModel {
  public readonly group = new THREE.Group();
  public readonly chassisGroup = new THREE.Group();
  public readonly fxWorldGroup = new THREE.Group();
  /** Exposed luminous rear Tesla core serving as the unit's 2.0× critical weak point */
  public readonly weakPointMesh: THREE.Mesh;

  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public yaw = 0;

  private readonly scaleFactor: number;
  private readonly gunmetalMat: THREE.MeshStandardMaterial;
  private readonly darkLimbMat: THREE.MeshStandardMaterial;
  private readonly chromeMat: THREE.MeshStandardMaterial;
  private readonly coreMat: THREE.MeshStandardMaterial;
  private readonly coilRingMat: THREE.MeshStandardMaterial;
  private readonly ledMat: THREE.MeshStandardMaterial;
  private readonly repulsorMat: THREE.MeshBasicMaterial;
  private readonly empDomeMat: THREE.MeshBasicMaterial;
  private readonly empRingMat: THREE.MeshBasicMaterial;

  private readonly cameraCluster: THREE.Group;
  private readonly teslaGroup: THREE.Group;
  private readonly ventralRepulsorMesh: THREE.Mesh;
  private readonly empDomeMesh: THREE.Mesh;
  private readonly empRingMesh: THREE.Mesh;
  private readonly teslaLight: THREE.PointLight | null = null;

  private readonly legs: QuadrupedLegRig[] = [];
  private readonly bolts: LightningBolt[] = [];
  private readonly radialArcs: LightningBolt[] = [];
  private readonly sparks: SparkParticle[] = [];
  private readonly sparkPoints: THREE.Points | null = null;
  private readonly sparkPositions: Float32Array;
  private readonly sparkColors: Float32Array;
  private readonly maxSparks: number;

  // Kinematic & state timers
  private time = 0;
  private arcRefreshTimer = 0;
  private sparkEmitAccum = 0;
  private legsInitialized = false;
  private gaitActivePair: 0 | 1 = 0;
  private chassisHeightOffset = 0;
  private currentHoverHeight = 0;
  private hoverLeapTimer = 0;
  private hoverLeapDuration = 3.2;

  // EMP Discharge timeline state
  private empActive = false;
  private empTimer = 0;
  private empDetonatedThisCycle = false;
  private empBlastProgress = 0;

  // Hit flash / FLIR state
  private hitFlashTimer = 0;
  private isFlir = false;

  // Reusable scratch vectors (zero per-frame allocations)
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpInvQuat = new THREE.Quaternion();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);

  constructor(options: SapperModelOptions = {}) {
    this.scaleFactor = options.scale ?? 1.0;
    const enableLight = options.enablePointLight ?? true;
    const arcCount = options.arcCount ?? 9;
    this.maxSparks = options.maxSparks ?? 42;

    const assets = getSharedSapperAssets();
    const pbr = getStealthPbrTextures();

    // ================= MATERIALS =================
    this.gunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x3e4756,
      map: pbr.map,
      normalMap: pbr.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: pbr.roughnessMap,
      roughness: 0.44,
      metalnessMap: pbr.metalnessMap,
      metalness: 0.68,
    });

    this.darkLimbMat = new THREE.MeshStandardMaterial({
      color: 0x2b3240,
      map: pbr.map,
      normalMap: pbr.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughness: 0.48,
      metalness: 0.72,
    });

    this.chromeMat = new THREE.MeshStandardMaterial({
      color: 0x9aa6b8,
      roughness: 0.24,
      metalness: 0.92,
    });

    const cableMat = new THREE.MeshStandardMaterial({
      color: 0x111419,
      roughness: 0.78,
      metalness: 0.28,
    });

    const hazardMat = new THREE.MeshStandardMaterial({
      map: assets.hazardTex,
      roughness: 0.52,
      metalness: 0.35,
    });

    const decalMat = new THREE.MeshStandardMaterial({
      map: assets.warningDecalTex,
      transparent: true,
      roughness: 0.5,
      metalness: 0.35,
    });

    const lensGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b1626,
      roughness: 0.08,
      metalness: 0.15,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });

    this.ledMat = new THREE.MeshStandardMaterial({
      color: 0x450610,
      emissive: 0xff1e42,
      emissiveIntensity: 4.0,
      roughness: 0.2,
    });

    this.coreMat = new THREE.MeshStandardMaterial({
      color: 0x520b14,
      emissive: 0xff2a4b,
      emissiveIntensity: 3.6,
      roughness: 0.22,
      metalness: 0.25,
    });

    this.coilRingMat = new THREE.MeshStandardMaterial({
      color: 0x3b130a,
      emissive: 0xff6218,
      emissiveIntensity: 2.6,
      roughness: 0.3,
      metalness: 0.65,
    });

    const wireMeshMat = new THREE.MeshStandardMaterial({
      color: 0x5c6678,
      alphaMap: assets.wireMeshAlphaTex,
      transparent: true,
      opacity: 0.72,
      roughness: 0.42,
      metalness: 0.82,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // ================= CHASSIS ASSEMBLY =================
    this.group.scale.setScalar(this.scaleFactor);
    this.chassisGroup.position.set(0, 1.75, 0);
    this.group.add(this.chassisGroup);

    const mainHull = new THREE.Mesh(assets.chassisHullGeo, this.gunmetalMat);
    mainHull.position.set(0, 0.12, 0.2);
    this.chassisGroup.add(mainHull);

    // Armored side cheek plates + yellow/black hazard stripes + HV decals
    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(assets.sideCheekGeo, this.gunmetalMat);
      cheek.position.set(side * 1.02, 0.08, 0.08);
      this.chassisGroup.add(cheek);

      const stripe = new THREE.Mesh(assets.hazardPanelGeo, hazardMat);
      stripe.position.set(side * 1.2, -0.16, 0.06);
      stripe.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.chassisGroup.add(stripe);

      const decal = new THREE.Mesh(assets.decalPlaneGeo, decalMat);
      decal.position.set(side * 1.2, 0.2, -0.18);
      decal.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.chassisGroup.add(decal);
    }

    // Front tubular roll-bar / bumper handle
    const rollBar = new THREE.Mesh(assets.rollBarGeo, this.darkLimbMat);
    this.chassisGroup.add(rollBar);

    // Multi-lens tactical camera cluster
    this.cameraCluster = new THREE.Group();
    this.cameraCluster.position.set(0, 0.16, 1.56);
    this.chassisGroup.add(this.cameraCluster);

    const sensorPlate = new THREE.Mesh(
      new THREE.BoxGeometry(1.16, 0.56, 0.24),
      this.darkLimbMat
    );
    this.cameraCluster.add(sensorPlate);

    // Central large optic housing + glass lens
    const mainBezel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.26, 0.24, 16),
      this.gunmetalMat
    );
    mainBezel.rotation.x = Math.PI / 2;
    mainBezel.position.set(0, 0.04, 0.12);
    this.cameraCluster.add(mainBezel);

    const mainLens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.17, 0.17, 0.26, 16),
      lensGlassMat
    );
    mainLens.rotation.x = Math.PI / 2;
    mainLens.position.set(0, 0.04, 0.13);
    this.cameraCluster.add(mainLens);

    // Glowing crimson status LED upper-right of central optic + additive halo
    const statusLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.075, 10, 8),
      this.ledMat
    );
    statusLed.position.set(0.32, 0.14, 0.2);
    this.cameraCluster.add(statusLed);

    const ledHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: assets.sparkTex,
        color: 0xff1e42,
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    ledHalo.position.set(0.32, 0.14, 0.23);
    ledHalo.scale.set(0.55, 0.55, 1);
    this.cameraCluster.add(ledHalo);

    // Secondary tactical lenses (left, right, lower)
    const secPositions: Array<[number, number, number, number]> = [
      [-0.56, 0.14, 0.08, 0.12],
      [-0.44, -0.14, 0.1, 0.11],
      [0.44, -0.1, 0.16, 0.14],
      [0.0, -0.22, 0.11, 0.09],
    ];
    for (const [sx, sy, sz, rad] of secPositions) {
      const pod = new THREE.Mesh(
        new THREE.CylinderGeometry(rad, rad * 1.1, 0.22, 12),
        this.darkLimbMat
      );
      pod.rotation.x = Math.PI / 2;
      pod.position.set(sx, sy, sz);
      this.cameraCluster.add(pod);

      const glass = new THREE.Mesh(
        new THREE.CylinderGeometry(rad * 0.72, rad * 0.72, 0.24, 10),
        lensGlassMat
      );
      glass.rotation.x = Math.PI / 2;
      glass.position.set(sx, sy, sz + 0.01);
      this.cameraCluster.add(glass);
    }

    // Thick bundled high-voltage power cables looping into rear Tesla assembly
    for (const geo of assets.cableGeos) {
      const cable = new THREE.Mesh(geo, cableMat);
      this.chassisGroup.add(cable);
    }

    // Ventral EMP Repulsor Ring (lights up during intermittent hover-flight!)
    this.repulsorMat = new THREE.MeshBasicMaterial({
      color: 0xe024ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ventralRepulsorMesh = new THREE.Mesh(
      assets.repulsorRingGeo,
      this.repulsorMat
    );
    this.ventralRepulsorMesh.position.set(0, -0.45, -0.15);
    this.chassisGroup.add(this.ventralRepulsorMesh);

    // ================= SIGNATURE REAR EMP TESLA COIL SPHERE =================
    this.teslaGroup = new THREE.Group();
    this.teslaGroup.position.set(0, 1.05, -1.68);
    this.teslaGroup.rotation.x = -0.56; // Iconic angled rear mounting from reference image
    this.chassisGroup.add(this.teslaGroup);

    // Base mounting collar bolted onto rear bulkhead
    const collar = new THREE.Mesh(assets.cageCollarGeo, this.gunmetalMat);
    collar.position.set(0, 0, 0.92);
    this.teslaGroup.add(collar);

    // 8 curved heavy metallic meridian containment ribs
    for (let r = 0; r < 8; r++) {
      const rib = new THREE.Mesh(assets.cageRibGeo, this.gunmetalMat);
      rib.rotation.y = (r / 8) * Math.PI;
      this.teslaGroup.add(rib);
    }
    // Equatorial reinforcing rib
    const eqRib = new THREE.Mesh(assets.cageRibGeo, this.darkLimbMat);
    eqRib.rotation.x = Math.PI / 2;
    this.teslaGroup.add(eqRib);

    // Fine wire-mesh spherical containment netting
    const wireMesh = new THREE.Mesh(assets.wireMeshSphereGeo, wireMeshMat);
    this.teslaGroup.add(wireMesh);

    // Inner layered crimson-orange glowing Tesla coils + central exposed core (weak point!)
    this.weakPointMesh = new THREE.Mesh(assets.coreSphereGeo, this.coreMat);
    this.teslaGroup.add(this.weakPointMesh);

    for (let k = -1; k <= 1; k++) {
      const coil = new THREE.Mesh(assets.coreCoilGeo, this.coilRingMat);
      coil.position.set(0, 0, k * 0.42);
      const scl = k === 0 ? 1.04 : 0.86;
      coil.scale.set(scl, scl, 1);
      this.teslaGroup.add(coil);
    }

    if (enableLight) {
      this.teslaLight = new THREE.PointLight(0xff2a6b, 22, 24, 1.5);
      this.teslaLight.position.set(0, 0.2, 0);
      this.teslaGroup.add(this.teslaLight);
    }

    // ================= LIVE CRACKLING TESLA LIGHTNING ARCS =================
    for (let i = 0; i < arcCount; i++) {
      const baseColor = ARC_PALETTE[i % ARC_PALETTE.length].clone();
      const bolt = this.createLightningBolt(13, baseColor, 0.055);
      this.teslaGroup.add(bolt.mesh);
      this.bolts.push(bolt);
    }

    // Radial EMP discharge lightning arcs (world-space, active during EMP blast)
    for (let i = 0; i < 6; i++) {
      const col = i % 2 === 0 ? new THREE.Color(0xe024ff) : new THREE.Color(0xff2a4b);
      const arc = this.createLightningBolt(11, col, 0.11 * this.scaleFactor);
      arc.mesh.visible = false;
      this.fxWorldGroup.add(arc.mesh);
      this.radialArcs.push(arc);
    }

    // ================= EMP SHOCKWAVE DOME & GROUND PULSE RING =================
    this.empDomeMat = new THREE.MeshBasicMaterial({
      color: 0xe024ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.empDomeMesh = new THREE.Mesh(assets.empDomeGeo, this.empDomeMat);
    this.empDomeMesh.visible = false;
    this.fxWorldGroup.add(this.empDomeMesh);

    this.empRingMat = new THREE.MeshBasicMaterial({
      color: 0xff1e42,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.empRingMesh = new THREE.Mesh(assets.empRingGeo, this.empRingMat);
    this.empRingMesh.visible = false;
    this.fxWorldGroup.add(this.empRingMesh);

    // ================= 4 HEAVY INDUSTRIAL QUADRUPED LEGS (IK) =================
    const legSpecs: Array<{
      sideSign: number;
      frontSign: number;
      hipLocal: [number, number, number];
      restLocal: [number, number, number];
      braceLocal: [number, number, number];
      tuckLocal: [number, number, number];
      pair: 0 | 1;
    }> = [
      // Front-Left
      {
        sideSign: -1,
        frontSign: 1,
        hipLocal: [-0.96, -0.08, 0.84],
        restLocal: [-2.35, 0, 1.95],
        braceLocal: [-2.95, 0, 2.35],
        tuckLocal: [-1.45, 0.95, 0.95],
        pair: 0,
      },
      // Front-Right
      {
        sideSign: 1,
        frontSign: 1,
        hipLocal: [0.96, -0.08, 0.84],
        restLocal: [2.35, 0, 1.95],
        braceLocal: [2.95, 0, 2.35],
        tuckLocal: [1.45, 0.95, 0.95],
        pair: 1,
      },
      // Rear-Left
      {
        sideSign: -1,
        frontSign: -1,
        hipLocal: [-0.96, -0.08, -0.78],
        restLocal: [-2.45, 0, -1.95],
        braceLocal: [-3.05, 0, -2.42],
        tuckLocal: [-1.5, 0.95, -0.95],
        pair: 1,
      },
      // Rear-Right
      {
        sideSign: 1,
        frontSign: -1,
        hipLocal: [0.96, -0.08, -0.78],
        restLocal: [2.45, 0, -1.95],
        braceLocal: [3.05, 0, -2.42],
        tuckLocal: [1.5, 0.95, -0.95],
        pair: 0,
      },
    ];

    legSpecs.forEach((spec, idx) => {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(...spec.hipLocal);
      this.chassisGroup.add(hipPivot);

      const hipDrum = new THREE.Mesh(assets.hipDrumGeo, this.darkLimbMat);
      hipPivot.add(hipDrum);

      const femurPivot = new THREE.Group();
      hipPivot.add(femurPivot);

      const femurMesh = new THREE.Mesh(assets.femurGeo, this.gunmetalMat);
      femurPivot.add(femurMesh);

      // Hydraulic piston cylinder + chrome actuator rod flanking the femur
      const pistonOuter = new THREE.Mesh(assets.pistonOuterGeo, this.darkLimbMat);
      pistonOuter.position.set(FEMUR_LEN * 0.34, -0.24, 0);
      femurPivot.add(pistonOuter);

      const pistonRod = new THREE.Mesh(assets.pistonInnerGeo, this.chromeMat);
      pistonRod.position.set(FEMUR_LEN * 0.66, -0.24, 0);
      femurPivot.add(pistonRod);

      // Knee hinge drum
      const kneePivot = new THREE.Group();
      kneePivot.position.set(FEMUR_LEN, 0, 0);
      femurPivot.add(kneePivot);

      const kneeDrum = new THREE.Mesh(assets.kneeDrumGeo, this.darkLimbMat);
      kneePivot.add(kneeDrum);

      const tibiaMesh = new THREE.Mesh(assets.tibiaGeo, this.darkLimbMat);
      kneePivot.add(tibiaMesh);

      // Small yellow hazard accent band near the ankle
      const ankleBand = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.26, 0.3),
        hazardMat
      );
      ankleBand.position.set(TIBIA_LEN * 0.68, 0, 0);
      kneePivot.add(ankleBand);

      // Dual-pronged industrial U-clamp foot at tip of tibia
      const footPivot = new THREE.Group();
      footPivot.position.set(TIBIA_LEN, 0, 0);
      kneePivot.add(footPivot);

      const footBridge = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.24, 0.36),
        this.gunmetalMat
      );
      footBridge.position.set(0, 0.14, 0);
      footPivot.add(footBridge);

      const prongL = new THREE.Mesh(assets.footProngGeo, this.darkLimbMat);
      prongL.position.set(0.08, 0.06, -0.14);
      footPivot.add(prongL);

      const prongR = new THREE.Mesh(assets.footProngGeo, this.darkLimbMat);
      prongR.position.set(0.08, 0.06, 0.14);
      footPivot.add(prongR);

      this.legs.push({
        index: idx,
        sideSign: spec.sideSign,
        frontSign: spec.frontSign,
        hipLocal: new THREE.Vector3(...spec.hipLocal),
        restOffsetLocal: new THREE.Vector3(...spec.restLocal),
        braceOffsetLocal: new THREE.Vector3(...spec.braceLocal),
        tuckOffsetLocal: new THREE.Vector3(...spec.tuckLocal),
        hipPivot,
        femurPivot,
        kneePivot,
        footPivot,
        pistonRod,
        plantedWorld: new THREE.Vector3(),
        stepStartWorld: new THREE.Vector3(),
        stepTargetWorld: new THREE.Vector3(),
        stepProgress: 1,
        isStepping: false,
        diagonalPair: spec.pair,
      });
    });

    // ================= ELECTRIC SPARK PARTICLES =================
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
        size: 0.42 * this.scaleFactor,
        map: assets.sparkTex,
        vertexColors: true,
        transparent: true,
        opacity: 0.94,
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
          age: 0,
          life: 0.4,
          r: 1,
          g: 0.3,
          b: 0.9,
        });
      }
    }

    this.regenerateTeslaArcs(1.0);
  }

  private createLightningBolt(
    vertexCount: number,
    baseColor: THREE.Color,
    halfWidth: number
  ): LightningBolt {
    // Two crossed ribbon strips (4 verts per spine point) for crisp thickness from every 360° angle
    const positions = new Float32Array(vertexCount * 4 * 3);
    const spine = new Float32Array(vertexCount * 3);
    const indices: number[] = [];
    for (let i = 0; i < vertexCount - 1; i++) {
      const base = i * 4;
      const next = (i + 1) * 4;
      // Ribbon plane A (verts 0, 1)
      indices.push(base, base + 1, next, base + 1, next + 1, next);
      // Orthogonal ribbon plane B (verts 2, 3)
      indices.push(base + 2, base + 3, next + 2, base + 3, next + 3, next + 2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    const material = new THREE.MeshBasicMaterial({
      color: baseColor.clone(),
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    return { mesh, positions, spine, material, vertexCount, halfWidth, baseColor };
  }

  private writeRibbonBoltGeometry(bolt: LightningBolt, widthScale: number): void {
    const n = bolt.vertexCount;
    const sp = bolt.spine;
    const pos = bolt.positions;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      // Taper ends cleanly into glowing pinpoint arcs
      const hw = bolt.halfWidth * widthScale * (0.35 + Math.sin(t * Math.PI) * 0.9);
      const px = sp[i * 3];
      const py = sp[i * 3 + 1];
      const pz = sp[i * 3 + 2];

      const prevIdx = Math.max(0, i - 1) * 3;
      const nextIdx = Math.min(n - 1, i + 1) * 3;
      let tx = sp[nextIdx] - sp[prevIdx];
      let ty = sp[nextIdx + 1] - sp[prevIdx + 1];
      let tz = sp[nextIdx + 2] - sp[prevIdx + 2];
      const len = Math.hypot(tx, ty, tz) || 1;
      tx /= len;
      ty /= len;
      tz /= len;

      // Build two orthogonal side vectors (u, v) perpendicular to bolt tangent
      let ux = -tz;
      let uy = 0;
      let uz = tx;
      let uLen = Math.hypot(ux, uy, uz);
      if (uLen < 0.05) {
        ux = 1;
        uy = 0;
        uz = 0;
        uLen = 1;
      }
      ux /= uLen;
      uy /= uLen;
      uz /= uLen;

      const vx = ty * uz - tz * uy;
      const vy = tz * ux - tx * uz;
      const vz = tx * uy - ty * ux;

      const out = i * 12;
      pos[out] = px - ux * hw;
      pos[out + 1] = py - uy * hw;
      pos[out + 2] = pz - uz * hw;

      pos[out + 3] = px + ux * hw;
      pos[out + 4] = py + uy * hw;
      pos[out + 5] = pz + uz * hw;

      pos[out + 6] = px - vx * hw;
      pos[out + 7] = py - vy * hw;
      pos[out + 8] = pz - vz * hw;

      pos[out + 9] = px + vx * hw;
      pos[out + 10] = py + vy * hw;
      pos[out + 11] = pz + vz * hw;
    }
    (bolt.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate =
      true;
  }

  /**
   * Triggers a fresh EMP overcharge & shockwave discharge sequence.
   */
  public triggerEmpDischarge(): void {
    this.empActive = true;
    this.empTimer = 0;
    this.empDetonatedThisCycle = false;
    this.empBlastProgress = 0;
  }

  /**
   * Triggers an intermittent short-hop EMP hover-flight leap.
   */
  public triggerHoverLeap(duration = 3.2): void {
    this.hoverLeapTimer = 0.72;
    this.hoverLeapDuration = duration;
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.16;
  }

  public setFlirMode(flir: boolean): void {
    this.isFlir = flir;
    if (flir) {
      this.gunmetalMat.color.setHex(0x6b6b6b);
      this.gunmetalMat.emissive.setHex(0x3a2010);
      this.gunmetalMat.emissiveIntensity = 0.55;
      this.coreMat.emissive.setHex(0xfff4d6);
      this.coreMat.emissiveIntensity = 5.5;
    } else {
      this.gunmetalMat.color.setHex(0x3e4756);
      this.gunmetalMat.emissive.setHex(0x000000);
      this.gunmetalMat.emissiveIntensity = 0;
      this.coreMat.emissive.setHex(0xff2a4b);
      this.coreMat.emissiveIntensity = 3.6;
    }
  }

  public getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.weakPointMesh.getWorldPosition(out);
  }

  public resetLegPlanting(getGroundHeight?: (x: number, z: number) => number): void {
    this.legsInitialized = false;
    this.ensureLegsPlanted(getGroundHeight);
  }

  private ensureLegsPlanted(getGroundHeight?: (x: number, z: number) => number): void {
    if (this.legsInitialized) return;
    this.legsInitialized = true;
    this.tmpQuat.setFromAxisAngle(this.tmpUp, this.yaw);

    for (const leg of this.legs) {
      this.tmpVecA
        .copy(leg.restOffsetLocal)
        .multiplyScalar(this.scaleFactor)
        .applyQuaternion(this.tmpQuat)
        .add(this.position);
      this.tmpVecA.y = getGroundHeight
        ? getGroundHeight(this.tmpVecA.x, this.tmpVecA.z)
        : this.position.y;
      leg.plantedWorld.copy(this.tmpVecA);
      leg.stepStartWorld.copy(this.tmpVecA);
      leg.stepTargetWorld.copy(this.tmpVecA);
      leg.isStepping = false;
      leg.stepProgress = 1;
    }
  }

  /**
   * Main standalone showcase update with 5+ interactive states:
   * IDLE, WALK, EMP_DISCHARGE, SHORT_CIRCUIT, FOLLOW_CURSOR, HOVER_LEAP.
   */
  public update(
    dt: number,
    state: SapperState,
    options: SapperUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const walkSpeed = options.walkSpeed ?? 1.0;
    const arcIntensity = options.arcIntensity ?? 1.0;
    const getGroundHeight = options.getGroundHeight;
    const phaseOffset = options.phaseOffset ?? 0;

    this.time += safeDt;
    this.ensureLegsPlanted(getGroundHeight);

    const groundY = getGroundHeight
      ? getGroundHeight(this.position.x, this.position.z)
      : 0;

    // Reset EMP state cleanly when leaving EMP_DISCHARGE
    if (state !== 'EMP_DISCHARGE' && this.empActive && this.empTimer > 2.8) {
      this.empActive = false;
    }

    let targetHover = 0;
    let stanceMode: 'normal' | 'brace' | 'tuck' = 'normal';
    let overchargeLevel = 0;
    let bodyJitter = 0;

    // ================= 1. LOCOMOTION & STATE MACHINE =================
    if (state === 'IDLE') {
      this.velocity.multiplyScalar(Math.exp(-8 * safeDt));
      this.chassisHeightOffset =
        Math.sin(this.time * 2.2 + phaseOffset) * 0.055;
      // Subtle tactical camera cluster scanning
      this.cameraCluster.rotation.y =
        Math.sin(this.time * 1.15 + phaseOffset) * 0.24;
      this.cameraCluster.rotation.x =
        Math.sin(this.time * 0.7 + phaseOffset) * 0.08;
    } else if (state === 'WALK') {
      const patrolRadius = options.patrolRadius ?? 10.5;
      const baseSpeed = 4.2 * walkSpeed;
      // Smooth wide figure-loop around the street intersection so the Sapper stays hero-framed
      const desiredYaw =
        this.yaw + (baseSpeed / Math.max(4.5, patrolRadius)) * safeDt;
      this.yaw = desiredYaw;
      this.velocity.set(
        Math.sin(this.yaw) * baseSpeed,
        0,
        Math.cos(this.yaw) * baseSpeed
      );
      this.position.x += this.velocity.x * safeDt;
      this.position.z += this.velocity.z * safeDt;
      this.position.y = getGroundHeight
        ? getGroundHeight(this.position.x, this.position.z)
        : 0;
      this.cameraCluster.rotation.y = Math.sin(this.time * 2.4) * 0.14;
      this.cameraCluster.rotation.x = 0;
    } else if (state === 'FOLLOW_CURSOR') {
      const target = options.cursorTarget;
      if (target) {
        const dx = target.x - this.position.x;
        const dz = target.z - this.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 1.3) {
          const desiredYaw = Math.atan2(dx, dz);
          const diff = normalizeAngle(desiredYaw - this.yaw);
          this.yaw += diff * Math.min(1, safeDt * 4.5);

          const moveSpd = Math.min(5.2 * walkSpeed, dist * 1.6);
          const align = Math.max(0.2, Math.cos(diff));
          this.velocity.set(
            Math.sin(this.yaw) * moveSpd * align,
            0,
            Math.cos(this.yaw) * moveSpd * align
          );
          this.position.x += this.velocity.x * safeDt;
          this.position.z += this.velocity.z * safeDt;
          this.position.y = getGroundHeight
            ? getGroundHeight(this.position.x, this.position.z)
            : 0;
        } else {
          this.velocity.multiplyScalar(Math.exp(-10 * safeDt));
        }
      }
      this.cameraCluster.rotation.y *= Math.exp(-5 * safeDt);
    } else if (state === 'EMP_DISCHARGE') {
      this.velocity.multiplyScalar(Math.exp(-12 * safeDt));
      if (!this.empActive) {
        this.triggerEmpDischarge();
      }
      this.empTimer += safeDt;
      if (this.empTimer < 1.2) {
        // 1.2s Overcharge: crouch low, widen legs into heavy bracing stance, rapid vibration
        stanceMode = 'brace';
        const p = this.empTimer / 1.2;
        overchargeLevel = p;
        this.chassisHeightOffset = -0.44 * Math.min(1, p * 1.8);
        bodyJitter = 0.025 + p * 0.065;
      } else if (this.empTimer < 2.6) {
        // Detonation & Shockwave Expansion
        stanceMode = 'brace';
        if (!this.empDetonatedThisCycle) {
          this.empDetonatedThisCycle = true;
          this.spawnSparkBurst(26, 1.8);
          options.onEmpDetonate?.(this.position.clone(), 16 * this.scaleFactor);
        }
        this.empBlastProgress = Math.min(1, (this.empTimer - 1.2) / 1.15);
        overchargeLevel = Math.max(0, 1 - this.empBlastProgress * 1.2);
        this.chassisHeightOffset =
          -0.44 * (1 - Math.min(1, (this.empTimer - 1.5) / 1.0));
        bodyJitter = 0.04 * (1 - this.empBlastProgress);
      } else if (this.empTimer > 3.6) {
        // Loop cleanly in showcase when staying on EMP_DISCHARGE
        this.triggerEmpDischarge();
      } else {
        this.chassisHeightOffset *= Math.exp(-6 * safeDt);
      }
    } else if (state === 'SHORT_CIRCUIT') {
      this.velocity.multiplyScalar(Math.exp(-10 * safeDt));
      bodyJitter = 0.085;
      this.chassisHeightOffset =
        -0.14 + Math.sin(this.time * 28.0 + phaseOffset) * 0.09;
      this.cameraCluster.rotation.y = (Math.random() - 0.5) * 0.5;
      overchargeLevel = 0.4 + Math.random() * 0.6;
      if (Math.random() < safeDt * 14) {
        this.spawnSparkBurst(5, 1.1);
      }
    } else if (state === 'HOVER_LEAP') {
      // Sapper walks heavily on the ground and performs periodic ballistic hydraulic jumps ("marche mais saute par moment")!
      this.hoverLeapTimer += safeDt;
      const cycle = ((this.hoverLeapTimer + phaseOffset * 0.35) % 3.6) / 3.6;
      const jump = computeBallisticJumpProfile(cycle, 0.14, 0.44, 0.12);

      targetHover = jump.altitudeNorm * 5.8;
      if (jump.phase === 'crouch') {
        stanceMode = 'brace';
        this.chassisHeightOffset = jump.crouchOffset * 0.48;
        overchargeLevel = 0.5;
      } else if (jump.phase === 'airborne') {
        stanceMode = 'tuck';
        overchargeLevel = 0.72;
      } else if (jump.phase === 'land') {
        stanceMode = 'brace';
        this.chassisHeightOffset = jump.crouchOffset * 0.42;
        if (Math.random() < safeDt * 18) {
          this.spawnSparkBurst(3, 0.85);
        }
      } else {
        stanceMode = 'normal';
        this.chassisHeightOffset = 0;
      }

      const speed =
        (jump.phase === 'airborne' ? 9.4 : jump.phase === 'crouch' ? 1.1 : 3.6) *
        walkSpeed;
      const patrolRadius = options.patrolRadius ?? 11.5;
      this.yaw += (speed / Math.max(5, patrolRadius)) * safeDt;
      this.velocity.set(
        Math.sin(this.yaw) * speed,
        0,
        Math.cos(this.yaw) * speed
      );
      this.position.x += this.velocity.x * safeDt;
      this.position.z += this.velocity.z * safeDt;
      this.position.y = getGroundHeight
        ? getGroundHeight(this.position.x, this.position.z)
        : 0;
    }

    // Crisp jump tracking without sluggish floating lag
    this.currentHoverHeight +=
      (targetHover - this.currentHoverHeight) * (1 - Math.exp(-16.0 * safeDt));

    this.applyGroupTransformAndAnimation(
      safeDt,
      groundY,
      stanceMode,
      overchargeLevel,
      bodyJitter,
      arcIntensity,
      state === 'SHORT_CIRCUIT',
      getGroundHeight,
      options.empTargetWorldPos ?? null
    );
  }

  /**
   * Direct external pose synchronization for Protocole AEGIS `GameEngine.ts`,
   * preserving full 2-bone IK foot planting on Parisian streets, intermittent EMP hover-flight,
   * and live crackling Tesla arcs & EMP shockwave bursts.
   */
  public syncExternalPose(
    x: number,
    groundY: number,
    z: number,
    vx: number,
    vz: number,
    yaw: number,
    hoverAltitude: number,
    empCharging: boolean,
    empDetonateNow: boolean,
    dt: number,
    getGroundHeight?: (wx: number, wz: number) => number,
    empTargetPos?: THREE.Vector3 | null
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.time += safeDt;
    this.position.set(x, groundY, z);
    this.velocity.set(vx, 0, vz);
    this.yaw = yaw;
    this.ensureLegsPlanted(getGroundHeight);

    this.currentHoverHeight +=
      (hoverAltitude - this.currentHoverHeight) * (1 - Math.exp(-8 * safeDt));

    if (empDetonateNow) {
      this.empActive = true;
      this.empTimer = 1.21;
      this.empDetonatedThisCycle = true;
      this.empBlastProgress = 0.01;
      this.spawnSparkBurst(18, 1.6);
    } else if (this.empActive) {
      this.empTimer += safeDt;
      this.empBlastProgress = Math.min(1, (this.empTimer - 1.2) / 1.05);
      if (this.empBlastProgress >= 1) {
        this.empActive = false;
      }
    }

    const stance: 'normal' | 'brace' | 'tuck' =
      this.currentHoverHeight > 1.2
        ? 'tuck'
        : empCharging
          ? 'brace'
          : 'normal';
    const overcharge = empCharging ? 0.85 : this.currentHoverHeight > 1.2 ? 0.55 : 0;
    const jitter = empCharging ? 0.045 : 0;

    this.applyGroupTransformAndAnimation(
      safeDt,
      groundY,
      stance,
      overcharge,
      jitter,
      1.0,
      false,
      getGroundHeight,
      empTargetPos ?? null
    );
  }

  private applyGroupTransformAndAnimation(
    dt: number,
    groundY: number,
    stanceMode: 'normal' | 'brace' | 'tuck',
    overchargeLevel: number,
    bodyJitter: number,
    arcIntensity: number,
    isShortCircuit: boolean,
    getGroundHeight?: (x: number, z: number) => number,
    empTargetWorldPos: THREE.Vector3 | null = null
  ): void {
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const isAirborne = this.currentHoverHeight > 0.65;

    // Position root group
    this.group.position.set(
      this.position.x,
      groundY + this.currentHoverHeight,
      this.position.z
    );
    this.group.rotation.set(0, this.yaw, 0);

    // Weighty body sway + jitter carrying heavy dorsal Tesla sphere
    const swayRoll = isAirborne
      ? Math.sin(this.time * 3.1) * 0.06
      : Math.sin(this.time * 5.2) * Math.min(0.06, speed * 0.012);
    const swayPitch = isAirborne
      ? Math.min(0.18, speed * 0.018)
      : Math.cos(this.time * 5.2) * Math.min(0.04, speed * 0.008) -
        (stanceMode === 'brace' ? 0.1 : 0);

    const jx = bodyJitter > 0 ? (Math.random() - 0.5) * bodyJitter : 0;
    const jy = bodyJitter > 0 ? (Math.random() - 0.5) * bodyJitter : 0;
    const jz = bodyJitter > 0 ? (Math.random() - 0.5) * bodyJitter : 0;

    this.chassisGroup.position.set(
      jx,
      1.75 + this.chassisHeightOffset + jy,
      jz
    );
    this.chassisGroup.rotation.set(swayPitch, 0, swayRoll);

    // Ventral EMP Repulsor ring glow during hover-flight
    if (this.currentHoverHeight > 0.25) {
      const hoverNorm = Math.min(1, this.currentHoverHeight / 3.5);
      this.repulsorMat.opacity =
        hoverNorm * (0.65 + Math.sin(this.time * 32) * 0.22);
      const rScale = 0.85 + hoverNorm * 0.55 + Math.sin(this.time * 40) * 0.08;
      this.ventralRepulsorMesh.scale.set(rScale, rScale, 1);
    } else {
      this.repulsorMat.opacity = 0;
    }

    // ================= 2. 2-BONE ANALYTICAL IK QUADRUPED GAIT =================
    this.updateQuadrupedLegsIK(
      dt,
      speed,
      stanceMode,
      isAirborne,
      isShortCircuit,
      getGroundHeight
    );

    // ================= 3. TESLA CORE GLOW, LIGHT & CRACKLING ARCS =================
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    }

    const pulse = 0.88 + Math.sin(this.time * 16) * 0.12;
    const coreEnergy =
      (3.5 + overchargeLevel * 4.2 + (this.hitFlashTimer > 0 ? 3.5 : 0)) *
      pulse;
    this.coreMat.emissiveIntensity = this.isFlir ? coreEnergy * 1.35 : coreEnergy;
    this.coilRingMat.emissiveIntensity = (2.4 + overchargeLevel * 3.4) * pulse;
    this.ledMat.emissiveIntensity =
      isShortCircuit && Math.random() > 0.45 ? 0.2 : 3.8 + overchargeLevel * 3.0;

    if (this.teslaLight) {
      const flicker = 0.8 + Math.random() * 0.4;
      this.teslaLight.intensity =
        (16 + overchargeLevel * 38) * Math.max(0.4, arcIntensity) * flicker;
      this.teslaLight.color.setHex(
        overchargeLevel > 0.35 ? 0xe024ff : 0xff2a5a
      );
    }

    // Refresh jagged 3D lightning arcs every ~45 ms (faster during overcharge!)
    this.arcRefreshTimer += dt;
    const refreshPeriod = overchargeLevel > 0.3 ? 0.032 : 0.048;
    if (this.arcRefreshTimer >= refreshPeriod) {
      this.arcRefreshTimer = 0;
      this.regenerateTeslaArcs(
        arcIntensity * (1 + overchargeLevel * 1.15)
      );
    }

    // ================= 4. EMP SHOCKWAVE DOME & RADIAL LIGHTNING =================
    this.updateEmpShockwaveVfx(empTargetWorldPos);

    // ================= 5. INTERMITTENT ELECTRIC SPARK PARTICLES =================
    this.sparkEmitAccum += dt * (4.5 + overchargeLevel * 22) * arcIntensity;
    if (this.sparkEmitAccum >= 1) {
      const count = Math.min(4, Math.floor(this.sparkEmitAccum));
      this.sparkEmitAccum -= count;
      this.spawnSparkBurst(count, 0.9 + overchargeLevel * 0.9);
    }
    this.updateSparks(dt, groundY);
  }

  private updateQuadrupedLegsIK(
    dt: number,
    speed: number,
    stanceMode: 'normal' | 'brace' | 'tuck',
    isAirborne: boolean,
    isShortCircuit: boolean,
    getGroundHeight?: (x: number, z: number) => number
  ): void {
    this.tmpQuat.setFromAxisAngle(this.tmpUp, this.yaw);
    this.tmpInvQuat.copy(this.tmpQuat).invert();

    // Check if any leg in current pair is still stepping
    const anyStepping = this.legs.some((l) => l.isStepping);

    // Compute desired rest foot positions in world space and trigger diagonal gait steps
    const stepThreshold = (stanceMode === 'brace' ? 0.35 : 0.72) * this.scaleFactor;
    const stepSpeed = Math.max(3.6, speed * 1.15 + 2.8);

    if (!isAirborne && !anyStepping) {
      // Check if active diagonal pair exceeds stride threshold
      let needStep = false;
      for (const leg of this.legs) {
        if (leg.diagonalPair !== this.gaitActivePair) continue;
        const baseOffset =
          stanceMode === 'brace' ? leg.braceOffsetLocal : leg.restOffsetLocal;
        this.tmpVecA
          .copy(baseOffset)
          .multiplyScalar(this.scaleFactor)
          .applyQuaternion(this.tmpQuat)
          .add(this.position);
        const distSq =
          (this.tmpVecA.x - leg.plantedWorld.x) ** 2 +
          (this.tmpVecA.z - leg.plantedWorld.z) ** 2;
        if (distSq > stepThreshold * stepThreshold) {
          needStep = true;
          break;
        }
      }

      if (needStep) {
        const leadTime = 0.22;
        for (const leg of this.legs) {
          if (leg.diagonalPair !== this.gaitActivePair) continue;
          const baseOffset =
            stanceMode === 'brace' ? leg.braceOffsetLocal : leg.restOffsetLocal;
          this.tmpVecA
            .copy(baseOffset)
            .multiplyScalar(this.scaleFactor)
            .applyQuaternion(this.tmpQuat)
            .add(this.position);
          this.tmpVecA.x += this.velocity.x * leadTime;
          this.tmpVecA.z += this.velocity.z * leadTime;
          this.tmpVecA.y = getGroundHeight
            ? getGroundHeight(this.tmpVecA.x, this.tmpVecA.z)
            : this.position.y;

          leg.stepStartWorld.copy(leg.plantedWorld);
          leg.stepTargetWorld.copy(this.tmpVecA);
          leg.stepProgress = 0;
          leg.isStepping = true;
        }
        this.gaitActivePair = this.gaitActivePair === 0 ? 1 : 0;
      }
    }

    // Solve 2-Bone Analytical IK for each leg!
    for (const leg of this.legs) {
      let localTargetX = 0;
      let localTargetY = 0;
      let localTargetZ = 0;

      if (isAirborne || stanceMode === 'tuck') {
        // Tuck legs sleekly beneath chassis during EMP hover-flight
        const tuckSwing = Math.sin(this.time * 4.5 + leg.index * 1.4) * 0.14;
        localTargetX = leg.tuckOffsetLocal.x;
        localTargetY = -1.25 + tuckSwing;
        localTargetZ = leg.tuckOffsetLocal.z;
        // Keep plantedWorld synchronized underneath so landing immediately plants cleanly
        this.tmpVecA
          .copy(leg.restOffsetLocal)
          .multiplyScalar(this.scaleFactor)
          .applyQuaternion(this.tmpQuat)
          .add(this.position);
        this.tmpVecA.y = getGroundHeight
          ? getGroundHeight(this.tmpVecA.x, this.tmpVecA.z)
          : this.position.y;
        leg.plantedWorld.copy(this.tmpVecA);
        leg.isStepping = false;
      } else {
        if (leg.isStepping) {
          leg.stepProgress = Math.min(1, leg.stepProgress + dt * stepSpeed);
          const p = leg.stepProgress;
          // Parabolic foot lift: Math.sin(progress * Math.PI) * stepHeight
          const stepHeight = 0.72 * this.scaleFactor;
          leg.plantedWorld.lerpVectors(
            leg.stepStartWorld,
            leg.stepTargetWorld,
            p
          );
          leg.plantedWorld.y += Math.sin(p * Math.PI) * stepHeight;
          if (p >= 1) {
            leg.plantedWorld.copy(leg.stepTargetWorld);
            leg.isStepping = false;
          }
        } else {
          // Safeguard: teleport foot if unit jumped far externally
          const maxDrag = 4.5 * this.scaleFactor;
          if (
            leg.plantedWorld.distanceToSquared(this.position) >
            maxDrag * maxDrag
          ) {
            this.tmpVecA
              .copy(leg.restOffsetLocal)
              .multiplyScalar(this.scaleFactor)
              .applyQuaternion(this.tmpQuat)
              .add(this.position);
            this.tmpVecA.y = getGroundHeight
              ? getGroundHeight(this.tmpVecA.x, this.tmpVecA.z)
              : this.position.y;
            leg.plantedWorld.copy(this.tmpVecA);
          }
        }

        // Convert world-space foot position into chassisGroup-local space
        this.tmpVecB
          .copy(leg.plantedWorld)
          .sub(this.group.position)
          .divideScalar(this.scaleFactor)
          .applyQuaternion(this.tmpInvQuat);

        localTargetX = this.tmpVecB.x - this.chassisGroup.position.x;
        localTargetY = this.tmpVecB.y - this.chassisGroup.position.y;
        localTargetZ = this.tmpVecB.z - this.chassisGroup.position.z;

        if (isShortCircuit) {
          localTargetX += (Math.random() - 0.5) * 0.26;
          localTargetY += Math.max(0, Math.sin(this.time * 36 + leg.index * 2.1)) * 0.35;
          localTargetZ += (Math.random() - 0.5) * 0.26;
        }
      }

      const sol = solveTwoBoneLegIK({
        hipX: leg.hipLocal.x,
        hipY: leg.hipLocal.y,
        hipZ: leg.hipLocal.z,
        targetX: localTargetX,
        targetY: localTargetY,
        targetZ: localTargetZ,
        femurLength: FEMUR_LEN,
        tibiaLength: TIBIA_LEN,
        bendUp: true,
      });

      leg.hipPivot.rotation.y = sol.hipYaw;
      leg.femurPivot.rotation.z = sol.femurPitch;
      leg.kneePivot.rotation.z = sol.kneePitch;
      // Keep dual-pronged industrial foot clamp oriented cleanly toward the ground
      leg.footPivot.rotation.z = -(sol.femurPitch + sol.kneePitch);

      // Subtle hydraulic piston stroke coupled to knee flexion angle
      const flexNorm = THREE.MathUtils.clamp((-sol.kneePitch - 1.1) / 1.4, -0.3, 0.3);
      leg.pistonRod.position.x = FEMUR_LEN * 0.64 + flexNorm * 0.26;
    }
  }

  private regenerateTeslaArcs(intensity: number): void {
    const activeBoltCount = Math.max(
      3,
      Math.min(this.bolts.length, Math.round(this.bolts.length * Math.min(1, intensity)))
    );

    for (let b = 0; b < this.bolts.length; b++) {
      const bolt = this.bolts[b];
      if (b >= activeBoltCount) {
        bolt.mesh.visible = false;
        continue;
      }
      bolt.mesh.visible = true;
      bolt.material.opacity = Math.min(1.0, (0.78 + Math.random() * 0.22) * Math.min(1.3, intensity));

      // Half the bolts arc dramatically OVER the outer metallic ribs; half leap from core -> outer cage!
      const exteriorArc = b % 2 === 0;
      const a1 = Math.random() * Math.PI * 2;
      const e1 = (Math.random() - 0.45) * Math.PI * 0.82;
      const rStart = exteriorArc ? 1.54 : 0.85;
      const sx = Math.cos(e1) * Math.cos(a1) * rStart;
      const sy = Math.sin(e1) * rStart;
      const sz = Math.cos(e1) * Math.sin(a1) * rStart;

      const a2 = a1 + (Math.random() > 0.5 ? 1 : -1) * (0.9 + Math.random() * 1.45);
      const e2 = e1 + (Math.random() - 0.5) * 1.15;
      const rEnd = 1.58 + Math.random() * 0.34;
      const ex = Math.cos(e2) * Math.cos(a2) * rEnd;
      const ey = Math.sin(e2) * rEnd;
      const ez = Math.cos(e2) * Math.sin(a2) * rEnd;

      const jitterAmp = 0.26 + Math.min(0.32, intensity * 0.16);
      const sp = bolt.spine;
      const n = bolt.vertexCount;

      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const envelope = Math.sin(t * Math.PI);
        let px = sx + (ex - sx) * t;
        let py = sy + (ey - sy) * t;
        let pz = sz + (ez - sz) * t;
        // Bow exterior bolts cleanly outward around the cage ribs so lightning dances over the sphere!
        if (exteriorArc) {
          const curR = Math.hypot(px, py, pz) || 1;
          const targetR = 1.62 + envelope * (0.32 + intensity * 0.14);
          const push = targetR / curR;
          px *= push;
          py *= push;
          pz *= push;
        }
        sp[i * 3] = px + (Math.random() - 0.5) * jitterAmp * envelope;
        sp[i * 3 + 1] = py + (Math.random() - 0.5) * jitterAmp * envelope;
        sp[i * 3 + 2] = pz + (Math.random() - 0.5) * jitterAmp * envelope;
      }
      this.writeRibbonBoltGeometry(bolt, 0.85 + Math.min(0.65, intensity * 0.35));
    }
  }

  private updateEmpShockwaveVfx(empTargetWorldPos: THREE.Vector3 | null): void {
    const showBlast =
      this.empActive &&
      this.empDetonatedThisCycle &&
      this.empBlastProgress > 0 &&
      this.empBlastProgress < 1;

    if (!showBlast) {
      this.empDomeMesh.visible = false;
      this.empRingMesh.visible = false;
      for (const arc of this.radialArcs) arc.mesh.visible = false;
      return;
    }

    const p = this.empBlastProgress;
    const easeOut = 1 - Math.pow(1 - p, 2.4);
    const maxRadius = 17.5 * this.scaleFactor;
    const curRadius = 1.6 * this.scaleFactor + easeOut * maxRadius;
    const fade = Math.max(0, 1 - p * 1.05);

    this.empDomeMesh.visible = true;
    this.empDomeMesh.position.set(
      this.position.x,
      this.position.y + 0.1,
      this.position.z
    );
    this.empDomeMesh.scale.setScalar(curRadius);
    this.empDomeMat.opacity = fade * 0.42;

    this.empRingMesh.visible = true;
    this.empRingMesh.position.set(
      this.position.x,
      this.position.y + 0.22,
      this.position.z
    );
    this.empRingMesh.scale.setScalar(curRadius * 1.04);
    this.empRingMat.opacity = fade * 0.92;

    // Radial crackling volumetric ribbon lightning tendrils fanning outward & zapping the mock turret!
    this.getWeakPointWorldPosition(this.tmpVecC);
    for (let i = 0; i < this.radialArcs.length; i++) {
      const arc = this.radialArcs[i];
      arc.mesh.visible = fade > 0.12;
      arc.material.opacity = fade * 0.96;

      let tx: number;
      let ty: number;
      let tz: number;
      if (i < 2 && empTargetWorldPos) {
        tx = empTargetWorldPos.x + (Math.random() - 0.5) * 0.9;
        ty = empTargetWorldPos.y + 1.2 + (Math.random() - 0.5) * 0.8;
        tz = empTargetWorldPos.z + (Math.random() - 0.5) * 0.9;
      } else {
        const ang = (i / this.radialArcs.length) * Math.PI * 2 + this.time * 2.5;
        const r = Math.min(curRadius, 12 * this.scaleFactor);
        tx = this.position.x + Math.cos(ang) * r;
        ty = this.position.y + 0.35 + Math.random() * 1.4;
        tz = this.position.z + Math.sin(ang) * r;
      }

      const n = arc.vertexCount;
      for (let v = 0; v < n; v++) {
        const t = v / (n - 1);
        const env = Math.sin(t * Math.PI);
        arc.spine[v * 3] =
          this.tmpVecC.x + (tx - this.tmpVecC.x) * t + (Math.random() - 0.5) * 1.3 * env;
        arc.spine[v * 3 + 1] =
          this.tmpVecC.y + (ty - this.tmpVecC.y) * t + (Math.random() - 0.5) * 1.1 * env;
        arc.spine[v * 3 + 2] =
          this.tmpVecC.z + (tz - this.tmpVecC.z) * t + (Math.random() - 0.5) * 1.3 * env;
      }
      this.writeRibbonBoltGeometry(arc, 1.0);
    }
  }

  private spawnSparkBurst(count: number, speedMult: number): void {
    if (this.maxSparks === 0) return;
    this.getWeakPointWorldPosition(this.tmpVecC);
    let spawned = 0;
    for (let i = 0; i < this.sparks.length && spawned < count; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      s.active = true;
      s.age = 0;
      s.life = 0.28 + Math.random() * 0.42;

      const ang = Math.random() * Math.PI * 2;
      const elev = (Math.random() - 0.35) * Math.PI;
      const offsetR = 1.35 * this.scaleFactor;
      s.x = this.tmpVecC.x + Math.cos(elev) * Math.cos(ang) * offsetR;
      s.y = this.tmpVecC.y + Math.sin(elev) * offsetR;
      s.z = this.tmpVecC.z + Math.cos(elev) * Math.sin(ang) * offsetR;

      const spd = (3.5 + Math.random() * 6.5) * speedMult * this.scaleFactor;
      s.vx = Math.cos(elev) * Math.cos(ang) * spd;
      s.vy = Math.sin(elev) * spd + 1.8 * this.scaleFactor;
      s.vz = Math.cos(elev) * Math.sin(ang) * spd;

      const col = ARC_PALETTE[Math.floor(Math.random() * ARC_PALETTE.length)];
      s.r = col.r;
      s.g = col.g;
      s.b = col.b;
      spawned++;
    }
  }

  private updateSparks(dt: number, groundY: number): void {
    if (!this.sparkPoints) return;
    let drawCount = 0;
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        continue;
      }
      s.vy -= 12.5 * this.scaleFactor * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      if (s.y < groundY + 0.05) {
        s.y = groundY + 0.05;
        s.vy = Math.abs(s.vy) * 0.35;
        s.vx *= 0.65;
        s.vz *= 0.65;
      }

      const fade = 1 - s.age / s.life;
      this.sparkPositions[drawCount * 3] = s.x;
      this.sparkPositions[drawCount * 3 + 1] = s.y;
      this.sparkPositions[drawCount * 3 + 2] = s.z;
      this.sparkColors[drawCount * 3] = s.r * fade;
      this.sparkColors[drawCount * 3 + 1] = s.g * fade;
      this.sparkColors[drawCount * 3 + 2] = s.b * fade;
      drawCount++;
    }

    const geo = this.sparkPoints.geometry;
    geo.setDrawRange(0, drawCount);
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.gunmetalMat.dispose();
    this.darkLimbMat.dispose();
    this.chromeMat.dispose();
    this.coreMat.dispose();
    this.coilRingMat.dispose();
    this.ledMat.dispose();
    this.repulsorMat.dispose();
    this.empDomeMat.dispose();
    this.empRingMat.dispose();

    for (const b of this.bolts) {
      b.mesh.geometry.dispose();
      b.material.dispose();
    }
    for (const a of this.radialArcs) {
      a.mesh.geometry.dispose();
      a.material.dispose();
    }
    if (this.sparkPoints) {
      this.sparkPoints.geometry.dispose();
      (this.sparkPoints.material as THREE.Material).dispose();
    }
  }
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
