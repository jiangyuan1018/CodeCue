import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,symlinkSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {providers} from '../engine/providers.mjs'
import {findCLI,paths} from '../engine/paths.mjs'
import {Backend,loginHint} from '../engine/backend.mjs'

function scratch(t) {
  const root=mkdtempSync(join(tmpdir(),'codecue cli '))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}

test('only recognized CLI authentication failures produce terminal login guidance',()=>{
  assert.match(loginHint('doubao','Authentication required: Run doubao login in a terminal and reconnect.'),/doubao login/)
  assert.match(loginHint('cursor','Authentication required'),/cursor-agent login/)
  const expired='Internal error · Your Trae access token has expired and cannot be refreshed. Please log out and sign in again.'
  assert.match(loginHint('trae',expired),/trae-cli logout .*trae-cli login/)
  assert.match(loginHint('trae',expired,'traecli'),/traecli logout .*traecli login/)
  assert.equal(loginHint('trae','Internal error'),'')
  assert.equal(loginHint('cursor','Network error'),'')
  assert.equal(loginHint('codex','Authentication required'),'')
})

test('the CLI catalog, discovery and ACP launchers stay in sync and never auto-install missing agents',async t=>{
  const ids=providers.map(p=>p.id)
  assert.deepEqual(Object.keys(paths),ids)
  const stateDir=scratch(t)
  const backend=new Backend({stateDir,paths:{}})
  try {
    assert.deepEqual(Object.keys(backend.launchers),ids)
    for(const agent of ids) {
      await assert.rejects(backend.open({agent,cwd:stateDir,key:'missing'}),/未找到可执行/)
    }
    await assert.rejects(backend.open({agent:'unknown',cwd:stateDir,key:'missing'}),/未知 CLI/)
    assert.equal(backend.live.size,0)
  }finally{
    await backend.shutdown()
  }
})

test('Finder launch discovers user and app binaries without an interactive shell',t=>{
  const home=scratch(t),apps=join(home,'Applications'),path=join(home,'bin')
  const options={home,apps,path}
  const candidates={
    kimi:join(home,'.kimi-code/bin/kimi'),
    dsh:join(apps,'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'),
    trae:join(path,'trae-cli'),
    cursor:join(path,'cursor-agent'),
    opencode:join(home,'.opencode/bin/opencode')
  }
  for(const [id,filename] of Object.entries(candidates)) {
    assert.equal(findCLI(id,options),'')
    mkdirSync(dirname(filename),{recursive:true})
    symlinkSync(process.execPath,filename)
    assert.equal(findCLI(id,options),filename)
  }
  // The Cursor editor binary isn't the Cursor Agent command.
  symlinkSync(process.execPath,join(path,'cursor'))
  assert.equal(findCLI('cursor',options),candidates.cursor)
})

test('an unregistered executable in PATH is not a discoverable provider',t=>{
  const bin=scratch(t)
  symlinkSync(process.execPath,join(bin,'retired'))
  assert.equal(findCLI('retired',{path:bin}), '')
  assert.deepEqual(providers.map(p=>p.id),['codex','claude','kimi','doubao','dsh','trae','cursor','gemini','opencode'])
})
