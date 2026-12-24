/*
 * The owner's edits of the jobs that agents set (1.6.7; the owner,
 * 2026-12-23, "yes" to: the agent is told what changed when the owner edits
 * or deletes its job, and it cannot overwrite an edit that it has not
 * seen). Through 1.6.6 nobody was told, and an agent that set its job again
 * from its own notes put its old values over the owner's.
 *
 * agents.owner_edits keeps, for each job of an agent, the settings that the
 * owner changed and the agent has not seen since, each with the value that
 * the agent was last told, and whether it was told of the change. It is
 * told as of its settings (settings-notice.ts): an active agent at once,
 * another one inside its next turn, several edits as one notice, nothing
 * about one that was taken back. Being told is not having seen: the notice
 * may lie in a running turn, unread. An agent has seen an edit once it read
 * the job whole, once it could read a refusal for it, or when it gives the
 * setting the value that it has. Deleting the job is not seeing it either:
 * agents delete their jobs and set them anew from their notes.
 *
 * A job of an agent that is itself a run is not kept here: its jobs go with
 * it, and a notice would hold the run open.
 */
import type { Database } from "bun:sqlite"
import {
  JOB_SETTINGS,
  type JobChange,
  type JobSetting,
  jobChangeLine,
} from "@autocode/shared"

/*
 * How long after a refusal a call counts as made with it read: the calls that
 * a model makes together come in within milliseconds, its next step's later
 * than this. (Which step a call is of OpenCode says only by the message, and
 * with the Claude Agent provider a whole turn is one.)
 */
const READ_MS = 500

interface Edited {
  // the value the agent was last told (none: not on record); of a prompt
  // its length and a hash of it
  was?: unknown
  told: boolean
  // an edit before this one, which the agent was told of and has not seen:
  // it is what stays when this one is taken back
  under?: boolean
}

interface Held {
  // when the owner last changed the job
  at: number
  fields: Partial<Record<JobSetting, Edited>>
  // the owner deleted it
  deleted?: { told: boolean }
  // the agent deleted it: the settings that it had not seen since the owner
  // changed them, as the owner had set them
  own?: Partial<Record<JobSetting, unknown>>
  // when each setting was first named in a refusal since the owner changed
  // it ("deleted": the owner's deletion of the job)
  refused?: Record<string, number>
}

// What a job_set of the agent's would undo unseen.
export interface Unseen {
  // when the owner changed the job, or deleted it
  at: number
  // the job is there; the owner deleted it; the agent itself did
  job: "there" | "deleted" | "dropped"
  // each setting as the owner has it, and as the call would
  changes: JobChange[]
}

interface KnownPrompt {
  chars: number
  hash: string
}

