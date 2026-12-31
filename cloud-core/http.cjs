"use strict";
const {Buffer}=require("node:buffer");
const {timingSafeEqual}=require("node:crypto");
const {execute}=require("./dispatch.cjs"), services=require("./cloudServices.cjs"), mail=require("./emailTransport.cjs");
const {CatalogueError}=require("./catalogue.cjs");
const {autoBackup}=require("./cloudBackup.cjs");
const LIMIT=128*1024;
const fail=(status,message)=>{throw new CatalogueError(status,message);};
const ownerConfirmation=(method,path)=>method==="PUT"&&(/^\/api\/shared\/permissions\/[^/]+$/.test(path)||path==="/api/notifications/settings"||path==="/api/profile")||method==="POST"&&(/^\/api\/employees\/(invite|direct-invite|update|cancel|refresh|approve)$/.test(path)||path==="/api/notifications/send"||path==="/api/backups/download");
async function parseBody(req){
 if(!req.body)return {};
 if(!/^application\/json(?:\s*;.*)?$/i.test(req.headers.get("content-type")||""))fail(415,"Expected JSON.");
 if(Number(req.headers.get("content-length")||0)>LIMIT)fail(413,"Request too large.");
 const reader=req.body.getReader();let length=0;const parts=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>LIMIT){await reader.cancel();fail(413,"Request too large.");}parts.push(value);}}finally{reader.releaseLock();}
 let body;try{body=JSON.parse(Buffer.concat(parts).toString("utf8"));}catch{fail(400,"Invalid JSON.");}
 if(!body||typeof body!=="object"||Array.isArray(body))fail(400,"Invalid request.");
 return body;
}
function passwordValid(p){return typeof p==="string"&&[...p].length>=15&&Buffer.byteLength(p)<=72;}
function token(req){const m=(req.headers.get("authorization")||"").match(/^Bearer ([^\s]{20,8192})$/i);return m?.[1]||null;}
function createHandler({driver,auth,origin,mailConfig=mail.config(),send=mail.send,storage,publicOrigin=origin,inviteSecret}){
 const allowed=new Set(Array.isArray(origin)?origin:[origin]);
 return async req=>{
  const url=new URL(req.url),o=req.headers.get("origin");
  const headers={"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","Vary":"Origin","X-Content-Type-Options":"nosniff"};
  if(o&&allowed.has(o)){headers["Access-Control-Allow-Origin"]=o;headers["Access-Control-Allow-Headers"]="authorization, apikey, content-type, x-client-info";headers["Access-Control-Allow-Methods"]="GET, POST, PUT, OPTIONS";headers["Access-Control-Max-Age"]="600";}
  const response=(status,body)=>new Response(JSON.stringify(body),{status,headers});
  const err=(s,message,code)=>response(s,{status:"error",message,...(code?{code}:{})});
  if(o&&!allowed.has(o))return err(403,"Origin not allowed.");
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
  if(!["GET","POST","PUT"].includes(req.method))return err(405,"Method not allowed.");
  // Both deployed Edge prefix forms are accepted. Actual business routes remain exact.
  const path=url.pathname.replace(/^\/(?:functions\/v1\/)?dosely-api(?=\/)/,"").replace(/\/$/,"");
  if(!path.startsWith("/api/")||path.length>300||url.search.length>4096)return err(404,"Operation not found.");
  try{
   const body=req.method==="GET"?{}:await parseBody(req);
   const query=Object.fromEntries(url.searchParams);
   // Public, read-only release probe: no account data, database URL or secret.
   if(path==="/api/release"&&req.method==="GET"){
    const release="bulk-restock-016";
    try{
     const schema=await services.txWork(driver,d=>d.prepare(`SELECT
      to_regclass('dosely_data.alert_reads') IS NOT NULL AS alert_reads,
      to_regprocedure('dosely_data.complete_enrollment(uuid)') IS NOT NULL AS enrollment,
      to_regprocedure('dosely_data.reconcile_verified_public_requests(uuid)') IS NOT NULL AS approval_recovery,
      position('confirmed_at>i.expires_at' in pg_get_functiondef(to_regprocedure('dosely_data.complete_enrollment(uuid)'))) > 0 AS enrollment_status,
      to_regclass('dosely_data.restock_imports') IS NOT NULL AS bulk_restock`).get());
     const ready=Object.values(schema).every(Boolean);
     return response(ready?200:503,{release,ready,schema});
    }catch{return response(503,{release,ready:false,message:"Database connection or permissions unavailable."});}
   }
   const enrollmentResult=async id=>(await services.txWork(driver,d=>d.prepare("SELECT dosely_data.complete_enrollment(?::uuid) result").get(id))).result;
   const registrationMessages={
    active:"Email verified. Your account is active. You can sign in now.",
    awaiting_approval:"Email verified. Your request is waiting for owner approval.",
    pending:"Your account is awaiting activation. Contact your pharmacy owner.",
    expired:"Your invitation or request has expired. Ask your owner for a new invitation, or apply again as an employee.",
    cancelled:"Your application or invitation was declined or cancelled. Contact your pharmacy owner.",
    suspended:"Your account is suspended. Contact your pharmacy owner.",
    deactivated:"Your account has been deactivated. Contact your pharmacy owner.",
    none:"Your email is verified, but there is no application linked to this account. Apply as an employee or contact your pharmacy owner.",
    unverified:"Your email has not been verified. Open the newest confirmation email and complete verification."
   };
   const registrationResponse=(status,httpStatus=200)=>{
    if(!Object.hasOwn(registrationMessages,status))return err(503,"Unable to determine your account status. Try signing in again.","STATUS_UNAVAILABLE");
    if(status==="unverified")return err(409,registrationMessages.unverified,"EMAIL_NOT_VERIFIED");
    return response(httpStatus,{status:"success",enrollmentStatus:status,message:registrationMessages[status]});
   };
   if(path==="/api/enrollment/signup"&&req.method==="POST"){
    const email=typeof body.email==="string"?body.email.trim().toLowerCase():"",name=typeof body.fullName==="string"?body.fullName.trim():"",phone=typeof body.phone==="string"?body.phone.trim():"";
    const invite=body.invite??null,code=body.code??"";
    if(!mail.validEmail(email)||!passwordValid(body.password)||name.length<2||name.length>120||!/^[+0-9() .-]{7,40}$/.test(phone)||phone.replace(/[^0-9]/g,"").length<7||phone.replace(/[^0-9]/g,"").length>15)fail(400,"Enter your full name, email, valid phone number and password.");
    if(body.role!==undefined||invite!==null&&(typeof invite!=="string"||!/^[a-f0-9]{64}$/.test(invite))||typeof code!=="string"||(code!==""&&!/^\d{6}$/.test(code)))fail(400,"Invalid invitation details.");
    if(!await services.limit(driver,"enroll-global",60,60)||!await services.limit(driver,"enroll-new:"+services.hash(email),5,15))fail(429,"Too many signup attempts. Wait before trying again.");
    const inviteHash=invite?services.hash(invite):null,codeHash=invite&&code?services.inviteHash(email,code,inviteSecret):null;
    const brand=(await services.txWork(driver,d=>d.prepare("SELECT dosely_data.enrollment_brand(?,?,?) brand").get(email,inviteHash,codeHash))).brand;
    if(!brand)fail(400,"Invitation invalid, expired, or email/code does not match. Use the invitation emailed to you.");
    if(!mailConfig.ready)fail(503,"Email delivery is not configured. Ask the owner.");
    const identity=await auth.enrollmentIdentity(email,body.password);
    if(!identity)fail(409,"Unable to create this account. If you already registered, use your existing password or reset it, then try again.");
    let prepared;
    try{prepared=(await services.txWork(driver,d=>d.prepare("SELECT dosely_data.prepare_enrollment(?::uuid,?,?,?,?) result").get(identity.id,name,phone,inviteHash,codeHash))).result;}
    catch(e){if(["P0001","23505","42501"].includes(e.code))fail(409,"This account already has access or the invitation is no longer valid. Sign in or contact your owner.");throw e;}
    if(identity.verified)return registrationResponse((await enrollmentResult(identity.id)).status,202);
    if(!/^[A-Za-z0-9_-]{32,128}$/.test(identity.tokenHash||""))fail(503,"Unable to generate a verification link.");
    const link=publicOrigin+"/#verify="+identity.tokenHash;
    try{await send(mail.payload(brand,email,"Verify your Dosely email",[["Confirm your email",["Open this secure confirmation link: "+link,"Open Dosely and press Verify email to complete registration. If you did not request this account, ignore this email."]]],mailConfig),services.hash(link),mailConfig);}
    catch{fail(503,"Email delivery could not be confirmed. Try signing up again later or contact the owner.");}
    return response(202,{status:"success",enrollmentStatus:"email_pending",message:"Check your inbox and spam folder. Open the newest verification email and select Verify email."});
   }
   if(path==="/api/enrollment/confirm"&&req.method==="POST"){
    if(typeof body.tokenHash!=="string"||!/^[A-Za-z0-9_-]{32,128}$/.test(body.tokenHash))fail(400,"Invalid email verification link.");
    if(!await services.limit(driver,"verify-global",120,60)||!await services.limit(driver,"verify:"+services.hash(body.tokenHash),5,15))fail(429,"Too many attempts. Try again later.");
    const id=await auth.confirmEnrollment(body.tokenHash);
    if(id?.code==="rate_limited")return err(429,"Too many verification attempts. Wait before trying again.","RATE_LIMITED");
    if(!id)return err(400,"This verification link is invalid, expired or already used. Sign in to check your account status. If your email is not verified, request a fresh link.","INVALID_VERIFICATION_LINK");
    return registrationResponse((await enrollmentResult(id)).status);
   }
   if(path==="/api/enrollment/register"&&req.method==="POST"){
    const email=typeof body.email==="string"?body.email.trim().toLowerCase():"",code=typeof body.code==="string"?body.code.trim():"";
    if(!mail.validEmail(email)||!passwordValid(body.password)||!/^\d{6}$/.test(code))fail(400,"Enter the invited email, a valid password and the six-digit code.");
    if(!await services.limit(driver,"enroll:"+services.hash(email),5,15))fail(429,"Too many requests. Wait before trying again.");
    const brand=await services.invited(driver,email,code,inviteSecret);
    if(!brand)fail(400,"Invalid or expired invitation for this email.");
    if(!mailConfig.ready)fail(503,"Email delivery is not configured. Ask the owner.");
    // Admin generates the verified signup link only after proof of invitation.
    // The dashboard must disable public signups. Never use admin to mark email verified.
    const link=await auth.signupLink(email,body.password,brand,publicOrigin+"/confirmed.html");
    if(!link)fail(409,"Registration could not be confirmed. If you already have an account, verify or reset its password, then activate the invitation.");
    try{await send(mail.payload(brand,email,"Verify your employee account",[["Confirm your email",["Open this secure confirmation link: "+link,"Verify your email and submit the original six-digit code before its 15-minute expiry. The owner must then approve your account."]]],mailConfig),services.hash(link),mailConfig);}
    catch{fail(503,"Account creation may have succeeded, but email delivery could not be confirmed. Use password recovery or contact the owner before retrying.");}
    return response(202,{status:"success",message:"Check your email, verify it and submit your code within 15 minutes of issue. Then wait for owner approval."});
   }
   if(path==="/api/enrollment/activate"&&req.method==="POST"){
    const email=typeof body.email==="string"?body.email.trim().toLowerCase():"",code=typeof body.code==="string"?body.code.trim():"";
    if(!mail.validEmail(email)||!passwordValid(body.password)||!/^\d{6}$/.test(code))fail(400,"Enter the invited email, password and code.");
    if(!await services.limit(driver,"activate:"+services.hash(email),8,15))fail(429,"Too many attempts. Wait before trying again.");
    const result=await auth.activate(email,body.password,services.inviteHash(email,code,inviteSecret));
    if(!result)fail(403,"Invalid or expired invitation, password, or unverified email.");
    if(result.status!=="awaiting_approval")fail(403,"Invitation could not be submitted for approval.");
    return response(202,{status:"success",enrollmentStatus:"awaiting_approval",message:"Request submitted. Your pharmacy owner must approve your account before you can sign in."});
   }
   const accessToken=token(req);if(!accessToken)return err(401,"Sign in first.");
   const user=await auth.verify(accessToken);
   if(!user?.id||!user.email)return err(401,"Your sign-in session has expired. Sign in again.","SESSION_EXPIRED");
   if(!user.email_confirmed_at)return err(401,registrationMessages.unverified,"EMAIL_NOT_VERIFIED");
   if(path==="/api/employees/direct-invite"&&req.method==="POST"&&!mailConfig.ready)fail(503,"Email delivery is not configured.");
   let verifiedOwnerId;
   if(ownerConfirmation(req.method,path)){
    if(!passwordValid(body.password))fail(400,"Enter your current owner password.");
    const session=await execute(driver,user.id,{method:"GET",path:"/api/auth/me"});
    if(session.status!==200||session.body.user.role!=="owner")fail(403,"Owner access required.");
    if(!await services.limit(driver,"confirm:"+user.id,12,5))fail(429,"Too many confirmation attempts. Wait five minutes.");
    if(!await auth.reauthenticate(user.email,body.password,user.id))fail(403,"Owner confirmation failed.");
    verifiedOwnerId=user.id;
   }
   delete body.password;delete body.verifiedOwnerId;
   let result=await execute(driver,user.id,{method:req.method,path,query,body,verifiedOwnerId,inviteSecret,mailConfig});
   if(path==="/api/auth/me"&&result.status===403){
    // Recover if the email was verified but the enrollment completion request was interrupted.
    const completed=await enrollmentResult(user.id);
    if(completed.status==="active")result=await execute(driver,user.id,{method:"GET",path:"/api/auth/me"});
    else return err(401,registrationMessages[completed.status]||"Unable to determine your account status. Contact your owner.", "ENROLLMENT_"+String(completed.status||"none").toUpperCase());
   }
   if(path==="/api/employees/direct-invite"&&result.status===201){
    const b=result.body,brand=(await execute(driver,user.id,{method:"GET",path:"/api/auth/me"})).body.workspace?.name||"Your pharmacy";
    const link=publicOrigin+"/#invite="+b.privateToken+(b.invitedRole==="owner"?"&owner=1":"");
    try{
     await send(mail.payload(brand,b.invitedEmail,"Your private Dosely invitation",[["Create your account",["Open this private signup link: "+link,"Register using the exact email address receiving this message. Your assigned role: "+b.invitedRole+".",b.invitedRole==="owner"?"Ask the inviting owner for the separate six-digit verification code. Complete email verification within 15 minutes.":"Complete signup and email verification within 24 hours. No further approval is needed."]]],mailConfig),services.hash("direct:"+b.invitationId),mailConfig);
     b.message="Invitation sent. The recipient must use the emailed link.";
    }catch{b.warning="Invitation created but email delivery was not confirmed. Cancel it and send a new invitation.";}
    delete b.privateToken;delete b.invitedEmail;delete b.invitedRole;
   }
   if(path==="/api/employees/invite"&&result.status===201&&result.body.invitationCode){
    const b=result.body;
    if(mailConfig.ready)try{
     const ws=b.snapshot.workspaceId;
     const brand=(await execute(driver,user.id,{method:"GET",path:"/api/auth/me"})).body.workspace?.name||"Your pharmacy";
     await send(mail.payload(brand,b.invitedEmail,"Employee invitation",[["Join your pharmacy",["Open "+publicOrigin+" and select Join as employee.","Invitation code: "+b.invitationCode,"This code expires in 15 minutes. Verify your email and submit the code before it expires. Your owner must approve your account. Keep the code private."]]],mailConfig),services.hash("invite:"+ws+":"+b.invitationId),mailConfig);
     b.message+=" Email accepted by provider.";
    }catch{b.warning="Invitation created, but email delivery is not confirmed. Copy and share the code privately.";}
    else b.warning="Email service not configured. Share this invitation code privately.";
    delete b.invitedEmail;
   }
   // Owner-only latest backup status. No storage credential is sent to browser.
   if(path==="/api/auth/me"&&result.status===200)result.body.mode="cloud";
   return response(result.status,result.body);
  }catch(e){if(e instanceof CatalogueError)return err(e.status,e.message);const code=typeof e.code==="string"&&/^[A-Z0-9]{5}$/.test(e.code)?e.code:"INTERNAL";
   console.error("Dosely HTTP operation failed",req.method,code);
   return err(503,"Cloud request could not be confirmed ("+code+"). Retry the same request if a transaction was pending.");}
 };
}
function createJobsHandler({secret,driver,mailConfig=mail.config(),send=mail.send,storage,backupKey}){
 return async req=>{
  const header=req.headers.get("authorization")||"",actual=Buffer.from(header),expected=Buffer.from("Bearer "+secret);
  if(req.method!=="POST"||typeof secret!=="string"||secret.length<32||actual.length!==expected.length||!timingSafeEqual(actual,expected))return new Response("Unauthorized",{status:401});
  let kind;try{kind=(await parseBody(req)).kind;}catch{return new Response("Invalid job",{status:400});}
  if(!["reports","backup"].includes(kind))return new Response("Invalid job",{status:400});
  let failed=false,sent=0,backedUp=false;
  if(kind==="reports")try{sent=await services.runReports(driver,{cfg:mailConfig,send,limit:4});}catch{failed=true;console.error("Dosely report worker failed");}
  if(kind==="backup"&&(!storage||!backupKey))failed=true;
  if(kind==="backup"&&storage&&backupKey)try{backedUp=await autoBackup(driver,storage,backupKey);}catch{failed=true;console.error("Dosely backup worker failed");}
  return new Response(JSON.stringify({status:failed?"error":"success",sent,backedUp}),{status:failed?503:200,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
 };
}
module.exports={createHandler,createJobsHandler,passwordValid};
