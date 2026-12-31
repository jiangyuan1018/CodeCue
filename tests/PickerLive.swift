import AppKit
import SwiftUI
import WebKit

// npm run test:picker uses a real local Codex catalog and a new empty thread.
// No prompt, mock provider, user's project, or global model setting is used.
@main @MainActor final class PickerLive: NSObject, NSApplicationDelegate {
    let model = Model()
    var window: NSWindow!
    var web: WKWebView!

    static func main() {
        let app = NSApplication.shared
        let delegate = PickerLive()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    private func board(in view: NSView) -> WKWebView? {
        if let web = view as? WKWebView { return web }
        for child in view.subviews {
            if let web = board(in: child) { return web }
        }
        return nil
    }

    private func run(_ script: String) async throws {
        _ = try await web.evaluateJavaScript(script + ";void 0")
    }

    private func check(_ description: String, _ condition: String) async throws {
        let limit = Date().addingTimeInterval(35)
        while Date() < limit && model.problem.isEmpty {
            let probe = "typeof S !== 'undefined' && !!S && (\(condition))"
            if try await web.evaluateJavaScript(probe) as? Bool == true {
                print("PASS", description)
                return
            }
            try await Task.sleep(nanoseconds: 120_000_000)
        }
        throw NSError(domain: description, code: 1)
    }

    // Timings include the JS → Swift → Node → Swift → WebKit round trip.
    // Use a separate budget for an uncached provider response, and never
    // count a spinner or partial catalog as an interactive model list.
    private func timeAction(_ label: String, _ js: String, until condition: String,
                            budget: Int = 200) async throws {
        let start = ProcessInfo.processInfo.systemUptime
        try await run(js)
        while true {
            let ok = try await web.evaluateJavaScript("!!(\(condition))") as? Bool == true
            let ms = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
            if ok || ms > budget || !model.problem.isEmpty {
                print(label, ms, "ms")
                guard ok && ms <= budget && model.problem.isEmpty else {
                    throw NSError(domain: label, code: ms)
                }
                return
            }
            try await Task.sleep(nanoseconds: 8_000_000)
        }
    }

    private func timings(cold: Bool) async throws {
        try await check("本机 Codex 和 Claude Code 登录就绪", """
            S.ready && S.cwd.endsWith('/project') &&
            ['codex','claude'].every(id=>room(id) && S.cli[id]?.path && S.accounts[id]?.state==='in')
            """)
        try await run("""
            window.c=()=>pickedRoom()
            window.usable=()=>!!picker && !saving(c()) && !c().configError && !c().task && !c().session
            window.full=()=>usable() && !!c().options?.catalog && c().options.model.choices.length>0 && !!panel.querySelector('.modelJump:enabled')
            window.dials=()=>Array.from(panel.querySelectorAll('[role=radio]:enabled'))
            window.chooseStop=b=>{
              window.lastId=c().options.effort.choices[+b.dataset.level].id
              b.click()
            }
            window.applied=()=>usable() && c().settings?.effort===lastId && c().options.effort.value===lastId
            """)
        for cli in ["codex", "claude"] {
            let open = "document.querySelector('#lane-\(cli) [data-act=configure]').click()"
            try await timeAction("\(cli) 打开", open, until: "full()", budget: cold ? 15000 : 200)
            try await timeAction("\(cli) 再次打开", "closePicker();" + open, until: "full()")
            try await timeAction("\(cli) 连续调档", """
                chooseStop(dials()[0]);chooseStop(dials().at(-1));chooseStop(dials()[1])
                """, until: "full() && applied()")
            try await timeAction("\(cli) 还原", """
                panel.querySelector('[data-pick=restore]').click()
                """, until: "full() && !c().settings?.effort")
            try await timeAction("\(cli) 切模型", """
                panel.querySelector('.modelJump').click()
                window.nextModel=panel.querySelector('[data-model][aria-checked=false]')
                window.targetModel=c().options.model.choices[+nextModel.dataset.model].id
                nextModel.click()
                """, until: "full() && c().settings?.model===targetModel && c().options.model.value===targetModel")
            try await run("closePicker()")
        }
    }

    private func exercise() async throws {
        try await check("本机 Codex 可用", "S.ready && S.cwd.endsWith('/project') && !!room('codex') && !!S.cli.codex?.path")
        try await run("""
            window.tap=q=>document.querySelector(q).click()
            window.key=(el,key)=>el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
            window.c=()=>room('codex')
            window.ready=()=>!!c().options && !c().configuring && !c().configError
            window.fits=()=>{
              const rect=panel.getBoundingClientRect()
              return rect.width>0 && rect.top>=0 && rect.left>=0 && rect.bottom<=innerHeight && rect.right<=innerWidth
            }
            tap('#lane-codex [data-act=talk]')
            input.value='只读检查'
            input.setSelectionRange(2,2)
            tap('#composerModel button')
            """)
        try await check("原位打开 CLI 目录", "ready() && picker?.source==='composer' && !modal.open && c().options.catalog && !c().session && fits()")
        try await check("浮窗只展示当前档位和模型入口", """
            panel.classList.contains('dial') && !panel.querySelector('[data-model]') &&
            !!panel.querySelector('.modelJump:enabled') && !!panel.querySelector('.dialKnob') &&
            panel.offsetWidth<=270 && panel.offsetHeight<115 &&
            panel.querySelector('.levelTitle').textContent.trim().length>0
            """)
        try await run("tap('.levelTitle')")
        try await check("档位列表来自当前 CLI", """
            picker.page==='levels' && fits() &&
            panel.querySelectorAll('[data-level]').length===c().options.effort.choices.length &&
            Array.from(panel.querySelectorAll('[data-level]')).every((b,i)=>b.textContent.includes(c().options.effort.choices[i].id))
            """)
        try await run("key(panel,'Escape');tap('.modelJump')")
        try await check("点模型名只展开本成员的目录", """
            picker.page==='models' && panel.querySelectorAll('[data-model]').length===c().options.model.choices.length &&
            input.value==='只读检查' && single==='codex'
            """)
        try await run("""
            key(panel,'Escape')
            const list=c().options.model
            window.alternative=list.choices.findIndex(o=>o.id!==list.value)
            if(alternative<0)throw Error('需要至少两个可用模型')
            key(panel,'/')
            const filter=document.querySelector('#modelSearch')
            filter.value=list.choices[alternative].id
            filter.dispatchEvent(new Event('input',{bubbles:true}))
            """)
        try await check("搜索真实模型 ID", "document.activeElement.id==='modelSearch' && fits() && !!document.querySelector('[data-model=\"'+alternative+'\"]:not([hidden])')")
        try await run("tap('[data-model=\"'+alternative+'\"]')")
        try await check("模型和该模型支持的档位", """
            ready() && !!c().settings?.model && c().settings.model===c().options.model.choices[alternative].id &&
            c().options.model.value===c().settings.model && c().options.effort.choices.length>0 &&
            document.querySelectorAll('.power [role=radio]').length===c().options.effort.choices.length
            """)
        try await run("document.querySelector('.power [role=radio]').click()")
        try await check("预选未派单", "ready() && !!c().settings?.effort && c().settings.effort===c().options.effort.value && !c().session && !c().task")
        try await run("""
            const speedStops=Array.from(panel.querySelectorAll('.power [role=radio]'))
            if(speedStops.length<2)throw Error('需要两个推理档位')
            window.lastStop=c().options.effort.choices[+speedStops.at(-1).dataset.level].id
            speedStops.at(-1).click()
            speedStops[0].click()
            speedStops.at(-1).click()
            """)
        try await check("连续快速调档保留最后一次选择", """
            ready() && !saving(c()) && c().options.effort.value===lastStop &&
            c().settings.effort===lastStop && !c().session && !c().task && !$('#send').disabled
            """)
        try await check("最高档和滑杆最右端一致", """
            Math.abs(panel.querySelector('.dialKnob').offsetLeft-panel.querySelector('.trackRail').offsetWidth)<=1 &&
            panel.querySelector('#currentPower').textContent===panel.querySelector('[aria-checked=true]').ariaLabel &&
            !panel.querySelector('[data-pick=restore]').disabled
            """)
        try await run("key(panel,'ArrowLeft')")
        try await check("方向键预览不会写入设置", """
            document.activeElement.matches('.effortScale button') &&
            panel.querySelector('#currentPower').textContent===document.activeElement.ariaLabel &&
            document.activeElement.ariaChecked==='false' && c().settings.effort===lastStop &&
            !c().session && !c().task
            """)
        try await run("tap('[data-pick=details]');tap('[data-pick=connect]')")
        try await check("真实会话回读模型与档位", """
            ready() && !!c().session && !c().options.catalog && c().settings.model===c().options.model.value &&
            c().settings.effort===c().options.effort.value && !c().task
            """)
        try await run("key(panel,'Escape')")
        try await check("收起并恢复输入", "!picker && document.activeElement===input && input.selectionStart===2 && input.value==='只读检查' && single==='codex'")
        try await run("""
            tap('[data-act=new]');tap('[data-act=manual]')
            window.job=document.getElementById('job-codex'); job.value='检查测试入口'
            tap('.planOption[data-a=codex]')
            """)
        try await check("分工不替换草稿", "fits() && modal.open && dialog==='plan' && picker?.source==='plan' && job.isConnected")
        try await run("tap('[data-pick=details]');tap('[data-pick=account]');tap('[data-act=backSettings]');key(panel,'Escape')")
        try await check("账号返回分工", "modal.open && !picker && dialog==='plan' && job.isConnected && job.value==='检查测试入口' && !lanes.some(r=>r.task)")
        try await run("""
            tap('#modal [data-act=close]')
            window.original={...c().settings}
            tap('#add-here')
            document.getElementById('member-cli').value='codex'
            document.getElementById('member-name').value='测试成员'
            tap('#save-member')
            """)
        try await check("同一 CLI 多开", "!modal.open && lanes.some(r=>r.name==='测试成员' && r.cli==='codex')")
        try await run("""
            window.second=()=>lanes.find(r=>r.name==='测试成员')
            tap('#lane-'+second().agent+' [data-act=configure]')
            """)
        try await check("独立模型菜单", "picker?.agent===second().agent && !!second().options?.catalog && !second().configuring && !second().settings?.model")
        try await run("tap('.modelJump');tap('.pickRow[data-model]')")
        try await check("独立设置与收件人", """
            !second().configuring && !!second().settings?.model && c().settings.model===original.model &&
            c().settings.effort===original.effort && single==='codex' && input.value==='只读检查' && !lanes.some(r=>r.task)
            """)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        model.autoSpeak = false
        let view = NSHostingView(rootView: Workspace(model: model))
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 935, height: 610),
                          styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        web = board(in: view)
        model.boot()
        Task {
            var result: Int32 = 0
            do {
                if CommandLine.arguments.contains("--latency") {
                    try await timings(cold: CommandLine.arguments.contains("--cold"))
                } else { try await exercise() }
            }
            catch { print("FAIL", error); result = 1 }
            model.closing = true
            model.send("quit")
            for _ in 0..<100 where model.ready { try? await Task.sleep(nanoseconds: 50_000_000) }
            exit(result)
        }
    }
}
