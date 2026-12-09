import * as THREE from 'three';

/**
 * The colours of the Relay Tower's dome, one rule for the Tower at its post and for the one
 * the convoy carries (CEO, 2026-12-05: « le jeu lumineux de la tour statique et mobile sont
 * les mêmes »). Apart from the Tower's model so the engine can use it without loading it.
 */

const DOME_HEALTHY = new THREE.Color(0x00f0ff);
const DOME_CRITICAL = new THREE.Color(0xff2a4b);
const DOME_FLIR = 0xffc25c;

const _tint = new THREE.Color();

/** Cyan at full health, crimson when critical; amber under FLIR. */
export function relayDomeColor(hpRatio: number, isFlir: boolean): number {
  return isFlir ? DOME_FLIR : _tint.copy(DOME_CRITICAL).lerp(DOME_HEALTHY, THREE.MathUtils.clamp(hpRatio, 0, 1)).getHex();
}
