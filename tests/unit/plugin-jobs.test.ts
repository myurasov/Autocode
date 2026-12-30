/*
 * The plugin's tier 0f parts: a spawn instruction becomes a session in the
 * folder (title, model and variant, OpenCode agent); a remove instruction
 * removes it; autocode_me jobs, run and finish; the turn's last reply is
 * found in the session's messages; a registered session's title (the owner,
 * 2026-11-17: "@<agent-id>"), but a run's.
 */
import { describe, expect, test } from "bun:test"
import { processUp } from "../../plugin/src/config.ts"
import { guideText, helpText, TOPICS } from "../../plugin/src/guide.ts"
import {
  agentTitle,
  Background,
  backgroundCount,
  backgroundRefs,
  commandCount,
  lastReply,
  Stopping,
  spawnInput,
  subagentSessions,
  usedSince,
} from "../../plugin/src/jobs.ts"
import { ME_TOOL, runMe } from "../../plugin/src/tools.ts"

/*
 * 1.6.13: for how long the plugin's OpenCode has run, which tells the server
 * whether a command that a run waited for still can. A Mac that slept does
 * not count its sleep in process.uptime() (the review): the command would be
 * said to be gone.
 */
describe("for how long the process has run", () => {
  test("a sleep counts, and a clock that was set back takes nothing off", () => {
    // started 100 s ago by the clock, 40 s of it asleep
    expect(processUp(1_100_000, 1_000_000, 60)).toBe(100)
    // the clock went back by an hour since
    expect(processUp(1_100_000 - 3_600_000, 1_000_000, 100)).toBe(100)
  })

  test("of this process: what the system says", () => {
    expect(Math.abs(processUp() - process.uptime())).toBeLessThan(5)
  })
})

describe("a registered session's title", () => {
  test("@ and its agent ID; none for a run's session, or once unregistered", () => {
    expect(agentTitle("kaggle:casmi26:master", false)).toBe(
      "@kaggle:casmi26:master",
    )
    // a run's session keeps its run's title
    expect(agentTitle("mail:2026-10-28T12:00", true)).toBeNull()
    expect(agentTitle(null, false)).toBeNull()
  })
})

/*
 * OpenCode 2.3 runs Subagents (and makes images) in the background: its idle
 * hook lists what still works when a session's model work is done. The
 * adversarial review before 1.0.0: an image counts like a Subagent (it comes
 * back later too; a background shell is the session's own choice), and a
 * turn's count is the one of its own idle hook, also when the events are
 * handled a turn late.
 */
