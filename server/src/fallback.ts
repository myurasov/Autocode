/*
 * The model fallback (1.5.0; the owner, 2026-12-12, during an outage of a
 * provider that most of his agents ran on: "i want to implement the ability
 * to auto switch the model and/or provider after X retries (or when itc
 * certail model or provider are down)"; "instead of per-agent fallback
 * models list i want per-model (eg which model gets superseeded with each
 * one, and +1/+2/-1/-2 on effort").
 *
 * A table for the server says which model takes a model's place. An agent
 * whose turns fail on its model agent.fallback_after times in a row, by
 * the provider's own doing, goes on with the substitute: the plugin of its
 * machine sets it (the owner's form of the `model` instruction, with the
 * nearest effort the substitute offers), and the failed turn is retried
 * at once. The model is then marked down, so that the others on it move
 * at their first failure. The agent remembers its home, and goes back
 * between turns: at once when its home is not down; else once
 * agent.fallback_return has passed since it left (the auto-return; 0:
 * never by itself). A turn that works on a model that Autocode marked
 * down marks it up.
 *
 * Autocode's mark is of a model ON A MACHINE (1.6.0; the owner,
 * 2026-12-19: "implement 2,3,6", of "a model marked down per machine"):
 * a key that is wrong on one machine, or a login that is missing there,
 * says nothing of the others. So an agent moves at its first failure
 * when its own machine has the mark, a turn that works takes away the
 * mark of its own machine, and an agent's home is down for it by its own
 * machine's mark. The owner's mark by hand is on the model's row, for
 * the whole server.
 *
 * Two models may cover each other (1.6.12; the owner, 2026-12-25: "yes",
 * to "Let two models cover each other, so that both rows can stay"): the
 * rows may form a ring. What keeps an agent from going round it without
 * end: it moves only while a model that its rows lead to is not down for
 * it, or was marked down by Autocode long enough ago to be worth a try;
 * its home is no substitute for it, but where it returns to; and a model
 * on which it failed is marked down also when it cannot leave it.
 *
 * Here: the table and its checks, the marks, and an agent's steps. The
 * retries call in at a failed turn and at one that worked (retries.ts);
 * the delivery sends what is due and takes the plugin's answers
 * (delivery.ts).
 */
import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  onlyFields,
  parseDuration,
  resolveSettings,
  shiftEffort,
  toollessWarning,
} from "@autocode/shared"
import type { History } from "./history.ts"
import type { Inbox } from "./messages.ts"
import { machinesWithout } from "./provider-tools.ts"
import { NO_ROUTE, retryable, said } from "./retries.ts"
import type { SettingsStore } from "./settings-store.ts"

// The most rows the table holds.
const ROWS_MAX = 500
// The longest an agent waits before it tries its home again.
const WAIT_MAX = 8 * 3600_000
// How long the plugin has for a question (as the lost effort's look).
export const FALLBACK_WAIT_MS = 10 * 60_000
// A return that could not be made is not tried again before this.
const HOME_AGAIN_MS = 10 * 60_000
// OpenCode's word for a model that was set without an effort.
const NO_EFFORT = "default"

export interface FallbackView {
  model: string
  substitute: string
  shift: number
  // what an agent without an effort gets; null: the substitute's default
  effort: string | null
  // 1.6.0: the effort that EVERY agent gets on the substitute, in place
  // of a shift (absent: none)
  always?: string
  // 1.6.0: the substitute is on a provider without Autocode's tools
  toolless?: true
  // the machines where that is so, when it is not so on all (1.8.4)
  toolless_on?: string[]
  // by the owner: for the whole server. By Autocode (1.6.0): on those
  // machines, since the earliest of their marks
  down: { since: string; by: string; machines?: string[] } | null
  // the agents that run on the model, and those that are away from it
  agents: number
  away: number
}

interface Row {
  model: string
  substitute: string
  shift: number
  effort: string | null
  always: string | null
  // the owner's mark by hand (through 1.5.4 Autocode's was here too)
  down_since: number | null
  down_by: string | null
  down_error: string | null
  alert: string | null
}

// Autocode's mark of a model on a machine (1.6.0).
interface Mark {
  model: string
  machine: string
  since: number
  error: string | null
  alert: string | null
}

// What the plugin was asked for an agent, kept on its row until answered.
interface Asked {
  model: string
  effort: string | null
  // the model it had, and its effort then (`was`: a turn may start on the
  // substitute, and say its effort, before the plugin's answer is taken)
  from: string
  was?: string | null
  // back: its home again; else the error it left with, how many turns
  // failed in a row, and whether the model was down already
  back?: true
  // 1.6.12: the substitute is marked down, and is tried all the same
  probe?: true
  error?: string
  count?: number
  down?: boolean
}

const MODEL = /^[^/\s]+\/\S+$/
const isModel = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 200 && MODEL.test(v)

const iso = (ms: number) => new Date(ms).toISOString()

// " (effort high)", or nothing for none.
const effortWords = (effort: string | null) =>
  effort && effort !== NO_EFFORT ? ` (effort ${effort})` : ""

/*
 * What the alert of a model that is down on a machine says of its agents,
 * in its title and in its body: they go on with the substitute; or they
 * stay, since all that the model's rows lead to is down too (1.6.12).
 */
interface DownWords {
  title: string
  body: string
}
const NONE_LEFT = ", and so is every model that could take its place"
// Either of the two in an alert (reword; the tests hold them together).
const TITLE_WORDS = new RegExp(
  `(?:${NONE_LEFT}|: its agents there go on with \\S+)$`,
)
const BODY_WORDS =
  /(?:Its substitute \S+ is marked down there too,.*? on this one marks it up\. |Each agent on it on .*? works on it there marks it up\. )/s
