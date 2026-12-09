import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import { MantaModel, type MantaBehaviorState } from '../entities/MantaModel';

interface MantaShowcaseProps {
  onBack: () => void;
}

const STATE_LABELS: Record<MantaBehaviorState, string> = {
  IDLE_FLOATING: 'FLOTTAISON STATIONNAIRE SUR HOULE',
  FOIL_SPRINT: 'SPRINT HYDROFOIL HAUTE VITESSE',
  SLALOM_CARVE: 'SLALOM FLUVIAL · INCLINAISON 35°',
  ROCKET_SALVO: 'SALVE 6 MICRO-ROQUETTES PLASMA',
  FOLLOW_CURSOR: 'NAVIGATION SUIVI CURSEUR',
};

function createHarborTowerTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#070c16';
  ctx.fillRect(0, 0, 128, 256);

  let s = 3811;
  const r = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  for (let row = 8; row < 248; row += 10) {
    for (let col = 6; col < 120; col += 11) {
      if (r() > 0.68) {
        const tint = r();
        ctx.fillStyle =
          tint > 0.65 ? '#e6f0ff' : tint > 0.25 ? '#9ec2e6' : '#ffd296';
        ctx.fillRect(col, row, 5, 4);
      } else {
        ctx.fillStyle = '#0c1422';
        ctx.fillRect(col, row, 5, 4);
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
 * Custom GLSL ShaderMaterial for dark choppy night harbor water:
 * - Synchronized multi-wave displacement matching `mantaPhysics.ts`
 * - Analytical wave normals + animated high-frequency chop ripples
 * - Crisp Fresnel moonlight specular reflections
 * - Dynamic glowing crimson bow & fiery orange stern reflections right beneath the Manta!
 * - Smooth atmospheric distance fog fade into misty harbor horizon
 */
function createHarborWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uChop: { value: 1.0 },
      uBoatPos: { value: new THREE.Vector3(0, 0, 0) },
      uBoatForward: { value: new THREE.Vector3(0, 0, 1) },
      uFoilFactor: { value: 1.0 },
      uFogColor: { value: new THREE.Color(0x070d18) },
      uFogDensity: { value: 0.0055 },
      uMoonDir: { value: new THREE.Vector3(-0.35, 0.58, -0.74).normalize() },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uChop;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vWaveCrest;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float x = wp.x;
        float z = wp.z;

        float p1 = x * 0.14 + z * 0.08 + uTime * 1.85;
        float p2 = -x * 0.09 + z * 0.17 + uTime * 2.35 + 1.1;
        float p3 = x * 0.27 - z * 0.21 + uTime * 3.15 + 2.4;
        float p4 = (x + z) * 0.42 - uTime * 4.1;

        float h = (sin(p1) * 0.34 + sin(p2) * 0.22 + cos(p3) * 0.11 + sin(p4) * 0.045) * uChop;
        wp.y += h;

        float c1 = cos(p1) * 0.34;
        float c2 = cos(p2) * 0.22;
        float s3 = -sin(p3) * 0.11;
        float c4 = cos(p4) * 0.045;

        float dHx = (c1 * 0.14 - c2 * 0.09 + s3 * 0.27 + c4 * 0.42) * uChop;
        float dHz = (c1 * 0.08 + c2 * 0.17 - s3 * 0.21 + c4 * 0.42) * uChop;

        vWorldPos = wp.xyz;
        vWaveNormal = normalize(vec3(-dHx, 1.0, -dHz));
        vWaveCrest = clamp(h * 1.35 + 0.35, 0.0, 1.0);

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uChop;
      uniform vec3 uBoatPos;
      uniform vec3 uBoatForward;
      uniform float uFoilFactor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uMoonDir;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vWaveCrest;

      void main() {
        vec2 p = vWorldPos.xz;
        float camDist = length(cameraPosition - vWorldPos);
        float distFade = 1.0 / (1.0 + camDist * 0.022);

        // 4 non-orthogonal, incommensurate wave directions (zero polka-dot grid aliasing!)
        vec2 d1 = vec2(0.86, 0.51);
        vec2 d2 = vec2(-0.42, 0.91);
        vec2 d3 = vec2(0.95, -0.31);
        vec2 d4 = vec2(-0.78, -0.62);

        float w1 = sin(dot(p, d1) * 0.92 + uTime * 2.5);
        float w2 = sin(dot(p, d2) * 1.44 - uTime * 3.0 + 1.3);
        float w3 = sin(dot(p, d3) * 2.28 + uTime * 3.8 + 2.7);
        float w4 = sin(dot(p, d4) * 3.55 - uTime * 4.5 + 0.6);

        vec2 grad =
          d1 * (cos(dot(p, d1) * 0.92 + uTime * 2.5) * 0.42) +
          d2 * (cos(dot(p, d2) * 1.44 - uTime * 3.0 + 1.3) * 0.32) +
          d3 * (cos(dot(p, d3) * 2.28 + uTime * 3.8 + 2.7) * 0.22) +
          d4 * (cos(dot(p, d4) * 3.55 - uTime * 4.5 + 0.6) * 0.14);

        float rippleAmp = (0.045 + 0.055 * uChop) * distFade;
        vec3 N = normalize(vWaveNormal + vec3(-grad.x * rippleAmp, 0.0, -grad.y * rippleAmp));

        vec3 V = normalize(cameraPosition - vWorldPos);
        float NoV = max(0.001, dot(N, V));
        float fresnel = pow(1.0 - NoV, 3.8);

        // Deep stormy midnight harbor water + moody moonlit Fresnel reflection
        vec3 deepWater = vec3(0.009, 0.017, 0.031);
        vec3 skyReflect = vec3(0.11, 0.18, 0.28);
        vec3 color = mix(deepWater, skyReflect, fresnel * 0.54);

        // Refined moonlit silver glints along wave facets
        vec3 H = normalize(uMoonDir + V);
        float spec = pow(max(dot(N, H), 0.0), 96.0);
        color += vec3(0.72, 0.85, 0.98) * spec * (0.44 * distFade + 0.08);

        // Subtle wind-blown whitecap sheen on steep wave crests
        float crestFoam = smoothstep(0.76, 1.0, vWaveCrest + (w2 + w3) * 0.08) * 0.11 * uChop;
        color += vec3(0.58, 0.74, 0.9) * crestFoam;

        // Broken wave-facet shimmer mask for realistic dark-water reflections
        float facetWave = clamp(0.5 + 0.5 * (w1 * 0.45 + w2 * 0.35 + w3 * 0.2), 0.0, 1.0);
        float brokenGlint = pow(facetWave, 2.4) * (0.38 + 0.85 * fresnel);

        // Dynamic crimson bow reflection dancing across broken dark wave ripples
        vec2 fwd = normalize(uBoatForward.xz + vec2(0.0001, 0.0));
        vec2 bowCenter = uBoatPos.xz + fwd * 3.8;
        vec2 sternCenter = uBoatPos.xz - fwd * 4.1;

        float distBow = length(p - bowCenter);
        float bowGlow = exp(-distBow * distBow / 12.0);
        color += vec3(1.18, 0.08, 0.19) * bowGlow * (0.28 + 1.05 * brokenGlint);

        // Dynamic fiery-orange hydrojet thruster reflection behind stern
        float distStern = length(p - sternCenter);
        float sternGlow = exp(-distStern * distStern / 16.0);
        color += vec3(1.28, 0.38, 0.10) * sternGlow * (0.24 + 1.1 * brokenGlint) * (0.55 + 0.55 * uFoilFactor);

        // Exponential distance fog blending water smoothly into night mist horizon
        float fogFactor = 1.0 - exp(-pow(camDist * uFogDensity, 2.0));
        color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
}

function createHarborSkylineAndBridge(): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const towerTex = createHarborTowerTexture();
  const towerMat = new THREE.MeshStandardMaterial({
    color: 0x0c1422,
    map: towerTex,
    emissive: 0x3b5878,
    emissiveMap: towerTex,
    emissiveIntensity: 0.72,
    roughness: 0.65,
    metalness: 0.35,
  });
  const dockMat = new THREE.MeshStandardMaterial({
    color: 0x0b1019,
    roughness: 0.82,
    metalness: 0.25,
  });
  const bridgeSteelMat = new THREE.MeshStandardMaterial({
    color: 0x101724,
    roughness: 0.58,
    metalness: 0.72,
  });
  const warmLampMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.4, 1.35, 0.55),
  });
  const redBeaconMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.6, 0.16, 0.26),
  });
  mats.push(towerMat, dockMat, bridgeSteelMat, warmLampMat, redBeaconMat);

  // 1. Distant Night City Skyline (spanning back horizon z ≈ -135..-175)
  let seed = 9183;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 38; i++) {
    const x = -190 + i * 10.5 + (rand() - 0.5) * 4;
    const z = -125 - rand() * 58;
    const w = 9 + rand() * 14;
    const d = 10 + rand() * 14;
    const h = 24 + rand() * 68;

    const geo = new THREE.BoxGeometry(w, h, d);
    geos.push(geo);
    const tower = new THREE.Mesh(geo, towerMat);
    tower.position.set(x, h * 0.5 - 2, z);
    group.add(tower);

    if (h > 62) {
      const beaconGeo = new THREE.SphereGeometry(0.45, 6, 6);
      geos.push(beaconGeo);
      const beacon = new THREE.Mesh(beaconGeo, redBeaconMat);
      beacon.position.set(x, h - 1.2, z);
      group.add(beacon);
    }
  }

  // 2. Industrial Waterfront Quay & Cargo Cranes (Port-side backdrop & Rocket Salvo Shore Target)
  const quayGeo = new THREE.BoxGeometry(110, 5.5, 22);
  geos.push(quayGeo);
  const quay = new THREE.Mesh(quayGeo, dockMat);
  quay.position.set(-68, 2.2, -78);
  group.add(quay);

  // Harbor Cargo Cranes silhouetted against misty sky
  const cranePostGeo = new THREE.BoxGeometry(1.1, 18, 1.1);
  const craneBoomGeo = new THREE.BoxGeometry(16, 0.9, 1.0);
  const lampGeo = new THREE.SphereGeometry(0.42, 6, 6);
  geos.push(cranePostGeo, craneBoomGeo, lampGeo);

  for (const cx of [-92, -62, -38]) {
    const post = new THREE.Mesh(cranePostGeo, bridgeSteelMat);
    post.position.set(cx, 13, -76);
    group.add(post);

    const boom = new THREE.Mesh(craneBoomGeo, bridgeSteelMat);
    boom.position.set(cx + 5, 22, -76);
    boom.rotation.z = 0.28;
    group.add(boom);

    const lamp = new THREE.Mesh(lampGeo, warmLampMat);
    lamp.position.set(cx, 6.2, -67);
    group.add(lamp);
  }

  // 3. Dramatic Illuminated Suspension Bridge Spanning Right-Rear Horizon (matching reference!)
  const bridgeGroup = new THREE.Group();
  bridgeGroup.position.set(82, 0, -96);
  bridgeGroup.rotation.y = -0.34;

  const deckGeo = new THREE.BoxGeometry(175, 2.0, 7.5);
  const pylonGeo = new THREE.BoxGeometry(3.2, 46, 3.2);
  const crossGeo = new THREE.BoxGeometry(2.6, 2.2, 12);
  geos.push(deckGeo, pylonGeo, crossGeo);

  const deck = new THREE.Mesh(deckGeo, bridgeSteelMat);
  deck.position.set(0, 14, 0);
  bridgeGroup.add(deck);

  for (const px of [-48, 48]) {
    for (const pz of [-4.4, 4.4]) {
      const pylon = new THREE.Mesh(pylonGeo, bridgeSteelMat);
      pylon.position.set(px, 23, pz);
      bridgeGroup.add(pylon);
    }
    for (const cy of [24, 38]) {
      const beam = new THREE.Mesh(crossGeo, bridgeSteelMat);
      beam.position.set(px, cy, 0);
      bridgeGroup.add(beam);
    }
    const topLight = new THREE.Mesh(lampGeo, redBeaconMat);
    topLight.position.set(px, 46.8, 0);
    bridgeGroup.add(topLight);
  }

  // Catenary main suspension cables
  for (const cz of [-4.2, 4.2]) {
    const cableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-86, 15, cz),
      new THREE.Vector3(-48, 44, cz),
      new THREE.Vector3(0, 18.5, cz),
      new THREE.Vector3(48, 44, cz),
      new THREE.Vector3(86, 15, cz),
    ]);
    const cableGeo = new THREE.TubeGeometry(cableCurve, 36, 0.32, 5, false);
    geos.push(cableGeo);
    bridgeGroup.add(new THREE.Mesh(cableGeo, bridgeSteelMat));
  }

  // Warm glowing streetlamps strung across the bridge deck
  for (let lx = -80; lx <= 80; lx += 16) {
    const lMesh = new THREE.Mesh(lampGeo, warmLampMat);
    lMesh.position.set(lx, 16.0, 3.6);
    bridgeGroup.add(lMesh);
  }
  group.add(bridgeGroup);

  return {
    group,
    dispose: () => {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
      towerTex.dispose();
    },
  };
}

