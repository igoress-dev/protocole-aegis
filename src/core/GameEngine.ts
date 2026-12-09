import * as THREE from 'three';
import {
  type AegisEnvMode,
  type AegisPostProcessingHandle,
  createAegisPostProcessing,
  createCyberNoirEnvironment,
  detectSoftwareGl,
  getStealthPbrTextures,
} from './GraphicsPipeline';
import {
  CAMERA_FOLLOW_SPEED_RANGE,
  CAMERA_LIMITS,
  DEFAULT_CAMERA_FOLLOW_SPEED,
  applyLogarithmicZoom,
  blendPitchOnZoom,
  clamp,
  clampFocusToArena,
  computeAutoCameraDamping,
  computeAutoFollowCameraTarget,
  computeCameraRelativePan,
  computeDynamicFov,
  computeZoomToCursorFocus,
  nextCameraMode,
  shortestAngleDelta,
  sphericalToEyePosition,
  stepCriticallyDampedSpring,
  yawToHeadingDegrees,
} from '../game/cameraMath';
import {
  APPROACH_CORRIDORS,
  ARENA_RADIUS,
  DEFAULT_PARIS_LOCATION,
  DRONE_BASE_STATS,
  ENEMY_SPECS,
  HQ_MAX_HP,
  HQ_RADIUS,
  STARTING_ENERGY,
  TOTAL_WAVES,
  TURRET_SPECS,
  WAVES,
  applyRogueliteUpgrade,
  calculateFinalScore,
  createInitialModifiers,
  findGroundDefenseTarget,
  getRogueliteChoices,
  getWaveDifficultyMultiplier,
  nextOpticalMode,
  validateTurretPlacement,
} from '../game/rules';
import {
  CarrierModel,
  type CarrierFlightState,
} from '../entities/CarrierModel';
import { WaspModel } from '../entities/WaspModel';
import { SapperModel } from '../entities/SapperModel';
import { SkitterModel } from '../entities/SkitterModel';
import { VanguardModel } from '../entities/VanguardModel';
import { MantaModel } from '../entities/MantaModel';
import { LeviathanModel } from '../entities/LeviathanModel';
import { GoliathModel } from '../entities/GoliathModel';
import {
  stepVanguardMeasuredWeapons,
  type VanguardWeaponTimers,
} from '../entities/goliathIk';
import { computeBallisticJumpProfile } from '../entities/skitterGait';
import {
  STREET_GRID_CONFIG,
  buildMapAwareCorridors,
  evaluateWeakPointHit,
} from '../game/streetPathfinding';
import {
  clampGroundPositionToLand,
  findDryLandDropZone,
  getCityGroundCorridors,
  getCityNavalCorridors,
  isPointInWater,
  requiresCarrierLandDrop,
} from '../game/waterGeography';
import type {
  ApproachCorridor,
  CameraMode,
  EnemyType,
  GamePhase,
  GraphicsQuality,
  HudSnapshot,
  MissionLocation,
  ModifiersState,
  OpticalMode,
  RadarPoint,
  RunSummary,
  TurretType,
  UpgradeCard,
  UpgradeId,
} from '../game/types';
import {
  type HqRelayVisuals,
  type KestrelDroneVisuals,
  type TurretVisual,
  createHqRelayGroup,
  createKestrelDroneGroup,
  createSkitterGeometries,
  createTurretModel,
  createVanguardGeometries,
  createWaspGeometries,
} from '../gameplay/Models3D';
import {
  createOpticalUniforms,
  opticalModeToNumber,
} from '../world/OpticalShaders';
import {
  type ParisWorldHandles,
  createParisFallbackWorld,
} from '../world/ParisFallbackWorld';
import { TilesManager } from '../world/TilesManager';
import { AudioManager } from './AudioManager';
import { HdModelBridge } from './HdModelBridge';

interface EnemyInstance {
  active: boolean;
  dying: boolean;
  deathTimer: number;
  type: EnemyType;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  roll: number;
  hp: number;
  maxHp: number;
  corridorIndex: number;
  waypointIndex: number;
  laneOffset: number;
  weavePhase: number;
  flankDir: number;
  attackTimer: number;
  hitFlash: number;
  empTimer: number;
  bobPhase: number;
  // Carrier VTOL, Wasp Kamikaze, Sapper EMP, Skitter IK, Vanguard Tank & Manta Hydrofoil pool slots
  carrierSlotIdx: number;
  waspSlotIdx: number;
  sapperSlotIdx: number;
  skitterSlotIdx: number;
  vanguardSlotIdx: number;
  mantaSlotIdx: number;
  leviathanSlotIdx: number;
  goliathSlotIdx: number;
  carrierStage: 'approach' | 'deploy' | 'assault';
  carrierPayloadType: 'skitter' | 'sapper' | 'vanguard';
  carrierDropCount: number;
  dropTargetX: number;
  dropTargetZ: number;
  carrierHoldTimer: number;
  sapperEmpCooldown: number;
  sapperEmpChargeTimer: number;
  sapperHoverPhase: number;
  vanguardWeaponTimers: VanguardWeaponTimers;
  navalLaneIndex: number;
  navalLoiterIdx: number;
  mantaSalvoCooldown: number;
  mantaLoitering: boolean;
  leviathanLanded: boolean;
  goliathGunCooldown: number;
  goliathOverdriveCooldown: number;
}

interface TurretEntity {
  type: TurretType;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  cooldown: number;
  spinSpeed: number;
  deployAnim: number;
  empDisabledTimer: number;
  visual: TurretVisual;
}

interface ProjectileEntity {
  active: boolean;
  kind:
    | 'plasma'
    | 'gatling'
    | 'mortar'
    | 'missile'
    | 'enemy-bullet'
    | 'enemy-mortar';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  targetEnemyIdx: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  damage: number;
  splashRadius: number;
  applyEmp: boolean;
  life: number;
  maxLife: number;
}

interface BeamStreakEntity {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  life: number;
  maxLife: number;
}

interface ParticleEntity {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
  isHot: boolean;
}

interface ShockwaveEntity {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  life: number;
  maxLife: number;
  maxRadius: number;
  isEmp: boolean;
}

interface ScheduledSpawn {
  time: number;
  enemyType: EnemyType;
  corridorIndex: number;
  spawned: boolean;
  carrierPayload?: 'skitter' | 'sapper' | 'vanguard';
}

const MAX_SKITTERS = 180;
const MAX_VANGUARDS = 40;
const MAX_WASPS = 60;
const MAX_CARRIERS = 8;
const MAX_MANTAS = 10;
const MAX_ENEMIES = MAX_SKITTERS + MAX_VANGUARDS + MAX_WASPS + MAX_CARRIERS + MAX_MANTAS;
const MAX_PROJECTILES = 220;
const MAX_PARTICLES = 460;
const MAX_SHOCKWAVES = 20;
const MAX_BEAMS = 18;
const BEST_SCORE_STORAGE_KEY = 'aegis_protocol_best_score_v1';
const CAMERA_SPEED_STORAGE_KEY = 'aegis_cam_follow_speed_v1';

// Module-scope reusable scratch objects (Zero GC in rAF loop)
const _dummy = new THREE.Object3D();
const _vec2Scratch = new THREE.Vector2();
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _vec3C = new THREE.Vector3();
const _colorArmor = new THREE.Color();
const _colorCore = new THREE.Color();
const _colorScratch = new THREE.Color();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _upAxis = new THREE.Vector3(0, 1, 0);

export class GameEngine {
  private readonly container: HTMLDivElement;
  private readonly onHudUpdate: (snapshot: HudSnapshot) => void;
  private readonly onRunFinished?: (
    summary: RunSummary,
    location: MissionLocation
  ) => void;
  private readonly isSoftwareGl: boolean;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly postFx: AegisPostProcessingHandle | null;
  private readonly envTextures: Record<AegisEnvMode, THREE.Texture>;
  private readonly audio = new AudioManager();
  private readonly opticalUniforms = createOpticalUniforms();

  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly hqLight: THREE.PointLight;
  private readonly droneLight: THREE.PointLight;
  private readonly fog: THREE.FogExp2;

  private readonly parisWorld: ParisWorldHandles;
  private readonly tilesManager: TilesManager;
  private readonly hqVisuals: HqRelayVisuals;
  private droneVisuals: KestrelDroneVisuals;
  private readonly hdModels: HdModelBridge;

  // Approach arrows shown during Prep Phase
  private readonly approachArrowGroup = new THREE.Group();
  private readonly approachArrows: Array<{
    corridorIndex: number;
    mesh: THREE.Mesh;
    phaseOffset: number;
  }> = [];

  // Placement holograms
  private readonly hologramGatling: TurretVisual;
  private readonly hologramMortar: TurretVisual;
  private hoverPoint = new THREE.Vector3(85, 0, 55);
  private hoverNormalY = 1;
  private hoverValid = false;

  // Triple-pass InstancedMesh pools for AAA sculpted OBSIDIAN enemies (Armor + Glowing Core + Luminous Weak Point)
  private readonly skitterArmorMesh: THREE.InstancedMesh;
  private readonly skitterCoreMesh: THREE.InstancedMesh;
  private readonly skitterWeakMesh: THREE.InstancedMesh;
  private readonly vanguardArmorMesh: THREE.InstancedMesh;
  private readonly vanguardCoreMesh: THREE.InstancedMesh;
  private readonly vanguardWeakMesh: THREE.InstancedMesh;
  private readonly waspArmorMesh: THREE.InstancedMesh;
  private readonly waspCoreMesh: THREE.InstancedMesh;
  private readonly waspWeakMesh: THREE.InstancedMesh;
  private readonly enemyArmorMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly enemyCoreMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly enemyWeakMaterials: THREE.MeshBasicMaterial[] = [];

  // Pooled standalone PBR Carrier VTOL (350 HP), Wasp (45 HP), Sapper (110 HP), Skitter (30 HP), Vanguard (280 HP) & Manta (140 HP)
  private readonly carrierPool: CarrierModel[] = [];
  private readonly waspPool: WaspModel[] = [];
  private readonly sapperPool: SapperModel[] = [];
  private readonly skitterPool: SkitterModel[] = [];
  private readonly vanguardPool: VanguardModel[] = [];
  private readonly mantaPool: MantaModel[] = [];
  private readonly leviathanPool: LeviathanModel[] = [];
  private readonly goliathPool: GoliathModel[] = [];
  private static readonly MAX_WASP_MODELS = 24;
  private static readonly MAX_SAPPER_MODELS = 12;
  private static readonly MAX_SKITTER_MODELS = 20;
  private static readonly MAX_VANGUARD_MODELS = 10;
  private static readonly MAX_MANTA_MODELS = MAX_MANTAS;
  private static readonly MAX_LEVIATHAN_MODELS = 2;
  private static readonly MAX_GOLIATH_MODELS = 1;

  // Map-aware dry-land street corridors (recomputed from Google Maps 3D Tiles geometry once calibrated)
  private activeCorridors: ApproachCorridor[] = getCityGroundCorridors('paris');
  private streetCorridorsBaked = false;

  private readonly projectileMesh: THREE.InstancedMesh;
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly shockwaves: ShockwaveEntity[] = [];
  private readonly beams: BeamStreakEntity[] = [];

  private readonly enemies: EnemyInstance[] = [];
  private readonly projectiles: ProjectileEntity[] = [];
  private readonly particles: ParticleEntity[] = [];
  private readonly turrets: TurretEntity[] = [];
  private readonly turretGroup = new THREE.Group();

  // Simulation state
  private phase: GamePhase = 'title';
  private phaseBeforePause: GamePhase = 'prep';
  private opticalMode: OpticalMode = 'night';
  private currentWaveIdx = 0; // 0..2
  private hqHp = HQ_MAX_HP;
  private energy = STARTING_ENERGY;
  private prepTimer = WAVES[0].prepDuration;
  private waveElapsed = 0;
  private totalRunSeconds = 0;
  private kills = 0;
  private killsScore = 0;
  private bestScore = 0;
  private modifiers: ModifiersState = createInitialModifiers();
  private upgradeChoices: UpgradeCard[] = [];
  private scheduledSpawns: ScheduledSpawn[] = [];
  private radioBanner: string | null = null;
  private radioTimer = 0;
  private runSummary: RunSummary | null = null;
  private defeatDelayTimer = 0;

  // Drone & abilities
  private dronePos = new THREE.Vector3(-42, DRONE_BASE_STATS.altitude, 55);
  private droneTargetPos = new THREE.Vector3(-42, DRONE_BASE_STATS.altitude, 55);
  private droneVel = new THREE.Vector3();
  private droneYaw = 0;
  private droneFireCooldown = 0;
  private droneMuzzleToggle = false;
  private missileCooldown = 0;
  private empCooldown = 0;

  // Selected turret placement mode
  private selectedTurret: TurretType | null = null;

  // AAA 360° Spherical + Auto-Follow Tactical Camera Rig
  private cameraMode: CameraMode = 'auto-tactical';
  private cameraFollowSpeed: number = DEFAULT_CAMERA_FOLLOW_SPEED;
  private graphicsQuality: GraphicsQuality = 'ultra';
  private camFocus = new THREE.Vector3(0, 0, 12);
  private camFocusTarget = new THREE.Vector3(0, 0, 12);
  private camSpringVelX = 0;
  private camSpringVelZ = 0;
  private camAutoZoomOffset = 0;
  private camYaw: number = CAMERA_LIMITS.defaultYaw;
  private camYawTarget: number = CAMERA_LIMITS.defaultYaw;
  private camPitch: number = CAMERA_LIMITS.defaultPitch;
  private camPitchTarget: number = CAMERA_LIMITS.defaultPitch;
  private camDistance: number = CAMERA_LIMITS.defaultDistance;
  private camDistanceTarget: number = CAMERA_LIMITS.defaultDistance;
  private camAltitude = 180;
  private titleOrbitAngle = -0.72;
  private cameraTrauma = 0;
  private hitstopTimer = 0;
  private modalPausedFrom: GamePhase | null = null;
  private prevProjectileCount = 0;
  private prevParticleCount = 0;
  private tabHidden = false;

  // Input & Multi-Touch state
  private readonly keysHeld = new Set<string>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2(0, 0);
  private pointerActive = false;
  private panMouseDown = false;
  private orbitMouseDown = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private dragGroundAnchor = new THREE.Vector3();
  private hasDragAnchor = false;
  private didDragPan = false;
  private lastRaycastTime = 0;
  private readonly activeTouches = new Map<number, { x: number; y: number }>();
  private prevPinchDist = 0;
  private prevPinchAngle = 0;

  // Google 3D Tiles & Mission Location status
  private tilesLoaded = false;
  private location: MissionLocation = { ...DEFAULT_PARIS_LOCATION };
  private attributions =
    '© Google Maps Photorealistic 3D Tiles — Paris, Tour Eiffel & Champ-de-Mars';

