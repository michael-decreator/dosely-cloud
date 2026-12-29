const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test,before,after}=require('node:test');
// Tests run with PGlite; PostgreSQL in WASM; no remote account or real credentials.
const {PGlite}=require('@electric-sql/pglite');
const root=path.join(__dirname,'..');
let db;
const ids = {
 w:'10000000-0000-0000-0000-000000000001', other:'10000000-0000-0000-0000-000000000002',
 owner:'20000000-0000-0000-0000-000000000001', staff:'20000000-0000-0000-0000-000000000002',
 outsider:'20000000-0000-0000-0000-000000000003',
 mo:'30000000-0000-0000-0000-000000000001', ms:'30000000-0000-0000-0000-000000000002', mx:'30000000-0000-0000-0000-000000000003'};
const query=(sql,args=[])=>db.query(sql,args);
const rows=async(sql,args=[])=> (await query(sql,args)).rows;
const one=async(sql,args=[])=> (await rows(sql,args))[0];
const mig=name=>db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
const accountMig=name=>db.exec(fs.readFileSync(path.join(root,'tests/account-fixtures',name),'utf8'));
const ts='2026-12-26T10:00:00.000Z';
async function role(name,fn){await db.exec('SET ROLE '+name);try{return await fn();}finally{await db.exec('RESET ROLE');}}
before(async()=>{
 db=new PGlite(); await db.waitReady;
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY, email text UNIQUE, email_confirmed_at timestamptz);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 GRANT USAGE ON SCHEMA auth TO anon,authenticated;
 GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;`);
 for(const file of ['001_account_foundation.sql','002_account_security.sql','003_owner_registration.sql'])await accountMig(file);
 await db.exec(`INSERT INTO public.workspaces(id,name) VALUES ('${ids.w}','Test Pharmacy A'),('${ids.other}','Test Pharmacy B');
 INSERT INTO public.workspace_settings(workspace_id) VALUES ('${ids.w}'),('${ids.other}');
 INSERT INTO auth.users VALUES ('${ids.owner}','owner@example.invalid',now()),('${ids.staff}','staff@example.invalid',now()),('${ids.outsider}','other@example.invalid',now());
 INSERT INTO public.profiles(id,full_name) VALUES ('${ids.owner}','Owner Test'),('${ids.staff}','Staff Test'),('${ids.outsider}','Outside Test');
 INSERT INTO public.memberships(id,workspace_id,user_id,employee_id,role) VALUES
 ('${ids.mo}','${ids.w}','${ids.owner}','EMP001','owner'),('${ids.ms}','${ids.w}','${ids.staff}','EMP002','staff'),('${ids.mx}','${ids.other}','${ids.outsider}','EMP001','owner');`);
 await mig('006_private_business_schema.sql'); await mig('007_single_pharmacy_binding.sql');
});
after(async()=>{if(db)await db.close();});
test('all business tables have RLS and no local password/session table survives',async()=>{
 const found=await rows("SELECT c.relname,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='dosely_data' AND c.relkind='r'");
 assert.equal(found.length,33);assert.ok(found.every(x=>x.relrowsecurity));
 assert.equal((await one("SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='dosely_data' AND column_name='password_hash'")).n,0);
 assert.ok(!found.some(x=>x.relname==='sessions'||x.relname==='employee_directory_cache'));
});
test('cannot activate registration lock before binding',async()=>{
 await assert.rejects(()=>mig('008_disable_public_owner_registration.sql'),/Bind the intended pharmacy/);
 await db.exec('ROLLBACK');
});
test('wrong owner rejected; intended verified owner binds only one pharmacy',async()=>{
 await assert.rejects(()=>query('SELECT dosely_data.bind_pharmacy($1,$2)',[ids.w,ids.outsider]),/verified active owner/);
 await query('SELECT dosely_data.bind_pharmacy($1,$2)',[ids.w,ids.owner]);
 await query('SELECT dosely_data.bind_pharmacy($1,$2)',[ids.w,ids.owner]); // safe retry
 await assert.rejects(()=>query('SELECT dosely_data.bind_pharmacy($1,$2)',[ids.other,ids.outsider]),/already bound/);
 assert.equal((await one('SELECT count(*)::int n FROM dosely_data.workspaces')).n,1);
 assert.equal((await one('SELECT count(*)::int n FROM dosely_data.memberships')).n,2);
});
test('anonymous and signed-in browsers cannot read or mutate private business data, or resolve arbitrary actors',async()=>{
 for(const r of ['anon','authenticated'])await role(r,async()=>{
  await assert.rejects(()=>query('SELECT * FROM dosely_data.workspaces'),/permission denied/);
  await assert.rejects(()=>query("INSERT INTO dosely_data.workspaces(id,name) VALUES ('bad','bad')"),/permission denied/);
  await assert.rejects(()=>query('SELECT dosely_data.resolve_actor($1)',[ids.owner]),/permission denied/);
  await assert.rejects(()=>query('SELECT dosely_data.bind_pharmacy($1,$2)',[ids.other,ids.outsider]),/permission denied/);
 });
});
test('backend actor resolution excludes outsiders, suspensions and unconfirmed users',async()=>{
 await role('service_role',async()=>{
  const o=await one('SELECT dosely_data.resolve_actor($1) actor',[ids.owner]);assert.equal(o.actor.user.role,'owner');
  assert.equal((await one('SELECT dosely_data.resolve_actor($1) actor',[ids.outsider])).actor,null);
  assert.equal((await one('SELECT dosely_data.resolve_actor($1) actor',[ids.staff])).actor.user.role,'staff');
  await assert.rejects(()=>query('SELECT * FROM dosely_data.business_sales'),/permission denied/);
 });
 await query("UPDATE public.memberships SET status='suspended' WHERE id=$1",[ids.ms]);
 await role('service_role',async()=>assert.equal((await one('SELECT dosely_data.resolve_actor($1) actor',[ids.staff])).actor,null));
 await query("UPDATE public.memberships SET status='active' WHERE id=$1",[ids.ms]);
 await query('UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1',[ids.staff]);
 await role('service_role',async()=>assert.equal((await one('SELECT dosely_data.resolve_actor($1) actor',[ids.staff])).actor,null));
 await query('UPDATE auth.users SET email_confirmed_at=now() WHERE id=$1',[ids.staff]);
 await role('service_role',async()=>query('SELECT dosely_data.refresh_directory()'));
});
test('case-insensitive duplicates, price calculation, invalid modes, negative quantities and revision guard',async()=>{
 const w=ids.w;
 await query("INSERT INTO dosely_data.catalogue_categories(id,workspace_id,name) VALUES ('cat',$1,'Medicine')",[w]);
 await assert.rejects(()=>query("INSERT INTO dosely_data.catalogue_categories(id,workspace_id,name) VALUES ('cat2',$1,'medicine')",[w]),/duplicate key/);
 await query("INSERT INTO dosely_data.catalogue_products(id,workspace_id,category_id,name) VALUES ('prod',$1,'cat','Product')",[w]);
 await query("INSERT INTO dosely_data.catalogue_items(id,workspace_id,product_id,sku,cost_minor,markup_bps,low_stock_threshold,pricing_mode,expiry_policy) VALUES ('item',$1,'prod','MED1',1234,2500,5,'auto','none')",[w]);
 assert.equal(Number((await one("SELECT price_minor FROM dosely_data.catalogue_items WHERE id='item'")).price_minor),1600);
 await assert.rejects(()=>query("UPDATE dosely_data.catalogue_items SET manual_price_minor=5 WHERE id='item'"),/check constraint/);
 await query("INSERT INTO dosely_data.catalogue_batches(id,workspace_id,item_id,expiry_kind,quantity,received_quantity,created_at) VALUES ('batch',$1,'item','none',10,10,$2)",[w,ts]);
 await assert.rejects(()=>query("UPDATE dosely_data.catalogue_batches SET quantity=-1 WHERE id='batch'"),/check constraint/);
 assert.ok(Number((await one('SELECT revision FROM dosely_data.workspace_revision WHERE workspace_id=$1',[w])).revision)>0);
});
test('cash checkout, money precision, idempotency key and immutable sales history enforced in PG',async()=>{
 const sql=`INSERT INTO dosely_data.business_sales(id,workspace_id,request_id,request_hash,invoice,actor_membership_id,actor_name,actor_employee_id,customer,payment,currency,subtotal_minor,discount_minor,total_minor,cost_minor,created_at,cash_received_minor,change_minor)
 VALUES($1,$2,'req-id','hash',$1,$3,'Staff Test','EMP002','','Cash','GHS',3000000000,0,3000000000,10,$4,$5,$6)`;
 await assert.rejects(()=>query(sql,['invalid',ids.w,ids.ms,ts,20,0]),/Invalid cash checkout/);
 await query(sql,['sale',ids.w,ids.ms,ts,3000000100,100]);
 assert.equal(Number((await one("SELECT total_minor FROM dosely_data.business_sales WHERE id='sale'")).total_minor),3000000000);
 await assert.rejects(()=>query(sql,['duplicate',ids.w,ids.ms,ts,3000000100,100]),/duplicate key/);
 await assert.rejects(()=>query("UPDATE dosely_data.business_sales SET total_minor=1 WHERE id='sale'"),/append only/);
 await assert.rejects(()=>query("DELETE FROM dosely_data.business_sales WHERE id='sale'"),/append only/);
});
test('rollback reverses inventory and ledger together; supplier spending views stay consistent',async()=>{
 await assert.rejects(()=>db.transaction(async(tx)=>{
  await tx.query("UPDATE dosely_data.catalogue_batches SET quantity=9 WHERE id='batch'");
  await tx.query("INSERT INTO dosely_data.business_expenses VALUES ('exp',$1,$2,'Owner','EMP001','Rent','Test rollback',100,'2026-12-26',$3)",[ids.w,ids.mo,ts]);
  throw new Error('force rollback');
 }),/force rollback/);
 assert.equal(Number((await one("SELECT quantity FROM dosely_data.catalogue_batches WHERE id='batch'")).quantity),10);
 assert.equal((await one("SELECT count(*)::int n FROM dosely_data.business_expenses WHERE id='exp'")).n,0);
 await query("INSERT INTO dosely_data.procurement_suppliers(id,workspace_id,name,created_at,updated_at) VALUES ('supplier',$1,'Supplier Test',$2,$2)",[ids.w,ts]);
 await query("INSERT INTO dosely_data.supplier_spending VALUES ('spend',$1,'supplier','Supplier Test','spend-id','hash',1200,'2026-12-26','',$2,'Owner','EMP001',$3)",[ids.w,ids.mo,ts]);
 const v=await one("SELECT amount_minor,source FROM dosely_data.all_business_expenses WHERE id='spend'");
 assert.equal(Number(v.amount_minor),1200);assert.equal(v.source,'inventory');
});
test('registration lock revokes both public and private owner creation, preserving existing accounts',async()=>{
 await mig('008_disable_public_owner_registration.sql');
 assert.equal((await one("SELECT has_function_privilege('authenticated','public.create_owner_workspace(text,text)','EXECUTE') allowed")).allowed,false);
 assert.equal((await one("SELECT has_function_privilege('authenticated','dosely_private.create_owner_workspace(text,text)','EXECUTE') allowed")).allowed,false);
 assert.equal((await one('SELECT count(*)::int n FROM public.workspaces')).n,2);
 assert.equal((await one('SELECT count(*)::int n FROM public.memberships')).n,3);
});
