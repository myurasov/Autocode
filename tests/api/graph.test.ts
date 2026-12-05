/*
 * The Graph tab's data over the API (1.4.0; the owner, 2026-12-05: "a tab
 * that will show a diagram of how agents are \"connected\" to each other
 * through messages. it should also have filter and unregistered tick and
 * Days field", then "add an option to set circle sizes based on cost in x
 * days, outgoinjg messages, incloming messages, all messages"). GET
 * /v1/graph?days=N answers, for the admin alone, who wrote to whom in the
 * period: the ends (agents, the owner, agents of linked servers, IDs not
 * registered now), each with what it sent, received and spent, and one link
 * for two ends with the count each way. Guarded here: every copy of a send
 * counts once; the period is the server's days, not UTC's; Autocode's own
 * notices are no messages; a registered agent without messages is an end; an
 * agent that unregistered keeps its messages; the spend is the period's,
 * its runs' in it; and only the admin reads it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  ack,
  call,
  FakeClock,
  hello,
  instructions,
  registered,
  report,
  sessionToken,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
// team:a, team:b and other:c, all on machine-a
let a: string
let b: string
let c: string
const HOST = "machine-a:1"
const HOUR = 3_600_000
const DAY = 24 * HOUR

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const send = async (token: string, to: string, text = "Hello.") => {
  const res = await as(token, "POST", "/v1/messages", { to, text })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return res
}
const graph = async (q = "") => {
  const res = await owner("GET", `/v1/graph${q}`)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body
}
const end = (view: any, id: string) => view.ends.find((e: any) => e.id === id)
const step = (session: string, usd: number) =>
  report(t, HOST, [{ type: "cost", session, usd, context: 1000 }])

async function start(server: TestServer) {
  t = server
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
    },
  })
  await hello(t, HOST)
  a = await registered(t, HOST, "ses_a", "team:a")
  b = await registered(t, HOST, "ses_b", "team:b")
  c = await registered(t, HOST, "ses_c", "other:c")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
}

beforeEach(async () => start(await testServer()))
afterEach(() => t.stop())

describe("who wrote to whom", () => {
  test("one link for two ends with the count each way; every copy of a send counts once; the ends' own counts", async () => {
    await send(a, "team:b")
    await send(a, "team:b")
    await send(b, "team:a")
    // a pattern: one copy for each agent it names, never the sender's own
    await send(a, "*")
    // a list
    await send(c, "team:a,team:b")
    await send(a, "owner")
    expect(
      (await owner("POST", "/v1/messages", { to: "team:a", text: "Go on." }))
        .status,
    ).toBe(201)
    const view = await graph()
    // a link's ends in the order of their IDs
    expect(view.links).toEqual([
      { a: "other:c", b: "team:a", ab: 1, ba: 1 },
      { a: "other:c", b: "team:b", ab: 1, ba: 0 },
      { a: "owner", b: "team:a", ab: 1, ba: 1 },
      { a: "team:a", b: "team:b", ab: 3, ba: 1 },
    ])
    expect(view.ends).toEqual([
      {
        id: "other:c",
        kind: "agent",
        registered: true,
        machine: "machine-a",
        sent: 2,
        received: 1,
        usd: 0,
      },
      // the owner: registered, on no machine, no spend counted
      {
        id: "owner",
        kind: "owner",
        registered: true,
        machine: null,
        sent: 1,
        received: 1,
        usd: null,
      },
      {
        id: "team:a",
        kind: "agent",
        registered: true,
        machine: "machine-a",
        sent: 5,
        received: 3,
        usd: 0,
      },
      {
        id: "team:b",
        kind: "agent",
        registered: true,
        machine: "machine-a",
        sent: 1,
        received: 4,
        usd: 0,
      },
    ])
    // the first parts of the IDs, for the page's colours; the owner has
    // its own
    expect(view.groups).toEqual(["other", "team"])
  })

  test("a registered agent that wrote nothing is an end too; the owner without a message is none", async () => {
    await send(a, "team:b")
    const view = await graph()
    expect(view.ends.map((e: any) => e.id)).toEqual([
      "other:c",
      "team:a",
      "team:b",
    ])
    expect(end(view, "other:c")).toMatchObject({ sent: 0, received: 0 })
    expect(view.links).toEqual([{ a: "team:a", b: "team:b", ab: 1, ba: 0 }])
  })

  test("Autocode's own notices are no messages: the sender autocode is no end and makes no link", async () => {
    await send(a, "team:b")
    // team:b waits for a lock team:a holds: freed, Autocode tells team:b
    const ttl = { ttl: "10m" }
    expect((await as(a, "POST", "/v1/locks/gpu/acquire", ttl)).status).toBe(200)
    await as(b, "POST", "/v1/locks/gpu/acquire", ttl)
    expect((await as(a, "POST", "/v1/locks/gpu/release", {})).status).toBe(200)
    expect(
      t.server.db
        .query(
          "SELECT COUNT(*) AS n FROM messages WHERE from_id = 'autocode' " +
            "AND to_id = 'team:b'",
        )
        .get(),
    ).toEqual({ n: 1 })
    const view = await graph()
    expect(end(view, "autocode")).toBeUndefined()
    expect(view.links).toEqual([{ a: "team:a", b: "team:b", ab: 1, ba: 0 }])
    expect(end(view, "team:b")).toMatchObject({ sent: 0, received: 1 })
    expect(view.groups).toEqual(["other", "team"])
  })

  test("an agent that unregistered keeps its messages: an end that is not registered, on no machine", async () => {
    await send(b, "team:a")
    await send(a, "team:b")
    expect((await as(b, "DELETE", "/v1/me")).status).toBe(200)
    const view = await graph()
    expect(end(view, "team:b")).toEqual({
      id: "team:b",
      kind: "agent",
      registered: false,
      machine: null,
      sent: 1,
      received: 1,
      usd: 0,
    })
    expect(view.links).toEqual([{ a: "team:a", b: "team:b", ab: 1, ba: 1 }])
    // one that unregistered and wrote nothing is gone
    expect((await as(c, "DELETE", "/v1/me")).status).toBe(200)
    expect((await graph()).ends.map((e: any) => e.id)).toEqual([
      "team:a",
      "team:b",
    ])
    // and so is its group: nothing is left of it
    expect((await graph()).groups).toEqual(["team"])
  })

  test("an empty server: no ends, no links, no first day", async () => {
    await t.stop()
    t = await testServer()
    expect(await graph()).toEqual({
      from: null,
      to: "2026-10-28",
      days: null,
      groups: [],
      ends: [],
      links: [],
    })
  })
})

describe("the period", () => {
  // The fake clock starts at 2026-10-28 05:00 in Los Angeles (12:00 UTC).
  test("?days=N is the last N of the server's days, today included: a message late yesterday there is out, though it is today's in UTC", async () => {
    // 23:30 on the 28th in Los Angeles, 06:30 on the 29th in UTC
    t.clock.advance(18.5 * HOUR)
    await send(a, "team:b")
    // 00:30 on the 29th in Los Angeles
    t.clock.advance(HOUR)
    await send(b, "team:a")
    await send(b, "other:c")
    const today = await graph("?days=1")
    expect(today).toMatchObject({
      from: "2026-10-29",
      to: "2026-10-29",
      days: 1,
    })
    expect(today.links).toEqual([
      { a: "other:c", b: "team:b", ab: 0, ba: 1 },
      { a: "team:a", b: "team:b", ab: 0, ba: 1 },
    ])
    expect(end(today, "team:a")).toMatchObject({ sent: 0, received: 1 })
    expect(end(today, "team:b")).toMatchObject({ sent: 2, received: 0 })
    const two = await graph("?days=2")
    expect(two).toMatchObject({ from: "2026-10-28", to: "2026-10-29", days: 2 })
    expect(two.links).toEqual([
      { a: "other:c", b: "team:b", ab: 0, ba: 1 },
      { a: "team:a", b: "team:b", ab: 1, ba: 1 },
    ])
    // all time: from the day of the first message kept
    const all = await graph()
    expect(all).toMatchObject({ from: "2026-10-28", to: "2026-10-29" })
    expect(all.days).toBeNull()
    expect(all.links).toEqual(two.links)
    // seven times 24 hours later it is 23:30 on November 4 there (the
    // clocks went back an hour on the 1st): nothing is left of the last 3
    // days but the registered agents
    t.clock.advance(7 * DAY)
    const late = await graph("?days=3")
    expect(late).toMatchObject({ from: "2026-11-02", to: "2026-11-04" })
    expect(late.links).toEqual([])
    expect(late.ends.map((e: any) => [e.id, e.sent, e.received])).toEqual([
      ["other:c", 0, 0],
      ["team:a", 0, 0],
      ["team:b", 0, 0],
    ])
    // the groups are those of all the messages kept: a colour stays as the
    // period changes
    expect(late.groups).toEqual(["other", "team"])
  })

  test("an ID that is not registered now is an end only with a message in the period", async () => {
    await send(b, "team:a")
    expect((await as(b, "DELETE", "/v1/me")).status).toBe(200)
    t.clock.advance(2 * DAY)
    expect((await graph("?days=1")).ends.map((e: any) => e.id)).toEqual([
      "other:c",
      "team:a",
    ])
    expect((await graph("?days=3")).ends.map((e: any) => e.id)).toEqual([
      "other:c",
      "team:a",
      "team:b",
    ])
  })

  test("days must be a whole number from 1", async () => {
    for (const bad of ["0", "-1", "1.5", "week", "1e2"]) {
      const res = await owner("GET", `/v1/graph?days=${bad}`)
      expect(res.status, bad).toBe(400)
      expect(res.body.error.code, bad).toBe("bad_request")
    }
  })
})

describe("what an end spent", () => {
  test("an agent's spend over the period, as the Costs tab's total has it; none for the owner", async () => {
    await send(a, "owner")
    await step("ses_a", 0.25)
    t.clock.advance(DAY)
    await step("ses_a", 0.5)
    await step("ses_b", 0.125)
    const all = await graph()
    expect(end(all, "team:a").usd).toBe(0.75)
    expect(end(all, "team:b").usd).toBe(0.125)
    expect(end(all, "other:c").usd).toBe(0)
    expect(end(all, "owner").usd).toBeNull()
    const today = await graph("?days=1")
    expect(end(today, "team:a").usd).toBe(0.5)
    expect(end(today, "team:b").usd).toBe(0.125)
    // the same numbers as the Costs tab's
    const costs = (await owner("GET", "/v1/costs?days=1")).body.agents
    expect(costs.find((x: any) => x.agent === "team:a").total_usd).toBe(0.5)
  })

  test("the runs an agent paid for are in its spend, and a run that wrote nothing is no end", async () => {
    await send(a, "team:b")
    expect(
      (
        await owner("PUT", "/v1/jobs/mail", {
          host: HOST,
          model: "fake/main",
          prompt: "Summarize the mail.",
          trigger: "fire-only",
        })
      ).status,
    ).toBeLessThan(300)
    const run = (await as(a, "POST", "/v1/jobs/mail/run", {})).body.run
    // the spawn, then the prompt: each answered as the plugin does
    for (let i = 0; i < 2; i++) {
      t.server.tick()
      for (const x of await instructions(t, HOST))
        await ack(
          t,
          HOST,
          x.id,
          x.type === "spawn" ? { session: "ses_run" } : { ok: true },
        )
    }
    await sessionToken(t, HOST, "ses_run")
    await step("ses_a", 0.25)
    await step("ses_run", 0.5)
    // the run is registered while it runs
    const listed = (await owner("GET", "/v1/agents")).body.agents
    expect(listed.map((x: any) => x.id)).toContain(run.id)
    const view = await graph()
    expect(end(view, run.id)).toBeUndefined()
    expect(end(view, "team:a").usd).toBe(0.75)
    expect(view.groups).toEqual(["other", "team"])
  })

  /*
   * The review of 1.4.0: a run that wrote a message is an end, and what it
   * spends is filed under whom it runs for. Its own spend was 0, so with
   * Size Cost the page wrote "$0.00" under a run that had cost half a
   * dollar. The server counts no spend under a run's own ID: null, as for
   * the owner.
   */
  test("a run that wrote a message is an end with no spend of its own (null, not 0): its steps are in its starter's spend; so it stays once the run has ended", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      prompt: "Summarize the mail.",
      trigger: "fire-only",
    })
    const run = (await as(a, "POST", "/v1/jobs/mail/run", {})).body.run
    for (let i = 0; i < 2; i++) {
      t.server.tick()
      for (const x of await instructions(t, HOST))
        await ack(
          t,
          HOST,
          x.id,
          x.type === "spawn" ? { session: "ses_run" } : { ok: true },
        )
    }
    const token = await sessionToken(t, HOST, "ses_run")
    await step("ses_run", 0.5)
    await send(token, "team:b", "Three letters, none urgent.")
    const running = await graph()
    expect(end(running, run.id)).toEqual({
      id: run.id,
      kind: "agent",
      registered: true,
      machine: "machine-a",
      sent: 1,
      received: 0,
      usd: null,
    })
    expect(end(running, "team:a").usd).toBe(0.5)
    expect(end(running, "team:b")).toMatchObject({ received: 1, usd: 0 })
    // the same over a period
    expect(end(await graph("?days=1"), run.id).usd).toBeNull()
    // ended: the run is registered no more, and has no spend as before
    expect(
      (await as(token, "POST", "/v1/me/finish", { result: "Done." })).status,
    ).toBe(200)
    const ended = await graph()
    expect(end(ended, run.id)).toEqual({
      id: run.id,
      kind: "agent",
      registered: false,
      machine: null,
      sent: 1,
      received: 0,
      usd: null,
    })
    expect(end(ended, "team:a").usd).toBe(0.5)
  })
})

