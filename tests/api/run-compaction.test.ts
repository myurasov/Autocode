/*
 * A run of a job that ends its turn for a compaction goes on after it
 * (1.6.13; the owner, 2026-12-26: "b", to "Put the fix into 1.6.13 and
 * release once"). "compaction next" tells an agent to save its state and to
 * end its turn; a run that did so was over with "Paused at a clean
 * checkpoint before compaction" as its result. A run whose work is done
 * must not lose its report either, nor wait for ever when the compaction
 * fails.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  sessionToken,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
const HOST = "m:1"
const S = "ses_run1"
const MIN = 60_000
const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)

async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out)
    await ack(t, HOST, i.id, i.type === "spawn" ? { session: S } : { ok: true })
  return out
}
const run = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
const kinds = (out: any[]) => out.map((i) => i.type)
const text = (out: any[]) =>
  out
    .filter((i) => i.type === "inject")
    .map((i) => String(i.payload.text))
    .join("\n")
const step = (context: number, session = S) => ({
  type: "cost",
  session,
  usd: 0.1,
  context,
  limit: 1_000_000,
  model: "fake/main",
})
const starts = { type: "turn.started", session: S }
const ends = (reply?: string, outcome = "succeeded") => ({
  type: "turn.ended",
  session: S,
  outcome,
  ...(reply === undefined ? {} : { reply }),
})
const compaction = (ok = true) =>
  report(t, HOST, [
    { type: "turn.started", session: S, by: "compaction" },
    {
      type: "compaction.ended",
      session: S,
      ok,
      ...(ok ? {} : { error: "the provider is overloaded" }),
    },
    ends(),
  ])
const begin = async (more: Record<string, unknown> = {}) => {
  await owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    to: "owner",
    timeout: "3h",
    ...more,
  })
  await owner("POST", "/v1/jobs/mail/run")
  await sent()
  await sent()
  return (await run()).id as string
}
// The run works past its threshold, and the notice comes into its turn.
const told = async () => {
  await report(t, HOST, [starts, step(50_000), step(310_000)])
  const notice = text(await sent())
  expect(notice).toStartWith("[autocode] compaction next, during your turn")
  return notice
}
const FINISH =
  "You are a job's run: if your work is done, call autocode_me " +
  "action=finish with your whole result now, also if you had already given " +
  "it. Else the run goes on after the compaction."
const DONE =
  "You are a job's run, and what you say last is its result. If nothing is " +
  "left to do, call autocode_me action=finish with your whole result. While " +
  "a command or a Subagent of yours still works in the background, end your " +
  "turn instead: its end brings you back."

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.compact_at": 300_000, "agent.min_interval": "1s" },
  })
  await hello(t, HOST)
})
afterEach(() => t.stop())

describe("a run that ends its turn for a compaction", () => {
  test("told of it: it is compacted, gets 'compaction done', and ends with the reply after that", async () => {
    await begin()
    const notice = await told()
    expect(notice).toContain(FINISH)
    await report(t, HOST, [ends("State saved in notes.md; paused.")])
    expect(await run()).toMatchObject({ state: "running", result: null })
    expect(kinds(await sent())).toEqual(["compact"])
    await compaction()
    expect((await run()).state).toBe("running")
    t.clock.advance(2000)
    const done = text(await sent())
    expect(done).toStartWith("[autocode] compaction done\n\n")
    expect(done).toContain(DONE)
    expect(done).toContain(
      `${DONE} Your last reply was:\n> State saved in notes.md; paused.`,
    )
    expect(done).not.toContain("end your turn.")
    await report(t, HOST, [starts, step(20_000), ends("THE REPORT.")])
    expect(await run()).toMatchObject({
      state: "succeeded",
      result: "THE REPORT.",
    })
  })

  test("it asked for the compaction itself: the same", async () => {
    await begin()
    await report(t, HOST, [starts, step(50_000)])
    const token = await sessionToken(t, HOST, S)
    expect(
      (await call(t.url, token, "POST", "/v1/me/compact", {})).status,
    ).toBe(200)
    await report(t, HOST, [ends("Saved, compacting.")])
    expect((await run()).state).toBe("running")
    expect(kinds(await sent())).toEqual(["compact"])
    await compaction()
    t.clock.advance(2000)
    expect(text(await sent())).toContain("> Saved, compacting.")
    await report(t, HOST, [starts, ends("THE REPORT.")])
    expect((await run()).result).toBe("THE REPORT.")
  })

  test("at rest it is told by a prompt of its own: the same", async () => {
    await begin()
    await report(t, HOST, [
      starts,
      step(200_000),
      { ...ends("I wait."), background: 1 },
    ])
    // (a lower threshold, set while it waits for a Subagent)
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": 100_000 },
    })
    t.clock.advance(2000)
    const notice = text(await sent())
    expect(notice).toStartWith("[autocode] compaction next\n\n")
    expect(notice).toContain(FINISH)
    await report(t, HOST, [starts, ends("State saved.")])
    expect((await run()).state).toBe("running")
    expect(kinds(await sent())).toEqual(["compact"])
  })

  test("nobody told it: a turn that passed the threshold with its last step ends the run, as ever", async () => {
    await begin()
    await report(t, HOST, [starts, step(310_000), ends("THE REPORT.")])
    expect(await run()).toMatchObject({
      state: "succeeded",
      result: "THE REPORT.",
    })
  })

  /*
   * The review: the run was told that it goes on, so it does, also when no
   * compaction comes in the end. "State saved" was its result again, or
   * nothing brought it on.
   */
  const goesOn = async () => {
    t.clock.advance(2000)
    const said = text(await sent())
    expect(said).toStartWith("[autocode] compaction not needed\n\n")
    expect(said).toContain("Go on with your work.")
    expect(said).toContain(`${DONE} Your last reply was:\n> State saved.`)
    // once
    t.clock.advance(5000)
    expect(await sent()).toEqual([])
    await report(t, HOST, [starts, step(100_000), ends("THE REPORT.")])
    expect((await run()).result).toBe("THE REPORT.")
  }
  const raise = (value: unknown) =>
    owner("PATCH", "/v1/settings", { server: { "agent.compact_at": value } })
  for (const [what, before, after] of [
    [
      "its last step was a little below the threshold",
      () => report(t, HOST, [step(299_900)]),
      async () => {},
    ],
    [
      "the owner raised the threshold in its turn",
      () => raise(900_000),
      async () => {},
    ],
    [
      "the owner turned compactions off after its turn",
      async () => {},
      () => raise("off"),
    ],
    [
      "somebody typed /compact into its turn",
      () =>
        report(t, HOST, [
          { type: "compaction.ended", session: S, ok: true },
          step(20_000),
        ]),
      async () => {},
    ],
  ] as const)
    test(`told, and no compaction comes, as ${what}: it is told to go on`, async () => {
      await begin()
      await told()
      await before()
      await report(t, HOST, [ends("State saved.")])
      expect((await run()).state).toBe("running")
      await after()
      await goesOn()
    })

  test("the compaction's own turn is interrupted: it is told to go on", async () => {
    await begin()
    await told()
    await report(t, HOST, [ends("State saved.")])
    await sent()
    await report(t, HOST, [
      { type: "turn.started", session: S, by: "compaction" },
      ends(undefined, "interrupted"),
    ])
    await goesOn()
  })

  test("the notice was not fetched as its turn ended: nobody told it, its report is its result, and nothing is typed any more", async () => {
    await begin()
    await report(t, HOST, [starts, step(310_000)])
    t.server.tick()
    await report(t, HOST, [ends("THE REPORT.")])
    expect(await run()).toMatchObject({
      state: "succeeded",
      result: "THE REPORT.",
    })
    expect(kinds(await sent())).not.toContain("inject")
  })

  test("the last of its repeats was not fetched, an earlier notice was: it was told", async () => {
    await begin()
    await told()
    for (let n = 0; n < 5; n++) await report(t, HOST, [step(311_000 + n)])
    t.server.tick()
    await report(t, HOST, [ends("State saved.")])
    expect((await run()).state).toBe("running")
  })

  test("OpenCode restarts in the compaction: the prompt that brings the run on says how it ends, and what it said last", async () => {
    await begin()
    await told()
    await report(t, HOST, [ends("THE REPORT.")])
    await sent()
    await report(t, HOST, [
      { type: "turn.started", session: S, by: "compaction" },
    ])
    t.clock.advance(10_000)
    await hello(t, HOST, { active: [], process: { pid: 9, up: 3 } })
    t.clock.advance(10_000)
    const resume = text(await sent())
    expect(resume).toStartWith("[autocode] resume\n\n")
    expect(resume).toContain(`${DONE} Your last reply was:\n> THE REPORT.`)
    // that turn fails: the retry does not repeat it, it is in the
    // conversation (the third look: an outage filled the context with it)
    await report(t, HOST, [
      starts,
      { ...ends(undefined, "failed"), error: "provider.server" },
    ])
    let retry = ""
    for (let n = 0; n < 5 && !retry; n++) {
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [] })
      retry = text(await sent())
    }
    expect(retry).toStartWith("[autocode] retry 1")
    expect(retry).not.toContain("THE REPORT.")
    await report(t, HOST, [starts, step(20_000), ends("THE REPORT, again.")])
    expect((await run()).result).toBe("THE REPORT, again.")
  })

  test("the prompt that says it did not arrive: the next one says it", async () => {
    await begin()
    await told()
    await report(t, HOST, [ends("THE REPORT.")])
    await sent()
    await compaction()
    t.clock.advance(2000)
    t.server.tick()
    const [first] = await instructions(t, HOST)
    expect(first.payload.text).toContain("> THE REPORT.")
    await ack(t, HOST, first.id, null, false)
    for (let n = 0; n < 3; n++) t.server.tick()
    t.clock.advance(MIN)
    expect(text(await sent())).toContain("> THE REPORT.")
  })

  // The second look.
  test("a command ends during the compaction, so 'compaction done' goes into that turn: with the report given before", async () => {
    await begin()
    await told()
    await report(t, HOST, [{ ...ends("THE REPORT."), commands: 1 }])
    expect(kinds(await sent())).toEqual(["compact"])
    await report(t, HOST, [
      { type: "turn.started", session: S, by: "compaction" },
      { type: "compaction.ended", session: S, ok: true },
      starts,
      step(20_000),
    ])
    t.clock.advance(2000)
    const said = text(await sent())
    expect(said).toStartWith("[autocode] compaction done, during your turn")
    expect(said).toContain(`${DONE} Your last reply was:\n> THE REPORT.`)
    await report(t, HOST, [ends("THE REPORT, again.")])
    expect((await run()).result).toBe("THE REPORT, again.")
  })

  test("what tells it how it goes on is not fetched as a turn of it ends: it comes again, and the run goes on", async () => {
    // at rest: a command's end runs a turn first
    await begin()
    await told()
    await report(t, HOST, [{ ...ends("I wait for the tests."), commands: 1 }])
    await sent()
    await compaction()
    t.clock.advance(2000)
    t.server.tick()
    await report(t, HOST, [starts, step(20_000), ends("They passed.")])
    expect((await run()).state).toBe("running")
    t.clock.advance(2000)
    const said = text(await sent())
    expect(said).toContain("[autocode] compaction done")
    expect(said).toContain("> They passed.")
    await report(t, HOST, [starts, ends("THE REPORT.")])
    expect((await run()).result).toBe("THE REPORT.")
  })

  test("the notice did not arrive: nobody told it, and its report is its result", async () => {
    await begin()
    await report(t, HOST, [starts, step(310_000)])
    t.server.tick()
    const [notice] = await instructions(t, HOST)
    await ack(t, HOST, notice.id, null, false)
    t.server.tick()
    // (it goes again after the turn, as ever for a steer that failed)
    await report(t, HOST, [ends("THE REPORT.")])
    expect(await run()).toMatchObject({
      state: "succeeded",
      result: "THE REPORT.",
    })
  })

  test("paused with that prompt on its way, and resumed: it comes, with the report", async () => {
    const id = encodeURIComponent(await begin())
    await told()
    await report(t, HOST, [ends("THE REPORT.")])
    await sent()
    await compaction()
    t.clock.advance(2000)
    t.server.tick()
    await owner("POST", `/v1/agents/${id}/pause`)
    t.clock.advance(5000)
    expect(text(await sent())).toBe("")
    await owner("POST", `/v1/agents/${id}/resume`)
    t.clock.advance(5000)
    expect(text(await sent())).toContain("> THE REPORT.")
  })

  test("told, and its context is too long for the model: Autocode's own compaction and retry, and its report ends it with no turn more", async () => {
    await begin()
    await told()
    await report(t, HOST, [
      {
        ...ends(undefined, "failed"),
        error: "provider.invalid-request",
        error_message:
          "context_length_exceeded: Your input exceeds the context window",
      },
    ])
    const seen: string[] = []
    let retry = ""
    for (let n = 0; n < 12 && (await run()).state === "running"; n++) {
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [] })
      const out = await sent()
      seen.push(...kinds(out))
      if (kinds(out).includes("compact")) await compaction()
      else if (text(out)) {
        retry += text(out)
        await report(t, HOST, [starts, step(20_000), ends("THE REPORT.")])
      }
    }
    expect(seen).toEqual(["compact", "inject"])
    // (it had ended no turn for a compaction)
    expect(retry).not.toContain(DONE)
    expect((await run()).result).toBe("THE REPORT.")
  })

  for (const [context, before] of [
    [200_000, true],
    [310_000, true],
    [200_000, false],
  ] as const)
    test(`it reported and waits for a command, and its next turn is too long for the model (at ${context}${before ? ", compacted before" : ""}): the retry after Autocode's own compaction brings the report back`, async () => {
      await begin()
      if (before) {
        await told()
        await report(t, HOST, [ends("State saved.")])
        await sent()
        await compaction()
        t.clock.advance(2000)
        await sent()
        // (six steps: that compaction helped)
        await report(t, HOST, [starts])
        for (let n = 0; n < 6; n++) await report(t, HOST, [step(20_000)])
      } else await report(t, HOST, [starts, step(20_000)])
      await report(t, HOST, [{ ...ends("THE REPORT."), commands: 1 }])
      await report(t, HOST, [
        starts,
        step(context),
        {
          ...ends(undefined, "failed"),
          error: "provider.invalid-request",
          error_message:
            "context_length_exceeded: Your input exceeds the context window",
        },
      ])
      const seen: string[] = []
      let retry = ""
      for (let n = 0; n < 12 && (await run()).state === "running"; n++) {
        t.clock.advance(MIN)
        await hello(t, HOST, { active: [] })
        const out = await sent()
        seen.push(...kinds(out))
        if (kinds(out).includes("compact")) await compaction()
        else if (text(out)) {
          retry += text(out)
          await report(t, HOST, [starts, step(20_000), ends("All of it.")])
        }
      }
      expect(seen).toEqual(["compact", "inject"])
      expect(retry).toContain(`${DONE} Your last reply was:\n> THE REPORT.`)
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "All of it.",
      })
    })

  test("the compaction's own turn fails: the retry says it", async () => {
    await begin()
    await told()
    await report(t, HOST, [ends("THE REPORT.")])
    await sent()
    await report(t, HOST, [
      { type: "turn.started", session: S, by: "compaction" },
      { ...ends(undefined, "failed"), error: "provider.server" },
    ])
    // (while it waits for its retry it is not told that none is needed)
    let retry = text(await sent())
    for (let n = 0; n < 5 && !retry; n++) {
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [] })
      retry = text(await sent())
    }
    expect(retry).toStartWith("[autocode] retry 1")
    expect(retry).toContain(`${DONE} Your last reply was:\n> THE REPORT.`)
    expect(retry).not.toContain("compaction not needed")
  })

  test("it asked for a compaction, and then its turn is too long for the model: Autocode's own is that one, and its report comes back", async () => {
    await begin()
    await report(t, HOST, [starts, step(50_000)])
    await report(t, HOST, [{ ...ends("THE REPORT."), commands: 1 }])
    await report(t, HOST, [starts, step(200_000)])
    const token = await sessionToken(t, HOST, S)
    await call(t.url, token, "POST", "/v1/me/compact", {})
    await report(t, HOST, [
      {
        ...ends(undefined, "failed"),
        error: "provider.invalid-request",
        error_message:
          "context_length_exceeded: Your input exceeds the context window",
      },
    ])
    const seen: string[] = []
    let retry = ""
    for (let n = 0; n < 12 && (await run()).state === "running"; n++) {
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [] })
      const out = await sent()
      seen.push(...kinds(out))
      if (kinds(out).includes("compact")) await compaction()
      else if (text(out)) {
        retry += text(out)
        await report(t, HOST, [starts, step(20_000), ends("All of it.")])
      }
    }
    expect(seen).toEqual(["compact", "inject"])
    expect(retry).toContain(`Your last reply was:\n> THE REPORT.`)
  })

  test("a message into a turn that runs before the compaction goes out does not say how it ends: the compaction is still to come", async () => {
    const id = await begin()
    await told()
    await report(t, HOST, [{ ...ends("State saved."), commands: 1 }])
    // the command's end starts a turn first
    await report(t, HOST, [starts, step(311_000)])
    await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
    let said = ""
    for (let n = 0; n < 3; n++) said += text(await sent())
    expect(said).toContain("> Hi.")
    expect(said).not.toContain("what you say last is its result")
    await report(t, HOST, [ends("State saved again.")])
    expect((await run()).state).toBe("running")
    expect(kinds(await sent())).toContain("compact")
  })

  test("a run that was not told of a compaction reads nothing of how it ends in its prompts", async () => {
    const id = await begin()
    await report(t, HOST, [starts, step(50_000)])
    await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
    const said = text(await sent())
    expect(said).toContain("> Hi.")
    expect(said).not.toContain("what you say last is its result")
  })

  test("a turn that somebody else started while the compaction is out does not end it; its reply is the last then", async () => {
    await begin()
    await told()
    await report(t, HOST, [{ ...ends("I wait for the tests."), commands: 1 }])
    expect(kinds(await sent())).toEqual(["compact"])
    // the command's end starts a turn before the compaction runs
    await report(t, HOST, [starts, step(312_000), ends("THE REPORT.")])
    expect((await run()).state).toBe("running")
    t.clock.advance(2000)
    const said = text(await sent())
    expect(said).toContain("> THE REPORT.")
    expect(said).not.toContain("I wait for the tests.")
  })

  test("its cap or its time limit comes with the compaction: it fails, and what it said last is kept and told", async () => {
    await begin({ run_usd: 5 })
    await report(t, HOST, [starts, { ...step(310_000), usd: 4.5 }])
    await sent()
    await report(t, HOST, [ends("THE REPORT.")])
    await sent()
    await report(t, HOST, [
      { type: "turn.started", session: S, by: "compaction" },
      { type: "compaction.ended", session: S, ok: true },
      { ...step(310_000), usd: 1 },
      ends(),
    ])
    expect(await run()).toMatchObject({
      state: "failed",
      reason: "run cap ($5.50 of $5.00)",
      result: "THE REPORT.",
    })
  })

  test("the same at its time limit, which says what it waited for", async () => {
    await begin({ timeout: "10m" })
    await told()
    t.clock.advance(9 * MIN)
    await hello(t, HOST, { active: [S] })
    await report(t, HOST, [ends("THE REPORT.")])
    await sent()
    await report(t, HOST, [
      { type: "turn.started", session: S, by: "compaction" },
    ])
    t.clock.advance(2 * MIN)
    await sent()
    expect(await run()).toMatchObject({
      state: "failed",
      reason: "time limit (10m); it had ended its turn for a compaction",
      result: "THE REPORT.",
    })
    // the owner's alert says where that is
    const alert = (await owner("GET", "/v1/inbox")).body.items.find((i: any) =>
      i.title.includes("time limit (10m)"),
    )
    expect(alert.body).toContain(
      "What it said last is kept as its result (the Jobs page, or autocode " +
        "job runs mail --json).",
    )
  })

  test("finish ends it at once, told or not; no compaction goes out", async () => {
    await begin()
    await told()
    const token = await sessionToken(t, HOST, S)
    await call(t.url, token, "POST", "/v1/me/finish", { result: "Done." })
    expect(await run()).toMatchObject({ state: "succeeded", result: "Done." })
    await report(t, HOST, [ends("bye")])
    expect(kinds(await sent())).not.toContain("compact")
  })

  test("its repeats say it too, and a compaction in the middle of its turn tells it to finish or go on, with no old reply", async () => {
    await begin()
    await told()
    const texts: string[] = []
    const seen: string[] = []
    for (let n = 0; n < 20; n++) {
      await report(t, HOST, [step(311_000 + n)])
      const out = await sent()
      seen.push(...kinds(out))
      if (text(out)) texts.push(text(out))
    }
    expect(texts.length).toBe(3)
    for (const again of texts) expect(again).toContain(FINISH)
    expect(seen).toContain("compact")
    await report(t, HOST, [
      { type: "compaction.ended", session: S, ok: true },
      step(20_000),
    ])
    const done = text(await sent())
    expect(done).toStartWith("[autocode] compaction done, during your turn")
    expect(done).toContain(DONE)
    expect(done).not.toContain("Your last reply was")
    await report(t, HOST, [ends("THE REPORT.")])
    expect((await run()).result).toBe("THE REPORT.")
  })

  test("the forced compaction fails, and its turn ends as it was told to: it goes on", async () => {
    await begin()
    await told()
    let forced = false
    for (let n = 0; n < 40 && !forced; n++) {
      await report(t, HOST, [step(311_000 + n)])
      forced = kinds(await sent()).includes("compact")
    }
    await report(t, HOST, [
      { type: "compaction.ended", session: S, ok: false, error: "overloaded" },
      ends("State saved."),
    ])
    expect((await run()).state).toBe("running")
    await goesOn()
  })

  test("a long report comes back whole", async () => {
    await begin()
    await told()
    await report(t, HOST, [ends(`${"r".repeat(20_000)}END`)])
    await sent()
    await compaction()
    t.clock.advance(2000)
    expect(text(await sent())).toContain(`> ${"r".repeat(20_000)}END\n`)
  })
})

