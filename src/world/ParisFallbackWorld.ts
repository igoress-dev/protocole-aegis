import * as THREE from 'three';
import { APPROACH_CORRIDORS } from '../game/rules';
import type { CityPresetId, GraphicsQuality } from '../game/types';
import {
  type OpticalUniforms,
  patchCityMaterialForOpticalMode,
} from './OpticalShaders';
import {
  createBigBenTower,
  createColosseum,
  createGizaPyramids,
  createStatueOfLiberty,
  createTokyoTower,
} from './WorldLandmarks';

export interface ParisWorldHandles {
  root: THREE.Group;
  eiffelTowerGroup: THREE.Group;
  cityBlocksGroup: THREE.Group;
  buildableMeshes: THREE.Object3D[];
  seineMaterial: THREE.MeshStandardMaterial;
  setCityPreset: (cityId: CityPresetId) => void;
  setGraphicsQuality: (quality: GraphicsQuality) => void;
  setPhotogrammetryActive: (active: boolean) => void;
  update: (time: number, opticalMode: number) => void;
  dispose: () => void;
}

interface FacadePbrSet {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

function createFacadePbrTextures(renderer: THREE.WebGLRenderer): FacadePbrSet {
  const size = 512;
  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctx = albedo.getContext('2d')!;

  const emissive = document.createElement('canvas');
  emissive.width = size;
  emissive.height = size;
  const eCtx = emissive.getContext('2d')!;

  const bump = document.createElement('canvas');
  bump.width = size;
  bump.height = size;
  const bCtx = bump.getContext('2d')!;

  // Warm-cool Haussmann limestone base with vertical rain-weathering gradient
  const wallGrad = ctx.createLinearGradient(0, 0, 0, size);
  wallGrad.addColorStop(0, '#44546b');
  wallGrad.addColorStop(0.55, '#37455b');
  wallGrad.addColorStop(1, '#253042');
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, size, size);

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#888888';
  bCtx.fillRect(0, 0, size, size);

  // Subtle ashlar stone block courses & vertical joints
  ctx.strokeStyle = 'rgba(18, 26, 38, 0.34)';
  ctx.lineWidth = 1;
  bCtx.strokeStyle = '#5a5a5a';
  bCtx.lineWidth = 1.5;
  for (let y = 0; y < size; y += 21) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
    bCtx.beginPath();
    bCtx.moveTo(0, y);
    bCtx.lineTo(size, y);
    bCtx.stroke();
  }

  // Horizontal sculpted stone cornices & entablatures
  const rowH = 84;
  for (let y = 0; y < size; y += rowH) {
    ctx.fillStyle = '#596b85';
    ctx.fillRect(0, y, size, 8);
    ctx.fillStyle = '#202b3c';
    ctx.fillRect(0, y + 8, size, 4);
    bCtx.fillStyle = '#dcdcdc';
    bCtx.fillRect(0, y, size, 7);
    bCtx.fillStyle = '#383838';
    bCtx.fillRect(0, y + 7, size, 4);
  }

  // Multi-story tall French windows with warm interior light gradients, curtains & wrought iron balconies
  for (let row = 0; row < 6; row++) {
    const isGroundFloor = row === 5;
    for (let col = 0; col < 8; col++) {
      const wx = 15 + col * 62;
      const wy = 18 + row * rowH;
      const ww = isGroundFloor ? 40 : 32;
      const wh = isGroundFloor ? 54 : 48;

      // Recessed limestone window surround
      ctx.fillStyle = '#232e40';
      ctx.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
      bCtx.fillStyle = '#262626';
      bCtx.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);

      const litSeed = (row * 19 + col * 37 + row * col * 7) % 13;
      if (isGroundFloor && (col % 2 === 0 || litSeed < 5)) {
        // Warm illuminated Parisian bistro / boutique storefront window
        const shopGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        shopGrad.addColorStop(0, '#ffd48a');
        shopGrad.addColorStop(1, '#c97e38');
        ctx.fillStyle = shopGrad;
        ctx.fillRect(wx, wy, ww, wh);
        eCtx.fillStyle = col % 4 === 0 ? '#7ad8ff' : '#ffbf66';
        eCtx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
      } else if (litSeed === 0 || litSeed === 3 || litSeed === 8) {
        // Warm interior apartment lamp glow
        const aptGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        aptGrad.addColorStop(0, '#fce0a2');
        aptGrad.addColorStop(0.65, '#d69d52');
        aptGrad.addColorStop(1, '#6c4d2d');
        ctx.fillStyle = aptGrad;
        ctx.fillRect(wx, wy, ww, wh);
        eCtx.fillStyle = '#e5a958';
        eCtx.fillRect(wx + 2, wy + 3, ww - 4, wh - 8);
      } else if (litSeed === 5 || litSeed === 10) {
        // Cool television / office cyan glow
        const offGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        offGrad.addColorStop(0, '#78bce8');
        offGrad.addColorStop(1, '#294e72');
        ctx.fillStyle = offGrad;
        ctx.fillRect(wx, wy, ww, wh);
        eCtx.fillStyle = '#4ba8d8';
        eCtx.fillRect(wx + 2, wy + 4, ww - 4, wh - 10);
      } else {
        // Dark night glass catching faint sky reflection
        const darkGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        darkGrad.addColorStop(0, '#1c2a3f');
        darkGrad.addColorStop(1, '#0d1522');
        ctx.fillStyle = darkGrad;
        ctx.fillRect(wx, wy, ww, wh);
      }

      // Window muntin cross-bars
      ctx.fillStyle = '#182230';
      ctx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
      ctx.fillRect(wx, wy + wh * 0.48, ww, 2);
      eCtx.fillStyle = '#000000';
      eCtx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
      eCtx.fillRect(wx, wy + wh * 0.48, ww, 2);

      // Wrought iron balcony balustrade on upper floors
      if (!isGroundFloor) {
        ctx.fillStyle = '#141c28';
        ctx.fillRect(wx - 4, wy + wh - 14, ww + 8, 4);
        ctx.fillRect(wx - 4, wy + wh - 3, ww + 8, 3);
        for (let bx = wx - 2; bx <= wx + ww + 2; bx += 6) {
          ctx.fillRect(bx, wy + wh - 14, 2, 13);
        }
        eCtx.fillStyle = '#000000';
        eCtx.fillRect(wx - 4, wy + wh - 14, ww + 8, 14);
      }
    }
  }

  const maxAniso = Math.min(12, renderer.capabilities.getMaxAnisotropy());
  const finalize = (c: HTMLCanvasElement, isSrgb: boolean) => {
    const tex = new THREE.CanvasTexture(c);
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = maxAniso;
    return tex;
  };

  return {
    map: finalize(albedo, true),
    emissiveMap: finalize(emissive, true),
    bumpMap: finalize(bump, false),
  };
}

