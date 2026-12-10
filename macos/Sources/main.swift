import AppKit
import UniformTypeIdentifiers
import WebKit
import Foundation

// Naon desktop shell.
//
// Wraps the production web build in a WKWebView and serves it from an embedded
// loopback HTTP server, so the app runs offline with a double-click: no
// terminal, no manually started local server, no browser chrome.

private let smokeTestEnabled = ProcessInfo.processInfo.environment["LUMINA_SMOKE_TEST"] == "1"

private func printLine(_ message: String) {
    FileHandle.standardOutput.write(Data((message + "\n").utf8))
    fflush(stdout)
}

/// Forwards page console output to the native process so the smoke test can
/// detect JavaScript errors.
private let consoleHookSource = """
(function () {
  if (window.__consoleHooked) { return; }
  window.__consoleHooked = true;
  function send(level, text) {
    try {
      window.webkit.messageHandlers.console.postMessage(
        JSON.stringify({ level: level, text: String(text) })
      );
    } catch (e) {}
  }
  function stringify(value) {
    if (typeof value === 'string') { return value; }
    try { return JSON.stringify(value); } catch (e) { return String(value); }
  }
  ['log', 'info', 'warn', 'error'].forEach(function (level) {
    var original = console[level] ? console[level].bind(console) : null;
    console[level] = function () {
      var text = Array.prototype.map.call(arguments, stringify).join(' ');
      if (level === 'error' || level === 'warn') { send(level, text); }
      if (original) { original.apply(null, arguments); }
    };
  });
  window.addEventListener('error', function (event) {
    send('error', (event.message || 'error') + ' @ ' + event.filename + ':' + event.lineno);
  });
  window.addEventListener('unhandledrejection', function (event) {
    send('error', 'unhandledrejection: ' + stringify(event.reason));
  });
})();
"""

