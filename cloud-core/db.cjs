"use strict";
// Async database facade. Only constant, server-owned SQL is used here.
// Each operation runs on one PostgreSQL transaction, never on a global pool
// connection midway through an operation.
async function asyncMap(values,fn){const out=[];for(const value of values)out.push(await fn(value));return out;}
function parameters(sql,args){
 let i=0,quoted=false,out="";
 for(let j=0;j<sql.length;j++){
  const ch=sql[j];
  if(ch==="'"){
   if(quoted&&sql[j+1]==="'"){out+="''";j++;continue;}
   quoted=!quoted;
  }
  out+=ch==="?"&&!quoted?"$"+(++i):ch;
 }
 if(quoted||i!==args.length)throw new Error("Internal SQL argument mismatch");
 return out;
}
function normalize(result){
 const fields=result.fields||[], numeric=new Set(fields.filter(f=>[20,21,23,1700].includes(f.dataTypeID)).map(f=>f.name));
 return result.rows.map(row=>{
  const copy={};
  for(const [key,value] of Object.entries(row)){
   if(key==="rowid")continue;
   if(value!==null&&(numeric.has(key)||typeof value==="bigint")){
    // The existing UI uses JS integer minor units, not floating-point prices.
    const n=Number(value);
    if(!Number.isSafeInteger(n))throw new Error("Database integer exceeds supported range");
    copy[key]=n;
   }else copy[key]=value;
  }
  return copy;
 });
}
function facade(executor){
 return {
  prepare(sql){
   const query=async args=>executor.query(parameters(sql,args),args);
   return {
    async get(...args){return normalize(await query(args))[0];},
    async all(...args){return normalize(await query(args));},
    async run(...args){await query(args);}
   };
  }
 };
}
module.exports={asyncMap,facade,parameters,normalize};
