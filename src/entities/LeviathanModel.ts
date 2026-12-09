import * as THREE from 'three';
import {
  QUAY_RAMP_END_X,
  QUAY_RAMP_START_X,
  computeLeviathanAmphibiousKinematics,
  evaluateSiegeShellTrajectory,
  getHarborTerrainHeight,
} from './leviathanPhysics';

export type LeviathanBehaviorState =
  | 'NAVAL_CRUISE'
  | 'SIEGE_BOMBARDMENT'
  | 'AMPHIBIOUS_LANDING'
  | 'SHIELD_OVERDRIVE'
  | 'FOLLOW_CURSOR';

export interface LeviathanModelOptions {
  scale?: number;
  enableLights?: boolean;
  enableWake?: boolean;
  enableParticles?: boolean;
  wakeSegments?: number;
  maxParticles?: number;
}

export interface LeviathanUpdateOptions {
  speedMultiplier?: number; // Default 1.0 (0.4..2.0)
  waveHeightScale?: number; // Default 1.0 (0..2.0)
  waterY?: number; // Default 0
  cursorTarget?: THREE.Vector3 | null;
  siegeTarget?: THREE.Vector3 | null;
  shieldActive?: boolean;
  terrainSampler?: (x: number, z: number) => {
    height: number;
    slopeX: number;
    slopeZ: number;
    isLand: boolean;
    isRamp: boolean;
  };
  onShellImpact?: (worldPos: THREE.Vector3) => void;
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

interface FxParticle {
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
  gravity: number;
  growRate: number;
  color: THREE.Color;
}

interface ActiveSiegeShell {
  active: boolean;
  start: THREE.Vector3;
  target: THREE.Vector3;
  apexHeight: number;
  t: number;
  duration: number;
  trailAccum: number;
}

interface CrawlerPodRig {
  pivot: THREE.Group;
  pistons: THREE.Mesh[];
  wheels: THREE.Mesh[];
  baseLocalY: number;
}

// Reusable scratch objects (Zero GC inside render loop)
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _dummy = new THREE.Object3D();

interface CachedLeviathanTextures {
  titaniumAlbedo: THREE.CanvasTexture;
  titaniumRoughness: THREE.CanvasTexture;
  titaniumBump: THREE.CanvasTexture;
  louverEmissive: THREE.CanvasTexture;
  wakeAlpha: THREE.CanvasTexture;
  flareSprite: THREE.CanvasTexture;
  steamSprite: THREE.CanvasTexture;
}

let cachedLeviathanTextures: CachedLeviathanTextures | null = null;

function createTreadTexturePair(): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const w = 128;
  const h = 256;
  const cA = document.createElement('canvas');
  cA.width = w;
  cA.height = h;
  const ctxA = cA.getContext('2d')!;

  const cB = document.createElement('canvas');
  cB.width = w;
  cB.height = h;
  const ctxB = cB.getContext('2d')!;

  ctxA.fillStyle = '#0e1116';
  ctxA.fillRect(0, 0, w, h);
  ctxB.fillStyle = '#303030';
  ctxB.fillRect(0, 0, w, h);

  // Heavy segmented amphibious steel grouser track links
  const linkH = 32;
  for (let y = 0; y < h; y += linkH) {
    // Dark recessed gap between track shoes
    ctxA.fillStyle = '#07090c';
    ctxA.fillRect(0, y, w, 5);
    ctxB.fillStyle = '#141414';
    ctxB.fillRect(0, y, w, 5);

    // Raised armored grouser bar
    ctxA.fillStyle = '#252b34';
    ctxA.fillRect(6, y + 6, w - 12, linkH - 12);
    ctxB.fillStyle = '#d4d4d4';
    ctxB.fillRect(6, y + 6, w - 12, linkH - 12);

    // Center traction cleat & side bolts
    ctxA.fillStyle = '#343c48';
    ctxA.fillRect(14, y + 11, w - 28, 8);
    ctxA.fillStyle = '#12161c';
    ctxA.fillRect(w * 0.5 - 4, y + 6, 8, linkH - 12);

    // Subtle salt/rust wear along outer cleat edges
    ctxA.fillStyle = 'rgba(130, 82, 52, 0.25)';
    ctxA.fillRect(6, y + 6, 10, linkH - 12);
    ctxA.fillRect(w - 16, y + 6, 10, linkH - 12);

    ctxB.fillStyle = '#ffffff';
    ctxB.fillRect(14, y + 11, w - 28, 8);
  }

  const albedo = new THREE.CanvasTexture(cA);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.repeat.set(1, 3.5);
  albedo.needsUpdate = true;

  const bump = new THREE.CanvasTexture(cB);
  bump.wrapS = THREE.RepeatWrapping;
  bump.wrapT = THREE.RepeatWrapping;
  bump.repeat.set(1, 3.5);
  bump.needsUpdate = true;

  return { albedo, bump };
}

function getLeviathanProceduralTextures(): CachedLeviathanTextures {
  if (cachedLeviathanTextures) return cachedLeviathanTextures;

  // 1. Procedural Riveted Dark Titanium + Weathered Steel Armor + Salt/Rust Streaks (512x512)
  const size = 512;
  const cA = document.createElement('canvas');
  cA.width = size;
  cA.height = size;
  const ctxA = cA.getContext('2d')!;

  const cR = document.createElement('canvas');
  cR.width = size;
  cR.height = size;
  const ctxR = cR.getContext('2d')!;

  const cB = document.createElement('canvas');
  cB.width = size;
  cB.height = size;
  const ctxB = cB.getContext('2d')!;

  // Base worn matte obsidian-black titanium (#202630 for crisp storm readability)
  ctxA.fillStyle = '#202630';
  ctxA.fillRect(0, 0, size, size);
  ctxR.fillStyle = '#6c6c6c'; // ~0.42 base wet storm roughness
  ctxR.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#808080';
  ctxB.fillRect(0, 0, size, size);

  let seed = 4471;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Brushed forged steel micro-grain & subtle mottled hull patina
  for (let i = 0; i < 620; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 18 + rand() * 75;
    const h = 2 + rand() * 6;
    const bright = rand() > 0.48;
    ctxA.fillStyle = bright
      ? `rgba(88, 102, 122, ${(0.06 + rand() * 0.09).toFixed(2)})`
      : `rgba(9, 12, 16, ${(0.08 + rand() * 0.1).toFixed(2)})`;
    ctxA.fillRect(x, y, w, h);

    ctxR.fillStyle = bright
      ? 'rgba(50, 50, 50, 0.30)'
      : 'rgba(130, 130, 130, 0.25)';
    ctxR.fillRect(x, y, w, h);
  }

  // Heavy Naval Armor Plate Grid Seams + Beveled Highlight Edges + Rows of Rivets
  const grid = [0, 128, 256, 384, 512];
  for (let r = 0; r < grid.length - 1; r++) {
    for (let c = 0; c < grid.length - 1; c++) {
      const px = grid[c];
      const py = grid[r];
      const pw = grid[c + 1] - px;
      const ph = grid[r + 1] - py;

      // Subtle per-plate tonal shift
      const shade = Math.floor((rand() - 0.5) * 16);
      ctxA.fillStyle = `rgb(${33 + shade}, ${39 + shade}, ${49 + shade})`;
      ctxA.fillRect(px + 2, py + 2, pw - 4, ph - 4);

      // Recessed welded seam
      ctxA.strokeStyle = '#090c12';
      ctxA.lineWidth = 3;
      ctxA.strokeRect(px + 1, py + 1, pw - 2, ph - 2);
      ctxB.strokeStyle = '#202020';
      ctxB.lineWidth = 4;
      ctxB.strokeRect(px + 1, py + 1, pw - 2, ph - 2);

      // Wet specular edge wear highlight
      ctxA.strokeStyle = 'rgba(168, 192, 222, 0.24)';
      ctxA.lineWidth = 1.5;
      ctxA.strokeRect(px + 4, py + 4, pw - 8, ph - 8);

      // Heavy industrial rivets along top & bottom plate edges
      for (let rx = px + 14; rx <= px + pw - 14; rx += 20) {
        for (const ry of [py + 10, py + ph - 10]) {
          ctxA.fillStyle = '#3d4758';
          ctxA.fillRect(rx - 2, ry - 2, 4, 4);
          ctxB.fillStyle = '#d8d8d8';
          ctxB.fillRect(rx - 2, ry - 2, 4, 4);
        }
      }
    }
  }

  // Vertical rain-washed salt & subtle maritime rust streaks running down weld seams
  for (let i = 0; i < 48; i++) {
    const sx = rand() * size;
    const sy = rand() * size;
    const sh = 26 + rand() * 88;
    const isRust = rand() < 0.42;
    const grad = ctxA.createLinearGradient(0, sy, 0, sy + sh);
    grad.addColorStop(
      0,
      isRust ? 'rgba(132, 66, 36, 0.28)' : 'rgba(168, 190, 212, 0.18)'
    );
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctxA.fillStyle = grad;
    ctxA.fillRect(sx, sy, 3 + rand() * 5, sh);

    // Wet rain runoff streaks lower roughness slightly for glistening storm sheen
    ctxR.fillStyle = 'rgba(42, 42, 42, 0.35)';
    ctxR.fillRect(sx, sy, 3 + rand() * 4, sh);
  }

  const makeRepTex = (canvas: HTMLCanvasElement, isSrgb: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 2);
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  // 2. Glowing Orange-Amber Slatted Thermal Louver Vent Texture (#FF5500)
  const lCanvas = document.createElement('canvas');
  lCanvas.width = 128;
  lCanvas.height = 128;
  const lCtx = lCanvas.getContext('2d')!;
  lCtx.fillStyle = '#120804';
  lCtx.fillRect(0, 0, 128, 128);
  for (let y = 8; y < 120; y += 14) {
    const g = lCtx.createLinearGradient(8, y, 120, y);
    g.addColorStop(0, '#c83400');
    g.addColorStop(0.5, '#ff6e12');
    g.addColorStop(1, '#c83400');
    lCtx.fillStyle = g;
    lCtx.fillRect(8, y, 112, 8);
    // Hot inner filament line
    lCtx.fillStyle = '#ffbf5e';
    lCtx.fillRect(14, y + 2, 100, 3);
  }
  const louverEmissive = new THREE.CanvasTexture(lCanvas);
  louverEmissive.colorSpace = THREE.SRGBColorSpace;
  louverEmissive.needsUpdate = true;

  // 3. Wide Turbulent Catamaran Wake Ribbon Texture
  const wCanvas = document.createElement('canvas');
  wCanvas.width = 128;
  wCanvas.height = 128;
  const wCtx = wCanvas.getContext('2d')!;
  wCtx.clearRect(0, 0, 128, 128);
  const wGrad = wCtx.createLinearGradient(0, 0, 128, 0);
  wGrad.addColorStop(0.0, 'rgba(200, 224, 244, 0)');
  wGrad.addColorStop(0.16, 'rgba(232, 245, 255, 0.88)');
  wGrad.addColorStop(0.32, 'rgba(170, 204, 232, 0.55)');
  wGrad.addColorStop(0.5, 'rgba(130, 168, 200, 0.35)');
  wGrad.addColorStop(0.68, 'rgba(170, 204, 232, 0.55)');
  wGrad.addColorStop(0.84, 'rgba(232, 245, 255, 0.88)');
  wGrad.addColorStop(1.0, 'rgba(200, 224, 244, 0)');
  wCtx.fillStyle = wGrad;
  wCtx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 480; i++) {
    const fx = ((i * 47) % 116) + 6;
    const fy = (i * 83) % 128;
    wCtx.fillStyle = `rgba(255, 255, 255, ${(0.16 + (i % 5) * 0.1).toFixed(2)})`;
    wCtx.fillRect(fx, fy, 3 + (i % 4), 6 + (i % 8));
  }
  const wakeAlpha = new THREE.CanvasTexture(wCanvas);
  wakeAlpha.colorSpace = THREE.SRGBColorSpace;
  wakeAlpha.wrapS = THREE.ClampToEdgeWrapping;
  wakeAlpha.wrapT = THREE.RepeatWrapping;
  wakeAlpha.needsUpdate = true;

  // 4. Radial Crimson Reactor / Muzzle Glow Sprite
  const fCanvas = document.createElement('canvas');
  fCanvas.width = 128;
  fCanvas.height = 128;
  const fCtx = fCanvas.getContext('2d')!;
  const fGrad = fCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  fGrad.addColorStop(0.0, 'rgba(255, 238, 242, 0.96)');
  fGrad.addColorStop(0.25, 'rgba(255, 42, 75, 0.82)');
  fGrad.addColorStop(0.62, 'rgba(220, 18, 48, 0.28)');
  fGrad.addColorStop(1.0, 'rgba(180, 0, 28, 0)');
  fCtx.fillStyle = fGrad;
  fCtx.fillRect(0, 0, 128, 128);
  const flareSprite = new THREE.CanvasTexture(fCanvas);
  flareSprite.colorSpace = THREE.SRGBColorSpace;
  flareSprite.needsUpdate = true;

  // 5. Soft Wispy Ocean Spray & Steam Cloud Sprite (organic multi-puff falloff, zero polygon edges!)
  const sCanvas = document.createElement('canvas');
  sCanvas.width = 128;
  sCanvas.height = 128;
  const sCtx = sCanvas.getContext('2d')!;
  sCtx.clearRect(0, 0, 128, 128);
  const puffs = [
    [64, 64, 54, 0.55],
    [48, 56, 36, 0.42],
    [80, 58, 34, 0.4],
    [58, 76, 38, 0.38],
    [72, 48, 30, 0.35],
  ];
  for (const [cx, cy, rad, a] of puffs) {
    const g = sCtx.createRadialGradient(cx, cy, 2, cx, cy, rad);
    g.addColorStop(0.0, `rgba(242, 250, 255, ${a})`);
    g.addColorStop(0.5, `rgba(195, 218, 238, ${(a * 0.45).toFixed(2)})`);
    g.addColorStop(1.0, 'rgba(140, 168, 196, 0)');
    sCtx.fillStyle = g;
    sCtx.beginPath();
    sCtx.arc(cx, cy, rad, 0, Math.PI * 2);
    sCtx.fill();
  }
  const steamSprite = new THREE.CanvasTexture(sCanvas);
  steamSprite.colorSpace = THREE.SRGBColorSpace;
  steamSprite.needsUpdate = true;

  cachedLeviathanTextures = {
    titaniumAlbedo: makeRepTex(cA, true),
    titaniumRoughness: makeRepTex(cR, false),
    titaniumBump: makeRepTex(cB, false),
    louverEmissive,
    wakeAlpha,
    flareSprite,
    steamSprite,
  };
  return cachedLeviathanTextures;
}

