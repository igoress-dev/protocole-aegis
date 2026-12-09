import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';

export type AegisEnvMode = 'night' | 'flir' | 'day';

export interface AegisPostProcessingHandle {
  composer: EffectComposer;
  bloomEffect: BloomEffect;
  vignetteEffect: VignetteEffect;
  setSize: (width: number, height: number) => void;
  setOpticalProfile: (mode: AegisEnvMode) => void;
  render: (deltaTime?: number) => void;
  dispose: () => void;
}

export interface StealthPbrTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
}

/**
 * Detects headless/software WebGL renderers (SwiftShader, llvmpipe, softpipe)
 * so heavy multi-pass post-processing is gracefully bypassed while preserving
 * identical PBR lighting, sculpted geometry, and scene framing.
 */
export function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

/**
 * Deterministic PRNG for procedural simplex-noise seeds & battle wear.
 */
function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds a custom procedural HDR PMREM reflection environment tailored for
 * dark cyber-noir metallic armor (avoiding the flat white-studio washout of RoomEnvironment).
 * Works identically on GPU and Software WebGL with zero external network assets.
 */
export function createCyberNoirEnvironment(
  renderer: THREE.WebGLRenderer,
  mode: AegisEnvMode = 'night'
): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();

  const addPanel = (
    colorHex: number,
    intensity: number,
    w: number,
    h: number,
    x: number,
    y: number,
    z: number
  ) => {
    const col = new THREE.Color(colorHex).multiplyScalar(intensity);
    const mat = new THREE.MeshBasicMaterial({
      color: col,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  };

  if (mode === 'day') {
    envScene.background = new THREE.Color(0x5278a4);
    // Warm Parisian golden-hour sun & cool sky canopy
    addPanel(0xfff1d6, 5.5, 10, 10, 14, 16, 10);
    addPanel(0x9bc6f2, 2.2, 24, 10, 0, 18, 0);
    addPanel(0xc8dcf0, 1.4, 20, 6, -16, 6, -12);
    addPanel(0x4b4640, 0.8, 28, 28, 0, -14, 0);
  } else if (mode === 'flir') {
    envScene.background = new THREE.Color(0x0c0e12);
    // High-contrast monochrome thermal gradient with subtle hot horizon bands
    addPanel(0x5c6878, 1.4, 24, 8, 0, 18, 0);
    addPanel(0xff9b38, 2.2, 16, 4, 14, 4, 10);
    addPanel(0xffd28a, 1.8, 14, 3, -14, 3, -10);
    addPanel(0x161a20, 0.5, 28, 28, 0, -14, 0);
  } else {
    // Deep Cyber-Noir Stormy Night: dark midnight base + crisp cool-blue moonlight & searchlight strips
    // + urban horizon neon accents + fiery orange-amber lower thruster bounce
    envScene.background = new THREE.Color(0x070d1a);

    // Overhead cool steel-blue stormy searchlight & moonlight reflection strips
    addPanel(0xaad6ff, 5.2, 20, 5.5, 14, 16, 12);
    addPanel(0x78b8ff, 4.4, 18, 5.0, -16, 14, 10);
    addPanel(0xd4ecff, 5.6, 10, 3.0, -6, 18, 6);
    addPanel(0x5288cc, 3.0, 22, 6.0, 0, 14, -14);

    // Distant urban horizon neon accents (cyan & deep crimson) for metallic bevel highlights
    addPanel(0x00d8ff, 2.8, 12, 2.4, 18, 2, -10);
    addPanel(0xff1e3e, 2.6, 10, 2.2, -18, 1.5, 11);
    addPanel(0x3a70ba, 2.2, 20, 4.0, 0, 4, -20);

    // Warm fiery orange-red underside bounce (thruster exhaust & bay light reflecting on hull belly)
    addPanel(0xff5216, 3.2, 16, 9, 0, -13, 4);
    addPanel(0xff1c32, 2.2, 12, 7, 4, -12, -5);
  }

  const rt = pmrem.fromScene(envScene, 0.035);

  // Clean up temporary reflection rig geometries & materials
  envScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      (obj.material as THREE.Material).dispose();
    }
  });
  pmrem.dispose();

  return rt.texture;
}

