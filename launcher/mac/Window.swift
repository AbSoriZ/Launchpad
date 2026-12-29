// LaunchpadWindow: the Mac host of Launchpad. It draws Launchpad's window with WebKit, the engine that is part of
// macOS, so no other browser is needed. It keeps the host contract written at the top of launcher/Launcher.cs:
//   LaunchpadWindow <node> <app.mjs>   runs the app with LAUNCHPAD_HOST=<own process id>, waits for its line
//                                      @window {"url": "..."} and shows that page. Closing the window ends the app.
//   LaunchpadWindow --render           no window on screen: a page for the exporter, driven over stdin and stdout
//                                      (one JSON object per line; canvas-player/tools/webkit-driver.cjs is the other end).
// Build: sh launcher/mac/build.sh (Apple's command line tools). The built program is kept in the repository
// because releases are packed on a system that cannot compile it.
import Cocoa
import WebKit

// The folder window, asked for by the app's own pages: window.webkit.messageHandlers.lpChooseFolder.postMessage({from, title})
// answers {folder} ("" when cancelled). It opens at once as a sheet, where a helper program took seconds to start.
final class FolderChooser: NSObject, WKScriptMessageHandlerWithReply {
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
    let host = message.frameInfo.securityOrigin.host
    guard message.frameInfo.isMainFrame, host == "127.0.0.1" || host == "localhost" else { return replyHandler(nil, "Not allowed") }
    let ask = message.body as? [String: Any] ?? [:]
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.allowsMultipleSelection = false
    panel.canCreateDirectories = true
    panel.prompt = "Choose"
    if let title = ask["title"] as? String, !title.isEmpty { panel.message = title }
    var from = ask["from"] as? String ?? ""
    var dir: ObjCBool = false
    while !from.isEmpty && from != "/" && !(FileManager.default.fileExists(atPath: from, isDirectory: &dir) && dir.boolValue) {
      from = (from as NSString).deletingLastPathComponent
    }
    if !from.isEmpty && from != "/" { panel.directoryURL = URL(fileURLWithPath: from, isDirectory: true) }
    let done: (NSApplication.ModalResponse) -> Void = { replyHandler(["folder": $0 == .OK ? (panel.url?.path ?? "") : ""], nil) }
    if let window = message.webView?.window { panel.beginSheetModal(for: window, completionHandler: done) } else { panel.begin(completionHandler: done) }
  }
}
let folderChooser = FolderChooser()

func configuration() -> WKWebViewConfiguration {
  let c = WKWebViewConfiguration()
  c.userContentController.addScriptMessageHandler(folderChooser, contentWorld: .page, name: "lpChooseFolder")
  c.mediaTypesRequiringUserActionForPlayback = []   // sound without a click first, as in the app-mode browser window
  if #available(macOS 12.3, *) { c.preferences.isElementFullscreenEnabled = true }
  return c
}

// ---------------------------------------------------------------- the window

