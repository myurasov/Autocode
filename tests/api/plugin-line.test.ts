/*
 * The plugin's folders of one OpenCode process share one poll (1.6.9),
 * against a real in-process server. A process has 256 requests at a time
 * (Bun): 320 folders with a poll each left none for anything else.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { Channel, type ChannelOptions } from "../../plugin/src/channel.ts"
import {
  call,
  hello,
  PRESET_CONSUMER,
  type TestServer,
  testServer,
} from "../helpers/server.ts"
import { until } from "../helpers/wait.ts"

const running: TestServer[] = []
const channels: Channel[] = []
const real = globalThis.fetch
afterEach(async () => {
  await Promise.all(channels.splice(0).map((c) => c.stop()))
  for (const t of running.splice(0)) await t.stop()
  globalThis.fetch = real
})

async function start(options: Parameters<typeof testServer>[0] = {}) {
  const t = await testServer(options)
  running.push(t)
  return t
}

function channel(
  url: string,
  host: string,
  overrides: Partial<ChannelOptions> = {},
) {
  const c = new Channel({
    config: { url, consumer_token: PRESET_CONSUMER },
    host,
    instance: `inst-${host}`,
    machine: "m",
    directory: `/tmp/${host}`,
    opencodeVersion: "2.4.5",
    onInstruction: async () => ({ done: true }),
    backoffMs: { min: 50, max: 200 },
    supersededWaitMs: 200,
    ...overrides,
  })
  channels.push(c)
  c.start()
  return c
}

const folders = (n: number) =>
  Array.from({ length: n }, (_, i) => `m:f${i}:0000`)

const online = async (t: TestServer) =>
  (await call(t.url, t.admin, "GET", "/v1/hosts")).body.hosts
    .filter((h: any) => h.online)
    .map((h: any) => h.id)
    .sort()

// Counts this process's polls: how many are open, at most at once, and in all.
function countPolls() {
  const seen = { open: 0, most: 0, shared: 0, own: 0 }
  globalThis.fetch = (async (input: any, init: any) => {
    const path = new URL(String(input)).pathname
    const poll = path.endsWith("/next")
    if (!poll) return real(input, init)
    if (path === "/v1/hosts/next") seen.shared++
    else seen.own++
    seen.open++
    seen.most = Math.max(seen.most, seen.open)
    try {
      // the body is read before it counts as over
      const res = await real(input, init)
      const text = await res.text()
      return new Response(text, { status: res.status })
    } finally {
      seen.open--
    }
  }) as typeof fetch
  return seen
}

describe("one poll for the folders of an OpenCode process", () => {
  test("300 folders hold one request, and another request of that process is answered at once", async () => {
    const t = await start({ pollWait: 8 })
    const polls = countPolls()
    const all = folders(300).map((h) => channel(t.url, h))
    await until(() => all.every((c) => c.state === "connected"), {
      timeoutMs: 30_000,
      what: "300 folders to connect",
    })
    await Bun.sleep(1000)
    expect(polls.open).toBeLessThanOrEqual(2)
    const started = Date.now()
    expect((await call(t.url, undefined, "GET", "/v1/info")).status).toBe(200)
    expect(Date.now() - started).toBeLessThan(500)
    expect(await online(t)).toHaveLength(300)
    expect(polls.own).toBe(0)
  }, 60_000)

  test("folders that come within a moment are taken into one request", async () => {
    const t = await start({ pollWait: 8 })
    const polls = countPolls()
    const all = folders(60).map((h) => channel(t.url, h))
    await until(() => all.every((c) => c.state === "connected"), {
      timeoutMs: 10_000,
      what: "60 folders to connect",
    })
    await Bun.sleep(500)
    expect(polls.shared).toBeLessThan(20)
    // two at a time: a newer one, and the older one that it ends
    expect(polls.most).toBeLessThanOrEqual(3)
  }, 30_000)

  test("each instruction reaches its own folder, once and soon, while folders come and go", async () => {
    const t = await start({ pollWait: 8 })
    const got = new Map<string, string[]>()
    const open = (h: string) =>
      channel(t.url, h, {
        onInstruction: async (i) => {
          got.set(i.id, [...(got.get(i.id) ?? []), h])
          return { by: h }
        },
      })
    const steady = folders(12)
    const all = steady.map(open)
    await until(() => all.every((c) => c.state === "connected"), {
      timeoutMs: 10_000,
      what: "the folders to connect",
    })
    const sent = new Map<string, string>()
    let n = 0
    for (let round = 0; round < 25; round++) {
      for (let k = 0; k < 4; k++) {
        const h = steady[n++ % steady.length]!
        sent.set(t.server.enqueue(h, "ping", { n }), h)
      }
      // a temp folder comes, an earlier one goes
      const passing = open(`m:temp${round}:0000`)
      if (round % 2) void passing.stop()
      await Bun.sleep(15)
    }
    await until(
      () => [...sent.keys()].every((id) => t.server.instruction(id)?.acked),
      { timeoutMs: 10_000, what: "every instruction to be acknowledged" },
    )
    for (const [id, h] of sent) {
      expect(got.get(id)).toEqual([h])
      expect(t.server.instruction(id)).toMatchObject({ result: { by: h } })
    }
  }, 40_000)

  test("a folder that closes leaves the line: it goes offline, the others are served on", async () => {
    const t = await start({ pollWait: 4, offlineAfter: 3 })
    const [a, b] = ["m:a:0", "m:b:0"].map((h) => channel(t.url, h))
    await until(() => a!.state === "connected" && b!.state === "connected", {
      timeoutMs: 5000,
      what: "both to connect",
    })
    await Bun.sleep(200)
    await b!.stop()
    await Bun.sleep(300)
    t.clock.advance(10_000)
    t.server.maintenance()
    expect(await online(t)).toEqual(["m:a:0"])
    const id = t.server.enqueue("m:a:0", "ping", {})
    await until(() => t.server.instruction(id)?.acked, {
      timeoutMs: 3000,
      what: "the other folder's instruction",
    })
  }, 20_000)

  test("when the last folder closes, no poll stays open", async () => {
    const t = await start({ pollWait: 30 })
    const polls = countPolls()
    const all = folders(3).map((h) => channel(t.url, h))
    await until(() => polls.open > 0, {
      timeoutMs: 5000,
      what: "the poll to be open",
    })
    await Bun.sleep(200)
    const started = Date.now()
    await Promise.all(all.map((c) => c.stop()))
    await until(() => polls.open === 0, {
      timeoutMs: 3000,
      what: "the poll to end",
    })
    expect(Date.now() - started).toBeLessThan(2000)
    // and a folder opened after that is served again
    const again = channel(t.url, "m:later:0")
    expect(await again.whenConnected(5000)).toBe(true)
    const id = t.server.enqueue("m:later:0", "ping", {})
    await until(() => t.server.instruction(id)?.acked, {
      timeoutMs: 3000,
      what: "its instruction",
    })
  }, 20_000)

  test("a folder that another instance took waits by itself; the others are served on", async () => {
    const t = await start({ pollWait: 4 })
    const [a, b] = ["m:a:0", "m:b:0"].map((h) =>
      channel(t.url, h, { supersededWaitMs: 60_000 }),
    )
    await until(() => a!.state === "connected" && b!.state === "connected", {
      timeoutMs: 5000,
      what: "both to connect",
    })
    await Bun.sleep(200)
    await hello(t, "m:b:0", { instance: "another" })
    await until(() => b!.state === "superseded", {
      timeoutMs: 3000,
      what: "the taken folder to hear it",
    })
    expect(a!.state).toBe("connected")
    const id = t.server.enqueue("m:a:0", "ping", {})
    await until(() => t.server.instruction(id)?.acked, {
      timeoutMs: 3000,
      what: "the other folder's instruction",
    })
  }, 20_000)

  test("the server restarts: every folder is back, on one poll again", async () => {
    const first = await start({ pollWait: 4 })
    const port = Number(new URL(first.url).port)
    // the plugin's address stays; what answers there changes
    let target = first.url
    const door = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 60,
      fetch: async (req) => {
        const u = new URL(req.url)
        return real(`${target}${u.pathname}${u.search}`, {
          method: req.method,
          headers: req.headers,
          body: req.method === "GET" ? undefined : await req.text(),
          signal: req.signal,
        }).catch(() => new Response("away", { status: 502 }))
      },
    })
    try {
      expect(port).toBeGreaterThan(0)
      const all = folders(20).map((h) =>
        channel(`http://127.0.0.1:${door.port}`, h),
      )
      await until(() => all.every((c) => c.state === "connected"), {
        timeoutMs: 10_000,
        what: "the folders to connect",
      })
      await first.stop()
      running.splice(0)
      await until(() => all.every((c) => c.state === "backoff"), {
        timeoutMs: 10_000,
        what: "the folders to notice",
      })
      const polls = countPolls()
      const second = await start({ pollWait: 4 })
      target = second.url
      await until(() => all.every((c) => c.state === "connected"), {
        timeoutMs: 10_000,
        what: "the folders to come back",
      })
      expect(await online(second)).toHaveLength(20)
      const id = second.server.enqueue("m:f7:0000", "ping", {})
      await until(() => second.server.instruction(id)?.acked, {
        timeoutMs: 3000,
        what: "an instruction after the restart",
      })
      expect(polls.open).toBeLessThanOrEqual(2)
    } finally {
      await Promise.all(channels.splice(0).map((c) => c.stop()))
      door.stop(true)
    }
  }, 40_000)

  test("a server that does not take shared polls is polled folder by folder", async () => {
    const asked: string[] = []
    const older = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname
        if (path.endsWith("/hello"))
          return Response.json({
            server: { id: "older" },
            poll: { wait: 1 },
            sessions: [],
          })
        asked.push(`${req.method} ${path}`)
        await Bun.sleep(200)
        return Response.json({ instructions: [] })
      },
    })
    try {
      for (const h of ["a", "b"]) channel(`http://127.0.0.1:${older.port}`, h)
      await until(() => asked.length >= 4, {
        timeoutMs: 5000,
        what: "the polls",
      })
      expect([...new Set(asked)].sort()).toEqual([
        "GET /v1/hosts/a/next",
        "GET /v1/hosts/b/next",
      ])
      await Promise.all(channels.splice(0).map((c) => c.stop()))
    } finally {
      older.stop(true)
    }
  }, 20_000)
})
