import fs from "node:fs"; const rows=fs.readFileSync(process.argv[2],"utf8").trim().split("\n").map(JSON.parse); const root=process.argv[3];
const g=new Map(), other=[];
for(const r of rows){const L=fs.readFileSync(`${root}/${r.id}/${r.d}/${r.file}`,"utf8").split("\n");const own=/\/\/@(\S+)/.exec(L[r.line-1])?.[1];
 const door=/not serialized|'Serialized'/.test(r.msg); 
 if(!door){other.push([r,L]);continue;}
 let inst=""; if(/response/.test(own)){ let a=r.line; while(a>0&&!/operationId/.test(L[a]))a--; const p=L.slice(a-3,a+1).join(" "); inst=/instances/.test(p)?" (workflow instance)":" (response record)"; }
 const k=own+inst; const e=g.get(k)??g.set(k,{n:0,f:new Set()}).get(k); e.n++; e.f.add(r.id);}
let t=0;for(const [k,v] of [...g].sort((a,b)=>b[1].n-a[1].n)){t+=v.n;console.log(v.n,k,v.f.size,"fixtures");}
console.log("door total",t,"kinds",g.size,"\nother",other.length);
for(const [r,L] of other){const m=r.msg.split("\n");console.log(r.code,r.id,r.file+":"+r.line,"\n   ",m.slice(-4).map(x=>x.trim().slice(0,230)).join("\n    "));}
