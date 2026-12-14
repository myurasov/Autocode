/*
 * A session's model, set from outside the session (1.4.0): the recovery of
 * a session whose effort is no longer offered, and the owner's change of an
 * agent's model and effort.
 *
 * The recovery (the owner, 2026-12-05: "i want to impolement an automatic
 * recovery for such failures", after sessions on claude-agent/fable with
 * the effort xhigh began to fail with "Variant unavailable for
 * claude-agent/fable: xhigh"): OpenCode's list of a provider's models may
 * change under a session. When its model no longer has the session's
 * effort (its variant), the turn fails before it reaches the model, and
 * every retry fails the same way. The plugin then looks at what the model
 * offers now, in the session's folder, and sets the same model with the
 * nearest effort it still has, or with none. A model that is gone is not
 * replaced: which one would take its place is the owner's to say.
 *
 * The owner's change (the owner, 2026-12-05: "make it possible to changer
 * model/effort of the agent from web ui, cli and plugin with admin token"):
 * the plugin sets the model and effort the owner asked for. It looks at the
 * same list first: OpenCode takes a model it does not have, or an effort
 * the model does not offer, and the agent's next turn then fails. Such a
 * change is refused, with what the folder or the model does offer. With no
 * list to look at, what was asked is set.
 *
 * Both go through OpenCode's own route for it, POST
 * /api/session/{id}/model ("the model the session uses from its next model
 * call on"), in 2.3.0 and later.
 */
import { EFFORT_LADDER } from "@autocode/shared"
import { costEntry } from "./costs.ts"

// What OpenCode says of a session whose model was set without an effort
// (seen on 2.3.0: it reads back with the variant "default").
export const NO_EFFORT = "default"

// The efforts as levels, lowest first. A name that is not here is no level.
const LADDER: readonly string[] = EFFORT_LADDER

/*
 * The effort to take in place of one a model no longer has: the highest it
 * still offers that is not above the one wanted; with none below, the
 * lowest above. None (undefined) when the model offers no level, or when
 * the wanted one is no level itself: it is not guessed at.
 */
export function nearestEffort(
  wanted: string,
  offered: string[],
): string | undefined {
  const want = LADDER.indexOf(wanted)
  if (want < 0) return undefined
  const levels = offered
    .map((name) => LADDER.indexOf(name))
    .filter((level) => level >= 0)
    .sort((a, b) => a - b)
  const below = levels.filter((level) => level <= want).at(-1)
  const level = below ?? levels[0]
  return level === undefined ? undefined : LADDER[level]
}

export interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

// "provider/model" as OpenCode's reference: the provider is the first part
// (a model's own ID may have slashes).
export function modelRef(model: unknown): ModelRef | undefined {
  if (typeof model !== "string") return undefined
  const at = model.indexOf("/")
  if (at <= 0 || at === model.length - 1) return undefined
  return { providerID: model.slice(0, at), id: model.slice(at + 1) }
}

// The efforts a listed model offers: its variants' names.
function effortsOf(listed: any): string[] {
  const variants = Array.isArray(listed?.variants) ? listed.variants : []
  return variants
    .map((v: any) => (typeof v === "string" ? v : v?.id))
    .filter((id: unknown): id is string => typeof id === "string" && id !== "")
}

export type Recovery =
  | { changed: true; model: ModelRef; effort: string | null; was: string }
  | { changed: false; why: string; gone?: true }

/*
 * What a session whose turn could not start is to run with, given its
 * model (as the session says it) and OpenCode's list of models for its
 * folder. `changed: false` leaves the session as it is: its effort is
 * still offered (it failed for another reason), it has none, the list
 * could not be read, or the model itself is gone.
 */
export function recovery(had: any, models: unknown): Recovery {
  if (typeof had?.providerID !== "string" || typeof had?.id !== "string")
    return { changed: false, why: "the session has no model of its own" }
  // "default" is OpenCode's word for a session's model set without one
  if (
    typeof had.variant !== "string" ||
    !had.variant ||
    had.variant === NO_EFFORT
  )
    return { changed: false, why: "the session has no effort set" }
  if (!Array.isArray(models) || !models.length)
    return {
      changed: false,
      why: "OpenCode's list of models could not be read",
    }
  const listed = models.find(
    (m: any) => m?.providerID === had.providerID && m?.id === had.id,
  )
  if (!listed)
    return {
      changed: false,
      gone: true,
      why: `OpenCode no longer lists the model ${had.providerID}/${had.id}`,
    }
  const offered = effortsOf(listed)
  if (offered.includes(had.variant))
    return {
      changed: false,
      why: `the model still offers the effort ${had.variant}`,
    }
  const effort = nearestEffort(had.variant, offered)
  return {
    changed: true,
    model: {
      providerID: had.providerID,
      id: had.id,
      ...(effort ? { variant: effort } : {}),
    },
    effort: effort ?? null,
    was: had.variant,
  }
}