export function MantaShowcase({ onBack }: MantaShowcaseProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [behaviorState, setBehaviorState] =
    useState<MantaBehaviorState>('FOIL_SPRINT');
  const [chaseCam, setChaseCam] = useState(true);
  const [speedMult, setSpeedMult] = useState(1.0);
  const [waveChop, setWaveChop] = useState(1.0);
  const [raiderPack, setRaiderPack] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const stateRef = useRef({
    behaviorState,
    chaseCam,
    speedMult,
    waveChop,
    raiderPack,
    actionNonce: 0,
  });
  stateRef.current.behaviorState = behaviorState;
  stateRef.current.chaseCam = chaseCam;
  stateRef.current.speedMult = speedMult;
  stateRef.current.waveChop = waveChop;
  stateRef.current.raiderPack = raiderPack;

  const triggerState = (next: MantaBehaviorState) => {
    setBehaviorState(next);
    stateRef.current.actionNonce += 1;
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    let disposed = false;
    let frameId = 0;

    // 1. Renderer setup (ACES Filmic + SRGB + Software WebGL safe)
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
    renderer.domElement.dataset.testid = 'manta-showcase-canvas';
    container.appendChild(renderer.domElement);

    // 2. Dark Night Harbor Scene, Mist & Cyber-Noir Reflection Environment
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070d18);
    scene.fog = new THREE.FogExp2(0x070d18, 0.0055);

    const envTexture = createCyberNoirEnvironment(renderer, 'night');
    scene.environment = envTexture;

    // 3. Camera & Smooth OrbitControls
    const camera = new THREE.PerspectiveCamera(46, width / height, 0.35, 650);
    camera.position.set(11, 5.2, 16);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1.8, 0);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 6.5;
    controls.maxDistance = 120;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.update();

    // 4. HDR Selective Bloom & Vignette Post-Processing (GPU)
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 0.96,
      bloomThreshold: 0.96,
      bloomRadius: 0.68,
      vignetteDarkness: 0.42,
    });

    // 5. Cool Moonlit Harbor Key/Fill/Rim Lighting
    const hemiLight = new THREE.HemisphereLight(0x6e9ed8, 0x091322, 1.18);
    scene.add(hemiLight);

    const moonKey = new THREE.DirectionalLight(0xc4e2ff, 2.25);
    moonKey.position.set(-42, 68, -56);
    scene.add(moonKey);

    const harborFill = new THREE.DirectionalLight(0x5292d4, 1.15);
    harborFill.position.set(44, 24, 38);
    scene.add(harborFill);

    // 6. Animated Dark Choppy Harbor Water Plane (Custom GLSL ShaderMaterial)
    const waterGeo = new THREE.PlaneGeometry(420, 420, 128, 128);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = createHarborWaterMaterial();
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.y = 0;
    scene.add(waterMesh);

    // 7. Distant Silhouetted City Skyline, Industrial Quay & Suspension Bridge
    const waterfront = createHarborSkylineAndBridge();
    scene.add(waterfront.group);

    // Glowing Shore Target Marker on Quay for ROCKET_SALVO
    const shoreTargetPos = new THREE.Vector3(-42, 4.8, -68);
    const targetBeaconGroup = new THREE.Group();
    targetBeaconGroup.position.copy(shoreTargetPos);
    const beaconRing = new THREE.Mesh(
      new THREE.RingGeometry(3.2, 3.8, 36),
      new THREE.MeshBasicMaterial({
        color: 0xff2a4b,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    beaconRing.rotation.x = -Math.PI / 2;
    targetBeaconGroup.add(beaconRing);
    scene.add(targetBeaconGroup);

    // Cursor water reticle for FOLLOW_CURSOR mode
    const cursorRing = new THREE.Mesh(
      new THREE.RingGeometry(1.5, 2.0, 32),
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
    const cursorWorld = new THREE.Vector3(0, 0, 0);
    const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    // 8. Pre-allocate 12-Unit Raider Pack Pool (1 Hero Lead + 11 Wingmen for x12 Stress Test)
    const PACK_SIZE = 12;
    const mantas: MantaModel[] = [];
    for (let i = 0; i < PACK_SIZE; i++) {
      const isLead = i === 0;
      const manta = new MantaModel({
        scale: isLead ? 1.15 : 1.0,
        enableLights: isLead,
        enableWake: true,
        enableSpray: true,
        wakeSegments: isLead ? 40 : 20,
        maxSprayParticles: isLead ? 120 : 42,
      });
      const ang = (i / PACK_SIZE) * Math.PI * 2;
      const rad = isLead ? 28 : 24 + (i % 4) * 7.5;
      if (isLead) {
        // Position lead Manta skimming across the foreground heading -X so the skyline & bridge frame behind it!
        manta.position.set(22, 0, 22);
        manta.yaw = -Math.PI * 0.55;
      } else {
        manta.position.set(Math.cos(ang) * rad, 0, Math.sin(ang) * rad);
        manta.yaw = -ang;
      }
      manta.currentSpeed = 26;
      scene.add(manta.group);
      scene.add(manta.fxWorldGroup);

      if (!isLead) {
        manta.group.visible = false;
        manta.fxWorldGroup.visible = false;
      }
      mantas.push(manta);
    }

    // Pre-warm lead Manta wake & hydrofoil lift so the first frame opens in full dramatic foiling flight!
    for (let step = 0; step < 30; step++) {
      mantas[0].update(0.032, 'FOIL_SPRINT', {
        speedMultiplier: 1.0,
        waveChop: 1.0,
        waterY: 0,
        salvoTarget: shoreTargetPos,
      });
    }

    const lead = mantas[0];
    const chaseCamPos = new THREE.Vector3();
    const chaseLookAt = new THREE.Vector3();
    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();
    const tmpVec = new THREE.Vector3();
    const originVec = new THREE.Vector3(0, 0, 0);
    let smoothedChaseYaw = lead.yaw;

    // Cinematic low-skimming 3/4 bow-side camera framing matching Manta_986b9262.jpg (zero velocity lag!)
    const computeLowChasePose = (
      m: MantaModel,
      yawRef: number,
      outCam: THREE.Vector3,
      outLook: THREE.Vector3
    ) => {
      forwardVec.set(Math.sin(yawRef), 0, Math.cos(yawRef)).normalize();
      rightVec.set(forwardVec.z, 0, -forwardVec.x).normalize();

      outCam
        .copy(m.position)
        .addScaledVector(forwardVec, 7.6)
        .addScaledVector(rightVec, 11.4);
      outCam.y = Math.max(2.65, m.position.y + 2.15);

      outLook
        .copy(m.position)
        .addScaledVector(forwardVec, 0.3);
      outLook.y = m.position.y + 0.65;
    };

    computeLowChasePose(lead, smoothedChaseYaw, camera.position, controls.target);
    camera.lookAt(controls.target);

    let lastActionNonce = stateRef.current.actionNonce;
    let lastPackMode = stateRef.current.raiderPack;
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

      // Sync Raider Pack Stress Test (x12)
      if (cfg.raiderPack !== lastPackMode) {
        lastPackMode = cfg.raiderPack;
        for (let i = 1; i < mantas.length; i++) {
          mantas[i].group.visible = cfg.raiderPack;
          mantas[i].fxWorldGroup.visible = cfg.raiderPack;
          mantas[i].resetWake();
          if (cfg.raiderPack) {
            const ang = (i / mantas.length) * Math.PI * 2;
            const rad = 22 + (i % 4) * 8;
            mantas[i].position.set(Math.cos(ang) * rad, 0, Math.sin(ang) * rad);
            mantas[i].yaw = -ang;
            mantas[i].currentSpeed = 24;
          }
        }
        if (cfg.raiderPack && !cfg.chaseCam) {
          camera.position.set(0, 32, 62);
          controls.target.set(0, 2, 0);
          controls.update();
        }
      }

      // Re-trigger Rocket Salvo immediately when user clicks FIRE ROCKET SALVO
      if (cfg.actionNonce !== lastActionNonce) {
        lastActionNonce = cfg.actionNonce;
        const activeCount = cfg.raiderPack ? mantas.length : 1;
        if (cfg.behaviorState === 'ROCKET_SALVO') {
          for (let i = 0; i < activeCount; i++) {
            mantas[i].triggerRocketSalvo(shoreTargetPos);
          }
        }
      }

      if (cfg.chaseCam !== lastChaseMode) {
        lastChaseMode = cfg.chaseCam;
        if (!cfg.chaseCam) {
          camera.position.set(
            cfg.raiderPack ? 0 : 18,
            cfg.raiderPack ? 32 : 12,
            cfg.raiderPack ? 62 : 28
          );
          controls.target.copy(cfg.raiderPack ? originVec : lead.position);
          controls.update();
        }
      }

      // Raycast mouse cursor onto water plane for FOLLOW_CURSOR mode
      if (cfg.behaviorState === 'FOLLOW_CURSOR') {
        raycaster.setFromCamera(pointerNdc, camera);
        if (raycaster.ray.intersectPlane(waterPlane, tmpVec)) {
          tmpVec.x = THREE.MathUtils.clamp(tmpVec.x, -58, 58);
          tmpVec.z = THREE.MathUtils.clamp(tmpVec.z, -52, 58);
          cursorWorld.set(tmpVec.x, 0, tmpVec.z);
        }
        cursorRing.visible = true;
        cursorRing.position.set(cursorWorld.x, 0.25, cursorWorld.z);
      } else {
        cursorRing.visible = false;
      }

      // Pulse shore target beacon
      beaconRing.scale.setScalar(1 + Math.sin(totalTime * 4.5) * 0.12);

      // Update active Manta craft(s)
      const activeCount = cfg.raiderPack ? mantas.length : 1;
      for (let i = 0; i < activeCount; i++) {
        mantas[i].update(dt, cfg.behaviorState, {
          speedMultiplier: cfg.speedMult * (i === 0 ? 1.0 : 0.94 + (i % 4) * 0.04),
          waveChop: cfg.waveChop,
          waterY: 0,
          cursorTarget: cfg.behaviorState === 'FOLLOW_CURSOR' ? cursorWorld : null,
          salvoTarget: shoreTargetPos,
          orbitCenter: originVec,
          formationIndex: i,
          formationTotal: activeCount,
        });
      }

      // Update GLSL harbor water shader uniforms (waves + real-time red bow & orange stern reflections!)
      waterMat.uniforms.uTime.value = totalTime;
      waterMat.uniforms.uChop.value = cfg.waveChop;
      waterMat.uniforms.uBoatPos.value.copy(lead.position);
      waterMat.uniforms.uBoatForward.value.set(
        Math.sin(lead.yaw),
        0,
        Math.cos(lead.yaw)
      );
      waterMat.uniforms.uFoilFactor.value = lead.foilFactor;

      // Camera update: low water-skimming Chase Cam (lag-free position lock + silky yaw damping) OR OrbitControls
      if (cfg.chaseCam) {
        let yawDiff = (lead.yaw - smoothedChaseYaw + Math.PI) % (Math.PI * 2);
        if (yawDiff < 0) yawDiff += Math.PI * 2;
        yawDiff -= Math.PI;
        smoothedChaseYaw += yawDiff * (1 - Math.exp(-5.5 * dt));

        computeLowChasePose(lead, smoothedChaseYaw, chaseCamPos, chaseLookAt);
        camera.position.copy(chaseCamPos);
        controls.target.copy(chaseLookAt);
        camera.lookAt(controls.target);
      } else {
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
      for (const m of mantas) m.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      waterfront.dispose();
      beaconRing.geometry.dispose();
      (beaconRing.material as THREE.Material).dispose();
      cursorRing.geometry.dispose();
      (cursorRing.material as THREE.Material).dispose();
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
      className="relative w-screen h-screen overflow-hidden bg-[#070D18] select-none"
      data-testid="manta-showcase-root"
    >
      {/* Fullscreen 3D Night Waterfront Viewport */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Top-Left Minimal Unit Spec Lockup */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1">
        <div className="aegis-panel px-3.5 py-2 border-l-2 border-l-[#00F0FF]">
          <div className="flex items-center gap-2">
            <span className="font-display text-xs sm:text-sm font-bold tracking-[0.2em] text-white">
              MANTA — HYDROPTÈRE FURTIF RAPIDE
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2.5 text-[10px] font-mono-num tracking-[0.12em] text-slate-300">
            <span className="text-[#FF2A4B] font-semibold">140 PV</span>
            <span className="text-slate-600">|</span>
            <span className="text-amber-300">LANCE-ROQUETTES 8 TUBES</span>
            <span className="text-slate-600">|</span>
            <span className="text-cyan-300">{STATE_LABELS[behaviorState]}</span>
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
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[min(96vw,940px)]">
        <div className="flex justify-center mb-1.5">
          <button
            type="button"
            onClick={() => setDockCollapsed((c) => !c)}
            className="aegis-panel px-3 py-0.5 font-mono-num text-[10px] tracking-[0.16em] uppercase text-slate-300 hover:text-white cursor-pointer"
          >
            {dockCollapsed ? '▲ AFFICHER CONTRÔLES MANTA' : '▼ MASQUER CONTRÔLES'}
          </button>
        </div>

        {!dockCollapsed && (
          <div className="aegis-panel px-4 py-3 flex flex-col gap-2.5 shadow-[0_8px_36px_rgba(0,0,0,0.82)]">
            {/* Row 1: All 5 Hydrofoil States + Low Chase Cam Toggle */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {(
                [
                  { id: 'IDLE_FLOATING', label: 'FLOAT IDLE' },
                  { id: 'FOIL_SPRINT', label: 'FOIL SPRINT' },
                  { id: 'SLALOM_CARVE', label: 'SLALOM CARVE' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => triggerState(btn.id)}
                  className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                    behaviorState === btn.id
                      ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                      : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-cyan-400/60 hover:text-white'
                  }`}
                >
                  {btn.label}
                </button>
              ))}

              <button
                type="button"
                data-manta-salvo="true"
                onClick={() => triggerState('ROCKET_SALVO')}
                className={`px-3.5 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  behaviorState === 'ROCKET_SALVO'
                    ? 'bg-[#FF2A4B]/30 border-[#FF2A4B] text-white'
                    : 'bg-[#220a12]/90 border-[#FF2A4B]/60 text-rose-200 hover:bg-[#FF2A4B]/25 hover:text-white'
                }`}
              >
                FIRE ROCKET SALVO
              </button>

              <button
                type="button"
                onClick={() => {
                  setChaseCam(false);
                  triggerState('FOLLOW_CURSOR');
                }}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  behaviorState === 'FOLLOW_CURSOR'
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

            {/* Row 2: Speed Slider, Wave Chop Slider & Raider Pack Stress Test (x12) */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-1 border-t border-white/10">
              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[175px]">
                <span className="shrink-0">Speed</span>
                <input
                  type="range"
                  min="0.4"
                  max="2.0"
                  step="0.1"
                  value={speedMult}
                  onChange={(e) => setSpeedMult(Number(e.target.value))}
                  className="w-full accent-[#00F0FF] cursor-pointer"
                />
                <span className="w-9 text-right text-cyan-300">
                  {speedMult.toFixed(1)}×
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[185px]">
                <span className="shrink-0">Wave Chop</span>
                <input
                  type="range"
                  min="0.0"
                  max="2.0"
                  step="0.1"
                  value={waveChop}
                  onChange={(e) => setWaveChop(Number(e.target.value))}
                  className="w-full accent-[#00F0FF] cursor-pointer"
                />
                <span className="w-9 text-right text-cyan-300">
                  {waveChop.toFixed(1)}×
                </span>
              </label>

              <button
                type="button"
                data-manta-pack="true"
                onClick={() => {
                  setRaiderPack((p) => {
                    const next = !p;
                    if (next) setChaseCam(false);
                    return next;
                  });
                }}
                className={`px-3 py-1.5 font-display text-[10px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer shrink-0 ${
                  raiderPack
                    ? 'bg-amber-400/25 border-amber-300 text-amber-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-amber-300/60 hover:text-white'
                }`}
              >
                RAIDER PACK STRESS TEST (×12) {raiderPack ? '· ON' : '· OFF'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
