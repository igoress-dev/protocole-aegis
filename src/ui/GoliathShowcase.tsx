import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import { GoliathModel, type GoliathState } from '../entities/GoliathModel';

interface GoliathShowcaseProps {
  onBack: () => void;
}

const BOSS_MAX_HP = 3500;

const STATE_LABELS: Record<GoliathState, string> = {
  IDLE_MENACING: 'VEILLE COLOSSALE · RÉACTEUR & CHEMINÉES ACTIFS',
  STOMP_MARCH: 'MARCHE SISMIQUE IK · IMPACTS & ÉTINCELLES',
  GATLING_BARRAGE: 'BARRAGE ROTATIF 12 CANONS · TRAÇANTES EN RAFALE',
  OVERDRIVE_SHOCKWAVE: 'PHASE 2 OVERDRIVE · ONDE DE CHOC THERMIQUE',
  FOLLOW_CURSOR: 'POURSUITE TACTIQUE · VERROUILLAGE CURSEUR',
};

function createWetAvenueAsphalt(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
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

  cCtx.fillStyle = '#0e131b';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#787878';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  let seed = 8843;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 2400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1.4 + rand() * 2.8;
    const v = 14 + Math.floor(rand() * 24);
    cCtx.fillStyle = `rgb(${v}, ${v + 3}, ${v + 8})`;
    cCtx.fillRect(x, y, w, w);

    const bv = 90 + Math.floor(rand() * 82);
    bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bCtx.fillRect(x, y, w, w);
  }

  // Wide rain puddles to catch Goliath's crimson reactor and cool-blue skyline reflections
  for (let p = 0; p < 34; p++) {
    const px = rand() * size;
    const py = rand() * size;
    const pr = 30 + rand() * 76;
    const grad = rCtx.createRadialGradient(px, py, 2, px, py, pr);
    grad.addColorStop(0, '#070707');
    grad.addColorStop(0.55, '#191919');
    grad.addColorStop(1, 'rgba(120,120,120,0)');
    rCtx.fillStyle = grad;
    rCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);

    const darkGrad = cCtx.createRadialGradient(px, py, 2, px, py, pr);
    darkGrad.addColorStop(0, 'rgba(4, 7, 13, 0.56)');
    darkGrad.addColorStop(1, 'rgba(14, 19, 27, 0)');
    cCtx.fillStyle = darkGrad;
    cCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(8, 12);

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(8, 12);

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(8, 12);

  return { map, roughnessMap, bumpMap };
}

