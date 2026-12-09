import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompactRadarTag,
  buildCustomMissionLocation,
  extractShortPlaceTitle,
  parseCoordinateInput,
} from './addressUtils';

test('parseCoordinateInput parses decimal, space-separated, negative, and hemisphere coordinates', () => {
  assert.deepEqual(parseCoordinateInput('48.8738, 2.2950'), {
    lat: 48.8738,
    lng: 2.295,
  });
  assert.deepEqual(parseCoordinateInput('-33.8568 151.2153'), {
    lat: -33.8568,
    lng: 151.2153,
  });
  assert.deepEqual(parseCoordinateInput('40.7484° N, 73.9857° W'), {
    lat: 40.7484,
    lng: -73.9857,
  });
  assert.deepEqual(parseCoordinateInput('33.8568 S; 151.2153 E'), {
    lat: -33.8568,
    lng: 151.2153,
  });
});

test('parseCoordinateInput rejects free-text addresses and out-of-range coordinates', () => {
  assert.equal(parseCoordinateInput('Place Bellecour, Lyon'), null);
  assert.equal(parseCoordinateInput('10 rue de Rivoli Paris'), null);
  assert.equal(parseCoordinateInput('95.0, 2.3'), null);
  assert.equal(parseCoordinateInput('48.8, 190.5'), null);
  assert.equal(parseCoordinateInput(''), null);
});

test('buildCustomMissionLocation produces clean tactical labels, cityName, and radarTag', () => {
  const loc = buildCustomMissionLocation({
    lat: 45.7578,
    lng: 4.832,
    displayName: 'Place Bellecour',
    formattedAddress: 'Place Bellecour, 69002 Lyon, France',
  });

  assert.equal(loc.isCustom, true);
  assert.equal(loc.cityName, 'Place Bellecour');
  assert.equal(loc.radarTag, 'PLACE BELLECOU');
  assert.ok(loc.label.startsWith('SECTEUR CUSTOM · '));
  assert.ok(loc.label.includes('LYON'));
});

test('extractShortPlaceTitle and buildCompactRadarTag normalize accents and fallbacks', () => {
  assert.equal(
    extractShortPlaceTitle('', 'Château de Versailles, Place d’Armes, Versailles'),
    'Château de Versailles'
  );
  assert.equal(buildCompactRadarTag('Château de Versailles'), 'CHATEAU DE VER');
  assert.equal(buildCompactRadarTag(''), 'CUSTOM');
});
