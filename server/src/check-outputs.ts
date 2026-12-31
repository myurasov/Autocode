/*
 * What the checks of a waiting wake said, run by run (spec, Wakes: "A wake
 * runs at its scheduled time"; 1.9.0): a check that acts once and says so
 * once must reach its agent, also when the wake falls due again before a
 * prompt can carry it. Kept in queue.check_outputs, oldest first.
 */
import { localTime } from "@autocode/shared"
import { quote } from "./quote.ts"

// One output: when it was said, first and last, and how often in a row.
export interface Output {
  at: number
  until: number
  n: number
  text: string
}
// `left`: how many runs' outputs were given up, being the oldest.
export interface Outputs {
  left: number
  runs: Output[]
}

// The most different outputs that wait for one wake.
export const MAX_OUTPUTS = 200
// One said less than this long ago stands without its time.
const FRESH_MS = 60_000

const none = (): Outputs => ({ left: 0, runs: [] })

export function outputsOf(stored: unknown): Outputs {
  return typeof stored === "string" && stored ? JSON.parse(stored) : none()
}

// As it is stored: null for none.
export function kept(o: Outputs): string | null {
  return o.left || o.runs.length ? JSON.stringify(o) : null
}

// Two lists in their order; an output that comes again at once is counted.
export function joined(first: Outputs, then: Outputs): Outputs {
  const runs = first.runs.map((r) => ({ ...r }))
  for (const r of then.runs) {
    const last = runs.at(-1)
    if (last?.text === r.text) {
      last.n += r.n
      last.until = r.until
    } else runs.push({ ...r })
  }
  const over = runs.splice(0, Math.max(0, runs.length - MAX_OUTPUTS))
  return {
    left: first.left + then.left + count(over),
    runs,
  }
}

// One more run of the check; one that printed nothing has nothing to say.
export function added(o: Outputs, text: string, now: number): Outputs {
  if (!text.trim()) return o
  return joined(o, {
    left: 0,
    runs: [{ at: now, until: now, n: 1, text }],
  })
}

const count = (runs: Output[]) => runs.reduce((n, r) => n + r.n, 0)

/*
 * What one prompt takes of several wakes' outputs, up to `room` characters,
 * and the rest of each: the oldest first, whichever wake's it is, so that
 * one that says much keeps no other waiting for good. The oldest of all
 * always fits.
 */
export function shares(
  lists: Outputs[],
  room: number,
): { now: Outputs; rest: Outputs }[] {
  const took = lists.map(() => 0)
  const full = new Set<number>()
  let used = 0
  const all = lists.flatMap((o, i) => o.runs.map((r) => ({ i, r })))
  all.sort((a, b) => a.r.at - b.r.at)
  for (const [n, { i, r }] of all.entries()) {
    // (in their order: once one waits, so do the ones after it)
    if (full.has(i)) continue
    if (n > 0 && used + r.text.length > room) full.add(i)
    else {
      used += r.text.length
      took[i]!++
    }
  }
  return lists.map((o, i) => {
    const n = took[i]!
    const told = n > 0 || !o.runs.length
    return {
      now: { left: told ? o.left : 0, runs: o.runs.slice(0, n) },
      rest: { left: told ? 0 : o.left, runs: o.runs.slice(n) },
    }
  })
}

const runs = (n: number) => `${n} ${n === 1 ? "run" : "runs"}`

// Its lines in the wake's part of the prompt.
export function outputLines(
  o: Outputs,
  rest: Outputs,
  now: number,
  tz: string,
): string[] {
  const [only, ...more] = o.runs
  if (!only) return []
  const lines: string[] = []
  const at = (ms: number) => localTime(ms, tz)
  if (!more.length && only.n === 1)
    lines.push(
      now - only.at < FRESH_MS
        ? "Its check said:"
        : `Its check said, at ${at(only.at)}:`,
      quote(only.text),
    )
  else {
    lines.push(`Its check said, in ${runs(count(o.runs))}:`)
    for (const r of o.runs)
      lines.push(
        `At ${at(r.at)}` +
          (r.n === 1
            ? ":"
            : r.n === 2
              ? `, and once more at ${at(r.until)}:`
              : `, and ${r.n - 1} more times until ${at(r.until)}:`),
        quote(r.text),
      )
  }
  if (o.left)
    lines.push(
      `(${o.left} older ${o.left === 1 ? "run is" : "runs are"} left out: ` +
        `at most ${MAX_OUTPUTS} different outputs are kept.)`,
    )
  const waits = count(rest.runs)
  if (waits)
    lines.push(
      waits === 1
        ? "(1 more run waits: the next prompt has it.)"
        : `(${waits} more runs wait: the next prompt has them.)`,
    )
  return lines
}
