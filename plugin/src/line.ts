/*
 * One poll for all the folders of an OpenCode process (1.6.9).
 *
 * OpenCode loads the plugin once for every open folder, all of them in one
 * process, and Bun lets a process have 256 requests open at the same time.
 * With a long poll for each folder, an OpenCode with more folders than that
 * had no room left: every other request of it waited, its calls to models
 * too (2026-12-24: a project's scripts worked in a new temp folder for each
 * call, and 320 folders were loaded).
 *
 * So the folders that talk to the same server with the same token share one
 * poll, the line's. Each stays a host of its own, with its own hello, events
 * and errors (channel.ts). When a folder comes or goes, a new poll asks for
 * all of them, and the server ends the older one: a poll that may be answered
 * at that moment is not cut off, so no instruction is lost with it. Only when
 * the newest poll fails, or the last folder leaves, are the ones that are
 * still open cut off: nobody would read their answers any more.
 *
 * OpenCode evaluates the plugin's file anew for every folder (2.4.5). The
 * folders find each other's line on globalThis, and it is made of the code of
 * the one that made it: nothing here or of it may be judged by its class.
 */

import { VERSION } from "@autocode/shared"
import type { Instruction } from "./channel.ts"
import { request, ServerError } from "./client.ts"

// How long a folder that comes or goes waits for others to come along.
const TOGETHER_MS = 50
// A poll that is over sooner than this, with nothing in it and no newer one
// behind it, is none that a server of ours answers: the next one waits.
const TOO_SOON_MS = 100
const PAUSE_MS = 1000

export interface Folder {
  host: string
  instance: string
  // Its instructions, as they come.
  take: (instructions: Instruction[]) => void
}

interface Poll {
  // The folders it asks for.
  seats: Map<string, Seat>
  abort: AbortController
  // When its request has ended, however it did.
  over: Promise<void>
}

const keyOf = (f: { host: string; instance: string }) =>
  `${f.instance} ${f.host}`

const isObject = (v: unknown): v is Record<string, any> =>
  typeof v === "object" && v !== null

/*
 * A folder's place in the line, from its hello until it leaves or fails: an
 * error ends it, and the folder comes back with its next hello.
 */
export class Seat {
  private waiting?: { resolve: () => void; reject: (err: Error) => void }
  private failure?: Error

  constructor(
    private readonly line: Line,
    readonly folder: Folder,
  ) {}

  // Until a poll that asks for this folder has ended well, or the signal
  // aborts; rejects with what ended the folder's place.
  async turn(signal: AbortSignal): Promise<void> {
    if (this.failure) throw this.failure
    if (signal.aborted) return
    await new Promise<void>((resolve, reject) => {
      const over = () => {
        this.waiting = undefined
        signal.removeEventListener("abort", stop)
      }
      const stop = () => {
        over()
        resolve()
      }
      this.waiting = {
        resolve: stop,
        reject: (err) => {
          over()
          reject(err)
        },
      }
      signal.addEventListener("abort", stop)
    })
  }

  // The last one to leave waits for the end of the request it cuts off.
  leave(): Promise<void> {
    return this.line.leave(this)
  }

  done() {
    this.waiting?.resolve()
  }

  fail(err: Error) {
    this.failure = err
    this.waiting?.reject(err)
  }
}

