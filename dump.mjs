// node dump.mjs file.ddd : every type reference left with a clashing bare name in the wrong place
import fs from "node:fs";
const root="/home/user/Loc/out/";const imp=p=>import(root+p);
const {createDddServices}=await imp("language/ddd-module.js");
const {URI,EmptyFileSystem}=await import("/home/user/Loc/node_modules/langium/lib/index.js");
const {enrichLoomModel}=await imp("ir/enrich/enrichments.js");const {lowerModel,mergeLoomModels}=await imp("ir/lower/lower.js");
const {namedView}=await imp("system/deployable-view.js");const {sharedNames}=await imp("ir/plan/shared-names.js");
const sv=createDddServices(EmptyFileSystem);const L=sv.shared.workspace;
const d=L.LangiumDocumentFactory.fromString(fs.readFileSync(process.argv[2],"utf8"),URI.parse("file:///m.ddd"));L.LangiumDocuments.addDocument(d);
await L.DocumentBuilder.build([d],{validation:true});
const m=enrichLoomModel(mergeLoomModels([lowerModel(d.parseResult.value)]));const sys=m.systems[0];
const dep=sys.deployables.find(x=>x.name===(process.argv[3]??sys.deployables[0].name));
const v=namedView(sys,dep);const n=sharedNames((sys.tenancyViews??[sys])[0],dep);console.log(n);
const seen=new Set();
const walk=(x,path,here)=>{if(typeof x!=="object"||!x||seen.has(x)&&!here)return;if(seen.has(x))return;seen.add(x);
 if(Array.isArray(x)){x.forEach((y,i)=>walk(y,path+"["+(y?.name??i)+"]",here));return}
 if(Array.isArray(x.enums)&&Array.isArray(x.valueObjects))here=x.context??x.name;
 if((x.kind==="enum"||x.kind==="valueobject")&&!here&&!x.context)console.log("no home",x.name,path);
 for(const [k,y] of Object.entries(x))if(k!=="origin"&&k!=="tenancyViews")walk(y,path+"."+k,here)};
walk(v,"",undefined);
if(process.argv[4]){const c=v.subdomains.flatMap(s=>s.contexts).find(c=>c.name===process.argv[4]);fs.writeFileSync(process.argv[5]??"/dev/stdout",JSON.stringify(c,(k,y)=>k==="origin"?undefined:y,1))}
