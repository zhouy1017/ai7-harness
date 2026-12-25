// 替驱动在 Mac 桌面上看和按的小程序。Owner 只给它开“辅助功能”权限，驱动和被测的软件都没有。
//
// 它单独成一个程序，是因为权限认的是程序的内容，重新编过就要再开一次。检查写在驱动里，可以随便改；
// 这里只有最基本的几个动作，定下来就不动。
//
//   hands <目录>                  在这个目录里开一个 hands.sock，一行一条 JSON 地收话、回话，一小时后自己退出
//   hands <目录> --until <时刻>   约好的占用桌面的时间，到这时（1970 年起的秒数）退出。这期间不让屏幕睡着，
//                                 没有权限就请系统弹出提示
//   hands --check                 只说现在能不能输入，不弹任何东西
//
// 只肯往这个目录里的 AI7 和“应用程序”里的 AI7 输入。每一下之前都核对：桌面没有锁、前台就是要输入
// 的那个窗口。有一样不对就回“无法输入”，一个键也不发。剪贴板只写不看：看别的软件放进去的字，系统会弹框问人。

import AppKit
import ApplicationServices
import Carbon

struct Refused: Error { let why: String }

func refuse(_ why: String) -> Refused { Refused(why: "无法输入：" + why) }

// 辅助功能的窗口和系统的窗口编号对得上，靠这一个。没有公开，多年没有变过。
@_silgen_name("_AXUIElementGetWindow")
func AXWindowNumber(_ element: AXUIElement, _ number: UnsafeMutablePointer<CGWindowID>) -> AXError

// 这个进程替谁干活。存文件、打印的对话框由系统另开进程来画，靠它认出是替哪个软件开的。也没有公开。
@_silgen_name("responsibility_get_pid_responsible_for_pid")
func responsible(_ pid: pid_t) -> pid_t

/// 是这个软件自己，或者系统替它另开的进程。
func belongs(_ other: pid_t, to pid: pid_t) -> Bool { other > 0 && (other == pid || responsible(other) == pid) }

// ---- 能不能输入 ----

func ready() throws {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else {
        throw refuse("没有桌面会话")
    }
    guard session[kCGSessionOnConsoleKey as String] as? Bool == true else {
        throw refuse("这个会话不在屏幕上")
    }
    if session["CGSSessionScreenIsLocked"] as? Bool == true { throw refuse("屏幕锁着") }
    if CGDisplayIsAsleep(CGMainDisplayID()) != 0 { throw refuse("屏幕睡着了") }
    if IsSecureEventInputEnabled() { throw refuse("有程序正在收密码，系统不让别的程序按键") }
    if !AXIsProcessTrusted() { throw refuse("没有“辅助功能”权限") }
}

// ---- 只认 AI7 ----

var home = ""

func isOurs(_ bundle: URL?, _ identifier: String?) -> Bool {
    guard let path = bundle?.resolvingSymlinksInPath().path, let identifier else { return false }
    return (path.hasPrefix(home + "/") || path == "/Applications/AI7.app")
        && (identifier == "app.ai7.desktop" || identifier.hasPrefix("app.ai7.desktop."))
}

func target(_ pid: pid_t) throws -> NSRunningApplication {
    guard let app = NSRunningApplication(processIdentifier: pid) else { throw refuse("软件没有在运行") }
    guard isOurs(app.bundleURL, app.bundleIdentifier) else { throw refuse("那不是要测的 AI7") }
    return app
}

// ---- 看 ----

