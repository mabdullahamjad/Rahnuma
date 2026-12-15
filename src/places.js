import { isPublicRoute } from './routeColors.mjs';

const ordinalWords = new Map(Object.entries({
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th',
  eleventh: '11th', twelfth: '12th', thirteenth: '13th', fourteenth: '14th', fifteenth: '15th', sixteenth: '16th', seventeenth: '17th', eighteenth: '18th', nineteenth: '19th', twentieth: '20th',
}));

/** Search logical places by display name and source aliases; strongest matches come first. */
export function rankSearchPlaces(places, query, limit = 7) {
  const needle = normalize(query);
  if (!needle) return [];
  return places.map(place => {
    // Qualifiers make duplicate source stops distinguishable, but shouldn't
    // cause unrelated stops on the same route to match a place-name query.
    const display = normalize(place.display_name.split(' — ')[0]);
    const aliases = (place.aliases || []).map(normalize);
    const category = normalize(place.category || '');
    let score = Infinity;
    if (display === needle) score = 0;
    else if (display.startsWith(needle)) score = 1;
    else if (aliases.includes(needle)) score = 2;
    else if (aliases.some(alias => alias.startsWith(needle))) score = 3;
    else if (display.includes(needle)) score = 4;
    else if (aliases.some(alias => alias.includes(needle)) || category.includes(needle)) score = 5;
    return { place, score };
  }).filter(item => Number.isFinite(item.score))
    .sort((a, b) => a.score - b.score || a.place.display_name.localeCompare(b.place.display_name))
    .slice(0, limit).map(item => item.place);
}

/** Service eligibility is independent of how complete or reliable its data is. */
export function isPlannable(route) {
  return isPublicRoute(route);
}

/** Candidate transfers are kept separate from stations and require a real routed walk before display. */
export function buildWalkingTransferCandidates(data, maxStraightMeters = 250) {
  const publicRouteIds = new Set(data.routes.filter(isPlannable).map(route => route.id));
  const routeIdsByStop = new Map();
  for (const pattern of data.patterns) if (publicRouteIds.has(pattern.route_id)) for (const stopId of pattern.stop_ids) {
    const ids=routeIdsByStop.get(stopId)||new Set();
    ids.add(pattern.route_id);
    routeIdsByStop.set(stopId,ids);
  }
  const placeByStop = new Map();
  for (const place of data.places) for (const stopId of place.underlying_stop_ids) placeByStop.set(stopId,place.id);
  const stops=data.stops.filter(stop=>routeIdsByStop.has(stop.id)&&stop.latitude!==null&&stop.longitude!==null);
  const cellSize=.0025, grid=new Map(), candidates=[];
  const cell=(stop)=>[Math.floor(stop.latitude/cellSize),Math.floor(stop.longitude/cellSize)];
  const meters=(a,b)=>{
    const radians=value=>value*Math.PI/180,dLat=radians(b.latitude-a.latitude),dLon=radians(b.longitude-a.longitude);
    const h=Math.sin(dLat/2)**2+Math.cos(radians(a.latitude))*Math.cos(radians(b.latitude))*Math.sin(dLon/2)**2;
    return Math.round(6371000*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h)));
  };
  for (const stop of stops) {
    const [latCell,lonCell]=cell(stop);
    for (let dLat=-2;dLat<=2;dLat++) for (let dLon=-2;dLon<=2;dLon++) {
      for (const other of grid.get(`${latCell+dLat}:${lonCell+dLon}`)||[]) {
        if (placeByStop.get(stop.id)===placeByStop.get(other.id)) continue;
        if (![...routeIdsByStop.get(stop.id)].some(routeId=>[...routeIdsByStop.get(other.id)].some(otherId=>routeId!==otherId))) continue;
        const distanceMeters=meters(stop,other);
        if (distanceMeters>maxStraightMeters) continue;
        candidates.push({fromStopId:stop.id,toStopId:other.id,distanceMeters},{fromStopId:other.id,toStopId:stop.id,distanceMeters});
      }
    }
    const key=`${latCell}:${lonCell}`,items=grid.get(key)||[];
    items.push(stop);grid.set(key,items);
  }
  return candidates;
}

