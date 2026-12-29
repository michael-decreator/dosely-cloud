import {createClient} from "@supabase/supabase-js";
const url=(import.meta.env.VITE_SUPABASE_URL||"").replace(/\/$/,""),key=import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY||"";
const endpoint=url+"/functions/v1/dosely-api";
let client;
export function cloudAuth(){
 if(!url||!key||!url.startsWith("https://"))throw new ApiError("Cloud connection is not configured. Set the Supabase URL and publishable key.");
 if(!client)client=createClient(url,key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false,storage:sessionStorage,storageKey:"dosely-cloud-auth-v1"}});
 return client;
}
export class ApiError extends Error{
 constructor(message,status=0,code=""){super(message);this.name="ApiError";this.status=status;this.code=code;}
}
export async function api(path,{method="GET",body,signal,confirmationToken}={}){
 if(!path.startsWith("/api/"))throw new Error("Invalid API path.");
 const c=cloudAuth();
 if(path==="/api/auth/login"&&method==="POST"){
  const {error}=await c.auth.signInWithPassword(body);
  if(error){
   const code=error.code||"";
   if(code==="email_not_confirmed")throw new ApiError("Your email has not been verified. Open the newest verification email and confirm your address.",error.status||400,"EMAIL_NOT_VERIFIED");
   if(code==="invalid_credentials")throw new ApiError("Incorrect email or password. Check your credentials or reset your password.",error.status||400,"INVALID_CREDENTIALS");
   if(error.status===429)throw new ApiError("Too many sign-in attempts. Wait before trying again.",429,"RATE_LIMITED");
   if(code==="user_banned")throw new ApiError("This account is unavailable. Contact your pharmacy owner.",403,"ENROLLMENT_SUSPENDED");
   throw new ApiError("Unable to contact the sign-in service. Check your connection and try again.",error.status||503,"AUTH_UNAVAILABLE");
  }
  return {status:"success"};
 }
 if(path==="/api/auth/logout"&&method==="POST"){
  const {error}=await c.auth.signOut({scope:"local"});
  if(error)throw new ApiError("Unable to confirm sign out.",error.status||0);
  return {status:"success"};
 }
 const anonymous=path.startsWith("/api/enrollment/");
 let accessToken;
 if(confirmationToken&&path==="/api/auth/me"&&method==="GET"){accessToken=confirmationToken;}
 else if(!anonymous){
  const {data,error}=await c.auth.getSession();
  if(error)throw new ApiError("Unable to verify your session. Try again.",error.status||0);
  accessToken=data.session?.access_token;
  if(!accessToken)throw new ApiError("Sign in first.",401);
 }
 const controller=new AbortController(),abort=()=>controller.abort();
 if(signal?.aborted)abort();else signal?.addEventListener("abort",abort,{once:true});
 const timer=setTimeout(abort,25000);
 try{
  const response=await fetch(endpoint+path,{method,cache:"no-store",credentials:"omit",signal:controller.signal,
   headers:{apikey:key,...(accessToken?{Authorization:"Bearer "+accessToken}:{}),...(body===undefined?{}:{"Content-Type":"application/json"})},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await response.json().catch(()=>null);
  if(!response.ok){
   if(response.status===404&&["/api/employees/direct-invite","/api/employees/approve","/api/enrollment/signup","/api/enrollment/confirm","/api/alerts/read"].includes(path))throw new ApiError("This operation is missing from the deployed cloud backend. Deploy the latest Dosely API to the same Supabase project.",404);
   throw new ApiError(data?.message||"Cloud request could not be completed.",response.status,data?.code||"");
  }
  if(!data||typeof data!=="object")throw new ApiError("Unexpected cloud response.",503);
  return data;
 }catch(e){
  if(e instanceof ApiError)throw e;
  throw new ApiError(controller.signal.aborted?"Request interrupted or timed out. Retry the original request.":"Cloud connection unavailable. Check your internet connection.");
 }finally{clearTimeout(timer);signal?.removeEventListener("abort",abort);}
}
export async function getSession(options){
 try{
  const data=await api("/api/auth/me",options);
  if(!data.user?.id||!data.workspace?.id)throw new ApiError("Incomplete cloud session.");
  return data;
 }catch(e){
  if(e.status===401){try{await cloudAuth().auth.signOut({scope:"local"});}catch{}if(options?.throwInactive||e.code?.startsWith("ENROLLMENT_")||e.code==="EMAIL_NOT_VERIFIED")throw e;return null;}
  throw e;
 }
}
export async function getCloudStatus(options){try{return (await api("/api/cloud-health",options)).connected?"online":"unavailable";}catch{return "unavailable";}}
export function passwordError(password){
 if([...password].length<15)return "Use at least 15 characters.";
 if(new TextEncoder().encode(password).length>72)return "Password must not exceed 72 UTF-8 bytes.";
 return "";
}