function shortestAngleDiff(current: number, target: number): number {
  let diff = (target - current + Math.PI) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff - Math.PI;
}

/**
 * Custom GLSL crimson hexagonal energy shield dome (`SHIELD_OVERDRIVE`).
 */
function createHexShieldMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uColor: { value: new THREE.Color(0xff1e42) },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColor;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;

      float hexEdge(vec2 p) {
        p *= 1.1547;
        vec2 r = vec2(1.0, 1.73205);
        vec2 h = r * 0.5;
        vec2 a = mod(p, r) - h;
        vec2 b = mod(p - h, r) - h;
        vec2 gv = dot(a, a) < dot(b, b) ? a : b;
        float d = max(abs(gv.x), dot(abs(gv), normalize(r)));
        return smoothstep(0.42, 0.49, d);
      }

      void main() {
        if (uOpacity <= 0.01) discard;
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - abs(dot(normalize(vNormal), V)), 2.1);

        // Spherical hex mapping on dome surface
        vec2 uvHex = vec2(atan(vLocalPos.x, vLocalPos.z) * 3.8, vLocalPos.y * 1.45);
        float hex = hexEdge(uvHex * 1.15);

        // Travelling vertical overdrive scan pulse
        float scan = smoothstep(0.75, 1.0, sin(vLocalPos.y * 1.3 - uTime * 3.6) * 0.5 + 0.5);
        float alpha = (0.14 + fresnel * 0.72 + hex * 0.42 + scan * 0.18) * uOpacity;
        vec3 col = uColor * (1.1 + fresnel * 0.8 + hex * 0.9 + scan * 0.5) + vec3(0.4, 0.05, 0.08) * hex;

        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.88));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/**
 * Standalone, ultra-detailed, 60 FPS Three.js + TypeScript amphibious siege dreadnought "LEVIATHAN" (950 PV).
 * Faithful to `Leviathan_ee5c973d.jpg` and cleanly decoupled for both `LeviathanShowcase.tsx` and `GameEngine.ts`.
 */
export class LeviathanModel {
  public readonly group = new THREE.Group();
  public readonly fxWorldGroup = new THREE.Group();

  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public yaw = 0;
  public pitch = 0;
  public roll = 0;
  public currentSpeed = 0;
  public treadDeploy = 0; // 0 = water cruise, 1 = full crawler land mode
  public landBlend = 0;

  private readonly scaleFactor: number;
  private readonly hullGroup = new THREE.Group();
  private readonly reactorWeakAnchor = new THREE.Object3D();

  // Articulated Radar Mast
  private readonly radarSpinner = new THREE.Group();
  private readonly mastStrobeMats: THREE.MeshStandardMaterial[] = [];

  // Forward Main Twin Plasma Siege Turret + Secondary Rear Turret
  private readonly fwdTurretYaw = new THREE.Group();
  private readonly fwdTurretPitch = new THREE.Group();
  private readonly fwdBarrelLeft = new THREE.Group();
  private readonly fwdBarrelRight = new THREE.Group();
  private readonly fwdMuzzleLeft = new THREE.Object3D();
  private readonly fwdMuzzleRight = new THREE.Object3D();

  private readonly rearTurretYaw = new THREE.Group();
  private readonly rearTurretPitch = new THREE.Group();
  private readonly rearBarrelLeft = new THREE.Group();
  private readonly rearBarrelRight = new THREE.Group();
  private readonly rearMuzzleLeft = new THREE.Object3D();
  private readonly rearMuzzleRight = new THREE.Object3D();

  // 4 Articulated Amphibious Crawler Tread Pods + UV scrolling tread material
  private readonly crawlerPods: CrawlerPodRig[] = [];
  private readonly treadTexAlbedo: THREE.CanvasTexture;
  private readonly treadTexBump: THREE.CanvasTexture;
  private readonly treadMat: THREE.MeshStandardMaterial;

  // Materials for charge glow, hit flash, FLIR mode & shield overdrive
  private readonly armorMat: THREE.MeshPhysicalMaterial;
  private readonly darkSteelMat: THREE.MeshStandardMaterial;
  private readonly pipeSteelMat: THREE.MeshStandardMaterial;
  private readonly reactorCoreMat: THREE.MeshStandardMaterial;
  private readonly barrelPlasmaMat: THREE.MeshStandardMaterial;
  private readonly louverMat: THREE.MeshStandardMaterial;
  private readonly coreHaloSprite: THREE.Sprite;
  private readonly muzzleFlashLeft: THREE.Sprite;
  private readonly muzzleFlashRight: THREE.Sprite;

  // Dynamic lights (Showcase only)
  private readonly reactorLight: THREE.PointLight | null;
  private readonly muzzleLight: THREE.PointLight | null;

  // Crimson Hexagonal Energy Shield Dome
  private readonly shieldMat: THREE.ShaderMaterial;
  private readonly shieldMesh: THREE.Mesh;
  private shieldTargetActive = false;
  private shieldOpacity = 0;

  // Wide Catamaran Wake Ribbon
  private readonly enableWake: boolean;
  private readonly wakeSegments: number;
  private readonly wakeHistory: WakeSample[] = [];
  private readonly wakeGeo: THREE.BufferGeometry | null;
  private readonly wakeMat: THREE.MeshBasicMaterial | null;
  private readonly wakeMesh: THREE.Mesh | null;
  private wakeSampleAccum = 0;

  // Pooled Soft-Billboard Foam Spray, Steam Plumes, Sparks & Explosions
  private readonly enableParticles: boolean;
  private readonly particles: FxParticle[] = [];
  private readonly particlePoints: THREE.Points | null;
  private readonly particlePosArr: Float32Array | null;
  private readonly particleColArr: Float32Array | null;
  private readonly particleSizeArr: Float32Array | null;
  private readonly particleAlphaArr: Float32Array | null;
  private sprayAccum = 0;
  private steamAccum = 0;
  private sparkAccum = 0;

  // Pooled High-Arc Parabolic Siege Plasma Shells
  private readonly shells: ActiveSiegeShell[] = [];
  private readonly shellMesh: THREE.InstancedMesh;

  // Siege Salvo & Recoil State Machine
  private siegeActive = false;
  private siegePhase: 'idle' | 'aiming' | 'charging' | 'firing' | 'cooldown' = 'idle';
  private siegeTimer = 0;
  private siegeShotsFired = 0;
  private chargeLevel = 0; // 0..1
  private recoilLeft = 0;
  private recoilRight = 0;
  private recoilRearL = 0;
  private recoilRearR = 0;
  private recoilPitchImpulse = 0;
  private muzzleFlashTimerL = 0;
  private muzzleFlashTimerR = 0;
  private readonly siegeTargetWorld = new THREE.Vector3(-70, 3.6, -45);

