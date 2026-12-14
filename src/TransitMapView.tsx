import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import { Minus, Plus, ScanLine } from 'lucide-react';
import type { Data, Journey, SearchPlace, Stop } from './transitTypes';
import type { WalkingRoute } from './walkingDirections';
import { isPublicRoute, routeColor } from './routeColors.mjs';
import 'leaflet/dist/leaflet.css';

type Point = [number, number];

function decodePolyline(value: string): Point[] {
  const points: Point[] = [];
  let index = 0, latitude = 0, longitude = 0;
  while (index < value.length) {
    let result = 0, shift = 0, byte: number;
    do { byte = value.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index <= value.length);
    latitude += (result & 1) ? ~(result >> 1) : result >> 1;
    result = 0; shift = 0;
    do { byte = value.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index <= value.length);
    longitude += (result & 1) ? ~(result >> 1) : result >> 1;
    points.push([latitude / 1e5, longitude / 1e5]);
  }
  return points;
}

function clipJourneyShape(shape: Point[], stops: Point[]) {
  if (stops.length < 2 || shape.length < 2) return null;
  const midpointLatitude = (stops[0][0] + stops[stops.length - 1][0]) / 2;
  const longitudeScale = Math.cos(midpointLatitude * Math.PI / 180);
  const matches = stops.map(([lat, lng]) => {
    let nearest = { at: 0, point: shape[0], error: Infinity };
    for (let index = 0; index < shape.length - 1; index++) {
      const [aLat, aLng] = shape[index];
      const [bLat, bLng] = shape[index + 1];
      const dy = bLat - aLat;
      const dx = (bLng - aLng) * longitudeScale;
      const lengthSquared = dy * dy + dx * dx;
      if (!lengthSquared) continue;
      const fraction = Math.max(0, Math.min(1, ((lat - aLat) * dy + (lng - aLng) * longitudeScale * dx) / lengthSquared));
      const point: Point = [aLat + fraction * dy, aLng + fraction * (bLng - aLng)];
      const error = 111_195 * Math.hypot(lat - point[0], (lng - point[1]) * longitudeScale);
      if (error < nearest.error) nearest = { at: index + fraction, point, error };
    }
    return nearest;
  });
  const first = matches[0];
  const last = matches[matches.length - 1];
  const forward = first.at < last.at;
  if (first.at === last.at || matches.some((match, index) => match.error > 200 ||
    (index > 0 && (forward ? match.at < matches[index - 1].at : match.at > matches[index - 1].at)))) return null;
  const start = forward ? first : last;
  const end = forward ? last : first;
  const points = [start.point, ...shape.slice(Math.floor(start.at) + 1, Math.ceil(end.at)), end.point];
  return { points: forward ? points : points.reverse(), error: matches.reduce((total, match) => total + match.error, 0) };
}

