import fs from "node:fs";import path from "node:path";import {execSync} from "node:child_process";
process.chdir("/home/user/Loc");const [k,n]=process.argv.slice(2).map(Number);const O="/home/user/Loc/out/";
const {createDddServices}=await import(O+"language/ddd-module.js");const {loadProject}=await import(O+"language/project-loader.js");
const {NodeFileSystem}=await import("/home/user/Loc/node_modules/langium/lib/node/index.js");const {URI}=await import("/home/user/Loc/node_modules/langium/lib/index.js");
const {lowerProject}=await import(O+"ir/lower/lower.js");const {enrichLoomModel}=await import(O+"ir/enrich/enrichments.js");const {validateLoomModel}=await import(O+"ir/validate/validate.js");const {generateSystemsFromLoom}=await import(O+"system/index.js");
const fsl=execSync("git ls-files 'test/fixtures/corpus/*.ddd' 'examples/*.ddd' 'journey*/*.ddd' 'web/src/examples/*.ddd'",{encoding:"utf8"}).split("\n").filter(Boolean);
let ok=0,bad=0,files=0;const t0=Date.now();
for(let i=k;i<fsl.length;i+=n){const f=fsl[i];try{let p=path.resolve(f);const s=fs.readFileSync(f,"utf8");if(s.includes("__PLATFORM__")){p="/tmp/claude-0/s/400924061999/scratchpad/g"+k+"-"+path.basename(f);fs.writeFileSync(p,s.replaceAll("__PLATFORM__","node"))}
 const sv=createDddServices(NodeFileSystem);const {all}=await loadProject(URI.file(p),sv.shared);const er=all.flatMap(d=>(d.diagnostics??[]).filter(x=>x.severity===1));if(er.length)throw Error("AST "+er[0].message);
 const ir=enrichLoomModel(lowerProject(all.map(d=>d.parseResult.value)));const e2=validateLoomModel(ir).filter(d=>d.severity==="error");if(e2.length)throw Error(e2[0].code+" "+e2[0].message);
 const r=generateSystemsFromLoom(ir);if(!r.files.size)throw Error("no files");files+=r.files.size;ok++}catch(e){bad++;console.log("BAD",f,String(e.message).slice(0,220))}}
console.log(k,"of",fsl.length,"ok",ok,"bad",bad,"files",files,Math.round((Date.now()-t0)/1000)+"s");