  // Amphibious Landing Phase Ping-Pong (Water -> Quay -> Pause -> Option to cruise)
  private landingPhase: 'approaching' | 'docked' | 'reversing' = 'approaching';
  private landingHoldTimer = 0;

  // General simulation clock
  private simTime = 0;
  private hitFlashTimer = 0;
  private flirMode = false;

  // Track owned geometries & materials for clean dispose()
  private readonly ownGeos: THREE.BufferGeometry[] = [];
  private readonly ownMats: THREE.Material[] = [];

  constructor(options: LeviathanModelOptions = {}) {
    this.scaleFactor = options.scale ?? 1.0;
    this.enableWake = options.enableWake ?? true;
    this.enableParticles = options.enableParticles ?? true;
    this.wakeSegments = options.wakeSegments ?? 38;

    this.group.name = 'LeviathanSiegeDreadnought';
    this.fxWorldGroup.name = 'LeviathanWorldFX';
    this.group.scale.setScalar(this.scaleFactor);

    const tex = getLeviathanProceduralTextures();
    const treadPair = createTreadTexturePair();
    this.treadTexAlbedo = treadPair.albedo;
    this.treadTexBump = treadPair.bump;

    // 1. PBR Materials matching Leviathan_ee5c973d.jpg
    this.armorMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: tex.titaniumAlbedo,
      roughnessMap: tex.titaniumRoughness,
      bumpMap: tex.titaniumBump,
      bumpScale: 0.08,
      roughness: 0.46,
      metalness: 0.76,
      clearcoat: 0.22, // wet storm rain sheen on brutalist armor
      clearcoatRoughness: 0.34,
      envMapIntensity: 1.35,
    });

    this.darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x11151d,
      roughness: 0.56,
      metalness: 0.82,
      envMapIntensity: 1.15,
    });

    this.pipeSteelMat = new THREE.MeshStandardMaterial({
      color: 0x222833,
      roughness: 0.36,
      metalness: 0.88,
      envMapIntensity: 1.35,
    });

    this.treadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.treadTexAlbedo,
      bumpMap: this.treadTexBump,
      bumpScale: 0.14,
      roughness: 0.74,
      metalness: 0.42,
    });

    this.reactorCoreMat = new THREE.MeshStandardMaterial({
      color: 0xff2846,
      emissive: 0xff163a,
      emissiveIntensity: 4.0,
      roughness: 0.14,
      metalness: 0.1,
    });

    this.barrelPlasmaMat = new THREE.MeshStandardMaterial({
      color: 0xff1e3c,
      emissive: 0xff1434,
      emissiveIntensity: 4.2,
      roughness: 0.14,
      metalness: 0.1,
    });

    this.louverMat = new THREE.MeshStandardMaterial({
      color: 0x261208,
      map: tex.louverEmissive,
      emissive: 0xff5500,
      emissiveMap: tex.louverEmissive,
      emissiveIntensity: 2.8,
      roughness: 0.35,
      metalness: 0.35,
    });

    this.ownMats.push(
      this.armorMat,
      this.darkSteelMat,
      this.pipeSteelMat,
      this.treadMat,
      this.reactorCoreMat,
      this.barrelPlasmaMat,
      this.louverMat
    );

    // 2. Build Complete Multi-Part Dreadnought Hierarchy
    this.buildCatamaranHull();
    this.buildSuperstructureAndCore();
    this.buildArtilleryTurrets();
    this.buildCrawlerTreadPods();

    // Glowing Crimson Reactor Halo Sprite
    const haloMat = new THREE.SpriteMaterial({
      map: tex.flareSprite,
      color: 0xff2248,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownMats.push(haloMat);
    this.coreHaloSprite = new THREE.Sprite(haloMat);
    this.coreHaloSprite.position.set(0, 6.25, 1.98);
    this.coreHaloSprite.scale.set(5.4, 5.4, 1);
    this.hullGroup.add(this.coreHaloSprite);

    // Twin Muzzle Flash Sprites attached to Forward Siege Barrels
    const flashMatL = new THREE.SpriteMaterial({
      map: tex.flareSprite,
      color: 0xff5a3c,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flashMatR = flashMatL.clone();
    this.ownMats.push(flashMatL, flashMatR);

    this.muzzleFlashLeft = new THREE.Sprite(flashMatL);
    this.muzzleFlashLeft.position.set(0, 0, 7.6);
    this.muzzleFlashLeft.scale.set(5.2, 5.2, 1);
    this.fwdBarrelLeft.add(this.muzzleFlashLeft);

    this.muzzleFlashRight = new THREE.Sprite(flashMatR);
    this.muzzleFlashRight.position.set(0, 0, 7.6);
    this.muzzleFlashRight.scale.set(5.2, 5.2, 1);
    this.fwdBarrelRight.add(this.muzzleFlashRight);

    // Optional Showcase PointLights casting crisp crimson reactor + muzzle storm glow onto nearby deck
    if (options.enableLights) {
      this.reactorLight = new THREE.PointLight(0xff1e42, 18, 22, 1.8);
      this.reactorLight.position.set(0, 6.2, 3.8);
      this.hullGroup.add(this.reactorLight);

      this.muzzleLight = new THREE.PointLight(0xff4228, 0, 42, 1.45);
      this.muzzleLight.position.set(0, 6.5, 11.5);
      this.hullGroup.add(this.muzzleLight);
    } else {
      this.reactorLight = null;
      this.muzzleLight = null;
    }

    // 3. Crimson Hexagonal Energy Shield Dome (`SHIELD_OVERDRIVE`)
    this.shieldMat = createHexShieldMaterial();
    this.ownMats.push(this.shieldMat);
    const shieldGeo = this.trackGeo(
      new THREE.SphereGeometry(7.2, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.62)
    );
    shieldGeo.scale(1.05, 0.92, 1.35);
    this.shieldMesh = new THREE.Mesh(shieldGeo, this.shieldMat);
    this.shieldMesh.position.set(0, 3.1, 0.8);
    this.shieldMesh.visible = false;
    this.shieldMesh.renderOrder = 6;
    this.hullGroup.add(this.shieldMesh);

    // Weak-point anchor centered on the glowing crimson chest reactor core!
    this.reactorWeakAnchor.position.set(0, 6.25, 1.9);
    this.hullGroup.add(this.reactorWeakAnchor);
    this.group.add(this.hullGroup);

    // 4. World-Space Wide Catamaran Foam Wake Ribbon
    if (this.enableWake) {
      const vertCount = this.wakeSegments * 2;
      const positions = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const colors = new Float32Array(vertCount * 3);
      const indices: number[] = [];

      for (let i = 0; i < this.wakeSegments; i++) {
        const v = i / Math.max(1, this.wakeSegments - 1);
        uvs[i * 4 + 0] = 0;
        uvs[i * 4 + 1] = v * 3.5;
        uvs[i * 4 + 2] = 1;
        uvs[i * 4 + 3] = v * 3.5;

        if (i < this.wakeSegments - 1) {
          const a = i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          indices.push(a, c, b, b, c, d);
        }
      }

      this.wakeGeo = this.trackGeo(new THREE.BufferGeometry());
      this.wakeGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      this.wakeGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      this.wakeGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      this.wakeGeo.setIndex(indices);

      this.wakeMat = new THREE.MeshBasicMaterial({
        map: tex.wakeAlpha,
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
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

    // 5. Pooled Soft-Sprite Bow-Wave Foam Spray, Vent Steam Clouds, Sparks & Explosions (zero polygon edges!)
    const maxParticles = options.maxParticles ?? 180;
    if (this.enableParticles) {
      this.particlePosArr = new Float32Array(maxParticles * 3);
      this.particleColArr = new Float32Array(maxParticles * 3);
      this.particleSizeArr = new Float32Array(maxParticles);
      this.particleAlphaArr = new Float32Array(maxParticles);

      const pGeo = this.trackGeo(new THREE.BufferGeometry());
      pGeo.setAttribute('position', new THREE.BufferAttribute(this.particlePosArr, 3));
      pGeo.setAttribute('aColor', new THREE.BufferAttribute(this.particleColArr, 3));
      pGeo.setAttribute('aSize', new THREE.BufferAttribute(this.particleSizeArr, 1));
      pGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.particleAlphaArr, 1));
      pGeo.setDrawRange(0, 0);

      const pMat = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: tex.steamSprite },
        },
        vertexShader: `
          attribute vec3 aColor;
          attribute float aSize;
          attribute float aAlpha;
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            vColor = aColor;
            vAlpha = aAlpha;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(aSize * (520.0 / max(1.0, -mvPos.z)), 2.0, 180.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform sampler2D uMap;
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            vec4 tex = texture2D(uMap, gl_PointCoord);
            float a = tex.a * vAlpha;
            if (a < 0.015) discard;
            gl_FragColor = vec4(vColor * tex.rgb, a);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
      });
      this.ownMats.push(pMat);

      this.particlePoints = new THREE.Points(pGeo, pMat);
      this.particlePoints.frustumCulled = false;
      this.particlePoints.renderOrder = 4;
      this.fxWorldGroup.add(this.particlePoints);

      for (let i = 0; i < maxParticles; i++) {
        this.particles.push({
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
          gravity: -10,
          growRate: 0.5,
          color: new THREE.Color(0xd8ecff),
        });
      }
    } else {
      this.particlePoints = null;
      this.particlePosArr = null;
      this.particleColArr = null;
      this.particleSizeArr = null;
      this.particleAlphaArr = null;
    }

    // 6. Pooled Parabolic Plasma Siege Artillery Shells
    const shellGeo = this.trackGeo(new THREE.ConeGeometry(0.45, 3.2, 8));
    shellGeo.rotateX(Math.PI / 2);
    const shellMat = new THREE.MeshBasicMaterial({
      color: 0xff3c52,
    });
    this.ownMats.push(shellMat);

    this.shellMesh = new THREE.InstancedMesh(shellGeo, shellMat, 8);
    this.shellMesh.frustumCulled = false;
    this.shellMesh.count = 0;
    this.fxWorldGroup.add(this.shellMesh);

    for (let i = 0; i < 8; i++) {
      this.shells.push({
        active: false,
        start: new THREE.Vector3(),
        target: new THREE.Vector3(),
        apexHeight: 34,
        t: 0,
        duration: 1.8,
        trailAccum: 0,
      });
    }
  }

  // ==================== 3D PROCEDURAL PBR GEOMETRY BUILDERS ====================

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.ownGeos.push(g);
    return g;
  }

  private buildCatamaranHull(): void {
    // 1. Twin Towering Angular Catamaran Pontoons (Sharp vertical-stem bows + sloped armor sponsons)
    // Extrude in XY (X = length along Z, Y = height), then rotate so +Z is forward bow!
    const pontoonProfile = new THREE.Shape();
    pontoonProfile.moveTo(11.1, 2.35); // Sharp upper prow tip
    pontoonProfile.lineTo(9.8, -1.75); // Raked vertical cutting bow stem
    pontoonProfile.lineTo(-9.4, -1.75); // Deep submerged keel
    pontoonProfile.lineTo(-10.4, 0.2); // Stern transom lower bevel
    pontoonProfile.lineTo(-10.2, 2.55); // Stern quarterdeck
    pontoonProfile.lineTo(5.6, 2.65); // Forward main deck brow
    pontoonProfile.closePath();

    const pontoonGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(pontoonProfile, {
        depth: 2.55,
        bevelEnabled: true,
        bevelThickness: 0.22,
        bevelSize: 0.18,
        bevelSegments: 2,
      })
    );
    // Map profile +X -> +Z bow, extrusion depth -> X width centered at 0
    pontoonGeo.rotateY(-Math.PI / 2);
    pontoonGeo.translate(1.275, 0, 0);

    // Flared upper armor bulwarks & heavy side fender sponsons
    const sponsonGeo = this.trackGeo(new THREE.BoxGeometry(0.95, 1.45, 16.4));
    const ribGeo = this.trackGeo(new THREE.BoxGeometry(0.32, 2.25, 0.42));
    const railPostGeo = this.trackGeo(new THREE.BoxGeometry(0.08, 0.52, 0.08));
    const railBarGeo = this.trackGeo(new THREE.BoxGeometry(0.06, 0.06, 8.8));

    for (const side of [-1, 1]) {
      const px = side * 3.75;
      const pontoon = new THREE.Mesh(pontoonGeo, this.armorMat);
      pontoon.position.set(px, 0, 0);
      pontoon.castShadow = true;
      pontoon.receiveShadow = true;
      this.hullGroup.add(pontoon);

      // Thick outer armored sponson skirt overhanging the crawler track pods
      const sponson = new THREE.Mesh(sponsonGeo, this.armorMat);
      sponson.position.set(side * 5.15, 1.35, -1.4);
      sponson.rotation.z = side * -0.14;
      sponson.castShadow = true;
      this.hullGroup.add(sponson);

      // Vertical brutalist armor buttress ribs along outer hull walls
      for (const rz of [-8.2, -5.0, -1.8, 1.4, 4.6, 7.6]) {
        const rib = new THREE.Mesh(ribGeo, this.darkSteelMat);
        rib.position.set(side * 5.2, 1.15, rz);
        this.hullGroup.add(rib);
      }

      // Recessed anchor pocket on outer bow prow
      const anchorPocket = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.28, 1.05, 1.05)),
        this.darkSteelMat
      );
      anchorPocket.position.set(side * 5.12, 0.95, 8.4);
      this.hullGroup.add(anchorPocket);

      // Forward bow deck safety stanchions & guardrails (signature naval scale detail!)
      const railBar = new THREE.Mesh(railBarGeo, this.pipeSteelMat);
      railBar.position.set(side * 4.92, 2.98, 6.4);
      this.hullGroup.add(railBar);

      for (let rz = 2.4; rz <= 10.4; rz += 1.6) {
        const post = new THREE.Mesh(railPostGeo, this.pipeSteelMat);
        post.position.set(side * 4.92, 2.75, rz);
        this.hullGroup.add(post);
      }

      // Heavy external hull-side hydraulic pipes linking midships to rear machinery
      const hullPipeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 5.42, 1.65, 1.2),
        new THREE.Vector3(side * 5.56, 1.25, -1.5),
        new THREE.Vector3(side * 5.56, 1.25, -4.8),
        new THREE.Vector3(side * 5.35, 1.65, -7.2),
      ]);
      const hullPipe = new THREE.Mesh(
        this.trackGeo(new THREE.TubeGeometry(hullPipeCurve, 18, 0.16, 7, false)),
        this.pipeSteelMat
      );
      this.hullGroup.add(hullPipe);
    }

    // 2. Massive Armored Cross-Deck Bridging the Two Catamaran Pontoons (leaving deep central arch tunnel!)
    const bridgeDeck = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(6.8, 1.65, 16.6)),
      this.armorMat
    );
    bridgeDeck.position.set(0, 2.05, -0.9);
    bridgeDeck.castShadow = true;
    bridgeDeck.receiveShadow = true;
    this.hullGroup.add(bridgeDeck);

    // Sloped forward catamaran cross-deck glacis overhang
    const fwdGlacis = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(5.6, 1.1, 2.6)),
      this.darkSteelMat
    );
    fwdGlacis.position.set(0, 2.1, 7.6);
    fwdGlacis.rotation.x = 0.42;
    this.hullGroup.add(fwdGlacis);

    // Structural cross-beams visible inside the shadowed catamaran bow tunnel
    for (const bz of [5.8, 2.2, -2.5, -6.8]) {
      const beam = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(5.6, 0.55, 0.72)),
        this.darkSteelMat
      );
      beam.position.set(0, 1.02, bz);
      this.hullGroup.add(beam);
    }
  }

  private buildSuperstructureAndCore(): void {
    // 1. Lower Armored Machinery Citadel Base (z = -5.8 .. +2.2, y = 2.8 .. 4.9)
    const lowerCitadel = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(7.2, 2.1, 8.2)),
      this.armorMat
    );
    lowerCitadel.position.set(0, 3.85, -1.8);
    lowerCitadel.castShadow = true;
    lowerCitadel.receiveShadow = true;
    this.hullGroup.add(lowerCitadel);

    // 2. Towering Unmanned Flat-Faceted Brutalist Pyramidal Superstructure Citadel (y = 4.8 .. 9.3)
    const rawTowerGeo = new THREE.CylinderGeometry(2.55, 4.25, 4.65, 4, 1);
    rawTowerGeo.rotateY(Math.PI / 4);
    rawTowerGeo.scale(1.02, 1.0, 1.15);
    const upperTowerGeo = this.trackGeo(rawTowerGeo.toNonIndexed());
    rawTowerGeo.dispose();
    upperTowerGeo.computeVertexNormals();
    const upperTower = new THREE.Mesh(upperTowerGeo, this.armorMat);
    upperTower.position.set(0, 7.05, -1.4);
    upperTower.castShadow = true;
    upperTower.receiveShadow = true;
    this.hullGroup.add(upperTower);

    // Chamfered corner armor buttress plates along all 4 pyramid edges (exact reference silhouette!)
    const cornerRibGeo = this.trackGeo(new THREE.BoxGeometry(0.52, 4.9, 0.52));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const rib = new THREE.Mesh(cornerRibGeo, this.darkSteelMat);
        rib.position.set(sx * 2.42, 7.05, -1.4 + sz * 2.74);
        rib.rotation.z = sx * 0.24;
        rib.rotation.x = -sz * 0.26;
        this.hullGroup.add(rib);
      }
    }

    // Heavy beveled shoulder buttresses flanking the forward face
    for (const side of [-1, 1]) {
      const shoulder = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(1.55, 1.75, 2.65)),
        this.armorMat
      );
      shoulder.position.set(side * 2.85, 3.95, 2.45);
      shoulder.rotation.x = 0.2;
      this.hullGroup.add(shoulder);

      // Glowing Orange-Amber Front Shoulder Thermal Louver Vents (#FF5500 - matches reference!)
      const frontVentFrame = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.95, 1.32, 0.22)),
        this.darkSteelMat
      );
      frontVentFrame.position.set(side * 2.65, 4.02, 3.74);
      frontVentFrame.rotation.x = -0.22;
      this.hullGroup.add(frontVentFrame);

      const frontVentGlow = new THREE.Mesh(
        this.trackGeo(new THREE.PlaneGeometry(0.76, 1.12)),
        this.louverMat
      );
      frontVentGlow.position.set(side * 2.65, 4.02, 3.87);
      frontVentGlow.rotation.x = -0.22;
      this.hullGroup.add(frontVentGlow);

      // Large Glowing Orange-Amber Side-Flank Thermal Radiator Grilles
      const sideVentFrame = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.28, 1.55, 2.35)),
        this.darkSteelMat
      );
      sideVentFrame.position.set(side * 3.66, 4.45, -1.95);
      sideVentFrame.rotation.z = side * 0.16;
      this.hullGroup.add(sideVentFrame);

      const sideVentGlow = new THREE.Mesh(
        this.trackGeo(new THREE.PlaneGeometry(2.05, 1.28)),
        this.louverMat
      );
      sideVentGlow.position.set(side * 3.83, 4.45, -1.95);
      sideVentGlow.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      sideVentGlow.rotation.x = -0.16;
      this.hullGroup.add(sideVentGlow);

      // Heavy Curved Industrial Exhaust Piping / Manifolds snaking down superstructure flanks
      for (let p = 0; p < 3; p++) {
        const pz = -0.6 - p * 1.15;
        const pipeCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(side * 2.35, 7.6 - p * 0.3, pz),
          new THREE.Vector3(side * 3.55, 7.2 - p * 0.3, pz),
          new THREE.Vector3(side * 3.92, 5.7, pz - 0.35),
          new THREE.Vector3(side * 3.65, 3.9, pz - 0.5),
        ]);
        const pipe = new THREE.Mesh(
          this.trackGeo(new THREE.TubeGeometry(pipeCurve, 14, 0.21, 7, false)),
          this.pipeSteelMat
        );
        this.hullGroup.add(pipe);
      }

      // Upper Flank Armored Sensor / Coolant Drum Blisters
      const drum = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.76, 12, 10)),
        this.darkSteelMat
      );
      drum.position.set(side * 2.45, 8.2, -2.2);
      this.hullGroup.add(drum);
    }

    // 3. SIGNATURE CENTRAL REACTOR CORE (Large Glowing Crimson Plasma Core embedded in Front Face!)
    const coreGroup = new THREE.Group();
    coreGroup.position.set(0, 6.28, 1.56);
    coreGroup.rotation.x = -0.26; // Matches the sloped pyramidal front face!

    // Outer heavy beveled armored housing ring
    const outerRing = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(1.55, 0.28, 10, 24)),
      this.darkSteelMat
    );
    coreGroup.add(outerRing);

    // Secondary recessed metallic baffle ring
    const innerRing = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(1.16, 0.14, 8, 24)),
      this.pipeSteelMat
    );
    innerRing.position.z = 0.08;
    coreGroup.add(innerRing);

    // 8 radial heavy clamp struts framing the crimson plasma aperture
    const clampGeo = this.trackGeo(new THREE.BoxGeometry(0.22, 0.56, 0.26));
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const clamp = new THREE.Mesh(clampGeo, this.armorMat);
      clamp.position.set(Math.cos(ang) * 1.48, Math.sin(ang) * 1.48, 0.14);
      clamp.rotation.z = ang + Math.PI / 2;
      coreGroup.add(clamp);
    }

    // Blazing crimson circular plasma core lens
    const coreDisc = new THREE.Mesh(
      this.trackGeo(new THREE.CircleGeometry(1.18, 24)),
      this.reactorCoreMat
    );
    coreDisc.position.z = 0.05;
    coreGroup.add(coreDisc);

    // White-hot inner reactor nucleus
    const coreNucleus = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.72, 16, 12)),
      this.reactorCoreMat
    );
    coreNucleus.scale.set(1, 1, 0.32);
    coreNucleus.position.z = 0.08;
    coreGroup.add(coreNucleus);

    this.hullGroup.add(coreGroup);

    // 4. Unmanned Naval Bridge Crown & Rotating Tactical Radar Mast (y = 9.3 .. 13.6)
    const mastBase = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.6, 0.9, 3.2)),
      this.armorMat
    );
    mastBase.position.set(0, 9.55, -1.5);
    this.hullGroup.add(mastBase);

    // Forward brow unmanned CIWS optical sensor turret
    const browTurret = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.92, 0.62, 1.05)),
      this.darkSteelMat
    );
    browTurret.position.set(0, 9.75, 0.15);
    this.hullGroup.add(browTurret);

    // Tapered stealth radar tower mast
    const mastTower = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.45, 1.05, 2.3, 6)),
      this.darkSteelMat
    );
    mastTower.position.set(0, 10.9, -1.75);
    this.hullGroup.add(mastTower);

    // Spherical satellite radome atop mast
    const radome = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.58, 12, 10)),
      this.pipeSteelMat
    );
    radome.position.set(0, 12.1, -1.75);
    this.hullGroup.add(radome);

    // Rotating Tactical Radar Array
    this.radarSpinner.position.set(0, 11.45, -1.75);
    const radarBar = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(3.4, 0.24, 0.34)),
      this.pipeSteelMat
    );
    this.radarSpinner.add(radarBar);
    for (const sx of [-1.55, 1.55]) {
      const cap = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.28, 0.44, 0.44)),
        this.darkSteelMat
      );
      cap.position.x = sx;
      this.radarSpinner.add(cap);
    }
    this.hullGroup.add(this.radarSpinner);

    // Tall whip communications needle antenna + glowing bridge strobe LEDs
    const antenna = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.035, 0.07, 2.2, 6)),
      this.pipeSteelMat
    );
    antenna.position.set(0, 13.35, -1.75);
    this.hullGroup.add(antenna);

    for (const [lx, ly, lz, hex] of [
      [-0.55, 10.45, -0.88, 0xff5a1e],
      [0.55, 10.45, -0.88, 0xff5a1e],
      [0, 14.42, -1.75, 0xff1e42],
    ] as const) {
      const mat = new THREE.MeshStandardMaterial({
        color: hex,
        emissive: hex,
        emissiveIntensity: 3.5,
        roughness: 0.2,
      });
      this.ownMats.push(mat);
      this.mastStrobeMats.push(mat);
      const led = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.11, 8, 6)),
        mat
      );
      led.position.set(lx, ly, lz);
      this.hullGroup.add(led);
    }
  }

  private buildPlasmaBarrelAssembly(
    length: number,
    radius: number,
    muzzleAnchor: THREE.Object3D
  ): THREE.Group {
    const barrel = new THREE.Group();

    // Heavy Armored Breech Collar
    const breech = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(radius * 1.42, radius * 1.55, length * 0.26, 10)),
      this.armorMat
    );
    breech.rotation.x = Math.PI / 2;
    breech.position.z = length * 0.13;
    barrel.add(breech);

    // Inner Dark Structural Core Barrel
    const coreTube = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(radius * 0.72, radius * 0.88, length * 0.82, 10)),
      this.darkSteelMat
    );
    coreTube.rotation.x = Math.PI / 2;
    coreTube.position.z = length * 0.56;
    barrel.add(coreTube);

    // Exposed Blazing Crimson-Red Plasma Accelerator Coils along Left/Right Flanks + Top/Bottom Dark Shrouds
    const coilGeo = this.trackGeo(new THREE.BoxGeometry(radius * 0.42, radius * 0.56, length * 0.75));
    for (const ox of [radius * 0.68, -radius * 0.68]) {
      const rail = new THREE.Mesh(coilGeo, this.barrelPlasmaMat);
      rail.position.set(ox, 0, length * 0.58);
      barrel.add(rail);
    }

    // Top & Bottom Heavy Dark Armored Rail Shrouds framing the blazing plasma coils like reference!
    const shroudGeo = this.trackGeo(new THREE.BoxGeometry(radius * 0.85, radius * 0.42, length * 0.78));
    for (const oy of [radius * 0.76, -radius * 0.76]) {
      const shroud = new THREE.Mesh(shroudGeo, this.armorMat);
      shroud.position.set(0, oy, length * 0.58);
      barrel.add(shroud);
    }

    // Heavy Armored Clamp Collar Rings framing the glowing plasma coils
    const ringGeo = this.trackGeo(new THREE.TorusGeometry(radius * 1.02, radius * 0.16, 6, 12));
    for (const frac of [0.34, 0.54, 0.74, 0.94]) {
      const ring = new THREE.Mesh(ringGeo, this.darkSteelMat);
      ring.position.z = length * frac;
      barrel.add(ring);
    }

    // Glowing Crimson Muzzle Brake Aperture
    const muzzleGlow = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, 0.42, 10)),
      this.barrelPlasmaMat
    );
    muzzleGlow.rotation.x = Math.PI / 2;
    muzzleGlow.position.z = length * 0.98;
    barrel.add(muzzleGlow);

    muzzleAnchor.position.set(0, 0, length + 0.35);
    barrel.add(muzzleAnchor);

    return barrel;
  }

  private buildArtilleryTurrets(): void {
    // 1. PRIMARY FORWARD TWIN HEAVY PLASMA SIEGE MORTAR TURRET (z = +3.9, y = 3.2)
    this.fwdTurretYaw.position.set(0, 3.2, 3.9);
    this.hullGroup.add(this.fwdTurretYaw);

    // Armored turret ring & wide brutalist glacis housing
    const fwdBase = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(2.65, 2.95, 0.72, 12)),
      this.darkSteelMat
    );
    this.fwdTurretYaw.add(fwdBase);

    const fwdHousing = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(4.5, 1.45, 3.35)),
      this.armorMat
    );
    fwdHousing.position.set(0, 0.95, -0.2);
    fwdHousing.castShadow = true;
    this.fwdTurretYaw.add(fwdHousing);

    // Sloped turret brow armor cheeks
    const fwdBrow = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(4.1, 0.72, 1.4)),
      this.armorMat
    );
    fwdBrow.position.set(0, 1.52, -0.8);
    fwdBrow.rotation.x = 0.25;
    this.fwdTurretYaw.add(fwdBrow);

    // Pitch Trunnion Pivot (elevated upward at ~-0.46 rad = +26° default hero silhouette!)
    this.fwdTurretPitch.position.set(0, 1.08, 0.75);
    this.fwdTurretPitch.rotation.x = -0.46;
    this.fwdTurretYaw.add(this.fwdTurretPitch);

    // Left & Right Independent Recoiling Plasma Siege Barrels
    this.fwdBarrelLeft.position.set(1.18, 0, 0);
    this.fwdBarrelLeft.add(
      this.buildPlasmaBarrelAssembly(7.2, 0.48, this.fwdMuzzleLeft)
    );
    this.fwdTurretPitch.add(this.fwdBarrelLeft);

    this.fwdBarrelRight.position.set(-1.18, 0, 0);
    this.fwdBarrelRight.add(
      this.buildPlasmaBarrelAssembly(7.2, 0.48, this.fwdMuzzleRight)
    );
    this.fwdTurretPitch.add(this.fwdBarrelRight);

    // 2. SECONDARY REAR DUAL-BARREL PLASMA TURRET (z = -7.35, y = 3.25)
    this.rearTurretYaw.position.set(0, 3.25, -7.35);
    this.rearTurretYaw.rotation.y = Math.PI; // Faces aft by default like reference!
    this.hullGroup.add(this.rearTurretYaw);

    const rearHousing = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(3.2, 1.15, 2.4)),
      this.armorMat
    );
    rearHousing.position.set(0, 0.65, 0);
    rearHousing.castShadow = true;
    this.rearTurretYaw.add(rearHousing);

    this.rearTurretPitch.position.set(0, 0.82, 0.65);
    this.rearTurretPitch.rotation.x = -0.52;
    this.rearTurretYaw.add(this.rearTurretPitch);

    this.rearBarrelLeft.position.set(0.82, 0, 0);
    this.rearBarrelLeft.add(
      this.buildPlasmaBarrelAssembly(4.6, 0.32, this.rearMuzzleLeft)
    );
    this.rearTurretPitch.add(this.rearBarrelLeft);

    this.rearBarrelRight.position.set(-0.82, 0, 0);
    this.rearBarrelRight.add(
      this.buildPlasmaBarrelAssembly(4.6, 0.32, this.rearMuzzleRight)
    );
    this.rearTurretPitch.add(this.rearBarrelRight);
  }

  private buildCrawlerTreadPods(): void {
    // 4 Giant Articulated Amphibious Crawler Tread Pods (front-L/R, rear-L/R)
    // Trapezoidal track silhouette matching Leviathan_ee5c973d.jpg
    const trackOuterShape = new THREE.Shape();
    trackOuterShape.moveTo(-2.2, -0.92);
    trackOuterShape.lineTo(2.2, -0.92);
    trackOuterShape.lineTo(2.95, 0.15);
    trackOuterShape.lineTo(1.75, 0.96);
    trackOuterShape.lineTo(-1.75, 0.96);
    trackOuterShape.lineTo(-2.95, 0.15);
    trackOuterShape.closePath();

    const treadBeltGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(trackOuterShape, {
        depth: 1.55,
        bevelEnabled: true,
        bevelThickness: 0.08,
        bevelSize: 0.06,
        bevelSegments: 1,
      })
    );
    treadBeltGeo.rotateY(-Math.PI / 2);
    treadBeltGeo.translate(0.775, 0, 0);

    const frameGeo = this.trackGeo(new THREE.BoxGeometry(1.18, 1.22, 4.4));
    const wheelGeo = this.trackGeo(new THREE.CylinderGeometry(0.56, 0.56, 1.66, 10));
    wheelGeo.rotateZ(Math.PI / 2);
    const pistonGeo = this.trackGeo(new THREE.CylinderGeometry(0.24, 0.28, 2.2, 8));
    const mudguardGeo = this.trackGeo(new THREE.BoxGeometry(1.95, 0.35, 5.6));

    const podCoords: Array<[number, number]> = [
      [4.75, 2.55], // Front Starboard
      [-4.75, 2.55], // Front Port
      [4.75, -6.15], // Rear Starboard
      [-4.75, -6.15], // Rear Port
    ];

    for (const [px, pz] of podCoords) {
      const baseLocalY = -0.58;
      const pivot = new THREE.Group();
      pivot.position.set(px, baseLocalY, pz);

      const belt = new THREE.Mesh(treadBeltGeo, this.treadMat);
      belt.castShadow = true;
      belt.receiveShadow = true;
      pivot.add(belt);

      const coreFrame = new THREE.Mesh(frameGeo, this.darkSteelMat);
      pivot.add(coreFrame);

      // Upper armored fender / splash guard attached to pod
      const guard = new THREE.Mesh(mudguardGeo, this.armorMat);
      guard.position.set(0, 1.02, 0);
      pivot.add(guard);

      // Rotating Drive Sprockets & Road Wheels along track pod
      const wheels: THREE.Mesh[] = [];
      for (const wz of [-1.95, -0.65, 0.65, 1.95]) {
        const wheel = new THREE.Mesh(wheelGeo, this.pipeSteelMat);
        wheel.position.set(0, -0.18, wz);
        pivot.add(wheel);
        wheels.push(wheel);
      }

      // Twin Hydraulic Extension Actuator Pistons linking pod to pontoon hull
      const pistons: THREE.Mesh[] = [];
      for (const hOff of [-1.25, 1.25]) {
        const piston = new THREE.Mesh(pistonGeo, this.pipeSteelMat);
        piston.position.set(px > 0 ? -0.45 : 0.45, 1.75, hOff);
        pivot.add(piston);
        pistons.push(piston);
      }

      this.hullGroup.add(pivot);
      this.crawlerPods.push({ pivot, pistons, wheels, baseLocalY });
    }
  }

  // ==================== PUBLIC CONTROL & COMBAT HOOKS ====================

  public triggerSiegeSalvo(targetWorld?: THREE.Vector3): void {
    if (targetWorld) {
      this.siegeTargetWorld.copy(targetWorld);
    }
    this.siegeActive = true;
    this.siegePhase = 'aiming';
    this.siegeTimer = 0;
    this.siegeShotsFired = 0;
    this.chargeLevel = 0;
  }

  public isSiegeActive(): boolean {
    return this.siegeActive;
  }

  public setShieldOverdrive(active: boolean): void {
    this.shieldTargetActive = active;
  }

  public isShieldOverdriveActive(): boolean {
    return this.shieldTargetActive;
  }

  public resetWake(): void {
    this.wakeHistory.length = 0;
    if (this.wakeGeo) {
      const posAttr = this.wakeGeo.getAttribute('position') as THREE.BufferAttribute;
      (posAttr.array as Float32Array).fill(0);
      posAttr.needsUpdate = true;
    }
    for (const p of this.particles) p.active = false;
    if (this.particlePoints) {
      this.particlePoints.geometry.setDrawRange(0, 0);
    }
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.12;
  }

  public setFlirMode(isFlir: boolean): void {
    this.flirMode = isFlir;
    if (isFlir) {
      this.armorMat.color.setHex(0xffb454);
      this.armorMat.emissive.setHex(0xff6c18);
      this.armorMat.emissiveIntensity = 1.25;
      this.reactorCoreMat.emissive.setHex(0xffffff);
      this.reactorCoreMat.emissiveIntensity = 5.0;
      this.barrelPlasmaMat.emissive.setHex(0xffffff);
      this.barrelPlasmaMat.emissiveIntensity = 4.6;
    } else {
      this.armorMat.color.setHex(0xffffff);
      this.armorMat.emissive.setHex(0x000000);
      this.armorMat.emissiveIntensity = 0;
      this.reactorCoreMat.emissive.setHex(0xff1e42);
      this.reactorCoreMat.emissiveIntensity = 4.2;
      this.barrelPlasmaMat.emissive.setHex(0xff1e42);
      this.barrelPlasmaMat.emissiveIntensity = 3.6;
    }
  }

  public getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.reactorWeakAnchor.getWorldPosition(out);
  }

  /**
   * Direct pose synchronization API for Protocole AEGIS (`GameEngine.ts`)
   * when Leviathan advances up rivers/bays and deploys crawler treads onto quays!
   */
  public syncExternalPose(
    x: number,
    waterY: number,
    z: number,
    vx: number,
    vz: number,
    yaw: number,
    dt: number,
    onLand: boolean,
    groundY: number,
    waveHeightScale = 0.85,
    onShellImpact?: (worldPos: THREE.Vector3) => void
  ): void {
    this.simTime += dt;
    this.position.set(x, onLand ? groundY : waterY, z);
    this.velocity.set(vx, 0, vz);
    this.yaw = yaw;
    this.currentSpeed = Math.hypot(vx, vz);

    const terrainH = onLand ? groundY : waterY - 6.0;
    this.applyDreadnoughtKinematicsAndVfx(
      dt,
      waterY,
      waveHeightScale,
      terrainH,
      0,
      0,
      onLand,
      onShellImpact
    );
  }

  /**
   * Standalone 5-state interactive update loop for `LeviathanShowcase.tsx`:
   * 1) `NAVAL_CRUISE`
   * 2) `SIEGE_BOMBARDMENT`
   * 3) `AMPHIBIOUS_LANDING`
   * 4) `SHIELD_OVERDRIVE`
   * 5) `FOLLOW_CURSOR`
   */
  public update(
    dt: number,
    state: LeviathanBehaviorState,
    options: LeviathanUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.simTime += safeDt;

    const speedMult = options.speedMultiplier ?? 1.0;
    const waveHeightScale = options.waveHeightScale ?? 1.0;
    const waterY = options.waterY ?? 0;
    const sampleTerrain = options.terrainSampler ?? getHarborTerrainHeight;

    if (options.shieldActive !== undefined) {
      this.shieldTargetActive = options.shieldActive;
    } else if (state === 'SHIELD_OVERDRIVE') {
      this.shieldTargetActive = true;
    }

    if (options.siegeTarget) {
      this.siegeTargetWorld.copy(options.siegeTarget);
    }

    let desiredSpeed = 0;
    let desiredYaw = this.yaw;
    let forceTreadDeploy = false;

    if (state === 'NAVAL_CRUISE' || state === 'SHIELD_OVERDRIVE') {
      // Heavy unstoppable slow patrol through stormy deep harbor waters (x in [-48, -2])
      desiredSpeed = 6.2 * speedMult;
      const orbitCenterX = -24;
      const orbitCenterZ = 0;
      const theta = this.simTime * 0.16 * speedMult;
      const tx = orbitCenterX + Math.cos(theta) * 20;
      const tz = orbitCenterZ + Math.sin(theta) * 24;
      desiredYaw = Math.atan2(tx - this.position.x, tz - this.position.z);
    } else if (state === 'SIEGE_BOMBARDMENT') {
      // Dreadnought slows to battle station hold while aiming and unleashing twin plasma siege barrage!
      desiredSpeed = 2.0 * speedMult;
      const dx = this.siegeTargetWorld.x - this.position.x;
      const dz = this.siegeTargetWorld.z - this.position.z;
      // Angle hull slightly oblique (broadside-bow 3/4 stance) toward shore target
      desiredYaw = Math.atan2(dx, dz) - 0.35;
      if (!this.siegeActive) {
        this.triggerSiegeSalvo(this.siegeTargetWorld);
      }
    } else if (state === 'AMPHIBIOUS_LANDING') {
      // Drives from stormy harbor water straight up the sloped concrete ramp (x: -14 -> +56) onto the dock,
      // holds dramatically on the quay with treads deployed, then reverses back into deep water!
      forceTreadDeploy = this.position.x > QUAY_RAMP_START_X - 8;
      if (this.landingPhase === 'approaching') {
        const goalX = QUAY_RAMP_END_X + 12;
        const goalZ = 0;
        const dx = goalX - this.position.x;
        const dz = goalZ - this.position.z;
        const dist = Math.hypot(dx, dz);
        desiredYaw = Math.atan2(dx, dz);
        desiredSpeed = dist > 2.2 ? 6.8 * speedMult : 0;
        if (dist <= 2.4) {
          this.landingPhase = 'docked';
          this.landingHoldTimer = 4.2;
        }
      } else if (this.landingPhase === 'docked') {
        desiredSpeed = 0;
        desiredYaw = Math.PI * 0.5;
        this.landingHoldTimer -= safeDt;
        if (this.landingHoldTimer <= 0) {
          this.landingPhase = 'reversing';
        }
      } else {
        // Smoothly reverse down the ramp back into stormy water
        desiredYaw = Math.PI * 0.5;
        desiredSpeed = -5.4 * speedMult;
        if (this.position.x <= -14) {
          this.landingPhase = 'approaching';
        }
      }
    } else if (state === 'FOLLOW_CURSOR') {
      const target = options.cursorTarget;
      if (target) {
        const dx = target.x - this.position.x;
        const dz = target.z - this.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 4.2) {
          desiredYaw = Math.atan2(dx, dz);
          desiredSpeed = THREE.MathUtils.clamp((dist - 2.5) * 0.45, 2.2, 8.2) * speedMult;
        } else {
          desiredSpeed = 0;
        }
      } else {
        desiredSpeed = 0;
      }
    }

    // Massive dreadnought momentum & heavy turning inertia
    const accelRate = Math.abs(desiredSpeed) > Math.abs(this.currentSpeed) ? 1.45 : 1.85;
    this.currentSpeed +=
      (desiredSpeed - this.currentSpeed) * (1 - Math.exp(-accelRate * safeDt));

    const maxTurnRate = 0.52;
    const yawDiff = shortestAngleDiff(this.yaw, desiredYaw);
    const turnRate = THREE.MathUtils.clamp(yawDiff * 1.4, -maxTurnRate, maxTurnRate);
    this.yaw += turnRate * safeDt;

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.velocity.set(fx * this.currentSpeed, 0, fz * this.currentSpeed);
    this.position.x += this.velocity.x * safeDt;
    this.position.z += this.velocity.z * safeDt;

    const terrain = sampleTerrain(this.position.x, this.position.z);
    this.applyDreadnoughtKinematicsAndVfx(
      safeDt,
      waterY,
      waveHeightScale,
      terrain.height,
      terrain.slopeX,
      terrain.slopeZ,
      forceTreadDeploy,
      options.onShellImpact
    );
  }

  public resetLandingCycle(): void {
    this.landingPhase = 'approaching';
    this.landingHoldTimer = 0;
  }

  // ==================== KINEMATICS, ARTILLERY, SHIELD & VFX TICK ====================

  private applyDreadnoughtKinematicsAndVfx(
    dt: number,
    waterY: number,
    waveHeightScale: number,
    terrainHeight: number,
    terrainSlopeX: number,
    terrainSlopeZ: number,
    forceTreadDeploy: boolean,
    onShellImpact?: (worldPos: THREE.Vector3) => void
  ): void {
    // Decay heavy warship recoil pitch rock-back impulse smoothly
    this.recoilPitchImpulse *= Math.exp(-4.2 * dt);

    const kin = computeLeviathanAmphibiousKinematics({
      x: this.position.x,
      z: this.position.z,
      yaw: this.yaw,
      speed: this.currentSpeed,
      waveTime: this.simTime,
      waveHeightScale,
      waterY,
      terrainHeight,
      terrainSlopeX,
      terrainSlopeZ,
      recoilPitchImpulse: this.recoilPitchImpulse,
      forceTreadDeploy,
    });

    const hullDamp = 1 - Math.exp(-3.4 * dt); // Heavy 950-ton inertia
    this.treadDeploy += (kin.treadDeploy - this.treadDeploy) * (1 - Math.exp(-2.8 * dt));
    this.landBlend += (kin.landBlend - this.landBlend) * (1 - Math.exp(-3.6 * dt));
    this.pitch += (kin.pitch - this.pitch) * hullDamp;
    this.roll += (kin.roll - this.roll) * hullDamp;

    const targetWorldY = kin.hullY * this.scaleFactor;
    if (Math.abs(this.group.position.y - targetWorldY) > 10) {
      this.group.position.y = targetWorldY;
    } else {
      this.group.position.y += (targetWorldY - this.group.position.y) * hullDamp;
    }
    this.group.position.x = this.position.x;
    this.group.position.z = this.position.z;
    this.position.y = this.group.position.y;
    this.group.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');

    // 1. Hydraulic Extension of all 4 Amphibious Crawler Tread Pods + Synchronized UV Scrolling
    const dropOffset = -this.treadDeploy * 1.48;
    const treadScrollDelta = this.currentSpeed * dt * 0.24 * (0.25 + 0.75 * this.treadDeploy);
    this.treadTexAlbedo.offset.y = (this.treadTexAlbedo.offset.y + treadScrollDelta) % 1;
    this.treadTexBump.offset.y = this.treadTexAlbedo.offset.y;

    for (const pod of this.crawlerPods) {
      pod.pivot.position.y = pod.baseLocalY + dropOffset;
      const pistonScaleY = 0.75 + this.treadDeploy * 0.65;
      for (const piston of pod.pistons) {
        piston.scale.y = pistonScaleY;
      }
      for (const wheel of pod.wheels) {
        wheel.rotation.x += this.currentSpeed * dt * 0.72 * (0.2 + 0.8 * this.treadDeploy);
      }
    }

    // 2. Rotating Tactical Radar Mast & Navigation Strobes
    this.radarSpinner.rotation.y += dt * 1.45;
    const strobeOn = Math.sin(this.simTime * 5.2) > 0.25 ? 4.2 : 0.75;
    for (const sm of this.mastStrobeMats) {
      sm.emissiveIntensity = strobeOn;
    }

    // 3. Twin Plasma Siege Artillery State Machine, Overcharge, Recoil & Parabolic Shells
    this.updateArtilleryAndShells(dt, onShellImpact);

    // 4. Reactor Core Pulse, Thermal Louvers & Hit Flash
    const basePulse = 3.8 + Math.sin(this.simTime * 3.4) * 0.45 + this.chargeLevel * 3.8;
    if (!this.flirMode) {
      this.reactorCoreMat.emissiveIntensity = basePulse;
      this.barrelPlasmaMat.emissiveIntensity = 3.2 + this.chargeLevel * 4.5;
      this.louverMat.emissiveIntensity = 2.4 + Math.sin(this.simTime * 2.2) * 0.35 + this.chargeLevel * 1.2;
    }
    const haloScale = 5.0 + Math.sin(this.simTime * 3.4) * 0.35 + this.chargeLevel * 2.8;
    this.coreHaloSprite.scale.set(haloScale, haloScale, 1);

    if (this.reactorLight) {
      this.reactorLight.intensity = 16 + this.chargeLevel * 32;
    }

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
      this.armorMat.emissive.setHex(0xffffff);
      this.armorMat.emissiveIntensity = 1.4;
    } else if (!this.flirMode) {
      this.armorMat.emissive.setHex(0x000000);
      this.armorMat.emissiveIntensity = 0;
    }

    // 5. Crimson Hexagonal Energy Shield Overdrive Dome
    const targetShield = this.shieldTargetActive ? 1 : 0;
    this.shieldOpacity += (targetShield - this.shieldOpacity) * (1 - Math.exp(-5.5 * dt));
    this.shieldMesh.visible = this.shieldOpacity > 0.015;
    this.shieldMat.uniforms.uTime.value = this.simTime;
    this.shieldMat.uniforms.uOpacity.value = this.shieldOpacity;

    // 6. Catamaran Wake Ribbon + Bow Foam + Vent Steam + Ramp Water Drain Particles
    this.updateWakeRibbon(dt, waterY, kin.wakeIntensity);
    this.updateParticles(
      dt,
      waterY,
      kin.bowSprayIntensity,
      kin.drainSprayIntensity
    );
  }

  private updateArtilleryAndShells(
    dt: number,
    onShellImpact?: (worldPos: THREE.Vector3) => void
  ): void {
    // Compute local aim yaw toward siegeTargetWorld
    const dx = this.siegeTargetWorld.x - this.position.x;
    const dz = this.siegeTargetWorld.z - this.position.z;
    const worldAimYaw = Math.atan2(dx, dz);
    const localAimYaw = shortestAngleDiff(this.yaw, worldAimYaw);

    if (this.siegeActive) {
      const clampedFwdYaw = THREE.MathUtils.clamp(localAimYaw, -1.65, 1.65);
      this.fwdTurretYaw.rotation.y +=
        (clampedFwdYaw - this.fwdTurretYaw.rotation.y) * (1 - Math.exp(-3.4 * dt));
      const targetPitch = -0.62; // Elevated high-angle mortar bombardment
      this.fwdTurretPitch.rotation.x +=
        (targetPitch - this.fwdTurretPitch.rotation.x) * (1 - Math.exp(-3.2 * dt));

      // Secondary rear turret slews smoothly to support
      const rearAim = shortestAngleDiff(this.yaw + Math.PI, worldAimYaw);
      const clampedRear = THREE.MathUtils.clamp(rearAim, -1.4, 1.4);
      this.rearTurretYaw.rotation.y +=
        (Math.PI + clampedRear - this.rearTurretYaw.rotation.y) *
        (1 - Math.exp(-2.8 * dt));
      this.rearTurretPitch.rotation.x +=
        (-0.58 - this.rearTurretPitch.rotation.x) * (1 - Math.exp(-3.0 * dt));

      this.siegeTimer += dt;
      if (this.siegePhase === 'aiming') {
        if (this.siegeTimer >= 0.45) {
          this.siegePhase = 'charging';
          this.siegeTimer = 0;
        }
      } else if (this.siegePhase === 'charging') {
        // 0.8s intense plasma barrel & chest reactor overcharge with crackling crimson sparks!
        this.chargeLevel = Math.min(1, this.siegeTimer / 0.8);
        this.sparkAccum += dt * 42;
        while (this.sparkAccum >= 1) {
          this.sparkAccum -= 1;
          this.group.updateMatrixWorld(true);
          const mAnchor = Math.random() > 0.5 ? this.fwdMuzzleLeft : this.fwdMuzzleRight;
          mAnchor.getWorldPosition(_vecA);
          this.spawnParticle(
            _vecA.x + (Math.random() - 0.5) * 1.6,
            _vecA.y + (Math.random() - 0.5) * 1.4,
            _vecA.z + (Math.random() - 0.5) * 1.6,
            (Math.random() - 0.5) * 8,
            2 + Math.random() * 6,
            (Math.random() - 0.5) * 8,
            0.26,
            0.42 * this.scaleFactor,
            -4,
            -0.3,
            0xff4868
          );
        }
        if (this.siegeTimer >= 0.8) {
          this.siegePhase = 'firing';
          this.siegeTimer = 0;
        }
      } else if (this.siegePhase === 'firing') {
        // Staggered double forward barrage + rear support shell!
        if (this.siegeShotsFired === 0) {
          this.fireSingleSiegeShell(this.fwdMuzzleLeft, 'left');
          this.siegeShotsFired = 1;
          this.siegeTimer = 0;
        } else if (this.siegeShotsFired === 1 && this.siegeTimer >= 0.28) {
          this.fireSingleSiegeShell(this.fwdMuzzleRight, 'right');
          this.siegeShotsFired = 2;
          this.siegeTimer = 0;
        } else if (this.siegeShotsFired === 2 && this.siegeTimer >= 0.24) {
          this.fireSingleSiegeShell(this.rearMuzzleLeft, 'rearL');
          this.siegeShotsFired = 3;
          this.siegePhase = 'cooldown';
          this.siegeTimer = 0;
        }
      } else if (this.siegePhase === 'cooldown') {
        this.chargeLevel = Math.max(0, this.chargeLevel - dt * 1.8);
        if (this.siegeTimer >= 1.2) {
          this.siegePhase = 'idle';
          this.siegeActive = false;
          this.chargeLevel = 0;
        }
      }
    } else {
      // Relaxed imposing forward patrol elevation (~26°) matching reference image
      this.chargeLevel = Math.max(0, this.chargeLevel - dt * 2.5);
      const idleYaw = Math.sin(this.simTime * 0.35) * 0.22;
      this.fwdTurretYaw.rotation.y +=
        (idleYaw - this.fwdTurretYaw.rotation.y) * (1 - Math.exp(-2.2 * dt));
      this.fwdTurretPitch.rotation.x +=
        (-0.46 - this.fwdTurretPitch.rotation.x) * (1 - Math.exp(-2.2 * dt));
      this.rearTurretYaw.rotation.y +=
        (Math.PI - this.rearTurretYaw.rotation.y) * (1 - Math.exp(-2.0 * dt));
      this.rearTurretPitch.rotation.x +=
        (-0.52 - this.rearTurretPitch.rotation.x) * (1 - Math.exp(-2.0 * dt));
    }

    // Hydraulic barrel recoil spring recovery
    this.recoilLeft *= Math.exp(-6.5 * dt);
    this.recoilRight *= Math.exp(-6.5 * dt);
    this.recoilRearL *= Math.exp(-7.0 * dt);
    this.recoilRearR *= Math.exp(-7.0 * dt);

    this.fwdBarrelLeft.position.z = -this.recoilLeft;
    this.fwdBarrelRight.position.z = -this.recoilRight;
    this.rearBarrelLeft.position.z = -this.recoilRearL;
    this.rearBarrelRight.position.z = -this.recoilRearR;

    // Muzzle flash fade & wave flash illumination
    this.muzzleFlashTimerL = Math.max(0, this.muzzleFlashTimerL - dt);
    this.muzzleFlashTimerR = Math.max(0, this.muzzleFlashTimerR - dt);
    const fL = this.muzzleFlashTimerL / 0.18;
    const fR = this.muzzleFlashTimerR / 0.18;
    this.muzzleFlashLeft.material.opacity = fL;
    this.muzzleFlashLeft.scale.setScalar(3.5 + (1 - fL) * 4.5);
    this.muzzleFlashRight.material.opacity = fR;
    this.muzzleFlashRight.scale.setScalar(3.5 + (1 - fR) * 4.5);
    if (this.muzzleLight) {
      this.muzzleLight.intensity = Math.max(fL, fR) * 95;
    }

    // Advance airborne parabolic plasma siege artillery shells
    let shellCount = 0;
    for (const s of this.shells) {
      if (!s.active) continue;
      s.t += dt / s.duration;
      if (s.t >= 1) {
        s.active = false;
        this.spawnExplosionBurst(s.target.x, s.target.y + 0.8, s.target.z, 18);
        if (onShellImpact) onShellImpact(s.target);
        continue;
      }

      const pt = evaluateSiegeShellTrajectory(s.start, s.target, s.apexHeight, s.t);
      _dummy.position.set(pt.pos.x, pt.pos.y, pt.pos.z);
      _dummy.lookAt(
        pt.pos.x + pt.dir.x,
        pt.pos.y + pt.dir.y,
        pt.pos.z + pt.dir.z
      );
      _dummy.scale.setScalar(this.scaleFactor * 1.1);
      _dummy.updateMatrix();
      this.shellMesh.setMatrixAt(shellCount, _dummy.matrix);
      shellCount++;

      // Glowing crimson-orange plasma trail embers
      s.trailAccum += dt;
      if (s.trailAccum >= 0.024) {
        s.trailAccum = 0;
        this.spawnParticle(
          pt.pos.x,
          pt.pos.y,
          pt.pos.z,
          (Math.random() - 0.5) * 1.8,
          1.2,
          (Math.random() - 0.5) * 1.8,
          0.42,
          0.95 * this.scaleFactor,
          -1.5,
          0.6,
          s.t < 0.45 ? 0xff4262 : 0xff7626
        );
      }
    }
    this.shellMesh.count = shellCount;
    if (shellCount > 0) {
      this.shellMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private fireSingleSiegeShell(
    muzzle: THREE.Object3D,
    barrelId: 'left' | 'right' | 'rearL' | 'rearR'
  ): void {
    const slot = this.shells.find((s) => !s.active);
    if (!slot) return;

    this.group.updateMatrixWorld(true);
    muzzle.getWorldPosition(_vecB);

    const spread = (Math.random() - 0.5) * 9.5;
    const spreadZ = (Math.random() - 0.5) * 9.5;
    slot.active = true;
    slot.start.copy(_vecB);
    slot.target.set(
      this.siegeTargetWorld.x + spread,
      this.siegeTargetWorld.y,
      this.siegeTargetWorld.z + spreadZ
    );
    const dist = slot.start.distanceTo(slot.target);
    slot.apexHeight = Math.max(18, dist * 0.32);
    slot.t = 0;
    slot.duration = THREE.MathUtils.clamp(dist / 58, 1.05, 2.35);
    slot.trailAccum = 0;

    // Individual hydraulic barrel recoil + heavy warship rock-back impulse!
    if (barrelId === 'left') {
      this.recoilLeft = 1.65;
      this.muzzleFlashTimerL = 0.18;
      this.recoilPitchImpulse = Math.max(this.recoilPitchImpulse - 0.048, -0.09);
    } else if (barrelId === 'right') {
      this.recoilRight = 1.65;
      this.muzzleFlashTimerR = 0.18;
      this.recoilPitchImpulse = Math.max(this.recoilPitchImpulse - 0.048, -0.09);
    } else if (barrelId === 'rearL') {
      this.recoilRearL = 1.1;
    } else {
      this.recoilRearR = 1.1;
    }

    // Muzzle plasma smoke puff
    this.spawnExplosionBurst(_vecB.x, _vecB.y, _vecB.z, 6);
  }

  private updateWakeRibbon(
    dt: number,
    waterY: number,
    wakeIntensity: number
  ): void {
    if (!this.enableWake || !this.wakeGeo || !this.wakeMat) return;

    this.wakeSampleAccum += dt;
    if (this.wakeSampleAccum >= 0.065) {
      this.wakeSampleAccum = 0;

      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);

      const originX = this.position.x - fx * 6.5 * this.scaleFactor;
      const originZ = this.position.z - fz * 6.5 * this.scaleFactor;

      this.wakeHistory.unshift({
        x: originX,
        y: waterY + 0.16,
        z: originZ,
        rightX: rx,
        rightZ: rz,
        width: 5.8 * this.scaleFactor,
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
      const halfW = sample.width * (0.95 + age * 1.45);
      const fade = Math.pow(1 - age, 1.35) * sample.alpha;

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

      const r = 0.72 * fade;
      const g = 0.85 * fade;
      const b = 0.96 * fade;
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

  private spawnParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxLife: number,
    size: number,
    gravity: number,
    growRate: number,
    colorHex: number
  ): void {
    if (!this.enableParticles) return;
    for (const p of this.particles) {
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
      p.gravity = gravity;
      p.growRate = growRate;
      p.color.setHex(colorHex);
      return;
    }
  }

  private spawnExplosionBurst(x: number, y: number, z: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 4 + Math.random() * 14;
      this.spawnParticle(
        x + (Math.random() - 0.5) * 1.2,
        y,
        z + (Math.random() - 0.5) * 1.2,
        Math.cos(ang) * spd,
        5 + Math.random() * 11,
        Math.sin(ang) * spd,
        0.55 + Math.random() * 0.45,
        (1.2 + Math.random() * 1.4) * this.scaleFactor,
        -12,
        1.1,
        i % 3 === 0 ? 0xff4058 : 0xff7c24
      );
    }
  }

  private updateParticles(
    dt: number,
    waterY: number,
    bowSprayIntensity: number,
    drainSprayIntensity: number
  ): void {
    if (
      !this.enableParticles ||
      !this.particlePoints ||
      !this.particlePosArr ||
      !this.particleColArr ||
      !this.particleSizeArr ||
      !this.particleAlphaArr
    ) {
      return;
    }

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);

    // 1. Churning White Bow-Wave Mist & Foam Spray bursting around BOTH catamaran prows & treads
    const bowRate = bowSprayIntensity * 44 + drainSprayIntensity * 48;
    this.sprayAccum += dt * bowRate;
    while (this.sprayAccum >= 1) {
      this.sprayAccum -= 1;
      const side = Math.random() > 0.5 ? 1 : -1;
      const isDrain = drainSprayIntensity > 0.25 && Math.random() < 0.55;
      const zOff = isDrain ? (Math.random() - 0.5) * 14 : 6.0 + Math.random() * 4.6;
      const xOff = side * (3.7 + Math.random() * 1.8);

      const wx = this.position.x + (fx * zOff + rx * xOff) * this.scaleFactor;
      const wz = this.position.z + (fz * zOff + rz * xOff) * this.scaleFactor;
      const wy = isDrain
        ? this.position.y + (0.6 + Math.random() * 1.4) * this.scaleFactor
        : waterY + 0.35;

      const outSpd = side * (2.2 + Math.random() * 4.2);
      this.spawnParticle(
        wx,
        wy,
        wz,
        rx * outSpd - fx * (1.2 + Math.abs(this.currentSpeed) * 0.28),
        isDrain ? -1.1 : 2.2 + Math.random() * 3.2,
        rz * outSpd - fz * (1.2 + Math.abs(this.currentSpeed) * 0.28),
        0.65 + Math.random() * 0.45,
        (2.4 + Math.random() * 2.2) * this.scaleFactor,
        -7.2,
        1.2,
        0xdbeeff
      );
    }

    // 2. Rising Billowing Steam Clouds from the Heated Orange-Amber Thermal Vents
    this.steamAccum += dt * 15;
    while (this.steamAccum >= 1) {
      this.steamAccum -= 1;
      const side = Math.random() > 0.5 ? 1 : -1;
      const wx = this.position.x + (-fx * 2.1 + rx * side * 4.0) * this.scaleFactor;
      const wz = this.position.z + (-fz * 2.1 + rz * side * 4.0) * this.scaleFactor;
      const wy = this.position.y + 4.2 * this.scaleFactor;

      this.spawnParticle(
        wx,
        wy,
        wz,
        rx * side * (1.0 + Math.random() * 1.4) - fx * 1.6,
        1.8 + Math.random() * 1.5,
        rz * side * (1.0 + Math.random() * 1.4) - fz * 1.6,
        1.35 + Math.random() * 0.75,
        (2.8 + Math.random() * 2.2) * this.scaleFactor,
        0.4,
        1.5,
        Math.random() < 0.22 ? 0xff9a64 : 0x9fb8d0
      );
    }

    let count = 0;
    for (const p of this.particles) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y = Math.max(waterY + 0.12, p.y + p.vy * dt);
      p.z += p.vz * dt;

      const norm = p.life / p.maxLife;
      const fade = Math.sin(norm * Math.PI);
      const size = p.size * (0.72 + norm * p.growRate);

      const i3 = count * 3;
      this.particlePosArr[i3 + 0] = p.x;
      this.particlePosArr[i3 + 1] = p.y;
      this.particlePosArr[i3 + 2] = p.z;
      this.particleColArr[i3 + 0] = p.color.r;
      this.particleColArr[i3 + 1] = p.color.g;
      this.particleColArr[i3 + 2] = p.color.b;
      this.particleSizeArr[count] = size;
      this.particleAlphaArr[count] = fade * 0.56;
      count++;
    }

    const geo = this.particlePoints.geometry;
    geo.setDrawRange(0, count);
    if (count > 0) {
      (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (geo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
      (geo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (geo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public dispose(): void {
    for (const g of this.ownGeos) g.dispose();
    for (const m of this.ownMats) m.dispose();
    this.treadTexAlbedo.dispose();
    this.treadTexBump.dispose();
  }
}
