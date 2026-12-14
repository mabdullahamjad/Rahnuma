import { buildPlaces, normalizePlaceName } from './places.mjs';
import { isPlannable } from '../src/places.js';
import { routeColor, routeFamily } from '../src/routeColors.mjs';

const SERVICE_STATUSES = new Set(['operational', 'unverified', 'planned', 'suspended', 'historical']);
const DATA_CONFIDENCE_LEVELS = new Set(['high', 'medium', 'low']);
const RED_SHORT_SERVICE_CODES = new Set(['RED-537', 'RED-538']);

export function buildTransitDataset(sourceCity) {
  if (!sourceCity || !Array.isArray(sourceCity.routes) || !Array.isArray(sourceCity.stops) || !Array.isArray(sourceCity.systems)) {
    throw new Error('The upstream city export is missing routes, stops, or systems. Run the source data build first.');
  }
  const sourceRoutes = sourceCity.routes;
  const systems = new Map(sourceCity.systems.map(system => [system.id, system]));
  const sourceStops = sourceCity.stops.map(stop => {
    validateCoordinates(stop);
    return {
      id: stop.id,
      name: cleanText(stop.name),
      name_ur: cleanText(stop.name_ur),
      latitude: stop.lat ?? null,
      longitude: stop.lon ?? null,
      is_station: Boolean(stop.is_station),
      source_route_ids: (stop.routes || []).map(index => {
        if (!Number.isInteger(index) || index < 0 || index >= sourceRoutes.length) throw new Error(`Stop ${stop.id} references invalid route index ${index}.`);
        return sourceRoutes[index].key;
      }),
    };
  });
  const stopById = new Map(sourceStops.map(stop => [stop.id, stop]));
  const routes = sourceRoutes.map(route => {
    const system = systems.get(route.system);
    if (!system) throw new Error(`Route ${route.key} references missing system ${route.system}.`);
    for (const stopId of route.stops || []) if (!stopById.has(stopId)) throw new Error(`Route ${route.key} references missing stop ${stopId}.`);
    const stopIds = route.stops || [];
    const base = {
      id: route.key,
      code: route.id,
      name: cleanText(route.name),
      name_ur: cleanText(route.name_ur),
      origin: stopById.get(stopIds[0])?.name || null,
      destination: stopById.get(stopIds.at(-1))?.name || null,
      operator: cleanText(system.operator),
      network: cleanText(system.name),
      mode: route.mode || system.mode || null,
      color: routeColor({ code: route.id, name: route.name, network: system.name }),
      status: route.status || 'unverified',
      confidence: route.stops_confidence || 'low',
      public_catalogue: ['metrobus', 'islamabad', 'rawalpindi-electric'].includes(routeFamily({ code: route.id, name: route.name, network: system.name }))
        && ['operational', 'unverified'].includes(route.status || 'unverified')
        && !(route.system === 'isb-rwp-metrobus' && RED_SHORT_SERVICE_CODES.has(String(route.id).toUpperCase())),
      parent_route_id: route.system === 'isb-rwp-metrobus' && RED_SHORT_SERVICE_CODES.has(String(route.id).toUpperCase()) ? `${route.system}:RED` : null,
      length_km: Number.isFinite(route.length_km) ? route.length_km : null,
      women_only: Boolean(route.women_only),
    };
    if (route.fare && route.fare.type !== 'unknown') base.fare = publicFare(route.fare);
    return base;
  });
  const patterns = sourceRoutes.map(route => ({
    id: `pattern:${route.key}`,
    route_id: route.key,
    direction: cleanText(route.name),
    stop_ids: [...(route.stops || [])],
  }));
  const shapes = sourceRoutes
    .filter(route => route.shape && route.shape_source && route.shape_source !== 'straight')
    .map(route => ({ id: `shape:${route.key}`, route_id: route.key, encoded_polyline: route.shape }));
  const schedules = sourceRoutes.filter(route =>
    Array.isArray(route.stop_times) || Array.isArray(route.departures) || route.headway_min != null || route.hours,
  ).map(route => ({
    route_id: route.key,
    headway_min: Number.isFinite(route.headway_min) ? route.headway_min : null,
    hours: route.hours || null,
    stop_times: Array.isArray(route.stop_times) ? route.stop_times : null,
    departures: Array.isArray(route.departures) ? route.departures.map(({ from, times }) => ({
      from: cleanText(from), times: Array.isArray(times) ? times.filter(time => typeof time === 'string') : [],
    })) : null,
  }));
  const publicRoutes = routes.filter(route => route.public_catalogue);
  const publicRouteIds = new Set(publicRoutes.map(route => route.id));
  const publicPatterns = patterns.filter(pattern => publicRouteIds.has(pattern.route_id));
  const publicStopIds = new Set(publicPatterns.flatMap(pattern => pattern.stop_ids));
  const places = buildPlaces(sourceStops.filter(stop => publicStopIds.has(stop.id)), publicRoutes, publicPatterns);
  const stops = sourceStops.map(({ id, name, latitude, longitude }) => ({ id, name, latitude, longitude }));
  const data = {
    city: { id: sourceCity.city.id, name: cleanText(sourceCity.city.name), name_ur: cleanText(sourceCity.city.name_ur) },
    attribution: 'PakBus route catalogue and GTFS; © OpenStreetMap contributors',
    places,
    stops,
    routes,
    patterns,
    shapes,
    schedules,
  };
  validateTransitDataset(data);
  return data;
}