describe("an agent of a linked server", () => {
  test("its end is SERVER/AGENT: remote, on its server, no spend counted; on its own server the sender is the remote one", async () => {
    const TOKEN = `acl_${"L".repeat(43)}`
    await t.stop()
    const clock = new FakeClock()
    const A = await testServer({ id: "ci-a", clock })
    const B = await testServer({ id: "ci-b", clock })
    try {
      await start(B)
      await start(A)
      for (const [x, server, url] of [
        [A, "ci-b", B.url],
        [B, "ci-a", A.url],
      ] as const)
        expect(
          (
            await call(x.url, x.admin, "POST", "/v1/links", {
              server,
              url,
              token: TOKEN,
            })
          ).status,
        ).toBe(201)
      await send(a, "ci-b/team:b")
      await send(a, "team:b")
      const here = await graph()
      expect(end(here, "ci-b/team:b")).toEqual({
        id: "ci-b/team:b",
        kind: "remote",
        registered: false,
        machine: "ci-b",
        sent: 0,
        received: 1,
        usd: null,
      })
      expect(here.links).toEqual([
        { a: "ci-b/team:b", b: "team:a", ab: 0, ba: 1 },
        { a: "team:a", b: "team:b", ab: 1, ba: 0 },
      ])
      // a remote agent's group is its own first part, behind its server
      expect(here.groups).toEqual(["other", "team"])
      t = B
      const there = await graph()
      expect(end(there, "ci-a/team:a")).toMatchObject({
        kind: "remote",
        machine: "ci-a",
        sent: 1,
        received: 0,
        usd: null,
      })
      expect(there.links).toEqual([
        { a: "ci-a/team:a", b: "team:b", ab: 1, ba: 0 },
      ])
    } finally {
      t = A
      await B.stop()
    }
  })
})

describe("who may read it", () => {
  test("the admin alone: the consumer and an agent are refused (403), no token is 401", async () => {
    expect((await owner("GET", "/v1/graph")).status).toBe(200)
    const consumer = await call(t.url, t.consumer, "GET", "/v1/graph")
    expect(consumer.status).toBe(403)
    expect(consumer.body.error.code).toBe("forbidden")
    expect((await as(a, "GET", "/v1/graph")).status).toBe(403)
    expect((await call(t.url, undefined, "GET", "/v1/graph")).status).toBe(401)
  })
})
