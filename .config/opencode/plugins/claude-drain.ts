// Sends each new Claude Code (`claude-agent`) Opus session to the account in
// `providers.claude-agent.settings.configDir` whose 7-day window resets soonest, so what it has
// left is used before the reset wipes it. Each account gets a copy of the model with its own
// `configDir`. A session keeps its account until that account runs out, and a refusal for a limit
// retries on the next one. Conversations that started before routing keep the built-in rotation.
import { Model, Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const PROVIDER = "claude-agent"
const BASES = ["opus"]
// New sessions skip an account with less than this many percent of its week left; sessions already on it keep draining it.
const MIN_LEFT = 5
const FRESH_MS = 60_000
// How long a reading outlives failed reads, and how long a refused account without a reading is skipped.
const STALE_MS = 30 * 60_000
const REFUSED_MS = 30 * 60_000
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
// Claude Code's "You've hit your weekly limit · resets …" and opencode's "… limit reached … Resets at …".
const LIMIT = /limit.*\breset/is

interface Reading {
  readonly used: number
  readonly resetsAt: number
  /** Until when a window at 100% refuses requests. */
  readonly blockedUntil: number
  readonly at: number
}

interface Account {
  readonly dir: string
  readonly name: string
  reading?: Reading
  refusedUntil: number
}

const run = promisify(execFile)
const DEFAULT_DIR = path.join(homedir(), ".claude")
let accounts: Account[] = []
// Bases whose per-account copies exist in the current catalog.
const ready = new Set<string>()
let refreshing: Promise<void> | undefined
let refreshedAt = 0

// Same expansion as the provider's `configDirs`, so the keychain item names match Claude Code's.
function expand(value: unknown) {
  return (Array.isArray(value) ? value : [value])
    .filter((item): item is string => typeof item === "string")
    .map((item) => path.resolve(item.startsWith("~/") ? path.join(homedir(), item.slice(2)) : item))
}

const modelID = (base: string, account: Account) => `${base}-via-${account.name}`

function routed(id: string) {
  for (const base of BASES)
    for (const account of accounts) if (modelID(base, account) === id) return { base, account }
}

async function token(dir: string): Promise<string | undefined> {
  const file = await readFile(path.join(dir, ".credentials.json"), "utf8").catch(() => undefined)
  if (file) return JSON.parse(file)?.claudeAiOauth?.accessToken
  const service =
    dir === DEFAULT_DIR
      ? "Claude Code-credentials"
      : `Claude Code-credentials-${createHash("sha256").update(dir).digest("hex").slice(0, 8)}`
  for (const account of [["-a", userInfo().username], []]) {
    const found = await run("/usr/bin/security", ["find-generic-password", ...account, "-s", service, "-w"], {
      timeout: 4000,
    }).catch(() => undefined)
    if (found) return JSON.parse(found.stdout)?.claudeAiOauth?.accessToken
  }
}

const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN)

