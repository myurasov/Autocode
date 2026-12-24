/*
 * Calls that failed after they had begun to answer, and started again (spec,
 * Costs That No Cap Sees; 1.6.10; the owner, 2026-12-24: "yes" to telling
 * them and the agent whose run it is, at three in a row). The provider may
 * charge for each, and OpenCode does not record what they cost, so no cap
 * acts: the owner is told, and ends the run or not. The plugin counts them
 * (failing.ts there) and reports `call.failing`.
 */
import type { Database } from "bun:sqlite"
import { errorText, formatDuration } from "@autocode/shared"
import type { History } from "./history.ts"
import type { Inbox } from "./messages.ts"

const MAX_CALLS = 10_000
const MAX_MODEL = 200
// An agent is told of a job's failing calls on a model at most so often:
// each notice can cost it a turn (the review).
const NOTICE_EVERY = 3_600_000

export interface FailingDeps {
  db: Database
  history: History
  inbox: Inbox
  now: () => number
  day: () => string
  // the run, or the agent, that a session is
  runOf: (session: string) => string | null | undefined
  agentOf: (session: string) => string | null | undefined
  // whom a run counts for: an agent, or job:<name>
  billTo: (run: string) => string | null
  // a notice of Autocode's to an agent
  notice: (agent: string, subject: string, text: string) => void
}

interface Run {
  id: string
  job: string
  started_by: string
  how: string | null
  state: string
}

// What the plugin reported, as far as it is sane.
interface Report {
  agent: string
  run: Run | null
  sub: boolean
  model: string
  calls: number
  ms: number
  error: string
}

export class FailingCalls {
  // when an agent was last told of a job's failing calls on a model
  private readonly noticed = new Map<string, number>()

  constructor(private readonly d: FailingDeps) {}

  report(event: any) {
    const session = String(event.session)
    const runId = this.d.runOf(session)
    const run = runId
      ? (this.d.db
          .query(
            "SELECT id, job, started_by, how, state FROM runs WHERE id = ?",
          )
          .get(runId) as Run | null)
      : null
    const agent = run?.id ?? this.d.agentOf(session)
    const calls = event.calls
    if (!agent || !Number.isInteger(calls) || calls < 1 || calls > MAX_CALLS)
      return
    const step =
      typeof event.step === "string" ? event.step.slice(0, 200) : undefined
    // its batch was sent again, after a reply that was lost
    if (step && this.known(agent, step)) return
    const ms = Number.isFinite(event.ms) && event.ms > 0 ? event.ms : 0
    const model =
      typeof event.model === "string" && event.model.length <= MAX_MODEL
        ? event.model.trim()
        : ""
    const type = errorText(event.error)
    const message = errorText(event.error_message)
    const sub = event.sub !== undefined && event.sub !== null
    this.d.history.record("call.failing", {
      agent,
      session,
      data: {
        calls,
        ms,
        ...(model ? { model } : {}),
        ...(type ? { error: type } : {}),
        ...(message ? { message } : {}),
        ...(sub ? { sub: String(event.sub).slice(0, 200) } : {}),
        ...(step ? { step } : {}),
      },
    })
    const error = message ?? type ?? ""
    const what: Report = { agent, run, sub, model, calls, ms, error }
    this.tellOwner(what)
    // (a run that is over cannot be cancelled: its last turn is stopped)
    if (run && atWork(run)) this.tellAgent(run, what)
  }

  private known(agent: string, step: string): boolean {
    return !!this.d.db
      .query(
        "SELECT 1 FROM history WHERE agent = ? AND kind = 'call.failing' " +
          "AND json_extract(data, '$.step') = ? LIMIT 1",
      )
      .get(agent, step)
  }

