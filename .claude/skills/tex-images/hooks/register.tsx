import type { Register } from 'claude-code'

type Segment = { kind: 'md'; text: string } | { kind: 'math'; tex: string; source: string }
type Rendered = { png: string; cols: number; rows: number } | { error: string }

const OPENERS = new Map([
  ['$$', '$$'],
  ['\\[', '\\]'],
])

// Splits markdown into text and display-math blocks, leaving fenced code alone.
// A block is a whole line `$$...$$` / `\[...\]`, or a line holding only the
// opener followed by lines up to one ending in the closer.
function split(text: string): Segment[] {
  const out: Segment[] = []
  const md: string[] = []
  const flush = () => {
    if (md.length) out.push({ kind: 'md', text: md.join('\n') })
    md.length = 0
  }
  const lines = text.split('\n')
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fenceMark = line.match(/^\s*(```|~~~)/)?.[1]
    if (fenceMark && (fence === null || fence === fenceMark)) {
      fence = fence === null ? fenceMark : null
      md.push(line)
      continue
    }
    const trimmed = line.trim()
    const open = fence === null ? [...OPENERS.keys()].find(o => trimmed.startsWith(o)) : undefined
    if (!open) {
      md.push(line)
      continue
    }
    const close = OPENERS.get(open)!
    const isOneLine = trimmed.length > open.length + close.length && trimmed.endsWith(close)
    if (trimmed !== open && !isOneLine) {
      md.push(line)
      continue
    }
    let body = trimmed.slice(open.length)
    let end = i
    // TeX forbids a blank line inside display math, so an unclosed opener ends there.
    while (!body.trimEnd().endsWith(close) && end + 1 < lines.length && lines[end + 1]!.trim())
      body += '\n' + lines[++end]
    if (!body.trimEnd().endsWith(close)) {
      md.push(line)
      continue
    }
    const tex = body.trimEnd().slice(0, -close.length).trim()
    if (!tex) {
      md.push(line)
      continue
    }
    flush()
    out.push({ kind: 'math', tex, source: lines.slice(i, end + 1).join('\n') })
    i = end
  }
  flush()
  return out
}

const cache = new Map<string, Rendered>()

export const register: Register = on => {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isSummary) return next(e)
    const segments = split(e.props.text)
    if (!segments.some(s => s.kind === 'math')) return next(e)

    // Assistant text is indented two columns under the reply bullet.
    const maxCols = Math.min(255, Math.max(8, (e.viewport?.columns ?? 80) - 4))
    const key = (tex: string) => `${maxCols}\0${tex}`
    const missing = [
      ...new Set(segments.flatMap(s => (s.kind === 'math' && !cache.has(key(s.tex)) ? [s.tex] : []))),
    ]
    if (missing.length) {
      // A streaming reply changes the text under a pending render, abandoning
      // this dispatch; the redraw for the newer text renders again.
      const run = await $.process
        .run(['node', `${$.plugin.root}/renderer/render.mjs`], {
          stdin: JSON.stringify({ maxCols, items: missing }),
          timeoutMs: 10_000,
        })
        .catch(() => null)
      if (!run) return next(e)
      if (run.exitCode !== 0) {
        $.ui.log(`tex-images: renderer exited ${run.exitCode}: ${run.stderr.slice(0, 500)}`)
        return next(e)
      }
      const { results } = JSON.parse(run.stdout) as { results: Rendered[] }
      missing.forEach((tex, i) => cache.set(key(tex), results[i] ?? { error: 'no result' }))
      // Oldest first: Map iterates in insertion order.
      for (const old of cache.keys()) {
        if (cache.size <= 500) break
        cache.delete(old)
      }
    }

    const { Box, Image } = $.ui.resolve(e)
    const parts = []
    let isFirst = e.props.isFirstOfReply
    for (const [i, s] of segments.entries()) {
      const rendered = s.kind === 'math' ? cache.get(key(s.tex)) : undefined
      if (s.kind === 'md' || !rendered || 'error' in rendered) {
        const text = s.kind === 'md' ? s.text : s.source
        if (!text.trim()) continue
        const drawn = await next({ ...e, props: { ...e.props, text, isFirstOfReply: isFirst } })
        // Only the block that opens a reply carries the bullet and its gutter.
        parts.push(
          isFirst ? drawn : (
            <Box key={`t${i}`} paddingLeft={2}>
              {drawn}
            </Box>
          ),
        )
        isFirst = false
        continue
      }
      parts.push(
        <Box key={`m${i}`} paddingLeft={2} marginTop={1}>
          <Image source={{ png: rendered.png }} columns={rendered.cols} rows={rendered.rows} alt={s.tex} />
        </Box>,
      )
    }
    return <Box flexDirection="column">{parts}</Box>
  })
}