export function validateTransitDataset(data) {
  for (const field of ['places', 'stops', 'routes', 'patterns', 'shapes', 'schedules']) {
    if (!Array.isArray(data[field])) throw new Error(`Transit dataset is missing ${field}.`);
  }
  const routeIds = new Set(data.routes.map(route => route.id));
  if (routeIds.size !== data.routes.length) throw new Error('Transit dataset contains duplicate route IDs.');
  for (const route of data.routes) {
    if (!route.id || !route.name?.trim()) throw new Error(`Route ${route.id || '(missing ID)'} has an empty name or ID.`);
    if (!SERVICE_STATUSES.has(route.status)) throw new Error(`Route ${route.id} has invalid status ${route.status}.`);
    if (!DATA_CONFIDENCE_LEVELS.has(route.confidence)) throw new Error(`Route ${route.id} has invalid data confidence ${route.confidence}.`);
    if (typeof route.public_catalogue !== 'boolean') throw new Error(`Route ${route.id} has invalid public catalogue flag.`);
    if (route.parent_route_id && !routeIds.has(route.parent_route_id)) throw new Error(`Route ${route.id} references missing parent ${route.parent_route_id}.`);
    if (route.fare) validateFare(route);
  }
  const stopIds = new Set(data.stops.map(stop => stop.id));
  if (stopIds.size !== data.stops.length) throw new Error('Transit dataset contains duplicate stop IDs.');
  for (const stop of data.stops) if (!stop.id || !stop.name?.trim()) throw new Error(`Stop ${stop.id || '(missing ID)'} has an empty name or ID.`);
  const patternIds = new Set(data.patterns.map(pattern => pattern.id));
  if (patternIds.size !== data.patterns.length) throw new Error('Transit dataset contains duplicate pattern IDs.');
  const patternRouteIds = new Set();
  const referencedStops = new Set();
  const patternOrders = new Set();
  for (const pattern of data.patterns) {
    if (!routeIds.has(pattern.route_id)) throw new Error(`Pattern ${pattern.id} references invalid route ${pattern.route_id}.`);
    const orderKey = `${pattern.route_id}:${pattern.stop_ids.join('|')}`;
    if (patternOrders.has(orderKey)) throw new Error(`Route ${pattern.route_id} contains duplicate pattern stop ordering.`);
    patternOrders.add(orderKey);
    patternRouteIds.add(pattern.route_id);
    for (const stopId of pattern.stop_ids) if (!stopIds.has(stopId)) throw new Error(`Pattern ${pattern.id} references invalid stop ${stopId}.`);
    for (const stopId of pattern.stop_ids) referencedStops.add(stopId);
  }
  for (const routeId of routeIds) if (!patternRouteIds.has(routeId)) throw new Error(`Route ${routeId} has no route pattern.`);
  for (const stopId of stopIds) if (!referencedStops.has(stopId)) throw new Error(`Stop ${stopId} is not referenced by any route pattern.`);
  const placeIds = new Set();
  const labels = new Set();
  for (const place of data.places) {
    if (placeIds.has(place.id)) throw new Error(`Duplicate place ID ${place.id}.`);
    placeIds.add(place.id);
    const label = normalizePlaceName(place.display_name);
    if (labels.has(label)) throw new Error(`Duplicate place display label ${place.display_name}.`);
    labels.add(label);
    for (const stopId of place.underlying_stop_ids) if (!stopIds.has(stopId)) throw new Error(`Place ${place.id} references invalid stop ${stopId}.`);
    for (const routeId of place.route_ids) if (!routeIds.has(routeId)) throw new Error(`Place ${place.id} references invalid route ${routeId}.`);
    if (!place.underlying_stop_ids.length) throw new Error(`Place ${place.id} has no physical stop references.`);
    validateCoordinates(place);
  }
  for (const stop of data.stops) validateCoordinates(stop);
  const shapeIds = new Set(data.shapes.map(shape => shape.id));
  if (shapeIds.size !== data.shapes.length) throw new Error('Transit dataset contains duplicate shape IDs.');
  for (const shape of data.shapes) {
    if (!routeIds.has(shape.route_id)) throw new Error(`Shape ${shape.id} references invalid route ${shape.route_id}.`);
    validatePolyline(shape);
  }
  const scheduleRoutes = new Set();
  for (const schedule of data.schedules) {
    if (!routeIds.has(schedule.route_id)) throw new Error(`Schedule references invalid route ${schedule.route_id}.`);
    if (scheduleRoutes.has(schedule.route_id)) throw new Error(`Route ${schedule.route_id} has duplicate schedules.`);
    scheduleRoutes.add(schedule.route_id);
    if (schedule.headway_min != null && (!Number.isFinite(schedule.headway_min) || schedule.headway_min <= 0)) throw new Error(`Schedule for ${schedule.route_id} has invalid headway.`);
    for (const value of [schedule.hours?.start, schedule.hours?.end, ...(schedule.stop_times || []), ...(schedule.departures || []).flatMap(group => group.times || [])]) {
      if (value != null && !isTime(value)) throw new Error(`Schedule for ${schedule.route_id} has invalid time ${value}.`);
    }
  }
  return true;
}

