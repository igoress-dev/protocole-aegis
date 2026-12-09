import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
} from '../core/GraphicsPipeline';
import {
  LeviathanModel,
  type LeviathanBehaviorState,
} from '../entities/LeviathanModel';
import {
  QUAY_DECK_Y,
  QUAY_RAMP_BOTTOM_Y,
  QUAY_RAMP_END_X,
  QUAY_RAMP_HALF_Z,
  QUAY_RAMP_START_X,
  getHarborTerrainHeight,
} from '../entities/leviathanPhysics';

interface LeviathanShowcaseProps {
  onBack: () => void;
}

const STATE_LABELS: Record<LeviathanBehaviorState, string> = {
  NAVAL_CRUISE: 'CROISIÈRE NAVALE CATAMARAN · HOULE DE TEMPÊTE',
  SIEGE_BOMBARDMENT: 'SURCHARGE ARTILLERIE PLASMA · BOMBARDEMENT DE SIÈGE',
  AMPHIBIOUS_LANDING: 'DÉBARQUEMENT AMPHIBIE · DÉPLOIEMENT CHENILLES',
  SHIELD_OVERDRIVE: 'BOUCLIER HEXAGONAL CRIMSON ACTIF',
  FOLLOW_CURSOR: 'NAVIGATION AMPHIBIE SUIVI CURSEUR',
};

function createWetConcreteTexture(): {
  albedo: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 256;
  const cA = document.createElement('canvas');
  cA.width = size;
  cA.height = size;
  const ctxA = cA.getContext('2d')!;

  const cR = document.createElement('canvas');
  cR.width = size;
  cR.height = size;
  const ctxR = cR.getContext('2d')!;

  ctxA.fillStyle = '#181e27';
  ctxA.fillRect(0, 0, size, size);
  ctxR.fillStyle = '#5c5c5c';
  ctxR.fillRect(0, 0, size, size);

  let s = 8821;
  const r = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  // Expansion joint concrete slabs
  ctxA.strokeStyle = '#0c1016';
  ctxA.lineWidth = 3;
  for (let i = 0; i <= size; i += 64) {
    ctxA.beginPath();
    ctxA.moveTo(i, 0);
    ctxA.lineTo(i, size);
    ctxA.stroke();
    ctxA.beginPath();
    ctxA.moveTo(0, i);
    ctxA.lineTo(size, i);
    ctxA.stroke();
  }

  // Wet rain puddles & concrete grit variation
  for (let i = 0; i < 180; i++) {
    const x = r() * size;
    const y = r() * size;
    const rad = 6 + r() * 24;
    const puddle = r() > 0.65;
    ctxA.fillStyle = puddle
      ? 'rgba(12, 18, 28, 0.35)'
      : 'rgba(54, 64, 78, 0.14)';
    ctxA.beginPath();
    ctxA.arc(x, y, rad, 0, Math.PI * 2);
    ctxA.fill();

    ctxR.fillStyle = puddle ? 'rgba(26, 26, 26, 0.72)' : 'rgba(130, 130, 130, 0.35)';
    ctxR.beginPath();
    ctxR.arc(x, y, rad, 0, Math.PI * 2);
    ctxR.fill();
  }

  // Subtle industrial caution chevron edge strip along one border
  ctxA.fillStyle = 'rgba(225, 160, 26, 0.45)';
  for (let y = 0; y < size; y += 24) {
    ctxA.fillRect(6, y, 6, 12);
  }

  const albedo = new THREE.CanvasTexture(cA);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.repeat.set(8, 8);
  albedo.needsUpdate = true;

  const roughness = new THREE.CanvasTexture(cR);
  roughness.wrapS = THREE.RepeatWrapping;
  roughness.wrapT = THREE.RepeatWrapping;
  roughness.repeat.set(8, 8);
  roughness.needsUpdate = true;

  return { albedo, roughness };
}

function createSkylineWindowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#070c16';
  ctx.fillRect(0, 0, 128, 256);

  let s = 5119;
  const r = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  for (let y = 8; y < 248; y += 9) {
    for (let x = 6; x < 120; x += 10) {
      if (r() > 0.72) {
        const pick = r();
        ctx.fillStyle =
          pick > 0.65 ? '#dceaff' : pick > 0.25 ? '#8bb6dc' : '#ffc987';
        ctx.fillRect(x, y, 5, 4);
      } else {
        ctx.fillStyle = '#0c1320';
        ctx.fillRect(x, y, 5, 4);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Custom GLSL Stormy Night Harbor Ocean Shader (Gerstner-style rolling swells synced with `leviathanPhysics.ts`):
 * - 4 non-orthogonal wave directions (zero grid aliasing even from 180m Drone Cam)
 * - Steep crest whitecap foam & concrete shoreline surf break along the landing ramp
 * - Dynamic crimson reactor/plasma cannon & warm orange thermal louver reflections on broken dark wave facets
 */
function createStormOceanMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uWaveScale: { value: 1.0 },
      uShipPos: { value: new THREE.Vector3(0, 0, 0) },
      uShipForward: { value: new THREE.Vector3(0, 0, 1) },
      uChargeGlow: { value: 0.0 },
      uFogColor: { value: new THREE.Color(0x080f1c) },
      uFogDensity: { value: 0.0044 },
      uMoonDir: { value: new THREE.Vector3(-0.38, 0.56, -0.73).normalize() },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uWaveScale;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vWaveCrest;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float x = wp.x;
        float z = wp.z;

        // Damp waves slightly where they meet the submerged concrete landing ramp (x > 18)
        float shoreDamp = 1.0 - smoothstep(16.0, 42.0, x);
        float amp = uWaveScale * (0.25 + 0.75 * shoreDamp);

        float p1 = (x * 0.86 + z * 0.51) * 0.095 + uTime * 1.35;
        float p2 = (-x * 0.42 + z * 0.91) * 0.145 + uTime * 1.85 + 1.2;
        float p3 = (x * 0.95 - z * 0.31) * 0.24 - uTime * 2.45 + 2.6;
        float p4 = (-x * 0.78 - z * 0.62) * 0.36 + uTime * 3.1 + 0.7;

        float a1 = 0.72 * amp;
        float a2 = 0.42 * amp;
        float a3 = 0.19 * amp;
        float a4 = 0.08 * amp;

        float h = sin(p1) * a1 + sin(p2) * a2 + cos(p3) * a3 + sin(p4) * a4;
        // Subtle horizontal Gerstner pinch for sharp stormy crests
        wp.x += (cos(p1) * 0.86 * a1 * 0.32 - cos(p2) * 0.42 * a2 * 0.28);
        wp.z += (cos(p1) * 0.51 * a1 * 0.32 + cos(p2) * 0.91 * a2 * 0.28);
        wp.y += h;

        float c1 = cos(p1) * a1 * 0.095;
        float c2 = cos(p2) * a2 * 0.145;
        float s3 = -sin(p3) * a3 * 0.24;
        float c4 = cos(p4) * a4 * 0.36;

        float dHx = c1 * 0.86 - c2 * 0.42 + s3 * 0.95 - c4 * 0.78;
        float dHz = c1 * 0.51 + c2 * 0.91 - s3 * 0.31 - c4 * 0.62;

        vWorldPos = wp.xyz;
        vWaveNormal = normalize(vec3(-dHx, 1.0, -dHz));
        vWaveCrest = clamp((h / max(0.35, amp)) * 0.55 + 0.45, 0.0, 1.0);

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uWaveScale;
      uniform vec3 uShipPos;
      uniform vec3 uShipForward;
      uniform float uChargeGlow;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uMoonDir;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vWaveCrest;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = rot * p * 2.03;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 p = vWorldPos.xz;
        float camDist = length(cameraPosition - vWorldPos);
        // Smooth distance attenuation so 180m Drone Cam has zero specular grid aliasing!
        float detailFade = smoothstep(210.0, 32.0, camDist);

        // Organic fBM noise + skewed swell normal perturbation (eliminates periodic polka-dot interference!)
        float nA = fbm(p * 0.14 + vec2(uTime * 0.34, -uTime * 0.22));
        float nB = fbm(p * 0.31 + vec2(-uTime * 0.42, uTime * 0.28));
        float nAx = fbm((p + vec2(0.35, 0.0)) * 0.14 + vec2(uTime * 0.34, -uTime * 0.22));
        float nAz = fbm((p + vec2(0.0, 0.35)) * 0.14 + vec2(uTime * 0.34, -uTime * 0.22));

        vec2 grad = vec2(nAx - nA, nAz - nA) * 3.8 + vec2(nB - 0.5, nA - 0.5) * 0.45;
        float rippleAmp = (0.14 + 0.16 * uWaveScale) * detailFade;
        vec3 N = normalize(vWaveNormal + vec3(-grad.x * rippleAmp, 0.0, -grad.y * rippleAmp));

        vec3 V = normalize(cameraPosition - vWorldPos);
        float NoV = max(0.001, dot(N, V));
        float fresnel = pow(1.0 - NoV, 3.8);

        // Deep stormy steel-midnight ocean + moody overcast horizon Fresnel
        vec3 deepSea = vec3(0.011, 0.020, 0.034);
        vec3 stormSky = vec3(0.11, 0.18, 0.28);
        vec3 color = mix(deepSea, stormSky, fresnel * 0.52);

        // Crisp organic moonlit silver-blue wave glints (distance-attenuated)
        vec3 H = normalize(uMoonDir + V);
        float spec = pow(max(dot(N, H), 0.0), 68.0);
        color += vec3(0.68, 0.82, 0.96) * spec * (0.48 * detailFade + 0.04);

        // Organic whitecap foam on steep crests + churning surf along concrete ramp waterline (x ≈ 26..32)
        float crestFoam = smoothstep(0.64, 0.96, vWaveCrest * 0.65 + nB * 0.55) * 0.22 * uWaveScale * detailFade;
        float rampShoreBand = exp(-pow((p.x - 28.5) / 3.8, 2.0)) * step(abs(p.y), 27.5);
        float wallShoreBand = exp(-pow((p.x - 31.5) / 2.6, 2.0)) * step(25.5, abs(p.y));
        float surfFoam = (rampShoreBand + wallShoreBand) * (0.18 + 0.42 * nA);
        color += vec3(0.66, 0.78, 0.90) * clamp(crestFoam + surfFoam, 0.0, 0.55);

        // Dynamic crimson plasma & warm orange louver glints broken across organic dark storm ripples
        float brokenGlint = pow(clamp(nB * 1.15, 0.0, 1.0), 2.4) * (0.25 + 0.85 * fresnel);

        vec2 fwd = normalize(uShipForward.xz + vec2(0.0001, 0.0));
        vec2 bowCenter = uShipPos.xz + fwd * 8.5;
        vec2 flankCenter = uShipPos.xz - fwd * 1.5;

        float distBow = length(p - bowCenter);
        float crimsonGlow = exp(-distBow * distBow / 120.0) * (0.72 + uChargeGlow * 0.85);
        color += vec3(1.10, 0.08, 0.20) * crimsonGlow * (0.16 + 0.95 * brokenGlint);

        float distFlank = length(p - flankCenter);
        float amberGlow = exp(-distFlank * distFlank / 135.0);
        color += vec3(1.0, 0.32, 0.05) * amberGlow * (0.14 + 0.75 * brokenGlint);

        // Exponential distance mist fog matching horizon
        float fogFactor = 1.0 - exp(-pow(camDist * uFogDensity, 2.0));
        color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
}

function createIndustrialPortEnvironment(): {
  group: THREE.Group;
  clickTargets: THREE.Object3D[];
  dispose: () => void;
} {
  const group = new THREE.Group();
  const clickTargets: THREE.Object3D[] = [];
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const concreteTex = createWetConcreteTexture();
  const skylineTex = createSkylineWindowTexture();

  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: concreteTex.albedo,
    roughnessMap: concreteTex.roughness,
    roughness: 0.62,
    metalness: 0.18,
  });
  const seawallMat = new THREE.MeshStandardMaterial({
    color: 0x121822,
    roughness: 0.78,
    metalness: 0.22,
  });
  const steelCraneMat = new THREE.MeshStandardMaterial({
    color: 0x111722,
    roughness: 0.54,
    metalness: 0.74,
  });
  const containerRedMat = new THREE.MeshStandardMaterial({
    color: 0x3b171b,
    roughness: 0.68,
    metalness: 0.32,
  });
  const containerBlueMat = new THREE.MeshStandardMaterial({
    color: 0x16293d,
    roughness: 0.68,
    metalness: 0.32,
  });
  const towerMat = new THREE.MeshStandardMaterial({
    color: 0x0b1220,
    map: skylineTex,
    emissive: 0x3c587a,
    emissiveMap: skylineTex,
    emissiveIntensity: 0.72,
    roughness: 0.65,
    metalness: 0.3,
  });
  const floodLampMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.2, 1.75, 1.15),
  });
  const warningRedMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.6, 0.18, 0.28),
  });
  const hazardStripeMat = new THREE.MeshStandardMaterial({
    color: 0xc28a18,
    roughness: 0.58,
    metalness: 0.15,
  });
  mats.push(
    concreteMat,
    seawallMat,
    steelCraneMat,
    containerRedMat,
    containerBlueMat,
    towerMat,
    floodLampMat,
    warningRedMat,
    hazardStripeMat
  );

  // 1. Sloped Amphibious Concrete Landing Ramp (EXACT match with `getHarborTerrainHeight`)
  const rampRun = QUAY_RAMP_END_X - QUAY_RAMP_START_X; // 28m
  const rampRise = QUAY_DECK_Y - QUAY_RAMP_BOTTOM_Y; // 5.8m
  const rampLen = Math.hypot(rampRun, rampRise);
  const rampAngle = Math.atan2(rampRise, rampRun);

  const rampGeo = new THREE.BoxGeometry(rampLen + 0.6, 1.6, QUAY_RAMP_HALF_Z * 2);
  geos.push(rampGeo);
  const rampMesh = new THREE.Mesh(rampGeo, concreteMat);
  rampMesh.position.set(
    (QUAY_RAMP_START_X + QUAY_RAMP_END_X) * 0.5,
    (QUAY_RAMP_BOTTOM_Y + QUAY_DECK_Y) * 0.5 - 0.8,
    0
  );
  rampMesh.rotation.z = rampAngle;
  rampMesh.receiveShadow = true;
  group.add(rampMesh);
  clickTargets.push(rampMesh);

  // Ramp side concrete curbs + yellow caution guides
  const curbGeo = new THREE.BoxGeometry(rampLen, 0.65, 1.4);
  geos.push(curbGeo);
  for (const sz of [-QUAY_RAMP_HALF_Z - 0.5, QUAY_RAMP_HALF_Z + 0.5]) {
    const curb = new THREE.Mesh(curbGeo, hazardStripeMat);
    curb.position.set(
      (QUAY_RAMP_START_X + QUAY_RAMP_END_X) * 0.5,
      (QUAY_RAMP_BOTTOM_Y + QUAY_DECK_Y) * 0.5 + 0.2,
      sz
    );
    curb.rotation.z = rampAngle;
    group.add(curb);
  }

  // 2. Main Elevated Concrete Port Quay Deck (x >= 46)
  const dockDepth = 135;
  const dockWidth = 280;
  const mainDockGeo = new THREE.BoxGeometry(dockDepth, 10, dockWidth);
  geos.push(mainDockGeo);
  const mainDock = new THREE.Mesh(mainDockGeo, concreteMat);
  mainDock.position.set(QUAY_RAMP_END_X + dockDepth * 0.5, QUAY_DECK_Y - 5, 0);
  mainDock.receiveShadow = true;
  group.add(mainDock);
  clickTargets.push(mainDock);

  // Flanking North & South Concrete Seawall Piers (x in [32, 46], |z| > 26)
  const pierGeo = new THREE.BoxGeometry(16, 10, 114);
  geos.push(pierGeo);
  for (const side of [-1, 1]) {
    const pier = new THREE.Mesh(pierGeo, seawallMat);
    pier.position.set(39, QUAY_DECK_Y - 5, side * (QUAY_RAMP_HALF_Z + 57));
    pier.receiveShadow = true;
    group.add(pier);
    clickTargets.push(pier);
  }

  // Heavy Mooring Bollards & Floodlight Towers along the Quay Edge
  const bollardGeo = new THREE.CylinderGeometry(0.45, 0.55, 1.1, 8);
  const poleGeo = new THREE.CylinderGeometry(0.18, 0.26, 14, 6);
  const lampGeo = new THREE.BoxGeometry(1.4, 0.45, 0.65);
  geos.push(bollardGeo, poleGeo, lampGeo);

  for (const bz of [-54, -36, 36, 54]) {
    const bollard = new THREE.Mesh(bollardGeo, steelCraneMat);
    bollard.position.set(33.5, QUAY_DECK_Y + 0.55, bz);
    group.add(bollard);

    const pole = new THREE.Mesh(poleGeo, steelCraneMat);
    pole.position.set(52, QUAY_DECK_Y + 7, bz);
    group.add(pole);

    const lamp = new THREE.Mesh(lampGeo, floodLampMat);
    lamp.position.set(50.8, QUAY_DECK_Y + 13.8, bz);
    group.add(lamp);
  }

  // Stacked Shipping Containers on the Port Quay
  const contGeo = new THREE.BoxGeometry(6.5, 2.8, 12.2);
  geos.push(contGeo);
  const containerSpecs: Array<[number, number, number, boolean]> = [
    [76, QUAY_DECK_Y + 1.4, -44, true],
    [76, QUAY_DECK_Y + 4.2, -44, false],
    [84, QUAY_DECK_Y + 1.4, -42, false],
    [78, QUAY_DECK_Y + 1.4, 42, true],
    [78, QUAY_DECK_Y + 4.2, 42, true],
    [86, QUAY_DECK_Y + 1.4, 46, false],
  ];
  for (const [cx, cy, cz, isRed] of containerSpecs) {
    const c = new THREE.Mesh(contGeo, isRed ? containerRedMat : containerBlueMat);
    c.position.set(cx, cy, cz);
    c.castShadow = true;
    c.receiveShadow = true;
    group.add(c);
  }

  // 3. Towering Port Container Gantry Cranes (Silhouetted against stormy right-rear sky!)
  const legGeo = new THREE.BoxGeometry(1.4, 34, 1.4);
  const topBeamGeo = new THREE.BoxGeometry(28, 1.8, 2.4);
  const boomGeo = new THREE.BoxGeometry(38, 1.5, 1.8);
  const beaconGeo = new THREE.SphereGeometry(0.55, 6, 6);
  geos.push(legGeo, topBeamGeo, boomGeo, beaconGeo);

  for (const [gx, gz] of [
    [66, -68],
    [74, -104],
    [68, 76],
  ]) {
    const crane = new THREE.Group();
    crane.position.set(gx, QUAY_DECK_Y, gz);

    for (const lx of [-8, 8]) {
      for (const lz of [-5, 5]) {
        const leg = new THREE.Mesh(legGeo, steelCraneMat);
        leg.position.set(lx, 17, lz);
        crane.add(leg);
      }
    }
    const topCross = new THREE.Mesh(topBeamGeo, steelCraneMat);
    topCross.position.set(0, 32, 0);
    crane.add(topCross);

    const boom = new THREE.Mesh(boomGeo, steelCraneMat);
    boom.position.set(-14, 34, 0);
    boom.rotation.z = -0.34; // Raised industrial container boom like reference!
    crane.add(boom);

    const beacon = new THREE.Mesh(beaconGeo, warningRedMat);
    beacon.position.set(0, 35.5, 0);
    crane.add(beacon);

    group.add(crane);
  }

  // 4. Distant Misty Night City Skyline across the Harbor (Left-Rear Horizon matching reference!)
  let seed = 7319;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 36; i++) {
    const x = -185 + i * 9.5 + (rand() - 0.5) * 4;
    const z = -128 - rand() * 58;
    const w = 8.5 + rand() * 13;
    const d = 9 + rand() * 13;
    const h = 24 + rand() * 72;
    const geo = new THREE.BoxGeometry(w, h, d);
    geos.push(geo);
    const b = new THREE.Mesh(geo, towerMat);
    b.position.set(x, h * 0.5 - 2, z);
    group.add(b);

    if (h > 64) {
      const topRed = new THREE.Mesh(beaconGeo, warningRedMat);
      topRed.position.set(x, h - 1.2, z);
      group.add(topRed);
    }
  }

  // Distant Harbor Breakwater Pier on Far-Left Horizon
  const breakwaterGeo = new THREE.BoxGeometry(48, 5, 16);
  geos.push(breakwaterGeo);
  const breakwater = new THREE.Mesh(breakwaterGeo, seawallMat);
  breakwater.position.set(-105, 1.5, -76);
  group.add(breakwater);

  return {
    group,
    clickTargets,
    dispose: () => {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
      concreteTex.albedo.dispose();
      concreteTex.roughness.dispose();
      skylineTex.dispose();
    },
  };
}

