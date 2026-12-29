"use strict";
const {createHash}=require("node:crypto");
const escape=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const header=s=>String(s??"").replace(/[\r\n\x00-\x1f\x7f]/g," ").trim().slice(0,100);
const validEmail=s=>typeof s==="string"&&s.length<=254&&/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(s);
function config(env=globalThis.process?.env||{}){
 const key=env.DOSELY_RESEND_API_KEY?.trim(),from=env.DOSELY_MAIL_FROM?.trim();
 return {ready:!!key&&validEmail(from),key,from};
}
class MailError extends Error{
 constructor(code,retry=false){super(code);this.code=code;this.retry=retry;}
}
function mailRow(value){
 const invitePrefix="Open this private signup link: ";
 const isInvite=typeof value==="string"&&value.startsWith(invitePrefix);
 const prefix=isInvite?invitePrefix:"Open this secure confirmation link: ";
 if(typeof value==="string"&&value.startsWith(prefix)){
  const url=value.slice(prefix.length);
  if(/^https:\/\/[^\s<>]+$/.test(url))return '<a href="'+escape(url)+'" style="display:inline-block;padding:12px 18px;background:#0b7467;color:white;text-decoration:none;border-radius:8px">'+(isInvite?"Create account":"Verify email")+'</a><br><span style="display:block;font-size:12px;overflow-wrap:anywhere;word-break:break-all;margin-top:12px">If the button does not open, copy this link into your browser:<br>'+escape(url)+'</span>';
 }
 return escape(value);
}
function payload(workspace,email,subject,sections,cfg=config()){
 if(!cfg.ready)throw new MailError("Provider not configured",true);
 if(!validEmail(email))throw new MailError("Invalid verified recipient");
 const name=header(workspace);
 const brand=/^dosely\b/i.test(name)?name:name+" · Dosely";
 const text=brand+"\n"+subject+"\n\n"+sections.map(([title,rows])=>title+"\n"+rows.join("\n")).join("\n\n");
 return {from:'"'+brand.replace(/[<>"\\]/g,"")+'" <'+cfg.from+">",to:[email],subject:header(subject+" — "+name),text,
 html:'<!doctype html><html lang="en"><body style="font-family:Arial,sans-serif;background:#f3f6f5;padding:20px;color:#183630"><main style="max-width:640px;margin:auto;background:white;border:1px solid #dbe6e1;border-radius:14px;overflow:hidden"><header style="background:#0b7467;color:white;padding:24px"><strong>Dosely</strong><p style="margin:6px 0 0">'+escape(workspace)+'</p></header><div style="padding:24px"><h1 style="font-size:24px">'+escape(subject)+'</h1>'+sections.map(([title,rows])=>'<section style="margin:24px 0"><h2 style="font-size:16px;border-bottom:1px solid #dbe6e1;padding-bottom:8px">'+escape(title)+'</h2>'+rows.map(r=>'<p style="margin:9px 0;line-height:1.5">'+mailRow(r)+'</p>').join("")+'</section>').join("")+'<p style="font-size:12px;color:#61736d">Sent by Dosely for '+escape(workspace)+'.</p></div></main></body></html>'};
}
async function send(p,id,cfg=config(),fetcher=globalThis.fetch){
 if(!cfg.ready)throw new MailError("Provider not configured",true);
 let r;
 try{r=await fetcher("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+cfg.key,"Content-Type":"application/json","Idempotency-Key":"dosely-"+id},body:JSON.stringify(p),signal:AbortSignal.timeout(12000)});}
 catch{throw new MailError("Network or provider timeout",true);}
 if(!r.ok)throw new MailError("Email provider HTTP "+r.status,r.status===408||r.status===409||r.status===429||r.status>=500);
 let data;try{data=await r.json();}catch{throw new MailError("Unconfirmed provider response",true);}
 if(typeof data?.id!=="string"||!data.id)throw new MailError("Unconfirmed provider response",true);
 return data.id;
}
const hash=s=>createHash("sha256").update(s).digest("hex");
module.exports={config,payload,send,hash,validEmail,MailError};