func get(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func elements(_ element: AXUIElement, _ name: String) -> [AXUIElement] {
    get(element, name) as? [AXUIElement] ?? []
}

func element(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = get(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func words(_ element: AXUIElement, _ name: String) -> String { get(element, name) as? String ?? "" }

func rect(_ element: AXUIElement) -> CGRect {
    var (corner, size) = (CGPoint.zero, CGSize.zero)
    if let value = get(element, kAXPositionAttribute) { AXValueGetValue(value as! AXValue, .cgPoint, &corner) }
    if let value = get(element, kAXSizeAttribute) { AXValueGetValue(value as! AXValue, .cgSize, &size) }
    return CGRect(origin: corner, size: size)
}

func number(_ window: AXUIElement) -> CGWindowID {
    var number: CGWindowID = 0
    return AXWindowNumber(window, &number) == .success ? number : 0
}

func sides(_ rect: CGRect) -> [Int] { [rect.minX, rect.minY, rect.width, rect.height].map { Int($0.rounded()) } }

/// 软件的窗口，和窗口上挂着的对话框。
func windows(_ pid: pid_t) -> [AXUIElement] {
    let all = elements(AXUIElementCreateApplication(pid), kAXWindowsAttribute)
    return all + all.flatMap { elements($0, kAXChildrenAttribute) }.filter { words($0, kAXRoleAttribute) == "AXSheet" }
}

func window(_ pid: pid_t, _ id: CGWindowID) throws -> AXUIElement {
    guard let found = windows(pid).first(where: { number($0) == id }) else { throw Refused(why: "窗口没有了") }
    return found
}

/// 现在收得到键盘的程序和窗口。问系统本身，不用界面库记着的，那个会过时。
func front() -> (pid: pid_t, window: CGWindowID, name: String) {
    var found: AXUIElement?
    // 正在换前台的那一瞬间问不到，多问几次。
    for _ in 0..<5 {
        found = element(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute)
        if found != nil { break }
        usleep(20_000)
    }
    guard let app = found ?? topmost() else { return (0, 0, "没有") }
    var pid: pid_t = 0
    AXUIElementGetPid(app, &pid)
    let focused = element(app, kAXFocusedWindowAttribute) ?? element(app, kAXMainWindowAttribute)
    // 挂着对话框的窗口收不到键盘，键盘在对话框那里。
    let sheet = focused.flatMap { elements($0, kAXChildrenAttribute).last { words($0, kAXRoleAttribute) == "AXSheet" } }
    let id = (sheet ?? focused).map(number) ?? 0
    return (pid, id, NSRunningApplication(processIdentifier: pid)?.localizedName ?? "没有名字的程序")
}

/// 打印对话框开着时，系统有时一直答不出前台是谁。改看最上面的平常窗口是谁的，再要那个软件自己也说在前台。
func topmost() -> AXUIElement? {
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    let top = (all as? [[String: Any]] ?? []).first {
        $0[kCGWindowLayer as String] as? Int == 0 && $0[kCGWindowAlpha as String] as? Double ?? 1 > 0
    }
    guard let owner = top?[kCGWindowOwnerPID as String] as? pid_t else { return nil }
    for pid in [owner, responsible(owner)] where pid > 0 {
        let app = AXUIElementCreateApplication(pid)
        if get(app, kAXFrontmostAttribute) as? Bool == true { return app }
    }
    return nil
}

func takesKeys(_ pid: pid_t, _ id: CGWindowID) throws {
    try ready()
    _ = try target(pid)
    let now = front()
    // 对话框要是由系统另开的进程来画，前台就是那个进程。这时只肯往对话框里输入，不会算到主窗口头上。
    let dialog = { words((try? window(pid, id)) ?? AXUIElementCreateApplication(pid), kAXRoleAttribute) == "AXSheet" }
    guard now.pid == pid ? now.window == id : belongs(now.pid, to: pid) && dialog() else {
        // 只说程序名，不看别人的窗口标题。
        throw refuse("前台是“\(now.name)”，不是要输入的那个窗口")
    }
}

/// 控件一层一层列出来：第几层、种类、名字、内容、位置、能不能点。
func tree(_ root: AXUIElement, _ most: Int) -> [[String: Any]] {
    var found: [[String: Any]] = []
    let names = [
        kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXEnabledAttribute,
        kAXFocusedAttribute, kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute,
    ]
    func visit(_ one: AXUIElement, _ depth: Int) {
        if found.count >= most { return }
        var values: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(one, names as CFArray, [], &values) == .success,
            let all = values as? [Any], all.count == names.count
        else { return }
        var (corner, size) = (CGPoint.zero, CGSize.zero)
        let (place, extent) = (all[7] as CFTypeRef, all[8] as CFTypeRef)
        if CFGetTypeID(place) == AXValueGetTypeID() { AXValueGetValue(place as! AXValue, .cgPoint, &corner) }
        if CFGetTypeID(extent) == AXValueGetTypeID() { AXValueGetValue(extent as! AXValue, .cgSize, &size) }
        let title = all[1] as? String ?? ""
        found.append([
            "depth": depth, "role": all[0] as? String ?? "", "name": title.isEmpty ? all[2] as? String ?? "" : title,
            "value": all[3] as? String ?? (all[3] as? NSNumber)?.stringValue ?? "",
            "enabled": all[4] as? Bool ?? false, "focused": all[5] as? Bool ?? false,
            "place": sides(CGRect(origin: corner, size: size)),
        ])
        for child in all[6] as? [AXUIElement] ?? [] { visit(child, depth + 1) }
    }
    visit(root, 0)
    return found
}

/// 这一点最上面的窗口是谁的。不用录屏权限，也不看窗口标题。
func owner(at point: CGPoint) -> (pid: pid_t, name: String)? {
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    for one in all as? [[String: Any]] ?? [] {
        guard let bounds = one[kCGWindowBounds as String] as? NSDictionary,
            let place = CGRect(dictionaryRepresentation: bounds), place.contains(point),
            one[kCGWindowAlpha as String] as? Double ?? 1 > 0,
            let pid = one[kCGWindowOwnerPID as String] as? pid_t
        else { continue }
        return (pid, one[kCGWindowOwnerName as String] as? String ?? "")
    }
    return nil
}

/// 点下去会到谁那里。上面可能盖着别的软件的透明窗口，鼠标穿得过去，要再问一次辅助功能接口。
func takesClicks(_ pid: pid_t, _ point: CGPoint) -> Bool {
    if let top = owner(at: point), belongs(top.pid, to: pid) { return true }
    var hit: AXUIElement?
    var there: pid_t = 0
    let all = AXUIElementCreateSystemWide()
    guard AXUIElementCopyElementAtPosition(all, Float(point.x), Float(point.y), &hit) == .success, let hit,
        AXUIElementGetPid(hit, &there) == .success
    else { return false }
    return belongs(there, to: pid)
}

// ---- 做 ----

let source = CGEventSource(stateID: .hidSystemState)

func post(_ event: CGEvent?) throws {
    guard let event else { throw refuse("系统没有给出按键") }
    event.post(tap: .cghidEventTap)
}

/// 物理键码。输入法看到的和真键盘一样。
func press(_ code: CGKeyCode, _ held: [CGKeyCode]) throws {
    let masks: [CGKeyCode: CGEventFlags] = [
        55: .maskCommand, 56: .maskShift, 58: .maskAlternate, 59: .maskControl,
    ]
    var flags: CGEventFlags = []
    func send(_ code: CGKeyCode, _ down: Bool) throws {
        let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        // 真键盘上，方向键带着这两个标记；向前删除、到头到尾、翻页和 F1 到 F12 只带第一个。
        let arrows: Set<CGKeyCode> = [123, 124, 125, 126]
        let apart: Set<CGKeyCode> = [
            117, 115, 119, 116, 121, 122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111,
        ]
        event?.flags = arrows.contains(code) ? flags.union([.maskSecondaryFn, .maskNumericPad])
            : apart.contains(code) ? flags.union(.maskSecondaryFn) : flags
        try post(event)
    }
    for key in held {
        flags.formUnion(masks[key] ?? [])
        try send(key, true)
    }
    try send(code, true)
    // 真手指不会一按就抬起来。输入法有时会漏掉太快的。
    usleep(8_000)
    try send(code, false)
    for key in held.reversed() {
        flags.subtract(masks[key] ?? [])
        try send(key, false)
    }
}

/// 直接送字，不经过键盘布局。
func type(_ text: String) throws {
    let units = Array(text.utf16)
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
        event?.flags = []
        event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        try post(event)
    }
}

func aim(_ pid: pid_t, _ point: CGPoint) throws {
    try ready()
    _ = try target(pid)
    guard takesClicks(pid, point) else {
        let there = owner(at: point)?.name ?? "桌面"
        throw refuse("(\(Int(point.x)), \(Int(point.y))) 这一点上不是要点的窗口，是“\(there)”")
    }
    try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left))
    usleep(30_000)
}

