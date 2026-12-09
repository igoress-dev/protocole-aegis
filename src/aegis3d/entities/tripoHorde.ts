import type * as THREE from 'three';

/**
 * Turns the per-instance colour of an instanced Tripo horde into an emissive tint
 * (hit flash / EMP / FLIR) instead of a multiplier on the albedo, which would black the
 * textured hull out. Chains with an existing `onBeforeCompile` (OBSIDIAN finish).
 *
 * Three defines USE_INSTANCING_COLOR in the vertex stage only: the fragment stage receives
 * the interpolated instance colour through USE_COLOR. The tint is added just before
 * `aomap_fragment`, i.e. after any emissive shimmer, so a hit flash keeps a steady level.
 */
export function addInstanceTint<M extends THREE.Material>(mat: M): M {
  const base = mat.onBeforeCompile.bind(mat);
  const baseKey = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', '')
      .replace(
        '#include <aomap_fragment>',
        `#if defined( USE_COLOR )
totalEmissiveRadiance += vColor.rgb;
#endif
#include <aomap_fragment>`
      );
  };
  mat.customProgramCacheKey = () => `${baseKey()}|tripo-horde-tint`;
  return mat;
}
