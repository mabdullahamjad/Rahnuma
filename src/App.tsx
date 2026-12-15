import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, ArrowRight, Bookmark, BookmarkCheck, BusFront, ExternalLink, Map as MapIcon, MapPin, Moon, Search, Send, Sparkles, Sun, X } from 'lucide-react';
import { Fragment, type ReactNode, type Ref } from 'react';
import { buildWalkingTransferCandidates, planJourneys, rankSearchPlaces } from './places';
import { EmptyState, RouteBadge, RouteDetail, SectionHeading, StationDetail } from './components/RouteDetail';
import { isPublicRoute, routeFamily } from './routeColors.mjs';
import type { Data, Journey, Route, SearchPlace } from './transitTypes';
import { fetchFallbackWalkingRoute, fetchWalkingRoute } from './walkingDirections';
import type { WalkingRoute } from './walkingDirections';

type Page = 'Journey' | 'Routes' | 'Map' | 'Assistant';
type MapPickMode = 'origin' | 'destination';
type MapPoint = [number, number];
type SavedTrip = { fromId: string; toId: string; from: string; to: string; createdAt?: number; fare?: number|null };
type Source = { title: string; url: string };
type Message = { id: string; role: 'user' | 'assistant'; text: string; sources?: Source[] };
const empty: Data = { city: { id: '', name: 'Islamabad & Rawalpindi', name_ur: null }, attribution: '', places: [], stops: [], routes: [], patterns: [], shapes: [], schedules: [] };
const primaryPages: Page[] = ['Journey', 'Routes', 'Map', 'Assistant'];
const icons = { Journey: ArrowDownUp, Routes: BusFront, Map: MapIcon, Assistant: Sparkles };
const welcome = 'Ask about a place or what is happening nearby. Web answers include sources; transit directions are checked against Rahnuma route data.';

