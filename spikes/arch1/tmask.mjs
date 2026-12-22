import {check} from './check.mjs'; import {type} from './typed.mjs';
import {run} from './gen.mjs';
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

const node=f=>new Map([...f].filter(([k])=>k.startsWith('d/')).map(([k,x])=>[k.slice(2),x])); const V={}; for(const mode of ['door','door+mask']){ const B=[]; for(const [p,[s]] of Object.entries(P)){const r=await run(s); if(r.v==='ok') B.push({id:p,files:type(node(r.files),mode).files});} const e=check(B,'node'); for(const b of B) (V[b.id]??={})[mode]=[...new Set(e.filter(x=>x.id===b.id).map(x=>/parameter of type '(.*)'/.exec(x.msg)?.[1]?.replace(/\. .*/,'').slice(0,40)??'TS'+x.code))].join(',')||'-'; }
// mutations on the gated route: plain toWire, and the raw domain object
{ const r=await run(P.queryAggregate[0]); for(const [n,a,b] of [['MUT toWire for toWireMasked',/toWireMasked\(x, __maskUser\)/g,'toWire(x)'],['MUT raw aggregate (#7782 shape)',/ks\.toWireMasked\(x, __maskUser\)/g,'x']]) { V[n]={}; for(const mode of ['door','door+mask']){ const f=node(r.files); f.set('a/routes.ts',f.get('a/routes.ts').replace(a,b)); const e=check([{id:'m',files:type(f,mode).files}],'node'); V[n][mode]=[...new Set(e.map(x=>/parameter of type '(.*)'/.exec(x.msg)?.[1]?.slice(0,40)??'TS'+x.code))].join(',')||'-'; } } }
for(const k in V) console.log(k.padEnd(34),'| door:',V[k].door,'| door+mask:',V[k]['door+mask']);
