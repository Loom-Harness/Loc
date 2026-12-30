// dump.mjs <outDir> <shard> <shards>: node corpus output, both adapters
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
const R=process.env.R??"/home/user/Loc"; const [out,s,n]=[process.argv[2],+process.argv[3],+process.argv[4]];
const { NodeFileSystem } = await import(R+"/node_modules/langium/lib/node/index.js");
const { URI } = await import(R+"/node_modules/vscode-uri/lib/esm/index.mjs");
const { createDddServices } = await import(R+"/out/language/ddd-module.js");
const { generateSystems, withHatchStubs } = await import(R+"/out/system/index.js");
const dir=R+"/test/fixtures/corpus"; const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"d-")); const log=[];
const fs_=fs.readdirSync(dir).filter(f=>f.endsWith(".ddd")&&(!process.env.ONLY||new RegExp("^("+process.env.ONLY+")\\.ddd$").test(f))).sort().filter((_,i)=>i%n===s);
for(const f of fs_) for(const [k,c] of [["drizzle","node"],["mikro","node { persistence: mikroorm }"]]){
  const src=fs.readFileSync(dir+"/"+f,"utf8"); if(!src.includes("__PLATFORM__")) continue;
  const name=f.slice(0,-4), p=path.join(tmp,`${name}.${k}.ddd`); fs.writeFileSync(p,src.replaceAll("__PLATFORM__",c));
  try{ const sv=createDddServices(NodeFileSystem).Ddd; const d=await sv.shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(p));
    await sv.shared.workspace.DocumentBuilder.build([d],{validation:true});
    const e=(d.diagnostics??[]).filter(x=>x.severity===1); if(e.length){log.push(`${name}.${k} INVALID ${e[0].message.slice(0,120)}`);continue;}
    for(const [q,t] of withHatchStubs(generateSystems(d.parseResult.value))){ const o=path.join(out,k,name,q); fs.mkdirSync(path.dirname(o),{recursive:true}); fs.writeFileSync(o,t);}
    log.push(`${name}.${k} ok`);
  }catch(e){log.push(`${name}.${k} THROW ${String(e.message).slice(0,160)}`)}
}
fs.rmSync(tmp,{recursive:true}); fs.mkdirSync(out,{recursive:true}); fs.writeFileSync(`${out}/log.${s}`,log.join("\n")+"\n");
