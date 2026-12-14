import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const LISTING_URL = 'https://pakbus.app/gtfs/feeds.json';
const TRUSTED_HOST = 'pakbus.app';
const REQUIRED_GTFS_FILES = ['routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt'];

export async function fetchPakBusSources() {
  const listing = await fetchJson(LISTING_URL, 'PakBus feed listing');
  const catalogueInfo = listing.catalogue;
  const feed = listing.feeds?.find(item => item.source === 'pakbus' && item.status === 'available');
  if (!catalogueInfo || catalogueInfo.status !== 'available' || !feed) {
    throw new Error('PakBus feed listing does not advertise an available catalogue and GTFS feed.');
  }
  const catalogueBytes = await fetchBytes(trustedUrl(catalogueInfo.downloadUrl, 'catalogue URL'), 'PakBus route catalogue');
  verifyChecksum(catalogueBytes, catalogueInfo.sha256, 'route catalogue');
  const catalogue = parseJson(catalogueBytes, 'PakBus route catalogue');
  if (!Array.isArray(catalogue.routes)) throw new Error('PakBus route catalogue is missing its routes array.');

  const archiveUrl = feed.archiveUrl || feed.downloadUrl;
  const zipBytes = await fetchBytes(trustedUrl(archiveUrl, 'GTFS archive URL'), 'PakBus GTFS archive');
  verifyChecksum(zipBytes, feed.sha256, 'GTFS archive');
  const files = unzip(zipBytes);
  const gtfs = Object.fromEntries(REQUIRED_GTFS_FILES.map(name => {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`PakBus GTFS archive is missing required file ${name}.`);
    return [name.slice(0, -4), parseCsv(bytes.toString('utf8'), name)];
  }));
  for (const optional of ['shapes', 'calendar', 'calendar_dates', 'fare_attributes', 'fare_rules']) {
    const bytes = files.get(`${optional}.txt`);
    if (bytes) gtfs[optional] = parseCsv(bytes.toString('utf8'), `${optional}.txt`);
  }
  for (const [label, expected, actual] of [
    ['catalogue routes', catalogueInfo.routes, catalogue.routes.length],
    ['GTFS routes', feed.routes, gtfs.routes.length],
    ['GTFS stops', feed.stops, gtfs.stops.length],
    ['GTFS trips', feed.trips, gtfs.trips.length],
  ]) if (Number.isFinite(expected) && expected !== actual) {
    throw new Error(`PakBus ${label} count mismatch: listing advertises ${expected}, archive contains ${actual}.`);
  }
  return { listing, feed, catalogueInfo, catalogue, gtfs, checksums: { catalogue: catalogueInfo.sha256, gtfs: feed.sha256 } };
}

async function fetchJson(url, label) { return parseJson(await fetchBytes(trustedUrl(url, `${label} URL`), label), label); }
function trustedUrl(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`PakBus listing has an invalid ${label}.`); }
  if (url.protocol !== 'https:' || url.hostname !== TRUSTED_HOST) throw new Error(`PakBus ${label} must use HTTPS on ${TRUSTED_HOST}.`);
  return url;
}
async function fetchBytes(url, label) {
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(120_000) }); }
  catch (error) { throw new Error(`Could not fetch ${label}: ${error.message}`, { cause: error }); }
  if (!response.ok) throw new Error(`Could not fetch ${label}: HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}
function parseJson(bytes, label) {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch (error) { throw new Error(`Could not parse ${label} JSON: ${error.message}`, { cause: error }); }
}
function verifyChecksum(bytes, expected, label) {
  if (!/^[a-f\d]{64}$/i.test(expected || '')) throw new Error(`PakBus listing has no valid SHA-256 for the ${label}.`);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual.toLowerCase() !== expected.toLowerCase()) throw new Error(`${label} SHA-256 mismatch: expected ${expected}, got ${actual}.`);
}

function unzip(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('PakBus GTFS download is not a valid ZIP archive (end record missing).');
  const count = bytes.readUInt16LE(end + 10), centralOffset = bytes.readUInt32LE(end + 16);
  const files = new Map();
  let cursor = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('PakBus GTFS ZIP has a malformed central directory.');
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10), compressedSize = bytes.readUInt32LE(cursor + 20);
    const nameLength = bytes.readUInt16LE(cursor + 28), extraLength = bytes.readUInt16LE(cursor + 30), commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const name = bytes.toString('utf8', cursor + 46, cursor + 46 + nameLength).replace(/^.*\//, '');
    cursor += 46 + nameLength + extraLength + commentLength;
    if (!name || name.endsWith('/')) continue;
    if (flags & 1) throw new Error(`PakBus GTFS ZIP entry ${name} is encrypted and cannot be imported.`);
    if (bytes.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`PakBus GTFS ZIP has a malformed entry for ${name}.`);
    const localNameLength = bytes.readUInt16LE(localOffset + 26), localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize);
    if (dataOffset + compressedSize > bytes.length) throw new Error(`PakBus GTFS ZIP entry ${name} is truncated.`);
    if (method === 0) files.set(name, Buffer.from(compressed));
    else if (method === 8) files.set(name, inflateRawSync(compressed));
    else throw new Error(`PakBus GTFS ZIP uses unsupported compression ${method} for ${name}.`);
  }
  return files;
}

export function parseCsv(text, filename = 'CSV') {
  text = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (quoted) throw new Error(`${filename} ends inside a quoted CSV field.`);
  if (field || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  const headers = rows.shift()?.map(header => header.trim());
  if (!headers?.length || new Set(headers).size !== headers.length) throw new Error(`${filename} has no valid unique header row.`);
  return rows.filter(values => values.some(value => value !== '')).map((values, index) => {
    if (values.length !== headers.length) throw new Error(`${filename} row ${index + 2} has ${values.length} columns; expected ${headers.length}.`);
    return Object.fromEntries(headers.map((header, position) => [header, values[position]]));
  });
}
