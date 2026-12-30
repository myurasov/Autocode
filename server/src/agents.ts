/*
 * The agent registry: registers an agent ID to a session, lists agents (the
 * owner's view or the discover view), changes their descriptions, unregisters
 * them, rotates their session tokens, and pauses and resumes them (one, or all
 * at once with stop-all); each change goes into the history, and each
 * registration change is told to the session's plugin (for the agent guide).
 */

import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  checkId,
  isReservedId,
  matchesPattern,
  parsePattern,
} from "@autocode/shared"
import { EffortBack } from "./effort-back.ts"
import type { History } from "./history.ts"
import type { Hosts } from "./hosts.ts"
import { dropAlias, renameAgent } from "./rename.ts"
import { type ErrorView, errorView } from "./retries.ts"
import { type Caller, revokeSessionTokens } from "./tokens.ts"

// What a session does when the ID it asks for is registered: not another
// ID, which would make a second agent beside the one that has the wakes.
const TELL =
  "Do not take another ID in its place: tell the owner, who can move it " +
  "to this session"

/*
 * Registration binds an agent ID to one top-level OpenCode session. Rules, for
 * an ID and a session: a new ID is registered; the same ID from the same
 * session is accepted again; the same ID from another session is refused,
 * and only the owner moves it there (by force when the old session still
 * exists); a session that holds another ID is refused.
 */

const SELECT = `
  SELECT a.id, a.description, a.session_id, a.registered_at, a.last_active,
         a.paused, a.error, a.error_since, a.error_at, a.retries, a.retry_at,
         a.error_message, a.overflow,
         a.filter_step, a.filter_compacting,
         a.model,
         COALESCE(a.model_name, (SELECT n.name FROM model_names n
                                 WHERE n.model = a.model)) AS model_name,
         a.effort, a.answered_model, a.requested_model,
         a.home_model, a.home_effort, a.away_since,
         a.lost_effort, a.lost_at,
         s.host_id, s.directory,
         s.deleted_at, s.busy,
         s.idle_since, s.last_outcome, h.machine, h.online,
         EXISTS (SELECT 1 FROM asks k WHERE k.agent_id = a.id
                 AND k.state = 'open' AND k.job_def IS NULL
                 AND k.wake_def IS NULL) AS asking
  FROM agents a
  JOIN sessions s ON s.id = a.session_id
  JOIN hosts h ON h.id = s.host_id`

export interface AgentView {
  id: string
  description: string
  status: string
  last_active: string
  session?: string
  host?: string
  machine?: string
  directory?: string
  registered_at?: string
  paused?: string
  // a turn of its session runs now, whatever the status says (1.6.1)
  busy?: boolean
  idle_since?: string | null
  last_outcome?: string | null
  model?: string | null
  // the model's name as OpenCode's model list has it ("Fable 5.2")
  model_name?: string | null
  // its model's variant (high, max...), when it runs with one
  effort?: string | null
  // for a claude-agent session: which model answered last, and which was
  // asked for (1.1.0-rc7)
  answered_model?: string | null
  requested_model?: string | null
  // its last turn failed (tier 0b3)
  error?: ErrorView
}

