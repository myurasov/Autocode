/*
 * The settings definitions: each setting's kind, scope, default and help, the
 * checks that normalize a value, and the resolution of an agent's values from
 * the settings layers.
 */

import { formatDuration, parseDuration } from "./durations.ts"
import { AutocodeError } from "./errors.ts"
import { isReservedId, isValidId } from "./ids.ts"
import { matchesGlob, matchesPattern, parsePattern } from "./patterns.ts"

/*
 * Two groups, and every setting's name has its group in front (1.3.0; the
 * owner, 2026-11-29: "separate settings into groups - for the server and
 * for agents ... and prefix each one with server., agent., etc."):
 * server.NAME is the server's alone; agent.NAME holds per agent: its
 * built-in default, the value for all agents, the first rule whose pattern
 * matches the agent's ID, the agent's own value. The agents' settings have
 * a topic each (headings on the Settings tab and in the docs, not names)
 * and stand in the topics' order.
 */
export const TOPICS = [
  "Delivery",
  "Asks",
  "Wakes and Jobs",
  "Session",
  "Costs",
  "Retries",
  "Model Fallback",
] as const
export type Topic = (typeof TOPICS)[number]

export type SettingValue = string | number | boolean
type Kind =
  | "mode"
  | "duration"
  | "int"
  | "enum"
  | "text"
  | "usd"
  | "percent"
  | "compact"
  | "bool"
  | "timezone"
  | "listen"
  | "models"
  | "senders"

export interface SettingDef {
  kind: Kind
  scope: "agent" | "server"
  // of an agent's setting: the heading it stands under
  topic?: Topic
  default: SettingValue | (() => SettingValue)
  values?: readonly string[]
  min?: number
  // read for the IDs of runs only (1.6.6): an agent is not told when it
  // changes
  runs?: true
  help: string
}

