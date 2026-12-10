import Foundation
import Network

/// A tiny loopback-only static file server.
///
/// The desktop app bundles the production web build (`dist/`) and serves it from
/// `http://127.0.0.1:<port>`. Using a real http:// origin keeps every browser
/// feature the app relies on working exactly as it does in the browser:
/// IndexedDB, service workers, caches and Web Speech.
///
/// The port is **stable across launches** (remembered in UserDefaults): the web
/// origin includes the port, and per-origin storage (IndexedDB — saved words,
/// books, settings) would be reset on every launch if the port changed.
///
/// The user never starts or sees this server — it lives and dies with the .app.
final class LocalServer {
    private let queue = DispatchQueue(label: "com.lumina.reader.localserver")
    private let webRoot: URL
    private var listener: NWListener?

    /// UserDefaults key that remembers the bound port between launches.
    private static let savedPortDefaultsKey = "LocalServerPort"
    /// Ports tried on first launch (or when the remembered port is taken).
    private static let preferredPorts: [UInt16] = [53100, 53101, 53102, 53103, 53104]

    init(webRoot: URL) {
        self.webRoot = webRoot
    }

    /// Starts the server on a stable loopback port and returns the port.
    func start() throws -> UInt16 {
        let defaults = UserDefaults.standard
        let saved = (defaults.object(forKey: Self.savedPortDefaultsKey) as? Int)
            .flatMap { UInt16(exactly: $0) }

        // 1) Reuse the port from the previous launch (same origin => same data).
        // Never silently switch to another port here: that would create a new,
        // empty IndexedDB origin and make existing books appear to be missing.
        if let saved, saved > 1023 {
            return try start(on: saved, loopbackOnly: true)
        }
        // 2) First launch: try a fixed candidate and remember whichever worked.
        for candidate in Self.preferredPorts {
            if let port = try? start(on: candidate, loopbackOnly: true) {
                defaults.set(Int(port), forKey: Self.savedPortDefaultsKey)
                return port
            }
        }
        // 3) Last resort: an ephemeral port (data would not survive the next
        //    launch, but the app still runs).
        if let port = try? start(on: 0, loopbackOnly: true) {
            defaults.set(Int(port), forKey: Self.savedPortDefaultsKey)
            return port
        }
        return try start(on: 0, loopbackOnly: false)
    }

