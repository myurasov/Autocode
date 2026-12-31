/*
 * Spawned agents: jobs and their runs (spec, Spawned Agents; tier 0f). The
 * owner defines a job on a host (a plugin instance: its machine and folder)
 * with a model, a prompt, a trigger (every, at, cron, fire-only), where the
 * result goes, a time limit, a cap (run_usd) and delete_session. A run
 * starts on the trigger, by the owner, by an agent, or for an ask routed to
 * job:<name>; the plugin spawns a fresh session in the folder, the server
 * registers it under the run's ID (`<job>:<start, to the minute>`) and
 * prompts it. One run at a time, or up to the job's max_runs (1.6.0; the
 * owner, 2026-12-19: "cant we just allow multiple runs of the same job in
 * parallel?"): at that limit a scheduled one is skipped, one asked for is
 * refused. A further run of the same minute has `.2`, `.3` at its ID's
 * end. A run ends with finish, or idle after
 * a turn with its last reply as the result; the result goes to its
 * destination as a message (the inbox for the owner); then the agent is
 * unregistered and, with delete_session, its session removed once its last
 * turn ends. A run past its time limit or run_usd, or whose turn failed and
 * is not retried, fails: the destination is told, the owner gets an alert
 * (not for one that says itself that it failed: 1.8.2, saysFailed),
 * the session is kept for agent.run_keep_failed (a day; 1.6.7) and then
 * deleted. A run waits for its host (an unloaded folder is loaded again) up
 * to its time limit.
 *
 * Since 1.6.7 an agent reads a job whole, and a job that is there changes
 * only in the settings that are given (the owner, 2026-12-23: "we should be
 * able to see all information about our jobs.").
 */
import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  checkId,
  formatDuration,
  formatTrigger,
  isReservedId,
  JOB_SETTINGS,
  type JobChange,
  type JobSetting,
  localTime,
  nextRun,
  onlyFields,
  parseDuration,
  parsePattern,
  parseTrigger,
  pluginSince,
  type Trigger,
  toolless,
  triggerEnd,
} from "@autocode/shared"
import { promptId } from "./delivery.ts"
import type { History } from "./history.ts"
import type { OwnerEdits } from "./owner-edits.ts"
import { lacksTools } from "./provider-tools.ts"
import { clip, quote } from "./quote.ts"
import { said } from "./retries.ts"
import { DEFAULT_TIMEOUT, RUN_FAILED, TIME_LAST } from "./run-time.ts"
import { revokeSessionTokens } from "./tokens.ts"

// How long a run at rest is left alone after its reply, or after its
// machine came back (1.9.0): what happened may still be on its way.
const HELD_MS = 10_000
const MAX_PROMPT = 32_000
// how much of a prompt History keeps of a job's change (1.6.7)
const PROMPT_KEPT = 4000
const MAX_RESULT = 32_000
// The most runs of a job that may work at the same time (max_runs; 20
// through 1.7.0).
const MAX_RUNS = 50
// How long a spawn sent to an online host may go unanswered.
const SPAWN_GRACE = 120_000
// a stop of a run's session that did not take is sent again a minute
// later, then after 2, 4, 8 minutes and so on, at most an hour apart
// (1.6.6)
const STOP_AGAIN = 60_000
const STOP_AGAIN_MAX = 3_600_000
// a turn that was only found at work in an ended run's session is stopped
// this much later: the word of what started it may come behind (1.6.9)
const FOUND_WAIT = 5000

// How the reason begins of a run that ended itself as failed (1.8.2). No
// other reason does: a batch tells such a run by it (batches.ts).
export const SAYS_SO = "it says so: "

/*
 * How a run without Autocode's tools says that it failed (1.8.3): a line of
 * its last reply. That reply begins with what the model said on its way, so
 * the line may stand anywhere in it, and no letter before the word: markdown,
 * a number or a sign is no matter. A quoted line (`>`) is what somebody
 * wrote before.
 */
// (nor is one that begins in the middle: middleOut's "…")
const RUN_FAILED_LINE = /^[^\p{L}>…]*RUN FAILED[\s*_`]*:[\s*_`]*(.*)$/u

// The first line of a text with a word or a number in it: no "---", no
// code fence, and nothing that a terminal would act on.
function firstWords(text: string): string | undefined {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: those go
      .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]+/g, " ")
      .split("\n")
      .map((line) => line.replace(/^\s*#+\s/, "").trim())
      .find((line) => /[\p{L}\p{N}]/u.test(line))
  )
}

// What the last such line of a reply says; null: it has none.
export function saidFailed(reply: string): string | null {
  const lines = reply.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = RUN_FAILED_LINE.exec(lines[i]!)
    if (!m) continue
    let end = m[1]!.length
    while (end && ' \t*_`"'.includes(m[1]![end - 1]!)) end--
    return m[1]!.slice(0, end) || lines.slice(i + 1).join("\n")
  }
  return null
}
const SAID_SHOWN = 120

// A run's states once it is over, as SQL has them (skipped: it never was).
const ENDED = "('succeeded', 'failed', 'cancelled')"

// Why a run is cancelled that nobody cancelled (1.6.8).
const SESSION_GONE = "its session was deleted in OpenCode"
// the deletion of a failed run's session that got no answer, or failed, is
// asked again this much later (1.6.7)
const DROP_AGAIN = 3_600_000
// How a run was started (`how`); an agent's ID is in `started_by`.
type How = "owner" | "schedule" | "ask" | "agent"

const iso = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString()

export interface JobsDeps {
  db: Database
  history: History
  now: () => number
  tz: () => string
  // `expiresInMs`: the instruction is dropped when the host has not
  // taken it by then
  enqueue: (
    host: string,
    type: string,
    payload: unknown,
    expiresInMs?: number,
  ) => string
  instruction: (
    id: string,
  ) =>
    | { acked: boolean; ok: boolean; result: any; error: string | null }
    | undefined
  // notes a new session of a host (the spawned one)
  noteSession: (host: string, session: string) => void
  // registers a session under an ID (never moving it from another session)
  register: (id: string, session: string, description: string) => void
  // `quiet`: the session's plugin is not told now (its last turn runs)
  unregister: (id: string, quiet: boolean) => void
  // the agent that a session is, if any
  agentOf: (session: string) => string | undefined
  // agent.run_stop_after for a run's ID, in milliseconds
  stopAfter: (run: string) => number
  // the prompts and the compactions that wait for a session's host are not
  // sent any more
  takeBack: (session: string) => void
  // nor an interrupt that was for a run's own turn (1.6.9)
  takeBackStop: (session: string) => void
  // an instruction that its host has not fetched is not sent any more
  unsend: (instruction: string) => void
  // agent.run_keep_failed for a run's ID, in milliseconds; null: forever
  keepFailed: (run: string) => number | null
  // a session is at work though its turn's start was not heard
  atWork: (session: string) => void
  // a message from autocode to an agent, or an inbox item for the owner;
  // `but`: who of them is not told (the owner or an agent: it did it);
  // to how many agents it went
  tell: (
    to: string,
    subject: string,
    text: string,
    but?: string | null,
  ) => number
  alert: (title: string, body: string) => void
  // the run's spend so far, all its days
  spent: (agent: string) => number
  // what a job's runs spent today
  costToday: (job: string) => number
  // the asks' notice text for a run started for one
  askText: (ask: string) => string | null
  // the agent that opened an ask
  askedBy: (ask: string) => string | null
  // a run's asks go to the owner when it ends
  released: (agent: string) => void
  // an offline host on this machine: load its folder again
  load: (host: string) => void
}

// A job's definition, checked (Jobs.check): what store() keeps.
export interface JobDef {
  name: string
  description: string
  host: string
  model: string
  variant: string | null
  agent: string | null
  prompt: string
  trigger: Trigger
  to: string
  timeout: number
  runUsd: number | null
  deleteSession: boolean
  // the most runs that work at the same time (1.6.0); a definition kept
  // from before (an approval that waits) has none: 1
  maxRuns?: number
}

// What an approval keeps of an agent's change of its job (1.6.7): the whole
// definition as the owner reads it, and which settings the agent gave. One
// from before has no `given`: it is stored whole.
export type ProposedJob = JobDef & { given?: JobSetting[] }

// Where a definition has each setting.
const PLACE = {
  description: "description",
  model: "model",
  variant: "variant",
  agent: "agent",
  prompt: "prompt",
  trigger: "trigger",
  run_usd: "runUsd",
  timeout: "timeout",
  max_runs: "maxRuns",
  delete_session: "deleteSession",
  host: "host",
  to: "to",
} as const satisfies Record<JobSetting, keyof JobDef>

// A job's row as the definition it was set with.
export function defOf(row: any): JobDef {
  return {
    name: row.name,
    description: row.description ?? "",
    host: row.host_id,
    model: row.model,
    variant: row.variant ?? null,
    agent: row.agent ?? null,
    prompt: row.prompt,
    trigger: JSON.parse(row.trigger),
    to: row.dest,
    timeout: row.timeout_ms,
    runUsd: row.run_usd ?? null,
    deleteSession: !!row.delete_session,
    maxRuns: row.max_runs ?? 1,
  }
}

// A definition's settings, by their names and with their values in the API.
export function settingsOf(def: JobDef): Record<JobSetting, unknown> {
  return {
    description: def.description,
    model: def.model,
    variant: def.variant,
    agent: def.agent,
    prompt: def.prompt,
    trigger: formatTrigger(def.trigger),
    run_usd: def.runUsd ?? "off",
    timeout: formatDuration(def.timeout),
    max_runs: def.maxRuns ?? 1,
    delete_session: def.deleteSession,
    host: def.host,
    to: def.to,
  }
}

// Whether two definitions have the same effort for the same model and host.
export const sameEffort = (a: JobDef, b: JobDef | undefined): boolean =>
  !!b && a.variant === b.variant && a.model === b.model && a.host === b.host

// What differs between a job and another definition of it.
export function changesOf(was: JobDef, def: JobDef): JobChange[] {
  const from = settingsOf(was)
  const to = settingsOf(def)
  return JOB_SETTINGS.filter((s) => from[s] !== to[s]).map((setting) => ({
    setting,
    from: from[setting],
    to: to[setting],
    ...(setting === "prompt"
      ? { from_chars: was.prompt.length, to_chars: def.prompt.length }
      : {}),
  }))
}

const cut = (text: unknown) =>
  typeof text === "string" && text.length > PROMPT_KEPT
    ? `${text.slice(0, PROMPT_KEPT)}…`
    : text

// Changes as they are recorded and answered: a long prompt is cut.
export const cutChanges = (changes: JobChange[]): JobChange[] =>
  changes.map((c) =>
    c.setting === "prompt" ? { ...c, from: cut(c.from), to: cut(c.to) } : c,
  )

export class Jobs {
  constructor(private readonly d: JobsDeps) {}

  // The owner's edits of agents' jobs (owner-edits.ts, 1.6.7).
  edits: OwnerEdits | undefined

  private get db() {
    return this.d.db
  }

  row(name: string): any {
    return this.db.query("SELECT * FROM jobs WHERE name = ?").get(name)
  }

  private runRow(id: string): any {
    return this.db.query("SELECT * FROM runs WHERE id = ?").get(id)
  }

  view(row: any) {
    const host = this.db
      .query("SELECT machine, directory, online FROM hosts WHERE id = ?")
      .get(row.host_id) as any
    const last = this.db
      .query(
        "SELECT id, state, started_at FROM runs WHERE job = ? " +
          "AND state != 'skipped' ORDER BY started_at DESC, rowid DESC " +
          "LIMIT 1",
      )
      .get(row.name) as any
    return {
      name: row.name,
      description: row.description,
      host: row.host_id,
      machine: host?.machine ?? null,
      directory: host?.directory ?? null,
      online: !!host?.online,
      model: row.model,
      model_name: this.modelName(row.model),
      ...(row.variant ? { variant: row.variant } : {}),
      ...(row.agent ? { agent: row.agent } : {}),
      prompt: row.prompt,
      trigger: formatTrigger(JSON.parse(row.trigger)),
      next: iso(row.next_at),
      to: row.dest,
      timeout: formatDuration(row.timeout_ms),
      run_usd: row.run_usd ?? "off",
      delete_session: !!row.delete_session,
      // the most runs of it that work at the same time, and how many do
      // now (1.6.0)
      max_runs: row.max_runs ?? 1,
      running: this.active(row.name).length,
      // the agent that set it (the owner, 2026-11-09), else the owner's
      created_by: row.created_by ?? null,
      // who changed it last (1.6.7): "owner" or an agent; null: not known
      changed_by: row.changed_by ?? null,
      last_run: last
        ? { id: last.id, state: last.state, started: iso(last.started_at) }
        : null,
      // what its runs spent today, all of them (1.4.0)
      cost_today: this.d.costToday(row.name),
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    }
  }

