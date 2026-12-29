"use strict";
const {createHash,createHmac,randomInt,randomBytes}=require("node:crypto");
const {CatalogueError}=require("./catalogue.cjs");
const mail=require("./emailTransport.cjs");
const {facade}=require("./db.cjs");
const fail=(s,m)=>{throw new CatalogueError(s,m)};
const hash=s=>createHash("sha256").update(s).digest("hex");
const DAY=86400000,iso=n=>new Date(n).toISOString();
const money=(n,c)=>c+" "+(n/100).toLocaleString("en-GH",{minimumFractionDigits:2,maximumFractionDigits:2});
const validId=s=>typeof s==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s);
function text(s,min,max){if(typeof s!=="string"||s.trim().length<min||s.trim().length>max)fail(400,"Check the required details.");return s.trim();}
function nextCutoff(now,time,weekday=null){
 let n=Date.parse(iso(now).slice(0,10)+"T"+time+":00Z");
 if(weekday!==null){n+=((weekday-new Date(n).getUTCDay()+7)%7)*DAY;if(n<=now)n+=7*DAY;}
 else if(n<=now)n+=DAY;
 return iso(n);
}
async function txWork(driver,fn){
 return driver.transaction(async tx=>{
  await tx.query("SET LOCAL ROLE dosely_backend",[]);
  await tx.query("SET LOCAL search_path=dosely_data,pg_catalog",[]);
  await tx.query("SET LOCAL lock_timeout='8s'",[]);
  await tx.query("SET LOCAL statement_timeout='12s'",[]);
  await tx.query("SELECT pg_catalog.pg_advisory_xact_lock(200026)",[]);
  return fn(facade(tx),tx);
 });
}
async function limit(driver,scope,max,minutes){
 return txWork(driver,async d=>{
  // Atomic persisted limiter across stateless Edge isolates; old entries expire.
  await d.prepare("DELETE FROM confirmation_limits WHERE start_at < now()-interval '1 day'").run();
  const r=await d.prepare(`INSERT INTO confirmation_limits(scope,start_at,attempts) VALUES(?,now(),1)
  ON CONFLICT(scope) DO UPDATE SET start_at=CASE WHEN confirmation_limits.start_at < now()-(?::int*interval '1 minute') THEN now() ELSE confirmation_limits.start_at END,
  attempts=CASE WHEN confirmation_limits.start_at < now()-(?::int*interval '1 minute') THEN 1 ELSE confirmation_limits.attempts+1 END RETURNING attempts`).get(scope,minutes,minutes);
  return r.attempts<=max;
 });
}
function inviteHash(email,code,secret){
 if(typeof secret!=="string"||!/^[a-f0-9]{64}$/i.test(secret))fail(503,"Invitation security is not configured. Ask the owner.");
 if(!mail.validEmail(email)||typeof code!=="string"||!/^\d{6}$/.test(code))fail(400,"Enter the six-digit code and invited email.");
 return createHmac("sha256",secret).update(JSON.stringify(["dosely-invite-v2",email.trim().toLowerCase(),code])).digest("hex");
}
async function invited(driver,email,code,secret){
 return txWork(driver,async d=>(await d.prepare("SELECT dosely_data.invited_workspace(?,?) brand").get(email,inviteHash(email,code,secret)))?.brand);
}
async function employee(d,a,action,body,verifiedOwnerId,inviteSecret){
 if(a.user.role!=="owner")fail(403,"Owner access required.");
 if(action!=="list"&&verifiedOwnerId!==a.user.id)fail(403,"Confirm your current owner password.");
 if(action==="list")await d.prepare("SELECT dosely_data.reconcile_verified_public_requests(?::uuid)").get(a.user.id);
 const p={};let code,privateToken;
 if(action==="invite"||action==="direct-invite")p.reason="New employee invitation";
 else if(action==="approve")p.reason="Owner approved verified employee";
 else if(action!=="list")p.reason=text(body.reason,3,500);
 if(["invite","update"].includes(action)){
  p.fullName=text(body.fullName,2,120);
  if(!["manager","staff"].includes(body.role))fail(400,"Choose Manager or Staff.");
  p.role=body.role;
 }
 if(action==="invite"){
  p.email=text(body.email,3,254).toLowerCase();
  if(!mail.validEmail(p.email))fail(400,"Enter a valid email.");
  code=String(randomInt(1000000)).padStart(6,"0");p.tokenHash=inviteHash(p.email,code,inviteSecret);
 }
 if(action==="direct-invite"){
  p.email=text(body.email,3,254).toLowerCase();
  if(!mail.validEmail(p.email)||!["staff","manager","owner"].includes(body.role))fail(400,"Choose a role and valid email.");
  p.role=body.role;privateToken=randomBytes(32).toString("hex");p.tokenHash=hash(privateToken);
  if(p.role==="owner"){code=String(randomInt(1000000)).padStart(6,"0");p.codeHash=inviteHash(p.email,code,inviteSecret);}
 }
 if(action==="approve"&&body.role!==undefined){if(!["staff","manager"].includes(body.role))fail(400,"Choose Staff or Manager.");p.role=body.role;}
 if(["update","cancel","approve"].includes(action)){
  if(!validId(body.targetId))fail(400,"Invalid employee or invitation.");
  p.targetId=body.targetId;
 }
 if(action==="update"){
  if(!["active","suspended"].includes(body.status))fail(400,"Choose Active or Suspended.");
  p.status=body.status;
 }
 let result;
 // Bind pre-serialized JSON as TEXT first. Postgres.js otherwise serializes
 // a jsonb-typed parameter a second time, leaving a JSON string instead of the
 // object the employee function expects. PGlite alone will not expose that.
 try{result=(await d.prepare("SELECT dosely_data.employee_action(?::uuid,?,?::text::jsonb) result").get(a.user.id,action,JSON.stringify(p))).result;}
 catch(e){if(e.code==="P0001"||e.code==="23505")fail(409,"Unable to make that employee change. Refresh the directory; check for an existing invitation or membership.");if(e.code==="22023")fail(400,"The employee details were rejected. Check the employee form; if this persists, contact support.");throw e;}
 const message={list:"Employee directory refreshed.",invite:"Invitation created.","direct-invite":"Private invitation created.",update:"Employee updated.",cancel:"Invitation cancelled.",approve:"Employee approved. They can now sign in."}[action];
 return {snapshot:result.snapshot,refreshedAt:result.snapshot.generatedAt,message,...(privateToken?{privateToken,invitedRole:p.role,invitationId:result.invitationId,invitedEmail:p.email,...(code?{invitationCode:code}:{})}:code?{invitationCode:code,invitationId:result.invitationId,invitedEmail:p.email}:{})};
}
async function getSettings(d,a,cfg){
 const w=a.workspace.id,m=a.membershipId;
 const s=await d.prepare("SELECT * FROM email_report_settings WHERE workspace_id=? AND membership_id=?").get(w,m);
 const latest=await d.prepare("SELECT kind,status,error,updated_at FROM email_report_jobs WHERE workspace_id=? AND membership_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1").get(w,m);
 return {settings:s||{active:0,daily_enabled:1,weekly_enabled:1,daily_time:"23:30",weekly_time:"23:30",weekly_day:0,daily_next:null,weekly_next:null,version:0,email:a.user.email},ownerEmail:a.user.email,emailChanged:!!s&&s.email.toLowerCase()!==a.user.email.toLowerCase(),configured:!!cfg?.ready,latestDelivery:latest||null};
}
async function saveSettings(d,a,input,verifiedOwnerId,cfg,now=Date.now()){
 if(verifiedOwnerId!==a.user.id)fail(403,"Confirm your current owner password.");
 const s=await getSettings(d,a,cfg),old=s.settings,w=a.workspace.id,m=a.membershipId;
 if(input.version!==old.version)fail(409,"Settings changed. Reload.");
 for(const k of ["active","daily_enabled","weekly_enabled"])if(typeof input[k]!=="boolean")fail(400,"Invalid schedule settings.");
 for(const k of ["daily_time","weekly_time"])if(typeof input[k]!=="string"||!/^([01]\d|2[0-3]):[0-5]\d$/.test(input[k]))fail(400,"Choose a valid time.");
 if(!Number.isInteger(input.weekly_day)||input.weekly_day<0||input.weekly_day>6)fail(400,"Choose a valid weekday.");
 if(input.active&&!input.daily_enabled&&!input.weekly_enabled)fail(400,"Choose at least one report.");
 const ds=old.active&&old.daily_enabled&&input.active&&input.daily_enabled&&!s.emailChanged&&old.daily_time===input.daily_time;
 const ws=old.active&&old.weekly_enabled&&input.active&&input.weekly_enabled&&!s.emailChanged&&old.weekly_time===input.weekly_time&&old.weekly_day===input.weekly_day;
 const dn=input.active&&input.daily_enabled?(ds&&old.daily_next||nextCutoff(now,input.daily_time)):null;
 const wn=input.active&&input.weekly_enabled?(ws&&old.weekly_next||nextCutoff(now,input.weekly_time,input.weekly_day)):null;
 await d.prepare(`INSERT INTO email_report_settings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id,membership_id)
 DO UPDATE SET email=excluded.email,active=excluded.active,daily_enabled=excluded.daily_enabled,weekly_enabled=excluded.weekly_enabled,daily_time=excluded.daily_time,weekly_time=excluded.weekly_time,weekly_day=excluded.weekly_day,daily_next=excluded.daily_next,weekly_next=excluded.weekly_next,version=excluded.version,updated_at=excluded.updated_at`).run(w,m,a.user.email,+input.active,+input.daily_enabled,+input.weekly_enabled,input.daily_time,input.weekly_time,input.weekly_day,dn,wn,old.version+1,iso(now));
 for(const kind of ["daily","weekly"])if(!(kind==="daily"?ds:ws))await d.prepare("UPDATE email_report_jobs SET status=CASE WHEN attempts>0 THEN 'review' ELSE 'cancelled' END,payload_json=NULL,error='Schedule changed; not retried',updated_at=? WHERE workspace_id=? AND membership_id=? AND kind=? AND status IN ('pending','sending')").run(iso(now),w,m,kind);
 if(s.emailChanged)await d.prepare("UPDATE email_report_jobs SET status=CASE WHEN attempts>0 THEN 'review' ELSE 'cancelled' END,payload_json=NULL,error='Recipient changed',updated_at=? WHERE workspace_id=? AND membership_id=? AND status IN ('pending','sending')").run(iso(now),w,m);
 return getSettings(d,a,cfg);
}
async function insertJob(d,s,kind,start,end,id,now){
 await d.prepare("INSERT INTO email_report_jobs(id,workspace_id,membership_id,email,kind,period_start,period_end,scheduled_for,status,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?) ON CONFLICT(id) DO NOTHING").run(id,s.workspace_id,s.membership_id,s.email,kind,start,end,end,iso(now),iso(now),iso(now));
}
async function manual(d,a,body,verifiedOwnerId,cfg,now=Date.now()){
 if(verifiedOwnerId!==a.user.id)fail(403,"Confirm your current owner password.");
 if(!cfg?.ready)fail(503,"Email provider not configured.");
 const kind=body.kind;if(!["test","manual_daily","manual_weekly"].includes(kind)||!validId(body.requestId))fail(400,"Invalid report request.");
 const w=a.workspace.id,m=a.membershipId,id=hash(JSON.stringify([w,m,body.requestId]));
 if(!(await d.prepare("SELECT id FROM email_report_jobs WHERE id=?").get(id))){
  if((await d.prepare("SELECT count(*) n FROM email_report_jobs WHERE workspace_id=? AND membership_id=? AND created_at>=? AND kind IN ('test','manual_daily','manual_weekly')").get(w,m,iso(now-600000))).n>=3)fail(429,"Wait ten minutes before sending another report.");
  await insertJob(d,{workspace_id:w,membership_id:m,email:a.user.email},kind,iso(now-(kind==="manual_weekly"?7:1)*DAY),iso(now),id,now);
 }
 return {id,message:"Email queued. The cloud scheduler will submit it shortly."};
}
async function enqueue(d,now){
 // Report jobs are operational state, not a user-visible history. Remove terminal
 // jobs after seven days. Limit catch-up to avoid flooding after long outages.
 await d.prepare("DELETE FROM email_report_jobs WHERE status IN ('accepted','failed','review','cancelled') AND updated_at<?").run(iso(now-7*DAY));
 for(const s of await d.prepare("SELECT * FROM email_report_settings WHERE active=1").all()){
  for(const kind of ["daily","weekly"]){
   const col=kind+"_next";if(!s[kind+"_enabled"])continue;
   const interval=(kind==="daily"?1:7)*DAY;let end=s[col];
   if(end&&Date.parse(end)<now-7*DAY)end=iso(Date.parse(end)+Math.floor((now-Date.parse(end))/interval)*interval);
   for(let i=0;i<8&&end&&Date.parse(end)<=now;i++){
    await insertJob(d,s,kind,iso(Date.parse(end)-interval),end,hash(JSON.stringify([s.workspace_id,s.membership_id,kind,end])),now);
    end=iso(Date.parse(end)+interval);
   }
   if(end!==s[col])await d.prepare("UPDATE email_report_settings SET "+col+"=? WHERE workspace_id=? AND membership_id=?").run(end,s.workspace_id,s.membership_id);
  }
 }
}
async function report(d,j,a,cfg){
 if(j.kind==="test")return mail.payload(a.workspace.name,j.email,"Email setup test",[["Connected",["Dosely cloud reports are configured."]]],cfg);
 const weekly=j.kind.includes("weekly"),args=[j.workspace_id,j.period_start,j.period_end],currency=(await d.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(j.workspace_id))?.currency||"GHS";
 const totals=await d.prepare(`WITH e AS (
 SELECT currency,1 sales,0 refunds,total_minor gross,0 refunded,COALESCE(cost_minor,0) cost,CASE WHEN cost_minor IS NULL THEN 1 ELSE 0 END unknown FROM business_sales WHERE workspace_id=? AND created_at>=? AND created_at<?
 UNION ALL SELECT s.currency,0,1,0,s.total_minor,CASE WHEN r.stock_returned=1 THEN -COALESCE(s.cost_minor,0) ELSE 0 END,CASE WHEN r.stock_returned=1 AND s.cost_minor IS NULL THEN 1 ELSE 0 END FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND r.created_at>=? AND r.created_at<?
 ) SELECT currency,SUM(sales) sales,SUM(refunds) refunds,SUM(gross) gross,SUM(refunded) refunded,SUM(cost) cost,SUM(unknown) unknown FROM e GROUP BY currency`).all(...args,...args);
 if(!totals.some(t=>t.currency===currency))totals.push({currency,sales:0,refunds:0,gross:0,refunded:0,cost:0,unknown:0});
 const exp=await d.prepare("SELECT COALESCE(SUM(CASE WHEN source='operating' THEN amount_minor ELSE 0 END),0) operating,COALESCE(SUM(CASE WHEN source='inventory' THEN amount_minor ELSE 0 END),0) supplier FROM all_business_expenses WHERE workspace_id=? AND created_at>=? AND created_at<?").get(...args);
 const payments=await d.prepare(`WITH e AS (SELECT currency,payment,total_minor v FROM business_sales WHERE workspace_id=? AND created_at>=? AND created_at<? UNION ALL SELECT s.currency,s.payment,-s.total_minor FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND r.created_at>=? AND r.created_at<?) SELECT currency,payment,SUM(v) net FROM e GROUP BY currency,payment`).all(...args,...args);
 const top=weekly?await d.prepare("SELECT MAX(l.name) name,MAX(l.sku) sku,s.currency,SUM(l.quantity) units,SUM(l.quantity*l.unit_price_minor) gross FROM business_sale_lines l JOIN business_sales s ON s.workspace_id=l.workspace_id AND s.id=l.sale_id WHERE s.workspace_id=? AND s.created_at>=? AND s.created_at<? GROUP BY l.item_id,s.currency ORDER BY gross DESC LIMIT 10").all(...args):[];
 const sections=[["Reporting period",[j.period_start+" to "+j.period_end+" (end exclusive, GMT)."]],["Sales summary",totals.flatMap(t=>[t.sales+" sales · "+t.refunds+" refunds ("+t.currency+")","Gross sales: "+money(t.gross,t.currency),"Refunds: "+money(t.refunded,t.currency),"Net sales: "+money(t.gross-t.refunded,t.currency),"Cost of goods sold: "+(t.unknown?"Incomplete":money(t.cost,t.currency)),...(t.currency===currency&&!t.unknown?["Recorded net result: "+money(t.gross-t.refunded-t.cost-exp.operating,t.currency)]:[])])],["Spending recorded",["Operating expenses: "+money(exp.operating,currency),"Supplier payments: "+money(exp.supplier,currency),"Supplier payments are cash outflow, not a second cost of goods sold."]],["Net payment methods",payments.length?payments.map(p=>p.payment+": "+money(p.net,p.currency)):["No sales."]],...(weekly?[["Top products (gross)",top.length?top.map(p=>p.name+" · "+p.units+" units · "+money(p.gross,p.currency)):["No sales."]]]:[])];
 const alerts=await require("./operations.cjs").alerts(d,a,{days:14});
 sections.push(["Current stock alerts",["Low stock: "+alerts.counts.low,"Expired: "+alerts.counts.expired,"Expiring within 14 days: "+alerts.counts.soon]]);
 return mail.payload(a.workspace.name,j.email,(weekly?"Weekly sales summary":"Daily sales summary")+" · "+j.period_end.slice(0,10),sections,cfg);
}
async function runReports(driver,{cfg=mail.config(),send=mail.send,now=Date.now(),limit:count=5}={}){
 await txWork(driver,d=>enqueue(d,now));
 if(!cfg.ready)return 0;
 let sent=0;
 for(let i=0;i<count;i++){
  const claimed=await txWork(driver,async d=>{
   await d.prepare("SELECT dosely_data.refresh_directory()").run();
   const j=await d.prepare("SELECT * FROM email_report_jobs WHERE status IN ('pending','sending') AND next_attempt_at<=? ORDER BY scheduled_for,created_at LIMIT 1").get(iso(now));if(!j)return null;
   const u=(await d.prepare("SELECT user_id FROM memberships WHERE id=? AND workspace_id=?").get(j.membership_id,j.workspace_id))?.user_id;
   const a=u?(await d.prepare("SELECT dosely_data.authorize_actor(?::uuid) actor").get(u))?.actor:null;
   const s=await d.prepare("SELECT * FROM email_report_settings WHERE workspace_id=? AND membership_id=?").get(j.workspace_id,j.membership_id);
   const scheduled=["daily","weekly"].includes(j.kind);
   const bad=!a||a.user.role!=="owner"||a.user.email.toLowerCase()!==j.email.toLowerCase()||(scheduled&&(!s?.active||!s[j.kind+"_enabled"]||s.email.toLowerCase()!==j.email.toLowerCase()));
   if(bad||j.first_attempt_at&&now-Date.parse(j.first_attempt_at)>23*3600000){
    await d.prepare("UPDATE email_report_jobs SET status=?,error=?,payload_json=NULL,updated_at=? WHERE id=?").run(j.attempts?"review":"cancelled","Owner, subscription or retry window changed",iso(now),j.id);return {skip:true};
   }
   let payload;
   try{payload=j.payload_json?JSON.parse(j.payload_json):await report(d,j,a,cfg);}
   catch(e){ // Throw DB errors to roll back the claim; configuration failures remain retryable.
    throw e;
   }
   const attempt=j.attempts+1;
   await d.prepare("UPDATE email_report_jobs SET status='sending',attempts=?,first_attempt_at=COALESCE(first_attempt_at,?),payload_json=?,next_attempt_at=?,updated_at=? WHERE id=?").run(attempt,iso(now),JSON.stringify(payload),iso(now+120000),iso(now),j.id);
   return {id:j.id,payload,attempt};
  });
  if(!claimed)break;if(claimed.skip)continue;
  // Network call outside the sales transaction. Provider idempotency protects retries.
  let status="accepted",provider=null,error=null;
  try{provider=await send(claimed.payload,claimed.id,cfg);sent++;}
  catch(e){status=e instanceof mail.MailError&&e.retry?"pending":"failed";error=e instanceof mail.MailError?e.code:"Email submission failed";}
  await txWork(driver,d=>d.prepare("UPDATE email_report_jobs SET status=?,provider_id=?,error=?,next_attempt_at=?,updated_at=?,payload_json=CASE WHEN ?::int=1 THEN NULL ELSE payload_json END WHERE id=? AND attempts=? AND status='sending'").run(status,provider,error,iso(now+Math.min(60,2**claimed.attempt)*60000),iso(now),+(status!=="pending"),claimed.id,claimed.attempt));
 }
 return sent;
}
module.exports={inviteHash,txWork,limit,invited,employee,nextCutoff,getSettings,saveSettings,manual,enqueue,report,runReports,validId,hash};