  /*
   * Once a day for a job (or an agent) and a model, in place of the alert
   * before: an open one names a run that is over by then (the review).
   */
  private tellOwner(r: Report) {
    const { agent, run, sub, model } = r
    const who = run ? `job:${run.job}` : agent
    const day = this.d.day()
    const last = this.d.db
      .query("SELECT day, alert FROM failing_told WHERE who = ? AND model = ?")
      .get(who, model) as { day: string; alert: string } | null
    if (last?.day === day) return
    if (last) this.d.inbox.closeAlert(last.alert, "it was told of again")
    const where = run ? `the run ${run.id}` : agent
    const alert = this.d.inbox.open("alert", {
      ...(run ? {} : { agent }),
      title:
        `${run ? `Job ${run.job}` : agent}: its calls ` +
        `${model ? `to ${this.label(model)} ` : ""}fail and start again`,
      body:
        `In ${sub ? "a Subagent of " : run ? "" : "a turn of "}${where}, ` +
        `${failed(r)} OpenCode starts such a call again, from the prompt. ` +
        "The provider may charge for each, OpenCode does not record what " +
        "they cost, and no cap sees it. " +
        (!run
          ? "To stop it, interrupt the turn in OpenCode. "
          : atWork(run)
            ? `To end the run: \`autocode job cancel ${run.id}\`. `
            : "The run is over, and its last turn still works: to stop it, " +
              "interrupt it in OpenCode. ") +
        `You are told once a day for this ${run ? "job" : "agent"} and ` +
        "model; History has every case (call.failing).",
    })
    this.d.db
      .query(
        `INSERT INTO failing_told (who, model, day, alert) VALUES (?, ?, ?, ?)
         ON CONFLICT (who, model) DO UPDATE SET
           day = excluded.day, alert = excluded.alert`,
      )
      .run(who, model, day, alert)
  }

  /*
   * The agent whose run it is can end it: the one that started it, a run
   * too (it waits for the result), else the one that it counts for. At most
   * once an hour for a job and a model. (started_by is an agent only when
   * an agent started it: else it says "schedule", say.)
   */
  private tellAgent(run: Run, r: Report) {
    const by = (run.how ?? "agent") === "agent" ? run.started_by : null
    const whose = [by, this.d.billTo(run.id)].find(
      (id) =>
        !!id && !!this.d.db.query("SELECT 1 FROM agents WHERE id = ?").get(id),
    )
    if (!whose) return
    const now = this.d.now()
    for (const [key, at] of this.noticed)
      if (now - at >= NOTICE_EVERY || at > now) this.noticed.delete(key)
    const key = JSON.stringify([whose, run.job, r.model])
    if (this.noticed.has(key)) return
    this.noticed.set(key, now)
    this.d.notice(
      whose,
      `the calls of run ${run.id} fail and start again`,
      `${failed(r, r.model).replace(/^a /, "A ")} OpenCode goes on trying. ` +
        "The provider may charge for each, and no cap sees it. To end the " +
        `run: autocode_me action=cancel id=${run.id} text="why". You are ` +
        "told at most once an hour for a job and model.",
    )
  }

  // The model as people know it, with its ID.
  private label(model: string): string {
    const name = (
      this.d.db
        .query("SELECT name FROM model_names WHERE model = ?")
        .get(model) as { name: string } | null
    )?.name
    return name ? `${name} (${model})` : model
  }
}

const atWork = (run: Run) => run.state === "starting" || run.state === "running"

// What failed, in one or two sentences.
function failed({ calls, ms, error }: Report, to?: string): string {
  const one = calls === 1
  return (
    `${one ? "a call" : `${calls} calls in a row`}${to ? ` to ${to}` : ""} ` +
    `failed after ${one ? "it" : "they"} had begun to answer` +
    (ms
      ? `; ${one ? "it" : "they"} ran ${formatDuration(rounded(ms))}` +
        (one ? "" : " in all")
      : "") +
    "." +
    (error ? ` The last error: ${sentence(error)}` : "")
  )
}

// To whole seconds under a minute, to whole minutes over it.
function rounded(ms: number): number {
  const unit = ms < 60_000 ? 1000 : 60_000
  return Math.max(Math.round(ms / unit), 1) * unit
}

const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)
