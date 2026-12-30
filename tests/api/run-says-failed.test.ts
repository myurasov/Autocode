/*
 * A run says itself that it failed (1.8.2; the owner, 2026-12-29: "2 yes").
 * Through 1.8.1 finish always meant success: 23 runs of two batches whose
 * results said "failed" counted as succeeded, so the batches neither held
 * nor told of them. The plugin is played over its channel.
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
  settingsRead,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
let lead: string
const HOST = "m:1"
const NOW = { plugin: { version: "1.8.2" } }
const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const JOB = {
  host: HOST,
  model: "fake/main",
  prompt: "Build one variant.",
  trigger: "fire-only",
  to: "owner",
  max_runs: 10,
  run_usd: 5,
  delete_session: false,
}
let sessions: Map<string, string>
let told: string[]
async function pass() {
  t.server.tick()
  for (const i of await instructions(t, HOST)) {
    if (i.type === "spawn") {
      const session = `ses_run${sessions.size + 1}`
      sessions.set(i.payload.run, session)
      await ack(t, HOST, i.id, { session })
      continue
    }
    await ack(t, HOST, i.id, { ok: true })
    if (i.type !== "inject") continue
    const { session, text } = i.payload
    await report(t, HOST, [{ type: "turn.started", session }])
    if (session === "ses_lead") {
      told.push(String(text))
      await report(t, HOST, [
        { type: "turn.ended", session, outcome: "succeeded" },
      ])
    }
  }
}
async function passes(n = 12) {
  for (let i = 0; i < n; i++) {
    t.clock.advance(1000)
    await pass()
  }
}
const start = (
  texts: unknown,
  more: Record<string, unknown> = {},
  token = lead,
  job = "build",
) =>
  as(token, "POST", `/v1/jobs/${encodeURIComponent(job)}/batch`, {
    texts,
    ...more,
  })
const texts = (n: number) =>
  Array.from({ length: n }, (_, i) => `variant ${i + 1}`)
const show = async (id: string) =>
  (await owner("GET", `/v1/batches/${id}`)).body.batch
const counts = async (id: string) => {
  const b = await show(id)
  return [b.waiting, b.working, b.over]
}
const runOf = async (id: string, n: number) =>
  (await show(id)).runs[n - 1].run as string
const spend = (run: string, usd: number, step = "s1") =>
  report(t, HOST, [
    {
      type: "cost",
      session: sessions.get(run),
      usd,
      step: `${run}:${step}`,
      context: 1000,
    },
  ])
const finish = async (run: string, body: unknown) =>
  as(
    await sessionToken(t, HOST, sessions.get(run)!),
    "POST",
    "/v1/me/finish",
    body,
  )
const inbox = async () => (await owner("GET", "/v1/inbox")).body.items

beforeEach(async () => {
  sessions = new Map()
  told = []
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
      "agent.job_mode": "allow",
    },
  })
  await hello(t, HOST, NOW)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await owner("PUT", "/v1/jobs/build", JOB)
})
afterEach(() => t.stop())

const WHY = "No CPU host has the tool.\nI looked at a, b and c."
const SAYS = "it says so: No CPU host has the tool."
// The end of the turn that called finish.
const lastTurn = (run: string) =>
  report(t, HOST, [
    {
      type: "turn.ended",
      session: sessions.get(run),
      outcome: "succeeded",
      reply: "bye",
    },
  ])
const one = async (token = lead) => {
  const res =
    token === t.admin
      ? await owner("POST", "/v1/jobs/build/run", {})
      : await as(token, "POST", "/v1/jobs/build/run", {})
  expect(res.status).toBe(201)
  await passes(3)
  return res.body.run.id as string
}
const run = async (id: string) =>
  (await owner("GET", `/v1/runs/${encodeURIComponent(id)}`)).body.run

describe("finish with failed", () => {
  test("the run is failed, with its result whole and its first line as the reason", async () => {
    const id = await one()
    await spend(id, 1.5)
    const res = await finish(id, { result: WHY, failed: true })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ finished: id, state: "failed" })
    expect(await run(id)).toMatchObject({
      state: "failed",
      reason: SAYS,
      result: WHY,
      error_message: null,
      cost: 1.5,
    })
    const { history } = (await owner("GET", "/v1/history?kind=run.failed")).body
    expect(history.map((h: any) => h.data)).toEqual([
      { id, job: "build", reason: SAYS, result: WHY },
    ])
    expect(
      (await owner("GET", "/v1/history?kind=run.finished")).body.history,
    ).toEqual([])
  })

  test("its starter gets the whole result with the news; the owner no alert", async () => {
    const id = await one()
    await spend(id, 1.5)
    await finish(id, { result: WHY, failed: true })
    await passes(3)
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`[autocode] run ${id} failed`)
    // (a plus: the step that called finish is not in the money yet)
    expect(told[0]).toContain(
      "It says itself that it failed. It cost $1.50+. Its result:\n" +
        "> No CPU host has the tool.\n> I looked at a, b and c.",
    )
    expect(await inbox()).toEqual([])
  })

  test("a run that reports to the owner: one alert, with the result and where its session is", async () => {
    const id = await one(t.admin)
    await finish(id, { result: WHY, failed: true })
    await passes(3)
    const items = await inbox()
    expect(items.map((i: any) => [i.kind, i.title])).toEqual([
      ["alert", `Run ${id} failed: ${SAYS}`],
    ])
    // (the run's words last: an open code fence takes in what follows)
    expect(items[0].body).toStartWith(
      "It says itself that it failed. It cost $0.00+. Its session ",
    )
    expect(items[0].body).toContain(`job delete-session ${id}`)
    expect(items[0].body).toEndWith(`\n\nIts result:\n\n${WHY}`)
    expect(items[0].body).not.toContain("What it said last is kept")
    expect(told).toEqual([])
  })

  test("a job that reports to the owner and an agent, on its schedule: each is told once", async () => {
    await owner("PUT", "/v1/jobs/build", {
      ...JOB,
      to: "owner,team:lead",
      trigger: "every 1h",
    })
    t.clock.advance(3_600_000)
    await hello(t, HOST, NOW)
    await passes(4)
    const id = [...sessions.keys()][0]!
    await finish(id, { result: WHY, failed: true })
    await passes(3)
    expect((await inbox()).map((i: any) => i.title)).toEqual([
      `Run ${id} failed: ${SAYS}`,
    ])
    expect(told.filter((x) => x.includes(`run ${id} failed`)).length).toBe(1)
  })

  test("its starter is gone: the owner gets it", async () => {
    const id = await one()
    await owner("DELETE", "/v1/agents/team%3Alead")
    await finish(id, { result: WHY, failed: true })
    expect((await inbox()).map((i: any) => i.title)).toEqual([
      `Run ${id} failed: ${SAYS}`,
    ])
  })

  test("a job whose `to` matches its own runs: the run itself is no reader", async () => {
    await owner("PUT", "/v1/jobs/build", { ...JOB, to: "build:*" })
    const id = await one(t.admin)
    expect(id).toStartWith("build:")
    await finish(id, { result: WHY, failed: true })
    // (started by the owner: it goes where the job says)
    expect((await inbox()).map((i: any) => i.title)).toEqual([
      `Run ${id} failed: ${SAYS}`,
    ])
  })

  test("failed: false is a success; what is no boolean, and no result, are refused", async () => {
    const id = await one()
    for (const failed of ["true", 1, null])
      expect(
        (await finish(id, { result: "x", failed })).body.error.message,
      ).toBe("failed is true or false")
    expect((await finish(id, { failed: true })).body.error.message).toBe(
      "finish needs a result",
    )
    expect((await run(id)).state).toBe("running")
    const res = await finish(id, { result: "done", failed: false })
    expect(res.body).toEqual({ finished: id, state: "succeeded" })
    expect(await run(id)).toMatchObject({ state: "succeeded", reason: null })
  })

  test("the reason: one line, 120 characters, no control characters; the first line that says something", async () => {
    const id = await one()
    await finish(id, {
      result: `\n\n  \u001b[31m${"long ".repeat(60)}\nmore`,
      failed: true,
    })
    const { reason } = await run(id)
    expect(reason).toStartWith("it says so: [31mlong long")
    expect(reason.length).toBe("it says so: ".length + 120)
    expect(reason).toEndWith("…")
  })

  test("the reason: the first line with a word in it, and no half of an emoji", async () => {
    const id = await one()
    await finish(id, {
      result: "---\n```\n## No access to the host\nmore",
      failed: true,
    })
    expect((await run(id)).reason).toBe("it says so: No access to the host")
    t.clock.advance(60_000)
    const two = await one()
    await finish(two, { result: `${"a".repeat(118)}😀😀😀`, failed: true })
    expect((await run(two)).reason).toBe(`it says so: ${"a".repeat(118)}…`)
    t.clock.advance(60_000)
    const three = await one()
    await finish(three, { result: "---", failed: true })
    expect((await run(three)).reason).toBe("it says so: no reason given")
  })

  test("a long result is cut in the news and whole in the run", async () => {
    const id = await one(t.admin)
    const long = `No access.\n${"x".repeat(40_000)}`
    await finish(id, { result: long, failed: true })
    expect((await run(id)).result).toBe(long)
    const { body } = (await inbox())[0]
    expect(body.length).toBeLessThan(33_000)
    expect(body).toContain("(cut; the whole result is in the run")
  })

  test("a turn whose start was not heard is its last turn all the same", async () => {
    const id = await one()
    await lastTurn(id) // (the end of a turn: the server takes it as idle)
    t.clock.advance(60_000)
    const two = await one()
    await report(t, HOST, [
      { type: "turn.ended", session: sessions.get(two), outcome: "failed" },
    ])
    await finish(two, { result: WHY, failed: true })
    await passes(62)
    expect((await run(two)).stopped).not.toBeNull()
  })

  describe("Subagents that it leaves at work", () => {
    const ends = async (id: string, more: Record<string, unknown>) => {
      await instructions(t, HOST)
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: sessions.get(id),
          outcome: "succeeded",
          reply: "bye",
          ...more,
        },
      ])
      return (await instructions(t, HOST)).map((i: any) => i.type)
    }

    test("are stopped when its last turn ends, before the plugin lets go of the session; told to nobody", async () => {
      const id = await one()
      await finish(id, { result: WHY, failed: true })
      expect(await ends(id, { background: 2 })).toEqual([
        "interrupt",
        "registration",
      ])
      expect((await run(id)).stopped).not.toBeNull()
      const { history } = (await owner("GET", "/v1/history?kind=run.stopped"))
        .body
      expect(history.map((h: any) => h.data)).toEqual([
        { id, job: "build", after: 0, why: "subagents" },
      ])
      // the turn that their end starts there is stopped as well
      await report(t, HOST, [
        { type: "turn.started", session: sessions.get(id) },
      ])
      await passes(3)
      expect(told.filter((x) => x.includes("was stopped"))).toEqual([])
      expect(told.length).toBe(1)
    })

    test("none at work: nothing is interrupted; not known: it is, and nothing is said", async () => {
      const id = await one()
      await finish(id, { result: WHY, failed: true })
      expect(await ends(id, {})).toEqual(["registration"])
      t.clock.advance(60_000)
      const two = await one()
      await finish(two, { result: WHY, failed: true })
      expect(await ends(two, { outcome: "failed" })).toEqual([
        "interrupt",
        "registration",
      ])
      expect((await run(two)).stopped).toBeNull()
    })

    test("of a run that succeeded in a job that keeps its sessions: left alone, as before", async () => {
      const id = await one()
      await finish(id, { result: "done" })
      expect(await ends(id, { background: 1 })).toEqual(["registration"])
    })

    test("somebody types there right after its last turn: the stop is taken back", async () => {
      const id = await one()
      await finish(id, { result: WHY, failed: true })
      const session = sessions.get(id)
      await report(t, HOST, [
        { type: "turn.ended", session, outcome: "succeeded", background: 1 },
        { type: "turn.started", session, typed: true },
      ])
      expect(
        (await instructions(t, HOST)).map((i: any) => i.type),
      ).not.toContain("interrupt")
    })

    test("a last turn that Autocode stopped took them along: no second interrupt", async () => {
      const id = await one()
      await finish(id, { result: WHY, failed: true })
      await passes(62)
      expect((await run(id)).stopped).not.toBeNull()
      expect(await ends(id, { outcome: "interrupted" })).toEqual([
        "registration",
      ])
    })
  })

  test("its last turn: stopped after agent.run_stop_after; its session kept a day, then deleted", async () => {
    await owner("PUT", "/v1/jobs/build", { ...JOB, delete_session: true })
    const id = await one()
    await finish(id, { result: WHY, failed: true })
    let got = await run(id)
    expect(got).toMatchObject({ session_kept: true, stopped: null })
    expect(Date.parse(got.session_until) - Date.parse(got.ended)).toBe(
      86_400_000,
    )
    await passes(58)
    expect((await run(id)).stopped).toBeNull()
    await passes(3)
    got = await run(id)
    expect(got.stopped).not.toBeNull()
    expect(got).toMatchObject({ state: "failed", result: WHY })
    // its agent is gone, and a second finish finds no run
    expect(
      (await owner("GET", "/v1/agents")).body.agents.map((a: any) => a.id),
    ).toEqual(["team:lead"])
  })

  test("agent.run_keep_failed 0: the session goes when its last turn ends", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.run_keep_failed": "0" },
    })
    await owner("PUT", "/v1/jobs/build", { ...JOB, delete_session: true })
    const id = await one()
    await finish(id, { result: WHY, failed: true })
    t.server.tick()
    const removes = (list: any[]) => list.filter((i) => i.type === "remove")
    expect(removes(await instructions(t, HOST))).toEqual([])
    await lastTurn(id)
    expect(removes(await instructions(t, HOST)).length).toBe(1)
  })

  test("the prompt says nothing of it where the plugin is older: its tool has no such field", async () => {
    await hello(t, HOST, { plugin: { version: "1.8.1-build176" } })
    expect((await run(await one())).prompt).not.toContain("failed=true")
  })

  test("the prompt says it, to a run of a batch too", async () => {
    const id = await one()
    expect((await run(id)).prompt).toContain(
      "End it with autocode_me action=finish result=<your result>; the " +
        "result goes to team:lead. If you could not do the work, add " +
        "failed=true and say why in the result; work done with a bad " +
        "outcome is no failure. This run may spend",
    )
    const b = (await start(["x"])).body.batch.id
    await passes(3)
    expect((await run(await runOf(b, 1))).prompt).toContain(
      "If you could not do the work, add failed=true and say why in the result;",
    )
  })
})

describe("in a batch", () => {
  const says = async (id: string, n: number, result = WHY) => {
    const r = await runOf(id, n)
    expect((await finish(r, { result, failed: true })).status).toBe(200)
    return r
  }

  test("it holds after 5 in a row that say it; the lines have what they say", async () => {
    const id = (await start(texts(20), { at_once: 1 })).body.batch.id
    for (const n of [1, 2, 3, 4, 5]) {
      await passes(3)
      await lastTurn(await says(id, n))
    }
    await passes(4)
    const b = await show(id)
    expect(b).toMatchObject({
      state: "held",
      reason: "5 runs failed in a row",
      failed: 5,
      waiting: 15,
      working: 0,
    })
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`batch ${id} holds: 5 failed in a row`)
    expect(told[0]).toContain("| variant 5 | No CPU host has the tool.")
    expect(told[0]).not.toContain("it says so")
  })

  test("its place, its cap and its count wait for its last turn: one notice, with the whole cost", async () => {
    const id = (await start(texts(2), { at_once: 1, tell: "failed" })).body
      .batch.id
    await passes(3)
    const r = await says(id, 1)
    await passes(4)
    expect(await counts(id)).toEqual([1, 1, 0])
    expect(told).toEqual([])
    await spend(r, 2.25, "last")
    await lastTurn(r)
    await passes(4)
    expect(await counts(id)).toEqual([0, 1, 1])
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`batch ${id}: run 1 failed`)
    expect(told[0]).toContain("| failed | $2.25 | variant 1 |")
  })

  test("five that say it at once, their last turns still at work: held when the fifth is over, and none told twice", async () => {
    const id = (await start(texts(20), { at_once: 5, tell: "failed" })).body
      .batch.id
    await passes(7)
    const runs: string[] = []
    for (const n of [1, 2, 3, 4, 5]) runs.push(await says(id, n))
    await passes(3)
    expect(await counts(id)).toEqual([15, 5, 0])
    expect((await show(id)).state).toBe("working")
    for (const r of runs) await lastTurn(r)
    await passes(4)
    expect((await show(id)).state).toBe("held")
    expect(told.length).toBe(1)
    for (const n of [1, 2, 3, 4, 5])
      expect(told[0]!.split(`| variant ${n} |`).length).toBe(2)
  })

  test("a last turn that never ends: it counts after ten minutes", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.run_stop_after": "1h" },
    })
    const id = (await start(texts(2), { at_once: 1 })).body.batch.id
    await passes(3)
    await says(id, 1)
    await passes(3)
    expect(await counts(id)).toEqual([1, 1, 0])
    t.clock.advance(10 * 60_000)
    await hello(t, HOST, NOW)
    await passes(3)
    expect((await show(id)).failed).toBe(1)
  })

  test("held while a sixth is in its last turn: that one is told of when it is over, with its cost", async () => {
    const id = (await start(texts(20), { at_once: 6, tell: "failed" })).body
      .batch.id
    await passes(8)
    const six = await says(id, 6)
    for (const n of [1, 2, 3, 4, 5]) await lastTurn(await says(id, n))
    await passes(4)
    expect((await show(id)).state).toBe("held")
    expect(told.length).toBe(1)
    expect(told[0]).toContain("| variant 5 |")
    expect(told[0]).not.toContain("| variant 6 |")
    await spend(six, 1.25, "last")
    await lastTurn(six)
    await passes(4)
    expect(told.length).toBe(2)
    expect(told[1]).toContain(`batch ${id}: run 6 failed`)
    expect(told[1]).toContain("| failed | $1.25 | variant 6 |")
  })

  test("a run stopped at its time limit is over at once, though its turn has not ended", async () => {
    await owner("PATCH", "/v1/jobs/build", { timeout: "10m" })
    const id = (await start(texts(2), { at_once: 1 })).body.batch.id
    await passes(3)
    t.clock.advance(10 * 60_000)
    await hello(t, HOST, NOW)
    await passes(1)
    expect((await show(id)).failed).toBe(1)
  })

  test("cancelled right after its last turn: what begins by itself there later changes no sums", async () => {
    const id = (await start(texts(3), { at_once: 1 })).body.batch.id
    await passes(3)
    const r = await says(id, 1)
    await lastTurn(r)
    const gone = await as(lead, "POST", `/v1/batches/${id}/cancel`, {
      text: "enough",
    })
    expect(gone.status).toBe(200)
    const before = await counts(id)
    expect(before).toEqual([0, 0, 1])
    await report(t, HOST, [{ type: "turn.started", session: sessions.get(r) }])
    expect(await counts(id)).toEqual(before)
  })

  test("the end's notice counts them, and the owner gets the batch's one alert", async () => {
    const id = (await start(texts(2))).body.batch.id
    await passes(4)
    await lastTurn(await says(id, 1))
    const two = await runOf(id, 2)
    await finish(two, { result: "0.91" })
    await lastTurn(two)
    await passes(4)
    expect(told.length).toBe(1)
    expect(told[0]).toContain("1 succeeded, 1 failed")
    expect((await inbox()).map((i: any) => i.title)).toEqual([
      `Batch ${id} of the job build: 1 of 2 runs failed`,
    ])
    const got = await as(lead, "GET", `/v1/batches/${id}/runs/1`)
    expect(got.body.run).toMatchObject({
      state: "failed",
      reason: SAYS,
      result: WHY,
    })
  })
})