  // Lifecycle
  private disposed = false;
  private frameId = 0;
  private lastTimestamp = 0;
  private elapsedSeconds = 0;
  private lastHudPush = 0;
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    container: HTMLDivElement,
    onHudUpdate: (snapshot: HudSnapshot) => void,
    onRunFinished?: (summary: RunSummary, location: MissionLocation) => void
  ) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.onRunFinished = onRunFinished;
    this.isSoftwareGl = detectSoftwareGl();

    try {
      const saved = window.localStorage.getItem(BEST_SCORE_STORAGE_KEY);
      if (saved) this.bestScore = Number(saved) || 0;
      const savedCamSpeed = window.localStorage.getItem(CAMERA_SPEED_STORAGE_KEY);
      if (savedCamSpeed) {
        const parsed = Number(savedCamSpeed);
        if (Number.isFinite(parsed)) {
          this.cameraFollowSpeed = clamp(
            parsed,
            CAMERA_FOLLOW_SPEED_RANGE.min,
            CAMERA_FOLLOW_SPEED_RANGE.max
          );
        }
      }
    } catch {
      // Ignore storage access errors
    }

    // 1. Renderer setup
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = Math.max(container.clientWidth, window.innerWidth, 320);
    const height = Math.max(container.clientHeight, window.innerHeight, 240);
    this.renderer.setSize(width, height, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.dataset.testid = 'aegis-webgl-canvas';
    container.appendChild(this.renderer.domElement);

    // 2. Scene, Fog & Custom Cyber-Noir / FLIR / Golden-Hour PBR Environment Maps
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060a13);
    this.fog = new THREE.FogExp2(0x060a13, 0.00105);
    this.scene.fog = this.fog;

    this.envTextures = {
      night: createCyberNoirEnvironment(this.renderer, 'night'),
      flir: createCyberNoirEnvironment(this.renderer, 'flir'),
      day: createCyberNoirEnvironment(this.renderer, 'day'),
    };
    this.scene.environment = this.envTextures.night;

    // 3. Camera (wide far plane for Google Photorealistic 3D Tiles)
    this.camera = new THREE.PerspectiveCamera(48, width / height, 2.5, 12000);

    // 3b. pmndrs Post-Processing: HDR Selective MipmapBlur Bloom + Vignette + ACES Filmic (GPU)
    this.postFx = createAegisPostProcessing(this.renderer, this.scene, this.camera, {
      isSoftwareGl: this.isSoftwareGl,
      bloomIntensity: 0.78,
      bloomThreshold: 1.04,
      bloomRadius: 0.65,
      vignetteDarkness: 0.36,
    });

    // 4. Three-Point + Tactical Rim Lighting Rig for sharp 3D mech & turret readability
    this.hemiLight = new THREE.HemisphereLight(0x4a7ab8, 0x0b1220, 1.05);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xaad2ff, 1.55);
    this.keyLight.position.set(160, 240, 120);
    if (!this.isSoftwareGl) {
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(1024, 1024);
      this.keyLight.shadow.camera.near = 20;
      this.keyLight.shadow.camera.far = 680;
      const d = 240;
      this.keyLight.shadow.camera.left = -d;
      this.keyLight.shadow.camera.right = d;
      this.keyLight.shadow.camera.top = d;
      this.keyLight.shadow.camera.bottom = -d;
      this.keyLight.shadow.bias = -0.0005;
      this.keyLight.shadow.normalBias = 0.03;
    }
    this.scene.add(this.keyLight);

    // Cool cyan-blue rim light from behind to separate dark obsidian mechs from dark streets
    this.rimLight = new THREE.DirectionalLight(0x4cc9ff, 0.95);
    this.rimLight.position.set(-180, 130, -160);
    this.scene.add(this.rimLight);

    this.hqLight = new THREE.PointLight(0x00f0ff, 2800, 190, 1.8);
    this.hqLight.position.set(0, 26, 0);
    this.scene.add(this.hqLight);

    this.droneLight = new THREE.PointLight(0x00f0ff, 950, 110, 1.8);
    this.droneLight.position.copy(this.dronePos);
    this.scene.add(this.droneLight);

    // 5. Paris Procedural Fallback World + Google Photorealistic 3D Tiles
    this.parisWorld = createParisFallbackWorld(this.renderer, this.opticalUniforms);
    this.scene.add(this.parisWorld.root);

    const mapsApiKey =
      (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
    this.tilesManager = new TilesManager({
      apiKey: mapsApiKey,
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      opticalUniforms: this.opticalUniforms,
      isSoftwareGl: this.isSoftwareGl,
      onStatusChange: (status) => {
        this.tilesLoaded = status.loaded;
        if (status.attributions) {
          this.attributions = status.attributions;
        }
        // Keep Eiffel Tower fallback hidden whenever custom neighborhood or live 3D tiles are active
        this.parisWorld.setPhotogrammetryActive(
          status.loaded || this.location.isCustom
        );
        this.pushHud(true);
      },
    });

    // 6. HQ Energy Relay Dome & AEGIS-1 Kestrel Drone
    this.hqVisuals = createHqRelayGroup();
    this.scene.add(this.hqVisuals.group);

    this.droneVisuals = createKestrelDroneGroup();
    this.droneVisuals.group.position.copy(this.dronePos);
    this.scene.add(this.droneVisuals.group);
    this.scene.add(this.droneVisuals.groundReticle);

    // 7. Turrets & Placement Holograms
    this.scene.add(this.turretGroup);
    this.hologramGatling = createTurretModel(
      'gatling',
      TURRET_SPECS.gatling.range,
      true
    );
    this.hologramGatling.group.visible = false;
    this.scene.add(this.hologramGatling.group);

    this.hologramMortar = createTurretModel(
      'mortar',
      TURRET_SPECS.mortar.range,
      true
    );
    this.hologramMortar.group.visible = false;
    this.scene.add(this.hologramMortar.group);

    // 8. Glowing Red Approach Arrows for Prep Phase
    this.initApproachArrows();
    this.scene.add(this.approachArrowGroup);

    // 9. Triple-Pass Sculpted InstancedMesh Pools for OBSIDIAN Enemies (Armor + Core + Luminous Weak Point)
    const stealthPbr = getStealthPbrTextures(
      this.renderer.capabilities.getMaxAnisotropy()
    );
    const createEnemyTrio = (
      geos: {
        armor: THREE.BufferGeometry;
        core: THREE.BufferGeometry;
        weakPoint: THREE.BufferGeometry;
      },
      maxCount: number
    ) => {
      const armorMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        normalMap: stealthPbr.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: stealthPbr.roughnessMap,
        emissive: 0x1a060b,
        emissiveIntensity: 0.38,
        roughness: 0.38,
        metalness: 0.86,
        envMapIntensity: 1.3,
      });
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
      });
      const weakMat = new THREE.MeshBasicMaterial({
        color: 0xffd24c,
      });
      this.enemyArmorMaterials.push(armorMat);
      this.enemyCoreMaterials.push(coreMat);
      this.enemyWeakMaterials.push(weakMat);

      const armorMesh = new THREE.InstancedMesh(geos.armor, armorMat, maxCount);
      armorMesh.frustumCulled = false;
      armorMesh.count = 0;
      this.scene.add(armorMesh);

      const coreMesh = new THREE.InstancedMesh(geos.core, coreMat, maxCount);
      coreMesh.frustumCulled = false;
      coreMesh.count = 0;
      this.scene.add(coreMesh);

      const weakMesh = new THREE.InstancedMesh(geos.weakPoint, weakMat, maxCount);
      weakMesh.frustumCulled = false;
      weakMesh.count = 0;
      this.scene.add(weakMesh);

      return { armorMesh, coreMesh, weakMesh };
    };

    const skitterTrio = createEnemyTrio(createSkitterGeometries(), MAX_SKITTERS);
    this.skitterArmorMesh = skitterTrio.armorMesh;
    this.skitterCoreMesh = skitterTrio.coreMesh;
    this.skitterWeakMesh = skitterTrio.weakMesh;

    const vanguardTrio = createEnemyTrio(createVanguardGeometries(), MAX_VANGUARDS);
    this.vanguardArmorMesh = vanguardTrio.armorMesh;
    this.vanguardCoreMesh = vanguardTrio.coreMesh;
    this.vanguardWeakMesh = vanguardTrio.weakMesh;

    const waspTrio = createEnemyTrio(createWaspGeometries(), MAX_WASPS);
    this.waspArmorMesh = waspTrio.armorMesh;
    this.waspCoreMesh = waspTrio.coreMesh;
    this.waspWeakMesh = waspTrio.weakMesh;

    // Pre-allocate standalone Carrier VTOL Dropship pool (hidden until spawned)
    for (let i = 0; i < MAX_CARRIERS; i++) {
      const carrier = new CarrierModel({
        scale: 1.85,
        enablePointLights: false,
      });
      carrier.group.visible = false;
      carrier.skitterWorldGroup.visible = false;
      this.scene.add(carrier.group);
      this.scene.add(carrier.skitterWorldGroup);
      this.carrierPool.push(carrier);
    }

    // Pre-allocate standalone AAA Wasp Kamikaze Drone pool with dual world-space plasma ribbon trails
    for (let i = 0; i < GameEngine.MAX_WASP_MODELS; i++) {
      const wasp = new WaspModel({
        scale: 1.55,
        enablePointLight: false,
        enableRibbonTrails: true,
        trailSegments: 16,
        enableSparks: false,
      });
      wasp.group.visible = false;
      wasp.fxWorldGroup.visible = false;
      this.scene.add(wasp.group);
      this.scene.add(wasp.fxWorldGroup);
      this.waspPool.push(wasp);
    }

    // Pre-allocate standalone AAA Sapper EMP Anti-Turret Quadruped pool (walks + periodic hydraulic jumps!)
    for (let i = 0; i < GameEngine.MAX_SAPPER_MODELS; i++) {
      const sapper = new SapperModel({
        scale: 1.55,
        enablePointLight: false,
        arcCount: 6,
        maxSparks: 14,
      });
      sapper.group.visible = false;
      sapper.fxWorldGroup.visible = false;
      this.scene.add(sapper.group);
      this.scene.add(sapper.fxWorldGroup);
      this.sapperPool.push(sapper);
    }

    // Pre-allocate standalone AAA Skitter 6-Leg IK Arachnid pool (30 PV)
    for (let i = 0; i < GameEngine.MAX_SKITTER_MODELS; i++) {
      const skitter = new SkitterModel({
        scale: 1.45,
        enablePointLight: false,
      });
      skitter.group.visible = false;
      this.scene.add(skitter.group);
      this.skitterPool.push(skitter);
    }

    // Pre-allocate standalone AAA Vanguard Heavy Armored Tank pool (280 PV)
    for (let i = 0; i < GameEngine.MAX_VANGUARD_MODELS; i++) {
      const vanguard = new VanguardModel({
        scale: 1.65,
        enableLights: false,
        shieldInitiallyEnabled: true,
      });
      vanguard.group.visible = false;
      this.scene.add(vanguard.group);
      this.vanguardPool.push(vanguard);
    }

    // Pre-allocate standalone AAA Manta Stealth Hydrofoil Attack Boat pool (140 PV · Naval)
    for (let i = 0; i < GameEngine.MAX_MANTA_MODELS; i++) {
      const manta = new MantaModel({
        scale: 1.85,
        enableLights: false,
        enableWake: true,
        enableSpray: true,
        wakeSegments: 24,
        maxSprayParticles: 40,
      });
      manta.group.visible = false;
      manta.fxWorldGroup.visible = false;
      this.scene.add(manta.group);
      this.scene.add(manta.fxWorldGroup);
      this.mantaPool.push(manta);
    }

    // Pre-allocate standalone AAA Leviathan Amphibious Siege Dreadnought pool (950 PV · Naval & Amphibious)
    for (let i = 0; i < GameEngine.MAX_LEVIATHAN_MODELS; i++) {
      const leviathan = new LeviathanModel({
        scale: 1.15,
        enableLights: false,
        enableWake: true,
        enableParticles: true,
        wakeSegments: 24,
        maxParticles: 64,
      });
      leviathan.group.visible = false;
      leviathan.fxWorldGroup.visible = false;
      this.scene.add(leviathan.group);
      this.scene.add(leviathan.fxWorldGroup);
      this.leviathanPool.push(leviathan);
    }

    // Pre-allocate standalone Colossal 25m Boss GOLIATH Mech pool (3 500 PV · Wave 3 Final Boss)
    for (let i = 0; i < GameEngine.MAX_GOLIATH_MODELS; i++) {
      const goliath = new GoliathModel({
        scale: 1.2,
        enableLights: false,
        onFootstep: () => {
          this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.08);
        },
        onShockwave: (origin) => {
          this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.45);
          this.spawnShockwave(origin.x, 1.8, origin.z, 54, 0.72, false);
          this.audio.playExplosion(1.3);
          for (let ti = this.turrets.length - 1; ti >= 0; ti--) {
            const t = this.turrets[ti];
            const dSq = (t.x - origin.x) ** 2 + (t.z - origin.z) ** 2;
            if (dSq <= 54 * 54) {
              this.damageTurret(ti, 55);
              if (this.turrets[ti]) {
                this.turrets[ti].empDisabledTimer = Math.max(
                  this.turrets[ti].empDisabledTimer,
                  2.5
                );
              }
            }
          }
          if (Math.hypot(origin.x, origin.z) <= HQ_RADIUS + 46) {
            this.applyHqDamage(55, origin.x, 4.0, origin.z);
          }
        },
      });
      goliath.group.visible = false;
      goliath.fxWorldGroup.visible = false;
      this.scene.add(goliath.group);
      this.scene.add(goliath.fxWorldGroup);
      this.goliathPool.push(goliath);
    }

    // Asynchronous HD 3D GLB model bridge (loads all 12 priority models with procedural fallback)
    this.hdModels = new HdModelBridge(
      this.scene,
      {
        skitter: GameEngine.MAX_SKITTER_MODELS,
        wasp: GameEngine.MAX_WASP_MODELS,
        sapper: GameEngine.MAX_SAPPER_MODELS,
        vanguard: GameEngine.MAX_VANGUARD_MODELS,
        manta: GameEngine.MAX_MANTA_MODELS,
        leviathan: GameEngine.MAX_LEVIATHAN_MODELS,
        goliath: GameEngine.MAX_GOLIATH_MODELS,
        carrier: MAX_CARRIERS,
      },
      this.droneVisuals,
      {
        onDroneReady: (hdDrone) => {
          const prev = this.droneVisuals;
          hdDrone.group.position.copy(prev.group.position);
          hdDrone.group.rotation.copy(prev.group.rotation);
          this.scene.remove(prev.group);
          this.scene.add(hdDrone.group);
          this.droneVisuals = hdDrone;
        },
        onRelayTowerReady: (tower) => {
          // Keep sky beacon & ground rings; hide procedural dome (first child) and mount HD tower + hex dome
          const procDome = this.hqVisuals.group.children[0];
          if (procDome) procDome.visible = false;
          this.hqVisuals.group.add(tower.group);
          this.hqVisuals.group.add(tower.dome.object);
        },
        onTurretFactoryReady: (factory) => {
          // Upgrade any already-deployed turrets to HD models in-place
          for (const t of this.turrets) {
            try {
              const spec = TURRET_SPECS[t.type];
              const hdVis = factory.create(t.type, spec.range);
              hdVis.group.position.copy(t.visual.group.position);
              hdVis.group.scale.copy(t.visual.group.scale);
              hdVis.head.rotation.copy(t.visual.head.rotation);
              this.turretGroup.remove(t.visual.group);
              this.turretGroup.add(hdVis.group);
              t.visual = hdVis;
            } catch {
              // Keep procedural visual
            }
          }
        },
        onGoliathFootstep: () => {
          this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.08);
        },
        onGoliathOverdrive: (origin) => {
          this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.45);
          this.spawnShockwave(origin.x, 1.8, origin.z, 54, 0.72, false);
          this.audio.playExplosion(1.3);
          for (let ti = this.turrets.length - 1; ti >= 0; ti--) {
            const t = this.turrets[ti];
            const dSq = (t.x - origin.x) ** 2 + (t.z - origin.z) ** 2;
            if (dSq <= 54 * 54) {
              this.damageTurret(ti, 55);
              if (this.turrets[ti]) {
                this.turrets[ti].empDisabledTimer = Math.max(
                  this.turrets[ti].empDisabledTimer,
                  2.5
                );
              }
            }
          }
          if (Math.hypot(origin.x, origin.z) <= HQ_RADIUS + 46) {
            this.applyHqDamage(55, origin.x, 4.0, origin.z);
          }
        },
      }
    );
    this.hdModels.startLoading();

    // Projectiles, Plasma Beams, Particles & Shockwaves
    const projGeo = new THREE.SphereGeometry(1, 8, 8);
    const projMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.projectileMesh = new THREE.InstancedMesh(
      projGeo,
      projMat,
      MAX_PROJECTILES
    );
    this.projectileMesh.frustumCulled = false;
    this.projectileMesh.count = 0;
    this.scene.add(this.projectileMesh);

    const beamGeo = new THREE.CylinderGeometry(0.42, 0.22, 1, 6, 1, true);
    for (let i = 0; i < MAX_BEAMS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(beamGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.beams.push({ mesh, mat, active: false, life: 0, maxLife: 0.14 });
    }

    const partGeo = new THREE.OctahedronGeometry(1, 0);
    const partMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.particleMesh = new THREE.InstancedMesh(
      partGeo,
      partMat,
      MAX_PARTICLES
    );
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = 0;
    this.scene.add(this.particleMesh);

    const ringGeo = new THREE.RingGeometry(0.84, 1.0, 56);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.shockwaves.push({
        mesh,
        mat,
        active: false,
        life: 0,
        maxLife: 0.6,
        maxRadius: 30,
        isEmp: false,
      });
    }

    // Pre-allocate pools (zero GC during gameplay)
    for (let i = 0; i < MAX_ENEMIES; i++) {
      this.enemies.push({
        active: false,
        dying: false,
        deathTimer: 0,
        type: 'skitter',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vz: 0,
        yaw: 0,
        roll: 0,
        hp: 0,
        maxHp: 1,
        corridorIndex: 0,
        waypointIndex: 0,
        laneOffset: 0,
        weavePhase: 0,
        flankDir: 1,
        attackTimer: 0,
        hitFlash: 0,
        empTimer: 0,
        bobPhase: 0,
        carrierSlotIdx: -1,
        waspSlotIdx: -1,
        sapperSlotIdx: -1,
        skitterSlotIdx: -1,
        vanguardSlotIdx: -1,
        mantaSlotIdx: -1,
        leviathanSlotIdx: -1,
        goliathSlotIdx: -1,
        carrierStage: 'approach',
        carrierPayloadType: 'skitter',
        carrierDropCount: 0,
        dropTargetX: 0,
        dropTargetZ: 0,
        carrierHoldTimer: 0,
        sapperEmpCooldown: 0,
        sapperEmpChargeTimer: 0,
        sapperHoverPhase: 0,
        vanguardWeaponTimers: {
          bulletCooldown: 1.4,
          burstRemaining: 0,
          burstShotTimer: 0,
          mortarCooldown: 3.2,
        },
        navalLaneIndex: 0,
        navalLoiterIdx: 0,
        mantaSalvoCooldown: 2.2,
        mantaLoitering: false,
        leviathanLanded: false,
        goliathGunCooldown: 0.4,
        goliathOverdriveCooldown: 7.5,
      });
    }
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      this.projectiles.push({
        active: false,
        kind: 'plasma',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        targetEnemyIdx: -1,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
        damage: 0,
        splashRadius: 0,
        applyEmp: false,
        life: 0,
        maxLife: 1,
      });
    }
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1,
        size: 1,
        color: new THREE.Color(0x00f0ff),
        isHot: false,
      });
    }

    // Apply default Tactical Night lighting & initial camera framing
    this.applyOpticalVisuals();
    this.updateCameraTransform(0.016);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents();
    this.pushHud(true);

    this.lastTimestamp = performance.now();
    this.tick();
  }

  private initApproachArrows(): void {
    const chevronShape = new THREE.Shape();
    chevronShape.moveTo(0, 8.2);
    chevronShape.lineTo(7.4, -2.2);
    chevronShape.lineTo(4.4, -5.0);
    chevronShape.lineTo(0, 1.5);
    chevronShape.lineTo(-4.4, -5.0);
    chevronShape.lineTo(-7.4, -2.2);
    chevronShape.closePath();

    const arrowGeo = new THREE.ShapeGeometry(chevronShape);
    arrowGeo.rotateX(-Math.PI / 2);

    for (const corridor of APPROACH_CORRIDORS) {
      for (let i = 0; i < 6; i++) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0xff2a4b,
          transparent: true,
          opacity: 0.88,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(arrowGeo, mat);
        mesh.position.y = 1.8;
        this.approachArrowGroup.add(mesh);
        this.approachArrows.push({
          corridorIndex: corridor.id,
          mesh,
          phaseOffset: i / 6,
        });
      }
    }
    this.approachArrowGroup.visible = false;
  }

  // ==================== PUBLIC CONTROLS (CALLED BY REACT HUD) ====================

  public setMissionLocation(loc: MissionLocation): void {
    const coordsChanged =
      Math.abs(loc.lat - this.location.lat) > 0.0001 ||
      Math.abs(loc.lng - this.location.lng) > 0.0001 ||
      loc.cityId !== this.location.cityId;
    this.location = { ...loc };

    if (loc.isCustom) {
      this.parisWorld.setPhotogrammetryActive(true);
      if (coordsChanged) {
        const customName = loc.cityName ?? loc.radarTag ?? 'Secteur Personnalisé';
        this.attributions = `© Google Maps Photorealistic 3D Tiles — ${customName}`;
      }
    } else {
      this.parisWorld.setCityPreset(loc.cityId ?? 'paris');
      if (coordsChanged) {
        this.parisWorld.setPhotogrammetryActive(false);
        const cityLabel = loc.cityName ?? 'Paris';
        const monumentLabel = loc.monumentName ?? 'Tour Eiffel & Champ-de-Mars';
        this.attributions = `© Google Maps Photorealistic 3D Tiles — ${cityLabel}, ${monumentLabel}`;
      }
    }

    if (coordsChanged) {
      this.tilesLoaded = false;
      this.streetCorridorsBaked = false;
      this.activeCorridors = loc.isCustom
        ? APPROACH_CORRIDORS
        : getCityGroundCorridors(loc.cityId);
      this.tilesManager.setLocation(loc.lat, loc.lng, loc.altitude);
    }
    this.pushHud(true);
  }

  public startGameAtLocation(loc: MissionLocation): void {
    this.setMissionLocation(loc);
    this.startGame();
  }

  public startGame(): void {
    this.audio.unlock();
    this.clearBattlefield();
    this.currentWaveIdx = 0;
    this.hqHp = HQ_MAX_HP;
    this.energy = STARTING_ENERGY;
    this.kills = 0;
    this.killsScore = 0;
    this.totalRunSeconds = 0;
    this.modifiers = createInitialModifiers();
    this.upgradeChoices = [];
    this.runSummary = null;
    this.defeatDelayTimer = 0;
    this.selectedTurret = null;
    this.missileCooldown = 0;
    this.empCooldown = 0;

    this.resetCameraView(true);

    this.dronePos.set(-45, DRONE_BASE_STATS.altitude, 52);
    this.droneTargetPos.copy(this.dronePos);
    this.keysHeld.clear();
    this.panMouseDown = false;
    this.orbitMouseDown = false;

    this.beginPrepPhase(0);
    this.audio.playWaveAlert();
    this.pushHud(true);
  }

  public resetCameraView(instant = false): void {
    this.camFocusTarget.set(0, 0, 12);
    this.camYawTarget = CAMERA_LIMITS.defaultYaw;
    this.camPitchTarget = CAMERA_LIMITS.defaultPitch;
    this.camDistanceTarget = CAMERA_LIMITS.defaultDistance;
    this.camAutoZoomOffset = 0;
    this.camSpringVelX = 0;
    this.camSpringVelZ = 0;
    if (instant) {
      this.camFocus.copy(this.camFocusTarget);
      this.camYaw = this.camYawTarget;
      this.camPitch = this.camPitchTarget;
      this.camDistance = this.camDistanceTarget;
    }
    this.pushHud(true);
  }

  public setCameraMode(mode: CameraMode, silent = false): void {
    if (this.cameraMode === mode) return;
    this.cameraMode = mode;
    this.camSpringVelX = 0;
    this.camSpringVelZ = 0;
    if (mode === 'free-rts') {
      this.camFocusTarget.copy(this.camFocus);
      this.camDistanceTarget = this.camDistance;
      this.camPitchTarget = this.camPitch;
      this.camYawTarget = this.camYaw;
    } else {
      this.camAutoZoomOffset = 0;
    }
    if (!silent && (this.phase === 'prep' || this.phase === 'wave')) {
      const label =
        mode === 'auto-tactical'
          ? 'CAMÉRA AUTO · POURSUITE DYNAMIQUE (Suivi drone prédictif)'
          : mode === 'auto-cinematic'
            ? 'CAMÉRA AUTO · CINÉMATIQUE DRONE (Plan 3/4 immersif)'
            : 'CAMÉRA TACTIQUE LIBRE (ZQSD / Glisser · [V] pour suivi auto)';
      this.radioBanner = label;
      this.radioTimer = 3.8;
    }
    this.pushHud(true);
  }

  public cycleCameraMode(): void {
    this.audio.unlock();
    this.setCameraMode(nextCameraMode(this.cameraMode));
  }

  public setCameraFollowSpeed(speed: number): void {
    const next = clamp(
      Math.round(speed * 20) / 20,
      CAMERA_FOLLOW_SPEED_RANGE.min,
      CAMERA_FOLLOW_SPEED_RANGE.max
    );
    if (Math.abs(this.cameraFollowSpeed - next) < 1e-4) return;
    this.cameraFollowSpeed = next;
    try {
      window.localStorage.setItem(CAMERA_SPEED_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
    this.pushHud(true);
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    if (this.graphicsQuality === quality) return;
    this.graphicsQuality = quality;
    const maxDpr = quality === 'ultra' ? 2 : 1.25;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && quality === 'ultra';
    this.parisWorld.setGraphicsQuality(quality);
    this.tilesManager.setGraphicsQuality(quality);
    if (this.postFx) {
      this.postFx.bloomEffect.intensity =
        quality === 'ultra'
          ? this.opticalMode === 'day'
            ? 0.65
            : 1.35
          : this.opticalMode === 'day'
            ? 0.35
            : 0.72;
    }
    this.pushHud(true);
  }

  public setModalPaused(paused: boolean): void {
    if (paused) {
      if (this.phase === 'prep' || this.phase === 'wave') {
        this.modalPausedFrom = this.phase;
        this.phaseBeforePause = this.phase;
        this.phase = 'paused';
        this.keysHeld.clear();
        this.panMouseDown = false;
        this.orbitMouseDown = false;
        this.pushHud(true);
      }
    } else if (this.modalPausedFrom !== null) {
      if (this.phase === 'paused') {
        this.phase = this.modalPausedFrom;
        this.lastTimestamp = performance.now();
        this.pushHud(true);
      }
      this.modalPausedFrom = null;
    }
  }

  public zoomByStep(direction: 'in' | 'out'): void {
    if (this.phase !== 'prep' && this.phase !== 'wave') return;
    const delta = direction === 'in' ? -155 : 155;
    if (this.cameraMode !== 'free-rts') {
      this.camAutoZoomOffset = clamp(
        this.camAutoZoomOffset + (direction === 'in' ? -30 : 30),
        -75,
        115
      );
      this.pushHud(true);
      return;
    }
    this.camDistanceTarget = applyLogarithmicZoom(this.camDistanceTarget, delta);
    this.camPitchTarget = blendPitchOnZoom(
      this.camPitchTarget,
      this.camDistanceTarget,
      0.24
    );
    this.pushHud(true);
  }

  public orbitByDegrees(deltaDeg: number): void {
    if (this.phase !== 'prep' && this.phase !== 'wave') return;
    this.camYawTarget += (deltaDeg * Math.PI) / 180;
    this.pushHud(true);
  }

  public panCameraToWorld(x: number, z: number): void {
    if (this.phase !== 'prep' && this.phase !== 'wave') return;
    if (this.cameraMode !== 'free-rts') {
      this.setCameraMode('free-rts', true);
    }
    const clamped = clampFocusToArena(x, z);
    this.camFocusTarget.set(clamped.x, 0, clamped.z);
    this.pushHud(true);
  }

  public skipPrepNow(): void {
    if (this.phase !== 'prep') return;
    this.beginWavePhase();
  }

  public selectTurret(type: TurretType | null): void {
    if (this.phase !== 'prep' && this.phase !== 'wave') return;
    this.audio.unlock();
    this.selectedTurret = this.selectedTurret === type ? null : type;
    this.pushHud(true);
  }

  public triggerMissileBarrage(): void {
    if (this.phase !== 'prep' && this.phase !== 'wave') return;
    if (this.missileCooldown > 0) return;
    this.audio.unlock();

    this.missileCooldown = DRONE_BASE_STATS.missileCooldown;
    this.audio.playMissileBarrage();
    this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.35);

    const activeIndices: Array<{ idx: number; distSq: number }> = [];
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.dying) continue;
      const dx = e.x - this.dronePos.x;
      const dz = e.z - this.dronePos.z;
      activeIndices.push({ idx: i, distSq: dx * dx + dz * dz });
    }
    activeIndices.sort((a, b) => a.distSq - b.distSq);

    const count = this.modifiers.missileCount;
    const missileDmg = Math.round(
      DRONE_BASE_STATS.missileDamage * this.modifiers.missileDamageMult
    );
    for (let m = 0; m < count; m++) {
      const targetIdx =
        activeIndices.length > 0
          ? activeIndices[m % activeIndices.length].idx
          : -1;
      const spreadAngle = (m / Math.max(1, count - 1) - 0.5) * 1.4;
      const fx = Math.sin(this.droneYaw + spreadAngle);
      const fz = Math.cos(this.droneYaw + spreadAngle);

      const fallbackX = this.dronePos.x + (Math.random() - 0.5) * 34;
      const fallbackZ = this.dronePos.z + (Math.random() - 0.5) * 34;

      this.spawnProjectile({
        kind: 'missile',
        x: this.dronePos.x + fx * 3.5,
        y: this.dronePos.y - 1.5,
        z: this.dronePos.z + fz * 3.5,
        vx: fx * 42 + (Math.random() - 0.5) * 12,
        vy: 24 + Math.random() * 14,
        vz: fz * 42 + (Math.random() - 0.5) * 12,
        targetEnemyIdx: targetIdx,
        targetX: targetIdx >= 0 ? this.enemies[targetIdx].x : fallbackX,
        targetY: targetIdx >= 0 ? this.enemies[targetIdx].y + 4 : 1,
        targetZ: targetIdx >= 0 ? this.enemies[targetIdx].z : fallbackZ,
        damage: missileDmg,
        splashRadius: DRONE_BASE_STATS.missileSplashRadius,
        applyEmp: false,
        maxLife: 2.6,
      });
    }

    // Epic Roguelite upgrade: Orbital Railgun Strike beams down from low orbit!
    if (this.modifiers.orbitalRailgun && activeIndices.length > 0) {
      const strikeCount = Math.min(3, activeIndices.length);
      for (let s = 0; s < strikeCount; s++) {
        const idx = activeIndices[s].idx;
        const target = this.enemies[idx];
        if (!target || !target.active || target.dying) continue;
        this.spawnBeamStreak(
          target.x,
          285,
          target.z,
          target.x,
          target.y + 2,
          target.z,
          0.38
        );
        this.spawnShockwave(target.x, 2.2, target.z, 26, 0.55, false);
        this.spawnParticleBurst(target.x, target.y + 4, target.z, 18, 0xffd24c, 34, true);
        this.damageEnemy(idx, 120);
      }
      this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.25);
    }

    this.pushHud(true);
  }

  public triggerEmpPulse(): void {
    if (this.phase !== 'prep' && this.phase !== 'wave') return;
    if (this.empCooldown > 0) return;
    this.audio.unlock();

    this.empCooldown = DRONE_BASE_STATS.empCooldown;
    this.audio.playEmpPulse();
    this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.45);
    this.hitstopTimer = Math.max(this.hitstopTimer, 0.045);

    const cx = this.dronePos.x;
    const cz = this.dronePos.z;
    const r = DRONE_BASE_STATS.empRadius;
    const rSq = r * r;

    this.spawnShockwave(cx, 2.2, cz, r, 0.72, true);
    this.spawnParticleBurst(cx, 5, cz, 28, 0x00f0ff, 44, false);

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.dying) continue;
      const dx = e.x - cx;
      const dz = e.z - cz;
      if (dx * dx + dz * dz <= rSq) {
        e.empTimer = Math.max(e.empTimer, DRONE_BASE_STATS.empDuration);
        this.damageEnemy(i, DRONE_BASE_STATS.empDamage);
      }
    }

    this.pushHud(true);
  }

  public cycleOpticalMode(): void {
    this.audio.unlock();
    this.opticalMode = nextOpticalMode(this.opticalMode);
    this.audio.playOpticalSwitch();
    this.applyOpticalVisuals();
    this.pushHud(true);
  }

  public chooseUpgrade(upgradeId: UpgradeId): void {
    if (this.phase !== 'upgrade') return;
    this.audio.unlock();
    const result = applyRogueliteUpgrade(
      upgradeId,
      this.modifiers,
      this.energy,
      this.hqHp,
      HQ_MAX_HP
    );
    this.modifiers = result.modifiers;
    this.energy = result.energy;
    this.hqHp = result.hqHp;
    if (upgradeId === 'turret-overclock') {
      for (const t of this.turrets) {
        const spec = TURRET_SPECS[t.type];
        const newMax = Math.round(spec.maxHp * this.modifiers.turretHpMult);
        t.hp = Math.min(newMax, t.hp + Math.round(newMax * 0.4));
        t.maxHp = newMax;
      }
    }
    this.upgradeChoices = [];
    this.audio.playTurretDeploy();

    this.currentWaveIdx += 1;
    this.beginPrepPhase(this.currentWaveIdx);
    this.pushHud(true);
  }

  public togglePause(): void {
    if (this.phase === 'prep' || this.phase === 'wave') {
      this.phaseBeforePause = this.phase;
      this.phase = 'paused';
      this.keysHeld.clear();
      this.panMouseDown = false;
      this.orbitMouseDown = false;
      this.pushHud(true);
    } else if (this.phase === 'paused') {
      this.phase = this.phaseBeforePause;
      this.lastTimestamp = performance.now();
      this.pushHud(true);
    }
  }

  public returnToTitle(): void {
    this.clearBattlefield();
    this.phase = 'title';
    this.selectedTurret = null;
    this.runSummary = null;
    this.keysHeld.clear();
    this.pushHud(true);
  }

  public toggleMute(): void {
    this.audio.toggleMute();
    this.pushHud(true);
  }

  // ==================== WAVE & OPTICAL MODE MANAGEMENT ====================

  private beginPrepPhase(waveIdx: number): void {
    const waveDef = WAVES[waveIdx];
    this.phase = 'prep';
    this.prepTimer = waveDef.prepDuration;
    this.waveElapsed = 0;
    this.radioBanner = `PRÉPARATION NIVEAU ${waveDef.waveNumber}/${TOTAL_WAVES} — Déployez vos tourelles sur les toits et carrefours.`;
    this.radioTimer = 6;
    this.approachArrowGroup.visible = true;
  }

  private beginWavePhase(): void {
    const waveDef = WAVES[this.currentWaveIdx];
    this.phase = 'wave';
    this.waveElapsed = 0;
    this.approachArrowGroup.visible = false;
    this.radioBanner = this.location.isCustom
      ? `NIVEAU ${waveDef.waveNumber}/${TOTAL_WAVES} — Forces OBSIDIAN détectées dans votre quartier. Protégez le Relais !`
      : waveDef.radioMessage;
    this.radioTimer = 6.5;
    this.audio.playWaveAlert();

    const isIslandDropSector =
      !this.location.isCustom && requiresCarrierLandDrop(this.location.cityId);

    this.scheduledSpawns = [];
    if (isIslandDropSector) {
      // On island sectors surrounded by water (e.g., New York Liberty Island),
      // ground units NEVER swim across the bay: Carrier VTOL dropships ferry Skitters,
      // Sappers, and Vanguards directly onto verified dry land on the island!
      let extraSkitterCarrierTime = 6.5;
      let extraSkitterCount = 0;
      for (const batch of waveDef.batches) {
        if (
          batch.enemyType === 'carrier' ||
          batch.enemyType === 'wasp' ||
          batch.enemyType === 'manta' ||
          batch.enemyType === 'leviathan' ||
          batch.enemyType === 'goliath'
        ) {
          for (let i = 0; i < batch.count; i++) {
            this.scheduledSpawns.push({
              time: batch.startDelay + i * batch.interval,
              enemyType: batch.enemyType,
              corridorIndex: batch.corridorIndex,
              spawned: false,
              carrierPayload: 'skitter',
            });
          }
        } else if (batch.enemyType === 'vanguard') {
          this.scheduledSpawns.push({
            time: Math.max(2.5, batch.startDelay + 2.0),
            enemyType: 'carrier',
            corridorIndex: batch.corridorIndex,
            spawned: false,
            carrierPayload: 'vanguard',
          });
        } else if (batch.enemyType === 'sapper') {
          this.scheduledSpawns.push({
            time: Math.max(3.5, batch.startDelay + 1.5),
            enemyType: 'carrier',
            corridorIndex: batch.corridorIndex,
            spawned: false,
            carrierPayload: 'sapper',
          });
        } else {
          // Batch loose Skitter waves into additional Carrier VTOL drops
          extraSkitterCount += batch.count;
          if (extraSkitterCount >= 14) {
            this.scheduledSpawns.push({
              time: extraSkitterCarrierTime,
              enemyType: 'carrier',
              corridorIndex: batch.corridorIndex,
              spawned: false,
              carrierPayload: 'skitter',
            });
            extraSkitterCarrierTime += 7.5;
            extraSkitterCount -= 14;
          }
        }
      }
      this.radioBanner = `VAGUE ${waveDef.waveNumber}/${TOTAL_WAVES} — Assaut amphibie sur l'île : hydroptères MANTA dans la baie et largages CARRIER sur la terre ferme !`;
    } else {
      for (const batch of waveDef.batches) {
        for (let i = 0; i < batch.count; i++) {
          this.scheduledSpawns.push({
            time: batch.startDelay + i * batch.interval,
            enemyType: batch.enemyType,
            corridorIndex: batch.corridorIndex,
            spawned: false,
            carrierPayload: 'skitter',
          });
        }
      }
    }
    this.pushHud(true);
  }

  private clearBattlefield(): void {
    for (const e of this.enemies) {
      e.active = false;
      e.dying = false;
      e.carrierSlotIdx = -1;
      e.waspSlotIdx = -1;
      e.sapperSlotIdx = -1;
      e.skitterSlotIdx = -1;
      e.vanguardSlotIdx = -1;
      e.mantaSlotIdx = -1;
      e.leviathanSlotIdx = -1;
      e.goliathSlotIdx = -1;
      e.leviathanLanded = false;
    }
    for (const c of this.carrierPool) {
      c.group.visible = false;
      c.skitterWorldGroup.visible = false;
      c.clearDroppedSkitters();
    }
    for (const w of this.waspPool) {
      w.group.visible = false;
      w.fxWorldGroup.visible = false;
      w.resetTrails();
    }
    for (const s of this.sapperPool) {
      s.group.visible = false;
      s.fxWorldGroup.visible = false;
    }
    for (const sk of this.skitterPool) {
      sk.group.visible = false;
    }
    for (const vg of this.vanguardPool) {
      vg.group.visible = false;
    }
    for (const mm of this.mantaPool) {
      mm.group.visible = false;
      mm.fxWorldGroup.visible = false;
      mm.resetWake();
    }
    for (const lv of this.leviathanPool) {
      lv.group.visible = false;
      lv.fxWorldGroup.visible = false;
      lv.setShieldOverdrive(false);
      lv.resetWake();
    }
    for (const g of this.goliathPool) {
      g.group.visible = false;
      g.fxWorldGroup.visible = false;
      g.resetWorldVfx();
    }
    this.hdModels.hideAllEnemies();
    for (const p of this.projectiles) p.active = false;
    for (const pt of this.particles) pt.active = false;
    for (const sw of this.shockwaves) {
      sw.active = false;
      sw.mesh.visible = false;
    }
    for (const b of this.beams) {
      b.active = false;
      b.mesh.visible = false;
    }
    for (const t of this.turrets) {
      this.turretGroup.remove(t.visual.group);
    }
    this.turrets.length = 0;
    this.scheduledSpawns = [];
    this.skitterArmorMesh.count = 0;
    this.skitterCoreMesh.count = 0;
    this.skitterWeakMesh.count = 0;
    this.vanguardArmorMesh.count = 0;
    this.vanguardCoreMesh.count = 0;
    this.vanguardWeakMesh.count = 0;
    this.waspArmorMesh.count = 0;
    this.waspCoreMesh.count = 0;
    this.waspWeakMesh.count = 0;
    this.projectileMesh.count = 0;
    this.particleMesh.count = 0;
    this.approachArrowGroup.visible = false;
  }

  private applyOpticalVisuals(): void {
    this.opticalUniforms.uOpticalMode.value = opticalModeToNumber(
      this.opticalMode
    );
    this.scene.environment = this.envTextures[this.opticalMode];
    this.postFx?.setOpticalProfile(this.opticalMode);
    const isFlir = this.opticalMode === 'flir';
    this.droneVisuals.setFlirMode(isFlir);
    for (const c of this.carrierPool) {
      c.setFlirMode(isFlir);
    }
    for (const w of this.waspPool) {
      w.setFlirMode(isFlir);
    }
    for (const s of this.sapperPool) {
      s.setFlirMode(isFlir);
    }
    for (const sk of this.skitterPool) {
      sk.setFlirMode(isFlir);
    }
    for (const vg of this.vanguardPool) {
      vg.setFlirMode(isFlir);
    }
    for (const mm of this.mantaPool) {
      mm.setFlirMode(isFlir);
    }
    for (const lv of this.leviathanPool) {
      lv.setFlirMode(isFlir);
    }
    for (const g of this.goliathPool) {
      g.setFlirMode(isFlir);
    }
    this.hdModels.setFlirMode(isFlir);
    for (const mat of this.enemyWeakMaterials) {
      mat.color.setHex(isFlir ? 0xffffff : 0xffd24c);
    }

    // Update sculpted OBSIDIAN armor materials: dark metallic steel in Night/Day,
    // incandescent molten orange-white in FLIR Thermal matching reference art!
    for (const mat of this.enemyArmorMaterials) {
      if (isFlir) {
        mat.emissive.setHex(0xff9226);
        mat.emissiveIntensity = 1.65;
        mat.roughness = 0.25;
        mat.metalness = 0.2;
      } else {
        mat.emissive.setHex(0x280610);
        mat.emissiveIntensity = 0.42;
        mat.roughness = 0.34;
        mat.metalness = 0.84;
      }
    }

    const bg = this.scene.background instanceof THREE.Color
      ? this.scene.background
      : (this.scene.background = new THREE.Color(0x060a13));

    if (this.opticalMode === 'night') {
      bg.setHex(0x060a13);
      this.fog.color.setHex(0x060a13);
      this.fog.density = 0.00072;
      this.keyLight.color.setHex(0x9ec6ff);
      this.keyLight.intensity = 1.55;
      this.rimLight.color.setHex(0x4cc9ff);
      this.rimLight.intensity = 0.95;
      this.hemiLight.color.setHex(0x3f6aa4);
      this.hemiLight.groundColor.setHex(0x080f1c);
      this.hemiLight.intensity = 1.05;
      this.hqLight.color.setHex(0x00f0ff);
      this.hqLight.intensity = 2800;
      this.renderer.toneMappingExposure = 1.15;
    } else if (this.opticalMode === 'flir') {
      bg.setHex(0x0b0e13);
      this.fog.color.setHex(0x0b0e13);
      this.fog.density = 0.00082;
      this.keyLight.color.setHex(0xd4dce6);
      this.keyLight.intensity = 1.15;
      this.rimLight.color.setHex(0xffb866);
      this.rimLight.intensity = 0.85;
      this.hemiLight.color.setHex(0x6d7785);
      this.hemiLight.groundColor.setHex(0x14181e);
      this.hemiLight.intensity = 1.0;
      this.hqLight.color.setHex(0xffb44c);
      this.hqLight.intensity = 1800;
      this.renderer.toneMappingExposure = 1.2;
    } else {
      // Natural Photorealistic Daylight
      bg.setHex(0x8bb6df);
      this.fog.color.setHex(0x9fc4e5);
      this.fog.density = 0.00038;
      this.keyLight.color.setHex(0xfff0d2);
      this.keyLight.intensity = 2.2;
      this.rimLight.color.setHex(0x7cc8ff);
      this.rimLight.intensity = 0.65;
      this.hemiLight.color.setHex(0xc4e2ff);
      this.hemiLight.groundColor.setHex(0x4e4942);
      this.hemiLight.intensity = 1.25;
      this.hqLight.color.setHex(0x00f0ff);
      this.hqLight.intensity = 1500;
      this.renderer.toneMappingExposure = 1.04;
    }
  }

  // ==================== INPUT, 360° ORBIT, ZOOM-TO-CURSOR & TOUCH ====================

  private getGroundIntersection(
    clientX: number,
    clientY: number,
    out: THREE.Vector3
  ): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    _vec2Scratch.set(nx, ny);
    this.raycaster.setFromCamera(_vec2Scratch, this.camera);
    return this.raycaster.ray.intersectPlane(_groundPlane, out) !== null;
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    const key = e.key.toLowerCase();

    if (this.phase === 'title') {
      if (code === 'Enter' || code === 'Space') {
        e.preventDefault();
        this.startGame();
      }
      return;
    }

    if (this.phase === 'upgrade') {
      if (key === '1' && this.upgradeChoices[0]) {
        this.chooseUpgrade(this.upgradeChoices[0].id);
      } else if (key === '2' && this.upgradeChoices[1]) {
        this.chooseUpgrade(this.upgradeChoices[1].id);
      } else if (key === '3' && this.upgradeChoices[2]) {
        this.chooseUpgrade(this.upgradeChoices[2].id);
      }
      return;
    }

    if (code === 'Escape') {
      if (this.selectedTurret) {
        this.selectedTurret = null;
        this.pushHud(true);
      } else if (
        this.phase === 'prep' ||
        this.phase === 'wave' ||
        this.phase === 'paused'
      ) {
        this.togglePause();
      }
      return;
    }

    if (
      key === 'p' &&
      (this.phase === 'prep' || this.phase === 'wave' || this.phase === 'paused')
    ) {
      this.togglePause();
      return;
    }

    if (key === 'm') {
      this.toggleMute();
      return;
    }

    if (key === 't') {
      this.cycleOpticalMode();
      return;
    }

    if (key === 'v') {
      this.cycleCameraMode();
      return;
    }

    if (this.phase !== 'prep' && this.phase !== 'wave') return;

    if (key === 'r' || code === 'Home') {
      this.resetCameraView(false);
      return;
    }

    if (key === '+' || key === '=' || code === 'NumpadAdd') {
      this.zoomByStep('in');
      return;
    }

    if (key === '-' || code === 'NumpadSubtract') {
      this.zoomByStep('out');
      return;
    }

    if (code === 'Space') {
      e.preventDefault();
      this.triggerMissileBarrage();
      return;
    }

    if (key === '1' || code === 'Digit1') {
      this.triggerEmpPulse();
      return;
    }

    if (key === '2' || code === 'Digit2') {
      this.selectTurret('gatling');
      return;
    }

    if (key === '3' || code === 'Digit3') {
      this.selectTurret('mortar');
      return;
    }

    this.keysHeld.add(code);
    this.keysHeld.add(key);
  };

  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.keysHeld.delete(e.code);
    this.keysHeld.delete(e.key.toLowerCase());
  };

  private readonly onWindowBlur = () => {
    this.keysHeld.clear();
    this.panMouseDown = false;
    this.orbitMouseDown = false;
    this.hasDragAnchor = false;
    this.activeTouches.clear();
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    // Handle multi-touch pinch zoom & 360° twist orbit
    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (
        this.activeTouches.size === 2 &&
        (this.phase === 'prep' || this.phase === 'wave')
      ) {
        const pts = Array.from(this.activeTouches.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const angle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
        if (this.prevPinchDist > 0) {
          const deltaDist = this.prevPinchDist - dist;
          this.camDistanceTarget = applyLogarithmicZoom(
            this.camDistanceTarget,
            deltaDist * 2.2
          );
          this.camPitchTarget = blendPitchOnZoom(
            this.camPitchTarget,
            this.camDistanceTarget,
            0.18
          );
          const dAng = shortestAngleDelta(this.prevPinchAngle, angle);
          this.camYawTarget -= dAng * 1.15;
        }
        this.prevPinchDist = dist;
        this.prevPinchAngle = angle;
        return;
      }
    }

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.pointerActive = true;

    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    if (this.phase !== 'prep' && this.phase !== 'wave') return;

    // 1. Free 360° Orbit + Pitch Tilt (Right-Click, Middle-Click, or Alt + Left-Click)
    if (this.orbitMouseDown) {
      this.camYawTarget -= dx * 0.0068;
      this.camPitchTarget = clamp(
        this.camPitchTarget + dy * 0.0052,
        CAMERA_LIMITS.minPitch,
        CAMERA_LIMITS.maxPitch
      );
      return;
    }

    // 2. 1:1 Ground-Plane Drag Pan (Left-Click drag when not placing a turret)
    if (this.panMouseDown && !this.selectedTurret) {
      if (
        Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) > 5
      ) {
        this.didDragPan = true;
      }
      if (this.didDragPan) {
        if (this.cameraMode !== 'free-rts') {
          this.setCameraMode('free-rts', false);
        }
        if (
          this.hasDragAnchor &&
          this.getGroundIntersection(e.clientX, e.clientY, _vec3C)
        ) {
          const shiftX = this.dragGroundAnchor.x - _vec3C.x;
          const shiftZ = this.dragGroundAnchor.z - _vec3C.z;
          // Limit single-frame jump if cursor hits near horizon
          const stepLen = Math.hypot(shiftX, shiftZ);
          const maxStep = this.camDistance * 0.25;
          const s = stepLen > maxStep ? maxStep / stepLen : 1;
          const clamped = clampFocusToArena(
            this.camFocusTarget.x + shiftX * s,
            this.camFocusTarget.z + shiftZ * s
          );
          this.camFocusTarget.set(clamped.x, 0, clamped.z);
        } else {
          // Horizon fallback proportional pan
          const panScale = this.camDistance * 0.0017;
          const cosY = Math.cos(this.camYaw);
          const sinY = Math.sin(this.camYaw);
          const clamped = clampFocusToArena(
            this.camFocusTarget.x - (dx * cosY + dy * sinY) * panScale,
            this.camFocusTarget.z - (-dx * sinY + dy * cosY) * panScale
          );
          this.camFocusTarget.set(clamped.x, 0, clamped.z);
        }
      }
    }
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    this.audio.unlock();
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.dragStartX = e.clientX;
    this.dragStartY = e.clientY;
    this.didDragPan = false;

    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activeTouches.size === 2) {
        const pts = Array.from(this.activeTouches.values());
        this.prevPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.prevPinchAngle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
        this.panMouseDown = false;
        return;
      }
    }

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.pointerActive = true;
    }

    // Middle-click OR Alt + Left-click -> always 360° orbit
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      this.orbitMouseDown = true;
      return;
    }

    // Right-click -> cancel placement or 360° orbit
    if (e.button === 2) {
      if (this.selectedTurret) {
        this.selectedTurret = null;
        this.pushHud(true);
      } else {
        this.orbitMouseDown = true;
      }
      return;
    }

    if (e.button === 0) {
      if (
        this.selectedTurret &&
        (this.phase === 'prep' || this.phase === 'wave')
      ) {
        this.updatePlacementRaycast(true);
        this.tryDeploySelectedTurret();
      } else {
        this.panMouseDown = true;
        this.hasDragAnchor = this.getGroundIntersection(
          e.clientX,
          e.clientY,
          this.dragGroundAnchor
        );
      }
    }
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      this.activeTouches.delete(e.pointerId);
      if (this.activeTouches.size < 2) {
        this.prevPinchDist = 0;
      }
    }
    if (e.button === 0) {
      this.panMouseDown = false;
      this.hasDragAnchor = false;
      if (e.altKey || this.orbitMouseDown) this.orbitMouseDown = false;
    }
    if (e.button === 1 || e.button === 2) {
      this.orbitMouseDown = false;
    }
  };

  private readonly onWheel = (e: WheelEvent) => {
    if (this.phase !== 'prep' && this.phase !== 'wave') return;
    e.preventDefault();

    // Normalize wheel delta across pixel, line, and page scroll modes (trackpad vs mouse)
    let normalized = e.deltaY;
    if (e.deltaMode === 1) normalized *= 28;
    else if (e.deltaMode === 2) normalized *= 220;

    if (this.cameraMode !== 'free-rts') {
      this.camAutoZoomOffset = clamp(
        this.camAutoZoomOffset + normalized * 0.14,
        -75,
        115
      );
      return;
    }

    const oldDist = this.camDistanceTarget;
    const newDist = applyLogarithmicZoom(oldDist, normalized);
    this.camDistanceTarget = newDist;

    // Gentle smart altitude-to-pitch bend so diving close tilts into cinematic low angle
    this.camPitchTarget = blendPitchOnZoom(this.camPitchTarget, newDist, 0.2);

    // AAA Zoom-to-Cursor: anchor the Parisian block/enemy under the mouse pointer!
    if (this.getGroundIntersection(e.clientX, e.clientY, _vec3C)) {
      const nextFocus = computeZoomToCursorFocus(
        this.camFocusTarget.x,
        this.camFocusTarget.z,
        _vec3C.x,
        _vec3C.z,
        oldDist,
        newDist
      );
      this.camFocusTarget.set(nextFocus.x, 0, nextFocus.z);
    }
  };

  private readonly onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private readonly onVisibilityChange = () => {
    this.tabHidden = document.hidden;
    if (!this.tabHidden) {
      this.lastTimestamp = performance.now();
    }
  };

  private bindEvents(): void {
    const dom = this.renderer.domElement;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    dom.addEventListener('contextmenu', this.onContextMenu);

    this.resizeObserver = new ResizeObserver(() => {
      const w = Math.max(this.container.clientWidth, 1);
      const h = Math.max(this.container.clientHeight, 1);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.postFx?.setSize(w, h);
    });
    this.resizeObserver.observe(this.container);
  }

  // ==================== PLACEMENT & RAYCASTING ====================

  private updatePlacementRaycast(force = false): void {
    if (!this.pointerActive) return;
    const now = this.elapsedSeconds;
    if (!force && now - this.lastRaycastTime < 0.035) return;
    this.lastRaycastTime = now;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // 1. Update drone world cursor target on ground plane (pause tracking while orbiting)
    if (
      !this.orbitMouseDown &&
      this.raycaster.ray.intersectPlane(_groundPlane, _vec3A)
    ) {
      const dist = Math.hypot(_vec3A.x, _vec3A.z);
      if (dist > ARENA_RADIUS - 20) {
        const s = (ARENA_RADIUS - 20) / dist;
        _vec3A.x *= s;
        _vec3A.z *= s;
      }
      this.droneTargetPos.set(_vec3A.x, DRONE_BASE_STATS.altitude, _vec3A.z);
    }

    // 2. If turret placement mode is active, raycast real 3D Tiles or procedural Paris rooftops
    if (!this.selectedTurret) {
      this.hologramGatling.group.visible = false;
      this.hologramMortar.group.visible = false;
      return;
    }

    let hitPoint: THREE.Vector3 | null = null;
    let normalY = 1;

    const tileHit = this.tilesManager.raycastSurface(this.raycaster);
    if (tileHit) {
      hitPoint = tileHit.point;
      normalY = tileHit.normalY;
    } else if (this.parisWorld.cityBlocksGroup.visible) {
      const hits = this.raycaster.intersectObjects(
        this.parisWorld.buildableMeshes,
        false
      );
      if (hits.length > 0) {
        hitPoint = hits[0].point;
        if (hits[0].face) {
          _vec3B
            .copy(hits[0].face.normal)
            .transformDirection(hits[0].object.matrixWorld)
            .normalize();
          normalY = _vec3B.y;
        }
      }
    } else if (this.raycaster.ray.intersectPlane(_groundPlane, _vec3B)) {
      hitPoint = _vec3B.clone();
      normalY = 1;
    }

    if (!hitPoint) {
      this.hoverValid = false;
      this.hologramGatling.group.visible = false;
      this.hologramMortar.group.visible = false;
      return;
    }

    this.hoverPoint.copy(hitPoint);
    this.hoverNormalY = normalY;

    const inWater =
      !this.location.isCustom &&
      isPointInWater(hitPoint.x, hitPoint.z, this.location.cityId);

    const validation = validateTurretPlacement({
      x: hitPoint.x,
      z: hitPoint.z,
      normalY,
      turretType: this.selectedTurret,
      energy: this.energy,
      existingTurrets: this.turrets,
      inWater,
    });
    this.hoverValid = validation.valid;

    const activeHolo =
      this.selectedTurret === 'gatling'
        ? this.hologramGatling
        : this.hologramMortar;
    const otherHolo =
      this.selectedTurret === 'gatling'
        ? this.hologramMortar
        : this.hologramGatling;

    otherHolo.group.visible = false;
    activeHolo.group.visible = true;
    activeHolo.group.position.copy(hitPoint);

    const tintHex = validation.valid ? 0x00f0ff : 0xff2a4b;
    activeHolo.group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const mat = child.material as THREE.MeshBasicMaterial;
        if (mat && mat.color) {
          mat.color.setHex(tintHex);
        }
      }
    });
  }

  private tryDeploySelectedTurret(): void {
    if (!this.selectedTurret || !this.hoverValid) return;
    const spec = TURRET_SPECS[this.selectedTurret];
    if (this.energy < spec.cost) return;

    this.energy -= spec.cost;
    const visual =
      this.hdModels.createTurretVisual(this.selectedTurret, spec.range) ??
      createTurretModel(this.selectedTurret, spec.range, false);
    visual.group.position.copy(this.hoverPoint);
    visual.group.scale.setScalar(0.15);
    this.turretGroup.add(visual.group);

    const boostedHp = Math.round(spec.maxHp * this.modifiers.turretHpMult);
    this.turrets.push({
      type: this.selectedTurret,
      x: this.hoverPoint.x,
      y: this.hoverPoint.y,
      z: this.hoverPoint.z,
      hp: boostedHp,
      maxHp: boostedHp,
      cooldown: 0.25,
      spinSpeed: 0,
      deployAnim: 0,
      empDisabledTimer: 0,
      visual,
    });

    this.audio.playTurretDeploy();
    // Signature cyan holographic deployment shockwave ring + burst
    this.spawnShockwave(
      this.hoverPoint.x,
      this.hoverPoint.y + 1.4,
      this.hoverPoint.z,
      spec.range * 0.48,
      0.55,
      true
    );
    this.spawnParticleBurst(
      this.hoverPoint.x,
      this.hoverPoint.y + 3,
      this.hoverPoint.z,
      24,
      this.selectedTurret === 'gatling' ? 0x00f0ff : 0xffb800,
      28,
      false
    );

    if (this.energy < spec.cost) {
      this.selectedTurret = null;
      this.hologramGatling.group.visible = false;
      this.hologramMortar.group.visible = false;
    }
    this.pushHud(true);
  }

  // ==================== SIMULATION & AAA 360° CAMERA TICK ====================

  private updateCameraTransform(dt: number): void {
    if (this.phase === 'title') {
      this.titleOrbitAngle += dt * 0.14;
      const radius = 215;
      const alt = 158 + Math.sin(this.elapsedSeconds * 0.35) * 10;
      this.camera.position.set(
        Math.cos(this.titleOrbitAngle) * radius,
        alt,
        Math.sin(this.titleOrbitAngle) * radius
      );
      this.camera.lookAt(0, 28, 0);
      return;
    }

    // Keyboard pan (WASD / ZQSD / Arrows) + Keyboard orbit ([E]/[X] or Shift+Arrows)
    let moveForward = 0;
    let moveRight = 0;
    if (
      this.keysHeld.has('KeyW') ||
      this.keysHeld.has('z') ||
      this.keysHeld.has('w') ||
      this.keysHeld.has('ArrowUp')
    ) {
      moveForward += 1;
    }
    if (
      this.keysHeld.has('KeyS') ||
      this.keysHeld.has('s') ||
      this.keysHeld.has('ArrowDown')
    ) {
      moveForward -= 1;
    }
    if (
      this.keysHeld.has('KeyD') ||
      this.keysHeld.has('d') ||
      this.keysHeld.has('ArrowRight')
    ) {
      moveRight += 1;
    }
    if (
      this.keysHeld.has('KeyA') ||
      this.keysHeld.has('q') ||
      this.keysHeld.has('a') ||
      this.keysHeld.has('ArrowLeft')
    ) {
      moveRight -= 1;
    }

    // Smooth keyboard 360° orbit with E (clockwise) / C (counter-clockwise)
    if (this.keysHeld.has('KeyE') || this.keysHeld.has('e')) {
      this.camYawTarget -= 1.65 * dt;
    }
    if (this.keysHeld.has('KeyC') || this.keysHeld.has('c')) {
      this.camYawTarget += 1.65 * dt;
    }

    if (moveForward !== 0 || moveRight !== 0) {
      if (this.cameraMode !== 'free-rts') {
        this.setCameraMode('free-rts', false);
      }
      const pan = computeCameraRelativePan(
        this.camYaw,
        moveForward,
        moveRight,
        this.camDistance,
        dt
      );
      const clamped = clampFocusToArena(
        this.camFocusTarget.x + pan.dx,
        this.camFocusTarget.z + pan.dz
      );
      this.camFocusTarget.set(clamped.x, 0, clamped.z);
    }

    const camDamping = computeAutoCameraDamping(
      this.cameraMode,
      this.cameraFollowSpeed
    );
    const rotDamp =
      this.cameraMode === 'free-rts'
        ? 1 - Math.exp(-10.0 * dt)
        : 1 - Math.exp(-camDamping.rotRate * dt);
    const zoomDamp =
      this.cameraMode === 'free-rts'
        ? 1 - Math.exp(-8.5 * dt)
        : 1 - Math.exp(-camDamping.zoomRate * dt);

    let targetFov = computeDynamicFov(this.camDistance);

    if (this.cameraMode !== 'free-rts') {
      let bossEntity: EnemyInstance | null = null;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (e.active && !e.dying && e.type === 'goliath') {
          bossEntity = e;
          break;
        }
      }
      const autoTarget = computeAutoFollowCameraTarget({
        mode: this.cameraMode,
        droneX: this.dronePos.x,
        droneZ: this.dronePos.z,
        droneVx: this.droneVel.x,
        droneVz: this.droneVel.z,
        droneYaw: this.droneYaw,
        cursorX: this.droneTargetPos.x,
        cursorZ: this.droneTargetPos.z,
        currentYaw: this.camYawTarget,
        userZoomOffset: this.camAutoZoomOffset,
        placingTurret: this.selectedTurret !== null,
        bossPos: bossEntity ? { x: bossEntity.x, z: bossEntity.z } : null,
      });

      this.camFocusTarget.set(autoTarget.focusX, 0, autoTarget.focusZ);
      this.camDistanceTarget = autoTarget.targetDistance;
      this.camPitchTarget = autoTarget.targetPitch;
      if (autoTarget.targetYaw !== null && !this.orbitMouseDown) {
        const yawDelta = shortestAngleDelta(
          this.camYawTarget,
          autoTarget.targetYaw
        );
        this.camYawTarget +=
          yawDelta * (1 - Math.exp(-camDamping.yawAlignRate * dt));
      }
      targetFov = autoTarget.targetFov;

      // Exact critically damped spring-damper scaled by user cameraFollowSpeed (default = Moyen)
      const sx = stepCriticallyDampedSpring(
        this.camFocus.x,
        this.camSpringVelX,
        this.camFocusTarget.x,
        camDamping.springHalfLife,
        dt
      );
      const sz = stepCriticallyDampedSpring(
        this.camFocus.z,
        this.camSpringVelZ,
        this.camFocusTarget.z,
        camDamping.springHalfLife,
        dt
      );
      this.camFocus.set(sx.value, 0, sz.value);
      this.camSpringVelX = sx.velocity;
      this.camSpringVelZ = sz.velocity;
    } else {
      const posDamp = 1 - Math.exp(-10.5 * dt);
      this.camFocus.lerp(this.camFocusTarget, posDamp);
    }

    this.camYaw += (this.camYawTarget - this.camYaw) * rotDamp;
    this.camPitch += (this.camPitchTarget - this.camPitch) * rotDamp;
    this.camDistance += (this.camDistanceTarget - this.camDistance) * zoomDamp;

    // Dynamic subtle FOV breathing (telephoto close-up -> wide strategic overview / speed boost)
    if (Math.abs(this.camera.fov - targetFov) > 0.04) {
      this.camera.fov += (targetFov - this.camera.fov) * zoomDamp;
      this.camera.updateProjectionMatrix();
    }

    const eye = sphericalToEyePosition({
      focusX: this.camFocus.x,
      focusY: 4,
      focusZ: this.camFocus.z,
      yaw: this.camYaw,
      pitch: this.camPitch,
      distance: this.camDistance,
    });
    this.camAltitude = eye.altitude;

    // Decaying trauma^2 camera shake
    let shakeX = 0;
    let shakeY = 0;
    if (this.cameraTrauma > 0) {
      this.cameraTrauma = Math.max(0, this.cameraTrauma - dt * 1.9);
      const shakeMag = this.cameraTrauma * this.cameraTrauma * 5.2;
      shakeX = (Math.random() * 2 - 1) * shakeMag;
      shakeY = (Math.random() * 2 - 1) * shakeMag;
    }

    this.camera.position.set(eye.x + shakeX, Math.max(22, eye.y + shakeY), eye.z);
    this.camera.lookAt(this.camFocus.x, 5, this.camFocus.z);
  }

  private updateApproachArrows(): void {
    if (this.phase !== 'prep') {
      this.approachArrowGroup.visible = false;
      return;
    }
    const waveDef = WAVES[this.currentWaveIdx];
    const activeCorridors = waveDef.activeCorridors;
    this.approachArrowGroup.visible = true;

    for (const arrow of this.approachArrows) {
      const visible = activeCorridors.includes(arrow.corridorIndex);
      arrow.mesh.visible = visible;
      if (!visible) continue;

      const corridor =
        this.activeCorridors[arrow.corridorIndex] ??
        APPROACH_CORRIDORS[arrow.corridorIndex];
      const pts = corridor.waypoints;
      const tTotal = (this.elapsedSeconds * 0.3 + arrow.phaseOffset) % 1;
      const segFloat = tTotal * (pts.length - 1);
      const segIdx = Math.min(pts.length - 2, Math.floor(segFloat));
      const localT = segFloat - segIdx;
      const a = pts[segIdx];
      const b = pts[segIdx + 1];

      const x = a.x + (b.x - a.x) * localT;
      const z = a.z + (b.z - a.z) * localT;
      arrow.mesh.position.set(x, 2.0, z);
      arrow.mesh.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);

      const mat = arrow.mesh.material as THREE.MeshBasicMaterial;
      const pulse =
        0.55 + 0.45 * Math.sin(this.elapsedSeconds * 6.5 + arrow.phaseOffset * 12);
      mat.opacity = pulse * (1 - tTotal * 0.2);
      mat.color.setHex(this.opticalMode === 'flir' ? 0xffaa33 : 0xff2a4b);
    }
  }

  private updateDrone(dt: number): void {
    const camDamping = computeAutoCameraDamping(
      this.cameraMode,
      this.cameraFollowSpeed
    );
    const trackRate =
      this.phase === 'title' ? 3.5 : camDamping.droneTrackRate;
    const damp = 1 - Math.exp(-trackRate * dt);
    const prevX = this.dronePos.x;
    const prevZ = this.dronePos.z;

    if (this.phase === 'title') {
      const ang = this.elapsedSeconds * 0.45;
      this.droneTargetPos.set(
        Math.cos(ang) * 76,
        DRONE_BASE_STATS.altitude + Math.sin(this.elapsedSeconds * 1.4) * 3,
        Math.sin(ang) * 76
      );
    }

    this.dronePos.x += (this.droneTargetPos.x - this.dronePos.x) * damp;
    this.dronePos.z += (this.droneTargetPos.z - this.dronePos.z) * damp;
    this.dronePos.y =
      DRONE_BASE_STATS.altitude + Math.sin(this.elapsedSeconds * 2.6) * 1.4;

    this.droneVel.set(
      (this.dronePos.x - prevX) / Math.max(dt, 0.001),
      0,
      (this.dronePos.z - prevZ) / Math.max(dt, 0.001)
    );

    let nearestIdx = -1;
    let nearestDistSq = DRONE_BASE_STATS.range * DRONE_BASE_STATS.range;
    if (this.phase === 'wave') {
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (!e.active || e.dying) continue;
        const dx = e.x - this.dronePos.x;
        const dz = e.z - this.dronePos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < nearestDistSq) {
          nearestDistSq = dSq;
          nearestIdx = i;
        }
      }
    }

    let desiredYaw = this.droneYaw;
    if (nearestIdx >= 0) {
      const target = this.enemies[nearestIdx];
      desiredYaw = Math.atan2(
        this.dronePos.x - target.x,
        this.dronePos.z - target.z
      );
    } else if (this.droneVel.lengthSq() > 4) {
      desiredYaw = Math.atan2(-this.droneVel.x, -this.droneVel.z);
    }

    const deltaYaw = shortestAngleDelta(this.droneYaw, desiredYaw);
    this.droneYaw += deltaYaw * (1 - Math.exp(-9 * dt));

    const speedNorm = Math.min(1, this.droneVel.length() / 65);
    const roll = clamp(-deltaYaw * 0.55, -0.45, 0.45);
    const pitch = -speedNorm * 0.18;

    this.droneVisuals.group.position.copy(this.dronePos);
    this.droneVisuals.group.rotation.set(pitch, this.droneYaw, roll, 'YXZ');

    const thrustScale =
      0.85 + speedNorm * 0.55 + Math.sin(this.elapsedSeconds * 36) * 0.14;
    for (const flame of this.droneVisuals.thrusterMeshes) {
      flame.scale.set(1, 1, thrustScale);
    }

    this.droneVisuals.groundReticle.position.set(
      this.dronePos.x,
      0.7,
      this.dronePos.z
    );
    this.droneVisuals.groundReticle.rotation.y = this.elapsedSeconds * 0.7;
    this.droneVisuals.groundReticle.visible =
      this.phase === 'prep' || this.phase === 'wave';

    this.droneLight.position.set(
      this.dronePos.x,
      this.dronePos.y - 6,
      this.dronePos.z
    );

    this.missileCooldown = Math.max(0, this.missileCooldown - dt);
    this.empCooldown = Math.max(0, this.empCooldown - dt);
    this.droneFireCooldown = Math.max(0, this.droneFireCooldown - dt);

    // Auto-fire blazing cyan plasma streams + bolts at enemies in range
    if (this.phase === 'wave' && nearestIdx >= 0 && this.droneFireCooldown <= 0) {
      const target = this.enemies[nearestIdx];
      const fireRate =
        DRONE_BASE_STATS.fireRate * this.modifiers.droneFireRateMult;
      this.droneFireCooldown = 1 / fireRate;
      this.droneMuzzleToggle = !this.droneMuzzleToggle;

      const muzzleObj = this.droneMuzzleToggle
        ? this.droneVisuals.muzzleLeft
        : this.droneVisuals.muzzleRight;
      muzzleObj.getWorldPosition(_vec3A);

      const targetSpec = ENEMY_SPECS[target.type];
      const tx = target.x;
      const ty = target.y + targetSpec.weakPointOffsetY;
      const tz = target.z;
      const dx = tx - _vec3A.x;
      const dy = ty - _vec3A.y;
      const dz = tz - _vec3A.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const boltSpeed = 250;

      // Blazing twin-core additive cyan plasma beam streak matching reference combat footage
      this.spawnBeamStreak(_vec3A.x, _vec3A.y, _vec3A.z, tx, ty, tz, 0.16);
      const altMuzzle = this.droneMuzzleToggle
        ? this.droneVisuals.muzzleRight
        : this.droneVisuals.muzzleLeft;
      altMuzzle.getWorldPosition(_vec3C);
      this.spawnBeamStreak(_vec3C.x, _vec3C.y, _vec3C.z, tx, ty, tz, 0.11);

      this.spawnProjectile({
        kind: 'plasma',
        x: _vec3A.x,
        y: _vec3A.y,
        z: _vec3A.z,
        vx: (dx / len) * boltSpeed,
        vy: (dy / len) * boltSpeed,
        vz: (dz / len) * boltSpeed,
        targetEnemyIdx: nearestIdx,
        targetX: tx,
        targetY: ty,
        targetZ: tz,
        damage: DRONE_BASE_STATS.damage,
        splashRadius: 0,
        applyEmp: false,
        maxLife: 0.9,
      });
      this.audio.playPlasmaShot(false);
    }
  }

  private updateTurrets(dt: number): void {
    for (const turret of this.turrets) {
      if (turret.deployAnim < 1) {
        turret.deployAnim = Math.min(1, turret.deployAnim + dt * 4.2);
        const s = 1 - Math.pow(1 - turret.deployAnim, 3);
        turret.visual.group.scale.setScalar(0.15 + s * 0.85);
      }

      // Spin 6-barrel Gatling rotary cluster with smooth spin-down inertia
      if (turret.visual.barrelSpinGroup) {
        turret.visual.barrelSpinGroup.rotation.z += turret.spinSpeed * dt;
        turret.spinSpeed = Math.max(0, turret.spinSpeed - dt * 14);
      }

      // Visual warning sparks when a ground-placed turret has taken heavy damage (< 55% HP)
      if (turret.hp < turret.maxHp * 0.55 && Math.random() < dt * 5.5) {
        this.spawnParticleBurst(
          turret.x,
          turret.y + 3.2,
          turret.z,
          2,
          0xff4a1c,
          10,
          true
        );
      }

      // Sapper EMP disruption: turret temporarily short-circuits offline!
      if (turret.empDisabledTimer > 0) {
        turret.empDisabledTimer = Math.max(0, turret.empDisabledTimer - dt);
        turret.visual.head.rotation.x = 0.28 + (Math.random() - 0.5) * 0.08;
        if (Math.random() < dt * 7.5) {
          this.spawnParticleBurst(
            turret.x,
            turret.y + 4.5,
            turret.z,
            3,
            0xe024ff,
            12,
            false
          );
        }
        continue;
      } else if (Math.abs(turret.visual.head.rotation.x) > 0.005) {
        turret.visual.head.rotation.x *= Math.exp(-8 * dt);
      }

      turret.cooldown = Math.max(0, turret.cooldown - dt);
      if (this.phase !== 'wave') continue;

      const spec = TURRET_SPECS[turret.type];
      const rangeSq = spec.range * spec.range;

      let bestIdx = -1;
      let bestHqDistSq = Infinity;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (!e.active || e.dying) continue;
        if (ENEMY_SPECS[e.type].isAir && !spec.hitsAir) continue;
        const dx = e.x - turret.x;
        const dz = e.z - turret.z;
        if (dx * dx + dz * dz > rangeSq) continue;
        const hqDistSq = e.x * e.x + e.z * e.z;
        if (hqDistSq < bestHqDistSq) {
          bestHqDistSq = hqDistSq;
          bestIdx = i;
        }
      }

      if (bestIdx < 0) continue;
      const target = this.enemies[bestIdx];

      const desiredYaw = Math.atan2(turret.x - target.x, turret.z - target.z);
      const diff = shortestAngleDelta(turret.visual.head.rotation.y, desiredYaw);
      turret.visual.head.rotation.y += diff * (1 - Math.exp(-12 * dt));

      if (turret.cooldown > 0) continue;
      turret.cooldown = 1 / (spec.fireRate * this.modifiers.turretFireRateMult);
      turret.visual.muzzle.getWorldPosition(_vec3A);

      if (turret.type === 'gatling') {
        turret.spinSpeed = 24;
        const ty = target.y + ENEMY_SPECS[target.type].weakPointOffsetY;
        const dx = target.x - _vec3A.x;
        const dy = ty - _vec3A.y;
        const dz = target.z - _vec3A.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        const speed = 270;

        // Glowing cyan plasma beam tracer from rooftop turret to target
        this.spawnBeamStreak(_vec3A.x, _vec3A.y, _vec3A.z, target.x, ty, target.z, 0.1);

        this.spawnProjectile({
          kind: 'gatling',
          x: _vec3A.x,
          y: _vec3A.y,
          z: _vec3A.z,
          vx: (dx / len) * speed,
          vy: (dy / len) * speed,
          vz: (dz / len) * speed,
          targetEnemyIdx: bestIdx,
          targetX: target.x,
          targetY: ty,
          targetZ: target.z,
          damage: spec.damage,
          splashRadius: 0,
          applyEmp: false,
          maxLife: 0.75,
        });
        this.audio.playPlasmaShot(false);
      } else {
        const flightTime = 1.05;
        const leadX = target.x + target.vx * 0.65;
        const leadZ = target.z + target.vz * 0.65;
        const gravity = 115;
        const vx = (leadX - _vec3A.x) / flightTime;
        const vz = (leadZ - _vec3A.z) / flightTime;
        const vy =
          (1.5 - _vec3A.y + 0.5 * gravity * flightTime * flightTime) /
          flightTime;

        this.spawnProjectile({
          kind: 'mortar',
          x: _vec3A.x,
          y: _vec3A.y,
          z: _vec3A.z,
          vx,
          vy,
          vz,
          targetEnemyIdx: -1,
          targetX: leadX,
          targetY: 1.5,
          targetZ: leadZ,
          damage: spec.damage,
          splashRadius: spec.splashRadius * this.modifiers.mortarRadiusMult,
          applyEmp: this.modifiers.mortarEmpSlow,
          maxLife: flightTime + 0.15,
        });
        this.audio.playMortarLaunch();
      }
    }
  }

  private tryBakeMapStreetCorridors(): void {
    if (this.streetCorridorsBaked) return;
    if (!this.tilesManager.isGroundCalibrated()) return;

    const elevations = this.tilesManager.sampleElevationGrid(STREET_GRID_CONFIG);
    if (!elevations) return;

    const cityId = this.location.isCustom ? undefined : this.location.cityId;
    const isWaterFn = cityId
      ? (x: number, z: number) => isPointInWater(x, z, cityId)
      : undefined;
    const baseCorridors = cityId
      ? getCityGroundCorridors(cityId)
      : APPROACH_CORRIDORS;

    this.activeCorridors = buildMapAwareCorridors(
      elevations,
      STREET_GRID_CONFIG,
      isWaterFn,
      baseCorridors
    );
    this.streetCorridorsBaked = true;
  }

  private allocateCarrierSlot(): number {
    for (let i = 0; i < this.carrierPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'carrier' && e.carrierSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private allocateWaspSlot(): number {
    for (let i = 0; i < this.waspPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'wasp' && e.waspSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private allocateSapperSlot(): number {
    for (let i = 0; i < this.sapperPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'sapper' && e.sapperSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private allocateSkitterSlot(): number {
    for (let i = 0; i < this.skitterPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'skitter' && e.skitterSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private allocateVanguardSlot(): number {
    for (let i = 0; i < this.vanguardPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'vanguard' && e.vanguardSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private allocateMantaSlot(): number {
    for (let i = 0; i < this.mantaPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'manta' && e.mantaSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private allocateLeviathanSlot(): number {
    for (let i = 0; i < this.leviathanPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'leviathan' && e.leviathanSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private allocateGoliathSlot(): number {
    for (let i = 0; i < this.goliathPool.length; i++) {
      const inUse = this.enemies.some(
        (e) => e.active && e.type === 'goliath' && e.goliathSlotIdx === i
      );
      if (!inUse) return i;
    }
    return -1;
  }

  private damageTurret(turretIdx: number, damage: number): void {
    const turret = this.turrets[turretIdx];
    if (!turret || turret.hp <= 0) return;

    turret.hp -= damage;
    this.spawnParticleBurst(
      turret.x,
      turret.y + 3.2,
      turret.z,
      6,
      0xff5c28,
      18,
      true
    );

    if (turret.hp <= 0) {
      const name = TURRET_SPECS[turret.type].name;
      this.spawnShockwave(turret.x, turret.y + 1.2, turret.z, 22, 0.52, false);
      this.spawnParticleBurst(
        turret.x,
        turret.y + 3.5,
        turret.z,
        28,
        0xff3a1c,
        36,
        true
      );
      this.audio.playExplosion(1.0);
      this.turretGroup.remove(turret.visual.group);
      this.turrets.splice(turretIdx, 1);
      this.radioBanner = `ALERTE DÉFENSE — ${name} détruite par les forces OBSIDIAN !`;
      this.radioTimer = 4.2;
      this.pushHud(true);
    }
  }

  private spawnDroppedGroundUnit(
    worldPos: THREE.Vector3,
    unitType: 'skitter' | 'sapper' | 'vanguard' = 'skitter'
  ): void {
    const slot = this.enemies.find((e) => !e.active);
    if (!slot) return;

    // Guarantee dropped ground units NEVER land in water!
    const cityId = this.location.isCustom ? undefined : this.location.cityId;
    let lx = worldPos.x;
    let lz = worldPos.z;
    if (cityId && isPointInWater(lx, lz, cityId)) {
      const dry = findDryLandDropZone(lx, lz, cityId);
      lx = dry.x + (Math.random() - 0.5) * 8;
      lz = dry.z + (Math.random() - 0.5) * 8;
    }

    // Pick closest active dry-land street corridor to landing point
    let bestCorr = 0;
    let bestWp = 0;
    let bestDistSq = Infinity;
    for (let c = 0; c < this.activeCorridors.length; c++) {
      const wps = this.activeCorridors[c].waypoints;
      for (let w = 0; w < wps.length; w++) {
        const dx = wps[w].x - lx;
        const dz = wps[w].z - lz;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestCorr = c;
          bestWp = Math.min(wps.length - 1, w + 1);
        }
      }
    }

    const spec = ENEMY_SPECS[unitType];
    slot.active = true;
    slot.dying = false;
    slot.deathTimer = 0;
    slot.type = unitType;
    slot.x = lx;
    slot.y = 0;
    slot.z = lz;
    slot.vx = 0;
    slot.vz = 0;
    slot.yaw = Math.atan2(-lx, -lz);
    slot.roll = 0;
    slot.hp = spec.maxHp;
    slot.maxHp = spec.maxHp;
    slot.corridorIndex = bestCorr;
    slot.waypointIndex = bestWp;
    slot.laneOffset = (Math.random() * 2 - 1) * (unitType === 'vanguard' ? 4 : 7);
    slot.weavePhase = Math.random() * Math.PI * 2;
    slot.flankDir = Math.random() > 0.5 ? 1 : -1;
    slot.attackTimer = 0.25;
    slot.hitFlash = 0;
    slot.empTimer = 0;
    slot.bobPhase = Math.random() * Math.PI * 2;
    slot.carrierSlotIdx = -1;
    slot.waspSlotIdx = -1;
    slot.sapperSlotIdx = -1;
    slot.skitterSlotIdx = -1;
    slot.vanguardSlotIdx = -1;
    slot.mantaSlotIdx = -1;
    slot.leviathanSlotIdx = -1;
    slot.goliathSlotIdx = -1;
    slot.leviathanLanded = false;
    slot.carrierStage = 'approach';
    slot.carrierPayloadType = 'skitter';
    slot.carrierDropCount = 0;
    slot.dropTargetX = 0;
    slot.dropTargetZ = 0;
    slot.carrierHoldTimer = 0;
    slot.sapperEmpCooldown = 2.0;
    slot.sapperEmpChargeTimer = 0;
    slot.sapperHoverPhase = Math.random() * 6.5;

    if (unitType === 'skitter') {
      const skitterSlot = this.allocateSkitterSlot();
      slot.skitterSlotIdx = skitterSlot;
      if (skitterSlot >= 0) {
        const skm = this.skitterPool[skitterSlot];
        skm.position.set(slot.x, 0, slot.z);
        skm.yaw = slot.yaw;
        skm.setFlirMode(this.opticalMode === 'flir');
        skm.resetLegPlanting();
        skm.group.visible = true;
        skm.group.scale.setScalar(1.45);
      }
    } else if (unitType === 'sapper') {
      const sapperSlot = this.allocateSapperSlot();
      slot.sapperSlotIdx = sapperSlot;
      if (sapperSlot >= 0) {
        const sm = this.sapperPool[sapperSlot];
        sm.position.set(slot.x, 0, slot.z);
        sm.yaw = slot.yaw;
        sm.setFlirMode(this.opticalMode === 'flir');
        sm.resetLegPlanting();
        sm.group.visible = true;
        sm.fxWorldGroup.visible = true;
        sm.group.scale.setScalar(1.55);
      }
    } else if (unitType === 'vanguard') {
      const vanguardSlot = this.allocateVanguardSlot();
      slot.vanguardSlotIdx = vanguardSlot;
      slot.vanguardWeaponTimers = {
        bulletCooldown: 1.2 + Math.random() * 0.8,
        burstRemaining: 0,
        burstShotTimer: 0,
        mortarCooldown: 2.8 + Math.random() * 1.2,
      };
      if (vanguardSlot >= 0) {
        const vm = this.vanguardPool[vanguardSlot];
        vm.position.set(slot.x, 0, slot.z);
        vm.yaw = slot.yaw;
        vm.setFlirMode(this.opticalMode === 'flir');
        vm.setShieldEnabled(true);
        vm.group.visible = true;
        vm.group.scale.setScalar(1.65);
      }
    }
  }

  private spawnEnemy(
    type: EnemyType,
    corridorIndex: number,
    carrierPayload: 'skitter' | 'sapper' | 'vanguard' = 'skitter'
  ): void {
    const slot = this.enemies.find((e) => !e.active);
    if (!slot) return;

    const cityId = this.location.isCustom ? undefined : this.location.cityId;

    // Aquatic naval raider (MANTA): approaches exclusively via navigable rivers/harbors!
    if (type === 'manta') {
      const navalCorridors = cityId ? getCityNavalCorridors(cityId) : [];
      if (navalCorridors.length === 0) {
        // Inland city (Rome, Tokyo, Giza, or custom land sector): replace naval raider with fast aerial Wasp
        this.spawnEnemy('wasp', corridorIndex);
        return;
      }

      const mantaSlot = this.allocateMantaSlot();
      if (mantaSlot < 0) return;

      const laneIdx = corridorIndex % navalCorridors.length;
      const lane = navalCorridors[laneIdx];
      const startPt = lane.waypoints[0];
      const nextPt = lane.waypoints[1] ?? startPt;
      const startYaw = Math.atan2(nextPt.x - startPt.x, nextPt.z - startPt.z);
      const spec = ENEMY_SPECS.manta;

      slot.active = true;
      slot.dying = false;
      slot.deathTimer = 0;
      slot.type = 'manta';
      slot.x = startPt.x;
      slot.y = 0;
      slot.z = startPt.z;
      slot.vx = Math.sin(startYaw) * spec.speed * 0.7;
      slot.vz = Math.cos(startYaw) * spec.speed * 0.7;
      slot.yaw = startYaw;
      slot.roll = 0;
      const diff = getWaveDifficultyMultiplier(this.currentWaveIdx + 1);
      const scaledHp = Math.round(spec.maxHp * diff.hpMult);
      slot.hp = scaledHp;
      slot.maxHp = scaledHp;
      slot.corridorIndex = laneIdx;
      slot.waypointIndex = 1;
      slot.laneOffset = (Math.random() - 0.5) * 14;
      slot.weavePhase = Math.random() * Math.PI * 2;
      slot.flankDir = Math.random() > 0.5 ? 1 : -1;
      slot.attackTimer = 2.0;
      slot.hitFlash = 0;
      slot.empTimer = 0;
      slot.bobPhase = 0;
      slot.carrierSlotIdx = -1;
      slot.waspSlotIdx = -1;
      slot.sapperSlotIdx = -1;
      slot.skitterSlotIdx = -1;
      slot.vanguardSlotIdx = -1;
      slot.mantaSlotIdx = mantaSlot;
      slot.leviathanSlotIdx = -1;
      slot.goliathSlotIdx = -1;
      slot.carrierStage = 'approach';
      slot.carrierPayloadType = 'skitter';
      slot.carrierDropCount = 0;
      slot.dropTargetX = 0;
      slot.dropTargetZ = 0;
      slot.carrierHoldTimer = 0;
      slot.navalLaneIndex = laneIdx;
      slot.navalLoiterIdx = 0;
      slot.mantaSalvoCooldown = 2.6 + Math.random() * 1.0;
      slot.mantaLoitering = false;

      const mm = this.mantaPool[mantaSlot];
      mm.resetWake();
      mm.setFlirMode(this.opticalMode === 'flir');
      mm.group.visible = true;
      mm.fxWorldGroup.visible = true;
      mm.group.scale.setScalar(1.85);
      mm.syncExternalPose(
        slot.x,
        0,
        slot.z,
        slot.vx,
        slot.vz,
        slot.yaw,
        0,
        0.016,
        false
      );

      this.radioBanner = `ALERTE NAVALE — Hydroptère furtif MANTA (140 PV) détecté sur les eaux (${lane.name}) ! Ralentissez-le par EMP !`;
      this.radioTimer = 5.4;
      return;
    }

    // Amphibious Siege Dreadnought (LEVIATHAN · 950 PV): cruises up rivers/bays bombarding HQ, then lands on crawler treads!
    if (type === 'leviathan') {
      const navalCorridors = cityId ? getCityNavalCorridors(cityId) : [];
      if (navalCorridors.length === 0) {
        // Inland city without river/bay: substitute armored Vanguard column
        this.spawnEnemy('vanguard', corridorIndex);
        return;
      }

      const levSlot = this.allocateLeviathanSlot();
      if (levSlot < 0) return;

      const laneIdx = corridorIndex % navalCorridors.length;
      const lane = navalCorridors[laneIdx];
      const startPt = lane.waypoints[0];
      const nextPt = lane.waypoints[1] ?? startPt;
      const startYaw = Math.atan2(nextPt.x - startPt.x, nextPt.z - startPt.z);
      const spec = ENEMY_SPECS.leviathan;

      slot.active = true;
      slot.dying = false;
      slot.deathTimer = 0;
      slot.type = 'leviathan';
      slot.x = startPt.x;
      slot.y = 0;
      slot.z = startPt.z;
      slot.vx = Math.sin(startYaw) * spec.speed;
      slot.vz = Math.cos(startYaw) * spec.speed;
      slot.yaw = startYaw;
      slot.roll = 0;
      const diff = getWaveDifficultyMultiplier(this.currentWaveIdx + 1);
      const scaledHp = Math.round(spec.maxHp * diff.hpMult);
      slot.hp = scaledHp;
      slot.maxHp = scaledHp;
      slot.corridorIndex = laneIdx;
      slot.waypointIndex = 1;
      slot.laneOffset = 0;
      slot.weavePhase = 0;
      slot.flankDir = 1;
      slot.attackTimer = 3.2;
      slot.hitFlash = 0;
      slot.empTimer = 0;
      slot.bobPhase = 0;
      slot.carrierSlotIdx = -1;
      slot.waspSlotIdx = -1;
      slot.sapperSlotIdx = -1;
      slot.skitterSlotIdx = -1;
      slot.vanguardSlotIdx = -1;
      slot.mantaSlotIdx = -1;
      slot.leviathanSlotIdx = levSlot;
      slot.goliathSlotIdx = -1;
      slot.carrierStage = 'approach';
      slot.carrierPayloadType = 'skitter';
      slot.carrierDropCount = 0;
      slot.dropTargetX = 0;
      slot.dropTargetZ = 0;
      slot.carrierHoldTimer = 0;
      slot.navalLaneIndex = laneIdx;
      slot.navalLoiterIdx = 0;
      slot.mantaSalvoCooldown = 3.4;
      slot.mantaLoitering = false;
      slot.leviathanLanded = false;

      const lv = this.leviathanPool[levSlot];
      lv.resetWake();
      lv.setShieldOverdrive(false);
      lv.setFlirMode(this.opticalMode === 'flir');
      lv.group.visible = true;
      lv.fxWorldGroup.visible = true;
      lv.group.scale.setScalar(1.15);
      lv.syncExternalPose(
        slot.x,
        0,
        slot.z,
        slot.vx,
        slot.vz,
        slot.yaw,
        0.016,
        false,
        0
      );

      this.radioBanner = `ALERTE PRIORITAIRE — Croiseur amphibie LEVIATHAN (950 PV) détecté (${lane.name}) ! Coulez-le avant qu'il ne bombarde le QG ou ne débarque sur les quais !`;
      this.radioTimer = 6.8;
      this.audio.playWaveAlert();
      return;
    }

    const spec = ENEMY_SPECS[type];

    // Flying units (Carrier & Wasp) approach freely from any 360° perimeter bearing
    if (type === 'carrier') {
      const carrierSlot = this.allocateCarrierSlot();
      if (carrierSlot < 0) return;

      const bearing = Math.random() * Math.PI * 2;
      const spawnDist = 245 + Math.random() * 35;
      const sx = Math.cos(bearing) * spawnDist;
      const sz = Math.sin(bearing) * spawnDist;
      const rawDropDist = 96 + Math.random() * 30;
      const dropAngle = bearing + (Math.random() - 0.5) * 0.45;
      const rawDropX = Math.cos(dropAngle) * rawDropDist;
      const rawDropZ = Math.sin(dropAngle) * rawDropDist;
      // Guaranteed dry-land drop zone so Carrier NEVER drops ground troops into water!
      const verifiedDrop = findDryLandDropZone(rawDropX, rawDropZ, cityId);

      slot.active = true;
      slot.dying = false;
      slot.deathTimer = 0;
      slot.type = 'carrier';
      slot.x = sx;
      slot.y = spec.flightAltitude;
      slot.z = sz;
      slot.vx = 0;
      slot.vz = 0;
      slot.yaw = Math.atan2(-sx, -sz);
      slot.roll = 0;
      const diff = getWaveDifficultyMultiplier(this.currentWaveIdx + 1);
      const scaledHp = Math.round(spec.maxHp * diff.hpMult);
      slot.hp = scaledHp;
      slot.maxHp = scaledHp;
      slot.corridorIndex = corridorIndex;
      slot.waypointIndex = 0;
      slot.laneOffset = 0;
      slot.weavePhase = Math.random() * Math.PI * 2;
      slot.flankDir = Math.random() > 0.5 ? 1 : -1;
      slot.attackTimer = 1.0;
      slot.hitFlash = 0;
      slot.empTimer = 0;
      slot.bobPhase = 0;
      slot.carrierSlotIdx = carrierSlot;
      slot.waspSlotIdx = -1;
      slot.sapperSlotIdx = -1;
      slot.skitterSlotIdx = -1;
      slot.vanguardSlotIdx = -1;
      slot.mantaSlotIdx = -1;
      slot.leviathanSlotIdx = -1;
      slot.goliathSlotIdx = -1;
      slot.leviathanLanded = false;
      slot.carrierStage = 'approach';
      slot.carrierPayloadType = carrierPayload;
      slot.carrierDropCount = 0;
      slot.dropTargetX = verifiedDrop.x;
      slot.dropTargetZ = verifiedDrop.z;
      slot.carrierHoldTimer = 0;

      const model = this.carrierPool[carrierSlot];
      model.clearDroppedSkitters();
      model.position.set(sx, spec.flightAltitude, sz);
      model.velocity.set(0, 0, 0);
      model.yaw = slot.yaw;
      model.setFlirMode(this.opticalMode === 'flir');
      model.group.visible = true;
      model.skitterWorldGroup.visible = true;

      this.radioBanner =
        carrierPayload === 'vanguard'
          ? 'ALERTE AÉRIENNE — CARRIER lourd en approche pour larguer des blindés VANGUARD sur la terre ferme !'
          : carrierPayload === 'sapper'
            ? 'ALERTE AÉRIENNE — CARRIER tactique en approche pour larguer des SAPPERS EMP sur la terre ferme !'
            : 'ALERTE AÉRIENNE — Transporteur CARRIER (350 PV) détecté ! Détruisez son réacteur lumineux avant le largage sur la terre ferme !';
      this.radioTimer = 6.2;
      this.audio.playWaveAlert();
      return;
    }

    if (type === 'wasp') {
      const bearing = Math.random() * Math.PI * 2;
      const spawnDist = 245 + Math.random() * 45;
      const sx = Math.cos(bearing) * spawnDist;
      const sz = Math.sin(bearing) * spawnDist;
      const waspSlot = this.allocateWaspSlot();

      slot.active = true;
      slot.dying = false;
      slot.deathTimer = 0;
      slot.type = 'wasp';
      slot.x = sx;
      slot.y = spec.flightAltitude + 10 + Math.random() * 8;
      slot.z = sz;
      slot.vx = 0;
      slot.vz = 0;
      slot.yaw = Math.atan2(-sx, -sz);
      slot.roll = 0;
      const diff = getWaveDifficultyMultiplier(this.currentWaveIdx + 1);
      const scaledHp = Math.round(spec.maxHp * diff.hpMult);
      slot.hp = scaledHp;
      slot.maxHp = scaledHp;
      slot.corridorIndex = corridorIndex;
      slot.waypointIndex = 0;
      slot.laneOffset = 0;
      slot.weavePhase = Math.random() * Math.PI * 2;
      slot.flankDir = Math.random() > 0.5 ? 1 : -1;
      slot.attackTimer = 0.3;
      slot.hitFlash = 0;
      slot.empTimer = 0;
      slot.bobPhase = Math.random() * Math.PI * 2;
      slot.carrierSlotIdx = -1;
      slot.waspSlotIdx = waspSlot;
      slot.sapperSlotIdx = -1;
      slot.skitterSlotIdx = -1;
      slot.vanguardSlotIdx = -1;
      slot.mantaSlotIdx = -1;
      slot.leviathanSlotIdx = -1;
      slot.goliathSlotIdx = -1;
      slot.carrierStage = 'approach';
      slot.dropTargetX = 0;
      slot.dropTargetZ = 0;
      slot.carrierHoldTimer = 0;

      if (waspSlot >= 0) {
        const wm = this.waspPool[waspSlot];
        wm.resetTrails();
        wm.setFlirMode(this.opticalMode === 'flir');
        wm.group.visible = true;
        wm.fxWorldGroup.visible = true;
        wm.group.scale.setScalar(1);
        wm.syncExternalPose(
          slot.x,
          slot.y,
          slot.z,
          Math.sin(slot.yaw) * spec.speed,
          0,
          Math.cos(slot.yaw) * spec.speed,
          slot.yaw,
          0,
          0,
          0.016,
          0.3
        );
      }
      return;
    }

    // Ground enemies (Skitter, Sapper & Vanguard) route strictly along dry-land street corridors
    const corridor =
      this.activeCorridors[corridorIndex] ??
      this.activeCorridors[0] ??
      APPROACH_CORRIDORS[corridorIndex];
    const start = corridor.waypoints[0];
    const next = corridor.waypoints[1] ?? start;
    const laneOffset = (Math.random() * 2 - 1) * (type === 'vanguard' ? 4 : 9);

    const dx = next.x - start.x;
    const dz = next.z - start.z;
    const len = Math.hypot(dx, dz) || 1;
    const perpX = -dz / len;
    const perpZ = dx / len;

    let spawnX = start.x + perpX * laneOffset;
    let spawnZ = start.z + perpZ * laneOffset;
    if (cityId && isPointInWater(spawnX, spawnZ, cityId)) {
      const dry = findDryLandDropZone(start.x, start.z, cityId);
      spawnX = dry.x;
      spawnZ = dry.z;
    }

    slot.active = true;
    slot.dying = false;
    slot.deathTimer = 0;
    slot.type = type;
    slot.x = spawnX;
    slot.z = spawnZ;
    slot.y = 0;
    slot.mantaSlotIdx = -1;
    slot.leviathanSlotIdx = -1;
    slot.goliathSlotIdx = -1;
    slot.leviathanLanded = false;
    slot.goliathGunCooldown = 0.4;
    slot.goliathOverdriveCooldown = 7.5;
    slot.vx = 0;
    slot.vz = 0;
    slot.yaw = Math.atan2(dx, dz);
    slot.roll = 0;
    const diff = getWaveDifficultyMultiplier(this.currentWaveIdx + 1);
    const scaledHp =
      type === 'goliath' ? spec.maxHp : Math.round(spec.maxHp * diff.hpMult);
    slot.hp = scaledHp;
    slot.maxHp = scaledHp;
    slot.corridorIndex = corridorIndex;
    slot.waypointIndex = 1;
    slot.laneOffset = laneOffset;
    slot.weavePhase = Math.random() * Math.PI * 2;
    slot.flankDir = 1;
    slot.attackTimer = 0.25;
    slot.hitFlash = 0;
    slot.empTimer = 0;
    slot.bobPhase = Math.random() * Math.PI * 2;
    slot.carrierSlotIdx = -1;
    slot.waspSlotIdx = -1;
    slot.sapperSlotIdx = -1;
    slot.skitterSlotIdx = -1;
    slot.vanguardSlotIdx = -1;
    slot.carrierStage = 'approach';
    slot.dropTargetX = 0;
    slot.dropTargetZ = 0;
    slot.carrierHoldTimer = 0;
    slot.sapperEmpCooldown = 2.0;
    slot.sapperEmpChargeTimer = 0;
    slot.sapperHoverPhase = Math.random() * 6.5;

    if (type === 'sapper') {
      const sapperSlot = this.allocateSapperSlot();
      slot.sapperSlotIdx = sapperSlot;
      if (sapperSlot >= 0) {
        const sm = this.sapperPool[sapperSlot];
        sm.position.set(slot.x, 0, slot.z);
        sm.yaw = slot.yaw;
        sm.setFlirMode(this.opticalMode === 'flir');
        sm.resetLegPlanting();
        sm.group.visible = true;
        sm.fxWorldGroup.visible = true;
        sm.group.scale.setScalar(1.55);
      }
    } else if (type === 'skitter') {
      const skitterSlot = this.allocateSkitterSlot();
      slot.skitterSlotIdx = skitterSlot;
      if (skitterSlot >= 0) {
        const skm = this.skitterPool[skitterSlot];
        skm.position.set(slot.x, 0, slot.z);
        skm.yaw = slot.yaw;
        skm.setFlirMode(this.opticalMode === 'flir');
        skm.resetLegPlanting();
        skm.group.visible = true;
        skm.group.scale.setScalar(1.45);
      }
    } else if (type === 'vanguard') {
      const vanguardSlot = this.allocateVanguardSlot();
      slot.vanguardSlotIdx = vanguardSlot;
      slot.vanguardWeaponTimers = {
        bulletCooldown: 1.2 + Math.random() * 0.9,
        burstRemaining: 0,
        burstShotTimer: 0,
        mortarCooldown: 2.8 + Math.random() * 1.4,
      };
      if (vanguardSlot >= 0) {
        const vm = this.vanguardPool[vanguardSlot];
        vm.position.set(slot.x, 0, slot.z);
        vm.yaw = slot.yaw;
        vm.setFlirMode(this.opticalMode === 'flir');
        vm.setShieldEnabled(true);
        vm.group.visible = true;
        vm.group.scale.setScalar(1.65);
      }
    } else if (type === 'goliath') {
      const goliathSlot = this.allocateGoliathSlot();
      slot.goliathSlotIdx = goliathSlot;
      if (cityId && requiresCarrierLandDrop(cityId)) {
        const dry = findDryLandDropZone(slot.x, slot.z, cityId);
        slot.x = dry.x;
        slot.z = dry.z;
        slot.yaw = Math.atan2(-slot.x, -slot.z);
      }
      if (goliathSlot >= 0) {
        const gm = this.goliathPool[goliathSlot];
        gm.resetWorldVfx();
        gm.setFlirMode(this.opticalMode === 'flir');
        gm.group.visible = true;
        gm.fxWorldGroup.visible = true;
        gm.group.scale.setScalar(1.2);
        gm.syncExternalPose(0.016, slot.x, 0, slot.z, slot.yaw, 0, null, false, false);
        this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.55);
        this.spawnShockwave(slot.x, 2.0, slot.z, 42, 0.7, false);
        this.spawnParticleBurst(slot.x, 4.0, slot.z, 26, 0xff5a1f, 36, true);
        this.audio.playExplosion(1.4);
        this.radioBanner =
          'ALERTE BOSS COLOSSE — GOLIATH (3 500 PV) DÉTECTÉ SUR L’AVENUE ! Visez son réacteur thoracique cramoisi !';
        this.radioTimer = 6.5;
        this.pushHud(true);
      }
    }
  }

  private updateWaveSpawns(dt: number): void {
    if (this.phase !== 'wave') return;
    this.waveElapsed += dt;

    let anyPending = false;
    for (const item of this.scheduledSpawns) {
      if (item.spawned) continue;
      if (this.waveElapsed >= item.time) {
        item.spawned = true;
        this.spawnEnemy(item.enemyType, item.corridorIndex, item.carrierPayload);
      } else {
        anyPending = true;
      }
    }

    if (!anyPending) {
      const aliveCount = this.countAliveEnemies();
      if (aliveCount === 0) {
        this.handleWaveCleared();
      }
    }
  }

  private handleWaveCleared(): void {
    const waveDef = WAVES[this.currentWaveIdx];
    this.energy += waveDef.clearEnergyBonus;

    if (this.currentWaveIdx >= TOTAL_WAVES - 1) {
      this.finishRun('victory');
      return;
    }

    this.phase = 'upgrade';
    this.selectedTurret = null;
    this.hologramGatling.group.visible = false;
    this.hologramMortar.group.visible = false;
    this.upgradeChoices = getRogueliteChoices(this.modifiers.appliedUpgrades);
    this.audio.playVictory();
    this.pushHud(true);
  }

  private finishRun(outcome: 'victory' | 'defeat'): void {
    const finalScore = calculateFinalScore({
      killsScore: this.killsScore,
      hqHp: this.hqHp,
      energyRemaining: this.energy,
      waveReached: this.currentWaveIdx + 1,
      victory: outcome === 'victory',
    });

    if (finalScore > this.bestScore) {
      this.bestScore = finalScore;
      try {
        window.localStorage.setItem(
          BEST_SCORE_STORAGE_KEY,
          String(this.bestScore)
        );
      } catch {
        // Ignore storage errors
      }
    }

    this.runSummary = {
      outcome,
      waveReached: this.currentWaveIdx + 1,
      totalWaves: TOTAL_WAVES,
      hqHp: Math.max(0, Math.round(this.hqHp)),
      hqMaxHp: HQ_MAX_HP,
      kills: this.kills,
      turretsBuilt: this.turrets.length,
      energyRemaining: Math.round(this.energy),
      elapsedSeconds: Math.round(this.totalRunSeconds),
      score: finalScore,
      bestScore: this.bestScore,
    };

    this.phase = outcome;
    this.selectedTurret = null;
    this.hologramGatling.group.visible = false;
    this.hologramMortar.group.visible = false;
    if (outcome === 'victory') {
      this.audio.playVictory();
    } else {
      this.audio.playDefeat();
    }
    this.onRunFinished?.({ ...this.runSummary }, { ...this.location });
    this.pushHud(true);
  }

  private updateEnemies(dt: number): void {
    let skitterCount = 0;
    let vanguardCount = 0;
    let waspCount = 0;
    const isFlir = this.opticalMode === 'flir';

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active) continue;

      if (e.dying) {
        e.deathTimer -= dt;
        if (e.type === 'carrier' && e.carrierSlotIdx >= 0) {
          const model = this.carrierPool[e.carrierSlotIdx];
          model.update(dt, 'ENGINE_DAMAGE', {
            hoverAltitude: Math.max(4, model.position.y - 18 * dt),
            groundY: 0,
          });
          model.group.scale.setScalar(Math.max(0.05, e.deathTimer / 0.55));
        }
        if (e.type === 'wasp' && e.waspSlotIdx >= 0) {
          const wm = this.waspPool[e.waspSlotIdx];
          wm.group.scale.setScalar(Math.max(0.05, e.deathTimer / 0.34));
        }
        if (e.type === 'sapper' && e.sapperSlotIdx >= 0) {
          const sm = this.sapperPool[e.sapperSlotIdx];
          sm.group.scale.setScalar(Math.max(0.05, (e.deathTimer / 0.34) * 1.55));
        }
        if (e.type === 'skitter' && e.skitterSlotIdx >= 0) {
          const skm = this.skitterPool[e.skitterSlotIdx];
          skm.group.scale.setScalar(Math.max(0.05, (e.deathTimer / 0.34) * 1.45));
        }
        if (e.type === 'vanguard' && e.vanguardSlotIdx >= 0) {
          const vm = this.vanguardPool[e.vanguardSlotIdx];
          vm.group.scale.setScalar(Math.max(0.05, (e.deathTimer / 0.34) * 1.65));
        }
        if (e.type === 'manta' && e.mantaSlotIdx >= 0) {
          const mm = this.mantaPool[e.mantaSlotIdx];
          mm.group.scale.setScalar(Math.max(0.05, (e.deathTimer / 0.34) * 1.85));
        }
        if (e.type === 'leviathan' && e.leviathanSlotIdx >= 0) {
          const lv = this.leviathanPool[e.leviathanSlotIdx];
          lv.group.scale.setScalar(Math.max(0.05, (e.deathTimer / 0.34) * 1.15));
        }
        if (e.type === 'goliath' && e.goliathSlotIdx >= 0) {
          const gm = this.goliathPool[e.goliathSlotIdx];
          gm.group.scale.setScalar(Math.max(0.05, (e.deathTimer / 0.85) * 1.2));
        }
        if (e.deathTimer <= 0) {
          if (e.type === 'carrier' && e.carrierSlotIdx >= 0) {
            const model = this.carrierPool[e.carrierSlotIdx];
            model.group.visible = false;
            model.group.scale.setScalar(1);
            model.skitterWorldGroup.visible = false;
            model.clearDroppedSkitters();
            const hd = this.hdModels.carrierPool[e.carrierSlotIdx];
            if (hd) {
              hd.object.visible = false;
              hd.fxWorldGroup.visible = false;
            }
            e.carrierSlotIdx = -1;
          }
          if (e.type === 'wasp' && e.waspSlotIdx >= 0) {
            const wm = this.waspPool[e.waspSlotIdx];
            wm.group.visible = false;
            wm.group.scale.setScalar(1);
            wm.fxWorldGroup.visible = false;
            wm.resetTrails();
            const hd = this.hdModels.waspPool[e.waspSlotIdx];
            if (hd) {
              hd.group.visible = false;
              hd.fxWorldGroup.visible = false;
            }
            e.waspSlotIdx = -1;
          }
          if (e.type === 'sapper' && e.sapperSlotIdx >= 0) {
            const sm = this.sapperPool[e.sapperSlotIdx];
            sm.group.visible = false;
            sm.group.scale.setScalar(1.55);
            sm.fxWorldGroup.visible = false;
            const hd = this.hdModels.sapperPool[e.sapperSlotIdx];
            if (hd) {
              hd.object.visible = false;
              hd.fxWorldGroup.visible = false;
            }
            e.sapperSlotIdx = -1;
          }
          if (e.type === 'skitter' && e.skitterSlotIdx >= 0) {
            const skm = this.skitterPool[e.skitterSlotIdx];
            skm.group.visible = false;
            skm.group.scale.setScalar(1.45);
            const hd = this.hdModels.skitterPool[e.skitterSlotIdx];
            if (hd) {
              hd.group.visible = false;
            }
            e.skitterSlotIdx = -1;
          }
          if (e.type === 'vanguard' && e.vanguardSlotIdx >= 0) {
            const vm = this.vanguardPool[e.vanguardSlotIdx];
            vm.group.visible = false;
            vm.group.scale.setScalar(1.65);
            const hd = this.hdModels.vanguardPool[e.vanguardSlotIdx];
            if (hd) {
              hd.object.visible = false;
              hd.fxWorldGroup.visible = false;
            }
            e.vanguardSlotIdx = -1;
          }
          if (e.type === 'manta' && e.mantaSlotIdx >= 0) {
            const mm = this.mantaPool[e.mantaSlotIdx];
            mm.group.visible = false;
            mm.group.scale.setScalar(1.85);
            mm.fxWorldGroup.visible = false;
            mm.resetWake();
            const hd = this.hdModels.mantaPool[e.mantaSlotIdx];
            if (hd) {
              hd.object.visible = false;
              hd.fxWorldGroup.visible = false;
              hd.resetFx();
            }
            e.mantaSlotIdx = -1;
          }
          if (e.type === 'leviathan' && e.leviathanSlotIdx >= 0) {
            const lv = this.leviathanPool[e.leviathanSlotIdx];
            lv.group.visible = false;
            lv.group.scale.setScalar(1.15);
            lv.fxWorldGroup.visible = false;
            lv.setShieldOverdrive(false);
            lv.resetWake();
            const hd = this.hdModels.leviathanPool[e.leviathanSlotIdx];
            if (hd) {
              hd.object.visible = false;
              hd.fxWorldGroup.visible = false;
              hd.setShieldEnabled(false);
              hd.resetFx();
            }
            e.leviathanSlotIdx = -1;
          }
          if (e.type === 'goliath' && e.goliathSlotIdx >= 0) {
            const gm = this.goliathPool[e.goliathSlotIdx];
            gm.group.visible = false;
            gm.group.scale.setScalar(1.2);
            gm.fxWorldGroup.visible = false;
            gm.resetWorldVfx();
            const hd = this.hdModels.goliathPool[e.goliathSlotIdx];
            if (hd) {
              hd.object.visible = false;
              hd.fxWorldGroup.visible = false;
            }
            e.goliathSlotIdx = -1;
          }
          e.active = false;
          continue;
        }
      } else {
        const spec = ENEMY_SPECS[e.type];
        e.hitFlash = Math.max(0, e.hitFlash - dt);
        e.empTimer = Math.max(0, e.empTimer - dt);
        const levelDiff = getWaveDifficultyMultiplier(this.currentWaveIdx + 1);
        const speedMult =
          (e.empTimer > 0 ? DRONE_BASE_STATS.empSlowFactor : 1) *
          levelDiff.speedMult;
        const speed = spec.speed * speedMult;

        // ---- 0. MANTA STEALTH HYDROFOIL RAIDER (140 PV · NAVAL · EMP VULNERABLE) ----
        if (e.type === 'manta' && e.mantaSlotIdx >= 0) {
          const cityId = this.location.isCustom ? undefined : this.location.cityId;
          const navalLanes = getCityNavalCorridors(cityId);
          const lane = navalLanes[e.navalLaneIndex] ?? navalLanes[0];
          const mm = this.mantaPool[e.mantaSlotIdx];

          // Manta is acutely vulnerable to EMP: foils collapse and speed drops to 30%!
          const empSlowed = e.empTimer > 0;
          const mantaSpeed = spec.speed * (empSlowed ? 0.3 : 1.0);

          let targetX = e.x;
          let targetZ = e.z;
          if (lane) {
            const track = e.mantaLoitering ? lane.loiterTrack : lane.waypoints;
            const idx = e.mantaLoitering
              ? e.navalLoiterIdx % track.length
              : Math.min(e.waypointIndex, track.length - 1);
            const wp = track[idx];
            targetX = wp.x;
            targetZ = wp.z;
            const distToWp = Math.hypot(targetX - e.x, targetZ - e.z);
            if (distToWp < 18) {
              if (!e.mantaLoitering) {
                if (e.waypointIndex < track.length - 1) {
                  e.waypointIndex += 1;
                } else {
                  e.mantaLoitering = true;
                  e.navalLoiterIdx = 0;
                }
              } else {
                e.navalLoiterIdx = (e.navalLoiterIdx + 1) % lane.loiterTrack.length;
              }
            }
          }

          const desiredYaw = Math.atan2(targetX - e.x, targetZ - e.z);
          const yawDelta = shortestAngleDelta(e.yaw, desiredYaw);
          const maxTurn = (empSlowed ? 0.9 : 2.35) * dt;
          const appliedTurn = clamp(yawDelta, -maxTurn, maxTurn);
          e.yaw += appliedTurn;
          const turnRate = appliedTurn / Math.max(dt, 0.001);

          e.vx = Math.sin(e.yaw) * mantaSpeed;
          e.vz = Math.cos(e.yaw) * mantaSpeed;
          const nextX = e.x + e.vx * dt;
          const nextZ = e.z + e.vz * dt;
          // Keep Manta strictly inside water
          if (!cityId || isPointInWater(nextX, nextZ, cityId)) {
            e.x = nextX;
            e.z = nextZ;
          }
          e.y = 0;

          // Harass quay-side turrets or HQ from the water with dorsal 6-rocket salvos!
          e.mantaSalvoCooldown -= dt;
          if (!empSlowed && e.mantaSalvoCooldown <= 0 && !mm.isSalvoActive()) {
            let aimX = 0;
            let aimY = 8;
            let aimZ = 0;
            let bestDistSq = 180 * 180;
            let hasTarget = Math.hypot(e.x, e.z) <= 185;

            for (const t of this.turrets) {
              if (t.hp <= 0) continue;
              const dSq = (t.x - e.x) ** 2 + (t.z - e.z) ** 2;
              if (dSq < bestDistSq) {
                bestDistSq = dSq;
                aimX = t.x;
                aimY = t.y + 3.5;
                aimZ = t.z;
                hasTarget = true;
              }
            }

            if (hasTarget) {
              e.mantaSalvoCooldown = spec.attackCooldown;
              _vec3C.set(aimX, aimY, aimZ);
              mm.triggerRocketSalvo(_vec3C);
              this.hdModels.mantaPool[e.mantaSlotIdx]?.fireSalvo(_vec3C);
              this.audio.playMissileBarrage();
            } else {
              e.mantaSalvoCooldown = 0.8;
            }
          }

          const hdManta = this.hdModels.mantaPool[e.mantaSlotIdx];
          if (hdManta) {
            mm.group.visible = false;
            mm.fxWorldGroup.visible = false;
            hdManta.object.visible = true;
            hdManta.fxWorldGroup.visible = true;
            hdManta.syncExternalPose(
              dt,
              e.x,
              e.z,
              e.vx,
              e.vz,
              this.elapsedSeconds,
              (wx, wz, t) =>
                0.3 * Math.sin(wx * 0.05 + t * 1.3) +
                0.2 * Math.sin(wz * 0.07 + t * 0.9)
            );
          }

          mm.syncExternalPose(
            e.x,
            0,
            e.z,
            e.vx,
            e.vz,
            e.yaw,
            turnRate,
            dt,
            empSlowed,
            0.85,
            (impactPos) => {
              // Apply real micro-rocket splash damage to quay-side turrets or HQ!
              let hitTurret = false;
              for (let ti = this.turrets.length - 1; ti >= 0; ti--) {
                const t = this.turrets[ti];
                const dSq = (t.x - impactPos.x) ** 2 + (t.z - impactPos.z) ** 2;
                if (dSq <= 22 * 22) {
                  this.damageTurret(ti, 14);
                  hitTurret = true;
                }
              }
              if (!hitTurret && Math.hypot(impactPos.x, impactPos.z) <= HQ_RADIUS + 20) {
                this.applyHqDamage(8, impactPos.x, Math.max(2, impactPos.y), impactPos.z);
              }
              this.spawnParticleBurst(
                impactPos.x,
                Math.max(1.8, impactPos.y),
                impactPos.z,
                8,
                0xff4a1f,
                22,
                true
              );
            }
          );
          continue;
        }

        // ---- 0B. LEVIATHAN AMPHIBIOUS SIEGE DREADNOUGHT (950 PV · LONG-RANGE ARTILLERY + QUAY LANDING) ----
        if (e.type === 'leviathan' && e.leviathanSlotIdx >= 0) {
          const cityId = this.location.isCustom ? undefined : this.location.cityId;
          const navalLanes = getCityNavalCorridors(cityId);
          const lane = navalLanes[e.navalLaneIndex] ?? navalLanes[0];
          const lv = this.leviathanPool[e.leviathanSlotIdx];

          const empSlowed = e.empTimer > 0;
          const levSpeed = spec.speed * (empSlowed ? 0.55 : 1.0);

          let targetX = 0;
          let targetZ = 0;
          if (!e.leviathanLanded && lane) {
            const wp =
              lane.waypoints[Math.min(e.waypointIndex, lane.waypoints.length - 1)];
            targetX = wp.x;
            targetZ = wp.z;
            if (Math.hypot(targetX - e.x, targetZ - e.z) < 22) {
              if (e.waypointIndex < lane.waypoints.length - 1) {
                e.waypointIndex += 1;
              } else {
                // Reached shoreline quay: deploy amphibious crawler treads onto dry land!
                e.leviathanLanded = true;
                this.radioBanner =
                  'ALERTE CRITIQUE — Le LEVIATHAN déploie ses chenilles amphibies et débarque sur les quais !';
                this.radioTimer = 5.5;
              }
            }
          } else {
            // Crawler mode: advance relentlessly over dry land toward HQ stop range (~62m)
            targetX = 0;
            targetZ = 0;
          }

          const distToHq = Math.hypot(e.x, e.z);
          const shouldAdvance = !e.leviathanLanded || distToHq > HQ_RADIUS + 26;

          const desiredYaw = Math.atan2(targetX - e.x, targetZ - e.z);
          const yawDelta = shortestAngleDelta(e.yaw, desiredYaw);
          const maxTurn = 0.65 * dt;
          e.yaw += clamp(yawDelta, -maxTurn, maxTurn);

          if (shouldAdvance) {
            e.vx = Math.sin(e.yaw) * levSpeed;
            e.vz = Math.cos(e.yaw) * levSpeed;
            e.x += e.vx * dt;
            e.z += e.vz * dt;
          } else {
            e.vx = 0;
            e.vz = 0;
          }

          const onDryLand =
            e.leviathanLanded || (cityId ? !isPointInWater(e.x, e.z, cityId) : true);
          e.y = onDryLand ? 1.0 : 0;

          // Activate crimson hexagonal overdrive shield when damaged below 55% HP
          lv.setShieldOverdrive(e.hp < e.maxHp * 0.55);

          // Long-range twin plasma siege bombardment targeting HQ or nearby quay defenses
          e.mantaSalvoCooldown -= dt;
          if (e.mantaSalvoCooldown <= 0 && !lv.isSiegeActive() && distToHq <= 235) {
            let aimX = 0;
            let aimY = 6;
            let aimZ = 0;
            // Prioritize HQ at long range, or blast nearby quay turret within 95m
            for (const t of this.turrets) {
              if (t.hp <= 0) continue;
              const dSq = (t.x - e.x) ** 2 + (t.z - e.z) ** 2;
              if (dSq <= 95 * 95) {
                aimX = t.x;
                aimY = t.y + 3;
                aimZ = t.z;
                break;
              }
            }
            e.mantaSalvoCooldown = spec.attackCooldown;
            _vec3C.set(aimX, aimY, aimZ);
            lv.triggerSiegeSalvo(_vec3C);
            this.hdModels.leviathanPool[e.leviathanSlotIdx]?.fireSiegeSalvo(_vec3C);
            this.audio.playMissileBarrage();
          }

          const hdLev = this.hdModels.leviathanPool[e.leviathanSlotIdx];
          if (hdLev) {
            lv.group.visible = false;
            lv.fxWorldGroup.visible = false;
            hdLev.object.visible = true;
            hdLev.fxWorldGroup.visible = true;
            hdLev.setShieldEnabled(e.hp < e.maxHp * 0.55);
            hdLev.syncExternalPose(
              dt,
              e.x,
              e.z,
              e.vx,
              e.vz,
              this.elapsedSeconds,
              (wx, wz, t) =>
                0.35 * Math.sin(wx * 0.04 + t * 1.1) +
                0.22 * Math.sin(wz * 0.06 + t * 0.8),
              () => (onDryLand ? 1.0 : -4.0)
            );
          }

          lv.syncExternalPose(
            e.x,
            0,
            e.z,
            e.vx,
            e.vz,
            e.yaw,
            dt,
            onDryLand,
            onDryLand ? 1.0 : 0,
            0.9,
            (impactPos) => {
              let hitTurret = false;
              for (let ti = this.turrets.length - 1; ti >= 0; ti--) {
                const t = this.turrets[ti];
                const dSq = (t.x - impactPos.x) ** 2 + (t.z - impactPos.z) ** 2;
                if (dSq <= 28 * 28) {
                  this.damageTurret(ti, 34);
                  hitTurret = true;
                }
              }
              if (!hitTurret && Math.hypot(impactPos.x, impactPos.z) <= HQ_RADIUS + 26) {
                this.applyHqDamage(
                  20,
                  impactPos.x,
                  Math.max(2.5, impactPos.y),
                  impactPos.z
                );
              }
              this.spawnParticleBurst(
                impactPos.x,
                Math.max(2.2, impactPos.y),
                impactPos.z,
                16,
                0xff3248,
                32,
                true
              );
              this.spawnShockwave(impactPos.x, 1.8, impactPos.z, 28, 0.56, false);
            }
          );
          continue;
        }

        // ---- 1. CARRIER HEAVY VTOL DROPSHIP (350 HP · DRY-LAND TROOP DROP) ----
        if (e.type === 'carrier' && e.carrierSlotIdx >= 0) {
          const model = this.carrierPool[e.carrierSlotIdx];
          const isDamaged = e.hp < e.maxHp * 0.4;
          let state: CarrierFlightState = 'FOLLOW_CURSOR';
          let desiredAlt = spec.flightAltitude;

          if (e.carrierStage === 'approach') {
            const dx = e.dropTargetX - e.x;
            const dz = e.dropTargetZ - e.z;
            const distToDrop = Math.hypot(dx, dz);
            _vec3C.set(e.dropTargetX, spec.flightAltitude, e.dropTargetZ);
            state = isDamaged ? 'ENGINE_DAMAGE' : 'FOLLOW_CURSOR';
            if (distToDrop < 18) {
              e.carrierStage = 'deploy';
              model.startDeploySequence();
            }
          } else if (e.carrierStage === 'deploy') {
            desiredAlt = 25;
            state = 'DEPLOY_SWARM';
            if (model.isDeployComplete()) {
              e.carrierStage = 'assault';
            }
          } else {
            // Post-drop heavy assault pass toward HQ perimeter
            desiredAlt = 32;
            const distHq = Math.hypot(e.x, e.z);
            const engageRadius = HQ_RADIUS + spec.radius + 14;
            if (distHq <= engageRadius) {
              state = isDamaged ? 'ENGINE_DAMAGE' : 'HOVER_IDLE';
              e.attackTimer -= dt;
              if (e.attackTimer <= 0) {
                e.attackTimer = spec.attackCooldown;
                this.applyHqDamage(spec.hqDamage, e.x, e.y - 6, e.z);
              }
            } else {
              const ang = Math.atan2(e.z, e.x);
              _vec3C.set(
                Math.cos(ang) * (engageRadius - 6),
                desiredAlt,
                Math.sin(ang) * (engageRadius - 6)
              );
              state = isDamaged ? 'ENGINE_DAMAGE' : 'FOLLOW_CURSOR';
            }
          }

          model.update(dt, state, {
            flightSpeed: 1.05 * speedMult,
            hoverAltitude: desiredAlt,
            groundY: 0,
            cursorTarget: state === 'FOLLOW_CURSOR' ? _vec3C : null,
            onSkitterLanded: (worldPos) => {
              e.carrierDropCount += 1;
              let dropType: 'skitter' | 'sapper' | 'vanguard' = 'skitter';
              if (e.carrierPayloadType === 'vanguard' && e.carrierDropCount <= 2) {
                dropType = 'vanguard';
              } else if (e.carrierPayloadType === 'sapper' && e.carrierDropCount <= 2) {
                dropType = 'sapper';
              }
              this.spawnDroppedGroundUnit(worldPos, dropType);
            },
          });

          e.x = model.position.x;
          e.y = model.position.y;
          e.z = model.position.z;
          e.vx = model.velocity.x;
          e.vz = model.velocity.z;
          e.yaw = model.yaw;
          const hdCarrier = this.hdModels.carrierPool[e.carrierSlotIdx];
          if (hdCarrier) {
            model.group.visible = false;
            hdCarrier.object.visible = true;
            hdCarrier.fxWorldGroup.visible = true;
            hdCarrier.syncExternalPose(
              e.x,
              e.y,
              e.z,
              e.vx,
              model.velocity.y,
              e.vz,
              e.yaw,
              0,
              dt,
              {
                bayT: e.carrierStage === 'deploy' ? 1.0 : -1,
                bayCount: e.carrierDropCount,
                damaged: isDamaged,
              }
            );
          }
          continue;
        }

        const distFromHq = Math.hypot(e.x, e.z);
        const engageRadius = HQ_RADIUS + spec.radius;

        if (distFromHq <= engageRadius) {
          if (e.type === 'wasp') {
            // Kamikaze detonation right onto the HQ energy dome!
            this.applyHqDamage(spec.hqDamage, e.x, e.y, e.z);
            this.spawnShockwave(e.x, Math.max(2, e.y), e.z, 18, 0.55, false);
            this.spawnParticleBurst(e.x, e.y, e.z, 24, 0xff4c18, 42, true);
            this.audio.playExplosion(1.1);
            e.dying = true;
            e.deathTimer = 0.05;
            continue;
          }
          e.vx = 0;
          e.vz = 0;
          e.yaw = Math.atan2(-e.x, -e.z);
          e.roll *= Math.max(0, 1 - dt * 5);
          e.attackTimer -= dt;
          if (e.attackTimer <= 0) {
            e.attackTimer = spec.attackCooldown;
            this.applyHqDamage(spec.hqDamage, e.x, e.y + 4, e.z);
          }
        } else if (e.type === 'wasp') {
          // High-speed 360° aerodynamic banking approach -> aggressive kamikaze dive onto HQ!
          e.weavePhase += dt * 2.6;
          const isDiving = distFromHq < 95;
          const dirX = -e.x / distFromHq;
          const dirZ = -e.z / distFromHq;
          const perpX = -dirZ;
          const perpZ = dirX;
          const flankStrength = isDiving
            ? 0
            : clamp((distFromHq - 75) / 160, 0, 0.55) * e.flankDir;
          const swoop = isDiving ? 0 : Math.sin(e.weavePhase) * 0.24;
          const desiredDirX = dirX + perpX * (flankStrength + swoop);
          const desiredDirZ = dirZ + perpZ * (flankStrength + swoop);
          const desiredYaw = Math.atan2(desiredDirX, desiredDirZ);

          const yawDelta = shortestAngleDelta(e.yaw, desiredYaw);
          const maxTurn = (isDiving ? 4.2 : 2.8) * dt;
          const appliedTurn = clamp(yawDelta, -maxTurn, maxTurn);
          e.yaw += appliedTurn;

          const turnRate = appliedTurn / Math.max(dt, 0.001);
          const targetRoll = clamp(-turnRate * 0.52, -0.96, 0.96); // Up to 55° bank!
          e.roll += (targetRoll - e.roll) * Math.min(1, dt * 7.0);

          const diveSpeedBoost = isDiving ? 1.48 : 1.0;
          const moveSpeed = speed * diveSpeedBoost;
          e.vx = Math.sin(e.yaw) * moveSpeed;
          e.vz = Math.cos(e.yaw) * moveSpeed;
          e.x += e.vx * dt;
          e.z += e.vz * dt;

          const prevY = e.y;
          const targetAlt = isDiving
            ? 10 + clamp((distFromHq - engageRadius) / 70, 0, 1) * 18
            : 24 + clamp((distFromHq - 85) / 160, 0, 1) * 16 + Math.sin(e.weavePhase * 1.4) * 2.4;
          e.y += (targetAlt - e.y) * Math.min(1, dt * (isDiving ? 4.5 : 2.8));
          const vy = (e.y - prevY) / Math.max(dt, 0.001);

          if (e.waspSlotIdx >= 0) {
            const pitchRad = clamp(-Math.atan2(vy, Math.max(1, moveSpeed)), -0.9, 0.9);
            const urgency = isDiving
              ? clamp(1 - (distFromHq - engageRadius) / 70, 0.55, 1.0)
              : 0.3;
            const hdWasp = this.hdModels.waspPool[e.waspSlotIdx];
            if (hdWasp) {
              const procWasp = this.waspPool[e.waspSlotIdx];
              procWasp.group.visible = false;
              procWasp.fxWorldGroup.visible = false;
              hdWasp.group.visible = true;
              hdWasp.fxWorldGroup.visible = true;
              hdWasp.syncExternalPose(
                e.x,
                e.y,
                e.z,
                e.vx,
                vy,
                e.vz,
                e.yaw,
                pitchRad,
                e.roll,
                dt,
                urgency
              );
            } else {
              this.waspPool[e.waspSlotIdx].syncExternalPose(
                e.x,
                e.y,
                e.z,
                e.vx,
                vy,
                e.vz,
                e.yaw,
                pitchRad,
                e.roll,
                dt,
                urgency
              );
            }
            continue;
          }
        } else {
          // Ground enemies prioritize attacking ground-placed defenses (turrets on street/plaza level)!
          const groundDefenseIdx = findGroundDefenseTarget(
            e.x,
            e.z,
            this.turrets,
            e.type === 'sapper' ? 76 : 68
          );
          let dirX = 0;
          let dirZ = 0;
          let attackingGroundTurret = false;

          if (groundDefenseIdx >= 0) {
            const targetDef = this.turrets[groundDefenseIdx];
            const tdx = targetDef.x - e.x;
            const tdz = targetDef.z - e.z;
            const distToDef = Math.hypot(tdx, tdz);
            const meleeRange = spec.radius + 7.2;

            if (distToDef <= meleeRange) {
              attackingGroundTurret = true;
              e.vx = 0;
              e.vz = 0;
              e.yaw = Math.atan2(tdx, tdz);
              e.attackTimer -= dt;
              if (e.attackTimer <= 0) {
                e.attackTimer = spec.attackCooldown;
                this.damageTurret(groundDefenseIdx, spec.hqDamage * 1.45);
              }
            } else {
              dirX = tdx / (distToDef || 1);
              dirZ = tdz / (distToDef || 1);
            }
          } else {
            // Follow map-aware street corridors toward HQ
            const corridor =
              this.activeCorridors[e.corridorIndex] ??
              APPROACH_CORRIDORS[e.corridorIndex];
            const wp =
              corridor.waypoints[
                Math.min(e.waypointIndex, corridor.waypoints.length - 1)
              ];
            const tx =
              wp.x +
              e.laneOffset *
                (e.waypointIndex < corridor.waypoints.length - 1 ? 0.65 : 0.25);
            const tz =
              wp.z +
              e.laneOffset *
                (e.waypointIndex < corridor.waypoints.length - 1 ? 0.65 : 0.25);
            const dx = tx - e.x;
            const dz = tz - e.z;
            const distToWp = Math.hypot(dx, dz);

            if (
              distToWp < 14 &&
              e.waypointIndex < corridor.waypoints.length - 1
            ) {
              e.waypointIndex += 1;
            }

            dirX = dx / (distToWp || 1);
            dirZ = dz / (distToWp || 1);
          }

          if (e.type === 'skitter' && !attackingGroundTurret) {
            for (
              let j = Math.max(0, i - 10);
              j < Math.min(this.enemies.length, i + 10);
              j++
            ) {
              if (i === j) continue;
              const o = this.enemies[j];
              if (!o.active || o.dying || ENEMY_SPECS[o.type].isAir) continue;
              const sx = e.x - o.x;
              const sz = e.z - o.z;
              const dSq = sx * sx + sz * sz;
              if (dSq > 0.01 && dSq < 54) {
                const inv = 1 / Math.sqrt(dSq);
                dirX += sx * inv * 0.48;
                dirZ += sz * inv * 0.48;
              }
            }
            const norm = Math.hypot(dirX, dirZ) || 1;
            dirX /= norm;
            dirZ /= norm;
          }

          // Sapper EMP: Walks heavily on streets, periodically leaps (ballistic jump), & EMP-disables turrets!
          if (e.type === 'sapper' && e.sapperSlotIdx >= 0) {
            e.sapperEmpCooldown = Math.max(0, e.sapperEmpCooldown - dt);
            e.sapperHoverPhase += dt;

            // Check if a live player turret is within EMP disruption range (44m)
            let targetTurret: TurretEntity | null = null;
            if (e.sapperEmpCooldown <= 0) {
              for (const t of this.turrets) {
                if (t.empDisabledTimer > 0.5) continue;
                const tdx = t.x - e.x;
                const tdz = t.z - e.z;
                if (tdx * tdx + tdz * tdz < 44 * 44) {
                  targetTurret = t;
                  break;
                }
              }
            }

            let empCharging = false;
            let empDetonateNow = false;
            if (targetTurret || e.sapperEmpChargeTimer > 0) {
              empCharging = true;
              e.sapperEmpChargeTimer += dt;
              e.vx = 0;
              e.vz = 0;
              if (e.sapperEmpChargeTimer >= 1.2) {
                empDetonateNow = true;
                empCharging = false;
                e.sapperEmpChargeTimer = 0;
                e.sapperEmpCooldown = 9.0;
                // Disable all turrets within 48m radius for 4.8s!
                let hitTurrets = 0;
                for (const t of this.turrets) {
                  const tdx = t.x - e.x;
                  const tdz = t.z - e.z;
                  if (tdx * tdx + tdz * tdz <= 48 * 48) {
                    t.empDisabledTimer = 4.8;
                    hitTurrets++;
                  }
                }
                this.spawnShockwave(e.x, e.y + 1.5, e.z, 46, 0.72, true);
                this.spawnParticleBurst(e.x, e.y + 4, e.z, 22, 0xe024ff, 38, false);
                this.audio.playEmpPulse();
                if (hitTurrets > 0) {
                  this.radioBanner = `ALERTE EMP — Un SAPPER a court-circuité ${hitTurrets} tourelle${hitTurrets > 1 ? 's' : ''} AEGIS !`;
                  this.radioTimer = 4.2;
                }
              }
            }

            // Periodic ballistic hydraulic jump while walking ("Sapper marche mais saute par moment")
            const jumpCycle = (e.sapperHoverPhase % 6.2) / 6.2;
            const jumpProfile =
              !empCharging && !attackingGroundTurret
                ? computeBallisticJumpProfile(jumpCycle, 0.08, 0.24, 0.08)
                : { altitudeNorm: 0, crouchOffset: 0, phase: 'walk' as const };
            const jumpAlt = jumpProfile.altitudeNorm * 11.5;

            if (!empCharging && !attackingGroundTurret) {
              const leapBoost = jumpProfile.phase === 'airborne' ? 1.65 : jumpProfile.phase === 'crouch' ? 0.3 : 1.0;
              const prevX = e.x;
              const prevZ = e.z;
              e.vx = dirX * speed * leapBoost;
              e.vz = dirZ * speed * leapBoost;
              const clamped = this.location.isCustom
                ? { x: prevX + e.vx * dt, z: prevZ + e.vz * dt }
                : clampGroundPositionToLand(
                    prevX,
                    prevZ,
                    prevX + e.vx * dt,
                    prevZ + e.vz * dt,
                    this.location.cityId
                  );
              e.x = clamped.x;
              e.z = clamped.z;
              e.yaw = Math.atan2(e.vx, e.vz);
            }
            e.y = jumpAlt;

            if (targetTurret) {
              _vec3C.set(targetTurret.x, targetTurret.y + 2, targetTurret.z);
            }
            const hdSapper = this.hdModels.sapperPool[e.sapperSlotIdx];
            if (hdSapper) {
              const procSapper = this.sapperPool[e.sapperSlotIdx];
              procSapper.group.visible = false;
              procSapper.fxWorldGroup.visible = false;
              hdSapper.object.visible = true;
              hdSapper.fxWorldGroup.visible = true;
              hdSapper.syncExternalPose(
                e.x,
                0,
                e.z,
                e.vx,
                e.vz,
                e.yaw,
                jumpAlt,
                empCharging,
                empDetonateNow,
                dt,
                undefined,
                targetTurret ? _vec3C : null
              );
            } else {
              this.sapperPool[e.sapperSlotIdx].syncExternalPose(
                e.x,
                0,
                e.z,
                e.vx,
                e.vz,
                e.yaw,
                jumpAlt,
                empCharging,
                empDetonateNow,
                dt,
                undefined,
                targetTurret ? _vec3C : null
              );
            }
            continue;
          }

          if (!attackingGroundTurret) {
            const prevX = e.x;
            const prevZ = e.z;
            e.vx = dirX * speed;
            e.vz = dirZ * speed;
            const clamped = this.location.isCustom
              ? { x: prevX + e.vx * dt, z: prevZ + e.vz * dt }
              : clampGroundPositionToLand(
                  prevX,
                  prevZ,
                  prevX + e.vx * dt,
                  prevZ + e.vz * dt,
                  this.location.cityId
                );
            e.x = clamped.x;
            e.z = clamped.z;
            e.bobPhase += dt * (e.type === 'skitter' ? 17 : 5.4) * speedMult;
            e.y =
              (e.type === 'skitter' && e.skitterSlotIdx >= 0) ||
              (e.type === 'vanguard' && e.vanguardSlotIdx >= 0)
                ? 0
                : Math.abs(Math.sin(e.bobPhase)) *
                  (e.type === 'skitter' ? 0.85 : 0.65);
            e.yaw = Math.atan2(e.vx, e.vz);
          }

          // Drive standalone 6-leg IK SkitterModel if assigned a pool slot!
          if (e.type === 'skitter' && e.skitterSlotIdx >= 0) {
            const hdSkitter = this.hdModels.skitterPool[e.skitterSlotIdx];
            if (hdSkitter) {
              this.skitterPool[e.skitterSlotIdx].group.visible = false;
              hdSkitter.group.visible = true;
              hdSkitter.syncExternalPose(
                e.x,
                0,
                e.z,
                e.vx,
                e.vz,
                e.yaw,
                attackingGroundTurret,
                dt
              );
            } else {
              this.skitterPool[e.skitterSlotIdx].syncExternalPose(
                e.x,
                0,
                e.z,
                e.vx,
                e.vz,
                e.yaw,
                attackingGroundTurret,
                dt
              );
            }
            continue;
          }

          // Drive standalone heavy armored VanguardModel tank + measured bullets & arcing mortars!
          if (e.type === 'vanguard') {
            const tgtTurret =
              groundDefenseIdx >= 0 ? this.turrets[groundDefenseIdx] : null;
            const aimX = tgtTurret ? tgtTurret.x : 0;
            const aimY = tgtTurret ? tgtTurret.y + 3.5 : 6.0;
            const aimZ = tgtTurret ? tgtTurret.z : 0;
            const distToTarget = Math.hypot(aimX - e.x, aimZ - e.z);
            _vec3C.set(aimX, aimY, aimZ);

            // Measured dual-weapon fire control (disciplined 3-round bullet bursts + periodic parabolic mortars)
            if (e.empTimer <= 0 && !e.dying) {
              const wEvents = stepVanguardMeasuredWeapons(
                e.vanguardWeaponTimers,
                dt,
                distToTarget
              );
              e.vanguardWeaponTimers = wEvents.timers;

              const muzzleX = e.x + Math.sin(e.yaw) * 4.5;
              const muzzleY = 4.2;
              const muzzleZ = e.z + Math.cos(e.yaw) * 4.5;

              if (wEvents.fireBullet) {
                const bDx = aimX - muzzleX;
                const bDy = aimY - muzzleY;
                const bDz = aimZ - muzzleZ;
                const bDist = Math.hypot(bDx, bDy, bDz) || 1;
                const bSpeed = 148;
                this.spawnProjectile({
                  kind: 'enemy-bullet',
                  x: muzzleX,
                  y: muzzleY,
                  z: muzzleZ,
                  vx: (bDx / bDist) * bSpeed,
                  vy: (bDy / bDist) * bSpeed,
                  vz: (bDz / bDist) * bSpeed,
                  targetEnemyIdx: tgtTurret ? groundDefenseIdx : -1,
                  targetX: aimX,
                  targetY: aimY,
                  targetZ: aimZ,
                  damage: 10,
                  splashRadius: 0,
                  applyEmp: false,
                  maxLife: 1.4,
                });
                this.spawnParticleBurst(
                  muzzleX,
                  muzzleY,
                  muzzleZ,
                  4,
                  0xff4428,
                  16,
                  true
                );
              }

              if (wEvents.fireMortar) {
                const flightTime = 1.45;
                const mortarGravity = 92;
                const mVx = (aimX - muzzleX) / flightTime;
                const mVz = (aimZ - muzzleZ) / flightTime;
                const mVy =
                  (aimY - muzzleY + 0.5 * mortarGravity * flightTime * flightTime) /
                  flightTime;
                this.spawnProjectile({
                  kind: 'enemy-mortar',
                  x: muzzleX,
                  y: muzzleY + 0.8,
                  z: muzzleZ,
                  vx: mVx,
                  vy: mVy,
                  vz: mVz,
                  targetEnemyIdx: tgtTurret ? groundDefenseIdx : -1,
                  targetX: aimX,
                  targetY: aimY,
                  targetZ: aimZ,
                  damage: 32,
                  splashRadius: 19,
                  applyEmp: false,
                  maxLife: 2.6,
                });
                this.spawnParticleBurst(
                  muzzleX,
                  muzzleY + 1.0,
                  muzzleZ,
                  8,
                  0xff8c1a,
                  22,
                  true
                );
                if (e.vanguardSlotIdx >= 0) {
                  this.vanguardPool[e.vanguardSlotIdx].triggerFireSalvo();
                  this.hdModels.vanguardPool[e.vanguardSlotIdx]?.triggerFireSalvo();
                }
              }
            }

            if (e.vanguardSlotIdx >= 0) {
              const vm = this.vanguardPool[e.vanguardSlotIdx];
              const linSpeed = attackingGroundTurret ? 0 : Math.hypot(e.vx, e.vz);
              const isFiringCannon =
                attackingGroundTurret || Math.hypot(e.x, e.z) <= HQ_RADIUS + 42;
              const hdVanguard = this.hdModels.vanguardPool[e.vanguardSlotIdx];
              if (hdVanguard) {
                vm.group.visible = false;
                hdVanguard.object.visible = true;
                hdVanguard.fxWorldGroup.visible = true;
                hdVanguard.syncExternalPose(
                  dt,
                  e.x,
                  0,
                  e.z,
                  e.yaw,
                  linSpeed,
                  _vec3C,
                  isFiringCannon
                );
              } else {
                vm.syncExternalPose(
                  dt,
                  e.x,
                  0,
                  e.z,
                  e.yaw,
                  linSpeed,
                  _vec3C,
                  isFiringCannon
                );
              }
              continue;
            }
          }
          if (e.type === 'goliath' && e.goliathSlotIdx >= 0) {
            const gm = this.goliathPool[e.goliathSlotIdx];
            const distToHq = Math.hypot(e.x, e.z);
            const gTargetTurret =
              groundDefenseIdx >= 0 ? this.turrets[groundDefenseIdx] : null;
            const aimX = gTargetTurret ? gTargetTurret.x : 0;
            const aimY = gTargetTurret ? gTargetTurret.y + 3.2 : 12.0;
            const aimZ = gTargetTurret ? gTargetTurret.z : 0;
            _vec3C.set(aimX, aimY, aimZ);

            const canFireGuns =
              gTargetTurret !== null || distToHq <= HQ_RADIUS + 75;
            if (canFireGuns) {
              e.goliathGunCooldown -= dt;
              if (e.goliathGunCooldown <= 0) {
                e.goliathGunCooldown = 0.22;
                const muzzleY = 12.5;
                const dxB = aimX - e.x;
                const dyB = aimY - muzzleY;
                const dzB = aimZ - e.z;
                const lenB = Math.hypot(dxB, dyB, dzB) || 1;
                const bulletSpeed = 165;
                this.spawnProjectile({
                  kind: 'enemy-bullet',
                  x: e.x + Math.sin(e.yaw) * 6.0,
                  y: muzzleY,
                  z: e.z + Math.cos(e.yaw) * 6.0,
                  vx: (dxB / lenB) * bulletSpeed,
                  vy: (dyB / lenB) * bulletSpeed,
                  vz: (dzB / lenB) * bulletSpeed,
                  targetEnemyIdx: gTargetTurret ? groundDefenseIdx : -1,
                  targetX: aimX,
                  targetY: aimY,
                  targetZ: aimZ,
                  damage: 14,
                  splashRadius: 0,
                  applyEmp: false,
                  maxLife: 1.4,
                });
              }
            }

            // Phase 2 Overdrive Shockwave (< 50% HP) triggers periodic thermal shockwaves
            let triggerOverdrive = false;
            if (e.hp <= e.maxHp * 0.5) {
              e.goliathOverdriveCooldown -= dt;
              if (e.goliathOverdriveCooldown <= 0) {
                e.goliathOverdriveCooldown = 9.5;
                triggerOverdrive = true;
              }
            }

            const linSpeed =
              attackingGroundTurret || distToHq <= HQ_RADIUS + 18
                ? 0
                : Math.hypot(e.vx, e.vz);
            const hdGoliath = this.hdModels.goliathPool[e.goliathSlotIdx];
            if (hdGoliath) {
              gm.group.visible = false;
              gm.fxWorldGroup.visible = false;
              hdGoliath.object.visible = true;
              hdGoliath.fxWorldGroup.visible = true;
              hdGoliath.syncExternalPose(e.x, e.z, e.yaw, dt, {
                aim: canFireGuns ? { x: aimX, y: aimY, z: aimZ } : null,
                gatling: canFireGuns,
                overT: triggerOverdrive ? 1.6 : -1,
                overdriveRelease: triggerOverdrive,
                swatT: -1,
                swatSide: 'R',
                drone: {
                  x: this.dronePos.x,
                  y: this.dronePos.y,
                  z: this.dronePos.z,
                },
              });
            } else {
              gm.syncExternalPose(
                dt,
                e.x,
                0,
                e.z,
                e.yaw,
                linSpeed,
                _vec3C,
                canFireGuns,
                triggerOverdrive
              );
            }
            continue;
          }
        }
      }

      if (
        e.type === 'carrier' ||
        e.type === 'sapper' ||
        e.type === 'manta' ||
        e.type === 'leviathan' ||
        e.type === 'goliath'
      ) {
        continue;
      }
      if (e.type === 'skitter' && e.skitterSlotIdx >= 0) continue;
      if (e.type === 'vanguard' && e.vanguardSlotIdx >= 0) continue;

      // Expressive animated mech stride / arachnid scuttle / realistic banked interceptor roll
      const deathScale = e.dying ? Math.max(0.01, e.deathTimer / 0.34) : 1;
      const gaitRoll =
        e.type === 'vanguard'
          ? Math.sin(e.bobPhase) * 0.09
          : e.type === 'skitter'
            ? Math.sin(e.bobPhase * 0.9) * 0.14
            : e.roll;
      const gaitPitch =
        e.dying
          ? (1 - deathScale) * 1.45
          : e.type === 'vanguard'
            ? 0.06 + Math.abs(Math.cos(e.bobPhase)) * 0.05
            : e.type === 'skitter'
              ? 0.08
              : -0.14;

      _dummy.position.set(e.x, e.y, e.z);
      _dummy.rotation.set(gaitPitch, e.yaw + Math.PI, gaitRoll, 'YXZ');
      _dummy.scale.setScalar(deathScale);
      _dummy.updateMatrix();

      // Dual-material coloring: dark sculpted obsidian armor + blazing neon core
      if (e.hitFlash > 0) {
        _colorArmor.setHex(0xffffff);
        _colorCore.setHex(0xffffff);
      } else if (e.empTimer > 0) {
        _colorArmor.setHex(isFlir ? 0xffe49c : 0x1b3650);
        _colorCore.setHex(isFlir ? 0xffffff : 0x26f0ff);
      } else if (isFlir) {
        _colorArmor.setHex(e.type === 'vanguard' ? 0xffe8b0 : 0xffaa44);
        _colorCore.setHex(0xffffff);
      } else {
        _colorArmor.setHex(
          e.type === 'vanguard'
            ? 0x222a38
            : e.type === 'wasp'
              ? 0x1b2434
              : 0x1f2533
        );
        _colorCore.setHex(
          e.type === 'vanguard'
            ? 0xff2244
            : e.type === 'wasp'
              ? 0xff5a2a
              : 0xff2a4b
        );
      }

      if (e.type === 'skitter' && e.skitterSlotIdx < 0 && skitterCount < MAX_SKITTERS) {
        this.skitterArmorMesh.setMatrixAt(skitterCount, _dummy.matrix);
        this.skitterArmorMesh.setColorAt(skitterCount, _colorArmor);
        this.skitterCoreMesh.setMatrixAt(skitterCount, _dummy.matrix);
        this.skitterCoreMesh.setColorAt(skitterCount, _colorCore);
        this.skitterWeakMesh.setMatrixAt(skitterCount, _dummy.matrix);
        skitterCount++;
      } else if (e.type === 'vanguard' && e.vanguardSlotIdx < 0 && vanguardCount < MAX_VANGUARDS) {
        this.vanguardArmorMesh.setMatrixAt(vanguardCount, _dummy.matrix);
        this.vanguardArmorMesh.setColorAt(vanguardCount, _colorArmor);
        this.vanguardCoreMesh.setMatrixAt(vanguardCount, _dummy.matrix);
        this.vanguardCoreMesh.setColorAt(vanguardCount, _colorCore);
        this.vanguardWeakMesh.setMatrixAt(vanguardCount, _dummy.matrix);
        vanguardCount++;
      } else if (e.type === 'wasp' && e.waspSlotIdx < 0 && waspCount < MAX_WASPS) {
        this.waspArmorMesh.setMatrixAt(waspCount, _dummy.matrix);
        this.waspArmorMesh.setColorAt(waspCount, _colorArmor);
        this.waspCoreMesh.setMatrixAt(waspCount, _dummy.matrix);
        this.waspCoreMesh.setColorAt(waspCount, _colorCore);
        this.waspWeakMesh.setMatrixAt(waspCount, _dummy.matrix);
        waspCount++;
      }
    }

    const syncTrio = (
      armor: THREE.InstancedMesh,
      core: THREE.InstancedMesh,
      weak: THREE.InstancedMesh,
      count: number
    ) => {
      armor.count = count;
      armor.instanceMatrix.needsUpdate = true;
      if (armor.instanceColor) armor.instanceColor.needsUpdate = true;
      core.count = count;
      core.instanceMatrix.needsUpdate = true;
      if (core.instanceColor) core.instanceColor.needsUpdate = true;
      weak.count = count;
      weak.instanceMatrix.needsUpdate = true;
    };

    syncTrio(
      this.skitterArmorMesh,
      this.skitterCoreMesh,
      this.skitterWeakMesh,
      skitterCount
    );
    syncTrio(
      this.vanguardArmorMesh,
      this.vanguardCoreMesh,
      this.vanguardWeakMesh,
      vanguardCount
    );
    syncTrio(
      this.waspArmorMesh,
      this.waspCoreMesh,
      this.waspWeakMesh,
      waspCount
    );
  }

  private damageEnemy(
    idx: number,
    amount: number,
    hitPos?: { x: number; y: number; z: number }
  ): void {
    const e = this.enemies[idx];
    if (!e || !e.active || e.dying) return;

    const spec = ENEMY_SPECS[e.type];
    let finalDamage = amount;
    let isWeakPointCrit = false;

    if (hitPos) {
      let wx = e.x;
      let wy = e.y + spec.weakPointOffsetY;
      let wz = e.z;
      if (e.type === 'carrier' && e.carrierSlotIdx >= 0) {
        this.carrierPool[e.carrierSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      } else if (e.type === 'wasp' && e.waspSlotIdx >= 0) {
        this.waspPool[e.waspSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      } else if (e.type === 'sapper' && e.sapperSlotIdx >= 0) {
        this.sapperPool[e.sapperSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      } else if (e.type === 'skitter' && e.skitterSlotIdx >= 0) {
        this.skitterPool[e.skitterSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      } else if (e.type === 'vanguard' && e.vanguardSlotIdx >= 0) {
        this.vanguardPool[e.vanguardSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      } else if (e.type === 'manta' && e.mantaSlotIdx >= 0) {
        this.mantaPool[e.mantaSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      } else if (e.type === 'leviathan' && e.leviathanSlotIdx >= 0) {
        this.leviathanPool[e.leviathanSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      } else if (e.type === 'goliath' && e.goliathSlotIdx >= 0) {
        this.goliathPool[e.goliathSlotIdx].getWeakPointWorldPosition(_vec3B);
        wx = _vec3B.x;
        wy = _vec3B.y;
        wz = _vec3B.z;
      }
      const res = evaluateWeakPointHit(
        hitPos.x,
        hitPos.y,
        hitPos.z,
        wx,
        wy,
        wz,
        spec.weakPointRadius,
        amount
      );
      finalDamage = res.damage;
      isWeakPointCrit = res.isCritical;
    }

    e.hp -= finalDamage;
    e.hitFlash = isWeakPointCrit ? 0.13 : 0.08;
    if (e.type === 'carrier' && e.carrierSlotIdx >= 0) {
      this.carrierPool[e.carrierSlotIdx].triggerHitFlash();
      this.hdModels.carrierPool[e.carrierSlotIdx]?.triggerHitFlash();
    } else if (e.type === 'wasp' && e.waspSlotIdx >= 0) {
      this.waspPool[e.waspSlotIdx].triggerHitFlash();
      this.hdModels.waspPool[e.waspSlotIdx]?.triggerHitFlash();
    } else if (e.type === 'sapper' && e.sapperSlotIdx >= 0) {
      this.sapperPool[e.sapperSlotIdx].triggerHitFlash();
      this.hdModels.sapperPool[e.sapperSlotIdx]?.triggerHitFlash();
    } else if (e.type === 'skitter' && e.skitterSlotIdx >= 0) {
      this.skitterPool[e.skitterSlotIdx].triggerHitFlash();
      this.hdModels.skitterPool[e.skitterSlotIdx]?.triggerHitFlash();
    } else if (e.type === 'vanguard' && e.vanguardSlotIdx >= 0) {
      this.vanguardPool[e.vanguardSlotIdx].triggerHitFlash();
      this.hdModels.vanguardPool[e.vanguardSlotIdx]?.triggerHitFlash();
    } else if (e.type === 'manta' && e.mantaSlotIdx >= 0) {
      this.mantaPool[e.mantaSlotIdx].triggerHitFlash();
      this.hdModels.mantaPool[e.mantaSlotIdx]?.triggerHitFlash();
    } else if (e.type === 'leviathan' && e.leviathanSlotIdx >= 0) {
      this.leviathanPool[e.leviathanSlotIdx].triggerHitFlash();
      this.hdModels.leviathanPool[e.leviathanSlotIdx]?.triggerHitFlash();
    } else if (e.type === 'goliath' && e.goliathSlotIdx >= 0) {
      this.goliathPool[e.goliathSlotIdx].triggerHitFlash();
      this.hdModels.goliathPool[e.goliathSlotIdx]?.triggerHitFlash();
    }

    if (isWeakPointCrit && hitPos) {
      this.spawnParticleBurst(
        hitPos.x,
        hitPos.y,
        hitPos.z,
        8,
        0xffe875,
        24,
        true
      );
    }

    if (e.hp <= 0) {
      e.dying = true;
      e.deathTimer =
        e.type === 'goliath' ? 0.85 : e.type === 'carrier' ? 0.55 : 0.34;
      this.kills += 1;
      this.killsScore += spec.scoreValue;
      this.energy += spec.energyReward;

      const isGoliath = e.type === 'goliath';
      const isCarrier = e.type === 'carrier';
      const isHeavy =
        e.type === 'vanguard' || e.type === 'leviathan' || isCarrier || isGoliath;
      if (isHeavy) {
        this.hitstopTimer = Math.max(
          this.hitstopTimer,
          isGoliath ? 0.11 : isCarrier ? 0.065 : 0.045
        );
        this.cameraTrauma = Math.min(
          1,
          this.cameraTrauma + (isGoliath ? 0.85 : isCarrier ? 0.55 : 0.36)
        );
      }
      this.audio.playExplosion(
        isGoliath ? 2.0 : isCarrier ? 1.65 : isHeavy ? 1.35 : 0.65
      );

      this.spawnParticleBurst(
        e.x,
        e.y + (isGoliath ? 14 : isCarrier ? 2 : isHeavy ? 8 : 3),
        e.z,
        isGoliath ? 64 : isCarrier ? 48 : isHeavy ? 32 : 14,
        isHeavy ? 0xff7a1a : 0xff4b2b,
        isGoliath ? 78 : isCarrier ? 64 : isHeavy ? 46 : 26,
        true
      );
      this.spawnParticleBurst(
        e.x,
        e.y + (isGoliath ? 16 : isCarrier ? 4 : isHeavy ? 10 : 4),
        e.z,
        isGoliath ? 32 : isCarrier ? 22 : isHeavy ? 14 : 6,
        0xffe49c,
        isGoliath ? 52 : isCarrier ? 38 : isHeavy ? 26 : 16,
        true
      );
      if (isGoliath) {
        this.spawnShockwave(e.x, 2.5, e.z, 72, 0.95, false);
        this.spawnShockwave(e.x, 8.0, e.z, 46, 0.62, false);
        this.radioBanner =
          'BOSS COLOSSE GOLIATH NEUTRALISÉ ! +300⚡ Énergie tactique récupérée.';
        this.radioTimer = 5.5;
      } else if (isCarrier) {
        this.spawnShockwave(e.x, Math.max(3, e.y), e.z, 46, 0.75, false);
        this.spawnShockwave(e.x, Math.max(4, e.y + 2), e.z, 26, 0.42, false);
        this.radioBanner = 'CARRIER OBSIDIAN ABATTU ! +85⚡ Énergie tactique récupérée.';
        this.radioTimer = 4.2;
      } else if (isHeavy) {
        this.spawnShockwave(e.x, 1.5, e.z, 28, 0.56, false);
        this.spawnShockwave(e.x, 2.2, e.z, 16, 0.34, false);
      } else {
        this.spawnShockwave(e.x, 1.1, e.z, 9.5, 0.28, false);
      }
    }
  }

  private applyHqDamage(
    amount: number,
    hitX: number,
    hitY: number,
    hitZ: number
  ): void {
    if (this.phase !== 'wave') return;
    this.hqHp = Math.max(0, this.hqHp - amount);
    this.hqVisuals.triggerImpact();
    this.audio.playHqDamage();
    this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.18);
    this.spawnParticleBurst(hitX, hitY, hitZ, 7, 0x00f0ff, 18, true);

    if (this.hqHp <= 0 && this.defeatDelayTimer === 0) {
      this.defeatDelayTimer = 0.55;
      this.cameraTrauma = 0.85;
      this.spawnShockwave(0, 4, 0, HQ_RADIUS * 1.8, 0.65, false);
      this.spawnParticleBurst(0, 12, 0, 38, 0xff4040, 52, true);
    }
  }

  // ==================== PROJECTILES, PLASMA BEAMS, PARTICLES & SHOCKWAVES ====================

  private spawnBeamStreak(
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    duration = 0.14
  ): void {
    const beam = this.beams.find((b) => !b.active);
    if (!beam) return;
    _vec3B.set(x2 - x1, y2 - y1, z2 - z1);
    const len = _vec3B.length();
    if (len < 1) return;

    beam.active = true;
    beam.life = 0;
    beam.maxLife = duration;
    beam.mesh.position.set((x1 + x2) * 0.5, (y1 + y2) * 0.5, (z1 + z2) * 0.5);
    beam.mesh.scale.set(1, len, 1);
    beam.mesh.quaternion.setFromUnitVectors(_upAxis, _vec3B.normalize());
    beam.mat.color.setHex(this.opticalMode === 'flir' ? 0xffffff : 0x38f6ff);
    beam.mat.opacity = 0.92;
    beam.mesh.visible = true;
  }

  private updateBeams(dt: number): void {
    for (const b of this.beams) {
      if (!b.active) continue;
      b.life += dt;
      if (b.life >= b.maxLife) {
        b.active = false;
        b.mesh.visible = false;
        continue;
      }
      const t = b.life / b.maxLife;
      b.mat.opacity = (1 - t) * 0.92;
      const w = 1 - t * 0.5;
      b.mesh.scale.x = w;
      b.mesh.scale.z = w;
    }
  }

  private spawnProjectile(
    config: Omit<ProjectileEntity, 'active' | 'life'>
  ): void {
    const p = this.projectiles.find((item) => !item.active);
    if (!p) return;
    p.active = true;
    p.life = 0;
    p.kind = config.kind;
    p.x = config.x;
    p.y = config.y;
    p.z = config.z;
    p.vx = config.vx;
    p.vy = config.vy;
    p.vz = config.vz;
    p.targetEnemyIdx = config.targetEnemyIdx;
    p.targetX = config.targetX;
    p.targetY = config.targetY;
    p.targetZ = config.targetZ;
    p.damage = config.damage;
    p.splashRadius = config.splashRadius;
    p.applyEmp = config.applyEmp;
    p.maxLife = config.maxLife;
  }

  private updateProjectiles(dt: number): void {
    let count = 0;
    const isFlir = this.opticalMode === 'flir';

    for (const p of this.projectiles) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        continue;
      }

      if (p.kind === 'enemy-mortar') {
        p.vy -= 92 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.y <= 1.2) {
          // Detonate hostile Vanguard mortar shell on ground defenses or HQ
          const rSq = p.splashRadius * p.splashRadius;
          for (let ti = this.turrets.length - 1; ti >= 0; ti--) {
            const t = this.turrets[ti];
            const dSq = (t.x - p.x) ** 2 + (t.z - p.z) ** 2;
            if (dSq <= rSq) {
              this.damageTurret(ti, p.damage);
            }
          }
          if (Math.hypot(p.x, p.z) <= HQ_RADIUS + p.splashRadius * 0.75) {
            this.applyHqDamage(p.damage * 0.65, p.x, 2.5, p.z);
          }
          this.spawnShockwave(p.x, 1.3, p.z, p.splashRadius, 0.45, false);
          this.spawnParticleBurst(p.x, 2.0, p.z, 18, 0xff3c1f, 32, true);
          this.audio.playExplosion(0.72);
          p.active = false;
          continue;
        }
      } else if (p.kind === 'enemy-bullet') {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        let hitDefense = false;
        for (let ti = this.turrets.length - 1; ti >= 0; ti--) {
          const t = this.turrets[ti];
          const dx = t.x - p.x;
          const dz = t.z - p.z;
          if (dx * dx + dz * dz < 42) {
            this.damageTurret(ti, p.damage);
            hitDefense = true;
            break;
          }
        }
        if (!hitDefense && Math.hypot(p.x, p.z) <= HQ_RADIUS + 4) {
          this.applyHqDamage(p.damage * 0.6, p.x, Math.max(2, p.y), p.z);
          hitDefense = true;
        }
        if (hitDefense || p.y <= 0.6) {
          this.spawnParticleBurst(p.x, Math.max(1.2, p.y), p.z, 4, 0xff3b24, 16, true);
          p.active = false;
          continue;
        }
      } else if (p.kind === 'mortar') {
        p.vy -= 115 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.y <= 1.2) {
          this.detonateSplash(
            p.x,
            1.2,
            p.z,
            p.splashRadius,
            p.damage,
            p.applyEmp
          );
          p.active = false;
          continue;
        }
      } else if (p.kind === 'missile') {
        if (p.targetEnemyIdx >= 0) {
          const target = this.enemies[p.targetEnemyIdx];
          if (target.active && !target.dying) {
            p.targetX = target.x;
            p.targetY = target.y + (target.type === 'vanguard' ? 8 : 3);
            p.targetZ = target.z;
          }
        }
        const dx = p.targetX - p.x;
        const dy = p.targetY - p.y;
        const dz = p.targetZ - p.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 6.8) {
          this.detonateSplash(
            p.x,
            Math.max(1.2, p.y),
            p.z,
            p.splashRadius,
            p.damage,
            false
          );
          p.active = false;
          continue;
        }
        const desiredSpeed = 152;
        const steer = Math.min(1, dt * 7.0);
        p.vx += ((dx / (dist || 1)) * desiredSpeed - p.vx) * steer;
        p.vy += ((dy / (dist || 1)) * desiredSpeed - p.vy) * steer;
        p.vz += ((dz / (dist || 1)) * desiredSpeed - p.vz) * steer;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;

        if (p.targetEnemyIdx >= 0) {
          const target = this.enemies[p.targetEnemyIdx];
          if (target.active && !target.dying) {
            const tSpec = ENEMY_SPECS[target.type];
            const hitRadiusSq = (tSpec.radius + 3.8) * (tSpec.radius + 3.8);
            const dx = target.x - p.x;
            const dy = target.y + tSpec.weakPointOffsetY - p.y;
            const dz = target.z - p.z;
            if (dx * dx + dy * dy + dz * dz < hitRadiusSq) {
              this.damageEnemy(p.targetEnemyIdx, p.damage, {
                x: p.x,
                y: p.y,
                z: p.z,
              });
              this.spawnParticleBurst(p.x, p.y, p.z, 3, 0x00f0ff, 15, true);
              p.active = false;
              continue;
            }
          }
        }
      }

      if (count < MAX_PROJECTILES) {
        _dummy.position.set(p.x, p.y, p.z);
        const speed = Math.hypot(p.vx, p.vy, p.vz) || 1;
        _vec3A.set(p.vx / speed, p.vy / speed, p.vz / speed);
        _dummy.lookAt(p.x + _vec3A.x, p.y + _vec3A.y, p.z + _vec3A.z);

        if (p.kind === 'enemy-mortar') {
          _dummy.scale.set(1.65, 1.65, 2.75);
          _colorScratch.setHex(isFlir ? 0xffffff : 0xff451f);
        } else if (p.kind === 'enemy-bullet') {
          _dummy.scale.set(0.56, 0.56, 4.4);
          _colorScratch.setHex(isFlir ? 0xffe08a : 0xff2a4b);
        } else if (p.kind === 'mortar') {
          _dummy.scale.set(1.7, 1.7, 2.8);
          _colorScratch.setHex(
            isFlir ? 0xffffff : p.applyEmp ? 0x38e8ff : 0xffb800
          );
        } else if (p.kind === 'missile') {
          _dummy.scale.set(1.15, 1.15, 4.8);
          _colorScratch.setHex(isFlir ? 0xffffff : 0x9cf8ff);
        } else if (p.kind === 'plasma') {
          _dummy.scale.set(0.7, 0.7, 5.6);
          _colorScratch.setHex(isFlir ? 0xffd27a : 0x00f0ff);
        } else {
          _dummy.scale.set(0.48, 0.48, 4.0);
          _colorScratch.setHex(isFlir ? 0xffb85c : 0x4df6ff);
        }
        _dummy.updateMatrix();
        this.projectileMesh.setMatrixAt(count, _dummy.matrix);
        this.projectileMesh.setColorAt(count, _colorScratch);
        count++;
      }
    }

    this.projectileMesh.count = count;
    if (count > 0 || this.prevProjectileCount > 0) {
      this.projectileMesh.instanceMatrix.needsUpdate = true;
      if (this.projectileMesh.instanceColor) {
        this.projectileMesh.instanceColor.needsUpdate = true;
      }
    }
    this.prevProjectileCount = count;
  }

  private detonateSplash(
    x: number,
    y: number,
    z: number,
    radius: number,
    damage: number,
    applyEmp: boolean
  ): void {
    const rSq = radius * radius;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.dying) continue;
      const dx = e.x - x;
      const dz = e.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= rSq) {
        const falloff = 1 - Math.sqrt(dSq) / (radius * 1.45);
        if (applyEmp) {
          e.empTimer = Math.max(e.empTimer, 3.5);
        }
        this.damageEnemy(i, damage * Math.max(0.4, falloff));
      }
    }

    this.audio.playExplosion(1.15);
    this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.28);
    // Double concentric shockwave ring + blazing thermal fireball burst
    this.spawnShockwave(x, Math.max(1.2, y), z, radius * 1.12, 0.54, applyEmp);
    this.spawnShockwave(x, Math.max(1.8, y + 0.6), z, radius * 0.65, 0.32, applyEmp);
    this.spawnParticleBurst(
      x,
      Math.max(2, y),
      z,
      26,
      applyEmp ? 0x38e8ff : 0xff8c1a,
      40,
      true
    );
    this.spawnParticleBurst(
      x,
      Math.max(3, y + 1),
      z,
      10,
      applyEmp ? 0xb8f8ff : 0xfff0b5,
      22,
      true
    );
  }

  private spawnShockwave(
    x: number,
    y: number,
    z: number,
    maxRadius: number,
    maxLife: number,
    isEmp: boolean
  ): void {
    const sw = this.shockwaves.find((s) => !s.active);
    if (!sw) return;
    sw.active = true;
    sw.life = 0;
    sw.maxLife = maxLife;
    sw.maxRadius = maxRadius;
    sw.isEmp = isEmp;
    sw.mesh.position.set(x, y, z);
    sw.mesh.scale.setScalar(1);
    sw.mesh.visible = true;
    sw.mat.opacity = 0.92;
    sw.mat.color.setHex(
      this.opticalMode === 'flir'
        ? 0xffffff
        : isEmp
          ? 0x00f0ff
          : 0xffb800
    );
  }

  private updateShockwaves(dt: number): void {
    for (const sw of this.shockwaves) {
      if (!sw.active) continue;
      sw.life += dt;
      if (sw.life >= sw.maxLife) {
        sw.active = false;
        sw.mesh.visible = false;
        continue;
      }
      const t = sw.life / sw.maxLife;
      const eased = 1 - Math.pow(1 - t, 3);
      sw.mesh.scale.setScalar(Math.max(1, eased * sw.maxRadius));
      sw.mat.opacity = (1 - t) * 0.88;
    }
  }

  private spawnParticleBurst(
    x: number,
    y: number,
    z: number,
    count: number,
    colorHex: number,
    speed: number,
    isHot: boolean
  ): void {
    let spawned = 0;
    for (const pt of this.particles) {
      if (pt.active) continue;
      pt.active = true;
      pt.x = x;
      pt.y = y;
      pt.z = z;
      const theta = Math.random() * Math.PI * 2;
      const elev = (Math.random() * 0.8 + 0.15) * speed;
      const horiz = (Math.random() * 0.7 + 0.3) * speed;
      pt.vx = Math.cos(theta) * horiz;
      pt.vy = elev;
      pt.vz = Math.sin(theta) * horiz;
      pt.life = 0;
      pt.maxLife = 0.28 + Math.random() * 0.36;
      pt.size = 0.75 + Math.random() * 1.5;
      pt.color.setHex(colorHex);
      pt.isHot = isHot;
      spawned++;
      if (spawned >= count) break;
    }
  }

  private updateParticles(dt: number): void {
    let count = 0;
    const isFlir = this.opticalMode === 'flir';

    for (const pt of this.particles) {
      if (!pt.active) continue;
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        pt.active = false;
        continue;
      }
      pt.vy -= 42 * dt;
      pt.x += pt.vx * dt;
      pt.y = Math.max(0.4, pt.y + pt.vy * dt);
      pt.z += pt.vz * dt;

      if (count < MAX_PARTICLES) {
        const s = pt.size * (1 - pt.life / pt.maxLife);
        _dummy.position.set(pt.x, pt.y, pt.z);
        _dummy.rotation.set(pt.life * 6, pt.life * 4, 0);
        _dummy.scale.setScalar(Math.max(0.05, s));
        _dummy.updateMatrix();
        this.particleMesh.setMatrixAt(count, _dummy.matrix);
        if (isFlir && pt.isHot) {
          _colorScratch.setHex(
            pt.life < pt.maxLife * 0.45 ? 0xffffff : 0xff7b1a
          );
        } else {
          _colorScratch.copy(pt.color);
        }
        this.particleMesh.setColorAt(count, _colorScratch);
        count++;
      }
    }

    this.particleMesh.count = count;
    if (count > 0 || this.prevParticleCount > 0) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) {
        this.particleMesh.instanceColor.needsUpdate = true;
      }
    }
    this.prevParticleCount = count;
  }

  private countAliveEnemies(): number {
    let n = 0;
    for (const e of this.enemies) {
      if (e.active && !e.dying) n++;
    }
    return n;
  }

  private countRemainingWaveEnemies(): number {
    let pending = 0;
    for (const s of this.scheduledSpawns) {
      if (!s.spawned) pending++;
    }
    return pending + this.countAliveEnemies();
  }

  private buildRadarEntities(): RadarPoint[] {
    const out: RadarPoint[] = [];
    for (const t of this.turrets) {
      out.push({ x: t.x, z: t.z, kind: t.type });
    }
    for (const e of this.enemies) {
      if (!e.active || e.dying) continue;
      out.push({ x: e.x, z: e.z, kind: e.type });
    }
    return out;
  }

  private pushHud(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastHudPush < 110) return;
    this.lastHudPush = now;

    const currentScore = calculateFinalScore({
      killsScore: this.killsScore,
      hqHp: this.hqHp,
      energyRemaining: this.energy,
      waveReached: this.currentWaveIdx + 1,
      victory: this.phase === 'victory',
    });

    const zoomFactor =
      Math.round((CAMERA_LIMITS.defaultDistance / this.camDistance) * 10) / 10;

    const bossEntity = this.enemies.find(
      (e) => e.active && !e.dying && e.type === 'goliath'
    );
    const activeBoss = bossEntity
      ? {
          name: 'Goliath',
          hp: Math.max(0, Math.round(bossEntity.hp)),
          maxHp: Math.round(bossEntity.maxHp),
          phase2: bossEntity.hp <= bossEntity.maxHp * 0.5,
        }
      : null;

    this.onHudUpdate({
      phase: this.phase,
      opticalMode: this.opticalMode,
      cameraMode: this.cameraMode,
      cameraFollowSpeed: this.cameraFollowSpeed,
      graphicsQuality: this.graphicsQuality,
      wave: this.currentWaveIdx + 1,
      totalWaves: TOTAL_WAVES,
      hqHp: Math.round(this.hqHp),
      hqMaxHp: HQ_MAX_HP,
      energy: Math.round(this.energy),
      timerSeconds: this.phase === 'prep' ? this.prepTimer : this.waveElapsed,
      enemiesRemaining: this.countRemainingWaveEnemies(),
      kills: this.kills,
      score: currentScore,
      selectedTurret: this.selectedTurret,
      missileCooldown: this.missileCooldown,
      missileMaxCooldown: DRONE_BASE_STATS.missileCooldown,
      empCooldown: this.empCooldown,
      empMaxCooldown: DRONE_BASE_STATS.empCooldown,
      upgradeChoices: this.upgradeChoices,
      appliedUpgrades: this.modifiers.appliedUpgrades,
      radioBanner: this.radioTimer > 0 ? this.radioBanner : null,
      muted: this.audio.isMuted(),
      tilesLoaded: this.tilesLoaded,
      attributions: this.attributions,
      location: this.location,
      cameraAltitude: Math.round(this.camAltitude),
      cameraHeading: yawToHeadingDegrees(this.camYaw),
      cameraPitchDeg: Math.round((this.camPitch * 180) / Math.PI),
      cameraZoomFactor: zoomFactor,
      radarDrone: { x: this.dronePos.x, z: this.dronePos.z },
      radarFocus: { x: this.camFocus.x, z: this.camFocus.z },
      radarEntities: this.buildRadarEntities(),
      activeBoss,
      runSummary: this.runSummary,
    });
  }

  // ==================== RENDER LOOP WITH SOFTWARE-WEBGL PACING ====================

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 60);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 60);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private readonly tick = (): void => {
    if (this.disposed) return;

    // Skip simulation & GPU draws while browser tab is hidden to save battery & CPU
    if (this.tabHidden) {
      this.frameId = window.setTimeout(this.tick, 250);
      return;
    }

    const now = performance.now();
    const rawDt = Math.max(0.001, (now - this.lastTimestamp) / 1000);
    this.lastTimestamp = now;
    const dt = Math.min(rawDt, 0.05);
    this.elapsedSeconds += dt;
    this.opticalUniforms.uTime.value = this.elapsedSeconds;

    if (this.radioTimer > 0) {
      this.radioTimer = Math.max(0, this.radioTimer - dt);
    }

    const isSimRunning = this.phase === 'prep' || this.phase === 'wave';

    if (isSimRunning) {
      this.totalRunSeconds += dt;
      this.updatePlacementRaycast(false);
    }

    let simDt = dt;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
      simDt = 0;
    }

    if (this.phase === 'prep') {
      this.prepTimer = Math.max(0, this.prepTimer - simDt);
      if (this.prepTimer <= 0) {
        this.beginWavePhase();
      }
    }

    if (this.defeatDelayTimer > 0) {
      this.defeatDelayTimer -= dt;
      if (this.defeatDelayTimer <= 0) {
        this.finishRun('defeat');
      }
    }

    if (this.phase === 'title' || isSimRunning) {
      this.updateCameraTransform(dt);
      this.updateApproachArrows();
      this.updateDrone(simDt);
      if (isSimRunning) {
        this.updateWaveSpawns(simDt);
        this.updateTurrets(simDt);
        this.updateEnemies(simDt);
        this.updateProjectiles(simDt);
        this.updateBeams(dt);
        this.updateShockwaves(dt);
        this.updateParticles(dt);
      }
    }

    if (this.phase !== 'paused') {
      this.hqVisuals.update(
        dt,
        this.elapsedSeconds,
        this.hqHp / HQ_MAX_HP,
        this.opticalMode === 'flir'
      );
      this.hdModels.relayTower?.update(
        dt,
        this.hqHp / HQ_MAX_HP,
        this.opticalMode === 'flir'
      );
      this.parisWorld.update(
        this.elapsedSeconds,
        this.opticalUniforms.uOpticalMode.value
      );
      this.tilesManager.update(this.camera, this.renderer, this.elapsedSeconds);
      if (!this.streetCorridorsBaked && this.tilesManager.isGroundCalibrated()) {
        this.tryBakeMapStreetCorridors();
      }
    }

    if (this.postFx) {
      this.postFx.render(dt);
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    // Only stream throttled React HUD updates during active gameplay (zero idle re-renders on title/pause)
    if (isSimRunning) {
      this.pushHud(false);
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);

    const dom = this.renderer.domElement;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('wheel', this.onWheel);
    dom.removeEventListener('contextmenu', this.onContextMenu);

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    for (const c of this.carrierPool) {
      c.dispose();
    }
    for (const w of this.waspPool) {
      w.dispose();
    }
    for (const s of this.sapperPool) {
      s.dispose();
    }
    for (const sk of this.skitterPool) {
      sk.dispose();
    }
    for (const vg of this.vanguardPool) {
      vg.dispose();
    }
    for (const mm of this.mantaPool) {
      mm.dispose();
    }
    for (const lv of this.leviathanPool) {
      lv.dispose();
    }
    for (const g of this.goliathPool) {
      g.dispose();
    }
    this.hdModels.dispose();
    this.envTextures.night.dispose();
    this.envTextures.flir.dispose();
    this.envTextures.day.dispose();
    this.postFx?.dispose();
    this.tilesManager.dispose();
    this.parisWorld.dispose();
    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
