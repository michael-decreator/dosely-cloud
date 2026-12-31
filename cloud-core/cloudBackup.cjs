"use strict";
const {Buffer}=require("node:buffer");
const {randomBytes,createCipheriv,createDecipheriv,pbkdf2Sync,createHash}=require("node:crypto");
const {CatalogueError}=require("./catalogue.cjs");
const {txWork}=require("./cloudServices.cjs");
const fail=(s,m)=>{throw new CatalogueError(s,m)};
const tables=["workspaces","users","memberships","workspace_settings","catalogue_categories","catalogue_products","catalogue_items","catalogue_preferences","procurement_suppliers","catalogue_batches","catalogue_stock_movements","catalogue_audit","business_sales","business_sale_lines","business_sale_picks","business_expenses","business_refunds","business_cash_counts","procurement_invoices","procurement_lines","procurement_payments","procurement_supplier_events","supplier_spending","workspace_revision","employee_permissions","security_events","expense_request_refs","business_customers","customer_sale_links","catalogue_barcodes","operations_events","email_report_settings","restock_imports"];
const MAX=8*1024*1024,format="dosely-cloud-v1";
const digest=s=>createHash("sha256").update(s).digest("hex");
async function snapshot(d,a=null,now=Date.now()){
 const workspace=(await d.prepare("SELECT id,name FROM workspaces").get());
 if(!workspace||a&&a.workspace.id!==workspace.id)fail(403,"Pharmacy unavailable.");
 const data={};let size=0;
 for(const t of tables){
  // Return PostgreSQL JSON rather than normalizing identity/ledger bigint values.
  // Values are encoded as text inside the JSON to avoid precision loss on restore.
  const estimate=await d.prepare("SELECT COALESCE(SUM(octet_length(to_jsonb(t)::text)),0) n FROM "+t+" t").get();
  if(size+estimate.n>MAX)fail(413,"Backup exceeds cloud download limit. Use administrator database export.");
  const rows=await d.prepare("SELECT to_jsonb(t)::text record FROM "+t+" t LIMIT 100001").all();
  if(rows.length>100000)fail(413,"Backup too large for the cloud download; use the administrator database export.");
  data[t]=rows.map(r=>r.record);
  size+=Buffer.byteLength(JSON.stringify(data[t]));if(size>MAX)fail(413,"Backup exceeds the cloud download limit. Use administrator database export.");
 }
 const manifest={format,workspace,createdAt:new Date(now).toISOString(),tables:data};
 const body=JSON.stringify(manifest);
 return {body,digest:digest(body),summary:{workspace,createdAt:manifest.createdAt,items:data.catalogue_items.length,sales:data.business_sales.length,expenses:data.business_expenses.length,suppliers:data.procurement_suppliers.length}};
}
function keyFor(passphrase,salt){
 if(typeof passphrase!=="string"||[...passphrase].length<12||passphrase.length>256)fail(400,"Choose a backup passphrase of 12–256 characters.");
 return pbkdf2Sync(passphrase,salt,310000,32,"sha256");
}
function seal(snapshot,key,salt=null){
 const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,iv);cipher.setAAD(Buffer.from(format));
 const body=Buffer.concat([cipher.update(snapshot.body,"utf8"),cipher.final()]);
 return JSON.stringify({format,algorithm:"AES-256-GCM",kdf:salt?"PBKDF2-SHA256-310000":"deployment-key",...(salt?{salt:salt.toString("base64")}:{}),iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),ciphertext:body.toString("base64")});
}
function portable(snapshot,pass){const salt=randomBytes(16);return seal(snapshot,keyFor(pass,salt),salt);}
function openBackup(encoded,passOrKey){
 if(typeof encoded!=="string"||encoded.length>16*1024*1024)fail(400,"Invalid backup size.");
 const x=JSON.parse(encoded);if(x.format!==format||x.algorithm!=="AES-256-GCM"||!["PBKDF2-SHA256-310000","deployment-key"].includes(x.kdf))fail(400,"Unsupported backup format.");
 const key=x.kdf==="deployment-key"?Buffer.from(passOrKey,"hex"):keyFor(passOrKey,Buffer.from(x.salt,"base64"));
 const dec=createDecipheriv("aes-256-gcm",key,Buffer.from(x.iv,"base64"));dec.setAAD(Buffer.from(format));dec.setAuthTag(Buffer.from(x.tag,"base64"));
 const body=Buffer.concat([dec.update(Buffer.from(x.ciphertext,"base64")),dec.final()]).toString("utf8");
 const p=JSON.parse(body);
 if(p.format===format&&p.tables&&!Object.hasOwn(p.tables,"restock_imports")&&Object.keys(p.tables).sort().join()===tables.filter(t=>t!=="restock_imports").sort().join())p.tables.restock_imports=[];
 if(p.format!==format||Object.keys(p.tables).sort().join()!==tables.slice().sort().join()||!p.workspace?.id)fail(400,"Invalid snapshot.");
 return p;
}
const exportQueries={
 sales:"SELECT invoice,created_at,actor_name,payment,currency,total_minor FROM business_sales ORDER BY created_at DESC",
 stock:"SELECT p.name product_name,i.variant,i.sku,i.price_minor,b.expiry_date,b.quantity AS batch_quantity FROM catalogue_items i JOIN catalogue_products p ON p.id=i.product_id LEFT JOIN catalogue_batches b ON b.item_id=i.id ORDER BY p.name",
 expenses:"SELECT expense_date,category,description,amount_minor,source FROM all_business_expenses ORDER BY expense_date DESC",
 suppliers:"SELECT name,phone,email,address FROM procurement_suppliers ORDER BY name"
};
function csvCell(v){
 let s=String(v??"");if(/^[\s]*[=+@-]/.test(s)&&typeof v!=="number")s="'"+s;
 return '"'+s.replace(/"/g,'""')+'"';
}
async function exportCsv(d,type){
 const sql=exportQueries[type];if(!sql)fail(400,"Unknown export type.");
 const rows=await d.prepare(sql+" LIMIT 100001").all();
 if(rows.length>100000)fail(413,"Use administrator export for this data volume.");
 const cols=rows.length?Object.keys(rows[0]):[];
 const csv=cols.length?[cols.join(","),...rows.map(r=>cols.map(c=>csvCell(r[c])).join(","))].join("\r\n"):"No records\r\n";
 return csv;
}
async function autoBackup(driver,storage,hexKey,now=Date.now()){
 if(!/^[a-f0-9]{64}$/i.test(hexKey||""))throw new Error("Invalid backup encryption key");
 const day=new Date(now).toISOString().slice(0,10),name=day+".doselycloud";
 if(await storage.exists(name))return false;
 const snap=await txWork(driver,d=>snapshot(d,null,now));
 await storage.put(name,seal(snap,Buffer.from(hexKey,"hex")));
 // Delete old automatic copies only after a fresh upload succeeds.
 for(const old of await storage.list())if(/^\d{4}-\d{2}-\d{2}\.doselycloud$/.test(old)&&old.slice(0,10)<new Date(now-14*86400000).toISOString().slice(0,10))await storage.remove(old);
 return true;
}
module.exports={snapshot,portable,openBackup,exportCsv,autoBackup,tables,digest};
