import * as THREE from 'three';
import {
  SKITTER_TRIPOD_GROUPS,
  computeBodyTiltAngles,
  computeParabolicStepLift,
  evaluateTripodStep,
  smoothStep01,
  solveTwoBoneLegIK,
} from './skitterGait';

export type SkitterState =
  | 'IDLE'
  | 'WALK'
  | 'SWARM_RUN'
  | 'ATTACK'
  | 'FOLLOW_CURSOR';

export interface SkitterUpdateOptions {
  /** Movement speed multiplier (default 1.0) */
  moveSpeed?: number;
  /** Step lift height multiplier / meters (default 0.68) */
  stepHeight?: number;
  /** Optional terrain height callback so all 6 legs adapt to slopes & curbs */
  getGroundHeight?: (x: number, z: number) => number;
  /** World-space target position for FOLLOW_CURSOR state */
  cursorTarget?: THREE.Vector3 | null;
  /** Patrol loop radius for WALK / SWARM_RUN showcase */
  patrolRadius?: number;
  /** Phase offset so 20 swarm Skitters step & weave organically */
  phaseOffset?: number;
}

export interface SkitterModelOptions {
  scale?: number;
  enablePointLight?: boolean;
}

interface SharedSkitterAssets {
  carbonMap: THREE.CanvasTexture;
  carbonBump: THREE.CanvasTexture;
  carbonRough: THREE.CanvasTexture;
  flareTex: THREE.CanvasTexture;
  glowTex: THREE.CanvasTexture;
  shadowTex: THREE.CanvasTexture;
  carapaceHullGeo: THREE.BufferGeometry;
  browHoodGeo: THREE.BufferGeometry;
  underbellyGeo: THREE.BoxGeometry;
  coreSphereGeo: THREE.SphereGeometry;
  coolingRibGeo: THREE.BoxGeometry;
  mandibleBladeGeo: THREE.ExtrudeGeometry;
  // Primary leg geometries
  primaryHipDrumGeo: THREE.CylinderGeometry;
  primaryFemurArmorGeo: THREE.ExtrudeGeometry;
  primaryFemurStripeGeo: THREE.BoxGeometry;
  primaryPistonGeo: THREE.CylinderGeometry;
  primaryKneeDrumGeo: THREE.CylinderGeometry;
  primaryKneeCapGeo: THREE.CylinderGeometry;
  primaryTibiaShaftGeo: THREE.CylinderGeometry;
  primaryAnkleDrumGeo: THREE.CylinderGeometry;
  primaryClawGeo: THREE.ConeGeometry;
  // Secondary front leg geometries
  secHipDrumGeo: THREE.CylinderGeometry;
  secFemurGeo: THREE.BoxGeometry;
  secKneeDrumGeo: THREE.CylinderGeometry;
  secTibiaGeo: THREE.CylinderGeometry;
  secClawGeo: THREE.ConeGeometry;
  contactShadowGeo: THREE.PlaneGeometry;
}

interface SkitterLegRig {
  index: number;
  isPrimary: boolean;
  tripodGroup: 0 | 1;
  sideSign: number; // -1 left, +1 right
  femurLength: number;
  tibiaLength: number;
  hipLocal: THREE.Vector3;
  restLocal: THREE.Vector3;
  attackRearLocal: THREE.Vector3;
  hipPivot: THREE.Group;
  femurPivot: THREE.Group;
  kneePivot: THREE.Group;
  clawPivot: THREE.Group;
  plantedWorld: THREE.Vector3;
  stepStartWorld: THREE.Vector3;
  stepTargetWorld: THREE.Vector3;
  stepProgress: number;
  isStepping: boolean;
}

const PRIMARY_FEMUR_LEN = 1.92;
const PRIMARY_TIBIA_LEN = 2.18;
const SECONDARY_FEMUR_LEN = 0.86;
const SECONDARY_TIBIA_LEN = 1.16;
const BASE_BODY_HEIGHT = 1.52;

let cachedAssets: SharedSkitterAssets | null = null;

// Pre-allocated zero-GC scratch vectors
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();

function createCarbonFiberTextures(): {
  map: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  rough: THREE.CanvasTexture;
} {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  cCtx.fillStyle = '#181C24';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#606060';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#6A6A6A';
  rCtx.fillRect(0, 0, size, size);

  // Authentic high-contrast 2×2 diagonal twill carbon-fiber weave
  const cell = 8;
  for (let y = 0; y < size; y += cell) {
    const row = Math.floor(y / cell);
    for (let x = 0; x < size; x += cell) {
      const col = Math.floor(x / cell);
      const twill = (row + col) % 4;
      const isWarp = twill < 2;

      if (isWarp) {
        const g = cCtx.createLinearGradient(x, y, x + cell, y);
        g.addColorStop(0, '#141820');
        g.addColorStop(0.5, '#3A4354');
        g.addColorStop(1, '#141820');
        cCtx.fillStyle = g;
        cCtx.fillRect(x, y, cell, cell);

        bCtx.fillStyle = '#C8C8C8';
        bCtx.fillRect(x + 1, y, cell - 2, cell);

        rCtx.fillStyle = '#404040';
        rCtx.fillRect(x, y, cell, cell);
      } else {
        const g = cCtx.createLinearGradient(x, y, x, y + cell);
        g.addColorStop(0, '#0E1218');
        g.addColorStop(0.5, '#262E3C');
        g.addColorStop(1, '#0E1218');
        cCtx.fillStyle = g;
        cCtx.fillRect(x, y, cell, cell);

        bCtx.fillStyle = '#7C7C7C';
        bCtx.fillRect(x, y + 1, cell, cell - 2);

        rCtx.fillStyle = '#646464';
        rCtx.fillRect(x, y, cell, cell);
      }
    }
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(5, 5);

  const bump = new THREE.CanvasTexture(bumpCanvas);
  bump.wrapS = THREE.RepeatWrapping;
  bump.wrapT = THREE.RepeatWrapping;
  bump.repeat.set(5, 5);

  const rough = new THREE.CanvasTexture(roughCanvas);
  rough.wrapS = THREE.RepeatWrapping;
  rough.wrapT = THREE.RepeatWrapping;
  rough.repeat.set(5, 5);

  return { map, bump, rough };
}

function createAnamorphicLensFlareTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // Razor-sharp horizontal crimson anamorphic optical streak matching SKITTER_471c972a.jpg
  const hGrad = ctx.createLinearGradient(0, h / 2, w, h / 2);
  hGrad.addColorStop(0, 'rgba(255, 20, 50, 0)');
  hGrad.addColorStop(0.2, 'rgba(255, 26, 58, 0.28)');
  hGrad.addColorStop(0.42, 'rgba(255, 76, 102, 0.88)');
  hGrad.addColorStop(0.5, 'rgba(255, 244, 248, 1)');
  hGrad.addColorStop(0.58, 'rgba(255, 76, 102, 0.88)');
  hGrad.addColorStop(0.8, 'rgba(255, 26, 58, 0.28)');
  hGrad.addColorStop(1, 'rgba(255, 20, 50, 0)');

  ctx.fillStyle = hGrad;
  ctx.fillRect(0, h / 2 - 2.5, w, 5);

  ctx.globalAlpha = 0.42;
  ctx.fillRect(18, h / 2 - 8, w - 36, 16);
  ctx.globalAlpha = 1;

  // Bright circular hot core
  const cGrad = ctx.createRadialGradient(w / 2, h / 2, 1, w / 2, h / 2, 26);
  cGrad.addColorStop(0, 'rgba(255, 250, 252, 1)');
  cGrad.addColorStop(0.24, 'rgba(255, 48, 86, 0.92)');
  cGrad.addColorStop(0.62, 'rgba(255, 20, 52, 0.26)');
  cGrad.addColorStop(1, 'rgba(255, 10, 35, 0)');
  ctx.fillStyle = cGrad;
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 26, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createRadialGlowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255, 240, 244, 1)');
  grad.addColorStop(0.3, 'rgba(255, 36, 74, 0.88)');
  grad.addColorStop(0.66, 'rgba(255, 24, 52, 0.28)');
  grad.addColorStop(1, 'rgba(255, 0, 30, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  grad.addColorStop(0, 'rgba(2, 4, 9, 0.72)');
  grad.addColorStop(0.5, 'rgba(2, 4, 9, 0.36)');
  grad.addColorStop(0.82, 'rgba(2, 4, 9, 0.08)');
  grad.addColorStop(1, 'rgba(2, 4, 9, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

/**
 * Builds the iconic sleek, pointed teardrop beetle-arachnid dome carapace
 * matching SKITTER_471c972a.jpg: pinched armored brow at +Z over the crimson eye,
 * wide faceted flanks with sculpted side-recess chamfers, and a high domed dorsal spine.
 */
function buildTaperedCarapaceGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 24, 16);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i); // -1..1 left-right
    const uy = pos.getY(i); // -1..1 bottom-top
    const uz = pos.getZ(i); // -1..1 rear-front

    // Forward Z stretches into a pointed prow (+1.58) and bulbous armored rear (-1.62)
    const z = uz > 0 ? uz * 1.56 : uz * 1.62;

    // Teardrop width profile: narrow armored snout at front (+Z), broad shoulders mid-rear
    const tFront = THREE.MathUtils.clamp((uz + 1) * 0.5, 0, 1); // 0 rear -> 1 front
    const widthEnvelope =
      0.55 + Math.sin(Math.pow(tFront, 0.72) * Math.PI) * 0.54;
    const frontPinch = uz > 0.35 ? 1 - (uz - 0.35) * 0.62 : 1.0;

    // Slight inward recess on upper-rear flank to frame the exposed crimson plasma core!
    const inCoreZone =
      uz < 0.08 && uz > -0.78 && uy > 0.02 && uy < 0.75 && Math.abs(ux) > 0.48;
    const coreIndent = inCoreZone ? 0.84 : 1.0;

    // Faceted stealth angular bevels along the cheeks
    const x =
      ux *
      1.04 *
      widthEnvelope *
      frontPinch *
      coreIndent *
      (uy < -0.1 ? 0.82 : 1.0);

    // Sleek domed arch: nose dips forward toward the eye, rear spine arches high
    let y: number;
    if (uy >= 0) {
      const archSlope = 1.0 - Math.max(0, uz) * 0.56;
      const rearDrop = uz < -0.5 ? 1.0 - (-0.5 - uz) * 0.42 : 1.0;
      y = uy * 0.98 * archSlope * rearDrop + 0.14;
      // Crisp dorsal ridge bevel
      if (Math.abs(ux) < 0.26) {
        y += (0.26 - Math.abs(ux)) * 0.14;
      }
    } else {
      // Compact tucked armored belly
      y = uy * 0.42 + 0.08 - Math.max(0, uz) * 0.12;
    }

    pos.setXYZ(i, x, y, z);
  }

  geo.computeVertexNormals();
  return geo;
}

