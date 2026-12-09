import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HQ_RADIUS } from '../game/rules';
import type { TurretType } from '../game/types';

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
  update: (dt: number, elapsed: number, hpRatio: number, isFlir: boolean) => void;
  triggerImpact: () => void;
}

/**
 * Luminous cyan Energy Relay (QG) dome, concentric holographic rings,
 * tactical ground grid, and vertical sky-beacon pillar anchored at the Eiffel Tower base.
 */
export function createHqRelayGroup(): HqRelayVisuals {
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

  // 4. Concentric Holographic Ground Rings at Eiffel Tower Base
  const outerRingGeo = new THREE.RingGeometry(HQ_RADIUS - 2.0, HQ_RADIUS + 0.8, 72);
  outerRingGeo.rotateX(-Math.PI / 2);
  const outerRingMat = new THREE.MeshBasicMaterial({
    color: 0x00f0ff,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
  outerRing.position.y = 0.45;
  group.add(outerRing);

  const midRingGeo = new THREE.RingGeometry(HQ_RADIUS * 0.62, HQ_RADIUS * 0.65, 64);
  midRingGeo.rotateX(-Math.PI / 2);
  const midRingMat = new THREE.MeshBasicMaterial({
    color: 0x38f8ff,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const midRing = new THREE.Mesh(midRingGeo, midRingMat);
  midRing.position.y = 0.52;
  group.add(midRing);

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

  const coreCollar = new THREE.Mesh(
    new THREE.TorusGeometry(6.6, 0.45, 10, 24),
    new THREE.MeshBasicMaterial({ color: 0x00f0ff })
  );
  coreCollar.rotation.x = Math.PI / 2;
  coreCollar.position.y = 5.0;
  group.add(coreCollar);

  const coreCrystalMat = new THREE.MeshStandardMaterial({
    color: 0x70fbff,
    emissive: 0x00e0ff,
    emissiveIntensity: 2.4,
    roughness: 0.1,
    metalness: 0.2,
  });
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

  return {
    group,
    domeUniforms,
    innerRing,
    outerRing,
    triggerImpact() {
      domeUniforms.uImpact.value = 1.0;
    },
    update(dt: number, elapsed: number, hpRatio: number, isFlir: boolean) {
      domeUniforms.uTime.value = elapsed;
      domeUniforms.uHealth.value = hpRatio;
      domeUniforms.uFlir.value = isFlir ? 1 : 0;
      domeUniforms.uImpact.value = Math.max(0, domeUniforms.uImpact.value - dt * 3.8);
      innerRing.rotation.y = elapsed * 0.5;
      midRing.rotation.y = -elapsed * 0.25;
      outerRing.rotation.y = -elapsed * 0.16;
      coreCrystal.rotation.y = elapsed * 1.5;
      coreCrystal.position.y = 10.2 + Math.sin(elapsed * 2.5) * 1.2;
      const ringColor = isFlir
        ? 0xffb84d
        : hpRatio < 0.35
          ? 0xff2a4b
          : 0x00f0ff;
      outerRingMat.color.setHex(ringColor);
      midRingMat.color.setHex(ringColor);
      innerRingMat.color.setHex(ringColor);
      (coreCollar.material as THREE.MeshBasicMaterial).color.setHex(ringColor);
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

  // 11–14. Twin Vector Afterburners (outer cyan plume + inner white-hot core)
  const outerPlumeGeo = new THREE.ConeGeometry(1.05, 4.6, 10);
  outerPlumeGeo.rotateX(Math.PI / 2);
  const innerPlumeGeo = new THREE.ConeGeometry(0.55, 2.8, 8);
  innerPlumeGeo.rotateX(Math.PI / 2);

  const thrusterMeshes: THREE.Mesh[] = [];
  for (const tx of [-1.55, 1.55]) {
    const nozzle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.92, 1.1, 1.6, 10),
      darkArmorMat
    );
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.set(tx, 0.0, 6.0);
    group.add(nozzle);

    const flame = new THREE.Mesh(outerPlumeGeo, cyanGlowMat);
    flame.position.set(tx, 0.0, 8.8);
    group.add(flame);
    thrusterMeshes.push(flame);

    const inner = new THREE.Mesh(innerPlumeGeo, hotCoreMat);
    inner.position.set(tx, 0.0, 7.9);
    group.add(inner);
    thrusterMeshes.push(inner);
  }

  // Cyan dorsal energy spine
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.2, 6.8), cyanGlowMat);
  stripe.position.set(0, 2.02, 0.4);
  group.add(stripe);

  // Ground holographic targeting reticle projected beneath the Kestrel drone
  const groundReticle = new THREE.Group();
  const retOuter = new THREE.Mesh(
    new THREE.RingGeometry(9.0, 10.1, 48),
    new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  retOuter.rotation.x = -Math.PI / 2;
  groundReticle.add(retOuter);

  const retInner = new THREE.Mesh(
    new THREE.RingGeometry(2.2, 2.8, 24),
    new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  retInner.rotation.x = -Math.PI / 2;
  groundReticle.add(retInner);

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
        (retOuter.material as THREE.MeshBasicMaterial).color.setHex(0xffaa44);
        (retInner.material as THREE.MeshBasicMaterial).color.setHex(0xffffff);
      } else {
        hullMat.color.setHex(0xe3ecf6);
        hullMat.emissive.setHex(0x000000);
        hullMat.emissiveIntensity = 0;
        cyanGlowMat.color.setHex(0x00f0ff);
        hotCoreMat.color.setHex(0xc8fbff);
        (retOuter.material as THREE.MeshBasicMaterial).color.setHex(0x00f0ff);
        (retInner.material as THREE.MeshBasicMaterial).color.setHex(0x00f0ff);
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
export function createTurretModel(
  type: TurretType,
  range: number,
  isHologram = false
): TurretVisual {
  const group = new THREE.Group();
  const head = new THREE.Group();
  const muzzle = new THREE.Object3D();

  const accentHex = type === 'gatling' ? 0x00f0ff : 0xffb800;

  const baseMat = isHologram
    ? new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.48,
      })
    : new THREE.MeshStandardMaterial({
        color: 0x162233,
        roughness: 0.48,
        metalness: 0.82,
      });

  const armorMat = isHologram
    ? baseMat
    : new THREE.MeshStandardMaterial({
        color: 0x8ea7c2,
        roughness: 0.3,
        metalness: 0.72,
      });

  const glowMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: isHologram,
    opacity: isHologram ? 0.78 : 1.0,
  });

  // Dual Holographic Base Pad Rings
  const padRing = new THREE.Mesh(
    new THREE.RingGeometry(5.6, 7.0, 36),
    new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: isHologram ? 0.85 : 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
  padRing.rotation.x = -Math.PI / 2;
  padRing.position.y = 0.25;
  group.add(padRing);

  const padInner = new THREE.Mesh(
    new THREE.CircleGeometry(5.5, 24),
    new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: isHologram ? 0.24 : 0.14,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
  padInner.rotation.x = -Math.PI / 2;
  padInner.position.y = 0.2;
  group.add(padInner);

  // Outer Range Ring + Holographic Range Fill Disc (in placement preview)
  const rangeRing = new THREE.Mesh(
    new THREE.RingGeometry(range - 1.4, range, 72),
    new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: isHologram ? 0.78 : 0.24,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
  rangeRing.rotation.x = -Math.PI / 2;
  rangeRing.position.y = 0.38;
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

  // Armored Octagonal Plinth + 4 Stabilizer Outrigger Legs
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(4.2, 5.4, 2.6, 8),
    baseMat
  );
  plinth.position.y = 1.3;
  group.add(plinth);

  const legGeo = new THREE.BoxGeometry(1.3, 1.4, 3.6);
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const leg = new THREE.Mesh(legGeo, baseMat);
    leg.position.set(Math.cos(ang) * 4.5, 0.8, Math.sin(ang) * 4.5);
    leg.rotation.y = -ang + Math.PI / 2;
    group.add(leg);
  }

  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(2.9, 3.4, 1.2, 8),
    glowMat
  );
  collar.position.y = 3.0;
  group.add(collar);

  head.position.y = 4.4;
  group.add(head);

  let barrelSpinGroup: THREE.Group | undefined;

  if (type === 'gatling') {
    // Faceted Armored Turret Housing + Ammo Drum + Target Optics
    const body = new THREE.Mesh(new THREE.BoxGeometry(4.6, 3.0, 5.6), armorMat);
    head.add(body);

    const sidePodL = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 3.4, 8), baseMat);
    sidePodL.rotation.x = Math.PI / 2;
    sidePodL.position.set(-2.7, -0.2, 0.4);
    head.add(sidePodL);

    const sidePodR = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 3.4, 8), baseMat);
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

    const barrelGeo = new THREE.CylinderGeometry(0.24, 0.24, 6.8, 6);
    barrelGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const b = new THREE.Mesh(barrelGeo, baseMat);
      b.position.set(Math.cos(a) * 0.78, Math.sin(a) * 0.78, -2.5);
      barrelSpinGroup.add(b);
    }

    // Dual Barrel Clamps + Glowing Muzzle Ring
    for (const bz of [-1.4, -4.6]) {
      const clampRing = new THREE.Mesh(
        new THREE.CylinderGeometry(1.15, 1.15, 0.55, 12),
        bz < -3 ? glowMat : armorMat
      );
      clampRing.rotation.x = Math.PI / 2;
      clampRing.position.set(0, 0, bz);
      barrelSpinGroup.add(clampRing);
    }

    muzzle.position.set(0, 0.1, -9.2);
    head.add(muzzle);
  } else {
    // Heavy Plasma Mortar Cradle, Armored Shield & Elevated Induction Cannon
    const cradleL = new THREE.Mesh(new THREE.BoxGeometry(1.2, 4.0, 4.8), baseMat);
    cradleL.position.set(-2.5, 1.0, 0);
    head.add(cradleL);

    const cradleR = new THREE.Mesh(new THREE.BoxGeometry(1.2, 4.0, 4.8), baseMat);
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
      new THREE.CylinderGeometry(1.4, 2.0, 8.2, 12),
      armorMat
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

  return { group, head, barrelSpinGroup, muzzle, rangeRing, rangeFill };
}

