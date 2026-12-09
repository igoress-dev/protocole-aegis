import * as THREE from 'three';
import {
  type GroundHeightFn,
  type SuspensionState,
  computeBarrelRecoil,
  computeDifferentialTracks,
  computeFourCornerTerrainAlignment,
  createInitialSuspensionState,
  stepChassisSuspension,
  stepTurretTracking,
  wrapAngleRad,
} from './vanguardPhysics';

export type VanguardState =
  | 'IDLE'
  | 'ADVANCE'
  | 'FIRE_SALVO'
  | 'SHIELD_IMPACT'
  | 'FOLLOW_CURSOR';

export interface VanguardModelOptions {
  scale?: number;
  enableLights?: boolean;
  shieldInitiallyEnabled?: boolean;
}

export interface VanguardUpdateOptions {
  driveSpeed?: number;
  turretSpeed?: number;
  getGroundHeight?: GroundHeightFn;
  cursorTarget?: THREE.Vector3 | null;
  fireTarget?: THREE.Vector3 | null;
  patrolCenter?: THREE.Vector3;
  patrolRadius?: number;
  phaseOffset?: number;
  shieldEnabled?: boolean;
}

// Reusable scratch objects (zero per-frame GC)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _quatA = new THREE.Quaternion();
const _invQuat = new THREE.Quaternion();

// ---------------------------------------------------------------------------
// Shared Procedural PBR Textures (generated once on offscreen HTMLCanvas)
// ---------------------------------------------------------------------------
interface VanguardSharedTextures {
  armorColor: THREE.CanvasTexture;
  armorRoughness: THREE.CanvasTexture;
  armorBump: THREE.CanvasTexture;
  treadCanvas: HTMLCanvasElement;
  treadBumpCanvas: HTMLCanvasElement;
  flareTexture: THREE.CanvasTexture;
  shadowTexture: THREE.CanvasTexture;
  smokeTexture: THREE.CanvasTexture;
}

let cachedVanguardTextures: VanguardSharedTextures | null = null;

function createWeatheredArmorTextures(): {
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

  // Base dark gunmetal / obsidian matte armor (#1A1E24 lifted slightly so PBR rim lighting reads cleanly)
  cCtx.fillStyle = '#252B34';
  cCtx.fillRect(0, 0, size, size);

  rCtx.fillStyle = '#707070';
  rCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  let seed = 8861;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Brushed directional steel micro-grain
  for (let i = 0; i < 1600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 18 + rand() * 70;
    const v = 34 + Math.floor(rand() * 26);
    cCtx.fillStyle = `rgba(${v}, ${v + 5}, ${v + 12}, 0.30)`;
    cCtx.fillRect(x, y, len, 1.4);

    const rv = 84 + Math.floor(rand() * 68);
    rCtx.fillStyle = `rgba(${rv}, ${rv}, ${rv}, 0.35)`;
    rCtx.fillRect(x, y, len, 1.5);
  }

  // Heavy composite armor panel seams + subtle metallic edge wear
  const panels = [
    [0, 0, 256, 256],
    [256, 0, 256, 256],
    [0, 256, 256, 256],
    [256, 256, 256, 256],
    [64, 64, 128, 128],
    [300, 48, 176, 160],
  ];

  for (const [px, py, pw, ph] of panels) {
    // Dark recessed panel groove
    cCtx.strokeStyle = '#0B0D12';
    cCtx.lineWidth = 4;
    cCtx.strokeRect(px + 2, py + 2, pw - 4, ph - 4);

    bCtx.strokeStyle = '#2E2E2E';
    bCtx.lineWidth = 5;
    bCtx.strokeRect(px + 2, py + 2, pw - 4, ph - 4);

    // Worn brushed-steel edge highlight
    cCtx.strokeStyle = 'rgba(170, 190, 212, 0.48)';
    cCtx.lineWidth = 2.0;
    cCtx.strokeRect(px + 5, py + 5, pw - 10, ph - 10);

    rCtx.strokeStyle = '#262626';
    rCtx.lineWidth = 2.8;
    rCtx.strokeRect(px + 5, py + 5, pw - 10, ph - 10);

    // Corner armored bolts/rivets
    const inset = 14;
    const rivets = [
      [px + inset, py + inset],
      [px + pw - inset, py + inset],
      [px + inset, py + ph - inset],
      [px + pw - inset, py + ph - inset],
    ];
    for (const [rx, ry] of rivets) {
      cCtx.fillStyle = '#38414E';
      cCtx.beginPath();
      cCtx.arc(rx, ry, 3.2, 0, Math.PI * 2);
      cCtx.fill();

      bCtx.fillStyle = '#D8D8D8';
      bCtx.beginPath();
      bCtx.arc(rx, ry, 3.2, 0, Math.PI * 2);
      bCtx.fill();
    }
  }

  // Battle scratches & chipped paint streaks
  for (let i = 0; i < 120; i++) {
    const x1 = rand() * size;
    const y1 = rand() * size;
    const ang = (rand() - 0.5) * 1.1;
    const len = 8 + rand() * 34;
    cCtx.strokeStyle = `rgba(148, 162, 180, ${0.12 + rand() * 0.24})`;
    cCtx.lineWidth = 0.8 + rand() * 1.2;
    cCtx.beginPath();
    cCtx.moveTo(x1, y1);
    cCtx.lineTo(x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len);
    cCtx.stroke();

    rCtx.strokeStyle = '#2B2B2B';
    rCtx.lineWidth = 1.2;
    rCtx.beginPath();
    rCtx.moveTo(x1, y1);
    rCtx.lineTo(x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len);
    rCtx.stroke();
  }

  // Rain streaks / subtle wet grime patches
  for (let i = 0; i < 45; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 10 + rand() * 28;
    const grad = rCtx.createRadialGradient(x, y, 1, x, y, r);
    grad.addColorStop(0, 'rgba(35,35,35,0.45)');
    grad.addColorStop(1, 'rgba(122,122,122,0)');
    rCtx.fillStyle = grad;
    rCtx.fillRect(x - r, y - r, r * 2, r * 2);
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

function createTankTreadCanvases(): {
  colorCanvas: HTMLCanvasElement;
  bumpCanvas: HTMLCanvasElement;
} {
  const w = 256;
  const h = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = w;
  cCanvas.height = h;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = w;
  bCanvas.height = h;
  const bCtx = bCanvas.getContext('2d')!;

  cCtx.fillStyle = '#111419';
  cCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#202020';
  bCtx.fillRect(0, 0, w, h);

  const linkCount = 16;
  const linkH = h / linkCount;

  for (let i = 0; i < linkCount; i++) {
    const y = i * linkH;

    // Articulated dual-pad heavy steel track shoe
    cCtx.fillStyle = '#232832';
    cCtx.fillRect(10, y + 3, w - 20, linkH - 6);

    // Central twin rubber/steel grouser pads with bright worn top edges
    cCtx.fillStyle = '#323946';
    cCtx.fillRect(22, y + 6, w * 0.36, linkH - 12);
    cCtx.fillRect(w * 0.64 - 22, y + 6, w * 0.36, linkH - 12);

    // Metallic scraped edge ridge
    cCtx.fillStyle = '#626E80';
    cCtx.fillRect(18, y + 5, w - 36, 3);
    cCtx.fillRect(18, y + linkH - 8, w - 36, 2);

    // Center guide horn gap
    cCtx.fillStyle = '#0A0D12';
    cCtx.fillRect(w * 0.45, y, w * 0.1, linkH);

    // Track pin end connectors
    cCtx.fillStyle = '#4B5565';
    cCtx.fillRect(2, y + linkH * 0.3, 12, linkH * 0.4);
    cCtx.fillRect(w - 14, y + linkH * 0.3, 12, linkH * 0.4);

    // Matching high-relief bump map for crisp grazing-angle track depth
    bCtx.fillStyle = '#A8A8A8';
    bCtx.fillRect(10, y + 3, w - 20, linkH - 6);
    bCtx.fillStyle = '#F2F2F2';
    bCtx.fillRect(22, y + 6, w * 0.36, linkH - 12);
    bCtx.fillRect(w * 0.64 - 22, y + 6, w * 0.36, linkH - 12);
    bCtx.fillStyle = '#101010';
    bCtx.fillRect(w * 0.45, y, w * 0.1, linkH);
  }

  return { colorCanvas: cCanvas, bumpCanvas: bCanvas };
}

function createHorizontalFlareTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // Sharp horizontal anamorphic crimson streak
  const streak = ctx.createLinearGradient(0, h / 2, w, h / 2);
  streak.addColorStop(0, 'rgba(255, 24, 58, 0)');
  streak.addColorStop(0.24, 'rgba(255, 30, 66, 0.38)');
  streak.addColorStop(0.45, 'rgba(255, 110, 125, 0.92)');
  streak.addColorStop(0.5, 'rgba(255, 245, 245, 1.0)');
  streak.addColorStop(0.55, 'rgba(255, 110, 125, 0.92)');
  streak.addColorStop(0.76, 'rgba(255, 30, 66, 0.38)');
  streak.addColorStop(1, 'rgba(255, 24, 58, 0)');

  ctx.save();
  ctx.scale(1, 0.24);
  ctx.fillStyle = streak;
  ctx.fillRect(0, (h / 2) / 0.24 - 44, w, 88);
  ctx.restore();

  const core = ctx.createRadialGradient(w / 2, h / 2, 1, w / 2, h / 2, h * 0.46);
  core.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  core.addColorStop(0.32, 'rgba(255, 42, 75, 0.65)');
  core.addColorStop(1, 'rgba(255, 20, 50, 0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    size * 0.14,
    size * 0.5,
    size * 0.5,
    size * 0.5
  );
  grad.addColorStop(0, 'rgba(2, 4, 8, 0.88)');
  grad.addColorStop(0.62, 'rgba(3, 6, 12, 0.56)');
  grad.addColorStop(1, 'rgba(3, 6, 12, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  return new THREE.CanvasTexture(canvas);
}

function createSmokePuffTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    4,
    size * 0.5,
    size * 0.5,
    size * 0.5
  );
  grad.addColorStop(0, 'rgba(220, 228, 240, 0.65)');
  grad.addColorStop(0.5, 'rgba(130, 145, 165, 0.3)');
  grad.addColorStop(1, 'rgba(60, 72, 90, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function getSharedVanguardTextures(): VanguardSharedTextures {
  if (cachedVanguardTextures) return cachedVanguardTextures;
  const armor = createWeatheredArmorTextures();
  const tread = createTankTreadCanvases();
  cachedVanguardTextures = {
    armorColor: armor.color,
    armorRoughness: armor.roughness,
    armorBump: armor.bump,
    treadCanvas: tread.colorCanvas,
    treadBumpCanvas: tread.bumpCanvas,
    flareTexture: createHorizontalFlareTexture(),
    shadowTexture: createSoftShadowTexture(),
    smokeTexture: createSmokePuffTexture(),
  };
  return cachedVanguardTextures;
}

// ---------------------------------------------------------------------------
// Custom Procedural Geometries (Brutalist Hull, Track Belt, Faceted Turret)
// ---------------------------------------------------------------------------

/**
 * Builds a closed stadium-loop track belt BufferGeometry wrapping around the
 * front idler, lower ground contact run, rear drive sprocket, and upper return.
 * UVs run continuously around the loop perimeter so UV-V scrolling animates the treads.
 */
function buildTrackBeltGeometry(width: number): THREE.BufferGeometry {
  // Profile points in YZ plane (Z = forward, Y = up) clockwise around track perimeter
  const profile: Array<[number, number]> = [
    [2.32, 0.04],   // Front bottom contact
    [2.78, 0.44],   // Front lower bevel climb
    [2.92, 0.80],   // Front idler nose
    [2.70, 1.12],   // Front upper return slope
    [2.12, 1.18],   // Upper front shoulder
    [-2.18, 1.18],  // Upper rear shoulder
    [-2.74, 1.06],  // Rear upper drive sprocket
    [-2.92, 0.72],  // Rear drive sprocket nose
    [-2.68, 0.36],  // Rear lower climb
    [-2.24, 0.04],  // Rear bottom contact
  ];

  // Subdivide corners slightly for smoother rounded sprockets & uniform UV spacing
  const loop: Array<[number, number]> = [];
  for (let i = 0; i < profile.length; i++) {
    const p0 = profile[i];
    const p1 = profile[(i + 1) % profile.length];
    const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const steps = Math.max(1, Math.round(segLen / 0.42));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      loop.push([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
    }
  }

  // Compute cumulative perimeter length
  const n = loop.length;
  const dists: number[] = [0];
  let totalLen = 0;
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    totalLen += Math.hypot(b[0] - a[0], b[1] - a[1]);
    dists.push(totalLen);
  }

  const halfW = width * 0.5;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Build thick outer band + inner band (thickness = 0.09)
  const thickness = 0.085;
  const outerPts: Array<[number, number]> = [];
  const innerPts: Array<[number, number]> = [];

  for (let i = 0; i < n; i++) {
    const prev = loop[(i - 1 + n) % n];
    const curr = loop[i];
    const next = loop[(i + 1) % n];
    const dz = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dz, dy) || 1;
    // Outward normal in (Z, Y) for clockwise profile
    let nz = -dy / len;
    let ny = dz / len;
    // Ensure normal points outward away from track center (0, 0.62)
    const toCenterZ = curr[0] - 0;
    const toCenterY = curr[1] - 0.62;
    if (nz * toCenterZ + ny * toCenterY < 0) {
      nz = -nz;
      ny = -ny;
    }
    outerPts.push([curr[0] + nz * (thickness * 0.5), curr[1] + ny * (thickness * 0.5)]);
    innerPts.push([curr[0] - nz * (thickness * 0.5), curr[1] - ny * (thickness * 0.5)]);
  }

  const vRepeat = 4.2;
  for (let i = 0; i <= n; i++) {
    const idx = i % n;
    const v = (dists[i] / totalLen) * vRepeat;
    const [oz, oy] = outerPts[idx];
    const [iz, iy] = innerPts[idx];

    // 4 vertices per ring: outerL, outerR, innerR, innerL
    positions.push(-halfW, oy, oz);
    uvs.push(0, v);

    positions.push(halfW, oy, oz);
    uvs.push(1, v);

    positions.push(halfW, iy, iz);
    uvs.push(1, v);

    positions.push(-halfW, iy, iz);
    uvs.push(0, v);
  }

  for (let i = 0; i < n; i++) {
    const a = i * 4;
    const b = (i + 1) * 4;
    // Outer tread face
    indices.push(a, a + 1, b + 1, a, b + 1, b);
    // Right sidewall
    indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
    // Inner face
    indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
    // Left sidewall
    indices.push(a + 3, a, b, a + 3, b, b + 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the brutalist angled main hull side-profile extruded across the tank's width.
 * Side profile is drawn in (X=Z_forward, Y=Y_up), then rotated so local +Z is forward.
 */
function buildSlopedHullGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-2.95, 0.56);  // Rear belly
  shape.lineTo(2.42, 0.52);   // Front lower belly
  shape.lineTo(3.16, 0.94);   // Lower glacis bevel up to nose beak
  shape.lineTo(3.06, 1.14);   // Upper nose beak lip
  shape.lineTo(0.95, 1.54);   // Long sloped front glacis plate
  shape.lineTo(-2.48, 1.58);  // Flat/slightly raised rear engine deck
  shape.lineTo(-3.10, 1.32);  // Rear deck bevel
  shape.lineTo(-3.16, 0.78);  // Rear transom plate
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 2.36,
    bevelEnabled: true,
    bevelThickness: 0.12,
    bevelSize: 0.08,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -1.18);
  // Rotate so shape's +X becomes +Z (forward) and extrusion Z becomes X (width)
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the heavy angled reactive side-skirt silhouette (covering upper tracks
 * while cutting cleanly upward in the center to expose the 6 road wheels).
 */
function buildSideSkirtGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-2.98, 0.72);
  shape.lineTo(-2.35, 0.44);
  shape.lineTo(2.05, 0.44);
  shape.lineTo(2.68, 0.72);
  shape.lineTo(3.12, 1.06);   // Front fender flare tip
  shape.lineTo(2.78, 1.24);   // Front fender top
  shape.lineTo(1.78, 1.30);
  shape.lineTo(0.88, 1.54);   // Upper angled composite shoulder
  shape.lineTo(-2.64, 1.56);  // Rear deck skirt shoulder
  shape.lineTo(-3.12, 1.26);  // Rear bevel
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.045,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -0.12);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the faceted stealth-armored main turret shell (side profile extruded with bevels).
 */
function buildTurretBodyGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-1.82, 0.04);  // Rear bustle floor
  shape.lineTo(1.25, 0.02);   // Front turret ring base
  shape.lineTo(1.52, 0.28);   // Angled front cheek nose
  shape.lineTo(0.88, 0.72);   // Sloped turret brow
  shape.lineTo(-1.35, 0.76);  // Armored turret roof
  shape.lineTo(-1.92, 0.58);  // Rear bustle top overhang
  shape.lineTo(-1.96, 0.16);  // Rear bustle plate
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 1.94,
    bevelEnabled: true,
    bevelThickness: 0.16,
    bevelSize: 0.11,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -0.97);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Custom GLSL Hexagonal Front Energy Shield ShaderMaterial
// ---------------------------------------------------------------------------

const HEX_SHIELD_VERTEX_SHADER = /* glsl */ `
  varying vec3 vLocalPos;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vLocalPos = position;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const HEX_SHIELD_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uOpacity;
  uniform float uPulse;
  uniform float uFlir;
  uniform vec3 uBaseColor;
  uniform vec3 uEdgeColor;
  uniform vec3 uImpactLocal;
  uniform float uImpactAge;
  uniform float uImpactStrength;
  uniform vec3 uImpactColor;

  varying vec3 vLocalPos;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec2 vUv;

  // Crisp 2D hexagonal grid distance field (0 at cell center, 0.5 at hex border)
  float hexEdgeDistance(vec2 p) {
    vec2 r = vec2(1.0, 1.7320508);
    vec2 h = r * 0.5;
    vec2 a = mod(p, r) - h;
    vec2 b = mod(p - h, r) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    vec2 q = abs(gv);
    return max(dot(q, normalize(vec2(1.0, 1.7320508))), q.x);
  }

  void main() {
    // Soft fade near the bottom rim where the dome anchors into the front glacis armor
    float baseFade = smoothstep(-0.08, 0.24, vLocalPos.y);
    if (baseFade <= 0.005 || uOpacity <= 0.005) discard;

    // View-dependent Fresnel edge glow
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 N = normalize(vWorldNormal);
    float ndotv = abs(dot(N, viewDir));
    float fresnel = pow(1.0 - clamp(ndotv, 0.0, 1.0), 2.1);

    // Spherical-projected hex coordinates so hexagons remain distortion-free over the dome
    vec3 dir = normalize(vLocalPos + vec3(0.0, 0.15, 0.0));
    vec2 hexUv = vec2(atan(dir.x, dir.z) * 4.8, dir.y * 8.2);
    float hd = hexEdgeDistance(hexUv * 2.15);

    // Sharp glowing hexagonal cell outline + soft cell fill
    float hexLine = smoothstep(0.425, 0.488, hd);
    float hexCoreGlow = smoothstep(0.36, 0.495, hd) * 0.35;

    // Subtle vertical/sweeping energy scan wave
    float scanWave = sin(vLocalPos.y * 9.0 - uTime * 3.2) * 0.5 + 0.5;
    float scanBand = pow(scanWave, 5.0) * 0.42;

    // Subtle cellular energy shimmer
    float shimmer = 0.88 + 0.12 * sin(uTime * 4.4 + vLocalPos.x * 5.0 + vLocalPos.z * 4.0);

    // Expanding spherical impact shockwave ripple across the hexagonal lattice
    float distToImpact = length(vLocalPos - uImpactLocal);
    float waveRadius = uImpactAge * 4.6;
    float ringDist = abs(distToImpact - waveRadius);
    float rippleRing = exp(-ringDist * ringDist * 26.0) * uImpactStrength;
    float impactCore = exp(-distToImpact * distToImpact * 5.5) * uImpactStrength * max(0.0, 1.0 - uImpactAge * 2.1);
    float rippleHexBoost = (rippleRing * (0.65 + hexLine * 1.8) + impactCore * 1.45);

    // Compose crimson shield color + hot rim + cyan/white impact shockwave
    vec3 baseCol = mix(uBaseColor, vec3(1.0, 0.62, 0.18), uFlir);
    vec3 rimCol = mix(uEdgeColor, vec3(1.0, 0.96, 0.82), uFlir);

    vec3 col = baseCol * (0.18 + hexCoreGlow * 0.85 + scanBand) * shimmer;
    col += rimCol * (hexLine * 1.25 + fresnel * 1.95 + scanBand * 0.52) * uPulse;
    col += uImpactColor * rippleHexBoost * 2.75;

    // Base rim bright anchor line where dome meets glacis
    float anchorGlow = exp(-pow((vLocalPos.y - 0.10) * 9.5, 2.0)) * 0.55;
    col += rimCol * anchorGlow;

    float alpha = (0.09 + hexLine * 0.48 + fresnel * 0.66 + scanBand * 0.18 + rippleHexBoost * 0.76 + anchorGlow * 0.32);
    alpha *= baseFade * uOpacity;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
  }
`;

