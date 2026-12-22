import fs from 'node:fs'; import {run} from './gen.mjs'; import {check} from './check.mjs'; import {type} from './typed.mjs';
const r=await run(fs.readFileSync('../gen/w.ddd','utf8')); const f=new Map([...r.files].filter(([k])=>k.startsWith('d/')).map(([k,x])=>[k.slice(2),x]));
for(const m of ['door','door+mask']){ const t=type(f,m); const e=check([{id:'w',files:t.files}],'node'); console.log('==',m,'sites',t.sites,'errors',e.length); for(const x of e) console.log(x.file+':'+x.line,'TS'+x.code,x.msg.slice(0,150),'\n      ',x.src.slice(0,130)); }
