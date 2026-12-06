/*
 * The owner changes an agent's model and effort (1.4.0; the owner,
 * 2026-12-05: "make it possible to changer model/effort of the agent from
 * web ui, cli and plugin with admin token"). Until then an agent ran on
 * whatever its session last ran on, and the owner changed it in OpenCode.
 *
 * The server cannot set a session's model itself: the plugin of the
 * agent's machine does, through OpenCode's own route for it. So the change
 * goes out as a `model` instruction, and the owner's call waits for the
 * plugin's answer: only then is it known whether OpenCode took the model
 * (the plugin refuses one the folder does not list, and an effort the
 * model does not offer). A host that is not connected is refused at once,
 * and an instruction the plugin has not answered in 15 seconds is taken
 * back, so that nothing is changed long after the owner was told no.
 *
 * An effort alone goes out without a model (the review of 1.4.0): the
 * plugin sets it on the model the session has in OpenCode at that moment.
 * The server knows only the model of the session's last step, and the
 * owner may have switched the session in OpenCode since: sending that one
 * set the session back to it.
 */
import type { Database } from "bun:sqlite"
import { AutocodeError, onlyFields } from "@autocode/shared"
import type { Hosts } from "./hosts.ts"

// The subject of the notice an agent gets when its model became another
// while it was stuck or had failed on the old one (1.4.2).
export const MODEL_SUBJECT = "your model changed"

// How long the owner's call waits for the plugin's answer.
export const MODEL_WAIT_MS = 15_000
// How long an instruction that the plugin fetched and has not answered in
// that time is kept for its late answer (1.4.2: the plugin may have
// stopped a turn, which the agent must be told).
export const MODEL_KEEP_MS = 60_000
// How often the wait looks for it.
const LOOK_MS = 50

// What plugins older than 1.4.0 answer to the owner's form of `model`.
const OLD_PLUGIN = [
  "unknown instruction model",
  "model: nothing to do but recover",
]

export interface OwnerModelDeps {
  db: Database
  hosts: Hosts
  now: () => number
  // the agent's model and effort are these now (costs.modelSet);
  // `interrupted`: the plugin stopped a turn that was retrying (1.4.2)
  set: (
    agent: string,
    model: string,
    effort: string | null,
    interrupted: boolean,
  ) => void
  // the model became another (1.4.2): an agent that was stuck or had
  // failed on the old one is told, and goes on
  changed?: (agent: string, change: ModelChange) => void
  // the server stops: a wait ends
  closing: () => boolean
}

// An agent's model as it became another by the owner's hand.
export interface ModelChange {
  // the model the server last knew for it; null: none
  from: string | null
  to: string
  effort: string | null
  // the plugin stopped the agent's turn, which was in OpenCode's retries
  interrupted: boolean
}

// What the owner asked for: a model, an effort, or both.
function asked(body: any): { model?: string; effort?: string | null } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new AutocodeError("bad_request", "the body must be an object")
  onlyFields(body, ["model", "effort"])
  const out: { model?: string; effort?: string | null } = {}
  // "" and null say nothing of a model: the agent's stays
  if (body.model !== undefined && body.model !== null && body.model !== "") {
    if (
      typeof body.model !== "string" ||
      body.model.length > 200 ||
      !/^[^/\s]+\/\S+$/.test(body.model)
    )
      throw new AutocodeError(
        "bad_request",
        "the model is provider/model, like openai/gpt-5",
      )
    out.model = body.model
  }
  // "" and null are an effort: none
  if (body.effort !== undefined) {
    if (body.effort === null || body.effort === "") out.effort = null
    else if (
      typeof body.effort !== "string" ||
      body.effort.length > 100 ||
      /\s/.test(body.effort)
    )
      throw new AutocodeError(
        "bad_request",
        "the effort is a name of at most 100 characters, like high",
      )
    else out.effort = body.effort
  }
  if (out.model === undefined && out.effort === undefined)
    throw new AutocodeError("bad_request", "give a model, an effort, or both")
  return out
}

// A model or an effort as the plugin answered it, when it is one.
const text = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value && value.length <= max ? value : undefined

/*
 * Sets the model and effort of a registered agent (`id`: checked by the
 * caller) and returns once the plugin has; throws the refusal otherwise.
 * `signal`: the owner's call went away, which ends the wait like its time.
 */
