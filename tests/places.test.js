import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildPlaces } from '../scripts/places.mjs';
import { buildTransitDataset, validateTransitDataset } from '../scripts/transit-data.mjs';
import { buildWalkingTransferCandidates, isPlannable, planJourneys, rankSearchPlaces } from '../src/places.js';
import { routeColor, routeFamily } from '../src/routeColors.mjs';

const stop = (id, name, lat, lon, routes = [], is_station = false) => ({ id, name, lat, lon, routes, is_station });
const sourceFixture = (stops, routes) => ({
  city: { id: 'test', name: 'Test City' },
  systems: [{ id: 'sys', name: 'Test Network', operator: 'Test Operator', mode: 'bus' }],
  routes: routes.map(route => ({ system: 'sys', status: 'operational', ...route })), stops,
});

test('generated dataset loads with valid unique IDs, references, coordinates, shapes and labels', async () => {
  const data = JSON.parse(await readFile(fileURLToPath(new URL('../public/data/transit.json', import.meta.url)), 'utf8'));
  assert.equal(validateTransitDataset(data), true);
  assert.ok(data.routes.length > 0 && data.places.length > 0);
  assert.equal(new Set(data.places.map(place => place.display_name.toLocaleLowerCase())).size, data.places.length);
  const stopIds = new Set(data.stops.map(stop => stop.id));
  assert.equal(data.stops.some(stop => !data.patterns.some(pattern => pattern.stop_ids.includes(stop.id))), false);
  assert.equal(data.places.every(place => place.underlying_stop_ids.every(id => stopIds.has(id))), true);
  assert.equal(data.shapes.every(shape => data.routes.some(route => route.id === shape.route_id)), true);
});

test('generated route colors and Red Line fare use the central source mapping', async () => {
  const data = JSON.parse(await readFile(fileURLToPath(new URL('../public/data/transit.json', import.meta.url)), 'utf8'));
  const byCode = new Map(data.routes.map(route => [route.code, route]));
  for (const [code, color] of Object.entries({ RED: '#E31B23', ORANGE: '#F28C00', BLUE: '#1976D2', GREEN: '#2E9B4B', 'FR-01': '#123A8C', 'FR-02': '#17C9D2', 'FR-03A': '#B73168', 'FR-04A': '#E64A8D', 'FR-05': '#F28C00', 'FR-06': '#FF6F61', 'FR-07': '#75E62A' })) {
    assert.equal(byCode.get(code)?.color, color, `${code} color`);
  }
  assert.equal(data.routes.every(route => route.color === routeColor(route)), true);
  assert.equal(data.routes.every(route => typeof route.public_catalogue === 'boolean'), true);
  const publicRouteIds = new Set(data.routes.filter(route => route.public_catalogue).map(route => route.id));
  assert.deepEqual({
    metrobus: data.routes.filter(route => route.public_catalogue && routeFamily(route) === 'metrobus').length,
    islamabad: data.routes.filter(route => route.public_catalogue && routeFamily(route) === 'islamabad').length,
    rawalpindiElectric: data.routes.filter(route => route.public_catalogue && routeFamily(route) === 'rawalpindi-electric').length,
    total: publicRouteIds.size,
    hidden: data.routes.length - publicRouteIds.size,
    wagon: data.routes.filter(route => /private wagons/i.test(route.network || '') && route.status === 'unverified' && !route.public_catalogue).length,
  }, { metrobus: 4, islamabad: 24, rawalpindiElectric: 7, total: 35, hidden: 104, wagon: 88 });
  for (const code of ['RED', 'RED-537', 'RED-538']) assert.equal(byCode.get(code)?.fare?.flat, 30, `${code} fare`);
  for (const code of ['RED-537', 'RED-538']) {
    assert.equal(byCode.get(code)?.public_catalogue, false, `${code} hidden from catalogue`);
    assert.equal(byCode.get(code)?.parent_route_id, byCode.get('RED')?.id, `${code} parent route`);
  }
  assert.equal(data.routes.filter(route => route.public_catalogue && route.status !== 'planned' && route.status !== 'historical' && route.status !== 'suspended' && route.code.match(/^(RED|ORANGE|BLUE|GREEN)$/)).length, 4);
  assert.equal(routeFamily({ code: 'RWP-EB-01', network: 'Rawalpindi Electric Bus (Punjab Green Electric Bus)' }), 'rawalpindi-electric');
  assert.equal(routeFamily({ code: 'PMA-RWP-1', network: 'Rawalpindi Integrated Transportation System Phase I (PMA plan)' }), 'hidden');
  const rwpElectric = data.routes.filter(route => route.network.includes('Rawalpindi Electric Bus') && route.status === 'operational');
  assert.equal(rwpElectric.length, 7);
  assert.equal(rwpElectric.every(route => routeFamily(route) === 'rawalpindi-electric'), true);
  const plannedPma = data.routes.filter(route => route.code.startsWith('PMA-RWP-'));
  assert.equal(plannedPma.length, 6);
  assert.equal(plannedPma.every(route => route.status === 'planned' && !isPlannable(route)), true);
  assert.equal(routeColor({ code: 'FR-08A' }), '#C06B2E');
});

