/*
 * A short rate limit (1.10.0; the owner, 2026-12-31: "1 yes", to "at a
 * short rate limit, an agent waits and tries again, and moves to another
 * provider only if that lasts about 10 minutes"). The provider works, and
 * the account has money: too much was asked at once. So the agent stays on
 * its model for agent.rate_limit_wait, and is retried with pauses that
 * grow and are spread out: agents that failed together do not ask again
 * together.
 */

// OpenCode's type for it (HTTP 429).
export const RATE_LIMIT = "provider.rate-limit"

// The longest pause, before it is spread (a longer agent.retry_interval is
// the pause itself).
const PAUSE_MAX = 4 * 60_000

// The shortest interval that they grow from (agent.retry_interval may be 0).
const PAUSE_MIN = 1000

const UNITS: [RegExp, number][] = [
  [/^(s|secs?|seconds?)$/, 1000],
  [/^(ms|msecs?|milliseconds?)$/, 1],
  [/^(m|mins?|minutes?)$/, 60_000],
  [/^(h|hrs?|hours?)$/, 3600_000],
  [/^(d|days?)$/, 86_400_000],
]

/*
 * The wait that a provider's text names, in ms; null: none. "Retry after
 * 1 s", "retry after 1m30s", "retry-after: 30" (seconds, as in HTTP: any
 * other word after the number is not its unit). A date is none. Of several
 * parts each has a smaller unit than the one before, and no comma between:
 * "5 s, 10 m tokens per minute" is 5 seconds.
 */
export function namedWait(text: string | null | undefined): number | null {
  const [, said = ""] =
    /\bretry[\s_-]*after\b["':=\s]*(.*)/i.exec(text ?? "") ?? []
  const part =
    /^\s*(?:and\s+)?(\d{1,9}(?:\.\d{1,9})?)(?!\d|[-:/]\d)\s*([a-z]+)?/i
  let rest = said
  let total: number | null = null
  let last = Number.POSITIVE_INFINITY
  for (let found = part.exec(rest); found; found = part.exec(rest)) {
    const word = (found[2] ?? "").toLowerCase()
    const unit = UNITS.find(([words]) => words.test(word))?.[1]
    if (total !== null && (!unit || unit >= last)) break
    total = (total ?? 0) + Number(found[1]) * (unit ?? 1000)
    if (!unit) break
    last = unit
    rest = rest.slice(found[0].length)
  }
  return total === null ? null : Math.round(total)
}

/*
 * The pause before the `n`th retry in a row; `random`: from 0 to 1. A
 * named wait is spread too: agents that failed together were told the same.
 */
export function pause(
  n: number,
  interval: number,
  named: number | null,
  random: number,
): number {
  const most = Math.max(interval, PAUSE_MAX)
  const from = Math.max(interval, PAUSE_MIN)
  const base = Math.min(from * 2 ** Math.min(n - 1, 30), most)
  return Math.round(
    Math.max(base * (0.5 + random), (named ?? 0) + base * random),
  )
}
