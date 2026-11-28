import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ReadAloudCursor } from '../types'

// ---------------------------------------------------------------------------
// read-aloud: the normal Claude Code UI, plus a reader that can speak any of it.
//
// Every transcript row the UI draws (your prompts, replies, tool calls, tool
// results, command output, notices, questions) is captured as it is drawn,
// untouched, into an ordered list. A review cursor walks that list; the bar
// above the prompt and the /read command speak from it.
// ---------------------------------------------------------------------------

const auto = atom({ plugin: 'read-aloud', key: 'auto' } as const, false)
const cursor = atom({ plugin: 'read-aloud', key: 'cursor' } as const, null as ReadAloudCursor)
const speaking = atom({ plugin: 'read-aloud', key: 'speaking' } as const, false)
// Multiplier on the macOS Spoken Content rate, stepped by 0.25 like macOS; kept across sessions in $.store.
const speed = atom({ plugin: 'read-aloud', key: 'speed' } as const, 1)
const SPEED_MIN = 0.5
const SPEED_MAX = 3
const SAY_DEFAULT_WPM = 175

type Item = { id: string; kind: string; text: string; visible: boolean }

const MAX_CHARS = 6000
const MAX_ITEMS = 500

const str = (v: unknown, n = 1500): string => {
  if (v == null) return ''
  if (typeof v === 'string') return v.slice(0, n)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return v.map(x => str(x, n)).join('\n').slice(0, n)
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    for (const k of ['text', 'stdout', 'content', 'output', 'result', 'message']) {
      if (o[k] != null) return str(o[k], n)
    }
    try {
      return JSON.stringify(v).slice(0, n)
    } catch {
      return ''
    }
  }
  return ''
}

const baseName = (p: string) => p.split('/').filter(Boolean).pop() ?? p

function describeTool(tool: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  const s = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : '')
  if (tool === 'Bash') return `Bash command: ${s('command')}${s('description') ? `. ${s('description')}` : ''}`
  if (s('file_path')) return `${tool} file ${baseName(s('file_path'))}`
  if (s('pattern')) return `${tool} for ${s('pattern')}${s('path') ? ` in ${baseName(s('path'))}` : ''}`
  if (s('url')) return `${tool} ${s('url')}`
  if (s('query')) return `${tool}: ${s('query')}`
  if (s('description')) return `${tool}: ${s('description')}`
  if (s('prompt')) return `${tool}: ${s('prompt').slice(0, 200)}`
  return `${tool} tool`
}

function describeQuestions(questions: unknown[]): string {
  return questions
    .map((q, n) => {
      const o = (q ?? {}) as Record<string, unknown>
      const opts = Array.isArray(o.options) ? o.options : []
      const labels = opts
        .map((x, k) => `option ${k + 1}: ${str((x as Record<string, unknown>)?.label ?? x, 200)}`)
        .join('. ')
      return `Question ${n + 1}: ${str(o.question, 500)}. ${labels}`
    })
    .join('. ')
}


// Module variables restart on a reload; the transcript re-captures as it redraws.
const items = new Map<string, Item>()
const announced = new Set<string>()
const mem: { pos: number; current: AbortController | undefined; statusText: string } = {
  pos: -1,
  current: undefined,
  statusText: '',
}
const cfg = {
  voice: undefined as string | undefined,
  rate: 0,
  readCode: false,
  announceNotifications: false,
  globalHotkey: true,
  announcePermissions: false,
  announceQuestions: false,
  announceTools: false,
  autoReadReplies: false,
}


