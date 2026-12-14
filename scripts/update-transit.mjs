import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlaces } from './places.mjs';
import { fetchPakBusSources } from './pakbus-feed.mjs';
import { validateTransitDataset } from './transit-data.mjs';
import { isPublicRoute, routeFamily } from '../src/routeColors.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataFile = path.join(root, 'public', 'data', 'transit.json');
const reportFile = path.join(root, 'reports', 'pakbus_import.md');
const RED_LINE_FARE_PKR = 30;
const SPECIAL_CODE_MAP = Object.freeze({
  RED: 'RLRT01', BLUE: 'FRB-1', GREEN: 'FRG-1',
  'RFR-99': 'EV05109', 'RWP-EB-01': 'EV05110', 'RWP-EB-01X': 'EV0511A',
  'RWP-EB-02': 'EV05102', 'RWP-EB-03': 'EV05104', 'RWP-EB-04': 'EV05105', 'RWP-EB-05': 'EV05101',
});
const FROZEN_PUBLIC_COUNTS = Object.freeze({ metrobus: 4, islamabad: 24, 'rawalpindi-electric': 7 });
const FROZEN_HIDDEN_COUNT = 104;
const FROZEN_WAGON_COUNT = 88;

let originalText;
try { originalText = await readFile(dataFile, 'utf8'); }
catch (error) {
  if (error.code === 'ENOENT') throw new Error(`Missing frozen Rahnuma dataset at ${dataFile}; restore the committed runtime seed before updating.`, { cause: error });
  throw error;
}
const original = parseJson(originalText, 'existing Rahnuma transit dataset');
const sources = await fetchPakBusSources();
const dataset = updateFromPakBus(original, sources);
validateTransitDataset(dataset);
validateFrozenCatalogue(original, dataset);

const encoded = `${JSON.stringify(dataset)}\n`;
const nextFile = `${dataFile}.next`;
await mkdir(path.dirname(dataFile), { recursive: true });
await writeFile(nextFile, encoded, 'utf8');
await rename(nextFile, dataFile);
const summary = countRoutes(dataset);
const unmatched = getPublicRoutes(original).filter(route => !sources.matchedRouteIds.has(route.id)).map(route => route.code);
const report = [
  '# PakBus transit update', '',
  `- Catalogue date: ${sources.catalogueInfo.asOf || 'not supplied'}`,
  `- GTFS service dates: ${sources.feed.startDate || 'unknown'} to ${sources.feed.endDate || 'unknown'}`,
  `- Catalogue URL: ${sources.catalogueInfo.downloadUrl}`,
  '- Feed listing URL: https://pakbus.app/gtfs/feeds.json',
  `- GTFS URL: ${sources.feed.archiveUrl || sources.feed.downloadUrl}`,
  `- Catalogue SHA-256: ${sources.checksums.catalogue} (verified)`,
  `- GTFS SHA-256: ${sources.checksums.gtfs} (verified)`,
  `- Source catalogue routes: ${sources.catalogue.routes.length}; Islamabad/Rawalpindi routes: ${sources.twinCityRoutes}`,
  `- GTFS routes/stops/trips/stop times/shapes rows: ${sources.gtfs.routes.length}/${sources.gtfs.stops.length}/${sources.gtfs.trips.length}/${sources.gtfs.stop_times.length}/${sources.gtfs.shapes?.length || 0}`,
  `- Public routes: ${summary.publicTotal}; Metrobus ${summary.metrobus}, Islamabad/CDA ${summary.islamabad}, Rawalpindi Electric Bus ${summary['rawalpindi-electric']}`,
  `- Hidden routes: ${summary.hidden}; hidden unverified wagon/local records: ${summary.hiddenWagons}`,
  `- Routes refreshed from PakBus: ${sources.matchedRouteIds.size}; retained from frozen Rahnuma reference because absent from this PakBus catalogue: ${unmatched.length ? unmatched.join(', ') : 'none'}`,
  `- Generated dataset size: ${Buffer.byteLength(encoded)} bytes`,
  '- Validation: passed; output replaced atomically after checksum and schema validation.', '',
].join('\n');
await mkdir(path.dirname(reportFile), { recursive: true });
await writeFile(reportFile, report, 'utf8');
console.log(report);

