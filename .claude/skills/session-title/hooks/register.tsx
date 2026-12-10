import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { CardMessage } from '../types'
import { BACKGROUND, fit } from './layout'

const PANE = 'session-title'
// ctrl+shift+y is bound to this in ~/.claude/keybindings.json; the REPL has no handler
// for it, so a mounted Button naming it gets the chord.
const SHORTCUT = 'app:toggleReplTab'
// The transcript rows that report `onScreen`, less InfoNotice: the logo's
// header insets it from the right edge.
const ROWS = [
  'UserMessage',
  'AssistantMessage',
  'ToolUse',
  'ToolResult',
  'ToolGroup',
  'CommandOutput',
  'TurnDuration',
] as const
const RETRY_MS = 20
const POLL_MS = 3000
const POLL_LIMIT = 100

const title = atom({ plugin: 'session-title', key: 'title' } as const, null)
const transcript = atom({ plugin: 'session-title', key: 'transcript' } as const, null)
const editor = atom({ plugin: 'session-title', key: 'editor' } as const, null)
const epoch = atom({ plugin: 'session-title', key: 'epoch' } as const, 0)

const visible = new Set<string>()
// The row whose card is being edited.
let editing: string | null = null
// The card's text while it is being edited.
let draft: string | undefined
// What the pane's field opens with in place of the title.
let seed: string | undefined
// The title of a /rename in flight; the transcript lacks it until that finishes.
let renaming: string | undefined
let poll: { cancel: () => void } | undefined
let polls = 0

async function refresh($: EngineInterface) {
  const path = await read($, transcript)
  if (path === null) return
  const found = await $.process
    .run(['grep', '-E', '^\\{"type":"(custom|ai)-title"', path])
    .catch(() => undefined)
  if (found === undefined) return
  let custom: string | undefined
  let generated: string | undefined
  for (const line of found.stdout.split('\n')) {
    let entry: { type?: unknown; customTitle?: unknown; aiTitle?: unknown }
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.type === 'custom-title') custom = typeof entry.customTitle === 'string' && entry.customTitle !== '' ? entry.customTitle : undefined
    if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') generated = entry.aiTitle
  }
  const latest = renaming ?? custom ?? generated
  if (latest === undefined) return
  stopPolling()
  if (latest !== (await read($, title))) await update($, title, () => latest)
}

// The engine names a session a few seconds into its first turn.
function startPolling($: EngineInterface) {
  if (poll !== undefined) return
  polls = 0
  poll = $.clock.every(POLL_MS, () => {
    polls += 1
    if (polls > POLL_LIMIT) stopPolling()
    else void refresh($)
  })
}

function stopPolling() {
  poll?.cancel()
  poll = undefined
}

async function stopEditing($: EngineInterface) {
  await update($, editor, () => null)
  draft = undefined
  editing = null
}

// Remounting the card ends an edit and returns key focus to the prompt.
async function closeCard($: EngineInterface) {
  await stopEditing($)
  await update($, epoch, n => n + 1)
}

async function rename($: EngineInterface, typed: string) {
  const next = typed.replace(/\s+/g, ' ').trim()
  if (next === '' || next === (await read($, title))) return
  await update($, title, () => next)
  renaming = next
  try {
    await $.command.run({ command: 'rename', args: next })
  } catch (error) {
    $.ui.toast(`Could not rename the session: ${String(error)}`)
  } finally {
    renaming = undefined
  }
  await refresh($)
}

// The edited row scrolled away, taking the card and its focus with it: the pane
// takes the edit over. The engine refuses state writes made while a ui.render
// is being dispatched, so this runs on a timer, again until its write lands.
function handOff($: EngineInterface, id: string, delay = 0) {
  $.clock.after(delay, () => {
    if (editing !== id || visible.has(id)) return
    const text = draft
    stopEditing($).then(
      () => void openEditor($, text),
      () => handOff($, id, RETRY_MS),
    )
  })
}

