export type OpticalMode = 'night' | 'flir' | 'day';

export type GamePhase =
  | 'title'
  | 'prep'
  | 'wave'
  | 'upgrade'
  | 'paused'
  | 'victory'
  | 'defeat';

/**
 * `trident`: P1c-3e buoy-turret (ADDENDUM-NAUTIQUE #15), placed on the water only.
 * `emp_pylon`: F4c EMP Pylon (bible #06): never fires, slows the enemies around it.
 * `repair_beacon`: F4d Repair Beacon (bible #07): never fires, repairs the Relay and turrets.
 */
export type TurretType = 'gatling' | 'mortar' | 'trident' | 'emp_pylon' | 'repair_beacon';

/**
 * `titan`: the Titan Carrier (bible #12), the only real Carrier: levels 1-3 it passes and launches Wasps.
 * `boss`: the wave's end-of-level boss (tranche B, `src/game/bossRules.ts`), one at a time.
 */
export type EnemyType =
  | 'skitter'
  | 'vanguard'
  | 'wasp'
  | 'titan'
  | 'sapper'
  | 'manta'
  /** P1c-3b: naval horde (ADDENDUM-NAUTIQUE #19), only when the Tower stands on the water. */
  | 'espadon'
  /**
   * P1c-3c: the Requin Dévoreur on a pass (ADDENDUM-NAUTIQUE #18): at the Carrier's moments it
   * swims in, releases a school of Espadons and leaves (Tower on the water; level 4: boss).
   */
  | 'requin'
  | 'leviathan'
  | 'boss'
  /** E3b: a landing craft (Couveuse rising from the water, Giant Sapper dropping in), a target. */
  | 'craft'
  /** Season 2, level 5 finale: OBSIDIAN-STINGER shielded assault drone (squadrons of 3–5). */
  | 'stinger';

export type UpgradeRarity = 'common' | 'rare' | 'epic';

export type UpgradeId =
  | 'drone-cadence'
  | 'emp-mortars'
  | 'relay-surge'
  | 'emp-overdrive'
  | 'orbital-strike';

export interface UpgradeCard {
  id: UpgradeId;
  rarity: UpgradeRarity;
  rarityLabel: string;
  title: string;
  subtitle: string;
  description: string;
  effectBadge: string;
}

export interface ModifiersState {
  droneFireRateMult: number;
  mortarEmpSlow: boolean;
  mortarRadiusMult: number;
  missileCount: number;
  /** Epic card: unlocks the Valkyrie orbital railgun strike (key F). */
  orbitalStrikeUnlocked: boolean;
  appliedUpgrades: UpgradeId[];
}

export interface TurretSpec {
  type: TurretType;
  name: string;
  shortName: string;
  role: string;
  cost: number;
  maxHp: number;
  range: number;
  fireRate: number;
  damage: number;
  splashRadius: number;
  hitsAir: boolean;
  keyHint: string;
}

export interface EnemySpec {
  type: EnemyType;
  name: string;
  maxHp: number;
  speed: number;
  hqDamage: number;
  attackCooldown: number;
  energyReward: number;
  scoreValue: number;
  isAir: boolean;
  flightAltitude: number;
  radius: number;
  weakPointOffsetY: number;
  weakPointRadius: number;
}

export interface SpawnBatch {
  enemyType: EnemyType;
  corridorIndex: number;
  count: number;
  startDelay: number;
  interval: number;
}

export interface WaveDefinition {
  waveNumber: number;
  title: string;
  radioMessage: string;
  prepDuration: number;
  activeCorridors: number[];
  clearEnergyBonus: number;
  batches: SpawnBatch[];
}

export interface Vec2 {
  x: number;
  z: number;
}

export interface ApproachCorridor {
  id: number;
  name: string;
  waypoints: Vec2[];
  /**
   * The sector's natural entry is in water: ground units cannot walk in, they are
   * airlifted by Carrier to `waypoints[0]` (first dry land on the approach).
   */
  landingRequired?: boolean;
  /**
   * Relief: the engines' own route (tracks never climb a cliff), when it differs from the legs'
   * `waypoints`; `vehicleShort`: it ends short of the Tower (no road up), where they fire from.
   */
  vehicleWaypoints?: Vec2[];
  vehicleShort?: boolean;
}

export interface RunSummary {
  outcome: 'victory' | 'defeat';
  waveReached: number;
  totalWaves: number;
  hqHp: number;
  hqMaxHp: number;
  kills: number;
  turretsBuilt: number;
  energyRemaining: number;
  elapsedSeconds: number;
  score: number;
  bestScore: number;
  /** % of the combat zone left devastated (cosmetic battle-damage metric). */
  cityDevastationPct: number;
  /** What was lost in a defeat: the Relay (the Tower), the convoy's truck, or VEX escaping with the Tower. */
  lost?: 'relay' | 'truck' | 'vex-heist';
  /** Season 2 finale victory (level 5 convoy completed at Base finale). */
  seasonFinale?: boolean;
}

export interface RadarPoint {
  x: number;
  z: number;
  kind: EnemyType | TurretType | 'orca' | 'tursiops' | 'fenrir' | 'lynx';
}

export interface MissionLocation {
  lat: number;
  lng: number;
  altitude?: number | null;
  label: string;
  radarTag: string;
  isCustom: boolean;
  /**
   * Landmark the starting camera looks at over the Tower (aquatic Tower facing the Statue of
   * Liberty); absent = the default view.
   */
  viewToward?: { lat: number; lng: number };
  /**
   * Street level is taken from probes this far (m) round the landmark (default 44): small for
   * a summit (Corcovado), where probes farther out fall down the cliffs.
   */
  groundProbeRadius?: number;
}

