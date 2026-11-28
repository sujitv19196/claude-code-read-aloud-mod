// Global Option+` / Option+~ hotkey for the read-aloud mod (macOS).
//
// Registered with Carbon's RegisterEventHotKey: macOS takes the key before any app
// sees it, so the terminal gets no keystroke and macOS Zoom does not jump to the
// prompt. Needs no Accessibility permission.
//
// Each press writes the time to the trigger file (argument 1); every Claude Code
// session with the mod watches that file, and the one used last answers. Only one
// process can hold a hotkey, so a second session's helper waits and takes over
// when the first one exits. The helper exits when the session that started it ends.

import AppKit
import Carbon

let triggerPath = CommandLine.arguments.count > 1
  ? CommandLine.arguments[1]
  : NSHomeDirectory() + "/.claude/read-aloud/trigger"
let parent = getppid()

func say(_ line: String) {
  print(line)
  fflush(stdout)
}

func fire() {
  let dir = (triggerPath as NSString).deletingLastPathComponent
  try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
  try? "\(Int(Date().timeIntervalSince1970 * 1000))\n".write(toFile: triggerPath, atomically: true, encoding: .utf8)
  say("pressed")
}

var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
  fire()
  return noErr
}, 1, &spec, nil, nil)

var held: [EventHotKeyRef] = []

func register() -> Bool {
  for (i, mods) in [optionKey, optionKey | shiftKey].enumerated() {
    var ref: EventHotKeyRef?
    let id = EventHotKeyID(signature: OSType(0x5241_4C44), id: UInt32(i + 1)) // 'RALD'
    let status = RegisterEventHotKey(UInt32(kVK_ANSI_Grave), UInt32(mods), id, GetApplicationEventTarget(), 0, &ref)
    guard status == noErr, let ref else {
      held.forEach { UnregisterEventHotKey($0) }
      held = []
      return false
    }
    held.append(ref)
  }
  return true
}

var isHeld = register()
say(isHeld ? "registered" : "busy")

Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
  if getppid() != parent { exit(0) } // the session is gone
  if !isHeld, register() {
    isHeld = true
    say("registered")
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited) // no Dock icon, never takes focus
app.run()
