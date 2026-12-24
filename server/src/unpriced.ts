/*
 * Models whose calls have tokens and cost $0 (spec, Costs That No Cap Sees;
 * 1.6.10; the owner, 2026-12-24: "yes" to an alert once a day for each).
 * OpenCode prices a step by what its provider says that it cost, else by the
 * prices in its config; without either it costs $0, and the daily caps and
 * the runs' caps do not see it, whatever the provider charges. Three such
 * gaps in two weeks were found by people, after 3 to 10 days. Nothing is
 * guessed here: the owner is told, and sets the price, or says that the
 * model is free (server.free_models).
 */
import type { Database } from "bun:sqlite"
import { isFreeModel } from "@autocode/shared"
import type { Kinds } from "./cost-parts.ts"
import type { Inbox } from "./messages.ts"

// The tokens of one model's steps at $0 on one machine in one day from
// which the owner is told: no test call gets there, and any work does within
// minutes, since each step reads its whole context.
const TOLD_FROM = 1_000_000
/*
 * An alert closes at a step that has a price, once so long has passed
 * without one at $0: two folders of a machine can have configs of their own,
 * only one of them with the price, and the other may work at night only (the
 * two reviews).
 */
const OVER_AFTER = 24 * 3_600_000
const MAX_MODEL = 200
// how many of those who used it are named
const NAMED = 3

interface User {
  agent_id: string
  steps: number
  tokens: number
}

export class Unpriced {
  constructor(
    private readonly db: Database,
    private readonly inbox: Inbox,
    // server.free_models as it is now
    private readonly free: () => string,
    private readonly now: () => number,
    private readonly day: () => string,
  ) {}

  // A step that was counted: its session, whom it counts for, its dollars.
  step(
    session: string,
    payer: string,
    event: { model?: unknown; model_name?: unknown; rates?: unknown },
    usd: number,
    tokens: Kinds | null,
  ) {
    const model = typeof event.model === "string" ? event.model.trim() : ""
    const machine = this.machineOf(session)
    if (!model || model.length > MAX_MODEL || !machine) return
    if (usd > 0) return this.priced(machine, model)
    if (isFreeModel(this.free(), model)) return this.isFree(machine, model)
    const used = tokens
      ? tokens.input + tokens.output + tokens.read + tokens.write
      : 0
    if (!used) return
    const day = this.day()
    this.db
      .query(
        `INSERT INTO unpriced
           (day, machine, model, agent_id, steps, tokens, last_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (day, machine, model, agent_id) DO UPDATE SET
           steps = steps + 1, tokens = tokens + excluded.tokens,
           last_at = excluded.last_at`,
      )
      .run(day, machine, model, payer, used, this.now())
    const told = this.toldOf(machine, model)
    if (told?.day === day) return
    const users = this.db
      .query(
        "SELECT agent_id, steps, tokens FROM unpriced " +
          "WHERE day = ? AND machine = ? AND model = ? " +
          "ORDER BY tokens DESC, agent_id",
      )
      .all(day, machine, model) as User[]
    if (users.reduce((n, u) => n + u.tokens, 0) < TOLD_FROM) return
    if (told) this.inbox.closeAlert(told.alert, "it was told of again")
    const alert = this.inbox.open(
      "alert",
      this.words(machine, model, event, users),
    )
    this.db
      .query(
        `INSERT INTO unpriced_told (machine, model, day, alert)
           VALUES (?, ?, ?, ?)
         ON CONFLICT (machine, model) DO UPDATE SET
           day = excluded.day, alert = excluded.alert`,
      )
      .run(machine, model, day, alert)
  }

  // A step of it has a price there: an open alert may be over. (Most steps
  // have one: whether an alert is open comes first.)
  private priced(machine: string, model: string) {
    const told = this.toldOf(machine, model)
    if (!told || !this.isOpen(told.alert)) return
    const last = (
      this.db
        .query(
          "SELECT MAX(last_at) AS at FROM unpriced " +
            "WHERE day >= ? AND machine = ? AND model = ?",
        )
        .get(told.day, machine, model) as { at: number | null }
    ).at
    if (last === null || this.now() - last >= OVER_AFTER)
      this.inbox.closeAlert(told.alert, "its calls have a price now")
  }

  // The owner said that it is free: what was counted today says nothing.
  private isFree(machine: string, model: string) {
    this.db
      .query("DELETE FROM unpriced WHERE day = ? AND machine = ? AND model = ?")
      .run(this.day(), machine, model)
    const told = this.toldOf(machine, model)
    if (told) this.inbox.closeAlert(told.alert, "it is in server.free_models")
  }

  private toldOf(machine: string, model: string) {
    return this.db
      .query(
        "SELECT day, alert FROM unpriced_told WHERE machine = ? AND model = ?",
      )
      .get(machine, model) as { day: string; alert: string } | null
  }

  private isOpen(alert: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM inbox WHERE id = ? AND closed_at IS NULL")
      .get(alert)
  }

  private machineOf(session: string): string | undefined {
    return (
      this.db
        .query(
          "SELECT h.machine FROM sessions s JOIN hosts h ON h.id = s.host_id " +
            "WHERE s.id = ?",
        )
        .get(session) as { machine: string } | null
    )?.machine
  }

  private words(
    machine: string,
    model: string,
    event: { model_name?: unknown; rates?: unknown },
    users: User[],
  ) {
    const name = event.model_name
    const calls = users.reduce((n, u) => n + u.steps, 0)
    const tokens = users.reduce((n, u) => n + u.tokens, 0)
    // the plugin gives a model's rates only when OpenCode has a price
    const why = event.rates
      ? `OpenCode has a price for this model on ${machine}, but the ` +
        "provider said that the calls cost $0, and OpenCode takes its word."
      : `OpenCode has no price for this model on ${machine}.`
    const what = event.rates
      ? "See what the provider says of them in your account there."
      : `Set the price in the OpenCode config on ${machine} (the model's ` +
        "`cost`, in dollars per million tokens)."
    // (as the setting takes it: no space, comma or equals sign)
    const pattern = model.replace(/[\s,=]/g, "*")
    const free = this.free()
    const list = free === "none" ? pattern : `${free}, ${pattern}`
    return {
      title:
        `${typeof name === "string" && name ? `${name} (${model})` : model}: ` +
        `its calls count as $0 on ${machine}`,
      body:
        `Today ${calls} call${calls === 1 ? "" : "s"} with ` +
        `${(tokens / 1e6).toFixed(1)} million tokens, for ${names(users)}. ` +
        `${why} No daily cap and no run cap sees these calls, whatever the ` +
        `provider charges. ${what} If the model is free, or paid by a plan, ` +
        "add it to server.free_models on the Settings tab, or with " +
        `\`autocode settings set server.free_models "${list}"\`. You are ` +
        "told once a day while it goes on.",
    }
  }

  // Kept as long as the costs' days.
  trim(before: string) {
    this.db.query("DELETE FROM unpriced WHERE day < ?").run(before)
  }
}

// Whom the calls were for: the first few, and how many more.
function names(users: User[]): string {
  const named = users
    .slice(0, NAMED)
    .map((u) =>
      u.agent_id.startsWith("job:")
        ? `the job ${u.agent_id.slice("job:".length)}`
        : u.agent_id,
    )
  const more = users.length - named.length
  const last = more ? `${more} more` : named.pop()
  return named.length ? `${named.join(", ")} and ${last}` : `${last}`
}
