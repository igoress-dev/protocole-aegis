import * as THREE from 'three';
import { HQ_RADIUS } from '../game/rules';
import type { KestrelDroneVisuals, TurretVisual } from '../gameplay/Models3D';
import type { TripoSkitterModel } from '../aegis3d/entities/TripoSkitterModel';
import type { TripoSapperModel } from '../aegis3d/entities/TripoSapperModel';
import type { TripoVanguardModel } from '../aegis3d/entities/TripoVanguardModel';
import type { TripoWaspModel } from '../aegis3d/entities/TripoWaspModel';
import type { TitanCarrierModel } from '../aegis3d/entities/TripoTitanCarrierModel';
import type { TripoMantaModel } from '../aegis3d/entities/TripoMantaModel';
import type { TripoLeviathanModel } from '../aegis3d/entities/TripoLeviathanModel';
import type { GoliathModel as TripoGoliathModel } from '../aegis3d/entities/TripoGoliathModel';
import type { TripoDroneVisuals } from '../aegis3d/entities/TripoDroneModel';
import type { TripoTurretFactory } from '../aegis3d/entities/TripoTurretModel';
import type { TripoRelayTower } from '../aegis3d/entities/TripoRelayTowerModel';
import type { TurretType } from '../game/types';

export const ENEMY_GAME_SCALE = 3.5;

export interface HdPoolSizes {
  skitter: number;
  wasp: number;
  sapper: number;
  vanguard: number;
  manta: number;
  leviathan: number;
  goliath: number;
  carrier: number;
}

export interface HdBridgeCallbacks {
  onDroneReady: (hdDrone: TripoDroneVisuals) => void;
  onRelayTowerReady: (tower: TripoRelayTower) => void;
  onTurretFactoryReady: (factory: TripoTurretFactory) => void;
  onGoliathFootstep?: () => void;
  onGoliathOverdrive?: (origin: THREE.Vector3) => void;
}

/**
 * Asynchronous HD 3D model bridge for Protocole AEGIS.
 * Loads all 12 priority GLB units from `src/aegis3d/` in parallel using dynamic imports,
 * instantiates pools matching GameEngine's procedural pools, and falls back silently
 * to the procedural models if any GLB fails to load.
 */
export class HdModelBridge {
  public skitterPool: TripoSkitterModel[] = [];
  public waspPool: TripoWaspModel[] = [];
  public sapperPool: TripoSapperModel[] = [];
  public vanguardPool: TripoVanguardModel[] = [];
  public mantaPool: TripoMantaModel[] = [];
  public leviathanPool: TripoLeviathanModel[] = [];
  public goliathPool: TripoGoliathModel[] = [];
  public carrierPool: TitanCarrierModel[] = [];

  public turretFactory: TripoTurretFactory | null = null;
  public relayTower: TripoRelayTower | null = null;
  public droneVisuals: TripoDroneVisuals | null = null;

