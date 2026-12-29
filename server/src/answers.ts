/*
 * Reply deadlines (spec, Messages: a reply deadline; 1.7.0; the owner,
 * 2026-12-27: "a", to "Build three features for Autocode ..."): a message
 * that asks for an answer by a set time. Without one by then its sender is told
 * once; the receiver is reminded before when the sender wished it.
 */
import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  formatDuration,
  localTime,
  parseAddress,
  parseMoment,
} from "@autocode/shared"
import type { History } from "./history.ts"
import type { Inbox } from "./messages.ts"
import { aliasOf, ownIds } from "./rename.ts"

const DAY_MS = 86_400_000
const MOST_MS = 30 * DAY_MS
// What a linked server may give: its clock may be ahead of this one's.
const MOST_LINKED_MS = 31 * DAY_MS
// The reminder: with a quarter of the time left, at most this long before.
const REMIND_MS = 10 * 60_000
// How many deadlines status lists of each kind.
const LISTED = 20
// And how many a send names that its receivers still wait for.
const ASKED = 3

export interface OpenAnswer {
  id: string
  subject: string
  by: string
  to?: string
  from?: string
}

// The open deadlines of the messages that an agent (its `ids` IDs) sent or
// got since it registered: what an earlier holder of its ID left is not its
// own (as in the Inbox). By the deadlines' own index: there are few of them,
// and many messages.
export const openSql = (side: "from_id" | "to_id", ids: number) =>
  `SELECT id, from_id, to_id, subject, answer_by
   FROM messages INDEXED BY messages_answer
   WHERE answer_by > 0 AND answer_done IS NULL
     AND ${side} IN (${Array(ids).fill("?").join(", ")})
     AND created_at >= (SELECT registered_at FROM agents WHERE id = ?)
   ORDER BY answer_by, rowid LIMIT ${LISTED}`

