const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {transformSync} = require('esbuild');
const {DatabaseSync} = require('node:sqlite');
require.extensions['.ts'] = (module, filename) => module._compile(transformSync(fs.readFileSync(filename,'utf8'), {
  loader:'ts',format:'cjs',target:'es2022'
}).code,filename);
const {stockDecision,inventoryNumber} = require('../functions/_lib/stock-decision.ts');
const {signStockTick,verifyStockTick} = require('../functions/_lib/stock-signature.ts');
const {stockSchema,runStockSync,ensureOrderProductLinks} = require('../functions/_lib/bling-stock.ts');
const scheduler = require('../workers/stock-scheduler/index.ts').default;

test('shared API reservations space concurrent stock and order calls',async()=>{
 const {db,env}=fixture(),{waitForBlingSlot}=require('../functions/_lib/bling-rate-limit.ts');await stockSchema(env);const stamps=[];
 try{await Promise.all(Array.from({length:4},async()=>{await waitForBlingSlot(env);stamps.push(Date.now());}));stamps.sort((a,b)=>a-b);for(let i=1;i<stamps.length;i++)assert.ok(stamps[i]-stamps[i-1]>=430);}finally{db.close();}
});

test('stock 429 clears rejected movement and respects shared cooldown',async()=>{
 const {db,env}=fixture(),original=global.fetch;await stockSchema(env);db.exec("INSERT INTO bling_stock_links(variant_id,bling_id,deposit_id,baseline,status) VALUES(1,99,7,6,'synced');UPDATE bling_stock_control SET enabled=1");let calls=0;
 global.fetch=async(_url,opts={})=>{calls++;return opts.method==='POST'?Response.json({error:{period:'second'}},{status:429}):Response.json({data:[{produto:{id:99},saldoFisicoTotal:6,saldoVirtualTotal:6}]});};
 try{await runStockSync(env);assert.equal(db.prepare('SELECT pending_target FROM bling_stock_links').get().pending_target,null);assert.ok(db.prepare('SELECT cooldown_until FROM bling_api_rate_limit').get().cooldown_until>Date.now());const previous=calls;await runStockSync(env);assert.equal(calls,previous);}finally{global.fetch=original;db.close();}
});

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY);
    CREATE TABLE products(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE product_variants(id INTEGER PRIMARY KEY,product_id INTEGER,stock INTEGER,updated_at TEXT);
    CREATE TABLE bling_tokens(id INTEGER PRIMARY KEY,access_token TEXT,refresh_token TEXT,token_type TEXT,expires_at TEXT,scope TEXT,connected_at TEXT,updated_at TEXT);
    INSERT INTO products VALUES(1,'Test'); INSERT INTO product_variants VALUES(1,1,5,CURRENT_TIMESTAMP);
    INSERT INTO bling_tokens(id,access_token,refresh_token,expires_at) VALUES(1,'test-only','test-only','2099-01-01');`);
  const adapter = {
    prepare(sql) {
      const stmt = db.prepare(sql); let values=[];
      return {bind(...args){values=args;return this;},async first(){return stmt.get(...values)??null;},async all(){return {results:stmt.all(...values)};},
        async run(){const r=stmt.run(...values);return {success:true,meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}};
    },
    async batch(stmts) { db.exec('BEGIN'); try {const results=[];for(const stmt of stmts)results.push(await stmt.run());db.exec('COMMIT');return results;} catch(e){db.exec('ROLLBACK');throw e;} }
  };
  return {db,env:{DB:adapter}};
}

function productFixture(){
  const f=fixture();f.db.exec(`ALTER TABLE products ADD COLUMN active INTEGER DEFAULT 1;
    ALTER TABLE products ADD COLUMN sku TEXT DEFAULT 'TEST';
    ALTER TABLE products ADD COLUMN description TEXT DEFAULT '';
    ALTER TABLE products ADD COLUMN price_cents INTEGER DEFAULT 37900;
    ALTER TABLE product_variants ADD COLUMN active INTEGER DEFAULT 1;
    ALTER TABLE product_variants ADD COLUMN name TEXT DEFAULT 'Padrão';
    ALTER TABLE product_variants ADD COLUMN sku TEXT DEFAULT 'TEST-PADRAO';
    ALTER TABLE product_variants ADD COLUMN price_cents INTEGER;`);return f;
}
for(const scenario of ['create','existing','duplicate','same-name','uncertain','ambiguous-deposit']){
 test('automatic paid-order product link: '+scenario,async()=>{
  const {db,env}=productFixture(),original=global.fetch;await stockSchema(env);let posts=0;
  const product={id:99,nome:scenario==='same-name'?'Test':'Other',codigo:scenario==='same-name'?'OTHER':'TEST-PADRAO',situacao:'A',formato:'S'};
  global.fetch=async(url,options={})=>{
   if(url.includes('/depositos?'))return Response.json({data:scenario==='ambiguous-deposit'?[{id:7,situacao:1},{id:8,situacao:1}]:[{id:7,situacao:1,padrao:true}]});
   if(options.method==='POST'){posts++;assert.equal(JSON.parse(options.body).codigo,'TEST-PADRAO');if(scenario==='uncertain')throw new Error('timeout');return Response.json({data:{id:99}});}
   return Response.json({data:scenario==='existing'?[product]:scenario==='duplicate'?[product,{...product,id:100}]:scenario==='same-name'?[product]:[]});
  };
  try{
   if(['duplicate','same-name','ambiguous-deposit'].includes(scenario)){await assert.rejects(ensureOrderProductLinks(env,[1]));assert.equal(posts,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM bling_stock_links').get().n,0);}
   else if(scenario==='uncertain'){await assert.rejects(ensureOrderProductLinks(env,[1]));await assert.rejects(ensureOrderProductLinks(env,[1]));assert.equal(posts,1);}
   else{await ensureOrderProductLinks(env,[1,1]);await ensureOrderProductLinks(env,[1]);assert.equal(posts,scenario==='create'?1:0);assert.equal(db.prepare('SELECT bling_id FROM bling_stock_links').get().bling_id,99);assert.equal(db.prepare('SELECT stock FROM product_variants').get().stock,5);}
  }finally{global.fetch=original;db.close();}
 });
}

test('decisions never silently accept concurrent changes, including equal decrements',()=>{
  assert.equal(stockDecision(1,10,null),'initialize');
  assert.equal(stockDecision(10,10,10),'equal');
  assert.equal(stockDecision(9,10,10),'push');
  assert.equal(stockDecision(10,9,10),'pull');
  assert.equal(stockDecision(9,8,10),'conflict');
  assert.equal(stockDecision(9,9,10),'conflict');
  for(const value of [-1,0.5,NaN,Infinity,'1',null]) assert.throws(()=>inventoryNumber(value));
  assert.equal(inventoryNumber(0),0);
});
test('scheduler accepts only valid recent signatures',async()=>{
  const timestamp=String(Date.now()), sig=await signStockTick('test-key',timestamp);
  assert.equal(await verifyStockTick('test-key',timestamp,sig),true);
  assert.equal(await verifyStockTick('other-key',timestamp,sig),false);
  assert.equal(await verifyStockTick('test-key',String(Date.now()-120000),sig),false);
  assert.equal(await verifyStockTick('test-key',timestamp,'bad'),false);
});
test('scheduler signs both fixed endpoints and never follows redirects',async()=>{
  const original=global.fetch;const env={DB:{prepare:()=>({first:async()=>({secret:'test-key'})})}};
  try{for(const rejectIndex of [0,1]){let calls=0;global.fetch=async(url,options)=>{
    assert.equal(url,['https://elegance18k.com/api/integrations/gift-card-delivery-tick','https://elegance18k.com/api/integrations/bling-stock-tick'][calls]);
    assert.equal(options.redirect,'manual');assert.equal(options.method,'POST');
    assert.equal(await verifyStockTick('test-key',options.headers['X-Stock-Time'],options.headers['X-Stock-Signature']),true);
    return calls++===rejectIndex?Response.redirect('https://example.invalid/',302):Response.json({ok:true});
  };await assert.rejects(()=>scheduler.scheduled({},env),/HTTP 302/);assert.equal(calls,rejectIndex+1);}}finally{global.fetch=original;}
});
test('initial site balance, reservation preservation, echo dedupe, inbound change and sale',async()=>{
  const {db,env}=fixture(); await stockSchema(env);
  db.exec(`INSERT INTO bling_stock_links(variant_id,bling_id,deposit_id) VALUES(1,99,7); UPDATE bling_stock_control SET enabled=1;`);
  let physical=12,reserved=2;const writes=[];const original=global.fetch;
  global.fetch=async(url,options)=>{
    if(options.method==='POST'){const body=JSON.parse(options.body);writes.push(body);physical=body.operacao==='B'?body.quantidade:physical+(body.operacao==='E'?1:-1)*body.quantidade;return Response.json({data:{id:100}});}
    return Response.json({data:[{produto:{id:99},saldoFisicoTotal:physical,saldoVirtualTotal:physical-reserved}]});
  };
  try {
    await runStockSync(env); assert.equal(writes.length,1);assert.equal(writes[0].operacao,'B');assert.equal(physical,7);
    await runStockSync(env);await runStockSync(env);assert.equal(writes.length,1);assert.equal(db.prepare('SELECT baseline FROM bling_stock_links').get().baseline,5);
    physical=9;await runStockSync(env);assert.equal(db.prepare('SELECT stock FROM product_variants').get().stock,7);
    db.exec('UPDATE product_variants SET stock=6');await runStockSync(env);assert.equal(writes[1].operacao,'S');assert.equal(writes[1].quantidade,1);
    await runStockSync(env);await runStockSync(env);assert.equal(writes.length,2);assert.equal(physical-reserved,6);
  } finally {global.fetch=original;db.close();}
});
test('uncertain outgoing result is not sent twice',async()=>{
  const {db,env}=fixture();await stockSchema(env);
  db.exec(`INSERT INTO bling_stock_links(variant_id,bling_id,deposit_id,baseline,status) VALUES(1,99,7,6,'synced');UPDATE bling_stock_control SET enabled=1;`);
  let writes=0;const original=global.fetch;
  global.fetch=async(_url,options)=>{if(options.method==='POST'){writes++;throw new Error('network timeout');}return Response.json({data:[{produto:{id:99},saldoFisicoTotal:6,saldoVirtualTotal:6}]});};
  try {await runStockSync(env);await runStockSync(env);assert.equal(writes,1);const row=db.prepare('SELECT pending_target,status FROM bling_stock_links').get();assert.equal(row.pending_target,5);assert.equal(row.status,'error');}
  finally{global.fetch=original;db.close();}
});
test('inbound stock does not overwrite a concurrent site payment',async()=>{
  const {db,env}=fixture();await stockSchema(env);
  db.exec(`INSERT INTO bling_stock_links(variant_id,bling_id,deposit_id,baseline,status) VALUES(1,99,7,5,'synced');UPDATE bling_stock_control SET enabled=1;`);
  const original=global.fetch;global.fetch=async()=>{db.exec('UPDATE product_variants SET stock=4');return Response.json({data:[{produto:{id:99},saldoFisicoTotal:3,saldoVirtualTotal:3}]});};
  try{await runStockSync(env);assert.equal(db.prepare('SELECT stock FROM product_variants').get().stock,4);assert.equal(db.prepare('SELECT baseline FROM bling_stock_links').get().baseline,5);await runStockSync(env);assert.equal(db.prepare('SELECT status FROM bling_stock_links').get().status,'conflict');}
  finally{global.fetch=original;db.close();}
});
test('paused integration does not call Bling',async()=>{
  const {db,env}=fixture();await stockSchema(env);const original=global.fetch;global.fetch=()=>{throw new Error('must not fetch');};
  try{assert.deepEqual(await runStockSync(env),{skipped:true});}finally{global.fetch=original;db.close();}
});
test('explicit forbidden response is not confused with an uncertain write',async()=>{
  const {db,env}=fixture();await stockSchema(env);
  db.exec(`INSERT INTO bling_stock_links(variant_id,bling_id,deposit_id,baseline,status) VALUES(1,99,7,6,'synced');UPDATE bling_stock_control SET enabled=1;`);
  const original=global.fetch;
  global.fetch=async(_url,options)=>options.method==='POST'?Response.json({error:{}},{status:403}):Response.json({data:[{produto:{id:99},saldoFisicoTotal:6,saldoVirtualTotal:6}]});
  try{await runStockSync(env);const row=db.prepare('SELECT pending_target,status,error FROM bling_stock_links').get();assert.equal(row.pending_target,null);assert.equal(row.status,'error');assert.match(row.error,/movimentar estoque/);}
  finally{global.fetch=original;db.close();}
});
test('conflict remains blocked without consulting or changing remote stock',async()=>{
  const {db,env}=fixture();await stockSchema(env);
  db.exec(`INSERT INTO bling_stock_links(variant_id,bling_id,deposit_id,baseline,status) VALUES(1,99,7,6,'conflict');UPDATE bling_stock_control SET enabled=1;`);
  const original=global.fetch;let calls=0;global.fetch=async()=>{calls++;throw new Error('should not fetch');};
  try{await runStockSync(env);assert.equal(calls,0);assert.equal(db.prepare('SELECT status FROM bling_stock_links').get().status,'conflict');}
  finally{global.fetch=original;db.close();}
});
