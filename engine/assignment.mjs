import { addresses, parseCommand } from './commands.mjs'

const clean = s => s.replace(/^[\s，,。:：、;；!！]+|[\s，,。:：、;；!！]+$/g, '')
// A single 由, 给 or 并 can belong to the previous job (e.g. “查路由”).
const handoff = /(?:然后|接下来|接着|同时|还有|另外|最后|分别|并且)(?:再|请|帮我)?(?:让|叫|派给|交给|安排|由|指派给|分给|给)?$|(?:先|再|并)?(?:麻烦|请|帮我)?(?:让|叫|派给|交给|指派给|分给|再请|再由)$|(?:^|[\s，,。；;、])(?:给|请|再|由|用|并|安排|和)$/
const shared = /(?:(?:共同|通用|统一|共享)(?:要求|限制|约束|规则)|共同遵守|(?:所有人|大家|所有助手|[两二三四五六七八九十\d]+个?(?:人|位|助手))(?:都)?|(?:要求)?(?:全都|全部|统一|都)(?=请|要|需|必须|只|不|别|禁止|先|用|遵守))[\s，,：:]*/
const restriction = /^(?:请|先|暂时)?(?:只读|不许|不得|禁止|只看不改|(?:不要|别|不)(?:动|更改|改|写|删|提交|推送|修改|执行|运行))/
const action = /^(?:使用|用|添加|创建|新建|搭建|跟进|选择|检索|调用|评审|提取|给出|把|负责|帮我|帮忙|请|来|先|再|去|做|看|找|查|读|检查|分析|排查|定位|梳理|研究|验证|测试|审|评|复|写|修|实现|重构|优化|改|更新|补|跑|处理|整理|总结|给|列|对比|设计|生成|开发|执行|编写|阅读|调查|解决|讨论|输出|完善|提供|独立|review|test|fix|implement|check)/i

// Ambiguous multi-agent speech should never become a prompt to the active CLI.
function participants(source,team){
  return addresses(source,team).filter(m=>{
    // A role name can also be a noun in another member's task:
    // “让前端修复后端接口” is addressed only to 前端.
    if(m.explicit || !m.index)return true
    const before=source.slice(0,m.index)
    const after=source.slice(m.end).trimStart()
    return /[\s，,。;；:：、和与请叫让给由用]$/.test(before) || action.test(after) || restriction.test(after)
  })
}

export function mentionsTeam(source,team) {
  if(typeof source!=='string')return false
  const people=participants(source,team)
  if(new Set(people.map(m=>m.agent||m.name)).size>1)return true
  // “Claude 查文档，另一个看测试” is missing a recipient. Do not put
  // both jobs into the only named member's session.
  return people.length>0 && source.split(/[，,。；;\n]/).slice(1).some(part=>{
    const other=/^\s*(?:让|请|再让)?(?:另一个(?:人|成员|助手)?|其他人|其余成员)\s*(.+)$/.exec(part)
    return other&&action.test(other[1])
  })
}

// Review of the dispatch is different from a task to write a draft.
export function requestsReview(source){
  const line=source.replace(/“[^”]*”|「[^」]*」|"[^"]*"/g,'')
  return /(?:等我(?:先)?(?:确认|同意|批准)|先(?:让|给)我确认|(?:我确认|确认后|确认以后|确认完)(?:才|再)(?:派|发|开始|执行|启动))/.test(line)
    || /(?:先|只)(?:给我看|生成|做|列出|拟)(?:一份|一个)?(?:分工|派单|任务)草稿/.test(line)
    || /(?:^|[，,。；;\n])\s*(?:暂时|先)?(?:别|不要|不用)(?:直接|立即)?执行\s*(?:[，,。！!；;\n]|$)/.test(line)
}

// Return a draft only. Caller shows it for confirmation, never starts jobs here.
export function parseAssignment(source,team) {
  if (typeof source !== 'string') return null
  const names = participants(source,team).filter(m => {
    const after = source.slice(m.end).trimStart()
    return !/^(?:的|和|跟|与|或|以及|还是|、)/.test(after)
  })
  if (names.length < 2 || names.some(m=>m.error)) return null

  const prefix = clean(source.slice(0, names[0].index).replace(/^\s*(?:小\s*Q|Code\s*Cue)[，,\s]*/i, ''))
  const preamble = clean(prefix.replace(handoff, '')).replace(/^(?:请|麻烦|帮我)?(?:分工|分派任务|分配任务|安排一下|安排|先|用)?$/, '')
  const constraints = []
  if (preamble) {
    const marker = preamble.match(shared)
    if (marker?.index === 0) constraints.push(clean(preamble.slice(marker[0].length)))
    else if (restriction.test(preamble) || /^(?:关于|针对|围绕)/.test(preamble)) constraints.push(preamble)
    else return null
  }

  const jobs = {}
  for (const [i, m] of names.entries()) {
    const agent = m.agent
    if (jobs[agent]) return null
    const next = names[i + 1]
    const raw = source.slice(m.end, next?.index)
    let task = clean(next ? raw.trimEnd().replace(handoff, '') : raw)
    if (!next) {
      const marker = task.match(shared)
      if (marker && marker.index > 0) {
        constraints.push(clean(task.slice(marker.index + marker[0].length)))
        task = clean(task.slice(0, marker.index))
      } else {
        // A final standalone restriction is commonly dictated without “都”.
        for (const clause of task.matchAll(/[，,。；;\n]/g)) {
          const tail = clean(task.slice(clause.index))
          if (!restriction.test(tail)) continue
          constraints.push(tail)
          task = clean(task.slice(0, clause.index))
          break
        }
      }
    }
    const explicit = m.explicit || /^\s*[:：]/.test(raw)
    if (!task || /^(?:负责|帮我|和|跟|一起|共同|分别|还是|或)$/.test(task)) return null
    if (!explicit && !action.test(task) && !restriction.test(task)) return null
    if (/^(?:的|要不要|能不能)|(?:如何|可以吗|怎么样|好吗|[?？])$/.test(task)) return null
    if (!['send', 'redirect'].includes(parseCommand(task,team).action)) return null
    jobs[agent] = task
  }
  return { source, jobs, constraint: constraints.filter(Boolean).join('。') }
}