describe("a run's compaction that fails", () => {
  test("it was handed over, and OpenCode never ran it: after two minutes at rest the run is told to go on", async () => {
    await begin()
    await told()
    await report(t, HOST, [ends("State saved.")])
    expect(kinds(await sent())).toEqual(["compact"])
    t.clock.advance(MIN)
    expect(await sent()).toEqual([])
    // OpenCode restarted before it ran: nothing works there
    await hello(t, HOST, { active: [], process: { pid: 8, up: 3 } })
    t.clock.advance(MIN)
    expect(text(await sent())).toBe("")
    t.clock.advance(MIN + 5000)
    await hello(t, HOST, { active: [] })
    const said = text(await sent())
    expect(said).toStartWith("[autocode] compaction failed")
    expect(said).toContain("(it started no turn)")
    // once
    t.clock.advance(5 * MIN)
    await hello(t, HOST, { active: [] })
    expect(text(await sent())).not.toContain("compaction failed")
    await report(t, HOST, [starts, ends("THE REPORT.")])
    expect((await run()).result).toBe("THE REPORT.")
  })

  // Its context is past the threshold at once: the last one did not help.
  const past = async () => {
    await report(t, HOST, [starts, step(310_000)])
    return text(await sent())
  }
  const fails = async () => {
    await report(t, HOST, [ends("State saved.")])
    expect((await run()).state).toBe("running")
    expect(kinds(await sent())).toEqual(["compact"])
    await compaction(false)
    t.clock.advance(2000)
    const out = text(await sent())
    expect(out).toStartWith("[autocode] compaction failed\n\n")
    expect(out).toContain("could not compact this session")
    expect(out).toContain("Nothing changed. Go on with your work.")
    expect(out).not.toContain("Ask again")
    expect(out).toContain(`${DONE} Your last reply was:\n> State saved.`)
  }
  const alerts = async () =>
    (await owner("GET", "/v1/inbox")).body.items.filter(
      (i: any) => i.title === "Job mail: a run is compacted no more",
    )
  test("it is told to go on; when it was past the threshold again soon after three of them in a row, it is told of no more, works on, and the owner is told", async () => {
    await begin()
    await told()
    await fails()
    for (let n = 0; n < 2; n++) {
      expect(await past()).toContain("compaction next")
      expect(await alerts()).toEqual([])
      await fails()
    }
    expect(await past()).toBe("")
    const [alert] = await alerts()
    expect(alert.body).toContain("past its compaction threshold of 300,000")
    expect(alert.body).toContain(
      "again within 5 steps of a compaction, 3 times in a row; now with " +
        "310,000",
    )
    expect(alert.body).toContain(
      "autocode settings set agent.compact_at VALUE --match 'mail:*' --first",
    )
    await report(t, HOST, [step(400_000), ends("THE REPORT.")])
    expect(await run()).toMatchObject({
      state: "succeeded",
      result: "THE REPORT.",
    })
  })

  test("a threshold below what it needs to go on: compacted three times, then no more", async () => {
    await begin()
    let done = 0
    for (; done < 40; done++) {
      if (!(await past())) break
      await report(t, HOST, [ends("State saved.")])
      expect(kinds(await sent())).toEqual(["compact"])
      await compaction()
      t.clock.advance(2000)
      await sent()
    }
    expect(done).toBe(3)
    expect((await alerts()).length).toBe(1)
    await report(t, HOST, [ends("THE REPORT.")])
    expect((await run()).state).toBe("succeeded")
  })

  // The review: past it at its second step, once its notes are read.
  test("the same when it takes a few steps to be past it again", async () => {
    await begin()
    let done = 0
    for (; done < 40; done++) {
      await report(t, HOST, [starts, step(280_000), step(290_000)])
      if (!(await past())) break
      await report(t, HOST, [ends("State saved.")])
      await sent()
      await compaction()
      t.clock.advance(2000)
      await sent()
    }
    expect(done).toBe(3)
  })

  test("one that helped starts the count over", async () => {
    await begin()
    await told()
    for (let n = 0; n < 4; n++) {
      await fails()
      expect(await past()).toContain("compaction next")
      await fails()
      expect(await past()).toContain("compaction next")
      // the next one works, and the run is below its threshold for a while
      await report(t, HOST, [ends("State saved.")])
      await sent()
      await compaction()
      t.clock.advance(2000)
      await sent()
      await report(t, HOST, [starts, ...Array(5).fill(step(50_000))])
      await told()
    }
    expect(await alerts()).toEqual([])
  })

  test("the host was away as it went out, unfetched: it is fetched later, and nothing says that it failed", async () => {
    await begin()
    await told()
    await report(t, HOST, [ends("State saved.")])
    t.server.tick()
    t.clock.advance(3 * MIN)
    t.server.maintenance()
    t.server.tick()
    await hello(t, HOST, { active: [] })
    t.clock.advance(2000)
    const out = await sent()
    expect(kinds(out)).toEqual(["compact"])
    expect(text(await sent())).toBe("")
  })

  test("one it asked for: told once, to ask again or to go on", async () => {
    await begin()
    await report(t, HOST, [starts, step(50_000)])
    const token = await sessionToken(t, HOST, S)
    await call(t.url, token, "POST", "/v1/me/compact", {})
    await report(t, HOST, [ends("Saved.")])
    await sent()
    await compaction(false)
    t.clock.advance(2000)
    const out = text(await sent())
    expect(out).toContain(
      "Ask again with autocode_me action=compact if you still want it. Go " +
        "on with your work.",
    )
    expect(out).toContain(`${DONE} Your last reply was:\n> Saved.`)
    await report(t, HOST, [starts, ends("THE REPORT.")])
    expect((await run()).result).toBe("THE REPORT.")
  })
})

test("an agent that is no run is told as before: nothing of a run, of finish or of its last reply; its failed compaction tells it nothing", async () => {
  await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  const grow = async () => {
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step(310_000, "ses_a"),
    ])
    const notice = text(await sent())
    expect(notice).toContain("compaction next")
    await report(t, HOST, [{ ...ends("Saved."), session: "ses_a" }])
    expect(kinds(await sent())).toEqual(["compact"])
    return notice
  }
  const turn = (ok: boolean) =>
    report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "compaction" },
      { type: "compaction.ended", session: "ses_a", ok },
      { ...ends(), session: "ses_a" },
    ])
  expect(await grow()).not.toContain("finish with")
  await turn(true)
  t.clock.advance(2000)
  const done = text(await sent())
  expect(done).toContain("If nothing is left to do, end your turn.")
  expect(done).not.toContain("Your last reply")
  expect(done).not.toContain("a job's run")
  await grow()
  await turn(false)
  t.clock.advance(5 * MIN)
  expect(text(await sent())).toBe("")
})
