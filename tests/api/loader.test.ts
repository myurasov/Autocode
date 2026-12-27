/*
 * Unloaded folders (spec, OpenCode Plugin: Unloaded folders): when the server
 * has work for an offline host on its own machine whose OpenCode is the
 * background service, it asks that service to load the folder again (GET
 * /api/location, with the service's password), at most once a minute; hosts on
 * other machines, or in other OpenCode processes, are left alone.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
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
let service: ReturnType<typeof Bun.serve>
let asked: { path: string; directory: string | null; auth: string | null }[]

beforeEach(async () => {
  asked = []
  service = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      const url = new URL(req.url)
      // the published client's form of a location: location[directory]=
      asked.push({
        path: url.pathname,
        directory: url.searchParams.get("location[directory]"),
        auth: req.headers.get("authorization"),
      })
      if (url.searchParams.get("location[directory]") === "/broken")
        return new Response("no", { status: 500 })
      if (url.pathname === "/api/info")
        return Response.json({ version: "2.2.0", pid: 77 })
      return Response.json({ directory: url.searchParams.get("directory") })
    },
  })
  t = await testServer({
    machine: "m",
    findService: async () => ({
      url: `http://127.0.0.1:${service.port}`,
      authorization: "Basic b3BlbmNvZGU6cHc=",
    }),
  })
})
afterEach(async () => {
  await t.stop()
  service.stop(true)
})

// An agent with a due wake on a host that then goes offline.
async function waitingOn(host: string, kind = "service", directory = "/work") {
  await hello(t, host, { process: { pid: 77, kind }, directory })
  const token = await registered(t, host, `ses_${host}`, `${host}:agent`)
  for (const i of await instructions(t, host)) await ack(t, host, i.id)
  await call(t.url, token, "PUT", "/v1/me/wakes/w", {
    text: "Go.",
    trigger: "every 1m",
  })
  t.clock.advance(60_000)
  t.server.maintenance() // the host has not polled: offline
}

test("an offline host of this machine's background service gets its folder loaded, once a minute at most", async () => {
  await waitingOn("m:1")
  t.server.tick()
  await Bun.sleep(200)
  expect(asked).toEqual([
    { path: "/api/info", directory: null, auth: "Basic b3BlbmNvZGU6cHc=" },
    {
      path: "/api/location",
      directory: "/work",
      auth: "Basic b3BlbmNvZGU6cHc=",
    },
  ])
  t.clock.advance(30_000)
  t.server.tick()
  await Bun.sleep(200)
  expect(asked.length).toBe(2)
  t.clock.advance(31_000)
  t.server.tick()
  await Bun.sleep(200)
  expect(asked.length).toBe(4)
  const history = await call(
    t.url,
    t.admin,
    "GET",
    "/v1/history?kind=host.load",
  )
  expect(history.body.history[0]).toMatchObject({
    host: "m:1",
    data: { directory: "/work", pid: 77 },
  })
})

test("hosts on other machines, or not in the background service, are left alone", async () => {
  await waitingOn("z:1")
  await waitingOn("m:2", "serve")
  t.server.tick()
  await Bun.sleep(200)
  expect(asked).toEqual([])
})

test("an online host, or one with nothing waiting, is not loaded", async () => {
  await hello(t, "m:3", { process: { pid: 77, kind: "service" } })
  await registered(t, "m:3", "ses_m3", "m3:agent")
  t.server.tick()
  t.clock.advance(60_000)
  t.server.maintenance()
  t.server.tick()
  await Bun.sleep(200)
  expect(asked).toEqual([])
})

test("a failing load backs off, and its failure is recorded once per streak", async () => {
  await waitingOn("m:9", "service", "/broken")
  const loads = () => asked.filter((x) => x.path === "/api/location").length
  for (let i = 0; i < 6; i++) {
    t.server.tick()
    await Bun.sleep(150)
    t.clock.advance(60_000)
  }
  // tried at 0, 2 and (after 4 more minutes) 6 minutes: not every minute
  expect(loads()).toBe(2)
  const failed = await call(
    t.url,
    t.admin,
    "GET",
    "/v1/history?kind=host.load_failed",
  )
  expect(failed.body.history.length).toBe(1)
})

/*
 * Tier 0e (owner, 2026-11-07: only the background service): when this
 * machine's background service is gone, the server starts it again
 * (@opencode/client's ensure), then loads the folder; anything else is the
 * owner's, with one inbox alert per host and outage.
 */
