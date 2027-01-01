import fs from "node:fs";const S="/tmp/claude-0/s/400924061999/scratchpad/";
const a=[0,1,2].flatMap(k=>JSON.parse(fs.readFileSync(S+`s${k}.json`)));const C=/applier-impure-call|when-reads-caller|missing-effect-marker|page-macro-argument|applier-field-no-start|THROW/;
console.log(a.length,"ok",a.filter(x=>!x[2].length).length,"parse",a.filter(x=>x[2].some(c=>/parse-error|lex/.test(c))).length);
for(const x of a)if(x[2].some(c=>C.test(c)))console.log(x[0],x[2].filter(c=>C.test(c))[0].slice(0,200));
const o=a.filter(x=>x[2].length&&!x[2].some(c=>C.test(c)));const h={};for(const x of o){const k=x[2][0].split(":")[0];(h[k]??=[]).push(x[0])}for(const k in h)console.log(k,h[k].length,h[k].slice(0,3).join(" | "));
fs.writeFileSync(S+"err.json",JSON.stringify(o));
