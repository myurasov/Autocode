/*
 * A session whose effort is no longer offered recovers by itself
 * (1.4.0-alpha1; the owner, 2026-12-05: "i want to impolement an automatic
 * recovery for such failures", after sessions on claude-agent/fable with
 * the effort xhigh began to fail with "Variant unavailable for
 * claude-agent/fable: xhigh"; OpenCode's error type is provider.no-route).
 * Before: such a turn failed before it reached the model, each retry failed
 * the same way, and after agent.retry_attempts the owner was told that the
 * agent's turns still fail. Now the first such failure has the plugin of
 * the agent's machine look at what the model offers and set the nearest
 * effort it still has (or none); the turn is retried at once; History has
 * the change and the owner is told. Here the server's part, with the
 * plugin played over its channel.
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
const HOST = "m:1"
const MIN = 60_000
const NO_ROUTE = "provider.no-route"

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const agent = async (id = "team:a") =>
  (await owner("GET", `/v1/agents/${id}`)).body.agent
const kinds = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history
    .map((h: any) => [h.agent, h.data])
    .reverse()
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items
    .filter((i: any) => i.kind === "alert")
    .map((i: any) => i.title)

// What the machine is sent on a tick, by type; nothing is acked here.
async function sent(): Promise<any[]> {
  t.server.tick()
  return instructions(t, HOST)
}
const types = (list: any[]) => list.map((i) => i.type)

// The agent's session runs on a model with an effort, then a turn fails.
const step = (more: Record<string, unknown> = {}) => ({
  type: "cost",
  session: "ses_a",
  usd: 0.01,
  context: 1000,
  limit: 200_000,
  model: "claude-agent/fable",
  model_name: "Fable 5.2",
  effort: "xhigh",
  step: `st_${Math.random()}`,
  ...more,
})
const fails = (error = NO_ROUTE) =>
  report(t, HOST, [
    { type: "turn.started", session: "ses_a" },
    { type: "turn.ended", session: "ses_a", outcome: "failed", error },
  ])
const succeeds = () =>
  report(t, HOST, [
    { type: "turn.started", session: "ses_a" },
    { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
  ])
// the machine's plugin, of this version and of the one before
const NEW = { plugin: { version: "1.4.0-alpha1-build114" } }
const OLD = { plugin: { version: "1.3.3-build113" } }
const CHANGED = {
  changed: true,
  model: "claude-agent/fable",
  effort: null,
  was_effort: "xhigh",
}
// What the alert says of the effort's way back (1.5.2).
const BACK_WORDS =
  "Autocode sets xhigh again between turns once the model offers it, and " +
  "closes this alert then (agent.effort_return; 0: never by itself; the " +
  "Autocode plugin of the agent's machine must be 1.5.2 or later)."

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "agent.min_interval": "1s",
      "agent.retry_interval": "1m",
      // 12:00 UTC is 05:00 PDT
      "server.timezone": "America/Los_Angeles",
    },
  })
  await hello(t, HOST, NEW)
  await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await report(t, HOST, [
    { type: "turn.started", session: "ses_a" },
    step(),
    { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
  ])
  expect(await agent()).toMatchObject({
    model: "claude-agent/fable",
    effort: "xhigh",
    status: "idle",
  })
})
afterEach(() => t.stop())

describe("an effort that is no longer offered", () => {
  test("the first such failure has the plugin set the nearest effort; the turn is retried at once; History and the owner have the change", async () => {
    await fails()
    expect((await agent()).error).toMatchObject({ type: NO_ROUTE, retries: 0 })
    // at once, in place of a retry prompt: the plugin is asked to look
    const first = await sent()
    expect(types(first)).toEqual(["model"])
    expect(first[0].payload).toEqual({ session: "ses_a", recover: true })
    expect(await kinds("recovery.model")).toEqual([
      ["team:a", { error: NO_ROUTE }],
    ])
    // nothing more until it answers
    expect(types(await sent())).toEqual([])
    await ack(t, HOST, first[0].id, CHANGED)
    // the retry now, not an interval later
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect(retry[0].payload.text).toContain("retry 1")
    expect(await agent()).toMatchObject({
      model: "claude-agent/fable",
      effort: null,
    })
    expect(await kinds("agent.model")).toEqual([
      [
        "team:a",
        {
          model: "claude-agent/fable",
          effort: null,
          was_model: "claude-agent/fable",
          was_effort: "xhigh",
          by: "recovery",
          error: NO_ROUTE,
        },
      ],
    ])
    // 1.5.2 (the owner, 2026-12-13: an alert that read as wrong hours
    // later): in the past tense, with when and on which machine
    expect(await alerts()).toEqual([
      "Agent team:a: its effort xhigh was not offered for " +
        "claude-agent/fable; it now runs with the model's default effort",
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    expect(item.body).toBe(
      "At 2026-10-28 05:00 PDT, OpenCode on m (folder /work) listed " +
        "claude-agent/fable without that effort, and a turn could not " +
        "start (provider.no-route). The model offered none to take its " +
        "place, so Autocode set it to run with its default effort and " +
        "retried the turn. " +
        BACK_WORDS +
        " To give it another model or effort yourself: click its model in " +
        "its row of the Agents tab, or `autocode model team:a MODEL " +
        "--effort EFFORT`.",
    )
    // the retry's turn works: the agent is well; what the owner was told of
    // its model stays in the Inbox
    await ack(t, HOST, retry[0].id)
    await succeeds()
    expect(await agent()).toMatchObject({ status: "idle", effort: null })
    expect((await agent()).error).toBeUndefined()
    expect((await alerts()).length).toBe(1)
  })

  test("a lower effort that the model still has", async () => {
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, { ...CHANGED, effort: "high" })
    await sent()
    expect(await agent()).toMatchObject({ effort: "high" })
    expect((await kinds("agent.model"))[0][1]).toMatchObject({
      effort: "high",
      was_effort: "xhigh",
      by: "recovery",
    })
    expect(await alerts()).toEqual([
      "Agent team:a: its effort xhigh was not offered for " +
        "claude-agent/fable; it now runs with high",
    ])
    expect((await owner("GET", "/v1/inbox")).body.items[0].body).toBe(
      "At 2026-10-28 05:00 PDT, OpenCode on m (folder /work) listed " +
        "claude-agent/fable without that effort, and a turn could not " +
        "start (provider.no-route). Autocode set the nearest one the " +
        "model still offered and retried the turn. " +
        BACK_WORDS +
        " To give it another model or effort yourself: click its model in " +
        "its row of the Agents tab, or `autocode model team:a MODEL " +
        "--effort EFFORT`.",
    )
  })

  test("nothing to change (the effort is offered, the model is gone, the list could not be read): the usual retries, an interval apart", async () => {
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, {
      changed: false,
      gone: true,
      why: "OpenCode no longer lists the model claude-agent/fable",
    })
    // no retry at once, no change, nothing for the owner yet
    expect(types(await sent())).toEqual([])
    expect(await agent()).toMatchObject({ effort: "xhigh" })
    expect(await kinds("agent.model")).toEqual([])
    expect(await kinds("recovery.failed")).toEqual([
      [
        "team:a",
        {
          error: NO_ROUTE,
          why: "OpenCode no longer lists the model claude-agent/fable",
        },
      ],
    ])
    expect(await alerts()).toEqual([])
    t.clock.advance(MIN)
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    // it fails again the same way: no second look in the same failure
    await ack(t, HOST, retry[0].id)
    await fails()
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    expect(types(await sent())).toEqual(["inject"])
    expect((await kinds("recovery.model")).length).toBe(1)
  })

  test("a plugin that cannot do it: the usual retries", async () => {
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, null, false)
    expect(types(await sent())).toEqual([])
    expect((await kinds("recovery.failed"))[0][1]).toMatchObject({
      error: NO_ROUTE,
    })
    t.clock.advance(MIN)
    expect(types(await sent())).toEqual(["inject"])
  })

  test("a look that never reached the plugin (its machine was away) is none: the next such failure is looked at", async () => {
    await fails()
    // sent to the machine, which does not fetch it for ten minutes
    t.server.tick()
    expect((await kinds("recovery.model")).length).toBe(1)
    t.clock.advance(11 * MIN)
    t.server.maintenance()
    t.server.tick()
    expect((await kinds("recovery.failed"))[0][1]).toEqual({
      error: NO_ROUTE,
      why: "lost",
    })
    // the machine is back: the usual retry, an interval later; it fails
    // the same way
    await hello(t, HOST, NEW)
    t.clock.advance(MIN)
    const late = (await sent()).filter((i) => i.type === "inject")
    expect(late.length).toBe(1)
    await ack(t, HOST, late[0].id)
    await fails()
    const again = await sent()
    expect(types(again)).toEqual(["model"])
    expect((await kinds("recovery.model")).length).toBe(2)
  })

  test("a machine whose plugin is older than 1.4.0 is not asked: the usual retries; once its plugin is the new one, the next failure is looked at", async () => {
    await hello(t, HOST, OLD)
    await fails()
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect(await kinds("recovery.model")).toEqual([])
    // OpenCode starts again with the new plugin; the retry fails as before
    await hello(t, HOST, NEW)
    await ack(t, HOST, retry[0].id)
    await fails()
    expect(types(await sent())).toEqual(["model"])
  })

  /*
   * What the review before 1.4.0-alpha1 found.
   */
  test("the retries had run out already (agent.retry_attempts): a look that changes nothing ends them, and the owner is told", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_attempts": 1 },
    })
    await fails("provider.internal")
    t.clock.advance(MIN)
    const [retry] = await sent()
    expect(retry.type).toBe("inject")
    await ack(t, HOST, retry.id)
    // the one retry fails, this time because the effort is gone
    await fails()
    const [ask] = await sent()
    expect(ask.type).toBe("model")
    await ack(t, HOST, ask.id, { changed: false, why: "nothing to do" })
    t.server.tick()
    // before: nothing more happened, and nobody was told
    expect((await kinds("retry.exhausted")).map((k: any) => k[1])).toEqual([
      { error: NO_ROUTE, retries: 1 },
    ])
    expect(await alerts()).toEqual([
      "Agent team:a: its turns still fail after 1 retries (provider.no-route)",
    ])
    t.clock.advance(5 * MIN)
    expect(types(await sent())).toEqual([])
  })

  test("the owner's Retry starts it over: the next such failure is looked at again", async () => {
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, { changed: false, why: "the list was empty" })
    t.server.tick()
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
    const [retry] = await sent()
    expect(retry.type).toBe("inject")
    await ack(t, HOST, retry.id)
    await fails()
    expect(types(await sent())).toEqual(["model"])
    expect((await kinds("recovery.model")).length).toBe(2)
  })

  test("an agent moved to another session starts anew there: its first such failure is looked at", async () => {
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, { changed: false, why: "nothing to do" })
    t.server.tick()
    // the owner moves the ID to another session, which fails the same way
    await sessionToken(t, HOST, "ses_b")
    expect(
      (
        await owner("POST", "/v1/agents", {
          id: "team:a",
          session: "ses_b",
          force: true,
        })
      ).status,
    ).toBeLessThan(300)
    for (const i of await sent()) await ack(t, HOST, i.id, { ok: true })
    await report(t, HOST, [
      { type: "turn.started", session: "ses_b" },
      {
        type: "turn.ended",
        session: "ses_b",
        outcome: "failed",
        error: NO_ROUTE,
      },
    ])
    const look = (await sent()).find((i) => i.type === "model")
    expect(look?.payload).toEqual({ session: "ses_b", recover: true })
  })

  test("an answer that is no model and effort is no change: nothing of it reaches the agent, History or the Inbox", async () => {
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, {
      changed: true,
      model: "m".repeat(201),
      effort: "high",
    })
    t.server.tick()
    expect(await agent()).toMatchObject({
      model: "claude-agent/fable",
      effort: "xhigh",
    })
    expect((await kinds("recovery.failed")).map((k: any) => k[1])).toEqual([
      { error: NO_ROUTE, why: "the plugin's answer was not understood" },
    ])
    expect(await kinds("agent.model")).toEqual([])
    expect(await alerts()).toEqual([])
    // and an effort that is too long
    t.clock.advance(MIN)
    const [retry] = await sent()
    await ack(t, HOST, retry.id)
    await succeeds()
    await fails()
    const [again] = await sent()
    await ack(t, HOST, again.id, { ...CHANGED, effort: "e".repeat(101) })
    t.server.tick()
    expect(await kinds("agent.model")).toEqual([])
  })

  test("once the agent is well again, a later failure of this kind is looked at anew", async () => {
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, CHANGED)
    const [retry] = await sent()
    await ack(t, HOST, retry.id)
    await succeeds()
    await fails()
    expect(types(await sent())).toEqual(["model"])
    expect((await kinds("recovery.model")).length).toBe(2)
  })

  test("a job's runs each recover; the owner has one alert for the job while it is open, not one for each run", async () => {
    expect(
      (
        await owner("PUT", "/v1/jobs/mail", {
          host: HOST,
          model: "claude-agent/fable",
          variant: "xhigh",
          prompt: "Summarize today's mail.",
          trigger: "fire-only",
          to: "owner",
        })
      ).status,
    ).toBe(201)
    // a run through to its first turn, which cannot start; the look, the
    // change, the retry
    // the next instruction of a type; what comes before it is acked
    const next = async (type: string) => {
      for (let round = 0; round < 5; round++)
        for (const i of await sent()) {
          if (i.type === type) return i
          await ack(t, HOST, i.id, { ok: true })
        }
      throw new Error(`no ${type} was sent`)
    }
    const recovers = async (session: string) => {
      const run = (await owner("POST", "/v1/jobs/mail/run")).body.run.id
      await ack(t, HOST, (await next("spawn")).id, { session })
      await ack(t, HOST, (await next("inject")).id)
      await report(t, HOST, [
        { type: "turn.started", session },
        { type: "turn.ended", session, outcome: "failed", error: NO_ROUTE },
      ])
      const look = await next("model")
      expect(look.payload).toEqual({ session, recover: true })
      await ack(t, HOST, look.id, CHANGED)
      const retry = await next("inject")
      expect(retry.payload.text).toContain("retry 1")
      await ack(t, HOST, retry.id)
      // the retry's turn works, and the run ends with its result
      const token = await sessionToken(t, HOST, session)
      await report(t, HOST, [{ type: "turn.started", session }])
      expect(
        (await call(t.url, token, "POST", "/v1/me/finish", { result: "ok" }))
          .status,
      ).toBe(200)
      await report(t, HOST, [
        { type: "turn.ended", session, outcome: "succeeded" },
      ])
      return run as string
    }
    // the job's alerts (each run's result comes to the owner too); they
    // outlive the run, whose own alerts close when it ends
    const told = async () =>
      (await owner("GET", "/v1/inbox")).body.items.filter((i: any) =>
        i.title.startsWith("Job mail: "),
      )
    const first = await recovers("ses_run1")
    expect((await told()).map((i: any) => i.title)).toEqual([
      "Job mail: its effort xhigh was not offered for " +
        `claude-agent/fable; its run ${first} goes on with the model's ` +
        "default effort",
    ])
    const [item] = await told()
    expect(item.body).toStartWith(
      "At 2026-10-28 05:00 PDT, OpenCode on m (folder /work) listed " +
        "claude-agent/fable without that effort, and a turn could not " +
        "start (provider.no-route). ",
    )
    expect(item.body).toEndWith(
      "Each run of the job recovers the same way until the job's own " +
        "effort (its variant) is one the model offers.",
    )
    // a run's effort is not set back: each run starts with the job's own
    expect(item.body).not.toContain("again between turns")
    expect(
      t.server.db
        .query("SELECT COUNT(*) AS n FROM agents WHERE lost_effort IS NOT NULL")
        .get(),
    ).toEqual({ n: 0 })
    // the next run, a minute later: it recovers too, and no second alert
    t.clock.advance(MIN)
    const second = await recovers("ses_run2")
    expect(second).not.toBe(first)
    expect((await told()).length).toBe(1)
    expect((await kinds("recovery.model")).map((k: any) => k[0])).toEqual([
      first,
      second,
    ])
    // an alert in the words of 1.4.0 to 1.5.1, open at the upgrade: no
    // second one beside it (the review before 1.5.2)
    t.server.db
      .query(
        "UPDATE inbox SET title = replace(title, 'was not offered for', " +
          "'is no longer offered for') WHERE title LIKE 'Job mail: %'",
      )
      .run()
    t.clock.advance(MIN)
    await recovers("ses_run3")
    expect((await told()).length).toBe(1)
  })

  test("another kind of failure is retried as before: no look at the model", async () => {
    await fails("provider.rate-limit")
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    expect(types(await sent())).toEqual(["inject"])
    expect(await kinds("recovery.model")).toEqual([])
  })
})