final class Page: NSObject, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
  let window: NSWindow
  let web: WKWebView
  let main: Bool
  weak var host: Host?
  var watch: NSKeyValueObservation?

  init(host: Host, config: WKWebViewConfiguration, size: NSSize, main: Bool) {
    self.host = host
    self.main = main
    web = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: config)
    window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
    window.isReleasedWhenClosed = false
    window.title = "Launchpad"
    window.minSize = NSSize(width: 480, height: 320)
    window.contentView = web
    window.delegate = self
    window.center()
    if main { window.setFrameAutosaveName("LaunchpadMain") }
    web.uiDelegate = self
    web.navigationDelegate = self
    watch = web.observe(\.title) { [weak self] v, _ in self?.window.title = (v.title ?? "").isEmpty ? "Launchpad" : v.title! }
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if main { NSApp.terminate(nil); return false }
    return true
  }
  func windowWillClose(_ note: Notification) { if !main { host?.forget(self) } }
  func webViewDidClose(_ webView: WKWebView) { window.performClose(nil) }

  // Pop-ups (a monitor or panel in its own window) get windows of their own; other sites open in the browser.
  func webView(_ webView: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction,
               windowFeatures f: WKWindowFeatures) -> WKWebView? {
    guard let host = host else { return nil }
    if let url = action.request.url, !host.own(url) { NSWorkspace.shared.open(url); return nil }
    let size = NSSize(width: f.width?.doubleValue ?? 980, height: f.height?.doubleValue ?? 620)
    let page = Page(host: host, config: config, size: size, main: false)
    if let x = f.x?.doubleValue, let y = f.y?.doubleValue, let screen = NSScreen.main {
      page.window.setFrameTopLeftPoint(NSPoint(x: x, y: screen.frame.maxY - y))
    }
    host.pages.append(page)
    page.window.makeKeyAndOrderFront(nil)
    return page.web
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, preferences: WKWebpagePreferences,
               decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void) {
    guard let url = action.request.url, let host = host else { return decisionHandler(.cancel, preferences) }
    if #available(macOS 11.3, *), action.shouldPerformDownload { return decisionHandler(.download, preferences) }
    if host.own(url) { return decisionHandler(.allow, preferences) }
    if url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto" { NSWorkspace.shared.open(url) }
    decisionHandler(.cancel, preferences)
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let http = response.response as? HTTPURLResponse
    let attached = (http?.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased().hasPrefix("attachment")
    if #available(macOS 11.3, *), attached || !response.canShowMIMEType { return decisionHandler(.download) }
    decisionHandler(.allow)
  }

  @available(macOS 11.3, *)
  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  @available(macOS 11.3, *)
  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
  @available(macOS 11.3, *)
  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                completionHandler: @escaping (URL?) -> Void) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    panel.beginSheetModal(for: window) { r in
      guard r == .OK, let url = panel.url else { return completionHandler(nil) }
      try? FileManager.default.removeItem(at: url)   // the panel already asked about replacing it
      completionHandler(url)
    }
  }
  @available(macOS 11.3, *)
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    if (error as NSError).code == NSURLErrorCancelled { return }
    say("The file could not be saved.", error.localizedDescription)
  }

  func webView(_ webView: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = p.allowsMultipleSelection
    panel.canChooseDirectories = p.allowsDirectories
    panel.canChooseFiles = true
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  func say(_ title: String, _ text: String, cancel: Bool = false, field: NSTextField? = nil, then: ((Bool) -> Void)? = nil) {
    let a = NSAlert()
    a.messageText = title
    a.informativeText = text
    a.addButton(withTitle: "OK")
    if cancel { a.addButton(withTitle: "Cancel") }
    if let field = field { a.accessoryView = field; a.window.initialFirstResponder = field }
    a.beginSheetModal(for: window) { then?($0 == .alertFirstButtonReturn) }
  }
  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping () -> Void) {
    say("Launchpad", message) { _ in completionHandler() }
  }
  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping (Bool) -> Void) {
    say("Launchpad", message, cancel: true, then: completionHandler)
  }
  func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
    field.stringValue = defaultText ?? ""
    say("Launchpad", prompt, cancel: true, field: field) { completionHandler($0 ? field.stringValue : nil) }
  }
  @available(macOS 12.0, *)
  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
               type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(host?.own(frame.request.url) == true ? .grant : .deny)
  }
}

final class Host: NSObject, NSApplicationDelegate {
  let node: String, app: String
  var pages: [Page] = []
  var home: URL?
  var child: Process?
  var buffer = ""

  init(node: String, app: String) { self.node = node; self.app = app }

  func own(_ url: URL?) -> Bool {
    guard let url = url else { return false }
    if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { return true }
    return url.host == home?.host && url.port == home?.port
  }
  func forget(_ page: Page) { pages.removeAll { $0 === page } }

  func applicationDidFinishLaunching(_ note: Notification) {
    menus()
    let p = Process()
    p.executableURL = URL(fileURLWithPath: node)
    p.arguments = [app]
    var env = ProcessInfo.processInfo.environment
    env["LAUNCHPAD_HOST"] = String(ProcessInfo.processInfo.processIdentifier)
    env["LAUNCHPAD_WEBKIT"] = Bundle.main.executablePath ?? CommandLine.arguments[0]
    p.environment = env
    let out = Pipe()
    p.standardOutput = out   // only the @window line matters; the rest is read and dropped so the pipe never fills
    out.fileHandleForReading.readabilityHandler = { [weak self] h in
      let text = String(decoding: h.availableData, as: UTF8.self)
      if text.isEmpty { h.readabilityHandler = nil; return }
      DispatchQueue.main.async { self?.read(text) }
    }
    p.terminationHandler = { [weak self] p in DispatchQueue.main.async { self?.ended(p.terminationStatus) } }
    do { try p.run() } catch { return stop("Launchpad could not start Node.js.\n\n" + error.localizedDescription) }
    child = p
  }

