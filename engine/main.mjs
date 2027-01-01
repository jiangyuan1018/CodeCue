import {randomUUID} from 'node:crypto'
import {createInterface} from 'node:readline'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {paths,versions} from './paths.mjs'
import {providers} from './providers.mjs'
import {Accounts} from './accounts.mjs'
import {Desk} from './desk.mjs'
import {Board} from './board.mjs'
import {VoiceRouter} from './voice-router.mjs'
import {Backend} from './backend.mjs'

// Match the user's installed Claude Code settings, including its sign-in route.
process.env.ACPX_CLAUDE_INCLUDE_USER_SETTINGS ??= '1'
const stateDir=process.env.CODECUE_HOME || join(homedir(),'Library','Application Support','CodeCue')
const emit=event=>process.stdout.write(JSON.stringify(event)+'\n')
const backend=new Backend({paths,stateDir})
const accounts=new Accounts(paths,emit)
const desk=new Desk({backend,stateDir,emit,accounts,notify:content=>cloud.notify(content),onTeamChanged:()=>cloud.teamChanged()})
const board=new Board(desk,paths)
const cloud=new VoiceRouter({desk,emit})
let localTarget
let dictation={}

function message(m){
  switch(m.type){
    case 'select':
      desk.select(m.cwd,m.agent,m.group||'')
      board.branch()
      return
    case 'board':return board.handle(m)
    case 'history':
      for(const r of desk.rooms.values())if(r.s.messages.length)desk.show(r)
      return
    case 'command': return desk.local(m.text)
    case 'action': return desk.dispatch(m)
    case 'dictationStart':
      localTarget=null
      dictation={}
      return
    case 'speechStart':
      if(m.voiceId)return cloud.handle(m)
      localTarget=desk.snapshot();return
    case 'dictation': {
      const target=localTarget??desk.snapshot()
      localTarget=null
      return desk.local(m.text,target,dictation)
    }
    case 'reply':return desk.answer(desk.room(m.cwd,m.agent),m.id,m.option)
    case 'reset':return desk.reset(desk.room(desk.cwd,desk.agent))
    case 'unqueue':{
      const r=desk.room(desk.cwd,desk.agent)
      if(m.task===r.s.task){r.s.queue.splice(m.index,1);desk.show(r);desk.save()}
      return
    }
    case 'cloudStart': localTarget=null;dictation={};return cloud.handle(m)
    case 'audio':
    case 'videoFrame':
    case 'silence':
    case 'autoSpeak':
    case 'cloudStop': return cloud.handle(m)
    case 'quit':return quit()
  }
}
async function quit(){
  if(desk.closing)return
  setTimeout(()=>process.exit(),7000).unref()
  await Promise.all([cloud.stop(),desk.shutdown()])
  process.exit()
}

const lines=createInterface({input:process.stdin})
lines.on('line',async line=>{
  let m
  try{m=JSON.parse(line);await message(m)}
  catch(e){
    if(m?.type==='board'&&m.draftId&&m.cwd===desk.cwd&&m.group===desk.group)
      emit({type:'panel',payload:{id:randomUUID(),kind:'returnDraft',cwd:m.cwd,group:m.group,draftId:m.draftId}})
    emit({type:'error',text:e.message,id:randomUUID()})
  }
})
lines.on('close',quit)
process.on('SIGTERM',quit)
process.on('SIGINT',quit)
process.stdout.on('error',quit)
emit({type:'ready',providers,team:desk.team})
versions(emit)
