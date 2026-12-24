/*
 * One long poll for all the folders of an OpenCode process (1.6.9): what it
 * answers, that a newer one ends the older one without losing an
 * instruction, and that each folder stays a host of its own.
 */
import { afterEach, describe, expect, test } from "bun:test"
import {
  call,
  hello,
  type Reply,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const running: TestServer[] = []
afterEach(async () => {
  for (const t of running.splice(0)) await t.stop()
})

async function start(options: Parameters<typeof testServer>[0] = {}) {
  const t = await testServer(options)
  running.push(t)
  return t
}

type Folder = string | { host: string; instance: string }

const poll = (
  t: TestServer,
  seq: number,
  folders: Folder[],
  wait = 1,
  line = "line-1",
): Promise<Reply> =>
  call(t.url, t.consumer, "POST", "/v1/hosts/next", {
    line,
    seq,
    wait,
    hosts: folders.map((f) =>
      typeof f === "string" ? { host: f, instance: `inst-${f}` } : f,
    ),
  })

// The IDs of the instructions a poll brought, by folder.
const brought = (res: Reply): Record<string, string[]> =>
  Object.fromEntries(
    res.body.hosts
      .filter((h: any) => h.instructions)
      .map((h: any) => [h.host, h.instructions.map((i: any) => i.id)]),
  )

const errors = (res: Reply) =>
  res.body.hosts
    .filter((h: any) => h.error)
    .map((h: any) => [h.host, h.instance, h.error.status, h.error.code])

const NOTHING = { hosts: [] }

const hostsOf = async (t: TestServer) =>
  Object.fromEntries(
    (await call(t.url, t.admin, "GET", "/v1/hosts")).body.hosts.map(
      (h: any) => [h.id, h.online],
    ),
  )

describe("one poll for the folders of a process", () => {
  test("a hello says that the server takes one", async () => {
    const t = await start({ pollWait: 2 })
    expect((await hello(t, "m:1")).body.poll).toEqual({ wait: 2, shared: true })
  })

  test("it brings each folder its own instructions at once, and names only the folders that have some", async () => {
    const t = await start()
    for (const h of ["m:1", "m:2", "m:3"]) await hello(t, h)
    const started = Date.now()
    const waiting = poll(t, 1, ["m:1", "m:2", "m:3"], 5)
    await Bun.sleep(200)
    const one = t.server.enqueue("m:3", "ping", { n: 3 })
    const res = await waiting
    expect(Date.now() - started).toBeLessThan(3000)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      hosts: [
        {
          host: "m:3",
          instance: "inst-m:3",
          instructions: [
            expect.objectContaining({
              id: one,
              type: "ping",
              payload: { n: 3 },
            }),
          ],
        },
      ],
    })
    // what waits for two of them comes in one answer, each its own
    const a = t.server.enqueue("m:1", "ping", {})
    const b = t.server.enqueue("m:2", "ping", {})
    const c = t.server.enqueue("m:1", "ping", {})
    expect(brought(await poll(t, 2, ["m:1", "m:2", "m:3"], 5))).toEqual({
      "m:1": [a, c],
      "m:2": [b],
    })
  })

  test("it waits its time when no folder has anything", async () => {
    const t = await start()
    for (const h of ["m:1", "m:2"]) await hello(t, h)
    const started = Date.now()
    const res = await poll(t, 1, ["m:1", "m:2"], 1)
    expect(res.body).toEqual(NOTHING)
    expect(Date.now() - started).toBeGreaterThanOrEqual(900)
  })

  test("a newer poll of the line ends the older one at once, and an instruction that comes then is given out once", async () => {
    const t = await start()
    for (const h of ["m:1", "m:2", "m:3"]) await hello(t, h)
    const started = Date.now()
    const older = poll(t, 1, ["m:1", "m:2"], 10)
    await Bun.sleep(200)
    const newer = poll(t, 2, ["m:1", "m:2", "m:3"], 10)
    expect((await older).body).toEqual(NOTHING)
    expect(Date.now() - started).toBeLessThan(3000)
    const id = t.server.enqueue("m:1", "ping", {})
    const res = await newer
    expect(brought(res)).toEqual({ "m:1": [id] })
    expect(res.body.hosts[0].instructions[0].attempts).toBe(1)
    // the folder that came with the newer one is served by it as well
    const waiting = poll(t, 3, ["m:1", "m:2", "m:3"], 10)
    await Bun.sleep(100)
    const third = t.server.enqueue("m:3", "ping", {})
    expect(brought(await waiting)).toEqual({ "m:3": [third] })
  })

  test("a poll that arrives after a newer one of its line ends at once; another line's polls are left alone", async () => {
    const t = await start()
    for (const h of ["m:1", "m:2"]) await hello(t, h)
    const newer = poll(t, 5, ["m:1"], 10)
    const other = poll(t, 1, ["m:2"], 2, "line-2")
    await Bun.sleep(200)
    const started = Date.now()
    expect((await poll(t, 4, ["m:1"], 10)).body).toEqual(NOTHING)
    expect(Date.now() - started).toBeLessThan(1000)
    // the newer one is still there, and gets what comes
    const id = t.server.enqueue("m:1", "ping", {})
    expect(brought(await newer)).toEqual({ "m:1": [id] })
    expect((await other).body).toEqual(NOTHING)
  })

  test("a folder that a newer instance serves, or that the server does not know, is named with its error at once; the others are served", async () => {
    const t = await start()
    for (const h of ["m:1", "m:2"]) await hello(t, h)
    await hello(t, "m:2", { instance: "newer" })
    const id = t.server.enqueue("m:1", "ping", {})
    t.server.enqueue("m:2", "ping", {})
    const started = Date.now()
    const res = await poll(t, 1, ["m:1", "m:2", "m:gone"], 10)
    expect(Date.now() - started).toBeLessThan(3000)
    expect(res.status).toBe(200)
    expect(brought(res)).toEqual({ "m:1": [id] })
    expect(errors(res)).toEqual([
      ["m:2", "inst-m:2", 409, "superseded"],
      ["m:gone", "inst-m:gone", 404, "unknown_host"],
    ])
    expect(res.body.hosts[1].error.message).toBe(
      "instance inst-m:2 of host m:2 was superseded by a newer one",
    )
    // a folder superseded while the poll waits: heard at once too
    const waiting = poll(t, 2, ["m:1"], 10)
    await Bun.sleep(200)
    await hello(t, "m:1", { instance: "newer" })
    expect(errors(await waiting)).toEqual([
      ["m:1", "inst-m:1", 409, "superseded"],
    ])
  })

  test("a folder's older plugin and its newer one in one poll: each gets what is its own", async () => {
    const t = await start()
    await hello(t, "m:1", { instance: "older" })
    await hello(t, "m:1", { instance: "newer" })
    const id = t.server.enqueue("m:1", "ping", {})
    const both = [
      { host: "m:1", instance: "older" },
      { host: "m:1", instance: "newer" },
    ]
    for (const folders of [both, [...both].reverse()]) {
      const res = await poll(t, folders === both ? 1 : 2, folders, 5)
      expect(errors(res)).toEqual([["m:1", "older", 409, "superseded"]])
      const served = res.body.hosts.filter((h: any) => h.instructions)
      if (folders !== both) expect(served).toEqual([])
      else
        expect(
          served.map((h: any) => [h.instance, h.instructions[0].id]),
        ).toEqual([["newer", id]])
    }
  })

  test("every folder of the line stays online while it polls, and goes offline once it does not", async () => {
    const t = await start({ offlineAfter: 3 })
    for (const h of ["m:1", "m:2", "m:3"]) await hello(t, h)
    const open = poll(t, 1, ["m:1", "m:2"], 2)
    await Bun.sleep(200)
    // past the offline time on the server's clock: a poll is open for two
    t.clock.advance(10_000)
    t.server.maintenance()
    expect(await hostsOf(t)).toEqual({
      "m:1": true,
      "m:2": true,
      "m:3": false,
    })
    // the end of the poll counts as the last sign of life
    await open
    t.clock.advance(2000)
    t.server.maintenance()
    expect(await hostsOf(t)).toMatchObject({ "m:1": true, "m:2": true })
    t.clock.advance(2000)
    t.server.maintenance()
    expect(await hostsOf(t)).toMatchObject({ "m:1": false, "m:2": false })
    // a poll brings them back
    await poll(t, 2, ["m:1", "m:2"], 0)
    expect(await hostsOf(t)).toMatchObject({ "m:1": true, "m:2": true })
  })

  test("a folder that left the line goes offline, though the line polls on for the others", async () => {
    const t = await start({ offlineAfter: 3 })
    for (const h of ["m:1", "m:2"]) await hello(t, h)
    const first = poll(t, 1, ["m:1", "m:2"], 10)
    await Bun.sleep(200)
    const rest = poll(t, 2, ["m:1"], 1)
    await first
    t.clock.advance(5000)
    t.server.maintenance()
    expect(await hostsOf(t)).toEqual({ "m:1": true, "m:2": false })
    await rest
  })

  // The review before 1.6.9: "seen a moment ago" was judged by a time that
  // lay ahead, and nothing was written until the clock had passed it.
  test("the server's clock is set back: a folder that the line left goes offline in its time", async () => {
    const t = await start({ offlineAfter: 3 })
    for (const h of ["m:1", "m:2"]) await hello(t, h)
    await poll(t, 1, ["m:1", "m:2"], 0)
    t.clock.advance(-3_600_000)
    await poll(t, 2, ["m:1", "m:2"], 0)
    t.clock.advance(5000)
    await poll(t, 3, ["m:1"], 0)
    t.server.maintenance()
    expect(await hostsOf(t)).toEqual({ "m:1": true, "m:2": false })
  })

  test("an older instance does not take a folder back while the line polls for it", async () => {
    const t = await start({ takeoverGraceMs: 0 })
    await hello(t, "m:1", { instance: "older" })
    await hello(t, "m:1", { instance: "newer" })
    const polling = poll(t, 1, [{ host: "m:1", instance: "newer" }], 1)
    await Bun.sleep(100)
    const back = await hello(t, "m:1", { instance: "older", takeover: false })
    expect([back.status, back.body.error.code]).toEqual([409, "host_busy"])
    await polling
    await Bun.sleep(20)
    expect(
      (await hello(t, "m:1", { instance: "older", takeover: false })).status,
    ).toBe(200)
  })

  test("a replaced consumer token ends the line's poll as refused", async () => {
    const t = await start()
    await hello(t, "m:1")
    const waiting = poll(t, 1, ["m:1"], 10)
    await Bun.sleep(200)
    const started = Date.now()
    const rotated = await call(
      t.url,
      t.admin,
      "POST",
      "/v1/tokens/consumer/rotate",
      {},
    )
    expect(rotated.status).toBe(200)
    const res = await waiting
    expect([res.status, res.body.error.code]).toEqual([401, "unauthorized"])
    expect(Date.now() - started).toBeLessThan(3000)
  })

  test("a client that goes away frees its folders", async () => {
    const t = await start({ offlineAfter: 3 })
    await hello(t, "m:1")
    const gone = new AbortController()
    const cut = fetch(`${t.url}/v1/hosts/next`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${t.consumer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        line: "line-1",
        seq: 1,
        wait: 30,
        hosts: [{ host: "m:1", instance: "inst-m:1" }],
      }),
      signal: gone.signal,
    }).then(
      () => "answered",
      () => "cut",
    )
    await Bun.sleep(200)
    gone.abort()
    expect(await cut).toBe("cut")
    await Bun.sleep(300)
    t.clock.advance(5000)
    t.server.maintenance()
    expect(await hostsOf(t)).toEqual({ "m:1": false })
    // what came for it meanwhile is not lost with the poll that is gone
    const id = t.server.enqueue("m:1", "ping", {})
    await hello(t, "m:1")
    expect(brought(await poll(t, 2, ["m:1"], 1))).toEqual({ "m:1": [id] })
  })

  test("it writes nothing for the folders that were seen a moment ago", async () => {
    const t = await start({ offlineAfter: 60 })
    const folders = ["m:1", "m:2", "m:3"]
    for (const h of folders) await hello(t, h)
    const changes = () =>
      (t.server.db.query("SELECT total_changes() AS n").get() as any)
        .n as number
    const before = changes()
    for (let i = 1; i <= 5; i++) await poll(t, i, folders, 0)
    expect(changes() - before).toBe(0)
    // later: once for each
    t.clock.advance(30_000)
    await poll(t, 6, folders, 0)
    expect(changes() - before).toBe(3)
    await poll(t, 7, folders, 0)
    expect(changes() - before).toBe(3)
  })

  test("what is no such poll is refused", async () => {
    const t = await start()
    await hello(t, "m:1")
    const ask = (body: unknown, token = t.consumer) =>
      call(t.url, token, "POST", "/v1/hosts/next", body)
    const good = {
      line: "line-1",
      seq: 1,
      wait: 0,
      hosts: [{ host: "m:1", instance: "inst-m:1" }],
    }
    expect((await ask(good)).status).toBe(200)
    expect((await ask(good, t.admin)).status).toBe(403)
    for (const bad of [
      {},
      { ...good, line: "" },
      { ...good, line: 7 },
      { ...good, line: "x".repeat(300) },
      { ...good, seq: "two" },
      { ...good, seq: -1 },
      { ...good, wait: "long" },
      { ...good, wait: -1 },
      { ...good, hosts: "m:1" },
      { ...good, hosts: [] },
      { ...good, hosts: ["m:1"] },
      { ...good, hosts: [{ host: "m:1" }] },
      { ...good, hosts: [{ instance: "x" }] },
    ]) {
      const res = await ask(bad)
      expect([res.status, res.body.error.code], JSON.stringify(bad)).toEqual([
        400,
        "bad_request",
      ])
    }
  })
})
