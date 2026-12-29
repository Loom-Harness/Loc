import fs from "fs";import {execSync} from "child_process";
const IMPORT_LITERAL = /["'`]import (type )?[{*\w]/;
const SAME_LINE = /(\?|:|&&|\|\||=>|\bpush\(|\badd\(|\bunshift\()\s*\[?\s*$/;
const PREV_LINE = /(\?|&&|\|\||=>)\s*\[?\s*$/;
const COLLECTED = /["'`]import (type )?[^"'`]*\$\{[^"'`]*\.(join|map|filter)\(/;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;
const files=execSync("git ls-files src/generator/react src/generator/_frontend src/generator/_walker").toString().trim().split("\n");let n=0;
for(const f of files){const src=fs.readFileSync(f,"utf8").split("\n");src.forEach((t,i)=>{if(COMMENT_LINE.test(t))return;const m=IMPORT_LITERAL.exec(t);if(!m)return;const b=t.slice(0,m.index);
if(SAME_LINE.test(b)||(/^\s*$/.test(b)&&i>0&&PREV_LINE.test(src[i-1]))||COLLECTED.test(t)){n++;console.log(f+":"+(i+1),t.trim().slice(0,140))}})}console.log(n)
