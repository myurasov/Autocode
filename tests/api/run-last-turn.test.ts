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
        "after 1m (agent.run_stop_after). The run cost $0.00 so far.",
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

  // 1.6.10: it said "owner" for every run that ended.
  test("the run's agent is unregistered by Autocode, and History says so", async () => {
    await working()
    await finished()
    const [last] = await history("agent.unregistered")
    expect(last).toMatchObject({ agent: RUN, data: { by: "autocode" } })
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
      { session: "ses_run1", agent: null, ended: true },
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

  test("a run that ends idle, its last reply the result, has no last turn: the plugin is told at once, as before", async () => {
    await working({ delete_session: false })
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "done",
      },
    ])
    expect(await run_()).toMatchObject({ state: "succeeded", result: "done" })
    expect(of(await sent(), "registration")).toEqual([
      { session: "ses_run1", agent: null, ended: true },
    ])
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
  })

  // The review: finish is called inside a turn, so a turn runs, also when
  // the server did not hear it start. Such a run had no last turn: a kept
  // session was watched by nothing.
  test("finish from a session whose turn's start was not heard: the run has a last turn all the same", async () => {
    await working({ delete_session: false })
    await turnEnds("succeeded")
    // a turn began and its start was lost; the model calls finish in it
    await finished()
    expect(of(await sent(), "registration")).toEqual([])
    expect(
      (await hello(t, HOST, { active: ["ses_run1"] })).body.registered,
    ).toMatchObject({ ses_run1: RUN })
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
  })

  test("the owner registers the session as an agent during the last turn: it is that agent's, and the plugin is not told that it is nobody's", async () => {
    await working({ delete_session: false })
    await finished()
    const reg = await owner("POST", "/v1/agents", {
      id: "team:kept",
      session: "ses_run1",
    })
    expect(reg.status).toBe(201)
    expect(
      (await hello(t, HOST, { active: ["ses_run1"] })).body.registered,
    ).toMatchObject({ ses_run1: "team:kept" })
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await turnEnds("succeeded")
    expect(of(await sent(), "registration")).toEqual([])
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
    expect(told.body).toContain("The run cost $0.30 so far.")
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
        "at the run's time limit (5m). The run cost $0.00 so far.",
    )
  })

  test("the stop at the time limit is checked: the interrupt is sent again while the turn runs, a minute later and then at twice the time each; the owner is alerted once, at the second", async () => {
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
      "Autocode interrupted its session ses_run1, and a turn still runs " +
        "in it a minute later. It is interrupted again now, and then " +
        "after 2, 4, 8 minutes and so on while the turn runs; stop the " +
        "session in OpenCode if that does not help.",
    )
    // the third two minutes after the second, and so on, each twice as
    // long after the one before
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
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

  test("a last turn's stop is checked the same way; a session that is to be removed is removed when two interrupts did not end its turn", async () => {
    await working()
    await finished()
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(1 * MIN)
    let out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(of(out, "remove")).toEqual([])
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
    t.clock.advance(2 * MIN)
    out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
    expect((await history("run.stopped"))[0].data).toEqual({
      id: RUN,
      job: "mail",
      after: 4 * MIN,
      tries: 3,
      removed: true,
    })
    // and that is the end of it
    t.clock.advance(30 * MIN)
    out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "remove")).toEqual([])
  })

  test("the interrupt of a stop is dropped when the host has not taken it within a minute", async () => {
    await working({ delete_session: false })
    await finished()
    t.clock.advance(1 * MIN)
    t.server.tick()
    const row = t.server.db
      .query(
        "SELECT created_at, expires_at FROM instructions " +
          "WHERE type = 'interrupt' ORDER BY created_at DESC",
      )
      .get() as any
    expect(row.expires_at - row.created_at).toBe(60_000)
  })

  test("a job deleted under its run's last turn: the turn is stopped all the same", async () => {
    await working()
    await finished()
    expect((await owner("DELETE", "/v1/jobs/mail")).status).toBe(200)
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    await turnEnds()
    expect(of(await sent(), "remove")).toEqual([{ session: "ses_run1" }])
  })
})

