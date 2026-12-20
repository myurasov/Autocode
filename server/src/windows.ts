/*
 * A model's window, learned from what it refused (1.6.0; the owner,
 * 2026-12-19: "implement 2,3,6", of "The same work would stop a compaction
 * threshold from being set above a model's real window."). A threshold
 * above the model's real window never compacts: the session grows until
 * the provider refuses it, again and again. The window that OpenCode lists
 * cannot settle it (seen 2026-12: one model listed 400,000 and took
 * 920,800), so the window is learned from the refusals themselves:
 * - at once from a refusal that states the maximum;
 * - else from two refusals that agree (one alone may have been a single
 *   very large input: in 60 days of records every refusal was the first
 *   request of a session).
 * No agent's agent.compact_at on the model is then above LEARNED_SHARE of
 * it (costs.ts). The owner is told once and can forget it; a step that
 * holds more than the learned window forgets it too.
 */
import type { Database } from "bun:sqlite"
import { AutocodeError, onlyFields } from "@autocode/shared"
import type { History } from "./history.ts"
import type { Inbox } from "./messages.ts"
import { statedWindow } from "./overflow.ts"
import { said } from "./retries.ts"

// The share of a learned window that a threshold may be: room for a
// turn's growth and for the model's answer.
export const LEARNED_SHARE = 0.9
// Two refusals agree when their contexts differ by at most this share of
// the larger one.
const AGREE = 0.2
// A model known to have taken more than this times the larger of them
// refused single inputs, not its window.
const MORE = 1.2
// A refusal of a session that holds less says nothing of a window.
const MIN_CONTEXT = 10_000

interface Row {
  model: string
  held_tokens: number
  refused_tokens: number | null
  refused_at: number | null
  refused_agent: string | null
  window: number | null
  learned_by: "text" | "twice" | null
  learned_at: number | null
  alert: string | null
}

export interface WindowView {
  model: string
  // the learned window in tokens, and the threshold's cap; null: not learned
  window: number | null
  cap: number | null
  by: "text" | "twice" | null
  learned_at: string | null
  // a refusal that is remembered and has taught nothing yet
  refused: { context: number; at: string; agent: string | null } | null
  // the largest context the model is known to have taken
  held: number
  // the agents on the model now
  agents: number
}

const n = (x: number) => x.toLocaleString("en-US")
const cap = (window: number) => Math.floor(window * LEARNED_SHARE)
// provider/model, as the model fallback's table takes one
const MODEL = /^[^/\s]+\/\S+$/
const isModel = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 200 && MODEL.test(v)

