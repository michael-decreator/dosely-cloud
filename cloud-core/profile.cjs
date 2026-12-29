"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {CatalogueError}=require("./catalogue.cjs"),{validEmail}=require("./emailTransport.cjs");
const fail=(status,message)=>{throw new CatalogueError(status,message);};
const version=p=>createHash("sha256").update(JSON.stringify(p)).digest("hex");
async function getProfile(d,a){
 if(a.user.role!=="owner")fail(403,"Only the owner can manage pharmacy details.");
 const u=await d.prepare("SELECT full_name,phone FROM users WHERE id=?").get(a.user.id);
 const w=await d.prepare("SELECT name,email,phone,address FROM workspaces WHERE id=?").get(a.workspace.id);
 if(!u||!w)fail(404,"Profile unavailable.");
 const profile={fullName:u.full_name,personalPhone:u.phone||"",pharmacyName:w.name,pharmacyEmail:w.email||"",pharmacyPhone:w.phone||"",pharmacyAddress:w.address||""};
 return {profile,version:version(profile)};
}
function validate(body){
 const fields={fullName:[2,120],personalPhone:[0,40],pharmacyName:[2,120],pharmacyEmail:[0,254],pharmacyPhone:[0,40],pharmacyAddress:[0,500]};
 const out={};
 for(const [name,[min,max]] of Object.entries(fields)){
  if(typeof body[name]!=="string")fail(400,"Complete the profile form.");
  const val=body[name].trim();
  if(val.length<min||val.length>max||/[\x00-\x1f\x7f]/.test(val))fail(400,"Check the length and format of your profile details.");
  out[name]=val;
 }
 if(out.pharmacyEmail&&!validEmail(out.pharmacyEmail))fail(400,"Enter a valid pharmacy contact email.");
 for(const name of ["personalPhone","pharmacyPhone"])if(out[name]&&!/^[+0-9() .-]+$/.test(out[name]))fail(400,"Enter a valid telephone number.");
 return out;
}
async function saveProfile(d,a,body,verifiedOwnerId){
 if(a.user.role!=="owner"||verifiedOwnerId!==a.user.id)fail(403,"Confirm your current owner password.");
 const current=await getProfile(d,a);
 if(body.version!==current.version)fail(409,"Profile changed on another device. Reload and try again.");
 const next=validate(body),changed=Object.keys(next).filter(k=>next[k]!==current.profile[k]);
 if(!changed.length)return current;
 const requiresReason=changed.some(k=>String(current.profile[k]||"").trim()!=="");
 const reason=requiresReason?(typeof body.reason==="string"?body.reason.trim():""):"Profile contact details added";
 if(reason.length<3||reason.length>500)fail(400,"Enter a reason for changing existing profile details (3–500 characters).");
 await d.prepare("SELECT dosely_data.update_owner_profile(?::uuid,?,?,?,?,?,?)").get(a.user.id,next.fullName,next.personalPhone,next.pharmacyName,next.pharmacyEmail,next.pharmacyPhone,next.pharmacyAddress);
 await d.prepare("INSERT INTO security_events VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(),a.workspace.id,a.membershipId,a.user.fullName,a.user.employeeId,"profile_updated","Owner and pharmacy profile",JSON.stringify({changedFields:changed,reason}),new Date().toISOString());
 return getProfile(d,a);
}
module.exports={getProfile,saveProfile};
