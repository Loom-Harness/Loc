export const BASES={string:'string',int:'int',long:'long',decimal:'decimal',money:'money',bool:'bool',datetime:'datetime',date:'date',guid:'guid',json:'json',File:'File',enum:'Colour',vo:'Pt',voMoney:'Cash',voNest:'Nest',id:'Ref id'};
export const SUF={plain:'',opt:'?',list:'[]'};
const PRE=`enum Colour { Red, Blue }
 valueObject Pt { x: int y: int }
 valueObject Cash { amount: money currency: string }
 valueObject Nest { cash: Cash colour: Colour }
 aggregate Ref has crud { label: string derived display: string = label }`;
// position -> T => {body, routes}
export const POS={
 aggField:T=>[`aggregate H has crud { f: ${T} }`],
 partField:T=>[`aggregate H has crud { name: string contains lines: Line[] entity Line { f: ${T} } operation add(f: ${T}) { lines += Line { f: f } } }`],
 voField:T=>[`valueObject V { f: ${T} } aggregate H has crud { name: string v: V }`],
 payloadField:T=>[`payload P { f: ${T} } aggregate H has crud { f: ${T} } queryHandler Q(h: H id): P { let x = H.get(h) return P { f: x.f } }`,'route GET "/q/{h}" -> C.Q'],
 unionPayload:T=>[`payload Ok { f: ${T} } error Bad { why: string } aggregate H has crud { f: ${T} operation go(): Ok or Bad { return Ok { f: f } } }`],
 eventEmit:T=>[`event E { h: H id f: ${T} } aggregate H has crud { f: ${T} operation go() { emit E { h: id, f: f } } }`],
 eventDurable:T=>[`event E { h: H id f: ${T} } channel Ch { carries: E delivery: queue retention: work } aggregate H has crud { f: ${T} operation go() { emit E { h: id, f: f } } } projection Pj keyed by h { h: H id f: ${T} on(e: E) { f := e.f } }`],
 opParam:T=>[`aggregate H has crud { f: ${T} operation set(v: ${T}) { f := v } }`],
 opReturn:T=>[`aggregate H has crud { f: ${T} operation peek(): ${T} { return f } }`],
 createParam:T=>[`aggregate H { f: ${T} create(f: ${T}) { f := f } }`],
 domainService:T=>[`aggregate H has crud { f: ${T} } domainService S { operation run(v: ${T}): ${T} { return v } } commandHandler Go(h: H id) { let o = H.get(h) let r = S.run(o.f) o.update(f: r) }`,'route POST "/go/{h}" -> C.Go'],
 fnDerived:T=>[`aggregate H has crud { f: ${T} function same(v: ${T}): ${T} = v derived d: ${T} = same(f) }`],
 wfParam:T=>[`aggregate H has crud { f: ${T} } workflow W { create(v: ${T}) { let o = H.create(f: v) } }`],
 wfReturn:T=>[`aggregate H has crud { f: ${T} } workflow W { create(h: H id): ${T} { let o = H.get(h) return o.f } }`],
 cmdField:T=>[`aggregate H has crud { f: ${T} operation set(v: ${T}) { f := v } } command Do { h: H id v: ${T} } commandHandler DoH(cmd: Do) { let o = H.get(cmd.h) o.set(cmd.v) }`,'route POST "/do" -> C.DoH'],
 queryField:T=>[`aggregate H has crud { name: string } query Ask { v: ${T} } queryHandler AskH(q: Ask): int { return 1 }`,'route GET "/ask" -> C.AskH'],
 handlerParam:T=>[`aggregate H has crud { f: ${T} operation set(v: ${T}) { f := v } } commandHandler G(h: H id, v: ${T}) { let o = H.get(h) o.set(v) }`,'route POST "/g/{h}" -> C.G'],
 handlerReturn:T=>[`aggregate H has crud { f: ${T} } queryHandler R(h: H id): ${T} { let o = H.get(h) return o.f }`,'route GET "/r/{h}" -> C.R'],
 foldProj:T=>[`event E { h: H id f: ${T} } aggregate H has crud { f: ${T} operation go() { emit E { h: id, f: f } } } projection Pj keyed by h { h: H id f: ${T} on(e: E) { f := e.f } }`],
 queryProj:T=>[`aggregate H has crud { f: ${T} } projection Pq { f: ${T} from H as x select f = x.f }`],
 wfState:T=>[`event E { h: H id f: ${T} } aggregate H has crud { f: ${T} operation go() { emit E { h: id, f: f } } } workflow W { h: H id f: ${T} create(e: E) by e.h { f := e.f } }`],
 criterionParam:T=>[`aggregate H has crud { f: ${T} } criterion By(v: ${T}) of H = f == v queryHandler L(v: ${T}): H[] { let r = H.all(By(v)) return r }`,'route GET "/l" -> C.L'],
 esField:T=>[`event E { h: H id f: ${T} } aggregate H persistedAs: eventLog { f: ${T} create open(v: ${T}) { emit E { h: id, f: v } } apply(e: E) { f := e.f } }`],
};
export function src(pos,T,web){ const [b,r]=POS[pos](T);
return `system M { subdomain D { context C has handlers { ${PRE}
 ${b} } }
 api A has routes(of: D) { ${r??''} }
 ${web?'ui W has scaffold(subdomains: [D], api: [A]) { }':''}
 storage pg { type: postgres }
 resource st { for: C, kind: state, use: pg }
 ${/^File/.test(T)?'storage up { type: localDisk } resource fs { for: C, kind: objectStore, use: up }':''}
 ${pos==='esField'?'resource ev { for: C, kind: eventLog, use: pg }':''}
 ${pos==='eventDurable'?'storage mq { type: rabbitmq } channelSource cs { for: Ch, use: mq }':''}
 deployable d { platform: node contexts: [C] dataSources: [st${pos==='esField'?', ev':''}${/^File/.test(T)?', fs':''}] serves: A port: 4000 ${pos==='eventDurable'?'channels: [cs]':''} }
 ${web?'deployable web { platform: web targets: d ui: W design: shadcn port: 3000 }':''} }`; }
