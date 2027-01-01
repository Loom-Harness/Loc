import fs from "node:fs";const S="/tmp/claude-0/s/218241973012/scratchpad/";
const m=JSON.parse(fs.readFileSync(S+"models.json","utf8"));const memo={};
const gated=f=>memo[f]??=(f.endsWith(".ddd")||(fs.existsSync(f)&&/process\.env\.LOOM_|skipIf/.test(fs.readFileSync(f,"utf8"))));
const fast=/^test\/(ir|language|generator|system|macro|api|cli|dap|i18n|kit|platform|util|verify|tools|adapters|conformance|playground|sweeps|web|support|_helpers|multi-backend|pairwise)\//;
const r=m.filter(x=>{const f=x.at.split(":")[0];return !fast.test(f)||gated(f)});
r.push({at:"CONTROL-apply",text:`system P { subdomain D { context C has handlers { event Opened { log: Log id, at: datetime } aggregate Log persistedAs: eventLog { title: string = "" since: datetime create open(at: datetime) { emit Opened { log: id, at: at } } apply(e: Opened) { since := now() } } } } api A has routes(of: D) storage pg { type: postgres } resource st { for: C, kind: eventLog, use: pg } deployable d { platform: node contexts: [C] resources: [st] serves: A port: 3000 } }`});
fs.writeFileSync(S+"models-all.json",JSON.stringify(m));fs.writeFileSync(S+"models-sel.json",JSON.stringify(r));console.log(r.length)
