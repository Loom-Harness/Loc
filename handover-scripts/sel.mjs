import fs from "node:fs";const S="/tmp/claude-0/s/979106897455/scratchpad/";
const m=JSON.parse(fs.readFileSync(S+"models.json","utf8"));const memo={};
const gated=f=>memo[f]??=(f.endsWith(".ddd")||(fs.existsSync(f)&&/process\.env\.LOOM_|skipIf/.test(fs.readFileSync(f,"utf8"))));
const fast=/^test\/(ir|language|generator|system|macro|api|cli|dap|i18n|kit|platform|util|verify|tools|adapters|conformance|playground|sweeps|web|support|_helpers|multi-backend|pairwise)\//;
const r=m.filter(x=>{const f=x.at.split(":")[0];return !fast.test(f)||gated(f)});
r.push({at:"CONTROL",text:fs.readFileSync("test/system/diagnostic-firing-fixtures/loom.e2e-ui-read-unbound.ddd.txt","utf8")});
fs.writeFileSync(S+"models-all.json",JSON.stringify(m));fs.writeFileSync(S+"models-sel.json",JSON.stringify(r));console.log(r.length)
