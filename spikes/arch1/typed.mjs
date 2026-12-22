// Types the door in GENERATED text. mode: 'door' (as asked) | 'door+mask' (masked getters branded too)
export const BRAND=`declare const w: unique symbol; declare const r: unique symbol; declare const m: unique symbol;
export type Wire<N extends string> = { readonly [w]: N };
export type RawWire<N extends string> = { readonly [r]: N };
export type Mask = { readonly [m]: true };
export type Masked<Raw, F extends PropertyKey, N extends string> = Omit<Raw, F | typeof r> & { [K in F & keyof Raw]: (Raw[K] extends infer V & Mask ? V : Raw[K]) | null } & Wire<N>;
type IsAny<T> = 0 extends 1 & T ? true : false;
export type Leak<T, D extends unknown[] = []> = D["length"] extends 6 ? never : IsAny<T> extends true ? "opaque" : unknown extends T ? "opaque" : [T] extends [never] ? never :
  T extends { readonly [m]: true } ? "masked" : T extends { readonly [r]: string } ? "raw-wire" : T extends { readonly [w]: string } ? never :
  T extends string | number | boolean | null | undefined ? never : T extends readonly (infer E)[] ? Leak<E, [...D, 0]> :
  T extends (...a: never[]) => unknown ? "domain-object" : T extends object ? { [K in keyof T]-?: Leak<T[K], [...D, 0]> }[keyof T] : never;
export declare function exit<T>(v: T, ok: [Leak<T>] extends [never] ? 1 : Leak<T>): T;
`;
const rel=f=>'../'.repeat(f.split('/').length-1)+'platform/wire-brand';
// split the first argument of a call whose '(' is at i
function arg(s,i){ let d=0,q=null; for(let j=i;j<s.length;j++){const c=s[j]; if(q){ if(c==='\\')j++; else if(c===q)q=null; continue;} if(c==='"'||c==="'"||c==='`'){q=c;continue;} if('([{'.includes(c))d++; else if(')]}'.includes(c)){d--; if(d===0)return [s.slice(i+1,j),j];} else if(c===','&&d===1) return [s.slice(i+1,j),j]; } return null; }
export function type(files,mode){ const out=new Map(files); const masked=new Map(); let sites=0;
 for(const [f,t] of files){ const mm=/toWireMasked\(root: (\w+)/.exec(t); if(mm) masked.set(mm[1],[...new Set([...t.matchAll(/wire\.(\w+) = null/g)].map(x=>x[1]))]); }
 for(const [f,t0] of files){ if(!/\.ts$/.test(f)||/\.test\.ts$/.test(f)) continue; let t=t0; const B=`import("${rel(f)}")`;
  if(mode==='v2'){
   t=t.replace(/(toWire\(root: \w+\): unknown \{\n\s*return )(.*);\n/g,(_,h,e)=>h+e.replace(/ as string/g,'')+';\n'); // enum widening
   t=t.replace(/(toWire\(root: \w+(?:, currentUser: \w+ \| null)?\)): unknown \{\n(\s*if \(root instanceof)/g,(_,h,r)=>{sites++;return `${h} {\n${r}`;}).replace(/\.\.\.\((this\.\w+\.toWire(?:Masked)?\([^()]*\)) as object\)/g,'...$1'); // abstract base
   t=t.replace(/(function \w+Wire\(row: [^)]*\)): unknown \{/g,(_,h)=>{sites++;return h+' {';}); // projection rows
   t=t.replace(/^(let|const) z = z;/m,'');
  }
  t=t.replace(/toWire\(root: (\w+)\): unknown \{\n(\s*)return (.*);\n/g,(_,n,p,e)=>{sites++;return `toWire(root: ${n}) {\n${p}const __w = ${e};\n${p}return __w as typeof __w & ${B}.${masked.has(n)?'RawWire':'Wire'}<"${n}">;\n`;});
  t=t.replace(/(toWireMasked\(root: (\w+), currentUser: \w+ \| null\)): unknown \{([\s\S]*?)\n    return wire;\n/g,(_,h,n,b)=>{sites++;return `${h} {${b}\n    return wire as unknown as ${B}.Masked<ReturnType<typeof this.toWire>, ${(masked.get(n)??[]).map(x=>`"${x}"`).join(' | ')||'never'}, "${n}">;\n`;});
  if(mode!=='door') for(const [n,fs] of masked) if(new RegExp(`class ${n}\\b`).test(t)) for(const x of fs) t=t.replace(new RegExp(`(get ${x}\\(\\)): ([^{]+) \\{ return ([^;]+); \\}`),(_,h,ty,e)=>{sites++;return `${h}: (${ty}) & ${B}.Mask { return ${e} as never; }`;});
  if(/dispatch\.ts$/.test(f)){ t=t.replace(/\): Promise<unknown> \{/g,()=>{sites++;return ') {';}); t=t.replace(/^(\s*return .*) as unknown;$/gm,(_,a)=>{sites++;return a+';';}); }
  if(/routes\.ts$|workflows\.ts$/.test(f)&&!f.startsWith('platform')){ let o='',i=0; const re=/\b(?:c|httpCtx)\.json\(/g; let m; while((m=re.exec(t))){ const s=m.index+m[0].length-1; if(s<i)continue; const a=arg(t,s); if(!a)continue; const st=/^,\s*(\d+)/.exec(t.slice(a[1])); if(st&&!st[1].startsWith('2')) continue; if(/^\s*\{ (status|build)/.test(a[0])||/instance: (httpCtx|c)\.req\.path/.test(a[0])) continue; const e=a[0].replace(/ as unknown\[\]\s*$/,'').replace(/( as unknown)?( as z\.infer<typeof \w+>(\[\])?)?( as (string|number|boolean|unknown))?\s*$/,''); o+=t.slice(i,s+1)+`${B}exit(${e}, 1)`.replace(`${B}exit`,'__exit'); i=a[1]; sites++; } if(o){ t=o+t.slice(i); t=`import { exit as __exit } from "${rel(f)}";\n`+t; } }
  if(t!==t0) out.set(f,t); }
 out.set('platform/wire-brand.ts',BRAND); return {files:out,sites}; }