describe("background work when a turn ends", () => {
  const sub = { kind: "subagent", childSessionID: "ses_c" }
  test("Subagents and images count; shells do not", () => {
    expect(
      backgroundCount([
        sub,
        sub,
        { kind: "image", path: "/x.png" },
        { kind: "shell", shellID: "sh_1" },
      ]),
    ).toBe(3)
    expect(backgroundCount([{ kind: "shell" }])).toBe(0)
    expect(backgroundCount(undefined)).toBe(0)
    expect(backgroundCount("x")).toBe(0)
  })

  test("commands are counted by themselves (1.6.13)", () => {
    expect(
      commandCount([
        sub,
        { kind: "shell", shellID: "sh_1" },
        { kind: "image", path: "/x.png" },
        { kind: "shell", shellID: "sh_2" },
        null,
      ]),
    ).toBe(2)
    for (const none of [[], undefined, "x", [sub], [{ kind: "automation" }]])
      expect(commandCount(none)).toBe(0)
  })

  test("OpenCode 2.4's video jobs and Code Mode programs count too; an automation does not", () => {
    expect(
      backgroundCount([
        { kind: "video", sessionID: "ses_a", path: "/x.mp4" },
        { kind: "codemode", sessionID: "ses_a", jobID: "job_1" },
        { kind: "shell", shellID: "sh_1" },
        { kind: "automation" },
      ]),
    ).toBe(2)
  })

  test("the work that outlives the turn, by the name its notice will carry: a Code Mode program's job, a video's and an image's file", () => {
    expect(
      backgroundRefs([
        sub,
        { kind: "image", sessionID: "ses_a", path: "/x.png", model: "m" },
        { kind: "video", sessionID: "ses_a", path: "/x.mp4" },
        { kind: "codemode", sessionID: "ses_a", jobID: "job_1" },
        // a Subagent is reported when its session starts, a command when
        // it outlives its turn: not from here
        { kind: "shell", sessionID: "ses_a", shellID: "sh_1", command: "x" },
      ]),
    ).toEqual(["file:/x.png", "file:/x.mp4", "job_1"])
    // what has no name, or one too long, is left out; a list of another
    // shape gives none
    expect(
      backgroundRefs([
        { kind: "codemode" },
        { kind: "codemode", jobID: 7 },
        { kind: "video", path: `/${"x".repeat(300)}` },
        { kind: "image", path: "" },
        null,
      ]),
    ).toEqual([])
    expect(backgroundRefs(undefined)).toEqual([])
    expect(backgroundRefs("x")).toEqual([])
  })

  test("a turn's end takes the work of its own idle hook with the count", () => {
    const b = new Background()
    b.note("ses_a", 1000, 2, ["job_1", "file:/x.mp4"], 3)
    b.note("ses_a", 2000, 0)
    expect(b.takeAll("ses_a", 1005)).toEqual({
      count: 2,
      refs: ["job_1", "file:/x.mp4"],
      commands: 3,
    })
    const none = { count: 0, refs: [], commands: 0 }
    expect(b.takeAll("ses_a", 2001)).toEqual(none)
    expect(b.takeAll("ses_a", 3000)).toEqual(none)
  })

  test("each turn's end takes the count of its own idle hook, by time", () => {
    const b = new Background()
    // turn 1 ends with one Subagent; before its end is handled, turn 2 has
    // run and ended with none
    b.note("ses_a", 1000, 1)
    b.note("ses_a", 2000, 0)
    expect(b.take("ses_a", 1005)).toBe(1)
    expect(b.take("ses_a", 2001)).toBe(0)
    // nothing noted for a turn (its idle hook did not run): none
    expect(b.take("ses_a", 3000)).toBe(0)
    // the newest of several not after the turn's end; older ones go with it
    b.note("ses_a", 4000, 2)
    b.note("ses_a", 4100, 3)
    b.note("ses_a", 9000, 7)
    expect(b.take("ses_a", 4200)).toBe(3)
    expect(b.take("ses_a", 4300)).toBe(0)
    expect(b.take("ses_a", 9000)).toBe(7)
    // another session's are its own; a session that is gone is forgotten
    b.note("ses_b", 100, 4)
    expect(b.take("ses_a", 200)).toBe(0)
    b.forget("ses_b")
    expect(b.take("ses_b", 200)).toBe(0)
    expect(b.size).toBe(0)
  })

  test("only the newest few are kept for a session whose turn ends are never seen", () => {
    const b = new Background()
    for (let i = 0; i < 1000; i++) b.note("ses_a", i, 1)
    expect(b.size).toBeLessThanOrEqual(50)
    expect(b.take("ses_a", 999)).toBe(1)
  })
})

/*
 * The review before 1.0.0, proven on OpenCode 2.3.0 (tests/e2e/stop-all):
 * an interrupt of a session leaves its Subagents at work, and their result
 * then starts a turn in it. Stop All interrupts them too: the sessions under
 * it, deepest first.
 */
describe("the Subagent sessions under a session", () => {
  const tree: Record<string, string[]> = {
    ses_a: ["ses_b", "ses_c"],
    ses_b: ["ses_d"],
    ses_d: ["ses_e"],
  }
  const list = async (parent: string) => tree[parent] ?? []

  test("its children and theirs, each after the ones under it; not itself", async () => {
    expect(await subagentSessions(list, "ses_a")).toEqual([
      "ses_e",
      "ses_d",
      "ses_b",
      "ses_c",
    ])
    expect(await subagentSessions(list, "ses_c")).toEqual([])
  })

  test("a loop, a list that fails and a very deep tree end", async () => {
    const loop = async (parent: string) =>
      parent === "ses_a" ? ["ses_b"] : ["ses_a", "ses_b"]
    expect(await subagentSessions(loop, "ses_a")).toEqual(["ses_b"])
    const broken = async (parent: string) => {
      if (parent === "ses_b") throw new Error("gone")
      return tree[parent] ?? []
    }
    // what could be read is still stopped
    expect(await subagentSessions(broken, "ses_a")).toEqual(["ses_b", "ses_c"])
    const deep = async (parent: string) => [`${parent}x`]
    expect((await subagentSessions(deep, "s")).length).toBe(5)
    const wide = async (parent: string) =>
      parent === "s" ? Array.from({ length: 500 }, (_, i) => `c${i}`) : []
    expect((await subagentSessions(wide, "s")).length).toBe(100)
  })
})