function clean(text: string): string {
  let t = text
  t = t.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, code: string) =>
    cfg.readCode ? ` Code block. ${code} End of code. ` : ' Code block omitted. ',
  )
  t = t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') // ANSI escapes
  t = t.replace(/[─-▟■-◿⠀-⣿⎺-⎽]/g, ' ') // boxes, blocks, spinners
  t = t.replace(/`([^`]*)`/g, '$1')
  t = t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  t = t.replace(/^\s*#{1,6}\s*/gm, '')
  t = t.replace(/^\s*[-*+]\s+/gm, '')
  t = t.replace(/^\s*\|?[-:| ]{3,}\|?\s*$/gm, '')
  t = t.replace(/[*_|>~]+/g, ' ')
  t = t.replace(/\[\[/g, '[ [') // never let content inject say commands
  t = t.replace(/[ \t]+/g, ' ')
  t = t.replace(/\n\s*\n+/g, '\n')
  return t.trim().slice(0, MAX_CHARS)
}

function stop($: EngineInterface) {
  if (mem.current && hs.ready && hs.speakingId >= 0) {
    hs.speakingId = -1
    void $.fs.write(hs.reqPath, JSON.stringify({ id: ++hs.nextId, stop: true })).catch(() => undefined)
  }
  mem.current?.abort()
  mem.current = undefined
  void update($, speaking, () => false)
}

// The voice and rate macOS uses for Spoken Content (System Settings → Accessibility →
// Spoken Content), read fresh at most every 5 s so a change there is picked up.
type SystemSpeech = { voice?: string; rate?: number }
const sys: { loaded: boolean; value: SystemSpeech } = { loaded: false, value: {} }
const NS_DEFAULT_WPM = 175 // NSSpeechSynthesizer's own rate when none is set

// The helper process (helper/hotkey.swift): holds Option+~ and speaks with a voice it keeps loaded.
const hs: { ready: boolean; reqPath: string; nextId: number; speakingId: number } = {
  ready: false,
  reqPath: '',
  nextId: 0,
  speakingId: -1,
}

function parseSpeechPrefs(out: string): SystemSpeech {
  const name = /SelectedVoiceName = (?:"((?:[^"\\]|\\.)*)"|([^;\n]+));/.exec(out)
  const voice = (name?.[1] ?? name?.[2])?.trim() || undefined
  const id = /SelectedVoiceID = "?(-?\d+)"?;/.exec(out)?.[1]
  const creator = /SelectedVoiceCreator = "?(-?\d+)"?;/.exec(out)?.[1]
  let rate: number | undefined
  if (id && creator) {
    const u32 = (n: string) => ((Number(n) % 4294967296) + 4294967296) % 4294967296
    const want = `${u32(creator)}:${u32(id)}`
    for (const m of out.matchAll(/\(\s*(-?\d+),\s*(-?\d+),\s*(\d+(?:\.\d+)?)\s*\)/g)) {
      if (`${u32(m[1] ?? '')}:${u32(m[2] ?? '')}` === want) rate = Math.round(Number(m[3]))
    }
  }
  return { voice, rate }
}

// Read once, when the session starts: the voice and rate of macOS Spoken Content.
async function systemSpeech($: EngineInterface): Promise<SystemSpeech> {
  if (sys.loaded) return sys.value
  sys.loaded = true
  try {
    const r = await $.process.run(['defaults', 'read', 'com.apple.speech.voice.prefs'], { timeoutMs: 5000 })
    if (r.exitCode === 0) sys.value = parseSpeechPrefs(r.stdout)
  } catch {
    // not macOS, or defaults unavailable: keep the synthesizer's own default
  }
  return sys.value
}

async function helperRequest($: EngineInterface, req: Record<string, unknown>) {
  await $.fs.write(hs.reqPath, JSON.stringify(req)).catch(() => undefined)
}

async function speakViaHelper($: EngineInterface, text: string) {
  const os = await systemSpeech($)
  const mult = await read($, speed)
  const base = cfg.rate || os.rate || NS_DEFAULT_WPM
  const id = ++hs.nextId
  hs.speakingId = id
  await helperRequest($, { id, text, rate: Math.round(base * mult), voice: cfg.voice ?? null })
}

function helperDone($: EngineInterface, id: number) {
  if (id !== hs.speakingId) return
  hs.speakingId = -1
  mem.current = undefined
  void update($, speaking, () => false)
}

function speak($: EngineInterface, raw: string) {
  const text = clean(raw)
  stop($)
  if (!text) return
  if (hs.ready) {
    mem.current = new AbortController() // marks "speaking" for toggle; the helper says when it is done
    void update($, speaking, () => true)
    void speakViaHelper($, text)
    return
  }
  const ac = new AbortController()
  mem.current = ac
  void update($, speaking, () => true)
  const done = () => {
    if (mem.current === ac) {
      mem.current = undefined
      void update($, speaking, () => false)
    }
  }
  void (async () => {
    const os = await systemSpeech($)
    if (ac.signal.aborted) return
    const voice = cfg.voice ?? os.voice
    const mult = await read($, speed)
    const base = cfg.rate || os.rate
    const rate = mult === 1 ? base : Math.round((base || SAY_DEFAULT_WPM) * mult)
    const spoken = rate ? `[[rate ${rate}]] ${text}` : text
    try {
      await $.audio.speak(spoken, { voice, signal: ac.signal })
    } catch (err) {
      if (ac.signal.aborted) return
      if (voice) {
        // e.g. a Siri voice that the say command cannot use: fall back to the default voice
        try {
          await $.audio.speak(spoken, { signal: ac.signal })
          return
        } catch {}
      }
      if (!ac.signal.aborted) $.ui.toast(`read-aloud: ${String((err as Error)?.message ?? err)}`)
    }
  })().finally(done)
}

function record(id: string, kind: string, text: string, visible: boolean) {
  if (!text.trim()) return
  const prev = items.get(id)
  items.set(id, { id, kind, text, visible })
  if (!prev && items.size > MAX_ITEMS) {
    const first = items.keys().next().value
    if (first !== undefined) items.delete(first)
  }
}

function list(): Item[] {
  return [...items.values()]
}

async function readAt($: EngineInterface, index: number) {
  const all = list()
  if (all.length === 0) return speak($, 'Nothing to read yet.')
  mem.pos = Math.max(0, Math.min(all.length - 1, index))
  const item = all[mem.pos]
  await update($, cursor, () => ({ index: mem.pos + 1, of: all.length }))
  if (item) speak($, `${item.kind}. ${item.text}`)
}

function lastOf(kind: string): Item | undefined {
  const all = list()
  return [...all].reverse().find(i => i.kind === kind)
}

async function readReply($: EngineInterface) {
  const all = list()
  // The reply is every assistant row after the latest prompt.
  let start = all.length - 1
  while (start >= 0 && all[start]?.kind !== 'You said') start--
  const parts = all.slice(start + 1).filter(i => i.kind === 'Claude')
  const first = parts[0]
  if (first) {
    mem.pos = all.indexOf(first)
    return speak($, parts.map(p => p.text).join('\n'))
  }
  const msgs = await $.session.messages()
  const last = [...msgs].reverse().find(m => m.role === 'assistant' && m.text?.trim())
  speak($, last?.text ?? 'No reply yet.')
}

async function readSelection($: EngineInterface) {
  const sel = await $.ui.selection()
  if (!sel?.text?.trim()) {
    speak($, 'Nothing selected. Select text with the mouse first. Selection needs the fullscreen layout.')
    return
  }
  speak($, sel.text)
}

function readScreen($: EngineInterface) {
  const vis = list().filter(i => i.visible)
  if (!vis.length) return speak($, 'Nothing on screen is known yet.')
  speak($, vis.map(i => `${i.kind}. ${i.text}`).join('\n'))
}

// Option+` / Option+~ is a global macOS hotkey held by helper/hotkey.swift, which the mod builds on
// first use and runs for the session's life. macOS takes the key before the terminal sees it, so
// Zoom has no keystroke to follow. The helper writes ~/.claude/read-aloud/trigger; every session
// polls the file, and only the session the person last used (named in .../active) answers.
const ext: { home: string; mine: string; seen: number; lastPress: number; tick: { cancel: () => void } | undefined } = {
  home: '',
  mine: '',
  seen: 0,
  lastPress: 0,
  tick: undefined,
}
const POLL_MS = 150