export class Agents {
  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly hosts: Hosts,
    private readonly now: () => number,
    private readonly onUnregister: (agent: string) => void = () => {},
    // A pause takes back what the plugin has not fetched yet.
    private readonly onPause: (agent: string) => void = () => {},
  ) {}

  // What an owner's view adds (tier 0e: the agent's cost).
  extra: (agent: string) => Record<string, unknown> = () => ({})

  // A session asks to register itself: throws when it may not (1.6.6: an
  // ended run's session, while a turn of the run still runs in it).
  registerCheck: (session: string) => void = () => {}

  // A session became an agent's: by a registration, or an ID moved to it.
  onBound: (agent: string, session: string, host: string | null) => void =
    () => {}

  // offline (its host gone or its session deleted), paused, waiting (an open
  // ask: tier 0d), working (a turn runs), error (its last turn failed: tier
  // 0b3), else idle.
  private status(row: any): string {
    if (!row.online || row.deleted_at) return "offline"
    if (row.paused) return "paused"
    // an open question, permission or approval (tier 0d)
    if (row.asking) return "waiting"
    if (row.busy) return "working"
    return row.error ? "error" : "idle"
  }

  // The plugin of the session's host keeps the agent guide's line from these.
  // (`ended`: its run is over, and with it its token: 1.8.3)
  private notice(
    host: string | null,
    session: string,
    agent: string | null,
    ended = false,
  ) {
    if (host)
      this.hosts.enqueue(host, "registration", {
        session,
        agent,
        ...(ended ? { ended } : {}),
      })
  }

  /*
   * When the agent was last active: its session's last turn start, step or
   * turn end, or its own last call; now, while it works (the owner,
   * 2026-11-17: "working agent is active by definition").
   */
  private lastActive(row: any, status: string): string {
    return new Date(
      status === "working" ? this.now() : row.last_active,
    ).toISOString()
  }

  // `text`: with the text of its error (the owner's; an agent's own view
  // of itself has the type alone, 1.6.0)
  ownerView(row: any, text = true): AgentView {
    const status = this.status(row)
    return {
      id: row.id,
      description: row.description,
      status,
      session: row.session_id,
      host: row.host_id,
      machine: row.machine,
      directory: row.directory,
      registered_at: new Date(row.registered_at).toISOString(),
      last_active: this.lastActive(row, status),
      paused: row.paused ?? "",
      // 1.6.1 (the owner, 2026-12-19: "ok, for now impl busy, 1, 3"): a turn
      // of its session runs, as the server last heard. The status is one
      // word, and offline, paused and waiting come before working
      busy: !!row.busy,
      idle_since: row.idle_since
        ? new Date(row.idle_since).toISOString()
        : null,
      last_outcome: row.last_outcome ?? null,
      // its last step's provider/model (the owner, 2026-11-08)
      model: row.model ?? null,
      // its name as OpenCode's model list has it (the owner, 2026-11-17):
      // the one its own step said, else the one any agent's step gave that
      // model, so that one model reads the same in every row
      model_name: row.model_name ?? null,
      // and its effort, the model's variant (the owner, 2026-11-17)
      effort: row.effort ?? null,
      // which model answered a claude-agent session, and which was asked
      // for (1.1.0-rc7)
      answered_model: row.answered_model ?? null,
      requested_model: row.requested_model ?? null,
      ...(row.error ? { error: errorView(row, text) } : {}),
      // 1.5.0: away from its home model, on a substitute (fallback.ts)
      ...(row.home_model
        ? {
            home_model: row.home_model,
            home_effort: row.home_effort ?? null,
            ...(row.away_since == null
              ? {}
              : { away_since: new Date(row.away_since).toISOString() }),
          }
        : {}),
      // 1.5.2: an effort it lost, to be set back (effort-back.ts)
      ...EffortBack.view(row),
      ...this.extra(row.id),
    }
  }

  private discoverView(row: any): AgentView {
    const status = this.status(row)
    return {
      id: row.id,
      description: row.description,
      status,
      last_active: this.lastActive(row, status),
    }
  }

  private byId(id: string): any {
    return this.db.query(`${SELECT} WHERE a.id = ?`).get(id)
  }

  private bySession(session: string): any {
    return this.db.query(`${SELECT} WHERE a.session_id = ?`).get(session)
  }

  touch(session: string) {
    this.db
      .query("UPDATE agents SET last_active = ? WHERE session_id = ?")
      .run(this.now(), session)
  }

  // The agent's own view has `busy` (the owner's view since 1.6.1): a turn
  // runs now, whatever its status (waiting or paused say more), so its
  // idle wakes count from its end.
  me(session: string) {
    const row = this.bySession(session)
    return row
      ? { registered: true, session, agent: this.ownerView(row, false) }
      : { registered: false, session }
  }

  register(caller: Caller, body: any): { status: number; agent: AgentView } {
    if (!body || typeof body !== "object")
      throw new AutocodeError("bad_request", "the body must be an object")
    const id = checkId(body.id, "agent ID")
    if (isReservedId(id))
      throw new AutocodeError(
        "reserved_id",
        id.startsWith("job:")
          ? `${id} is reserved: IDs that start with job: name a job's costs`
          : `${id} is reserved`,
      )
    const description = body.description === undefined ? "" : body.description
    if (typeof description !== "string" || description.length > 1000)
      throw new AutocodeError(
        "bad_request",
        "the description must be text of at most 1000 characters",
      )
    let session = caller.session
    let force = false
    // the owner's answer has an error's text; an agent's own has not
    const mine = caller.kind === "admin"
    if (caller.kind === "admin") {
      session = checkId(body.session, "session ID")
      force = body.force === true
      const known = this.db
        .query("SELECT deleted_at FROM sessions WHERE id = ?")
        .get(session) as any
      if (!known || known.deleted_at)
        throw new AutocodeError(
          "unknown_session",
          `session ${session} is not known or is gone`,
          404,
        )
    }
    if (!session)
      throw new AutocodeError(
        "forbidden",
        "registering needs a session token or the admin token",
        403,
      )
    if (caller.kind !== "admin") this.registerCheck(session)
    const sessionRow = this.db
      .query("SELECT host_id FROM sessions WHERE id = ?")
      .get(session) as any
    const fields = { agent: id, session, host: sessionRow?.host_id ?? null }

    const holder = this.byId(id)
    if (holder?.session_id === session)
      return { status: 200, agent: this.ownerView(holder, mine) }
    const other = this.bySession(session)
    if (other) {
      this.history.record("agent.refused", {
        ...fields,
        data: { reason: "session_has_id", holds: other.id },
      })
      throw new AutocodeError(
        "session_has_id",
        // (a run told to unregister first would do that; the owner may
        // take its ID away: 1.6.8)
        !this.runWorks(other.id)
          ? `this session is already registered as ${other.id}; ` +
              "unregister first"
          : `this session is ${other.id}, a job's run, which still works` +
              (mine
                ? "; unregister it first"
                : ": a run keeps its ID until it ends"),
        409,
      )
    }
    if (holder) {
      /*
       * An agent never takes an ID that is registered, also when the
       * session that held it is gone (the owner, 2026-11-22; until then
       * such an ID moved to the next session that registered it). Only
       * the owner moves an ID, and away from a live session only by force.
       */
      const gone = !!holder.deleted_at
      if (caller.kind !== "admin" || (!gone && !force)) {
        this.history.record("agent.refused", {
          ...fields,
          data: { reason: "id_taken", by: holder.session_id },
        })
        const move = `autocode agents register ${id} --session ${session}`
        throw new AutocodeError(
          "id_taken",
          caller.kind === "admin"
            ? `${id} belongs to another session that is still there ` +
                `(${holder.session_id}); the owner can force the move`
            : gone
              ? `${id} is registered already; the session that held it ` +
                `(${holder.session_id}) is gone. ${TELL}: ${move}`
              : `${id} is registered already, to another session ` +
                `(${holder.session_id}). ${TELL}: ${move} --force`,
          409,
        )
      }
      this.db
        .query(
          "UPDATE agents SET session_id = ?, last_active = ?, error = NULL, " +
            "error_message = NULL, overflow = 0, " +
            "error_since = NULL, error_at = NULL, retries = 0, " +
            "retry_at = NULL, context_tokens = NULL, context_limit = NULL, " +
            "compact_wanted = 0, compact_notified = 0, compacting = 0, " +
            "compact_steps = 0, compact_forced = 0, " +
            // the old session's failure went with it: so did its steps of
            // recovery (the review before 1.4.0-alpha1)
            "filter_step = 0, filter_compacting = 0, " +
            "filter_instruction = NULL, model_step = 0, " +
            "model_instruction = NULL, " +
            // a new session of the ID: nothing of its settings is pending,
            // and nothing of the old session's model is its own (1.4.3)
            "cut_at = NULL, settings_told = NULL, measured = NULL, " +
            "lowered = NULL, model_told = NULL, " +
            // nor is the old session's home model, or its count of
            // failures (1.5.0: fallback.ts)
            "model_failures = 0, fallback_step = 0, " +
            "fallback_instruction = NULL, fallback_to = NULL, " +
            "home_model = NULL, home_effort = NULL, away_since = NULL, " +
            "home_tries = 0, home_trial = 0, home_at = NULL, " +
            // nor an effort that the old session lost (1.5.2:
            // effort-back.ts)
            "lost_model = NULL, lost_effort = NULL, lost_now = NULL, " +
            "lost_at = NULL, lost_tried = NULL, lost_tries = 0, " +
            "lost_instruction = NULL WHERE id = ?",
        )
        .run(session, this.now(), id)
      /*
       * The agent has just come to this session: its idle time, for its
       * expiry and its idle wakes, counts from now. Without this it counted
       * from that session's own last turn, or from the agent's registration
       * when the session had run none, and a moved agent was gone at the
       * next pass (the second review before 1.1.0-rc4).
       */
      this.db
        .query("UPDATE sessions SET idle_since = ? WHERE id = ? AND busy = 0")
        .run(this.now(), session)
      this.history.record("agent.moved", {
        ...fields,
        data: { from: holder.session_id, forced: force && !holder.deleted_at },
      })
      if (!holder.deleted_at)
        this.notice(holder.host_id, holder.session_id, null)
      this.notice(fields.host, session, id)
      this.bound(id, session, fields.host)
      return { status: 200, agent: this.ownerView(this.byId(id), mine) }
    }
    const now = this.now()
    this.db
      .query(
        "INSERT INTO agents (id, session_id, description, registered_at, " +
          "last_active) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, session, description, now, now)
    // an ID that forwarded to a renamed agent is this agent's own now
    dropAlias(this.db, id)
    this.history.record("agent.registered", {
      ...fields,
      data: { description },
    })
    this.notice(fields.host, session, id)
    this.bound(id, session, fields.host)
    return { status: 201, agent: this.ownerView(this.byId(id), mine) }
  }

  private bound(agent: string, session: string, host: string | null) {
    try {
      this.onBound(agent, session, host)
    } catch {}
  }

  /*
   * What the history still knows of an unregistered ID: its last session's
   * machine and folder, and when it was last active (the owner, 2026-11-08:
   * unregistered agents on the Agents tab).
   */
  lastSeen(id: string): {
    machine?: string
    directory?: string
    host?: string
    session?: string
    last_active: string
  } {
    const h = this.db
      .query(
        `SELECT y.at, y.host, y.session, s.directory, ho.machine
         FROM history y
         LEFT JOIN sessions s ON s.id = y.session
         LEFT JOIN hosts ho ON ho.id = y.host
         WHERE y.agent = ? AND y.kind = 'agent.unregistered'
         ORDER BY y.id DESC LIMIT 1`,
      )
      .get(id) as any
    return {
      ...(h?.machine ? { machine: h.machine } : {}),
      ...(h?.directory ? { directory: h.directory } : {}),
      ...(h?.host ? { host: h.host } : {}),
      ...(h?.session ? { session: h.session } : {}),
      last_active: new Date(h?.at ?? 0).toISOString(),
    }
  }

  /*
   * Renames an agent in place (1.1.0): everything that names it moves (see
   * rename.ts), and its session is told its new ID.
   */
  rename(id: string, to: unknown, by: "owner" | "self"): AgentView {
    const renamed = renameAgent(
      { db: this.db, history: this.history, now: this.now },
      checkId(id, "agent ID"),
      to,
      by,
    )
    const row = this.byId(renamed)
    if (!row.deleted_at) this.notice(row.host_id, row.session_id, renamed)
    return this.ownerView(row, by === "owner")
  }

  /*
   * `quiet` (1.6.6): the session's plugin is not told now. A run that ended
   * inside a turn stays the plugin's until that turn ends (jobs.ts tells
   * it then): it goes on reporting the turn's steps, and Autocode's line
   * stays in the system text, so the provider's cache is not missed.
   */
  unregister(
    id: string,
    // "autocode": its run has ended (1.6.10; "owner" was said before)
    by: "self" | "owner" | "expired" | "autocode",
    quiet = false,
  ) {
    const row = this.byId(id)
    if (!row) throw new AutocodeError("not_registered", `no agent ${id}`, 404)
    this.db.query("DELETE FROM agents WHERE id = ?").run(id)
    this.history.record("agent.unregistered", {
      agent: id,
      session: row.session_id,
      host: row.host_id,
      // 1.5.0: away from its own model (the model fallback), its session
      // stays on the substitute: said here, since nothing else will
      data: {
        by,
        ...(row.home_model
          ? { model: row.model, away_from: row.home_model }
          : {}),
      },
    })
    this.onUnregister(id)
    if (!row.deleted_at && !quiet)
      this.notice(row.host_id, row.session_id, null, by === "autocode")
    return { unregistered: id }
  }

  /*
   * A session unregisters itself; not a run of a job that still works. It
   * keeps its ID until it ends (as for a rename): without it the run could
   * not finish, held its place in the job until its time limit, and escaped
   * its cap (1.6.8, the review). The owner may unregister it.
   */
  unregisterSession(session: string) {
    const row = this.bySession(session)
    if (!row)
      throw new AutocodeError(
        "not_registered",
        "this session is not registered",
        404,
      )
    if (this.runWorks(row.id))
      throw new AutocodeError(
        "run_running",
        `${row.id} is a job's run, which still works: a run keeps its ID ` +
          "until it ends. End it with finish (autocode_me action=finish " +
          "result=...): it is unregistered then",
        409,
      )
    return this.unregister(row.id, "self")
  }

  // Whether an agent is a job's run that is not over.
  private runWorks(id: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM runs WHERE id = ? AND state = 'running'")
      .get(id)
  }

  // `text`: the owner's view with an error's text (the owner's own read;
  // the machines' token gets that view without it)
  list(
    match: string | null,
    view: "owner" | "discover",
    text = true,
  ): AgentView[] {
    const pattern = match ? parsePattern(match) : null
    const rows = this.db.query(`${SELECT} ORDER BY a.id`).all() as any[]
    return rows
      .filter((r) => !pattern || matchesPattern(pattern, r.id))
      .map((r) =>
        view === "owner" ? this.ownerView(r, text) : this.discoverView(r),
      )
  }

  // `text`: with its error's text (the owner's read)
  get(id: string, text = true): AgentView {
    const row = this.byId(checkId(id, "agent ID"))
    if (!row) throw new AutocodeError("not_registered", `no agent ${id}`, 404)
    return this.ownerView(row, text)
  }

  patch(id: string, body: any): AgentView {
    const row = this.byId(checkId(id, "agent ID"))
    if (!row) throw new AutocodeError("not_registered", `no agent ${id}`, 404)
    if (body?.description !== undefined) {
      if (
        typeof body.description !== "string" ||
        body.description.length > 1000
      )
        throw new AutocodeError(
          "bad_request",
          "the description must be text of at most 1000 characters",
        )
      this.db
        .query("UPDATE agents SET description = ? WHERE id = ?")
        .run(body.description, id)
      this.history.record("agent.changed", {
        agent: id,
        session: row.session_id,
        data: { description: body.description },
      })
    }
    return this.get(id)
  }

  // Revokes the session's tokens and tells its plugin to get a new one (the
  // instruction carries no token, so none is ever stored in plain text).
  rotate(id: string) {
    const row = this.byId(checkId(id, "agent ID"))
    if (!row) throw new AutocodeError("not_registered", `no agent ${id}`, 404)
    revokeSessionTokens(this.db, row.session_id, this.now())
    this.hosts.enqueue(row.host_id, "token", { session: row.session_id })
    this.history.record("token.rotated", {
      agent: id,
      session: row.session_id,
      host: row.host_id,
    })
    return { rotated: true, agent: id, session: row.session_id }
  }

  pause(idInput: string, by: "owner" | "stop-all" = "owner"): AgentView {
    const id = checkId(idInput, "agent ID")
    const row = this.byId(id)
    if (!row) throw new AutocodeError("not_registered", `no agent ${id}`, 404)
    // the owner's own pause outlasts stop-all's (resume-all leaves it); both
    // replace a cap's (which a new day would lift)
    if (
      !row.paused ||
      row.paused === "cap" ||
      (by === "owner" && row.paused === "stop-all")
    ) {
      this.db.query("UPDATE agents SET paused = ? WHERE id = ?").run(by, id)
      this.history.record("agent.paused", {
        agent: id,
        session: row.session_id,
        data: { by },
      })
      this.automationsOff(id)
    }
    this.onPause(id)
    return this.get(id)
  }

  /*
   * OpenCode's automations are off for an agent (1.4.0): when it is paused
   * (the owner, Stop All, its daily cap) the plugin of its machine pauses
   * the automations aimed at its session, which no pause of Autocode's
   * holds. A machine that does not fetch this within an hour never does:
   * nothing is paused late, long after a Resume.
   */
  automationsOff(id: string) {
    const row = this.byId(id)
    if (row?.host_id && row.session_id)
      this.hosts.enqueue(
        row.host_id,
        "automations",
        { session: row.session_id },
        60 * 60_000,
      )
  }

  resume(idInput: string): AgentView {
    const id = checkId(idInput, "agent ID")
    const row = this.byId(id)
    if (!row) throw new AutocodeError("not_registered", `no agent ${id}`, 404)
    if (row.paused) {
      // a cap's pause, resumed by the owner, holds off for the day
      this.db
        .query(
          "UPDATE agents SET paused = '', cap_override = " +
            "CASE WHEN paused = 'cap' THEN cap_day ELSE cap_override END " +
            "WHERE id = ?",
        )
        .run(id)
      this.history.record("agent.resumed", {
        agent: id,
        session: row.session_id,
        data: { was: row.paused },
      })
    }
    return this.get(id)
  }

  /*
   * Pauses every agent that is not paused yet and interrupts the session of
   * every agent whose host is online (the server may not know of every turn);
   * an interrupt not fetched within two minutes is dropped, so a host that
   * returns later never cuts an unrelated turn.
   */
  stopAll() {
    const rows = this.db.query(`${SELECT} ORDER BY a.id`).all() as any[]
    const paused: string[] = []
    const interrupted: string[] = []
    for (const r of rows) {
      if (!r.paused || r.paused === "cap") {
        this.pause(r.id, "stop-all")
        paused.push(r.id)
      } else this.onPause(r.id)
      if (r.online && !r.deleted_at) {
        this.hosts.enqueue(
          r.host_id,
          "interrupt",
          { session: r.session_id },
          120_000,
        )
        interrupted.push(r.session_id)
      }
    }
    this.history.record("stop_all", { data: { paused, interrupted } })
    return { paused, interrupted }
  }

  // Resumes the agents stop-all paused; the owner's own pauses stay.
  resumeAll() {
    const rows = this.db
      .query("SELECT id FROM agents WHERE paused = 'stop-all' ORDER BY id")
      .all() as { id: string }[]
    for (const r of rows) this.resume(r.id)
    const resumed = rows.map((r) => r.id)
    this.history.record("resume_all", { data: { resumed } })
    return { resumed }
  }

  agentOfSession(session: string): string | undefined {
    return (
      this.db
        .query("SELECT id FROM agents WHERE session_id = ?")
        .get(session) as any
    )?.id
  }
}
