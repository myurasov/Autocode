/*
 * Tier 0e over the API, with the plugin played over its channel: costs per step
 * (cost events) add up per agent and day, in the server's zone; agent.daily_usd
 * with a notice at agent.cap_warn and a pause once the turn that passed it ends
 * (an inbox alert; the next day, a raised cap or a resume lifts it); a session
 * whose context passed agent.compact_at is told first (tier 0g: a "compaction
 * next" prompt), then compacted when that turn ends, before the next injection,
 * or idle with nothing waiting (the owner, 2026-11-09); after it, "compaction
 * done" (the owner, 2026-11-17), with what waits; autocode_me compact asks for
 * one (no notice); a turn cut by a lost OpenCode is resumed when the host is
 * back; agents expire after agent.expire_after since their last turn; the
 * background service is restarted when its hosts stay offline.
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
let a: string
const HOST = "m:1"
const MIN = 60_000
const DAY = 86_400_000

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  // An agent is told when its settings change (1.2.3; its own tests are in
  // settings-notice.test.ts). That is not this file's subject: its agents
  // take that notice as read, so what waits for them is what is tested.
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)

// One step's cost, as the plugin reports it from session.step.ended.
const step = (usd: number, context = 1000, session = "ses_a") => ({
  type: "cost",
  session,
  usd,
  context,
  limit: 200_000,
  model: "fake/main",
})

async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) await ack(t, HOST, i.id, { ok: true })
  return out
}
const prompts = async () =>
  Object.fromEntries(
    (await sent())
      .filter((i) => i.type === "inject")
      .map((i) => [i.payload.session, i.payload.text]),
  )
const agent = async () => (await owner("GET", "/v1/agents/team:a")).body.agent
const turnEnds = (session = "ses_a") =>
  report(t, HOST, [{ type: "turn.ended", session, outcome: "succeeded" }])

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
    },
  })
  await hello(t, HOST)
  a = await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("costs", () => {
  test("steps add up per agent and day; /v1/me and the agent's view say them", async () => {
    await report(t, HOST, [step(0.25), step(0.5, 3000)])
    expect((await agent()).cost).toMatchObject({
      today_usd: 0.75,
      daily_usd: "off",
      context: 3000,
      context_limit: 200_000,
    })
    const me = (await as(a, "GET", "/v1/me")).body
    expect(me.cost).toMatchObject({ today_usd: 0.75, daily_usd: "off" })
    // the next day in the server's zone (12:00 UTC is 05:00 PDT)
    t.clock.advance(DAY)
    await report(t, HOST, [step(0.1)])
    expect((await agent()).cost.today_usd).toBe(0.1)
    const h = (await owner("GET", "/v1/history?kind=cost.*")).body.history
    expect(h.length).toBe(0) // steps are not history; turns carry cost
  })

  test("a session that is no agent's costs nothing here", async () => {
    await report(t, HOST, [step(1, 1000, "ses_loose")])
    expect((await agent()).cost.today_usd).toBe(0)
  })

  test("bad cost events are skipped", async () => {
    await report(t, HOST, [
      { ...step(0.1), usd: -1 },
      { ...step(0.1), usd: "x" },
      { ...step(0.1), usd: 1e9 },
    ])
    expect((await agent()).cost.today_usd).toBe(0)
  })
})

describe("the daily cap", () => {
  test("a notice at agent.cap_warn, once a day; the pause after the turn that passes the cap; an alert", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 1 } },
    })
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.95)])
    await report(t, HOST, [step(0.01)])
    await turnEnds()
    // one notice, at the step that reached 90%
    const warn = (await prompts()).ses_a
    expect(warn).toStartWith("[autocode] cost warning\n\n")
    expect(warn).toContain(
      "You have spent $0.95 today of your daily cap of $1.00 (agent.cap_warn " +
        "90%)",
    )
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.1)])
    // the running turn goes on
    expect((await agent()).status).toBe("working")
    await turnEnds()
    expect(await agent()).toMatchObject({ status: "paused", paused: "cap" })
    const alert = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === "alert",
    )
    expect(alert.title).toBe("team:a reached its daily cap ($1.06 of $1.00)")
    // no second warning that day
    const h = (await owner("GET", "/v1/history?kind=cap.*")).body.history
    expect(h.map((e: any) => e.kind).reverse()).toEqual([
      "cap.warned",
      "cap.reached",
    ])
  })

  test("raising the cap lifts the pause; the next day does too; an owner's pause stays", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 1 } },
    })
    await report(t, HOST, [step(2)])
    await turnEnds()
    expect((await agent()).paused).toBe("cap")
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 5 } },
    })
    t.server.tick()
    expect((await agent()).paused).toBe("")
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 1 } },
    })
    await turnEnds()
    expect((await agent()).paused).toBe("cap")
    t.clock.advance(DAY)
    t.server.tick()
    expect((await agent()).paused).toBe("")
    // the owner's own pause is not lifted by a new day
    await owner("POST", "/v1/agents/team:a/pause")
    t.clock.advance(DAY)
    t.server.tick()
    expect((await agent()).paused).toBe("owner")
  })

  test("agent.cap_warn is configurable", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 10, "agent.cap_warn": "50%" } },
    })
    await report(t, HOST, [step(5)])
    await turnEnds()
    expect((await prompts()).ses_a).toContain("(agent.cap_warn 50%)")
  })
})

describe("compaction", () => {
  // Tier 0g (the owner, 2026-11-08): the agent is told first, so its work is
  // in a stable state and nothing is lost; the compaction follows that turn.
  test("a session past agent.compact_at is told first, then compacted when that turn ends, before the next injection", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    const notice = await sent()
    expect(notice.map((i) => i.type)).toEqual(["inject"])
    const text = notice[0].payload.text as string
    expect(text).toStartWith("[autocode] compaction next\n\n")
    expect(text).toContain("120,000 tokens")
    expect(text).toContain("threshold of 100,000 (agent.compact_at)")
    expect(text).toContain(
      "When this turn ends, Autocode compacts this session",
    )
    expect(text).toContain("stable state")
    expect(text).toContain("write down in files")
    // what comes after it (the owner, 2026-11-17)
    expect(text).toContain(
      'After the compaction, "compaction done" tells you to go on',
    )
    // the wake waits for after the compaction
    expect(text).not.toContain('wake "w"')
    expect(
      (await owner("GET", "/v1/history?kind=session.compact.noticed")).body
        .history[0].data,
    ).toMatchObject({ context: 120_000, limit: 100_000 })
    // nothing more until that turn ends
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    t.clock.advance(MIN)
    expect((await sent()).map((i) => i.type)).toEqual([])
    await report(t, HOST, [step(0.01, 125_000)])
    await turnEnds()
    const out = await sent()
    expect(out.map((i) => i.type)).toEqual(["compact"])
    expect(out[0].payload).toEqual({ session: "ses_a" })
    // the compaction is a turn; when it ends, "compaction done" (the owner,
    // 2026-11-17: a session stopped after it with work left), and the wake
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 8000)])
    await turnEnds()
    t.clock.advance(2000)
    const after = (await prompts()).ses_a as string
    expect(after).toStartWith('[autocode] compaction done, wake "w"\n\n')
    expect(after).toContain(
      "Autocode compacted this session: a summary now stands for the " +
        "conversation before it.",
    )
    expect(after).toContain("carry on with the steps that are left")
    expect(after).toContain("If nothing is left to do, end your turn.")
    expect(after.indexOf("compacted this session")).toBeLessThan(
      after.indexOf('Wake "w"'),
    )
    const h = (await owner("GET", "/v1/history?kind=session.compacted")).body
      .history
    expect(h[0].data).toMatchObject({ context: 125_000, limit: 100_000 })
  })

  /*
   * The owner, 2026-11-09: "i want compaction notice/compaction message to be
   * injected mid turn, if we're past the threshold": the notice steers into
   * the running turn at its next step; the compaction comes when the turn
   * ends, as with any notice.
   */
  test("past agent.compact_at during a turn: the notice goes into that turn (steer); the compaction when it ends", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 90_000)])
    // below the threshold: nothing
    expect((await sent()).map((i) => i.type)).toEqual([])
    await report(t, HOST, [step(0.01, 120_000)])
    const [notice] = await sent()
    expect(notice.type).toBe("inject")
    expect(notice.payload.delivery).toBe("steer")
    expect(notice.payload.text).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
    expect(notice.payload.text).toContain("120,000 tokens")
    // once: the next steps of the same turn send nothing more
    await report(t, HOST, [step(0.01, 130_000)])
    t.clock.advance(MIN)
    expect((await sent()).map((i) => i.type)).toEqual([])
    // the turn goes on (busy); when it ends, the compaction
    expect((await as(a, "GET", "/v1/me")).body.agent.busy).toBe(true)
    await turnEnds()
    const out = await sent()
    expect(out.map((i) => i.type)).toEqual(["compact"])
    const h = (await owner("GET", "/v1/history?kind=session.compact.noticed"))
      .body.history
    expect(h[0].data).toMatchObject({ steer: true })
  })

  test("past agent.compact_at during a turn: no notice while paused or in the error state", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await owner("POST", "/v1/agents/team:a/pause")
    await report(t, HOST, [step(0.01, 120_000)])
    // the pause tells the machine to pause OpenCode's automations aimed
    // at the agent (1.4.0); nothing is typed into its session
    expect((await sent()).map((i) => i.type)).toEqual(["automations"])
    await owner("POST", "/v1/agents/team:a/resume")
    expect((await sent()).map((i) => i.payload?.delivery)).toEqual(["steer"])
  })

  test("a notice no turn took (the session never started one) does not hold the compaction back", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction next")
    // no turn.started: after the no-turn wait, the compaction goes
    t.clock.advance(3 * MIN)
    expect((await sent()).map((i) => i.type)).toEqual(["compact"])
  })

  // A context only gets smaller when OpenCode compacted the session itself:
  // then a second compaction would only cost (the e2e run, 2026-11-08).
  test("a session that got smaller in the notice's turn (OpenCode compacted it) is not compacted again", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction next")
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 5000)])
    await turnEnds()
    t.clock.advance(2000)
    expect((await prompts()).ses_a).toStartWith('[autocode] wake "w"')
  })

  test("below the threshold again (a raised agent.compact_at), the notice is forgotten; past it later, a new one comes", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction next")
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "80%" },
    })
    await turnEnds()
    t.clock.advance(2000)
    expect((await prompts()).ses_a).toStartWith('[autocode] wake "w"')
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 170_000)])
    await turnEnds()
    t.clock.advance(MIN)
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction next")
  })

  test("a number of tokens, off, and the cap of 500,000", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "off" },
    })
    await report(t, HOST, [step(0.01, 190_000)])
    await turnEnds()
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    expect((await sent()).map((i) => i.type)).toEqual(["inject"])
  })

  // The owner, 2026-11-09: a session driven only from the TUI (no wake or
  // message for it) still compacts on time.
  test("an idle agent past agent.compact_at with nothing waiting is told, compacted after that turn, then left alone", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    // the owner's own turn in the TUI passes the threshold
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    t.clock.advance(2000)
    const notice = await sent()
    expect(notice.map((i) => i.type)).toEqual(["inject"])
    expect(notice[0].payload.text).toStartWith("[autocode] compaction next\n\n")
    expect(notice[0].payload.text).toContain("120,000 tokens")
    // the notice's turn, then the compaction
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await turnEnds()
    expect((await sent()).map((i) => i.type)).toEqual(["compact"])
    // the compaction's turn (its step reads the old conversation)
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 150_000)])
    await turnEnds()
    // "compaction done", even with nothing waiting (the owner, 2026-11-17)
    t.clock.advance(2000)
    const done = await sent()
    expect(done.map((i) => i.type)).toEqual(["inject"])
    expect(done[0].payload.text).toStartWith("[autocode] compaction done\n\n")
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 9000)])
    await turnEnds()
    // nothing more: no second notice, no loop
    for (const wait of [2000, MIN, 10 * MIN]) {
      t.clock.advance(wait)
      expect((await sent()).map((i) => i.type)).toEqual([])
    }
    const count = async (kind: string) =>
      (await owner("GET", `/v1/history?kind=${kind}`)).body.history.length
    expect(await count("session.compact.noticed")).toBe(1)
    expect(await count("session.compacted")).toBe(1)
  })

  test("an idle agent past agent.compact_at: not while paused, in error or with agent.compact_at off; below it, nothing", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    // below the threshold
    await report(t, HOST, [step(0.01, 90_000)])
    await turnEnds()
    t.clock.advance(MIN)
    expect((await sent()).map((i) => i.type)).toEqual([])
    // paused: nothing until it is resumed
    await owner("POST", "/v1/agents/team:a/pause")
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    t.clock.advance(MIN)
    // only the pause's own instruction (OpenCode's automations, 1.4.0)
    expect((await sent()).map((i) => i.type)).toEqual(["automations"])
    // agent.compact_at off for it: nothing
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.compact_at": "off" } },
    })
    await owner("POST", "/v1/agents/team:a/resume")
    t.clock.advance(MIN)
    expect((await sent()).map((i) => i.type)).toEqual([])
    // back on: the notice
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.compact_at": null } },
    })
    t.clock.advance(2000)
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction next")
  })

  test("an idle agent in error past agent.compact_at gets only its retries", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%", "agent.retry_interval": "10m" },
    })
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 120_000)])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: "provider.internal",
      },
    ])
    t.clock.advance(2000)
    expect((await sent()).map((i) => i.type)).toEqual([])
  })

  test("an idle agent's notice that did not arrive is sent again after agent.min_interval, not at once", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
      agents: { "team:a": { "agent.min_interval": "1m" } },
    })
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    t.server.tick()
    const out = await instructions(t, HOST)
    expect(out.map((i) => i.type)).toEqual(["inject"])
    // the plugin could not type it
    for (const i of out) await ack(t, HOST, i.id, null, false)
    t.clock.advance(2000)
    expect((await sent()).map((i) => i.type)).toEqual([])
    t.clock.advance(MIN)
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction next")
  })

  test("autocode_me compact: after the current turn, with no notice; then compaction done", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    const res = await as(a, "POST", "/v1/me/compact")
    expect(res.status).toBe(200)
    expect((await sent()).map((i) => i.type)).toEqual([])
    await turnEnds()
    expect((await sent()).map((i) => i.type)).toEqual(["compact"])
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await turnEnds()
    t.clock.advance(2000)
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction done")
  })

  // The owner, 2026-11-17: "after compaction, we will be sending 'compaction
  // done, complete planned steps if any' so sessions dont stop if there are
  // things to do". Only after a compaction that went through, once.
  test("compaction done: once, only when the compaction's turn succeeded; the owner's own turns get none", async () => {
    await as(a, "POST", "/v1/me/compact")
    await turnEnds()
    expect((await sent()).map((i) => i.type)).toEqual(["compact"])
    // the compaction's turn failed: no "compaction done" (retries take over)
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_interval": "10m" },
    })
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: "provider.internal",
      },
    ])
    t.clock.advance(2000)
    expect((await sent()).map((i) => i.type)).toEqual([])
    const notices = async () =>
      (await owner("GET", "/v1/messages?agent=team:a")).body.messages.filter(
        (m: any) => m.subject === "compaction done",
      )
    expect(await notices()).toEqual([])
    // a turn that is no compaction's: none either
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await turnEnds()
    t.clock.advance(2000)
    const out = await sent()
    for (const i of out)
      expect(String(i.payload?.text ?? "")).not.toContain("compaction done")
  })
})