/**
 * Sleek beveled upper-brow carbon armor shield curving from the top crest
 * right down to the central eye bezel (creates the crisp two-piece hood seam!).
 */
function buildBrowHoodGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    const z = uz > 0 ? uz * 1.5 : uz * 1.15;
    const frontPinch = uz > 0.2 ? 1 - (uz - 0.2) * 0.52 : 1.0;
    const x = ux * 0.66 * frontPinch;
    const y = uy * 0.82 * (1 - Math.max(0, uz) * 0.5) + 0.31;
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

function getSharedSkitterAssets(): SharedSkitterAssets {
  if (cachedAssets) return cachedAssets;

  const carbon = createCarbonFiberTextures();
  const flareTex = createAnamorphicLensFlareTexture();
  const glowTex = createRadialGlowTexture();
  const shadowTex = createSoftShadowTexture();

  const carapaceHullGeo = buildTaperedCarapaceGeometry();
  const browHoodGeo = buildBrowHoodGeometry();
  const underbellyGeo = new THREE.BoxGeometry(1.12, 0.36, 1.85);
  const coreSphereGeo = new THREE.SphereGeometry(0.4, 20, 16);
  const coolingRibGeo = new THREE.BoxGeometry(0.055, 0.5, 0.075);

  // Curved sharp front mandible/pincer blade
  const mandibleShape = new THREE.Shape();
  mandibleShape.moveTo(0, 0);
  mandibleShape.lineTo(0.11, 0.03);
  mandibleShape.lineTo(0.26, -0.18);
  mandibleShape.lineTo(0.38, -0.44);
  mandibleShape.lineTo(0.28, -0.46);
  mandibleShape.lineTo(0.12, -0.2);
  mandibleShape.lineTo(-0.04, -0.04);
  mandibleShape.closePath();
  const mandibleBladeGeo = new THREE.ExtrudeGeometry(mandibleShape, {
    depth: 0.055,
    bevelEnabled: true,
    bevelThickness: 0.014,
    bevelSize: 0.014,
    bevelSegments: 1,
  });
  mandibleBladeGeo.translate(0, 0, -0.0275);

  // Primary Leg: Rotatable Coxa Hip Drum
  const primaryHipDrumGeo = new THREE.CylinderGeometry(0.2, 0.22, 0.32, 14);
  primaryHipDrumGeo.rotateX(Math.PI / 2);

  // Primary Leg: Blade-Sculpted Carbon-Fiber Femur with Iconic Tall Pointed Knee Guard!
  const femurShape = new THREE.Shape();
  femurShape.moveTo(-0.06, -0.11);
  femurShape.lineTo(0.42, 0.2);
  femurShape.lineTo(PRIMARY_FEMUR_LEN - 0.16, 0.34);
  femurShape.lineTo(PRIMARY_FEMUR_LEN + 0.36, 0.48);
  femurShape.lineTo(PRIMARY_FEMUR_LEN + 0.1, -0.04);
  femurShape.lineTo(PRIMARY_FEMUR_LEN - 0.34, -0.18);
  femurShape.lineTo(0.24, -0.16);
  femurShape.closePath();
  const primaryFemurArmorGeo = new THREE.ExtrudeGeometry(femurShape, {
    depth: 0.22,
    bevelEnabled: true,
    bevelThickness: 0.045,
    bevelSize: 0.035,
    bevelSegments: 2,
  });
  primaryFemurArmorGeo.translate(0, 0, -0.11);

  const primaryFemurStripeGeo = new THREE.BoxGeometry(0.72, 0.042, 0.33);

  const primaryPistonGeo = new THREE.CylinderGeometry(
    0.044,
    0.044,
    PRIMARY_FEMUR_LEN * 0.78,
    8
  );
  primaryPistonGeo.rotateZ(Math.PI / 2);

  // Visible Cylindrical Metallic Knee Joint Drum + recessed chrome ring
  const primaryKneeDrumGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.34, 16);
  primaryKneeDrumGeo.rotateX(Math.PI / 2);

  const primaryKneeCapGeo = new THREE.CylinderGeometry(0.135, 0.135, 0.39, 12);
  primaryKneeCapGeo.rotateX(Math.PI / 2);

  // Brushed-Steel Tapered Tibia Shaft + Ankle Hinge + Razor-Sharp Claw
  const tibiaMainLen = PRIMARY_TIBIA_LEN * 0.62;
  const primaryTibiaShaftGeo = new THREE.CylinderGeometry(
    0.085,
    0.13,
    tibiaMainLen,
    10
  );
  primaryTibiaShaftGeo.rotateZ(-Math.PI / 2);
  primaryTibiaShaftGeo.translate(tibiaMainLen * 0.5, 0, 0);

  const primaryAnkleDrumGeo = new THREE.CylinderGeometry(0.115, 0.115, 0.24, 12);
  primaryAnkleDrumGeo.rotateX(Math.PI / 2);

  const clawLen = PRIMARY_TIBIA_LEN - tibiaMainLen;
  const primaryClawGeo = new THREE.ConeGeometry(0.125, clawLen, 4);
  primaryClawGeo.rotateZ(-Math.PI / 2);
  primaryClawGeo.translate(tibiaMainLen + clawLen * 0.5, 0, 0);

  // Secondary Front Leg Geometries (slender inner forelegs right under the eye)
  const secHipDrumGeo = new THREE.CylinderGeometry(0.1, 0.11, 0.16, 10);
  secHipDrumGeo.rotateX(Math.PI / 2);

  const secFemurGeo = new THREE.BoxGeometry(SECONDARY_FEMUR_LEN, 0.11, 0.11);
  secFemurGeo.translate(SECONDARY_FEMUR_LEN * 0.5, 0, 0);

  const secKneeDrumGeo = new THREE.CylinderGeometry(0.1, 0.1, 0.17, 12);
  secKneeDrumGeo.rotateX(Math.PI / 2);

  const secTibiaMain = SECONDARY_TIBIA_LEN * 0.56;
  const secTibiaGeo = new THREE.CylinderGeometry(0.048, 0.068, secTibiaMain, 8);
  secTibiaGeo.rotateZ(-Math.PI / 2);
  secTibiaGeo.translate(secTibiaMain * 0.5, 0, 0);

  const secClawLen = SECONDARY_TIBIA_LEN - secTibiaMain;
  const secClawGeo = new THREE.ConeGeometry(0.065, secClawLen, 4);
  secClawGeo.rotateZ(-Math.PI / 2);
  secClawGeo.translate(secTibiaMain + secClawLen * 0.5, 0, 0);

  const contactShadowGeo = new THREE.PlaneGeometry(5.6, 5.6);
  contactShadowGeo.rotateX(-Math.PI / 2);

  cachedAssets = {
    carbonMap: carbon.map,
    carbonBump: carbon.bump,
    carbonRough: carbon.rough,
    flareTex,
    glowTex,
    shadowTex,
    carapaceHullGeo,
    browHoodGeo,
    underbellyGeo,
    coreSphereGeo,
    coolingRibGeo,
    mandibleBladeGeo,
    primaryHipDrumGeo,
    primaryFemurArmorGeo,
    primaryFemurStripeGeo,
    primaryPistonGeo,
    primaryKneeDrumGeo,
    primaryKneeCapGeo,
    primaryTibiaShaftGeo,
    primaryAnkleDrumGeo,
    primaryClawGeo,
    secHipDrumGeo,
    secFemurGeo,
    secKneeDrumGeo,
    secTibiaGeo,
    secClawGeo,
    contactShadowGeo,
  };

  return cachedAssets;
}