export const SETTINGS: Record<string, SettingDef> = {
  "agent.min_interval": {
    kind: "duration",
    scope: "agent",
    topic: "Delivery",
    default: "1m",
    help:
      "a prompt starts a turn at most this often; so do wakes that go into a " +
      "running turn",
  },
  "agent.max_tool_wait": {
    kind: "duration",
    scope: "agent",
    topic: "Delivery",
    default: "5m",
    help: "the longest a tool waits inside a turn",
  },
  // 1.7.0 (the owner, 2026-12-27: "a"): messages that are not urgent
  "agent.buffer_every": {
    kind: "duration",
    scope: "agent",
    topic: "Delivery",
    default: "10m",
    help:
      "messages that are not urgent come together, in one prompt, at most " +
      "this often; 0: as all others",
  },
  "agent.buffer_from": {
    kind: "senders",
    scope: "agent",
    topic: "Delivery",
    default: "none",
    help:
      "whose messages count as not urgent: agents' IDs or patterns with " +
      "commas between them, or none",
  },
  // Tier 0d: who handles an ask; also agent:<id> (another agent) and
  // job:<name> (a run of a job, tier 0f). The values that answer at once
  // are auto_answer and allow since 1.1.0-rc6 (see RENAMED_VALUES).
  "agent.question_mode": {
    kind: "mode",
    scope: "agent",
    topic: "Asks",
    default: "ask",
    values: ["ask", "auto_answer"],
    help:
      "questions go to the owner (ask), are answered at once " +
      "(auto_answer), or go to agent:<id> or job:<name>",
  },
  "agent.auto_answer_text": {
    kind: "text",
    scope: "agent",
    topic: "Asks",
    default:
      "Act according to your best judgement " +
      "and safe practices to achieve my goals.",
    help: "the answer given under agent.question_mode auto_answer",
  },
  "agent.permission_mode": {
    kind: "mode",
    scope: "agent",
    topic: "Asks",
    default: "ask",
    values: ["ask", "allow"],
    help:
      "permission prompts go to the owner (ask), are allowed once " +
      "(allow), or go to agent:<id> or job:<name>",
  },
  "agent.approval_mode": {
    kind: "mode",
    scope: "agent",
    topic: "Asks",
    default: "ask",
    values: ["ask", "allow"],
    help:
      "approvals go to the owner (ask), are approved at once (allow), or " +
      "go to agent:<id> or job:<name>",
  },
  // 1.1.0-rc5 (asked for by a project; the owner, 2026-11-22, tabled only
  // the push notice of that list): whether an agent may set periodic wakes
  // for itself. One-time wakes and the owner's own setting are free.
  "agent.wake_mode": {
    kind: "enum",
    scope: "agent",
    topic: "Wakes and Jobs",
    default: "allow",
    values: ["ask", "allow", "deny"],
    help:
      "periodic wakes an agent sets (every, cron, idle): set at once, " +
      "with nobody asked (allow), an approval of the owner first " +
      "(ask), or refused (deny)",
  },
  // The owner, 2026-11-09 (rc2): whether an agent may set jobs of its own:
  // ask (an approval of the owner with the whole definition), allow (at
  // once) or deny.
  "agent.job_mode": {
    kind: "enum",
    scope: "agent",
    topic: "Wakes and Jobs",
    default: "ask",
    values: ["ask", "allow", "deny"],
    help:
      "jobs an agent sets: an approval of the owner first (ask), set at once " +
      "(allow), or refused (deny)",
  },
  "agent.check_timeout": {
    kind: "duration",
    scope: "agent",
    topic: "Wakes and Jobs",
    default: "60s",
    help: "a wake's check is stopped after this long",
  },
  // 1.1.0 (the owner, 2026-11-20): a wake may ask for more time for its own
  // check (a check that does the routine pass), up to this.
  "agent.check_timeout_max": {
    kind: "duration",
    scope: "agent",
    topic: "Wakes and Jobs",
    default: "10m",
    help: "the longest time a wake may ask for its own check",
  },
  "agent.check_output": {
    kind: "int",
    scope: "agent",
    topic: "Wakes and Jobs",
    default: 2000,
    min: 0,
    help: "characters of a check's output put into the prompt",
  },
  // 1.6.6 (the owner, 2026-12-23: "give it 1 minute by def, configurable"):
  // a run that called finish inside a turn is over, and that turn, its
  // last, is stopped when it still runs this long after. Read for the
  // run's ID, so a rule for JOB:* sets it for one job's runs.
  "agent.run_stop_after": {
    kind: "duration",
    scope: "agent",
    topic: "Wakes and Jobs",
    default: "1m",
    runs: true,
    help:
      "a run's last turn is stopped when it still runs this long after " +
      "the run ended (0: at once)",
  },
  // 1.6.7 (the owner, 2026-12-23: "yes" to one day, in place of "until the
  // owner deletes it"): for a job that deletes its sessions. Read for the
  // run's ID, when the run fails.
  "agent.run_keep_failed": {
    kind: "duration",
    scope: "agent",
    topic: "Wakes and Jobs",
    default: "1d",
    values: ["forever"],
    runs: true,
    help:
      "a failed run's session is kept this long, for you to look at, and " +
      "then deleted (0: deleted at once; forever: never deleted)",
  },
  "agent.compact_at": {
    kind: "compact",
    scope: "agent",
    topic: "Session",
    default: "50% max 500000",
    help:
      "compact between turns past this context size: tokens, a " +
      "percentage of the window (with max N, at most N tokens), or off; " +
      "thresholds for models may follow, the first that matches the " +
      "agent's model holds (50% max 500000, */gpt-6.2-*=250000)",
  },
  "agent.expire_after": {
    kind: "duration",
    scope: "agent",
    topic: "Session",
    default: "14d",
    help:
      "unregister an agent this long after its session's last turn " +
      "(0: never)",
  },
  "agent.daily_usd": {
    kind: "usd",
    scope: "agent",
    topic: "Costs",
    default: "off",
    help: "the agent's cap per day, in dollars, or off",
  },
  "agent.cap_warn": {
    kind: "percent",
    scope: "agent",
    topic: "Costs",
    default: "90%",
    help: "warn the agent at this share of a cap",
  },
  // Tier 0b3 (the owner, 2026-11-04): a failed turn is retried every
  // agent.retry_interval, at most agent.retry_attempts times (0: no limit).
  "agent.retry_interval": {
    kind: "duration",
    scope: "agent",
    topic: "Retries",
    default: "1m",
    help: "wait this long after a failed turn before a retry prompt",
  },
  "agent.retry_attempts": {
    kind: "int",
    scope: "agent",
    topic: "Retries",
    default: 0,
    min: 0,
    help: "the most retries of failed turns in a row (0: no limit)",
  },
  // Phase 2 (the owner, 2026-11-09): a reply the content filter blocked is
  // retried once, then the session compacted and retried (retry compact), only
  // retried (retry), or not retried (off).
  "agent.filter_recovery": {
    kind: "enum",
    scope: "agent",
    topic: "Retries",
    default: "retry compact",
    values: ["retry compact", "retry", "off"],
    help:
      "a reply the provider's content filter blocked: a retry, then a " +
      "compaction and a retry (retry compact), one retry (retry), or none " +
      "(off)",
  },
  // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "A context that
  // is too long: compact, then retry"): a turn that failed because the
  // session's context is too long for its model is answered by a
  // compaction and a retry (compact), or handled by its type as before
  // (off).
  "agent.overflow_recovery": {
    kind: "enum",
    scope: "agent",
    topic: "Retries",
    default: "compact",
    values: ["compact", "off"],
    help:
      "a turn that failed because the session's context is too long for " +
      "its model: a compaction at once, then a retry (compact), or none " +
      "(off)",
  },
  // 1.5.2 (the owner, 2026-12-13: an alert that an agent's effort was no
  // longer offered, hours after the model offered it again; "yes" to
  // setting it back): an effort that an agent lost is set back between
  // turns once its model offers it again (server/src/effort-back.ts).
  "agent.effort_return": {
    kind: "duration",
    scope: "agent",
    topic: "Retries",
    default: "10m",
    help:
      "set an effort that the agent lost back this long after the loss, " +
      "once its model offers it again; then after twice the wait each " +
      "time, at most 8h apart (0: never by itself)",
  },
  // 1.5.0 (the owner, 2026-12-12: "i want to implement the ability to auto
  // switch the model and/or provider after X retries"): an agent whose
  // model keeps failing goes on with the model's substitute, from the
  // server's table (server/src/fallback.ts), and comes back.
  "agent.fallback": {
    kind: "enum",
    scope: "agent",
    topic: "Model Fallback",
    default: "on",
    values: ["on", "off"],
    help:
      "when the agent's model keeps failing: go on with the model's " +
      "substitute from the table Model Fallback (on), or stay and be " +
      "retried (off)",
  },
  "agent.fallback_after": {
    kind: "int",
    scope: "agent",
    topic: "Model Fallback",
    default: 3,
    min: 1,
    help:
      "failed turns in a row on a model before the agent goes on with " +
      "its substitute",
  },
  // 1.10.0 (the owner, 2026-12-31: a short rate limit had moved 23 sessions
  // to another provider, some at their first failure).
  "agent.rate_limit_wait": {
    kind: "duration",
    scope: "agent",
    topic: "Model Fallback",
    default: "10m",
    help:
      "at a short rate limit: stay on the model and retry, with growing " +
      "pauses, for this long before the agent goes on with its " +
      "substitute (0: count it like any other failure)",
  },
  // 1.5.4 (the owner, 2026-12-18, of an agent that stood in the error
  // state after the program that runs its model exited: "lets do retries
  // and if the error persist, switch to another model (add setting for
  // that)"): whether a failure OpenCode cannot name counts for the
  // fallback, as the provider's own failures do.
  "agent.fallback_unknown": {
    kind: "enum",
    scope: "agent",
    topic: "Model Fallback",
    default: "on",
    values: ["on", "off"],
    help:
      "a turn that failed for a reason OpenCode could not name " +
      "(provider.unknown): count it as the model failing (on), or only " +
      "retry it (off)",
  },
  "agent.fallback_return": {
    kind: "duration",
    scope: "agent",
    topic: "Model Fallback",
    // the auto-return (the owner, 2026-12-12: "an option \"auto-return\" so
    // that agents are returned to original model/effort when problem with
    // model/provider is resolved"; "if we already built it, then release
    // in 1.5.0"): 0 turns it off
    default: "30m",
    help:
      "try the agent's own model again this long after it left it (0: " +
      "never by itself, only once the model is marked up)",
  },
  "server.timezone": {
    kind: "timezone",
    scope: "server",
    default: () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    help: "the server's time zone (days for caps, the default for cron)",
  },
  "server.listen": {
    kind: "listen",
    scope: "server",
    default: "localhost,tailscale:4848",
    help: "addresses and port to listen on (used at start)",
  },
  "server.history_days": {
    kind: "int",
    scope: "server",
    default: 30,
    min: 1,
    help: "days of history kept",
  },
  // 1.6.10 (the owner, 2026-12-24: "yes" to an alert for a model whose
  // calls have no price): the ones that cost nothing, or are paid otherwise.
  "server.free_models": {
    kind: "models",
    scope: "server",
    default:
      "ollama/*, lmstudio/*, llama.cpp/*, vllm/*, opencode/*-free, *:free",
    help:
      "models that are free on purpose, a comma list of model IDs with * " +
      "wildcards (none: no model): you are not told that their calls have " +
      "no price",
  },
  // 1.0.1 (the owner, 2026-11-19: "fix for stale host records"): a server
  // held 299 host records, 4 online.
  "server.host_expire_after": {
    kind: "duration",
    scope: "server",
    default: "1d",
    help: "forget a host this long after it went offline (0: never)",
  },
  // 1.1.0 (the owner, 2026-11-20): a message to the owner marked as a
  // report needs no answer; one left open closes by itself.
  "server.report_close_after": {
    kind: "duration",
    scope: "server",
    default: "7d",
    help: "close a report in the Inbox this long after it came (0: never)",
  },
  // 1.3.0 (the owner, 2026-11-29: "add a server setting
  // "server.active_threshold" ... that setting will be used to determine
  // "active" agents", then "lets make it 3h"): only active agents are told
  // at once when their settings change.
  "server.active_threshold": {
    kind: "duration",
    scope: "server",
    default: "3h",
    help:
      "an agent counts as active this long after its last activity " +
      "(0: every agent does)",
  },
}