// The review: a prompt that is on its way counts as busy too, and is no
// turn: a run that fails at its limit in that state has no last turn. (A
// guard: the prompt goes with the agent, so no alert came before either.)
test("a run that fails at its time limit while a prompt for it is still on its way has no last turn: no second interrupt, no alert", async () => {
  await working({ timeout: "5m" })
  // its turn ends with nothing said: the run goes on, idle
  await report(t, HOST, [
    { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
  ])
  expect(await run_()).toMatchObject({ state: "running" })
  t.clock.advance(4 * MIN)
  // a message for it is handed to its host, which does not take it
  await owner("POST", "/v1/messages", { to: RUN, text: "Go on." })
  t.server.tick()
  expect(
    t.server.db
      .query("SELECT busy, inject_pending_at FROM sessions WHERE id = ?")
      .get("ses_run1"),
  ).toMatchObject({ busy: 1, inject_pending_at: t.clock.now() })
  t.clock.advance(1 * MIN)
  t.server.tick()
  expect(await run_()).toMatchObject({ state: "failed" })
  t.clock.advance(1 * MIN)
  t.server.tick()
  expect((await alerts()).map((i: any) => i.title)).toEqual([
    `Run ${RUN} failed: time limit (5m)`,
  ])
  expect(
    (
      t.server.db
        .query("SELECT count(*) AS n FROM instructions WHERE type = ?")
        .get("interrupt") as any
    ).n,
  ).toBe(1)
})

describe("the session's host is offline", () => {
  const offline = () =>
    t.server.db.query("UPDATE hosts SET online = 0 WHERE id = ?").run(HOST)

  test("nothing is sent and nobody is told; the last turn is stopped when the host is back", async () => {
    await working()
    await finished()
    offline()
    t.clock.advance(10 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    expect(await history("run.stopped")).toEqual([])
    expect((await run_()).stopped).toBe(null)
    await hello(t, HOST, { active: ["ses_run1"] })
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
  })

  test("Stop All leaves a last turn on an offline host to the scheduler", async () => {
    await working()
    await finished()
    offline()
    expect((await owner("POST", "/v1/stop-all")).status).toBe(200)
    expect(await history("run.stopped")).toEqual([])
  })

  test("the minute to the next try counts from the host's return: no false alert", async () => {
    await working({ timeout: "5m" })
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    offline()
    // a pass now and then while it is away
    for (let i = 0; i < 10; i++) {
      t.clock.advance(1 * MIN)
      t.server.tick()
    }
    await hello(t, HOST, { active: ["ses_run1"] })
    expect(of(await sent(), "interrupt")).toEqual([])
    const stuck = `The session of run ${RUN} does not stop`
    expect((await alerts()).map((i: any) => i.title)).not.toContain(stuck)
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await alerts()).map((i: any) => i.title)).toContain(stuck)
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

  test("somebody typed into the kept session: the last turn is over, and that turn is left alone", async () => {
    await working({ delete_session: false })
    await finished()
    t.clock.advance(10 * SEC)
    // the last turn's end was lost; the owner types into the kept session
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    t.clock.advance(5 * MIN)
    const out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "registration")).toEqual([
      { session: "ses_run1", agent: null },
    ])
    expect(await history("run.stopped")).toEqual([])
  })

  test("somebody typed into a session that was to be removed: it is removed", async () => {
    await working()
    await finished()
    t.clock.advance(10 * SEC)
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    const out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
  })

  test("a turn's start said again while the last turn runs changes nothing: it is stopped when its time is up", async () => {
    await working()
    await finished()
    t.clock.advance(10 * SEC)
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    let out = await sent()
    expect(of(out, "interrupt")).toEqual([])
    expect(of(out, "remove")).toEqual([])
    t.clock.advance(50 * SEC)
    out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
  })
})

/*
 * The review before 1.6.6: a kept session (a failed run's, or a job with
 * delete_session off) was watched by nothing once its last turn had ended.
 * OpenCode starts turns by itself: when a command that the run left in the
 * background ends, when a Subagent's result comes, when it resumes a turn.
 * Such a turn is the run's work going on after its end, past its time
 * limit too.
 */
