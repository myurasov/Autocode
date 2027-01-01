/*
 * Starts the Autocode server: opens the database in the data folder, defines
 * the API routes, serves the API and the web UI on the listen addresses, and
 * runs the scheduler (lock expiry, wakes and injections) and maintenance on
 * timers.
 */

import type { Database } from "bun:sqlite"
import { chmodSync, existsSync, writeFileSync } from "node:fs"
import { hostname as osHostname } from "node:os"
import { join } from "node:path"
import {
  AutocodeError,
  checkId,
  JOB_SETTINGS,
  jobSettingName,
  jobSettingText,
  localTime,
  MIN_OPENCODE,
  machineName,
  matchesPattern,
  onlyFields,
  parseDuration,
  parseListen,
  parsePattern,
  periodic,
  resolveSettings,
  shownVersion,
  VERSION,
} from "@autocode/shared"
import { Agents } from "./agents.ts"
import { Answers } from "./answers.ts"
import { Asks } from "./asks.ts"
import { Batches } from "./batches.ts"
import { promptCause, usageCause } from "./causes.ts"
import { ensureDataDir, resolveServerId, tailscaleAddress } from "./config.ts"
import { addSplits, CostParts, splitStep, stepTokens } from "./cost-parts.ts"
import { Costs } from "./costs.ts"
import { Delivery, NO_TURN_MS } from "./delivery.ts"
import { EffortBack } from "./effort-back.ts"
import { FailingCalls } from "./failing.ts"
import { Fallbacks } from "./fallback.ts"
import { graphView } from "./graph.ts"
import { History } from "./history.ts"
import { Hosts } from "./hosts.ts"
import { json, openapi, type Route, router } from "./http.ts"
import { checkEffort } from "./job-effort.ts"
import {
  changesOf,
  cutChanges,
  defOf,
  Jobs,
  type ProposedJob,
  sameEffort,
  settingsOf,
} from "./jobs.ts"
import { Links } from "./links.ts"
import {
  type EnsureService,
  ensureService,
  type FindService,
  findService,
  Loader,
} from "./loader.ts"
import { formatTtl, type LockNotice, Locks } from "./locks.ts"
import { Inbox, Messages } from "./messages.ts"
import { OwnerEdits, type Unseen } from "./owner-edits.ts"
import {
  MODEL_SUBJECT,
  type ModelChange,
  ownerListsModels,
  ownerSetsModel,
} from "./owner-model.ts"
import { trimAliases } from "./rename.ts"
import { Retries } from "./retries.ts"
import { SETTINGS_SUBJECT, SettingsNotices } from "./settings-notice.ts"
import { SettingsStore } from "./settings-store.ts"
import { openStore } from "./store.ts"
import {
  authenticate,
  ensureOwnerTokens,
  issueSessionToken,
  pruneTokens,
  rotateOwnerToken,
  touchToken,
} from "./tokens.ts"
import { TurnWork } from "./turn-work.ts"
import { Unpriced } from "./unpriced.ts"
import { WakeStats } from "./wake-stats.ts"
import { notRegistered, Wakes } from "./wakes.ts"
import { type WebFiles, webHandler } from "./web.ts"
import { Windows } from "./windows.ts"

export interface Clock {
  now(): number
}

export interface ServerOptions {
  dataDir: string
  id?: string
  /*
   * In the server.listen setting's format, joined with commas:
   * "localhost,tailscale:4848", "127.0.0.1:0" (0: a free port). Without it, the
   * listen setting.
   */
  listen?: string[]
  clock?: Clock
  pollWait?: number
  offlineAfter?: number
  takeoverGraceMs?: number
  maintenanceEvery?: number
  // How often the scheduler runs (ms; 0: never, tests call tick()).
  tickEvery?: number
  // This machine's name (hosts on it get unloaded folders loaded again), and
  // how to find its background service (tests replace both).
  machine?: string
  findService?: FindService
  ensureService?: EnsureService
  presetTokens?: { admin?: string; consumer?: string }
  hostname?: string
  web?: WebFiles
  // The machine's Tailscale address (tests replace it); a missing one is looked
  // for every rebindEveryMs.
  tailscale?: () => string | undefined
  rebindEveryMs?: number
  log?: (line: string) => void
}

export interface RunningServer {
  id: string
  url: string
  // Grows when a Tailscale address that was missing at the start appears.
  urls: string[]
  port: number
  firstStartTokens?: { admin?: string; consumer?: string }
  db: Database
  stop(): Promise<void>
  maintenance(): void
  // One scheduler run: due wakes, checks, injections.
  tick(): void
  // The passes over the links' waiting copies are done (for tests).
  linksIdle(): Promise<void>
  enqueue(host: string, type: string, payload: unknown): string
  instruction(
    id: string,
  ):
    | { acked: boolean; ok: boolean; result: unknown; error: string | null }
    | undefined
  checkpoint(): Promise<void>
}