async function claimActive($: EngineInterface) {
  if (!ext.home || !ext.mine) return
  await $.fs.write(`${ext.home}/.claude/read-aloud/active`, ext.mine).catch(() => undefined)
}

async function triggerMtime($: EngineInterface): Promise<number> {
  const st = await $.fs.stat(`${ext.home}/.claude/read-aloud/trigger`).catch(() => undefined)
  return st?.mtimeMs ?? 0
}

// One press can arrive twice (this session's helper prints it, and the trigger file changes):
// each press carries its time, and a time already handled is ignored.
async function handlePress($: EngineInterface, at: number) {
  if (!(at > ext.lastPress)) return
  ext.lastPress = at
  const owner = await $.fs.read(`${ext.home}/.claude/read-aloud/active`).catch(() => '')
  if (typeof owner === 'string' && owner.trim() && owner.trim() !== ext.mine) return
  await toggle($)
}

async function pollTrigger($: EngineInterface) {
  if (!ext.home) return
  const at = await triggerMtime($)
  if (at <= ext.seen) return
  ext.seen = at
  const text = await $.fs.read(`${ext.home}/.claude/read-aloud/trigger`).catch(() => '')
  const pressedAt = Number(String(text).trim())
  if (pressedAt > 0) await handlePress($, pressedAt)
}