export async function ownerSetsModel(
  d: OwnerModelDeps,
  id: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<void> {
  const want = asked(body)
  const row = d.db
    .query(
      `SELECT a.session_id, a.model, s.host_id, s.deleted_at, h.online
       FROM agents a JOIN sessions s ON s.id = a.session_id
       JOIN hosts h ON h.id = s.host_id WHERE a.id = ?`,
    )
    .get(id) as {
    session_id: string
    model: string | null
    host_id: string
    deleted_at: number | null
    online: number
  } | null
  if (!row) throw new AutocodeError("not_registered", `no agent ${id}`, 404)
  // a new model without an effort gets none: its default
  const effort = want.effort ?? null
  if (row.deleted_at)
    throw new AutocodeError(
      "session_gone",
      `the session of ${id} (${row.session_id}) was deleted in OpenCode`,
      409,
    )
  if (!row.online)
    throw new AutocodeError(
      "host_offline",
      `the host of ${id} (${row.host_id}) is not connected: its OpenCode ` +
        "does not run, or the agent's folder is not open in it",
      409,
    )
  // from before the instruction is made: it never expires, and so is
  // never pruned, before this wait's own end
  const since = d.now()
  // not sent after the wait's end either, should the taking back fail
  const instruction = d.hosts.enqueue(
    row.host_id,
    "model",
    {
      session: row.session_id,
      // none: the model the session has, which only its machine knows
      ...(want.model ? { model: want.model } : {}),
      effort,
    },
    MODEL_WAIT_MS,
  )
  let state: ReturnType<Hosts["instruction"]>
  for (;;) {
    // the server stops: its database may be closed already
    if (d.closing()) {
      try {
        d.hosts.cancel(instruction)
      } catch {}
      throw new AutocodeError(
        "no_answer",
        "the server stops: the change was not waited for",
        504,
      )
    }
    state = d.hosts.instruction(instruction)
    const late = d.now() - since >= MODEL_WAIT_MS
    /*
     * No instruction any more. Before the wait's end its host's record
     * went. At its end it is the hosts' pruning, which deletes an expired
     * instruction and may run just before this look: that is the 15
     * seconds without an answer, not a host that is gone.
     */
    if (state?.acked || (!state && !late)) break
    if (!state || late || signal?.aborted) {
      // false: the plugin has it, and may still carry it out. A pruned one
      // cannot say whether the plugin had fetched it: the same is said
      const back = state ? d.hosts.cancel(instruction) : false
      // the plugin has it: its late answer is still taken (hosts.ts,
      // modelStopped)
      if (state && !back) d.hosts.keep(instruction, MODEL_KEEP_MS)
      throw new AutocodeError(
        "no_answer",
        back
          ? "the plugin of the agent's machine did not answer in 15 " +
              "seconds: the change was taken back, nothing is changed"
          : "the plugin of the agent's machine took the change and did " +
              "not answer in 15 seconds: it may still be made; the " +
              "agent's next step shows its model",
        504,
      )
    }
    await Bun.sleep(LOOK_MS)
  }
  // its host's record went under the wait
  if (!state)
    throw new AutocodeError(
      "no_answer",
      "the plugin of the agent's machine did not answer: its host is gone",
      504,
    )
  const answer = state.result as {
    changed?: unknown
    model?: unknown
    effort?: unknown
    why?: unknown
    unknown?: unknown
    interrupted?: unknown
  } | null
  if (!state.ok || answer?.changed !== true) {
    const why = state.ok
      ? (text(answer?.why, 2000) ??
        "the plugin of the agent's machine did not say why")
      : OLD_PLUGIN.includes(state.error ?? "")
        ? "the Autocode plugin of the agent's machine is older than 1.4.0 " +
          "and cannot set a model: update it there (autocode plugin install)"
        : (text(state.error, 2000) ??
          "the plugin of the agent's machine failed at it")
    // an effort alone, and the session has no model of its own either
    const code =
      state.ok && answer?.unknown === true ? "model_unknown" : "model_refused"
    throw new AutocodeError(code, why.slice(0, 300), 409)
  }
  // as OpenCode says them after the change; an answer without them: as
  // asked, an effort alone on the model the server last saw
  const said = text(answer.model, 200)
  const model = said ?? want.model ?? row.model
  // no model known at all: the agent's next step says it
  if (!model) return
  const now = said ? (text(answer.effort, 100) ?? null) : effort
  const interrupted = answer.interrupted === true
  d.set(id, model, now, interrupted)
  // a turn that the plugin stopped was told where its answer came in
  if (model !== row.model && !interrupted)
    d.changed?.(id, { from: row.model, to: model, effort: now, interrupted })
}