export type SettingsValues = Record<string, SettingValue>

export function builtinDefaults(): SettingsValues {
  const out: SettingsValues = {}
  for (const [key, def] of Object.entries(SETTINGS))
    out[key] = typeof def.default === "function" ? def.default() : def.default
  return out
}

function fail(key: string, message: string): never {
  throw new AutocodeError("bad_setting", `${key}: ${message}`)
}

/*
 * The names that three values of the mode settings had until 1.1.0-rc5,
 * each with its name now (the owner, 2026-11-22, after a table of the five
 * mode settings: "lets rename: "approve" to "allow" "auto" to "auto_answer"
 * "off" to "deny""; agents had read approve as "needs approval"). An old
 * name is refused with the new one, never taken as a second name; migration
 * 30 renames what a database holds, and a stored one that it missed reads
 * as the new one (currentValue). `off` of the other settings
 * (agent.compact_at, agent.daily_usd, a job's run_usd,
 * agent.filter_recovery) means "not in use" and stays.
 */
export const RENAMED_VALUES: Record<string, Record<string, string>> = {
  "agent.question_mode": { auto: "auto_answer" },
  "agent.permission_mode": { approve: "allow" },
  "agent.approval_mode": { approve: "allow" },
  "agent.job_mode": { approve: "allow", off: "deny" },
  "agent.wake_mode": { approve: "allow", off: "deny" },
}

