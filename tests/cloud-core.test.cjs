const {test,before,after}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {PGlite}=require("@electric-sql/pglite"),{execute}=require("../cloud-core/dispatch.cjs");
const {parameters,normalize}=require("../cloud-core/db.cjs");
const dir=path.resolve(__dirname,"..");
const date=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const u={owner:randomUUID(),staff:randomUUID(),manager:randomUUID(),outside:randomUUID()},w=randomUUID(),other=randomUUID(),m={owner:randomUUID(),staff:randomUUID(),manager:randomUUID(),outside:randomUUID()};
let db,driver,cat,err;
async function execFile(folder,name){await db.exec(fs.readFileSync(path.join(dir,folder,name),"utf8"));}
before(async()=>{
 db=new PGlite();await db.waitReady;
 await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,email text UNIQUE,email_confirmed_at timestamptz,raw_user_meta_data jsonb DEFAULT '{}'::jsonb); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid$$; GRANT USAGE ON SCHEMA auth TO anon,authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;");
 for(const name of fs.readdirSync(path.join(dir,"tests/account-fixtures")).sort())await execFile("tests/account-fixtures",name);
 for(const [id,name] of [[w,"Test Pharmacy"],[other,"Other Pharmacy"]]){
  await db.query("INSERT INTO public.workspaces(id,name) VALUES($1,$2)",[id,name]);
  await db.query("INSERT INTO public.workspace_settings(workspace_id) VALUES($1)",[id]);
 }
 for(const [i,[role,uid]] of Object.entries(u).entries()){
  await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())",[uid,role+"@example.invalid"]);
  await db.query("INSERT INTO public.profiles(id,full_name) VALUES($1,$2)",[uid,"Test "+role]);
  await db.query("INSERT INTO public.memberships(id,workspace_id,user_id,employee_id,role) VALUES($1,$2,$3,$4,$5)",[m[role],role==="outside"?other:w,uid,"EMP00"+(i+1),role==="outside"?"owner":role]);
 }
 for(const name of fs.readdirSync(path.join(dir,"supabase/migrations")).sort()){
  if(name.startsWith("008"))await db.query("SELECT dosely_data.bind_pharmacy($1,$2)",[w,u.owner]);
  await execFile("supabase/migrations",name);
 }
 driver={transaction:fn=>db.transaction(fn),onError:e=>{err=e;}};
});
after(async()=>{if(db)await db.close();});
async function req(role,method,path,body={},query={},opts={}){
 err=null;return execute(driver,u[role],{method,path:"/api/"+path,body,query,...opts});
}
async function ok(role,method,path,body={},query={},opts={}){
 const r=await req(role,method,path,body,query,opts);
 assert.ok(r.status<400,JSON.stringify({path,status:r.status,message:r.body.message,dbError:err?.message,stack:err?.stack?.split("\n").slice(0,3)}));return r.body;
}
async function reject(role,method,path,body={},query={},status=403){const r=await req(role,method,path,body,query);assert.equal(r.status,status,JSON.stringify({path,r,error:err?.message}));}
async function item(name,qty=10,opts={}){
 if(!cat)cat=(await ok("owner","POST","catalogue/categories",{name:"Medicines",reason:"Initial category"})).categories[0];
 return (await ok("owner","POST","catalogue/items",{productName:name,categoryId:cat.id,cost:"20",markup:"25",pricingMode:"auto",openingQuantity:qty,expiryPolicy:"none",lowStockThreshold:2,reason:"Opening stock",...opts})).items.find(i=>i.product_name===name);
}
async function find(id){return (await ok("owner","GET","catalogue")).items.find(i=>i.id===id);}
async function l(i,quantity=1){
 const p=await ok("staff","POST","catalogue/pick-plan/"+i.id,{quantity});
 assert.ok(p.can_fulfil);
 return {itemId:i.id,quantity,version:p.item.version,unitPriceMinor:p.item.price_minor,picks:p.picks.map(x=>({id:x.id,quantity:x.quantity,expiryDate:x.expiry_date}))};
}
const sale=(lines,extra={})=>({checkoutVersion:2,requestId:randomUUID(),confirmed:true,payment:"Cash",cashReceived:"100",lines,...extra});
const refund={confirmed:true,reason:"Returned sale",returnToStock:true,stockConfirmed:true};
test("API authenticated membership, isolation, roles, non-browser grants",async()=>{
 await reject("outside","GET","catalogue");await reject("staff","GET","catalogue");
 assert.equal((await execute(driver,null,{method:"GET",path:"/api/alerts"})).status,401);
 assert.equal((await ok("owner","GET","shared/status")).mode,"cloud");
 await ok("owner","GET","shared/permissions");await ok("owner","GET","shared/review");
 await reject("staff","POST","operations/scan",{}, {},404);
 for(const role of ["anon","authenticated","service_role"]){
  await db.exec("SET ROLE "+role);
  try{await assert.rejects(()=>db.query("SELECT * FROM dosely_data.business_sales"),/permission denied/);}
  finally{await db.exec("RESET ROLE");}
 }
});
test("catalogue creation, search, duplicate handling, restock, expiry and audit",async()=>{
 const i=await item("Hand wash",10,{expiryPolicy:"dated",expiryDate:date(10)});
 assert.equal(i.price_minor,2500);assert.equal(i.available,10);assert.equal(i.sellable,10);assert.equal(i.batches[0].status,"expiring");
 await reject("owner","POST","catalogue/categories",{name:"medicines",reason:"Duplicate"}, {},409);
 const p=await ok("staff","GET","catalogue/pick-items");assert.equal(p.items.find(x=>x.id===i.id).cost_minor,undefined);
 const supplier=(await ok("owner","POST","procurement/suppliers",{name:"Wholesaler A",reason:"Create supplier"})).supplier;
 const updated=(await ok("manager","POST","catalogue/items/"+i.id+"/stock",{kind:"receipt",quantity:3,version:i.version,reason:"Restock",unitCost:"21",expiryDate:date(40),supplierId:supplier.id})).items.find(x=>x.id===i.id);
 assert.equal(updated.available,13);assert.equal(updated.batches[1].supplier_name,"Wholesaler A");
 const history=await ok("owner","GET","catalogue/items/"+i.id+"/history");assert.equal(history.lastRestock.after.supplier_name,"Wholesaler A");
 const expiry=await ok("staff","GET","alerts",{}, {kind:"expiry"});assert.ok(expiry.rows.some(r=>r.id===i.id&&r.quantity===10));
 await ok("owner","GET","catalogue/audit");
 const pref=await ok("owner","PUT","catalogue/preferences",{defaultMarkup:"25",version:0});
 assert.equal(pref.preferences.default_markup_bps,2500);
 await reject("owner","PUT","catalogue/preferences",{defaultMarkup:"30",version:pref.preferences.version},{},400);
});
test("checkout, cash change, historical lines, redacted staff receipt and duplicate retry",async()=>{
 const i=await item("Cash product",4),line=await l(i,2),b=sale([line],{cashReceived:"60"});
 const r=await ok("staff","POST","business/sales",b);
 assert.equal(r.sale.total_minor,5000);assert.equal(r.sale.cash_received_minor,6000);assert.equal(r.sale.change_minor,1000);
 assert.equal(r.sale.cost_minor,undefined);assert.equal(r.lines[0].quantity,2);assert.equal((await find(i.id)).available,2);
 const retry=await ok("staff","POST","business/sales",b);assert.equal(retry.sale.id,r.sale.id);assert.equal((await find(i.id)).available,2);
 await reject("staff","POST","business/sales",{...b,cashReceived:"70"},{},409);
 const own=await ok("owner","GET","business/sales/"+r.sale.id);assert.equal(own.sale.cost_minor,4000);
 const history=await ok("staff","GET","business/sales",{}, {search:"Cash product"});assert.equal(history.rows[0].products[0].quantity,2);
});
test("invalid price, insufficient cash, expired product and failed second cart line cannot deduct stock",async()=>{
 const i=await item("Rollback A",3),j=await item("Rollback B",2),a=await l(i),b=await l(j);
 const expired=await item("Expired",3,{expiryPolicy:"dated",expiryDate:date(-1)});
 const ep=await ok("staff","POST","catalogue/pick-plan/"+expired.id,{quantity:1});assert.equal(ep.can_fulfil,false);
 await reject("staff","POST","business/sales",sale([a],{cashReceived:"1"}),{},400);
 await reject("staff","POST","business/sales",sale([a,{...b,unitPriceMinor:1}]),{},409);
 assert.equal((await find(i.id)).available,3);assert.equal((await find(j.id)).available,2);
 const h=await ok("owner","GET","business/sales",{}, {search:"Rollback"});assert.equal(h.count,0);
});
test("same stock requested by two checkouts, only one succeeds; no stock goes below zero",async()=>{
 const i=await item("Last unit",1),line=await l(i);
 const rs=await Promise.all([req("staff","POST","business/sales",sale([line])),req("manager","POST","business/sales",sale([line]))]);
 assert.deepEqual(rs.map(x=>x.status).sort(),[201,409]);assert.equal((await find(i.id)).available,0);
 const alert=await ok("staff","GET","alerts",{}, {kind:"stock"});assert.ok(alert.rows.some(x=>x.id===i.id&&x.quantity===0));
});
test("verified stock refund restores exactly once and reverses recorded revenue; refund-only leaves quantity unchanged",async()=>{
 const i=await item("Refund product",2,{expiryPolicy:"dated",expiryDate:date(20)});
 const r=await ok("staff","POST","business/sales",sale([await l(i,2)]));
 assert.equal((await find(i.id)).available,0);
 await reject("staff","POST","business/sales/"+r.sale.id+"/refund",refund);
 await reject("owner","POST","business/sales/"+r.sale.id+"/refund",{...refund,stockConfirmed:false},{},400);
 const f=await ok("owner","POST","business/sales/"+r.sale.id+"/refund",refund);
 assert.equal(f.refund.stock_returned,1);assert.equal((await find(i.id)).available,2);
 assert.equal((await ok("owner","POST","business/sales/"+r.sale.id+"/refund",refund)).refund.id,f.refund.id);
 assert.equal((await find(i.id)).available,2);
 const r2=await ok("staff","POST","business/sales",sale([await l(i,1)]));
 await ok("manager","POST","business/sales/"+r2.sale.id+"/refund",{...refund,returnToStock:false});
 assert.equal((await find(i.id)).available,1);
 const alerts=await ok("staff","GET","alerts",{}, {kind:"refunds"});
 assert.ok(alerts.rows.some(x=>x.invoice===r.sale.invoice));assert.equal(alerts.rows[0].reason,undefined);
 const history=await ok("owner","GET","business/sales",{}, {status:"refunded",search:"Refund product"});assert.equal(history.count,2);
});
test("refund transaction rolls back all stock if any original expiry has been changed",async()=>{
 const a=await item("Refund rollback A",2),b=await item("Refund rollback B",2,{expiryPolicy:"dated",expiryDate:date(30)});
 const r=await ok("staff","POST","business/sales",sale([await l(a),await l(b)]));
 const current=await find(b.id);
 await ok("owner","POST","catalogue/items/"+b.id+"/stock",{kind:"metadata",batchId:current.batches[0].id,version:current.version,expiryDate:date(40),reason:"Correct expiry"});
 await reject("owner","POST","business/sales/"+r.sale.id+"/refund",refund,{},409);
 assert.equal((await find(a.id)).available,1);assert.equal((await find(b.id)).available,1);
 assert.equal((await ok("owner","GET","business/sales/"+r.sale.id)).refund,null);
});
test("all noncash payment types omit tender/change; staff only sees their own sales",async()=>{
 const i=await item("Noncash",5);
 for(const payment of ["Mobile money","Card","Other"]){
  const data=sale([await l(i)],{payment});delete data.cashReceived;
  const r=await ok("manager","POST","business/sales",data);assert.equal(r.sale.cash_received_minor,null);assert.equal(r.sale.change_minor,null);
  await reject("staff","GET","business/sales/"+r.sale.id,{}, {},404);
 }
});
test("supplier spending adds expense once; expense figures and financial summaries remain exact",async()=>{
 const s=(await ok("owner","POST","procurement/suppliers",{name:"Wholesaler B",reason:"Create supplier"})).supplier;
 const b={amount:"180.50",date:date(0),notes:"Receipt",requestId:randomUUID()};
 const r=await ok("manager","POST","procurement/suppliers/"+s.id+"/spending",b);
 assert.equal((await ok("manager","POST","procurement/suppliers/"+s.id+"/spending",b)).id,r.id);
 await reject("owner","POST","procurement/suppliers/"+s.id+"/spending",{...b,amount:"190"},{},409);
 assert.equal((await ok("owner","GET","procurement/suppliers/"+s.id+"/spending")).spent,18050);
 assert.equal((await ok("owner","GET","procurement/suppliers",{}, {search:"wholesaler b"})).count,1);
 const e={requestId:randomUUID(),category:"Rent",description:"Daily rent",amount:"99.99",date:date(0)};
 const recorded=await ok("owner","POST","business/expenses",e);assert.equal((await ok("owner","POST","business/expenses",e)).id,recorded.id);
 const d=await ok("owner","GET","business/summary");
 assert.equal(d.expenses,28049);assert.equal(d.operating_expenses,9999);assert.equal(d.supplier_spending,18050);
 assert.equal(d.net_profit,d.revenue-d.cost-d.operating_expenses);
 assert.equal((await ok("owner","GET","business/expenses")).totals.total,28049);
 assert.equal((await ok("staff","GET","business/summary")).net_profit,undefined);
 await ok("owner","GET","business/daily-sales");await ok("owner","GET","operations/reports");await ok("owner","GET","operations/alerts");
});
test("physical stock count and cash reconciliation handle version and figure conflicts",async()=>{
 const i=await item("Counted",10,{expiryPolicy:"dated",expiryDate:date(30)});
 const x=await ok("owner","POST","catalogue/items/"+i.id+"/reconcile",{version:i.version,expiryKind:"dated",expiryDate:date(30),count:12,reason:"Physical count"});assert.equal(x.items.find(a=>a.id===i.id).available,12);
 const f=await ok("owner","GET","business/cash-counts");
 const b={requestId:randomUUID(),day:f.day,opening:"0",otherIn:"0",otherOut:"0",counted:"0",notes:"Physical count",salesMinor:f.cash_sales_minor,refundsMinor:f.cash_refunds_minor};
 const r=await ok("owner","POST","business/cash-counts",b);assert.equal(r.counts[0].expected_minor,f.cash_sales_minor-f.cash_refunds_minor);
 await reject("owner","POST","business/cash-counts",{...b,requestId:randomUUID(),salesMinor:-1},{},409);
});
test("purchase invoice, partial payment, settlement and stock receiving are atomic",async()=>{
 const i=await item("Supplier invoice",3,{expiryPolicy:"dated",expiryDate:date(30)});
 const s=(await ok("owner","POST","procurement/suppliers",{name:"Invoice supplier",reason:"New supplier"})).supplier;
 const b={requestId:randomUUID(),supplierId:s.id,reference:"INVOICE-100",invoiceDate:date(0),dueDate:date(10),confirmed:true,lines:[{itemId:i.id,version:i.version,quantity:4,unitCost:"20",expiryPolicy:"dated",expiryDate:date(60)}],payment:{amount:"30",method:"Cash",paymentDate:date(0),confirmed:true}};
 const r=await ok("manager","POST","procurement/purchases",b);assert.equal(r.invoice.total_minor,8000);assert.equal(r.invoice.balance_minor,5000);assert.equal((await find(i.id)).available,7);
 assert.equal((await ok("manager","POST","procurement/purchases",b)).invoice.id,r.invoice.id);
 const p={requestId:randomUUID(),amount:"50",method:"Bank transfer",paymentDate:date(0),confirmed:true};
 const paid=await ok("manager","POST","procurement/purchases/"+r.invoice.id+"/payments",p);assert.equal(paid.invoice.balance_minor,0);
 assert.equal((await ok("manager","POST","procurement/purchases/"+r.invoice.id+"/payments",p)).payments.length,2);
 assert.equal((await ok("owner","GET","procurement/purchases",{}, {status:"paid",search:"INVOICE-100"})).count,1);
});
test("customers, optional linking, role privacy and permission reauthentication",async()=>{
 const c=(await ok("owner","POST","operations/customers",{name:"Test customer",phone:"0240000000",reason:"Consent"})).customer;
 const list=await ok("owner","GET","operations/customers",{}, {search:"test"});assert.equal(list.count,1);
 const lookup=await ok("staff","POST","operations/customer-lookup",{code:c.code});assert.equal(lookup.customer.phone,undefined);
 const i=await item("Linked sale",1),b=sale([await l(i)],{checkoutVersion:3,customerId:c.id});
 const r=await ok("staff","POST","business/sales",b);
 assert.equal((await ok("owner","GET","operations/customers/"+c.id)).rows[0].id,r.sale.id);
 await reject("staff","GET","operations/customers/"+c.id);
 await reject("owner","PUT","shared/permissions/"+m.staff,{allowed:["sales"],reason:"Remove POS",version:0});
 await ok("owner","PUT","shared/permissions/"+m.staff,{allowed:["sales"],reason:"Remove POS",version:0},{},{verifiedOwnerId:u.owner});
 await reject("staff","GET","catalogue/pick-items");await ok("staff","GET","business/sales");
 await ok("owner","PUT","shared/permissions/"+m.staff,{allowed:["pos","sales","customerLink"],reason:"Restore POS",version:1},{},{verifiedOwnerId:u.owner});
 await ok("staff","GET","catalogue/pick-items");
});
test("suspending a staff account immediately blocks all API operations",async()=>{
 await db.query("UPDATE public.memberships SET status='suspended' WHERE id=$1",[m.staff]);
 await reject("staff","GET","alerts");await reject("staff","GET","business/sales");
 await db.query("UPDATE public.memberships SET status='active' WHERE id=$1",[m.staff]);
 await ok("staff","GET","alerts");
});
test("server SQL arguments are bound, identifiers and numeric text are preserved",()=>{
 assert.equal(parameters("SELECT '?' AS literal,? AS value",["data"]),"SELECT '?' AS literal,$1 AS value");
 assert.throws(()=>parameters("SELECT ?,?",[1]),/mismatch/);
 assert.deepEqual(normalize({fields:[{name:"total",dataTypeID:1700}],rows:[{total:"123",sku:"000001",rowid:2n}]}),[{total:123,sku:"000001"}]);
 assert.throws(()=>normalize({fields:[{name:"total",dataTypeID:1700}],rows:[{total:"9007199254740992"}]}),/exceeds/);
});

