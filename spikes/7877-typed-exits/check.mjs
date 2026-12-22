// check.mjs <root> <deps> <shard> <n> <out.jsonl> — tsc --noEmit in-process, node_modules sources shared
import fs from "node:fs"; import path from "node:path"; import {createHash} from "node:crypto"; import {createRequire} from "node:module";
const [,, root, deps, s, n, out] = process.argv; const projs=[];
for (const id of fs.readdirSync(root).sort()) { const df=path.join(root,id,".dirs"); if(fs.existsSync(df)) for (const d of fs.readFileSync(df,"utf8").split("\n")) projs.push([id,d]); }
if(process.env.ONLY){const o=process.env.ONLY.split(",");projs.splice(0,projs.length,...projs.filter(([i])=>o.includes(i)));}
const cache=new Map(); const fd=fs.openSync(out,"w"); const w={write:(x)=>fs.writeSync(fd,x),end:(f)=>f()}; let cnt=0,errs=0;
for (const [i,[id,d]] of projs.entries()) { if(i%n!=s) continue;
 const dir=path.join(root,id,d); const p=JSON.parse(fs.readFileSync(path.join(dir,"package.json"),"utf8"));
 const x={dependencies:p.dependencies??{},devDependencies:p.devDependencies??{},overrides:p.overrides??{}};
 const sig=createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,16);
 const nm=path.join(dir,"node_modules"); if(!fs.existsSync(nm)) try{fs.symlinkSync(path.join(deps,sig,"node_modules"),nm,"dir");}catch{}
 const ts=createRequire(path.join(deps,sig,"package.json"))("typescript");
 const cfg=ts.getParsedCommandLineOfConfigFile(path.join(dir,"tsconfig.json"),{noEmit:true},{...ts.sys,onUnRecoverableConfigFileDiagnostic(e){throw new Error(JSON.stringify(e.messageText));}});
 const host=ts.createCompilerHost(cfg.options); const g=host.getSourceFile.bind(host);
 host.getSourceFile=(f,o,...r)=>{ if(!f.includes("/node_modules/")) return g(f,o,...r); const k=f+"|"+ts.version+"|"+(o.impliedNodeFormat??""); if(!cache.has(k)) cache.set(k,g(f,o,...r)); return cache.get(k); };
 const prog=ts.createProgram(cfg.fileNames,cfg.options,host); 
 const ds=[...cfg.errors,...ts.getPreEmitDiagnostics(prog)]; cnt++; fs.writeFileSync(out+".n",String(cnt));
 for(const e of ds){ errs++; const pos=e.file?e.file.getLineAndCharacterOfPosition(e.start):{line:0,character:0}; const lines=e.file?e.file.text.split("\n"):[];
  w.write(JSON.stringify({id,d,file:e.file?path.relative(dir,e.file.fileName):"",line:pos.line+1,col:pos.character+1,code:e.code,msg:ts.flattenDiagnosticMessageText(e.messageText,"\n").slice(0,9000),src:(lines[pos.line]??"").trim().slice(0,400)})+"\n"); }
}
w.end(()=>console.log(`shard ${s}: ${cnt} projects, ${errs} errors`));
