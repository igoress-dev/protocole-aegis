import * as THREE from 'three';
import {
  type OpticalUniforms,
  patchCityMaterialForOpticalMode,
} from './OpticalShaders';

function createClockFaceTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Warm illuminated cream-gold Big Ben dial
  const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 120);
  grad.addColorStop(0, '#fff7dc');
  grad.addColorStop(0.72, '#f5d993');
  grad.addColorStop(1, '#c89e4b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Outer brass bezel & Roman tick ring
  ctx.strokeStyle = '#241b12';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(128, 128, 114, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(128, 128, 92, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.strokeStyle = '#1b140d';
    ctx.lineWidth = i % 3 === 0 ? 7 : 4;
    ctx.beginPath();
    ctx.moveTo(128 + Math.cos(a) * 82, 128 + Math.sin(a) * 82);
    ctx.lineTo(128 + Math.cos(a) * 108, 128 + Math.sin(a) * 108);
    ctx.stroke();
  }

  // Classic 10:10 clock hands
  ctx.strokeStyle = '#14100b';
  ctx.lineCap = 'round';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(128, 128);
  ctx.lineTo(128 - 44, 128 - 32);
  ctx.stroke();

  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(128, 128);
  ctx.lineTo(128 + 56, 128 - 54);
  ctx.stroke();

  ctx.fillStyle = '#14100b';
  ctx.beginPath();
  ctx.arc(128, 128, 9, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createLimestonePyramidTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#c4a36e';
  ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 10) {
    ctx.fillStyle = y % 20 === 0 ? '#b3905c' : '#cfb17d';
    ctx.fillRect(0, y, size, 9);
    ctx.fillStyle = 'rgba(72, 52, 26, 0.32)';
    ctx.fillRect(0, y + 9, size, 1);

    const offset = (y / 10) % 2 === 0 ? 0 : 12;
    for (let x = offset; x < size; x += 24) {
      ctx.fillRect(x, y, 1, 10);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  return tex;
}

/**
 * 1. NEW YORK — Statue de la Liberté (Liberty Island & Fort Wood Star Pedestal)
 */
export function createStatueOfLiberty(
  opticalUniforms: OpticalUniforms
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'StatueOfLibertyLandmark';

  const graniteMat = new THREE.MeshStandardMaterial({
    color: 0x8d887e,
    roughness: 0.84,
    metalness: 0.08,
  });
  patchCityMaterialForOpticalMode(graniteMat, opticalUniforms, false);

  const stoneDarkMat = new THREE.MeshStandardMaterial({
    color: 0x625e57,
    roughness: 0.88,
    metalness: 0.1,
  });
  patchCityMaterialForOpticalMode(stoneDarkMat, opticalUniforms, false);

  // Iconic oxidized verdigris patina copper
  const copperPatinaMat = new THREE.MeshStandardMaterial({
    color: 0x54b59c,
    roughness: 0.46,
    metalness: 0.36,
  });
  patchCityMaterialForOpticalMode(copperPatinaMat, opticalUniforms, false);

  const copperShadowMat = new THREE.MeshStandardMaterial({
    color: 0x3b8a77,
    roughness: 0.54,
    metalness: 0.34,
  });
  patchCityMaterialForOpticalMode(copperShadowMat, opticalUniforms, false);

  const goldFlameMat = new THREE.MeshStandardMaterial({
    color: 0xffd260,
    emissive: 0xff9d1a,
    emissiveIntensity: 3.4,
    roughness: 0.2,
    metalness: 0.65,
  });

  // 11-point star Fort Wood bastion foundation
  const starShape = new THREE.Shape();
  const points = 11;
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? 34 : 24.5;
    const a = (i / (points * 2)) * Math.PI * 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) starShape.moveTo(x, y);
    else starShape.lineTo(x, y);
  }
  starShape.closePath();
  const starGeo = new THREE.ExtrudeGeometry(starShape, {
    depth: 10,
    bevelEnabled: false,
  });
  starGeo.rotateX(-Math.PI / 2);
  const starBase = new THREE.Mesh(starGeo, stoneDarkMat);
  group.add(starBase);

  // Stepped classical stone pedestal (y = 10..56)
  const pedLower = new THREE.Mesh(new THREE.BoxGeometry(28, 12, 28), graniteMat);
  pedLower.position.y = 16;
  group.add(pedLower);

  const pedMain = new THREE.Mesh(new THREE.BoxGeometry(21, 28, 21), graniteMat);
  pedMain.position.y = 36;
  group.add(pedMain);

  // Corner stone pilasters & observation balcony cornice
  for (const sx of [-10.2, 10.2]) {
    for (const sz of [-10.2, 10.2]) {
      const pilaster = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 28, 2.6),
        stoneDarkMat
      );
      pilaster.position.set(sx, 36, sz);
      group.add(pilaster);
    }
  }
  const pedCornice = new THREE.Mesh(
    new THREE.BoxGeometry(24, 3.6, 24),
    stoneDarkMat
  );
  pedCornice.position.y = 51.5;
  group.add(pedCornice);

  const pedPlinth = new THREE.Mesh(
    new THREE.CylinderGeometry(8.8, 10.4, 5.5, 8),
    graniteMat
  );
  pedPlinth.position.y = 56;
  group.add(pedPlinth);

  // Lady Liberty Figure (y = 58..154)
  const statueGroup = new THREE.Group();
  statueGroup.position.y = 58;
  group.add(statueGroup);

  // Flowing sculpted lower toga skirt
  const lowerRobe = new THREE.Mesh(
    new THREE.CylinderGeometry(7.2, 10.8, 42, 14),
    copperPatinaMat
  );
  lowerRobe.position.y = 21;
  statueGroup.add(lowerRobe);

  // Vertical drapery folds around robe
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const fold = new THREE.Mesh(
      new THREE.CylinderGeometry(1.1, 1.8, 40, 6),
      i % 2 === 0 ? copperShadowMat : copperPatinaMat
    );
    fold.position.set(Math.cos(a) * 8.2, 20.5, Math.sin(a) * 8.2);
    statueGroup.add(fold);
  }

  // Upper torso & draped sash
  const torso = new THREE.Mesh(
    new THREE.CylinderGeometry(6.6, 7.2, 22, 12),
    copperPatinaMat
  );
  torso.scale.set(1.15, 1, 0.82);
  torso.position.y = 52;
  statueGroup.add(torso);

  const sash = new THREE.Mesh(
    new THREE.TorusGeometry(6.9, 1.35, 8, 18),
    copperShadowMat
  );
  sash.position.set(0, 50, 0.4);
  sash.rotation.set(0.65, 0.25, 0.45);
  statueGroup.add(sash);

  // Sculpted head & neck
  const neck = new THREE.Mesh(
    new THREE.CylinderGeometry(2.2, 2.8, 4.5, 10),
    copperPatinaMat
  );
  neck.position.y = 65;
  statueGroup.add(neck);

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(4.2, 14, 12),
    copperPatinaMat
  );
  head.scale.set(0.92, 1.15, 0.98);
  head.position.y = 70.5;
  statueGroup.add(head);

  // Iconic 7-spike radiant diadem crown
  const crownBand = new THREE.Mesh(
    new THREE.TorusGeometry(4.1, 0.55, 8, 18),
    copperShadowMat
  );
  crownBand.rotation.x = Math.PI * 0.45;
  crownBand.position.set(0, 73.2, 0.3);
  statueGroup.add(crownBand);

  const spikeGeo = new THREE.ConeGeometry(0.55, 7.2, 5);
  spikeGeo.translate(0, 3.6, 0);
  for (let i = 0; i < 7; i++) {
    const t = (i / 6) * Math.PI - Math.PI * 0.5;
    const spike = new THREE.Mesh(spikeGeo, copperPatinaMat);
    spike.position.set(Math.sin(t) * 3.8, 73.4, Math.cos(t) * 2.2 + 0.8);
    spike.rotation.z = -t * 0.72;
    spike.rotation.x = 0.22;
    statueGroup.add(spike);
  }

  // Left Arm + Tabula Ansata (Stone Tablet)
  const leftArm = new THREE.Mesh(
    new THREE.CylinderGeometry(1.9, 2.2, 18, 8),
    copperPatinaMat
  );
  leftArm.position.set(-7.6, 52, 2.4);
  leftArm.rotation.z = 0.35;
  leftArm.rotation.x = -0.35;
  statueGroup.add(leftArm);

  const tablet = new THREE.Mesh(
    new THREE.BoxGeometry(5.6, 11.5, 1.8),
    copperShadowMat
  );
  tablet.position.set(-8.6, 51, 5.8);
  tablet.rotation.set(-0.22, 0.42, 0.14);
  statueGroup.add(tablet);

  // Raised Right Arm holding the Golden Torch!
  const rightArm = new THREE.Mesh(
    new THREE.CylinderGeometry(1.85, 2.35, 31, 10),
    copperPatinaMat
  );
  rightArm.position.set(8.2, 74, 1.2);
  rightArm.rotation.z = -0.14;
  statueGroup.add(rightArm);

  const torchHandle = new THREE.Mesh(
    new THREE.CylinderGeometry(1.4, 0.9, 9.5, 10),
    copperShadowMat
  );
  torchHandle.position.set(10.4, 92, 1.4);
  statueGroup.add(torchHandle);

  const torchGallery = new THREE.Mesh(
    new THREE.CylinderGeometry(3.2, 2.0, 3.2, 12),
    copperPatinaMat
  );
  torchGallery.position.set(10.4, 97.5, 1.4);
  statueGroup.add(torchGallery);

  const flame = new THREE.Mesh(
    new THREE.ConeGeometry(2.5, 9.5, 10),
    goldFlameMat
  );
  flame.position.set(10.4, 103.5, 1.4);
  statueGroup.add(flame);

  const flameCore = new THREE.Mesh(
    new THREE.SphereGeometry(2.1, 10, 8),
    goldFlameMat
  );
  flameCore.position.set(10.4, 100.5, 1.4);
  statueGroup.add(flameCore);

  return group;
}

