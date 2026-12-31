import AppKit
import SwiftUI

@main @MainActor final class CodeCue:NSObject, NSApplicationDelegate,NSWindowDelegate {
    let model=Model()
    var panel:NSWindow!
    var status:NSStatusItem!
    static func main(){
        let app=NSApplication.shared
        let delegate=CodeCue()
        app.delegate=delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate){app.run()}
    }
    func applicationDidFinishLaunching(_ notification:Notification) {
        // Use the bundled artwork directly, including after an in-place upgrade.
        if let url=Bundle.main.url(forResource:"CodeCue",withExtension:"icns"),
           let mark=NSImage(contentsOf:url) {
            NSApp.applicationIconImage=mark
            NSApp.dockTile.display()
        }
        let menu=NSMenu()
        let main=menu.addItem(withTitle:"CodeCue",action:nil,keyEquivalent:"")
        let appMenu=NSMenu()
        main.submenu=appMenu
        appMenu.addItem(withTitle:"显示 CodeCue",action:#selector(showPanel),keyEquivalent:"1").target=self
        appMenu.addItem(withTitle:"隐藏 CodeCue",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        appMenu.addItem(withTitle:"停止画面共享",action:#selector(stopScreen),keyEquivalent:"").target=self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle:"退出 CodeCue",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let edit=NSMenu(title:"编辑")
        menu.addItem(withTitle:"编辑",action:nil,keyEquivalent:"").submenu=edit
        for (title,action,key) in [("撤销","undo:","z"),("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")]{
            edit.addItem(withTitle:title,action:Selector(action),keyEquivalent:key)
        }
        let window=NSMenu(title:"窗口")
        menu.addItem(withTitle:"窗口",action:nil,keyEquivalent:"").submenu=window
        window.addItem(withTitle:"关闭",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        window.addItem(withTitle:"最小化",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
        NSApp.mainMenu=menu
        let view=NSHostingView(rootView:Workspace(model:model))
        let bar:NSWindow.StyleMask=[.titled,.closable,.miniaturizable,.resizable]
        panel=NSWindow(contentRect:NSRect(x:0,y:0,width:1280,height:800),styleMask:bar,backing:.buffered,defer:false)
        panel.isReleasedWhenClosed=false
        panel.title="CodeCue"
        panel.titleVisibility = .hidden
        panel.appearance=NSAppearance(named:.aqua)
        panel.contentView=view
        panel.minSize=NSSize(width:935,height:640)
        panel.delegate=self
        panel.center()
        if let index = CommandLine.arguments.firstIndex(of:"--preview") {
            guard index+1 < CommandLine.arguments.count else {
                print("请在 --preview 后指定 PNG 路径。")
                NSApp.terminate(nil)
                return
            }
            let file = URL(fileURLWithPath:CommandLine.arguments[index+1])
            view.layoutSubtreeIfNeeded()
            model.boot()
            DispatchQueue.main.asyncAfter(deadline:.now()+3){
                Workspace.snapshot(in: view, to: file) { result in
                    if case .failure(let error) = result { print("预览保存失败 \(error.localizedDescription)") }
                    print("engine \(self.model.ready)   \(self.model.agents.compactMapValues{$0.version})")
                    NSApp.terminate(nil)
                }
            }
            return
        }
        status=NSStatusBar.system.statusItem(withLength:NSStatusItem.squareLength)
        status.button?.image=cueMark(template:true)
        status.button?.target=self
        status.button?.action=#selector(showPanel)
        status.button?.toolTip="CodeCue"
        model.boot()
        showPanel()
    }
    @objc func showPanel(){
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
    }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool)->Bool{
        showPanel();return true
    }
    @objc func stopScreen(){model.stopSharing()}
    func applicationDidHide(_ notification:Notification){model.stopSharing()}
    func windowWillMiniaturize(_ notification:Notification){model.stopSharing()}
    func windowWillClose(_ notification:Notification){model.stopVoice()}
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply{
        if model.busy && model.ready {
            let prompt=NSAlert()
            prompt.messageText="仍有任务在执行"
            prompt.informativeText="关闭窗口可以保留后台任务。退出 CodeCue 将请求停止任务，已经写入的修改会保留。"
            prompt.addButton(withTitle:"继续运行")
            prompt.addButton(withTitle:"停止并退出")
            if prompt.runModal() == .alertFirstButtonReturn {return .terminateCancel}
        }
        model.closing=true
        model.stopVoice()
        model.send("quit")
        return .terminateNow
    }
}