function helperLine($: EngineInterface, line: string) {
  const [word, arg] = line.trim().split(/\s+/)
  if (word === 'registered' || word === 'busy') hs.ready = true
  else if (word === 'pressed') void handlePress($, Number(arg))
  else if (word === 'done') helperDone($, Number(arg))
}

async function buildHelper($: EngineInterface): Promise<string | undefined> {
  const src = `${$.plugin.root}/helper/hotkey.swift`
  const dir = `${ext.home}/.claude/read-aloud/bin`
  const bin = `${dir}/hotkey`
  const srcAt = (await $.fs.stat(src).catch(() => undefined))?.mtimeMs
  if (srcAt === undefined) return undefined
  const binAt = (await $.fs.stat(bin).catch(() => undefined))?.mtimeMs ?? 0
  if (binAt >= srcAt) return bin
  const tmp = `${bin}.${ext.mine}.tmp`
  try {
    await $.process.run(['mkdir', '-p', dir])
    const built = await $.process.run(['swiftc', '-O', src, '-o', tmp], { timeoutMs: 300000 })
    if (built.exitCode !== 0) throw new Error(built.stderr.slice(0, 200))
    await $.process.run(['mv', '-f', tmp, bin])
    return bin
  } catch {
    $.ui.toast('read-aloud: could not build the Option+~ hotkey helper (needs Xcode command line tools: xcode-select --install)')
    return undefined
  }
}

async function startHotkey($: EngineInterface) {
  const bin = await buildHelper($)
  if (!bin) return
  hs.reqPath = `${ext.home}/.claude/read-aloud/speak/${ext.mine}.json`
  const child = $.process.spawn({ argv: [bin, `${ext.home}/.claude/read-aloud/trigger`, hs.reqPath] })
  // The loop is the helper's life: it ends with the session or when the mod reloads.
  let pending = ''
  try {
    for await (const piece of child) {
      if (!('text' in piece) || piece.stream !== 'stdout') continue
      pending += piece.text
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) helperLine($, line)
    }
  } finally {
    hs.ready = false
  }
}

async function startTriggerWatch($: EngineInterface) {
  ext.home = (await $.env.get('HOME')) ?? ''
  ext.mine = await $.session.id()
  if (!ext.home) return
  ext.seen = await triggerMtime($)
  void systemSpeech($) // read the Spoken Content voice and rate once, now
  await claimActive($)
  ext.tick?.cancel()
  ext.tick = $.clock.every(POLL_MS, () => {
    void pollTrigger($)
  })
  if (cfg.globalHotkey) void startHotkey($).catch(() => undefined)
}

async function toggleAuto($: EngineInterface) {
  const next = !(await read($, auto))
  await update($, auto, () => next)
  speak($, next ? 'Auto read on.' : 'Auto read off.')
}

// Option+~: stop if talking; else the mouse selection if there is one; else the last reply.
async function toggle($: EngineInterface): Promise<string> {
  if (mem.current) {
    stop($)
    return 'Stopped.'
  }
  const sel = await $.ui.selection().catch(() => undefined)
  if (sel?.text?.trim()) {
    speak($, sel.text)
    return 'Reading the selection.'
  }
  await readReply($)
  return 'Reading the last reply.'
}

