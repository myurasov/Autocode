/*
 * The effort of a job is checked when the job is set (1.6.7; the owner,
 * 2026-12-23, "yes" to: an effort level that the model does not have is
 * refused when a job is set). OpenCode does not start a turn with an effort
 * that the model does not offer ("Variant unavailable for ..."), and
 * through 1.6.6 a job took any word as its variant.
 *
 * Which efforts a model offers only the job's machine knows: its plugin is
 * asked for OpenCode's models in that folder (the `models` instruction,
 * without a session), when the job has an effort and the model, the effort
 * or the host is new. Where nobody can say, the job is set, and the answer
 * says that the effort was not checked, and why.
 */
import { AutocodeError } from "@autocode/shared"
import type { JobDef } from "./jobs.ts"
import { askHost, listed, type OwnerModelDeps } from "./owner-model.ts"

// How long the plugin has for its answer: less than the 10 seconds that a
// tool's call waits for the server.
const WAIT_MS = 6000

// The first plugin that lists a folder's models without a session.
function lists(version: string | null | undefined): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? "")
  if (!m) return false
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (major !== 1) return major > 1
  if (minor !== 6) return minor > 6
  return patch >= 7
}

/*
 * Refuses an effort that the job's model does not offer. Returns why it was
 * not checked, or undefined when it was, or when there is nothing to check.
 * `was`: the job as it is now; `named`: whether the call gives the effort
 * (else it is the job's own, and a new model does not have it).
 */
export async function checkEffort(
  d: OwnerModelDeps,
  def: JobDef,
  was: JobDef | undefined,
  named: boolean,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!def.variant) return undefined
  if (
    was &&
    was.variant === def.variant &&
    was.model === def.model &&
    was.host === def.host
  )
    return undefined
  const host = d.db
    .query("SELECT machine, online, plugin_version FROM hosts WHERE id = ?")
    .get(def.host) as {
    machine: string
    online: number
    plugin_version: string
  } | null
  const machine = host?.machine ?? def.host
  if (!host?.online) return `${machine} is offline`
  if (!lists(host.plugin_version))
    return `the plugin on ${machine} is older than 1.6.7`
  const asked = await askHost(d, def.host, "models", {}, WAIT_MS, signal)
  if ("none" in asked)
    return `OpenCode on ${machine} did not list its models in 6 seconds`
  const models = asked.answer.ok ? listed(asked.answer.result) : []
  if (!models.length)
    return `OpenCode's list of models on ${machine} could not be read`
  const model = models.find((m) => m.id === def.model)
  if (!model)
    return `OpenCode on ${machine} does not list the model ${def.model}`
  if (model.efforts.includes(def.variant)) return undefined
  throw new AutocodeError(
    "effort_refused",
    `the model ${def.model} does not offer the effort ${def.variant}` +
      `${named ? "" : ", which the job has,"} on ${machine}; it offers` +
      (model.efforts.length ? `: ${model.efforts.join(", ")}` : " none"),
    409,
  )
}
