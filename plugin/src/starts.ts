/*
 * What started a session's turn (1.1.0-rc2; the owner, 2026-11-20: a wake's
 * cost must count the turns that OpenCode's own notices start). OpenCode
 * announces each input of a session before the turn it starts, and says
 * when it was delivered or cancelled (seen on 2.3.0 in an idle session:
 * session.inbox.enqueued, 2 ms later session.execution.started, then
 * session.inbox.delivered). A typed prompt, the owner's or Autocode's, is
 * `user`; OpenCode's own input, a Subagent's result or a background
 * shell's end, is `synthetic`: a `notice` here. The oldest input that still
 * waits when a turn starts is what started it.
 *
 * Exact attribution (the owner, 2026-11-21: "ok, lets build it!"): a notice
 * names its work, the command or the Subagent, and the server is told which
 * work outlives its turn, so that the notice's turn and a Subagent's steps
 * count for the wake whose turn started the work. A Subagent is reported
 * when its session is created; a command (OpenCode says shell.created and
 * shell.exited for every one, in the foreground too) when it still runs at
 * its session's turn end.
 */

import { isAutocodePrompt } from "@autocode/shared"

// The most inputs kept for one session (their deliveries were never seen).
const KEPT = 50

/*
 * An inbox item's kind, as the server is told: "user", "notice" (OpenCode's
 * synthetic input), "compaction", or the item's own type when it is another
 * short word; nothing for what is no item.
 *
 * Somebody's goal (/goal) is a synthetic input too, and so is each round
 * that OpenCode goes on with it: it is "user" here (1.6.7). As a notice it
 * was stopped in an ended run's session. No tool of an agent sets a goal.
 */
export function inputKind(item: unknown): string | undefined {
  const type = (item as { type?: unknown } | null | undefined)?.type
  if (typeof type !== "string" || !/^[a-z][a-z-]{0,23}$/.test(type))
    return undefined
  if (type !== "synthetic") return type
  const source = (item as any).payload?.metadata?.source
  return source === "goal" ? "user" : "notice"
}

// A name for a piece of work, as the server keeps it: a short string.
const named = (ref: unknown): ref is string =>
  typeof ref === "string" && ref !== "" && ref.length <= 200

// A video's or an image's name: its file. OpenCode's idle hook lists them
// by the file, not by the job that makes them.
export function fileRef(path: unknown): string | undefined {
  if (typeof path !== "string" || !path) return undefined
  const ref = `file:${path}`
  return named(ref) ? ref : undefined
}

/*
 * The work a notice belongs to, from the input's metadata: a background
 * command's ID (shellID) or a Subagent's session (childID); from OpenCode
 * 2.4 (1.4.0) also a video's or an image's file, and the job's ID of a
 * Code Mode program or of a tool's call that OpenCode took over into the
 * background (source `codemode`, `durable`). None for any other input.
 */
export function inputRef(item: unknown): string | undefined {
  if (inputKind(item) !== "notice") return undefined
  const meta = (item as any)?.payload?.metadata
  for (const ref of [meta?.shellID, meta?.childID]) if (named(ref)) return ref
  if (meta?.source === "generate_video" || meta?.source === "generate_image") {
    const file = fileRef(meta?.path)
    if (file) return file
  }
  return named(meta?.jobID) ? meta.jobID : undefined
}

/*
 * What started a turn: the input's kind; for a notice its work; for a
 * typed prompt its ID (1.1.0-rc7). OpenCode announces a prompt under the
 * ID it was given, and Autocode's server gives each of its prompts one: so
 * the server knows which of its prompts started the turn, also a steer
 * prompt that came just after the turn it was meant for had ended.
 */
export interface Starter {
  by: string
  ref?: string
  prompt?: string
}

// A prompt's ID as OpenCode and Autocode's server write them.
const PROMPT_ID = /^[A-Za-z0-9_-]{1,200}$/

// The inputs that wait in each session, oldest first.
export class Inputs {
  private readonly waiting = new Map<string, Map<string, Starter>>()

  // OpenCode announced an input (session.inbox.enqueued).
  enqueued(session: string, id: string, item: unknown) {
    const kind = inputKind(item)
    if (!kind) return
    const ref = inputRef(item)
    const list = this.waiting.get(session) ?? new Map<string, Starter>()
    list.set(id, {
      by: kind,
      ...(ref ? { ref } : {}),
      ...(kind === "user" && PROMPT_ID.test(id) ? { prompt: id } : {}),
    })
    while (list.size > KEPT) list.delete(list.keys().next().value as string)
    this.waiting.set(session, list)
  }

  // It was delivered into a turn, or cancelled.
  settled(session: string, id: string) {
    const list = this.waiting.get(session)
    if (!list?.delete(id)) return
    if (!list.size) this.waiting.delete(session)
  }

