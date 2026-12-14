import { ArrowLeft, ArrowRight, ExternalLink, MapPin } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Data, Pattern, Route, SearchPlace, Schedule, Stop } from '../transitTypes';
import { isPublicRoute, routeColor } from '../routeColors.mjs';

export function RouteDetail({ data, route, onBack, onRoute, onPlace, map }: {
  data: Data; route: Route; onBack: () => void; onRoute: (route: Route) => void;
  onPlace: (place: SearchPlace) => void; map: ReactNode;
}) {
  const patterns = data.patterns.filter(item => item.route_id === route.id);
  const [patternId, setPatternId] = useState(patterns[0]?.id || '');
  useEffect(() => setPatternId(data.patterns.find(item => item.route_id === route.id)?.id || ''), [route.id, data.patterns]);
  const pattern = patterns.find(item => item.id === patternId) || patterns[0];
  const schedule = data.schedules.find(item => item.route_id === route.id);
  const hasShape = data.shapes.some(item => item.route_id === route.id);
  const stopById = new Map(data.stops.map(stop => [stop.id, stop]));
  const routeById = new Map(data.routes.map(item => [item.id, item]));
  const placeByStopId = new Map<string, SearchPlace>();
  data.places.forEach(place => place.underlying_stop_ids.forEach(id => placeByStopId.set(id, place)));

  return <main className="passenger-main route-page">
    <div className="route-page-heading" id="route-overview">
      <button className="back-link" onClick={onBack}><ArrowLeft size={16}/> Routes &amp; stations</button>
      <div className="route-title-line"><RouteBadge route={route}/><h1>{route.name}</h1><StatusLabel status={route.status}/></div>
      <p className="route-subtitle">{route.network || 'Network unavailable'}{route.operator ? ` · ${route.operator}` : ''}</p>
    </div>
    <div className="route-facts" aria-label="Route information">
      {route.fare && <Fact label="Fare" value={formatFare(route)} />}
      {schedule?.hours && <Fact label="Service hours" value={`${schedule.hours.start || 'Unavailable'} – ${schedule.hours.end || 'Unavailable'}`} />}
      {schedule?.headway_min && <Fact label="Frequency" value={`Every ${schedule.headway_min} min`} />}
      {route.length_km !== null && <Fact label="Route length" value={`${route.length_km} km`} />}
      {route.mode && <Fact label="Service" value={modeLabel(route.mode)} />}
    </div>
    <nav className="route-tabs" aria-label="Route sections">{[['route-overview','Overview'],['route-stops','Stops'],['route-timetable','Timetable'],['route-map','Map']].map(([id,label])=><a key={id} href={`#${id}`}>{label}</a>)}</nav>

    <div className="workspace route-workspace">
      <section className="side-panel route-panel" aria-label="Route details"><div className="panel-scroll">
        {patterns.length > 1 && <DirectionTabs patterns={patterns} selected={patternId} onSelect={setPatternId}/>}
        <section className="route-section stop-section" id="route-stops"><SectionHeading title="Stops along this route" detail={pattern?.direction || 'Ordered route stops'}/>{pattern ? <StopTimeline data={data} route={route} pattern={pattern} stopById={stopById} routeById={routeById} placeByStopId={placeByStopId} onPlace={onPlace} onRoute={onRoute}/> : <EmptyState>Ordered stops are unavailable for this route.</EmptyState>}</section>
        <section className="route-section" id="route-timetable"><SectionHeading title="Timetable" detail={schedule ? 'Times shown when supplied by the source.' : 'Timetable information is unavailable.'}/><Timetable schedule={schedule}/></section>
        <div className="route-actions"><a href="https://github.com/mabdullahamjad/Rahnuma/issues" target="_blank" rel="noreferrer">Report a route issue <ExternalLink size={14}/></a></div>
      </div></section>
      <section className="map-panel route-map" id="route-map" aria-label="Route map">{map}{!hasShape && <p className="map-unavailable">Route shape unavailable</p>}</section>
    </div>
  </main>;
}

export function RouteBadge({ route }: { route: Route }) { return <span className="route-badge" style={{ '--route-color': routeColor(route) } as CSSProperties}>{route.code}</span>; }
export function StatusLabel({ status }: { status: string }) { return <span className={`status-label status-${status}`}>{status === 'operational' ? 'In service' : status === 'unverified' ? 'Needs confirmation' : status === 'planned' ? 'Planned' : status === 'suspended' ? 'Suspended' : 'Historical'}</span>; }
export function SectionHeading({ title, detail }: { title: string; detail?: string }) { return <header className="route-section-heading"><h2>{title}</h2>{detail && <p>{detail}</p>}</header>; }
export function EmptyState({ children }: { children: ReactNode }) { return <p className="empty-copy">{children}</p>; }

