import { readFile } from 'node:fs/promises';
import { isPublicRoute } from '../src/routeColors.mjs';

const DATA_URL = new URL('../public/data/transit.json', import.meta.url);
const MAX_MESSAGE_LENGTH = 1200;
const MAX_CONTEXT_LENGTH = 6500;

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
  if (!question) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Write a question first.' }));
    return;
  }

  if (!apiKey) {
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'The Assistant is currently unavailable.' }));
    return;
  }

  try {
    const transit = JSON.parse(await readFile(DATA_URL, 'utf8'));
    const networkContext = buildTransitContext(transit, question);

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
          { role: 'developer', content: `You are Rahnuma, a practical local travel guide for Islamabad and Rawalpindi. Use web search for changing facts such as opening hours and events. For transit, use the relevant Rahnuma route details below. A catalogue entry alone does not verify that a route serves a stop. If the available details cannot support an itinerary, say so and direct the rider to the Journey planner. Never invent transfers, travel times, fares, stops, or service status. Keep answers concise and cite web-sourced claims.\n\n${networkContext}` },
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
