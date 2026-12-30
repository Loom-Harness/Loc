// node parse-all.mjs <root with out/> <tree> <shard> <n> : prints "<file>\t<first parse error>"
import {createRequire} from "node:module"; import fs from "node:fs"; import path from "node:path"; import {execSync} from "node:child_process";
const [root,tree,shard,n]=process.argv.slice(2);
const {createDddServices}=await import(path.join(root,"out/language/ddd-module.js"));
const req=createRequire(path.join(root,"package.json"));
const {EmptyFileSystem}=await import(path.join(root,"node_modules/langium/lib/index.js"));
const all=createDddServices(EmptyFileSystem); const svc=Object.values(all).find(s=>s.parser);
const files=execSync("git ls-files '*.ddd' '*.ddd.txt'",{cwd:tree,encoding:"utf8",maxBuffer:1<<28}).split("\n").filter(Boolean).filter((_,i)=>i%Number(n)==Number(shard));
for(const f of files){ let t; try{t=fs.readFileSync(path.join(tree,f),"utf8")}catch{continue}
 const r=svc.parser.LangiumParser.parse(t); const e=[...r.lexerErrors,...r.parserErrors][0];
 console.log(`${f}\t${e? `${e.token?.startLine ?? e.line}: ${e.message.slice(0,120).replace(/\s+/g," ")}`:"ok"}`);}
