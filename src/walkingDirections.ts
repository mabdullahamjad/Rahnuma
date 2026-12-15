export type WalkPoint = [number, number];
export type WalkingStep = { instruction: string; distanceMeters: number; durationSeconds: number };
export type WalkingRoute = { distanceMeters: number; durationSeconds: number; geometry: WalkPoint[]; steps: WalkingStep[] };

const ROUTING_ENDPOINT = 'https://valhalla1.openstreetmap.de/route';
const FOOT_FALLBACK_ENDPOINT = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving';
let lastFallbackRequest = -Infinity;

/** Space requests to the public fallback at least one second apart. */
export async function fetchFallbackWalkingRoute(from: WalkPoint, to: WalkPoint, signal: AbortSignal): Promise<WalkingRoute> {
  let wait = 1100 - (Date.now() - lastFallbackRequest);
  while (wait > 0) {
    signal.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, wait));
    wait = 1100 - (Date.now() - lastFallbackRequest);
  }
  signal.throwIfAborted();
  lastFallbackRequest = Date.now();
  // This service chooses the pedestrian profile through the routed-foot URL prefix.
  const coordinates = [from, to].map(([lat, lon]) => `${lon},${lat}`).join(';');
  const url = `${FOOT_FALLBACK_ENDPOINT}/${coordinates}?overview=full&geometries=geojson`;
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Walking fallback is unavailable');
  const value = await response.json() as {
    code?: string;
    waypoints?: { distance: number }[];
    routes?: { distance: number; duration: number; geometry?: { coordinates: [number, number][] } }[];
  };
  const route = value.routes?.[0];
  const points = route?.geometry?.coordinates;
  if (value.code !== 'Ok' || !route || !points || points.length < 2 ||
      value.waypoints?.length !== 2 || value.waypoints.some(point => !Number.isFinite(point.distance) || point.distance > 50) ||
      !Number.isFinite(route.distance) || !Number.isFinite(route.duration) || route.distance < 0 || route.duration < 0) {
    throw new Error('No mapped pedestrian transfer found');
  }
  return { distanceMeters: Math.round(route.distance), durationSeconds: Math.round(route.duration), geometry: points.map(([lon, lat]) => [lat, lon]), steps: [] };
}

export async function fetchWalkingRoute(from: WalkPoint, to: WalkPoint, signal = AbortSignal.timeout(12000)): Promise<WalkingRoute> {
  const request = {
    locations: [{ lat: from[0], lon: from[1], type: 'break' }, { lat: to[0], lon: to[1], type: 'break' }],
    costing: 'pedestrian',
    units: 'kilometers',
    language: 'en-US',
    directions_type: 'instructions',
  };
  const url = new URL(ROUTING_ENDPOINT);
  url.searchParams.set('json', JSON.stringify(request));
  const response = await fetch(url, { headers: { 'X-Client-Id': 'rahnuma-v2' }, signal });
  if (!response.ok) throw new Error(`Walking directions unavailable (${response.status})`);
  const value = await response.json() as ValhallaRouteResponse;
  const leg = value.trip?.legs?.[0];
  const summary = value.trip?.summary;
  if (!leg || !summary || !Number.isFinite(summary.length) || !leg.shape) throw new Error('No pedestrian route found');
  const geometry = decodePolyline6(leg.shape);
  if (geometry.length < 2) throw new Error('Pedestrian route geometry is unavailable');
  const steps = (leg.maneuvers || []).map(maneuver => ({
    instruction: maneuver.instruction?.trim() || 'Continue along the mapped path',
    distanceMeters: Math.round((maneuver.length || 0) * 1000),
    durationSeconds: Math.round(maneuver.time || 0),
  })).filter(step => step.instruction);
  return { distanceMeters: Math.round(summary.length * 1000), durationSeconds: Math.round(summary.time || 0), geometry, steps };
}

function decodePolyline6(encoded: string): WalkPoint[] {
  const points: WalkPoint[] = [];
  let index = 0, latitude = 0, longitude = 0;
  while (index < encoded.length) {
    let result = 0, shift = 0, byte: number;
    do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
    latitude += (result & 1) ? ~(result >> 1) : result >> 1;
    result = 0; shift = 0;
    do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
    longitude += (result & 1) ? ~(result >> 1) : result >> 1;
    points.push([latitude / 1e6, longitude / 1e6]);
  }
  return points;
}

type ValhallaRouteResponse = {
  trip?: {
    summary?: { length: number; time?: number };
    legs?: { shape?: string; maneuvers?: { instruction?: string; length?: number; time?: number }[] }[];
  };
};
