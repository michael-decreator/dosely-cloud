import {useState} from "react";
import {api} from "./api";
import {Select,MetricIcon} from "./UI";
import "./Backups.css";
function save(text,name,type){
 const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export default function Backups(){
 const [password,setPassword]=useState(""),[pass,setPass]=useState(""),[confirm,setConfirm]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState(""),[type,setType]=useState("sales"),[show,setShow]=useState(false);
 async function download(e){
  e.preventDefault();if(busy||pass!==confirm||pass.length<12)return;
  setBusy(true);setError("");setMessage("");
  try{const data=await api("/api/backups/download",{method:"POST",body:{password,passphrase:pass}});
   save(data.file,"Dosely-"+data.summary.createdAt.slice(0,10)+".doselycloud","application/octet-stream");
   setMessage("Encrypted backup downloaded: "+data.summary.items+" items, "+data.summary.sales+" sales. Store a private copy off-site.");
  }catch(e){setError(e.message);}finally{setPass("");setConfirm("");setPassword("");setBusy(false);}
 }
 async function csv(){
  setBusy(true);setError("");setMessage("");try{const data=await api("/api/backups/export",{method:"POST",body:{type}});save(data.csv,"Dosely-"+type+".csv","text/csv;charset=utf-8");setMessage("CSV export downloaded.");}catch(e){setError(e.message);}finally{setBusy(false);}
 }
 return <section className="biz-page backup-page">
  <header className="biz-heading"><div><h1>Backup &amp; recovery</h1><p className="muted">Protect your cloud business records and store an independent encrypted copy.</p></div></header>
  {error&&<div className="notice notice-error" role="alert">{error}</div>}{message&&<div className="notice notice-success" role="status">{message}</div>}
  <div className="backup-layout">
   <section className="panel biz-panel"><MetricIcon label="Portable backup"/><h2>Download encrypted backup</h2><p className="muted">Includes business records, inventory and sales. Excludes login credentials and email history.</p>
    <form className="biz-form" onSubmit={download}>
     <label className="field"><span>Current owner password</span><input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)}/></label>
     <label className="field"><span>New backup passphrase</span><input type="password" autoComplete="new-password" required minLength={12} maxLength={256} value={pass} onChange={e=>setPass(e.target.value)}/></label>
     <label className="field"><span>Repeat backup passphrase</span><input type="password" autoComplete="new-password" required minLength={12} maxLength={256} value={confirm} onChange={e=>setConfirm(e.target.value)}/></label>
     <p className="muted">Remember the passphrase. We cannot recover it.</p><button className="primary-button" disabled={busy||!password||pass.length<12||pass!==confirm}>{busy?"Working…":"Download backup"}</button>
    </form>
   </section>
   <section className="panel biz-panel"><MetricIcon label="Export"/><h2>Export records</h2><p className="muted">Download a CSV for your own records. CSV is not a full backup.</p><label className="field"><span>Report</span><Select value={type} onChange={e=>setType(e.target.value)}><option value="sales">Sales</option><option value="stock">Inventory and expiry receipts</option><option value="expenses">Expenses</option><option value="suppliers">Suppliers</option></Select></label><button className="secondary-button" disabled={busy} onClick={csv}>Export CSV</button><hr/><h2>Automatic cloud backups</h2><p>When configured, the server scheduler saves one encrypted snapshot per day to private cloud storage. The administrator must verify the backup schedule in Supabase.</p><p className="muted">Regularly download an independent encrypted backup. Cloud snapshots alone do not protect against losing the entire cloud project.</p><button className="secondary-button" onClick={()=>setShow(v=>!v)}>{show?"Hide restore instructions":"Restore instructions"}</button>{show&&<p>Contact the administrator. Restore only to an empty staging copy with the matching workspace and account identities; verify figures before any production switch. Never send your passphrase by email.</p>}</section>
  </div>
 </section>;
}