/*
 * The settings' names until 1.2.3, which had no group in front. An old
 * name is refused with the new one, never taken as a second name
 * (renamedSetting); migration 34 renames what a database holds, and a
 * stored one that it missed reads as the new one (currentKey). A setting
 * that came with the groups or later never had another name.
 */
const UNGROUPED: Record<"agent" | "server", readonly string[]> = {
  agent: [
    "min_interval",
    "max_tool_wait",
    "question_mode",
    "auto_answer_text",
    "permission_mode",
    "approval_mode",
    "wake_mode",
    "job_mode",
    "check_timeout",
    "check_timeout_max",
    "check_output",
    "compact_at",
    "expire_after",
    "daily_usd",
    "cap_warn",
    "retry_interval",
    "retry_attempts",
    "filter_recovery",
  ],
  server: [
    "timezone",
    "listen",
    "history_days",
    "host_expire_after",
    "report_close_after",
  ],
}

// The name that a setting's name from before 1.3.0 has now, or undefined.
export function renamedSetting(key: string): string | undefined {
  for (const group of ["agent", "server"] as const)
    if (UNGROUPED[group].includes(key)) return `${group}.${key}`
  return undefined
}

// A stored name as it reads now: one from before 1.3.0 as its new one.
export function currentKey(key: string): string {
  return renamedSetting(key) ?? key
}