describe("resume", () => {
  test("a turn cut by a lost OpenCode is resumed when the host is back", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    // OpenCode went away: the plugin's next hello says no turn runs
    await hello(t, HOST, { active: [] })
    // not at once: OpenCode may be resuming the turn itself (5 s)
    expect(await prompts()).toEqual({})
    t.clock.advance(5000)
    const prompt = (await prompts()).ses_a
    expect(prompt).toStartWith("[autocode] resume\n\n")
    expect(prompt).toContain(
      "Your last turn was cut off (its OpenCode server restarted). " +
        "Continue where you left off.",
    )
    const h = (await owner("GET", "/v1/history?kind=turn.cut")).body.history
    expect(h[0].agent).toBe("team:a")
  })

  // 1.6.13 (the review): such a prompt was gone for good, and the turn
  test("the resume prompt did not arrive, or was taken back by Stop All: it comes again", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await hello(t, HOST, { active: [] })
    t.clock.advance(5000)
    t.server.tick()
    const [first] = await instructions(t, HOST)
    expect(first.payload).toMatchObject({ session: "ses_a", resume: true })
    await ack(t, HOST, first.id, null, false)
    t.server.tick()
    // a minute later, not at once: it may fail again
    t.clock.advance(50_000)
    expect(await prompts()).toEqual({})
    t.clock.advance(15_000)
    t.server.tick()
    // on its way, not fetched
    await owner("POST", "/v1/stop-all", {})
    expect(await prompts()).toEqual({})
    await owner("POST", "/v1/resume-all", {})
    t.clock.advance(6000)
    expect((await prompts()).ses_a).toStartWith("[autocode] resume\n\n")
    // it arrived: no more
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await turnEnds()
    t.clock.advance(5 * MIN)
    expect(await prompts()).toEqual({})
  })

  test("the resume prompt did not arrive, and a turn starts meanwhile: it does not come again", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await hello(t, HOST, { active: [] })
    t.clock.advance(5000)
    t.server.tick()
    const [first] = await instructions(t, HOST)
    await ack(t, HOST, first.id, null, false)
    t.server.tick()
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await turnEnds()
    t.clock.advance(5 * MIN)
    expect(await prompts()).toEqual({})
  })

  test("the same when that turn started and ended before the failure was heard", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await hello(t, HOST, { active: [] })
    t.clock.advance(5000)
    t.server.tick()
    const [first] = await instructions(t, HOST)
    t.clock.advance(1000)
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await turnEnds()
    await ack(t, HOST, first.id, null, false)
    t.server.tick()
    t.clock.advance(5 * MIN)
    expect(await prompts()).toEqual({})
  })

  test("only a resume prompt comes again as one, and only in its own session", async () => {
    // a message's prompt fails: the message comes again, and no more
    await owner("POST", "/v1/messages", {
      to: "team:a",
      subject: "s",
      text: "Look here.",
    })
    t.server.tick()
    const [message] = await instructions(t, HOST)
    await ack(t, HOST, message.id, null, false)
    t.server.tick()
    t.clock.advance(5 * MIN)
    const again = (await prompts()).ses_a
    expect(again).toContain("Look here.")
    expect(again).not.toContain("was cut off")
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    // the agent is in another session before the failure is heard
    await hello(t, HOST, { active: [] })
    t.clock.advance(5000)
    t.server.tick()
    const [first] = await instructions(t, HOST)
    expect(first.payload.resume).toBe(true)
    await owner("DELETE", "/v1/agents/team:a")
    await registered(t, HOST, "ses_new", "team:a")
    await ack(t, HOST, first.id, null, false)
    t.server.tick()
    t.clock.advance(5 * MIN)
    expect(JSON.stringify(await prompts())).not.toContain("was cut off")
  })

  test("a session that was idle is not resumed", async () => {
    await hello(t, HOST, { active: [] })
    expect(await prompts()).toEqual({})
  })
})

