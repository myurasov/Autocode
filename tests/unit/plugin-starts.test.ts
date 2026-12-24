/*
 * What started a session's turn, as the plugin tells the server (1.1.0-rc2;
 * the owner, 2026-11-20: a wake's cost must count the turns that OpenCode's
 * own notices start). OpenCode announces each input of a session
 * (session.inbox.enqueued) before the turn it starts and says when it was
 * delivered or cancelled; the oldest input that still waits when a turn
 * starts is what started it: a typed prompt is `user`, OpenCode's own
 * (a Subagent's result, a background shell's end) a `notice`, which names
 * its work: the command or the Subagent. And the work that outlives its
 * turn (exact attribution; the owner, 2026-11-21: "ok, lets build it!"):
 * the commands of a session that still run when its turn ends.
 */
import { describe, expect, test } from "bun:test"
import {
  CompactionRuns,
  Inputs,
  inputKind,
  inputRef,
  Shells,
  Steered,
} from "../../plugin/src/starts.ts"

// The items of OpenCode 2.3.0's session.inbox.enqueued, as seen live.
const USER = {
  type: "user",
  payload: { text: '[autocode] wake "hourly"' },
  delivery: "queue",
}
const SHELL = {
  type: "synthetic",
  payload: {
    text: '<shell id="sh_1" state="completed">',
    metadata: {
      source: "shell",
      shellID: "sh_1",
      jobID: "sh_1",
      state: "completed",
      exit: 0,
    },
  },
  delivery: "steer",
}
const SUBAGENT = {
  type: "synthetic",
  payload: {
    text: '<subagent sessionID="ses_c" state="completed">',
    metadata: { source: "subagent", childID: "ses_c", agent: "general" },
  },
  delivery: "steer",
}

// OpenCode 2.4.5's notices of its other background work (1.4.0): a Code
// Mode program, a tool's job that OpenCode took over, a video, an image.
const notice = (metadata: Record<string, unknown>) => ({
  type: "synthetic",
  payload: { text: "<background-result ...>", metadata },
  delivery: "steer",
})
const CODEMODE = notice({ source: "codemode", jobID: "job_cm1" })
const DURABLE = notice({
  source: "durable",
  tool: "generate_report",
  jobID: "job_d1",
  state: "completed",
  messageID: "msg_1",
  callID: "call_1",
})
const VIDEO = notice({
  source: "generate_video",
  jobID: "job_v1",
  state: "completed",
  path: "/work/clip.mp4",
})
const IMAGE = notice({
  source: "generate_image",
  jobID: "job_i1",
  state: "completed",
  path: "/work/x.png",
})