  // A model's name, as the agents' steps said it (the owner, 2026-11-17).
  private modelName(model: string): string | null {
    return (
      (
        this.db
          .query("SELECT name FROM model_names WHERE model = ?")
          .get(model) as { name: string } | null
      )?.name ?? null
    )
  }

  runView(r: any) {
    return {
      id: r.id,
      job: r.job,
      by: r.started_by,
      how:
        r.how ??
        (r.started_by === "owner" ||
        r.started_by === "schedule" ||
        r.started_by === "ask"
          ? r.started_by
          : "agent"),
      ...(r.extra ? { text: r.extra } : {}),
      // the model and the effort it started with (1.2.0); a run from
      // before says none
      model: r.model ?? null,
      model_name: r.model ? this.modelName(r.model) : null,
      variant: r.variant ?? null,
      session: r.session_id ?? null,
      state: r.state,
      reason: r.reason ?? null,
      // (the last reply of a run that works on: 1.6.13, turnEnded)
      result: r.state === "running" ? null : (r.result ?? null),
      // what OpenCode said of the failed turn that ended it (1.8.1)
      error_message: r.error_message ?? null,
      cost: r.cost ?? 0,
      started: iso(r.started_at),
      ended: iso(r.ended_at),
      // (not one that is an agent's now: 1.6.8)
      session_kept:
        r.state === "failed" &&
        !!r.session_id &&
        !r.removed &&
        !this.takenBy(r),
      // when Autocode deletes it (1.6.7); null: not by itself
      session_until: r.state === "failed" && !r.removed ? iso(r.drop_at) : null,
      // when Autocode stopped its session, which worked on after the run's
      // end (1.6.6)
      stopped: iso(r.stopped_at),
      // when somebody went on in its session after the run's end: it is
      // theirs from then on (1.6.9)
      ...(r.taken_at ? { taken: iso(r.taken_at) } : {}),
      ...(r.result && r.result.length > MAX_RESULT ? { cut: true } : {}),
      ...(r.ask_id ? { ask: r.ask_id } : {}),
      // whom its cost counts for (the owner, 2026-11-09)
      bill_to: r.bill_to ?? `job:${r.job}`,
    }
  }

  // The owner's definition, whole: a new job, or one replaced (PUT).
  set(nameInput: unknown, body: any) {
    return this.store(this.check(nameInput, body), "owner")
  }

  /*
   * The job that a caller names: an agent may name its own by the short
   * name, <agent>:<name>, when no job has the name itself (agents suite,
   * 2026-11-09; reading one since 1.6.7).
   */
  nameFor(name: string, agent?: string): string {
    return agent && !this.row(name) && this.row(`${agent}:${name}`)
      ? `${agent}:${name}`
      : name
  }

  // A job's settings as they are now, by their names in the API.
  settings(name: string): Record<JobSetting, unknown> | undefined {
    const row = this.row(name)
    return row ? settingsOf(defOf(row)) : undefined
  }

