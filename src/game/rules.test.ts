import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROACH_CORRIDORS,
  ENEMY_SPECS,
  HQ_MAX_HP,
  ICONIC_CITIES,
  STARTING_ENERGY,
  TURRET_SPECS,
  WAVES,
  applyRogueliteUpgrade,
  calculateFinalScore,
  createInitialModifiers,
  findGroundDefenseTarget,
  formatLatLngPair,
  formatTileAttributions,
  formatTimerMMSS,
  getRogueliteChoices,
  getTotalWaveEnemyCount,
  getWaveDifficultyMultiplier,
  nextOpticalMode,
  validateTurretPlacement,
} from './rules';

test('5 progressive levels exist with escalating enemy count and difficulty multipliers', () => {
  assert.equal(WAVES.length, 5);
  const counts = WAVES.map(getTotalWaveEnemyCount);
  assert.ok(counts[0] > 0);
  assert.ok(counts[1] > counts[0]);
  assert.ok(counts[2] > counts[1]);
  assert.ok(counts[3] > counts[2]);
  assert.ok(counts[4] > counts[3]);
  assert.equal(WAVES[0].prepDuration, 15);

  const d1 = getWaveDifficultyMultiplier(1);
  const d3 = getWaveDifficultyMultiplier(3);
  const d5 = getWaveDifficultyMultiplier(5);
  assert.equal(d1.hpMult, 1);
  assert.equal(d1.speedMult, 1);
  assert.ok(d3.hpMult > d1.hpMult);
  assert.ok(d5.hpMult > d3.hpMult);
  assert.ok(d5.speedMult > d3.speedMult);

  for (const wave of WAVES) {
    for (const corridorIdx of wave.activeCorridors) {
      assert.ok(corridorIdx >= 0 && corridorIdx < APPROACH_CORRIDORS.length);
    }
  }
});

test('optical mode cycles night -> flir -> day -> night', () => {
  assert.equal(nextOpticalMode('night'), 'flir');
  assert.equal(nextOpticalMode('flir'), 'day');
  assert.equal(nextOpticalMode('day'), 'night');
});

test('roguelite upgrades apply real gameplay effects and clamp HQ HP', () => {
  const mods = createInitialModifiers();
  const choices = getRogueliteChoices(mods.appliedUpgrades);
  assert.equal(choices.length, 3);
  assert.equal(choices[0].rarity, 'common');
  assert.equal(choices[1].rarity, 'rare');
  assert.equal(choices[2].rarity, 'epic');

  // +35% drone fire rate
  const r1 = applyRogueliteUpgrade('drone-cadence', mods, 100, 800);
  assert.equal(r1.modifiers.droneFireRateMult, 1.35);

  // EMP mortars
  const r2 = applyRogueliteUpgrade('emp-mortars', r1.modifiers, r1.energy, r1.hqHp);
  assert.equal(r2.modifiers.mortarEmpSlow, true);

  // Second wave rare slot evolves into emp-overdrive once emp-mortars is owned
  const choices2 = getRogueliteChoices(r2.modifiers.appliedUpgrades);
  assert.equal(choices2[1].id, 'emp-overdrive');

  // +200 energy & +300 HQ repair clamped to max HP
  const r3 = applyRogueliteUpgrade('relay-surge', r2.modifiers, 150, 850);
  assert.equal(r3.energy, 350);
  assert.equal(r3.hqHp, HQ_MAX_HP);

  // Orbital railgun & turret overclock upgrades apply cleanly
  const r4 = applyRogueliteUpgrade('orbital-railgun', r3.modifiers, r3.energy, r3.hqHp);
  assert.equal(r4.modifiers.orbitalRailgun, true);
  assert.ok(r4.modifiers.missileDamageMult > 1);

  const r5 = applyRogueliteUpgrade('turret-overclock', r4.modifiers, r4.energy, r4.hqHp);
  assert.ok(r5.modifiers.turretFireRateMult > 1);
  assert.ok(r5.modifiers.turretHpMult > 1);
});

test('turret placement enforces surface normal, energy, HQ exclusion, and spacing', () => {
  assert.equal(TURRET_SPECS.gatling.cost, 100);
  assert.equal(TURRET_SPECS.mortar.cost, 175);

  // Valid rooftop/intersection
  const ok = validateTurretPlacement({
    x: 80,
    z: 60,
    normalY: 0.98,
    turretType: 'gatling',
    energy: STARTING_ENERGY,
    existingTurrets: [],
  });
  assert.equal(ok.valid, true);

  // Steep facade rejected (normal.y <= 0.85)
  const steep = validateTurretPlacement({
    x: 80,
    z: 60,
    normalY: 0.6,
    turretType: 'gatling',
    energy: STARTING_ENERGY,
    existingTurrets: [],
  });
  assert.equal(steep.valid, false);
  assert.equal(steep.reason, 'steep-surface');

  // Inside Eiffel Tower HQ dome rejected
  const insideHq = validateTurretPlacement({
    x: 10,
    z: 10,
    normalY: 1,
    turretType: 'gatling',
    energy: STARTING_ENERGY,
    existingTurrets: [],
  });
  assert.equal(insideHq.valid, false);
  assert.equal(insideHq.reason, 'inside-hq');

  // Insufficient energy rejected
  const broke = validateTurretPlacement({
    x: 80,
    z: 60,
    normalY: 1,
    turretType: 'mortar',
    energy: 120,
    existingTurrets: [],
  });
  assert.equal(broke.valid, false);
  assert.equal(broke.reason, 'no-energy');

  // Too close to existing turret rejected
  const overlap = validateTurretPlacement({
    x: 84,
    z: 62,
    normalY: 1,
    turretType: 'gatling',
    energy: 200,
    existingTurrets: [{ x: 80, z: 60 }],
  });
  assert.equal(overlap.valid, false);
  assert.equal(overlap.reason, 'too-close');
});