/**
 * Helper to normalize attributes before merging so mergeGeometries never fails.
 */
function prepPart(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (!nonIndexed.attributes.normal) {
    nonIndexed.computeVertexNormals();
  }
  nonIndexed.deleteAttribute('uv');
  return nonIndexed;
}

export interface EnemyDualGeometries {
  armor: THREE.BufferGeometry;
  core: THREE.BufferGeometry;
  weakPoint: THREE.BufferGeometry;
}

/**
 * 1. OBSIDIAN SKITTER — Sculpted 6-Legged Arachnid Stalker Drone
 * Separate armored obsidian chassis + blazing crimson optic/reactor core.
 * Forward facing = -Z (aligned with Engine rotation `yaw + Math.PI`).
 */
export function createSkitterGeometries(): EnemyDualGeometries {
  const armorParts: THREE.BufferGeometry[] = [];
  const coreParts: THREE.BufferGeometry[] = [];

  // Sloped angular thorax carapace
  const thorax = new THREE.CylinderGeometry(1.7, 2.3, 1.6, 6);
  thorax.scale(1.15, 0.9, 1.45);
  thorax.translate(0, 2.3, 0.1);
  armorParts.push(prepPart(thorax));

  // Tapered armored head hood
  const head = new THREE.ConeGeometry(1.5, 2.4, 5);
  head.rotateX(-Math.PI / 2);
  head.scale(1.1, 0.72, 1.0);
  head.translate(0, 2.2, -2.5);
  armorParts.push(prepPart(head));

  // Segmented armored rear abdomen & dorsal fin
  const abdomen = new THREE.OctahedronGeometry(1.7, 0);
  abdomen.scale(0.95, 0.78, 1.55);
  abdomen.translate(0, 2.55, 2.6);
  armorParts.push(prepPart(abdomen));

  const spineFin = new THREE.BoxGeometry(0.45, 1.1, 3.2);
  spineFin.rotateX(-0.18);
  spineFin.translate(0, 3.3, 1.4);
  armorParts.push(prepPart(spineFin));

  // Twin armored pincer mandibles + glowing plasma fangs
  for (const sx of [-1.25, 1.25]) {
    const arm = new THREE.BoxGeometry(0.55, 0.55, 2.4);
    arm.rotateY(sx < 0 ? -0.28 : 0.28);
    arm.translate(sx, 1.9, -3.2);
    armorParts.push(prepPart(arm));

    const fang = new THREE.ConeGeometry(0.32, 1.8, 4);
    fang.rotateX(-Math.PI / 2);
    fang.rotateY(sx < 0 ? 0.35 : -0.35);
    fang.translate(sx * 0.78, 1.85, -4.4);
    coreParts.push(prepPart(fang));
  }

  // 6 Articulated Two-Segment Spider Legs (femur rising out + tibia stabbing to ground)
  const legSpecs: Array<{ side: number; z: number; yaw: number }> = [
    { side: -1, z: -1.4, yaw: 0.45 },
    { side: 1, z: -1.4, yaw: -0.45 },
    { side: -1, z: 0.3, yaw: 0.0 },
    { side: 1, z: 0.3, yaw: 0.0 },
    { side: -1, z: 2.0, yaw: -0.48 },
    { side: 1, z: 2.0, yaw: 0.48 },
  ];

  for (const l of legSpecs) {
    // Upper femur segment
    const femur = new THREE.BoxGeometry(2.1, 0.48, 0.52);
    femur.rotateZ(l.side * 0.36);
    femur.rotateY(l.yaw);
    femur.translate(l.side * 2.1, 2.55, l.z);
    armorParts.push(prepPart(femur));

    // Glowing knee joint orb
    const knee = new THREE.OctahedronGeometry(0.38, 0);
    knee.translate(l.side * 3.0, 2.85, l.z - Math.sin(l.yaw) * 0.7);
    coreParts.push(prepPart(knee));

    // Lower tibia spike reaching y = 0
    const tibia = new THREE.ConeGeometry(0.36, 3.1, 4);
    tibia.rotateZ(l.side * 0.24);
    tibia.rotateX(Math.PI);
    tibia.translate(l.side * 3.45, 1.45, l.z - Math.sin(l.yaw) * 0.9);
    armorParts.push(prepPart(tibia));
  }

  // Glowing Triple-Optic Face Visor & Dorsal Plasma Core Cell
  const visor = new THREE.BoxGeometry(1.7, 0.42, 0.6);
  visor.translate(0, 2.25, -3.35);
  coreParts.push(prepPart(visor));

  const coreCell = new THREE.CylinderGeometry(0.85, 1.0, 0.95, 6);
  coreCell.translate(0, 3.25, 0.25);

  const rearThruster = new THREE.SphereGeometry(0.68, 8, 6);
  rearThruster.translate(0, 2.4, 4.1);
  coreParts.push(prepPart(rearThruster));

  // Exposed luminous vulnerability weak point: glowing dorsal plasma node
  const weakOrb = new THREE.OctahedronGeometry(1.18, 1);
  weakOrb.scale(1.05, 0.85, 1.15);
  weakOrb.translate(0, 3.45, 0.25);

  return {
    armor: mergeGeometries(armorParts, false),
    core: mergeGeometries(coreParts, false),
    weakPoint: mergeGeometries([prepPart(coreCell), prepPart(weakOrb)], false),
  };
}

