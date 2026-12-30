/*
 * The CLI's `fallback` (1.5.0; the owner, 2026-12-12: "instead of per-agent
 * fallback models list i want per-model (eg which model gets superseeded
 * with each one, and +1/+2/-1/-2 on effort"): the model fallback's table
 * read and changed from a terminal, and a model marked down or up by hand.
 */

import { toollessWarning } from "@autocode/shared"
import { CliError, type Parsed } from "./args.ts"
import { asks, canAsk } from "./asks.ts"
import { local, table as table_ } from "./commands.ts"
import { type Connection, connect } from "./connect.ts"
import { type Offered, type Proposal, propose } from "./fallback-defaults.ts"

const USE =
  "fallback [set MODEL SUBSTITUTE [--shift N] [--effort EFFORT] | " +
  "rm MODEL | down MODEL | up MODEL | defaults [--yes]]"

// 1.6.0: the effort that every agent gets on the substitute.
const USE_ALWAYS = "fallback set MODEL SUBSTITUTE --always EFFORT"

function usage(): never {
  throw new CliError(`usage: autocode ${USE}\n       autocode ${USE_ALWAYS}`, 2)
}

/*
 * A row's STATE: up, or down since when and by whom. Autocode's mark is
 * of a model on a machine (1.6.0): it says on which.
 */