function downWords(row: Row, machine: string, stays: boolean): DownWords {
  if (stays)
    return {
      title: NONE_LEFT,
      body:
        `Its substitute ${row.substitute} is marked down there too, and so ` +
        "is what that one leads to. Autocode keeps retrying its agents " +
        "there on it. It tries the others again after " +
        "agent.fallback_return (0: never by itself), then ever less often, " +
        "and moves an agent at its next failed turn once one of them is " +
        "up. A turn that works on this one marks it up. ",
    }
  return {
    title: `: its agents there go on with ${row.substitute}`,
    body:
      `Each agent on it on ${machine} moves when a turn of its own fails, ` +
      "and goes back between turns once the model is up again there: an " +
      "agent tries its own model after agent.fallback_return (0: never by " +
      "itself), and a turn that works on it there marks it up. ",
  }
}

// Whether a plugin's version is 1.5.0 or later: it knows `nearest`.
function knows(version: string | null | undefined): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "")
  if (!m) return false
  const [major, minor] = [Number(m[1]), Number(m[2])]
  return major > 1 || (major === 1 && minor >= 5)
}

// A substitute whose sessions have none of Autocode's tools (1.6.0), and on
// which machines when only on some (1.8.4).
function withoutTools(at: { all: boolean; on: string[] }): {
  toolless?: true
  toolless_on?: string[]
} {
  if (at.all) return { toolless: true }
  return at.on.length ? { toolless: true, toolless_on: at.on } : {}
}