describe("what an input is", () => {
  test("a typed prompt is user, OpenCode's own a notice, a compaction itself; anything else by its name, or nothing", () => {
    expect(inputKind(USER)).toBe("user")
    expect(inputKind(SHELL)).toBe("notice")
    expect(inputKind(SUBAGENT)).toBe("notice")
    expect(inputKind({ type: "compaction", payload: {} })).toBe("compaction")
    expect(inputKind({ type: "move" })).toBe("move")
    for (const bad of [null, undefined, "user", {}, { type: 7 }, { type: "" }])
      expect(inputKind(bad)).toBeUndefined()
    // a name is a short word: nothing else reaches the server
    expect(inputKind({ type: "x".repeat(40) })).toBeUndefined()
    expect(inputKind({ type: "not a word" })).toBeUndefined()
  })

  test("a notice names its work: a command by its ID, a Subagent by its session; a prompt names none", () => {
    expect(inputRef(SHELL)).toBe("sh_1")
    expect(inputRef(SUBAGENT)).toBe("ses_c")
    expect(inputRef(USER)).toBeUndefined()
    for (const bad of [
      null,
      { type: "synthetic" },
      { type: "synthetic", payload: { metadata: { shellID: 7 } } },
      { type: "synthetic", payload: { metadata: { shellID: "" } } },
      {
        type: "synthetic",
        payload: { metadata: { childID: "x".repeat(300) } },
      },
    ])
      expect(inputRef(bad)).toBeUndefined()
  })

  /*
   * 1.6.7 (the review's third look): OpenCode announces somebody's /goal,
   * and each round that it goes on with it, as an input of its own. Taken
   * for a notice, it was stopped in an ended run's session, and the session
   * deleted. No tool of an agent sets a goal.
   */
  test("a goal is somebody's: it is user, under the input's own ID", () => {
    const goal = notice({ source: "goal", goalID: "g_1" })
    expect(inputKind(goal)).toBe("user")
    expect(inputRef(goal)).toBeUndefined()
    const inputs = new Inputs()
    inputs.enqueued("ses_a", "msg_01a21e50bc9fABCDefgh123456", goal)
    expect(inputs.starter("ses_a")).toEqual({
      by: "user",
      prompt: "msg_01a21e50bc9fABCDefgh123456",
    })
    for (const other of [
      { type: "synthetic" },
      { type: "synthetic", payload: null },
      { type: "synthetic", payload: { metadata: null } },
      notice({ source: "goals" }),
    ])
      expect(inputKind(other)).toBe("notice")
  })

  test("OpenCode 2.4's other background work: a Code Mode program and a tool's job by the job's ID, a video and an image by their file", () => {
    expect(inputKind(CODEMODE)).toBe("notice")
    expect(inputRef(CODEMODE)).toBe("job_cm1")
    expect(inputRef(DURABLE)).toBe("job_d1")
    // OpenCode's idle hook names a video and an image by the file, not by
    // the job: so does the notice's work
    expect(inputRef(VIDEO)).toBe("file:/work/clip.mp4")
    expect(inputRef(IMAGE)).toBe("file:/work/x.png")
    // a command's notice has a job's ID too: its own ID names it, as before
    expect(inputRef(SHELL)).toBe("sh_1")
    // a file's name that is too long names nothing; then the job's ID does
    expect(
      inputRef(
        notice({
          source: "generate_video",
          jobID: "job_v2",
          path: `/${"x".repeat(300)}`,
        }),
      ),
    ).toBe("job_v2")
    for (const bad of [
      notice({ source: "codemode" }),
      notice({ source: "codemode", jobID: 7 }),
      notice({ source: "codemode", jobID: "" }),
      notice({ source: "durable", jobID: "x".repeat(300) }),
    ])
      expect(inputRef(bad)).toBeUndefined()
  })
})

