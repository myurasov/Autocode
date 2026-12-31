/*
 * Messages and the owner's inbox (spec, Messages; Owner Controls): sending to
 * one agent, a pattern or a list (one copy each, never to the sender), to and
 * from the owner, text only (the owner, 2026-11-07); each copy's state: queued,
 * then processed however it got there (the owner, 2026-11-09: one state;
 * 2026-11-10: processed, no longer read; processed_via prompt, steer, read,
 * wait or inbox), or dropped (its agent unregistered first); a copy for an
 * agent of a linked server (1.2.0: SERVER/AGENT) is handed to that server,
 * processed via link, and one from there is filed from SERVER/AGENT; the
 * agent's list, read and wait (filters from and reply_to,
 * Autocode's notices included; what they return is never injected);
 * Autocode's own notices (locks, asks sent to an agent, approvals' answers,
 * cost warnings, runs' results); the inbox of messages to the owner and
 * alerts, answered or closed (which reads the owner's copy).
 */

import type { Database } from "bun:sqlite"
import {
  AutocodeError,
  addressOf,
  buffersFrom,
  checkId,
  isReservedId,
  matchesGlob,
  matchesPattern,
  onlyFields,
  parseAddress,
  parsePattern,
} from "@autocode/shared"
import type { Answers } from "./answers.ts"
import type { History } from "./history.ts"
import {
  type HandOver,
  LINK_HOURLY,
  type Outgoing,
  SEND_WAIT_MS,
} from "./links.ts"
import { aliasOf, ownIds } from "./rename.ts"

export const MAX_MESSAGE = 32_000
// One read takes messages up to this much text together (one always fits).
export const READ_LIMIT = 32_000
// A wait ends before the HTTP server's idle limit (255 s); callers wait again.
export const MAX_WAIT_SECONDS = 240

// How a copy came to be read (the owner, 2026-11-09); `link`: handed to
// another server (1.2.0).
export type ProcessedVia =
  | "prompt"
  | "steer"
  | "read"
  | "wait"
  | "inbox"
  | "link"

// What the messages ask of the links between servers (1.2.0).
export interface Linked {
  // this server's own ID
  own: string
  has(server: string): boolean
  // a copy waits for a server, from now on; when it expires
  wait(id: string, server: string): number
  // a copy that waits is handed over now, if its link is free: how its
  // first try went, by `deadline` (real time) at the latest
  send(server: string, id: string, deadline: number): Promise<HandOver>
  // a copy that waits, and is not on its way now, waits no more
  withdraw(id: string): boolean
  overLimit(server: string): boolean
}

const MESSAGE_ID = /^m_[0-9a-f]{20}$/
const SEND_ID = /^s_[0-9a-f]{20}$/

// What the agent's list, read and wait take: one message, or a sender and the
// message they answer.
export interface ReadFilter {
  id?: string
  from?: string
  reply_to?: string
}
// How much of a text message the owner's list shows (200: the owner,
// 2026-11-03).
export const PREVIEW = 200
const MAX_SUBJECT = 500

const iso = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString()

function randomId(prefix: string): string {
  return `${prefix}${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`
}

export interface MessageView {
  id: string
  send_id: string
  from: string
  to: string
  subject: string
  reply_to: string | null
  size: number
  state: string
  created_at: string
  processed_at: string | null
  processed_via: ProcessedVia | null
  report: boolean
  // not urgent (1.7.0)
  buffered?: true
  // when its sender wants an answer, while none has come (1.7.0)
  answer_by?: string
  text?: string
}

// What a send says beside its text and its recipients.
interface Fields {
  subject: string
  content: string
  replyTo: string | null
  // not urgent, urgent, or as the receiver's rule has it (1.7.0)
  buffer?: boolean
  answerBy: number | null
  remind: boolean
}

export function messageView(row: any, body = false): MessageView {
  return {
    id: row.id,
    send_id: row.send_id,
    from: row.from_id,
    to: row.to_id,
    subject: row.subject,
    reply_to: row.reply_to ?? null,
    size: row.size,
    state: row.state,
    created_at: iso(row.created_at)!,
    processed_at: iso(row.processed_at),
    processed_via: row.processed_via ?? null,
    // to the owner, marked as a report: it needs no answer (1.1.0)
    report: !!row.report,
    // (one for a linked server's agent is kept there, if at all)
    ...(row.buffered > 0 && !parseAddress(row.to_id)
      ? { buffered: true as const }
      : {}),
    ...(row.answer_by && !row.answer_done
      ? { answer_by: iso(row.answer_by)! }
      : {}),
    ...(body ? { text: row.body } : {}),
  }
}

/*
 * A prompt that Autocode put into a session's running turn (a steer) and
 * that OpenCode has not delivered yet (1.6.5): whose it was, its host, its
 * header, when it was sent (the server's clock), and when it first ended
 * a wait (real time).
 */
interface OnWay {
  agent: string
  host: string
  header: string[]
  at: number
  said?: number
  // it carries a wake (1.9.0)
  wake?: boolean
}

// How a wait says the forced compaction that is on its way.
const COMPACTION_COMING = "a compaction of this session"
/*
 * For so long after it first ended a wait, what is on its way ends another
 * (the review before 1.6.5): the waits of one step begin together, and each
 * of them would hold it back. Later ones wait: a delivery report that was
 * lost costs a few early returns in two seconds, never a loop.
 */
const SAID_GRACE_MS = 2000
// One whose delivery was never reported goes after a day.
const ON_WAY_KEPT_MS = 24 * 60 * 60_000

// A send's copy for one of this server's recipients, as its answer has it.
interface Copy {
  id: string
  to: string
  // not urgent: it comes by then (1.7.0)
  kept_until?: string
  answer_by?: string
}