/**
 * Standalone, 60 FPS Three.js procedural PBR robotic spider unit "SKITTER" (30 PV).
 * Features tapered carbon-fiber weave domed carapace, orange-red energy seams, exposed flank
 * crimson plasma core behind cooling ribs, optical eye cluster + horizontal lens flare,
 * twitching mandibles, and 6 legs driven by 2-Bone Analytical IK + alternating tripod gait.
 */
export class SkitterModel {
  public readonly group = new THREE.Group();
  public readonly bodyGroup = new THREE.Group();
  public readonly opticalHeadGroup = new THREE.Group();
  public readonly weakPointMesh: THREE.Mesh;

  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public yaw = 0;

  private readonly scaleFactor: number;
  private readonly legs: SkitterLegRig[] = [];
  private readonly mandibleLeft = new THREE.Group();
  private readonly mandibleRight = new THREE.Group();

  // Materials owned per instance (enables independent hit flash, core pulse & FLIR swap)
  private readonly carbonMat: THREE.MeshPhysicalMaterial;
  private readonly darkMetalMat: THREE.MeshStandardMaterial;
  private readonly brushedSteelMat: THREE.MeshStandardMaterial;
  private readonly orangeSeamMat: THREE.MeshStandardMaterial;
  private readonly coreMat: THREE.MeshStandardMaterial;
  private readonly eyeMat: THREE.MeshStandardMaterial;
  private readonly flareSprite: THREE.Sprite;
  private readonly flareMat: THREE.SpriteMaterial;
  private readonly coreGlowLeft: THREE.Sprite;
  private readonly coreGlowRight: THREE.Sprite;
  private readonly contactShadow: THREE.Mesh;
  private readonly groundLight: THREE.PointLight | null = null;

  // Dynamic motion state
  private time = 0;
  private prevSpeed = 0;
  private prevYaw = 0;
  private smoothedPitch = 0;
  private smoothedRoll = 0;
  private bodyBobOffset = 0;
  private attackTimer = 0;
  private attackActive = false;
  private hitFlashTimer = 0;
  private flirMode = false;
  private legsInitialized = false;
  private patrolAngle = 0;