  private disposed = false;
  private isFlir = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sizes: HdPoolSizes,
    private readonly proceduralDrone: KestrelDroneVisuals,
    private readonly callbacks: HdBridgeCallbacks
  ) {}

  public startLoading(): void {
    void this.loadAll();
  }

  private async loadAll(): Promise<void> {
    const tasks: Array<Promise<string>> = [
      this.loadSkitters(),
      this.loadWasps(),
      this.loadSappers(),
      this.loadVanguards(),
      this.loadMantas(),
      this.loadLeviathans(),
      this.loadGoliaths(),
      this.loadCarriers(),
      this.loadDrone(),
      this.loadTurrets(),
      this.loadRelayTower(),
    ];

    const results = await Promise.allSettled(tasks);
    if (this.disposed) return;

    const loaded: string[] = [];
    const failed: string[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') loaded.push(r.value);
      else failed.push(String(r.reason));
    }
    console.info(
      `[AEGIS HD] Ready (${loaded.length}/${results.length}): ${loaded.join(', ')}` +
        (failed.length ? ` | Fallback procedural: ${failed.length}` : '')
    );
  }

  private async loadSkitters(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoSkitterModel');
    const asset = await mod.loadTripoSkitterAsset();
    if (this.disposed) return 'skitter(disposed)';
    for (let i = 0; i < this.sizes.skitter; i++) {
      const m = new mod.TripoSkitterModel(asset, {
        gameScale: ENEMY_GAME_SCALE,
        seed: i + 1,
      });
      m.group.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.group);
      this.skitterPool.push(m);
    }
    return 'skitter';
  }

  private async loadWasps(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoWaspModel');
    const asset = await mod.loadTripoWaspAsset();
    if (this.disposed) return 'wasp(disposed)';
    for (let i = 0; i < this.sizes.wasp; i++) {
      const m = new mod.TripoWaspModel(asset, {
        gameScale: ENEMY_GAME_SCALE,
      });
      m.group.visible = false;
      m.fxWorldGroup.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.group);
      this.scene.add(m.fxWorldGroup);
      this.waspPool.push(m);
    }
    return 'wasp';
  }

  private async loadSappers(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoSapperModel');
    const asset = await mod.loadTripoSapperAsset('sapper');
    if (this.disposed) return 'sapper(disposed)';
    for (let i = 0; i < this.sizes.sapper; i++) {
      const m = new mod.TripoSapperModel(asset, {
        height: 2.2 * ENEMY_GAME_SCALE,
        castLight: false,
        seed: i + 1,
      });
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.object);
      this.scene.add(m.fxWorldGroup);
      this.sapperPool.push(m);
    }
    return 'sapper';
  }

  private async loadVanguards(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoVanguardModel');
    const asset = await mod.loadTripoVanguardAsset('vanguard');
    if (this.disposed) return 'vanguard(disposed)';
    const length = mod.vanguardBibleLength('vanguard') * 2.1;
    for (let i = 0; i < this.sizes.vanguard; i++) {
      const m = new mod.TripoVanguardModel(asset, {
        length,
        castLight: false,
      });
      m.setShieldEnabled(true);
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.object);
      this.scene.add(m.fxWorldGroup);
      this.vanguardPool.push(m);
    }
    return 'vanguard';
  }

  private async loadMantas(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoMantaModel');
    const asset = await mod.loadTripoMantaAsset();
    if (this.disposed) return 'manta(disposed)';
    for (let i = 0; i < this.sizes.manta; i++) {
      const m = new mod.TripoMantaModel(asset, {});
      m.object.scale.setScalar(1.4);
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.object);
      this.scene.add(m.fxWorldGroup);
      this.mantaPool.push(m);
    }
    return 'manta';
  }

  private async loadLeviathans(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoLeviathanModel');
    const asset = await mod.loadTripoLeviathanAsset('leviathan');
    if (this.disposed) return 'leviathan(disposed)';
    const length = mod.leviathanBibleLength('leviathan') * 1.4;
    for (let i = 0; i < this.sizes.leviathan; i++) {
      const m = new mod.TripoLeviathanModel(asset, {
        length,
        castLight: false,
      });
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.object);
      this.scene.add(m.fxWorldGroup);
      this.leviathanPool.push(m);
    }
    return 'leviathan';
  }

  private async loadGoliaths(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoGoliathModel');
    const asset = await mod.loadTripoGoliathAsset();
    if (this.disposed) return 'goliath(disposed)';
    for (let i = 0; i < this.sizes.goliath; i++) {
      const m = new mod.GoliathModel(asset, {
        height: mod.GOLIATH_HEIGHT * 1.2,
        castLight: false,
        shockRadius: 54,
        onFootstep: () => this.callbacks.onGoliathFootstep?.(),
        onOverdrive: () =>
          this.callbacks.onGoliathOverdrive?.(m.object.position),
      });
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.object);
      this.scene.add(m.fxWorldGroup);
      this.goliathPool.push(m);
    }
    return 'goliath';
  }

  private async loadCarriers(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoTitanCarrierModel');
    const asset = await mod.loadTripoTitanCarrierAsset();
    if (this.disposed) return 'carrier(disposed)';
    for (let i = 0; i < this.sizes.carrier; i++) {
      const m = new mod.TitanCarrierModel(asset, {
        length: mod.TITAN_CARRIER_BIBLE_LENGTH * 0.85,
        castLight: false,
      });
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
      m.setFlirMode(this.isFlir);
      this.scene.add(m.object);
      this.scene.add(m.fxWorldGroup);
      this.carrierPool.push(m);
    }
    return 'carrier';
  }

  private async loadDrone(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoDroneModel');
    const hdDrone = await mod.createTripoDroneVisuals(
      'kestrel',
      this.proceduralDrone
    );
    if (this.disposed) {
      mod.disposeDroneHull(hdDrone.group);
      return 'kestrel(disposed)';
    }
    hdDrone.setFlirMode(this.isFlir);
    this.droneVisuals = hdDrone;
    this.callbacks.onDroneReady(hdDrone);
    return 'kestrel';
  }

  private async loadTurrets(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoTurretModel');
    const factory = await mod.loadTripoTurretFactory();
    if (this.disposed) return 'turrets(disposed)';
    this.turretFactory = factory;
    this.callbacks.onTurretFactoryReady(factory);
    return 'turrets(gatling+mortar)';
  }

  private async loadRelayTower(): Promise<string> {
    const mod = await import('../aegis3d/entities/TripoRelayTowerModel');
    const tower = await mod.createTripoRelayTower(HQ_RADIUS);
    if (this.disposed) return 'relay_tower(disposed)';
    tower.setFlirMode(this.isFlir);
    tower.deployDome();
    this.relayTower = tower;
    this.callbacks.onRelayTowerReady(tower);
    return 'relay_tower';
  }

  public createTurretVisual(
    type: TurretType,
    range: number
  ): TurretVisual | null {
    if (!this.turretFactory) return null;
    try {
      return this.turretFactory.create(type, range);
    } catch {
      return null;
    }
  }

  public setFlirMode(isFlir: boolean): void {
    this.isFlir = isFlir;
    for (const m of this.skitterPool) m.setFlirMode(isFlir);
    for (const m of this.waspPool) m.setFlirMode(isFlir);
    for (const m of this.sapperPool) m.setFlirMode(isFlir);
    for (const m of this.vanguardPool) m.setFlirMode(isFlir);
    for (const m of this.mantaPool) m.setFlirMode(isFlir);
    for (const m of this.leviathanPool) m.setFlirMode(isFlir);
    for (const m of this.goliathPool) m.setFlirMode(isFlir);
    for (const m of this.carrierPool) m.setFlirMode(isFlir);
    this.relayTower?.setFlirMode(isFlir);
  }

  public hideAllEnemies(): void {
    for (const m of this.skitterPool) m.group.visible = false;
    for (const m of this.waspPool) {
      m.group.visible = false;
      m.fxWorldGroup.visible = false;
    }
    for (const m of this.sapperPool) {
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
    }
    for (const m of this.vanguardPool) {
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
    }
    for (const m of this.mantaPool) {
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
    }
    for (const m of this.leviathanPool) {
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
    }
    for (const m of this.goliathPool) {
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
    }
    for (const m of this.carrierPool) {
      m.object.visible = false;
      m.fxWorldGroup.visible = false;
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const m of this.skitterPool) m.dispose();
    for (const m of this.waspPool) m.dispose();
    for (const m of this.sapperPool) m.dispose();
    for (const m of this.vanguardPool) m.dispose();
    for (const m of this.mantaPool) m.dispose();
    for (const m of this.leviathanPool) m.dispose();
    for (const m of this.goliathPool) m.dispose();
    for (const m of this.carrierPool) m.dispose();
    this.skitterPool.length = 0;
    this.waspPool.length = 0;
    this.sapperPool.length = 0;
    this.vanguardPool.length = 0;
    this.mantaPool.length = 0;
    this.leviathanPool.length = 0;
    this.goliathPool.length = 0;
    this.carrierPool.length = 0;
    if (this.relayTower) {
      this.relayTower.group.removeFromParent();
      this.relayTower.dome.object.removeFromParent();
      this.relayTower.dome.dispose();
      this.relayTower = null;
    }
    if (this.droneVisuals) {
      this.droneVisuals.group.removeFromParent();
      this.droneVisuals = null;
    }
  }
}
