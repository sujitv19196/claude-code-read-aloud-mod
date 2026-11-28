import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'read-aloud',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// Spoken Content: Alex at 165 words per minute.
const PREFS = [
  'SelectedVoiceCreator = 875705394;',
  'SelectedVoiceID = "-1219794914";',
  'SelectedVoiceName = Alex;',
  'VoiceRateDataArray = ( ( 875705394, 3075172382, 165 ) );',
].join('\n')

type Request = { id: number; text?: string; rate?: number; stop?: true }

// Stands in for macOS and the helper process: answers what the mod asks at session start,
// plays the helper printing "registered" and exiting cleanly, and collects the speech requests the mod writes.
async function withHelper($: any, on: any): Promise<Request[]> {
  const requests: Request[] = []
  let isUp = false
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('command.register', () => ({ value: { command: 'read' } }))
  on('store.get', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: PREFS, stderr: '' } }))
  on('fs.stat', (_: unknown, e: { path: string }) => {
    if (e.path.endsWith('helper/hotkey.swift')) return { value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }
    if (e.path.endsWith('/bin/hotkey')) return { value: { kind: 'file', size: 1, mtimeMs: 2, isLink: false } }
    return { deny: `fs.stat ${e.path} failed: ENOENT` }
  })
  on('fs.read', () => ({ value: '' }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    if (e.path.includes('/speak/')) requests.push(JSON.parse(e.text))
    return { value: undefined }
  })
  // A stream hook is read by its parameters: it needs ($, e, next) to be called.
  on('process.spawn', async function* (_$: unknown, _e: unknown, _next: unknown) {
    yield { stream: 'stdout', text: 'registered\n' }
    isUp = true // the mod has read "registered"
    return { value: { code: 0, signal: null } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // The mod starts the helper after session start, without holding it up.
  for (let i = 0; i < 10000 && !isUp; i++) await Promise.resolve()
  expect(isUp).toBe(true)
  return requests
}

test('pressing reply sends the cleaned reply to the helper at the Spoken Content rate', async ($, on) => {
  on('session.messages', () => ({
    value: [{ role: 'assistant', text: '## Done\nI fixed **the bug** in `main.ts`.\n```ts\nx()\n```', toolUses: [] }],
  }))
  const requests = await withHelper($, on)

  for (const surface of ['terminal', 'desktop'] as const) {
    requests.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'reply' })
    const said = requests.filter(r => r.text)
    expect(said.length).toBe(1)
    expect(said[0]?.rate).toBe(165)
    expect(said[0]?.text).toContain('I fixed the bug in main.ts.')
    expect(said[0]?.text).toContain('Code block omitted')
    expect(said[0]?.text).not.toContain('**')
    await ui.unmount()
  }
})

test('the read/stop button reads the reply, then stops; nothing speaks on its own', async ($, on) => {
  on('session.messages', () => ({ value: [{ role: 'assistant', text: 'All done.', toolUses: [] }] }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.selection', () => ({ value: undefined }))
  const requests = await withHelper($, on)

  await $.turn.complete({ answer: 'All done.', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  expect(requests.length).toBe(0)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'toggle' })
  expect(requests.map(r => r.text)).toEqual(['All done.'])
  await ui.press({ key: 'toggle' })
  expect(requests.at(-1)?.stop).toBe(true) // the second press stops
  expect(requests.filter(r => r.text).length).toBe(1)
  await ui.unmount()
})

test('speed buttons step by 0.25 from the Spoken Content rate and keep it', async ($, on) => {
  const stored: Record<string, unknown> = {}
  on('store.set', (_, e: any) => {
    stored[e.key] = e.value
    return { value: undefined }
  })
  const requests = await withHelper($, on)
  const lastSaid = () => requests.filter(r => r.text).at(-1)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'faster' })
  expect(lastSaid()).toMatchObject({ text: 'Speed 1.25', rate: 206 })
  expect(stored.speed).toBe(1.25)
  expect((await ui.find({ type: 'Text', text: /×/ }))?.text).toBe('1.25×')
  await ui.press({ key: 'slower' })
  await ui.press({ key: 'slower' })
  expect(lastSaid()).toMatchObject({ text: 'Speed 0.75', rate: 124 })
  for (let i = 0; i < 10; i++) await ui.press({ key: 'slower' })
  expect(stored.speed).toBe(0.5)
  await ui.unmount()
})