func click(_ pid: pid_t, _ point: CGPoint, right: Bool) throws {
    try aim(pid, point)
    let kinds: [CGEventType] = right ? [.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp]
    for kind in kinds {
        let event = CGEvent(
            mouseEventSource: source, mouseType: kind, mouseCursorPosition: point, mouseButton: right ? .right : .left)
        event?.setIntegerValueField(.mouseEventClickState, value: 1)
        try post(event)
        usleep(20_000)
    }
}

/// 到主线程上办，办完才回来。不用主队列：办事当中还要转着消息等，主队列这时不会接着走。
func onMain(_ body: @escaping () -> Void) {
    let done = DispatchSemaphore(value: 0)
    CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue) {
        body()
        done.signal()
    }
    CFRunLoopWakeUp(CFRunLoopGetMain())
    done.wait()
}

/// 转着系统的消息等，不然别的程序的变化看不到。
func turn(_ seconds: Double) { RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds)) }

/// 和编辑自己双击一样，由系统来打开，不算这个程序的一部分，权限也不会带过去。
func open(_ path: String, _ arguments: [String], _ environment: [String: String]) throws -> pid_t {
    try ready()
    let url = URL(fileURLWithPath: path)
    guard isOurs(url, Bundle(url: url)?.bundleIdentifier) else { throw refuse("那不是要测的 AI7") }
    let how = NSWorkspace.OpenConfiguration()
    how.createsNewApplicationInstance = true
    how.addsToRecentItems = false
    how.arguments = arguments
    how.environment = environment
    var ended: Result<pid_t, Refused>?
    NSWorkspace.shared.openApplication(at: url, configuration: how) { app, error in
        onMain {
            ended = app.map { .success($0.processIdentifier) }
                ?? .failure(Refused(why: "打不开：\(error?.localizedDescription ?? "")"))
        }
    }
    let until = Date(timeIntervalSinceNow: 30)
    while ended == nil && Date() < until { turn(0.02) }
    guard let ended else { throw Refused(why: "等了 30 秒还没打开") }
    return try ended.get()
}

