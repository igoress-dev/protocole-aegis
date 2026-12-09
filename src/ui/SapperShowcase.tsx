import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import { SapperModel, type SapperState } from '../entities/SapperModel';

interface SapperShowcaseProps {
  onBack: () => void;
}

const STATE_LABELS: Record<SapperState, string> = {
  IDLE: 'VEILLE TACTIQUE · ARCS TESLA',
  WALK: 'AVANCE QUADRUPÈDE IK · RUE',
  EMP_DISCHARGE: 'SURCHARGE & DÉCHARGE EMP ANTI-TOURELLE',
  SHORT_CIRCUIT: 'COURT-CIRCUIT / RÉACTION IMPACT',
  FOLLOW_CURSOR: 'POURSUITE CURSEUR AU SOL',
  HOVER_LEAP: 'MARCHE + SAUTS HYDRAULIQUES',
};

function createWetAsphaltTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  // Base dark wet asphalt
  cCtx.fillStyle = '#12161E';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#8A8A8A';
  rCtx.fillRect(0, 0, size, size);

  // Subtle asphalt grit & rain puddles (low roughness = bright mirror-like puddle patches)
  let seed = 4819;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 1200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const g = 14 + Math.floor(rand() * 20);
    cCtx.fillStyle = `rgb(${g}, ${g + 4}, ${g + 10})`;
    cCtx.fillRect(x, y, 2 + rand() * 3, 2 + rand() * 3);
  }

  // Glossy rainwater puddles (darker roughness = smoother/shinier!)
  for (let p = 0; p < 24; p++) {
    const px = rand() * size;
    const py = rand() * size;
    const pr = 22 + rand() * 58;
    const grad = rCtx.createRadialGradient(px, py, 2, px, py, pr);
    grad.addColorStop(0, '#141414');
    grad.addColorStop(0.6, '#262626');
    grad.addColorStop(1, 'rgba(138,138,138,0)');
    rCtx.fillStyle = grad;
    rCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);

    const cGrad = cCtx.createRadialGradient(px, py, 2, px, py, pr);
    cGrad.addColorStop(0, 'rgba(8, 12, 18, 0.55)');
    cGrad.addColorStop(1, 'rgba(18, 22, 30, 0)');
    cCtx.fillStyle = cGrad;
    cCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }

  // Subtle worn intersection road markings
  cCtx.fillStyle = 'rgba(185, 198, 215, 0.24)';
  cCtx.fillRect(size * 0.485, 0, size * 0.03, size);
  cCtx.fillRect(0, size * 0.485, size, size * 0.03);

  // Crosswalk stripes near edge
  cCtx.fillStyle = 'rgba(205, 214, 226, 0.18)';
  for (let s = 24; s < size - 24; s += 38) {
    cCtx.fillRect(s, size * 0.14, 20, 48);
    cCtx.fillRect(s, size * 0.76, 20, 48);
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 3);

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(3, 3);

  return { map, roughnessMap };
}

function createFacadeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0B101A';
  ctx.fillRect(0, 0, 256, 512);

  let seed = 8291;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 16; y < 496; y += 20) {
    for (let x = 14; x < 242; x += 22) {
      if (rand() < 0.26) {
        const cyan = rand() < 0.65;
        ctx.fillStyle = cyan
          ? `rgba(80, 175, 235, ${0.28 + rand() * 0.45})`
          : `rgba(245, 175, 95, ${0.22 + rand() * 0.4})`;
        ctx.fillRect(x, y, 12, 10);
      } else {
        ctx.fillStyle = 'rgba(22, 32, 48, 0.55)';
        ctx.fillRect(x, y, 12, 10);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function SapperShowcase({ onBack }: SapperShowcaseProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [sapperState, setSapperState] = useState<SapperState>('IDLE');
  const [walkSpeed, setWalkSpeed] = useState(1.0);
  const [arcIntensity, setArcIntensity] = useState(1.2);
  const [squadStressTest, setSquadStressTest] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [actionNonce, setActionNonce] = useState(0);
  const [turretStatus, setTurretStatus] = useState<'ONLINE' | 'EMP DISABLED'>('ONLINE');

  const stateRef = useRef({
    sapperState,
    walkSpeed,
    arcIntensity,
    squadStressTest,
    actionNonce,
  });
  stateRef.current = {
    sapperState,
    walkSpeed,
    arcIntensity,
    squadStressTest,
    actionNonce,
  };

  const setTurretStatusRef = useRef(setTurretStatus);
  setTurretStatusRef.current = setTurretStatus;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();

    // 1. Scene & Atmospheric Night Street Fog
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060a12);
    scene.fog = new THREE.FogExp2(0x070c17, 0.017);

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
    scene.environmentIntensity = 1.08;

    // 3. Camera & OrbitControls (Hero low 3/4 street angle matching reference image!)
    const camera = new THREE.PerspectiveCamera(
      44,
      Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1),
      0.2,
      260
    );
    camera.position.set(6.2, 3.1, 8.6);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.minDistance = 4.2;
    controls.maxDistance = 48;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.target.set(0.2, 1.85, -0.2);
    controls.update();

    // 4. pmndrs Selective HDR Bloom + Vignette
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 0.96,
      bloomThreshold: 0.94,
      bloomRadius: 0.72,
      vignetteDarkness: 0.44,
    });

    // 5. Cool-Blue Moonlight Rim + Front Streetlamp Fill
    const hemiLight = new THREE.HemisphereLight(0x88b8f0, 0x101722, 1.35);
    scene.add(hemiLight);

    const moonKey = new THREE.DirectionalLight(0xc2e0ff, 2.25);
    moonKey.position.set(16, 26, 20);
    scene.add(moonKey);

    const frontFill = new THREE.DirectionalLight(0x7cb8ff, 1.35);
    frontFill.position.set(-10, 8, 16);
    scene.add(frontFill);

    const rimLight = new THREE.DirectionalLight(0x52c2ff, 1.75);
    rimLight.position.set(-22, 16, -18);
    scene.add(rimLight);

    // 6. Wet Urban Street Intersection & Reflections
    const asphalt = createWetAsphaltTextures();
    const groundMat = new THREE.MeshStandardMaterial({
      map: asphalt.map,
      roughnessMap: asphalt.roughnessMap,
      roughness: 0.42,
      metalness: 0.36,
    });
    const groundMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(140, 140),
      groundMat
    );
    groundMesh.rotation.x = -Math.PI / 2;
    scene.add(groundMesh);

    // Concrete Sidewalk Curbs framing the wet intersection
    const curbMat = new THREE.MeshStandardMaterial({
      color: 0x1a202c,
      roughness: 0.78,
      metalness: 0.16,
    });
    const facadeTex = createFacadeTexture();
    const bldgMat = new THREE.MeshStandardMaterial({
      color: 0x121926,
      map: facadeTex,
      emissive: 0x263c5a,
      emissiveMap: facadeTex,
      emissiveIntensity: 0.65,
      roughness: 0.62,
      metalness: 0.35,
    });

    const corners: Array<[number, number]> = [
      [-26, -26],
      [26, -26],
      [-26, 26],
      [26, 26],
    ];
    const lampBulbMat = new THREE.MeshBasicMaterial({ color: 0xcbe8ff });
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x262d38,
      roughness: 0.5,
      metalness: 0.75,
    });

    for (const [cx, cz] of corners) {
      const sidewalk = new THREE.Mesh(
        new THREE.BoxGeometry(28, 0.36, 28),
        curbMat
      );
      sidewalk.position.set(cx, 0.18, cz);
      scene.add(sidewalk);

      const tower = new THREE.Mesh(
        new THREE.BoxGeometry(20, 38, 20),
        bldgMat
      );
      tower.position.set(cx + Math.sign(cx) * 3, 19, cz + Math.sign(cz) * 3);
      scene.add(tower);

      // Streetlamp pole on inner sidewalk corner
      const lx = cx - Math.sign(cx) * 12;
      const lz = cz - Math.sign(cz) * 12;
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.16, 9.5, 8),
        poleMat
      );
      pole.position.set(lx, 4.75, lz);
      scene.add(pole);

      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(2.2, 0.14, 0.14),
        poleMat
      );
      arm.position.set(lx - Math.sign(cx) * 0.9, 9.3, lz);
      scene.add(arm);

      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 8, 6),
        lampBulbMat
      );
      bulb.position.set(lx - Math.sign(cx) * 1.9, 9.15, lz);
      scene.add(bulb);

      // Subtle glowing cyber-noir vertical neon strip on corner towers
      if (cz < 0) {
        const neonMat = new THREE.MeshBasicMaterial({
          color: cx < 0 ? 0x00d8ff : 0xe024ff,
          transparent: true,
          opacity: 0.78,
        });
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 6.2), neonMat);
        sign.position.set(
          cx - Math.sign(cx) * 7.2,
          9.5,
          cz + 10.2
        );
        scene.add(sign);
      }
    }

    // Subtle atmospheric street mist sprites
    const mistCanvas = document.createElement('canvas');
    mistCanvas.width = 128;
    mistCanvas.height = 128;
    const mCtx = mistCanvas.getContext('2d')!;
    const mGrad = mCtx.createRadialGradient(64, 64, 4, 64, 64, 58);
    mGrad.addColorStop(0, 'rgba(90, 130, 180, 0.22)');
    mGrad.addColorStop(0.6, 'rgba(40, 68, 108, 0.08)');
    mGrad.addColorStop(1, 'rgba(10, 18, 32, 0)');
    mCtx.fillStyle = mGrad;
    mCtx.fillRect(0, 0, 128, 128);
    const mistTex = new THREE.CanvasTexture(mistCanvas);

    for (let m = 0; m < 14; m++) {
      const mat = new THREE.SpriteMaterial({
        map: mistTex,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const sp = new THREE.Sprite(mat);
      const a = (m / 14) * Math.PI * 2;
      const r = 13 + (m % 3) * 7;
      sp.position.set(Math.cos(a) * r, 2.2 + (m % 2) * 1.6, Math.sin(a) * r);
      sp.scale.set(22, 8.5, 1);
      scene.add(sp);
    }

    // 7. Mock Glowing Cyan AEGIS Gatling Turret (EMP Disruption Target!)
    const turretPos = new THREE.Vector3(6.8, 0, -2.4);
    const turretGroup = new THREE.Group();
    turretGroup.position.copy(turretPos);
    scene.add(turretGroup);

    const turretMetalMat = new THREE.MeshStandardMaterial({
      color: 0x1e2b3c,
      roughness: 0.42,
      metalness: 0.78,
    });
    const turretCyanMat = new THREE.MeshStandardMaterial({
      color: 0x052836,
      emissive: 0x00f0ff,
      emissiveIntensity: 3.2,
      roughness: 0.25,
    });
    const turretBaseRingMat = new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const tPedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(1.15, 1.45, 0.72, 16),
      turretMetalMat
    );
    tPedestal.position.y = 0.36;
    turretGroup.add(tPedestal);

    const tBaseRing = new THREE.Mesh(
      new THREE.RingGeometry(1.75, 2.02, 36),
      turretBaseRingMat
    );
    tBaseRing.rotation.x = -Math.PI / 2;
    tBaseRing.position.y = 0.06;
    turretGroup.add(tBaseRing);

    const turretHead = new THREE.Group();
    turretHead.position.y = 1.15;
    turretGroup.add(turretHead);

    const tHousing = new THREE.Mesh(
      new THREE.BoxGeometry(1.32, 0.86, 1.56),
      turretMetalMat
    );
    turretHead.add(tHousing);

    const tCoreStrip = new THREE.Mesh(
      new THREE.BoxGeometry(1.38, 0.16, 1.15),
      turretCyanMat
    );
    tCoreStrip.position.y = 0.18;
    turretHead.add(tCoreStrip);

    // Twin Gatling barrels
    for (const bx of [-0.3, 0.3]) {
      const barrel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.13, 1.65, 10),
        turretMetalMat
      );
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(bx, 0.05, 1.25);
      turretHead.add(barrel);

      const muzzle = new THREE.Mesh(
        new THREE.CylinderGeometry(0.13, 0.13, 0.16, 10),
        turretCyanMat
      );
      muzzle.rotation.x = Math.PI / 2;
      muzzle.position.set(bx, 0.05, 2.02);
      turretHead.add(muzzle);
    }

    const turretLight = new THREE.PointLight(0x00f0ff, 12, 14, 1.6);
    turretLight.position.set(0, 1.8, 0);
    turretGroup.add(turretLight);

    // Magenta EMP Static Arcs that crackle over the turret when disrupted!
    const turretStaticLines: Array<{ line: THREE.Line; pos: Float32Array }> = [];
    for (let s = 0; s < 4; s++) {
      const pos = new Float32Array(8 * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.LineBasicMaterial({
        color: s % 2 === 0 ? 0xe024ff : 0xff2a4b,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
      });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      turretGroup.add(line);
      turretStaticLines.push({ line, pos });
    }

    let turretDisabledTimer = 0;

    // 8. Cursor Target Ring on Ground Plane for FOLLOW_CURSOR
    const cursorRing = new THREE.Mesh(
      new THREE.RingGeometry(0.95, 1.22, 32),
      new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    cursorRing.rotation.x = -Math.PI / 2;
    cursorRing.position.y = 0.08;
    cursorRing.visible = false;
    scene.add(cursorRing);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    const cursorWorld = new THREE.Vector3(0, 0, 4);
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    // 9. Pre-allocate Squad Pool of 12 Sappers (1 Hero Lead + 11 Squadmates for ×12 Stress Test)
    const SQUAD_SIZE = 12;
    const sappers: SapperModel[] = [];
    const getStreetHeight = (x: number, z: number) => {
      // Subtle realistic street crown & gentle undulation
      const crown = Math.max(0, 0.14 - Math.min(Math.abs(x), Math.abs(z)) * 0.008);
      return crown;
    };

    for (let i = 0; i < SQUAD_SIZE; i++) {
      const isLead = i === 0;
      const sapper = new SapperModel({
        scale: isLead ? 1.05 : 0.92,
        enablePointLight: isLead || i < 3,
        arcCount: isLead ? 9 : 6,
        maxSparks: isLead ? 48 : 16,
      });

      if (isLead) {
        sapper.position.set(-1.4, getStreetHeight(-1.4, 0.8), 0.8);
        sapper.yaw = -0.58;
      } else {
        const ring = i <= 6 ? 1 : 2;
        const idxInRing = ring === 1 ? i - 1 : i - 7;
        const countInRing = ring === 1 ? 6 : 5;
        const ang = (idxInRing / countInRing) * Math.PI * 2 + ring * 0.45;
        const rad = ring === 1 ? 8.5 : 14.5;
        const sx = Math.cos(ang) * rad;
        const sz = Math.sin(ang) * rad;
        sapper.position.set(sx, getStreetHeight(sx, sz), sz);
        sapper.yaw = ang + Math.PI * 0.5;
      }
      sapper.resetLegPlanting(getStreetHeight);
      scene.add(sapper.group);
      scene.add(sapper.fxWorldGroup);

      if (!isLead) {
        sapper.group.visible = false;
        sapper.fxWorldGroup.visible = false;
      }
      sappers.push(sapper);
    }

    let lastActionNonce = stateRef.current.actionNonce;
    let lastSquadMode = stateRef.current.squadStressTest;
    let lastTurretOnline = true;
    let disposed = false;
    let frameId = 0;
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

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      totalTime += dt;

      const cfg = stateRef.current;

      // Toggle Squad Stress Test (×12) visibility & pull camera out to frame all 12 Sappers
      if (cfg.squadStressTest !== lastSquadMode) {
        lastSquadMode = cfg.squadStressTest;
        for (let i = 1; i < sappers.length; i++) {
          sappers[i].group.visible = cfg.squadStressTest;
          sappers[i].fxWorldGroup.visible = cfg.squadStressTest;
          if (cfg.squadStressTest) {
            sappers[i].resetLegPlanting(getStreetHeight);
          }
        }
        if (cfg.squadStressTest) {
          camera.position.set(16, 15, 22);
          controls.target.set(0, 1.5, 0);
        } else {
          camera.position.set(7.4, 3.8, 9.2);
          controls.target.set(0.6, 1.8, 0.0);
        }
        controls.update();
      }

      // Re-trigger EMP blast or Hover Leap cleanly on repeated button clicks
      if (cfg.actionNonce !== lastActionNonce) {
        lastActionNonce = cfg.actionNonce;
        const count = cfg.squadStressTest ? sappers.length : 1;
        for (let i = 0; i < count; i++) {
          if (cfg.sapperState === 'EMP_DISCHARGE') {
            sappers[i].triggerEmpDischarge();
          } else if (cfg.sapperState === 'HOVER_LEAP') {
            sappers[i].triggerHoverLeap();
          }
        }
        if (cfg.sapperState === 'EMP_DISCHARGE' && !cfg.squadStressTest) {
          // Frame both the crouching Sapper and the nearby cyan mock turret for the blast!
          camera.position.set(4.5, 6.2, 14.5);
          controls.target.set(2.4, 1.6, -0.5);
          controls.update();
        }
      }

      // Raycast cursor for FOLLOW_CURSOR mode
      if (cfg.sapperState === 'FOLLOW_CURSOR') {
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(groundPlane, cursorWorld)) {
          cursorWorld.x = THREE.MathUtils.clamp(cursorWorld.x, -16, 16);
          cursorWorld.z = THREE.MathUtils.clamp(cursorWorld.z, -16, 16);
        }
        cursorRing.visible = true;
        cursorRing.position.set(cursorWorld.x, 0.12, cursorWorld.z);
      } else {
        cursorRing.visible = false;
      }

      // Update active Sapper(s)
      const activeCount = cfg.squadStressTest ? sappers.length : 1;
      for (let i = 0; i < activeCount; i++) {
        const s = sappers[i];
        const effectiveState: SapperState =
          cfg.squadStressTest && cfg.sapperState === 'IDLE'
            ? 'WALK'
            : cfg.sapperState;

        s.update(dt, effectiveState, {
          walkSpeed: cfg.walkSpeed * (i === 0 ? 1.0 : 0.88 + (i % 4) * 0.07),
          arcIntensity: cfg.arcIntensity,
          getGroundHeight: getStreetHeight,
          cursorTarget: cfg.sapperState === 'FOLLOW_CURSOR' ? cursorWorld : null,
          patrolRadius: i === 0 ? 7.2 : 8.5 + (i % 3) * 3.8,
          empTargetWorldPos: i === 0 ? turretPos : null,
          phaseOffset: (i / SQUAD_SIZE) * Math.PI * 2,
          onEmpDetonate: (origin, radius) => {
            if (origin.distanceTo(turretPos) <= radius + 4.5) {
              turretDisabledTimer = 3.8;
            }
          },
        });
      }

      // Update Mock Cyan Turret (normal tracking vs EMP short-circuited offline state!)
      if (turretDisabledTimer > 0) {
        turretDisabledTimer = Math.max(0, turretDisabledTimer - dt);
        if (lastTurretOnline) {
          lastTurretOnline = false;
          setTurretStatusRef.current('EMP DISABLED');
        }
        turretCyanMat.emissive.setHex(0xe024ff);
        turretCyanMat.emissiveIntensity =
          Math.random() > 0.6 ? 2.4 : 0.15;
        turretBaseRingMat.color.setHex(0xff2a4b);
        turretBaseRingMat.opacity = 0.2 + Math.random() * 0.25;
        turretLight.color.setHex(0xe024ff);
        turretLight.intensity = Math.random() > 0.55 ? 8 : 0.5;
        // Droop & twitch barrels offline
        turretHead.rotation.x = 0.34 + (Math.random() - 0.5) * 0.08;
        turretHead.rotation.z = (Math.random() - 0.5) * 0.12;

        // Crackle EMP static arcs across the disabled turret
        for (const arc of turretStaticLines) {
          arc.line.visible = true;
          const p = arc.pos;
          const a0 = Math.random() * Math.PI * 2;
          const a1 = a0 + 1.5;
          for (let v = 0; v < 8; v++) {
            const t = v / 7;
            const env = Math.sin(t * Math.PI);
            p[v * 3] =
              THREE.MathUtils.lerp(Math.cos(a0) * 0.9, Math.cos(a1) * 1.1, t) +
              (Math.random() - 0.5) * 0.45 * env;
            p[v * 3 + 1] =
              0.8 + t * 1.1 + (Math.random() - 0.5) * 0.45 * env;
            p[v * 3 + 2] =
              THREE.MathUtils.lerp(Math.sin(a0) * 0.9, Math.sin(a1) * 1.1, t) +
              (Math.random() - 0.5) * 0.45 * env;
          }
          (arc.line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate =
            true;
        }
      } else {
        if (!lastTurretOnline) {
          lastTurretOnline = true;
          setTurretStatusRef.current('ONLINE');
        }
        turretCyanMat.emissive.setHex(0x00f0ff);
        turretCyanMat.emissiveIntensity = 3.2 + Math.sin(totalTime * 4) * 0.4;
        turretBaseRingMat.color.setHex(0x00f0ff);
        turretBaseRingMat.opacity = 0.65;
        turretLight.color.setHex(0x00f0ff);
        turretLight.intensity = 12;
        // Smoothly track toward the lead Sapper
        const dx = sappers[0].position.x - turretPos.x;
        const dz = sappers[0].position.z - turretPos.z;
        const aimYaw = Math.atan2(dx, dz);
        turretHead.rotation.y +=
          (aimYaw - turretHead.rotation.y) * Math.min(1, dt * 3.5);
        turretHead.rotation.x *= Math.exp(-6 * dt);
        turretHead.rotation.z *= Math.exp(-6 * dt);
        for (const arc of turretStaticLines) arc.line.visible = false;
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
      for (const s of sappers) s.dispose();
      postFx?.dispose();
      envTex.dispose();
      asphalt.map.dispose();
      asphalt.roughnessMap.dispose();
      facadeTex.dispose();
      mistTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  const selectState = (next: SapperState) => {
    setSapperState(next);
    setActionNonce((n) => n + 1);
  };

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#060a12] select-none">
      <div ref={containerRef} className="absolute inset-0 w-full h-full" />

      {/* Top-Left Unit Identification Badge */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1.5">
        <div className="aegis-panel px-4 py-2.5 flex flex-col gap-0.5">
          <div className="font-display text-sm sm:text-base font-bold tracking-[0.2em] text-white uppercase">
            SAPPER — UNITÉ EMP OBSIDIAN
          </div>
          <div className="font-mono-num text-[11px] tracking-[0.12em] text-fuchsia-300/95 flex items-center gap-2 flex-wrap">
            <span className="text-[#FF2A4B] font-semibold">110 PV</span>
            <span className="text-slate-500">|</span>
            <span className="text-amber-300">QUADRUPÈDE IK + SAUTS</span>
            <span className="text-slate-500">|</span>
            <span className="text-cyan-200">{STATE_LABELS[sapperState]}</span>
          </div>
        </div>

        {/* Live Mock Turret EMP Status Indicator */}
        <div className="aegis-panel px-3 py-1.5 w-fit flex items-center gap-2 font-mono-num text-[10px] tracking-[0.14em] uppercase">
          <span
            className={`inline-block w-2 h-2 ${
              turretStatus === 'ONLINE'
                ? 'bg-[#00F0FF]'
                : 'bg-[#E024FF] animate-pulse'
            }`}
          />
          <span className="text-slate-300">TOURELLE CIBLE AEGIS :</span>
          <span
            className={
              turretStatus === 'ONLINE'
                ? 'text-[#00F0FF] font-semibold'
                : 'text-[#E024FF] font-bold'
            }
          >
            {turretStatus === 'ONLINE' ? 'ACTIVE' : 'COURT-CIRCUITÉE (EMP)'}
          </span>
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

      {/* Bottom Compact Smoked-Glass Interactive Controls Dock */}
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1.5 w-[min(96vw,900px)]">
        <button
          type="button"
          onClick={() => setControlsCollapsed((c) => !c)}
          className="aegis-panel px-3 py-1 font-mono-num text-[10px] tracking-[0.18em] uppercase text-slate-300 hover:text-white cursor-pointer"
        >
          {controlsCollapsed ? '▲ AFFICHER CONTRÔLES' : '▼ MASQUER CONTRÔLES'}
        </button>

        {!controlsCollapsed && (
          <div className="aegis-panel w-full px-3.5 py-3 flex flex-col gap-2.5">
            {/* State Action Buttons */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {(
                [
                  { id: 'IDLE', label: 'IDLE' },
                  { id: 'WALK', label: 'WALK' },
                  { id: 'EMP_DISCHARGE', label: 'TRIGGER EMP BLAST' },
                  { id: 'SHORT_CIRCUIT', label: 'SHORT CIRCUIT' },
                  { id: 'FOLLOW_CURSOR', label: 'FOLLOW CURSOR' },
                  { id: 'HOVER_LEAP', label: 'SAUT' },
                ] as const
              ).map((btn) => {
                const active = sapperState === btn.id;
                const isEmp = btn.id === 'EMP_DISCHARGE';
                return (
                  <button
                    key={btn.id}
                    type="button"
                    data-sapper-state={btn.id}
                    onClick={() => selectState(btn.id)}
                    className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                      active
                        ? isEmp
                          ? 'bg-[#E024FF]/30 border-[#E024FF] text-white shadow-[0_0_16px_rgba(224,36,255,0.45)]'
                          : 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                        : isEmp
                          ? 'bg-[#2a0a24]/80 border-fuchsia-500/50 text-fuchsia-200 hover:border-[#E024FF] hover:text-white'
                          : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                    }`}
                  >
                    {btn.label}
                  </button>
                );
              })}
            </div>

            {/* Sliders + Squad Stress Test (×12) */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-700/50">
              <div className="flex items-center gap-2.5 min-w-[200px] flex-1">
                <label
                  htmlFor="sapper-speed"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  Walk Speed
                </label>
                <input
                  id="sapper-speed"
                  type="range"
                  min={0.4}
                  max={2.0}
                  step={0.1}
                  value={walkSpeed}
                  onChange={(e) => setWalkSpeed(Number(e.target.value))}
                  aria-label={`Walk Speed ${walkSpeed.toFixed(1)}×`}
                  className="flex-1 accent-[#00F0FF] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-cyan-200 w-9 text-right">
                  {walkSpeed.toFixed(1)}×
                </span>
              </div>

              <div className="flex items-center gap-2.5 min-w-[200px] flex-1">
                <label
                  htmlFor="sapper-arcs"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  Arc Intensity
                </label>
                <input
                  id="sapper-arcs"
                  type="range"
                  min={0.4}
                  max={2.0}
                  step={0.1}
                  value={arcIntensity}
                  onChange={(e) => setArcIntensity(Number(e.target.value))}
                  aria-label={`Arc Intensity ${arcIntensity.toFixed(1)}×`}
                  className="flex-1 accent-[#E024FF] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-fuchsia-200 w-9 text-right">
                  {arcIntensity.toFixed(1)}×
                </span>
              </div>

              <button
                type="button"
                data-sapper-squad="true"
                onClick={() => setSquadStressTest((v) => !v)}
                className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer whitespace-nowrap ${
                  squadStressTest
                    ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-300 hover:border-amber-400/70 hover:text-white'
                }`}
              >
                SQUAD STRESS TEST (×12) · {squadStressTest ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
