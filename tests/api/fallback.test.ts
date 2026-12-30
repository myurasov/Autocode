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
// (null: a turn that failed without a type. An undefined would take the
// default, as it did until the review before 1.5.0.)
const fails = (id = "team:a", error: string | null = INTERNAL) =>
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

  test("what is no row is refused: a model that is not provider/model, its own substitute, a shift past two steps, an effort that is no name", async () => {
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
    // a chain is a table (a loop too since 1.6.12: below)
    expect((await set({ model: SUB, substitute: "c/three" })).status).toBe(200)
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
      // 1.6.0: on the machine of the agent that left it
      down: {
        since: new Date(t.clock.now()).toISOString(),
        by: "autocode",
        machines: ["m"],
      },
      agents: 0,
      away: 1,
    })
    expect(await kinds("model.down")).toEqual([
      [
        "team:a",
        {
          model: HOME,
          substitute: SUB,
          by: "autocode",
          machine: "m",
          error: INTERNAL,
        },
      ],
    ])
    expect(await alerts()).toEqual([
      `Model ${HOME} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    expect(item.body).toBe(
      `The turns of team:a failed 3 times in a row on ${HOME}. Each agent ` +
        "on it on m moves when a turn of its own fails, and goes back " +
        "between turns once the model is up again there: an agent tries " +
        "its own model after agent.fallback_return (0: never by itself), " +
        "and a turn that works on it there marks it up. This alert " +
        "closes then. Agents on other machines are not moved: the mark " +
        "is for m alone. To end it by hand: Mark Up in Model Fallback on " +
        `the Settings tab, or \`autocode fallback up ${HOME}\`.`,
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

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "The error's text
   * sent with its type"): the alert of a model that is down says what
   * OpenCode said of the turn that failed last, as a block of its own.
   */
  test("the alert of a model that is down gives the text of the agent's last failed turn", async () => {
    const failsWith = (message: string) =>
      report(t, HOST, [
        { type: "turn.started", session: "ses_a" },
        {
          type: "turn.ended",
          session: "ses_a",
          outcome: "failed",
          error: INTERNAL,
          error_message: message,
        },
      ])
    await failsWith("upstream connect error 1")
    await retried()
    await failsWith("upstream connect error 2")
    await retried()
    await failsWith("503 from the gateway: no healthy upstream")
    const out = await sent()
    expect(types(out)).toEqual(["model"])
    await ack(t, HOST, out[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    // the plugin's answer is taken at the next tick
    expect(types(await sent())).toEqual(["inject"])
    expect(await alerts()).toEqual([
      `Model ${HOME} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    expect(item.body).toBe(
      `The turns of team:a failed 3 times in a row on ${HOME}. OpenCode ` +
        "said:\n\n    503 from the gateway: no healthy upstream\n\n" +
        "Each agent " +
        "on it on m moves when a turn of its own fails, and goes back " +
        "between turns once the model is up again there: an agent tries " +
        "its own model after agent.fallback_return (0: never by itself), " +
        "and a turn that works on it there marks it up. This alert " +
        "closes then. Agents on other machines are not moved: the mark " +
        "is for m alone. To end it by hand: Mark Up in Model Fallback on " +
        `the Settings tab, or \`autocode fallback up ${HOME}\`.`,
    )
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
      "provider.invalid-request",
      "provider.content-filter",
      null,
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

  /*
   * Found by the end-to-end test before 1.5.0, with a real OpenCode: a
   * prompt that waited in the session started a turn right after the one
   * that failed, before the switch went out. That turn failed too, and
   * the agent then stood in the error state with no switch and no retry:
   * the second failure took away the time at which the switch was due.
   */
  test("a turn that fails again before the switch went out: the switch still goes out, and the agent goes on", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    // two turns fail one after the other, with no tick between them
    await fails()
    await fails()
    const out = await sent()
    expect(types(out)).toEqual(["model"])
    expect(out[0].payload).toMatchObject({ model: SUB, fallback: true })
    // and a third, while the plugin has not answered: the retry comes
    // with its answer
    await fails()
    expect(await asks()).toEqual([])
    await ack(t, HOST, out[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect(await agent()).toMatchObject({ model: SUB, home_model: HOME })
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
      ["team:a", { model: HOME, by: "autocode", machine: "m" }],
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
    // (1.6.0: his Mark Up took the machine's mark away)
    expect(await kinds("model.up")).toEqual([
      [null, { model: HOME, by: "owner", machines: ["m"] }],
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

/*
 * What the review before 1.5.0 and the end-to-end test found: each a state
 * the fallback could be left in, or a change it took for its own.
 */
describe("the review before 1.5.0", () => {
  const once = () =>
    owner("PATCH", "/v1/settings", { server: { "agent.fallback_after": 1 } })
  const refuse = (id: string) =>
    ack(t, HOST, id, { changed: false, why: "no such model here" })
  const message = () =>
    call(t.url, t.admin, "POST", "/v1/messages", {
      to: "team:a",
      subject: "go on",
      text: "please",
    })

  test("a failure of another kind after the switch fell due: the stale switch does not go out at the owner's Retry", async () => {
    await once()
    await fails()
    // an invalid request now: another model does not mend that
    await fails("team:a", "provider.invalid-request")
    expect(types(await sent())).toEqual([])
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
    expect(types(await sent())).toEqual(["inject"])
  })

  test("paused while the switch is due, and another turn fails: the switch goes out after the resume", async () => {
    await once()
    await fails()
    await owner("POST", "/v1/agents/team:a/pause")
    expect(await asks()).toEqual([])
    await fails()
    expect(await asks()).toEqual([])
    await owner("POST", "/v1/agents/team:a/resume")
    expect(await asks()).toEqual(["model"])
  })

  test("the return and a prompt that waits: the model is set first, and nothing is typed into the session until the plugin has answered", async () => {
    await away()
    expect((await message()).status).toBeLessThan(300)
    await set({ model: HOME, down: false })
    t.clock.advance(MIN)
    const first = await sent()
    expect(types(first)).toEqual(["model"])
    expect(first[0].payload).toMatchObject({ model: HOME })
    await ack(t, HOST, first[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    // now the prompt, on the home model, and it says so
    const prompt = await sent()
    expect(types(prompt)).toEqual(["inject"])
    expect(prompt[0].payload.text).toContain(
      `Autocode set your model back from ${SUB} to ${HOME}`,
    )
  })

  test("a model picked in OpenCode itself while the agent is away is the owner's choice: the remembered home goes, and the agent is not set back", async () => {
    await away()
    expect(await row()).toMatchObject({ away: 1 })
    await succeeds("team:a", { model: "x/other", effort: "low" })
    expect((await agent()).home_model).toBeUndefined()
    expect(await row()).toMatchObject({ away: 0 })
    await set({ model: HOME, down: false })
    t.clock.advance(31 * MIN)
    expect(await asks()).toEqual([])
    expect(await agent()).toMatchObject({ model: "x/other", effort: "low" })
  })

  test("the count of failed turns starts again when the model becomes another in OpenCode itself", async () => {
    await set({ model: "x/other", substitute: SUB })
    await fails()
    await retried()
    await fails()
    await retried()
    // the owner switched the session to another model there: its first
    // turn on it fails
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step("team:a", { model: "x/other" }),
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: INTERNAL,
      },
    ])
    expect(await asks()).toEqual([])
    expect((await row("x/other")).down).toBeNull()
    expect(await alerts()).toEqual([])
  })

  test("the owner's change of the effort alone keeps the agent's home", async () => {
    await away()
    const change = owner("POST", "/v1/agents/team:a/model", { effort: "low" })
    await Bun.sleep(100)
    const [ask] = await instructions(t, HOST)
    expect(ask.payload).toMatchObject({ session: "ses_a", effort: "low" })
    await ack(t, HOST, ask.id, { changed: true, model: SUB, effort: "low" })
    expect((await change).status).toBe(200)
    expect(await agent()).toMatchObject({
      model: SUB,
      effort: "low",
      home_model: HOME,
      home_effort: "high",
    })
    expect(await row()).toMatchObject({ away: 1 })
  })

  test("a turn that works before the plugin has answered: the agent is moved, but the model that just worked is not marked down, and the agent goes home at once", async () => {
    const ask = await failsToSwitch()
    await succeeds()
    await ack(t, HOST, ask.id, { changed: true, model: SUB, effort: "xhigh" })
    const back = await sent()
    expect((await row()).down).toBeNull()
    expect(await alerts()).toEqual([])
    expect(await kinds("model.down")).toEqual([])
    // the way home, in the same tick: its home is not down
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ model: HOME, effort: "high" })
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    expect(types(await sent())).toEqual([])
    expect(await agent()).toMatchObject({ model: HOME, effort: "high" })
    expect((await agent()).home_model).toBeUndefined()
  })

  test("a turn fails while the return is out: the answer is still the return's, and the failed turn is retried at home", async () => {
    // the substitute has a row of its own, and is down by hand
    await set({ model: SUB, substitute: "third/opus" })
    await away()
    await set({ model: SUB, down: true })
    t.clock.advance(30 * MIN)
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ model: HOME })
    await fails()
    // no second question while the first is out
    expect(await asks()).toEqual([])
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect(retry[0].payload.text).toContain("retry 1")
    const home = await agent()
    expect(home).toMatchObject({ model: HOME, effort: "high" })
    expect(home.home_model).toBeUndefined()
    expect((await kinds("agent.model")).at(-1)?.[1]).toMatchObject({
      model: HOME,
      back: true,
    })
  })

  test("a refusal's alert closes when the agent is well again: a second outage has one open alert, not two", async () => {
    await refuse((await failsToSwitch()).id)
    await sent()
    expect((await alerts()).length).toBe(1)
    await succeeds()
    expect(await alerts()).toEqual([])
    await refuse((await failsToSwitch()).id)
    await sent()
    expect((await alerts()).length).toBe(1)
  })

  test("set back silently, then the owner sets another model before the agent's next turn: the notice names the owner", async () => {
    await away()
    await set({ model: HOME, down: false })
    const back = await sent()
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    expect(types(await sent())).toEqual([])
    // a day later: the agent is not active, so it is told with its next
    // turn, not woken
    t.clock.advance(24 * 60 * MIN)
    const change = owner("POST", "/v1/agents/team:a/model", {
      model: "x/other",
    })
    await Bun.sleep(100)
    const [ask] = await instructions(t, HOST)
    await ack(t, HOST, ask.id, { changed: true, model: "x/other" })
    expect((await change).status).toBe(200)
    expect(types(await sent())).toEqual([])
    expect((await message()).status).toBeLessThan(300)
    t.clock.advance(MIN)
    const prompt = await sent()
    expect(types(prompt)).toEqual(["inject"])
    expect(prompt[0].payload.text).toContain(
      `The owner changed your model from ${SUB} to x/other`,
    )
    expect(prompt[0].payload.text).not.toContain("Autocode set your model")
  })

  test("in the error state on the substitute: it stays while its own model is down; once that is up it goes home, and its failed turn is retried there at once", async () => {
    await away()
    // the substitute fails too, and has no substitute of its own
    await fails()
    t.clock.advance(31 * MIN)
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id, { ok: true })
    await fails()
    expect(await asks()).toEqual([])
    await set({ model: HOME, down: false })
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ model: HOME, effort: "high" })
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    const again = await sent()
    expect(types(again)).toEqual(["inject"])
    expect(again[0].payload.text).toContain("retry 2")
    expect(await agent()).toMatchObject({ model: HOME, effort: "high" })
    expect((await agent()).home_model).toBeUndefined()
  })

  test("after a refusal the owner's Retry lets the plugin be asked again at the next failure: its cause may be mended", async () => {
    await refuse((await failsToSwitch()).id)
    expect(types(await sent())).toEqual([])
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id, { ok: true })
    await fails()
    expect(await asks()).toEqual(["model"])
  })

  test("a turn that starts on the substitute before the plugin's answer is taken: the effort remembered is the one the agent had, not the substitute's", async () => {
    const ask = await failsToSwitch()
    // the plugin has set the model, and a prompt that waited in the
    // session starts a turn on it before the server takes the answer
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step("team:a", { model: SUB, effort: "max" }),
    ])
    await ack(t, HOST, ask.id, { changed: true, model: SUB, effort: "max" })
    await sent()
    expect(await agent()).toMatchObject({
      model: SUB,
      effort: "max",
      home_model: HOME,
      home_effort: "high",
    })
  })

  test("an agent that is unregistered while it is away: History says which model its session was left on, and which is its own", async () => {
    await away()
    expect((await owner("DELETE", "/v1/agents/team:a")).status).toBe(200)
    expect((await kinds("agent.unregistered")).at(-1)).toEqual([
      "team:a",
      { by: "owner", model: SUB, away_from: HOME },
    ])
    expect(await row()).toMatchObject({ away: 0 })
  })
})

/*
 * 1.5.1. The owner, 2026-12-13: an agent "seems to error out with 403
 * and no recovery attempts". That agent had gone home to try its own
 * model, still marked down; its next turn got the gateway's own "403
 * Forbidden" page, which OpenCode types provider.auth (as every HTTP 401
 * and 403). Through 1.5.0 that was not retried and did not count as the
 * provider failing: the agent stood in the error state for eight hours,
 * though it had worked on its substitute the evening before.
 */
describe("a refused request (1.5.1)", () => {
  const AUTH = "provider.auth"

  test("home on trial, its model still down, the request refused: back on the substitute at that first failure", async () => {
    await away()
    t.clock.advance(30 * MIN)
    const back = await sent()
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    expect(types(await sent())).toEqual([])
    await fails("team:a", AUTH)
    const again = await sent()
    expect(types(again)).toEqual(["model"])
    expect(again[0].payload).toMatchObject({ model: SUB, effort: "xhigh" })
    await ack(t, HOST, again[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: SUB, effort: "xhigh" })
    const now = await agent()
    expect(now).toMatchObject({ model: SUB, home_model: HOME })
    expect(now.error).toBeUndefined()
    // the model's alert stays; the agent's own closed as it worked again
    expect(await alerts()).toEqual([
      `Model ${HOME} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
  })

  test("refused requests count as the provider failing: after agent.fallback_after of them in a row the agent goes on with the substitute, and the model is down", async () => {
    await fails("team:a", AUTH)
    expect(types(await sent())).toEqual([])
    await retried()
    await fails("team:a", AUTH)
    await retried()
    await fails("team:a", AUTH)
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    await ack(t, HOST, ask[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect(retry[0].payload.text).toContain(
      `your turns failed 3 times in a row on ${HOME} (${AUTH})`,
    )
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: SUB, effort: "xhigh" })
    expect((await kinds("model.down")).at(-1)).toEqual([
      "team:a",
      {
        model: HOME,
        substitute: SUB,
        by: "autocode",
        machine: "m",
        error: AUTH,
      },
    ])
    expect(await alerts()).toEqual([
      `Model ${HOME} is down on m (${AUTH}): its agents there go on with ` +
        SUB,
    ])
  })

  // The review before 1.5.1: the states a refused request may meet.
  test("a move that its machine refused: the refused requests are retried on the agent's own model, and the plugin is not asked again", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    await fails("team:a", AUTH)
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    await ack(t, HOST, ask[0].id, { changed: false, why: "no such model" })
    // the answer is taken at the next tick; no retry before its interval
    expect(types(await sent())).toEqual([])
    for (let i = 0; i < 3; i++) {
      expect(await retried()).toContain(`Your last turn failed: ${AUTH}`)
      await fails("team:a", AUTH)
    }
    expect((await agent()).model).toBe(HOME)
    expect((await kinds("fallback.failed")).length).toBe(1)
  })

  test("refused while the plugin is asked to set its home again: the answer is the return's, and the failed turn is retried at home", async () => {
    await away()
    t.clock.advance(30 * MIN)
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    await fails("team:a", AUTH)
    expect(types(await sent())).toEqual([])
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect((await agent()).model).toBe(HOME)
  })

  test("a chain whose models all refuse: the agent goes on to each substitute, then is retried on the last one", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    expect((await set({ model: SUB, substitute: "far/opus" })).status).toBe(200)
    for (const [model, effort] of [
      [SUB, "xhigh"],
      ["far/opus", "xhigh"],
    ]) {
      await fails("team:a", AUTH)
      const ask = await sent()
      expect(types(ask)).toEqual(["model"])
      expect(ask[0].payload.model).toBe(model)
      await ack(t, HOST, ask[0].id, { changed: true, model, effort })
      const retry = await sent()
      expect(types(retry)).toEqual(["inject"])
      await ack(t, HOST, retry[0].id, { ok: true })
    }
    // the last one has no substitute: the usual retries, there
    await fails("team:a", AUTH)
    expect(types(await sent())).toEqual([])
    expect(await retried()).toContain(`Your last turn failed: ${AUTH}`)
    expect(await agent()).toMatchObject({
      model: "far/opus",
      home_model: HOME,
    })
  })

  test("agent.fallback off: a refused request is retried on the agent's own model", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback": "off" } },
    })
    for (let i = 0; i < 4; i++) {
      await fails("team:a", AUTH)
      expect(await retried()).toContain(`Your last turn failed: ${AUTH}`)
    }
    expect(await kinds("model.down")).toEqual([])
    expect((await agent()).model).toBe(HOME)
  })
})

/*
 * 1.5.4. The owner, 2026-12-18, of an agent that stood in the error state
 * for 54 hours after the program that runs its model exited at a turn's
 * start (OpenCode types that provider.unknown, which was not retried):
 * "lets do retries and if the error persist, switch to another model (add
 * setting for that)". The setting is agent.fallback_unknown.
 */
describe("a failure OpenCode cannot name (1.5.4)", () => {
  const UNKNOWN = "provider.unknown"
  // Its retries come after waits that double: one interval, two, four.
  async function retriedAfter(minutes: number): Promise<string> {
    t.clock.advance(minutes * MIN - 1000)
    expect(types(await sent())).toEqual([])
    t.clock.advance(1000)
    const out = await sent()
    expect(types(out)).toEqual(["inject"])
    await ack(t, HOST, out[0].id, { ok: true })
    return out[0].payload.text
  }

  test("it counts as the model failing: after agent.fallback_after of them in a row the agent goes on with the substitute, and the model is marked down", async () => {
    // on by default
    const view = (await owner("GET", "/v1/settings")).body
    expect(view.schema["agent.fallback_unknown"]).toMatchObject({
      scope: "agent",
      topic: "Model Fallback",
      kind: "enum",
      default: "on",
      values: ["on", "off"],
    })
    await fails("team:a", UNKNOWN)
    expect(types(await sent())).toEqual([])
    expect(await retriedAfter(1)).toContain(`Your last turn failed: ${UNKNOWN}`)
    await fails("team:a", UNKNOWN)
    await retriedAfter(2)
    await fails("team:a", UNKNOWN)
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    expect(ask[0].payload).toMatchObject({ model: SUB, effort: "xhigh" })
    await ack(t, HOST, ask[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect(retry[0].payload.text).toContain(
      `your turns failed 3 times in a row on ${HOME} (${UNKNOWN})`,
    )
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: SUB, effort: "xhigh" })
    expect(await agent()).toMatchObject({ model: SUB, home_model: HOME })
    expect((await kinds("model.down")).at(-1)).toEqual([
      "team:a",
      {
        model: HOME,
        substitute: SUB,
        by: "autocode",
        machine: "m",
        error: UNKNOWN,
      },
    ])
    // the agent's own alert closed as it worked again; the model's stays
    expect(await alerts()).toEqual([
      `Model ${HOME} is down on m (${UNKNOWN}): its agents there go on ` +
        `with ${SUB}`,
    ])
  })

  test("agent.fallback_unknown off: it is only retried, on the agent's own model; another failure of the provider's still counts", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_unknown": "off" } },
    })
    for (const minutes of [1, 2, 4, 8]) {
      await fails("team:a", UNKNOWN)
      expect(await retriedAfter(minutes)).toContain(
        `Your last turn failed: ${UNKNOWN}`,
      )
    }
    expect(await kinds("model.down")).toEqual([])
    expect((await agent()).model).toBe(HOME)
    // the setting is about this type only
    await succeeds()
    const ask = await failsToSwitch()
    expect(ask.payload).toMatchObject({ model: SUB })
  })

  test("with it off the failures are not counted either: three of them, then one of the provider's, and the agent stays", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_unknown": "off" },
    })
    for (const minutes of [1, 2, 4]) {
      await fails("team:a", UNKNOWN)
      await retriedAfter(minutes)
    }
    await fails()
    expect(types(await sent())).toEqual([])
    expect((await agent()).model).toBe(HOME)
  })

  // The review before 1.5.4: the states such a failure may meet.
  test("while the model is marked down: with the setting on the agent moves at its first such failure; with it off it is retried on its own model", async () => {
    expect((await set({ model: HOME, down: true })).status).toBe(200)
    expect((await row()).down).toMatchObject({ by: "owner" })
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_unknown": "off" } },
    })
    await fails("team:a", UNKNOWN)
    expect(types(await sent())).toEqual([])
    await retriedAfter(1)
    await succeeds()
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_unknown": null } },
    })
    await fails("team:a", UNKNOWN)
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    expect(ask[0].payload).toMatchObject({ model: SUB })
  })

  test("on a chain, the waits start over on each substitute: its first such failure there is retried an interval later", async () => {
    expect((await set({ model: SUB, substitute: "far/opus" })).status).toBe(200)
    await fails("team:a", UNKNOWN)
    await retriedAfter(1)
    await fails("team:a", UNKNOWN)
    await retriedAfter(2)
    await fails("team:a", UNKNOWN)
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    await ack(t, HOST, ask[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    // retried at once on the substitute
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id, { ok: true })
    // it fails there the same way: one interval, not eight
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step("team:a", { model: SUB, effort: "xhigh" }),
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: UNKNOWN,
      },
    ])
    expect((await agent()).model).toBe(SUB)
    expect(await retriedAfter(1)).toContain(`Your last turn failed: ${UNKNOWN}`)
  })

  test("a model without a row: the failures are retried, and nothing is asked of the plugin", async () => {
    await joins("team:b", { model: "solo/model" })
    for (const minutes of [1, 2, 4]) {
      await fails("team:b", UNKNOWN)
      t.clock.advance(minutes * MIN)
      const out = await sent()
      expect(types(out)).toEqual(["inject"])
      await ack(t, HOST, out[0].id, { ok: true })
    }
    expect((await agent("team:b")).model).toBe("solo/model")
    expect(await kinds("model.down")).toEqual([])
  })
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "let a row name the
 * effort on the substitute, for providers whose efforts have their own
 * names"). `always` is a row's third way: every agent that goes on with
 * the substitute gets that effort, whatever it had.
 */
describe("a row that names the effort on the substitute (1.6.0)", () => {
  test("always: the row says it, in its view and in History; set again without it, it has none", async () => {
    const res = await set({ model: HOME, substitute: SUB, always: "think-hi" })
    expect(res.status).toBe(200)
    expect(await table()).toEqual([
      {
        model: HOME,
        substitute: SUB,
        shift: 0,
        effort: null,
        always: "think-hi",
        down: null,
        agents: 1,
        away: 0,
      },
    ])
    expect((await kinds("fallback.changed")).at(-1)?.[1]).toEqual({
      model: HOME,
      substitute: SUB,
      shift: 0,
      effort: null,
      always: "think-hi",
    })
    // a shift of 0 and no effort may be said beside it
    expect(
      (
        await set({
          model: HOME,
          substitute: SUB,
          always: "think-hi",
          shift: 0,
          effort: null,
        })
      ).status,
    ).toBe(200)
    // set again without it: a row as ever
    expect((await set({ model: HOME, substitute: SUB, shift: 1 })).status).toBe(
      200,
    )
    const plain = await row()
    expect(plain).toMatchObject({ shift: 1, effort: null })
    expect("always" in plain).toBe(false)
    // none said as null or "" is none
    for (const none of [null, ""]) {
      await set({ model: HOME, substitute: SUB, always: none })
      expect("always" in (await row())).toBe(false)
    }
  })

  test("it takes the place of a shift and of an effort for agents without one: both together are refused; so is a name with a space, or too long", async () => {
    const refused = async (body: unknown) => {
      const res = await set(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      return res.body.error.message as string
    }
    const base = { model: HOME, substitute: SUB, always: "think-hi" }
    expect(await refused({ ...base, shift: 1 })).toBe(
      "always takes the place of shift and effort: give it alone",
    )
    expect(await refused({ ...base, effort: "low" })).toBe(
      "always takes the place of shift and effort: give it alone",
    )
    expect(await refused({ ...base, always: "think hi" })).toContain(
      "always is an effort's name",
    )
    expect(await refused({ ...base, always: "x".repeat(101) })).toContain(
      "always is an effort's name",
    )
    expect(await refused({ ...base, always: 5 })).toContain(
      "always is an effort's name",
    )
    // the row of before stands
    expect(await row()).toMatchObject({ shift: 1 })
  })

  test("every agent that goes on with the substitute is asked to run with it: one with an effort, one with none; home is the effort it had", async () => {
    await set({ model: HOME, substitute: SUB, always: "think-hi" })
    // a second agent on the model, which runs without an effort
    await joins("team:b", { effort: undefined })
    const ask = await failsToSwitch()
    expect(ask.payload).toEqual({
      session: "ses_a",
      model: SUB,
      // not the agent's high moved along the ladder
      effort: "think-hi",
      nearest: true,
      fallback: true,
    })
    await ack(t, HOST, ask.id, {
      changed: true,
      model: SUB,
      effort: "think-hi",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: SUB, effort: "think-hi" })
    expect(await agent()).toMatchObject({
      model: SUB,
      effort: "think-hi",
      home_model: HOME,
      home_effort: "high",
    })
    // the agent without an effort, on the model that is down now: at
    // its first failure, with the same effort
    await fails("team:b")
    const second = (await sent()).filter((i) => i.type === "model")
    expect(second.map((i) => i.payload)).toEqual([
      {
        session: "ses_b",
        model: SUB,
        effort: "think-hi",
        nearest: true,
        fallback: true,
      },
    ])
  })
})

/*
 * 1.6.0 (the same order: "warn when a row's substitute is on a provider
 * where Autocode's tools are absent, as on Cursor"). Found 2026-12-18: on
 * that provider a session has the provider's own tools only. A warning,
 * not a refusal.
 */
describe("a substitute on a provider without Autocode's tools (1.6.0)", () => {
  const WARNING =
    "cursor/gpt-9 is on the provider cursor, where a session has none of " +
    "Autocode's tools: an agent that goes on with it still gets Autocode's " +
    "prompts, but cannot answer a message, write to you, set a wake, take " +
    "a lock or ask for an approval."

  test("the row is set, and the answer warns; the row says so for as long as it stands", async () => {
    const res = await set({ model: "gw/gpt-9", substitute: "cursor/gpt-9" })
    expect(res.status).toBe(200)
    expect(res.body.warning).toBe(WARNING)
    expect(await row("gw/gpt-9")).toMatchObject({
      substitute: "cursor/gpt-9",
      toolless: true,
    })
    // a row whose substitute has the tools: no warning, no mark
    const fine = await set({ model: "gw/other", substitute: SUB })
    expect("warning" in fine.body).toBe(false)
    expect("toolless" in (await row("gw/other"))).toBe(false)
    expect("toolless" in (await row())).toBe(false)
    // the model itself on such a provider is the owner's own choice
    const from = await set({ model: "cursor/gpt-8", substitute: SUB })
    expect(from.status).toBe(200)
    expect("warning" in from.body).toBe(false)
    // a mark or a removal does not warn again
    const down = await set({ model: "gw/gpt-9", down: true })
    expect("warning" in down.body).toBe(false)
  })
})

/*
 * 1.8.4: two OpenCode plugins register the provider cursor, and one gives
 * its models Autocode's tools: the warning goes by the machines.
 */
describe("a substitute on Cursor, by the machines (1.8.4)", () => {
  const ROW = { model: "gw/gpt-9", substitute: "cursor/gpt-9" }
  const says = (host: string, tools: boolean) =>
    report(t, host, [
      { type: "provider.tools", providers: tools ? ["cursor"] : [] },
    ])

  test("the tools on every machine: no warning, no mark", async () => {
    await says(HOST, true)
    expect("warning" in (await set(ROW)).body).toBe(false)
    expect("toolless" in (await row(ROW.model))).toBe(false)
    // the plugin was changed back: the row is marked again
    await says(HOST, false)
    expect((await row(ROW.model)).toolless).toBe(true)
  })

  test("not on every machine: the warning and the row name those without", async () => {
    await hello(t, "n:1", { directory: "/other" })
    await says(HOST, true)
    const res = await set(ROW)
    expect(res.body.warning).toBe(
      "On n cursor/gpt-9 is on the provider cursor, where a session has " +
        "none of Autocode's tools: an agent that goes on with it there still " +
        "gets Autocode's prompts, but cannot answer a message, write to you, " +
        "set a wake, take a lock or ask for an approval.",
    )
    expect(await row(ROW.model)).toMatchObject({
      toolless: true,
      toolless_on: ["n"],
    })
    await says("n:1", true)
    expect("toolless" in (await row(ROW.model))).toBe(false)
  })

  test("a machine has them when every open folder there has said so; one that is not connected counts by its agents alone", async () => {
    await hello(t, "n:1", { directory: "/other" })
    await hello(t, "n:2", { directory: "/third" })
    for (const h of [HOST, "n:1", "n:2"]) await says(h, true)
    await set(ROW)
    expect("toolless" in (await row(ROW.model))).toBe(false)
    await says("n:2", false)
    expect((await row(ROW.model)).toolless_on).toEqual(["n"])
    // (whichever of its folders it is)
    await says("n:1", false)
    await says("n:2", true)
    expect((await row(ROW.model)).toolless_on).toEqual(["n"])
    await says("n:1", true)
    await says("n:2", false)
    // a folder that was closed since does not count beside an open one
    t.server.db.exec("UPDATE hosts SET online = 0 WHERE id = 'n:2'")
    await registered(t, "n:2", "ses_n2", "team:n2")
    t.server.db.exec("UPDATE hosts SET online = 0 WHERE id = 'n:2'")
    expect("toolless" in (await row(ROW.model))).toBe(false)
    await call(t.url, t.admin, "DELETE", "/v1/agents/team%3An2")
    // nothing is open on n, and no agent is there: it does not count
    t.server.db.exec("UPDATE hosts SET online = 0 WHERE machine = 'n'")
    expect("toolless" in (await row(ROW.model))).toBe(false)
    // an agent's folder there, by its last word
    await registered(t, "n:2", "ses_n2", "team:n2")
    t.server.db.exec("UPDATE hosts SET online = 0 WHERE machine = 'n'")
    expect((await row(ROW.model)).toolless_on).toEqual(["n"])
  })

  test("on none: as before, and no machine is named", async () => {
    await says(HOST, false)
    const res = await set(ROW)
    expect(res.body.warning).toStartWith("cursor/gpt-9 is on the provider")
    expect("toolless_on" in (await row(ROW.model))).toBe(false)
  })
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", to a list whose sixth
 * item had "a model marked down per machine"). Through 1.5.4 Autocode's
 * mark held for the whole server: a key that was wrong on one machine
 * moved the agents of every machine at their first failure, and a turn
 * that worked on another machine marked the model up, so that the agent
 * with the wrong key went home and failed there again. Now Autocode's
 * mark is of a model ON A MACHINE; the owner's mark by hand stays for the
 * whole server.
 */
describe("a model down on one machine (1.6.0)", () => {
  // a second machine, n, with an agent of its own on the same model
  const OTHER = "n:1"
  const sentTo = async (host: string) => {
    t.server.tick()
    return instructions(t, host)
  }
  const failsOn = (host: string, id: string) =>
    report(t, host, [
      { type: "turn.started", session: SESSION[id] },
      {
        type: "turn.ended",
        session: SESSION[id],
        outcome: "failed",
        error: INTERNAL,
      },
    ])
  const succeedsOn = (
    host: string,
    id: string,
    more: Record<string, unknown> = {},
  ) =>
    report(t, host, [
      { type: "turn.started", session: SESSION[id] },
      step(id, more),
      { type: "turn.ended", session: SESSION[id], outcome: "succeeded" },
    ])
  const retriedOn = async (host: string) => {
    t.clock.advance(MIN)
    const out = await sentTo(host)
    expect(types(out)).toEqual(["inject"])
    await ack(t, host, out[0].id, { ok: true })
  }
  // An agent of the other machine leaves the model after its own three
  // failures, and works on the substitute.
  async function awayOn(host: string, id: string) {
    await failsOn(host, id)
    expect(types(await sentTo(host))).toEqual([])
    await retriedOn(host)
    await failsOn(host, id)
    await retriedOn(host)
    await failsOn(host, id)
    const ask = await sentTo(host)
    expect(types(ask)).toEqual(["model"])
    await ack(t, host, ask[0].id, { changed: true, model: SUB, effort: "max" })
    const retry = await sentTo(host)
    expect(types(retry)).toEqual(["inject"])
    await ack(t, host, retry[0].id, { ok: true })
    await succeedsOn(host, id, { model: SUB, effort: "max" })
  }
  const marks = () =>
    t.server.db
      .query("SELECT model, machine FROM fallback_down ORDER BY machine")
      .all()

  beforeEach(async () => {
    SESSION["team:c"] = "ses_c"
    await hello(t, OTHER, { plugin: { version: "1.5.0-build150" } })
    await registered(t, OTHER, "ses_c", "team:c")
    for (const i of await instructions(t, OTHER)) await ack(t, OTHER, i.id)
    await succeedsOn(OTHER, "team:c")
    await joins("team:b")
  })

  test("the mark is for the machine of the agent that left: an agent on another machine is retried on its own model, and leaves after its own failures; each machine has its alert", async () => {
    await away("team:a")
    const first = t.clock.now()
    expect((await row()).down).toEqual({
      since: new Date(first).toISOString(),
      by: "autocode",
      machines: ["m"],
    })
    expect(marks()).toEqual([{ model: HOME, machine: "m" }])
    // an agent of the same machine moves at its first failure
    await fails("team:b")
    expect(types(await sent())).toEqual(["model"])
    // one on the other machine does not: its failure is retried there,
    // and it takes three of its own
    await awayOn(OTHER, "team:c")
    expect((await agent("team:c")).home_model).toBe(HOME)
    expect((await row()).down).toEqual({
      // the earliest of the two
      since: new Date(first).toISOString(),
      by: "autocode",
      machines: ["m", "n"],
    })
    expect(marks()).toEqual([
      { model: HOME, machine: "m" },
      { model: HOME, machine: "n" },
    ])
    expect((await alerts()).sort()).toEqual([
      `Model ${HOME} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
      `Model ${HOME} is down on n (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
    expect(await kinds("model.down")).toEqual([
      [
        "team:a",
        {
          model: HOME,
          substitute: SUB,
          by: "autocode",
          machine: "m",
          error: INTERNAL,
        },
      ],
      [
        "team:c",
        {
          model: HOME,
          substitute: SUB,
          by: "autocode",
          machine: "n",
          error: INTERNAL,
        },
      ],
    ])
  })

  test("a turn that works on the model on another machine leaves the mark; one on the marked machine takes it away, and closes that machine's alert alone", async () => {
    await away("team:a")
    await awayOn(OTHER, "team:c")
    const second = (
      t.server.db
        .query("SELECT since FROM fallback_down WHERE machine = 'n'")
        .get() as { since: number }
    ).since
    // team:b works on the model, on m
    await succeeds("team:b")
    expect((await row()).down).toEqual({
      since: new Date(second).toISOString(),
      by: "autocode",
      machines: ["n"],
    })
    expect(await kinds("model.up")).toEqual([
      ["team:b", { model: HOME, by: "autocode", machine: "m" }],
    ])
    expect(await alerts()).toEqual([
      `Model ${HOME} is down on n (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
    // the return is by the agent's own machine: team:a goes home at
    // once, team:c stays until agent.fallback_return has passed
    t.server.tick()
    const back = await instructions(t, HOST)
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ session: "ses_a", model: HOME })
    expect(types(await instructions(t, OTHER))).toEqual([])
    // and a turn of team:a at home, on m, does not mark n up
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    await succeeds("team:a")
    expect((await row()).down).toMatchObject({ machines: ["n"] })
  })

  test("the owner's Mark Up takes away every machine's mark, and the agents of each go home", async () => {
    await away("team:a")
    await awayOn(OTHER, "team:c")
    expect((await set({ model: HOME, down: false })).status).toBe(200)
    expect((await row()).down).toBeNull()
    expect(marks()).toEqual([])
    expect(await alerts()).toEqual([])
    expect(await kinds("model.up")).toEqual([
      [null, { model: HOME, by: "owner", machines: ["m", "n"] }],
    ])
    // marked up with nothing down: nothing happens
    expect((await set({ model: HOME, down: false })).status).toBe(200)
    expect((await kinds("model.up")).length).toBe(1)
    t.server.tick()
    for (const [host, session] of [
      [HOST, "ses_a"],
      [OTHER, "ses_c"],
    ] as const) {
      const back = await instructions(t, host)
      expect(types(back)).toEqual(["model"])
      expect(back[0].payload).toMatchObject({ session, model: HOME })
    }
  })

  test("the owner's Mark Down holds for every machine, and takes Autocode's marks into it: their alerts close, and no mark of Autocode's is made beside it", async () => {
    await away("team:a")
    const since = t.clock.now()
    t.clock.advance(5 * MIN)
    expect((await set({ model: HOME, down: true })).status).toBe(200)
    // for the whole server, since the time of the mark it took
    expect((await row()).down).toEqual({
      since: new Date(since).toISOString(),
      by: "owner",
    })
    expect(marks()).toEqual([])
    expect(await alerts()).toEqual([])
    expect((await kinds("model.down")).at(-1)).toEqual([
      null,
      { model: HOME, substitute: SUB, by: "owner" },
    ])
    // so the agent of the other machine moves at its first failure, and
    // is told the error the model went down with
    await failsOn(OTHER, "team:c")
    const ask = await sentTo(OTHER)
    expect(types(ask)).toEqual(["model"])
    expect(ask[0].payload).toMatchObject({ session: "ses_c", model: SUB })
    await ack(t, OTHER, ask[0].id, {
      changed: true,
      model: SUB,
      effort: "max",
    })
    const retry = await sentTo(OTHER)
    expect(retry[0].payload.text).toContain(
      `${HOME} is down (${INTERNAL}). You go back`,
    )
    expect(marks()).toEqual([])
    expect(await alerts()).toEqual([])
    // a turn that works on the model, on either machine, leaves his mark
    await succeeds("team:b")
    expect((await row()).down).toMatchObject({ by: "owner" })
  })

  test("a row that is removed takes its marks and their alerts with it; a machine that is gone loses its marks", async () => {
    await away("team:a")
    await awayOn(OTHER, "team:c")
    // the machine n says hello under another name: no folder of n is
    // known any more
    await hello(t, OTHER, {
      machine: "renamed",
      plugin: { version: "1.5.0-build150" },
    })
    t.server.tick()
    expect(marks()).toEqual([{ model: HOME, machine: "m" }])
    expect((await kinds("model.up")).at(-1)).toEqual([
      null,
      { model: HOME, by: "autocode", machine: "n", gone: true },
    ])
    expect(await alerts()).toEqual([
      `Model ${HOME} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
    expect((await set({ model: HOME, remove: true })).status).toBe(200)
    expect(marks()).toEqual([])
    expect(await alerts()).toEqual([])
    // set again, the row is up
    await set({ model: HOME, substitute: SUB })
    expect((await row()).down).toBeNull()
  })

  /*
   * The review before 1.6.0: what it asked to be pinned, and what it
   * found. A mark that no turn could ever take away (its agent was
   * unregistered, or got another model from the owner; a chain's middle
   * model, which an agent that goes home never tries again) stood with
   * its alert until the owner's Mark Up: through 1.5.4 a turn that
   * worked on any machine took it away.
   */
  test("the review: two agents of one machine that both count to three before the plugin answers: one mark, one alert", async () => {
    for (let round = 0; round < 2; round++) {
      await fails("team:a")
      await fails("team:b")
      t.clock.advance(MIN)
      const retries = await sent()
      expect(types(retries)).toEqual(["inject", "inject"])
      for (const i of retries) await ack(t, HOST, i.id, { ok: true })
    }
    await fails("team:a")
    await fails("team:b")
    const asks = await sent()
    expect(types(asks)).toEqual(["model", "model"])
    for (const i of asks)
      await ack(t, HOST, i.id, { changed: true, model: SUB, effort: "xhigh" })
    await sent()
    expect(marks()).toEqual([{ model: HOME, machine: "m" }])
    expect((await alerts()).length).toBe(1)
    expect((await kinds("model.down")).length).toBe(1)
    // (the agent of the other machine is still on the model)
    expect(await row()).toMatchObject({ agents: 1, away: 2 })
  })

  test("the review: a turn that works in another folder of the same machine takes the mark away", async () => {
    // a second folder of the machine m, with an agent on the model
    SESSION["team:d"] = "ses_d"
    await hello(t, "m:2", { plugin: { version: "1.5.0-build150" } })
    await registered(t, "m:2", "ses_d", "team:d")
    for (const i of await instructions(t, "m:2")) await ack(t, "m:2", i.id)
    await succeedsOn("m:2", "team:d")
    await away("team:a")
    expect(marks()).toEqual([{ model: HOME, machine: "m" }])
    await succeedsOn("m:2", "team:d")
    expect(marks()).toEqual([])
    expect(await kinds("model.up")).toEqual([
      ["team:d", { model: HOME, by: "autocode", machine: "m" }],
    ])
    expect(await alerts()).toEqual([])
  })

  test("the review: the owner's Mark Down over two machines' marks has the earliest one's time", async () => {
    await away("team:a")
    const first = t.clock.now()
    await awayOn(OTHER, "team:c")
    expect(t.clock.now()).toBeGreaterThan(first)
    expect((await set({ model: HOME, down: true })).status).toBe(200)
    expect((await row()).down).toEqual({
      since: new Date(first).toISOString(),
      by: "owner",
    })
    expect(marks()).toEqual([])
    expect(await alerts()).toEqual([])
  })

  test("the review: a mark that no agent of its machine is on, or away from, goes at the next tick, with its alert", async () => {
    // team:b leaves the machine: team:a is the only one there on the model
    expect((await owner("DELETE", "/v1/agents/team:b")).status).toBe(200)
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await away("team:a")
    t.server.tick()
    // away from it: the mark stays
    expect(marks()).toEqual([{ model: HOME, machine: "m" }])
    expect((await alerts()).length).toBe(1)
    // the owner gives the agent another model: nobody on m is on the
    // model or away from it, and no turn there could take the mark away
    const change = owner("POST", "/v1/agents/team:a/model", {
      model: "other/model",
      effort: "high",
    })
    const out = await sent()
    await ack(t, HOST, out.find((i) => i.type === "model").id, {
      changed: true,
      model: "other/model",
      effort: "high",
    })
    expect((await change).status).toBe(200)
    t.server.tick()
    expect(marks()).toEqual([])
    expect(await alerts()).toEqual([])
    expect((await kinds("model.up")).at(-1)).toEqual([
      null,
      { model: HOME, by: "autocode", machine: "m", unused: true },
    ])
    expect((await row()).down).toBeNull()
    // the other machine's mark is its own matter
    await awayOn(OTHER, "team:c")
    t.server.tick()
    expect(marks()).toEqual([{ model: HOME, machine: "n" }])
  })

  test("the review: a chain's middle mark stays while an agent of the machine is past it, and goes once that agent is home", async () => {
    expect((await owner("DELETE", "/v1/agents/team:b")).status).toBe(200)
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await set({ model: SUB, substitute: "c/three" })
    await away("team:a", "xhigh")
    // the substitute fails too: on to the next, and it is marked as well
    const ask = await failsToSwitch()
    expect(ask.payload).toMatchObject({ model: "c/three" })
    await ack(t, HOST, ask.id, {
      changed: true,
      model: "c/three",
      effort: "xhigh",
    })
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: "c/three", effort: "xhigh" })
    const both = [
      { model: SUB, machine: "m" },
      { model: HOME, machine: "m" },
    ]
    const byModel = () =>
      t.server.db
        .query("SELECT model, machine FROM fallback_down ORDER BY model")
        .all()
    expect(byModel()).toEqual(both)
    // the agent is past the middle model, away from its home: both stay
    t.server.tick()
    t.server.tick()
    expect(byModel()).toEqual(both)
    expect((await alerts()).length).toBe(2)
    // its home is marked up, and it goes home: it never tries the middle
    // model again, so that mark goes with it
    await set({ model: HOME, down: false })
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ model: HOME })
    // (still on its way: the middle mark stays until it is home)
    expect(byModel()).toEqual([{ model: SUB, machine: "m" }])
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    t.server.tick()
    t.server.tick()
    expect(byModel()).toEqual([])
    expect(await alerts()).toEqual([])
    expect((await kinds("model.up")).at(-1)).toEqual([
      null,
      { model: SUB, by: "autocode", machine: "m", unused: true },
    ])
  })

  test("marks that share an alert (as after the upgrade): it closes with the last of them", async () => {
    await away("team:a")
    const alert = (
      t.server.db
        .query("SELECT alert FROM fallback_down WHERE machine = 'm'")
        .get() as { alert: string }
    ).alert
    expect(alert).toBeTruthy()
    t.server.db.run(
      "INSERT INTO fallback_down (model, machine, since, error, alert) " +
        "VALUES (?, 'n', ?, ?, ?)",
      [HOME, t.clock.now(), INTERNAL, alert],
    )
    await succeeds("team:b")
    expect(marks()).toEqual([{ model: HOME, machine: "n" }])
    expect((await alerts()).length).toBe(1)
    await succeedsOn(OTHER, "team:c")
    expect(marks()).toEqual([])
    expect(await alerts()).toEqual([])
  })
})

/*
 * The review before 1.6.0. An agent in the error state on its substitute
 * goes home as soon as its home is not down, and its failed turn is
 * retried there (1.5.0). As first built, 1.6.0 kept it on the substitute
 * when the failure was a context too long whose steps had stopped: the
 * way home was skipped while any step of a recovery stood, also one that
 * had ended. Home is where such an agent is mended: its own model is the
 * one its session grew on.
 */
describe("away, in the error state, with a recovery that stopped (the review before 1.6.0)", () => {
  const BAD = "provider.invalid-request"
  const LONG =
    "context_length_exceeded: Your input exceeds the context window of " +
    "this model."

  test("too long on the substitute, and its compaction failed: once its home is up the agent goes home, and the failed turn is retried there", async () => {
    await away("team:a")
    // too long for the substitute
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: BAD,
        error_message: LONG,
      },
    ])
    const compact = await sent()
    expect(types(compact)).toEqual(["compact"])
    await ack(t, HOST, compact[0].id, { ok: true })
    // while the compaction runs, nothing else is asked of the session
    expect(await asks()).toEqual([])
    // its own turn fails: the steps stop, and the owner is told
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "compaction" },
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: BAD,
        error_message: LONG,
      },
    ])
    expect((await agent()).error).toMatchObject({ overflow: true })
    // its home is still down: it stays where it is
    expect(await asks()).toEqual([])
    // its home is up: it goes home
    await set({ model: HOME, down: false })
    const back = await sent()
    expect(types(back)).toEqual(["model"])
    expect(back[0].payload).toMatchObject({ session: "ses_a", model: HOME })
    await ack(t, HOST, back[0].id, {
      changed: true,
      model: HOME,
      effort: "high",
    })
    // and the failed turn is retried there at once, as a plain retry
    const retry = await sent()
    expect(types(retry)).toEqual(["inject"])
    expect(retry[0].payload.text).toContain("retry 1")
    expect(await agent()).toMatchObject({ model: HOME })
    expect((await agent()).home_model).toBeUndefined()
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a")
    expect((await agent()).error).toBeUndefined()
  })
})

/*
 * 1.6.12. The owner, 2026-12-25: "yes", to "Let two models cover each
 * other, so that both rows can stay". Here HOME goes to SUB, and SUB back
 * to HOME.
 */
describe("two models that cover each other (1.6.12)", () => {
  const BACK = { changed: true, model: HOME, effort: "high" }
  const THERE = { changed: true, model: SUB, effort: "xhigh" }
  // The question about a model that a tick sends, answered; its model.
  async function moves(answer: Record<string, unknown>): Promise<string> {
    const out = await sent()
    expect(types(out)).toEqual(["model"])
    await ack(t, HOST, out[0].id, answer)
    const retry = await sent()
    if (retry.length) {
      expect(types(retry)).toEqual(["inject"])
      await ack(t, HOST, retry[0].id, { ok: true })
    }
    return out[0].payload.model
  }
  // Failed turns, each retried an interval later where the agent is.
  async function failsThere(times: number, id = "team:a") {
    for (let i = 0; i < times; i++) {
      await fails(id)
      expect(await retried()).toContain(`Your last turn failed: ${INTERNAL}`)
    }
  }
  const marked = async () =>
    (await table())
      .filter((r: any) => r.down)
      .map((r: any) => r.model)
      .sort()
  const NONE_LEFT =
    `Model ${SUB} is down on m (${INTERNAL}), and so is every model that ` +
    "could take its place"

  beforeEach(async () => {
    expect((await set({ model: SUB, substitute: HOME })).status).toBe(200)
  })

  test("both rows stand; so does a ring of three; a model is still not its own substitute", async () => {
    expect((await table()).map((r: any) => [r.model, r.substitute])).toEqual([
      [SUB, HOME],
      [HOME, SUB],
    ])
    expect((await set({ model: SUB, substitute: "c/three" })).status).toBe(200)
    expect((await set({ model: "c/three", substitute: HOME })).status).toBe(200)
    expect((await table()).length).toBe(3)
    const res = await set({ model: SUB, substitute: SUB })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toContain("its own substitute")
  })

  test("the substitute fails too while the agent's own model is down: it stays and is retried there, and is not sent back and forth; the owner is told that no model is left", async () => {
    await away()
    await failsThere(5)
    expect(await agent()).toMatchObject({ model: SUB, home_model: HOME })
    expect(await marked()).toEqual([SUB, HOME].sort())
    expect((await alerts()).sort()).toEqual([
      NONE_LEFT,
      `Model ${HOME} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.title === NONE_LEFT,
    )
    expect(item.body).toContain(
      `The turns of team:a failed 3 times in a row on ${SUB}.`,
    )
    expect(item.body).toContain(
      "Autocode keeps retrying its agents there on it",
    )
    expect((await kinds("model.down")).at(-1)).toEqual([
      "team:a",
      {
        model: SUB,
        substitute: HOME,
        by: "autocode",
        machine: "m",
        error: INTERNAL,
        no_way_on: true,
      },
    ])
    // it works again: the model is up, and that alert closes
    await fails()
    await retried()
    await succeeds("team:a", { model: SUB, effort: "xhigh" })
    expect(await marked()).toEqual([HOME])
    expect((await alerts()).length).toBe(1)
  })

  test("in the error state there it tries its own model once agent.fallback_return has passed, and its failed turn is retried at home", async () => {
    await away()
    await failsThere(3)
    await fails()
    // 30 minutes after it left (three intervals went by)
    t.clock.advance(26 * MIN)
    const early = await sent()
    expect(types(early)).toEqual(["inject"])
    await ack(t, HOST, early[0].id, { ok: true })
    await fails()
    t.clock.advance(2 * MIN)
    expect(await moves(BACK)).toBe(HOME)
    expect(await agent()).toMatchObject({ model: HOME, effort: "high" })
    // it works there: it is home, and nothing is marked
    await succeeds()
    expect((await agent()).home_model).toBeUndefined()
    await sent()
    expect(await marked()).toEqual([])
    expect(await alerts()).toEqual([])
  })

  test("it fails at home too: the other model, marked down long enough ago, is tried once; that fails, and it is home again at once and stays; it moves when that model works again", async () => {
    // (team:b is on the substitute, so its mark stays)
    await joins("team:b", { model: SUB })
    await away()
    await failsThere(3)
    await fails()
    t.clock.advance(30 * MIN)
    expect(await moves(BACK)).toBe(HOME)
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    await fails()
    expect(await moves(BACK)).toBe(HOME)
    expect((await agent()).home_model).toBeUndefined()
    // the next try of it is an hour away: until then it stays
    await failsThere(50)
    expect(await agent()).toMatchObject({ model: HOME })
    // a turn works on the substitute: the next failure at home moves it
    await succeeds("team:b", { model: SUB })
    expect(await marked()).toEqual([HOME])
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    await succeeds("team:a", { model: SUB, effort: "xhigh" })
    // it went home and failed there twice: two hours until the next try
    t.clock.advance(119 * MIN)
    expect(await asks()).toEqual([])
    t.clock.advance(MIN)
    expect(await asks()).toEqual(["model"])
  })

  test("the substitute fails while the agent's own model is up: it goes home at once, and is not away from home at home", async () => {
    await away()
    await fails()
    await set({ model: HOME, down: false })
    expect(await moves(BACK)).toBe(HOME)
    const now = await agent()
    expect(now).toMatchObject({ model: HOME, effort: "high" })
    expect(now.home_model).toBeUndefined()
  })

  test("its own model comes up between the failure and the tick: it is not moved to it as to a substitute", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    // up by the owner's hand, and the substitute fails at once
    await set({ model: HOME, down: false })
    await fails()
    expect(await moves(BACK)).toBe(HOME)
    const now = await agent()
    expect(now.model).toBe(HOME)
    expect(now.home_model).toBeUndefined()
    expect((await kinds("agent.model")).at(-1)![1]).toMatchObject({
      model: HOME,
      back: true,
    })
    // (nor is the substitute said to be the last of the ring)
    expect(await marked()).toEqual([])
  })

  test("an agent whose own model is the other one: it stays on it while its substitute is down, and moves at the next failure once that is up", async () => {
    await joins("team:b", { model: SUB })
    await away("team:a")
    await failsThere(4, "team:b")
    expect(await agent("team:b")).toMatchObject({ model: SUB })
    expect((await agent("team:b")).home_model).toBeUndefined()
    await set({ model: HOME, down: false })
    // (team:a goes home, now that its model is up)
    expect(await moves(BACK)).toBe(HOME)
    await fails("team:b")
    expect(await moves(BACK)).toBe(HOME)
    expect(await agent("team:b")).toMatchObject({
      model: HOME,
      home_model: SUB,
    })
  })

  test("never home by itself: not with agent.fallback_return 0, and not while the owner has its model marked down", async () => {
    await away()
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_return": "0s" } },
    })
    await failsThere(4)
    await fails()
    t.clock.advance(9 * 60 * MIN)
    expect(await asks()).toEqual([])
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_return": null } },
    })
    await set({ model: HOME, down: true })
    t.clock.advance(9 * 60 * MIN)
    expect(await asks()).toEqual([])
  })

  test("a bad request on the substitute is not the provider's doing: the agent stays there, and does not try its own model, which is down", async () => {
    await away()
    await fails("team:a", "provider.invalid-request")
    t.clock.advance(31 * MIN)
    expect(await asks()).toEqual([])
    expect(await agent()).toMatchObject({ model: SUB, home_model: HOME })
  })

  test("a ring of three: the agent goes on along it, passes what is down, and ends where nothing is left", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1, "agent.fallback_return": "0s" },
    })
    const THIRD = "c/three"
    await set({ model: SUB, substitute: THIRD })
    await set({ model: THIRD, substitute: HOME })
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    await fails()
    expect(await moves({ changed: true, model: THIRD, effort: "xhigh" })).toBe(
      THIRD,
    )
    await failsThere(3)
    expect(await agent()).toMatchObject({ model: THIRD, home_model: HOME })
    expect(await marked()).toEqual([THIRD, SUB, HOME].sort())
    // the middle one is up again: the next failure takes the agent there,
    // past its own model, which comes first and is down. The effort is the
    // one it would have by way of its home: high there, one step up here.
    await set({ model: SUB, down: false })
    await fails()
    const [ask] = await sent()
    expect(ask).toMatchObject({
      type: "model",
      payload: { model: SUB, effort: "xhigh" },
    })
    await ack(t, HOST, ask.id, THERE)
    expect(types(await sent())).toEqual(["inject"])
    expect(await agent()).toMatchObject({ model: SUB, home_model: HOME })
  })

  test("a ring that the agent's own model leads into, without being in it: no back and forth there either", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1, "agent.fallback_return": "0s" },
    })
    // c/one goes to HOME, which goes to SUB, which goes back to HOME
    expect((await set({ model: "c/one", substitute: HOME })).status).toBe(200)
    await joins("team:b", { model: "c/one" })
    await fails("team:b")
    expect(await moves(BACK)).toBe(HOME)
    await fails("team:b")
    expect(await moves(THERE)).toBe(SUB)
    await failsThere(5, "team:b")
    expect(await agent("team:b")).toMatchObject({
      model: SUB,
      home_model: "c/one",
    })
  })

  /*
   * Plays an agent for some minutes, one tick and more a minute: each
   * question about a model is answered with a yes, and each prompt's turn
   * fails or works by its model. What happened, in order.
   */
  async function plays(
    minutes: number,
    broken: Set<string>,
    id = "team:a",
  ): Promise<string[]> {
    const log: string[] = []
    for (let m = 0; m < minutes; m++) {
      // (a move and its prompts come at once, in the same minute)
      for (let i = 0; i < 8; i++) {
        const out = await sent()
        if (!out.length) break
        for (const one of out) {
          if (one.type === "model") {
            const { model, effort } = one.payload
            log.push(`to ${model}`)
            await ack(t, HOST, one.id, { changed: true, model, effort })
            continue
          }
          await ack(t, HOST, one.id, { ok: true })
          if (one.type !== "inject") continue
          const { model } = await agent(id)
          log.push(broken.has(model) ? "failed" : "worked")
          if (broken.has(model)) await fails(id)
          else await succeeds(id, { model })
        }
      }
      t.clock.advance(MIN)
    }
    return log
  }
  const count = (log: string[], what: string) =>
    log.filter((l) => l.startsWith(what)).length
  const DAY = 24 * 60
  const after = (n: number, more: Record<string, unknown> = {}) =>
    owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": n, ...more },
    })

  /*
   * The danger of a ring: two models that are both down, and an agent
   * that is moved with each failure, at once and without end.
   */
  test("everything is down for a day: at most one prompt a minute, and the moves are a few", async () => {
    await after(1)
    await fails()
    const log = await plays(DAY, new Set([HOME, SUB]))
    expect(count(log, "to ")).toBeGreaterThan(2)
    expect(count(log, "to ")).toBeLessThan(30)
    expect(count(log, "failed")).toBeLessThan(DAY + 60)
  }, 120_000)

  /*
   * The review before 1.6.12 (each of these held an agent on a broken
   * model for ever, though another one of the ring worked).
   */
  test("the review: an old mark on a model that works again, whose agent went home and rests: an agent of the other model tries it, and the mark goes", async () => {
    await joins("team:b", { model: SUB })
    await away()
    t.clock.advance(30 * MIN)
    expect(await moves(BACK)).toBe(HOME)
    // team:a rests at home, without a turn: its model keeps the mark
    t.clock.advance(5 * 60 * MIN)
    expect(await marked()).toEqual([HOME])
    await fails("team:b")
    const log = await plays(10, new Set([SUB]), "team:b")
    expect(log).toEqual(["failed", "failed", `to ${HOME}`, "worked"])
    expect(await agent("team:b")).toMatchObject({
      model: HOME,
      home_model: SUB,
    })
    expect(await marked()).toEqual([SUB])
  })

  test("the review: the marked model does not work: tried after half an hour, then after an hour, two, four and eight; the agent is home at once each time", async () => {
    await joins("team:b", { model: SUB })
    await after(1)
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    // (team:a works on there, and is not to try its home)
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_return": "0s" } },
    })
    await succeeds("team:a", { model: SUB })
    await fails("team:b")
    const log = await plays(DAY, new Set([HOME, SUB]), "team:b")
    // at 0:30, 1:30, 3:30, 7:30, 15:30 and 23:30
    expect(count(log, `to ${HOME}`)).toBe(6)
    expect(count(log, `to ${SUB}`)).toBe(6)
    expect(await agent("team:b")).toMatchObject({ model: SUB })
    expect((await agent("team:b")).home_model).toBeUndefined()
  }, 120_000)

  test("the review: a mark of the owner's is not tried by itself", async () => {
    await joins("team:b", { model: SUB })
    await set({ model: HOME, down: true })
    await fails("team:b")
    const log = await plays(300, new Set([HOME, SUB]), "team:b")
    expect(count(log, "to ")).toBe(0)
  })

  test("the review: with agent.fallback_return 0 no mark is tried by itself", async () => {
    await joins("team:b", { model: SUB })
    await after(1, { "agent.fallback_return": "0s" })
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    await succeeds("team:a", { model: SUB })
    await fails("team:b")
    const log = await plays(300, new Set([HOME, SUB]), "team:b")
    expect(count(log, "to ")).toBe(0)
  })

  test("the review: a ring of three whose next model is the agent's own, which is down: it goes past it to the one that works", async () => {
    await after(1)
    const THIRD = "c/three"
    await set({ model: SUB, substitute: THIRD })
    await set({ model: THIRD, substitute: HOME })
    await set({ model: HOME, down: true })
    await fails()
    expect(await plays(3, new Set([HOME, SUB]))).toEqual([
      `to ${SUB}`,
      "failed",
      `to ${THIRD}`,
      "worked",
    ])
    // the second one works again, and the third fails
    await set({ model: SUB, down: false })
    await fails()
    expect(await plays(3, new Set([HOME, THIRD]))).toEqual([
      `to ${SUB}`,
      "worked",
    ])
    expect(await marked()).toEqual([THIRD, HOME].sort())
  })

  test("the review: a ring of three, the third fails while the agent's own model and the second one are up: it goes home, not past it", async () => {
    await after(1)
    const THIRD = "c/three"
    await set({ model: SUB, substitute: THIRD })
    await set({ model: THIRD, substitute: HOME })
    await fails()
    expect(await plays(3, new Set([HOME, SUB]))).toContain(`to ${THIRD}`)
    await set({ model: SUB, down: false })
    await set({ model: HOME, down: false })
    await fails()
    expect(await plays(3, new Set([THIRD]))).toEqual([`to ${HOME}`, "worked"])
    expect((await agent()).home_model).toBeUndefined()
  })

  // team:b, whose own model is SUB, tries HOME, which was marked down more
  // than half an hour ago: it is asked, and the plugin says yes.
  async function tries() {
    await joins("team:b", { model: SUB })
    await after(1)
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_return": "0s" } },
    })
    await succeeds("team:a", { model: SUB })
    t.clock.advance(31 * MIN)
    await fails("team:b")
    expect(await moves(BACK)).toBe(HOME)
    expect(await agent("team:b")).toMatchObject({
      model: HOME,
      home_model: SUB,
    })
  }

  test("the second review: a try whose turn fails for a reason that says nothing of the model: the agent is home at once all the same, and works there", async () => {
    for (const error of [
      "provider.invalid-request",
      "provider.no-route",
      "provider.unknown",
    ]) {
      await t.stop()
      t = await testServer()
      await owner("PATCH", "/v1/settings", {
        server: { "agent.min_interval": "1s", "agent.fallback_unknown": "off" },
      })
      await hello(t, HOST, { plugin: { version: "1.5.0-build150" } })
      await joins("team:a")
      await set({ model: HOME, substitute: SUB, shift: 1 })
      await set({ model: SUB, substitute: HOME })
      await tries()
      await fails("team:b", error)
      const log = await plays(5, new Set(), "team:b")
      expect(log, error).toEqual([`to ${SUB}`, "worked"])
      const now = await agent("team:b")
      expect(now.model, error).toBe(SUB)
      expect(now.home_model, error).toBeUndefined()
      expect(now.error, error).toBeUndefined()
    }
  })

  test("the second review: the owner removes the tried model's row in the middle of a try: the agent is home at once when it fails there", async () => {
    await tries()
    await set({ model: HOME, remove: true })
    await fails("team:b")
    // (team:a goes home too: without a row its model is not down)
    expect((await plays(3, new Set([HOME]), "team:b")).sort()).toEqual(
      [`to ${SUB}`, `to ${HOME}`, "worked"].sort(),
    )
    const now = await agent("team:b")
    expect(now.model).toBe(SUB)
    expect(now.home_model).toBeUndefined()
    expect(now.error).toBeUndefined()
  })

  test("the second review: a ring of three, all down for two days: the moves get fewer, and are not one lap every half hour", async () => {
    await after(1)
    const THIRD = "c/three"
    await set({ model: SUB, substitute: THIRD })
    await set({ model: THIRD, substitute: HOME })
    const broken = new Set([HOME, SUB, THIRD])
    await fails()
    const first = count(await plays(DAY, broken), "to ")
    const second = count(await plays(DAY, broken), "to ")
    expect(first).toBeLessThan(70)
    expect(second).toBeLessThan(first)
  }, 120_000)

  test("the second review: a try that fails: the owner is told that no model is left; one that works: what the agents go on with", async () => {
    await tries()
    const mine = async () =>
      (await owner("GET", "/v1/inbox")).body.items.find((i: any) =>
        i.title.startsWith(`Model ${SUB} is down`),
      )
    expect((await mine()).title).toBe(NONE_LEFT)
    // it works there
    await succeeds("team:b", { model: HOME })
    expect(await marked()).toEqual([SUB])
    const now = await mine()
    expect(now.title).toBe(
      `Model ${SUB} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${HOME}`,
    )
    expect(now.body).toContain("moves when a turn of its own fails")
    expect(now.body).not.toContain("is marked down there too")
  })

  test("the owner's marks tell the same: Mark Up of the other model rewords the alert; Mark Down of it does not", async () => {
    await away()
    await failsThere(3)
    expect(await alerts()).toContain(NONE_LEFT)
    await set({ model: HOME, down: true })
    expect(await alerts()).toEqual([NONE_LEFT])
    await set({ model: HOME, down: false })
    expect(await alerts()).toEqual([
      `Model ${SUB} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${HOME}`,
    ])
  })

  test("the third review: rows changed while both are down: the alerts name the new substitute, in the title and in the body, and say that none is left only while it is true", async () => {
    await away()
    await failsThere(3)
    const texts = async () =>
      (await owner("GET", "/v1/inbox")).body.items
        .filter((i: any) => i.title.startsWith("Model "))
        .map((i: any) => [i.title, i.body])
    const said = async (title: string, body: string) => {
      const found = (await texts()).find(([x]: string[]) => x === title)
      expect(found, title).toBeDefined()
      expect(found[1]).toContain(body)
      // one of the two, once
      expect(
        found[1].match(/Each agent on it on|Its substitute \S+ is marked/g),
      ).toHaveLength(1)
    }
    await said(NONE_LEFT, `Its substitute ${HOME} is marked down there too`)
    // the row's new substitute is not down
    await set({ model: SUB, substitute: "d/four" })
    const goes = (to: string) =>
      `Model ${SUB} is down on m (${INTERNAL}): its agents there go on ` +
      `with ${to}`
    await said(goes("d/four"), "moves when a turn of its own fails")
    // and another one: the name follows
    await set({ model: SUB, substitute: "e/$&five" })
    await said(goes("e/$&five"), "moves when a turn of its own fails")
    // the other alert named SUB all the while
    expect((await alerts()).sort()).toEqual([
      goes("e/$&five"),
      `Model ${HOME} is down on m (${INTERNAL}): its agents there go on ` +
        `with ${SUB}`,
    ])
  })

  test("the third review: a longer ring that grows shorter, all of it down: the alert keeps saying that none is left, with the new substitute's name", async () => {
    const THIRD = "c/three"
    await set({ model: SUB, substitute: THIRD })
    await set({ model: THIRD, substitute: HOME })
    await set({ model: THIRD, down: true })
    await away()
    await failsThere(3)
    expect(await alerts()).toContain(NONE_LEFT)
    await set({ model: SUB, substitute: HOME })
    expect(await alerts()).toContain(NONE_LEFT)
    const item = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.title === NONE_LEFT,
    )
    expect(item.body).toContain(`Its substitute ${HOME} is marked down`)
  })

  test("the third review: the way home after a try is refused, or its question is lost: it is asked again, whatever the turn failed with", async () => {
    for (const how of ["refused", "lost"]) {
      if (how === "lost") {
        await t.stop()
        t = await testServer()
        await owner("PATCH", "/v1/settings", {
          server: { "agent.min_interval": "1s", "agent.retry_interval": "1m" },
        })
        await hello(t, HOST, { plugin: { version: "1.5.0-build150" } })
        await joins("team:a")
        await set({ model: HOME, substitute: SUB, shift: 1 })
        await set({ model: SUB, substitute: HOME })
      }
      await tries()
      await fails("team:b", "provider.invalid-request")
      const [back] = await sent()
      expect(back.payload.model, how).toBe(SUB)
      if (how === "refused")
        await ack(t, HOST, back.id, { changed: false, why: "no list" })
      else
        t.server.db.query("DELETE FROM instructions WHERE id = ?").run(back.id)
      const log = await plays(15, new Set(), "team:b")
      expect(log, how).toEqual([`to ${SUB}`, "worked"])
      expect((await agent("team:b")).home_model, how).toBeUndefined()
    }
  })

  test("the third review: a ring of three, a second try right after the first: home at once from there too, whatever it failed with", async () => {
    await after(1)
    const THIRD = "c/three"
    await set({ model: SUB, substitute: THIRD })
    await set({ model: THIRD, substitute: HOME })
    SESSION["team:c"] = "ses_c"
    // (at rest on the other two, which keeps their marks)
    await joins("team:b", { model: SUB })
    await joins("team:c", { model: THIRD })
    for (const model of [HOME, THIRD])
      t.server.db
        .query(
          "INSERT INTO fallback_down (model, machine, since, error, alert) " +
            "VALUES (?, 'm', ?, ?, NULL)",
        )
        .run(model, t.clock.now(), INTERNAL)
    t.clock.advance(31 * MIN)
    await fails("team:b")
    expect(await moves({ ...BACK, model: THIRD })).toBe(THIRD)
    await fails("team:b")
    expect(await moves(BACK)).toBe(HOME)
    await fails("team:b", "provider.invalid-request")
    expect(await plays(3, new Set([HOME, THIRD]), "team:b")).toEqual([
      `to ${SUB}`,
      "worked",
    ])
  })

  test("a model that worked and was marked down again is tried after half an hour again, not after the wait of the tries before", async () => {
    await tries()
    await fails("team:b")
    expect(await moves({ ...THERE, effort: "high" })).toBe(SUB)
    // (team:c is on HOME: a turn of it works there, and then three fail)
    SESSION["team:c"] = "ses_c"
    await joins("team:c", { model: HOME })
    expect(await marked()).toEqual([SUB])
    await owner("PATCH", "/v1/settings", {
      agents: { "team:c": { "agent.fallback": "on" } },
    })
    await fails("team:c")
    expect(await marked()).toEqual([SUB, HOME].sort())
    // (both of the ring are down; team:b fails on)
    const log = await plays(29, new Set([HOME, SUB]), "team:b")
    expect(count(log, "to ")).toBe(0)
    const more = await plays(4, new Set([HOME, SUB]), "team:b")
    expect(count(more, `to ${HOME}`)).toBeGreaterThan(0)
  })

  test("the review: no ring, but the rows changed while the agent is away, and lead by its own model, which is down: it goes on past it, as in 1.6.11", async () => {
    await after(1)
    await set({ model: SUB, remove: true })
    await set({ model: HOME, down: true })
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    await set({ model: HOME, substitute: "c/three" })
    await set({ model: SUB, substitute: HOME })
    await fails()
    expect(await plays(3, new Set([HOME, SUB]))).toEqual([
      "to c/three",
      "worked",
    ])
    expect(await agent()).toMatchObject({
      model: "c/three",
      home_model: HOME,
    })
  })

  test("the second review: an own model outside the ring is tried too, when only it works again", async () => {
    await after(1)
    await set({ model: "c/one", substitute: HOME })
    await succeeds("team:a", { model: "c/one" })
    const broken = new Set(["c/one", HOME, SUB])
    await fails()
    await plays(60, broken)
    broken.delete("c/one")
    const log = await plays(9 * 60, broken)
    expect(log.at(-1)).toBe("worked")
    const now = await agent()
    expect(now).toMatchObject({ model: "c/one" })
    expect(now.home_model).toBeUndefined()
  }, 60_000)

  test("the review: a ring that the agent's own model leads into, after an outage of all three: it finds the one that works, and then its home", async () => {
    await after(1)
    await set({ model: "c/one", substitute: HOME })
    await succeeds("team:a", { model: "c/one" })
    const broken = new Set(["c/one", HOME, SUB])
    await fails()
    await plays(60, broken)
    broken.delete("c/one")
    broken.delete(HOME)
    const log = await plays(9 * 60, broken)
    expect(count(log, "worked")).toBe(1)
    expect((await agent()).error).toBeUndefined()
    // (its last turn worked there; at home again it rests)
    expect((await agent()).model).toBe("c/one")
  }, 60_000)

  test("the review: agent.retry_attempts stops the retries in a ring too, with one alert", async () => {
    await after(1, { "agent.retry_attempts": 3 })
    await fails()
    const log = await plays(DAY, new Set([HOME, SUB]))
    expect(count(log, "failed")).toBeLessThan(5)
    expect((await kinds("retry.exhausted")).length).toBe(1)
    expect(
      (await alerts()).filter((x: string) => x.includes("still fail after")),
    ).toHaveLength(1)
  }, 60_000)

  test("the review: no try once the retries have run out", async () => {
    await joins("team:b", { model: SUB })
    await after(1, {
      "agent.retry_attempts": 3,
      "agent.retry_interval": "11m",
    })
    await fails()
    expect(await moves(THERE)).toBe(SUB)
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.fallback_return": "0s" } },
    })
    await succeeds("team:a", { model: SUB })
    // it fails at 0, 11, 22 and 33 minutes: the last one comes after the
    // half hour, with no retry left
    await fails("team:b")
    const log = await plays(DAY, new Set([HOME, SUB]), "team:b")
    expect(log).toEqual(["failed", "failed", "failed"])
    expect((await kinds("retry.exhausted")).length).toBe(1)
  }, 60_000)

  test("the review: a bad request after a provider's failure is not retried, at home neither", async () => {
    await away()
    await fails()
    await retried()
    await fails("team:a", "provider.invalid-request")
    expect(await plays(60, new Set([HOME, SUB]))).toEqual([])
    expect(await agent()).toMatchObject({ model: SUB, home_model: HOME })
  })
})