// A name from before 1.3.0 is refused, with its new one.
export function refuseRenamed(key: string): void {
  const now = renamedSetting(key)
  if (now) fail(key, `is now "${now}" (renamed in 1.3.0)`)
}

// The name that an old name of a mode value has now, or undefined.
function renamed(key: string, value: string): string | undefined {
  const names = Object.hasOwn(RENAMED_VALUES, key) ? RENAMED_VALUES[key]! : {}
  return Object.hasOwn(names, value) ? names[value] : undefined
}

/*
 * A stored value as it reads now: an old name of a mode value reads as its
 * new one. Migration 30 renames what the server wrote (compact JSON); a
 * database edited by hand may hold an old name that it missed, which would
 * make every later change fail its check and turn a stored `off` into
 * "ask" (the review before 1.1.0-rc6). The next change writes the new name.
 */
export function currentValue(key: string, value: SettingValue): SettingValue {
  return (typeof value === "string" ? renamed(key, value) : undefined) ?? value
}

// What to say of a value that is not one of a setting's: its new name
// first, when it is an old one (whatever its case).
function notOneOf(key: string, value: string, expected: string): never {
  const now = renamed(key, value.toLowerCase())
  return fail(
    key,
    now
      ? `"${value}" is now "${now}" (renamed in 1.1.0-rc6); ${expected}`
      : expected,
  )
}

// The definition of a setting, or undefined: never a member of Object.prototype
// ("constructor", "toString").
export function settingDef(key: string): SettingDef | undefined {
  return Object.hasOwn(SETTINGS, key) ? SETTINGS[key] : undefined
}

// An object without a prototype, so that any key (an agent ID such as
// "__proto__") is an ordinary own key.
export function record<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

export interface ListenAddress {
  host: string
  port: number
}

const HOST_LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/

/*
 * "localhost,tailscale:4848" or "127.0.0.1:4848,0.0.0.0:4849": names separated
 * by commas, each with its own port or the port of the next name that has one.
 * Names: localhost, tailscale, IPv4 addresses and host names.
 */