/**
 * 2. LONDRES — Big Ben (Elizabeth Tower) & Palais de Westminster
 */
export function createBigBenTower(
  opticalUniforms: OpticalUniforms
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'BigBenLandmark';

  const limestoneMat = new THREE.MeshStandardMaterial({
    color: 0xcab892,
    roughness: 0.72,
    metalness: 0.1,
  });
  patchCityMaterialForOpticalMode(limestoneMat, opticalUniforms, false);

  const stoneTrimMat = new THREE.MeshStandardMaterial({
    color: 0x9b8967,
    roughness: 0.78,
    metalness: 0.14,
  });
  patchCityMaterialForOpticalMode(stoneTrimMat, opticalUniforms, false);

  const slateRoofMat = new THREE.MeshStandardMaterial({
    color: 0x2c3a4c,
    roughness: 0.45,
    metalness: 0.52,
  });
  patchCityMaterialForOpticalMode(slateRoofMat, opticalUniforms, false);

  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xffcf5a,
    emissive: 0x996b14,
    emissiveIntensity: 0.85,
    roughness: 0.28,
    metalness: 0.82,
  });

  const clockTex = createClockFaceTexture();
  const clockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: clockTex,
    emissive: 0xffd57a,
    emissiveMap: clockTex,
    emissiveIntensity: 1.55,
    roughness: 0.25,
    metalness: 0.05,
  });

  // Main Elizabeth Tower Square Shaft (y = 0..108)
  const shaft = new THREE.Mesh(
    new THREE.BoxGeometry(20, 108, 20),
    limestoneMat
  );
  shaft.position.y = 54;
  group.add(shaft);

  // Corner Gothic vertical stone buttresses
  for (const sx of [-9.8, 9.8]) {
    for (const sz of [-9.8, 9.8]) {
      const col = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 114, 2.6),
        stoneTrimMat
      );
      col.position.set(sx, 57, sz);
      group.add(col);
    }
  }

  // Horizontal ornamental Gothic stone bands along shaft
  for (const by of [22, 46, 70, 94, 108]) {
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(22.2, 2.2, 22.2),
      stoneTrimMat
    );
    band.position.y = by;
    group.add(band);
  }

  // Clock Belfry Chamber (y = 108..134)
  const belfry = new THREE.Mesh(
    new THREE.BoxGeometry(23.2, 26, 23.2),
    limestoneMat
  );
  belfry.position.y = 121;
  group.add(belfry);

  // 4 Illuminated Clock Faces on N, S, E, W sides
  const dialGeo = new THREE.CircleGeometry(8.6, 24);
  const dialConfigs: Array<[number, number, number, number]> = [
    [0, 121, 11.75, 0],
    [0, 121, -11.75, Math.PI],
    [11.75, 121, 0, Math.PI * 0.5],
    [-11.75, 121, 0, -Math.PI * 0.5],
  ];
  for (const [dx, dy, dz, ry] of dialConfigs) {
    const dial = new THREE.Mesh(dialGeo, clockMat);
    dial.position.set(dx, dy, dz);
    dial.rotation.y = ry;
    group.add(dial);
  }

  // Steep Neo-Gothic Slate Roof + Lantern Belfry + Spire (y = 134..196)
  const lowerRoof = new THREE.Mesh(
    new THREE.ConeGeometry(16.8, 22, 4),
    slateRoofMat
  );
  lowerRoof.rotation.y = Math.PI / 4;
  lowerRoof.position.y = 145;
  group.add(lowerRoof);

  // Glowing Ayrton Light lantern inside belfry pinnacle
  const lantern = new THREE.Mesh(
    new THREE.CylinderGeometry(5.2, 5.8, 12, 8),
    goldMat
  );
  lantern.position.y = 158;
  group.add(lantern);

  const upperSpire = new THREE.Mesh(
    new THREE.ConeGeometry(7.2, 32, 4),
    slateRoofMat
  );
  upperSpire.rotation.y = Math.PI / 4;
  upperSpire.position.y = 178;
  group.add(upperSpire);

  const finial = new THREE.Mesh(
    new THREE.CylinderGeometry(0.25, 0.85, 12, 8),
    goldMat
  );
  finial.position.y = 198;
  group.add(finial);

  // Flanking Palace of Westminster Neo-Gothic Wing
  const wing = new THREE.Mesh(
    new THREE.BoxGeometry(42, 30, 18),
    limestoneMat
  );
  wing.position.set(-30, 15, -4);
  group.add(wing);

  const wingRoof = new THREE.Mesh(
    new THREE.CylinderGeometry(0.6, 13.5, 42, 3),
    slateRoofMat
  );
  wingRoof.rotation.z = Math.PI / 2;
  wingRoof.position.set(-30, 34, -4);
  group.add(wingRoof);

  return group;
}

