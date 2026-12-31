"use strict";
const {randomUUID}=require("node:crypto");
const cat=require("./catalogue.cjs"), business=require("./business.cjs"), proc=require("./procurement.cjs"),
 ops=require("./operations.cjs"), sec=require("./sharedSecurity.cjs"), alerts=require("./alerts.cjs");
const {facade}=require("./db.cjs");
const services=require("./cloudServices.cjs"), backup=require("./cloudBackup.cjs");
const mail=require("./emailTransport.cjs"), profile=require("./profile.cjs");
const bulk=require("./restockImport.cjs");
const {CatalogueError}=cat;
const fail=(status,message)=>{throw new CatalogueError(status,message);};
const management=["owner","manager"], all=[...management,"staff"], owner=["owner"];
const routes=[];
function route(method,pattern,roles,fn,status=200){routes.push({method,pattern:new RegExp("^"+pattern+"$"),roles,fn,status});}
const id="([^/]{1,100})";
route("GET","/api/catalogue/pick-items",all,(d,a,r)=>cat.pickItems(d,a));
route("POST","/api/catalogue/pick-plan/"+id,all,(d,a,r,x)=>cat.pickPlan(d,a,x,r.body.quantity));
route("GET","/api/catalogue/restock-imports",management,(d,a,r)=>bulk.list(d,a,r.query));
route("POST","/api/catalogue/restock-imports",management,(d,a,r)=>bulk.create(d,a,r.body),201);
route("GET","/api/catalogue/restock-imports/attention",management,(d,a,r)=>bulk.attention(d,a,r.query));
route("GET","/api/catalogue/restock-imports/"+id,management,async(d,a,r,x)=>({delivery:await bulk.get(d,a,x)}));
route("PUT","/api/catalogue/restock-imports/"+id+"/rows/"+id,management,(d,a,r,x,y)=>bulk.correct(d,a,x,y,r.body));
route("POST","/api/catalogue/restock-imports/"+id+"/apply",management,(d,a,r,x)=>bulk.apply(d,a,x,r.body));
route("GET","/api/catalogue",management,(d,a)=>cat.list(d,a));
route("GET","/api/catalogue/items/"+id+"/history",management,(d,a,r,x)=>cat.itemHistory(d,a,x));
route("POST","/api/catalogue/categories",management,(d,a,r)=>cat.category(d,a,r.body),201);
route("PUT","/api/catalogue/categories/"+id,management,(d,a,r,x)=>cat.category(d,a,r.body,x));
route("POST","/api/catalogue/items",management,(d,a,r)=>cat.createItem(d,a,r.body),201);
route("PUT","/api/catalogue/items/"+id,management,(d,a,r,x)=>cat.updateItem(d,a,x,r.body));
route("PUT","/api/catalogue/preferences",owner,(d,a,r)=>cat.setPreferences(d,a,r.body));
route("POST","/api/catalogue/items/"+id+"/reconcile",owner,(d,a,r,x)=>cat.reconcileCount(d,a,x,r.body));
route("POST","/api/catalogue/items/"+id+"/stock",management,(d,a,r,x)=>cat.stock(d,a,x,r.body));
route("POST","/api/catalogue/remove/"+id+"/"+id,owner,(d,a,r,x,y)=>cat.remove(d,a,x,y,r.body));
route("GET","/api/catalogue/audit",owner,async(d,a)=>({events:await cat.audit(d,a)}));
route("GET","/api/business/summary",all,(d,a,r)=>business.summary(d,a,r.query));
route("GET","/api/business/sales",all,(d,a,r)=>business.sales(d,a,r.query));
route("GET","/api/business/sales/"+id,all,(d,a,r,x)=>business.invoice(d,a,x));
route("POST","/api/business/sales/"+id+"/refund",management,(d,a,r,x)=>business.refundSale(d,a,x,r.body),201);
route("POST","/api/business/sales",all,(d,a,r)=>business.checkout(d,a,r.body),201);
route("GET","/api/business/cash-counts",management,(d,a,r)=>business.cashCounts(d,a,r.query));
route("POST","/api/business/cash-counts",management,(d,a,r)=>business.recordCashCount(d,a,r.body),201);
route("GET","/api/business/daily-sales",management,(d,a,r)=>business.dailySales(d,a,r.query));
route("GET","/api/business/expenses",management,(d,a,r)=>business.expenses(d,a,r.query));
route("POST","/api/business/expenses",management,(d,a,r)=>{if(!r.body.requestId)fail(400,"Reload Dosely before recording an expense.");return business.addExpense(d,a,r.body);},201);
route("GET","/api/procurement/supplier-options",management,(d,a)=>proc.supplierOptions(d,a));
route("GET","/api/procurement/suppliers/"+id+"/spending",management,(d,a,r,x)=>proc.spending(d,a,x,r.query));
route("POST","/api/procurement/suppliers/"+id+"/spending",management,(d,a,r,x)=>proc.recordSpending(d,a,x,r.body),201);
route("GET","/api/procurement/suppliers",management,(d,a,r)=>proc.suppliers(d,a,r.query));
route("POST","/api/procurement/suppliers",management,(d,a,r)=>proc.saveSupplier(d,a,r.body),201);
route("GET","/api/procurement/suppliers/"+id,management,(d,a,r,x)=>proc.supplierDetails(d,a,x));
route("PUT","/api/procurement/suppliers/"+id,management,(d,a,r,x)=>proc.saveSupplier(d,a,r.body,x));
route("GET","/api/procurement/purchases",management,(d,a,r)=>proc.purchases(d,a,r.query));
route("POST","/api/procurement/purchases",management,(d,a,r)=>proc.receive(d,a,r.body),201);
route("GET","/api/procurement/purchases/"+id,management,(d,a,r,x)=>proc.invoice(d,a,x));
route("POST","/api/procurement/purchases/"+id+"/payments",management,(d,a,r,x)=>proc.pay(d,a,x,r.body),201);
route("GET","/api/operations/customers",management,(d,a,r)=>ops.customers(d,a,r.query));
route("POST","/api/operations/customers",management,(d,a,r)=>ops.saveCustomer(d,a,r.body),201);
route("GET","/api/operations/customers/"+id,management,(d,a,r,x)=>ops.customerHistory(d,a,x,r.query));
route("PUT","/api/operations/customers/"+id,management,(d,a,r,x)=>ops.saveCustomer(d,a,r.body,x));
route("POST","/api/operations/customer-lookup",all,(d,a,r)=>ops.lookupCustomer(d,a,r.body.code));
// Barcode scanner removed by user request. Historical database metadata stays intact.
route("GET","/api/operations/alerts",management,(d,a,r)=>ops.alerts(d,a,r.query));
route("GET","/api/operations/reports",management,(d,a,r)=>ops.reports(d,a,r.query));
route("GET","/api/alerts",all,(d,a,r)=>alerts.getAlerts(d,a,r.query));
route("POST","/api/alerts/read",all,(d,a,r)=>alerts.markRead(d,a,r.body));
route("GET","/api/shared/status",all,async(d,a)=>({mode:"cloud",role:a.user.role,permissions:await sec.access(d,a),revision:(await d.prepare("SELECT revision FROM workspace_revision WHERE workspace_id=?").get(a.workspace.id))?.revision||0,serverTime:new Date().toISOString(),currency:(await d.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(a.workspace.id))?.currency||"GHS"}));
route("GET","/api/shared/permissions",owner,async(d,a)=>({employees:await sec.directory(d,a),capabilities:sec.permissions}));
route("GET","/api/shared/review",owner,(d,a)=>sec.review(d,a));
// The eventual HTTP adapter must reauthenticate the owner with Supabase and
// supply a server-only verifiedOwnerId. No request body may set this field.
route("PUT","/api/shared/permissions/"+id,owner,async(d,a,r,x)=>{
 if(r.verifiedOwnerId!==a.user.id)fail(403,"Confirm your current owner password.");
 return {employees:await sec.setAccess(d,a,x,r.body)};
});
route("GET","/api/profile",owner,(d,a)=>profile.getProfile(d,a));
route("PUT","/api/profile",owner,(d,a,r)=>profile.saveProfile(d,a,r.body,r.verifiedOwnerId));
route("GET","/api/auth/me",all,async(d,a)=>({user:a.user,workspace:a.workspace,membershipId:a.membershipId,mode:"cloud",permissions:await sec.access(d,a)}));
route("GET","/api/cloud-health",all,async()=>({connected:true}));
route("GET","/api/employees",owner,(d,a,r)=>services.employee(d,a,"list",{},r.verifiedOwnerId));
for(const [endpoint,action] of [["refresh","list"],["invite","invite"],["direct-invite","direct-invite"],["update","update"],["cancel","cancel"],["approve","approve"]])route("POST","/api/employees/"+endpoint,owner,(d,a,r)=>{
 if(r.verifiedOwnerId!==a.user.id)fail(403,"Confirm your current owner password.");
 return services.employee(d,a,action,r.body,r.verifiedOwnerId,r.inviteSecret);
},["invite","direct-invite"].includes(endpoint)?201:200);
route("GET","/api/notifications",owner,(d,a,r)=>services.getSettings(d,a,r.mailConfig));
route("PUT","/api/notifications/settings",owner,(d,a,r)=>services.saveSettings(d,a,r.body,r.verifiedOwnerId,r.mailConfig));
route("POST","/api/notifications/send",owner,(d,a,r)=>services.manual(d,a,r.body,r.verifiedOwnerId,r.mailConfig),202);
route("POST","/api/backups/download",owner,async(d,a,r)=>{
 if(r.verifiedOwnerId!==a.user.id)fail(403,"Confirm your current owner password.");
 const s=await backup.snapshot(d,a);return {file:backup.portable(s,r.body.passphrase),summary:s.summary};
});
route("POST","/api/backups/export",owner,async(d,a,r)=>({csv:await backup.exportCsv(d,r.body.type)}));
async function auditDenied(d,a,needed){
 const subject=needed.join(", ");
 const recent=await d.prepare("SELECT 1 FROM security_events WHERE workspace_id=? AND actor_membership_id=? AND event_type='access_denied' AND subject=? AND created_at>=? LIMIT 1").get(a.workspace.id,a.membershipId,subject,new Date(Date.now()-60000).toISOString());
 if(!recent)await d.prepare("INSERT INTO security_events VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(),a.workspace.id,a.membershipId,a.user.fullName,a.user.employeeId,"access_denied",subject,"Attempted restricted operation",new Date().toISOString());
}
const error=(status,message)=>({status,body:{status:"error",message}});
// This is a server-only entry point; verifiedUserId MUST come from the cloud
// auth verifier, never from a header, query string or request body alone.
async function execute(driver,verifiedUserId,request){
 if(typeof verifiedUserId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(verifiedUserId))return error(401,"Sign in first.");
 const method=request.method, path=request.path?.replace(/\/$/,"");
 const r=routes.find(x=>x.method===method&&x.pattern.test(path));
 if(!r)return error(404,"Operation not found.");
 let args;
 try{args=path.match(r.pattern).slice(1).map(decodeURIComponent);}
 catch{return error(400,"Invalid record reference.");}
 if(args.some(x=>x.includes("/")||x.includes("\0")||x.length>100))return error(400,"Invalid record reference.");
 const body=request.body??{},query=request.query??{};
 if(typeof body!=="object"||Array.isArray(body)||typeof query!=="object"||Array.isArray(query))return error(400,"Invalid request.");
 try{
  return await driver.transaction(async tx=>{
   // Single pharmacy: serialize business operations (including reads) to
   // guarantee a consistent snapshot and eliminate double-sell/refund races.
   await tx.query("SET LOCAL ROLE dosely_backend",[]);
   await tx.query("SET LOCAL search_path=dosely_data,pg_catalog",[]);
   await tx.query("SET LOCAL lock_timeout='8s'",[]);
   await tx.query("SET LOCAL statement_timeout='12s'",[]);
   await tx.query("SELECT pg_catalog.pg_advisory_xact_lock(200026)",[]);
   const a=(await tx.query("SELECT dosely_data.authorize_actor($1::uuid) AS actor",[verifiedUserId])).rows[0]?.actor;
   if(!a)return error(403,"Your account is not an active member of this pharmacy. If you recently joined, wait for the owner to approve your request.");
   const d=facade(tx),needed=sec.needs(path,method,a.user.role);
   const allowed=await sec.access(d,a);
   if(!r.roles.includes(a.user.role)||!needed.every(p=>allowed.includes(p))){
    await auditDenied(d,a,needed.length?needed:["restricted role"]);
    return error(403,"Your owner has restricted this operation. Ask the owner to review your access.");
   }
   const data=await r.fn(d,a,{body,query,verifiedOwnerId:request.verifiedOwnerId,inviteSecret:request.inviteSecret,mailConfig:request.mailConfig||mail.config()},...args);
   return {status:r.status,body:{status:"success",...data}};
  });
 }catch(e){
  if(e instanceof CatalogueError)return error(e.status,e.message);
  if(e.code==="42501")return error(403,"You are not authorized to perform this operation.");
  if(e.code==="23505")return error(409,"A record with these details already exists. Refresh and try again.");
  if(e.code==="23514")return error(409,"The requested change violates a stock or business record constraint.");
  if(["40001","40P01","55P03","57014"].includes(e.code))return error(503,"Another operation is updating this pharmacy. Retry the same request.");
  // Don't leak SQL, authentication information or raw request bodies.
  if(driver.onError)driver.onError(e);
  const code=typeof e.code==="string"&&/^[A-Z0-9]{5}$/.test(e.code)?e.code:"INTERNAL";
  if(["42P01","42883","42703"].includes(code))return error(503,"Cloud database update required ("+code+"). Check the Dosely deployment.");
  return error(500,"Operation could not be completed ("+code+"). Refresh and check the cloud logs if it persists.");
 }
}
module.exports={execute,routes:routes.map(({method,pattern})=>({method,pattern:pattern.source}))};