const services=require("../cloud-core/cloudServices.cjs"),{createHandler,createJobsHandler}=require("../cloud-core/http.cjs"),backup=require("../cloud-core/cloudBackup.cjs"),mail=require("../cloud-core/emailTransport.cjs");
const cfg={ready:true,key:"test-key",from:"reports@example.invalid"},inviteSecret="c".repeat(64);
test("HTTP verifies identity, blocks foreign origins, authenticates owner confirmation and protects invitation activation",async()=>{
 const newUser=randomUUID(),email="invited@example.invalid",pw="test-owner-password-long",calls=[];
 const auth={verify:async t=>{const role=Object.keys(u).find(k=>t==="verified-token-example-"+k);return role?{id:u[role],email:role+"@example.invalid",email_confirmed_at:new Date().toISOString()}:null;},reauthenticate:async(e,p,id)=>p===pw&&id===u.owner,signupLink:async(...a)=>{calls.push(a);return "https://example.invalid/verified";},activate:async(e,p,h)=>{if(e!==email||p!==pw)return null;try{const r=await services.txWork(driver,d=>d.prepare("SELECT dosely_data.activate_invited(?::uuid,?) result").get(newUser,h));return {userId:newUser,status:r.result.status};}catch(e){if(["42501","P0001","23505"].includes(e.code))return null;throw e;}}};
 const handler=createHandler({driver,auth,origin:"https://app.example.invalid",mailConfig:cfg,inviteSecret,send:async()=> "mock-id"});
 const http=async(role,method,path,body,origin="https://app.example.invalid")=>handler(new Request("https://test.invalid/functions/v1/dosely-api/api/"+path,{method,headers:{origin,"Content-Type":"application/json",...(role?{Authorization:"Bearer verified-token-example-"+role}:{})},...(body?{body:JSON.stringify(body)}:{})}));
 assert.equal((await http(null,"GET","auth/me")).status,401);
 assert.equal((await http("owner","GET","auth/me",null,"https://bad.invalid")).status,403);
 assert.equal((await http("outside","GET","auth/me")).status,401);
 const body={fullName:"Invited Staff",email,role:"staff",password:pw,verifiedOwnerId:u.owner};
 assert.equal((await http("staff","POST","employees/invite",body)).status,403);
 assert.equal((await http("owner","POST","employees/invite",{...body,password:"incorrect-password-long"})).status,403);
 const r=await http("owner","POST","employees/invite",body),data=await r.json();assert.equal(r.status,201,JSON.stringify(data));assert.match(data.invitationCode,/^\d{6}$/);
 assert.equal((await http(null,"POST","enrollment/register",{email,password:pw,code:data.invitationCode==="111111"?"222222":"111111"})).status,400);
 assert.equal(calls.length,0);
 const reg=await http(null,"POST","enrollment/register",{email,password:pw,code:data.invitationCode});assert.equal(reg.status,202,await reg.text());assert.equal(calls.length,1);
 await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())",[newUser,email]);
 const duration=(await db.query("SELECT extract(epoch FROM expires_at-created_at)::int seconds FROM dosely_private.employee_invitations WHERE id=$1",[data.invitationId])).rows[0].seconds;
 assert.equal(duration,900);
 const approve={targetId:data.invitationId,password:pw};
 assert.equal((await http("owner","POST","employees/approve",approve)).status,409);
 const act=await http(null,"POST","enrollment/activate",{email,password:pw,code:data.invitationCode});assert.equal(act.status,202,await act.text());
 assert.equal((await execute(driver,newUser,{method:"GET",path:"/api/auth/me"})).status,403);
 const pending=await ok("owner","GET","employees");assert.equal(pending.snapshot.invitations.find(i=>i.id===data.invitationId).status,"awaiting_approval");
 const alerts=await ok("owner","GET","alerts",{},{kind:"approvals"});assert.equal(alerts.counts.approvals,1);assert.equal(alerts.rows[0].email,email);
 const staff=await ok("staff","GET","alerts");assert.equal(staff.counts.approvals,undefined);
 await reject("staff","GET","alerts",{},{kind:"approvals"});
 assert.equal((await http("staff","POST","employees/approve",approve)).status,403);
 assert.equal((await http("owner","POST","employees/approve",{...approve,password:"incorrect-password-long"})).status,403);
 // Expiry affects the code, not an already verified approval request.
 await db.query("UPDATE dosely_private.employee_invitations SET expires_at=now()-interval '1 minute' WHERE id=$1",[data.invitationId]);
 const approved=await http("owner","POST","employees/approve",approve),result=await approved.json();assert.equal(approved.status,200,JSON.stringify(result));
 assert.ok(result.snapshot.activity.some(x=>x.action==="employee_approved"));
 const me=await execute(driver,newUser,{method:"GET",path:"/api/auth/me"});assert.equal(me.status,200);assert.equal(me.body.user.role,"staff");
 assert.equal((await ok("owner","GET","alerts")).counts.approvals,0);
 assert.equal((await http("owner","POST","employees/approve",approve)).status,409);
 await db.exec("SET ROLE authenticated");try{await assert.rejects(()=>db.query("SELECT public.accept_employee_invite($1)",[services.inviteHash(email,data.invitationCode,inviteSecret)]),/permission denied/);}finally{await db.exec("RESET ROLE");}
});
test("daily and weekly reports, provider retries, deduplication and scoped owner settings",async()=>{
 const settings={version:0,active:true,daily_enabled:true,weekly_enabled:true,daily_time:"23:30",weekly_time:"23:30",weekly_day:0};
 assert.equal(services.nextCutoff(Date.parse("2026-12-26T10:00:00Z"),"23:30"),"2026-12-26T23:30:00.000Z");
 const opts={verifiedOwnerId:u.owner,mailConfig:cfg};
 await reject("staff","GET","notifications");
 const saved=await ok("owner","PUT","notifications/settings",settings,{},opts);assert.equal(saved.settings.daily_time,"23:30");
 const now=Date.now(),cutoff=new Date(now-1000).toISOString();
 await db.query("UPDATE dosely_data.email_report_settings SET daily_next=$1,weekly_next=$1 WHERE membership_id=$2",[cutoff,m.owner]);
 const sent=[];const send=async(p,id)=>{sent.push({p,id});return "provider-"+id;};
 assert.equal(await services.runReports(driver,{cfg,send,now}),2);
 assert.equal(await services.runReports(driver,{cfg,send,now:now+1000}),0);
 assert.equal(sent.length,2);assert.match(sent[0].p.text,/Net sales:/);assert.ok(sent.some(x=>x.p.subject.includes("Weekly")));
 const r=await ok("owner","POST","notifications/send",{kind:"test",requestId:randomUUID()},{},opts);
 assert.equal(await services.runReports(driver,{cfg,send:async()=>{throw new mail.MailError("temporary",true)},now:Date.now()+1000}),0);
 assert.equal(await services.runReports(driver,{cfg,send,now:Date.now()+130000}),1);
 assert.equal(await services.runReports(driver,{cfg,send,now:Date.now()+140000}),0);
 assert.equal(sent.at(-1).id,r.id);
 assert.equal((await ok("owner","GET","notifications",{}, {},opts)).latestDelivery.status,"accepted");
});
test("encrypted snapshots verify, wrong passphrases reject, exports are scoped, automatic backups deduplicate",async()=>{
 await reject("staff","POST","backups/download",{passphrase:"testing-passphrase-long"});
 const b=await ok("owner","POST","backups/download",{passphrase:"testing-passphrase-long"},{},{verifiedOwnerId:u.owner});
 const snap=backup.openBackup(b.file,"testing-passphrase-long");assert.equal(snap.workspace.id,w);assert.ok(b.summary.sales>0);assert.ok(snap.tables.business_sales.length>0);
 assert.throws(()=>backup.openBackup(b.file,"wrong-testing-passphrase"));
 for(const type of ["sales","stock","expenses","suppliers"]){const data=await ok("owner","POST","backups/export",{type});assert.ok(data.csv.includes("\r\n"));}
 const map=new Map(),storage={exists:async n=>map.has(n),put:async(n,b)=>map.set(n,b),list:async()=>[...map.keys()],remove:async n=>map.delete(n)};
 const key="a".repeat(64);
 assert.equal(await backup.autoBackup(driver,storage,key),true);assert.equal(await backup.autoBackup(driver,storage,key),false);
 assert.equal(backup.openBackup([...map.values()][0],key).workspace.id,w);
 const fn=createJobsHandler({secret:"x".repeat(40),driver,mailConfig:cfg,storage,backupKey:key});
 assert.equal((await fn(new Request("https://test.invalid",{method:"POST"}))).status,401);
 assert.equal((await fn(new Request("https://test.invalid",{method:"POST",headers:{"Authorization":"Bearer "+"x".repeat(40),"Content-Type":"application/json"},body:'{"kind":"backup"}'}))).status,200);
});
test("combined fresh install binds exactly one confirmed owner and restore plan imports into empty matching staging only",async()=>{
 const staging=new PGlite();await staging.waitReady;
 try{
  await staging.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,email text UNIQUE,email_confirmed_at timestamptz,raw_user_meta_data jsonb DEFAULT '{}'::jsonb); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid$$; GRANT USAGE ON SCHEMA auth TO anon,authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;");
  const original=fs.readFileSync(path.join(dir,"setup/01-fresh-cloud.sql"),"utf8");
  // Fresh owner bootstrap uses the authenticated owner id and never creates a password.
  const fresh=original.replace("REPLACE_OWNER_EMAIL","owner@example.invalid").replace("REPLACE_PHARMACY_NAME","Test Pharmacy").replace("REPLACE_OWNER_FULL_NAME","Test owner");
  await staging.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())",[u.owner,"owner@example.invalid"]);
  await staging.exec(fresh);
  assert.equal((await staging.query("SELECT count(*)::int n FROM dosely_data.workspaces")).rows[0].n,1);
  const snap=await services.txWork(driver,d=>backup.snapshot(d));
  const parsed=JSON.parse(snap.body),restore=require("../cloud-core/restorePlan.cjs");
  // A new workspace has a different ID; refuse it before any write.
  await assert.rejects(()=>staging.exec(restore.plan(parsed)),/identical bound workspace/);await staging.exec("ROLLBACK");
  // Exercise restore on a clean destination with explicitly provisioned
  // original workspace/users/memberships, never by modifying production.
  // Use a second in-memory database because the immutable live workspace
  // cannot be switched.
  const restoreDb=new PGlite();await restoreDb.waitReady;
  try{
   await restoreDb.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,email text UNIQUE,email_confirmed_at timestamptz,raw_user_meta_data jsonb DEFAULT '{}'::jsonb); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid$$; GRANT USAGE ON SCHEMA auth TO anon,authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;");
   for(const name of fs.readdirSync(path.join(dir,"tests/account-fixtures")).sort())await restoreDb.exec(fs.readFileSync(path.join(dir,"tests/account-fixtures",name),"utf8"));
   await restoreDb.query("INSERT INTO public.workspaces(id,name) VALUES($1,$2)",[w,parsed.workspace.name]);await restoreDb.query("INSERT INTO public.workspace_settings(workspace_id) VALUES($1)",[w]);
   for(const record of parsed.tables.users){const x=JSON.parse(record);await restoreDb.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())",[x.id,x.email]);await restoreDb.query("INSERT INTO public.profiles(id,full_name) VALUES($1,$2)",[x.id,x.full_name]);}
   for(const record of parsed.tables.memberships){const x=JSON.parse(record);await restoreDb.query("INSERT INTO public.memberships(id,workspace_id,user_id,employee_id,role,status) VALUES($1,$2,$3,$4,$5,$6)",[x.id,x.workspace_id,x.user_id,x.employee_id,x.role,x.status]);}
   for(const name of fs.readdirSync(path.join(dir,"supabase/migrations")).sort()){if(name.startsWith("008"))await restoreDb.query("SELECT dosely_data.bind_pharmacy($1,$2)",[w,u.owner]);await restoreDb.exec(fs.readFileSync(path.join(dir,"supabase/migrations",name),"utf8"));}
   await restoreDb.exec(restore.plan(parsed));
   assert.equal((await restoreDb.query("SELECT count(*)::int n FROM dosely_data.business_sales")).rows[0].n,parsed.tables.business_sales.length);
   assert.equal((await restoreDb.query("SELECT count(*)::int n FROM dosely_data.catalogue_batches")).rows[0].n,parsed.tables.catalogue_batches.length);
   await assert.rejects(()=>restoreDb.exec(restore.plan(parsed)),/not empty/);await restoreDb.exec("ROLLBACK");
  }finally{await restoreDb.close();}
 }finally{await staging.close();}
});
test("owner profile edits require current password, retain identity and update the pharmacy directory",async()=>{
 const before=await ok("owner","GET","profile"),opts={verifiedOwnerId:u.owner};
 assert.equal(before.profile.fullName,"Test owner");
 const draft={...before.profile,fullName:"Updated Owner",personalPhone:"+233 20 123 4567",pharmacyName:"Updated Pharmacy",pharmacyEmail:"contact@example.invalid",pharmacyPhone:"+233 30 123 4567",pharmacyAddress:"Accra, Ghana",version:before.version,reason:"Update profile records"};
 for(const role of ["staff","manager","outside"]){await reject(role,"GET","profile");await reject(role,"PUT","profile",draft);}
 await reject("owner","PUT","profile",{...draft,verifiedOwnerId:u.owner});
 assert.equal((await req("owner","PUT","profile",{...draft,pharmacyEmail:"invalid"},{},opts)).status,400);
 assert.equal((await req("owner","PUT","profile",{...draft,reason:undefined},{},opts)).status,400);
 const pw="test-owner-password-long";
 const auth={verify:async()=>({id:u.owner,email:"owner@example.invalid",email_confirmed_at:new Date().toISOString()}),reauthenticate:async(e,p,id)=>e==="owner@example.invalid"&&p===pw&&id===u.owner};
 const handler=createHandler({driver,auth,origin:"https://app.example.invalid",mailConfig:cfg});
 const put=body=>handler(new Request("https://test.invalid/functions/v1/dosely-api/api/profile",{method:"PUT",headers:{origin:"https://app.example.invalid","Content-Type":"application/json",Authorization:"Bearer verified-token-example-owner"},body:JSON.stringify(body)}));
 assert.equal((await put({...draft,password:"incorrect-password-long",verifiedOwnerId:u.owner})).status,403);
 const r=await put({...draft,password:pw,role:"manager",userId:u.staff});const saved=await r.json();assert.equal(r.status,200,JSON.stringify(saved));
 assert.deepEqual(saved.profile,Object.fromEntries(Object.keys(before.profile).map(k=>[k,draft[k]])));
 assert.notEqual(saved.version,before.version);
 assert.equal((await req("owner","PUT","profile",draft,{},opts)).status,409);
 assert.equal((await ok("owner","GET","profile")).profile.pharmacyEmail,draft.pharmacyEmail);
 const me=await ok("owner","GET","auth/me"),staff=await ok("staff","GET","auth/me");
 assert.equal(me.user.id,u.owner);assert.equal(me.user.role,"owner");assert.equal(me.user.email,"owner@example.invalid");
 assert.equal(me.user.fullName,draft.fullName);assert.equal(me.workspace.id,w);assert.equal(me.workspace.name,draft.pharmacyName);
 assert.equal(staff.workspace.name,draft.pharmacyName);assert.equal(staff.user.fullName,"Test staff");
 const row=(await db.query("SELECT p.full_name,p.phone,w.name,w.email,w.phone AS pharmacy_phone,w.address FROM public.profiles p CROSS JOIN public.workspaces w WHERE p.id=$1 AND w.id=$2",[u.owner,w])).rows[0];
 assert.deepEqual(row,{full_name:draft.fullName,phone:draft.personalPhone,name:draft.pharmacyName,email:draft.pharmacyEmail,pharmacy_phone:draft.pharmacyPhone,address:draft.pharmacyAddress});
 assert.equal((await db.query("SELECT email FROM auth.users WHERE id=$1",[u.owner])).rows[0].email,"owner@example.invalid");
 const audit=(await db.query("SELECT * FROM dosely_data.security_events WHERE event_type='profile_updated'")).rows;
 assert.equal(audit.length,1);assert.ok(JSON.stringify(audit[0]).includes("changedFields"));assert.ok(JSON.stringify(audit[0]).includes(draft.reason));assert.ok(!JSON.stringify(audit[0]).includes(pw));assert.ok(!JSON.stringify(audit[0]).includes(draft.pharmacyEmail));
 for(const role of ["anon","authenticated","service_role","dosely_backend"]){
  await db.exec("SET ROLE "+role);
  try{await assert.rejects(()=>db.query("SELECT dosely_data.update_owner_profile($1::uuid,$2,$3,$4,$5,$6,$7)",[u.staff,"Invalid User","","Other Pharmacy","","",""]),/permission denied|Active owner required/);}
  finally{await db.exec("RESET ROLE");}
 }
});
test("invitation payload binds as text before jsonb to avoid hosted Postgres.js double encoding",async()=>{
 const email="hosted-invitation@example.invalid",pw="test-owner-password-long";
 // Model the hosted driver's serialization of an already encoded JSON string
 // when PostgreSQL describes its parameter as jsonb. PGlite does not do that.
 let calls=0;
 const hostedDriver={transaction:fn=>db.transaction(tx=>fn({query:async(sql,args)=>{
  if(sql.includes("dosely_data.employee_action(")){
   calls++;
   if(sql.includes("$3::jsonb"))args=[...args.slice(0,2),JSON.stringify(args[2])];
   else assert.match(sql,/\$3::text::jsonb/);
  }
  return tx.query(sql,args);
 }})),onError:e=>{err=e;}};
 const auth={verify:async()=>({id:u.owner,email:"owner@example.invalid",email_confirmed_at:new Date().toISOString()}),reauthenticate:async(e,p,id)=>p===pw&&id===u.owner};
 const handler=createHandler({driver:hostedDriver,auth,origin:"https://app.example.invalid",mailConfig:cfg,inviteSecret,send:async()=>{throw new Error("provider unavailable");}});
 const invite=async(password)=>handler(new Request("https://test.invalid/functions/v1/dosely-api/api/employees/invite",{method:"POST",headers:{origin:"https://app.example.invalid","Content-Type":"application/json",Authorization:"Bearer verified-token-example-owner"},body:JSON.stringify({fullName:"Hosted Employee",email,role:"staff",password})}));
 const wrong=await invite("incorrect-password-long");assert.equal(wrong.status,403);
 assert.equal(calls,0);
 const r=await invite(pw),body=await r.json();
 assert.equal(r.status,201,JSON.stringify(body));assert.equal(calls,1);
 assert.match(body.invitationCode,/^\d{6}$/);assert.match(body.warning,/email delivery is not confirmed/i);
 assert.equal(body.snapshot.invitations.find(x=>x.id===body.invitationId).email,email);
 assert.ok(body.snapshot.activity.some(x=>x.action==="employee_invited"&&x.reason==="New employee invitation"));
 assert.equal((await req("owner","POST","employees/cancel",{targetId:body.invitationId},{},{verifiedOwnerId:u.owner})).status,400);
 assert.equal((await req("owner","POST","employees/update",{targetId:m.staff,role:"manager",fullName:"Test staff",status:"active"},{},{verifiedOwnerId:u.owner})).status,400);
 assert.equal((await invite(pw)).status,409);
});