/*
 * Proven on OpenCode 2.3.0: a Subagent that is interrupted tells its
 * session, and that notice starts a turn there, in an agent Stop All just
 * stopped. For a short while after the interrupt such a turn is stopped too.
 */
describe("a session stopped together with its Subagents", () => {
  test("a turn that starts there soon after is one to stop; later ones are not", () => {
    const s = new Stopping(10_000)
    expect(s.stops("ses_a", 1000)).toBe(false)
    s.mark("ses_a", 1000)
    expect(s.stops("ses_a", 1020)).toBe(true)
    // each Subagent's notice may start one
    expect(s.stops("ses_a", 9000)).toBe(true)
    expect(s.stops("ses_b", 1020)).toBe(false)
    expect(s.stops("ses_a", 11_001)).toBe(false)
    expect(s.size).toBe(0)
  })

  test("what Autocode types after it (the agent was resumed) is not stopped", () => {
    const s = new Stopping(10_000)
    s.mark("ses_a", 1000)
    s.forget("ses_a")
    expect(s.stops("ses_a", 1020)).toBe(false)
  })
})

describe("spawn", () => {
  test("a session in this folder with the job's model, variant and agent", () => {
    expect(
      spawnInput("/work", {
        run: "mail:2026-10-28T12:00",
        title: "mail:2026-10-28T12:00",
        model: "openai/gpt-5.5",
        variant: "high",
        agent: "build",
      }),
    ).toEqual({
      title: "mail:2026-10-28T12:00",
      location: { directory: "/work" },
      model: { providerID: "openai", id: "gpt-5.5", variant: "high" },
      agent: "build",
    })
    expect(
      spawnInput("/work", { run: "x", title: "x", model: "fake/main" }),
    ).toEqual({
      title: "x",
      location: { directory: "/work" },
      model: { providerID: "fake", id: "main" },
    })
  })
})

describe("the last reply", () => {
  test("the newest assistant message's text", () => {
    const messages = [
      { type: "user", content: [{ type: "text", text: "go" }] },
      {
        type: "assistant",
        time: { created: 2 },
        content: [
          { type: "text", text: "first" },
          { type: "tool", name: "shell" },
          { type: "text", text: "and the end" },
        ],
      },
      {
        type: "assistant",
        time: { created: 1 },
        content: [{ type: "text", text: "older" }],
      },
    ]
    expect(lastReply(messages)).toBe("first\nand the end")
    expect(lastReply([])).toBeNull()
  })
})