func layout() -> TISInputSource { TISCopyCurrentKeyboardInputSource().takeRetainedValue() }

func identifier(_ source: TISInputSource) -> String {
    let value = TISGetInputSourceProperty(source, kTISPropertyInputSourceID)
    return value.map { Unmanaged<CFString>.fromOpaque($0).takeUnretainedValue() as String } ?? ""
}

/// 最开始用着的输入法。
var original: String?

/// 换输入法。只在已经开着的几种里换，不替人添加。
func use(_ wanted: String) throws {
    let before = identifier(layout())
    if original == nil { original = before }
    if before == wanted { return }
    let all = TISCreateInputSourceList([kTISPropertyInputSourceID: wanted] as CFDictionary, false)
    guard let found = (all?.takeRetainedValue() as? [TISInputSource])?.first else {
        throw Refused(why: "这台 Mac 没有开着这个输入法：\(wanted)")
    }
    guard TISSelectInputSource(found) == noErr else { throw Refused(why: "换不了输入法") }
    turn(0.3)
}

/// 退出前把输入法换回去。
func leave() -> Never {
    if let original { try? use(original) }
    exit(0)
}

// ---- 收话、回话 ----

func answer(_ ask: [String: Any]) throws -> Any {
    func whole(_ name: String) -> Int { ask[name] as? Int ?? 0 }
    let (pid, id) = (pid_t(whole("pid")), CGWindowID(whole("window")))
    let point = CGPoint(x: whole("x"), y: whole("y"))
    func act(_ body: (AXUIElement) -> AXError) throws -> Any {
        try ready()
        _ = try target(pid)
        let result = body(try window(pid, id))
        guard result == .success else { throw Refused(why: "窗口不听（\(result.rawValue)）") }
        return true
    }
    func set(_ window: AXUIElement, _ name: String, _ value: CFTypeRef) -> AXError {
        AXUIElementSetAttributeValue(window, name as CFString, value)
    }

    switch ask["do"] as? String {
    case "ready":
        try ready()
        return true
    case "open":
        let (arguments, environment) = (ask["args"] as? [String], ask["env"] as? [String: String])
        return Int(try open(ask["app"] as? String ?? "", arguments ?? [], environment ?? [:]))
    case "running":
        // 编辑自己打开的那一个。
        return NSWorkspace.shared.runningApplications.filter { isOurs($0.bundleURL, $0.bundleIdentifier) }
            .map { ["pid": Int($0.processIdentifier), "app": $0.bundleURL?.path ?? ""] }
    case "front":
        let now = front()
        return ["pid": Int(now.pid), "window": Int(now.window), "name": now.name]
    case "windows":
        try ready()
        _ = try target(pid)
        return windows(pid).map {
            [
                "window": Int(number($0)), "role": words($0, kAXRoleAttribute), "title": words($0, kAXTitleAttribute),
                "place": sides(rect($0)), "minimized": get($0, kAXMinimizedAttribute) as? Bool ?? false,
            ]
        }
    case "tree":
        try ready()
        _ = try target(pid)
        return tree(id == 0 ? AXUIElementCreateApplication(pid) : try window(pid, id), whole("most"))
    case "raise":
        return try act { window in
            _ = set(window, kAXMinimizedAttribute, kCFBooleanFalse)
            _ = set(AXUIElementCreateApplication(pid), kAXFrontmostAttribute, kCFBooleanTrue)
            return AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        }
    case "minimize":
        return try act { set($0, kAXMinimizedAttribute, kCFBooleanTrue) }
    case "place":
        return try act { window in
            var (corner, size) = (point, CGSize(width: whole("w"), height: whole("h")))
            let moved = set(window, kAXPositionAttribute, AXValueCreate(.cgPoint, &corner)!)
            return moved == .success ? set(window, kAXSizeAttribute, AXValueCreate(.cgSize, &size)!) : moved
        }
    case "close":
        return try act { window in
            element(window, kAXCloseButtonAttribute).map { AXUIElementPerformAction($0, kAXPressAction as CFString) }
                ?? .noValue
        }
    case "press":
        try takesKeys(pid, id)
        try press(CGKeyCode(whole("key")), (ask["held"] as? [Int] ?? []).map { CGKeyCode($0) })
        return true
    case "type":
        try takesKeys(pid, id)
        try type(ask["text"] as? String ?? "")
        return true
    case "takes_keys":
        try takesKeys(pid, id)
        return true
    case "click":
        try click(pid, point, right: ask["right"] as? Bool ?? false)
        return true
    case "wheel":
        try aim(pid, point)
        try post(CGEvent(
            scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: Int32(whole("lines")), wheel2: 0,
            wheel3: 0))
        return true
    case "copy":
        NSPasteboard.general.clearContents()
        return NSPasteboard.general.setString(ask["text"] as? String ?? "", forType: .string)
    case "copies":
        // 换过几次内容。只数次数，不看内容。
        return NSPasteboard.general.changeCount
    case "input":
        try ready()
        try use(ask["use"] as? String ?? "")
        return identifier(layout())
    case "screen":
        guard let screen = NSScreen.screens.first else { throw refuse("没有屏幕") }
        let (whole, room) = (screen.frame, screen.visibleFrame)
        // 界面库从左下角数，别处都从左上角数。
        let top = CGRect(x: room.minX, y: whole.maxY - room.maxY, width: room.width, height: room.height)
        return ["whole": sides(whole), "room": sides(top), "scale": screen.backingScaleFactor]
    default:
        throw Refused(why: "不认识这句话")
    }
}