test("new catalogue, supplier and customer records have automatic audit reasons; edits must supply a reason",async()=>{
 const c=(await ok("owner","POST","catalogue/categories",{name:"Reason-free category"})).categories.find(x=>x.name==="Reason-free category");
 const cp={name:"Renamed category",archived:0,version:c.version};
 await reject("owner","PUT","catalogue/categories/"+c.id,cp,{},400);
 await ok("owner","PUT","catalogue/categories/"+c.id,{...cp,reason:"Update category name"});
 const data=await ok("owner","POST","catalogue/items",{productName:"Reason-free product",categoryId:c.id,cost:"20",markup:"25",pricingMode:"auto",openingQuantity:2,expiryPolicy:"none",lowStockThreshold:1});
 const i=data.items.find(x=>x.product_name==="Reason-free product");
 const v=await ok("owner","POST","catalogue/items",{productId:i.product_id,productVersion:i.product_version,variant:"Large",cost:"20",markup:"25",pricingMode:"auto",openingQuantity:0,expiryPolicy:"none",lowStockThreshold:1});
 assert.ok(v.items.some(x=>x.product_id===i.product_id&&x.variant==="Large"));
 await ok("manager","POST","catalogue/items/"+i.id+"/stock",{kind:"receipt",quantity:3,version:i.version,unitCost:"20",expiryPolicy:"none"});
 const updated=await find(i.id);
 const adj={kind:"adjustment",quantity:1,version:updated.version,batchId:updated.batches[0].id};
 await reject("owner","POST","catalogue/items/"+i.id+"/stock",adj,{},400);
 await ok("owner","POST","catalogue/items/"+i.id+"/stock",{...adj,reason:"Physical stock count"});
 const audit=(await db.query("SELECT action,reason FROM dosely_data.catalogue_audit WHERE workspace_id=$1 AND entity_id=$2",[w,c.id])).rows;
 assert.ok(audit.some(x=>x.action==="category_created"&&x.reason==="New category"));
 assert.ok(audit.some(x=>x.action==="category_updated"&&x.reason==="Update category name"));
 const history=await ok("owner","GET","catalogue/items/"+i.id+"/history");assert.equal(history.lastRestock.reason,"Restock");
 const sp=(await ok("owner","POST","procurement/suppliers",{name:"Reason-free supplier"})).supplier;
 const sb={name:"Edited supplier",version:sp.version,archived:0};
 await reject("owner","PUT","procurement/suppliers/"+sp.id,sb,{},400);
 await ok("owner","PUT","procurement/suppliers/"+sp.id,{...sb,reason:"Supplier renamed"});
 const sh=await ok("owner","GET","procurement/suppliers/"+sp.id);
 assert.ok(sh.events.some(x=>x.action==="created"&&x.reason==="New supplier"));
 assert.ok(sh.events.some(x=>x.action==="updated"&&x.reason==="Supplier renamed"));
 const cu=(await ok("owner","POST","operations/customers",{name:"Reason-free customer"})).customer;
 const cb={name:"Edited customer",version:cu.version,archived:false};
 await reject("owner","PUT","operations/customers/"+cu.id,cb,{},400);
 await ok("owner","PUT","operations/customers/"+cu.id,{...cb,reason:"Correct spelling"});
 const ch=await ok("owner","GET","operations/customers/"+cu.id);
 assert.ok(ch.events.some(x=>x.action==="Customer registered"&&x.reason==="New customer"));
 assert.ok(ch.events.some(x=>x.action==="Customer updated"&&x.reason==="Correct spelling"));
});

