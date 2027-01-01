/*
 * Hosts on the server: the plugin channel's hello, long poll and events, the
 * instruction queue of each host, the sessions hosts report, the OpenCode
 * process each runs in and whether it can set shell values, and which hosts
 * are online.
 */

import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  checkId,
  errorText,
  isAutocodePrompt,
  MIN_OPENCODE,
  opencodeTooOld,
  opencodeTooOldText,
  VERSION,
} from "@autocode/shared"
import { unpromptedCause } from "./causes.ts"
import type { History } from "./history.ts"
import { noteProviderTools } from "./provider-tools.ts"
import { middleOut } from "./quote.ts"
import { revokeSessionTokens } from "./tokens.ts"

/*
 * The plugin channel. A host is one plugin instance: one OpenCode server's
 * workspace folder on one machine. It says hello, long-polls for instructions,
 * acknowledges them and reports events. A newer instance of the same host
 * supersedes the older one.
 */

export interface ChannelOptions {
  serverId: string
  pollWait: number
  offlineAfter: number
  redeliverAfter: number
  // After a poll ends, how long the host still counts as in use for an instance
  // that asks without takeover.
  takeoverGraceMs?: number
}

const DAY = 24 * 3600_000
const MAX_SESSIONS = 2000

export interface Instruction {
  id: string
  type: string
  payload: unknown
  created_at: string
  attempts: number
}

function text(value: unknown, name: string, max = 4096): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max)
    throw new AutocodeError(
      "bad_request",
      `${name} must be text of 1 to ${max} characters`,
    )
  return value
}

// What one poll for several folders answers (nextOf): only the folders that
// have something, each with its instructions or with why it is not served.
// An entry names the instance too: after a reload, a folder's older plugin
// and its newer one are in the same line for a moment.
export interface LineEntry {
  host: string
  instance: string
  instructions?: Instruction[]
  error?: { status: number; code: string; message: string }
}

function linePoll(body: any): {
  line: string
  seq: number
  wait: number
  hosts: { host: string; instance: string }[]
} {
  const line = text(body?.line, "line", 100)
  const number = (value: unknown, name: string) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new AutocodeError(
        "bad_request",
        `${name} must be a number of 0 or more`,
      )
    return value
  }
  const seq = number(body.seq, "seq")
  const wait = number(body.wait, "wait")
  if (!Array.isArray(body.hosts) || !body.hosts.length)
    throw new AutocodeError("bad_request", "hosts must be a list of folders")
  return {
    line,
    seq,
    wait,
    hosts: body.hosts.map((h: any) => ({
      host: text(h?.host, "host"),
      instance: text(h?.instance, "instance", 200),
    })),
  }
}

// What starts a turn that the server did not hear of: it is in the plugin's
// list of the sessions at work.
const FOUND = Symbol("found at work")
// How much is kept of a run's last reply, its result: its start and its end.
const MAX_REPLY = 32_000

const superseded = (id: string, instance: string | null) =>
  new AutocodeError(
    "superseded",
    `instance ${instance} of host ${id} was superseded by a newer one`,
    409,
  )

const tokenReplaced = () =>
  new AutocodeError("unauthorized", "the consumer token was replaced", 401)

/*
 * The OpenCode process a plugin reports in its hello: a short kind (service,
 * serve, run, tui, ...) and a process ID. A missing or malformed one is left
 * empty, so older plugins still say hello.
 */
function processOf(value: any): { kind: string; pid: number | null } {
  const kind =
    typeof value?.kind === "string" && /^[a-z][a-z-]{0,19}$/.test(value.kind)
      ? value.kind
      : ""
  const pid =
    Number.isInteger(value?.pid) && value.pid > 0 && value.pid < 2 ** 31
      ? value.pid
      : null
  return { kind, pid }
}

/*
 * Whether a host's last hello was refused because its OpenCode is older than
 * the minimum: a refused host has no instance (see hello). A record that
 * holds an older version from the time before the minimum, offline since, is
 * not one: it is just offline (found on the live data before 1.0.0: weeks-old
 * folders all showed as "too old").
 */
export function refusedAsOld(h: {
  instance?: string | null
  opencode_version?: string | null
}): boolean {
  return h.instance === "" && opencodeTooOld(h.opencode_version ?? "")
}

/*
 * How long after a session's failed turn a turn that nothing started is
 * taken for OpenCode's own, empty one (1.4.2): seen live 2 and 51 ms after
 * the failure. A turn that starts later is somebody's.
 */
export const EMPTY_AFTER_MS = 10_000

export class Hosts {
  // Raised when the consumer token is replaced: polls opened with the old one
  // end (the review before 1.0.0).
  private epoch = 0
  // the newest poll of each line, an OpenCode process's folders (1.6.9)
  private readonly lines = new Map<string, { seq: number; end: () => void }>()
  private readonly polling = new Map<string, number>()
  // Real time of each host's last poll end (not the server clock, which tests
  // may fake).
  private readonly lastPoll = new Map<string, number>()
  private readonly waiters = new Map<string, Set<() => void>>()
  // Called when a registered agent's turn ends (the retries, tier 0b3).
  // `reply`: the turn's last text (tier 0f: a run's result); `background`:
  // how many of its Subagents still work (OpenCode 2.3 runs them in the
  // background; a run does not end while any does); `empty`: a turn that
  // nothing started and in which the model was not asked (1.4.2);
  // `message`: a failed turn's text, masked (1.6.0)
  onTurnEnded: (
    agent: string,
    outcome: string,
    error: string | null,
    reply: string | null,
    background: number,
    commands: number,
    empty: boolean,
    message?: string,
  ) => void = () => {}
  // The host's sessions that are runs of jobs now (tier 0f).
  runsOf: (host: string) => string[] = () => []
  // the host's sessions in which an ended run's last turn runs, with their
  // runs' IDs (1.6.6)
  lastTurnsOf: (host: string) => Record<string, string> = () => ({})
  // A question or permission opened or settled in a session (tier 0d).
  onAsk: (host: string, event: any) => void = () => {}
  // A model step's cost (tier 0e), and a turn cut by a lost OpenCode.
  onCost: (event: any) => void = () => {}
  // A session showed life: its turn started or ended, or it ran a step.
  onActivity: (session: string) => void = () => {}
  // A session's turn started: from which prompt of Autocode's (an
  // injection's ID; for a turn that OpenCode's own notice started, the
  // prompt of the turn before it), or null for the owner's (1.1.0).
  // `kind`: what started it, a cause's name (1.1.0-rc7).
  // `how` (1.6.6): "typed", a prompt that is not Autocode's goes into it;
  // "compaction", it is one, which somebody or the session asked for;
  // "found", it was found at work, and the word of what started it may
  // still come (1.6.9).
  onTurnStarted: (
    session: string,
    cause: string | null,
    kind: string,
    how: "typed" | "compaction" | "found" | undefined,
  ) => void = () => {}
  /*
   * 1.6.4: OpenCode said that a compaction of an agent's session ended
   * (`ok`) or failed (`error`: its text); `input`: the ID of the input it
   * was (what OpenCode answered the plugin's request for one).
   */
  onCompactionEnded: (
    agent: string,
    ok: boolean,
    error?: string,
    input?: string,
  ) => void = () => {}
  // 1.6.5: OpenCode delivered a prompt that the plugin had put into a
  // running turn (a steer), or cancelled it; `prompt`: its ID, the
  // injection's. And: a host's plugin no longer knows what it steered.
  onInputDelivered: (session: string, prompt: string) => void = () => {}
  onInputCancelled: (session: string, prompt: string) => void = () => {}
  onInputsUnknown: (host: string) => void = () => {}
  // Calls to a model that failed after they had begun to answer, and start
  // again, several in a row (1.6.10).
  onCallFailing: (event: any) => void = () => {}
  // What a prompt of Autocode's (an injection) gives the turn it starts,
  // and what started the turn that started a known work (1.1.0-rc7).
  // The session's model, said with a turn's start; and which model
  // answered a claude-agent session (1.1.0-rc7).
  onTurnModel: (event: any) => void = () => {}
  onAnswered: (event: any) => void = () => {}
  promptKind: (injection: string) => string = () => "other"
  workKind: (session: string, ref: unknown) => string | undefined = () =>
    undefined
  // Work that outlives its turn (1.1.0-rc2, exact attribution): the plugin
  // reported one, and the prompt of the turn that started a known one
  // (null: no prompt's turn did; undefined: not known).
  onWorkStarted: (session: unknown, ref: unknown, parent: unknown) => void =
    () => {}
  workCause: (session: string, ref: unknown) => string | null | undefined =
    () => undefined
  onCut: (session: string) => void = () => {}
  // A prompt was on its way to a session, and its OpenCode went away before
  // a turn began (1.10.0).
  onNoTurn: (session: string) => void = () => {}
  // a turn started with a notice of OpenCode's: the end of a command or of
  // a Subagent (`ref`, its ID), 1.6.13
  onNotice: (session: string, ref: string) => void = () => {}
  // a hello said since when its OpenCode process runs (1.6.13)
  onProcess: (host: string, since: number) => void = () => {}
  // A host said hello (the loader alerts again after a new outage), with
  // the plugin's body (its pending forms and requests, per session).
  onHello: (host: string, body: any) => void = () => {}
  // another instance of the host said hello (its OpenCode started again)
  onNewInstance: (host: string) => void = () => {}
  // steps read from OpenCode's records: a session's earlier ones, and a
  // compaction's (1.1.0-rc3)
  onPastCost: (event: any) => void = () => {}
  // what a session spent outside its steps: a cache warming ping, as the
  // plugin found it in the session's totals (1.1.2)
  onUsageCost: (event: any) => void = () => {}
  // the plugin answered an `account` instruction: its report is whole, or
  // it could not read its OpenCode
  onAccounted: (
    session: string,
    ok: boolean,
    result: any,
    error: string | null,
  ) => void = () => {}
  // A session's turn ended (registered or not; its forms are gone). `left`
  // (1.8.2): how many of its Subagents still work; null: not known, as only
  // a turn that succeeded says it.
  onSessionTurnEnded: (session: string, left: number | null) => void = () => {}
  // The plugin paused OpenCode automations of an agent's session (1.4.0).
  onAutomations: (
    session: string,
    why: "registration" | "pause",
    automations: { id: string; name: string }[],
  ) => void = () => {}
  // A host whose OpenCode is older than the minimum said hello (the owner's
  // alert, once while it is open).
  onTooOld: (host: string, machine: string, version: string) => void = () => {}
  // A host reported an agent's session that another host holds, and did
  // not get it (1.3.2: the owner's alert, once). `online`: the holder is.
  onCopy: (
    host: string,
    session: string,
    agent: string,
    holder: string,
    online: boolean,
  ) => void = () => {}