  constructor(options: SkitterModelOptions = {}) {
    this.scaleFactor = options.scale ?? 1.0;
    const enableLight = options.enablePointLight ?? true;
    const assets = getSharedSkitterAssets();

    this.group.scale.setScalar(this.scaleFactor);
    this.group.add(this.bodyGroup);

    // ================= MATERIALS (FAITHFUL TO SKITTER_471c972a.jpg) =================
    this.carbonMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2eaf6,
      map: assets.carbonMap,
      bumpMap: assets.carbonBump,
      bumpScale: 0.045,
      roughnessMap: assets.carbonRough,
      roughness: 0.35,
      metalness: 0.75,
      clearcoat: 0.42,
      clearcoatRoughness: 0.24,
    });

    this.darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x262d3a,
      roughness: 0.4,
      metalness: 0.84,
    });

    this.brushedSteelMat = new THREE.MeshStandardMaterial({
      color: 0x9aa6b8,
      roughness: 0.22,
      metalness: 0.92,
    });

    this.orangeSeamMat = new THREE.MeshStandardMaterial({
      color: 0x5c1805,
      emissive: 0xff4500,
      emissiveIntensity: 3.4,
      roughness: 0.18,
      metalness: 0.15,
      toneMapped: false,
    });

    this.coreMat = new THREE.MeshStandardMaterial({
      color: 0x6b0b1d,
      emissive: 0xff1e42,
      emissiveIntensity: 3.5,
      roughness: 0.14,
      metalness: 0.08,
      toneMapped: false,
    });

    this.eyeMat = new THREE.MeshStandardMaterial({
      color: 0xffdce3,
      emissive: 0xff1e42,
      emissiveIntensity: 4.2,
      roughness: 0.08,
      metalness: 0.05,
      toneMapped: false,
    });

    // ================= 1. SLEEK TAPERED CARBON-BLACK CARAPACE =================
    const hullMesh = new THREE.Mesh(assets.carapaceHullGeo, this.carbonMat);
    hullMesh.position.set(0, 0.12, 0);
    this.bodyGroup.add(hullMesh);

    const browHoodMesh = new THREE.Mesh(assets.browHoodGeo, this.carbonMat);
    browHoodMesh.position.set(0, 0.14, 0.08);
    this.bodyGroup.add(browHoodMesh);

    // Lower mechanical servo housing underbelly
    const underbelly = new THREE.Mesh(assets.underbellyGeo, this.darkMetalMat);
    underbelly.position.set(0, -0.22, -0.15);
    this.bodyGroup.add(underbelly);

    // Signature stepped glowing orange-red energy seams (#FF4500) along both hood bevels!
    for (const side of [-1, 1]) {
      const seamCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.34, 0.42, 1.24),
        new THREE.Vector3(side * 0.56, 0.56, 0.72),
        new THREE.Vector3(side * 0.64, 0.66, 0.48),
        new THREE.Vector3(side * 0.72, 0.84, 0.16),
      ]);
      const seamTube = new THREE.Mesh(
        new THREE.TubeGeometry(seamCurve, 14, 0.022, 6, false),
        this.orangeSeamMat
      );
      this.bodyGroup.add(seamTube);
    }

    // Recessed dorsal intake vent near top crest with glowing orange accent
    const spineVentHousing = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.1, 0.62),
      this.darkMetalMat
    );
    spineVentHousing.position.set(0, 1.07, -0.32);
    spineVentHousing.rotation.x = 0.16;
    this.bodyGroup.add(spineVentHousing);

    const spineVentGlow = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.036, 0.42),
      this.orangeSeamMat
    );
    spineVentGlow.position.set(0, 1.11, -0.32);
    spineVentGlow.rotation.x = 0.16;
    this.bodyGroup.add(spineVentGlow);

    // ================= 2. EXPOSED SIDE/DORSAL ENERGY CORE + COOLING RIBS =================
    this.weakPointMesh = new THREE.Mesh(assets.coreSphereGeo, this.coreMat);
    this.weakPointMesh.position.set(0, 0.64, -0.44);
    this.weakPointMesh.scale.set(2.05, 0.88, 1.15);
    this.bodyGroup.add(this.weakPointMesh);

    const glowMatLeft = new THREE.SpriteMaterial({
      map: assets.glowTex,
      color: 0xff2248,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glowMatRight = glowMatLeft.clone();

    this.coreGlowLeft = new THREE.Sprite(glowMatLeft);
    this.coreGlowLeft.position.set(-0.92, 0.64, -0.44);
    this.coreGlowLeft.scale.set(1.25, 1.25, 1);
    this.bodyGroup.add(this.coreGlowLeft);

    this.coreGlowRight = new THREE.Sprite(glowMatRight);
    this.coreGlowRight.position.set(0.92, 0.64, -0.44);
    this.coreGlowRight.scale.set(1.25, 1.25, 1);
    this.bodyGroup.add(this.coreGlowRight);

    for (const side of [-1, 1]) {
      // Exposed glowing crimson plasma lobe visible cleanly inside each flank cutout bay
      const flankCore = new THREE.Mesh(assets.coreSphereGeo, this.coreMat);
      flankCore.position.set(side * 0.68, 0.64, -0.44);
      flankCore.scale.set(0.76, 0.74, 0.84);
      this.bodyGroup.add(flankCore);

      // Dark metallic recessed cutout bezel framing the glowing sphere
      const topRail = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.08, 0.88),
        this.darkMetalMat
      );
      topRail.position.set(side * 0.84, 0.91, -0.44);
      topRail.rotation.z = -side * 0.34;
      this.bodyGroup.add(topRail);

      const botRail = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.08, 0.88),
        this.darkMetalMat
      );
      botRail.position.set(side * 0.94, 0.4, -0.44);
      botRail.rotation.z = -side * 0.22;
      this.bodyGroup.add(botRail);

      // Slanted metallic cooling ribs flanking the glowing plasma sphere
      for (let r = 0; r < 4; r++) {
        const rib = new THREE.Mesh(assets.coolingRibGeo, this.darkMetalMat);
        rib.position.set(
          side * 0.92,
          0.64 + (r - 1.5) * 0.02,
          -0.78 + r * 0.22
        );
        rib.rotation.x = 0.28;
        rib.rotation.z = -side * 0.28;
        this.bodyGroup.add(rib);
      }
    }

    // ================= 3. FRONT OPTICAL HEAD + FLANKING LENSES + LENS FLARE =================
    this.opticalHeadGroup.position.set(0, 0.16, 1.46);
    this.bodyGroup.add(this.opticalHeadGroup);

    // Sculpted recessed circular bezel around central crimson eye
    const eyeBezel = new THREE.Mesh(
      new THREE.TorusGeometry(0.23, 0.06, 10, 22),
      this.darkMetalMat
    );
    eyeBezel.position.set(0, 0, 0.04);
    this.opticalHeadGroup.add(eyeBezel);

    const eyeChromeRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.185, 0.02, 8, 20),
      this.brushedSteelMat
    );
    eyeChromeRing.position.set(0, 0, 0.07);
    this.opticalHeadGroup.add(eyeChromeRing);

    const centralEye = new THREE.Mesh(
      new THREE.SphereGeometry(0.175, 16, 14),
      this.eyeMat
    );
    centralEye.scale.set(1, 1, 0.55);
    centralEye.position.set(0, 0, 0.06);
    this.opticalHeadGroup.add(centralEye);

    // 2 prominent flanking red sensor lens pods mounted proud on the tapered cheeks!
    for (const side of [-1, 1]) {
      const flankPod = new THREE.Mesh(
        new THREE.CylinderGeometry(0.075, 0.085, 0.16, 12),
        this.darkMetalMat
      );
      flankPod.rotation.x = Math.PI / 2;
      flankPod.rotation.z = -side * 0.28;
      flankPod.position.set(side * 0.36, 0.06, -0.02);
      this.opticalHeadGroup.add(flankPod);

      const flankLens = new THREE.Mesh(
        new THREE.SphereGeometry(0.062, 10, 8),
        this.eyeMat
      );
      flankLens.position.set(side * 0.37, 0.06, 0.05);
      this.opticalHeadGroup.add(flankLens);

      // Companion micro-sensor dot beside outer cheek lens
      const microDot = new THREE.Mesh(
        new THREE.SphereGeometry(0.038, 8, 6),
        this.eyeMat
      );
      microDot.position.set(side * 0.48, 0.01, -0.06);
      this.opticalHeadGroup.add(microDot);
    }

    // Horizontal red anamorphic lens-flare sprite (AdditiveBlending)
    this.flareMat = new THREE.SpriteMaterial({
      map: assets.flareTex,
      color: 0xff2a4b,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.flareSprite = new THREE.Sprite(this.flareMat);
    this.flareSprite.position.set(0, 0, 0.25);
    this.flareSprite.scale.set(3.4, 0.66, 1);
    this.opticalHeadGroup.add(this.flareSprite);

    // ================= 4. ARTICULATED FRONT MANDIBLES / PINCERS =================
    this.mandibleLeft.position.set(-0.22, -0.18, 1.32);
    this.mandibleRight.position.set(0.22, -0.18, 1.32);
    this.bodyGroup.add(this.mandibleLeft);
    this.bodyGroup.add(this.mandibleRight);

    const mLeftBlade = new THREE.Mesh(assets.mandibleBladeGeo, this.brushedSteelMat);
    mLeftBlade.rotation.y = Math.PI * 0.78;
    this.mandibleLeft.add(mLeftBlade);

    const mRightBlade = new THREE.Mesh(assets.mandibleBladeGeo, this.brushedSteelMat);
    mRightBlade.rotation.y = -Math.PI * 0.78;
    mRightBlade.scale.x = -1;
    this.mandibleRight.add(mRightBlade);

    // ================= 5. SOFT FEATHERED CONTACT SHADOW & CRIMSON GROUND LIGHT =================
    const shadowMat = new THREE.MeshBasicMaterial({
      map: assets.shadowTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(assets.contactShadowGeo, shadowMat);
    this.contactShadow.position.y = 0.025;
    this.group.add(this.contactShadow);

    if (enableLight) {
      this.groundLight = new THREE.PointLight(0xff2248, 16, 15, 1.45);
      this.groundLight.position.set(0, 0.72, 1.15);
      this.bodyGroup.add(this.groundLight);
    }

    // ================= 6. 6 ARTICULATED IK LEGS (4 PRIMARY + 2 SECONDARY) =================
    const legSpecs: Array<{
      isPrimary: boolean;
      sideSign: number;
      hipLocal: [number, number, number];
      restLocal: [number, number, number];
      attackRearLocal: [number, number, number];
    }> = [
      // 0: Front-Left Primary (tall arched blade leg)
      {
        isPrimary: true,
        sideSign: -1,
        hipLocal: [-0.72, -0.06, 0.44],
        restLocal: [-2.42, 0, 1.65],
        attackRearLocal: [-2.75, 1.05, 2.25],
      },
      // 1: Front-Right Primary (tall arched blade leg)
      {
        isPrimary: true,
        sideSign: 1,
        hipLocal: [0.72, -0.06, 0.44],
        restLocal: [2.42, 0, 1.65],
        attackRearLocal: [2.75, 1.05, 2.25],
      },
      // 2: Rear-Left Primary
      {
        isPrimary: true,
        sideSign: -1,
        hipLocal: [-0.76, -0.04, -0.68],
        restLocal: [-2.48, 0, -1.72],
        attackRearLocal: [-2.78, 0, -2.02],
      },
      // 3: Rear-Right Primary
      {
        isPrimary: true,
        sideSign: 1,
        hipLocal: [0.76, -0.04, -0.68],
        restLocal: [2.48, 0, -1.72],
        attackRearLocal: [2.78, 0, -2.02],
      },
      // 4: Front-Left Secondary (smaller inner foreleg beneath the eye)
      {
        isPrimary: false,
        sideSign: -1,
        hipLocal: [-0.38, -0.26, 0.92],
        restLocal: [-0.66, 0, 1.84],
        attackRearLocal: [-1.25, 1.15, 2.15],
      },
      // 5: Front-Right Secondary (smaller inner foreleg beneath the eye)
      {
        isPrimary: false,
        sideSign: 1,
        hipLocal: [0.38, -0.26, 0.92],
        restLocal: [0.66, 0, 1.84],
        attackRearLocal: [1.25, 1.15, 2.15],
      },
    ];

    legSpecs.forEach((spec, idx) => {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(...spec.hipLocal);
      this.bodyGroup.add(hipPivot);

      const femurPivot = new THREE.Group();
      hipPivot.add(femurPivot);

      const kneePivot = new THREE.Group();
      const clawPivot = new THREE.Group();

      if (spec.isPrimary) {
        const hipDrum = new THREE.Mesh(assets.primaryHipDrumGeo, this.darkMetalMat);
        hipPivot.add(hipDrum);

        const femurArmor = new THREE.Mesh(assets.primaryFemurArmorGeo, this.carbonMat);
        femurPivot.add(femurArmor);

        // Glowing orange-red accent stripe (#FF4500) on outer femur armor
        const stripe = new THREE.Mesh(assets.primaryFemurStripeGeo, this.orangeSeamMat);
        stripe.position.set(PRIMARY_FEMUR_LEN * 0.68, 0.14, 0);
        stripe.rotation.z = 0.08;
        femurPivot.add(stripe);

        // Inner chrome hydraulic strut under femur
        const piston = new THREE.Mesh(assets.primaryPistonGeo, this.brushedSteelMat);
        piston.position.set(PRIMARY_FEMUR_LEN * 0.48, -0.21, 0);
        femurPivot.add(piston);

        kneePivot.position.set(PRIMARY_FEMUR_LEN, 0, 0);
        femurPivot.add(kneePivot);

        const kneeDrum = new THREE.Mesh(assets.primaryKneeDrumGeo, this.darkMetalMat);
        kneePivot.add(kneeDrum);
        const kneeCap = new THREE.Mesh(assets.primaryKneeCapGeo, this.brushedSteelMat);
        kneePivot.add(kneeCap);

        const tibiaShaft = new THREE.Mesh(
          assets.primaryTibiaShaftGeo,
          this.brushedSteelMat
        );
        kneePivot.add(tibiaShaft);

        // Faceted carbon shin armor plate wrapping upper tibia
        const shinGuard = new THREE.Mesh(
          new THREE.BoxGeometry(PRIMARY_TIBIA_LEN * 0.44, 0.23, 0.21),
          this.carbonMat
        );
        shinGuard.position.set(PRIMARY_TIBIA_LEN * 0.28, 0.04, 0);
        kneePivot.add(shinGuard);

        // Brushed-steel ankle joint drum right above razor claw
        const ankleDrum = new THREE.Mesh(
          assets.primaryAnkleDrumGeo,
          this.brushedSteelMat
        );
        ankleDrum.position.set(PRIMARY_TIBIA_LEN * 0.62, 0, 0);
        kneePivot.add(ankleDrum);

        const clawMesh = new THREE.Mesh(assets.primaryClawGeo, this.brushedSteelMat);
        kneePivot.add(clawMesh);

        clawPivot.position.set(PRIMARY_TIBIA_LEN, 0, 0);
        kneePivot.add(clawPivot);
      } else {
        // Secondary inner front leg
        const hipDrum = new THREE.Mesh(assets.secHipDrumGeo, this.darkMetalMat);
        hipPivot.add(hipDrum);

        const femurMesh = new THREE.Mesh(assets.secFemurGeo, this.darkMetalMat);
        femurPivot.add(femurMesh);

        kneePivot.position.set(SECONDARY_FEMUR_LEN, 0, 0);
        femurPivot.add(kneePivot);

        const kneeDrum = new THREE.Mesh(assets.secKneeDrumGeo, this.brushedSteelMat);
        kneePivot.add(kneeDrum);

        const tibiaMesh = new THREE.Mesh(assets.secTibiaGeo, this.darkMetalMat);
        kneePivot.add(tibiaMesh);

        const clawMesh = new THREE.Mesh(assets.secClawGeo, this.brushedSteelMat);
        kneePivot.add(clawMesh);

        clawPivot.position.set(SECONDARY_TIBIA_LEN, 0, 0);
        kneePivot.add(clawPivot);
      }

      this.legs.push({
        index: idx,
        isPrimary: spec.isPrimary,
        tripodGroup: SKITTER_TRIPOD_GROUPS[idx],
        sideSign: spec.sideSign,
        femurLength: spec.isPrimary ? PRIMARY_FEMUR_LEN : SECONDARY_FEMUR_LEN,
        tibiaLength: spec.isPrimary ? PRIMARY_TIBIA_LEN : SECONDARY_TIBIA_LEN,
        hipLocal: new THREE.Vector3(...spec.hipLocal),
        restLocal: new THREE.Vector3(...spec.restLocal),
        attackRearLocal: new THREE.Vector3(...spec.attackRearLocal),
        hipPivot,
        femurPivot,
        kneePivot,
        clawPivot,
        plantedWorld: new THREE.Vector3(),
        stepStartWorld: new THREE.Vector3(),
        stepTargetWorld: new THREE.Vector3(),
        stepProgress: 1,
        isStepping: false,
      });
    });

    this.bodyGroup.position.y = BASE_BODY_HEIGHT;
  }

  /**
   * Immediately plants all 6 legs onto their rest world-space coordinates (zero initial snap).
   */
  public resetLegPlanting(getGroundHeight?: (x: number, z: number) => number): void {
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const s = this.scaleFactor;

    for (const leg of this.legs) {
      const lx = leg.restLocal.x * s;
      const lz = leg.restLocal.z * s;
      const wx = this.position.x + lx * cosY + lz * sinY;
      const wz = this.position.z - lx * sinY + lz * cosY;
      const wy = getGroundHeight ? getGroundHeight(wx, wz) : this.position.y;
      leg.plantedWorld.set(wx, wy, wz);
      leg.stepStartWorld.set(wx, wy, wz);
      leg.stepTargetWorld.set(wx, wy, wz);
      leg.isStepping = false;
      leg.stepProgress = 1;
    }
    this.legsInitialized = true;
    this.group.position.copy(this.position);
    this.group.rotation.set(0, this.yaw, 0);
    this.solveAllLegsIK(false, 0);
  }

  /** Triggers an immediate dramatic rear-up -> lunge strike cycle for ATTACK state */
  public triggerAttack(): void {
    this.attackActive = true;
    this.attackTimer = 0.34; // Immediately hits dramatic coiled rear-up & rapid lunge!
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.12;
  }

  public getWeakPointWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    return this.weakPointMesh.getWorldPosition(target);
  }

  public setFlirMode(enabled: boolean): void {
    if (this.flirMode === enabled) return;
    this.flirMode = enabled;
    if (enabled) {
      this.carbonMat.color.setHex(0xffb44c);
      this.carbonMat.emissive.setHex(0x8a3808);
      this.carbonMat.emissiveIntensity = 0.9;
      this.darkMetalMat.color.setHex(0xff8e2c);
      this.brushedSteelMat.color.setHex(0xffe49c);
      this.coreMat.emissive.setHex(0xffffff);
      this.eyeMat.emissive.setHex(0xffffff);
      this.orangeSeamMat.emissive.setHex(0xffffff);
      this.flareMat.color.setHex(0xffffff);
    } else {
      this.carbonMat.color.setHex(0xe2eaf6);
      this.carbonMat.emissive.setHex(0x000000);
      this.carbonMat.emissiveIntensity = 0;
      this.darkMetalMat.color.setHex(0x262d3a);
      this.brushedSteelMat.color.setHex(0x9aa6b8);
      this.coreMat.emissive.setHex(0xff1e42);
      this.eyeMat.emissive.setHex(0xff1e42);
      this.orangeSeamMat.emissive.setHex(0xff4500);
      this.flareMat.color.setHex(0xff2a4b);
    }
  }

  /**
   * Main standalone update supporting all 5 interactive states:
   * IDLE, WALK, SWARM_RUN, ATTACK, FOLLOW_CURSOR.
   */
  public update(
    dt: number,
    state: SkitterState,
    options: SkitterUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.time += safeDt;

    const moveSpeed = options.moveSpeed ?? 1.0;
    const stepHeight = options.stepHeight ?? 0.68;
    const getGroundHeight = options.getGroundHeight;
    const phaseOffset = options.phaseOffset ?? 0;

    if (!this.legsInitialized) {
      this.resetLegPlanting(getGroundHeight);
    }

    let attackRearWeight = 0;
    let attackLungeOffset = 0;
    let attackFlareBoost = 0;
    let mandibleSpread = 0;

    if (state === 'IDLE') {
      this.velocity.multiplyScalar(Math.exp(-9 * safeDt));
      this.attackActive = false;
    } else if (state === 'WALK' || state === 'SWARM_RUN') {
      this.attackActive = false;
      const isSprint = state === 'SWARM_RUN';
      const baseSpeed = (isSprint ? 10.5 : 4.2) * moveSpeed;
      const patrolRadius = options.patrolRadius ?? 7.8;

      this.patrolAngle += (baseSpeed / Math.max(3.5, patrolRadius)) * safeDt;
      const ang = this.patrolAngle + phaseOffset;
      const targetX = Math.sin(ang) * patrolRadius;
      const targetZ = Math.sin(ang * 0.65) * patrolRadius * 0.72;

      const dx = targetX - this.position.x;
      const dz = targetZ - this.position.z;
      const dist = Math.hypot(dx, dz) || 1;
      const desiredYaw = Math.atan2(dx, dz);
      const yawDiff = wrapAngle(desiredYaw - this.yaw);
      this.yaw += yawDiff * Math.min(1, safeDt * (isSprint ? 7.5 : 4.8));

      const vx = Math.sin(this.yaw) * baseSpeed;
      const vz = Math.cos(this.yaw) * baseSpeed;
      this.velocity.set(vx, 0, vz);
      this.position.x += vx * safeDt;
      this.position.z += vz * safeDt;
      if (dist > patrolRadius * 2.4) {
        this.position.x = targetX;
        this.position.z = targetZ;
      }
    } else if (state === 'ATTACK') {
      this.velocity.multiplyScalar(Math.exp(-10 * safeDt));
      if (!this.attackActive) {
        this.attackActive = true;
        this.attackTimer = 0.34;
      }
      this.attackTimer += safeDt;
      const cycle = this.attackTimer % 1.8;

      if (cycle < 0.62) {
        // Phase 1: Dramatic coiled rear-back telegraph + raised front legs + spread mandibles!
        const u = smoothStep01(cycle / 0.52);
        attackRearWeight = u;
        attackLungeOffset = -0.65 * u;
        mandibleSpread = 0.68 * u;
        attackFlareBoost = 0.9 * u;
      } else if (cycle < 0.94) {
        // Phase 2: Explosive forward lunge strike!
        const u = (cycle - 0.62) / 0.32;
        const strike = Math.sin(u * Math.PI);
        attackRearWeight = Math.max(0, 1 - u * 2.2);
        attackLungeOffset = -0.65 + u * 2.15;
        mandibleSpread = 0.68 + strike * 0.45;
        attackFlareBoost = 1.2 + strike * 1.0;
      } else if (cycle < 1.48) {
        // Phase 3: Recoil recovery back into ready stance
        const u = smoothStep01((cycle - 0.94) / 0.54);
        attackRearWeight = 0;
        attackLungeOffset = 1.5 * (1 - u);
        mandibleSpread = 0.62 * (1 - u);
        attackFlareBoost = 1.0 * (1 - u);
      } else {
        // Phase 4: Tense menacing crouch before next strike
        attackRearWeight = 0.12;
        attackLungeOffset = 0;
        mandibleSpread = 0.2 + Math.sin(this.time * 24) * 0.06;
        attackFlareBoost = 0.35;
      }
    } else if (state === 'FOLLOW_CURSOR') {
      this.attackActive = false;
      const target = options.cursorTarget;
      if (target) {
        const dx = target.x - this.position.x;
        const dz = target.z - this.position.z;
        const dist = Math.hypot(dx, dz);

        if (dist > 1.35) {
          const desiredYaw = Math.atan2(dx, dz);
          const yawDiff = wrapAngle(desiredYaw - this.yaw);
          this.yaw += yawDiff * Math.min(1, safeDt * 7.2);

          const distFactor = THREE.MathUtils.clamp((dist - 1.2) / 6.5, 0.2, 1.0);
          const desiredSpeed = (2.8 + distFactor * 9.2) * moveSpeed;
          const targetVx = Math.sin(this.yaw) * desiredSpeed;
          const targetVz = Math.cos(this.yaw) * desiredSpeed;
          const damp = 1 - Math.exp(-8.5 * safeDt);
          this.velocity.x += (targetVx - this.velocity.x) * damp;
          this.velocity.z += (targetVz - this.velocity.z) * damp;
          this.position.x += this.velocity.x * safeDt;
          this.position.z += this.velocity.z * safeDt;
        } else {
          if (dist > 0.2) {
            const desiredYaw = Math.atan2(dx, dz);
            const yawDiff = wrapAngle(desiredYaw - this.yaw);
            this.yaw += yawDiff * Math.min(1, safeDt * 5.0);
          }
          this.velocity.multiplyScalar(Math.exp(-10 * safeDt));
        }
      } else {
        this.velocity.multiplyScalar(Math.exp(-9 * safeDt));
      }
    }

    const groundY = getGroundHeight
      ? getGroundHeight(this.position.x, this.position.z)
      : 0;
    this.position.y = groundY;

    this.applyBodyAndLegKinematics(
      safeDt,
      stepHeight,
      state === 'SWARM_RUN',
      attackRearWeight,
      attackLungeOffset,
      attackFlareBoost,
      mandibleSpread,
      phaseOffset,
      getGroundHeight
    );
  }

  /**
   * Direct external pose sync for Protocole AEGIS `GameEngine.ts`,
   * preserving full 6-leg analytical IK, tripod gait, and melee attack lunges against ground turrets!
   */
  public syncExternalPose(
    x: number,
    groundY: number,
    z: number,
    vx: number,
    vz: number,
    yaw: number,
    isAttacking: boolean,
    dt: number,
    getGroundHeight?: (wx: number, wz: number) => number
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.time += safeDt;
    this.position.set(x, groundY, z);
    this.velocity.set(vx, 0, vz);
    this.yaw = yaw;

    if (!this.legsInitialized) {
      this.resetLegPlanting(getGroundHeight);
    }

    let attackRear = 0;
    let attackLunge = 0;
    let flareBoost = 0;
    let mandibles = 0;
    if (isAttacking) {
      this.attackTimer += safeDt;
      const cycle = this.attackTimer % 1.0;
      if (cycle < 0.35) {
        const u = cycle / 0.35;
        attackRear = u * 0.9;
        attackLunge = -0.45 * u;
        mandibles = 0.6 * u;
        flareBoost = 0.8 * u;
      } else if (cycle < 0.65) {
        const u = (cycle - 0.35) / 0.3;
        attackRear = Math.max(0, 0.9 * (1 - u * 2.5));
        attackLunge = -0.45 + u * 1.45;
        mandibles = 0.9;
        flareBoost = 1.5;
      } else {
        const u = (cycle - 0.65) / 0.35;
        attackLunge = 1.0 * (1 - u);
        mandibles = 0.55 * (1 - u);
        flareBoost = 0.85 * (1 - u);
      }
    } else {
      this.attackTimer = 0;
    }

    const speed = Math.hypot(vx, vz);
    this.applyBodyAndLegKinematics(
      safeDt,
      0.66,
      speed > 12,
      attackRear,
      attackLunge,
      flareBoost,
      mandibles,
      0,
      getGroundHeight
    );
  }

  private applyBodyAndLegKinematics(
    dt: number,
    stepHeight: number,
    isSprint: boolean,
    attackRearWeight: number,
    attackLungeOffset: number,
    attackFlareBoost: number,
    mandibleSpread: number,
    phaseOffset: number,
    getGroundHeight?: (x: number, z: number) => number
  ): void {
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const speedNorm = THREE.MathUtils.clamp(speed / 10.5, 0, 1.35);
    const forwardAccel = (speed - this.prevSpeed) / Math.max(dt, 0.001);
    const yawRate = wrapAngle(this.yaw - this.prevYaw) / Math.max(dt, 0.001);
    this.prevSpeed = speed;
    this.prevYaw = this.yaw;

    // 1. Group World Position & Yaw
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    this.group.position.set(
      this.position.x + sinY * attackLungeOffset * this.scaleFactor,
      this.position.y,
      this.position.z + cosY * attackLungeOffset * this.scaleFactor
    );
    this.group.rotation.set(0, this.yaw, 0);

    // 2. Alternating Arachnid Tripod Gait Step Evaluation
    let group0Stepping = false;
    let group1Stepping = false;
    let activeStepLiftSum = 0;

    for (const leg of this.legs) {
      if (leg.isStepping) {
        if (leg.tripodGroup === 0) group0Stepping = true;
        else group1Stepping = true;
      }
    }

    const s = this.scaleFactor;
    const stepDuration = THREE.MathUtils.clamp(
      (isSprint ? 0.14 : 0.24) / Math.max(0.55, 0.75 + speedNorm * 0.7),
      0.095,
      0.28
    );
    const leadTime = THREE.MathUtils.clamp(stepDuration * 0.62, 0.06, 0.22);

    for (const leg of this.legs) {
      const lx = leg.restLocal.x * s;
      const lz = leg.restLocal.z * s;
      const idealX = this.group.position.x + lx * cosY + lz * sinY;
      const idealZ = this.group.position.z - lx * sinY + lz * cosY;

      if (leg.isStepping) {
        leg.stepProgress += dt / stepDuration;
        if (leg.stepProgress >= 1) {
          leg.stepProgress = 1;
          leg.isStepping = false;
          leg.plantedWorld.copy(leg.stepTargetWorld);
        } else {
          const smooth = smoothStep01(leg.stepProgress);
          const lift = computeParabolicStepLift(
            leg.stepProgress,
            stepHeight * (leg.isPrimary ? 1.0 : 0.62) * s
          );
          const curX = THREE.MathUtils.lerp(
            leg.stepStartWorld.x,
            leg.stepTargetWorld.x,
            smooth
          );
          const curZ = THREE.MathUtils.lerp(
            leg.stepStartWorld.z,
            leg.stepTargetWorld.z,
            smooth
          );
          const groundAtStep = getGroundHeight
            ? getGroundHeight(curX, curZ)
            : this.position.y;
          leg.plantedWorld.set(curX, groundAtStep + lift, curZ);
          activeStepLiftSum += Math.sin(leg.stepProgress * Math.PI);
        }
      } else {
        const otherStepping =
          leg.tripodGroup === 0 ? group1Stepping : group0Stepping;
        const triggerDist =
          (leg.isPrimary ? 0.68 : 0.48) * s * (isSprint ? 1.15 : 1.0);

        const plan = evaluateTripodStep({
          plantedX: leg.plantedWorld.x,
          plantedZ: leg.plantedWorld.z,
          idealX,
          idealZ,
          velX: this.velocity.x,
          velZ: this.velocity.z,
          triggerDistance: triggerDist,
          leadTime,
          otherGroupStepping: otherStepping,
        });

        if (plan.shouldStep) {
          leg.isStepping = true;
          leg.stepProgress = 0;
          leg.stepStartWorld.copy(leg.plantedWorld);
          const groundAtTarget = getGroundHeight
            ? getGroundHeight(plan.targetX, plan.targetZ)
            : this.position.y;
          leg.stepTargetWorld.set(plan.targetX, groundAtTarget, plan.targetZ);
          if (leg.tripodGroup === 0) group0Stepping = true;
          else group1Stepping = true;
        }
      }
    }

    // 3. Organic Secondary Body Motion
    const { targetPitch, targetRoll } = computeBodyTiltAngles({
      forwardAccel,
      yawRate,
      speedNorm,
    });

    const frontY = (this.legs[0].plantedWorld.y + this.legs[1].plantedWorld.y) * 0.5;
    const rearY = (this.legs[2].plantedWorld.y + this.legs[3].plantedWorld.y) * 0.5;
    const leftY = (this.legs[0].plantedWorld.y + this.legs[2].plantedWorld.y) * 0.5;
    const rightY = (this.legs[1].plantedWorld.y + this.legs[3].plantedWorld.y) * 0.5;
    const slopePitch = THREE.MathUtils.clamp((rearY - frontY) * 0.25, -0.25, 0.25);
    const slopeRoll = THREE.MathUtils.clamp((rightY - leftY) * 0.22, -0.22, 0.22);

    // Attack rear-up tilts carapace dramatically upward (-X lifts the nose)
    const attackPitch = -attackRearWeight * 0.62 + Math.max(0, attackLungeOffset) * 0.16;
    const dampTilt = 1 - Math.exp(-10.5 * dt);
    this.smoothedPitch +=
      (targetPitch + slopePitch + attackPitch - this.smoothedPitch) * dampTilt;
    this.smoothedRoll += (targetRoll + slopeRoll - this.smoothedRoll) * dampTilt;

    const idleBreath = Math.sin(this.time * 2.8 + phaseOffset) * 0.05;
    const sprintCrouch = isSprint ? -0.14 : 0;
    const stepBob = Math.min(0.16, activeStepLiftSum * 0.045);
    const rearLift = attackRearWeight * 0.44;
    const targetBob = idleBreath + sprintCrouch + stepBob + rearLift;
    this.bodyBobOffset += (targetBob - this.bodyBobOffset) * (1 - Math.exp(-12 * dt));

    this.bodyGroup.position.y = BASE_BODY_HEIGHT + this.bodyBobOffset;
    this.bodyGroup.rotation.set(this.smoothedPitch, 0, this.smoothedRoll, 'YXZ');

    // 4. Micro-Scanning Optical Eye & Twitching Mandibles
    const idleFactor = THREE.MathUtils.clamp(1 - speedNorm * 1.4, 0, 1);
    const scanYaw =
      Math.sin(this.time * 1.65 + phaseOffset) * 0.14 * idleFactor +
      Math.sin(this.time * 4.3 + phaseOffset) * 0.03 * idleFactor;
    const scanPitch = Math.sin(this.time * 2.3 + phaseOffset * 1.7) * 0.06 * idleFactor;
    this.opticalHeadGroup.rotation.set(scanPitch, scanYaw, 0);

    const twitch =
      Math.pow(Math.max(0, Math.sin(this.time * 7.5 + phaseOffset * 3.1)), 6) * 0.16 +
      Math.sin(this.time * 18 + phaseOffset) * 0.03 * speedNorm;
    this.mandibleLeft.rotation.y = -(mandibleSpread + twitch);
    this.mandibleRight.rotation.y = mandibleSpread + twitch;
    this.mandibleLeft.rotation.x = -attackRearWeight * 0.25;
    this.mandibleRight.rotation.x = -attackRearWeight * 0.25;

    // 5. Dynamic Energy Core, Seams & Horizontal Red Lens Flare Intensity
    const corePulseFreq = 3.2 + speedNorm * 9.5 + attackFlareBoost * 6.0;
    const corePulse = 0.5 + 0.5 * Math.sin(this.time * corePulseFreq + phaseOffset);

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
      this.coreMat.emissiveIntensity = 8.0;
      this.eyeMat.emissiveIntensity = 8.0;
      this.orangeSeamMat.emissiveIntensity = 6.5;
    } else {
      const coreGlow =
        3.5 +
        speedNorm * 1.55 +
        corePulse * (0.75 + speedNorm * 0.9) +
        attackFlareBoost * 2.0;
      this.coreMat.emissiveIntensity = coreGlow;
      this.orangeSeamMat.emissiveIntensity =
        2.8 + speedNorm * 1.4 + corePulse * 0.85;
      this.eyeMat.emissiveIntensity =
        4.0 + corePulse * 0.8 + attackFlareBoost * 3.0;
    }

    const coreAuraScale =
      1.15 + corePulse * 0.22 + speedNorm * 0.18 + attackFlareBoost * 0.28;
    this.coreGlowLeft.scale.set(coreAuraScale, coreAuraScale, 1);
    this.coreGlowRight.scale.set(coreAuraScale, coreAuraScale, 1);

    const flareW =
      3.3 + corePulse * 0.45 + attackFlareBoost * 2.6 + speedNorm * 0.55;
    const flareH = 0.62 + corePulse * 0.1 + attackFlareBoost * 0.5;
    this.flareSprite.scale.set(flareW, flareH, 1);
    this.flareMat.opacity = THREE.MathUtils.clamp(
      0.86 + corePulse * 0.1 + attackFlareBoost * 0.2,
      0.7,
      1.0
    );

    if (this.groundLight) {
      this.groundLight.intensity =
        15.0 + speedNorm * 5.5 + corePulse * 3.5 + attackFlareBoost * 12.0;
    }

    // 6. Solve 2-Bone Analytical IK for All 6 Legs!
    this.solveAllLegsIK(attackRearWeight > 0.04, attackRearWeight);
  }

  private solveAllLegsIK(rearFrontLegs: boolean, rearWeight: number): void {
    this.group.updateMatrixWorld(false);
    this.bodyGroup.updateMatrixWorld(false);

    const invScale = 1 / this.scaleFactor;
    _invQuat.copy(this.bodyGroup.quaternion).invert();
    const cosY = Math.cos(-this.yaw);
    const sinY = Math.sin(-this.yaw);

    for (const leg of this.legs) {
      let targetLocalX: number;
      let targetLocalY: number;
      let targetLocalZ: number;

      if (rearFrontLegs && !leg.isPrimary) {
        targetLocalX = THREE.MathUtils.lerp(
          leg.restLocal.x,
          leg.attackRearLocal.x,
          rearWeight
        );
        targetLocalY = THREE.MathUtils.lerp(
          -BASE_BODY_HEIGHT,
          leg.attackRearLocal.y - BASE_BODY_HEIGHT + 0.65,
          rearWeight
        );
        targetLocalZ = THREE.MathUtils.lerp(
          leg.restLocal.z,
          leg.attackRearLocal.z,
          rearWeight
        );
      } else {
        const wx = (leg.plantedWorld.x - this.group.position.x) * invScale;
        const wy = (leg.plantedWorld.y - this.group.position.y) * invScale;
        const wz = (leg.plantedWorld.z - this.group.position.z) * invScale;

        const gx = wx * cosY + wz * sinY;
        const gz = -wx * sinY + wz * cosY;

        _vA.set(gx, wy - this.bodyGroup.position.y, gz);
        _vA.applyQuaternion(_invQuat);

        if (rearFrontLegs && (leg.index === 0 || leg.index === 1)) {
          _vB.set(
            leg.attackRearLocal.x,
            leg.attackRearLocal.y - BASE_BODY_HEIGHT,
            leg.attackRearLocal.z
          );
          _vA.lerp(_vB, rearWeight * 0.58);
        }

        targetLocalX = _vA.x;
        targetLocalY = _vA.y;
        targetLocalZ = _vA.z;
      }

      const sol = solveTwoBoneLegIK({
        hipX: leg.hipLocal.x,
        hipY: leg.hipLocal.y,
        hipZ: leg.hipLocal.z,
        targetX: targetLocalX,
        targetY: targetLocalY,
        targetZ: targetLocalZ,
        femurLength: leg.femurLength,
        tibiaLength: leg.tibiaLength,
        bendUp: true,
      });

      leg.hipPivot.rotation.set(0, sol.hipYaw, 0);
      leg.femurPivot.rotation.set(0, 0, sol.femurPitch);
      leg.kneePivot.rotation.set(0, 0, sol.kneePitch);
      leg.clawPivot.rotation.set(
        0,
        0,
        -(sol.femurPitch + sol.kneePitch) - Math.PI * 0.5
      );
    }
  }

  public dispose(): void {
    this.carbonMat.dispose();
    this.darkMetalMat.dispose();
    this.brushedSteelMat.dispose();
    this.orangeSeamMat.dispose();
    this.coreMat.dispose();
    this.eyeMat.dispose();
    this.flareMat.dispose();
    (this.coreGlowLeft.material as THREE.Material).dispose();
    (this.coreGlowRight.material as THREE.Material).dispose();
    (this.contactShadow.material as THREE.Material).dispose();
  }
}

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}