export { isPlannable };

function validateCoordinates(record) {
  const lat = record.latitude ?? record.lat;
  const lon = record.longitude ?? record.lon;
  if (lat == null && lon == null) return;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    throw new Error(`Invalid coordinates for ${record.id || record.station_id || 'transit record'}.`);
  }
}

function cleanText(value) { return typeof value === 'string' && value.trim() ? value.trim() : null; }

function publicFare(fare) {
  const result = { type: fare.type };
  if (fare.currency) result.currency = fare.currency;
  for (const key of ['flat', 'min', 'max']) if (Number.isFinite(fare[key])) result[key] = fare[key];
  if (Array.isArray(fare.slabs) && fare.slabs.length) result.slabs = fare.slabs.map(slab => ({
    up_to_km: Number.isFinite(slab.up_to_km) ? slab.up_to_km : null,
    fare: slab.fare,
  }));
  return result;
}

function validateFare(route) {
  const fare = route.fare;
  if (['flat', 'min', 'max'].some(key => fare[key] != null && (!Number.isFinite(fare[key]) || fare[key] < 0))) throw new Error(`Route ${route.id} has invalid or negative fare.`);
  if (fare.type === 'flat' && !Number.isFinite(fare.flat)) throw new Error(`Route ${route.id} has an invalid flat fare.`);
  if (fare.type === 'range' && (!Number.isFinite(fare.min) || !Number.isFinite(fare.max) || fare.min > fare.max)) throw new Error(`Route ${route.id} has an invalid fare range.`);
  if (fare.type === 'distance_slab' || fare.type === 'stop_count') {
    if (!Array.isArray(fare.slabs) || !fare.slabs.length || fare.slabs.some(slab => !Number.isFinite(slab.fare) || slab.fare < 0 || (slab.up_to_km != null && (!Number.isFinite(slab.up_to_km) || slab.up_to_km < 0)))) throw new Error(`Route ${route.id} has invalid fare slabs.`);
  }
}

function isTime(value) { return typeof value === 'string' && /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value); }

function validatePolyline(shape) {
  const value = shape.encoded_polyline;
  let index = 0, latitude = 0, longitude = 0, points = 0;
  while (index < value.length) {
    for (let coordinate = 0; coordinate < 2; coordinate += 1) {
      let result = 0, shift = 0, byte;
      do {
        if (index >= value.length) throw new Error(`Shape ${shape.id} has truncated geometry.`);
        byte = value.charCodeAt(index++) - 63;
        if (byte < 0 || byte > 63) throw new Error(`Shape ${shape.id} has invalid geometry.`);
        result |= (byte & 0x1f) << shift;
        shift += 5;
        if (shift > 35) throw new Error(`Shape ${shape.id} has invalid geometry.`);
      } while (byte >= 0x20);
      const delta = (result & 1) ? ~(result >> 1) : result >> 1;
      if (coordinate === 0) latitude += delta;
      else longitude += delta;
    }
    const lat = latitude / 1e5, lon = longitude / 1e5;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) throw new Error(`Shape ${shape.id} has out-of-range coordinates.`);
    points += 1;
  }
  if (points < 2) throw new Error(`Shape ${shape.id} has fewer than two points.`);
}