/** Routing always follows source pattern order and physical stop IDs. */
export function planJourneys(data, origin, destination, walkingTransferCandidates = []) {
  if (!origin || !destination || origin.id === destination.id) return [];
  const stopById = new Map(data.stops.map(stop => [stop.id, stop]));
  const routeById = new Map(data.routes.map(route => [route.id, route]));
  const activeRoutes = data.routes.filter(isPlannable);
  const routeIds = new Set(activeRoutes.map(route => route.id));
  const patterns = data.patterns.filter(pattern => routeIds.has(pattern.route_id) && pattern.stop_ids.length >= 2)
    .map(pattern => ({ ...pattern, route: routeById.get(pattern.route_id), stops: pattern.stop_ids.map(id => stopById.get(id)) }))
    .filter(pattern => pattern.route && pattern.stops.every(Boolean));
  const originIds = new Set(origin.underlying_stop_ids);
  const destinationIds = new Set(destination.underlying_stop_ids);
  const placeByStop = new Map();
  for (const place of data.places) for (const stopId of place.underlying_stop_ids) placeByStop.set(stopId, place.id);
  const samePlace = (a, b) => a === b || (placeByStop.has(a) && placeByStop.has(b) && placeByStop.get(a) === placeByStop.get(b));
  const boardingsByPlace = new Map();
  const boardingsByStop = new Map();
  for (const pattern of patterns) for (let index=0;index<pattern.stops.length;index+=1) {
    const stop=pattern.stops[index];
    const atStop=boardingsByStop.get(stop.id)||[];
    atStop.push({pattern,index});
    boardingsByStop.set(stop.id,atStop);
    const placeId=placeByStop.get(stop.id)||stop.id;
    const boardings=boardingsByPlace.get(placeId)||[];
    boardings.push({pattern,index});
    boardingsByPlace.set(placeId,boardings);
  }
  const walkingTransfersByStop=new Map();
  for (const transfer of walkingTransferCandidates) {
    const transfers=walkingTransfersByStop.get(transfer.fromStopId)||[];
    transfers.push(transfer);
    walkingTransfersByStop.set(transfer.fromStopId,transfers);
  }
  const journeys = [];
  const maxLegs = Math.min(activeRoutes.length, 4);
  const destinationPlaces = new Set([...destinationIds].map(id => placeByStop.get(id) ?? id));
  const canBoardWithin = [new Set()];
  // Work backward to identify which boarding points can still reach the destination.
  for (let legs = 1; legs <= maxLegs; legs++) {
    const previousBoardings = canBoardWithin[legs - 1];
    const transferPlaces = new Set([...previousBoardings].map(id => placeByStop.get(id) ?? id));
    const boardings = new Set(previousBoardings);
    for (const pattern of patterns) {
      let canAlight = false;
      for (let index = pattern.stop_ids.length - 1; index >= 0; index--) {
        const stopId = pattern.stop_ids[index];
        if (canAlight) boardings.add(stopId);
        const placeId = placeByStop.get(stopId) ?? stopId;
        if (destinationPlaces.has(placeId) || transferPlaces.has(placeId) ||
            walkingTransfersByStop.get(stopId)?.some(transfer => previousBoardings.has(transfer.toStopId))) canAlight = true;
      }
    }
    canBoardWithin.push(boardings);
  }
  const searchBudget=50000;
  const queue=[];
  const queued=new Set();
  for (const pattern of patterns) for (let from=0;from<pattern.stops.length-1;from+=1) {
    if (!originIds.has(pattern.stops[from].id) || !canBoardWithin[maxLegs].has(pattern.stops[from].id)) continue;
    const key=`${pattern.id}:${from}`;
    if (!queued.has(key)) { queued.add(key); queue.push({pattern,from,legs:[],usedRoutes:new Set(),visitedPlaces:new Set(),walkingTransfers:[]}); }
  }
  let cursor=0;
  let shortestOption=Infinity;
  while(cursor<queue.length && cursor<searchBudget && journeys.length<1000) {
    const state=queue[cursor++];
    if (state.legs.length+1>shortestOption+1) break;
    for (let to=state.from+1;to<state.pattern.stops.length;to+=1) {
      const destinationStop=state.pattern.stops[to];
      const leg={route:state.pattern.route,pattern:{id:state.pattern.id,route_id:state.pattern.route_id,direction:state.pattern.direction,stop_ids:state.pattern.stop_ids,stops:state.pattern.stops},from:state.from,to};
      const legs=[...state.legs,leg];
      if ([...destinationIds].some(id=>samePlace(destinationStop.id,id))) {
        shortestOption=Math.min(shortestOption,legs.length);
        const fares=legs.map(item=>exactFare(item.route));
        journeys.push({legs,fare:fares.every(value=>value!==null)?fares.reduce((sum,value)=>sum+value,0):null,
          signature:legs.map(item=>`${item.route.id}:${item.pattern.id}:${item.from}:${item.to}`).join('|'),
          originName:origin.display_name,destinationName:destination.display_name,walkingTransfers:state.walkingTransfers});
        continue;
      }
      if (legs.length>=maxLegs) continue;
      const placeId=placeByStop.get(destinationStop.id)||destinationStop.id;
      if (state.visitedPlaces.has(placeId)) continue;
      const usedRoutes=new Set(state.usedRoutes);
      usedRoutes.add(state.pattern.route_id);
      const visitedPlaces=new Set(state.visitedPlaces);
      visitedPlaces.add(placeId);
      const boardingOptions=new Map((boardingsByPlace.get(placeId)||[]).map(option=>[`${option.pattern.id}:${option.index}`,{...option,transfer:null}]));
      for (const transfer of walkingTransfersByStop.get(destinationStop.id)||[]) for (const option of boardingsByStop.get(transfer.toStopId)||[]) {
        const key=`${option.pattern.id}:${option.index}`;
        if (!boardingOptions.has(key)) boardingOptions.set(key,{...option,transfer});
      }
      for (const {pattern,index,transfer} of boardingOptions.values()) {
        if (usedRoutes.has(pattern.route_id) || !canBoardWithin[maxLegs - legs.length].has(pattern.stop_ids[index])) continue;
        const key=`${pattern.id}:${index}:${[...usedRoutes].sort().join(',')}:${[...visitedPlaces].sort().join(',')}`;
        if (queued.has(key)) continue;
        queued.add(key);
        const nextWalkingTransfers=transfer?[...state.walkingTransfers,{afterLeg:legs.length-1,fromStopId:transfer.fromStopId,toStopId:transfer.toStopId,distanceMeters:transfer.distanceMeters}]:state.walkingTransfers;
        queue.push({pattern,from:index,legs,usedRoutes,visitedPlaces,walkingTransfers:nextWalkingTransfers});
      }
    }
  }
  return unique(journeys);
}

function normalize(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).map(token => ordinalWords.get(token) || token).join(' ');
}
function exactFare(route) { return route.fare?.type === 'flat' && Number.isFinite(route.fare.flat) ? route.fare.flat : null; }
function unique(journeys) {
  return [...new Map(journeys.sort((a, b) => a.legs.length - b.legs.length).map(journey => [journey.signature, journey])).values()].slice(0, 10);
}