// ---------------------------------------------------------------------------
// Pooled VFX Particles (Plasma Projectile, Muzzle Smoke, Shield Sparks)
// ---------------------------------------------------------------------------
interface PlasmaBoltState {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

interface SmokePuff {
  mesh: THREE.Sprite;
  active: boolean;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  active: boolean;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  color: THREE.Color;
}

export class VanguardModel {
  public readonly group: THREE.Group;
  public readonly position = new THREE.Vector3();
  public yaw = 0;

  private readonly scaleFactor: number;
  private readonly chassisRoot: THREE.Group;
  private readonly turretPivot: THREE.Group;
  private readonly barrelPitchPivot: THREE.Group;
  private readonly barrelRecoilGroup: THREE.Group;
  private readonly antennaSegments: THREE.Group[] = [];
  private readonly leftWheels: THREE.Mesh[] = [];
  private readonly rightWheels: THREE.Mesh[] = [];
  private readonly leftTreadTex: THREE.CanvasTexture;
  private readonly rightTreadTex: THREE.CanvasTexture;
  private readonly leftTreadBump: THREE.CanvasTexture;
  private readonly rightTreadBump: THREE.CanvasTexture;

  private readonly shieldMesh: THREE.Mesh;
  private readonly shieldMat: THREE.ShaderMaterial;
  private readonly barrelRailMat: THREE.MeshStandardMaterial;
  private readonly headlightMat: THREE.MeshStandardMaterial;
  private readonly weakCoreMat: THREE.MeshStandardMaterial;
  private readonly armorMat: THREE.MeshStandardMaterial;
  private readonly armorTrimMat: THREE.MeshStandardMaterial;
  private readonly gunmetalMat: THREE.MeshStandardMaterial;

  private readonly flareSprites: THREE.Sprite[] = [];
  private readonly muzzleFlashGroup: THREE.Group;
  private readonly muzzleFlashMat: THREE.MeshBasicMaterial;
  private readonly headlightPoint: THREE.PointLight | null;
  private readonly muzzlePoint: THREE.PointLight | null;
  private readonly weakPointAnchor: THREE.Object3D;
  private readonly muzzleAnchor: THREE.Object3D;

  // Pooled local/world VFX (bolt, smoke, shield sparks, incoming cyan rounds)
  private readonly vfxRoot: THREE.Group;
  private readonly boltMesh: THREE.Mesh;
  private readonly boltState: PlasmaBoltState;
  private readonly incomingRoundMesh: THREE.Mesh;
  private readonly incomingRoundState: PlasmaBoltState;
  private readonly smokePuffs: SmokePuff[] = [];
  private readonly sparks: SparkParticle[] = [];

  // Physics & animation state
  private suspension: SuspensionState = createInitialSuspensionState();
  private linearSpeed = 0;
  private prevLinearSpeed = 0;
  private currentYawRate = 0;
  private turretYaw = 0;
  private barrelPitch = 0.08;
  private simTime = 0;
  private patrolAngle = 0;

  // Firing sequence state (0.35s rail charge -> muzzle flash + bolt + kickback)
  private chargeProgress = 0;
  private isCharging = false;
  private timeSinceFire = 10;
  private fireCooldown = 0;

  // Shield state
  private shieldEnabled = true;
  private shieldIntegrity = 1.0;
  private shieldBroken = false;
  private shieldRechargeTimer = 0;
  private shieldImpactAge = 10;
  private shieldImpactStrength = 0;
  private shieldSimTimer = 0;
  private shieldHitCounter = 0;

  // Hit flash / FLIR state
  private hitFlashTimer = 0;
  private isFlir = false;

  // Disposed resources tracking
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  constructor(options: VanguardModelOptions = {}) {
    this.scaleFactor = options.scale ?? 1.0;
    const enableLights = options.enableLights ?? true;
    this.shieldEnabled = options.shieldInitiallyEnabled ?? true;

    const tex = getSharedVanguardTextures();

    this.group = new THREE.Group();
    this.group.name = 'OBSIDIAN_VANGUARD_TANK';
    this.group.scale.setScalar(this.scaleFactor);

    // VFX root stays un-pitched/un-rolled relative to hull ground frame? No, put projectiles in group parent or group local space
    this.vfxRoot = new THREE.Group();
    this.group.add(this.vfxRoot);

    // Soft feathered ground contact shadow (prevents any floating feel)
    const shadowGeo = new THREE.PlaneGeometry(5.8, 8.2);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: tex.shadowTexture,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    shadowPlane.position.set(0, 0.03, 0);
    this.group.add(shadowPlane);
    this.ownedGeometries.push(shadowGeo);
    this.ownedMaterials.push(shadowMat);

    // Primary chassis suspension pivot
    this.chassisRoot = new THREE.Group();
    this.group.add(this.chassisRoot);

    // -----------------------------------------------------------------------
    // 1. PBR Materials (Brutalist Obsidian Armor, Brushed Gunmetal, Glowing Crimson)
    // -----------------------------------------------------------------------
    this.armorMat = new THREE.MeshStandardMaterial({
      color: 0x454f5e,
      map: tex.armorColor,
      roughnessMap: tex.armorRoughness,
      bumpMap: tex.armorBump,
      bumpScale: 0.052,
      roughness: 0.45,
      metalness: 0.72,
    });

    this.armorTrimMat = new THREE.MeshStandardMaterial({
      color: 0x2c3442,
      roughnessMap: tex.armorRoughness,
      roughness: 0.52,
      metalness: 0.66,
    });

    this.gunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x566274,
      roughness: 0.28,
      metalness: 0.88,
    });

    const wheelRubberMat = new THREE.MeshStandardMaterial({
      color: 0x12151a,
      roughness: 0.82,
      metalness: 0.18,
    });

    const ventDarkMat = new THREE.MeshStandardMaterial({
      color: 0x0a0d12,
      roughness: 0.72,
      metalness: 0.45,
    });

    this.headlightMat = new THREE.MeshStandardMaterial({
      color: 0xff2b4e,
      emissive: 0xff1e42,
      emissiveIntensity: 3.5,
      roughness: 0.15,
      metalness: 0.1,
    });

    this.barrelRailMat = new THREE.MeshStandardMaterial({
      color: 0xff3050,
      emissive: 0xff1e42,
      emissiveIntensity: 2.6,
      roughness: 0.18,
      metalness: 0.25,
    });

    this.weakCoreMat = new THREE.MeshStandardMaterial({
      color: 0xff3b5c,
      emissive: 0xff1e42,
      emissiveIntensity: 3.2,
      roughness: 0.15,
      metalness: 0.2,
    });

    const amberDotMat = new THREE.MeshStandardMaterial({
      color: 0xffb830,
      emissive: 0xff9d1a,
      emissiveIntensity: 2.2,
      roughness: 0.2,
      metalness: 0.2,
    });

    this.ownedMaterials.push(
      this.armorMat,
      this.armorTrimMat,
      this.gunmetalMat,
      wheelRubberMat,
      ventDarkMat,
      this.headlightMat,
      this.barrelRailMat,
      this.weakCoreMat,
      amberDotMat
    );

    // Independent per-track CanvasTextures referencing shared offscreen tread canvas
    const makeTreadPair = () => {
      const col = new THREE.CanvasTexture(tex.treadCanvas);
      col.colorSpace = THREE.SRGBColorSpace;
      col.wrapS = THREE.RepeatWrapping;
      col.wrapT = THREE.RepeatWrapping;
      const bmp = new THREE.CanvasTexture(tex.treadBumpCanvas);
      bmp.wrapS = THREE.RepeatWrapping;
      bmp.wrapT = THREE.RepeatWrapping;
      return { col, bmp };
    };
    const leftTreadPair = makeTreadPair();
    const rightTreadPair = makeTreadPair();
    this.leftTreadTex = leftTreadPair.col;
    this.leftTreadBump = leftTreadPair.bmp;
    this.rightTreadTex = rightTreadPair.col;
    this.rightTreadBump = rightTreadPair.bmp;

