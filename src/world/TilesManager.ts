import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import { GoogleCloudAuthPlugin } from '3d-tiles-renderer/core/plugins';
import {
  GLTFExtensionsPlugin,
  ReorientationPlugin,
} from '3d-tiles-renderer/plugins';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import {
  acceleratedRaycast,
  computeBoundsTree,
  disposeBoundsTree,
} from 'three-mesh-bvh';
import { PARIS_CENTER, formatTileAttributions } from '../game/rules';
import {
  type ElevationGridConfig,
  getGridDimension,
  gridToWorld,
} from '../game/streetPathfinding';
import {
  type OpticalUniforms,
  patchCityMaterialForOpticalMode,
} from './OpticalShaders';
import {
  type CalibrationStage,
  computeRobustGroundY,
  estimateInitialEllipsoidHeight,
  getTargetCalibrationStage,
  getTileLodSettings,
} from './tileCalibration';

// Enable three-mesh-bvh accelerated raycasting on Three.js BufferGeometry & Mesh
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export interface TilesManagerOptions {
  apiKey: string;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  opticalUniforms: OpticalUniforms;
  isSoftwareGl: boolean;
  onStatusChange?: (status: {
    loaded: boolean;
    attributions: string;
    loadedTileCount: number;
  }) => void;
}

/**
 * Manages Google Maps Photorealistic 3D Tiles via 3d-tiles-renderer,
 * reoriented into local ENU meters (+X East, -Z North, +Y Up) centered on Paris — Tour Eiffel
 * or dynamically relocated to any geolocated neighborhood or public square on Earth.
 */
export class TilesManager {
  public readonly group = new THREE.Group();
  private tiles: TilesRenderer | null = null;
  private dracoLoader: DRACOLoader | null = null;
  private loadedTileCount = 0;
  private visibleReady = false;
  private calibrationStage: CalibrationStage = 0;
  private groundOffsetY = 0;
  private lastCalibrationAttempt = 0;
  private lastAttributionPoll = 0;
  private currentAttribution = '';
  private failed = false;
  private isDefaultParis = true;
  private currentLat: number = PARIS_CENTER.lat;
  private currentLng: number = PARIS_CENTER.lng;
  private currentInitialHeight = 78;
  private readonly apiKey: string;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly isSoftwareGl: boolean;
  private readonly maxTileAnisotropy: number;
  private readonly raycaster = new THREE.Raycaster();
  private readonly rayOrigin = new THREE.Vector3();
  private readonly rayDown = new THREE.Vector3(0, -1, 0);
  private readonly onStatusChange?: TilesManagerOptions['onStatusChange'];
  private readonly opticalUniforms: OpticalUniforms;
  private graphicsQuality: 'balanced' | 'ultra' = 'ultra';
  private lastResW = -1;
  private lastResH = -1;
  private lastResDpr = -1;
  private readonly sizeScratch = new THREE.Vector2();

  constructor(options: TilesManagerOptions) {
    this.group.name = 'Google3DTilesRoot';
    this.apiKey = options.apiKey?.trim() ?? '';
    this.camera = options.camera;
    this.renderer = options.renderer;
    this.isSoftwareGl = options.isSoftwareGl;
    this.maxTileAnisotropy = Math.min(
      12,
      Math.max(1, options.renderer.capabilities.getMaxAnisotropy())
    );
    this.opticalUniforms = options.opticalUniforms;
    this.onStatusChange = options.onStatusChange;

    options.scene.add(this.group);

    if (!this.apiKey || this.apiKey === 'MY_GOOGLE_MAPS_API_KEY') {
      this.failed = true;
      return;
    }

    // Local Draco decoder bundled in public/draco/ (zero external CDN dependency)
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    this.dracoLoader = dracoLoader;

    this.mountTilesAt(PARIS_CENTER.lat, PARIS_CENTER.lng, 78, true);
  }

  /**
   * Relocates Google Maps Photorealistic 3D Tiles to any (lat, lng) on Earth,
   * disposing prior tile geometry and recalibrating street/plaza ground elevation to y = 0.
   */
  public setLocation(
    lat: number,
    lng: number,
    altitude?: number | null
  ): void {
    if (!this.apiKey || this.apiKey === 'MY_GOOGLE_MAPS_API_KEY') return;
    if (
      Math.abs(lat - this.currentLat) < 0.0001 &&
      Math.abs(lng - this.currentLng) < 0.0001 &&
      this.tiles
    ) {
      return;
    }

    const isParis =
      Math.abs(lat - PARIS_CENTER.lat) < 0.001 &&
      Math.abs(lng - PARIS_CENTER.lng) < 0.001;
    const initialHeight = estimateInitialEllipsoidHeight(
      lat,
      lng,
      altitude,
      isParis
    );

    this.mountTilesAt(lat, lng, initialHeight, isParis);
  }

