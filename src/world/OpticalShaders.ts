import * as THREE from 'three';
import type { OpticalMode } from '../game/types';

export interface OpticalUniforms {
  uOpticalMode: { value: number }; // 0 = night, 1 = flir, 2 = day
  uTime: { value: number };
}

export function createOpticalUniforms(): OpticalUniforms {
  return {
    uOpticalMode: { value: 0 },
    uTime: { value: 0 },
  };
}

export function opticalModeToNumber(mode: OpticalMode): number {
  if (mode === 'flir') return 1;
  if (mode === 'day') return 2;
  return 0;
}

/**
 * Injects real-time AAA Tactical Night / FLIR Thermal / Golden-Hour Daylight grading
 * into city & Google Photorealistic 3D Tiles materials BEFORE fog is applied.
 * Tuned directly against the reference concept art:
 * - Night: Deep cinematic midnight-navy Paris (#070B14) with rich shadow depth and
 *   warm golden streetlamp highlights so cyan domes, plasma beams & crimson mechs POP.
 * - FLIR: Cold dark monochrome charcoal city with architectural edge definition so
 *   white-hot / molten-orange units and explosions blaze off the screen.
 * - Day: Warm natural sunlight with crisp architectural contrast.
 */
export function patchCityMaterialForOpticalMode(
  material: THREE.Material,
  uniforms: OpticalUniforms,
  isPhotogrammetryTile = false
): void {
  if (material.userData.__aegisOpticalPatched) return;
  material.userData.__aegisOpticalPatched = true;

  if ('fog' in material) {
    (material as THREE.MeshBasicMaterial).fog = true;
  }

  const prevOnBeforeCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (prevOnBeforeCompile) {
      prevOnBeforeCompile(shader, renderer);
    }

    shader.uniforms.uOpticalMode = uniforms.uOpticalMode;
    shader.uniforms.uTime = uniforms.uTime;

    shader.fragmentShader =
      `uniform float uOpticalMode;\nuniform float uTime;\n` +
      shader.fragmentShader;

    const tileBoost = isPhotogrammetryTile ? '1.0' : '0.0';
    const anchor = shader.fragmentShader.includes('#include <fog_fragment>')
      ? '#include <fog_fragment>'
      : '#include <dithering_fragment>';

    shader.fragmentShader = shader.fragmentShader.replace(
      anchor,
      `
      {
        vec3 baseCol = gl_FragColor.rgb;
        float luma = dot(baseCol, vec3(0.299, 0.587, 0.114));

        // Mode 0: Photorealistic Tactical Blue-Hour Night (calibrated in LINEAR color space)
        // Preserves crisp facade stonework, plaza paving, roofs & foliage while tinting
        // shadows into deep tactical navy so cyan domes & crimson units pop cleanly.
        vec3 photoLin = pow(max(baseCol, vec3(0.0)), vec3(0.96));
        vec3 tileNight = vec3(0.008, 0.015, 0.032) + photoLin * vec3(0.52, 0.64, 0.86);
        // Subtle warm architectural / streetlamp glow on bright sunlit stonework & windows
        float warmWindow = smoothstep(0.26, 0.78, luma) * ${tileBoost};
        tileNight += vec3(0.16, 0.11, 0.04) * warmWindow;

        vec3 procNight = baseCol * vec3(0.72, 0.83, 1.04);
        vec3 nightCol = mix(procNight, tileNight, ${tileBoost});

        // Mode 1: Military FLIR Thermal (cold dark graphite monochrome city with crisp edges)
        float coldLuma = pow(max(luma, 0.001), 0.92);
        float thermal = clamp(coldLuma * 0.34 + 0.025, 0.02, 0.42);
        vec3 flirCol = vec3(thermal * 0.93, thermal * 0.98, thermal * 1.05);

        // Mode 2: True-to-life Natural Photorealistic Daylight
        vec3 dayCol = mix(
          baseCol * vec3(1.10, 1.07, 1.02),
          baseCol * vec3(1.03, 1.01, 0.98),
          ${tileBoost}
        );

        float isFlir = 1.0 - smoothstep(0.0, 0.5, abs(uOpticalMode - 1.0));
        float isDay = smoothstep(1.2, 1.8, uOpticalMode);

        vec3 graded = mix(nightCol, flirCol, isFlir);
        graded = mix(graded, dayCol, isDay);

        gl_FragColor.rgb = graded;
      }
      ${anchor}
      `
    );
  };

  material.customProgramCacheKey = () =>
    isPhotogrammetryTile ? 'aegis-optical-tile-v4' : 'aegis-optical-city-v4';
  material.needsUpdate = true;
}
