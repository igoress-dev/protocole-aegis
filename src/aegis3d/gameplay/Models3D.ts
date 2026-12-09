import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mergeStaticMeshes } from './mergeStaticMeshes';
import { HQ_RADIUS } from '../game/rules';
import type { TurretType } from '../game/types';

/**
 * Normalizes a primitive geometry (non-indexed, normals) and bakes a uniform linear RGB
 * vertex color so parts of different albedo can share one MeshStandardMaterial & draw call.
 */
function tintGeometryColor(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = (geo.index ? geo.toNonIndexed() : geo.clone()) as THREE.BufferGeometry;
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.dispose();
  return g;
}

/**
 * Merges coplanar horizontal additive rings/discs into ONE geometry using grayscale vertex
 * brightness weights (`AdditiveBlending`: `mat.color * brightness` is mathematically identical
 * to `mat.color * opacity`, while preserving live `mat.color.setHex(...)` tinting).
 */
function mergeAdditiveRings(
  parts: Array<{ geo: THREE.BufferGeometry; brightness: number; y: number }>
): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  for (const p of parts) {
    const g = (p.geo.index ? p.geo.toNonIndexed() : p.geo.clone()) as THREE.BufferGeometry;
    g.rotateX(-Math.PI / 2);
    if (p.y !== 0) g.translate(0, p.y, 0);
    if (!g.attributes.normal) g.computeVertexNormals();
    const count = g.attributes.position.count;
    const colors = new Float32Array(count * 3);
    colors.fill(p.brightness);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    prepared.push(g);
    p.geo.dispose();
  }
  const merged = mergeGeometries(prepared, false);
  for (const g of prepared) g.dispose();
  return merged;
}

export interface HqRelayVisuals {
  group: THREE.Group;
  domeUniforms: {
    uTime: { value: number };
    uHealth: { value: number };
    uImpact: { value: number };
    uFlir: { value: number };
  };
  innerRing: THREE.Mesh;
  outerRing: THREE.Mesh;
  /** Procedural shader dome; hidden when the Tripo tower raises its own (tranche F2b). */
  dome: THREE.Mesh;
  /** Sky beam and ground grid: with the rings, the lights the convoy's Tower takes along (lot M2). */
  beam: THREE.Mesh;
  grid: THREE.Mesh;
  /**
   * Central reactor (base, collar, floating crystal) when built with `separateCore`: the
   * Tripo Relay Tower (tranche F2) hides these once loaded. Empty otherwise (merged draws).
   */
  coreParts: readonly THREE.Object3D[];
  update: (dt: number, elapsed: number, hpRatio: number, isFlir: boolean) => void;
  triggerImpact: () => void;
}

export interface HqRelayOptions {
  /**
   * Keep the central reactor out of the static merge (+2 draws) so it can be hidden when the
   * Tripo Relay Tower replaces it. Default false: draws unchanged.
   */
  separateCore?: boolean;
}

/**
 * Luminous cyan Energy Relay (QG) dome, concentric holographic rings,
 * tactical ground grid, and vertical sky-beacon pillar anchored at the Eiffel Tower base.
 */