export class Messages {
  // Calls waiting for an agent's messages (its wait), by agent.
  private readonly waiters = new Map<string, Set<() => void>>()
  private closed = false
  /*
   * What is on its way into each session's running turn (1.6.5; the owner,
   * 2026-12-22: "implement, cut a release"), by session and injection. By
   * session, not by agent: an agent that is renamed in mid-turn keeps it
   * (the review before 1.6.5). In memory only: after a restart no steered
   * prompt counts as on its way, and a wait behaves as before 1.6.5.
   */
  private readonly onWay = new Map<string, Map<string, OnWay>>()
  // when each agent's forced compaction first ended a wait (real time)
  private readonly compactionSaid = new Map<string, number>()

  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly now: () => number,
    // A copy for an agent: the injection queue announces it.
    private readonly announce: (agent: string, message: string) => void,
    private readonly inbox: () => Inbox,
    private readonly links: () => Linked,
    private readonly answers: () => Answers,
    // how the receiver takes messages that are not urgent (1.7.0): how long
    // they are kept at most, and whose are
    private readonly buffer: (agent: string) => { every: number; from: string },
  ) {}

  /*
   * Whether a message to an agent is kept for a while (1.7.0): marked as
   * not urgent, or by the receiver's rule for its sender. Not one that wants
   * an answer by a set time, nor the answer that is waited for, whatever
   * it says.
   */
  private keeps(to: string, from: string, f: Fields): boolean {
    if (to === "owner" || parseAddress(to) || f.answerBy) return false
    const answer = this.answers().isAnswer(f.replyTo, from, to)
    if (answer === "open") return false
    const { every, from: rule } = this.buffer(to)
    if (every <= 0) return false
    if (f.buffer !== undefined) return f.buffer
    // (nor is a further or a late answer kept by the rule)
    return !answer && from !== "owner" && buffersFrom(rule, from)
  }

  // What a message's head says of the answer it asks for.
  deadline(row: any): string {
    return this.answers().head(row)
  }

  // An agent waits for no answer to a message of its own to the owner any
  // more; whether it did.
  waitsNoMore(message: string, by: string, why: string): boolean {
    if (!this.answers().end(message)) return false
    this.answers().ended(by, message, "owner", why)
    return true
  }

  // What an agent has of them, and when they come at the latest.
  kept(agent: string): { n: number; until: number } | null {
    const row = this.db
      .query(
        "SELECT COUNT(*) AS n, MIN(m.created_at) AS at FROM queue q " +
          "JOIN messages m ON m.id = q.message_id " +
          "WHERE q.agent_id = ? AND q.later = 1",
      )
      .get(agent) as { n: number; at: number | null }
    return row.n
      ? { n: row.n, until: row.at! + this.buffer(agent).every }
      : null
  }

  private registered(): string[] {
    return (
      this.db.query("SELECT id FROM agents ORDER BY id").all() as {
        id: string
      }[]
    ).map((r) => r.id)
  }

  /*
   * The recipients a sender's `to` names (refused when none), and the names of
   * a list that are left out (unknown, reserved, the sender).
   */
  private recipients(
    to: unknown,
    from: string,
  ): { to: string[]; skipped: string[]; renamed: Record<string, string> } {
    const parts =
      typeof to === "string"
        ? parsePattern(to)
        : Array.isArray(to) && to.every((t) => typeof t === "string")
          ? parsePattern(to as string[])
          : undefined
    if (!parts?.length)
      throw new AutocodeError(
        "bad_request",
        "to must be an agent ID, a pattern or a list",
      )
    const agents = this.registered()
    const out = new Set<string>()
    const skipped = new Set<string>()
    // old IDs of renamed agents, and where they forward to (1.1.0)
    const renamed: Record<string, string> = {}
    for (let part of parts) {
      if (part === "owner") {
        if (from !== "owner") out.add("owner")
        continue
      }
      if (part.includes("*")) {
        for (const id of agents)
          if (id !== from && matchesPattern([part], id)) out.add(id)
        continue
      }
      checkId(part, "recipient")
      // an agent that was renamed: its old ID, by itself, forwards
      const alias = agents.includes(part) ? undefined : aliasOf(this.db, part)
      if (alias && agents.includes(alias)) {
        renamed[part] = alias
        part = alias
      }
      if (isReservedId(part) || part === from || !agents.includes(part)) {
        if (parts.length === 1)
          throw new AutocodeError(
            "no_recipient",
            part === from
              ? "an agent does not message itself"
              : `no agent ${part} is registered`,
            404,
          )
        skipped.add(part)
        continue
      }
      out.add(part)
    }
    if (!out.size)
      throw new AutocodeError(
        "no_recipient",
        `no registered agent matches ${parts.join(",")}`,
        404,
      )
    return { to: [...out].sort(), skipped: [...skipped].sort(), renamed }
  }

  // A subject and a text, as a message takes them.
  private content(subjectIn: unknown, text: unknown) {
    const subject = subjectIn ?? ""
    if (
      typeof subject !== "string" ||
      subject.length > MAX_SUBJECT ||
      [...subject].some((ch) => ch.charCodeAt(0) < 32 || ch === "\u007f")
    )
      throw new AutocodeError(
        "bad_request",
        `a subject is one line of at most ${MAX_SUBJECT} characters`,
      )
    if (typeof text !== "string" || !text.length)
      throw new AutocodeError("bad_request", "a message needs text")
    if (text.length > MAX_MESSAGE)
      throw new AutocodeError(
        "too_large",
        `a message is at most ${MAX_MESSAGE} characters; this one is ` +
          `${text.length}`,
      )
    return { subject, content: text }
  }

  // A send's fields but its `to`, checked.
  private fields(from: string, body: any) {
    if (!body || typeof body !== "object")
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, [
      "to",
      "subject",
      "text",
      "reply_to",
      "report",
      "buffer",
      "answer_by",
      "remind",
      "replaces",
    ])
    for (const flag of ["report", "buffer", "remind"])
      if (body[flag] !== undefined && typeof body[flag] !== "boolean")
        throw new AutocodeError("bad_request", `${flag} is true or false`)
    const answerBy = this.answers().parse(body.answer_by)
    if (answerBy && body.buffer)
      throw new AutocodeError(
        "bad_request",
        "a message that wants an answer by a set time is urgent: buffer does " +
          "not go with answer_by",
      )
    if (body.remind && !answerBy)
      throw new AutocodeError("bad_request", "remind goes with answer_by")
    const { subject, content } = this.content(body.subject, body.text)
    let replyTo: string | null = null
    if (body.reply_to !== undefined && body.reply_to !== null) {
      replyTo = String(body.reply_to)
      // only a message the sender sent or got, under an old ID of its
      // own too (after a rename, what was read keeps the old ID)
      const own = ownIds(this.db, from)
      const marks = own.map(() => "?").join(", ")
      if (
        !this.db
          .query(
            "SELECT 1 FROM messages WHERE id = ? " +
              `AND (from_id IN (${marks}) OR to_id IN (${marks}))`,
          )
          .get(replyTo, ...own, ...own)
      )
        throw new AutocodeError("no_message", `no message ${replyTo}`, 404)
    }
    // a report (1.1.0) is the owner's copy: it needs no answer
    return {
      subject,
      content,
      replyTo,
      report: body.report === true,
      buffer: body.buffer as boolean | undefined,
      answerBy,
      remind: body.remind === true,
    }
  }

  private static readonly REPORT =
    "report marks a message to the owner: send it to owner"

  // A send's copies for this server's recipients: stored and announced.
  private copies(
    from: string,
    f: Fields,
    report: boolean,
    to: string[],
    sendId: string,
    toSpec: string,
  ): Copy[] {
    const now = this.now()
    const insert = this.db.prepare(
      `INSERT INTO messages (id, send_id, from_id, to_id, to_spec, subject,
         reply_to, body, size, created_at, report, buffered, answer_by, remind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const messages: Copy[] = []
    this.db.transaction(() => {
      for (const recipient of to) {
        const id = randomId("m_")
        const keep = this.keeps(recipient, from, f)
        insert.run(
          id,
          sendId,
          from,
          recipient,
          toSpec,
          f.subject,
          f.replyTo,
          f.content,
          f.content.length,
          now,
          report && recipient === "owner" ? 1 : 0,
          keep ? 1 : 0,
          f.answerBy,
          f.remind ? 1 : 0,
        )
        messages.push({
          id,
          to: recipient,
          ...(f.answerBy ? { answer_by: iso(f.answerBy)! } : {}),
        })
      }
      if (f.replyTo)
        for (const m of messages)
          this.answers().answered(f.replyTo, from, m.to, m.id)
    })()
    for (const m of messages) {
      // the owner's copy is read once its inbox item is answered or closed
      if (m.to === "owner")
        this.inbox().open("message", {
          agent: from,
          message: m.id,
          title:
            `${report ? "Report" : "Message"} from ${from}` +
            (f.subject ? `: "${f.subject}"` : ""),
          body: f.content,
          report,
        })
      else {
        this.announce(m.to, m.id)
        this.wake(m.to)
        // (with those that are kept already: when they come at the latest)
        const kept = this.row(m.id).buffered && this.kept(m.to)
        if (kept) m.kept_until = iso(kept.until)!
      }
    }
    return messages
  }

  // A message that the agent (or the owner) sent, by its ID.
  private own(from: string, id: unknown): any {
    const own = ownIds(this.db, from)
    const row =
      typeof id === "string"
        ? this.db
            .query(
              "SELECT * FROM messages WHERE id = ? " +
                `AND from_id IN (${own.map(() => "?").join(", ")})`,
            )
            .get(id, ...own)
        : null
    if (!row)
      throw new AutocodeError("no_message", `no message ${id} of yours`, 404)
    return row
  }

  /*
   * One of the sender's own messages that still waits here for its receiver,
   * or for its link, is dropped (1.7.0). false: it was delivered, or it is on
   * its way to another server now.
   */
  private drop(row: any, by: string, why: string): boolean {
    if (row.to_id === "owner") return false
    if (parseAddress(row.to_id) && !this.links().withdraw(row.id)) return false
    const done =
      this.db
        .query(
          "UPDATE messages SET state = 'dropped' " +
            "WHERE id = ? AND state = 'queued'",
        )
        .run(row.id).changes > 0
    if (!done) return false
    this.db.query("DELETE FROM queue WHERE message_id = ?").run(row.id)
    this.answers().unanswered(row)
    this.history.record("message.dropped", {
      agent: row.to_id,
      data: { id: row.id, from: row.from_id, by, why },
    })
    return true
  }

  /*
   * The sender's close of a message to an agent (1.7.0): one that still
   * waits is taken back; with one that was delivered, the wait for its
   * answer ends. null: no message of that ID from it to an agent.
   */
  takeBack(from: string, id: string, why: string) {
    let row: any
    try {
      row = this.own(from, id)
    } catch {
      return null
    }
    // (an item of the Inbox, which ends it too: Inbox.closeOwn)
    if (row.to_id === "owner") return null
    const taken = this.drop(row, from, why)
    const ended = this.answers().end(id)
    // (one that was taken back unread is said as dropped)
    if (ended && !taken) this.answers().ended(from, id, row.to_id, why)
    if (!taken && !ended)
      throw new AutocodeError(
        "closed",
        row.state === "dropped"
          ? `${id} was taken back or dropped already`
          : row.state === "queued"
            ? `${id} is on its way to ${row.to_id} right now`
            : `${id} was delivered to ${row.to_id} already, and no answer ` +
              "to it is waited for",
        409,
      )
    return {
      message: messageView(this.row(id)),
      taken_back: taken,
      ...(ended ? { deadline_ended: true } : {}),
    }
  }

  /*
   * What a send says of answers (1.8.1): the question that it answered, if
   * one waited for it, and what its receivers still wait for from its
   * sender.
   */
  private asked(from: string, f: Fields, copies: Copy[]) {
    const ids = copies.map((m) => m.id)
    const asked = this.answers().asked(
      from,
      copies.map((m) => m.to),
    )
    return {
      ...(this.answers().counted(f.replyTo, ids)
        ? { answered: f.replyTo! }
        : {}),
      ...(asked.length ? { asked } : {}),
    }
  }

  // A send in place of an earlier one (1.7.0): that one, to the same agent,
  // and nothing of it is waited for any more.
  private replaced(from: string, id: unknown, to: string[], spec: string) {
    if (id === undefined || id === null) return undefined
    const row = this.own(from, id)
    if (to.length !== 1 || spec.includes("*") || spec.includes(","))
      throw new AutocodeError(
        "bad_request",
        "replaces goes with a message to one agent",
      )
    if (!ownIds(this.db, to[0]!).includes(row.to_id))
      throw new AutocodeError(
        "bad_request",
        `${row.id} went to ${row.to_id}: replaces goes with a message to it`,
      )
    const taken = this.drop(row, from, "replaced by its sender")
    if (this.answers().end(row.id) && !taken)
      this.answers().ended(from, row.id, row.to_id, "replaced by its sender")
    return {
      id: row.id as string,
      taken_back: taken,
      ...(taken ? {} : { state: this.row(row.id).state as string }),
    }
  }

  send(from: string, body: any) {
    const f = this.fields(from, body)
    const { to, skipped, renamed } = this.recipients(body.to, from)
    if (f.report && !to.includes("owner"))
      throw new AutocodeError("bad_request", Messages.REPORT)
    const sendId = randomId("s_")
    const toSpec = Array.isArray(body.to) ? body.to.join(",") : String(body.to)
    const replaced = this.replaced(from, body.replaces, to, toSpec)
    const messages = this.copies(from, f, f.report, to, sendId, toSpec)
    this.history.record("message.sent", {
      agent: from === "owner" ? null : from,
      data: {
        send: sendId,
        from,
        to: toSpec,
        recipients: to,
        size: f.content.length,
      },
    })
    return {
      send_id: sendId,
      recipients: to,
      skipped,
      messages,
      ...this.asked(from, f, messages),
      ...(replaced ? { replaced } : {}),
      // old IDs that forwarded to renamed agents (1.1.0)
      ...(Object.keys(renamed).length ? { renamed } : {}),
    }
  }

  /*
   * A send that may name agents of linked servers, as SERVER/AGENT (1.2.0).
   * This server's own copies are made first. Each copy for another server
   * is stored, queued and in its link's outbox, and then handed over: taken
   * (processed via link), refused (not kept: the send's error when it is
   * the only recipient, else left out with the reason), or not handed over
   * within the send's wait (it stays queued; the link tries again and
   * tells the sender if it gives up).
   */
  async sendAny(from: string, body: any) {
    const links = this.links()
    const given = body?.to
    const items: string[] | undefined =
      typeof given === "string"
        ? given.split(",").map((s) => s.trim())
        : Array.isArray(given) && given.every((x) => typeof x === "string")
          ? given.map((s) => s.trim())
          : undefined
    const local: string[] = []
    const remote: { text: string; server: string; agent: string }[] = []
    for (const item of items ?? []) {
      const address = parseAddress(item)
      // this server's own name: the local agent
      if (!address) local.push(item)
      else if (address.server === links.own) local.push(address.agent)
      else if (
        !remote.some(
          (r) => r.server === address.server && r.agent === address.agent,
        )
      )
        remote.push({
          text: addressOf(address.server, address.agent),
          ...address,
        })
    }
    if (!items || !remote.length)
      return this.send(
        from,
        items?.some((item) => item.includes("/"))
          ? { ...body, to: local }
          : body,
      )
    const f = this.fields(from, body)
    if (body.replaces !== undefined && body.replaces !== null)
      throw new AutocodeError(
        "bad_request",
        "replaces goes with a message to one agent of this server",
      )
    if (from === "owner")
      throw new AutocodeError(
        "bad_request",
        "the owner writes to another server's agents on that server, not " +
          "through a link",
      )
    let here: {
      to: string[]
      skipped: string[]
      renamed: Record<string, string>
    } = { to: [], skipped: [], renamed: {} }
    if (local.length)
      try {
        here = this.recipients(local, from)
      } catch (err) {
        // nobody here: the linked servers' agents may still take it
        if (!(err instanceof AutocodeError) || err.code !== "no_recipient")
          throw err
        here.skipped = [...local].sort()
      }
    if (f.report && !here.to.includes("owner"))
      throw new AutocodeError("bad_request", Messages.REPORT)
    // one recipient in all: its refusal is the send's error
    const single = !local.length && remote.length === 1
    const sendId = randomId("s_")
    const toSpec = items.join(",")
    const now = this.now()
    /*
     * This server's own copies first: nothing of theirs depends on the
     * other servers, and what was resolved above is true now (an agent may
     * unregister while another server is asked).
     */
    const own = this.copies(from, f, f.report, here.to, sendId, toSpec)
    const noLink = (server: string) =>
      `no link to server ${server}; the owner adds one with autocode link add`
    if (single && !links.has(remote[0]!.server))
      throw new AutocodeError("no_link", noLink(remote[0]!.server), 404)
    /*
     * Each copy for another server is stored first, queued and in its
     * link's outbox, then handed over: a server that stops in the middle
     * still has it. The servers are asked side by side, each one's copies
     * in their order, and all of them within one wait.
     */
    const deadline = Date.now() + SEND_WAIT_MS
    const insert = this.db.prepare(
      `INSERT INTO messages (id, send_id, from_id, to_id, to_spec, subject,
         reply_to, body, size, state, created_at, buffered, answer_by, remind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
    )
    type Outcome =
      | { r: (typeof remote)[number]; refused: string }
      | {
          r: (typeof remote)[number]
          id: string
          until: number
          result: HandOver
        }
    // (it never throws: one server's trouble does not undo what went to
    // another, and the send's history stays whole)
    const handOver = async (r: (typeof remote)[number]): Promise<Outcome> => {
      if (!links.has(r.server)) return { r, refused: noLink(r.server) }
      const id = randomId("m_")
      let until: number
      try {
        until = this.store(insert, id, r, {
          sendId,
          from,
          toSpec,
          f,
          now,
        })
      } catch (err) {
        return { r, refused: `not stored: ${(err as Error).message}` }
      }
      try {
        const result = await links.send(r.server, id, deadline)
        return { r, id, until, result }
      } catch (err) {
        // stored, and in the outbox: the link's pass tries it
        const reason = (err as Error).message
        return { r, id, until, result: { state: "waiting", reason } }
      }
    }
    const servers = [...new Set(remote.map((r) => r.server))]
    const outcomes = (
      await Promise.all(
        servers.map(async (server) => {
          const out: Outcome[] = []
          for (const r of remote.filter((x) => x.server === server))
            out.push(await handOver(r))
          return out
        }),
      )
    ).flat()
    const sent: Copy[] = []
    // (until when an answer is waited for: 1.7.0)
    const by = f.answerBy ? { answer_by: iso(f.answerBy)! } : {}
    const forwarded: { id: string; to: string; server: string }[] = []
    const refused: { to: string; reason: string }[] = []
    const waiting: { id: string; to: string; until: string; reason: string }[] =
      []
    const renamed = { ...here.renamed }
    // in the order they were named
    for (const r of remote) {
      const o = outcomes.find((x) => x.r === r)!
      if ("refused" in o) {
        refused.push({ to: r.text, reason: o.refused })
        continue
      }
      if (o.result.state === "refused") {
        if (single)
          throw new AutocodeError(
            o.result.code,
            o.result.message,
            o.result.status,
          )
        refused.push({ to: r.text, reason: o.result.message })
        continue
      }
      if (o.result.state === "taken") {
        // the agent's ID there, when it was renamed
        const to = addressOf(r.server, o.result.to)
        if (to !== r.text) renamed[r.text] = to
        forwarded.push({ id: o.id, to, server: r.server })
        sent.push({ id: o.id, to, ...by })
        continue
      }
      waiting.push({
        id: o.id,
        to: r.text,
        until: iso(o.until)!,
        reason: o.result.reason,
      })
      sent.push({ id: o.id, to: r.text, ...by })
    }
    if (!own.length && !sent.length)
      throw new AutocodeError(
        "no_recipient",
        refused.length
          ? `nothing was sent: ${refused
              .map((x) => `${x.to} (${x.reason})`)
              .join("; ")}`
          : `no registered agent matches ${toSpec}`,
        404,
      )
    // in the order of the recipients: an ID stands where its recipient does
    const messages = [...sent, ...own].sort((x, y) =>
      x.to < y.to ? -1 : x.to > y.to ? 1 : 0,
    )
    const recipients = messages.map((m) => m.to)
    this.history.record("message.sent", {
      agent: from,
      data: {
        send: sendId,
        from,
        to: toSpec,
        recipients,
        size: f.content.length,
      },
    })
    for (const m of forwarded)
      this.history.record("message.forwarded", {
        agent: from,
        data: { id: m.id, to: m.to, server: m.server },
      })
    return {
      send_id: sendId,
      recipients,
      skipped: here.skipped,
      messages,
      ...this.asked(from, f, messages),
      ...(Object.keys(renamed).length ? { renamed } : {}),
      // left out, and why; and what waits for its server (1.2.0)
      ...(refused.length ? { refused } : {}),
      ...(waiting.length ? { waiting } : {}),
    }
  }

  // A copy for another server: a queued message and its place in the
  // link's outbox, together; returns when it expires.
  private store(
    insert: ReturnType<Database["prepare"]>,
    id: string,
    r: { text: string; server: string },
    of: {
      sendId: string
      from: string
      toSpec: string
      f: Fields
      now: number
    },
  ): number {
    return this.db.transaction(() => {
      insert.run(
        id,
        of.sendId,
        of.from,
        r.text,
        of.toSpec,
        of.f.subject,
        of.f.replyTo,
        of.f.content,
        of.f.content.length,
        of.now,
        // (whether it is kept there is the other server's: its receiver's
        // settings)
        of.f.buffer === undefined ? 0 : of.f.buffer ? 1 : -1,
        of.f.answerBy,
        of.f.remind ? 1 : 0,
      )
      if (of.f.replyTo)
        this.answers().answered(of.f.replyTo, of.from, r.text, id)
      return this.links().wait(id, r.server)
    })()
  }

  /*
   * A linked server hands a message over (1.2.0): filed under its own ID,
   * from SERVER/AGENT, and announced like any agent's message. The same ID
   * again is taken as done: the first answer was lost.
   */
  receive(server: string, body: any): { status: number; body: unknown } {
    const own = this.links().own
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, ["from_server", "to_server", "message"])
    if (body.from_server !== server)
      throw new AutocodeError(
        "forbidden",
        `this link token is server ${server}'s, not ` +
          `${String(body.from_server)}'s`,
        403,
      )
    if (body.to_server !== own)
      throw new AutocodeError(
        "wrong_server",
        `this server is ${own}, not ${String(body.to_server)}`,
        409,
      )
    const m = body.message
    if (!m || typeof m !== "object" || Array.isArray(m))
      throw new AutocodeError("bad_request", "message must be an object")
    onlyFields(m, [
      "id",
      "send_id",
      "from",
      "to",
      "subject",
      "text",
      "reply_to",
      "buffer",
      "answer_by",
      "remind",
    ])
    for (const flag of ["buffer", "remind"])
      if (m[flag] !== undefined && typeof m[flag] !== "boolean")
        throw new AutocodeError("bad_request", `${flag} is true or false`)
    const answerBy = this.answers().handed(m.answer_by)
    if (typeof m.id !== "string" || !MESSAGE_ID.test(m.id))
      throw new AutocodeError(
        "bad_request",
        "a message's ID is m_ and 20 hex digits",
      )
    if (
      m.send_id !== undefined &&
      (typeof m.send_id !== "string" || !SEND_ID.test(m.send_id))
    )
      throw new AutocodeError(
        "bad_request",
        "a send's ID is s_ and 20 hex digits",
      )
    const sender = checkId(m.from, "sender")
    if (isReservedId(sender))
      throw new AutocodeError("bad_id", `${sender} is no agent's ID`)
    const named = checkId(m.to, "recipient")
    const { subject, content } = this.content(m.subject, m.text)
    if (
      m.reply_to !== undefined &&
      m.reply_to !== null &&
      (typeof m.reply_to !== "string" || !MESSAGE_ID.test(m.reply_to))
    )
      throw new AutocodeError("bad_request", "reply_to is a message's ID")
    const from = addressOf(server, sender)
    const existing = this.db
      .query("SELECT from_id, to_id FROM messages WHERE id = ?")
      .get(m.id) as { from_id: string; to_id: string } | null
    if (existing) {
      if (existing.from_id !== from)
        throw new AutocodeError(
          "conflict",
          `a message ${m.id} exists already`,
          409,
        )
      return {
        status: 200,
        body: { id: m.id, to: existing.to_id, duplicate: true },
      }
    }
    if (this.links().overLimit(server))
      throw new AutocodeError(
        "too_many",
        `server ${server} sent ${LINK_HOURLY} messages in the last hour, ` +
          "the most a link takes; try later",
        429,
      )
    const agents = this.registered()
    // an agent that was renamed: its old ID forwards
    const alias = agents.includes(named) ? undefined : aliasOf(this.db, named)
    const to = alias && agents.includes(alias) ? alias : named
    if (isReservedId(to) || !agents.includes(to))
      throw new AutocodeError(
        "no_recipient",
        `no agent ${named} is registered on server ${own}`,
        404,
      )
    const f: Fields = {
      subject,
      content,
      replyTo: m.reply_to ?? null,
      buffer: m.buffer,
      answerBy,
      remind: m.remind === true,
    }
    this.db
      .query(
        `INSERT INTO messages (id, send_id, from_id, to_id, to_spec, subject,
           reply_to, body, size, created_at, buffered, answer_by, remind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        m.id,
        m.send_id ?? randomId("s_"),
        from,
        to,
        named,
        subject,
        m.reply_to ?? null,
        content,
        content.length,
        this.now(),
        this.keeps(to, from, f) ? 1 : 0,
        f.answerBy,
        f.remind ? 1 : 0,
      )
    if (f.replyTo) this.answers().answered(f.replyTo, from, to, m.id)
    this.announce(to, m.id)
    this.wake(to)
    this.history.record("message.received", {
      agent: to,
      data: { id: m.id, from, to, size: content.length },
    })
    return { status: 201, body: { id: m.id, to } }
  }

  // A copy that waits for a linked server, as it is handed over.
  outgoing(id: string): Outgoing | undefined {
    const row = this.row(id)
    if (row?.state !== "queued") return undefined
    const address = parseAddress(row.to_id)
    if (!address) return undefined
    return {
      id: row.id,
      send_id: row.send_id,
      from: row.from_id,
      to: address.agent,
      subject: row.subject,
      text: row.body,
      reply_to: row.reply_to ?? null,
      ...(row.buffered ? { buffer: row.buffered > 0 } : {}),
      ...(row.answer_by ? { answer_by: row.answer_by } : {}),
      ...(row.remind ? { remind: true } : {}),
    }
  }

  /*
   * A waiting copy was handed to its server (to: the agent's ID there).
   * `fresh`: its send still waits for it, and records it itself.
   */
  forwarded(id: string, server: string, to: string, fresh = false) {
    const row = this.row(id)
    if (!row) return
    const address = addressOf(server, to)
    const done =
      this.db
        .query(
          "UPDATE messages SET state = 'processed', processed_at = ?, " +
            "processed_via = 'link', to_id = ? " +
            "WHERE id = ? AND state = 'queued'",
        )
        .run(this.now(), address, id).changes > 0
    if (done && !fresh)
      this.history.record("message.forwarded", {
        agent: row.from_id,
        data: { id, to: address, server },
      })
  }

  // A copy that its send still waits for will not go: nothing is kept of
  // it, and the send says why.
  unsent(id: string) {
    const row = this.row(id)
    if (row) this.answers().unanswered(row)
    this.db
      .query("DELETE FROM messages WHERE id = ? AND state = 'queued'")
      .run(id)
  }

  /*
   * A waiting copy will not reach its server: refused there on a later
   * try, given up after 6 hours, or its link was removed. It is dropped,
   * and its sender, if it is still registered, is told.
   */
  failed(id: string, server: string, reason: string, expired: boolean) {
    const row = this.row(id)
    if (!row) return
    const done =
      this.db
        .query(
          "UPDATE messages SET state = 'dropped' " +
            "WHERE id = ? AND state = 'queued'",
        )
        .run(id).changes > 0
    if (!done) return
    // no answer to it comes, and it was none (1.7.0)
    this.answers().end(id)
    this.answers().unanswered(row)
    this.history.record("message.forward_failed", {
      agent: row.from_id,
      data: { id, to: row.to_id, server, reason, expired },
    })
    const agents = this.registered()
    const alias = agents.includes(row.from_id)
      ? row.from_id
      : aliasOf(this.db, row.from_id)
    if (!alias || !agents.includes(alias)) return
    this.notice(
      alias,
      "message not delivered",
      `Message ${id} to ${row.to_id}` +
        (row.subject ? `, subject "${row.subject}",` : "") +
        // the reason ends its own sentence, or gets a period
        ` was not delivered: ${reason.trimEnd()}` +
        (/[.!?]$/.test(reason.trimEnd()) ? "" : ".") +
        (expired ? " Autocode tried for 6 hours." : "") +
        " Send it again if it still matters.",
    )
  }

  /*
   * A notice from Autocode itself to an agent (a lock granted, expired,
   * released by the owner or its place in the queue taken away: tier 0c),
   * announced like any message.
   */
  notice(agent: string, subject: string, text: string): string {
    const id = randomId("m_")
    this.db
      .query(
        `INSERT INTO messages (id, send_id, from_id, to_id, to_spec, subject,
           body, size, created_at)
         VALUES (?, ?, 'autocode', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        randomId("s_"),
        agent,
        agent,
        subject,
        text,
        text.length,
        this.now(),
      )
    this.announce(agent, id)
    this.wake(agent)
    this.history.record("message.sent", {
      agent,
      data: {
        from: "autocode",
        to: agent,
        recipients: [agent],
        size: text.length,
        kind: "notice",
        subject,
      },
    })
    return id
  }

  /*
   * An agent unregistered: Autocode's notices to it that wait go; the other
   * messages that wait are dropped (the owner still sees them, and the
   * history says so), for no prompt will carry them (the final review).
   */
  dropNotices(agent: string) {
    this.db
      .query(
        "DELETE FROM messages WHERE to_id = ? AND from_id = 'autocode' " +
          "AND state = 'queued'",
      )
      .run(agent)
    const waiting = this.db
      .query(
        "SELECT id, from_id FROM messages WHERE to_id = ? AND state = 'queued'",
      )
      .all(agent) as { id: string; from_id: string }[]
    this.db
      .query(
        "UPDATE messages SET state = 'dropped' WHERE to_id = ? " +
          "AND state = 'queued'",
      )
      .run(agent)
    for (const m of waiting)
      this.history.record("message.dropped", {
        agent,
        data: { id: m.id, from: m.from_id, why: "unregistered" },
      })
  }

  /*
   * A copy is processed, once: in a prompt or into a running turn (the
   * injection's, put back if it is lost), with the agent's read or wait, or
   * (the owner's) when its inbox item closes. True when it was queued.
   */
  markRead(id: string, via: ProcessedVia): boolean {
    const row = this.row(id)
    const done =
      this.db
        .query(
          "UPDATE messages SET state = 'processed', processed_at = ?, " +
            "processed_via = ? " +
            "WHERE id = ? AND state = 'queued'",
        )
        .run(this.now(), via, id).changes > 0
    // the injection's own record says what it carried
    if (done && row && via !== "prompt" && via !== "steer")
      this.history.record("message.read", {
        agent: row.to_id === "owner" ? null : row.to_id,
        data: { id, from: row.from_id, via },
      })
    return done
  }

  // A lost injection's copies wait again (true when one does).
  requeue(id: string): boolean {
    return (
      this.db
        .query(
          "UPDATE messages SET state = 'queued', processed_at = NULL, " +
            "processed_via = NULL WHERE id = ? AND state = 'processed' " +
            "AND processed_via IN ('prompt', 'steer')",
        )
        .run(id).changes > 0
    )
  }

  // An agent's waiting copies that a filter takes, oldest first.
  private queued(agent: string, filter: ReadFilter): any[] {
    const where = ["to_id = ?", "state = 'queued'"]
    const args: string[] = [agent]
    if (filter.id) {
      where.push("id = ?")
      args.push(filter.id)
    }
    if (filter.from) {
      where.push("from_id = ?")
      args.push(filter.from)
    }
    if (filter.reply_to) {
      where.push("reply_to = ?")
      args.push(filter.reply_to)
    }
    return this.db
      .query(
        `SELECT * FROM messages WHERE ${where.join(" AND ")} ` +
          "ORDER BY created_at, rowid",
      )
      .all(...args) as any[]
  }

  // The agent's list: what waits for it, without text; marks nothing.
  list(agent: string, filter: ReadFilter = {}): MessageView[] {
    return this.queued(agent, filter).map((r) => messageView(r))
  }

  /*
   * The agent's read: what waits that the filter takes, whole, oldest first,
   * up to READ_LIMIT characters together (one always fits); each is read
   * (via read or wait) and leaves the injection queue, so no prompt carries
   * it. One asked for by ID that is read already comes again; one that is
   * not the agent's is not found. `left`: how many still wait.
   */
  take(
    agent: string,
    filter: ReadFilter,
    via: "read" | "wait" = "read",
  ): { messages: MessageView[]; left: number } {
    if (filter.id) {
      // one that it got under an old ID of its own too (a rename)
      const own = ownIds(this.db, agent)
      const row = this.db
        .query(
          "SELECT * FROM messages WHERE id = ? " +
            `AND to_id IN (${own.map(() => "?").join(", ")})`,
        )
        .get(filter.id, ...own) as any
      if (!row)
        throw new AutocodeError("no_message", `no message ${filter.id}`, 404)
      if (row.state !== "queued")
        return {
          messages: [messageView(row, true)],
          left: this.waiting(agent),
        }
    }
    const taken: any[] = []
    let room = READ_LIMIT
    for (const r of this.queued(agent, filter)) {
      if (taken.length && r.size > room) break
      taken.push(r)
      room -= r.size
    }
    for (const r of taken) {
      this.markRead(r.id, via)
      this.db
        .query(
          "DELETE FROM queue WHERE agent_id = ? AND kind = 'message' " +
            "AND message_id = ?",
        )
        .run(agent, r.id)
    }
    return {
      messages: taken.map((r) => messageView(this.row(r.id), true)),
      left: this.waiting(agent),
    }
  }

  /*
   * The agent's wait: a read once something the filter takes waits, or after
   * `seconds` (at most MAX_WAIT_SECONDS) with nothing. Real time, like an
   * approval's wait.
   *
   * 1.6.5: it never holds back what Autocode has put into the turn. A
   * steered prompt lands at the turn's next step, and this call is the
   * step that runs: with nothing to take and something on its way it
   * returns at once and says what is coming (`coming`), once for each. A
   * call that was cut off takes nothing: through 1.6.4 it took first and
   * looked at the signal after, and marked a message read into a dead
   * connection.
   */
  async wait(
    agent: string,
    filter: ReadFilter,
    seconds: number,
    signal?: AbortSignal,
    more = false,
  ): Promise<{ messages: MessageView[]; left: number; coming?: string[] }> {
    const deadline =
      Date.now() + Math.min(Math.max(0, seconds), MAX_WAIT_SECONDS) * 1000
    for (;;) {
      if (signal?.aborted) return { messages: [], left: this.waiting(agent) }
      // (1.7.0: kept messages do not end a wait for anything: they come
      // along with what does, or as it ends; `more`: another call goes on
      // with this wait)
      const over = this.closed || Date.now() >= deadline
      const any = !filter.id && !filter.from && !filter.reply_to
      const got =
        any && (!over || more || this.closed) && !this.urgent(agent)
          ? { messages: [], left: this.waiting(agent) }
          : this.take(agent, filter, "wait")
      if (got.messages.length) return got
      const coming = this.coming(agent, true)
      if (coming.length) return { ...got, coming }
      if (over) return got
      await new Promise<void>((resolve) => {
        const set = this.waiters.get(agent) ?? new Set()
        this.waiters.set(agent, set)
        const done = () => {
          clearTimeout(timer)
          set.delete(done)
          if (!set.size) this.waiters.delete(agent)
          signal?.removeEventListener("abort", done)
          resolve()
        }
        const timer = setTimeout(done, Math.max(0, deadline - Date.now()))
        signal?.addEventListener("abort", done)
        set.add(done)
      })
    }
  }

  private urgent(agent: string): boolean {
    return !!this.db
      .query(
        "SELECT 1 FROM messages WHERE to_id = ? AND state = 'queued' " +
          "AND buffered = 0 LIMIT 1",
      )
      .get(agent)
  }

  // Whether the agent waits for its messages now (then nothing steers).
  waitingFor(agent: string): boolean {
    return (this.waiters.get(agent)?.size ?? 0) > 0
  }

  /*
   * Whether the plugin of the agent's machine reports the delivery of a
   * prompt it steered: 1.6.5 and later. For an older one nothing counts
   * as on its way: its report would never come. (Nor does a wake go into
   * a turn there: 1.9.0.)
   */
  reportsDelivery(agent: string): boolean {
    const row = this.db
      .query(
        "SELECT h.plugin_version AS v FROM agents a " +
          "JOIN sessions s ON s.id = a.session_id " +
          "JOIN hosts h ON h.id = s.host_id WHERE a.id = ?",
      )
      .get(agent) as { v: string | null } | null
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(row?.v ?? "")
    if (!m) return false
    const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (major !== 1) return major > 1
    return minor > 6 || (minor === 6 && patch >= 5)
  }

  /*
   * A prompt went into the running turn of the agent's session (a steer):
   * it is on its way until the plugin reports its delivery, and a wait of
   * the agent's ends now. `header`: the prompt's reasons, as its first
   * line has them.
   */
  steered(
    agent: string,
    session: string,
    host: string,
    id: string,
    header: string[],
    wake = false,
  ) {
    if (!this.reportsDelivery(agent)) return
    const before = this.now() - ON_WAY_KEPT_MS
    for (const [key, list] of [...this.onWay]) {
      for (const [old, item] of [...list])
        if (item.at < before) list.delete(old)
      if (!list.size) this.onWay.delete(key)
    }
    const list = this.onWay.get(session) ?? new Map<string, OnWay>()
    list.set(id, {
      agent,
      host,
      header: header.map((h) => h.replace(/, during your turn$/, "")),
      at: this.now(),
      wake,
    })
    this.onWay.set(session, list)
    this.wake(agent)
  }

  /*
   * The plugin reported its delivery: OpenCode put it into the turn. Only
   * a report that names the prompt's own session counts (the review
   * before 1.6.5: a plugin may report a session that the server does not
   * know).
   */
  delivered(session: string, id: string) {
    const item = this.onWay.get(session)?.get(id)
    if (!item) return
    this.forget(session, id)
    const now = this.db
      .query("SELECT id FROM agents WHERE session_id = ?")
      .get(session) as { id: string } | null
    this.history.record("injection.delivered", {
      agent: now?.id ?? item.agent,
      session,
      data: {
        id,
        ms: Math.max(0, this.now() - item.at),
        // a wait of the agent's ended early for it
        ...(item.said !== undefined ? { ended_wait: true } : {}),
      },
    })
  }

  // OpenCode cancelled it before it reached the turn: it is not on its way.
  cancelled(session: string, id: string) {
    this.forget(session, id)
  }

  // It did not reach OpenCode (the steer failed): it is not on its way.
  undelivered(id: string) {
    for (const session of [...this.onWay.keys()]) this.forget(session, id)
  }

  private forget(session: string, id: string) {
    const list = this.onWay.get(session)
    if (!list?.delete(id)) return
    if (!list.size) this.onWay.delete(session)
  }

  // The session's turn ended, or one started: nothing is on its way into it.
  turnOver(session: string) {
    this.onWay.delete(session)
  }

  // Whether a prompt with a wake is on its way into the session's turn.
  wakeComing(session: string): boolean {
    return [...(this.onWay.get(session)?.values() ?? [])].some((i) => i.wake)
  }

  /*
   * A host's plugin no longer knows what it steered (it missed events of
   * OpenCode's, or it is a new one): its reports will not come.
   */
  hostUnknown(host: string) {
    for (const [session, list] of [...this.onWay]) {
      for (const [id, item] of [...list])
        if (item.host === host) list.delete(id)
      if (!list.size) this.onWay.delete(session)
    }
  }

  // A compaction went into the agent's running turn (1.6.4's forced one):
  // a wait of the agent's ends now.
  compactionSteered(agent: string) {
    this.compactionSaid.delete(agent)
    this.wake(agent)
  }

  /*
   * What is on its way into the running turn of the agent's session: the
   * headers of the steered prompts that OpenCode has not delivered, oldest
   * first, and the forced compaction that OpenCode has not said ended
   * (that one is in the database, so it counts after a restart too).
   * `ends`: a wait ends on it. What ended a wait ends the others that are
   * open or begin within SAID_GRACE_MS, and none after.
   */
  coming(agent: string, ends = false): string[] {
    const now = Date.now()
    const open = (said: number | undefined) =>
      !ends || said === undefined || now - said < SAID_GRACE_MS
    const out: string[] = []
    const row = this.db
      .query(
        "SELECT session_id, compacting, compact_forced FROM agents " +
          "WHERE id = ?",
      )
      .get(agent) as any
    for (const item of this.onWay.get(row?.session_id ?? "")?.values() ?? []) {
      if (!open(item.said)) continue
      out.push(...item.header)
      if (ends) item.said ??= now
    }
    const forced =
      row?.compacting === 1 &&
      row.compact_forced === 1 &&
      this.reportsDelivery(agent)
    const said = this.compactionSaid.get(agent)
    if (!forced) this.compactionSaid.delete(agent)
    else if (open(said)) {
      out.push(COMPACTION_COMING)
      if (ends && said === undefined) this.compactionSaid.set(agent, now)
    }
    return out
  }

  private wake(agent: string) {
    for (const done of [...(this.waiters.get(agent) ?? [])]) done()
  }

  close() {
    this.closed = true
    for (const set of this.waiters.values()) for (const done of [...set]) done()
  }

  row(id: string): any {
    return this.db.query("SELECT * FROM messages WHERE id = ?").get(id)
  }

  // How many of an agent's messages wait (for a prompt, a steer or a read).
  waiting(agent: string): number {
    return (
      this.db
        .query(
          "SELECT COUNT(*) AS n FROM messages WHERE to_id = ? " +
            "AND state = 'queued'",
        )
        .get(agent) as any
    ).n
  }

  // The owner reads any message whole (its state stays).
  ownerRead(id: string): MessageView {
    const row = this.row(id)
    if (!row) throw new AutocodeError("no_message", `no message ${id}`, 404)
    return messageView(row, true)
  }

  /*
   * The owner's view: every message, newest first, without bodies; a text
   * message carries its first PREVIEW characters. from and to: ID patterns of
   * the sender and the recipient (the owner, 2026-11-17: the Messages tab's
   * From and To fields; owner and autocode match their names). processed
   * false: without the processed ones, left out before the limit counts, so
   * a message that waits is listed however many came after it (the Messages
   * tab's default view; the review before 1.0.0).
   */
  all(
    filter: {
      agent?: string
      limit?: number
      from?: string
      to?: string
      processed?: boolean
    } = {},
  ): (MessageView & { preview: string })[] {
    const limit = Math.min(Math.max(1, filter.limit ?? 200), 1000)
    // a sender or a recipient may be another server's agent (1.2.0):
    // SERVER/AGENT, with wildcards on either side of the slash
    const pattern = (text: string) =>
      text
        .split(",")
        .map((item) => item.trim())
        .flatMap((item) => {
          const parts = item.split("/")
          if (parts.length > 2)
            throw new AutocodeError(
              "bad_pattern",
              "a pattern is one or more IDs with * wildcards, or " +
                "SERVER/AGENT, separated by commas " +
                `(got ${JSON.stringify(text)})`,
            )
          for (const part of parts) parsePattern(part)
          return [item]
        })
    const from = filter.from?.trim() ? pattern(filter.from) : null
    const to = filter.to?.trim() ? pattern(filter.to) : null
    const open = filter.processed === false ? "state != 'processed'" : "1"
    if (from || to) {
      /*
       * The senders and recipients are matched first, a row at a time and
       * without the texts; only the matching messages are read whole (the
       * review before 1.0.0: a filter read every text, which held the server
       * up on a large table). ?agent= applies too.
       */
      const ids: number[] = []
      const scan = filter.agent
        ? this.db
            .query(
              "SELECT rowid AS n, from_id, to_id FROM messages " +
                `WHERE (from_id = ? OR to_id = ?) AND ${open} ` +
                "ORDER BY created_at DESC, rowid DESC",
            )
            .iterate(filter.agent, filter.agent)
        : this.db
            .query(
              "SELECT rowid AS n, from_id, to_id FROM messages " +
                `WHERE ${open} ORDER BY created_at DESC, rowid DESC`,
            )
            .iterate()
      for (const r of scan as Iterable<any>) {
        if (from && !from.some((item) => matchesGlob(item, r.from_id))) continue
        if (to && !to.some((item) => matchesGlob(item, r.to_id))) continue
        ids.push(r.n)
        if (ids.length >= limit) break
      }
      const one = this.db.query("SELECT * FROM messages WHERE rowid = ?")
      return ids.map((n) => {
        const r = one.get(n) as any
        return {
          ...messageView(r),
          preview: String(r.body).slice(0, PREVIEW),
        }
      })
    }
    const rows = filter.agent
      ? this.db
          .query(
            "SELECT * FROM messages " +
              `WHERE (from_id = ? OR to_id = ?) AND ${open} ` +
              "ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(filter.agent, filter.agent, limit)
      : this.db
          .query(
            `SELECT * FROM messages WHERE ${open} ` +
              "ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(limit)
    return (rows as any[]).map((r) => ({
      ...messageView(r),
      preview: String(r.body).slice(0, PREVIEW),
    }))
  }

  // Message bodies go with the history (server.history_days); one whose
  // answer is still waited for, after that (1.7.0).
  trim(days: number) {
    this.db
      .query(
        "DELETE FROM messages WHERE created_at < ? " +
          "AND NOT (COALESCE(answer_by, 0) > 0 AND answer_done IS NULL)",
      )
      .run(this.now() - days * 86_400_000)
  }
}

/*
 * An agent's own messages and reports in the Inbox (two parameters, both
 * the agent's ID): those it sent since it registered. What an earlier
 * holder of the ID left there is not its own: it did not write it and has
 * no memory of it (the second review before 1.1.0-rc4). A rename and the
 * owner's move keep the registration, so those items follow.
 */
const OWN =
  "kind = 'message' AND agent_id = ? AND created_at >= " +
  "(SELECT registered_at FROM agents WHERE id = ?)"

export interface InboxItem {
  id: string
  kind: "message" | "alert" | "question" | "permission" | "approval"
  agent: string | null
  message_id: string | null
  title: string
  body: string
  created_at: string
  closed_at: string | null
  answer: string | null
  // a message marked as a report: it needs no answer (1.1.0)
  report: boolean
  // until when its sender wants an answer, while none has come (1.7.0)
  answer_by?: string
}

export class Inbox {
  constructor(
    private readonly db: Database,
    private readonly history: History,
    private readonly now: () => number,
    private readonly messages: () => Messages,
  ) {}

  open(
    kind: "message" | "alert",
    item: {
      agent?: string
      message?: string
      title: string
      body?: string
      report?: boolean
    },
  ): string {
    const id = randomId("ib_")
    this.db
      .query(
        `INSERT INTO inbox (id, kind, agent_id, message_id, title, body,
           created_at, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        kind,
        item.agent ?? null,
        item.message ?? null,
        item.title,
        item.body ?? "",
        this.now(),
        item.report ? 1 : 0,
      )
    this.history.record("inbox.opened", {
      agent: item.agent ?? null,
      data: { id, kind, title: item.title },
    })
    return id
  }

  private view(row: any): InboxItem {
    return {
      id: row.id,
      kind: row.kind,
      agent: row.agent_id ?? null,
      message_id: row.message_id ?? null,
      title: row.title,
      body: row.body,
      created_at: iso(row.created_at)!,
      closed_at: iso(row.closed_at),
      answer: row.answer ?? null,
      report: !!row.report,
      ...(row.answer_by ? { answer_by: iso(row.answer_by)! } : {}),
    }
  }

  // Messages and alerts; the server adds the asks (tier 0d).
  list(all = false): InboxItem[] {
    const rows = this.db
      .query(
        `SELECT i.*, m.answer_by FROM inbox i LEFT JOIN messages m
           ON m.id = i.message_id AND m.answer_done IS NULL
             AND i.closed_at IS NULL
         ${all ? "" : "WHERE i.closed_at IS NULL"}
         ORDER BY i.created_at, i.rowid`,
      )
      .all() as any[]
    return rows.map((r) => this.view(r))
  }

  private openItem(id: string): any {
    const row = this.db.query("SELECT * FROM inbox WHERE id = ?").get(id) as any
    if (!row) throw new AutocodeError("no_item", `no inbox item ${id}`, 404)
    if (row.closed_at)
      throw new AutocodeError("closed", `inbox item ${id} is closed`, 409)
    return row
  }

  // Answers a message: the owner's reply goes back to the agent.
  answer(id: string, body: any): InboxItem {
    const row = this.openItem(id)
    if (row.kind !== "message")
      throw new AutocodeError(
        "bad_request",
        "only a message is answered; close an alert",
      )
    const text = body?.text
    if (typeof text !== "string" || !text.trim())
      throw new AutocodeError("bad_request", "the answer needs text")
    // the question may be gone with the history: then a plain message
    const known =
      row.message_id &&
      this.db.query("SELECT 1 FROM messages WHERE id = ?").get(row.message_id)
    if (known) this.messages().markRead(row.message_id, "inbox")
    this.messages().send("owner", {
      to: row.agent_id,
      text,
      ...(known ? { reply_to: row.message_id } : {}),
    })
    this.db
      .query("UPDATE inbox SET closed_at = ?, answer = ? WHERE id = ?")
      .run(this.now(), text, id)
    this.history.record("inbox.answered", {
      agent: row.agent_id,
      data: { id },
    })
    return this.view(this.db.query("SELECT * FROM inbox WHERE id = ?").get(id))
  }

  close(id: string): InboxItem {
    const row = this.openItem(id)
    this.db
      .query("UPDATE inbox SET closed_at = ? WHERE id = ?")
      .run(this.now(), id)
    if (row.message_id) this.messages().markRead(row.message_id, "inbox")
    this.history.record("inbox.closed", { data: { id } })
    return this.view(this.db.query("SELECT * FROM inbox WHERE id = ?").get(id))
  }

  /*
   * An agent closes a message or a report of its own that no longer matters
   * (1.1.0-rc4; the owner, 2026-11-22: "when i answered in prompt or things
   * changed"), by the message's ID or the item's. Nothing of another
   * agent's, and no alert: those are Autocode's word to the owner. The
   * history says who closed it and why, so nothing leaves the Inbox without
   * a trace.
   */
  closeOwn(
    agent: string,
    id: string,
    why: string,
  ): InboxItem & { deadline_ended?: true } {
    const row = this.db
      .query(`SELECT * FROM inbox WHERE ${OWN} AND (id = ? OR message_id = ?)`)
      .get(agent, agent, id, id) as any
    // one answer for "none" and "another agent's"
    if (!row)
      throw new AutocodeError(
        "no_item",
        `no item of yours has the ID ${id}`,
        404,
      )
    if (row.closed_at) {
      // the owner closed it, and it still waited for an answer (1.7.0)
      if (
        row.message_id &&
        this.messages().waitsNoMore(row.message_id, agent, why)
      )
        return { ...this.view(row), deadline_ended: true }
      throw new AutocodeError(
        "closed",
        `${id} was answered or closed already`,
        409,
      )
    }
    this.db
      .query("UPDATE inbox SET closed_at = ? WHERE id = ?")
      .run(this.now(), row.id)
    if (row.message_id) {
      this.messages().markRead(row.message_id, "inbox")
      // its sender waits for no answer any more (1.7.0)
      this.messages().waitsNoMore(row.message_id, agent, why)
    }
    this.history.record("inbox.closed", {
      agent,
      data: {
        id: row.id,
        by: agent,
        ...(why ? { why } : {}),
        title: row.title,
      },
    })
    return this.view(
      this.db.query("SELECT * FROM inbox WHERE id = ?").get(row.id),
    )
  }

  // What an agent has open in the owner's Inbox: its messages and reports,
  // oldest first, each by its message's ID.
  of(agent: string): {
    id: string
    kind: "message" | "report"
    title: string
    created_at: string
  }[] {
    return (
      this.db
        .query(
          `SELECT * FROM inbox WHERE ${OWN} AND closed_at IS NULL ` +
            "ORDER BY created_at, rowid",
        )
        .all(agent, agent) as any[]
    ).map((r) => ({
      id: r.message_id ?? r.id,
      kind: r.report ? "report" : "message",
      title: r.title,
      created_at: iso(r.created_at)!,
    }))
  }

  /*
   * Reports that came `afterMs` ago or longer and are still open are closed
   * (1.1.0: server.report_close_after; 0: never), read as at any close.
   */
  closeReports(afterMs: number) {
    if (!(afterMs > 0)) return
    for (const r of this.db
      .query(
        "SELECT id, agent_id, message_id FROM inbox WHERE report = 1 " +
          "AND closed_at IS NULL AND created_at <= ? ORDER BY created_at",
      )
      .all(this.now() - afterMs) as any[]) {
      this.db
        .query("UPDATE inbox SET closed_at = ? WHERE id = ?")
        .run(this.now(), r.id)
      if (r.message_id) this.messages().markRead(r.message_id, "inbox")
      this.history.record("inbox.closed", {
        agent: r.agent_id ?? null,
        data: { id: r.id, why: "report" },
      })
    }
  }

  // Closed items go with the history.
  trim(days: number) {
    this.db
      .query("DELETE FROM inbox WHERE closed_at IS NOT NULL AND closed_at < ?")
      .run(this.now() - days * 86_400_000)
  }

  /*
   * An agent's open alerts about its failed turns (not retried, retries ran
   * out) close once it recovers (the owner, 2026-11-09: one stayed open
   * long after the agent worked again, with no Retry to press).
   */
  // An alert of Autocode's own that no longer holds (a model that was
  // down works again): closed by its ID, with the reason in History.
  closeAlert(id: string, why: string) {
    const done = this.db
      .query(
        "UPDATE inbox SET closed_at = ? WHERE id = ? AND kind = 'alert' " +
          "AND closed_at IS NULL",
      )
      .run(this.now(), id).changes
    if (done) this.history.record("inbox.closed", { data: { id, why } })
  }

  closeErrorAlerts(agent: string) {
    const open = this.db
      .query(
        "SELECT id FROM inbox WHERE kind = 'alert' AND agent_id = ? " +
          "AND closed_at IS NULL AND (title LIKE '% not retried' " +
          "OR title LIKE '%: its turns still fail after %' " +
          // 1.5.1: a refused request, which is retried
          "OR title LIKE '%: its provider refused the request (%' " +
          // 1.5.4: a failure OpenCode cannot name, which is retried
          "OR title LIKE '%: its turn failed for a reason OpenCode could " +
          "not name (%' " +
          // 1.6.12: a used-up budget, which is retried
          "OR title LIKE '%: a budget of its provider is used up (%' " +
          // 1.5.0: a move to a substitute that could not be made
          "OR title LIKE '%: could not go on with %')",
      )
      .all(agent) as { id: string }[]
    for (const r of open) {
      this.db
        .query("UPDATE inbox SET closed_at = ? WHERE id = ?")
        .run(this.now(), r.id)
      this.history.record("inbox.closed", {
        agent,
        data: { id: r.id, why: "recovered" },
      })
    }
  }

  /*
   * An agent's open alerts about an effort that was not offered (1.5.2):
   * closed when the effort is set back, or when somebody set the agent's
   * model or effort since: they no longer say how it runs. Also those in
   * the words of 1.4.0 to 1.5.1 ("is no longer offered").
   */
  closeEffortAlerts(agent: string, why: string) {
    const open = this.db
      .query(
        "SELECT id FROM inbox WHERE kind = 'alert' AND agent_id = ? " +
          "AND closed_at IS NULL " +
          "AND (title LIKE '%: its effort % was not offered for %' " +
          "OR title LIKE '%: its effort % is no longer offered for %')",
      )
      .all(agent) as { id: string }[]
    for (const r of open) {
      this.db
        .query("UPDATE inbox SET closed_at = ? WHERE id = ?")
        .run(this.now(), r.id)
      this.history.record("inbox.closed", {
        agent,
        data: { id: r.id, why },
      })
    }
  }

  /*
   * Unregistering closes the agent's open alerts. Its messages to the owner
   * stay open until the owner answers or closes them (1.1.0; the owner,
   * 2026-11-20: a report closed unread when its agent was unregistered and
   * registered anew under another ID).
   */
  closeForAgent(agent: string) {
    this.db
      .query(
        "UPDATE inbox SET closed_at = ? " +
          "WHERE agent_id = ? AND closed_at IS NULL AND kind != 'message'",
      )
      .run(this.now(), agent)
  }
}