/**
 * Configures pmndrs `postprocessing` (HDR HalfFloat EffectComposer + MipmapBlur selective Bloom +
 * subtle cinematic Vignette + ACES Filmic Tone Mapping) for GPU sessions.
 * Returns `null` on software WebGL so rendering stays smooth without crashing/stalling.
 */
export function createAegisPostProcessing(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: {
    isSoftwareGl: boolean;
    bloomIntensity?: number;
    bloomThreshold?: number;
    bloomRadius?: number;
    vignetteDarkness?: number;
  }
): AegisPostProcessingHandle | null {
  if (options.isSoftwareGl) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    return null;
  }

  // pmndrs ToneMappingEffect handles ACES Filmic in the final pass (avoid double tone mapping!)
  renderer.toneMapping = THREE.NoToneMapping;

  const composer = new EffectComposer(renderer, {
    frameBufferType: THREE.HalfFloatType,
    multisampling: 4,
  });

  const renderPass = new RenderPass(scene, camera);

  const bloomEffect = new BloomEffect({
    mipmapBlur: true,
    luminanceThreshold: options.bloomThreshold ?? 1.02,
    luminanceSmoothing: 0.22,
    intensity: options.bloomIntensity ?? 0.92,
    radius: options.bloomRadius ?? 0.68,
  });

  const vignetteEffect = new VignetteEffect({
    eskil: false,
    offset: 0.24,
    darkness: options.vignetteDarkness ?? 0.44,
  });

  const toneMappingEffect = new ToneMappingEffect({
    mode: ToneMappingMode.ACES_FILMIC,
  });

  const effectPass = new EffectPass(
    camera,
    bloomEffect,
    vignetteEffect,
    toneMappingEffect
  );

  composer.addPass(renderPass);
  composer.addPass(effectPass);

  return {
    composer,
    bloomEffect,
    vignetteEffect,
    setSize: (w: number, h: number) => {
      composer.setSize(Math.max(1, w), Math.max(1, h), false);
    },
    setOpticalProfile: (mode: AegisEnvMode) => {
      if (mode === 'flir') {
        bloomEffect.intensity = 1.15;
        bloomEffect.luminanceMaterial.threshold = 0.88;
        vignetteEffect.darkness = 0.56;
      } else if (mode === 'day') {
        bloomEffect.intensity = 0.48;
        bloomEffect.luminanceMaterial.threshold = 1.18;
        vignetteEffect.darkness = 0.24;
      } else {
        bloomEffect.intensity = options.bloomIntensity ?? 0.92;
        bloomEffect.luminanceMaterial.threshold = options.bloomThreshold ?? 1.02;
        vignetteEffect.darkness = options.vignetteDarkness ?? 0.44;
      }
    },
    render: (dt?: number) => {
      composer.render(dt);
    },
    dispose: () => {
      composer.dispose();
    },
  };
}

let cachedStealthPbr: StealthPbrTextureSet | null = null;

/**
 * Generates high-resolution (1024×1024) procedural weathered obsidian stealth-armor PBR maps
 * powered by `simplex-noise`:
 * - Albedo (`SRGBColorSpace`): matte obsidian armor plates, gunmetal tonal variation, panel seams,
 *   titanium rivets, battle scratches, rain streaks & heat soot.
 * - Normal Map (tangent-space Sobel derivative from panel heightfield + micro-noise).
 * - Roughness Map: damp rain-slick streaks + polished worn edges vs matte stealth coating.
 * - Metalness Map: bare titanium edge wear & fasteners vs matte ceramic stealth composite.
 */
