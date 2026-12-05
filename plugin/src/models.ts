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
 * Both go through OpenCode's own route for it, POST
 * /api/session/{id}/model ("the model the session uses from its next model
 * call on"), in 2.3.0 and later.
 */

// What OpenCode says of a session whose model was set without an effort
// (seen on 2.3.0: it reads back with the variant "default").
export const NO_EFFORT = "default"

// The efforts as levels, lowest first. A name that is not here is no level.
const LADDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]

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