describe("autocode_me jobs, run and finish", () => {
  const call = (answers: Record<string, unknown>, calls: any[] = []) =>
    (async (method: string, path: string, body?: unknown) => {
      calls.push([`${method} ${path}`, body])
      return answers[`${method} ${path}`] as any
    }) as any

  test("the actions are described", () => {
    const actions = (ME_TOOL.input.properties.action as any).enum
    for (const a of ["jobs", "run", "finish"]) expect(actions).toContain(a)
    expect(ME_TOOL.description).toContain("finish (result")
  })

  test("jobs lists them; run starts one; finish ends a run", async () => {
    const calls: any[] = []
    const c = call(
      {
        "GET /v1/jobs": {
          jobs: [{ name: "mail", description: "Summarizes mail" }],
        },
        "POST /v1/jobs/mail/run": { run: { id: "mail:2026-10-28T12:00" } },
        "POST /v1/me/finish": { finished: "mail:2026-10-28T12:00" },
      },
      calls,
    )
    expect(await runMe({ action: "jobs" }, c)).toBe(
      "Jobs you can run (autocode_me action=run job=NAME text=...; " +
        "action=job_show job=NAME shows one whole):\n" +
        "mail: Summarizes mail",
    )
    // 1.6.2 (the owner, 2026-12-19: "yes"): each job with how many runs it
    // may have at a time and how many work now; a server older than that
    // says neither, and the line is as before
    const now = call(
      {
        "GET /v1/jobs": {
          jobs: [
            {
              name: "build",
              description: "Builds a lane",
              max_runs: 3,
              running: 2,
            },
            { name: "mail", description: "", max_runs: 1, running: 0 },
            { name: "old", description: "From an older server" },
            // (the review before 1.6.2) numbers that are none print none
            { name: "odd", description: "", max_runs: "3", running: 1 },
            { name: "half", description: "", max_runs: 2 },
          ],
        },
      },
      [],
    )
    expect(await runMe({ action: "jobs" }, now)).toBe(
      "Jobs you can run (autocode_me action=run job=NAME text=...; " +
        "action=job_show job=NAME shows one whole):\n" +
        "build: Builds a lane (runs at a time: 3; running now: 2)\n" +
        "mail (runs at a time: 1; running now: 0)\n" +
        "old: From an older server\n" +
        "odd\n" +
        "half",
    )
    expect(
      await runMe({ action: "run", job: "mail", text: "urgent" } as any, c),
    ).toBe(
      "Started run mail:2026-10-28T12:00; its result comes to you as a " +
        "message from autocode (result of run ...).",
    )
    expect(
      await runMe({ action: "finish", result: "five lines" } as any, c),
    ).toBe(
      // 1.6.6: a session that works on after finish is stopped
      "Finished run mail:2026-10-28T12:00; the result is on its way. " +
        "End your turn now, with no further tool call: a session that " +
        "works on is stopped.",
    )
    expect(calls.map(([k, b]) => [k, b])).toEqual([
      ["GET /v1/jobs", undefined],
      ["POST /v1/jobs/mail/run", { text: "urgent" }],
      ["POST /v1/me/finish", { result: "five lines" }],
    ])
  })

  // 1.8.2 (the owner, 2026-12-29: "2 yes"): a run says that it failed
  test("finish with failed: said to the server, and in the answer", async () => {
    const { failed } = ME_TOOL.input.properties as any
    expect(failed.type).toBe("boolean")
    expect(failed.description).toContain("could not do its work")
    expect(ME_TOOL.description).toContain(
      "failed: true if it could not do its work",
    )
    const calls: any[] = []
    const c = call({ "POST /v1/me/finish": { finished: "mail:x" } }, calls)
    const finish = (more: unknown) =>
      runMe({ action: "finish", result: "no access", ...(more as any) }, c)
    expect(await finish({ failed: true })).toBe(
      "Finished run mail:x as failed; the result is on its way. End your " +
        "turn now, with no further tool call: a session that works on is " +
        "stopped.",
    )
    expect(await finish({ failed: false })).toStartWith("Finished run mail:x;")
    // (a model's word for it goes to the server, which refuses it)
    await finish({ failed: "true" })
    expect(calls.map(([, b]) => b)).toEqual([
      { result: "no access", failed: true },
      { result: "no access" },
      { result: "no access", failed: "true" },
    ])
    expect(await runMe({ action: "finish", failed: true }, c)).toBe(
      "error: finish needs your result",
    )
  })
})

// The owner, 2026-11-09 (rc2): agents set jobs of their own.
/*
 * 1.6.8 (the owner, 2026-12-23: "message autocode engineer to implement
 * that", of a way to end a run without waiting out its time limit).
 */
