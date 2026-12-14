/*
 * The effort's way back (1.5.2; the owner, 2026-12-13: "i got a message
 * saying Agent ...: its effort max is no longer offered for ...; it now
 * runs with the model's default effort", "but im pretty sure max is still
 * offrered for that endpoint"; and his "yes" to: Autocode remembers the
 * effort the agent had, sets it back between turns once the model offers
 * it again, and closes the alert).
 *
 * What he saw: a change of a provider's entry in OpenCode's config on one
 * machine left its models listed with no effort for six minutes. Turns of
 * sessions with an effort could not start; the look (retries.ts, 1.4.0)
 * set the model's default; a second change of the config brought the
 * efforts back. The agents stayed on the default, and the alert stayed.
 *
 * Here: what is remembered of a lost effort on the agent's row, the
 * question to the plugin of its machine between turns, and its answers.
 * The retries call in when the look changed an effort (retries.ts); the
 * delivery ticks, takes the answers, and starts no turn while a question
 * is out (delivery.ts).
 */
import type { Database } from "bun:sqlite"
import { parseDuration, resolveSettings } from "@autocode/shared"
import type { History } from "./history.ts"
import type { Inbox } from "./messages.ts"
import type { SettingsStore } from "./settings-store.ts"

// The longest between two tries.
const WAIT_MAX = 8 * 3600_000
// How long the plugin has for the question: it takes seconds, and
// nothing starts a turn of the agent while it is out.
export const EFFORT_WAIT_MS = 2 * 60_000
// OpenCode's word for a model that was set without an effort.
const NO_EFFORT = "default"

// An effort as it is compared: none for nothing, "" and OpenCode's word.
const level = (effort: unknown): string | null =>
  typeof effort === "string" && effort && effort !== NO_EFFORT ? effort : null

// Whether a plugin's version is 1.5.2 or later: it knows `restore`.
function knows(version: string | null | undefined): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? "")
  if (!m) return false
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (major !== 1) return major > 1
  if (minor !== 5) return minor > 5
  return patch >= 2
}

const iso = (ms: number) => new Date(ms).toISOString()

const FORGOTTEN = {
  lost_model: null,
  lost_effort: null,
  lost_now: null,
  lost_at: null,
  lost_tried: null,
  lost_tries: 0,
  lost_instruction: null,
}

export class EffortBack {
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

