/*
 * The CLI's `windows` (1.6.0; the owner, 2026-12-19: "implement 2,3,6", of
 * "The same work would stop a compaction threshold from being set above a
 * model's real window."): the models' windows as Autocode learned them
 * from what the models refused, read from a terminal, and one forgotten.
 */

import { CliError, type Parsed } from "./args.ts"
import { local, table } from "./commands.ts"
import { connect } from "./connect.ts"

const USE = "windows [clear MODEL]"

const n = (x: unknown) => Number(x).toLocaleString("en-US")

// How a row's window was learned, or what is remembered of the model.
function learned(w: any): string {
  if (w.window === null)
    return w.refused
      ? `not yet: one refusal at ${n(w.refused.context)} tokens, ` +
          local(w.refused.at)
      : "not yet"
  const how = w.by === "text" ? "a refusal's text" : "two refusals"
  return `from ${how}, ${local(w.learned_at)}`
}

export async function windows(args: Parsed): Promise<number> {
  const [verb, model, ...more] = args.words
  const c = connect(args)
  const json = args.switches.has("json")
  if (verb === undefined) {
    const res = await c.call("GET", "/v1/windows")
    const list = (res.windows ?? []) as any[]
    if (json) console.log(JSON.stringify(list, null, 2))
    else if (!list.length)
      console.log(
        "No model's window is learned. Autocode learns one when a model " +
          "refuses a context that is too long for it.",
      )
    else
      console.log(
        table(
          list.map((w) => [
            w.model,
            w.window === null ? "—" : n(w.window),
            w.cap === null ? "—" : n(w.cap),
            learned(w),
            n(w.held),
            String(w.agents),
          ]),
          ["MODEL", "WINDOW", "COMPACTED AT", "LEARNED", "TOOK", "AGENTS"],
        ),
      )
    return 0
  }
  if (verb !== "clear" || !model || more.length)
    throw new CliError(`usage: autocode ${USE}`, 2)
  const res = await c.call("POST", "/v1/windows", { model, clear: true })
  // 1.6.1: a model with nothing learned has what it took forgotten (a
  // server older than that says nothing of what went: a window was)
  const none = res.forgotten && res.forgotten.window === null
  console.log(
    json
      ? JSON.stringify(res, null, 2)
      : none
        ? `${model}: the largest context it took ` +
          `(${n(res.forgotten.held)} tokens) is forgotten; a window that ` +
          "OpenCode lists for it is believed again"
        : `${model}: what was learned of its window is forgotten; its ` +
          "agents' thresholds are the settings' again",
  )
  return 0
}