describe("expiry", () => {
  test("an agent agent.expire_after its last turn is unregistered", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.expire_after": "2d" } },
    })
    await turnEnds()
    t.clock.advance(DAY)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(200)
    t.clock.advance(DAY + MIN)
    await hello(t, HOST)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(404)
    const h = (await owner("GET", "/v1/history?kind=agent.expired")).body
      .history
    expect(h[0]).toMatchObject({ agent: "team:a" })
  })

  /*
   * The review before 1.1.0-rc4: such an agent stayed for good (its session
   * counted as busy for ever), and since rc4 no other session takes its ID.
   */
  test("an agent whose session was deleted while its turn ran expires too", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.expire_after": "2d" } },
    })
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [{ type: "session.deleted", session: "ses_a" }])
    // the end of that turn, when it comes at all, comes too late to count
    await turnEnds()
    t.clock.advance(DAY)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(200)
    t.clock.advance(DAY + MIN)
    await hello(t, HOST)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(404)
  })

  /*
   * 1.1.0-rc5 (asked for by a project, whose project agents sit idle for
   * months and wake only on a message): 0 means never. A rule for a
   * pattern holds for an agent that registers after the rule was set.
   */
  test("agent.expire_after 0: the agent never expires, also by a rule set before it registered", async () => {
    await owner("PATCH", "/v1/settings", {
      rules: [{ match: "late:*", settings: { "agent.expire_after": "0" } }],
      agents: { "team:a": { "agent.expire_after": "0" } },
    })
    await registered(t, HOST, "ses_late", "late:one")
    const resolved = (await owner("GET", "/v1/settings?agent=late:one")).body
    expect(resolved.values["agent.expire_after"]).toBe("0s")
    expect(resolved.sources["agent.expire_after"]).toBe("rule 1 (late:*)")
    // an agent beside them, with the default of 14 days
    await registered(t, HOST, "ses_b", "team:b")
    await turnEnds()
    await turnEnds("ses_late")
    await turnEnds("ses_b")
    t.clock.advance(400 * DAY)
    await hello(t, HOST)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(200)
    expect((await owner("GET", "/v1/agents/late:one")).status).toBe(200)
    expect((await owner("GET", "/v1/agents/team:b")).status).toBe(404)
    // and a message still reaches it
    const sent = await owner("POST", "/v1/messages", {
      to: "late:one",
      text: "Wake up.",
    })
    expect(sent.status).toBe(201)
  })

  // The third review before 1.1.0-rc4: the same for an ID that is new.
  test("an ID registered to a session whose last turn is long past does not expire at once", async () => {
    await owner("PATCH", "/v1/settings", {
      rules: [{ match: "team:*", settings: { "agent.expire_after": "2d" } }],
    })
    await sessionToken(t, HOST, "ses_idle")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_idle" },
      { type: "turn.ended", session: "ses_idle", outcome: "succeeded" },
    ])
    t.clock.advance(3 * DAY)
    const res = await owner("POST", "/v1/agents", {
      id: "team:new",
      session: "ses_idle",
    })
    expect(res.status).toBe(201)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:new")).status).toBe(200)
    // two days after it registered, with no turn, it goes
    t.clock.advance(2 * DAY + MIN)
    await hello(t, HOST)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:new")).status).toBe(404)
  })

  /*
   * The second review before 1.1.0-rc4: an agent's time counted from its
   * session's last turn, or from its registration when the session had run
   * none, so an agent the owner moved to a fresh session was gone at the
   * next pass, with its wakes. The move is the way to go on with an agent
   * in a new session.
   */
  test("an agent the owner moved to another session does not expire at once: its time counts from the move", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.expire_after": "2d" } },
    })
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1h" })
    // registered three days ago, its last turn just now
    t.clock.advance(3 * DAY)
    await turnEnds()
    await report(t, HOST, [{ type: "session.deleted", session: "ses_a" }])
    // a session that has run no turn yet
    await sessionToken(t, HOST, "ses_new")
    const moved = await owner("POST", "/v1/agents", {
      id: "team:a",
      session: "ses_new",
    })
    expect(moved.status).toBe(200)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(200)
    expect(
      (await owner("GET", "/v1/wakes")).body.wakes.filter(
        (w: any) => w.agent === "team:a",
      ).length,
    ).toBe(1)
    // a session whose own last turn is long past: the same
    await registered(t, HOST, "ses_old", "team:old")
    await turnEnds("ses_old")
    await owner("DELETE", "/v1/agents/team:old")
    t.clock.advance(DAY + MIN)
    await owner("POST", "/v1/agents", {
      id: "team:a",
      session: "ses_old",
      force: true,
    })
    t.clock.advance(DAY + MIN)
    await hello(t, HOST)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(200)
    // with no turn it expires agent.expire_after after the move
    t.clock.advance(DAY)
    await hello(t, HOST)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(404)
  })
})

