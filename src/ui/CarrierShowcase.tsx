import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import {
  CarrierModel,
  type CarrierFlightState,
} from '../entities/CarrierModel';

interface CarrierShowcaseProps {
  onBack: () => void;
}

/**
 * Generates rain-slicked dark concrete helipad textures with wet specular puddles
 * and tactical landing pad markings on an offscreen HTMLCanvas.
 */
function createWetRooftopTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const albedo = document.createElement('canvas');
  albedo.width = size;
  albedo.height = size;
  const ctxA = albedo.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const ctxR = rough.getContext('2d')!;

  // Dark rain-soaked concrete base
  ctxA.fillStyle = '#121720';
  ctxA.fillRect(0, 0, size, size);
  ctxR.fillStyle = '#868686';
  ctxR.fillRect(0, 0, size, size);

  let seed = 8821;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Concrete expansion slabs
  ctxA.strokeStyle = 'rgba(5, 8, 13, 0.78)';
  ctxA.lineWidth = 2;
  for (let i = 0; i <= 8; i++) {
    const p = (i / 8) * size;
    ctxA.beginPath();
    ctxA.moveTo(p, 0);
    ctxA.lineTo(p, size);
    ctxA.stroke();
    ctxA.beginPath();
    ctxA.moveTo(0, p);
    ctxA.lineTo(size, p);
    ctxA.stroke();
  }

  // Wet rain puddles (very low roughness = mirror-like orange/crimson reflections)
  for (let i = 0; i < 48; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rx = 20 + rand() * 64;
    const ry = 16 + rand() * 48;
    const gradR = ctxR.createRadialGradient(x, y, 2, x, y, Math.max(rx, ry));
    gradR.addColorStop(0, 'rgba(14, 14, 14, 0.96)');
    gradR.addColorStop(0.62, 'rgba(38, 38, 38, 0.65)');
    gradR.addColorStop(1, 'rgba(134, 134, 134, 0)');
    ctxR.fillStyle = gradR;
    ctxR.beginPath();
    ctxR.ellipse(x, y, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
    ctxR.fill();

    ctxA.fillStyle = 'rgba(7, 10, 16, 0.4)';
    ctxA.beginPath();
    ctxA.ellipse(x, y, rx * 0.92, ry * 0.92, 0, 0, Math.PI * 2);
    ctxA.fill();
  }

  // Weathered tactical helipad circle & caution markings
  const cx = size / 2;
  const cy = size / 2;
  ctxA.strokeStyle = 'rgba(218, 162, 48, 0.44)';
  ctxA.lineWidth = 7;
  ctxA.beginPath();
  ctxA.arc(cx, cy, 162, 0, Math.PI * 2);
  ctxA.stroke();

  ctxA.strokeStyle = 'rgba(255, 42, 74, 0.38)';
  ctxA.lineWidth = 4;
  ctxA.setLineDash([18, 12]);
  ctxA.beginPath();
  ctxA.arc(cx, cy, 184, 0, Math.PI * 2);
  ctxA.stroke();
  ctxA.setLineDash([]);

  // Center "H" helipad stencil
  ctxA.fillStyle = 'rgba(195, 212, 232, 0.28)';
  ctxA.fillRect(cx - 48, cy - 64, 18, 128);
  ctxA.fillRect(cx + 30, cy - 64, 18, 128);
  ctxA.fillRect(cx - 48, cy - 10, 96, 20);

  const map = new THREE.CanvasTexture(albedo);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const roughnessMap = new THREE.CanvasTexture(rough);
  roughnessMap.anisotropy = 8;
  return { map, roughnessMap };
}

/**
 * Generates a distant night skyscraper facade texture with illuminated office windows.
 */
function createSkyscraperWindowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#070c16';
  ctx.fillRect(0, 0, 128, 256);

  let s = 1733;
  const r = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  for (let row = 4; row < 248; row += 9) {
    for (let col = 6; col < 122; col += 11) {
      const lit = r();
      if (lit > 0.68) {
        const tint = r();
        ctx.fillStyle =
          tint > 0.78
            ? '#74e6ff'
            : tint > 0.42
              ? '#b8d2ee'
              : '#ffba6a';
        ctx.fillRect(col, row, 6, 4);
      } else {
        ctx.fillStyle = '#0f1724';
        ctx.fillRect(col, row, 6, 4);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Generates stylized procedural cyber-noir holographic billboard textures for distant towers
 * (replaces plain solid color blocks with authentic graphic neon signage).
 */
function createCyberBillboardTexture(variant: 'cyan' | 'magenta' | 'crimson'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  const palette =
    variant === 'cyan'
      ? { bg1: '#051a2e', bg2: '#00a8d8', accent: '#7cf5ff', hot: '#ff3880' }
      : variant === 'magenta'
        ? { bg1: '#1d0728', bg2: '#b824d8', accent: '#ff70e4', hot: '#00e5ff' }
        : { bg1: '#240710', bg2: '#c81636', accent: '#ff5270', hot: '#ffc640' };

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, palette.bg1);
  grad.addColorStop(0.5, palette.bg2);
  grad.addColorStop(1, palette.bg1);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 256);

  // Graphic geometric cyber-emblem & data bars
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 3;
  ctx.strokeRect(10, 12, 108, 232);

  ctx.fillStyle = palette.hot;
  ctx.beginPath();
  ctx.arc(64, 78, 28, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = palette.bg1;
  ctx.beginPath();
  ctx.arc(64, 78, 16, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 6; i++) {
    const w = 26 + ((i * 23) % 66);
    ctx.fillRect(20, 132 + i * 16, w, 7);
  }

  // Subtle horizontal CRT scanlines
  ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
  for (let y = 0; y < 256; y += 4) {
    ctx.fillRect(0, y, 128, 1.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Soft volumetric Fresnel searchlight beam shader (cuts diagonally through rainy night mist).
 */
function createSearchlightBeamMaterial(colorHex: number, opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity },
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
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        float ndotv = abs(dot(normalize(vNormal), normalize(vViewPos)));
        float radialFade = pow(ndotv, 1.9);
        // Smooth fade at top source and bottom spread
        float verticalFade = smoothstep(0.0, 0.55, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
        float alpha = radialFade * verticalFade * uOpacity;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
}

const STATE_LABELS: Record<CarrierFlightState, string> = {
  HOVER_IDLE: 'VOL STATIONNAIRE VTOL',
  CRUISE_PATROL: 'PATROUILLE DE CROISIÈRE',
  DEPLOY_SWARM: 'LARGAGE ESSAIM (8 SKITTERS)',
  ENGINE_DAMAGE: 'AVARIE MOTEUR CRITIQUE',
  FOLLOW_CURSOR: 'SUIVI CURSEUR 3D',
};

export function CarrierShowcase({ onBack }: CarrierShowcaseProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [flightState, setFlightState] = useState<CarrierFlightState>('DEPLOY_SWARM');
  const [rampOverride, setRampOverride] = useState<boolean | null>(null);
  const [flightSpeed, setFlightSpeed] = useState(1.0);
  const [hoverAltitude, setHoverAltitude] = useState(13.5);
  const [fleetStressTest, setFleetStressTest] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const stateRef = useRef({
    flightState,
    rampOverride,
    flightSpeed,
    hoverAltitude,
    fleetStressTest,
    redeployNonce: 0,
  });

  stateRef.current.flightState = flightState;
  stateRef.current.rampOverride = rampOverride;
  stateRef.current.flightSpeed = flightSpeed;
  stateRef.current.hoverAltitude = hoverAltitude;
  stateRef.current.fleetStressTest = fleetStressTest;

  const triggerDeploy = () => {
    setRampOverride(null);
    setFlightState('DEPLOY_SWARM');
    stateRef.current.redeployNonce += 1;
  };

  const toggleRamp = () => {
    setRampOverride((prev) => (prev === true ? false : true));
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    let disposed = false;
    let frameId = 0;

    // 1. Renderer
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = Math.max(container.clientWidth, window.innerWidth, 320);
    const height = Math.max(container.clientHeight, window.innerHeight, 240);
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.dataset.testid = 'carrier-showcase-canvas';
    container.appendChild(renderer.domElement);

    // 2. Cyber-Noir Stormy Night Urban Scene & Custom Dark Reflection Environment
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050912);
    scene.fog = new THREE.FogExp2(0x09111f, 0.0082);

    const envTexture = createCyberNoirEnvironment(renderer, 'night');
    scene.environment = envTexture;

    // 3. Camera & Smooth OrbitControls (dramatic low-angle 3/4 hero framing matching Carrier.jpg)
    const camera = new THREE.PerspectiveCamera(44, width / height, 0.5, 450);
    camera.position.set(-19.8, 6.4, 16.4);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0.3, 8.8, -0.5);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 11;
    controls.maxDistance = 95;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();

    // 4. pmndrs Post-Processing: HDR HalfFloat + MipmapBlur Selective Bloom + Vignette + ACES Filmic
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 0.96,
      bloomThreshold: 0.98,
      bloomRadius: 0.72,
      vignetteDarkness: 0.48,
    });

    // 5. Cinematic Stormy Night Rim Lighting Rig (cool moonlight key + front-left bevel fill + rim + fiery bounce)
    const hemiLight = new THREE.HemisphereLight(0x6da2e6, 0x101622, 1.15);
    scene.add(hemiLight);

    const moonKey = new THREE.DirectionalLight(0xb8dcff, 2.15);
    moonKey.position.set(24, 48, 22);
    if (!isSoftwareGl) {
      moonKey.castShadow = true;
      moonKey.shadow.mapSize.set(1024, 1024);
      moonKey.shadow.camera.near = 5;
      moonKey.shadow.camera.far = 140;
      const d = 34;
      moonKey.shadow.camera.left = -d;
      moonKey.shadow.camera.right = d;
      moonKey.shadow.camera.top = d;
      moonKey.shadow.camera.bottom = -d;
      moonKey.shadow.bias = -0.0005;
    }
    scene.add(moonKey);

    // Cool steel-blue front-left searchlight fill so every beveled stealth panel & louver catches specular glints
    const frontFillLight = new THREE.DirectionalLight(0x88c2ff, 1.75);
    frontFillLight.position.set(-28, 22, 26);
    scene.add(frontFillLight);

    const rimLight = new THREE.DirectionalLight(0x58b8ff, 1.65);
    rimLight.position.set(-34, 26, -24);
    scene.add(rimLight);

    // Subtle fiery rooftop bounce light illuminating the underside of the Carrier & Skitters
    const roofBounceLight = new THREE.PointLight(0xff4c18, 28, 38, 1.6);
    roofBounceLight.position.set(0, 1.6, 2.5);
    scene.add(roofBounceLight);

    // 6. Volumetric Diagonal Overhead Searchlight God-Rays (matching Carrier.jpg!)
    const beamGeo = new THREE.ConeGeometry(16, 86, 24, 1, true);
    const beamMatA = createSearchlightBeamMaterial(0x98caff, 0.14);
    const beamMatB = createSearchlightBeamMaterial(0x7cb8ff, 0.12);

    const searchBeamLeft = new THREE.Mesh(beamGeo, beamMatA);
    searchBeamLeft.position.set(-14, 34, -22);
    searchBeamLeft.rotation.z = -0.34;
    searchBeamLeft.rotation.x = 0.16;
    scene.add(searchBeamLeft);

    const searchBeamRight = new THREE.Mesh(beamGeo, beamMatB);
    searchBeamRight.position.set(18, 36, -24);
    searchBeamRight.rotation.z = 0.36;
    searchBeamRight.rotation.x = 0.18;
    scene.add(searchBeamRight);

    // 7. Rain-Slicked Urban Rooftop Landing Zone (MeshPhysicalMaterial clearcoat wet sheen!)
    const rooftopGroup = new THREE.Group();
    const rooftopMaps = createWetRooftopTextures();
    const padMat = new THREE.MeshPhysicalMaterial({
      color: 0x3b4556,
      map: rooftopMaps.map,
      roughnessMap: rooftopMaps.roughnessMap,
      roughness: 0.36,
      metalness: 0.34,
      clearcoat: 0.52,
      clearcoatRoughness: 0.18,
    });

    const roofDeck = new THREE.Mesh(new THREE.BoxGeometry(58, 4, 58), padMat);
    roofDeck.position.y = -2;
    roofDeck.receiveShadow = true;
    rooftopGroup.add(roofDeck);

    // Parapet walls & industrial perimeter safety railings
    const parapetMat = new THREE.MeshStandardMaterial({
      color: 0x161d29,
      roughness: 0.65,
      metalness: 0.38,
    });
    const parapetSpecs: Array<[number, number, number, number, number]> = [
      [0, 0.75, -28.6, 58, 1.2],
      [0, 0.75, 28.6, 58, 1.2],
      [-28.6, 0.75, 0, 1.2, 56],
      [28.6, 0.75, 0, 1.2, 56],
    ];
    for (const [x, y, z, w, d] of parapetSpecs) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 1.5, d), parapetMat);
      wall.position.set(x, y, z);
      wall.receiveShadow = true;
      rooftopGroup.add(wall);
    }

    // Rooftop perimeter landing lights
    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0xff2a4b,
      emissive: 0xff1638,
      emissiveIntensity: 3.4,
    });
    const cornerOffsets = [
      [-26, -26],
      [26, -26],
      [-26, 26],
      [26, 26],
      [-16, -16],
      [16, -16],
      [-16, 16],
      [16, 16],
    ];
    for (const [bx, bz] of cornerOffsets) {
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.24, 1.2, 8),
        parapetMat
      );
      post.position.set(bx, 0.6, bz);
      rooftopGroup.add(post);

      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.24, 8, 8), beaconMat);
      lamp.position.set(bx, 1.3, bz);
      rooftopGroup.add(lamp);
    }

    // Industrial HVAC Units, Ventilation Ducts & Comms Antenna Masts
    const hvacPositions: Array<[number, number, number, number, number]> = [
      [-22, 1.3, -20, 4.8, 3.4],
      [-22, 1.15, -14, 3.4, 2.8],
      [21, 1.5, -21, 5.4, 3.8],
      [22, 1.2, 19, 4.4, 3.2],
    ];
    for (const [hx, hy, hz, hw, hd] of hvacPositions) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(hw, hy * 2, hd), parapetMat);
      box.position.set(hx, hy, hz);
      rooftopGroup.add(box);

      const mast = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.1, 4.5, 6),
        parapetMat
      );
      mast.position.set(hx + hw * 0.35, hy * 2 + 2.2, hz);
      rooftopGroup.add(mast);
    }
    scene.add(rooftopGroup);

    // 8. Surrounding Misty Night Skyscrapers & Cyber-Noir Graphic Neon Billboards
    const windowTex = createSkyscraperWindowTexture();
    const towerMat = new THREE.MeshStandardMaterial({
      color: 0x162032,
      map: windowTex,
      emissive: 0x355072,
      emissiveMap: windowTex,
      emissiveIntensity: 0.78,
      roughness: 0.52,
      metalness: 0.45,
    });

    const billTexCyan = createCyberBillboardTexture('cyan');
    const billTexMagenta = createCyberBillboardTexture('magenta');
    const billTexCrimson = createCyberBillboardTexture('crimson');
    const billboardMats = [
      new THREE.MeshBasicMaterial({ map: billTexCyan }),
      new THREE.MeshBasicMaterial({ map: billTexMagenta }),
      new THREE.MeshBasicMaterial({ map: billTexCrimson }),
    ];

    const skylineGroup = new THREE.Group();
    let sSeed = 3191;
    const sRand = () => {
      sSeed = (sSeed * 16807) % 2147483647;
      return (sSeed - 1) / 2147483646;
    };
    for (let i = 0; i < 36; i++) {
      const ang = (i / 36) * Math.PI * 2 + (sRand() - 0.5) * 0.12;
      const dist = 62 + sRand() * 92;
      const w = 12 + sRand() * 18;
      const d = 12 + sRand() * 18;
      const h = 48 + sRand() * 108;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), towerMat);
      mesh.position.set(Math.cos(ang) * dist, h * 0.5 - 38, Math.sin(ang) * dist);
      skylineGroup.add(mesh);

      if (i % 3 === 0) {
        const sign = new THREE.Mesh(
          new THREE.PlaneGeometry(w * 0.52, 13 + sRand() * 9),
          billboardMats[i % billboardMats.length]
        );
        sign.position.set(
          mesh.position.x * 0.89,
          6 + sRand() * 18,
          mesh.position.z * 0.89
        );
        sign.lookAt(0, sign.position.y, 0);
        skylineGroup.add(sign);
      }
    }
    scene.add(skylineGroup);

    // 9. Atmospheric Billowing Low-Rooftop Mist Clouds (layered soft radial puffs)
    const mistCanvas = document.createElement('canvas');
    mistCanvas.width = 128;
    mistCanvas.height = 128;
    const mCtx = mistCanvas.getContext('2d')!;
    const mGrad = mCtx.createRadialGradient(64, 64, 6, 64, 64, 60);
    mGrad.addColorStop(0, 'rgba(150, 185, 222, 0.32)');
    mGrad.addColorStop(0.5, 'rgba(90, 124, 164, 0.14)');
    mGrad.addColorStop(1, 'rgba(30, 50, 75, 0)');
    mCtx.fillStyle = mGrad;
    mCtx.fillRect(0, 0, 128, 128);
    const mistTex = new THREE.CanvasTexture(mistCanvas);

    const MIST_COUNT = 26;
    const mistSprites: Array<{
      sprite: THREE.Sprite;
      angle: number;
      radius: number;
      speed: number;
      baseY: number;
    }> = [];
    for (let i = 0; i < MIST_COUNT; i++) {
      const isWarm = i % 3 === 0;
      const mat = new THREE.SpriteMaterial({
        map: mistTex,
        color: isWarm ? 0xff925c : 0x8bb6e2,
        transparent: true,
        opacity: isWarm ? 0.24 : 0.28,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const sprite = new THREE.Sprite(mat);
      const ang = (i / MIST_COUNT) * Math.PI * 2;
      const radius = 8 + (i % 5) * 4.8;
      const scale = 12 + (i % 4) * 4.5;
      sprite.scale.set(scale * 1.45, scale * 0.65, 1);
      const baseY = 1.6 + (i % 3) * 1.35;
      sprite.position.set(Math.cos(ang) * radius, baseY, Math.sin(ang) * radius);
      scene.add(sprite);
      mistSprites.push({
        sprite,
        angle: ang,
        radius,
        speed: 0.14 + (i % 4) * 0.05,
        baseY,
      });
    }

    // 10. Falling Rain Streaks (single draw call LineSegments)
    const RAIN_COUNT = isSoftwareGl ? 360 : 950;
    const rainPositions = new Float32Array(RAIN_COUNT * 6);
    for (let i = 0; i < RAIN_COUNT; i++) {
      const rx = (Math.random() - 0.5) * 84;
      const ry = Math.random() * 48;
      const rz = (Math.random() - 0.5) * 84;
      const idx = i * 6;
      rainPositions[idx] = rx;
      rainPositions[idx + 1] = ry;
      rainPositions[idx + 2] = rz;
      rainPositions[idx + 3] = rx - 0.18;
      rainPositions[idx + 4] = ry - 1.65;
      rainPositions[idx + 5] = rz - 0.08;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0x94c2f2,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const rainLines = new THREE.LineSegments(rainGeo, rainMat);
    scene.add(rainLines);

    // 11. Cursor 3D Target Ring for FOLLOW_CURSOR Mode
    const cursorRing = new THREE.Mesh(
      new THREE.RingGeometry(2.1, 2.55, 32),
      new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.76,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    cursorRing.rotation.x = -Math.PI / 2;
    cursorRing.visible = false;
    scene.add(cursorRing);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    const cursorWorld = new THREE.Vector3(0, 13.5, 0);
    const flightPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -13.5);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    // 12. Pre-allocated Carrier Fleet (1 Lead + 3 Wingmen cleanly framed in Fleet Stress Test x4)
    const fleetOffsets = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-12.5, 3.2, -14.5),
      new THREE.Vector3(12.5, 2.6, -12.5),
      new THREE.Vector3(1, 5.2, -26),
    ];

    const carriers: CarrierModel[] = fleetOffsets.map((offset, idx) => {
      const carrier = new CarrierModel({
        scale: 1.0,
        enablePointLights: idx === 0,
      });
      carrier.position.set(offset.x, 12.0 + offset.y, offset.z);
      carrier.yaw = idx === 0 ? -0.46 : -0.34 + idx * 0.08;
      scene.add(carrier.group);
      scene.add(carrier.skitterWorldGroup);
      if (idx > 0) {
        carrier.group.visible = false;
        carrier.skitterWorldGroup.visible = false;
      }
      return carrier;
    });

    // Open immediately in cinematic DEPLOY_SWARM action
    carriers[0].startDeploySequence();

    let lastDeployNonce = stateRef.current.redeployNonce;
    let lastFleetMode = stateRef.current.fleetStressTest;
    let lastTs = performance.now();
    let totalTime = 0;

    const resizeObserver = new ResizeObserver(() => {
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      postFx?.setSize(w, h);
    });
    resizeObserver.observe(container);

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 65);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 65);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const targetTmp = new THREE.Vector3();

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      totalTime += dt;

      const cfg = stateRef.current;

      // Sync Fleet Stress Test (x4) visibility & gently widen camera framing
      if (cfg.fleetStressTest !== lastFleetMode) {
        lastFleetMode = cfg.fleetStressTest;
        if (cfg.fleetStressTest) {
          camera.position.set(-24.0, 11.2, 26.5);
          controls.target.set(0, 10.5, -8);
        } else {
          camera.position.set(-19.8, 6.4, 16.4);
          controls.target.set(0.3, 8.8, -0.5);
        }
        controls.update();
        for (let i = 1; i < carriers.length; i++) {
          carriers[i].group.visible = cfg.fleetStressTest;
          carriers[i].skitterWorldGroup.visible = cfg.fleetStressTest;
          if (cfg.fleetStressTest) {
            carriers[i].position.set(
              fleetOffsets[i].x,
              cfg.hoverAltitude + fleetOffsets[i].y,
              fleetOffsets[i].z
            );
            carriers[i].clearDroppedSkitters();
            if (cfg.flightState === 'DEPLOY_SWARM') {
              carriers[i].startDeploySequence();
            }
          } else {
            carriers[i].clearDroppedSkitters();
          }
        }
      }

      // Trigger fresh 8-Skitter cascade whenever user clicks DEPLOY 8 SKITTERS
      if (cfg.redeployNonce !== lastDeployNonce) {
        lastDeployNonce = cfg.redeployNonce;
        const activeCount = cfg.fleetStressTest ? carriers.length : 1;
        for (let i = 0; i < activeCount; i++) {
          carriers[i].startDeploySequence();
        }
      }

      // Raycast cursor target for FOLLOW_CURSOR mode
      if (cfg.flightState === 'FOLLOW_CURSOR') {
        flightPlane.constant = -cfg.hoverAltitude;
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(flightPlane, targetTmp)) {
          targetTmp.x = THREE.MathUtils.clamp(targetTmp.x, -26, 26);
          targetTmp.z = THREE.MathUtils.clamp(targetTmp.z, -26, 26);
          cursorWorld.copy(targetTmp);
        }
        cursorRing.visible = true;
        cursorRing.position.set(cursorWorld.x, 0.22, cursorWorld.z);
      } else {
        cursorRing.visible = false;
      }

      // Update active Carrier(s)
      const activeCount = cfg.fleetStressTest ? carriers.length : 1;
      for (let i = 0; i < activeCount; i++) {
        const offset = fleetOffsets[i];
        const followTarget =
          cfg.flightState === 'FOLLOW_CURSOR'
            ? targetTmp.copy(cursorWorld).add(offset)
            : null;
        carriers[i].update(dt, cfg.flightState, {
          flightSpeed: cfg.flightSpeed,
          hoverAltitude: cfg.hoverAltitude + offset.y,
          groundY: 0,
          cursorTarget: followTarget,
          patrolCenter: offset,
          patrolRadius: cfg.fleetStressTest ? 18 : 22,
          patrolPhaseOffset: (i * Math.PI) / 2,
          rampManualOverride: cfg.rampOverride,
        });
      }

      // Gentle billowing mist drift & subtle searchlight sway
      for (const m of mistSprites) {
        m.angle += dt * m.speed;
        const r = m.radius + Math.sin(totalTime * 0.7 + m.angle) * 2.2;
        m.sprite.position.set(
          Math.cos(m.angle) * r,
          m.baseY + Math.sin(totalTime * 1.1 + m.angle * 2) * 0.45,
          Math.sin(m.angle) * r
        );
      }
      searchBeamLeft.rotation.z = -0.34 + Math.sin(totalTime * 0.22) * 0.04;
      searchBeamRight.rotation.z = 0.36 + Math.cos(totalTime * 0.19) * 0.04;

      // Animate falling rain streaks
      const posAttr = rainGeo.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const fallStep = 36 * dt;
      for (let i = 0; i < RAIN_COUNT; i++) {
        const idx = i * 6;
        arr[idx + 1] -= fallStep;
        arr[idx + 4] -= fallStep;
        arr[idx] -= 2.2 * dt;
        arr[idx + 3] -= 2.2 * dt;
        if (arr[idx + 1] < 0) {
          const rx = (Math.random() - 0.5) * 84;
          const ry = 42 + Math.random() * 10;
          const rz = (Math.random() - 0.5) * 84;
          arr[idx] = rx;
          arr[idx + 1] = ry;
          arr[idx + 2] = rz;
          arr[idx + 3] = rx - 0.18;
          arr[idx + 4] = ry - 1.65;
          arr[idx + 5] = rz - 0.08;
        }
      }
      posAttr.needsUpdate = true;

      controls.update();

      if (postFx) {
        postFx.render(dt);
      } else {
        renderer.render(scene, camera);
      }

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      resizeObserver.disconnect();
      controls.dispose();
      for (const c of carriers) c.dispose();
      rooftopMaps.map.dispose();
      rooftopMaps.roughnessMap.dispose();
      windowTex.dispose();
      billTexCyan.dispose();
      billTexMagenta.dispose();
      billTexCrimson.dispose();
      mistTex.dispose();
      beamGeo.dispose();
      beamMatA.dispose();
      beamMatB.dispose();
      rainGeo.dispose();
      rainMat.dispose();
      envTexture.dispose();
      postFx?.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      className="relative w-screen h-screen overflow-hidden bg-[#050912] select-none"
      data-testid="carrier-showcase-root"
    >
      {/* Fullscreen 3D Rainy Night Rooftop Viewport */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Top-Left Minimal Unit Telemetry Lockup */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1">
        <div className="aegis-panel px-3.5 py-2 border-l-2 border-l-[#FF2A4B]">
          <div className="flex items-center gap-2">
            <span className="font-display text-xs sm:text-sm font-bold tracking-[0.2em] text-white">
              CARRIER — VTOL LOURD OBSIDIAN
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2.5 text-[10px] font-mono-num tracking-[0.12em] text-slate-300">
            <span className="text-[#FF2A4B] font-semibold">350 PV</span>
            <span className="text-slate-600">|</span>
            <span className="text-amber-300">LARGAGE 8 SKITTERS</span>
            <span className="text-slate-600">|</span>
            <span className="text-cyan-300">{STATE_LABELS[flightState]}</span>
          </div>
        </div>
      </div>

      {/* Top-Right Return Button */}
      <div className="fixed top-4 right-4 z-20 flex items-center gap-2">
        <button
          type="button"
          data-back-aegis="true"
          onClick={onBack}
          className="aegis-panel px-4 py-2 font-display text-[11px] font-bold tracking-[0.16em] uppercase text-cyan-200 hover:text-white hover:border-[#00F0FF] cursor-pointer transition-colors"
        >
          ← RETOUR PROTOCOLE AEGIS
        </button>
      </div>

      {/* Bottom Collapsible Dark Smoked-Glass Control Dock */}
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[min(94vw,860px)]">
        <div className="flex justify-center mb-1.5">
          <button
            type="button"
            onClick={() => setDockCollapsed((c) => !c)}
            className="aegis-panel px-3 py-0.5 font-mono-num text-[10px] tracking-[0.16em] uppercase text-slate-300 hover:text-white cursor-pointer"
          >
            {dockCollapsed ? '▲ AFFICHER CONTRÔLES CARRIER' : '▼ MASQUER CONTRÔLES'}
          </button>
        </div>

        {!dockCollapsed && (
          <div className="aegis-panel px-4 py-3 flex flex-col gap-2.5 shadow-[0_8px_36px_rgba(0,0,0,0.8)]">
            {/* Row 1: Flight State & Hydraulic Ramp Actions */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {(
                [
                  { id: 'HOVER_IDLE', label: 'HOVER' },
                  { id: 'CRUISE_PATROL', label: 'CRUISE' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => {
                    setRampOverride(null);
                    setFlightState(btn.id);
                  }}
                  className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                    flightState === btn.id
                      ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                      : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-cyan-400/60 hover:text-white'
                  }`}
                >
                  {btn.label}
                </button>
              ))}

              <button
                type="button"
                data-deploy-skitters="true"
                onClick={triggerDeploy}
                className={`px-3.5 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  flightState === 'DEPLOY_SWARM'
                    ? 'bg-[#FF2A4B]/30 border-[#FF2A4B] text-white'
                    : 'bg-[#220a12]/90 border-[#FF2A4B]/60 text-rose-200 hover:bg-[#FF2A4B]/25 hover:text-white'
                }`}
              >
                DEPLOY 8 SKITTERS
              </button>

              <button
                type="button"
                onClick={toggleRamp}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  rampOverride === true
                    ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-amber-400/60 hover:text-white'
                }`}
              >
                TOGGLE RAMP {rampOverride === true ? '· OUVERTE' : ''}
              </button>

              <button
                type="button"
                onClick={() => {
                  setRampOverride(null);
                  setFlightState('ENGINE_DAMAGE');
                }}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  flightState === 'ENGINE_DAMAGE'
                    ? 'bg-orange-500/30 border-orange-400 text-orange-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-orange-400/60 hover:text-white'
                }`}
              >
                ENGINE DAMAGE
              </button>

              <button
                type="button"
                onClick={() => {
                  setRampOverride(null);
                  setFlightState('FOLLOW_CURSOR');
                }}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  flightState === 'FOLLOW_CURSOR'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-cyan-400/60 hover:text-white'
                }`}
              >
                FOLLOW CURSOR
              </button>
            </div>

            {/* Row 2: Flight Speed, Hover Altitude Sliders & Fleet Stress Test (x4) */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-1 border-t border-white/10">
              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[175px]">
                <span className="shrink-0">Vitesse</span>
                <input
                  type="range"
                  min="0.4"
                  max="2.2"
                  step="0.1"
                  value={flightSpeed}
                  onChange={(e) => setFlightSpeed(Number(e.target.value))}
                  className="w-full accent-[#00F0FF] cursor-pointer"
                />
                <span className="w-9 text-right text-cyan-300">
                  {flightSpeed.toFixed(1)}×
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[175px]">
                <span className="shrink-0">Altitude</span>
                <input
                  type="range"
                  min="7.5"
                  max="25"
                  step="0.5"
                  value={hoverAltitude}
                  onChange={(e) => setHoverAltitude(Number(e.target.value))}
                  className="w-full accent-[#00F0FF] cursor-pointer"
                />
                <span className="w-10 text-right text-cyan-300">
                  {hoverAltitude.toFixed(0)}m
                </span>
              </label>

              <button
                type="button"
                data-fleet-stress="true"
                onClick={() => setFleetStressTest((f) => !f)}
                className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer shrink-0 ${
                  fleetStressTest
                    ? 'bg-amber-400/25 border-amber-300 text-amber-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-amber-300/60 hover:text-white'
                }`}
              >
                FLEET STRESS TEST (×4) {fleetStressTest ? '· ON' : '· OFF'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
