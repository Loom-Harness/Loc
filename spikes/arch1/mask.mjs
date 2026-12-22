import {run} from './genm.mjs';
const sys=(b,r='')=>`system M { user { id: guid permissions: string[] } subdomain D { permissions { see } context C has handlers { aggregate K has crud { name: string pay: int mask unless currentUser.permissions.contains(permissions.see) } payload V { pay: int? } error Bad { why: string } ${b} } } api A has routes(of: D) { ${r} } storage pg { type: postgres } resource st { for: C, kind: state, use: pg } deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 auth: required } }`;
const P={
 queryPayload:[sys('queryHandler Q(k: K id): V { let x = K.get(k) return V { pay: x.pay } }','route GET "/q/{k}" -> C.Q')],
 queryScalar:[sys('queryHandler Q(k: K id): int { let x = K.get(k) return x.pay }','route GET "/q/{k}" -> C.Q')],
 queryDerivedScalar:[sys('queryHandler Q(k: K id): bool { let x = K.get(k) return x.pay > 100 }','route GET "/q/{k}" -> C.Q')],
 queryLet:[sys('queryHandler Q(k: K id): int { let x = K.get(k) let y = x.pay return y }','route GET "/q/{k}" -> C.Q')],
 commandPayload:[sys('commandHandler Q(k: K id): V { let x = K.get(k) return V { pay: x.pay } }','route POST "/q/{k}" -> C.Q')],
 commandUnion:[sys('commandHandler Q(k: K id): V or Bad { let x = K.get(k) return V { pay: x.pay } }','route POST "/q/{k}" -> C.Q')],
 workflowScalar:[sys('workflow W { create(k: K id): int { let x = K.get(k) return x.pay } }')],
 workflowPayload:[sys('workflow W { create(k: K id): V { let x = K.get(k) return V { pay: x.pay } } }')],
 workflowAggregate:[sys('workflow W { create(k: K id): K { let x = K.get(k) return x } }')],
 workflowUnionAggregate:[sys('workflow W { create(k: K id): K or Bad { let x = K.get(k) return x } }')],
 queryAggregate:[sys('queryHandler Q(k: K id): K { let x = K.get(k) return x }','route GET "/q/{k}" -> C.Q')],
 opScalar:[sys('aggregate L has crud { name: string pay: int mask unless currentUser.permissions.contains(permissions.see) operation peek(): int { return pay } }')],
 opPayload:[sys('aggregate L has crud { name: string pay: int mask unless currentUser.permissions.contains(permissions.see) operation peek(): V or Bad { return V { pay: pay } } }')],
 service:[sys('domainService S { operation f(k: K): int { return k.pay } } queryHandler Q(k: K id): int { let x = K.get(k) return S.f(x) }','route GET "/q/{k}" -> C.Q')],
 projection:[sys('projection P { pay: int from K as k select pay = k.pay }')],
 projectionSum:[sys('projection P { pay: int from K as k select pay = sum(k.pay) }')],
 copyToOther:[sys('aggregate N has crud { note: int } commandHandler Q(k: K id) { let x = K.get(k) let n = N.create(note: x.pay) }','route POST "/q/{k}" -> C.Q')],
 errorField:[sys('error E2 { pay: int } commandHandler Q(k: K id): string or E2 { let x = K.get(k) return E2 { pay: x.pay } }','route POST "/q/{k}" -> C.Q')],
};
for(const [p,[s]] of Object.entries(P)){ const r=await run(s); if(r.v!=='ok'){console.log('REFUSED',p,r.d.slice(0,130));continue;}

 const own=/\/q\/\{k\}|\/workflows\/w["\/]|\/peek"/; const res=[];
 for(const [f,t] of r.files) if(f.startsWith('d/')&&/(routes|workflows)\.ts$/.test(f)){ const L=t.split('\n'); const st=[]; L.forEach((l,i)=>{if(/^\s*app\.openapi\(|createRoute\(/.test(l)&&own.test(L.slice(i,i+7).join('\n')))st.push(i);}); for(const i of st){ let j=i+1; while(j<L.length&&!/^\s*app\.openapi\(/.test(L[j]))j++; const b=L.slice(i,j); res.push({f,gate:b.some(l=>/permissions\.includes|toWireMasked|mask/i.test(l)),out:b.filter(l=>/\.json\(|handlerResult = |(?:return|result)\b.*(pay|peek|S\.f)/.test(l)&&!/openapi|schema:|description/.test(l)).map(l=>l.trim().slice(0,110))}); } }
 console.log(res.length===0?'NOROUTE':res.some(x=>x.gate)?'gated  ':'UNGATED',p,'|',[...new Set(res.flatMap(x=>x.out))].slice(0,3).join(' || ')); }