export class Line {
  private readonly id = crypto.randomUUID()
  private readonly seats = new Set<Seat>()
  private seq = 0
  private wait = 50
  private newest?: Poll
  // Those whose request has not ended: the newest, and older ones that the
  // server has not ended yet.
  private readonly open = new Set<Poll>()
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly url: string,
    private readonly token: string,
    // Nobody is in the line any more.
    private readonly closed: () => void,
  ) {}

  join(folder: Folder, wait: number): Seat {
    const seat = new Seat(this, folder)
    this.seats.add(seat)
    this.wait = wait
    this.again(TOGETHER_MS)
    return seat
  }

  async leave(seat: Seat) {
    if (!this.seats.delete(seat)) return
    if (this.seats.size) this.again(TOGETHER_MS)
    else await this.close()
  }

  private async close() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.newest = undefined
    this.closed()
    await this.cut()
  }

  // Cuts off the polls that are open: one left at the server would take the
  // folders' next instructions, and nobody would read them.
  private async cut() {
    const open = [...this.open]
    for (const poll of open) poll.abort.abort()
    await Promise.all(open.map((poll) => poll.over))
  }

  // A new poll for all, with those that come or go until then.
  private again(ms: number) {
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      this.poll()
    }, ms)
  }

  private drop(seat: Seat, err: Error) {
    if (this.seats.delete(seat)) seat.fail(err)
  }

  /*
   * What an answer has for a folder: its instructions, or an error. What is
   * nothing of the kind is passed over, and instructions that the folder
   * cannot take end its place: it says hello again. The line goes on.
   */
  private give(mine: Poll, entry: unknown) {
    if (!isObject(entry)) return
    const { host, instance, instructions, error } = entry
    const seat = mine.seats.get(keyOf({ host, instance }))
    // (one that left meanwhile: its instructions come again to the next)
    if (!seat || !this.seats.has(seat)) return
    if (error)
      return this.drop(
        seat,
        new ServerError(
          Number(error.status),
          String(error.code),
          String(error.message),
        ),
      )
    if (!Array.isArray(instructions)) return
    try {
      seat.folder.take(instructions)
    } catch (err) {
      this.drop(seat, err as Error)
    }
  }

  private poll() {
    const mine: Poll = {
      seats: new Map([...this.seats].map((s) => [keyOf(s.folder), s])),
      abort: new AbortController(),
      over: Promise.resolve(),
    }
    this.newest = mine
    this.open.add(mine)
    mine.over = this.ask(mine)
  }

  private async ask(mine: Poll) {
    const started = performance.now()
    let entries: unknown[]
    try {
      const answer = await request(
        this.url,
        this.token,
        "POST",
        "/v1/hosts/next",
        {
          line: this.id,
          seq: ++this.seq,
          wait: this.wait,
          hosts: [...mine.seats.values()].map(({ folder }) => ({
            host: folder.host,
            instance: folder.instance,
          })),
        },
        (this.wait + 15) * 1000,
        mine.abort.signal,
      )
      entries = Array.isArray(answer?.hosts) ? answer.hosts : []
    } catch (err) {
      this.open.delete(mine)
      // (an older poll's failure says nothing: the newer one asks for all)
      if (this.newest !== mine) return
      this.newest = undefined
      for (const seat of mine.seats.values()) this.drop(seat, err as Error)
      void this.cut()
      if (!this.seats.size) void this.close()
      return
    }
    this.open.delete(mine)
    for (const entry of entries) this.give(mine, entry)
    if (this.newest !== mine) return
    this.newest = undefined
    for (const seat of mine.seats.values()) seat.done()
    if (!this.seats.size) void this.close()
    else if (!entries.length && performance.now() - started < TOO_SOON_MS)
      this.again(PAUSE_MS)
    else if (!this.timer) this.poll()
  }
}

/*
 * The process's lines, one for each server and token. Kept on globalThis,
 * under this version's name: whether OpenCode loads the plugin's file once
 * or anew for each folder, its folders find the same line, and two versions
 * (while an update is loaded) never share one.
 */
const KEY = Symbol.for(`autocode.lines ${VERSION}`)

export function lineFor(url: string, token: string): Line {
  const all = globalThis as unknown as Record<symbol, Map<string, Line>>
  all[KEY] ??= new Map()
  const lines = all[KEY]
  const key = `${token} ${url}`
  let line = lines.get(key)
  if (!line) {
    const made: Line = new Line(url, token, () => {
      if (lines.get(key) === made) lines.delete(key)
    })
    line = made
    lines.set(key, line)
  }
  return line
}
