/**
 * In-game sizes of the Tripo AEGIS arsenal (tranche F). Kept apart from `allyAssets.ts` so the
 * main bundle reads them without pulling the GLTF loader in (same split as
 * `enemyRenderMode.ts`). `?allies=proc` is gone (PERF-2b).
 */

/**
 * In-game wingspan (m) of the AEGIS-1 Kestrel: bible 9.5 m × 3.5, the readability scale of the
 * enemies and the ground units (CEO, 2026-12-02: « Kestrel semble petit », all drones at × 3.5;
 * it was 22.7 m, the procedural drone's span, since 2026-11-30).
 */
export const KESTREL_GAME_SPAN = 9.5 * 3.5;

/**
 * In-game height (m) of the HQ Energy Relay Tower. Not in the game before tranche F2, so it
 * follows the ground-unit rule of the arsenal lab (CEO, 2026-11-30): bible height × 3.5,
 * the readability scale of the enemies (14.5 m × 3.5 = 50.75 m).
 */
export const RELAY_TOWER_GAME_HEIGHT = 14.5 * 3.5;

/**
 * Floating platform of the Tour on water (lot P1c, `ADDENDUM-NAUTIQUE.md` #14). Across, it
 * matches the dome (2 × HQ_RADIUS = 76 m) so the Tour's legs, 30.6 m from its axis, stand on
 * the deck (the bible's 16 m × 3.5 = 56 m would leave them in the water).
 */
export const PONTOON_GAME_WIDTH = 76;
/**
 * Raw Tripo mesh (measured 2026-12-01, width 1): deck top at y 0.102, float bottoms at
 * -0.06 / -0.08; the waterline is taken at mid-float, y -0.05.
 */
export const PONTOON_RAW_DECK = 0.102;
export const PONTOON_RAW_WATERLINE = -0.05;
/** Deck height above the water (m): where the Tour's feet stand on water. */
export const PONTOON_DECK_ABOVE_WATER = (PONTOON_RAW_DECK - PONTOON_RAW_WATERLINE) * PONTOON_GAME_WIDTH;

/**
 * In-game heights (m) of the turrets: the procedural ones already in the game set them
 * (CEO, 2026-11-30: Gatling 6.8 m, Mortar 11.7 m; bible 3.6 m and 4.5 m).
 */
export const TURRET_GAME_HEIGHT = { gatling: 6.8, mortar: 11.7 } as const;

/**
 * In-game height (m) of the robot dogs (Fenrir, Lynx): bible 3.4 m × 3.5, like the enemies —
 * slightly taller than the Skitter (5.6 m) and the Sapper (11.2 m), never taller than their
 * mothers, Couveuse and Giant Sapper (29 m) (CEO, 2026-11-30).
 */
export const DOG_GAME_HEIGHT = 3.4 * 3.5;