export class Answers {
  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly now: () => number,
    private readonly tz: () => string,
    private readonly inbox: () => Inbox,
    private readonly notice: (a: string, subject: string, text: string) => void,
  ) {}

  // When an answer is asked for: an hour, a day and an hour, or a time from
  // now; null without one.
  parse(value: unknown): number | null {
    if (value === undefined || value === null) return null
    const bad = (why: string) =>
      new AutocodeError(
        "bad_request",
        `answer_by is an hour (22:30), a day and an hour (2026-12-28 09:00) ` +
          `or a time from now (40m), at most 30 days ahead${why}`,
      )
    // (2230 would be 2,230 seconds)
    if (typeof value !== "string" || /^\s*\d*\s*$/.test(value)) throw bad("")
    const now = this.now()
    let at: number
    try {
      at = parseMoment(value.trim(), this.tz(), now)
    } catch (err) {
      throw bad(`: ${(err as Error).message}`)
    }
    if (at <= now) throw bad(": that time has passed")
    if (at > now + MOST_MS) throw bad("")
    return at
  }

  // The same as a linked server hands it over: a time in milliseconds. One
  // that no clock has would stop every prompt that names it.
  handed(value: unknown): number | null {
    if (value === undefined) return null
    if (
      !Number.isSafeInteger(value) ||
      (value as number) <= 0 ||
      (value as number) > this.now() + MOST_LINKED_MS
    )
      throw new AutocodeError(
        "bad_request",
        "answer_by is a time in ms, at most 30 days ahead",
      )
    return value as number
  }

  private hour(at: number, now = this.now()): string {
    const text = localTime(at, this.tz())
    const day = localTime(now, this.tz()).slice(0, 10)
    return text.startsWith(day) ? text.slice(11) : text
  }

  // What a message's head says of it, and how its answer is given (1.8.1:
  // 3 of one agent's 10 answers came without reply_to, and counted as none).
  // Only while the wait is open: an answer to one whose sender is gone
  // would be refused, and one past its hour counts no more.
  head(row: any): string {
    return row.answer_by && !row.answer_done
      ? `, answer by ${this.hour(row.answer_by)} with reply_to=${row.id}`
      : ""
  }

  // Whether a message to `to` reaches whoever asked, also under a new ID.
  // (An agent of a linked server that was renamed: that server knows.)
  private reaches(to: string, asker: string): boolean {
    if (to === asker) return true
    const there = parseAddress(to)
    const asked = parseAddress(asker)
    if (there || asked) return !!there && there.server === asked?.server
    return ownIds(this.db, to).includes(asker)
  }

  /*
   * Whether a message is an answer to one that asked for it by a set time:
   * from somebody else, to the one who asked. `late`: that one waits for
   * none any more.
   */
  isAnswer(
    message: string | null,
    from: string,
    to: string,
  ): "open" | "late" | null {
    if (!message) return null
    const row = this.db
      .query(
        "SELECT from_id, answer_done FROM messages WHERE id = ? " +
          "AND answer_by > 0",
      )
      .get(message) as { from_id: string; answer_done: number | null } | null
    if (
      !row ||
      ownIds(this.db, from).includes(row.from_id) ||
      !this.reaches(to, row.from_id)
    )
      return null
    return row.answer_done === null ? "open" : "late"
  }

  // The message `by`, sent or taken in just now, may answer another one.
  answered(message: string, from: string, to: string, by: string) {
    if (this.isAnswer(message, from, to) !== "open") return
    this.end(message)
    this.db
      .query("UPDATE messages SET answer_id = ? WHERE id = ?")
      .run(by, message)
  }

  // Whether one of a send's copies is the answer that `message` waited
  // for (1.8.1: the send says so).
  counted(message: string | null, copies: string[]): boolean {
    if (!message || !copies.length) return false
    const row = this.db
      .query("SELECT answer_id FROM messages WHERE id = ?")
      .get(message) as { answer_id: string | null } | null
    return !!row?.answer_id && copies.includes(row.answer_id)
  }

  /*
   * An answer that never reaches the one who asked (taken back unread, or
   * its link refused it or gave it up): that one waits again, unless there
   * is another answer. (Not when it stopped waiting itself.)
   */
  unanswered(answer: { id: string; reply_to?: string | null }) {
    if (!answer.reply_to) return
    const asked = this.db
      .query("SELECT id, from_id FROM messages WHERE id = ? AND answer_id = ?")
      .get(answer.reply_to, answer.id) as {
      id: string
      from_id: string
    } | null
    if (!asked) return
    const own = ownIds(this.db, asked.from_id)
    const other = (
      this.db
        .query(
          "SELECT id, to_id FROM messages WHERE reply_to = ? AND id != ? " +
            "AND state != 'dropped' " +
            `AND from_id NOT IN (${own.map(() => "?").join(", ")})`,
        )
        .all(asked.id, answer.id, ...own) as { id: string; to_id: string }[]
    ).find((m) => this.reaches(m.to_id, asked.from_id))
    if (other)
      this.db
        .query("UPDATE messages SET answer_id = ? WHERE id = ?")
        .run(other.id, asked.id)
    else
      this.db
        .query(
          "UPDATE messages SET answer_id = NULL, answer_done = NULL " +
            "WHERE id = ?",
        )
        .run(asked.id)
  }

  // Whether it was open.
  end(message: string): boolean {
    return (
      this.db
        .query(
          "UPDATE messages SET answer_done = ? WHERE id = ? " +
            "AND answer_by > 0 AND answer_done IS NULL",
        )
        .run(this.now(), message).changes > 0
    )
  }

  /*
   * What the receivers of a send still wait for from its sender (1.8.1):
   * the messages of theirs that asked it for an answer by a set time, and
   * that this send did not answer. One message answers one question: who
   * writes to several askers at once, or without reply_to, learns here who
   * still waits. The nearest first, three at most. Only what the sender was
   * given: a question that still waits for it is none that it left open
   * (the owner has one in the Inbox at once).
   */
  asked(from: string, to: string[]): OpenAnswer[] {
    if (!to.length) return []
    const own = ownIds(this.db, from)
    // (as in status: what an earlier holder of its ID was asked is not its)
    const since =
      (
        this.db
          .query("SELECT registered_at FROM agents WHERE id = ?")
          .get(from) as { registered_at: number } | null
      )?.registered_at ?? 0
    const marks = (n: number) => Array(n).fill("?").join(", ")
    return (
      this.db
        .query(
          `SELECT id, from_id, subject, answer_by
           FROM messages INDEXED BY messages_answer
           WHERE answer_by > 0 AND answer_done IS NULL
             AND to_id IN (${marks(own.length)})
             AND from_id IN (${marks(to.length)}) AND created_at >= ?
             AND (state = 'processed' OR to_id = 'owner')
           ORDER BY answer_by, rowid LIMIT ${ASKED}`,
        )
        .all(...own, ...to, since) as any[]
    ).map((r) => ({
      id: r.id,
      from: r.from_id,
      subject: r.subject,
      by: new Date(r.answer_by).toISOString(),
    }))
  }

  /*
   * An agent unregistered (1.8.1): it waits for no answer any more. Seen
   * live: a run that had ended still stood in its receiver's status, and
   * "no answer" was recorded for it a minute later, told to nobody.
   */
  gone(agent: string) {
    // (also under an ID that it had before: a wait that came back after
    // its rename has the old one)
    const own = ownIds(this.db, agent)
    const open = this.db
      .query(
        "SELECT id, to_id FROM messages INDEXED BY messages_answer " +
          "WHERE answer_by > 0 AND answer_done IS NULL " +
          `AND from_id IN (${own.map(() => "?").join(", ")})`,
      )
      .all(...own) as { id: string; to_id: string }[]
    for (const m of open)
      if (this.end(m.id))
        this.ended(agent, m.id, m.to_id, "its sender unregistered")
  }

  // The history's word that a sender waits for an answer no more (1.8.1:
  // nothing said it of a message that was delivered).
  ended(agent: string, id: string, to: string, why: string) {
    this.history.record("message.wait_ended", {
      agent: agent === "owner" ? null : agent,
      data: { id, to, why },
    })
  }

  // What an agent waits for, and what others wait for from it.
  of(agent: string): { mine: OpenAnswer[]; others: OpenAnswer[] } | null {
    const own = ownIds(this.db, agent)
    const open = (side: "from_id" | "to_id") =>
      this.db.query(openSql(side, own.length)).all(...own, agent) as any[]
    const view = (r: any, who: object): OpenAnswer => ({
      id: r.id,
      ...who,
      subject: r.subject,
      by: new Date(r.answer_by).toISOString(),
    })
    const mine = open("from_id").map((r) => view(r, { to: r.to_id }))
    const others = open("to_id").map((r) => view(r, { from: r.from_id }))
    return mine.length || others.length ? { mine, others } : null
  }

  // Whether an agent waits for an answer (a job's run is not over then).
  waits(agent: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM messages INDEXED BY messages_answer " +
          "WHERE answer_by > 0 AND answer_done IS NULL AND from_id = ? " +
          "LIMIT 1",
      )
      .get(agent)
  }

  tick() {
    const now = this.now()
    const due = this.db
      .query(
        "SELECT * FROM messages WHERE answer_by > 0 AND answer_done IS NULL " +
          "AND answer_by <= ? ORDER BY rowid",
      )
      .all(now) as any[]
    const sends = new Map<string, any[]>()
    for (const row of due) {
      this.end(row.id)
      // (another server's message: that server tells its sender)
      if (parseAddress(row.from_id)) continue
      sends.set(row.send_id, [...(sends.get(row.send_id) ?? []), row])
    }
    for (const rows of sends.values()) this.none(rows, now)
    for (const row of this.db
      .query(
        "SELECT * FROM messages WHERE answer_by > 0 AND answer_done IS NULL " +
          "AND remind = 1 AND reminded IS NULL AND to_id != 'owner'",
      )
      .all() as any[])
      this.remind(row, now)
  }

  // An ID as it is now, if it is still the agent's that had it at `since`.
  private registered(id: string, since: number): string | undefined {
    const has = (x: string) =>
      !!this.db
        .query("SELECT 1 FROM agents WHERE id = ? AND registered_at <= ?")
        .get(x, since)
    if (has(id)) return id
    const now = aliasOf(this.db, id)
    return now && has(now) ? now : undefined
  }

  // Nobody answered these copies of one send.
  private none(rows: any[], now: number) {
    const first = rows[0]
    const all = (
      this.db
        .query("SELECT COUNT(*) AS n FROM messages WHERE send_id = ?")
        .get(first.send_id) as { n: number }
    ).n
    const who =
      all === 1 ? String(first.to_id) : `${rows.length} of ${all} recipients`
    const by = this.hour(first.answer_by, now)
    const what = first.subject ? `, subject "${first.subject}",` : ""
    const each = rows.map((r) => {
      const read =
        r.state === "processed"
          ? parseAddress(r.to_id)
            ? "handed to its server"
            : r.to_id === "owner"
              ? "it is closed in the Inbox"
              : `it read it at ${this.hour(r.processed_at, now)}`
          : r.state === "dropped"
            ? "it was dropped unread"
            : parseAddress(r.to_id)
              ? "it was not handed to its server yet"
              : "it has not read it yet"
      const gone =
        r.to_id !== "owner" &&
        !parseAddress(r.to_id) &&
        !this.registered(r.to_id, r.created_at)
      const minutes = Math.floor((now - r.created_at) / 60_000)
      return (
        `${r.to_id} (sent ${this.hour(r.created_at, now)}, ` +
        `${formatDuration(minutes * 60_000)} ago; ` +
        `${gone ? "it is not registered any more; " : ""}${read}` +
        `${this.instead(r, now)})`
      )
    })
    const text =
      rows.length === 1
        ? `No answer came by ${by} to your message ${first.id}${what} to ` +
          `${each[0]}.`
        : `These did not answer your message${what} by ${by}:\n` +
          rows.map((r, n) => `- ${r.id} to ${each[n]}`).join("\n")
    this.history.record("message.no_answer", {
      agent: first.from_id === "owner" ? null : first.from_id,
      data: { send: first.send_id, to: rows.map((r) => r.to_id) },
    })
    if (first.from_id === "owner")
      return void this.inbox().open("alert", {
        title: `No answer from ${who}`,
        body: text,
      })
    const sender = this.registered(first.from_id, first.created_at)
    if (sender) this.notice(sender, `no answer from ${who}`, text)
  }

  /*
   * What the receiver sent the asker meanwhile, without that reply_to
   * (1.8.1): it may be the answer, and the asker sees so at once. Not what
   * counted as the answer to another question of the asker's, and nothing
   * from before the question.
   */
  private instead(r: any, now: number): string {
    const marks = (n: number) => Array(n).fill("?").join(", ")
    const from = ownIds(this.db, r.to_id)
    const to = ownIds(this.db, r.from_id)
    const sent = this.db
      .query(
        `SELECT m.id, m.created_at FROM messages m
         WHERE m.from_id IN (${marks(from.length)})
           AND m.to_id IN (${marks(to.length)})
           AND m.created_at >= ? AND m.state != 'dropped'
           AND m.rowid > (SELECT rowid FROM messages WHERE id = ?)
           AND NOT EXISTS (SELECT 1 FROM messages q
                           WHERE q.id = m.reply_to AND q.answer_id = m.id)
         ORDER BY m.created_at DESC, m.rowid DESC`,
      )
      .all(...from, ...to, r.created_at, r.id) as {
      id: string
      created_at: number
    }[]
    const last = sent[0]
    if (!last) return ""
    const at = this.hour(last.created_at, now)
    return sent.length === 1
      ? `; it sent you ${last.id} at ${at} without reply_to=${r.id}: that ` +
          "may be its answer"
      : `; it sent you ${sent.length} messages since without ` +
          `reply_to=${r.id}, the last ${last.id} at ${at}: one may be its ` +
          "answer"
  }

  private remind(row: any, now: number) {
    const before = Math.min(REMIND_MS, (row.answer_by - row.created_at) / 4)
    if (now < row.answer_by - before) return
    const to = this.registered(row.to_id, row.created_at)
    // (one that it reads only now says the hour itself)
    if (row.state === "processed" && row.processed_at > row.answer_by - before)
      return this.reminded(row.id, now)
    if (row.state !== "processed" || !to) return
    this.reminded(row.id, now)
    this.notice(
      to,
      `answer due ${this.hour(row.answer_by)}`,
      `Message ${row.id} from ` +
        (row.from_id === "owner" ? "the owner" : `agent ${row.from_id}`) +
        (row.subject ? `, subject "${row.subject}",` : "") +
        ` asks for an answer by ${this.hour(row.answer_by)}. If you have not ` +
        `answered it: autocode_message action=send to=${row.from_id} ` +
        `reply_to=${row.id}.`,
    )
  }

  private reminded(id: string, now: number) {
    this.db.query("UPDATE messages SET reminded = ? WHERE id = ?").run(now, id)
  }
}
