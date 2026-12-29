"use strict";
const {Buffer}=require("node:buffer");
const {tables}=require("./cloudBackup.cjs");
const identity=new Set(["workspaces","users","memberships","workspace_settings","workspace_revision","email_report_settings"]);
const business=tables.filter(t=>!identity.has(t));
// SQL strings carry only base64 from an authenticated snapshot; identifiers are
// fixed or taken from the target's actual column catalogue. No arbitrary SQL
// from an uploaded file or browser is executed.
const dataExpr=records=>"convert_from(decode('"+Buffer.from("["+records.join(",")+"]").toString("base64")+"','base64'),'UTF8')::jsonb";
function plan(snapshot){
 const id=snapshot.workspace?.id;if(!/^[a-f0-9-]{36}$/i.test(id))throw new Error("Invalid workspace");
 const members=dataExpr(snapshot.tables.memberships);
 let sql="-- PRIVATE DATA. STAGING ONLY. Full backup of business records, not Auth.\nBEGIN;\nSELECT pg_catalog.pg_advisory_xact_lock(200026);\nDO $guard$\nBEGIN\n";
 sql+="IF (SELECT count(*) FROM dosely_data.workspaces)<>1 OR NOT EXISTS(SELECT 1 FROM dosely_data.workspaces WHERE id='"+id+"') THEN RAISE EXCEPTION 'Target must use the identical bound workspace ID'; END IF;\n";
 // Match account identities and workspace membership, never recreate or
 // reactivate users from the snapshot. Preserve current authoritative roles.
 sql+="IF EXISTS(SELECT 1 FROM jsonb_array_elements("+members+") x WHERE NOT EXISTS(SELECT 1 FROM dosely_data.memberships m WHERE m.id=x->>'id' AND m.user_id=x->>'user_id' AND m.workspace_id=x->>'workspace_id')) THEN RAISE EXCEPTION 'Target requires all original membership IDs'; END IF;\n";
 for(const t of [...business,"email_report_settings","email_report_jobs"])sql+="IF EXISTS(SELECT 1 FROM dosely_data."+t+") THEN RAISE EXCEPTION 'Restore target is not empty: "+t+"'; END IF;\n";
 sql+="END;\n$guard$;\n";
 for(const t of business){
  if(!snapshot.tables[t].length)continue;
  const data=dataExpr(snapshot.tables[t]), table="dosely_data."+t;
  sql+="DO $restore$\nDECLARE cols text; seq text; highest bigint;\nBEGIN\n";
  sql+="SELECT string_agg(quote_ident(attname),',' ORDER BY attnum) INTO cols FROM pg_attribute WHERE attrelid='"+table+"'::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='';\n";
  sql+="EXECUTE format('INSERT INTO "+table+" (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_recordset(NULL::"+table+", $1)',cols,cols) USING "+data+";\n";
  sql+="seq:=pg_get_serial_sequence('"+table+"','rowid') FROM pg_attribute WHERE attrelid='"+table+"'::regclass AND attname='rowid' AND NOT attisdropped;\n";
  sql+="IF seq IS NOT NULL THEN EXECUTE 'SELECT max(rowid) FROM "+table+"' INTO highest; IF highest IS NOT NULL THEN PERFORM setval(seq::regclass,highest,true); END IF; END IF;\nEND;\n$restore$;\n";
 }
 // Email schedules deliberately remain paused after a restore. Owner must review and re-enable them.
 sql+="COMMIT;\n";
 return sql;
}
module.exports={plan};
