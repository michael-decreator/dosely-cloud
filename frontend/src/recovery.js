import {createClient} from "@supabase/supabase-js";
import "./index.css";
import "./App.css";
const status=document.querySelector("#status"),form=document.querySelector("#form"),url=import.meta.env.VITE_SUPABASE_URL,key=import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const params=new URLSearchParams(location.hash.slice(1));
async function main(){
 if(!url||!key||params.get("type")!=="recovery"||!params.get("access_token")||!params.get("refresh_token")){history.replaceState(null,"",location.pathname);status.textContent="Invalid or expired recovery link. Request a new one from Dosely.";return;}
 const c=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 history.replaceState(null,"",location.pathname);
 const {data,error}=await c.auth.setSession({access_token:params.get("access_token"),refresh_token:params.get("refresh_token")});
 if(error||!data.session){status.textContent="Recovery link could not be verified. Request a new one.";return;}
 status.textContent="Choose a new password of at least 15 characters.";
 form.hidden=false;
 form.addEventListener("submit",async e=>{
  e.preventDefault();const p=document.querySelector("#password").value,confirm=document.querySelector("#confirm").value,button=form.querySelector("button");
  if(p!==confirm||[...p].length<15||new TextEncoder().encode(p).length>72){status.textContent="Passwords must match, have 15+ characters and be no more than 72 UTF-8 bytes.";return;}
  button.disabled=true;
  try{const {error}=await c.auth.updateUser({password:p});if(error)throw error;await c.auth.signOut({scope:"global"});form.hidden=true;status.textContent="Password changed. Return to Dosely and sign in with your new password.";}
  catch{status.textContent="Could not confirm the password update. Request a new recovery link if necessary.";button.disabled=false;}
 });
}
main().catch(()=>{status.textContent="Recovery unavailable. Request a new link.";});