export class Windows {
  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly inbox: Inbox,
    private readonly now: () => number,
  ) {}

  // What each model took and its learned window, in memory: every step
  // asks (held), and so does every threshold (capOf).
  private known: Map<string, { held: number; window: number | null }> | null =
    null

  private cache() {
    if (!this.known) {
      this.known = new Map()
      for (const r of this.db
        .query("SELECT model, held_tokens, window FROM model_windows")
        .all() as Row[])
        this.known.set(r.model, { held: r.held_tokens, window: r.window })
    }
    return this.known
  }

  private get(model: string): Row | null {
    return this.db
      .query("SELECT * FROM model_windows WHERE model = ?")
      .get(model) as Row | null
  }

  // The row of a model with these fields set; made when there is none.
  private put(model: string, fields: Partial<Row>) {
    this.db
      .query("INSERT OR IGNORE INTO model_windows (model) VALUES (?)")
      .run(model)
    const keys = Object.keys(fields)
    if (keys.length)
      this.db
        .query(
          `UPDATE model_windows SET ${keys.map((k) => `${k} = ?`).join(", ")} ` +
            "WHERE model = ?",
        )
        .run(...(Object.values(fields) as any[]), model)
    const row = this.get(model)
    if (row)
      this.cache().set(model, { held: row.held_tokens, window: row.window })
  }

  /*
   * The largest context that an agent on the model holds now, as its
   * steps ON THAT MODEL measured it (costs.ts sets this: an agent that
   * moved to the model since its last step holds what another model
   * took, which says nothing of this one; the review before 1.6.0).
   */
  holdsNow: (model: string) => number = () => 0

  /*
   * The learned window of a model and the cap it puts on thresholds; null
   * when none is learned.
   */
  capOf(
    model: string | null | undefined,
  ): { cap: number; window: number } | null {
    if (!model) return null
    const window = this.cache().get(model)?.window
    return window ? { cap: cap(window), window } : null
  }

  /*
   * The largest context the model is known to have taken, ever (1.6.1; the
   * owner, 2026-12-19: "ok, for now impl busy, 1, 3"): a window that
   * OpenCode lists below it cannot be right (costs.ts), also after a
   * compaction has made every session on the model small again.
   */
  took(model: string | null | undefined): number {
    return model ? (this.cache().get(model)?.held ?? 0) : 0
  }

  // The listed windows that what a model took has kept out, said once
  // each while the server runs: "MODEL LISTED".
  private readonly said = new Set<string>()

  /*
   * A window that OpenCode lists for a model was not taken, because the
   * model has taken more than it and no session holds that much now
   * (1.6.1, the review before it): History says it once for each model
   * and number. Nothing else shows it: such a model has no row in the
   * list of windows, and its agents' views say only that the window is
   * not known.
   */
  disbelieve(model: string, listed: number, agent?: string) {
    const key = `${model} ${listed}`
    if (this.said.has(key)) return
    this.said.add(key)
    this.history.record("window.disbelieved", {
      ...(agent ? { agent } : {}),
      data: { model, listed, took: this.took(model) },
    })
  }

  /*
   * A step on a model held so much context: the model takes that much. A
   * learned window that is smaller cannot be right: it is forgotten.
   */
  held(model: string, context: number, agent?: string) {
    if (!model || !(context > 0)) return
    const known = this.cache().get(model)
    if (known && context <= known.held) return
    this.put(model, { held_tokens: context })
    if (known?.window != null && context > known.window)
      this.forget(model, "held", { agent, held: context })
  }

  /*
   * A turn of an agent on a model was refused as too long. `context`:
   * what its session held at its last step on that model (null: not
   * known); `text`: what OpenCode said; `since`: when the agent's error
   * state began (null: with this failure). A refusal in the error state
   * of the one that is remembered, by the same agent, is the same
   * request again (the retry after the compaction, the owner's Retry, a
   * retry after another kind of failure): it does not count. (The review
   * before 1.6.0: it was told by the failure before, so that another
   * kind of failure in between let one session teach a window "twice".)
   */
  refused(
    agent: string,
    model: string | null | undefined,
    context: number | null | undefined,
    text: string | null,
    since: number | null,
  ) {
    if (!model) return
    const row = this.get(model)
    const held = Math.max(row?.held_tokens ?? 0, this.holdsNow(model))
    // the refusal says the maximum; one below what the model is known
    // to have taken is not believed
    const stated = statedWindow(text)
    if (stated !== null && stated >= held) {
      this.learn(model, stated, "text", agent, held, { text })
      return
    }
    const again =
      since !== null &&
      row?.refused_agent === agent &&
      row.refused_at !== null &&
      row.refused_at >= since
    if (again || context == null || context < MIN_CONTEXT) return
    const first = row?.refused_tokens ?? null
    if (first !== null) {
      const larger = Math.max(first, context)
      const agree = larger - Math.min(first, context) <= larger * AGREE
      if (agree && held <= larger * MORE) {
        this.learn(model, Math.max(larger, held), "twice", agent, held, {
          contexts: [first, context],
        })
        return
      }
    }
    this.put(model, {
      held_tokens: held,
      refused_tokens: context,
      refused_at: this.now(),
      refused_agent: agent,
    })
    this.history.record("window.refused", {
      agent,
      data: { model, context },
    })
  }

  private learn(
    model: string,
    window: number,
    by: "text" | "twice",
    agent: string,
    held: number,
    how: { text?: string | null; contexts?: [number, number] },
  ) {
    const row = this.get(model)
    // what was remembered is used up
    const used = { refused_tokens: null, refused_at: null, refused_agent: null }
    if (row?.window === window) {
      this.put(model, { held_tokens: held, ...used })
      return
    }
    if (row?.alert)
      try {
        this.inbox.closeAlert(row.alert, "its window was learned again")
      } catch {}
    const at = cap(window)
    const alert = this.inbox.open("alert", {
      title:
        `Model ${model} takes ${n(window)} tokens at most: its agents ` +
        `are compacted at ${n(at)} from now on`,
      body:
        (by === "text"
          ? said(how.text) +
            `The provider said so as it refused a turn of ${agent}. `
          : "It refused a larger context twice: sessions that held " +
            `${n(how.contexts?.[0] ?? 0)} and ${n(how.contexts?.[1] ?? 0)} ` +
            "tokens were refused their next request (the last one " +
            `${agent}'s), and the model is not known to have taken more. `) +
        "No agent's compaction threshold on this model is above " +
        `${n(at)} tokens from now on (${LEARNED_SHARE * 100}% of that), ` +
        "whatever agent.compact_at says; a lower one stays. To forget it: " +
        "Forget under Model Windows on the Settings tab, or `autocode " +
        `windows clear ${model}\`. It is also forgotten when a session on ` +
        "the model holds more than that.",
    })
    this.put(model, {
      held_tokens: held,
      window,
      learned_by: by,
      learned_at: this.now(),
      alert,
      ...used,
    })
    this.history.record("window.learned", {
      agent,
      data: { model, window, cap: at, by },
    })
  }

  /*
   * A learned window goes. By the owner: all that is known of the model,
   * so that a window that shrank can be learned anew. By a step that
   * holds more (it cannot be right): what the model took stays.
   */
  private forget(
    model: string,
    by: "owner" | "held",
    more: { agent?: string; held?: number } = {},
  ) {
    const row = this.get(model)
    if (!row) return
    if (row.alert)
      try {
        this.inbox.closeAlert(
          row.alert,
          by === "owner"
            ? "forgotten by the owner"
            : "a session on the model holds more",
        )
      } catch {}
    if (by === "owner") {
      this.db.query("DELETE FROM model_windows WHERE model = ?").run(model)
      this.cache().delete(model)
      // a listed window that is kept out after this is said anew
      for (const key of this.said)
        if (key.startsWith(`${model} `)) this.said.delete(key)
    } else
      this.put(model, {
        window: null,
        learned_by: null,
        learned_at: null,
        alert: null,
      })
    this.history.record("window.forgotten", {
      ...(more.agent ? { agent: more.agent } : {}),
      data: {
        model,
        window: row.window,
        by,
        ...(more.held === undefined ? {} : { held: more.held }),
      },
    })
  }

  // The models with a learned window or a remembered refusal.
  list(): WindowView[] {
    const iso = (ms: number | null) =>
      ms === null ? null : new Date(ms).toISOString()
    return (
      this.db
        .query(
          "SELECT * FROM model_windows WHERE window IS NOT NULL " +
            "OR refused_tokens IS NOT NULL ORDER BY model",
        )
        .all() as Row[]
    ).map((r) => ({
      model: r.model,
      window: r.window,
      cap: r.window === null ? null : cap(r.window),
      by: r.learned_by,
      learned_at: iso(r.learned_at),
      refused:
        r.refused_tokens === null
          ? null
          : {
              context: r.refused_tokens,
              at: iso(r.refused_at) ?? "",
              agent: r.refused_agent,
            },
      held: r.held_tokens,
      agents: (
        this.db
          .query("SELECT COUNT(*) AS n FROM agents WHERE model = ?")
          .get(r.model) as { n: number }
      ).n,
    }))
  }

  // The owner's change: `{model, clear: true}` forgets what is known of
  // a model. What went: the learned window (null: none was learned) and
  // the largest context the model took.
  change(body: any): { model: string; window: number | null; held: number } {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, ["model", "clear"])
    if (!isModel(body.model))
      throw new AutocodeError(
        "bad_request",
        "the model is provider/model, like openai/gpt-5",
      )
    if (body.clear !== true)
      throw new AutocodeError("bad_request", "clear is true")
    // 1.6.1: what the model took goes too, with nothing learned of it: it
    // keeps a listed window out (costs.ts), and the model's window may
    // have become smaller in truth
    const row = this.get(body.model)
    if (!row)
      throw new AutocodeError(
        "no_window",
        `nothing is learned of ${body.model}`,
        404,
      )
    this.forget(body.model, "owner")
    return { model: row.model, window: row.window, held: row.held_tokens }
  }
}