interface WetAsphaltPbrSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function createAsphaltPbrTextures(renderer: THREE.WebGLRenderer): WetAsphaltPbrSet {
  const size = 512;
  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctx = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const rCtx = rough.getContext('2d')!;

  ctx.fillStyle = '#151e2c';
  ctx.fillRect(0, 0, size, size);

  // Base damp asphalt roughness (~0.62)
  rCtx.fillStyle = '#a4a4a4';
  rCtx.fillRect(0, 0, size, size);

  // Fine stone aggregate micro-grain
  for (let i = 0; i < 6000; i++) {
    const x = (i * 113 + (i % 7) * 19) % size;
    const y = (i * 227 + (i % 11) * 13) % size;
    const light = i % 3 === 0;
    ctx.fillStyle = light ? 'rgba(180,205,235,0.035)' : 'rgba(4,8,14,0.12)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Glossy wet rain puddles (low roughness -> sharp night specular reflections!)
  for (let p = 0; p < 14; p++) {
    const px = ((p * 97 + 43) % (size - 80)) + 40;
    const py = ((p * 163 + 61) % (size - 80)) + 40;
    const rx = 28 + ((p * 23) % 44);
    const ry = 20 + ((p * 31) % 34);

    const pGrad = rCtx.createRadialGradient(px, py, 4, px, py, Math.max(rx, ry));
    pGrad.addColorStop(0, 'rgba(30, 30, 30, 0.92)');
    pGrad.addColorStop(0.65, 'rgba(55, 55, 55, 0.7)');
    pGrad.addColorStop(1, 'rgba(164, 164, 164, 0)');
    rCtx.fillStyle = pGrad;
    rCtx.beginPath();
    rCtx.ellipse(px, py, rx, ry, (p * 0.7) % Math.PI, 0, Math.PI * 2);
    rCtx.fill();

    // Slightly darker wet sheen on albedo where puddle pools
    const aGrad = ctx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
    aGrad.addColorStop(0, 'rgba(8, 14, 24, 0.36)');
    aGrad.addColorStop(1, 'rgba(8, 14, 24, 0)');
    ctx.fillStyle = aGrad;
    ctx.beginPath();
    ctx.ellipse(px, py, rx, ry, (p * 0.7) % Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle urban paving & tactical grid lines
  ctx.strokeStyle = 'rgba(115, 165, 220, 0.08)';
  ctx.lineWidth = 1.2;
  for (let p = 0; p < size; p += 64) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  const maxAniso = Math.min(12, renderer.capabilities.getMaxAnisotropy());
  const map = new THREE.CanvasTexture(albedo);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(24, 24);
  map.anisotropy = maxAniso;

  const roughnessMap = new THREE.CanvasTexture(rough);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(24, 24);
  roughnessMap.anisotropy = maxAniso;

  return { map, roughnessMap };
}

function createRoadStripTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#141c28';
  ctx.fillRect(0, 0, w, h);

  // Asphalt wear tracks
  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  ctx.fillRect(22, 0, 26, h);
  ctx.fillRect(80, 0, 26, h);

  // Crisp avenue curbs on left & right edges
  ctx.fillStyle = '#334257';
  ctx.fillRect(0, 0, 6, h);
  ctx.fillRect(w - 6, 0, 6, h);

  // White dashed lane markings & subtle crosswalk bars
  ctx.fillStyle = 'rgba(218, 232, 248, 0.42)';
  for (let y = 10; y < h; y += 44) {
    ctx.fillRect(w * 0.5 - 2, y, 4, 22);
  }
  ctx.fillStyle = 'rgba(205, 222, 240, 0.16)';
  ctx.fillRect(10, 0, 2, h);
  ctx.fillRect(w - 12, 0, 2, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  tex.anisotropy = Math.min(12, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

function createRoofCanvasTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Zinc Parisian standing-seam roof panels
  ctx.fillStyle = '#263347';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#3d506d';
  ctx.lineWidth = 2;
  for (let x = 0; x < 256; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 256);
    ctx.stroke();
  }
  // Subtle zinc weathering patches
  ctx.fillStyle = 'rgba(12, 18, 28, 0.25)';
  ctx.fillRect(26, 26, 204, 204);
  // Skylight glass bays
  ctx.fillStyle = '#18263b';
  ctx.fillRect(58, 56, 42, 26);
  ctx.fillRect(156, 168, 46, 28);
  ctx.strokeStyle = '#5a7294';
  ctx.lineWidth = 2;
  ctx.strokeRect(58, 56, 42, 26);
  ctx.strokeRect(156, 168, 46, 28);
  // Courtyard stone parapet rim
  ctx.strokeStyle = '#1b2434';
  ctx.lineWidth = 10;
  ctx.strokeRect(6, 6, 244, 244);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(12, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

function createEiffelTower(opticalUniforms: OpticalUniforms): THREE.Group {
  const group = new THREE.Group();
  group.name = 'EiffelTowerLandmark';

  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x5c6473,
    roughness: 0.48,
    metalness: 0.72,
  });
  patchCityMaterialForOpticalMode(ironMat, opticalUniforms, false);

  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x7d889c,
    roughness: 0.35,
    metalness: 0.8,
  });
  patchCityMaterialForOpticalMode(trimMat, opticalUniforms, false);

  // 4 concrete stone pedestals at base corners
  const pedGeo = new THREE.BoxGeometry(10, 5, 10);
  const legOffsets: Array<[number, number]> = [
    [-20, -20],
    [20, -20],
    [20, 20],
    [-20, 20],
  ];

  // Curved lower legs using TubeGeometry along QuadraticBezierCurve3
  for (const [lx, lz] of legOffsets) {
    const ped = new THREE.Mesh(pedGeo, trimMat);
    ped.position.set(lx, 2.5, lz);
    group.add(ped);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(lx, 4, lz),
      new THREE.Vector3(lx * 0.72, 34, lz * 0.72),
      new THREE.Vector3(lx * 0.42, 72, lz * 0.42),
      new THREE.Vector3(lx * 0.17, 130, lz * 0.17),
      new THREE.Vector3(lx * 0.05, 198, lz * 0.05),
    ]);
    const legGeo = new THREE.TubeGeometry(curve, 18, 2.3, 6, false);
    const legMesh = new THREE.Mesh(legGeo, ironMat);
    legMesh.castShadow = true;
    group.add(legMesh);