export function LeviathanShowcase({ onBack }: LeviathanShowcaseProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [behaviorState, setBehaviorState] =
    useState<LeviathanBehaviorState>('NAVAL_CRUISE');
  const [shieldOn, setShieldOn] = useState(false);
  const [droneCam, setDroneCam] = useState(false);
  const [speedMult, setSpeedMult] = useState(1.0);
  const [waveHeightScale, setWaveHeightScale] = useState(1.0);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [modeBadge, setModeBadge] = useState<'NAVAL CATAMARAN' | 'CHENILLES AMPHIBIES'>(
    'NAVAL CATAMARAN'
  );

  const stateRef = useRef({
    behaviorState,
    shieldOn,
    droneCam,
    speedMult,
    waveHeightScale,
    actionNonce: 0,
  });
  stateRef.current.behaviorState = behaviorState;
  stateRef.current.shieldOn = shieldOn;
  stateRef.current.droneCam = droneCam;
  stateRef.current.speedMult = speedMult;
  stateRef.current.waveHeightScale = waveHeightScale;

  const triggerState = (next: LeviathanBehaviorState) => {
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
    renderer.toneMappingExposure = 1.16;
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
    renderer.domElement.dataset.testid = 'leviathan-showcase-canvas';
    container.appendChild(renderer.domElement);

    // 2. Stormy Night Harbor Scene & Reflection Environment
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x080f1c);
    scene.fog = new THREE.FogExp2(0x080f1c, 0.0044);

    const envTexture = createCyberNoirEnvironment(renderer, 'night');
    scene.environment = envTexture;

    // 3. Camera & Smooth OrbitControls
    const camera = new THREE.PerspectiveCamera(44, width / height, 0.5, 950);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 16;
    controls.maxDistance = 320;
    controls.maxPolarAngle = Math.PI * 0.485;

    // 4. Subtle UnrealBloomPass Post-Processing (GPU)
    const postFx = createAegisPostProcessing(renderer, scene, camera, {
      isSoftwareGl,
      bloomIntensity: 0.92,
      bloomThreshold: 0.96,
      bloomRadius: 0.65,
      vignetteDarkness: 0.44,
    });

    // 5. Cool-Blue Storm Rim Lighting Rig (highlights riveted armor bevels & crawler treads)
    const hemiLight = new THREE.HemisphereLight(0x84b4e8, 0x101c30, 1.45);
    scene.add(hemiLight);

    const stormKey = new THREE.DirectionalLight(0xd2e8ff, 2.65);
    stormKey.position.set(-48, 72, -32);
    if (!isSoftwareGl) {
      stormKey.castShadow = true;
      stormKey.shadow.mapSize.set(1024, 1024);
      stormKey.shadow.camera.left = -80;
      stormKey.shadow.camera.right = 80;
      stormKey.shadow.camera.top = 80;
      stormKey.shadow.camera.bottom = -80;
      stormKey.shadow.bias = -0.0005;
    }
    scene.add(stormKey);

    const stormRim = new THREE.DirectionalLight(0x5fa4eb, 1.55);
    stormRim.position.set(55, 28, 48);
    scene.add(stormRim);

    const bowSteelFill = new THREE.DirectionalLight(0x7caad9, 1.15);
    bowSteelFill.position.set(-34, 18, 42);
    scene.add(bowSteelFill);

    // 6. Custom GLSL Stormy Ocean Water Surface
    const waterGeo = new THREE.PlaneGeometry(520, 520, 128, 128);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = createStormOceanMaterial();
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.y = 0;
    scene.add(waterMesh);

    // 7. Industrial Wet Concrete Port Quay, Sloped Amphibious Ramp, Gantry Cranes & Skyline
    const portEnv = createIndustrialPortEnvironment();
    scene.add(portEnv.group);

    // Shore Siege Artillery Target Marker on distant concrete quay
    const siegeTargetPos = new THREE.Vector3(78, QUAY_DECK_Y + 0.12, -16);
    const targetRing = new THREE.Mesh(
      new THREE.RingGeometry(4.2, 5.1, 36),
      new THREE.MeshBasicMaterial({
        color: 0xff2a4b,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    targetRing.rotation.x = -Math.PI / 2;
    targetRing.position.copy(siegeTargetPos);
    scene.add(targetRing);

    // Cursor water/dock reticle for FOLLOW_CURSOR mode
    const cursorRing = new THREE.Mesh(
      new THREE.RingGeometry(2.4, 3.1, 32),
      new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.8,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    cursorRing.rotation.x = -Math.PI / 2;
    cursorRing.visible = false;
    scene.add(cursorRing);

    // 8. Fine Falling Storm Rain Streaks (`InstancedMesh`, kept clear of camera lens)
    const RAIN_COUNT = 340;
    const rainGeo = new THREE.BoxGeometry(0.026, 2.2, 0.026);
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0x94bee6,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, RAIN_COUNT);
    rainMesh.frustumCulled = false;
    scene.add(rainMesh);

    const rainDrops = Array.from({ length: RAIN_COUNT }, () => ({
      x: (Math.random() - 0.5) * 130,
      y: Math.random() * 58,
      z: (Math.random() - 0.5) * 130,
      speed: 44 + Math.random() * 20,
    }));
    const rainDummy = new THREE.Object3D();

    // 9. Instantiate Hero LEVIATHAN Dreadnought
    const leviathan = new LeviathanModel({
      scale: 1.0,
      enableLights: true,
      enableWake: true,
      enableParticles: true,
      wakeSegments: 40,
      maxParticles: 180,
    });
    // Position Leviathan in stormy harbor facing -X/+Z oblique 3/4 bow-port matching reference image!
    leviathan.position.set(-14, 0, 8);
    leviathan.yaw = -Math.PI * 0.44;
    leviathan.currentSpeed = 5.8;
    scene.add(leviathan.group);
    scene.add(leviathan.fxWorldGroup);

    // Pre-warm wave foam, wake & vent steam so Frame 0 opens in full cinematic glory!
    for (let i = 0; i < 24; i++) {
      leviathan.update(0.04, 'NAVAL_CRUISE', {
        speedMultiplier: 1.0,
        waveHeightScale: 1.0,
        waterY: 0,
        siegeTarget: siegeTargetPos,
      });
    }

    // Set dramatic low 3/4 bow-port hero camera framing matching Leviathan_ee5c973d.jpg
    // Frames full dreadnought (bow waves + crawler treads up to radar mast tip) cleanly between HUD bars!
    const setHeroCameraImmediate = () => {
      const fx = Math.sin(leviathan.yaw);
      const fz = Math.cos(leviathan.yaw);
      const sideX = fz;
      const sideZ = -fx;
      camera.position.set(
        leviathan.position.x + fx * 22.8 + sideX * 26.8,
        9.2,
        leviathan.position.z + fz * 22.8 + sideZ * 26.8
      );
      controls.target.set(
        leviathan.position.x + fx * 0.6,
        5.0,
        leviathan.position.z + fz * 0.6
      );
      controls.update();
    };
    setHeroCameraImmediate();

    // Raycasting for FOLLOW_CURSOR across BOTH harbor water & concrete quay dock
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    const cursorWorld = new THREE.Vector3(24, 0, 0);
    const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const tmpVec = new THREE.Vector3();

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    let lastActionNonce = stateRef.current.actionNonce;
    let lastDroneCam = stateRef.current.droneCam;
    let userDragging = false;
    controls.addEventListener('start', () => {
      userDragging = true;
    });
    controls.addEventListener('end', () => {
      userDragging = false;
    });

    const desiredCamPos = new THREE.Vector3();
    const desiredTarget = new THREE.Vector3();
    let camTransitionActive = false;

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

    let lastTs = performance.now();
    let totalTime = 0;
    let lastModeHud: 'NAVAL CATAMARAN' | 'CHENILLES AMPHIBIES' = 'NAVAL CATAMARAN';
    let hudSyncAccum = 0;

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      totalTime += dt;

      const cfg = stateRef.current;

      // Handle explicit action triggers from dock buttons
      if (cfg.actionNonce !== lastActionNonce) {
        lastActionNonce = cfg.actionNonce;
        if (cfg.behaviorState === 'SIEGE_BOMBARDMENT') {
          leviathan.triggerSiegeSalvo(siegeTargetPos);
        } else if (cfg.behaviorState === 'AMPHIBIOUS_LANDING') {
          leviathan.resetLandingCycle();
          // Place Leviathan right off the concrete landing ramp heading straight onto shore for immediate showcase feedback!
          leviathan.position.set(10, 0, 0);
          leviathan.yaw = Math.PI * 0.5;
          leviathan.currentSpeed = 6.2;
          leviathan.resetWake();
          if (!cfg.droneCam) {
            desiredCamPos.set(16, 13.5, 36);
            desiredTarget.set(28, 4.2, 0);
            camTransitionActive = true;
          }
        }
      }

      // Handle DRONE CAM (180m) toggle
      if (cfg.droneCam !== lastDroneCam) {
        lastDroneCam = cfg.droneCam;
        camTransitionActive = true;
        if (cfg.droneCam) {
          desiredCamPos.set(
            leviathan.position.x - 40,
            180,
            leviathan.position.z + 132
          );
          desiredTarget.set(leviathan.position.x + 12, 2, leviathan.position.z);
        } else {
          const fx = Math.sin(leviathan.yaw);
          const fz = Math.cos(leviathan.yaw);
          const sideX = fz;
          const sideZ = -fx;
          desiredCamPos.set(
            leviathan.position.x + fx * 22.8 + sideX * 26.8,
            9.2,
            leviathan.position.z + fz * 22.8 + sideZ * 26.8
          );
          desiredTarget.set(
            leviathan.position.x + fx * 0.6,
            5.0,
            leviathan.position.z + fz * 0.6
          );
        }
      }

      // Raycast mouse cursor across concrete quay dock OR ocean water for FOLLOW_CURSOR
      if (cfg.behaviorState === 'FOLLOW_CURSOR') {
        raycaster.setFromCamera(pointerNdc, camera);
        const dockHits = raycaster.intersectObjects(portEnv.clickTargets, false);
        if (dockHits.length > 0) {
          cursorWorld.copy(dockHits[0].point);
        } else if (raycaster.ray.intersectPlane(waterPlane, tmpVec)) {
          cursorWorld.set(
            THREE.MathUtils.clamp(tmpVec.x, -70, 92),
            0,
            THREE.MathUtils.clamp(tmpVec.z, -58, 58)
          );
        }
        const terrainAtCursor = getHarborTerrainHeight(cursorWorld.x, cursorWorld.z);
        cursorRing.visible = true;
        cursorRing.position.set(
          cursorWorld.x,
          Math.max(0.25, terrainAtCursor.height + 0.18),
          cursorWorld.z
        );
      } else {
        cursorRing.visible = false;
      }

      targetRing.scale.setScalar(1 + Math.sin(totalTime * 4.2) * 0.1);

      // Tick LEVIATHAN dreadnought
      leviathan.update(dt, cfg.behaviorState, {
        speedMultiplier: cfg.speedMult,
        waveHeightScale: cfg.waveHeightScale,
        waterY: 0,
        cursorTarget: cfg.behaviorState === 'FOLLOW_CURSOR' ? cursorWorld : null,
        siegeTarget: siegeTargetPos,
        shieldActive: cfg.shieldOn || cfg.behaviorState === 'SHIELD_OVERDRIVE',
        terrainSampler: getHarborTerrainHeight,
      });

      // Throttled HUD propulsion mode badge update (never 60Hz setState)
      hudSyncAccum += dt;
      if (hudSyncAccum >= 0.25) {
        hudSyncAccum = 0;
        const nextMode: 'NAVAL CATAMARAN' | 'CHENILLES AMPHIBIES' =
          leviathan.treadDeploy > 0.45 ? 'CHENILLES AMPHIBIES' : 'NAVAL CATAMARAN';
        if (nextMode !== lastModeHud) {
          lastModeHud = nextMode;
          setModeBadge(nextMode);
        }
      }

      // Sync GLSL storm ocean shader uniforms
      waterMat.uniforms.uTime.value = totalTime;
      waterMat.uniforms.uWaveScale.value = cfg.waveHeightScale;
      waterMat.uniforms.uShipPos.value.copy(leviathan.position);
      waterMat.uniforms.uShipForward.value.set(
        Math.sin(leviathan.yaw),
        0,
        Math.cos(leviathan.yaw)
      );
      waterMat.uniforms.uChargeGlow.value = leviathan.isSiegeActive() ? 1.0 : 0.0;

      // Update falling slanted storm rain streaks (hide drops within 12m of camera lens!)
      const rainCenterX = controls.target.x;
      const rainCenterZ = controls.target.z;
      for (let i = 0; i < RAIN_COUNT; i++) {
        const drop = rainDrops[i];
        drop.y -= drop.speed * dt;
        drop.x -= 6.5 * dt;
        if (drop.y < 0) {
          drop.y = 48 + Math.random() * 14;
          drop.x = (Math.random() - 0.5) * 130;
          drop.z = (Math.random() - 0.5) * 130;
        }
        const rx = rainCenterX + drop.x;
        const rz = rainCenterZ + drop.z;
        const nearCam =
          Math.hypot(rx - camera.position.x, drop.y - camera.position.y, rz - camera.position.z) <
          12.5;
        rainDummy.position.set(rx, drop.y, rz);
        rainDummy.rotation.set(0, 0, -0.14);
        rainDummy.scale.setScalar(nearCam ? 0.001 : 1.0);
        rainDummy.updateMatrix();
        rainMesh.setMatrixAt(i, rainDummy.matrix);
      }
      rainMesh.instanceMatrix.needsUpdate = true;

      // Smooth damped camera preset transitions (cancelled on user drag)
      if (camTransitionActive && !userDragging) {
        const alpha = 1 - Math.exp(-5.2 * dt);
        camera.position.lerp(desiredCamPos, alpha);
        controls.target.lerp(desiredTarget, alpha);
        if (
          camera.position.distanceTo(desiredCamPos) < 0.35 &&
          controls.target.distanceTo(desiredTarget) < 0.35
        ) {
          camTransitionActive = false;
        }
      } else if (!userDragging && !cfg.droneCam) {
        // Gentle target tracking so Leviathan stays nicely centered while cruising
        const trackAlpha = 1 - Math.exp(-2.2 * dt);
        tmpVec.set(
          leviathan.position.x + Math.sin(leviathan.yaw) * 1.2,
          leviathan.position.y + 3.2,
          leviathan.position.z + Math.cos(leviathan.yaw) * 1.2
        );
        controls.target.lerp(tmpVec, trackAlpha);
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
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      resizeObserver.disconnect();
      controls.dispose();
      leviathan.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      portEnv.dispose();
      rainGeo.dispose();
      rainMat.dispose();
      targetRing.geometry.dispose();
      (targetRing.material as THREE.Material).dispose();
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
      className="relative w-screen h-screen overflow-hidden bg-[#080F1C] select-none"
      data-testid="leviathan-showcase-root"
    >
      {/* Fullscreen 3D Stormy Night Harbor Viewport */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Top-Left Minimal Unit Spec Lockup */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-1 max-w-[395px]">
        <div className="aegis-panel px-3.5 py-2 border-l-2 border-l-[#FF1E42]">
          <div className="font-display text-xs sm:text-sm font-bold tracking-[0.18em] text-white whitespace-nowrap">
            LEVIATHAN — CROISEUR AMPHIBIE
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[10px] font-mono-num tracking-[0.08em] text-slate-300 whitespace-nowrap">
            <span className="text-amber-300 font-semibold">{modeBadge}</span>
            <span className="text-slate-600">|</span>
            <span className="text-cyan-300 truncate">{STATE_LABELS[behaviorState]}</span>
          </div>
        </div>
      </div>

      {/* Top-Center Heavy Unit Health Bar Preview (LEVIATHAN — 950 / 950 HP) */}
      <div className="pointer-events-none fixed top-4 left-1/2 -translate-x-1/2 z-20 w-[min(92vw,420px)]">
        <div className="aegis-panel px-4 py-2 border-t-2 border-t-[#FF1E42]">
          <div className="flex items-center justify-between text-[11px] font-display font-bold tracking-[0.18em] text-white">
            <span>LEVIATHAN</span>
            <span className="font-mono-num text-[#FF4D6A]">950 / 950 HP</span>
          </div>
          <div className="mt-1.5 h-2 w-full bg-[#15080e] border border-[#FF1E42]/45 overflow-hidden">
            <div className="h-full w-full bg-gradient-to-r from-[#b80f2c] via-[#FF1E42] to-[#ff6b4a]" />
          </div>
          <div className="mt-1 flex items-center justify-between gap-3 text-[9px] font-mono-num tracking-[0.1em] uppercase text-slate-400 whitespace-nowrap">
            <span>CUIRASSÉ DE SIÈGE · ARTILLERIE PLASMA ×2</span>
            <span className="text-rose-300">CIBLE PRIORITAIRE</span>
          </div>
        </div>
      </div>

      {/* Top-Right Return Button */}
      <div className="fixed top-4 right-4 z-20">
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
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[min(96vw,960px)]">
        <div className="flex justify-center mb-1.5">
          <button
            type="button"
            onClick={() => setDockCollapsed((c) => !c)}
            className="aegis-panel px-3 py-0.5 font-mono-num text-[10px] tracking-[0.16em] uppercase text-slate-300 hover:text-white cursor-pointer"
          >
            {dockCollapsed ? '▲ AFFICHER CONTRÔLES LEVIATHAN' : '▼ MASQUER CONTRÔLES'}
          </button>
        </div>

        {!dockCollapsed && (
          <div className="aegis-panel px-4 py-3 flex flex-col gap-2.5 shadow-[0_8px_36px_rgba(0,0,0,0.85)]">
            {/* Row 1: Action Buttons */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                data-leviathan-cruise="true"
                onClick={() => triggerState('NAVAL_CRUISE')}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  behaviorState === 'NAVAL_CRUISE'
                    ? 'bg-[#00F0FF]/20 border-[#00F0FF] text-white'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-cyan-400/60 hover:text-white'
                }`}
              >
                NAVAL CRUISE
              </button>

              <button
                type="button"
                data-leviathan-siege="true"
                onClick={() => triggerState('SIEGE_BOMBARDMENT')}
                className={`px-3.5 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  behaviorState === 'SIEGE_BOMBARDMENT'
                    ? 'bg-[#FF2A4B]/30 border-[#FF2A4B] text-white'
                    : 'bg-[#220a12]/90 border-[#FF2A4B]/60 text-rose-200 hover:bg-[#FF2A4B]/25 hover:text-white'
                }`}
              >
                FIRE SIEGE SALVO
              </button>

              <button
                type="button"
                data-leviathan-landing="true"
                onClick={() => triggerState('AMPHIBIOUS_LANDING')}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  behaviorState === 'AMPHIBIOUS_LANDING'
                    ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-amber-400/60 hover:text-white'
                }`}
              >
                AMPHIBIOUS LANDING
              </button>

              <button
                type="button"
                data-leviathan-shield="true"
                onClick={() => setShieldOn((s) => !s)}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  shieldOn
                    ? 'bg-[#FF1E42]/28 border-[#FF1E42] text-rose-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-[#FF1E42]/60 hover:text-white'
                }`}
              >
                TOGGLE SHIELD {shieldOn ? '· ON' : '· OFF'}
              </button>

              <button
                type="button"
                data-leviathan-cursor="true"
                onClick={() => triggerState('FOLLOW_CURSOR')}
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
                data-leviathan-dronecam="true"
                onClick={() => setDroneCam((d) => !d)}
                className={`px-3 py-1.5 font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase border transition-colors cursor-pointer ${
                  droneCam
                    ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100'
                    : 'bg-[#0b1322]/90 border-slate-700/80 text-slate-300 hover:border-emerald-400/60 hover:text-white'
                }`}
              >
                TOGGLE DRONE CAM {droneCam ? '· 180M' : '· ORBIT'}
              </button>
            </div>

            {/* Row 2: Speed & Storm Wave Height Sliders */}
            <div className="flex flex-wrap items-center justify-between gap-5 pt-1 border-t border-white/10">
              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[200px]">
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

              <label className="flex items-center gap-2.5 text-[10px] font-mono-num uppercase tracking-wider text-slate-300 flex-1 min-w-[220px]">
                <span className="shrink-0">Storm Wave Height</span>
                <input
                  type="range"
                  min="0.0"
                  max="2.0"
                  step="0.1"
                  value={waveHeightScale}
                  onChange={(e) => setWaveHeightScale(Number(e.target.value))}
                  className="w-full accent-[#FF2A4B] cursor-pointer"
                />
                <span className="w-9 text-right text-rose-300">
                  {waveHeightScale.toFixed(1)}×
                </span>
              </label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