function createSkyscraperFacadeTexture(seedInit: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, 256, 512);

  let seed = seedInit;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let y = 14; y < 498; y += 18) {
    // Structural floor bands
    ctx.fillStyle = 'rgba(20, 30, 46, 0.45)';
    ctx.fillRect(0, y - 3, 256, 2);

    for (let x = 12; x < 244; x += 20) {
      const r = rand();
      if (r < 0.24) {
        const isWarm = rand() < 0.22;
        ctx.fillStyle = isWarm
          ? `rgba(255, 190, 125, ${0.28 + rand() * 0.42})`
          : `rgba(145, 205, 255, ${0.26 + rand() * 0.46})`;
        ctx.fillRect(x, y, 12, 9);
      } else {
        ctx.fillStyle = 'rgba(14, 22, 34, 0.55)';
        ctx.fillRect(x, y, 12, 9);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createNeonBillboardTexture(
  primaryHex: string,
  accentHex: string
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 384;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 384);
  grad.addColorStop(0, primaryHex);
  grad.addColorStop(0.55, '#0b1628');
  grad.addColorStop(1, accentHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 384);

  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 112, 368);

  // Stylized geometric cyber-noir glyph bars
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (let y = 36; y < 340; y += 34) {
    const w = 36 + ((y * 19) % 58);
    ctx.fillRect(20, y, w, 10);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(20, y + 14, w * 0.65, 5);
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMistTexture(): THREE.CanvasTexture {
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
  grad.addColorStop(0, 'rgba(155, 185, 220, 0.34)');
  grad.addColorStop(0.5, 'rgba(95, 128, 168, 0.14)');
  grad.addColorStop(1, 'rgba(30, 48, 74, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function GoliathShowcase({ onBack }: GoliathShowcaseProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [goliathState, setGoliathState] = useState<GoliathState>('IDLE_MENACING');
  const [marchSpeed, setMarchSpeed] = useState(1.0);
  const [stompShakeIntensity, setStompShakeIntensity] = useState(1.0);
  const [droneCam, setDroneCam] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [overdriveNonce, setOverdriveNonce] = useState(0);
  const [bossHp, setBossHp] = useState(BOSS_MAX_HP);

  const stateRef = useRef({
    goliathState,
    marchSpeed,
    stompShakeIntensity,
    droneCam,
    overdriveNonce,
  });
  stateRef.current = {
    goliathState,
    marchSpeed,
    stompShakeIntensity,
    droneCam,
    overdriveNonce,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();

    // 1. Dramatic Night Urban Avenue Scene + Deep Cyber-Noir Fog
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050912);
    scene.fog = new THREE.FogExp2(0x070d19, 0.0042);

    // 2. Renderer
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    renderer.setSize(
      Math.max(container.clientWidth, 1),
      Math.max(container.clientHeight, 1),
      false
    );
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.28;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const envTex = createCyberNoirEnvironment(renderer, 'night');
    scene.environment = envTex;
    scene.environmentIntensity = 1.18;

    // 3. Dramatic Low-Angle Boss Perspective matching Goliath_61aff23a.jpg
    //    Frames entire 25m colossus (roaring exhaust flames down to planted boots & road mist)
    //    Plus smooth transition to 180m Aerial Tactical Drone Perspective!
    const HERO_CAM_POS = new THREE.Vector3(2.8, 8.0, 50.5);
    const HERO_CAM_TARGET = new THREE.Vector3(0, 12.6, 0);
    const DRONE_CAM_POS = new THREE.Vector3(0, 180, 146);
    const DRONE_CAM_TARGET = new THREE.Vector3(0, 8.5, 0);

    const camera = new THREE.PerspectiveCamera(
      44,
      Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1),
      0.5,
      620
    );
    camera.position.copy(HERO_CAM_POS);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 20;
    controls.maxDistance = 320;
    controls.maxPolarAngle = Math.PI * 0.492;
    controls.target.copy(HERO_CAM_TARGET);
    controls.update();

    let camTransitionAlpha = 1;
    const camStartPos = new THREE.Vector3();
    const camStartTarget = new THREE.Vector3();
    const camGoalPos = HERO_CAM_POS.clone();
    const camGoalTarget = HERO_CAM_TARGET.clone();

    const onControlStart = () => {
      // User manual drag immediately takes priority over camera preset transition
      camTransitionAlpha = 1;
    };
    controls.addEventListener('start', onControlStart);

    // 4. HDR Bloom + Subtle Vignette Post-Processing
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 0.96,
      bloomThreshold: 0.88,
      bloomRadius: 0.72,
      vignetteDarkness: 0.44,
    });

    // 5. Cool-Blue Cyber-Noir Rim Lighting + Dramatic Avenue Illumination
    const hemiLight = new THREE.HemisphereLight(0x9acdff, 0x101824, 1.55);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xcce6ff, 2.35);
    keyLight.position.set(34, 48, 42);
    scene.add(keyLight);

    const rimLightLeft = new THREE.DirectionalLight(0x4ac2ff, 2.4);
    rimLightLeft.position.set(-48, 36, -34);
    scene.add(rimLightLeft);

    const rimLightRight = new THREE.DirectionalLight(0x56b6ff, 1.9);
    rimLightRight.position.set(48, 28, -32);
    scene.add(rimLightRight);

    const frontFillLight = new THREE.DirectionalLight(0x8bc4ff, 1.65);
    frontFillLight.position.set(-14, 14, 52);
    scene.add(frontFillLight);

    // Low crimson under-bounce reflected off the rain-slicked avenue
    const roadGlowLight = new THREE.PointLight(0xff2a38, 12, 42, 1.6);
    roadGlowLight.position.set(0, 2.2, 6.5);
    scene.add(roadGlowLight);

    // 6. Rain-Slicked Wide Urban Night Avenue (with subtle road camber for IK slope planting)
    const asphalt = createWetAvenueAsphalt();
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    asphalt.map.anisotropy = maxAniso;
    asphalt.roughnessMap.anisotropy = maxAniso;

    const getGroundHeight = (x: number, z: number): number => {
      const camber = Math.max(0, 0.22 - Math.abs(x) * 0.006);
      const subtleRoll = Math.sin(z * 0.045) * 0.14;
      return camber + subtleRoll;
    };

    const groundGeo = new THREE.PlaneGeometry(360, 420, 64, 64);
    groundGeo.rotateX(-Math.PI / 2);
    const gPos = groundGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < gPos.count; i++) {
      gPos.setY(i, getGroundHeight(gPos.getX(i), gPos.getZ(i)));
    }
    groundGeo.computeVertexNormals();

    const groundMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: asphalt.map,
      roughnessMap: asphalt.roughnessMap,
      bumpMap: asphalt.bumpMap,
      bumpScale: 0.08,
      roughness: 0.26,
      metalness: 0.52,
    });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    scene.add(groundMesh);

    // Double road centerlines (crimson-white reflective stripe echoing Goliath_61aff23a.jpg)
    const stripeMat = new THREE.MeshBasicMaterial({
      color: 0xcfd8e6,
      transparent: true,
      opacity: 0.42,
    });
    const stripeGeo = new THREE.PlaneGeometry(0.42, 380);
    stripeGeo.rotateX(-Math.PI / 2);
    for (const sx of [-0.65, 0.65]) {
      const stripe = new THREE.Mesh(stripeGeo, stripeMat);
      stripe.position.set(sx, 0.25, 0);
      scene.add(stripe);
    }

    // 7. Towering Silhouetted Skyscrapers, Vertical Neon Billboards & Streetlamps
    //    Providing immediate architectural scale for the 25-meter giant boss!
    const facadeTexA = createSkyscraperFacadeTexture(4111);
    const facadeTexB = createSkyscraperFacadeTexture(9277);
    const billboardCyanTex = createNeonBillboardTexture('#1698ff', '#0c2444');
    const billboardRoseTex = createNeonBillboardTexture('#ff2c68', '#220b28');

    const bldgMatA = new THREE.MeshStandardMaterial({
      color: 0x0f1624,
      map: facadeTexA,
      emissive: 0x2a456b,
      emissiveMap: facadeTexA,
      emissiveIntensity: 0.72,
      roughness: 0.62,
      metalness: 0.35,
    });
    const bldgMatB = new THREE.MeshStandardMaterial({
      color: 0x0d1420,
      map: facadeTexB,
      emissive: 0x263f63,
      emissiveMap: facadeTexB,
      emissiveIntensity: 0.64,
      roughness: 0.68,
      metalness: 0.3,
    });

    const sidewalkMat = new THREE.MeshStandardMaterial({
      color: 0x161d28,
      roughness: 0.76,
      metalness: 0.2,
    });
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x293345,
      roughness: 0.42,
      metalness: 0.82,
    });
    const lampBulbMat = new THREE.MeshBasicMaterial({ color: 0xe6f6ff });

    const skyscrapers: Array<[number, number, number, number, number, boolean]> = [
      // Left skyline wall framing the avenue
      [-40, 12, 24, 96, 28, true],
      [-42, -26, 26, 82, 26, false],
      [-44, -68, 28, 108, 30, true],
      [-38, 56, 24, 72, 26, false],
      [-74, -44, 30, 120, 30, false],
      // Right skyline wall framing the avenue
      [40, 14, 24, 92, 28, false],
      [43, -28, 26, 104, 28, true],
      [44, -70, 28, 88, 28, false],
      [39, 54, 24, 78, 26, true],
      [74, -46, 32, 116, 30, true],
      // Distant background skyline silhouettes down the avenue
      [-22, -130, 32, 112, 28, false],
      [24, -138, 34, 126, 30, true],
    ];

    const envGeos: THREE.BufferGeometry[] = [groundGeo, stripeGeo];
    const envMats: THREE.Material[] = [
      groundMat,
      stripeMat,
      bldgMatA,
      bldgMatB,
      sidewalkMat,
      poleMat,
      lampBulbMat,
    ];

    const billboardMatCyan = new THREE.MeshBasicMaterial({
      map: billboardCyanTex,
    });
    const billboardMatRose = new THREE.MeshBasicMaterial({
      map: billboardRoseTex,
    });
    envMats.push(billboardMatCyan, billboardMatRose);

    const billboardGeo = new THREE.PlaneGeometry(6.5, 19);
    envGeos.push(billboardGeo);

    for (let i = 0; i < skyscrapers.length; i++) {
      const [bx, bz, bw, bh, bd, alt] = skyscrapers[i];
      const boxGeo = new THREE.BoxGeometry(bw, bh, bd);
      envGeos.push(boxGeo);
      const tower = new THREE.Mesh(boxGeo, alt ? bldgMatA : bldgMatB);
      tower.position.set(bx, bh * 0.5, bz);
      scene.add(tower);

      // Vertical glowing billboard on select avenue-facing skyscraper facades
      if (Math.abs(bx) < 50 && bz > -85 && i % 2 === 0) {
        const sign = new THREE.Mesh(
          billboardGeo,
          bx < 0 ? billboardMatCyan : billboardMatRose
        );
        const faceSign = bx < 0 ? 1 : -1;
        sign.position.set(bx + faceSign * (bw * 0.5 + 0.35), 24 + (i % 3) * 8, bz + 4);
        sign.rotation.y = faceSign * Math.PI * 0.5;
        scene.add(sign);
      }
    }

    // Sidewalks, Curbs & 11.5m Tall Urban Streetlamps (showing Goliath towers more than 2× taller!)
    const curbGeo = new THREE.BoxGeometry(16, 0.55, 280);
    const poleGeo = new THREE.CylinderGeometry(0.16, 0.24, 11.8, 8);
    const armGeo = new THREE.BoxGeometry(3.8, 0.16, 0.16);
    const lampFixtureGeo = new THREE.BoxGeometry(1.3, 0.18, 0.42);
    const railPostGeo = new THREE.BoxGeometry(0.12, 1.15, 0.12);
    const railBarGeo = new THREE.BoxGeometry(0.08, 0.08, 220);
    envGeos.push(curbGeo, poleGeo, armGeo, lampFixtureGeo, railPostGeo, railBarGeo);

    for (const side of [-1, 1]) {
      const curb = new THREE.Mesh(curbGeo, sidewalkMat);
      curb.position.set(side * 31, 0.28, -20);
      scene.add(curb);

      // Street guard railing along sidewalk edge
      const railTop = new THREE.Mesh(railBarGeo, poleMat);
      railTop.position.set(side * 23.2, 1.35, -15);
      scene.add(railTop);
      const railMid = new THREE.Mesh(railBarGeo, poleMat);
      railMid.position.set(side * 23.2, 0.85, -15);
      scene.add(railMid);

      for (const lz of [-72, -44, -16, 12, 40]) {
        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.position.set(side * 24.5, 5.9, lz);
        scene.add(pole);

        const arm = new THREE.Mesh(armGeo, poleMat);
        arm.position.set(side * 22.8, 11.6, lz);
        scene.add(arm);

        const fixture = new THREE.Mesh(lampFixtureGeo, lampBulbMat);
        fixture.position.set(side * 21.1, 11.45, lz);
        scene.add(fixture);
      }
    }

    // 8. Drifting Ground Mist Clouds around Goliath's Legs
    const mistTex = createMistTexture();
    const mistSprites: THREE.Sprite[] = [];
    for (let i = 0; i < 12; i++) {
      const mMat = new THREE.SpriteMaterial({
        map: mistTex,
        color: i % 3 === 0 ? 0x98b4d8 : 0x7b96b8,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      });
      envMats.push(mMat);
      const sprite = new THREE.Sprite(mMat);
      const ang = (i / 12) * Math.PI * 2;
      const dist = 10 + (i % 3) * 8;
      sprite.position.set(
        Math.cos(ang) * dist,
        2.6 + (i % 2) * 1.4,
        Math.sin(ang) * dist - 4
      );
      sprite.scale.set(22 + (i % 3) * 7, 9 + (i % 2) * 3, 1);
      scene.add(sprite);
      mistSprites.push(sprite);
    }

    // 9. Ground Target Reticle for FOLLOW_CURSOR
    const cursorRingGeo = new THREE.RingGeometry(2.4, 3.0, 40);
    const cursorRingMat = new THREE.MeshBasicMaterial({
      color: 0xff2a4b,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    envGeos.push(cursorRingGeo);
    envMats.push(cursorRingMat);
    const cursorRing = new THREE.Mesh(cursorRingGeo, cursorRingMat);
    cursorRing.rotation.x = -Math.PI / 2;
    cursorRing.visible = false;
    scene.add(cursorRing);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    const cursorWorld = new THREE.Vector3(0, 0, 20);
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    // 10. Colossal 25-Meter Goliath Boss Model + Synchronized Stomp Camera Shake
    let shakeTrauma = 0;
    const prevShakeOffset = new THREE.Vector3();
    const curShakeOffset = new THREE.Vector3();

    const goliath = new GoliathModel({
      scale: 1.0,
      enableLights: true,
      onFootstep: (_foot, _worldPos, intensity) => {
        const shakeScale = stateRef.current.stompShakeIntensity;
        shakeTrauma = Math.min(1.6, shakeTrauma + 0.65 * intensity * shakeScale);
      },
      onShockwave: () => {
        const shakeScale = stateRef.current.stompShakeIntensity;
        shakeTrauma = Math.min(1.8, shakeTrauma + 1.25 * shakeScale);
      },
    });
    goliath.position.set(0, getGroundHeight(0, 0), 0);
    goliath.yaw = 0;
    scene.add(goliath.group);
    scene.add(goliath.fxWorldGroup);

    const aimTargetVec = new THREE.Vector3(0, 5.5, 42);
    let lastOverdriveNonce = stateRef.current.overdriveNonce;
    let lastDroneCam = stateRef.current.droneCam;
    let disposed = false;
    let frameId = 0;
    let lastTs = performance.now();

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

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const cfg = stateRef.current;

      // Remove previous frame's camera shake offset before updating OrbitControls
      camera.position.sub(prevShakeOffset);
      controls.target.sub(prevShakeOffset);
      prevShakeOffset.set(0, 0, 0);

      // Handle Hero Low-Angle <-> 180m Aerial Drone Camera Toggle
      if (cfg.droneCam !== lastDroneCam) {
        lastDroneCam = cfg.droneCam;
        camStartPos.copy(camera.position);
        camStartTarget.copy(controls.target);
        if (cfg.droneCam) {
          camGoalPos.copy(DRONE_CAM_POS).add(
            new THREE.Vector3(goliath.position.x, 0, goliath.position.z)
          );
          camGoalTarget.set(goliath.position.x, 8.5, goliath.position.z);
        } else {
          camGoalPos.set(
            goliath.position.x + HERO_CAM_POS.x,
            HERO_CAM_POS.y,
            goliath.position.z + HERO_CAM_POS.z
          );
          camGoalTarget.set(
            goliath.position.x,
            HERO_CAM_TARGET.y,
            goliath.position.z
          );
        }
        camTransitionAlpha = 0;
      }

      if (camTransitionAlpha < 1) {
        camTransitionAlpha = Math.min(1, camTransitionAlpha + dt * 2.1);
        const eased = 1 - Math.pow(1 - camTransitionAlpha, 3);
        camera.position.lerpVectors(camStartPos, camGoalPos, eased);
        controls.target.lerpVectors(camStartTarget, camGoalTarget, eased);
      }

      // Trigger Phase 2 Overdrive Shockwave on button click
      if (cfg.overdriveNonce !== lastOverdriveNonce) {
        lastOverdriveNonce = cfg.overdriveNonce;
        goliath.triggerOverdriveShockwave();
      }

      // Raycast cursor onto avenue plane for FOLLOW_CURSOR
      if (cfg.goliathState === 'FOLLOW_CURSOR') {
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(groundPlane, cursorWorld)) {
          cursorWorld.x = THREE.MathUtils.clamp(cursorWorld.x, -18, 18);
          cursorWorld.z = THREE.MathUtils.clamp(cursorWorld.z, -50, 32);
        }
        cursorRing.visible = true;
        cursorRing.position.set(
          cursorWorld.x,
          getGroundHeight(cursorWorld.x, cursorWorld.z) + 0.14,
          cursorWorld.z
        );
      } else {
        cursorRing.visible = false;
      }

      // Sweep barrage target slightly in front of Goliath
      aimTargetVec.set(
        goliath.position.x + Math.sin(now * 0.0014) * 14,
        4.5 + Math.cos(now * 0.0021) * 2.5,
        goliath.position.z + 44
      );

      // Update Colossal Goliath Boss
      goliath.update(dt, cfg.goliathState, {
        marchSpeed: cfg.marchSpeed,
        getGroundHeight,
        cursorTarget: cfg.goliathState === 'FOLLOW_CURSOR' ? cursorWorld : null,
        aimTarget: aimTargetVec,
        avenueBoundsZ: [-52, 26],
      });

      // Keep crimson under-glow synced with Goliath's chest position
      roadGlowLight.position.set(
        goliath.position.x,
        2.4,
        goliath.position.z + 6.5
      );
      roadGlowLight.intensity =
        cfg.goliathState === 'OVERDRIVE_SHOCKWAVE'
          ? 24 + Math.sin(now * 0.02) * 8
          : 12 + Math.sin(now * 0.006) * 2.5;

      // Gently drift ground mist clouds
      for (let i = 0; i < mistSprites.length; i++) {
        mistSprites[i].position.x += Math.sin(now * 0.00028 + i * 1.3) * 0.014;
      }

      controls.update();

      // Apply synchronized earth-shaking stomp camera vibration
      if (shakeTrauma > 0.001) {
        const amp = shakeTrauma * shakeTrauma * (cfg.droneCam ? 1.8 : 0.72);
        curShakeOffset.set(
          (Math.random() - 0.5) * 2 * amp,
          (Math.random() - 0.5) * 2 * amp * 1.15,
          (Math.random() - 0.5) * 1.2 * amp
        );
        camera.position.add(curShakeOffset);
        controls.target.add(curShakeOffset);
        prevShakeOffset.copy(curShakeOffset);
        shakeTrauma = Math.max(0, shakeTrauma - dt * 2.4);
      }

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
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      goliath.dispose();
      postFx?.dispose();
      envTex.dispose();
      asphalt.map.dispose();
      asphalt.roughnessMap.dispose();
      asphalt.bumpMap.dispose();
      facadeTexA.dispose();
      facadeTexB.dispose();
      billboardCyanTex.dispose();
      billboardRoseTex.dispose();
      mistTex.dispose();
      for (const g of envGeos) g.dispose();
      for (const m of envMats) m.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  const hpPercent = Math.round((bossHp / BOSS_MAX_HP) * 100);
  const isPhase2 = goliathState === 'OVERDRIVE_SHOCKWAVE' || bossHp <= BOSS_MAX_HP * 0.5;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#050912] select-none">
      <div
        ref={containerRef}
        data-testid="goliath-canvas"
        className="absolute inset-0 w-full h-full"
      />

      {/* Top-Left Unit Spec Identification Badge */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1 max-w-[min(36vw,390px)]">
        <div className="aegis-panel px-3.5 py-2 flex flex-col gap-0.5">
          <div className="font-display text-xs sm:text-sm font-bold tracking-[0.18em] text-white uppercase">
            GOLIATH — COLOSSE BOSS VAGUE 10
          </div>
          <div className="font-mono-num text-[10px] sm:text-[11px] tracking-[0.1em] text-rose-200/95 flex items-center gap-2 flex-wrap">
            <span className="text-[#FF2A4B] font-semibold">MÉCHA 25 M</span>
            <span className="text-slate-500">|</span>
            <span className="text-amber-300">
              {droneCam ? 'VUE DRONE 180 M' : 'VUE AVENUE'}
            </span>
          </div>
          <div className="font-mono-num text-[10px] tracking-[0.1em] text-cyan-200/90 truncate">
            {STATE_LABELS[goliathState]}
          </div>
        </div>
      </div>

      {/* Top-Center Boss Health Bar Preview (GOLIATH — 3500 / 3500 HP) */}
      <div className="pointer-events-none fixed top-4 left-1/2 -translate-x-1/2 z-20 w-[min(46vw,470px)]">
        <div className="aegis-panel px-4 py-2 flex flex-col gap-1.5 border-[#FF1E42]/60">
          <div className="flex items-center justify-between gap-3 whitespace-nowrap">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`inline-block shrink-0 w-2 h-2 ${
                  isPhase2 ? 'bg-amber-400 animate-pulse' : 'bg-[#FF1E42]'
                }`}
                aria-hidden="true"
              />
              <span className="font-display text-[11px] sm:text-xs font-bold tracking-[0.18em] text-white uppercase whitespace-nowrap">
                GOLIATH {isPhase2 ? '· PHASE 2 OVERDRIVE' : ''}
              </span>
            </div>
            <span className="font-mono-num text-[11px] sm:text-xs font-semibold tracking-[0.1em] text-rose-200 whitespace-nowrap">
              {bossHp} / {BOSS_MAX_HP} HP
            </span>
          </div>

          <div className="relative h-2.5 w-full bg-[#13080e] border border-rose-500/40 overflow-hidden">
            <div
              className="h-full transition-all duration-300"
              style={{
                width: `${hpPercent}%`,
                background: isPhase2
                  ? 'linear-gradient(90deg, #ff1e42 0%, #ff5a1f 65%, #ffb338 100%)'
                  : 'linear-gradient(90deg, #b80d2c 0%, #ff1e42 75%, #ff5c40 100%)',
                boxShadow: '0 0 14px rgba(255, 30, 66, 0.75)',
              }}
            />
            {/* Phase 2 Threshold Marker at 50% */}
            <div
              className="absolute top-0 bottom-0 left-1/2 w-[2px] bg-amber-300/80"
              aria-hidden="true"
            />
          </div>
        </div>
      </div>

      {/* Top-Right Return Button */}
      <button
        type="button"
        onClick={onBack}
        className="fixed top-4 right-4 z-20 aegis-panel px-3.5 py-2 font-display text-[11px] tracking-[0.15em] uppercase text-cyan-200 hover:text-white hover:border-[#00F0FF] cursor-pointer transition-colors"
      >
        ← RETOUR PROTOCOLE AEGIS
      </button>

      {/* Compact Collapsible Bottom Smoked-Glass HUD Controls Dock */}
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1.5 w-[min(96vw,980px)]">
        <button
          type="button"
          onClick={() => setControlsCollapsed((c) => !c)}
          className="aegis-panel px-3 py-1 font-mono-num text-[10px] tracking-[0.18em] uppercase text-slate-300 hover:text-white cursor-pointer"
        >
          {controlsCollapsed ? '▲ AFFICHER CONTRÔLES' : '▼ MASQUER CONTRÔLES'}
        </button>

        {!controlsCollapsed && (
          <div className="aegis-panel w-full px-3.5 py-3 flex flex-col gap-2.5">
            {/* 6 Boss State & Camera Action Buttons */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                data-goliath-state="IDLE_MENACING"
                onClick={() => {
                  setGoliathState('IDLE_MENACING');
                  setBossHp(BOSS_MAX_HP);
                }}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  goliathState === 'IDLE_MENACING'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                }`}
              >
                IDLE
              </button>

              <button
                type="button"
                data-goliath-state="STOMP_MARCH"
                onClick={() => setGoliathState('STOMP_MARCH')}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  goliathState === 'STOMP_MARCH'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                }`}
              >
                STOMP MARCH
              </button>

              <button
                type="button"
                data-goliath-state="GATLING_BARRAGE"
                onClick={() => setGoliathState('GATLING_BARRAGE')}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  goliathState === 'GATLING_BARRAGE'
                    ? 'bg-amber-500/30 border-amber-400 text-white shadow-[0_0_16px_rgba(255,160,30,0.4)]'
                    : 'bg-[#26160b]/85 border-amber-500/50 text-amber-200 hover:border-amber-400 hover:text-white'
                }`}
              >
                GATLING BARRAGE
              </button>

              <button
                type="button"
                data-goliath-state="OVERDRIVE_SHOCKWAVE"
                onClick={() => {
                  setGoliathState('OVERDRIVE_SHOCKWAVE');
                  setBossHp(1750);
                  setOverdriveNonce((n) => n + 1);
                }}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  goliathState === 'OVERDRIVE_SHOCKWAVE'
                    ? 'bg-[#FF1E42]/35 border-[#FF1E42] text-white shadow-[0_0_18px_rgba(255,30,66,0.5)]'
                    : 'bg-[#2b0b12]/85 border-rose-500/55 text-rose-200 hover:border-[#FF1E42] hover:text-white'
                }`}
              >
                OVERDRIVE SHOCKWAVE
              </button>

              <button
                type="button"
                data-goliath-state="FOLLOW_CURSOR"
                onClick={() => setGoliathState('FOLLOW_CURSOR')}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  goliathState === 'FOLLOW_CURSOR'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                }`}
              >
                FOLLOW CURSOR
              </button>

              <button
                type="button"
                data-goliath-dronecam="true"
                onClick={() => setDroneCam((v) => !v)}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  droneCam
                    ? 'bg-cyan-400/25 border-[#00F0FF] text-white shadow-[0_0_14px_rgba(0,240,255,0.4)]'
                    : 'bg-[#0b1828]/85 border-cyan-500/45 text-cyan-200 hover:border-[#00F0FF] hover:text-white'
                }`}
              >
                TOGGLE DRONE CAM · {droneCam ? '180M' : 'AVENUE'}
              </button>
            </div>

            {/* Sliders: March Speed & Stomp Shake Intensity */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-1 border-t border-slate-700/50">
              <div className="flex items-center gap-2.5 min-w-[230px] flex-1">
                <label
                  htmlFor="goliath-march-speed"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  March Speed
                </label>
                <input
                  id="goliath-march-speed"
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.1}
                  value={marchSpeed}
                  onChange={(e) => setMarchSpeed(Number(e.target.value))}
                  aria-label={`March Speed ${marchSpeed.toFixed(1)}×`}
                  className="flex-1 accent-[#00F0FF] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-cyan-200 w-9 text-right">
                  {marchSpeed.toFixed(1)}×
                </span>
              </div>

              <div className="flex items-center gap-2.5 min-w-[230px] flex-1">
                <label
                  htmlFor="goliath-stomp-shake"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  Stomp Shake Intensity
                </label>
                <input
                  id="goliath-stomp-shake"
                  type="range"
                  min={0}
                  max={2.0}
                  step={0.1}
                  value={stompShakeIntensity}
                  onChange={(e) => setStompShakeIntensity(Number(e.target.value))}
                  aria-label={`Stomp Shake Intensity ${stompShakeIntensity.toFixed(1)}×`}
                  className="flex-1 accent-[#FF2A4B] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-rose-200 w-9 text-right">
                  {stompShakeIntensity.toFixed(1)}×
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
