// node gen.mjs <root> <outJson> : hash of every generated file of every corpus/example model on node, both adapters
import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import fs from "node:fs";import path from "node:path";import crypto from "node:crypto";
const [,,root,out]=isMainThread?process.argv:[0,0,workerData.root];
const R=process.env.MODELS_ROOT??"/path/to/base-worktree";
if(isMainThread){
  const models=[...fs.readdirSync(R+"/test/fixtures/corpus").filter(f=>f.endsWith(".ddd")).map(f=>R+"/test/fixtures/corpus/"+f),...["examples","web/src/examples","journey"].flatMap(d=>fs.existsSync(R+"/"+d)?fs.readdirSync(R+"/"+d).filter(f=>f.endsWith(".ddd")).map(f=>R+"/"+d+"/"+f):[])];
  const LIM=+(process.env.LIM??1e9);const jobs=models.flatMap(m=>["","mikroorm"].map(a=>[m,a])).slice(0,LIM);const res={};let i=0,done=0;
  const N=+(process.env.N??4);await Promise.all([...Array(N)].map(()=>new Promise(r=>{const w=new Worker(new URL(import.meta.url),{workerData:{root}});
    const next=()=>i<jobs.length?w.postMessage(jobs[i++]):(w.terminate(),r());
    w.on("message",([k,v])=>{res[k]=v;next()});w.on("error",e=>{console.error(e);r()});next();})));
  fs.writeFileSync(out,JSON.stringify(res));const v=Object.values(res);console.log(v.length,"cells",v.filter(x=>typeof x==="string").length,"errors");
}else{
  const imp=p=>import(root+"/out/"+p);
  const {createDddServices}=await imp("language/ddd-module.js");
  const {URI,EmptyFileSystem}=await import("/home/user/Loc/node_modules/langium/lib/index.js");
  const {enrichLoomModel}=await imp("ir/enrich/enrichments.js");const {lowerModel,mergeLoomModels}=await imp("ir/lower/lower.js");
  const {validateLoomModel}=await imp("ir/validate/validate.js");const {generateSystems}=await imp("system/index.js");
  const sv=createDddServices(EmptyFileSystem);let n=0;
  parentPort.on("message",async([m,a])=>{const key=path.basename(m)+"|"+a;let v;
    try{let s=fs.readFileSync(m,"utf8").replaceAll("__PLATFORM__","node");
      if(a)s=s.replace(/platform: *node(?!@)\b,?/g,"platform: node { persistence: mikroorm }");
      const u=URI.parse("file:///m"+(n++)+".ddd");const L=sv.shared.workspace;const d=sv.shared.workspace.LangiumDocumentFactory.fromString(s,u);
      L.LangiumDocuments.addDocument(d);await L.DocumentBuilder.build([d],{validation:true});
      const errs=(d.diagnostics??[]).filter(x=>x.severity===1).map(x=>x.code??x.message.slice(0,60));
      if(process.env.DBG)console.error(Object.keys(d.parseResult.value),d.parseResult.value.$type,errs);const loom=errs.length?undefined:enrichLoomModel(mergeLoomModels([lowerModel(d.parseResult.value)]));
      const ir=loom?validateLoomModel(loom).filter(x=>x.severity==="error").map(x=>x.code):[];
      if(errs.length||ir.length)v="ERR "+[...new Set([...errs,...ir])].join(",");
      else{const files=generateSystems(d.parseResult.value).files;v={};for(const [p,c] of files)v[p]=crypto.createHash("md5").update(typeof c==="string"?c:JSON.stringify(c)).digest("hex").slice(0,12);}
      await L.DocumentBuilder.update([],[u]);
    }catch(e){v="THROW "+String(e.stack).slice(0,260)}
    parentPort.postMessage([key,v]);});
}