function updateFromPakBus(seed, sources) {
  if (!Array.isArray(seed.routes) || !Array.isArray(seed.stops) || !Array.isArray(seed.patterns)) throw new Error('Existing frozen Rahnuma dataset is missing routes, stops, or patterns.');
  const cityRoutes = sources.catalogue.routes.filter(route => /^(islamabad|rawalpindi)$/i.test(route.city || ''));
  if (!cityRoutes.length) throw new Error('PakBus catalogue has no Islamabad or Rawalpindi routes.');
  sources.twinCityRoutes = cityRoutes.length;
  const gtfsRoutes = new Map(sources.gtfs.routes.map(route => [route.route_id, route]));
  const gtfsStops = new Map(sources.gtfs.stops.map(stop => [stop.stop_id, stop]));
  const catalogByCode = new Map();
  for (const route of cityRoutes) {
    const key = normalizeCode(route.code);
    catalogByCode.set(key, [...(catalogByCode.get(key) || []), route]);
  }
  const sourceByRahnumaId = new Map();
  for (const route of getPublicRoutes(seed)) {
    const sourceCode = SPECIAL_CODE_MAP[route.code] || route.code;
    const matches = catalogByCode.get(normalizeCode(sourceCode)) || [];
    if (matches.length > 1) throw new Error(`PakBus catalogue has ambiguous Twin Cities entries for Rahnuma ${route.code}.`);
    if (matches.length === 1) sourceByRahnumaId.set(route.id, matches[0]);
  }
  sources.matchedRouteIds = new Set(sourceByRahnumaId.keys());

  const routes = seed.routes.map(route => ({ ...route, fare: route.fare ? structuredClone(route.fare) : undefined }));
  const routeById = new Map(routes.map(route => [route.id, route]));
  const replacedIds = new Set(sourceByRahnumaId.keys());
  const patterns = seed.patterns.filter(pattern => !replacedIds.has(pattern.route_id)).map(pattern => structuredClone(pattern));
  const stopsById = new Map(seed.stops.map(stop => [stop.id, structuredClone(stop)]));
  const shapes = seed.shapes.filter(shape => !replacedIds.has(shape.route_id)).map(shape => structuredClone(shape));
  const scheduleByRoute = new Map(seed.schedules.filter(schedule => !replacedIds.has(schedule.route_id)).map(schedule => [schedule.route_id, structuredClone(schedule)]));
  const sourceStopsById = new Map();
  const routeIdsByPakBusId = new Map();

  for (const [rahnumaId, catalogRoute] of sourceByRahnumaId) {
    const rahnumaRoute = routeById.get(rahnumaId);
    if (!Array.isArray(catalogRoute.directions) || !catalogRoute.directions.length) throw new Error(`PakBus route ${catalogRoute.code} has no usable directions.`);
    const validDirections = catalogRoute.directions.filter(direction => Array.isArray(direction.stops) && direction.stops.length >= 2);
    if (!validDirections.length) throw new Error(`PakBus route ${catalogRoute.code} has no direction with at least two ordered stops.`);
    for (const direction of validDirections) {
      const stopIds = direction.stops.map(sourceStop => {
        if (!sourceStop.id || !sourceStop.name?.trim()) throw new Error(`PakBus route ${catalogRoute.code}/${direction.id} contains a stop with a missing ID or name.`);
        const stopId = `pakbus:${sourceStop.id}`;
        const gtfsStop = gtfsStops.get(sourceStop.id);
        const latitude = sourceStop.locationUsable === false ? null : finiteCoord(sourceStop.latitude, gtfsStop?.stop_lat);
        const longitude = sourceStop.locationUsable === false ? null : finiteCoord(sourceStop.longitude, gtfsStop?.stop_lon);
        const stop = { id: stopId, name: sourceStop.name.trim(), latitude, longitude,
          is_station: gtfsStop?.location_type === '1' || /\bmetro(?:bus)?(?:\s+station)?\b/i.test(sourceStop.name) };
        const previous = sourceStopsById.get(stopId);
        if (previous && (previous.name !== stop.name || previous.latitude !== stop.latitude || previous.longitude !== stop.longitude)) {
          throw new Error(`PakBus catalogue gives conflicting details for stop ${sourceStop.id}.`);
        }
        sourceStopsById.set(stopId, stop);
        stopsById.set(stopId, stop);
        if (!routeIdsByPakBusId.has(sourceStop.id)) routeIdsByPakBusId.set(sourceStop.id, new Set());
        routeIdsByPakBusId.get(sourceStop.id).add(rahnumaId);
        return stopId;
      });
      patterns.push({ id: `pattern:pakbus:${rahnumaId}:${direction.id}`, route_id: rahnumaId, direction: direction.name || null, stop_ids: stopIds });
    }

    if (catalogRoute.fare && Number.isFinite(catalogRoute.fare.amount) && catalogRoute.fare.amount >= 0) {
      rahnumaRoute.fare = { type: 'flat', currency: catalogRoute.fare.currency || 'PKR', flat: catalogRoute.fare.amount };
    } else if (catalogRoute.fare === null) delete rahnumaRoute.fare;
    if (rahnumaRoute.code === 'RED') rahnumaRoute.fare = { type: 'flat', currency: 'PKR', flat: RED_LINE_FARE_PKR };
  }

  const publicByPakBusRouteId = new Map([...sourceByRahnumaId].map(([rahnumaId, route]) => [route.id, rahnumaId]));
  const sourceShapes = buildRouteShapes(sources.gtfs, publicByPakBusRouteId);
  shapes.push(...sourceShapes);
  for (const [pakBusRouteId, rahnumaId] of publicByPakBusRouteId) {
    const gtfsRoute = gtfsRoutes.get(pakBusRouteId);
    if (!gtfsRoute) throw new Error(`PakBus GTFS routes.txt is missing catalogue route ${pakBusRouteId}.`);
    const schedule = buildSchedule(sources.gtfs, pakBusRouteId, catalogByCode);
    if (schedule) scheduleByRoute.set(rahnumaId, { ...schedule, route_id: rahnumaId });
  }

  // Retain hidden reference records and any publicly frozen service not in PakBus. Only replaced public patterns move to PakBus stop IDs.
  const referencedStopIds = new Set(patterns.flatMap(pattern => pattern.stop_ids));
  const stops = [...stopsById.values()].filter(stop => referencedStopIds.has(stop.id));
  const publicRoutes = routes.filter(isPublicRoute);
  const publicRouteIds = new Set(publicRoutes.map(route => route.id));
  const publicPatterns = patterns.filter(pattern => publicRouteIds.has(pattern.route_id));
  const publicStopIds = new Set(publicPatterns.flatMap(pattern => pattern.stop_ids));
  const publicStops = stops.filter(stop => publicStopIds.has(stop.id)).map(stop => ({
    id: stop.id, name: stop.name, name_ur: null, latitude: stop.latitude, longitude: stop.longitude,
    is_station: Boolean(stop.is_station), aliases: [],
  }));
  const places = buildPlaces(publicStops, publicRoutes, publicPatterns);
  const data = {
    ...seed,
    attribution: 'PakBus route catalogue and GTFS; © OpenStreetMap contributors',
    places, stops, routes, patterns, shapes, schedules: [...scheduleByRoute.values()],
  };
  validateTransitDataset(data);
  return data;
}

