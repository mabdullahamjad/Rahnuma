import { createHash } from 'node:crypto';

const MAX_PLACE_DISTANCE_M = 120;
const MAX_FUZZY_DISTANCE_M = 60;
const DISTINCT_TYPES = new Set(['airport', 'colony', 'hospital', 'metro', 'terminal', 'university', 'college', 'market', 'school']);
const ACRONYMS = new Map([['pims', 'PIMS'], ['cda', 'CDA'], ['rda', 'RDA'], ['nust', 'NUST'], ['gpo', 'GPO']]);

export function normalizePlaceName(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function similarity(left, right) {
  const a = normalizePlaceName(left), b = normalizePlaceName(right);
  if (!a || !b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

function distanceMeters(a, b) {
  if (![a.latitude, a.longitude, b.latitude, b.longitude].every(Number.isFinite)) return null;
  const rad = value => value * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude), dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(h));
}

function semanticTypes(place) {
  return new Set(normalizePlaceName(place.name).split(' ').filter(word => DISTINCT_TYPES.has(word)));
}

function namesMatch(a, b) {
  const aNames = [a.name, ...a.aliases].map(normalizePlaceName).filter(Boolean);
  const bNames = [b.name, ...b.aliases].map(normalizePlaceName).filter(Boolean);
  const exact = aNames.some(name => bNames.includes(name));
  const aTypes = semanticTypes(a), bTypes = semanticTypes(b);
  if (aTypes.size && bTypes.size && [...aTypes].some(type => !bTypes.has(type))) return { match: false, exact: false };
  if (exact) return { match: true, exact: true };
  const best = Math.max(0, ...[a.name, ...a.aliases].flatMap(left => [b.name, ...b.aliases].map(right => similarity(left, right))));
  return { match: best >= 0.9 && aTypes.size === bTypes.size, exact: false };
}

function canJoin(candidate, group) {
  return group.every(member => {
    const names = namesMatch(candidate, member);
    if (!names.match) return false;
    const distance = distanceMeters(candidate, member);
    if (distance === null || distance > (names.exact ? MAX_PLACE_DISTANCE_M : MAX_FUZZY_DISTANCE_M)) return false;
    // A single route visiting both in order is evidence these are distinct stops.
    return ![...candidate.patternIds].some(patternId => member.patternIds.has(patternId));
  });
}

function cleanDisplayName(value) {
  return String(value || '').trim().split(/\s+/).map(word => ACRONYMS.get(word.toLowerCase()) || word[0]?.toUpperCase() + word.slice(1)).join(' ');
}

function placeKeys(record) {
  const names = [record.name, ...record.aliases].map(normalizePlaceName).filter(Boolean);
  const keys = new Set(names.map(name => `exact:${name}`));
  for (const name of names) keys.add(`first:${name.split(' ')[0]}`);
  return keys;
}

function category(group) {
  const names = group.map(item => normalizePlaceName(item.name).split(' '));
  const all = new Set(names.flat());
  if (all.has('metro') && group.some(item => item.modes.has('brt') || item.modes.has('metro_rail'))) return 'Interchange';
  if (group.some(item => item.is_station) && group.some(item => item.modes.has('brt') || item.modes.has('metro_rail'))) return 'Metro Station';
  if (group.some(item => item.is_station)) return 'Station';
  return 'Bus stop';
}

function networkLabel(network) {
  const value = normalizePlaceName(network);
  if (value.includes('electric bus')) return 'Electric Bus';
  if (value.includes('private wagon')) return 'Wagon stop';
  if (value.includes('metrobus')) return 'Metrobus';
  return String(network || '').trim();
}

function routeLabel(place, routeByKey) {
  const route = place.route_ids.map(id => routeByKey.get(id)).find(item => item?.name);
  if (!route) return place.latitude !== null ? `${place.latitude.toFixed(3)}°N, ${place.longitude.toFixed(3)}°E` : place.id.slice(-5);
  const normalized = normalizePlaceName(place.display_name);
  const name = route.name.trim();
  const parts = name.split(/\s+[–—-]\s+/);
  if (parts.length === 2) {
    const [from, to] = parts;
    if (normalizePlaceName(from) === normalized) return `to ${to}`;
    if (normalizePlaceName(to) === normalized) return `from ${from}`;
  }
  return `Route ${route.code || route.id.split(':').at(-1)} · ${name}`;
}

/** Build search-only places from source city stops. Source stop and route rows are never edited. */
export function buildPlaces(stops, routes, patterns) {
  const routeByKey = new Map(routes.map(route => [route.id, route]));
  const patternsByStop = new Map();
  const routeKeysByStop = new Map();
  const modesByStop = new Map();
  for (const pattern of patterns) {
    for (const stopId of pattern.stop_ids) {
      if (!patternsByStop.has(stopId)) patternsByStop.set(stopId, new Set());
      patternsByStop.get(stopId).add(pattern.id);
      if (!routeKeysByStop.has(stopId)) routeKeysByStop.set(stopId, new Set());
      routeKeysByStop.get(stopId).add(pattern.route_id);
      const mode = routeByKey.get(pattern.route_id)?.mode;
      if (mode) {
        if (!modesByStop.has(stopId)) modesByStop.set(stopId, new Set());
        modesByStop.get(stopId).add(mode);
      }
    }
  }
  const records = stops.map(stop => ({
    id: stop.id, name: stop.name, aliases: [stop.name_ur].filter(Boolean),
    latitude: stop.latitude, longitude: stop.longitude, is_station: Boolean(stop.is_station),
    patternIds: patternsByStop.get(stop.id) || new Set(),
    routeIds: routeKeysByStop.get(stop.id) || new Set(), modes: modesByStop.get(stop.id) || new Set(),
  }));

  const groups = [];
  const groupKeys = [];
  const groupsByKey = new Map();
  for (const record of records) {
    const keys = placeKeys(record);
    const candidates = new Set([...keys].flatMap(key => [...(groupsByKey.get(key) || [])]));
    const matching = [...candidates].filter(index => canJoin(record, groups[index]));
    let groupIndex;
    if (!matching.length) {
      groupIndex = groups.length;
      groups.push([record]);
      groupKeys.push(new Set());
    } else {
      groupIndex = matching.sort((a, b) => Math.min(...groups[a].map(x => distanceMeters(record, x) ?? Infinity)) - Math.min(...groups[b].map(x => distanceMeters(record, x) ?? Infinity)))[0];
      groups[groupIndex].push(record);
    }
    for (const key of keys) {
      groupKeys[groupIndex].add(key);
      if (!groupsByKey.has(key)) groupsByKey.set(key, new Set());
      groupsByKey.get(key).add(groupIndex);
    }
  }

  const places = groups.map(group => {
    const counts = new Map();
    for (const item of group) counts.set(normalizePlaceName(item.name), (counts.get(normalizePlaceName(item.name)) || 0) + 1);
    const bestName = [...counts].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))[0][0];
    const display = cleanDisplayName(group.find(item => normalizePlaceName(item.name) === bestName).name);
    const aliases = [...new Set(group.flatMap(item => [item.name, ...item.aliases]).filter(alias => normalizePlaceName(alias) !== normalizePlaceName(display)))].sort((a, b) => a.localeCompare(b));
    const routeIds = [...new Set(group.flatMap(item => [...item.routeIds]))].sort();
    const located = group.filter(item => Number.isFinite(item.latitude) && Number.isFinite(item.longitude));
    const latitude = located.length ? located.reduce((sum, item) => sum + item.latitude, 0) / located.length : null;
    const longitude = located.length ? located.reduce((sum, item) => sum + item.longitude, 0) / located.length : null;
    const ids = group.map(item => item.id).sort();
    const id = `place:${createHash('sha1').update(ids.join('|')).digest('hex').slice(0, 12)}`;
    return { id, display_name: display, aliases, latitude, longitude, underlying_stop_ids: ids, route_ids: routeIds, category: category(group) };
  });

  // Distant same-name places stay separate but are visibly distinguishable in search.
  const duplicateNames = new Map();
  for (const place of places) {
    const key = normalizePlaceName(place.display_name);
    duplicateNames.set(key, [...(duplicateNames.get(key) || []), place]);
  }
  for (const duplicates of duplicateNames.values()) if (duplicates.length > 1) {
    const categories = new Set(duplicates.map(place => place.category));
    const networks = new Map(duplicates.map(place => [place, new Set(place.route_ids.map(id => routeByKey.get(id)?.network).filter(Boolean))]));
    const distinctNetworks = new Set([...networks.values()].flatMap(value => [...value])).size > 1;
    for (const place of duplicates) {
      const context = categories.size > 1 ? place.category
        : distinctNetworks && networks.get(place).size === 1 ? networkLabel([...networks.get(place)][0])
          : routeLabel(place, routeByKey);
      place.display_name = `${place.display_name} — ${context}`;
    }
  }
  const usedLabels = new Set();
  for (const place of places.sort((a, b) => a.display_name.localeCompare(b.display_name))) {
    let label = normalizePlaceName(place.display_name);
    if (usedLabels.has(label)) {
      const position = place.latitude !== null ? `${place.latitude.toFixed(3)}°N, ${place.longitude.toFixed(3)}°E` : place.id.slice(-5);
      place.display_name += ` — ${position}`;
      label = normalizePlaceName(place.display_name);
    }
    if (usedLabels.has(label)) place.display_name += ` — ${place.id.slice(-5)}`;
    usedLabels.add(normalizePlaceName(place.display_name));
  }
  return places.sort((a, b) => a.display_name.localeCompare(b.display_name));
}