export default function App() {
  const [data, setData] = useState<Data>(empty);
  const [dataState, setDataState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [page, setPage] = useState<Page>('Journey');
  const [route, setRoute] = useState<Route | null>(null);
  const [station, setStation] = useState<SearchPlace | null>(null);
  const [routeQuery, setRouteQuery] = useState('');
  const [routeFamilyFilter, setRouteFamilyFilter] = useState('all');
  const [originText, setOriginText] = useState('');
  const [destinationText, setDestinationText] = useState('');
  const [origin, setOrigin] = useState<SearchPlace | null>(null);
  const [destination, setDestination] = useState<SearchPlace | null>(null);
  const [originPoint, setOriginPoint] = useState<MapPoint | null>(null);
  const [destinationPoint, setDestinationPoint] = useState<MapPoint | null>(null);
  const [mapPickMode, setMapPickMode] = useState<MapPickMode | null>(null);
  const [walkOnlyRoute, setWalkOnlyRoute] = useState<WalkingRoute | null>(null);
  const [walkingLoading, setWalkingLoading] = useState(false);
  const [walkingError, setWalkingError] = useState('');
  const [showWalkOnly, setShowWalkOnly] = useState(false);
  const [hasPlanned, setHasPlanned] = useState(false);
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const [activeJourney, setActiveJourney] = useState<Journey | null>(null);
  const [recent, setRecent] = useState<SavedTrip[]>(() => readLocal<SavedTrip>('rahnuma:recent'));
  const [savedTrips, setSavedTrips] = useState<SavedTrip[]>(() => readLocal<SavedTrip>('rahnuma:saved-trips'));
  const [savedPlaces, setSavedPlaces] = useState<string[]>(() => readLocal<string>('rahnuma:saved-places'));
  const [theme, setTheme] = useState<'light' | 'dark'>(() => readTheme());
  const [messages, setMessages] = useState<Message[]>([{ id: 'welcome', role: 'assistant', text: welcome }]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const walkingTransferCandidates=useMemo(()=>buildWalkingTransferCandidates(data),[data]);
  const planningRequest = useRef<AbortController | null>(null);
  const chatEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/data/transit.json').then(response => { if (!response.ok) throw new Error('Transit data is unavailable'); return response.json(); })
      .then(value => { setData(value); setDataState('ready'); }).catch(() => setDataState('error'));
    fetch('/api/assistant').then(response => response.json()).then(value => setAiReady(Boolean(value.available))).catch(() => setAiReady(false));
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    const pageColor = getComputedStyle(root).getPropertyValue('--bg-page').trim();
    if (pageColor) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', pageColor);
    try { localStorage.setItem('rahnuma:theme', theme); } catch { /* theme remains active for this session */ }
  }, [theme]);
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [page, route?.id, station?.id]);
  useLayoutEffect(() => {
    setWalkingLoading(false);
    return () => {
      planningRequest.current?.abort();
      planningRequest.current = null;
    };
  }, [origin, destination]);
  useEffect(() => {
    const messageList = chatEnd.current?.parentElement;
    if (messageList) messageList.scrollTop = messageList.scrollHeight;
  }, [messages, asking]);

  const go = (next: Page) => { setRoute(null); setStation(null); setPage(next); };
  const openRoute = (next:Route) => { setPage('Routes'); setStation(null); setRoute(next); };
  const openStation = (place:SearchPlace) => { setRoute(null); setStation(place); };
  const pickMapPoint = (point:MapPoint, mode:MapPickMode) => {
    const nearest = data.places.map(place => ({ place, meters: place.latitude !== null && place.longitude !== null ? distanceMeters(point, [place.latitude, place.longitude]) : Infinity })).sort((a,b) => a.meters-b.meters)[0];
    const nearby = nearest && nearest.meters <= 1500 ? nearest.place : null;
    const name = nearby ? `Near ${nearby.display_name}` : 'Selected map point';
    const selected:SearchPlace = { id:`map-${mode}-${point[0].toFixed(5)}-${point[1].toFixed(5)}`, display_name:name, aliases:[], latitude:point[0], longitude:point[1], underlying_stop_ids:[], route_ids:nearby?.route_ids||[], category:'Map-selected location' };
    if (mode === 'origin') { setOrigin(selected); setOriginText(name); setOriginPoint(point); }
    else { setDestination(selected); setDestinationText(name); setDestinationPoint(point); }
    setMapPickMode(null); setJourneys([]); setActiveJourney(null); setWalkOnlyRoute(null); setWalkingError(''); setWalkingLoading(false); setShowWalkOnly(false); setHasPlanned(false);
  };
  const plan = async () => {
    if (dataState !== 'ready' || !origin || !destination || planningRequest.current) return;
    setHasPlanned(true);
    setWalkingLoading(true); setWalkingError(''); setWalkOnlyRoute(null);
    setShowWalkOnly(false);
    setActiveJourney(null);
    const request = new AbortController();
    planningRequest.current = request;
    try {
      const busOnlyJourneys = planJourneys(data, origin, destination);
      setJourneys(busOnlyJourneys);

      const start = originPoint || placePoint(origin);
      const end = destinationPoint || placePoint(destination);
      const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
      const nearbyPlace = (place: SearchPlace) => place.underlying_stop_ids.length ? place
        : data.places.find(candidate => `Near ${candidate.display_name}` === place.display_name) ?? place;
      const exactJourneys = !busOnlyJourneys.length
        ? planJourneys(data, nearbyPlace(origin), nearbyPlace(destination), walkingTransferCandidates) : [];
      const walkingDeadline = AbortSignal.any([request.signal, AbortSignal.timeout(16_000)]);
      const transferKey = (transfer: {fromStopId:string;toStopId:string}) => `${transfer.fromStopId}>${transfer.toStopId}`;
      const walkDistance = (journey: Journey) => (journey.walkingTransfers ?? []).reduce((sum, transfer) => sum + transfer.distanceMeters, 0);
      const priorityJourney = exactJourneys.filter(journey => (journey.walkingTransfers?.length ?? 0) <= 2)
        .sort((a, b) => a.legs.length - b.legs.length || walkDistance(a) - walkDistance(b))[0];
      const firstTransfers = priorityJourney?.walkingTransfers ?? [];
      const walkBetweenStops = async (
        transfer: {fromStopId:string;toStopId:string;distanceMeters:number},
        signal = walkingDeadline,
        routeWalk: (from: MapPoint, to: MapPoint, signal: AbortSignal) => Promise<WalkingRoute> = fetchWalkingRoute,
      ) => {
        const from = stopsById.get(transfer.fromStopId);
        const to = stopsById.get(transfer.toStopId);
        if (!from || !to || from.latitude === null || from.longitude === null || to.latitude === null || to.longitude === null) return null;
        try {
          const route = await routeWalk([from.latitude, from.longitude], [to.latitude, to.longitude], signal);
          return route.distanceMeters <= 1000 ? { ...transfer, route } : null;
        } catch { return null; }
      };
      const priorityWalk = async (from: MapPoint, to: MapPoint, maxMeters: number) => {
        for (const [router, timeout] of [[fetchWalkingRoute, 1500], [fetchFallbackWalkingRoute, 5000]] as const) {
          if (walkingDeadline.aborted) return null;
          try {
            const result = await router(from, to, AbortSignal.any([walkingDeadline, AbortSignal.timeout(timeout)]));
            if (result.distanceMeters <= maxMeters) return result;
          } catch { /* Try the other pedestrian router. */ }
        }
        return null;
      };
      const verifiedFirstTransfers: (typeof firstTransfers[number] & {route: WalkingRoute})[] = [];
      let earlyJourneys: Journey[] = [];
      if (priorityJourney) {
        for (const transfer of firstTransfers) {
          const from = placePoint(stopsById.get(transfer.fromStopId));
          const to = placePoint(stopsById.get(transfer.toStopId));
          if (!from || !to) break;
          const route = await priorityWalk(from, to, 1000);
          if (!route) break;
          verifiedFirstTransfers.push({ ...transfer, route });
        }
        if (verifiedFirstTransfers.length === firstTransfers.length) {
          const first = priorityJourney.legs[0];
          const last = priorityJourney.legs[priorityJourney.legs.length - 1];
          const boarding = placePoint(first.pattern.stops[first.from]);
          const exit = placePoint(last.pattern.stops[last.to]);
          const walkingStart = originPoint && boarding ? await priorityWalk(originPoint, boarding, 6000) : undefined;
          const walkingEnd = destinationPoint && exit ? await priorityWalk(exit, destinationPoint, 6000) : undefined;
          if ((!originPoint || walkingStart) && (!destinationPoint || walkingEnd)) {
            earlyJourneys = [{ ...priorityJourney, originName:origin.display_name, destinationName:destination.display_name,
              walkingTransfers:verifiedFirstTransfers, walkingStart:walkingStart ?? undefined, walkingEnd:walkingEnd ?? undefined }];
          }
        }
      }
      if (planningRequest.current !== request) return;
      if (earlyJourneys.length) setJourneys(earlyJourneys);
      const routableStopIds = new Set(data.patterns.filter(pattern => data.routes.some(route => route.id === pattern.route_id && isPublicRoute(route))).flatMap(pattern => pattern.stop_ids));
      const accessCandidates = async (place:SearchPlace, point:MapPoint|null, isDestination = false) => {
        const exact = place.underlying_stop_ids.filter(id => routableStopIds.has(id) && stopsById.has(id)).map(stopId => ({ stopId, walk:undefined as WalkingRoute|undefined, straight:0 }));
        if (!point || earlyJourneys.length) return exact;
        const hintedStopIds=new Set(data.places.filter(candidate=>candidate.route_ids.some(routeId=>place.route_ids.includes(routeId))).flatMap(candidate=>candidate.underlying_stop_ids));
        const near = data.stops.filter(stop => routableStopIds.has(stop.id) && stop.latitude !== null && stop.longitude !== null && !place.underlying_stop_ids.includes(stop.id))
          .map(stop => ({ stop, straight:distanceMeters(point,[stop.latitude!,stop.longitude!]), hinted:hintedStopIds.has(stop.id) })).filter(item => item.straight <= 4500).sort((a,b) => Number(b.hinted)-Number(a.hinted) || a.straight-b.straight).slice(0,12);
        const walked = await Promise.all(near.map(async ({stop,straight}) => {
          const stopPoint: MapPoint = [stop.latitude!, stop.longitude!];
          try {
            const walk = await fetchWalkingRoute(isDestination ? stopPoint : point, isDestination ? point : stopPoint, walkingDeadline);
            return walk.distanceMeters <= 6000 ? {stopId:stop.id,walk,straight} : null;
          }
          catch { return null; }
        }));
        return [...exact,...walked.filter((item):item is NonNullable<typeof item> => item !== null)];
      };
      const [walkResult, startCandidates, endCandidates] = await Promise.all([
        start && end ? fetchWalkingRoute(start, end, walkingDeadline).then(value=>({status:'fulfilled' as const,value})).catch(reason=>({status:'rejected' as const,reason})) : Promise.resolve({status:'rejected' as const,reason:new Error('Choose places with coordinates for walking directions')}),
        accessCandidates(origin,start), accessCandidates(destination,end,true),
      ]);
      if (planningRequest.current !== request) return;
      if (walkResult.status === 'fulfilled') setWalkOnlyRoute(walkResult.value);
      const walkingUnavailable = walkingDeadline.aborted || (walkResult.status === 'rejected' &&
        !startCandidates.some(candidate => candidate.walk) && !endCandidates.some(candidate => candidate.walk));
      if (walkingUnavailable && (busOnlyJourneys.length || earlyJourneys.length)) {
        setWalkingError('Bus results are available. Other walking directions are temporarily unavailable.');
        return;
      }
      const startByStop=new Map(startCandidates.map(candidate=>[candidate.stopId,candidate]));
      const endByStop=new Map(endCandidates.map(candidate=>[candidate.stopId,candidate]));
      const fromPlace={...origin,underlying_stop_ids:[...startByStop.keys()]};
      const toPlace={...destination,underlying_stop_ids:[...endByStop.keys()]};
      const candidateJourneys=planJourneys(data,fromPlace,toPlace,walkingTransferCandidates);
      const transferPairs=new Map<string,{fromStopId:string;toStopId:string;distanceMeters:number}>();
      for(const journey of candidateJourneys)for(const transfer of journey.walkingTransfers||[]){
        const key=`${transfer.fromStopId}>${transfer.toStopId}`;
        if(!transferPairs.has(key))transferPairs.set(key,transfer);
      }
      const verifiedFirstKeys = new Set(verifiedFirstTransfers.map(transferKey));
      const transferResults = walkingUnavailable ? [] : await Promise.all([...transferPairs.values()]
        .filter(transfer => !verifiedFirstKeys.has(transferKey(transfer)))
        .sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 16).map(transfer => walkBetweenStops(transfer)));
      transferResults.push(...verifiedFirstTransfers);
      if (planningRequest.current !== request) return;
      if (!firstTransfers.length && !busOnlyJourneys.length && !transferResults.some(Boolean)) {
        const singleTransferOptions = candidateJourneys.filter(journey => journey.walkingTransfers?.length === 1);
        const transfer = pickJourneyOptions(singleTransferOptions)[0]?.journey.walkingTransfers?.[0];
        if (transfer) {
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
          const verified = await walkBetweenStops(transfer, signal, fetchFallbackWalkingRoute);
          if (verified) transferResults.push(verified);
        }
      }
      if (planningRequest.current !== request) return;
      const verifiedTransfers=transferResults.filter((transfer):transfer is NonNullable<typeof transfer>=>transfer!==null);
      const walkingByPair=new Map(verifiedTransfers.map(transfer=>[`${transfer.fromStopId}>${transfer.toStopId}`,transfer.route]));
      const found=planJourneys(data,fromPlace,toPlace,verifiedTransfers).map(journey=>({
        ...journey,
        walkingTransfers:(journey.walkingTransfers||[]).map(transfer=>({...transfer,route:walkingByPair.get(`${transfer.fromStopId}>${transfer.toStopId}`)})),
      })).filter(journey=>(journey.walkingTransfers||[]).every(transfer=>Boolean(transfer.route))).map(journey=>{
        const first=journey.legs[0],last=journey.legs[journey.legs.length-1];
        const fromId=first.pattern.stop_ids[first.from],toId=last.pattern.stop_ids[last.to];
        return {...journey,originName:origin.display_name,destinationName:destination.display_name,walkingStart:startByStop.get(fromId)?.walk,walkingEnd:endByStop.get(toId)?.walk};
      });
      if (walkResult.status === 'rejected' || walkingDeadline.aborted) setWalkingError('Some walking directions were unavailable.');
      const results = [...new Map([...busOnlyJourneys, ...found, ...earlyJourneys].map(journey => [journey.signature, journey])).values()];
      if (!results.length && (walkingUnavailable || transferPairs.size > 0 && !verifiedTransfers.length)) {
        setWalkingError('Walking transfers could not be verified. Check this trip in your maps app.');
      }
      setJourneys(results);
      if (results.length) {
        const availableFares = results.map(journey => journey.fare).filter((fare): fare is number => fare !== null);
        const fare = availableFares.length === results.length && availableFares.every(value => value === availableFares[0]) ? availableFares[0] : null;
        const item = { fromId: origin.id, toId: destination.id, from: origin.display_name, to: destination.display_name, createdAt: Date.now(), fare };
        const next = [item, ...recent.filter(entry => entry.fromId !== item.fromId || entry.toId !== item.toId)].slice(0, 5);
        const limited = next.slice(0, 1); setRecent(limited); writeLocal('rahnuma:recent', limited);
      }
    } catch {
      if (planningRequest.current === request) setWalkingError('The journey search could not finish. Try again in a moment.');
    } finally {
      if (planningRequest.current === request) {
        planningRequest.current = null;
        setWalkingLoading(false);
      }
    }
  };
  const savePlace = (place: SearchPlace) => { const next = savedPlaces.includes(place.id) ? savedPlaces : [place.id, ...savedPlaces]; setSavedPlaces(next); writeLocal('rahnuma:saved-places', next); };
  const saveTrip = (trip: SavedTrip) => { const next = [trip, ...savedTrips.filter(item => item.fromId !== trip.fromId || item.toId !== trip.toId)].slice(0, 12); setSavedTrips(next); writeLocal('rahnuma:saved-trips', next); };
  const restoreTrip = (trip: SavedTrip) => {
    const from = data.places.find(place => place.id === trip.fromId) || null;
    const to = data.places.find(place => place.id === trip.toId) || null;
    setOrigin(from); setDestination(to); setOriginText(from?.display_name || trip.from); setDestinationText(to?.display_name || trip.to);
    if (from && to) setJourneys(planJourneys(data, from, to));
    setOriginPoint(null); setDestinationPoint(null); setWalkOnlyRoute(null); setShowWalkOnly(false); setHasPlanned(true); setPage('Journey'); setRoute(null); setStation(null);
  };
  const ask = async (raw = question) => {
    const prompt = raw.trim(); if (!prompt || asking) return;
    setQuestion(''); setAiError(''); setMessages(old => [...old, { id: crypto.randomUUID(), role: 'user', text: prompt }]); setAsking(true);
    try {
      const previousQuestions = messages.filter(message => message.role === 'user').slice(-2).map(message => message.text.slice(0, 400));
      const response = await fetch('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: prompt, previousQuestions }) });
      const value = await response.json(); if (!response.ok) throw new Error(value.error || 'The assistant could not answer.');
      setMessages(old => [...old, { id: crypto.randomUUID(), role: 'assistant', text: value.text, sources: value.sources || [] }]);
    } catch (error) { setAiError(error instanceof Error ? error.message : 'The assistant could not answer.'); }
    finally { setAsking(false); }
  };

  const shellClass = page === 'Assistant' ? ' assistant-shell'
    : page === 'Routes' && !route && !station ? ' routes-shell' : '';
  return <div className={`app-shell${shellClass}`}>
    <AppHeader page={page} onNavigate={go} theme={theme} onTheme={() => setTheme(value => value === 'light' ? 'dark' : 'light')}/>
    {dataState === 'error' && <p className="data-notice" role="alert">Transit data could not be loaded.</p>}
    {dataState === 'loading' && <p className="data-notice" role="status">Loading route data…</p>}
    {route && dataState === 'ready' ? <RouteDetail data={data} route={route} onBack={() => go('Routes')} onRoute={openRoute} onPlace={openStation} map={<TransitMap data={data} selectedRouteId={route.id}/>}/> : station ? <StationDetail data={data} place={station} onBack={() => setStation(null)} onRoute={openRoute} map={<TransitMap data={data} selectedStopIds={station.underlying_stop_ids}/>}/> : <>
      {page === 'Journey' && <JourneyPage data={data} dataState={dataState} origin={origin} destination={destination} selectedJourney={activeJourney} originText={originText} destinationText={destinationText} mapPickMode={mapPickMode} onMapPickMode={setMapPickMode} onMapPick={pickMapPoint} walkOnlyRoute={walkOnlyRoute} walkingLoading={walkingLoading} walkingError={walkingError} showWalkOnly={showWalkOnly} onShowWalkOnly={setShowWalkOnly} hasPlanned={hasPlanned} originPoint={originPoint} destinationPoint={destinationPoint} originTextEdit={value => { setOriginText(value); setOrigin(null); setOriginPoint(null); setActiveJourney(null); setWalkOnlyRoute(null); setHasPlanned(false); }} destinationTextEdit={value => { setDestinationText(value); setDestination(null); setDestinationPoint(null); setActiveJourney(null); setWalkOnlyRoute(null); setHasPlanned(false); }} onOrigin={place => { setOrigin(place); setOriginText(place.display_name); setOriginPoint(null); setHasPlanned(false); }} onDestination={place => { setDestination(place); setDestinationText(place.display_name); setDestinationPoint(null); setHasPlanned(false); }} onSwap={() => { setOriginText(destinationText); setDestinationText(originText); setOrigin(destination); setDestination(origin); setOriginPoint(destinationPoint); setDestinationPoint(originPoint); setActiveJourney(null); setWalkOnlyRoute(null); setHasPlanned(false); }} onPlan={plan} journeys={hasPlanned ? journeys : []} onOpenJourney={setActiveJourney} recent={recent} onRestore={restoreTrip} savedTrips={savedTrips} savedPlaces={savedPlaces.map(id => data.places.find(place => place.id === id)).filter((place): place is SearchPlace => Boolean(place))} onSaveTrip={saveTrip} onSavePlace={savePlace} onUsePlace={place => { setOrigin(place); setOriginText(place.display_name); setOriginPoint(null); setHasPlanned(false); }}/ >}
      {page === 'Routes' && <RoutesPage data={data} query={routeQuery} onQuery={setRouteQuery} family={routeFamilyFilter} onFamily={setRouteFamilyFilter} onRoute={openRoute} onStation={setStation}/>}
      {page === 'Map' && <MapPage/>}
      {page === 'Assistant' && <AssistantPage messages={messages} routes={data.routes.filter(isPublicRoute)} question={question} setQuestion={setQuestion} asking={asking} error={aiError} ready={aiReady} onAsk={ask} onRoute={openRoute} endRef={chatEnd}/>}
    </>}
    {activeJourney && <JourneyDialog journey={activeJourney} onClose={() => setActiveJourney(null)}/>}
    <footer className="site-footer"><span>© Rahnuma · Islamabad &amp; Rawalpindi, Pakistan</span><span>{data.attribution}</span></footer>
  </div>;
}

