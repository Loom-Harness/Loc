// every model in tests, hosts and fixtures -> models.json [{at,text|file}]
import ts from "/home/user/Loc/node_modules/typescript/lib/typescript.js";
import {execSync} from "node:child_process"; import fs from "node:fs";
const S="/tmp/claude-0/s/218241973012/scratchpad/";
const sh=c=>execSync(c,{encoding:"utf8",maxBuffer:1e9}).split("\n").filter(Boolean);
const out=new Map(); const add=(at,t)=>{t=t.replaceAll("__PLATFORM__","node");if(/\bsystem\s+\w+\s*\{/.test(t)&&!out.has(t))out.set(t,at)};
const files=sh("git ls-files '*.ts' '*.mjs' '*.tsx' '*.js' | xargs grep -lE 'system [A-Za-z$]'").filter(f=>!f.startsWith("src/")&&!f.includes("generated/"));
for(const f of files){
  const sf=ts.createSourceFile(f,fs.readFileSync(f,"utf8"),ts.ScriptTarget.Latest,true);
  const consts=new Map(),fns=new Map(),calls=new Map(),tpl=[];
  const visit=n=>{
    if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer){consts.set(n.name.text,n.initializer);
      if(ts.isArrowFunction(n.initializer)||ts.isFunctionExpression(n.initializer))fns.set(n.initializer,n.name.text)}
    if(ts.isFunctionDeclaration(n)&&n.name)fns.set(n,n.name.text);
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)){const k=n.expression.text;(calls.get(k)??calls.set(k,[]).get(k)).push(n)}
    if((ts.isTemplateExpression(n)||ts.isStringLiteralLike(n))&&/system\s+(\w|\$)/.test(n.getText(sf)))tpl.push(n);
    ts.forEachChild(n,visit)};visit(sf);
  const ev=(e,env,d=0)=>{ if(!e||d>12)return "";
    if(ts.isStringLiteralLike(e))return e.text; if(ts.isNumericLiteral(e))return e.text;
    if(ts.isParenthesizedExpression(e)||ts.isAsExpression(e)||ts.isNonNullExpression(e))return ev(e.expression,env,d+1);
    if(ts.isTemplateExpression(e))return e.head.text+e.templateSpans.map(s=>ev(s.expression,env,d+1)+s.literal.text).join("");
    if(ts.isBinaryExpression(e)&&e.operatorToken.kind===ts.SyntaxKind.PlusToken)return ev(e.left,env,d+1)+ev(e.right,env,d+1);
    if(ts.isConditionalExpression(e))return ev(e.whenTrue,env,d+1);
    if(ts.isArrayLiteralExpression(e))return e.elements.map(x=>ev(x,env,d+1)).join("\n");
    if(ts.isIdentifier(e)){if(env.has(e.text)){const v=env.get(e.text);return typeof v==="string"?v:ev(v[0],v[1],d+1)}
      if(/platform|backend/i.test(e.text)&&!consts.has(e.text))return "node"; if(/port/i.test(e.text)&&!consts.has(e.text))return "3000"; return ev(consts.get(e.text),env,d+1)}
    if(ts.isPropertyAccessExpression(e)&&/platform/i.test(e.name.text))return "node";
    if(ts.isCallExpression(e)&&ts.isIdentifier(e.expression)){for(const [fn,name] of fns)if(name===e.expression.text){const env2=bind(fn,e,env);
      let r;if(fn.body&&!ts.isBlock(fn.body))r=fn.body;else{const w=n=>{if(!r&&ts.isReturnStatement(n))r=n.expression;ts.forEachChild(n,w)};if(fn.body)w(fn.body)} return ev(r,env2,d+1)}}
    if(ts.isCallExpression(e)&&ts.isPropertyAccessExpression(e.expression))return ev(e.expression.expression,env,d+1);
    return ""};
  const bind=(fn,call,env)=>{const m=new Map();fn.parameters.forEach((p,i)=>{if(!ts.isIdentifier(p.name))return;const a=call?.arguments[i]??p.initializer;if(a)m.set(p.name.text,[a,env])});return m};
  for(const t of tpl){let fn=t.parent;while(fn&&!fns.has(fn))fn=fn.parent;
    const at=`${f}:${sf.getLineAndCharacterOfPosition(t.getStart(sf)).line+1}`;
    const cs=fn?calls.get(fns.get(fn))??[]:[];
    if(!cs.length)add(at,ev(t,fn?bind(fn,undefined,new Map()):new Map()));
    else cs.slice(0,40).forEach(c=>add(`${at}<-${sf.getLineAndCharacterOfPosition(c.getStart(sf)).line+1}`,ev(t,bind(fn,c,new Map()))))}
}
for(const f of sh("git ls-files '*.ddd'"))add(f,fs.readFileSync(f,"utf8"));
fs.writeFileSync(S+"models.json",JSON.stringify([...out].map(([text,at])=>({at,text}))));
console.log(files.length,out.size);
