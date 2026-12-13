/*
 * The CLI's `fallback` (1.5.0; the owner, 2026-12-12: "instead of per-agent
 * fallback models list i want per-model (eg which model gets superseeded
 * with each one, and +1/+2/-1/-2 on effort"): the model fallback's table
 * read and changed from a terminal, and a model marked down or up by hand.
 */

import { CliError, type Parsed } from "./args.ts"
import { local, table } from "./commands.ts"
import { connect } from "./connect.ts"

const USE =
  "fallback [set MODEL SUBSTITUTE [--shift N] [--effort EFFORT] | " +
  "rm MODEL | down MODEL | up MODEL]"

function usage(): never {
  throw new CliError(`usage: autocode ${USE}`, 2)
}

function print(args: Parsed, data: unknown, text: () => string) {
  console.log(
    args.switches.has("json") ? JSON.stringify(data, null, 2) : text(),
  )
}

// A shift as it is written: 0, +1, -2.
const signed = (n: number) => (n > 0 ? `+${n}` : String(n))

// A shift in words: "the same effort", "the effort two steps higher".
function shiftWords(n: number): string {
  if (!n) return "the same effort"
  const steps = Math.abs(n) === 1 ? "one step" : "two steps"
  return `the effort ${steps} ${n > 0 ? "higher" : "lower"}`
}

export async function fallback(args: Parsed): Promise<number> {
  const [verb, model, substitute, ...more] = args.words
  const c = connect(args)
  if (verb === undefined) {
    const res = await c.call("GET", "/v1/fallbacks")
    print(args, res, () => {
      const rows = res.fallbacks as any[]
      if (!rows.length)
        return (
          "No model has a substitute. Set one: autocode fallback set " +
          "MODEL SUBSTITUTE [--shift N] [--effort EFFORT]"
        )
      return table(
        rows.map((r) => [
          r.model,
          r.substitute,
          signed(r.shift),
          r.effort ?? "(default)",
          r.down ? `down since ${local(r.down.since)} (${r.down.by})` : "up",
          String(r.agents),
          String(r.away),
        ]),
        [
          "MODEL",
          "SUBSTITUTE",
          "SHIFT",
          "NO EFFORT",
          "STATE",
          "AGENTS",
          "AWAY",
        ],
      )
    })
    return 0
  }
  if (verb === "set") {
    if (!model || !substitute || more.length) usage()
    let shift = 0
    if (args.flags.shift !== undefined) {
      if (!/^[+-]?[0-2]$/.test(args.flags.shift))
        throw new CliError("--shift is -2, -1, 0, +1 or +2", 2)
      shift = Number(args.flags.shift)
    }
    const effort = args.flags.effort || null
    const res = await c.call("POST", "/v1/fallbacks", {
      model,
      substitute,
      shift,
      effort,
    })
    print(
      args,
      res,
      () =>
        `${model}: its substitute is ${substitute}, with ` +
        shiftWords(shift) +
        (effort ? `; an agent without an effort gets ${effort}` : ""),
    )
    return 0
  }
  if (!["rm", "down", "up"].includes(verb) || !model || substitute) usage()
  const res = await c.call(
    "POST",
    "/v1/fallbacks",
    verb === "rm" ? { model, remove: true } : { model, down: verb === "down" },
  )
  print(args, res, () => {
    if (verb === "rm") return `${model} has no substitute any more`
    if (verb === "up")
      return (
        `${model} is marked up: the agents that are away from it go ` +
        "back between turns"
      )
    const row = (res.fallbacks as any[]).find((r) => r.model === model)
    return (
      `${model} is marked down: its agents go on with ` +
      `${row?.substitute ?? "its substitute"} when a turn of theirs ` +
      "fails, until you mark it up"
    )
  })
  return 0
}