function state(
  down: { since: string; by: string; machines?: string[] } | null,
): string {
  if (!down) return "up"
  const where = down.machines?.length ? ` on ${down.machines.join(", ")}` : ""
  return `down${where} since ${local(down.since)} (${down.by})`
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

const WHY: Record<Proposal["why"], string> = {
  same: "the same model",
  line: "the nearest model of its line",
  none:
    "OpenCode on its agents' machines offers no other provider of it and " +
    "no other model of its line",
  deprecated: "what could take its place is deprecated in OpenCode",
  partial:
    "what could take its place is not offered on every machine of its " +
    "agents",
  unasked: "its agents' machines did not answer",
  toolless:
    "what could take its place is on a provider without Autocode's tools",
}

// Why a row is proposed, and what it does not help against.
function whyText(p: Proposal): string {
  if (!p.same_provider)
    return (
      WHY[p.why] +
      (p.why === "line" ? ", through" : " through") +
      " another provider"
    )
  const provider = p.model.slice(0, p.model.indexOf("/"))
  return (
    WHY[p.why] +
    (p.why === "line" ? ", of" : " by another route of") +
    ` the same provider: no help while ${provider} is down`
  )
}

const count = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

/*
 * `fallback defaults [--yes]` (the owner, 2026-12-12: "i want sensible
 * defaults that autocode cli can configure on request for the user from
 * whats currently in oc config"): asks one agent a machine for the models
 * that OpenCode offers there, proposes a row for each model in use that
 * has none (fallback-defaults.ts), prints the proposal, and writes it on a
 * yes. Rows that exist are kept.
 */
async function defaults(args: Parsed, c: Connection): Promise<number> {
  const agents = ((await c.call("GET", "/v1/agents")).agents ?? []) as any[]
  const table = ((await c.call("GET", "/v1/fallbacks")).fallbacks ??
    []) as any[]
  // the models in use, each with its agents' machines; an agent that is
  // away counts for its own model
  const inUse: Record<string, string[]> = {}
  const machines = new Set<string>()
  const ask = new Map<string, string>()
  for (const a of agents) {
    const machine = a.machine ?? a.host ?? "?"
    machines.add(machine)
    if (a.status !== "offline" && !ask.has(machine)) ask.set(machine, a.id)
    const model = a.home_model ?? a.model
    if (!model) continue
    inUse[model] ??= []
    if (!inUse[model].includes(machine)) inUse[model].push(machine)
  }
  const offered: Record<string, Offered[]> = {}
  // the providers without Autocode's tools on each machine (1.8.4)
  const without: Record<string, string[]> = {}
  const unasked: { machine: string; reason: string }[] = []
  await Promise.all(
    [...machines].sort().map(async (machine) => {
      const id = ask.get(machine)
      if (!id) {
        unasked.push({ machine, reason: "no agent of it is connected" })
        return
      }
      try {
        const list = await c.call(
          "GET",
          `/v1/agents/${encodeURIComponent(id)}/models`,
        )
        offered[machine] = list.models ?? []
        if (Array.isArray(list.toolless)) without[machine] = list.toolless
      } catch (err) {
        unasked.push({
          machine,
          reason: err instanceof Error ? err.message : String(err),
        })
      }
    }),
  )
  unasked.sort((a, b) => (a.machine < b.machine ? -1 : 1))
  const all = propose({
    inUse,
    offered,
    without,
    rows: Object.fromEntries(table.map((r) => [r.model, r.substitute])),
  })
  const proposed = all.filter((p) => p.substitute)
  const none = all
    .filter((p) => !p.substitute)
    .map(({ model, why }) => ({ model, why }))
  const json = args.switches.has("json")
  const say = (text: string) => {
    if (!json) console.log(text)
  }
  if (proposed.length) {
    say(`Proposed rows (${proposed.length}):`)
    say(
      table_(
        proposed.map((p) => [p.model, p.substitute ?? "", whyText(p)]),
        ["MODEL", "SUBSTITUTE", "WHY"],
      ),
    )
  } else say("Nothing to propose.")
  if (none.length) {
    say(`\nNo substitute found (${none.length}):`)
    for (const n of none) say(`${n.model}: ${WHY[n.why]}`)
  }
  if (table.length || unasked.length) say("")
  if (table.length) say(`Kept: the table's ${count(table.length, "row")}.`)
  for (const u of unasked) say(`Not asked: machine ${u.machine} (${u.reason}).`)
  let write = args.switches.has("yes")
  if (proposed.length && !write && !json && canAsk())
    write = await asks(
      `\nWrite ${proposed.length === 1 ? "this row" : `these ${proposed.length} rows`}? [y/N] `,
    )
  let written = 0
  let failed = 0
  if (write)
    for (const p of proposed)
      try {
        await c.call("POST", "/v1/fallbacks", {
          model: p.model,
          substitute: p.substitute,
          shift: 0,
          effort: null,
        })
        written++
      } catch (err) {
        failed++
        console.error(
          `${p.model}: not written: ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }
  if (json)
    console.log(
      JSON.stringify(
        { proposed, none, kept: table.length, unasked, written },
        null,
        2,
      ),
    )
  else if (write && proposed.length)
    say(`\nWrote ${count(written, "row")}. The table: autocode fallback`)
  else if (proposed.length)
    say(
      "\nNothing is written. Write these rows: autocode fallback " +
        "defaults --yes\nThen look at the table (autocode fallback): " +
        "change a row with fallback set, remove one with fallback rm.",
    )
  return failed ? 1 : 0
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
      // 1.6.0: a substitute on a provider without Autocode's tools is
      // marked, and warned of under the table, each once
      // (1.8.4: with the machines, where they are missing on some only)
      const warned = [
        ...new Set(
          rows
            .filter((r) => r.toolless)
            .map((r) => toollessWarning(r.substitute, r.toolless_on)),
        ),
      ]
      return (
        table_(
          rows.map((r) => [
            r.model,
            r.substitute +
              (r.toolless_on
                ? ` (no Autocode tools on ${r.toolless_on.join(", ")})`
                : r.toolless
                  ? " (no Autocode tools)"
                  : ""),
            // 1.6.0: a row that names the effort for every agent
            r.always ? `=${r.always}` : signed(r.shift),
            r.always ? "—" : (r.effort ?? "(default)"),
            state(r.down),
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
        ) +
        (warned.length
          ? `\n\n${warned.map((w) => `Warning: ${w}`).join("\n")}`
          : "")
      )
    })
    return 0
  }
  if (verb === "defaults") {
    if (model !== undefined) usage()
    return defaults(args, c)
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
    // 1.6.0: the effort every agent gets there, in place of the other two
    const always = args.flags.always || null
    if (always && (args.flags.shift !== undefined || effort))
      throw new CliError(
        "--always takes the place of --shift and --effort: give it alone",
        2,
      )
    const res = await c.call("POST", "/v1/fallbacks", {
      model,
      substitute,
      shift,
      effort,
      ...(always ? { always } : {}),
    })
    print(
      args,
      res,
      () =>
        `${model}: its substitute is ${substitute}, ` +
        (always
          ? `always with the effort ${always}`
          : `with ${shiftWords(shift)}` +
            (effort ? `; an agent without an effort gets ${effort}` : "")) +
        // the server's warning: a provider without Autocode's tools
        (res.warning ? `\nWarning: ${res.warning}` : ""),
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