/**
 * 3. ROME — Le Colisée (Elliptical Multi-Tiered Roman Amphitheatre)
 */
export function createColosseum(
  opticalUniforms: OpticalUniforms
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ColosseumLandmark';

  const travertineMat = new THREE.MeshStandardMaterial({
    color: 0xc8ae84,
    roughness: 0.82,
    metalness: 0.06,
  });
  patchCityMaterialForOpticalMode(travertineMat, opticalUniforms, false);

  const shadowStoneMat = new THREE.MeshStandardMaterial({
    color: 0x8e7756,
    roughness: 0.88,
    metalness: 0.06,
  });
  patchCityMaterialForOpticalMode(shadowStoneMat, opticalUniforms, false);

  const sandMat = new THREE.MeshStandardMaterial({
    color: 0xb79665,
    roughness: 0.94,
    metalness: 0.02,
  });
  patchCityMaterialForOpticalMode(sandMat, opticalUniforms, false);

  const archGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffc67c,
    emissive: 0xd9842c,
    emissiveIntensity: 0.95,
    roughness: 0.4,
    metalness: 0.1,
  });

  const rxOuter = 44;
  const rzOuter = 36;
  const rxInner = 27;
  const rzInner = 21;

  // Elliptical sandy arena floor & recessed hypogeum walls
  const arenaGeo = new THREE.CylinderGeometry(1, 1, 1.4, 36);
  const arenaFloor = new THREE.Mesh(arenaGeo, sandMat);
  arenaFloor.scale.set(rxInner, 1, rzInner);
  arenaFloor.position.y = 0.7;
  group.add(arenaFloor);

  // Inner stepped seating bowl (cavea)
  for (let tier = 0; tier < 3; tier++) {
    const rScale = 1 + tier * 0.16;
    const bowlRing = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.11, 8, 36),
      shadowStoneMat
    );
    bowlRing.rotation.x = Math.PI / 2;
    bowlRing.scale.set(rxInner * rScale, rzInner * rScale, 16);
    bowlRing.position.y = 5 + tier * 7.5;
    group.add(bowlRing);
  }

  // 3 Stacked Tiers of Arched Roman Colonnades (36 radial bays)
  const bays = 36;
  const pillarGeo = new THREE.BoxGeometry(2.6, 10.5, 4.4);
  const lintelGeo = new THREE.BoxGeometry(7.8, 2.4, 5.2);
  const atticWallGeo = new THREE.BoxGeometry(7.9, 11.5, 3.8);

  for (let tier = 0; tier < 4; tier++) {
    const yBase = tier * 11.2;
    for (let i = 0; i < bays; i++) {
      // Iconic partial 4th-story ruined outer wall on ~58% of perimeter
      if (tier === 3 && i > 20) continue;
      // Stepped iconic ruined edge on tier 2 for bays 22..25
      if (tier === 2 && i >= 24 && i <= 32) continue;

      const angle = (i / bays) * Math.PI * 2;
      const px = Math.cos(angle) * rxOuter;
      const pz = Math.sin(angle) * rzOuter;
      const rotY = -angle + Math.PI * 0.5;

      if (tier < 3) {
        const pillar = new THREE.Mesh(pillarGeo, travertineMat);
        pillar.position.set(px, yBase + 5.2, pz);
        pillar.rotation.y = rotY;
        group.add(pillar);

        const lintel = new THREE.Mesh(lintelGeo, shadowStoneMat);
        lintel.position.set(px, yBase + 10.6, pz);
        lintel.rotation.y = rotY;
        group.add(lintel);

        // Warm floodlight glow inside lower Roman archways
        if (tier === 0 && i % 2 === 0) {
          const glow = new THREE.Mesh(
            new THREE.BoxGeometry(3.2, 5.5, 1.2),
            archGlowMat
          );
          glow.position.set(
            Math.cos(angle) * (rxOuter - 3.2),
            4.5,
            Math.sin(angle) * (rzOuter - 3.2)
          );
          glow.rotation.y = rotY;
          group.add(glow);
        }
      } else {
        const attic = new THREE.Mesh(atticWallGeo, travertineMat);
        attic.position.set(px, yBase + 5.8, pz);
        attic.rotation.y = rotY;
        group.add(attic);
      }
    }
  }

  return group;
}