function buildSchedule(gtfs, routeId) {
  const trips = gtfs.trips.filter(trip => trip.route_id === routeId);
  if (!trips.length) return null;
  const stopTimesByTrip = new Map();
  for (const row of gtfs.stop_times) {
    if (!stopTimesByTrip.has(row.trip_id)) stopTimesByTrip.set(row.trip_id, []);
    stopTimesByTrip.get(row.trip_id).push(row);
  }
  const directions = new Map();
  for (const trip of trips) {
    const tripStops = stopTimesByTrip.get(trip.trip_id) || [];
    if (!tripStops.length) continue;
    tripStops.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
    const first = tripStops[0];
    const time = first.departure_time || first.arrival_time;
    if (!validClockTime(time)) continue;
    const label = trip.trip_headsign || (trip.direction_id === '1' ? 'Return' : 'Outbound');
    directions.set(label, [...(directions.get(label) || []), time]);
  }
  const departures = [...directions].map(([from, values]) => ({ from, times: [...new Set(values)].sort().slice(0, 50) })).filter(group => group.times.length);
  if (!departures.length) return null;
  const times = departures.flatMap(group => group.times).sort();
  return { headway_min: null, hours: { start: times[0], end: times.at(-1) }, stop_times: null, departures };
}

function buildRouteShapes(gtfs, rahnumaByPakBusRouteId) {
  if (!gtfs.shapes?.length) return [];
  const routeByShape = new Map();
  for (const trip of gtfs.trips) {
    const routeId = rahnumaByPakBusRouteId.get(trip.route_id);
    if (routeId && trip.shape_id) routeByShape.set(trip.shape_id, routeId);
  }
  const pointsByShape = new Map();
  for (const row of gtfs.shapes) {
    if (!routeByShape.has(row.shape_id)) continue;
    const point = [Number(row.shape_pt_lat), Number(row.shape_pt_lon)];
    if (point.every(Number.isFinite) && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180) {
      if (!pointsByShape.has(row.shape_id)) pointsByShape.set(row.shape_id, []);
      pointsByShape.get(row.shape_id).push({ sequence: Number(row.shape_pt_sequence), point });
    }
  }
  const shapes = [];
  for (const [shapeId, entries] of pointsByShape) {
    const points = entries.sort((a, b) => a.sequence - b.sequence).map(entry => entry.point);
    if (points.length >= 2) shapes.push({ id: `shape:pakbus:${routeByShape.get(shapeId)}:${shapeId}`, route_id: routeByShape.get(shapeId), encoded_polyline: encodePolyline(points) });
  }
  return shapes;
}

