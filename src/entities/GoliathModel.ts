import * as THREE from 'three';
import {
  solveBipedalLegIK,
  stepColossusGait,
  stepRotarySpinUp,
} from './goliathIk';
import { wrapAngleRad } from './vanguardPhysics';

export type GoliathState =
  | 'IDLE_MENACING'
  | 'STOMP_MARCH'
  | 'GATLING_BARRAGE'
  | 'OVERDRIVE_SHOCKWAVE'
  | 'FOLLOW_CURSOR';

export interface GoliathModelOptions {
  scale?: number;
  enableLights?: boolean;
  onFootstep?: (foot: 'left' | 'right', worldPos: THREE.Vector3, intensity: number) => void;
  onShockwave?: (worldPos: THREE.Vector3) => void;
}

export interface GoliathUpdateOptions {
  marchSpeed?: number;
  getGroundHeight?: (x: number, z: number) => number;
  cursorTarget?: THREE.Vector3 | null;
  aimTarget?: THREE.Vector3 | null;
  avenueBoundsZ?: [number, number];
}

// Reusable scratch vectors/quaternions (zero per-frame GC)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _quatA = new THREE.Quaternion();

// ---------------------------------------------------------------------------
// Shared Procedural PBR Textures (Weathered Dark Titanium + Rivets + Scratches)
// ---------------------------------------------------------------------------
interface GoliathSharedTextures {
  titaniumColor: THREE.CanvasTexture;
  titaniumRoughness: THREE.CanvasTexture;
  titaniumBump: THREE.CanvasTexture;
  smokeTexture: THREE.CanvasTexture;
  glowTexture: THREE.CanvasTexture;
  shadowTexture: THREE.CanvasTexture;
}

let cachedGoliathTextures: GoliathSharedTextures | null = null;

function createWeatheredTitaniumTextures(): {
  color: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  // Base worn matte-black / dark-gunmetal titanium (#1B1F26 lifted slightly for crisp rim reads)
  cCtx.fillStyle = '#252B34';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#707070';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  let seed = 6125;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Brushed metallic titanium grain & carbon scorching
  for (let i = 0; i < 1800; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 14 + rand() * 68;
    const v = 32 + Math.floor(rand() * 28);
    cCtx.fillStyle = `rgba(${v}, ${v + 4}, ${v + 10}, 0.28)`;
    cCtx.fillRect(x, y, len, 1.5);

    const rv = 76 + Math.floor(rand() * 78);
    rCtx.fillStyle = `rgba(${rv}, ${rv}, ${rv}, 0.36)`;
    rCtx.fillRect(x, y, len, 1.6);
  }

  // Heavy riveted titanium hull armor plates
  const plates = [
    [0, 0, 256, 256],
    [256, 0, 256, 256],
    [0, 256, 256, 256],
    [256, 256, 256, 256],
    [48, 48, 160, 160],
    [304, 48, 160, 160],
  ];

  for (const [px, py, pw, ph] of plates) {
    // Deep recessed plate seam
    cCtx.strokeStyle = '#0B0E14';
    cCtx.lineWidth = 4.5;
    cCtx.strokeRect(px + 2, py + 2, pw - 4, ph - 4);

    bCtx.strokeStyle = '#242424';
    bCtx.lineWidth = 5.5;
    bCtx.strokeRect(px + 2, py + 2, pw - 4, ph - 4);

    // Chipped metallic edge-wear highlight
    cCtx.strokeStyle = 'rgba(176, 194, 214, 0.46)';
    cCtx.lineWidth = 1.9;
    cCtx.strokeRect(px + 6, py + 6, pw - 12, ph - 12);

    rCtx.strokeStyle = '#242424';
    rCtx.lineWidth = 2.6;
    rCtx.strokeRect(px + 6, py + 6, pw - 12, ph - 12);

    // Heavy industrial armor rivets along plate borders
    const step = 38;
    for (let rx = px + 18; rx <= px + pw - 18; rx += step) {
      for (const ry of [py + 16, py + ph - 16]) {
        cCtx.fillStyle = '#4B5566';
        cCtx.beginPath();
        cCtx.arc(rx, ry, 3.4, 0, Math.PI * 2);
        cCtx.fill();

        bCtx.fillStyle = '#E5E5E5';
        bCtx.beginPath();
        bCtx.arc(rx, ry, 3.4, 0, Math.PI * 2);
        bCtx.fill();
      }
    }
  }

  // Battle-scratched metallic gouges & scorched weld streaks
  for (let i = 0; i < 150; i++) {
    const x1 = rand() * size;
    const y1 = rand() * size;
    const ang = (rand() - 0.5) * 1.4;
    const len = 10 + rand() * 44;
    cCtx.strokeStyle = `rgba(170, 185, 205, ${0.14 + rand() * 0.28})`;
    cCtx.lineWidth = 0.9 + rand() * 1.4;
    cCtx.beginPath();
    cCtx.moveTo(x1, y1);
    cCtx.lineTo(x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len);
    cCtx.stroke();

    rCtx.strokeStyle = '#222222';
    rCtx.lineWidth = 1.4;
    rCtx.beginPath();
    rCtx.moveTo(x1, y1);
    rCtx.lineTo(x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len);
    rCtx.stroke();
  }

  const color = new THREE.CanvasTexture(cCanvas);
  color.colorSpace = THREE.SRGBColorSpace;
  color.wrapS = THREE.RepeatWrapping;
  color.wrapT = THREE.RepeatWrapping;
  color.repeat.set(2, 2);

  const roughness = new THREE.CanvasTexture(rCanvas);
  roughness.wrapS = THREE.RepeatWrapping;
  roughness.wrapT = THREE.RepeatWrapping;
  roughness.repeat.set(2, 2);

  const bump = new THREE.CanvasTexture(bCanvas);
  bump.wrapS = THREE.RepeatWrapping;
  bump.wrapT = THREE.RepeatWrapping;
  bump.repeat.set(2, 2);

  return { color, roughness, bump };
}

