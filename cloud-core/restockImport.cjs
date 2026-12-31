"use strict";
const {randomUUID,createHash}=require("node:crypto"),cat=require("./catalogue.cjs");
const fail=(status,message)=>{throw new cat.CatalogueError(status,message);};
const columns=["line_reference","product_name","category","variant","sku","quantity","unit_cost","expiry_date","supplier","shelf_location"];
const norm=v=>String(v??"").normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
const today=()=>new Date().toISOString().slice(0,10);
const active=i=>!i.deleted&&!i.product_deleted&&!i.category_deleted&&!i.archived&&!i.category_archived;
const display=i=>({id:i.id,product_name:i.product_name,category:i.category_name,variant:i.variant,sku:i.sku,expiry_policy:i.expiry_policy});
const words=v=>norm(v).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function suggestions(items,raw){
 const tokens=words(raw.product_name),sorted=tokens.slice().sort().join(" ");
 return items.filter(active).map(i=>{
  const t=words(i.product_name);
  return {i,score:(raw.sku&&norm(raw.sku)===norm(i.sku)?100:0)+(sorted&&sorted===t.slice().sort().join(" ")?20:0)+tokens.filter(x=>t.includes(x)).length+(norm(raw.product_name)&&norm(i.product_name).includes(norm(raw.product_name))?4:0)};
 }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,5).map(x=>display(x.i));
}
function rawInput(input){
 if(!input||typeof input!=="object"||Array.isArray(input))fail(400,"Invalid CSV row.");
 return Object.fromEntries(columns.map(k=>{
  const v=input[k]??"";
  if(typeof v!=="string"||v.length>300||v.includes("\0"))fail(400,"CSV cells must contain text of at most 300 characters.");
  return [k,v.trim()];
 }));
}
const validDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
function evaluate(row,items,suppliers){
 const r=row.input,issues=[];
 let match=null,quantity=null,cost=null,supplier=null;
 const possible=items.filter(i=>norm(i.product_name)===norm(r.product_name)&&norm(i.category_name)===norm(r.category)&&norm(i.variant)===norm(r.variant));
 if(!r.line_reference||r.line_reference.length>100)issues.push("Enter a unique delivery line reference (up to 100 characters).");
 if(!r.product_name)issues.push("Product name is required.");
 if(!r.category)issues.push("Category is required.");
 if(row.selected_id) {
  match=items.find(i=>i.id===row.selected_id)||null;
  if(!match||!possible.some(i=>i.id===match.id)||(r.sku&&norm(r.sku)!==norm(match.sku))){
   issues.push("The selected item changed or is no longer available. Choose it again.");match=null;
  }
 }else if(r.product_name&&r.category){
  const matches=r.sku?possible.filter(i=>norm(i.sku)===norm(r.sku)):possible;
  if(matches.length===1)match=matches[0];
  else issues.push(matches.length>1?"Multiple exact matches. Select the exact item or SKU.":"No exact product, category, variant and SKU match. Select the correct existing item.");
 }
 if(match){
  if(!active(match))issues.push("This product or category is archived or deleted.");
  if(match.available===null)issues.push("Record opening stock in Inventory first.");
  if(match.expiry_policy==="unclassified")issues.push("Set and verify the expiry policy in Inventory first.");
  if(match.expiry_policy==="dated"&&(!validDate(r.expiry_date)||r.expiry_date<=today()))issues.push("Enter a valid future expiry date (YYYY-MM-DD).");
  if(match.expiry_policy==="none"&&r.expiry_date)issues.push("This item does not use expiry dates. Leave expiry blank.");
 } else if(r.expiry_date&&(!validDate(r.expiry_date)||r.expiry_date<=today()))issues.push("Expiry date must be a valid future date (YYYY-MM-DD).");
 if(!/^\d{1,9}$/.test(r.quantity)||Number(r.quantity)<1||Number(r.quantity)>100000000)issues.push("Quantity must be a positive whole number.");
 else quantity=Number(r.quantity);
 try{cost=cat.decimal(r.unit_cost,100000000,"Purchase unit cost");}catch(e){issues.push(e.message);}
 if(r.supplier){
  const matches=suppliers.filter(s=>norm(s.name)===norm(r.supplier)&&!s.archived);
  if(matches.length!==1)issues.push("Supplier is not an exact active supplier match. Correct it or leave blank.");
  else supplier=matches[0];
 }
 if(r.shelf_location.length>100)issues.push("Shelf location must be at most 100 characters.");
 if(match&&quantity!==null&&match.available!==null&&match.available+quantity>100000000)issues.push("Receipt would exceed the supported stock balance.");
 const signature=match&&quantity!==null&&cost!==null?JSON.stringify([match.id,quantity,cost,r.expiry_date,supplier?.id||"",norm(r.shelf_location)]):null;
 return {...row,selected_id:row.selected_id||match?.id||null,match:match?display(match):null,suggestions:match?[]:suggestions(items,r),quantity,cost,supplier_id:supplier?.id||"",signature,issues,status:issues.length?"attention":"ready"};
}
// All rows are reviewed together. Earlier valid lines win identical receipt
// fingerprints; duplicate line references are blocked until explicitly corrected.
function review(rows,items,suppliers){
 const result=rows.map(r=>["applied","skipped"].includes(r.status)?r:evaluate(r,items,suppliers));
 const refs=new Map(),seen=new Set(),balances=new Map(items.map(i=>[i.id,i.available]));
 for(const r of result)if(r.status!=="skipped"){
  const key=norm(r.input.line_reference);if(key)refs.set(key,(refs.get(key)||0)+1);
  if(r.status==="applied"&&r.signature)seen.add(r.signature);
 }
 for(const r of result){
  if(["applied","skipped"].includes(r.status))continue;
  if(refs.get(norm(r.input.line_reference))>1)r.issues.push("Duplicate delivery line reference. Correct it or discard the duplicate.");
  if(r.signature&&seen.has(r.signature))r.issues.push("Duplicate receipt in this delivery. Discard the duplicate or correct its actual details.");
  if(!r.issues.length){
   const available=balances.get(r.match.id);
   if(available+r.quantity>100000000)r.issues.push("Combined receipt quantities would exceed the supported stock balance.");
   else {balances.set(r.match.id,available+r.quantity);seen.add(r.signature);}
  }
  r.status=r.issues.length?"attention":"ready";
 }
 return result;
}
async function context(d,a){
 const w=a.workspace.id;
 // Only existing items are eligible. Fetch stock balances, identity and supplier options.
 const items=await d.prepare(`SELECT i.id,i.sku,i.variant,i.expiry_policy,i.version,i.archived,i.deleted,
 p.name AS product_name,p.deleted AS product_deleted,c.name AS category_name,c.deleted AS category_deleted,c.archived AS category_archived,
 balance.available FROM catalogue_items i
 JOIN catalogue_products p ON p.workspace_id=i.workspace_id AND p.id=i.product_id
 JOIN catalogue_categories c ON c.workspace_id=p.workspace_id AND c.id=p.category_id
 LEFT JOIN (SELECT item_id,SUM(delta) available FROM catalogue_stock_movements WHERE workspace_id=? GROUP BY item_id) balance ON balance.item_id=i.id
 WHERE i.workspace_id=? ORDER BY p.name,i.variant`).all(w,w);
 const suppliers=await d.prepare("SELECT id,name,archived FROM procurement_suppliers WHERE workspace_id=? ORDER BY name").all(w);
 return {items,suppliers};
}
function detail(record){const {rows_json,content_hash,delivery_key,...meta}=record;return {...meta,rows:JSON.parse(rows_json)};}
async function get(d,a,id){
 const r=await d.prepare("SELECT * FROM restock_imports WHERE workspace_id=? AND id=?").get(a.workspace.id,id);
 if(!r)fail(404,"Restock delivery not found.");return detail(r);
}
async function list(d,a,q){
 const offset=Number(q.offset||0);if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)fail(400,"Invalid page.");
 const result=await d.prepare(`SELECT id,delivery_reference,filename,created_at,created_by,updated_at,version,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='attention') AS attention,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='ready') AS ready,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='applied') AS applied,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='skipped') AS skipped
 FROM restock_imports WHERE workspace_id=? ORDER BY updated_at DESC,id LIMIT 51 OFFSET ?`).all(a.workspace.id,offset);
 return {imports:result.slice(0,50),more:result.length>50};
}
async function attention(d,a,q){
 const offset=Number(q.offset||0);if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)fail(400,"Invalid page.");
 const result=await d.prepare(`SELECT d.id AS delivery_id,d.delivery_reference,r::text AS row_json
 FROM restock_imports d CROSS JOIN LATERAL jsonb_array_elements(d.rows_json::jsonb) r
 WHERE d.workspace_id=? AND r->>'status'='attention'
 ORDER BY d.updated_at DESC,d.id,(r->>'line')::integer LIMIT 51 OFFSET ?`).all(a.workspace.id,offset);
 return {rows:result.slice(0,50).map(({row_json,...meta})=>({...meta,row:JSON.parse(row_json)})),more:result.length>50};
}
async function create(d,a,b){
 const ref=typeof b.deliveryReference==="string"?b.deliveryReference.trim():"",key=norm(ref);
 if(!ref||ref.length>120||key.length>240||ref.includes("\0"))fail(400,"Enter a unique invoice or delivery reference.");
 const previous=await d.prepare("SELECT * FROM restock_imports WHERE workspace_id=? AND delivery_key=?").get(a.workspace.id,key);
 if(previous)return {delivery:detail(previous),existing:true};
 if(!Array.isArray(b.rows)||!b.rows.length||b.rows.length>100)fail(400,"Upload 1–100 medicine rows per delivery.");
 const filename=typeof b.filename==="string"?b.filename.trim().slice(0,200):"";
 if(!filename||filename.includes("\0"))fail(400,"Choose a CSV file.");
 const rows=b.rows.map((x,i)=>{const raw=rawInput(x);return {id:randomUUID(),line:i+2,original:raw,input:raw};});
 const contentHash=createHash("sha256").update(JSON.stringify(rows.map(r=>JSON.stringify(columns.filter(c=>c!=="line_reference").map(c=>norm(r.input[c])))).sort())).digest("hex");
 const same=await d.prepare("SELECT delivery_reference FROM restock_imports WHERE workspace_id=? AND content_hash=? LIMIT 1").get(a.workspace.id,contentHash);
 if(same&&b.distinctDelivery!==true)fail(409,"An identical CSV was already saved as "+same.delivery_reference+". Reuse that reference, or confirm that this is a genuinely separate delivery.");
 const {items,suppliers}=await context(d,a),reviewed=review(rows,items,suppliers),now=new Date().toISOString(),id=randomUUID();
 await d.prepare("INSERT INTO restock_imports(id,workspace_id,delivery_reference,delivery_key,content_hash,filename,created_at,created_by,updated_at,rows_json) VALUES(?,?,?,?,?,?,?,?,?,?)").run(id,a.workspace.id,ref,key,contentHash,filename,now,a.user.fullName,now,JSON.stringify(reviewed));
 return {delivery:await get(d,a,id),existing:false};
}
async function save(d,a,delivery,rows){
 await d.prepare("UPDATE restock_imports SET rows_json=?,updated_at=?,version=version+1 WHERE workspace_id=? AND id=?").run(JSON.stringify(rows),new Date().toISOString(),a.workspace.id,delivery.id);
 return {delivery:await get(d,a,delivery.id)};
}
async function correct(d,a,id,rowId,b){
 const delivery=await get(d,a,id);
 if(b.version!==delivery.version)fail(409,"This delivery changed. Reload it before editing.");
 const row=delivery.rows.find(r=>r.id===rowId);if(!row)fail(404,"CSV row not found.");
 if(["applied","skipped"].includes(row.status))fail(409,"This row has already been finalized.");
 const {items,suppliers}=await context(d,a);
 const reason=typeof b.reason==="string"?b.reason.trim():"";
 if(reason.length<3||reason.length>250)fail(400,"Enter a reason for correcting or discarding this imported row.");
 let updated={...row,review:{by:a.user.fullName,employeeId:a.user.employeeId,at:new Date().toISOString(),reason}};
 if(b.discard===true)updated.status="skipped";
 else{
  const item=items.find(i=>i.id===b.itemId&&active(i));
  if(!item)fail(400,"Choose the exact existing product and variant.");
  const input=rawInput(b.input);
  updated={...updated,selected_id:item.id,input:{...input,product_name:item.product_name,category:item.category_name,variant:item.variant,sku:item.sku}};
 }
 return save(d,a,delivery,review(delivery.rows.map(r=>r.id===rowId?updated:r),items,suppliers));
}
async function apply(d,a,id,b){
 const delivery=await get(d,a,id);
 if(!Array.isArray(b.rowIds)||!b.rowIds.length||b.rowIds.length>25||new Set(b.rowIds).size!==b.rowIds.length||b.rowIds.some(id=>!delivery.rows.some(r=>r.id===id)))fail(400,"Select 1–25 reviewed rows.");
 // A retry after a committed response was lost is harmless.
 if(b.rowIds.every(id=>delivery.rows.find(r=>r.id===id).status==="applied"))return {delivery,appliedCount:0};
 if(b.version!==delivery.version)fail(409,"This delivery changed. Reload and review before applying.");
 if(b.rowIds.some(id=>delivery.rows.find(r=>r.id===id).status!=="ready"))fail(409,"Only ready rows can be applied.");
 const {items,suppliers}=await context(d,a),rows=review(delivery.rows,items,suppliers);
 // Don't remap an already-reviewed line after changes to the catalogue.
 for(const r of rows)if(b.rowIds.includes(r.id)&&r.status==="ready"&&r.match.id!==delivery.rows.find(x=>x.id===r.id).match.id){r.status="attention";r.issues.push("Item changed since preview. Review and select the correct item again.");}
 const versions=new Map(items.map(i=>[i.id,i.version]));let appliedCount=0;
 for(const r of rows)if(b.rowIds.includes(r.id)&&r.status==="ready"){
  const i=items.find(x=>x.id===r.match.id);
  const receipt=await cat.receivePurchaseLine(d,a,i.id,{version:versions.get(i.id),quantity:r.quantity,unitCost:r.input.unit_cost,expiryDate:r.input.expiry_date,expiryPolicy:i.expiry_policy,supplierId:r.supplier_id,shelfLocation:r.input.shelf_location,reason:"Bulk restock: "+delivery.delivery_reference+" / "+r.input.line_reference});
  versions.set(i.id,versions.get(i.id)+1);
  r.status="applied";r.applied={batchId:receipt.batch.id,by:a.user.fullName,employeeId:a.user.employeeId,at:new Date().toISOString()};appliedCount++;
 }
 // Inventory receipt and queue status commit in the same transaction.
 return {...await save(d,a,delivery,rows),appliedCount};
}
module.exports={columns,review,create,list,attention,get,correct,apply};
