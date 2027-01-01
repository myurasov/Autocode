/*
 * The injection queue and the scheduler (spec, Wakes: Delivery and Debounce;
 * Messages: Delivery): what waits for each agent, merged by wake name; checks
 * run by the plugin before a wake is injected; a prompt that starts a turn at
 * most once per agent.min_interval, while the session is idle, its host online
 * and the agent not paused; each injection one prompt with the [autocode]
 * header, in
 * which what agents wrote is quoted, each wake says what kind it is and when it
 * runs next, and the last line says the server's time, the agent's context and
 * today's spend (1.1.0), and how to get help (1.1.0-rc5: no footer line after
 * it). Notices (lock grants and expiries: messages from autocode) say what they
 * are in the header and are Autocode's own text, not quoted (tier 0c). Messages
 * come whole, in their order, up to 32,000 characters a prompt (Phase 1). Past
 * agent.compact_at an agent is told first, then compacted after that turn (tier
 * 0g), also when idle with nothing waiting (the owner, 2026-11-09). Messages
 * and notices for an agent whose own turn runs go into it at once, with
 * OpenCode's steer delivery (the owner, 2026-11-09), and so do wakes since
 * 1.9.0 (the owner, 2026-12-31: "wake should run when it is scheduled at"),
 * whose checks run when they fall due, whatever the agent does; retries and
 * resumes wait for the turn's end. A carried copy is read; a lost
 * injection's wait again.
 */

import type { Database } from "bun:sqlite"
import {
  formatDuration,
  formatTrigger,
  localTime,
  parseDuration,
  resolveSettings,
  type Trigger,
  triggerEnd,
} from "@autocode/shared"
import { promptCause } from "./causes.ts"
import {
  added,
  joined,
  kept as keptOutputs,
  type Outputs,
  outputLines,
  outputsOf,
  shares,
} from "./check-outputs.ts"
import {
  type CompactAgain,
  type CompactDue,
  type CostView,
  RESUME,
  type RunNote,
} from "./costs.ts"
import type { History } from "./history.ts"
import { type Hosts, refusedAsOld } from "./hosts.ts"
import type { Loader } from "./loader.ts"
import type { Inbox, Messages } from "./messages.ts"
import { quote } from "./quote.ts"
import type { Retries, RetryNote } from "./retries.ts"
import { RUN_FAILED, stopHour } from "./run-time.ts"
import type { SettingsStore } from "./settings-store.ts"
import type { WakeStats } from "./wake-stats.ts"
import type { WakeItem, Wakes } from "./wakes.ts"

// The header of the notice before a compaction (Costs.compactNotice).
const COMPACT_NEXT = "compaction next"
// How often it is noted that a check's machine is still away.
const AWAY_MS = 30_000
// How long a sent check may go unanswered beyond its own limit.
const CHECK_GRACE_MS = 120_000
// How long an injected prompt may go without starting a turn.
export const NO_TURN_MS = 120_000
// How long a resume prompt that did not arrive waits before it goes again
// (1.6.13): it may fail again.
const RESUME_AGAIN_MS = 55_000
// What a resume prompt that was not typed is kept with (1.4.3).
const NOT_TYPED = "not typed: its session worked already"
// A prompt that a pause took back before the plugin had it; one that
// OpenCode cancelled before it was in the turn.
const TAKEN_BACK = "cancelled"
const OPENCODE_CANCELLED = "OpenCode cancelled it"
// How long nothing goes into a turn after that.
const CANCELLED_MS = 60_000
// How much message text one prompt carries (Phase 1): one message's limit,
// so a single message always fits.
const MESSAGES_PER_PROMPT = 32_000
// And how much of what checks said (1.9.0).
const OUTPUTS_PER_PROMPT = 32_000
// Checks that begin this close together began together.
const TOGETHER_MS = 2000
// How long a wake that is ready for a running turn waits for the checks that
// began with it, to come in one prompt.
const TURN_WAIT_MS = 5000
const DAY = 86_400_000
// a run's note on its way, by its header (1.6.13, 1.6.14)
const RUN_NOTES = /^(cost so far|time left)/
// and how long after a prompt before it a last call goes at the soonest
const LAST_CALL_MS = 60_000

// OpenCode's prompt IDs start with msg_; ours grow with time, and a repeat of
// one is harmless.
export function promptId(now: number): string {
  const time = Math.max(0, Math.floor(now)).toString(16).padStart(12, "0")
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 12)
  return `msg_${time}${random}`
}

/*
 * How every injection ends: the last words of its status line. No footer
 * line of its own since 1.1.0-rc5 (the owner, 2026-11-22: "remove "--
 * Autocode." and fold '"autocode_me action=help" for more info.' in the
 * status message. I think "[autocode]" in the beginning makes it pretty
 * obvious this message is from autocode.").
 */
export const HELP_POINTER = '"autocode_me action=help" for more info.'

/*
 * `run` (1.6.13; the owner, 2026-12-26: a job "receives its cost as 0.00"):
 * what a job's run spent, and its cap. Its steps count for its payer: its
 * own day has none of them. And when it is stopped (1.6.14).
 */
interface RunLine {
  usd: number
  run_usd: number | null
  ends_at: string | null
  tools?: "none" | "again"
}

/*
 * The last line of a prompt (1.1.0; the owner, 2026-11-20: agents called
 * autocode_me status in most hourly turns to learn these, each call a step
 * that re-reads the whole context): the server's time in its zone, the
 * agent's context against agent.compact_at once a step has reported one, and
 * today's spend against the daily cap, in status's own words; then how to
 * get help.
 */
export function statusLine(
  now: number,
  tz: string,
  cost?: CostView,
  run?: RunLine | null,
): string {
  const n = (x: number) => x.toLocaleString("en-US")
  const usd = (x: number) => `$${x.toFixed(2)}`
  const parts = [`Server time ${localTime(now, tz)}.`]
  if (!cost) return `${parts[0]} ${HELP_POINTER}`
  if (cost.context !== null) {
    const share =
      cost.compact_at === null
        ? " (agent.compact_at off)"
        : cost.context_share === null
          ? ""
          : `, ${cost.context_share}% of agent.compact_at ` +
            `(${n(cost.compact_at)})`
    parts.push(`Context: ${n(cost.context)} tokens${share}.`)
  }
  parts.push(
    run
      ? `This run: ${usd(run.usd)} so far` +
          (run.run_usd === null
            ? " (no cap)"
            : ` of its ${usd(run.run_usd)} cap`) +
          (run.ends_at
            ? `; it is stopped at ${stopHour(Date.parse(run.ends_at), now, tz)}.`
            : ".")
      : `Cost today: ${usd(cost.today_usd)}` +
          (cost.daily_usd === "off"
            ? " (no daily cap)."
            : ` of your daily cap of ${usd(Number(cost.daily_usd))}.`),
  )
  // (1.8.3: a run without Autocode's tools has no help to call. The model
  // fallback may have moved it there, or away: it was told another end)
  if (run?.tools === "again")
    parts.push(
      "You have Autocode's tools now: end the run with autocode_me " +
        "action=finish.",
    )
  parts.push(
    run?.tools === "none"
      ? "What you say last is your result. If you could not do the work, " +
          `put a line into it that begins with "${RUN_FAILED}" and says why: ` +
          "without that line the run counts as a success."
      : HELP_POINTER,
  )
  return parts.join(" ")
}

// Whether something of a queue's item can be delivered now: a wake's row may
// have a check to run, something to say, or both (1.9.0).
const isReady = (i: any): boolean => i.kind !== "wake" || i.ready_at !== null

// A wake that says that its agent did nothing for so long: not for a turn
// that runs. One that somebody fired is like any other.
const forIdle = (i: any): boolean =>
  !i.fired_by && !!i.trigger && JSON.parse(i.trigger).kind === "idle"

const who = (id: string) =>
  id === "owner" ? "the owner" : id === "autocode" ? "Autocode" : `agent ${id}`