function Fact({ label, value }: { label: string; value: string }) { return <div><dt>{label}</dt><dd>{value}</dd></div>; }
function DirectionTabs({ patterns, selected, onSelect }: { patterns: Pattern[]; selected: string; onSelect: (id: string) => void }) { return <div className="direction-tabs" role="tablist" aria-label="Route direction">{patterns.map(pattern => <button key={pattern.id} role="tab" aria-selected={selected === pattern.id} className={selected === pattern.id ? 'selected' : ''} onClick={() => onSelect(pattern.id)}>{pattern.direction || 'Direction'}</button>)}</div>; }
function Timetable({ schedule }: { schedule?: Schedule }) {
  if (!schedule) return <EmptyState>Source departure times are not available.</EmptyState>;
  const groups = schedule.departures || [];
  if (!groups.length && !schedule.stop_times?.some(Boolean)) return <EmptyState>{schedule.hours ? `Service runs ${schedule.hours.start || 'at an unavailable start time'} to ${schedule.hours.end || 'an unavailable end time'}${schedule.headway_min ? `, every ${schedule.headway_min} minutes` : ''}. Exact departures are not in the source.` : 'Service hours and departure times are not in the source.'}</EmptyState>;
  return <div className="timetable-table">{groups.length ? <table><thead><tr><th scope="col">Departure point</th><th scope="col">Departures</th></tr></thead><tbody>{groups.map((group) => <tr key={`${group.from || 'origin'}-${group.times.join(',')}`}><th scope="row">{group.from || 'Departure'}</th><td data-label="Departures">{group.times.join(' · ') || 'Unavailable'}</td></tr>)}</tbody></table> : <ol className="timetable-list">{schedule.stop_times?.map(time => time ? <li key={time}><span>Stop time</span><time>{time}</time></li> : null)}</ol>}</div>;
}
function StopTimeline({ data, route, pattern, stopById, routeById, placeByStopId, onPlace, onRoute }: {
  data: Data; route: Route; pattern: Pattern; stopById: Map<string, Stop>; routeById: Map<string, Route>;
  placeByStopId: Map<string, SearchPlace>; onPlace: (place: SearchPlace) => void; onRoute: (route: Route) => void;
}) {
  const serving = new Map<string, Set<string>>();
  data.patterns.forEach(item => item.stop_ids.forEach(id => { if (!serving.has(id)) serving.set(id, new Set()); serving.get(id)!.add(item.route_id); }));
  return <ol className="public-stop-list" style={{ '--route-color': routeColor(route) } as CSSProperties}>{pattern.stop_ids.map(id => {
    const stop = stopById.get(id); if (!stop) return null;
    const place = placeByStopId.get(stop.id);
    const transferIds = [...(serving.get(stop.id) || [])].filter(routeId => routeId !== route.id).map(routeId => routeById.get(routeId)).filter((item): item is Route => Boolean(item && isPublicRoute(item)));
    return <li key={`${pattern.id}-${id}`}>
      {place ? <button className="stop-link" onClick={() => onPlace(place)}>{stop.name}</button> : <span>{stop.name}</span>}
      {transferIds.length > 0 && <ul className="transfer-links"><li className="transfer-label">Transfer routes</li>{transferIds.slice(0, 5).map(item => <li key={item.id}><button onClick={() => onRoute(item)}><span>{item.code}</span> {item.name}</button></li>)}</ul>}
    </li>;
  })}</ol>;
}

export function StationDetail({ data, place, onBack, onRoute, map }: { data: Data; place: SearchPlace; onBack: () => void; onRoute: (route: Route) => void; map?: ReactNode }) {
  const stopById = new Map(data.stops.map(stop => [stop.id, stop]));
  const routes = place.route_ids.map(id => data.routes.find(route => route.id === id)).filter((route): route is Route => Boolean(route && isPublicRoute(route)));
  return <main className="passenger-main station-page"><button className="back-link" onClick={onBack}><ArrowLeft size={16}/> Back</button><div className="station-workspace"><div className="station-info"><div className="route-title-line"><MapPin size={20}/><h1>{place.display_name}</h1></div>{place.category && <p className="route-subtitle">{place.category}</p>}
    <section className="station-card"><SectionHeading title="Boarding points" detail="Physical stops remain separate for route accuracy."/><ul className="station-list">{place.underlying_stop_ids.map(id => { const stop = stopById.get(id); return stop && <li key={id} className="station-row"><span className="stop-number">•</span><span><strong>{stop.name}</strong><small>{stop.latitude !== null && stop.longitude !== null ? `${stop.latitude.toFixed(5)}, ${stop.longitude.toFixed(5)}` : 'Coordinates unavailable'}</small></span></li>; })}</ul></section>
    <section className="station-card"><SectionHeading title="Routes serving this place"/><div className="route-list">{routes.map(route => <button className="route-card" key={route.id} onClick={() => onRoute(route)}><RouteBadge route={route}/><span className="route-copy"><strong>{route.name}</strong><span>{route.network} · {route.operator || 'Operator unavailable'}</span></span><ArrowRight size={17}/></button>)}{!routes.length && <EmptyState>Serving routes are not available.</EmptyState>}</div></section></div>{map&&<section className="map-panel station-map" aria-label="Selected stop map">{map}</section>}</div>
  </main>;
}

function formatFare(route: Route) { const fare = route.fare!; if (fare.type === 'flat' && fare.flat !== undefined) return `${fare.currency || 'PKR'} ${fare.flat}`; if (fare.min !== undefined || fare.max !== undefined) return `${fare.currency || 'PKR'} ${fare.min ?? '—'}–${fare.max ?? '—'}`; return `Fare ${fare.type.replace(/_/g, ' ')}`; }
function modeLabel(mode: string) { return mode.toUpperCase().replace(/_/g, ' '); }
