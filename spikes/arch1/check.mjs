import {createRequire} from 'node:module'; import path from 'node:path'; import fs from 'node:fs';
const S=process.env.SWEEP_WORK+'/'; // holds deps/node and deps/web, each a generated package.json, installed
const ts=createRequire(S+'deps/node/package.json')('typescript');
const sf=new Map();
// projects: [{id, files:Map(rel->text)}], root dir with node_modules; mode full|stub
export function check(projects,kind,mode='full',skip=new Set()){
  const root=S+'deps/'+kind+'/sweep/'; const vf=new Map(); const dirs=new Set();
  const roots=[];
  for(const p of projects) for(const [f,t] of p.files){ const a=root+p.id+'/'+f; vf.set(a,t);
    let d=path.dirname(a); while(d.length>root.length-1&&!dirs.has(d)){dirs.add(d);d=path.dirname(d);} 
    if(/\.tsx?$/.test(f)&&!/^e2e\/|\.config\.ts$/.test(f)) roots.push(a); }
  const o={target:9,module:99,moduleResolution:100,strict:true,esModuleInterop:true,skipLibCheck:true,noEmit:true,erasableSyntaxOnly:kind==='node',types:mode==='stub'?[]:['node'],jsx:4,lib:kind==='web'?['lib.es2023.d.ts','lib.dom.d.ts','lib.dom.iterable.d.ts']:['lib.es2022.d.ts'],allowImportingTsExtensions:true,resolveJsonModule:true};
  if(kind==='web') o.types=mode==='stub'?[]:['vite/client'];
  const h=ts.createCompilerHost(o); const rd=h.readFile.bind(h),fe=h.fileExists.bind(h),gs=h.getSourceFile.bind(h);
  h.readFile=f=>vf.get(f)??rd(f); h.fileExists=f=>vf.has(f)||(!f.includes('/sweep/')&&fe(f));
  h.directoryExists=d=>dirs.has(d)||(!d.includes('/sweep/')&&fs.existsSync(d)); h.realpath=f=>f; h.getCurrentDirectory=()=>S+'deps/'+kind;
  h.getSourceFile=(f,l)=>{ if(vf.has(f)) return ts.createSourceFile(f,vf.get(f),l,true); if(!sf.has(f)) sf.set(f,gs(f,l)); return sf.get(f); };
  if(mode==='stub') h.resolveModuleNameLiterals=(lits,from,_r,opt)=>lits.map(l=>/^[.~@]\/|^\.\.?\//.test(l.text)&&!/^@\/?[a-z]/.test(l.text)||l.text.startsWith('@/')?ts.resolveModuleName(aliased(l.text,from,root),from,opt,h):{resolvedModule:undefined});
  else h.resolveModuleNameLiterals=(lits,from,_r,opt)=>lits.map(l=>ts.resolveModuleName(aliased(l.text,from,root),from,opt,h));
  const pr=ts.createProgram(roots,o,h); const out=[];
  for(const f of pr.getSourceFiles()){ if(!vf.has(f.fileName))continue; {const r0=f.fileName.slice(root.length); if(skip.has(r0.slice(r0.indexOf('/')+1)+'\0'+f.text)) continue;} for(const d of [...pr.getSyntacticDiagnostics(f),...pr.getSemanticDiagnostics(f)]){ const rel=f.fileName.slice(root.length); const i=rel.indexOf('/'); const {line}=f.getLineAndCharacterOfPosition(d.start??0); out.push({id:rel.slice(0,i),file:rel.slice(i+1),line:line+1,code:d.code,msg:ts.flattenDiagnosticMessageText(d.messageText,' ').slice(0,220),src:f.text.split('\n')[line].trim().slice(0,160)}); } }
  return out;
}
function aliased(t,from,root){ if(!t.startsWith('@/'))return t; const id=from.slice(root.length).split('/')[0]; return root+id+'/src/'+t.slice(2); }
