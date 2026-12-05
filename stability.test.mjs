import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

// Standalone lab: fixed stationery fixtures, no production endpoints or credentials.
const fixtures = Object.freeze([{ id: 'notebook', name: 'Блокнот' }, { id: 'pencil', name: 'Карандаш' }]);
function openLab(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, actor TEXT NOT NULL, request_key TEXT NOT NULL, item TEXT NOT NULL, UNIQUE(actor, request_key))');
  return {
    record(actor, key, item) {
      if (!fixtures.some(p => p.id === item)) throw new Error('Unknown fixture');
      db.prepare('INSERT INTO requests (actor, request_key, item) VALUES (?, ?, ?) ON CONFLICT(actor, request_key) DO NOTHING').run(actor, key, item);
      const row = db.prepare('SELECT id, item FROM requests WHERE actor = ? AND request_key = ?').get(actor, key);
      if (row.item !== item) throw new Error('Request key conflict');
      return row.id;
    },
    count: () => db.prepare('SELECT count(*) AS n FROM requests').get().n,
    close: () => db.close(),
  };
}
async function readFixtureCatalog(read, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await read(AbortSignal.timeout(100));
      if (!response.ok) {
        const error = new Error('HTTP ' + response.status);
        error.retryable = response.status === 503 || response.status === 502 || response.status === 504;
        throw error;
      }
      const data = await response.json();
      if (!Array.isArray(data) || data.some(p => !fixtures.some(f => f.id === p?.id && f.name === p.name))) {
        const error = new Error('Invalid fixture catalog');
        error.retryable = false;
        throw error;
      }
      return data;
    } catch (error) {
      if (error.retryable === false || i === attempts - 1) throw error;
    }
  }
}
const ok = () => ({ ok: true, json: async () => fixtures });
test('three repetitions produce one record and the same ID', () => {
  const lab = openLab();
  try { const ids = Array.from({ length: 3 }, () => lab.record('A', 'key-1', 'notebook')); assert.equal(new Set(ids).size, 1); assert.equal(lab.count(), 1); } finally { lab.close(); }
});
test('distinct requests are not suppressed', () => {
  const lab = openLab();
  try { assert.notEqual(lab.record('A', 'key-1', 'pencil'), lab.record('A', 'key-2', 'pencil')); assert.equal(lab.count(), 2); } finally { lab.close(); }
});
test('a reused key with changed payload is rejected', () => {
  const lab = openLab();
  try { lab.record('A', 'key-1', 'pencil'); assert.throws(() => lab.record('A', 'key-1', 'notebook'), /conflict/); assert.equal(lab.count(), 1); } finally { lab.close(); }
});
test('different actors have independent keys', () => {
  const lab = openLab();
  try { assert.notEqual(lab.record('A', 'key-1', 'pencil'), lab.record('B', 'key-1', 'pencil')); assert.equal(lab.count(), 2); } finally { lab.close(); }
});
test('catalog recovers after temporary HTTP failure', async () => {
  let calls = 0;
  assert.deepEqual(await readFixtureCatalog(async () => ++calls === 1 ? { ok: false, status: 503 } : ok()), fixtures);
  assert.equal(calls, 2);
});
test('catalog recovers after network rejection', async () => {
  let calls = 0;
  assert.deepEqual(await readFixtureCatalog(async () => { if (++calls === 1) throw new TypeError('network'); return ok(); }), fixtures);
  assert.equal(calls, 2);
});
test('permanent outage stops after three attempts', async () => {
  let calls = 0;
  await assert.rejects(readFixtureCatalog(async () => { calls++; return { ok: false, status: 503 }; }), /503/);
  assert.equal(calls, 3);
});
test('authorization failure is not retried', async () => {
  let calls = 0;
  await assert.rejects(readFixtureCatalog(async () => { calls++; return { ok: false, status: 403 }; }), /403/);
  assert.equal(calls, 1);
});
test('malformed catalog is rejected', async () => {
  await assert.rejects(readFixtureCatalog(async () => ({ ok: true, json: async () => ({ unexpected: true }) })), /Invalid fixture/);
});