    // Secondary diagonal lattice struts between legs and first deck
    const innerCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(lx * 0.85, 5, lz * 0.85),
      new THREE.Vector3(lx * 0.56, 36, lz * 0.56),
      new THREE.Vector3(lx * 0.32, 72, lz * 0.32),
    ]);
    const innerLeg = new THREE.Mesh(
      new THREE.TubeGeometry(innerCurve, 12, 1.1, 5, false),
      ironMat
    );
    group.add(innerLeg);
  }

  // 4 iconic decorative arches at base
  for (let i = 0; i < 4; i++) {
    const a1 = legOffsets[i];
    const a2 = legOffsets[(i + 1) % 4];
    const midX = (a1[0] + a2[0]) * 0.5;
    const midZ = (a1[1] + a2[1]) * 0.5;
    const archCurve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(a1[0] * 0.88, 12, a1[1] * 0.88),
      new THREE.Vector3(midX * 0.86, 36, midZ * 0.86),
      new THREE.Vector3(a2[0] * 0.88, 12, a2[1] * 0.88)
    );
    const archMesh = new THREE.Mesh(
      new THREE.TubeGeometry(archCurve, 14, 1.25, 6, false),
      trimMat
    );
    group.add(archMesh);
  }

  // 1st Platform Deck (y = 38m)
  const deck1 = new THREE.Mesh(new THREE.BoxGeometry(34, 4.2, 34), trimMat);
  deck1.position.y = 38;
  group.add(deck1);
  const deck1Ring = new THREE.Mesh(
    new THREE.BoxGeometry(36.5, 1.4, 36.5),
    ironMat
  );
  deck1Ring.position.y = 40.6;
  group.add(deck1Ring);

  // 2nd Platform Deck (y = 75m)
  const deck2 = new THREE.Mesh(new THREE.BoxGeometry(20, 3.6, 20), trimMat);
  deck2.position.y = 75;
  group.add(deck2);

  // Cross-bracing rings along upper shaft
  const ringLevels = [56, 95, 118, 145, 170, 192];
  for (const y of ringLevels) {
    const t = Math.max(0.08, 1 - y / 215);
    const w = 16 * t + 3.2;
    const brace = new THREE.Mesh(new THREE.BoxGeometry(w, 1.5, w), ironMat);
    brace.position.y = y;
    group.add(brace);
  }

  // Top observation cupola & spire (y = 198..232)
  const topDeck = new THREE.Mesh(
    new THREE.CylinderGeometry(3.2, 4.4, 8, 8),
    trimMat
  );
  topDeck.position.y = 202;
  group.add(topDeck);

  const spire = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 1.4, 26, 8),
    trimMat
  );
  spire.position.y = 219;
  group.add(spire);

  // Iconic summit beacon
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0x8beeff });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.8, 12, 12), beaconMat);
  beacon.position.y = 232;
  group.add(beacon);

  return group;
}

