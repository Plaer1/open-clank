import AppKit
import CryptoKit
import Darwin
import Foundation
import WebKit

private struct SetupError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private struct Receipt: Decodable {
    let sha256: String
    let bytes: Int64
    let cdhash: String
}

private let fm = FileManager.default

private func run(_ path: String, _ args: [String]) throws -> String {
    let process = Process()
    let output = Pipe()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = args
    process.standardOutput = output
    process.standardError = output
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    let text = String(decoding: data, as: UTF8.self)
    guard process.terminationStatus == 0 else {
        throw SetupError("\(URL(fileURLWithPath: path).lastPathComponent) failed. \(text.suffix(900))")
    }
    return text
}

private func checkArchive(_ archive: URL, _ receipt: Receipt) throws {
    let handle = try FileHandle(forReadingFrom: archive)
    defer { try? handle.close() }
    guard receipt.bytes > 0, try handle.seekToEnd() == UInt64(receipt.bytes) else {
        throw SetupError("The bundled download is incomplete.")
    }
    try handle.seek(toOffset: 0)
    var hash = SHA256()
    while let data = try handle.read(upToCount: 1024 * 1024), !data.isEmpty {
        hash.update(data: data)
    }
    let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
    guard digest == receipt.sha256 else { throw SetupError("The bundled download failed verification.") }
}

private func isOpenClank(_ app: URL) -> Bool {
    guard let values = try? app.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]),
          values.isDirectory == true, values.isSymbolicLink != true,
          let bundle = Bundle(url: app) else { return false }
    return bundle.bundleIdentifier == "org.openclank.app" &&
        bundle.object(forInfoDictionaryKey: "CFBundleExecutable") as? String == "OpenClank"
}