export function parseListen(text: string): ListenAddress[] {
  const entries = text.split(",").map((e) => e.trim())
  const out: ListenAddress[] = []
  let port: number | undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] ?? ""
    const at = entry.lastIndexOf(":")
    const host = at >= 0 ? entry.slice(0, at) : entry
    if (at >= 0) {
      const digits = entry.slice(at + 1)
      if (!/^\d{1,5}$/.test(digits) || Number(digits) > 65535)
        throw new AutocodeError(
          "bad_listen",
          `bad port in ${JSON.stringify(entry)}`,
        )
      port = Number(digits)
    }
    if (port === undefined)
      throw new AutocodeError(
        "bad_listen",
        `${JSON.stringify(text)} needs a port at the end`,
      )
    if (!host.split(".").every((label) => HOST_LABEL.test(label)))
      throw new AutocodeError(
        "bad_listen",
        `${JSON.stringify(host)} is not a host name or IPv4 address`,
      )
    out.unshift({ host, port })
  }
  return out
}

function percent(key: string, text: string): string {
  const m = /^(\d{1,3})%$/.exec(text)
  const n = Number(m?.[1])
  if (!m || n < 1 || n > 100)
    fail(
      key,
      `expected a percentage from 1% to 100% (got ${JSON.stringify(text)})`,
    )
  return `${n}%`
}

// A model's ID as OpenCode writes it (provider/model), with * wildcards.
const COMPACT_MODEL = /^[A-Za-z0-9._:/@+*-]{1,200}$/
const MAX_COMPACT_MODELS = 20

// One compaction threshold: tokens, a share of the window, or off.
function compactValue(key: string, text: unknown): SettingValue {
  if (text === "off") return "off"
  if (typeof text === "number" || /^\d+$/.test(String(text))) {
    const n = Number(text)
    // OpenCode's system prompt and tools alone are about 10k tokens
    if (!Number.isInteger(n) || n < 10_000)
      fail(key, "expected at least 10000 tokens")
    return n
  }
  const m = /^(\d{1,3}%)(?:\s+max\s+(\d+))?$/.exec(String(text))
  if (!m)
    fail(
      key,
      "expected tokens, a percentage (50%), a percentage with a cap " +
        "(50% max 500000), or off; thresholds for models may follow " +
        "(50% max 500000, */gpt-6.2-*=250000)",
    )
  const p = percent(key, m[1] ?? "")
  return m[2] ? `${p} max ${Number(m[2])}` : p
}

/*
 * The compaction threshold that holds for a model (1.1.0-rc7): of a
 * agent.compact_at value with thresholds for models, the first entry whose
 * pattern matches the whole model ID (case-sensitive, * for any run of
 * characters); else its default part, also while the model is not known. A
 * plain value is itself. What comes back is tokens, a share of the window
 * ("50%", "50% max 500000") or "off". An entry whose value is none of
 * these (a store edited by hand) does not hold: the default does, so that
 * a bad entry never turns compaction off.
 */
export function compactFor(
  setting: SettingValue,
  model: string | null | undefined,
): SettingValue {
  if (typeof setting !== "string" || !setting.includes(",")) return setting
  const [first = "", ...rest] = setting.split(",").map((part) => part.trim())
  const plain = (text: string): SettingValue =>
    /^\d+$/.test(text) ? Number(text) : text
  if (model)
    for (const part of rest) {
      const eq = part.indexOf("=")
      if (eq <= 0) continue
      if (!matchesGlob(part.slice(0, eq).trim(), model)) continue
      try {
        return compactValue("agent.compact_at", part.slice(eq + 1).trim())
      } catch {
        break
      }
    }
  return plain(first)
}

/*
 * Whether a model is free on purpose, by a server.free_models value: one of
 * its patterns matches the whole ID (case-sensitive, * for any run of
 * characters).
 */
export function isFreeModel(setting: SettingValue, model: string): boolean {
  const list = String(setting)
  return (
    list !== "none" &&
    list.split(",").some((part) => matchesGlob(part.trim(), model))
  )
}

// Whether agent.buffer_from names a sender.
export function buffersFrom(setting: SettingValue, from: string): boolean {
  const list = String(setting)
  return (
    list !== "none" &&
    list.split(",").some((part) => matchesGlob(part.trim(), from))
  )
}

