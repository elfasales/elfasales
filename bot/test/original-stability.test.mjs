import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Script, runInNewContext } from "node:vm";
import pg from "pg";

const dsn=process.env.NEUTRAL_LAB_DATABASE_URL;
const url=new URL(dsn);
assert.equal(url.hostname,"127.0.0.1");
assert.equal(url.pathname,"/lab");
assert.equal(url.username,"lab");
const token="12345:synthetic-test-secret";
function sign(id) {
  const fields={auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:"Fixture"})};
  const secret=createHmac("sha256","WebAppData").update(token).digest();
  const hash=createHmac("sha256",secret).update(Object.keys(fields).sort().map(k=>k+"="+fields[k]).join("\n")).digest("hex");
  return new URLSearchParams({...fields,hash}).toString();
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const base="http://127.0.0.1:18765";
const ok=body=>({ok:true,status:200,json:async()=>body});

test("original application with isolated PostgreSQL and mocked Telegram",async t=>{
  const pool=new pg.Pool({connectionString:dsn});
  const dir=await mkdtemp(join(tmpdir(),"original-app-lab-"));
  const notify=join(dir,"notifications");
  let child;
  try {
    await pool.query("CREATE TABLE orders (id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id TEXT, user_name TEXT, city TEXT, items JSONB NOT NULL DEFAULT '[]', total INT NOT NULL DEFAULT 0)");
    await pool.query("INSERT INTO orders(id,user_id) VALUES('legacy-fixture','101')");
    child=spawn(process.execPath,["--import",fileURLToPath(new URL("./mock-telegram.mjs",import.meta.url)),fileURLToPath(new URL("../bot.js",import.meta.url))],{
      env:{PATH:process.env.PATH,BOT_ID:"12345",BOT_KEY:"synthetic-test-secret",PORT:"18765",DATABASE_URL:dsn,TEST_NOTIFY_FILE:notify},stdio:["ignore","pipe","pipe"]
    });
    let logs="";child.stdout.on("data",x=>logs+=x);child.stderr.on("data",x=>logs+=x);
    let response;
    for(let i=0;i<80;i++){try{response=await fetch(base+"/api/products",{signal:AbortSignal.timeout(1000)});if(response.ok)break;}catch{}await wait(100);}
    assert.ok(response?.ok,"server failed to start: "+logs);
    await pool.query("INSERT INTO products(id,city,name,mg,ml,description,qty,in_stock,photo,price,brand) VALUES('notebook','reutlingen','Notebook',0,0,'Fixture',50,true,'',5,'fixture')");
    const post=(id,body)=>fetch(base+"/api/orders",{method:"POST",headers:{"content-type":"application/json","x-telegram-init":sign(id)},body:JSON.stringify(body)});
    const payload={items:[{id:"notebook",qty:1}],payment:"cash",city:"reutlingen",requestKey:randomUUID()};
    let orderId;
    await t.test("migration retains existing order",async()=>{
      assert.equal((await pool.query("SELECT id FROM orders WHERE id='legacy-fixture'")).rows[0].id,"legacy-fixture");
    });
    await t.test("catalog serves synthetic item",async()=>{
      const rows=await(await fetch(base+"/api/products")).json();assert.equal(rows.length,1);assert.equal(rows[0].id,"notebook");
    });
    await t.test("three parallel authenticated HTTP submissions create one order",async()=>{
      const replies=await Promise.all([post(101,payload),post(101,payload),post(101,payload)]);
      assert.ok(replies.every(r=>r.status===200));const ids=await Promise.all(replies.map(async r=>(await r.json()).id));
      assert.equal(new Set(ids).size,1);orderId=ids[0];
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM orders WHERE request_key=$1",[payload.requestKey])).rows[0].n,1);
      assert.equal((await readFile(notify,"utf8")).trim().split("\n").length,1);
    });
    await t.test("replay after stock changes returns original ID, no notification",async()=>{
      await pool.query("UPDATE products SET qty=0 WHERE id='notebook'");
      const replay=await post(101,payload);assert.equal(replay.status,200);assert.equal((await replay.json()).id,orderId);
      assert.equal((await readFile(notify,"utf8")).trim().split("\n").length,1);
      await pool.query("UPDATE products SET qty=50 WHERE id='notebook'");
    });
    await t.test("conflict rejected, new key and distinct user remain independent",async()=>{
      assert.equal((await post(101,{...payload,items:[{id:"notebook",qty:2}]})).status,409);
      const next=await post(101,{...payload,requestKey:randomUUID()});assert.equal(next.status,200);assert.notEqual((await next.json()).id,orderId);
      const other=await post(102,payload);assert.equal(other.status,200);assert.notEqual((await other.json()).id,orderId);
    });
    await t.test("invalid and unauthenticated submissions rejected",async()=>{
      assert.equal((await post(101,{...payload,requestKey:randomUUID(),items:[{id:"notebook",qty:-1}]})).status,400);
      assert.equal((await fetch(base+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)})).status,403);
    });
    await t.test("original frontend functions handle retry and duplicate clicks",async()=>{
      const html=await readFile(new URL("../../index.html",import.meta.url),"utf8");
      const script=html.match(/<script>\s*(const API[\s\S]*?)<\/script>/)[1];new Script(script);
      const helpers=script.slice(script.indexOf("async function fetchTimed"),script.indexOf("function draw()"));
      const checkout=script.slice(script.indexOf("async function placeOrder()"),script.indexOf("async function sendMail()"));
      const calls=[];let failures=1,posts=0;
      const ctx={AbortController,setTimeout:(fn,ms)=>setTimeout(fn,ms<1000?0:ms),clearTimeout,crypto:{randomUUID},alert:()=>{},draw:()=>{},show:()=>{},
        fetch:async(path,opts)=>{if(path.endsWith("/api/products")){if(failures-->0)return {ok:false,status:503,json:async()=>({})};return ok([{id:"notebook",name:"Notebook"}]);}
          if(path.endsWith("/api/orders")){calls.push(JSON.parse(opts.body));posts++;if(posts===1)throw Error("lost");return ok({id:"TEST"});}throw Error("unexpected");}};
      const api=runInNewContext('const API="fixture";let products=[],catalogLoaded=false,catalogFailed=false,productsFlight=null,checkoutBusy=false,pendingOrder=null;const cart={notebook:1};let payment="cash",city="reutlingen",orderNote="";const initHeader={};'+helpers+checkout+';({loadProducts,placeOrder,state:()=>({products,catalogFailed,checkoutBusy,pendingOrder,cart,orderNote})})',ctx);
      assert.equal(await api.loadProducts(),true);assert.equal(api.state().products.length,1);
      failures=3;assert.equal(await api.loadProducts(),false);assert.equal(api.state().products.length,1);assert.equal(api.state().catalogFailed,true);
      assert.equal(await api.loadProducts(),true);assert.equal(api.state().catalogFailed,false);
      await Promise.all([api.placeOrder(),api.placeOrder(),api.placeOrder()]);assert.equal(posts,1);assert.ok(api.state().pendingOrder);
      await api.placeOrder();assert.equal(posts,2);assert.deepEqual(calls[0],calls[1]);assert.equal(Object.keys(api.state().cart).length,0);
    });
  } finally { if(child && child.exitCode===null){const exited=once(child,"exit");child.kill();await exited;} await pool.end();await rm(dir,{recursive:true,force:true}); }
});
