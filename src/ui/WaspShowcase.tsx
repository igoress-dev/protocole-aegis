import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import { WaspModel, type WaspFlightState } from '../entities/WaspModel';

interface WaspShowcaseProps {
  onBack: () => void;
}

function createSkyscraperFacadeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#070c16';
  ctx.fillRect(0, 0, 128, 256);

  let s = 5197;
  const r = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  for (let row = 6; row < 248; row += 10) {
    for (let col = 6; col < 120; col += 12) {
      const v = r();
      if (v > 0.66) {
        const tint = r();
        ctx.fillStyle =
          tint > 0.72
            ? '#6ae6ff'
            : tint > 0.35
              ? '#b4cee8'
              : '#ffbd70';
        ctx.fillRect(col, row, 6, 4);
      } else {
        ctx.fillStyle = '#0f1726';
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

function createBillboardTexture(variant: 'cyan' | 'crimson' | 'amber'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  const pal =
    variant === 'cyan'
      ? { a: '#04182a', b: '#00a6d8', c: '#86f6ff' }
      : variant === 'crimson'
        ? { a: '#240710', b: '#d41638', c: '#ff6480' }
        : { a: '#241506', b: '#d47c12', c: '#ffd468' };

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, pal.a);
  grad.addColorStop(0.5, pal.b);
  grad.addColorStop(1, pal.a);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 256);

  ctx.strokeStyle = pal.c;
  ctx.lineWidth = 3;
  ctx.strokeRect(10, 12, 108, 232);

  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 6; i++) {
    ctx.fillRect(18, 124 + i * 18, 28 + ((i * 29) % 64), 7);
  }
  ctx.fillStyle = pal.c;
  ctx.beginPath();
  ctx.arc(64, 68, 24, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const STATE_LABELS: Record<WaspFlightState, string> = {
  ORBIT_SWOOP: 'ORBITE TACTIQUE HAUTE VITESSE',
  FIGURE_EIGHT: 'SLALOM ACROBATIQUE (FIGURE-8)',
  KAMIKAZE_DIVE: 'PIQUÉ KAMIKAZE VERROUILLÉ',
  BARREL_ROLL: 'TONNEAU ÉVASIF 360°',
  FOLLOW_CURSOR: 'POURSUITE CURSEUR 3D',
};

export function WaspShowcase({ onBack }: WaspShowcaseProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [flightState, setFlightState] = useState<WaspFlightState>('ORBIT_SWOOP');
  const [chaseCam, setChaseCam] = useState(true);
  const [airspeed, setAirspeed] = useState(1.0);
  const [bankAgg, setBankAgg] = useState(1.1);
  const [swarmStressTest, setSwarmStressTest] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const stateRef = useRef({
    flightState,
    chaseCam,
    airspeed,
    bankAgg,
    swarmStressTest,
    actionNonce: 0,
  });

  stateRef.current.flightState = flightState;
  stateRef.current.chaseCam = chaseCam;
  stateRef.current.airspeed = airspeed;
  stateRef.current.bankAgg = bankAgg;
  stateRef.current.swarmStressTest = swarmStressTest;

  const triggerState = (next: WaspFlightState) => {
    setFlightState(next);
    stateRef.current.actionNonce += 1;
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
    renderer.domElement.dataset.testid = 'wasp-showcase-canvas';
    container.appendChild(renderer.domElement);

    // 2. Elevated Night Skyline Scene, Mist & Cyber-Noir PMREM Environment
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050912);
    scene.fog = new THREE.FogExp2(0x08101e, 0.0068);

    const envTexture = createCyberNoirEnvironment(renderer, 'night');
    scene.environment = envTexture;

    // 3. Camera & Smooth OrbitControls
    const camera = new THREE.PerspectiveCamera(48, width / height, 0.4, 520);
    camera.position.set(16, 26, 36);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 20, 0);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 8;
    controls.maxDistance = 130;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();

    // 4. pmndrs Post-Processing: HDR HalfFloat + MipmapBlur Selective Bloom + Vignette + ACES Filmic
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 1.0,
      bloomThreshold: 0.96,
      bloomRadius: 0.72,
      vignetteDarkness: 0.44,
    });

    // 5. Cool-Blue Moonlight Rim Lighting + Front Fill
    const hemiLight = new THREE.HemisphereLight(0x6ba0e4, 0x0d1320, 1.12);
    scene.add(hemiLight);

    const moonKey = new THREE.DirectionalLight(0xb2d8ff, 2.05);
    moonKey.position.set(34, 62, 28);
    scene.add(moonKey);

    const rimLight = new THREE.DirectionalLight(0x52b6ff, 1.65);
    rimLight.position.set(-40, 32, -32);
    scene.add(rimLight);

    // 6. Stylized Night Skyscraper Skyline Shrouded in Mist + Central Target Beacon Rooftop
    const skylineGroup = new THREE.Group();
    const facadeTex = createSkyscraperFacadeTexture();
    const towerMat = new THREE.MeshStandardMaterial({
      color: 0x162134,
      map: facadeTex,
      emissive: 0x345276,
      emissiveMap: facadeTex,
      emissiveIntensity: 0.75,
      roughness: 0.54,
      metalness: 0.42,
    });

    const roofMat = new THREE.MeshStandardMaterial({
      color: 0x141b28,
      roughness: 0.62,
      metalness: 0.35,
    });

    const billCyan = createBillboardTexture('cyan');
    const billCrimson = createBillboardTexture('crimson');
    const billAmber = createBillboardTexture('amber');
    const billboardMats = [
      new THREE.MeshBasicMaterial({ map: billCyan }),
      new THREE.MeshBasicMaterial({ map: billCrimson }),
      new THREE.MeshBasicMaterial({ map: billAmber }),
    ];

    // Central dark rooftop landing & Kamikaze Target Beacon Pad at y = 0
    const centralRoof = new THREE.Mesh(
      new THREE.BoxGeometry(36, 48, 36),
      roofMat
    );
    centralRoof.position.set(0, -24, 0);
    skylineGroup.add(centralRoof);

    // Glowing Crimson Kamikaze Target Beacon on central rooftop
    const targetBeaconGroup = new THREE.Group();
    targetBeaconGroup.position.set(0, 0.12, 0);
    const beaconRingOuter = new THREE.Mesh(
      new THREE.RingGeometry(4.6, 5.2, 48),
      new THREE.MeshBasicMaterial({
        color: 0xff2a4b,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    beaconRingOuter.rotation.x = -Math.PI / 2;
    targetBeaconGroup.add(beaconRingOuter);

    const beaconRingInner = new THREE.Mesh(
      new THREE.RingGeometry(1.8, 2.3, 36),
      new THREE.MeshBasicMaterial({
        color: 0xffb830,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    beaconRingInner.rotation.x = -Math.PI / 2;
    targetBeaconGroup.add(beaconRingInner);

    const beaconPillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.45, 9, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xff2448,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    beaconPillar.position.y = 4.5;
    targetBeaconGroup.add(beaconPillar);
    scene.add(targetBeaconGroup);

    // Surrounding misty urban skyline canyons
    const aviationBeaconMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 0.15, 0.25),
    });
    let seed = 7321;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < 48; i++) {
      const ring = i < 20 ? 0 : 1;
      const ang = (i / (ring === 0 ? 20 : 28)) * Math.PI * 2 + (rand() - 0.5) * 0.18;
      const dist = ring === 0 ? 44 + rand() * 32 : 84 + rand() * 78;
      const w = 12 + rand() * 18;
      const d = 12 + rand() * 18;
      const h = (ring === 0 ? 34 : 58) + rand() * (ring === 0 ? 28 : 74);
      const topY = ring === 0 ? -10 + rand() * 20 : -4 + rand() * 34;

      const tower = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), towerMat);
      tower.position.set(
        Math.cos(ang) * dist,
        topY - h * 0.5,
        Math.sin(ang) * dist
      );
      skylineGroup.add(tower);

      // Red rooftop aviation warning strobe on tall towers
      if (i % 2 === 0) {
        const beacon = new THREE.Mesh(
          new THREE.SphereGeometry(0.32, 8, 6),
          aviationBeaconMat
        );
        beacon.position.set(tower.position.x, topY + 0.65, tower.position.z);
        skylineGroup.add(beacon);
      }

      // Holographic cyber-noir billboard on selected towers
      if (i % 5 === 0) {
        const sign = new THREE.Mesh(
          new THREE.PlaneGeometry(w * 0.52, 14 + rand() * 10),
          billboardMats[i % billboardMats.length]
        );
        sign.position.set(
          tower.position.x * 0.87,
          topY - 9,
          tower.position.z * 0.87
        );
        sign.lookAt(0, sign.position.y, 0);
        skylineGroup.add(sign);
      }
    }
    scene.add(skylineGroup);

    // 7. Atmospheric Mist Layer Blanketing the Lower Skyscraper Canyons
    const mistCanvas = document.createElement('canvas');
    mistCanvas.width = 128;
    mistCanvas.height = 128;
    const mCtx = mistCanvas.getContext('2d')!;
    const mGrad = mCtx.createRadialGradient(64, 64, 4, 64, 64, 60);
    mGrad.addColorStop(0, 'rgba(110, 155, 208, 0.28)');
    mGrad.addColorStop(0.55, 'rgba(48, 82, 128, 0.12)');
    mGrad.addColorStop(1, 'rgba(12, 22, 40, 0)');
    mCtx.fillStyle = mGrad;
    mCtx.fillRect(0, 0, 128, 128);
    const mistTex = new THREE.CanvasTexture(mistCanvas);

    for (let i = 0; i < 24; i++) {
      const mat = new THREE.SpriteMaterial({
        map: mistTex,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const sp = new THREE.Sprite(mat);
      const a = (i / 24) * Math.PI * 2;
      const r = 18 + (i % 4) * 18;
      sp.position.set(Math.cos(a) * r, -2 + (i % 3) * 4, Math.sin(a) * r);
      sp.scale.set(42, 16, 1);
      scene.add(sp);
    }

    // 8. Cursor 3D Target Reticle for FOLLOW_CURSOR Mode
    const cursorRing = new THREE.Mesh(
      new THREE.RingGeometry(1.6, 2.05, 32),
      new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    cursorRing.rotation.x = -Math.PI / 2;
    cursorRing.visible = false;
    scene.add(cursorRing);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    const cursorWorld = new THREE.Vector3(0, 20, 0);
    const flightPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -20);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    // 9. Pre-allocate 30 Wasp Kamikaze Drone Swarm Pool (1 Hero Lead + 29 Wingmen for ×30 Stress Test)
    const SWARM_SIZE = 30;
    const wasps: WaspModel[] = [];
    for (let i = 0; i < SWARM_SIZE; i++) {
      const isLead = i === 0;
      const wasp = new WaspModel({
        scale: isLead ? 1.25 : 1.0,
        enablePointLight: isLead,
        enableRibbonTrails: true,
        trailSegments: isLead ? 42 : 18,
        enableSparks: isLead || i < 6,
      });
      const ang = (i / SWARM_SIZE) * Math.PI * 2;
      const r = isLead ? 24 : 18 + (i % 5) * 6;
      const alt = isLead ? 22 : 16 + (i % 6) * 4;
      wasp.position.set(Math.cos(ang) * r, alt, Math.sin(ang) * r);
      wasp.yaw = -ang;
      wasp.velocity.set(-Math.sin(ang) * 26, 0, Math.cos(ang) * 26);
      scene.add(wasp.group);
      scene.add(wasp.fxWorldGroup);

      if (!isLead) {
        wasp.group.visible = false;
        wasp.fxWorldGroup.visible = false;
      }
      wasps.push(wasp);
    }

    // Pre-warm lead Wasp trails slightly so hero screenshot opens with lush sweeping plasma ribbons
    for (let step = 0; step < 18; step++) {
      wasps[0].update(0.032, 'ORBIT_SWOOP', {
        airspeed: 1.0,
        bankAggressiveness: 1.1,
        orbitRadius: 24,
        cruiseAltitude: 21,
        groundY: 0,
      });
    }

    // Snap chase camera into an ultra-cinematic 3/4 rear-side hero pursuit angle immediately
    const lead = wasps[0];
    const chaseTargetPos = new THREE.Vector3();
    const chaseLookAt = new THREE.Vector3();
    const diveBeaconPos = new THREE.Vector3(0, 0.25, 0);
    const originVec = new THREE.Vector3(0, 0, 0);
    const tmpVec = new THREE.Vector3();
    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();

    const computeChasePose = (w: WaspModel, outCam: THREE.Vector3, outLook: THREE.Vector3) => {
      forwardVec.copy(w.velocity);
      if (forwardVec.lengthSq() < 0.1) {
        forwardVec.set(Math.sin(w.yaw), 0, Math.cos(w.yaw));
      } else {
        forwardVec.normalize();
      }
      rightVec.set(-forwardVec.z, 0, forwardVec.x).normalize();

      // Dynamic 3/4 side-wing chase offset showcasing exposed crimson warhead nose, delta silhouette & glowing dual trails!
      outCam
        .copy(w.position)
        .addScaledVector(forwardVec, -5.8)
        .addScaledVector(rightVec, 8.6);
      outCam.y = Math.max(4.5, w.position.y + 2.6);

      outLook.copy(w.position).addScaledVector(forwardVec, 1.4);
    };

    computeChasePose(lead, camera.position, controls.target);
    camera.lookAt(controls.target);

    let lastActionNonce = stateRef.current.actionNonce;
    let lastSwarmMode = stateRef.current.swarmStressTest;
    let lastChaseMode = stateRef.current.chaseCam;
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

      // Sync Swarm Stress Test (×30) visibility & panoramic framing
      if (cfg.swarmStressTest !== lastSwarmMode) {
        lastSwarmMode = cfg.swarmStressTest;
        for (let i = 1; i < wasps.length; i++) {
          wasps[i].group.visible = cfg.swarmStressTest;
          wasps[i].fxWorldGroup.visible = cfg.swarmStressTest;
          wasps[i].resetTrails();
          if (cfg.swarmStressTest) {
            const ang = (i / wasps.length) * Math.PI * 2;
            const rad = 18 + (i % 5) * 6;
            wasps[i].position.set(
              Math.cos(ang) * rad,
              15 + (i % 6) * 4,
              Math.sin(ang) * rad
            );
            wasps[i].velocity.set(-Math.sin(ang) * 28, 0, Math.cos(ang) * 28);
          }
        }
        if (cfg.swarmStressTest && !cfg.chaseCam) {
          camera.position.set(0, 44, 58);
          controls.target.set(0, 18, 0);
          controls.update();
        }
      }

      // When user explicitly clicks BARREL ROLL or KAMIKAZE DIVE again, re-trigger cleanly
      if (cfg.actionNonce !== lastActionNonce) {
        lastActionNonce = cfg.actionNonce;
        const activeCount = cfg.swarmStressTest ? wasps.length : 1;
        for (let i = 0; i < activeCount; i++) {
          if (cfg.flightState === 'BARREL_ROLL') {
            wasps[i].triggerBarrelRoll();
          } else if (cfg.flightState === 'KAMIKAZE_DIVE') {
            wasps[i].startKamikazeDive();
          }
        }
        // Frame full rooftop beacon + dive trajectory when entering KAMIKAZE DIVE in orbit cam
        if (cfg.flightState === 'KAMIKAZE_DIVE' && !cfg.chaseCam) {
          camera.position.set(32, 26, 40);
          controls.target.set(0, 12, 0);
          controls.update();
        }
      }

      if (cfg.chaseCam !== lastChaseMode) {
        lastChaseMode = cfg.chaseCam;
        if (!cfg.chaseCam) {
          camera.position.set(
            cfg.swarmStressTest ? 0 : 30,
            cfg.swarmStressTest ? 44 : 26,
            cfg.swarmStressTest ? 58 : 40
          );
          controls.target.set(0, 14, 0);
          controls.update();
        }
      }

      // Raycast cursor target for FOLLOW_CURSOR mode
      if (cfg.flightState === 'FOLLOW_CURSOR') {
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(flightPlane, tmpVec)) {
          tmpVec.x = THREE.MathUtils.clamp(tmpVec.x, -42, 42);
          tmpVec.z = THREE.MathUtils.clamp(tmpVec.z, -42, 42);
          cursorWorld.set(tmpVec.x, 20, tmpVec.z);
        }
        cursorRing.visible = true;
        cursorRing.position.set(cursorWorld.x, 0.25, cursorWorld.z);
      } else {
        cursorRing.visible = false;
      }

      // Pulse Kamikaze target beacon ring on central rooftop
      const beaconPulse = 1 + Math.sin(totalTime * 4.2) * 0.08;
      beaconRingOuter.scale.setScalar(beaconPulse);
      beaconRingInner.rotation.z = totalTime * 1.4;

      // Update active Wasp(s)
      const activeCount = cfg.swarmStressTest ? wasps.length : 1;
      const activeList = cfg.swarmStressTest ? wasps : undefined;

      for (let i = 0; i < activeCount; i++) {
        const ringBand = i % 4;
        wasps[i].update(dt, cfg.flightState, {
          airspeed: cfg.airspeed * (i === 0 ? 1.0 : 0.92 + (i % 5) * 0.05),
          bankAggressiveness: cfg.bankAgg,
          center: originVec,
          orbitRadius: i === 0 ? 24 : 20 + ringBand * 7,
          cruiseAltitude: i === 0 ? 21 : 15 + (i % 5) * 4.5,
          groundY: 0,
          diveTarget: diveBeaconPos,
          cursorTarget: cfg.flightState === 'FOLLOW_CURSOR' ? cursorWorld : null,
          phaseOffset: (i / SWARM_SIZE) * Math.PI * 2,
          swarmNeighbors: activeList,
        });
      }

      // Camera update: smooth Chase Cam lock OR free OrbitControls
      if (cfg.chaseCam && lead.bodyGroup.visible) {
        computeChasePose(lead, chaseTargetPos, chaseLookAt);
        const camAlpha = 1 - Math.exp(-5.8 * dt);
        camera.position.lerp(chaseTargetPos, camAlpha);
        controls.target.lerp(chaseLookAt, 1 - Math.exp(-8.5 * dt));

        // Subtle dynamic FOV boost with Wasp speed
        const spd = lead.velocity.length();
        const targetFov = THREE.MathUtils.clamp(44 + spd * 0.22, 46, 64);
        if (Math.abs(camera.fov - targetFov) > 0.05) {
          camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-4.5 * dt));
          camera.updateProjectionMatrix();
        }
        camera.lookAt(controls.target);
      } else {
        if (Math.abs(camera.fov - 48) > 0.05) {
          camera.fov += (48 - camera.fov) * (1 - Math.exp(-5 * dt));
          camera.updateProjectionMatrix();
        }
        if (
          !cfg.swarmStressTest &&
          cfg.flightState === 'KAMIKAZE_DIVE' &&
          lead.bodyGroup.visible
        ) {
          tmpVec.copy(lead.position).multiplyScalar(0.45);
          tmpVec.y = Math.max(4, tmpVec.y + 2);
          controls.target.lerp(tmpVec, 1 - Math.exp(-3.2 * dt));
        }
        controls.update();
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
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      resizeObserver.disconnect();
      controls.dispose();
      for (const w of wasps) w.dispose();
      facadeTex.dispose();
      billCyan.dispose();
      billCrimson.dispose();
      billAmber.dispose();
      mistTex.dispose();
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
      data-testid="wasp-showcase-root"
    >
      {/* Fullscreen 3D Night Skyline Viewport */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Top-Left Minimal Unit Telemetry Lockup */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1">
        <div className="aegis-panel px-3.5 py-2 border-l-2 border-l-[#FF2A4B]">
          <div className="flex items-center gap-2">
            <span className="font-display text-xs sm:text-sm font-bold tracking-[0.2em] text-white">
              WASP — DRONE KAMIKAZE OBSIDIAN
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2.5 text-[10px] font-mono-num tracking-[0.12em] text-slate-300">
            <span className="text-[#FF2A4B] font-semibold">45 PV</span>
            <span className="text-slate-600">|</span>
            <span className="text-amber-300">OGIVE PLASMA EXPOSÉE</span>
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
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[min(95vw,890px)]">
        <div className="flex justify-center mb-1.5">
          <button
            type="button"
            onClick={() => setDockCollapsed((c) => !c)}
            className="aegis-panel px-3 py-0.5 font-mono-num text-[10px] tracking-[0.16em] uppercase text-slate-300 hover:text-white cursor-pointer"
          >
            {dockCollapsed ? '▲ AFFICHER CONTRÔLES WASP' : '▼ MASQUER CONTRÔLES'}
          </button>
        </div>

        {!dockCollapsed && (
          <div className="aegis-panel px-4 py-3 flex flex-col gap-2.5 shadow-[0_8px_36px_rgba(0,0,0,0.8)]">
            {/* Row 1: Flight State Buttons & Chase Cam Toggle */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {(
                [
                  { id: 'ORBIT_SWOOP', label: 'ORBIT' },
                  { id: 'FIGURE_EIGHT', label: 'SLALOM' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => triggerState(btn.id)}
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
                data-kamikaze-dive="true"
                onClick={() => {
                  setChaseCam(false);
                  triggerState('KAMIKAZE_DIVE');
                }}
                className={`px-3.5 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  flightState === 'KAMIKAZE_DIVE'
                    ? 'bg-[#FF2A4B]/30 border-[#FF2A4B] text-white'
                    : 'bg-[#220a12]/90 border-[#FF2A4B]/60 text-rose-200 hover:bg-[#FF2A4B]/25 hover:text-white'
                }`}
              >
                KAMIKAZE DIVE
              </button>

              <button
                type="button"
                data-barrel-roll="true"
                onClick={() => triggerState('BARREL_ROLL')}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  flightState === 'BARREL_ROLL'
                    ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-amber-400/60 hover:text-white'
                }`}
              >
                BARREL ROLL
              </button>

              <button
                type="button"
                onClick={() => {
                  setChaseCam(false);
                  triggerState('FOLLOW_CURSOR');
                }}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  flightState === 'FOLLOW_CURSOR'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-cyan-400/60 hover:text-white'
                }`}
              >
                FOLLOW CURSOR
              </button>

              <button
                type="button"
                data-chase-cam="true"
                onClick={() => setChaseCam((c) => !c)}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  chaseCam
                    ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-emerald-400/60 hover:text-white'
                }`}
              >
                CHASE CAM {chaseCam ? '· ON' : '· OFF'}
              </button>
            </div>

            {/* Row 2: Airspeed, Bank Aggressiveness & Swarm Stress Test (×30) */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-1 border-t border-white/10">
              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[175px]">
                <span className="shrink-0">Vitesse</span>
                <input
                  type="range"
                  min="0.5"
                  max="2.2"
                  step="0.1"
                  value={airspeed}
                  onChange={(e) => setAirspeed(Number(e.target.value))}
                  className="w-full accent-[#00F0FF] cursor-pointer"
                />
                <span className="w-9 text-right text-cyan-300">
                  {airspeed.toFixed(1)}×
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[185px]">
                <span className="shrink-0">Inclinaison</span>
                <input
                  type="range"
                  min="0.4"
                  max="1.8"
                  step="0.1"
                  value={bankAgg}
                  onChange={(e) => setBankAgg(Number(e.target.value))}
                  className="w-full accent-[#00F0FF] cursor-pointer"
                />
                <span className="w-9 text-right text-cyan-300">
                  {bankAgg.toFixed(1)}×
                </span>
              </label>

              <button
                type="button"
                data-wasp-swarm="true"
                onClick={() => {
                  setSwarmStressTest((s) => {
                    const next = !s;
                    if (next) setChaseCam(false);
                    return next;
                  });
                }}
                className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer shrink-0 ${
                  swarmStressTest
                    ? 'bg-amber-400/25 border-amber-300 text-amber-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-amber-300/60 hover:text-white'
                }`}
              >
                SWARM STRESS TEST (×30) {swarmStressTest ? '· ON' : '· OFF'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
