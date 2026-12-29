// PostgreSQL async port of Dosely Phase 19 alerts.
const {asyncMap}=require("./db.cjs");
"use strict";
const {CatalogueError}=require("./catalogue.cjs");
const PAGE_SIZE=20;
const dateAt=(now,days)=>new Date(now+days*86400000).toISOString().slice(0,10);
const active=`SELECT i.id,p.name || CASE WHEN i.variant<>'' THEN ' · '||i.variant ELSE '' END AS name,i.sku,c.name AS category
 FROM catalogue_items i JOIN catalogue_products p ON p.workspace_id=i.workspace_id AND p.id=i.product_id
 JOIN catalogue_categories c ON c.workspace_id=p.workspace_id AND c.id=p.category_id
 WHERE i.workspace_id=? AND i.deleted=0 AND i.archived=0 AND p.deleted=0 AND c.deleted=0 AND c.archived=0`;

// Deliberately read-only, workspace-scoped and safe for all authenticated roles.
// Expiry uses the remaining quantity per printed date, not the newest receipt.
async function getAlerts(db,auth,q={},now=Date.now()){
 if(!auth?.workspace?.id||!auth?.user?.id||!auth?.membershipId)throw new CatalogueError(401,"Sign in first.");
 if(!["owner","manager","staff"].includes(auth.user.role))throw new CatalogueError(403,"Access denied.");
 const kind=q.kind??"summary",page=Number(q.page??1);
 if(!["summary","expiry","stock","refunds","approvals"].includes(kind)||!Number.isSafeInteger(page)||page<1||page>100000)
  throw new CatalogueError(400,"Invalid alerts filter.");
 if(kind==="approvals"&&auth.user.role!=="owner")throw new CatalogueError(403,"Owner required.");
 const w=auth.workspace.id,today=dateAt(now,0),until=dateAt(now,14),refundSince=dateAt(now,-13),tomorrow=dateAt(now,1);
 const stock=`WITH active AS (${active}) SELECT a.id,a.name,a.sku,a.category,0 AS quantity,a.id||':'||MAX(m.created_at) AS alert_key FROM active a
 JOIN catalogue_stock_movements m ON m.workspace_id=? AND m.item_id=a.id
 GROUP BY a.id,a.name,a.sku,a.category HAVING SUM(m.delta)=0`;
 const expiry=`WITH active AS (${active}) SELECT a.id,a.name,a.sku,a.category,b.expiry_date AS expiry,SUM(b.quantity) AS quantity,a.id||':'||b.expiry_date||':'||MAX(b.created_at)||':'||SUM(b.quantity)::text AS alert_key
 FROM active a JOIN catalogue_batches b ON b.workspace_id=? AND b.item_id=a.id
 WHERE b.quantity>0 AND b.expiry_kind='dated' AND b.expiry_date<=?
 GROUP BY a.id,a.name,a.sku,a.category,b.expiry_date`;
 // No amounts, customer details, or private refund reasons in this shared alert feed.
 const refunds=`SELECT r.id,s.invoice,r.created_at,r.actor_name,r.actor_employee_id,r.stock_returned,r.id::text AS alert_key
 FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id
 WHERE r.workspace_id=? AND r.created_at>=? AND r.created_at<?`;
 const queries={
  expiry:{sql:expiry,args:[w,w,until],order:"expiry,lower(name COLLATE \"C\"),id"},
  stock:{sql:stock,args:[w,w],order:"lower(name COLLATE \"C\"),id"},
  refunds:{sql:refunds,args:[w,refundSince,tomorrow],order:"created_at DESC,id DESC"}
 };
 const counts={},unreadCounts={};
 for(const [key,{sql,args}] of Object.entries(queries)){
  const r=await db.prepare("SELECT COUNT(*) n,COUNT(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM alert_reads r WHERE r.workspace_id=? AND r.user_id=? AND r.kind=? AND r.alert_key=q.alert_key)) unread FROM ("+sql+") q").get(w,auth.user.id,key,...args);
  counts[key]=r.n;unreadCounts[key]=r.unread;
 }
 if(auth.user.role==="owner"){
  const {result}=await db.prepare("SELECT dosely_data.employee_approval_alerts(?::uuid,?) result").get(auth.user.id,kind==="approvals"?page:1);
  counts.approvals=result.count;unreadCounts.approvals=result.unread;
  if(kind==="approvals")return {counts,unreadCounts,today,until,refundSince,kind,page:result.page,pages:result.pages,rows:result.rows};
 }
 const pages=kind==="summary"?1:Math.max(1,Math.ceil(counts[kind]/PAGE_SIZE)),currentPage=Math.min(page,pages);
 const query=queries[kind];
 const rows=query?(await db.prepare("SELECT q.*,EXISTS(SELECT 1 FROM alert_reads r WHERE r.workspace_id=? AND r.user_id=? AND r.kind=? AND r.alert_key=q.alert_key) AS is_read FROM ("+query.sql+") q ORDER BY "+query.order+" LIMIT ? OFFSET ?").all(w,auth.user.id,kind,...query.args,PAGE_SIZE,(currentPage-1)*PAGE_SIZE)):[];
 return {counts,unreadCounts,today,until,refundSince,kind,page:currentPage,pages,rows};
}
async function markRead(db,auth,body){
 if(typeof body.read!=="boolean"||typeof body.key!=="string"||body.key.length>300||body.kind==="summary")throw new CatalogueError(400,"Invalid alert update.");
 const data=await getAlerts(db,auth,{kind:body.kind,page:body.page});
 if(!data.rows.some(r=>r.alert_key===body.key))throw new CatalogueError(409,"Alert changed. Refresh alerts and try again.");
 if(body.read)await db.prepare("INSERT INTO alert_reads(workspace_id,user_id,kind,alert_key) VALUES(?,?,?,?) ON CONFLICT DO NOTHING").run(auth.workspace.id,auth.user.id,body.kind,body.key);
 else await db.prepare("DELETE FROM alert_reads WHERE workspace_id=? AND user_id=? AND kind=? AND alert_key=?").run(auth.workspace.id,auth.user.id,body.kind,body.key);
 return getAlerts(db,auth,{kind:body.kind,page:body.page});
}
module.exports={getAlerts,markRead};