test('nearby compatible platforms form one place and routing still follows physical stop IDs', () => {
  const stops = [stop('origin-a', 'Central Station', 33.7, 73, [0], true), stop('origin-b', 'Central Station', 33.7002, 73, [1], true), stop('dest', 'Market', 33.71, 73.01, [0, 1])];
  const routes = [{ key: 'r1', id: 'FR-01', name: 'Route 1', stops: ['origin-a', 'dest'] }, { key: 'r2', id: 'FR-02', name: 'Route 2', stops: ['origin-b', 'dest'] }];
  const data = buildTransitDataset(sourceFixture(stops, routes));
  const origin = data.places.find(place => place.display_name === 'Central Station');
  const destination = data.places.find(place => place.display_name === 'Market');
  assert.deepEqual(origin.underlying_stop_ids, ['origin-a', 'origin-b']);
  assert.equal(planJourneys(data, origin, destination)[0].legs[0].pattern.stops[0].id, 'origin-a');
  assert.deepEqual(new Set(rankSearchPlaces(data.places, 'central')[0].underlying_stop_ids), new Set(['origin-a', 'origin-b']));
});

test('distant same-name stops are not merged', () => {
  const places = buildPlaces([stop('a', 'Saddar', 33.6, 73, [0]), stop('b', 'Saddar', 33.9, 72.9, [1])], [
    { id: 'r1', code: 'R1' }, { id: 'r2', code: 'R2' },
  ], [{ id: 'p1', route_id: 'r1', stop_ids: ['a'] }, { id: 'p2', route_id: 'r2', stop_ids: ['b'] }]);
  assert.equal(places.length, 2);
  assert.notEqual(places[0].display_name, places[1].display_name);
});

test('common city searches have unique labels and keep meaningful distinct places separate', async () => {
  const data = JSON.parse(await readFile(fileURLToPath(new URL('../public/data/transit.json', import.meta.url)), 'utf8'));
  for (const query of ['PIMS', 'Saddar', 'Faizabad', '6th Road', 'Secretariat', 'Rawat', 'Koral', 'Khanna Pul', 'NUST', 'Centaurus', 'Airport']) {
    const results = rankSearchPlaces(data.places, query, 20);
    const labels = results.map(place => place.display_name.toLocaleLowerCase());
    assert.equal(new Set(labels).size, labels.length, `duplicate labels for ${query}`);
    assert.equal(results.some(place => place.underlying_stop_ids.length === 0), false, `unmapped result for ${query}`);
  }
  assert.ok(rankSearchPlaces(data.places, 'pims', 1)[0].display_name.startsWith('PIMS'));
  const publicRouteIds = new Set(data.routes.filter(route => route.public_catalogue).map(route => route.id));
  assert.equal(data.places.every(place => place.route_ids.every(id => publicRouteIds.has(id))), true);
  assert.ok(rankSearchPlaces(data.places, 'pims').some(place => place.display_name === 'PIMS Hospital'));
  assert.equal(rankSearchPlaces(data.places, 'centaurus').length, 0, 'do not invent an alias missing from the source');
  assert.equal(rankSearchPlaces(data.places, 'koral chowk').some(place => place.display_name.includes('Wagon stop')), false);
  assert.equal(rankSearchPlaces(data.places, 'koral chowk').some(place => place.display_name.includes('Wagon stop')), false);
  assert.ok(rankSearchPlaces(data.places, 'faizabad').some(place => place.display_name.includes('Faizabad Metro')));
  assert.equal(rankSearchPlaces(data.places, 'airport').some(place => place.display_name.includes('to Melody')), false);
  assert.equal(rankSearchPlaces(data.places, 'secretariat', 20).some(place => place.display_name.startsWith('Airport —')), false);
  const aliasPlace = data.places.find(place => place.aliases.some(alias => /\p{L}/u.test(alias)));
  assert.ok(aliasPlace && rankSearchPlaces(data.places, aliasPlace.aliases.find(alias => /\p{L}/u.test(alias))).some(place => place.id === aliasPlace.id));
});

test('journey planning allows operational and unverified routes only', () => {
  const stops = [stop('a', 'Origin', 33, 73, [0, 1, 2, 3, 4]), stop('b', 'Destination', 33.1, 73.1, [0, 1, 2, 3, 4])];
  const statuses = ['operational', 'unverified', 'planned', 'suspended', 'historical'];
  const routes = statuses.map((status, index) => ({ key: `r${index}`, id: `FR-0${index + 1}`, name: `Route ${status}`, status, stops: ['a', 'b'] }));
  const data = buildTransitDataset(sourceFixture(stops, routes));
  const origin = data.places.find(place => place.underlying_stop_ids.includes('a'));
  const destination = data.places.find(place => place.underlying_stop_ids.includes('b'));
  assert.deepEqual(new Set(planJourneys(data, origin, destination).map(journey => journey.legs[0].route.status)), new Set(['operational', 'unverified']));
});

