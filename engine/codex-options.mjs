import {appServerRead} from './app-server.mjs'

// Inspect the project's configuration and the signed-in CLI's model catalog
// without opening an editing session or asking Codex to scan skills and MCPs.
const label=text=>typeof text==='string'&&text.length<=120&&!/[\x00-\x1f@]|https?:\/\/|(?:^|\W)(?:sk-|bearer )/i.test(text)?text.trim():''
export async function codexModels(rpc,cwd){
  const entries=new Map(),seen=new Set()
  const config=(await rpc('config/read',{cwd,includeLayers:false}))?.config
  let cursor=null
  do{
    if(seen.has(cursor))throw Error('Codex 返回了重复的模型页，请刷新重试。')
    seen.add(cursor)
    const page=await rpc('model/list',{cursor,limit:128})
    if(!Array.isArray(page?.data))throw Error('Codex 未返回模型列表，请刷新重试。')
    for(const model of page.data){
      const id=label(model?.model)||label(model?.id)
      if(!id||model.hidden||entries.has(id))continue
      const levels=Array.isArray(model.supportedReasoningEfforts)?model.supportedReasoningEfforts:[]
      entries.set(id,{id,name:label(model.displayName)||id,default:model.isDefault===true,
        levels:[...new Set(levels.map(o=>label(o?.reasoningEffort)).filter(Boolean))],
        effort:label(model.defaultReasoningEffort)})
    }
    cursor=page.nextCursor
  }while(cursor)
  if(!entries.size)throw Error('这次查询没有可选的 Codex 模型，请检查登录状态。')
  const items=[...entries.values()]
  const configured=label(config?.model)||(config&&items.find(o=>o.default)?.id)||''
  const level=label(config?.model_reasoning_effort)
  return {items,configured,level}
}
export const readCodexModels=(path,cwd)=>appServerRead(path,rpc=>codexModels(rpc,cwd))