/**
 * 4. TOKYO — Tour de Tokyo (International Orange & White Lattice Tower)
 */
export function createTokyoTower(
  opticalUniforms: OpticalUniforms
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'TokyoTowerLandmark';

  const redMat = new THREE.MeshStandardMaterial({
    color: 0xe83b24,
    roughness: 0.42,
    metalness: 0.58,
  });
  patchCityMaterialForOpticalMode(redMat, opticalUniforms, false);

  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xeef3f9,
    roughness: 0.38,
    metalness: 0.48,
  });
  patchCityMaterialForOpticalMode(whiteMat, opticalUniforms, false);

  const deckGlowMat = new THREE.MeshStandardMaterial({
    color: 0xd9f6ff,
    emissive: 0x38d8ff,
    emissiveIntensity: 1.85,
    roughness: 0.2,
    metalness: 0.3,
  });

  // 4 sweeping curved steel legs
  const legOffsets: Array<[number, number]> = [
    [-22, -22],
    [22, -22],
    [22, 22],
    [-22, 22],
  ];

  // Base building FootTown beneath tower legs
  const footTown = new THREE.Mesh(new THREE.BoxGeometry(36, 12, 36), whiteMat);
  footTown.position.y = 6;
  group.add(footTown);

  // Segmented alternating Red / White curved tower legs
  const segments = [
    { y0: 4, y1: 42, s0: 1.0, s1: 0.62, isRed: true },
    { y0: 42, y1: 76, s0: 0.62, s1: 0.36, isRed: false },
    { y0: 76, y1: 118, s0: 0.36, s1: 0.21, isRed: true },
    { y0: 118, y1: 152, s0: 0.21, s1: 0.12, isRed: false },
    { y0: 152, y1: 186, s0: 0.12, s1: 0.06, isRed: true },
  ];

  for (const [lx, lz] of legOffsets) {
    for (const seg of segments) {
      const curve = new THREE.LineCurve3(
        new THREE.Vector3(lx * seg.s0, seg.y0, lz * seg.s0),
        new THREE.Vector3(lx * seg.s1, seg.y1, lz * seg.s1)
      );
      const radius = seg.y0 < 80 ? 2.1 : 1.35;
      const legMesh = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 4, radius, 6, false),
        seg.isRed ? redMat : whiteMat
      );
      group.add(legMesh);
    }
  }

  // Alternating horizontal lattice rings
  const ringHeights: Array<[number, number, boolean]> = [
    [24, 34, true],
    [42, 27, false],
    [60, 21, false],
    [98, 14, true],
    [134, 9.5, false],
    [170, 6.2, true],
  ];
  for (const [ry, w, isRed] of ringHeights) {
    const ring = new THREE.Mesh(
      new THREE.BoxGeometry(w, 1.8, w),
      isRed ? redMat : whiteMat
    );
    ring.position.y = ry;
    group.add(ring);
  }

  // Main Observation Deck (y = 78m) with illuminated panoramic window ribbon
  const mainDeck = new THREE.Mesh(
    new THREE.BoxGeometry(22, 8.5, 22),
    whiteMat
  );
  mainDeck.position.y = 78;
  group.add(mainDeck);

  const mainDeckGlass = new THREE.Mesh(
    new THREE.BoxGeometry(22.6, 3.2, 22.6),
    deckGlowMat
  );
  mainDeckGlass.position.y = 78.5;
  group.add(mainDeckGlass);

  // Top Deck (y = 148m)
  const topDeck = new THREE.Mesh(
    new THREE.CylinderGeometry(7.2, 6.4, 7.2, 8),
    whiteMat
  );
  topDeck.position.y = 148;
  group.add(topDeck);

  const topDeckGlass = new THREE.Mesh(
    new THREE.CylinderGeometry(7.5, 7.2, 2.4, 8),
    deckGlowMat
  );
  topDeckGlass.position.y = 148.5;
  group.add(topDeckGlass);

  // Tall Red/White Broadcast Spire + Aviation Beacon
  const spireWhite = new THREE.Mesh(
    new THREE.CylinderGeometry(1.1, 1.9, 26, 8),
    whiteMat
  );
  spireWhite.position.y = 198;
  group.add(spireWhite);

  const spireRed = new THREE.Mesh(
    new THREE.CylinderGeometry(0.35, 1.1, 24, 8),
    redMat
  );
  spireRed.position.y = 222;
  group.add(spireRed);

  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(2.0, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0xff3b2f })
  );
  beacon.position.y = 235;
  group.add(beacon);

  return group;
}