test('journey planning can add a mapped walking transfer between nearby distinct stops', () => {
  const data = buildTransitDataset(sourceFixture([
    stop('origin', 'Start Plaza', 33.7, 73, [0]),
    stop('red-exit', 'North Atrium', 33.71, 73, [0]),
    stop('orange-entry', 'Canal Gate', 33.7118, 73, [1]),
    stop('destination', 'Finish Plaza', 33.72, 73, [1]),
  ], [
    { key: 'red', id: 'FR-01', name: 'Red', stops: ['origin', 'red-exit'] },
    { key: 'orange', id: 'FR-02', name: 'Orange', stops: ['orange-entry', 'destination'] },
  ]));
  const origin = data.places.find(place => place.underlying_stop_ids.includes('origin'));
  const destination = data.places.find(place => place.underlying_stop_ids.includes('destination'));
  const transfers = buildWalkingTransferCandidates(data, 250);
  const journey = planJourneys(data, origin, destination, transfers).find(item => item.legs.length === 2);
  assert.ok(journey, 'the second bus should be reachable after the short walk');
  assert.deepEqual(journey.legs.map(leg => leg.route.code), ['FR-01', 'FR-02']);
  assert.equal(journey.walkingTransfers.length, 1);
  assert.deepEqual([journey.walkingTransfers[0].fromStopId, journey.walkingTransfers[0].toStopId], ['red-exit', 'orange-entry']);
});

test('service eligibility is independent of data confidence', () => {
  assert.equal(isPlannable({ public_catalogue: true, code: 'FR-01', network: 'CDA feeder', status: 'operational', confidence: 'low' }), true);
  assert.equal(isPlannable({ public_catalogue: true, code: 'FR-01', network: 'CDA feeder', status: 'unverified', confidence: 'low' }), true);
  for (const status of ['planned', 'suspended', 'historical']) {
    for (const confidence of ['high', 'medium', 'low']) assert.equal(isPlannable({ public_catalogue: true, code: 'FR-01', network: 'CDA feeder', status, confidence }), false);
  }
});

test('the planner reaches Hoon Dhamial from Rawal Dam Colony within four bus legs', async () => {
  const data = JSON.parse(await readFile(new URL('../public/data/transit.json', import.meta.url), 'utf8'));
  const origin = data.places.find(place => place.display_name === 'Rawal Dam Colony');
  const destination = data.places.find(place => place.display_name === 'Hoon Dhamial');
  assert.ok(origin && destination);
  const candidates = buildWalkingTransferCandidates(data);
  const results = planJourneys(data, origin, destination, candidates);
  assert.ok(results.some(journey => journey.legs.length <= 4 && journey.legs.every(leg => isPlannable(leg.route))));
});

test('optional fare, schedule and shape data may be missing without blocking routing', () => {
  const data = buildTransitDataset(sourceFixture([stop('a', 'A', 33, 73), stop('b', 'B', 33.1, 73.1)], [{ key: 'r', id: 'FR-01', name: 'R', stops: ['a', 'b'] }]));
  assert.equal('fare' in data.routes[0], false);
  assert.deepEqual(data.schedules, []);
  assert.deepEqual(data.shapes, []);
  const journey = planJourneys(data, data.places.find(p => p.underlying_stop_ids.includes('a')), data.places.find(p => p.underlying_stop_ids.includes('b')))[0];
  assert.equal(journey.fare, null);
});

test('broken references, coordinates, fares, schedules and geometry fail validation', () => {
  const data = buildTransitDataset(sourceFixture([stop('a', 'A', 33, 73), stop('b', 'B', 33.1, 73.1)], [{ key: 'r', id: 'FR-01', name: 'R', stops: ['a', 'b'] }]));
  const badPattern = structuredClone(data); badPattern.patterns[0].route_id = 'missing';
  assert.throws(() => validateTransitDataset(badPattern), /invalid route/);
  const badPlace = structuredClone(data); badPlace.places[0].underlying_stop_ids = ['missing'];
  assert.throws(() => validateTransitDataset(badPlace), /invalid stop/);
  const badShape = structuredClone(data); badShape.shapes = [{ id: 'bad', route_id: 'r', encoded_polyline: '!' }];
  assert.throws(() => validateTransitDataset(badShape), /geometry|points/);
  const badCoordinates = sourceFixture([stop('a', 'A', 91, 73), stop('b', 'B', 33, 73)], []);
  assert.throws(() => buildTransitDataset(badCoordinates), /Invalid coordinates/);
  const negativeFare = sourceFixture([stop('a', 'A', 33, 73), stop('b', 'B', 33.1, 73.1)], [{ key: 'r', id: 'R', name: 'R', stops: ['a', 'b'], fare: { type: 'flat', flat: -1 } }]);
  assert.throws(() => buildTransitDataset(negativeFare), /negative fare/);
  const badSchedule = sourceFixture([stop('a', 'A', 33, 73), stop('b', 'B', 33.1, 73.1)], [{ key: 'r', id: 'R', name: 'R', stops: ['a', 'b'], departures: [{ from: 'A', times: ['25:90'] }] }]);
  assert.throws(() => buildTransitDataset(badSchedule), /invalid time/);
});