export function getStealthPbrTextures(
  maxAnisotropy = 8
): StealthPbrTextureSet {
  if (cachedStealthPbr) return cachedStealthPbr;

  const size = 1024;
  const rng = createMulberry32(90421);
  const noise2D = createNoise2D(rng);

  // Offscreen canvases for Albedo, Height (converted to Normal), Roughness, Metalness
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctxA = albedoCanvas.getContext('2d')!;

  const heightCanvas = document.createElement('canvas');
  heightCanvas.width = size;
  heightCanvas.height = size;
  const ctxH = heightCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const ctxR = roughCanvas.getContext('2d')!;

  const metalCanvas = document.createElement('canvas');
  metalCanvas.width = size;
  metalCanvas.height = size;
  const ctxM = metalCanvas.getContext('2d')!;

  // 1. Base fBm Simplex-Noise surface micro-variation (weathered obsidian metal & rain dampness)
  const albedoImg = ctxA.createImageData(size, size);
  const heightImg = ctxH.createImageData(size, size);
  const roughImg = ctxR.createImageData(size, size);
  const metalImg = ctxM.createImageData(size, size);

  const aData = albedoImg.data;
  const hData = heightImg.data;
  const rData = roughImg.data;
  const mData = metalImg.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Multi-octave simplex fBm
      const nx = x / 180;
      const ny = y / 180;
      const n1 = noise2D(nx, ny);
      const n2 = noise2D(nx * 2.4 + 13.7, ny * 2.4 - 7.1) * 0.5;
      const n3 = noise2D(nx * 6.5 - 4.2, ny * 6.5 + 19.3) * 0.25;
      // Vertical rain streak modulation
      const rainStreak = noise2D(x / 18 + 31.4, y / 190 - 9.2);
      const fbm = (n1 + n2 + n3) * 0.57; // approx [-1, 1]

      const idx = (y * size + x) * 4;

      // Rich matte obsidian-gunmetal base (#293240) with cool steel variation & rain streaks
      const baseLum = 40 + fbm * 15 + (rainStreak > 0.35 ? -8 : 0);
      aData[idx] = Math.max(16, Math.min(82, Math.round(baseLum)));
      aData[idx + 1] = Math.max(20, Math.min(92, Math.round(baseLum + 5)));
      aData[idx + 2] = Math.max(26, Math.min(108, Math.round(baseLum + 13)));
      aData[idx + 3] = 255;

      // Surface micro-height
      const hVal = Math.max(0, Math.min(255, Math.round(128 + fbm * 22 + n3 * 24)));
      hData[idx] = hVal;
      hData[idx + 1] = hVal;
      hData[idx + 2] = hVal;
      hData[idx + 3] = 255;

      // Roughness: base ~0.44, slicker along rain streaks, rougher in soot patches
      const damp = rainStreak > 0.28 ? (rainStreak - 0.28) * 95 : 0;
      const rVal = Math.max(36, Math.min(200, Math.round(112 - fbm * 28 - damp)));
      rData[idx] = rVal;
      rData[idx + 1] = rVal;
      rData[idx + 2] = rVal;
      rData[idx + 3] = 255;

      // Metalness: stealth armor ~0.72 with metallic sheen variance
      const mVal = Math.max(115, Math.min(235, Math.round(178 + fbm * 24)));
      mData[idx] = mVal;
      mData[idx + 1] = mVal;
      mData[idx + 2] = mVal;
      mData[idx + 3] = 255;
    }
  }

  ctxA.putImageData(albedoImg, 0, 0);
  ctxH.putImageData(heightImg, 0, 0);
  ctxR.putImageData(roughImg, 0, 0);
  ctxM.putImageData(metalImg, 0, 0);

  // 2. Precision Military Stealth Armor Panels, Beveled Seams, Latches & Titanium Rivets
  const drawArmorPlate = (
    x: number,
    y: number,
    w: number,
    h: number,
    cutCorner = 18
  ) => {
    const shade = Math.round(15 + rng() * 13);
    const traceChamfer = (ctx: CanvasRenderingContext2D, inset: number) => {
      const ix = x + inset;
      const iy = y + inset;
      const iw = w - inset * 2;
      const ih = h - inset * 2;
      const c = Math.max(4, cutCorner - inset * 0.5);
      ctx.beginPath();
      ctx.moveTo(ix + c, iy);
      ctx.lineTo(ix + iw - c, iy);
      ctx.lineTo(ix + iw, iy + c);
      ctx.lineTo(ix + iw, iy + ih - c);
      ctx.lineTo(ix + iw - c, iy + ih);
      ctx.lineTo(ix + c, iy + ih);
      ctx.lineTo(ix, iy + ih - c);
      ctx.lineTo(ix, iy + c);
      ctx.closePath();
    };

    // Slightly varied gunmetal panel fill
    const shade2 = Math.round(34 + rng() * 20);
    traceChamfer(ctxA, 3);
    ctxA.fillStyle = `rgba(${shade2}, ${shade2 + 6}, ${shade2 + 14}, 0.56)`;
    ctxA.fill();

    // Deep recessed panel groove
    traceChamfer(ctxA, 0);
    ctxA.strokeStyle = '#070a10';
    ctxA.lineWidth = 5;
    ctxA.stroke();

    // Worn metallic chamfered highlight along plate rim (titanium edge wear)
    traceChamfer(ctxA, 4.5);
    ctxA.strokeStyle = 'rgba(178, 206, 238, 0.44)';
    ctxA.lineWidth = 2.2;
    ctxA.stroke();

    // Heightmap recessed groove & raised beveled plate
    traceChamfer(ctxH, 4);
    ctxH.fillStyle = 'rgba(164, 164, 164, 0.35)';
    ctxH.fill();
    traceChamfer(ctxH, 0);
    ctxH.strokeStyle = '#141414';
    ctxH.lineWidth = 6;
    ctxH.stroke();

    // Roughness & metalness edge wear (scraped edges = low roughness + high metalness)
    traceChamfer(ctxR, 4.5);
    ctxR.strokeStyle = '#303030';
    ctxR.lineWidth = 3;
    ctxR.stroke();

    traceChamfer(ctxM, 4.5);
    ctxM.strokeStyle = '#f2f2f2';
    ctxM.lineWidth = 3;
    ctxM.stroke();

    // Recessed inspection rivets along perimeter
    const rivetStep = 52;
    const drawRivet = (rx: number, ry: number) => {
      ctxA.fillStyle = 'rgba(150, 174, 200, 0.38)';
      ctxA.beginPath();
      ctxA.arc(rx, ry, 2.6, 0, Math.PI * 2);
      ctxA.fill();

      ctxA.fillStyle = 'rgba(4, 6, 10, 0.8)';
      ctxA.beginPath();
      ctxA.arc(rx + 1, ry + 1, 1.4, 0, Math.PI * 2);
      ctxA.fill();

      ctxH.fillStyle = '#e8e8e8';
      ctxH.beginPath();
      ctxH.arc(rx, ry, 3.2, 0, Math.PI * 2);
      ctxH.fill();

      ctxM.fillStyle = '#ffffff';
      ctxM.beginPath();
      ctxM.arc(rx, ry, 3, 0, Math.PI * 2);
      ctxM.fill();
    };

    for (let rx = x + cutCorner + 14; rx <= x + w - cutCorner - 14; rx += rivetStep) {
      drawRivet(rx, y + 14);
      drawRivet(rx, y + h - 14);
    }
    for (let ry = y + cutCorner + 22; ry <= y + h - cutCorner - 22; ry += rivetStep) {
      drawRivet(x + 14, ry);
      drawRivet(x + w - 14, ry);
    }
  };

  // Multi-scale interlocking military stealth hull plating layout
  drawArmorPlate(12, 12, 488, 224, 22);
  drawArmorPlate(516, 12, 496, 224, 22);
  drawArmorPlate(12, 252, 316, 356, 20);
  drawArmorPlate(344, 252, 336, 356, 20);
  drawArmorPlate(696, 252, 316, 356, 20);
  drawArmorPlate(12, 624, 488, 388, 24);
  drawArmorPlate(516, 624, 496, 388, 24);

  // Subtle industrial vent louvers baked into center-upper plate
  for (let i = 0; i < 6; i++) {
    const ly = 300 + i * 26;
    ctxA.fillStyle = '#06080d';
    ctxA.fillRect(386, ly, 252, 11);
    ctxA.fillStyle = 'rgba(130, 152, 180, 0.24)';
    ctxA.fillRect(386, ly + 11, 252, 2);
    ctxH.fillStyle = '#121212';
    ctxH.fillRect(386, ly, 252, 11);
  }

  // 3. Battle Scratches, Carbon Scorch & Rain Grime Streaks
  for (let i = 0; i < 85; i++) {
    const sx = rng() * size;
    const sy = rng() * size;
    const len = 18 + rng() * 92;
    const ang = (rng() - 0.5) * 0.5 + (i % 3 === 0 ? 0 : Math.PI * 0.45);
    const ex = sx + Math.cos(ang) * len;
    const ey = sy + Math.sin(ang) * len;

    if (i % 3 === 0) {
      // Metallic battle scratch
      ctxA.strokeStyle = 'rgba(165, 190, 218, 0.22)';
      ctxA.lineWidth = 1.2 + rng() * 1.4;
      ctxA.beginPath();
      ctxA.moveTo(sx, sy);
      ctxA.lineTo(ex, ey);
      ctxA.stroke();

      ctxH.strokeStyle = '#303030';
      ctxH.lineWidth = 1.8;
      ctxH.beginPath();
      ctxH.moveTo(sx, sy);
      ctxH.lineTo(ex, ey);
      ctxH.stroke();

      ctxR.strokeStyle = '#242424';
      ctxR.lineWidth = 2;
      ctxR.beginPath();
      ctxR.moveTo(sx, sy);
      ctxR.lineTo(ex, ey);
      ctxR.stroke();
    } else {
      // Dark carbon exhaust/rain soot streak
      const grad = ctxA.createLinearGradient(sx, sy, ex, ey);
      grad.addColorStop(0, 'rgba(3, 4, 7, 0.62)');
      grad.addColorStop(1, 'rgba(3, 4, 7, 0)');
      ctxA.strokeStyle = grad;
      ctxA.lineWidth = 4 + rng() * 12;
      ctxA.beginPath();
      ctxA.moveTo(sx, sy);
      ctxA.lineTo(ex, ey);
      ctxA.stroke();
    }
  }

  // 4. Convert Heightmap -> True Tangent-Space Normal Map via 3×3 Sobel Operator
  const hSrc = ctxH.getImageData(0, 0, size, size).data;
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const ctxN = normalCanvas.getContext('2d')!;
  const nImg = ctxN.createImageData(size, size);
  const nData = nImg.data;
  const strength = 2.6;

  const sampleH = (px: number, py: number) => {
    const wx = (px + size) % size;
    const wy = (py + size) % size;
    return hSrc[(wy * size + wx) * 4] / 255;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sampleH(x - 1, y - 1);
      const t = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const l = sampleH(x - 1, y);
      const r = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const b = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      nData[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      nData[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      nData[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      nData[idx + 3] = 255;
    }
  }
  ctxN.putImageData(nImg, 0, 0);

  const finalize = (canvas: HTMLCanvasElement, isSrgb: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(maxAnisotropy, 16);
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  cachedStealthPbr = {
    map: finalize(albedoCanvas, true),
    normalMap: finalize(normalCanvas, false),
    roughnessMap: finalize(roughCanvas, false),
    metalnessMap: finalize(metalCanvas, false),
  };

  return cachedStealthPbr;
}
