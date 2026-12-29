import {useEffect,useState} from "react";
import {api} from "./api";
import {Icon} from "./UI";
import {printDate} from "./BatchPicking.jsx";
import "./Alerts.css";

const groups=[
 {kind:"expiry",label:"Expiry alerts",icon:"calendar",detail:"Expired stock and stock expiring within 14 days",empty:"No expired stock or products expiring within 14 days."},
 {kind:"stock",label:"Out of stock",icon:"box",detail:"Items with zero recorded units",empty:"No products are out of stock."},
 {kind:"refunds",label:"Recent refunds",icon:"receipt",detail:"Refunds recorded in the last 14 calendar days",empty:"No refunds recorded in the last 14 calendar days."}
];

const approvalGroup={kind:"approvals",label:"Employee approvals",icon:"bell",detail:"Verified employees waiting for your approval",empty:"No employees awaiting approval."};

export function useAlerts({active,revision,scope}){
 const [kind,setKind]=useState("expiry"),[page,setPage]=useState(1),[refresh,setRefresh]=useState(0);
 const [response,setResponse]=useState(null),[failure,setFailure]=useState(null),[updating,setUpdating]=useState(false),[updateError,setUpdateError]=useState("");
 const requestKind=active?kind:"summary",requestPage=active?page:1;
 const key=scope+":"+requestKind+":"+requestPage;
 useEffect(()=>{
  let alive=true,controller=null,busy=false;
  async function load(){
   if(!alive||busy)return;
   busy=true;controller=new AbortController();
   try{
    const result=await api("/api/alerts?kind="+requestKind+"&page="+requestPage,{signal:controller.signal});
    if(!result.counts||!Array.isArray(result.rows)||!groups.every(g=>result.errors?.[g.kind]||Number.isSafeInteger(result.counts[g.kind])&&result.counts[g.kind]>=0))throw new Error("Invalid alert response.");
    if(alive){setResponse({scope,key,result});setFailure(null);}
   }catch(e){if(alive)setFailure({scope,key,message:e.message});}
   finally{busy=false;}
  }
  load();const timer=setInterval(load,30000);
  window.addEventListener("online",load);window.addEventListener("focus",load);
  return()=>{alive=false;controller?.abort();clearInterval(timer);window.removeEventListener("online",load);window.removeEventListener("focus",load);};
 },[scope,key,revision,refresh,requestKind,requestPage]);
 const recent=response?.scope===scope?response.result:null;
 const failed=failure?.scope===scope&&failure?.key===key?failure.message:"";
 async function mark(row){
  if(updating)return;
  setUpdating(true);setUpdateError("");
  try{const result=await api("/api/alerts/read",{method:"POST",body:{kind, page:recent?.page||page,key:row.alert_key,read:!row.is_read}});setResponse({scope,key,result});setRefresh(v=>v+1);}
  catch(e){setUpdateError(e.message);}finally{setUpdating(false);}
 }
 const current=response?.key===key&&!failed?response.result:null;
 return {mark,updating,updateError,unreadCounts:failed?null:recent?.unreadCounts,data:current,counts:failed?null:recent?.counts??null,error:failed||current?.errors?.[kind]||"",partialError:!!Object.keys(recent?.errors||{}).length,kind,page,
  setKind:k=>{setKind(k);setPage(1);},setPage,reload:()=>setRefresh(v=>v+1)};
}

