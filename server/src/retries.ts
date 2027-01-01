/*
 * The error state and retries (spec, Retries and Resume; tier 0b3): a
 * registered agent whose turn failed is in the error state until a turn of its
 * session succeeds. Autocode retries with a prompt every agent.retry_interval,
 * at most agent.retry_attempts times (0: no limit), and tells the owner when it
 * stops; failures that would fail the same way again are not retried. The owner
 * can ask for a retry at once. Phase 2 (the owner, 2026-11-09): a reply the
 * content filter blocked is retried once, then the session is compacted and
 * retried (agent.filter_recovery), then the owner is told. 1.5.1 (the owner,
 * 2026-12-13: an agent "seems to error out with 403 and no recovery
 * attempts"): a refused request is retried too, and the owner is told at once.
 * 1.5.4 (the owner, 2026-12-18: "lets do retries and if the error persist,
 * switch to another model"): so is a failure OpenCode cannot name, with
 * waits that double.
 */
import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  ERROR_TEXT_MAX,
  errorText,
  localTime,
  parseDuration,
  resolveSettings,
} from "@autocode/shared"
import { budgetUsedUp } from "./budget.ts"
import { RESUME_WAIT_MS } from "./costs.ts"
import type { History } from "./history.ts"
import type { Inbox } from "./messages.ts"
import { contextTooLong } from "./overflow.ts"
import { namedWait, pause, RATE_LIMIT } from "./rate-limit.ts"
import type { SettingsStore } from "./settings-store.ts"

// A request that is wrong, in OpenCode's words. Some that it calls so are
// told apart by their text: a context that is too long (overflow.ts), a
// budget that is used up (budget.ts).
const BAD_REQUEST = "provider.invalid-request"

/*
 * OpenCode's error types that fail again the same way: not retried. Not
 * provider.auth since 1.5.1: OpenCode gives that type to every HTTP 401
 * and 403, a key that is wrong and a refusal that passes alike (seen: a
 * gateway's own "403 Forbidden" page the day after its outage). Not
 * provider.unknown since 1.5.4: OpenCode gives that type to what it cannot
 * name, mostly the program that runs a model exiting or stalling, which
 * passes (seen: an agent stood in the error state for 54 hours after one).
 */
export const NOT_RETRIED = new Set([
  BAD_REQUEST,
  "provider.content-filter",
  "provider.unsupported-operation",
])

export const retryable = (type: string) => !NOT_RETRIED.has(type)

// The content filter's block: recovered from by Phase 2's steps.
export const FILTER = "provider.content-filter"

// A refused request (HTTP 401 or 403): retried, and the owner is told.
export const REFUSED = "provider.auth"

// A failure OpenCode cannot name: retried with waits that double, and the
// owner is told (1.5.4).
export const UNKNOWN = "provider.unknown"

// The longest wait between two of its retries (a longer
// agent.retry_interval is the wait itself).
const UNKNOWN_WAIT_MAX = 60 * 60_000

// OpenCode's type for a quota that is used up. Autocode gives it to a bad
// request whose text says so (1.6.12, budget.ts): retried with waits that
// double as well, and the owner is told.
export const QUOTA = "provider.quota"

// So long after a rate limit's retry was due the next one is not in a row
// with it (1.10.0).
const LIMIT_GAP = 5 * 60_000

/*
 * A turn that could not start because OpenCode has no way to run the
 * session's model as it is set (1.4.0): seen when a model lost the
 * session's effort ("Variant unavailable for claude-agent/fable: xhigh").
 * Recovered from by a look at what the model offers now.
 */
export const NO_ROUTE = "provider.no-route"

// What the plugin answered to that look.
export interface ModelAnswer {
  changed?: unknown
  model?: unknown
  effort?: unknown
  was_effort?: unknown
  why?: unknown
}

/*
 * A change as the plugin answered it, when it is one: a model and efforts
 * within the lengths a step's may have (costs.ts); else nothing of the
 * answer is taken.
 */
function modelSaid(
  answer: ModelAnswer | null,
): { model: string; effort: string | null; was: string | null } | null {
  if (answer?.changed !== true) return null
  const text = (value: unknown, max: number): string | null | undefined =>
    value == null || value === ""
      ? null
      : typeof value === "string" && value.length <= max
        ? value
        : undefined
  const model = text(answer.model, 200)
  const effort = text(answer.effort, 100)
  const was = text(answer.was_effort, 100)
  if (!model || effort === undefined || was === undefined) return null
  return { model, effort, was }
}

export interface ErrorView {
  // OpenCode's error type, or "failed" when it gave none
  type: string
  since: string
  at: string
  retries: number
  next_retry: string | null
  retryable: boolean
  // a blocked reply's next step: retry, compact (then a retry), or null
  recovery: "retry" | "compact" | null
  // what OpenCode said of the last failed turn (1.6.0): the owner's views
  // only; absent when the plugin sent none
  message?: string
  // that text says the session's context was too long for its model
  // (1.6.0): `recovery` is then its compaction, or the retry after it
  overflow?: true
}

const iso = (ms: number) => new Date(ms).toISOString()

/*
 * Whether an agent row's error is recovered from by steps of its own: a
 * blocked reply, or a context that is too long for its model (1.6.0).
 */
const recovers = (row: any): boolean =>
  !!row && (row.error === FILTER || !!row.overflow)

// What is left to do when a compaction did not mend a context too long.
const larger = (agent: string) =>
  "Give the agent a model with a larger window (click its model on the " +
  `Agents tab, or \`autocode model ${agent} MODEL\`) or a new session, ` +
  `then retry from the Agents page or with \`autocode retry ${agent}\`.`

/*
 * A blocked reply's next step for an agent row (null: none comes). Its
 * filter_step is the step reached: 1 the retry planned or sent, 2 the
 * compaction planned, 3 the compaction done and its retry planned or sent,
 * 4 stopped (the compaction failed); filter_compacting: the compaction runs
 * (its retry follows).
 */
function recoveryOf(row: any): "retry" | "compact" | null {
  if (!recovers(row)) return null
  if (row.filter_compacting) return "retry"
  if (row.retry_at == null) return null
  if (row.filter_step === 2) return "compact"
  return row.filter_step === 1 || row.filter_step === 3 ? "retry" : null
}

/*
 * An agent row's error state, for its views; undefined when there is none.
 * `text`: with what OpenCode said (the owner's views; an agent's own have
 * the type alone: an agent gets no provider's text of its own turns. What
 * the starter of a failed run reads is another thing: Jobs.fail, 1.8.1).
 */