// No effort, as it may be asked for: nothing, "", or OpenCode's own word.
const noEffort = (effort: unknown) =>
  effort === undefined ||
  effort === null ||
  effort === "" ||
  effort === NO_EFFORT

export type Setting =
  | { set: true; model: ModelRef; effort: string | null }
  | { set: false; why: string; unknown?: true }

// No model asked for: an effort alone.
const noModel = (model: unknown) =>
  model === undefined || model === null || model === ""

/*
 * What the owner's change sets for a session, given the model
 * (provider/model) and effort asked for and OpenCode's list of models for
 * its folder; or why it is refused: the folder does not list the model, or
 * the model does not offer the effort. A list that could not be read
 * refuses nothing.
 *
 * With no model asked for (an effort alone) the model is the session's
 * own (`had`: its model as OpenCode says it now), not the one the server
 * last saw a step of: the owner may have switched the session in OpenCode
 * since, and an effort alone must not set it back (the review of 1.4.0).
 * A session without a model of its own is refused as `unknown`.
 *
 * `nearest` (the model fallback, 1.5.0): an effort the model does not
 * offer is not refused: the nearest one it offers is set, or none.
 */
export function setting(
  model: unknown,
  effort: unknown,
  models: unknown,
  had?: any,
  nearest = false,
): Setting {
  let ref = modelRef(model)
  if (noModel(model)) {
    if (
      typeof had?.providerID !== "string" ||
      typeof had?.id !== "string" ||
      !had.providerID ||
      !had.id
    )
      return {
        set: false,
        unknown: true,
        why:
          "the agent's session has no model of its own yet: give the " +
          "model too",
      }
    ref = { providerID: had.providerID, id: had.id }
  }
  if (!ref) return { set: false, why: "a model is written provider/model" }
  if (!noEffort(effort) && typeof effort !== "string")
    return { set: false, why: "an effort is a name, such as high" }
  const wanted = noEffort(effort) ? null : (effort as string)
  const name = `${ref.providerID}/${ref.id}`
  if (Array.isArray(models) && models.length) {
    const listed = models.find(
      (m: any) => m?.providerID === ref.providerID && m?.id === ref.id,
    )
    if (!listed)
      return {
        set: false,
        why: `OpenCode does not list the model ${name} in this folder`,
      }
    const offered = effortsOf(listed)
    if (wanted && !offered.includes(wanted)) {
      // the model fallback (1.5.0): the nearest effort the model offers
      // takes its place, or none
      if (nearest) {
        const near = nearestEffort(wanted, offered) ?? null
        return {
          set: true,
          model: { ...ref, ...(near ? { variant: near } : {}) },
          effort: near,
        }
      }
      return {
        set: false,
        why:
          `the model ${name} does not offer the effort ${wanted}; it ` +
          (offered.length ? `offers: ${offered.join(", ")}` : "offers none"),
      }
    }
  }
  return {
    set: true,
    model: { ...ref, ...(wanted ? { variant: wanted } : {}) },
    effort: wanted,
  }
}

export type Restoring =
  | { set: true; model: ModelRef; effort: string }
  | { set: false; why: string; other?: true; gone?: true }

/*
 * The effort's way back (1.5.2; the owner, 2026-12-13: an alert that an
 * agent's effort "is no longer offered" was read hours after the model
 * offered it again; "yes" to setting it back). The server asks for the
 * effort a session lost (`effort`) to be set again on its model, in
 * place of the one the look set (`from`; none: the model's default).
 * That is done only when all hold:
 * - the session (`had`: its model as OpenCode says it now) still runs
 *   that model with the effort `from`. Else somebody set it since, in
 *   OpenCode itself (`other`): that choice is not undone;
 * - OpenCode's list of models for the session's folder could be read
 *   (unlike the owner's change, nothing is set on a list that could
 *   not), has the model (else `gone`), and the model offers the effort.
 */