async function openEditor($: EngineInterface, text?: string) {
  seed = text
  const shown = text ?? (await read($, title))
  await $.ui.open({
    id: PANE,
    title: 'Session title',
    focus: true,
    closeOnEscape: true,
    holdToasts: true,
    rows: 1,
    columns: Math.max(24, (shown?.length ?? 0) + 12),
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // A reload keeps state, but not the edit it names.
    await update($, editor, () => null)
    await refresh($)
    if ((await read($, title)) === null) startPolling($)

    return started
  })

  on('classic.SessionStart', async ($, e, next) => {
    await update($, transcript, () => e.transcript_path)
    if (e.source !== 'compact') await update($, title, () => e.session_title ?? null)
    await refresh($)
    if ((await read($, title)) === null) startPolling($)

    return next(e)
  })

  on('classic.UserPromptSubmit', async ($, e, next) => {
    await update($, transcript, () => e.transcript_path)
    const named = e.session_title
    if (named !== undefined && (await read($, title)) === null) await update($, title, () => named)
    if ((await read($, title)) === null) startPolling($)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    void refresh($)

    return next(e)
  })

  on('command.run', { command: 'rename' }, async ($, e, next) => {
    const ran = await next(e)
    void refresh($)

    return ran
  })

  // Escape hands the keys back without telling the card: the prompt's next edit closes it.
  on('prompt.edit', async ($, e, next) => {
    if (editing !== null) await closeCard($)

    return next(e)
  })

  on('prompt.change', async ($, e, next) => {
    if (editing !== null) await closeCard($)

    return next(e)
  })

  on('ui.message', async ($, e, next) => {
    const message = e.data as Partial<CardMessage> | null
    if (message?.type === 'rename' && typeof message.title === 'string') {
      await closeCard($)
      void rename($, message.title)
    } else if (message?.type === 'draft' && typeof message.text === 'string') {
      draft = message.text
      if (editing !== e.requestId) {
        editing = e.requestId
        await update($, editor, () => e.requestId)
      }
    }

    return next(e)
  })

  on('ui.render', { component: ROWS }, async ($, e, next) => {
    const row = await next(e)
    if (e.surface !== 'terminal' || e.viewport?.isFullscreen !== true) return row
    const { Box, Button, Client } = $.ui.resolve(e)
    if (e.props.onScreen == null) {
      visible.delete(e.requestId)
      if (editing === e.requestId) handOff($, e.requestId)

      return <Box flexDirection="column">{row}</Box>
    }
    visible.add(e.requestId)
    const card = `card-${await read($, epoch)}`
    const edited = await read($, editor)
    const shown = edited === null || edited === e.requestId ? await read($, title) : null
    const width = Math.max(12, Math.floor(e.viewport.columns * 0.4))

    // A box above the transcript is drawn clamped onto its top row; the card sits
    // one lower, clear of the prompt pinned there while scrolled up. A row starts
    // at the screen's left edge but may end short of its right, so the box spans
    // the screen.
    return (
      <Box flexDirection="column">
        {row}
        <Box
          position="absolute"
          top={-e.viewport.rows}
          left={0}
          width={e.viewport.columns}
          flexDirection="column"
          alignItems="flex-end"
        >
          <Box height={1} />
          {shown !== null && <Client key={card} module="./card.tsx" props={{ title: shown, width }} />}
          <Box display="none">
            <Button key="shortcut" plain action={SHORTCUT} onPress={() => void openEditor($)}>
              rename
            </Button>
          </Box>
        </Box>
      </Box>
    )
  })

  // Off the fullscreen layout nothing floats over the transcript: the band holds the card.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (e.surface === 'terminal' && e.viewport?.isFullscreen === true)) return next(e)
    const shown = await read($, title)
    if (shown === null) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box justifyContent="flex-end">
        <Button key="title" plain action={SHORTCUT} onPress={() => void openEditor($)}>
          <Text color="black" backgroundColor={BACKGROUND} bold>
            {fit(shown, Math.max(12, Math.floor(e.props.bodyColumns * 0.4)))
              .map(line => ` ${line} `)
              .join('\n')}
          </Text>
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Input } = $.ui.resolve(e)

    return (
      <Input
        key="title"
        autoFocus
        value={seed ?? (await read($, title)) ?? ''}
        placeholder="Session title"
        submitLabel="rename"
        onSubmit={typed => {
          void $.ui.close({ id: PANE })
          void rename($, typed)
        }}
      />
    )
  })
}