export function normalizeSetting(key: string, value: unknown): SettingValue {
  const def = settingDef(key)
  if (!def) {
    refuseRenamed(key)
    return fail(key, "no such setting")
  }
  const text = typeof value === "string" ? value.trim() : value
  switch (def.kind) {
    case "duration": {
      // (a word of its own: agent.run_keep_failed's forever)
      if (def.values?.includes(String(text))) return String(text)
      try {
        return formatDuration(parseDuration(text as string | number))
      } catch {
        return fail(
          key,
          "expected a duration like 90s, 5m or 1h30m" +
            (def.values ? `, or ${def.values.join(", ")}` : "") +
            ` (got ${JSON.stringify(value)})`,
        )
      }
    }
    case "int": {
      const n =
        typeof text === "number"
          ? text
          : /^\d+$/.test(String(text))
            ? Number(text)
            : Number.NaN
      if (!Number.isInteger(n) || n < (def.min ?? 0))
        fail(key, `expected a whole number of at least ${def.min ?? 0}`)
      return n
    }
    case "enum":
      if (!def.values?.includes(String(text)))
        notOneOf(key, String(text), `expected one of ${def.values?.join(", ")}`)
      return String(text)
    case "mode": {
      const value = String(text)
      if (def.values?.includes(value)) return value
      const m = /^(agent|job):(.+)$/.exec(value)
      if (m && isValidId(m[2]!) && !isReservedId(m[2]!)) return value
      return notOneOf(
        key,
        value,
        `expected ${def.values?.join(", ")}, agent:<id> or job:<name>`,
      )
    }
    case "text":
      if (typeof text !== "string" || !text || text.length > 2000)
        fail(key, "expected text of 1 to 2000 characters")
      return text
    case "senders":
    case "models": {
      if (text === "none") return "none"
      const parts =
        typeof text === "string"
          ? text
              .split(",")
              .map((part) => part.trim())
              .filter((part) => part)
          : []
      if (
        !parts.length ||
        String(text).length > 2000 ||
        parts.some((part) => /[\s=]/.test(part))
      )
        fail(
          key,
          (def.kind === "senders"
            ? "expected agents' IDs, with * wildcards and "
            : "expected models' IDs (provider/model), with * wildcards and ") +
            `commas between them, or none (got ${JSON.stringify(value)})`,
        )
      return [...new Set(parts)].join(", ")
    }
    case "usd": {
      if (text === "off") return "off"
      const n =
        typeof text === "number"
          ? text
          : /^\$?\d+(\.\d+)?$/.test(String(text))
            ? Number(String(text).replace(/^\$/, ""))
            : Number.NaN
      if (!Number.isFinite(n) || n < 0)
        fail(
          key,
          "expected a dollar amount like 12.50 or $12.50, or off " +
            `(got ${JSON.stringify(value)})`,
        )
      return n
    }
    case "percent":
      return percent(key, String(text))
    case "compact": {
      if (typeof text !== "string" || !text.includes(","))
        return compactValue(key, text)
      /*
       * Thresholds for models after the default (1.1.0-rc7):
       * "50% max 500000, <model pattern>=250000, ...".
       */
      const [first = "", ...rest] = text.split(",").map((part) => part.trim())
      if (first.includes("="))
        fail(
          key,
          "the first part is the default threshold, without a model " +
            `(got ${JSON.stringify(first)})`,
        )
      if (rest.length > MAX_COMPACT_MODELS)
        fail(key, `at most ${MAX_COMPACT_MODELS} thresholds for models`)
      const entries = rest.map((part) => {
        const eq = part.indexOf("=")
        const pattern = eq < 0 ? "" : part.slice(0, eq).trim()
        if (!COMPACT_MODEL.test(pattern))
          fail(
            key,
            "a threshold for a model is written PATTERN=VALUE, the pattern " +
              "a model's ID (provider/model) with * wildcards " +
              `(got ${JSON.stringify(part)})`,
          )
        try {
          return `${pattern}=${compactValue(key, part.slice(eq + 1).trim())}`
        } catch (err) {
          return fail(
            key,
            `for ${pattern}: ${(err as Error).message.replace(`${key}: `, "")}`,
          )
        }
      })
      return [String(compactValue(key, first)), ...entries].join(", ")
    }
    case "bool":
      if (text === true || text === "true" || text === "on") return true
      if (text === false || text === "false" || text === "off") return false
      return fail(key, "expected true or false")
    case "timezone":
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: String(text) })
        return String(text)
      } catch {
        return fail(key, `unknown time zone ${JSON.stringify(value)}`)
      }
    case "listen": {
      let addresses: ListenAddress[] = []
      try {
        addresses = parseListen(String(text))
      } catch (err) {
        fail(
          key,
          `${(err as Error).message}; expected names and a port, ` +
            "like localhost,tailscale:4848",
        )
      }
      if (addresses.some((a) => a.port < 1))
        fail(key, "ports go from 1 to 65535")
      return String(text)
    }
  }
}

