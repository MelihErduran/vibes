// Passive listener for Spotify's playback notification. Prints one JSON line per notification.
// It only listens: it sends nothing to Spotify and needs no Automation permission.
//
//   swift spikes/nowplaying/listen.swift [seconds=300]
//
// The app itself will not need this helper: Electron's systemPreferences.subscribeNotification
// subscribes to the same NSDistributedNotificationCenter. This script exists to verify the
// notification name, when it fires, and what its userInfo contains.

import Foundation

let seconds = CommandLine.arguments.count > 1 ? (Double(CommandLine.arguments[1]) ?? 300) : 300
let name = Notification.Name("com.spotify.client.PlaybackStateChanged")

DistributedNotificationCenter.default().addObserver(forName: name, object: nil, queue: .main) { note in
    var info: [String: Any] = [:]
    var types: [String: String] = [:]
    for (key, value) in note.userInfo ?? [:] {
        let k = "\(key)"
        types[k] = "\(type(of: value))"
        info[k] = JSONSerialization.isValidJSONObject([value]) ? value : "\(value)"
    }
    let payload: [String: Any] = [
        "receivedAtMs": Int((Date().timeIntervalSince1970 * 1000).rounded()),
        "object": note.object.map { "\($0)" } ?? "",
        "userInfo": info,
        "types": types,
    ]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

FileHandle.standardError.write("listening for \(name.rawValue) for \(Int(seconds)) s\n".data(using: .utf8)!)
RunLoop.main.run(until: Date().addingTimeInterval(seconds))
