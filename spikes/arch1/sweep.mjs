import fs from 'node:fs'; import {run} from './gen.mjs'; import {check} from './check.mjs'; import {BASES,SUF,POS,src} from './cells.mjs';
const [,,shard,n,kind='node',only]=process.argv; const out=[]; const batch=[]; let i=0;
const webPos=['aggField','partField','voField','opParam','createParam','wfParam','wfReturn','opReturn','wfState','foldProj','queryProj','unionPayload'];
for(const pos of (kind==='web'?webPos:Object.keys(POS))) for(const b in BASES) for(const s in SUF){
  if(only&&!`${pos}.${b}.${s}`.startsWith(only))continue;
  if(i++%+n!==+shard) continue; const id=`${pos}.${b}.${s}`; const r=await run(src(pos,BASES[b]+SUF[s],kind==='web'));
  const c={id,v:r.v,d:r.d}; out.push(c); if(r.v==='ok'){const p=(kind==='web'?'web/':'d/'); batch.push({id,files:new Map([...r.files].filter(([f])=>f.startsWith(p)).map(([f,x])=>[f.slice(p.length),x]))});}
}
const pfx=kind==='web'?'web/':'d/'; const ctl=await run(src('queryField','string',kind==='web')); const ctlF=[...ctl.files].filter(([f])=>f.startsWith(pfx)).map(([f,x])=>[f.slice(pfx.length),x]); const skip=new Set(ctlF.map(([f,x])=>f+'\0'+x));
const t=Date.now(); console.log(shard,'gen done',batch.length); const by={}; const done=new Set(); const save=()=>{const o=out.filter(c=>c.v!=='ok'||done.has(c.id)).map(c=>{if(c.v==='ok'&&by[c.id])return {...c,v:'tsc',errs:by[c.id]};return c;}); fs.writeFileSync(`res-${kind}-${shard}.json`,JSON.stringify(o));};
const B=20; for(let k=0;k<batch.length;k+=B){ const b=batch.slice(k,k+B); for(const e of check(b,kind,'full',skip)) (by[e.id]??=[]).push(e); b.forEach(x=>done.add(x.id)); save(); console.log(shard,k,Date.now()-t); }