test("the background service gone: it is started again, then the folder loaded", async () => {
  let up = false
  const started: string[] = []
  await t.stop()
  t = await testServer({
    machine: "m",
    findService: async () =>
      up
        ? {
            url: `http://127.0.0.1:${service.port}`,
            authorization: "Basic b3BlbmNvZGU6cHc=",
          }
        : undefined,
    ensureService: async () => {
      started.push("ensure")
      up = true
    },
  })
  await waitingOn("m:5")
  t.server.tick()
  await Bun.sleep(300)
  expect(started).toEqual(["ensure"])
  expect(asked.map((a) => a.path)).toEqual(["/api/info", "/api/location"])
  const h = await call(
    t.url,
    t.admin,
    "GET",
    "/v1/history?kind=opencode.restarted",
  )
  expect(h.body.history[0]).toMatchObject({ host: "m:5" })
})

test("an OpenCode that is not the background service, gone with agents waiting: one alert for the owner", async () => {
  await waitingOn("m:6", "serve")
  for (let i = 0; i < 3; i++) {
    t.clock.advance(60_000)
    t.server.tick()
  }
  const items = (await call(t.url, t.admin, "GET", "/v1/inbox")).body.items
  const alerts = items.filter(
    (i: any) => i.kind === "alert" && i.title.includes("m:6"),
  )
  expect(alerts.length).toBe(1)
  expect(alerts[0].title).toBe(
    "OpenCode of m:6 (/work) is gone; Autocode restarts only the background " +
      "service: start it again",
  )
})

/*
 * 1.6.13 (its review): a job's run waits for a command of its own, and
 * OpenCode goes. No turn runs and nothing waits for it, so nothing else
 * names its host: the run would hear nothing until its time limit.
 */
for (const [what, commands, loads] of [
  ["that waits for a command of its own", 1, 1],
  ["that waits for a Subagent only", 0, 0],
  ["that ended its turn for a compaction", 2, 1],
  ["that ended its turn for a compaction, not sent yet", 3, 1],
] as const)
  test(`a run ${what}: its offline host's folder is ${loads ? "loaded" : "left alone"}`, async () => {
    const say = (more: Record<string, unknown>) =>
      hello(t, "m:1", {
        process: { pid: 77, kind: "service", ...more },
        directory: "/work",
      })
    await say({ up: 5000 })
    await call(t.url, t.admin, "PUT", "/v1/jobs/mail", {
      host: "m:1",
      model: "fake/main",
      prompt: "Test.",
      trigger: "fire-only",
      to: "owner",
      timeout: "3h",
    })
    await call(t.url, t.admin, "POST", "/v1/jobs/mail/run")
    for (let n = 0; n < 2; n++) {
      t.server.tick()
      for (const i of await instructions(t, "m:1"))
        await ack(
          t,
          "m:1",
          i.id,
          i.type === "spawn" ? { session: "ses_run1" } : { ok: true },
        )
    }
    await report(t, "m:1", [
      { type: "turn.started", session: "ses_run1" },
      ...(commands > 1
        ? []
        : [
            {
              type: "turn.ended",
              session: "ses_run1",
              outcome: "succeeded",
              reply: "I wait.",
              ...(commands ? { commands } : { background: 1 }),
            },
          ]),
    ])
    // (it asked for one; it went out, and OpenCode went before it ran)
    if (commands > 1) {
      const token = await sessionToken(t, "m:1", "ses_run1")
      await call(t.url, token, "POST", "/v1/me/compact", {})
      await report(t, "m:1", [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "State saved.",
        },
      ])
    }
    if (commands === 2) {
      t.server.tick()
      const out = await instructions(t, "m:1")
      expect(out.map((i) => i.type)).toEqual(["compact"])
      await ack(t, "m:1", out[0].id, { ok: true })
    }
    t.server.tick()
    await Bun.sleep(100)
    expect(asked).toEqual([])
    t.clock.advance(120_000)
    t.server.maintenance()
    t.server.tick()
    await Bun.sleep(200)
    expect(asked.filter((x) => x.path === "/api/location").length).toBe(loads)
  })