function encodePolyline(points) {
  let lastLat = 0, lastLon = 0, encoded = '';
  const encodeValue = value => {
    let chunk = value < 0 ? ~(value << 1) : value << 1;
    while (chunk >= 0x20) { encoded += String.fromCharCode((0x20 | (chunk & 0x1f)) + 63); chunk >>= 5; }
    encoded += String.fromCharCode(chunk + 63);
  };
  for (const [latitude, longitude] of points) {
    const lat = Math.round(latitude * 1e5), lon = Math.round(longitude * 1e5);
    encodeValue(lat - lastLat); encodeValue(lon - lastLon); lastLat = lat; lastLon = lon;
  }
  return encoded;
}

function validateFrozenCatalogue(before, after) {
  const priorById = new Map(before.routes.map(route => [route.id, route]));
  if (after.routes.length !== before.routes.length) throw new Error(`Frozen route total changed: expected ${before.routes.length}, got ${after.routes.length}.`);
  for (const route of after.routes) {
    const prior = priorById.get(route.id);
    if (!prior || prior.code !== route.code || prior.status !== route.status || prior.public_catalogue !== route.public_catalogue) {
      throw new Error(`Frozen public/hidden route identity or eligibility changed for ${route.code}.`);
    }
  }
  const counts = countRoutes(after);
  for (const [family, expected] of Object.entries(FROZEN_PUBLIC_COUNTS)) if (counts[family] !== expected) throw new Error(`Frozen ${family} public count changed: expected ${expected}, got ${counts[family]}.`);
  if (counts.hidden !== FROZEN_HIDDEN_COUNT) throw new Error(`Frozen hidden route count changed: expected ${FROZEN_HIDDEN_COUNT}, got ${counts.hidden}.`);
  if (counts.hiddenWagons !== FROZEN_WAGON_COUNT) throw new Error(`Frozen unverified wagon/local count changed: expected ${FROZEN_WAGON_COUNT}, got ${counts.hiddenWagons}.`);
}

function countRoutes(data) {
  const result = { metrobus: 0, islamabad: 0, 'rawalpindi-electric': 0, publicTotal: 0, hidden: 0, hiddenWagons: 0 };
  for (const route of data.routes) {
    if (isPublicRoute(route)) { result[routeFamily(route)] += 1; result.publicTotal += 1; }
    else { result.hidden += 1; if (/private wagons/i.test(route.network || '') && route.status === 'unverified' && !route.public_catalogue) result.hiddenWagons += 1; }
  }
  return result;
}
function getPublicRoutes(data) { return data.routes.filter(isPublicRoute); }
function normalizeCode(value) { return String(value || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
function finiteCoord(value, fallback) { const number = value == null || value === '' ? Number(fallback) : Number(value); return Number.isFinite(number) ? number : null; }
function validClockTime(value) { return typeof value === 'string' && /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value); }
function parseJson(value, label) { try { return JSON.parse(value); } catch (error) { throw new Error(`Could not parse ${label}: ${error.message}`, { cause: error }); } }