  // It was delivered: what it was (1.6.4), and it waits no more.
  take(session: string, id: string): Starter | undefined {
    const starter = this.waiting.get(session)?.get(id)
    this.settled(session, id)
    return starter
  }

  // What starts the turn that starts now: the oldest input that waits.
  starter(session: string): Starter | undefined {
    return this.waiting.get(session)?.values().next().value
  }

  /*
   * Whether somebody typed one of the inputs that wait (1.6.9): a prompt
   * that is not Autocode's, or a goal. The turn takes them all: notices of
   * stopped Subagents wait until somebody goes on in their session, and
   * are older than what is typed then.
   */
  typed(session: string): boolean {
    for (const input of this.waiting.get(session)?.values() ?? [])
      if (input.by === "user" && !isAutocodePrompt(input.prompt)) return true
    return false
  }

  forget(session: string) {
    this.waiting.delete(session)
  }

  // Events were missed (the stream ended): what waits is not known.
  clear() {
    this.waiting.clear()
  }

  get size(): number {
    let n = 0
    for (const list of this.waiting.values()) n += list.size
    return n
  }
}

/*
 * The prompts that the plugin put into a running turn (OpenCode's steer
 * delivery) and whose delivery OpenCode has not announced yet (1.6.5; the
 * owner, 2026-12-22: "implement, cut a release"). OpenCode delivers such a
 * prompt at the turn's next step, after the running tool calls; the server
 * is told when it did, since a wait of the agent's would hold it back
 * (spec, Messages: "A wait never holds back what Autocode has put into the
 * turn"). At most KEPT are kept: one whose delivery was never seen goes.
 */
export class Steered {
  private readonly ids = new Set<string>()

  add(id: string) {
    this.ids.add(id)
    while (this.ids.size > KEPT)
      this.ids.delete(this.ids.values().next().value as string)
  }

  // Whether it was one of them; it is no more.
  delete(id: string): boolean {
    return this.ids.delete(id)
  }

  // Events were missed (the stream ended): what was delivered is not known.
  clear() {
    this.ids.clear()
  }

  get size(): number {
    return this.ids.size
  }
}

/*
 * The executions that a compaction started (1.6.4; the owner, 2026-12-22:
 * "how did gaming master's context grow to 600+k?"). OpenCode runs an input
 * that came while a compaction ran in the compaction's own execution, with
 * no idle between (seen on 2.4.5: session.compaction.ended, then the
 * input's session.inbox.delivered, and one session.execution.succeeded at
 * the end of all). Through 1.6.3 the server took that whole turn for the
 * compaction. The first input that is delivered in such an execution after
 * OpenCode said that the compaction ended starts a turn of its own.
 */
export class CompactionRuns {
  // the session's running execution: whether its compaction has ended
  private readonly runs = new Map<string, boolean>()

  // An execution started: `by`, the kind of the input that started it.
  started(session: string, by: string | undefined) {
    if (by === "compaction") this.runs.set(session, false)
    else this.runs.delete(session)
  }

  // OpenCode said that the session's compaction ended, or failed.
  compactionEnded(session: string) {
    if (this.runs.has(session)) this.runs.set(session, true)
  }

  // An input was delivered: whether it starts a turn of its own (once).
  follows(session: string, input: Starter | undefined): boolean {
    if (!input || input.by === "compaction") return false
    if (this.runs.get(session) !== true) return false
    this.runs.delete(session)
    return true
  }

  // The execution ended.
  ended(session: string) {
    this.runs.delete(session)
  }

  // Events were missed (the stream ended): what runs is not known.
  clear() {
    this.runs.clear()
  }
}

// The most commands kept in all (their ends were never seen).
const SHELLS_KEPT = 500

/*
 * The commands that run now, by their session. One that still runs when its
 * session's turn ends outlives the turn: it is taken then, once, to be
 * reported as that turn's work.
 */
export class Shells {
  private readonly running = new Map<string, string>()

  // OpenCode started a command (shell.created).
  created(id: string, session: string) {
    if (
      typeof id !== "string" ||
      !id ||
      typeof session !== "string" ||
      !session
    )
      return
    this.running.set(id, session)
    while (this.running.size > SHELLS_KEPT)
      this.running.delete(this.running.keys().next().value as string)
  }

  // It ended (shell.exited).
  exited(id: string) {
    this.running.delete(id)
  }

  // The session's commands that still run, taken out: its turn ended.
  take(session: string): string[] {
    const out: string[] = []
    for (const [id, of] of this.running)
      if (of === session) {
        out.push(id)
        this.running.delete(id)
      }
    return out
  }

  forget(session: string) {
    this.take(session)
  }

  // Events were missed (the stream ended): what runs is not known.
  clear() {
    this.running.clear()
  }

  get size(): number {
    return this.running.size
  }
}