export class Delivery {
  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly hosts: Hosts,
    private readonly settings: SettingsStore,
    private readonly wakes: Wakes,
    private readonly messages: () => Messages,
    private readonly inbox: Inbox,
    private readonly now: () => number,
    private readonly retries: Retries,
    private readonly loader?: Loader,
  ) {}

  /*
   * What changed of an agent's settings while it was not active, sent as a
   * notice for the prompt that is being written; the notice's ID (1.3.0;
   * set by the server).
   */
  settingsDue?: (agent: string) => string[]

  /*
   * Tier 0e: compaction before an injection, and the resume prompt of a
   * cut turn (set by the server once its Costs exist).
   */
  // 1.5.0: the model fallback (set by the server): what is due for an
  // agent in the error state, and the plugin's answers.
  fallbacks?: {
    due(row: any): boolean
    payload(row: any): Record<string, unknown>
    sent(agent: string, instruction: string): void
    settle(): void
    tick(): void
  }

  // 1.5.2: the effort's way back (set by the server): the question to
  // the plugin between turns, and its answers.
  effortBack?: {
    out(row: any): boolean
    settle(): void
    tick(): void
  }

  costs?: {
    compactDue(agent: string): CompactDue | null
    compacted(
      agent: string,
      due: CompactDue,
      instruction: string,
      forced?: boolean,
    ): void
    // compactions that are out, and one that could not be done
    compactsOut(): { id: string; instruction: string }[]
    compactFailed(agent: string, error: string): void
    // 1.6.13: a run that ended its turn for a compaction (costs.ts)
    runsUncompacted(after: number): string[]
    runsLeft(): string[]
    runGoesOn(agent: string): void
    runTold(agent: string): boolean
    runUntold(agent: string): void
    runNotTold(agent: string): void
    runRecovers(agent: string): void
    runWord(agent: string): string | null
    runSaid(agent: string): void
    runUnsaid(agent: string): void
    // what a run spent, told as it goes (1.6.13)
    runsToTell(): string[]
    // and how long it has (1.6.14)
    runNote(agent: string): RunNote | null
    runNoted(agent: string, note: RunNote): unknown
    runUnnoted(agent: string, told: unknown): void
    // 1.6.4: the plugin's answer to one (how OpenCode took it in)
    compactTaken(agent: string, result: unknown): void
    compactNotice(
      due: CompactDue,
      agent: string,
    ): { header: string; text: string }
    compactNoticed(
      agent: string,
      due: CompactDue,
      steer?: boolean,
      again?: number,
    ): void
    // 1.6.4: a turn that goes on past the threshold after its notice
    compactAgain(agent: string): CompactAgain | null
    compactRepeat(
      again: CompactAgain,
      agent: string,
    ): { header: string; text: string }
    injected(agent: string): void
    // the agent's spend and context, for a prompt's status line (1.1.0);
    // a working run's own (1.6.13)
    view(agent: string): CostView
    runWorking(agent: string): RunLine | null
    cutFresh(agent: string): boolean
    resumeNote(
      agent: string,
    ): { header: string; text: string; behind?: boolean } | null
    resumed(agent: string): void
    // that prompt did not arrive: it is due again (1.6.13)
    resumeAgain(agent: string, commands: boolean, wait: number): void
    // the resume prompt was not typed: its session worked already (1.4.3)
    resumeNotTyped(agent: string): void
    // past its daily cap (whoever pays), or a run past its own (1.9.0)
    overCap(agent: string): boolean
  }

  // What each wake costs (1.1.0): a check's skips are counted.
  stats?: WakeStats

  private values(agent: string) {
    return resolveSettings(this.settings.layers(), agent).values
  }

  /*
   * Queues a wake for an agent: one row for each name. A run that falls due
   * while one waits takes its place in line, with its own text; what is
   * ready of the wake stays ready beside the check that the new run brings
   * (1.9.0), and a check that works is the new run's too. A fire skips a
   * check that has not begun. What a prompt carried that did not arrive
   * (`back`) comes before what the wake has to say since. A wake that was
   * set again with another check or text while its old check works gets a
   * second row, which waits for that one (the review before 1.9.0: the old
   * check's "no" ended the new run too).
   */
  enqueueWake = (agent: string, item: WakeItem) => {
    const now = this.now()
    const [oldest, behind] = this.db
      .query(
        `SELECT * FROM queue
         WHERE agent_id = ? AND kind = 'wake' AND wake = ?
         ORDER BY id`,
      )
      .all(agent, item.wake) as any[]
    const check = item.back || item.fired_by ? null : (item.check ?? null)
    const again =
      !!oldest?.check_instruction &&
      !!check &&
      (check !== oldest.check_cmd || item.text !== oldest.text)
    const first =
      again || (behind && !item.back && !item.fired_by) ? behind : oldest
    if (!first) {
      this.db
        .query(
          `INSERT INTO queue (agent_id, kind, wake, text, check_cmd,
             check_timeout_ms, fired_by, extra, trigger, created_at,
             ready_at, check_outputs)
           VALUES (?, 'wake', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          agent,
          item.wake,
          item.text,
          check,
          check ? (item.check_timeout_ms ?? null) : null,
          item.fired_by ?? null,
          item.extra ?? null,
          item.trigger ?? null,
          now,
          check ? null : (item.ready_at ?? now),
          item.outputs ? keptOutputs(item.outputs) : null,
        )
      return
    }
    const works = first.check_instruction !== null
    // (its check works: this run is the same one)
    const same = works && !!check
    const keeps = item.back || same
    const [cmd, limit] =
      item.back || works
        ? [first.check_cmd, first.check_timeout_ms]
        : [check, check ? (item.check_timeout_ms ?? null) : null]
    this.db
      .query(
        `UPDATE queue SET text = ?, trigger = ?, check_cmd = ?,
           check_timeout_ms = ?, fired_by = ?, extra = ?, ready_at = ?,
           check_outputs = ? WHERE id = ?`,
      )
      .run(
        keeps ? first.text : item.text,
        keeps ? first.trigger : (item.trigger ?? first.trigger ?? null),
        cmd,
        limit,
        (item.back ? first.fired_by : item.fired_by) ??
          item.fired_by ??
          first.fired_by ??
          null,
        (item.back ? first.extra : item.extra) ??
          item.extra ??
          first.extra ??
          null,
        check ? first.ready_at : (first.ready_at ?? item.ready_at ?? now),
        item.outputs
          ? keptOutputs(joined(item.outputs, outputsOf(first.check_outputs)))
          : first.check_outputs,
        first.id,
      )
    this.history.record("wake.merged", {
      agent,
      data: { name: first.wake, into: item.wake },
    })
  }

  // Messages are never merged: each copy waits for its own announcement.
  enqueueMessage = (agent: string, message: string) => {
    this.db
      .query(
        `INSERT INTO queue (agent_id, kind, message_id, created_at, later)
         VALUES (?1, 'message', ?2, ?3,
           COALESCE((SELECT buffered FROM messages WHERE id = ?2), 0))`,
      )
      .run(agent, message, this.now())
  }

  /*
   * Whether all that waits for an agent are messages that are not urgent,
   * and it is not their time (1.7.0): agent.buffer_every after the oldest
   * was sent.
   */
  private held(agent: string): boolean {
    const row = this.db
      .query(
        "SELECT COUNT(*) AS n, SUM(later) AS later FROM queue " +
          "WHERE agent_id = ?",
      )
      .get(agent) as { n: number; later: number | null }
    return !!row.n && row.later === row.n && this.early(agent)
  }

  // Whether it is not yet the time of its kept messages. A job's run at rest
  // would end, or wait for them: it gets them at once.
  private early(agent: string): boolean {
    if (
      this.db
        .query("SELECT 1 FROM runs WHERE id = ? AND state = 'running'")
        .get(agent)
    )
      return false
    const kept = this.messages().kept(agent)
    return !!kept && this.now() < kept.until
  }

  tick() {
    this.wakes.tick(this.enqueueWake)
    this.settle()
    // 1.6.13: a run that ended its turn for a compaction that does not come
    for (const run of this.costs?.runsLeft() ?? []) this.costs!.runGoesOn(run)
    // 1.5.0: an agent that is away from its home model goes back
    this.fallbacks?.tick()
    // 1.5.2: an effort that an agent lost is set back
    this.effortBack?.tick()
    this.watchdog()
    // agents with something waiting, and those whose retry is due
    const agents = [
      ...new Set([
        ...(
          this.db
            .query("SELECT DISTINCT agent_id FROM queue ORDER BY agent_id")
            .all() as { agent_id: string }[]
        )
          .map((r) => r.agent_id)
          .filter((id) => !this.held(id)),
        ...this.retries.due(),
        // a cut turn to resume, a compaction asked for (tier 0e) or told
        // of (tier 0g)
        ...(
          this.db
            .query(
              "SELECT id FROM agents WHERE cut_at IS NOT NULL " +
                "OR compact_wanted = 1 OR compact_notified > 0 ORDER BY id",
            )
            .all() as { id: string }[]
        ).map((r) => r.id),
        ...this.idlePastCompactAt(),
        ...this.busyPastCompactAt(),
        ...this.busyToldAgain(),
        ...this.runsToTell(),
        ...this.unfinishedOffline(),
      ]),
    ].map((agent_id) => ({ agent_id }))
    for (const { agent_id } of agents)
      try {
        this.deliver(agent_id)
      } catch (err) {
        this.history.record("scheduler.error", {
          agent: agent_id,
          data: { error: (err as Error).message },
        })
      }
  }

  /*
   * Agents on an offline host with something unfinished that nothing above
   * names (spec, Power Cycle): a turn that was running when the host went,
   * a prompt handed over that the host has not finished, or a run of a job
   * that waits for a command of its own or ended its turn for a compaction
   * (1.6.13). deliver() has such a host of this machine loaded again; a cut
   * turn, and a command that is gone, are found at its hello, and the prompt
   * waits for its next poll.
   */
  private unfinishedOffline(): string[] {
    const busy = this.db
      .query(
        `SELECT a.id FROM agents a JOIN sessions s ON s.id = a.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE s.busy = 1 AND h.online = 0 AND s.deleted_at IS NULL`,
      )
      .all() as { id: string }[]
    const handed = this.db
      .query(
        `SELECT DISTINCT i.agent_id AS id FROM injections i
         JOIN agents a ON a.id = i.agent_id AND a.session_id = i.session_id
         JOIN hosts h ON h.id = i.host_id
         WHERE i.settled_at IS NULL AND h.online = 0`,
      )
      .all() as { id: string }[]
    const waiting = this.db
      .query(
        `SELECT r.id FROM runs r JOIN sessions s ON s.id = r.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE r.state = 'running' AND h.online = 0
           AND (r.waits > 0 OR r.compact_state = 2)
           AND s.deleted_at IS NULL`,
      )
      .all() as { id: string }[]
    return [...busy, ...handed, ...waiting].map((r) => r.id)
  }

  /*
   * Another instance of a host said hello: its OpenCode started again, and
   * the checks the old one was running went with it. They are sent again:
   * the time the host was away does not count against a check's limit, and
   * its wake's run is not lost (spec, Power Cycle).
   */
  hostBack(host: string) {
    const out = this.db
      .query(
        `SELECT q.id, q.check_instruction FROM queue q
         JOIN agents a ON a.id = q.agent_id
         JOIN sessions s ON s.id = a.session_id
         WHERE s.host_id = ? AND q.check_instruction IS NOT NULL`,
      )
      .all(host) as { id: number; check_instruction: string }[]
    for (const q of out) {
      const state = this.hosts.instruction(q.check_instruction)
      if (state?.acked) continue
      this.hosts.drop(q.check_instruction)
      this.db
        .query(
          "UPDATE queue SET check_instruction = NULL, check_sent_at = NULL " +
            "WHERE id = ?",
        )
        .run(q.id)
    }
  }

  /*
   * Idle agents past agent.compact_at with nothing waiting for them (the owner,
   * 2026-11-09: a session driven only from the TUI still compacts on time):
   * online, not paused or in error, no compaction running or told of.
   */
  private idlePastCompactAt(): string[] {
    if (!this.costs) return []
    const rows = this.db
      .query(
        `SELECT a.id FROM agents a JOIN sessions s ON s.id = a.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE a.context_tokens IS NOT NULL AND a.compacting = 0
           AND a.compact_notified = 0 AND a.paused = '' AND a.error IS NULL
           AND s.busy = 0 AND s.deleted_at IS NULL AND h.online = 1
         ORDER BY a.id`,
      )
      .all() as { id: string }[]
    return rows
      .map((r) => r.id)
      .filter((id) => {
        const due = this.costs!.compactDue(id)
        return !!due && !due.notified
      })
  }

  /*
   * Agents whose own turn runs with a context past agent.compact_at, not yet
   * told (the owner, 2026-11-09: the notice comes into that turn).
   */
  private busyPastCompactAt(): string[] {
    if (!this.costs) return []
    const rows = this.db
      .query(
        `SELECT a.id FROM agents a JOIN sessions s ON s.id = a.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE a.context_tokens IS NOT NULL AND a.compacting = 0
           AND a.compact_notified = 0 AND a.paused = '' AND a.error IS NULL
           AND s.busy = 1 AND s.inject_pending_at IS NULL
           AND s.deleted_at IS NULL AND h.online = 1
         ORDER BY a.id`,
      )
      .all() as { id: string }[]
    return rows
      .map((r) => r.id)
      .filter((id) => {
        const due = this.costs!.compactDue(id)
        return !!due && !due.notified
      })
  }

  /*
   * 1.6.4 (the owner, 2026-12-22: "repeat 3 times, forcefully compact
   * after"): agents whose own turn goes on past agent.compact_at after the
   * notice, and are due for the notice again or for the compaction by
   * force.
   */
  private busyToldAgain(): string[] {
    if (!this.costs) return []
    const rows = this.db
      .query(
        `SELECT a.id FROM agents a JOIN sessions s ON s.id = a.session_id
         JOIN hosts h ON h.id = s.host_id
         WHERE a.context_tokens IS NOT NULL AND a.compacting = 0
           AND a.compact_notified > 0 AND a.compact_steps > 0
           AND a.paused = '' AND a.error IS NULL
           AND s.busy = 1 AND s.inject_pending_at IS NULL
           AND s.deleted_at IS NULL AND h.online = 1
         ORDER BY a.id`,
      )
      .all() as { id: string }[]
    return rows.map((r) => r.id).filter((id) => !!this.costs!.compactAgain(id))
  }

  // Puts an injection's wakes and messages back in line.
  private requeue(inj: any) {
    if (!this.db.query("SELECT 1 FROM agents WHERE id = ?").get(inj.agent_id))
      return
    const items = JSON.parse(inj.items ?? "[]") as any[]
    for (const it of items)
      if (it.kind === "wake")
        this.enqueueWake(inj.agent_id, { ...it, back: true })
      else if (it.kind === "message" && this.messages().requeue(it.id))
        this.enqueueMessage(inj.agent_id, it.id)
  }

  /*
   * OpenCode put a prompt into the turn that ran, or cancelled it before it
   * could (1.9.0; through 1.8.4 what a cancelled one carried was lost): it
   * goes back in line then, for after this turn.
   */
  inputDelivered(session: string, prompt: string) {
    this.db
      .query(
        "UPDATE injections SET delivered_at = ? WHERE id = ? " +
          "AND session_id = ?",
      )
      .run(this.now(), prompt, session)
  }
  inputCancelled(session: string, prompt: string) {
    const inj = this.db
      .query(
        "SELECT * FROM injections WHERE id = ? AND session_id = ? " +
          "AND error IS NULL AND delivered_at IS NULL",
      )
      .get(prompt, session) as any
    if (inj && this.reasonsOf(inj).steer) this.close(inj, OPENCODE_CANCELLED)
  }

  /*
   * Whether a prompt with a wake went into the session's turn and is not
   * known to have reached it (1.9.0): once the turn has ended, it starts one
   * of its own. In the database: a server that started again knows it too.
   * (Not the one that started this turn.)
   */
  wakeOnItsWay(session: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM injections i JOIN sessions s ON s.id = i.session_id " +
          "WHERE i.session_id = ? AND i.error IS NULL " +
          "AND i.delivered_at IS NULL " +
          "AND i.created_at >= COALESCE(s.turn_started_at, 0) " +
          "AND i.id IS NOT s.turn_cause " +
          "AND i.reasons LIKE '%\"steer\":true%' " +
          "AND json_array_length(i.reasons, '$.wakes') > 0",
      )
      .get(session)
  }

  // Whether the plugin has not answered a prompt for the session yet. (Its
  // answer itself: the injection is settled only at the next tick.)
  promptOpen(session: string): boolean {
    const open = this.db
      .query(
        "SELECT instruction_id AS id FROM injections WHERE session_id = ? " +
          "AND settled_at IS NULL AND reasons NOT LIKE '%\"steer\":true%'",
      )
      .all(session) as { id: string }[]
    return open.some(({ id }) => this.hosts.instruction(id)?.acked === false)
  }

  /*
   * Whether a prompt that is to start a turn is on its way to the session
   * (1.9.0): its machine has not fetched it (the watchdog frees the session
   * after two minutes all the same), or typed it just now.
   */
  promptOnItsWay(session: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM injections i JOIN sessions s ON s.id = i.session_id " +
          "WHERE i.session_id = ? AND i.error IS NULL " +
          "AND (i.settled_at IS NULL OR i.settled_at > ?) " +
          "AND i.created_at >= COALESCE(s.turn_started_at, 0) " +
          "AND i.id IS NOT s.turn_cause " +
          "AND i.reasons NOT LIKE '%\"steer\":true%'",
      )
      .get(session, this.now() - NO_TURN_MS)
  }

  // Whether an injection was a retry prompt.
  private reasonsOf(inj: any): Record<string, unknown> {
    try {
      return JSON.parse(inj.reasons ?? "{}") ?? {}
    } catch {
      return {}
    }
  }

  // Whether an agent had one notice of its compaction so far, and asked for
  // none itself.
  private firstNotice(agent: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM agents WHERE id = ? AND compact_notified = 1 " +
          "AND compact_wanted = 0",
      )
      .get(agent)
  }

  /*
   * A run's turn ended before the plugin fetched what was to tell it
   * (1.6.13): the first notice of its compaction, so it was told of nothing
   * (not after an earlier notice that it had); the prompt that says how it
   * goes on; a note about its cost, which is no reason for a turn. They are
   * taken back, and come again when they are due.
   */
  dropUnread(agent: string) {
    if (!this.costs) return
    const first = this.costs.runTold(agent) && this.firstNotice(agent)
    for (const inj of this.db
      .query(
        "SELECT * FROM injections WHERE agent_id = ? AND settled_at IS NULL",
      )
      .all(agent) as any[]) {
      const what = this.reasonsOf(inj)
      const notice = first && what.compact_notice
      if (!notice && !what.run_word && what.run_cost === undefined) continue
      if (this.takeBack(inj) && notice) this.costs.runUntold(agent)
    }
  }

  // What a prompt was to tell a run of a job, and did not (1.6.13).
  private unsaid(inj: any) {
    const what = this.reasonsOf(inj)
    if (what.run_word) this.costs?.runUnsaid(inj.agent_id)
    if (what.run_cost !== undefined)
      this.costs?.runUnnoted(inj.agent_id, what.run_cost)
  }

  // Takes back a prompt that the plugin has not fetched yet: what it carried
  // goes back in line.
  private takeBack(inj: any): boolean {
    if (!this.hosts.cancel(inj.instruction_id)) return false
    this.db
      .query("UPDATE injections SET settled_at = ?, error = ? WHERE id = ?")
      .run(this.now(), TAKEN_BACK, inj.id)
    if (this.reasonsOf(inj).steer) this.messages().undelivered(inj.id)
    else
      this.db
        .query(
          "UPDATE sessions SET busy = 0, inject_pending_at = NULL " +
            "WHERE id = ?",
        )
        .run(inj.session_id)
    this.requeue(inj)
    this.resumeAgain(inj, 0)
    this.unsaid(inj)
    if (this.isRetry(inj)) this.retries.unsent(inj.agent_id, false)
    return true
  }

  // An injection that did not arrive was a resume prompt: it comes again
  // (1.6.13), in the session that it was for.
  private resumeAgain(inj: any, wait: number) {
    const what = this.reasonsOf(inj).resume
    const same = this.db
      .query(
        "SELECT s.turn_started_at AS turn FROM agents a JOIN sessions s " +
          "ON s.id = a.session_id WHERE a.id = ? AND a.session_id = ?",
      )
      .get(inj.agent_id, inj.session_id) as { turn: number | null } | null
    if (!what || !same) return
    // a turn that started since went on with the one that was cut; of
    // commands that are gone it knows nothing
    if (what === "turn" && (same.turn ?? 0) > inj.created_at) return
    this.costs?.resumeAgain(inj.agent_id, what === "commands", wait)
  }

  private isRetry(inj: any): boolean {
    return Boolean(this.reasonsOf(inj).retry)
  }

  private close(inj: any, error: string | null) {
    this.db
      .query("UPDATE injections SET settled_at = ?, error = ? WHERE id = ?")
      .run(this.now(), error, inj.id)
    if (!error) return
    // 1.6.5: a steer that failed is not on its way into the turn
    this.messages().undelivered(inj.id)
    if (this.isRetry(inj)) this.retries.unsent(inj.agent_id, true)
    // a compaction notice that did not arrive: told again, not compacted
    if (this.reasonsOf(inj).compact_notice && this.firstNotice(inj.agent_id))
      this.costs?.runNotTold(inj.agent_id)
    if (this.reasonsOf(inj).compact_notice)
      this.db
        .query(
          "UPDATE agents SET compact_notified = 0, compact_steps = 0 " +
            "WHERE id = ?",
        )
        .run(inj.agent_id)
    // a steer went into a running turn: the session's state is that turn's
    if (!this.reasonsOf(inj).steer)
      this.db
        .query(
          "UPDATE sessions SET busy = 0, inject_pending_at = NULL " +
            "WHERE id = ? AND inject_pending_at IS NOT NULL",
        )
        .run(inj.session_id)
    this.requeue(inj)
    this.resumeAgain(inj, RESUME_AGAIN_MS)
    this.unsaid(inj)
    this.history.record("injection.failed", {
      agent: inj.agent_id,
      session: inj.session_id,
      data: { id: inj.id, error },
    })
  }

  /*
   * A resume prompt that the plugin did not type (1.4.3): its session ran
   * a turn already when the prompt came, so the cut turn went on by itself
   * (OpenCode's background service does that) and the server had not
   * heard it start. Nothing failed: that turn counts as started,
   * what the prompt carried waits again, and History says it.
   */
  private notTyped(inj: any) {
    this.db
      .query("UPDATE injections SET settled_at = ?, error = ? WHERE id = ?")
      .run(this.now(), NOT_TYPED, inj.id)
    // heard starting while the prompt was on its way, that turn counted
    // as this prompt's, and so as a turn of each wake in it: it is
    // nobody's, as when its start was not heard
    const counted =
      this.db
        .query(
          "UPDATE sessions SET turn_cause = NULL, turn_kind = 'other' " +
            "WHERE id = ? AND turn_cause = ?",
        )
        .run(inj.session_id, inj.id).changes > 0
    if (counted) this.stats?.turnNot(inj.id)
    // and what that turn started meanwhile (a Subagent, a command): its
    // steps and its notice's turn are nobody's either
    this.db
      .query(
        "UPDATE turn_work SET cause = NULL, kind = 'other' " +
          "WHERE session_id = ? AND cause = ?",
      )
      .run(inj.session_id, inj.id)
    this.hosts.working(inj.session_id)
    this.requeue(inj)
    this.unsaid(inj)
    this.costs?.resumeNotTyped(inj.agent_id)
  }

  /*
   * Injections the plugin answered; a failed one, or one the plugin never
   * fetched within a day (or whose agent moved on), puts its items back.
   */
  private settle() {
    // 1.5.0: the model fallback's questions to the plugin, answered
    this.fallbacks?.settle()
    // 1.5.2: the question of an effort's way back, answered
    this.effortBack?.settle()
    // 1.4.0: the look at a model that lost the session's effort, answered
    for (const r of this.db
      .query(
        "SELECT id, model_instruction FROM agents " +
          "WHERE model_instruction IS NOT NULL",
      )
      .all() as { id: string; model_instruction: string }[]) {
      const state = this.hosts.instruction(r.model_instruction)
      if (!state) this.retries.modelAnswered(r.id, null, "lost")
      else if (state.acked)
        this.retries.modelAnswered(
          r.id,
          state.ok ? ((state.result as any) ?? null) : null,
          state.ok ? undefined : (state.error ?? "failed"),
        )
    }
    // Phase 2: a blocked reply's compaction the plugin could not do
    for (const r of this.db
      .query(
        "SELECT id, filter_instruction FROM agents " +
          "WHERE filter_instruction IS NOT NULL",
      )
      .all() as { id: string; filter_instruction: string }[]) {
      const state = this.hosts.instruction(r.filter_instruction)
      if (!state) this.retries.compactAnswered(r.id, "lost")
      else if (state.acked)
        this.retries.compactAnswered(
          r.id,
          state.ok ? null : (state.error ?? "failed"),
          // 1.6.4: the input it is in OpenCode
          state.ok ? (state.result as any)?.id : undefined,
        )
    }
    // a compaction OpenCode could not do, or whose instruction was lost
    for (const r of this.costs?.compactsOut() ?? []) {
      const state = this.hosts.instruction(r.instruction)
      if (!state) this.costs!.compactFailed(r.id, "its instruction was lost")
      else if (state.acked && !state.ok)
        this.costs!.compactFailed(r.id, state.error ?? "failed")
      else if (state.acked) this.costs!.compactTaken(r.id, state.result)
    }
    const open = this.db
      .query("SELECT * FROM injections WHERE settled_at IS NULL")
      .all() as any[]
    for (const inj of open) {
      const state = this.hosts.instruction(inj.instruction_id)
      if (state?.acked) {
        const said = state.ok ? (state.result as any) : null
        if (said?.injected === false && said.working === true)
          this.notTyped(inj)
        else this.close(inj, state.ok ? null : (state.error ?? "failed"))
        continue
      }
      const moved = !this.db
        .query("SELECT 1 FROM agents WHERE id = ? AND session_id = ?")
        .get(inj.agent_id, inj.session_id)
      if (!state || moved || this.now() - inj.created_at > DAY) {
        if (state) this.hosts.cancel(inj.instruction_id)
        this.close(inj, state ? (moved ? "moved" : "lost") : "lost")
      }
    }
  }

  // A prompt that started no turn within two minutes frees its session.
  private watchdog() {
    // 1.6.13: nor does a run wait longer for a compaction that never came
    for (const run of this.costs?.runsUncompacted(NO_TURN_MS) ?? [])
      this.costs!.compactFailed(run, "it started no turn")
    const stuck = this.db
      .query(
        `SELECT s.id, s.inject_pending_at AS since, a.id AS agent
         FROM sessions s
         LEFT JOIN agents a ON a.session_id = s.id
         WHERE s.inject_pending_at IS NOT NULL AND s.inject_pending_at < ?`,
      )
      .all(this.now() - NO_TURN_MS) as any[]
    for (const s of stuck) {
      this.db
        .query(
          "UPDATE sessions SET busy = 0, inject_pending_at = NULL WHERE id = ?",
        )
        .run(s.id)
      if (s.agent) this.retries.noTurn(s.agent)
      if (s.agent) this.costs?.runUnsaid(s.agent)
      this.lastUnread(s)
      this.history.record("injection.no_turn", {
        agent: s.agent ?? null,
        session: s.id,
      })
    }
  }

  /*
   * The prompt that started no turn was a run's last call (1.6.14): it goes
   * once more. Only that prompt (not a compaction that started none), once
   * the plugin has typed it, and only twice in all.
   */
  private lastUnread(s: { id: string; agent: string | null; since: number }) {
    const calls = this.db
      .query(
        "SELECT * FROM injections WHERE agent_id = ? AND session_id = ? " +
          "AND error IS NULL AND reasons LIKE '%\"run_cost\":%' " +
          "AND reasons NOT LIKE '%\"steer\":true%' " +
          "ORDER BY created_at DESC LIMIT 2",
      )
      .all(s.agent, s.id) as any[]
    const [last, before] = calls
    if (last?.settled_at && last.created_at === s.since && !before)
      this.unsaid(last)
  }

  /*
   * Takes back what the plugin has not fetched yet for an agent (a pause, or
   * stop-all): injections go back in line, checks are sent again later.
   */
  cancelPending(agent: string) {
    const open = this.db
      .query(
        "SELECT * FROM injections WHERE agent_id = ? AND settled_at IS NULL",
      )
      .all(agent) as any[]
    for (const inj of open) this.takeBack(inj)
    for (const q of this.db
      .query(
        "SELECT id, check_instruction FROM queue " +
          "WHERE agent_id = ? AND check_instruction IS NOT NULL",
      )
      .all(agent) as any[])
      if (this.hosts.cancel(q.check_instruction))
        this.db
          .query(
            "UPDATE queue SET check_instruction = NULL, check_sent_at = NULL " +
              "WHERE id = ?",
          )
          .run(q.id)
  }

  // (a fault there must not hold every agent's prompts)
  private runsToTell(): string[] {
    try {
      return this.costs?.runsToTell() ?? []
    } catch (err) {
      this.history.record("scheduler.error", {
        data: { error: (err as Error).message },
      })
      return []
    }
  }

  private deliver(agent: string) {
    const row = this.db
      .query(
        `SELECT a.id, a.paused, a.last_injection_at, a.last_wake_at,
                a.session_id, a.error,
                a.error_since, a.error_at, a.retries, a.retry_at,
                a.filter_step, a.filter_compacting, a.overflow,
                a.model_step, a.model_instruction,
                a.fallback_step, a.fallback_to, a.lost_instruction,
                a.compacting, s.busy, s.inject_pending_at, s.turn_started_at,
                s.deleted_at, s.directory, s.host_id, h.online,
                h.machine, h.directory AS host_directory, h.process_kind,
                h.opencode_version, h.instance,
                EXISTS (SELECT 1 FROM asks k WHERE k.agent_id = a.id
                        AND k.state = 'open' AND k.job_def IS NULL
                        AND k.wake_def IS NULL) AS asking
         FROM agents a JOIN sessions s ON s.id = a.session_id
         JOIN hosts h ON h.id = s.host_id WHERE a.id = ?`,
      )
      .get(agent) as any
    // an unloaded folder of this machine's background service is loaded
    // again; not one whose OpenCode was refused as too old (it is not lost)
    if (
      row &&
      !row.online &&
      !row.deleted_at &&
      !row.paused &&
      !refusedAsOld(row)
    )
      this.loader?.load({
        id: row.host_id,
        machine: row.machine,
        directory: row.host_directory,
        process_kind: row.process_kind,
      })
    if (!row || row.deleted_at) return
    const values = this.values(agent)
    const now = this.now()
    const minInterval = parseDuration(String(values["agent.min_interval"]))
    const timeout = parseDuration(String(values["agent.check_timeout"]))
    // 1.9.0: a wake's check runs when the wake falls due, whatever its agent
    // does; a pause and a machine that is away hold what has not begun
    const away = !!row.paused || !row.online
    this.checks(row, values, timeout, !away)
    if (away) return
    if (row.busy) {
      this.steer(row, minInterval)
      return
    }
    /*
     * 1.5.0: the plugin is asked to set the session's model (the move to
     * a substitute, or the way home): nothing starts a turn until it has
     * answered, so that no turn begins on one model and goes on with
     * another (the review before 1.5.0: the way home and a waiting prompt
     * went out in one tick).
     */
    if (row.fallback_step === 2 || row.fallback_step === 4) return
    // 1.5.2: nor while it is asked to set an effort back
    if (this.effortBack?.out(row)) return
    // a cut turn found a moment ago: OpenCode may be resuming it itself
    if (this.costs?.cutFresh(agent)) return
    // an open question, permission or approval holds everything (tier 0d),
    // but a run's last call: its time runs out all the same (1.6.14)
    if (row.asking) {
      this.lastCall(row, () => [])
      return
    }
    // A context past agent.compact_at (or a compaction asked for) is compacted
    // first: a turn of its own; what waits goes after it (tier 0e). Past
    // agent.compact_at the agent is told first, in a prompt of its own (tier
    // 0g): the compaction goes when that turn ends. not in the error state:
    // there only retries go (the final review)
    const due = row.error ? null : this.costs?.compactDue(agent)
    if (due && !due.notified) {
      // with nothing waiting (the owner's own turns passed it), the notice
      // is like a wake: at most one per agent.min_interval
      const waits =
        (this.waiting(agent).some(isReady) && !this.held(agent)) ||
        !!this.db
          .query("SELECT 1 FROM agents WHERE id = ? AND cut_at IS NOT NULL")
          .get(agent)
      if (
        !waits &&
        row.last_injection_at &&
        now < row.last_injection_at + minInterval
      )
        return
      this.inject(row, [], {
        n: 0,
        of: 0,
        ...this.costs!.compactNotice(due, agent),
      })
      this.costs!.compactNoticed(agent, due)
      return
    }
    if (due) {
      const id = this.hosts.enqueue(row.host_id, "compact", {
        session: row.session_id,
      })
      this.costs!.compacted(agent, due, id)
      this.db
        .query(
          "UPDATE sessions SET busy = 1, inject_pending_at = ? WHERE id = ?",
        )
        .run(now, row.session_id)
      return
    }
    // A turn cut by a lost OpenCode: a resume prompt, with what waits and is
    // ready (agent.min_interval does not apply), like a retry.
    // 1.10.0: also in the error state, when the cut turn was its retry (no
    // other is planned) and no step of a recovery is under way (3: a move
    // that was refused; it is not asked again while the agent is in error)
    const resume =
      (!row.error ||
        (row.retry_at == null &&
          (!row.fallback_step || row.fallback_step === 3) &&
          !row.filter_compacting &&
          !row.model_instruction)) &&
      this.costs?.resumeNote(agent)
    if (resume) {
      const ready = this.waiting(agent).filter(isReady)
      this.inject(row, ready, { n: 0, of: 0, ...resume })
      this.costs!.resumed(agent)
      return
    }
    // In the error state only retries go, every agent.retry_interval, with what
    // waits and is ready; agent.min_interval does not apply to them.
    if (row.error) {
      // 1.4.0: a session whose effort is no longer offered: the plugin
      // looks at its model, in place of a retry prompt that would fail the
      // same way; the retry follows its answer
      if (this.retries.modelDue(row)) {
        const id = this.hosts.enqueue(
          row.host_id,
          "model",
          { session: row.session_id, recover: true },
          10 * 60_000,
        )
        this.retries.modelSent(agent, id)
        return
      }
      // 1.5.0: its model keeps failing and has a substitute: the plugin
      // sets it, in place of a retry prompt; the retry follows its answer
      if (this.fallbacks?.due(row)) {
        const id = this.hosts.enqueue(
          row.host_id,
          "model",
          this.fallbacks.payload(row),
          10 * 60_000,
        )
        this.fallbacks.sent(agent, id)
        return
      }
      // Phase 2: a blocked reply's compaction, in place of a retry prompt (no
      // notice: that turn could be blocked too); the retry follows its turn.
      // 1.6.0: so is the compaction of a context that is too long
      if (this.retries.compactDue(row)) {
        const id = this.hosts.enqueue(row.host_id, "compact", {
          session: row.session_id,
        })
        this.retries.compactSent(agent, id)
        // (a run that was told of one: this is another, 1.6.13)
        this.costs?.runRecovers(agent)
        this.db
          .query(
            "UPDATE sessions SET busy = 1, inject_pending_at = ? WHERE id = ?",
          )
          .run(now, row.session_id)
        return
      }
      const tz = String(this.settings.value("server.timezone")) || "UTC"
      const note = this.retries.note(row, tz)
      if (!note) return
      const ready = this.waiting(agent).filter(isReady)
      this.inject(row, ready, note)
      return
    }
    // 1.6.14: a run at rest whose time is nearly over: with what waits and
    // is ready; it does not sit out a long agent.min_interval
    if (this.lastCall(row, () => this.waiting(agent).filter(isReady))) return
    if (row.last_injection_at && now < row.last_injection_at + minInterval)
      return
    // (kept messages only: they wait for their time, or for what comes)
    if (this.held(agent)) return
    const items = this.waiting(agent)
    const ready = items.filter(isReady)
    // wakes alone: also not that soon after one that went into a turn
    if (
      ready.every((i) => i.kind === "wake") &&
      now < (row.last_wake_at ?? 0) + minInterval
    )
      return
    const early = this.early(agent)
    if (
      ready.some(
        (i) => !(i.later && early) && !this.waitsFor(i, items, timeout),
      )
    )
      this.inject(row, ready)
  }

  private waiting(agent: string): any[] {
    return this.db
      .query("SELECT * FROM queue WHERE agent_id = ? ORDER BY id")
      .all(agent) as any[]
  }

  /*
   * What is ready waits for the checks of other wakes that began before it,
   * to come in one prompt, for `limit` at most: agent.check_timeout, not a
   * wake's own, longer one (1.1.0): a check that does the routine pass for
   * minutes never holds the rest back. Not for later ones (1.9.0): checks
   * begin at any time, so an agent with many wakes would always have one at
   * work.
   */
  private waitsFor(item: any, items: any[], limit: number): boolean {
    const since = item.kind === "wake" ? item.ready_at : item.created_at
    if (this.now() - since >= limit) return false
    return items.some(
      (i) =>
        i.id !== item.id &&
        i.check_instruction !== null &&
        i.check_sent_at <= since + TOGETHER_MS,
    )
  }

  /*
   * The owner, 2026-11-09: what agents and Autocode sent goes into a turn of
   * the agent's own session that runs now, at its next step (OpenCode's steer
   * delivery), not after it: not while a prompt of ours is on its way (it has
   * not started a turn yet), in the error state, during a compaction, while the
   * agent waits for its messages itself (its wait takes them), or after a steer
   * of this turn failed (what waits comes after the turn). Its busy state and
   * agent.min_interval stay as they are. A context past agent.compact_at goes
   * first, the same way: its notice into the turn (the owner, 2026-11-09), and
   * the compaction when the turn ends.
   *
   * 1.9.0 (the owner, 2026-12-31: "wake should run when it is scheduled
   * at"): a wake that is ready goes the same way, alone at most once per
   * agent.min_interval, and none while the one before is on its way. None
   * into a turn that has to end (the review before 1.9.0): past a cost cap,
   * which acts at a turn's end (wakes that keep coming would keep the turn
   * going), and before a compaction that is next.
   */
  private steer(row: any, minInterval: number) {
    // (a compaction that waits behind this turn, 3, holds nothing: the
    // review before 1.6.4)
    if (row.inject_pending_at || row.error) return
    if (row.compacting && row.compacting !== 3) return
    // (one that OpenCode cancelled: for a minute only)
    const failed = (
      this.db
        .query(
          "SELECT MAX(created_at) AS at FROM injections WHERE session_id = ? " +
            "AND error IS NOT NULL AND error <> ? AND created_at >= ? " +
            "AND (error <> ? OR settled_at > ?) " +
            "AND reasons LIKE '%\"steer\":true%'",
        )
        .get(
          row.session_id,
          TAKEN_BACK,
          row.turn_started_at ?? 0,
          OPENCODE_CANCELLED,
          this.now() - CANCELLED_MS,
        ) as { at: number | null }
    ).at
    const told = this.costs?.runNote(row.id)
    /*
     * After one that failed, and while a question, a permission or an
     * approval is open (tier 0d), a run still gets its last call (1.6.14):
     * alone, and a minute after one that failed.
     */
    if (row.asking || failed !== null) {
      if (told?.last && this.now() >= (failed ?? 0) + LAST_CALL_MS)
        this.inject(row, [], this.runPrompt(row.id, told), true)
      return
    }
    const due = this.costs?.compactDue(row.id)
    if (due && !due.notified && due.limit > 0) {
      this.inject(
        row,
        [],
        { n: 0, of: 0, ...this.costs!.compactNotice(due, row.id) },
        true,
      )
      this.costs!.compactNoticed(row.id, due, true)
      return
    }
    /*
     * 1.6.4 (the owner, 2026-12-22: "repeat 3 times, forcefully compact
     * after"): the turn goes on past the threshold after its notice. The
     * notice again, three times, each some steps after the one before;
     * then the compaction goes INTO the turn (OpenCode's steer delivery of
     * a compaction: at the turn's next step, and the turn goes on from
     * the summary). No prompt of ours is on its way then, so the
     * session's state stays the turn's.
     */
    const again = this.costs?.compactAgain(row.id)
    if (again?.kind === "repeat") {
      this.inject(
        row,
        [],
        { n: 0, of: 0, ...this.costs!.compactRepeat(again, row.id) },
        true,
      )
      this.costs!.compactNoticed(row.id, again.due, true, again.n)
      return
    }
    if (again?.kind === "force") {
      const id = this.hosts.enqueue(row.host_id, "compact", {
        session: row.session_id,
        steer: true,
      })
      this.costs!.compacted(row.id, again.due, id, true)
      // 1.6.5: a wait of the agent's must not hold it back
      this.messages().compactionSteered(row.id)
      return
    }
    /*
     * What a run is to be told of its cost (1.6.13) and its time (1.6.14):
     * with what waits, if any does; not while the note before is on its way
     * (a Subagent works for long). The last call waits for neither that nor
     * a wait for messages, which its own delivery ends.
     */
    const note =
      told?.last ||
      !this.messages()
        .coming(row.id)
        .some((header) => RUN_NOTES.test(header))
        ? told
        : null
    const all = this.waiting(row.id)
    // (messages stay with a wait of the agent's; a wake ends it)
    const waits = this.messages().waitingFor(row.id)
    const capped = this.costs?.overCap(row.id)
    const items = waits
      ? []
      : all.filter(
          (i) =>
            i.kind === "message" && (!capped || this.ownersWord(i.message_id)),
        )
    // (1.7.0: messages that are not urgent go in with others, not alone)
    const goes = (note && (note.last || !waits)) || items.some((i) => !i.later)
    // (a plugin from before 1.6.5 does not say when a prompt is in its turn)
    const wakes =
      row.compacting ||
      due ||
      capped ||
      this.messages().wakeComing(row.session_id) ||
      !this.messages().reportsDelivery(row.id)
        ? []
        : all.filter((i) => i.kind === "wake" && isReady(i) && !forIdle(i))
    const time =
      this.now() >= (row.last_wake_at ?? 0) + minInterval &&
      wakes.some((i) => !this.waitsFor(i, all, TURN_WAIT_MS))
    if (goes || time)
      this.inject(
        row,
        [...wakes, ...items],
        note && goes ? this.runPrompt(row.id, note) : undefined,
        true,
      )
  }

  /*
   * Whether a message goes into a turn that has to end for a cost cap to
   * act (1.10.0; the owner, 2026-12-31: "2 yes", to messages that respect
   * the caps while "your own messages would always get through"): the
   * owner's, and those of Autocode's notices that the turn needs: the answer
   * to an approval, a lock that is granted or lost, the word that a
   * compaction is done. Each comes of something the agent did, so they are
   * no stream. The others (a run's result too) wait for the turn's end, as
   * the wakes do.
   */
  private ownersWord(message: string): boolean {
    const m = this.messages().row(message)
    return (
      m?.from_id === "owner" ||
      (m?.from_id === "autocode" &&
        /^(approval "|lock "|compaction done)/.test(String(m.subject ?? "")))
    )
  }

  /*
   * The last call to a run at rest (1.6.14): a turn, so that it finishes
   * with what it has. Not before its first turn began: a run that starts
   * late reads its first prompt alone. Not at once after another prompt: so
   * one that fails is not repeated with each tick.
   */
  private lastCall(row: any, items: () => any[]): boolean {
    if (row.error || !row.turn_started_at) return false
    if (this.now() < (row.last_injection_at ?? 0) + LAST_CALL_MS) return false
    const note = this.costs?.runNote(row.id)
    if (!note?.last) return false
    this.inject(row, items(), this.runPrompt(row.id, note))
    return true
  }

  // A run's note as a prompt; what the run knew before stays with it.
  private runPrompt(agent: string, note: RunNote): RetryNote {
    return {
      n: 0,
      of: 0,
      header: note.header,
      text: note.text,
      before: this.costs!.runNoted(agent, note),
    }
  }

  /*
   * Runs the checks of the waiting wakes (through the plugin), one per wake,
   * and applies their results. `begin`: false while the agent is paused or
   * its machine away: only what has answered is taken.
   */
  private checks(
    row: any,
    values: Record<string, unknown>,
    timeout: number,
    begin: boolean,
  ) {
    const rows = () => this.waiting(row.id).filter((i) => i.kind === "wake")
    const limit = Number(values["agent.check_output"]) || 0
    // a wake's own limit (1.1.0), at most agent.check_timeout_max as
    // it is now; without one, agent.check_timeout
    const max = parseDuration(String(values["agent.check_timeout_max"]))
    /*
     * A check is over. What the wake has to say stays (`said`: also what
     * this check printed), in the row that waits behind it if there is one;
     * without any, the row goes.
     */
    const over = (item: any, said?: string) => {
      const outputs = outputsOf(item.check_outputs)
      const o = said === undefined ? outputs : added(outputs, said, this.now())
      const ready = item.ready_at ?? (said === undefined ? null : this.now())
      const behind = rows().find((i) => i.wake === item.wake && i.id > item.id)
      if (behind && ready !== null)
        this.db
          .query(
            "UPDATE queue SET ready_at = ?, check_outputs = ?, " +
              "fired_by = COALESCE(fired_by, ?), extra = COALESCE(extra, ?) " +
              "WHERE id = ?",
          )
          .run(
            ready,
            keptOutputs(joined(o, outputsOf(behind.check_outputs))),
            item.fired_by,
            item.extra,
            behind.id,
          )
      if (behind || ready === null)
        this.db.query("DELETE FROM queue WHERE id = ?").run(item.id)
      else
        this.db
          .query(
            "UPDATE queue SET check_cmd = NULL, check_timeout_ms = NULL, " +
              "check_instruction = NULL, check_sent_at = NULL, " +
              "ready_at = ?, check_outputs = ? WHERE id = ?",
          )
          .run(ready, keptOutputs(o), item.id)
    }
    for (const { id: rowId } of rows()) {
      // (as it is now: what one row's check said may have changed another's)
      const item = rows().find((i) => i.id === rowId)
      if (!item || item.check_cmd === null) continue
      const own = item.check_timeout_ms
        ? Math.min(item.check_timeout_ms, max)
        : timeout
      if (!item.check_instruction) {
        // (an idle wake that a turn overtook: its check waits with it)
        if (!begin || (row.busy && forIdle(item))) continue
        // (one at a time: it waits behind the wake's old one)
        if (rows().some((i) => i.wake === item.wake && i.check_instruction))
          continue
        const id = this.hosts.enqueue(row.host_id, "check", {
          session: row.session_id,
          directory: row.directory,
          command: item.check_cmd,
          timeout_ms: own,
          output_limit: limit,
        })
        this.db
          .query(
            "UPDATE queue SET check_instruction = ?, check_sent_at = ? " +
              "WHERE id = ?",
          )
          .run(id, this.now(), item.id)
        continue
      }
      const state = this.hosts.instruction(item.check_instruction)
      if (!begin && !state?.acked) {
        // the time that its machine is away does not count
        if (!row.online && this.now() - item.check_sent_at >= AWAY_MS)
          this.db
            .query("UPDATE queue SET check_sent_at = ? WHERE id = ?")
            .run(this.now(), item.id)
        continue
      }
      // the limit counts from when the plugin fetched it (or it was made)
      const since = Math.max(
        this.hosts.sentAt(item.check_instruction) ?? 0,
        item.check_sent_at ?? 0,
      )
      const late = this.now() - since > own + CHECK_GRACE_MS
      if (state && !state.acked && !late) continue
      if (state && !state.acked) this.hosts.cancel(item.check_instruction)
      const result: any = state?.acked && state.ok ? state.result : null
      const exit = result?.exit
      if (exit === 0) {
        over(item, String(result.output ?? "").slice(0, limit))
        this.wakes.checkRan(row.id, item.wake)
        continue
      }
      over(item)
      if (exit === 1) {
        this.wakes.checkRan(row.id, item.wake)
        this.stats?.skipped(row.id, item.wake)
        this.history.record("wake.skipped", {
          agent: row.id,
          data: { name: item.wake },
        })
        continue
      }
      // (a run at rest that waited for it does not end as a success)
      this.db.query("UPDATE runs SET held_at = NULL WHERE id = ?").run(row.id)
      const failures = this.wakes.checkFailed(row.id, item.wake)
      const why = !state?.acked
        ? "no answer in time"
        : result?.timed_out
          ? "timed out"
          : !state.ok
            ? `could not run: ${state.error}`
            : `exit ${exit}`
      this.history.record("wake.check_failed", {
        agent: row.id,
        data: { name: item.wake, why, output: String(result?.output ?? "") },
      })
      // one alert per streak: the count goes back to 0 once a check runs
      if (failures === 3) {
        const output = String(result?.output ?? "").slice(0, 2000)
        this.inbox.open("alert", {
          agent: row.id,
          title:
            `Wake "${item.wake}" of ${row.id}: ` +
            "its check failed 3 times in a row",
          body:
            `Last: ${why}. ${output}\n\n` +
            `Autocode told ${row.id} and asked it to mend the check.`,
        })
        this.checkFails(row.id, item.wake, why, output, item.check_cmd)
      }
    }
  }

  /*
   * A wake's check failed three times in a row: its agent is told, and
   * asked to mend it (1.6.3; the owner, 2026-12-21: "i got alert ... its
   * check failed 3 times in a row ... but [the agent] did not seem to have
   * acted on it / when such failures repeat, agent who snet them should me
   * messaged and asked for a fix"). A failed check starts no turn, so only
   * the owner heard of it. Once for each streak, with the owner's alert;
   * also when the owner set the wake: the check runs in the agent's folder.
   */
  private checkFails(
    agent: string,
    wake: string,
    why: string,
    output: string,
    command: unknown,
  ) {
    const said = output.trim()
    const byOwner = this.wakes.row(agent, wake)?.set_by === "owner"
    this.messages().notice(
      agent,
      `the check of your wake "${wake}" failed 3 times in a row`,
      [
        `The check of your wake "${wake}" failed 3 times in a row, so the ` +
          `wake did not run those times. Last: ${why}.`,
        // quoted, like a check's output in a wake's prompt and like every
        // text that is not Autocode's own (the review before 1.6.3: what
        // a check prints could pass for a section of the prompt)
        said ? `Its output:\n${quote(said)}` : "It printed nothing.",
        `The check:\n${quote(String(command ?? ""))}`,
        "Find out why it failed and mend it, also if it works again by " +
          "now: run it in your shell, in your folder. A check exits 0 to " +
          "wake you and 1 to skip a run quietly; any other exit, or " +
          "running past its time limit, is a failure. Then set the wake " +
          "again with the mended check (autocode_wake action=set with the " +
          "same name replaces it), or cancel it if it is no longer needed. " +
          "If the cause is not yours to mend, tell the owner what you " +
          "found." +
          (byOwner ? " The owner set this wake." : "") +
          " The owner has an alert about this.",
      ].join("\n\n"),
    )
  }

  /*
   * What a wake is, for its section of the prompt: its trigger, when it runs
   * next, in the server's zone; a one-time wake that ran
   * (and is gone) says so.
   */
  private about(agent: string, item: any, tz: string): string {
    const live = this.wakes.row(agent, item.wake)
    const stored = live?.trigger ?? item.trigger
    if (!stored) return ""
    const t = JSON.parse(stored) as Trigger
    // a trigger's end in the server's zone, like the times beside it
    const shown = (trigger: Trigger) =>
      formatTrigger(trigger, (iso) => localTime(Date.parse(iso), tz))
    switch (t.kind) {
      case "every":
      case "cron": {
        // one with an end (1.1.0-rc5) says when no run is left before it
        const next = live?.next_at
          ? `; next ${localTime(live.next_at, tz)}`
          : t.until
            ? "; no run left before its end"
            : ""
        return `(${shown(t)}${next})`
      }
      case "at":
        return live?.next_at
          ? `(once, at ${localTime(live.next_at, tz)})`
          : "(once, this was its only run)"
      case "idle": {
        // one with an end (1.1.0-rc5): its next run comes that long after
        // this turn at the earliest, which may be past the end
        const end = triggerEnd(t)
        if (end !== null && (!live || this.now() + t.idle_ms >= end))
          return `(${shown(t)}; no run left before its end)`
        return t.repeat
          ? `(${shown(t)}; again after ${formatDuration(t.idle_ms)} ` +
              `more idle)`
          : `(${shown(t)}; once per idle stretch)`
      }
      case "fire-only":
        // a one-shot one went when it was fired (1.1.0)
        return t.once
          ? "(fire-only, once: this was its only run)"
          : "(fire-only)"
    }
  }

  private inject(row: any, queued: any[], retry?: RetryNote, steer = false) {
    /*
     * Settings that changed while the agent was not active go into this
     * prompt (1.3.0): not into the notice before a compaction, whose turn
     * ends with the conversation replaced. The notice stands after
     * Autocode's notices that wait already (an earlier change's comes
     * first, so the value read last is the one that holds) and before what
     * others sent, so that it always fits.
     */
    let items = queued
    if (!retry?.header?.startsWith(COMPACT_NEXT)) {
      // (a changed model's notice too, 1.4.3: each stands after the ones
      // before it)
      for (const notice of this.settingsDue?.(row.id) ?? []) {
        const item = this.db
          .query(
            "SELECT * FROM queue WHERE agent_id = ? AND kind = 'message' " +
              "AND message_id = ?",
          )
          .get(row.id, notice)
        if (!item) continue
        const ours = (i: any) =>
          i.kind === "message" &&
          this.messages().row(i.message_id)?.from_id === "autocode"
        const at = items.findLastIndex(ours) + 1
        items = [...items.slice(0, at), item, ...items.slice(at)]
      }
    }
    // Runs of one wake left waiting: only the newest goes in.
    const seen = new Map<string, any>()
    const waits = new Set<number>()
    const older: { id: number; wake: string; check_cmd: string | null }[] = []
    const newest = items
      .filter((i) => i.kind === "wake")
      .reverse()
      .filter((i) => {
        const newer = seen.get(i.wake)
        if (newer) {
          // what the older one has to say comes with it (1.9.0)
          newer.check_outputs = keptOutputs(
            joined(outputsOf(i.check_outputs), outputsOf(newer.check_outputs)),
          )
          newer.fired_by ??= i.fired_by
          newer.extra ??= i.extra
          older.push(i)
          this.history.record("wake.merged", {
            agent: row.id,
            data: { name: i.wake },
          })
          return false
        }
        const own = { ...i }
        seen.set(i.wake, own)
        return true
      })
      .reverse()
      .map((i) => seen.get(i.wake))
    // 1.9.0: with what their checks said, as far as one prompt carries it; a
    // wake of which nothing fits waits for the next one
    const parts = shares(
      newest.map((w) => outputsOf(w.check_outputs)),
      OUTPUTS_PER_PROMPT,
    )
    const wakes = newest.flatMap((w, i) => {
      const { now: outputs, rest } = parts[i]!
      if (rest.runs.length && !outputs.runs.length) {
        waits.add(w.id)
        return []
      }
      return [{ ...w, outputs, rest }]
    })
    // (an older one whose newer one waits stays as it is; one whose check
    // works stays in line for its answer)
    const said = older.filter((o) => !waits.has(seen.get(o.wake).id))
    for (const o of older) if (o.check_cmd || !said.includes(o)) waits.add(o.id)
    /*
     * Messages come whole (Phase 1): one prompt carries their text up to
     * MESSAGES_PER_PROMPT characters together, oldest first (one always
     * fits); the rest stay queued for the next one. Those that are not
     * urgent take the room that the others leave (1.7.0).
     */
    let room = MESSAGES_PER_PROMPT
    let full = false
    const later = new Set<number>()
    const waiting = items
      .filter((i) => i.kind === "message")
      .map((i) => ({ item: i, m: this.messages().row(i.message_id) }))
      .filter(({ m }) => !!m)
    for (const { item, m } of [
      ...waiting.filter(({ item }) => !item.later),
      ...waiting.filter(({ item }) => item.later),
    ]) {
      const first = room === MESSAGES_PER_PROMPT
      // in their order: once one waits, so do the ones after it
      if (full || (!first && m.size > room)) {
        full = true
        later.add(item.id)
      } else room -= m.size
    }
    const all = waiting
      .filter(({ item }) => !later.has(item.id))
      .map(({ m }) => m)
    // Autocode's own notices first, then what others sent
    const notices = all.filter((m) => m.from_id === "autocode")
    const messages = all.filter((m) => m.from_id !== "autocode")
    const reasons: string[] = notices.map((m) => m.subject || "notice")
    reasons.push(
      ...wakes.map(
        (w) =>
          `wake "${w.wake}"` +
          (w.fired_by
            ? ` fired by ${w.fired_by === "owner" ? "the owner" : w.fired_by}`
            : ""),
      ),
    )
    const plain = messages.filter((m) => !m.buffered).length
    const late = messages.length - plain
    if (plain) reasons.push(`${plain} message${plain > 1 ? "s" : ""}`)
    if (late) reasons.push(`${late} buffered message${late > 1 ? "s" : ""}`)
    if (retry) reasons.unshift(retry.header)
    if (steer && reasons.length)
      reasons[reasons.length - 1] += ", during your turn"
    // (a wake with more to say, or with a check at work, stays in line)
    const stays = wakes.filter((w) => w.rest.runs.length || w.check_cmd)
    for (const w of stays) waits.add(w.id)
    const used = items
      .map((i) => i.id)
      .filter((id) => !later.has(id) && !waits.has(id))
    if (!reasons.length) {
      for (const id of used)
        this.db.query("DELETE FROM queue WHERE id = ?").run(id)
      return
    }
    const sections: string[] = retry ? [retry.text] : []
    for (const m of notices) sections.push(String(m.body))
    const tz = String(this.settings.value("server.timezone")) || "UTC"
    for (const w of wakes) {
      const about = this.about(row.id, w, tz)
      const lines = [`Wake "${w.wake}"${about ? ` ${about}` : ""}:`, w.text]
      if (w.extra) lines.push(`Added by ${who(w.fired_by)}:`, quote(w.extra))
      lines.push(...outputLines(w.outputs, w.rest, this.now(), tz))
      sections.push(lines.join("\n"))
    }
    for (const m of messages) {
      const head =
        `Message ${m.id} from ${who(m.from_id)}` +
        // (one that was kept: when it was sent, 1.7.0)
        (m.buffered ? `, sent ${localTime(m.created_at, tz)}` : "") +
        (m.subject ? `, subject "${m.subject}"` : "") +
        (m.reply_to ? `, in reply to ${m.reply_to}` : "") +
        this.messages().deadline(m)
      sections.push(`${head}:\n${quote(m.body)}`)
    }
    // 1.6.13: a run that ended its turn for a compaction, and how it goes on
    // or ends: with whatever prompt comes first
    const word = this.costs?.runWord(row.id) ?? null
    if (word) sections.push(word)
    const text =
      `[autocode] ${reasons.join(", ")}\n\n` +
      (steer && !retry
        ? "These came while your turn runs: take them into account, then " +
          "go on with your work.\n\n"
        : "") +
      `${sections.join("\n\n")}\n\n` +
      statusLine(
        this.now(),
        tz,
        this.costs?.view(row.id),
        this.costs?.runWorking(row.id),
      )
    const now = this.now()
    const id = promptId(now)
    const instruction = this.hosts.enqueue(row.host_id, "inject", {
      session: row.session_id,
      prompt_id: id,
      text,
      ...(steer ? { delivery: "steer" } : {}),
      // the resume prompt of a cut turn says that it is one (1.4.3): the
      // plugin does not type it into a session that works already
      // (what a run lost with its OpenCode, 1.6.13, no turn of it knows)
      ...(retry?.header === RESUME && !retry.behind ? { resume: true } : {}),
    })
    if (!steer) this.costs?.injected(row.id)
    const carried = {
      header: reasons,
      wakes: wakes.map((w) => w.wake),
      messages: messages.map((m) => m.id),
      ...(notices.length ? { notices: notices.map((m) => m.id) } : {}),
      // (a run's note is no retry)
      ...(retry && retry.before === undefined ? { retry: retry.n } : {}),
      // so is the resume prompt (1.6.13): of a cut turn, or of a run whose
      // commands are gone
      ...(retry?.header === RESUME
        ? { resume: retry.behind ? "commands" : "turn" }
        : {}),
      ...(word ? { run_word: true } : {}),
      ...(retry?.before === undefined ? {} : { run_cost: retry.before }),
      // the compaction notice (tier 0g): sent again if it does not arrive
      ...(retry?.header?.startsWith(COMPACT_NEXT)
        ? { compact_notice: true }
        : {}),
      // into a running turn (the owner, 2026-11-09)
      ...(steer ? { steer: true } : {}),
    }
    // what the turn it starts counts as (1.1.0-rc7, costs by cause)
    const summary = { ...carried, cause: promptCause(carried) }
    const kept = [
      ...wakes.map((w) => ({
        kind: "wake",
        wake: w.wake,
        text: w.text,
        fired_by: w.fired_by,
        extra: w.extra,
        trigger: w.trigger,
        outputs: w.outputs as Outputs,
        ready_at: w.ready_at,
      })),
      ...all.map((m) => ({ kind: "message", id: m.id })),
    ]
    this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO injections (id, agent_id, session_id, host_id, reasons,
             items, text, instruction_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          row.id,
          row.session_id,
          row.host_id,
          JSON.stringify(summary),
          JSON.stringify(kept),
          text,
          instruction,
          now,
        )
      for (const qid of used)
        this.db.query("DELETE FROM queue WHERE id = ?").run(qid)
      for (const { id } of said)
        this.db
          .query(
            "UPDATE queue SET fired_by = NULL, extra = NULL, " +
              "ready_at = NULL, check_outputs = NULL WHERE id = ?",
          )
          .run(id)
      // (a row of the wake whose old check still works: what that says, or
      // this prompt when it fails, comes with the newer text)
      for (const w of wakes)
        this.db
          .query(
            "UPDATE queue SET text = ?, trigger = ? WHERE agent_id = ? " +
              "AND kind = 'wake' AND wake = ? AND id < ?",
          )
          .run(w.text, w.trigger, row.id, w.wake, w.id)
      for (const w of stays)
        this.db
          .query(
            "UPDATE queue SET fired_by = NULL, extra = NULL, ready_at = ?, " +
              "check_outputs = ? WHERE id = ?",
          )
          .run(
            w.rest.runs.length ? w.ready_at : null,
            keptOutputs(w.rest),
            w.id,
          )
      if (wakes.length)
        this.db
          .query("UPDATE agents SET last_wake_at = ? WHERE id = ?")
          .run(now, row.id)
      if (steer) return
      this.db
        .query("UPDATE agents SET last_injection_at = ? WHERE id = ?")
        .run(now, row.id)
      // busy until the plugin reports the turn (or none starts in time)
      this.db
        .query(
          "UPDATE sessions SET busy = 1, inject_pending_at = ? WHERE id = ?",
        )
        .run(now, row.session_id)
    })()
    if (word) this.costs?.runSaid(row.id)
    for (const m of all)
      this.messages().markRead(m.id, steer ? "steer" : "prompt")
    /*
     * 1.6.5 (the owner, 2026-12-22: "implement, cut a release"): OpenCode
     * delivers a steered prompt at the turn's next step. Until the plugin
     * reports that, it is on its way, and a wait of the agent's, which
     * would be that step, ends at once.
     */
    if (steer)
      this.messages().steered(
        row.id,
        row.session_id,
        row.host_id,
        id,
        reasons,
        wakes.length > 0,
      )
    this.history.record("injection.sent", {
      agent: row.id,
      session: row.session_id,
      host: row.host_id,
      data: { id, ...summary },
    })
    if (retry?.n) this.retries.sent(row.id, retry)
  }

  // Settled injections (with the text they carried) go with the history.
  trim(days: number) {
    this.db
      .query(
        "DELETE FROM injections " +
          "WHERE settled_at IS NOT NULL AND created_at < ?",
      )
      .run(this.now() - days * DAY)
  }
}
