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

const PREFS = [
  'SelectedVoiceCreator = 875705394;',
  'SelectedVoiceID = "-1219794914";',
  'SelectedVoiceName = Alex;',
  'VoiceRateDataArray = ( ( 875705394, 3075172382, 165 ) );',
].join('\n')

function macos(on: any, _voices: string[]) {
  on('clock.now', () => ({ value: 1_000_000 }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: PREFS, stderr: '' } }))
}

test('pressing reply speaks the cleaned reply, digit keys on every surface', async ($, on) => {
  const spoken: string[] = []
  const voices: string[] = []
  macos(on, voices)
  on('audio.speak', (_, e) => {
    spoken.push(e.text)
    voices.push(e.voice ?? '')
    return { value: { via: 'system' } }
  })
  on('session.messages', () => ({
    value: [{ role: 'assistant', text: '## Done\nI fixed **the bug** in `main.ts`.\n```ts\nx()\n```', toolUses: [] }],
  }))

  for (const surface of ['terminal', 'desktop'] as const) {
    spoken.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'reply' })
    expect(spoken.length).toBe(1)
    expect(spoken[0]).toMatch(/^\[\[rate 165\]\] /)
    expect(voices).toContain('Alex')
    expect(spoken[0]).toContain('I fixed the bug in main.ts.')
    expect(spoken[0]).toContain('Code block omitted')
    expect(spoken[0]).not.toContain('**')
    await ui.unmount()
  }
})

test('the option+escape button reads the reply, then stops; nothing speaks on its own', async ($, on) => {
  const spoken: string[] = []
  macos(on, [])
  on('audio.speak', (_, e) => {
    spoken.push(e.text)
    return new Promise(() => {}) // still talking
  })
  on('session.messages', () => ({ value: [{ role: 'assistant', text: 'All done.', toolUses: [] }] }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.selection', () => ({ value: undefined }))

  await $.turn.complete({ answer: 'All done.', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  expect(spoken.length).toBe(0)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'toggle' })
  expect(spoken).toEqual(['[[rate 165]] All done.'])
  await ui.press({ key: 'toggle' })
  expect(spoken).toEqual(['[[rate 165]] All done.']) // second press stops, says nothing new
  await ui.unmount()
})

test('speed buttons step by 0.25 from the macOS rate and keep it', async ($, on) => {
  const spoken: string[] = []
  const stored: Record<string, unknown> = {}
  macos(on, [])
  on('store.set', (_, e: any) => {
    stored[e.key] = e.value
    return { value: undefined }
  })
  on('store.get', () => ({ value: undefined }))
  on('audio.speak', (_, e) => {
    spoken.push(e.text)
    return { value: { via: 'system' } }
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'faster' })
  expect(spoken.at(-1)).toBe('[[rate 206]] Speed 1.25')
  expect(stored.speed).toBe(1.25)
  expect((await ui.find({ type: 'Text', text: /×/ }))?.text).toBe('1.25×')
  await ui.press({ key: 'slower' })
  await ui.press({ key: 'slower' })
  expect(spoken.at(-1)).toBe('[[rate 124]] Speed 0.75')
  for (let i = 0; i < 10; i++) await ui.press({ key: 'slower' })
  expect(stored.speed).toBe(0.5)
  await ui.unmount()
})