function AppHeader({ page, onNavigate, theme, onTheme }: { page: Page; onNavigate: (page: Page) => void; theme: 'light'|'dark'; onTheme: () => void }) {
  return <header className="portal-header">
    <div className="portal-masthead">
      <button className="brand" onClick={() => onNavigate('Journey')} aria-label="Rahnuma home"><span className="brand-crop"><img src="/brand/rahnuma-logo.png" alt="Rahnuma"/></span></button>
      <nav className="utility-nav" aria-label="Site tools"><button className="theme-button" onClick={onTheme} aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`} title={`${theme === 'light' ? 'Dark' : 'Light'} theme`}>{theme === 'light' ? <Moon size={18}/> : <Sun size={18}/>}</button></nav>
    </div>
    <nav className="primary-nav" aria-label="Main navigation">{primaryPages.map(item => { const Icon = icons[item]; return <button key={item} className={page === item ? 'nav-active' : ''} onClick={() => onNavigate(item)}><Icon size={16}/><span>{item}</span></button>; })}</nav>
    <nav className="mobile-nav" aria-label="Main navigation">{primaryPages.map(item => { const Icon = icons[item]; return <button key={item} className={page === item ? 'nav-active' : ''} onClick={() => onNavigate(item)}><Icon size={18}/><span>{item}</span></button>; })}</nav>
  </header>;
}

function JourneyPage({ data, dataState, origin, destination, selectedJourney, originText, destinationText, mapPickMode, onMapPickMode, onMapPick, walkOnlyRoute, walkingLoading, walkingError, showWalkOnly, onShowWalkOnly, hasPlanned, originPoint, destinationPoint, originTextEdit, destinationTextEdit, onOrigin, onDestination, onSwap, onPlan, journeys, onOpenJourney, recent, onRestore, savedTrips, savedPlaces, onSaveTrip, onSavePlace, onUsePlace }: {
  data: Data; dataState: string; origin: SearchPlace|null; destination: SearchPlace|null; selectedJourney:Journey|null; originText:string; destinationText:string;
  mapPickMode:MapPickMode|null; onMapPickMode:(mode:MapPickMode|null)=>void; onMapPick:(point:MapPoint,mode:MapPickMode)=>void; walkOnlyRoute:WalkingRoute|null; walkingLoading:boolean; walkingError:string; showWalkOnly:boolean; onShowWalkOnly:(value:boolean)=>void; hasPlanned:boolean; originPoint:MapPoint|null; destinationPoint:MapPoint|null;
  originTextEdit:(value:string)=>void; destinationTextEdit:(value:string)=>void; onOrigin:(place:SearchPlace)=>void; onDestination:(place:SearchPlace)=>void; onSwap:()=>void;
  onPlan:()=>void; journeys:Journey[]; onOpenJourney:(journey:Journey)=>void; recent:SavedTrip[]; onRestore:(trip:SavedTrip)=>void;
  savedTrips:SavedTrip[]; savedPlaces:SearchPlace[]; onSaveTrip:(trip:SavedTrip)=>void; onSavePlace:(place:SearchPlace)=>void; onUsePlace:(place:SearchPlace)=>void;
}) {
  const journeyOptions = pickJourneyOptions(journeys);
  const walkFallback = hasPlanned && journeyOptions.length === 0 ? walkOnlyRoute : null;
  return <main className="passenger-main journey-page"><header className="journey-heading"><div><p className="eyebrow">ISLAMABAD · RAWALPINDI</p><h1>Plan a journey</h1><p className="journey-intro">Rahnuma helps you find local buses and Metrobus routes, with stops, transfers and walking directions where available.</p></div></header>
    <div className="journey-layout"><section className="side-panel"><div className="panel-scroll"><h2 className="page-title">Where would you like to go?</h2><div className="journey-inputs"><PlaceField label="FROM" value={originText} places={data.places} onChange={originTextEdit} onSelect={onOrigin} onSavePlace={onSavePlace} placeholder="Choose starting point"/><button className="swap-button" aria-label="Swap origin and destination" onClick={onSwap}><ArrowDownUp size={17}/></button><PlaceField label="TO" value={destinationText} places={data.places} onChange={destinationTextEdit} onSelect={onDestination} onSavePlace={onSavePlace} placeholder="Choose destination"/></div><button className="primary-action" disabled={dataState !== 'ready' || !origin || !destination || walkingLoading} aria-busy={walkingLoading} onClick={onPlan}>{walkingLoading ? 'Finding routes…' : 'Find a route'} <ArrowRight size={17}/></button>
      {!hasPlanned && <details className="journey-guide"><summary>How to plan a trip</summary><ol><li>Type a stop name and choose a suggestion, or pick a point on the map.</li><li>Set both your start and destination, then select Find a route.</li><li>Choose a result to see boarding stops, transfers and walking directions.</li></ol></details>}
      {walkingLoading && <p className="journey-note" role="status">Checking buses and walking connections…</p>}
      {walkingError && hasPlanned && <p className="journey-note" role="status">{walkingError}</p>}
      {walkingError && hasPlanned && !walkingLoading && !journeyOptions.length && origin && destination &&
        <p className="journey-note"><a href={externalTransitDirections(origin, destination)} target="_blank" rel="noreferrer">Check transit in Google Maps <ExternalLink size={13}/></a></p>}
      {(journeyOptions.length > 0 || walkFallback !== null) && <section className="journey-results"><SectionHeading title={`${journeyOptions.length ? `${journeyOptions.length} recommended route${journeyOptions.length === 1 ? '' : 's'}` : 'Travel options'}`}/>{walkFallback && <div className={`journey-option walk-only-option${showWalkOnly?' selected':''}`}><button className="walk-only-select" onClick={()=>onShowWalkOnly(true)}><span className="journey-card-top"><strong>Walk only</strong><small>{formatDuration(walkFallback.durationSeconds)}</small></span><span className="journey-range">{origin?.display_name} <ArrowRight size={14}/> {destination?.display_name}</span><span className="journey-facts"><span>{formatMeters(walkFallback.distanceMeters)} · walking route</span></span></button><WalkingSteps route={walkFallback}/></div>}{journeyOptions.length > 0 && <div className="journey-options-list">{journeyOptions.map(({journey, label}) => <JourneyCard key={journey.signature} journey={journey} label={label} onClick={() => { onShowWalkOnly(false); onOpenJourney(journey); }}/>)}</div>}{walkFallback && <p className="journey-note walk-estimate-note">Walking routes use OpenStreetMap paths and streets; coverage and access details depend on mapped data.</p>}{origin&&destination&&journeyOptions.length>0&&<button className="quiet-action" onClick={()=>onSaveTrip({fromId:origin.id,toId:destination.id,from:origin.display_name,to:destination.display_name})}><Bookmark size={15}/> Save journey</button>}</section>}
      {hasPlanned && origin && destination && !journeys.length && !walkOnlyRoute && !walkingLoading && !walkingError && <p className="journey-note">No bus route or pedestrian path was found for these places. Try choosing a nearby stop or map point.</p>}
      {recent.length > 0 && <section className="quick-list recent-journeys"><h3 className="recent-journeys-title">Recent Journeys</h3>{recent.slice(0, 1).map((trip, index) => <button className="recent-journey-row" key={`${trip.fromId}-${trip.toId}-${index}`} onClick={() => onRestore(trip)}><BusFront className="recent-journey-bus" size={20}/><span className="recent-journey-copy"><strong>{trip.from} to {trip.to}</strong>{trip.createdAt && <small>{new Date(trip.createdAt).toLocaleString('en-PK', { dateStyle: 'short', timeStyle: 'short' })}</small>}</span>{trip.fare != null && <strong className="recent-journey-fare">Rs. {trip.fare}</strong>}</button>)}</section>}
      {savedTrips.length > 0 && <section className="quick-list"><SectionHeading title="Saved journeys"/>{savedTrips.map((trip,index)=><button key={`${trip.fromId}-${trip.toId}-${index}`} onClick={()=>onRestore(trip)}><BookmarkCheck size={16}/><span>{trip.from} <ArrowRight size={14}/> {trip.to}</span><ArrowRight size={16}/></button>)}</section>}
      {savedPlaces.length > 0 && <section className="quick-list"><SectionHeading title="Saved places"/>{savedPlaces.map(place=><button key={place.id} onClick={()=>onUsePlace(place)}><MapPin size={16}/><span>{place.display_name}{place.category&&<small>{place.category}</small>}</span><ArrowRight size={16}/></button>)}</section>}
    </div></section><TransitMap data={data} selectedJourney={showWalkOnly && walkFallback ? null : selectedJourney ?? journeyOptions[0]?.journey} origin={origin} destination={destination} originPoint={originPoint} destinationPoint={destinationPoint} walkOnly={showWalkOnly && Boolean(walkFallback)} walkOnlyRoute={walkFallback} pickMode={mapPickMode} onMapPick={onMapPick} onMapPickMode={onMapPickMode}/></div>
  </main>;
}

function PlaceField({ label, value, places, onChange, onSelect, onSavePlace, placeholder }: { label:string; value:string; places:SearchPlace[]; onChange:(value:string)=>void; onSelect:(place:SearchPlace)=>void; onSavePlace:(place:SearchPlace)=>void; placeholder:string }) {
  const [open,setOpen]=useState(false); const matches=rankSearchPlaces(places,value);
  return <label className="journey-field"><MapPin size={18}/><span><small>{label}</small><input value={value} placeholder={placeholder} role="combobox" aria-expanded={open&&matches.length>0} aria-autocomplete="list" onChange={event=>{onChange(event.target.value);setOpen(true);}} onFocus={()=>setOpen(true)} onBlur={()=>window.setTimeout(()=>setOpen(false),140)}/>{open&&matches.length>0&&<span className="suggestions" role="listbox">{matches.map(place=><span className="suggestion-row" key={place.id}><button type="button" role="option" onMouseDown={event=>event.preventDefault()} onClick={()=>{onSelect(place);setOpen(false);}}><MapPin size={14}/><span><strong>{place.display_name}</strong>{place.category&&<small>{place.category}</small>}</span></button><button type="button" className="save-place-button" aria-label={`Save ${place.display_name}`} title={`Save ${place.display_name}`} onMouseDown={event=>event.preventDefault()} onClick={event=>{event.preventDefault();event.stopPropagation();onSavePlace(place);}}><Bookmark size={14}/></button></span>)}</span>}</span></label>;
}

function RoutesPage({ data, query, onQuery, family, onFamily, onRoute, onStation }: { data:Data; query:string; onQuery:(value:string)=>void; family:string; onFamily:(value:string)=>void; onRoute:(route:Route)=>void; onStation:(place:SearchPlace)=>void }) {
  const places=query.trim()?rankSearchPlaces(data.places,query,8):[];
  const servingRouteIds=new Set(places.flatMap(place=>place.route_ids));
  const familyMatches=(route:Route)=>family==='all'||routeFamily(route)===family||(family==='rawalpindi'&&routeFamily(route).startsWith('rawalpindi-'));
  const queryMatches=(route:Route)=>!query.trim()||`${route.code} ${route.name} ${route.operator||''} ${route.network||''}`.toLowerCase().includes(query.toLowerCase())||servingRouteIds.has(route.id);
  const active=data.routes.filter(route=>isPublicRoute(route)&&familyMatches(route)&&queryMatches(route)).sort((a,b)=>a.code.localeCompare(b.code,undefined,{numeric:true,sensitivity:'base'}));
  const groups=[{id:'metrobus',title:'Metrobus'},{id:'islamabad',title:'Islamabad / CDA'},{id:'rawalpindi-electric',title:'Rawalpindi Electric Bus'}].map(group=>({...group,routes:active.filter(route=>routeFamily(route)===group.id)})).filter(group=>group.routes.length>0);
  const filters=[['all','All'],['metrobus','Metrobus'],['islamabad','Islamabad'],['rawalpindi','Rawalpindi']];
  const routeCards=(routes:Route[])=> <div className="route-directory">{routes.map(route=><button key={route.id} className="route-card" onClick={()=>onRoute(route)}><RouteBadge route={route}/><span className="route-copy"><strong>{route.name}</strong><span>{route.network||'Network unavailable'} · {labelStatus(route.status)}</span></span><span className="route-directory-fare">{route.fare?.type==='flat'&&route.fare.flat!==undefined?`PKR ${route.fare.flat}`:'Fare unavailable'}</span><ArrowRight size={17}/></button>)}</div>;
  return <main className="passenger-main directory-page"><header className="directory-heading"><h1>Routes</h1><p>{active.length} public routes across Metrobus, Islamabad / CDA, and Rawalpindi Electric Bus.</p></header><label className="route-search"><Search size={17}/><input value={query} onChange={event=>onQuery(event.target.value)} placeholder="Search routes, stations or operators"/></label><div className="directory-filters" aria-label="Filter route families">{filters.map(([value,label])=><button className={family===value?'selected':''} key={value} onClick={()=>onFamily(value)}>{label}</button>)}</div>{groups.length?groups.map(group=><section className="route-family-group" key={group.id}><SectionHeading title={group.title} detail={`${group.routes.length} routes`}/>{routeCards(group.routes)}</section>):<EmptyState>No current route matches this search.</EmptyState>}{places.length>0&&<section className="directory-stations"><SectionHeading title="Stations and stops"/><div className="route-directory">{places.map(place=><button key={place.id} className="route-card place-line" onClick={()=>onStation(place)}><MapPin size={17}/><span className="route-copy"><strong>{place.display_name}</strong><span>{place.category||`${place.underlying_stop_ids.length} boarding point${place.underlying_stop_ids.length===1?'':'s'}`}</span></span><ArrowRight size={17}/></button>)}</div></section>}</main>;
}

function MapPage() { const mapUrl='https://www.cda.gov.pk/public/Assets/pdf/Transit-Map-Islamabad-V-08.pdf'; return <main className="passenger-main content-page maps-page"><header className="directory-heading"><h1>Map</h1><p>Official CDA Islamabad transit map · V-08</p></header><section className="cda-map-card" aria-label="CDA Islamabad transit map"><div className="cda-map-toolbar"><span>Capital Development Authority</span><a href={mapUrl} target="_blank" rel="noreferrer">Open full map <ExternalLink size={15}/></a></div><iframe className="cda-map-frame" title="CDA Transit Map of Islamabad, version V-08" src={`${mapUrl}#toolbar=0&navpanes=0&scrollbar=0&zoom=page-fit`} loading="lazy"/></section><p className="cda-map-note">This official map covers Islamabad. Route labels are English; some neighborhood names in the map artwork are Urdu. Rahnuma route details and journey planning remain available in the other tabs.</p></main>; }

function AssistantPage({ messages, routes, question, setQuestion, asking, error, ready, onAsk, onRoute, endRef }: { messages:Message[]; routes:Route[]; question:string; setQuestion:(value:string)=>void; asking:boolean; error:string; ready:boolean|null; onAsk:(value?:string)=>Promise<void>; onRoute:(route:Route)=>void; endRef:Ref<HTMLDivElement> }) {
  return <main className="passenger-main assistant-page"><header className="directory-heading"><h1>Ask Rahnuma</h1><p>Web answers have sources; transit guidance is checked against the Rahnuma route dataset. {ready===false?'AI service needs setup.':''}</p></header><section className="assistant-panel"><div className="assistant-messages">{messages.map(message=><article key={message.id} className={`assistant-message ${message.role}`}><p><AssistantText text={message.text} routes={routes} onRoute={onRoute}/></p>{message.sources?.length? <div className="source-list"><strong>Sources</strong>{message.sources.map(source=><a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.title}<ExternalLink size={13}/></a>)}</div>:null}</article>)}{asking&&<p className="journey-note">Checking available sources…</p>}<div ref={endRef}/></div>{error&&<p className="ai-error" role="status">{error}</p>}<form className="assistant-composer" onSubmit={event=>{event.preventDefault();void onAsk(question);}}><textarea value={question} onChange={event=>setQuestion(event.target.value)} maxLength={1200} rows={3} placeholder="Ask about a place, journey or local destination"/><button className="primary-action" disabled={!question.trim()||asking}>Send <Send size={16}/></button></form></section></main>;
}

