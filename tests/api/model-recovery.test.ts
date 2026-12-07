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

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s", "agent.retry_interval": "1m" },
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
    expect(await alerts()).toEqual([
      "Agent team:a: its effort xhigh is no longer offered for " +
        "claude-agent/fable; it now runs with the model's default effort",
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    expect(item.body).toBe(
      "A turn could not start (provider.no-route): OpenCode's list of " +
        "models no longer has that effort for the model. The model " +
        "offers none to take its place, so Autocode set it to run with " +
        "its default effort and retried the turn. To give it another " +
        "model or effort: click its model in its row of the Agents tab, " +
        "or `autocode model team:a MODEL --effort EFFORT`.",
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
      "Agent team:a: its effort xhigh is no longer offered for " +
        "claude-agent/fable; it now runs with high",
    ])
    expect((await owner("GET", "/v1/inbox")).body.items[0].body).toBe(
      "A turn could not start (provider.no-route): OpenCode's list of " +
        "models no longer has that effort for the model. Autocode set " +
        "the nearest one the model still offers and retried the turn. To " +
        "give it another model or effort: click its model in its row of " +
        "the Agents tab, or `autocode model team:a MODEL --effort EFFORT`.",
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
      "Job mail: its effort xhigh is no longer offered for " +
        `claude-agent/fable; its run ${first} goes on with the model's ` +
        "default effort",
    ])
    const [item] = await told()
    expect(item.body).toEndWith(
      "Each run of the job recovers the same way until the job's own " +
        "effort (its variant) is one the model offers.",
    )
    // the next run, a minute later: it recovers too, and no second alert
    t.clock.advance(MIN)
    const second = await recovers("ses_run2")
    expect(second).not.toBe(first)
    expect((await told()).length).toBe(1)
    expect((await kinds("recovery.model")).map((k: any) => k[0])).toEqual([
      first,
      second,
    ])
  })

  test("another kind of failure is retried as before: no look at the model", async () => {
    await fails("provider.rate-limit")
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    expect(types(await sent())).toEqual(["inject"])
    expect(await kinds("recovery.model")).toEqual([])
  })
})
