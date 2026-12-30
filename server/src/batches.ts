/*
 * Batches of runs (spec, Spawned Agents: batches of runs; 1.8.0; the owner,
 * 2026-12-27: "a", to "Build three features for Autocode: kept messages,
 * reply deadline, batches of runs?"): a list of texts for one job. Each makes
 * a run; the next starts as soon as a place is free, and who started the
 * batch is told once at its end, with a table, or at the steps it chose. A
 * run of a batch tells nobody by itself: its result stays in the run.
 */
import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  checkId,
  formatDuration,
  onlyFields,
} from "@autocode/shared"
import type { History } from "./history.ts"
import { type Jobs, SAYS_SO } from "./jobs.ts"
import { clip } from "./quote.ts"

const MAX_TEXTS = 1000
// a run's added text, as a run started by itself takes it
const MAX_TEXT = 4000
export const MAX_AT_ONCE = 50
// So many failed runs in a row, and nothing new starts.
const FAILS = 5
// Its job's folder is not open for so long: its starter is told, once.
const OFFLINE_MS = 60 * 60_000
// A run's last turn (its step that called finish) is waited for so long: what
// it costs is known when it ends.
const LAST_TURN_MS = 10 * 60_000
const STOP_ALL = "Stop All stopped everything"
// How long a notice's table may get, and its two texts.
const MAX_TABLE = 20_000
const TEXT_SHOWN = 40
const LINE_SHOWN = 120
// (a failed run's, with what OpenCode said: the cause stands at its end,
// and a run keeps 500 characters of it)
const FAILED_SHOWN = 600
const LISTED = 100

const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null)
const usd = (n: number) => `$${n.toFixed(2)}`
const cut = (text: string, most: number) => {
  // (one line, and nothing that a terminal would act on)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: those go
  const line = text.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim()
  return clip(line, most)
}
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`
/*
 * A failed run's line (1.8.1): its reason, then what OpenCode said, as
 * code. That is a provider's text, and a notice to the owner is an alert,
 * whose body is shown as markdown: it must not become a link or a picture
 * there (the review of 1.8.1), nor end its code or make a column.
 */
const failedLine = (reason: string, said: string) => {
  const head = `${cut(reason, LINE_SHOWN)}: `
  const text = cut(said, FAILED_SHOWN - head.length - 2)
  return `${head}\`${text.replace(/`/g, "'").replace(/\|/g, "/")}\``
}

// What a run said of its own failure, without Autocode's words before it.
const unsaid = (reason: string) =>
  reason.startsWith(SAYS_SO) ? reason.slice(SAYS_SO.length) : reason

export interface BatchesDeps {
  db: Database
  history: History
  now: () => number
  jobs: Jobs
  log: (line: string) => void
  // a message from autocode to an agent, or an Inbox item for the owner
  tell: (to: string, subject: string, text: string, but?: string | null) => void
  alert: (title: string, body: string) => void
}

// A row of a batch as the scheduler needs it: no text, no result.
interface Item {
  n: number
  run_id: string | null
  dropped: number
  told: number
  over: number
  // its last turn goes on, though the run has ended
  open: number
  // its run's; `state`: as the batch counts it
  ended: string | null
  state: string | null
  ended_at: number | null
  spent: number
}

interface Sums {
  waiting: number
  working: number
  over: number
  succeeded: number
  failed: number
  cancelled: number
  not_started: number
  spent: number
}

const WORKS = ["starting", "running"]

type Step = { first: number } | { every: number } | { percent: number }

// "first 4, every 10, every 25%, failed": what is told before the end.
export function parseTell(input: unknown): string | null {
  if (input === undefined || input === null) return null
  const bad = () =>
    new AutocodeError(
      "bad_request",
      "tell is first N, every N, every P%, failed, or several of them with " +
        "commas between them (first 4, every 25%); without it, one notice " +
        "at the end",
    )
  if (typeof input !== "string") throw bad()
  const parts = input
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p && p !== "end")
  const out = parts.map((part) => {
    if (part === "failed") return part
    const m = /^(first|every)\s+(\d{1,4})\s*(%?)$/.exec(part)
    const n = Number(m?.[2])
    if (!m || n < 1 || (m[3] && (m[1] === "first" || n > 100))) throw bad()
    return `${m[1]} ${n}${m[3]}`
  })
  return out.length ? [...new Set(out)].join(", ") : null
}

const stepsOf = (tell: string | null): Step[] =>
  (tell ?? "").split(", ").flatMap((part): Step[] => {
    const [word, n] = part.split(" ")
    if (word === "first") return [{ first: Number(n) }]
    if (word !== "every" || !n) return []
    return n.endsWith("%")
      ? [{ percent: Number(n.slice(0, -1)) }]
      : [{ every: Number(n) }]
  })