// A value as it is kept: a prompt by its length and its hash.
const known = (setting: JobSetting, value: unknown): unknown =>
  setting === "prompt"
    ? {
        chars: String(value ?? "").length,
        hash: Bun.hash(String(value ?? "")).toString(36),
      }
    : value

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export class OwnerEdits {
  constructor(
    private readonly db: Database,
    private readonly now: () => number,
    private readonly d: {
      // whether a registered agent is active (settings-notice.ts)
      isActive: (agent: string) => boolean
      // a job's settings as they are now; none: there is no such job
      settings: (job: string) => Record<JobSetting, unknown> | undefined
      // sends a notice to an agent; returns the message's ID
      send: (agent: string, subject: string, text: string) => string
    },
  ) {}

  // A registered agent that is no run of a job.
  private follows(agent: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM agents a WHERE a.id = ? " +
          "AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = a.id)",
      )
      .get(agent)
  }

  private read(agent: string): Record<string, Held> {
    const row = this.db
      .query("SELECT owner_edits FROM agents WHERE id = ?")
      .get(agent) as { owner_edits: string | null } | null
    if (!row?.owner_edits) return {}
    try {
      const kept = JSON.parse(row.owner_edits)
      return kept && typeof kept === "object" ? kept : {}
    } catch {
      return {}
    }
  }

  private keep(agent: string, all: Record<string, Held>) {
    for (const [job, held] of Object.entries(all))
      if (!held.deleted && !held.own && !Object.keys(held.fields ?? {}).length)
        delete all[job]
    this.db
      .query("UPDATE agents SET owner_edits = ? WHERE id = ?")
      .run(Object.keys(all).length ? JSON.stringify(all) : null, agent)
  }

  /*
   * The owner changed a job that the agent set. The change is made by then:
   * a notice that cannot be sent does not fail it.
   */
  changed(agent: string, job: string, changes: JobChange[]) {
    if (!changes.length || !this.follows(agent)) return
    const all = this.read(agent)
    // (a job of this name that the owner deleted before is there again)
    const before = all[job]?.deleted ? undefined : all[job]
    const held: Held = { at: this.now(), fields: before?.fields ?? {} }
    for (const c of changes) {
      const kept = held.fields[c.setting]
      // what it was last told stays its last word until it is told again
      const waits = kept && !kept.told && "was" in kept
      const was = waits ? kept.was : known(c.setting, c.from)
      const under = !!kept && (kept.told || !!kept.under)
      // taken back before the agent heard of it: as it was before that
      if (waits && same(was, known(c.setting, c.to))) {
        if (under) held.fields[c.setting] = { told: true }
        else delete held.fields[c.setting]
      } else
        held.fields[c.setting] = { was, told: false, ...(under && { under }) }
    }
    // a refusal from before does not name these edits
    if (before?.refused) held.refused = before.refused
    for (const c of changes) delete held.refused?.[c.setting]
    all[job] = held
    this.keep(agent, all)
    if (this.d.isActive(agent)) this.tell(agent, true)
  }

  // The owner deleted a job that the agent set.
  deleted(agent: string, job: string) {
    if (!this.follows(agent)) return
    const all = this.read(agent)
    all[job] = { at: this.now(), fields: {}, deleted: { told: false } }
    this.keep(agent, all)
    if (this.d.isActive(agent)) this.tell(agent, true)
  }

  /*
   * A prompt is being written for the agent, or a turn starts in its
   * session: what the owner changed while it was not active is told now.
   * Returns the notices' IDs.
   */
  due(agent: string): string[] {
    return this.tell(agent, false)
  }

  // What the agent was not told yet, a notice for each job.
  private tell(agent: string, active: boolean): string[] {
    const sent: string[] = []
    try {
      const all = this.read(agent)
      const away = active ? "" : " while you were not active"
      const texts: [string, string][] = []
      for (const [job, held] of Object.entries(all)) {
        if (held.deleted) {
          if (held.deleted.told) continue
          held.deleted.told = true
          texts.push([
            `your job ${job} was deleted`,
            `The owner deleted it${away}. Its runs that work go on to their ` +
              "end. If you set your jobs from notes of your own, take this " +
              "one out of them.",
          ])
          continue
        }
        const now = this.d.settings(job)
        const lines: string[] = []
        for (const setting of JOB_SETTINGS) {
          const f = held.fields[setting]
          if (!f || f.told) continue
          f.told = true
          if (!now) continue
          const to = known(setting, now[setting])
          if (same(f.was, to)) continue
          lines.push(
            jobChangeLine({
              setting,
              from: f.was,
              to: now[setting],
              ...(setting === "prompt"
                ? {
                    from_chars: (f.was as KnownPrompt | undefined)?.chars,
                    to_chars: (to as KnownPrompt).chars,
                  }
                : {}),
            }),
          )
        }
        if (lines.length)
          texts.push([
            `your job ${job} changed`,
            [
              `The owner changed it${away}. Each line: a setting, its value ` +
                "before, its value now.",
              ...lines,
              // (its whole name: the short one may be another's job)
              `autocode_me action=job_show job=${job} shows it whole. ` +
                "job_set changes only the settings you give: leave these " +
                "out, or give them as they are now.",
            ].join("\n"),
          ])
      }
      if (!texts.length) return sent
      this.keep(agent, all)
      for (const [subject, text] of texts)
        sent.push(this.d.send(agent, subject, text))
    } catch {
      // never in the way of the edit, the prompt or the turn it would join
    }
    return sent
  }

  /*
   * The agent sets a job: what it would undo of the owner's that it has not
   * seen, or nothing, and then the call may be taken: what it overrides
   * knowingly counts as seen from there on, and so does each setting that
   * it gives the value it has.
   *
   * A call that undoes something is refused once, and the refusal says what.
   * It counts as read for a call that came in half a second after it, not for
   * one that was made together with it, nor when its caller was gone (`cut`).
   * Each setting has
   * the time of its own first refusal, which later ones do not move: a call
   * for another setting, or one that is repeated at once, puts nothing off.
   */
  unseen(
    agent: string,
    job: string,
    call: {
      // when it came in, and whether nobody waits for the answer any more
      at: number
      cut: boolean
      // the job's settings as they are (none: there is no such job), as the
      // call would have them, and which of them it gives
      is: Record<JobSetting, unknown> | undefined
      to: Record<JobSetting, unknown>
      given: string[]
    },
  ): Unseen | undefined {
    const all = this.read(agent)
    const held = all[job]
    if (!held) return undefined
    const { is, to } = call
    // each setting as the owner has it, for those not seen since
    const owns = (s: JobSetting): unknown =>
      is
        ? held.fields[s] && known(s, is[s])
        : held.own && s in held.own
          ? held.own[s]
          : undefined
    const clash = held.deleted
      ? []
      : JOB_SETTINGS.filter(
          (s) => owns(s) !== undefined && !same(owns(s), known(s, to[s])),
        )
    const names: string[] = held.deleted ? ["deleted"] : clash
    const refused = held.refused ?? {}
    const read = names.every(
      (s) => s in refused && call.at >= refused[s]! + READ_MS,
    )
    if (names.length && !read) {
      if (!call.cut) {
        for (const s of names) refused[s] ??= this.now()
        held.refused = refused
        this.keep(agent, all)
      }
      return {
        at: held.at,
        job: held.deleted ? "deleted" : is ? "there" : "dropped",
        changes: clash.map((setting) => this.change(setting, owns, to)),
      }
    }
    if (is)
      for (const s of [...clash, ...call.given] as JobSetting[])
        delete held.fields[s]
    else delete all[job]
    this.keep(agent, all)
    return undefined
  }

  private change(
    setting: JobSetting,
    owns: (s: JobSetting) => unknown,
    to: Record<JobSetting, unknown>,
  ): JobChange {
    const from = owns(setting)
    return {
      setting,
      from,
      to: to[setting],
      ...(setting === "prompt"
        ? {
            from_chars: (from as KnownPrompt).chars,
            to_chars: String(to.prompt ?? "").length,
          }
        : {}),
    }
  }

  // The agent has seen the job as it is now: it read it whole, or the owner
  // approved what it asked for (`given`: these settings of it alone).
  seen(agent: string, job: string, given?: JobSetting[]) {
    const all = this.read(agent)
    const held = all[job]
    if (!held) return
    if (given && !held.deleted && !held.own)
      for (const s of given) delete held.fields[s]
    else delete all[job]
    this.keep(agent, all)
  }

  /*
   * What the owner of an approval should know of a job that is not there any
   * more: that he deleted it, or what he had set of it that the agent had
   * not seen when it deleted the job itself, where the new one (`to`) has
   * something else.
   */
  before(
    agent: string,
    job: string,
    to: Record<JobSetting, unknown>,
  ): Unseen | undefined {
    const held = this.read(agent)[job]
    if (held?.deleted) return { at: held.at, job: "deleted", changes: [] }
    const own = held?.own
    if (!own) return undefined
    const changes = JOB_SETTINGS.filter(
      (s) => s in own && !same(own[s], known(s, to[s])),
    ).map((setting) => this.change(setting, (s) => own[s], to))
    return changes.length ? { at: held.at, job: "dropped", changes } : undefined
  }

  // The agent deletes its job, with these settings: what the owner had
  // changed and it has not seen is held against the next job of that name.
  dropped(agent: string, job: string, is: Record<JobSetting, unknown>) {
    const all = this.read(agent)
    const held = all[job]
    if (!held) return
    const own = Object.fromEntries(
      Object.keys(held.fields).map((s) => [
        s,
        known(s as JobSetting, is[s as JobSetting]),
      ]),
    )
    if (Object.keys(own).length) all[job] = { at: held.at, fields: {}, own }
    else delete all[job]
    this.keep(agent, all)
  }
}
