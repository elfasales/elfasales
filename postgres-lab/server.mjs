import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

// Deliberately isolated: only a local, disposable fixture database is accepted.
export async function openFixtureServer(connectionString) {
  const db = new URL(connectionString);
  if (!['127.0.0.1','localhost'].includes(db.hostname) || db.pathname !== '/lab' || db.username !== 'lab') throw Error('Only local lab database allowed');
  const pool = new pg.Pool({connectionString, max:5, connectionTimeoutMillis:1500, statement_timeout:2000});
  pool.on('error', () => {});
  const ui = await readFile(new URL('../ui-lab/index.html',import.meta.url));
  let server;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS demo_catalog (id text PRIMARY KEY, name text NOT NULL);
      INSERT INTO demo_catalog VALUES ('notebook','Блокнот'), ('pencil','Карандаш') ON CONFLICT DO NOTHING;
      CREATE TABLE IF NOT EXISTS demo_records (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        request_key text UNIQUE NOT NULL,
        item text NOT NULL REFERENCES demo_catalog(id)
      );
    `);
    let failures=0, drop=false, reads=0;
    server=createServer(async (req,res)=>{
      const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
      try {
        if(req.method==='GET' && req.url==='/') {
          res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}); return res.end(ui);
        }
        if(req.method==='GET' && req.url==='/fixture-catalog') {
          reads++;
          if(failures>0){failures--;return send(503,{error:'fixture unavailable'});}
          const rows=(await pool.query('SELECT id,name FROM demo_catalog ORDER BY id')).rows;
          return send(200,rows);
        }
        if(req.method!=='POST'||req.url!=='/demo-record') return send(404,{});
        let body='';
        for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>1024)return send(413,{});}
        let payload;try{payload=JSON.parse(body);}catch{return send(400,{});}
        const {key,item}=payload??{};
        if(typeof key!=='string'||!/^test-[a-z0-9-]{1,60}$/.test(key)||!['notebook','pencil'].includes(item))return send(400,{});
        await pool.query('INSERT INTO demo_records(request_key,item) VALUES($1,$2) ON CONFLICT(request_key) DO NOTHING',[key,item]);
        const {rows:[row]}=await pool.query('SELECT id,item FROM demo_records WHERE request_key=$1',[key]);
        if(!row||row.item!==item)return send(409,{});
        if(drop){drop=false;req.socket.destroy();return;}
        return send(200,{id:row.id});
      } catch {
        if(!res.headersSent&&!res.destroyed)send(503,{error:'fixture unavailable'});
      }
    });
    server.requestTimeout=5000;
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    return {
      url:'http://127.0.0.1:'+server.address().port,
      count:async()=>Number((await pool.query('SELECT count(*) AS n FROM demo_records')).rows[0].n),
      reads:()=>reads, failReads:n=>{failures=n;}, dropNext:()=>{drop=true;},
      close:async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await pool.end();}
    };
  } catch(e) { if(server?.listening) await new Promise(r=>server.close(r)); await pool.end();throw e; }
}
