/*
 * A short rate limit waits (1.10.0; the owner, 2026-12-31: "1 yes", to "at a
 * short rate limit, an agent waits and tries again, and moves to another
 * provider only if that lasts about 10 minutes"). That day 23 sessions left a
 * model that was over its tokens per minute ("Retry after 1 s"), some at
 * their first failure. The server's part, with the plugin played over its
 * channel.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { namedWait, pause } from "../../server/src/rate-limit.ts"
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
const SEC = 1000
const MIN = 60_000
const HOME = "gw/opus"
const SUB = "direct/opus"
const LIMIT = "provider.rate-limit"
const SHORT =
  "Rate limit exceeded: opus is over its 10,000,000 tokens per minute limit. " +
  "Retry after 1 s, or ask your org admin to raise the limit."

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const settings = (server: Record<string, unknown>) =>
  owner("PATCH", "/v1/settings", { server })
// (the plugin's answer to a move is taken at a tick)
const down = async () => {
  t.server.tick()
  return (await owner("GET", "/v1/fallbacks")).body.fallbacks[0].down
}
const session = (id: string) => `ses_${id.slice(-1)}`
const fails = (id = "team:a", error = LIMIT, message: string | null = SHORT) =>
  report(t, HOST, [
    { type: "turn.started", session: session(id) },
    {
      type: "turn.ended",
      session: session(id),
      outcome: "failed",
      error,
      ...(message ? { error_message: message } : {}),
    },
  ])
const succeeds = (id = "team:a", model = HOME) =>
  report(t, HOST, [
    { type: "turn.started", session: session(id) },
    {
      type: "cost",
      session: session(id),
      usd: 0.01,
      context: 1000,
      limit: 200_000,
      model,
      effort: "high",
      step: `st_${Math.random()}`,
    },
    { type: "turn.ended", session: session(id), outcome: "succeeded" },
  ])
// Second by second, until the machine is sent something (acked): what it
// was, for which session, and after how long.
async function next(most = 15 * MIN) {
  for (let s = 0; s <= most; s += SEC) {
    t.server.tick()
    const [i] = await instructions(t, HOST)
    if (i) {
      await ack(
        t,
        HOST,
        i.id,
        i.type === "model"
          ? { changed: true, model: i.payload.model, effort: "high" }
          : { ok: true },
      )
      return { type: i.type as string, payload: i.payload, after: s }
    }
    t.clock.advance(SEC)
  }
  return null
}
async function joins(id: string) {
  await registered(t, HOST, session(id), id)
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await succeeds(id)
}

async function fresh() {
  t = await testServer()
  await settings({
    "agent.min_interval": "1s",
    "agent.retry_interval": "1m",
  })
  await hello(t, HOST, { plugin: { version: "1.10.0" } })
  await joins("team:a")
  await owner("POST", "/v1/fallbacks", { model: HOME, substitute: SUB })
}
beforeEach(fresh)
afterEach(() => t.stop())

describe("a short rate limit", () => {
  test("the agent stays and is retried, and moves only once it has lasted agent.rate_limit_wait", async () => {
    const t0 = t.clock.now()
    let retries = 0
    for (;;) {
      await fails()
      const n = await next()
      if (n?.type === "model") break
      expect(n?.type).toBe("inject")
      expect(t.clock.now() - t0).toBeLessThan(16 * MIN)
      expect(await down()).toBeNull()
      retries++
    }
    expect(t.clock.now() - t0).toBeGreaterThanOrEqual(10 * MIN)
    expect(retries).toBeGreaterThanOrEqual(4)
    // the model is marked down on the machine, as after any other failure
    expect(await down()).toMatchObject({ by: "autocode" })
  })

  test("the pauses grow, are spread out, and stay under their most", async () => {
    await settings({ "agent.rate_limit_wait": "8h" })
    const first: number[] = []
    for (let i = 0; i < 8; i++) {
      for (const base of [60, 120, 240, 240]) {
        await fails()
        const { error } = (await owner("GET", "/v1/agents/team:a")).body.agent
        const pause = (Date.parse(error.next_retry) - t.clock.now()) / SEC
        expect(pause).toBeGreaterThanOrEqual(base * 0.5)
        expect(pause).toBeLessThanOrEqual(base * 1.5)
        if (base === 60) first.push(pause)
        t.clock.advance(pause * SEC)
        expect((await next())?.type).toBe("inject")
      }
      await succeeds()
    }
    // not all at the same time
    expect(new Set(first).size).toBeGreaterThan(4)
  })

  test("never sooner than the wait that its text names", async () => {
    for (const text of [
      "Retry after 100 s",
      "retry-after: 100",
      "Retry after 100 seconds.",
    ]) {
      await fails("team:a", LIMIT, text)
      expect((await next())!.after, text).toBeGreaterThanOrEqual(100 * SEC)
      await succeeds()
    }
    await fails("team:a", LIMIT, "Please retry after 2 minutes")
    expect((await next())!.after).toBeGreaterThanOrEqual(2 * MIN)
  })

  test("one without a named wait is short too; a model that is marked down moves nobody for it", async () => {
    await joins("team:b")
    // another kind of failure moves team:b, and marks the model
    for (let i = 0; i < 3; i++) {
      await fails("team:b", "provider.internal", null)
      await next()
    }
    expect(await down()).toMatchObject({ by: "autocode" })
    await fails("team:a", LIMIT, null)
    for (;;) {
      const n = await next(3 * MIN)
      expect(n).not.toBeNull()
      if (n!.payload.session !== "ses_a") continue
      expect(n!.type).toBe("inject")
      break
    }
  })
})

describe("what is handled as before", () => {
  // three failures an interval apart, then the move
  async function moves(error: string, message: string | null) {
    for (const last of [false, false, true]) {
      await fails("team:a", error, message)
      const n = await next()
      expect(n?.type, `${error} ${message}`).toBe(last ? "model" : "inject")
      if (!last) expect(n!.after).toBe(MIN)
    }
  }

  test("a wait that is longer than agent.rate_limit_wait", async () => {
    await moves(LIMIT, "Rate limit exceeded. Retry after 3600 s")
  })
  test("a wait in hours", async () => {
    await moves(LIMIT, "Too many requests, retry after 2 hours")
  })
  test("a used-up quota", async () => {
    await moves("provider.quota", "Quota used up. Retry after 1 s")
  })
  test("a refused key", async () => {
    await moves("provider.auth", null)
  })
  test("agent.rate_limit_wait 0", async () => {
    await settings({ "agent.rate_limit_wait": "0" })
    await moves(LIMIT, SHORT)
  })
})

describe("the time starts over", () => {
  test("after a turn that worked, and after another kind of failure", async () => {
    for (const between of ["worked", "other"]) {
      await fails()
      await next()
      t.clock.advance(9 * MIN)
      if (between === "worked") await succeeds()
      else {
        await fails("team:a", "provider.internal", null)
        await next()
      }
      t.clock.advance(3 * MIN)
      await fails()
      expect((await next())?.type, between).toBe("inject")
      await succeeds()
    }
  })

  test("rate limits that waited do not count for agent.fallback_after", async () => {
    for (let i = 0; i < 2; i++) {
      await fails()
      await next()
    }
    for (const last of [false, false, true]) {
      await fails("team:a", "provider.internal", null)
      expect((await next())?.type).toBe(last ? "model" : "inject")
    }
  })
})

// The review before 1.10.0.
describe("in a row", () => {
  test("one that comes long after the one before (the agent worked, or was paused) starts the time over", async () => {
    for (const how of ["worked", "paused"]) {
      await fails()
      if (how === "paused") {
        await owner("POST", "/v1/agents/team:a/pause")
        t.clock.advance(60 * MIN)
        await owner("POST", "/v1/agents/team:a/resume")
      }
      for (let n = await next(); n?.type !== "inject"; n = await next())
        expect(n).not.toBeNull()
      if (how === "worked") t.clock.advance(40 * MIN)
      await fails()
      expect((await next())?.type, how).toBe("inject")
      expect(await down(), how).toBeNull()
      await succeeds()
    }
  })

  test("those that come soon after each other count on, also when the agent got a little done in between", async () => {
    const t0 = t.clock.now()
    for (;;) {
      await fails()
      const n = await next()
      if (n?.type === "model") break
      t.clock.advance(2 * MIN)
      expect(t.clock.now() - t0).toBeLessThan(25 * MIN)
    }
    expect(t.clock.now() - t0).toBeGreaterThanOrEqual(10 * MIN)
  })

  test("with agent.retry_attempts the agent moves when no retry is left, before the time is over", async () => {
    await settings({ "agent.retry_attempts": 3 })
    for (const type of ["inject", "inject", "inject", "model"]) {
      await fails()
      expect((await next())?.type).toBe(type)
    }
  })

  test("also with a single retry (agent.fallback_after does not hold it)", async () => {
    await settings({ "agent.retry_attempts": 1 })
    for (const type of ["inject", "model"]) {
      await fails()
      expect((await next())?.type).toBe(type)
    }
  })

  test("a limit on the substitute waits as well, and marks nothing; with no retry left the agent goes on to the next model", async () => {
    for (const attempts of [0, 3]) {
      await owner("POST", "/v1/fallbacks", { model: SUB, substitute: "x/y" })
      await settings({ "agent.retry_attempts": attempts })
      for (;;) {
        await fails()
        if ((await next())?.type === "model") break
      }
      expect((await next())?.type).toBe("inject")
      await fails()
      expect((await next(7 * MIN))?.type, `${attempts}`).toBe(
        attempts ? "model" : "inject",
      )
      const rows = (await owner("GET", "/v1/fallbacks")).body.fallbacks
      if (!attempts)
        expect(rows.find((r: any) => r.model === SUB).down).toBeNull()
      await t.stop()
      await fresh()
    }
  })

  // (the second look: each limit counted as a new one)
  test("turns of six minutes in which the model answered nothing: they are in a row, and the agent moves", async () => {
    const t0 = t.clock.now()
    for (;;) {
      await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
      t.clock.advance(6 * MIN)
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_a",
          outcome: "failed",
          error: LIMIT,
          error_message: SHORT,
        },
      ])
      if ((await next())?.type === "model") break
      expect(t.clock.now() - t0).toBeLessThan(40 * MIN)
    }
  })

  test("the alert of the move says how many turns failed", async () => {
    await settings({ "agent.retry_attempts": 3 })
    for (let i = 0; i < 4; i++) {
      await fails()
      await next()
    }
    t.server.tick()
    const [alert] = (await owner("GET", "/v1/inbox")).body.items.filter(
      (i: any) => i.kind === "alert",
    )
    expect(`${alert.title} ${alert.body}`).toMatch(/\b4 (turns|times)\b/)
  })
})

describe("who does not wait", () => {
  test("an agent whose model the owner marked down", async () => {
    await owner("POST", "/v1/fallbacks", { model: HOME, down: true })
    await fails()
    expect((await next())?.type).toBe("model")
  })

  test("but one that came home to a model that is up waits as ever", async () => {
    for (let i = 0; i < 3; i++) {
      await fails("team:a", "provider.internal", null)
      await next()
    }
    expect((await next())?.type).toBe("inject")
    await succeeds("team:a", SUB)
    await owner("POST", "/v1/fallbacks", { model: HOME, down: false })
    expect(await next()).toMatchObject({
      type: "model",
      payload: { model: HOME },
    })
    t.server.tick()
    // (three in a row: any other failure would move it)
    for (let i = 0; i < 3; i++) {
      await fails()
      expect((await next())?.type).toBe("inject")
      expect(await down()).toBeNull()
    }
  })

  test("an agent that came home to try its own model again", async () => {
    for (let i = 0; i < 3; i++) {
      await fails("team:a", "provider.internal", null)
      await next()
    }
    expect((await next())?.type).toBe("inject")
    await succeeds("team:a", SUB)
    const home = await next(40 * MIN)
    expect(home).toMatchObject({ type: "model", payload: { model: HOME } })
    t.server.tick()
    await fails()
    expect(await next()).toMatchObject({
      type: "model",
      payload: { model: SUB },
    })
  })
})

describe("the pause", () => {
  test("a named wait is spread too; an interval of 0 has a pause", () => {
    const named = [0, 0.3, 0.6, 1].map((r) => pause(1, MIN, 100 * SEC, r))
    expect(named).toEqual([100 * SEC, 118 * SEC, 136 * SEC, 160 * SEC])
    expect(pause(1, MIN, SEC, 0)).toBe(30 * SEC)
    expect(pause(3, 0, null, 0.5)).toBe(4 * SEC)
  })

  test("the units are whole words; what is no wait is none", () => {
    for (const [text, ms] of [
      ["Retry after 1 s, or ask", SEC],
      ["retry-after: 30\ndate: Thu, 31 Dec 2026", 30 * SEC],
      ["Retry after 20 due to high demand", 20 * SEC],
      ["retry after 5 more seconds", 5 * SEC],
      ["retry after 500ms", 500],
      ["retry_after=2.5sec", 2500],
      ["Please retry after 2 minutes.", 2 * MIN],
      ["retry after 1 hour", 60 * MIN],
      ["retry after 3h", 180 * MIN],
      ["retry after 1m30s", 90 * SEC],
      ["Retry after 5 s, 10 m tokens per minute", 5 * SEC],
      ["retry after 10 s, 5 h window", 10 * SEC],
      ["retry after 30 s 2 m", 30 * SEC],
      ["retry after 1 minute and 30 seconds", 90 * SEC],
      ["retry after 2026-12-31T23:59:00Z", null],
      ["retry-after: Thu, 31 Dec 2026 23:59:59 GMT", null],
      ["Too many requests", null],
      [null, null],
    ] as const)
      expect(namedWait(text), String(text)).toBe(ms)
  })
})

describe("without a substitute", () => {
  test("the retries go on past the wait, with the same pauses, and no alert comes", async () => {
    await owner("POST", "/v1/fallbacks", { model: HOME, remove: true })
    const t0 = t.clock.now()
    while (t.clock.now() - t0 < 40 * MIN) {
      await fails()
      const n = await next()
      expect(n?.type).toBe("inject")
      expect(n!.after).toBeLessThanOrEqual(6 * MIN + SEC)
    }
    expect(
      (await owner("GET", "/v1/inbox")).body.items.filter(
        (i: any) => i.kind === "alert",
      ),
    ).toEqual([])
  })
})
