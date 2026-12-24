/*
 * The plugin's folders of one OpenCode process share one poll (1.6.9),
 * against a real in-process server. A process has 256 requests at a time
 * (Bun): 320 folders with a poll each left none for anything else.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
const doors: { stop: (now: boolean) => unknown }[] = []
const dirs: string[] = []
const real = globalThis.fetch
afterEach(async () => {
  await Promise.all(channels.splice(0).map((c) => c.stop()))
  for (const d of doors.splice(0)) d.stop(true)
  for (const t of running.splice(0)) await t.stop()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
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
  // the class of another copy of the plugin's file (copies)
  Made: typeof Channel = Channel,
) {
  const c = new Made({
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

/*
 * The plugin's channel as OpenCode has it: it evaluates the plugin's file
 * anew for every folder (2.4.5), so each folder has classes and module state
 * of its own, and the line they share is made by one of them.
 */
async function copies(
  n: number,
  define: Record<string, string> = {},
): Promise<(typeof Channel)[]> {
  const outdir = mkdtempSync(join(tmpdir(), "autocode-copies-"))
  dirs.push(outdir)
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "../../plugin/src/channel.ts")],
    target: "bun",
    outdir,
    define,
  })
  expect(built.success).toBe(true)
  const file = built.outputs[0]!.path
  const made: (typeof Channel)[] = []
  for (let i = 0; i < n; i++)
    made.push((await import(`${file}?copy=${i}`)).Channel)
  expect(new Set(made).size).toBe(n)
  return made
}

// What stands between the plugin and its server: `poll` sees each shared
// poll first, by its number, and may answer it in the server's place.
function door(
  target: string,
  poll: (n: number, body: any) => Promise<Response | undefined>,
): string {
  let n = 0
  const it = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: async (req) => {
      const u = new URL(req.url)
      const body = req.method === "GET" ? undefined : await req.text()
      if (u.pathname === "/v1/hosts/next") {
        const own = await poll(++n, JSON.parse(body!))
        if (own) return own
      }
      return real(`${target}${u.pathname}${u.search}`, {
        method: req.method,
        headers: req.headers,
        body,
        signal: req.signal,
      }).catch(() => new Response("away", { status: 502 }))
    },
  })
  doors.push(it)
  return `http://127.0.0.1:${it.port}`
}

const connected = (all: Channel[], timeoutMs = 10_000) =>
  until(() => all.every((c) => c.state === "connected"), {
    timeoutMs,
    what: `${all.length} folders to connect`,
  })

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

/*
 * The review before 1.6.9, its worst finding: the line belongs to the copy
 * of the plugin's file that made it, and its errors are of that copy's class.
 * A folder with another copy did not know "superseded" for what it is, and
 * took its folder back a second later; two OpenCodes with the same folder
 * took it from each other for ever.
 */
describe("each folder has its own copy of the plugin's file", () => {
  test("a folder that another instance took waits, whichever folder's copy made the line", async () => {
    const t = await start({ pollWait: 4 })
    const [A, B] = await copies(2)
    const long = { supersededWaitMs: 60_000 }
    const a = channel(t.url, "m:a:0", long, A)
    await connected([a])
    const b = channel(t.url, "m:b:0", long, B)
    await connected([b])
    await Bun.sleep(200)
    await hello(t, "m:b:0", { instance: "another" })
    await until(() => b.state !== "connected", {
      timeoutMs: 3000,
      what: "the taken folder to hear it",
    })
    expect(b.state).toBe("superseded")
    await Bun.sleep(1000)
    expect(b.state).toBe("superseded")
    expect(
      t.server.db.query("SELECT instance FROM hosts WHERE id = 'm:b:0'").get(),
    ).toEqual({ instance: "another" })
    expect(a.state).toBe("connected")
  }, 20_000)

  test("the consumer token is replaced: every folder is back with the new one, and gets its instructions", async () => {
    const t = await start({ pollWait: 4 })
    let token = PRESET_CONSUMER
    const made = await copies(4)
    const all = made.map((copy, i) =>
      channel(t.url, `m:f${i}:0`, { reloadToken: () => token }, copy),
    )
    await connected(all)
    await Bun.sleep(200)
    const answer = await call(
      t.url,
      t.admin,
      "POST",
      "/v1/tokens/consumer/rotate",
    )
    expect(answer.status).toBe(200)
    token = answer.body.token
    await until(() => all.some((c) => c.state !== "connected"), {
      timeoutMs: 3000,
      what: "the folders to be refused",
    }).catch(() => {})
    await connected(all, 5000)
    for (let i = 0; i < all.length; i++) {
      const id = t.server.enqueue(`m:f${i}:0`, "ping", {})
      await until(() => t.server.instruction(id)?.acked, {
        timeoutMs: 3000,
        what: `the instruction of folder ${i}`,
      })
    }
  }, 20_000)

  test("while an update is loaded, the folders with the older version and those with the newer have a line each", async () => {
    const t = await start({ pollWait: 8 })
    const polls = countPolls()
    const [older] = await copies(1, { AUTOCODE_BUILD: '"7"' })
    const [newer] = await copies(1, { AUTOCODE_BUILD: '"8"' })
    const all = [older, newer, older, newer].map((copy, i) =>
      channel(t.url, `m:f${i}:0`, {}, copy),
    )
    await connected(all)
    await Bun.sleep(500)
    expect(polls.open).toBe(2)
  }, 20_000)
})

