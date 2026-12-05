import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
const script = readFileSync(new URL('./index.html', import.meta.url), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const rows = [{id:'notebook',name:'Блокнот'},{id:'pencil',name:'Карандаш'}];
const ok = data => ({ok:true,json:async()=>data});
function element() { return {textContent:'',disabled:false,children:[],append(x){this.children.push(x)},replaceChildren(){this.children=[]}}; }
async function setup(fetch) {
  const elements=Object.fromEntries(['status','catalog','reload','record','result'].map(id=>[id,element()]));
  await runInNewContext(script,{document:{querySelector:s=>elements[s.slice(1)],createElement:element},fetch,crypto:{randomUUID},AbortSignal});
  return elements;
}
test('temporary read failure recovers, persistent failure keeps last data', async()=>{
  let calls=0, fail=1;
  const el=await setup(async()=>{calls++;return fail-- > 0 ? {ok:false,status:503} : ok(rows)});
  assert.equal(calls,2); assert.equal(el.catalog.children.length,2);
  fail=3; await el.reload.onclick(); assert.equal(calls,5); assert.match(el.status.textContent,/Не удалось/); assert.equal(el.catalog.children.length,2);
  await el.reload.onclick(); assert.equal(el.status.textContent,'Каталог загружен');
});
test('simultaneous click handlers only issue one demo request', async()=>{
  let posts=0, resolve;
  const el=await setup(async (url)=>url==='/fixture-catalog'?ok(rows):(posts++,new Promise(r=>resolve=r)));
  el.catalog.children[0].children[0].onclick();
  const first=el.record.onclick(); await el.record.onclick(); await el.record.onclick(); assert.equal(posts,1); assert.equal(el.record.disabled,true);
  resolve(ok({id:1})); await first; assert.equal(el.result.textContent,'Тестовая запись №1');
});
test('a lost demo response retains the same key on retry', async()=>{
  const bodies=[];
  const el=await setup(async (url,opts)=>{if(url==='/fixture-catalog')return ok(rows); bodies.push(JSON.parse(opts.body)); if(bodies.length===1)throw Error('lost response'); return ok({id:1});});
  el.catalog.children[1].children[0].onclick(); await el.record.onclick(); assert.match(el.result.textContent,/Ответ не получен/); await el.record.onclick(); assert.deepEqual(bodies[0],bodies[1]); assert.equal(el.result.textContent,'Тестовая запись №1');
});