export function createHqRelayGroup(options: HqRelayOptions = {}): HqRelayVisuals {
  const group = new THREE.Group();
  group.name = 'AegisHqRelay';

  const domeUniforms = {
    uTime: { value: 0 },
    uHealth: { value: 1 },
    uImpact: { value: 0 },
    uFlir: { value: 0 },
  };

  // 1. Hemispherical Fresnel Holographic Energy Dome with hexagonal tech lattice
  const domeGeo = new THREE.SphereGeometry(
    HQ_RADIUS,
    44,
    24,
    0,
    Math.PI * 2,
    0,
    Math.PI * 0.5
  );
  const domeMat = new THREE.ShaderMaterial({
    uniforms: domeUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vNormal = normalize(normalMatrix * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uHealth;
      uniform float uImpact;
      uniform float uFlir;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec2 vUv;

      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndotv = abs(dot(normalize(vNormal), viewDir));
        float fresnel = pow(1.0 - ndotv, 2.0);

        // Dual-frequency tactical energy lattice & sweeping energy pulse
        float scan = 0.5 + 0.5 * sin(vWorldPos.y * 0.55 - uTime * 3.4);
        float latLine = smoothstep(0.93, 1.0, abs(sin(vUv.y * 32.0)));
        float lonLine = smoothstep(0.955, 1.0, abs(sin(vUv.x * 56.0 + uTime * 0.22)));
        float diagLine = smoothstep(0.96, 1.0, abs(sin((vUv.x * 28.0 + vUv.y * 16.0) * 3.14159)));
        float grid = max(max(latLine, lonLine), diagLine * 0.65) * 0.48;

        // Bright ground contact rim
        float groundRim = smoothstep(11.0, 0.0, vWorldPos.y) * 0.85;

        vec3 healthyCol = vec3(0.0, 0.94, 1.0);
        vec3 criticalCol = vec3(1.0, 0.22, 0.34);
        vec3 baseCol = mix(criticalCol, healthyCol, clamp(uHealth, 0.0, 1.0));
        vec3 flirCol = vec3(1.0, 0.76, 0.36);
        baseCol = mix(baseCol, flirCol, uFlir);
        baseCol = mix(baseCol, vec3(1.0, 0.96, 0.96), uImpact * 0.75);

        float alpha = clamp(fresnel * 0.72 + grid * 0.34 + groundRim + scan * 0.07 + uImpact * 0.3, 0.07, 0.88);
        gl_FragColor = vec4(baseCol * (1.1 + fresnel * 0.8), alpha * 0.72);
      }
    `,
  });
  const domeMesh = new THREE.Mesh(domeGeo, domeMat);
  domeMesh.renderOrder = 10;
  group.add(domeMesh);

  // 2. Vertical Luminous Sky-Beacon Pillar rising from HQ core through Eiffel arches
  const beamGeo = new THREE.CylinderGeometry(3.8, 7.6, 280, 20, 1, true);
  beamGeo.translate(0, 140, 0);
  const beamMat = new THREE.ShaderMaterial({
    uniforms: domeUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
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
      uniform float uTime;
      uniform float uHealth;
      uniform float uFlir;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        float fadeTop = pow(1.0 - vUv.y, 1.45);
        float coreEdge = pow(abs(dot(normalize(vNormal), normalize(vViewPos))), 1.15);
        float pulse = 0.8 + 0.2 * sin(vUv.y * 28.0 - uTime * 5.0);
        vec3 col = mix(vec3(1.0, 0.24, 0.35), vec3(0.08, 0.96, 1.0), clamp(uHealth, 0.0, 1.0));
        col = mix(col, vec3(1.0, 0.88, 0.5), uFlir);
        float alpha = fadeTop * coreEdge * pulse * 0.62;
        gl_FragColor = vec4(col * 1.65, alpha);
      }
    `,
  });
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.renderOrder = 9;
  group.add(beamMesh);

  // 3. Radial Holographic Tactical Ground Grid around Eiffel Tower perimeter
  const gridGeo = new THREE.PlaneGeometry((HQ_RADIUS + 46) * 2, (HQ_RADIUS + 46) * 2);
  gridGeo.rotateX(-Math.PI / 2);
  const gridMat = new THREE.ShaderMaterial({
    uniforms: domeUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: `
      varying vec2 vLocal;
      void main() {
        vLocal = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uHealth;
      uniform float uFlir;
      varying vec2 vLocal;
      void main() {
        float dist = length(vLocal);
        float maxR = ${Number(HQ_RADIUS + 46).toFixed(1)};
        if (dist > maxR) discard;

        // Crisp tactical square grid lines every 12m
        vec2 g = abs(fract(vLocal / 12.0 - 0.5) - 0.5) / 0.04;
        float line = 1.0 - min(min(g.x, g.y), 1.0);
        float radialFade = smoothstep(maxR, ${Number(HQ_RADIUS - 6).toFixed(1)}, dist);
        float innerCut = smoothstep(10.0, 18.0, dist);
        float sweep = 0.72 + 0.28 * sin(dist * 0.14 - uTime * 2.4);

        vec3 col = mix(vec3(1.0, 0.22, 0.34), vec3(0.0, 0.92, 1.0), clamp(uHealth, 0.0, 1.0));
        col = mix(col, vec3(1.0, 0.76, 0.36), uFlir);

        float alpha = line * radialFade * innerCut * sweep * 0.24;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const gridMesh = new THREE.Mesh(gridGeo, gridMat);
  gridMesh.position.y = 0.28;
  group.add(gridMesh);

  // 4. Concentric Holographic Ground Rings at Eiffel Tower Base (outer + mid merged into 1 draw)
  const outerRingGeo = mergeAdditiveRings([
    { geo: new THREE.RingGeometry(HQ_RADIUS - 2.0, HQ_RADIUS + 0.8, 72), brightness: 0.88, y: 0.45 },
    { geo: new THREE.RingGeometry(HQ_RADIUS * 0.62, HQ_RADIUS * 0.65, 64), brightness: 0.55, y: 0.52 },
  ]);
  const outerRingMat = new THREE.MeshBasicMaterial({
    color: 0x00f0ff,
    vertexColors: true,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
  group.add(outerRing);

  const innerRingGeo = new THREE.RingGeometry(14, 21, 48);
  innerRingGeo.rotateX(-Math.PI / 2);
  const innerRingMat = new THREE.MeshBasicMaterial({
    color: 0x38f8ff,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    wireframe: true,
  });
  const innerRing = new THREE.Mesh(innerRingGeo, innerRingMat);
  innerRing.position.y = 0.6;
  group.add(innerRing);

  // 5. Core Cyan Relay Beacon Reactor at (0,0,0)
  const coreBaseMat = new THREE.MeshStandardMaterial({
    color: 0x152233,
    roughness: 0.34,
    metalness: 0.85,
  });
  const coreBase = new THREE.Mesh(
    new THREE.CylinderGeometry(6.2, 8.4, 4.8, 8),
    coreBaseMat
  );
  coreBase.position.y = 2.4;
  group.add(coreBase);

  const coreCrystalMat = new THREE.MeshStandardMaterial({
    color: 0x70fbff,
    emissive: 0x00e0ff,
    emissiveIntensity: 2.4,
    roughness: 0.1,
    metalness: 0.2,
  });
  const coreCollar = new THREE.Mesh(
    new THREE.TorusGeometry(6.6, 0.45, 10, 24),
    coreCrystalMat
  );
  coreCollar.rotation.x = Math.PI / 2;
  coreCollar.position.y = 5.0;
  group.add(coreCollar);

  const coreCrystal = new THREE.Mesh(
    new THREE.OctahedronGeometry(4.6, 0),
    coreCrystalMat
  );
  coreCrystal.position.y = 10.2;
  group.add(coreCrystal);

  // 4 Perimeter Energy Pylons around the dome rim
  const pylonGeo = new THREE.CylinderGeometry(1.2, 2.0, 8.2, 6);
  const pylonCapGeo = new THREE.OctahedronGeometry(1.6, 0);
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const px = Math.cos(ang) * (HQ_RADIUS - 3.5);
    const pz = Math.sin(ang) * (HQ_RADIUS - 3.5);
    const pylon = new THREE.Mesh(pylonGeo, coreBaseMat);
    pylon.position.set(px, 4.1, pz);
    group.add(pylon);
    const cap = new THREE.Mesh(pylonCapGeo, coreCrystalMat);
    cap.position.set(px, 9.0, pz);
    group.add(cap);
  }

  // coreCollar + 4 pylonCaps share coreCrystalMat and merge into 1 static emissive draw;
  // coreBase + 4 pylons merge into 1 static metallic draw.
  // `separateCore`: coreBase and coreCollar stay apart so the Tripo tower can hide them.
  const separateCore = options.separateCore === true;
  mergeStaticMeshes(
    group,
    new Set<THREE.Object3D>([
      domeMesh,
      beamMesh,
      gridMesh,
      outerRing,
      innerRing,
      coreCrystal,
      ...(separateCore ? [coreBase, coreCollar] : []),
    ])
  );

  return {
    group,
    domeUniforms,
    innerRing,
    outerRing,
    dome: domeMesh,
    beam: beamMesh,
    grid: gridMesh,
    coreParts: separateCore ? [coreBase, coreCollar, coreCrystal] : [],
    triggerImpact() {
      domeUniforms.uImpact.value = 1.0;
    },
    update(dt: number, elapsed: number, hpRatio: number, isFlir: boolean) {
      domeUniforms.uTime.value = elapsed;
      domeUniforms.uHealth.value = hpRatio;
      domeUniforms.uFlir.value = isFlir ? 1 : 0;
      domeUniforms.uImpact.value = Math.max(0, domeUniforms.uImpact.value - dt * 3.8);
      innerRing.rotation.y = elapsed * 0.5;
      outerRing.rotation.y = -elapsed * 0.16;
      coreCrystal.rotation.y = elapsed * 1.5;
      coreCrystal.position.y = 10.2 + Math.sin(elapsed * 2.5) * 1.2;
      const ringColor = isFlir
        ? 0xffb84d
        : hpRatio < 0.35
          ? 0xff2a4b
          : 0x00f0ff;
      outerRingMat.color.setHex(ringColor);
      innerRingMat.color.setHex(ringColor);
      coreCrystalMat.emissive.setHex(ringColor);
    },
  };
}

export interface KestrelDroneVisuals {
  group: THREE.Group;
  muzzleLeft: THREE.Object3D;
  muzzleRight: THREE.Object3D;
  thrusterMeshes: THREE.Mesh[];
  groundReticle: THREE.Group;
  setFlirMode: (isFlir: boolean) => void;
}

/**
 * High-detail 16-part composite 3D model for the AEGIS-1 Kestrel tactical drone,
 * inspired directly by the sleek white-titanium & slate swept-wing gunship in the concept art.
 */
export function createKestrelDroneGroup(): KestrelDroneVisuals {
  const group = new THREE.Group();
  group.name = 'Aegis1Kestrel';

  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xe3ecf6,
    roughness: 0.32,
    metalness: 0.68,
  });
  const darkArmorMat = new THREE.MeshStandardMaterial({
    color: 0x162030,
    roughness: 0.55,
    metalness: 0.78,
  });
  const canopyMat = new THREE.MeshStandardMaterial({
    color: 0x081524,
    roughness: 0.1,
    metalness: 0.92,
    emissive: 0x005875,
    emissiveIntensity: 0.65,
  });
  const cyanGlowMat = new THREE.MeshBasicMaterial({
    color: 0x00f0ff,
  });
  const hotCoreMat = new THREE.MeshBasicMaterial({
    color: 0xc8fbff,
  });

  // 1. Primary Faceted Fuselage Spine (nose points along -Z)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(0, 6.8);
  hullShape.lineTo(2.3, 2.0);
  hullShape.lineTo(3.1, -4.4);
  hullShape.lineTo(1.5, -6.4);
  hullShape.lineTo(-1.5, -6.4);
  hullShape.lineTo(-3.1, -4.4);
  hullShape.lineTo(-2.3, 2.0);
  hullShape.closePath();
  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 1.85,
    bevelEnabled: true,
    bevelThickness: 0.45,
    bevelSize: 0.35,
    bevelSegments: 2,
  });
  hullGeo.rotateX(Math.PI / 2);
  hullGeo.translate(0, 0.92, 0);
  group.add(new THREE.Mesh(hullGeo, hullMat));

  // 2. Carbon-Slate Spine Armor & Optical Sensor Canopy
  const dorsalPlate = new THREE.Mesh(
    new THREE.BoxGeometry(2.8, 0.55, 6.2),
    darkArmorMat
  );
  dorsalPlate.position.set(0, 1.35, 0.9);
  group.add(dorsalPlate);

  const canopy = new THREE.Mesh(
    new THREE.BoxGeometry(2.0, 0.95, 4.4),
    canopyMat
  );
  canopy.position.set(0, 1.55, -1.2);
  group.add(canopy);

  // 3 & 4. Forward Canard Stabilizers
  const canardGeo = new THREE.BoxGeometry(3.4, 0.25, 1.2);
  const canardL = new THREE.Mesh(canardGeo, darkArmorMat);
  canardL.position.set(-2.5, 0.2, -3.5);
  canardL.rotation.y = 0.4;
  group.add(canardL);

  const canardR = new THREE.Mesh(canardGeo, darkArmorMat);
  canardR.position.set(2.5, 0.2, -3.5);
  canardR.rotation.y = -0.4;
  group.add(canardR);

  // 5 & 6. Swept Delta Main Wings with Carbon-Slate Leading Edge & Glowing Wingtip Rails
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 2.2);
  wingShape.lineTo(9.4, -3.4);
  wingShape.lineTo(8.8, -5.6);
  wingShape.lineTo(0, -3.8);
  wingShape.closePath();
  const wingGeo = new THREE.ExtrudeGeometry(wingShape, {
    depth: 0.48,
    bevelEnabled: true,
    bevelThickness: 0.14,
    bevelSize: 0.12,
    bevelSegments: 1,
  });
  wingGeo.rotateX(Math.PI / 2);

  const rightWing = new THREE.Mesh(wingGeo, hullMat);
  rightWing.position.set(1.8, 0.25, 0.2);
  group.add(rightWing);

  const leftWing = new THREE.Mesh(wingGeo, hullMat);
  leftWing.scale.x = -1;
  leftWing.position.set(-1.8, 0.25, 0.2);
  group.add(leftWing);

  // Glowing wingtip nav strips
  const tipStripGeo = new THREE.BoxGeometry(0.32, 0.32, 2.5);
  for (const sx of [-10.9, 10.9]) {
    const strip = new THREE.Mesh(tipStripGeo, cyanGlowMat);
    strip.position.set(sx, 0.12, 4.4);
    group.add(strip);
  }

  // 7 & 8. Twin Cantilevered Tail Stabilizers
  const finGeo = new THREE.BoxGeometry(0.45, 2.7, 3.9);
  const finL = new THREE.Mesh(finGeo, darkArmorMat);
  finL.position.set(-3.3, 1.25, 4.5);
  finL.rotation.z = 0.46;
  group.add(finL);

  const finR = new THREE.Mesh(finGeo, darkArmorMat);
  finR.position.set(3.3, 1.25, 4.5);
  finR.rotation.z = -0.46;
  group.add(finR);

  // 9 & 10. Twin Underbelly Plasma Railgun Pods + Glowing Accelerator Strips
  const podGeo = new THREE.CylinderGeometry(0.46, 0.62, 4.8, 8);
  podGeo.rotateX(Math.PI / 2);
  const railGeo = new THREE.BoxGeometry(0.22, 0.22, 4.2);
  for (const sx of [-2.5, 2.5]) {
    const pod = new THREE.Mesh(podGeo, darkArmorMat);
    pod.position.set(sx, -0.82, -2.6);
    group.add(pod);

    const rail = new THREE.Mesh(railGeo, cyanGlowMat);
    rail.position.set(sx, -0.45, -2.8);
    group.add(rail);
  }

  const muzzleLeft = new THREE.Object3D();
  muzzleLeft.position.set(-2.5, -0.82, -5.4);
  group.add(muzzleLeft);

  const muzzleRight = new THREE.Object3D();
  muzzleRight.position.set(2.5, -0.82, -5.4);
  group.add(muzzleRight);

  // 11–14. Twin Vector Afterburners (merged pairwise into 2 draws, pivoted at nozzle exit z=6.6)
  const outerPlumeParts: THREE.BufferGeometry[] = [];
  const innerPlumeParts: THREE.BufferGeometry[] = [];
  for (const tx of [-1.55, 1.55]) {
    const nozzle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.92, 1.1, 1.6, 10),
      darkArmorMat
    );
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.set(tx, 0.0, 6.0);
    group.add(nozzle);

    const outer = new THREE.ConeGeometry(1.05, 4.6, 10);
    outer.rotateX(Math.PI / 2);
    outer.translate(tx, 0, 2.2);
    outerPlumeParts.push(outer);

    const inner = new THREE.ConeGeometry(0.55, 2.8, 8);
    inner.rotateX(Math.PI / 2);
    inner.translate(tx, 0, 1.3);
    innerPlumeParts.push(inner);
  }

  const outerPlumes = new THREE.Mesh(mergeGeometries(outerPlumeParts, false), cyanGlowMat);
  outerPlumes.position.set(0, 0, 6.6);
  group.add(outerPlumes);

  const innerPlumes = new THREE.Mesh(mergeGeometries(innerPlumeParts, false), hotCoreMat);
  innerPlumes.position.set(0, 0, 6.6);
  group.add(innerPlumes);

  for (const g of outerPlumeParts) g.dispose();
  for (const g of innerPlumeParts) g.dispose();
  const thrusterMeshes: THREE.Mesh[] = [outerPlumes, innerPlumes];

  // Cyan dorsal energy spine
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.2, 6.8), cyanGlowMat);
  stripe.position.set(0, 2.02, 0.4);
  group.add(stripe);

  mergeStaticMeshes(
    group,
    new Set<THREE.Object3D>([...thrusterMeshes, muzzleLeft, muzzleRight])
  );

  // Ground holographic targeting reticle projected beneath the Kestrel drone (1 merged draw)
  const groundReticle = new THREE.Group();
  const retMat = new THREE.MeshBasicMaterial({
    color: 0x00f0ff,
    vertexColors: true,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const retMesh = new THREE.Mesh(
    mergeAdditiveRings([
      { geo: new THREE.RingGeometry(9.0, 10.1, 48), brightness: 0.48, y: 0 },
      { geo: new THREE.RingGeometry(2.2, 2.8, 24), brightness: 0.78, y: 0.02 },
    ]),
    retMat
  );
  groundReticle.add(retMesh);

  return {
    group,
    muzzleLeft,
    muzzleRight,
    thrusterMeshes,
    groundReticle,
    setFlirMode(isFlir: boolean) {
      if (isFlir) {
        hullMat.color.setHex(0xfff0d4);
        hullMat.emissive.setHex(0xff9830);
        hullMat.emissiveIntensity = 0.85;
        cyanGlowMat.color.setHex(0xffffff);
        hotCoreMat.color.setHex(0xffffff);
        retMat.color.setHex(0xffc878);
      } else {
        hullMat.color.setHex(0xe3ecf6);
        hullMat.emissive.setHex(0x000000);
        hullMat.emissiveIntensity = 0;
        cyanGlowMat.color.setHex(0x00f0ff);
        hotCoreMat.color.setHex(0xc8fbff);
        retMat.color.setHex(0x00f0ff);
      }
    },
  };
}

export interface TurretVisual {
  group: THREE.Group;
  head: THREE.Group;
  barrelSpinGroup?: THREE.Group;
  muzzle: THREE.Object3D;
  rangeRing: THREE.Mesh;
  rangeFill?: THREE.Mesh;
}

/**
 * High-detail composite 3D turret models (6-barrel Rotary Gatling or Heavy Plasma Mortar)
 * with holographic base pads and translucent range area preview matching the concept art.
 */
/** Outer radius (m) of the holographic base pad under a procedural turret. */
export const TURRET_PAD_RADIUS = 7.0;

/**
 * Holographic base pad + outer range ring of a turret, merged into 1 additive draw.
 * `padRadius` (default: the procedural pad) lets a larger model show its real footprint.
 */
export function createTurretRangeRing(
  type: TurretType,
  range: number,
  isHologram: boolean,
  padRadius = TURRET_PAD_RADIUS
): THREE.Mesh {
  const accentHex = type === 'mortar' ? 0xffb800 : 0x00f0ff;
  return new THREE.Mesh(
    mergeAdditiveRings([
      {
        geo: new THREE.RingGeometry(padRadius - 1.4, padRadius, 36),
        brightness: isHologram ? 0.85 : 0.72,
        y: 0.25,
      },
      {
        geo: new THREE.CircleGeometry(padRadius - 1.5, 24),
        brightness: isHologram ? 0.24 : 0.14,
        y: 0.2,
      },
      {
        geo: new THREE.RingGeometry(range - 1.4, range, 72),
        brightness: isHologram ? 0.78 : 0.24,
        y: 0.38,
      },
    ]),
    new THREE.MeshBasicMaterial({
      color: accentHex,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
}

export function createTurretModel(
  type: TurretType,
  range: number,
  isHologram = false,
  /** Placement hologram of a larger (Tripo) turret: pad drawn at its real footprint. */
  padRadius = TURRET_PAD_RADIUS
): TurretVisual {
  if (type === 'trident') return createTridentGhost(range, isHologram, padRadius);
  if (type === 'emp_pylon') return createPylonGhost(range, isHologram, padRadius);
  if (type === 'repair_beacon') return createBeaconGhost(range, isHologram, padRadius);
  const group = new THREE.Group();
  const head = new THREE.Group();
  const muzzle = new THREE.Object3D();

  const accentHex = type === 'gatling' ? 0x00f0ff : 0xffb800;

  // Deployed turrets share ONE vertex-colored metallic material across dark slate & steel plates
  // so base, aiming head, and spinning barrels collapse to 1 metallic draw per rigid pivot.
  const metalMat = isHologram
    ? new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.48,
      })
    : new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.38,
        metalness: 0.78,
      });

  const makeMetalGeo = (geo: THREE.BufferGeometry, hex: number) =>
    isHologram ? geo : tintGeometryColor(geo, hex);

  const glowMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: isHologram,
    opacity: isHologram ? 0.78 : 1.0,
  });

  // Holographic base pad rings + outer range ring merged into 1 additive draw call
  const rangeRing = createTurretRangeRing(type, range, isHologram, padRadius);
  group.add(rangeRing);

  let rangeFill: THREE.Mesh | undefined;
  if (isHologram) {
    rangeFill = new THREE.Mesh(
      new THREE.CircleGeometry(range - 1.4, 64),
      new THREE.MeshBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: 0.11,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      })
    );
    rangeFill.rotation.x = -Math.PI / 2;
    rangeFill.position.y = 0.32;
    group.add(rangeFill);
  }

  // Armored Octagonal Plinth + 4 Stabilizer Outrigger Legs (merged into 1 static base draw)
  const DARK_SLATE = 0x162233;
  const STEEL_ARMOR = 0x8ea7c2;

  const plinth = new THREE.Mesh(
    makeMetalGeo(new THREE.CylinderGeometry(4.2, 5.4, 2.6, 8), DARK_SLATE),
    metalMat
  );
  plinth.position.y = 1.3;
  group.add(plinth);

  const legGeo = makeMetalGeo(new THREE.BoxGeometry(1.3, 1.4, 3.6), DARK_SLATE);
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const leg = new THREE.Mesh(legGeo, metalMat);
    leg.position.set(Math.cos(ang) * 4.5, 0.8, Math.sin(ang) * 4.5);
    leg.rotation.y = -ang + Math.PI / 2;
    group.add(leg);
  }

  head.position.y = 4.4;
  group.add(head);

  // Axisymmetric glowing neck collar sits under `head` (world y = 3.0) so it merges with head glow
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(2.9, 3.4, 1.2, 8),
    glowMat
  );
  collar.position.y = -1.4;
  head.add(collar);

  let barrelSpinGroup: THREE.Group | undefined;

  if (type === 'gatling') {
    // Faceted Armored Turret Housing + Ammo Drum + Target Optics
    const body = new THREE.Mesh(
      makeMetalGeo(new THREE.BoxGeometry(4.6, 3.0, 5.6), STEEL_ARMOR),
      metalMat
    );
    head.add(body);

    const sidePodGeo = makeMetalGeo(
      new THREE.CylinderGeometry(1.1, 1.1, 3.4, 8),
      DARK_SLATE
    );
    const sidePodL = new THREE.Mesh(sidePodGeo, metalMat);
    sidePodL.rotation.x = Math.PI / 2;
    sidePodL.position.set(-2.7, -0.2, 0.4);
    head.add(sidePodL);

    const sidePodR = new THREE.Mesh(sidePodGeo, metalMat);
    sidePodR.rotation.x = Math.PI / 2;
    sidePodR.position.set(2.7, -0.2, 0.4);
    head.add(sidePodR);

    const optic = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.0, 1.6), glowMat);
    optic.position.set(0, 1.9, -0.8);
    head.add(optic);

    // Rotary Multi-Barrel Cluster (spins while firing)
    barrelSpinGroup = new THREE.Group();
    barrelSpinGroup.position.set(0, 0.1, -3.2);
    head.add(barrelSpinGroup);

    const rawBarrelGeo = new THREE.CylinderGeometry(0.24, 0.24, 6.8, 6);
    rawBarrelGeo.rotateX(Math.PI / 2);
    const barrelGeo = makeMetalGeo(rawBarrelGeo, DARK_SLATE);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const b = new THREE.Mesh(barrelGeo, metalMat);
      b.position.set(Math.cos(a) * 0.78, Math.sin(a) * 0.78, -2.5);
      barrelSpinGroup.add(b);
    }

    // Dual Barrel Clamps + Glowing Muzzle Ring
    const rearClamp = new THREE.Mesh(
      makeMetalGeo(new THREE.CylinderGeometry(1.15, 1.15, 0.55, 12), STEEL_ARMOR),
      metalMat
    );
    rearClamp.rotation.x = Math.PI / 2;
    rearClamp.position.set(0, 0, -1.4);
    barrelSpinGroup.add(rearClamp);

    const muzzleClamp = new THREE.Mesh(
      new THREE.CylinderGeometry(1.15, 1.15, 0.55, 12),
      glowMat
    );
    muzzleClamp.rotation.x = Math.PI / 2;
    muzzleClamp.position.set(0, 0, -4.6);
    barrelSpinGroup.add(muzzleClamp);

    muzzle.position.set(0, 0.1, -9.2);
    head.add(muzzle);
  } else {
    // Heavy Plasma Mortar Cradle, Armored Shield & Elevated Induction Cannon
    const cradleGeo = makeMetalGeo(new THREE.BoxGeometry(1.2, 4.0, 4.8), DARK_SLATE);
    const cradleL = new THREE.Mesh(cradleGeo, metalMat);
    cradleL.position.set(-2.5, 1.0, 0);
    head.add(cradleL);

    const cradleR = new THREE.Mesh(cradleGeo, metalMat);
    cradleR.position.set(2.5, 1.0, 0);
    head.add(cradleR);

    const breach = new THREE.Mesh(new THREE.SphereGeometry(2.1, 12, 10), glowMat);
    breach.position.set(0, 1.5, 0.6);
    head.add(breach);

    const tubeGroup = new THREE.Group();
    tubeGroup.position.set(0, 1.8, 0.2);
    tubeGroup.rotation.x = Math.PI * 0.28;
    head.add(tubeGroup);

    const tube = new THREE.Mesh(
      makeMetalGeo(new THREE.CylinderGeometry(1.4, 2.0, 8.2, 12), STEEL_ARMOR),
      metalMat
    );
    tube.position.y = 2.9;
    tubeGroup.add(tube);

    // Triple glowing plasma induction coils around mortar barrel
    for (const cy of [1.5, 3.8, 6.1]) {
      const coil = new THREE.Mesh(
        new THREE.TorusGeometry(1.75, 0.3, 8, 16),
        glowMat
      );
      coil.rotation.x = Math.PI / 2;
      coil.position.y = cy;
      tubeGroup.add(coil);
    }

    muzzle.position.set(0, 7.8, -3.7);
    head.add(muzzle);
  }

  const keep = new Set<THREE.Object3D>([head, muzzle, rangeRing]);
  if (barrelSpinGroup) keep.add(barrelSpinGroup);
  if (rangeFill) keep.add(rangeFill);
  mergeStaticMeshes(group, keep);

  return { group, head, barrelSpinGroup, muzzle, rangeRing, rangeFill };
}

/**
 * P1c-3e: placement ghost of the TRIDENT buoy-turret (and its stand-in while the Tripo model
 * loads): a floating drum, a turntable head and twin rail-guns, at the in-game size
 * (Ø 16 m, 15.4 m out of the water). One cyan material.
 */
function createTridentGhost(range: number, isHologram: boolean, padRadius: number): TurretVisual {
  const group = new THREE.Group();
  group.name = 'TridentGhost';
  const mat = isHologram
    ? new THREE.MeshBasicMaterial({ color: 0x00f0ff, transparent: true, opacity: 0.48 })
    : new THREE.MeshStandardMaterial({ color: 0xdce3eb, roughness: 0.45, metalness: 0.4 });
  const rangeRing = createTurretRangeRing('trident', range, isHologram, padRadius);
  group.add(rangeRing);
  let rangeFill: THREE.Mesh | undefined;
  if (isHologram) {
    rangeFill = new THREE.Mesh(
      new THREE.CircleGeometry(range - 1.4, 64),
      new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.11,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      })
    );
    rangeFill.rotation.x = -Math.PI / 2;
    rangeFill.position.y = 0.32;
    group.add(rangeFill);
  }
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(8, 7, 8.5, 20), mat);
  drum.position.y = 4.25;
  group.add(drum);
  const head = new THREE.Group();
  head.position.y = 8.5;
  group.add(head);
  const block = new THREE.Mesh(new THREE.BoxGeometry(6.5, 3.6, 7.5), mat);
  block.position.y = 1.8;
  head.add(block);
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 11), mat);
    rail.position.set(side * 1.3, 2.4, -8);
    head.add(rail);
  }
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 2.4, -13.5);
  head.add(muzzle);
  return { group, head, muzzle, rangeRing, rangeFill };
}

/**
 * F4c — a deployed EMP Pylon: a turret visual whose `head` holds the two levitating rings
 * (tilted by the engine while a Sapper EMP has it short-circuited), plus its own animation:
 * rings that counter-rotate and bob, crackling arcs between them, the aura disc on the ground
 * and the flash of a pulse.
 */
export interface PylonVisual extends TurretVisual {
  /** `active`: aura on (not EMP-disabled). */
  tick(dt: number, active: boolean): void;
  /** The EMP pulse: the aura flashes. */
  pulse(): void;
}

/** Aura disc and its outer ring on the ground: brighter than a turret's range ring. */
export function createPylonAura(range: number, isHologram: boolean, padRadius: number): { ring: THREE.Mesh; fill: THREE.Mesh } {
  const ring = new THREE.Mesh(
    mergeAdditiveRings([
      { geo: new THREE.RingGeometry(padRadius - 1.4, padRadius, 36), brightness: 0.8, y: 0.25 },
      { geo: new THREE.RingGeometry(range - 1.6, range, 96), brightness: isHologram ? 0.85 : 0.6, y: 0.38 },
      { geo: new THREE.RingGeometry(range * 0.66 - 0.5, range * 0.66, 72), brightness: 0.28, y: 0.36 },
      { geo: new THREE.RingGeometry(range * 0.33 - 0.5, range * 0.33, 48), brightness: 0.22, y: 0.34 },
    ]),
    new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
  const fill = new THREE.Mesh(
    new THREE.CircleGeometry(range - 1.6, 72),
    new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: isHologram ? 0.11 : 0.06,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
  fill.rotation.x = -Math.PI / 2;
  fill.position.y = 0.3;
  return { ring, fill };
}

/**
 * Animation shared by the Tripo pylon and the procedural one: counter-rotating rings, bobbing,
 * arcs between them (regenerated every ~45 ms), aura flash on a pulse.
 */
export function animatePylon(parts: {
  rings: readonly THREE.Object3D[];
  ringY: readonly number[];
  arcs: THREE.LineSegments;
  arcRadius: number;
  fill: THREE.Mesh;
  ring: THREE.Mesh;
}): { tick(dt: number, active: boolean): void; pulse(): void } {
  let t = Math.random() * 10;
  let arcTimer = 0;
  let flash = 0;
  let seed = 11;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const fillMat = parts.fill.material as THREE.MeshBasicMaterial;
  const baseFill = fillMat.opacity;
  const ringMat = parts.ring.material as THREE.MeshBasicMaterial;
  const arcMat = parts.arcs.material as THREE.LineBasicMaterial;
  const pos = parts.arcs.geometry.getAttribute('position') as THREE.BufferAttribute;
  const segs = pos.count / 2;
  return {
    tick(dt, active) {
      t += dt;
      const k = active ? 1 : 0.15;
      parts.rings.forEach((r, i) => {
        r.rotation.y += (i % 2 === 0 ? 1 : -1) * 1.4 * k * dt;
        r.position.y = parts.ringY[i]! + Math.sin(t * 1.3 + i * 1.7) * 0.35 * k;
      });
      flash = Math.max(0, flash - dt * 2.2);
      fillMat.opacity = active ? baseFill + 0.18 * flash + Math.sin(t * 2.1) * 0.012 : 0.015;
      ringMat.opacity = active ? 1 : 0.35;
      arcMat.opacity = active ? 0.85 : 0;
      arcTimer -= dt;
      if (!active || arcTimer > 0) return;
      arcTimer = 0.045;
      // A few jagged arcs between the two rings
      const y0 = parts.ringY[0] ?? 0;
      const y1 = parts.ringY[parts.ringY.length - 1] ?? y0;
      const r = parts.arcRadius;
      const perArc = 5;
      const arcsN = Math.floor(segs / perArc);
      let v = 0;
      for (let a = 0; a < arcsN; a++) {
        const ang = rand() * Math.PI * 2;
        const ang2 = ang + (rand() - 0.5) * 0.9;
        let px = Math.cos(ang) * r;
        let py = y0;
        let pz = Math.sin(ang) * r;
        for (let sI = 1; sI <= perArc; sI++) {
          const f = sI / perArc;
          const an = ang + (ang2 - ang) * f;
          const jitter = sI < perArc ? (rand() - 0.5) * r * 0.25 : 0;
          const qx = Math.cos(an) * (r + jitter);
          const qy = y0 + (y1 - y0) * f + (sI < perArc ? (rand() - 0.5) * 0.8 : 0);
          const qz = Math.sin(an) * (r + jitter);
          pos.setXYZ(v++, px, py, pz);
          pos.setXYZ(v++, qx, qy, qz);
          px = qx;
          py = qy;
          pz = qz;
        }
      }
      pos.needsUpdate = true;
    },
    pulse() {
      flash = 1;
    },
  };
}

/** Line segments for the pylon arcs (6 arcs of 5 segments). */
export function createPylonArcs(): THREE.LineSegments {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6 * 5 * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  const arcs = new THREE.LineSegments(
    g,
    new THREE.LineBasicMaterial({
      color: 0x9ff8ff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
  );
  arcs.frustumCulled = false;
  return arcs;
}

/** Procedural EMP Pylon: placement hologram, and stand-in until the Tripo model is loaded. */
function createPylonGhost(range: number, isHologram: boolean, padRadius: number): PylonVisual {
  const group = new THREE.Group();
  group.name = 'PylonGhost';
  const mat = isHologram
    ? new THREE.MeshBasicMaterial({ color: 0x00f0ff, transparent: true, opacity: 0.48 })
    : new THREE.MeshStandardMaterial({ color: 0xdce3eb, roughness: 0.4, metalness: 0.35 });
  const { ring, fill } = createPylonAura(range, isHologram, padRadius);
  group.add(ring);
  group.add(fill);
  // Proportions of the Tripo model: 38.5 m high, rings Ø 18 m near the top
  const base = new THREE.Mesh(new THREE.CylinderGeometry(6, 7.5, 4, 8), mat);
  base.position.y = 2;
  group.add(base);
  const column = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.4, 30, 8), mat);
  column.position.y = 19;
  group.add(column);
  const head = new THREE.Group();
  group.add(head);
  const ringY = [30, 36];
  const rings = ringY.map((y) => {
    const r = new THREE.Mesh(new THREE.TorusGeometry(8.8, 0.55, 8, 48), mat);
    r.rotation.x = Math.PI / 2;
    const holder = new THREE.Group();
    holder.position.y = y;
    holder.add(r);
    head.add(holder);
    return holder;
  });
  const arcs = createPylonArcs();
  if (!isHologram) head.add(arcs);
  const muzzle = new THREE.Object3D();
  muzzle.position.y = 33;
  head.add(muzzle);
  const anim = animatePylon({ rings, ringY, arcs, arcRadius: 8.8, fill, ring });
  return { group, head, muzzle, rangeRing: ring, rangeFill: isHologram ? fill : undefined, ...anim };
}

// ---------------------------------------------------------------------------------- F4d

/** Emerald-cyan of the Repair Beacon (bible #07). */
export const BEACON_GREEN = 0x00ffd1;

/**
 * F4d — a deployed Repair Beacon: a turret visual with its own animation: the light column
 * (bible: 24 m × 3.5), three counter-rotating holographic rings round it, the nanite vortex
 * and the nanite streams to the units it repairs.
 */
export interface BeaconVisual extends TurretVisual {
  /**
   * `active`: working (not EMP-disabled); the first `count` of `targets`: world points it is
   * repairing this frame (up to 6 are drawn).
   */
  tick(dt: number, active: boolean, targets: readonly THREE.Vector3[], count: number): void;
}

const additive = (color: number, opacity: number) =>
  new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

/** Repair reach on the ground: pad + faint emerald ring at the turrets' reach. */
export function createBeaconAura(range: number, isHologram: boolean, padRadius: number): THREE.Mesh {
  return new THREE.Mesh(
    mergeAdditiveRings([
      { geo: new THREE.RingGeometry(padRadius - 1.4, padRadius, 36), brightness: 0.8, y: 0.25 },
      { geo: new THREE.CircleGeometry(padRadius - 1.5, 24), brightness: isHologram ? 0.24 : 0.12, y: 0.2 },
      { geo: new THREE.RingGeometry(range - 1.2, range, 96), brightness: isHologram ? 0.8 : 0.22, y: 0.38 },
    ]),
    new THREE.MeshBasicMaterial({
      color: BEACON_GREEN,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
}

const MAX_STREAMS = 6;
const STREAM_DOTS = 10;
const VORTEX_DOTS = 140;

/**
 * Light column, holographic rings, nanite vortex and streams above a pod whose top is at
 * `podTop` (group-local metres); returns them in one group and their animation.
 */
export function createBeaconFx(
  podTop: number,
  columnTop: number
): { group: THREE.Group; tick: BeaconVisual['tick']; attach(owner: THREE.Object3D): void } {
  const group = new THREE.Group();
  group.name = 'BeaconFx';
  const h = Math.max(1, columnTop - podTop);
  const core = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.9, h, 16, 1, true), additive(BEACON_GREEN, 0.42));
  core.position.y = podTop + h / 2;
  const halo = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 4.4, h, 20, 1, true), additive(BEACON_GREEN, 0.12));
  halo.position.y = podTop + h / 2;
  group.add(core, halo);
  const rings = [0.12, 0.3, 0.5].map((f, i) => {
    const r = new THREE.Mesh(new THREE.TorusGeometry(6.5 - i * 1.2, 0.18, 6, 48), additive(BEACON_GREEN, 0.55));
    r.rotation.x = Math.PI / 2;
    const holder = new THREE.Group();
    holder.position.y = podTop + h * f;
    holder.add(r);
    group.add(holder);
    return holder;
  });

  const dotsMat = new THREE.PointsMaterial({
    color: BEACON_GREEN,
    size: 1.8,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const vortexGeo = new THREE.BufferGeometry();
  vortexGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(VORTEX_DOTS * 3), 3).setUsage(THREE.DynamicDrawUsage));
  const vortex = new THREE.Points(vortexGeo, dotsMat);
  vortex.frustumCulled = false;
  group.add(vortex);

  const streamGeo = new THREE.BufferGeometry();
  streamGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(MAX_STREAMS * STREAM_DOTS * 3), 3).setUsage(THREE.DynamicDrawUsage)
  );
  const streams = new THREE.Points(streamGeo, dotsMat.clone());
  (streams.material as THREE.PointsMaterial).size = 3;
  streams.frustumCulled = false;
  group.add(streams);

  let owner: THREE.Object3D = group;
  let t = Math.random() * 10;
  let glow = 1;
  const local = new THREE.Vector3();
  const coreMat = core.material as THREE.MeshBasicMaterial;
  const haloMat = halo.material as THREE.MeshBasicMaterial;
  return {
    group,
    attach(o) {
      owner = o;
    },
    tick(dt, active, targets, count) {
      t += dt;
      glow += ((active ? 1 : 0.08) - glow) * Math.min(1, dt * 3);
      coreMat.opacity = 0.42 * glow * (0.85 + Math.sin(t * 3.1) * 0.15);
      haloMat.opacity = 0.12 * glow;
      rings.forEach((r, i) => {
        r.rotation.y += (i % 2 === 0 ? 1 : -1) * (0.9 + i * 0.3) * dt * glow;
        (r.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.55 * glow;
      });
      // Helical vortex climbing the column
      const vp = vortexGeo.getAttribute('position') as THREE.BufferAttribute;
      const speed = active ? 1 : 0.2;
      for (let i = 0; i < VORTEX_DOTS; i++) {
        const f = (i / VORTEX_DOTS + t * 0.06 * speed) % 1;
        const a = i * 2.399 + t * 1.6 * speed;
        const rad = 2.6 + 3.2 * Math.sin(i * 7.13) ** 2;
        vp.setXYZ(i, Math.cos(a) * rad, podTop + f * h * 0.6, Math.sin(a) * rad);
      }
      vp.needsUpdate = true;
      (vortex.material as THREE.PointsMaterial).opacity = 0.9 * glow;
      // Nanite streams: dots flying along an arc from the emitter to each repaired unit
      const sp = streamGeo.getAttribute('position') as THREE.BufferAttribute;
      owner.updateWorldMatrix(true, false);
      let k = 0;
      const n = active ? Math.min(MAX_STREAMS, count, targets.length) : 0;
      for (let s = 0; s < n; s++) {
        owner.worldToLocal(local.copy(targets[s]!));
        const lift = 6 + Math.hypot(local.x, local.z) * 0.18;
        for (let d = 0; d < STREAM_DOTS; d++) {
          const f = (d / STREAM_DOTS + t * 0.7 + s * 0.13) % 1;
          const x = local.x * f;
          const z = local.z * f;
          const y = podTop + (local.y - podTop) * f + Math.sin(Math.PI * f) * lift;
          sp.setXYZ(k++, x, y, z);
        }
      }
      for (; k < MAX_STREAMS * STREAM_DOTS; k++) sp.setXYZ(k, 0, -1e4, 0);
      sp.needsUpdate = true;
    },
  };
}

/** Procedural Repair Beacon: placement hologram, and stand-in until the Tripo model is loaded. */
function createBeaconGhost(range: number, isHologram: boolean, padRadius: number): BeaconVisual {
  const group = new THREE.Group();
  group.name = 'BeaconGhost';
  const mat = isHologram
    ? new THREE.MeshBasicMaterial({ color: BEACON_GREEN, transparent: true, opacity: 0.48 })
    : new THREE.MeshStandardMaterial({ color: 0xdce3eb, roughness: 0.4, metalness: 0.35 });
  const ring = createBeaconAura(range, isHologram, padRadius);
  group.add(ring);
  // Proportions of the Tripo model: pod 11.2 m high on four spider legs
  const pod = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 5.5, 6.5, 8), mat);
  pod.position.y = 7.2;
  group.add(pod);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 10), mat);
    leg.position.set(Math.sin(a) * 7, 3.2, Math.cos(a) * 7);
    leg.rotation.y = a;
    leg.rotation.x = 0.45;
    group.add(leg);
  }
  const head = new THREE.Group();
  group.add(head);
  const muzzle = new THREE.Object3D();
  muzzle.position.y = 11.2;
  head.add(muzzle);
  if (isHologram) {
    return { group, head, muzzle, rangeRing: ring, tick: () => undefined };
  }
  const fx = createBeaconFx(10.6, 84);
  fx.attach(group);
  group.add(fx.group);
  return { group, head, muzzle, rangeRing: ring, tick: fx.tick };
}