export default function TransitMapView({ data, selectedRouteId, selectedJourney, origin, destination, selectedStopIds = [], originPoint, destinationPoint, walkOnly = false, walkOnlyRoute, pickMode = null, onMapPick, onMapPickMode }: {
  data: Data;
  selectedRouteId?: string | null;
  selectedJourney?: Journey | null;
  origin?: SearchPlace | null;
  destination?: SearchPlace | null;
  selectedStopIds?: string[];
  originPoint?: Point | null;
  destinationPoint?: Point | null;
  walkOnly?: boolean;
  walkOnlyRoute?: WalkingRoute | null;
  pickMode?: 'origin' | 'destination' | null;
  onMapPick?: (point: Point, mode: 'origin' | 'destination') => void;
  onMapPickMode?: (mode: 'origin' | 'destination' | null) => void;
}) {
  const routeById = useMemo(() => new Map(data.routes.map(route => [route.id, route])), [data.routes]);
  const publicRouteIds = useMemo(() => new Set(data.routes.filter(isPublicRoute).map(route => route.id)), [data.routes]);
  const publicStopIds = useMemo(() => new Set(data.patterns.filter(pattern => publicRouteIds.has(pattern.route_id)).flatMap(pattern => pattern.stop_ids)), [data.patterns, publicRouteIds]);
  const stops = useMemo(() => data.stops.filter(stop => publicStopIds.has(stop.id) && stop.latitude !== null && stop.longitude !== null), [data.stops, publicStopIds]);
  const lines = useMemo(() => data.shapes.filter(shape => publicRouteIds.has(shape.route_id)).map(shape => ({ shape, route: routeById.get(shape.route_id), points: decodePolyline(shape.encoded_polyline) })).filter(item => item.points.length > 1), [data.shapes, publicRouteIds, routeById]);
  const journeyLines = useMemo(() => selectedJourney?.legs.map(leg => {
    const riddenStops = leg.pattern.stops.slice(leg.from, leg.to + 1);
    const stopPoints = riddenStops.filter(hasCoordinates).map(stop => [stop.latitude!, stop.longitude!] as Point);
    const hasEndpoints = hasCoordinates(riddenStops[0]) && hasCoordinates(riddenStops[riddenStops.length - 1]);
    const match = hasEndpoints ? lines.filter(line => line.shape.route_id === leg.route.id)
      .map(line => clipJourneyShape(line.points, stopPoints))
      .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
      .sort((a, b) => a.error - b.error)[0] : null;
    return { route: leg.route, points: match?.points ?? stopPoints, approximate: !match };
  }).filter(line => line.points.length > 1) ?? [], [selectedJourney, lines]);
  const activeRouteIds = useMemo(() => new Set(selectedJourney?.legs.map(leg => leg.route.id) || (selectedRouteId ? [selectedRouteId] : [])), [selectedJourney, selectedRouteId]);
  const activeStopIds = useMemo(() => new Set(selectedJourney?.legs.flatMap(leg => leg.pattern.stop_ids.slice(leg.from, leg.to + 1)) || (selectedRouteId ? data.patterns.filter(pattern => pattern.route_id === selectedRouteId).flatMap(pattern => pattern.stop_ids) : [])), [selectedJourney, selectedRouteId, data.patterns]);
  const activeColorsByStop = useMemo(() => {
    const colors = new Map<string, string>();
    if (selectedJourney) selectedJourney.legs.forEach(leg => leg.pattern.stop_ids.slice(leg.from, leg.to + 1).forEach(id => colors.set(id, routeColor(leg.route))));
    else if (selectedRouteId) data.patterns.filter(pattern => pattern.route_id === selectedRouteId).forEach(pattern => pattern.stop_ids.forEach(id => { const route = routeById.get(selectedRouteId); if (route) colors.set(id, routeColor(route)); }));
    return colors;
  }, [selectedJourney, selectedRouteId, data.patterns, routeById]);
  const originIds = useMemo(() => new Set(origin?.underlying_stop_ids || []), [origin]);
  const destinationIds = useMemo(() => new Set(destination?.underlying_stop_ids || []), [destination]);
  const selectedOriginPoint = originPoint || placePoint(origin);
  const selectedDestinationPoint = destinationPoint || placePoint(destination);
  const transferIds = useMemo(() => new Set(selectedJourney?.legs.slice(1).flatMap((leg, index) => {
    const previous = selectedJourney.legs[index];
    return [previous.pattern.stop_ids[previous.to], leg.pattern.stop_ids[leg.from]];
  }) ?? []), [selectedJourney]);
  const focusedIds = useMemo(() => new Set([...originIds, ...destinationIds, ...transferIds, ...selectedStopIds]), [originIds, destinationIds, transferIds, selectedStopIds]);
  const focusPoints = useMemo(() => {
    if (selectedJourney) {
      const routePoints = journeyLines.flatMap(line => line.points);
      const riddenStops = stops.filter(stop => activeStopIds.has(stop.id)).map(stop => [stop.latitude!, stop.longitude!] as Point);
      const walkPoints = [...(selectedJourney.walkingStart?.geometry || []), ...(selectedJourney.walkingTransfers||[]).flatMap(transfer=>transfer.route?.geometry||[]), ...(selectedJourney.walkingEnd?.geometry || [])];
      return [...(selectedOriginPoint ? [selectedOriginPoint] : []), ...routePoints, ...riddenStops, ...walkPoints, ...(selectedDestinationPoint ? [selectedDestinationPoint] : [])];
    }
    if (walkOnly && walkOnlyRoute?.geometry.length) return walkOnlyRoute.geometry;
    if (selectedRouteId) {
      const shapePoints = data.shapes.filter(shape => shape.route_id === selectedRouteId).flatMap(shape => decodePolyline(shape.encoded_polyline));
      if (shapePoints.length > 1) return shapePoints;
      return stops.filter(stop => activeStopIds.has(stop.id)).map(stop => [stop.latitude!, stop.longitude!] as Point);
    }
    const selectedStops = stops.filter(stop => focusedIds.has(stop.id)).map(stop => [stop.latitude!, stop.longitude!] as Point);
    return [...(selectedOriginPoint ? [selectedOriginPoint] : []), ...selectedStops, ...(selectedDestinationPoint ? [selectedDestinationPoint] : [])];
  }, [selectedJourney, journeyLines, selectedRouteId, data.shapes, stops, activeStopIds, focusedIds, selectedOriginPoint, selectedDestinationPoint, walkOnly, walkOnlyRoute]);
  const walkConnectors = useMemo(() => {
    if (!selectedJourney || walkOnly) return [];
    const connectors: Point[][] = [];
    if (selectedJourney.walkingStart) connectors.push(selectedJourney.walkingStart.geometry);
    selectedJourney.walkingTransfers?.forEach(transfer=>{if(transfer.route)connectors.push(transfer.route.geometry);});
    if (selectedJourney.walkingEnd) connectors.push(selectedJourney.walkingEnd.geometry);
    return connectors;
  }, [selectedJourney, walkOnly]);
  const center: Point = stops.length ? [stops.reduce((sum, stop) => sum + stop.latitude!, 0) / stops.length, stops.reduce((sum, stop) => sum + stop.longitude!, 0) / stops.length] : [33.64, 73.06];
  return <div className={`map-stage${pickMode?' map-picking':''}`}>
    <MapContainer center={center} zoom={11} zoomControl={false} scrollWheelZoom className="leaflet-map">
      <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"/>
      <MapClickPicker mode={pickMode} onPick={onMapPick}/>
      <MapControls points={focusPoints} fallbackPoints={stops.map(stop => [stop.latitude!, stop.longitude!] as Point)} fitLabel={walkOnly ? 'Fit walk' : selectedJourney ? 'Fit journey' : selectedRouteId ? 'Fit route' : selectedStopIds.length ? 'Fit stop' : 'Fit network'} pickMode={pickMode} onPickMode={onMapPickMode}/>
      {!selectedJourney && !walkOnly && lines.map(({ shape, route, points }) => {
        const highlighted = activeRouteIds.size > 0 && activeRouteIds.has(shape.route_id);
        return <Polyline key={shape.id} positions={points} pathOptions={{ color: route ? routeColor(route) : 'var(--map-stop)', weight: highlighted ? 5 : activeRouteIds.size ? 2 : 3, opacity: highlighted ? .96 : activeRouteIds.size ? .1 : .42, lineCap: 'round', lineJoin: 'round' }}/>;
      })}
      {journeyLines.map(({route, points, approximate}, index) => (
        <Polyline key={`${selectedJourney?.signature}-${index}`} positions={points} pathOptions={{ color:routeColor(route), weight:5, opacity:.95, dashArray:approximate ? '7 6' : undefined, lineCap:'round', lineJoin:'round' }}/>
      ))}
      {walkOnly && walkOnlyRoute?.geometry.length && <Polyline positions={walkOnlyRoute.geometry} pathOptions={{ color:'var(--map-origin)', weight:4, opacity:.95, dashArray:'5 7', lineCap:'round', lineJoin:'round' }}/>}
      {walkConnectors.map((points,index)=><Polyline key={`walk-${index}`} positions={points} pathOptions={{ color:'var(--map-walk)', weight:3, opacity:.9, dashArray:'4 7', lineCap:'round' }}/>) }
      {selectedOriginPoint && <CircleMarker center={selectedOriginPoint} radius={8} pathOptions={{ color:'var(--map-marker-outline)', weight:2.5, fillColor:'var(--map-origin)', fillOpacity:1 }}><Popup>Start point</Popup></CircleMarker>}
      {selectedDestinationPoint && <CircleMarker center={selectedDestinationPoint} radius={8} pathOptions={{ color:'var(--map-marker-outline)', weight:2.5, fillColor:'var(--map-destination)', fillOpacity:1 }}><Popup>Destination</Popup></CircleMarker>}
      {!walkOnly && <StopMarkers stops={selectedJourney ? stops.filter(stop => activeStopIds.has(stop.id)) : stops} activeStopIds={activeStopIds} activeColorsByStop={activeColorsByStop} focusedIds={focusedIds} originIds={originIds} destinationIds={destinationIds} transferIds={transferIds} selectedStopIds={selectedStopIds}/>}
    </MapContainer>
    <details className="map-legend"><summary>Legend</summary><div>
      <span><i className="legend-origin"/>Start</span><span><i className="legend-destination"/>Destination</span><span><i className="legend-transfer"/>Transfer</span>
      {(walkOnly||walkConnectors.length>0)&&<span><i className="legend-walk"/>Pedestrian route</span>}
      {[...activeRouteIds].map(id => { const route = routeById.get(id); return route && <span key={id}><i className="legend-route" style={{ background: routeColor(route) }}/>{selectedJourney ? route.code : route.name}</span>; })}
      {journeyLines.some(line => line.approximate) && <span className="legend-hint">Dashed bus lines connect stops approximately.</span>}
      {!activeRouteIds.size && <span className="legend-hint">Bus routes follow their network colors. Select a route to focus it.</span>}
    </div></details>
    {pickMode && <div className="map-pick-hint" role="status">Tap the map to set your {pickMode === 'origin' ? 'start' : 'destination'} point</div>}
  </div>;
}