describe("a kept session after its run's end", () => {
  const kept = async () => {
    await working({ delete_session: false })
    await finished()
    await turnEnds("succeeded")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    t.clock.advance(10 * MIN)
  }

  test("a turn that begins by itself is stopped at once: said in History, the destination told once", async () => {
    await kept()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    let out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await history("run.stopped")).map((h: any) => h.data)).toEqual([
      { id: RUN, job: "mail", after: 10 * MIN, why: "after its end" },
    ])
    const told = (await alerts()).filter(
      (i: any) => i.title === `Run ${RUN} was stopped`,
    )
    expect(told.map((i: any) => i.body)).toEqual([
      "Its session began to work again by itself after the run ended. " +
        "Autocode stopped it at once. The run cost $0.00 so far.",
    ])
    await turnEnds()
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    // a second one: stopped and recorded, and nobody told again
    t.clock.advance(1 * MIN)
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await history("run.stopped")).length).toBe(2)
    expect(
      (await alerts()).filter((i: any) => i.title.includes("stop")).length,
    ).toBe(1)
  })

  test("its stop is checked as every stop: sent again a minute later, with the alert", async () => {
    await kept()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await alerts()).map((i: any) => i.title)).toContain(
      `The session of run ${RUN} does not stop`,
    )
  })

  test("a turn that somebody typed, and a compaction asked for, are left alone", async () => {
    await kept()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([])
    await turnEnds("succeeded")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "compaction" },
    ])
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    expect(await history("run.stopped")).toEqual([])
  })

  /*
   * 1.6.9, seen live on 2026-12-24: the owner went on in the kept session
   * of a run and had it start four Subagents. The first one's result began
   * a turn by itself, which was stopped, the other three with it. The
   * notices of those waited there when the owner typed "continue": that
   * turn was stopped too ("why you keep stopping?").
   */
  test("from the first turn that somebody typed there the session is theirs: a turn that begins by itself after it is left alone, whatever started it", async () => {
    await kept()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    await turnEnds("succeeded")
    // a Subagent's result, a turn that OpenCode resumed, and one that the
    // plugin finds at work when it comes back
    for (const start of [{ by: "notice", ref: "ses_sub" }, {}]) {
      t.clock.advance(4 * MIN)
      await report(t, HOST, [
        { type: "turn.started", session: "ses_run1", ...start },
      ])
      t.clock.advance(20 * MIN)
      expect(of(await sent(), "interrupt")).toEqual([])
      await turnEnds("succeeded")
    }
    await hello(t, HOST, { active: ["ses_run1"] })
    t.clock.advance(20 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    expect(await history("run.stopped")).toEqual([])
    const run = await run_()
    expect(run.stopped).toBe(null)
    // it says since when: 10 minutes after the run's end
    expect(Date.parse(run.taken) - Date.parse(run.ended)).toBe(10 * MIN)
    expect(
      (await alerts()).filter((i: any) => i.title.includes("stop")),
    ).toEqual([])
  })

  test("a prompt that somebody typed behind OpenCode's notices, which waited there: the turn is theirs, and so is the session", async () => {
    await kept()
    await report(t, HOST, [
      {
        type: "turn.started",
        session: "ses_run1",
        by: "notice",
        ref: "ses_sub",
        typed: true,
      },
    ])
    t.clock.advance(20 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    await turnEnds("succeeded")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([])
    expect(await history("run.stopped")).toEqual([])
  })

  test("a turn that was stopped before somebody typed there stays stopped; what follows the typed one is theirs", async () => {
    await kept()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    await turnEnds()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    await turnEnds("succeeded")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    t.clock.advance(20 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    expect((await history("run.stopped")).length).toBe(1)
  })

  // The second review: a run may have asked for the compaction itself.
  test("a compaction does not make the session somebody's: what begins by itself after it is stopped", async () => {
    await kept()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "compaction" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([])
    await turnEnds("succeeded")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await run_()).taken).toBeUndefined()
  })

  // The second review: an interrupt that the host had not taken yet was
  // handed out after the turn that it was for, and hit the owner's.
  test("an interrupt that is still on its way is taken back when somebody's turn starts", async () => {
    await kept()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
      { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([])
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    // so is one that was fetched and never answered: it does not come again
    await turnEnds("succeeded")
  })

  test("a run that was cancelled, or failed at its time limit, while its host was away: the interrupt does not hit the turn that somebody typed there meanwhile", async () => {
    for (const how of ["cancel", "limit"]) {
      const session = `ses_run${spawned + 1}`
      await owner("PUT", "/v1/jobs/mail", {
        ...JOB,
        timeout: "10m",
        delete_session: false,
      })
      const { id } = (await owner("POST", "/v1/jobs/mail/run")).body.run
      await sent()
      await sent()
      await report(t, HOST, [{ type: "turn.started", session }])
      t.clock.advance(2 * MIN)
      t.server.maintenance()
      if (how === "cancel")
        await owner("POST", `/v1/runs/${encodeURIComponent(id)}/cancel`, {})
      else t.clock.advance(10 * MIN)
      t.server.tick()
      expect((await run_()).state).toBe(
        how === "cancel" ? "cancelled" : "failed",
      )
      // the host is back: what happened there comes with its first events
      await hello(t, HOST)
      await report(t, HOST, [
        { type: "turn.ended", session, outcome: "succeeded" },
        { type: "turn.started", session, by: "user", prompt: "p1" },
      ])
      expect(of(await sent(), "interrupt"), how).toEqual([])
      t.clock.advance(5 * MIN)
      expect(of(await sent(), "interrupt"), how).toEqual([])
      await report(t, HOST, [
        { type: "turn.ended", session, outcome: "succeeded" },
      ])
    }
  })

  /*
   * The second review, with a real OpenCode: the server restarted, and the
   * plugin's hello said that the session was at work before its events said
   * who had started that. The owner was told of a stop, and at times the
   * interrupt went out.
   */
  test("a turn that is only found at work waits 5 seconds for the word of what started it: somebody's is left alone, any other is stopped then", async () => {
    await kept()
    for (const found of [
      () => hello(t, HOST, { active: ["ses_run1"] }),
      // the plugin's list of every minute
      () => report(t, HOST, [{ type: "turns.active", sessions: ["ses_run1"] }]),
    ]) {
      await found()
      expect(of(await sent(), "interrupt")).toEqual([])
      t.clock.advance(5 * SEC)
      expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
      await turnEnds()
      t.clock.advance(1 * MIN)
      expect(of(await sent(), "interrupt")).toEqual([])
    }
    expect((await history("run.stopped")).length).toBe(2)
    // the word that somebody typed it comes behind the list
    await hello(t, HOST, { active: ["ses_run1"] })
    await sent()
    t.clock.advance(1 * SEC)
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    t.clock.advance(20 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([])
    expect((await history("run.stopped")).length).toBe(2)
    expect((await run_()).taken).toBeString()
  })

  test("a session that is an agent's now: a prompt typed there takes no interrupt of Stop All's back", async () => {
    await kept()
    const reg = await owner("POST", "/v1/agents", {
      id: "team:kept",
      session: "ses_run1",
    })
    expect(reg.status).toBe(201)
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    expect((await owner("POST", "/v1/stop-all")).status).toBe(200)
    // (the start of a turn before that comes late)
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    expect(of(await sent(), "interrupt")).toContainEqual({
      session: "ses_run1",
    })
  })

  test("what somebody typed while the run still worked does not make the session theirs: the run's work after its end is stopped", async () => {
    await working({ delete_session: false })
    await turnEnds("interrupted")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "user", prompt: "p1" },
    ])
    await finished()
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    await turnEnds()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
  })

  test("a failed run's kept session: a turn that begins by itself after the time limit is stopped at once", async () => {
    await working({ timeout: "5m" })
    t.clock.advance(5 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    await turnEnds()
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    t.clock.advance(20 * MIN)
    // the plugin finds it at work (a command of the run ended)
    await hello(t, HOST, { active: ["ses_run1"] })
    t.clock.advance(5 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await history("run.stopped"))[0].data).toMatchObject({
      why: "after its end",
    })
    // its destination was told of the failure, and is not told again
    expect(
      (await alerts()).filter((i: any) => i.title.includes("was stopped")),
    ).toEqual([])
    // this turn's stop is its first: sent again a minute later, with the
    // alert (the stop at the time limit, long over, does not count)
    t.clock.advance(1 * MIN)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    expect((await alerts()).map((i: any) => i.title)).toContain(
      `The session of run ${RUN} does not stop`,
    )
  })

  test("a session that is an agent's now is that agent's", async () => {
    await kept()
    const reg = await owner("POST", "/v1/agents", {
      id: "team:kept",
      session: "ses_run1",
    })
    expect(reg.status).toBe(201)
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "notice" },
    ])
    expect(of(await sent(), "interrupt")).toEqual([])
  })
})

