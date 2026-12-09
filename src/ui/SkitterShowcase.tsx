import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import { SkitterModel, type SkitterState } from '../entities/SkitterModel';

interface SkitterShowcaseProps {
  onBack: () => void;
}

const STATE_LABELS: Record<SkitterState, string> = {
  IDLE: 'VEILLE ARACHNIDE · SCAN OPTIQUE',
  WALK: 'PATROUILLE TRIPODE IK · ZÉRO GLISSEMENT',
  SWARM_RUN: 'SPRINT D’ESSAIM RAPIDE · SURCADENCE',
  ATTACK: 'CABRAGE & CHARGE MANDIBULES OUVERTES',
  FOLLOW_CURSOR: 'POURSUITE CURSEUR AU SOL',
};

function createWetStreetAsphalt(): {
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

  cCtx.fillStyle = '#11151C';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#8C8C8C';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  let seed = 7109;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Coarse urban asphalt mineral grain
  for (let i = 0; i < 2400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1.5 + rand() * 2.8;
    const v = 14 + Math.floor(rand() * 24);
    cCtx.fillStyle = `rgb(${v}, ${v + 3}, ${v + 8})`;
    cCtx.fillRect(x, y, w, w);

    const bv = 95 + Math.floor(rand() * 80);
    bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bCtx.fillRect(x, y, w, w);
  }

  // Glossy wet rain puddles for crisp specular red/blue reflections
  for (let p = 0; p < 26; p++) {
    const px = rand() * size;
    const py = rand() * size;
    const pr = 22 + rand() * 58;
    const grad = rCtx.createRadialGradient(px, py, 2, px, py, pr);
    grad.addColorStop(0, '#0E0E0E');
    grad.addColorStop(0.55, '#242424');
    grad.addColorStop(1, 'rgba(140,140,140,0)');
    rCtx.fillStyle = grad;
    rCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);

    const darkGrad = cCtx.createRadialGradient(px, py, 2, px, py, pr);
    darkGrad.addColorStop(0, 'rgba(6, 9, 14, 0.55)');
    darkGrad.addColorStop(1, 'rgba(17, 21, 28, 0)');
    cCtx.fillStyle = darkGrad;
    cCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }

  // Subtle faded lane markings
  cCtx.fillStyle = 'rgba(170, 185, 205, 0.16)';
  cCtx.fillRect(size * 0.49, 0, size * 0.02, size);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(5, 5);

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(5, 5);

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(5, 5);

  return { map, roughnessMap, bumpMap };
}

function createCityWindowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#090E17';
  ctx.fillRect(0, 0, 256, 512);

  let seed = 3191;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 18; y < 494; y += 22) {
    for (let x = 14; x < 242; x += 24) {
      if (rand() < 0.24) {
        const cool = rand() < 0.72;
        ctx.fillStyle = cool
          ? `rgba(110, 185, 240, ${0.24 + rand() * 0.42})`
          : `rgba(255, 165, 90, ${0.22 + rand() * 0.35})`;
        ctx.fillRect(x, y, 12, 10);
      } else {
        ctx.fillStyle = 'rgba(20, 29, 44, 0.5)';
        ctx.fillRect(x, y, 12, 10);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function SkitterShowcase({ onBack }: SkitterShowcaseProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [skitterState, setSkitterState] = useState<SkitterState>('IDLE');
  const [moveSpeed, setMoveSpeed] = useState(1.0);
  const [stepHeight, setStepHeight] = useState(0.68);
  const [swarmStressTest, setSwarmStressTest] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [actionNonce, setActionNonce] = useState(0);

  const stateRef = useRef({
    skitterState,
    moveSpeed,
    stepHeight,
    swarmStressTest,
    actionNonce,
  });
  stateRef.current = {
    skitterState,
    moveSpeed,
    stepHeight,
    swarmStressTest,
    actionNonce,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();

    // 1. Dark Urban Night Scene + Atmospheric Distance Fog
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060a12);
    scene.fog = new THREE.FogExp2(0x070c16, 0.019);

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
    renderer.toneMappingExposure = 1.22;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const envTex = createCyberNoirEnvironment(renderer, 'night');
    scene.environment = envTex;
    scene.environmentIntensity = 1.12;

    // 3. Hero Low 3/4 Oblique Street Camera matching SKITTER_471c972a.jpg
    const camera = new THREE.PerspectiveCamera(
      40,
      Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1),
      0.15,
      240
    );
    camera.position.set(4.5, 2.05, 5.4);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 3.6;
    controls.maxDistance = 42;
    controls.maxPolarAngle = Math.PI * 0.488;
    controls.target.set(0.0, 1.45, 0.05);
    controls.update();

    // 4. Selective HDR Bloom + Vignette Post-Processing (GPU path; crisp ACES fallback on software GL)
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 0.94,
      bloomThreshold: 0.92,
      bloomRadius: 0.7,
      vignetteDarkness: 0.45,
    });

    // 5. Cool-Blue Cinematic Rim Lighting + Streetlamp Key
    const hemiLight = new THREE.HemisphereLight(0x8bc0ff, 0x0d1420, 1.25);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xcbe4ff, 2.2);
    keyLight.position.set(12, 22, 16);
    scene.add(keyLight);

    const coolRimLight = new THREE.DirectionalLight(0x46b8ff, 1.95);
    coolRimLight.position.set(-16, 12, -14);
    scene.add(coolRimLight);

    const frontFillLight = new THREE.DirectionalLight(0x6daeff, 1.15);
    frontFillLight.position.set(-10, 6, 14);
    scene.add(frontFillLight);

    // 6. Glossy Wet Urban Asphalt Street Ground Plane + Subtle Street Crown Slope
    const asphalt = createWetStreetAsphalt();
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    asphalt.map.anisotropy = maxAniso;
    asphalt.roughnessMap.anisotropy = maxAniso;

    const getGroundHeight = (x: number, z: number): number => {
      // Gentle crowned urban roadway + soft undulation to showcase IK slope adaptation
      const dist = Math.hypot(x, z);
      const crown = Math.max(0, 0.12 - dist * 0.005);
      const ripple = Math.sin(x * 0.16) * Math.cos(z * 0.16) * 0.08;
      return crown + ripple;
    };

    const groundGeo = new THREE.PlaneGeometry(140, 140, 48, 48);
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
      bumpScale: 0.05,
      roughness: 0.34,
      metalness: 0.42,
    });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    scene.add(groundMesh);

    // Urban backdrop silhouette buildings, curbs & distant bokeh streetlights
    const facadeTex = createCityWindowTexture();
    const bldgMat = new THREE.MeshStandardMaterial({
      color: 0x101722,
      map: facadeTex,
      emissive: 0x223650,
      emissiveMap: facadeTex,
      emissiveIntensity: 0.58,
      roughness: 0.65,
      metalness: 0.3,
    });
    const curbMat = new THREE.MeshStandardMaterial({
      color: 0x19202c,
      roughness: 0.8,
      metalness: 0.15,
    });
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x262e3c,
      roughness: 0.48,
      metalness: 0.78,
    });
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xd6eeff });

    const blockPositions: Array<[number, number, number]> = [
      [-24, -22, 34],
      [24, -24, 42],
      [-26, 24, 30],
      [26, 22, 36],
      [-6, -34, 48],
      [10, -38, 38],
    ];
    for (const [bx, bz, bh] of blockPositions) {
      const tower = new THREE.Mesh(new THREE.BoxGeometry(16, bh, 16), bldgMat);
      tower.position.set(bx, bh * 0.5, bz);
      scene.add(tower);
    }

    // Sidewalk curbs & streetlamps framing the wet street
    for (const side of [-1, 1]) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(10, 0.34, 90), curbMat);
      curb.position.set(side * 19, 0.17, 0);
      scene.add(curb);

      for (const lz of [-18, 2, 22]) {
        const pole = new THREE.Mesh(
          new THREE.CylinderGeometry(0.11, 0.15, 9.2, 8),
          poleMat
        );
        pole.position.set(side * 14.5, 4.6, lz);
        scene.add(pole);

        const arm = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.12, 0.12), poleMat);
        arm.position.set(side * 13.4, 9.0, lz);
        scene.add(arm);

        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 8, 6), bulbMat);
        bulb.position.set(side * 12.2, 8.85, lz);
        scene.add(bulb);
      }
    }

    // 7. Ground Target Reticle for FOLLOW_CURSOR
    const cursorRing = new THREE.Mesh(
      new THREE.RingGeometry(0.72, 0.96, 32),
      new THREE.MeshBasicMaterial({
        color: 0xff2a4b,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    cursorRing.rotation.x = -Math.PI / 2;
    cursorRing.visible = false;
    scene.add(cursorRing);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    const cursorWorld = new THREE.Vector3(2.5, 0, 3.5);
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    // 8. Pre-allocate Swarm Pool of 20 Full-IK Skitters (1 Hero + 19 Swarmmates for ×20 Stress Test)
    const SWARM_SIZE = 20;
    const skitters: SkitterModel[] = [];

    for (let i = 0; i < SWARM_SIZE; i++) {
      const isHero = i === 0;
      const skitter = new SkitterModel({
        scale: isHero ? 1.0 : 0.84 + (i % 3) * 0.06,
        // Cap active unshadowed point lights to 4 for lossless 60 FPS
        enablePointLight: i < 4,
      });

      if (isHero) {
        skitter.position.set(0, getGroundHeight(0, 0), 0);
        skitter.yaw = -0.22;
      } else {
        const ring = i <= 8 ? 1 : 2;
        const idxInRing = ring === 1 ? i - 1 : i - 9;
        const countInRing = ring === 1 ? 8 : 11;
        const ang = (idxInRing / countInRing) * Math.PI * 2 + ring * 0.35;
        const rad = ring === 1 ? 6.2 : 11.4;
        const sx = Math.cos(ang) * rad;
        const sz = Math.sin(ang) * rad;
        skitter.position.set(sx, getGroundHeight(sx, sz), sz);
        skitter.yaw = ang + Math.PI * 0.5;
      }
      skitter.resetLegPlanting(getGroundHeight);
      scene.add(skitter.group);
      if (!isHero) skitter.group.visible = false;
      skitters.push(skitter);
    }

    let lastActionNonce = stateRef.current.actionNonce;
    let lastSwarmMode = stateRef.current.swarmStressTest;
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

      // Toggle Swarm Stress Test (×20) visibility & frame entire arachnid swarm!
      if (cfg.swarmStressTest !== lastSwarmMode) {
        lastSwarmMode = cfg.swarmStressTest;
        for (let i = 1; i < skitters.length; i++) {
          skitters[i].group.visible = cfg.swarmStressTest;
          if (cfg.swarmStressTest) {
            skitters[i].resetLegPlanting(getGroundHeight);
          }
        }
        if (cfg.swarmStressTest) {
          camera.position.set(-11.5, 11.5, 19.5);
          controls.target.set(0, 1.0, 0);
        } else {
          camera.position.set(4.5, 2.05, 5.4);
          controls.target.set(0.0, 1.45, 0.05);
        }
        controls.update();
      }

      // Re-trigger fresh ATTACK lunge cycle on button press
      if (cfg.actionNonce !== lastActionNonce) {
        lastActionNonce = cfg.actionNonce;
        const count = cfg.swarmStressTest ? skitters.length : 1;
        for (let i = 0; i < count; i++) {
          if (cfg.skitterState === 'ATTACK') {
            skitters[i].triggerAttack();
          }
        }
        if (cfg.skitterState === 'ATTACK' && !cfg.swarmStressTest) {
          camera.position.set(5.2, 2.25, 6.2);
          controls.target.set(0.0, 1.55, 0.35);
          controls.update();
        }
      }

      // Cursor raycasting on ground plane for FOLLOW_CURSOR
      if (cfg.skitterState === 'FOLLOW_CURSOR') {
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(groundPlane, cursorWorld)) {
          cursorWorld.x = THREE.MathUtils.clamp(cursorWorld.x, -12, 12);
          cursorWorld.z = THREE.MathUtils.clamp(cursorWorld.z, -12, 12);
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

      // Update active Skitter(s)
      const activeCount = cfg.swarmStressTest ? skitters.length : 1;
      for (let i = 0; i < activeCount; i++) {
        const sk = skitters[i];
        const effectiveState: SkitterState =
          cfg.swarmStressTest && cfg.skitterState === 'IDLE'
            ? 'SWARM_RUN'
            : cfg.skitterState;

        sk.update(dt, effectiveState, {
          moveSpeed: cfg.moveSpeed * (i === 0 ? 1.0 : 0.85 + (i % 5) * 0.08),
          stepHeight: cfg.stepHeight,
          getGroundHeight,
          cursorTarget: cfg.skitterState === 'FOLLOW_CURSOR' ? cursorWorld : null,
          patrolRadius: i === 0 ? 6.2 : 6.5 + (i % 4) * 2.5,
          phaseOffset: (i / SWARM_SIZE) * Math.PI * 2,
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
      for (const sk of skitters) sk.dispose();
      postFx?.dispose();
      envTex.dispose();
      asphalt.map.dispose();
      asphalt.roughnessMap.dispose();
      asphalt.bumpMap.dispose();
      facadeTex.dispose();
      groundGeo.dispose();
      groundMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  const selectState = (next: SkitterState) => {
    setSkitterState(next);
    setActionNonce((n) => n + 1);
  };

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#060a12] select-none">
      <div
        ref={containerRef}
        data-testid="skitter-canvas"
        className="absolute inset-0 w-full h-full"
      />

      {/* Top-Left Unit Identification Spec Badge */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1.5">
        <div className="aegis-panel px-4 py-2.5 flex flex-col gap-0.5">
          <div className="font-display text-sm sm:text-base font-bold tracking-[0.2em] text-white uppercase">
            SKITTER — ARAIGNÉE D’ESSAIM OBSIDIAN
          </div>
          <div className="font-mono-num text-[11px] tracking-[0.12em] text-rose-200/95 flex items-center gap-2 flex-wrap">
            <span className="text-[#FF2A4B] font-semibold">30 PV</span>
            <span className="text-slate-500">|</span>
            <span className="text-[#FF6A2B]">6 PATTES IK · TRIPODE</span>
            <span className="text-slate-500">|</span>
            <span className="text-cyan-200">{STATE_LABELS[skitterState]}</span>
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
            {/* 5 Procedural State Buttons */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {(
                [
                  { id: 'IDLE', label: 'IDLE' },
                  { id: 'WALK', label: 'WALK' },
                  { id: 'SWARM_RUN', label: 'SWARM RUN' },
                  { id: 'ATTACK', label: 'ATTACK' },
                  { id: 'FOLLOW_CURSOR', label: 'FOLLOW CURSOR' },
                ] as const
              ).map((btn) => {
                const active = skitterState === btn.id;
                const isAttack = btn.id === 'ATTACK';
                return (
                  <button
                    key={btn.id}
                    type="button"
                    data-skitter-state={btn.id}
                    onClick={() => selectState(btn.id)}
                    className={`px-3 py-1.5 font-display text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                      active
                        ? isAttack
                          ? 'bg-[#FF2A4B]/30 border-[#FF2A4B] text-white shadow-[0_0_16px_rgba(255,42,75,0.45)]'
                          : 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                        : isAttack
                          ? 'bg-[#2a0b12]/80 border-rose-500/50 text-rose-200 hover:border-[#FF2A4B] hover:text-white'
                          : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-200 hover:border-cyan-400/70 hover:text-white'
                    }`}
                  >
                    {btn.label}
                  </button>
                );
              })}
            </div>

            {/* Sliders + Swarm Stress Test (×20) */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-700/50">
              <div className="flex items-center gap-2.5 min-w-[200px] flex-1">
                <label
                  htmlFor="skitter-speed"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  Movement Speed
                </label>
                <input
                  id="skitter-speed"
                  type="range"
                  min={0.4}
                  max={2.2}
                  step={0.1}
                  value={moveSpeed}
                  onChange={(e) => setMoveSpeed(Number(e.target.value))}
                  aria-label={`Movement Speed ${moveSpeed.toFixed(1)}×`}
                  className="flex-1 accent-[#00F0FF] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-cyan-200 w-9 text-right">
                  {moveSpeed.toFixed(1)}×
                </span>
              </div>

              <div className="flex items-center gap-2.5 min-w-[200px] flex-1">
                <label
                  htmlFor="skitter-step"
                  className="font-mono-num text-[10px] tracking-[0.14em] uppercase text-slate-300 whitespace-nowrap"
                >
                  Step Height
                </label>
                <input
                  id="skitter-step"
                  type="range"
                  min={0.25}
                  max={1.35}
                  step={0.05}
                  value={stepHeight}
                  onChange={(e) => setStepHeight(Number(e.target.value))}
                  aria-label={`Step Height ${stepHeight.toFixed(2)}m`}
                  className="flex-1 accent-[#FF4500] cursor-pointer"
                />
                <span className="font-mono-num text-[11px] text-orange-300 w-10 text-right">
                  {stepHeight.toFixed(2)}m
                </span>
              </div>

              <button
                type="button"
                data-skitter-swarm="true"
                onClick={() => setSwarmStressTest((v) => !v)}
                className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer whitespace-nowrap ${
                  swarmStressTest
                    ? 'bg-[#FF2A4B]/25 border-[#FF2A4B] text-rose-100'
                    : 'bg-[#0b1322]/85 border-slate-600/60 text-slate-300 hover:border-[#FF2A4B]/70 hover:text-white'
                }`}
              >
                SWARM STRESS TEST (×20) · {swarmStressTest ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