function hasCoordinates(stop: Stop) { return stop.latitude !== null && stop.longitude !== null; }

function MapControls({ points, fallbackPoints, fitLabel, pickMode, onPickMode }: { points: Point[]; fallbackPoints: Point[]; fitLabel: string; pickMode: 'origin'|'destination'|null; onPickMode?: (mode:'origin'|'destination'|null)=>void }) {
  const map = useMap();
  const pointsKey = points.map(([latitude,longitude])=>`${latitude.toFixed(6)},${longitude.toFixed(6)}`).join(';');
  const pointsRef = useRef(points);
  pointsRef.current = points;
  useEffect(() => {
    const target=pointsRef.current;
    if (target.length > 1) map.fitBounds(target, { padding: [28, 28], maxZoom: 14 });
    else if (target.length === 1) map.setView(target[0], 14);
    // Fit only when the target changes. A fresh array on an unrelated render
    // must not undo the user's manual zoom or pan.
  }, [map, pointsKey]);
  const fitPoints = points.length ? points : fallbackPoints;
  return <div className="map-controls leaflet-top leaflet-left" aria-label="Map controls">
    <div className="map-zoom-control"><button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => map.zoomIn()}><Plus size={15}/></button><button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => map.zoomOut()}><Minus size={15}/></button></div>
    <button type="button" className="map-fit-control" title={fitLabel} aria-label={fitLabel} onClick={() => { if (fitPoints.length > 1) map.fitBounds(fitPoints, { padding: [28, 28], maxZoom: 14 }); else if (fitPoints.length === 1) map.setView(fitPoints[0], 14); }}><ScanLine size={14}/><span>{fitLabel}</span></button>
    {onPickMode && <div className="map-point-pickers"><button type="button" className={pickMode==='origin'?'active':''} aria-pressed={pickMode==='origin'} onClick={()=>onPickMode(pickMode==='origin'?null:'origin')}><span className="pick-dot start-dot"/>Pick start</button><button type="button" className={pickMode==='destination'?'active':''} aria-pressed={pickMode==='destination'} onClick={()=>onPickMode(pickMode==='destination'?null:'destination')}><span className="pick-dot end-dot"/>Pick destination</button></div>}
  </div>;
}