export function errorView(row: any, text = true): ErrorView | undefined {
  if (!row?.error) return undefined
  const recovery = recoveryOf(row)
  return {
    type: row.error,
    since: iso(row.error_since),
    at: iso(row.error_at),
    retries: row.retries ?? 0,
    next_retry: row.retry_at == null ? null : iso(row.retry_at),
    retryable: retryable(row.error) || recovery !== null,
    recovery,
    ...(text && row.error_message ? { message: row.error_message } : {}),
    ...(row.overflow ? { overflow: true as const } : {}),
  }
}

/*
 * How an alert's body gives a failed turn's text (1.6.0): a code block of
 * its own, since the body is shown as markdown and a provider's text must
 * not become a link or a picture on the owner's page. Nothing when the
 * plugin sent none.
 */
export const said = (message: unknown): string =>
  typeof message === "string" && message
    ? `OpenCode said:\n\n    ${message}\n\n`
    : ""

/*
 * What a run keeps of a failure whose compaction failed too (1.8.1, the
 * review): the failed turn's text, then the compaction's word. The agent's
 * alert, which had it, does not come for a run. The turn's text gives way
 * when both do not fit.
 */
function withCompaction(text: string | null | undefined, why: string) {
  const word = errorText(why) ?? "it failed"
  const said = word.length > 200 ? `${word.slice(0, 199)}…` : word
  const tail = `The compaction said: ${said}`
  if (!text) return tail
  const room = ERROR_TEXT_MAX - tail.length - 2
  const head = text.length > room ? `${text.slice(0, room - 1)}…` : text
  return `${head}${/[.!?:…]$/.test(head) ? "" : "."} ${tail}`
}

// What a retry prompt says, for Delivery.
export interface RetryNote {
  n: number
  of: number
  // the header's part, like "retry 3" or "retry 3 of 5"
  header: string
  // the prompt's first part
  text: string
  // a resume prompt that is typed also behind a running turn (1.6.13)
  behind?: boolean
  // a note about a run's cost: what the run had been told before (1.6.13)
  before?: unknown
}