describe("autocode_me cancel", () => {
  test("is described, with the run's ID and why", () => {
    const { action, id, text } = ME_TOOL.input.properties as any
    expect(action.enum).toContain("cancel")
    expect(ME_TOOL.description).toContain(
      "cancel (id: a run that you started, or one of a job of yours; text: " +
        "why): it ends at once, with no result",
    )
    expect(id.description).toContain("cancel: the run's or the batch's ID")
    expect(text.description).toContain("cancel: why, in a line")
  })

  test("cancels a run by its ID, with why; the answer says what it cost", async () => {
    const calls: any[] = []
    const id = "team:lead:review:2026-10-28T12:00.2"
    const call = (async (method: string, path: string, body?: unknown) => {
      calls.push([method, path, body])
      return { run: { id, state: "cancelled", cost: 1.234 } }
    }) as any
    expect(
      await runMe(
        { action: "cancel", id: ` ${id} `, text: " moved to b7 " } as any,
        call,
      ),
    ).toBe(
      `Cancelled run ${id}: its place is free, its session is stopped, and ` +
        "no result of it comes. It cost $1.23 so far.",
    )
    expect(calls).toEqual([
      [
        "POST",
        "/v1/runs/team%3Alead%3Areview%3A2026-10-28T12%3A00.2/cancel",
        { text: "moved to b7" },
      ],
    ])
  })

  // (the review before 1.6.8: another agent has the session by then)
  test("a session that is another agent's by now goes on, and the answer says so", async () => {
    const call = (async () => ({
      run: { id: "mail:1", state: "cancelled", cost: 0.5 },
      session_agent: "team:adopted",
    })) as any
    expect(
      await runMe({ action: "cancel", id: "mail:1", text: "x" } as any, call),
    ).toBe(
      "Cancelled run mail:1: its place is free, and no result of it comes. " +
        "Its session is the agent team:adopted now, which goes on. It cost " +
        "$0.50 so far.",
    )
  })

  test("without the ID or the reason it says what is missing", async () => {
    const none = (async () => {
      throw new Error("no call")
    }) as any
    expect(await runMe({ action: "cancel", text: "x" } as any, none)).toBe(
      "error: cancel needs id, the run's ID (action=status lists your runs " +
        "of today)",
    )
    // a run's ID in `job`, where the other actions have the job's name
    expect(
      await runMe({ action: "cancel", job: "mail", text: "x" } as any, none),
    ).toContain("error: cancel needs id")
    for (const text of [undefined, "", "  "])
      expect(
        await runMe({ action: "cancel", id: "mail:1", text } as any, none),
      ).toBe("error: cancel needs text: why, in a line")
  })
})

