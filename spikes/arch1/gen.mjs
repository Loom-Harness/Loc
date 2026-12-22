const R=new URL('../../out/',import.meta.url).href;
const {withSharedDocument}=await import(R+'language/shared-services.js');
const {enrichLoomModel}=await import(R+'ir/enrich/enrichments.js');
const {lowerModel,mergeLoomModels}=await import(R+'ir/lower/lower.js');
const {validateLoomModel}=await import(R+'ir/validate/validate.js');
const {generateSystems,withHatchStubs}=await import(R+'system/index.js');
export async function run(src){
  return withSharedDocument(src,({doc})=>{
    const pe=doc.parseResult.parserErrors;
    if(pe.length) return {v:'syntax',d:pe[0].message.slice(0,160)};
    const ae=(doc.diagnostics??[]).filter(d=>d.severity===1);
    if(ae.length) return {v:'refused',d:[...new Set(ae.map(e=>(e.data?.code&&!/^(linking-error)/.test(e.data.code)?e.data.code:e.code)??'?'))].join(',')+' | '+ae[0].message.slice(0,200)};
    try{
      const m=doc.parseResult.value;
      const errs=validateLoomModel(enrichLoomModel(mergeLoomModels([lowerModel(m)]))).filter(d=>d.severity==='error');
      if(errs.length) return {v:errs.some(e=>/ill-formed|ir-internal/.test(e.code??''))?'ice':'refused',d:errs[0].code+' | '+errs[0].message.slice(0,200)};
      return {v:'ok',files:withHatchStubs(generateSystems(m))};
    }catch(e){return {v:'crash',d:String(e.message).slice(0,240)};}
  },{validation:true});
}