describe("what started a turn", () => {
  test("the input that waits when the turn starts; none once it was delivered or cancelled", () => {
    const inputs = new Inputs()
    expect(inputs.starter("ses_a")).toBeUndefined()
    // idle: the notice is announced, the turn starts, then it is delivered
    inputs.enqueued("ses_a", "in_1", SHELL)
    expect(inputs.starter("ses_a")).toEqual({ by: "notice", ref: "sh_1" })
    expect(inputs.starter("ses_b")).toBeUndefined()
    inputs.settled("ses_a", "in_1")
    expect(inputs.starter("ses_a")).toBeUndefined()
    // a prompt, typed or Autocode's: with its ID, which is the ID that
    // Autocode's server gave its own prompt (1.1.0-rc7: the server then
    // knows which prompt started the turn, a steer prompt's too)
    inputs.enqueued("ses_a", "msg_019ac5d1f2e0a1b2c3d4e5f6", USER)
    expect(inputs.starter("ses_a")).toEqual({
      by: "user",
      prompt: "msg_019ac5d1f2e0a1b2c3d4e5f6",
    })
    inputs.settled("ses_a", "msg_019ac5d1f2e0a1b2c3d4e5f6")
    // an ID that is none is left out
    for (const odd of ["", "a b", "x".repeat(201)]) {
      inputs.enqueued("ses_a", odd, USER)
      expect(inputs.starter("ses_a")).toEqual({ by: "user" })
      inputs.settled("ses_a", odd)
    }
    // one that was cancelled starts nothing
    inputs.enqueued("ses_a", "in_3", SUBAGENT)
    inputs.settled("ses_a", "in_3")
    expect(inputs.starter("ses_a")).toBeUndefined()
    expect(inputs.size).toBe(0)
  })

  test("of several that wait, the oldest: a prompt queued during a turn starts the next one, whatever came into the turn meanwhile", () => {
    const inputs = new Inputs()
    // during a turn: the owner queues a prompt; a shell's end joins the turn
    inputs.enqueued("ses_a", "in_1", USER)
    inputs.enqueued("ses_a", "in_2", SHELL)
    inputs.settled("ses_a", "in_2")
    // the turn ends, the next starts
    expect(inputs.starter("ses_a")).toEqual({ by: "user", prompt: "in_1" })
    inputs.settled("ses_a", "in_1")
    // two notices at once
    inputs.enqueued("ses_a", "in_3", SUBAGENT)
    inputs.enqueued("ses_a", "in_4", USER)
    expect(inputs.starter("ses_a")).toEqual({ by: "notice", ref: "ses_c" })
    // an input that is no known kind is not kept
    inputs.enqueued("ses_b", "in_5", {})
    expect(inputs.starter("ses_b")).toBeUndefined()
  })

  /*
   * 1.6.9: the notices of stopped Subagents waited in a run's session, and
   * the owner typed "continue" behind them. The turn counted as one that a
   * notice started, and was stopped as work of a run that is over.
   */
  test("whether somebody typed one of the inputs that wait, behind others too; Autocode's own prompt and a compaction are nobody's", () => {
    const inputs = new Inputs()
    const theirs = "msg_01a21e50bc9fABCDefgh123456"
    expect(inputs.typed("ses_a")).toBe(false)
    inputs.enqueued("ses_a", "in_1", SUBAGENT)
    inputs.enqueued("ses_a", "msg_019ac5d1f2e0a1b2c3d4e5f6", USER)
    inputs.enqueued("ses_a", "in_2", {
      type: "compaction",
      payload: {},
      delivery: "queue",
    })
    expect(inputs.typed("ses_a")).toBe(false)
    inputs.enqueued("ses_a", theirs, USER)
    expect(inputs.typed("ses_a")).toBe(true)
    // the starter is named as before: the costs go by it
    expect(inputs.starter("ses_a")).toEqual({ by: "notice", ref: "ses_c" })
    expect(inputs.typed("ses_b")).toBe(false)
    inputs.settled("ses_a", theirs)
    expect(inputs.typed("ses_a")).toBe(false)
    // a goal that somebody set is theirs too
    inputs.enqueued("ses_b", "in_3", SHELL)
    inputs.enqueued("ses_b", "in_4", {
      type: "synthetic",
      payload: { text: "g", metadata: { source: "goal" } },
      delivery: "queue",
    })
    expect(inputs.typed("ses_b")).toBe(true)
  })

  test("a deleted session is forgotten; a lost event stream forgets all; a session's list stays short", () => {
    const inputs = new Inputs()
    inputs.enqueued("ses_a", "in_1", USER)
    inputs.enqueued("ses_b", "in_2", SHELL)
    inputs.forget("ses_a")
    expect(inputs.starter("ses_a")).toBeUndefined()
    expect(inputs.starter("ses_b")?.by).toBe("notice")
    // events were missed: what waits is not known any more
    inputs.clear()
    expect(inputs.starter("ses_b")).toBeUndefined()
    // deliveries never seen: only the newest 50 are kept
    for (let i = 0; i < 80; i++)
      inputs.enqueued("ses_c", `in_${i}`, i < 30 ? USER : SHELL)
    expect(inputs.size).toBe(50)
    expect(inputs.starter("ses_c")?.by).toBe("notice")
  })
})

/*
 * Exact attribution: OpenCode says when a command starts (shell.created:
 * its ID and its session) and ends (shell.exited: its ID), for every
 * command, in the foreground too. Only one that still runs when its
 * session's turn ends outlives the turn: that one is reported, once.
 */
describe("the commands that outlive their turn", () => {
  test("those of the session that still run when its turn ends, once; one that ended in the turn is none", () => {
    const shells = new Shells()
    shells.created("sh_fg", "ses_a")
    shells.exited("sh_fg")
    shells.created("sh_bg", "ses_a")
    shells.created("sh_other", "ses_b")
    expect(shells.take("ses_a")).toEqual(["sh_bg"])
    // reported: not again at the next turn's end, though it still runs
    expect(shells.take("ses_a")).toEqual([])
    expect(shells.take("ses_b")).toEqual(["sh_other"])
    // an end that was never seen started (the plugin was loaded later)
    shells.exited("sh_unknown")
    expect(shells.size).toBe(0)
  })

  test("a deleted session's are forgotten; a lost event stream forgets all; at most 500 are kept", () => {
    const shells = new Shells()
    shells.created("sh_1", "ses_a")
    shells.created("sh_2", "ses_b")
    shells.forget("ses_a")
    expect(shells.take("ses_a")).toEqual([])
    shells.clear()
    expect(shells.take("ses_b")).toEqual([])
    for (let i = 0; i < 600; i++) shells.created(`sh_${i}`, "ses_c")
    expect(shells.size).toBe(500)
    expect(shells.take("ses_c")[0]).toBe("sh_100")
    // what is no ID or no session is not kept
    shells.created("", "ses_a")
    shells.created("sh_x", "")
    shells.created(7 as any, "ses_a")
    expect(shells.size).toBe(0)
  })
})