export function AlertButton({alerts,active,onClick}){
 const tally=alerts.unreadCounts||alerts.counts;
 const total=tally?Object.values(tally).reduce((n,x)=>n+x,0):null;
 return <button type="button" className={"ds-alert-button"+(active?" is-active":"")} aria-label={total===null?"Alerts":`Alerts, ${total} unread alerts`} aria-current={active?"page":undefined} title={alerts.error||alerts.partialError?"Some alerts could not be refreshed":"Open alerts"} onClick={onClick}>
  <Icon name="bell" size={20}/><span>Alerts</span>{total!==null?<span className={"ds-alert-count"+(total?" has-alerts":"")}>{total>99?"99+":total}{alerts.partialError?" + !":""}</span>:alerts.error?<span className="ds-alert-count has-alerts">!</span>:null}
 </button>;
}
const dateTime=v=>new Date(v).toLocaleString(undefined,{timeZone:"Africa/Accra",dateStyle:"medium",timeStyle:"short"});
export default function Alerts({alerts,navigate,canInventory,isOwner}){
 const {data,counts,error,kind,setKind,setPage,reload}=alerts;
 const visibleGroups=isOwner||counts?.approvals!==undefined||kind==="approvals"?[...groups,approvalGroup]:groups;
 const readCell=row=><td>{row.alert_key&&alerts.mark&&<button className="text-link" type="button" disabled={alerts.updating} onClick={()=>alerts.mark(row)}>{row.is_read?"Mark unread":"Mark read"}</button>}</td>;
 const group=visibleGroups.find(g=>g.kind===kind)||groups[0];
 return <section className="ds-alerts-page">
   <div className="ds-alerts-heading"><div><h1>Alerts</h1><p className="muted">Stock, refund and account activity for your business.</p></div><button type="button" className="secondary-button" onClick={reload}>Refresh alerts</button></div>
   <div className="ds-alerts-groups" aria-label="Alert types">{visibleGroups.map(g=><button key={g.kind} type="button" className={"panel ds-alert-summary "+g.kind+(kind===g.kind?" selected":"")} aria-pressed={kind===g.kind} onClick={()=>setKind(g.kind)}><span className="ds-alert-summary-icon"><Icon name={g.icon} size={20}/></span><span>{g.label}</span><strong>{counts?.[g.kind]??"—"}</strong>{alerts.unreadCounts?.[g.kind]!==undefined&&<small>{alerts.unreadCounts[g.kind]} unread</small>}<small>{g.detail}</small></button>)}</div>
   {alerts.partialError&&<p className="notice notice-error" role="status">Some alert types are unavailable. Select a type to see its status; employee requests can also be reviewed in Employee management.</p>}
   <section className="panel ds-alert-list">
    <div className="ds-alert-list-heading"><div><h2>{group.label}</h2><p className="muted">{kind==="expiry"?"Check printed dates before issuing medicines. Do not sell expired stock.":group.detail}</p></div></div>
    {alerts.updateError&&<div className="notice notice-error" role="alert">{alerts.updateError}</div>}
    {error?<div className="notice notice-error" role="alert">Unable to load alerts. {error} <button type="button" className="text-link" onClick={reload}>Retry</button></div>:!data?<p className="muted" role="status">Loading alerts…</p>:!data.rows.length?<div className="ds-alert-empty"><Icon name="check" size={28}/><p>{group.empty}</p></div>:<>
    <div className="ds-alert-table-scroll"><table className="biz-table ds-alert-table"><thead><tr>{kind==="approvals"?<><th>Employee</th><th>Role</th><th>Requested (GMT)</th><th>Action</th></>:kind==="refunds"?<><th>Receipt</th><th>Recorded by</th><th>Date & time (GMT)</th><th>Status</th></>:<><th>Product</th><th>Category</th><th>{kind==="stock"?"Quantity":"Units remaining"}</th>{kind==="expiry"&&<th>Expiry date</th>}<th>Status</th>{canInventory&&<th>Product details</th>}</>}{alerts.mark&&<th>Read status</th>}</tr></thead><tbody>
    {data.rows.map(row=>kind==="approvals"?<tr key={row.id}><td><strong>{row.name}</strong><small>{row.email}</small>{row.phone&&<small>{row.phone}</small>}</td><td>{row.role==="manager"?"Manager":"Staff"}</td><td>{dateTime(row.requested_at)}</td><td><button className="text-link" type="button" onClick={()=>navigate("employees","pending")}>Review request</button></td>{alerts.mark&&readCell(row)}</tr>:kind==="refunds"?<tr key={row.id}><td><strong>{row.invoice}</strong></td><td>{row.actor_name}<small>{row.actor_employee_id}</small></td><td>{dateTime(row.created_at)}</td><td><span className="ds-alert-tag refund">Refund recorded</span>{!!row.stock_returned&&<small>Stock restored</small>}</td>{alerts.mark&&readCell(row)}</tr>:<tr key={row.id+":"+(row.expiry||"stock")} className={kind==="stock"?"ds-stock-empty":row.expiry<=data.today?"ds-expired-row":""}><td><strong>{row.name}</strong><small>{row.sku}</small></td><td>{row.category}</td><td><strong>{row.quantity}</strong></td>{kind==="expiry"&&<td>{printDate(row.expiry)}</td>}<td><span className={"ds-alert-tag "+(kind==="stock"||row.expiry<=data.today?"danger":"warning")}>{kind==="stock"?"Restock needed":row.expiry<=data.today?"Expired":`Expires in ${Math.round((Date.parse(row.expiry)-Date.parse(data.today))/86400000)} days`}</span></td>{canInventory&&<td><button className="text-link" type="button" onClick={()=>navigate("inventory",row.id)}>View product</button></td>}{alerts.mark&&readCell(row)}</tr>)}
    </tbody></table></div>
    <div className="ds-alert-pagination"><button type="button" className="secondary-button" disabled={data.page<=1} onClick={()=>setPage(data.page-1)}>← Previous</button><span>Page {data.page} of {data.pages}</span><button type="button" className="secondary-button" disabled={data.page>=data.pages} onClick={()=>setPage(data.page+1)}>Next →</button></div></>}
   </section>
 </section>;
}
