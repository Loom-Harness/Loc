import {run} from './gen.mjs'; import {check} from './check.mjs';
const sys=(b,r)=>`system M { user { id: guid name: string permissions: string[] } subdomain D { permissions { manage } context C has handlers { event E { h: H id by: string } aggregate H has crud { name: string owner: guid n: int } ${b} } } api A has routes(of: D) { ${r??''} } storage pg { type: postgres } resource st { for: C, kind: state, use: pg } deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 auth: required } }`;
const crit='criterion Mine(u: guid) of H = owner == u criterion Own of H = owner == currentUser.id';
const P={
 pagedArg:sys(`${crit} queryHandler L(): H paged { let r = H.all(Mine(currentUser.id)) return r }`,'route GET "/l" -> C.L'),
 pagedCriterion:sys(`${crit} queryHandler L(): H paged { let r = H.all(Own) return r }`,'route GET "/l" -> C.L'),
 listArg:sys(`${crit} queryHandler L(): H[] { let r = H.all(Mine(currentUser.id)) return r }`,'route GET "/l" -> C.L'),
 listCriterion:sys(`${crit} queryHandler L(): H[] { let r = H.all(Own) return r }`,'route GET "/l" -> C.L'),
 listCriterionUnrouted:sys(`${crit} query AskL { x: int } queryHandler L(q: AskL): int { let r = H.all(Own) return r.count }`),
 handlerReturn:sys(`queryHandler W(): string { return currentUser.name }`,'route GET "/w" -> C.W'),
 projSelect:sys(`projection P { n: string who: string from H as h select n = h.name, who = currentUser.name }`),
 projWhere:sys(`projection P { n: string from H as h where h.owner == currentUser.id select n = h.name }`),
 projWhereAgg:sys(`projection P { n: int from H as h where h.owner == currentUser.id select n = count() }`),
 projGroup:sys(`projection P { name: string n: int from H as h where h.owner == currentUser.id group by h.name select name = h.name, n = count() }`),
 projCaseSelectAgg:sys(`projection P { n: int who: string from H as h group by h.name select n = count(), who = currentUser.name }`),
 projRequires:sys(`projection P requires currentUser.permissions.contains(permissions.manage) { n: string from H as h select n = h.name }`),
 opBody:sys(`aggregate K has crud { who: string operation sign() { who := currentUser.name } }`),
 opGate:sys(`aggregate K has crud { who: string operation sign() requires currentUser.permissions.contains(permissions.manage) { who := "x" } }`),
 opEmit:sys(`aggregate K has crud { h: H id operation sign() { emit E { h: h, by: currentUser.name } } }`),
 createBody:sys(`aggregate K { who: string managed = "" n: int create(n: int) { n := n who := currentUser.name } }`),
 fieldDefault:sys(`aggregate K has crud { who: string = currentUser.name }`),
 stampCreate:sys(`aggregate K has crud { who: string managed  n: int stamp onCreate { who := currentUser.name } }`),
 derived:sys(`aggregate K has crud { owner: guid derived mine: bool = owner == currentUser.id }`),
 maskField:sys(`aggregate K has crud { pay: int mask unless currentUser.permissions.contains(permissions.manage) }`),
 maskList:sys(`aggregate K has crud { pay: int mask unless currentUser.permissions.contains(permissions.manage) } queryHandler L(): K[] { let r = K.all() return r }`,'route GET "/k" -> C.L'),
 maskPayload:sys(`payload V { pay: int? } aggregate K has crud { pay: int mask unless currentUser.permissions.contains(permissions.manage) } queryHandler Q(k: K id): V { let x = K.get(k) return V { pay: x.pay } }`,'route GET "/kp/{k}" -> C.Q'),
 maskExtern:sys(`aggregate K has crud { pay: int mask unless currentUser.permissions.contains(permissions.manage) } queryHandler Q(k: K id): K extern;`,'route GET "/kx/{k}" -> C.Q'),
 rowFilter:sys(`aggregate K has crud { owner: guid filter this.owner == currentUser.id }`),
 cmdHandler:sys(`command Do { h: H id } commandHandler DoH(cmd: Do) { let x = H.get(cmd.h) x.update(name: currentUser.name, owner: currentUser.id, n: 1) }`,'route POST "/do" -> C.DoH'),
 wfCommand:sys(`workflow W { create(h: H id) { let o = H.create(name: currentUser.name, owner: currentUser.id, n: 1) } }`),
 wfReturn:sys(`workflow W { create(h: H id): string { return currentUser.name } }`),
 wfState:sys(`aggregate K has crud { h: H id operation go() { emit E { h: h, by: "x" } } } workflow W { h: H id who: string create(e: E) by e.h { who := e.by } }`),
 serviceArg:sys(`domainService S { operation f(n: string): string { return n } } queryHandler W(): string { return S.f(currentUser.name) }`,'route GET "/w" -> C.W'),
 ternary:sys(`queryHandler W(): string { return currentUser.permissions.contains(permissions.manage) ? currentUser.name : "x" }`,'route GET "/w" -> C.W'),
 lambda:sys(`${crit} queryHandler W(): int { let r = H.all() return r.where(h => h.owner == currentUser.id).count }`,'route GET "/w" -> C.W'),
 anonRoute:sys(`queryHandler W(): string requires true { return currentUser.name }`,'route GET "/w" -> C.W'),
};
const node=f=>new Map([...f].filter(([k])=>k.startsWith('d/')).map(([k,x])=>[k.slice(2),x])); const B=[]; const v={};
for(const p in P){const r=await run(P[p]); if(r.v==='ok')B.push({id:p,files:node(r.files)}); v[p]=r.v+(r.d?' '+r.d.slice(0,150):'');}
const by={}; for(const e of check(B,'node')) (by[e.id]??=[]).push(e); let ok=0; for(const p in P){ if(by[p]) console.log('FAIL',p,by[p].length,by[p][0].file,'TS'+by[p][0].code,by[p][0].msg.slice(0,110)); else if(v[p]!=='ok') console.log(v[p].slice(0,190),'<-',p); else ok++; } console.log('ok',ok,'of',Object.keys(P).length);
const mp=B.find(b=>b.id==='maskPayload'); if(mp) for(const [f,t] of mp.files) for(const l of t.split('\n')) if(/pay: x\.pay/.test(l)) console.log('maskPayload:',f,l.trim());