    private func start(on port: UInt16, loopbackOnly: Bool) throws -> UInt16 {
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        if loopbackOnly {
            parameters.requiredLocalEndpoint = NWEndpoint.hostPort(
                host: NWEndpoint.Host("127.0.0.1"),
                port: port == 0 ? NWEndpoint.Port.any : (NWEndpoint.Port(rawValue: port) ?? .any)
            )
        }

        let listener = try NWListener(using: parameters)
        let ready = DispatchSemaphore(value: 0)
        var failure: Error?

        listener.stateUpdateHandler = { state in
            switch state {
            case .ready:
                ready.signal()
            case .failed(let error):
                failure = error
                ready.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        listener.start(queue: queue)

        if ready.wait(timeout: .now() + 5) == .timedOut {
            listener.cancel()
            throw NSError(
                domain: "LocalServer", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Timed out starting the local server."]
            )
        }
        if let failure {
            listener.cancel()
            throw failure
        }
        guard let port = listener.port else {
            listener.cancel()
            throw NSError(
                domain: "LocalServer", code: 3,
                userInfo: [NSLocalizedDescriptionKey: "Local server started without a port."]
            )
        }
        self.listener = listener
        return port.rawValue
    }

    // MARK: - Connection handling

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        receive(connection, buffer: Data())
    }

    private func receive(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }

            if let separator = buffer.range(of: Data([0x0D, 0x0A, 0x0D, 0x0A])) {
                self.respond(to: connection, header: Data(buffer[buffer.startIndex..<separator.lowerBound]))
            } else if error != nil || isComplete || buffer.count > 64 * 1024 {
                self.send(connection, status: "400 Bad Request", contentType: "text/plain; charset=utf-8",
                          cacheControl: "no-store", body: Data("Bad Request".utf8), headOnly: false)
            } else {
                self.receive(connection, buffer: buffer)
            }
        }
    }

    private func respond(to connection: NWConnection, header: Data) {
        guard let firstLine = String(data: header, encoding: .utf8)?.split(separator: "\r\n").first else {
            send(connection, status: "400 Bad Request", contentType: "text/plain; charset=utf-8",
                 cacheControl: "no-store", body: Data("Bad Request".utf8), headOnly: false)
            return
        }
        let parts = firstLine.split(separator: " ")
        guard parts.count >= 2 else {
            send(connection, status: "400 Bad Request", contentType: "text/plain; charset=utf-8",
                 cacheControl: "no-store", body: Data("Bad Request".utf8), headOnly: false)
            return
        }
        let method = String(parts[0])
        guard method == "GET" || method == "HEAD" else {
            send(connection, status: "405 Method Not Allowed", contentType: "text/plain; charset=utf-8",
                 cacheControl: "no-store", body: Data("Method Not Allowed".utf8), headOnly: method == "HEAD")
            return
        }

        var path = String(parts[1])
        if let queryStart = path.firstIndex(of: "?") { path = String(path[..<queryStart]) }
        path = path.removingPercentEncoding ?? path

        guard !path.contains("..") else {
            send(connection, status: "403 Forbidden", contentType: "text/plain; charset=utf-8",
                 cacheControl: "no-store", body: Data("Forbidden".utf8), headOnly: method == "HEAD")
            return
        }

        var relative = path
        if relative.hasPrefix("/") { relative.removeFirst() }
        if relative.isEmpty || relative.hasSuffix("/") { relative += "index.html" }

        let rootPath = webRoot.standardizedFileURL.path
        var fileURL = webRoot.appendingPathComponent(relative).standardizedFileURL
        var isDirectory: ObjCBool = false
        let exists = FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDirectory)

        if !exists || isDirectory.boolValue || !fileURL.path.hasPrefix(rootPath) {
            // Single-page app: unknown extension-less paths fall back to the shell.
            if (relative as NSString).pathExtension.isEmpty && fileURL.path.hasPrefix(rootPath) {
                fileURL = webRoot.appendingPathComponent("index.html")
            } else {
                send(connection, status: "404 Not Found", contentType: "text/plain; charset=utf-8",
                     cacheControl: "no-store", body: Data("Not Found".utf8), headOnly: method == "HEAD")
                return
            }
        }

        guard let body = try? Data(contentsOf: fileURL) else {
            send(connection, status: "500 Internal Server Error", contentType: "text/plain; charset=utf-8",
                 cacheControl: "no-store", body: Data("Internal Server Error".utf8), headOnly: method == "HEAD")
            return
        }

        // Vite emits content-hashed files under /assets/ — safe to cache forever.
        let cacheControl = relative.hasPrefix("assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache"

        send(
            connection,
            status: "200 OK",
            contentType: LocalServer.mimeType(forExtension: (fileURL.path as NSString).pathExtension),
            cacheControl: cacheControl,
            body: body,
            headOnly: method == "HEAD"
        )
    }

    private func send(
        _ connection: NWConnection,
        status: String,
        contentType: String?,
        cacheControl: String?,
        body: Data,
        headOnly: Bool
    ) {
        var header = "HTTP/1.1 \(status)\r\n"
        header += "Content-Length: \(body.count)\r\n"
        header += "Connection: close\r\n"
        header += "X-Content-Type-Options: nosniff\r\n"
        if let contentType { header += "Content-Type: \(contentType)\r\n" }
        if let cacheControl { header += "Cache-Control: \(cacheControl)\r\n" }
        header += "\r\n"

        var payload = Data(header.utf8)
        if !headOnly { payload.append(body) }

        connection.send(content: payload, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private static func mimeType(forExtension ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json", "map": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "ico": return "image/x-icon"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        case "wasm": return "application/wasm"
        case "txt": return "text/plain; charset=utf-8"
        default: return "application/octet-stream"
        }
    }
}