export function restoring(
  had: any,
  model: unknown,
  effort: unknown,
  from: unknown,
  models: unknown,
): Restoring {
  const ref = modelRef(model)
  if (!ref || typeof effort !== "string" || noEffort(effort))
    return { set: false, why: "no model and effort to set back" }
  const name = `${ref.providerID}/${ref.id}`
  const own =
    typeof had?.providerID === "string" &&
    typeof had?.id === "string" &&
    had.providerID &&
    had.id
  const has = own && !noEffort(had.variant) ? String(had.variant) : null
  const left = noEffort(from) ? null : String(from)
  if (
    !own ||
    had.providerID !== ref.providerID ||
    had.id !== ref.id ||
    has !== left
  )
    return {
      set: false,
      other: true,
      why:
        "the session runs " +
        (own
          ? `${had.providerID}/${had.id} with ` +
            (has ? `the effort ${has}` : "no effort")
          : "no model of its own") +
        " now",
    }
  if (!Array.isArray(models) || !models.length)
    return {
      set: false,
      why: "OpenCode's list of models could not be read",
    }
  const listed = models.find(
    (m: any) => m?.providerID === ref.providerID && m?.id === ref.id,
  )
  if (!listed)
    return {
      set: false,
      gone: true,
      why: `OpenCode does not list the model ${name} in this folder`,
    }
  const offered = effortsOf(listed)
  if (!offered.includes(effort))
    return {
      set: false,
      why:
        `the model ${name} does not offer the effort ${effort}; it ` +
        (offered.length ? `offers: ${offered.join(", ")}` : "offers none"),
    }
  return { set: true, model: { ...ref, variant: effort }, effort }
}

/*
 * The models of the owner's model form (the owner, 2026-12-06: "i want
 * model selector to be dropdown list that has all models configured on oc
 * on the machine where an agent lives, effort to be the list of
 * configyured efforts for this model"): OpenCode's list for a folder, the
 * one a change is checked against, as the form needs it. Each model once,
 * as provider/model, with OpenCode's name of it when it has one and its
 * efforts (its variants' names). What is no model is left out.
 */
export interface Listed {
  id: string
  name?: string
  efforts: string[]
  // OpenCode's status of it (active, deprecated...), where it says one
  status?: string
  // its price in dollars per million tokens, where OpenCode has one
  price?: { input: number; output: number }
}

/*
 * A listed model's price for the form (the owner, 2026-12-06: "also
 * display the price if u can too"): what its own cost entry charges for
 * input and output, dollars per million tokens. None where OpenCode has
 * no entry, one that is not two amounts, or one that charges nothing (a
 * provider billed otherwise lists zeros: that is not a price of $0).
 */
function priceOf(m: any): Listed["price"] {
  const entry = costEntry(m)
  const amount = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0
  if (!entry || !amount(entry.input) || !amount(entry.output)) return undefined
  if (!entry.input && !entry.output) return undefined
  return { input: entry.input, output: entry.output }
}

// The most models one list carries: more would not fit the channel.
const OFFERED_MAX = 5000

export function offered(models: unknown): Listed[] {
  const out: Listed[] = []
  const seen = new Set<string>()
  for (const m of Array.isArray(models) ? models : []) {
    if (out.length >= OFFERED_MAX) break
    if (typeof m?.providerID !== "string" || typeof m?.id !== "string") continue
    if (!m.providerID || !m.id) continue
    const id = `${m.providerID}/${m.id}`
    if (id.length > 200 || seen.has(id)) continue
    seen.add(id)
    const price = priceOf(m)
    out.push({
      id,
      ...(typeof m.name === "string" && m.name && m.name.length <= 200
        ? { name: m.name }
        : {}),
      efforts: [...new Set(effortsOf(m))]
        .filter((e) => e.length <= 100)
        .slice(0, 50),
      // the owner, 2026-12-06: "in dropdown list mark deprecated models
      // if you can": OpenCode's own word for it
      ...(typeof m.status === "string" && /^[A-Za-z][\w-]{0,39}$/.test(m.status)
        ? { status: m.status }
        : {}),
      ...(price ? { price } : {}),
    })
  }
  return out
}

/*
 * A session's model and effort as OpenCode says them (its record, read
 * after a set): what the session's next step will say too, so that the
 * server's view and the step agree. Nothing for a session without a model
 * of its own, or one that could not be read.
 */
export function sessionModel(
  info: any,
): { model: string; effort: string | null } | undefined {
  const had = info?.model
  if (typeof had?.providerID !== "string" || typeof had?.id !== "string")
    return undefined
  if (!had.providerID || !had.id) return undefined
  return {
    model: `${had.providerID}/${had.id}`,
    effort: typeof had.variant === "string" && had.variant ? had.variant : null,
  }
}