async function read(account: Account) {
  const now = Date.now()
  try {
    const bearer = await token(account.dir)
    if (!bearer) throw new Error("no token")
    const response = await fetch(USAGE_URL, {
      headers: { Authorization: `Bearer ${bearer}`, "anthropic-beta": "oauth-2025-04-20" },
      signal: AbortSignal.timeout(4000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const usage = (await response.json()) as Record<string, any>
    const week = usage.seven_day
    if (typeof week?.utilization !== "number") throw new Error("no seven_day window")
    let blockedUntil = 0
    for (const window of Object.values(usage))
      if (typeof window?.utilization === "number" && window.utilization >= 100)
        blockedUntil = Math.max(blockedUntil, time(window.resets_at) || now + REFUSED_MS)
    account.reading = { used: week.utilization, resetsAt: time(week.resets_at) || Infinity, blockedUntil, at: now }
  } catch {
    if (account.reading && now - account.reading.at > STALE_MS) account.reading = undefined
  }
}

function refresh() {
  refreshing ??= Promise.all(accounts.map(read)).then(() => {
    refreshedAt = Date.now()
    refreshing = undefined
  })
  return refreshing
}

const out = (account: Account, now: number) =>
  account.refusedUntil > now || (account.reading?.blockedUntil ?? 0) > now

// Soonest reset first among accounts with room, then accounts without a reading, then the nearly empty ones.
function pick(now: number) {
  const rank = (account: Account) =>
    account.reading === undefined ? 1 : 100 - account.reading.used >= MIN_LEFT ? 0 : 2
  return accounts
    .filter((account) => !out(account, now))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (rank(a) === 1 ? 0 : a.reading!.resetsAt - b.reading!.resetsAt) ||
        accounts.indexOf(a) - accounts.indexOf(b),
    )[0]
}

const summary = () =>
  accounts.map((account) => ({
    account: account.name,
    used: account.reading?.used,
    resetsAt: Number.isFinite(account.reading?.resetsAt) ? new Date(account.reading!.resetsAt).toISOString() : undefined,
    out: out(account, Date.now()),
  }))

export default Plugin.define({
  id: "local.claude-drain",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.model.transform((models) => {
      const dirs = expand(models.provider.get(PROVIDER)?.provider.settings?.configDir)
      accounts = dirs.map(
        (dir, index) =>
          accounts.find((account) => account.dir === dir) ?? {
            dir,
            name: dirs.findIndex((other) => path.basename(other) === path.basename(dir)) === index
              ? path.basename(dir).replace(/^\./, "")
              : `${path.basename(dir).replace(/^\./, "")}-${index}`,
            refusedUntil: 0,
          },
      )
      ready.clear()
      if (accounts.length < 2) return
      for (const base of BASES) {
        const source = models.get(PROVIDER, base)
        if (!source) continue
        for (const account of accounts) {
          models.update(PROVIDER, modelID(base, account), (model) => {
            Object.assign(model, structuredClone(source), {
              name: `${source.name} (${account.name})`,
              settings: { ...source.settings, configDir: account.dir },
              // Pickers skip deprecated models; clients still find its context limit.
              status: "deprecated",
            })
          })
        }
        ready.add(base)
      }
    })

    yield* ctx.session.hook(
      "experimental.model.resolve",
      (evt) =>
        Effect.gen(function* () {
          const base = routed(evt.model.id)?.base ?? evt.model.id
          if (!ready.has(base)) return
          // The first request waits for readings; later ones use what is there and refresh behind it.
          if (refreshedAt === 0) yield* Effect.promise(refresh)
          else if (Date.now() - refreshedAt > FRESH_MS) void refresh()
          const messages = yield* ctx.session
            .context({ sessionID: evt.sessionID })
            .pipe(Effect.orElseSucceed(() => []))
          let current: Account | undefined
          let history = false
          for (const message of messages)
            if (message.type === "assistant" && message.model.providerID === PROVIDER) {
              history = true
              current = routed(message.model.id)?.account ?? current
            }
          // Started before routing: leave it to the built-in rotation.
          if (!current && history) return
          const now = Date.now()
          const account = current && !out(current, now) ? current : pick(now)
          if (!account) return
          if (account !== current)
            yield* Effect.logInfo("claude-drain: session account", {
              sessionID: evt.sessionID,
              from: current?.name,
              to: account.name,
              accounts: summary(),
            })
          evt.model = Model.Ref.make({ ...evt.model, id: Model.ID.make(modelID(base, account)) })
        }),
      { providerID: PROVIDER },
    )

    yield* ctx.session.hook(
      "retry",
      (evt) =>
        Effect.gen(function* () {
          const account = routed(evt.model.id)?.account
          if (!account || !LIMIT.test(evt.error.message)) return
          account.refusedUntil = Date.now() + REFUSED_MS
          yield* Effect.promise(refresh)
          const next = pick(Date.now())
          yield* Effect.logInfo("claude-drain: limit refused", { from: account.name, to: next?.name })
          if (next) evt.decision = { retry: true, delay: 0 }
        }),
      { providerID: PROVIDER },
    )
  }),
})