export interface SettingRule {
  match: string
  settings: Record<string, SettingValue>
}

export interface SettingsLayers {
  server: Record<string, SettingValue>
  rules: SettingRule[]
  agents: Record<string, Record<string, SettingValue>>
}

export interface ResolvedSettings {
  values: SettingsValues
  sources: Record<string, string>
}

export function resolveSettings(
  layers: SettingsLayers,
  id: string,
): ResolvedSettings {
  const values = builtinDefaults()
  const sources: Record<string, string> = {}
  for (const key of Object.keys(values)) sources[key] = "default"
  for (const [key, value] of Object.entries(layers.server)) {
    const def = settingDef(key)
    if (!def) continue
    values[key] = value
    // an agent's setting set there holds for all agents (1.3.0)
    sources[key] = def.scope === "agent" ? "all agents" : "server"
  }
  const index = layers.rules.findIndex((rule) => matchesPattern(rule.match, id))
  const rule = layers.rules[index]
  if (rule)
    for (const [key, value] of Object.entries(rule.settings)) {
      if (settingDef(key)?.scope !== "agent") continue
      values[key] = value
      sources[key] = `rule ${index + 1} (${rule.match})`
    }
  const own = Object.hasOwn(layers.agents, id) ? layers.agents[id] : undefined
  for (const [key, value] of Object.entries(own ?? {})) {
    if (settingDef(key)?.scope !== "agent") continue
    values[key] = value
    sources[key] = "agent"
  }
  return { values, sources }
}

/*
 * Checks a whole layer set and returns it normalized; refuses the server's
 * settings outside the server layer. The returned objects have no prototype, so
 * every key is an ordinary own key.
 */
export function normalizeLayers(layers: SettingsLayers): SettingsLayers {
  const server = record<SettingValue>()
  for (const [key, value] of Object.entries(layers.server ?? {}))
    server[key] = normalizeSetting(key, value)
  const rules = (layers.rules ?? []).map((rule) => {
    if (!rule || typeof rule.match !== "string")
      fail("rules", "each rule needs a match pattern")
    parsePattern(rule.match)
    const settings = record<SettingValue>()
    for (const [key, value] of Object.entries(rule.settings ?? {})) {
      if (settingDef(key)?.scope === "server")
        fail(key, "is the server's and cannot be set for a pattern")
      settings[key] = normalizeSetting(key, value)
    }
    return { match: rule.match, settings }
  })
  const agents = record<Record<string, SettingValue>>()
  for (const [id, values] of Object.entries(layers.agents ?? {})) {
    const out = record<SettingValue>()
    for (const [key, value] of Object.entries(values ?? {})) {
      if (settingDef(key)?.scope === "server")
        fail(key, "is the server's and cannot be set for an agent")
      out[key] = normalizeSetting(key, value)
    }
    agents[id] = out
  }
  return { server, rules, agents }
}