function MapClickPicker({ mode, onPick }: { mode:'origin'|'destination'|null; onPick?: (point:Point,mode:'origin'|'destination')=>void }) {
  useMapEvents({ click(event) { if (mode && onPick) onPick([event.latlng.lat,event.latlng.lng],mode); } });
  return null;
}

function placePoint(place?: SearchPlace|null): Point|null { return place?.latitude !== null && place?.latitude !== undefined && place.longitude !== null && place.longitude !== undefined ? [place.latitude,place.longitude] : null; }

function StopMarkers({ stops, activeStopIds, activeColorsByStop, focusedIds, originIds, destinationIds, transferIds, selectedStopIds }: {
  stops: Stop[]; activeStopIds: Set<string>; activeColorsByStop: Map<string, string>; focusedIds: Set<string>; originIds: Set<string>; destinationIds: Set<string>; transferIds: Set<string>; selectedStopIds: string[];
}) {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  useEffect(() => {
    const update = () => { setZoom(map.getZoom()); map.invalidateSize(); };
    map.on('zoomend', update);
    return () => { map.off('zoomend', update); };
  }, [map]);
  return <>{stops.filter(stop => zoom >= 13 || focusedIds.has(stop.id) || (activeStopIds.size > 0 && activeStopIds.has(stop.id))).map(stop => {
    const start = originIds.has(stop.id), end = destinationIds.has(stop.id), transfer = transferIds.has(stop.id), selected = selectedStopIds.includes(stop.id), active = activeStopIds.has(stop.id);
    const routeColorForStop = activeColorsByStop.get(stop.id);
    const fillColor = start ? 'var(--map-origin)' : end ? 'var(--map-destination)' : transfer ? 'var(--map-transfer)' : selected ? 'var(--accent-secondary)' : routeColorForStop || (active ? 'var(--map-origin)' : 'var(--map-stop)');
    const radius = start || end ? 7 : transfer ? 6.5 : selected ? 6 : active ? 3.5 : 2.5;
    return <CircleMarker key={stop.id} center={[stop.latitude!, stop.longitude!]} radius={radius} pathOptions={{ color: 'var(--map-marker-outline)', weight: start || end || transfer || selected ? 2 : 1, fillColor, fillOpacity: active || start || end || transfer || selected ? .98 : .68 }}><Popup>{stop.name}{start ? ' · Start' : end ? ' · Destination' : transfer ? ' · Transfer' : ''}</Popup></CircleMarker>;
  })}</>;
}