  private mountTilesAt(
    lat: number,
    lng: number,
    initialHeight: number,
    isParis: boolean
  ): void {
    if (this.tiles) {
      this.group.remove(this.tiles.group);
      this.tiles.dispose();
      this.tiles = null;
    }

    this.currentLat = lat;
    this.currentLng = lng;
    this.currentInitialHeight = initialHeight;
    this.isDefaultParis = isParis;
    this.loadedTileCount = 0;
    this.visibleReady = false;
    this.calibrationStage = 0;
    this.groundOffsetY = 0;
    this.group.position.y = 0;
    this.lastCalibrationAttempt = 0;
    this.lastAttributionPoll = 0;
    this.lastResW = -1;
    this.lastResH = -1;
    this.lastResDpr = -1;
    this.currentAttribution = '';
    this.failed = false;

    try {
      const tiles = new TilesRenderer();
      // Mandatory Google Maps Platform solution attribution header
      tiles.fetchOptions = {
        headers: {
          'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
        },
      };

      // Tune errorTarget, LRU cache, and Draco parse concurrency for crisp photorealistic
      // street/plaza architecture at smooth 60 FPS on WebGL.
      const lod = getTileLodSettings(this.graphicsQuality, this.isSoftwareGl);
      tiles.errorTarget = lod.errorTarget;
      tiles.accelerateRaycast = false;
      tiles.loadSiblings = false;
      tiles.lruCache.minSize = lod.lruMinSize;
      tiles.lruCache.maxSize = lod.lruMaxSize;
      const dlQueue = tiles.downloadQueue as unknown as {
        maxJobsPerOrigin?: number;
      };
      if ('maxJobsPerOrigin' in dlQueue) {
        dlQueue.maxJobsPerOrigin = lod.downloadMaxJobs;
      }
      tiles.parseQueue.maxJobs = lod.parseMaxJobs;

      // Official GoogleCloudAuthPlugin (handles 3-hour session tokens & per-tile copyright)
      tiles.registerPlugin(
        new GoogleCloudAuthPlugin({
          apiToken: this.apiKey,
          autoRefreshToken: true,
          useRecommendedSettings: false,
        })
      );

      // Reorient WGS84 ECEF tiles into local meters centered on target (lat, lng).
      // azimuth: Math.PI aligns +X = East, -Z = North, +Y = Up (matching Three.js world & corridors).
      tiles.registerPlugin(
        new ReorientationPlugin({
          lat: lat * THREE.MathUtils.DEG2RAD,
          lon: lng * THREE.MathUtils.DEG2RAD,
          height: initialHeight,
          azimuth: Math.PI,
          recenter: true,
        })
      );

      if (this.dracoLoader) {
        tiles.registerPlugin(
          new GLTFExtensionsPlugin({
            dracoLoader: this.dracoLoader,
            rtc: true,
            autoDispose: false,
          })
        );
      }

      tiles.addEventListener('load-model', (event: { scene: THREE.Object3D }) => {
        this.loadedTileCount += 1;
        event.scene.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.receiveShadow = true;
            child.castShadow = false;
            if (child.geometry && !child.geometry.boundsTree) {
              try {
                child.geometry.computeBoundsTree();
              } catch {
                // Skip degenerate geometries
              }
            }
            const mats = Array.isArray(child.material)
              ? child.material
              : [child.material];
            for (const mat of mats) {
              if (!mat) continue;
              // Boost anisotropic filtering so oblique aerial views of public squares,
              // cobblestone plazas, and building facades stay razor-sharp instead of smeared!
              const map = (mat as THREE.MeshBasicMaterial).map;
              if (map && map.anisotropy < this.maxTileAnisotropy) {
                map.anisotropy = this.maxTileAnisotropy;
                map.needsUpdate = true;
              }
              patchCityMaterialForOpticalMode(mat, this.opticalUniforms, true);
            }
          }
        });
      });

      tiles.addEventListener('load-error', (event: { url?: string }) => {
        const failedUrl = typeof event?.url === 'string' ? event.url : '';
        if (this.loadedTileCount === 0 && failedUrl.includes('root.json')) {
          this.failed = true;
        }
      });

      tiles.setCamera(this.camera);
      tiles.setResolutionFromRenderer(this.camera, this.renderer);

      this.tiles = tiles;
      this.group.add(tiles.group);
      this.emitStatus();
    } catch {
      this.failed = true;
    }
  }

  /**
   * Checks whether high-detail 3D tiles are actively visible in the frustum,
   * and executes progressive 3-stage ground calibration:
   * - Stage 1 (Coarse Instant): triggers on the very first loaded tile so high-altitude cities
   *   (e.g. Madrid +700m, Lyon +220m, Geneva +450m) snap immediately into camera view.
   * - Stage 2 (Detailed Lock): snaps plaza/street floor cleanly when geometricError < 22.
   * - Stage 3 (Ultra-Fine Plaza Lock): final precision alignment when geometricError < 7.
   */
  private checkReadinessAndCalibrate(nowSec: number): void {
    if (!this.tiles) return;
    const visibleCount = this.tiles.visibleTiles.size;

    let minGeometricError = Infinity;
    for (const tile of this.tiles.visibleTiles) {
      if (
        typeof tile.geometricError === 'number' &&
        tile.geometricError < minGeometricError
      ) {
        minGeometricError = tile.geometricError;
      }
    }

    const hasDetailedTile = minGeometricError < 28;
    if (
      !this.visibleReady &&
      visibleCount >= 4 &&
      (hasDetailedTile || this.loadedTileCount >= 12)
    ) {
      this.visibleReady = true;
      this.emitStatus();
    }

    const targetStage = getTargetCalibrationStage(
      this.loadedTileCount,
      visibleCount,
      minGeometricError
    );
    const minInterval = this.calibrationStage === 0 ? 0.25 : 0.75;
    if (
      targetStage > this.calibrationStage &&
      nowSec - this.lastCalibrationAttempt > minInterval
    ) {
      this.lastCalibrationAttempt = nowSec;
      this.calibrateGroundHeight(targetStage);
    }
  }

  private calibrateGroundHeight(stage: CalibrationStage): void {
    if (!this.tiles) return;
    this.group.updateMatrixWorld(true);

    const probes: Array<[number, number]> = this.isDefaultParis
      ? [
          [48, 54],
          [68, 76],
          [-55, -60],
          [25, 72],
          [0, 38],
        ]
      : stage <= 1
        ? [
            [0, 0],
            [36, 0],
            [-36, 0],
            [0, 36],
            [0, -36],
            [95, 95],
            [-95, -95],
            [95, -95],
            [-95, 95],
          ]
        : [
            [0, 0],
            [18, 18],
            [-18, 18],
            [18, -18],
            [-18, -18],
            [42, 0],
            [-42, 0],
            [0, 42],
            [0, -42],
          ];

    const rayStartY = this.isDefaultParis ? 160 : 9500;
    const maxAllowedOffset = this.isDefaultParis ? 26 : 9000;
    const streetHeights: number[] = [];
    this.raycaster.firstHitOnly = true;

    for (const [px, pz] of probes) {
      this.rayOrigin.set(px, rayStartY, pz);
      this.raycaster.set(this.rayOrigin, this.rayDown);
      const hits = this.raycaster.intersectObject(this.tiles.group, true);
      if (hits.length > 0) {
        const rawY = hits[0].point.y - this.groundOffsetY;
        if (Math.abs(rawY) <= maxAllowedOffset) {
          streetHeights.push(rawY);
        }
      }
    }

    const streetY = computeRobustGroundY(
      streetHeights,
      stage,
      maxAllowedOffset,
      this.currentInitialHeight
    );
    if (streetY !== null) {
      this.groundOffsetY = -streetY;
      this.group.position.y = this.groundOffsetY;
      this.group.updateMatrixWorld(true);
      this.calibrationStage = stage;
    }
  }

  public isReady(): boolean {
    return !this.failed && this.visibleReady;
  }

  public isGroundCalibrated(): boolean {
    return !this.failed && this.visibleReady && this.calibrationStage >= 2;
  }

  /**
   * Downward-raycasts loaded Google Maps 3D Tiles geometry across a regular grid
   * to classify street-level terrain (<= 3.5m) vs building roofs (> 7.5m).
   */
  public sampleElevationGrid(cfg: ElevationGridConfig): Float32Array | null {
    if (!this.tiles || !this.isGroundCalibrated()) return null;
    this.group.updateMatrixWorld(true);

    const dim = getGridDimension(cfg);
    const total = dim * dim;
    const elevations = new Float32Array(total);
    this.raycaster.firstHitOnly = true;

    let hitCount = 0;
    for (let gz = 0; gz < dim; gz++) {
      for (let gx = 0; gx < dim; gx++) {
        const pt = gridToWorld(gx, gz, cfg);
        this.rayOrigin.set(pt.x, 180, pt.z);
        this.raycaster.set(this.rayOrigin, this.rayDown);
        const hits = this.raycaster.intersectObject(this.tiles.group, true);
        if (hits.length > 0) {
          elevations[gz * dim + gx] = hits[0].point.y;
          hitCount++;
        } else {
          elevations[gz * dim + gx] = 0;
        }
      }
    }

    return hitCount >= Math.floor(total * 0.25) ? elevations : null;
  }

  public setGraphicsQuality(quality: 'balanced' | 'ultra'): void {
    this.graphicsQuality = quality;
    if (this.tiles) {
      const lod = getTileLodSettings(quality, this.isSoftwareGl);
      this.tiles.errorTarget = lod.errorTarget;
      this.tiles.parseQueue.maxJobs = lod.parseMaxJobs;
      this.tiles.lruCache.minSize = lod.lruMinSize;
      this.tiles.lruCache.maxSize = lod.lruMaxSize;
    }
    this.lastResDpr = -1;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer,
    nowSec: number
  ): void {
    if (!this.tiles || this.failed) return;
    renderer.getSize(this.sizeScratch);
    const dpr = renderer.getPixelRatio();
    if (
      this.sizeScratch.x !== this.lastResW ||
      this.sizeScratch.y !== this.lastResH ||
      dpr !== this.lastResDpr
    ) {
      this.lastResW = this.sizeScratch.x;
      this.lastResH = this.sizeScratch.y;
      this.lastResDpr = dpr;
      this.tiles.setCamera(camera);
      this.tiles.setResolutionFromRenderer(camera, renderer);
    }
    camera.updateMatrixWorld();
    this.group.updateMatrixWorld();
    this.tiles.update();

    this.checkReadinessAndCalibrate(nowSec);

    if (nowSec - this.lastAttributionPoll > 0.7) {
      this.lastAttributionPoll = nowSec;
      this.refreshAttributions();
    }
  }

  private refreshAttributions(): void {
    if (!this.tiles) return;
    const rawList: Array<{ type: string; value: unknown }> = [];
    try {
      this.tiles.getAttributions(rawList);
    } catch {
      return;
    }
    const strings: string[] = [];
    for (const item of rawList) {
      if (
        item.type === 'string' &&
        typeof item.value === 'string' &&
        item.value.trim()
      ) {
        strings.push(item.value);
      }
    }
    const formatted = formatTileAttributions(strings);
    if (formatted && formatted !== this.currentAttribution) {
      this.currentAttribution = formatted;
      this.emitStatus();
    }
  }

  private emitStatus(): void {
    if (!this.onStatusChange) return;
    this.onStatusChange({
      loaded: this.isReady(),
      attributions: this.currentAttribution,
      loadedTileCount: this.loadedTileCount,
    });
  }

  public raycastSurface(
    raycaster: THREE.Raycaster
  ): { point: THREE.Vector3; normalY: number } | null {
    if (!this.tiles || !this.isReady()) return null;
    this.group.updateMatrixWorld();
    raycaster.firstHitOnly = true;
    const hits = raycaster.intersectObject(this.tiles.group, true);
    if (hits.length === 0) return null;
    const hit = hits[0];
    let normalY = 1;
    if (hit.face) {
      const worldNormal = hit.face.normal
        .clone()
        .transformDirection(hit.object.matrixWorld)
        .normalize();
      normalY = worldNormal.y;
    }
    return { point: hit.point, normalY };
  }

  public dispose(): void {
    if (this.tiles) {
      this.group.remove(this.tiles.group);
      this.tiles.dispose();
      this.tiles = null;
    }
    if (this.dracoLoader) {
      this.dracoLoader.dispose();
      this.dracoLoader = null;
    }
  }
}