export interface HudSnapshot {
  phase: GamePhase;
  opticalMode: OpticalMode;
  wave: number;
  totalWaves: number;
  hqHp: number;
  hqMaxHp: number;
  energy: number;
  timerSeconds: number;
  enemiesRemaining: number;
  kills: number;
  score: number;
  selectedTurret: TurretType | null;
  /** Turret types taken from the Armory (catalog order); the action bar shows only these. */
  loadoutTurrets: readonly TurretType[];
  /**
   * P1c-3e: naval craft taken from the Armory (Tower on the water only): ORCA (key 7) and the
   * TURSIOPS pack (key 8), launched from the pontoon; `cap` deployments per game.
   */
  navalCraft: ReadonlyArray<{
    id: 'orca' | 'tursiops';
    cost: number;
    deployed: number;
    cap: number;
    alive: number;
    /** 3D models loaded (else the button waits). */
    ready: boolean;
  }>;
  /**
   * F4b: robot dogs taken from the Armory (Tower on land only): Fenrir (key 4) and Lynx (key 5),
   * released from the Relay; at most `cap` of each alive at once.
   */
  dogs: ReadonlyArray<{
    id: 'fenrir' | 'lynx';
    cost: number;
    alive: number;
    cap: number;
    /** 3D model loaded (else the button waits). */
    ready: boolean;
  }>;
  /** F4e: the drone in the slot (its abilities fill the dock). */
  drone: 'kestrel' | 'specter' | 'valkyrie';
  missileCooldown: number;
  missileMaxCooldown: number;
  /** F4e Valkyrie barrage (Space). */
  barrageCooldown: number;
  barrageMaxCooldown: number;
  empCooldown: number;
  empMaxCooldown: number;
  orbitalUnlocked: boolean;
  orbitalCooldown: number;
  orbitalMaxCooldown: number;
  /** Ground targeting mode armed from the HUD button (next left click fires). */
  orbitalTargeting: boolean;
  upgradeChoices: UpgradeCard[];
  appliedUpgrades: UpgradeId[];
  radioBanner: string | null;
  muted: boolean;
  tilesLoaded: boolean;
  /**
   * Mission world readiness for the briefing gate:
   * loading = 3D city streaming, survey = calibrated, heights round the Tour being measured
   * (§10 point 13, 10 s at most), ready = city loaded, calibrated and measured,
   * route = the convoy's route and bases being set (mobile Tower),
   * fallback = procedural Paris (no 3D provider), unavailable = no 3D city for this sector.
   */
  worldStatus: 'loading' | 'survey' | 'route' | 'ready' | 'fallback' | 'unavailable';
  /**
   * Lot M: the convoy's filmed launch (route = its ride is planned during the loading): the shot
   * shown and how many of the six start lights are on; null out of it.
   */
  convoyIntro: { shot: 'orbit' | 'approach' | 'countdown' | 'go' | 'chase' | 'done'; lit: number } | null;
  /** Lot M: the truck's own health in the convoy ride (the Tower's is `hqHp`). */
  convoyTruck: { hp: number; max: number } | null;
  /**
   * Lot M (CEO, 2026-12-06): the Bastions of the convoy's escort, on the ride: how many still
   * stand, the cap, a new one's cost, its model loaded; null off the ride.
   */
  convoyEscort: { alive: number; cap: number; cost: number; ready: boolean } | null;
  /** A Juggernaut head-on: the player is asked to swerve the truck (one press of a direction). */
  convoyDodge: boolean;
  /** The way the call asks to swerve: +1 left, −1 right, 0 either (level 2's harassment). */
  convoyDodgeSide: -1 | 0 | 1;
  /** Season 2: the level the convoy can go on to from its base B after a victory (0: none). */
  convoyNext: number;
  /** The convoy's mobile camera is the view (its button lit); false off the ride. */
  convoyCam: boolean;
  /**
   * P1b: moving the Tour by hand during the run's first preparation. `available`: the dome can
   * be grabbed; `dragging`: destination feedback; `relocating`: the sector is re-centring.
   * Null when the Tour cannot move.
   */
  towerMove: {
    state: 'available' | 'dragging' | 'relocating';
    valid: boolean;
    message: string | null;
    /**
     * Tour on a roof (CEO, 2026-12-05): offered when its building has a roof measured on the
     * tiles; the building's height above the street and the Tour's height up there (m).
     */
    roof?: { onRoof: boolean; buildingHeight: number; towerHeight: number } | null;
  } | null;
  /**
   * Tripo 3D models that failed to load (player-facing names). The game has no procedural
   * stand-in any more (PERF-2b): the briefing blocks the launch and offers a retry.
   */
  modelsFailed: string[];
  tilesLoadedCount: number;
  attributions: string;
  /** U2: 3D map source serving the tiles (attribution logo); null = procedural fallback city. */
  tilesProvider: 'google' | 'cesium' | null;
  location: MissionLocation;
  cameraAltitude: number;
  cameraHeading: number;
  /** Camera mode: comfort-zone follow, free tactical camera, or street view behind the drone. */
  cameraMode: 'auto' | 'free' | 'ground';
  cameraPitchDeg: number;
  cameraZoomFactor: number;
  radarDrone: Vec2;
  radarFocus: Vec2;
  radarEntities: RadarPoint[];
  runSummary: RunSummary | null;
  /** Live boss of the wave (tranche B): HUD health bar. */
  boss: { name: string; hp: number; maxHp: number } | null;
}
