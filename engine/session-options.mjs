// Keep opaque option IDs intact, including the JSON values used by dsh.
// Only expose model and reasoning controls, never permissions or execution modes.
const string=v=>typeof v==='string'?v:''
function choices(options,group=''){
  if(!Array.isArray(options))return []
  return options.flatMap(item=>{
    if(Array.isArray(item?.options))return choices(item.options,string(item.name)||string(item.group))
    const id=string(item?.value)
    return id?[{id,name:string(item.name)||id,...(group&&{group})}]:[]
  })
}
function option(entry){
  if(!entry||entry.type==='boolean'||!string(entry.id))return
  return {key:entry.id,value:string(entry.currentValue),choices:choices(entry.options)}
}
export function sessionOptions(status){
  const entries=status?.details?.configOptions||[]
  const find=(ids,category)=>option(entries.find(o=>ids.includes(o.id))||
    entries.find(o=>(o.category||o._meta?.category)===category))
  let model=find(['model'],'model')
  const effort=find(['reasoning_effort','effort','thinking','thought_level','reasoningEffort'],'thought_level')
  if(!model&&status?.models){
    const {currentModelId,availableModels,availableModelIds}=status.models
    model={key:'',value:string(currentModelId),choices:availableModels?.map(o=>({id:o.modelId,name:o.name||o.modelId}))||
      (availableModelIds||[]).map(id=>({id,name:id}))}
  }
  return {model,effort}
}
// Catalog defaults are provisional until a live session confirms them.
export function catalogFor(cli,{items,configured,level}){
  const fallback=cli==='claude'?items.find(o=>o.id==='default')?.id:configured
  const models=items.map(({id,name})=>({id,name}))
  return (prefs={})=>{
    const value=prefs.model||fallback||''
    const active=items.find(o=>o.id===value)
    const choices=(active?.levels||[]).map(id=>({id,name:id}))
    const preferred=value===configured?(level||active?.effort):''
    return {catalog:true,model:{value,choices:models},
      effort:{value:prefs.effort||(choices.some(o=>o.id===preferred)?preferred:''),choices}}
  }
}
const title={model:'模型',effort:'推理强度'}
export function checkedValue(options,field,id){
  if(!Object.hasOwn(title,field)||!string(id)||!options?.[field]?.choices?.some(o=>o.id===id))
    throw Error('当前会话没有提供该'+(title[field]||'设置')+'，请刷新后重选。')
  return id
}
export function verifySettings(options,wanted={}){
  for(const field of ['model','effort']){
    if(wanted[field]&&options?.[field]?.value!==wanted[field])
      throw Error((title[field]||'设置')+'未得到 CLI 确认，请刷新后核对。')
  }
  return options
}
export async function setSessionOptions(runtime,handle,wanted){
  const read=async()=>sessionOptions(await runtime.getStatus({handle}))
  let current=await read()
  // The server may replace the entire effort list when changing models.
  for(const field of ['model','effort']){
    const id=wanted[field]
    if(!id||id===current[field]?.value)continue
    checkedValue(current,field,id)
    const key=current[field].key
    if(field==='model'&&!key)await runtime.setModel({handle,model:id})
    else{
      const ack=await runtime.setConfigOption({handle,key,value:id})
      if(!Array.isArray(ack?.configOptions))throw Error('CLI 没有返回设置回执。')
      verifySettings(sessionOptions({details:ack}),{[field]:id})
    }
    current=verifySettings(await read(),{[field]:id})
  }
  return verifySettings(current,wanted)
}

export function optionName(entry){
  const item=entry?.choices?.find(o=>o.id===entry.value)
  return item?.name||entry?.value||''
}
export const effortLabel=id=>({default:'默认',off:'关闭',none:'关闭',minimal:'极低',
  low:'低',medium:'中',high:'高',xhigh:'很高',max:'Max',ultra:'Ultra'})[id]||id||''
