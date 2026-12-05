import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Local-only stationery test fixture; no real commerce or external connections.
const catalog = [{ id: 'notebook', name: 'Блокнот' }, { id: 'pencil', name: 'Карандаш' }];
async function lab(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS demo (id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, item TEXT NOT NULL)');
  let failures = 0, reads = 0, drop = false;
  const server = createServer(async (req, res) => {
    const send = (status, data) => { res.writeHead(status, {'content-type': 'application/json'}); res.end(JSON.stringify(data)); };
    if (req.method === 'GET' && req.url === '/fixture-catalog') {
      reads++;
      if (failures > 0) { failures--; return send(503, {error: 'temporary'}); }
      return send(200, catalog);
    }
    if (req.method !== 'POST' || req.url !== '/demo-record') return send(404, {});
    try {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 1024) return send(413, {}); }
      const {key, item} = JSON.parse(body);
      if (typeof key !== 'string' || !/^test-[a-z0-9-]{1,50}$/.test(key) || !catalog.some(p => p.id === item)) return send(400, {});
      db.prepare('INSERT INTO demo (key, item) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').run(key, item);
      const row = db.prepare('SELECT id, item FROM demo WHERE key = ?').get(key);
      if (row.item !== item) return send(409, {});
      if (drop) { drop = false; req.socket.destroy(); return; }
      send(200, {id: row.id});
    } catch { send(400, {}); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, count: () => db.prepare('SELECT count(*) AS n FROM demo').get().n,
    failReads(n) { failures = n; }, reads: () => reads, dropNext() { drop = true; },
    async close() { await new Promise(resolve => {server.close(resolve); server.closeAllConnections();}); db.close(); }
  };
}
const record = (l, key, item = 'notebook') => fetch(l.url + '/demo-record', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({key,item})});
async function readCatalog(l) {
  for (let i=0; i<3; i++) {
    const response = await fetch(l.url + '/fixture-catalog', {signal: AbortSignal.timeout(1000)});
    if (response.ok) return response.json();
    if (response.status !== 503 || i === 2) throw Error(`HTTP ${response.status}`);
  }
}
async function withLab(fn) { const l = await lab(); try { await fn(l); } finally { await l.close(); } }

test('three concurrent HTTP requests yield one record', () => withLab(async l => {
  const responses = await Promise.all([1,2,3].map(() => record(l,'test-repeat')));
  assert.ok(responses.every(r => r.status === 200));
  const ids = await Promise.all(responses.map(async r => (await r.json()).id));
  assert.equal(new Set(ids).size,1); assert.equal(l.count(),1);
}));
test('lost HTTP response after commit does not create another record', () => withLab(async l => {
  l.dropNext(); await assert.rejects(record(l,'test-disconnect')); assert.equal(l.count(),1);
  assert.equal((await record(l,'test-disconnect')).status,200); assert.equal(l.count(),1);
}));
test('same key with different stationery fixture is rejected', () => withLab(async l => {
  assert.equal((await record(l,'test-conflict')).status,200);
  assert.equal((await record(l,'test-conflict','pencil')).status,409); assert.equal(l.count(),1);
}));
test('record survives a restart of the local test server', async () => {
  const dir=mkdtempSync(join(tmpdir(),'stationery-lab-')); const path=join(dir,'fixture.sqlite');
  let l;
  try { l=await lab(path); const first=await (await record(l,'test-persist')).json(); await l.close(); l=null;
    l=await lab(path); const second=await (await record(l,'test-persist')).json(); assert.equal(first.id,second.id); assert.equal(l.count(),1);
  } finally { if(l) await l.close(); rmSync(dir,{recursive:true,force:true}); }
});
test('catalog recovers after an HTTP 503', () => withLab(async l => {
  l.failReads(1); assert.deepEqual(await readCatalog(l),catalog); assert.equal(l.reads(),2);
}));
test('catalog stops after three consecutive HTTP failures', () => withLab(async l => {
  l.failReads(3); await assert.rejects(readCatalog(l),/503/); assert.equal(l.reads(),3);
}));
test('unknown fixture cannot enter the database', () => withLab(async l => {
  assert.equal((await record(l,'test-unknown','unknown')).status,400); assert.equal(l.count(),0);
}));
