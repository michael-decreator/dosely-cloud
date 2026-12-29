import {rolldown} from "rolldown";
import {fileURLToPath} from "node:url";
import path from "node:path";
import fs from "node:fs/promises";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const bundle=await rolldown({input:path.join(root,"tools/bundle-entry.cjs"),platform:"node",external:["node:crypto","node:buffer"]});
await bundle.write({file:path.join(root,"supabase/functions/_shared/core.mjs"),format:"esm"});
await bundle.close();

// Avoid dynamic CJS loading inside the hosted Deno runtime; only these two
// Node built-ins are used by the bundled service modules.
const output=path.join(root,"supabase/functions/_shared/core.mjs");
let source=await fs.readFile(output,"utf8");
source=source.replace('import { createRequire } from "node:module";','import * as crypto from "node:crypto";\nimport * as buffer from "node:buffer";');
source=source.replace(/var __require = .*?createRequire\(import\.meta\.url\)\)\(\);/,'var __require = name => { if(name==="node:crypto")return crypto; if(name==="node:buffer")return buffer; throw new Error("Unsupported module"); };');
if(source.includes("createRequire("))throw Error("Unexpected bundle require helper");
await fs.writeFile(output,source);