function AssistantText({text,routes,onRoute}:{text:string;routes:Route[];onRoute:(route:Route)=>void}) {
  const routeCodes=routes.filter(route=>route.code.length>1).sort((a,b)=>b.code.length-a.code.length);
  if(!routeCodes.length)return text;
  const expression=new RegExp(`(^|[^A-Z0-9-])(${routeCodes.map(route=>route.code.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')})(?=$|[^A-Z0-9-])`,'gi');
  const references=new Map(routeCodes.map(route=>[route.code.toLowerCase(),route]));
  const parts:ReactNode[]=[];let cursor=0;
  for(const match of text.matchAll(expression)){
    const index=match.index??0;parts.push(text.slice(cursor,index)+match[1]);
    const route=references.get(match[2].toLowerCase());
    if(route)parts.push(<button className="assistant-route-reference" key={`${index}-${route.id}`} onClick={()=>onRoute(route)}><RouteBadge route={route}/></button>);
    else parts.push(match[2]);
    cursor=index+match[0].length;
  }
  parts.push(text.slice(cursor));return parts;
}

function journeyLegStops(leg: Journey['legs'][number]) {
  const from = leg.pattern.stops[leg.from];
  const to = leg.pattern.stops[leg.to];
  return `${from.name} → ${to.name}`;
}

