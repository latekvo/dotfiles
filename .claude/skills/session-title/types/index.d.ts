export type CardMessage =
  | { type: 'rename'; title: string }
  | { type: 'draft'; text: string }

declare module 'claude-code' {
  interface PluginState {
    'session-title': {
      title: string | null
      transcript: string | null
      // The row whose card is being edited; no other row draws one meanwhile.
      editor: string | null
      // Part of the card's key: bumped to remount it, closing an edit.
      epoch: number
    }
  }
}
