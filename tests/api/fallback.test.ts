/*
 * The model fallback (1.5.0; the owner, 2026-12-12, during an outage of a
 * provider that most of his agents ran on: "i want to implement the ability
 * to auto switch the model and/or provider after X retries (or when itc
 * certail model or provider are down)"; "instead of per-agent fallback
 * models list i want per-model (eg which model gets superseeded with each
 * one, and +1/+2/-1/-2 on effort"). A table for the server says which model
 * takes a model's place. An agent whose turns fail on its model
 * agent.fallback_after times in a row (the provider's own failures) is
 * moved to the substitute by the plugin of its machine and retried at
 * once; the model is marked down, so that the others on it move at their
 * first failure; an agent goes back to its home model between turns, when
 * the model is up again or agent.fallback_return has passed. Here the
 * server's part, with the plugin played over its channel.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  settingsRead,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
const HOST = "m:1"
const MIN = 60_000
const INTERNAL = "provider.internal"
const HOME = "gw/opus"
const SUB = "direct/opus"

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const agent = async (id = "team:a") =>
  (await owner("GET", `/v1/agents/${id}`)).body.agent
const kinds = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history
    .map((h: any) => [h.agent ?? null, h.data])
    .reverse()
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items
    .filter((i: any) => i.kind === "alert")
    .map((i: any) => i.title)
const table = async () => (await owner("GET", "/v1/fallbacks")).body.fallbacks
const row = async (model = HOME) =>
  (await table()).find((r: any) => r.model === model)
const set = (body: unknown) => owner("POST", "/v1/fallbacks", body)

// What the machine is sent on a tick; nothing is acked here.
async function sent(): Promise<any[]> {
  t.server.tick()
  return instructions(t, HOST)
}
const types = (list: any[]) => list.map((i) => i.type)
// The questions about a model among what a tick sends (a pause sends the
// machine its own instruction, which is not this file's subject).
const asks = async () => types(await sent()).filter((x) => x === "model")

const SESSION: Record<string, string> = { "team:a": "ses_a", "team:b": "ses_b" }
const step = (id: string, more: Record<string, unknown> = {}) => ({
  type: "cost",
  session: SESSION[id],
  usd: 0.01,
  context: 1000,
  limit: 200_000,
  model: HOME,
  effort: "high",
  step: `st_${Math.random()}`,
  ...more,
})
const fails = (id = "team:a", error: string | undefined = INTERNAL) =>
  report(t, HOST, [
    { type: "turn.started", session: SESSION[id] },
    {
      type: "turn.ended",
      session: SESSION[id],
      outcome: "failed",
      ...(error ? { error } : {}),
    },
  ])
const succeeds = (id = "team:a", more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    { type: "turn.started", session: SESSION[id] },
    step(id, more),
    { type: "turn.ended", session: SESSION[id], outcome: "succeeded" },
  ])
// An agent of the machine, whose session ran a step on a model.
async function joins(id: string, more: Record<string, unknown> = {}) {
  await registered(t, HOST, SESSION[id]!, id)
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await succeeds(id, more)
}
// A retry prompt, an interval after the failure: sent and taken.
async function retried(): Promise<string> {
  t.clock.advance(MIN)
  const out = await sent()
  expect(types(out)).toEqual(["inject"])
  await ack(t, HOST, out[0].id, { ok: true })
  return out[0].payload.text
}
// The agent's turns fail until the plugin is asked for the substitute.
async function failsToSwitch(id = "team:a"): Promise<any> {
  await fails(id)
  expect(types(await sent())).toEqual([])
  await retried()
  await fails(id)
  await retried()
  await fails(id)
  const out = await sent()
  expect(types(out)).toEqual(["model"])
  return out[0]
}
// ... and the plugin set it: the retry on the substitute works.
async function away(id = "team:a", effort: string | null = "xhigh") {
  const ask = await failsToSwitch(id)
  await ack(t, HOST, ask.id, { changed: true, model: SUB, effort })
  const retry = await sent()
  expect(types(retry)).toEqual(["inject"])
  await ack(t, HOST, retry[0].id, { ok: true })
  await succeeds(id, { model: SUB, effort })
  return retry[0].payload.text as string
}

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s", "agent.retry_interval": "1m" },
  })
  await hello(t, HOST, { plugin: { version: "1.5.0-build150" } })
  await joins("team:a")
  expect((await set({ model: HOME, substitute: SUB, shift: 1 })).status).toBe(
    200,
  )
})
afterEach(() => t.stop())

describe("the table", () => {
  test("a row says which model takes a model's place, with a shift of the effort; the owner sets, reads and removes rows", async () => {
    expect(await table()).toEqual([
      {
        model: HOME,
        substitute: SUB,
        shift: 1,
        effort: null,
        down: null,
        agents: 1,
        away: 0,
      },
    ])
    // set again: the row is replaced; an effort for agents without one
    const res = await set({
      model: HOME,
      substitute: "other/big",
      shift: -2,
      effort: "low",
    })
    expect(res.status).toBe(200)
    expect(res.body.fallbacks).toEqual(await table())
    expect(await row()).toMatchObject({
      substitute: "other/big",
      shift: -2,
      effort: "low",
    })
    await set({ model: "a/one", substitute: "b/two" })
    expect((await table()).map((r: any) => r.model)).toEqual(["a/one", HOME])
    expect(await row("a/one")).toMatchObject({ shift: 0, effort: null })
    expect((await set({ model: "a/one", remove: true })).status).toBe(200)
    expect((await table()).map((r: any) => r.model)).toEqual([HOME])
    expect((await kinds("fallback.changed")).map((k: any) => k[1])).toEqual([
      { model: HOME, substitute: SUB, shift: 1, effort: null },
      { model: HOME, substitute: "other/big", shift: -2, effort: "low" },
      { model: "a/one", substitute: "b/two", shift: 0, effort: null },
      { model: "a/one", removed: true },
    ])
    // the plugins' token reads the table, and changes nothing
    expect((await call(t.url, t.consumer, "GET", "/v1/fallbacks")).status).toBe(
      200,
    )
    expect(
      (
        await call(t.url, t.consumer, "POST", "/v1/fallbacks", {
          model: "x/y",
          substitute: "x/z",
        })
      ).status,
    ).toBe(403)
  })

  test("what is no row is refused: a model that is not provider/model, its own substitute, a loop, a shift past two steps, an effort that is no name", async () => {
    const refused = async (body: unknown) => {
      const res = await set(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      return res.body.error.message as string
    }
    expect(await refused({ model: "opus", substitute: SUB })).toContain(
      "provider/model",
    )
    expect(await refused({ model: HOME, substitute: "opus" })).toContain(
      "provider/model",
    )
    expect(await refused({ model: HOME, substitute: HOME })).toContain(
      "its own substitute",
    )
    for (const shift of [3, -3, 1.5, "1"])
      expect(await refused({ model: HOME, substitute: SUB, shift })).toContain(
        "-2, -1, 0, 1 or 2",
      )
    expect(
      await refused({ model: HOME, substitute: SUB, effort: "very high" }),
    ).toContain("effort")
    expect(await refused({ model: HOME, substitute: SUB, more: 1 })).toContain(
      "more",
    )
    expect(await refused({ substitute: SUB })).toContain("provider/model")
    // a chain is a table; a loop is not
    expect((await set({ model: SUB, substitute: "c/three" })).status).toBe(200)
    expect(await refused({ model: "c/three", substitute: HOME })).toBe(
      "c/three would come back to itself: c/three, gw/opus, direct/opus, " +
        "c/three",
    )
    // nothing to remove, nothing to mark
    for (const body of [
      { model: "no/row", remove: true },
      { model: "no/row", down: true },
    ]) {
      const res = await set(body)
      expect(res.status).toBe(404)
      expect(res.body.error.message).toBe("no/row has no row")
    }
    expect((await table()).length).toBe(2)
  })
})

describe("an agent whose model keeps failing", () => {
  test("after agent.fallback_after failed turns in a row the plugin sets the substitute with the effort moved along the ladder; the turn is retried at once; the agent remembers its home; the model is down; one alert", async () => {
    await fails()
    expect((await agent()).error).toMatchObject({ type: INTERNAL, retries: 0 })
    // the first failures are retried as ever
    expect(types(await sent())).toEqual([])
    expect(await retried()).toContain("retry 1")
    await fails()
    expect(await retried()).toContain("retry 2")
    // the third failure in a row: in place of a retry prompt, at once
    await fails()
    const first = await sent()
    expect(types(first)).toEqual(["model"])
    expect(first[0].payload).toEqual({
      session: "ses_a",
      model: SUB,
      // high, one step up the ladder
      effort: "xhigh",
      nearest: true,
      fallback: true,
    })
    // nothing more until the plugin answers, and nothing is changed yet
    expect(types(await sent())).toEqual([])
    expect(await agent()).toMatchObject({ model: HOME, effort: "high" })
    expect((await agent()).home_model).toBeUndefined()
    expect((await row()).down).toBeNull()
    // it set the nearest effort the substitute offers
    await ack(t, HOST, first[0].id, {
      changed: true,
      model: SUB,
      effort: "max",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    const text = retry[0].payload.text as string
    expect(text).toContain("retry 3")
    expect(text).toContain("your model changed")
    expect(text).toContain(
      `Autocode changed your model from ${HOME} to ${SUB} (effort max): ` +
        `your turns failed 3 times in a row on ${HOME} (${INTERNAL}). You ` +
        `go back to ${HOME} once it is up again. Continue where you left ` +
        "off, on the new model.",
    )
    const now = await agent()
    expect(now).toMatchObject({
      model: SUB,
      effort: "max",
      home_model: HOME,
      home_effort: "high",
    })
    expect(Date.parse(now.away_since)).toBe(t.clock.now())
    expect(await kinds("agent.model")).toEqual([
      [
        "team:a",
        {
          model: SUB,
          effort: "max",
          was_model: HOME,
          was_effort: "high",
          by: "fallback",
          home: HOME,
          error: INTERNAL,
        },
      ],
    ])
    expect(await row()).toMatchObject({
      down: { since: new Date(t.clock.now()).toISOString(), by: "autocode" },
      agents: 0,
      away: 1,
    })
    expect(await kinds("model.down")).toEqual([
      [
        "team:a",
        { model: HOME, substitute: SUB, by: "autocode", error: INTERNAL },
      ],
    ])
    expect(await alerts()).toEqual([
      `Model ${HOME} is down (${INTERNAL}): its agents go on with ${SUB}`,
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    expect(item.body).toBe(
      `The turns of team:a failed 3 times in a row on ${HOME}. Each agent ` +
        "on it moves when a turn of its own fails, and goes back between " +
        "turns once the model is up again: an agent tries its own model " +
        "after agent.fallback_return (0: never by itself), and a turn " +
        "that works on it marks it up. This alert closes then. To end it " +
        "by hand: Mark Up in Model Fallback on the Settings tab, or " +
        `\`autocode fallback up ${HOME}\`.`,
    )
    // the retry's turn works on the substitute: the agent is well, and
    // away; its home is still down
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: SUB, effort: "max" })
    const well = await agent()
    expect(well.status).toBe("idle")
    expect(well.error).toBeUndefined()
    expect(well).toMatchObject({ model: SUB, home_model: HOME })
    expect((await row()).down).not.toBeNull()
    expect((await alerts()).length).toBe(1)
  })

  test("another agent on a model that is down moves at its first failure; no second alert", async () => {
    await joins("team:b")
    await away("team:a")
    await fails("team:b")
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    expect(ask[0].payload).toMatchObject({ session: "ses_b", model: SUB })
    await ack(t, HOST, ask[0].id, { changed: true, model: SUB, effort: "max" })
    const retry = await sent()
    expect(retry[0].payload.text).toContain(
      `Autocode changed your model from ${HOME} to ${SUB} (effort max): ` +
        `${HOME} is down (${INTERNAL}). You go back`,
    )
    expect(await row()).toMatchObject({ agents: 0, away: 2 })
    expect((await alerts()).length).toBe(1)
    expect((await kinds("model.down")).length).toBe(1)
  })

  test("the effort: a shift stops at the ladder's ends; an effort that is no level is taken as it is; an agent without one gets the row's", async () => {
    const asked = async (effort: string | null, rowSet: object) => {
      await set({ model: HOME, substitute: SUB, ...rowSet })
      // a step says "" for a session without an effort
      await succeeds("team:a", { effort: effort ?? "" })
      const ask = await failsToSwitch()
      await ack(t, HOST, ask.id, { changed: false, why: "not here" })
      // the answer is taken at the next tick: the usual retries go on
      expect(types(await sent())).toEqual([])
      await succeeds("team:a", { effort: effort ?? "" })
      return ask.payload.effort
    }
    expect(await asked("high", { shift: 2 })).toBe("max")
    expect(await asked("max", { shift: 2 })).toBe("max")
    expect(await asked("low", { shift: -2 })).toBe("none")
    expect(await asked("medium", { shift: 0 })).toBe("medium")
    expect(await asked("turbo", { shift: 1 })).toBe("turbo")
    // no effort: the shift does not apply; the row's effort, or none
    expect(await asked(null, { shift: 2 })).toBeNull()
    expect(await asked(null, { shift: 2, effort: "low" })).toBe("low")
    // OpenCode's word for a model set without an effort is none too
    expect(await asked("default", { shift: 2, effort: "low" })).toBe("low")
  })

  test("what does not count: an error that is not the provider failing, a turn that failed without a type, a model without a row, agent.fallback off; a turn that works starts the count again", async () => {
    const never = async () => {
      for (let i = 0; i < 4; i++) {
        t.clock.advance(MIN)
        const out = await sent()
        expect(types(out).filter((x) => x === "model")).toEqual([])
        for (const o of out) await ack(t, HOST, o.id, { ok: true })
      }
    }
    for (const error of [
      "provider.auth",
      "provider.invalid-request",
      "provider.content-filter",
      undefined,
    ]) {
      for (let i = 0; i < 4; i++) await fails("team:a", error)
      await never()
      await succeeds()
    }
    // works in between: two failures, a success, two failures
    await fails()
    await retried()
    await fails()
    await retried()
    await succeeds()
    await fails()
    await retried()
    await fails()
    expect(types(await sent())).toEqual([])
    await succeeds()
    // off for the agent
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback": "off" } },
    })
    for (let i = 0; i < 4; i++) await fails()
    await never()
    await succeeds()
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback": null } },
    })
    // no row for its model
    await set({ model: HOME, remove: true })
    for (let i = 0; i < 4; i++) await fails()
    await never()
    expect(await kinds("model.down")).toEqual([])
    expect((await agent()).home_model).toBeUndefined()
  })

  test("agent.fallback_after sets how many failures it takes", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    await fails()
    expect(types(await sent())).toEqual(["model"])
  })

  test("a refusal (the machine does not have the substitute): History, one alert, the usual retries; not asked again until the agent is well", async () => {
    const ask = await failsToSwitch()
    await ack(t, HOST, ask.id, {
      changed: false,
      why: `OpenCode does not list the model ${SUB} in this folder`,
    })
    // the answer is taken at the next tick; no retry before its interval
    expect(types(await sent())).toEqual([])
    expect(await kinds("fallback.failed")).toEqual([
      [
        "team:a",
        {
          model: HOME,
          substitute: SUB,
          why: `OpenCode does not list the model ${SUB} in this folder`,
        },
      ],
    ])
    expect(await alerts()).toEqual([
      `Agent team:a: could not go on with ${SUB} (its model ${HOME} ` +
        "keeps failing)",
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    expect(item.body).toBe(
      `The plugin of its machine said: OpenCode does not list the model ` +
        `${SUB} in this folder. Its turns are retried on ${HOME} as ever.`,
    )
    expect(await agent()).toMatchObject({ model: HOME, effort: "high" })
    expect((await agent()).home_model).toBeUndefined()
    // the model is not marked down by an agent that did not leave it
    expect((await row()).down).toBeNull()
    // the usual retries, an interval apart; no second question
    expect(types(await sent())).toEqual([])
    expect(await retried()).toContain("retry 3")
    await fails()
    expect(await retried()).toContain("retry 4")
    expect((await alerts()).length).toBe(1)
    // well again, then failing again: asked again
    await succeeds()
    expect((await failsToSwitch()).payload.model).toBe(SUB)
  })

  test("a plugin that failed at it, one that is older than 1.5.0, and an answer that never comes are refusals too", async () => {
    let ask = await failsToSwitch()
    await ack(t, HOST, ask.id, null, false)
    expect(types(await sent())).toEqual([])
    expect((await kinds("fallback.failed"))[0][1].why).toBe("failed")
    await succeeds()
    // the instruction is lost with its machine's record: the usual retries
    ask = await failsToSwitch()
    t.server.db.query("DELETE FROM instructions WHERE id = ?").run(ask.id)
    t.server.tick()
    expect((await kinds("fallback.failed"))[1][1].why).toBe(
      "the plugin of its machine did not answer",
    )
    expect(await retried()).toContain("retry 3")
    await succeeds()
    // an older plugin is not asked: it would refuse an effort the
    // substitute does not offer
    await hello(t, HOST, { plugin: { version: "1.4.4-build136" } })
    await fails()
    await retried()
    await fails()
    await retried()
    await fails()
    expect(types(await sent())).toEqual([])
    expect((await kinds("fallback.failed"))[2][1].why).toBe(
      "the Autocode plugin of its machine is older than 1.5.0: update " +
        "it there (autocode plugin install)",
    )
  })

  test("a chain: an agent whose substitute fails too goes on to that model's substitute, and keeps its first home", async () => {
    await set({ model: SUB, substitute: "c/three", shift: -1 })
    await away("team:a", "xhigh")
    const ask = await failsToSwitch()
    expect(ask.payload).toMatchObject({ model: "c/three", effort: "high" })
    await ack(t, HOST, ask.id, {
      changed: true,
      model: "c/three",
      effort: "high",
    })
    expect(types(await sent())).toEqual(["inject"])
    expect(await agent()).toMatchObject({
      model: "c/three",
      home_model: HOME,
      home_effort: "high",
    })
    expect((await row(SUB)).down).toMatchObject({ by: "autocode" })
    expect(await row(HOME)).toMatchObject({ away: 1 })
    expect((await alerts()).length).toBe(2)
  })
})

describe("the return", () => {
  test("after agent.fallback_return an idle agent is set back to its home, silently; a turn that works there marks the model up and closes the alert; the next prompt says the model changed", async () => {
    await away()
    t.clock.advance(29 * MIN)
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toEqual({
      session: "ses_a",
      model: HOME,
      effort: "high",
      nearest: true,
      fallback: true,
    })
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    // no prompt, no turn
    expect(types(await sent())).toEqual([])
    const home = await agent()
    expect(home).toMatchObject({ model: HOME, effort: "high" })
    expect(home.home_model).toBeUndefined()
    expect((await kinds("agent.model")).at(-1)).toEqual([
      "team:a",
      {
        model: HOME,
        effort: "high",
        was_model: SUB,
        was_effort: "xhigh",
        by: "fallback",
        back: true,
      },
    ])
    // still down: its next turn is the test
    expect((await row()).down).not.toBeNull()
    expect((await alerts()).length).toBe(1)
    // a message for it: the prompt says what became of its model
    const token = await call(t.url, t.admin, "POST", "/v1/messages", {
      to: "team:a",
      subject: "go on",
      text: "please",
    })
    expect(token.status).toBeLessThan(300)
    t.clock.advance(MIN)
    const prompt = await sent()
    expect(types(prompt)).toEqual(["inject"])
    expect(prompt[0].payload.text).toContain(
      `Autocode set your model back from ${SUB} to ${HOME} (effort high), ` +
        "your own, while you were not active. It holds from this turn " +
        "on. Nothing else changed, and this asks nothing of you.",
    )
    await ack(t, HOST, prompt[0].id, { ok: true })
    await succeeds()
    expect((await row()).down).toBeNull()
    expect(await kinds("model.up")).toEqual([
      ["team:a", { model: HOME, by: "autocode" }],
    ])
    expect(await alerts()).toEqual([])
  })

  test("it fails at home: back on the substitute at that first failure, and its wait doubles", async () => {
    await away()
    t.clock.advance(30 * MIN)
    const back = await sent()
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    expect(types(await sent())).toEqual([])
    await fails()
    const again = await sent()
    expect(types(again)).toEqual(["model"])
    expect(again[0].payload).toMatchObject({ model: SUB, effort: "xhigh" })
    await ack(t, HOST, again[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    const retry = await sent()
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: SUB, effort: "xhigh" })
    expect((await alerts()).length).toBe(1)
    // an hour now, not half of one
    t.clock.advance(59 * MIN)
    expect(types(await sent())).toEqual([])
    t.clock.advance(MIN)
    expect(types(await sent())).toEqual(["model"])
  })

  test("an agent that works, is paused or is in the error state is not set back; agent.fallback_return 0 never sets it back by itself", async () => {
    await away()
    t.clock.advance(31 * MIN)
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    expect(await asks()).toEqual([])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    await owner("POST", "/v1/agents/team:a/pause")
    expect(await asks()).toEqual([])
    await owner("POST", "/v1/agents/team:a/resume")
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_return": 0 } },
    })
    t.clock.advance(24 * 60 * MIN)
    expect(await asks()).toEqual([])
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_return": null } },
    })
    expect(await asks()).toEqual(["model"])
  })

  test("marked up by hand: the agents away from it go home between turns, at once; marked down by hand: an agent on it moves at its first failure, nobody goes home, and a turn that works does not mark it up", async () => {
    await joins("team:b")
    await away("team:a")
    // up by the owner's hand, long before agent.fallback_return
    expect((await set({ model: HOME, down: false })).status).toBe(200)
    expect((await row()).down).toBeNull()
    expect(await kinds("model.up")).toEqual([
      [null, { model: HOME, by: "owner" }],
    ])
    expect(await alerts()).toEqual([])
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ session: "ses_a", model: HOME })
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    // down by the owner's hand
    expect((await set({ model: HOME, down: true })).status).toBe(200)
    expect((await row()).down).toMatchObject({ by: "owner" })
    expect((await kinds("model.down")).at(-1)).toEqual([
      null,
      { model: HOME, substitute: SUB, by: "owner" },
    ])
    // no alert of Autocode's for the owner's own mark
    expect(await alerts()).toEqual([])
    await fails("team:b")
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    expect(ask[0].payload).toMatchObject({ session: "ses_b", model: SUB })
    await ack(t, HOST, ask[0].id, { changed: true, model: SUB, effort: "max" })
    const retry = await sent()
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:b", { model: SUB, effort: "max" })
    // a turn of team:a works on the model: the owner's mark stays
    await succeeds("team:a")
    expect((await row()).down).toMatchObject({ by: "owner" })
    // and nobody goes home by the clock
    t.clock.advance(24 * 60 * MIN)
    expect(await asks()).toEqual([])
    await set({ model: HOME, down: false })
    expect(await asks()).toEqual(["model"])
  })

  test("the owner's own change of an agent's model is its new home; a row that is removed sends its agents home", async () => {
    await joins("team:b")
    await away("team:a")
    // team:b moves at its first failure: its model is down
    await fails("team:b")
    const moved = await sent()
    expect(types(moved)).toEqual(["model"])
    await ack(t, HOST, moved[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    const again = await sent()
    await ack(t, HOST, again[0].id, { ok: true })
    await succeeds("team:b", { model: SUB, effort: "xhigh" })
    expect(await row()).toMatchObject({ away: 2 })
    // the owner sets team:a's model by hand
    const change = owner("POST", "/v1/agents/team:a/model", {
      model: "x/other",
    })
    await Bun.sleep(100)
    const [ask] = await instructions(t, HOST)
    expect(ask.payload).toEqual({
      session: "ses_a",
      model: "x/other",
      effort: null,
    })
    await ack(t, HOST, ask.id, { changed: true, model: "x/other" })
    expect((await change).status).toBe(200)
    const now = await agent()
    expect(now.model).toBe("x/other")
    expect(now.home_model).toBeUndefined()
    expect(await row()).toMatchObject({ away: 1 })
    // the row goes: team:b's home is no longer down
    await set({ model: HOME, remove: true })
    expect(await alerts()).toEqual([])
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ session: "ses_b", model: HOME })
  })
})
