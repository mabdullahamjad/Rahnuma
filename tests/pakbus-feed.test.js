import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../scripts/pakbus-feed.mjs';

test('PakBus GTFS CSV parser supports quoted commas, quotes, and multiline fields', () => {
  assert.deepEqual(parseCsv('id,name,note\r\n1,"Station, North","says ""hello"""\r\n2,"Two\nLines",ok\r\n'), [
    { id: '1', name: 'Station, North', note: 'says "hello"' },
    { id: '2', name: 'Two\nLines', note: 'ok' },
  ]);
});

test('PakBus GTFS CSV parser fails on malformed rows and unterminated quotes', () => {
  assert.throws(() => parseCsv('id,name\n1'), /columns/);
  assert.throws(() => parseCsv('id,name\n1,"unfinished'), /quoted CSV field/);
});