test('score calculation rewards kills, surviving HQ HP, energy, and victory', () => {
  const victoryScore = calculateFinalScore({
    killsScore: 3000,
    hqHp: 850,
    energyRemaining: 200,
    waveReached: 3,
    victory: true,
  });
  const defeatScore = calculateFinalScore({
    killsScore: 3000,
    hqHp: 0,
    energyRemaining: 200,
    waveReached: 2,
    victory: false,
  });
  assert.equal(victoryScore, 3000 + 3400 + 400 + 1500 + 2500);
  assert.ok(victoryScore > defeatScore);
});

test('formatTileAttributions splits, counts, and sorts Google 3D Tile copyrights', () => {
  const formatted = formatTileAttributions([
    'Data SIO, NOAA;Landsat / Copernicus',
    'Landsat / Copernicus;Maxar Technologies',
    'Landsat / Copernicus',
  ]);
  assert.equal(
    formatted,
    'Landsat / Copernicus; Data SIO, NOAA; Maxar Technologies'
  );
});

test('formatTimerMMSS formats countdown cleanly', () => {
  assert.equal(formatTimerMMSS(15), '00:15');
  assert.equal(formatTimerMMSS(72.2), '01:13');
  assert.equal(formatTimerMMSS(0), '00:00');
});

test('formatLatLngPair formats North/South and East/West hemispheres', () => {
  const paris = formatLatLngPair(48.8584, 2.2945);
  assert.equal(paris.latStr, '48.8584° N');
  assert.equal(paris.lngStr, '2.2945° E');
  assert.equal(paris.combined, '48.8584° N, 2.2945° E');

  const nyc = formatLatLngPair(40.7128, -74.006);
  assert.equal(nyc.combined, '40.7128° N, 74.0060° O');

  const rio = formatLatLngPair(-22.9068, -43.1729);
  assert.equal(rio.combined, '22.9068° S, 43.1729° O');
});

test('Skitter spec has 30 PV and ground enemies prioritize ground-placed turrets over rooftops', () => {
  assert.equal(ENEMY_SPECS.skitter.maxHp, 30);
  assert.ok(TURRET_SPECS.gatling.maxHp > 0);
  assert.ok(TURRET_SPECS.mortar.maxHp > 0);

  const turrets = [
    { x: 10, y: 24, z: 0, hp: 260 }, // Rooftop turret (high Y -> ignored by melee ground units)
    { x: 35, y: 1.2, z: 5, hp: 260 }, // Ground turret within aggro range
    { x: 18, y: 0.5, z: 0, hp: 0 }, // Destroyed ground turret
  ];

  // Should pick index 1 (live ground turret), ignoring index 0 (rooftop) and index 2 (dead)
  assert.equal(findGroundDefenseTarget(0, 0, turrets, 68), 1);
  // Out of aggro range returns -1
  assert.equal(findGroundDefenseTarget(-100, -100, turrets, 68), -1);
});

test('ICONIC_CITIES includes Paris plus 5 famous world monument cities including Statue of Liberty', () => {
  assert.equal(ICONIC_CITIES.length, 6);
  const ids = new Set(ICONIC_CITIES.map((c) => c.cityId));
  assert.equal(ids.size, 6);
  assert.ok(ids.has('paris'));
  assert.ok(ids.has('new-york'));
  assert.ok(ids.has('london'));
  assert.ok(ids.has('rome'));
  assert.ok(ids.has('tokyo'));
  assert.ok(ids.has('giza'));

  const nyc = ICONIC_CITIES.find((c) => c.cityId === 'new-york')!;
  assert.match(nyc.monumentName ?? '', /Statue de la Liberté/i);
  assert.ok(nyc.lat > 40 && nyc.lat < 41);
  assert.ok(nyc.lng < -73 && nyc.lng > -75);

  for (const city of ICONIC_CITIES) {
    assert.ok(city.cityName && city.monumentName);
    assert.ok(Number.isFinite(city.lat) && Math.abs(city.lat) <= 90);
    assert.ok(Number.isFinite(city.lng) && Math.abs(city.lng) <= 180);
    assert.equal(city.isCustom, false);
  }
});

test('Leviathan (950 PV) enters in Level 4 and Boss Goliath (3500 PV) leads Level 5', () => {
  assert.equal(ENEMY_SPECS.leviathan.maxHp, 950);
  assert.equal(ENEMY_SPECS.goliath.maxHp, 3500);
  assert.equal(ENEMY_SPECS.goliath.isAir, false);
  assert.ok(ENEMY_SPECS.goliath.weakPointRadius >= 4.5);

  const level4 = WAVES[3];
  const leviathanBatch = level4.batches.find((b) => b.enemyType === 'leviathan');
  assert.ok(leviathanBatch, 'Level 4 must schedule Amphibious Leviathan');

  const level5 = WAVES[4];
  const goliathBatch = level5.batches.find((b) => b.enemyType === 'goliath');
  assert.ok(goliathBatch, 'Level 5 must schedule Boss Goliath');
  assert.equal(goliathBatch.count, 1);
});