  /*
   * A session stays on its host (1.3.2; the owner, 2026-11-30: "a second
   * host can't take over a session that is already on another online
   * host, and that host's session.deleted can't delete it"). A session
   * that was exported on one machine and imported on another keeps its
   * ID, and both OpenCodes list it; whoever reported it last was its
   * host, so the hello of a machine with a stale copy took a working
   * agent's session, and its prompts went to the copy.
   *
   * The hosts that were online when the server stopped keep their
   * sessions for offlineAfter after its start: the plugins need that time
   * to come back, else the first hello after a restart would take the
   * sessions of a host that has not returned yet.
   */
  private readonly startedAt: number
  private readonly onlineAtStart: Set<string>
  // when a refused claim was last said in History, per session and host
  private readonly refusedAt = new Map<string, number>()

  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly now: () => number,
    private readonly options: ChannelOptions,
  ) {
    this.startedAt = now()
    this.onlineAtStart = new Set(
      (
        db.query("SELECT id FROM hosts WHERE online = 1").all() as {
          id: string
        }[]
      ).map((row) => row.id),
    )
  }

  // The host that holds a session, or undefined (none, or it is deleted).
  holder(session: string): string | undefined {
    const row = this.db
      .query("SELECT host_id, deleted_at FROM sessions WHERE id = ?")
      .get(session) as { host_id: string; deleted_at: number | null } | null
    return row && !row.deleted_at ? row.host_id : undefined
  }

  // Online as the Hosts tab shows it, or not yet back after a start.
  private holds(host: string): boolean {
    const row = this.db
      .query("SELECT online FROM hosts WHERE id = ?")
      .get(host) as { online: number } | null
    if (!row) return false
    return (
      !!row.online ||
      (this.onlineAtStart.has(host) &&
        this.now() - this.startedAt < this.options.offlineAfter * 1000)
    )
  }

  private machineOf(host: string): string | undefined {
    return (
      this.db.query("SELECT machine FROM hosts WHERE id = ?").get(host) as {
        machine: string
      } | null
    )?.machine
  }

  private agentOf(session: string): string | undefined {
    return (
      this.db
        .query("SELECT id FROM agents WHERE session_id = ?")
        .get(session) as { id: string } | null
    )?.id
  }

  /*
   * A host reports a session that another host holds: a claim. `by`: what
   * claimed (hello, session.created, token, turn.started). The caller
   * moves the session when the claim counts.
   *
   * - The holder is on the same machine: it moves (a session moved to
   *   another folder: one OpenCode has a session once).
   * - The holder is online, on another machine: refused (a copy of the
   *   session there).
   * - The holder is offline: it moves, as before; but an agent's session
   *   only when it is USED on the other machine (a token for it, a turn of
   *   it), not when it is merely listed or appeared there. A hello lists
   *   what a folder has: if that moved an agent's session once its
   *   machine was away for a minute, the machine with a stale copy would
   *   take the agent, and the agent's own machine would be the one
   *   refused when it returns (the review before 1.3.2).
   *
   * A session that goes to another machine leaves its tokens behind: what
   * the first machine's plugin holds no longer acts for it, and the new
   * holder's plugin is told to get one of its own. History says a move,
   * and a refusal at most once an hour for a session and a host.
   */
  private claims(
    host: string,
    session: string,
    holder: string,
    by: string,
  ): boolean {
    const agent = this.agentOf(session)
    const same = this.machineOf(host) === this.machineOf(holder)
    const used = by === "token" || by === "turn.started"
    if (!same && (this.holds(holder) || (agent && !used))) {
      this.refused(host, session, holder, by)
      return false
    }
    this.history.record("session.moved", {
      host,
      session,
      ...(agent ? { agent } : {}),
      data: { from: holder, by },
    })
    if (!same) {
      revokeSessionTokens(this.db, session, this.now())
      // a token request gets its token as its answer
      if (agent && by !== "token") this.enqueue(host, "token", { session })
    }
    /*
     * The new holder's plugin learns that the session is an agent's:
     * else it takes it for nobody's until its next hello, reports no
     * costs of its steps and forwards no questions (the review's second
     * look before 1.3.2).
     */
    if (agent) this.enqueue(host, "registration", { session, agent })
    return true
  }

  private refused(host: string, session: string, holder: string, by: string) {
    const key = `${session} ${host}`
    const last = this.refusedAt.get(key)
    if (last !== undefined && this.now() - last < 3_600_000) return
    this.refusedAt.set(key, this.now())
    const agent = this.agentOf(session)
    this.history.record("session.claim_refused", {
      host,
      session,
      ...(agent ? { agent } : {}),
      data: { holder, by },
    })
    // the owner's alert: a copy of an agent's session is elsewhere
    if (agent && by !== "session.deleted")
      try {
        this.onCopy(host, session, agent, holder, this.holds(holder))
      } catch {}
  }

  private row(id: string): any {
    return this.db.query("SELECT * FROM hosts WHERE id = ?").get(id)
  }

  private known(id: string): any {
    checkId(id, "host ID")
    const host = this.row(id)
    if (!host)
      throw new AutocodeError(
        "unknown_host",
        `host ${id} has not said hello`,
        404,
      )
    return host
  }

  // A host whose OpenCode was refused as older than the minimum is not
  // served.
  requireSupported(id: string) {
    const row = this.row(id)
    if (row && refusedAsOld(row))
      throw new AutocodeError(
        "opencode_too_old",
        opencodeTooOldText(row.opencode_version),
        426,
      )
  }

  private markOnline(id: string, wasOnline: boolean) {
    this.db
      .query("UPDATE hosts SET online = 1, last_seen = ? WHERE id = ?")
      .run(this.now(), id)
    if (!wasOnline) this.history.record("host.online", { host: id })
  }

  /*
   * The sessions a plugin reports: IDs, or {id, directory} with the session's
   * folder. An entry that is not a valid session is skipped (one bad entry must
   * not stop the hello for good), and at most MAX_SESSIONS are taken.
   */
  private reportedSessions(
    value: unknown,
    directory: string,
  ): { id: string; directory: string }[] {
    if (value === undefined) return []
    if (!Array.isArray(value))
      throw new AutocodeError("bad_request", "sessions must be a list")
    const out: { id: string; directory: string }[] = []
    for (const item of value.slice(0, MAX_SESSIONS)) {
      try {
        const id = checkId(
          typeof item === "string" ? item : item?.id,
          "session ID",
        )
        const own = typeof item === "object" && item?.directory !== undefined
        out.push({
          id,
          directory: own ? text(item.directory, "directory") : directory,
        })
      } catch {}
    }
    return out
  }

  /*
   * Records sessions of a host; a session the server knows was deleted
   * stays deleted, and one that another host holds stays there unless the
   * claim counts (1.3.2: claims). Returns the sessions that were refused.
   */
  noteSessions(
    host: string,
    sessions: { id: string; directory: string }[],
    by = "report",
  ): string[] {
    const upsert = this.db.prepare(
      `INSERT INTO sessions (id, host_id, directory, created_at, last_seen)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         host_id = excluded.host_id, last_seen = excluded.last_seen,
         directory = CASE WHEN excluded.directory = ''
           THEN sessions.directory ELSE excluded.directory END
       WHERE sessions.deleted_at IS NULL`,
    )
    const now = this.now()
    const kept: string[] = []
    this.db.transaction(() => {
      for (const s of sessions) {
        const holder = this.holder(s.id)
        if (holder && holder !== host && !this.claims(host, s.id, holder, by)) {
          kept.push(s.id)
          continue
        }
        upsert.run(s.id, host, s.directory, now, now)
      }
    })()
    return kept
  }

  /*
   * Whether an event of a session counts from this host (1.3.2): from its
   * holder. Another host's start of a turn is a claim (the session is
   * used there). Its session.deleted never is (nobody takes a session in
   * order to delete it): from another machine it is dropped, so a copy
   * can be deleted without harm; from another folder of the holder's
   * machine it counts, since every folder's plugin of an OpenCode sees
   * the deletion of that OpenCode's session. Nothing else of a host that
   * does not hold the session counts.
   */
  private own(host: string, session: string, type: string): boolean {
    const holder = this.holder(session)
    if (!holder || holder === host) return true
    if (type === "session.deleted") {
      if (this.machineOf(host) === this.machineOf(holder)) return true
      this.refused(host, session, holder, type)
      return false
    }
    if (type !== "turn.started") return false
    if (!this.claims(host, session, holder, type)) return false
    this.db
      .query("UPDATE sessions SET host_id = ?, last_seen = ? WHERE id = ?")
      .run(host, this.now(), session)
    return true
  }

  hello(id: string, body: any) {
    checkId(id, "host ID")
    if (!body || typeof body !== "object")
      throw new AutocodeError("bad_request", "hello needs a body")
    const instance = text(body.instance, "instance", 200)
    const machine = text(body.machine ?? id.split(":")[0], "machine", 255)
    const directory = text(body.directory ?? "/", "directory")
    const opencode =
      typeof body.opencode?.version === "string" ? body.opencode.version : ""
    const plugin =
      typeof body.plugin?.version === "string" ? body.plugin.version : ""
    const { kind, pid } = processOf(body.process)
    const shellValues =
      typeof body.shell_values === "boolean" ? Number(body.shell_values) : null
    const now = this.now()
    const before = this.row(id)
    /*
     * An OpenCode older than the minimum (the owner, 2026-11-17) is refused
     * with the reason: its host is listed, offline, with that version, so the
     * owner sees why; a host a current instance serves stays as it is.
     */
    if (opencodeTooOld(opencode)) {
      const served =
        before?.online &&
        before.instance !== instance &&
        !opencodeTooOld(before.opencode_version)
      if (!served) {
        this.db
          .query(
            `INSERT INTO hosts (id, machine, directory, instance,
               opencode_version, plugin_version, process_kind, process_pid,
               shell_values, online, first_seen, last_seen)
             VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 0, ?, ?)
             ON CONFLICT (id) DO UPDATE SET
               machine = excluded.machine, directory = excluded.directory,
               instance = '', opencode_version = excluded.opencode_version,
               plugin_version = excluded.plugin_version,
               process_kind = excluded.process_kind,
               process_pid = excluded.process_pid,
               shell_values = excluded.shell_values,
               tool_providers = NULL, online = 0, last_seen = excluded.last_seen`,
          )
          .run(
            id,
            machine,
            directory,
            opencode,
            plugin,
            kind,
            pid,
            shellValues,
            now,
            now,
          )
        if (before?.online) this.history.record("host.offline", { host: id })
        // its sessions' tokens go too: an older plugin, or a script that
        // holds one, is not served either (the review before 1.0.0); after
        // the update the plugin gets new ones
        this.db
          .query(
            `UPDATE tokens SET revoked_at = ?
             WHERE kind = 'session' AND revoked_at IS NULL AND session_id IN
               (SELECT id FROM sessions WHERE host_id = ?)`,
          )
          .run(now, id)
        this.onTooOld(id, machine, opencode)
      }
      throw new AutocodeError(
        "opencode_too_old",
        opencodeTooOldText(opencode),
        426,
      )
    }
    const sessions = this.reportedSessions(body.sessions, directory)
    /*
     * An instance that was superseded asks without takeover: it gets the host
     * back only once the current one is gone (no poll open, and none in the
     * last 2 seconds by default, which covers the gap between two polls).
     */
    const grace = this.options.takeoverGraceMs ?? 2000
    const busy =
      (this.polling.get(id) ?? 0) > 0 ||
      Date.now() - (this.lastPoll.get(id) ?? 0) < grace
    if (
      body.takeover === false &&
      before &&
      before.instance !== instance &&
      busy
    )
      throw new AutocodeError(
        "host_busy",
        `host ${id} is in use by a newer instance`,
        409,
      )
    this.db
      .query(
        `INSERT INTO hosts (id, machine, directory, instance, opencode_version,
           plugin_version, process_kind, process_pid, shell_values, online,
           first_seen, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           machine = excluded.machine, directory = excluded.directory,
           tool_providers = CASE WHEN instance = excluded.instance
             THEN tool_providers END,
           instance = excluded.instance,
           opencode_version = excluded.opencode_version,
           plugin_version = excluded.plugin_version,
           process_kind = excluded.process_kind,
           process_pid = excluded.process_pid,
           shell_values = excluded.shell_values,
           online = 1, last_seen = excluded.last_seen`,
      )
      .run(
        id,
        machine,
        directory,
        instance,
        opencode,
        plugin,
        kind,
        pid,
        shellValues,
        now,
        now,
      )
    this.noteSessions(id, sessions, "hello")
    if (Array.isArray(body.active)) this.noteActive(id, body.active, true)
    // 1.6.13: when its OpenCode started, by this server's clock
    const up = body.process?.up
    if (typeof up === "number" && Number.isFinite(up) && up >= 0)
      try {
        this.onProcess(id, this.now() - up * 1000)
      } catch {}
    if (!before?.online)
      this.history.record("host.online", {
        host: id,
        data: { machine, directory, opencode, plugin },
      })
    if (before && before.instance !== instance) {
      this.wake(id)
      try {
        this.onNewInstance(id)
      } catch {}
    }
    try {
      this.onHello(id, body)
    } catch {}
    return {
      server: { id: this.options.serverId, version: VERSION },
      host: id,
      // this hello made the host's record (a new folder, or one whose
      // record went: server.host_expire_after, 1.0.1): the tokens its sessions
      // held are gone with the old record, and the plugin drops them
      created: !before,
      // shared: one poll may ask for several folders (nextOf, 1.6.9)
      poll: { wait: this.options.pollWait, shared: true },
      sessions: this.sessionsOf(id),
      // with the sessions of ended runs whose last turn still runs, under
      // their runs' IDs (1.6.6): the plugin keeps them until that turn ends
      registered: { ...this.lastTurnsOf(id), ...this.registeredOf(id) },
      // sessions that are runs of jobs (their turns report their last reply)
      runs: this.runsOf(id),
    }
  }

  // The host's registered sessions and their agent IDs (for the agent guide).
  registeredOf(id: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const r of this.db
      .query(
        `SELECT a.session_id, a.id FROM agents a
         JOIN sessions s ON s.id = a.session_id
         WHERE s.host_id = ? AND s.deleted_at IS NULL ORDER BY a.id`,
      )
      .all(id) as any[])
      out[r.session_id] = r.id
    return out
  }

  /*
   * After a reconnect the plugin says which of its sessions run a turn now:
   * those are busy, the host's others idle (from now, when they were busy).
   * One the server had busy that no longer is, at a hello (OpenCode came
   * back), had its turn cut (tier 0e), unless its turn.ended follows.
   */
  private noteActive(id: string, active: unknown[], atHello = false) {
    const busy = new Set(active.filter((s) => typeof s === "string"))
    const now = this.now()
    for (const r of this.db
      .query(
        "SELECT id, busy, inject_pending_at FROM sessions " +
          "WHERE host_id = ? AND deleted_at IS NULL",
      )
      .all(id) as any[]) {
      if (busy.has(r.id) && !r.busy) {
        this.turnStarted(r.id, undefined, FOUND)
        // it runs already: its next step is not its first (1.1.0-rc7)
        this.db
          .query("UPDATE sessions SET turn_steps = 1 WHERE id = ?")
          .run(r.id)
      } else if (!busy.has(r.id) && r.busy) {
        this.db
          .query(
            "UPDATE sessions SET busy = 0, idle_since = ?, " +
              "inject_pending_at = NULL WHERE id = ?",
          )
          .run(now, r.id)
        // a prompt handed over that started no turn is not a cut turn
        if (atHello)
          try {
            if (r.inject_pending_at) this.onNoTurn(r.id)
            else this.onCut(r.id)
          } catch {}
      }
    }
  }

  /*
   * A session that is at work, as its own call shows (1.6.6: a run calls
   * finish inside a turn), though the server has no turn of it: the turn's
   * start was not heard. It counts as started now, like one found in the
   * list of the sessions that work.
   */
  atWork(session: string) {
    this.working(session)
    const row = this.db
      .query("SELECT busy FROM sessions WHERE id = ? AND deleted_at IS NULL")
      .get(session) as { busy: number } | null
    if (!row || row.busy) return
    this.turnStarted(session)
    this.db
      .query("UPDATE sessions SET turn_steps = 1 WHERE id = ?")
      .run(session)
  }

  /*
   * A session that the plugin found at work when a prompt for it came
   * (1.4.3: the resume prompt of a turn that went on by itself, which the
   * plugin does not type). While that prompt still counts as on its way,
   * the turn's start was not heard: it counts as started now, like one
   * found in the list of the sessions that work. Once a turn started or
   * ended since, the session's state is that turn's.
   */
  working(session: string) {
    const waited =
      this.db
        .query(
          "UPDATE sessions SET busy = 0, inject_pending_at = NULL " +
            "WHERE id = ? AND inject_pending_at IS NOT NULL " +
            "AND deleted_at IS NULL",
        )
        .run(session).changes > 0
    if (!waited) return
    this.turnStarted(session)
    this.db
      .query("UPDATE sessions SET turn_steps = 1 WHERE id = ?")
      .run(session)
  }

  /*
   * An event older than the last one applied to the session (by the plugin's
   * own clock, `at`) is out of order and changes nothing; one without a time
   * always applies. The same event again (a batch sent again after a lost
   * reply) changes nothing either: the last event's kind is kept with its
   * time in the database, so that a server that restarted meanwhile knows
   * it too (the review before 1.1.0-rc7: it counted the turn, and its
   * reload, a second time).
   */
  private fresh(session: string, at: unknown, kind = ""): boolean {
    if (typeof at !== "number" || !Number.isFinite(at)) return true
    const row = this.db
      .query("SELECT turn_event_at, turn_event_kind FROM sessions WHERE id = ?")
      .get(session) as {
      turn_event_at: number | null
      turn_event_kind: string | null
    } | null
    if (row?.turn_event_at && row.turn_event_at > at) return false
    if (kind && row?.turn_event_at === at && row.turn_event_kind === kind)
      return false
    this.db
      .query(
        "UPDATE sessions SET turn_event_at = ?, turn_event_kind = ? " +
          "WHERE id = ?",
      )
      .run(at, kind || null, session)
    return true
  }

  private active(session: string) {
    try {
      this.onActivity(session)
    } catch {}
  }

  private turnStarted(
    session: string,
    at?: unknown,
    by?: unknown,
    ref?: unknown,
    // the event, when it says the session's model (1.1.0-rc7)
    model?: any,
    // the ID of the typed prompt that started it, when the plugin says it
    // (1.1.0-rc7)
    prompt?: unknown,
    // somebody's prompt goes into it, though another input started it: it
    // waited behind notices of OpenCode's (1.6.9)
    withTyped?: unknown,
  ) {
    if (!this.fresh(session, at, "started")) return
    // nothing is known of what started it
    const found = by === FOUND
    if (found) by = undefined
    /*
     * The prompt that started this turn (1.1.0: what each wake costs): a
     * turn that starts while a prompt of Autocode's is on its way is that
     * prompt's, the one handed over at inject_pending_at. A prompt that
     * went into a running turn started none.
     *
     * Since 1.1.0-rc7 the plugin names the prompt (OpenCode announces a
     * prompt under the ID it was given, and each prompt of Autocode's has
     * the ID of its injection): then the turn is that injection's, or, for
     * an ID that is none of this session's, a prompt somebody typed. So a
     * steer prompt that came just after its turn had ended has its own
     * turn (the review before 1.1.0-rc7: such turns counted as the
     * owner's), and a prompt the owner types while one of Autocode's is on
     * its way is the owner's.
     */
    const before = this.db
      .query(
        "SELECT inject_pending_at, turn_cause, turn_kind FROM sessions " +
          "WHERE id = ? AND deleted_at IS NULL",
      )
      .get(session) as {
      inject_pending_at: number | null
      turn_cause: string | null
      turn_kind: string | null
    } | null
    const pending = before?.inject_pending_at
    const named =
      by === "user" &&
      typeof prompt === "string" &&
      prompt.length > 0 &&
      prompt.length <= 200
    const prompted = named
      ? ((
          this.db
            .query("SELECT id FROM injections WHERE id = ? AND session_id = ?")
            .get(prompt as string, session) as { id: string } | null
        )?.id ?? null)
      : pending
        ? ((
            this.db
              .query(
                "SELECT id FROM injections WHERE session_id = ? " +
                  "AND created_at = ? " +
                  "AND reasons NOT LIKE '%\"steer\":true%' " +
                  "ORDER BY id DESC LIMIT 1",
              )
              .get(session, pending) as { id: string } | null
          )?.id ?? null)
        : null
    /*
     * A turn that OpenCode's own notice started (1.1.0-rc2; the plugin's
     * `by`: a Subagent's result, a background shell's end) is work that the
     * turn before it began: it keeps that turn's prompt, and counts for
     * the same wakes. A turn the owner started, a compaction, and a turn
     * whose start the plugin does not explain have none. A notice names its
     * work (`ref`: a command, a Subagent): where the turn that started that
     * work is known, the notice's turn is that turn's (exact attribution),
     * nobody's for work that the owner's turn started; else it keeps the
     * prompt of the turn before it.
     */
    let worked: string | null | undefined
    if (by === "notice" && ref !== undefined)
      try {
        worked = this.workCause(session, ref)
      } catch {}
    const cause =
      prompted ??
      (by === "notice"
        ? worked !== undefined
          ? worked
          : (before?.turn_cause ?? null)
        : null)
    /*
     * What started the turn (1.1.0-rc7, costs by cause): its prompt's
     * cause; for a turn that OpenCode's notice started, the cause of the
     * turn that started the work, else of the turn before it; else what
     * the plugin says: a typed prompt is the owner's.
     */
    let kind = "other"
    try {
      kind = prompted
        ? this.promptKind(prompted)
        : by === "notice"
          ? ((worked !== undefined ? this.workKind(session, ref) : undefined) ??
            before?.turn_kind ??
            "other")
          : unpromptedCause(by)
    } catch {}
    // a turn that nothing started, right after a failed one (emptyTurn):
    // nothing of Autocode's on its way, no starter named by the plugin
    const failed = (
      this.db
        .query("SELECT failed_at FROM sessions WHERE id = ?")
        .get(session) as { failed_at: number | null } | null
    )?.failed_at
    const unstarted =
      prompted === null &&
      !pending &&
      (by === undefined || by === null) &&
      typeof failed === "number" &&
      this.eventTime(at) - failed <= EMPTY_AFTER_MS
    const res = this.db
      .query(
        "UPDATE sessions SET busy = 1, turn_started_at = ?, " +
          "inject_pending_at = NULL, turn_cause = ?, turn_kind = ?, " +
          "turn_steps = 0, turn_unstarted = ? " +
          "WHERE id = ? AND deleted_at IS NULL",
      )
      .run(this.now(), cause, kind, unstarted ? 1 : 0, session)
    if (!res.changes) return
    // the model first: what the turn's start tells the agent (a change of
    // its model that waited, 1.4.3) is told against the model it runs on
    if (model)
      try {
        this.onTurnModel(model)
      } catch {}
    if (by === "notice" && typeof ref === "string")
      try {
        this.onNotice(session, ref)
      } catch {}
    // (a run's own first prompt is no injection, and typed by nobody: one
    // that comes after the run's end, as its host was away, 1.6.7)
    const typed =
      withTyped === true ||
      (by === "user" && prompted === null && !isAutocodePrompt(prompt))
    try {
      this.onTurnStarted(
        session,
        cause,
        kind,
        typed
          ? "typed"
          : by === "compaction"
            ? "compaction"
            : // (1.8.1: OpenCode's empty turn after a failed one is over
              // at once by itself; in an ended run's session it gets the
              // time of a turn that was found at work, and is not said to
              // be the session working again)
              found || unstarted
              ? "found"
              : undefined,
      )
    } catch {}
  }

  /*
   * sessions.turn_unstarted: the session's running turn started within
   * EMPTY_AFTER_MS of its failed turn's end, with nothing that the server
   * knows to start it: no prompt or compaction of Autocode's was on its
   * way, and the plugin named no starter (a typed prompt, a notice of
   * OpenCode's, a compaction).
   *
   * sessions.failed_at: when the session's turn failed, until a turn of it
   * ends another way: the failed end's own time, and an empty turn's after
   * it (a chain of them). Not the session's idle time, which a machine's
   * hello and a registration set too (the review of the fix).
   *
   * Both in the database since 1.4.3: in memory before, a restart of the
   * server between the two turns made the empty one the recovery.
   */

  // OpenCode's own time of an event, which the plugin sends with it; the
  // server's for an event without one. The two ends of OpenCode's empty
  // turn are milliseconds apart there, whenever the server hears of them.
  private eventTime(at: unknown): number {
    return typeof at === "number" && Number.isFinite(at) && at > 0
      ? at
      : this.now()
  }

  /*
   * Whether the turn that ends "succeeded" is empty (1.4.2; the owner,
   * 2026-12-05: "... errored out with "Error: Provider request failed with
   * HTTP 429 ...", but it is not detected"). OpenCode 2.4.5 follows a turn
   * that failed on a rate limit with a turn of its own, milliseconds
   * later, that ends "succeeded" at once: nothing started it, and the
   * model is not asked in it. Such a turn says nothing: not that the agent
   * recovered, and not what a run's reply is. Empty: it started right
   * after the session's failed turn, nothing started it, and no step of
   * the session was counted in it (turn_steps is 0 only then:
   * cost-parts.ts).
   */
  private emptyTurn(session: string, outcome: string): boolean {
    const row = this.db
      .query("SELECT turn_steps, turn_unstarted FROM sessions WHERE id = ?")
      .get(session) as { turn_steps: number; turn_unstarted: number } | null
    return (
      row?.turn_unstarted === 1 &&
      outcome === "succeeded" &&
      row.turn_steps === 0
    )
  }

  private turnEnded(
    session: string,
    outcome: string,
    error: string | null,
    at?: unknown,
    reply: string | null = null,
    background = 0,
    // 1.6.13: a run's commands that still run
    commands = 0,
    // a failed turn's text as OpenCode gave it, masked (1.6.0)
    message?: string,
  ) {
    if (!this.fresh(session, at, "ended")) return
    const empty = this.emptyTurn(session, outcome)
    // when it failed, for the turn that may follow it; an empty turn's
    // end counts on (a chain of them)
    const failed = outcome === "failed" || empty ? this.eventTime(at) : null
    // an empty turn leaves what the turn before it came to
    const res = empty
      ? this.db
          .query(
            `UPDATE sessions SET busy = 0, idle_since = ?,
               inject_pending_at = NULL, failed_at = ?, turn_unstarted = 0
             WHERE id = ? AND deleted_at IS NULL`,
          )
          .run(this.now(), failed, session)
      : this.db
          .query(
            `UPDATE sessions SET busy = 0, idle_since = ?, last_outcome = ?,
               last_error = ?, inject_pending_at = NULL, failed_at = ?,
               turn_unstarted = 0
             WHERE id = ? AND deleted_at IS NULL`,
          )
          .run(this.now(), outcome, error, failed, session)
    if (!res.changes) return
    try {
      this.onSessionTurnEnded(
        session,
        outcome === "succeeded" ? background : null,
      )
    } catch {}
    const agent = (
      this.db
        .query("SELECT id FROM agents WHERE session_id = ?")
        .get(session) as any
    )?.id
    if (agent) {
      this.history.record("turn.ended", {
        agent,
        session,
        data: {
          outcome,
          ...(error ? { error } : {}),
          // what OpenCode said of it (the owner's to read: History.list)
          ...(message ? { message } : {}),
          // its Subagents that still work in the background
          ...(background ? { background } : {}),
          ...(commands ? { commands } : {}),
          ...(empty ? { empty: true } : {}),
        },
      })
      this.onTurnEnded(
        agent,
        outcome,
        error,
        reply,
        background,
        commands,
        empty,
        message,
      )
    }
  }

  sessionsOf(id: string): string[] {
    return (
      this.db
        .query(
          "SELECT id FROM sessions WHERE host_id = ? " +
            "AND deleted_at IS NULL ORDER BY id",
        )
        .all(id) as {
        id: string
      }[]
    ).map((r) => r.id)
  }

  private pending(id: string): Instruction[] {
    const rows = this.db
      .query(
        `SELECT * FROM instructions
         WHERE host_id = ? AND acked_at IS NULL
           AND (sent_at IS NULL OR sent_at <= ?)
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY rowid`,
      )
      .all(
        id,
        this.now() - this.options.redeliverAfter * 1000,
        this.now(),
      ) as any[]
    if (!rows.length) return []
    const mark = this.db.prepare(
      "UPDATE instructions SET sent_at = ?, attempts = attempts + 1 " +
        "WHERE id = ?",
    )
    for (const r of rows) mark.run(this.now(), r.id)
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      payload: JSON.parse(r.payload),
      created_at: new Date(r.created_at).toISOString(),
      attempts: r.attempts + 1,
    }))
  }

  private wake(id: string) {
    for (const resolve of this.waiters.get(id) ?? []) resolve()
  }

  async next(
    id: string,
    instance: string | null,
    waitSeconds: number,
    signal?: AbortSignal,
  ): Promise<{ instructions: Instruction[] }> {
    const host = this.known(id)
    this.requireSupported(id)
    if (!instance || host.instance !== instance) throw superseded(id, instance)
    this.polling.set(id, (this.polling.get(id) ?? 0) + 1)
    this.markOnline(id, !!host.online)
    const epoch = this.epoch
    try {
      const deadline =
        Date.now() + Math.max(0, Math.min(waitSeconds, 120)) * 1000
      for (;;) {
        // the consumer token it came with was replaced meanwhile
        if (epoch !== this.epoch) throw tokenReplaced()
        // the host's record went under the poll (1.0.1): not superseded,
        // unknown, so that the plugin says hello again at once
        if (this.known(id).instance !== instance) throw superseded(id, instance)
        const ready = this.pending(id)
        if (ready.length || Date.now() >= deadline || signal?.aborted)
          return { instructions: ready }
        await new Promise<void>((resolve) => {
          const set = this.waiters.get(id) ?? new Set()
          this.waiters.set(id, set)
          const done = () => {
            clearTimeout(timer)
            set.delete(done)
            signal?.removeEventListener("abort", done)
            resolve()
          }
          const timer = setTimeout(done, Math.max(0, deadline - Date.now()))
          signal?.addEventListener("abort", done)
          set.add(done)
        })
      }
    } finally {
      this.polling.set(id, (this.polling.get(id) ?? 1) - 1)
      this.lastPoll.set(id, Date.now())
      if (this.row(id)?.instance === instance)
        this.db
          .query("UPDATE hosts SET last_seen = ? WHERE id = ?")
          .run(this.now(), id)
    }
  }

  /*
   * One poll for all the folders of an OpenCode process (1.6.9). Bun lets a
   * process have 256 requests open at the same time, and each open folder
   * held a poll of its own: with more folders than that, every request of
   * that OpenCode waited in line, its calls to models too.
   *
   * The folders of a process are a line, with an ID of its own; `seq` counts
   * its polls. The plugin sends a new one when a folder comes or goes, and
   * that ends the older one here, empty-handed: nobody has to cut a poll
   * off that may be answered at that moment, with an instruction in it.
   * Each folder stays a host of its own: an error is that folder's, and
   * the others are served.
   */
  async nextOf(
    body: any,
    signal?: AbortSignal,
  ): Promise<{ hosts: LineEntry[] }> {
    const { line, seq, wait, hosts } = linePoll(body)
    const older = this.lines.get(line)
    // it comes after a newer one of its line
    if (older && older.seq >= seq) return { hosts: [] }
    let over = false
    let wake = () => {}
    const mine = {
      seq,
      end: () => {
        over = true
        wake()
      },
    }
    this.lines.set(line, mine)
    older?.end()
    const epoch = this.epoch
    const served = new Map<string, string>()
    try {
      const deadline = Date.now() + Math.min(wait, 120) * 1000
      for (;;) {
        if (epoch !== this.epoch) throw tokenReplaced()
        if (over || signal?.aborted) return { hosts: [] }
        const found: LineEntry[] = []
        const fresh: [string, string][] = []
        for (const { host, instance } of hosts) {
          const error = this.refusal(host, instance)
          if (error) {
            found.push({ host, instance, error })
            continue
          }
          if (!served.has(host)) {
            served.set(host, instance)
            this.polling.set(host, (this.polling.get(host) ?? 0) + 1)
            fresh.push([host, instance])
          }
          const instructions = this.pending(host)
          if (instructions.length) found.push({ host, instance, instructions })
        }
        if (fresh.length) this.seen(fresh)
        if (found.length || Date.now() >= deadline) return { hosts: found }
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            for (const host of served.keys())
              this.waiters.get(host)?.delete(done)
            signal?.removeEventListener("abort", done)
            wake = () => {}
            resolve()
          }
          const timer = setTimeout(done, Math.max(0, deadline - Date.now()))
          signal?.addEventListener("abort", done)
          for (const host of served.keys()) {
            const set = this.waiters.get(host) ?? new Set()
            this.waiters.set(host, set)
            set.add(done)
          }
          wake = done
        })
      }
    } finally {
      const now = Date.now()
      for (const host of served.keys()) {
        this.polling.set(host, (this.polling.get(host) ?? 1) - 1)
        this.lastPoll.set(host, now)
      }
      this.seen(served)
      if (this.lines.get(line) === mine) this.lines.delete(line)
    }
  }

  // Why a folder of a line is not served, if so: as next() refuses it.
  private refusal(id: string, instance: string): LineEntry["error"] {
    try {
      const host = this.known(id)
      this.requireSupported(id)
      if (host.instance !== instance) throw superseded(id, instance)
      return undefined
    } catch (err) {
      if (!(err instanceof AutocodeError)) throw err
      return { status: err.status, code: err.code, message: err.message }
    }
  }

  /*
   * A sign of life of a line's folders, written only where it says something
   * new: for one that was offline, or was last seen longer ago than a
   * quarter of the offline time (10 seconds at most), or later than now (the
   * clock was set back). One poll stands for hundreds of folders, and ends
   * with each instruction for any of them.
   */
  private seen(folders: Iterable<[string, string]>) {
    const now = this.now()
    const since = now - Math.min(10_000, this.options.offlineAfter * 250)
    this.db.transaction(() => {
      for (const [id, instance] of folders) {
        const row = this.row(id)
        if (row?.instance !== instance) continue
        if (row.online && row.last_seen > since && row.last_seen <= now)
          continue
        this.markOnline(id, !!row.online)
      }
    })()
  }

  events(id: string, body: any, onSessionDeleted: (session: string) => void) {
    const host = this.known(id)
    this.requireSupported(id)
    if (!body || !Array.isArray(body.events))
      throw new AutocodeError("bad_request", "events must be a list")
    this.markOnline(id, !!host.online)
    for (const event of body.events) {
      if (!event || typeof event !== "object") continue
      // an event of a session that another host holds (1.3.2)
      if (
        typeof event.session === "string" &&
        event.type !== "session.created" &&
        typeof event.type === "string" &&
        !this.own(id, event.session, event.type)
      )
        continue
      if (event.type === "ack" && typeof event.id === "string") {
        const first =
          this.db
            .query(
              "UPDATE instructions SET acked_at = ?, result = ? " +
                "WHERE id = ? AND host_id = ? AND acked_at IS NULL",
            )
            .run(
              this.now(),
              JSON.stringify({
                ok: event.ok !== false,
                result: event.result ?? null,
                error: event.error ?? null,
              }),
              event.id,
              id,
            ).changes > 0
        if (first) {
          this.accounted(event)
          this.modelSet(event)
          this.sessionDropped(event)
        }
      } else if (
        event.type === "turn.started" &&
        typeof event.session === "string"
      ) {
        this.active(event.session)
        this.turnStarted(
          event.session,
          event.at,
          event.by,
          event.ref,
          typeof event.model === "string" ? event : undefined,
          event.prompt,
          event.typed,
        )
      } else if (event.type === "work.started") {
        try {
          this.onWorkStarted(event.session, event.ref, event.parent)
        } catch {}
      } else if (
        event.type === "compaction.ended" &&
        typeof event.session === "string"
      ) {
        // 1.6.4: a compaction is over when OpenCode says so. Not
        // OpenCode's own (`auto`): Autocode's are asked for (`manual`)
        const agent =
          event.reason === "auto" ? undefined : this.agentOf(event.session)
        if (agent)
          try {
            this.onCompactionEnded(
              agent,
              event.ok !== false,
              typeof event.error === "string"
                ? event.error.slice(0, 500)
                : undefined,
              typeof event.input === "string"
                ? event.input.slice(0, 200)
                : undefined,
            )
          } catch {}
      } else if (
        event.type === "input.delivered" &&
        typeof event.session === "string" &&
        typeof event.prompt === "string"
      ) {
        // 1.6.5: a steered prompt is in its turn; no wait holds it back
        try {
          this.onInputDelivered(event.session, event.prompt.slice(0, 200))
        } catch {}
      } else if (
        event.type === "input.cancelled" &&
        typeof event.session === "string" &&
        typeof event.prompt === "string"
      ) {
        try {
          this.onInputCancelled(event.session, event.prompt.slice(0, 200))
        } catch {}
      } else if (
        event.type === "call.failing" &&
        typeof event.session === "string"
      ) {
        // 1.6.10: calls that failed after they had begun to answer
        try {
          this.onCallFailing(event)
        } catch {}
      } else if (event.type === "inputs.unknown") {
        // the plugin missed events of OpenCode's: it will not report
        // the deliveries of what it steered before
        try {
          this.onInputsUnknown(id)
        } catch {}
      } else if (
        event.type === "turn.ended" &&
        typeof event.session === "string"
      ) {
        const outcome =
          typeof event.outcome === "string" ? event.outcome.slice(0, 40) : ""
        const error =
          typeof event.error === "string" ? event.error.slice(0, 500) : null
        // 1.6.0: a failed turn's text, masked once more (the report may
        // come from a plugin that is not ours)
        const message =
          outcome === "failed" ? errorText(event.error_message) : undefined
        const reply =
          typeof event.reply === "string"
            ? middleOut(event.reply, MAX_REPLY)
            : null
        const many = (n: unknown): number =>
          Number.isInteger(n) && (n as number) > 0 && (n as number) < 10_000
            ? (n as number)
            : 0
        this.active(event.session)
        this.turnEnded(
          event.session,
          outcome,
          error,
          event.at,
          reply,
          many(event.background),
          many(event.commands),
          message,
        )
      } else if (event.type === "cost" && typeof event.session === "string") {
        this.active(event.session)
        try {
          this.onCost(event)
        } catch {}
      } else if (
        event.type === "answered" &&
        typeof event.session === "string"
      ) {
        try {
          this.onAnswered(event)
        } catch {}
      } else if (
        event.type === "cost.past" &&
        typeof event.session === "string"
      ) {
        try {
          this.onPastCost(event)
        } catch {}
      } else if (
        event.type === "cost.usage" &&
        typeof event.session === "string"
      ) {
        // no activity of the session: a warming ping comes while it idles
        try {
          this.onUsageCost(event)
        } catch {}
      } else if (
        ((event.type === "ask.opened" || event.type === "ask.settled") &&
          typeof event.session === "string") ||
        event.type === "asks.pending"
      ) {
        try {
          this.onAsk(id, event)
        } catch {}
      } else if (
        event.type === "turns.active" &&
        Array.isArray(event.sessions)
      ) {
        this.noteActive(id, event.sessions)
      } else if (event.type === "provider.tools") {
        // 1.8.4: whether Cursor's models have Autocode's tools here, as the
        // instance says that has the folder now
        if (body.instance === this.row(id)?.instance)
          noteProviderTools(this.db, id, event.providers)
      } else if (
        event.type === "automations.paused" &&
        typeof event.session === "string" &&
        Array.isArray(event.automations)
      ) {
        // what is not an automation's ID and name goes; names are short
        const automations = event.automations
          .filter((a: any) => a && typeof a.id === "string" && a.id)
          .slice(0, 100)
          .map((a: any) => ({
            id: String(a.id).slice(0, 200),
            name: String(a.name ?? a.id).slice(0, 200),
          }))
        if (automations.length)
          this.onAutomations(
            event.session,
            event.why === "registration" ? "registration" : "pause",
            automations,
          )
      } else if (
        event.type === "session.created" &&
        typeof event.session === "string"
      ) {
        // a malformed one is skipped; the others in the batch still count
        this.noteSessions(
          id,
          this.reportedSessions(
            [{ id: event.session, directory: event.directory }],
            host.directory,
          ),
          "session.created",
        )
      } else if (
        event.type === "session.deleted" &&
        typeof event.session === "string"
      ) {
        const session = this.db
          .query("SELECT id FROM sessions WHERE id = ? AND deleted_at IS NULL")
          .get(event.session)
        if (!session) continue
        /*
         * No turn of it runs any more, whatever was running: the end of
         * that turn is not taken from a deleted session, so without this
         * its agent would count as busy for ever and never expire (the
         * review before 1.1.0-rc4).
         */
        this.db
          .query(
            `UPDATE sessions SET deleted_at = ?, inject_pending_at = NULL,
               idle_since = CASE WHEN busy = 1 THEN ? ELSE idle_since END,
               busy = 0
             WHERE id = ?`,
          )
          .run(this.now(), this.now(), event.session)
        revokeSessionTokens(this.db, event.session, this.now())
        onSessionDeleted(event.session)
      }
    }
    return { ok: true }
  }

  // Acknowledged instructions are deleted after a day; any instruction after a
  // week.
  prune() {
    const now = this.now()
    this.db
      .query(
        "DELETE FROM instructions " +
          "WHERE (acked_at IS NOT NULL AND acked_at < ?) OR created_at < ?",
      )
      .run(now - DAY, now - 7 * DAY)
    this.db
      .query(
        "DELETE FROM instructions WHERE acked_at IS NULL AND expires_at < ?",
      )
      .run(now)
  }

  // An instruction for a host; one with `expiresInMs` is not sent after that.
  enqueue(
    id: string,
    type: string,
    payload: unknown,
    expiresInMs?: number,
  ): string {
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 20)
    const instructionId = `in_${suffix}`
    this.db
      .query(
        "INSERT INTO instructions (id, host_id, type, payload, created_at, " +
          "expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        instructionId,
        id,
        type,
        JSON.stringify(payload ?? {}),
        this.now(),
        expiresInMs === undefined ? null : this.now() + expiresInMs,
      )
    this.wake(id)
    return instructionId
  }

  // What waits to be typed into a session, or to compact it, is not sent any
  // more (1.6.7: the run that it was for has ended, and nothing of Autocode's
  // begins a turn there after that).
  takeBack(session: string) {
    this.unsend(session, ["inject", "compact"])
  }

  // Nor is an interrupt of a run's own turn, once somebody goes on in its
  // session (1.6.9): it would hit theirs.
  takeBackStop(session: string) {
    this.unsend(session, ["interrupt"])
  }

  private unsend(session: string, types: string[]) {
    this.db
      .query(
        "UPDATE instructions SET expires_at = ? " +
          "WHERE type IN (SELECT value FROM json_each(?)) " +
          "AND acked_at IS NULL " +
          "AND json_extract(payload, '$.session') = ?",
      )
      .run(this.now(), JSON.stringify(types), session)
  }

  /*
   * Keeps an instruction that the plugin fetched and has not answered for
   * this long from now: its late answer still finds it (1.4.2). It is not
   * sent again meanwhile (the last review: a plugin that restarted would
   * carry it out anew, over what the owner did since): its time of
   * sending is put at its end, which pending() never reaches.
   */
  keep(instructionId: string, ms: number) {
    const until = this.now() + ms
    this.db
      .query(
        "UPDATE instructions SET expires_at = ?, sent_at = ? WHERE id = ? " +
          "AND acked_at IS NULL AND sent_at IS NOT NULL",
      )
      .run(until, until, instructionId)
  }

  /*
   * The plugin answered the owner's `model` instruction: it set the
   * session's model, its effort, or both (1.4.2: the agent is told at
   * every change of its model; 1.4.3: the change is recorded here too).
   * `interrupted`: it also stopped the session's turn, which was in
   * OpenCode's retries on the model it had. Here, where the answer is
   * recorded, and not where the owner's call waits for it (the review of
   * the change): that call may be gone by now, and the model is set, and
   * the turn stopped, all the same.
   */
  onModelSet: (
    session: string,
    change: {
      // the model the owner asked for; null: an effort alone
      asked: string | null
      // the session's model after the change, as the plugin answered it;
      // null: it did not say
      model: string | null
      // the effort after the change: the plugin's word for it when it
      // said the model, else what the owner asked for; null: none
      effort: string | null
      interrupted: boolean
    },
  ) => void = () => {}

  private modelSet(event: any) {
    if (event.ok === false || event.result?.changed !== true) return
    const row = this.db
      .query("SELECT type, payload FROM instructions WHERE id = ?")
      .get(event.id) as { type: string; payload: string } | null
    if (row?.type !== "model") return
    try {
      const payload = JSON.parse(row.payload)
      const session = payload?.session
      // not the recovery's own setting of a model, nor the fallback's
      // (1.5.0: fallback.ts takes its answer)
      if (
        typeof session !== "string" ||
        payload.recover === true ||
        payload.fallback === true ||
        // 1.5.2: nor the question of an effort's way back
        payload.restore === true
      )
        return
      // a model or an effort, when it is one
      const said = (v: unknown, max: number) =>
        typeof v === "string" && v && v.length <= max ? v : null
      const model = said(event.result.model, 200)
      this.onModelSet(session, {
        asked: said(payload.model, 200),
        model,
        // as OpenCode says it after the change; else as asked
        effort: model
          ? said(event.result.effort, 100)
          : said(payload.effort, 100),
        interrupted: event.result.interrupted === true,
      })
    } catch {}
  }

  /*
   * The plugin answered the deletion of a failed run's session whose time
   * is over (1.6.7: a `remove` that says since when the session is unused):
   * it is gone, or was used since (`used`), or the deletion failed.
   */
  onSessionDropped: (
    session: string,
    answer: { ok: boolean; used: boolean; error: string | null },
  ) => void = () => {}

  private sessionDropped(event: any) {
    try {
      const row = this.db
        .query("SELECT type, payload FROM instructions WHERE id = ?")
        .get(event.id) as { type: string; payload: string } | null
      if (row?.type !== "remove") return
      const payload = JSON.parse(row.payload)
      if (payload?.unused_since === undefined) return
      this.onSessionDropped(String(payload.session), {
        ok: event.ok !== false,
        used: event.result?.used === true,
        error: typeof event.error === "string" ? event.error : null,
      })
    } catch {}
  }

  // Takes back an instruction the plugin has not fetched; false once it has.
  cancel(instructionId: string): boolean {
    return (
      this.db
        .query("DELETE FROM instructions WHERE id = ? AND sent_at IS NULL")
        .run(instructionId).changes > 0
    )
  }

  // Drops an instruction the host has not answered, fetched or not.
  drop(instructionId: string): boolean {
    return (
      this.db
        .query("DELETE FROM instructions WHERE id = ? AND acked_at IS NULL")
        .run(instructionId).changes > 0
    )
  }

  /*
   * Discards an instruction, answered or not: one whose answer was read
   * and is not to be kept (the list of a machine's models, 1.4.4: an
   * answered instruction stays for a day otherwise, with its result).
   */
  discard(instructionId: string): void {
    this.db.query("DELETE FROM instructions WHERE id = ?").run(instructionId)
  }

  // When the plugin fetched an instruction (null: not yet).
  sentAt(instructionId: string): number | null {
    const row = this.db
      .query("SELECT sent_at FROM instructions WHERE id = ?")
      .get(instructionId) as any
    return row?.sent_at ?? null
  }

  instruction(
    id: string,
  ):
    | { acked: boolean; ok: boolean; result: unknown; error: string | null }
    | undefined {
    const row = this.db
      .query("SELECT acked_at, result FROM instructions WHERE id = ?")
      .get(id) as any
    if (!row) return undefined
    const stored = row.result ? JSON.parse(row.result) : null
    return {
      acked: row.acked_at !== null,
      ok: stored ? stored.ok !== false : false,
      result: stored?.result ?? null,
      error: stored?.error ?? null,
    }
  }

  // An `account` instruction was answered: the session's report is whole.
  private accounted(event: any) {
    const row = this.db
      .query("SELECT type, payload FROM instructions WHERE id = ?")
      .get(event.id) as { type: string; payload: string } | null
    if (row?.type !== "account") return
    try {
      const session = JSON.parse(row.payload)?.session
      if (typeof session === "string")
        this.onAccounted(
          session,
          event.ok !== false,
          event.result ?? null,
          typeof event.error === "string" ? event.error : null,
        )
    } catch {}
  }

  sweep() {
    const cutoff = this.now() - this.options.offlineAfter * 1000
    const stale = this.db
      .query("SELECT id FROM hosts WHERE online = 1 AND last_seen < ?")
      .all(cutoff) as {
      id: string
    }[]
    for (const { id } of stale) {
      if ((this.polling.get(id) ?? 0) > 0) continue
      this.db.query("UPDATE hosts SET online = 0 WHERE id = ?").run(id)
      this.history.record("host.offline", { host: id })
    }
  }

  list() {
    return (
      this.db.query("SELECT * FROM hosts ORDER BY id").all() as any[]
    ).map((h) => ({
      id: h.id,
      machine: h.machine,
      directory: h.directory,
      online: !!h.online,
      instance: h.instance,
      opencode_version: h.opencode_version,
      // false: its OpenCode was refused as older than the minimum, with
      // opencode_needs (the owner, 2026-11-17); such a host is not served
      opencode_supported: !refusedAsOld(h),
      ...(refusedAsOld(h) ? { opencode_needs: MIN_OPENCODE } : {}),
      plugin_version: h.plugin_version,
      process_kind: h.process_kind,
      process_pid: h.process_pid,
      shell_values: h.shell_values === null ? null : !!h.shell_values,
      first_seen: new Date(h.first_seen).toISOString(),
      last_seen: new Date(h.last_seen).toISOString(),
    }))
  }

  /*
   * What still needs a host's record, or null (1.0.1): an agent registered
   * in one of its sessions, a job set on it, a run that still runs there.
   */
  private neededBy(id: string): string | null {
    const agent = this.db
      .query(
        "SELECT a.id FROM agents a JOIN sessions s ON s.id = a.session_id " +
          "WHERE s.host_id = ? ORDER BY a.id LIMIT 1",
      )
      .get(id) as { id: string } | null
    if (agent) return `the agent ${agent.id} is registered there`
    const job = this.db
      .query("SELECT name FROM jobs WHERE host_id = ? ORDER BY name LIMIT 1")
      .get(id) as { name: string } | null
    if (job) return `the job ${job.name} is set on it`
    const run = this.db
      .query(
        "SELECT id FROM runs WHERE spawn_host = ? " +
          "AND state IN ('starting', 'running') ORDER BY id LIMIT 1",
      )
      .get(id) as { id: string } | null
    if (run) return `the run ${run.id} still runs there`
    return null
  }

  /*
   * Forgets a host: its record, its sessions with their tokens, and the
   * instructions queued for it. History keeps what it holds, and says so.
   * A folder that comes back says hello and is a host again.
   */
  private forget(row: any, by: "expired" | "owner") {
    this.db.transaction(() => {
      this.db
        .query(
          "DELETE FROM tokens WHERE session_id IN " +
            "(SELECT id FROM sessions WHERE host_id = ?)",
        )
        .run(row.id)
      this.db.query("DELETE FROM sessions WHERE host_id = ?").run(row.id)
      this.db.query("DELETE FROM instructions WHERE host_id = ?").run(row.id)
      this.db.query("DELETE FROM hosts WHERE id = ?").run(row.id)
    })()
    this.polling.delete(row.id)
    this.lastPoll.delete(row.id)
    this.history.record("host.removed", {
      host: row.id,
      data: {
        by,
        machine: row.machine,
        directory: row.directory,
        last_seen: new Date(row.last_seen).toISOString(),
      },
    })
  }

  /*
   * The hosts last heard from `afterMs` ago or longer, offline, that nothing
   * needs are forgotten (1.0.1; the owner, 2026-11-19: a server held 299
   * records, 4 online). 0: none.
   */
  expire(afterMs: number): string[] {
    if (!(afterMs > 0)) return []
    const out: string[] = []
    for (const row of this.db
      .query(
        "SELECT * FROM hosts WHERE online = 0 AND last_seen < ? ORDER BY id",
      )
      .all(this.now() - afterMs) as any[]) {
      if (this.neededBy(row.id)) continue
      this.forget(row, "expired")
      out.push(row.id)
    }
    return out
  }

  // The owner removes one host: an offline one that nothing needs.
  remove(id: string) {
    const row = this.known(id)
    if (row.online)
      throw new AutocodeError(
        "host_online",
        `host ${id} is online: it goes when its folder is closed in OpenCode`,
        409,
      )
    const needed = this.neededBy(id)
    if (needed)
      throw new AutocodeError(
        "host_in_use",
        `host ${id} is still needed: ${needed}`,
        409,
      )
    this.forget(row, "owner")
    return { removed: id }
  }

  // The consumer token was replaced: every open poll ends, unserved.
  dropPolls() {
    this.epoch++
    for (const id of this.waiters.keys()) this.wake(id)
  }

  // Wakes every long poll so the process can stop.
  close() {
    for (const id of this.waiters.keys()) this.wake(id)
  }
}
