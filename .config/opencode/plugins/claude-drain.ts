// Sends each new Claude Code (`claude-agent`) Opus session to the account in
// `providers.claude-agent.settings.configDir` whose 7-day window resets soonest, so what it has
// left is used before the reset wipes it. Each account gets a copy of the model with its own
// `configDir`. A session keeps its account until it compacts or the account runs out, and a request
// refused for a limit or a missing login retries on the next one. Conversations that started before
// routing keep the built-in rotation.
import { Model, Plugin } from "@opencode/plugin/effect"
import { DateTime, Effect } from "effect"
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
const WEEK_MS = 7 * 24 * 60 * 60_000
// The usage endpoint answers about one request per account every 2 minutes, and 429 to the rest.
const POLL_MS = 5 * 60_000
// How long a refused account is skipped when the error has no reset time.
const REFUSED_MS = 30 * 60_000
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
// "You've hit your weekly limit · resets …", "… limit reached … Resets at …" and "… not logged in. Run `claude auth login` …".
const REFUSED = /limit.*\breset|claude auth login/is

interface Reading {
  readonly used: number
  readonly resetsAt: number | null
  /** When a window at 100% resets. */
  readonly blockedUntil: number
  readonly at: number
}

interface Account {
  readonly dir: string
  readonly name: string
}

interface State extends Account {
  readonly reading?: Reading
  readonly refusedUntil: number
  readonly polledAt: number
}

const run = promisify(execFile)
const DEFAULT_DIR = path.join(homedir(), ".claude")
let accounts: Account[] = []
// Bases whose per-account copies exist in the current catalog.
const ready = new Set<string>()

// Same expansion as the provider's `configDirs`, so the keychain item names match Claude Code's.
function expand(value: unknown) {
  return (Array.isArray(value) ? value : [value])
    .filter((item): item is string => typeof item === "string")
    .map((item) => path.resolve(item.startsWith("~/") ? path.join(homedir(), item.slice(2)) : item))
}

const modelID = (base: string, account: Account) => `${base}-via-${account.name}`