/// Runs inside the page and posts a JSON health report back to the app.
private let smokeProbeSource = """
// `void` keeps the completion value undefined — WKWebView rejects promise results.
void (async function () {
  const result = { url: location.href, readyState: document.readyState, title: document.title };
  try {
    result.rootChildren = document.getElementById('root').childElementCount;
  } catch (e) { result.rootChildren = -1; }
  try {
    const dbs = await indexedDB.databases();
    result.databases = dbs.map(d => (d.name || '?') + '@' + (d.version || 0));
  } catch (e) { result.databases = 'ERR ' + e; }
  try {
    result.speech = typeof speechSynthesis !== 'undefined';
  } catch (e) { result.speech = 'ERR ' + e; }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    result.serviceWorker = !!reg;
  } catch (e) { result.serviceWorker = 'ERR ' + e; }

  // Wait for the app to create its local database.
  const openDb = () => new Promise((resolve, reject) => {
    const request = indexedDB.open('LuminaReaderDB');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const countStore = (db, store) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const request = tx.objectStore(store).count();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let books = -1;
  let vocabulary = -1;
  let appearances = -1;
  let withSource = -1;
  const deadline = Date.now() + 8000;
  try {
    while (Date.now() < deadline) {
      const db = await openDb();
      try {
        books = await countStore(db, 'books');
        vocabulary = await countStore(db, 'vocabulary');
        // Training scope diagnostics: linkage between words and library items.
        const aReq = db.transaction('appearances', 'readonly').objectStore('appearances').count();
        appearances = await new Promise((resolve) => { aReq.onsuccess = () => resolve(aReq.result); aReq.onerror = () => resolve('ERR ' + aReq.error); });
        const vAll = db.transaction('vocabulary', 'readonly').objectStore('vocabulary').getAll();
        const vocabRows = await new Promise((resolve) => { vAll.onsuccess = () => resolve(vAll.result || []); vAll.onerror = () => resolve('ERR ' + vAll.error); });
        if (Array.isArray(vocabRows)) {
          withSource = vocabRows.filter(v => Array.isArray(v.sourceBooks) && v.sourceBooks.length > 0).length;
        } else {
          withSource = vocabRows;
        }
      } finally {
        db.close();
      }
      if (books >= 0 && vocabulary >= 0) { break; }
      await new Promise(r => setTimeout(r, 400));
    }
  } catch (e) {
    books = 'ERR ' + e;
    vocabulary = 'ERR ' + e;
  }
  result.books = books;
  result.vocabulary = vocabulary;
  result.appearances = appearances;
  result.vocabWithSource = withSource;

  // Diagnostics for the PDF pipeline
  try {
    result.pageApis = JSON.stringify({
      iterator: typeof Iterator,
      promiseTry: typeof Promise.try,
      withResolvers: typeof Promise.withResolvers,
      urlParse: typeof URL.parse,
      worker: typeof Worker,
    });
  } catch (e) { result.pageApis = 'ERR ' + e; }
  // Capture the raw worker-side error BEFORE pdf.js wraps it via wrapReason,
  // so WebKit-specific failures keep their original stack trace.
  try {
    if (!window.__pdfTryPatched && typeof Promise.try === 'function') {
      window.__pdfTryPatched = true;
      const origTry = Promise.try.bind(Promise);
      Promise.try = function (fn) {
        const args = Array.prototype.slice.call(arguments, 1);
        return origTry.apply(Promise, [fn].concat(args)).catch(function (err) {
          if (!window.__pdfRawStack) {
            window.__pdfRawStack = String((err && err.stack) || err).slice(0, 900);
          }
          throw err;
        });
      };
    }
    window.addEventListener('unhandledrejection', function (ev) {
      if (!window.__pdfRawStack) {
        window.__pdfRawStack = 'UNHANDLED ' + String((ev.reason && ev.reason.stack) || ev.reason).slice(0, 900);
      }
    });
  } catch (e) {}
  // Does WebKit's structuredClone preserve the message envelope (with a
  // transfer list, exactly like LoopbackPort.postMessage does)?
  try {
    const mkEnv = () => {
      const u8 = new Uint8Array([1, 2, 3, 4]);
      return { env: { sourceName: 'a', targetName: 'b', action: 'GetDocRequest', callbackId: 7, data: { docId: 'd', data: u8, password: undefined } }, u8 };
    };
    let noT;
    try {
      const s = mkEnv();
      const c = structuredClone(s.env);
      noT = JSON.stringify({ hasData: 'data' in c, dataKeys: c.data ? Object.keys(c.data) : null, inner: c.data ? typeof c.data.data : null });
    } catch (e) { noT = 'THROW ' + e; }
    let withT;
    try {
      const s = mkEnv();
      const c = structuredClone(s.env, { transfer: [s.u8.buffer] });
      withT = JSON.stringify({ hasData: 'data' in c, dataKeys: c.data ? Object.keys(c.data) : null, inner: c.data ? typeof c.data.data : null, srcLen: s.u8.byteLength });
    } catch (e) { withT = 'THROW ' + e; }
    result.cloneTest = 'noTransfer=' + noT + ' | withTransfer=' + withT;
  } catch (e) { result.cloneTest = 'ERR ' + e; }
  // End-to-end PDF check: run a real pdf.js extraction (bundled worker included)
  // through the same code path the Import button uses.
  try {
    if (typeof window.__luminaExtractPdf !== 'function') {
      result.pdfExtract = 'hook missing';
    } else {
      const marker = 'Hello from the Lumina PDF smoke test';
      const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      ];
      const content = 'BT /F1 24 Tf 72 720 Td (' + marker + ') Tj ET\\n';
      objects.push('<< /Length ' + content.length + ' >>\\nstream\\n' + content + 'endstream');
      objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
      let pdf = '%PDF-1.4\\n';
      const offsets = [];
      objects.forEach((body, i) => {
        offsets.push(pdf.length);
        pdf += (i + 1) + ' 0 obj\\n' + body + '\\nendobj\\n';
      });
      const xrefStart = pdf.length;
      pdf += 'xref\\n0 ' + (objects.length + 1) + '\\n0000000000 65535 f \\n';
      offsets.forEach((o) => { pdf += String(o).padStart(10, '0') + ' 00000 n \\n'; });
      pdf += 'trailer\\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\\nstartxref\\n' + xrefStart + '\\n%%EOF\\n';
      const file = new File([pdf], 'smoke.pdf', { type: 'application/pdf' });
      const extracted = await window.__luminaExtractPdf(file);
      const text = String(extracted || '');
      result.pdfExtract = text.includes(marker) ? 'ok' : 'unexpected: ' + JSON.stringify(text.slice(0, 160));
    }
  } catch (e) { result.pdfExtract = 'ERR ' + ((e && e.name) ? (e.name + ': ' + e.message + ' | ') : '') + ((e && e.details) ? ('details: ' + e.details + ' | ') : '') + ((e && e.stack) ? String(e.stack).slice(0, 400) : e); }

  // Cross-launch persistence probe: the write run stores a marker in a scratch
  // IndexedDB database; a second app launch in verify mode reads it back.
  // This only runs when the smoke test passes LUMINA_PERSISTENCE_PROBE.
  try {
    const persistMode = new URLSearchParams(location.search).get('lumina_persist');
    if (persistMode === 'write' || persistMode === 'verify') {
      const outcome = await new Promise((resolve, reject) => {
        const request = indexedDB.open('LuminaProbeDB', 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('kv')) {
            request.result.createObjectStore('kv');
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const store = db.transaction('kv', persistMode === 'write' ? 'readwrite' : 'readonly').objectStore('kv');
          if (persistMode === 'write') {
            const tx = store.transaction;
            store.put({ ts: Date.now() }, 'marker');
            tx.oncomplete = () => { db.close(); resolve('written'); };
            tx.onerror = () => { db.close(); reject(tx.error); };
          } else {
            const get = store.get('marker');
            get.onsuccess = () => { db.close(); resolve(get.result ? 'ok' : 'missing'); };
            get.onerror = () => { db.close(); reject(get.error); };
          }
        };
      });
      result.persistence = persistMode + ':' + outcome;
    }
  } catch (e) { result.persistence = 'ERR ' + e; }

  try {
    result.pdfRaw = window.__pdfRawStack || null;
    window.webkit.messageHandlers.smoke.postMessage(JSON.stringify(result));
  } catch (e) {}
})();
"""

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private var window: NSWindow?
    private var webView: WKWebView?
    private var server: LocalServer?
    private var consoleProblems: [String] = []
    private var smokeFinished = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        if smokeTestEnabled {
            // Hard timeout so CI-style runs can never hang.
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self] in
                guard let self, !self.smokeFinished else { return }
                self.smokeFinished = true
                printLine("SMOKE_RESULT " + Self.json([
                    "ok": false, "error": "timed out waiting for the page to report"
                ]))
                exit(2)
            }
        }

        guard let webRoot = Bundle.main.resourceURL?.appendingPathComponent("web") else {
            fail("The bundled web build is missing (Contents/Resources/web).")
            return
        }
        guard FileManager.default.fileExists(atPath: webRoot.appendingPathComponent("index.html").path) else {
            fail("The bundled web build is missing index.html.")
            return
        }

        let server = LocalServer(webRoot: webRoot)
        do {
            let port = try server.start()
            self.server = server
            setUpMenu()
            setUpWindow(port: port)
            if smokeTestEnabled {
                printLine("SMOKE_INFO serving http://127.0.0.1:\(port)/")
            }
        } catch {
            fail("Could not start the embedded local server: \(error.localizedDescription)")
        }
    }

    func applicationSupportsSecureRestorableState(_ application: NSApplication) -> Bool { true }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // MARK: - UI

    private func setUpMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        appMenu.addItem(
            withTitle: "About Naon",
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: ""
        )
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "Hide Naon",
            action: #selector(NSApplication.hide(_:)),
            keyEquivalent: "h"
        )
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "Quit Naon",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "Edit")
        editItem.submenu = editMenu
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let viewItem = NSMenuItem()
        mainMenu.addItem(viewItem)
        let viewMenu = NSMenu(title: "View")
        viewItem.submenu = viewMenu
        let reloadItem = NSMenuItem(title: "Reload Page", action: #selector(reloadPage), keyEquivalent: "r")
        reloadItem.target = self
        viewMenu.addItem(reloadItem)
        viewMenu.addItem(.separator())
        viewMenu.addItem(
            withTitle: "Enter Full Screen",
            action: #selector(NSWindow.toggleFullScreen(_:)),
            keyEquivalent: "f"
        )

        let windowItem = NSMenuItem()
        mainMenu.addItem(windowItem)
        let windowMenu = NSMenu(title: "Window")
        windowItem.submenu = windowMenu
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")

        NSApp.mainMenu = mainMenu
    }

    @objc private func reloadPage() {
        webView?.reload()
    }

    private func setUpWindow(port: UInt16) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.userContentController.add(self, name: "console")
        configuration.userContentController.add(self, name: "smoke")
        configuration.userContentController.add(self, name: "saveFile")
        configuration.userContentController.addUserScript(
            WKUserScript(source: consoleHookSource, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsMagnification = true
        self.webView = webView

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1320, height: 880),
            styleMask: smokeTestEnabled
                ? [.titled, .miniaturizable, .resizable]
                : [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Naon"
        window.minSize = NSSize(width: 900, height: 600)
        window.contentView = webView
        window.center()
        window.makeFirstResponder(webView)
        self.window = window

        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        // Smoke mode flags the page so test-only hooks (e.g. the PDF parser
        // probe) are exposed; normal launches keep the plain URL.
        var smokeQuery = ""
        if let persistMode = ProcessInfo.processInfo.environment["LUMINA_PERSISTENCE_PROBE"], !persistMode.isEmpty {
            smokeQuery += "&lumina_persist=\(persistMode)"
        }
        let urlString = smokeTestEnabled
            ? "http://127.0.0.1:\(port)/?lumina_smoke=1\(smokeQuery)"
            : "http://127.0.0.1:\(port)/"
        guard let url = URL(string: urlString) else {
            fail("Invalid local server URL.")
            return
        }
        webView.load(URLRequest(url: url))
    }

    // MARK: - Navigation

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "mailto" {
            // "データを送信" opens the default mail app with a pre-filled draft.
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        } else if scheme == "http" || scheme == "https" {
            if url.host == "127.0.0.1" || url.host == "localhost" {
                decisionHandler(.allow)
            } else {
                // Anything external opens in the default browser.
                NSWorkspace.shared.open(url)
                decisionHandler(.cancel)
            }
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }

    /// `<input type="file">` (PDF/TXT book import, media import, settings
    /// import) does nothing in WKWebView unless the delegate presents a
    /// native open panel.
    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        // No `allowedContentTypes` filter: the panel previously allowed only
        // [.pdf, .plainText, .json], which greyed out video/audio files
        // (.mp4/.mp3/…) added with the media-learning feature. The web layer
        // validates the picked file's content itself.
        NSApp.activate(ignoringOtherApps: true)
        panel.begin { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    /// JavaScript dialogs need a delegate implementation in WKWebView —
    /// without it `window.confirm` silently resolves to `false`, so every
    /// delete button that asks for confirmation did nothing.
    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        completionHandler()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        let response = alert.runModal()
        completionHandler(response == .alertFirstButtonReturn)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = prompt
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        NSApp.activate(ignoringOtherApps: true)
        let response = alert.runModal()
        completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard smokeTestEnabled else { return }
        // Let React render and create its database before probing the page.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
            webView.evaluateJavaScript(smokeProbeSource) { _, error in
                if let error {
                    printLine("APP_ERROR smoke probe failed: \(error.localizedDescription)")
                    printLine("SMOKE_RESULT " + AppDelegate.json([
                        "ok": false, "error": "smoke probe failed: \(error.localizedDescription)"
                    ]))
                    exit(1)
                }
            }
        }
    }

    // MARK: - Script messages

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        switch message.name {
        case "saveFile":
            // { name, content } -> native save panel. Used by "データを送信"
            // when the share sheet is unavailable (macOS has no Web Share API).
            guard let body = message.body as? [String: Any],
                  let name = body["name"] as? String,
                  let content = body["content"] as? String else { break }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = name
            panel.allowedContentTypes = [.json]
            NSApp.activate(ignoringOtherApps: true)
            panel.begin { response in
                guard response == .OK, let destination = panel.url else { return }
                do {
                    try Data(content.utf8).write(to: destination)
                } catch {
                    let alert = NSAlert()
                    alert.alertStyle = .critical
                    alert.messageText = "Could not save the file"
                    alert.informativeText = error.localizedDescription
                    NSApp.activate(ignoringOtherApps: true)
                    alert.runModal()
                }
            }
        case "console":
            if let body = message.body as? String,
               let data = body.data(using: .utf8),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let level = json["level"] as? String,
               let text = json["text"] as? String {
                if level == "error" {
                    consoleProblems.append(text)
                }
                if smokeTestEnabled {
                    printLine("SMOKE_CONSOLE \(level): \(text)")
                }
            }
        case "smoke":
            guard !smokeFinished else { return }
            smokeFinished = true
            var payload: [String: Any] = [:]
            if let body = message.body as? String,
               let data = body.data(using: .utf8),
               let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                payload = json
            }
            payload["consoleErrors"] = consoleProblems
            payload["ok"] = Self.isHealthy(payload)
            printLine("SMOKE_RESULT " + Self.json(payload))
            exit(payload["ok"] as? Bool == true ? 0 : 1)
        default:
            break
        }
    }

    // MARK: - Smoke test helpers

    private static func isHealthy(_ payload: [String: Any]) -> Bool {
        let rootChildren = payload["rootChildren"] as? Int ?? -1
        let books = payload["books"] as? Int ?? -1
        let readyState = payload["readyState"] as? String ?? ""
        let errors = payload["consoleErrors"] as? [String] ?? []
        return rootChildren >= 1 && books >= 1 && readyState == "complete" && errors.isEmpty
    }

    private static func json(_ object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let string = String(data: data, encoding: .utf8) else {
            return "{\"ok\":false,\"error\":\"unserializable smoke result\"}"
        }
        return string
    }

    private func fail(_ message: String) {
        printLine("APP_ERROR " + message)
        if smokeTestEnabled {
            printLine("SMOKE_RESULT " + Self.json(["ok": false, "error": message]))
            exit(1)
        }
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "Naon could not start"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }
}

let delegate = AppDelegate()
let application = NSApplication.shared
application.setActivationPolicy(.regular)
application.delegate = delegate
application.run()