/*
 * The same review: what else can go wrong with a poll that many share.
 */
describe("a shared poll that fails, or is answered with something odd", () => {
  test("the newest poll fails while an older one is open: that one is ended too, and no instruction goes into it", async () => {
    const t = await start({ pollWait: 20 })
    const polls = countPolls()
    let fail = false
    const url = door(t.url, async () => {
      if (!fail) return undefined
      fail = false
      return new Response("bad gateway", { status: 502 })
    })
    const a = channel(url, "m:a:0")
    await connected([a])
    await until(() => polls.open === 1, { timeoutMs: 3000, what: "its poll" })
    await Bun.sleep(200)
    fail = true
    const b = channel(url, "m:b:0")
    await until(() => !fail, { timeoutMs: 3000, what: "a poll to fail" })
    await Bun.sleep(600)
    await connected([a, b])
    expect(polls.open).toBe(1)
    const id = t.server.enqueue("m:a:0", "ping", {})
    await until(() => t.server.instruction(id)?.acked, {
      timeoutMs: 3000,
      what: "the instruction that comes next",
    })
  }, 30_000)

  test("an older poll fails while the newest is open: nobody is dropped", async () => {
    let hellos = 0
    const cut: (() => void)[] = []
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 60,
      fetch: async (req) => {
        if (new URL(req.url).pathname.endsWith("/hello")) {
          hellos++
          return Response.json({
            server: { id: "s" },
            poll: { wait: 20, shared: true },
          })
        }
        const { seq } = (await req.json()) as any
        if (seq > 1) cut.shift()?.()
        await new Promise<void>((resolve) => cut.push(resolve))
        return new Response("bad gateway", { status: 502 })
      },
    })
    doors.push(other)
    const url = `http://127.0.0.1:${other.port}`
    const a = channel(url, "a")
    await connected([a])
    await until(() => cut.length === 1, { timeoutMs: 3000, what: "its poll" })
    const b = channel(url, "b")
    await connected([b])
    await Bun.sleep(1000)
    expect([a.state, b.state]).toEqual(["connected", "connected"])
    expect(hellos).toBe(2)
  }, 20_000)

  test("two folders that leave one after the other leave no poll open, though the server never saw the newest", async () => {
    const t = await start({ pollWait: 20 })
    const polls = countPolls()
    let hold = false
    const url = door(t.url, async () => {
      if (hold) await Bun.sleep(1500)
      return undefined
    })
    const [a, b] = ["m:a:0", "m:b:0"].map((h) => channel(url, h))
    await connected([a!, b!])
    await Bun.sleep(300)
    expect(polls.open).toBe(1)
    hold = true
    const asked = polls.shared
    await b!.stop()
    await until(() => polls.shared > asked, {
      timeoutMs: 3000,
      what: "the poll without the folder that left",
    })
    await a!.stop()
    expect(polls.open).toBe(0)
    // (the server hears of it through the door)
    await Bun.sleep(300)
    t.clock.advance(120_000)
    t.server.maintenance()
    expect(await online(t)).toEqual([])
  }, 20_000)

  test("an answer that is none of ours does not stop the line: the next instruction comes", async () => {
    const entry = (host: string, instructions: unknown) => ({
      host,
      instance: `inst-${host}`,
      instructions,
    })
    // each poll's answer; then one instruction, once
    const odd: unknown[] = [
      { hosts: [null, 7, "x", []] },
      { hosts: "none" },
      null,
      { hosts: [entry("a", [null])] },
      { hosts: [entry("a", { not: "a list" }), entry("nobody", [])] },
      { hosts: [{ host: "a", instance: "inst-a", error: "down" }] },
      { hosts: [entry("a", [{ id: "in_1", type: "ping", payload: {} }])] },
    ]
    let hellos = 0
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 60,
      fetch: async (req) => {
        const path = new URL(req.url).pathname
        if (path.endsWith("/hello")) {
          hellos++
          return Response.json({
            server: { id: "s" },
            poll: { wait: 1, shared: true },
          })
        }
        if (path.endsWith("/events")) return Response.json({})
        await Bun.sleep(120)
        if (odd.length) return Response.json(odd.shift())
        await Bun.sleep(500)
        return Response.json({ hosts: [] })
      },
    })
    doors.push(other)
    const got: string[] = []
    const c = channel(`http://127.0.0.1:${other.port}`, "a", {
      onInstruction: async (i) => {
        got.push(i.id)
        return {}
      },
    })
    await until(() => got.length === 1, {
      timeoutMs: 8000,
      what: "the instruction after the odd answers",
    })
    expect(got).toEqual(["in_1"])
    await until(() => c.state === "connected", { timeoutMs: 3000, what: "it" })
    // some of them end the folder's place: it says hello again
    expect(hellos).toBeLessThanOrEqual(4)
  }, 20_000)

  test("a server that answers every poll at once, with nothing, is not asked again at once", async () => {
    let asked = 0
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        if (new URL(req.url).pathname.endsWith("/hello"))
          return Response.json({
            server: { id: "s" },
            poll: { wait: 20, shared: true },
          })
        asked++
        return Response.json({ hosts: [] })
      },
    })
    doors.push(other)
    const c = channel(`http://127.0.0.1:${other.port}`, "a")
    await connected([c])
    await Bun.sleep(2500)
    expect(asked).toBeGreaterThanOrEqual(2)
    expect(asked).toBeLessThanOrEqual(4)
  }, 20_000)
})
