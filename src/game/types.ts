export type OpticalMode = 'night' | 'flir' | 'day';

export type CameraMode = 'auto-tactical' | 'auto-cinematic' | 'free-rts';

export type GraphicsQuality = 'balanced' | 'ultra';

export type GamePhase =
  | 'title'
  | 'prep'
  | 'wave'
  | 'upgrade'
  | 'paused'
  | 'victory'
  | 'defeat';

export type TurretType = 'gatling' | 'mortar';

export type EnemyType =
  | 'skitter'
  | 'vanguard'
  | 'wasp'
  | 'carrier'
  | 'sapper'
  | 'manta'
  | 'leviathan'
  | 'goliath';

export type UpgradeRarity = 'common' | 'rare' | 'epic';

export type UpgradeId =
  | 'drone-cadence'
  | 'emp-mortars'
  | 'relay-surge'
  | 'emp-overdrive'
  | 'orbital-railgun'
  | 'turret-overclock';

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
  missileDamageMult: number;
  orbitalRailgun: boolean;
  turretFireRateMult: number;
  turretHpMult: number;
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
  isNaval?: boolean;
  isAmphibious?: boolean;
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
}

export interface RadarPoint {
  x: number;
  z: number;
  kind:
    | 'skitter'
    | 'vanguard'
    | 'wasp'
    | 'carrier'
    | 'sapper'
    | 'manta'
    | 'leviathan'
    | 'goliath'
    | 'gatling'
    | 'mortar';
}

export type CityPresetId =
  | 'paris'
  | 'new-york'
  | 'london'
  | 'rome'
  | 'tokyo'
  | 'giza';

export interface MissionLocation {
  cityId?: CityPresetId;
  cityName?: string;
  monumentName?: string;
  lat: number;
  lng: number;
  altitude?: number | null;
  label: string;
  radarTag: string;
  isCustom: boolean;
}

export interface HudSnapshot {
  phase: GamePhase;
  opticalMode: OpticalMode;
  cameraMode: CameraMode;
  cameraFollowSpeed: number;
  graphicsQuality: GraphicsQuality;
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
  missileCooldown: number;
  missileMaxCooldown: number;
  empCooldown: number;
  empMaxCooldown: number;
  upgradeChoices: UpgradeCard[];
  appliedUpgrades: UpgradeId[];
  radioBanner: string | null;
  muted: boolean;
  tilesLoaded: boolean;
  attributions: string;
  location: MissionLocation;
  cameraAltitude: number;
  cameraHeading: number;
  cameraPitchDeg: number;
  cameraZoomFactor: number;
  radarDrone: Vec2;
  radarFocus: Vec2;
  radarEntities: RadarPoint[];
  activeBoss: {
    name: string;
    hp: number;
    maxHp: number;
    phase2: boolean;
  } | null;
  runSummary: RunSummary | null;
}
