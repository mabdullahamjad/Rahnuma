import { readFile } from 'node:fs/promises';
import { isPublicRoute } from '../src/routeColors.mjs';
import { planJourneys } from '../src/places.js';

const DATA_URL = new URL('../public/data/transit.json', import.meta.url);
const MAX_MESSAGE_LENGTH = 1200;
const MAX_CONTEXT_LENGTH = 6500;

function matchTrip(text) {
  const cleaned = text.trim().replace(/[?.!]+$/, '');
  const destinationFirst = cleaned.match(/^(?:.*?\b(?:go|get|travel|commute)\s+to\s+)(.+?)\s+from\s+(.+)$/i);
  if (destinationFirst) return { origin: destinationFirst[2], destination: destinationFirst[1] };
  const originFirst = cleaned.match(/^.*?\bfrom\s+(.+?)\s+(?:to|→)\s+(.+)$/i)
    ?? (/^(?:i|please|tell|show|explain|what|how|which|does|can|is)\b/i.test(cleaned)
      ? null : cleaned.match(/^(.+?)\s+(?:to|→)\s+(.+)$/i));
  if (originFirst) return { origin: originFirst[1], destination: originFirst[2] };
  return null;
}

function normalizeStop(text) {
  return text.toLowerCase().replace(/,\s*(?:islamabad|rawalpindi)\s*$/i, '')
    .replace(/\bsixth\b/g, '6th').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function matchingPlaces(transit, name) {
  const key = normalizeStop(name);
  if (!key) return [];
  return transit.places.filter(place =>
    [place.display_name, place.display_name.split(' — ')[0], ...place.aliases]
      .some(label => normalizeStop(label) === key));
}

function verifiedTransitAnswer(transit, question, previousQuestions) {
  const lower = question.toLowerCase();
  const followUp = /^(?:can you (?:help|tell) me (?:with )?)?(?:which|what) (?:bus|metrobus|metro bus|route) (?:should|can|do) i take(?:[?.!]|\s)*$/i.test(question);
  const mentionsTravel = /\b(?:bus|metrobus|metro bus|transit|route|transfer|board|go|get|travel|commute|reach)\b/i.test(question);
  const explicitTrip = /\bfrom\s+.+\s+to\s+|\b(?:go|get|travel|commute)\s+to\s+.+\s+from\s+| → /i.test(question);
  const bareTrip = !/[?]/.test(question) && !/^(?:i|please|tell|show|explain|what|how|which|does|can|is)\b/i.test(question);
  const trip = followUp
    ? [...previousQuestions].reverse().map(matchTrip).find(Boolean)
    : explicitTrip || bareTrip ? matchTrip(question) : null;
  if (trip) {
    const starts = matchingPlaces(transit, trip.origin);
    const ends = matchingPlaces(transit, trip.destination);
    if (starts.length !== 1 || ends.length !== 1) {
      const unresolved = [starts.length !== 1 && trip.origin, ends.length !== 1 && trip.destination].filter(Boolean).join(' and ');
      return `I couldn’t identify a unique transit stop for ${unresolved}. What nearby stop should I use? You can also pick the exact locations on the Journey map.`;
    }
    const [origin] = starts;
    const [destination] = ends;
    const [journey] = planJourneys(transit, origin, destination);
    if (!journey) return `I couldn’t confirm a bus itinerary from ${origin.display_name} to ${destination.display_name} using the listed stops and interchanges. Journey can check additional mapped walking connections.`;
    const instructions = journey.legs.map((leg, index) => {
      const start = leg.pattern.stops[leg.from].name;
      const end = leg.pattern.stops[leg.to].name;
      return `${index + 1}. Take ${leg.route.code} from ${start} to ${end}.`;
    });
    return [`${origin.display_name} → ${destination.display_name}`, ...instructions, 'Check the Journey tab for maps and available service times.'].join('\n');
  }
  const serviceQuery = question.match(/\b(?:serves?|stops? at)\s+(.+?)[?.!]*$/i);
  if (serviceQuery && mentionsTravel) {
    const [place, ...otherMatches] = matchingPlaces(transit, serviceQuery[1].replace(/\s+in (?:islamabad|rawalpindi)$/i, ''));
    if (!place || otherMatches.length) return 'Which exact stop do you mean? Give me the stop name as it appears in Journey.';
    const codes = transit.routes.filter(route => isPublicRoute(route) && place.route_ids.includes(route.id)).map(route => route.code);
    return codes.length ? `${place.display_name} is served by ${codes.join(', ')} in the Rahnuma dataset.` : `I don’t have a public route listed for ${place.display_name}.`;
  }
  if (followUp || /\b(?:which|what)\b.*\b(?:bus|metrobus|metro bus|route)\b.*\b(?:take|use|reach)\b|\b(?:how (?:do|can) i (?:get|go|travel)|i want to (?:go|get)|directions to)\b/i.test(lower)) {
    return 'What are your starting stop and destination stop? If you only know a landmark, tell me the nearby stop or pick its location on the Journey map.';
  }
  return null;
}

function buildTransitContext(transit, question) {
  const normalize = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const query = ` ${normalize(question)} `;
  const mentions = (name) => {
    const normalized = normalize(name);
    return normalized.length >= 3 && query.includes(` ${normalized} `);
  };
  const routes = transit.routes.filter(isPublicRoute);
  const stopById = new Map(transit.stops.map(stop => [stop.id, stop.name]));
  const schedules = new Map(transit.schedules.map(schedule => [schedule.route_id, schedule]));
  const matchedRoutes = new Set(transit.places
    .filter(place => [place.display_name.split(' — ')[0], ...place.aliases].some(mentions))
    .flatMap(place => place.route_ids));
  const context = routes.map(route => {
    const directions = transit.patterns.filter(pattern => pattern.route_id === route.id).map(pattern => ({
      direction: pattern.direction,
      ordered_stops: pattern.stop_ids.map(id => stopById.get(id)).filter(Boolean),
    }));
    const matchedStops = new Set(directions.flatMap(direction => direction.ordered_stops.filter(mentions)));
    const schedule = schedules.get(route.id);
    return {
      score: Number(mentions(route.code) || mentions(route.name)) * 4 + matchedStops.size * 2 + Number(matchedRoutes.has(route.id)),
      detail: { code: route.code, name: route.name, directions, fare: route.fare, service_hours: schedule?.hours, headway_min: schedule?.headway_min },
    };
  }).sort((a, b) => b.score - a.score);
  const lines = ['Public route catalogue:', ...routes.map(route => `${route.code}: ${route.name}`), '', 'Relevant route details:'];
  let size = lines.join('\n').length;
  for (const item of context) {
    if (!item.score) break;
    const row = JSON.stringify(item.detail);
    if (size + row.length + 1 > MAX_CONTEXT_LENGTH) continue;
    lines.push(row);
    size += row.length + 1;
  }
  return lines.join('\n');
}

async function readRequestBody(req) {
  if (req.body !== undefined) {
    const serialized = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(serialized) > 12_000) throw new Error('Request too large');
    return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 12_000) throw new Error('Request too large');
  }
  return JSON.parse(raw || '{}');
}