/**
 * 2. OBSIDIAN VANGUARD — Towering Articulated Heavy Bipedal Assault Mech
 * Inspired directly by the colossal war-mech in Gemini_Generated_Image_5_7117bec8.jpeg:
 * - Sloped dreadnought chest glacis, hooded helm, twin oversized pauldrons
 * - Twin dorsal thermal exhaust stacks
 * - Twin underslung rotary autocannon arms
 * - Heavy reverse-jointed walker legs with knee shields & 3-toed feet
 */
export function createVanguardGeometries(): EnemyDualGeometries {
  const armorParts: THREE.BufferGeometry[] = [];
  const coreParts: THREE.BufferGeometry[] = [];

  // 1. Armored Pelvic Hip Block & Waist Column
  const pelvis = new THREE.BoxGeometry(4.8, 2.2, 3.8);
  pelvis.translate(0, 6.2, 0);
  armorParts.push(prepPart(pelvis));

  const waist = new THREE.CylinderGeometry(2.1, 2.5, 1.8, 8);
  waist.translate(0, 7.9, 0.1);
  armorParts.push(prepPart(waist));

  // 2. Massive Dreadnought Upper Torso & Sloped Front Glacis
  const torsoMain = new THREE.BoxGeometry(6.8, 4.8, 4.8);
  torsoMain.translate(0, 10.8, 0);
  armorParts.push(prepPart(torsoMain));

  const chestGlacis = new THREE.BoxGeometry(5.6, 3.4, 2.0);
  chestGlacis.rotateX(0.24);
  chestGlacis.translate(0, 10.6, -2.4);
  armorParts.push(prepPart(chestGlacis));

  const collarHood = new THREE.BoxGeometry(4.4, 2.4, 4.4);
  collarHood.translate(0, 13.7, 0.2);
  armorParts.push(prepPart(collarHood));

  // Recessed armored mech head & glowing crimson visor slit
  const helm = new THREE.CylinderGeometry(1.55, 1.85, 2.0, 6);
  helm.translate(0, 13.4, -1.3);
  armorParts.push(prepPart(helm));

  const visor = new THREE.BoxGeometry(2.2, 0.65, 0.8);
  visor.translate(0, 13.45, -2.55);
  coreParts.push(prepPart(visor));

  // Blazing Central Chest Reactor Core + Vent Bars
  const reactor = new THREE.CylinderGeometry(1.35, 1.35, 0.9, 8);
  reactor.rotateX(Math.PI / 2);
  reactor.translate(0, 10.8, -3.25);
  coreParts.push(prepPart(reactor));

  // 3. Twin Giant Shoulder Pauldrons & Dorsal Exhaust Stacks
  for (const sx of [-1, 1]) {
    const pauldron = new THREE.BoxGeometry(2.9, 3.8, 5.4);
    pauldron.rotateZ(sx * -0.18);
    pauldron.translate(sx * 4.7, 12.1, -0.1);
    armorParts.push(prepPart(pauldron));

    // Dorsal reactor backpack + angled exhaust chimney (glows white-hot in FLIR!)
    const stack = new THREE.CylinderGeometry(0.85, 1.15, 4.2, 8);
    stack.rotateX(0.32);
    stack.translate(sx * 2.1, 14.3, 2.6);
    armorParts.push(prepPart(stack));

    const exhaustFlame = new THREE.ConeGeometry(0.85, 2.8, 8);
    exhaustFlame.rotateX(0.32);
    exhaustFlame.translate(sx * 2.1, 16.9, 3.45);
    coreParts.push(prepPart(exhaustFlame));

    // Shoulder trim accent light
    const shoulderCore = new THREE.BoxGeometry(0.5, 2.2, 3.6);
    shoulderCore.translate(sx * 6.05, 12.0, -0.2);
    coreParts.push(prepPart(shoulderCore));

    // 4. Heavy Articulated Weapon Arms (Upper arm + Elbow + Twin Rotary Autocannon)
    const upperArm = new THREE.BoxGeometry(1.7, 3.4, 1.9);
    upperArm.rotateZ(sx * 0.12);
    upperArm.translate(sx * 5.2, 9.2, -0.4);
    armorParts.push(prepPart(upperArm));

    const forearm = new THREE.BoxGeometry(2.1, 2.0, 5.4);
    forearm.translate(sx * 5.3, 7.6, -2.8);
    armorParts.push(prepPart(forearm));

    // Triple gun barrels extending forward along -Z
    for (const bo of [
      [-0.42, 0.35],
      [0.42, 0.35],
      [0, -0.42],
    ]) {
      const barrel = new THREE.CylinderGeometry(0.26, 0.28, 4.4, 6);
      barrel.rotateX(Math.PI / 2);
      barrel.translate(sx * 5.3 + bo[0], 7.6 + bo[1], -6.8);
      armorParts.push(prepPart(barrel));
    }

    // Glowing heated rotary muzzle ring
    const muzzleGlow = new THREE.CylinderGeometry(0.82, 0.82, 0.9, 8);
    muzzleGlow.rotateX(Math.PI / 2);
    muzzleGlow.translate(sx * 5.3, 7.6, -8.6);
    coreParts.push(prepPart(muzzleGlow));

    // 5. Heavy Bipedal Walker Legs (Thigh + Armored Knee Shield + Greave + 3-Toed Foot)
    const thigh = new THREE.BoxGeometry(2.2, 3.8, 2.8);
    thigh.rotateX(-0.22);
    thigh.translate(sx * 2.35, 4.6, -0.45);
    armorParts.push(prepPart(thigh));

    const kneeArmor = new THREE.BoxGeometry(2.4, 1.8, 1.5);
    kneeArmor.translate(sx * 2.35, 3.7, -2.05);
    armorParts.push(prepPart(kneeArmor));

    const kneeGlow = new THREE.BoxGeometry(1.4, 0.65, 0.45);
    kneeGlow.translate(sx * 2.35, 3.75, -2.85);
    coreParts.push(prepPart(kneeGlow));

    const greave = new THREE.BoxGeometry(2.3, 3.6, 2.6);
    greave.rotateX(0.16);
    greave.translate(sx * 2.35, 1.9, 0.35);
    armorParts.push(prepPart(greave));

    // Wide armored foot & twin forward toes + heel spur
    const footBase = new THREE.BoxGeometry(2.9, 1.1, 3.8);
    footBase.translate(sx * 2.35, 0.55, -0.35);
    armorParts.push(prepPart(footBase));

    for (const toeX of [-0.85, 0.85]) {
      const toe = new THREE.BoxGeometry(0.95, 0.85, 1.6);
      toe.translate(sx * 2.35 + toeX, 0.42, -2.55);
      armorParts.push(prepPart(toe));
    }
  }

  // Exposed luminous vulnerability weak point: dorsal & central chest reactor cores
  const weakParts: THREE.BufferGeometry[] = [];
  const dorsalReactor = new THREE.SphereGeometry(1.75, 10, 8);
  dorsalReactor.translate(0, 14.2, 1.8);
  weakParts.push(prepPart(dorsalReactor));

  const chestWeak = new THREE.SphereGeometry(1.45, 10, 8);
  chestWeak.translate(0, 10.8, -3.55);
  weakParts.push(prepPart(chestWeak));

  return {
    armor: mergeGeometries(armorParts, false),
    core: mergeGeometries(coreParts, false),
    weakPoint: mergeGeometries(weakParts, false),
  };
}