describe("autocode_me job_set and job_delete", () => {
  const call = (answers: Record<string, unknown>, calls: any[] = []) =>
    (async (method: string, path: string, body?: unknown) => {
      calls.push([`${method} ${path}`, body])
      return answers[`${method} ${path}`] as any
    }) as any

  test("the actions and their fields are described", () => {
    const props = ME_TOOL.input.properties as any
    for (const a of ["job_show", "job_set", "job_delete"])
      expect(props.action.enum).toContain(a)
    for (const f of [
      "model",
      "prompt",
      "trigger",
      "run_usd",
      "host",
      "to",
      "timeout",
      "variant",
      "opencode_agent",
      "keep_session",
      // 1.6.0: several runs of one job at a time
      "max_runs",
    ])
      expect(props[f], f).toBeDefined()
    expect(props.max_runs).toEqual({
      type: "number",
      description:
        "job_set: the most runs of it that work at the same time, 1 to 50 " +
        "(a new job: 1); they share its folder",
    })
    expect(ME_TOOL.description).toContain(
      "optional host, to, timeout, variant, opencode_agent, keep_session, " +
        "max_runs, description",
    )
    expect(ME_TOOL.description).toContain("job_set (job, model, prompt")
    expect(ME_TOOL.description).toContain("job_delete (job")
    // 1.6.7: a job is read whole, and set again only in what is given
    expect(ME_TOOL.description).toContain(
      "job_show (job: one whole, with every setting, its prompt, and when " +
        "and by whom it was last changed)",
    )
    expect(ME_TOOL.description).toContain(
      "of one that exists only what you give changes",
    )
    expect(props.job.description).toContain("run, job_show, job_set")
    expect(props.variant.description).toBe(
      'job_set: the model\'s variant, its effort ("default": none)',
    )
  })

  test("job_set sends the definition; the answer says set or asked", async () => {
    const calls: any[] = []
    const c = call(
      {
        "POST /v1/me/jobs": {
          state: "asked",
          name: "team:lead:digest",
          approval: "ask_1",
        },
        "DELETE /v1/me/jobs/digest": { deleted: "team:lead:digest" },
      },
      calls,
    )
    expect(
      await runMe(
        {
          action: "job_set",
          job: "digest",
          model: "fake/main",
          prompt: "Write the digest.",
          trigger: 'cron "0 9 * * 1-5"',
          run_usd: 2,
          opencode_agent: "build",
          keep_session: true,
        } as any,
        c,
      ),
    ).toBe(
      "Job team:lead:digest is with the owner for approval (ask_1): it " +
        'exists once approved, and a notice tells you (approval "Job ' +
        'team:lead:digest" approved or rejected). Go on with your work.',
    )
    expect(calls[0]).toEqual([
      "POST /v1/me/jobs",
      {
        name: "digest",
        model: "fake/main",
        prompt: "Write the digest.",
        trigger: 'cron "0 9 * * 1-5"',
        run_usd: 2,
        agent: "build",
        delete_session: false,
      },
    ])
    expect(await runMe({ action: "job_delete", job: "digest" } as any, c)).toBe(
      "Deleted the job team:lead:digest.",
    )
    // 1.6.0: how many runs of it may work at the same time
    await runMe(
      {
        action: "job_set",
        job: "pool",
        model: "fake/main",
        prompt: "Build.",
        trigger: "fire-only",
        run_usd: 2,
        max_runs: 3,
      } as any,
      c,
    )
    expect(calls.at(-1)).toEqual([
      "POST /v1/me/jobs",
      {
        name: "pool",
        model: "fake/main",
        prompt: "Build.",
        trigger: "fire-only",
        run_usd: 2,
        max_runs: 3,
      },
    ])
    const set = call({
      "POST /v1/me/jobs": { state: "set", name: "team:lead:digest" },
    })
    expect(
      await runMe(
        {
          action: "job_set",
          job: "digest",
          model: "m/x",
          prompt: "p",
          trigger: "fire-only",
          run_usd: 1,
        } as any,
        set,
      ),
    ).toBe(
      "Job team:lead:digest is set. Run it with autocode_me action=run " +
        "job=team:lead:digest; every run's cost counts for you.",
    )
    expect(await runMe({ action: "job_set" } as any, set)).toBe(
      "error: job_set needs job (its name); a new job also needs model, " +
        "prompt, trigger and run_usd",
    )
  })

  /*
   * 1.6.7 (the owner, 2026-12-23, "yes" to: when an agent changes a job,
   * only the settings it names change).
   */
  test("job_set sends only what is given: an empty text is not given; default takes an effort or an OpenCode agent away", async () => {
    const calls: any[] = []
    const c = call(
      {
        "POST /v1/me/jobs": { state: "set", name: "team:lead:x", changed: [] },
      },
      calls,
    )
    const sent = async (input: object) => {
      await runMe({ action: "job_set", job: "x", ...input } as any, c)
      return calls.at(-1)[1]
    }
    expect(await sent({ max_runs: 12 })).toEqual({ name: "x", max_runs: 12 })
    // as models fill in what they do not mean
    expect(
      await sent({
        run_usd: 7,
        model: "",
        prompt: "",
        trigger: " ",
        host: "",
        to: "",
        timeout: "",
        variant: "",
        opencode_agent: "",
        description: "",
        max_runs: null,
      }),
    ).toEqual({ name: "x", run_usd: 7 })
    expect(
      await sent({ variant: "default", opencode_agent: "default" }),
    ).toEqual({ name: "x", variant: null, agent: null })
    // "none" is an effort that some models have
    expect(await sent({ variant: "none" })).toEqual({
      name: "x",
      variant: "none",
    })
    expect(await sent({ keep_session: false })).toEqual({
      name: "x",
      delete_session: true,
    })
    expect(await sent({ keep_session: true })).toEqual({
      name: "x",
      delete_session: false,
    })
  })

  test("the answer names each change; nothing changed; a change that the owner approves; an effort that was not checked", async () => {
    const answer = (body: object, input: object = { run_usd: 7 }) =>
      runMe(
        { action: "job_set", job: "x", ...input } as any,
        call({ "POST /v1/me/jobs": { name: "team:lead:x", ...body } }),
      )
    expect(
      await answer({
        state: "set",
        changed: [
          { setting: "run_usd", from: 5, to: 7 },
          { setting: "delete_session", from: false, to: true },
          {
            setting: "prompt",
            from: "a",
            to: "b",
            from_chars: 531,
            to_chars: 653,
          },
        ],
      }),
    ).toBe(
      "Job team:lead:x is changed:\n" +
        "- run_usd: 5, now 7\n" +
        "- keep_session: true, now false\n" +
        "- prompt: 531 characters, now 653 characters\n" +
        "Its other settings are as they were.",
    )
    expect(await answer({ state: "set", changed: [] })).toBe(
      "Job team:lead:x has these settings already: nothing changed.",
    )
    expect(
      await answer({ state: "asked", approval: "ask_1", change: true }),
    ).toBe(
      "Job team:lead:x is with the owner for approval (ask_1): it stays as " +
        'it is until then, and a notice tells you (approval "Job ' +
        'team:lead:x" approved or rejected). Go on with your work.',
    )
    expect(
      await answer({
        state: "set",
        changed: [{ setting: "variant", from: null, to: "max" }],
        unchecked: "m is offline",
      }),
    ).toBe(
      "Job team:lead:x is changed:\n" +
        "- variant: not set, now max\n" +
        "Its other settings are as they were.\n" +
        "Its effort was not checked: m is offline.",
    )
    expect(
      await answer({ state: "set", unchecked: "the plugin on m is older" }),
    ).toBe(
      "Job team:lead:x is set. Run it with autocode_me action=run " +
        "job=team:lead:x; every run's cost counts for you.\n" +
        "Its effort was not checked: the plugin on m is older.",
    )
  })
})

