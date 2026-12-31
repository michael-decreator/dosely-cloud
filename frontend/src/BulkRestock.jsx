import {useEffect,useState,useRef} from "react";
import {api} from "./api";
import {SearchPicker,productOption} from "./SearchPicker";
import {columns,parseRestockCsv,csvText,downloadCsv} from "./restockCsv";
import "./BulkRestock.css";
const base="/api/catalogue/restock-imports";
const label={line_reference:"Line reference",product_name:"Product name",category:"Category",variant:"Variant / strength",sku:"SKU",quantity:"Quantity received",unit_cost:"Unit purchase cost",expiry_date:"Expiry date (YYYY-MM-DD)",supplier:"Supplier (optional)",shelf_location:"Shelf location (optional)"};
const statusLabel={ready:"Ready",attention:"Needs attention",applied:"Restocked",skipped:"Discarded"};
const total=(rows,status)=>rows.filter(r=>r.status===status).length;
const option=i=>productOption(i);
export default function BulkRestock({items,onApplied,disabled=false}){
 const [imports,setImports]=useState([]),[delivery,setDelivery]=useState(null),[offset,setOffset]=useState(0),[more,setMore]=useState(false);
 const [attention,setAttention]=useState(null),[attentionOffset,setAttentionOffset]=useState(0);
 const [reference,setReference]=useState(""),[file,setFile]=useState(null),[distinctDelivery,setDistinctDelivery]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [filter,setFilter]=useState("all"),[editing,setEditing]=useState(null),[confirm,setConfirm]=useState(false);
 const inputRef=useRef(null),lock=useRef(false);
 const ready=delivery?.rows.filter(r=>r.status==="ready")||[];
 const options=items.filter(i=>!i.deleted&&!i.product_deleted&&!i.category_deleted&&!i.archived&&!i.category_archived).map(option);
 async function refresh(page=offset){const r=await api(base+"?offset="+page);setImports(r.imports);setMore(r.more);setOffset(page);}
 useEffect(()=>{refresh(0).catch(e=>setError(e.message));},[]);
 async function perform(work){
  if(lock.current||disabled)return;lock.current=true;setBusy(true);setError("");setNotice("");
  try{await work();}catch(e){setError(e.message);}finally{setBusy(false);lock.current=false;}
 }
 const accept=r=>{setAttention(null);setDelivery(r.delivery);setEditing(null);setConfirm(false);};
 async function upload(e){
  e.preventDefault();
  await perform(async()=>{
   if(!reference.trim()||!file)throw new Error("Enter a delivery reference and select a CSV file.");
   if(!file.name.toLowerCase().endsWith(".csv")||file.size>115000)throw new Error("Choose a CSV UTF-8 file up to 115 KB.");
   const rows=parseRestockCsv(await file.text()),body={deliveryReference:reference.trim(),filename:file.name,rows,distinctDelivery};
   if(new TextEncoder().encode(JSON.stringify(body)).length>120000)throw new Error("CSV data is too large. Use smaller deliveries with distinct part references.");
   const r=await api(base,{method:"POST",body});accept(r);setFilter("all");setReference("");setFile(null);setDistinctDelivery(false);if(inputRef.current)inputRef.current.value="";
   setNotice(r.existing?"This delivery reference is already saved. Its existing review is open; no new stock was added.":"CSV saved for review. No stock has been added yet.");
   await refresh(0);
  });
 }
 function edit(row){setConfirm(false);setEditing({row,itemId:row.match?.id||"",input:{...row.input},reason:""});}
 async function saveRow(e,discard=false){
  e?.preventDefault();
  await perform(async()=>{
   if(editing.reason.trim().length<3)throw new Error("Enter a reason for the correction or discard.");
   if(!discard&&!editing.itemId)throw new Error("Select the exact existing product.");
   const r=await api(base+"/"+delivery.id+"/rows/"+editing.row.id,{method:"PUT",body:{version:delivery.version,reason:editing.reason,itemId:editing.itemId,input:editing.input,discard}});
   accept(r);setNotice(discard?"Row discarded. Stock was not changed.":"Row saved and validated. Review its status before applying.");await refresh(0);
  });
 }
 async function apply(){
  await perform(async()=>{
   const r=await api(base+"/"+delivery.id+"/apply",{method:"POST",body:{version:delivery.version,rowIds:ready.slice(0,25).map(x=>x.id)}});
   accept(r);setNotice(r.appliedCount+" receipt"+(r.appliedCount===1?"":"s")+" recorded in cloud inventory. Review any remaining rows.");
   await refresh(0);onApplied?.();
  });
 }
 const load=(id,nextFilter="all")=>perform(async()=>{accept(await api(base+"/"+id));setFilter(nextFilter);});
 const loadAttention=(page=0)=>perform(async()=>{setAttention(await api(base+"/attention?offset="+page));setAttentionOffset(page);setDelivery(null);setEditing(null);setConfirm(false);});
 const exportIssues=()=>downloadCsv("Dosely-Restock-Attention.csv",csvText(delivery.rows.filter(r=>r.status==="attention").map(r=>({...r.input,original_product:r.original.product_name,issues:r.issues.join("; ")})),[...columns,"original_product","issues"]));
 return <div className="bulk-restock">
  <section className="bulk-heading"><div><h2>Bulk restock</h2><p className="muted">Receive existing medicines in batches. New products are never created by an import.</p></div><button type="button" className="secondary-button" onClick={()=>downloadCsv("Dosely-Restock-Template.csv",csvText([]))}>Download CSV template</button></section>
  <form onSubmit={upload} className="bulk-upload">
   <div className="field"><label htmlFor="bulk-reference">Delivery / invoice reference</label><input id="bulk-reference" required maxLength={120} value={reference} onChange={e=>{setReference(e.target.value);setDistinctDelivery(false);}} placeholder="e.g. SUP-2026-001"/><small>Use the same reference if retrying the same delivery.</small></div>
   <div className="field"><label htmlFor="bulk-file">Medicine CSV file</label><input ref={inputRef} id="bulk-file" type="file" accept=".csv,text/csv" required onChange={e=>{setFile(e.target.files?.[0]||null);setDistinctDelivery(false);}}/><small>Excel → Save As → CSV UTF-8 (comma-delimited), up to 100 rows.</small></div>
   <button className="primary-button" disabled={busy||disabled} type="submit">Upload &amp; review</button>{error.startsWith("An identical CSV")&&<label className="bulk-distinct"><input type="checkbox" checked={distinctDelivery} onChange={e=>setDistinctDelivery(e.target.checked)}/> This is a separate physical delivery, not a retry.</label>}
  </form>
  <details className="bulk-format"><summary>CSV format and example</summary><div className="catalogue-scroll"><table className="catalogue-table"><thead><tr>{columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody><tr>{["1","Well Baby","Medicines","Syrup 150 ml","DS-123","12","18.50","2029-08-31","Example supplier","A1"].map((v,i)=><td key={i}>{v}</td>)}</tr></tbody></table></div><p className="muted">Use the exact existing product name, category and variant. SKU is optional but recommended. Leave variant blank for an item without variants. Unit cost is per unit, not the total invoice cost. Leave expiry blank only for non-expiring items. Supplier and shelf location are optional. Each physical batch needs its own line reference. The import does not record supplier payments.</p></details>
  {error&&<p className="notice notice-error" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}
  <section className="bulk-history"><div className="bulk-heading"><h3>Saved deliveries</h3><div className="bulk-actions"><button className="secondary-button" disabled={busy||disabled} onClick={()=>loadAttention()}>All items needing attention</button><button className="secondary-button" disabled={busy||disabled} onClick={()=>perform(()=>refresh(offset))}>Refresh deliveries</button></div></div>
   {imports.length?<div className="catalogue-scroll"><table className="catalogue-table"><thead><tr><th>Delivery</th><th>Ready</th><th>Needs attention</th><th>Restocked</th><th>Discarded</th><th></th></tr></thead><tbody>{imports.map(d=><tr key={d.id}><td><strong>{d.delivery_reference}</strong><small>{d.filename} · {d.created_by}</small></td><td>{d.ready}</td><td>{d.attention}</td><td>{d.applied}</td><td>{d.skipped}</td><td><button className="text-link" disabled={busy||disabled} onClick={()=>load(d.id)}>Review delivery</button></td></tr>)}</tbody></table></div>:<p className="muted">No saved deliveries on this page.</p>}
   {(offset>0||more)&&<div className="bulk-actions"><button className="secondary-button" disabled={busy||offset===0||disabled} onClick={()=>perform(()=>refresh(Math.max(0,offset-50)))}>Previous</button><button className="secondary-button" disabled={busy||!more||disabled} onClick={()=>perform(()=>refresh(offset+50))}>Next</button></div>}
  </section>
  {attention&&<section className="bulk-review">
   <div className="bulk-heading"><h3>Needs attention — all deliveries</h3><button className="secondary-button" onClick={()=>loadAttention(attentionOffset)} disabled={busy||disabled}>Refresh queue</button></div>
   <div className="catalogue-scroll"><table className="catalogue-table"><thead><tr><th>Delivery</th><th>Uploaded medicine</th><th>Quantity / expiry</th><th>Issue</th><th>Action</th></tr></thead><tbody>{attention.rows.map(({delivery_id,delivery_reference,row:r})=><tr key={r.id}><td>{delivery_reference}</td><td><strong>{r.original.product_name||"Missing name"}</strong><small>{r.original.category} · {r.original.variant||"No variant"}</small></td><td>{r.input.quantity||"—"}<small>{r.input.expiry_date||"—"}</small></td><td>{r.issues.map((issue,i)=><small key={i} className="bulk-issue">{issue}</small>)}</td><td><button className="text-link" onClick={()=>load(delivery_id,"attention")} disabled={busy||disabled}>Resolve in delivery</button></td></tr>)}</tbody></table></div>
   {!attention.rows.length&&<p className="muted">No unresolved rows on this page.</p>}
   {(attentionOffset>0||attention.more)&&<div className="bulk-actions"><button className="secondary-button" disabled={busy||attentionOffset===0} onClick={()=>loadAttention(Math.max(0,attentionOffset-50))}>Previous</button><button className="secondary-button" disabled={busy||!attention.more} onClick={()=>loadAttention(attentionOffset+50)}>Next</button></div>}
  </section>}
  {delivery&&<section className="bulk-review">
   <div className="bulk-heading"><div><h3>Review: {delivery.delivery_reference}</h3><p className="muted">{delivery.filename} · Saved in the cloud</p></div><div className="bulk-actions"><button className="secondary-button" disabled={busy||disabled} onClick={()=>load(delivery.id)}>Reload review</button><button className="secondary-button" disabled={!total(delivery.rows,"attention")} onClick={exportIssues}>Export attention CSV</button></div></div>
   <nav className="bulk-filters" aria-label="Restock review filters">{["all","ready","attention","applied","skipped"].map(s=><button type="button" key={s} className={filter===s?"selected":""} onClick={()=>setFilter(s)}>{s==="all"?"All":statusLabel[s]} ({s==="all"?delivery.rows.length:total(delivery.rows,s)})</button>)}</nav>
   <div className="bulk-apply"><p>{ready.length?ready.length+" ready rows. Review quantities and matches before applying.":"No ready rows."} Rows needing attention are never applied.</p>{ready.length>0&&<button className="primary-button" disabled={busy||disabled||!!editing} onClick={()=>setConfirm(true)}>Apply {Math.min(25,ready.length)} ready rows</button>}</div>
   {confirm&&<div className="bulk-confirm" role="alert"><strong>Confirm stock receipt</strong><p>Receive the next {Math.min(25,ready.length)} ready rows into their existing medicines? This adds the quantities and records expiry batches. It does not create products or pay suppliers.</p><div className="bulk-actions"><button className="primary-button" disabled={busy||disabled} onClick={apply}>Confirm restock</button><button className="secondary-button" disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button></div></div>}
   {editing&&<form className="bulk-editor" onSubmit={saveRow}><h3>Resolve CSV row {editing.row.line}</h3><p>Uploaded: <strong>{editing.row.original.product_name||"(blank)"}</strong> · {editing.row.original.category||"No category"} · {editing.row.original.variant||"No variant"}</p>
    {editing.row.suggestions?.length>0&&<div className="bulk-suggestions"><strong>Possible matches — select only after checking the packaging</strong>{editing.row.suggestions.map(i=><button type="button" className="secondary-button" key={i.id} onClick={()=>setEditing(v=>({...v,itemId:i.id}))}>{i.product_name}{i.variant?" · "+i.variant:""} · {i.category} · {i.sku}</button>)}</div>}
    <SearchPicker label="Exact existing item" options={options} value={editing.itemId} onChange={itemId=>setEditing(v=>({...v,itemId}))} placeholder="Search product, strength or SKU" disabled={busy||disabled}/>
    <div className="bulk-edit-fields">{columns.filter(c=>!["product_name","category","variant","sku"].includes(c)).map(c=><label key={c} className="field"><span>{label[c]}</span><input value={editing.input[c]} disabled={busy||disabled} onChange={e=>setEditing(v=>({...v,input:{...v.input,[c]:e.target.value}}))}/></label>)}</div>
    <label className="field"><span>Reason for correction / discard</span><input required minLength={3} maxLength={250} value={editing.reason} onChange={e=>setEditing(v=>({...v,reason:e.target.value}))}/></label>
    <div className="bulk-actions"><button className="primary-button" disabled={busy||disabled}>Save correction</button><button type="button" className="secondary-button" disabled={busy||disabled||editing.reason.trim().length<3} onClick={()=>saveRow(null,true)}>Discard row</button><button type="button" className="secondary-button" onClick={()=>setEditing(null)}>Cancel</button></div>
   </form>}
   <div className="catalogue-scroll"><table className="catalogue-table bulk-table"><thead><tr><th>CSV row / uploaded medicine</th><th>Matched item</th><th>Quantity / unit cost</th><th>Expiry / supplier</th><th>Status</th><th>Action</th></tr></thead><tbody>{delivery.rows.filter(r=>filter==="all"||r.status===filter).map(r=><tr key={r.id}><td><strong>#{r.line} · {r.original.product_name||"Missing name"}</strong><small>{r.original.category} {r.original.variant} · Line {r.input.line_reference||"—"}</small></td><td>{r.match?<><strong>{r.match.product_name}{r.match.variant?" · "+r.match.variant:""}</strong><small>{r.match.category} · {r.match.sku}</small></>:"Not matched"}</td><td>{r.input.quantity||"—"}<small>{r.input.unit_cost||"—"}</small></td><td>{r.input.expiry_date||"—"}<small>{r.input.supplier||"Not specified"}</small></td><td><span className={"catalogue-badge "+(r.status==="attention"?"low":r.status==="skipped"?"archived":"active")}>{statusLabel[r.status]}</span>{r.issues?.map((issue,i)=><small key={i} className="bulk-issue">{issue}</small>)}{r.applied&&<small>{r.applied.by} · {new Date(r.applied.at).toLocaleString()}</small>}</td><td>{["ready","attention"].includes(r.status)&&<button className="text-link" disabled={busy||disabled} onClick={()=>edit(r)}>{r.status==="attention"?"Resolve":"Edit row"}</button>}</td></tr>)}</tbody></table></div>
   {!delivery.rows.some(r=>filter==="all"||r.status===filter)&&<p className="muted">No rows in this section.</p>}
  </section>}
 </div>;
}