async function act($: EngineInterface, what: string): Promise<string> {
  switch (what) {
    case 'toggle':
      return toggle($)
    case '':
    case 'reply':
      await readReply($)
      return 'Reading the last reply.'
    case 'prev':
    case 'previous':
      await readAt($, mem.pos < 0 ? list().length - 1 : mem.pos - 1)
      return 'Previous item.'
    case 'next':
      await readAt($, mem.pos + 1)
      return 'Next item.'
    case 'first':
      await readAt($, 0)
      return 'First item.'
    case 'last':
      await readAt($, list().length - 1)
      return 'Last item.'
    case 'again':
    case 'repeat':
      await readAt($, mem.pos < 0 ? list().length - 1 : mem.pos)
      return 'Repeating.'
    case 'selection':
    case 'sel':
      await readSelection($)
      return 'Reading the selection.'
    case 'screen':
      readScreen($)
      return 'Reading what is on screen.'
    case 'prompt': {
      const p = lastOf('You said')
      speak($, p?.text ?? 'No prompt yet.')
      return 'Reading your last prompt.'
    }
    case 'tool': {
      const t = lastOf('Tool') ?? lastOf('Tool result')
      speak($, t ? `${t.kind}. ${t.text}` : 'No tool calls yet.')
      return 'Reading the last tool call.'
    }
    case 'status':
      speak($, mem.statusText || 'No status line.')
      return 'Reading the status line.'
    case 'auto':
      await toggleAuto($)
      return 'Toggled auto read.'
    case 'stop':
      stop($)
      return 'Stopped.'
    default:
      return 'Usage: /read [reply|prev|next|first|last|again|selection|screen|prompt|tool|status|auto|stop]'
  }
}

async function changeSpeed($: EngineInterface, step: number) {
  const now = await read($, speed)
  const next = Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round((now + step) * 4) / 4))
  await update($, speed, () => next)
  await $.store.set('speed', next)
  speak($, `Speed ${next}`)
}

const fmtSpeed = (n: number) => `${n.toFixed(2).replace(/0$/, '').replace(/\.0$/, '')}×`

const KEYS: Array<[label: string, what: string]> = [
  ['reply', 'reply'],
  ['prev', 'prev'],
  ['next', 'next'],
  ['screen', 'screen'],
  ['selection', 'selection'],
  ['auto', 'auto'],
  ['stop', 'stop'],
]


