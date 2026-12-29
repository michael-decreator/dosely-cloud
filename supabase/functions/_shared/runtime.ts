import postgres from "npm:postgres@3.4.8";
import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import core from "./core.mjs";
import { Buffer } from "node:buffer";
const env=(key:string)=>Deno.env.get(key)||"";
const must=(key:string)=>{const v=env(key);if(!v)throw new Error("Missing "+key);return v;};
const project=must("SUPABASE_URL");
const publishable=env("DOSELY_PUBLISHABLE_KEY")||must("SUPABASE_ANON_KEY");
// Service key is only used by the auth and storage provider adapters.
const service=env("DOSELY_SERVICE_KEY")||must("SUPABASE_SERVICE_ROLE_KEY");
const origin=must("DOSELY_PUBLIC_ORIGIN").replace(/\/$/,"");
if(!/^https:\/\/[^/]+$/.test(origin))throw new Error("HTTPS origin required");
const allowed=env("DOSELY_TEST_ORIGIN")?[origin,env("DOSELY_TEST_ORIGIN")]:[origin];
const sql=postgres(must("DOSELY_DATABASE_URL"), {
  max:1, prepare:false, ssl:"verify-full", connect_timeout:10, idle_timeout:20,
  // Postgres.js defaults to a single connection in a transaction. All queries
  // in this app are awaited sequentially, preserving transaction pooling.
});
const driver={
 transaction: async (fn: (tx: any)=>Promise<any>)=>await sql.begin(async t=>fn({
  query:async (statement:string,args:any[])=>{
   const result=await t.unsafe(statement,args);
   return {rows:Array.from(result),fields:(result.columns||[]).map((x:any)=>({name:x.name,dataTypeID:x.type}))};
  }
 })),
 onError:(e:any)=>console.error("Dosely database operation failed",String(e?.code||e?.name||"error"))
};
const authOptions={auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}};
const authClient=()=>createClient(project,publishable,authOptions);
const admin=createClient(project,service,authOptions);
const auth={
 async verify(jwt:string){
  const {data,error}=await authClient().auth.getUser(jwt);
  if(error){if(!error.status||error.status>=500)throw new Error("Auth unavailable");return null;}
  return data.user;
 },
 async reauthenticate(email:string,password:string,id:string){
  const c=authClient();const {data,error}=await c.auth.signInWithPassword({email,password});
  if(error||!data.user)return false;
  try{return data.user.id===id&&!!data.user.email_confirmed_at;}
  finally{await c.auth.signOut({scope:"local"}).catch(()=>{});}
 },
 async enrollmentIdentity(email:string,password:string){
  const c=authClient(),{data,error}=await c.auth.signInWithPassword({email,password});
  if(!error&&data.user?.email_confirmed_at){
   try{return {id:data.user.id,verified:true,tokenHash:null};}
   finally{await c.auth.signOut({scope:"local"}).catch(()=>{});}
  }
  const link=await admin.auth.admin.generateLink({type:"signup",email,password,options:{data:{dosely_owner_signup:false},redirectTo:origin}});
  if(link.error||!link.data.user?.id||link.data.user.email_confirmed_at||!link.data.properties?.hashed_token)return null;
  return {id:link.data.user.id,verified:false,tokenHash:link.data.properties.hashed_token};
 },
 async confirmEnrollment(tokenHash:string){
  const c=authClient(),{data,error}=await c.auth.verifyOtp({token_hash:tokenHash,type:"email"});
  if(error){
   if(error.status===429)return {code:"rate_limited"};
   if(!error.status||error.status>=500)throw new Error("Email verification provider unavailable");
   return null;
  }
  // OTP redemption proves possession of the email link; the database checks
  // email_confirmed_at independently before completing enrollment.
  if(!data.user?.id)return null;
  try{return data.user.id;}
  finally{await c.auth.signOut({scope:"local"}).catch(()=>{});}
 },
 async signupLink(email:string,password:string,brand:string,redirectTo:string){
  const {data,error}=await admin.auth.admin.generateLink({type:"signup",email,password,options:{data:{dosely_owner_signup:false,dosely_workspace_name:brand},redirectTo}});
  if(error)return null;
  const link=data.properties?.action_link;return typeof link==="string"&&link.startsWith("https://")?link:null;
 },
 async activate(email:string,password:string,hash:string){
  const c=authClient(),{data,error}=await c.auth.signInWithPassword({email,password});
  if(error||!data.user?.email_confirmed_at)return null;
  try{
   const id=data.user.id;
   const result=await core.txWork(driver,async(d:any)=>d.prepare("SELECT dosely_data.activate_invited(?::uuid,?) result").get(id,hash));
   return {userId:id,status:result?.result?.status};
  }catch(e:any){if(["42501","P0001","23505"].includes(e.code))return null;throw e;}
  finally{await c.auth.signOut({scope:"local"}).catch(()=>{});}
 }
};
const bucket=admin.storage.from("dosely-private-backups");
const storage={
 async list(){const {data,error}=await bucket.list("",{limit:100,sortBy:{column:"name",order:"desc"}});if(error)throw error;return data.map(x=>x.name);},
 async exists(name:string){return (await this.list()).includes(name);},
 async put(name:string,body:string){const {error}=await bucket.upload(name,Buffer.from(body),{contentType:"application/octet-stream",upsert:false});if(error&&!(await this.exists(name)))throw error;},
 async remove(name:string){const {error}=await bucket.remove([name]);if(error)throw error;}
};
const mailConfig=core.config({DOSELY_RESEND_API_KEY:env("DOSELY_RESEND_API_KEY"),DOSELY_MAIL_FROM:env("DOSELY_MAIL_FROM")});
export const apiHandler=core.createHandler({driver,auth,origin:allowed,publicOrigin:origin,mailConfig,storage,inviteSecret:env("DOSELY_INVITE_SECRET")});
export const jobsHandler=core.createJobsHandler({driver,secret:env("DOSELY_JOB_SECRET"),mailConfig,storage:env("DOSELY_BACKUP_KEY")?storage:undefined,backupKey:env("DOSELY_BACKUP_KEY")});
