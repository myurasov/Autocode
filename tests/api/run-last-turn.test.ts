/*
 * A run's end is the end of its session's work (spec, Spawned Agents;
 * 1.6.6). A run that calls finish inside a turn is over at once, and the
 * turn that still runs in its session is its last turn. Through 1.6.5
 * nothing watched that turn: a model that went on calling tools worked for
 * hours, counted for nobody (two such sessions on 2026-12-22). Now the last
 * turn gets agent.run_stop_after (1m) and is stopped then, or at the run's
 * time limit when that comes first; a stop that did not take is sent again
 * every minute; a last turn whose end was not said is taken as ended; and
 * the plugin is told of the un-registration when the last turn ends, so
 * that it reports the turn's steps and keeps Autocode's line until then.
 * The plugin is played over its channel.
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
const SEC = 1000
const MIN = 60_000
const RUN = "mail:2026-10-28T12:00"

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)

const JOB = {
  host: HOST,
  description: "Summarizes the day's mail",
  model: "fake/main",
  prompt: "Summarize today's mail in five lines.",
  trigger: "fire-only",
  to: "owner",
}

// The instructions sent on a tick, acked as the plugin does.
let spawned = 0
async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) {
    if (i.type === "spawn") {
      spawned += 1
      await ack(t, HOST, i.id, { session: `ses_run${spawned}` })
    } else await ack(t, HOST, i.id, { ok: true })
  }
  return out
}
const of = (out: any[], type: string) =>
  out.filter((i) => i.type === type).map((i) => i.payload)
const run_ = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert",
  )

// A run of the job whose session runs a turn, as after its first prompt.
async function working(job: Record<string, unknown> = {}, by?: string) {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, ...job })
  if (by) await as(by, "POST", "/v1/jobs/mail/run", {})
  else await owner("POST", "/v1/jobs/mail/run")
  await sent()
  await sent()
  await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
}
// It calls finish inside that turn, which goes on.
async function finished() {
  const token = await sessionToken(t, HOST, "ses_run1")
  const fin = await as(token, "POST", "/v1/me/finish", { result: "done" })
  expect(fin.status).toBe(200)
}
const turnEnds = (outcome = "interrupted") =>
  report(t, HOST, [{ type: "turn.ended", session: "ses_run1", outcome }])

beforeEach(async () => {
  spawned = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
    },
  })
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("a finished run's last turn", () => {
  test("it is stopped agent.run_stop_after (1m) after the run's end: interrupted, said in History, the destination told; the session is removed when the turn ends", async () => {
    await working()
    await finished()
    expect(await run_()).toMatchObject({ state: "succeeded", stopped: null })
    t.clock.advance(59 * SEC)
    let out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "remove")).toEqual([])
    t.clock.advance(1 * SEC)
    out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(of(out, "remove")).toEqual([])
    // the run stays what it was, and says when it was stopped
    const run = await run_()
    expect(run).toMatchObject({ state: "succeeded", result: "done" })
    expect(run.stopped).toBe(new Date(t.clock.now()).toISOString())
    expect((await history("run.stopped")).map((h: any) => h.data)).toEqual([
      { id: RUN, job: "mail", after: 60_000, why: "agent.run_stop_after" },
    ])
    const told = (await alerts()).find(
      (i: any) => i.title === `Run ${RUN} was stopped`,
    )
    expect(told.body).toBe(
      "Its session worked on after the run ended. Autocode stopped it " +
        "after 1m (agent.run_stop_after). The run cost $0.00 in all.",
    )
    // the stop took: the session goes, and nothing more is sent
    await turnEnds()
    out = await sent()
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(5 * MIN)
    out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(
      (await alerts()).filter((i: any) => i.title.includes("stop")).length,
    ).toBe(1)
  })

  test("a run that an agent started: the agent is told of the stop", async () => {
    await working({}, lead)
    await finished()
    t.clock.advance(1 * MIN)
    await sent()
    const mine = (await owner("GET", "/v1/messages?agent=team:lead")).body
      .messages
    expect(mine.map((m: any) => m.subject).sort()).toEqual([
      `result of run ${RUN} ($0.00+)`,
      `run ${RUN} was stopped`,
    ])
  })

  test("a last turn that ends in time is not stopped, and nobody is told", async () => {
    await working()
    await finished()
    t.clock.advance(30 * SEC)
    await turnEnds("succeeded")
    let out = await sent()
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(5 * MIN)
    out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(await history("run.stopped")).toEqual([])
    expect((await run_()).stopped).toBe(null)
  })

  test("agent.run_stop_after is a setting of the Wakes and Jobs: 1m by default; a rule for the job's runs sets it; 0 stops at once", async () => {
    const view = (await owner("GET", "/v1/settings")).body
    expect(view.defaults["agent.run_stop_after"]).toBe("1m")
    expect(view.schema["agent.run_stop_after"]).toMatchObject({
      kind: "duration",
      scope: "agent",
      topic: "Wakes and Jobs",
    })
    await owner("PATCH", "/v1/settings", {
      rules: [{ match: "mail:*", settings: { "agent.run_stop_after": "10s" } }],
    })
    await working()
    await finished()
    t.clock.advance(9 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([])
    t.clock.advance(1 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await history("run.stopped"))[0].data).toMatchObject({
      after: 10_000,
    })
  })

  test("0 stops the last turn at once", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.run_stop_after": "0" },
    })
    await working()
    await finished()
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
  })

  test("a kept session (delete_session off) is stopped and kept", async () => {
    await working({ delete_session: false })
    await finished()
    t.clock.advance(1 * MIN)
    let out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    await turnEnds()
    out = await sent()
    expect(of(out, "remove")).toEqual([])
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
  })
})

describe("the plugin keeps the session until the last turn ends", () => {
  // Its steps are reported and Autocode's line stays in the system text
  // while the plugin has the session as registered: through 1.6.5 it was
  // told of the un-registration at the run's end, so the finishing step
  // and the closing reply were counted for nobody, and the closing reply
  // missed the provider's cache.
  test("the un-registration is told when the last turn ends, not when the run does", async () => {
    await working({ delete_session: false })
    await finished()
    expect(
      (await owner("GET", `/v1/agents/${RUN}`)).status,
      "the agent itself goes at once",
    ).toBe(404)
    expect(of(await sent(), "registration")).toEqual([])
    await turnEnds("succeeded")
    expect(of(await sent(), "registration")).toEqual([
      { session: "ses_run1", agent: null },
    ])
  })

  test("a session that is removed when its last turn ends is not told", async () => {
    await working()
    await finished()
    expect(of(await sent(), "registration")).toEqual([])
    await turnEnds("succeeded")
    const out = await sent()
    expect(of(out, "registration")).toEqual([])
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
  })

  test("a run that ends with no turn running tells the plugin at once, as before", async () => {
    await working({ delete_session: false })
    await turnEnds("succeeded")
    await finished()
    expect(of(await sent(), "registration")).toEqual([
      { session: "ses_run1", agent: null },
    ])
  })

  test("a plugin that starts while a last turn runs has the session in the hello's registered, under the run's ID", async () => {
    await working()
    await finished()
    const reply = (await hello(t, HOST, { active: ["ses_run1"] })).body
    expect(reply.registered).toMatchObject({ ses_run1: RUN })
    await turnEnds("succeeded")
    expect(
      (await hello(t, HOST, { active: [] })).body.registered.ses_run1,
    ).toBeUndefined()
  })

  test("the last turn's steps count for the run, also after it was stopped", async () => {
    await working()
    const step = (usd: number, id: string) =>
      report(t, HOST, [
        { type: "cost", session: "ses_run1", usd, step: id, context: 1000 },
      ])
    await step(0.1, "s1")
    await finished()
    await step(0.2, "s2")
    t.clock.advance(1 * MIN)
    await sent()
    await step(0.3, "s3")
    expect((await run_()).cost).toBeCloseTo(0.6, 6)
    const told = (await alerts()).find(
      (i: any) => i.title === `Run ${RUN} was stopped`,
    )
    // what it cost when it was stopped
    expect(told.body).toContain("The run cost $0.30 in all.")
  })
})

describe("a run's time limit holds for its session", () => {
  test("a last turn is stopped at the run's time limit when that comes before agent.run_stop_after", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.run_stop_after": "10m" },
    })
    await working({ timeout: "5m" })
    t.clock.advance(4 * MIN)
    await finished()
    t.clock.advance(59 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([])
    t.clock.advance(1 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    // it succeeded: the limit stops its session, it does not fail it
    expect(await run_()).toMatchObject({ state: "succeeded" })
    expect((await history("run.stopped")).map((h: any) => h.data)).toEqual([
      { id: RUN, job: "mail", after: 60_000, why: "time limit" },
    ])
    const told = (await alerts()).find(
      (i: any) => i.title === `Run ${RUN} was stopped`,
    )
    expect(told.body).toBe(
      "Its session worked on after the run ended. Autocode stopped it " +
        "at the run's time limit (5m). The run cost $0.00 in all.",
    )
  })

  test("the stop at the time limit is checked: the interrupt is sent again every minute while the turn runs; the owner is alerted once, at the second", async () => {
    await working({ timeout: "5m" })
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(await run_()).toMatchObject({
      state: "failed",
      reason: "time limit (5m)",
    })
    const failed = `Run ${RUN} failed: time limit (5m)`
    const stuck = `The session of run ${RUN} does not stop`
    expect((await alerts()).map((i: any) => i.title)).toEqual([failed])
    // the turn goes on
    t.clock.advance(59 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([])
    t.clock.advance(1 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    const titles = (await alerts()).map((i: any) => i.title)
    expect(titles.filter((x: string) => x === stuck).length).toBe(1)
    const alert = (await alerts()).find((i: any) => i.title === stuck)
    expect(alert.body).toBe(
      "Autocode interrupted its session ses_run1 twice, and a turn still " +
        "runs in it. Autocode tries again every minute; stop the session " +
        "in OpenCode if that does not help.",
    )
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await alerts()).filter((i: any) => i.title === stuck).length).toBe(
      1,
    )
    // it stops: nothing more
    await turnEnds()
    t.clock.advance(5 * MIN)
    const out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    // a failed run's session is kept
    expect(of(out, "remove")).toEqual([])
    // (History gives the newest first)
    expect(
      (await history("run.stopped")).map((h: any) => h.data.tries),
    ).toEqual([3, 2])
  })

  test("a last turn's stop is checked the same way", async () => {
    await working()
    await finished()
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(
      (await alerts()).filter(
        (i: any) => i.title === `The session of run ${RUN} does not stop`,
      ).length,
    ).toBe(1)
    // the destination is told of the stop once
    expect(
      (await alerts()).filter((i: any) => i.title === `Run ${RUN} was stopped`)
        .length,
    ).toBe(1)
    await turnEnds()
    expect(of(await sent(), "remove")).toEqual([{ session: "ses_run1" }])
  })
})

describe("a last turn whose end was not said", () => {
  test("the plugin came back and the session is idle: the session is removed at the next pass", async () => {
    await working()
    await finished()
    await hello(t, HOST, { active: [] })
    const out = await sent()
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    expect(await history("run.stopped")).toEqual([])
  })

  test("the session was deleted: nothing is stopped and nothing removed", async () => {
    await working()
    await finished()
    await report(t, HOST, [{ type: "session.deleted", session: "ses_run1" }])
    t.clock.advance(5 * MIN)
    const out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "remove")).toEqual([])
    expect(await history("run.stopped")).toEqual([])
  })

  test("a new turn began in a kept session: it is not the run's, and is left alone", async () => {
    await working({ delete_session: false })
    await finished()
    t.clock.advance(10 * SEC)
    // the last turn's end was lost; the owner types into the kept session
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    t.clock.advance(5 * MIN)
    const out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "registration")).toEqual([
      { session: "ses_run1", agent: null },
    ])
  })
})

test("Stop All stops the last turns too", async () => {
  await working()
  await finished()
  expect((await owner("POST", "/v1/stop-all")).status).toBe(200)
  const out = await sent()
  expect(of(out, "interrupt")).toContainEqual({ session: "ses_run1" })
  expect((await history("run.stopped")).map((h: any) => h.data)).toEqual([
    { id: RUN, job: "mail", after: 0, why: "stop-all" },
  ])
  // once: the pass a minute later sends it again only as a second try
  expect((await run_()).stopped).not.toBe(null)
})