/*
 * The review: after finish the session's tools told it to register, and
 * it could. A kept session then lived on as an agent with no time limit.
 */
describe("what an ended run's session may do", () => {
  test("while its last turn runs it cannot register itself, and its tools say that the run has ended; the owner may register it", async () => {
    await working({ delete_session: false })
    await finished()
    const token = await sessionToken(t, HOST, "ses_run1")
    const reg = await as(token, "POST", "/v1/agents", { id: "team:again" })
    expect(reg.status).toBe(403)
    expect(reg.body.error).toEqual({
      code: "run_ended",
      message:
        `this session was the run ${RUN}, which has ended: end your turn ` +
        "now, with no further tool call",
    })
    const fin = await as(token, "POST", "/v1/me/finish", { result: "again" })
    expect(fin.body.error.code).toBe("run_ended")
    // once the last turn has ended the session is as any other, but its
    // token: that ended with the run (1.8.3)
    await turnEnds("succeeded")
    const dead = await as(token, "POST", "/v1/me/finish", { result: "x" })
    expect(dead.status).toBe(401)
    const fresh = await sessionToken(t, HOST, "ses_run1")
    const later = await as(fresh, "POST", "/v1/me/finish", { result: "x" })
    expect(later.body.error.code).toBe("not_registered")
    expect(
      (await as(fresh, "POST", "/v1/agents", { id: "team:again" })).status,
    ).toBe(201)
  })
})

test("a change of agent.run_stop_after is told to no agent: it holds for runs' last turns only", async () => {
  await call(t.url, t.admin, "PATCH", "/v1/settings", {
    server: { "agent.run_stop_after": "30s" },
  })
  t.server.tick()
  expect(
    (await owner("GET", "/v1/messages?agent=team:lead")).body.messages,
  ).toEqual([])
  expect(of(await instructions(t, HOST), "inject")).toEqual([])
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