/*
 * 1.6.12. The owner, 2026-12-25: "yes", to "Count a used-up budget as a
 * reason to fall back". A gateway answers HTTP 422 with this text; that
 * OpenCode calls it a bad request was measured (2.4.5).
 */
describe("a used-up budget (1.6.12)", () => {
  const BAD = "provider.invalid-request"
  const QUOTA = "provider.quota"
  const BUDGET =
    "Budget has been exceeded! Current cost: 10044.24, Max budget: 10000.0"
  const refused = (id = "team:a", message = BUDGET) =>
    report(t, HOST, [
      { type: "turn.started", session: SESSION[id] },
      {
        type: "turn.ended",
        session: SESSION[id],
        outcome: "failed",
        error: BAD,
        error_message: message,
      },
    ])

  test("it counts as the provider failing: after agent.fallback_after such turns in a row the agent goes on with the substitute, and the model is down; another agent moves at its first one, with no alert of its own", async () => {
    await refused()
    expect(types(await sent())).toEqual([])
    expect(await retried()).toContain(`Your last turn failed: ${QUOTA}`)
    await refused()
    // (its waits double)
    t.clock.advance(MIN)
    expect(await sent()).toEqual([])
    await retried()
    await refused()
    const ask = await sent()
    expect(types(ask)).toEqual(["model"])
    expect(ask[0].payload).toMatchObject({ model: SUB, effort: "xhigh" })
    await ack(t, HOST, ask[0].id, {
      changed: true,
      model: SUB,
      effort: "xhigh",
    })
    const retry = await sent()
    expect(retry[0].payload.text).toContain(
      `your turns failed 3 times in a row on ${HOME} (${QUOTA})`,
    )
    await ack(t, HOST, retry[0].id, { ok: true })
    await succeeds("team:a", { model: SUB, effort: "xhigh" })
    const DOWN =
      `Model ${HOME} is down on m (${QUOTA}): its agents there go on ` +
      `with ${SUB}`
    expect(await alerts()).toEqual([DOWN])
    const item = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.title === DOWN,
    )
    expect(item.body).toContain(`OpenCode said:\n\n    ${BUDGET}`)
    await joins("team:b")
    // (its turn worked there, which marks the model up)
    await set({ model: HOME, down: true })
    await refused("team:b")
    expect(await asks()).toEqual(["model"])
    expect(await alerts()).toEqual([])
  })

  test("a bad request that is none stays one: not retried, not counted", async () => {
    for (const text of [
      "`max_tokens` must be greater than `thinking.budget_tokens`",
      "Unknown model: opus",
    ]) {
      await refused("team:a", text)
      expect((await agent()).error).toMatchObject({
        type: BAD,
        retryable: false,
        next_retry: null,
      })
      t.clock.advance(10 * MIN)
      expect(await sent()).toEqual([])
    }
    expect((await agent()).model).toBe(HOME)
  })
})