export async function handleAssistant(req, res, config = {}) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const apiKey = config.apiKey || process.env.GROQ_API_KEY;
  if (req.method === 'GET') {
    res.statusCode = 200;
    res.end(JSON.stringify({ available: Boolean(apiKey) }));
    return;
  }
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Use POST to ask Rahnuma AI.' }));
    return;
  }

  let body;
  try {
    body = await readRequestBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'That message could not be read. Please try again.' }));
    return;
  }

  const question = typeof body?.message === 'string' ? body.message.trim().slice(0, MAX_MESSAGE_LENGTH) : '';
  const previousQuestions = Array.isArray(body?.previousQuestions)
    ? body.previousQuestions.slice(-2).filter(item => typeof item === 'string').map(item => item.trim().slice(0, 400)).filter(Boolean)
    : [];
  if (!question) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Write a question first.' }));
    return;
  }

  try {
    const transit = JSON.parse(await readFile(DATA_URL, 'utf8'));
    const transitAnswer = verifiedTransitAnswer(transit, question, previousQuestions);
    if (transitAnswer) {
      res.statusCode = 200;
      res.end(JSON.stringify({ text: transitAnswer, sources: [] }));
      return;
    }
    if (!apiKey) {
      res.statusCode = 503;
      res.end(JSON.stringify({ error: 'Live web answers are currently unavailable.' }));
      return;
    }
    const conversation = [...previousQuestions, question].join('\n');
    const networkContext = buildTransitContext(transit, conversation);
    const campusContext = /\bair\s+(?:university|uni)\b/i.test(conversation)
      ? '\nAir University has distinct Islamabad campuses in E-9 (main campus) and H-11. Use the sector the rider specified. If they have not identified the campus and the route depends on it, ask which one. Official campus listing: https://www.au.edu.pk/\n'
      : '';

    const response = await fetch('https://api.groq.com/openai/v1/responses', {
      method: 'POST',
      signal: AbortSignal.timeout(25_000),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model || process.env.RAHNUMA_AI_MODEL || 'openai/gpt-oss-20b',
        reasoning: { effort: 'low' },
        tools: [{ type: 'browser_search' }],
        tool_choice: 'auto',
        input: [
          { role: 'developer', content: `You are Rahnuma, a practical local travel guide for Islamabad and Rawalpindi. Preserve the rider's stated campus, sector, and destination in follow-up questions unless they change it. Use web search for place addresses and changing facts, and cite web-sourced claims. For questions about an individual bus line, use the Rahnuma details below. A catalogue entry alone does not verify that a route serves a stop. Journey planning is performed by Rahnuma's planner. Do not propose a bus itinerary in this response. If the rider asks for a trip, ask for the start and destination stops.\n\n${networkContext}` },
          ...(campusContext ? [{ role: 'developer', content: campusContext }] : []),
          ...previousQuestions.map(content => ({ role: 'user', content })),
          { role: 'user', content: question },
        ],
        max_output_tokens: 900,
      }),
    });

    const result = await response.json();
    if (!response.ok) {
      console.warn('Assistant upstream response', response.status);
      const message = response.status === 401
        ? 'The AI API key was rejected. Check the server environment configuration.'
        : response.status === 429
          ? 'The Assistant has reached its request limit. Please try again shortly.'
          : 'The live answer service is temporarily unavailable. Please try again.';
      res.statusCode = response.status === 401 ? 503 : response.status === 429 ? 429 : 502;
      res.end(JSON.stringify({ error: message }));
      return;
    }

    const content = (result.output || []).flatMap((item) => item.content || []).filter((part) => part.type === 'output_text');
    const text = content.map((part) => part.text).join('\n\n').trim();
    const sources = [...new Map(content.flatMap((part) => part.annotations || [])
      .filter((annotation) => annotation.type === 'url_citation' && /^https:\/\//.test(annotation.url || ''))
      .map((annotation) => [annotation.url, { title: annotation.title || new URL(annotation.url).hostname, url: annotation.url }])).values()];
    if (!text) throw new Error('Empty assistant answer');
    res.statusCode = 200;
    res.end(JSON.stringify({ text, sources }));
  } catch {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'I could not reach live information just now. Please try again shortly.' }));
  }
}

export default async function assistant(req, res) {
  await handleAssistant(req, res);
}
