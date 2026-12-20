import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// 幕控 macOS 原生按键辅助程序
// 负责：读取前台应用、检查/申请辅助功能权限、发送键盘事件与系统媒体键。

func printLine(_ text: String) {
    FileHandle.standardOutput.write(Data((text + "\n").utf8))
}

func parseCount(_ args: [String]) -> Int {
    if let idx = args.firstIndex(of: "--count"), idx + 1 < args.count, let n = Int(args[idx + 1]) {
        return max(1, min(60, n))
    }
    return 1
}

func parseFlags(_ args: [String]) -> UInt64 {
    guard let idx = args.firstIndex(of: "--flags"), idx + 1 < args.count else { return 0 }
    let raw = args[idx + 1].lowercased().replacingOccurrences(of: "0x", with: "")
    return UInt64(raw, radix: 16) ?? 0
}

func postKey(virtualKey: UInt16, flagsRaw: UInt64, count: Int) {
    guard let source = CGEventSource(stateID: .hidSystemState) else {
        printLine("ERR no_event_source")
        exit(1)
    }
    let flags = CGEventFlags(rawValue: flagsRaw)
    for _ in 0..<count {
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(virtualKey), keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(virtualKey), keyDown: false) else {
            printLine("ERR cannot_create_event")
            exit(1)
        }
        down.flags = flags
        up.flags = flags
        down.post(tap: .cghidEventTap)
        usleep(18_000)
        up.post(tap: .cghidEventTap)
        usleep(34_000)
    }
}

func postMediaKey(keyType: Int32, isDown: Bool) {
    // NX_KEYDOWN = 0x0A, NX_KEYUP = 0x0B；data1 高 16 位为键码，接下来 8 位为状态标志
    let stateFlags: Int32 = isDown ? 0x0A00 : 0x0B00
    let data1 = Int((keyType << 16) | stateFlags)
    if let event = NSEvent.otherEvent(
        with: .systemDefined,
        location: .zero,
        modifierFlags: [],
        timestamp: 0,
        windowNumber: 0,
        context: nil,
        subtype: 8,
        data1: data1,
        data2: -1
    ) {
        event.cgEvent?.post(tap: .cghidEventTap)
    }
}

func mediaKeyCode(_ name: String) -> Int32? {
    switch name {
    case "play": return 16       // NX_KEYTYPE_PLAY
    case "next": return 17       // NX_KEYTYPE_NEXT
    case "prev": return 18       // NX_KEYTYPE_PREVIOUS
    default: return nil
    }
}

func frontmostApp() -> String {
    guard let app = NSWorkspace.shared.frontmostApplication else { return "unknown\tunknown" }
    let bundleId = app.bundleIdentifier ?? "unknown"
    let name = (app.localizedName ?? "unknown")
        .replacingOccurrences(of: "\t", with: " ")
        .replacingOccurrences(of: "\n", with: " ")
    return "\(bundleId)\t\(name)"
}

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else {
    printLine("USAGE: mukong-helper <frontmost|trusted|request-trust|media <play|next|prev>|key <vk>>")
    exit(2)
}

switch command {
case "frontmost":
    printLine(frontmostApp())

case "trusted":
    printLine(AXIsProcessTrusted() ? "1" : "0")

case "request-trust":
    let promptKey = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    let options = [promptKey: true] as CFDictionary
    let trusted = AXIsProcessTrustedWithOptions(options)
    printLine(trusted ? "1" : "0")

case "media":
    guard args.count >= 2, let keyType = mediaKeyCode(args[1]) else {
        printLine("ERR bad_media_key")
        exit(2)
    }
    let count = parseCount(args)
    for _ in 0..<count {
        postMediaKey(keyType: keyType, isDown: true)
        usleep(22_000)
        postMediaKey(keyType: keyType, isDown: false)
        usleep(40_000)
    }
    printLine("OK")

case "key":
    guard args.count >= 2, let vk = UInt16(args[1]) else {
        printLine("ERR bad_virtual_key")
        exit(2)
    }
    postKey(virtualKey: vk, flagsRaw: parseFlags(args), count: parseCount(args))
    printLine("OK")

default:
    printLine("ERR unknown_command")
    exit(2)
}