function JourneyCard({ journey, label, onClick }: { journey:Journey; label:string; onClick:()=>void }) {
  const fareKnown=journey.legs.every(leg=>leg.route.fare?.type==='flat'&&Number.isFinite(leg.route.fare.flat));
  const fare=fareKnown?journey.legs.reduce((sum,leg)=>sum+(leg.route.fare?.flat||0),0):null;
  return <button className="journey-option" onClick={onClick}><span className="journey-card-top"><strong><RouteBadge route={journey.legs[0].route}/>{label}</strong></span><span className="journey-range">{journey.originName} <ArrowRight size={14}/> {journey.destinationName}</span><span className="journey-take codes-only">{journey.legs.map((leg,index)=><span key={`${leg.route.id}-${index}`}><RouteBadge route={leg.route}/><b>{journeyLegStops(leg)}</b></span>)}</span><span className="journey-facts"><span><BusFront size={15}/>{journey.legs.reduce((sum,leg)=>sum+leg.to-leg.from,0)} stops</span><span><MapPin size={15}/>{journey.legs.length===1?'No transfers':`${journey.legs.length-1} transfer`}</span><span>{fare!==null?`PKR ${fare}`:'Fare unavailable'}</span>{journey.walkingStart&&<span>Walk {formatMeters(journey.walkingStart.distanceMeters)} to board</span>}{journey.walkingTransfers?.map((transfer,index)=><span key={`walk-transfer-${index}`}>Walk {formatMeters(transfer.route?.distanceMeters||transfer.distanceMeters)} between buses</span>)}{journey.walkingEnd&&<span>Walk {formatMeters(journey.walkingEnd.distanceMeters)} at end</span>}</span></button>;
}
function JourneyDialog({ journey, onClose }: { journey:Journey; onClose:()=>void }) { return <div className="dialog-backdrop" onClick={onClose}><section className="stop-dialog journey-dialog" onClick={event=>event.stopPropagation()}><button className="dialog-close" onClick={onClose} aria-label="Close journey details"><X size={18}/></button><header className="journey-detail-top"><h1>{journey.originName} → {journey.destinationName}</h1></header><p className="journey-note">Departure and transfer times are not available in this source.</p>{journey.walkingStart&&<section className="journey-leg-detail"><p>Walk {formatMeters(journey.walkingStart.distanceMeters)} to the boarding stop · {formatDuration(journey.walkingStart.durationSeconds)}</p><WalkingSteps route={journey.walkingStart}/></section>}{journey.legs.map((leg,index)=>{const transfer=journey.walkingTransfers?.find(item=>item.afterLeg===index);return <Fragment key={`${leg.pattern.id}-${index}`}><section className="journey-leg-detail"><p><RouteBadge route={leg.route}/> {journeyLegStops(leg)}</p><ol>{leg.pattern.stops.slice(leg.from,leg.to+1).map((stop,stopIndex,list)=><li key={`${stop.id}-${stopIndex}`} className={stopIndex===0||stopIndex===list.length-1?'is-strong':''}>{stop.name}</li>)}</ol>{index>0&&!journey.walkingTransfers?.some(item=>item.afterLeg===index-1)&&<p className="journey-note">Transfer at {leg.pattern.stops[leg.from]?.name||'stop'}</p>}</section>{transfer&&<section className="journey-leg-detail"><p>Walk {formatMeters(transfer.route?.distanceMeters||transfer.distanceMeters)} to the next bus · {transfer.route?formatDuration(transfer.route.durationSeconds):''}</p><p className="journey-note">Wait at the stop for the next service. Departure times aren’t available in this source.</p>{transfer.route&&<WalkingSteps route={transfer.route}/>}</section>}</Fragment>;})}{journey.walkingEnd&&<section className="journey-leg-detail"><p>Walk {formatMeters(journey.walkingEnd.distanceMeters)} from the last stop · {formatDuration(journey.walkingEnd.durationSeconds)}</p><WalkingSteps route={journey.walkingEnd}/></section>}</section></div>; }