  private agent(id: string): any {
    return this.db.query("SELECT * FROM agents WHERE id = ?").get(id)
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

  /*
   * The look changed an agent's effort (`was`: the one it had; `effort`:
   * the one it has now, none for the model's default): remembered, to be
   * set back. Returns the effort that is to be set back, or null when
   * none is. A second loss on the same model keeps the first effort and
   * its time: that is the one the agent is to have again. A loss on a
   * substitute, while one is remembered for the agent's own model, is
   * not kept in its place (the review before 1.5.2: home again, the
   * first one was forgotten and its alert closed).
   */
  lost(
    agent: string,
    model: string,
    was: string | null,
    effort: string | null,
  ): string | null {
    const row = this.agent(agent)
    if (!row) return null
    if (
      row.lost_effort &&
      row.lost_model !== model &&
      row.home_model === row.lost_model
    )
      return null
    const again = !!row.lost_effort && row.lost_model === model
    const wanted = again ? row.lost_effort : level(was)
    // it had none to set back, or it has it (nothing was lost)
    if (!wanted || wanted === level(effort)) return null
    this.set(agent, {
      lost_model: model,
      lost_effort: wanted,
      lost_now: level(effort),
      lost_at: again ? row.lost_at : this.now(),
      lost_tried: this.now(),
      lost_tries: 0,
    })
    return wanted
  }

  /*
   * The fallback set the agent's own model again (`effort`: as the plugin
   * said it; the nearest one where the model no longer offers the one
   * the agent left with). That is the effort the way back goes on from:
   * Autocode set it, nobody chose it (the review before 1.5.2: it was
   * taken for somebody's choice, and the alert closed).
   */
  home(agent: string, model: string, effort: string | null) {
    const row = this.agent(agent)
    if (!row?.lost_effort || row.lost_model !== model) return
    if (level(effort) === row.lost_effort) {
      this.forget(row, "the effort is offered again")
      return
    }
    this.set(agent, { lost_now: level(effort) })
  }

  // What was remembered goes; with `why`, the alerts that told of it
  // close: they no longer say how the agent runs.
  private forget(row: any, why?: string) {
    if (row.lost_instruction)
      try {
        this.drop(row.lost_instruction)
      } catch {}
    if (row.lost_effort || row.lost_instruction) this.set(row.id, FORGOTTEN)
    if (why)
      try {
        this.inbox.closeEffortAlerts(row.id, why)
      } catch {}
  }

  // The owner set the agent's model or effort himself: his choice stands,
  // and what the alert said of its effort is over.
  ownerSet(agent: string) {
    const row = this.agent(agent)
    if (row) this.forget(row, "the owner set its model or effort")
  }

  // Whether the plugin is asked for an agent's row and has not answered:
  // nothing starts a turn meanwhile.
  out(row: any): boolean {
    return !!row?.lost_instruction
  }

  /*
   * At each tick: an agent with a lost effort that is between turns (its
   * session rests, it is not paused, not in the error state, its machine
   * is connected, no other question about its model is out) has the
   * plugin asked to set the effort back, agent.effort_return after the
   * loss, then after twice the wait each time, at most 8 hours apart.
   * One whose model or effort is no longer what the look left is no
   * longer tried: somebody set it since. Not while the fallback has it on
   * a substitute, away from the model it lost the effort on: it waits.
   */
  tick() {
    const now = this.now()
    for (const row of this.db
      .query(
        `SELECT a.*, s.host_id, s.busy, s.deleted_at, h.online,
                h.plugin_version
         FROM agents a JOIN sessions s ON s.id = a.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE a.lost_effort IS NOT NULL AND a.lost_instruction IS NULL`,
      )
      .all() as any[]) {
      // the fallback's question is out: the agent's model is on its way
      if (row.fallback_step === 2 || row.fallback_step === 4) continue
      const same =
        row.model === row.lost_model && level(row.effort) === row.lost_now
      if (!same) {
        if (row.home_model === row.lost_model) continue
        this.forget(row, "its model or effort was set since")
        continue
      }
      if (row.busy || row.deleted_at || !row.online) continue
      if (row.error || (row.paused ?? "") !== "") continue
      if (row.model_instruction) continue
      if (!knows(row.plugin_version)) continue
      let wait = 0
      try {
        wait = parseDuration(
          String(
            resolveSettings(this.settings.layers(), row.id).values[
              "agent.effort_return"
            ],
          ),
        )
      } catch {}
      if (!wait) continue
      wait = Math.min(WAIT_MAX, wait * 2 ** Math.min(row.lost_tries ?? 0, 20))
      if (now < (row.lost_tried ?? row.lost_at ?? now) + wait) continue
      const id = this.enqueue(
        row.host_id,
        "model",
        {
          session: row.session_id,
          model: row.lost_model,
          effort: row.lost_effort,
          from: row.lost_now ?? null,
          restore: true,
        },
        EFFORT_WAIT_MS,
      )
      this.set(row.id, { lost_instruction: id })
    }
  }

  /*
   * The plugin's answers, taken at each tick. An instruction that is gone
   * (nobody fetched or answered it in time, or its machine's record went)
   * is one too.
   */
  settle() {
    for (const r of this.db
      .query(
        "SELECT id, lost_instruction FROM agents " +
          "WHERE lost_instruction IS NOT NULL",
      )
      .all() as { id: string; lost_instruction: string }[]) {
      const state = this.instruction(r.lost_instruction)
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
    this.set(agent, { lost_instruction: null })
    if (!row.lost_effort) return
    const text = (v: unknown, max: number) =>
      typeof v === "string" && v && v.length <= max ? v : null
    const model =
      !failed && answer?.changed === true ? text(answer.model, 200) : null
    const effort = model ? text(answer.effort, 100) : null
    // set, as OpenCode says the session now: the model and the effort
    // that were asked for, nothing else (the review before 1.5.2)
    if (
      model &&
      effort &&
      model === row.lost_model &&
      effort === row.lost_effort
    ) {
      this.set(agent, FORGOTTEN)
      this.onModelSet(agent, model, effort, { by: "recovery", back: true })
      try {
        this.inbox.closeEffortAlerts(agent, "the effort is offered again")
      } catch {}
      return
    }
    // the owner picked another model or effort in OpenCode itself
    if (!failed && answer?.other === true) {
      this.forget(
        { ...row, lost_instruction: null },
        "its session runs with another model or effort now",
      )
      return
    }
    const why =
      failed === "lost"
        ? "lost"
        : failed
          ? failed.slice(0, 300)
          : answer?.changed === true
            ? "the plugin's answer was not the model and effort asked for"
            : (text(answer?.why, 300) ??
              "the plugin of its machine did not say why")
    this.history.record("recovery.failed", {
      agent,
      data: { back: true, effort: row.lost_effort, why },
    })
    // a question that got no answer counts too (the review before 1.5.2:
    // one that the plugin fetched and never answered came again and
    // again, with no turn of the agent starting meanwhile)
    this.set(agent, {
      lost_tried: this.now(),
      lost_tries: (row.lost_tries ?? 0) + 1,
    })
  }

  // What an agent's views say of it while a lost effort is remembered.
  static view(row: any): Record<string, unknown> {
    if (!row?.lost_effort) return {}
    return {
      lost_effort: row.lost_effort,
      ...(row.lost_at == null ? {} : { lost_since: iso(row.lost_at) }),
    }
  }
}
