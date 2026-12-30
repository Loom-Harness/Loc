// tscall.mjs <dumpdir> <jobs> [regex]: strict tsc of every generated node project, with one shared install
import fs from "node:fs"; import path from "node:path"; import {execFile,execSync} from "node:child_process";
const [root,jobs,re]=[process.argv[2],+process.argv[3],new RegExp(process.argv[4]??".")];
const projs=[]; for(const k of fs.readdirSync(root)){const kd=path.join(root,k); if(!fs.statSync(kd).isDirectory()||k==="deps")continue; for(const f of fs.readdirSync(kd)){ if(!re.test(f))continue; for(const d of fs.readdirSync(path.join(kd,f))){const p=path.join(kd,f,d); if(fs.existsSync(p+"/tsconfig.json")&&fs.existsSync(p+"/host/app.ts")||fs.existsSync(p+"/platform/wire.ts"))projs.push(p);}}}
const deps=path.join(process.env.DEPS); fs.mkdirSync(deps,{recursive:true}); const all={};
for(const p of projs){const j=JSON.parse(fs.readFileSync(p+"/package.json","utf8")); Object.assign(all,j.dependencies,j.devDependencies);}
const pj=JSON.stringify({name:"deps",private:true,dependencies:all},null,1); const at=deps+"/package.json";
if(!fs.existsSync(at)||fs.readFileSync(at,"utf8")!==pj){fs.writeFileSync(at,pj); execSync("npm install --no-audit --no-fund --legacy-peer-deps",{cwd:deps,stdio:"inherit"});}
let i=0,ok=0; const bad=[];
await Promise.all(Array.from({length:jobs},async()=>{while(i<projs.length){const p=projs[i++]; const l=p+"/node_modules"; if(!fs.existsSync(l))fs.symlinkSync(deps+"/node_modules",l);
 await new Promise(r=>execFile("node",[deps+"/node_modules/typescript/bin/tsc","--noEmit"],{cwd:p,maxBuffer:1e8},(e,o)=>{if(e)bad.push(p.slice(root.length)+"\n"+o.slice(0,1500));else ok++;r();}));}}));
console.log(`${ok} of ${projs.length} ok`); for(const b of bad)console.log("BAD",b);