function routed(id: string) {
  for (const base of BASES) for (const account of accounts) if (modelID(base, account) === id) return { base, account }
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

async function usage(dir: string): Promise<Reading> {
  const at = Date.now()
  const bearer = await token(dir)
  if (!bearer) throw new Error("not logged in")
  const response = await fetch(USAGE_URL, {
    headers: { Authorization: `Bearer ${bearer}`, "anthropic-beta": "oauth-2025-04-20" },
    signal: AbortSignal.timeout(4000),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const windows = (await response.json()) as Record<string, any>
  const week = windows.seven_day
  if (typeof week?.utilization !== "number") throw new Error("no seven_day window")
  // Other windows, like `extra_usage` (a monthly budget) or `seven_day_sonnet`, reach 100% without refusing Opus.
  const full = [windows.five_hour, week, windows.seven_day_opus].filter((window) => window?.utilization >= 100)
  return {
    used: week.utilization,
    resetsAt: Date.parse(week.resets_at) || null,
    blockedUntil: Math.max(0, ...full.map((window) => Date.parse(window.resets_at) || at + REFUSED_MS)),
    at,
  }
}

// The account's limits as Claude Code reported them with a reply.
function reported(native: Record<string, any> | undefined, at: number): Reading | undefined {
  const week = native?.rateLimit?.unifiedWindows?.seven_day
  if (typeof week?.utilization !== "number") return
  return { used: Math.round(week.utilization * 100), resetsAt: week.resetsAt * 1000 || null, blockedUntil: 0, at }
}

// An account idle since its weekly reset has a full week, which polling can't tell once its login token expires.
function roll(reading: Reading, now: number): Reading {
  if (!reading.resetsAt || reading.resetsAt > now) return reading
  const weeks = Math.floor((now - reading.resetsAt) / WEEK_MS) + 1
  return { ...reading, used: 0, resetsAt: reading.resetsAt + weeks * WEEK_MS }
}

const BLOCKED = 3
function rank({ reading }: State, now: number) {
  if (!reading) return 1
  if (reading.blockedUntil > now) return BLOCKED
  return 100 - reading.used >= MIN_LEFT ? 0 : 2
}

// Soonest reset first among accounts with room, then accounts without a reading, the nearly empty ones, and the full
// ones. Only a refusal rules an account out, because a reading can be wrong.
function pick(states: State[], now: number) {
  return states
    .filter((state) => state.refusedUntil <= now)
    .sort(
      (a, b) =>
        rank(a, now) - rank(b, now) || (a.reading?.resetsAt ?? Infinity) - (b.reading?.resetsAt ?? Infinity) || 0,
    )[0]
}

const iso = (time: number | null | undefined) => (time ? new Date(time).toISOString() : undefined)

const summary = (states: State[], now: number) =>
  states.map((state) => ({
    account: state.name,
    used: state.reading?.used,
    resetsAt: iso(state.reading?.resetsAt),
    readAt: iso(state.reading?.at),
    out: state.refusedUntil > now || rank(state, now) === BLOCKED,
  }))

export default Plugin.define({
  id: "local.claude-drain",
  effect: Effect.fn(function* (ctx) {
    const scope = yield* Effect.scope

    // opencode runs one copy of this module per open project, so they share what they know through storage.
    const load = () =>
      Effect.forEach(accounts, (account) =>
        Effect.gen(function* () {
          const reading = (yield* ctx.storage.get(`reading:${account.dir}`)) as Reading | undefined
          return {
            ...account,
            reading: reading && roll(reading, Date.now()),
            refusedUntil: Number((yield* ctx.storage.get(`refused:${account.dir}`)) ?? 0),
            polledAt: Number((yield* ctx.storage.get(`polled:${account.dir}`)) ?? 0),
          } satisfies State
        }),
      )

    const save = Effect.fn(function* (account: Account, reading: Reading) {
      const last = (yield* ctx.storage.get(`reading:${account.dir}`)) as Reading | undefined
      if (!last || last.at < reading.at) yield* ctx.storage.set(`reading:${account.dir}`, { ...reading })
    })

    const poll = yield* Effect.gen(function* () {
      const now = Date.now()
      const due = (yield* load()).filter((state) => now - Math.max(state.reading?.at ?? 0, state.polledAt) >= POLL_MS)
      for (const account of due) yield* ctx.storage.set(`polled:${account.dir}`, now)
      yield* Effect.forEach(
        due,
        (account) =>
          Effect.tryPromise({ try: () => usage(account.dir), catch: String }).pipe(
            Effect.flatMap((reading) => save(account, reading)),
            Effect.catch((error) =>
              Effect.logWarning("claude-drain: no usage reading", { account: account.name, error }),
            ),
          ),
        { concurrency: "unbounded", discard: true },
      )
    }).pipe(Effect.cachedWithTTL("1 minute"))

    yield* ctx.model.transform((models) => {
      const dirs = expand(models.provider.get(PROVIDER)?.provider.settings?.configDir)
      accounts = dirs.map((dir, index) => {
        const name = path.basename(dir).replace(/^\./, "")
        const first = dirs.findIndex((other) => path.basename(other) === path.basename(dir)) === index
        return { dir, name: first ? name : `${name}-${index}` }
      })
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
          const messages = yield* ctx.session.context({ sessionID: evt.sessionID }).pipe(Effect.orElseSucceed(() => []))
          let current: Account | undefined
          let history = false
          const readings = new Map<Account, Reading>()
          for (const message of messages) {
            if (message.type !== "assistant" || message.model.providerID !== PROVIDER) continue
            history = true
            const account = routed(message.model.id)?.account
            if (!account) continue
            current = account
            const reading = reported(
              message.native,
              DateTime.toEpochMillis(message.time.completed ?? message.time.created),
            )
            if (reading) readings.set(account, reading)
          }
          for (const [account, reading] of readings) yield* save(account, reading)
          // Started before routing: leave it to the built-in rotation.
          if (!current && history) return
          let states = yield* load()
          if (states.every((state) => state.reading)) yield* poll.pipe(Effect.forkIn(scope))
          else {
            yield* poll
            states = yield* load()
          }
          const now = Date.now()
          const own = states.find((state) => state.dir === current?.dir)
          const account = own && own.refusedUntil <= now && rank(own, now) !== BLOCKED ? own : pick(states, now)
          if (!account) return
          if (account !== own)
            yield* Effect.logInfo("claude-drain: session account", {
              sessionID: evt.sessionID,
              from: own?.name,
              to: account.name,
              accounts: summary(states, now),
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
          if (!account || !REFUSED.test(evt.error.message)) return
          const now = Date.now()
          const until = now + Math.max(evt.error.retryAfterMs ?? REFUSED_MS, 60_000)
          yield* ctx.storage.set(`refused:${account.dir}`, until)
          const next = pick(yield* load(), now)
          yield* Effect.logWarning("claude-drain: account refused", {
            from: account.name,
            to: next?.name,
            until: iso(until),
            error: evt.error.message,
          })
          // One try per account: a compaction can't change accounts, so it would be re-sent to this one 10 times.
          if (next && evt.attempt <= accounts.length) evt.decision = { retry: true, delay: 0 }
        }),
      { providerID: PROVIDER },
    )
  }),
})
