/*
 * Tier 0e: costs, the daily cap, compaction, cut turns and expiry (spec,
 * Costs and Caps; Context Size; Retries and Resume; Expiry and History).
 * The plugin reports each model step's cost and context (session.step.ended);
 * they add up per agent and day in the server's zone. At agent.cap_warn of
 * agent.daily_usd the agent gets one notice a day; past the cap, once its turn
 * ends, it is paused ("cap") and the owner alerted, until the next day, a
 * higher cap or a resume. A session whose last context passed agent.compact_at
 * (or that asked) is compacted before its next injection; once that
 * compaction's turn succeeds, "compaction done" tells it to go on (the owner,
 * 2026-11-17: a session stopped after it with work left). A turn that was
 * running when its OpenCode went away is "cut" and gets a resume prompt.
 * An agent agent.expire_after its last turn is unregistered. Tier 0g: what the
 * owner and the agent see of it (view, list, days): today, the total (kept
 * in cost_totals past trims and unregistering), the cap and what is left,
 * the context and its share of the compaction threshold.
 */
import type { Database } from "bun:sqlite"
import {
  compactFor,
  parseDuration,
  resolveSettings,
  toolless,
  wallTime,
} from "@autocode/shared"
import type { History } from "./history.ts"
import type { Inbox } from "./messages.ts"
import { lacksTools } from "./provider-tools.ts"
import { quote } from "./quote.ts"
import {
  DEFAULT_TIMEOUT,
  Pace,
  RUN_PLAN,
  RUN_TIME,
  stopHour,
  TIME_LAST,
  TIME_LATE,
  timeAdvice,
  timeFacts,
  timeLevel,
} from "./run-time.ts"
import type { SettingsStore } from "./settings-store.ts"
import { LEARNED_SHARE, type Windows } from "./windows.ts"

const MAX_STEP_USD = 1000
const MAX_COMPACT = 500_000
/*
 * 1.6.4 (the owner, 2026-12-22: "repeat 3 times, forcefully compact after"):
 * a turn that goes on past the threshold is told again so many times, each
 * after so many steps of the agent's own session; as many steps after the
 * last, the session is compacted in the middle of the turn. Within this
 * share of the model's window every step counts as NOTICE_STEPS.
 */
export const NOTICE_REPEATS = 3
export const NOTICE_STEPS = 5
export const NEAR_WINDOW = 0.05
// The largest context window taken at a plugin's word.
const MAX_WINDOW = 100_000_000
// A model's window from an event: a whole number of tokens, or none.
const windowOf = (value: unknown): number | null => {
  const n = Number(value)
  return typeof value === "number" &&
    Number.isInteger(n) &&
    n > 0 &&
    n <= MAX_WINDOW
    ? n
    : null
}
// The provider whose sessions say which model answered (1.1.0-rc7).
const ANSWERED_PROVIDER = "claude-agent"
// A model's name as a provider writes it.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/

export interface CostNotice {
  agent: string
  subject: string
  text: string
}

const usd = (n: number) => `$${n.toFixed(2)}`

// What a column keeps as JSON, when it is an object; else null.
function parsed<T>(kept: string | null | undefined): T | null {
  if (!kept) return null
  try {
    const value = JSON.parse(kept)
    return value && typeof value === "object" ? (value as T) : null
  } catch {
    return null
  }
}
// to a millionth of a dollar
const round = (n: number) => Math.round(n * 1e6) / 1e6

// The calendar day n days before a day (YYYY-MM-DD), whatever its length.
export function dayBefore(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10)
}

// A compaction due: the context, the threshold (0 when the agent asked) and
// whether the agent was told (tier 0g).
export interface CompactDue {
  context: number
  limit: number
  notified: boolean
  // 1.6.0: the threshold is the cap of the model's learned window (this
  // many tokens), not the setting's own
  learned?: number
}

/*
 * 1.6.4: what a turn that goes on past the threshold after its notice gets
 * now: the notice again (`n`: which of NOTICE_REPEATS), or the compaction by
 * force. `near`: the context is close to the model's window, so every step
 * counts.
 */
export interface CompactAgain {
  kind: "repeat" | "force"
  n: number
  due: CompactDue
  near: boolean
}

// How long the resume prompt waits for OpenCode's own resume of a cut turn.
export const RESUME_WAIT_MS = 5000
// The resume prompt's word in a prompt's first line.
export const RESUME = "resume"
// The header of a run's note about its cost (1.6.13).
const RUN_COST = "cost so far"
const RUN_ON = "Go on with your work."
// (by how near the cap is: RunLimit's stage)
const RUN_COST_ADVICE = [
  RUN_PLAN,
  "Go on with what matters most, and call autocode_me action=finish with " +
    "your result before the cap: past it the run is stopped when its turn " +
    "ends, and counts as failed.",
  "Call autocode_me action=finish with your whole result now, in this turn: " +
    "if the turn ends without it, the run counts as failed.",
] as const
// The same for a run without Autocode's tools: its last reply is its result
// (1.8.3). Past the cap nothing saves it.
const RUN_COST_ADVICE_BARE = [
  RUN_PLAN,
  "Go on with what matters most, and end your turn with your result as your " +
    "last reply before the cap: past it the run is stopped when its turn " +
    "ends, and counts as failed.",
  "End your turn now, with your whole result as your last reply: the run " +
    "counts as failed, and what you say is kept.",
] as const
/*
 * A run of a job and its compaction (1.6.13; the owner, 2026-12-26: "b").
 * What a run says last is its result, and "compaction next" tells it to end
 * its turn: runs.compact_state holds it open from then on, until a prompt
 * has brought it on and that turn has ended.
 */
const RUN_TOLD = 1 // a compaction comes when its turn ends
const RUN_HELD = 2 // its turn ended, and it has heard nothing since
const RUN_SAID = 3 // a prompt went out that says how it goes on, or ends
// So many times in a row its context was past the threshold again within
// RUN_HELPED_STEPS steps of a compaction (or of one that failed): no more.
const RUN_COMPACT_FAILS = 3
const RUN_HELPED_STEPS = 5
// The shares of its cap, or the dollars without one (and each doubling), at
// which a run is told what it spent; from RUN_COST_LATE on, to end in time.
// Past its cap at each further RUN_COST_PAST of it.
const RUN_COST_MARKS = [0.25, 0.5, 0.75, 0.9]
const RUN_COST_LATE = 0.75
const RUN_COST_PAST = 0.25
const RUN_COST_FROM = 5
const RUN_FINISH =
  "You are a job's run: if your work is done, call autocode_me " +
  "action=finish with your whole result now, also if you had already given " +
  "it. Else the run goes on after the compaction."
const RUN_OVER =
  "You are a job's run, and what you say last is its result. If nothing is " +
  "left to do, call autocode_me action=finish with your whole result. While " +
  "a command or a Subagent of yours still works in the background, end your " +
  "turn instead: its end brings you back."
const RUN_FINISH_BARE =
  "You are a job's run: it goes on after the compaction, also when your " +
  "work is done. What you say last then is its result."
const RUN_OVER_BARE =
  "You are a job's run, and what you say last is its result. If nothing is " +
  "left to do, end your turn with your whole result as your last reply."

interface Run {
  job: string
  // the model it is on now, and the one it started on
  model: string | null
  first_model: string | null
  // whether it was told at its start that it has none of Autocode's tools
  // (null: a run from before 1.8.4), and the host that it works on
  told_bare: number | null
  host: string | null
  compact_state: number
  compact_since: number | null
  compact_fails: number
  cost_told: number
  cost_cap: number | null
  run_usd: number | null
  time_told: number
  time_limit: number | null
  timeout_ms: number | null
  started_at: number
  limit_now: number | null
  result: string | null
}

// What a run was told of its cost and its time: cost_told, cost_cap,
// time_told and time_limit.
export type RunKnows = [number, number | null, number, number | null]

/*
 * How near one of its limits is, for what the run is to do: 0 it plans with
 * it, 1 it ends in time, 2 it finishes now.
 */
interface RunLimit {
  due: boolean
  stage: 0 | 1 | 2
  facts: string
  advice: string
}

/*
 * A run's note about its cost (1.6.13), its time (1.6.14) or both; `knows`
 * once it was told. `last`: its time is nearly over: the one note that
 * starts a turn when the run is at rest.
 */
export interface RunNote {
  header: string
  text: string
  last: boolean
  knows: RunKnows
}
/*
 * How long after a turn's start said a smaller window for the model an
 * agent has the next start must say it again for it to be taken (1.4.1).
 * Two starts can be seconds apart, and OpenCode's list of models may be
 * wrong for that long.
 */
export const LOWER_AFTER_MS = 10 * 60_000

/*
 * One of an agent's runs of today (1.2.2): what it spent today and in all
 * (so far, for one that works).
 */
export interface RunToday {
  id: string
  job: string
  state: string
  model: string | null
  variant: string | null
  started: string
  ended: string | null
  // the batch that it is one of (1.8.0)
  batch?: string
  today_usd: number
  cost: number
  // the cap that holds for a run that works (1.4.3): its job's as it is
  // now, the run's own once the job is deleted; null: none, or it ended
  run_usd: number | null
}

// The most runs that an agent's status lists.
export const RUNS_TODAY_MAX = 200

// A run's cap as it holds now (jobs.ts, limits): its job's, and with the
// job deleted the one the run started with.
const RUN_CAP = `CASE WHEN EXISTS (SELECT 1 FROM jobs j WHERE j.name = r.job)
  THEN (SELECT j.run_usd FROM jobs j WHERE j.name = r.job)
  ELSE r.run_usd END`
// And its time limit, the same way (1.6.14).
const RUN_LIMIT = `CASE WHEN EXISTS (SELECT 1 FROM jobs j WHERE j.name = r.job)
  THEN (SELECT j.timeout_ms FROM jobs j WHERE j.name = r.job)
  ELSE r.timeout_ms END`

export interface CostView {
  today_usd: number
  total_usd: number
  // of which its runs' (the owner, 2026-11-09: the tooltip says so)
  runs_today_usd: number
  runs_total_usd: number
  daily_usd: number | "off"
  left_usd: number | null
  context: number | null
  context_limit: number | null
  compact_at: number | null
  // 1.6.0: compact_at is the cap of the model's learned window, which
  // has this many tokens (absent: the setting's own threshold holds)
  compact_capped?: true
  learned_window?: number
  context_share: number | null
}

