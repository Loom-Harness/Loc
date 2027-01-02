// old underscore spellings of multi-word deployables/storages/systems left beside their model
import {execSync} from "node:child_process";import fs from "node:fs";
const sh=c=>execSync(c,{encoding:"utf8",maxBuffer:1e9}).split("\n").filter(Boolean);
const snake=s=>s.replace(/([a-z0-9])([A-Z])/g,"$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g,"$1_$2").toLowerCase();
const files=sh("git ls-files test web/e2e web/scripts scripts journey* docs README.md .github | grep -E '\\.(ts|mjs|sh|md|ya?ml|json|py)$' | grep -v test/fixtures/baseline");
const names=new Set();
for(const f of sh("git ls-files '*.ddd' '*.ts' '*.mjs' | grep -v generated/"))for(const m of fs.readFileSync(f,"utf8").matchAll(/\b(?:deployable|storage|system)\s+([A-Za-z]\w*)\s*\{/g)){const s=snake(m[1]);if(s.includes("_"))names.add(s)}
const ctx=/realms?\/|-app\b|compose|services|docker|https?:\/\/|\.\/|["'`/]$/;
const out=[];
for(const f of files){fs.readFileSync(f,"utf8").split("\n").forEach((l,i)=>{for(const n of names){const re=new RegExp(`(?<![\\w$])${n}(?=[-/:."'\`\\s]|$)`);const m=re.exec(l);if(m&&!/database|DATABASE|postgres:|psql|create role|schema|_db\b/i.test(l)){const before=l.slice(Math.max(0,m.index-12),m.index),after=l.slice(m.index+n.length,m.index+n.length+6);if(/[\/"'`]$/.test(before)||/^(-app|\/|:)/.test(after)){out.push(`${f}:${i+1}: [${n}] ${l.trim().slice(0,130)}`);break}}}})}
console.log(names.size,out.length);console.log(out.join("\n"));
