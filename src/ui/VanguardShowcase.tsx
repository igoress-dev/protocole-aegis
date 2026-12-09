import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import { VanguardModel, type VanguardState } from '../entities/VanguardModel';

interface VanguardShowcaseProps {
  onBack: () => void;
}

const STATE_LABELS: Record<VanguardState, string> = {
  IDLE: 'VEILLE BLINDÉE · SCAN TOURELLE & BOUCLIER HEX',
  ADVANCE: 'PROGRESSION CHENILLES DIFFÉRENTIELLES & SUSPENSION',
  FIRE_SALVO: 'CHARGE RAILGUN PLASMA (0,35s) · TIR & RECUL',
  SHIELD_IMPACT: 'INTERCEPTION TIRS CYAN · ONDE DE CHOC HEX',
  FOLLOW_CURSOR: 'CONDUITE CURSEUR · TOURELLE INDÉPENDANTE',
};

function createRainSlickedAsphalt(): {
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

  cCtx.fillStyle = '#0f131a';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#7E7E7E';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  let seed = 5519;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 2400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1.4 + rand() * 2.6;
    const v = 13 + Math.floor(rand() * 22);
    cCtx.fillStyle = `rgb(${v}, ${v + 3}, ${v + 8})`;
    cCtx.fillRect(x, y, w, w);

    const bv = 92 + Math.floor(rand() * 82);
    bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bCtx.fillRect(x, y, w, w);
  }

  // Large rain puddles for rich specular crimson headlight & blue rim reflections
  for (let p = 0; p < 30; p++) {
    const px = rand() * size;
    const py = rand() * size;
    const pr = 26 + rand() * 68;
    const grad = rCtx.createRadialGradient(px, py, 2, px, py, pr);
    grad.addColorStop(0, '#090909');
    grad.addColorStop(0.55, '#1D1D1D');
    grad.addColorStop(1, 'rgba(126,126,126,0)');
    rCtx.fillStyle = grad;
    rCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);

    const darkGrad = cCtx.createRadialGradient(px, py, 2, px, py, pr);
    darkGrad.addColorStop(0, 'rgba(4, 7, 12, 0.58)');
    darkGrad.addColorStop(1, 'rgba(15, 19, 26, 0)');
    cCtx.fillStyle = darkGrad;
    cCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }

  // Double amber-yellow urban road centerlines (echoing VANGARD_886b918a.jpg)
  cCtx.fillStyle = 'rgba(210, 145, 58, 0.28)';
  cCtx.fillRect(size * 0.482, 0, size * 0.011, size);
  cCtx.fillRect(size * 0.506, 0, size * 0.011, size);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(6, 6);

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(6, 6);

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(6, 6);

  return { map, roughnessMap, bumpMap };
}

function createNoirSkyscraperTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#080c14';
  ctx.fillRect(0, 0, 256, 512);

  let seed = 9413;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 16; y < 496; y += 20) {
    for (let x = 14; x < 242; x += 22) {
      if (rand() < 0.22) {
        const isCool = rand() < 0.78;
        ctx.fillStyle = isCool
          ? `rgba(115, 185, 245, ${0.22 + rand() * 0.42})`
          : `rgba(255, 110, 140, ${0.2 + rand() * 0.32})`;
        ctx.fillRect(x, y, 11, 9);
      } else {
        ctx.fillStyle = 'rgba(18, 26, 40, 0.52)';
        ctx.fillRect(x, y, 11, 9);
      }
    }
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
  grad.addColorStop(0, 'rgba(140, 175, 215, 0.24)');
  grad.addColorStop(0.55, 'rgba(95, 130, 170, 0.09)');
  grad.addColorStop(1, 'rgba(40, 60, 90, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function VanguardShowcase({ onBack }: VanguardShowcaseProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [vanguardState, setVanguardState] = useState<VanguardState>('IDLE');
  const [shieldEnabled, setShieldEnabled] = useState(true);
  const [driveSpeed, setDriveSpeed] = useState(1.0);
  const [turretSpeed, setTurretSpeed] = useState(1.0);
  const [convoyStressTest, setConvoyStressTest] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [fireNonce, setFireNonce] = useState(0);
  const [shieldHitNonce, setShieldHitNonce] = useState(0);

  const stateRef = useRef({
    vanguardState,
    shieldEnabled,
    driveSpeed,
    turretSpeed,
    convoyStressTest,
    fireNonce,
    shieldHitNonce,
  });
  stateRef.current = {
    vanguardState,
    shieldEnabled,
    driveSpeed,
    turretSpeed,
    convoyStressTest,
    fireNonce,
    shieldHitNonce,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();

    // 1. Rainy Urban Night Scene + Atmospheric Distance Fog
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060a12);
    scene.fog = new THREE.FogExp2(0x070c16, 0.0155);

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
    renderer.toneMappingExposure = 1.24;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const envTex = createCyberNoirEnvironment(renderer, 'night');
    scene.environment = envTex;
    scene.environmentIntensity = 1.15;

    // 3. Hero Low 3/4 Street Camera matching VANGARD_886b918a.jpg (barrel pointing upper-left, armored flank stretching right)
    const camera = new THREE.PerspectiveCamera(
      38,
      Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1),
      0.2,
      280
    );
    camera.position.set(6.5, 2.25, 7.5);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 5.2;
    controls.maxDistance = 64;
    controls.maxPolarAngle = Math.PI * 0.488;
    controls.target.set(0.0, 1.48, 0.35);
    controls.update();

    // 4. HDR Bloom + Vignette Post-Processing
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 0.92,
      bloomThreshold: 0.9,
      bloomRadius: 0.68,
      vignetteDarkness: 0.46,
    });

    // 5. Cool-Blue Cinematic Rim Lighting + Urban Streetlight Key (sculpting weathered flank ERA & turret)
    const hemiLight = new THREE.HemisphereLight(0x98ccff, 0x101826, 1.45);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xd2e8ff, 2.55);
    keyLight.position.set(16, 20, 14);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x4ac0ff, 2.25);
    rimLight.position.set(-18, 12, -14);
    scene.add(rimLight);

    const frontFillLight = new THREE.DirectionalLight(0x80beff, 1.35);
    frontFillLight.position.set(10, 5, 16);
    scene.add(frontFillLight);

    // 6. Rain-Slicked Urban Asphalt Street with Gentle Sloped Crown (4-Corner Terrain Alignment)
    const asphalt = createRainSlickedAsphalt();
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    asphalt.map.anisotropy = maxAniso;
    asphalt.roughnessMap.anisotropy = maxAniso;

    const getGroundHeight = (x: number, z: number): number => {
      // Subtle road camber + gentle undulation to visibly test 4-corner hull slope alignment
      const camber = Math.max(0, 0.14 - Math.abs(x) * 0.008);
      const undulation = Math.sin(x * 0.11) * Math.cos(z * 0.11) * 0.12;
      return camber + undulation;
    };

    const groundGeo = new THREE.PlaneGeometry(180, 180, 56, 56);
    groundGeo.rotateX(-Math.PI / 2);
    const posAttr = groundGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const gx = posAttr.getX(i);
      const gz = posAttr.getZ(i);
      posAttr.setY(i, getGroundHeight(gx, gz));
    }
    groundGeo.computeVertexNormals();

    const groundMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: asphalt.map,
      roughnessMap: asphalt.roughnessMap,
      bumpMap: asphalt.bumpMap,
      bumpScale: 0.055,
      roughness: 0.28,
      metalness: 0.48,
    });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    scene.add(groundMesh);

    // Urban Skyscrapers, Sidewalk Curbs & Streetlamps Framing the Rainy Street
    const facadeTex = createNoirSkyscraperTexture();
    const bldgMat = new THREE.MeshStandardMaterial({
      color: 0x0f1622,
      map: facadeTex,
      emissive: 0x203552,
      emissiveMap: facadeTex,
      emissiveIntensity: 0.56,
      roughness: 0.65,
      metalness: 0.3,
    });
    const curbMat = new THREE.MeshStandardMaterial({
      color: 0x18202c,
      roughness: 0.78,
      metalness: 0.18,
    });
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x273040,
      roughness: 0.45,
      metalness: 0.8,
    });
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xd9f1ff });

    const buildings: Array<[number, number, number]> = [
      [-32, -26, 46],
      [32, -28, 52],
      [-34, 24, 38],
      [34, 22, 44],
      [-14, -46, 58],
      [16, -48, 48],
    ];
    for (const [bx, bz, bh] of buildings) {
      const tower = new THREE.Mesh(new THREE.BoxGeometry(18, bh, 18), bldgMat);
      tower.position.set(bx, bh * 0.5, bz);
      scene.add(tower);
    }

    for (const side of [-1, 1]) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(12, 0.36, 120), curbMat);
      curb.position.set(side * 24, 0.18, 0);
      scene.add(curb);

      for (const lz of [-24, -2, 20]) {
        const pole = new THREE.Mesh(
          new THREE.CylinderGeometry(0.12, 0.16, 10.2, 8),
          poleMat
        );
        pole.position.set(side * 18.5, 5.1, lz);
        scene.add(pole);

        const arm = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.12, 0.12), poleMat);
        arm.position.set(side * 17.2, 9.95, lz);
        scene.add(arm);

        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 8, 6), bulbMat);
        bulb.position.set(side * 15.8, 9.8, lz);
        scene.add(bulb);
      }
    }

    // 7. Light Falling Rain Streaks + Low Urban Street Mist
    const RAIN_COUNT = 320;
    const rainPositions = new Float32Array(RAIN_COUNT * 6); // 2 vertices per streak
    const rainMeta = new Float32Array(RAIN_COUNT * 4); // x, y, z, speed
    let rainSeed = 4099;
    const rainRand = () => {
      rainSeed = (rainSeed * 16807) % 2147483647;
      return (rainSeed - 1) / 2147483646;
    };
    for (let i = 0; i < RAIN_COUNT; i++) {
      rainMeta[i * 4] = (rainRand() - 0.5) * 44;
      rainMeta[i * 4 + 1] = rainRand() * 20;
      rainMeta[i * 4 + 2] = (rainRand() - 0.5) * 44;
      rainMeta[i * 4 + 3] = 17 + rainRand() * 10;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0x9ec8f2,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    const rainLines = new THREE.LineSegments(rainGeo, rainMat);
    rainLines.frustumCulled = false;
    scene.add(rainLines);

    // Subtle ground mist sprites drifting near street level
    const mistTex = createMistTexture();
    const mistSprites: THREE.Sprite[] = [];
    for (let i = 0; i < 8; i++) {
      const mMat = new THREE.SpriteMaterial({
        map: mistTex,
        color: 0x90b4dc,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      });
      const mSprite = new THREE.Sprite(mMat);
      const ang = (i / 8) * Math.PI * 2;
      mSprite.position.set(Math.cos(ang) * 11, 1.6, Math.sin(ang) * 11);
      mSprite.scale.set(14, 5.5, 1);
      scene.add(mSprite);
      mistSprites.push(mSprite);
    }

    // 8. Ground Target Reticle for FOLLOW_CURSOR
    const cursorRing = new THREE.Mesh(
      new THREE.RingGeometry(1.15, 1.45, 36),
      new THREE.MeshBasicMaterial({
        color: 0xff2a4b,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    cursorRing.rotation.x = -Math.PI / 2;
    cursorRing.visible = false;
    scene.add(cursorRing);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    const cursorWorld = new THREE.Vector3(3.5, 0, 8.0);
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    // 9. Pre-Allocate Convoy Pool of 10 Full-Detail Vanguards (1 Hero + 9 Convoy for ×10 Stress Test)
    const CONVOY_SIZE = 10;
    const vanguards: VanguardModel[] = [];
    const convoyCenters: THREE.Vector3[] = [];

    for (let i = 0; i < CONVOY_SIZE; i++) {
      const isHero = i === 0;
      const vg = new VanguardModel({
        scale: isHero ? 1.0 : 0.92,
        // Cap active dynamic point lights to 3 for crisp 60 FPS even during ×10 convoy stress test
        enableLights: i < 3,
        shieldInitiallyEnabled: true,
      });

      if (isHero) {
        vg.position.set(0, getGroundHeight(0, 0), 0);
        vg.yaw = -0.18;
        convoyCenters.push(new THREE.Vector3(0, 0, 0));
      } else {
        const col = (i - 1) % 3 - 1; // -1, 0, 1
        const row = Math.floor((i - 1) / 3); // 0, 1, 2
        const sx = col * 10.5 + (row % 2 === 0 ? 0 : 2.5);
        const sz = -10 - row * 10.5;
        vg.position.set(sx, getGroundHeight(sx, sz), sz);
        vg.yaw = 0.12;
        convoyCenters.push(new THREE.Vector3(sx * 0.45, 0, sz * 0.45));
      }
      scene.add(vg.group);
      if (!isHero) vg.group.visible = false;
      vanguards.push(vg);
    }

    const fireTargetVec = new THREE.Vector3(-4.5, 3.2, 22);
    let lastFireNonce = stateRef.current.fireNonce;
    let lastShieldHitNonce = stateRef.current.shieldHitNonce;
    let lastConvoyMode = stateRef.current.convoyStressTest;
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

      // Toggle Convoy Stress Test (×10)
      if (cfg.convoyStressTest !== lastConvoyMode) {
        lastConvoyMode = cfg.convoyStressTest;
        for (let i = 1; i < vanguards.length; i++) {
          vanguards[i].group.visible = cfg.convoyStressTest;
        }
        if (cfg.convoyStressTest) {
          camera.position.set(22, 16.5, 25);
          controls.target.set(0, 1.5, -8);
        } else {
          camera.position.set(6.5, 2.25, 7.5);
          controls.target.set(0.0, 1.48, 0.35);
        }
        controls.update();
      }

      // Immediate cannon charge & salvo trigger
      if (cfg.fireNonce !== lastFireNonce) {
        lastFireNonce = cfg.fireNonce;
        const count = cfg.convoyStressTest ? vanguards.length : 1;
        for (let i = 0; i < count; i++) {
          vanguards[i].triggerFireSalvo();
        }
      }

      // Immediate shield impact ripple + cyan sparks trigger
      if (cfg.shieldHitNonce !== lastShieldHitNonce) {
        lastShieldHitNonce = cfg.shieldHitNonce;
        const count = cfg.convoyStressTest ? vanguards.length : 1;
        for (let i = 0; i < count; i++) {
          vanguards[i].setShieldEnabled(true);
          vanguards[i].triggerShieldImpact(
            new THREE.Vector3(0.35, 0.72, 1.24),
            true,
            0x4cf6ff
          );
        }
      }

      // Cursor raycasting for FOLLOW_CURSOR
      if (cfg.vanguardState === 'FOLLOW_CURSOR') {
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(groundPlane, cursorWorld)) {
          cursorWorld.x = THREE.MathUtils.clamp(cursorWorld.x, -16, 16);
          cursorWorld.z = THREE.MathUtils.clamp(cursorWorld.z, -16, 16);
        }
        cursorRing.visible = true;
        cursorRing.position.set(
          cursorWorld.x,
          getGroundHeight(cursorWorld.x, cursorWorld.z) + 0.08,
          cursorWorld.z
        );
      } else {
        cursorRing.visible = false;
      }

      // Animate falling urban rain streaks
      const rAttr = rainGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < RAIN_COUNT; i++) {
        let rx = rainMeta[i * 4];
        let ry = rainMeta[i * 4 + 1] - rainMeta[i * 4 + 3] * dt;
        const rz = rainMeta[i * 4 + 2];
        rx -= 1.2 * dt; // subtle wind slant
        if (ry < 0) {
          ry += 20;
          rx = ((rx + 22) % 44) - 22;
        }
        rainMeta[i * 4] = rx;
        rainMeta[i * 4 + 1] = ry;

        const base = i * 6;
        rainPositions[base] = rx;
        rainPositions[base + 1] = ry;
        rainPositions[base + 2] = rz;
        rainPositions[base + 3] = rx + 0.08;
        rainPositions[base + 4] = ry + 0.85;
        rainPositions[base + 5] = rz;
      }
      rAttr.needsUpdate = true;

      // Subtle low street mist drift
      for (let i = 0; i < mistSprites.length; i++) {
        mistSprites[i].position.x += Math.sin(now * 0.0003 + i) * 0.006;
      }

      // Update active Vanguard(s)
      const activeCount = cfg.convoyStressTest ? vanguards.length : 1;
      for (let i = 0; i < activeCount; i++) {
        const vg = vanguards[i];
        const effectiveState: VanguardState =
          cfg.convoyStressTest && cfg.vanguardState === 'IDLE'
            ? i % 3 === 0
              ? 'FIRE_SALVO'
              : 'ADVANCE'
            : cfg.vanguardState;

        vg.update(dt, effectiveState, {
          driveSpeed: cfg.driveSpeed * (i === 0 ? 1.0 : 0.85 + (i % 4) * 0.08),
          turretSpeed: cfg.turretSpeed,
          getGroundHeight,
          cursorTarget: cfg.vanguardState === 'FOLLOW_CURSOR' ? cursorWorld : null,
          fireTarget: fireTargetVec,
          patrolCenter: convoyCenters[i],
          patrolRadius: i === 0 ? 11.5 : 8.5 + (i % 3) * 3.0,
          phaseOffset: (i / CONVOY_SIZE) * Math.PI * 2,
          shieldEnabled: cfg.shieldEnabled,
        });
      }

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
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      controls.dispose();
      for (const vg of vanguards) vg.dispose();
      postFx?.dispose();
      envTex.dispose();
      asphalt.map.dispose();
      asphalt.roughnessMap.dispose();
      asphalt.bumpMap.dispose();
      facadeTex.dispose();
      mistTex.dispose();
      rainGeo.dispose();
      rainMat.dispose();
      groundGeo.dispose();
      groundMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#060a12] select-none">
      <div
        ref={containerRef}
        data-testid="vanguard-canvas"
        className="absolute inset-0 w-full h-full"
      />

      {/* Top-Left Unit Spec Identification Badge */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1.5">
        <div className="aegis-panel px-4 py-2.5 flex flex-col gap-0.5">
          <div className="font-display text-sm sm:text-base font-bold tracking-[0.2em] text-white uppercase">
            VANGUARD — BLINDÉ AUTONOME PIRATÉ
          </div>
          <div className="font-mono-num text-[11px] tracking-[0.12em] text-rose-200/95 flex items-center gap-2 flex-wrap">
            <span className="text-[#FF2A4B] font-semibold">280 PV</span>
            <span className="text-slate-500">|</span>
            <span className="text-amber-300">TERRESTRE LOURD · BOUCLIER HEX</span>
            <span className="text-slate-500">|</span>
            <span className="text-cyan-200">{STATE_LABELS[vanguardState]}</span>
          </div>
        </div>
      </div>

      {/* Top-Right Return Button */}
      <button
        type="button"
        onClick={onBack}
        className="fixed top-4 right-4 z-20 aegis-panel px-4 py-2 font-display text-xs tracking-[0.16em] uppercase text-cyan-200 hover:text-white hover:border-[#00F0FF] cursor-pointer transition-colors"
      >
        ← RETOUR PROTOCOLE AEGIS
      </button>

      {/* Compact Collapsible Bottom Smoked-Glass HUD Controls Dock */}
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1.5 w-[min(96vw,960px)]">
        <button
          type="button"
          onClick={() => setControlsCollapsed((c) => !c)}
          className="aegis-panel px-3 py-1 font-mono-num text-[10px] tracking-[0.18em] uppercase text-slate-300 hover:text-white cursor-pointer"
        >
          {controlsCollapsed ? '▲ AFFICHER CONTRÔLES' : '▼ MASQUER CONTRÔLES'}
        </button>

        {!controlsCollapsed && (
          <div className="aegis-panel w-full px-3.5 py-3 flex flex-col gap-2.5">
            {/* 6 Action Buttons */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                data-vanguard-state="IDLE"
                onClick={() => setVanguardState('IDLE')}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  vanguardState === 'IDLE'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                }`}
              >
                IDLE
              </button>

              <button
                type="button"
                data-vanguard-state="ADVANCE"
                onClick={() => setVanguardState('ADVANCE')}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  vanguardState === 'ADVANCE'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                }`}
              >
                ADVANCE
              </button>

              <button
                type="button"
                data-vanguard-state="FIRE_SALVO"
                onClick={() => {
                  setVanguardState('FIRE_SALVO');
                  setFireNonce((n) => n + 1);
                }}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  vanguardState === 'FIRE_SALVO'
                    ? 'bg-[#FF2A4B]/30 border-[#FF2A4B] text-white shadow-[0_0_16px_rgba(255,42,75,0.45)]'
                    : 'bg-[#2a0b12]/80 border-rose-500/50 text-rose-200 hover:border-[#FF2A4B] hover:text-white'
                }`}
              >
                FIRE CANNON
              </button>

              <button
                type="button"
                data-vanguard-state="SHIELD_IMPACT"
                onClick={() => {
                  setShieldEnabled(true);
                  setVanguardState('SHIELD_IMPACT');
                  setShieldHitNonce((n) => n + 1);
                }}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  vanguardState === 'SHIELD_IMPACT'
                    ? 'bg-cyan-400/25 border-[#00F0FF] text-white shadow-[0_0_16px_rgba(0,240,255,0.4)]'
                    : 'bg-[#0b1828]/85 border-cyan-500/45 text-cyan-200 hover:border-[#00F0FF] hover:text-white'
                }`}
              >
                TEST SHIELD HIT
              </button>

              <button
                type="button"
                data-vanguard-shield-toggle="true"
                onClick={() => setShieldEnabled((v) => !v)}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  shieldEnabled
                    ? 'bg-[#FF2A4B]/20 border-[#FF2A4B]/80 text-rose-100 hover:text-white'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-400 hover:border-rose-400/70 hover:text-white'
                }`}
              >
                TOGGLE SHIELD · {shieldEnabled ? 'ON' : 'OFF'}
              </button>

              <button
                type="button"
                data-vanguard-state="FOLLOW_CURSOR"
                onClick={() => setVanguardState('FOLLOW_CURSOR')}
                className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  vanguardState === 'FOLLOW_CURSOR'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                }`}
              >
                FOLLOW CURSOR
              </button>
            </div>

            {/* Sliders + Convoy Stress Test (×10) */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-700/50">
              <div className="flex items-center gap-2.5 min-w-[200px] flex-1">
                <label
                  htmlFor="vanguard-drive-speed"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  Drive Speed
                </label>
                <input
                  id="vanguard-drive-speed"
                  type="range"
                  min={0.4}
                  max={2.2}
                  step={0.1}
                  value={driveSpeed}
                  onChange={(e) => setDriveSpeed(Number(e.target.value))}
                  aria-label={`Drive Speed ${driveSpeed.toFixed(1)}×`}
                  className="flex-1 accent-[#00F0FF] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-cyan-200 w-9 text-right">
                  {driveSpeed.toFixed(1)}×
                </span>
              </div>

              <div className="flex items-center gap-2.5 min-w-[200px] flex-1">
                <label
                  htmlFor="vanguard-turret-speed"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  Turret Rotation Speed
                </label>
                <input
                  id="vanguard-turret-speed"
                  type="range"
                  min={0.4}
                  max={2.4}
                  step={0.1}
                  value={turretSpeed}
                  onChange={(e) => setTurretSpeed(Number(e.target.value))}
                  aria-label={`Turret Rotation Speed ${turretSpeed.toFixed(1)}×`}
                  className="flex-1 accent-[#FF2A4B] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-rose-200 w-9 text-right">
                  {turretSpeed.toFixed(1)}×
                </span>
              </div>

              <button
                type="button"
                data-vanguard-convoy="true"
                onClick={() => setConvoyStressTest((v) => !v)}
                className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer whitespace-nowrap ${
                  convoyStressTest
                    ? 'bg-[#FF2A4B]/25 border-[#FF2A4B] text-rose-100'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-300 hover:border-[#FF2A4B]/70 hover:text-white'
                }`}
              >
                CONVOY STRESS TEST (×10) · {convoyStressTest ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