/**
 * Checks minimum distance from a 2D point to any approach corridor centerline
 * so procedural Paris buildings frame avenues cleanly without blocking enemy paths.
 */
function distanceToCorridors(x: number, z: number): number {
  let minDist = Infinity;
  for (const corridor of APPROACH_CORRIDORS) {
    const pts = corridor.waypoints;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i].x;
      const az = pts[i].z;
      const bx = pts[i + 1].x;
      const bz = pts[i + 1].z;
      const abx = bx - ax;
      const abz = bz - az;
      const lenSq = abx * abx + abz * abz;
      const t = Math.max(
        0,
        Math.min(1, ((x - ax) * abx + (z - az) * abz) / (lenSq || 1))
      );
      const px = ax + abx * t;
      const pz = az + abz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d < minDist) minDist = d;
    }
  }
  return minDist;
}

export function createParisFallbackWorld(
  renderer: THREE.WebGLRenderer,
  opticalUniforms: OpticalUniforms
): ParisWorldHandles {
  const root = new THREE.Group();
  root.name = 'ParisFallbackWorld';

  const cityBlocksGroup = new THREE.Group();
  const buildableMeshes: THREE.Object3D[] = [];
  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  const disposableTexs: THREE.Texture[] = [];

  // 1. Extended Ground Plane with Wet-Asphalt PBR Roughness Map (puddle reflections!)
  const asphaltPbr = createAsphaltPbrTextures(renderer);
  disposableTexs.push(asphaltPbr.map, asphaltPbr.roughnessMap);
  const groundGeo = new THREE.CircleGeometry(720, 48);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: asphaltPbr.map,
    roughnessMap: asphaltPbr.roughnessMap,
    roughness: 0.74,
    metalness: 0.22,
    envMapIntensity: 1.15,
  });
  patchCityMaterialForOpticalMode(groundMat, opticalUniforms, false);
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.position.y = 0;
  groundMesh.receiveShadow = true;
  cityBlocksGroup.add(groundMesh);
  buildableMeshes.push(groundMesh);
  disposableGeos.push(groundGeo);
  disposableMats.push(groundMat);

  // 2. River Seine curving across the NW quadrant (y = -0.35m)
  const seineGeo = new THREE.PlaneGeometry(780, 96, 1, 1);
  seineGeo.rotateX(-Math.PI / 2);
  const seineMaterial = new THREE.MeshStandardMaterial({
    color: 0x0d2138,
    roughness: 0.22,
    metalness: 0.65,
  });
  patchCityMaterialForOpticalMode(seineMaterial, opticalUniforms, false);
  const seineMesh = new THREE.Mesh(seineGeo, seineMaterial);
  seineMesh.position.set(-108, 0.06, -125);
  seineMesh.rotation.y = Math.PI * 0.24;
  cityBlocksGroup.add(seineMesh);
  disposableGeos.push(seineGeo);
  disposableMats.push(seineMaterial);

  // River embankments (Quai Branly & Quai Jacques Chirac — Paris Seine only)
  const parisQuaysGroup = new THREE.Group();
  const quayMat = new THREE.MeshStandardMaterial({
    color: 0x2c394d,
    roughness: 0.85,
    metalness: 0.1,
  });
  patchCityMaterialForOpticalMode(quayMat, opticalUniforms, false);
  const quayGeo = new THREE.BoxGeometry(760, 1.4, 8);
  for (const offset of [-50, 50]) {
    const quay = new THREE.Mesh(quayGeo, quayMat);
    quay.position.set(
      -108 + Math.sin(Math.PI * 0.24) * offset,
      0.7,
      -125 + Math.cos(Math.PI * 0.24) * offset
    );
    quay.rotation.y = Math.PI * 0.24;
    parisQuaysGroup.add(quay);
  }
  disposableGeos.push(quayGeo);
  disposableMats.push(quayMat);

  // Pont d'Iéna spanning the Seine (visual landmark; ground enemies route along dry Left Bank)
  const bridgeGeo = new THREE.BoxGeometry(28, 2.2, 116);
  const bridgeMesh = new THREE.Mesh(bridgeGeo, quayMat);
  bridgeMesh.position.set(-108, 1.1, -114);
  bridgeMesh.rotation.y = Math.PI * 0.24;
  parisQuaysGroup.add(bridgeMesh);
  cityBlocksGroup.add(parisQuaysGroup);
  disposableGeos.push(bridgeGeo);

  // 2b. Upper New York Bay surrounding Liberty Island (dry radius 88m) — shown on 'new-york' preset
  const nyHarborGroup = new THREE.Group();
  nyHarborGroup.visible = false;
  const harborWaterGeo = new THREE.CircleGeometry(720, 48);
  harborWaterGeo.rotateX(-Math.PI / 2);
  const harborWaterMesh = new THREE.Mesh(harborWaterGeo, seineMaterial);
  harborWaterMesh.position.y = 0.08;
  nyHarborGroup.add(harborWaterMesh);
  disposableGeos.push(harborWaterGeo);

  // Dry Liberty Island granite plateau (radius 88m matching waterGeography.ts!)
  const islandGeo = new THREE.CylinderGeometry(87.5, 90.5, 2.4, 32);
  const islandMat = new THREE.MeshStandardMaterial({
    color: 0x263242,
    roughness: 0.82,
    metalness: 0.12,
  });
  patchCityMaterialForOpticalMode(islandMat, opticalUniforms, false);
  const islandMesh = new THREE.Mesh(islandGeo, islandMat);
  islandMesh.position.y = 0.6;
  islandMesh.receiveShadow = true;
  nyHarborGroup.add(islandMesh);
  buildableMeshes.push(islandMesh);
  disposableGeos.push(islandGeo);
  disposableMats.push(islandMat);

  // Liberty Island seawall granite parapet rim
  const seawallGeo = new THREE.TorusGeometry(87.2, 1.4, 8, 48);
  seawallGeo.rotateX(Math.PI / 2);
  const seawallMesh = new THREE.Mesh(seawallGeo, quayMat);
  seawallMesh.position.y = 1.9;
  nyHarborGroup.add(seawallMesh);
  disposableGeos.push(seawallGeo);
  cityBlocksGroup.add(nyHarborGroup);

  // 2c. River Thames Eastern channel along Westminster (x ∈ [64, 245]) — shown on 'london' preset
  const thamesGroup = new THREE.Group();
  thamesGroup.visible = false;
  const thamesGeo = new THREE.PlaneGeometry(182, 780);
  thamesGeo.rotateX(-Math.PI / 2);
  const thamesMesh = new THREE.Mesh(thamesGeo, seineMaterial);
  thamesMesh.position.set(154.5, 0.12, 0);
  thamesGroup.add(thamesMesh);
  disposableGeos.push(thamesGeo);

  const thamesEmbankGeo = new THREE.BoxGeometry(8, 1.8, 760);
  for (const ex of [62, 247]) {
    const emb = new THREE.Mesh(thamesEmbankGeo, quayMat);
    emb.position.set(ex, 0.9, 0);
    thamesGroup.add(emb);
  }
  disposableGeos.push(thamesEmbankGeo);
  cityBlocksGroup.add(thamesGroup);

  // 3. Champ-de-Mars formal gardens & lawns extending SE (+X, +Z)
  const parkMat = new THREE.MeshStandardMaterial({
    color: 0x152c28,
    roughness: 0.92,
    metalness: 0.02,
  });
  patchCityMaterialForOpticalMode(parkMat, opticalUniforms, false);
  const lawnGeo = new THREE.PlaneGeometry(58, 260);
  lawnGeo.rotateX(-Math.PI / 2);
  const lawnMesh = new THREE.Mesh(lawnGeo, parkMat);
  lawnMesh.position.set(112, 0.1, 124);
  lawnMesh.rotation.y = -Math.PI * 0.23;
  cityBlocksGroup.add(lawnMesh);
  disposableGeos.push(lawnGeo);
  disposableMats.push(parkMat);

  // 4. Illuminated Wet-Asphalt Avenue Pavement Strips & Boulevard Streetlights
  const roadStripTex = createRoadStripTexture(renderer);
  disposableTexs.push(roadStripTex);
  const roadMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: roadStripTex,
    roughnessMap: asphaltPbr.roughnessMap,
    roughness: 0.42,
    metalness: 0.28,
    envMapIntensity: 1.35,
  });
  patchCityMaterialForOpticalMode(roadMat, opticalUniforms, false);
  disposableMats.push(roadMat);

  const roadStripsGroup = new THREE.Group();
  const streetLampPositions: Array<{ x: number; z: number }> = [];
  for (const corridor of APPROACH_CORRIDORS) {
    const pts = corridor.waypoints;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      const angle = Math.atan2(dx, dz);
      const segGeo = new THREE.PlaneGeometry(24, len + 12);
      segGeo.rotateX(-Math.PI / 2);
      const seg = new THREE.Mesh(segGeo, roadMat);
      seg.position.set((a.x + b.x) * 0.5, 0.14, (a.z + b.z) * 0.5);
      seg.rotation.y = angle;
      seg.receiveShadow = true;
      roadStripsGroup.add(seg);
      disposableGeos.push(segGeo);

      // Spawn boulevard streetlights flanking both curbs (instanced in 2 draw calls total!)
      const perpX = -dz / len;
      const perpZ = dx / len;
      const steps = Math.max(1, Math.floor(len / 34));
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const px = a.x + dx * t;
        const pz = a.z + dz * t;
        if (Math.hypot(px, pz) < 48) continue;
        streetLampPositions.push({ x: px + perpX * 13.8, z: pz + perpZ * 13.8 });
        streetLampPositions.push({ x: px - perpX * 13.8, z: pz - perpZ * 13.8 });
      }
    }
  }
  cityBlocksGroup.add(roadStripsGroup);

  // Instanced warm Parisian boulevard streetlights (2 draw calls total for ~44 lamps!)
  const lampPostGeo = new THREE.CylinderGeometry(0.24, 0.34, 9.2, 6);
  lampPostGeo.translate(0, 4.6, 0);
  const lampPostMat = new THREE.MeshStandardMaterial({
    color: 0x263242,
    roughness: 0.45,
    metalness: 0.78,
  });
  patchCityMaterialForOpticalMode(lampPostMat, opticalUniforms, false);
  const lampPostInst = new THREE.InstancedMesh(
    lampPostGeo,
    lampPostMat,
    Math.max(1, streetLampPositions.length)
  );

  const lampBulbGeo = new THREE.SphereGeometry(0.95, 8, 8);
  const lampBulbMat = new THREE.MeshBasicMaterial({
    color: 0xffd28a,
  });
  const lampBulbInst = new THREE.InstancedMesh(
    lampBulbGeo,
    lampBulbMat,
    Math.max(1, streetLampPositions.length)
  );

  const lampDummy = new THREE.Object3D();
  streetLampPositions.forEach((pos, idx) => {
    lampDummy.position.set(pos.x, 0, pos.z);
    lampDummy.scale.setScalar(1);
    lampDummy.updateMatrix();
    lampPostInst.setMatrixAt(idx, lampDummy.matrix);

    lampDummy.position.set(pos.x, 9.3, pos.z);
    lampDummy.updateMatrix();
    lampBulbInst.setMatrixAt(idx, lampDummy.matrix);
  });
  lampPostInst.count = streetLampPositions.length;
  lampBulbInst.count = streetLampPositions.length;
  lampPostInst.instanceMatrix.needsUpdate = true;
  lampBulbInst.instanceMatrix.needsUpdate = true;
  lampPostInst.computeBoundingSphere();
  lampBulbInst.computeBoundingSphere();
  roadStripsGroup.add(lampPostInst, lampBulbInst);
  disposableGeos.push(lampPostGeo, lampBulbGeo);
  disposableMats.push(lampPostMat, lampBulbMat);

  // 5. Haussmannian Paris City Blocks (flat buildable rooftops + emissive PBR facades + bump relief)
  const facadePbr = createFacadePbrTextures(renderer);
  const roofTex = createRoofCanvasTexture(renderer);
  disposableTexs.push(facadePbr.map, facadePbr.emissiveMap, facadePbr.bumpMap, roofTex);

  const facadeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: facadePbr.map,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: facadePbr.emissiveMap,
    emissiveIntensity: 0.85,
    bumpMap: facadePbr.bumpMap,
    bumpScale: 0.45,
    roughness: 0.68,
    metalness: 0.14,
  });
  patchCityMaterialForOpticalMode(facadeMat, opticalUniforms, false);

  const roofMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: roofTex,
    roughness: 0.46,
    metalness: 0.38,
    envMapIntensity: 1.15,
  });
  patchCityMaterialForOpticalMode(roofMat, opticalUniforms, false);

  disposableMats.push(facadeMat, roofMat);

  const blockMaterials = [
    facadeMat,
    facadeMat,
    roofMat, // +Y top rooftop
    facadeMat,
    facadeMat,
    facadeMat,
  ];

  // Curated Haussmann Parisian blocks framing Champ-de-Mars, Quai Branly, and Avenue de Suffren
  const blockDefs: Array<{ x: number; z: number; w: number; d: number; h: number; rot: number }> = [
    // South-West (Avenue de Suffren / Quai Branly)
    { x: -112, z: 98, w: 46, d: 34, h: 20, rot: 0.32 },
    { x: -64, z: 122, w: 42, d: 34, h: 19, rot: 0.72 },
    { x: -165, z: 122, w: 48, d: 38, h: 22, rot: 0.32 },
    { x: -18, z: 148, w: 44, d: 36, h: 20, rot: 0.72 },
    { x: 35, z: 175, w: 46, d: 38, h: 21, rot: 0.72 },
    { x: -135, z: 170, w: 54, d: 40, h: 23, rot: 0.45 },
    { x: -72, z: 195, w: 52, d: 42, h: 22, rot: 0.65 },
    // North-East (Avenue de la Bourdonnais / Rue de l'Université)
    { x: 105, z: 32, w: 44, d: 32, h: 20, rot: -0.68 },
    { x: 145, z: 68, w: 48, d: 34, h: 21, rot: -0.68 },
    { x: 178, z: 12, w: 46, d: 36, h: 22, rot: -0.35 },
    { x: 96, z: -84, w: 46, d: 34, h: 20, rot: -0.38 },
    { x: 152, z: -115, w: 52, d: 36, h: 21, rot: -0.38 },
    { x: 42, z: -110, w: 42, d: 32, h: 19, rot: -0.45 },
    { x: 218, z: 62, w: 54, d: 40, h: 23, rot: -0.55 },
    // West flank near Bir-Hakeim
    { x: -150, z: -16, w: 44, d: 32, h: 21, rot: 0.35 },
    { x: -206, z: 18, w: 50, d: 38, h: 22, rot: 0.35 },
    // Trocadéro / Passy across the Seine (NW skyline backdrop)
    { x: -225, z: -145, w: 62, d: 36, h: 24, rot: 0.76 },
    { x: -128, z: -228, w: 66, d: 34, h: 25, rot: 0.76 },
    { x: -42, z: -220, w: 56, d: 38, h: 23, rot: 0.52 },
    { x: -255, z: -65, w: 58, d: 40, h: 22, rot: 0.4 },
    // Outer ring Haussmann horizon density
    { x: 245, z: -155, w: 64, d: 44, h: 23, rot: -0.32 },
    { x: 265, z: 135, w: 60, d: 46, h: 22, rot: -0.62 },
    { x: 115, z: 258, w: 66, d: 44, h: 24, rot: 0.78 },
    { x: -235, z: 185, w: 62, d: 44, h: 23, rot: 0.42 },
  ];

  const rooftopTrimMat = new THREE.MeshStandardMaterial({
    color: 0x3b4d68,
    roughness: 0.45,
    metalness: 0.42,
  });
  patchCityMaterialForOpticalMode(rooftopTrimMat, opticalUniforms, false);
  disposableMats.push(rooftopTrimMat);

  const placedBlockRecords: Array<{
    mesh: THREE.Mesh;
    parapet: THREE.Mesh;
    x: number;
    z: number;
  }> = [];

  for (const b of blockDefs) {
    // Skip any block that accidentally encroaches on a corridor
    if (distanceToCorridors(b.x, b.z) < 26) continue;

    const geo = new THREE.BoxGeometry(b.w, b.h, b.d);
    const mesh = new THREE.Mesh(geo, blockMaterials);
    mesh.position.set(b.x, b.h * 0.5, b.z);
    mesh.rotation.y = b.rot;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    cityBlocksGroup.add(mesh);
    buildableMeshes.push(mesh);
    disposableGeos.push(geo);

    // Subtle mansard parapet rim on rooftop for silhouette craft
    const parapetGeo = new THREE.BoxGeometry(b.w - 3, 1.4, b.d - 3);
    const parapet = new THREE.Mesh(parapetGeo, rooftopTrimMat);
    parapet.position.set(b.x, b.h + 0.7, b.z);
    parapet.rotation.y = b.rot;
    cityBlocksGroup.add(parapet);
    disposableGeos.push(parapetGeo);

    placedBlockRecords.push({ mesh, parapet, x: b.x, z: b.z });
  }

  // 6. Instanced Parisian Boulevard Trees (Champ-de-Mars & Quai Branly)
  const treePositions: Array<[number, number, number]> = [];
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const cx = 42 + t * 140;
    const cz = 46 + t * 155;
    treePositions.push([cx - 32, 0, cz + 26]);
    treePositions.push([cx + 32, 0, cz - 26]);
  }
  const treeGeo = new THREE.ConeGeometry(4.2, 11, 7);
  treeGeo.translate(0, 5.5, 0);
  const treeMat = new THREE.MeshStandardMaterial({
    color: 0x1b3b34,
    roughness: 0.88,
    metalness: 0.05,
  });
  patchCityMaterialForOpticalMode(treeMat, opticalUniforms, false);
  const treeInst = new THREE.InstancedMesh(treeGeo, treeMat, treePositions.length);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  treePositions.forEach(([tx, ty, tz], idx) => {
    dummy.position.set(tx, ty, tz);
    const s = 0.85 + ((idx * 17) % 10) * 0.03;
    dummy.scale.set(s, s * 1.05, s);
    dummy.updateMatrix();
    treeInst.setMatrixAt(idx, dummy.matrix);
    color.setHSL(0.45, 0.38, 0.16 + ((idx * 13) % 7) * 0.015);
    treeInst.setColorAt(idx, color);
  });
  treeInst.instanceMatrix.needsUpdate = true;
  if (treeInst.instanceColor) treeInst.instanceColor.needsUpdate = true;
  treeInst.computeBoundingSphere();
  cityBlocksGroup.add(treeInst);
  disposableGeos.push(treeGeo);
  disposableMats.push(treeMat);

  // 7. Landmark Showcase Registry (Paris Eiffel Tower + 5 Iconic World Monuments)
  const landmarksRoot = new THREE.Group();
  landmarksRoot.name = 'IconicWorldLandmarks';

  const eiffelTowerGroup = createEiffelTower(opticalUniforms);
  const landmarksByCity: Record<CityPresetId, THREE.Group> = {
    paris: eiffelTowerGroup,
    'new-york': createStatueOfLiberty(opticalUniforms),
    london: createBigBenTower(opticalUniforms),
    rome: createColosseum(opticalUniforms),
    tokyo: createTokyoTower(opticalUniforms),
    giza: createGizaPyramids(opticalUniforms),
  };

  for (const [id, group] of Object.entries(landmarksByCity) as Array<
    [CityPresetId, THREE.Group]
  >) {
    group.visible = id === 'paris';
    landmarksRoot.add(group);
  }

  // Track urban decorative elements so desert/harbor cities can adapt cleanly
  const urbanExtras: THREE.Object3D[] = [seineMesh, lawnMesh, treeInst];
  let activeCity: CityPresetId = 'paris';
  let photogrammetryActive = false;

  const applyCityEnvironment = (cityId: CityPresetId) => {
    activeCity = cityId;
    for (const [id, group] of Object.entries(landmarksByCity) as Array<
      [CityPresetId, THREE.Group]
    >) {
      group.visible = !photogrammetryActive && id === cityId;
    }

    // Reset water/block layouts cleanly before applying city preset
    seineMesh.visible = false;
    parisQuaysGroup.visible = false;
    nyHarborGroup.visible = false;
    thamesGroup.visible = false;
    roadStripsGroup.visible = true;
    for (const rec of placedBlockRecords) {
      rec.mesh.visible = true;
      rec.parapet.visible = true;
    }

    // Subtle ground & water mood per city while preserving turret buildability & water accuracy
    const isUltra = graphicsQuality === 'ultra';
    lampPostInst.visible = isUltra && cityId !== 'giza';
    lampBulbInst.visible = isUltra && cityId !== 'giza';
    if (cityId === 'giza') {
      groundMat.color.setHex(0xd4b684);
      roadMat.color.setHex(0xd6be94);
      lawnMesh.visible = false;
      treeInst.visible = false;
    } else if (cityId === 'new-york') {
      groundMat.color.setHex(0x0b2a46);
      roadMat.color.setHex(0xffffff);
      seineMaterial.color.setHex(0x0b2a46);
      nyHarborGroup.visible = true;
      roadStripsGroup.visible = false;
      lawnMesh.visible = false;
      treeInst.visible = false;
      // Liberty Island is an open island surrounded by Upper New York Bay — hide mainland Paris blocks
      for (const rec of placedBlockRecords) {
        rec.mesh.visible = false;
        rec.parapet.visible = false;
      }
    } else if (cityId === 'rome') {
      groundMat.color.setHex(0xd8cbb0);
      roadMat.color.setHex(0xebe0cc);
      lawnMesh.visible = true;
      treeInst.visible = true;
    } else if (cityId === 'tokyo') {
      groundMat.color.setHex(0xb8cbe0);
      roadMat.color.setHex(0xdbe8ff);
      seineMaterial.color.setHex(0x0b1f38);
      lawnMesh.visible = true;
      treeInst.visible = true;
    } else if (cityId === 'london') {
      groundMat.color.setHex(0xc4d0df);
      roadMat.color.setHex(0xe2ecf8);
      seineMaterial.color.setHex(0x0f253c);
      thamesGroup.visible = true;
      lawnMesh.visible = false;
      treeInst.visible = false;
      // Hide blocks that overlap the River Thames channel (x > 42 && x < 265)
      for (const rec of placedBlockRecords) {
        const overlapsThames = rec.x > 42 && rec.x < 265;
        rec.mesh.visible = !overlapsThames;
        rec.parapet.visible = !overlapsThames;
      }
    } else {
      groundMat.color.setHex(0xffffff);
      roadMat.color.setHex(0xffffff);
      seineMaterial.color.setHex(0x0d2138);
      parisQuaysGroup.visible = true;
      for (const obj of urbanExtras) obj.visible = true;
    }
  };

  let graphicsQuality: GraphicsQuality = 'ultra';
  const applyGraphicsQuality = (quality: GraphicsQuality) => {
    graphicsQuality = quality;
    const isUltra = quality === 'ultra';
    groundMat.roughness = isUltra ? 0.72 : 0.88;
    groundMat.envMapIntensity = isUltra ? 1.2 : 0.65;
    roadMat.roughness = isUltra ? 0.36 : 0.66;
    roadMat.envMapIntensity = isUltra ? 1.45 : 0.7;
    facadeMat.bumpScale = isUltra ? 0.52 : 0.18;
    lampPostInst.visible = isUltra && activeCity !== 'giza';
    lampBulbInst.visible = isUltra && activeCity !== 'giza';
  };
  applyGraphicsQuality('ultra');

  root.add(cityBlocksGroup);
  root.add(landmarksRoot);

  return {
    root,
    eiffelTowerGroup,
    cityBlocksGroup,
    buildableMeshes,
    seineMaterial,
    setCityPreset(cityId: CityPresetId) {
      applyCityEnvironment(cityId);
    },
    setGraphicsQuality(quality: GraphicsQuality) {
      applyGraphicsQuality(quality);
    },
    setPhotogrammetryActive(active: boolean) {
      photogrammetryActive = active;
      // Hide procedural city blocks & landmark once real Google Photorealistic 3D Tiles have streamed in
      cityBlocksGroup.visible = !active;
      landmarksRoot.visible = !active;
      for (const [id, group] of Object.entries(landmarksByCity) as Array<
        [CityPresetId, THREE.Group]
      >) {
        group.visible = !active && id === activeCity;
      }
    },
    update(time: number, opticalMode: number) {
      // Subtle moonlit shimmer on river/harbor water + optical-aware window & streetlamp glow
      seineMaterial.roughness =
        opticalMode === 2 ? 0.16 : 0.20 + Math.sin(time * 1.4) * 0.03;
      const nightGlow = graphicsQuality === 'ultra' ? 0.95 : 0.6;
      facadeMat.emissiveIntensity =
        opticalMode === 0 ? nightGlow : opticalMode === 1 ? 0.25 : 0.08;
      lampBulbMat.color.setHex(
        opticalMode === 1 ? 0xffe49c : opticalMode === 2 ? 0x8da0b8 : 0xffd28a
      );
    },
    dispose() {
      disposableGeos.forEach((g) => g.dispose());
      disposableMats.forEach((m) => m.dispose());
      disposableTexs.forEach((t) => t.dispose());
      for (const group of Object.values(landmarksByCity)) {
        group.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.geometry?.dispose();
            const mats = Array.isArray(child.material)
              ? child.material
              : [child.material];
            for (const m of mats) m?.dispose();
          }
        });
      }
    },
  };
}