private func install(in directory: URL, testHome: URL? = nil) throws -> String {
    guard let resources = Bundle.main.resourceURL,
          let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    else { throw SetupError("Open the complete Open Clank Setup application.") }

    // Bind the receipt and archive to this bundle, including under App Translocation.
    _ = try run("/usr/bin/codesign", ["--verify", "--strict", Bundle.main.bundleURL.path])
    let receipt = try JSONDecoder().decode(Receipt.self, from: Data(contentsOf: resources.appendingPathComponent("payload.json")))
    let archive = resources.appendingPathComponent("OpenClank.zip")
    try checkArchive(archive, receipt)
    try fm.createDirectory(at: directory, withIntermediateDirectories: true)
    let descriptor = open(directory.path, O_RDONLY | O_DIRECTORY)
    guard descriptor >= 0 else { throw SetupError("Could not access the Applications folder.") }
    defer { close(descriptor) }
    guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else { throw SetupError("Another installation is in progress.") }
    let destination = directory.appendingPathComponent("OpenClank.app")
    let stage = directory.appendingPathComponent(".openclank-setup-" + UUID().uuidString)
    try fm.createDirectory(at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    var removeStage = true
    defer { if removeStage { try? fm.removeItem(at: stage) } }

    _ = try run("/usr/bin/ditto", ["-x", "-k", archive.path, stage.path])
    let candidate = stage.appendingPathComponent("OpenClank.app")
    guard isOpenClank(candidate),
          Bundle(url: candidate)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String == version else {
        throw SetupError("The payload does not contain the expected Open Clank version.")
    }
    _ = try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", candidate.path])
    let signature = try run("/usr/bin/codesign", ["-dvvv", candidate.path])
    guard !receipt.cdhash.isEmpty, signature.split(separator: "\n").contains("CDHash=" + receipt.cdhash) else {
        throw SetupError("The app signature does not match this release.")
    }

    // Promotion is one filesystem operation. Any failed replacement leaves the old bundle intact.
    var entry = stat()
    let exists = lstat(destination.path, &entry) == 0
    if exists {
        guard isOpenClank(destination) else { throw SetupError("Another item already uses the name OpenClank.app in this folder.") }
        let installed = destination.resolvingSymlinksInPath().standardizedFileURL.path
        let isRunning = NSRunningApplication.runningApplications(withBundleIdentifier: "org.openclank.app").contains {
            $0.bundleURL?.resolvingSymlinksInPath().standardizedFileURL.path == installed && !$0.isTerminated
        }
        guard !isRunning else { throw SetupError("Quit the installed Open Clank app, then try again.") }
    } else if errno != ENOENT {
        throw SetupError("Could not inspect the existing OpenClank.app.")
    }
    let mode = exists ? UInt32(RENAME_SWAP) : UInt32(RENAME_EXCL)
    guard renameatx_np(AT_FDCWD, candidate.path, AT_FDCWD, destination.path, mode) == 0 else {
        throw SetupError("Could not install Open Clank. \(String(cString: strerror(errno)))")
    }
    // Run only the authenticated payload interpreter. The profile migration preflights
    // both files and rolls its own writes back before returning a failure.
    do {
        var args = ["-I", "-B", resources.appendingPathComponent("migrate_macos_installer_profile.py").path, "--apply"]
        if let home = testHome { args += ["--test-home", home.path] }
        let python = destination.appendingPathComponent("Contents/Resources/runtime/_internal/python/bin/python3")
        _ = try run(python.path, args)
    } catch {
        let restored = exists
            ? renameatx_np(AT_FDCWD, candidate.path, AT_FDCWD, destination.path, UInt32(RENAME_SWAP))
            : renameatx_np(AT_FDCWD, destination.path, AT_FDCWD, candidate.path, UInt32(RENAME_EXCL))
        if restored != 0 {
            removeStage = false
            throw SetupError("Configuration migration failed and the app replacement could not be rolled back. Recovery files are in \(stage.path).")
        }
        throw error
    }
    return destination.path
}

private final class SetupWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

private final class Host: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, NSWindowDelegate {
    private var window: SetupWindow!
    private var web: WKWebView!
    private var entry: URL!
    private var installing = false
    private var dragEvent: NSEvent?
    private var eventMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let ui = Bundle.main.resourceURL!.appendingPathComponent("ui", isDirectory: true)
        entry = ui.appendingPathComponent("brand/open-clank/installer/mac.html").standardizedFileURL
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "setup")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        window = SetupWindow(contentRect: NSRect(x: 0, y: 0, width: 780, height: 570),
                             styleMask: [.borderless, .resizable, .miniaturizable, .closable],
                             backing: .buffered, defer: false)
        window.delegate = self
        window.title = "Open Clank Setup"
        window.minSize = NSSize(width: 600, height: 450)
        window.backgroundColor = NSColor(calibratedWhite: 0.14, alpha: 1)
        window.hasShadow = true
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        eventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] event in
            self?.dragEvent = event.type == .leftMouseDown && event.window === self?.window ? event : nil
            return event
        }
        web.loadFileURL(entry, allowingReadAccessTo: ui)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        installing ? .terminateCancel : .terminateNow
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
           action.sourceFrame.request.url?.standardizedFileURL == entry,
           let url = action.request.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(action.targetFrame?.isMainFrame == true &&
                        action.request.url?.standardizedFileURL == entry ? .allow : .cancel)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.standardizedFileURL == entry,
              let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        switch action {
        case "close": if !installing { NSApp.terminate(nil) }
        case "minimize": window.miniaturize(nil)
        case "maximize": window.zoom(nil)
        case "drag": if let event = dragEvent { window.performDrag(with: event) }
        case "install":
            guard !installing else { return }
            installing = true
            let target = fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)
            DispatchQueue.global(qos: .userInitiated).async {
                let result = Result { try install(in: target) }
                DispatchQueue.main.async {
                    self.installing = false
                    let ok: Bool
                    let message: String
                    switch result {
                    case .success(let text): (ok, message) = (true, text)
                    case .failure(let error): (ok, message) = (false, error.localizedDescription)
                    }
                    self.web.callAsyncJavaScript("window.setupResult(ok, message)", arguments: ["ok": ok, "message": message],
                                                in: nil, in: .page, completionHandler: nil)
                }
            }
        default: break
        }
    }
}

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--install-to" {
    let destination = URL(fileURLWithPath: CommandLine.arguments[2]).standardizedFileURL.resolvingSymlinksInPath()
    let roots = [fm.temporaryDirectory, URL(fileURLWithPath: "/tmp")].map {
        $0.standardizedFileURL.resolvingSymlinksInPath().pathComponents
    }
    guard roots.contains(where: { destination.pathComponents.starts(with: $0) && destination.pathComponents.count > $0.count + 1 }),
          (try? destination.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else {
        fputs("Supply an existing test directory inside the system temporary folder.\n", stderr)
        exit(2)
    }
    do { print(try install(in: destination, testHome: destination.deletingLastPathComponent())) }
    catch { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
} else {
    let application = NSApplication.shared
    let host = Host()
    application.setActivationPolicy(.regular)
    application.delegate = host
    application.run()
}
