import AppKit
import Combine
import SwiftUI
import WebKit

@MainActor
struct Workspace: View {
    @ObservedObject var model: Model

    var body: some View {
        BoardView(model: model)
            .sheet(isPresented: $model.settings) { Preferences(m: model) }
    }

    static func snapshot(in root: NSView, to url: URL,
                         completion: @escaping (Result<Void, Error>) -> Void) {
        func findBoard(_ view: NSView) -> WKWebView? {
            if let board = view as? WKWebView { return board }
            for child in view.subviews {
                if let board = findBoard(child) { return board }
            }
            return nil
        }
        root.layoutSubtreeIfNeeded()
        guard let board = findBoard(root) else {
            completion(.failure(CocoaError(.fileNoSuchFile)))
            return
        }
        board.takeSnapshot(with: nil) { image, error in
            guard let data = image?.tiffRepresentation,
                  let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]) else {
                completion(.failure(error ?? CocoaError(.fileWriteUnknown)))
                return
            }
            completion(Result { try png.write(to: url, options: .atomic) })
        }
    }
}

@MainActor
private struct BoardView: NSViewRepresentable {
    @ObservedObject var model: Model

    func makeCoordinator() -> Coordinator { Coordinator(model) }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(context.coordinator, name: "codecue")
        let board = WKWebView(frame: .zero, configuration: config)
        context.coordinator.attach(board)
        return board
    }

    func updateNSView(_ board: WKWebView, context: Context) {
        context.coordinator.sendState()
    }

    static func dismantleNSView(_ board: WKWebView, coordinator: Coordinator) {
        coordinator.detach()
        board.navigationDelegate = nil
        board.configuration.userContentController.removeScriptMessageHandler(forName: "codecue")
        board.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private let model: Model
        private let page = Bundle.main.url(forResource: "Workspace", withExtension: "html")
        private weak var board: WKWebView?
        private var ready = false
        private var audio: AnyCancellable?
        private var keyboard: Any?

        init(_ model: Model) { self.model = model }

        func attach(_ board: WKWebView) {
            self.board = board
            board.navigationDelegate = self
            guard let page else {
                showError("找不到 Workspace.html，请重新安装 CodeCue。")
                return
            }
            // Voice publishes independently. Meter updates must never rebuild the task history.
            audio = model.voice.objectWillChange
                .throttle(for: .milliseconds(50), scheduler: RunLoop.main, latest: true)
                .sink { [weak self] _ in self?.sendAudio() }
            keyboard = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                self?.handleShortcut(event) == true ? nil : event
            }
            board.loadFileURL(page, allowingReadAccessTo: page)
        }

        func detach() {
            if let keyboard { NSEvent.removeMonitor(keyboard) }
            keyboard = nil
            audio = nil
            board = nil
            ready = false
        }

        private func handleShortcut(_ event: NSEvent) -> Bool {
            guard let board, let window = board.window, event.window === window,
                  window.isKeyWindow, window.attachedSheet == nil, !model.settings else { return false }
            let modifiers = event.modifierFlags.intersection([.command, .option, .shift, .control])
            switch (modifiers, event.charactersIgnoringModifiers?.lowercased()) {
            case (.command, "n"): board.evaluateJavaScript("window.newTask()")
            case (.command, "k"): board.evaluateJavaScript("window.finder()")
            case (.command, "o"): model.pick()
            case (.command, ","): model.settings = true
            case ([.shift, .command], "m"): if !event.isARepeat { model.toggleMic() }
            default: return false // Let WebKit and the AppKit edit menu handle cut, copy and paste.
            }
            return true
        }

        private func isWorkspace(_ url: URL?) -> Bool {
            guard let url, url.isFileURL, let page else { return false }
            return url.standardizedFileURL == page.standardizedFileURL
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let local = action.targetFrame?.isMainFrame == true && isWorkspace(action.request.url)
            decisionHandler(local && action.navigationType != .linkActivated ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            ready = false
        }

        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage) {
            guard message.webView === board, message.frameInfo.isMainFrame,
                  isWorkspace(message.frameInfo.request.url),
                  let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
            if type == "ready" { pageReady() }
            else if ready { model.boardMessage(body) }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if isWorkspace(webView.url) { pageReady() }
        }

        private func pageReady() {
            guard !ready else { return }
            ready = true
            sendState()
        }

        func sendState() {
            guard ready, let board else { return }
            board.callAsyncJavaScript("window.receiveState(data)", arguments: ["data": model.boardState()],
                                      in: nil, in: .page, completionHandler: nil)
            sendAudio()
        }

        private func sendAudio() {
            guard ready, let board else { return }
            board.callAsyncJavaScript("window.receiveAudio(data)", arguments: ["data": model.boardAudio()],
                                      in: nil, in: .page, completionHandler: nil)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            model.stopSharing()
            ready = false
            if let page { webView.loadFileURL(page, allowingReadAccessTo: page) }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            showError(error.localizedDescription)
        }

        private func showError(_ message: String) {
            guard let board else { return }
            let label = NSTextField(labelWithString: message)
            label.translatesAutoresizingMaskIntoConstraints = false
            board.addSubview(label)
            NSLayoutConstraint.activate([
                label.centerXAnchor.constraint(equalTo: board.centerXAnchor),
                label.centerYAnchor.constraint(equalTo: board.centerYAnchor)
            ])
        }
    }
}
