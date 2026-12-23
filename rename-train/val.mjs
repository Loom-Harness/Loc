// val.mjs <repo> <shard> <n> : errors per model as JSON lines
import {execSync} from "node:child_process"; import fs from "node:fs"; import path from "node:path"; import {pathToFileURL} from "node:url";
const [repo,k,n]=[process.argv[2],+process.argv[3],+process.argv[4]];
const tmp=`${repo}/../valtmp-${path.basename(repo)}-${k}`; 
const all=execSync("git ls-files -co --exclude-standard '*.ddd' '*.ddd.txt'",{cwd:repo,encoding:"utf8"}).trim().split("\n").filter(f=>fs.existsSync(path.join(repo,f)));
const im=async p=>import(pathToFileURL(path.join(repo,"out",p)).href);
const {parseProject,hostValidateOptions}=await im("cli/project.js"); const {validateLoomModel}=await im("ir/validate/validate.js");
for(const f of all){const src=fs.readFileSync(path.join(repo,f),"utf8").replace(/__PLATFORM__/g,"node").replace(/__FRAMEWORK__/g,"react").replace(/__DESIGN__/g,"shadcn").replace(/__[A-Z]+__/g,"static").replace(/(import\s+"[^"]+\.ddd)\.txt"/g,'$1"'); const d=path.join(tmp,f.replace(/\.txt$/,"")); fs.mkdirSync(path.dirname(d),{recursive:true}); fs.writeFileSync(d,src);}
const out=[]; const log=console.error; console.error=()=>{};
for(let i=k;i<all.length;i+=n){const f=all[i]; let e=[];
 try{const r=await parseProject(path.join(tmp,f.replace(/\.txt$/,"")));
  for(const [u,ds] of (r.diagnostics?[["",r.diagnostics]]:[])) for(const d of ds) e.push(d);
  if(r.errorCount>0){ e=["AST:"+r.errorCount, ...JSON.stringify((r.documents??r.docs??[]).flatMap(x=>(x.diagnostics??[]).filter(d=>d.severity===1).map(d=>(d.data?.code??d.code)+" "+d.message))).slice(1,-1).split('","')]; }
  else e=validateLoomModel(r.loom,hostValidateOptions(path.join(repo,f))).filter(d=>d.severity==="error").map(d=>d.code+" "+d.message);
 }catch(x){e=["THROW "+x.message]}
 out.push([f,e]);}
fs.writeFileSync(process.argv[5],JSON.stringify(out));
