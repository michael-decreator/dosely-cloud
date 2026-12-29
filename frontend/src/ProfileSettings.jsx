import {useCallback,useEffect,useState} from "react";
import {api,cloudAuth} from "./api";

const fields=[
 ["fullName","Full name","text",120,true,"name"],
 ["personalPhone","Personal phone","tel",40,false,"tel"],
 ["pharmacyName","Pharmacy name","text",120,true,"organization"],
 ["pharmacyEmail","Pharmacy contact email","email",254,false,"email"],
 ["pharmacyPhone","Pharmacy phone","tel",40,false,"tel"],
 ["pharmacyAddress","Pharmacy address","text",500,false,"street-address"]
];

const notice=(message,success=false)=>message&&<div className={"notice notice-"+(success?"success":"error")} role={success?"status":"alert"}>{message}</div>;

export default function ProfileSettings({session,onSaved}){
 const [record,setRecord]=useState(null),[draft,setDraft]=useState(null),[loading,setLoading]=useState(true);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[success,setSuccess]=useState("");
 const [password,setPassword]=useState(""),[reason,setReason]=useState("");
 const [emailBusy,setEmailBusy]=useState(false),[emailError,setEmailError]=useState(""),[emailSuccess,setEmailSuccess]=useState("");
 const [newEmail,setNewEmail]=useState(""),[emailPassword,setEmailPassword]=useState("");
 const load=useCallback(async({signal}={})=>{
  setLoading(true);setError("");setSuccess("");
  try{const data=await api("/api/profile",{signal});if(!signal?.aborted){setRecord(data);setDraft(data.profile);setReason("");}}
  catch(e){if(!signal?.aborted)setError(e.message);}
  finally{if(!signal?.aborted)setLoading(false);}
 },[]);
 useEffect(()=>{const controller=new AbortController();load({signal:controller.signal});return()=>controller.abort();},[load]);
 const dirty=!!draft&&fields.some(([k])=>draft[k].trim()!==record.profile[k]);
 const requiresReason=!!draft&&fields.some(([k])=>draft[k].trim()!==record.profile[k]&&String(record.profile[k]||"").trim()!=="");
 async function save(e){
  e.preventDefault();if(busy||!dirty||(requiresReason&&reason.trim().length<3))return;
  setBusy(true);setError("");setSuccess("");
  try{
   const data=await api("/api/profile",{method:"PUT",body:{...draft,version:record.version,password,...(requiresReason?{reason:reason.trim()}:{})}});
   setRecord(data);setDraft(data.profile);onSaved(data.profile);setReason("");setSuccess("Your profile and pharmacy details have been saved.");
  }catch(e){setError(e.message);}
  finally{setPassword("");setBusy(false);}
 }
 async function changeEmail(e){
  e.preventDefault();if(emailBusy)return;
  setEmailBusy(true);setEmailError("");setEmailSuccess("");
  try{
   const email=newEmail.trim().toLowerCase();
   if(email===session.user.email.toLowerCase())throw new Error("Enter a different email address.");
   const client=cloudAuth();
   const check=await client.auth.signInWithPassword({email:session.user.email,password:emailPassword});
   if(check.error||check.data.user?.id!==session.user.id)throw new Error("Current password could not be verified.");
   const {error}=await client.auth.updateUser({email},{emailRedirectTo:new URL("/email-changed.html",window.location.origin).href});
   if(error)throw new Error("Email change could not be requested. Check the address, email configuration or try again later.");
   setNewEmail("");setEmailSuccess("Confirmation requested. Check both your current and new inboxes. Once both addresses are confirmed, sign out and sign in with the new email. Review your report recipient settings afterward.");
  }catch(e){setEmailError(e.message);}
  finally{setEmailPassword("");setEmailBusy(false);}
 }
 return <div className="profile-settings">
  <section className="panel profile-panel">
   <div className="section-heading"><div><h2>Personal and pharmacy details</h2><p className="muted">Contact details are separate from your sign-in email.</p></div><button type="button" className="secondary-button compact-button" disabled={loading||busy} onClick={()=>load()}>Reload</button></div>
   {notice(error)}{notice(success,true)}
   {loading?<p className="muted">Loading profile…</p>:draft&&<form onSubmit={save}>
    <div className="profile-edit-grid">
     {fields.map(([key,label,type,maxLength,required,autoComplete])=><label key={key} className={"field "+(key==="pharmacyAddress"?"profile-wide":"")}><span>{label}</span><input type={type} maxLength={maxLength} minLength={required?2:undefined} required={required} value={draft[key]} autoComplete={autoComplete} disabled={busy} onChange={e=>setDraft(v=>({...v,[key]:e.target.value}))}/></label>)}
    </div>
    {requiresReason&&<label className="field"><span>Reason for change</span><textarea required minLength={3} maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)} placeholder="Briefly explain the change."/></label>}
    <label className="field profile-password"><span>Current owner password</span><input type="password" required autoComplete="current-password" value={password} disabled={busy} onChange={e=>setPassword(e.target.value)} /></label>
    <div className="profile-actions"><button className="secondary-button" type="button" disabled={busy||!dirty} onClick={()=>{setDraft(record.profile);setPassword("");setReason("");setError("");setSuccess("");}}>Cancel changes</button><button className="primary-button" disabled={!dirty||busy||(requiresReason&&reason.trim().length<3)} type="submit">{busy?"Saving…":"Save changes"}</button></div>
   </form>}
  </section>
  <section className="panel profile-panel">
   <div className="section-heading"><div><h2>Change sign-in email</h2><p className="muted">Your current sign-in email is {session.user.email}. Changing it requires email confirmation.</p></div></div>
   {notice(emailError)}{notice(emailSuccess,true)}
   <form onSubmit={changeEmail} className="profile-email-form">
    <label className="field"><span>New sign-in email</span><input type="email" maxLength={254} required autoComplete="email" value={newEmail} disabled={emailBusy} onChange={e=>setNewEmail(e.target.value)}/></label>
    <label className="field"><span>Current password</span><input type="password" required autoComplete="current-password" value={emailPassword} disabled={emailBusy} onChange={e=>setEmailPassword(e.target.value)}/></label>
    <div className="profile-actions"><button className="primary-button" type="submit" disabled={emailBusy}>{emailBusy?"Requesting…":"Request email change"}</button></div>
   </form>
  </section>
 </div>;
}
