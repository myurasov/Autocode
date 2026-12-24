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
 * the job whole, once a job_set was refused for it, or when it gives the
 * setting the value that it has.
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

interface Edited {
  // the value the agent was last told (none: not on record); of a prompt
  // its length and a hash of it
  was?: unknown
  told: boolean
}

interface Held {
  // when the owner last changed the job
  at: number
  fields: Partial<Record<JobSetting, Edited>>
  // the owner deleted it
  deleted?: { told: boolean }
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
      if (!held.deleted && !Object.keys(held.fields ?? {}).length)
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
      // taken back before the agent heard of it: nothing changed for it
      if (waits && same(was, known(c.setting, c.to)))
        delete held.fields[c.setting]
      else held.fields[c.setting] = { was, told: false }
    }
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
        const short = job.startsWith(`${agent}:`)
          ? job.slice(agent.length + 1)
          : job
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
              `autocode_me action=job_show job=${short} shows it whole. ` +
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
   * The agent sets its job again: which of the settings that it would
   * change the owner has changed since the agent last saw them. They count
   * as seen from here on (the refusal names them), and so does each setting
   * of `given` that the agent gave the value it has.
   */
  unseen(
    agent: string,
    job: string,
    given: string[],
    changes: JobChange[],
  ): { at: number; changes: JobChange[] } | undefined {
    const all = this.read(agent)
    const held = all[job]
    if (!held || held.deleted) return undefined
    const clash = changes.filter((c) => held.fields[c.setting])
    const seen = clash.length ? clash.map((c) => c.setting as string) : given
    let any = false
    for (const setting of seen)
      if (held.fields[setting as JobSetting]) {
        delete held.fields[setting as JobSetting]
        any = true
      }
    if (any) this.keep(agent, all)
    return clash.length ? { at: held.at, changes: clash } : undefined
  }

  // When the owner deleted a job of this name that the agent had set and
  // has not set since; asked once: the refusal says it.
  gone(agent: string, job: string): number | undefined {
    const all = this.read(agent)
    const held = all[job]
    if (!held?.deleted) return undefined
    delete all[job]
    this.keep(agent, all)
    return held.at
  }

  // The agent has seen the job as it is now (it read it whole, or the owner
  // approved what it asked for).
  seen(agent: string, job: string) {
    const all = this.read(agent)
    if (!all[job]) return
    delete all[job]
    this.keep(agent, all)
  }
}