  func read(_ text: String) {
    guard home == nil else { return }
    buffer += text
    for line in buffer.split(separator: "\n") where line.hasPrefix("@window ") {
      guard let data = line.dropFirst(8).data(using: .utf8),
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let text = json["url"] as? String, let url = URL(string: text) else { continue }
      home = url
      let page = Page(host: self, config: configuration(), size: NSSize(width: 1560, height: 960), main: true)
      pages.append(page)
      page.web.load(URLRequest(url: url))
      page.window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
  }

  /** The app ended. Before a window opened, its code says why; after, a restart's old process ending is normal. */
  func ended(_ code: Int32) {
    if home != nil { return }
    if code == 2 { return stop("Another program is using the port Launchpad needs (4477), so it could not start.\n\nClose that program and open Launchpad again.") }
    let log = NSHomeDirectory() + "/Library/Application Support/Launchpad/app-window.log"
    stop(code == 0 ? nil : "Launchpad stopped because of an error. Details are in:\n" + log)
  }
  func stop(_ text: String?) {
    if let text = text {
      let a = NSAlert()
      a.alertStyle = .critical
      a.messageText = "Launchpad"
      a.informativeText = text
      a.runModal()
    }
    NSApp.terminate(nil)
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { home != nil }
  // The app watches this process and ends by itself when it is gone (app.mjs, endWithWindow).
  func applicationWillTerminate(_ note: Notification) { if home == nil, let c = child, c.isRunning { c.terminate() } }

  func menus() {
    let bar = NSMenu()
    func add(_ title: String, _ items: [(String, Selector?, String, NSEvent.ModifierFlags)]) -> NSMenu {
      let menu = NSMenu(title: title)
      for (name, action, key, flags) in items {
        if name == "-" { menu.addItem(.separator()); continue }
        let item = menu.addItem(withTitle: name, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = flags
      }
      let top = NSMenuItem()
      top.submenu = menu
      bar.addItem(top)
      return menu
    }
    let cmd: NSEvent.ModifierFlags = [.command]
    _ = add("Launchpad", [("Hide Launchpad", #selector(NSApplication.hide(_:)), "h", cmd),
                          ("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
                          ("-", nil, "", []), ("Quit Launchpad", #selector(NSApplication.terminate(_:)), "q", cmd)])
    // The page sees each shortcut first (the timeline's own cut, copy, paste and undo); these act in text fields.
    _ = add("Edit", [("Undo", Selector(("undo:")), "z", cmd), ("Redo", Selector(("redo:")), "z", [.command, .shift]), ("-", nil, "", []),
                     ("Cut", #selector(NSText.cut(_:)), "x", cmd), ("Copy", #selector(NSText.copy(_:)), "c", cmd),
                     ("Paste", #selector(NSText.paste(_:)), "v", cmd), ("Select All", #selector(NSText.selectAll(_:)), "a", cmd)])
    _ = add("View", [("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])])
    NSApp.windowsMenu = add("Window", [("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m", cmd),
                                       ("Zoom", #selector(NSWindow.performZoom(_:)), "", []),
                                       ("Close", #selector(NSWindow.performClose(_:)), "w", cmd)])
    NSApp.mainMenu = bar
  }
}

// ---------------------------------------------------------------- the exporter's page

/** A page nobody looks at, told what to do one JSON line at a time. */
final class Renderer: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
  var window: NSWindow!
  var web: WKWebView!
  var config = configuration()
  var pending: [Int: (Any?, String?) -> Void] = [:]   // calls from the page that wait for the exporter's answer
  var calls = 0
  var loading: Int?
  var buffer = Data()
  let out = FileHandle.standardOutput

  func send(_ object: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
    data.append(10)
    out.write(data)
  }

  func applicationDidFinishLaunching(_ note: Notification) {
    config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "lp")
    // What a page cannot be asked afterwards: its errors, and files that failed to load.
    let report = """
    (() => { const tell = (kind, text) => { try { webkit.messageHandlers.lp.postMessage({ event: kind, text: String(text).slice(0, 600) }); } catch (e) {} };
      addEventListener('error', (e) => { const t = e.target; if (t && t !== window && (t.src || t.href)) tell('resource', (t.tagName || '').toLowerCase() + ' ' + (t.src || t.href)); else tell('pageerror', e.message || e.error); }, true);
      addEventListener('unhandledrejection', (e) => tell('pageerror', (e.reason && (e.reason.stack || e.reason.message)) || e.reason));
      const was = console.error; console.error = function () { tell('console', Array.prototype.join.call(arguments, ' ')); return was.apply(console, arguments); };
    })();
    """
    config.userContentController.addUserScript(WKUserScript(source: report, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    let frame = NSRect(x: 0, y: 0, width: 640, height: 360)
    web = WKWebView(frame: frame, configuration: config)
    web.navigationDelegate = self
    // On screen in name only: a page in a window that is hidden or off screen is slowed down by the system.
    window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = web
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    window.level = .normal
    window.orderFrontRegardless()
    FileHandle.standardInput.readabilityHandler = { [weak self] h in
      let data = h.availableData
      DispatchQueue.main.async { if data.isEmpty { exit(0) } else { self?.read(data) } }
    }
    send(["event": "ready"])
  }

  func read(_ data: Data) {
    buffer.append(data)
    while let at = buffer.firstIndex(of: 10) {
      let line = buffer.subdata(in: buffer.startIndex..<at)
      buffer.removeSubrange(buffer.startIndex...at)
      if let m = try? JSONSerialization.jsonObject(with: line) as? [String: Any] { handle(m) }
    }
  }

  func handle(_ m: [String: Any]) {
    let id = m["id"] as? Int ?? 0
    switch m["op"] as? String {
    case "expose":   // window[name](...) in the page asks the exporter and gives back its answer
      let name = m["name"] as? String ?? ""
      let js = "window[\(quoted(name))] = (...args) => webkit.messageHandlers.lp.postMessage({ name: \(quoted(name)), args: JSON.stringify(args) }).then((r) => r === undefined || r === null ? undefined : JSON.parse(r));"
      config.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
      send(["id": id, "ok": true])
    case "goto":
      guard let url = URL(string: m["url"] as? String ?? "") else { return send(["id": id, "ok": false, "error": "invalid address"]) }
      loading = id
      web.load(URLRequest(url: url))
    case "eval":   // body: the inside of an async function; its result comes back as JSON text
      web.callAsyncJavaScript(m["body"] as? String ?? "", arguments: [:], in: nil, in: .page) { [weak self] result in
        switch result {
        case .success(let value): self?.send(["id": id, "ok": true, "value": value as? String ?? NSNull()])
        case .failure(let error):
          let info = (error as NSError).userInfo
          self?.send(["id": id, "ok": false, "error": (info["WKJavaScriptExceptionMessage"] as? String) ?? error.localizedDescription])
        }
      }
    case "reply":
      guard let call = m["call"] as? Int, let done = pending.removeValue(forKey: call) else { return }
      if m["ok"] as? Bool == true { done(m["value"] as? String, nil) } else { done(nil, m["error"] as? String ?? "failed") }
    case "close": exit(0)
    default: send(["id": id, "ok": false, "error": "unknown request"])
    }
  }
  func quoted(_ s: String) -> String { String(decoding: try! JSONSerialization.data(withJSONObject: [s]), as: UTF8.self).dropFirst().dropLast().description }

  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
    guard let body = message.body as? [String: Any] else { return replyHandler(nil, "invalid message") }
    if let event = body["event"] as? String { send(["event": event, "text": body["text"] as? String ?? ""]); return replyHandler(nil, nil) }
    calls += 1
    pending[calls] = replyHandler
    send(["event": "call", "call": calls, "name": body["name"] as? String ?? "", "args": body["args"] as? String ?? "[]"])
  }

  func loaded(_ error: String?) {
    guard let id = loading else { return }
    loading = nil
    send(error == nil ? ["id": id, "ok": true] : ["id": id, "ok": false, "error": error!])
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded(nil) }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { loaded(error.localizedDescription) }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { loaded(error.localizedDescription) }
  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    if response.isForMainFrame, let http = response.response as? HTTPURLResponse, http.statusCode >= 400 {
      send(["event": "resource", "text": "document " + String(http.statusCode)])
    }
    decisionHandler(.allow)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { send(["event": "pageerror", "text": "the page's process ended"]); exit(1) }
}

// ---------------------------------------------------------------- start

let arguments = CommandLine.arguments
let application = NSApplication.shared
var delegate: NSApplicationDelegate
if arguments.count == 2 && arguments[1] == "--render" {
  delegate = Renderer()
  application.setActivationPolicy(.accessory)
} else if arguments.count == 3 {
  delegate = Host(node: arguments[1], app: arguments[2])
  application.setActivationPolicy(.regular)
} else {
  FileHandle.standardError.write("usage: LaunchpadWindow <node> <app.mjs> | --render\n".data(using: .utf8)!)
  exit(64)
}
application.delegate = delegate
application.run()
