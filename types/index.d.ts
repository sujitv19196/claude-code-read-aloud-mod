export type ReadAloudCursor = { index: number; of: number } | null

declare module 'claude-code' {
  interface PluginState {
    'read-aloud': { auto: boolean; cursor: ReadAloudCursor; speaking: boolean; speed: number }
  }
}
