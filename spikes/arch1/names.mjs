import fs from 'node:fs'; import {run} from './gen.mjs'; import {check} from './check.mjs';
const BIND=new Set([2304,2552,2300,2440,2451,2448,2454,18004,2395,2349,2351,2339,2322,2345,2769]);
const sys=(b,r)=>`system M { user { id: guid } subdomain D { context C has handlers { event E { h: H id } aggregate H has crud { name: string  operation go() { emit E { h: id } } operation rename(v: string) { name := v } } ${b} } } api A has routes(of: D) { ${r??''} } storage pg { type: postgres } resource st { for: C, kind: state, use: pg } deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 auth: required } }`;
const P={
 wfLet:n=>sys(`workflow W { create(h: H id) { let ${n} = H.get(h) ${n}.rename("x") } }`),
 wfParam:n=>sys(`workflow W { create(h: H id, ${n}: string) { let q9 = H.get(h) q9.rename(${n}) } }`),
 reactorLet:n=>sys(`workflow W { k: H id create(e: E) by e.h { let ${n} = H.get(e.h) ${n}.rename("x") } }`),
 cmdLet:n=>sys(`command Do { h: H id } commandHandler DoH(cmd: Do) { let ${n} = H.get(cmd.h) ${n}.rename("x") }`,'route POST "/do" -> C.DoH'),
 scalarParam:n=>sys(`commandHandler G(h: H id, ${n}: string) { let q9 = H.get(h) q9.rename(${n}) }`,'route POST "/g/{h}" -> C.G'),
 queryLet:n=>sys(`queryHandler R(h: H id): string { let ${n} = H.get(h) return ${n}.name }`,'route GET "/r/{h}" -> C.R'),
 pagedParam:n=>sys(`criterion By(v: string) of H = name == v queryHandler L(${n}: string): H paged { let r = H.all(By(${n})) return r }`,'route GET "/l" -> C.L'),
 listLet:n=>sys(`criterion By(v: string) of H = name == v queryHandler L(v: string): int { let ${n} = H.all(By(v)) return ${n}.count }`,'route GET "/l" -> C.L'),
 opParam:n=>sys(`aggregate K has crud { name: string operation set(${n}: string) { name := ${n} } }`),
 opLet:n=>sys(`aggregate K has crud { name: string operation set(v: string) { let ${n} = v name := ${n} } }`),
 field:n=>sys(`aggregate K has crud { ${n}: string }`),
};
const node=f=>new Map([...f].filter(([k])=>k.startsWith('d/')).map(([k,x])=>[k.slice(2),x]));
// harvest every local / import the emitters write in the files these bodies land in
const names=new Set(); const base=[];
for(const p in P){ const r=await run(P[p]('zz9')); if(r.v!=='ok'){console.log('template',p,r.v,r.d);continue;} base.push(p); for(const [f,t] of node(r.files)) if(t.includes('zz9')||/routes\.ts$|workflows\.ts$|dispatch\.ts$/.test(f)){ for(const m of t.matchAll(/\b(?:const|let|function|class)\s+([A-Za-z_]\w*)|(?:async )?\((\w+)(?:,\s*(\w+))?\)\s*=>|\bcatch \((\w+)\)|^import (?:type )?\{([^}]*)\}|^import (\w+)|^import \* as (\w+)/gm)) for(const x of m.slice(1)) if(x) for(const y of x.split(',')) names.add(y.replace(/type /,'').split(' as ').pop().trim()); } }
const L=[...names].filter(x=>/^[a-z]\w*$/.test(x)&&x!=='zz9').sort(); const [,,sh,n]=process.argv; if(sh==='0') console.log('harvested lower-case names',L.length,'positions',base.length);
const cells=[]; for(const p of base) for(const x of L) cells.push([p,x]); const out={cells:0,ok:0,refused:0,bad:[],crash:[],syntax:0}; let batch=[]; const skip=new Set([...node((await run(P.field('zz9'))).files)].map(([f,x])=>f+'\0'+x));
const baseErr=new Set(); const flush=()=>{ const by={}; for(const e of check(batch,'node','full',skip)) (by[e.id]??=[]).push(e); for(const b of batch){ const e=by[b.id]??[]; if(e.length) out.bad.push({id:b.id,f:e[0].file,c:e[0].code,m:e[0].msg.slice(0,100),src:e[0].src}); else out.ok++; } batch=[]; };
for(let i=+sh;i<cells.length;i+=+n){ const [p,x]=cells[i]; out.cells++; const r=await run(P[p](x)); if(r.v==='ok'){batch.push({id:p+'.'+x,files:node(r.files)}); if(batch.length>=30) flush();} else if(r.v==='refused') out.refused++; else if(r.v==='syntax') out.syntax++; else out.crash.push(p+'.'+x+': '+r.d); } flush(); fs.writeFileSync(`names-${sh}.json`,JSON.stringify(out)); console.log(sh,out.cells,'ok',out.ok,'refused',out.refused,'syntax',out.syntax,'bad',out.bad.length,'crash',out.crash.length);