  /*
   * A job's definition, checked (the owner's set, an agent's proposal).
   * `was`: the job as it is, whose settings hold where `body` does not name
   * one (1.6.7); a setting that is given is checked, one that is not is not
   * (a job whose host is gone can still get another prompt).
   */
  check(nameInput: unknown, body: any, was?: JobDef): JobDef {
    const name = checkId(nameInput, "job name")
    if (!body || typeof body !== "object")
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, [...JOB_SETTINGS])
    // not given: as the job has it
    const stays = (setting: JobSetting) =>
      was !== undefined && body[setting] === undefined
    const host = stays("host") ? was!.host : checkId(body.host, "host ID")
    if (
      !stays("host") &&
      !this.db.query("SELECT 1 FROM hosts WHERE id = ?").get(host)
    )
      throw new AutocodeError("unknown_host", `no host ${host}`, 404)
    const text = (v: unknown, what: string, max: number, need = false) => {
      if (v === undefined || v === null || v === "") {
        if (need) throw new AutocodeError("bad_request", `a job needs ${what}`)
        return null
      }
      if (typeof v !== "string" || v.length > max)
        throw new AutocodeError(
          "bad_request",
          `${what} is text of at most ${max} characters`,
        )
      return v
    }
    const description = stays("description")
      ? was!.description
      : (text(body.description, "a description", 1000) ?? "")
    const model = stays("model")
      ? was!.model
      : text(body.model, "a model (provider/model)", 200, true)!
    if (!/^[^/\s]+\/\S+$/.test(model))
      throw new AutocodeError(
        "bad_request",
        "the model is provider/model, like openai/gpt-5",
      )
    // ("default" is OpenCode's own word for a model without a variant)
    const variant = stays("variant")
      ? was!.variant
      : text(body.variant === "default" ? null : body.variant, "a variant", 100)
    const agent = stays("agent")
      ? was!.agent
      : text(body.agent, "an OpenCode agent", 100)
    const prompt = stays("prompt")
      ? was!.prompt
      : text(body.prompt, "a prompt", MAX_PROMPT, true)!
    if (!stays("trigger") && typeof body.trigger !== "string")
      throw new AutocodeError("bad_trigger", "a job needs a trigger")
    const now = this.d.now()
    const trigger = stays("trigger")
      ? was!.trigger
      : parseTrigger(body.trigger, { tz: this.d.tz(), now })
    // idle and `fire-only once` are a wake's (a job is fired many times)
    if (
      trigger.kind === "idle" ||
      (trigger.kind === "fire-only" && trigger.once)
    )
      throw new AutocodeError(
        "bad_trigger",
        "a job's trigger is every, at, cron or fire-only",
      )
    // an end is a wake's (1.1.0-rc5): a job runs until it is deleted
    if (triggerEnd(trigger) !== null)
      throw new AutocodeError(
        "bad_trigger",
        "a job's trigger takes no end (until): delete the job instead",
      )
    // as for a wake: such a job would never run (but for the trigger that
    // the job has already: one whose time has passed can still be changed)
    if (
      trigger.kind === "at" &&
      (!was || formatTrigger(trigger) !== formatTrigger(was.trigger)) &&
      nextRun(trigger, now, { tz: this.d.tz(), anchor: now }) === null
    )
      throw new AutocodeError("bad_trigger", "that time has passed already")
    const to = stays("to") ? was!.to : String(body.to ?? "owner")
    if (!stays("to") && to !== "owner") {
      const parts = parsePattern(to)
      if (!parts?.length) throw new AutocodeError("bad_request", "bad to")
      for (const p of parts)
        if (!p.includes("*")) {
          checkId(p, "destination")
          if (isReservedId(p) && p !== "owner")
            throw new AutocodeError("bad_request", `${p} is reserved`)
        }
    }
    let timeout = stays("timeout") ? was!.timeout : DEFAULT_TIMEOUT
    if (body.timeout !== undefined && body.timeout !== null) {
      timeout = parseDuration(body.timeout)
      if (timeout < 60_000 || timeout > 7 * 86_400_000)
        throw new AutocodeError(
          "bad_request",
          "a run's time limit is from 1m to 7d",
        )
    }
    let runUsd: number | null = stays("run_usd") ? was!.runUsd : null
    if (
      body.run_usd !== undefined &&
      body.run_usd !== null &&
      body.run_usd !== "off"
    ) {
      runUsd = Number(body.run_usd)
      if (!Number.isFinite(runUsd) || runUsd <= 0 || runUsd > 10_000)
        throw new AutocodeError(
          "bad_request",
          "run_usd is dollars above 0, or off",
        )
    }
    const deleteSession = stays("delete_session")
      ? was!.deleteSession
      : body.delete_session !== false
    // 1.6.0: how many runs of it may work at the same time
    let maxRuns = stays("max_runs") ? (was!.maxRuns ?? 1) : 1
    // (null too is refused: the CLI sends it for what is no number)
    if (body.max_runs !== undefined) {
      maxRuns = body.max_runs
      if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > MAX_RUNS)
        throw new AutocodeError(
          "bad_request",
          `max_runs is a whole number from 1 to ${MAX_RUNS}`,
        )
    }
    return {
      name,
      description,
      host,
      model,
      variant,
      agent,
      prompt,
      trigger,
      to,
      timeout,
      runUsd,
      deleteSession,
      maxRuns,
    }
  }

  /*
   * A checked definition stored: a new job, or the one of that name
   * changed. `by`: "owner", or the agent whose job it is. One that differs
   * in nothing is neither stored nor recorded (1.6.7), and a trigger that
   * is the one the job has keeps its next run. The agent that set a job is
   * told what the owner changed of it.
   */
  store(def: JobDef, by: string) {
    const { name, trigger } = def
    const before = this.row(name)
    const was = before ? defOf(before) : undefined
    const changes = was ? changesOf(was, def) : undefined
    if (changes && !changes.length)
      return { status: 200, job: this.view(before), changes }
    const now = this.d.now()
    const same = !!was && formatTrigger(was.trigger) === formatTrigger(trigger)
    // an every's runs keep to the time it was set (no drift from late ticks)
    const next = same
      ? before.next_at
      : nextRun(trigger, now, { tz: this.d.tz(), anchor: now })
    this.db
      .query(
        `INSERT INTO jobs (name, description, host_id, model, variant, agent,
           prompt, trigger, next_at, dest, timeout_ms, run_usd,
           delete_session, created_at, updated_at, anchor_at, created_by,
           max_runs, changed_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET description = excluded.description,
           host_id = excluded.host_id, model = excluded.model,
           variant = excluded.variant, agent = excluded.agent,
           prompt = excluded.prompt, trigger = excluded.trigger,
           next_at = excluded.next_at, dest = excluded.dest,
           timeout_ms = excluded.timeout_ms, run_usd = excluded.run_usd,
           delete_session = excluded.delete_session,
           updated_at = excluded.updated_at, anchor_at = excluded.anchor_at,
           max_runs = excluded.max_runs, changed_by = excluded.changed_by`,
      )
      .run(
        name,
        def.description,
        def.host,
        def.model,
        def.variant,
        def.agent,
        def.prompt,
        JSON.stringify(trigger),
        next,
        def.to,
        def.timeout,
        def.runUsd,
        def.deleteSession ? 1 : 0,
        now,
        now,
        same ? before.anchor_at : now,
        // the creator stays when the owner changes an agent's job
        by === "owner" ? (before?.created_by ?? null) : by,
        def.maxRuns ?? 1,
        by,
      )
    this.d.history.record("job.set", {
      data: {
        name,
        trigger: formatTrigger(trigger),
        replaced: !!before,
        by,
        ...(changes ? { changes: cutChanges(changes) } : {}),
      },
    })
    if (by === "owner" && before?.created_by && changes)
      this.edits?.changed(before.created_by, name, changes)
    return {
      status: before ? 200 : 201,
      job: this.view(this.row(name)),
      ...(changes ? { changes } : {}),
    }
  }

  /*
   * What a proposal makes of its job now (1.6.7): of one that is there only
   * the settings that the agent gave change; what the owner edited while
   * the approval waited stays.
   */
  proposed(proposal: ProposedJob): JobDef {
    const { given, ...def } = proposal
    const row = this.row(def.name)
    if (!row || !given) return def
    const out: any = defOf(row)
    for (const setting of given)
      out[PLACE[setting]] = (def as any)[PLACE[setting]]
    return out
  }

  /*
   * An agent's proposal that the owner approved (agent.job_mode ask).
   * Returns what the agent is told beside that its job is set: its effort
   * was checked with the model and the host that it was proposed for; the
   * owner may have given the job others while it waited.
   */
  approved(proposal: ProposedJob, agent: string): string | undefined {
    const { name, given } = proposal
    const def = this.proposed(proposal)
    const before = this.row(name)
    this.store(def, agent)
    this.edits?.seen(agent, name, given)
    const checked =
      sameEffort(def, proposal) || sameEffort(def, before && defOf(before))
    return !def.variant || checked
      ? undefined
      : `Its effort ${def.variant} was not checked with the model ` +
          `${def.model}: the job was changed while the approval waited.`
  }

  list() {
    return (
      this.db.query("SELECT * FROM jobs ORDER BY name").all() as any[]
    ).map((r) => this.view(r))
  }

  /*
   * What agents see of the jobs: names and descriptions, and since 1.6.2
   * (the owner, 2026-12-19: "yes", to an agent's job list with its run
   * limit and running count) how many runs each may have at a time and
   * how many work now. An agent that raises a job's max_runs when work
   * waits could not read them back. A job whole is read one at a time
   * (1.6.7: GET /v1/jobs/{name}); the list stays short.
   */
  listForAgents() {
    return (
      this.db
        .query("SELECT name, description, max_runs FROM jobs ORDER BY name")
        .all() as any[]
    ).map((r) => ({
      name: r.name,
      description: r.description,
      max_runs: r.max_runs ?? 1,
      running: this.active(r.name).length,
    }))
  }

  // The jobs that an agent set, whole.
  of(agent: string) {
    return (
      this.db
        .query("SELECT * FROM jobs WHERE created_by = ? ORDER BY name")
        .all(agent) as any[]
    ).map((r) => this.view(r))
  }

  // `by`: who deletes it, "owner" or its agent; the definition that goes is
  // kept in History (1.6.7).
  remove(nameInput: unknown, by: string, why?: string) {
    const name = checkId(nameInput, "job name")
    const row = this.row(name)
    if (!row) throw new AutocodeError("no_job", `no job ${name}`, 404)
    this.db.query("DELETE FROM jobs WHERE name = ?").run(name)
    const was = settingsOf(defOf(row))
    this.d.history.record("job.deleted", {
      data: {
        name,
        by,
        ...(why ? { why } : {}),
        was: { ...was, prompt: cut(was.prompt) },
      },
    })
    if (row.created_by && !why) {
      if (by === "owner") this.edits?.deleted(row.created_by, name)
      else this.edits?.dropped(by, name, was)
    }
    return { deleted: name }
  }

  // The jobs an agent set (the owner, 2026-11-09): they go with it.
  createdBy(agent: string): string[] {
    return (
      this.db
        .query("SELECT name FROM jobs WHERE created_by = ? ORDER BY name")
        .all(agent) as { name: string }[]
    ).map((r) => r.name)
  }

  /*
   * A job's definition in words, for the owner's approval of an agent's.
   * `was`: the job as it is now, when the approval changes one: a line that
   * would change says what the job has. `unchecked`: why nobody could say
   * whether the model has the effort (1.6.7). Each setting is one line: an
   * agent's text, with line breaks or without, makes none of its own.
   */
  describeDef(def: JobDef, was?: JobDef, unchecked?: string): string[] {
    const usd = (n: number | null) => (n === null ? "off" : `$${n.toFixed(2)}`)
    const words = (d: JobDef) => ({
      host: d.host,
      model:
        `${d.model}${d.variant ? ` (${d.variant})` : ""}` +
        (d.agent ? `, OpenCode agent ${d.agent}` : ""),
      trigger: formatTrigger(d.trigger),
      run_usd: usd(d.runUsd),
      "results to": d.to,
      "time limit": formatDuration(d.timeout),
      session: d.deleteSession ? "removed after the run" : "kept",
      "runs at a time": String(d.maxRuns ?? 1),
      description: d.description || "none",
    })
    const has: Record<string, string> | undefined = was && words(was)
    // said only when it is more than what every job has, or when the change
    // takes it back to that (1.6.0, the review)
    const plain: Record<string, string> = {
      "runs at a time": "1",
      description: "none",
    }
    const lines = Object.entries(words(def))
      .filter(
        ([label, value]) =>
          value !== plain[label] || (has && has[label] !== value),
      )
      .map(([label, value]) => {
        const now = has?.[label]
        return (
          `- ${label}: ${value}` +
          (now === undefined || now === value
            ? ""
            : label === "session"
              ? ` (it is ${now} now)`
              : ` (it has ${now} now)`)
        )
      })
    if (unchecked)
      lines.push(`- effort: ${def.variant} was not checked (${unchecked})`)
    return lines.map((line) => line.replace(/\s+/g, " "))
  }

  // One run, with the prompt it was sent (1.4.0; null for a run from
  // before, or one that was not prompted yet). The list carries no prompts.
  run(id: string) {
    const row = this.runRow(id)
    if (!row) throw new AutocodeError("no_run", `no run ${id}`, 404)
    return { ...this.runView(row), prompt: row.prompt ?? null }
  }

  runs(job?: string | null) {
    return (
      (job
        ? this.db
            // (rowid: the runs of one moment, newest first too; 1.6.0)
            .query(
              "SELECT * FROM runs WHERE job = ? " +
                "ORDER BY started_at DESC, rowid DESC",
            )
            .all(job)
        : this.db
            .query(
              "SELECT * FROM runs ORDER BY started_at DESC, rowid DESC " +
                "LIMIT 500",
            )
            .all()) as any[]
    ).map((r) => this.runView(r))
  }

  // A job's runs that work now, oldest first.
  active(job: string): any[] {
    return this.db
      .query(
        "SELECT * FROM runs WHERE job = ? " +
          "AND state IN ('starting', 'running') ORDER BY started_at, rowid",
      )
      .all(job) as any[]
  }

  /*
   * The runs at work that an agent started and whose cost counts for
   * another (1.6.8): runs of another agent's job, and for a run all that it
   * started. It may cancel them, and its runs of today (costs.ts) lack them.
   */
  startedElsewhere(agent: string) {
    return (
      this.db
        .query(
          "SELECT id, job, state, started_at, bill_to FROM runs " +
            "WHERE state IN ('starting', 'running') AND started_by = ? " +
            // (those of a batch are its lines: 1.8.0)
            "AND batch IS NULL AND COALESCE(how, 'agent') = 'agent' " +
            "AND COALESCE(bill_to, '') != ? " +
            "ORDER BY started_at DESC, id DESC",
        )
        .all(agent, agent) as any[]
    ).map((r) => ({
      id: r.id,
      job: r.job,
      state: r.state,
      started: iso(r.started_at),
      bill_to: r.bill_to ?? `job:${r.job}`,
    }))
  }

  // A run by its ID.
  run_(id: string): any {
    return this.runRow(id)
  }

  // The folder of a job is loaded again when it is not open.
  load(job: string) {
    const host = this.row(job)?.host_id
    if (!host) return
    try {
      this.d.load(host)
    } catch {}
  }

  // A batch's word goes where a run's would.
  tell(to: string, subject: string, text: string, but?: string | null) {
    this.d.tell(to, subject, text, but)
  }

  // What a run spent, all its days.
  spent(run: string): number {
    return this.d.spent(run)
  }

  // Whether a job can take a run now (an ask routed to it, tier 0d): it
  // has a free place, of its max_runs.
  idle(job: string): boolean {
    const row = this.row(job)
    return !!row && this.active(job).length < (row.max_runs ?? 1)
  }

  /*
   * Starts a run: by the owner, an agent (its ID in `by`), the schedule, or
   * an ask (its ID in `ask`). Refused while as many of the job's runs work
   * as it allows (max_runs; 1 unless the job says more), except a
   * scheduled one, which is recorded as skipped. A run's ID is its job and
   * its start to the minute. A job with one run at a time starts one run
   * a minute at most, cancelled ones not counted (1.6.8); a further run of
   * the same minute has `.2`, `.3` at its ID's end.
   */
  start(
    nameInput: unknown,
    how: How,
    by: string,
    text?: unknown,
    ask?: string,
    // the run is one of a batch (1.8.0)
    batch?: { id: string; n: number },
  ) {
    const name = checkId(nameInput, "job name")
    const job = this.row(name)
    if (!job) throw new AutocodeError("no_job", `no job ${name}`, 404)
    const extra =
      text === undefined || text === null || text === ""
        ? null
        : String(text).slice(0, 4000)
    const now = this.d.now()
    const minute = `${name}:${new Date(now).toISOString().slice(0, 16)}`
    const busy = this.active(name)
    const most = job.max_runs ?? 1
    const skip = (reason: string) => {
      this.db
        .query(
          `INSERT OR IGNORE INTO runs (id, job, started_by, how, state,
             reason, started_at, ended_at)
           VALUES (?, ?, 'schedule', 'schedule', 'skipped', ?, ?, ?)`,
        )
        .run(`${minute}:skipped`, name, reason, now, now)
      this.d.history.record("run.skipped", { data: { job: name, reason } })
      return undefined
    }
    if (busy.length >= most) {
      // one run at a time, as ever: its words as they were
      const one = busy.length === 1 && most === 1
      if (how === "schedule")
        return skip(
          one
            ? `${busy[0].id} still works`
            : `${busy.length} runs still work: ` +
                busy.map((r) => r.id).join(", "),
        )
      throw new AutocodeError(
        "job_busy",
        one
          ? `job ${name} is running: ${busy[0].id}, started by ` +
              this.starter(busy[0])
          : `job ${name} has ${busy.length} runs at work, its most ` +
              `(max_runs ${most}): ` +
              busy
                .map((r) => `${r.id}, started by ${this.starter(r)}`)
                .join("; "),
        409,
      )
    }
    // the first run of a minute has the minute alone; then .2, .3
    let id = minute
    let last: string | null = null
    for (let n = 2; ; n++) {
      const run = this.runRow(id)
      if (!run) break
      if (run.state !== "cancelled") last = id
      id = `${minute}.${n}`
    }
    /*
     * A job with one run at a time starts one run a minute at most, as
     * through 1.5.4 (the review before 1.6.0: that was a brake; an ask
     * routed to a job whose session cannot start gave one failed run and
     * one alert a minute, not one for each ask). One that was cancelled
     * does not count (1.6.8): somebody wants another in its place now. Nor
     * does this hold for a batch's (1.8.0): a batch has a brake of its own.
     */
    if (most === 1 && last && !batch) {
      if (how === "schedule") return skip(`${last} was started this minute`)
      throw new AutocodeError(
        "job_busy",
        `a run ${last} was started this minute; try again in a minute`,
        409,
      )
    }
    this.db
      .query(
        `INSERT INTO runs (id, job, started_by, how, extra, state,
           started_at, ask_id, bill_to, timeout_ms, run_usd, delete_session,
           model, variant, batch, batch_n)
         VALUES (?, ?, ?, ?, ?, 'starting', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        by,
        how,
        extra,
        now,
        ask ?? null,
        this.billTo(job, how, by, ask),
        // its limits, and whether its session goes (1.6.7), should its
        // job be deleted under it
        job.timeout_ms,
        job.run_usd,
        job.delete_session,
        // what it runs with, should its job be set again later
        job.model,
        job.variant ?? null,
        batch?.id ?? null,
        batch?.n ?? null,
      )
    this.d.history.record("run.started", {
      data: { id, job: name, by, how, ...(batch ? { batch: batch.id } : {}) },
    })
    this.spawn(this.runRow(id), job)
    return this.runView(this.runRow(id))
  }

  /*
   * Whom a run's cost counts for (the owner, 2026-11-09, rc2): the agent
   * that set its job; else the agent that started it, or the one that asked
   * (an ask's run); a run started by a run, or asking, counts for whom that
   * run counts for; else (the owner, a schedule) the job's own row.
   */
  billTo(job: any, how: How, by: string, ask?: string): string {
    const up = (id: string | null): string | null => {
      if (!id) return null
      const parent = this.runRow(id)
      return parent ? (parent.bill_to ?? `job:${parent.job}`) : id
    }
    if (job.created_by) return job.created_by
    if (how === "agent") return up(by) ?? `job:${job.name}`
    if (how === "ask")
      return up(ask ? this.d.askedBy(ask) : null) ?? `job:${job.name}`
    return `job:${job.name}`
  }

  // Who started a run, in words.
  private starter(run: any): string {
    const how = run.how ?? run.started_by
    return how === "owner"
      ? "the owner"
      : how === "schedule"
        ? "its schedule"
        : how === "ask"
          ? "an ask"
          : `agent ${run.started_by}`
  }

  /*
   * Sends the spawn when the job's host is online; an offline host on this
   * machine is loaded again first (an unloaded folder), and the run waits.
   */
  private spawn(run: any, job: any) {
    const host = this.db
      .query("SELECT online FROM hosts WHERE id = ?")
      .get(job.host_id) as any
    if (!host?.online) {
      try {
        this.d.load(job.host_id)
      } catch {}
      return
    }
    const instruction = this.d.enqueue(job.host_id, "spawn", {
      run: run.id,
      title: run.id,
      model: job.model,
      ...(job.variant ? { variant: job.variant } : {}),
      ...(job.agent ? { agent: job.agent } : {}),
    })
    // the run says what it was spawned with: its job may have been set
    // again since it started, while its host was offline (1.2.1)
    this.db
      .query(
        "UPDATE runs SET instruction_id = ?, spawn_host = ?, " +
          "spawned_at = ?, model = ?, variant = ? WHERE id = ?",
      )
      .run(
        instruction,
        job.host_id,
        this.d.now(),
        job.model,
        job.variant ?? null,
        run.id,
      )
  }

  /*
   * A run's time limit and cap: its job's as they are now (a job set again
   * changes them for its run that works), and with the job deleted the ones
   * the run started with.
   */
  private limits(run: any, job: any): { timeout: number; usd: number | null } {
    const from = job ?? run
    return {
      timeout: from?.timeout_ms ?? DEFAULT_TIMEOUT,
      usd: from?.run_usd ?? null,
    }
  }

  // Whether the run's session is deleted after it: as the job says now, or
  // said at the run's start when it is gone (1.6.7: through 1.6.6 the
  // session of a run whose job was deleted under it stayed for ever).
  private deletes(run: any, job: any): boolean {
    return !!(job ?? run)?.delete_session
  }

  // Where a run's result goes: the starting agent, else the job's.
  private dest(run: any, job: any): string {
    if ((run.how ?? "agent") === "agent") return run.started_by
    return job?.dest ?? "owner"
  }

  // `bare`: it has none of Autocode's tools (1.8.3: it was told to call one).
  private prompt(run: any, job: any, bare: boolean): string {
    const who = this.starter(run)
    const dest = this.dest(run, job)
    const { usd: cap, timeout } = this.limits(run, job)
    const parts = [job.prompt]
    if (run.extra) {
      parts.push(`Added by ${who}:\n${quote(String(run.extra))}`)
    }
    if (run.ask_id) {
      const ask = this.d.askText(run.ask_id)
      if (ask) parts.push(ask)
    }
    const reader = dest === "owner" ? "the owner" : dest
    parts.push(
      `— You are the run ${run.id} of job ${job.name}, started by ` +
        "Autocode. " +
        (bare
          ? "Your last reply is your result: there is no tool to call for it" +
            (run.batch
              ? `. ${this.inBatch(run, who)}`
              : `; it goes to ${reader}.`) +
            // (what the line is for: with "says so in a line that begins
            // with" alone, one small model left it out in 11 of 15 runs)
            " If you could not do the work (no access, a missing tool or " +
            "input), put a line into that reply that begins with " +
            `"${RUN_FAILED}" and says why, like: ${RUN_FAILED} no access to ` +
            "the server. Without that line the run counts as a success, " +
            "whatever else the reply says. Work done with a bad outcome is " +
            "no failure."
          : "End it with autocode_me action=finish result=<your " +
            (run.batch
              ? `result>. ${this.inBatch(run, who)}`
              : `result>; the result goes to ${reader}.`) +
            // 1.8.2: "failed" in a result alone was a success for Autocode
            // (an older plugin's tool has no such field)
            (this.canSayFailed(run, job)
              ? " If you could not do the work, add failed=true and say why " +
                "in the result; work done with a bad outcome is no failure."
              : "")) +
        // 1.6.13: it learned of its cap when it was stopped
        (cap
          ? ` This run may spend $${cap.toFixed(2)} (run_usd): past that it ` +
            "is stopped when its turn ends, and counts as failed."
          : "") +
        // 1.6.14: and of its time limit not even then
        ` Its time limit is ${formatDuration(timeout)}: at ` +
        `${localTime(run.started_at + timeout, this.d.tz())} it is stopped, ` +
        "whatever it does then, and counts as failed. Autocode tells you " +
        (cap ? "what it has spent as it goes, and " : "") +
        "as the time runs out.",
    )
    return parts.join("\n\n")
  }

  // Whether a run has no `finish`: what it says last is read for its word
  // that it failed (1.8.3). It was told so at its start, or is without
  // Autocode's tools now (the model fallback; another plugin: 1.8.4).
  private readsReply(run: any): boolean {
    if (run.bare ?? toolless(run.model)) return true
    const now = this.db
      .query("SELECT model FROM agents WHERE id = ?")
      .get(run.id) as { model: string | null } | null
    return lacksTools(
      this.db,
      now?.model ?? run.model,
      this.hostOf(run, this.row(run.job)),
    )
  }

  private canSayFailed(run: any, job: any): boolean {
    const host = this.db
      .query("SELECT plugin_version AS plugin FROM hosts WHERE id = ?")
      .get(this.hostOf(run, job) ?? "") as { plugin: string | null } | null
    return pluginSince(host?.plugin, "1.8.2")
  }

  // What a run of a batch is told of it (1.8.0).
  private inBatch(run: any, who: string): string {
    const total = (
      this.db
        .query("SELECT total FROM batches WHERE id = ?")
        .get(run.batch) as { total: number } | null
    )?.total
    return (
      `It is run ${run.batch_n} of ${total ?? "several"} of the batch ` +
      `${run.batch}: ${who} sees the first line of your result, in a table ` +
      "with those of the others, and the rest only on asking for it. So put " +
      "the outcome into that line, in at most 120 characters."
    )
  }

  // The scheduler's part: spawns settle and limits are checked first, then
  // due jobs start (a run that just failed no longer counts as working).
  tick() {
    const now = this.d.now()
    this.held()
    for (const run of this.db
      .query("SELECT * FROM runs WHERE state = 'starting'")
      .all() as any[]) {
      const job = this.row(run.job)
      const limit = this.limits(run, job).timeout
      // no spawn yet: its host was offline; it waits up to the time limit
      if (!run.instruction_id) {
        if (now - run.started_at >= limit)
          this.fail(run, "the session could not start: its host is offline")
        else if (job) this.spawn(run, job)
        continue
      }
      const done = this.d.instruction(run.instruction_id)
      if (done?.acked) {
        const session = done.ok ? String(done.result?.session ?? "") : ""
        if (!session) {
          this.fail(
            run,
            `the session could not start: ${done.error ?? "no session"}`,
          )
          continue
        }
        const host = run.spawn_host ?? job?.host_id
        try {
          if (host) this.d.noteSession(host, session)
          this.d.register(run.id, session, `run of job ${run.job}`)
          // 1.6.12: the model it was spawned with is known from its start,
          // not from its first step on: a run whose very first request
          // fails can go on with the model's substitute then
          this.db
            .query(
              "UPDATE agents SET model = ?, effort = ? " +
                "WHERE id = ? AND model IS NULL",
            )
            .run(run.model, run.variant, run.id)
        } catch (err) {
          this.db
            .query("UPDATE runs SET session_id = ? WHERE id = ?")
            .run(session, run.id)
          // (somebody deleted it as soon as it was there: 1.6.8)
          if (this.deleted(session))
            this.cancelled(this.runRow(run.id), null, SESSION_GONE)
          else
            this.fail(
              this.runRow(run.id),
              `could not register: ${(err as Error).message}`,
            )
          continue
        }
        this.db
          .query(
            "UPDATE runs SET state = 'running', session_id = ? WHERE id = ?",
          )
          .run(session, run.id)
        if (job && host) {
          // the run keeps what it is told, whole (1.4.0): the job may be
          // given another prompt later
          const bare = lacksTools(this.db, run.model, host)
          const text = this.prompt(this.runRow(run.id), job, bare)
          // (and knows its limits from it: 1.6.14)
          const { usd, timeout } = this.limits(run, job)
          this.db
            .query(
              "UPDATE runs SET prompt = ?, cost_cap = ?, time_limit = ?, " +
                "bare = ? WHERE id = ?",
            )
            .run(text, usd ?? 0, timeout, Number(bare), run.id)
          this.d.enqueue(host, "inject", {
            session,
            prompt_id: promptId(now),
            text,
          })
        }
      } else if (!done) {
        // the instruction went (expired): send it again
        this.db
          .query("UPDATE runs SET instruction_id = NULL WHERE id = ?")
          .run(run.id)
      } else if (now - (run.spawned_at ?? run.started_at) > SPAWN_GRACE)
        this.fail(run, "the session could not start: the host did not answer")
    }
    for (const run of this.db
      .query(
        "SELECT r.*, s.deleted_at AS session_gone FROM runs r " +
          "LEFT JOIN sessions s ON s.id = r.session_id " +
          "WHERE r.state = 'running'",
      )
      .all() as any[]) {
      // (as an upgrade from 1.6.7 finds it; else it ended at the plugin's
      // word of the deletion)
      if (run.session_gone) {
        this.cancelled(run, null, SESSION_GONE)
        continue
      }
      const job = this.row(run.job)
      const limit = this.limits(run, job).timeout
      if (now - run.started_at >= limit) {
        const host = this.hostOf(run, job)
        if (host && run.session_id)
          this.d.enqueue(host, "interrupt", { session: run.session_id })
        // 1.6.12: a run that stood in the error state says so: its alert
        // about the failure closes with it
        // (1.8.1: with what OpenCode said of that turn: retried until
        // the limit, it ended the run all the same)
        const failed = this.db
          .query("SELECT error, error_message FROM agents WHERE id = ?")
          .get(run.id) as {
          error: string | null
          error_message: string | null
        } | null
        const error = failed?.error
        // 1.6.13: and one that waited for a command of its own
        const waited = !error && this.waitsFor(run) > 0
        // or for its compaction
        const held = !error && !waited && run.compact_state === 2
        // (the interrupt is the first try to stop its session: 1.6.6)
        this.fail(
          run,
          `time limit (${formatDuration(limit)})` +
            (error ? `; its last turn failed (${error})` : "") +
            (waited ? "; it still waited for a command of its own" : "") +
            (held ? "; it had ended its turn for a compaction" : ""),
          true,
          waited,
          error ? failed?.error_message || null : null,
        )
      }
    }
    this.lastTurns(now)
    this.dropSessions(now)
    for (const job of this.db
      .query("SELECT * FROM jobs WHERE next_at IS NOT NULL AND next_at <= ?")
      .all(now) as any[]) {
      const t = JSON.parse(job.trigger) as Trigger
      const next =
        t.kind === "at"
          ? null
          : nextRun(t, now, {
              tz: this.d.tz(),
              anchor: job.anchor_at ?? job.created_at ?? now,
            })
      this.db
        .query("UPDATE jobs SET next_at = ? WHERE name = ?")
        .run(next, job.name)
      try {
        this.start(job.name, "schedule", "schedule")
      } catch {}
    }
    /*
     * A spawn that answered after its run failed or was cancelled: the
     * session it made is removed (nothing else knows it).
     */
    for (const run of this.db
      .query(
        "SELECT * FROM runs WHERE state IN ('failed', 'cancelled') " +
          "AND session_id IS NULL AND instruction_id IS NOT NULL " +
          "AND removed = 0",
      )
      .all() as any[]) {
      const done = this.d.instruction(run.instruction_id)
      if (!done) {
        this.db.query("UPDATE runs SET removed = 1 WHERE id = ?").run(run.id)
        continue
      }
      if (!done.acked) continue
      const session = done.ok ? String(done.result?.session ?? "") : ""
      if (session && run.spawn_host)
        this.d.enqueue(run.spawn_host, "remove", { session })
      this.db.query("UPDATE runs SET removed = 1 WHERE id = ?").run(run.id)
    }
  }

  // Whether a session was deleted in OpenCode, as far as is known.
  private deleted(session: string): boolean {
    const row = this.db
      .query("SELECT deleted_at FROM sessions WHERE id = ?")
      .get(session) as { deleted_at: number | null } | null
    return !!row?.deleted_at
  }

  /*
   * The agent, not the run itself, that has the run's session now: the
   * run's own was unregistered while it worked, or after its end, and the
   * session registered under another ID, by the owner or by itself. It is
   * that agent's: a run's end deletes nothing of another's (the review
   * before 1.6.8: cancelling such a run deleted the agent's session).
   */
  private takenBy(run: any): string | null {
    const agent = run.session_id ? this.d.agentOf(run.session_id) : undefined
    return agent && agent !== run.id ? agent : null
  }

  // Whether a run that is not over holds its session: it is registered in
  // it, or was not registered yet. Its agent may have been unregistered,
  // or its ID moved to another session, while it worked.
  private holds(run: any): boolean {
    return run.state === "starting" || this.sessionOf(run.id) === run.session_id
  }

  // The session that a run's ID is registered in.
  private sessionOf(run: string): string | null {
    return (
      (
        this.db
          .query("SELECT session_id FROM agents WHERE id = ?")
          .get(run) as { session_id: string } | null
      )?.session_id ?? null
    )
  }

  // The host of a run's session (where it was spawned).
  private hostOf(run: any, job: any): string | null {
    return (
      (
        this.db
          .query("SELECT host_id FROM sessions WHERE id = ?")
          .get(run.session_id ?? "") as any
      )?.host_id ??
      run.spawn_host ??
      job?.host_id ??
      null
    )
  }

  // The host's sessions that are runs now (told at its hello: the plugin
  // reports their last replies).
  runSessionsOf(host: string): string[] {
    return (
      this.db
        .query(
          `SELECT r.session_id FROM runs r
           JOIN sessions s ON s.id = r.session_id
           WHERE r.state = 'running' AND s.host_id = ? ORDER BY r.session_id`,
        )
        .all(host) as any[]
    ).map((r) => r.session_id)
  }

  /*
   * A turn of a run's session ended: a finished run's session is removed now
   * (delete_session); past run_usd the run fails; idle with its last reply
   * and nothing pending, it succeeds.
   */
  // (`commands`, 1.6.13: how many of its own still run; null for a turn
  // that says nothing about them: it failed or was interrupted, or it was
  // a compaction)
  turnEnded(
    agent: string,
    reply: string | null,
    pending: boolean,
    commands: number | null = 0,
    works = false,
  ) {
    // (a finished run's session is seen to by sessionTurnEnded, which runs
    // first and goes by the session: the run's ID may be another's by now)
    const run = this.db
      .query("SELECT * FROM runs WHERE id = ? AND state = 'running'")
      .get(agent) as any
    if (!run) return
    const job = this.row(run.job)
    const spent = this.d.spent(agent)
    // its last reply is kept while it works (1.6.13): when the run fails
    // later, it is not lost
    this.db
      .query(
        "UPDATE runs SET cost = ?, result = COALESCE(?, result) WHERE id = ?",
      )
      .run(spent, reply, run.id)
    const cap = this.limits(run, job).usd
    if (cap && spent > cap) {
      this.fail(
        this.runRow(run.id),
        `run cap ($${spent.toFixed(2)} of $${Number(cap).toFixed(2)})`,
      )
      return
    }
    if (!pending && reply) {
      this.endsWith(this.runRow(run.id), reply)
      return
    }
    // (1.9.0: it gave its reply, and nothing of its own works: when what it
    // waits for goes away without a turn, it is over: see held)
    this.db
      .query("UPDATE runs SET held_at = ? WHERE id = ?")
      .run(reply && !works ? this.d.now() : null, run.id)
    /*
     * 1.6.13: it goes on, with commands of its own at work or none. (Its
     * last reply is kept above: a run that did its work and left a command
     * running for good fails at its time limit.)
     */
    if (commands === null) return
    this.db
      .query("UPDATE runs SET waits = ?, waits_at = ? WHERE id = ?")
      .run(commands || null, commands ? this.d.now() : null, run.id)
  }

  // A run ends with its last reply.
  private endsWith(run: any, reply: string) {
    const why = this.readsReply(run) ? saidFailed(reply) : null
    if (why === null) this.succeed(run, reply)
    else this.saysFailed(run, reply, why)
  }

  /*
   * The runs that gave their reply and waited for something of their own
   * that is gone without a turn (1.9.0): a wake whose check said no or that
   * somebody cancelled, a message that was taken back. Through 1.8.4 they
   * stayed `running` until their time limit. (`waits` is set by the server.)
   * Not in the seconds after a hello: see hostBack.
   */
  waits: (run: string, since: number) => boolean = () => true
  private held() {
    for (const run of this.db
      .query(
        "SELECT r.* FROM runs r JOIN agents a ON a.id = r.id " +
          "JOIN sessions s ON s.id = a.session_id " +
          "JOIN hosts h ON h.id = s.host_id " +
          "WHERE r.state = 'running' AND r.held_at IS NOT NULL " +
          "AND r.result IS NOT NULL AND s.busy = 0 AND h.online = 1",
      )
      .all() as any[])
      if (
        this.d.now() - run.held_at >= HELD_MS &&
        !this.waits(run.id, run.held_at)
      )
        this.endsWith(run, run.result)
  }

  /*
   * A machine is back: its plugin has stored what happened meanwhile, a
   * whole turn of the run's perhaps, and says it after its hello.
   */
  hostBack(host: string) {
    this.db
      .query(
        "UPDATE runs SET held_at = ? WHERE held_at IS NOT NULL " +
          "AND session_id IN (SELECT id FROM sessions WHERE host_id = ?)",
      )
      .run(this.d.now(), host)
  }

  // A turn started in a run's session: its end says how the run goes on.
  goesOn(session: string) {
    this.db
      .query("UPDATE runs SET held_at = NULL WHERE session_id = ?")
      .run(session)
  }

  /*
   * A turn started with the end of a command (1.6.13): the run of that
   * session waits for one less. When OpenCode restarts in that turn, its
   * background service goes on with it by itself, and the reply may be the
   * run's result: no command was lost.
   */
  commandEnded(session: string) {
    this.db
      .query(
        "UPDATE runs SET waits = waits - 1 WHERE session_id = ? " +
          "AND state = 'running' AND waits > 0 AND waits_lost IS NULL",
      )
      .run(session)
  }

  // How many commands a run waits for now (1.6.13): none while a turn runs
  // in its session.
  private waitsFor(run: any): number {
    const session = this.db
      .query("SELECT busy FROM sessions WHERE id = ?")
      .get(run.session_id) as { busy: number } | null
    if (!session || session.busy) return 0
    return run.waits || (run.waits_lost ? 1 : 0)
  }

  /*
   * A host's OpenCode runs since `since` (1.6.13): the runs there that a
   * turn before that left with commands at work. Those commands ended with
   * the OpenCode that they ran in, and nobody says so. By that turn, not by
   * what the session does now: a message may have started another one in
   * the new OpenCode, which knows as little. Until the run is told
   * (costs.resumed), no turn's end ends it (index.ts).
   */
  commandsLost(
    host: string,
    since: number,
  ): { run: string; commands: number }[] {
    const rows = this.db
      .query(
        "SELECT r.id AS run, r.waits AS commands FROM runs r " +
          "JOIN sessions s ON s.id = r.session_id " +
          "WHERE r.state = 'running' AND s.host_id = ? AND r.waits > 0 " +
          "AND r.waits_at < ? AND r.waits_lost IS NULL",
      )
      .all(host, since) as { run: string; commands: number }[]
    for (const { run } of rows)
      this.db
        .query("UPDATE runs SET waits_lost = ? WHERE id = ?")
        .run(this.d.now(), run)
    return rows
  }

  // A run's turn failed and will not be retried (or retries ran out).
  // (`message`, 1.8.1: what OpenCode said of it.)
  turnsFailed(agent: string, reason: string, message?: string | null) {
    const run = this.db
      .query("SELECT * FROM runs WHERE id = ? AND state = 'running'")
      .get(agent) as any
    if (run) this.fail(run, reason, false, false, message || null)
  }

  // (one that is another agent's by now stays: 1.6.8)
  private removeSession(run: any) {
    const host = this.hostOf(run, this.row(run.job))
    if (host && run.session_id && !this.takenBy(run))
      this.d.enqueue(host, "remove", { session: run.session_id })
    this.gone(run.id)
  }

  // A run's session is no more, or is asked to go.
  private gone(run: string) {
    this.db
      .query(
        "UPDATE runs SET removed = 1, remove_pending = 0, drop_at = NULL " +
          "WHERE id = ?",
      )
      .run(run)
  }

  /*
   * A failed run's session is kept for agent.run_keep_failed, and then
   * deleted (1.6.7; the owner, 2026-12-23: "yes" to one day). runs.drop_at
   * is the time, for a job that deletes its sessions. A session that is an
   * agent's now, also for a while, is somebody's: it stays, as one that
   * somebody typed into does (turnStartedIn). One whose host is offline, or
   * in which a turn still runs, waits.
   *
   * The plugin looks once more before it deletes the session: whether
   * somebody typed there, and whether it changed after `unused_since`, the
   * last thing the server knows of in it: the run's end, or the last event
   * of a turn there, by OpenCode's clock. Not the time at which the server
   * found it idle or at work (the review: a host that came back after a day
   * made that "now", and hid what had happened there meanwhile). A plugin
   * from before 1.6.7 would delete without a look: the session waits for
   * its update. An answer that does not come, and a deletion that failed,
   * are asked again an hour later.
   */
  private dropSessions(now: number) {
    this.db.exec(
      "UPDATE runs SET drop_at = NULL WHERE drop_at IS NOT NULL " +
        "AND session_id IN (SELECT session_id FROM agents)",
    )
    for (const run of this.db
      .query(
        "SELECT * FROM runs WHERE drop_at IS NOT NULL AND drop_at <= ? " +
          "AND removed = 0",
      )
      .all(now) as any[])
      try {
        const s = this.db
          .query(
            `SELECT s.busy, s.deleted_at, s.turn_event_at, s.host_id,
                    h.online, h.plugin_version AS plugin
             FROM sessions s LEFT JOIN hosts h ON h.id = s.host_id
             WHERE s.id = ?`,
          )
          .get(run.session_id) as any
        if (s?.deleted_at) this.gone(run.id)
        // its host is not on record any more: nobody can be asked
        else if (!s || s.online === null)
          this.db
            .query("UPDATE runs SET drop_at = NULL WHERE id = ?")
            .run(run.id)
        else if (s.online && !s.busy && pluginSince(s.plugin, "1.6.7")) {
          this.d.enqueue(
            s.host_id,
            "remove",
            {
              session: run.session_id,
              unused_since: Math.max(run.ended_at ?? 0, s.turn_event_at ?? 0),
              ended: run.ended_at ?? 0,
            },
            STOP_AGAIN,
          )
          this.db
            .query("UPDATE runs SET drop_at = ? WHERE id = ?")
            .run(now + DROP_AGAIN, run.id)
        }
      } catch {}
  }

  // The plugin's answer to such a deletion (hosts.ts): the session is gone,
  // somebody used it since the server last heard of it, or it failed.
  dropAnswered(
    session: string,
    answer: { ok: boolean; used: boolean; error: string | null },
  ) {
    const run = this.db
      .query(
        "SELECT * FROM runs WHERE session_id = ? AND state = 'failed' " +
          "AND drop_at IS NOT NULL AND removed = 0",
      )
      .get(session) as any
    if (!run) return
    if (answer.used)
      this.db.query("UPDATE runs SET drop_at = NULL WHERE id = ?").run(run.id)
    else if (answer.ok || /not found/i.test(answer.error ?? "")) {
      this.gone(run.id)
      this.d.history.record("run.session_deleted", {
        data: { id: run.id, by: "agent.run_keep_failed" },
      })
    }
  }

  // A turn of a session ended; when it was an ended run's last turn, the
  // session is removed (delete_session) or handed back.
  sessionTurnEnded(session: string, left: number | null = null) {
    const run = this.db
      .query(
        "SELECT * FROM runs WHERE session_id = ? " +
          "AND (remove_pending = 1 OR turn_open = 1)",
      )
      .get(session) as any
    if (run) this.lastTurnEnded(run, false, left)
  }

  /*
   * A turn began in a session (1.6.6, the review: a kept session was
   * watched by nothing once its last turn had ended). In the session of a
   * run that has ended, which is kept and no agent's:
   * - a turn that somebody typed (`how`: a prompt that is not Autocode's
   *   goes into it), and a compaction asked for, are left alone. A last
   *   turn that still counted as running ended without its end being said.
   * - from the first one that somebody typed the session is theirs
   *   (runs.taken_at, 1.6.9): a turn that begins by itself later is their
   *   work going on, and is left alone. Through 1.6.8 it was stopped, with
   *   the Subagents that they had started. An interrupt of the run's own
   *   turn that has not been carried out yet would hit theirs: it is taken
   *   back. (Not from a compaction on: the run may have asked for that.)
   * - any other turn is the run's work going on by itself: the end of a
   *   command it left in the background, a Subagent's result, a turn that
   *   OpenCode resumed, a prompt of Autocode's that was on its way. It is
   *   stopped at once, whatever agent.run_stop_after says: the run is over.
   *   One that was only found at work (a hello's list, the plugin's of
   *   every minute) gets FOUND_WAIT first: the word that somebody typed it
   *   may come behind the list.
   */
  turnStartedIn(session: string, how?: "typed" | "compaction" | "found") {
    const run = this.db
      .query(
        "SELECT * FROM runs WHERE session_id = ? " +
          `AND state IN ${ENDED} AND removed = 0`,
      )
      .get(session) as any
    if (!run) return
    if (how === "typed" || how === "compaction") {
      // nor is it deleted by itself (1.6.7)
      if (run.drop_at !== null)
        this.db.query("UPDATE runs SET drop_at = NULL WHERE id = ?").run(run.id)
      if (how === "typed") {
        if (run.taken_at === null) {
          run.taken_at = this.d.now()
          this.db
            .query("UPDATE runs SET taken_at = ? WHERE id = ?")
            .run(run.taken_at, run.id)
        }
        // (one for an agent that has the session now is Stop All's)
        if (!this.d.agentOf(session)) this.d.takeBackStop(session)
      }
      if (run.turn_open) this.lastTurnEnded(run)
      return
    }
    if (run.taken_at !== null) return
    // the last turn itself, found again (its start said twice): watched on
    if (run.turn_open || this.d.agentOf(session)) return
    this.db.query("UPDATE runs SET turn_open = 1 WHERE id = ?").run(run.id)
    if (how === "found") this.found.set(run.id, this.d.now())
    else this.stop(this.runRow(run.id), this.row(run.job), "after its end")
  }

  // The ended runs in whose sessions a turn was found at work, and when.
  private readonly found = new Map<string, number>()

  /*
   * A run's end is the end of its session's work (1.6.6; the owner,
   * 2026-12-23: "give it 1 minute by def, configurable. make sure jobs with
   * time limits set stricktly enforce them."). The turn that runs in a
   * run's session when the run ends (it called finish inside a step, or
   * failed at its time limit) is its last turn. Through 1.6.5 nothing
   * watched it: the removal of the session waited for its end, with no
   * limit, and a model that went on calling tools worked for hours,
   * counted for nobody (two on 2026-12-22).
   *
   * Each pass: a last turn whose end was not said (its session or its
   * host's record is gone, or the session is idle) is taken as ended. One
   * that runs agent.run_stop_after past the run's end, or past the run's
   * time limit, is stopped. A stop that did not take (also the one at a
   * running run's time limit) is sent again: a minute later, then after 2,
   * 4, 8 minutes and so on, at most an hour apart; the owner is alerted at
   * the second. A session that is to be removed anyway (delete_session) is
   * removed when two interrupts did not end its turn. While the session's
   * host is offline nothing is sent and the minutes do not count: it goes
   * on when the host is back.
   */
  private lastTurns(now: number) {
    // (one run's trouble does not keep the pass from the others)
    for (const run of this.db
      .query("SELECT * FROM runs WHERE turn_open = 1")
      .all() as any[])
      try {
        this.lastTurn(run, now)
      } catch {}
  }

  private lastTurn(run: any, now: number) {
    const s = this.db
      .query(
        `SELECT s.busy, s.deleted_at, h.online, h.id AS host
         FROM sessions s LEFT JOIN hosts h ON h.id = s.host_id
         WHERE s.id = ?`,
      )
      .get(run.session_id ?? "") as any
    // its session is gone, or its host's record is (a host forgotten long
    // after it went offline): nothing is left to stop
    if (!s || s.deleted_at || !s.host) return this.lastTurnEnded(run, true)
    if (!s.busy) return this.lastTurnEnded(run, false, null)
    if (!s.online) {
      // the time to the next try counts from the host's return
      if (run.stop_tries > 0 && now - (run.stop_tried_at ?? 0) >= 10_000)
        this.db
          .query("UPDATE runs SET stop_tried_at = ? WHERE id = ?")
          .run(now, run.id)
      return
    }
    const job = this.row(run.job)
    const found = this.found.get(run.id)
    if (found !== undefined) {
      if (now - found >= FOUND_WAIT) this.stop(run, job, "after its end")
      return
    }
    if (run.stop_tries > 0) {
      const wait = Math.min(
        STOP_AGAIN * 2 ** Math.min(run.stop_tries - 1, 10),
        STOP_AGAIN_MAX,
      )
      if (now - (run.stop_tried_at ?? 0) >= wait) this.stop(run, job, "again")
    } else if (now - run.started_at >= this.limits(run, job).timeout)
      this.stop(run, job, "time limit")
    else if (now - (run.ended_at ?? now) >= this.d.stopAfter(run.id))
      this.stop(run, job, "agent.run_stop_after")
  }

  // Stop All: the last turns that run are stopped now (they are no agents'
  // turns, so the agents' Stop All does not reach them). One on an offline
  // host is stopped by the scheduler when its host is back.
  stopLastTurns() {
    for (const run of this.db
      .query(
        `SELECT r.* FROM runs r JOIN sessions s ON s.id = r.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE r.turn_open = 1 AND r.stop_tries = 0 AND h.online = 1
           AND s.busy = 1 AND s.deleted_at IS NULL`,
      )
      .all() as any[])
      this.stop(run, this.row(run.job), "stop-all")
  }

  // The host's sessions in which an ended run's last turn runs, with their
  // runs' IDs: the plugin keeps them as registered until that turn ends.
  lastTurnsOf(host: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const r of this.db
      .query(
        `SELECT r.session_id, r.id FROM runs r
         JOIN sessions s ON s.id = r.session_id
         WHERE r.turn_open = 1 AND s.busy = 1 AND s.host_id = ?
           AND s.deleted_at IS NULL ORDER BY r.id`,
      )
      .all(host) as any[])
      out[r.session_id] = r.id
    return out
  }

  // The ended run whose turn runs in a session now (its last turn, or one
  // that began by itself after it): for what the session's tools are told.
  endedRunOf(session: string): string | undefined {
    return (
      (
        this.db
          .query(
            "SELECT id FROM runs WHERE session_id = ? AND turn_open = 1 " +
              `AND state IN ${ENDED}`,
          )
          .get(session) as { id: string } | null
      )?.id ?? undefined
    )
  }

  /*
   * A run's session is interrupted (the plugin stops its Subagents first):
   * its last turn, which worked on after the run's end; a turn that began
   * by itself after it; or a turn that the interrupt before did not end.
   * Each is said in History. The first stop of a run's session is told to
   * the run's destination, with what the run cost so far.
   */
  private stop(
    run: any,
    job: any,
    why:
      | "agent.run_stop_after"
      | "time limit"
      | "stop-all"
      | "after its end"
      | "again",
  ) {
    const now = this.d.now()
    const host = this.hostOf(run, job)
    // nobody to tell it to: nothing is said to be stopped
    if (!host || !run.session_id) return
    this.found.delete(run.id)
    const tries = (run.stop_tries ?? 0) + 1
    const cost = this.d.spent(run.id)
    const after = now - (run.ended_at ?? now)
    // two interrupts did not end the turn of a session that is to be
    // removed when it ends: it is removed now
    if (why === "again" && tries > 2 && run.remove_pending) {
      this.db.query("UPDATE runs SET cost = ? WHERE id = ?").run(cost, run.id)
      this.d.history.record("run.stopped", {
        data: { id: run.id, job: run.job, after, tries, removed: true },
      })
      this.lastTurnEnded(run)
      return
    }
    // (one that the host does not take within the minute is dropped: a
    // late one could end a turn that somebody typed into a kept session)
    this.d.enqueue(host, "interrupt", { session: run.session_id }, STOP_AGAIN)
    this.db
      .query(
        "UPDATE runs SET stop_tries = ?, stop_tried_at = ?, " +
          "stopped_at = COALESCE(stopped_at, ?), cost = ? WHERE id = ?",
      )
      .run(tries, now, now, cost, run.id)
    if (why === "again") {
      this.d.history.record("run.stopped", {
        data: { id: run.id, job: run.job, after, tries },
      })
      if (tries === 2)
        this.d.alert(
          `The session of run ${run.id} does not stop`,
          `Autocode interrupted its session ${run.session_id}, and a ` +
            "turn still runs in it a minute later. It is interrupted " +
            "again now, and then after 2, 4, 8 minutes and so on while " +
            "the turn runs; stop the session in OpenCode if that does " +
            "not help.",
        )
      return
    }
    this.d.history.record("run.stopped", {
      data: { id: run.id, job: run.job, after, why },
    })
    // told once for a run: its destination knows of a failure already (and
    // nothing of one run of a batch: 1.8.0)
    if (run.stopped_at || run.batch) return
    const text =
      why === "after its end"
        ? "Its session began to work again by itself after the run " +
          "ended. Autocode stopped it at once."
        : "Its session worked on after the run ended. Autocode stopped " +
          `it ${
            why === "time limit"
              ? "at the run's time limit " +
                `(${formatDuration(this.limits(run, job).timeout)})`
              : why === "stop-all"
                ? "with Stop All"
                : `after ${formatDuration(this.d.stopAfter(run.id))} ` +
                  "(agent.run_stop_after)"
          }.`
    try {
      this.d.tell(
        this.dest(run, job),
        `run ${run.id} was stopped`,
        `${text} The run cost $${cost.toFixed(2)} so far.`,
      )
    } catch {}
  }

  /*
   * A turn of an ended run that was watched is over. Its session is
   * removed when that was owed (delete_session); one that stays is the
   * plugin's no longer: it is told of the un-registration now (unless the
   * session is an agent's again). `gone`: the session was deleted, so
   * there is nothing to remove or tell. `left`: how many of its Subagents
   * still work (null: not known).
   */
  private lastTurnEnded(run: any, gone = false, left: number | null = 0) {
    this.found.delete(run.id)
    // (one that somebody typed in already has it in use)
    const ended = run.taken_at === null && this.endTokens(run.session_id)
    this.db
      .query(
        "UPDATE runs SET turn_open = 0, stop_tries = 0, " +
          "stop_tried_at = NULL WHERE id = ?",
      )
      .run(run.id)
    if (gone) {
      this.db
        .query(
          "UPDATE runs SET removed = 1, remove_pending = 0 " +
            "WHERE id = ? AND remove_pending = 1",
        )
        .run(run.id)
      return
    }
    if (run.remove_pending) {
      this.removeSession(run)
      return
    }
    const host = this.hostOf(run, this.row(run.job))
    if (host && run.session_id && !this.d.agentOf(run.session_id)) {
      this.stopLeft(run, host, left)
      this.d.enqueue(host, "registration", {
        session: run.session_id,
        agent: null,
        ...(ended ? { ended } : {}),
      })
    }
  }

  /*
   * A run's token ends with the run (1.8.3; the owner, 2026-12-30: "a"), as
   * its last turn is over. Through 1.8.2 it lived as long as the session,
   * and one that was printed in a kept session went on working for nobody.
   * The plugin forgets its copy (`ended`): whoever types there later gets a
   * new one. Not in a session that is an agent's by then.
   */
  private endTokens(session: string | null): boolean {
    if (!session || this.d.agentOf(session)) return false
    revokeSessionTokens(this.db, session, this.d.now())
    return true
  }

  /*
   * Once, at the first start of 1.8.3: the same for the runs that ended
   * before it. The plugins are not told: each is updated too, asks then
   * whether its kept tokens still hold, and gets new ones. Where somebody
   * typed since, the token is theirs, as is one made later.
   */
  endOldTokens() {
    const first = this.db
      .query("INSERT OR IGNORE INTO server (key, value) VALUES (?, ?)")
      .run("run_tokens", "ended with their runs since 1.8.3")
    if (!first.changes) return
    this.db
      .query(
        `UPDATE tokens SET revoked_at = ? WHERE kind = 'session'
           AND revoked_at IS NULL
           AND session_id NOT IN (SELECT session_id FROM agents)
           AND EXISTS (SELECT 1 FROM runs r
             WHERE r.session_id = tokens.session_id AND r.turn_open = 0
               AND r.taken_at IS NULL AND r.ended_at >= tokens.created_at)`,
      )
      .run(this.d.now())
  }

  /*
   * What a run that said it failed leaves at work (1.8.2, the review). After
   * a finish that succeeds they go with the session; this one is kept, and
   * its Subagents worked on, counted for nobody. The plugin's interrupt
   * stops them first. (Not when the run's session was stopped already: that
   * stopped them too. One that somebody typed in has no last turn any more,
   * and an interrupt still on its way is taken back: turnStartedIn.)
   */
  private stopLeft(run: any, host: string, left: number | null) {
    if (left === 0 || run.stopped_at) return
    if (run.state !== "failed" || !run.reason?.startsWith(SAYS_SO)) return
    this.d.enqueue(host, "interrupt", { session: run.session_id }, STOP_AGAIN)
    if (!left) return
    // (stopped_at: the turn that their end starts is told to nobody)
    const now = this.d.now()
    this.db
      .query("UPDATE runs SET stopped_at = ?, cost = ? WHERE id = ?")
      .run(now, this.d.spent(run.id), run.id)
    this.d.history.record("run.stopped", {
      data: {
        id: run.id,
        job: run.job,
        after: now - (run.ended_at ?? now),
        why: "subagents",
      },
    })
  }

  // autocode_me finish.
  finish(agent: string, body: any) {
    if (!body || typeof body !== "object")
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, ["result", "failed"])
    const run = this.db
      .query("SELECT * FROM runs WHERE id = ? AND state = 'running'")
      .get(agent) as any
    if (!run)
      throw new AutocodeError(
        "not_a_run",
        `${agent} is not a run of a job`,
        409,
      )
    if (typeof body.result !== "string" || !body.result.trim())
      throw new AutocodeError("bad_request", "finish needs a result")
    if (body.failed !== undefined && typeof body.failed !== "boolean")
      throw new AutocodeError("bad_request", "failed is true or false")
    this.batchesLeft(run)
    // it ends inside the step that called finish
    if (body.failed) this.saysFailed(run, body.result)
    else this.succeed(run, body.result, true)
    return { finished: run.id, state: body.failed ? "failed" : "succeeded" }
  }

  // An agent's batches that are not over (batches.ts).
  openBatches: (agent: string) => {
    id: string
    state: string
    total: number
    waiting: number
    working: number
    waits: string | null
  }[] = () => []

  // The batches that a run was told of when it called finish.
  private readonly left = new Map<string, Set<string>>()

  /*
   * A run calls finish while a batch of its own is not over (1.8.3): once
   * it is told what that stops, and how to wait for it. The next call is
   * taken, unless a batch was started since. One past its cap, or that had
   * its last call, has to end: it is taken at once. (A batch that holds
   * itself has told of it, and tells nothing more: no reason to wait.)
   */
  private batchesLeft(run: any) {
    const open = this.openBatches(run.id).filter((b) => b.state !== "held")
    const told = this.left.get(run.id)
    if (open.every((b) => told?.has(b.id))) return
    const cap = this.limits(run, this.row(run.job)).usd
    if (cap && this.d.spent(run.id) >= cap) return
    if (run.time_told >= TIME_LAST) return
    this.left.set(run.id, new Set(open.map((b) => b.id)))
    const one = open.length === 1 ? open[0]!.id : null
    const list = open.map((b) => {
      const is = [
        b.waiting
          ? `${b.waiting} of ${b.total} not started` +
            (b.waits ? `: ${b.waits}` : "")
          : "",
        b.working ? `${b.working} at work` : "",
      ].filter(Boolean)
      return `${b.id}${is.length ? ` (${is.join(", ")})` : ""}`
    })
    const last = list.pop()
    const works = open.some((b) => b.working)
    throw new AutocodeError(
      "batch_open",
      `not over yet: your batch${one ? "" : "es"} ` +
        `${list.length ? `${list.join(", ")} and ` : ""}${last}. ` +
        "Once this run ends, " +
        (open.some((b) => b.waiting)
          ? "what has not started never will, "
          : "") +
        (works ? "what works goes on, " : "") +
        (works || open.some((b) => b.waiting) ? "and " : "") +
        `nobody is told of the results. To wait for ${one ? "it" : "them"}, ` +
        "end your turn without finish: " +
        `${one ? "its notice" : "a notice of each"} brings you back. To stop ` +
        `${one ? "it" : "one"}: autocode_me action=cancel ` +
        `id=${one ?? "ID"} text=WHY${works ? " running=true" : ""}. To ` +
        "finish all the same, call finish again.",
      409,
    )
  }

  // finish is called inside a turn: the session is at work, also when that
  // turn's start was not heard (1.6.6, the review: such a run had no last
  // turn, and a kept session was watched by nothing).
  private inTurn(run: any) {
    if (!run.session_id) return
    try {
      this.d.atWork(run.session_id)
    } catch {}
  }

  private succeed(run: any, result: string, inStep = false) {
    const job = this.row(run.job)
    if (inStep) this.inTurn(run)
    // the whole result stays in the run; the message is cut
    const whole = result.slice(0, 1_000_000)
    // what it spent up to here. A run that ends with finish ends inside
    // its last step, whose own cost (the context read, the result written)
    // is counted when the step ends: its figure gets a plus, and the
    // starter's status has the whole a moment later.
    const cost = this.d.spent(run.id)
    const said = `$${cost.toFixed(2)}${inStep ? "+" : ""}`
    this.db
      .query(
        "UPDATE runs SET state = 'succeeded', result = ?, ended_at = ?, " +
          "cost = ? WHERE id = ?",
      )
      .run(whole, this.d.now(), cost, run.id)
    this.d.history.record("run.finished", {
      data: { id: run.id, job: run.job, result: whole.slice(0, 2000) },
    })
    // (a batch tells of its runs together: 1.8.0, here and below)
    if (run.batch) return this.end(run, this.deletes(run, job))
    try {
      this.d.tell(
        this.dest(run, job),
        // with what the run cost (1.2.2; the owner, 2026-11-29): an agent
        // had no other way to read it
        `result of run ${run.id} (${said})`,
        this.cutResult(run, whole),
      )
    } catch {}
    this.end(run, this.deletes(run, job))
  }

  // A result as a message has it.
  private cutResult(run: any, whole: string): string {
    return (
      whole.slice(0, MAX_RESULT) +
      (whole.length > MAX_RESULT
        ? "\n\n(cut; the whole result is in the run: autocode job runs " +
          `${run.job} --json, or the Jobs page)`
        : "")
    )
  }

  /*
   * A run ended itself as failed (1.8.2; the owner, 2026-12-29: "2 yes"):
   * it could not do its work. Through 1.8.1 such a run was a success, so a
   * batch neither held nor told of it. It ends as finish does, inside its
   * step, and its session is kept as a failed run's. Nothing broke: whoever
   * the run reports to reads why, and nobody else is alerted. The owner is
   * when no such agent is registered. (`why`: said in its last reply, by a
   * run without `finish`, whose turn is over: 1.8.3.)
   */
  private saysFailed(run: any, result: string, why?: string) {
    const job = this.row(run.job)
    if (why === undefined) this.inTurn(run)
    const whole = result.slice(0, 1_000_000)
    const cost = this.d.spent(run.id)
    const now = this.d.now()
    const { keep, until } = this.keeps(run, job, now)
    const line = firstWords(why ?? whole)
    const reason = SAYS_SO + clip(line ?? "no reason given", SAID_SHOWN)
    this.db
      .query(
        "UPDATE runs SET state = 'failed', reason = ?, ended_at = ?, " +
          "cost = ?, drop_at = ?, result = ? WHERE id = ?",
      )
      .run(reason, now, cost, run.session_id ? until : null, whole, run.id)
    this.d.history.record("run.failed", {
      data: { id: run.id, job: run.job, reason, result: whole.slice(0, 2000) },
    })
    // (first of all: a job whose `to` matches its own runs tells the others)
    this.end(run, keep === 0)
    if (run.batch) return
    const dest = this.dest(run, job)
    const spent = `It cost $${cost.toFixed(2)}${why === undefined ? "+" : ""}.`
    const shown = this.cutResult(run, whole)
    let told = 0
    try {
      told = this.d.tell(
        dest,
        `run ${run.id} failed`,
        `It says itself that it failed. ${spent} Its result:\n${quote(shown)}`,
        "owner",
      )
    } catch {}
    if (!told || dest.split(",").some((to) => to.trim() === "owner"))
      this.d.alert(
        `Run ${run.id} failed: ${reason}`,
        // (its words last: they are markdown here, and a code fence that
        // they leave open would take in what follows)
        `It says itself that it failed. ${spent} ` +
          `${this.keptSession(run, keep, until)}\n\nIts result:\n\n${shown}`,
      )
  }

  // How long the session of a run that failed `now` is kept: `until` that
  // hour, or null. A
  // `keep` of 0: not at all; null: until it is deleted by hand.
  private keeps(run: any, job: any, now: number) {
    // how long its session is kept, for the owner to look at (1.6.7); null:
    // until it is deleted by hand, as the job keeps its sessions. One that
    // the run does not hold any more is not deleted at once (1.6.8); one
    // that is another agent's loses its end at the next pass (dropSessions)
    const time = this.deletes(run, job) ? this.d.keepFailed(run.id) : null
    const keep = time === 0 && !this.holds(run) ? null : time
    return { keep, until: keep ? now + keep : null }
  }

  // What the owner reads of a failed run's session.
  private keptSession(run: any, keep: number | null, until: number | null) {
    const session = this.runRow(run.id)?.session_id
    const other = this.takenBy(run)
    const by = `with autocode job delete-session ${run.id}`
    return !session
      ? "No session was made."
      : other
        ? `Its session ${session} is the agent ${other} now, and stays.`
        : keep === 0
          ? "Its session is deleted (agent.run_keep_failed is 0)."
          : until
            ? `Its session ${session} is kept until ` +
              `${localTime(until, this.d.tz())} for you to look at, then ` +
              "Autocode deletes it (agent.run_keep_failed). Type into " +
              "the session to keep it, or delete it now on the Jobs " +
              `page or ${by}.`
            : `Its session ${session} is kept for you to look at; delete ` +
              `it on the Jobs page or ${by}.`
  }

  // `stopped`: its session was interrupted just now (the time limit)
  // (`waited`, 1.6.13: at its time limit while it waited for a command of
  // its own, which may still run)
  /*
   * (`message`, 1.8.1: what OpenCode and the provider said of the failed
   * turn that ends it. The run keeps it; its starter and the owner read it.
   * Through 1.8.0 both read only the error's type: "Provider returned
   * error" hid a provider's limit of 50 pictures in a request.)
   */
  private fail(
    run: any,
    reason: string,
    stopped = false,
    waited = false,
    message: string | null = null,
  ) {
    const job = this.row(run.job)
    const cost = this.d.spent(run.id)
    const now = this.d.now()
    const { keep, until } = this.keeps(run, job, now)
    // what it said last (1.6.13): it may be the report of a run that was
    // done and waited, for a command or for its compaction
    const last: string | null = this.runRow(run.id)?.result ?? null
    this.db
      .query(
        "UPDATE runs SET state = 'failed', reason = ?, ended_at = ?, " +
          "cost = ?, drop_at = ?, result = ?, error_message = ? WHERE id = ?",
      )
      .run(
        reason,
        now,
        cost,
        run.session_id ? until : null,
        last,
        message,
        run.id,
      )
    this.d.history.record("run.failed", {
      data: { id: run.id, job: run.job, reason },
    })
    if (run.batch) return this.end(run, keep === 0, stopped)
    const dest = this.dest(run, job)
    const session = this.runRow(run.id)?.session_id
    // (the interrupt ends no command: OpenCode 2.4.5)
    const still =
      waited && session && keep !== 0
        ? " The command that it waited for may still run: it ends when the " +
          "run's session is deleted."
        : ""
    // (the agents of a list with the owner in it: the owner has the run's
    // own alert below, one for a failed run)
    // A provider's text goes to the one who started the run, and to nobody
    // else whom the job reports to (its `to` may be a whole team's pattern).
    const starter = (run.how ?? "agent") === "agent"
    const why = !message
      ? ""
      : starter
        ? ` OpenCode said:\n${quote(message)}`
        : " The owner has what OpenCode said of it."
    if (dest !== "owner")
      try {
        this.d.tell(
          dest,
          `run ${run.id} failed`,
          `It failed: ${reason}. It cost $${cost.toFixed(2)}.${still}` +
            why +
            (last
              ? `${message && starter ? "\n" : " "}Its last reply:\n` +
                quote(last)
              : ""),
          "owner",
        )
      } catch {}
    this.d.alert(
      `Run ${run.id} failed: ${reason}`,
      said(message) +
        this.keptSession(run, keep, until) +
        still +
        (last
          ? " What it said last is kept as its result (the Jobs page, or " +
            `autocode job runs ${run.job} --json).`
          : ""),
    )
    this.end(run, keep === 0, stopped)
  }

  /*
   * Cancels a run that starts or works (1.6.8; the owner, 2026-12-23:
   * "message autocode engineer to implement that", of "a way to end a run
   * without waiting out its time limit"). The owner cancels any; an agent
   * (`by`) one that it started, and one whose cost counts for it: a run of
   * a job that it set, whoever started that. An agent says why. The answer
   * names the agent that has the run's session now, when another has.
   */
  cancel(id: string, by: string, body: any) {
    const b = body ?? {}
    if (typeof b !== "object" || Array.isArray(b))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(b, ["text"])
    if (b.text !== undefined && typeof b.text !== "string")
      throw new AutocodeError("bad_request", "text must be a string")
    // (an agent may name a run of its own job by the job's short name)
    const run =
      this.runRow(id) ?? (by === "owner" ? null : this.runRow(`${by}:${id}`))
    if (!run) throw new AutocodeError("no_run", `no run ${id}`, 404)
    if (by !== "owner") {
      if (run.id === by)
        throw new AutocodeError(
          "forbidden",
          "this is your own run: end it with finish",
          403,
        )
      const started = (run.how ?? "agent") === "agent" && run.started_by === by
      if (!started && run.bill_to !== by)
        throw new AutocodeError(
          "forbidden",
          `the run ${run.id} is none of yours: an agent cancels the runs ` +
            "that it started, and those of the jobs that it set",
          403,
        )
    }
    const why = String(b.text ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 500)
    if (!why && by !== "owner")
      throw new AutocodeError(
        "bad_request",
        "say why the run is cancelled (text)",
      )
    if (run.state !== "starting" && run.state !== "running") {
      const how = run.state === "succeeded" || run.state === "failed"
      const at = localTime(run.ended_at ?? run.started_at, this.d.tz())
      throw new AutocodeError(
        "run_over",
        `the run ${run.id} is over: it ${how ? "" : "was "}${run.state} at ` +
          `${at}${run.reason ? ` (${run.reason})` : ""}`,
        409,
      )
    }
    this.cancelled(run, by, why)
    const other = this.takenBy(run)
    return {
      run: this.runView(this.runRow(run.id)),
      ...(other ? { session_agent: other } : {}),
    }
  }

  /*
   * A session was deleted in OpenCode: the run that worked in it is over
   * (1.6.8; through 1.6.7 it counted as working until its time limit, held
   * one of its job's places, and failed then), and the record of a run that
   * had ended has no session any more.
   */
  sessionGone(session: string) {
    for (const run of this.db
      .query("SELECT * FROM runs WHERE session_id = ? AND removed = 0")
      .all(session) as any[]) {
      if (run.state === "running") {
        this.cancelled(run, null, SESSION_GONE)
        continue
      }
      if (run.turn_open) this.lastTurnEnded(run, true)
      this.gone(run.id)
    }
  }

  /*
   * A run is over before its time: the owner or an agent (`by`) cancelled
   * it, or its session was deleted in OpenCode (`by` null). That is no
   * failure: nobody is alerted, and nothing is kept to be looked into. Its
   * destination is told, but for the one who cancelled it. The session of
   * a cancelled run is interrupted, its Subagents first, and then goes as a
   * succeeded run's does (`end`); a session that its host has not been
   * asked for, or not fetched the word of, is not made. One that is
   * another agent's by now goes on (takenBy).
   */
  private cancelled(run: any, by: string | null, why: string) {
    const job = this.row(run.job)
    const cost = this.d.spent(run.id)
    const now = this.d.now()
    const who = by === "owner" ? "the owner" : by
    const reason = who ? `by ${who}${why ? `: ${why}` : ""}` : why
    const host = this.hostOf(run, job)
    const stopped = !!by && !!host && !!run.session_id && !this.takenBy(run)
    // (stopped_at: a later stop of its session is told to nobody)
    this.db
      .query(
        "UPDATE runs SET state = 'cancelled', reason = ?, ended_at = ?, " +
          "cost = ?, stopped_at = ?, result = NULL WHERE id = ?",
      )
      .run(reason, now, cost, stopped ? now : null, run.id)
    this.d.history.record("run.cancelled", {
      data: { id: run.id, job: run.job, by, reason: why || null },
    })
    const said = who
      ? `${by === "owner" ? "The owner" : `Agent ${by}`} cancelled it` +
        (why ? `: ${why.replace(/\.$/, "")}` : "")
      : "Its session was deleted in OpenCode"
    try {
      if (!run.batch)
        this.d.tell(
          this.dest(run, job),
          `run ${run.id} was cancelled`,
          `${said}. It cost $${cost.toFixed(2)} so far.`,
          by,
        )
    } catch {}
    if (!run.session_id && run.instruction_id) this.d.unsend(run.instruction_id)
    // (it waits for a host that is offline, as the one at the time limit
    // does: it is the first try, and a second alerts the owner)
    if (stopped) this.d.enqueue(host, "interrupt", { session: run.session_id })
    this.end(run, !!by && this.deletes(run, job), stopped)
    if (!by) this.gone(run.id)
  }

  /*
   * A run ended: its agent goes (when registered), the asks sent to it go to
   * the owner, and with delete_session its session is removed once the turn
   * that ended it ends (at once when no turn runs). A turn that still runs
   * in its session is the run's last turn (1.6.6, lastTurns): the plugin
   * keeps the session until that turn ends, so it is not told of the
   * un-registration yet. `stopped`: the session was interrupted just now.
   *
   * What is removed is a session that the run holds (1.6.8, the review):
   * not one whose agent was unregistered while the run worked, in which
   * somebody may go on. When another agent has it, nothing there is the
   * run's any more; only the turn that was interrupted is watched.
   */
  private end(run: any, remove: boolean, stopped = false) {
    this.left.delete(run.id)
    const r = this.runRow(run.id)
    // (a prompt that is on its way counts as busy too, and is no turn: one
    // that starts a turn after the run's end is stopped by turnStartedIn)
    const busy =
      !!r?.session_id &&
      !!(
        this.db
          .query(
            "SELECT busy FROM sessions WHERE id = ? " +
              "AND inject_pending_at IS NULL",
          )
          .get(r.session_id) as any
      )?.busy
    const held = this.holds(run)
    const goes = remove && held
    // only while the ID is the run's (another session may hold it)
    const holder = this.sessionOf(run.id)
    if (holder && holder === r?.session_id)
      try {
        this.d.unregister(run.id, busy)
      } catch {}
    // an ask is sent to its run when that starts: it is there also when
    // the run was never registered (1.6.8, the review)
    if (!holder || holder === r?.session_id)
      try {
        this.d.released(run.id)
      } catch {}
    if (!r?.session_id) return
    const other = this.takenBy(r)
    if (other && !stopped) return
    // its prompt, or a compaction, may still wait for its host (1.6.7)
    if (!other) this.d.takeBack(r.session_id)
    if (busy) {
      const now = this.d.now()
      this.db
        .query(
          "UPDATE runs SET turn_open = 1, remove_pending = ?, " +
            "stop_tries = ?, stop_tried_at = ?, stopped_at = ? WHERE id = ?",
        )
        .run(
          goes ? 1 : 0,
          stopped ? 1 : 0,
          stopped ? now : null,
          stopped ? now : null,
          run.id,
        )
      return
    }
    // (somebody may go on in one that the run did not hold any more)
    if (held) this.endTokens(r.session_id)
    if (goes) this.removeSession(r)
  }

  // The owner deletes a kept failed run's session.
  deleteSession(id: string) {
    const run = this.runRow(id)
    if (!run) throw new AutocodeError("no_run", `no run ${id}`, 404)
    if (run.state === "starting" || run.state === "running")
      throw new AutocodeError(
        "run_running",
        `run ${id} is still running; its session goes when it ends`,
        409,
      )
    if (!run.session_id || run.removed)
      throw new AutocodeError(
        "no_session",
        `run ${id} has no session kept`,
        409,
      )
    const other = this.takenBy(run)
    if (other)
      throw new AutocodeError(
        "no_session",
        `the session of run ${id} is the agent ${other} now: it is not ` +
          "the run's to delete",
        409,
      )
    const host = this.hostOf(run, this.row(run.job))
    if (!host) throw new AutocodeError("no_host", "its host is gone", 409)
    this.removeSession(run)
    this.d.history.record("run.session_deleted", { data: { id } })
    return { deleted: run.session_id }
  }

  // The run an ask started (tier 0d's job:<name>).
  runForAsk(ask: string): string | null {
    return (
      (
        this.db
          .query(
            "SELECT id FROM runs WHERE ask_id = ? ORDER BY started_at DESC",
          )
          .get(ask) as any
      )?.id ?? null
    )
  }

  // (a run whose session is still to be deleted stays until then, 1.6.7, and
  // one of a batch as long as its batch, 1.8.0)
  trim(days: number) {
    this.db
      .query(
        "DELETE FROM runs WHERE ended_at IS NOT NULL AND ended_at < ? " +
          "AND drop_at IS NULL " +
          "AND (batch IS NULL OR batch NOT IN (SELECT id FROM batches))",
      )
      .run(this.d.now() - days * 86_400_000)
  }
}
