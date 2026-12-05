import test from 'node:test';
import assert from 'node:assert/strict';
import { openFixtureServer } from './server.mjs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';

const dsn=process.env.NEUTRAL_LAB_DATABASE_URL;
const key=()=> 'test-'+randomUUID();
const record=(l,k,item='notebook')=>fetch(l.url+'/demo-record',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:k,item})});
function element(){return {textContent:'',disabled:false,children:[],append(x){this.children.push(x)},replaceChildren(){this.children=[]}};}
test('neutral HTTP + PostgreSQL + actual UI script',async t=>{
  const l=await openFixtureServer(dsn);
  try{
    await t.test('rejects production-like database address',async()=>{await assert.rejects(openFixtureServer('postgresql://lab:fixture@invalid.example/lab'),/Only local/);});
    await t.test('loads two stationery rows from PostgreSQL',async()=>{
      const res=await fetch(l.url+'/fixture-catalog');assert.equal(res.status,200);
      assert.deepEqual(await res.json(),[{id:'notebook',name:'Блокнот'},{id:'pencil',name:'Карандаш'}]);
    });
    await t.test('three simultaneous HTTP requests persist one record',async()=>{
      const start=await l.count(),k=key();
      const replies=await Promise.all([record(l,k),record(l,k),record(l,k)]);
      assert.ok(replies.every(r=>r.status===200));const ids=await Promise.all(replies.map(async r=>(await r.json()).id));
      assert.equal(new Set(ids).size,1);assert.equal(await l.count(),start+1);
      assert.equal((await record(l,k,'pencil')).status,409);assert.equal(await l.count(),start+1);
    });
    await t.test('actual UI retains catalog after simulated HTTP errors and recovers',async()=>{
      const html=await(await fetch(l.url+'/')).text();
      const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
      const els=Object.fromEntries(['status','catalog','reload','record','result'].map(id=>[id,element()]));
      l.failReads(1);const reads=l.reads();
      await runInNewContext(script,{document:{querySelector:s=>els[s.slice(1)],createElement:element},fetch:(u,o)=>fetch(l.url+u,o),crypto:{randomUUID},AbortSignal});
      assert.equal(l.reads(),reads+2);assert.equal(els.catalog.children.length,2);
      l.failReads(3);await els.reload.onclick();assert.match(els.status.textContent,/Не удалось/);assert.equal(els.catalog.children.length,2);
      await els.reload.onclick();assert.equal(els.status.textContent,'Каталог загружен');
      const start=await l.count();
      els.catalog.children[0].children[0].onclick();l.dropNext();
      await els.record.onclick();assert.match(els.result.textContent,/Ответ не получен/);assert.equal(await l.count(),start+1);
      await els.record.onclick();assert.match(els.result.textContent,/Тестовая запись №/);assert.equal(await l.count(),start+1);
    });
    await t.test('unknown fixture rejected and independent requests retained',async()=>{
      const start=await l.count();assert.equal((await record(l,key(),'invalid')).status,400);
      assert.equal((await record(l,key(),'pencil')).status,200);
      assert.equal(await l.count(),start+1);
    });
  }finally{await l.close();}
});
