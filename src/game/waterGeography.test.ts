import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CITY_WATER_PROFILES,
  clampGroundPositionToLand,
  findDryLandDropZone,
  getCityGroundCorridors,
  getCityNavalCorridors,
  isPointInWater,
  requiresCarrierLandDrop,
} from './waterGeography';
import type { CityPresetId } from './types';

test('Water predicates accurately classify Seine (Paris), Harbor (New York), Thames (London), and dry inland cities', () => {
  // Paris: Eiffel Tower (0,0) is dry land; Seine center (-108, -125) is water
  assert.equal(isPointInWater(0, 0, 'paris'), false);
  assert.equal(isPointInWater(-108, -125, 'paris'), true);

  // New York: Liberty Island (0,0) is dry; harbor beyond 88m is water
  assert.equal(isPointInWater(0, 0, 'new-york'), false);
  assert.equal(isPointInWater(60, 20, 'new-york'), false);
  assert.equal(isPointInWater(150, 0, 'new-york'), true);
  assert.equal(isPointInWater(-140, 120, 'new-york'), true);

  // London: Big Ben (0,0) & West streets are dry; Thames East (x = 120) is water
  assert.equal(isPointInWater(0, 0, 'london'), false);
  assert.equal(isPointInWater(-120, 40, 'london'), false);
  assert.equal(isPointInWater(120, 0, 'london'), true);

  // Inland cities have no water barriers
  assert.equal(isPointInWater(150, 150, 'rome'), false);
  assert.equal(isPointInWater(-120, -120, 'tokyo'), false);
  assert.equal(isPointInWater(120, 0, 'giza'), false);
});

test('Zero ground corridor waypoints ever fall inside water on any city', () => {
  const cities = Object.keys(CITY_WATER_PROFILES) as CityPresetId[];
  for (const cityId of cities) {
    const corridors = getCityGroundCorridors(cityId);
    assert.ok(corridors.length >= 3, `${cityId} must define ground corridors`);
    for (const c of corridors) {
      for (const wp of c.waypoints) {
        assert.equal(
          isPointInWater(wp.x, wp.z, cityId),
          false,
          `Ground waypoint (${wp.x},${wp.z}) on ${cityId} corridor "${c.name}" must be on dry land`
        );
      }
    }
  }
});

test('All water cities provide navigable naval corridors staying strictly inside water', () => {
  const waterCities: CityPresetId[] = ['paris', 'new-york', 'london'];
  for (const cityId of waterCities) {
    const naval = getCityNavalCorridors(cityId);
    assert.ok(naval.length >= 2, `${cityId} must define naval Manta corridors`);
    for (const lane of naval) {
      for (const wp of [...lane.waypoints, ...lane.loiterTrack]) {
        assert.equal(
          isPointInWater(wp.x, wp.z, cityId),
          true,
          `Naval waypoint (${wp.x},${wp.z}) on ${cityId} lane "${lane.name}" must be in water`
        );
      }
    }
  }
  assert.equal(getCityNavalCorridors('giza').length, 0);
});

test('findDryLandDropZone always returns verified dry land even when preferred point is in water', () => {
  // Island map (New York) requires Carrier land drops for ground forces
  assert.equal(requiresCarrierLandDrop('new-york'), true);
  assert.equal(requiresCarrierLandDrop('paris'), false);

  const nyDrop = findDryLandDropZone(200, -180, 'new-york');
  assert.equal(isPointInWater(nyDrop.x, nyDrop.z, 'new-york'), false);
  assert.ok(Math.hypot(nyDrop.x, nyDrop.z) >= 50, 'Drop zone stays outside HQ dome');

  const parisDrop = findDryLandDropZone(-108, -125, 'paris');
  assert.equal(isPointInWater(parisDrop.x, parisDrop.z, 'paris'), false);

  const londonDrop = findDryLandDropZone(140, 20, 'london');
  assert.equal(isPointInWater(londonDrop.x, londonDrop.z, 'london'), false);
});

test('clampGroundPositionToLand blocks ground units from walking into water', () => {
  const clampedLondon = clampGroundPositionToLand(58, 10, 82, 10, 'london');
  assert.equal(isPointInWater(clampedLondon.x, clampedLondon.z, 'london'), false);

  const clampedNy = clampGroundPositionToLand(70, 0, 110, 0, 'new-york');
  assert.equal(isPointInWater(clampedNy.x, clampedNy.z, 'new-york'), false);
});
