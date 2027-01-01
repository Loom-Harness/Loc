// scan.mjs <tree> <k> <n> <out>: error codes per model
import fs from "node:fs";
const [tree,k,n,out]=process.argv.slice(2);
const {validate}=await import(`${tree}/out/api/index.js`);
const ms=JSON.parse(fs.readFileSync("/tmp/claude-0/s/218241973012/scratchpad/models-sel.json","utf8"));
const r=[];
for(let i=+k;i<ms.length;i+=+n){let c;try{const v=await validate(ms[i].text);c=(v.diagnostics??[]).filter(d=>d.severity==="error"||d.severity===1).map(d=>`${d.code??"parse"}: ${String(d.message).slice(0,160)}`)}catch(e){c=["THROW "+String(e).slice(0,100)]}
 r.push([ms[i].at,i,c])}
fs.writeFileSync(out,JSON.stringify(r));