export const register: Register = (on, options) => {
  cfg.voice = typeof options.voice === 'string' && options.voice.trim() ? options.voice.trim() : undefined
  cfg.rate = typeof options.rate === 'number' && options.rate > 0 ? Math.round(options.rate) : 0
  cfg.readCode = options.readCode === true
  cfg.announcePermissions = options.announcePermissions === true
  cfg.announceQuestions = options.announceQuestions === true
  cfg.announceNotifications = options.announceNotifications === true
  cfg.globalHotkey = options.globalHotkey !== false
  cfg.announceTools = options.announceTools === true
  cfg.autoReadReplies = options.autoReadReplies === true

  // --- lifecycle -----------------------------------------------------------

  on('session.start', async ($, e, next) => {
    const saved = await $.store.get('speed')
    if (typeof saved === 'number' && saved >= SPEED_MIN && saved <= SPEED_MAX) await update($, speed, () => saved)
    await update($, auto, () => cfg.autoReadReplies)
    await $.command.register({
      name: 'read',
      description: 'Read aloud: reply, prev, next, selection, screen, prompt, tool, status, auto, stop',
    })
    await startTriggerWatch($)
    return next(e)
  })

  on('command.run', { command: 'read' }, async ($, e) => {
    const text = await act($, e.args.trim().toLowerCase())
    return { text, isTextDisplayOnly: true }
  })

  on('prompt.submit', ($, e, next) => {
    stop($) // new prompt: stop talking over the person
    void claimActive($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!e.agentId && !e.isAborted && (await read($, auto))) {
      const text = e.answer || result.text
      if (text?.trim()) speak($, text)
    }
    return result
  })

  // Permission prompts: speak what needs approval.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (cfg.announcePermissions && verdict.decision === 'ask' && !e.agentId && !e.op) {
      speak($, `Permission needed. ${describeTool(e.tool, e.input)}`)
    }
    return verdict
  })

  on('classic.Notification', async ($, e, next) => {
    const result = await next(e)
    const type = String(e.notification_type ?? '')
    if (cfg.announceNotifications && !type.includes('permission') && e.message) speak($, e.message)
    return result
  })

  on('tool.call', async ($, e, next) => {
    if (cfg.announceTools) speak($, describeTool(String(e.tool), e))
    return next(e)
  })

  // --- capture: observe what the UI draws, change nothing --------------------

  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    record(e.requestId, 'You said', e.props.text, e.props.onScreen != null)
    return next(e)
  })

  on('ui.render', { component: 'AssistantMessage' }, ($, e, next) => {
    record(e.requestId, 'Claude', e.props.text, e.props.onScreen != null)
    return next(e)
  })

  on('ui.render', { component: 'ToolUse' }, ($, e, next) => {
    const p = e.props
    const state = p.isErrored ? ' (failed)' : p.isInterrupted ? ' (interrupted)' : p.isRunning ? ' (running)' : ''
    const out = p.output !== undefined ? `\nResult: ${str(p.output)}` : ''
    record(e.requestId, 'Tool', `${describeTool(p.tool, p.input)}${state}${out}`, p.onScreen != null)
    return next(e)
  })

  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    const p = e.props
    record(
      `${e.requestId}:result`,
      'Tool result',
      `${p.tool}${p.isErrored ? ' error' : ''}: ${str(p.output)}`,
      p.onScreen != null,
    )
    return next(e)
  })

  on('ui.render', { component: 'CommandOutput' }, ($, e, next) => {
    if (e.props.command !== 'read') {
      record(e.requestId, `Command ${e.props.command}`, e.props.text, e.props.onScreen != null)
    }
    return next(e)
  })

  on('ui.render', { component: 'InfoNotice' }, ($, e, next) => {
    record(e.requestId, 'Notice', e.props.text, e.props.onScreen != null)
    return next(e)
  })

  on('ui.render', { component: 'AskUserQuestion' }, ($, e, next) => {
    const text = describeQuestions(e.props.questions)
    record(e.requestId, 'Claude asks', text, true)
    if (cfg.announceQuestions && !announced.has(e.requestId)) {
      announced.add(e.requestId)
      speak($, `Claude asks. ${text}`)
    }
    return next(e)
  })

  on('ui.render', { component: 'StatusLine' }, ($, e, next) => {
    mem.statusText = e.props.text ?? ''
    return next(e)
  })

  // --- the reader bar, above the prompt -------------------------------------

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const isAuto = await read($, auto)
    const cur = await read($, cursor)
    // The bar does not read `speaking`: a press must not redraw it, since a redraw moves the
    // terminal cursor and macOS Zoom follows the cursor.
    const mult = await read($, speed)
    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        <Text dimColor>Read aloud</Text>
        {/* Option+~ presses this from the prompt: iTerm2 sends Esc r for it, and ~/.claude/keybindings.json binds
            meta+r to app:cycleDiffBase, which has no engine handler outside the diff panel. */}
        <Button
          key="toggle"
          plain
          action="app:cycleDiffBase"
          label="opt+~ read/stop"
          onPress={() => {
            void toggle($)
          }}
        />
        <Text dimColor>│</Text>
        {KEYS.map(([label, what]) => (
          <Button
            key={what}
            plain
            label={what === 'auto' ? `auto ${isAuto ? 'on' : 'off'}` : label}
            onPress={() => {
              void act($, what)
            }}
          />
        ))}
        <Text dimColor>│</Text>
        <Text dimColor>speed</Text>
        <Button key="slower" plain label="−" onPress={() => void changeSpeed($, -0.25)} />
        <Text>{fmtSpeed(mult)}</Text>
        <Button key="faster" plain label="+" onPress={() => void changeSpeed($, 0.25)} />
        {cur && <Text dimColor> item {cur.index}/{cur.of}</Text>}
      </Box>
    )
  })
}
