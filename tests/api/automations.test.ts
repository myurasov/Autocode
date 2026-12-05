/*
 * OpenCode's automations are off for an agent (1.4.0): the server's part.
 * When an agent is paused (the owner, Stop All, its daily cap) the server
 * tells the plugin of the agent's machine, which pauses the automations
 * aimed at the agent's session; what the plugin paused, then or at the
 * registration, it reports, and History keeps it (agent.automations).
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

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const agent = async (id = "team:a") =>
  (await owner("GET", `/v1/agents/${id}`)).body.agent
const told = async () =>
  (await instructions(t, HOST))
    .filter((i: any) => i.type === "automations")
    .map((i: any) => i.payload)
const kept = async () =>
  (await owner("GET", "/v1/history?kind=agent.automations")).body.history
    .map((h: any) => [h.agent, h.session, h.data])
    .reverse()

beforeEach(async () => {
  t = await testServer()
  await hello(t, HOST)
  await registered(t, HOST, "ses_a", "team:a")
  await registered(t, HOST, "ses_b", "team:b")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("a paused agent's machine is told to pause its automations", () => {
  test("the owner's pause", async () => {
    expect((await owner("POST", "/v1/agents/team:a/pause")).status).toBe(200)
    expect(await told()).toEqual([{ session: "ses_a" }])
    // a pause of one that is paused already tells nothing anew
    expect((await owner("POST", "/v1/agents/team:a/pause")).status).toBe(200)
    expect(await told()).toEqual([])
    // a resume tells nothing: Autocode never resumes an automation
    expect((await owner("POST", "/v1/agents/team:a/resume")).status).toBe(200)
    expect(await told()).toEqual([])
  })

  test("Stop All: every agent it pauses", async () => {
    expect((await owner("POST", "/v1/stop-all")).status).toBe(200)
    expect(
      (await told()).sort((a, b) => a.session.localeCompare(b.session)),
    ).toEqual([{ session: "ses_a" }, { session: "ses_b" }])
  })

  test("the daily cap's pause", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.daily_usd": 1 } },
    })
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    // the step that passes the cap; the pause comes when its turn ends
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      {
        type: "cost",
        session: "ses_a",
        usd: 1.5,
        context: 1000,
        limit: 200_000,
        model: "fake/main",
        step: "st_1",
      },
    ])
    expect(await told()).toEqual([])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    expect(await agent()).toMatchObject({ status: "paused", paused: "cap" })
    expect(await told()).toEqual([{ session: "ses_a" }])
  })

  test("an instruction the machine does not fetch in an hour is dropped", async () => {
    await owner("POST", "/v1/agents/team:a/pause")
    t.clock.advance(61 * 60_000)
    expect(await told()).toEqual([])
  })
})

describe("what the plugin paused is kept in History", () => {
  test("at a registration and at a pause, with the automations' names", async () => {
    await report(t, HOST, [
      {
        type: "automations.paused",
        session: "ses_a",
        why: "registration",
        automations: [
          { id: "aut_1", name: "nightly" },
          { id: "aut_2", name: "hourly" },
        ],
      },
    ])
    await report(t, HOST, [
      {
        type: "automations.paused",
        session: "ses_b",
        why: "pause",
        automations: [{ id: "aut_3", name: "from outside" }],
      },
    ])
    expect(await kept()).toEqual([
      [
        "team:a",
        "ses_a",
        {
          why: "registration",
          automations: [
            { id: "aut_1", name: "nightly" },
            { id: "aut_2", name: "hourly" },
          ],
        },
      ],
      [
        "team:b",
        "ses_b",
        { why: "pause", automations: [{ id: "aut_3", name: "from outside" }] },
      ],
    ])
  })

  test("a report with nothing in it, of no agent's session, or of another shape is dropped", async () => {
    await sessionToken(t, HOST, "ses_plain")
    const res = await report(t, HOST, [
      { type: "automations.paused", session: "ses_a", automations: [] },
      {
        type: "automations.paused",
        session: "ses_plain",
        why: "registration",
        automations: [{ id: "aut_9", name: "x" }],
      },
      { type: "automations.paused", session: "ses_a", automations: "all" },
      {
        type: "automations.paused",
        session: "ses_a",
        why: "something else",
        automations: [{ id: 7 }, { id: "aut_4", name: "kept" }, null],
      },
    ])
    expect(res.status).toBe(200)
    // what is not an automation's ID and name goes; another reason reads
    // as a pause
    expect(await kept()).toEqual([
      [
        "team:a",
        "ses_a",
        { why: "pause", automations: [{ id: "aut_4", name: "kept" }] },
      ],
    ])
  })
})
