import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCustomMissionLocation } from './addressUtils';
import {
  appendMatchHistory,
  computeLifetimeStats,
  formatDurationCompact,
  formatRelativeDateFr,
  parseAddressHistoryJson,
  parseMatchHistoryJson,
  removeAddressHistoryEntry,
  upsertAddressHistory,
} from './historyStore';
import { DEFAULT_PARIS_LOCATION } from './rules';
import type { RunSummary } from './types';

test('upsertAddressHistory stores custom addresses, deduplicates nearby coords, and caps length', () => {
  const lyon = buildCustomMissionLocation({
    lat: 45.7577,
    lng: 4.8321,
    altitude: 170,
    displayName: 'Place Bellecour',
    formattedAddress: 'Place Bellecour, 69002 Lyon, France',
  });
  const madrid = buildCustomMissionLocation({
    lat: 40.4155,
    lng: -3.7074,
    altitude: 650,
    displayName: 'Plaza Mayor',
    formattedAddress: 'Plaza Mayor, Madrid, Espagne',
  });

  let list = upsertAddressHistory([], lyon, 1000, 3);
  assert.equal(list.length, 1);
  assert.equal(list[0].useCount, 1);
  assert.equal(list[0].location.altitude, 170);

  list = upsertAddressHistory(list, madrid, 2000, 3);
  assert.equal(list.length, 2);
  assert.equal(list[0].location.cityName, 'Plaza Mayor');

  // Re-using Place Bellecour bumps it to the top and increments useCount without duplicating
  const lyonAgain = buildCustomMissionLocation({
    lat: 45.7578,
    lng: 4.8322,
    displayName: 'Place Bellecour',
    formattedAddress: 'Place Bellecour, Lyon',
  });
  list = upsertAddressHistory(list, lyonAgain, 3000, 3);
  assert.equal(list.length, 2);
  assert.equal(list[0].location.cityName, 'Place Bellecour');
  assert.equal(list[0].useCount, 2);
  assert.equal(list[0].location.altitude, 170); // Preserves previously resolved elevation!

  // Preset non-custom locations are ignored
  const unchanged = upsertAddressHistory(list, DEFAULT_PARIS_LOCATION, 4000, 3);
  assert.equal(unchanged.length, 2);

  // Removal works by ID
  const removed = removeAddressHistoryEntry(list, list[0].id);
  assert.equal(removed.length, 1);
  assert.equal(removed[0].location.cityName, 'Plaza Mayor');
});

test('appendMatchHistory and computeLifetimeStats aggregate victories, defeats, kills, and favorite sector', () => {
  const emptyStats = computeLifetimeStats([]);
  assert.equal(emptyStats.totalMatches, 0);
  assert.equal(emptyStats.winRatePct, 0);
  assert.equal(emptyStats.favoriteSector, null);

  const lyon = buildCustomMissionLocation({
    lat: 45.7577,
    lng: 4.8321,
    displayName: 'Place Bellecour',
    formattedAddress: 'Place Bellecour, Lyon',
  });

  const winRun: RunSummary = {
    outcome: 'victory',
    waveReached: 5,
    totalWaves: 5,
    hqHp: 820,
    hqMaxHp: 1000,
    kills: 142,
    turretsBuilt: 7,
    energyRemaining: 410,
    elapsedSeconds: 315,
    score: 18500,
    bestScore: 18500,
  };
  const lossRun: RunSummary = {
    outcome: 'defeat',
    waveReached: 3,
    totalWaves: 5,
    hqHp: 0,
    hqMaxHp: 1000,
    kills: 58,
    turretsBuilt: 4,
    energyRemaining: 90,
    elapsedSeconds: 185,
    score: 6200,
    bestScore: 18500,
  };

  let history = appendMatchHistory([], winRun, lyon, 10_000, 10);
  history = appendMatchHistory(history, lossRun, DEFAULT_PARIS_LOCATION, 20_000, 10);
  history = appendMatchHistory(history, winRun, lyon, 30_000, 10);

  assert.equal(history.length, 3);
  assert.equal(history[0].locationName, 'Place Bellecour');
  assert.equal(history[1].locationName, 'Paris · Tour Eiffel');

  const stats = computeLifetimeStats(history);
  assert.equal(stats.totalMatches, 3);
  assert.equal(stats.victories, 2);
  assert.equal(stats.defeats, 1);
  assert.equal(stats.winRatePct, 67);
  assert.equal(stats.bestScore, 18500);
  assert.equal(stats.totalKills, 342);
  assert.equal(stats.totalTurretsBuilt, 18);
  assert.equal(stats.totalElapsedSeconds, 815);
  assert.equal(stats.favoriteSector, 'Place Bellecour');
});

test('parseAddressHistoryJson and parseMatchHistoryJson safely reject malformed data', () => {
  assert.deepEqual(parseAddressHistoryJson(null), []);
  assert.deepEqual(parseAddressHistoryJson('{bad json'), []);
  assert.deepEqual(parseAddressHistoryJson('[{"foo":1}]'), []);

  assert.deepEqual(parseMatchHistoryJson(null), []);
  assert.deepEqual(parseMatchHistoryJson('not-json'), []);
  assert.deepEqual(parseMatchHistoryJson('[{"outcome":"unknown"}]'), []);
});

test('formatDurationCompact and formatRelativeDateFr format human-readable French strings', () => {
  assert.equal(formatDurationCompact(45), '45s');
  assert.equal(formatDurationCompact(185), '3m 05s');
  assert.equal(formatDurationCompact(3725), '1h 02m');

  const now = 1_700_000_000_000;
  assert.equal(formatRelativeDateFr(now - 20_000, now), 'À l’instant');
  assert.equal(formatRelativeDateFr(now - 10 * 60_000, now), 'Il y a 10 min');
  assert.equal(formatRelativeDateFr(now - 3 * 3600_000, now), 'Il y a 3 h');
  assert.equal(formatRelativeDateFr(now - 30 * 3600_000, now), 'Hier');
});