// Whether a step lies in what came to be over since the last look.
function reached(tell: string | null, total: number, was: number, is: number) {
  if (is <= was) return false
  return stepsOf(tell).some((step) => {
    if ("first" in step) return was < step.first && is >= step.first
    const each =
      "every" in step ? step.every : Math.max(1, (total * step.percent) / 100)
    return Math.floor(is / each + 1e-9) > Math.floor(was / each + 1e-9)
  })
}

export class Batches {
  constructor(private readonly d: BatchesDeps) {}

  private get db() {
    return this.d.db
  }

  // `by`: an agent sees its own only.
  private row(id: unknown, by: string): any {
    const row = this.db
      .query("SELECT * FROM batches WHERE id = ?")
      .get(String(id)) as any
    if (
      !row ||
      (by !== "owner" && (row.how !== "agent" || row.started_by !== by))
    )
      throw new AutocodeError("no_batch", `no batch ${id}`, 404)
    return row
  }

  /*
   * A run that called finish works until that turn is over: the step that
   * called it is not in the money yet. Once it counted as over it stays so
   * (`over`), whatever turn starts in its session later. The same holds for
   * one that called it with failed=true (1.8.2), known by its reason: a run
   * that failed otherwise is over at once.
   */
  private items(batch: string): Item[] {
    return this.db
      .query(
        `SELECT *, CASE WHEN open AND (ended = 'succeeded' OR says)
             THEN 'running' ELSE ended END AS state
         FROM (SELECT b.n, COALESCE(r.state = 'failed'
             AND substr(r.reason, 1, length(?3)) = ?3, 0) AS says, b.run_id, b.dropped, b.told, b.over, r.ended_at,
           r.state AS ended, COALESCE(r.turn_open = 1 AND r.ended_at > ?2
             AND b.over = 0, 0) AS open,
           COALESCE((SELECT SUM(c.usd) FROM run_costs c
             WHERE c.run_id = b.run_id), 0) AS spent
         FROM batch_runs b LEFT JOIN runs r ON r.id = b.run_id
         WHERE b.batch = ?1) ORDER BY n`,
      )
      .all(batch, this.d.now() - LAST_TURN_MS, SAYS_SO) as Item[]
  }

  private sums(items: Item[]): Sums {
    const of = (state: string) => items.filter((i) => i.state === state).length
    const working = items.filter((i) => WORKS.includes(i.state ?? "")).length
    const [succeeded, failed, cancelled] = [
      of("succeeded"),
      of("failed"),
      of("cancelled"),
    ]
    return {
      waiting: items.filter((i) => !i.run_id && !i.dropped).length,
      working,
      over: succeeded + failed + cancelled,
      succeeded,
      failed,
      cancelled,
      not_started: items.filter((i) => i.dropped).length,
      spent: Math.round(items.reduce((s, i) => s + i.spent, 0) * 1e6) / 1e6,
    }
  }

  // `cancelled` by somebody, or `stopped` by itself: at its ceiling, or its
  // job or its starter went.
  private state(b: any): string {
    if (b.state === "over")
      return !b.stopped
        ? "done"
        : b.stopped.startsWith("cancelled by ")
          ? "cancelled"
          : "stopped"
    return b.stopped ? "ending" : b.state
  }

  view(b: any, items = this.items(b.id)) {
    const sums = this.sums(items)
    const open = b.state !== "over" && !b.stopped
    return {
      id: b.id as string,
      job: b.job as string,
      started_by: b.started_by as string,
      state: this.state(b),
      ...(b.stopped || b.state === "held"
        ? { reason: (b.stopped ?? b.holds) as string }
        : {}),
      total: b.total as number,
      ...sums,
      at_once: (b.at_once ?? null) as number | null,
      usd: (b.usd ?? null) as number | null,
      tell: (b.tell ?? null) as string | null,
      // why nothing starts now, when that is not just its turn
      waits:
        open && sums.waiting && b.state !== "held"
          ? this.next(b, items).why
          : null,
      created_at: iso(b.created_at),
      ended_at: iso(b.ended_at),
    }
  }

  // With a line for each run.
  show(id: unknown, by: string) {
    const b = this.row(id, by)
    return { ...this.view(b), runs: this.lines(b.id) }
  }

  list(by: string, job?: string | null) {
    return (
      this.db
        .query(
          "SELECT * FROM batches WHERE (?1 = 'owner' OR " +
            "(how = 'agent' AND started_by = ?1)) AND (?2 IS NULL OR job = ?2) " +
            // those that work are never cut off
            "ORDER BY state = 'over', created_at DESC, rowid DESC " +
            `LIMIT ${LISTED}`,
        )
        .all(by, job ?? null) as any[]
    ).map((b) => this.view(b))
  }