export async function startServer(
  options: ServerOptions,
): Promise<RunningServer> {
  const log = options.log ?? ((line: string) => console.log(line))
  const clock = options.clock ?? { now: () => Date.now() }
  const now = () => clock.now()
  const id = resolveServerId(
    options.id,
    options.dataDir,
    options.hostname ?? osHostname(),
  )
  ensureDataDir(options.dataDir)
  // The database is the owner's alone (token hashes, agents, history): 0600,
  // and SQLite gives its -wal and -shm files the database file's mode.
  const dbPath = join(options.dataDir, "autocode.db")
  if (!existsSync(dbPath)) writeFileSync(dbPath, "", { mode: 0o600 })
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`])
    if (existsSync(file)) chmodSync(file, 0o600)
  const db = openStore(dbPath)
  const firstStartTokens = ensureOwnerTokens(
    db,
    options.dataDir,
    options.presetTokens,
    now(),
  )
  db.query(
    "INSERT INTO server (key, value) VALUES ('id', ?) " +
      "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(id)

  const pollWait = options.pollWait ?? 50
  const history = new History(db, now)
  const settings = new SettingsStore(db)
  const hosts = new Hosts(db, history, now, {
    serverId: id,
    pollWait,
    offlineAfter: options.offlineAfter ?? pollWait + 15,
    redeliverAfter: 30,
    takeoverGraceMs: options.takeoverGraceMs,
  })
  const tz = () => String(settings.value("server.timezone")) || "UTC"
  // ?days=X of the cost routes: the last X days, today included; none: all
  // time.
  const daysParam = (url: URL): number | null => {
    const text = url.searchParams.get("days")?.trim() || ""
    // plain digits only: 1e2 and 0x10 are numbers too, and no days
    const days = !text ? null : /^\d{1,4}$/.test(text) ? Number(text) : 0
    if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 3660))
      throw new AutocodeError(
        "bad_request",
        "days must be a whole number of days from 1",
      )
    return days
  }
  const wakes = new Wakes(db, history, now, tz, (agent) =>
    parseDuration(
      String(
        resolveSettings(settings.layers(), agent).values[
          "agent.check_timeout_max"
        ],
      ),
    ),
  )
  let messages: Messages
  const inbox = new Inbox(db, history, now, () => messages)
  // a failed turn's error state and its retries (tier 0b3)
  const retries = new Retries(db, history, settings, inbox, now)
  // unloaded folders, and the background service restarted (tier 0e)
  const loader = new Loader(
    history,
    options.machine ?? machineName(options.hostname ?? osHostname()),
    options.findService ?? findService,
    now,
    60_000,
    options.ensureService ?? ensureService,
    (host) =>
      inbox.open("alert", {
        title:
          `OpenCode of ${host.id} (${host.directory}) is gone; Autocode ` +
          "restarts only the background service: start it again",
        body:
          "Its agents' wakes and messages wait until it is back. Run " +
          "OpenCode as the background service (opencode serve --service, " +
          "the default) to have Autocode restart it.",
      }),
  )
  // A machine's OpenCode is older than the minimum (the owner, 2026-11-17):
  // one alert for the host and version, while it is open.
  hosts.onTooOld = (host, machine, version) => {
    const title =
      `Host ${host} runs OpenCode ${shownVersion(version.replace(/^v/, ""))}: ` +
      "too old for Autocode"
    // once: not again after the owner closed it (the plugin asks again
    // every 10 minutes, an older one every 30 seconds); the Hosts tab keeps
    // the mark
    if (
      db
        .query("SELECT 1 FROM inbox WHERE kind = 'alert' AND title = ?")
        .get(title)
    )
      return
    inbox.open("alert", {
      title,
      body:
        `Autocode needs OpenCode ${shownVersion(MIN_OPENCODE)} or later. ` +
        `Update OpenCode on ${machine}, then start it again; until then ` +
        "its sessions are not connected.",
    })
  }
  /*
   * A host on another machine reported an agent's session and did not get
   * it (1.3.2; the owner, 2026-11-30: a stale copy of a session took a
   * working agent's prompts): the owner is told once, not again after the
   * alert was closed. While the holder is online the other one is a copy:
   * where it is, and that it can be deleted. With the holder offline the
   * alert takes no side (the agent may have been taken to that machine):
   * how the agent goes there, or that an old copy can be deleted.
   */
  hosts.onCopy = (host, session, agent, holder, online) => {
    const title = online
      ? `Host ${host} has a copy of ${agent}'s session`
      : `Host ${host} also has ${agent}'s session`
    if (
      db
        .query("SELECT 1 FROM inbox WHERE kind = 'alert' AND title = ?")
        .get(title)
    )
      return
    const machine = (id: string) =>
      (
        db.query("SELECT machine FROM hosts WHERE id = ?").get(id) as {
          machine: string
        } | null
      )?.machine ?? id
    const there = machine(host)
    const both =
      "A session that was exported and imported has the same ID on both " +
      "machines."
    const reported =
      `Host ${host} (machine ${there}) reported session ${session}, ` +
      `which is ${agent}'s and lives on host ${holder} (machine ` +
      `${machine(holder)})`
    inbox.open("alert", {
      agent,
      title,
      body: online
        ? `${reported}. Autocode keeps the agent where it is: the copy ` +
          `gets no prompts and no token. ${both} Delete the copy on ` +
          `${there} (opencode session delete ${session}): that is safe ` +
          `while the Agents tab shows ${agent} on ${holder}.`
        : `${reported}, which is offline. Autocode keeps the agent where ` +
          "it is: a session does not move because another machine has " +
          `it. ${both} If ${agent} should work on ${there} now, write a ` +
          "prompt in its session there: that turn takes it. If the " +
          `session on ${there} is an old copy, delete it there (opencode ` +
          `session delete ${session}): a deletion on another machine ` +
          "never deletes the agent's session.",
    })
  }
  // What a host says of sessions counts for those that it holds (1.3.2).
  const heldBy = (host: string, pending: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(pending).filter(([session]) => {
        const holder = hosts.holder(session)
        return holder === undefined || holder === host
      }),
    )
  hosts.onHello = (host, body) => {
    loader.online(host)
    jobs.hostBack(host)
    // the forms and requests OpenCode still has (the review of 0d)
    if (body?.pending && typeof body.pending === "object")
      asks.stillPending(heldBy(host, body.pending))
  }
  hosts.onSessionTurnEnded = (session, left) => {
    asks.turnEnded(session)
    jobs.sessionTurnEnded(session, left)
    // 1.6.5: nothing is on its way into a turn that ended
    messages.turnOver(session)
  }
  const delivery = new Delivery(
    db,
    history,
    hosts,
    settings,
    wakes,
    () => messages,
    inbox,
    now,
    retries,
    loader,
  )
  messages = new Messages(
    db,
    history,
    now,
    delivery.enqueueMessage,
    () => inbox,
    () => links,
    () => answers,
    (agent) => {
      const values = resolveSettings(settings.layers(), agent).values
      return {
        every: parseDuration(String(values["agent.buffer_every"])),
        from: String(values["agent.buffer_from"]),
      }
    },
  )
  // Reply deadlines (1.7.0).
  const answers = new Answers(
    db,
    history,
    now,
    tz,
    () => inbox,
    (agent, subject, text) => messages.notice(agent, subject, text),
  )
  // Links between servers (1.2.0): an agent here writes to SERVER/AGENT.
  const links = new Links(
    db,
    options.dataDir,
    id,
    history,
    now,
    {
      outgoing: (message) => messages.outgoing(message),
      forwarded: (message, server, to, fresh) =>
        messages.forwarded(message, server, to, fresh),
      unsent: (message) => messages.unsent(message),
      failed: (message, server, reason, expired) =>
        messages.failed(message, server, reason, expired),
    },
    log,
  )
  // Locks and semaphores (tier 0c): grants, expiries and the owner's
  // releases are notices, messages from autocode.
  const noticeText = (n: LockNotice): [string, string] => {
    const when = (ms: number) => localTime(ms, tz())
    const name = `lock "${n.lock}"`
    switch (n.kind) {
      case "granted":
        return [
          `${name} granted`,
          `You hold ${name} now` +
            (n.max > 1 ? ` (one of its ${n.max} places)` : "") +
            `, until ${when(n.expires!)}: its ttl of ` +
            `${formatTtl(n.ttl!)} counts from the grant. Renew it before ` +
            "then (autocode_lock " +
            `action=renew name=${n.lock}); release it when you are done ` +
            "(action=release).",
        ]
      case "expired":
        return [
          `${name} expired`,
          `Your hold on ${name} ran out at ${when(n.at!)} (its ttl was ` +
            `${formatTtl(n.ttl!)}) and was freed; another agent may hold ` +
            "it now. Acquire it again if you still need it.",
        ]
      case "released":
        return [
          `${name} released by the owner`,
          `The owner released your hold on ${name} at ${when(n.at!)}; ` +
            "another agent may hold it now. Acquire it again if you still " +
            "need it.",
        ]
      case "removed":
        return [
          `${name}: out of the queue`,
          `The owner took you out of the queue of ${name} at ` +
            `${when(n.at!)}; it will not be granted to you. Acquire it ` +
            "again if you still need it.",
        ]
    }
  }
  const locks = new Locks(db, history, now, (n) => {
    const [subject, text] = noticeText(n)
    messages.notice(n.agent, subject, text)
  })
  /*
   * Questions, permission prompts and approvals (tier 0d): answers go back
   * to the plugin as instructions; what an agent must know comes as a notice.
   */
  const asks = new Asks(
    db,
    history,
    settings,
    now,
    (o) => {
      if (!o.host) return null
      const { host, ...payload } = o
      return hosts.enqueue(host, "answer", payload)
    },
    (n) => messages.notice(n.agent, n.subject, n.text),
    (agent) => !!db.query("SELECT 1 FROM agents WHERE id = ?").get(agent),
  )
  // Costs, the daily cap, compaction, cut turns and expiry (tier 0e).
  const costs = new Costs(
    db,
    history,
    settings,
    inbox,
    now,
    (n) => messages.notice(n.agent, n.subject, n.text),
    (agent) =>
      !!(
        db
          .query(
            "SELECT s.busy FROM agents a JOIN sessions s " +
              "ON s.id = a.session_id WHERE a.id = ?",
          )
          .get(agent) as any
      )?.busy,
  )
  delivery.costs = costs
  /*
   * 1.5.0 (the owner, 2026-12-12): the model fallback. An agent whose
   * model keeps failing goes on with the model's substitute from the
   * server's table, and comes back (fallback.ts).
   */
  const fallbacks = new Fallbacks(db, history, settings, inbox, now)
  fallbacks.enqueue = (host, type, payload, ms) =>
    hosts.enqueue(host, type, payload, ms)
  fallbacks.instruction = (id) => hosts.instruction(id)
  fallbacks.drop = (id) => {
    hosts.drop(id)
  }
  fallbacks.onModelSet = (agent, model, effort, more) =>
    costs.modelSet(agent, model, effort, more)
  fallbacks.onTell = (agent, text) => {
    messages.notice(agent, MODEL_SUBJECT, text)
  }
  fallbacks.onRefused = (agent) => retries.resume(agent)
  // its home was set again while it rested: its next prompt says so
  fallbacks.onHome = (agent, was) => {
    if (modelTold(agent) === undefined) tellModel(agent, was, "fallback")
  }
  retries.onProviderFailed = (agent, row, error, times) => {
    const n = Math.max(fallbacks.count(agent, row), times ?? 0)
    return fallbacks.failed(agent, row, error, n, times !== undefined)
  }
  retries.waits = (row) => fallbacks.waits(row)
  retries.onFailed = (agent) => fallbacks.turnFailed(agent)
  retries.mayMove = (row) => fallbacks.mayMove(row)
  retries.onWorked = (agent, row) => fallbacks.worked(agent, row)
  // 1.6.0: a model's window is learned from what it refused, and caps
  // the compaction thresholds on it (windows.ts)
  const windows = new Windows(db, history, inbox, now)
  costs.windows = windows
  // (what a session holds counts for the model whose steps measured it)
  windows.holdsNow = (model) => costs.heldOn(model)
  retries.onOverflow = (agent, row, text, since) =>
    windows.refused(
      agent,
      row.model,
      costs.contextOn(agent, row.model),
      text,
      since,
    )
  costs.onModelOutside = (agent) => fallbacks.changedOutside(agent)
  delivery.fallbacks = fallbacks
  /*
   * 1.5.2 (the owner, 2026-12-13): an effort that an agent lost (its
   * model no longer offered it, so the look set another) is set back
   * between turns once the model offers it again (effort-back.ts).
   */
  const effortBack = new EffortBack(db, history, settings, inbox, now)
  effortBack.enqueue = (host, type, payload, ms) =>
    hosts.enqueue(host, type, payload, ms)
  effortBack.instruction = (id) => hosts.instruction(id)
  effortBack.drop = (id) => {
    hosts.drop(id)
  }
  effortBack.onModelSet = (agent, model, effort, more) =>
    costs.modelSet(agent, model, effort, more)
  retries.onEffortLost = (agent, model, was, effort) =>
    effortBack.lost(agent, model, was, effort)
  // home again by the fallback: the effort it has there now is the one
  // the way back goes on from
  fallbacks.onModelSet = (agent, model, effort, more) => {
    costs.modelSet(agent, model, effort, more)
    if (more.back === true) effortBack.home(agent, model, effort)
  }
  delivery.effortBack = effortBack
  // what each wake costs (1.1.0): due and skipped, its turns, their steps
  const wakeStats = new WakeStats(db, (at) => costs.day(at), now)
  wakes.stats = wakeStats
  wakes.notify = (agent, subject, text) => messages.notice(agent, subject, text)
  delivery.stats = wakeStats
  /*
   * Costs by kind and by cause (1.1.0-rc7): a turn, and each step, counts
   * for the agent it is billed to under what started the turn; a run's
   * turns and steps are the cause `run` of the agent it counts for.
   */
  const costParts = new CostParts(db, (at) => costs.day(at), now)
  // models whose calls have tokens and cost $0 (1.6.10)
  const unpriced = new Unpriced(
    db,
    inbox,
    () => String(settings.value("server.free_models")),
    now,
    () => costs.day(),
  )
  /*
   * The run whose session this is: while the run works, whoever is
   * registered there (a run that registers under another ID stays its
   * payer's), and once it ended and its agent went (its last step comes
   * after its finish). Not an ended run's session while another agent is
   * registered in it: a failed run's session is kept, the owner may go on
   * in it and register it, and it is that agent's then (the review before
   * 1.4.3: a change of such an agent's model was dropped).
   */
  const runOf = (session: string) => {
    const run = db
      .query("SELECT id, state FROM runs WHERE session_id = ?")
      .get(session) as { id: string; state: string } | null
    if (!run) return undefined
    if (run.state === "starting" || run.state === "running") return run.id
    const agent = agents.agentOfSession(session)
    return agent === undefined || agent === run.id ? run.id : undefined
  }
  const turnKind = (session: string) =>
    (
      db.query("SELECT turn_kind FROM sessions WHERE id = ?").get(session) as {
        turn_kind: string | null
      } | null
    )?.turn_kind ?? "other"
  // whether the turn of an agent's session is a compaction's
  const compactionTurn = (agent: string) => {
    const row = db
      .query("SELECT session_id AS id FROM agents WHERE id = ?")
      .get(agent) as { id: string | null } | null
    return !!row?.id && turnKind(row.id) === "compaction"
  }
  hosts.promptKind = (injection) => {
    const row = db
      .query("SELECT reasons FROM injections WHERE id = ?")
      .get(injection) as { reasons: string } | null
    try {
      return promptCause(JSON.parse(row?.reasons ?? "null"))
    } catch {
      return "other"
    }
  }
  hosts.onTurnStarted = (session, cause, kind, how) => {
    // 1.6.6: in an ended run's session a turn that nobody typed is stopped
    try {
      jobs.turnStartedIn(session, how)
    } catch {}
    wakeStats.turnStarted(cause)
    jobs.goesOn(session)
    const run = runOf(session)
    const agent = run ?? agents.agentOfSession(session)
    // 1.6.5: nothing is on its way into a turn that starts now
    messages.turnOver(session)
    if (agent) costParts.turn(costs.billTo(agent) ?? agent, run ? "run" : kind)
    // a turn that was counted for nobody has no first step to count: the
    // steps of a session that registers during it have no reload
    else costParts.noFirstStep(session)
    // a turn that starts before the resume prompt went: the cut turn goes
    // on already (OpenCode resumed it itself)
    if (agent && !run) costs.uncut(agent)
    // 1.6.4: the turn that follows a compaction in its own execution
    if (agent) costs.turnStarted(agent)
    /*
     * Settings that changed while the agent was not active (1.3.0): a
     * prompt of Autocode's carries them itself; a turn that somebody else
     * started gets them now, as a message into the turn. Not the turn of
     * the notice before a compaction: what it is told there would go with
     * the conversation.
     */
    if (agent && !run && kind !== "compaction") {
      settingsNotices.due(agent)
      // and a change of its model (1.4.3), and the owner's edits of its
      // jobs (1.6.7)
      modelDue(agent)
      ownerEdits.due(agent)
    }
  }
  // the work that outlives its turn (1.1.0-rc2, exact attribution): a
  // notice's turn and a Subagent's steps go by the turn that started it
  const turnWork = new TurnWork(db, now)
  wakeStats.work = turnWork
  hosts.onWorkStarted = (session, ref, parent) =>
    turnWork.started(session, ref, parent)
  hosts.workCause = (session, ref) => turnWork.causeOf(session, ref)
  hosts.workKind = (session, ref) => turnWork.kindOf(session, ref)
  // the session's model as its turn starts, and the model that answered
  // (1.1.0-rc7): an agent's own, not a run's
  hosts.onTurnModel = (event) => {
    const session = String(event.session)
    const agent = runOf(session) ? undefined : agents.agentOfSession(session)
    if (agent) costs.turnModel(agent, event)
  }
  hosts.onAnswered = (event) => {
    const session = String(event.session)
    const agent = runOf(session) ? undefined : agents.agentOfSession(session)
    if (agent) costs.answered(agent, event.model, event.requested)
  }
  costs.instruction = (id) => hosts.instruction(id)
  // 1.6.4: a compaction is over when OpenCode says so (a recovery's, or
  // one past agent.compact_at)
  retries.instruction = (id) => hosts.instruction(id)
  hosts.onCompactionEnded = (agent, ok, error, input) => {
    retries.compactionEnded(agent, ok, error, input)
    costs.compactionEnded(agent, ok, error, input)
  }
  // 1.6.5: what was on its way into a running turn is in it, or was
  // cancelled; or its host's plugin can no longer say
  hosts.onInputDelivered = (session, prompt) => {
    delivery.inputDelivered(session, prompt)
    messages.delivered(session, prompt)
  }
  hosts.onInputCancelled = (session, prompt) => {
    delivery.inputCancelled(session, prompt)
    messages.cancelled(session, prompt)
  }
  hosts.onInputsUnknown = (host) => messages.hostUnknown(host)
  /*
   * The owner changed an agent's model to another (1.4.2; the owner,
   * 2026-12-05: "when i switch model, agent shopuld cancel old model
   * retruies and receive a message about that so it starts work on new
   * model"; asked whether at every switch or only for an agent that was
   * stuck or had failed: "every"). The agent gets the notice, like any
   * message: a prompt of its own when it is idle, steered into a turn
   * that runs. An agent whose turn the plugin stopped (it was in
   * OpenCode's retries on the old model) and one in the error state (its
   * turn failed on the old model) go on at once: the first by the notice,
   * whatever agent.min_interval; the second by its retry, now, which
   * carries the notice.
   */
  // OpenCode says "default" of a model that was set with no effort
  const effortWords = (effort: string | null) =>
    effort && effort !== "default" ? ` (effort ${effort})` : ""
  /*
   * The model an agent was last told, while a change of it waits for the
   * agent's next turn (agents.model_told, 1.4.3): the notice does not wake
   * an agent that is not active (the owner picked it from the open points,
   * 2026-12-05), as the settings' does not (1.3.0). undefined: nothing
   * waits.
   */
  const modelTold = (agent: string): string | null | undefined => {
    const row = db
      .query("SELECT model_told FROM agents WHERE id = ?")
      .get(agent) as { model_told: string | null } | null
    if (!row?.model_told) return undefined
    try {
      const kept = JSON.parse(row.model_told)
      return typeof kept?.model === "string" ? kept.model : null
    } catch {
      return null
    }
  }
  // `by`: who changed it, when not the owner (1.5.0: "fallback", an
  // agent set back to its home model)
  const tellModel = (
    agent: string,
    model: string | null | undefined,
    by?: string,
  ) =>
    db
      .query("UPDATE agents SET model_told = ? WHERE id = ?")
      .run(
        model === undefined
          ? null
          : JSON.stringify({ model, ...(by ? { by } : {}) }),
        agent,
      )
  const toldBy = (agent: string): string | undefined => {
    try {
      const row = db
        .query("SELECT model_told FROM agents WHERE id = ?")
        .get(agent) as { model_told: string | null } | null
      const by = JSON.parse(row?.model_told ?? "null")?.by
      return typeof by === "string" ? by : undefined
    } catch {
      return undefined
    }
  }
  /*
   * A prompt is being written for the agent, or a turn starts in its
   * session: a change of its model that waited is told now. Returns the
   * notice's ID, or undefined when there is nothing to tell (none waits;
   * the change was taken back).
   */
  const modelDue = (agent: string): string | undefined => {
    try {
      const knew = modelTold(agent)
      if (knew === undefined) return undefined
      const by = toldBy(agent)
      tellModel(agent, undefined)
      const now = db
        .query("SELECT model, effort FROM agents WHERE id = ?")
        .get(agent) as { model: string | null; effort: string | null } | null
      if (!now?.model || now.model === knew) return undefined
      const rest =
        "It holds from this turn on. Nothing else changed, and this asks " +
        "nothing of you."
      // 1.5.0: Autocode set it back to its home model (fallback.ts)
      if (by === "fallback")
        return messages.notice(
          agent,
          MODEL_SUBJECT,
          `Autocode set your model back${knew ? ` from ${knew}` : ""} to ` +
            `${now.model}${effortWords(now.effort)}, your own, while you ` +
            `were not active. ${rest}`,
        )
      return messages.notice(
        agent,
        MODEL_SUBJECT,
        `The owner changed your model${knew ? ` from ${knew}` : ""} to ` +
          `${now.model}${effortWords(now.effort)} while you were not ` +
          `active. ${rest}`,
      )
    } catch {
      // never in the way of the prompt or the turn it would have joined
      return undefined
    }
  }
  const modelChanged = (agent: string, change: ModelChange) => {
    const failed = retries.errorOf(agent)
    // the old model, where the server knew another than the new one
    const old = change.from && change.from !== change.to ? change.from : null
    const from = old ? ` from ${old}` : ""
    const effort = effortWords(change.effort)
    const on = " Continue where you left off, on the new model."
    const then = change.interrupted
      ? "Your turn was stopped while OpenCode retried a request" +
        (old ? ` to ${old}` : "") +
        `.${on}`
      : failed
        ? `Your last turn failed (${failed}).${on}`
        : "It holds from your next model call on. Nothing else changed, " +
          "and this asks nothing of you: if you were in the middle of " +
          "work, go on with it; if you were waiting, end your turn and go " +
          "on waiting."
    messages.notice(
      agent,
      MODEL_SUBJECT,
      `The owner changed your model${from} to ${change.to}${effort}. ${then}`,
    )
    // the error state holds what waits for the retry: the retry comes now
    if (failed)
      try {
        retries.request(agent, "owner")
      } catch {}
    // a stopped turn's notice is the owner's own doing: it does not wait
    // for agent.min_interval (the review of the change)
    else if (change.interrupted)
      db.query("UPDATE agents SET last_injection_at = NULL WHERE id = ?").run(
        agent,
      )
  }
  /*
   * The plugin's answer to the owner's change came in (also a late one,
   * after the owner's call ended: 1.4.3). The change is recorded here, as
   * the owner's, and the agent is told here.
   */
  hosts.onModelSet = (session, change) => {
    const { interrupted } = change
    const run = runOf(session)
    const agent = run ?? agents.agentOfSession(session)
    if (!agent) return
    const row = db
      .query("SELECT model FROM agents WHERE id = ?")
      .get(agent) as { model: string | null } | null
    // a run that ended meanwhile (a late answer): nobody is left to tell
    if (!row) return
    const from = row.model
    // as OpenCode says it after the change; an answer without it: as
    // asked, an effort alone on the model the server last saw
    const model = change.model ?? change.asked ?? from
    // no model known at all: the agent's next step says it
    if (!model) return
    // the owner's own choice of a model is the agent's home from now on
    // (1.5.0); an effort alone leaves an agent that is away its home
    if (change.asked) fallbacks.ownerSet(agent)
    // his own choice of a model or an effort: an effort the agent lost
    // is not set back over it (1.5.2)
    effortBack.ownerSet(agent)
    costs.modelSet(agent, model, change.effort, {
      by: "owner",
      ...(interrupted ? { interrupted: true } : {}),
    })
    // an effort alone tells nothing: the model stays
    if (!change.asked && !interrupted) return
    const effort = change.effort
    // the model the server knew for it already, and no turn was stopped:
    // nothing changed for the agent
    if (!interrupted && model === from) return
    /*
     * A run that is well is not told (the last review): a notice that
     * still waits when the run's last turn ends holds the run open, and
     * the turn that the notice then starts gave the run its result.
     */
    if (run && !interrupted && !retries.errorOf(run)) return
    // the model the agent knew, when a change waits for its next turn
    const knew = modelTold(agent)
    /*
     * An agent that is not active is not woken (1.4.3): what it knew is
     * kept, and its next turn is told. Not one that was stuck or had
     * failed on the old model: it goes on now.
     */
    if (
      !interrupted &&
      !retries.errorOf(agent) &&
      !settingsNotices.isActive(agent)
    ) {
      // told as the owner's change, also where a silent return home
      // waited to be told (the review before 1.5.0)
      tellModel(agent, knew === undefined ? from : knew)
      return
    }
    tellModel(agent, undefined)
    modelChanged(agent, {
      from: knew === undefined ? from : knew,
      to: model,
      effort,
      interrupted,
    })
  }
  hosts.onTurnEnded = (
    agent,
    outcome,
    error,
    reply,
    background,
    commands,
    empty,
    message,
  ) => {
    // an empty turn (1.4.2: nothing started it, the model was not asked)
    // is no recovery, and has no reply of its own for a run
    if (!empty) retries.turnEnded(agent, outcome, error, message)
    // 1.6.13: a run whose commands ended with their OpenCode is still to be
    // told, whatever turn ends meanwhile
    const lost = costs.commandsLost(agent)
    if (!lost) costs.uncut(agent)
    const worked = outcome === "succeeded" && !empty
    /*
     * 1.6.13: what the turn says about the run's commands. OpenCode lists
     * them when the model's work is done: not for a turn that failed or was
     * interrupted, nor for a compaction (2.4.5), unless the model went on in
     * that same turn.
     */
    const says = worked && (commands > 0 || !!reply || !compactionTurn(agent))
    // 1.6.13: a run that was told to end its turn for a compaction, or
    // asked for one, goes on after it
    if (says) delivery.dropUnread(agent)
    const compacts = costs.runHeld(agent, says)
    costs.turnEnded(agent, outcome)
    /*
     * A run of a job: past run_usd it fails; idle with its reply it ends,
     * unless something of its own is pending (spec: no queued injection, no
     * open question or approval, no lock wait, no wake of its own, no
     * answer that it waits for by a set time, no Subagent of its own still
     * working in the background: OpenCode 2.3).
     */
    const works =
      background > 0 ||
      // 1.6.13: nor a command of its own
      commands > 0 ||
      lost ||
      compacts
    jobs.turnEnded(
      agent,
      worked ? reply : null,
      works || runWaits(agent, now()),
      says ? commands : null,
      works,
    )
  }
  // What a run at rest waits for, that will start a turn of its. `since`:
  // when its last turn ended.
  const runWaits = (agent: string, since: number): boolean => {
    const at = db
      .query(
        "SELECT s.id, s.inject_pending_at AS prompt FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id WHERE a.id = ?",
      )
      .get(agent) as { id: string; prompt: number | null } | null
    return (
      !!db.query("SELECT 1 FROM queue WHERE agent_id = ?").get(agent) ||
      !!db.query("SELECT 1 FROM wakes WHERE agent_id = ?").get(agent) ||
      !!db
        .query("SELECT 1 FROM lock_entries WHERE agent_id = ? AND held = 0")
        .get(agent) ||
      !!at?.prompt ||
      (!!at && delivery.promptOnItsWay(at.id)) ||
      // 1.9.0: a wake that was on its way into the turn that ended; one
      // that starts no turn in two minutes was in it after all
      (!!at && now() - since < NO_TURN_MS && delivery.wakeOnItsWay(at.id)) ||
      asks.of(agent).length > 0 ||
      // an answer that it waits for by a set time (1.7.0): it comes, or
      // the word that none did
      answers.waits(agent) ||
      // a batch of its own that works (1.8.0)
      batches.works(agent)
    )
  }
  /*
   * The Inbox's agent filter (the owner, 2026-11-17), ?match= an agent
   * pattern: an item's agent, or the agent an ask was sent to.
   */
  const inboxMatch = (url: URL) => {
    const match = url.searchParams.get("match")?.trim() || null
    const pattern = match ? parsePattern(match) : null
    const routedTo = (x: any) =>
      typeof x.routed === "string" && x.routed.startsWith("agent:")
        ? x.routed.slice("agent:".length)
        : null
    return (x: any) =>
      !pattern ||
      [x.agent, routedTo(x)].some(
        (id) => typeof id === "string" && matchesPattern(pattern, id),
      )
  }
  // an answer's instruction, followed to its ack (the review of 0d)
  const answerAck = (instructionId: string) => hosts.instruction(instructionId)
  const answerAlert = (agent: string, title: string, body: string) =>
    inbox.open("alert", { agent, title, body })
  // an agent's Last Active follows its session's turns and steps, not only
  // its own calls (the owner, 2026-11-17)
  hosts.onActivity = (session) => agents.touch(session)
  hosts.onCost = (event) => {
    const session = String(event.session)
    // a run's session counts as its run, also once the run ended and its
    // agent went (its last step comes after its finish: review of rc2)
    const run = runOf(session)
    const agent = run ?? agents.agentOfSession(session)
    if (!agent) return
    const counted = costs.step(agent, event)
    if (counted !== null) {
      /*
       * By kind and by cause (1.1.0-rc7). A Subagent's step has the cause
       * of the turn that started the Subagent; the first own step of a
       * turn is what the turn cost to load the context.
       */
      const sub = event.sub !== undefined && event.sub !== null
      const tokens = stepTokens(event)
      const split = splitStep(counted, tokens, event.rates)
      const first = !sub && costParts.firstStep(session)
      const reload = first && split ? split.input + split.read + split.write : 0
      costParts.step(costs.billTo(agent) ?? agent, {
        cause: run
          ? "run"
          : ((sub ? turnWork.kindOf(session, event.sub) : undefined) ??
            turnKind(session)),
        sub,
        usd: counted,
        tokens,
        split,
        reload,
      })
      // an agent's own turn: the step is its prompt's wakes' too (1.1.0)
      if (!run) wakeStats.step(session, counted, event.sub, reload)
      // tokens at $0: no cap sees it (1.6.10)
      try {
        unpriced.step(
          session,
          costs.billTo(agent) ?? agent,
          event,
          counted,
          tokens,
        )
      } catch (err) {
        log(`a step without a price: ${(err as Error).message}`)
      }
    }
    if (run)
      db.query("UPDATE runs SET cost = ? WHERE id = ?").run(
        costs.runCost(run),
        run,
      )
  }
  // what calls that failed after they had begun to answer cost is in no
  // record and stops at no cap: the owner is told (1.6.10)
  const failingCalls = new FailingCalls({
    db,
    history,
    inbox,
    now,
    day: () => costs.day(),
    runOf,
    agentOf: (session) => agents.agentOfSession(session),
    billTo: (run) => costs.billTo(run),
    notice: (agent, subject, text) => messages.notice(agent, subject, text),
  })
  hosts.onCallFailing = (event) => failingCalls.report(event)
  /*
   * A session's cost from before it registered (1.1.0-rc3): the first time
   * a session becomes an agent's, its plugin is asked for its earlier steps
   * (not a run's: its session is new); it reports them as cost.past, and so
   * it does a compaction's cost when the compaction's turn ends.
   */
  hosts.onPastCost = (event) => {
    const session = String(event.session)
    const run = runOf(session)
    const agent = run ?? agents.agentOfSession(session)
    if (!agent) return
    // by cause (1.1.0-rc7): a run's, the steps from before the session
    // registered, or a compaction's own cost; none of them is split
    const cause = run
      ? "run"
      : event.account === true
        ? "earlier"
        : "compaction"
    costs.past(
      agent,
      session,
      event.steps,
      event.account === true,
      (payer, usd, day) => costParts.step(payer, { cause, usd, day }),
    )
    if (run)
      db.query("UPDATE runs SET cost = ? WHERE id = ?").run(
        costs.runCost(run),
        run,
      )
  }
  /*
   * What a session spends outside its steps (1.1.2): OpenCode's cache
   * warming keeps a session's cache alive with requests that leave no
   * message, so no step event and no record has their cost. The plugin
   * finds each in the session's totals and reports it here: filed once (by
   * its reference) on the day it was spent, under the cause `warming`,
   * divided by kind when the plugin knew the model's rates. It is no
   * activity of the session and no step of a turn: the agent's Last
   * Active, context and model, its turn's reload and its wakes' costs stay
   * as they are.
   */
  const USAGE_KEPT_MS = 7 * 86_400_000
  hosts.onUsageCost = (event) => {
    const cause = usageCause(event.source)
    const ref = event.ref
    // a reference longer than the IDs kept would be cut to another's
    if (!cause || typeof ref !== "string" || !ref || ref.length > 150) return
    const session = String(event.session)
    const run = runOf(session)
    const agent = run ?? agents.agentOfSession(session)
    if (!agent) return
    // when it was spent: a report that names no time, a time to come, or
    // one from long ago (a report waits no week) is of now
    const at =
      typeof event.at === "number" &&
      Number.isFinite(event.at) &&
      event.at <= now() &&
      event.at > now() - USAGE_KEPT_MS
        ? event.at
        : now()
    const tokens = stepTokens(event)
    costs.past(
      agent,
      session,
      [[`usage:${ref}`, at, event.usd]],
      false,
      (payer, usd, day) =>
        costParts.step(payer, {
          cause: run ? "run" : cause,
          usd,
          day,
          tokens,
          split: splitStep(usd, tokens, event.rates),
        }),
    )
    if (run)
      db.query("UPDATE runs SET cost = ? WHERE id = ?").run(
        costs.runCost(run),
        run,
      )
  }
  hosts.onAccounted = (session, ok, _result, error) =>
    costs.accountingEnded(session, agents.agentOfSession(session), ok, error)
  // OpenCode's automations are off for an agent (1.4.0): what the plugin
  // paused of an agent's session, at its registration or its pause
  hosts.onAutomations = (session, why, automations) => {
    const agent = agents.agentOfSession(session)
    if (agent)
      history.record("agent.automations", {
        agent,
        session,
        data: { why, automations },
      })
  }
  costs.onCapPause = (agent) => agents.automationsOff(agent)
  // 1.4.0: the recovery set an agent's model and effort
  retries.onModelSet = (agent, model, effort, more) =>
    costs.modelSet(agent, model, effort, more)
  // 1.6.13: a command that a run waited for ended, and its turn starts
  hosts.onNotice = (session, ref) => {
    if (ref.startsWith("sh_")) jobs.commandEnded(session)
  }
  // 1.6.13: the runs that waited for a command of an OpenCode that is gone
  hosts.onProcess = (host, since) => {
    for (const { run, commands } of jobs.commandsLost(host, since))
      costs.cut(run, commands)
  }
  hosts.onCut = (session) => {
    const agent = agents.agentOfSession(session)
    if (agent && !retries.compactionCut(agent)) costs.cut(agent)
  }
  // (1.10.0: a retry that began no turn: without this none came any more)
  hosts.onNoTurn = (session) => {
    const agent = agents.agentOfSession(session)
    // (not while the plugin has not said what became of the prompt)
    if (!agent || delivery.promptOpen(session)) return
    if (!retries.compactionCut(agent)) retries.noTurn(agent)
  }
  hosts.onAsk = (host, event) => {
    if (event.type === "asks.pending") {
      if (event.pending && typeof event.pending === "object")
        asks.stillPending(heldBy(host, event.pending))
      return
    }
    if (event.type === "ask.settled") {
      asks.settled(
        String(event.session),
        String(event.ref ?? ""),
        String(event.how ?? "answered"),
      )
      return
    }
    const agent = agents.agentOfSession(String(event.session))
    if (agent) asks.opened(host, agent, event)
  }
  const agents = new Agents(
    db,
    history,
    hosts,
    now,
    (agent) => {
      inbox.closeForAgent(agent)
      wakeStats.forget(agent)
      turnWork.forget(agent)
      retries.forget(agent)
      locks.unregistered(agent)
      asks.unregistered(agent)
      messages.dropNotices(agent)
      // it waits for no answer any more (1.8.1)
      answers.gone(agent)
      // the jobs it set go with it (the owner, 2026-11-09)
      for (const name of jobs.createdBy(agent))
        jobs.remove(name, agent, "creator unregistered")
    },
    (agent) => delivery.cancelPending(agent),
  )
  agents.extra = (agent) => ({ cost: costs.view(agent) })
  /*
   * Jobs and their runs (tier 0f): a run's session is registered by the
   * owner's rule; its result is a message from autocode, or an inbox item for
   * the owner.
   */
  const jobs = new Jobs({
    db,
    history,
    now,
    tz,
    enqueue: (host, type, payload, expiresInMs) =>
      hosts.enqueue(host, type, payload, expiresInMs),
    instruction: (instructionId) => hosts.instruction(instructionId),
    atWork: (session) => hosts.atWork(session),
    noteSession: (host, session) => {
      const row = db
        .query("SELECT directory FROM hosts WHERE id = ?")
        .get(host) as any
      hosts.noteSessions(host, [
        { id: session, directory: row?.directory ?? "" },
      ])
    },
    // never forced: an ID another live session holds is not taken
    register: (agentId, session, description) =>
      agents.register({ kind: "admin" } as any, {
        id: agentId,
        session,
        description,
      }),
    unregister: (agentId, quiet) =>
      agents.unregister(agentId, "autocode", quiet),
    agentOf: (session) => agents.agentOfSession(session),
    // read for the run's ID: a rule for JOB:* sets it for a job's runs
    stopAfter: (runId) =>
      parseDuration(
        String(
          resolveSettings(settings.layers(), runId).values[
            "agent.run_stop_after"
          ],
        ),
      ),
    takeBack: (session) => hosts.takeBack(session),
    takeBackStop: (session) => hosts.takeBackStop(session),
    keepFailed: (runId) => {
      const { values } = resolveSettings(settings.layers(), runId)
      const keep = String(values["agent.run_keep_failed"])
      return keep === "forever" ? null : parseDuration(keep)
    },
    unsend: (instruction) => hosts.cancel(instruction),
    // the owner (the inbox) and agents, a pattern or a list of both
    tell: (to, subject, text, but) => {
      const parts = to.split(",").map((x) => x.trim())
      if (parts.includes("owner") && but !== "owner")
        inbox.open("alert", {
          title: subject.replace(/^./, (c) => c.toUpperCase()),
          body: text,
        })
      const agentParts = parts.filter((x) => x && x !== "owner")
      let told = 0
      if (!agentParts.length) return told
      for (const id of db
        .query("SELECT id FROM agents ORDER BY id")
        .all()
        .map((r: any) => r.id as string))
        if (id !== but && agentParts.some((p) => matchesPattern([p], id))) {
          messages.notice(id, subject, text)
          told++
        }
      return told
    },
    alert: (title, body) => inbox.open("alert", { title, body }),
    spent: (agent) => costs.runCost(agent),
    costToday: (job) => costs.jobToday(job),
    askText: (ask) => asks.askText(ask),
    askedBy: (ask) =>
      (
        db.query("SELECT agent_id FROM asks WHERE id = ?").get(ask) as {
          agent_id: string
        } | null
      )?.agent_id ?? null,
    released: (agent) => asks.unregistered(agent),
    load: (hostId) => {
      const h = db
        .query(
          "SELECT id, machine, directory, process_kind FROM hosts WHERE id = ?",
        )
        .get(hostId) as any
      if (h) loader.load(h)
    },
  })
  jobs.waits = (run, since) => runWaits(run, since)
  const batches = new Batches({
    db,
    history,
    now,
    jobs,
    log,
    tell: (to, subject, text, but) => jobs.tell(to, subject, text, but),
    alert: (title, body) => inbox.open("alert", { title, body }),
  })
  jobs.openBatches = (agent) => batches.open(agent)
  jobs.endOldTokens()
  asks.jobIdle = (job) => jobs.idle(job)
  asks.setJob = (def, agent) => jobs.approved(def as ProposedJob, agent)
  // 1.6.7: a failed run's session whose time is over was deleted, or not
  hosts.onSessionDropped = (session, answer) =>
    jobs.dropAnswered(session, answer)
  /*
   * An approved wake counts from the approval, with the terms it showed.
   * One that cannot be set any more (its end passed while it waited, its
   * check's time limit is above a maximum that was lowered) is told to the
   * agent by the approval's notice, and to the owner by an alert (the
   * review before 1.1.0-rc5: the owner's answer said nothing of it).
   */
  asks.setWake = (def, agent) => {
    const { name, ...terms } = def as Record<string, string>
    try {
      const end = / until (\S+)$/.exec(terms.trigger ?? "")?.[1]
      if (end && Date.parse(end) <= now())
        throw new AutocodeError(
          "bad_trigger",
          `its end (${localTime(Date.parse(end), tz())}) passed before ` +
            "the approval",
        )
      wakes.set(agent, name, terms, agent)
    } catch (err) {
      const why = (err as Error).message
      inbox.open("alert", {
        agent,
        title: `Wake ${name} of ${agent} was approved but could not be set`,
        body: `${why.slice(0, 1).toUpperCase()}${why.slice(1)}.`,
      })
      throw err
    }
  }
  wakes.dropProposal = (agent, name, by, why) =>
    asks.dropWakeProposal(agent, name, by, why)
  asks.startJob = (job, ask) =>
    jobs.start(job, "ask", "ask", undefined, ask)?.id ?? null
  retries.onGivenUp = (agent, reason, message) =>
    jobs.turnsFailed(agent, reason, message)
  hosts.runsOf = (host) => jobs.runSessionsOf(host)
  hosts.lastTurnsOf = (host) => jobs.lastTurnsOf(host)
  // a session cannot register itself while a turn of its ended run runs
  // in it (the owner may register it)
  agents.registerCheck = (session) => {
    const refused = runEnded(session)
    if (refused) throw refused
  }
  /*
   * When a session was first some agent's, as far as History still knows:
   * its steps since then were counted as they ran, under whatever ID it had
   * (found on the live data, 2026-11-21: a session registered under another
   * ID before steps were told by their IDs had those days counted again).
   */
  const firstRegistered = (session: string): number | null =>
    (
      db
        .query(
          "SELECT MIN(at) AS at FROM history WHERE session = ? " +
            "AND kind IN ('agent.registered', 'agent.moved')",
        )
        .get(session) as { at: number | null } | null
    )?.at ?? null
  // a session that becomes an agent's is accounted for, once (not a run's):
  // all its earlier steps, or those before its first registration when it
  // was registered before
  agents.onBound = (agent, session, host) => {
    if (!host || costs.billTo(agent) !== null || costs.accounted(session))
      return
    const first = firstRegistered(session)
    hosts.enqueue(host, "account", {
      session,
      ...(first !== null && first < now() - 1000 ? { before: first } : {}),
    })
    costs.accountingStarted(session)
  }
  hosts.onNewInstance = (host) => {
    delivery.hostBack(host)
    // 1.6.5: a new plugin knows of no prompt that the one before steered.
    // (Not at every hello: the same plugin says it again after a failed
    // poll, and still reports its deliveries.)
    messages.hostUnknown(host)
  }
  history.record("server.started", { data: { id, version: VERSION } })
  locks.sweep()
  // alerts about failed turns of agents that work again (or are gone)
  for (const r of db
    .query(
      "SELECT DISTINCT i.agent_id AS id FROM inbox i LEFT JOIN agents a " +
        "ON a.id = i.agent_id WHERE i.kind = 'alert' AND i.closed_at IS NULL " +
        "AND i.agent_id IS NOT NULL AND a.error IS NULL",
    )
    .all() as { id: string }[])
    inbox.closeErrorAlerts(r.id)
  // 1.5.1: agents an earlier version left in the error state after a
  // refused request (HTTP 401 or 403), which it did not retry
  retries.revive()

  // The calling session's agent ID; a session that is not registered has no
  // wakes or messages.
  /*
   * What waits for the owner (1.1.0-rc2; the owner, 2026-11-20: a
   * highlight on the Inbox tab "when it has messages for us"): open
   * messages to the owner that are not reports, open alerts, and open asks
   * that are the owner's to answer: sent to the owner, or handed back with
   * a note by the agent or job that could not answer. Not a report (it
   * needs no answer), nor an ask that an agent or a job is answering.
   */
  // 1.6.5: what is on its way into the agent's running turn, when
  // anything is (a steered prompt that OpenCode has not delivered yet)
  const comingOf = (agent: string): { coming?: string[] } => {
    const coming = messages.coming(agent)
    return coming.length ? { coming } : {}
  }
  // 1.7.0: how many of an agent's waiting messages are not urgent, and when
  // they come at the latest
  const keptOf = (agent: string): { kept?: number; kept_until?: string } => {
    const kept = messages.kept(agent)
    return kept
      ? { kept: kept.n, kept_until: new Date(kept.until).toISOString() }
      : {}
  }
  const batchesOf = (agent: string) => {
    const open = batches.open(agent)
    return open.length ? { batches: open } : {}
  }
  const answersOf = (agent: string) => {
    const open = answers.of(agent)
    return open ? { answers: open } : {}
  }
  const waitingForOwner = (): number =>
    inbox.list().filter((i) => !i.report).length +
    asks.open().filter((k) => k.routed === "owner" || k.notes.length > 0).length
  // 1.6.6: what a session is told while a turn of its ended run still
  // runs in it. Through 1.6.5 it was told to register, and it could.
  const runEnded = (session: string | undefined) => {
    const run = session ? jobs.endedRunOf(session) : undefined
    return run
      ? new AutocodeError(
          "run_ended",
          `this session was the run ${run}, which has ended: end your ` +
            "turn now, with no further tool call",
          403,
        )
      : undefined
  }
  const me = (caller: { session?: string } | undefined): string => {
    const agent = caller?.session ? agents.agentOfSession(caller.session) : ""
    if (!agent) throw runEnded(caller?.session) ?? notRegistered()
    return agent
  }
  // Whether the plugin of a session's host is older than 1.3.0, when the
  // settings' names got their groups; one that says no version is.
  const pluginBefore13 = (session: string): boolean => {
    const row = db
      .query(
        "SELECT h.plugin_version AS v FROM sessions s " +
          "JOIN hosts h ON h.id = s.host_id WHERE s.id = ?",
      )
      .get(session) as { v: string | null } | null
    const m = /^(\d+)\.(\d+)/.exec(row?.v ?? "")
    if (!m) return true
    const [major, minor] = [Number(m[1]), Number(m[2])]
    return major < 1 || (major === 1 && minor < 3)
  }
  /*
   * An agent is told when the settings that hold for it change (1.2.3),
   * at once when it is active, else inside its next turn (1.3.0): the
   * rules are in settings-notice.ts.
   */
  const settingsNotices = new SettingsNotices(
    db,
    settings,
    now,
    (agent, text) => messages.notice(agent, SETTINGS_SUBJECT, text),
  )
  // the owner's edits of the jobs that agents set (1.6.7)
  const ownerEdits = new OwnerEdits(db, now, {
    isActive: (agent) => settingsNotices.isActive(agent),
    settings: (job) => jobs.settings(job),
    send: (agent, subject, text) => messages.notice(agent, subject, text),
  })
  jobs.edits = ownerEdits
  // into the prompt that is being written for an agent: its settings'
  // notice, then its model's (1.4.3), then those of its jobs (1.6.7)
  delivery.settingsDue = (agent) =>
    [
      settingsNotices.due(agent),
      modelDue(agent),
      ...ownerEdits.due(agent),
    ].filter((id): id is string => !!id)
  // A rename: the owner's rules go by the ID, so other settings may hold
  // for the agent under its new one.
  const renamed = (id: string, to: unknown, by: "owner" | "self") => {
    const before = settings.layers()
    const agent = agents.rename(id, to, by)
    settingsNotices.renamed(id, agent.id, before)
    return agent
  }
  // Whose lock: the calling agent's, or for the owner the registered agent
  // it names.
  const lockAgent = (caller: any, b: any): string => {
    if (caller?.kind !== "admin") return me(caller)
    if (typeof b?.agent !== "string" || !b.agent)
      throw new AutocodeError(
        "bad_request",
        "the owner names the agent: {agent: ID}",
      )
    return agents.get(b.agent).id
  }
  /*
   * A job is set, by the owner or by the agent whose own it is (1.6.7).
   * `who` says who calls and which job that is; `ask`: agent.job_mode is
   * ask, and the owner approves it first. It is asked again once the plugin
   * was waited for (the effort's check): the agent may be gone by then, or
   * have another ID, and the owner may have switched the mode.
   *
   * `whole`: the fields are a definition (PUT); else they are changes of the
   * job when it is there, and of a new one everything it needs. What the
   * agent proposed before and is still open is what its next proposal
   * changes, so that two changes in a row do not lose the first.
   */
  const setsJob = async (
    who: () => { agent?: string; name: string; ask?: boolean },
    body: any,
    how: { whole: boolean; session?: string; signal?: AbortSignal },
  ): Promise<{ status: number; body: any }> => {
    const came = now()
    // who calls, the job as it is, and as the call would have it
    const plan = () => {
      const caller = who()
      const { agent, name } = caller
      const row = jobs.row(name)
      if (agent && row && row.created_by !== agent)
        throw new AutocodeError(
          "forbidden",
          `the job ${name} is not yours`,
          403,
        )
      if (!agent && !how.whole && !row)
        throw new AutocodeError("no_job", `no job ${name}`, 404)
      const was = row ? defOf(row) : undefined
      if (!agent)
        return {
          ...caller,
          was,
          open: undefined,
          def: jobs.check(name, body, how.whole ? undefined : was),
        }
      const open: ProposedJob | undefined = caller.ask
        ? asks.openJob(agent, name)
        : undefined
      const from = open ? jobs.proposed(open) : was
      // an agent's job has a cap, its own folder and itself by default
      if (
        (!from && body.run_usd === undefined) ||
        body.run_usd === null ||
        body.run_usd === "off"
      )
        throw new AutocodeError(
          "bad_request",
          "run_usd is required for an agent's job: its most dollars a run",
        )
      const own = (key: "host" | "to", value: () => unknown) =>
        body[key] === null || (!from && body[key] === undefined)
          ? { [key]: value() }
          : {}
      return {
        ...caller,
        was,
        open,
        def: jobs.check(
          name,
          {
            ...body,
            ...own(
              "host",
              () =>
                (
                  db
                    .query("SELECT host_id FROM sessions WHERE id = ?")
                    .get(how.session ?? "") as any
                )?.host_id,
            ),
            ...own("to", () => agent),
          },
          from,
        ),
      }
    }
    const first = plan()
    const proposed =
      first.open && (first.open.given?.includes("variant") ?? true)
    let unchecked = await checkEffort(
      { db, hosts, now, closing: () => closing },
      first.def,
      first.was,
      body.variant
        ? undefined
        : proposed
          ? "your open proposal has"
          : "the job has",
      how.signal,
    )
    const { agent, name, ask, was, def, open } = plan()
    // the owner gave it another model or host meanwhile
    if (def.variant && !sameEffort(def, first.def) && !sameEffort(def, was))
      unchecked = "the job was changed while OpenCode was asked"
    const told = unchecked ? { unchecked } : {}
    const changes = was ? changesOf(was, def) : undefined
    if (agent && ask && (!changes || changes.length)) {
      // what would change is what the approval is for: a setting that was
      // sent as the job has it is none of it, and an edit of the owner's
      // while it waits stays
      const given = changes?.map((c) => c.setting)
      const approval = asks.proposeJob(
        agent,
        how.session!,
        name,
        !!was,
        [
          ...jobs.describeDef(def, was, unchecked),
          ...hadBefore(
            was ? undefined : ownerEdits.before(agent, name, settingsOf(def)),
          ),
        ],
        { ...def, ...(given ? { given } : {}) },
        changes?.find((c) => c.setting === "prompt")?.from_chars,
      )
      return {
        status: 202,
        body: {
          state: "asked",
          name,
          approval: approval.id,
          ...(was ? { change: true } : {}),
          ...(open ? { joined: true } : {}),
          ...told,
        },
      }
    }
    // (with what waited it changes nothing: the agent took that back)
    if (agent && ask) asks.withdrawJob(agent, name)
    if (agent && !ask)
      refusesUnseen(agent, name, {
        at: came,
        cut: !!how.signal?.aborted,
        is: was && settingsOf(was),
        to: settingsOf(def),
        given: JOB_SETTINGS.filter((s) => body[s] !== undefined),
      })
    const res = jobs.store(def, agent ?? "owner")
    return {
      status: res.status,
      body: {
        ...(agent ? { state: "set", name } : {}),
        job: res.job,
        ...(changes ? { changed: cutChanges(changes) } : {}),
        ...told,
      },
    }
  }
  // The owner's edits that an agent has not seen, each in words of its own:
  // the setting, what the owner set, what the agent gave.
  const unseenTexts = (
    unseen: Unseen,
    say: (setting: string, owners: string, agents: string) => string,
  ) =>
    unseen.changes.map((c) =>
      say(
        jobSettingName(c.setting),
        jobSettingText(c.setting, c.from, c.from_chars),
        jobSettingText(c.setting, c.to, c.to_chars),
      ),
    )
  // What the owner reads in an approval of a job that was there before: with
  // agent.job_mode ask nothing is refused, the owner decides (1.6.7).
  const hadBefore = (had: Unseen | undefined): string[] => {
    if (!had) return []
    const on = localTime(had.at, tz())
    if (had.job === "deleted")
      return ["", `You deleted a job of this name on ${on}.`]
    return [
      "",
      `You had changed this job on ${on}, before the agent deleted it:`,
      ...unseenTexts(
        had,
        (setting, owners, agents) =>
          `- ${setting}: ${owners} as you set it, ${agents} in this proposal`,
      ),
    ]
  }
  // An agent does not undo an edit of the owner's that it has not seen: the
  // refusal shows it, so the same call again is taken (owner-edits.ts).
  const refusesUnseen = (
    agent: string,
    name: string,
    call: Parameters<OwnerEdits["unseen"]>[2],
  ) => {
    const unseen = ownerEdits.unseen(agent, name, call)
    if (!unseen) return
    const on = localTime(unseen.at, tz())
    // "max_runs is 10, you gave 14; run_usd is 2, you gave 5"
    const said = (is: string, gave: string) =>
      unseenTexts(
        unseen,
        (setting, owners, agents) =>
          `${setting} ${is} ${owners}, ${gave} ${agents}`,
      ).join("; ")
    const why = {
      there:
        `the owner changed the job ${name} on ${on}, and you have not seen ` +
        `it since: ${said("is", "you gave")}. Nothing was set. To keep what ` +
        "the owner set, leave those settings out: job_set changes only what " +
        "you give.",
      deleted:
        `the owner deleted the job ${name} on ${on}, and you have not set ` +
        "it since. Nothing was set.",
      dropped:
        `the owner changed the job ${name} on ${on}, before you deleted it, ` +
        `and you have not seen that: ${said("was", "and would be")}. ` +
        "Nothing was set. To keep what the owner set, give those settings " +
        "so.",
    }[unseen.job]
    throw new AutocodeError(
      "job_changed",
      `${why} The same call again sets it as you gave it.`,
      409,
    )
  }
  // Who acts: the owner (admin token) or the calling agent.
  const actor = (caller: any): string =>
    caller?.kind === "admin" ? "owner" : me(caller)
  const agentParam = (value: string | undefined): string => {
    const agent = checkId(value, "agent ID")
    agents.get(agent)
    return agent
  }

  /*
   * A deleted session: its asks close and its agent's locks go (no turn of
   * it can release them); the agent stays, offline, so the owner can move
   * its ID to a new session with its wakes (spec, Registration), until
   * agent.expire_after.
   */
  const sessionDeleted = (session: string) => {
    asks.gone(session)
    const row = db
      .query("SELECT host_id FROM sessions WHERE id = ?")
      .get(session) as any
    const agent = agents.agentOfSession(session) ?? null
    history.record("session.deleted", {
      session,
      host: row?.host_id ?? null,
      agent,
    })
    if (agent) locks.unregistered(agent)
    // 1.6.8: a run whose session it was is over
    try {
      jobs.sessionGone(session)
    } catch {}
  }

  // The server stops: a call that waits for a plugin's answer ends.
  let closing = false
  const routes: Route[] = [
    {
      method: "GET",
      path: "/v1/info",
      access: "public",
      summary: "server ID and version",
      // and the oldest OpenCode it works with (the owner, 2026-11-17)
      handler: () => ({ id, version: VERSION, opencode_min: MIN_OPENCODE }),
    },
    {
      method: "GET",
      path: "/v1/whoami",
      access: ["admin", "consumer", "session"],
      summary: "the kind of the calling token",
      handler: ({ caller }) =>
        caller?.session
          ? { kind: caller.kind, session: caller.session }
          : { kind: caller?.kind },
    },
    {
      method: "POST",
      path: "/v1/hosts/:host/hello",
      access: ["consumer"],
      summary: "a plugin instance says hello",
      handler: async ({ params, body }) =>
        hosts.hello(params.host!, await body()),
    },
    {
      method: "GET",
      path: "/v1/hosts/:host/next",
      access: ["consumer"],
      summary: "long-poll for instructions",
      handler: async ({ params, url, req }) => {
        const wait = Number(url.searchParams.get("wait") ?? pollWait)
        if (!Number.isFinite(wait) || wait < 0)
          throw new AutocodeError("bad_request", "wait must be seconds")
        return hosts.next(
          params.host!,
          url.searchParams.get("instance"),
          wait,
          req.signal,
        )
      },
    },
    {
      method: "POST",
      path: "/v1/hosts/next",
      access: ["consumer"],
      summary:
        "one long-poll for all the folders of an OpenCode process {line, seq, " +
        "wait, hosts: [{host, instance}]}; a newer one ends the older",
      handler: async ({ body, req }) => hosts.nextOf(await body(), req.signal),
    },
    {
      method: "POST",
      path: "/v1/hosts/:host/events",
      access: ["consumer"],
      summary: "acknowledgements and events from a plugin",
      handler: async ({ params, body }) =>
        hosts.events(params.host!, await body(), sessionDeleted),
    },
    {
      method: "POST",
      path: "/v1/hosts/:host/sessions/:session/token",
      access: ["consumer"],
      summary: "a token for one of the host's sessions",
      handler: async ({ params, body }) => {
        const host = params.host!
        checkId(host, "host ID")
        const session = checkId(params.session, "session ID")
        const input = await body()
        if (!db.query("SELECT 1 FROM hosts WHERE id = ?").get(host))
          throw new AutocodeError(
            "unknown_host",
            `host ${host} has not said hello`,
            404,
          )
        hosts.requireSupported(host)
        // A deleted session never comes back (a late call from it must not take
        // its agent ID back).
        if (
          (
            db
              .query("SELECT deleted_at FROM sessions WHERE id = ?")
              .get(session) as any
          )?.deleted_at
        )
          throw new AutocodeError(
            "session_gone",
            `session ${session} was deleted`,
            410,
          )
        const directory =
          typeof input?.directory === "string" ? input.directory : ""
        /*
         * A session that another host holds, online and on another
         * machine, gives its copy here no token: the copy cannot act for
         * it (1.3.2; the owner, 2026-11-30).
         */
        const kept = hosts.noteSessions(
          host,
          [{ id: session, directory }],
          "token",
        )
        if (kept.length)
          throw new AutocodeError(
            "session_elsewhere",
            `session ${session} belongs to host ${hosts.holder(session)}, ` +
              "which is online; this copy of it cannot act for it",
            409,
          )
        const token = issueSessionToken(db, session, now())
        history.record("session.token", {
          session,
          host,
          agent: agents.agentOfSession(session) ?? null,
        })
        return { token, session, server: { id } }
      },
    },
    {
      method: "GET",
      path: "/v1/hosts",
      access: ["admin", "consumer"],
      summary: "the plugin instances the server knows",
      handler: () => ({ hosts: hosts.list() }),
    },
    {
      method: "DELETE",
      path: "/v1/hosts/:host",
      access: ["admin"],
      summary:
        "remove an offline host's record (one that no agent, job or run " +
        "needs); the others go by themselves after server.host_expire_after",
      handler: ({ params }) => hosts.remove(params.host!),
    },
    {
      method: "POST",
      path: "/v1/agents",
      access: ["session", "admin"],
      summary: "register an agent",
      handler: async ({ caller, body }) => {
        const result = agents.register(caller!, await body())
        return json({ agent: result.agent }, result.status)
      },
    },
    {
      method: "GET",
      path: "/v1/agents",
      access: ["session", "admin", "consumer"],
      summary:
        "discover agents by pattern; the owner's ?unregistered=1 adds the " +
        "IDs that spent and are gone, marked",
      handler: ({ caller, url }) => {
        const match = url.searchParams.get("match")
        const owner = caller!.kind !== "session"
        // an error's text is the owner's to read (1.6.0)
        const list: any[] = agents
          .list(match, owner ? "owner" : "discover", caller!.kind === "admin")
          .map((x) => (owner ? { ...x, registered: true } : x))
        const gone = url.searchParams.get("unregistered")
        if (!owner || !(gone === "1" || gone === "true"))
          return { agents: list }
        const pattern = match?.trim() ? parsePattern(match) : null
        const ids = new Set(list.map((x) => x.id))
        for (const id of costs.spenders())
          if (!ids.has(id) && (!pattern || matchesPattern(pattern, id)))
            list.push({
              id,
              registered: false,
              status: "unregistered",
              description: "",
              ...agents.lastSeen(id),
              cost: costs.view(id),
            })
        list.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0))
        return { agents: list }
      },
    },
    {
      method: "GET",
      path: "/v1/agents/:id",
      access: ["admin", "consumer"],
      summary:
        "one agent (the owner's read has the text of its error, " +
        "error.message)",
      handler: ({ params, caller }) => ({
        agent: agents.get(params.id!, caller?.kind === "admin"),
      }),
    },
    {
      method: "PATCH",
      path: "/v1/agents/:id",
      access: ["admin"],
      summary: "change an agent's description",
      handler: async ({ params, body }) => ({
        agent: agents.patch(params.id!, await body()),
      }),
    },
    {
      method: "POST",
      path: "/v1/agents/:id/rename",
      access: ["admin"],
      summary:
        "rename an agent in place ({id}): its wakes, messages, locks, " +
        "spend, settings and jobs come along; the old ID forwards",
      handler: async ({ params, body }) => ({
        agent: renamed(params.id!, ((await body()) as any)?.id, "owner"),
      }),
    },
    {
      method: "POST",
      path: "/v1/me/rename",
      access: ["session"],
      summary: "rename the calling agent in place ({id})",
      handler: async ({ caller, body }) => ({
        agent: renamed(me(caller), ((await body()) as any)?.id, "self"),
      }),
    },
    {
      method: "DELETE",
      path: "/v1/agents/:id",
      access: ["admin"],
      summary: "unregister an agent",
      handler: ({ params }) =>
        agents.unregister(checkId(params.id, "agent ID"), "owner"),
    },
    {
      method: "POST",
      path: "/v1/tokens/:kind/rotate",
      access: ["admin"],
      summary:
        "replace the admin or the consumer token (a leaked one): the old " +
        "one stops at once; the new one is saved in the server's data folder",
      handler: ({ params }) => {
        const kind = params.kind
        if (kind !== "admin" && kind !== "consumer")
          throw new AutocodeError(
            "bad_request",
            "the token to replace is admin or consumer " +
              "(an agent's: POST /v1/agents/{id}/token/rotate)",
          )
        const made = rotateOwnerToken(db, options.dataDir, kind, now())
        // polls opened with the old consumer token get nothing more
        if (kind === "consumer") hosts.dropPolls()
        history.record("token.rotated", { data: { kind } })
        return { kind, ...made }
      },
    },
    {
      method: "POST",
      path: "/v1/agents/:id/token/rotate",
      access: ["admin"],
      summary: "replace an agent's session token",
      handler: ({ params }) => agents.rotate(params.id!),
    },
    {
      method: "GET",
      path: "/v1/me",
      access: ["session"],
      summary:
        "the calling session's registration and status, the server's time " +
        "and zone, the delivery settings, its wakes, how many messages " +
        "wait for it, its spend and context, its open asks, and what it " +
        "has open in the owner's Inbox",
      handler: ({ caller }) => {
        const res: any = agents.me(caller!.session!)
        const agent: string | undefined = res.registered
          ? res.agent.id
          : undefined
        const values: Record<string, unknown> = agent
          ? resolveSettings(settings.layers(), agent).values
          : {}
        const value = (key: string) =>
          agent ? values[key] : settings.value(key)
        // what the plugin and the agent's status read of its settings
        const read = [
          "agent.min_interval",
          "agent.max_tool_wait",
          "agent.retry_interval",
          "agent.retry_attempts",
          // how the agent's periodic wakes are gated (1.1.0-rc5)
          "agent.wake_mode",
        ]
        const told: Record<string, unknown> = {}
        for (const key of read) told[key] = value(key)
        /*
         * A plugin from before 1.3.0 reads them under the names they had
         * then: it finds them there too, so that its tools keep working
         * until it is updated (a tool's wait goes by agent.max_tool_wait).
         */
        if (pluginBefore13(caller!.session!))
          for (const key of read) told[key.slice("agent.".length)] = told[key]
        return {
          ...res,
          server: {
            id,
            time: new Date(now()).toISOString(),
            timezone: tz(),
          },
          settings: told,
          // the linked servers: their agents are SERVER/AGENT (1.2.0)
          links: links.names(),
          ...(agent
            ? {
                wakes: wakes.summary(agent),
                // the messages waiting for a prompt, a steer or a read
                waiting: messages.waiting(agent),
                // of which not urgent, and when they come at the latest
                // (1.7.0)
                ...keptOf(agent),
                locks: locks.of(agent),
                // the runs that work which it started, and whose cost
                // counts for another (1.6.8); its own are in cost
                runs_started: jobs.startedElsewhere(agent),
                // its batches of runs that work (1.8.0)
                ...batchesOf(agent),
                // the answers it waits for by a set time, and those that
                // others wait for from it (1.7.0)
                ...answersOf(agent),
                asks: asks.of(agent),
                // its open messages and reports in the owner's Inbox, which
                // it may close once they no longer matter (1.1.0-rc4)
                inbox: inbox.of(agent),
                cost: {
                  ...costs.view(agent),
                  // a run's own session: what the run spent and its cap
                  // (1.4.3)
                  ...(costs.runOwn(agent) ? { run: costs.runOwn(agent) } : {}),
                  // its runs of today, each with its cost (1.2.2)
                  ...costs.runsToday(agent),
                  // today's spend by kind and by what started the turn
                  // (1.1.0-rc7)
                  today_split: costParts.split(agent, 1),
                  today_causes: costParts.causes(agent, 1),
                },
              }
            : {}),
        }
      },
    },
    {
      method: "POST",
      path: "/v1/me/compact",
      access: ["session"],
      summary: "compact the calling session after its current turn (tier 0e)",
      handler: ({ caller }) => {
        costs.wantCompact(me(caller))
        return { compact: "after this turn" }
      },
    },
    // jobs and runs (tier 0f)
    {
      method: "GET",
      path: "/v1/jobs",
      access: ["admin", "session"],
      summary:
        "every job (an agent sees each job's name, description, max_runs " +
        "and running; one job whole: GET /v1/jobs/{name})",
      handler: ({ caller }) => ({
        jobs: caller?.kind === "admin" ? jobs.list() : jobs.listForAgents(),
      }),
    },
    /*
     * 1.6.7 (the owner, 2026-12-23: "we should be able to see all
     * information about our jobs."): an agent reads any job of the server
     * whole, as it may run it. One that reads its own has seen what the
     * owner changed of it (owner-edits.ts).
     */
    {
      method: "GET",
      path: "/v1/jobs/:name",
      access: ["admin", "session"],
      summary:
        "one job whole: every setting, the prompt, its next and last run, " +
        "who set it (created_by) and who changed it last (changed_by, " +
        "updated_at)",
      handler: ({ caller, params }) => {
        const agent = caller?.kind === "admin" ? undefined : me(caller)
        const name = jobs.nameFor(String(params.name), agent)
        const row = jobs.row(name)
        if (!row) throw new AutocodeError("no_job", `no job ${name}`, 404)
        if (agent && row.created_by === agent) ownerEdits.seen(agent, name)
        return { job: jobs.view(row) }
      },
    },
    {
      method: "PUT",
      path: "/v1/jobs/:name",
      access: ["admin"],
      summary:
        "set a job, or replace one whole {host, model, prompt, trigger, " +
        "to, description, variant, agent, timeout, run_usd, " +
        "delete_session, max_runs: how many of its runs may work at the " +
        "same time, 1 to 50, default 1}; 409 effort_refused when the " +
        "model does not offer the variant",
      handler: async ({ params, body, req }) => {
        const name = String(params.name)
        const res = await setsJob(() => ({ name }), await body(), {
          whole: true,
          signal: req.signal,
        })
        return json(res.body, res.status)
      },
    },
    {
      method: "PATCH",
      path: "/v1/jobs/:name",
      access: ["admin"],
      summary:
        "change the given settings of a job, the others stay (those of " +
        "PUT; null or an empty text empties one); answers what changed",
      handler: async ({ params, body, req }) => {
        const name = String(params.name)
        const res = await setsJob(() => ({ name }), await body(), {
          whole: false,
          signal: req.signal,
        })
        return json(res.body, res.status)
      },
    },
    {
      method: "DELETE",
      path: "/v1/jobs/:name",
      access: ["admin"],
      summary: "delete a job (its runs' history stays)",
      handler: ({ params }) => jobs.remove(params.name, "owner"),
    },
    {
      method: "POST",
      path: "/v1/jobs/:name/run",
      access: ["admin", "session"],
      summary:
        "start a run now {text: added to the prompt}; refused (409 " +
        "job_busy) while as many of its runs work as the job allows",
      handler: async ({ caller, params, body }) => {
        const b = (await body()) ?? {}
        onlyFields(b, ["text"])
        const by = actor(caller)
        // an agent may name its own job by its short name: <agent>:<name>
        // when no job has the name itself (agents suite, 2026-11-09)
        const name = jobs.nameFor(
          String(params.name),
          by === "owner" ? undefined : by,
        )
        return json(
          {
            run: jobs.start(
              name,
              by === "owner" ? "owner" : "agent",
              by,
              b.text,
            ),
          },
          201,
        )
      },
    },
    // 1.8.0: batches of runs
    {
      method: "POST",
      path: "/v1/jobs/:name/batch",
      access: ["admin", "session"],
      // 1000 texts of 4000 characters, of up to 4 bytes each
      maxBody: 18_000_000,
      summary:
        "start a batch: a run of the job for each of the texts, the next " +
        "one as soon as a place is free {texts, at_once, usd: a ceiling for " +
        "all of them, tell: notices before the end (first 4, every 10, " +
        "every 25%, failed)}",
      handler: async ({ caller, params, body }) => {
        const by = actor(caller)
        const name = jobs.nameFor(
          String(params.name),
          by === "owner" ? undefined : by,
        )
        const how = by === "owner" ? "owner" : "agent"
        return json(batches.start(name, how, by, await body()), 201)
      },
    },
    {
      method: "GET",
      path: "/v1/batches",
      access: ["admin", "session"],
      summary: "batches, newest first (?job=); an agent's: its own",
      handler: ({ caller, url }) => ({
        batches: batches.list(
          actor(caller),
          // (an agent's own job by its short name, as for a run)
          url.searchParams.get("job") &&
            jobs.nameFor(
              String(url.searchParams.get("job")),
              actor(caller) === "owner" ? undefined : actor(caller),
            ),
        ),
      }),
    },
    {
      method: "GET",
      path: "/v1/batches/:id",
      access: ["admin", "session"],
      summary: "one batch, with a line for each run",
      handler: ({ caller, params }) => ({
        batch: batches.show(params.id, actor(caller)),
      }),
    },
    {
      method: "GET",
      path: "/v1/batches/:id/runs/:n",
      access: ["admin", "session"],
      summary: "one run of a batch: its text and its result, whole",
      handler: ({ caller, params }) => ({
        run: batches.one(params.id, params.n, actor(caller)),
      }),
    },
    {
      method: "PATCH",
      path: "/v1/batches/:id",
      access: ["admin", "session"],
      summary:
        "change a batch that works {at_once, usd, tell; go_on: one that " +
        "holds after failed runs goes on}",
      handler: async ({ caller, params, body }) => ({
        batch: batches.change(params.id, actor(caller), await body()),
      }),
    },
    {
      method: "POST",
      path: "/v1/batches/:id/cancel",
      access: ["admin", "session"],
      summary:
        "cancel a batch {text: why; an agent has to say; running: also the " +
        "runs that work}: what has not started never does",
      handler: async ({ caller, params, body }) => ({
        batch: batches.cancel(params.id, actor(caller), await body()),
      }),
    },
    {
      method: "GET",
      path: "/v1/runs",
      access: ["admin"],
      summary: "runs, newest first (?job=)",
      handler: ({ url }) => ({ runs: jobs.runs(url.searchParams.get("job")) }),
    },
    {
      method: "GET",
      path: "/v1/runs/:id",
      access: ["admin"],
      summary:
        "one run, with the prompt its session was sent (null for a run " +
        "from before 1.4.0)",
      handler: ({ params }) => ({ run: jobs.run(String(params.id)) }),
    },
    {
      method: "POST",
      path: "/v1/runs/:id/cancel",
      access: ["admin", "session"],
      summary:
        "cancel a run that starts or works {text: why; an agent has to " +
        "say}: it is over at once (state cancelled, no failure), and its " +
        "session is interrupted; the owner any run, an agent one that it " +
        "started or whose job it set (403 forbidden: another's; 409 " +
        "run_over); session_agent: another agent has the session now, " +
        "which goes on",
      handler: async ({ caller, params, body }) =>
        jobs.cancel(String(params.id), actor(caller), await body()),
    },
    {
      method: "DELETE",
      path: "/v1/runs/:id/session",
      access: ["admin"],
      summary: "delete a failed run's kept session",
      handler: ({ params }) => jobs.deleteSession(String(params.id)),
    },
    /*
     * The owner, 2026-11-09 (rc2): an agent sets a job of its own, named
     * <agent>:<name>, its run_usd required; agent.job_mode: ask (an approval of
     * the owner with the whole definition), allow (set at once), deny.
     */
    {
      method: "GET",
      path: "/v1/me/jobs",
      access: ["session"],
      summary: "the jobs that the calling agent set, each whole",
      handler: ({ caller }) => ({ jobs: jobs.of(me(caller)) }),
    },
    {
      method: "POST",
      path: "/v1/me/jobs",
      access: ["session"],
      summary:
        "set a job of the calling agent's own (name, and the owner's job " +
        "fields; run_usd required; host: its own by default), or change " +
        "the given fields of one, the others stay: 201 set, 200 changed " +
        "(`changed` says what), or 202 asked (agent.job_mode ask: the " +
        "owner approves first); 409 job_changed when it would undo an " +
        "edit of the owner's that the agent has not seen",
      handler: async ({ caller, body, req }) => {
        const id = me(caller)
        const b = (await body()) as any
        if (!b || typeof b !== "object")
          throw new AutocodeError("bad_request", "the body must be an object")
        const { name: given, ...fields } = b
        const who = () => {
          const agent = me(caller)
          // the default (ask) is the setting's own; a stored value that is
          // none of its values asks the owner too
          const mode = String(
            resolveSettings(settings.layers(), agent).values["agent.job_mode"],
          )
          if (mode === "deny")
            throw new AutocodeError(
              "forbidden",
              "you cannot set jobs: agent.job_mode is deny (the owner's " +
                "setting)",
              403,
            )
          if (typeof given !== "string" || !given)
            throw new AutocodeError("bad_request", "a job needs a name")
          // by either name; the ID is the one it has now
          const own = given.startsWith(`${id}:`)
            ? given.slice(id.length + 1)
            : given
          return { agent, name: `${agent}:${own}`, ask: mode !== "allow" }
        }
        const res = await setsJob(who, fields, {
          whole: false,
          session: caller!.session!,
          signal: req.signal,
        })
        return json(res.body, res.status)
      },
    },
    {
      method: "DELETE",
      path: "/v1/me/jobs/:name",
      access: ["session"],
      summary: "delete a job the calling agent set (<agent>:<name>)",
      handler: ({ caller, params }) => {
        const agent = me(caller)
        const given = String(params.name)
        const name = given.startsWith(`${agent}:`) ? given : `${agent}:${given}`
        const row = jobs.row(name)
        if (!row || row.created_by !== agent)
          throw new AutocodeError("no_job", `no job ${name} of yours`, 404)
        // what it had proposed for it goes too (1.6.7): approved later it
        // would bring the job back
        asks.withdrawJob(agent, name)
        return jobs.remove(name, agent)
      },
    },
    {
      method: "POST",
      path: "/v1/me/finish",
      access: ["session"],
      summary: "a run ends with its result {result, failed}",
      handler: async ({ caller, body }) =>
        jobs.finish(me(caller), await body()),
    },
    {
      method: "DELETE",
      path: "/v1/me",
      access: ["session"],
      summary: "unregister the calling session",
      handler: ({ caller }) => agents.unregisterSession(caller!.session!),
    },
    {
      method: "GET",
      path: "/v1/settings",
      access: ["admin", "consumer"],
      summary:
        "settings: defaults, pattern rules and agents' values; " +
        "?agent= for one agent's resolved values",
      handler: ({ url }) => {
        const agent = url.searchParams.get("agent")
        return agent ? settings.resolved(agent) : settings.view()
      },
    },
    {
      method: "GET",
      path: "/v1/fallbacks",
      access: ["admin", "consumer"],
      summary:
        "the model fallback's table: which model takes a model's place, " +
        "each model's state, and its agents",
      handler: () => ({ fallbacks: fallbacks.list() }),
    },
    {
      method: "POST",
      path: "/v1/fallbacks",
      access: ["admin"],
      summary:
        "set a row of the model fallback's table (model, substitute, " +
        "shift, effort; or always: the effort every agent gets there), " +
        "remove it (remove), or mark its model down or up (down); the " +
        "answer has a warning for a substitute on a provider without " +
        "Autocode's tools, on every machine or on those that it names",
      handler: async ({ body }) => {
        const done = fallbacks.change(await body())
        return { fallbacks: fallbacks.list(), ...done }
      },
    },
    {
      method: "GET",
      path: "/v1/windows",
      access: ["admin", "consumer"],
      summary:
        "the models' windows as they were learned from what the models " +
        "refused: each model's window, the cap it puts on agent.compact_at, " +
        "how it was learned, a refusal that is only remembered, the " +
        "largest context the model took, and its agents",
      handler: () => ({ windows: windows.list() }),
    },
    {
      method: "POST",
      path: "/v1/windows",
      access: ["admin"],
      summary:
        "forget what is kept of a model's window (model, clear): the " +
        "learned window and the largest context the model took; " +
        "`forgotten` says what went",
      handler: async ({ body }) => {
        const forgotten = windows.change(await body())
        return { windows: windows.list(), forgotten }
      },
    },
    {
      method: "PATCH",
      path: "/v1/settings",
      access: ["admin"],
      summary: "change settings",
      handler: async ({ body }) => {
        const before = settings.layers()
        const change = settings.patch(await body())
        history.record("settings.changed", { data: change })
        // the active agents for whom something changed are told (1.2.3,
        // 1.3.0); the others inside their next turn
        settingsNotices.changed(before)
        return settings.view()
      },
    },
    {
      method: "GET",
      path: "/v1/history",
      access: ["admin", "consumer"],
      summary:
        "history, newest first (agent, match: an agent pattern, kind or a " +
        "prefix like wake.*, since, until, before: an entry ID, limit)",
      handler: ({ url, caller }) => {
        const q = url.searchParams
        return {
          history: history.list(
            {
              agent: q.get("agent") ?? undefined,
              match: q.get("match") ?? undefined,
              kind: q.get("kind") ?? undefined,
              since: q.get("since") ?? undefined,
              until: q.get("until") ?? undefined,
              before: q.get("before") ?? undefined,
              limit: q.get("limit") ?? undefined,
            },
            // a failed turn's text is the owner's to read (1.6.0)
            caller?.kind === "admin",
          ),
        }
      },
    },
    // Tier 0g: every agent's spend and context, and one agent's days.
    {
      method: "GET",
      path: "/v1/costs",
      access: ["admin", "consumer"],
      summary:
        "every agent's spend (today, total), daily cap and what is left, " +
        "context and its share of the compaction threshold, its last 7 " +
        "days (oldest first), unregistered ones with spend too; ?match= an " +
        "agent pattern; ?days= the total over the last days; the totals; " +
        "each row and the totals with `split`: the period's spend by kind " +
        "(cache writes, cache reads, input, output), the Subagents' part, " +
        "the reload and the turns (1.1.0-rc7)",
      handler: ({ url }) => {
        const match = url.searchParams.get("match")?.trim() || null
        const pattern = match ? parsePattern(match) : null
        // ?days=X: Total and the totals over the last X days (the owner)
        const days = daysParam(url)
        // the runs' own IDs count for their bill_to's rows: no row of their
        // own (the owner, 2026-11-09)
        const runIds = new Set(
          (db.query("SELECT id FROM runs").all() as { id: string }[]).map(
            (r) => r.id,
          ),
        )
        const live = new Map(
          agents
            .list(null, "owner")
            .filter((x) => !runIds.has(x.id))
            .map((x) => [x.id, x] as const),
        )
        const ids = [...new Set([...live.keys(), ...costs.spenders()])]
          .filter((id) => !runIds.has(id))
          .filter((id) => !pattern || matchesPattern(pattern, id))
          .sort()
        // by kind (1.1.0-rc7), over the same period as the total
        const splitOf = costParts.splits(days)
        const rows = ids
          .map((id) => {
            const x = live.get(id)
            const view = costs.view(id)
            const job = id.startsWith("job:") ? id.slice(4) : null
            return {
              agent: id,
              registered: !!x,
              // a job's row: its runs that no agent started
              status: job ? "job" : x ? x.status : "unregistered",
              ...(job ? { job } : {}),
              ...(x?.machine ? { machine: x.machine } : {}),
              model: x?.model ?? null,
              answered_model: x?.answered_model ?? null,
              requested_model: x?.requested_model ?? null,
              ...view,
              ...(days === null
                ? {}
                : { total_usd: costs.totalOver(id, days) }),
              // the Costs tab's Last 7 Days (the owner, 2026-11-09)
              week: costs.week(id),
              split: splitOf(id),
            }
          })
          // in a period, a gone agent that spent nothing in it drops out
          .filter((r) => r.registered || days === null || r.total_usd > 0)
        const sum = (key: "today_usd" | "total_usd") =>
          Math.round(rows.reduce((n, r) => n + r[key], 0) * 1e6) / 1e6
        return {
          day: costs.day(),
          // the server's time, for the Costs tab's clock
          time: new Date(now()).toISOString(),
          timezone: tz(),
          days,
          agents: rows,
          totals: {
            agents: rows.length,
            today_usd: sum("today_usd"),
            total_usd: sum("total_usd"),
            split: addSplits(rows.map((r) => r.split)),
          },
        }
      },
    },
    {
      method: "GET",
      path: "/v1/costs/:agent",
      access: ["admin", "consumer"],
      summary:
        "one agent's spend and context, with its spend per day, newest first " +
        "(also after it unregistered; tier 0g); `split` and `causes` (the " +
        "spend by what started the turn), over ?days= or all time, and each " +
        "day's `split` (1.1.0-rc7)",
      handler: ({ params, url }) => {
        const id = String(params.agent)
        const days = daysParam(url)
        // a run's own ID has no costs of its own (they count for its bill_to)
        const isRun = !!db.query("SELECT 1 FROM runs WHERE id = ?").get(id)
        const registered =
          !isRun && agents.list(null, "owner").some((x) => x.id === id)
        if (isRun || (!registered && !costs.known(id)))
          throw new AutocodeError("not_registered", `no agent ${id}`, 404)
        return {
          agent: id,
          registered,
          day: costs.day(),
          timezone: tz(),
          cost: costs.view(id),
          days: (() => {
            const of = costParts.days(id)
            return costs.days(id).map((d) => ({ ...d, split: of(d.day) }))
          })(),
          period_days: days,
          split: costParts.split(id, days),
          causes: costParts.causes(id, days),
        }
      },
    },
    // The Graph tab (1.4.0): who wrote to whom in a period.
    {
      method: "GET",
      path: "/v1/graph",
      access: ["admin"],
      summary:
        "who wrote to whom: the ends of the messages (agents, the owner, " +
        "agents of linked servers, IDs not registered now; the registered " +
        "agents that wrote nothing too) with what each sent, received and " +
        "spent, and one link for two ends with the count each way; " +
        "?days= the last days by the server's days (none: all the " +
        "messages kept); Autocode's own notices are not counted",
      handler: ({ url }) => {
        const days = daysParam(url)
        return graphView(db, {
          days,
          timezone: tz(),
          day: (at) => costs.day(at),
          now: now(),
          // as the Costs tab's total: all time is kept past the trims
          spend: (agent) =>
            days === null ? costs.total(agent) : costs.totalOver(agent, days),
        })
      },
    },
    {
      method: "GET",
      path: "/v1/history/kinds",
      access: ["admin", "consumer"],
      summary: "the kinds of history entries there are, with counts",
      handler: () => ({ kinds: history.kinds() }),
    },
    // wakes
    {
      method: "GET",
      path: "/v1/me/wakes",
      access: ["session"],
      summary:
        "the calling agent's wakes, and those that wait for the owner's " +
        "approval (proposed: agent.wake_mode ask)",
      handler: ({ caller }) => {
        const agent = me(caller)
        return {
          wakes: wakes.list(agent),
          proposed: asks.proposedWakes(agent),
        }
      },
    },
    {
      method: "PUT",
      path: "/v1/me/wakes/:name",
      access: ["session"],
      summary:
        "set (or replace) one of the calling agent's wakes: 200 or 201 set, " +
        "or 202 asked (a periodic wake under agent.wake_mode ask: the owner " +
        "approves first)",
      /*
       * agent.wake_mode (1.1.0-rc5; asked for by a project): the periodic wakes
       * an agent sets for itself (every, cron, idle) may need
       * the owner's approval (ask) or be refused (deny). The terms are
       * checked first. Setting a wake again with the terms it has asks
       * nothing and is not refused, and leaves a change that waits where
       * it is. One-time wakes are free.
       */
      handler: async ({ caller, params, body }) => {
        const agent = me(caller)
        const def = wakes.check(agent, params.name, await body())
        // the default (allow) is the setting's own; a stored value that
        // is none of its values asks the owner
        const mode = String(
          resolveSettings(settings.layers(), agent).values["agent.wake_mode"],
        )
        // set again as it is: nothing new to decide, under ask and deny
        const same = wakes.sameTerms(agent, def)
        if (mode !== "allow" && periodic(def.trigger) && !same) {
          if (mode === "deny")
            throw new AutocodeError(
              "forbidden",
              "you cannot set periodic wakes (every, cron, idle): " +
                "agent.wake_mode is deny (the owner's setting); one-time " +
                "wakes (in, at, fire-only) stay free",
              403,
            )
          const approval = asks.proposeWake(
            agent,
            caller!.session!,
            !!wakes.row(agent, def.name),
            wakes.describe(agent, def),
            wakes.proposal(def) as { name: string; text: string },
          )
          return json(
            { state: "asked", name: def.name, approval: approval.id },
            202,
          )
        }
        const res = wakes.store(agent, def, agent, same)
        return json({ wake: res.wake }, res.status)
      },
    },
    {
      method: "DELETE",
      path: "/v1/me/wakes/:name",
      access: ["session"],
      summary: "cancel one of the calling agent's wakes",
      handler: ({ caller, params }) => {
        const agent = me(caller)
        return wakes.cancel(agent, params.name, agent)
      },
    },
    {
      method: "GET",
      path: "/v1/wakes",
      access: ["admin"],
      summary: "every agent's wakes",
      handler: () => ({ wakes: wakes.list() }),
    },
    {
      method: "GET",
      path: "/v1/agents/:id/wakes",
      access: ["admin"],
      summary: "an agent's wakes",
      handler: ({ params }) => ({ wakes: wakes.list(agentParam(params.id)) }),
    },
    {
      method: "PUT",
      path: "/v1/agents/:id/wakes/:name",
      access: ["admin"],
      summary: "set (or replace) an agent's wake",
      handler: async ({ params, body }) => {
        const res = wakes.set(
          agentParam(params.id),
          params.name,
          await body(),
          "owner",
        )
        return json({ wake: res.wake }, res.status)
      },
    },
    {
      method: "DELETE",
      path: "/v1/agents/:id/wakes/:name",
      access: ["admin"],
      summary: "cancel an agent's wake",
      handler: ({ params }) =>
        wakes.cancel(agentParam(params.id), params.name, "owner"),
    },
    {
      method: "POST",
      path: "/v1/agents/:id/wakes/:name/fire",
      access: ["session", "admin"],
      summary: "fire an agent's wake now (it skips its check)",
      handler: async ({ caller, params, body }) => {
        const by = actor(caller)
        const input = await body().catch(() => ({}))
        return wakes.fire(
          checkId(params.id, "agent ID"),
          params.name,
          by,
          input?.text,
          delivery.enqueueWake,
        )
      },
    },
    // messages
    {
      method: "POST",
      path: "/v1/messages",
      access: ["session", "admin"],
      summary: "send a message to an agent, a pattern, a list or the owner",
      handler: async ({ caller, body }) =>
        json(await messages.sendAny(actor(caller), await body()), 201),
    },
    // links between servers (1.2.0)
    {
      method: "GET",
      path: "/v1/links",
      access: ["admin"],
      summary:
        "the links to other servers: each one's server, URL, state " +
        "(unused, ok, failing), last contact, last error, next try and " +
        "the messages that wait for it",
      handler: () => ({ links: links.list() }),
    },
    {
      method: "POST",
      path: "/v1/links",
      access: ["admin"],
      summary:
        "add a link to another server, or replace it ({server, url, " +
        "token}: the token both servers share, acl_...)",
      handler: async ({ body }) => json({ link: links.add(await body()) }, 201),
    },
    {
      method: "DELETE",
      path: "/v1/links/:server",
      access: ["admin"],
      summary:
        "remove a link; the messages that wait for that server are dropped",
      handler: ({ params }) => links.remove(params.server!),
    },
    {
      method: "POST",
      path: "/v1/links/messages",
      access: "public",
      summary:
        "a linked server hands over a message of one of its agents " +
        "({from_server, to_server, message}); the link's token, not one " +
        "of this server's own",
      handler: async ({ req, body }) => {
        const server = links.authorize(req.headers.get("authorization"))
        // heard from, whatever becomes of the message
        links.received(server)
        const taken = messages.receive(server, await body())
        return json(taken.body, taken.status)
      },
    },
    // the agent's list, read and wait (the owner, 2026-11-09)
    {
      method: "GET",
      path: "/v1/me/messages",
      access: ["session"],
      summary:
        "the calling agent's messages that wait, without text (?from=, " +
        "?reply_to=); marks nothing; coming: what Autocode has put into " +
        "its running turn and OpenCode has not delivered yet",
      handler: ({ caller, url }) => {
        const q = url.searchParams
        const agent = me(caller)
        return {
          messages: messages.list(agent, {
            from: q.get("from") ?? undefined,
            reply_to: q.get("reply_to") ?? undefined,
          }),
          ...comingOf(agent),
        }
      },
    },
    {
      method: "POST",
      path: "/v1/me/messages/read",
      access: ["session"],
      summary:
        "read the calling agent's waiting messages now, whole ({id, from, " +
        "reply_to}; wait: seconds to wait for one, up to " +
        "agent.max_tool_wait; more: another call goes on with this wait, " +
        "so messages that are not urgent stay kept as it ends); they are " +
        "read and never injected; a wait " +
        "with nothing to take ends at once while something is on its way " +
        "into the running turn (coming)",
      handler: async ({ caller, body, req }) => {
        const agent = me(caller)
        const b = (await body()) ?? {}
        if (typeof b !== "object" || Array.isArray(b))
          throw new AutocodeError("bad_request", "the body must be an object")
        onlyFields(b, ["id", "from", "reply_to", "wait", "more"])
        if (b.more !== undefined && typeof b.more !== "boolean")
          throw new AutocodeError("bad_request", "more is true or false")
        for (const key of ["id", "from", "reply_to"] as const)
          if (b[key] !== undefined && typeof b[key] !== "string")
            throw new AutocodeError("bad_request", `${key} must be a string`)
        const filter = { id: b.id, from: b.from, reply_to: b.reply_to }
        if (b.wait === undefined)
          return { ...messages.take(agent, filter), ...comingOf(agent) }
        const wait = Number(b.wait)
        if (typeof b.wait !== "number" || !Number.isFinite(wait) || wait < 0)
          throw new AutocodeError("bad_request", "wait must be seconds")
        const values = resolveSettings(settings.layers(), agent).values
        const most = parseDuration(String(values["agent.max_tool_wait"])) / 1000
        return await messages.wait(
          agent,
          filter,
          Math.min(wait, most),
          req.signal,
          b.more === true,
        )
      },
    },
    {
      method: "POST",
      path: "/v1/messages/:id/close",
      access: ["admin"],
      summary:
        "take back a message that the owner sent, while it waits, or stop " +
        "waiting for its answer {text: why}",
      handler: async ({ params, body }) => {
        const b = (await body()) ?? {}
        onlyFields(b, ["text"])
        if (b.text !== undefined && typeof b.text !== "string")
          throw new AutocodeError("bad_request", "text must be a string")
        const id = String(params.id)
        const back = messages.takeBack("owner", id, b.text?.trim() ?? "")
        if (!back)
          throw new AutocodeError(
            "no_message",
            `no message ${id} of yours`,
            404,
          )
        return back
      },
    },
    {
      method: "GET",
      path: "/v1/messages",
      access: ["admin"],
      summary:
        "every message, newest first (?agent=, ?limit=; ?from= and ?to= " +
        "patterns of the sender and the recipient; ?processed=0 without " +
        "the processed ones)",
      handler: ({ url }) => ({
        messages: messages.all({
          agent: url.searchParams.get("agent") ?? undefined,
          limit: Number(url.searchParams.get("limit")) || undefined,
          from: url.searchParams.get("from") ?? undefined,
          to: url.searchParams.get("to") ?? undefined,
          processed: url.searchParams.get("processed") !== "0",
        }),
      }),
    },
    {
      method: "GET",
      path: "/v1/messages/:id",
      access: ["admin"],
      summary: "any message, whole (the owner's read; its state stays)",
      handler: ({ params }) => ({
        message: messages.ownerRead(String(params.id)),
      }),
    },
    // the owner: inbox, pause, stop all
    {
      method: "GET",
      path: "/v1/inbox",
      access: ["admin"],
      summary:
        "the owner's open inbox items (?all=1 for closed ones too; ?match= " +
        "an agent pattern: the item's agent, or the agent an ask was sent to)",
      handler: ({ url }) => {
        const all = url.searchParams.get("all") === "1"
        const matches = inboxMatch(url)
        // messages, alerts and asks in one list, oldest first
        const items: any[] = [
          ...inbox.list(all),
          ...(all ? asks.all() : asks.open()),
        ].filter(matches)
        return {
          items: items.sort((x, y) =>
            x.created_at < y.created_at
              ? -1
              : x.created_at > y.created_at
                ? 1
                : 0,
          ),
          // what waits for the owner, whatever the list's filter
          open: waitingForOwner(),
        }
      },
    },
    {
      method: "GET",
      path: "/v1/inbox/count",
      access: ["admin"],
      summary:
        "how much waits for the owner (the Inbox tab's highlight): open " +
        "messages that are not reports, alerts, and asks routed to the owner",
      handler: () => ({ open: waitingForOwner() }),
    },
    // questions, permissions and approvals (tier 0d)
    {
      method: "POST",
      path: "/v1/asks/:id/answer",
      access: ["admin", "session"],
      summary:
        "answer a question {text | answers}, a permission {decision: " +
        "once|always|reject, text} or an approval {decision: " +
        "approve|reject, option, text}; the owner, or the agent it was " +
        "sent to (once or reject only); the first answer wins",
      handler: async ({ caller, params, body }) => ({
        ask: asks.answer(String(params.id), actor(caller), await body()),
      }),
    },
    {
      method: "POST",
      path: "/v1/asks/:id/close",
      access: ["admin"],
      summary:
        "close an open ask the owner will not answer (one OpenCode lost); " +
        "its agent stops waiting",
      handler: ({ params }) => ({ ask: asks.closeByOwner(String(params.id)) }),
    },
    {
      method: "POST",
      path: "/v1/asks/:id/escalate",
      access: ["session"],
      summary:
        "the agent an ask was sent to cannot answer it {text: why}: a note " +
        "on the owner's item",
      handler: async ({ caller, params, body }) => ({
        ask: asks.escalate(String(params.id), me(caller), await body()),
      }),
    },
    {
      method: "POST",
      path: "/v1/me/approvals",
      access: ["session"],
      summary:
        "ask for an approval {text, options, expires}; routed by " +
        "agent.approval_mode",
      handler: async ({ caller, body }) =>
        json(
          {
            approval: asks.approval(me(caller), caller!.session!, await body()),
          },
          201,
        ),
    },
    {
      method: "GET",
      path: "/v1/me/approvals/:id",
      access: ["session"],
      summary:
        "an approval of the caller (?wait=seconds waits until it closes, " +
        "up to agent.max_tool_wait)",
      handler: async ({ caller, params, url, req }) => {
        const agent = me(caller)
        const id = String(params.id)
        const wait = Number(url.searchParams.get("wait") ?? 0)
        if (!Number.isFinite(wait) || wait < 0)
          throw new AutocodeError("bad_request", "wait must be seconds")
        if (!wait) return { approval: asks.ownApproval(agent, id) }
        const values = resolveSettings(settings.layers(), agent).values
        const most = parseDuration(String(values["agent.max_tool_wait"])) / 1000
        const seconds = Math.min(wait, most, 240)
        return {
          approval: await asks.waitApproval(
            agent,
            id,
            seconds * 1000,
            req.signal,
          ),
        }
      },
    },
    /*
     * The owner, 2026-11-22: "i want autocode agents to be able to close
     * messages/questions/etc in inbox when they become irrelevant (eg when i
     * answered in prompt or things changed/etc)".
     */
    {
      method: "POST",
      path: "/v1/me/inbox/close",
      access: ["session"],
      summary:
        "the calling agent closes an open item of its own in the owner's " +
        "Inbox that no longer matters {id, text: why}: a message or report " +
        "it sent (the message's ID or the item's), or an approval it asked " +
        "for (it stops waiting; closed is not approved); or takes back a " +
        "message of its own to an agent, while it waits, or stops waiting " +
        "for its answer; text is required and goes to the history",
      handler: async ({ caller, body }) => {
        const agent = me(caller)
        const b = await body()
        if (!b || typeof b !== "object" || Array.isArray(b))
          throw new AutocodeError("bad_request", "the body must be an object")
        onlyFields(b, ["id", "text"])
        if (typeof b.id !== "string" || !b.id.trim() || b.id.length > 255)
          throw new AutocodeError(
            "bad_request",
            "close needs the id of a message you sent, or of an approval " +
              "you asked for",
          )
        // the reason, on one line: what the owner reads in History
        const why =
          typeof b.text === "string"
            ? b.text.split(/\s+/).filter(Boolean).join(" ")
            : ""
        if (!why)
          throw new AutocodeError(
            "bad_request",
            "close needs text: why the item no longer matters, in a line",
          )
        if (why.length > 500)
          throw new AutocodeError(
            "bad_request",
            "text (why) is at most 500 characters",
          )
        const id = b.id.trim()
        // one of its own to an agent: taken back, or no answer to it is
        // waited for any more (1.7.0)
        const back = messages.takeBack(agent, id, why)
        if (back) return back
        return {
          item: id.startsWith("ask_")
            ? asks.closeOwn(agent, id, why)
            : inbox.closeOwn(agent, id, why),
        }
      },
    },
    {
      method: "POST",
      path: "/v1/inbox/:id/answer",
      access: ["admin"],
      summary:
        "answer a message to the owner (the reply goes to the agent), or an " +
        "ask the inbox lists (as POST /v1/asks/{id}/answer)",
      handler: async ({ params, body }) => {
        const id = String(params.id)
        return {
          item: id.startsWith("ask_")
            ? asks.answer(id, "owner", await body())
            : inbox.answer(id, await body()),
        }
      },
    },
    /*
     * The owner, 2026-11-17: "on inbox i want close all button": the open
     * messages and alerts (of the agents that match); asks stay open, as an
     * agent's turn waits for their answer.
     */
    {
      method: "POST",
      path: "/v1/inbox/close-all",
      access: ["admin"],
      summary:
        "close every open message and alert (?match= an agent pattern; " +
        "{ids}: only those, the items a page shows); asks stay open; " +
        "returns how many closed",
      handler: async ({ url, body }) => {
        const matches = inboxMatch(url)
        // the owner, 2026-11-17: "close only ... visible (considering filter
        // if any)": the Inbox tab sends the IDs it shows
        const input = await body()
        // a list or a text sent by mistake must not mean "all" (the review
        // before 1.0.0)
        if (input === null || typeof input !== "object" || Array.isArray(input))
          throw new AutocodeError(
            "bad_request",
            "the body is an object: {} for all, or {ids: [...]}",
          )
        const ids = input.ids
        if (
          ids !== undefined &&
          (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))
        )
          throw new AutocodeError("bad_request", "ids must be a list of IDs")
        const only = ids ? new Set<string>(ids) : null
        let closed = 0
        for (const item of inbox.list(false).filter(matches)) {
          if (only && !only.has(item.id)) continue
          inbox.close(item.id)
          closed++
        }
        return { closed }
      },
    },
    {
      method: "POST",
      path: "/v1/inbox/:id/close",
      access: ["admin"],
      summary: "close an inbox item (an ask too: POST /v1/asks/{id}/close)",
      handler: ({ params }) => {
        const id = String(params.id)
        return {
          item: id.startsWith("ask_") ? asks.closeByOwner(id) : inbox.close(id),
        }
      },
    },
    {
      method: "POST",
      path: "/v1/agents/:id/pause",
      access: ["admin"],
      summary: "pause an agent's injections",
      handler: ({ params }) => ({ agent: agents.pause(String(params.id)) }),
    },
    {
      method: "POST",
      path: "/v1/agents/:id/resume",
      access: ["admin"],
      summary: "resume an agent's injections",
      handler: ({ params }) => ({ agent: agents.resume(String(params.id)) }),
    },
    {
      method: "POST",
      path: "/v1/agents/:id/retry",
      access: ["admin"],
      summary:
        "retry an agent in the error state now (its last turn failed), also " +
        "after a failure that is not retried or after the retries ran out",
      handler: ({ params }) => {
        const id = String(params.id)
        retries.request(id, "owner")
        // a move to a substitute that could not be made is asked again
        fallbacks.again(id)
        return { agent: agents.get(id) }
      },
    },
    {
      method: "GET",
      path: "/v1/agents/:id/models",
      access: ["admin"],
      summary:
        "the models that OpenCode has on an agent's machine, each with its " +
        "efforts, and its status and price where OpenCode says them, " +
        "the agent's session's own model and effort, and the providers " +
        "without Autocode's tools there (toolless); asked of the plugin " +
        "there (409 models_unknown, 409 host_offline, 504 no_answer after " +
        "10 s)",
      handler: async ({ params, req }) => {
        const id = agents.get(String(params.id)).id
        return await ownerListsModels(
          { db, hosts, now, closing: () => closing },
          id,
          req.signal,
        )
      },
    },
    {
      method: "POST",
      path: "/v1/agents/:id/model",
      access: ["admin"],
      summary:
        "set an agent's model and effort {model: provider/model, effort: " +
        'its variant, "" for none}, at least one; answers once the plugin ' +
        "of the agent's machine has set it in OpenCode (409 model_refused " +
        "with the reason, 409 host_offline, 504 no_answer after 15 s)",
      handler: async ({ params, body, req }) => {
        const id = agents.get(String(params.id)).id
        await ownerSetsModel(
          {
            db,
            hosts,
            now,
            closing: () => closing,
          },
          id,
          await body(),
          req.signal,
        )
        return { agent: agents.get(id) }
      },
    },
    {
      method: "POST",
      path: "/v1/agents/:id/account",
      access: ["admin"],
      summary:
        "count what the agent's session spent before it registered, from " +
        "OpenCode's records (once per session; for an agent that registered " +
        "before 1.1.0-rc3)",
      handler: ({ params }) => {
        const agent = agents.get(String(params.id))
        const row = db
          .query(
            `SELECT a.session_id, a.registered_at, s.host_id FROM agents a
             JOIN sessions s ON s.id = a.session_id WHERE a.id = ?`,
          )
          .get(agent.id) as {
          session_id: string
          registered_at: number
          host_id: string
        } | null
        if (!row)
          throw new AutocodeError("not_registered", `no agent ${agent.id}`, 404)
        if (costs.billTo(agent.id) !== null)
          throw new AutocodeError(
            "is_run",
            `${agent.id} is a job's run: its session has no earlier steps`,
            409,
          )
        if (costs.accounted(row.session_id))
          throw new AutocodeError(
            "accounted",
            `${agent.id}'s session is accounted for already, or is being ` +
              "accounted for now: a session's earlier steps count once",
            409,
          )
        // its steps since it was first registered were counted as they ran
        hosts.enqueue(row.host_id, "account", {
          session: row.session_id,
          before: Math.min(
            firstRegistered(row.session_id) ?? row.registered_at,
            row.registered_at,
          ),
        })
        costs.accountingStarted(row.session_id)
        return { agent: agents.get(agent.id), asked: true }
      },
    },
    {
      method: "POST",
      path: "/v1/stop-all",
      access: ["admin"],
      summary: "pause every agent and interrupt every running turn",
      handler: () => {
        const out = agents.stopAll()
        // the last turns of ended runs are no agents' turns (1.6.6)
        jobs.stopLastTurns()
        batches.stopAll()
        return out
      },
    },
    {
      method: "POST",
      path: "/v1/resume-all",
      access: ["admin"],
      summary: "resume the agents stop-all paused",
      handler: () => {
        batches.resumeAll()
        return agents.resumeAll()
      },
    },
    // locks and semaphores (tier 0c)
    {
      method: "GET",
      path: "/v1/locks",
      access: ["admin", "session"],
      summary: "every lock (?match= a pattern): capacity, holders, queue",
      handler: ({ url }) => ({
        locks: locks.list(url.searchParams.get("match")),
      }),
    },
    {
      method: "POST",
      path: "/v1/locks/:name/acquire",
      access: ["admin", "session"],
      summary:
        "acquire a lock {ttl, max, mode: try|queue}; the first acquire " +
        "creates it with max (default 1)",
      handler: async ({ caller, params, body }) => {
        const b = (await body()) ?? {}
        onlyFields(b, ["agent", "ttl", "max", "mode"])
        return locks.acquire(lockAgent(caller, b), String(params.name), {
          ttl: b.ttl,
          max: b.max ?? undefined,
          mode: b.mode ?? "queue",
        })
      },
    },
    {
      method: "POST",
      path: "/v1/locks/:name/renew",
      access: ["admin", "session"],
      summary: "renew a hold {ttl: default the one it was taken with}",
      handler: async ({ caller, params, body }) => {
        const b = (await body()) ?? {}
        return locks.renew(lockAgent(caller, b), String(params.name), b.ttl)
      },
    },
    {
      method: "POST",
      path: "/v1/locks/:name/release",
      access: ["admin", "session"],
      summary:
        "release a hold or leave the queue (the owner: {agent}; the agent is " +
        "told)",
      handler: async ({ caller, params, body }) => {
        const b = (await body()) ?? {}
        return locks.release(
          lockAgent(caller, b),
          String(params.name),
          caller?.kind === "admin" ? "owner" : "self",
        )
      },
    },
  ]
  routes.push({
    method: "GET",
    path: "/openapi.json",
    access: "public",
    summary: "this API's description",
    handler: () => openapi(routes, VERSION),
  })

  const api = router(
    routes,
    (req) => {
      const caller = authenticate(db, req.headers.get("authorization"))
      if (caller?.kind === "session" && caller.session) {
        agents.touch(caller.session)
        touchToken(db, req.headers.get("authorization"), now())
      }
      return caller
    },
    log,
  )
  const web = webHandler(options.web, VERSION)
  const handle = async (req: Request) => web?.(req) ?? api(req)

  /*
   * Listening: "localhost" is 127.0.0.1; "tailscale" is the machine's Tailscale
   * address, which may appear only after the start (a server started at boot
   * before Tailscale is up): it is looked for again until it is there.
   */
  const addresses = parseListen(
    options.listen?.length
      ? options.listen.join(",")
      : String(settings.value("server.listen")),
  )
  const findTailscale = options.tailscale ?? tailscaleAddress
  const servers: ReturnType<typeof Bun.serve>[] = []
  const urls: string[] = []
  const bound = new Set<string>()
  const bind = (host: string, port: number) => {
    if (port !== 0 && bound.has(`${host}:${port}`)) return
    const server = Bun.serve({
      hostname: host,
      port,
      idleTimeout: 255,
      fetch: handle,
    })
    bound.add(`${host}:${port}`)
    servers.push(server)
    urls.push(`http://${server.hostname}:${server.port}`)
    return urls.at(-1)
  }
  const waiting: number[] = []
  for (const { host, port } of addresses) {
    if (host !== "tailscale")
      bind(host === "localhost" ? "127.0.0.1" : host, port)
    else {
      const address = findTailscale()
      if (address) bind(address, port)
      else waiting.push(port)
    }
  }
  if (waiting.length)
    log(
      "no Tailscale address yet: the server listens on it " +
        `(port ${waiting.join(", ")}) once it appears`,
    )
  const rebind = waiting.length
    ? setInterval(() => {
        const address = findTailscale()
        if (!address) return
        for (const port of waiting.splice(0)) {
          try {
            const url = bind(address, port)
            if (url) log(`listening on ${url}`)
          } catch (err) {
            waiting.push(port)
            log(
              `cannot listen on ${address}:${port} ` +
                `yet: ${(err as Error).message}`,
            )
          }
        }
        if (!waiting.length) clearInterval(rebind)
      }, options.rebindEveryMs ?? 5000)
    : undefined

  const maintenance = () => {
    hosts.sweep()
    hosts.prune()
    pruneTokens(db, now())
    const days = Number(settings.value("server.history_days")) || 30
    history.trim(days)
    messages.trim(days)
    delivery.trim(days)
    inbox.trim(days)
    // reports left open close by themselves (1.1.0)
    try {
      inbox.closeReports(
        parseDuration(String(settings.value("server.report_close_after"))),
      )
    } catch (err) {
      log(`reports: ${(err as Error).message}`)
    }
    asks.trim(days)
    costs.trim(days)
    costParts.trim(days)
    wakeStats.trim(days)
    turnWork.trim(days)
    unpriced.trim(costs.day(now() - Math.max(days, 31) * 86_400_000))
    trimAliases(db, now() - days * 86_400_000)
    batches.trim(days)
    jobs.trim(days)
    // agents past agent.expire_after since their last turn (tier 0e)
    for (const agent of costs.expired())
      try {
        agents.unregister(agent, "expired")
        history.record("agent.expired", { agent })
      } catch {}
    // hosts offline for server.host_expire_after that nothing needs (1.0.1)
    try {
      hosts.expire(
        parseDuration(String(settings.value("server.host_expire_after"))),
      )
    } catch (err) {
      log(`hosts: ${(err as Error).message}`)
    }
  }
  maintenance()
  const timer =
    options.maintenanceEvery === 0
      ? undefined
      : setInterval(maintenance, options.maintenanceEvery ?? 5000)
  const tick = () => {
    try {
      locks.tick()
      asks.tick()
      asks.checkAnswers(answerAck, answerAlert)
      costs.tick()
      jobs.tick()
      batches.tick()
      links.tick()
      answers.tick()
    } catch (err) {
      log(`locks, asks, caps and links: ${(err as Error).message}`)
    }
    try {
      delivery.tick()
    } catch (err) {
      log(`scheduler: ${(err as Error).message}`)
    }
  }
  const ticker =
    options.tickEvery === 0
      ? undefined
      : setInterval(tick, options.tickEvery ?? 1000)

  return {
    id,
    url: urls[0]!,
    urls,
    port: servers[0]?.port ?? 0,
    firstStartTokens,
    db,
    maintenance,
    tick: () => {
      locks.tick()
      asks.tick()
      asks.checkAnswers(answerAck, answerAlert)
      costs.tick()
      jobs.tick()
      batches.tick()
      links.tick()
      answers.tick()
      delivery.tick()
    },
    linksIdle: () => links.idle(),
    enqueue: (host, type, payload) => hosts.enqueue(host, type, payload),
    instruction: (instructionId) => hosts.instruction(instructionId),
    checkpoint: async () => {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    },
    stop: async () => {
      closing = true
      if (timer) clearInterval(timer)
      if (ticker) clearInterval(ticker)
      if (rebind) clearInterval(rebind)
      hosts.close()
      messages.close()
      asks.close()
      links.close()
      await Promise.all(servers.map((s) => s.stop(true)))
      db.close()
    },
  }
}
