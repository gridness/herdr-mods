import Foundation
import Darwin

// Use the same app-home Unix socket as "herdr-app status" and "herdr-app shot".
// The peer PID identifies the window even when multiple Herdr instances are open.
struct Host {
    let path: String
    let pid: pid_t
    init(home: URL) throws {
        path = home.appendingPathComponent("herdr-app.sock").path
        let (fd, owner) = try Self.connect(path)
        close(fd)
        pid = owner
    }

    private static func connect(_ path: String) throws -> (Int32, pid_t) {
        var addr = sockaddr_un()
        let bytes = Array(path.utf8CString)
        guard bytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else { throw Problem("Herdr socket path is too long.") }
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: bytes.map { UInt8(bitPattern: $0) }) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw Problem("Cannot open the Herdr socket.") }
        do {
            var timeout = timeval(tv_sec: 4, tv_usec: 0)
            var yes: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes)))
            let result = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
                }
            }
            var owner: pid_t = 0, size = socklen_t(MemoryLayout<pid_t>.size)
            guard result == 0, getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &owner, &size) == 0, owner > 1 else {
                throw Problem("Cannot reach the running Herdr window.")
            }
            return (fd, owner)
        } catch { close(fd); throw error }
    }

    func request(_ command: Object) throws -> Object {
        let (fd, owner) = try Self.connect(path)
        defer { close(fd) }
        guard owner == pid else { throw Problem("Herdr restarted.") }
        let data = try JSONSerialization.data(withJSONObject: command) + Data([10])
        try data.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                let n = send(fd, raw.baseAddress!.advanced(by: offset), raw.count-offset, 0)
                guard n > 0 else { throw Problem("Could not contact Herdr.") }
                offset += n
            }
        }
        var reply = Data(), buffer = [UInt8](repeating: 0, count: 8192)
        while reply.last != 10 && reply.count < 1024*1024 {
            let n = recv(fd, &buffer, buffer.count, 0)
            guard n > 0 else { throw Problem("Herdr did not answer.") }
            reply.append(contentsOf: buffer.prefix(n))
        }
        let value = try object(reply)
        if let error = value["error"] as? String { throw Problem(error) }
        return value
    }
}
