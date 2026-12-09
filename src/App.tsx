import { useCallback, useEffect, useRef, useState } from 'react';
import { GameEngine } from './core/GameEngine';
import { DEFAULT_CAMERA_FOLLOW_SPEED } from './game/cameraMath';
import {
  DEFAULT_PARIS_LOCATION,
  DRONE_BASE_STATS,
  HQ_MAX_HP,
  STARTING_ENERGY,
  TOTAL_WAVES,
  WAVES,
  formatLatLngPair,
} from './game/rules';
import {
  type MatchHistoryEntry,
  type SavedAddressEntry,
  appendMatchHistory,
  clearAddressHistory,
  clearMatchHistory,
  loadAddressHistory,
  loadMatchHistory,
  removeAddressHistoryEntry,
  saveAddressHistory,
  saveMatchHistory,
  upsertAddressHistory,
} from './game/historyStore';
import type {
  CameraMode,
  GraphicsQuality,
  HudSnapshot,
  MissionLocation,
  RunSummary,
  TurretType,
  UpgradeId,
} from './game/types';
import { AttributionBar } from './ui/AttributionBar';
import { CarrierShowcase } from './ui/CarrierShowcase';
import { CustomAddressModal } from './ui/CustomAddressModal';
import { EndScreenModal } from './ui/EndScreenModal';
import { GoliathShowcase } from './ui/GoliathShowcase';
import { HUD } from './ui/HUD';
import { LeviathanShowcase } from './ui/LeviathanShowcase';
import { MantaShowcase } from './ui/MantaShowcase';
import { SapperShowcase } from './ui/SapperShowcase';
import { type HangarUnitId, SettingsModal } from './ui/SettingsModal';
import { SkitterShowcase } from './ui/SkitterShowcase';
import { TitleScreen } from './ui/TitleScreen';
import { UpgradeModal } from './ui/UpgradeModal';
import { VanguardShowcase } from './ui/VanguardShowcase';
import { WaspShowcase } from './ui/WaspShowcase';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  opticalMode: 'night',
  cameraMode: 'auto-tactical',
  cameraFollowSpeed: DEFAULT_CAMERA_FOLLOW_SPEED,
  graphicsQuality: 'ultra',
  wave: 1,
  totalWaves: TOTAL_WAVES,
  hqHp: HQ_MAX_HP,
  hqMaxHp: HQ_MAX_HP,
  energy: STARTING_ENERGY,
  timerSeconds: WAVES[0].prepDuration,
  enemiesRemaining: 0,
  kills: 0,
  score: 0,
  selectedTurret: null,
  missileCooldown: 0,
  missileMaxCooldown: DRONE_BASE_STATS.missileCooldown,
  empCooldown: 0,
  empMaxCooldown: DRONE_BASE_STATS.empCooldown,
  upgradeChoices: [],
  appliedUpgrades: [],
  radioBanner: null,
  muted: false,
  tilesLoaded: false,
  attributions:
    '© Google Maps Photorealistic 3D Tiles — Paris, Tour Eiffel & Champ-de-Mars',
  location: DEFAULT_PARIS_LOCATION,
  cameraAltitude: 177,
  cameraHeading: 0,
  cameraPitchDeg: 41,
  cameraZoomFactor: 1.0,
  radarDrone: { x: 0, z: 32 },
  radarFocus: { x: 0, z: 12 },
  radarEntities: [],
  activeBoss: null,
  runSummary: null,
};

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [geoStatus, setGeoStatus] = useState<'idle' | 'locating' | 'error'>(
    'idle'
  );
  const [geoMessage, setGeoMessage] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [addressHistory, setAddressHistory] = useState<SavedAddressEntry[]>(() =>
    loadAddressHistory()
  );
  const [matchHistory, setMatchHistory] = useState<MatchHistoryEntry[]>(() =>
    loadMatchHistory()
  );
  const [viewMode, setViewMode] = useState<
    | 'game'
    | 'carrier-showcase'
    | 'wasp-showcase'
    | 'sapper-showcase'
    | 'skitter-showcase'
    | 'vanguard-showcase'
    | 'goliath-showcase'
    | 'manta-showcase'
    | 'leviathan-showcase'
  >(() => {
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (v === 'carrier') return 'carrier-showcase';
    if (v === 'wasp') return 'wasp-showcase';
    if (v === 'sapper') return 'sapper-showcase';
    if (v === 'skitter') return 'skitter-showcase';
    if (v === 'vanguard') return 'vanguard-showcase';
    if (v === 'goliath') return 'goliath-showcase';
    if (v === 'manta') return 'manta-showcase';
    if (v === 'leviathan') return 'leviathan-showcase';
    return 'game';
  });

  useEffect(() => {
    if (viewMode !== 'game') return;
    const mount = canvasMountRef.current;
    if (!mount) return;

    const engine = new GameEngine(
      mount,
      (snapshot) => {
        setHud(snapshot);
      },
      (summary: RunSummary, loc: MissionLocation) => {
        setMatchHistory((prev) => {
          const next = appendMatchHistory(prev, summary, loc);
          saveMatchHistory(next);
          return next;
        });
      }
    );
    engineRef.current = engine;

    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      engine.startGame();
    }

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [viewMode]);

  // Mirror game state machine to document.body.dataset.state
  useEffect(() => {
    let bodyState = 'playing';
    if (hud.phase === 'title') bodyState = 'title';
    else if (hud.phase === 'paused') bodyState = 'paused';
    else if (hud.phase === 'victory' || hud.phase === 'defeat') bodyState = 'gameover';
    document.body.dataset.state = bodyState;
    document.body.dataset.phase = hud.phase;
    document.body.dataset.optical = hud.opticalMode;
  }, [hud.phase, hud.opticalMode]);

  const handleSelectCity = useCallback((city: MissionLocation) => {
    setGeoStatus('idle');
    setGeoMessage(null);
    engineRef.current?.setMissionLocation(city);
  }, []);

  const handleDeployCity = useCallback((city: MissionLocation) => {
    setGeoStatus('idle');
    setGeoMessage(null);
    engineRef.current?.startGameAtLocation(city);
  }, []);

  const handleReplay = useCallback(() => {
    engineRef.current?.startGame();
  }, []);

  const handleDefendNeighborhood = useCallback(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGeoStatus('error');
      setGeoMessage(
        'La géolocalisation n’est pas prise en charge par ce navigateur. Déployez sur Paris.'
      );
      return;
    }

    setGeoStatus('locating');
    setGeoMessage(
      'ACQUISITION SIGNAL GPS — Autorisez l’accès à votre position dans le navigateur...'
    );

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const altitude = position.coords.altitude;
        const formatted = formatLatLngPair(lat, lng);

        const customLocation: MissionLocation = {
          lat,
          lng,
          altitude,
          label: `SECTEUR LOCAL · ${formatted.combined}`,
          radarTag: 'QUARTIER',
          isCustom: true,
        };

        setGeoStatus('idle');
        setGeoMessage(null);
        engineRef.current?.startGameAtLocation(customLocation);
      },
      (err) => {
        setGeoStatus('error');
        if (err.code === err.PERMISSION_DENIED) {
          setGeoMessage(
            'Autorisation de géolocalisation refusée. Activez l’accès à votre position dans le navigateur ou déployez sur Paris.'
          );
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGeoMessage(
            'Position GPS indisponible actuellement. Vérifiez votre connexion ou déployez sur Paris.'
          );
        } else if (err.code === err.TIMEOUT) {
          setGeoMessage(
            'Délai d’acquisition GPS dépassé. Réessayez ou déployez sur Paris.'
          );
        } else {
          setGeoMessage(
            'Impossible de récupérer votre position. Réessayez ou déployez sur Paris.'
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 60000,
      }
    );
  }, []);

  const handleSelectTurret = useCallback((type: TurretType | null) => {
    engineRef.current?.selectTurret(type);
  }, []);

  const handleTriggerMissiles = useCallback(() => {
    engineRef.current?.triggerMissileBarrage();
  }, []);

  const handleTriggerEmp = useCallback(() => {
    engineRef.current?.triggerEmpPulse();
  }, []);

  const handleCycleOptical = useCallback(() => {
    engineRef.current?.cycleOpticalMode();
  }, []);

  const handleSkipPrep = useCallback(() => {
    engineRef.current?.skipPrepNow();
  }, []);

  const handleToggleMute = useCallback(() => {
    engineRef.current?.toggleMute();
  }, []);

  const handleTogglePause = useCallback(() => {
    engineRef.current?.togglePause();
  }, []);

  const handleChooseUpgrade = useCallback((id: UpgradeId) => {
    engineRef.current?.chooseUpgrade(id);
  }, []);

  const handleReturnTitle = useCallback(() => {
    setGeoStatus('idle');
    setGeoMessage(null);
    engineRef.current?.returnToTitle();
  }, []);

  const handleZoom = useCallback((dir: 'in' | 'out') => {
    engineRef.current?.zoomByStep(dir);
  }, []);

  const handleOrbit = useCallback((deltaDeg: number) => {
    engineRef.current?.orbitByDegrees(deltaDeg);
  }, []);

  const handleResetCamera = useCallback(() => {
    engineRef.current?.resetCameraView(false);
  }, []);

  const handlePanToWorld = useCallback((x: number, z: number) => {
    engineRef.current?.panCameraToWorld(x, z);
  }, []);

  const handleCycleCameraMode = useCallback(() => {
    engineRef.current?.cycleCameraMode();
  }, []);

  const handleSelectCameraMode = useCallback((mode: CameraMode) => {
    engineRef.current?.setCameraMode(mode);
  }, []);

  const handleSetCameraFollowSpeed = useCallback((speed: number) => {
    engineRef.current?.setCameraFollowSpeed(speed);
  }, []);

  const handleSelectGraphicsQuality = useCallback(
    (quality: GraphicsQuality) => {
      engineRef.current?.setGraphicsQuality(quality);
    },
    []
  );

  const handleOpenSettings = useCallback(() => {
    engineRef.current?.setModalPaused(true);
    setSettingsOpen(true);
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
    engineRef.current?.setModalPaused(false);
  }, []);

  const handleOpenCustomAddress = useCallback(() => {
    setGeoStatus('idle');
    setGeoMessage(null);
    setAddressModalOpen(true);
  }, []);

  const handleCloseCustomAddress = useCallback(() => {
    setAddressModalOpen(false);
  }, []);

  const recordCustomAddress = useCallback((loc: MissionLocation) => {
    if (!loc.isCustom) return;
    setAddressHistory((prev) => {
      const next = upsertAddressHistory(prev, loc);
      saveAddressHistory(next);
      return next;
    });
  }, []);

  const handlePreviewCustomLocation = useCallback(
    (loc: MissionLocation) => {
      setGeoStatus('idle');
      setGeoMessage(null);
      recordCustomAddress(loc);
      engineRef.current?.setMissionLocation(loc);
    },
    [recordCustomAddress]
  );

  const handleDeployCustomLocation = useCallback(
    (loc: MissionLocation) => {
      setAddressModalOpen(false);
      setGeoStatus('idle');
      setGeoMessage(null);
      recordCustomAddress(loc);
      engineRef.current?.startGameAtLocation(loc);
    },
    [recordCustomAddress]
  );

  const handleRemoveAddressHistoryItem = useCallback((id: string) => {
    setAddressHistory((prev) => {
      const next = removeAddressHistoryEntry(prev, id);
      saveAddressHistory(next);
      return next;
    });
  }, []);

  const handleClearAddressHistory = useCallback(() => {
    clearAddressHistory();
    setAddressHistory([]);
  }, []);

  const handleClearMatchHistory = useCallback(() => {
    clearMatchHistory();
    setMatchHistory([]);
  }, []);

  const handleOpenHangar = useCallback((unit: HangarUnitId) => {
    setSettingsOpen(false);
    setViewMode(`${unit}-showcase`);
  }, []);

  const isInMatch =
    hud.phase === 'prep' ||
    hud.phase === 'wave' ||
    hud.phase === 'upgrade' ||
    hud.phase === 'paused';

  if (viewMode === 'carrier-showcase') {
    return (
      <CarrierShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  if (viewMode === 'wasp-showcase') {
    return (
      <WaspShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  if (viewMode === 'sapper-showcase') {
    return (
      <SapperShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  if (viewMode === 'skitter-showcase') {
    return (
      <SkitterShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  if (viewMode === 'vanguard-showcase') {
    return (
      <VanguardShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  if (viewMode === 'goliath-showcase') {
    return (
      <GoliathShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  if (viewMode === 'manta-showcase') {
    return (
      <MantaShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  if (viewMode === 'leviathan-showcase') {
    return (
      <LeviathanShowcase
        onBack={() => {
          setHud(INITIAL_HUD);
          setViewMode('game');
        }}
      />
    );
  }

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#070B14]">
      {/* Isolated WebGL 3D Viewport Container */}
      <div
        ref={canvasMountRef}
        className="absolute inset-0 w-full h-full"
        style={{
          cursor: hud.selectedTurret ? 'crosshair' : 'default',
        }}
      />

      {/* Minimalist Start Screen with Iconic World Cities & Defend My Neighborhood CTAs */}
      {hud.phase === 'title' && (
        <TitleScreen
          location={hud.location}
          geoStatus={geoStatus}
          geoMessage={geoMessage}
          onSelectCity={handleSelectCity}
          onDeployCity={handleDeployCity}
          onDefendNeighborhood={handleDefendNeighborhood}
          onOpenCustomAddress={handleOpenCustomAddress}
          onOpenSettings={handleOpenSettings}
        />
      )}

      {/* Custom Address / Place Search Modal (Google Places API New + Direct GPS Coordinates + Saved History) */}
      {hud.phase === 'title' && addressModalOpen && (
        <CustomAddressModal
          currentLocation={hud.location}
          addressHistory={addressHistory}
          onPreviewLocation={handlePreviewCustomLocation}
          onDeployLocation={handleDeployCustomLocation}
          onRemoveHistoryItem={handleRemoveAddressHistoryItem}
          onClearHistory={handleClearAddressHistory}
          onClose={handleCloseCustomAddress}
        />
      )}

      {/* Active Tactical HUD (90%+ unobstructed viewport) */}
      {isInMatch && (
        <HUD
          hud={hud}
          onSelectTurret={handleSelectTurret}
          onTriggerMissiles={handleTriggerMissiles}
          onTriggerEmp={handleTriggerEmp}
          onCycleOptical={handleCycleOptical}
          onCycleCameraMode={handleCycleCameraMode}
          onOpenSettings={handleOpenSettings}
          onSkipPrep={handleSkipPrep}
          onToggleMute={handleToggleMute}
          onTogglePause={handleTogglePause}
          onZoom={handleZoom}
          onOrbit={handleOrbit}
          onResetCamera={handleResetCamera}
          onPanToWorld={handlePanToWorld}
        />
      )}

      {/* Roguelite 3-Card Selection Modal between Levels */}
      {hud.phase === 'upgrade' && hud.upgradeChoices.length > 0 && (
        <UpgradeModal
          waveCleared={hud.wave}
          choices={hud.upgradeChoices}
          onChoose={handleChooseUpgrade}
        />
      )}

      {/* Pause / Victory / Defeat Modals (hidden while SettingsModal is open) */}
      {!settingsOpen &&
        (hud.phase === 'paused' ||
          hud.phase === 'victory' ||
          hud.phase === 'defeat') && (
          <EndScreenModal
            phase={hud.phase}
            runSummary={hud.runSummary}
            isCustomLocation={hud.location.isCustom}
            onReplay={handleReplay}
            onResume={handleTogglePause}
            onReturnTitle={handleReturnTitle}
          />
        )}

      {/* Unified Settings, Camera Plans, Photorealistic Quality, 8-Unit 3D Hangar & Match History/Stats Modal */}
      {settingsOpen && (
        <SettingsModal
          cameraMode={hud.cameraMode}
          cameraFollowSpeed={hud.cameraFollowSpeed}
          graphicsQuality={hud.graphicsQuality}
          opticalMode={hud.opticalMode}
          muted={hud.muted}
          matchHistory={matchHistory}
          onSelectCameraMode={handleSelectCameraMode}
          onChangeCameraFollowSpeed={handleSetCameraFollowSpeed}
          onSelectGraphicsQuality={handleSelectGraphicsQuality}
          onCycleOptical={handleCycleOptical}
          onToggleMute={handleToggleMute}
          onOpenHangar={handleOpenHangar}
          onClearMatchHistory={handleClearMatchHistory}
          onClose={handleCloseSettings}
        />
      )}

      {/* Mandatory Google Maps 3D Tiles Attribution Bar */}
      <AttributionBar
        attributions={hud.attributions}
        tilesLoaded={hud.tilesLoaded}
        opticalMode={hud.opticalMode}
        location={hud.location}
      />
    </main>
  );
}