test("expired codes cannot create requests and rejecting a verified request blocks access",async()=>{
 const opts={verifiedOwnerId:u.owner,inviteSecret},email="expiry-rejection@example.invalid",uid=randomUUID();
 const first=await ok("owner","POST","employees/invite",{fullName:"Pending Staff",email,role:"staff"},{},opts);
 await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())",[uid,email]);
 const h=services.inviteHash(email,first.invitationCode,inviteSecret);
 await db.query("UPDATE dosely_private.employee_invitations SET expires_at=now()-interval '1 minute' WHERE id=$1",[first.invitationId]);
 assert.equal(await services.invited(driver,email,first.invitationCode,inviteSecret),null);
 await assert.rejects(()=>services.txWork(driver,d=>d.prepare("SELECT dosely_data.activate_invited(?::uuid,?) result").get(uid,h)),/expired/);
 const next=await ok("owner","POST","employees/invite",{fullName:"Pending Staff",email,role:"staff"},{},opts);
 const newHash=services.inviteHash(email,next.invitationCode,inviteSecret);
 await services.txWork(driver,d=>d.prepare("SELECT dosely_data.activate_invited(?::uuid,?) result").get(uid,newHash));
 const rejected=await ok("owner","POST","employees/cancel",{targetId:next.invitationId,reason:"Not authorized"},{},opts);
 assert.equal(rejected.snapshot.invitations.find(i=>i.id===next.invitationId).status,"cancelled");
 assert.ok(rejected.snapshot.activity.some(a=>a.action==="invitation_rejected"));
 assert.equal((await execute(driver,uid,{method:"GET",path:"/api/auth/me"})).status,403);
 assert.equal((await ok("owner","GET","alerts")).counts.approvals,0);
});