/*
 * 1.6.7 (the owner, 2026-12-23: "we should be able to see all information
 * about our jobs.").
 */
describe("autocode_me job_show", () => {
  const JOB = {
    name: "team:lead:review",
    description: "Reviews one brief",
    host: "m:1",
    machine: "m",
    directory: "/work",
    online: true,
    model: "fake/main",
    model_name: "Main",
    variant: "xhigh",
    prompt: "Act as review.agent.md.\nYour brief is in the text.",
    trigger: 'cron "0 9 * * 1-5" America/Los_Angeles',
    next: "2026-12-24T17:00:00.000Z",
    to: "team:lead",
    timeout: "2h",
    run_usd: 5,
    delete_session: true,
    max_runs: 14,
    running: 2,
    created_by: "team:lead",
    changed_by: "owner",
    last_run: {
      id: "team:lead:review:2026-12-23T17:12",
      state: "succeeded",
      started: "2026-12-23T17:12:00.000Z",
    },
    cost_today: 12.304,
    created_at: "2026-12-22T08:05:12.000Z",
    updated_at: "2026-12-24T01:37:38.000Z",
  }
  const call = (job: object) =>
    (async (method: string, path: string) => {
      if (path === "/v1/me")
        return {
          registered: true,
          server: { time: "x", timezone: "America/Los_Angeles" },
        }
      expect(`${method} ${path}`).toBe("GET /v1/jobs/review")
      return { job }
    }) as any
  const show = (job: object = {}) =>
    runMe(
      { action: "job_show", job: "review" } as any,
      call({ ...JOB, ...job }),
    )

  test("every setting under the name that job_set has for it, then its runs, who changed it and when, and the prompt", async () => {
    expect(await show()).toBe(
      [
        "Job team:lead:review, set by team:lead; last changed 2026-12-23 " +
          "17:37 PST by the owner:",
        "- description: Reviews one brief",
        "- model: fake/main",
        "- variant: xhigh",
        "- opencode_agent: not set",
        '- trigger: cron "0 9 * * 1-5" America/Los_Angeles',
        "- run_usd: 5",
        "- timeout: 2h",
        "- max_runs: 14",
        "- keep_session: false",
        "- host: m:1 (m, /work)",
        "- to: team:lead",
        "Next run: 2026-12-24 09:00 PST. Running now: 2. Last run: " +
          "team:lead:review:2026-12-23T17:12 (succeeded), started " +
          "2026-12-23 09:12 PST. Its runs spent $12.30 today.",
        "Its prompt (50 characters):",
        "> Act as review.agent.md.",
        "> Your brief is in the text.",
      ].join("\n"),
    )
  })

  test("the owner's job; one that never ran, has no schedule and an offline host; whose last change is not on record", async () => {
    const text = await show({
      created_by: null,
      changed_by: null,
      online: false,
      next: null,
      last_run: null,
      running: 0,
      run_usd: "off",
      cost_today: 0,
    })
    expect(text).toContain(
      "Job team:lead:review, set by the owner; last changed 2026-12-23 " +
        "17:37 PST:",
    )
    expect(text).toContain("- host: m:1 (m, /work, offline)")
    expect(text).toContain("- run_usd: off")
    expect(text).toContain(
      "Next run: none by schedule. Running now: 0. Last run: none. Its " +
        "runs spent $0.00 today.",
    )
  })

  test("it needs the job's name", async () => {
    expect(await runMe({ action: "job_show" } as any, call(JOB))).toBe(
      "error: job_show needs the job's name",
    )
  })
})

