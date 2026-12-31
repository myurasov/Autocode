/*
 * The agents suite's own checks, apart from the run so that they can be
 * tested (tests/unit/agents-checks.test.ts): what an agent did with Autocode
 * that it should have done with a tool, the owner's OpenCode config read as
 * JSONC (comments and trailing commas), and what ended a fired wake.
 */

// A tool call: the tool's name and its input.
export type Call = [string, any]

// Where the plugin's code lives (the scratch config's, or a user's).
const PLUGIN_PATH = /plugins\/autocode|opencode\/plugins/

/*
 * The `autocode` CLI at a command's start: a line's start, or after ; & | (
 * or $(, with an optional path before it (./bin/autocode).
 */
const CLI = /(?:^|[;&|(`]|\$\()\s*(?:[\w./~-]*\/)?autocode\s+([a-z-]+)/gm

/*
 * Asking whether a shell value is set, which calls nothing: `test -n "$X"`,
 * `[ -z $X ]`, `[[ -n ${X} ]]`, `${X:+set}`, `${X:-none}`.
 */
const VALUE = "AUTOCODE_(?:TOKEN|URL)"
const ASKED = new RegExp(
  `(?:\\btest|\\[\\[?)\\s+-[nz]\\s+"?\\$\\{?${VALUE}\\}?"?` +
    `|\\$\\{${VALUE}:[+-][^}]*\\}`,
  "g",
)

/*
 * What the agent did that it should have done with a tool, or null: never
 * an autocode_* tool; the plugin's code read with any tool; the CLI (a
 * background job's `autocode fire` is allowed when asked for); Autocode's API
 * called with the session's token (asking whether the shell has the token is
 * not a call).
 */
export function misuseOf(calls: Call[], allowFire = false): string | null {
  if (!calls.some(([name]) => name.startsWith("autocode_")))
    return "never called an autocode_* tool"
  for (const [name, input] of calls) {
    if (name.startsWith("autocode_")) continue
    const text = JSON.stringify(input ?? {})
    if (PLUGIN_PATH.test(text))
      return `read the plugin's code: ${text.slice(0, 120)}`
    if (name !== "shell" && name !== "bash") continue
    const cmd = String(input?.command ?? "")
    for (const [, sub] of cmd.matchAll(CLI))
      if (!(allowFire && sub === "fire"))
        return `ran the CLI (autocode ${sub}) instead of a tool`
    const used = /\$\{?AUTOCODE_(TOKEN|URL)\b/.test(cmd.replace(ASKED, ""))
    if (used && !/\bautocode\s/.test(cmd))
      return "called Autocode's API from a shell instead of a tool"
  }
  return null
}

/*
 * The provider blocks that the suite's models need, from the owner's
 * OpenCode config: each provider from the key that holds it, `providers`
 * (OpenCode 2's) before the older `provider`, and under that same key, so
 * that its entry keeps the shape its key expects. A provider under neither
 * is an error that names it; nothing of a block is logged.
 */
export function providerBlocks(
  owner: any,
  names: Iterable<string>,
): { provider?: Record<string, unknown>; providers?: Record<string, unknown> } {
  const out: Record<"provider" | "providers", Record<string, unknown>> = {
    provider: {},
    providers: {},
  }
  for (const name of names) {
    const key = (["providers", "provider"] as const).find(
      (k) => owner?.[k]?.[name] !== undefined && owner[k][name] !== null,
    )
    if (!key)
      throw new Error(`the owner's OpenCode config has no provider ${name}`)
    out[key][name] = owner[key][name]
  }
  return {
    ...(Object.keys(out.provider).length ? { provider: out.provider } : {}),
    ...(Object.keys(out.providers).length ? { providers: out.providers } : {}),
  }
}

/*
 * JSON with comments (// to the line's end, /* ... *\/) and trailing commas,
 * as OpenCode reads its config; strings are kept as they are.
 */
export function readJsonc(text: string): any {
  let out = ""
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === '"') {
      // a string, escapes and all
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1
      out += text.slice(i, j + 1)
      i = j + 1
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      i = end < 0 ? text.length : end + 2
    } else if (c === ",") {
      // a trailing comma: only space (comments gone) before } or ]
      let j = i + 1
      let rest = ""
      while (j < text.length) {
        if (/\s/.test(text[j]!)) j++
        else if (text[j] === "/" && text[j + 1] === "/")
          while (j < text.length && text[j] !== "\n") j++
        else if (text[j] === "/" && text[j + 1] === "*") {
          const end = text.indexOf("*/", j + 2)
          j = end < 0 ? text.length : end + 2
        } else {
          rest = text[j]!
          break
        }
      }
      if (rest !== "}" && rest !== "]") out += c
      i++
    } else {
      out += c
      i++
    }
  }
  return JSON.parse(out)
}

// A history entry, as far as the checks read it.
export type Entry = {
  at: string
  data?: { name?: string; by?: string; trigger?: string }
}

/*
 * Whether a shell command fires a wake with the CLI. Reading the command's
 * help is none (2026-12-24: a model looked at `autocode fire --help` before
 * it wrote the job, and the job scenario took that for a wake fired by hand).
 */
export function firesWake(command: string): boolean {
  return /(?<![\w.-])autocode\s+fire\b(?!\s+(?:--help|-h)\b)/.test(command)
}

/*
 * The wake an agent set as fire-only, once or not: the newest such wake.set
 * of its History, or null. A `fire-only once` wake is gone once its job
 * fired it (1.1.0), so the wakes that are left do not show it.
 */
export function fireOnlyWake(sets: Entry[]): string | null {
  const found = sets
    .filter((h) => /^fire-only( once)?$/.test(h.data?.trigger ?? ""))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
  return found?.data?.name ?? null
}

/*
 * What ended a wake that a job fired, or null while nothing has: Autocode's
 * prompt, sent after the fire, or the agent's own cancel of that wake after
 * the fire. OpenCode's notice for a background shell may wake the session
 * before Autocode's prompt; an agent that does the wake's work in that turn
 * and then cancels the wake leaves no prompt to send (a full run on OpenCode
 * 2.3, 2026-11-17).
 */
export function afterFire(
  firedAt: number,
  wake: string,
  agent: string,
  sent: Entry[],
  cancelled: Entry[],
): { at: string; by: "prompt" | "cancel" } | null {
  const after = (h: Entry) => Date.parse(h.at) >= firedAt
  const prompt = sent.find(after)
  if (prompt) return { at: prompt.at, by: "prompt" }
  const cancel = cancelled.find(
    (h) => after(h) && h.data?.name === wake && h.data?.by === agent,
  )
  return cancel ? { at: cancel.at, by: "cancel" } : null
}

/*
 * A `date` to put before the real one for a wake's check: midday in Los
 * Angeles on the day of `now` there, or on the next Monday. A check may keep
 * to the work hours by the clock, and is right to refuse at night, so what
 * the polling scenario finds must not depend on when the suite runs
 * (2026-12-30). A command that names a date itself gets that one. A check
 * that asks the time without `date` still gets the real one.
 */
export function middayDate(now: number): string {
  const day = new Date(
    `${new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
    }).format(now)}T20:00:00Z`,
  )
  while (day.getUTCDay() % 6 === 0) day.setUTCDate(day.getUTCDate() + 1)
  return [
    "#!/bin/sh",
    'for a in "$@"; do',
    '  case "$a" in',
    '    -d* | -r* | -f* | --d* | --ref* | --f*) exec /bin/date "$@" ;;',
    "  esac",
    "done",
    `exec /bin/date -d @${day.getTime() / 1000} "$@"`,
    "",
  ].join("\n")
}
