#!/usr/bin/env node
// Passphrase is supplied over stdin, never a command-line argument.
const fs=require("node:fs"),{openBackup}=require("../cloud-core/cloudBackup.cjs"),{plan}=require("../cloud-core/restorePlan.cjs");
try {
 const [file,out]=process.argv.slice(2);
 if(!file)throw Error("Supply the backup filename.");
 const pass=fs.readFileSync(0,"utf8").replace(/\r?\n$/,"");
 const snap=openBackup(fs.readFileSync(file,"utf8"),pass);
 console.log("Verified authenticated snapshot:",snap.workspace.name,snap.createdAt);
 for(const [name,records] of Object.entries(snap.tables))console.log(name,records.length);
 if(out){fs.writeFileSync(out,plan(snap),{flag:"wx",mode:0o600});console.log("Private staging-only restore plan created. Never use on an active production database.");}
} catch{console.error("Could not verify backup or create the restore plan. Check the passphrase, format and destination.");process.exitCode=1;}