function createRadialSpriteTexture(
  stops: Array<[number, string]>
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    2,
    size * 0.5,
    size * 0.5,
    size * 0.5
  );
  for (const [offset, col] of stops) {
    grad.addColorStop(offset, col);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function getSharedGoliathTextures(): GoliathSharedTextures {
  if (cachedGoliathTextures) return cachedGoliathTextures;
  const tit = createWeatheredTitaniumTextures();
  cachedGoliathTextures = {
    titaniumColor: tit.color,
    titaniumRoughness: tit.roughness,
    titaniumBump: tit.bump,
    smokeTexture: createRadialSpriteTexture([
      [0, 'rgba(180, 192, 208, 0.56)'],
      [0.45, 'rgba(90, 102, 118, 0.34)'],
      [1, 'rgba(28, 34, 44, 0)'],
    ]),
    glowTexture: createRadialSpriteTexture([
      [0, 'rgba(255, 255, 255, 1.0)'],
      [0.24, 'rgba(255, 70, 95, 0.88)'],
      [0.55, 'rgba(255, 24, 58, 0.35)'],
      [1, 'rgba(255, 10, 35, 0)'],
    ]),
    shadowTexture: createRadialSpriteTexture([
      [0, 'rgba(2, 4, 8, 0.85)'],
      [0.58, 'rgba(3, 6, 12, 0.45)'],
      [1, 'rgba(3, 6, 12, 0)'],
    ]),
  };
  return cachedGoliathTextures;
}

// ---------------------------------------------------------------------------
// Pooled World VFX Structures
// ---------------------------------------------------------------------------
interface PooledSmokePlume {
  sprite: THREE.Sprite;
  active: boolean;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  maxOpacity: number;
}

interface PooledSpark {
  mesh: THREE.Mesh;
  active: boolean;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  gravity: number;
}

interface PooledTracer {
  mesh: THREE.Mesh;
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

interface LegRig {
  side: 1 | -1; // +1 = left, -1 = right
  hipOffset: THREE.Vector3;
  thighGroup: THREE.Group;
  shinGroup: THREE.Group;
  footGroup: THREE.Group;
  thighLen: number;
  shinLen: number;
}

interface ArmRig {
  side: 1 | -1;
  shoulderPivot: THREE.Group;
  recoilGroup: THREE.Group;
  rotaryCluster: THREE.Group;
  muzzleFlash: THREE.Group;
  muzzleFlashMat: THREE.MeshBasicMaterial;
  muzzleAnchor: THREE.Object3D;
  recoilAmount: number;
  flashTimer: number;
}

export class GoliathModel {
  public readonly group: THREE.Group;
  public readonly fxWorldGroup: THREE.Group;
  public readonly position = new THREE.Vector3();
  public yaw = 0;

  private readonly scaleFactor: number;
  private readonly onFootstep?: GoliathModelOptions['onFootstep'];
  private readonly onShockwave?: GoliathModelOptions['onShockwave'];

  // Articulated Skeletal Rig
  private readonly pelvisRoot: THREE.Group;
  private readonly waistPivot: THREE.Group;
  private readonly torsoRoot: THREE.Group;
  private readonly headPivot: THREE.Group;
  private readonly leftLeg: LegRig;
  private readonly rightLeg: LegRig;
  private readonly leftArm: ArmRig;
  private readonly rightArm: ArmRig;

  // Exhaust flame cones (Left & Right dorsal shoulder chimneys)
  private readonly exhaustFlames: THREE.Group[] = [];
  private readonly exhaustSmokeAnchors: THREE.Object3D[] = [];

  // Key PBR & Emissive Materials
  private readonly titaniumMat: THREE.MeshStandardMaterial;
  private readonly darkFrameMat: THREE.MeshStandardMaterial;
  private readonly steelPistonMat: THREE.MeshStandardMaterial;
  private readonly reactorCoreMat: THREE.MeshStandardMaterial;
  private readonly reactorRingMat: THREE.MeshStandardMaterial;
  private readonly warningLightMat: THREE.MeshStandardMaterial;
  private readonly visorMat: THREE.MeshStandardMaterial;
  private readonly barrelHeatMat: THREE.MeshStandardMaterial;
  private readonly reactorHalo: THREE.Sprite;
  private readonly weakPointAnchor: THREE.Object3D;

  // Dynamic Boss Lights
  private readonly chestPointLight: THREE.PointLight | null;
  private readonly firePointLight: THREE.PointLight | null;

  // Pooled World-Space VFX (Smoke Plumes, Foot/Flare Sparks, Gatling Tracers, Overdrive Shockwave Ring)
  private readonly smokePlumes: PooledSmokePlume[] = [];
  private readonly sparks: PooledSpark[] = [];
  private readonly tracers: PooledTracer[] = [];
  private readonly shockwaveRing: THREE.Mesh;
  private readonly shockwaveMat: THREE.MeshBasicMaterial;
  private readonly shockwaveInnerRing: THREE.Mesh;
  private readonly shockwaveInnerMat: THREE.MeshBasicMaterial;

  // Simulation & Animation State
  private simTime = 0;
  private gaitPhase = 0;
  private linearSpeed = 0;
  private torsoYaw = 0;
  private headYaw = 0;
  private rotarySpin = 0;
  private rotaryAngle = 0;
  private fireCadenceTimer = 0;
  private nextFireArm: 0 | 1 = 0;
  private exhaustSmokeTimer = 0;

  // Overdrive Shockwave State
  private overdriveActive = false;
  private overdriveTimer = 0;
  private overdriveReleased = false;
  private shockwaveAge = 10;

  // Hit Flash / FLIR State
  private hitFlashTimer = 0;
  private isFlir = false;

  // Owned Resources for Clean Disposal
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  constructor(options: GoliathModelOptions = {}) {
    this.scaleFactor = options.scale ?? 1.0;
    const enableLights = options.enableLights ?? true;
    this.onFootstep = options.onFootstep;
    this.onShockwave = options.onShockwave;

    const tex = getSharedGoliathTextures();

    this.group = new THREE.Group();
    this.group.name = 'OBSIDIAN_GOLIATH_BOSS_25M';
    this.group.scale.setScalar(this.scaleFactor);

    this.fxWorldGroup = new THREE.Group();
    this.fxWorldGroup.name = 'GOLIATH_WORLD_FX';

    // -----------------------------------------------------------------------
    // 1. PBR Materials (Weathered Dark Titanium #1B1F26, Steel Hydraulics, Crimson Reactor)
    // -----------------------------------------------------------------------
    this.titaniumMat = new THREE.MeshStandardMaterial({
      color: 0x66748a,
      map: tex.titaniumColor,
      roughnessMap: tex.titaniumRoughness,
      bumpMap: tex.titaniumBump,
      bumpScale: 0.09,
      roughness: 0.44,
      metalness: 0.56,
    });

    this.darkFrameMat = new THREE.MeshStandardMaterial({
      color: 0x3b4557,
      roughnessMap: tex.titaniumRoughness,
      roughness: 0.52,
      metalness: 0.54,
    });

    this.steelPistonMat = new THREE.MeshStandardMaterial({
      color: 0x8b98ab,
      roughness: 0.24,
      metalness: 0.92,
    });

    this.reactorCoreMat = new THREE.MeshStandardMaterial({
      color: 0xff5e78,
      emissive: 0xff1e42,
      emissiveIntensity: 4.5,
      roughness: 0.12,
      metalness: 0.1,
    });

    this.reactorRingMat = new THREE.MeshStandardMaterial({
      color: 0xff2b4e,
      emissive: 0xff1e42,
      emissiveIntensity: 3.8,
      roughness: 0.18,
      metalness: 0.2,
    });

    this.warningLightMat = new THREE.MeshStandardMaterial({
      color: 0xff9a38,
      emissive: 0xff6a14,
      emissiveIntensity: 3.6,
      roughness: 0.16,
      metalness: 0.15,
    });

    this.visorMat = new THREE.MeshStandardMaterial({
      color: 0xff5a32,
      emissive: 0xff3b1f,
      emissiveIntensity: 4.2,
      roughness: 0.12,
      metalness: 0.1,
    });

    this.barrelHeatMat = new THREE.MeshStandardMaterial({
      color: 0x2b2024,
      emissive: 0xff2a14,
      emissiveIntensity: 0.5,
      roughness: 0.35,
      metalness: 0.85,
    });

    this.ownedMaterials.push(
      this.titaniumMat,
      this.darkFrameMat,
      this.steelPistonMat,
      this.reactorCoreMat,
      this.reactorRingMat,
      this.warningLightMat,
      this.visorMat,
      this.barrelHeatMat
    );

    // Feathered colossal ground shadow under the 25m boss
    const shadowGeo = new THREE.PlaneGeometry(18, 16);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: tex.shadowTexture,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    shadowMesh.position.y = 0.05;
    this.group.add(shadowMesh);
    this.ownedGeometries.push(shadowGeo);
    this.ownedMaterials.push(shadowMat);

    // -----------------------------------------------------------------------
    // 2. Pelvis & Hydraulic Hip Assembly (y = 11.2 m)
    // -----------------------------------------------------------------------
    this.pelvisRoot = new THREE.Group();
    this.pelvisRoot.position.set(0, 11.2, 0);
    this.group.add(this.pelvisRoot);

    const pelvisBlockGeo = new THREE.BoxGeometry(5.6, 2.35, 4.1);
    const pelvisBlock = new THREE.Mesh(pelvisBlockGeo, this.titaniumMat);
    this.pelvisRoot.add(pelvisBlock);

    const codpieceGeo = new THREE.BoxGeometry(2.45, 2.75, 2.4);
    const codpiece = new THREE.Mesh(codpieceGeo, this.darkFrameMat);
    codpiece.position.set(0, -0.55, 1.45);
    codpiece.rotation.x = 0.16;
    this.pelvisRoot.add(codpiece);

    const hipAxleGeo = new THREE.CylinderGeometry(1.05, 1.05, 7.6, 16);
    hipAxleGeo.rotateZ(Math.PI / 2);
    const hipAxle = new THREE.Mesh(hipAxleGeo, this.darkFrameMat);
    hipAxle.position.set(0, -0.45, 0);
    this.pelvisRoot.add(hipAxle);

    // Exposed silver hydraulic hip pistons
    const hipPistonGeo = new THREE.CylinderGeometry(0.24, 0.24, 2.6, 10);
    for (const sx of [-2.2, 2.2]) {
      const piston = new THREE.Mesh(hipPistonGeo, this.steelPistonMat);
      piston.position.set(sx, 0.65, 1.55);
      piston.rotation.z = sx * 0.14;
      this.pelvisRoot.add(piston);
    }
    this.ownedGeometries.push(pelvisBlockGeo, codpieceGeo, hipAxleGeo, hipPistonGeo);

    // -----------------------------------------------------------------------
    // 3. Heavy Bipedal IK Legs (Left & Right, ~11.4m total span with wide multi-toed feet)
    // -----------------------------------------------------------------------
    this.leftLeg = this.buildHeavyLeg(1);
    this.rightLeg = this.buildHeavyLeg(-1);

    // -----------------------------------------------------------------------
    // 4. Hydraulic Waist Joint + Massive Riveted Torso + Concentric Chest Reactor
    // -----------------------------------------------------------------------
    this.waistPivot = new THREE.Group();
    this.waistPivot.position.set(0, 1.45, 0);
    this.pelvisRoot.add(this.waistPivot);

    const waistCoreGeo = new THREE.CylinderGeometry(2.35, 2.05, 2.4, 14);
    const waistCore = new THREE.Mesh(waistCoreGeo, this.darkFrameMat);
    waistCore.position.y = 0.9;
    this.waistPivot.add(waistCore);

    // 4 heavy vertical steel hydraulic waist actuators
    const waistRodGeo = new THREE.CylinderGeometry(0.26, 0.26, 2.5, 10);
    for (const [wx, wz] of [
      [-1.75, 1.2],
      [1.75, 1.2],
      [-1.75, -1.2],
      [1.75, -1.2],
    ]) {
      const rod = new THREE.Mesh(waistRodGeo, this.steelPistonMat);
      rod.position.set(wx, 0.95, wz);
      this.waistPivot.add(rod);
    }

    this.torsoRoot = new THREE.Group();
    this.torsoRoot.position.set(0, 2.0, 0);
    this.waistPivot.add(this.torsoRoot);

    // Sculpted Broad Tapered V-Chest Cuirass (y = 0..7.4 relative to torsoRoot -> 14.6..22.0 m world)
    // Tapered 8-sided beveled armored barrel matching Goliath_61aff23a.jpg (no flat box corners!)
    const chestMainGeo = new THREE.CylinderGeometry(5.15, 3.65, 6.9, 8);
    chestMainGeo.rotateY(Math.PI / 8);
    const chestMain = new THREE.Mesh(chestMainGeo, this.titaniumMat);
    chestMain.scale.set(1.12, 1.0, 0.72);
    chestMain.position.set(0, 3.7, 0.05);
    this.torsoRoot.add(chestMain);

    // Sculpted Curved Front Breastplate Dome framing the circular chest reactor
    const breastDomeGeo = new THREE.SphereGeometry(
      4.55,
      24,
      18,
      0,
      Math.PI * 2,
      0,
      Math.PI * 0.56
    );
    breastDomeGeo.rotateX(Math.PI / 2);
    const breastDome = new THREE.Mesh(breastDomeGeo, this.titaniumMat);
    breastDome.scale.set(1.06, 0.88, 0.56);
    breastDome.position.set(0, 3.75, 1.5);
    this.torsoRoot.add(breastDome);

    // Angled Upper Pectoral & Lower Rib Side Armor Plates
    const ribFlankGeo = new THREE.CylinderGeometry(1.1, 0.85, 5.4, 6);
    for (const side of [-1, 1]) {
      const flank = new THREE.Mesh(ribFlankGeo, this.darkFrameMat);
      flank.position.set(side * 4.55, 3.2, 0.45);
      flank.rotation.z = side * 0.24;
      this.torsoRoot.add(flank);
    }

    // Heavy Arched Collar Hood around the recessed head
    const collarArcGeo = new THREE.TorusGeometry(2.35, 0.72, 12, 24, Math.PI * 1.12);
    const collarArc = new THREE.Mesh(collarArcGeo, this.titaniumMat);
    collarArc.position.set(0, 6.55, 0.75);
    collarArc.rotation.x = 0.32;
    collarArc.rotation.z = -0.18;
    this.torsoRoot.add(collarArc);

    // Heavy Dorsal Backpack Reactor Housing (tapered armored nacelle)
    const backPackGeo = new THREE.CylinderGeometry(3.8, 3.0, 6.0, 6);
    backPackGeo.rotateY(Math.PI / 6);
    const backPack = new THREE.Mesh(backPackGeo, this.darkFrameMat);
    backPack.scale.set(1.15, 1.0, 0.58);
    backPack.position.set(0, 4.1, -3.25);
    this.torsoRoot.add(backPack);
    this.ownedGeometries.push(ribFlankGeo);

    // --- SIGNATURE CHEST REACTOR CORE (Huge Concentric Crimson Plasma Reactor) ---
    const reactorGroup = new THREE.Group();
    reactorGroup.position.set(0, 3.65, 3.72);
    this.torsoRoot.add(reactorGroup);

    // Outer beveled steel bezel housing
    const bezelGeo = new THREE.TorusGeometry(2.15, 0.36, 14, 32);
    const bezel = new THREE.Mesh(bezelGeo, this.darkFrameMat);
    reactorGroup.add(bezel);

    // Dark recessed reactor pit
    const pitGeo = new THREE.CylinderGeometry(1.95, 1.95, 0.32, 28);
    pitGeo.rotateX(Math.PI / 2);
    const pit = new THREE.Mesh(pitGeo, this.darkFrameMat);
    pit.position.z = -0.14;
    reactorGroup.add(pit);

    // Concentric outer crimson plasma ring
    const outerGlowRingGeo = new THREE.TorusGeometry(1.62, 0.16, 12, 32);
    const outerGlowRing = new THREE.Mesh(outerGlowRingGeo, this.reactorRingMat);
    outerGlowRing.position.z = 0.08;
    reactorGroup.add(outerGlowRing);

    // Concentric inner bright crimson-pink ring
    const innerGlowRingGeo = new THREE.TorusGeometry(1.12, 0.12, 10, 28);
    const innerGlowRing = new THREE.Mesh(innerGlowRingGeo, this.reactorCoreMat);
    innerGlowRing.position.z = 0.14;
    reactorGroup.add(innerGlowRing);

    // Central incandescent crimson-white plasma orb
    const coreSphereGeo = new THREE.SphereGeometry(0.88, 20, 16);
    const coreSphere = new THREE.Mesh(coreSphereGeo, this.reactorCoreMat);
    coreSphere.scale.set(1, 1, 0.55);
    coreSphere.position.z = 0.16;
    reactorGroup.add(coreSphere);

    // Radial additive crimson chest reactor halo sprite
    const haloMat = new THREE.SpriteMaterial({
      map: tex.glowTexture,
      color: 0xff2448,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownedMaterials.push(haloMat);
    this.reactorHalo = new THREE.Sprite(haloMat);
    this.reactorHalo.position.z = 0.45;
    this.reactorHalo.scale.set(6.8, 6.8, 1);
    reactorGroup.add(this.reactorHalo);

    this.weakPointAnchor = new THREE.Object3D();
    this.weakPointAnchor.position.set(0, 0, 0.4);
    reactorGroup.add(this.weakPointAnchor);

    // --- 4 GLOWING AMBER-ORANGE WARNING LIGHTS ON CHEST PLATE ---
    const warnSocketGeo = new THREE.CylinderGeometry(0.46, 0.52, 0.34, 12);
    warnSocketGeo.rotateX(Math.PI / 2);
    const warnBulbGeo = new THREE.SphereGeometry(0.32, 12, 10);
    const warnCoords: Array<[number, number, number]> = [
      [-2.85, 6.25, 2.88], // Upper-right collar lamp
      [2.85, 6.25, 2.88],  // Upper-left collar lamp
      [-3.15, 1.55, 2.95], // Lower-right rib lamp
      [3.15, 1.55, 2.95],  // Lower-left rib lamp
    ];
    for (const [wx, wy, wz] of warnCoords) {
      const sock = new THREE.Mesh(warnSocketGeo, this.darkFrameMat);
      sock.position.set(wx, wy, wz);
      this.torsoRoot.add(sock);

      const bulb = new THREE.Mesh(warnBulbGeo, this.warningLightMat);
      bulb.position.set(wx, wy, wz + 0.16);
      this.torsoRoot.add(bulb);
    }

    // -----------------------------------------------------------------------
    // 5. Recessed Independently Rotating Armored Head + Narrow Crimson-Orange Visor
    // -----------------------------------------------------------------------
    this.headPivot = new THREE.Group();
    this.headPivot.position.set(0, 7.25, 0.95);
    this.torsoRoot.add(this.headPivot);

    const helmDomeGeo = new THREE.SphereGeometry(1.55, 18, 14);
    const helmDome = new THREE.Mesh(helmDomeGeo, this.titaniumMat);
    helmDome.scale.set(1.06, 0.92, 1.15);
    helmDome.position.y = 0.85;
    this.headPivot.add(helmDome);

    const jawArmorGeo = new THREE.BoxGeometry(2.35, 1.25, 2.15);
    const jawArmor = new THREE.Mesh(jawArmorGeo, this.darkFrameMat);
    jawArmor.position.set(0, 0.35, 0.42);
    this.headPivot.add(jawArmor);

    // Narrow glowing crimson-orange optical visor slit + intense right targeting eye
    const visorSlitGeo = new THREE.BoxGeometry(1.72, 0.24, 0.22);
    const visorSlit = new THREE.Mesh(visorSlitGeo, this.visorMat);
    visorSlit.position.set(0, 0.86, 1.56);
    this.headPivot.add(visorSlit);

    const visorEyeGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const visorEye = new THREE.Mesh(visorEyeGeo, this.visorMat);
    visorEye.position.set(-0.48, 0.88, 1.65);
    this.headPivot.add(visorEye);

    // -----------------------------------------------------------------------
    // 6. Huge Rounded Armored Pauldrons (Shoulders) & Dual Shoulder Exhaust Stacks
    // -----------------------------------------------------------------------
    const pauldronGeo = new THREE.SphereGeometry(
      3.55,
      22,
      16,
      0,
      Math.PI * 2,
      0,
      Math.PI * 0.62
    );
    const pauldronRimGeo = new THREE.TorusGeometry(3.48, 0.26, 10, 26);
    pauldronRimGeo.rotateX(Math.PI / 2);

    const stackGeo = new THREE.CylinderGeometry(0.92, 1.18, 3.6, 12);
    const stackLipGeo = new THREE.TorusGeometry(0.95, 0.16, 8, 16);
    stackLipGeo.rotateX(Math.PI / 2);
    const auxPipeGeo = new THREE.CylinderGeometry(0.24, 0.28, 2.9, 8);

    // Layered billowing fiery exhaust plumes (soft additive glow sprites + inner white-hot flame core)
    const outerFlameGeo = new THREE.SphereGeometry(1.05, 10, 8);
    outerFlameGeo.scale(0.95, 1.85, 0.95);
    outerFlameGeo.translate(0, 1.6, 0);
    const innerFlameGeo = new THREE.SphereGeometry(0.68, 8, 8);
    innerFlameGeo.scale(0.85, 1.55, 0.85);
    innerFlameGeo.translate(0, 1.15, 0);

    const outerFlameMat = new THREE.MeshBasicMaterial({
      color: 0xff4c12,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerFlameMat = new THREE.MeshBasicMaterial({
      color: 0xffe08a,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flameSpriteMatOuter = new THREE.SpriteMaterial({
      map: tex.glowTexture,
      color: 0xff5a18,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flameSpriteMatCore = new THREE.SpriteMaterial({
      map: tex.glowTexture,
      color: 0xffe8a0,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownedMaterials.push(
      outerFlameMat,
      innerFlameMat,
      flameSpriteMatOuter,
      flameSpriteMatCore
    );

    for (const side of [-1, 1] as const) {
      // Huge curved armored shoulder pauldron
      const pauldronGroup = new THREE.Group();
      pauldronGroup.position.set(side * 6.55, 5.45, 0.15);
      pauldronGroup.rotation.z = -side * 0.42;
      this.torsoRoot.add(pauldronGroup);

      const pDome = new THREE.Mesh(pauldronGeo, this.titaniumMat);
      pDome.scale.set(1.05, 0.92, 1.16);
      pauldronGroup.add(pDome);

      const pRim = new THREE.Mesh(pauldronRimGeo, this.darkFrameMat);
      pRim.position.y = -0.35;
      pRim.scale.set(1.05, 1, 1.16);
      pauldronGroup.add(pRim);

      // Large angled dorsal exhaust chimney stack
      const stackGroup = new THREE.Group();
      stackGroup.position.set(side * 3.85, 7.65, -0.85);
      stackGroup.rotation.z = -side * 0.42;
      stackGroup.rotation.x = -0.18;
      this.torsoRoot.add(stackGroup);

      const stackMesh = new THREE.Mesh(stackGeo, this.titaniumMat);
      stackMesh.position.y = 1.25;
      stackGroup.add(stackMesh);

      const stackLip = new THREE.Mesh(stackLipGeo, this.darkFrameMat);
      stackLip.position.y = 3.0;
      stackGroup.add(stackLip);

      // Glowing magma interior inside exhaust nozzle
      const exhaustCore = new THREE.Mesh(
        new THREE.CircleGeometry(0.84, 12),
        innerFlameMat
      );
      exhaustCore.rotation.x = -Math.PI / 2;
      exhaustCore.position.y = 2.95;
      stackGroup.add(exhaustCore);

      // Animated multi-layered billowing exhaust flame plume
      const flameGroup = new THREE.Group();
      flameGroup.position.y = 2.85;
      const outerFlame = new THREE.Mesh(outerFlameGeo, outerFlameMat);
      const innerFlame = new THREE.Mesh(innerFlameGeo, innerFlameMat);
      const plumeBase = new THREE.Sprite(flameSpriteMatCore);
      plumeBase.position.y = 1.1;
      plumeBase.scale.set(3.2, 4.4, 1);
      const plumeMid = new THREE.Sprite(flameSpriteMatOuter);
      plumeMid.position.y = 2.55;
      plumeMid.scale.set(4.5, 6.2, 1);
      const plumeTip = new THREE.Sprite(flameSpriteMatOuter);
      plumeTip.position.y = 4.25;
      plumeTip.scale.set(3.6, 5.0, 1);
      flameGroup.add(outerFlame, innerFlame, plumeBase, plumeMid, plumeTip);
      stackGroup.add(flameGroup);
      this.exhaustFlames.push(flameGroup);

      const smokeAnchor = new THREE.Object3D();
      smokeAnchor.position.y = 5.4;
      stackGroup.add(smokeAnchor);
      this.exhaustSmokeAnchors.push(smokeAnchor);

      // Flanking auxiliary vertical exhaust pipe right beside recessed head (per reference)
      const auxPipe = new THREE.Mesh(auxPipeGeo, this.steelPistonMat);
      auxPipe.position.set(side * 2.25, 8.2, -0.55);
      this.torsoRoot.add(auxPipe);
    }

    this.ownedGeometries.push(
      waistCoreGeo,
      waistRodGeo,
      chestMainGeo,
      breastDomeGeo,
      collarArcGeo,
      backPackGeo,
      bezelGeo,
      pitGeo,
      outerGlowRingGeo,
      innerGlowRingGeo,
      coreSphereGeo,
      warnSocketGeo,
      warnBulbGeo,
      helmDomeGeo,
      jawArmorGeo,
      visorSlitGeo,
      visorEyeGeo,
      pauldronGeo,
      pauldronRimGeo,
      stackGeo,
      stackLipGeo,
      auxPipeGeo,
      outerFlameGeo,
      innerFlameGeo
    );

    // -----------------------------------------------------------------------
    // 7. Dual Heavy Arms & Underslung 6-Barrel Rotary Autocannons + Ammo Drums/Belts
    // -----------------------------------------------------------------------
    this.leftArm = this.buildRotaryCannonArm(1);
    this.rightArm = this.buildRotaryCannonArm(-1);

    // -----------------------------------------------------------------------
    // 8. Dynamic Crimson Chest Light & Muzzle Fire Point Light
    // -----------------------------------------------------------------------
    if (enableLights) {
      this.chestPointLight = new THREE.PointLight(0xff1e42, 75, 42, 1.55);
      this.chestPointLight.position.set(0, 3.65, 5.2);
      this.torsoRoot.add(this.chestPointLight);

      this.firePointLight = new THREE.PointLight(0xff6222, 0, 56, 1.45);
      this.firePointLight.position.set(0, 2.2, 9.5);
      this.torsoRoot.add(this.firePointLight);
    } else {
      this.chestPointLight = null;
      this.firePointLight = null;
    }

    // -----------------------------------------------------------------------
    // 9. Pooled World-Space VFX (Smoke Plumes, Foot/Flare Sparks, Tracers, Overdrive Shockwave)
    // -----------------------------------------------------------------------
    // 40 pooled smoke/dust clouds (exhaust smoke + footstep dust)
    for (let i = 0; i < 40; i++) {
      const sMat = new THREE.SpriteMaterial({
        map: tex.smokeTexture,
        color: 0x9aa8ba,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.ownedMaterials.push(sMat);
      const sp = new THREE.Sprite(sMat);
      sp.visible = false;
      this.fxWorldGroup.add(sp);
      this.smokePlumes.push({
        sprite: sp,
        active: false,
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 2.0,
        startScale: 2.0,
        endScale: 8.0,
        maxOpacity: 0.45,
      });
    }

    // 56 pooled orange metallic sparks (footstep impacts + skyward overdrive flare embers)
    const sparkGeo = new THREE.BoxGeometry(0.18, 0.18, 1.15);
    this.ownedGeometries.push(sparkGeo);
    for (let i = 0; i < 56; i++) {
      const spMat = new THREE.MeshBasicMaterial({
        color: 0xff8a2b,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.ownedMaterials.push(spMat);
      const m = new THREE.Mesh(sparkGeo, spMat);
      m.visible = false;
      this.fxWorldGroup.add(m);
      this.sparks.push({
        mesh: m,
        active: false,
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.8,
        gravity: 24,
      });
    }

    // 28 pooled Gatling glowing orange-red tracer streams
    const tracerGeo = new THREE.CylinderGeometry(0.14, 0.16, 4.8, 6);
    tracerGeo.rotateX(Math.PI / 2);
    const tracerMat = new THREE.MeshBasicMaterial({
      color: 0xff5a24,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownedGeometries.push(tracerGeo);
    this.ownedMaterials.push(tracerMat);
    for (let i = 0; i < 28; i++) {
      const tm = new THREE.Mesh(tracerGeo, tracerMat);
      tm.visible = false;
      this.fxWorldGroup.add(tm);
      this.tracers.push({
        mesh: tm,
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.85,
      });
    }

    // Massive Overdrive Ground Thermal Shockwave Ring (Outer + Inner Heat Wave)
    const ringGeo = new THREE.RingGeometry(0.76, 1.0, 64);
    ringGeo.rotateX(-Math.PI / 2);
    this.shockwaveMat = new THREE.MeshBasicMaterial({
      color: 0xff2a1e,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.shockwaveRing = new THREE.Mesh(ringGeo, this.shockwaveMat);
    this.shockwaveRing.visible = false;
    this.fxWorldGroup.add(this.shockwaveRing);

    const innerRingGeo = new THREE.RingGeometry(0.45, 0.82, 48);
    innerRingGeo.rotateX(-Math.PI / 2);
    this.shockwaveInnerMat = new THREE.MeshBasicMaterial({
      color: 0xffaa33,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.shockwaveInnerRing = new THREE.Mesh(innerRingGeo, this.shockwaveInnerMat);
    this.shockwaveInnerRing.visible = false;
    this.fxWorldGroup.add(this.shockwaveInnerRing);
    this.ownedGeometries.push(ringGeo, innerRingGeo);
    this.ownedMaterials.push(this.shockwaveMat, this.shockwaveInnerMat);

    // Initialize standing IK pose
    this.applyBipedalIK(0, 0, 0, 0, () => 0);
  }

  private buildHeavyLeg(side: 1 | -1): LegRig {
    const thighLen = 5.75;
    const shinLen = 5.65;

    // Thigh segment aligned along -Y from 0 to -thighLen
    const thighGroup = new THREE.Group();
    this.group.add(thighGroup);

    // Sculpted Tapered Armored Thigh (wider flared hip armor tapering into heavy knee joint)
    const thighArmorGeo = new THREE.CylinderGeometry(1.92, 1.48, thighLen * 0.94, 8);
    thighArmorGeo.rotateY(Math.PI / 8);
    const thighArmor = new THREE.Mesh(thighArmorGeo, this.titaniumMat);
    thighArmor.scale.set(1.04, 1.0, 1.14);
    thighArmor.position.set(0, -thighLen * 0.48, 0.15);
    thighGroup.add(thighArmor);

    const thighInnerGeo = new THREE.CylinderGeometry(0.88, 0.8, thighLen * 0.96, 10);
    const thighInner = new THREE.Mesh(thighInnerGeo, this.darkFrameMat);
    thighInner.position.set(0, -thighLen * 0.5, -0.42);
    thighGroup.add(thighInner);

    // Heavy cylindrical beveled knee armor dome + recessed crimson joint vent
    const kneeCapGeo = new THREE.CylinderGeometry(1.48, 1.48, 2.95, 14);
    kneeCapGeo.rotateZ(Math.PI / 2);
    const kneeCap = new THREE.Mesh(kneeCapGeo, this.darkFrameMat);
    kneeCap.position.set(0, -thighLen, 0.55);
    thighGroup.add(kneeCap);

    const kneeGlowGeo = new THREE.BoxGeometry(1.65, 0.24, 0.3);
    const kneeGlow = new THREE.Mesh(kneeGlowGeo, this.visorMat);
    kneeGlow.position.set(0, -thighLen + 0.35, 1.75);
    thighGroup.add(kneeGlow);

    // Sculpted Flared Armored Greave / Shin (widening dramatically toward massive hydraulic boots)
    const shinGroup = new THREE.Group();
    this.group.add(shinGroup);

    const shinGreaveGeo = new THREE.CylinderGeometry(1.56, 2.18, shinLen * 0.9, 8);
    shinGreaveGeo.rotateY(Math.PI / 8);
    const shinGreave = new THREE.Mesh(shinGreaveGeo, this.titaniumMat);
    shinGreave.scale.set(1.02, 1.0, 1.16);
    shinGreave.position.set(0, -shinLen * 0.48, 0.35);
    shinGroup.add(shinGreave);

    // Tapered front armored shin shield plate
    const shinPlateGeo = new THREE.CylinderGeometry(1.05, 1.38, shinLen * 0.72, 6);
    shinPlateGeo.rotateY(Math.PI / 6);
    const shinPlate = new THREE.Mesh(shinPlateGeo, this.darkFrameMat);
    shinPlate.scale.set(1.05, 1.0, 0.42);
    shinPlate.position.set(0, -shinLen * 0.48, 2.02);
    shinPlate.rotation.x = 0.08;
    shinGroup.add(shinPlate);

    // Rear calf steel hydraulic shock piston
    const calfPistonGeo = new THREE.CylinderGeometry(0.32, 0.32, shinLen * 0.82, 10);
    const calfPiston = new THREE.Mesh(calfPistonGeo, this.steelPistonMat);
    calfPiston.position.set(0, -shinLen * 0.48, -1.78);
    shinGroup.add(calfPiston);

    // Wide Multi-Toed Mechanical Foot (pivoted flush at ground y = 0)
    const footGroup = new THREE.Group();
    this.group.add(footGroup);

    const ankleDrumGeo = new THREE.CylinderGeometry(1.25, 1.48, 1.45, 12);
    const ankleDrum = new THREE.Mesh(ankleDrumGeo, this.darkFrameMat);
    ankleDrum.position.set(0, 1.15, 0);
    footGroup.add(ankleDrum);

    const footSoleGeo = new THREE.BoxGeometry(3.45, 0.78, 3.35);
    const footSole = new THREE.Mesh(footSoleGeo, this.titaniumMat);
    footSole.position.set(0, 0.39, 0.25);
    footGroup.add(footSole);

    // 3 heavy splayed armored front toes + rear stabilizer heel claw
    const toeGeo = new THREE.BoxGeometry(0.95, 0.72, 1.85);
    for (const [tx, rotY] of [
      [-1.18, -0.22],
      [0, 0],
      [1.18, 0.22],
    ]) {
      const toe = new THREE.Mesh(toeGeo, this.titaniumMat);
      toe.position.set(tx, 0.36, 2.25);
      toe.rotation.y = rotY;
      footGroup.add(toe);
    }

    const heelGeo = new THREE.BoxGeometry(2.2, 0.72, 1.45);
    const heel = new THREE.Mesh(heelGeo, this.darkFrameMat);
    heel.position.set(0, 0.36, -1.85);
    footGroup.add(heel);

    this.ownedGeometries.push(
      thighArmorGeo,
      thighInnerGeo,
      kneeCapGeo,
      kneeGlowGeo,
      shinGreaveGeo,
      shinPlateGeo,
      calfPistonGeo,
      ankleDrumGeo,
      footSoleGeo,
      toeGeo,
      heelGeo
    );

    return {
      side,
      hipOffset: new THREE.Vector3(side * 3.15, -0.45, 0),
      thighGroup,
      shinGroup,
      footGroup,
      thighLen,
      shinLen,
    };
  }

  private buildRotaryCannonArm(side: 1 | -1): ArmRig {
    const shoulderPivot = new THREE.Group();
    shoulderPivot.position.set(side * 6.95, 4.95, 0.25);
    this.torsoRoot.add(shoulderPivot);

    // Heavy Upper Arm + Elbow Hinge
    const upperArmGeo = new THREE.BoxGeometry(2.45, 4.65, 2.55);
    const upperArm = new THREE.Mesh(upperArmGeo, this.darkFrameMat);
    upperArm.position.set(side * 0.45, -2.15, 0);
    upperArm.rotation.z = side * 0.16;
    shoulderPivot.add(upperArm);

    const elbowGeo = new THREE.CylinderGeometry(1.18, 1.18, 2.75, 12);
    elbowGeo.rotateZ(Math.PI / 2);
    const elbow = new THREE.Mesh(elbowGeo, this.titaniumMat);
    elbow.position.set(side * 0.85, -4.35, 0.35);
    shoulderPivot.add(elbow);

    // Forearm Weapon Recoil Assembly (angled slightly forward-outward at rest)
    const recoilGroup = new THREE.Group();
    recoilGroup.position.set(side * 1.15, -4.45, 0.85);
    shoulderPivot.add(recoilGroup);

    // Chunky Armored Forearm Breech Housing
    const housingGeo = new THREE.BoxGeometry(2.55, 2.45, 4.2);
    const housing = new THREE.Mesh(housingGeo, this.titaniumMat);
    housing.position.set(0, 0, 1.45);
    recoilGroup.add(housing);

    // Underslung Heavy Cylindrical Ammo Drum (matching Goliath_61aff23a.jpg)
    const drumGeo = new THREE.CylinderGeometry(1.18, 1.18, 2.35, 16);
    drumGeo.rotateZ(Math.PI / 2);
    const drum = new THREE.Mesh(drumGeo, this.darkFrameMat);
    drum.position.set(-side * 0.15, -2.05, 1.35);
    recoilGroup.add(drum);

    const drumCapGeo = new THREE.CylinderGeometry(0.65, 0.65, 2.48, 12);
    drumCapGeo.rotateZ(Math.PI / 2);
    const drumCap = new THREE.Mesh(drumCapGeo, this.steelPistonMat);
    drumCap.position.set(-side * 0.15, -2.05, 1.35);
    recoilGroup.add(drumCap);

    // Segmented Curved Metallic Ammo Feed Belt looping from Drum into Breech
    const linkGeo = new THREE.BoxGeometry(0.42, 0.24, 0.72);
    for (let k = 0; k < 8; k++) {
      const ang = (k / 7) * Math.PI * 0.82 - 0.18;
      const link = new THREE.Mesh(linkGeo, this.steelPistonMat);
      link.position.set(
        side * (0.88 + Math.sin(ang) * 0.68),
        -2.05 + (k / 7) * 2.15,
        1.55 + Math.cos(ang) * 0.45
      );
      link.rotation.z = side * (0.4 - (k / 7) * 0.75);
      recoilGroup.add(link);
    }

    // 6-Barrel Spinning Rotary Minigun Cluster
    const rotaryCluster = new THREE.Group();
    rotaryCluster.position.set(0, -0.05, 3.55);
    recoilGroup.add(rotaryCluster);

    const barrelLen = 5.45;
    const barrelGeo = new THREE.CylinderGeometry(0.16, 0.18, barrelLen, 8);
    barrelGeo.rotateX(Math.PI / 2);
    const barrelRingDist = 0.56;

    for (let b = 0; b < 6; b++) {
      const a = (b / 6) * Math.PI * 2;
      const bMesh = new THREE.Mesh(barrelGeo, this.steelPistonMat);
      bMesh.position.set(
        Math.cos(a) * barrelRingDist,
        Math.sin(a) * barrelRingDist,
        barrelLen * 0.5
      );
      rotaryCluster.add(bMesh);
    }

    // Glowing inner rotary heat core spindle
    const spindleGeo = new THREE.CylinderGeometry(0.3, 0.34, barrelLen * 0.92, 10);
    spindleGeo.rotateX(Math.PI / 2);
    const spindle = new THREE.Mesh(spindleGeo, this.barrelHeatMat);
    spindle.position.z = barrelLen * 0.46;
    rotaryCluster.add(spindle);

    // 3 Heavy Circular Barrel Clamp Rings
    const clampGeo = new THREE.CylinderGeometry(0.84, 0.84, 0.36, 16);
    clampGeo.rotateX(Math.PI / 2);
    for (const cz of [0.85, 2.85, 4.95]) {
      const clamp = new THREE.Mesh(clampGeo, this.darkFrameMat);
      clamp.position.z = cz;
      rotaryCluster.add(clamp);
    }

    const muzzleAnchor = new THREE.Object3D();
    muzzleAnchor.position.set(0, -0.05, 9.2);
    recoilGroup.add(muzzleAnchor);

    // Starburst Muzzle Flash Group
    const muzzleFlash = new THREE.Group();
    muzzleFlash.position.set(0, -0.05, 9.35);
    muzzleFlash.visible = false;
    recoilGroup.add(muzzleFlash);

    const muzzleFlashMat = new THREE.MeshBasicMaterial({
      color: 0xff6a24,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flashConeGeo = new THREE.ConeGeometry(1.15, 4.8, 8);
    flashConeGeo.rotateX(Math.PI / 2);
    const flashCone = new THREE.Mesh(flashConeGeo, muzzleFlashMat);
    flashCone.position.z = 2.0;
    muzzleFlash.add(flashCone);

    const flashCoreGeo = new THREE.SphereGeometry(1.05, 10, 8);
    const flashCoreMat = new THREE.MeshBasicMaterial({
      color: 0xfff0cc,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flashCore = new THREE.Mesh(flashCoreGeo, flashCoreMat);
    muzzleFlash.add(flashCore);

    this.ownedGeometries.push(
      upperArmGeo,
      elbowGeo,
      housingGeo,
      drumGeo,
      drumCapGeo,
      linkGeo,
      barrelGeo,
      spindleGeo,
      clampGeo,
      flashConeGeo,
      flashCoreGeo
    );
    this.ownedMaterials.push(muzzleFlashMat, flashCoreMat);

    return {
      side,
      shoulderPivot,
      recoilGroup,
      rotaryCluster,
      muzzleFlash,
      muzzleFlashMat,
      muzzleAnchor,
      recoilAmount: 0,
      flashTimer: 0,
    };
  }

  // -------------------------------------------------------------------------
  // Public Control & Boss Event Triggers
  // -------------------------------------------------------------------------

  public triggerOverdriveShockwave(): void {
    this.overdriveActive = true;
    this.overdriveTimer = 0;
    this.overdriveReleased = false;
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.14;
  }

  public getWeakPointWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.weakPointAnchor.getWorldPosition(target);
  }

  public setFlirMode(flir: boolean): void {
    if (this.isFlir === flir) return;
    this.isFlir = flir;
    if (flir) {
      this.titaniumMat.color.setHex(0xffd278);
      this.titaniumMat.emissive.setHex(0x883800);
      this.titaniumMat.emissiveIntensity = 0.85;
      this.reactorCoreMat.emissive.setHex(0xffffff);
    } else {
      this.titaniumMat.color.setHex(0x66748a);
      this.titaniumMat.emissive.setHex(0x000000);
      this.titaniumMat.emissiveIntensity = 0;
      this.reactorCoreMat.emissive.setHex(0xff1e42);
    }
  }

  /**
   * Main standalone Boss update loop supporting all 5 interactive states:
   * IDLE_MENACING | STOMP_MARCH | GATLING_BARRAGE | OVERDRIVE_SHOCKWAVE | FOLLOW_CURSOR
   */
  public update(
    dt: number,
    state: GoliathState,
    options: GoliathUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const marchMult = options.marchSpeed ?? 1.0;
    const getGroundHeight = options.getGroundHeight ?? (() => 0);

    this.simTime += safeDt;

    // -----------------------------------------------------------------------
    // 1. State Machine: Movement, Torso Aim, Head Scan, Minigun Spin & Overdrive
    // -----------------------------------------------------------------------
    let targetSpeed = 0;
    let targetYawRate = 0;
    let desiredTorsoYaw = 0;
    let desiredHeadYaw = Math.sin(this.simTime * 0.65) * 0.48;
    let triggerGuns = false;
    let leftArmPitch = -0.14;
    let rightArmPitch = -0.14;
    let leftArmSpread = 0.24;
    let rightArmSpread = -0.24;
    let overdrivePower = 0;
    let wideStance = 0;

    if (state === 'IDLE_MENACING') {
      targetSpeed = 0;
      desiredTorsoYaw = Math.sin(this.simTime * 0.42) * 0.14;
      desiredHeadYaw = Math.sin(this.simTime * 0.8) * 0.56;
      leftArmPitch = -0.1 + Math.sin(this.simTime * 1.4) * 0.04;
      rightArmPitch = -0.1 + Math.cos(this.simTime * 1.4) * 0.04;
    } else if (state === 'STOMP_MARCH') {
      targetSpeed = 5.4 * marchMult;
      const bounds = options.avenueBoundsZ ?? [-48, 36];
      if (this.position.z > bounds[1]) {
        this.position.z = bounds[0];
      }
      desiredHeadYaw = Math.sin(this.simTime * 0.6) * 0.32;
      leftArmPitch = -0.18;
      rightArmPitch = -0.18;
    } else if (state === 'GATLING_BARRAGE') {
      targetSpeed = 0;
      triggerGuns = true;

      if (options.aimTarget) {
        const dx = options.aimTarget.x - this.position.x;
        const dz = options.aimTarget.z - this.position.z;
        desiredTorsoYaw = THREE.MathUtils.clamp(
          wrapAngleRad(Math.atan2(dx, dz) - this.yaw),
          -1.15,
          1.15
        );
        const horiz = Math.max(8, Math.hypot(dx, dz));
        const aimPitch = THREE.MathUtils.clamp(
          Math.atan2(options.aimTarget.y - (this.position.y + 13.5), horiz),
          -0.45,
          0.35
        );
        leftArmPitch = -aimPitch;
        rightArmPitch = -aimPitch;
      } else {
        desiredTorsoYaw = Math.sin(this.simTime * 0.72) * 0.44;
        leftArmPitch = -0.06;
        rightArmPitch = -0.06;
      }
      desiredHeadYaw = desiredTorsoYaw * 0.4;
      leftArmSpread = 0.08;
      rightArmSpread = -0.08;
    } else if (state === 'OVERDRIVE_SHOCKWAVE') {
      targetSpeed = 0;
      wideStance = 1.0;

      if (!this.overdriveActive) {
        this.triggerOverdriveShockwave();
      }

      this.overdriveTimer += safeDt;
      if (this.overdriveTimer < 0.85) {
        // Charge-up: crouch slightly, plant feet wide, throw massive arms back!
        const u = this.overdriveTimer / 0.85;
        overdrivePower = u;
        leftArmPitch = 0.32 * u;
        rightArmPitch = 0.32 * u;
        leftArmSpread = 0.24 + 0.42 * u;
        rightArmSpread = -0.24 - 0.42 * u;
        desiredHeadYaw = 0;
      } else {
        if (!this.overdriveReleased) {
          this.overdriveReleased = true;
          this.releaseOverdriveShockwave(getGroundHeight);
        }
        const post = this.overdriveTimer - 0.85;
        overdrivePower = Math.max(0, 1 - post / 1.45);
        leftArmPitch = 0.32 * overdrivePower - 0.12 * (1 - overdrivePower);
        rightArmPitch = 0.32 * overdrivePower - 0.12 * (1 - overdrivePower);
        leftArmSpread = 0.24 + 0.38 * overdrivePower;
        rightArmSpread = -0.24 - 0.38 * overdrivePower;

        if (this.overdriveTimer > 2.85) {
          // Loop Boss Phase 2 Overdrive pulse automatically while state remains selected
          this.overdriveTimer = 0;
          this.overdriveReleased = false;
        }
      }
    } else if (state === 'FOLLOW_CURSOR') {
      const target = options.cursorTarget;
      if (target) {
        const dx = target.x - this.position.x;
        const dz = target.z - this.position.z;
        const dist = Math.hypot(dx, dz);
        const worldAngle = Math.atan2(dx, dz);
        const yawErr = wrapAngleRad(worldAngle - this.yaw);

        // Upper torso & dual miniguns independently track cursor/target
        desiredTorsoYaw = THREE.MathUtils.clamp(yawErr, -1.05, 1.05);
        desiredHeadYaw = THREE.MathUtils.clamp(yawErr * 0.45, -0.55, 0.55);

        if (dist > 11.5) {
          targetYawRate = THREE.MathUtils.clamp(yawErr * 1.1, -0.75, 0.75);
          targetSpeed = Math.min(6.2 * marchMult, (dist - 9.5) * 0.8) * Math.max(0.25, Math.cos(yawErr));
        } else {
          targetSpeed = 0;
          targetYawRate = Math.abs(yawErr) > 0.2 ? THREE.MathUtils.clamp(yawErr * 0.8, -0.55, 0.55) : 0;
        }

        // Spin up & fire periodic bursts when aimed at cursor
        if (Math.abs(yawErr) < 0.75) {
          triggerGuns = dist < 34;
          leftArmSpread = 0.12;
          rightArmSpread = -0.12;
          leftArmPitch = 0.16;
          rightArmPitch = 0.16;
        }
      }
    }

    if (state !== 'OVERDRIVE_SHOCKWAVE') {
      this.overdriveActive = false;
    }

    // Smooth heavy colossal inertia
    this.linearSpeed = THREE.MathUtils.damp(this.linearSpeed, targetSpeed, 3.2, safeDt);
    this.yaw = wrapAngleRad(this.yaw + targetYawRate * safeDt);
    this.position.x += Math.sin(this.yaw) * this.linearSpeed * safeDt;
    this.position.z += Math.cos(this.yaw) * this.linearSpeed * safeDt;

    const groundY = getGroundHeight(this.position.x, this.position.z);
    this.position.y = groundY;
    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;

    // -----------------------------------------------------------------------
    // 2. Heavy Bipedal IK & Colossus Stomp Gait
    // -----------------------------------------------------------------------
    const isMarching = Math.abs(this.linearSpeed) > 0.35;
    let leftFootZ = 0.4;
    let rightFootZ = -0.4;
    let leftFootLift = 0;
    let rightFootLift = 0;
    let hipShiftX = 0;
    let hipHeaveY = Math.sin(this.simTime * 1.9) * 0.18; // heavy hydraulic breathing at idle
    let hipRoll = 0;
    let gaitTorsoTwist = 0;

    if (isMarching) {
      const cyclesPerSec = (Math.abs(this.linearSpeed) / 12.2) * 1.05;
      const gait = stepColossusGait(this.gaitPhase, safeDt, cyclesPerSec, 6.4, 3.1);
      this.gaitPhase = gait.phase;
      leftFootZ = gait.leftFootZ;
      rightFootZ = gait.rightFootZ;
      leftFootLift = gait.leftFootLift;
      rightFootLift = gait.rightFootLift;
      hipShiftX = gait.hipShiftX;
      hipHeaveY = gait.hipHeaveY;
      hipRoll = gait.hipRoll;
      gaitTorsoTwist = gait.torsoTwistY;

      // Earth-shaking Foot Slam Impact -> Orange metallic sparks + ground dust clouds + camera shake callback!
      if (gait.footstepImpact) {
        this.emitFootstepImpact(
          gait.footstepImpact,
          gait.footstepImpact === 'left' ? leftFootZ : rightFootZ,
          getGroundHeight
        );
      }
    } else if (wideStance > 0.1) {
      // Wide braced overdrive stance with slight hydraulic crouch
      hipHeaveY = -0.85 * overdrivePower;
      leftFootZ = 0.85;
      rightFootZ = -0.85;
    }

    // Apply Pelvis Height/Shift/Roll & Solve 2-Bone Analytical Bipedal IK for Both Legs
    this.pelvisRoot.position.x = THREE.MathUtils.damp(this.pelvisRoot.position.x, hipShiftX, 8, safeDt);
    this.pelvisRoot.position.y = THREE.MathUtils.damp(this.pelvisRoot.position.y, 11.2 + hipHeaveY, 9, safeDt);
    this.pelvisRoot.rotation.z = THREE.MathUtils.damp(this.pelvisRoot.rotation.z, hipRoll, 8, safeDt);

    this.applyBipedalIK(
      leftFootZ,
      leftFootLift,
      rightFootZ,
      rightFootLift,
      getGroundHeight,
      wideStance * 1.15
    );

    // -----------------------------------------------------------------------
    // 3. Independent Torso Twist, Breathing, Recessed Head Scan & Arm Aiming
    // -----------------------------------------------------------------------
    this.torsoYaw = THREE.MathUtils.damp(
      this.torsoYaw,
      desiredTorsoYaw + gaitTorsoTwist,
      4.5,
      safeDt
    );
    this.waistPivot.rotation.y = this.torsoYaw;
    // Heavy hydraulic chest breathing + slight overdrive lean-back
    this.torsoRoot.position.y = 2.0 + Math.sin(this.simTime * 2.1) * 0.14;
    this.torsoRoot.rotation.x = THREE.MathUtils.damp(
      this.torsoRoot.rotation.x,
      overdrivePower > 0.05 ? -0.16 * overdrivePower : isMarching ? 0.05 : 0.02,
      5.5,
      safeDt
    );

    this.headYaw = THREE.MathUtils.damp(this.headYaw, desiredHeadYaw, 5.2, safeDt);
    this.headPivot.rotation.y = this.headYaw;

    // -----------------------------------------------------------------------
    // 4. Dual 6-Barrel Rotary Autocannons (Spin-Up Inertia + Alternating Tracers & Recoil)
    // -----------------------------------------------------------------------
    const spinRes = stepRotarySpinUp(this.rotarySpin, triggerGuns, safeDt);
    this.rotarySpin = spinRes.spin;
    this.rotaryAngle += this.rotarySpin * 28.0 * safeDt;
    this.leftArm.rotaryCluster.rotation.z = this.rotaryAngle;
    this.rightArm.rotaryCluster.rotation.z = -this.rotaryAngle;
    this.barrelHeatMat.emissiveIntensity = 0.45 + this.rotarySpin * 3.6 + overdrivePower * 2.2;

    if (spinRes.canFire) {
      this.fireCadenceTimer -= safeDt;
      if (this.fireCadenceTimer <= 0) {
        this.fireCadenceTimer = 0.075; // rapid 13.3 rounds/s alternating dual minigun hail!
        const arm = this.nextFireArm === 0 ? this.leftArm : this.rightArm;
        this.nextFireArm = this.nextFireArm === 0 ? 1 : 0;
        this.fireRotaryTracer(arm);
      }
    }

    // Update both arms pitch, spread, alternating recoil kickback, and muzzle flash fade
    const updateArm = (arm: ArmRig, targetPitch: number, targetSpread: number) => {
      arm.recoilAmount = THREE.MathUtils.damp(arm.recoilAmount, 0, 14, safeDt);
      arm.shoulderPivot.rotation.x = THREE.MathUtils.damp(
        arm.shoulderPivot.rotation.x,
        targetPitch - arm.recoilAmount * 0.1,
        6.5,
        safeDt
      );
      arm.shoulderPivot.rotation.z = THREE.MathUtils.damp(
        arm.shoulderPivot.rotation.z,
        targetSpread,
        5.5,
        safeDt
      );
      arm.recoilGroup.position.z = 0.85 - arm.recoilAmount * 0.72;

      if (arm.flashTimer > 0) {
        arm.flashTimer = Math.max(0, arm.flashTimer - safeDt);
        const f = arm.flashTimer / 0.065;
        arm.muzzleFlash.visible = true;
        arm.muzzleFlash.scale.set(0.8 + f * 0.65, 0.8 + f * 0.65, 0.75 + f * 1.0);
        arm.muzzleFlash.rotation.z = this.simTime * 42 + arm.side;
        arm.muzzleFlashMat.opacity = f * 0.95;
      } else {
        arm.muzzleFlash.visible = false;
      }
    };
    updateArm(this.leftArm, leftArmPitch, leftArmSpread);
    updateArm(this.rightArm, rightArmPitch, rightArmSpread);

    if (this.firePointLight) {
      const flashMax = Math.max(this.leftArm.flashTimer, this.rightArm.flashTimer) / 0.065;
      this.firePointLight.intensity = flashMax * 95 + overdrivePower * 80;
    }

    // -----------------------------------------------------------------------
    // 5. Chest Reactor Pulse, 4 Warning Lights & Dual Shoulder Exhaust Flames/Smoke
    // -----------------------------------------------------------------------
    const pulseFreq =
      state === 'OVERDRIVE_SHOCKWAVE'
        ? 14.0
        : state === 'GATLING_BARRAGE'
          ? 9.5
          : state === 'STOMP_MARCH'
            ? 5.2
            : 3.0;
    const pulse = 0.85 + 0.15 * Math.sin(this.simTime * pulseFreq);
    const overdriveBoost = 1 + overdrivePower * 1.45;

    this.reactorCoreMat.emissiveIntensity = 4.5 * pulse * overdriveBoost;
    this.reactorRingMat.emissiveIntensity = 3.8 * pulse * overdriveBoost;
    this.warningLightMat.emissiveIntensity =
      (2.4 + 1.8 * (0.5 + 0.5 * Math.sin(this.simTime * pulseFreq * 1.25))) * overdriveBoost;

    const haloScale = (6.4 + 0.8 * pulse) * (1 + overdrivePower * 0.65);
    this.reactorHalo.scale.set(haloScale, haloScale, 1);

    if (this.chestPointLight) {
      this.chestPointLight.intensity = (72 + 16 * pulse) * overdriveBoost;
    }

    // Flickering shoulder exhaust flames + continuous dark rising smoke plumes
    for (let i = 0; i < this.exhaustFlames.length; i++) {
      const fl = this.exhaustFlames[i];
      const flickA = 0.85 + Math.sin(this.simTime * 29 + i * 2.1) * 0.16;
      const flickB = 0.82 + Math.cos(this.simTime * 37 + i * 1.3) * 0.22;
      const jetBoost = 1.0 + this.rotarySpin * 0.35 + overdrivePower * 1.35;
      fl.scale.set(flickA * (1 + overdrivePower * 0.35), flickB * jetBoost, flickA * (1 + overdrivePower * 0.35));
    }

    this.exhaustSmokeTimer -= safeDt;
    if (this.exhaustSmokeTimer <= 0) {
      this.exhaustSmokeTimer = overdrivePower > 0.2 ? 0.06 : 0.12;
      this.group.updateMatrixWorld(true);
      for (let i = 0; i < this.exhaustSmokeAnchors.length; i++) {
        this.exhaustSmokeAnchors[i].getWorldPosition(_vA);
        const sideSign = i === 0 ? -1 : 1;
        this.spawnSmokePlume(
          _vA.x,
          _vA.y,
          _vA.z,
          sideSign * (1.8 + Math.random() * 1.8),
          5.5 + Math.random() * 3.8 + overdrivePower * 4.5,
          -1.5 + (Math.random() - 0.5) * 2.0,
          2.2 * this.scaleFactor,
          7.8 * this.scaleFactor,
          1.75 + Math.random() * 0.75,
          0x4c5666,
          0.42
        );
      }
    }

    // Hit Flash Decay
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - safeDt);
      if (!this.isFlir) {
        this.titaniumMat.emissive.setHex(0xff2a4b);
        this.titaniumMat.emissiveIntensity = (this.hitFlashTimer / 0.14) * 1.1;
      }
    } else if (!this.isFlir && this.titaniumMat.emissiveIntensity > 0) {
      this.titaniumMat.emissiveIntensity = 0;
    }

    // Step world-space pooled particles, tracers & thermal shockwave ring
    this.stepWorldVfx(safeDt);
  }

  /**
   * Direct pose synchronization API for Protocole AEGIS (`GameEngine.ts`)
   * drives Goliath's 2-bone bipedal stomp-march, torso aim, dual rotary miniguns & Phase-2 overdrive!
   */
  public syncExternalPose(
    dt: number,
    x: number,
    groundY: number,
    z: number,
    yaw: number,
    linearSpeed: number,
    aimTarget: THREE.Vector3 | null,
    isFiring: boolean,
    triggerOverdrive: boolean
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.simTime += safeDt;

    this.position.set(x, groundY, z);
    this.yaw = yaw;
    this.linearSpeed = linearSpeed;
    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;

    if (triggerOverdrive && !this.overdriveActive) {
      this.triggerOverdriveShockwave();
    }

    let overdrivePower = 0;
    let wideStance = 0;
    let leftArmPitch = -0.14;
    let rightArmPitch = -0.14;
    let leftArmSpread = 0.2;
    let rightArmSpread = -0.2;
    let desiredTorsoYaw = 0;
    let desiredHeadYaw = Math.sin(this.simTime * 0.65) * 0.35;

    if (aimTarget) {
      const dx = aimTarget.x - x;
      const dz = aimTarget.z - z;
      desiredTorsoYaw = THREE.MathUtils.clamp(
        wrapAngleRad(Math.atan2(dx, dz) - yaw),
        -1.15,
        1.15
      );
      const horiz = Math.max(10, Math.hypot(dx, dz));
      const aimPitch = THREE.MathUtils.clamp(
        Math.atan2(aimTarget.y - (groundY + 13.5), horiz),
        -0.42,
        0.32
      );
      leftArmPitch = -aimPitch;
      rightArmPitch = -aimPitch;
      desiredHeadYaw = desiredTorsoYaw * 0.45;
      if (isFiring) {
        leftArmSpread = 0.08;
        rightArmSpread = -0.08;
      }
    }

    if (this.overdriveActive) {
      wideStance = 1.0;
      this.overdriveTimer += safeDt;
      if (this.overdriveTimer < 0.85) {
        const u = this.overdriveTimer / 0.85;
        overdrivePower = u;
        leftArmPitch = 0.3 * u;
        rightArmPitch = 0.3 * u;
        leftArmSpread = 0.24 + 0.4 * u;
        rightArmSpread = -0.24 - 0.4 * u;
      } else {
        if (!this.overdriveReleased) {
          this.overdriveReleased = true;
          this.releaseOverdriveShockwave(() => groundY);
        }
        const post = this.overdriveTimer - 0.85;
        overdrivePower = Math.max(0, 1 - post / 1.25);
        if (this.overdriveTimer >= 2.2) {
          this.overdriveActive = false;
          this.overdriveTimer = 0;
          this.overdriveReleased = false;
        }
      }
    }

    const isMarching = Math.abs(this.linearSpeed) > 0.35 && !this.overdriveActive;
    let leftFootZ = 0.4;
    let rightFootZ = -0.4;
    let leftFootLift = 0;
    let rightFootLift = 0;
    let hipShiftX = 0;
    let hipHeaveY = Math.sin(this.simTime * 1.9) * 0.18;
    let hipRoll = 0;
    let gaitTorsoTwist = 0;

    if (isMarching) {
      const cyclesPerSec = (Math.abs(this.linearSpeed) / 12.2) * 1.05;
      const gait = stepColossusGait(this.gaitPhase, safeDt, cyclesPerSec, 6.4, 3.1);
      this.gaitPhase = gait.phase;
      leftFootZ = gait.leftFootZ;
      rightFootZ = gait.rightFootZ;
      leftFootLift = gait.leftFootLift;
      rightFootLift = gait.rightFootLift;
      hipShiftX = gait.hipShiftX;
      hipHeaveY = gait.hipHeaveY;
      hipRoll = gait.hipRoll;
      gaitTorsoTwist = gait.torsoTwistY;

      if (gait.footstepImpact) {
        this.emitFootstepImpact(
          gait.footstepImpact,
          gait.footstepImpact === 'left' ? leftFootZ : rightFootZ,
          () => groundY
        );
      }
    } else if (wideStance > 0.1) {
      hipHeaveY = -0.85 * overdrivePower;
      leftFootZ = 0.85;
      rightFootZ = -0.85;
    }

    this.pelvisRoot.position.x = THREE.MathUtils.damp(this.pelvisRoot.position.x, hipShiftX, 8, safeDt);
    this.pelvisRoot.position.y = THREE.MathUtils.damp(this.pelvisRoot.position.y, 11.2 + hipHeaveY, 9, safeDt);
    this.pelvisRoot.rotation.z = THREE.MathUtils.damp(this.pelvisRoot.rotation.z, hipRoll, 8, safeDt);

    this.applyBipedalIK(
      leftFootZ,
      leftFootLift,
      rightFootZ,
      rightFootLift,
      () => groundY,
      wideStance * 1.15
    );

    this.torsoYaw = THREE.MathUtils.damp(this.torsoYaw, desiredTorsoYaw + gaitTorsoTwist, 4.5, safeDt);
    this.waistPivot.rotation.y = this.torsoYaw;
    this.torsoRoot.position.y = 2.0 + Math.sin(this.simTime * 2.1) * 0.14;
    this.torsoRoot.rotation.x = THREE.MathUtils.damp(
      this.torsoRoot.rotation.x,
      overdrivePower > 0.05 ? -0.16 * overdrivePower : isMarching ? 0.05 : 0.02,
      5.5,
      safeDt
    );

    this.headYaw = THREE.MathUtils.damp(this.headYaw, desiredHeadYaw, 5.2, safeDt);
    this.headPivot.rotation.y = this.headYaw;

    const triggerGuns = isFiring && !this.overdriveActive;
    const spinRes = stepRotarySpinUp(this.rotarySpin, triggerGuns, safeDt);
    this.rotarySpin = spinRes.spin;
    this.rotaryAngle += this.rotarySpin * 28.0 * safeDt;
    this.leftArm.rotaryCluster.rotation.z = this.rotaryAngle;
    this.rightArm.rotaryCluster.rotation.z = -this.rotaryAngle;
    this.barrelHeatMat.emissiveIntensity = 0.45 + this.rotarySpin * 3.6 + overdrivePower * 2.2;

    if (spinRes.canFire) {
      this.fireCadenceTimer -= safeDt;
      if (this.fireCadenceTimer <= 0) {
        this.fireCadenceTimer = 0.09;
        const arm = this.nextFireArm === 0 ? this.leftArm : this.rightArm;
        this.nextFireArm = this.nextFireArm === 0 ? 1 : 0;
        this.fireRotaryTracer(arm);
      }
    }

    const updateArm = (arm: ArmRig, targetPitch: number, targetSpread: number) => {
      arm.recoilAmount = THREE.MathUtils.damp(arm.recoilAmount, 0, 14, safeDt);
      arm.shoulderPivot.rotation.x = THREE.MathUtils.damp(
        arm.shoulderPivot.rotation.x,
        targetPitch - arm.recoilAmount * 0.1,
        6.5,
        safeDt
      );
      arm.shoulderPivot.rotation.z = THREE.MathUtils.damp(
        arm.shoulderPivot.rotation.z,
        targetSpread,
        5.5,
        safeDt
      );
      arm.recoilGroup.position.z = 0.85 - arm.recoilAmount * 0.72;
      if (arm.flashTimer > 0) {
        arm.flashTimer = Math.max(0, arm.flashTimer - safeDt);
        const f = arm.flashTimer / 0.065;
        arm.muzzleFlash.visible = true;
        arm.muzzleFlash.scale.set(0.8 + f * 0.65, 0.8 + f * 0.65, 0.75 + f * 1.0);
        arm.muzzleFlash.rotation.z = this.simTime * 42 + arm.side;
        arm.muzzleFlashMat.opacity = f * 0.95;
      } else {
        arm.muzzleFlash.visible = false;
      }
    };
    updateArm(this.leftArm, leftArmPitch, leftArmSpread);
    updateArm(this.rightArm, rightArmPitch, rightArmSpread);

    const pulseFreq = this.overdriveActive ? 14.0 : isFiring ? 9.5 : 5.2;
    const pulse = 0.85 + 0.15 * Math.sin(this.simTime * pulseFreq);
    const overdriveBoost = 1 + overdrivePower * 1.45;
    this.reactorCoreMat.emissiveIntensity = 4.5 * pulse * overdriveBoost;
    this.reactorRingMat.emissiveIntensity = 3.8 * pulse * overdriveBoost;
    this.warningLightMat.emissiveIntensity =
      (2.4 + 1.8 * (0.5 + 0.5 * Math.sin(this.simTime * pulseFreq * 1.25))) * overdriveBoost;
    const haloScale = (6.4 + 0.8 * pulse) * (1 + overdrivePower * 0.65);
    this.reactorHalo.scale.set(haloScale, haloScale, 1);

    for (let i = 0; i < this.exhaustFlames.length; i++) {
      const fl = this.exhaustFlames[i];
      const flickA = 0.85 + Math.sin(this.simTime * 29 + i * 2.1) * 0.16;
      const flickB = 0.82 + Math.cos(this.simTime * 37 + i * 1.3) * 0.22;
      const jetBoost = 1.0 + this.rotarySpin * 0.35 + overdrivePower * 1.35;
      fl.scale.set(flickA * (1 + overdrivePower * 0.35), flickB * jetBoost, flickA * (1 + overdrivePower * 0.35));
    }

    this.exhaustSmokeTimer -= safeDt;
    if (this.exhaustSmokeTimer <= 0) {
      this.exhaustSmokeTimer = overdrivePower > 0.2 ? 0.08 : 0.16;
      this.group.updateMatrixWorld(true);
      for (let i = 0; i < this.exhaustSmokeAnchors.length; i++) {
        this.exhaustSmokeAnchors[i].getWorldPosition(_vA);
        const sideSign = i === 0 ? -1 : 1;
        this.spawnSmokePlume(
          _vA.x,
          _vA.y,
          _vA.z,
          sideSign * (1.8 + Math.random() * 1.6),
          5.2 + Math.random() * 3.4 + overdrivePower * 4.0,
          -1.4 + (Math.random() - 0.5) * 1.8,
          2.2 * this.scaleFactor,
          7.2 * this.scaleFactor,
          1.5 + Math.random() * 0.6,
          0x4c5666,
          0.38
        );
      }
    }

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - safeDt);
      if (!this.isFlir) {
        this.titaniumMat.emissive.setHex(0xff2a4b);
        this.titaniumMat.emissiveIntensity = (this.hitFlashTimer / 0.14) * 1.1;
      }
    } else if (!this.isFlir && this.titaniumMat.emissiveIntensity > 0) {
      this.titaniumMat.emissiveIntensity = 0;
    }

    this.stepWorldVfx(safeDt);
  }

  public resetWorldVfx(): void {
    this.overdriveActive = false;
    this.overdriveTimer = 0;
    this.overdriveReleased = false;
    this.rotarySpin = 0;
    this.shockwaveAge = 10;
    for (const s of this.sparks) {
      s.active = false;
      s.mesh.visible = false;
    }
    for (const sm of this.smokePlumes) {
      sm.active = false;
      sm.sprite.visible = false;
    }
    for (const tr of this.tracers) {
      tr.active = false;
      tr.mesh.visible = false;
    }
    this.shockwaveRing.visible = false;
    this.shockwaveInnerRing.visible = false;
  }

  private applyBipedalIK(
    leftZ: number,
    leftLift: number,
    rightZ: number,
    rightLift: number,
    getGroundHeight: (x: number, z: number) => number,
    extraSpreadX = 0
  ): void {
    const solveOne = (leg: LegRig, strideZ: number, liftY: number) => {
      const hipX = this.pelvisRoot.position.x + leg.hipOffset.x;
      const hipY = this.pelvisRoot.position.y + leg.hipOffset.y;
      const hipZ = this.pelvisRoot.position.z + leg.hipOffset.z;

      const footLocalX = leg.side * (3.65 + extraSpreadX);
      const footLocalZ = strideZ;

      // Sample ground height under exact foot world coordinate for slope adaptation
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      const worldFootX =
        this.position.x + (footLocalX * cosY + footLocalZ * sinY) * this.scaleFactor;
      const worldFootZ =
        this.position.z + (-footLocalX * sinY + footLocalZ * cosY) * this.scaleFactor;
      const groundDeltaY = (getGroundHeight(worldFootX, worldFootZ) - this.position.y) / this.scaleFactor;

      // Ankle sits 1.25m above ground sole
      const ankleY = groundDeltaY + 1.25 + liftY;

      const sol = solveBipedalLegIK({
        hipX,
        hipY,
        hipZ,
        targetX: footLocalX,
        targetY: ankleY,
        targetZ: footLocalZ,
        thighLength: leg.thighLen,
        shinLength: leg.shinLen,
      });

      // Orient Thigh from Hip -> Knee (mesh built along -Y)
      leg.thighGroup.position.set(hipX, hipY, hipZ);
      _vA.set(sol.kneeX - hipX, sol.kneeY - hipY, sol.kneeZ - hipZ).normalize();
      _quatA.setFromUnitVectors(_vB.set(0, -1, 0), _vA);
      leg.thighGroup.quaternion.copy(_quatA);

      // Orient Shin from Knee -> Ankle (mesh built along -Y)
      leg.shinGroup.position.set(sol.kneeX, sol.kneeY, sol.kneeZ);
      _vA.set(sol.footX - sol.kneeX, sol.footY - sol.kneeY, sol.footZ - sol.kneeZ).normalize();
      _quatA.setFromUnitVectors(_vB.set(0, -1, 0), _vA);
      leg.shinGroup.quaternion.copy(_quatA);

      // Plant Multi-Toed Foot flat on street beneath Ankle
      leg.footGroup.position.set(sol.footX, sol.footY - 1.25, sol.footZ);
      leg.footGroup.rotation.x = liftY > 0.2 ? -0.16 * Math.min(1, liftY / 2.5) : 0;
    };

    solveOne(this.leftLeg, leftZ, leftLift);
    solveOne(this.rightLeg, rightZ, rightLift);
  }

  private emitFootstepImpact(
    foot: 'left' | 'right',
    footLocalZ: number,
    getGroundHeight: (x: number, z: number) => number
  ): void {
    const side = foot === 'left' ? 1 : -1;
    const localX = side * 3.65;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const wx = this.position.x + (localX * cosY + footLocalZ * sinY) * this.scaleFactor;
    const wz = this.position.z + (-localX * sinY + footLocalZ * cosY) * this.scaleFactor;
    const wy = getGroundHeight(wx, wz) + 0.25;

    // 1. Burst of bright orange metallic sparks spraying outward around the slamming steel foot
    for (let i = 0; i < 14; i++) {
      const ang = (i / 14) * Math.PI * 2 + Math.random() * 0.4;
      const spd = 7.5 + Math.random() * 14.5;
      this.spawnSpark(
        wx + Math.cos(ang) * 1.4,
        wy + 0.35,
        wz + Math.sin(ang) * 1.4,
        Math.cos(ang) * spd,
        4.5 + Math.random() * 8.5,
        Math.sin(ang) * spd,
        0.42 + Math.random() * 0.34,
        26,
        0xff8a24
      );
    }

    // 2. Billowing ground dust/smoke puffs radiating around foot impact
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2 + Math.random() * 0.5;
      const spd = 3.2 + Math.random() * 4.5;
      this.spawnSmokePlume(
        wx + Math.cos(ang) * 1.8,
        wy + 0.85,
        wz + Math.sin(ang) * 1.8,
        Math.cos(ang) * spd,
        1.4 + Math.random() * 1.8,
        Math.sin(ang) * spd,
        3.2 * this.scaleFactor,
        10.5 * this.scaleFactor,
        1.45 + Math.random() * 0.55,
        0x98a6b8,
        0.52
      );
    }

    // 3. Synchronized camera stomp shake callback
    if (this.onFootstep) {
      this.onFootstep(foot, _vD.set(wx, wy, wz), 1.0);
    }
  }

  private fireRotaryTracer(arm: ArmRig): void {
    arm.recoilAmount = 1.0;
    arm.flashTimer = 0.065;

    this.group.updateMatrixWorld(true);
    arm.muzzleAnchor.getWorldPosition(_vA);
    arm.recoilGroup.getWorldQuaternion(_quatA);
    _vB.set(0, 0, 1).applyQuaternion(_quatA).normalize();

    // Subtle heavy autocannon spread
    _vB.x += (Math.random() - 0.5) * 0.055;
    _vB.y += (Math.random() - 0.5) * 0.045;
    _vB.z += (Math.random() - 0.5) * 0.055;
    _vB.normalize();

    for (let i = 0; i < this.tracers.length; i++) {
      const tr = this.tracers[i];
      if (tr.active) continue;
      tr.active = true;
      tr.age = 0;
      tr.maxAge = 0.72;
      tr.pos.copy(_vA);
      tr.vel.copy(_vB).multiplyScalar(115 * this.scaleFactor);
      tr.mesh.position.copy(_vA);
      tr.mesh.lookAt(_vC.copy(_vA).add(_vB));
      tr.mesh.visible = true;
      break;
    }
  }

  private releaseOverdriveShockwave(getGroundHeight: (x: number, z: number) => number): void {
    const wy = getGroundHeight(this.position.x, this.position.z) + 0.35;
    this.shockwaveAge = 0;
    this.shockwaveRing.position.set(this.position.x, wy, this.position.z);
    this.shockwaveRing.scale.setScalar(2.5);
    this.shockwaveRing.visible = true;
    this.shockwaveMat.opacity = 0.95;

    this.shockwaveInnerRing.position.set(this.position.x, wy + 0.18, this.position.z);
    this.shockwaveInnerRing.scale.setScalar(1.8);
    this.shockwaveInnerRing.visible = true;
    this.shockwaveInnerMat.opacity = 0.92;

    // Skyward burst of glowing crimson-orange flare embers from chest & exhaust chimneys!
    for (let i = 0; i < 32; i++) {
      const ang = Math.random() * Math.PI * 2;
      const radial = 5 + Math.random() * 14;
      this.spawnSpark(
        this.position.x + Math.cos(ang) * 3.5,
        this.position.y + 18 * this.scaleFactor,
        this.position.z + Math.sin(ang) * 3.5,
        Math.cos(ang) * radial,
        16 + Math.random() * 22,
        Math.sin(ang) * radial,
        1.15 + Math.random() * 0.65,
        14,
        i % 2 === 0 ? 0xff3b1f : 0xffb338
      );
    }

    // Radial thermal dust ring wave
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      this.spawnSmokePlume(
        this.position.x + Math.cos(ang) * 4.5,
        wy + 1.2,
        this.position.z + Math.sin(ang) * 4.5,
        Math.cos(ang) * 14,
        2.5,
        Math.sin(ang) * 14,
        4.5 * this.scaleFactor,
        15 * this.scaleFactor,
        1.5,
        0xff8855,
        0.48
      );
    }

    if (this.onShockwave) {
      this.onShockwave(_vD.set(this.position.x, wy, this.position.z));
    }
    if (this.onFootstep) {
      this.onFootstep('left', _vD.set(this.position.x, wy, this.position.z), 1.85);
    }
  }

  private spawnSmokePlume(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startScale: number,
    endScale: number,
    maxAge: number,
    colorHex: number,
    maxOpacity: number
  ): void {
    for (let i = 0; i < this.smokePlumes.length; i++) {
      const p = this.smokePlumes[i];
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      p.maxAge = maxAge;
      p.startScale = startScale;
      p.endScale = endScale;
      p.maxOpacity = maxOpacity;
      p.vel.set(vx, vy, vz);
      p.sprite.position.set(x, y, z);
      p.sprite.scale.setScalar(startScale);
      const mat = p.sprite.material as THREE.SpriteMaterial;
      mat.color.setHex(colorHex);
      mat.opacity = 0;
      p.sprite.visible = true;
      return;
    }
  }

  private spawnSpark(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    gravity: number,
    colorHex: number
  ): void {
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      s.active = true;
      s.age = 0;
      s.maxAge = maxAge;
      s.gravity = gravity;
      s.vel.set(vx, vy, vz);
      s.mesh.position.set(x, y, z);
      const mat = s.mesh.material as THREE.MeshBasicMaterial;
      mat.color.setHex(colorHex);
      mat.opacity = 1.0;
      s.mesh.visible = true;
      return;
    }
  }

  private stepWorldVfx(dt: number): void {
    // 1. Rising exhaust smoke & footstep dust plumes
    for (let i = 0; i < this.smokePlumes.length; i++) {
      const p = this.smokePlumes[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      const u = p.age / p.maxAge;
      p.vel.multiplyScalar(Math.exp(-0.9 * dt));
      p.sprite.position.addScaledVector(p.vel, dt);
      p.sprite.scale.setScalar(THREE.MathUtils.lerp(p.startScale, p.endScale, u));
      const fadeIn = Math.min(1, u * 5);
      const fadeOut = 1 - u;
      (p.sprite.material as THREE.SpriteMaterial).opacity =
        fadeIn * fadeOut * p.maxOpacity;
    }

    // 2. Sparks & skyward flare embers
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      const u = s.age / s.maxAge;
      s.vel.y -= s.gravity * dt;
      s.mesh.position.addScaledVector(s.vel, dt);
      if (s.mesh.position.y < 0.08) {
        s.mesh.position.y = 0.08;
        s.vel.y = Math.abs(s.vel.y) * 0.32;
        s.vel.x *= 0.72;
        s.vel.z *= 0.72;
      }
      s.mesh.lookAt(_vC.copy(s.mesh.position).add(s.vel));
      (s.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - u;
    }

    // 3. Gatling tracer streams
    for (let i = 0; i < this.tracers.length; i++) {
      const tr = this.tracers[i];
      if (!tr.active) continue;
      tr.age += dt;
      if (tr.age >= tr.maxAge) {
        tr.active = false;
        tr.mesh.visible = false;
        continue;
      }
      tr.pos.addScaledVector(tr.vel, dt);
      tr.mesh.position.copy(tr.pos);
    }

    // 4. Massive Overdrive Thermal Shockwave Ring Expansion
    if (this.shockwaveAge < 1.35) {
      this.shockwaveAge += dt;
      const u = Math.min(1, this.shockwaveAge / 1.35);
      const eased = 1 - Math.pow(1 - u, 2.4);
      this.shockwaveRing.scale.setScalar((3.5 + eased * 44) * this.scaleFactor);
      this.shockwaveMat.opacity = (1 - u) * 0.92;
      this.shockwaveInnerRing.scale.setScalar((2.5 + eased * 32) * this.scaleFactor);
      this.shockwaveInnerMat.opacity = Math.max(0, (1 - u * 1.15) * 0.88);
      if (u >= 1) {
        this.shockwaveRing.visible = false;
        this.shockwaveInnerRing.visible = false;
      }
    }
  }

  public dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
  }
}