/*
 * 1.6.4 (the owner, 2026-12-22: "how did gaming master's context grow to
 * 600+k?"): OpenCode runs a prompt that was typed while a compaction ran in
 * the compaction's own execution. Seen on 2.4.5: session.execution.started,
 * the compaction's session.inbox.delivered, session.compaction.started, the
 * prompt's session.inbox.enqueued, session.compaction.ended, the prompt's
 * session.inbox.delivered, its steps, one session.execution.succeeded.
 */
describe("the turn that follows a compaction in its own execution", () => {
  const COMPACTION = { type: "compaction", payload: {}, delivery: "queue" }
  const TYPED = {
    type: "user",
    payload: { text: "typed during the compaction" },
    delivery: "steer",
  }

  test("an input is taken as it is delivered: what it was, once", () => {
    const inputs = new Inputs()
    inputs.enqueued("ses_a", "msg_c", COMPACTION)
    inputs.enqueued("ses_a", "msg_t", TYPED)
    expect(inputs.take("ses_a", "msg_c")).toEqual({ by: "compaction" })
    expect(inputs.take("ses_a", "msg_c")).toBeUndefined()
    expect(inputs.take("ses_b", "msg_t")).toBeUndefined()
    expect(inputs.take("ses_a", "msg_t")).toEqual({
      by: "user",
      prompt: "msg_t",
    })
    expect(inputs.size).toBe(0)
  })

  test("an input delivered after the compaction that started the execution has ended starts a turn of its own, once", () => {
    const inputs = new Inputs()
    const runs = new CompactionRuns()
    inputs.enqueued("ses_a", "msg_c", COMPACTION)
    runs.started("ses_a", inputs.starter("ses_a")?.by)
    // the compaction itself is delivered: no turn of its own
    expect(runs.follows("ses_a", inputs.take("ses_a", "msg_c"))).toBe(false)
    inputs.enqueued("ses_a", "msg_t", TYPED)
    // not before OpenCode said that the compaction ended
    expect(runs.follows("ses_a", { by: "user", prompt: "msg_t" })).toBe(false)
    runs.compactionEnded("ses_a")
    expect(runs.follows("ses_a", inputs.take("ses_a", "msg_t"))).toBe(true)
    // what comes into that turn later is part of it
    expect(runs.follows("ses_a", { by: "notice", ref: "sh_1" })).toBe(false)
  })

  test("not in an execution that something else started, not for another compaction, not after the execution ended", () => {
    const runs = new CompactionRuns()
    // a typed prompt started it; a compaction ran in its middle
    runs.started("ses_a", "user")
    runs.compactionEnded("ses_a")
    expect(runs.follows("ses_a", { by: "user", prompt: "msg_t" })).toBe(false)
    // a second compaction behind the first is no turn
    runs.started("ses_a", "compaction")
    runs.compactionEnded("ses_a")
    expect(runs.follows("ses_a", { by: "compaction" })).toBe(false)
    expect(runs.follows("ses_a", undefined)).toBe(false)
    // the execution ended: the next input starts its own, as ever
    runs.ended("ses_a")
    expect(runs.follows("ses_a", { by: "user", prompt: "msg_t" })).toBe(false)
    // a lost event stream forgets all
    runs.started("ses_b", "compaction")
    runs.compactionEnded("ses_b")
    runs.clear()
    expect(runs.follows("ses_b", { by: "user" })).toBe(false)
  })
})

/*
 * 1.6.5 (the owner, 2026-12-22: "implement, cut a release"): the plugin
 * reports the delivery of a prompt that it put into a running turn, and of
 * no other input.
 */
describe("the prompts that the plugin steered", () => {
  test("one is known until its delivery is announced, once", () => {
    const steered = new Steered()
    steered.add("msg_1")
    steered.add("msg_2")
    expect(steered.delete("msg_typed_by_the_owner")).toBe(false)
    expect(steered.delete("msg_1")).toBe(true)
    expect(steered.delete("msg_1")).toBe(false)
    expect(steered.size).toBe(1)
    // events were missed: what was delivered is not known
    steered.clear()
    expect(steered.delete("msg_2")).toBe(false)
  })

  test("at most 50 are kept: the oldest goes", () => {
    const steered = new Steered()
    for (let i = 0; i < 60; i++) steered.add(`msg_${i}`)
    expect(steered.size).toBe(50)
    expect(steered.delete("msg_9")).toBe(false)
    expect(steered.delete("msg_10")).toBe(true)
  })
})