export class Fallbacks {
  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly settings: SettingsStore,
    private readonly inbox: Inbox,
    private readonly now: () => number,
  ) {}

  // The agent's model and effort were set (costs.ts: its views, History).
  onModelSet: (
    agent: string,
    model: string,
    effort: string | null,
    more: Record<string, unknown>,
  ) => void = () => {}
  // The agent is told (a notice, which its next prompt carries).
  onTell: (agent: string, text: string) => void = () => {}
  // The agent's home was set again while it was not active: its next
  // prompt says so (`was`: the model it knew).
  onHome: (agent: string, was: string) => void = () => {}
  // A switch could not be made: the usual retries go on (retries.ts).
  onRefused: (agent: string) => void = () => {}
  // Queues an instruction for the agent's machine; returns its ID.
  enqueue: (
    host: string,
    type: string,
    payload: Record<string, unknown>,
    expiresInMs: number,
  ) => string = () => ""
  // An instruction's state (hosts.ts).
  instruction: (id: string) =>
    | {
        acked: boolean
        ok: boolean
        result: unknown
        error: string | null
      }
    | undefined = () => undefined
  // Drops an instruction that is not answered.
  drop: (id: string) => void = () => {}

  /*
   * 1.6.12, in memory (after a restart the mark's own time counts again):
   * when a model that Autocode marked down was last tried by an agent of a
   * ring that has nothing else, and how often; and the agents that left
   * their home to try one, with whether a turn has failed there: they are
   * home at once then.
   */
  private readonly tried = new Map<string, { at: number; n: number }>()
  private readonly probes = new Map<string, boolean>()

  private get(model: string | null | undefined): Row | null {
    if (!model) return null
    return this.db
      .query("SELECT * FROM fallbacks WHERE model = ?")
      .get(model) as Row | null
  }

  private agent(id: string): any {
    return this.db.query("SELECT * FROM agents WHERE id = ?").get(id)
  }

  // The machine an agent runs on, by its name.
  private machine(agent: string): string | null {
    const row = this.db
      .query(
        "SELECT h.machine AS machine FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id " +
          "JOIN hosts h ON h.id = s.host_id WHERE a.id = ?",
      )
      .get(agent) as { machine: string } | null
    return row?.machine ?? null
  }

  // Autocode's mark of a model on a machine, and all of a model's.
  private mark(model: string, machine: string | null): Mark | null {
    if (!machine) return null
    return this.db
      .query("SELECT * FROM fallback_down WHERE model = ? AND machine = ?")
      .get(model, machine) as Mark | null
  }

  private marks(model: string): Mark[] {
    return this.db
      .query("SELECT * FROM fallback_down WHERE model = ? ORDER BY machine")
      .all(model) as Mark[]
  }

  // A row's state: the owner's mark, else Autocode's on its machines.
  private down(r: Row): FallbackView["down"] {
    if (r.down_since != null)
      return { since: iso(r.down_since), by: r.down_by ?? "owner" }
    const marks = this.marks(r.model)
    if (!marks.length) return null
    return {
      since: iso(Math.min(...marks.map((m) => m.since))),
      by: "autocode",
      machines: marks.map((m) => m.machine),
    }
  }

  /*
   * The models that a model leads to, along the rows, in order. A ring
   * (1.6.12) ends where it comes to one that is there already, so the
   * model itself is among them then.
   */
  private after(model: string): Set<string> {
    const after = new Set<string>()
    let row = this.get(model)
    while (row && !after.has(row.substitute)) {
      after.add(row.substitute)
      row = this.get(row.substitute)
    }
    return after
  }

  // The same without the model itself.
  private othersOf(model: string): string[] {
    return [...this.after(model)].filter((m) => m !== model)
  }

  // Whether a model is down on a machine: by the owner, or by Autocode.
  private isDown(model: string, machine: string | null): boolean {
    const row = this.get(model)
    return !!row && (row.down_since != null || !!this.mark(model, machine))
  }

  // agent.fallback_return of an agent after `n` tries that failed: twice
  // as long for each, at most 8 hours; null: never by itself.
  private returnWait(agent: string, n: number): number | null {
    let wait = 0
    try {
      wait = parseDuration(String(this.values(agent)["agent.fallback_return"]))
    } catch {}
    return wait ? Math.min(WAIT_MAX, wait * 2 ** Math.min(n, 20)) : null
  }

  /*
   * Whether a model that is down on a machine is worth a try by an agent
   * that has nothing else (1.6.12): Autocode marked it, and the wait has
   * passed since, or since the last such try there. (The review before
   * 1.6.12: only a turn takes a mark away, and the agent that made it may
   * have gone home and rest there. An agent of the other model then stayed
   * on it for ever while it failed, though the marked one worked.)
   */
  private worthATry(agent: string, model: string, machine: string | null) {
    // (beside a mark of the owner's there is none of Autocode's)
    const mark = this.mark(model, machine)
    if (!mark) return false
    const last = this.tried.get(`${mark.machine}\n${model}`)
    const wait = this.returnWait(agent, last?.n ?? 0)
    return wait !== null && this.now() >= (last?.at ?? mark.since) + wait
  }

  // Whether an agent's retries have run out (agent.retry_attempts).
  private spent(row: any): boolean {
    const max = Number(this.values(row.id)["agent.retry_attempts"]) || 0
    return max > 0 && (row.retries ?? 0) >= max
  }

  private set(agent: string, fields: Record<string, unknown>) {
    const keys = Object.keys(fields)
    this.db
      .query(
        `UPDATE agents SET ${keys.map((k) => `${k} = ?`).join(", ")} ` +
          "WHERE id = ?",
      )
      .run(...(Object.values(fields) as any[]), agent)
  }

  private values(agent: string) {
    return resolveSettings(this.settings.layers(), agent).values
  }

  // The table, by model, with each model's state and its agents.
  list(): FallbackView[] {
    const count = (column: string, model: string) =>
      (
        this.db
          .query(`SELECT COUNT(*) AS n FROM agents WHERE ${column} = ?`)
          .get(model) as { n: number }
      ).n
    return (
      this.db.query("SELECT * FROM fallbacks ORDER BY model").all() as Row[]
    ).map((r) => ({
      ...withoutTools(machinesWithout(this.db, r.substitute)),
      model: r.model,
      substitute: r.substitute,
      shift: r.shift,
      effort: r.effort,
      ...(r.always ? { always: r.always } : {}),
      down: this.down(r),
      agents: count("model", r.model),
      away: count("home_model", r.model),
    }))
  }

  /*
   * The owner's change of the table: a row set (`model`, `substitute`,
   * `shift`, `effort`, or `always` in their place), removed (`remove:
   * true`), or its model marked down or up (`down: true`, `down: false`).
   * `warning`: what the owner is told of the row he set (1.6.0: a
   * substitute on a provider without Autocode's tools).
   */
  change(body: any): { warning?: string } {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, [
      "model",
      "substitute",
      "shift",
      "effort",
      "always",
      "remove",
      "down",
    ])
    if (!isModel(body.model))
      throw new AutocodeError(
        "bad_request",
        "the model is provider/model, like openai/gpt-5",
      )
    const model: string = body.model
    if (body.remove !== undefined || body.down !== undefined) {
      onlyFields(body, ["model", body.remove !== undefined ? "remove" : "down"])
      const row = this.get(model)
      if (!row)
        throw new AutocodeError("no_fallback", `${model} has no row`, 404)
      if (body.remove !== undefined) {
        if (body.remove !== true)
          throw new AutocodeError("bad_request", "remove is true")
        // its marks go with it, and their alerts
        for (const m of this.marks(model)) this.unmark(m, "its row was removed")
        this.db.query("DELETE FROM fallbacks WHERE model = ?").run(model)
        this.reword()
        this.history.record("fallback.changed", {
          data: { model, removed: true },
        })
        return {}
      }
      if (typeof body.down !== "boolean")
        throw new AutocodeError("bad_request", "down is true or false")
      if (body.down) this.ownerDown(row)
      else this.ownerUp(row)
      return {}
    }
    if (!isModel(body.substitute))
      throw new AutocodeError(
        "bad_request",
        "the substitute is provider/model, like openai/gpt-5",
      )
    const substitute: string = body.substitute
    if (substitute === model)
      throw new AutocodeError(
        "bad_request",
        `${model} cannot be its own substitute`,
      )
    const shift = body.shift ?? 0
    if (!Number.isInteger(shift) || shift < -2 || shift > 2)
      throw new AutocodeError("bad_request", "the shift is -2, -1, 0, 1 or 2")
    let effort: string | null = null
    if (body.effort !== undefined && body.effort !== null && body.effort !== "")
      if (
        typeof body.effort !== "string" ||
        body.effort.length > 100 ||
        /\s/.test(body.effort)
      )
        throw new AutocodeError(
          "bad_request",
          "the effort is a name of at most 100 characters, like high",
        )
      else effort = body.effort
    /*
     * 1.6.0: `always`, the effort that every agent gets on the substitute
     * (for efforts with names of their own, which a shift along the
     * ladder cannot reach). It takes the place of shift and effort.
     */
    let always: string | null = null
    if (body.always !== undefined && body.always !== null && body.always !== "")
      if (
        typeof body.always !== "string" ||
        body.always.length > 100 ||
        /\s/.test(body.always)
      )
        throw new AutocodeError(
          "bad_request",
          "always is an effort's name of at most 100 characters, like high",
        )
      else always = body.always
    if (always && (shift !== 0 || effort))
      throw new AutocodeError(
        "bad_request",
        "always takes the place of shift and effort: give it alone",
      )
    const had = this.get(model)
    if (!had) {
      const n = (
        this.db.query("SELECT COUNT(*) AS n FROM fallbacks").get() as {
          n: number
        }
      ).n
      if (n >= ROWS_MAX)
        throw new AutocodeError(
          "bad_request",
          `the table holds at most ${ROWS_MAX} rows`,
        )
    }
    this.db
      .query(
        "INSERT INTO fallbacks (model, substitute, shift, effort, always, " +
          "updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (model) DO " +
          "UPDATE SET substitute = excluded.substitute, " +
          "shift = excluded.shift, effort = excluded.effort, " +
          "always = excluded.always, updated_at = excluded.updated_at",
      )
      .run(model, substitute, shift, effort, always, this.now())
    this.reword()
    this.history.record("fallback.changed", {
      data: { model, substitute, shift, effort, ...(always ? { always } : {}) },
    })
    // 1.6.0: set all the same, and said: an agent there cannot act
    // (1.8.4: on the machines where it cannot)
    const { toolless, toolless_on } = withoutTools(
      machinesWithout(this.db, substitute),
    )
    return toolless ? { warning: toollessWarning(substitute, toolless_on) } : {}
  }

  /*
   * A mark of Autocode's goes. Its alert closes with it; an alert that
   * several marks carry (those of a mark from before 1.6.0, which was
   * for the whole server) closes with the last of them.
   */
  private unmark(mark: Mark, why: string) {
    this.tried.delete(`${mark.machine}\n${mark.model}`)
    this.db
      .query("DELETE FROM fallback_down WHERE model = ? AND machine = ?")
      .run(mark.model, mark.machine)
    this.reword()
    if (!mark.alert) return
    const shared = this.db
      .query("SELECT 1 FROM fallback_down WHERE alert = ? LIMIT 1")
      .get(mark.alert)
    if (shared) return
    try {
      this.inbox.closeAlert(mark.alert, why)
    } catch {}
  }

  /*
   * A row or a mark changed (1.6.12): the open alerts of the models that
   * are down say what holds now: which model takes a model's place; and
   * one that said that none was left says so only while that is true.
   */
  private reword() {
    for (const m of this.db
      .query("SELECT * FROM fallback_down WHERE alert IS NOT NULL")
      .all() as Mark[]) {
      const row = this.get(m.model)
      const item = this.db
        .query(
          "SELECT title, body FROM inbox WHERE id = ? AND closed_at IS NULL",
        )
        .get(m.alert) as { title: string; body: string } | null
      if (!row || !item) continue
      const stays =
        item.title.endsWith(NONE_LEFT) &&
        this.othersOf(row.model).every((o) => this.isDown(o, m.machine))
      const words = downWords(row, m.machine, stays)
      this.db.query("UPDATE inbox SET title = ?, body = ? WHERE id = ?").run(
        item.title.replace(TITLE_WORDS, () => words.title),
        item.body.replace(BODY_WORDS, () => words.body),
        m.alert,
      )
    }
  }

  /*
   * The owner marks a model down by hand: for the whole server, until he
   * takes his mark away. Autocode's marks of it go into his (their
   * alerts close; his mark has the earliest one's time and error).
   */
  private ownerDown(row: Row) {
    if (row.down_since != null) return
    const marks = this.marks(row.model)
    let first: Mark | null = null
    for (const m of marks) if (!first || m.since < first.since) first = m
    // his mark first: the model is down all the while
    this.db
      .query(
        "UPDATE fallbacks SET down_since = ?, down_by = 'owner', " +
          "down_error = ?, alert = NULL WHERE model = ?",
      )
      .run(first?.since ?? this.now(), first?.error ?? null, row.model)
    for (const m of marks) this.unmark(m, "marked down by the owner")
    this.history.record("model.down", {
      data: { model: row.model, substitute: row.substitute, by: "owner" },
    })
  }

  // The owner marks a model up: his own mark goes, and every machine's.
  private ownerUp(row: Row) {
    const marks = this.marks(row.model)
    if (row.down_since == null && !marks.length) return
    for (const m of marks) this.unmark(m, "the model works again")
    this.db
      .query(
        "UPDATE fallbacks SET down_since = NULL, down_by = NULL, " +
          "down_error = NULL, alert = NULL WHERE model = ?",
      )
      .run(row.model)
    this.reword()
    this.history.record("model.up", {
      data: {
        model: row.model,
        by: "owner",
        ...(marks.length ? { machines: marks.map((m) => m.machine) } : {}),
      },
    })
  }

  /*
   * A model is down on a machine, by Autocode: an agent there left it
   * after its failures, or cannot leave it (`stays`, 1.6.12: all that its
   * rows lead to is down as well). One alert for that machine's outage.
   * Not beside the owner's mark, which holds for every machine.
   */
  private machineDown(
    row: Row,
    machine: string,
    // `message`: what OpenCode said of the agent's last failed turn (1.6.0)
    more: {
      agent: string
      error?: string
      count?: number
      message?: string | null
      stays?: true
    },
  ) {
    if (row.down_since != null || this.mark(row.model, machine)) return
    const n = more.count ?? 1
    const words = downWords(row, machine, !!more.stays)
    const alert = this.inbox.open("alert", {
      title:
        `Model ${row.model} is down on ${machine} (${more.error})` +
        words.title,
      body:
        (n > 1
          ? `The turns of ${more.agent} failed ${n} times in a row on ` +
            `${row.model}. `
          : `A turn of ${more.agent} failed on ${row.model}. `) +
        // its text is a block of its own: the sentence ends before it
        (more.message ? said(more.message) : "") +
        words.body +
        "This alert closes then. Agents on other machines are not " +
        `moved: the mark is for ${machine} alone. To end it by hand: Mark ` +
        "Up in Model Fallback on the Settings tab, or `autocode fallback " +
        `up ${row.model}\`.`,
    })
    this.db
      .query(
        "INSERT INTO fallback_down (model, machine, since, error, alert) " +
          "VALUES (?, ?, ?, ?, ?)",
      )
      .run(row.model, machine, this.now(), more.error ?? null, alert)
    this.history.record("model.down", {
      agent: more.agent,
      data: {
        model: row.model,
        substitute: row.substitute,
        by: "autocode",
        machine,
        ...(more.error ? { error: more.error } : {}),
        ...(more.stays ? { no_way_on: true } : {}),
      },
    })
  }

  /*
   * Autocode's mark of a machine goes: a turn worked on the model there
   * (`agent`: whose); or no turn there could take it away any more: the
   * machine is gone (`gone`), or the mark concerns no agent of it
   * (`unused`).
   */
  private machineUp(mark: Mark, how: { agent: string } | "gone" | "unused") {
    const agent = typeof how === "string" ? undefined : how.agent
    this.unmark(
      mark,
      agent
        ? "the model works again"
        : how === "gone"
          ? "its machine is gone"
          : `no agent on ${mark.machine} is on the model or away from it`,
    )
    this.history.record("model.up", {
      ...(agent ? { agent } : {}),
      data: {
        model: mark.model,
        by: "autocode",
        machine: mark.machine,
        ...(typeof how === "string" ? { [how]: true } : {}),
      },
    })
  }

  /*
   * Whether a mark concerns an agent of its machine: one that is on the
   * model, away from it, or past it on a chain (away from its home, on a
   * model that the marked one leads to: it left the marked model too).
   * The review before 1.6.0: a mark that concerns nobody stood with its
   * alert until the owner's Mark Up, since only a turn on that model on
   * that machine takes a mark away, and there was none to come: the
   * agent that left was unregistered or got another model from the
   * owner; or the model is a chain's middle one, which an agent that
   * goes home never tries again.
   */
  private concerns(mark: Mark): boolean {
    const agents = this.db
      .query(
        "SELECT a.model, a.home_model FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id " +
          "JOIN hosts h ON h.id = s.host_id WHERE h.machine = ?",
      )
      .all(mark.machine) as {
      model: string | null
      home_model: string | null
    }[]
    if (
      agents.some((a) => a.model === mark.model || a.home_model === mark.model)
    )
      return true
    // what the marked model leads to, along its chain
    const after = this.after(mark.model)
    return agents.some((a) => !!a.home_model && !!a.model && after.has(a.model))
  }

  /*
   * The effort of an agent that goes on from a row's model to one that the
   * rows lead to: as if it had gone there step by step. By way of its
   * home it has the effort it had at home.
   */
  private effortAlong(f: Row, to: string, agent: any): string | null {
    let effort: string | null = agent.effort ?? null
    for (let r: Row | null = f; r; r = this.get(r.substitute)) {
      effort =
        r.substitute === agent.home_model
          ? (agent.home_effort ?? null)
          : this.effortOn(r, effort)
      if (r.substitute === to) break
    }
    return effort
  }

  // The effort an agent gets on a row's substitute.
  private effortOn(row: Row, had: string | null): string | null {
    // 1.6.0: the row names it, for every agent
    if (row.always) return row.always
    if (!had || had === NO_EFFORT) return row.effort
    return shiftEffort(had, row.shift)
  }

  // Whether the plugin of the agent's machine knows `nearest` (1.5.0).
  private capable(agent: string): boolean {
    const row = this.db
      .query(
        "SELECT h.plugin_version AS v FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id " +
          "JOIN hosts h ON h.id = s.host_id WHERE a.id = ?",
      )
      .get(agent) as { v: string | null } | null
    return knows(row?.v)
  }

  // Whether an agent waits for a short rate limit (1.10.0, retries.ts): not
  // on a model that the owner marked down, nor at the first try of its home
  // while that is still marked down on its machine.
  waits(row: any): boolean {
    const f = this.get(row?.model)
    if (!f) return true
    if (f.down_since != null) return false
    return !row.home_trial || !this.mark(f.model, this.machine(row.id))
  }

  /*
   * A turn of an agent failed by its provider's doing, for the `failures`th
   * time in a row on its model (`row`: the agent's, with the error just
   * set). True when the fallback takes it from here: the switch is due at
   * once, in place of a retry prompt. `now`: it was waited for long enough
   * (a rate limit, 1.10.0): agent.fallback_after does not hold it.
   */
  failed(
    agent: string,
    row: any,
    error: string,
    failures: number,
    now = false,
  ): boolean {
    // asked (to move, or to go home), and not answered: the retry comes
    // with the plugin's answer; nothing else is asked meanwhile. (A move
    // that was due and had not gone out is decided anew: retries.ts.)
    if (row.fallback_step === 2 || row.fallback_step === 4) return true
    // it could not be made: not again until the agent is well
    if (row.fallback_step === 3) return false
    const values = this.values(agent)
    if (values["agent.fallback"] !== "on") return false
    const f = this.get(row.model)
    if (!f) return false
    // down: by the owner's hand, or by Autocode on the agent's machine
    const machine = this.machine(agent)
    const down = this.isDown(f.model, machine)
    const after = Number(values["agent.fallback_after"]) || 3
    if (!down && !now && failures < after) return false
    /*
     * 1.6.12, in a ring (without one the last model that the rows lead to
     * has no row, is not down, and nothing here applies). Its home is no
     * substitute for it: when that is up and comes next, or is all there
     * is, it goes home (tick).
     */
    const others = this.othersOf(f.model)
    const home: string | null = row.home_model ?? null
    const up = others.filter((m) => m !== home && !this.isDown(m, machine))
    let to = f.substitute
    if (
      home &&
      others.includes(home) &&
      !this.isDown(home, machine) &&
      (to === home || !up.length)
    )
      return false
    // its home is next, and down: on to what comes after it
    if (to === home && up.length) to = up[0] as string
    // all is down: what was marked down a while ago is worth a try
    const probe = up.length
      ? undefined
      : others.find(
          (m) =>
            m !== home && !this.spent(row) && this.worthATry(agent, m, machine),
        )
    if (probe) to = probe
    // nothing is: it stays, and is retried where it is; the owner is told
    else if (!up.length) {
      if (machine)
        this.machineDown(f, machine, {
          agent,
          error,
          count: failures,
          message: row.error_message,
          stays: true,
        })
      return false
    }
    const asked: Asked = {
      model: to,
      effort: this.effortAlong(f, to, row),
      from: f.model,
      was: row.effort ?? null,
      error,
      count: failures,
      down,
      ...(probe ? { probe: true as const } : {}),
    }
    if (!this.capable(agent)) {
      this.refused(
        agent,
        asked,
        "the Autocode plugin of its machine is older than 1.5.0: update " +
          "it there (autocode plugin install)",
        false,
      )
      return false
    }
    this.set(agent, {
      fallback_step: 1,
      fallback_to: JSON.stringify(asked),
      retry_at: this.now(),
    })
    if (probe) {
      const key = `${machine}\n${probe}`
      const n = (this.tried.get(key)?.n ?? 0) + 1
      this.tried.set(key, { at: this.now(), n })
    }
    return true
  }

  /*
   * Whether an agent (its row) may still go on with another model while
   * the one it is on keeps failing (1.6.12): its home is up; or its model
   * has a row, agent.fallback is on, and its machine can make the move and
   * has not refused it.
   */
  mayMove(row: any): boolean {
    if (row.home_model && !this.isDown(row.home_model, this.machine(row.id)))
      return true
    return (
      !!this.get(row.model) &&
      row.fallback_step !== 3 &&
      this.values(row.id)["agent.fallback"] === "on" &&
      this.capable(row.id)
    )
  }

  // The switch is due for an agent's row: the delivery sends it.
  due(row: any): boolean {
    return (
      !!row?.error &&
      row.fallback_step === 1 &&
      row.retry_at != null &&
      this.now() >= row.retry_at
    )
  }

  // What to ask the plugin for an agent's row that is due.
  payload(row: any): Record<string, unknown> {
    const asked = JSON.parse(row.fallback_to) as Asked
    return {
      session: row.session_id,
      model: asked.model,
      effort: asked.effort,
      nearest: true,
      fallback: true,
    }
  }

  // It went out: the retry comes once the plugin has answered.
  sent(agent: string, instruction: string) {
    this.set(agent, {
      fallback_step: 2,
      retry_at: null,
      fallback_instruction: instruction,
    })
  }

  // A switch that could not be made: History, one alert, the usual retries.
  private refused(agent: string, asked: Asked, why: string, said: boolean) {
    this.set(agent, {
      // an agent that is well again meanwhile is asked anew when it fails
      fallback_step: this.agent(agent)?.error ? 3 : 0,
      fallback_to: null,
      fallback_instruction: null,
    })
    this.history.record("fallback.failed", {
      agent,
      data: { model: asked.from, substitute: asked.model, why },
    })
    this.inbox.open("alert", {
      agent,
      title:
        `Agent ${agent}: could not go on with ${asked.model} (its model ` +
        `${asked.from} keeps failing)`,
      body:
        (said ? `The plugin of its machine said: ${why}. ` : `${why}. `) +
        `Its turns are retried on ${asked.from} as ever.`,
    })
  }

  /*
   * The plugin's answers to what was asked: taken at each tick. An
   * instruction that is gone (its machine's record went, or nobody
   * fetched it in time) is an answer too: none.
   */
  settle() {
    for (const r of this.db
      .query(
        "SELECT id, fallback_instruction FROM agents " +
          "WHERE fallback_instruction IS NOT NULL",
      )
      .all() as { id: string; fallback_instruction: string }[]) {
      const state = this.instruction(r.fallback_instruction)
      if (!state) this.answered(r.id, null, "lost")
      else if (state.acked)
        this.answered(
          r.id,
          state.ok ? ((state.result as any) ?? null) : null,
          state.ok ? undefined : (state.error ?? "failed"),
        )
    }
  }

  private answered(agent: string, answer: any, failed?: string) {
    const row = this.agent(agent)
    if (!row) return
    let asked: Asked | null = null
    try {
      asked = JSON.parse(row.fallback_to)
    } catch {}
    if (!asked) {
      this.set(agent, {
        fallback_step: 0,
        fallback_instruction: null,
        fallback_to: null,
      })
      return
    }
    const text = (v: unknown, max: number) =>
      typeof v === "string" && v && v.length <= max ? v : null
    const model =
      !failed && answer?.changed === true ? text(answer.model, 200) : null
    const effort = model ? text(answer.effort, 100) : null
    const why =
      failed === "lost"
        ? "the plugin of its machine did not answer"
        : failed
          ? failed.slice(0, 300)
          : (text(answer?.why, 300) ??
            "the plugin of its machine did not say why")
    if (asked.back) {
      if (!model) {
        // tried again later; the agent stays where it is
        this.set(agent, {
          fallback_step: 0,
          fallback_instruction: null,
          fallback_to: null,
          home_at: this.now() + HOME_AGAIN_MS,
        })
        this.history.record("fallback.failed", {
          agent,
          data: { model: asked.from, home: asked.model, back: true, why },
        })
        // a turn that failed meanwhile: the usual retries, where it is
        if (row.error)
          try {
            this.onRefused(agent)
          } catch {}
        return
      }
      this.set(agent, {
        fallback_step: 0,
        fallback_instruction: null,
        fallback_to: null,
        home_model: null,
        home_effort: null,
        away_since: null,
        home_at: null,
        home_trial: 1,
        model_failures: 0,
        // in the error state (its substitute failed too, or a turn failed
        // while this was out): the failed turn is retried now, at home.
        // The steps of a recovery there were the other model's: at home
        // they may run anew.
        ...(row.error
          ? {
              retry_at: this.now(),
              filter_step: 0,
              filter_compacting: 0,
              model_step: 0,
            }
          : {}),
      })
      this.probes.delete(agent)
      this.onModelSet(agent, model, effort, { by: "fallback", back: true })
      try {
        this.onHome(agent, asked.from)
      } catch {}
      return
    }
    if (!model) {
      this.refused(agent, asked, why, !failed)
      try {
        this.onRefused(agent)
      } catch {}
      return
    }
    // (one that tries a model from a substitute has its own wait to go
    // home: the review before 1.6.12, laps without end in a ring of three)
    const trying = this.probes.delete(agent)
    if (asked.probe && row.error && (!row.home_model || trying))
      this.probes.set(agent, false)
    // the first home is kept along a chain
    const home = row.home_model ?? asked.from
    this.set(agent, {
      fallback_step: 0,
      fallback_instruction: null,
      fallback_to: null,
      home_model: home,
      home_effort: row.home_model
        ? row.home_effort
        : asked.was !== undefined
          ? asked.was
          : (row.effort ?? null),
      away_since: row.away_since ?? this.now(),
      home_at: null,
      // it went home, and failed there: its wait doubles
      home_tries: (row.home_tries ?? 0) + (row.home_trial ? 1 : 0),
      home_trial: 0,
      model_failures: 0,
      // the failed turn is retried now, on the substitute
      ...(row.error ? { retry_at: this.now() } : {}),
    })
    this.onModelSet(agent, model, effort, {
      by: "fallback",
      home,
      error: asked.error,
    })
    const left = this.get(asked.from)
    const machine = this.machine(agent)
    // the error it went down with: on this machine, or by the owner's
    // mark (which keeps the error of a mark of Autocode's that it took)
    const downError = this.mark(asked.from, machine)?.error ?? left?.down_error
    const n = asked.count ?? 1
    const reason = asked.down
      ? downError
        ? `${asked.from} is down (${downError})`
        : `${asked.from} is marked down`
      : n > 1
        ? `your turns failed ${n} times in a row on ${asked.from} ` +
          `(${asked.error})`
        : `your turn failed on ${asked.from} (${asked.error})`
    /*
     * It left after its own failures: the model is down for the others
     * of its machine (1.6.0: not for those of other machines). Not when
     * a turn of its own worked on it while the plugin was asked (the
     * review before 1.5.0): the model works, the agent has a home that
     * is not down, and goes back at the next tick.
     */
    if (left && machine && !asked.down && row.error)
      this.machineDown(left, machine, {
        agent,
        error: asked.error,
        count: n,
        message: row.error_message,
        // it left only to try one that is marked down
        ...(asked.probe ? { stays: true as const } : {}),
      })
    try {
      this.onTell(
        agent,
        `Autocode changed your model from ${asked.from} to ${model}` +
          `${effortWords(effort)}: ${reason}. You go back to ${home} once ` +
          "it is up again. Continue where you left off, on the new model.",
      )
    } catch {}
  }

  /*
   * A turn of an agent worked (`row`: the agent's, before): its count
   * starts again; one that was home on trial has arrived; and a model that
   * Autocode marked down on the agent's machine is up there.
   */
  worked(agent: string, row: any) {
    this.probes.delete(agent)
    const fields: Record<string, unknown> = {}
    if (row.model_failures) fields.model_failures = 0
    if (row.fallback_step === 3 || row.fallback_step === 1) {
      fields.fallback_step = 0
      fields.fallback_to = null
    }
    if (!row.home_model && (row.home_trial || row.home_tries)) {
      fields.home_trial = 0
      fields.home_tries = 0
    }
    if (Object.keys(fields).length) this.set(agent, fields)
    if (!row.model) return
    const mark = this.mark(row.model, this.machine(agent))
    if (mark) this.machineUp(mark, { agent })
  }

  // A turn of an agent failed, for whatever reason (1.6.12).
  turnFailed(agent: string) {
    if (this.probes.has(agent)) this.probes.set(agent, true)
  }

  // An agent's failed turns in a row on its model, counted here.
  count(agent: string, row: any): number {
    const n = (row.model_failures ?? 0) + 1
    this.set(agent, { model_failures: n })
    return n
  }

  /*
   * The agent's model became another in OpenCode itself (a step, or a
   * turn's start, said another model than the one known): the owner picked
   * it there, so it is the agent's own. The remembered home goes, and the
   * count of failed turns starts again. Not while the plugin is asked to
   * set a model for the fallback: that change is its own, on its way.
   * (The review before 1.5.0: the agent was set back to its old home, and
   * the failures on the old model counted against the new one.)
   */
  changedOutside(agent: string) {
    const row = this.agent(agent)
    if (!row) return
    if (row.fallback_step === 2 || row.fallback_step === 4) return
    if (
      !row.home_model &&
      !row.model_failures &&
      !row.fallback_step &&
      !row.home_tries &&
      !row.home_trial
    )
      return
    this.set(agent, {
      fallback_step: 0,
      fallback_to: null,
      home_model: null,
      home_effort: null,
      away_since: null,
      home_at: null,
      home_tries: 0,
      home_trial: 0,
      model_failures: 0,
    })
  }

  /*
   * The owner retries an agent himself: a move that could not be made is
   * asked again at its next failure (he may have mended its cause: added
   * the model to that machine's OpenCode, updated its plugin).
   */
  again(agent: string) {
    const row = this.agent(agent)
    if (row?.fallback_step === 3)
      this.set(agent, { fallback_step: 0, fallback_to: null })
  }

  /*
   * The owner set an agent's model himself: that is its home now. What
   * was asked of the plugin for it and is not answered is taken back.
   */
  ownerSet(agent: string) {
    const row = this.agent(agent)
    if (!row) return
    if (row.fallback_instruction)
      try {
        this.drop(row.fallback_instruction)
      } catch {}
    this.set(agent, {
      fallback_step: 0,
      fallback_instruction: null,
      fallback_to: null,
      home_model: null,
      home_effort: null,
      away_since: null,
      home_at: null,
      home_tries: 0,
      home_trial: 0,
      model_failures: 0,
    })
  }

  /*
   * The return, at each tick: an agent that is away and between turns (its
   * session rests, it is not paused, not in the error state, its machine
   * is connected) is set back to its home: at once when its home is not
   * down; else, when Autocode marked it down on the agent's machine, once
   * agent.fallback_return has passed since it left, doubled for each time
   * it went home and failed there. A home that the owner marked down is
   * not tried by itself. An agent in the error state on its substitute (that
   * failed too, and has no substitute of its own that helped) goes home
   * as soon as its home is not down, and its failed turn is retried there
   * (the review before 1.5.0: it stayed on a model that failed while its
   * own worked again). In a ring (1.6.12) it tries a home that Autocode
   * marked down too, after the same wait: its substitute's own substitute
   * is its home. At once when it left that home only to try a model that
   * is marked down, and a turn failed there, for whatever reason (the
   * review before 1.6.12: a bad request there held it on that model).
   */
  tick() {
    const now = this.now()
    // a machine that is gone (the server knows no folder of it any more)
    // loses its marks: no turn there could take them away
    for (const mark of this.db
      .query(
        "SELECT d.* FROM fallback_down d WHERE NOT EXISTS " +
          "(SELECT 1 FROM hosts h WHERE h.machine = d.machine)",
      )
      .all() as Mark[])
      this.machineUp(mark, "gone")
    // and so does a mark that concerns no agent of its machine
    for (const mark of this.db
      .query("SELECT * FROM fallback_down")
      .all() as Mark[])
      if (!this.concerns(mark)) this.machineUp(mark, "unused")
    for (const row of this.db
      .query(
        `SELECT a.*, s.host_id, s.busy, s.deleted_at, h.online, h.machine
         FROM agents a JOIN sessions s ON s.id = a.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE a.home_model IS NOT NULL
         AND COALESCE(a.paused, '') = '' AND a.fallback_step = 0
         AND a.lost_instruction IS NULL`,
      )
      .all() as any[]) {
      // (1.5.2: not while the plugin is asked to set an effort back for
      // it: one question about a session's model at a time)
      if (row.busy || row.deleted_at || !row.online) continue
      if (row.home_at != null && now < row.home_at) continue
      /*
       * Another recovery of its failed turn is under way: its compaction
       * runs, or its next step is due. Not one that stopped (the review
       * before 1.6.0: an agent whose context was too long for its
       * substitute stayed there for good; home is where it is mended).
       */
      const tried = !!row.error && this.probes.get(row.id) === true
      if (
        row.error &&
        ((tried ? row.model_instruction : row.model_step) ||
          row.filter_compacting ||
          (row.filter_step && row.retry_at != null))
      )
        continue
      if (!this.capable(row.id)) continue
      const home = this.get(row.home_model)
      const byHand = home?.down_since != null
      if (byHand || (home && this.mark(home.model, row.machine))) {
        // in the error state it stays where it is: its home is not known
        // to be any better (but the ring's next one is worth a try)
        if (row.error && !tried && !this.leadsHome(row)) continue
        // the owner's mark stays until he takes it away
        if (byHand) continue
        const wait = this.returnWait(row.id, row.home_tries ?? 0)
        if (wait === null) continue
        if (!tried && now < (row.away_since ?? now) + wait) continue
      }
      const asked: Asked = {
        model: row.home_model,
        effort: row.home_effort ?? null,
        from: row.model,
        back: true,
      }
      const id = this.enqueue(
        row.host_id,
        "model",
        {
          session: row.session_id,
          model: asked.model,
          effort: asked.effort,
          nearest: true,
          fallback: true,
        },
        FALLBACK_WAIT_MS,
      )
      this.set(row.id, {
        fallback_step: 4,
        fallback_instruction: id,
        fallback_to: JSON.stringify(asked),
      })
    }
  }

  /*
   * Whether an agent that is away in the error state may try its home,
   * though it is marked down (1.6.12): in a ring, when the model it is on
   * failed too, by its provider's doing, and its retries have not run out
   * (the review before 1.6.12: Autocode had said that it stopped). Also a
   * home outside the ring: a ring has no last model to stay on.
   */
  private leadsHome(row: any): boolean {
    if (!((row.model_failures ?? 0) > 0) || this.spent(row)) return false
    if (!retryable(row.error) || row.error === NO_ROUTE) return false
    const after = this.after(row.model)
    return after.has(row.home_model) || after.has(row.model)
  }

  // What an agent's views say of it while it is away from its home.
  view(row: any): Record<string, unknown> {
    if (!row?.home_model) return {}
    return {
      home_model: row.home_model,
      home_effort: row.home_effort ?? null,
      ...(row.away_since == null ? {} : { away_since: iso(row.away_since) }),
    }
  }
}