test("public email verification waits for approval; private invitations grant only assigned role, and owner codes stay private",async()=>{
 // Test the actual generated Edge bundle, not just the source modules.
 const {default:bundle}=await import("../supabase/functions/_shared/core.mjs"),{createHandler}=bundle,svc=bundle;
 await db.query("DELETE FROM dosely_data.confirmation_limits WHERE scope=$1",["confirm:"+u.owner]);
 const password="Correct-password-12345",secret="ab".repeat(32),origin="https://dosely.dev",sent=[],identities=new Map(),links=new Map(),sessions=new Map();
 const auth={
  verify:async token=>{
   const userId=token==="x".repeat(32)?u.owner:sessions.get(token);
   if(!userId)return null;
   return (await db.query("SELECT id,email,email_confirmed_at FROM auth.users WHERE id=$1",[userId])).rows[0];
  },
  reauthenticate:async(email,pw,id)=>pw===password&&id===u.owner,
  enrollmentIdentity:async(email)=>{
   let id=identities.get(email);if(!id){id=randomUUID();identities.set(email,id);await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)",[id,email]);}
   const tokenHash=svc.hash(email+randomUUID());links.set(tokenHash,id);return {id,tokenHash,verified:false};
  },
  confirmEnrollment:async key=>{const id=links.get(key);if(!id)return null;links.delete(key);await db.query("UPDATE auth.users SET email_confirmed_at=now() WHERE id=$1",[id]);return id;}
 };
 const handler=createHandler({driver,auth,origin,publicOrigin:origin,inviteSecret:secret,mailConfig:{ready:true,from:"reports@dosely.dev"},send:async p=>{sent.push(p);return "sent";}});
 const call=async(path,body,owner=false)=>{
  const r=await handler(new Request(origin+"/api/"+path,{method:"POST",headers:{"content-type":"application/json",...(owner?{authorization:"Bearer "+"x".repeat(32)}:{})},body:JSON.stringify(body)}));
  return {status:r.status,body:await r.json()};
 };
 const session=async id=>{
  const token=svc.hash(id);sessions.set(token,id);
  const r=await handler(new Request(origin+"/functions/v1/dosely-api/api/auth/me",{headers:{authorization:"Bearer "+token}}));
  return {status:r.status,body:await r.json()};
 };
 const release=await handler(new Request(origin+"/functions/v1/dosely-api/api/release"));
 assert.equal(release.status,200);assert.deepEqual(await release.json(),{release:"bulk-restock-016",ready:true,schema:{alert_reads:true,enrollment:true,approval_recovery:true,enrollment_status:true,bulk_restock:true}});
 const payload=email=>({email,password,fullName:"New Person",phone:"+233201234567"});
 const verification=()=>sent.at(-1).text.match(/https:\/\/dosely\.dev\/#verify=([a-f0-9]{64})/)[1];
 const invite=()=>sent.at(-1).text.match(/https:\/\/dosely\.dev\/#invite=([a-f0-9]{64})/)[1];
 const applicant="public-new@example.invalid";
 assert.equal((await call("enrollment/signup",{...payload(applicant),role:"owner"})).status,400);
 assert.equal((await call("enrollment/signup",payload(applicant))).status,202);
 const applicantId=identities.get(applicant);
 assert.equal((await execute(driver,applicantId,{method:"GET",path:"/api/auth/me"})).status,403);
 assert.equal((await session(applicantId)).body.code,"EMAIL_NOT_VERIFIED");
 assert.equal((await ok("owner","GET","alerts")).counts.approvals,0);
 const verified=await call("enrollment/confirm",{tokenHash:verification()});assert.equal(verified.status,200);assert.match(verified.body.message,/waiting for owner approval/);assert.equal(verified.body.enrollmentStatus,"awaiting_approval");
 assert.equal((await session(applicantId)).body.code,"ENROLLMENT_AWAITING_APPROVAL");
 const consumed=await call("enrollment/confirm",{tokenHash:verification()});
 assert.equal(consumed.status,400);assert.equal(consumed.body.code,"INVALID_VERIFICATION_LINK");
 assert.equal((await execute(driver,applicantId,{method:"GET",path:"/api/auth/me"})).status,403);
 const pending=await ok("owner","GET","alerts",{},{kind:"approvals"});const row=pending.rows.find(x=>x.email===applicant);assert.equal(row.phone,"+233201234567");
 const read=await ok("owner","POST","alerts/read",{kind:"approvals",page:1,key:row.alert_key,read:true});
 assert.equal(read.unreadCounts.approvals,0);assert.equal(read.counts.approvals,1);
 assert.equal((await ok("owner","GET","employees")).snapshot.invitations.find(x=>x.id===row.id).status,"awaiting_approval");
 assert.equal((await call("employees/approve",{password,targetId:row.id,role:"owner"},true)).status,400);
 assert.equal((await call("employees/approve",{password,targetId:row.id,role:"manager"},true)).status,200);
 assert.equal((await session(applicantId)).body.user.role,"manager");
 assert.equal((await execute(driver,applicantId,{method:"GET",path:"/api/employees"})).status,403);
 // Public applicant: Auth confirmation succeeds, but the Edge completion call
 // never reaches the server. Owner sees the recovered request without a retry.
 const lost="public-recovery@example.invalid";
 assert.equal((await call("enrollment/signup",payload(lost))).status,202);
 const lostId=identities.get(lost);
 // Provider returned an identity, but the authoritative database has not confirmed it.
 const originalConfirm=auth.confirmEnrollment;
 auth.confirmEnrollment=async()=>lostId;
 const notVerified=await call("enrollment/confirm",{tokenHash:verification()});
 assert.equal(notVerified.status,409);assert.equal(notVerified.body.code,"EMAIL_NOT_VERIFIED");
 auth.confirmEnrollment=originalConfirm;
 assert.equal((await ok("owner","GET","employees")).snapshot.invitations.some(x=>x.email===lost),false);
 await auth.confirmEnrollment(verification());
 // Independent stock failure must not hide the approval queue or bell.
 const brokenDriver={transaction:fn=>db.transaction(tx=>fn({query:(sql,args)=>sql.includes("FROM business_refunds r JOIN business_sales")?tx.query("SELECT * FROM dosely_data.nonexistent_alert_test"):tx.query(sql,args)}))};
 const partial=await execute(brokenDriver,u.owner,{method:"GET",path:"/api/alerts",query:{kind:"approvals"}});
 assert.equal(partial.status,200);assert.equal(partial.body.counts.approvals,1);assert.equal(partial.body.unreadCounts.approvals,1);assert.match(partial.body.errors.refunds,/42P01/);
 const recovered=(await ok("owner","GET","employees")).snapshot.invitations.find(x=>x.email===lost);
 assert.equal(recovered.status,"awaiting_approval");
 assert.equal((await session(lostId)).status,401);assert.equal((await session(lostId)).body.code,"ENROLLMENT_AWAITING_APPROVAL");
 assert.equal((await call("employees/approve",{password,targetId:recovered.id,role:"staff"},true)).status,200);
 assert.equal((await session(lostId)).body.user.role,"staff");
 assert.equal((await execute(driver,lostId,{method:"GET",path:"/api/employees"})).status,403);
 // Verified Auth user with no signup record cannot be silently enrolled.
 const unattached=randomUUID();await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())",[unattached,"not-an-applicant@example.invalid"]);
 assert.equal((await session(unattached)).status,401);assert.equal((await session(unattached)).body.code,"ENROLLMENT_NONE");
 assert.equal((await ok("owner","GET","employees")).snapshot.invitations.some(x=>x.email==="not-an-applicant@example.invalid"),false);
 const staffEmail="direct-new@example.invalid";
 const staffInvite=await call("employees/direct-invite",{password,email:staffEmail,role:"staff"},true);
 assert.equal(staffInvite.status,201);assert.equal(staffInvite.body.invitationCode,undefined);assert.equal(staffInvite.body.privateToken,undefined);
 const token=invite();
 assert.equal((await call("enrollment/signup",{...payload("different@example.invalid"),invite:token})).status,400);
 assert.equal((await call("enrollment/signup",{...payload(staffEmail),invite:token})).status,202);
 const staffId=identities.get(staffEmail);assert.equal((await execute(driver,staffId,{method:"GET",path:"/api/auth/me"})).status,403);
 const staffVerified=await call("enrollment/confirm",{tokenHash:verification()});
 assert.equal(staffVerified.status,200);assert.equal(staffVerified.body.enrollmentStatus,"active");
 assert.equal((await session(staffId)).body.user.role,"staff");
 const managerEmail="private-manager@example.invalid";
 assert.equal((await call("employees/direct-invite",{password,email:managerEmail,role:"manager"},true)).status,201);
 const managerToken=invite();
 assert.equal((await call("enrollment/signup",{...payload(managerEmail),invite:managerToken,role:"owner"})).status,400);
 assert.equal((await call("enrollment/signup",{...payload(managerEmail),invite:managerToken})).status,202);
 assert.equal((await call("enrollment/confirm",{tokenHash:verification()})).status,200);
 assert.equal((await session(identities.get(managerEmail))).body.user.role,"manager");
 assert.equal((await ok("owner","GET","alerts")).counts.approvals,0);
 const ownerEmail="coowner-new@example.invalid";
 const ownerInvite=await call("employees/direct-invite",{password,email:ownerEmail,role:"owner"},true);
 assert.equal(ownerInvite.status,201);assert.match(ownerInvite.body.invitationCode,/^\d{6}$/);assert.ok(!sent.at(-1).text.includes("Invitation code:"));assert.ok(!sent.at(-1).text.includes("code: "+ownerInvite.body.invitationCode));
 const ownerToken=invite();
 assert.equal((await call("enrollment/signup",{...payload(ownerEmail),invite:ownerToken})).status,400);
 const wrong=ownerInvite.body.invitationCode==="000000"?"111111":"000000";
 assert.equal((await call("enrollment/signup",{...payload(ownerEmail),invite:ownerToken,code:wrong})).status,400);
 assert.equal((await call("enrollment/signup",{...payload(ownerEmail),invite:ownerToken,code:ownerInvite.body.invitationCode})).status,202);
 const id=identities.get(ownerEmail);
 assert.equal((await call("enrollment/confirm",{tokenHash:verification()})).status,200);
 assert.equal((await session(id)).body.user.role,"owner");
 assert.equal((await execute(driver,id,{method:"GET",path:"/api/employees"})).status,200);
 const expiredEmail="expired-owner@example.invalid";
 const exp=await call("employees/direct-invite",{password,email:expiredEmail,role:"owner"},true);
 assert.equal(exp.status,201);const expiredToken=invite();
 await db.query("UPDATE dosely_private.employee_invitations SET expires_at=now()-interval '1 minute' WHERE email=$1",[expiredEmail]);
 assert.equal((await call("enrollment/signup",{...payload(expiredEmail),invite:expiredToken,code:exp.body.invitationCode})).status,400);
 assert.equal(identities.has(expiredEmail),false);
 await reject("staff","POST","alerts/read",{kind:"approvals",page:1,key:row.alert_key,read:true});
 const stock=await ok("owner","GET","alerts",{},{kind:"stock"});
 const stockRow=stock.rows[0];assert.ok(stockRow);
 const seen=await ok("owner","POST","alerts/read",{kind:"stock",page:1,key:stockRow.alert_key,read:true});
 assert.equal(seen.rows.find(x=>x.alert_key===stockRow.alert_key).is_read,true);
 const coowner=await execute(driver,id,{method:"GET",path:"/api/alerts",query:{kind:"stock"}});
 assert.equal(coowner.body.rows.find(x=>x.alert_key===stockRow.alert_key).is_read,false);
 const unread=await ok("owner","POST","alerts/read",{kind:"stock",page:1,key:stockRow.alert_key,read:false});
 assert.equal(unread.rows.find(x=>x.alert_key===stockRow.alert_key).is_read,false);
});

test("cloud inventory requires an explicit active category, uses the persisted fixed markup, and shares committed data with other authorized accounts",async()=>{
 const before=await ok("owner","GET","catalogue");
 assert.equal(before.storage,"cloud");
 const category=(await ok("owner","POST","catalogue/categories",{name:"Explicit selection test"})).categories.find(c=>c.name==="Explicit selection test");
 const pref=(await ok("owner","GET","catalogue")).preferences;
 await reject("manager","PUT","catalogue/preferences",{defaultMarkup:"40",version:pref.version,reason:"Not authorized"},{},403);
 const updated=await ok("owner","PUT","catalogue/preferences",{defaultMarkup:"35",version:pref.version,reason:"Set standard pricing"});
 const version=updated.preferences.version;
 assert.equal((await ok("manager","GET","catalogue")).preferences.default_markup_bps,3500);
 const oldItem=before.items.find(i=>i.pricing_mode==="auto");
 assert.equal((await find(oldItem.id)).price_minor,oldItem.price_minor);
 const details={productName:"Fixed default cloud test",cost:"25",pricingMode:"auto",openingQuantity:2,expiryPolicy:"none",lowStockThreshold:1,markupPreferenceVersion:version};
 for(const categoryId of ["",null,"not-a-category",undefined]){
  const r=await req("owner","POST","catalogue/items",{...details,categoryId});
  assert.equal(r.status,400);assert.match(r.body.message,/Select .*category/);
 }
 assert.ok(!(await ok("owner","GET","catalogue")).products.some(p=>p.name===details.productName));
 await reject("manager","POST","catalogue/items",{...details,categoryId:category.id,markup:"20"},{},409);
 await reject("manager","POST","catalogue/items",{...details,categoryId:category.id,markupPreferenceVersion:version-1},{},409);
 const revBefore=(await ok("manager","GET","shared/status")).revision;
 const saved=await ok("owner","POST","catalogue/items",{...details,categoryId:category.id});
 const created=saved.items.find(i=>i.product_name===details.productName);
 assert.equal(created.markup_bps,3500);assert.equal(created.price_minor,3400);
 const manager=await ok("manager","GET","catalogue");
 assert.deepEqual(manager.items.find(i=>i.id===created.id),created);
 assert.ok((await ok("manager","GET","shared/status")).revision>revBefore);
 const variant=await ok("manager","POST","catalogue/items",{...details,productName:undefined,productId:created.product_id,productVersion:created.product_version,variant:"Large"});
 assert.equal(variant.items.find(i=>i.product_id===created.product_id&&i.variant==="Large").markup_bps,3500);
 const manual=await ok("owner","POST","catalogue/items",{...details,categoryId:category.id,productName:"Fixed default manual exception",pricingMode:"manual",manualPrice:"39.50"});
 assert.equal(manual.items.find(i=>i.product_name==="Fixed default manual exception").price_minor,3950);
});

test("bulk restock: exact matches only, persistent attention, duplicate protection, separate batches and authorized audited receipts",async()=>{
 const well=await item("Well Baby",4,{expiryPolicy:"dated",expiryDate:date(100),variant:"150 ml",pricingMode:"manual",manualPrice:"25"});
 const otherItem=await item("Bulk Other",2,{expiryPolicy:"none",pricingMode:"manual",manualPrice:"25"});
 const base="catalogue/restock-imports";
 const ref="DELIVERY-"+randomUUID();
 const row=(line,extra={})=>({line_reference:String(line),product_name:well.product_name,category:well.category_name,variant:well.variant,sku:well.sku,quantity:"5",unit_cost:"12.50",expiry_date:date(200),supplier:"",shelf_location:"",...extra});
 const rows=[row(1),row(2,{expiry_date:date(250)}),row(3,{product_name:"Baby Well",sku:"",quantity:"2"}),row(4),row(5,{quantity:"-3"}),row(6,{product_name:"Not in catalogue",sku:""}),row(7,{product_name:otherItem.product_name,variant:"",sku:otherItem.sku,expiry_date:"",quantity:"3"}),row(8,{category:"Wrong category"}),row(9,{expiry_date:"2025-02-30"}),row(10,{supplier:"Unlisted supplier"})];
 const body={deliveryReference:ref,filename:"test.csv",rows};
 const initial=await ok("owner","POST",base,body),d=initial.delivery;
 assert.deepEqual(d.rows.map(r=>r.status),["ready","ready","attention","attention","attention","attention","ready","attention","attention","attention"]);
 assert.ok(d.rows[2].suggestions.some(i=>i.id===well.id));
 assert.equal((await find(well.id)).available,4);
 await reject("staff","GET",base);await reject("outside","POST",base,body);
 const manager=(await ok("owner","GET","shared/permissions")).employees.find(x=>x.id===m.manager);
 await ok("owner","PUT","shared/permissions/"+m.manager,{allowed:manager.allowed.filter(p=>p!=="stock"),reason:"Test restricted stock access",version:manager.version},{},{verifiedOwnerId:u.owner});
 await reject("manager","GET",base);await reject("manager","GET",base+"/attention");
 await ok("owner","PUT","shared/permissions/"+m.manager,{allowed:manager.allowed,reason:"Restore stock access",version:manager.version+1},{},{verifiedOwnerId:u.owner});
 for(const role of ["anon","authenticated","service_role"]){
  await db.exec("SET ROLE "+role);try{await assert.rejects(()=>db.query("SELECT * FROM dosely_data.restock_imports"),/permission denied/);}finally{await db.exec("RESET ROLE");}
 }
 assert.equal((await ok("manager","GET",base+"/"+d.id)).delivery.rows.length,10);
 assert.equal((await ok("owner","GET",base)).imports.find(x=>x.id===d.id).attention,7);
 assert.equal((await ok("owner","GET",base+"/attention")).rows.filter(x=>x.delivery_id===d.id).length,7);
 const same=await ok("owner","POST",base,{...body,deliveryReference:ref.toLowerCase(),rows:rows.slice().reverse()});assert.equal(same.existing,true);assert.equal(same.delivery.id,d.id);
 await reject("owner","POST",base,{...body,deliveryReference:ref+"-other"}, {},409);
 const path=base+"/"+d.id+"/apply",ids=d.rows.filter(r=>r.status==="ready").map(r=>r.id);
 await reject("owner","POST",path,{version:d.version,rowIds:[d.rows[2].id]}, {},409);
 const applied=await ok("manager","POST",path,{version:d.version,rowIds:ids});assert.equal(applied.appliedCount,3);
 assert.equal((await find(well.id)).available,14);assert.equal((await find(otherItem.id)).available,5);
 assert.equal((await find(well.id)).batches.filter(b=>[date(200),date(250)].includes(b.expiry_date)).length,2);
 assert.equal((await ok("manager","POST",path,{version:d.version,rowIds:ids})).appliedCount,0);
 assert.equal((await find(well.id)).available,14);
 const correction=await ok("owner","PUT",base+"/"+d.id+"/rows/"+d.rows[2].id,{version:applied.delivery.version,reason:"Checked actual medicine",itemId:well.id,input:d.rows[2].input});
 assert.equal(correction.delivery.rows[2].status,"ready");assert.equal(correction.delivery.rows[2].original.product_name,"Baby Well");
 const second=await ok("owner","POST",path,{version:correction.delivery.version,rowIds:[d.rows[2].id]});assert.equal(second.appliedCount,1);
 assert.equal((await find(well.id)).available,16);
 assert.equal(second.delivery.rows[3].status,"attention");
 const discard=await ok("owner","PUT",base+"/"+d.id+"/rows/"+d.rows[3].id,{version:second.delivery.version,reason:"Duplicate line",discard:true});
 assert.equal(discard.delivery.rows[3].status,"skipped");
 await reject("owner","PUT",base+"/"+d.id+"/rows/"+d.rows[0].id,{version:discard.delivery.version,reason:"Change applied",discard:true},{},409);
 assert.equal((await find(well.id)).available,16);
 const history=await ok("owner","GET","catalogue/items/"+well.id+"/history");assert.ok(history.events.some(e=>e.reason.includes(ref)));
 const snapshot=await services.txWork(driver,d=>backup.snapshot(d));assert.ok(JSON.parse(snapshot.body).tables.restock_imports.length);
});
test("bulk restock blocks duplicate line references and revalidates changed item identity before committing",async()=>{
 const i=await item("Bulk Identity",2,{pricingMode:"manual",manualPrice:"25"});
 const row={line_reference:"1",product_name:i.product_name,category:i.category_name,variant:i.variant,sku:i.sku,quantity:"2",unit_cost:"1",expiry_date:""};
 const base="catalogue/restock-imports";
 const bad=(await ok("owner","POST",base,{deliveryReference:randomUUID(),filename:"duplicate.csv",rows:[row,{...row,quantity:"3"}]})).delivery;
 assert.ok(bad.rows.every(r=>r.status==="attention"));
 const d=(await ok("owner","POST",base,{deliveryReference:randomUUID(),filename:"changed.csv",rows:[row]})).delivery;
 // Simulate the existing item being renamed between preview and apply.
 await db.query("UPDATE dosely_data.catalogue_products SET name='Bulk Renamed' WHERE id=$1",[i.product_id]);
 const r=await ok("owner","POST",base+"/"+d.id+"/apply",{version:d.version,rowIds:[d.rows[0].id]});
 assert.equal(r.appliedCount,0);assert.equal(r.delivery.rows[0].status,"attention");assert.equal((await find(i.id)).available,2);
});