/*
 * 1.6.7: a failed run's session is deleted after a day, unless somebody
 * used it since the server last heard of it.
 */
describe("whether a session was used since", () => {
  const since = 1_000_000_000
  test("OpenCode's own time of its last change decides, with five minutes for what comes after a turn", () => {
    expect(usedSince({ time: { updated: since } }, since)).toBe(false)
    expect(usedSince({ time: { updated: since + 300_000 } }, since)).toBe(false)
    expect(usedSince({ time: { updated: since + 300_001 } }, since)).toBe(true)
  })

  test("a session whose time cannot be read counts as used: it is not deleted", () => {
    expect(usedSince({ time: {} }, since)).toBe(true)
    expect(usedSince(undefined, since)).toBe(true)
  })
})

describe("the guide's jobs part", () => {
  test("jobs, runs, finish, the result, one run at a time", () => {
    expect(TOPICS).toContain("jobs")
    const facts = {
      serverId: "s",
      url: "http://s:4848",
      shellValues: true,
      tools: [],
    }
    const part = helpText(facts, "jobs").replace(/\s+/g, " ")
    for (const answer of [
      "autocode_me action=jobs",
      "action=run job=",
      "`[autocode] result of run",
      // 1.2.2: an agent reads what each of its runs cost
      "`[autocode] result of run NAME:... ($1.02)`, with what the run cost",
      "A plus after the figure, `($1.02+)`, says that the run ended " +
        "inside its last step",
      "`autocode_me action=status` lists your runs of today, each with " +
        "its state and its cost",
      "one run at a time",
      // 1.6.0: unless the job says more
      "A job has one run at a time unless it says more (`max_runs`, 1 to " +
        "50)",
      "At its limit, starting one is refused, with the runs that work.",
      // (the review before 1.6.0: one start a minute stays for a job
      // with one run at a time)
      "With several at a time, a further run of the same minute has " +
        "`.2`, `.3` at the end of its ID; with one at a time, a second " +
        "start in the same minute is refused, unless the first was " +
        "cancelled.",
      "Runs of one job work in the same folder at the same time",
      "`opencode_agent`, `keep_session`, `max_runs`, `description`",
      "autocode_me action=finish result=",
      "its last reply is the result, and the run a success.",
      // 1.8.2: a run says itself that it failed, and when
      "Then `autocode_me action=finish failed=true result=WHY`, the reason " +
        "in the first line",
      '"Failed" in the result alone counts as a success.',
      "time limit",
      "`run_usd`",
    ])
      expect(part, answer).toContain(answer)
    expect(guideText(facts)).toContain("## Jobs and Runs")
  })
})

// The adversarial review of 0f (2026-11-07).
describe("review of 0f: the last reply", () => {
  test("the newest message with text when the newest has none (a tool call)", () => {
    const messages = [
      {
        type: "assistant",
        time: { created: 1 },
        content: [{ type: "text", text: "the answer is 42" }],
      },
      {
        type: "assistant",
        time: { created: 2 },
        content: [{ type: "tool", name: "shell" }],
      },
    ]
    expect(lastReply(messages)).toBe("the answer is 42")
  })

  test("without times, the last in the list", () => {
    const messages = [
      { type: "assistant", content: [{ type: "text", text: "older" }] },
      { type: "assistant", content: [{ type: "text", text: "newer" }] },
    ]
    expect(lastReply(messages)).toBe("newer")
  })
})
