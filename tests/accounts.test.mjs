import test from 'node:test'
import assert from 'node:assert/strict'
import {Accounts,authState,taskBlock,codexWindows,traeWindows,claudeWindows,readAccount} from '../engine/accounts.mjs'
import {kimiUsage} from '../engine/kimi-usage.mjs'

test('exit code alone is not a login signal, nor are unauthenticated substrings',()=>{
  const check=(cli,stdout,code=0)=>authState(cli,{stdout,code})
  assert.equal(check('claude','{"loggedIn":true}'),'in')
  assert.equal(check('claude','{"loggedIn":false}'),'out')
  assert.equal(check('cursor','{"isAuthenticated":false,"status":"unauthenticated"}'),'out')
  assert.equal(check('cursor','{"loggedIn": true}'),'unknown')
  assert.equal(check('trae','Not authenticated'),'out')
  assert.equal(check('trae','Authenticated'),'in')
  assert.equal(check('trae','Authenticated',1),'unknown')
  assert.equal(check('trae','Logged in'),'in')
  assert.equal(check('codex','Not logged in',1),'out')
  assert.equal(check('doubao','未登录',4),'out')
  assert.equal(check('doubao','网络异常',4),'unknown')
  assert.equal(authState('codex',{code:0,stdout:'',stderr:'Logged in using ChatGPT'}),'in')
  assert.equal(authState('codex',{failed:true,stdout:'Logged in'}),'unknown')
  assert.equal(taskBlock('token has expired and cannot be refreshed'),'expired')
  assert.equal(taskBlock('Not logged in. Please run /login'),'out')
  assert.equal(taskBlock('quota_exhausted'),'limit')
  assert.equal(taskBlock('connection failed 429 retrying'),'')
})
test('Codex uses returned windows once, including a genuine zero remainder',()=>{
  const limits={limitId:'codex',primary:{usedPercent:37,windowDurationMins:10080,resetsAt:1800012000}}
  const rows=codexWindows({rateLimits:limits,rateLimitsByLimitId:{codex:limits,
    secondary:{limitName:'Add-on',primary:{usedPercent:100,windowDurationMins:300,resetsAt:null},secondary:{usedPercent:-2}}}})
  assert.deepEqual(rows,[{label:'7 天',remaining:63,resetAt:1800012000000},{label:'Add-on · 5 小时',remaining:0,resetAt:null}])
  assert.deepEqual(codexWindows({rateLimits:{primary:{usedPercent:null},secondary:{usedPercent:120}}}),[])
  assert.equal(codexWindows({rateLimits:{primary:{usedPercent:0}}})[0].remaining,100)
  assert.equal(codexWindows({rateLimits:{...limits,limitId:null},rateLimitsByLimitId:{default:limits}}).length,1)
})
test('TRAE reports only valid weekly values and supports seconds or milliseconds',()=>{
  assert.deepEqual(traeWindows({usage:null}),[])
  assert.deepEqual(traeWindows({usage:{usage_percent:null}}),[])
  for(const reset_time of [1800000000,1800000000000]){
    const [w]=traeWindows({usage:{usage_percent:80,reset_time}})
    assert.equal(w.remaining,20)
    assert.equal(w.resetAt,1800000000000)
  }
})
test('Claude session tokens and spend never become subscription limits',()=>{
  assert.deepEqual(claudeWindows({rate_limits_available:false,session:{total_cost_usd:18},rate_limits:{five_hour:{utilization:100}}}),[])
  const windows=claudeWindows({rate_limits_available:true,rate_limits:{five_hour:{utilization:12.34,resets_at:'2027-01-01T00:00:00Z'},
    seven_day:{utilization:null},model_scoped:[{display_name:'Opus',utilization:3}]}})
  assert.equal(windows[0].remaining,87.66)
  assert.equal(windows[0].resetAt,Date.UTC(2027,0,1))
  assert.equal(windows[1].label,'Opus')
})
test('Kimi returns ratios per plan, never a sum or context size',()=>{
  const a=kimiUsage({data:{kind:'ok',quota:{usages:{limit5h:{usedRatio:0.125},monthCode:{usedRatio:1},monthTotal:{usedRatio:2},tokens:45}}}})
  assert.deepEqual(a.rows.map(r=>r.remaining),[87.5,0])
  assert.equal(a.state,'in')
  assert.equal(kimiUsage({data:{kind:'error',status:401}}).state,'expired')
  assert.equal(kimiUsage(null).state,'unknown')
})
test('multiple members share one in-flight account request, never leak a stale good state',async()=>{
  const events=[]
  const {promise,resolve}=Promise.withResolvers()
  let hits=0
  const book=new Accounts({codex:'codex'},e=>events.push(e),async()=>{hits++;return promise})
  const a=book.check('codex',{detail:true}),b=book.check('codex',{detail:true})
  assert.equal(hits,1)
  book.observe('codex',{status:'failed',error:'token expired'})
  resolve({state:'in',rows:[{remaining:34}],checkedAt:Date.now(),usageAt:Date.now()})
  for(const status of await Promise.all([a,b])){
    assert.equal(status.state,'expired')
    assert.deepEqual(status.rows,[])
  }
  assert.equal(events.at(-1).account.lastIssue.kind,'expired')
  await assert.rejects(book.check('__proto__'),/未识别/)
  await book.close()
})
test('a Kimi authentication failure cannot be reset by an unverified manual status',async()=>{
  let loggedIn=false
  const book=new Accounts({kimi:'kimi'},()=>{},async(_,__,detail)=>({
    checkedAt:Date.now(),usageAt:Date.now(),rows:loggedIn?[{remaining:27}]:[],state:!detail?'manual':loggedIn?'in':'expired'
  }))
  const member={name:'Kimi',cli:'kimi'}
  await book.check('kimi')
  book.observe('kimi',{status:'failed',error:'login expired'})
  await assert.rejects(book.preflight(member),/过期/)
  loggedIn=true
  await book.preflight(member)
  assert.equal(book.values.get('kimi').state,'in')
  assert.equal(book.values.get('kimi').lastIssue,null)
  await book.close()
})
test('uninstalled and unqueryable tools are not reported as logged out',async()=>{
  assert.equal((await readAccount('codex','')).state,'missing')
  assert.equal((await readAccount('dsh','dsh')).state,'unsupported')
  assert.equal((await readAccount('kimi','kimi')).state,'manual')
})
