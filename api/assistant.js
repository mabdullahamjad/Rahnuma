import { readFile } from 'node:fs/promises';
import { isPublicRoute } from '../src/routeColors.mjs';

const DATA_URL = new URL('../public/data/transit.json', import.meta.url);
const MAX_MESSAGE_LENGTH = 1200;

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
    const stopById = new Map(transit.stops.map((stop) => [stop.id, stop]));
    const scheduleByRoute = new Map(transit.schedules.map((schedule) => [schedule.route_id, schedule]));
    const networkContext = transit.routes.filter(isPublicRoute).map((route) => ({
      route: `${route.code} — ${route.name} (${route.network})`,
      operator: route.operator,
      status: route.status,
      directions: transit.patterns.filter((pattern) => pattern.route_id === route.id).map((pattern) => ({
        direction: pattern.direction,
        ordered_stops: pattern.stop_ids.map((id) => stopById.get(id)?.name).filter(Boolean),
      })),
      fare: route.fare || null,
      schedule: scheduleByRoute.get(route.id) || null,
    }));

    const response = await fetch('https://api.groq.com/openai/v1/responses', {
      method: 'POST',
      signal: AbortSignal.timeout(25_000),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model || process.env.RAHNUMA_AI_MODEL || 'openai/gpt-oss-20b',
        reasoning: { effort: 'low' },
        tools: [{ type: 'browser_search' }],
        tool_choice: 'required',
        input: [
          { role: 'developer', content: `You are Rahnuma, a practical local travel guide for Islamabad and Rawalpindi. Use live web search for current places, opening information, events, and other changing facts. For public transport, only state routes, ordered stops, fares, and schedules that appear in the Pakistan Bus Routes dataset below. Use only operational or unverified routes. Never invent a transfer, travel time, fare, stop, or service status. The dataset may be incomplete; be transparent when it cannot support a safe direction. Keep answers concise and useful, and cite web-sourced claims with inline source markers. Separate a general place suggestion from a confirmed transit itinerary. Routes outside operational or unverified status are not included below.\n\nTransit dataset:\n${JSON.stringify(networkContext).slice(0, 55_000)}` },
          { role: 'user', content: question },
        ],
        max_output_tokens: 900,
      }),
    });

    const result = await response.json();
    if (!response.ok) {
      const message = response.status === 401 ? 'The AI API key was rejected. Check the server environment configuration.' : 'The live answer service is temporarily unavailable. Please try again.';
      res.statusCode = response.status === 401 ? 503 : 502;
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
