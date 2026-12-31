import {accessSync,constants,realpathSync,statSync} from 'node:fs'
import {delimiter,join} from 'node:path'
import {homedir} from 'node:os'
import {execFile,execFileSync} from 'node:child_process'
import {providers} from './providers.mjs'

const binaries = {trae:['trae-cli','traex','traecli'], cursor:['cursor-agent']}
const userBins = {kimi:'.kimi-code/bin', opencode:'.opencode/bin'}
const bundledDSH='DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'

// Finder does not read the user's interactive shell configuration. Prefer the
// desktop-bundled dsh when available; a Unix shell utility has the same name.
export function findCLI(agent,{path=process.env.PATH||'',home=homedir(),apps='/Applications'}={}) {
  if(!providers.some(p=>p.id===agent))return ''
  const bins=binaries[agent]||[agent]
  const dirs=path.split(delimiter).filter(dir=>dir.startsWith('/')&&!dir.includes('node_modules'))
  if(userBins[agent])dirs.push(join(home,userBins[agent]))
  const candidates=bins.flatMap(name=>dirs.map(dir=>join(dir,name)))
  if(agent==='dsh')candidates.unshift(join(home,'Applications',bundledDSH),join(apps,bundledDSH))
  for(const f of new Set(candidates)) {
    try {
      accessSync(f,constants.X_OK)
      if(!statSync(f).isFile())continue
      if(agent==='dsh' && !f.endsWith('/'+bundledDSH)) {
        const help=execFileSync(f,['--help'],{timeout:2500,encoding:'utf8',stdio:['ignore','pipe','ignore']})
        if(!/DeepSeek Harness/i.test(help)||!help.includes('--profile'))continue
      }
      return f
    } catch {}
  }
  return ''
}
export const paths=Object.fromEntries(providers.map(({id})=>[id,findCLI(id)]))
export function directory(path) {
  const d=realpathSync(path)
  if(!statSync(d).isDirectory()) throw Error('请选择项目文件夹')
  return d
}
export function versions(emit) {
  for(const [agent,path] of Object.entries(paths)) {
    if(!path){emit({type:'cli',agent,path,version:''});continue}
    execFile(path,['--version'],{timeout:10000,env:{...process.env,CHECK_CLI_UPDATE:'false'}},(_,text)=>{
      emit({type:'cli',agent,path,version:text?.match(/\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0] ?? ''})
    })
  }
}
