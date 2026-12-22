// one npm install per distinct dep set; writes <deps>/<sig>/node_modules
import fs from "node:fs"; import path from "node:path"; import {createHash} from "node:crypto"; import {spawn} from "node:child_process";
const [,, root, deps] = process.argv; const sets = new Map();
for (const id of fs.readdirSync(root)) { const df=path.join(root,id,".dirs"); if(!fs.existsSync(df)) continue;
 for (const d of fs.readFileSync(df,"utf8").split("\n")) { const p=JSON.parse(fs.readFileSync(path.join(root,id,d,"package.json"),"utf8"));
  const x={dependencies:p.dependencies??{},devDependencies:p.devDependencies??{},overrides:p.overrides??{}};
  const sig=createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,16); if(!sets.has(sig)) sets.set(sig,{x,n:0}); sets.get(sig).n++; }}
console.log(sets.size,"sets", [...sets].map(([s,v])=>s+":"+v.n).join(" "));
const todo=[...sets].filter(([s])=>!fs.existsSync(path.join(deps,s,"node_modules")));
const one=async([s,{x}])=>{const dir=path.join(deps,s);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({name:"deps-"+s,private:true,...x}));
 await new Promise(r=>{const c=spawn("npm",["install","--no-audit","--no-fund","--loglevel=error","--prefer-offline"],{cwd:dir,stdio:["ignore","ignore","inherit"]});c.on("exit",code=>{if(code){console.log("FAIL",s,code);fs.rmSync(path.join(dir,"node_modules"),{recursive:true,force:true});}r();});});};
if(todo.length){await one(todo.shift());}
await Promise.all([0,1,2,3].map(async()=>{while(todo.length)await one(todo.shift());}));