/*
 * The effort's way back (1.5.2). The owner, 2026-12-13: "i got a message
 * saying Agent ...: its effort max is no longer offered for ...; it now
 * runs with the model's default effort", "but im pretty sure max is still
 * offrered for that endpoint". It was not, for six minutes: a change of a
 * provider's entry in OpenCode's config on one machine left its models
 * listed with no effort, and a second change brought the efforts back.
 * The agents stayed on the default effort, and the alert stayed open. His
 * "yes" to: Autocode remembers the effort the agent had, sets it back
 * between turns once the model offers it again, and closes the alert.
 */
describe("the effort's way back (1.5.2)", () => {
  const FABLE = "claude-agent/fable"
  const BACK = { plugin: { version: "1.5.2-build154" } }
  const TITLE =
    `Agent team:a: its effort xhigh was not offered for ${FABLE}; it now ` +
    "runs with the model's default effort"
  // OpenCode's word for a session's model that was set with no effort
  const NONE = "default"
  const turn = (effort: string, model = FABLE) =>
    report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step({ effort, model }),
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
  // The look set another effort (none: the model's default), and the
  // retry's turn worked.
  async function lost(effort = NONE) {
    await hello(t, HOST, BACK)
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, { ...CHANGED, effort })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id)
    await turn(effort)
    expect(await agent()).toMatchObject({ status: "idle", effort })
  }
  const restores = async () =>
    (await sent()).filter((i) => i.type === "model" && i.payload.restore)
  const OFFERS = "does not offer the effort xhigh; it offers none"
  const NOT_YET = `the model ${FABLE} ${OFFERS}`
  const SET = { changed: true, model: FABLE, effort: "xhigh" }

  test("ten minutes after the loss an idle agent's plugin is asked to set the effort back; set: the agent's effort follows, History has it, and the alert closes", async () => {
    await lost()
    expect(await agent()).toMatchObject({
      lost_effort: "xhigh",
      lost_since: "2026-10-28T12:00:00.000Z",
    })
    expect(await alerts()).toEqual([TITLE])
    t.clock.advance(9 * MIN)
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toEqual({
      session: "ses_a",
      model: FABLE,
      effort: "xhigh",
      from: null,
      restore: true,
    })
    // nothing more until it answers
    expect(types(await sent())).toEqual([])
    await ack(t, HOST, back[0].id, SET)
    // no prompt, no turn
    expect(types(await sent())).toEqual([])
    const now = await agent()
    expect(now).toMatchObject({ status: "idle", model: FABLE, effort: "xhigh" })
    expect(now.lost_effort).toBeUndefined()
    expect(now.lost_since).toBeUndefined()
    expect((await kinds("agent.model")).at(-1)).toEqual([
      "team:a",
      {
        model: FABLE,
        effort: "xhigh",
        was_model: FABLE,
        was_effort: NONE,
        by: "recovery",
        back: true,
      },
    ])
    expect(await alerts()).toEqual([])
    // and it is not asked again
    t.clock.advance(24 * 60 * MIN)
    expect(types(await sent())).toEqual([])
  })

  test("not offered yet: tried again after twice the wait, at most 8 hours apart; History says why; the alert stays", async () => {
    await lost()
    const waits = [10, 20, 40, 80, 160, 320, 480, 480]
    for (const [n, wait] of waits.entries()) {
      t.clock.advance((wait - 1) * MIN)
      expect(await restores(), `try ${n + 1}`).toEqual([])
      t.clock.advance(MIN)
      const [ask] = await restores()
      expect(ask, `try ${n + 1}`).toBeDefined()
      await ack(t, HOST, ask.id, { changed: false, why: NOT_YET })
      // the answer is taken at the next tick
      expect(await restores()).toEqual([])
    }
    expect((await kinds("recovery.failed")).slice(0, 2)).toEqual([
      ["team:a", { back: true, effort: "xhigh", why: NOT_YET }],
      ["team:a", { back: true, effort: "xhigh", why: NOT_YET }],
    ])
    expect(await alerts()).toEqual([TITLE])
    expect(await agent()).toMatchObject({ effort: NONE, lost_effort: "xhigh" })
  })

  test("a plugin that failed at it, a model that is gone from the list, and a question that nobody fetched: tried again later", async () => {
    await lost()
    t.clock.advance(10 * MIN)
    const [first] = await restores()
    await report(t, HOST, [
      { type: "ack", id: first.id, ok: false, error: "OpenCode is busy" },
    ])
    expect(await restores()).toEqual([])
    t.clock.advance(20 * MIN)
    const [second] = await restores()
    await ack(t, HOST, second.id, {
      changed: false,
      gone: true,
      why: `OpenCode does not list the model ${FABLE} in this folder`,
    })
    expect(await restores()).toEqual([])
    expect((await kinds("recovery.failed")).map((k: any) => k[1].why)).toEqual([
      "OpenCode is busy",
      `OpenCode does not list the model ${FABLE} in this folder`,
    ])
    // the machine does not fetch the third one: it is given two minutes,
    // not ten (nothing starts a turn of the agent meanwhile)
    t.clock.advance(40 * MIN)
    t.server.tick()
    t.clock.advance(3 * MIN)
    t.server.maintenance()
    t.server.tick()
    expect((await kinds("recovery.failed")).at(-1)).toEqual([
      "team:a",
      { back: true, effort: "xhigh", why: "lost" },
    ])
    expect((await agent()).lost_effort).toBe("xhigh")
    await hello(t, HOST, BACK)
    // it counts as a try (the review before 1.5.2: one that the plugin
    // fetched and never answered came again every ten minutes)
    t.clock.advance(79 * MIN)
    expect(await restores()).toEqual([])
    t.clock.advance(MIN)
    expect((await restores()).length).toBe(1)
  })

  test("the session runs another model or effort now (picked in OpenCode): what was remembered goes, and the alert closes", async () => {
    await lost()
    t.clock.advance(10 * MIN)
    const [ask] = await restores()
    await ack(t, HOST, ask.id, {
      changed: false,
      other: true,
      why: `the session runs ${FABLE} with the effort high now`,
    })
    expect(await restores()).toEqual([])
    expect((await agent()).lost_effort).toBeUndefined()
    expect(await alerts()).toEqual([])
    t.clock.advance(24 * 60 * MIN)
    expect(await restores()).toEqual([])
  })

  test("nothing starts a turn while the question is out: a prompt that waits comes after the answer", async () => {
    await lost()
    t.clock.advance(10 * MIN)
    const message = await call(t.url, t.admin, "POST", "/v1/messages", {
      to: "team:a",
      subject: "go on",
      text: "please",
    })
    expect(message.status).toBeLessThan(300)
    const out = await sent()
    expect(types(out)).toEqual(["model"])
    expect(types(await sent())).toEqual([])
    await ack(t, HOST, out[0].id, SET)
    expect(types(await sent())).toEqual(["inject"])
  })

  test("an agent that is paused or in the error state is not asked; agent.effort_return 0 never asks; a plugin older than 1.5.2 is not asked", async () => {
    await lost()
    await owner("POST", "/v1/agents/team:a/pause")
    t.clock.advance(30 * MIN)
    expect(await restores()).toEqual([])
    await owner("POST", "/v1/agents/team:a/resume")
    // in the error state: its retries only
    await fails("provider.internal")
    t.clock.advance(MIN)
    // (a pause and a resume tell the machine of its own instructions)
    const out = (await sent()).filter((i) => i.type !== "automations")
    expect(types(out)).toEqual(["inject"])
    await ack(t, HOST, out[0].id)
    await turn(NONE)
    // off for the agent
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.effort_return": "0" } },
    })
    t.clock.advance(24 * 60 * MIN)
    expect(await restores()).toEqual([])
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.effort_return": null } },
    })
    // the machine's plugin is an older one
    await hello(t, HOST, { plugin: { version: "1.5.1-build153" } })
    expect(await restores()).toEqual([])
    await hello(t, HOST, BACK)
    expect((await restores()).length).toBe(1)
  })

  test("agent.effort_return sets the first wait", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.effort_return": "1h" },
    })
    await lost()
    t.clock.advance(59 * MIN)
    expect(await restores()).toEqual([])
    t.clock.advance(MIN)
    expect((await restores()).length).toBe(1)
  })

  test("the owner's own change of the agent's effort ends it: no question, and the alert closes", async () => {
    await lost()
    const open = owner("POST", "/v1/agents/team:a/model", { effort: "high" })
    let ask: any
    for (let i = 0; i < 100 && !ask; i++) {
      ask = (await instructions(t, HOST)).find((x: any) => x.type === "model")
      if (!ask) await Bun.sleep(20)
    }
    expect(ask.payload.restore).toBeUndefined()
    await ack(t, HOST, ask.id, { changed: true, model: FABLE, effort: "high" })
    expect((await open).status).toBe(200)
    const now = await agent()
    expect(now.effort).toBe("high")
    expect(now.lost_effort).toBeUndefined()
    expect(await alerts()).toEqual([])
    t.clock.advance(24 * 60 * MIN)
    expect(await restores()).toEqual([])
  })

  test("a step that says another effort than the look left (picked in OpenCode itself) ends it, and the alert closes", async () => {
    await lost()
    await turn("high")
    expect(await restores()).toEqual([])
    expect((await agent()).lost_effort).toBeUndefined()
    expect(await alerts()).toEqual([])
    t.clock.advance(24 * 60 * MIN)
    expect(await restores()).toEqual([])
  })

  test("a second loss on the same model keeps the first effort: that one is set back", async () => {
    await lost("high")
    // the model loses high too
    await fails()
    const [ask] = await sent()
    await ack(t, HOST, ask.id, { ...CHANGED, effort: NONE, was_effort: "high" })
    const retry = await sent()
    await ack(t, HOST, retry[0].id)
    await turn(NONE)
    expect(await agent()).toMatchObject({
      effort: NONE,
      lost_effort: "xhigh",
      lost_since: "2026-10-28T12:00:00.000Z",
    })
    // the second alert names the effort that is set back, not the one
    // that was lost last (the review before 1.5.2)
    const second = (await owner("GET", "/v1/inbox")).body.items.find((i: any) =>
      i.title.includes("its effort high was not offered"),
    )
    expect(second.body).toContain("Autocode sets xhigh again between turns")
    expect(second.body).not.toContain("sets high again")
    t.clock.advance(10 * MIN)
    const [back] = await restores()
    expect(back.payload).toMatchObject({ effort: "xhigh", from: null })
    await ack(t, HOST, back.id, SET)
    expect(await restores()).toEqual([])
    // both alerts close
    expect(await alerts()).toEqual([])
  })

  test("while the fallback has the agent on a substitute the way back waits; home again, the effort is set back", async () => {
    const SUB = "direct/fable"
    expect(
      (await owner("POST", "/v1/fallbacks", { model: FABLE, substitute: SUB }))
        .status,
    ).toBe(200)
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    await lost()
    // its provider fails: the agent goes on with the substitute
    await fails("provider.internal")
    const [move] = await sent()
    expect(move.payload).toMatchObject({ model: SUB, fallback: true })
    await ack(t, HOST, move.id, { changed: true, model: SUB, effort: NONE })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id)
    await turn(NONE, SUB)
    expect(await agent()).toMatchObject({
      model: SUB,
      home_model: FABLE,
      lost_effort: "xhigh",
    })
    // away: only the fallback's own question, after agent.fallback_return
    t.clock.advance(29 * MIN)
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    const [home] = await sent()
    expect(home.payload).toMatchObject({ model: FABLE, fallback: true })
    expect(home.payload.restore).toBeUndefined()
    await ack(t, HOST, home.id, { changed: true, model: FABLE, effort: NONE })
    // home with the effort the look left: the way back goes on, in the
    // tick that takes the fallback's answer
    const [back] = await restores()
    expect(back.payload).toMatchObject({ model: FABLE, effort: "xhigh" })
    await ack(t, HOST, back.id, SET)
    expect(await restores()).toEqual([])
    expect(await agent()).toMatchObject({ model: FABLE, effort: "xhigh" })
    expect((await agent()).lost_effort).toBeUndefined()
  })

  /*
   * What the review before 1.5.2 found.
   */
  test("an answer that says set, with another effort than the one asked for, is not taken: the alert stays, and it is tried again", async () => {
    await lost()
    t.clock.advance(10 * MIN)
    const [ask] = await restores()
    // OpenCode read back the model's default all the same
    await ack(t, HOST, ask.id, { changed: true, model: FABLE, effort: NONE })
    expect(await restores()).toEqual([])
    expect(await agent()).toMatchObject({ effort: NONE, lost_effort: "xhigh" })
    expect(await alerts()).toEqual([TITLE])
    expect((await kinds("recovery.failed")).at(-1)).toEqual([
      "team:a",
      {
        back: true,
        effort: "xhigh",
        why: "the plugin's answer was not the model and effort asked for",
      },
    ])
    expect((await kinds("agent.model")).filter((k: any) => k[1].back)).toEqual(
      [],
    )
    t.clock.advance(20 * MIN)
    expect((await restores()).length).toBe(1)
  })

  test("the owner's change that the plugin refuses ends nothing: the effort is still remembered, and the alert stays", async () => {
    await lost()
    const open = owner("POST", "/v1/agents/team:a/model", { effort: "low" })
    let ask: any
    for (let i = 0; i < 100 && !ask; i++) {
      ask = (await instructions(t, HOST)).find((x: any) => x.type === "model")
      if (!ask) await Bun.sleep(20)
    }
    await ack(t, HOST, ask.id, {
      changed: false,
      why: `the model ${FABLE} does not offer the effort low; it offers none`,
    })
    expect((await open).status).toBeGreaterThanOrEqual(400)
    expect(await agent()).toMatchObject({ effort: NONE, lost_effort: "xhigh" })
    expect(await alerts()).toEqual([TITLE])
  })

  describe("with the model fallback", () => {
    const SUB = "direct/fable"
    const row = (more: Record<string, unknown> = {}) =>
      owner("POST", "/v1/fallbacks", { model: FABLE, substitute: SUB, ...more })
    // Its provider fails: the agent goes on with the substitute, with
    // that effort there.
    async function away(effort: string) {
      await owner("PATCH", "/v1/settings", {
        server: { "agent.fallback_after": 1 },
      })
      await fails("provider.internal")
      const [move] = await sent()
      expect(move.payload).toMatchObject({ model: SUB, fallback: true })
      await ack(t, HOST, move.id, { changed: true, model: SUB, effort })
      const retry = await sent()
      expect(types(retry)).toEqual(["inject"])
      await ack(t, HOST, retry[0].id)
      await turn(effort, SUB)
      expect(await agent()).toMatchObject({ model: SUB, home_model: FABLE })
    }
    // The substitute loses the session's effort: the look sets its
    // default.
    async function lostThere(was: string) {
      await fails()
      const [ask] = await sent()
      expect(ask.payload).toEqual({ session: "ses_a", recover: true })
      await ack(t, HOST, ask.id, {
        changed: true,
        model: SUB,
        effort: NONE,
        was_effort: was,
      })
      const retry = await sent()
      await ack(t, HOST, retry[0].id)
      await turn(NONE, SUB)
    }

    test("the way home does not go out while the question of an effort is out", async () => {
      expect((await row()).status).toBe(200)
      await hello(t, HOST, BACK)
      await away("xhigh")
      await lostThere("xhigh")
      expect(await agent()).toMatchObject({ model: SUB, lost_effort: "xhigh" })
      // asked for the substitute's effort, and no answer yet
      t.clock.advance(10 * MIN)
      const [ask] = await restores()
      expect(ask.payload).toMatchObject({ model: SUB, effort: "xhigh" })
      // agent.fallback_return has passed: the way home waits for it
      t.clock.advance(20 * MIN)
      expect(types(await sent())).toEqual([])
      await ack(t, HOST, ask.id, { changed: false, why: "not yet" })
      const [home] = await sent()
      expect(home.payload).toMatchObject({ model: FABLE, fallback: true })
    })

    test("a loss on the substitute does not take the place of one remembered for the agent's own model: home again, that one is set back", async () => {
      // an agent without an effort gets high on the substitute
      expect((await row({ effort: "high" })).status).toBe(200)
      await lost()
      await away("high")
      await lostThere("high")
      expect(await agent()).toMatchObject({
        model: SUB,
        effort: NONE,
        lost_effort: "xhigh",
      })
      // away: no question of an effort
      t.clock.advance(29 * MIN)
      expect(types(await sent())).toEqual([])
      t.clock.advance(MIN)
      const [home] = await sent()
      expect(home.payload).toMatchObject({ model: FABLE, fallback: true })
      await ack(t, HOST, home.id, { changed: true, model: FABLE, effort: NONE })
      const [back] = await restores()
      expect(back.payload).toEqual({
        session: "ses_a",
        model: FABLE,
        effort: "xhigh",
        from: null,
        restore: true,
      })
    })

    test("home again with another effort than it left with (the nearest one the model offers now): the way back goes on from that one", async () => {
      expect((await row()).status).toBe(200)
      await lost("high")
      await away("high")
      t.clock.advance(30 * MIN)
      const [home] = await sent()
      expect(home.payload).toMatchObject({ model: FABLE, effort: "high" })
      // the model lost high too meanwhile: the plugin set the nearest
      await ack(t, HOST, home.id, {
        changed: true,
        model: FABLE,
        effort: "medium",
      })
      const [back] = await restores()
      expect(back.payload).toMatchObject({
        model: FABLE,
        effort: "xhigh",
        from: "medium",
      })
      expect((await agent()).lost_effort).toBe("xhigh")
      expect(
        (await alerts()).filter((a: string) => a.includes("effort")),
      ).toEqual([
        `Agent team:a: its effort xhigh was not offered for ${FABLE}; it ` +
          "now runs with high",
      ])
    })
  })

  test("the agent's ID moved to another session: what was remembered goes with the old session's state", async () => {
    await lost()
    await sessionToken(t, HOST, "ses_c")
    const moved = await owner("POST", "/v1/agents", {
      id: "team:a",
      session: "ses_c",
      force: true,
    })
    expect(moved.status).toBe(200)
    expect((await agent()).lost_effort).toBeUndefined()
    t.clock.advance(24 * 60 * MIN)
    expect(await restores()).toEqual([])
  })
})
