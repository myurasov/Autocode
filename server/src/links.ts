/*
 * Links between servers (1.2.0; spec, Links Between Servers). A link joins
 * this server and another one: its ID, its URL and one token that both
 * hold. With it an agent here writes to SERVER/AGENT under its own name:
 * this server hands the message to the other one, tries again while that
 * one is not reached (a growing pause, one clock per link), and gives up
 * after 6 hours. The token does nothing else. Its hash is in the database,
 * for the calls that come in; the token itself is a file in the data
 * folder (mode 0600), for the calls this server makes.
 *
 * A copy for another server is stored first, as a queued message with a
 * row in the link's outbox, and handed over after: a server that stops in
 * the middle still has it, and the other server takes one ID once. Every
 * hand-over is made by the link's pass, one pass per link, oldest copy
 * first: so messages to one server arrive in the order they were sent. A
 * send waits a few seconds for its own copy's first try, and says how it
 * went; past that the copy waits, and the pass goes on.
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
// One try, with its two calls to the other server (who is there, then the
// message), in real time.
const TRY_MS = 5000
// How long a send waits for its copies' first try, all of them together:
// under the 10 seconds that the plugin gives a call.
export const SEND_WAIT_MS = 6000
// A server's ID is a file's name here, with ".token" and a temporary
// suffix: well under a file name's 255 bytes.
const MAX_SERVER_ID = 200

const iso = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString()

export interface LinkView {
  server: string
  url: string
  // unused: nothing was tried; ok: the last try went; failing: it did not
  state: "unused" | "ok" | "failing"
  created_at: string
  // the other server's last answer, or its last call here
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
  // 1.7.0: not urgent (or urgent, said), when an answer is wanted, and
  // whether the receiver is to be reminded; an older server knows none
  buffer?: boolean
  answer_by?: number
  remind?: true
}

const SINCE_170 = ["buffer", "answer_by", "remind"] as const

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
  /*
   * A waiting copy was handed over (to: the agent's ID there). `fresh`: its
   * send still waits for it and says so itself.
   */
  forwarded(id: string, server: string, to: string, fresh: boolean): void
  // A copy that its send still waits for will not go: it is not kept.
  unsent(id: string): void
  // A waiting copy will not go: it is dropped, and its sender is told.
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
  // the URL of each link that answered with the right ID, since this start
  private readonly verified = new Map<string, string>()
  // the copies whose send still waits for their first try
  private readonly awaited = new Map<string, (result: HandOver) => void>()
  // the copies that are being handed over now
  private readonly flying = new Set<string>()
  // what ends each send's wait when the server stops
  private readonly wakes = new Set<() => void>()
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

  // Whether a copy still waits in its link's outbox.
  private waits(id: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM link_outbox WHERE message_id = ?")
      .get(id)
  }

  /*
   * Whether a copy may still be taken back by its sender (1.7.0): not one
   * that is on its way now. Its place in the outbox goes with the next pass,
   * which finds it dropped, and tells a send that still waits for it.
   */
  withdraw(id: string): boolean {
    return !this.flying.has(id) && this.waits(id)
  }

  private leave(id: string) {
    this.db.query("DELETE FROM link_outbox WHERE message_id = ?").run(id)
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
    if (server.length > MAX_SERVER_ID)
      throw new AutocodeError(
        "bad_request",
        `a linked server's ID is at most ${MAX_SERVER_ID} characters`,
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
    // a token names one link: the calls that come in are told apart by it
    const hash = hashToken(body.token)
    const holder = this.db
      .query("SELECT server FROM links WHERE token_hash = ? AND server != ?")
      .get(hash, server) as { server: string } | null
    if (holder)
      throw new AutocodeError(
        "bad_request",
        `this link token is the one of the link to server ${holder.server}: ` +
          "each link has its own (name another file)",
      )
    // its origin and path, without an empty query or fragment
    const address = (url.origin + url.pathname).replace(/\/+$/, "")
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
      .run(server, address, hash, this.now())
    this.verified.delete(server)
    this.history.record("link.added", {
      data: { server, url: address, ...(replaced ? { replaced: true } : {}) },
    })
    return this.view(this.row(server)!)
  }

  /*
   * The owner ends a link: what waits for that server will not go. A copy
   * whose send still waits is that send's answer; the others are dropped,
   * and their senders told. A copy that is being handed over this moment
   * is left to its try: if the other server takes it, it was sent. The
   * rows and what becomes of each copy change together; the token's file
   * goes last, and whatever becomes of it, no copy is left waiting for a
   * link that is gone.
   */
  remove(server: string): { removed: string; dropped: number } {
    if (!this.has(server))
      throw new AutocodeError("no_link", `no link to server ${server}`, 404)
    const reason = `the link to server ${server} was removed`
    const answers: (() => void)[] = []
    let dropped = 0
    this.db.transaction(() => {
      const waiting = this.db
        .query(
          "SELECT message_id FROM link_outbox WHERE server = ? ORDER BY rowid",
        )
        .all(server) as { message_id: string }[]
      for (const { message_id: id } of waiting) {
        if (this.flying.has(id)) continue
        const settle = this.awaited.get(id)
        if (settle) {
          this.hooks.unsent(id)
          answers.push(() =>
            settle({
              state: "refused",
              code: "no_link",
              message: reason,
              status: 404,
            }),
          )
        } else {
          this.hooks.failed(id, server, reason, false)
          dropped++
        }
        this.leave(id)
      }
      this.db.query("DELETE FROM links WHERE server = ?").run(server)
      this.history.record("link.removed", { data: { server, dropped } })
    })()
    this.verified.delete(server)
    for (const answer of answers) answer()
    try {
      rmSync(this.file(server), { force: true })
    } catch (err) {
      this.log(
        `link ${server}: its token file stays: ${(err as Error).message}`,
      )
    }
    return { removed: server, dropped }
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

  // A linked server called with its token: it was heard from.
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

  // A copy waits for a server, from now on; returns when it expires.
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

  /*
   * A new copy, stored and in its link's outbox, is handed over now if the
   * link is free: no pause after a failure, no earlier copy that waits.
   * Returns how its first try went, or that it waits and why. It waits for
   * that until `deadline` (real time) at most: the pass goes on without
   * it, and a copy that is refused later is told by a notice.
   */
  async send(server: string, id: string, deadline: number): Promise<HandOver> {
    let done: HandOver | undefined
    let wake!: () => void
    const settled = new Promise<void>((resolve) => {
      wake = resolve
    })
    this.awaited.set(id, (result) => {
      done = result
      wake()
    })
    // its own timer ends the wait, not a look at the clock: a clock that
    // is set back must not hold the loop; the server's stop ends it too
    let over = false
    let finish!: () => void
    const late = new Promise<void>((resolve) => {
      finish = () => {
        over = true
        resolve()
      }
    })
    const timer = setTimeout(finish, Math.max(0, deadline - Date.now()))
    this.wakes.add(finish)
    try {
      while (!done && !this.closed && !over) {
        this.start(server)
        const pass = this.running.get(server)
        // no pass: the link pauses after a failure, or it is gone; or the
        // copy is: nothing would end this loop
        if (!pass || !this.waits(id)) break
        await Promise.race([settled, pass, late])
      }
    } finally {
      clearTimeout(timer)
      this.wakes.delete(finish)
      this.awaited.delete(id)
    }
    if (done) return done
    // the server stops: the copy is kept, and tried after the next start
    if (this.closed) return { state: "waiting", reason: "the server stops" }
    return { state: "waiting", reason: this.why(server, id) }
  }

  // Why a copy still waits after its send's own wait.
  private why(server: string, id: string): string {
    const row = this.row(server)
    if (!row) return `no link to server ${server}`
    const before = (
      this.db
        .query(
          "SELECT COUNT(*) AS n FROM link_outbox WHERE server = ? AND " +
            "rowid < (SELECT rowid FROM link_outbox WHERE message_id = ?)",
        )
        .get(server, id) as { n: number }
    ).n
    if (before)
      return (
        `${before} earlier ` +
        `${before === 1 ? "message waits" : "messages wait"} for server ` +
        server
      )
    return (
      row.error ?? `server ${server} takes longer to answer than a send waits`
    )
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

  // Whether the link is still the one a try started with.
  private same(row: Row): boolean {
    const now = this.row(row.server)
    return now?.url === row.url && now.token_hash === row.token_hash
  }

  // One try to hand a message to the other server.
  private async attempt(row: Row, message: Outgoing): Promise<HandOver> {
    const stopping: HandOver = { state: "waiting", reason: "stopping" }
    // replaced or removed meanwhile: nothing is said of the new link
    const changed: HandOver = {
      state: "waiting",
      reason: `the link to server ${row.server} changed`,
    }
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
    const until = Date.now() + TRY_MS
    const left = () => Math.max(500, until - Date.now())
    try {
      // before the token goes to a URL: who is there
      if (this.verified.get(row.server) !== row.url) {
        const info = await apiCall(
          row.url,
          undefined,
          "GET",
          "/v1/info",
          undefined,
          left(),
          "manual",
        )
        if (this.closed) return stopping
        if (!this.same(row)) return changed
        if (info?.id !== row.server)
          return this.failing(
            row,
            info?.id === undefined
              ? `server ${row.server} at ${row.url} did not answer as an ` +
                  "Autocode server does: is that its address?"
              : `the server at ${row.url} is ${String(info.id)}, not ` +
                  row.server,
          )
        this.verified.set(row.server, row.url)
      }
      // a redirect is not followed: the token stays at the link's URL
      const post = (m: Outgoing) =>
        apiCall(
          row.url,
          token,
          "POST",
          "/v1/links/messages",
          { from_server: this.own, to_server: row.server, message: m },
          left(),
          "manual",
        )
      const taken = await post(message).catch((err) => {
        // a server from before 1.7.0 refuses fields that it does not know:
        // it gets the message without them
        const plain = { ...message }
        for (const field of SINCE_170) delete plain[field]
        if (
          err instanceof ApiError &&
          err.status === 400 &&
          SINCE_170.some((f) => f in message && err.message.includes(f))
        )
          return post(plain)
        throw err
      })
      if (this.closed) return stopping
      /*
       * The other server answered. What it said of the message holds also
       * when the link was replaced or removed meanwhile: a copy that it
       * took was sent. Only the link's own row is then left alone.
       */
      const same = this.same(row)
      // only the other server's own answer counts: a proxy's page does not
      if (taken?.id !== message.id)
        return same
          ? this.failing(
              row,
              `server ${row.server} at ${row.url} did not answer as an ` +
                "Autocode server does: is that its address?",
            )
          : changed
      if (same) this.ok(row.server)
      return {
        state: "taken",
        to: typeof taken.to === "string" ? taken.to : message.to,
      }
    } catch (err) {
      if (this.closed) return stopping
      const same = this.same(row)
      // the message itself is not taken: the other server said why
      if (
        err instanceof ApiError &&
        (err.status === 400 ||
          (err.status === 404 && err.code === "no_recipient") ||
          (err.status === 409 && err.code === "conflict"))
      ) {
        if (same) this.ok(row.server)
        return {
          state: "refused",
          code: err.code,
          message: err.message,
          status: err.status,
        }
      }
      if (!same) return changed
      return this.failing(
        row,
        err instanceof ApiError
          ? `server ${row.server} answered: ${err.message} (${err.code})`
          : (err as Error).message,
      )
    }
  }

  // A pass for a link, unless one runs or its pause is not over.
  private start(server: string) {
    if (this.closed || this.running.has(server)) return
    const row = this.row(server)
    if (!row) return
    if (row.retry_at !== null && row.retry_at > this.now()) return
    const pass = this.pass(server)
      .catch((err) => this.log(`link ${server}: ${(err as Error).message}`))
      .finally(() => this.running.delete(server))
    this.running.set(server, pass)
  }

  /*
   * The server's tick: copies that waited 6 hours are given up; a link
   * whose pause is over, with copies waiting, gets a pass. Passes run
   * beside the tick, one per link.
   */
  tick() {
    const now = this.now()
    // a copy that waits for a server with no link (a database put back
    // from a backup) would wait for nothing: it ends now
    const orphans = this.db
      .query(
        "SELECT o.message_id, o.server FROM link_outbox o WHERE NOT EXISTS " +
          "(SELECT 1 FROM links l WHERE l.server = o.server) ORDER BY o.rowid",
      )
      .all() as { message_id: string; server: string }[]
    for (const o of orphans) {
      if (this.flying.has(o.message_id) || this.awaited.has(o.message_id))
        continue
      this.hooks.failed(
        o.message_id,
        o.server,
        `there is no link to server ${o.server}`,
        false,
      )
      this.leave(o.message_id)
    }
    const expired = this.db
      .query(
        "SELECT o.message_id, o.server, l.error FROM link_outbox o " +
          "LEFT JOIN links l ON l.server = o.server " +
          "WHERE o.expires_at <= ? ORDER BY o.rowid",
      )
      .all(now) as { message_id: string; server: string; error: string }[]
    for (const e of expired) {
      // not while it is being handed over (the try's answer decides), nor
      // while its send still waits for it (a few seconds: the next tick)
      if (this.flying.has(e.message_id) || this.awaited.has(e.message_id))
        continue
      // the message first, then its place in the outbox: a copy never
      // waits without a row here that tries or ends it
      this.hooks.failed(
        e.message_id,
        e.server,
        e.error ?? `server ${e.server} was not reached`,
        true,
      )
      this.leave(e.message_id)
    }
    // nothing waits for a link any more: its next message is tried at
    // once, and a failure then pauses as a first one does
    this.db
      .query(
        "UPDATE links SET failures = 0, retry_at = NULL " +
          "WHERE retry_at IS NOT NULL AND NOT EXISTS " +
          "(SELECT 1 FROM link_outbox o WHERE o.server = links.server)",
      )
      .run()
    const due = this.db
      .query(
        "SELECT l.server FROM links l WHERE EXISTS " +
          "(SELECT 1 FROM link_outbox o WHERE o.server = l.server)",
      )
      .all() as { server: string }[]
    for (const { server } of due) this.start(server)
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
      const id = next.message_id
      const message = this.hooks.outgoing(id)
      if (!message) {
        // it waits no more (its row is gone): nothing to hand over
        this.leave(id)
        this.awaited.get(id)?.({
          state: "refused",
          code: "no_message",
          message: `no message ${id}`,
          status: 404,
        })
        continue
      }
      this.flying.add(id)
      let result: HandOver
      try {
        result = await this.attempt(row, message)
      } finally {
        this.flying.delete(id)
      }
      if (this.closed) return
      if (result.state === "waiting") {
        // the link pauses, or it was replaced: what waits stays for the
        // next pass
        if (this.has(server)) return
        // the link was removed during the try, and the other server did
        // not take the copy: it will not go
        result = {
          state: "refused",
          code: "no_link",
          message: `the link to server ${server} was removed`,
          status: 404,
        }
      }
      // settled elsewhere meanwhile
      if (!this.waits(id)) continue
      const settle = this.awaited.get(id)
      if (result.state === "taken")
        this.hooks.forwarded(id, server, result.to, !!settle)
      // refused on its first try: the send says so, and nothing is kept
      else if (settle) this.hooks.unsent(id)
      else this.hooks.failed(id, server, result.message, false)
      // out of the outbox once the message says what became of it: a
      // copy never waits without a row here that tries or ends it
      this.leave(id)
      settle?.(result)
    }
  }

  // The passes that run now are done (for tests).
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()])
  }

  // The server stops: no new try, and no send waits on.
  close() {
    this.closed = true
    for (const wake of [...this.wakes]) wake()
  }
}