function WalkingSteps({ route }: { route:WalkingRoute }) { return route.steps.length>0?<details className="walking-steps"><summary>Turn-by-turn directions · {route.steps.length} steps</summary><ol>{route.steps.map((step,index)=><li key={`${index}-${step.instruction}`}><span>{step.instruction}</span><small>{step.distanceMeters>0?formatMeters(step.distanceMeters):''}</small></li>)}</ol></details>:null; }

function TransitMap({ data, selectedRouteId=null, selectedJourney=null, origin=null, destination=null, selectedStopIds=[], originPoint=null, destinationPoint=null, walkOnly=false, walkOnlyRoute=null, pickMode=null, onMapPick, onMapPickMode }: { data:Data; selectedRouteId?:string|null; selectedJourney?:Journey|null; origin?:SearchPlace|null; destination?:SearchPlace|null; selectedStopIds?:string[]; originPoint?:MapPoint|null; destinationPoint?:MapPoint|null; walkOnly?:boolean; walkOnlyRoute?:WalkingRoute|null; pickMode?:MapPickMode|null; onMapPick?:(point:MapPoint,mode:MapPickMode)=>void; onMapPickMode?:(mode:MapPickMode|null)=>void }) {
  const [map,setMap]=useState<ReactNode>(null);
  useEffect(()=>{
    let active=true;
    import('./TransitMapView').then(({default:View})=>{
      if(active)setMap(<View data={data} selectedRouteId={selectedRouteId} selectedJourney={selectedJourney} origin={origin} destination={destination} selectedStopIds={selectedStopIds} originPoint={originPoint} destinationPoint={destinationPoint} walkOnly={walkOnly} walkOnlyRoute={walkOnlyRoute} pickMode={pickMode} onMapPick={onMapPick} onMapPickMode={onMapPickMode}/>);
    }).catch(()=>{
      if(active)setMap(<div className="map-loading" role="status">The map couldn’t load. Reload the page to try again.</div>);
    });
    return()=>{active=false;};
  },[data,selectedRouteId,selectedJourney,origin,destination,selectedStopIds,originPoint,destinationPoint,walkOnly,walkOnlyRoute,pickMode,onMapPick,onMapPickMode]);
  return <div className="map-canvas">{map||<div className="map-loading">Loading map…</div>}</div>;
}
function distanceMeters(a:MapPoint,b:MapPoint){const radians=(value:number)=>value*Math.PI/180;const dLat=radians(b[0]-a[0]),dLon=radians(b[1]-a[1]);const h=Math.sin(dLat/2)**2+Math.cos(radians(a[0]))*Math.cos(radians(b[0]))*Math.sin(dLon/2)**2;return Math.round(6371000*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h)));}
function pickJourneyOptions(journeys: Journey[]) {
  const ranked = journeys.map(journey => {
    const walks = [journey.walkingStart, journey.walkingEnd, ...(journey.walkingTransfers ?? []).map(transfer => transfer.route)];
    const walking = walks.reduce((total, walk) => total + (walk?.distanceMeters ?? 0), 0);
    let distance = walking;
    for (const leg of journey.legs) {
      for (let index = leg.from + 1; index <= leg.to; index++) {
        const from = leg.pattern.stops[index - 1];
        const to = leg.pattern.stops[index];
        if (from.latitude === null || from.longitude === null || to.latitude === null || to.longitude === null) {
          distance = Infinity;
          break;
        }
        distance += distanceMeters([from.latitude, from.longitude], [to.latitude, to.longitude]);
      }
    }
    return { journey, distance, walking, services: JSON.stringify(journey.legs.map(leg => leg.route.id)) };
  }).sort((a, b) => a.distance - b.distance || a.journey.legs.length - b.journey.legs.length || a.walking - b.walking);

  const distinct = ranked.filter((option, index) => ranked.findIndex(candidate => candidate.services === option.services) === index);
  const shortest = distinct[0];
  if (!shortest) return [];
  const simplest = [...distinct].sort((a, b) => a.journey.legs.length - b.journey.legs.length || a.walking - b.walking || a.distance - b.distance)[0];
  const shortestLabel = Number.isFinite(shortest.distance) ? 'Shortest estimated distance' : 'Recommended';
  const options = [{ journey: shortest.journey, label: shortest === simplest ? `${shortestLabel} · Fewest transfers` : shortestLabel }];
  if (simplest !== shortest) options.push({ journey: simplest.journey, label: 'Fewest transfers' });
  const alternative = distinct.find(option => option !== shortest && option !== simplest);
  if (alternative) options.push({ journey: alternative.journey, label: 'Alternative' });
  return options;
}
function formatMeters(meters:number){return meters>=1000?`${(meters/1000).toFixed(1)} km`:`${Math.round(meters)} m`;}
function externalTransitDirections(origin: SearchPlace, destination: SearchPlace) {
  const location = (place: SearchPlace) => placePoint(place)?.join(',') ?? `${place.display_name}, Islamabad–Rawalpindi, Pakistan`;
  const params = new URLSearchParams({ api: '1', origin: location(origin), destination: location(destination), travelmode: 'transit' });
  return `https://www.google.com/maps/dir/?${params}`;
}
function formatDuration(seconds:number){const minutes=Math.max(1,Math.round(seconds/60));return minutes<60?`${minutes} min`:`${Math.floor(minutes/60)} hr ${minutes%60} min`;}
function placePoint(place?:Pick<SearchPlace, 'latitude' | 'longitude'>|null):MapPoint|null{return place?.latitude!==null&&place?.latitude!==undefined&&place.longitude!==null&&place.longitude!==undefined?[place.latitude,place.longitude]:null;}
function labelStatus(status:string){return status==='operational'?'In service':status==='unverified'?'Needs confirmation':status==='planned'?'Planned':status==='suspended'?'Suspended':'Historical';}
function readLocal<T>(key:string):T[]{try{const value=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(value)?value:[];}catch{return[];}}
function writeLocal(key:string,value:unknown){try{localStorage.setItem(key,JSON.stringify(value));}catch{/* private mode can disable persistence */}}
function readTheme(): 'light'|'dark'{try{return localStorage.getItem('rahnuma:theme')==='dark'?'dark':'light';}catch{return'light';}}
