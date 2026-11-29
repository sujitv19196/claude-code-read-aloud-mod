// Global Option+` / Option+~ hotkey and low-latency speech for the read-aloud mod (macOS).
//
// Usage: hotkey <trigger file> <request file> [--no-hotkey]
//
// Hotkey: registered with Carbon's RegisterEventHotKey, so macOS takes the key before
// any app sees it: the terminal gets no keystroke and macOS Zoom does not jump to the
// prompt. Needs no Accessibility permission. Each press writes "<ms>" or "<ms> busy" to the
// trigger file (every session with the mod watches it; the one whose window had the focus
// last answers) and prints "pressed <ms>[ busy]" to this session at once. "busy" means some
// session's helper was speaking at the press, so the press is a stop. macOS lets several
// processes register one hotkey and fires them all, so the helpers take a lock
// (hotkey.lock): one holds the key, the others wait and take over when it exits.
//
// Speech: one synthesizer, loaded once, so speaking starts in milliseconds instead of
// the ~600 ms `say` takes to start. The mod writes JSON requests to the request file:
//   {"id": 3, "text": "...", "rate": 165, "voice": "Alex"}   speak (stops what is playing)
//   {"id": 4, "stop": true}                                    stop
// and hears "done <id>" when an utterance ends or is stopped.
//
// The helper exits when the session that started it ends.

import AppKit
import Carbon

let args = CommandLine.arguments
let home = NSHomeDirectory()
let triggerPath = args.count > 1 ? args[1] : home + "/.claude/read-aloud/trigger"
let requestPath = args.count > 2 ? args[2] : home + "/.claude/read-aloud/speak/default.json"
let parent = getppid()
let stateDir = (triggerPath as NSString).deletingLastPathComponent

func emit(_ line: String) {
  print(line)
  fflush(stdout)
}

func ensureDir(_ path: String) {
  let dir = (path as NSString).deletingLastPathComponent
  try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
}

// MARK: locks
// flock locks are let go when their process exits, so a session that dies leaves none behind.

func openLock(_ name: String) -> Int32 {
  ensureDir(stateDir + "/" + name)
  return open(stateDir + "/" + name, O_CREAT | O_RDWR, 0o600)
}

// Each helper holds speaking.lock shared while its voice is speaking.
let speakingLock = openLock("speaking.lock")

func anyHelperSpeaking() -> Bool {
  let fd = openLock("speaking.lock")
  guard fd >= 0 else { return false }
  defer { close(fd) } // closing lets go of the probe's lock
  return flock(fd, LOCK_EX | LOCK_NB) != 0
}

// MARK: hotkey

func fire() {
  let ms = Int(Date().timeIntervalSince1970 * 1000)
  let line = anyHelperSpeaking() ? "\(ms) busy" : "\(ms)"
  ensureDir(triggerPath)
  try? "\(line)\n".write(toFile: triggerPath, atomically: true, encoding: .utf8)
  emit("pressed \(line)")
}

var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
  fire()
  return noErr
}, 1, &spec, nil, nil)

var held: [EventHotKeyRef] = []
var hotkeyLock: Int32 = -1

func register() -> Bool {
  if hotkeyLock < 0 { hotkeyLock = openLock("hotkey.lock") }
  guard hotkeyLock >= 0, flock(hotkeyLock, LOCK_EX | LOCK_NB) == 0 else { return false }
  for (i, mods) in [optionKey, optionKey | shiftKey].enumerated() {
    var ref: EventHotKeyRef?
    let id = EventHotKeyID(signature: OSType(0x5241_4C44), id: UInt32(i + 1)) // 'RALD'
    let status = RegisterEventHotKey(UInt32(kVK_ANSI_Grave), UInt32(mods), id, GetApplicationEventTarget(), 0, &ref)
    guard status == noErr, let ref else {
      held.forEach { UnregisterEventHotKey($0) }
      held = []
      flock(hotkeyLock, LOCK_UN)
      return false
    }
    held.append(ref)
  }
  return true
}

// MARK: speech

final class Speaker: NSObject, NSSpeechSynthesizerDelegate {
  var synth = NSSpeechSynthesizer() // the system voice, loaded once
  var voiceName: String? = nil
  var current = 0

  func voiceId(named name: String) -> NSSpeechSynthesizer.VoiceName? {
    NSSpeechSynthesizer.availableVoices.first { id in
      let attrs = NSSpeechSynthesizer.attributes(forVoice: id)
      return (attrs[.name] as? String) == name || id.rawValue == name
    }
  }

  func speak(id: Int, text: String, rate: Double?, voice: String?) {
    stop()
    if voice != voiceName {
      let next = voice.flatMap(voiceId(named:)).flatMap { NSSpeechSynthesizer(voice: $0) } ?? NSSpeechSynthesizer()
      next.delegate = self
      synth = next
      voiceName = voice
    }
    synth.delegate = self
    if let rate, rate > 0 { synth.rate = Float(rate) }
    current = id
    if synth.startSpeaking(text) {
      flock(speakingLock, LOCK_SH)
    } else {
      finished()
    }
  }

  func stop() {
    if synth.isSpeaking { synth.stopSpeaking() }
  }

  func finished() {
    flock(speakingLock, LOCK_UN)
    emit("done \(current)")
  }

  func speechSynthesizer(_ sender: NSSpeechSynthesizer, didFinishSpeaking finishedSpeaking: Bool) {
    // An utterance replaced by the next one reports its end late, while the next is already
    // speaking: that is not the end of `current`.
    if sender !== synth || sender.isSpeaking { return }
    finished()
  }
}

let speaker = Speaker()
speaker.synth.delegate = speaker
var lastRequestAt: Date? = nil
var lastRequestId = -1

func readRequest() {
  guard let attrs = try? FileManager.default.attributesOfItem(atPath: requestPath),
        let at = attrs[.modificationDate] as? Date, at != lastRequestAt else { return }
  lastRequestAt = at
  guard let data = FileManager.default.contents(atPath: requestPath),
        let req = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let id = (req["id"] as? NSNumber)?.intValue, id > lastRequestId else { return }
  lastRequestId = id
  if req["stop"] as? Bool == true {
    speaker.stop()
  } else if let text = req["text"] as? String {
    speaker.speak(id: id, text: text, rate: (req["rate"] as? NSNumber)?.doubleValue, voice: req["voice"] as? String)
  }
}

// MARK: main

ensureDir(requestPath)
// Ignore whatever request is on disk from before this helper started.
if let attrs = try? FileManager.default.attributesOfItem(atPath: requestPath) {
  lastRequestAt = attrs[.modificationDate] as? Date
}

let wantsHotkey = !args.contains("--no-hotkey")
var isHeld = wantsHotkey && register()
emit(wantsHotkey ? (isHeld ? "registered" : "busy") : "ready")

Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { _ in readRequest() }
Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
  if getppid() != parent { exit(0) } // the session is gone
  if wantsHotkey, !isHeld, register() {
    isHeld = true
    emit("registered")
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited) // no Dock icon, never takes focus
app.run()