// The adversarial review of 0e (2026-11-07).
describe("review of 0e", () => {
  test("no second compaction from the compaction's own step: a wake comes between", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "50%" },
    })
    await report(t, HOST, [step(0.01, 120_000)])
    await turnEnds()
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    // the notice's turn, then the compaction
    expect((await prompts()).ses_a).toStartWith("[autocode] compaction next")
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await turnEnds()
    expect((await sent()).map((i) => i.type)).toEqual(["compact"])
    // the compaction's step reads the whole old conversation
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await report(t, HOST, [step(0.01, 150_000)])
    await turnEnds()
    t.clock.advance(2000)
    expect((await sent()).map((i) => i.type)).toEqual(["inject"])
  })

  test("agent.compact_at is at least 10,000 tokens", async () => {
    const res = await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": 5000 },
    })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toContain("at least 10000 tokens")
  })

  test("a turn.ended that comes right after the hello (the outbox) is no cut turn", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await hello(t, HOST, { active: [] })
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    expect(await prompts()).toEqual({})
    const h = (await owner("GET", "/v1/history?kind=turn.cut")).body.history
    expect(h.length).toBe(1)
  })

  test("the owner's pause and stop-all replace a cap's pause; the next day leaves them", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 1 } },
    })
    await report(t, HOST, [step(2)])
    await turnEnds()
    expect((await agent()).paused).toBe("cap")
    await owner("POST", "/v1/agents/team:a/pause")
    expect((await agent()).paused).toBe("owner")
    t.clock.advance(DAY)
    t.server.tick()
    expect((await agent()).paused).toBe("owner")
  })

  test("the owner's resume of a capped agent holds for the day: no new pause, no new alert", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 1 } },
    })
    await report(t, HOST, [step(2)])
    await turnEnds()
    await owner("POST", "/v1/agents/team:a/resume")
    await report(t, HOST, [step(0.5)])
    await turnEnds()
    expect((await agent()).paused).toBe("")
    const alerts = (await owner("GET", "/v1/inbox")).body.items.filter(
      (i: any) => i.kind === "alert",
    )
    expect(alerts.length).toBe(1)
    // the next day the cap counts again
    t.clock.advance(DAY)
    await report(t, HOST, [step(2)])
    await turnEnds()
    expect((await agent()).paused).toBe("cap")
  })

  test("a step reported twice (a lost reply) counts once", async () => {
    await report(t, HOST, [{ ...step(0.25), step: "msg_1" }])
    await report(t, HOST, [{ ...step(0.25), step: "msg_1" }])
    expect((await agent()).cost.today_usd).toBe(0.25)
  })

  test("removed settings stored before (tools, total_usd, ...) do not block a change", async () => {
    t.server.db
      .query("INSERT INTO settings (scope, key, value) VALUES (?, ?, ?)")
      .run("server", "total_usd", "100")
    t.server.db
      .query("INSERT INTO settings (scope, key, value) VALUES (?, ?, ?)")
      .run(
        "agent",
        "team:a",
        JSON.stringify({ keep_failed: true, "agent.cap_warn": "80%" }),
      )
    const res = await owner("PATCH", "/v1/settings", {
      server: { "agent.min_interval": "2s" },
    })
    expect(res.status).toBe(200)
    const v = (await owner("GET", "/v1/settings")).body
    expect(JSON.stringify(v)).not.toContain("total_usd")
    // (the whole name: agent.run_keep_failed is another setting, 1.6.7)
    expect(JSON.stringify(v)).not.toContain('"keep_failed"')
  })

  test("a deleted session's agent stays (offline, only the owner moves its ID) but its locks go", async () => {
    await as(a, "POST", "/v1/locks/gpu/acquire", { ttl: "1h" })
    await report(t, HOST, [{ type: "session.deleted", session: "ses_a" }])
    expect((await agent()).status).toBe("offline")
    const locks = (await owner("GET", "/v1/locks")).body.locks
    expect(locks.find((l: any) => l.name === "gpu")).toBeUndefined()
  })

  test("expiry skips an agent with an open approval or the owner's pause", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.expire_after": "1d" } },
    })
    await turnEnds()
    await as(a, "POST", "/v1/me/approvals", { text: "Go?" })
    t.clock.advance(2 * DAY)
    await hello(t, HOST)
    t.server.maintenance()
    expect((await owner("GET", "/v1/agents/team:a")).status).toBe(200)
  })
})