/**
 * 5. GIZEH — Grandes Pyramides de Gizeh & Sphinx
 */
export function createGizaPyramids(
  opticalUniforms: OpticalUniforms
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'GizaPyramidsLandmark';

  const limestoneTex = createLimestonePyramidTexture();
  const pyramidMat = new THREE.MeshStandardMaterial({
    color: 0xd9ba82,
    map: limestoneTex,
    roughness: 0.85,
    metalness: 0.06,
  });
  patchCityMaterialForOpticalMode(pyramidMat, opticalUniforms, false);

  const capstoneGoldMat = new THREE.MeshStandardMaterial({
    color: 0xffd26a,
    emissive: 0xaa7318,
    emissiveIntensity: 0.75,
    roughness: 0.25,
    metalness: 0.82,
  });

  const sphinxMat = new THREE.MeshStandardMaterial({
    color: 0xc6a46d,
    roughness: 0.88,
    metalness: 0.04,
  });
  patchCityMaterialForOpticalMode(sphinxMat, opticalUniforms, false);

  // 1. Great Pyramid of Khufu centered at (0, 0, 0)
  const khufuGeo = new THREE.ConeGeometry(46, 68, 4);
  khufuGeo.rotateY(Math.PI / 4);
  const khufu = new THREE.Mesh(khufuGeo, pyramidMat);
  khufu.position.set(0, 34, 0);
  group.add(khufu);

  // Gleaming golden electrum pyramidion apex on Khufu
  const capstoneGeo = new THREE.ConeGeometry(6.8, 10, 4);
  capstoneGeo.rotateY(Math.PI / 4);
  const capstone = new THREE.Mesh(capstoneGeo, capstoneGoldMat);
  capstone.position.set(0, 63.4, 0);
  group.add(capstone);

  // 2. Pyramid of Khafre (iconic companion pyramid SW)
  const khafreGeo = new THREE.ConeGeometry(38, 56, 4);
  khafreGeo.rotateY(Math.PI / 4);
  const khafre = new THREE.Mesh(khafreGeo, pyramidMat);
  khafre.position.set(-108, 28, -96);
  group.add(khafre);

  // 3. Pyramid of Menkaure (companion pyramid further SW)
  const menkaureGeo = new THREE.ConeGeometry(24, 34, 4);
  menkaureGeo.rotateY(Math.PI / 4);
  const menkaure = new THREE.Mesh(menkaureGeo, pyramidMat);
  menkaure.position.set(-182, 17, -158);
  group.add(menkaure);

  // 4. Stylized Great Sphinx Monument guarding the Eastern approach
  const sphinxGroup = new THREE.Group();
  sphinxGroup.position.set(66, 0, 42);
  sphinxGroup.rotation.y = Math.PI * 0.25;
  group.add(sphinxGroup);

  const sphinxBody = new THREE.Mesh(new THREE.BoxGeometry(10, 8, 22), sphinxMat);
  sphinxBody.position.set(0, 4, 0);
  sphinxGroup.add(sphinxBody);

  for (const px of [-3.4, 3.4]) {
    const paw = new THREE.Mesh(new THREE.BoxGeometry(2.8, 3.2, 11), sphinxMat);
    paw.position.set(px, 1.6, 14);
    sphinxGroup.add(paw);
  }

  const sphinxHead = new THREE.Mesh(
    new THREE.BoxGeometry(6.5, 7.2, 6.2),
    sphinxMat
  );
  sphinxHead.position.set(0, 10.2, 8.2);
  sphinxGroup.add(sphinxHead);

  // Pharaoh Nemes headdress wings
  const nemes = new THREE.Mesh(
    new THREE.ConeGeometry(6.4, 7.8, 4),
    sphinxMat
  );
  nemes.rotation.y = Math.PI / 4;
  nemes.position.set(0, 10.6, 7.2);
  sphinxGroup.add(nemes);

  return group;
}