/**
 * 3. OBSIDIAN WASP — Stealth VTOL Aerial Interceptor Gunship
 * Aggressive forward-swept wings, twin turbine nacelles, glowing intakes & afterburners.
 */
export function createWaspGeometries(): EnemyDualGeometries {
  const armorParts: THREE.BufferGeometry[] = [];
  const coreParts: THREE.BufferGeometry[] = [];

  // Sleek needle interceptor fuselage pointing along -Z
  const nose = new THREE.ConeGeometry(1.45, 5.2, 5);
  nose.rotateX(-Math.PI / 2);
  nose.scale(1.15, 0.72, 1.0);
  nose.translate(0, 0.2, -3.4);
  armorParts.push(prepPart(nose));

  const body = new THREE.BoxGeometry(2.8, 1.4, 4.8);
  body.translate(0, 0.2, 1.0);
  armorParts.push(prepPart(body));

  // Glowing predatory sensor cockpit slit
  const cockpit = new THREE.BoxGeometry(1.7, 0.55, 2.2);
  cockpit.translate(0, 0.82, -1.6);
  coreParts.push(prepPart(cockpit));

  // Forward-swept razor wings + armored wingtip fins + glowing leading rails
  for (const sx of [-1, 1]) {
    const wing = new THREE.BoxGeometry(4.6, 0.36, 2.1);
    wing.rotateY(sx * 0.38);
    wing.rotateZ(sx * -0.1);
    wing.translate(sx * 3.4, 0.15, 0.6);
    armorParts.push(prepPart(wing));

    const wingtipFin = new THREE.BoxGeometry(0.36, 1.9, 2.6);
    wingtipFin.rotateZ(sx * -0.25);
    wingtipFin.translate(sx * 5.4, 0.75, -0.1);
    armorParts.push(prepPart(wingtipFin));

    const wingRail = new THREE.BoxGeometry(3.8, 0.22, 0.32);
    wingRail.rotateY(sx * 0.38);
    wingRail.translate(sx * 3.3, 0.35, -0.35);
    coreParts.push(prepPart(wingRail));

    // Twin VTOL turbine nacelles + glowing intake & rear thruster cone
    const nacelle = new THREE.CylinderGeometry(0.75, 0.85, 3.6, 8);
    nacelle.rotateX(Math.PI / 2);
    nacelle.translate(sx * 1.9, -0.25, 1.6);
    armorParts.push(prepPart(nacelle));

    const intake = new THREE.CylinderGeometry(0.58, 0.58, 0.45, 8);
    intake.rotateX(Math.PI / 2);
    intake.translate(sx * 1.9, -0.25, -0.25);
    coreParts.push(prepPart(intake));

    const burner = new THREE.ConeGeometry(0.68, 2.8, 8);
    burner.rotateX(Math.PI / 2);
    burner.translate(sx * 1.9, -0.25, 4.7);
    coreParts.push(prepPart(burner));
  }

  // Dorsal tail fin
  const dorsalTail = new THREE.BoxGeometry(0.32, 1.7, 2.4);
  dorsalTail.translate(0, 1.35, 2.6);
  armorParts.push(prepPart(dorsalTail));

  // Exposed luminous vulnerability weak point: dorsal turbo-plasma core
  const waspWeak = new THREE.OctahedronGeometry(1.22, 1);
  waspWeak.scale(1.1, 0.72, 1.35);
  waspWeak.translate(0, 1.15, 0.6);

  return {
    armor: mergeGeometries(armorParts, false),
    core: mergeGeometries(coreParts, false),
    weakPoint: prepPart(waspWeak),
  };
}