export class Retries {
  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly settings: SettingsStore,
    private readonly inbox: Inbox,
    private readonly now: () => number,
  ) {}

  // An agent whose failed turns are not retried (or no longer): a run of a
  // job fails then (tier 0f).
  // (`message`, 1.8.1: what OpenCode said of the failure, for the run)
  onGivenUp: (agent: string, reason: string, message?: string | null) => void =
    () => {}

  /*
   * The model fallback (1.5.0, fallback.ts). `onProviderFailed`: a turn
   * failed by its provider's doing; true when the fallback takes it from
   * here (the agent goes on with its model's substitute). `onWorked`: a
   * turn worked (`row`: the agent's, before).
   */
  onProviderFailed: (
    agent: string,
    row: any,
    error: string,
    // 1.10.0: a rate limit that was waited for long enough: the move is due
    // at this failure, its `times`th in a row
    times?: number,
  ) => boolean = () => false
  onWorked: (agent: string, row: any) => void = () => {}
  // 1.10.0: whether an agent waits for a short rate limit of its model (not
  // one that came home to try it, nor on a model the owner marked down)
  waits: (row: any) => boolean = () => true
  // 1.6.12: a turn failed, whatever the reason
  onFailed: (agent: string) => void = () => {}
  // 1.6.12: whether the fallback may still move the agent of this row
  mayMove: (row: any) => boolean = () => false

  /*
   * 1.6.0: a turn was refused because its context is too long for the
   * model (windows.ts learns the model's window from it). `row`: the
   * agent's, before; `text`: what OpenCode said; `since`: when the error
   * state that this failure is part of began (null: with this failure).
   */
  onOverflow: (
    agent: string,
    row: any,
    text: string | null,
    since: number | null,
  ) => void = () => {}

  // 1.5.2: the look changed an agent's effort from `was` to `effort`
  // (effort-back.ts remembers it, to set it back). Returns the effort
  // that is to be set back, or null when none is.
  onEffortLost: (
    agent: string,
    model: string,
    was: string | null,
    effort: string | null,
  ) => string | null = () => null

  // The recovery set an agent's model and effort (set by the server: the
  // agent's views and History follow, as for the owner's change).
  onModelSet: (
    agent: string,
    model: string,
    effort: string | null,
    more: Record<string, unknown>,
  ) => void = () => {}

  private row(agent: string): any {
    return this.db.query("SELECT * FROM agents WHERE id = ?").get(agent)
  }

  /*
   * The alert that an agent's turns fail and no retry comes. None for one
   * that is not registered any more (1.8.1): a run that this failure ended
   * has its own alert, with what OpenCode said, and nobody can retry its
   * agent. Seen live: two alerts for one failed run, the second with that
   * advice.
   */
  private alert(agent: string, title: string, body: string) {
    if (!this.row(agent)) return
    this.inbox.open("alert", { agent, title, body })
  }

  private values(agent: string) {
    return resolveSettings(this.settings.layers(), agent).values
  }

  private interval(agent: string): number {
    return parseDuration(String(this.values(agent)["agent.retry_interval"]))
  }

  private attempts(agent: string): number {
    return Number(this.values(agent)["agent.retry_attempts"]) || 0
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
   * How long after a failed turn its retry comes: agent.retry_interval.
   * For a failure OpenCode cannot name (1.5.4) the wait doubles with each
   * retry that failed, at most an hour: one that does not pass (a login
   * that is missing) is not asked about every minute without end. So it
   * does for a used-up budget that OpenCode called a bad request (1.6.12):
   * it may stay so until the month's end. A short rate limit has pauses of
   * its own (1.10.0, rate-limit.ts).
   */
  private wait(agent: string, row: any): number {
    const interval = this.interval(agent)
    const limited = this.limited.get(agent)
    if (limited && row.error === RATE_LIMIT)
      return pause(limited.n, interval, limited.named, Math.random())
    const run = this.unnamed.get(agent)
    if (row.error !== UNKNOWN && !run) return interval
    const most = Math.max(interval, UNKNOWN_WAIT_MAX)
    const n = run && run.model === (row.model ?? null) ? run.n : 1
    // 2 ** 30 intervals is past any most; the count has no end
    return Math.min(interval * 2 ** Math.min(n - 1, 30), most)
  }

  /*
   * An agent's failures without a name (or by a used-up budget, 1.6.12)
   * in a row on its model: what their waits double by. Not the retries
   * of the error state (the review before 1.5.4: after half an hour of
   * another failure's retries, one such failure waited a full hour at
   * once). Another failure, a turn
   * that works, the owner's Retry and another model start it over. Kept
   * in memory: after a restart of the server the waits start over too.
   */
  private readonly unnamed = new Map<
    string,
    { model: string | null; n: number }
  >()

  /*
   * An agent's short rate limits in a row on its model (1.10.0): since when,
   * how many, the wait that the last one named, and when its retry was due.
   * One that comes LIMIT_GAP after that or later is a new one: the agent
   * worked meanwhile, or it was paused (the review before 1.10.0). A turn in
   * which the model answered nothing is no work, however long it took: its
   * start counts. Started over, and kept in memory, as the failures above.
   */
  private readonly limited = new Map<
    string,
    {
      model: string | null
      since: number
      n: number
      named: number | null
      due: number
    }
  >()

  // agent.rate_limit_wait for an agent, in ms.
  private limitWait(agent: string): number {
    return parseDuration(String(this.values(agent)["agent.rate_limit_wait"]))
  }

  // One more failed turn: whether it is a short rate limit, which waits,
  // and whether those have lasted as long as an agent waits for them.
  private limitedOne(
    agent: string,
    row: any,
    type: string,
    text: string | null,
  ): "waits" | "lasted" | null {
    const most = this.limitWait(agent)
    const named = type === RATE_LIMIT ? namedWait(text) : null
    const short = type === RATE_LIMIT && most > 0 && (named ?? 0) <= most
    if (!short || !this.waits(row)) {
      this.limited.delete(agent)
      return null
    }
    const now = this.now()
    const model = row?.model ?? null
    const run = this.limited.get(agent)
    const turn = this.db
      .query(
        "SELECT s.turn_started_at AS at, s.turn_steps AS steps FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id WHERE a.id = ?",
      )
      .get(agent) as { at: number | null; steps: number } | null
    const at = turn?.steps === 0 ? (turn.at ?? now) : now
    const same =
      run && run.model === model && at - run.due < LIMIT_GAP ? run : undefined
    const since = same?.since ?? now
    const n = (same?.n ?? 0) + 1
    this.limited.set(agent, { model, since, n, named, due: now })
    // (no retry is left to wait with: agent.retry_attempts)
    const max = this.attempts(agent)
    const spent = max > 0 && (row?.retries ?? 0) >= max
    return spent || now - since >= most ? "lasted" : "waits"
  }

  // An agent is unregistered: what was counted for it in memory goes.
  forget(agent: string) {
    this.again.delete(agent)
    this.unnamed.delete(agent)
    this.limited.delete(agent)
  }

  /*
   * The agents whose recovery's compaction was lost with its OpenCode and
   * goes once more (1.10.0). In memory: a server that starts again may send
   * it a second time.
   */
  private readonly again = new Set<string>()

  // Whether a recovery's compaction is at work, or was when its OpenCode
  // went away: OpenCode may have ended it, or go on with it. A turn of the
  // owner's in that time is his own (the third look).
  private compacts(row: any): boolean {
    if (!recovers(row)) return false
    if (row.filter_compacting) return true
    if (row.filter_step !== 2 || !this.again.has(row.id)) return false
    const turn = this.db
      .query("SELECT turn_kind FROM sessions WHERE id = ?")
      .get(row.session_id) as { turn_kind: string | null } | null
    return turn?.turn_kind === "compaction"
  }

  /*
   * A recovery's compaction was on its way or at work when its OpenCode went
   * away (1.10.0): it goes once more, after the time in which OpenCode may
   * go on with it by itself. True when it was so. (Before, the agent stood
   * in "compacting" for good.) Not a third time: it may be what ends that
   * OpenCode, and each costs a read of the context (the second look).
   */
  compactionCut(agent: string): boolean {
    const row = this.row(agent)
    if (!row?.filter_compacting || !recovers(row)) return false
    if (this.again.has(agent)) {
      this.compactFailed(agent, "its OpenCode went away in it, twice")
      return true
    }
    this.again.add(agent)
    this.set(agent, {
      filter_compacting: 0,
      filter_instruction: null,
      filter_step: 2,
      retry_at: this.now() + RESUME_WAIT_MS,
    })
    return true
  }

  // One more such failure of an agent on the model its row has.
  private unnamedOne(agent: string, row: any) {
    const model = row?.model ?? null
    const run = this.unnamed.get(agent)
    const n = run && run.model === model ? run.n + 1 : 1
    this.unnamed.set(agent, { model, n })
  }

  // The next retry a wait from now, when one may still come.
  private plan(agent: string, row: any) {
    const max = this.attempts(agent)
    if (!retryable(row.error) || (max && row.retries >= max)) return false
    const at = this.now() + this.wait(agent, row)
    this.set(agent, { retry_at: at })
    const limited = this.limited.get(agent)
    if (limited) limited.due = at
    return true
  }

  // agent.filter_recovery for an agent: retry compact, retry or off.
  private recovery(agent: string): string {
    return String(
      this.values(agent)["agent.filter_recovery"] ?? "retry compact",
    )
  }

  /*
   * Phase 2: a blocked reply's next step, planned an interval from now: the
   * first block a retry (step 1), the second a compaction then a retry (step
   * 2, with retry compact); else none (the owner is told). agent.retry_attempts
   * still caps it.
   */
  private planRecovery(agent: string, row: any): boolean {
    const mode = this.recovery(agent)
    if (mode === "off") return false
    const max = this.attempts(agent)
    if (max && row.retries >= max) return false
    // 0: the first block; 1: blocked after its retry; 3 (after the
    // compaction's retry) or 4: no more
    const step = row.filter_step ?? 0
    const next = step === 0 ? 1 : step === 1 ? 2 : 0
    if (!next || (next === 2 && mode !== "retry compact")) return false
    this.set(agent, {
      filter_step: next,
      retry_at: this.now() + this.interval(agent),
    })
    this.history.record(next === 1 ? "recovery.retry" : "recovery.compact", {
      agent,
      data: { error: FILTER, step: next },
    })
    return true
  }

  // agent.overflow_recovery for an agent: compact or off.
  private overflowMode(agent: string): string {
    return String(this.values(agent)["agent.overflow_recovery"] ?? "compact")
  }

  /*
   * 1.6.0: a context that is too long for its model. No retry prompt
   * first (it would be refused the same way): the compaction is planned
   * at once (step 2), and its retry follows (step 3). Not when a
   * compaction was done in this error state already, and not when the
   * retries ran out (agent.retry_attempts).
   */
  private planOverflow(agent: string, row: any): boolean {
    const max = this.attempts(agent)
    if (max && row.retries >= max) return false
    if ((row.filter_step ?? 0) >= 3) return false
    this.set(agent, { filter_step: 2, retry_at: this.now() })
    this.history.record("recovery.compact", {
      agent,
      data: { error: row.error, step: 2, overflow: true },
    })
    return true
  }

  /*
   * A recovery's compaction is due (step 2, its time come): the delivery
   * sends it in place of a retry prompt. A blocked reply's, or that of a
   * context that is too long.
   */
  compactDue(row: any): boolean {
    return (
      recovers(row) &&
      row.filter_step === 2 &&
      !row.filter_compacting &&
      row.retry_at != null &&
      this.now() >= row.retry_at
    )
  }

  // Its compaction went out: the retry comes once its turn ends.
  compactSent(agent: string, instruction: string) {
    const row = this.row(agent)
    // what OpenCode said of an earlier one is not this one's
    this.saidFailed.delete(agent)
    this.inputs.delete(agent)
    this.set(agent, {
      filter_compacting: 1,
      retry_at: null,
      filter_instruction: instruction,
    })
    this.history.record("recovery.compacted", {
      agent,
      data: {
        error: row?.error ?? FILTER,
        ...(row?.overflow ? { overflow: true } : {}),
      },
    })
  }

  /*
   * 1.6.4: the recovery compactions that OpenCode said failed, with its
   * text, until their turn ends. OpenCode ends the execution of a failed
   * compaction as succeeded: through 1.6.3 the retry followed it, and was
   * refused the same way. In memory: after a restart of the server in
   * between, the retry goes as before.
   */
  private readonly saidFailed = new Map<string, string>()
  // the input that a recovery's compaction is in OpenCode (what OpenCode
  // answered the plugin), once its instruction was settled
  private readonly inputs = new Map<string, string>()

  // How the host answered an instruction (set by the server: hosts).
  instruction: (id: string) => { result?: unknown } | undefined = () =>
    undefined

  /*
   * OpenCode said that a compaction of the agent's session ended or
   * failed. Only the recovery's own input counts (the review before
   * 1.6.4: a compaction that Autocode had put into the failed turn ran
   * first, and the recovery's own then found "Nothing to compact yet",
   * which stopped the recovery though the session was compacted): another
   * input's word is not its own, and nothing to compact is no failure.
   */
  compactionEnded(agent: string, ok: boolean, error?: string, input?: string) {
    const row = this.row(agent)
    if (!row || !this.compacts(row)) return
    const mine = row.filter_instruction
      ? (this.instruction(row.filter_instruction)?.result as any)?.id
      : this.inputs.get(agent)
    if (input && typeof mine === "string" && mine && mine !== input) return
    const none = /compaction\.unavailable|nothing to compact/i
    if (ok || none.test(error ?? "")) this.saidFailed.delete(agent)
    else this.saidFailed.set(agent, error || "failed")
  }

  // The plugin answered the compaction: done (null), or why it failed;
  // `input`: the input it is in OpenCode (1.6.4).
  compactAnswered(agent: string, failed: string | null, input?: unknown) {
    this.set(agent, { filter_instruction: null })
    if (typeof input === "string" && input) this.inputs.set(agent, input)
    if (failed) this.compactFailed(agent, failed)
  }

  // The compaction failed (or never reached the session): the owner is told.
  compactFailed(agent: string, why: string) {
    const row = this.row(agent)
    this.again.delete(agent)
    if (!recovers(row)) return
    this.set(agent, { filter_compacting: 0, retry_at: null, filter_step: 4 })
    // 1.6.0: the compaction of a context that is too long
    if (row.overflow) {
      try {
        this.onGivenUp(
          agent,
          "its context is too long and its compaction failed",
          withCompaction(row.error_message, why),
        )
      } catch {}
      this.history.record("recovery.failed", {
        agent,
        data: { error: row.error, why, overflow: true },
      })
      this.alert(
        agent,
        `Agent ${agent}: its context is too long (${row.error}) and ` +
          "its compaction failed; not retried",
        said(row.error_message) +
          `The compaction said: ${why}. ${larger(agent)}`,
      )
      return
    }
    try {
      this.onGivenUp(
        agent,
        "its reply was blocked and its compaction failed",
        withCompaction(row.error_message, why),
      )
    } catch {}
    this.history.record("recovery.failed", {
      agent,
      data: { error: FILTER, why },
    })
    this.alert(
      agent,
      `Agent ${agent}: its reply was blocked (${FILTER}) and its ` +
        "compaction failed; not retried",
      `The compaction said: ${why}. Retry from the Agents page or with ` +
        `\`autocode retry ${agent}\`.`,
    )
  }

  /*
   * A session whose effort is no longer offered (1.4.0): the look at its
   * model is due (step 1, its time come): the delivery sends it in place
   * of a retry prompt.
   */
  modelDue(row: any): boolean {
    return (
      row?.error === NO_ROUTE &&
      row.model_step === 1 &&
      row.retry_at != null &&
      this.now() >= row.retry_at
    )
  }

  // The look went out: the retry comes once the plugin has answered.
  modelSent(agent: string, instruction: string) {
    this.set(agent, {
      model_step: 2,
      retry_at: null,
      model_instruction: instruction,
    })
    this.history.record("recovery.model", {
      agent,
      data: { error: NO_ROUTE },
    })
  }

  /*
   * The plugin answered the look (`failed`: why it could not, or "lost").
   * A change: the agent's model and effort follow, History and the owner
   * have it, and the turn is retried now. Nothing to change (the effort is
   * still offered, the model is gone, the list could not be read), or no
   * answer: the usual retries, an interval apart.
   */
  modelAnswered(agent: string, answer: ModelAnswer | null, failed?: string) {
    const row = this.row(agent)
    if (!row) return
    // a look that never reached the plugin (its machine was away) is none:
    // the next such failure is looked at
    this.set(agent, {
      model_instruction: null,
      ...(failed === "lost" ? { model_step: 0 } : {}),
    })
    if (row.error !== NO_ROUTE) return
    const said = failed ? null : modelSaid(answer)
    if (said) {
      // the retry now, whatever becomes of the telling: the turn that
      // could not start
      this.set(agent, { retry_at: this.now() })
      const was = said.was ?? row.effort ?? null
      try {
        this.onModelSet(agent, said.model, said.effort, {
          by: "recovery",
          error: NO_ROUTE,
        })
      } catch {}
      // 1.5.2: the effort is remembered, to be set back once the model
      // offers it again (not a job's run: each starts with the job's own)
      let back: string | null = null
      try {
        if (!this.jobOf(agent))
          back = this.onEffortLost(agent, said.model, was, said.effort)
      } catch {}
      try {
        this.tellModel(agent, said.model, was, said.effort, back)
      } catch {}
      return
    }
    const why =
      typeof failed === "string" && failed
        ? failed.slice(0, 300)
        : answer?.changed === true
          ? "the plugin's answer was not understood"
          : typeof answer?.why === "string" && answer.why
            ? answer.why.slice(0, 300)
            : "nothing to change"
    this.history.record("recovery.failed", {
      agent,
      data: { error: NO_ROUTE, why },
    })
    // the usual retries; none are left: the owner is told, as ever
    if (!this.plan(agent, row)) this.exhausted(agent, row, NO_ROUTE)
  }

  // The job a run belongs to; undefined for an agent.
  private jobOf(agent: string): string | undefined {
    return (
      this.db.query("SELECT job FROM runs WHERE id = ?").get(agent) as {
        job: string
      } | null
    )?.job
  }

  /*
   * The owner is told of a changed effort: an Inbox alert. It says when
   * and on which machine OpenCode's list lacked the effort (1.5.2; the
   * owner, 2026-12-13: one that was true for six minutes read as wrong
   * hours later), and closes once the effort is set back, or when
   * somebody sets the agent's model or effort (effort-back.ts). A job's
   * runs each recover this way until the job's own effort is changed: one
   * alert for the job while it is open, not one for each run.
   */
  private tellModel(
    agent: string,
    model: string,
    was: string | null,
    effort: string | null,
    // the effort that is to be set back (not always the one just lost:
    // a second loss keeps the first), or null when none is
    back: string | null = null,
  ) {
    // "default" is OpenCode's word for a model that runs with no effort
    // chosen
    const level = effort && effort !== "default"
    const now = level ? `with ${effort}` : "with the model's default effort"
    const gone = `its effort ${was ?? "(none)"} was not offered for`
    // the session's own folder: the list is read for that one
    const where = this.db
      .query(
        "SELECT h.machine, COALESCE(NULLIF(s.directory, ''), h.directory) " +
          "AS directory FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id " +
          "JOIN hosts h ON h.id = s.host_id WHERE a.id = ?",
      )
      .get(agent) as { machine: string; directory: string } | null
    const tz = String(this.settings.value("server.timezone")) || "UTC"
    const how =
      `At ${localTime(this.now(), tz)}, OpenCode` +
      (where ? ` on ${where.machine} (folder ${where.directory})` : "") +
      ` listed ${model} without that effort, and a turn could not start ` +
      `(${NO_ROUTE}). ` +
      (level
        ? "Autocode set the nearest one the model still offered"
        : "The model offered none to take its place, so Autocode set it " +
          "to run with its default effort") +
      " and retried the turn. "
    const job = this.jobOf(agent)
    if (!job) {
      this.inbox.open("alert", {
        agent,
        title: `Agent ${agent}: ${gone} ${model}; it now runs ${now}`,
        body:
          how +
          (back
            ? `Autocode sets ${back} again between turns once the model ` +
              "offers it, and closes this alert then (agent.effort_return; " +
              "0: never by itself; the Autocode plugin of the agent's " +
              "machine must be 1.5.2 or later). "
            : "") +
          "To give it another model or effort yourself: click its model " +
          `in its row of the Agents tab, or \`autocode model ${agent} ` +
          "MODEL --effort EFFORT`.",
      })
      return
    }
    const start = `Job ${job}: ${gone} `
    // (also one in the words of 1.4.0 to 1.5.1, open at the upgrade)
    const lost = was ?? "(none)"
    const old = `Job ${job}: its effort ${lost} is no longer offered for `
    const open = this.db
      .query(
        "SELECT 1 FROM inbox WHERE kind = 'alert' AND closed_at IS NULL " +
          "AND (substr(title, 1, ?) = ? OR substr(title, 1, ?) = ?)",
      )
      .get(start.length, start, old.length, old)
    if (open) return
    // not the run's own: a run's alerts close when it ends
    this.inbox.open("alert", {
      title: `${start}${model}; its run ${agent} goes on ${now}`,
      body:
        how +
        "Each run of the job recovers the same way until the job's own " +
        "effort (its variant) is one the model offers.",
    })
  }

  // Whether the plugin of the agent's machine knows the look: 1.4.0 and
  // later; one that says no version does not.
  private looks(agent: string): boolean {
    const row = this.db
      .query(
        "SELECT h.plugin_version AS v FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id " +
          "JOIN hosts h ON h.id = s.host_id WHERE a.id = ?",
      )
      .get(agent) as { v: string | null } | null
    const m = /^(\d+)\.(\d+)/.exec(row?.v ?? "")
    if (!m) return false
    const [major, minor] = [Number(m[1]), Number(m[2])]
    return major > 1 || (major === 1 && minor >= 4)
  }

  // The error an agent is in the error state with, or null.
  errorOf(agent: string): string | null {
    return this.row(agent)?.error ?? null
  }

  // A turn of an agent's session ended: succeeded, failed or interrupted
  // (`message`: a failed turn's text, masked; 1.6.0).
  turnEnded(
    agent: string,
    outcome: string,
    error: string | null,
    message?: string,
  ) {
    const row = this.row(agent)
    if (!row) return
    const now = this.now()
    // a recovery's compaction ended (its own turn): the retry now
    if (this.compacts(row)) {
      this.again.delete(agent)
      // 1.6.4: OpenCode said that it failed, whatever its turn came to
      const said = this.saidFailed.get(agent)
      this.saidFailed.delete(agent)
      this.inputs.delete(agent)
      if (said !== undefined) {
        this.compactFailed(agent, said)
        return
      }
      // 1.6.0: the compaction of a context that is too long, whose own
      // turn failed (OpenCode asks the model for the summary, and that
      // request may be refused too): the retry would fail the same way
      if (row.overflow && outcome === "failed") {
        this.compactFailed(agent, `its own turn failed (${error || "failed"})`)
        return
      }
      this.set(agent, { filter_compacting: 0, filter_step: 3, retry_at: now })
      return
    }
    if (outcome === "succeeded") this.again.delete(agent)
    if (outcome === "succeeded") {
      try {
        this.onWorked(agent, row)
      } catch {}
      this.unnamed.delete(agent)
      this.limited.delete(agent)
      if (!row.error) {
        if (row.filter_step || row.model_step)
          this.set(agent, { filter_step: 0, model_step: 0 })
        return
      }
      this.set(agent, {
        error: null,
        error_message: null,
        overflow: 0,
        error_since: null,
        error_at: null,
        retries: 0,
        retry_at: null,
        filter_step: 0,
        filter_compacting: 0,
        model_step: 0,
      })
      this.history.record("agent.recovered", {
        agent,
        data: { error: row.error, retries: row.retries },
      })
      this.inbox.closeErrorAlerts(agent)
      return
    }
    if (outcome === "interrupted") {
      // the owner (or the agent) stopped it: the error stays, the next
      // retry an interval later
      if (row.error) this.plan(agent, row)
      return
    }
    if (outcome !== "failed") return
    try {
      this.onFailed(agent)
    } catch {}
    // 1.6.0: what OpenCode said of this failure (none: the one before
    // it is not this one's)
    const text = message || null
    // 1.6.0: and whether it says that the context was too long
    const long = contextTooLong(text)
    /*
     * 1.6.12: a gateway's word that a budget is used up, which OpenCode
     * calls a bad request: retried, and the provider's doing. Another
     * provider's model does mend it.
     */
    const budget = error === BAD_REQUEST && !long && budgetUsedUp(text)
    const type = budget ? QUOTA : error || "failed"
    const first = !row.error
    if (type === UNKNOWN || budget) this.unnamedOne(agent, row)
    else this.unnamed.delete(agent)
    const limited = this.limitedOne(agent, row, type, text)
    /*
     * 1.5.0: a move to the model's substitute that fell due and did not go
     * out yet (the agent was paused, its machine was away, or its session
     * ran another turn first) is decided anew by this failure, whatever
     * its kind: this one may not be the provider's. (Found end to end and
     * by the review before 1.5.0: the failure took away the time at which
     * the move was due, and the agent then stood in the error state with
     * no move and no retry.)
     */
    const stale =
      row.fallback_step === 1 ? { fallback_step: 0, fallback_to: null } : {}
    this.set(agent, {
      error: type,
      error_message: text,
      overflow: long ? 1 : 0,
      error_since: row.error_since ?? now,
      error_at: now,
      retry_at: null,
      ...stale,
    })
    if (first)
      this.history.record("agent.error", {
        agent,
        data: { error: type, ...(text ? { message: text } : {}) },
      })
    const failed = {
      ...row,
      error: type,
      error_message: text,
      overflow: long ? 1 : 0,
      ...stale,
    }
    // 1.4.0: a turn that could not start as the session's model is set:
    // once in a failure, a look at what the model offers now, at once (an
    // older plugin does not know it: the usual retries, until it is new)
    if (
      type === NO_ROUTE &&
      !row.model_step &&
      !row.model_instruction &&
      this.looks(agent)
    ) {
      this.set(agent, { model_step: 1, retry_at: now })
      return
    }
    /*
     * 1.6.0: a context that is too long for its model, whatever the type
     * (OpenCode calls it a bad request, which is not retried): a
     * compaction at once, then a retry. It does not count for the model
     * fallback: the provider answered, and a substitute would be sent
     * the same context.
     */
    if (long)
      try {
        this.onOverflow(
          agent,
          row,
          text,
          row.error ? (row.error_since ?? null) : null,
        )
      } catch {}
    if (long && this.overflowMode(agent) !== "off") {
      if (this.planOverflow(agent, failed)) return
      // a compaction was done in this error state: it did not help
      if ((row.filter_step ?? 0) >= 3) {
        this.set(agent, { retry_at: null })
        try {
          this.onGivenUp(
            agent,
            "its context is still too long after a compaction",
            text,
          )
        } catch {}
        this.history.record("recovery.stopped", {
          agent,
          data: { error: type, overflow: true },
        })
        this.alert(
          agent,
          `Agent ${agent}: its context is still too long after a ` +
            `compaction (${type}); not retried`,
          said(text) +
            "A compaction did not help: one input may be larger than the " +
            "model's window by itself (a file, a command's output). Look " +
            `at its session. ${larger(agent)}`,
        )
        return
      }
      // the retries ran out before it: the type's own handling
    }
    // Phase 2: a blocked reply, recovered from by its steps
    if (type === FILTER && this.planRecovery(agent, failed)) return
    if (type === FILTER && (row.filter_step ?? 0) > 0) {
      this.set(agent, { retry_at: null })
      // a retry sent (step 1): 2 blocks; after the compaction's (3): 3
      const blocks = (row.filter_step ?? 0) >= 3 ? 3 : 2
      try {
        this.onGivenUp(agent, `its replies were blocked ${blocks} times`, text)
      } catch {}
      this.history.record("recovery.stopped", {
        agent,
        data: { error: FILTER, blocks },
      })
      this.alert(
        agent,
        `Agent ${agent}: its replies were blocked ${blocks} times ` +
          `(${FILTER}); not retried`,
        said(text) +
          (blocks > 2
            ? "A retry and a compaction did not help. "
            : "A retry did not help. ") +
          "Look at its session, then retry from the Agents page or with " +
          `\`autocode retry ${agent}\`.`,
      )
      return
    }
    if (!retryable(type)) {
      try {
        this.onGivenUp(agent, `its turn failed (${type}); not retried`, text)
      } catch {}
      // one alert as the agent comes to an error that is not retried
      if (first || retryable(row.error))
        this.alert(
          agent,
          `Agent ${agent}: its turn failed (${type}); not retried`,
          said(text) +
            "This error comes back the same way when retried. Fix its " +
            "cause, then retry from the Agents page or with `autocode " +
            `retry ${agent}\`.`,
        )
      return
    }
    // 1.5.1: a refused request is retried, and counts as the provider
    // failing; a key that is wrong needs the owner's hand: he is told
    if (type === REFUSED)
      try {
        this.tellRefused(agent, row.error_since ?? now, text)
      } catch {}
    // 1.5.4: so is a failure OpenCode cannot name; whether it counts as
    // the provider failing is the owner's to say (agent.fallback_unknown)
    if (type === UNKNOWN)
      try {
        this.tellUnknown(agent, row.error_since ?? now, text)
      } catch {}
    const counts =
      type !== UNKNOWN || this.values(agent)["agent.fallback_unknown"] !== "off"
    // 1.5.0: the provider keeps failing, and the agent's model has a
    // substitute: the agent goes on with it, in place of a retry
    // (1.10.0: not at a short rate limit, before that has lasted)
    if (error && type !== NO_ROUTE && counts && limited !== "waits") {
      let taken = false
      try {
        taken = this.onProviderFailed(
          agent,
          failed,
          type,
          limited === "lasted" ? this.limited.get(agent)?.n : undefined,
        )
      } catch {}
      if (taken) return
    }
    /*
     * 1.6.12: no substitute takes over (yet): the owner is told. A job's
     * run that none can take over ends at once, as it did when this was a
     * bad request (the review before 1.6.12: it held its job's place until
     * its time limit, and the reason was lost).
     */
    if (budget && !this.mayMove(failed)) {
      try {
        this.onGivenUp(
          agent,
          `a budget of its provider is used up (${QUOTA})`,
          text,
        )
      } catch {}
      if (!this.row(agent)) return
    }
    if (budget)
      try {
        this.tellBudget(agent, row.error_since ?? now, text)
      } catch {}
    if (this.plan(agent, failed)) return
    this.exhausted(agent, row, type)
  }

  /*
   * A refused request: one alert for the agent in an error state (`since`:
   * when it began), also when the owner closed it meanwhile (the review
   * before 1.5.1: it came back with every retry). It closes when a turn
   * of the agent works (Inbox.closeErrorAlerts). Its title does not say
   * what Autocode does next: that may be a retry, a move to a substitute,
   * or nothing more once the retries ran out.
   */
  private tellRefused(agent: string, since: number, text: string | null) {
    const told = this.db
      .query(
        "SELECT 1 FROM inbox WHERE kind = 'alert' AND agent_id = ? " +
          "AND created_at >= ? " +
          "AND title LIKE '%: its provider refused the request (%'",
      )
      .get(agent, since)
    if (told) return
    this.inbox.open("alert", {
      agent,
      title: `Agent ${agent}: its provider refused the request (${REFUSED})`,
      body:
        said(text) +
        "HTTP 401 or 403: a key that is wrong, expired or without access " +
        "to the model, or a refusal of the provider's that passes. " +
        "Autocode retries the turn; when the model has a substitute in " +
        "Model Fallback, the agent goes on with it after " +
        "agent.fallback_after such turns in a row. If it does not pass, " +
        "set the key right in OpenCode on the agent's machine. This alert " +
        "closes when a turn of the agent works.",
    })
  }

  /*
   * A failure OpenCode cannot name (1.5.4): one alert for the agent in an
   * error state, as for a refused request. It gives the error's text
   * (1.6.0), or says where it is when the plugin sent none.
   */
  private tellUnknown(agent: string, since: number, text: string | null) {
    const told = this.db
      .query(
        "SELECT 1 FROM inbox WHERE kind = 'alert' AND agent_id = ? " +
          "AND created_at >= ? AND title LIKE " +
          "'%: its turn failed for a reason OpenCode could not name (%'",
      )
      .get(agent, since)
    if (told) return
    this.inbox.open("alert", {
      agent,
      title:
        `Agent ${agent}: its turn failed for a reason OpenCode could not ` +
        `name (${UNKNOWN})`,
      body:
        said(text) +
        "Often the program that runs the model exited or stalled: a login " +
        "that is missing, a network failure, a run that ended with an " +
        `error. ${text ? "" : "The error's text is in the agent's session. "}` +
        "Autocode " +
        "retries the turn, waiting twice as long each time, at most an " +
        "hour; when the model has a substitute in Model Fallback and " +
        "agent.fallback_unknown is on, the agent goes on with it after " +
        "agent.fallback_after such turns in a row. This alert closes when " +
        "a turn of the agent works.",
    })
  }

  /*
   * A used-up budget (1.6.12): one alert for the agent in an error state,
   * as for a refused request. Not when a substitute takes over at that
   * failure: the model's own alert says it then.
   */
  private tellBudget(agent: string, since: number, text: string | null) {
    const told = this.db
      .query(
        "SELECT 1 FROM inbox WHERE kind = 'alert' AND agent_id = ? " +
          "AND created_at >= ? " +
          "AND title LIKE '%: a budget of its provider is used up (%'",
      )
      .get(agent, since)
    if (told) return
    this.inbox.open("alert", {
      agent,
      title: `Agent ${agent}: a budget of its provider is used up (${QUOTA})`,
      body:
        said(text) +
        "Autocode retries the turn, waiting twice as long each time, at " +
        "most an hour; when the model has a substitute in Model Fallback, " +
        "the agent goes on with it after agent.fallback_after such turns " +
        "in a row. Else raise the budget at the provider, or give the " +
        "agent a model of another one: click its model on the Agents tab, " +
        `or \`autocode model ${agent} MODEL\`. This alert closes when a ` +
        "turn of the agent works.",
    })
  }

  /*
   * At the server's start (1.5.1): an agent that an earlier version left
   * in the error state after a refused request, which it did not retry
   * (no retry planned, its retries not run out), gets its retries: the
   * first one an interval from now. Also one whose move to a substitute
   * was refused before (the review before 1.5.1: that one was left out);
   * not one whose model the plugin is asked to set (a move, or its way
   * home): the retry comes with that answer. The alert that said "not
   * retried" closes: it no longer holds. One whose retry runs right now
   * is planned too, which changes nothing: the end of that turn plans
   * anew or clears the error. 1.5.4: the same for one left after a
   * failure OpenCode cannot name, which is retried since then.
   */
  revive() {
    for (const [type, since] of [
      [REFUSED, "1.5.1"],
      [UNKNOWN, "1.5.4"],
    ] as const)
      for (const r of this.db
        .query(
          "SELECT id FROM agents WHERE error = ? AND retry_at IS NULL " +
            "AND COALESCE(fallback_step, 0) NOT IN (2, 4)",
        )
        .all(type) as { id: string }[]) {
        // the failure that left it there is the first of its row
        if (type === UNKNOWN) this.unnamedOne(r.id, this.row(r.id))
        if (!this.plan(r.id, this.row(r.id))) continue
        for (const old of this.db
          .query(
            "SELECT id FROM inbox WHERE kind = 'alert' AND agent_id = ? " +
              "AND closed_at IS NULL AND title LIKE ?",
          )
          .all(r.id, `%: its turn failed (${type}); not retried`) as {
          id: string
        }[])
          this.inbox.closeAlert(old.id, `it is retried since ${since}`)
      }
  }

  // The usual retries go on for an agent in the error state (its move to
  // a substitute could not be made): the next one an interval from now.
  resume(agent: string) {
    const row = this.row(agent)
    if (!row?.error || row.retry_at != null) return
    if (!this.plan(agent, row)) this.exhausted(agent, row, row.error)
  }

  // The retries ran out: no more come, and the owner is told.
  private exhausted(agent: string, row: any, type: string) {
    // of the last failed turn, as the agent's row has it
    const text = this.row(agent)?.error_message
    try {
      this.onGivenUp(
        agent,
        `its turns still fail after ${row.retries} retries (${type})`,
        text,
      )
    } catch {}
    this.history.record("retry.exhausted", {
      agent,
      data: { error: type, retries: row.retries },
    })
    this.alert(
      agent,
      `Agent ${agent}: its turns still fail after ${row.retries} ` +
        `retries (${type})`,
      said(text) +
        "Autocode stopped retrying. Retry from the Agents page or with " +
        `\`autocode retry ${agent}\`; agent.retry_attempts sets how many ` +
        "retries come (0: no limit).",
    )
  }

  // The owner's retry: one now (the count starts again after a stop).
  request(agent: string, by: string) {
    const row = this.row(agent)
    if (!row)
      throw new AutocodeError("not_registered", `no agent ${agent}`, 404)
    if (!row.error)
      throw new AutocodeError(
        "not_in_error",
        `${agent} is not in the error state`,
        409,
      )
    const max = this.attempts(agent)
    const stopped = !retryable(row.error) || (max && row.retries >= max)
    // the waits of a failure without a name start over
    this.again.delete(agent)
    this.unnamed.delete(agent)
    this.limited.delete(agent)
    this.set(agent, {
      retry_at: this.now(),
      ...(stopped ? { retries: 0 } : {}),
      // the owner's retry: a plain one (a blocked reply's steps start over
      // from the next block)
      filter_step: 0,
      filter_compacting: 0,
      // and the look at the model, unless one is out: if this retry fails
      // because the effort is gone, the plugin looks again
      ...(row.model_instruction ? {} : { model_step: 0 }),
    })
    this.history.record("retry.requested", { agent, data: { by } })
  }

  // The agents whose retry is due.
  due(): string[] {
    return (
      this.db
        .query(
          "SELECT id FROM agents WHERE retry_at IS NOT NULL AND retry_at <= ?",
        )
        .all(this.now()) as { id: string }[]
    ).map((r) => r.id)
  }

  /*
   * The retry an agent row is due for (null when none is): its number, and
   * what its prompt says, in the server's zone.
   */
  note(row: any, tz: string): RetryNote | null {
    if (!row?.error || row.retry_at == null || this.now() < row.retry_at)
      return null
    const n = (row.retries ?? 0) + 1
    const of = this.attempts(row.id)
    const when =
      row.error_since !== row.error_at
        ? `at ${localTime(row.error_at, tz)}; ` +
          `failing since ${localTime(row.error_since, tz)}`
        : `at ${localTime(row.error_at, tz)}`
    const count = `retry ${n}${of && n <= of ? ` of ${of}` : ""}`
    // Phase 2: a blocked reply's retry says why, and what comes next
    if (row.error === FILTER && row.filter_step >= 1) {
      const compacted = row.filter_step >= 3
      const next =
        !compacted && this.recovery(row.id) === "retry compact"
          ? "If it is blocked again, Autocode compacts this session (a " +
            "summary replaces the conversation) and retries once more: " +
            "save what you need to files now."
          : "If it is blocked again, Autocode stops retrying and tells the " +
            "owner."
      return {
        n,
        of,
        header: `${count} (blocked reply${compacted ? ", compacted" : ""})`,
        text: [
          `The provider's content filter blocked your last reply (${when}).`,
          ...(compacted
            ? [
                "Autocode compacted this session: your work so far is in " +
                  "its summary and your files.",
              ]
            : []),
          "Write it again in other, shorter words: put long text in a file " +
            "and give only its path in your reply.",
          next,
          "Then continue where you left off.",
        ].join(" "),
      }
    }
    // 1.6.0: the retry after the compaction of a context that was too
    // long (Autocode's own words: none of the provider's text)
    if (row.overflow && row.filter_step >= 3)
      return {
        n,
        of,
        header: `${count} (context too long, compacted)`,
        text: [
          "Your last turn failed because this session's context was too " +
            `long for its model (${when}).`,
          "Autocode compacted this session: your work so far is in its " +
            "summary and your files.",
          "Continue where you left off.",
          "If one input was very large (a file, a command's output), read " +
            "it in parts.",
          "If it fails the same way again, Autocode stops retrying and " +
            "tells the owner.",
        ].join(" "),
      }
    return {
      n,
      of,
      header: count,
      text:
        `Your last turn failed: ${row.error} (${when}). ` +
        "Continue where you left off.",
    }
  }

  // A retry prompt went out.
  sent(agent: string, note: RetryNote) {
    this.set(agent, { retries: note.n, retry_at: null })
    this.history.record("retry.sent", {
      agent,
      data: { n: note.n, error: this.row(agent)?.error ?? null },
    })
  }

  /*
   * A retry prompt that never reached the session (it failed, or a pause took
   * it back): it does not count, and comes again (at once after a pause).
   */
  unsent(agent: string, wait: boolean) {
    const row = this.row(agent)
    if (!row?.error) return
    this.set(agent, {
      retries: Math.max(0, (row.retries ?? 0) - 1),
      retry_at: this.now() + (wait ? this.interval(agent) : 0),
    })
  }

  /*
   * A retry prompt that started no turn: the next one an interval later.
   * A recovery's compaction that started none has failed (the review
   * before 1.6.0: nothing came after it, and the agent stood in
   * "compacting" with no alert and no retry).
   */
  noTurn(agent: string) {
    const row = this.row(agent)
    if (!row?.error || row.retry_at != null) return
    if (row.filter_compacting && recovers(row)) {
      this.compactFailed(agent, "it started no turn")
      return
    }
    // (1.10.0: a recovery's own retry comes again too, whatever its error's
    // type; and when the last one was lost, the owner is told)
    const step =
      recovers(row) && (row.filter_step === 1 || row.filter_step === 3)
    const max = this.attempts(agent)
    if (step && (!max || row.retries < max))
      this.set(agent, { retry_at: this.now() + this.interval(agent) })
    else if (step || (!this.plan(agent, row) && retryable(row.error)))
      this.exhausted(agent, row, row.error)
  }

  // An agent moved to another session: its old session's error goes.
  clear(agent: string) {
    this.again.delete(agent)
    this.unnamed.delete(agent)
    this.limited.delete(agent)
    this.set(agent, {
      error: null,
      error_message: null,
      overflow: 0,
      error_since: null,
      error_at: null,
      retries: 0,
      retry_at: null,
      filter_step: 0,
      filter_compacting: 0,
      filter_instruction: null,
      model_step: 0,
      model_instruction: null,
      model_failures: 0,
      fallback_step: 0,
      fallback_instruction: null,
      fallback_to: null,
      lost_model: null,
      lost_effort: null,
      lost_now: null,
      lost_at: null,
      lost_tried: null,
      lost_tries: 0,
      lost_instruction: null,
    })
  }
}