  // Whether an agent has a batch that is not over: a run with one is not over
  // when its turn ends.
  works(agent: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM batches WHERE state != 'over' AND how = 'agent' " +
          "AND started_by = ? LIMIT 1",
      )
      .get(agent)
  }

  // An agent's batches that are not over (its status).
  open(agent: string) {
    return (
      this.db
        .query(
          "SELECT * FROM batches WHERE state != 'over' AND how = 'agent' " +
            "AND started_by = ? ORDER BY created_at, rowid",
        )
        .all(agent) as any[]
    ).map((b) => this.view(b))
  }

  // One run of a batch: its text and its result, whole.
  one(id: unknown, n: unknown, by: string) {
    const b = this.row(id, by)
    const row = this.db
      .query(
        "SELECT b.n, b.text, b.run_id, b.dropped, r.state, r.reason, " +
          "r.result, r.error_message " +
          "FROM batch_runs b LEFT JOIN runs r ON r.id = b.run_id " +
          "WHERE b.batch = ? AND b.n = ?",
      )
      .get(b.id, Number(n)) as any
    if (!row)
      throw new AutocodeError("no_run", `the batch ${id} has no run ${n}`, 404)
    return {
      n: row.n as number,
      run: row.run_id as string | null,
      state: this.runState(row),
      text: row.text as string,
      reason: (row.reason ?? null) as string | null,
      // what OpenCode said of the failed turn that ended it (1.8.1)
      ...(row.error_message
        ? { error_message: row.error_message as string }
        : {}),
      result: (row.result ?? null) as string | null,
      cost: row.run_id ? this.d.jobs.spent(row.run_id) : 0,
    }
  }

  private runState(r: any): string {
    return r.dropped ? "not started" : (r.state ?? "waiting")
  }

  private lines(batch: string) {
    return (
      this.db
        .query(
          `SELECT b.n, b.run_id, b.dropped, b.told, r.state, r.reason,
             r.error_message AS said,
             r.ended_at, substr(b.text, 1, 200) AS text,
             substr(ltrim(r.result, char(9, 10, 13, 32)), 1, 1000) AS result,
             COALESCE((SELECT SUM(c.usd) FROM run_costs c
               WHERE c.run_id = b.run_id), 0) AS spent
           FROM batch_runs b LEFT JOIN runs r ON r.id = b.run_id
           WHERE b.batch = ? ORDER BY b.n`,
        )
        .all(batch) as any[]
    ).map((r) => ({
      n: r.n as number,
      run: r.run_id as string | null,
      state: this.runState(r),
      cost: r.spent as number,
      text: cut(r.text, TEXT_SHOWN),
      // the outcome in a line: why it is over (1.8.1: with what OpenCode
      // said of a failed turn), else what it said first (1.8.2: also of
      // one that says itself that it failed; its state is beside it)
      line:
        r.state === "failed" && r.said
          ? failedLine(r.reason ?? "failed", r.said)
          : cut(
              r.state === "failed" || r.state === "cancelled"
                ? unsaid(r.reason ?? "")
                : r.state === "succeeded"
                  ? String(r.result ?? "").split("\n")[0]!
                  : "",
              LINE_SHOWN,
            ),
      told: !!r.told,
    }))
  }

  private amount(value: unknown): number | null {
    if (value === undefined || value === null) return null
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
      throw new AutocodeError(
        "bad_request",
        "usd is an amount in dollars above 0",
      )
    return value
  }

  // The most at the same time and the ceiling, as the job allows them.
  private fits(job: any, atOnce: number | null, ceiling: number | null) {
    const most = job.max_runs ?? 1
    if (
      atOnce !== null &&
      !(Number.isInteger(atOnce) && atOnce >= 1 && atOnce <= MAX_AT_ONCE)
    )
      throw new AutocodeError(
        "bad_request",
        `at_once is a whole number from 1 to ${MAX_AT_ONCE}`,
      )
    if (atOnce !== null && atOnce > most)
      throw new AutocodeError(
        "bad_request",
        `the job ${job.name} runs at most ${most} at a time (max_runs): ` +
          "at_once cannot be more",
      )
    if (ceiling !== null && job.run_usd && ceiling < job.run_usd)
      throw new AutocodeError(
        "bad_request",
        `a ceiling of ${usd(ceiling)} is less than one run of the job may ` +
          `spend (${usd(job.run_usd)})`,
      )
  }

  start(jobName: string, how: "owner" | "agent", by: string, body: any) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, ["texts", "at_once", "usd", "tell"])
    const name = checkId(jobName, "job name")
    const job = this.d.jobs.row(name)
    if (!job) throw new AutocodeError("no_job", `no job ${name}`, 404)
    const { texts } = body
    if (!Array.isArray(texts) || !texts.length || texts.length > MAX_TEXTS)
      throw new AutocodeError(
        "bad_request",
        `texts is a list of 1 to ${MAX_TEXTS} texts, one for each run`,
      )
    for (const [i, text] of texts.entries()) {
      const bad =
        typeof text !== "string"
          ? "is not a text"
          : !text.trim()
            ? "is empty"
            : text.length > MAX_TEXT
              ? `has ${text.length} characters, at most ${MAX_TEXT}`
              : null
      if (bad) throw new AutocodeError("bad_request", `text ${i + 1} ${bad}`)
    }
    // (null says "none" in a change; here it is a number gone wrong)
    for (const key of ["at_once", "usd"])
      if (body[key] === null)
        throw new AutocodeError("bad_request", `${key} is no number`)
    // (nor one of the job whose run started that run, and so on up)
    for (
      let run = this.d.jobs.run_(by);
      run;
      run = this.d.jobs.run_(run.started_by)
    )
      if (run.job === name)
        throw new AutocodeError(
          "bad_request",
          `a run cannot start a batch of ${
            run.id === by ? "its own job" : "a job whose run waits for it"
          }: it would wait for a place that ${run.id} holds`,
        )
    const atOnce = body.at_once ?? null
    const ceiling = this.amount(body.usd)
    this.fits(job, atOnce, ceiling)
    const tell = parseTell(body.tell)
    let id: string
    do id = `b_${crypto.randomUUID().slice(0, 8)}`
    while (this.db.query("SELECT 1 FROM batches WHERE id = ?").get(id))
    this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO batches (id, job, started_by, how, total, at_once, usd,
             tell, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          name,
          by,
          how,
          texts.length,
          atOnce,
          ceiling,
          tell,
          this.d.now(),
        )
      const insert = this.db.prepare(
        "INSERT INTO batch_runs (batch, n, text) VALUES (?, ?, ?)",
      )
      for (const [i, text] of texts.entries()) insert.run(id, i + 1, text)
    })()
    this.d.history.record("batch.started", {
      agent: by === "owner" ? null : by,
      data: {
        id,
        job: name,
        runs: texts.length,
        at_once: atOnce,
        usd: ceiling,
      },
    })
    return {
      batch: this.view(this.row(id, "owner")),
      ...(ceiling && !job.run_usd
        ? {
            note:
              "the job has no cap for each run (run_usd): what works when " +
              `${usd(ceiling)} is reached goes on, so it may be passed`,
          }
        : {}),
    }
  }

  // Changed while it works; `go_on`: one that holds itself goes on.
  change(id: unknown, by: string, body: any) {
    const b = this.row(id, by)
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, ["at_once", "usd", "tell", "go_on"])
    if (b.state === "over" || b.stopped) throw this.overError(b)
    if (body.go_on !== undefined && typeof body.go_on !== "boolean")
      throw new AutocodeError("bad_request", "go_on is true or false")
    // (what is as it was is no change: it may not be allowed any more)
    const has = (key: string) => body[key] !== undefined && body[key] !== b[key]
    const atOnce = has("at_once") ? body.at_once : b.at_once
    const ceiling = has("usd") ? this.amount(body.usd) : b.usd
    const job = this.d.jobs.row(b.job)
    if (job)
      this.fits(
        job,
        has("at_once") ? atOnce : null,
        has("usd") ? ceiling : null,
      )
    const tell = has("tell") ? parseTell(body.tell) : b.tell
    this.db
      .query("UPDATE batches SET at_once = ?, usd = ?, tell = ? WHERE id = ?")
      .run(atOnce, ceiling, tell, b.id)
    if (body.go_on === true && b.state === "held")
      this.db
        .query(
          "UPDATE batches SET state = 'working', holds = NULL, go_on_at = ? " +
            "WHERE id = ?",
        )
        .run(this.d.now(), b.id)
    this.d.history.record("batch.changed", {
      agent: by === "owner" ? null : by,
      data: { id: b.id, ...body },
    })
    return this.view(this.row(b.id, "owner"))
  }

  private overError(b: any) {
    return new AutocodeError(
      "batch_over",
      b.state === "over"
        ? `the batch ${b.id} is over`
        : `the batch ${b.id} starts nothing any more: ${b.stopped}`,
      409,
    )
  }

  /*
   * What has not started never does; the runs that work go on, or with
   * `running` are cancelled as well.
   */
  cancel(id: unknown, by: string, input: any) {
    const b = this.row(id, by)
    const body = input ?? {}
    if (typeof body !== "object" || Array.isArray(body))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, ["text", "running"])
    if (body.text !== undefined && typeof body.text !== "string")
      throw new AutocodeError("bad_request", "text must be a string")
    if (body.running !== undefined && typeof body.running !== "boolean")
      throw new AutocodeError("bad_request", "running is true or false")
    const why = cut(String(body.text ?? ""), 300)
    if (!why && by !== "owner")
      throw new AutocodeError(
        "bad_request",
        "say why the batch is cancelled (text)",
      )
    if (b.state === "over" || (b.stopped && !body.running))
      throw this.overError(b)
    if (!b.stopped)
      this.stop(
        b,
        `cancelled by ${by === "owner" ? "the owner" : by}` +
          (why ? `: ${why}` : ""),
      )
    if (body.running)
      for (const item of this.items(b.id))
        if (item.run_id && WORKS.includes(item.state ?? ""))
          try {
            this.d.jobs.cancel(item.run_id, by, {
              text: `its batch ${b.id} was cancelled${why ? `: ${why}` : ""}`,
            })
          } catch {}
    const now = this.row(b.id, "owner")
    const items = this.items(b.id)
    if (!this.sums(items).working) this.end(now, items, by)
    return this.view(this.row(b.id, "owner"))
  }

  // Nothing of it starts any more.
  private stop(b: any, why: string) {
    b.stopped = why
    this.db.transaction(() => {
      this.db
        .query("UPDATE batches SET stopped = ? WHERE id = ?")
        .run(why, b.id)
      this.db
        .query(
          "UPDATE batch_runs SET dropped = 1 WHERE batch = ? AND run_id IS NULL",
        )
        .run(b.id)
    })()
    this.d.history.record("batch.stopped", { data: { id: b.id, why } })
  }

  /*
   * Whether its next run may start now; else why not, when that is not just
   * that its own runs take all places.
   */
  private next(
    b: any,
    items: Item[],
  ): {
    ok: boolean
    why: string | null
    // the job's folder is not open; nothing fits its ceiling, for good
    offline?: true
    ceiling?: true
  } {
    const no = (why: string | null) => ({ ok: false, why })
    const works = items.filter((i) => WORKS.includes(i.state ?? ""))
    if (b.state === "held") return no(`it holds: ${b.holds}`)
    const job = this.d.jobs.row(b.job)
    if (!job) return no("its job was deleted")
    if (b.at_once && works.length >= b.at_once) return no(null)
    const most = job.max_runs ?? 1
    if (works.length >= most) return no(null)
    const full = this.full(b, items, works, job.run_usd ?? 0)
    // nothing works that could give back: nothing else matters then
    if (full && !works.length && !items.some((i) => i.open))
      return { ...no(full), ceiling: true }
    // whoever pays for its runs, and whoever started it
    const pays = this.d.jobs.billTo(job, b.how, b.started_by)
    for (const agent of new Set([pays, b.started_by])) {
      const paused = this.paused(agent)
      if (paused)
        return no(
          `${agent} is ${paused === "cap" ? "at its daily cap" : "paused"}`,
        )
    }
    const online = this.db
      .query("SELECT 1 FROM hosts WHERE id = ? AND online = 1")
      .get(job.host_id)
    if (!online)
      return {
        ...no("the job's folder is not open in OpenCode"),
        offline: true,
      }
    const busy = this.d.jobs.active(b.job).length
    if (busy >= most)
      return no(
        `the job has ${count(busy, "run")} at work, its most (max_runs ${most})`,
      )
    return full ? no(full) : { ok: true, why: null }
  }

  // Why its ceiling has no room for a next run now. What works, and what is
  // in its last turn, may still spend up to its cap.
  private full(b: any, items: Item[], works: Item[], cap: number) {
    if (!b.usd) return null
    const spent = items.reduce(
      (sum, i) =>
        sum + (works.includes(i) || i.open ? Math.max(cap, i.spent) : i.spent),
      0,
    )
    if (cap)
      return spent + cap > b.usd + 1e-9
        ? `the next run's cap (${usd(cap)}) does not fit in its ceiling of ` +
            `${usd(b.usd)} now`
        : null
    return spent >= b.usd ? `its ceiling of ${usd(b.usd)} is reached` : null
  }

  // Why it ends at its ceiling. (1.8.2: through 1.8.1 it "is reached", also
  // with money left that the next run's cap does not fit in.)
  private noRoom(b: any, spent: number): string {
    const cap = this.d.jobs.row(b.job)?.run_usd ?? 0
    return (
      `its ceiling of ${usd(b.usd)} ` +
      (cap && spent < b.usd
        ? `has no room for another run of up to ${usd(cap)}`
        : "is reached") +
      ` (${usd(spent)} spent)`
    )
  }

  private paused(agent: string): string {
    return (
      (
        this.db.query("SELECT paused FROM agents WHERE id = ?").get(agent) as {
          paused: string
        } | null
      )?.paused ?? ""
    )
  }

  tick() {
    // one run a second for each job: not twenty sessions at once
    const started = new Set<string>()
    for (const b of this.db
      .query(
        "SELECT * FROM batches WHERE state != 'over' ORDER BY created_at, rowid",
      )
      .all() as any[])
      try {
        this.pass(b, started)
      } catch (err) {
        // the others go on, and this one is tried again in the next pass
        this.d.log(`batch ${b.id}: ${(err as Error).message}`)
      }
  }

  // Stop All and its end: the owner's own batches, which no agent's pause
  // holds.
  stopAll() {
    this.db
      .query(
        "UPDATE batches SET state = 'held', holds = ? " +
          "WHERE state = 'working' AND how = 'owner' AND stopped IS NULL",
      )
      .run(STOP_ALL)
  }

  resumeAll() {
    this.db
      .query(
        "UPDATE batches SET state = 'working', holds = NULL " +
          "WHERE state = 'held' AND holds = ?",
      )
      .run(STOP_ALL)
  }

  private pass(b: any, started: Set<string>) {
    const items = this.items(b.id)
    const over = this.db.prepare(
      "UPDATE batch_runs SET over = 1 WHERE batch = ? AND n = ?",
    )
    for (const i of items)
      if (i.ended_at && !i.open && !i.over) over.run(b.id, i.n)
    if (!b.stopped) this.lost(b, items)
    const sums = this.sums(items)
    if (!b.stopped && sums.waiting) {
      // (its notice has the sums: no other one beside it)
      if (this.holds(b, items, sums)) return
      const next = this.next(b, items)
      this.offline(b, !!next.offline)
      if (next.ok && !started.has(b.job)) {
        started.add(b.job)
        this.startNext(b, items)
        return this.steps(b, items, sums)
      }
      if (next.ceiling) this.stop(b, this.noRoom(b, sums.spent))
    }
    if (!sums.working && (b.stopped || !sums.waiting))
      return this.end(b, this.items(b.id), null)
    this.steps(b, items, sums)
  }

  /*
   * Its job's folder is not open: it is loaded, as for a run that waits, but
   * no run starts for it, whose time limit would go by. After an hour the
   * starter is told, once, as it waits for a notice.
   */
  private offline(b: any, is: boolean) {
    if (!is) {
      if (b.offline_at)
        this.db
          .query(
            "UPDATE batches SET offline_at = NULL, offline_told = 0 " +
              "WHERE id = ?",
          )
          .run(b.id)
      return
    }
    this.d.jobs.load(b.job)
    const now = this.d.now()
    if (!b.offline_at)
      this.db
        .query("UPDATE batches SET offline_at = ? WHERE id = ?")
        .run(now, b.id)
    else if (!b.offline_told && now - b.offline_at >= OFFLINE_MS)
      this.db.transaction(() => {
        this.db
          .query("UPDATE batches SET offline_told = 1 WHERE id = ?")
          .run(b.id)
        this.tell(
          b,
          `batch ${b.id} waits for its folder`,
          "Its job's folder has not been open in OpenCode for " +
            `${formatDuration(Math.floor((now - b.offline_at) / 60_000) * 60_000)}` +
            `, so nothing new starts. ${this.summary(b)} It goes on by itself ` +
            "when OpenCode has the folder open again.",
        )
      })()
  }

  // Its starter or its job went (an agent takes its jobs along: the starter
  // first): the rest does not start.
  private lost(b: any, items: Item[]) {
    const waiting = items.filter((i) => !i.run_id).length
    if (!waiting) return
    if (this.gone(b))
      this.db.transaction(() => {
        this.stop(b, `its starter ${b.started_by} is not registered any more`)
        this.d.alert(
          `Batch ${b.id} of the job ${b.job} stopped: ${waiting} of ` +
            `${count(b.total, "run")} were not started`,
          `Its starter ${b.started_by} is not registered any more. What works ` +
            "goes on; the results are on the Jobs page, and " +
            `autocode batch save ${b.id} DIR writes them into files.`,
        )
      })()
    else if (!this.d.jobs.row(b.job)) this.stop(b, "its job was deleted")
    else return
    for (const i of items) if (!i.run_id) i.dropped = 1
  }

  // Whether the agent that started it is not registered any more.
  private gone(b: any): boolean {
    return (
      b.how === "agent" &&
      !this.db.query("SELECT 1 FROM agents WHERE id = ?").get(b.started_by)
    )
  }

  // Nothing new starts until it is let go on, and its starter knows.
  private hold(b: any, why: string, subject: string, text: string) {
    b.state = "held"
    b.holds = why
    this.db
      .query("UPDATE batches SET state = 'held', holds = ? WHERE id = ?")
      .run(why, b.id)
    this.d.history.record("batch.held", { data: { id: b.id, why } })
    this.tell(
      b,
      subject,
      `No new run of it starts; those that work go on. ${this.summary(b)}\n\n` +
        `${text}\n\n` +
        (b.how === "owner"
          ? `Look at why, then: autocode batch set ${b.id} --go-on, or ` +
            `autocode batch cancel ${b.id}.`
          : "Look at why, then: autocode_me action=batch " +
            `id=${b.id} go_on=true, or action=cancel id=${b.id} text=WHY.`),
    )
  }

  // Five failed runs in a row, and none that succeeded between them. (One
  // that says it failed counts once its last turn is over.)
  private holds(b: any, items: Item[], sums: Sums): boolean {
    if (b.state === "held") return false
    let failed = 0
    for (const i of items
      .filter((i) => i.ended_at && i.ended_at > (b.go_on_at ?? 0))
      .sort((x, y) => y.ended_at! - x.ended_at! || y.n - x.n)) {
      if (i.ended === "succeeded") break
      if (i.state === "failed") failed += 1
    }
    if (failed < FAILS) return false
    // those that no notice had yet, else the last ones
    const over = new Set(
      items.filter((i) => i.state === "failed").map((i) => i.n),
    )
    const lines = this.lines(b.id).filter((l) => over.has(l.n))
    const all = lines.some((l) => !l.told)
      ? lines.filter((l) => !l.told)
      : lines.slice(-FAILS)
    this.db.transaction(() => {
      this.hold(
        b,
        `${failed} runs failed in a row`,
        `batch ${b.id} holds: ${failed} failed in a row`,
        this.shown(b, all),
      )
      // (no other notice of the same: it has the sums, and what failed)
      this.db
        .query("UPDATE batches SET seen = ? WHERE id = ?")
        .run(sums.over, b.id)
      this.mark(
        b.id,
        all.map((l) => l.n),
      )
    })()
    return true
  }

  // A notice had their lines.
  private mark(batch: string, runs: Iterable<number>) {
    const mark = this.db.prepare(
      "UPDATE batch_runs SET told = 1 WHERE batch = ? AND n = ?",
    )
    for (const n of runs) mark.run(batch, n)
  }

  private startNext(b: any, items: Item[]) {
    const item = items.find((i) => !i.run_id && !i.dropped)!
    const { text } = this.db
      .query("SELECT text FROM batch_runs WHERE batch = ? AND n = ?")
      .get(b.id, item.n) as { text: string }
    try {
      this.db.transaction(() => {
        const run = this.d.jobs.start(
          b.job,
          b.how,
          b.started_by,
          text,
          undefined,
          {
            id: b.id,
            n: item.n,
          },
        )
        this.db
          .query("UPDATE batch_runs SET run_id = ? WHERE batch = ? AND n = ?")
          .run(run!.id, b.id, item.n)
      })()
    } catch (err) {
      // its place was taken: the next pass tries again
      if (err instanceof AutocodeError && err.code === "job_busy") return
      const why = (err as Error).message
      this.db.transaction(() =>
        this.hold(
          b,
          `its next run could not start: ${cut(why, 200)}`,
          `batch ${b.id} holds: its next run could not start`,
          `Run ${item.n}: ${why}`,
        ),
      )()
    }
  }

  // The notices before its end.
  private steps(b: any, items: Item[], sums: Sums) {
    const step = reached(b.tell, b.total, b.seen, sums.over)
    const failed = (b.tell ?? "").split(", ").includes("failed")
      ? items.filter((i) => i.state === "failed" && !i.told).map((i) => i.n)
      : []
    const see = () =>
      this.db
        .query("UPDATE batches SET seen = ? WHERE id = ?")
        .run(sums.over, b.id)
    if (!step && !failed.length) {
      if (sums.over !== b.seen) see()
      return
    }
    const over = new Set(
      items
        .filter((i) => i.ended_at && !i.told && !WORKS.includes(i.state ?? ""))
        .map((i) => i.n)
        .filter((n) => step || failed.includes(n)),
    )
    const lines = this.lines(b.id).filter((l) => over.has(l.n))
    this.db.transaction(() => {
      see()
      this.mark(b.id, over)
      this.tell(
        b,
        step
          ? `batch ${b.id}: ${sums.over} of ${b.total} runs are over`
          : `batch ${b.id}: run${failed.length > 1 ? "s" : ""} ` +
              `${failed.join(", ")} failed`,
        `${this.summary(b)}\n\n${this.shown(b, lines)}\n\n${this.how(b)}`,
      )
    })()
  }

  /*
   * A table, and how many lines it has no room for. To the owner it goes in
   * an alert, whose body is markdown: as a code block, since its cells hold
   * a provider's text and a model's, and one odd backtick in any of them
   * would open the others (the second look at 1.8.1).
   */
  private shown(b: any, lines: ReturnType<Batches["lines"]>): string {
    const { text, left } = this.table(lines)
    const owner = b.how === "owner"
    const block = owner ? text.replace(/^/gm, "    ") : text
    return left
      ? `${block}\n${owner ? "\n" : ""}(${count(left, "line")} left out: ` +
          `${owner ? "" : "in a shell, "}autocode batch show ${b.id})`
      : block
  }

  // (all of it or nothing: a crash between them would lose the notice)
  private end(b: any, items: Item[], by: string | null) {
    this.db.transaction(() => this.ended(b, items, by))()
  }

  private ended(b: any, items: Item[], by: string | null) {
    const sums = this.sums(items)
    this.db
      .query("UPDATE batches SET state = 'over', ended_at = ? WHERE id = ?")
      .run(this.d.now(), b.id)
    b.state = "over"
    b.ended_at = this.d.now()
    // (no pass looks at them any more: 1.8.2, the review)
    this.db
      .query(
        "UPDATE batch_runs SET over = 1 WHERE batch = ? AND run_id IS NOT NULL",
      )
      .run(b.id)
    const { waiting: _, working: __, ...data } = sums
    this.d.history.record("batch.ended", {
      data: { id: b.id, job: b.job, ...data },
    })
    this.tell(
      b,
      `batch ${b.id} ${this.state(b)}`,
      `${this.summary(b)}\n\n${this.shown(b, this.lines(b.id))}\n\n` +
        this.how(b),
      by,
    )
    // each failed run made no alert of its own
    if (sums.failed && b.how !== "owner")
      this.d.alert(
        `Batch ${b.id} of the job ${b.job}: ${sums.failed} of ` +
          `${count(b.total, "run")} failed`,
        `${this.summary(b)} ${b.started_by} started it` +
          (this.gone(b)
            ? ", and is not registered any more"
            : " and was told") +
          ". The Jobs page has the runs, with their reasons and their sessions.",
      )
  }

  private tell(b: any, subject: string, text: string, but?: string | null) {
    this.d.tell(b.how === "owner" ? "owner" : b.started_by, subject, text, but)
  }

  // The sums, in a sentence or two.
  private summary(b: any): string {
    const s = this.sums(this.items(b.id))
    const parts = [
      s.succeeded ? `${s.succeeded} succeeded` : "",
      s.failed ? `${s.failed} failed` : "",
      s.cancelled ? `${s.cancelled} cancelled` : "",
      s.working ? `${s.working} at work` : "",
      s.waiting ? `${s.waiting} waiting` : "",
    ].filter(Boolean)
    const time = Math.floor(
      ((b.ended_at ?? this.d.now()) - b.created_at) / 60_000,
    )
    return (
      `${count(b.total, "run")} of the job ${b.job}: ` +
      `${parts.join(", ") || "none started"}. ${usd(s.spent)}` +
      (b.usd ? ` of its ${usd(b.usd)}` : "") +
      ` in ${formatDuration(Math.max(1, time) * 60_000)}.` +
      (s.not_started
        ? ` ${s.not_started} ${s.not_started === 1 ? "was" : "were"} not ` +
          `started: ${b.stopped}.`
        : b.stopped
          ? ` It was ${b.stopped}.`
          : "")
    )
  }

  private how(b: any): string {
    return b.how === "owner"
      ? `The results whole: autocode batch save ${b.id} DIR, or the Jobs page.`
      : `A result whole: autocode_me action=batch id=${b.id} n=1. All as ` +
          `files, in a shell: autocode batch save ${b.id} DIR.`
  }

  // The lines, those of what did not succeed first when not all fit.
  private table(lines: ReturnType<Batches["lines"]>) {
    const text = (l: (typeof lines)[number]) =>
      [l.n, l.run ?? "-", l.state, usd(l.cost), l.text, l.line].join(" | ")
    const head = "n | run | state | cost | text | result"
    const size = (list: typeof lines) =>
      list.reduce((sum, l) => sum + text(l).length + 1, 0)
    let shown = lines.filter((l) => l.state !== "not started")
    let left = 0
    if (size(shown) > MAX_TABLE) {
      const all = [
        ...shown.filter((l) => l.state !== "succeeded"),
        ...shown.filter((l) => l.state === "succeeded"),
      ]
      let room = MAX_TABLE
      shown = []
      for (const l of all) {
        room -= text(l).length + 1
        if (room < 0) break
        shown.push(l)
      }
      left = all.length - shown.length
    }
    return { text: [head, ...shown.map(text)].join("\n"), left }
  }

  // Gone with the history, and its runs with it (Jobs.trim, after this).
  trim(days: number) {
    this.db
      .query("DELETE FROM batches WHERE state = 'over' AND ended_at < ?")
      .run(this.d.now() - days * 86_400_000)
  }
}