    const leftTrackMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e2,
      map: this.leftTreadTex,
      bumpMap: this.leftTreadBump,
      bumpScale: 0.08,
      roughness: 0.58,
      metalness: 0.68,
    });
    const rightTrackMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e2,
      map: this.rightTreadTex,
      bumpMap: this.rightTreadBump,
      bumpScale: 0.08,
      roughness: 0.58,
      metalness: 0.68,
    });
    this.ownedMaterials.push(leftTrackMat, rightTrackMat);

    // -----------------------------------------------------------------------
    // 2. Brutalist Angled Hull + Reactive Side-Skirts + Rear Exhaust Vents
    // -----------------------------------------------------------------------
    const hullGeo = buildSlopedHullGeometry();
    const hullMesh = new THREE.Mesh(hullGeo, this.armorMat);
    hullMesh.castShadow = true;
    hullMesh.receiveShadow = true;
    this.chassisRoot.add(hullMesh);
    this.ownedGeometries.push(hullGeo);

    // Glacis reactive armor brow plate & driver hatch cover
    const glacisHatchGeo = new THREE.BoxGeometry(0.92, 0.12, 0.72);
    const glacisHatch = new THREE.Mesh(glacisHatchGeo, this.armorTrimMat);
    glacisHatch.position.set(0, 1.38, 1.72);
    glacisHatch.rotation.x = 0.19;
    this.chassisRoot.add(glacisHatch);
    this.ownedGeometries.push(glacisHatchGeo);

    // Upper glacis armor seam ribs
    const ribGeo = new THREE.BoxGeometry(0.11, 0.07, 1.85);
    for (const sx of [-0.88, 0.88]) {
      const rib = new THREE.Mesh(ribGeo, this.armorTrimMat);
      rib.position.set(sx, 1.33, 1.92);
      rib.rotation.x = 0.19;
      this.chassisRoot.add(rib);
    }
    this.ownedGeometries.push(ribGeo);

    // Heavy front lower-glacis tow shackles (matching reference U-hooks)
    const shackleGeo = new THREE.TorusGeometry(0.11, 0.032, 8, 14, Math.PI * 1.45);
    for (const sx of [-0.66, 0.66]) {
      const shackle = new THREE.Mesh(shackleGeo, this.gunmetalMat);
      shackle.position.set(sx, 0.68, 2.94);
      shackle.rotation.x = 0.55;
      this.chassisRoot.add(shackle);
    }
    this.ownedGeometries.push(shackleGeo);

    // Front recessed crimson light housing bar + twin glowing crimson light bars
    const lightSlotGeo = new THREE.BoxGeometry(2.12, 0.22, 0.18);
    const lightSlot = new THREE.Mesh(lightSlotGeo, ventDarkMat);
    lightSlot.position.set(0, 0.99, 3.12);
    this.chassisRoot.add(lightSlot);
    this.ownedGeometries.push(lightSlotGeo);

    const lightBarGeo = new THREE.BoxGeometry(0.68, 0.085, 0.1);
    this.ownedGeometries.push(lightBarGeo);

    const flareMat = new THREE.SpriteMaterial({
      map: tex.flareTexture,
      color: 0xff284d,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ownedMaterials.push(flareMat);

    for (const sx of [-0.56, 0.56]) {
      const bar = new THREE.Mesh(lightBarGeo, this.headlightMat);
      bar.position.set(sx, 0.99, 3.19);
      this.chassisRoot.add(bar);

      const flare = new THREE.Sprite(flareMat);
      flare.position.set(sx, 0.99, 3.28);
      flare.scale.set(2.55, 0.42, 1);
      this.chassisRoot.add(flare);
      this.flareSprites.push(flare);
    }

    // Front fender shoulder auxiliary optic pods (matching VANGARD_886b918a.jpg)
    const shoulderPodGeo = new THREE.BoxGeometry(0.36, 0.22, 0.44);
    const podLensGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.06, 10);
    podLensGeo.rotateX(Math.PI / 2);
    this.ownedGeometries.push(shoulderPodGeo, podLensGeo);

    for (const sx of [-1.42, 1.42]) {
      const pod = new THREE.Mesh(shoulderPodGeo, this.armorTrimMat);
      pod.position.set(sx, 1.32, 2.28);
      this.chassisRoot.add(pod);

      const lens = new THREE.Mesh(podLensGeo, amberDotMat);
      lens.position.set(sx - Math.sign(sx) * 0.05, 1.32, 2.51);
      this.chassisRoot.add(lens);
    }

    // Thick Reactive Side-Skirts + ERA blocks + Rear Exhaust Louver Vents
    const skirtGeo = buildSideSkirtGeometry();
    const eraBlockGeo = new THREE.BoxGeometry(0.14, 0.58, 0.72);
    const louverFrameGeo = new THREE.BoxGeometry(0.18, 0.52, 1.12);
    const louverSlatGeo = new THREE.BoxGeometry(0.21, 0.04, 1.04);
    this.ownedGeometries.push(skirtGeo, eraBlockGeo, louverFrameGeo, louverSlatGeo);

    for (const side of [-1, 1]) {
      const skirt = new THREE.Mesh(skirtGeo, this.armorMat);
      skirt.position.set(side * 1.84, 0, 0);
      skirt.castShadow = true;
      skirt.receiveShadow = true;
      this.chassisRoot.add(skirt);

      // 4 sculpted heavy reactive ERA plates along mid-flank
      for (let b = 0; b < 4; b++) {
        const era = new THREE.Mesh(eraBlockGeo, this.armorTrimMat);
        era.position.set(side * 1.98, 0.94, 1.18 - b * 0.8);
        this.chassisRoot.add(era);
      }

      // Rear slatted exhaust louver vent bay
      const louverFrame = new THREE.Mesh(louverFrameGeo, ventDarkMat);
      louverFrame.position.set(side * 1.95, 0.98, -2.18);
      this.chassisRoot.add(louverFrame);

      for (let s = 0; s < 6; s++) {
        const slat = new THREE.Mesh(louverSlatGeo, this.gunmetalMat);
        slat.position.set(side * 1.96, 0.78 + s * 0.08, -2.18);
        this.chassisRoot.add(slat);
      }
    }

    // Rear engine deck cooling grilles + warm crimson rear exhaust glow slits
    const deckGrilleGeo = new THREE.BoxGeometry(1.72, 0.08, 1.08);
    const deckGrille = new THREE.Mesh(deckGrilleGeo, ventDarkMat);
    deckGrille.position.set(0, 1.60, -2.25);
    this.chassisRoot.add(deckGrille);

    const rearExhaustGeo = new THREE.BoxGeometry(0.68, 0.12, 0.1);
    for (const sx of [-0.62, 0.62]) {
      const ex = new THREE.Mesh(rearExhaustGeo, this.headlightMat);
      ex.position.set(sx, 1.06, -3.18);
      this.chassisRoot.add(ex);
    }
    this.ownedGeometries.push(deckGrilleGeo, rearExhaustGeo);

    // -----------------------------------------------------------------------
    // 3. Heavy Armored Dual Tracks + 6 Rotating Road Wheels Per Side + Sprockets
    // -----------------------------------------------------------------------
    const trackBeltGeo = buildTrackBeltGeometry(0.66);
    const wheelRimGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.54, 14);
    wheelRimGeo.rotateZ(Math.PI / 2);
    const wheelHubGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.58, 10);
    wheelHubGeo.rotateZ(Math.PI / 2);
    const wheelSpokeGeo = new THREE.BoxGeometry(0.6, 0.06, 0.44);
    const sprocketGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.52, 12);
    sprocketGeo.rotateZ(Math.PI / 2);
    this.ownedGeometries.push(
      trackBeltGeo,
      wheelRimGeo,
      wheelHubGeo,
      wheelSpokeGeo,
      sprocketGeo
    );

    const leftTrack = new THREE.Mesh(trackBeltGeo, leftTrackMat);
    leftTrack.position.set(1.48, 0, 0);
    this.chassisRoot.add(leftTrack);

    const rightTrack = new THREE.Mesh(trackBeltGeo, rightTrackMat);
    rightTrack.position.set(-1.48, 0, 0);
    this.chassisRoot.add(rightTrack);

    // 6 rotating road wheels per side + front idler & rear drive sprockets
    for (const side of [-1, 1]) {
      const wheelList = side > 0 ? this.leftWheels : this.rightWheels;
      for (let w = 0; w < 6; w++) {
        const wz = -1.95 + w * 0.78;
        const wheel = new THREE.Mesh(wheelRimGeo, wheelRubberMat);
        wheel.position.set(side * 1.48, 0.40, wz);

        const hub = new THREE.Mesh(wheelHubGeo, this.gunmetalMat);
        wheel.add(hub);

        // Cross spoke bar so rotation is unmistakably readable in motion
        const spoke = new THREE.Mesh(wheelSpokeGeo, this.armorMat);
        wheel.add(spoke);

        this.chassisRoot.add(wheel);
        wheelList.push(wheel);
      }

      // Front idler & rear drive sprockets
      const frontIdler = new THREE.Mesh(sprocketGeo, this.gunmetalMat);
      frontIdler.position.set(side * 1.48, 0.74, 2.58);
      this.chassisRoot.add(frontIdler);
      wheelList.push(frontIdler);

      const rearDrive = new THREE.Mesh(sprocketGeo, this.gunmetalMat);
      rearDrive.position.set(side * 1.48, 0.72, -2.56);
      this.chassisRoot.add(rearDrive);
      wheelList.push(rearDrive);
    }

    // -----------------------------------------------------------------------
    // 4. Signature Front Hexagonal Energy Shield Dome (Custom GLSL ShaderMaterial)
    // -----------------------------------------------------------------------
    // Half-dome curved over the front glacis plate (matching VANGARD_886b918a.jpg)
    const shieldGeo = new THREE.SphereGeometry(
      1.74,
      36,
      24,
      0,
      Math.PI * 2,
      0,
      Math.PI * 0.56
    );
    this.ownedGeometries.push(shieldGeo);

    this.shieldMat = new THREE.ShaderMaterial({
      vertexShader: HEX_SHIELD_VERTEX_SHADER,
      fragmentShader: HEX_SHIELD_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: this.shieldEnabled ? 1.0 : 0.0 },
        uPulse: { value: 1.0 },
        uFlir: { value: 0.0 },
        uBaseColor: { value: new THREE.Color(0x9a0b24) },
        uEdgeColor: { value: new THREE.Color(0xff2a4b) },
        uImpactLocal: { value: new THREE.Vector3(0, 0.8, 1.2) },
        uImpactAge: { value: 10.0 },
        uImpactStrength: { value: 0.0 },
        uImpactColor: { value: new THREE.Color(0x66f8ff) },
      },
    });
    this.ownedMaterials.push(this.shieldMat);

    this.shieldMesh = new THREE.Mesh(shieldGeo, this.shieldMat);
    // Seated cleanly over the front glacis so the elevated railgun barrel clears above the dome arc
    this.shieldMesh.position.set(0, 0.78, 1.72);
    this.shieldMesh.scale.set(1.04, 0.69, 0.88);
    this.shieldMesh.renderOrder = 14;
    this.shieldMesh.visible = this.shieldEnabled;
    this.chassisRoot.add(this.shieldMesh);

    // -----------------------------------------------------------------------
    // 5. Independent Rotating Stealth Turret + Optics + Smoke Dischargers + Antenna
    // -----------------------------------------------------------------------
    this.turretPivot = new THREE.Group();
    this.turretPivot.position.set(0, 1.56, -0.32);
    this.chassisRoot.add(this.turretPivot);

    // Turret ring collar
    const ringGeo = new THREE.CylinderGeometry(1.08, 1.16, 0.16, 20);
    const ringMesh = new THREE.Mesh(ringGeo, this.armorTrimMat);
    ringMesh.position.y = 0.04;
    this.turretPivot.add(ringMesh);

    const turretBodyGeo = buildTurretBodyGeometry();
    const turretBody = new THREE.Mesh(turretBodyGeo, this.armorMat);
    turretBody.castShadow = true;
    turretBody.receiveShadow = true;
    this.turretPivot.add(turretBody);

    // Angular armored turret cheek plates
    const cheekGeo = new THREE.BoxGeometry(0.24, 0.48, 1.48);
    for (const sx of [-1.08, 1.08]) {
      const cheek = new THREE.Mesh(cheekGeo, this.armorTrimMat);
      cheek.position.set(sx, 0.36, -0.18);
      cheek.rotation.z = sx * 0.22;
      this.turretPivot.add(cheek);
    }

    // Luminous Weak-Point Thermal Capacitor Core at the rear turret bustle
    const weakHousingGeo = new THREE.BoxGeometry(1.12, 0.34, 0.28);
    const weakHousing = new THREE.Mesh(weakHousingGeo, ventDarkMat);
    weakHousing.position.set(0, 0.44, -1.96);
    this.turretPivot.add(weakHousing);

    const weakCoreGeo = new THREE.BoxGeometry(0.86, 0.18, 0.14);
    const weakCore = new THREE.Mesh(weakCoreGeo, this.weakCoreMat);
    weakCore.position.set(0, 0.44, -2.06);
    this.turretPivot.add(weakCore);

    this.weakPointAnchor = new THREE.Object3D();
    this.weakPointAnchor.position.set(0, 0.44, -2.06);
    this.turretPivot.add(this.weakPointAnchor);

    // Dual Optical Sensor Pods on Turret Roof
    // Right Commander CITV Panoramic Pod
    const citvBaseGeo = new THREE.BoxGeometry(0.42, 0.42, 0.48);
    const citvPod = new THREE.Mesh(citvBaseGeo, this.armorMat);
    citvPod.position.set(-0.52, 0.96, -0.35);
    this.turretPivot.add(citvPod);

    const citvLensGeo = new THREE.BoxGeometry(0.26, 0.22, 0.08);
    const citvLens = new THREE.Mesh(citvLensGeo, ventDarkMat);
    citvLens.position.set(-0.52, 0.97, -0.10);
    this.turretPivot.add(citvLens);

    const citvLedGeo = new THREE.BoxGeometry(0.22, 0.04, 0.09);
    const citvLed = new THREE.Mesh(citvLedGeo, this.headlightMat);
    citvLed.position.set(-0.52, 1.07, -0.09);
    this.turretPivot.add(citvLed);

    // Left Gunner Forward Thermal Sight Pod
    const gunnerPodGeo = new THREE.BoxGeometry(0.32, 0.30, 0.40);
    const gunnerPod = new THREE.Mesh(gunnerPodGeo, this.armorTrimMat);
    gunnerPod.position.set(0.56, 0.88, 0.34);
    this.turretPivot.add(gunnerPod);

    const gunnerRingGeo = new THREE.BoxGeometry(0.20, 0.18, 0.06);
    const gunnerRing = new THREE.Mesh(gunnerRingGeo, this.headlightMat);
    gunnerRing.position.set(0.56, 0.89, 0.54);
    this.turretPivot.add(gunnerRing);

    const gunnerEyeGeo = new THREE.BoxGeometry(0.13, 0.11, 0.07);
    const gunnerEye = new THREE.Mesh(gunnerEyeGeo, ventDarkMat);
    gunnerEye.position.set(0.56, 0.89, 0.55);
    this.turretPivot.add(gunnerEye);

    // Side Smoke-Grenade Dischargers (3 angled tubes per turret cheek)
    const smokeRackGeo = new THREE.BoxGeometry(0.18, 0.24, 0.52);
    const smokeTubeGeo = new THREE.CylinderGeometry(0.055, 0.06, 0.42, 8);
    smokeTubeGeo.rotateX(Math.PI / 2);

    for (const side of [-1, 1]) {
      const rack = new THREE.Mesh(smokeRackGeo, this.armorTrimMat);
      rack.position.set(side * 1.18, 0.46, -0.15);
      this.turretPivot.add(rack);

      for (let t = 0; t < 3; t++) {
        const tube = new THREE.Mesh(smokeTubeGeo, this.gunmetalMat);
        tube.position.set(
          side * (1.28 + t * 0.03),
          0.42 + t * 0.085,
          -0.05 - t * 0.12
        );
        tube.rotation.x = -0.42;
        tube.rotation.y = side * 0.24;
        this.turretPivot.add(tube);
      }
    }

    // Flexing Tactical Whip Antenna (3 chained flex segments on rear turret bustle)
    const antSegGeo = new THREE.CylinderGeometry(0.012, 0.022, 0.55, 6);
    antSegGeo.translate(0, 0.275, 0);
    let antParent: THREE.Object3D = this.turretPivot;
    for (let s = 0; s < 3; s++) {
      const segGroup = new THREE.Group();
      if (s === 0) {
        segGroup.position.set(0.74, 0.78, -1.55);
      } else {
        segGroup.position.set(0, 0.54, 0);
      }
      const segMesh = new THREE.Mesh(antSegGeo, this.gunmetalMat);
      segMesh.scale.set(1 - s * 0.22, 1, 1 - s * 0.22);
      segGroup.add(segMesh);
      antParent.add(segGroup);
      this.antennaSegments.push(segGroup);
      antParent = segGroup;
    }

    this.ownedGeometries.push(
      ringGeo,
      turretBodyGeo,
      cheekGeo,
      weakHousingGeo,
      weakCoreGeo,
      citvBaseGeo,
      citvLensGeo,
      citvLedGeo,
      gunnerPodGeo,
      gunnerRingGeo,
      gunnerEyeGeo,
      smokeRackGeo,
      smokeTubeGeo,
      antSegGeo
    );

    // -----------------------------------------------------------------------
    // 6. Heavy Plasma / Railgun Main Barrel + Recessed Crimson Energy Rails
    // -----------------------------------------------------------------------
    this.barrelPitchPivot = new THREE.Group();
    this.barrelPitchPivot.position.set(0, 0.42, 1.24);
    this.turretPivot.add(this.barrelPitchPivot);

    // Heavy armored mantlet housing
    const mantletGeo = new THREE.BoxGeometry(0.86, 0.58, 0.72);
    const mantlet = new THREE.Mesh(mantletGeo, this.armorTrimMat);
    mantlet.position.set(0, 0, 0.16);
    this.barrelPitchPivot.add(mantlet);

    // Recoil sliding barrel assembly (slides cleanly backward along local Z)
    this.barrelRecoilGroup = new THREE.Group();
    this.barrelPitchPivot.add(this.barrelRecoilGroup);

    // Inner core plasma barrel cylinder
    const innerBarrelGeo = new THREE.CylinderGeometry(0.16, 0.19, 3.35, 10);
    innerBarrelGeo.rotateX(Math.PI / 2);
    const innerBarrel = new THREE.Mesh(innerBarrelGeo, ventDarkMat);
    innerBarrel.position.set(0, 0, 1.85);
    this.barrelRecoilGroup.add(innerBarrel);

    // Upper & lower brutalist armored thermal shroud rails
    const shroudTopBotGeo = new THREE.BoxGeometry(0.46, 0.13, 3.18);
    for (const sy of [-0.19, 0.19]) {
      const plate = new THREE.Mesh(shroudTopBotGeo, this.armorMat);
      plate.position.set(0, sy, 1.84);
      plate.castShadow = true;
      this.barrelRecoilGroup.add(plate);
    }

    // Transverse armored clamping collars along the railgun shroud
    const clampGeo = new THREE.BoxGeometry(0.54, 0.52, 0.24);
    for (const cz of [0.68, 1.82, 2.75]) {
      const clamp = new THREE.Mesh(clampGeo, this.armorTrimMat);
      clamp.position.set(0, 0, cz);
      this.barrelRecoilGroup.add(clamp);
    }

    // Recessed glowing crimson plasma accelerator rails visible through side vents!
    const railGlowGeo = new THREE.BoxGeometry(0.05, 0.13, 1.92);
    const railSlotBarGeo = new THREE.BoxGeometry(0.07, 0.03, 1.94);
    for (const sx of [-0.21, 0.21]) {
      const glowRail = new THREE.Mesh(railGlowGeo, this.barrelRailMat);
      glowRail.position.set(sx, 0, 1.72);
      this.barrelRecoilGroup.add(glowRail);

      // Thin metallic protective cooling divider bars over the glowing rail
      const topDiv = new THREE.Mesh(railSlotBarGeo, this.gunmetalMat);
      topDiv.position.set(sx * 1.12, 0.065, 1.72);
      this.barrelRecoilGroup.add(topDiv);

      const botDiv = new THREE.Mesh(railSlotBarGeo, this.gunmetalMat);
      botDiv.position.set(sx * 1.12, -0.065, 1.72);
      this.barrelRecoilGroup.add(botDiv);
    }

    // Brutalist octagonal/chamfered muzzle brake at barrel tip
    const muzzleBodyGeo = new THREE.BoxGeometry(0.56, 0.54, 0.78);
    const muzzleBody = new THREE.Mesh(muzzleBodyGeo, this.armorMat);
    muzzleBody.position.set(0, 0, 3.42);
    this.barrelRecoilGroup.add(muzzleBody);

    const muzzleBoreGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.18, 8);
    muzzleBoreGeo.rotateX(Math.PI / 2);
    const muzzleBore = new THREE.Mesh(muzzleBoreGeo, this.barrelRailMat);
    muzzleBore.position.set(0, 0, 3.76);
    this.barrelRecoilGroup.add(muzzleBore);

    this.muzzleAnchor = new THREE.Object3D();
    this.muzzleAnchor.position.set(0, 0, 3.92);
    this.barrelRecoilGroup.add(this.muzzleAnchor);

    // Muzzle Flash Starburst Geometry (hidden until fire)
    this.muzzleFlashGroup = new THREE.Group();
    this.muzzleFlashGroup.position.set(0, 0, 4.05);
    this.muzzleFlashGroup.visible = false;
    this.barrelRecoilGroup.add(this.muzzleFlashGroup);

    this.muzzleFlashMat = new THREE.MeshBasicMaterial({
      color: 0xff6a3d,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flashConeGeo = new THREE.ConeGeometry(0.45, 2.2, 8);
    flashConeGeo.rotateX(Math.PI / 2);
    const flashCone = new THREE.Mesh(flashConeGeo, this.muzzleFlashMat);
    flashCone.position.z = 0.95;
    this.muzzleFlashGroup.add(flashCone);

    const flashCoreGeo = new THREE.SphereGeometry(0.42, 10, 8);
    const flashCoreMat = new THREE.MeshBasicMaterial({
      color: 0xfff0d6,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flashCore = new THREE.Mesh(flashCoreGeo, flashCoreMat);
    this.muzzleFlashGroup.add(flashCore);

    this.ownedGeometries.push(
      mantletGeo,
      innerBarrelGeo,
      shroudTopBotGeo,
      clampGeo,
      railGlowGeo,
      railSlotBarGeo,
      muzzleBodyGeo,
      muzzleBoreGeo,
      flashConeGeo,
      flashCoreGeo
    );
    this.ownedMaterials.push(this.muzzleFlashMat, flashCoreMat);

    // -----------------------------------------------------------------------
    // 7. Dynamic Crimson Headlight/Shield Glow & Muzzle Flash Point Lights
    // -----------------------------------------------------------------------
    if (enableLights) {
      this.headlightPoint = new THREE.PointLight(0xff1e42, 11, 14, 1.7);
      this.headlightPoint.position.set(0, 1.12, 3.85);
      this.chassisRoot.add(this.headlightPoint);

      this.muzzlePoint = new THREE.PointLight(0xff5226, 0, 22, 1.6);
      this.muzzlePoint.position.set(0, 0, 4.2);
      this.barrelRecoilGroup.add(this.muzzlePoint);
    } else {
      this.headlightPoint = null;
      this.muzzlePoint = null;
    }

    // -----------------------------------------------------------------------
    // 8. Pooled Plasma Projectile, Incoming Cyan Shield-Test Round, Smoke & Sparks
    // -----------------------------------------------------------------------
    const boltGeo = new THREE.CylinderGeometry(0.11, 0.16, 2.1, 8);
    boltGeo.rotateX(Math.PI / 2);
    const boltMat = new THREE.MeshBasicMaterial({
      color: 0xff4238,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.boltMesh = new THREE.Mesh(boltGeo, boltMat);
    this.boltMesh.visible = false;
    this.vfxRoot.add(this.boltMesh);
    this.boltState = {
      active: false,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      age: 0,
      maxAge: 0.75,
    };

    const cyanBoltGeo = new THREE.CylinderGeometry(0.06, 0.08, 1.3, 6);
    cyanBoltGeo.rotateX(Math.PI / 2);
    const cyanBoltMat = new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.incomingRoundMesh = new THREE.Mesh(cyanBoltGeo, cyanBoltMat);
    this.incomingRoundMesh.visible = false;
    this.vfxRoot.add(this.incomingRoundMesh);
    this.incomingRoundState = {
      active: false,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      age: 0,
      maxAge: 0.25,
    };

    this.ownedGeometries.push(boltGeo, cyanBoltGeo);
    this.ownedMaterials.push(boltMat, cyanBoltMat);

    // 10 pooled muzzle smoke sprites
    for (let i = 0; i < 10; i++) {
      const smMat = new THREE.SpriteMaterial({
        map: tex.smokeTexture,
        color: 0xbac7d8,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.ownedMaterials.push(smMat);
      const sp = new THREE.Sprite(smMat);
      sp.visible = false;
      this.vfxRoot.add(sp);
      this.smokePuffs.push({
        mesh: sp,
        active: false,
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1.0,
        startScale: 0.65,
      });
    }

    // 18 pooled impact spark shards
    const sparkGeo = new THREE.BoxGeometry(0.06, 0.06, 0.34);
    this.ownedGeometries.push(sparkGeo);
    for (let i = 0; i < 18; i++) {
      const spMat = new THREE.MeshBasicMaterial({
        color: 0x66f8ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.ownedMaterials.push(spMat);
      const m = new THREE.Mesh(sparkGeo, spMat);
      m.visible = false;
      this.vfxRoot.add(m);
      this.sparks.push({
        mesh: m,
        active: false,
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.45,
        color: new THREE.Color(0x66f8ff),
      });
    }

    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;
  }

  // -------------------------------------------------------------------------
  // Public Control API
  // -------------------------------------------------------------------------

  public setShieldEnabled(enabled: boolean): void {
    this.shieldEnabled = enabled;
    if (enabled && this.shieldBroken) {
      this.shieldBroken = false;
      this.shieldIntegrity = 1.0;
      this.shieldRechargeTimer = 0;
    }
    this.shieldMesh.visible = enabled && !this.shieldBroken;
  }

  public isShieldActive(): boolean {
    return this.shieldEnabled && !this.shieldBroken && this.shieldIntegrity > 0.05;
  }

  public triggerFireSalvo(): void {
    this.isCharging = true;
    this.chargeProgress = 0.02;
    this.fireCooldown = 0;
  }

  /**
   * Triggers a glowing expanding impact ripple across the front hexagonal shield
   * plus directional spark spray (and optionally degrades shield integrity to demo break/recharge).
   */
  public triggerShieldImpact(
    localImpact?: THREE.Vector3,
    allowBreakCycle = false,
    impactColorHex = 0x55f6ff
  ): void {
    if (!this.shieldEnabled) return;
    if (this.shieldBroken) return;

    const hitPos = localImpact
      ? localImpact.clone()
      : new THREE.Vector3(
          (Math.random() - 0.5) * 1.9,
          0.35 + Math.random() * 0.95,
          0.95 + Math.random() * 0.65
        );

    this.shieldMat.uniforms.uImpactLocal.value.copy(hitPos);
    this.shieldMat.uniforms.uImpactColor.value.setHex(impactColorHex);
    this.shieldImpactAge = 0;
    this.shieldImpactStrength = 1.0;

    // Spawn directional sparks at shield dome surface in chassis-local space
    const sparkOriginX = this.shieldMesh.position.x + hitPos.x * this.shieldMesh.scale.x;
    const sparkOriginY = this.shieldMesh.position.y + hitPos.y * this.shieldMesh.scale.y;
    const sparkOriginZ = this.shieldMesh.position.z + hitPos.z * this.shieldMesh.scale.z;
    this.spawnShieldSparks(sparkOriginX, sparkOriginY, sparkOriginZ, impactColorHex);

    // Subtle heavy-armor impact shudder
    this.suspension.pitchVel -= 0.16;

    if (allowBreakCycle) {
      this.shieldHitCounter++;
      this.shieldIntegrity = Math.max(0, this.shieldIntegrity - 0.24);
      if (this.shieldIntegrity <= 0.05) {
        this.shieldBroken = true;
        this.shieldRechargeTimer = 2.6;
        // Dramatic crimson-cyan burst on shield break
        this.spawnShieldSparks(
          this.shieldMesh.position.x,
          this.shieldMesh.position.y + 0.65,
          this.shieldMesh.position.z + 1.1,
          0xff2a4b
        );
      }
    }
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.14;
    if (this.isShieldActive()) {
      this.triggerShieldImpact(undefined, false, 0x55f6ff);
    }
  }

  public getWeakPointWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.weakPointAnchor.getWorldPosition(target);
  }

  public setFlirMode(flir: boolean): void {
    if (this.isFlir === flir) return;
    this.isFlir = flir;
    this.shieldMat.uniforms.uFlir.value = flir ? 1.0 : 0.0;
    if (flir) {
      this.armorMat.color.setHex(0xffd27a);
      this.armorMat.emissive.setHex(0x8c3a00);
      this.armorMat.emissiveIntensity = 0.85;
      this.armorTrimMat.color.setHex(0xffb84d);
      this.armorTrimMat.emissive.setHex(0x6b2800);
      this.armorTrimMat.emissiveIntensity = 0.65;
      this.barrelRailMat.emissive.setHex(0xffffff);
      this.weakCoreMat.emissive.setHex(0xffffff);
    } else {
      this.armorMat.color.setHex(0x454f5e);
      this.armorMat.emissive.setHex(0x000000);
      this.armorMat.emissiveIntensity = 0;
      this.armorTrimMat.color.setHex(0x2c3442);
      this.armorTrimMat.emissive.setHex(0x000000);
      this.armorTrimMat.emissiveIntensity = 0;
      this.barrelRailMat.emissive.setHex(0xff1e42);
      this.weakCoreMat.emissive.setHex(0xff1e42);
    }
  }

  /**
   * Direct external pose synchronization for Protocole AEGIS combat integration
   * where GameEngine computes street pathfinding & target selection.
   */
  public syncExternalPose(
    dt: number,
    worldX: number,
    worldY: number,
    worldZ: number,
    headingYaw: number,
    linearSpeed: number,
    targetWorldPos?: THREE.Vector3 | null,
    isFiring?: boolean
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const prevYaw = this.yaw;
    this.position.set(worldX, worldY, worldZ);
    this.yaw = headingYaw;
    const yawRate = wrapAngleRad(headingYaw - prevYaw) / safeDt;

    this.prevLinearSpeed = this.linearSpeed;
    this.linearSpeed = linearSpeed;
    this.currentYawRate = yawRate;

    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;

    // Differential track scroll + road wheel spin
    this.updateTracksAndWheels(safeDt, linearSpeed / this.scaleFactor, yawRate);

    // Turret tracks target (ground turret or HQ) in world space
    let desiredTurretYaw = 0;
    let desiredPitch = 0.06;
    if (targetWorldPos) {
      const dx = targetWorldPos.x - worldX;
      const dz = targetWorldPos.z - worldZ;
      const worldAimYaw = Math.atan2(dx, dz);
      desiredTurretYaw = wrapAngleRad(worldAimYaw - this.yaw);
      const horizDist = Math.max(4, Math.hypot(dx, dz));
      desiredPitch = Math.atan2(targetWorldPos.y - (worldY + 2.0 * this.scaleFactor), horizDist);
    }

    const tStep = stepTurretTracking({
      currentYaw: this.turretYaw,
      targetYaw: desiredTurretYaw,
      maxYawSpeed: 1.55,
      currentPitch: this.barrelPitch,
      targetPitch: desiredPitch,
      maxPitchSpeed: 0.9,
      dt: safeDt,
    });
    this.turretYaw = tStep.yaw;
    this.barrelPitch = tStep.pitch;

    if (isFiring && !this.isCharging && this.timeSinceFire > 1.2) {
      this.triggerFireSalvo();
    }

    this.stepCommonSubsystems(safeDt, () => worldY, false);
  }

  /**
   * Main standalone procedural update loop supporting all 5 interactive states:
   * IDLE | ADVANCE | FIRE_SALVO | SHIELD_IMPACT | FOLLOW_CURSOR
   */
  public update(
    dt: number,
    state: VanguardState,
    options: VanguardUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const driveMult = options.driveSpeed ?? 1.0;
    const turretMult = options.turretSpeed ?? 1.0;
    const getGroundHeight: GroundHeightFn = options.getGroundHeight ?? (() => 0);
    const phaseOffset = options.phaseOffset ?? 0;

    if (typeof options.shieldEnabled === 'boolean' && options.shieldEnabled !== this.shieldEnabled) {
      this.setShieldEnabled(options.shieldEnabled);
    }

    this.prevLinearSpeed = this.linearSpeed;
    let targetSpeed = 0;
    let targetYawRate = 0;
    let desiredTurretYaw = this.turretYaw;
    let desiredBarrelPitch = 0.09;

    // -----------------------------------------------------------------------
    // State Machine Motion & Turret Goals
    // -----------------------------------------------------------------------
    if (state === 'IDLE') {
      targetSpeed = 0;
      targetYawRate = 0;
      // Slow radar-like turret scanning sweep
      desiredTurretYaw = Math.sin(this.simTime * 0.55 + phaseOffset) * 0.58;
      desiredBarrelPitch = 0.09 + Math.sin(this.simTime * 0.75 + phaseOffset) * 0.04;
    } else if (state === 'ADVANCE') {
      const patrolRadius = options.patrolRadius ?? 10.5;
      const center = options.patrolCenter;
      const cx = center ? center.x : 0;
      const cz = center ? center.z : 0;
      const cruiseSpeed = 4.2 * driveMult;
      const angularRate = cruiseSpeed / Math.max(4.0, patrolRadius);
      this.patrolAngle += angularRate * safeDt;

      // Figure-oval / wide street circuit so treads, wheels, and suspension shine
      const desiredX = cx + Math.cos(this.patrolAngle + phaseOffset) * patrolRadius;
      const desiredZ = cz + Math.sin(this.patrolAngle + phaseOffset) * (patrolRadius * 0.65);

      const dx = desiredX - this.position.x;
      const dz = desiredZ - this.position.z;
      const dist = Math.hypot(dx, dz);
      const desiredYaw = Math.atan2(dx, dz);
      const yawErr = wrapAngleRad(desiredYaw - this.yaw);

      targetYawRate = THREE.MathUtils.clamp(yawErr * 2.2, -1.1 * driveMult, 1.1 * driveMult);
      targetSpeed = Math.min(cruiseSpeed, dist * 1.4) * Math.max(0.2, Math.cos(yawErr));

      // Turret scans subtly ahead of heading
      desiredTurretYaw = Math.sin(this.simTime * 0.85 + phaseOffset) * 0.35;
      desiredBarrelPitch = 0.08;
    } else if (state === 'FIRE_SALVO') {
      targetSpeed = 0;
      targetYawRate = 0;

      // Lock turret onto target point (or dramatic elevated forward-right combat target)
      if (options.fireTarget) {
        const dx = options.fireTarget.x - this.position.x;
        const dz = options.fireTarget.z - this.position.z;
        desiredTurretYaw = wrapAngleRad(Math.atan2(dx, dz) - this.yaw);
        const horiz = Math.max(5, Math.hypot(dx, dz));
        desiredBarrelPitch = Math.atan2(
          options.fireTarget.y - (this.position.y + 2.0),
          horiz
        );
      } else {
        desiredTurretYaw = Math.sin(this.simTime * 0.35 + phaseOffset) * 0.28;
        desiredBarrelPitch = 0.14;
      }

      // Automatic cyclic plasma railgun salvo
      this.fireCooldown -= safeDt;
      if (!this.isCharging && this.fireCooldown <= 0) {
        this.isCharging = true;
        this.chargeProgress = 0;
        this.fireCooldown = 2.25;
      }
    } else if (state === 'SHIELD_IMPACT') {
      targetSpeed = 0;
      targetYawRate = 0;
      desiredTurretYaw = Math.sin(this.simTime * 0.65 + phaseOffset) * 0.22;
      desiredBarrelPitch = 0.12;

      // Periodically fire incoming cyan rounds at the front hexagonal shield
      this.shieldSimTimer -= safeDt;
      if (this.shieldSimTimer <= 0 && !this.shieldBroken && this.shieldEnabled) {
        this.shieldSimTimer = 0.72 + (Math.abs(Math.sin(this.simTime * 3.1 + phaseOffset)) * 0.32);
        this.launchIncomingCyanRound();
      }
    } else if (state === 'FOLLOW_CURSOR') {
      const target = options.cursorTarget;
      if (target) {
        const dx = target.x - this.position.x;
        const dz = target.z - this.position.z;
        const dist = Math.hypot(dx, dz);
        const worldAngle = Math.atan2(dx, dz);
        const yawErr = wrapAngleRad(worldAngle - this.yaw);

        // Turret tracks cursor independently & smoothly
        desiredTurretYaw = yawErr;
        desiredBarrelPitch = THREE.MathUtils.clamp(
          Math.atan2(target.y - (this.position.y + 1.85), Math.max(4, dist)),
          -0.1,
          0.26
        );

        if (dist > 3.6) {
          // Neutral-steer pivot when angle error is sharp, then heavy drive forward
          targetYawRate = THREE.MathUtils.clamp(yawErr * 2.4, -1.35 * driveMult, 1.35 * driveMult);
          const forwardFactor = Math.max(0, 1 - Math.abs(yawErr) / 1.15);
          targetSpeed = Math.min(5.2 * driveMult, (dist - 2.8) * 1.15) * forwardFactor;
        } else {
          // Hold ground and pivot slowly toward cursor
          targetSpeed = 0;
          targetYawRate = Math.abs(yawErr) > 0.14
            ? THREE.MathUtils.clamp(yawErr * 1.8, -0.95 * driveMult, 0.95 * driveMult)
            : 0;
        }
      }
    }

    // Smooth heavy inertial speed & turn-rate damping
    const accelLambda = targetSpeed >= this.linearSpeed ? 2.6 : 4.2; // crisp heavy braking nose-dive
    this.linearSpeed = THREE.MathUtils.damp(this.linearSpeed, targetSpeed, accelLambda, safeDt);
    this.currentYawRate = THREE.MathUtils.damp(this.currentYawRate, targetYawRate, 4.5, safeDt);

    // Advance hull world pose
    this.yaw = wrapAngleRad(this.yaw + this.currentYawRate * safeDt);
    this.position.x += Math.sin(this.yaw) * this.linearSpeed * safeDt;
    this.position.z += Math.cos(this.yaw) * this.linearSpeed * safeDt;

    // 4-Corner Terrain Alignment on sloped streets
    const align = computeFourCornerTerrainAlignment(
      this.position.x,
      this.position.z,
      this.yaw,
      1.55 * this.scaleFactor,
      2.55 * this.scaleFactor,
      getGroundHeight
    );
    this.position.y = align.centerY;

    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;

    // Differential track scroll + road wheel spin
    this.updateTracksAndWheels(safeDt, this.linearSpeed, this.currentYawRate);

    // Independent heavy turret tracking
    const tStep = stepTurretTracking({
      currentYaw: this.turretYaw,
      targetYaw: desiredTurretYaw,
      maxYawSpeed: 1.45 * turretMult,
      currentPitch: this.barrelPitch,
      targetPitch: desiredBarrelPitch,
      maxPitchSpeed: 0.9 * turretMult,
      dt: safeDt,
    });
    this.turretYaw = tStep.yaw;
    this.barrelPitch = tStep.pitch;

    // Step suspension, weapon charge/recoil, shield shader, antenna flex & VFX
    this.stepCommonSubsystems(safeDt, getGroundHeight, true, align.pitch, align.roll);
  }

  private updateTracksAndWheels(dt: number, linearSpeed: number, yawRate: number): void {
    const tracks = computeDifferentialTracks(linearSpeed, yawRate, 2.96, 0.34);

    // Scroll track tread textures (UV offset synchronized directly to differential velocity)
    this.leftTreadTex.offset.y -= tracks.leftSpeed * dt * 0.34;
    this.leftTreadBump.offset.y = this.leftTreadTex.offset.y;

    this.rightTreadTex.offset.y -= tracks.rightSpeed * dt * 0.34;
    this.rightTreadBump.offset.y = this.rightTreadTex.offset.y;

    // Rotate 6 road wheels + 2 sprockets per side
    for (let i = 0; i < this.leftWheels.length; i++) {
      this.leftWheels[i].rotation.x += tracks.leftWheelOmega * dt;
    }
    for (let i = 0; i < this.rightWheels.length; i++) {
      this.rightWheels[i].rotation.x += tracks.rightWheelOmega * dt;
    }
  }

  private stepCommonSubsystems(
    dt: number,
    _getGroundHeight: GroundHeightFn,
    allowBreakCycle: boolean,
    terrainPitch = 0,
    terrainRoll = 0
  ): void {
    this.simTime += dt;
    this.timeSinceFire += dt;

    // 1. Firing Charge Sequence (0.35s) -> Muzzle Flash + Projectile + Heavy Recoil
    let recoilImpulse = 0;
    if (this.isCharging) {
      this.chargeProgress += dt / 0.35;
      if (this.chargeProgress >= 1.0) {
        this.isCharging = false;
        this.chargeProgress = 0;
        this.executeCannonShot();
        recoilImpulse = -0.78 * Math.cos(this.turretYaw); // heavy hull kickback along barrel vector
      }
    }

    // 2. Chassis Spring-Damper Suspension
    const linearAccel = (this.linearSpeed - this.prevLinearSpeed) / Math.max(0.001, dt);
    this.suspension = stepChassisSuspension(this.suspension, {
      dt,
      linearAccel,
      turnRate: this.currentYawRate,
      forwardSpeed: this.linearSpeed,
      recoilPitchImpulse: recoilImpulse,
      enginePhase: this.simTime,
      isMoving: Math.abs(this.linearSpeed) > 0.15 || Math.abs(this.currentYawRate) > 0.08,
    });

    this.chassisRoot.position.y = this.suspension.heaveOffset;
    this.chassisRoot.rotation.x = terrainPitch + this.suspension.pitchOffset;
    this.chassisRoot.rotation.z = terrainRoll + this.suspension.rollOffset;

    // 3. Turret Yaw, Barrel Elevation & Physical Barrel Recoil Slide
    this.turretPivot.rotation.y = this.turretYaw;
    // Negative X rotation raises +Z barrel upward
    this.barrelPitchPivot.rotation.x = -this.barrelPitch;

    const recoilNorm = computeBarrelRecoil(this.timeSinceFire);
    this.barrelRecoilGroup.position.z = -recoilNorm * 0.68;

    // Barrel crimson energy rail glow (brightens dramatically during 0.35s charge & right after fire)
    const railIntensity = this.isCharging
      ? 2.4 + this.chargeProgress * 5.6
      : this.timeSinceFire < 0.45
        ? 2.4 + (1 - this.timeSinceFire / 0.45) * 4.2
        : 2.3 + Math.sin(this.simTime * 3.8) * 0.35;
    this.barrelRailMat.emissiveIntensity = railIntensity;

    // Muzzle flash fade (0.18s punchy cinematic flash)
    if (this.timeSinceFire < 0.18) {
      const f = 1 - this.timeSinceFire / 0.18;
      this.muzzleFlashGroup.visible = true;
      const sc = 0.82 + f * 0.72;
      this.muzzleFlashGroup.scale.set(sc, sc, 0.78 + f * 1.25);
      this.muzzleFlashGroup.rotation.z = this.simTime * 35;
      this.muzzleFlashMat.opacity = f * 0.96;
      if (this.muzzlePoint) this.muzzlePoint.intensity = f * 28;
    } else {
      this.muzzleFlashGroup.visible = false;
      if (this.muzzlePoint) this.muzzlePoint.intensity = 0;
    }

    // 4. Flexing Tactical Whip Antenna
    const antFlexX = THREE.MathUtils.clamp(
      -linearAccel * 0.025 + recoilNorm * 0.22 + Math.sin(this.simTime * 4.2) * 0.03,
      -0.35,
      0.35
    );
    const antFlexZ = THREE.MathUtils.clamp(
      this.currentYawRate * 0.12 + Math.cos(this.simTime * 3.3) * 0.025,
      -0.3,
      0.3
    );
    for (let i = 0; i < this.antennaSegments.length; i++) {
      const weight = 0.55 + i * 0.38;
      this.antennaSegments[i].rotation.x = THREE.MathUtils.damp(
        this.antennaSegments[i].rotation.x,
        antFlexX * weight,
        7,
        dt
      );
      this.antennaSegments[i].rotation.z = THREE.MathUtils.damp(
        this.antennaSegments[i].rotation.z,
        antFlexZ * weight,
        7,
        dt
      );
    }

    // 5. Front Crimson Headlight Pulse & Wet-Ground Lighting
    const headlightPulse = 3.35 + Math.sin(this.simTime * 5.2) * 0.32;
    this.headlightMat.emissiveIntensity = headlightPulse;
    if (this.headlightPoint) {
      const shieldBoost = this.isShieldActive() ? 2.5 : 0;
      this.headlightPoint.intensity = 10.5 + shieldBoost + Math.sin(this.simTime * 4.6) * 1.0;
    }

    // 6. Hexagonal Front Shield Shader Uniforms + Break/Recharge Cycle
    if (this.shieldBroken) {
      this.shieldRechargeTimer -= dt;
      if (this.shieldRechargeTimer <= 0) {
        this.shieldBroken = false;
        this.shieldIntegrity = 1.0;
        this.shieldHitCounter = 0;
        this.shieldImpactAge = 0;
        this.shieldImpactStrength = 0.65;
        this.shieldMat.uniforms.uImpactColor.value.setHex(0xff385c);
      }
    }

    const shieldTargetOpacity = this.shieldEnabled && !this.shieldBroken
      ? 0.62 + 0.38 * this.shieldIntegrity
      : 0;
    const currentOpacity = this.shieldMat.uniforms.uOpacity.value as number;
    const nextOpacity = THREE.MathUtils.damp(currentOpacity, shieldTargetOpacity, 9, dt);
    this.shieldMat.uniforms.uOpacity.value = nextOpacity;
    this.shieldMesh.visible = nextOpacity > 0.015;

    this.shieldMat.uniforms.uTime.value = this.simTime;
    this.shieldMat.uniforms.uPulse.value = 0.92 + Math.sin(this.simTime * 3.4) * 0.14;

    if (this.shieldImpactStrength > 0.005) {
      this.shieldImpactAge += dt;
      this.shieldImpactStrength = Math.max(0, 1 - this.shieldImpactAge / 0.85);
      this.shieldMat.uniforms.uImpactAge.value = this.shieldImpactAge;
      this.shieldMat.uniforms.uImpactStrength.value = this.shieldImpactStrength;
    } else {
      this.shieldMat.uniforms.uImpactStrength.value = 0;
    }

    // 7. Hit Flash Decay
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
      if (!this.isFlir) {
        const f = this.hitFlashTimer / 0.14;
        this.armorMat.emissive.setHex(0xff2a4b);
        this.armorMat.emissiveIntensity = f * 1.1;
      }
    } else if (!this.isFlir && this.armorMat.emissiveIntensity > 0) {
      this.armorMat.emissiveIntensity = 0;
    }

    // 8. Step Pooled VFX (Plasma Bolt, Incoming Cyan Round, Smoke, Sparks)
    this.stepVfx(dt, allowBreakCycle);
  }

  private executeCannonShot(): void {
    this.timeSinceFire = 0;

    // Compute muzzle position & forward direction in tank-group local space
    this.group.updateMatrixWorld(true);
    this.muzzleAnchor.getWorldPosition(_vA);
    this.group.worldToLocal(_vA);

    // Barrel forward vector in world space -> transform into group local space
    this.barrelRecoilGroup.getWorldQuaternion(_quatA);
    _vB.set(0, 0, 1).applyQuaternion(_quatA);
    this.group.getWorldQuaternion(_invQuat).invert();
    _vB.applyQuaternion(_invQuat).normalize();

    // Launch high-speed plasma bolt
    this.boltState.active = true;
    this.boltState.age = 0;
    this.boltState.pos.copy(_vA);
    this.boltState.vel.copy(_vB).multiplyScalar(42);
    this.boltMesh.position.copy(_vA);
    _vC.copy(_vA).add(_vB);
    this.boltMesh.lookAt(this.group.localToWorld(_vC));
    this.boltMesh.visible = true;

    // Spawn 6 dissipating muzzle smoke puffs
    let spawned = 0;
    for (let i = 0; i < this.smokePuffs.length && spawned < 6; i++) {
      const puff = this.smokePuffs[i];
      if (puff.active) continue;
      puff.active = true;
      puff.age = 0;
      puff.maxAge = 0.75 + Math.random() * 0.45;
      puff.startScale = 0.55 + Math.random() * 0.35;
      puff.mesh.position.copy(_vA);
      puff.vel
        .copy(_vB)
        .multiplyScalar(2.2 + Math.random() * 2.8)
        .add(
          _vC.set(
            (Math.random() - 0.5) * 2.2,
            0.9 + Math.random() * 1.4,
            (Math.random() - 0.5) * 1.4
          )
        );
      puff.mesh.visible = true;
      puff.mesh.scale.setScalar(puff.startScale);
      (puff.mesh.material as THREE.SpriteMaterial).opacity = 0.62;
      spawned++;
    }
  }

  private launchIncomingCyanRound(): void {
    // Target a random front-facing point on the hexagonal shield dome (chassis local)
    const tx = (Math.random() - 0.5) * 1.65;
    const ty = 1.2 + Math.random() * 0.75;
    const tz = 2.75;

    // Start 14m ahead with slight lateral angle
    const sx = tx + (Math.random() - 0.5) * 4.5;
    const sy = ty + 0.6 + Math.random() * 1.6;
    const sz = tz + 12.5;

    this.incomingRoundState.active = true;
    this.incomingRoundState.age = 0;
    this.incomingRoundState.maxAge = 0.22;
    this.incomingRoundState.pos.set(sx, sy, sz);
    this.incomingRoundState.vel
      .set(tx - sx, ty - sy, tz - sz)
      .divideScalar(this.incomingRoundState.maxAge);

    this.incomingRoundMesh.position.set(sx, sy, sz);
    this.incomingRoundMesh.lookAt(
      this.group.localToWorld(_vC.set(tx, ty, tz))
    );
    this.incomingRoundMesh.visible = true;
  }

  private spawnShieldSparks(x: number, y: number, z: number, colorHex: number): void {
    let spawned = 0;
    for (let i = 0; i < this.sparks.length && spawned < 10; i++) {
      const sp = this.sparks[i];
      if (sp.active) continue;
      sp.active = true;
      sp.age = 0;
      sp.maxAge = 0.28 + Math.random() * 0.26;
      sp.color.setHex(colorHex);
      const mat = sp.mesh.material as THREE.MeshBasicMaterial;
      mat.color.setHex(colorHex);
      mat.opacity = 1.0;

      sp.mesh.position.set(x, y, z);
      sp.vel.set(
        (Math.random() - 0.5) * 7.5,
        1.4 + Math.random() * 5.2,
        2.4 + Math.random() * 5.5
      );
      sp.mesh.visible = true;
      spawned++;
    }
  }

  private stepVfx(dt: number, allowBreakCycle: boolean): void {
    // Outgoing crimson plasma bolt
    if (this.boltState.active) {
      this.boltState.age += dt;
      this.boltState.pos.addScaledVector(this.boltState.vel, dt);
      this.boltMesh.position.copy(this.boltState.pos);
      if (this.boltState.age >= this.boltState.maxAge) {
        this.boltState.active = false;
        this.boltMesh.visible = false;
      }
    }

    // Incoming cyan shield-test round
    if (this.incomingRoundState.active) {
      this.incomingRoundState.age += dt;
      this.incomingRoundState.pos.addScaledVector(this.incomingRoundState.vel, dt);
      this.incomingRoundMesh.position.copy(this.incomingRoundState.pos);
      if (this.incomingRoundState.age >= this.incomingRoundState.maxAge) {
        this.incomingRoundState.active = false;
        this.incomingRoundMesh.visible = false;

        // Convert impact point into shield-mesh local space
        _vA.set(
          (this.incomingRoundState.pos.x - this.shieldMesh.position.x) /
            this.shieldMesh.scale.x,
          (this.incomingRoundState.pos.y - this.shieldMesh.position.y) /
            this.shieldMesh.scale.y,
          (this.incomingRoundState.pos.z - this.shieldMesh.position.z) /
            this.shieldMesh.scale.z
        );
        this.triggerShieldImpact(_vA, allowBreakCycle, 0x4ef6ff);
      }
    }

    // Muzzle smoke puffs
    for (let i = 0; i < this.smokePuffs.length; i++) {
      const p = this.smokePuffs[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      const u = p.age / p.maxAge;
      p.vel.multiplyScalar(Math.exp(-2.4 * dt));
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.scale.setScalar(p.startScale + u * 1.9);
      (p.mesh.material as THREE.SpriteMaterial).opacity = (1 - u) * 0.52;
    }

    // Shield impact spark shards
    for (let i = 0; i < this.sparks.length; i++) {
      const sp = this.sparks[i];
      if (!sp.active) continue;
      sp.age += dt;
      if (sp.age >= sp.maxAge) {
        sp.active = false;
        sp.mesh.visible = false;
        continue;
      }
      const u = sp.age / sp.maxAge;
      sp.vel.y -= 14.0 * dt;
      sp.mesh.position.addScaledVector(sp.vel, dt);
      sp.mesh.lookAt(
        this.group.localToWorld(
          _vC.copy(sp.mesh.position).add(sp.vel)
        )
      );
      (sp.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - u;
    }
  }

  public dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    this.leftTreadTex.dispose();
    this.rightTreadTex.dispose();
    this.leftTreadBump.dispose();
    this.rightTreadBump.dispose();
  }
}