func serve() -> Never {
    // 只有这个用户进得来。
    umask(0o077)
    let path = home + "/hands.sock"
    unlink(path)
    let listener = socket(AF_UNIX, SOCK_STREAM, 0)
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    precondition(path.utf8.count < 104, "目录的名字太长")
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
    let bound = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    precondition(bound == 0 && listen(listener, 1) == 0, "开不了 \(path)")

    // 收话在别的线程，办事都在主线程：系统的界面接口只准在那里用。
    Thread.detachNewThread {
        while true {
            let peer = accept(listener, nil, nil)
            if peer < 0 { continue }
            let stream = FileHandle(fileDescriptor: peer, closeOnDealloc: true)
            var had = Data()
            while true {
                let more = stream.availableData
                if more.isEmpty { break }
                had.append(more)
                while let end = had.firstIndex(of: 10) {
                    let line = had[had.startIndex..<end]
                    had = Data(had[(end + 1)...])
                    var reply: [String: Any] = [:]
                    onMain {
                        do {
                            let ask = try JSONSerialization.jsonObject(with: line) as? [String: Any]
                            reply = ["ok": try answer(ask ?? [:])]
                        } catch let refused as Refused {
                            reply = ["no": refused.why]
                        } catch {
                            reply = ["no": "听不懂：\(error.localizedDescription)"]
                        }
                    }
                    guard var out = try? JSONSerialization.data(withJSONObject: reply) else { break }
                    out.append(10)
                    try? stream.write(contentsOf: out)
                }
            }
        }
    }
    // 忘了收走也不会一直留着。
    Timer.scheduledTimer(withTimeInterval: max(1, until.timeIntervalSinceNow), repeats: false) { _ in leave() }
    // `launchctl bootout` 用这个信号叫它退出。
    signal(SIGTERM, SIG_IGN)
    let told = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    told.setEventHandler { leave() }
    told.resume()
    NSApplication.shared.setActivationPolicy(.accessory)
    NSApplication.shared.run()
    exit(0)
}

signal(SIGPIPE, SIG_IGN)
let arguments = CommandLine.arguments.dropFirst()
if arguments.first == "--check" {
    do {
        try ready()
        print("能输入")
    } catch let refused as Refused {
        print(refused.why)
        exit(1)
    }
    exit(0)
}
guard let folder = arguments.first else {
    print("用法：hands <目录> [--until <时刻>] 或者 hands --check")
    exit(64)
}
home = URL(fileURLWithPath: folder).resolvingSymlinksInPath().path
var until = Date(timeIntervalSinceNow: 3600)
var awake: NSObjectProtocol?
if let named = arguments.firstIndex(of: "--until"), let end = arguments[(named + 1)...].first.flatMap(Double.init) {
    until = Date(timeIntervalSince1970: end)
    // 屏幕一睡就会锁上，锁上就要有人来解。不改系统设置，退出就失效。
    awake = ProcessInfo.processInfo.beginActivity(
        options: [.idleDisplaySleepDisabled, .idleSystemSleepDisabled], reason: "AI7 testhands")
    _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
}
serve()