export class Costs {
  // sessions whose earlier steps their plugin is reading now, with what it
  // reported so far
  private readonly accounting = new Map<
    string,
    { steps: number; usd: number; older: number; days: Set<string> }
  >()
  // how long the steps of the runs take (1.6.14: the last call)
  private readonly pace = new Pace()

  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly settings: SettingsStore,
    private readonly inbox: Inbox,
    private readonly now: () => number,
    private readonly notify: (n: CostNotice) => void,
    // the agent's session runs a turn now
    private readonly busy: (agent: string) => boolean,
  ) {}

  private values(agent: string) {
    return resolveSettings(this.settings.layers(), agent).values
  }

  // Today in the server's zone, YYYY-MM-DD.
  day(at = this.now()): string {
    const tz = String(this.settings.value("server.timezone")) || "UTC"
    const w = wallTime(at, tz)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${w.year}-${pad(w.month)}-${pad(w.day)}`
  }

  /*
   * Whom a run's steps count for (the owner, 2026-11-09, rc2): its bill_to,
   * an agent's ID or job:<name>; null for a session that is not a run.
   */
  billTo(agent: string): string | null {
    return (
      (this.db.query("SELECT bill_to FROM runs WHERE id = ?").get(agent) as any)
        ?.bill_to ?? null
    )
  }

  // What a job's runs spent today, all of them: the Jobs page's Cost Today
  // (1.4.0; the owner, 2026-12-05: "i want jobs to have cost today col").
  jobToday(job: string): number {
    const usd =
      (
        this.db
          .query(
            "SELECT SUM(c.usd) AS usd FROM run_costs c " +
              "JOIN runs r ON r.id = c.run_id WHERE r.job = ? AND c.day = ?",
          )
          .get(job, this.day()) as any
      )?.usd ?? 0
    return round(usd)
  }

  // A run's own spend over all its days: its cost on the Jobs page, run_usd.
  runCost(run: string): number {
    const usd =
      (
        this.db
          .query("SELECT SUM(usd) AS usd FROM run_costs WHERE run_id = ?")
          .get(run) as any
      )?.usd ?? 0
    return round(usd)
  }

  /*
   * The runs whose cost counts for an agent, of today (1.2.2; the owner,
   * 2026-11-29: "yes both"): those that spent something today, started or
   * ended today, or still work. The ones that work come first (1.6.8: an
   * old one is the one to cancel, and the list is cut), then the others,
   * each newest first. A skipped run never ran. Each with today's part of
   * its cost and the whole, which a step reported after its end still adds
   * to.
   *
   * The database picks them (the review: /v1/me is asked often, and an
   * agent's runs of a month may be thousands): a run that works, one with
   * a cost row of today, or one that started or ended in the last two
   * days; which of those were today is settled here, in the server's
   * zone. The runs have an index on bill_to since 1.4.3 (migration 37).
   */
  // Those of a batch come last (1.8.0): it has a line of its own. How many
  // there are in all, and in batches, as the list is cut.
  runsToday(agent: string): {
    runs_today: RunToday[]
    runs_today_count: number
    runs_today_batched: number
  } {
    const day = this.day()
    // a day is 25 hours at most; two days back takes every run of today
    const since = this.now() - 2 * 24 * 60 * 60_000
    const at = (ms: number | null) =>
      ms === null || ms === undefined ? null : new Date(ms).toISOString()
    const today = (ms: number | null) =>
      ms !== null && ms !== undefined && this.day(ms) === day
    const all = (
      this.db
        .query(
          `SELECT r.id, r.job, r.state, r.model, r.variant, r.started_at,
             r.ended_at, r.batch,
             COALESCE((SELECT c.usd FROM run_costs c
               WHERE c.run_id = r.id AND c.day = ?1), 0) AS today,
             COALESCE((SELECT SUM(c.usd) FROM run_costs c
               WHERE c.run_id = r.id), 0) AS whole,
             ${RUN_CAP} AS cap
           FROM runs r
           WHERE r.bill_to = ?2 AND r.state != 'skipped'
             AND (r.state IN ('starting', 'running')
               OR r.started_at >= ?3 OR r.ended_at >= ?3
               OR EXISTS (SELECT 1 FROM run_costs c
                 WHERE c.run_id = r.id AND c.day = ?1 AND c.usd > 0))
           ORDER BY r.batch IS NOT NULL,
             r.state IN ('starting', 'running') DESC,
             r.started_at DESC, r.id DESC`,
        )
        .all(day, agent, since) as any[]
    ).filter(
      (r) =>
        r.today > 0 ||
        r.state === "starting" ||
        r.state === "running" ||
        today(r.started_at) ||
        today(r.ended_at),
    )
    return {
      runs_today_count: all.length,
      runs_today_batched: all.filter((r) => r.batch).length,
      runs_today: all.slice(0, RUNS_TODAY_MAX).map((r) => ({
        id: r.id,
        job: r.job,
        state: r.state,
        model: r.model ?? null,
        variant: r.variant ?? null,
        started: at(r.started_at)!,
        ended: at(r.ended_at),
        // one of a batch of runs (1.8.0)
        ...(r.batch ? { batch: r.batch as string } : {}),
        today_usd: round(r.today),
        cost: round(r.whole),
        run_usd:
          r.state === "starting" || r.state === "running"
            ? (r.cap ?? null)
            : null,
      })),
    }
  }

  /*
   * For a run's own session (1.4.3): what the run spent so far and its
   * cap. Its steps count for its payer, so its own spend showed none of
   * them, and only the cap guarded it: past it the run is stopped when a
   * turn of it ends. ends_at (1.6.14): when it is stopped at the latest,
   * while it works. null: no run of that ID.
   */
  runOwn(run: string): {
    id: string
    usd: number
    run_usd: number | null
    ends_at: string | null
  } | null {
    const row = this.db
      .query(`SELECT r.id, ${RUN_CAP} AS cap FROM runs r WHERE r.id = ?`)
      .get(run) as { id: string; cap: number | null } | null
    if (!row) return null
    const works = this.runOf(run)
    return {
      id: row.id,
      usd: this.runCost(run),
      run_usd: row.cap ?? null,
      ends_at: works ? new Date(this.runEnds(works)).toISOString() : null,
    }
  }

  private runLimit(run: Run): number {
    return run.limit_now ?? DEFAULT_TIMEOUT
  }

  // When a run is stopped at the latest.
  private runEnds(run: Run): number {
    return run.started_at + this.runLimit(run)
  }

  // The same, of a run that works (1.6.13: the last line of its prompts).
  // `tools` (1.8.3): "none", it has none of Autocode's where it is now;
  // "again", it started without them, and was told so.
  runWorking(agent: string) {
    const run = this.runOf(agent)
    const own = run && this.runOwn(agent)
    if (!own) return null
    const tools: "none" | "again" | undefined = this.bare(run)
      ? "none"
      : (run.told_bare ?? toolless(run.first_model))
        ? "again"
        : undefined
    return { ...own, tools }
  }

  // Whether a run has none of Autocode's tools where it is now.
  private bare(run: Run): boolean {
    return lacksTools(this.db, run.model, run.host)
  }

  // The runs with a step that was not looked at for its cost yet.
  private readonly spending = new Set<string>()

  /*
   * What a run is to be told now of its cost, its time, or both. What to do
   * comes from the stricter of its limits alone: "go on with your work"
   * beside "finish now" says nothing (the review). Not between the notice
   * of a compaction and its turn's end (unless the threshold went up
   * meanwhile), where the last thing it reads is to end the turn: only the
   * last call comes then, for the run may work on.
   */
  runNote(agent: string): RunNote | null {
    const run = this.runOf(agent)
    if (!run) return null
    const cost = this.costNote(agent, run)
    const time = this.timeNote(agent, run)
    if (!cost.due && !time.due) return null
    const last = time.due && time.level === TIME_LAST
    if (!last && run.compact_state === RUN_TOLD && this.compactDue(agent))
      return null
    const stage = Math.max(cost.stage, time.stage)
    const said = (part: RunLimit, twice: boolean) =>
      part.stage < stage || twice ? part.facts : `${part.facts} ${part.advice}`
    return {
      header: [cost.due ? RUN_COST : [], time.due ? RUN_TIME : []]
        .flat()
        .join(", "),
      text: [
        cost.due ? said(cost, time.due && cost.advice === time.advice) : [],
        time.due ? said(time, false) : [],
      ]
        .flat()
        .join("\n\n"),
      last,
      knows: [
        cost.due ? cost.mark : run.cost_told,
        cost.due ? cost.cap : run.cost_cap,
        time.due ? time.level : run.time_told,
        time.due ? time.limit : run.time_limit,
      ],
    }
  }

  /*
   * Its cost (1.6.13; the owner, 2026-12-26: "job runs should know about
   * their spending as they go"): due at the highest mark that it passed
   * since it was last told, or when its cap is another now. Without it a
   * run learned its cost only when it asked, and that it had a cap when it
   * was stopped.
   */
  private costNote(
    agent: string,
    run: Run,
  ): RunLimit & { mark: number; cap: number } {
    const own = this.runOwn(agent)
    const spent = own?.usd ?? 0
    const cap = own?.run_usd ?? 0
    // (worked out, not counted up: a cap may be next to nothing)
    let mark = 0
    if (!cap) for (let m = RUN_COST_FROM; m <= spent; m *= 2) mark = m
    else if (spent < cap)
      mark =
        RUN_COST_MARKS.map((share) => share * cap)
          .filter((m) => m <= spent)
          .at(-1) ?? 0
    else {
      const past = Math.floor((spent / cap - 1) / RUN_COST_PAST)
      mark = cap * (1 + past * RUN_COST_PAST)
    }
    const knew = run.cost_cap ?? run.run_usd ?? 0
    const facts: string[] = []
    if (cap !== knew)
      facts.push(
        (cap
          ? `The cap of this run is ${usd(cap)} now`
          : "This run has no cap any more") +
          (knew ? ` (it was ${usd(knew)}).` : "."),
      )
    const stage = !cap
      ? 0
      : spent >= cap
        ? 2
        : mark >= RUN_COST_LATE * cap
          ? 1
          : 0
    facts.push(
      `This run has spent ${usd(spent)}` +
        (!cap
          ? ` so far${knew ? "" : " (it has no cap)"}.`
          : stage === 2
            ? `, past its cap of ${usd(cap)}.`
            : ` of its ${usd(cap)} cap ` +
              `(${Math.floor((spent / cap) * 100 + 1e-6)}%).`),
    )
    return {
      due: cap !== knew || mark > run.cost_told,
      stage,
      facts: facts.join(" "),
      advice: !cap
        ? RUN_ON
        : (this.bare(run) ? RUN_COST_ADVICE_BARE : RUN_COST_ADVICE)[stage],
      mark,
      cap,
    }
  }

  /*
   * Its time (1.6.14, run-time.ts): how far it is over, or another limit. A
   * note is read at the next step, and `finish` is a step of its own: a run
   * at work needs two of its usual steps to finish, one at rest one.
   */
  private timeNote(
    agent: string,
    run: Run,
  ): RunLimit & { level: number; limit: number } {
    const now = this.now()
    const limit = this.runLimit(run)
    const lead = this.pace.usual(agent) * (this.busy(agent) ? 2 : 1)
    const level = timeLevel(limit, now - run.started_at, lead)
    const knew = run.time_limit ?? run.timeout_ms ?? DEFAULT_TIMEOUT
    const tz = String(this.settings.value("server.timezone")) || "UTC"
    return {
      due: limit !== knew || level > run.time_told,
      stage: level === TIME_LAST ? 2 : level === TIME_LATE ? 1 : 0,
      facts: timeFacts(
        level,
        limit,
        stopHour(this.runEnds(run), now, tz),
        limit === knew ? undefined : knew,
      ),
      advice: timeAdvice(level, this.bare(run)),
      level,
      limit,
    }
  }

  /*
   * The runs that have something to be told: whose cost passed a mark (the
   * others are looked at again at their next step), and whose time did. A
   * note is no reason for a turn: but the last call is.
   */
  runsToTell(): string[] {
    const works = new Set(
      (
        this.db.query("SELECT id FROM runs WHERE state = 'running'").all() as {
          id: string
        }[]
      ).map((r) => r.id),
    )
    this.pace.keep(works)
    for (const id of [...this.spending]) {
      const run = this.runOf(id)
      if (!run || !this.costNote(id, run).due) this.spending.delete(id)
    }
    return [...works].filter((id) => {
      if (this.spending.has(id)) return true
      const time = this.timeNote(id, this.runOf(id)!)
      return time.due && (time.level === TIME_LAST || this.busy(id))
    })
  }

  // The note goes out; what the run knew before it and after it, for a note
  // that does not arrive.
  runNoted(agent: string, note: RunNote): (number | null)[] | null {
    const run = this.runOf(agent)
    if (!run) return null
    this.runKnows(agent, note.knows)
    return [
      run.cost_told,
      run.cost_cap,
      run.time_told,
      run.time_limit,
      ...note.knows,
    ]
  }

  // It did not: each part that no later note told is to be told again.
  runUnnoted(agent: string, told: unknown) {
    const run = this.runOf(agent)
    if (!Array.isArray(told) || !run) return
    const now = [run.cost_told, run.cost_cap, run.time_told, run.time_limit]
    // (two values: a note of 1.6.13, of its cost alone)
    const holds = (from: number) =>
      told.length < 8
        ? from + 2 <= told.length
        : told[from + 4] === now[from] && told[from + 5] === now[from + 1]
    this.runKnows(agent, [
      ...(holds(0) ? told.slice(0, 2) : now.slice(0, 2)),
      ...(holds(2) ? told.slice(2, 4) : now.slice(2, 4)),
    ] as RunKnows)
    this.spending.add(agent)
  }

  // A run's last call went with the conversation that was compacted: it
  // comes again (the review before 1.6.14).
  private lastAgain(agent: string) {
    this.db
      .query("UPDATE runs SET time_told = ? WHERE id = ? AND time_told = ?")
      .run(TIME_LATE, agent, TIME_LAST)
  }

  private runKnows(agent: string, knows: RunKnows) {
    this.db
      .query(
        "UPDATE runs SET cost_told = ?, cost_cap = ?, time_told = ?, " +
          "time_limit = ? WHERE id = ?",
      )
      .run(...knows, agent)
  }

  // Of an agent's spend, its runs' (today, in total).
  private runsSpend(agent: string): { today: number; total: number } {
    const r = this.db
      .query(
        `SELECT
           SUM(CASE WHEN c.day = ? THEN c.usd ELSE 0 END) AS today,
           SUM(c.usd) AS total
         FROM run_costs c JOIN runs r ON r.id = c.run_id
         WHERE r.bill_to = ?`,
      )
      .get(this.day(), agent) as any
    return { today: round(r?.today ?? 0), total: round(r?.total ?? 0) }
  }

  // An agent's spend over all days (a run's cost, which may cross midnight),
  // to a millionth of a dollar: kept past trims and an unregistering.
  total(agent: string): number {
    const usd =
      (
        this.db
          .query("SELECT usd FROM cost_totals WHERE agent_id = ?")
          .get(agent) as any
      )?.usd ?? 0
    return round(usd)
  }

  // Every ID that ever spent anything (some may be unregistered now).
  spenders(): string[] {
    return (
      this.db
        .query("SELECT agent_id FROM cost_totals ORDER BY agent_id")
        .all() as any[]
    ).map((r) => r.agent_id)
  }

  // Whether an ID has ever spent anything (it may be unregistered now).
  known(agent: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM cost_totals WHERE agent_id = ?")
      .get(agent)
  }

  // An agent's spend over its last `days` days, today included (calendar
  // days: a 25-hour day counts once).
  totalOver(agent: string, days: number): number {
    const from = dayBefore(this.day(), days - 1)
    const usd =
      (
        this.db
          .query(
            "SELECT SUM(usd) AS usd FROM costs WHERE agent_id = ? AND day >= ?",
          )
          .get(agent, from) as any
      )?.usd ?? 0
    return round(usd)
  }

  /*
   * An agent's last 7 days (the owner, 2026-11-09: the Costs tab's Last 7
   * Days), oldest first, today last, days without spend 0; up to 7: none
   * before its first day, none at all if it never spent.
   */
  week(agent: string): { day: string; usd: number }[] {
    const first = (
      this.db
        .query("SELECT first_day FROM cost_totals WHERE agent_id = ?")
        .get(agent) as any
    )?.first_day as string | undefined
    if (!first) return []
    const today = this.day()
    const spent = new Map(
      (
        this.db
          .query(
            "SELECT day, usd FROM costs WHERE agent_id = ? AND day >= ? " +
              "AND day <= ?",
          )
          .all(agent, dayBefore(today, 6), today) as any[]
      ).map((r) => [r.day as string, round(r.usd)] as const),
    )
    const week: { day: string; usd: number }[] = []
    for (let n = 6; n >= 0; n--) {
      const day = dayBefore(today, n)
      if (day >= first) week.push({ day, usd: spent.get(day) ?? 0 })
    }
    return week
  }

  // An agent's spend per day, newest first (the days server.history_days
  // keeps).
  days(agent: string): { day: string; usd: number; steps: number }[] {
    return (
      this.db
        .query(
          "SELECT day, usd, steps FROM costs WHERE agent_id = ? " +
            "ORDER BY day DESC",
        )
        .all(agent) as any[]
    ).map((r) => ({ day: r.day, usd: round(r.usd), steps: r.steps }))
  }

  today(agent: string): number {
    return (
      (
        this.db
          .query("SELECT usd FROM costs WHERE agent_id = ? AND day = ?")
          .get(agent, this.day()) as any
      )?.usd ?? 0
    )
  }

  private cap(agent: string): number | null {
    const v = this.values(agent)["agent.daily_usd"]
    return v === "off" || v === undefined || v === null ? null : Number(v)
  }

  /*
   * What the owner and the agent see (tier 0g): today, the total, the cap and
   * what is left of it today, the last step's context, the model's window,
   * the compaction threshold in tokens and the context's share of it (a
   * percentage to one decimal).
   */
  view(agent: string): CostView {
    const row = this.db
      .query("SELECT context_tokens, context_limit FROM agents WHERE id = ?")
      .get(agent) as any
    const today = round(this.today(agent))
    const cap = this.cap(agent)
    const context: number | null = row?.context_tokens ?? null
    const window: number | null = row?.context_limit ?? null
    const limit = this.limitOf(agent, window)
    const threshold = limit.at
    const runs = this.runsSpend(agent)
    return {
      today_usd: today,
      total_usd: this.total(agent),
      runs_today_usd: runs.today,
      runs_total_usd: runs.total,
      daily_usd:
        (this.values(agent)["agent.daily_usd"] as number | "off") ?? "off",
      left_usd: cap === null ? null : round(Math.max(0, cap - today)),
      context,
      context_limit: window,
      compact_at: threshold,
      // 1.6.0: the threshold is the cap of the model's learned window
      ...(limit.learned
        ? { compact_capped: true as const, learned_window: limit.learned }
        : {}),
      context_share:
        context === null || threshold === null || threshold <= 0
          ? null
          : Math.round((context / threshold) * 1000) / 10,
    }
  }

  /*
   * agent.compact_at in tokens for an agent whose model has this window: a
   * number, a share of the window (at most its "max N" when it has one: the
   * default is "50% max 500000"), or null (off); of a value with thresholds for
   * models, the one that holds for the agent's model. A share alone is that
   * share, not capped (the owner, 2026-11-08: "90%" of a 1,000,000 window is
   * 900,000). Without a known window a share is its max, or MAX_COMPACT (the
   * final review: a long session must not go without compaction for want of
   * it). An agent whose model just became another is not without one: until
   * the new model's window is said, the share is of the window it had
   * (1.4.1: a share with no max counted as MAX_COMPACT at once, and an
   * agent that held more was due for a compaction it was not to have).
   */
  threshold(agent: string, window: number | null): number | null {
    return this.limitOf(agent, window).at
  }

  /*
   * The threshold that holds for an agent (`at`; null: none), and the
   * learned window of its model when that caps it (`learned`; 1.6.0, "A
   * model's window, learned from what it refused": no threshold on a
   * model is above a share of the window it was learned to have,
   * whatever the setting says; a lower one stays, and off stays off).
   */
  private limitOf(
    agent: string,
    window: number | null,
  ): { at: number | null; learned?: number } {
    const model = (
      this.db.query("SELECT model FROM agents WHERE id = ?").get(agent) as {
        model: string | null
      } | null
    )?.model
    const at = this.setThreshold(agent, window, model)
    const learned = at === null ? null : this.windows?.capOf(model)
    return learned && at !== null && at > learned.cap
      ? { at: learned.cap, learned: learned.window }
      : { at }
  }

  // agent.compact_at in tokens, as the setting alone says it.
  private setThreshold(
    agent: string,
    window: number | null,
    model: string | null | undefined,
  ): number | null {
    const all = this.values(agent)["agent.compact_at"]
    if (all === undefined || all === null) return null
    /*
     * With thresholds for models (1.1.0-rc7), the one of the agent's model
     * now: the model of its own session's last step, or turn start.
     */
    const setting =
      typeof all === "string" && all.includes(",")
        ? compactFor(all, model)
        : all
    if (setting === "off") return null
    if (typeof setting === "number") return setting
    const m = /^(\d+)%(?:\s+max\s+(\d+))?$/.exec(String(setting))
    if (!m) return null
    const cap = m[2] ? Number(m[2]) : null
    const of = window || this.measured(agent)?.window
    if (!of) return cap ?? MAX_COMPACT
    const share = Math.floor((of * Number(m[1])) / 100)
    return cap === null ? share : Math.min(share, cap)
  }

  // A model step of an agent's session (the plugin's cost event): the
  // dollars it counted, or null for a step that did not count.
  step(agent: string, event: any): number | null {
    const amount = Number(event.usd)
    if (
      typeof event.usd !== "number" ||
      !Number.isFinite(amount) ||
      amount < 0 ||
      amount > MAX_STEP_USD
    )
      return null
    // a step already counted (its batch sent again after a lost reply, or a
    // restart) counts once; the IDs are kept with the history
    if (typeof event.step === "string" && event.step) {
      const fresh = this.db
        .query("INSERT OR IGNORE INTO cost_steps (step, at) VALUES (?, ?)")
        .run(event.step.slice(0, 200), this.now()).changes
      if (!fresh) return null
    }
    // a Subagent's step carries no context of the agent's own session
    const context =
      event.context === undefined || event.context === null
        ? Number.NaN
        : Number(event.context)
    const day = this.day()
    // a run's step: its own spend, and it counts for its bill_to (the owner,
    // 2026-11-09: once, in one row)
    const billTo = this.billTo(agent)
    if (billTo) this.spending.add(agent)
    if (billTo && !event.sub) this.pace.step(agent, this.now())
    if (billTo)
      this.db
        .query(
          `INSERT INTO run_costs (run_id, day, usd, steps) VALUES (?, ?, ?, 1)
           ON CONFLICT (run_id, day) DO UPDATE SET usd = usd + excluded.usd,
             steps = steps + 1`,
        )
        .run(agent, day, amount)
    const payer = billTo ?? agent
    this.db
      .query(
        `INSERT INTO costs (agent_id, day, usd, steps) VALUES (?, ?, ?, 1)
         ON CONFLICT (agent_id, day) DO UPDATE SET usd = usd + excluded.usd,
           steps = steps + 1`,
      )
      .run(payer, day, amount)
    this.db
      .query(
        `INSERT INTO cost_totals (agent_id, usd, steps, first_day)
         VALUES (?, ?, 1, ?)
         ON CONFLICT (agent_id) DO UPDATE SET usd = usd + excluded.usd,
           steps = steps + 1`,
      )
      .run(payer, amount, day)
    /*
     * 1.6.4 (the review before it): OpenCode said that the compaction
     * ended, and a step of the session's own comes. A compaction has no
     * step of its own, so this is work after it, in a turn whose start
     * nobody said (the compaction ran inside an execution that something
     * else started, or the start was missed): the compaction is done.
     */
    if (Number.isInteger(context) && context >= 0) this.turnStarted(agent)
    // the compaction's own step reads the old conversation: not the
    // context. One that waits behind the running turn (3, below) leaves
    // the turn's steps what they are
    const compacting =
      (
        this.db
          .query("SELECT compacting FROM agents WHERE id = ?")
          .get(agent) as any
      )?.compacting === 1
    // a step without the model's window keeps the last known one (the final
    // review: one such step had turned compaction off)
    if (Number.isInteger(context) && context >= 0 && !compacting) {
      /*
       * A window smaller than what the step held is wrong (1.4.1; the
       * owner, 2026-12-05: "why messages to ... state that
       * "agent.compact_at" is 100,000??": OpenCode's list said 200,000 for
       * a model of 1,000,000, and half of it compacted sessions at
       * 100,000). A session cannot hold more than its model's window: such
       * a window is not taken, and a known one that the step outgrew is
       * forgotten, so the setting's cap holds until a right one comes.
       */
      const said = windowOf(event.limit)
      const model = typeof event.model === "string" ? event.model.trim() : ""
      const was = this.db
        .query("SELECT model, context_limit FROM agents WHERE id = ?")
        .get(agent) as {
        model: string | null
        context_limit: number | null
      } | null
      let window = said
      // smaller than this step held, than another session on the model
      // holds, or than the model has ever taken (1.6.1): wrong
      const now = Math.max(context, this.heldOn(model))
      const took = Math.max(now, this.windows?.took(model) ?? 0)
      if (window !== null && window < took) {
        // what the model took before alone says so: History has it once
        if (window >= now) this.windows?.disbelieve(model, window, agent)
        window = null
      }
      // the window of the model the agent has is not lowered by a step: a
      // turn's start decides that (turnModel)
      const known =
        was && model && model === was.model ? was.context_limit : null
      if (window !== null && known !== null && window < known) window = null
      // another model than the agent had, and no window of its own taken:
      // the old model's window is not its window
      const other = !!was && !!model && model !== was.model
      this.db
        .query(
          "UPDATE agents SET context_tokens = ?, context_limit = CASE " +
            "WHEN ? IS NOT NULL THEN ? " +
            "WHEN ? THEN NULL " +
            "WHEN context_limit < ? THEN NULL " +
            "ELSE context_limit END WHERE id = ?",
        )
        .run(context, window, window, other ? 1 : 0, took, agent)
      // 1.6.13: whether a run's last compaction helped
      this.runMeasured(agent, context)
      // 1.6.4: a step of a turn that was told of its compaction
      this.db
        .query(
          "UPDATE agents SET compact_steps = compact_steps + 1 " +
            "WHERE id = ? AND compact_notified > 0",
        )
        .run(agent)
      // what the agent holds was measured on this model now
      if (model) this.keep(agent, "measured", null)
      // 1.6.0: the model takes that much (a learned window that is
      // smaller is forgotten)
      if (model) this.windows?.held(model, context, agent)
    }
    // the agent's model: its own session's last step (a Subagent's step,
    // with no context of the agent's, may run another model)
    this.noteModel(agent, event, Number.isInteger(context))
    this.warn(payer)
    return amount
  }

  /*
   * An agent's model and effort were set from outside its session (1.4.0):
   * by the recovery of a session whose effort is no longer offered, or by
   * the owner. The agent's views say them at once (its next step confirms
   * them, or corrects them, as ever); History has agent.model with who did
   * it (`more`: by, and what else belongs to it).
   */
  modelSet(
    agent: string,
    model: string,
    effort: string | null,
    more: Record<string, unknown> = {},
  ) {
    const was = this.db
      .query("SELECT model, effort, context_limit FROM agents WHERE id = ?")
      .get(agent) as {
      model: string | null
      effort: string | null
      context_limit: number | null
    } | null
    if (!was) return
    // another model: the last one's name is not its name, nor is its
    // window (1.4.1), and what the agent holds was measured on the last one
    this.db
      .query(
        "UPDATE agents SET model_name = CASE WHEN model IS ? " +
          "THEN model_name ELSE NULL END, context_limit = CASE " +
          "WHEN model IS ? THEN context_limit ELSE NULL END, " +
          "model = ?, effort = ? WHERE id = ?",
      )
      .run(model, model, model, effort, agent)
    if (was.model !== model) {
      this.move(agent, was.model, was.context_limit)
      this.keep(agent, "lowered", null)
    }
    if (!model.startsWith(`${ANSWERED_PROVIDER}/`))
      this.db
        .query(
          "UPDATE agents SET answered_model = NULL, " +
            "requested_model = NULL WHERE id = ?",
        )
        .run(agent)
    this.history.record("agent.model", {
      agent,
      data: {
        model,
        effort,
        was_model: was.model,
        was_effort: was.effort,
        ...more,
      },
    })
  }

  // An agent's model became another in OpenCode itself (1.5.0: the model
  // fallback forgets the home it remembered).
  onModelOutside: (agent: string) => void = () => {}

  // 1.6.0: the models' windows as they were learned from refusals
  // (windows.ts): they cap the thresholds, and each step says what its
  // model took.
  windows?: Windows

  /*
   * What a step, or a turn's start, says of a model: its name by its ID
   * for every model (a Subagent's too), and for the agent's own session its
   * model, that model's name and its effort. History says agent.model when
   * the agent's model or effort becomes another than the last one known
   * (1.1.0-rc7; not for its first model, and not for a run).
   */
  private noteModel(agent: string, event: any, own: boolean) {
    const model = typeof event.model === "string" ? event.model.trim() : ""
    // each model's name by its ID, from any step (a Subagent's too), for
    // the jobs' models (the owner, 2026-11-17): "" forgets it
    if (
      model &&
      model.length <= 200 &&
      typeof event.model_name === "string" &&
      event.model_name.trim().length <= 100
    ) {
      const name = event.model_name.trim()
      if (name)
        this.db
          .query(
            "INSERT INTO model_names (model, name) VALUES (?, ?) " +
              "ON CONFLICT(model) DO UPDATE SET name = excluded.name",
          )
          .run(model, name)
      else this.db.query("DELETE FROM model_names WHERE model = ?").run(model)
    }
    if (!own) return
    const was = this.db
      .query("SELECT model, effort FROM agents WHERE id = ?")
      .get(agent) as { model: string | null; effort: string | null } | null
    if (!was) return
    if (model && model.length <= 200) {
      /*
       * Another model: the last one's name is not its name. An agent that
       * leaves the claude-agent provider has no answering model any more.
       */
      this.db
        .query(
          "UPDATE agents SET model_name = CASE WHEN model IS ? " +
            "THEN model_name ELSE NULL END, model = ? WHERE id = ?",
        )
        .run(model, model, agent)
      if (!model.startsWith(`${ANSWERED_PROVIDER}/`))
        this.db
          .query(
            "UPDATE agents SET answered_model = NULL, " +
              "requested_model = NULL WHERE id = ?",
          )
          .run(agent)
      // its name as OpenCode's model list has it (the owner, 2026-11-17:
      // "Fable 5.2" for claude-agent/fable): "" says the list has none; a
      // step that does not say it keeps the name
      if (typeof event.model_name === "string") {
        const name = event.model_name.trim()
        if (name.length <= 100)
          this.db
            .query("UPDATE agents SET model_name = ? WHERE id = ?")
            .run(name || null, agent)
      }
    }
    // and its effort, the model's variant (the owner, 2026-11-17): "" says
    // the model runs with none; a step that does not say it keeps the last
    if (typeof event.effort === "string") {
      const effort = event.effort.trim()
      if (effort.length <= 100)
        this.db
          .query("UPDATE agents SET effort = ? WHERE id = ?")
          .run(effort || null, agent)
    }
    if (!was.model || this.billTo(agent)) return
    const now = this.db
      .query("SELECT model, effort FROM agents WHERE id = ?")
      .get(agent) as { model: string | null; effort: string | null }
    // 1.5.0: another model than the one known, set in OpenCode itself
    if (now.model !== was.model)
      try {
        this.onModelOutside(agent)
      } catch {}
    if (now.model !== was.model || now.effort !== was.effort)
      this.history.record("agent.model", {
        agent,
        data: {
          model: now.model,
          effort: now.effort,
          was_model: was.model,
          was_effort: was.effort,
        },
      })
  }

  /*
   * The agents whose model became another since the last step that said
   * what they hold (a turn's start said another model; the owner or the
   * recovery set it), with the model and the window they had at that step.
   * That context was measured on that model: it says nothing of another
   * one's window. And until the new model's window is said, a share is
   * still of that window (threshold). In the agent's row
   * (agents.measured) since 1.4.3: in memory before, it was lost at a
   * restart of the server and at a rename, and an unregistering left it.
   */
  private measured(
    agent: string,
  ): { on: string | null; window: number | null } | null {
    return this.kept(agent, "measured")
  }

  // What the agent's row keeps as JSON in a column; null: nothing, or
  // what is no object (a database edited by hand).
  private kept<T>(agent: string, column: "measured" | "lowered"): T | null {
    const row = this.db
      .query(`SELECT ${column} AS kept FROM agents WHERE id = ?`)
      .get(agent) as { kept: string | null } | null
    return parsed<T>(row?.kept)
  }

  private keep(agent: string, column: "measured" | "lowered", value: unknown) {
    this.db
      .query(`UPDATE agents SET ${column} = ? WHERE id = ?`)
      .run(value === null ? null : JSON.stringify(value), agent)
  }

  // The first change since the agent's last step says what it was measured
  // on: one more change before a step changes neither.
  private move(agent: string, on: string | null, window: number | null) {
    this.db
      .query("UPDATE agents SET measured = ? WHERE id = ? AND measured IS NULL")
      .run(JSON.stringify({ on, window }), agent)
  }

  /*
   * What an agent holds, when its steps on THIS model measured it: null
   * when it moved to the model since its last step (that context is
   * another model's), or holds nothing known.
   */
  contextOn(agent: string, model: string | null | undefined): number | null {
    if (!model) return null
    const row = this.db
      .query(
        "SELECT context_tokens AS n, measured FROM agents " +
          "WHERE id = ? AND model = ?",
      )
      .get(agent, model) as { n: number | null; measured: string | null } | null
    if (!row || row.n == null) return null
    const from = parsed<{ on: string | null }>(row.measured)
    return !from || from.on === model ? row.n : null
  }

  // The largest context that a session on this model holds now, on this
  // server, the agent's own too: the model's window is no smaller.
  heldOn(model: string): number {
    if (!model) return 0
    const rows = this.db
      .query(
        "SELECT context_tokens AS n, measured FROM agents WHERE model = ? " +
          "AND context_tokens IS NOT NULL ORDER BY context_tokens DESC",
      )
      .all(model) as { n: number; measured: string | null }[]
    const counts = (kept: string | null) => {
      const from = parsed<{ on: string | null }>(kept)
      return !from || from.on === model
    }
    return rows.find((row) => counts(row.measured))?.n ?? 0
  }

  // The smaller window a turn's start said for the model an agent has,
  // which was not taken, and when it first said it (agents.lowered since
  // 1.4.3: a restart of the server made the next saying the first again).
  private lowered(
    agent: string,
  ): { model: string; limit: number; at: number } | null {
    return this.kept(agent, "lowered")
  }

  /*
   * Whether the window a turn's start says is taken (1.4.1; the owner,
   * 2026-12-05: "why messages to ... state that "agent.compact_at" is
   * 100,000??"). OpenCode's list of models can be wrong at any turn's
   * start, and it said less than the truth. Not taken: a window smaller
   * than what a session of this server holds on the same model, this
   * agent's own too (it cannot be right); and, for the model the agent
   * already has, a window smaller than the known one on its first saying:
   * two starts in a row must say it, LOWER_AFTER_MS apart. A larger one,
   * and another model's that nothing refutes, are taken at once.
   */
  private windowHolds(agent: string, model: string, limit: number): boolean {
    const was = this.db
      .query(
        "SELECT model, context_limit, context_tokens FROM agents WHERE id = ?",
      )
      .get(agent) as {
      model: string | null
      context_limit: number | null
      context_tokens: number | null
    } | null
    // an agent that comes back to the model it was measured on, with no
    // step between: what it holds counts (heldOn has it when it did not
    // move)
    const own =
      this.measured(agent)?.on === model ? (was?.context_tokens ?? 0) : 0
    // what a session on the model holds now, or the largest context the
    // model has ever taken (1.6.1; the owner, 2026-12-19: "ok, for now impl
    // busy, 1, 3": a status said "of the model's 400,000" for a model that
    // had taken 762,626 tokens; what sessions hold NOW let the wrong
    // window back after every compaction)
    const now = Math.max(own, this.heldOn(model))
    if (limit < Math.max(now, this.windows?.took(model) ?? 0)) {
      if (limit >= now) this.windows?.disbelieve(model, limit, agent)
      this.keep(agent, "lowered", null)
      return false
    }
    const known = was && model === was.model ? was.context_limit : null
    if (known === null || limit >= known) {
      this.keep(agent, "lowered", null)
      return true
    }
    const before = this.lowered(agent)
    if (before?.model === model && before.limit === limit) {
      // said again too soon: the same wrong moment, perhaps
      if (this.now() - before.at < LOWER_AFTER_MS) return false
      this.keep(agent, "lowered", null)
      return true
    }
    this.keep(agent, "lowered", { model, limit, at: this.now() })
    return false
  }

  /*
   * A turn started, and its plugin said the session's model with it
   * (1.1.0-rc7; the owner's report of 2026-11-24: after a switch the page
   * showed the old model until the first step ended): the agent's model,
   * name, effort and window change as the turn begins. The context is a
   * step's to say.
   */
  turnModel(agent: string, event: any) {
    // a model that is none: nothing of the event is taken
    const model = typeof event?.model === "string" ? event.model.trim() : ""
    if (!model || model.length > 200) return
    const was = this.db
      .query("SELECT model, context_limit FROM agents WHERE id = ?")
      .get(agent) as {
      model: string | null
      context_limit: number | null
    } | null
    const other = !!was && model !== was.model
    const limit = windowOf(event.limit)
    if (limit !== null && this.windowHolds(agent, model, limit))
      this.db
        .query("UPDATE agents SET context_limit = ? WHERE id = ?")
        .run(limit, agent)
    // another model than the agent had, and no window of its own taken:
    // the old model's window is not its window
    else if (other)
      this.db
        .query("UPDATE agents SET context_limit = NULL WHERE id = ?")
        .run(agent)
    // and what the agent holds was measured on the old one
    if (was && other) this.move(agent, was.model, was.context_limit)
    this.noteModel(agent, event, true)
  }

  /*
   * Which model answered an agent's claude-agent session, and which was
   * asked for (1.1.0-rc7; the plugin reads them from the harness's
   * transcript when a turn ends). History says agent.model when the
   * answering model becomes another, or is not the one asked for.
   */
  answered(agent: string, model: unknown, requested: unknown) {
    const name = (v: unknown) =>
      typeof v === "string" && MODEL_NAME.test(v) ? v : null
    const answered = name(model)
    if (!answered) return
    const asked = name(requested)
    const was = this.db
      .query(
        "SELECT model, answered_model, requested_model FROM agents " +
          "WHERE id = ?",
      )
      .get(agent) as {
      model: string | null
      answered_model: string | null
      requested_model: string | null
    } | null
    // only an agent that is on that provider has an answering model (the
    // plugin says the session's model with each turn's start)
    if (!was?.model?.startsWith(`${ANSWERED_PROVIDER}/`)) return
    if (was.answered_model === answered && was.requested_model === asked) return
    this.db
      .query(
        "UPDATE agents SET answered_model = ?, requested_model = ? " +
          "WHERE id = ?",
      )
      .run(answered, asked, agent)
    const changed = !!was.answered_model && was.answered_model !== answered
    const differs = !!asked && asked !== answered
    if (
      changed ||
      (differs &&
        !(was.answered_model === answered && was.requested_model === asked))
    )
      this.history.record("agent.model", {
        agent,
        data: {
          answered,
          requested: asked,
          was_answered: was.answered_model,
        },
      })
  }

  // The notice at agent.cap_warn, once a day.
  private warn(agent: string) {
    const cap = this.cap(agent)
    if (cap === null || cap <= 0) return
    const share = parseFloat(String(this.values(agent)["agent.cap_warn"])) / 100
    const spent = this.today(agent)
    const day = this.day()
    const row = this.db
      .query("SELECT cap_warned FROM agents WHERE id = ?")
      .get(agent) as any
    if (spent < cap * share || row?.cap_warned === day || spent > cap) return
    this.db
      .query("UPDATE agents SET cap_warned = ? WHERE id = ?")
      .run(day, agent)
    this.history.record("cap.warned", {
      agent,
      data: { spent, cap },
    })
    try {
      this.notify({
        agent,
        subject: "cost warning",
        text:
          `You have spent ${usd(spent)} today of your daily cap of ` +
          `${usd(cap)} (agent.cap_warn ` +
          `${this.values(agent)["agent.cap_warn"]}). Past the ` +
          "cap you are paused after your turn until tomorrow (in the " +
          "server's zone) or until the owner raises it. Finish what " +
          "matters, and keep your state in files.",
      })
    } catch {}
  }

  /*
   * A turn ended: past the cap, the agent is paused, once a day (the owner's
   * resume holds for the rest of the day: cap_override). A run's turn: the
   * agent it counts for is paused once no turn of its own runs (the owner,
   * 2026-11-09: its runs' spend counts toward its cap).
   */
  turnEnded(agent: string, outcome = "succeeded") {
    const row = this.db
      .query(
        "SELECT compacting, compact_instruction, compact_forced " +
          "FROM agents WHERE id = ?",
      )
      .get(agent) as any
    /*
     * The turn that ended is the compaction's only when OpenCode took the
     * compaction (its instruction was done); one it could not do, or has not
     * answered yet, leaves this turn someone else's (the review before
     * 1.0.0: "compaction done" came after the owner's own turn).
     */
    const took = row?.compact_instruction
      ? this.instruction(row.compact_instruction)
      : undefined
    /*
     * 1.6.4: a compaction that went INTO the running turn is done by
     * OpenCode's word, not by a turn's end: this turn may have ended
     * before OpenCode took the compaction in, which then runs after it,
     * an execution of its own. From here it is an ordinary one: OpenCode's
     * word ends it, or its own turn's end. A plugin from before 1.6.4
     * queues it (its answer says so) and reports no end: OpenCode ran it
     * as this turn ended, and this end is its end.
     */
    let waits = false
    // (one that the plugin refused stays as it is: the next tick fails it
    // as a forced one, with the owner's alert; the review before 1.6.4)
    if (
      row?.compacting === 1 &&
      row.compact_forced &&
      !(took?.acked && !took.ok)
    ) {
      this.db
        .query("UPDATE agents SET compact_forced = 0 WHERE id = ?")
        .run(agent)
      waits = !took?.acked || (took.result as any)?.delivery === "steer"
      /*
       * The session is held for it, as for a compaction that goes out
       * between turns: what waits goes after it, with "compaction done"
       * (the review before 1.6.4: a waiting wake went first, the
       * compaction's end found nothing out, and "compaction done" was
       * lost). A turn that did not succeed left the compaction in
       * OpenCode's queue: nothing is held for that. A compaction that
       * starts no turn frees the session after the no-turn wait.
       */
      if (waits && outcome === "succeeded")
        this.db
          .query(
            "UPDATE sessions SET busy = 1, inject_pending_at = ? WHERE id = " +
              "(SELECT session_id FROM agents WHERE id = ?)",
          )
          .run(this.now(), agent)
    }
    // OpenCode said that it ended (1.6.4), or its instruction was done
    const said = row?.compacting === 2
    const compacting =
      !waits &&
      (said || (!!row?.compacting && (!row.compact_instruction || !!took?.ok)))
    // one that waited behind this turn (3) ran as the turn ended: what
    // the turn's steps measured meanwhile is the context from before it
    if (compacting && row?.compacting === 3)
      this.db
        .query(
          "UPDATE agents SET context_tokens = NULL, compact_notified = 0, " +
            "compact_steps = 0 WHERE id = ?",
        )
        .run(agent)
    // the compaction's turn is over: steps count as the context again
    if (!waits && (compacting || !row?.compact_instruction))
      this.injected(agent)
    if (compacting && (said || outcome === "succeeded")) this.compactDone(agent)
    const billTo = this.billTo(agent)
    if (billTo) {
      if (!billTo.startsWith("job:") && !this.busy(billTo))
        this.capCheck(billTo)
      return
    }
    this.capCheck(agent)
  }

  private capCheck(agent: string) {
    const cap = this.cap(agent)
    if (cap === null) return
    const spent = this.today(agent)
    if (spent <= cap) return
    const row = this.db
      .query("SELECT paused, cap_day, cap_override FROM agents WHERE id = ?")
      .get(agent) as any
    const day = this.day()
    if (!row || row.paused || row.cap_override === day) return
    this.db
      .query("UPDATE agents SET paused = 'cap', cap_day = ? WHERE id = ?")
      .run(day, agent)
    this.history.record("cap.reached", { agent, data: { spent, cap } })
    this.onCapPause(agent)
    this.inbox.open("alert", {
      agent,
      title: `${agent} reached its daily cap (${usd(spent)} of ${usd(cap)})`,
      body:
        "It is paused until tomorrow (the server's zone), or until you " +
        "raise agent.daily_usd or resume it.",
    })
  }

  /*
   * Whether an agent's turn has to end for a cap to act (1.9.0): it is past
   * its daily cap (its payer, for a run) and the owner has not resumed it
   * for today, or it is a run past its own.
   */
  overCap(agent: string): boolean {
    const payer = this.billTo(agent) ?? agent
    const cap = payer.startsWith("job:") ? null : this.cap(payer)
    if (cap !== null && this.today(payer) > cap) {
      const row = this.db
        .query("SELECT cap_override FROM agents WHERE id = ?")
        .get(payer) as { cap_override: string | null } | null
      if (row && row.cap_override !== this.day()) return true
    }
    const run = this.runWorking(agent)
    return !!run && run.run_usd !== null && run.usd > run.run_usd
  }

  // A cap's pause ends with a new day or a higher cap.
  tick() {
    for (const row of this.db
      .query("SELECT id, cap_day FROM agents WHERE paused = 'cap'")
      .all() as any[]) {
      const cap = this.cap(row.id)
      if (
        row.cap_day !== this.day() ||
        cap === null ||
        this.today(row.id) <= cap
      ) {
        this.db
          .query("UPDATE agents SET paused = '', cap_day = NULL WHERE id = ?")
          .run(row.id)
        this.history.record("cap.lifted", { agent: row.id })
      }
    }
  }

  /*
   * Whether a session should be compacted before its next injection: it
   * asked, or its last step's context passed agent.compact_at.
   */
  compactDue(agent: string): CompactDue | null {
    const row = this.db
      .query(
        "SELECT context_tokens, context_limit, compact_wanted, compacting, " +
          "compact_notified, compact_steps FROM agents WHERE id = ?",
      )
      .get(agent) as any
    if (!row) return null
    // a compaction went out and no injection since
    if (row.compacting) return null
    if (row.compact_wanted)
      return { context: row.context_tokens ?? 0, limit: 0, notified: true }
    const context = row.context_tokens
    const holds = this.limitOf(agent, row.context_limit ?? null)
    const limit = holds.at
    if (context === null || context === undefined || limit === null) {
      this.forgetNotice(agent, row)
      return null
    }
    if (context <= limit) {
      // below the threshold again (a raised agent.compact_at): the notice is
      // void
      this.forgetNotice(agent, row)
      return null
    }
    // 1.6.13: a run that compactions do not help is not told of more
    if ((this.runOf(agent)?.compact_fails ?? 0) >= RUN_COMPACT_FAILS) {
      this.forgetNotice(agent, row)
      return null
    }
    return {
      context,
      limit,
      notified: row.compact_notified > 0,
      ...(holds.learned ? { learned: holds.learned } : {}),
    }
  }

  private forgetNotice(agent: string, row: any) {
    if (row.compact_notified || row.compact_steps)
      this.db
        .query(
          "UPDATE agents SET compact_notified = 0, compact_steps = 0 " +
            "WHERE id = ?",
        )
        .run(agent)
  }

  /*
   * 1.6.4 (the owner, 2026-12-22: "repeat 3 times, forcefully compact
   * after"): what an agent whose turn goes on past the threshold after its
   * notice gets now. Nothing until NOTICE_STEPS steps of its own session
   * came since the last notice; then the notice again, NOTICE_REPEATS
   * times; after the last, the compaction by force. Close to the model's
   * window (within NEAR_WINDOW of the smaller of what OpenCode lists and
   * what was learned from a refusal) every step counts. Not for a
   * compaction the agent asked for, and not below the threshold again.
   */
  compactAgain(agent: string): CompactAgain | null {
    const row = this.db
      .query(
        "SELECT compact_notified, compact_steps, context_limit, model " +
          "FROM agents WHERE id = ?",
      )
      .get(agent) as any
    if (!row?.compact_notified) return null
    const due = this.compactDue(agent)
    if (!due || due.limit <= 0 || !due.notified) return null
    const windows = [
      row.context_limit,
      this.windows?.capOf(row.model)?.window,
    ].filter((w): w is number => typeof w === "number" && w > 0)
    const near =
      windows.length > 0 &&
      due.context >= Math.min(...windows) * (1 - NEAR_WINDOW)
    if (row.compact_steps < (near ? 1 : NOTICE_STEPS)) return null
    return {
      kind: row.compact_notified > NOTICE_REPEATS ? "force" : "repeat",
      n: row.compact_notified,
      due,
      near,
    }
  }

  /*
   * Tier 0g (the owner, 2026-11-08): the prompt that says a compaction comes
   * next, so the agent brings its work to a stable state first. The
   * compaction goes when the turn it starts ends.
   */
  compactNotice(
    due: CompactDue,
    agent: string,
  ): { header: string; text: string } {
    const n = (x: number) => x.toLocaleString("en-US")
    return {
      header: "compaction next",
      text:
        `Your session's context is ${n(due.context)} tokens, past its ` +
        `compaction threshold of ${n(due.limit)} ` +
        // 1.6.0: which threshold that is, when the setting allows more
        `${this.thresholdSaid(due)}. ` +
        "When this " +
        "turn ends, Autocode compacts this session: a summary replaces the " +
        "conversation so far. Before you end this turn, bring your work to a " +
        "stable state (finish or pause the step you are in; nothing half " +
        "done) and write down in files what you need to go on: the task, " +
        "where you are, decisions, open points and where your notes are. " +
        'After the compaction, "compaction done" tells you to go on, and ' +
        "what waits for you comes with it. " +
        // 1.6.4
        "If this turn goes on instead, Autocode tells you again, three " +
        "times, and then compacts the session in the middle of the turn." +
        this.runFinish(agent),
    }
  }

  // What a run is told with it: to finish first, if it can.
  private runFinish(agent: string): string {
    const run = this.runOf(agent)
    if (!run) return ""
    return ` ${this.bare(run) ? RUN_FINISH_BARE : RUN_FINISH}`
  }

  // Which threshold a notice names (1.6.0: the learned window's, when the
  // setting allows more).
  private thresholdSaid(due: CompactDue): string {
    const n = (x: number) => x.toLocaleString("en-US")
    return due.learned
      ? `(${LEARNED_SHARE * 100}% of the ${n(due.learned)} tokens ` +
          "that your model takes, as Autocode learned from a refusal; " +
          "agent.compact_at allows more)"
      : "(agent.compact_at)"
  }

  /*
   * 1.6.4: the notice again, for a turn that goes on past the threshold
   * (the owner, 2026-12-22: "repeat 3 times, forcefully compact after").
   */
  compactRepeat(
    again: CompactAgain,
    agent: string,
  ): { header: string; text: string } {
    const n = (x: number) => x.toLocaleString("en-US")
    const left = NOTICE_REPEATS - again.n
    return {
      header: `compaction next, again (${again.n} of ${NOTICE_REPEATS})`,
      text:
        `Your session's context is now ${n(again.due.context)} tokens, ` +
        `past its compaction threshold of ${n(again.due.limit)} ` +
        `${this.thresholdSaid(again.due)}. You were told that Autocode ` +
        "compacts this session when this turn ends, and the turn still " +
        "runs. End it now: write down in files what you need to go on " +
        "(the task, where you are, decisions, open points and where your " +
        "notes are), then stop. A wake or a message brings you back, and " +
        '"compaction done" tells you to go on. ' +
        (left > 0
          ? `Autocode says this ${left} more time${left === 1 ? "" : "s"} ` +
            (again.near
              ? "(at every step, as the context is close to your model's " +
                "window)"
              : `(every ${NOTICE_STEPS} steps)`) +
            "; then it compacts the session in the middle of the turn."
          : "This is the last time: if the turn still runs " +
            (again.near
              ? "at your next step"
              : `${NOTICE_STEPS} steps from now`) +
            ", Autocode compacts the session in the middle of it.") +
        this.runFinish(agent),
    }
  }

  // The notice went out; `again`: which repeat it was (1.6.4).
  compactNoticed(agent: string, due: CompactDue, steer = false, again = 0) {
    // the notices of this pass, and no step since the last
    this.db
      .query(
        "UPDATE agents SET compact_notified = ?, compact_steps = 0 " +
          "WHERE id = ?",
      )
      .run(again + 1, agent)
    this.runState(agent, RUN_TOLD)
    this.history.record("session.compact.noticed", {
      agent,
      data: {
        context: due.context,
        limit: due.limit,
        // into a running turn (the owner, 2026-11-09)
        ...(steer ? { steer: true } : {}),
        ...(again ? { again } : {}),
      },
    })
  }

  /*
   * A compaction went out: the context starts over; until the next injection
   * no other compaction comes, and the compaction's own steps (which read the
   * whole old conversation) do not count as the context.
   */
  compacted(
    agent: string,
    due: CompactDue,
    instruction: string,
    // 1.6.4: it went into the running turn (the turn went on past the
    // threshold after its notices)
    forced = false,
  ) {
    this.db
      .query(
        "UPDATE agents SET compact_wanted = 0, context_tokens = NULL, " +
          "compacting = 1, compact_notified = 0, compact_steps = 0, " +
          "compact_instruction = ?, compact_asked = ?, compact_forced = ? " +
          "WHERE id = ?",
      )
      // one the agent asked for has no threshold (compactDue)
      .run(instruction, due.limit === 0 ? 1 : 0, forced ? 1 : 0, agent)
    this.db
      .query(
        "UPDATE runs SET compact_since = 0 WHERE id = ? AND state = 'running'",
      )
      .run(agent)
    this.history.record("session.compacted", {
      agent,
      data: {
        context: due.context,
        limit: due.limit,
        ...(forced ? { forced: true } : {}),
      },
    })
  }

  /*
   * The owner, 2026-11-17: "after compaction, we will be sending 'compaction
   * done, complete planned steps if any' so sessions dont stop if there are
   * things to do": a notice of Autocode's, so it goes first, with what waits.
   */
  private compactDone(agent: string, forced = false) {
    this.history.record("session.compact.done", {
      agent,
      ...(forced ? { data: { forced: true } } : {}),
    })
    // (how a run ends then goes with the prompt: runWord)
    const run = this.runOf(agent)
    if (run) this.runState(agent, RUN_HELD)
    if (run) this.lastAgain(agent)
    const over = run ? "" : " If nothing is left to do, end your turn."
    try {
      this.notify({
        agent,
        subject: "compaction done",
        text: forced
          ? // 1.6.4: it went into the turn, which goes on
            "Autocode compacted this session in the middle of your turn: " +
            "the turn went on past its compaction threshold after four " +
            "notices. A summary now stands for the conversation before " +
            "it. Go on with what you were doing: first read the notes you " +
            `wrote down (the task, where you are, what comes next).${over}`
          : "Autocode compacted this session: a summary now stands for the " +
            "conversation before it. If work was planned or in progress, " +
            "carry on with the steps that are left, without waiting to be " +
            "asked: first read the notes you wrote down (the task, where " +
            `you are, what comes next).${over}`,
      })
    } catch {}
  }

  /*
   * 1.6.4 (the owner, 2026-12-22: "how did gaming master's context grow to
   * 600+k?"): OpenCode said that a compaction of the agent's session ended
   * (`ok`) or failed. Through 1.6.3 a compaction was over when its turn
   * ended; OpenCode runs a prompt that was typed during the compaction in
   * the same execution, and that whole turn was taken for the compaction.
   *
   * Only a compaction of Autocode's that is out counts, and only its own
   * input (the ID that OpenCode gave the plugin for it): the owner's own
   * compaction and OpenCode's own change nothing here. One that failed is
   * failed at once: OpenCode ends its execution as succeeded. One that
   * went into a running turn is done now. Any other is done when its turn
   * ends, or as the turn starts that follows it in the same execution
   * (compacting 2 until then).
   */
  compactionEnded(agent: string, ok: boolean, error?: string, input?: string) {
    const row = this.db
      .query(
        "SELECT compacting, compact_instruction, compact_forced " +
          "FROM agents WHERE id = ?",
      )
      .get(agent) as any
    if (!row?.compacting || !row.compact_instruction) return
    const mine = (this.instruction(row.compact_instruction)?.result as any)?.id
    if (input && typeof mine === "string" && mine && mine !== input) return
    if (!ok) {
      this.compactFailed(agent, error || "failed")
      return
    }
    if (row.compact_forced) {
      this.injected(agent)
      this.compactDone(agent, true)
      return
    }
    this.db.query("UPDATE agents SET compacting = 2 WHERE id = ?").run(agent)
  }

  /*
   * 1.6.4 (the review before it): the plugin answered a compaction that
   * was to go INTO the running turn, and OpenCode queued it (`delivery`
   * is not "steer": a plugin from before 1.6.4, which knows no steered
   * compaction and reports no end of one). It waits behind the turn, and
   * OpenCode runs it when the turn has no more steps. Until then the turn
   * is measured and told as it was before (compacting 3: no second
   * compaction, no notice; its steps count, messages go in); the turn's
   * end is its end.
   */
  compactTaken(agent: string, result: unknown) {
    if ((result as any)?.delivery === "steer") return
    this.db
      .query(
        "UPDATE agents SET compacting = 3, compact_forced = 0 " +
          "WHERE id = ? AND compacting = 1 AND compact_forced = 1",
      )
      .run(agent)
  }

  /*
   * 1.6.4: a turn started. In the execution of a compaction that OpenCode
   * said ended, it is the turn of the input that came during the
   * compaction: the compaction is done, and this turn is an ordinary one.
   */
  turnStarted(agent: string) {
    if (this.billTo(agent)) this.pace.started(agent, this.now())
    const row = this.db
      .query("SELECT compacting FROM agents WHERE id = ?")
      .get(agent) as any
    if (row?.compacting !== 2) return
    this.injected(agent)
    this.compactDone(agent)
  }

  /*
   * The compaction that is out could not be done (OpenCode said so, or its
   * instruction was lost): nothing was compacted. One that came by the
   * threshold comes again after the next turn that passes it; an agent that
   * asked for one is told, so that it can ask again.
   */
  compactFailed(agent: string, error: string) {
    const row = this.db
      .query("SELECT compact_asked, compact_forced FROM agents WHERE id = ?")
      .get(agent) as any
    this.injected(agent)
    // 1.6.13: a run that ended its turn for it is told, else nothing brings
    // it on (one whose turn runs goes on by itself)
    const run = this.runOf(agent)?.compact_state === RUN_HELD
    this.history.record("session.compact.failed", {
      agent,
      data: { error, ...(row?.compact_forced ? { forced: true } : {}) },
    })
    /*
     * 1.6.4: one that went into a running turn: the owner is told, once
     * while that alert is open (the turn goes on with its whole context,
     * and is told again from its next step). Not when OpenCode found
     * nothing to compact: a compaction ran a moment ago.
     */
    const title = `Agent ${agent}: its forced compaction failed`
    if (
      row?.compact_forced &&
      !/compaction\.unavailable|nothing to compact/i.test(error) &&
      !this.db
        .query(
          "SELECT 1 FROM inbox WHERE kind = 'alert' AND agent_id = ? " +
            "AND title = ? AND closed_at IS NULL",
        )
        .get(agent, title)
    )
      this.inbox.open("alert", {
        agent,
        title,
        body:
          "Its turn went on past its compaction threshold after four " +
          "notices, and the compaction that Autocode put into the turn " +
          `failed. OpenCode said: ${error}. Its context is as it was. ` +
          "Autocode tells the agent again and tries once more after four " +
          "more notices. A step that its model refuses as too long is " +
          "recovered by a compaction and a retry (agent.overflow_recovery).",
      })
    if (!row?.compact_asked && !run) return
    try {
      this.notify({
        agent,
        subject: "compaction failed",
        text:
          `Autocode could not compact this session (${error}). Nothing ` +
          "changed." +
          (row?.compact_asked
            ? " Ask again with autocode_me action=compact if you still " +
              "want it."
            : "") +
          (run ? " Go on with your work." : ""),
      })
    } catch {}
  }

  // The agents whose compaction is out, with its instruction.
  compactsOut(): { id: string; instruction: string }[] {
    return this.db
      .query(
        "SELECT id, compact_instruction AS instruction FROM agents " +
          "WHERE compact_instruction IS NOT NULL",
      )
      .all() as { id: string; instruction: string }[]
  }

  // The run of a job that works under this ID (1.6.13).
  private runOf(agent: string): Run | null {
    return this.db
      .query(
        "SELECT r.job, COALESCE((SELECT a.model FROM agents a " +
          "WHERE a.id = r.id), r.model) AS model, r.model AS first_model, " +
          "r.bare AS told_bare, COALESCE((SELECT s.host_id FROM sessions s " +
          "WHERE s.id = r.session_id), r.spawn_host) AS host, " +
          "r.compact_state, r.compact_since, r.compact_fails, " +
          "r.cost_told, r.cost_cap, r.run_usd, r.time_told, r.time_limit, " +
          `r.timeout_ms, r.started_at, ${RUN_LIMIT} AS limit_now, r.result ` +
          "FROM runs r WHERE r.id = ? AND r.state = 'running'",
      )
      .get(agent) as Run | null
  }

  private runState(agent: string, state: number) {
    this.db
      .query(
        "UPDATE runs SET compact_state = ? WHERE id = ? " +
          "AND state = 'running' AND compact_state != ?",
      )
      .run(state, agent, state)
  }

  /*
   * A turn of an agent ended: whether it is a run that goes on for its
   * compaction (1.6.13). `worked`: the turn ended well and was more than a
   * compaction. (What a prompt said how it goes on stays said when that turn
   * fails: it is in the conversation.) Through 1.6.12 "State saved" was the
   * run's result, as nothing else held it open.
   */
  runHeld(agent: string, worked: boolean): boolean {
    const state = this.runOf(agent)?.compact_state
    if (!state) return false
    if (worked && state === RUN_TOLD) this.runState(agent, RUN_HELD)
    return state !== RUN_SAID
  }

  // The notice of the compaction never reached the run (delivery): nobody
  // told it to stop, and its reply is its result.
  runUntold(agent: string) {
    this.db
      .query(
        "UPDATE agents SET compact_notified = 0, compact_steps = 0 " +
          "WHERE id = ?",
      )
      .run(agent)
    this.runState(agent, 0)
  }

  // A run was told of a compaction, and it still works in that turn.
  runTold(agent: string): boolean {
    return this.runOf(agent)?.compact_state === RUN_TOLD
  }

  // The first notice of a compaction did not arrive: it was told of nothing.
  runNotTold(agent: string) {
    if (this.runTold(agent)) this.runState(agent, 0)
  }

  // Its session is compacted another way (a blocked reply, a context that is
  // too long: retries.ts): not the one it was told of, and what a prompt said
  // how it goes on goes with the conversation, as does a reply that it gave
  // before (it waits for a command): the retry says both again. The context
  // measured is the one from before.
  runRecovers(agent: string) {
    const run = this.runOf(agent)
    if (!run) return
    this.db
      .query(
        "UPDATE agents SET context_tokens = NULL, compact_wanted = 0, " +
          "compact_notified = 0, compact_steps = 0 WHERE id = ?",
      )
      .run(agent)
    this.lastAgain(agent)
    this.runNotTold(agent)
    if (run.result) this.runState(agent, RUN_HELD)
    else this.runUnsaid(agent)
  }

  /*
   * What the first prompt to a run says that ended its turn for a compaction
   * and has heard nothing since: how it ends, and what it said last, which
   * the compaction may have taken from it. Not while that is still to come:
   * the run was told that it goes on after it.
   */
  runWord(agent: string): string | null {
    const run = this.runOf(agent)
    if (run?.compact_state !== RUN_HELD || this.compactDue(agent)) return null
    const over = this.bare(run) ? RUN_OVER_BARE : RUN_OVER
    return run.result
      ? `${over} Your last reply was:\n${quote(run.result)}`
      : over
  }

  runSaid(agent: string) {
    this.runState(agent, RUN_SAID)
  }

  // That prompt did not arrive, or started no turn: the next one says it.
  runUnsaid(agent: string) {
    this.db
      .query(
        "UPDATE runs SET compact_state = ? WHERE id = ? " +
          "AND state = 'running' AND compact_state = ?",
      )
      .run(RUN_HELD, agent, RUN_SAID)
  }

  /*
   * The runs that ended their turn for a compaction and are at rest, with
   * nothing on its way that would bring them on: the threshold was raised
   * meanwhile, the context fell below it, the compaction was interrupted.
   */
  runsLeft(): string[] {
    return (
      this.db
        .query(
          "SELECT r.id FROM runs r " +
            "JOIN agents a ON a.id = r.id " +
            "JOIN sessions s ON s.id = a.session_id " +
            "JOIN hosts h ON h.id = s.host_id " +
            "WHERE r.state = 'running' AND r.compact_state = ? " +
            "AND a.compacting = 0 AND a.paused = '' AND a.error IS NULL " +
            "AND a.cut_at IS NULL AND s.busy = 0 AND h.online = 1 " +
            "AND NOT EXISTS (SELECT 1 FROM queue q WHERE q.agent_id = r.id)",
        )
        .all(RUN_HELD) as { id: string }[]
    )
      .map((r) => r.id)
      .filter((id) => !this.compactDue(id))
  }

  runGoesOn(agent: string) {
    try {
      this.notify({
        agent,
        subject: "compaction not needed",
        text:
          "Autocode does not compact this session now, though you ended your " +
          "turn for it. Go on with your work.",
      })
    } catch {}
  }

  /*
   * The runs whose compaction went out and that are at rest since `after`
   * ms: OpenCode started none, or restarted before it did. Nothing else
   * would bring them on. (Not one that the plugin has yet to fetch, or has
   * just fetched.)
   */
  runsUncompacted(after: number): string[] {
    const before = this.now() - after
    return (
      this.db
        .query(
          "SELECT a.id FROM agents a " +
            "JOIN runs r ON r.id = a.id AND r.state = 'running' " +
            "JOIN sessions s ON s.id = a.session_id " +
            "JOIN hosts h ON h.id = s.host_id " +
            "LEFT JOIN instructions i ON i.id = a.compact_instruction " +
            "WHERE a.compacting > 0 AND s.busy = 0 AND h.online = 1 " +
            "AND s.idle_since < ? AND (i.id IS NULL OR i.acked_at < ?)",
        )
        .all(before, before) as { id: string }[]
    ).map((r) => r.id)
  }

  /*
   * A run's step after a compaction went out: past its threshold again
   * within RUN_HELPED_STEPS, the compaction did not help (it failed, or what
   * the run needs to go on is more than that). Three in a row, and it is
   * compacted no more: it would only save its state for ever.
   */
  private runMeasured(agent: string, context: number) {
    const run = this.runOf(agent)
    if (!run || run.compact_since === null) return
    const row = this.db
      .query("SELECT context_limit FROM agents WHERE id = ?")
      .get(agent) as { context_limit: number | null }
    const limit = this.limitOf(agent, row.context_limit).at
    const past = limit !== null && context > limit
    const steps = run.compact_since + 1
    const over = past || steps >= RUN_HELPED_STEPS
    const fails = past ? run.compact_fails + 1 : over ? 0 : run.compact_fails
    this.db
      .query(
        "UPDATE runs SET compact_since = ?, compact_fails = ? WHERE id = ?",
      )
      .run(over ? null : steps, fails, agent)
    if (!past) return
    if (fails !== RUN_COMPACT_FAILS) return
    const title = `Job ${run.job}: a run is compacted no more`
    this.history.record("session.compact.stopped", {
      agent,
      data: { context, limit, times: fails },
    })
    if (
      this.db
        .query("SELECT 1 FROM inbox WHERE title = ? AND closed_at IS NULL")
        .get(title)
    )
      return
    const n = (x: number) => x.toLocaleString("en-US")
    this.inbox.open("alert", {
      agent,
      title,
      body:
        `Run ${agent} was past its compaction threshold of ${n(limit ?? 0)} ` +
        `tokens (agent.compact_at) again within ${RUN_HELPED_STEPS} steps ` +
        `of a compaction, ${fails} times in a row; now with ${n(context)}. ` +
        "What it needs to go on is more than that, or its compactions fail " +
        "(History: session.compact.failed). It works on without one. " +
        "For its job's next runs, set a higher threshold: autocode settings " +
        `set agent.compact_at VALUE --match '${run.job}:*' --first`,
    })
  }

  // autocode_me compact: after the current turn.
  wantCompact(agent: string) {
    this.db
      .query("UPDATE agents SET compact_wanted = 1 WHERE id = ?")
      .run(agent)
    this.runState(agent, RUN_TOLD)
    this.history.record("session.compact.asked", { agent })
  }

  /*
   * An injection went out, or a turn ended (the compaction's own, the first
   * after it): the context counts again and compactions may come again.
   */
  injected(agent: string) {
    this.db
      .query(
        "UPDATE agents SET compacting = 0, compact_instruction = NULL, " +
          "compact_asked = 0, compact_forced = 0 WHERE id = ?",
      )
      .run(agent)
  }

  // The daily cap paused an agent (set by the server: OpenCode's
  // automations aimed at its session are paused with it, 1.4.0).
  onCapPause: (agent: string) => void = () => {}

  // How the host answered an instruction (set by the server: hosts).
  instruction: (
    id: string,
  ) =>
    | { acked: boolean; ok: boolean; error: string | null; result?: unknown }
    | undefined = () => undefined

  /*
   * A turn ended: a cut found at the hello just before was no cut (the
   * plugin's outbox held its end); the cap's pause. A turn started before
   * the resume prompt went: the cut turn goes on already (OpenCode resumed
   * it itself).
   */
  uncut(agent: string) {
    const row = this.db
      .query("SELECT cut_at FROM agents WHERE id = ?")
      .get(agent) as any
    if (!row?.cut_at) return
    this.db.query("UPDATE agents SET cut_at = NULL WHERE id = ?").run(agent)
    this.history.record("turn.uncut", { agent })
  }

  // A turn that was running when its OpenCode went away; or (1.6.13) a run
  // that waited for `commands` of its own, which ended with that OpenCode.
  cut(agent: string, commands = 0) {
    this.db
      .query("UPDATE agents SET cut_at = ? WHERE id = ?")
      .run(this.now(), agent)
    this.history.record("turn.cut", {
      agent,
      ...(commands ? { data: { commands } } : {}),
    })
  }

  // A run whose commands ended with their OpenCode, and which has not been
  // told (1.6.13; jobs.commandsLost).
  commandsLost(agent: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM runs WHERE id = ? AND state = 'running' " +
          "AND waits_lost IS NOT NULL",
      )
      .get(agent)
  }

  /*
   * A cut found less than RESUME_WAIT_MS ago: OpenCode may be resuming the
   * turn itself (its background service does, as it starts: 2.3.0 and
   * 2.4.5, after a restart and after a power cut; a plain `opencode
   * serve` never does); a turn that starts in the session takes the cut
   * back (uncut), and nothing goes to the agent meanwhile.
   * A start that is not heard in that time is the plugin's to catch
   * (1.4.3): it does not type the resume prompt into a session that works.
   */
  cutFresh(agent: string): boolean {
    const row = this.db
      .query("SELECT cut_at FROM agents WHERE id = ?")
      .get(agent) as any
    return !!row?.cut_at && this.now() - row.cut_at < RESUME_WAIT_MS
  }

  /*
   * Whether a session's earlier steps were filed, or are being read now
   * (spec, Costs and Caps: Before a session registered). A session is
   * accounted for once.
   */
  accounted(session: string): boolean {
    if (this.accounting.has(session)) return true
    const row = this.db
      .query("SELECT accounted_at FROM sessions WHERE id = ?")
      .get(session) as { accounted_at: number | null } | null
    return !!row?.accounted_at
  }

  // The session's plugin was asked: what it reports is added up for History.
  accountingStarted(session: string) {
    this.accounting.set(session, {
      steps: 0,
      usd: 0,
      older: 0,
      days: new Set(),
    })
  }

  /*
   * The plugin answered: its report is whole (the session is accounted for,
   * and History says how much was filed), or it could not read its OpenCode
   * (History says why; the next registration asks again).
   */
  accountingEnded(
    session: string,
    agent: string | undefined,
    ok: boolean,
    error: string | null,
  ) {
    const tally = this.accounting.get(session)
    this.accounting.delete(session)
    if (!ok) {
      this.history.record("cost.before", {
        agent,
        session,
        data: { error: error ?? "failed" },
      })
      return
    }
    this.db
      .query("UPDATE sessions SET accounted_at = ? WHERE id = ?")
      .run(this.now(), session)
    if (tally?.steps)
      this.history.record("cost.before", {
        agent,
        session,
        data: {
          steps: tally.steps,
          usd: round(tally.usd),
          days: tally.days.size,
          older_usd: round(tally.older),
        },
      })
  }

  /*
   * Steps read from OpenCode's records, [ID, time, dollars] each: a
   * session's earlier ones, and a compaction's. Each is filed for the agent
   * on its own day in the server's zone, once (by its ID, which a live step
   * carries too); one older than the days kept goes to the total only; one
   * after now counts for today. Today's count toward the cap: its warning,
   * and its pause at once when no turn runs (else when the turn ends). The
   * agent's context and model stay as its live steps left them, and no wake
   * gets these steps.
   */
  past(
    agent: string,
    session: string,
    steps: unknown,
    // the report of an accounting (History adds these up), not a
    // compaction's cost
    accounting = false,
    // each step that counted: its dollars and its day (null for one older
    // than the days kept, which goes to the total only), for the payer
    filed?: (payer: string, usd: number, day: string | null) => void,
  ): number {
    if (!Array.isArray(steps)) return 0
    const now = this.now()
    const today = this.day(now)
    const kept = this.day(now - this.keptDays() * 86_400_000)
    const billTo = this.billTo(agent)
    const payer = billTo ?? agent
    const tally = accounting ? this.accounting.get(session) : undefined
    let counted = 0
    for (const step of steps) {
      if (!Array.isArray(step)) continue
      const [id, at, usd] = step
      if (typeof id !== "string" || !id) continue
      if (typeof at !== "number" || !Number.isFinite(at) || at < 0) continue
      if (
        typeof usd !== "number" ||
        !Number.isFinite(usd) ||
        usd < 0 ||
        usd > MAX_STEP_USD
      )
        continue
      const fresh = this.db
        .query("INSERT OR IGNORE INTO cost_steps (step, at) VALUES (?, ?)")
        .run(id.slice(0, 200), now).changes
      if (!fresh) continue
      const day = at > now ? today : this.day(at)
      if (day >= kept) {
        if (billTo)
          this.db
            .query(
              `INSERT INTO run_costs (run_id, day, usd, steps)
               VALUES (?, ?, ?, 1)
               ON CONFLICT (run_id, day) DO UPDATE SET
                 usd = usd + excluded.usd, steps = steps + 1`,
            )
            .run(agent, day, usd)
        this.db
          .query(
            `INSERT INTO costs (agent_id, day, usd, steps) VALUES (?, ?, ?, 1)
             ON CONFLICT (agent_id, day) DO UPDATE SET
               usd = usd + excluded.usd, steps = steps + 1`,
          )
          .run(payer, day, usd)
        tally?.days.add(day)
      } else if (tally) tally.older += usd
      this.db
        .query(
          `INSERT INTO cost_totals (agent_id, usd, steps, first_day)
           VALUES (?, ?, 1, ?)
           ON CONFLICT (agent_id) DO UPDATE SET usd = usd + excluded.usd,
             steps = steps + 1, first_day = MIN(first_day, excluded.first_day)`,
        )
        .run(payer, usd, day)
      if (tally) {
        tally.steps += 1
        tally.usd += usd
      }
      try {
        filed?.(payer, usd, day >= kept ? day : null)
      } catch {}
      counted += 1
    }
    if (counted && !payer.startsWith("job:")) {
      this.warn(payer)
      if (!this.busy(payer)) this.capCheck(payer)
    }
    return counted
  }

  // The days whose spend is kept: server.history_days, at least 31.
  private keptDays(): number {
    return Math.max(
      Number(this.settings.value("server.history_days")) || 30,
      31,
    )
  }

  // The resume prompt a cut turn is due for, once. `behind` (1.6.13): it is
  // typed also into a session that works already, behind its turn.
  resumeNote(
    agent: string,
  ): { header: string; text: string; behind?: boolean } | null {
    const row = this.db
      .query("SELECT cut_at FROM agents WHERE id = ?")
      .get(agent) as any
    if (!row?.cut_at) return null
    // (true also when its last turn was cut: one prompt says both)
    if (this.commandsLost(agent))
      return {
        header: RESUME,
        text:
          "OpenCode restarted, and every command that you still had in the " +
          "background ended with it. Look at what they wrote, start again " +
          "what you still need, and continue where you left off. Your last " +
          "reply is your result: if you had already given it, give it again " +
          "in full.",
        behind: true,
      }
    return {
      header: RESUME,
      text:
        "Your last turn was cut off (its OpenCode server restarted). " +
        "Continue where you left off.",
    }
  }

  resumed(agent: string) {
    this.db.query("UPDATE agents SET cut_at = NULL WHERE id = ?").run(agent)
    // 1.6.13: it is told; what it started since still counts
    this.db
      .query(
        "UPDATE runs SET waits_lost = NULL, " +
          "waits = CASE WHEN waits_at >= waits_lost THEN waits END, " +
          "waits_at = CASE WHEN waits_at >= waits_lost THEN waits_at END " +
          "WHERE id = ? AND state = 'running' AND waits_lost IS NOT NULL",
      )
      .run(agent)
    this.history.record("turn.resumed", { agent })
  }

  /*
   * The resume prompt did not arrive, or a pause took it back (1.6.13; the
   * review: it was gone, and so was the turn): it is due again, `wait` ms
   * from now. `commands`: it was to tell a run that its commands are gone.
   */
  resumeAgain(agent: string, commands: boolean, wait: number) {
    const now = this.now()
    this.db
      .query("UPDATE agents SET cut_at = ? WHERE id = ? AND cut_at IS NULL")
      .run(now + wait, agent)
    // (by the time of a command that it started since: that one counts)
    if (commands)
      this.db
        .query(
          "UPDATE runs SET waits_lost = COALESCE(waits_at, ?) " +
            "WHERE id = ? AND state = 'running' AND waits_lost IS NULL",
        )
        .run(now, agent)
  }

  /*
   * The resume prompt went, and the plugin did not type it (1.4.3): its
   * session worked already when it came. OpenCode had gone on with the
   * cut turn itself, and the server had not heard that turn start in
   * time. Typed behind that turn, the prompt would have had the work done
   * a second time.
   */
  resumeNotTyped(agent: string) {
    this.history.record("turn.uncut", {
      agent,
      data: { resume: "not typed" },
    })
  }

  // Agents whose session's last turn ended agent.expire_after ago. Not a
  // run of a job that still works: it keeps its ID until it ends (1.6.8),
  // also when it waits for a Subagent for longer than that. Nor an agent
  // that waits for a batch of runs (1.8.0).
  expired(): string[] {
    const out: string[] = []
    for (const row of this.db
      .query(
        `SELECT a.id, s.idle_since, a.registered_at FROM agents a
         JOIN sessions s ON s.id = a.session_id
         WHERE s.busy = 0 AND a.paused NOT IN ('owner', 'stop-all')
           AND NOT EXISTS (SELECT 1 FROM asks k WHERE k.agent_id = a.id
                           AND k.state = 'open' AND k.job_def IS NULL
                           AND k.wake_def IS NULL)
           AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = a.id
                           AND r.state = 'running')
           AND NOT EXISTS (SELECT 1 FROM batches b WHERE b.started_by = a.id
                           AND b.how = 'agent' AND b.state != 'over')`,
      )
      .all() as any[]) {
      const after = parseDuration(
        String(this.values(row.id)["agent.expire_after"]),
      )
      // its session's last turn, or its registration when that is later:
      // an ID given to a session that was idle for long is new all the same
      // (the third review before 1.1.0-rc4)
      const last = Math.max(row.idle_since ?? 0, row.registered_at)
      if (after > 0 && this.now() - last > after && !this.busy(row.id))
        out.push(row.id)
    }
    return out
  }

  trim(days: number) {
    this.db
      .query("DELETE FROM costs WHERE day < ?")
      .run(this.day(this.now() - Math.max(days, 31) * 86_400_000))
    this.db
      .query("DELETE FROM cost_steps WHERE at < ?")
      .run(this.now() - Math.max(days, 31) * 86_400_000)
  }
}
