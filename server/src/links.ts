/*
 * Links between servers (1.2.0; spec, Links Between Servers). A link joins
 * this server and another one: its ID, its URL and one token that both
 * hold. With it an agent here writes to SERVER/AGENT under its own name:
 * this server hands the message to the other one, tries again while that
 * one is not reached (a growing pause, one clock per link), and gives up
 * after 6 hours. The token does nothing else. Its hash is in the database,
 * for the calls that come in; the token itself is a file in the data
 * folder (mode 0600), for the calls this server makes.
 */
import type { Database } from "bun:sqlite"
import { chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import {
  ApiError,
  AutocodeError,
  apiCall,
  checkId,
  isLinkToken,
  isReservedId,
  onlyFields,
} from "@autocode/shared"
import type { History } from "./history.ts"
import { hashToken, saveTokenFile } from "./tokens.ts"

// How long a copy waits for a server that is not reached.
export const LINK_EXPIRE_MS = 6 * 3_600_000
// The most messages a server takes from one linked server in an hour.
export const LINK_HOURLY = 120
// The pause after a try that failed: this, then twice as long each time.
const FIRST_PAUSE_MS = 30_000
const MAX_PAUSE_MS = 30 * 60_000
// One call to the other server.
const CALL_TIMEOUT_MS = 5000

const iso = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString()

export interface LinkView {
  server: string
  url: string
  // unused: nothing was tried; ok: the last try went; failing: it did not
  state: "unused" | "ok" | "failing"
  created_at: string
  // the other server's last answer, or its last message here
  contact_at: string | null
  error: string | null
  error_at: string | null
  // when the next try is due, while it fails
  retry_at: string | null
  // the copies that wait for it
  waiting: number
}

// A message as it is handed to the other server.
export interface Outgoing {
  id: string
  send_id: string
  from: string
  // the recipient's ID on the other server
  to: string
  subject: string
  text: string
  reply_to: string | null
}

// What handing a message over came to.
export type HandOver =
  // the recipient's ID there: another one when the agent was renamed
  | { state: "taken"; to: string }
  // the message itself is not taken
  | { state: "refused"; code: string; message: string; status: number }
  // the server was not reached, or the link is not right
  | { state: "waiting"; reason: string }

// What the links ask of the messages they carry.
export interface LinkHooks {
  // a copy that waits, as it is handed over; nothing when it waits no more
  outgoing(id: string): Outgoing | undefined
  forwarded(id: string, server: string, to: string): void
  failed(id: string, server: string, reason: string, expired: boolean): void
}

interface Row {
  server: string
  url: string
  token_hash: string
  created_at: number
  contact_at: number | null
  error: string | null
  error_at: number | null
  failures: number
  retry_at: number | null
}

export class Links {
  // the passes over the links' waiting copies that run now, by server
  private readonly running = new Map<string, Promise<void>>()
  // links whose URL answered with the right ID, since this start
  private readonly verified = new Set<string>()
  private closed = false

  constructor(
    private readonly db: Database,
    private readonly dataDir: string,
    // this server's own ID
    readonly own: string,
    private readonly history: History,
    private readonly now: () => number,
    private readonly hooks: LinkHooks,
    private readonly log: (line: string) => void = () => {},
  ) {}

  private row(server: string): Row | undefined {
    return (
      (this.db
        .query("SELECT * FROM links WHERE server = ?")
        .get(server) as Row | null) ?? undefined
    )
  }

  private file(server: string): string {
    return join(this.dataDir, "links", `${server}.token`)
  }

  private waiting(server: string): number {
    return (
      this.db
        .query("SELECT COUNT(*) AS n FROM link_outbox WHERE server = ?")
        .get(server) as { n: number }
    ).n
  }

  private view(row: Row): LinkView {
    return {
      server: row.server,
      url: row.url,
      state: row.error ? "failing" : row.contact_at ? "ok" : "unused",
      created_at: iso(row.created_at)!,
      contact_at: iso(row.contact_at),
      error: row.error,
      error_at: iso(row.error_at),
      retry_at: iso(row.retry_at),
      waiting: this.waiting(row.server),
    }
  }

  list(): LinkView[] {
    return (
      this.db.query("SELECT * FROM links ORDER BY server").all() as Row[]
    ).map((row) => this.view(row))
  }

  // The linked servers' IDs.
  names(): string[] {
    return (
      this.db.query("SELECT server FROM links ORDER BY server").all() as {
        server: string
      }[]
    ).map((r) => r.server)
  }

  has(server: string): boolean {
    return this.row(server) !== undefined
  }

  /*
   * The owner adds a link, or replaces one: the other server's ID, its URL
   * and the token both servers share. Nothing is asked of the other server
   * now: it may not be set up yet.
   */
  add(body: any): LinkView {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new AutocodeError("bad_request", "the body must be an object")
    onlyFields(body, ["server", "url", "token"])
    const server = checkId(body.server, "a server's ID")
    if (server === this.own || isReservedId(server))
      throw new AutocodeError(
        "bad_request",
        server === this.own
          ? `this server is ${server} itself: a link names another server`
          : `no server is called ${server}`,
      )
    let url: URL | undefined
    try {
      url = typeof body.url === "string" ? new URL(body.url) : undefined
    } catch {
      url = undefined
    }
    // shown to the owner and kept in the history: no password in it, and
    // nothing after its path
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new AutocodeError(
        "bad_request",
        "a link's URL is the other server's, like http://host:4848 " +
          "(no user name, password, query or fragment)",
      )
    if (!isLinkToken(body.token))
      throw new AutocodeError(
        "bad_request",
        "a link token is acl_ and 43 characters: autocode link add makes " +
          "one in the file that --link-token-file names",
      )
    const address = url.href.replace(/\/+$/, "")
    const dir = join(this.dataDir, "links")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    saveTokenFile(this.file(server), body.token)
    const replaced = this.has(server)
    this.db
      .query(
        `INSERT INTO links (server, url, token_hash, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (server) DO UPDATE SET url = excluded.url,
           token_hash = excluded.token_hash, contact_at = NULL, error = NULL,
           error_at = NULL, failures = 0, retry_at = NULL`,
      )
      .run(server, address, hashToken(body.token), this.now())
    this.verified.delete(server)
    this.history.record("link.added", {
      data: { server, url: address, ...(replaced ? { replaced: true } : {}) },
    })
    return this.view(this.row(server)!)
  }

  // The owner ends a link: what waits for that server is dropped.
  remove(server: string): { removed: string; dropped: number } {
    if (!this.has(server))
      throw new AutocodeError("no_link", `no link to server ${server}`, 404)
    const waiting = this.db
      .query(
        "SELECT message_id FROM link_outbox WHERE server = ? ORDER BY rowid",
      )
      .all(server) as { message_id: string }[]
    this.db.query("DELETE FROM link_outbox WHERE server = ?").run(server)
    this.db.query("DELETE FROM links WHERE server = ?").run(server)
    rmSync(this.file(server), { force: true })
    this.verified.delete(server)
    for (const w of waiting)
      this.hooks.failed(
        w.message_id,
        server,
        `the link to server ${server} was removed`,
        false,
      )
    this.history.record("link.removed", {
      data: { server, dropped: waiting.length },
    })
    return { removed: server, dropped: waiting.length }
  }

  // The linked server whose token a call carries; refused without one.
  authorize(header: string | null): string {
    const token = /^Bearer (\S+)$/.exec(header ?? "")?.[1]
    const row = isLinkToken(token)
      ? (this.db
          .query("SELECT server FROM links WHERE token_hash = ?")
          .get(hashToken(token)) as { server: string } | null)
      : null
    if (!row)
      throw new AutocodeError(
        "unauthorized",
        "a valid link token is required",
        401,
      )
    return row.server
  }

  // A linked server handed a message over: it was heard from.
  received(server: string) {
    this.db
      .query("UPDATE links SET contact_at = ? WHERE server = ?")
      .run(this.now(), server)
  }

  // Whether a linked server has used up its hour: its messages taken here.
  overLimit(server: string): boolean {
    const prefix = `${server}/`
    return (
      (
        this.db
          .query(
            "SELECT COUNT(*) AS n FROM messages WHERE created_at > ? " +
              "AND substr(from_id, 1, ?) = ?",
          )
          .get(this.now() - 3_600_000, prefix.length, prefix) as { n: number }
      ).n >= LINK_HOURLY
    )
  }

  /*
   * A new message for a linked server: handed over now, unless copies
   * wait for that server already (it goes behind them) or the link's last
   * try failed and its pause is not over.
   */
  async send(server: string, message: Outgoing): Promise<HandOver> {
    const row = this.row(server)
    if (!row) return { state: "waiting", reason: `no link to server ${server}` }
    const before = this.waiting(server)
    if (before)
      return {
        state: "waiting",
        reason:
          `${before} earlier ${before === 1 ? "message waits" : "messages wait"} ` +
          `for server ${server}`,
      }
    if (row.error && row.retry_at !== null && row.retry_at > this.now())
      return { state: "waiting", reason: row.error }
    return this.attempt(row, message)
  }

  // A copy waits for a server; returns when it expires.
  wait(id: string, server: string): number {
    const expires = this.now() + LINK_EXPIRE_MS
    this.db
      .query(
        "INSERT OR IGNORE INTO link_outbox (message_id, server, created_at, " +
          "expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(id, server, this.now(), expires)
    return expires
  }

  // The last try went: the link is fine.
  private ok(server: string) {
    this.db
      .query(
        "UPDATE links SET contact_at = ?, error = NULL, error_at = NULL, " +
          "failures = 0, retry_at = NULL WHERE server = ?",
      )
      .run(this.now(), server)
  }

  // The last try did not go: why, and when the next one is due.
  private failing(row: Row, reason: string): HandOver {
    const failures = row.failures + 1
    const pause = Math.min(FIRST_PAUSE_MS * 2 ** (failures - 1), MAX_PAUSE_MS)
    this.db
      .query(
        "UPDATE links SET error = ?, error_at = ?, failures = ?, " +
          "retry_at = ? WHERE server = ?",
      )
      .run(reason, this.now(), failures, this.now() + pause, row.server)
    this.verified.delete(row.server)
    return { state: "waiting", reason }
  }

  // One try to hand a message to the other server.
  private async attempt(row: Row, message: Outgoing): Promise<HandOver> {
    const stopping: HandOver = { state: "waiting", reason: "stopping" }
    let token: string
    try {
      token = readFileSync(this.file(row.server), "utf8").trim()
    } catch {
      return this.failing(
        row,
        `the token file of the link to ${row.server} is missing: add the ` +
          "link again",
      )
    }
    try {
      // before the token goes to a URL: who is there
      if (!this.verified.has(row.server)) {
        const info = await apiCall(
          row.url,
          undefined,
          "GET",
          "/v1/info",
          undefined,
          CALL_TIMEOUT_MS,
        )
        if (this.closed) return stopping
        if (info?.id !== row.server)
          return this.failing(
            row,
            `the server at ${row.url} is ${String(info?.id)}, not ` +
              row.server,
          )
        this.verified.add(row.server)
      }
      const taken = await apiCall(
        row.url,
        token,
        "POST",
        "/v1/links/messages",
        { from_server: this.own, to_server: row.server, message },
        CALL_TIMEOUT_MS,
      )
      if (this.closed) return stopping
      this.ok(row.server)
      return {
        state: "taken",
        to: typeof taken?.to === "string" ? taken.to : message.to,
      }
    } catch (err) {
      if (this.closed) return stopping
      // the message itself is not taken: the other server said why
      if (
        err instanceof ApiError &&
        (err.status === 400 ||
          (err.status === 404 && err.code === "no_recipient") ||
          (err.status === 409 && err.code === "conflict"))
      ) {
        this.ok(row.server)
        return {
          state: "refused",
          code: err.code,
          message: err.message,
          status: err.status,
        }
      }
      return this.failing(
        row,
        err instanceof ApiError
          ? `server ${row.server} answered: ${err.message} (${err.code})`
          : (err as Error).message,
      )
    }
  }

  /*
   * The server's tick: copies that waited 6 hours are given up; a link
   * whose pause is over, with copies waiting, gets a pass. Passes run
   * beside the tick, one per link.
   */
  tick() {
    const now = this.now()
    const expired = this.db
      .query(
        "SELECT o.message_id, o.server, l.error FROM link_outbox o " +
          "LEFT JOIN links l ON l.server = o.server " +
          "WHERE o.expires_at <= ? ORDER BY o.rowid",
      )
      .all(now) as { message_id: string; server: string; error: string }[]
    for (const e of expired) {
      this.db
        .query("DELETE FROM link_outbox WHERE message_id = ?")
        .run(e.message_id)
      this.hooks.failed(
        e.message_id,
        e.server,
        e.error ?? `server ${e.server} was not reached`,
        true,
      )
    }
    const due = this.db
      .query(
        "SELECT l.server FROM links l WHERE " +
          "(l.retry_at IS NULL OR l.retry_at <= ?) AND EXISTS " +
          "(SELECT 1 FROM link_outbox o WHERE o.server = l.server)",
      )
      .all(now) as { server: string }[]
    for (const { server } of due) {
      if (this.running.has(server)) continue
      const pass = this.pass(server)
        .catch((err) => this.log(`link ${server}: ${(err as Error).message}`))
        .finally(() => this.running.delete(server))
      this.running.set(server, pass)
    }
  }

  // One pass over a link's waiting copies, oldest first, until one waits.
  private async pass(server: string): Promise<void> {
    while (!this.closed) {
      const row = this.row(server)
      const next = this.db
        .query(
          "SELECT message_id FROM link_outbox WHERE server = ? " +
            "ORDER BY rowid LIMIT 1",
        )
        .get(server) as { message_id: string } | null
      if (!row || !next) return
      const done = () =>
        this.db
          .query("DELETE FROM link_outbox WHERE message_id = ?")
          .run(next.message_id)
      const message = this.hooks.outgoing(next.message_id)
      if (!message) {
        done()
        continue
      }
      const result = await this.attempt(row, message)
      if (this.closed || result.state === "waiting") return
      done()
      if (result.state === "taken")
        this.hooks.forwarded(message.id, server, result.to)
      else this.hooks.failed(message.id, server, result.message, false)
    }
  }

  // The passes that run now are done (for tests).
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()])
  }

  close() {
    this.closed = true
  }
}
