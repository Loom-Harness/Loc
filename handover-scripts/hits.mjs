import fs from "node:fs";const S="/tmp/claude-0/s/218241973012/scratchpad/";
const a=[0,1].flatMap(k=>JSON.parse(fs.readFileSync(S+`s${k}.json`)));const C=/waiting-call-in-lambda|missing-effect-marker|unknown-member|page-primitive-arg-form|applier-impure-call|THROW/;
console.log(a.length,"ok",a.filter(x=>!x[2].length).length,"parse",a.filter(x=>x[2].some(c=>/parse-error|lex/.test(c))).length);
for(const x of a)if(x[2].some(c=>C.test(c)))console.log(x[0],x[2].filter(c=>C.test(c))[0].slice(0,200));
const o=a.filter(x=>x[2].length&&!x[2].some(c=>C.test(c)));const h={};for(const x of o){const k=x[2][0].split(":")[0];(h[k]??=[]).push(x[0])}for(const k in h)console.log(k,h[k].length,h[k].slice(0,3).join(" | "));
fs.writeFileSync(S+"err.json",JSON.stringify(o));
