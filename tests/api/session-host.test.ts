/*
 * A session stays on its host (1.3.2; the owner, 2026-11-30: "Test first,
 * then change the server so that a second host can't take over a session
 * that is already on another online host, and that host's session.deleted
 * can't delete it"). A session that was exported on one machine and
 * imported on another keeps its ID, and both OpenCodes list it. The server
 * took whoever reported a session last as its host: the hello of the
 * second machine's OpenCode moved a working agent's session to a stale
 * copy, the agent's prompts went there, and a session.deleted from the
 * copy would have marked the session deleted.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

// The agent's machine and the machine with the copy.
const HOME = "spark:1"
const COPY = "mac:1"
const SESSION = "ses_shared"
const AGENT = "team:lead"

// The server of the test: the one that runs now (a test may start it anew
// on the same data).
let t: TestServer
let dataDir = ""
afterEach(async () => {
  await t.server.stop().catch(() => {})
  rmSync(dataDir, { recursive: true, force: true })
})

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const enc = encodeURIComponent
const agent = async () => (await owner("GET", `/v1/agents/${AGENT}`)).body.agent
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history as any[]
const tokenFor = (host: string) =>
  call(
    t.url,
    t.consumer,
    "POST",
    `/v1/hosts/${enc(host)}/sessions/${SESSION}/token`,
    { instance: `inst-${host}`, directory: "/work" },
  )
// What waits for a host, taken and acknowledged: the prompts among it.
async function prompts(host: string): Promise<any[]> {
  const out = await instructions(t, host)
  for (const i of out) await ack(t, host, i.id, { ok: true })
  return out.filter((i) => i.type === "inject").map((i) => i.payload)
}
// The owner writes to the agent; whose host gets the prompt?
async function written(text: string): Promise<Record<string, string[]>> {
  const sent = await owner("POST", "/v1/messages", { to: AGENT, text })
  expect(sent.status, JSON.stringify(sent.body)).toBe(201)
  t.clock.advance(2000)
  t.server.tick()
  const got: Record<string, string[]> = {}
  for (const host of [HOME, COPY])
    got[host] = (await prompts(host)).map((p) => p.session)
  return got
}

// A server with the agent's session on its machine, online.
async function start(
  options: Parameters<typeof testServer>[0] = {},
): Promise<void> {
  dataDir = mkdtempSync(join(tmpdir(), "autocode-session-host-"))
  t = await testServer({ dataDir, offlineAfter: 3, ...options })
  expect(
    (
      await owner("PATCH", "/v1/settings", {
        server: { "agent.min_interval": "1s" },
      })
    ).status,
  ).toBe(200)
  await hello(t, HOME)
  await registered(t, HOME, SESSION, AGENT)
  await prompts(HOME)
}

const KEPT =
  "a second host cannot take a session that is on another online host"

describe(KEPT, () => {
  test("its hello lists the session: the session and its agent's prompts stay where they are, and History says the refused claim once", async () => {
    await start()
    expect(await agent()).toMatchObject({ host: HOME, machine: "spark" })
    // the other machine's OpenCode starts: it lists its folder's sessions
    const said = await hello(t, COPY, { sessions: [SESSION, "ses_other"] })
    expect(said.status, JSON.stringify(said.body)).toBe(200)
    expect(await agent()).toMatchObject({ host: HOME, machine: "spark" })
    // the copy is no session of that host: not registered there
    expect(said.body.registered ?? {}).toEqual({})
    // a session of its own goes through
    const mine = await call(
      t.url,
      t.consumer,
      "POST",
      `/v1/hosts/${enc(COPY)}/sessions/ses_other/token`,
      { instance: `inst-${COPY}`, directory: "/work" },
    )
    expect(mine.status).toBe(200)
    // what the owner writes to the agent goes to its own machine
    expect(await written("Use v3.")).toEqual({
      [HOME]: [SESSION],
      [COPY]: [],
    })
    const refused = await history("session.claim_refused")
    expect(refused.map((h) => [h.host, h.session, h.agent, h.data])).toEqual([
      [COPY, SESSION, AGENT, { holder: HOME, by: "hello" }],
    ])
    // a second hello soon after says nothing more
    await hello(t, COPY, { sessions: [SESSION] })
    expect((await history("session.claim_refused")).length).toBe(1)
    expect(await agent()).toMatchObject({ host: HOME })
    // an hour later it is said again
    t.clock.advance(3_600_000)
    await instructions(t, HOME)
    await hello(t, COPY, { sessions: [SESSION] })
    expect((await history("session.claim_refused")).length).toBe(2)
    expect(await history("session.moved")).toEqual([])
  })

  test("its session.created, a token request and its turns are not taken: the copy cannot act for the agent", async () => {
    await start()
    await hello(t, COPY)
    await report(t, COPY, [
      { type: "session.created", session: SESSION, directory: "/copy" },
    ])
    expect(await agent()).toMatchObject({ host: HOME, directory: "/work" })
    // no token for the copy
    const refused = await tokenFor(COPY)
    expect(refused.status, JSON.stringify(refused.body)).toBe(409)
    expect(refused.body.error).toMatchObject({
      code: "session_elsewhere",
      message:
        `session ${SESSION} belongs to host ${HOME}, which is online; ` +
        "this copy of it cannot act for it",
    })
    expect(await agent()).toMatchObject({ host: HOME })
    // the holder still gets one
    expect((await tokenFor(HOME)).status).toBe(200)
    // a turn in the copy is not the agent's: it stays idle, on its host
    await report(t, COPY, [{ type: "turn.started", session: SESSION }])
    expect(await agent()).toMatchObject({ host: HOME, status: "idle" })
    await report(t, HOME, [{ type: "turn.started", session: SESSION }])
    expect(await agent()).toMatchObject({ host: HOME, status: "working" })
    // nor does the copy's end of a turn end the agent's
    await report(t, COPY, [
      { type: "turn.ended", session: SESSION, outcome: "succeeded" },
    ])
    expect(await agent()).toMatchObject({ status: "working" })
    expect(
      (await history("session.claim_refused")).map((h) => h.data.by),
    ).toEqual(["session.created"])
  })

  test("the copy's session.deleted does not delete the session; the holder's does", async () => {
    await start()
    const token = await registeredToken()
    await hello(t, COPY, { sessions: [SESSION] })
    const gone = await report(t, COPY, [
      { type: "session.deleted", session: SESSION },
    ])
    expect(gone.status).toBe(200)
    expect(await agent()).toMatchObject({ host: HOME, status: "idle" })
    expect(await history("session.deleted")).toEqual([])
    // the agent's token still works
    expect((await call(t.url, token, "GET", "/v1/me")).body).toMatchObject({
      registered: true,
      agent: { id: AGENT },
    })
    expect(await written("Still there?")).toEqual({
      [HOME]: [SESSION],
      [COPY]: [],
    })
    // deleted where it lives, it is deleted
    await report(t, HOME, [{ type: "session.deleted", session: SESSION }])
    expect((await history("session.deleted")).length).toBe(1)
    expect((await call(t.url, token, "GET", "/v1/me")).status).toBe(401)
  })

  test("not even while the holder is offline: nobody takes a session in order to delete it", async () => {
    await start()
    await hello(t, COPY)
    // the agent's machine is not heard from; the copy's is
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    expect(await agent()).toMatchObject({ host: HOME, status: "offline" })
    await report(t, COPY, [{ type: "session.deleted", session: SESSION }])
    expect(await history("session.deleted")).toEqual([])
    expect(await agent()).toMatchObject({ host: HOME, status: "offline" })
    // back, the agent is as it was
    await hello(t, HOME, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: HOME, status: "idle" })
  })

  // registered() gave the session's token to nobody here: one more
  async function registeredToken(): Promise<string> {
    const res = await tokenFor(HOME)
    expect(res.status).toBe(200)
    return res.body.token
  }
})

describe("a session still moves where that is meant", () => {
  test("to another machine once its holder is offline; History says so; the first host is refused when it returns", async () => {
    await start()
    await hello(t, COPY)
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    expect(await agent()).toMatchObject({ host: HOME, status: "offline" })
    // the session is used on the other machine now
    await hello(t, COPY, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: COPY, machine: "mac" })
    expect(
      (await history("session.moved")).map((h) => [
        h.host,
        h.session,
        h.agent,
        h.data,
      ]),
    ).toEqual([[COPY, SESSION, AGENT, { from: HOME, by: "hello" }]])
    expect(await written("Go on.")).toEqual({
      [HOME]: [],
      [COPY]: [SESSION],
    })
    // the first machine comes back with its copy: the other one holds it
    await hello(t, HOME, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: COPY })
    expect(
      (await history("session.claim_refused")).map((h) => [h.host, h.data]),
    ).toEqual([[HOME, { holder: COPY, by: "hello" }]])
  })

  test("to another folder of the same machine at once: one OpenCode has a session once", async () => {
    await start()
    const other = "spark:2"
    await hello(t, other)
    await report(t, other, [
      { type: "session.created", session: SESSION, directory: "/moved" },
    ])
    expect(await agent()).toMatchObject({
      host: other,
      machine: "spark",
      directory: "/moved",
    })
    expect((await history("session.moved")).map((h) => h.data)).toEqual([
      { from: HOME, by: "session.created" },
    ])
    expect(await history("session.claim_refused")).toEqual([])
    // and its turns there count
    await report(t, other, [{ type: "turn.started", session: SESSION }])
    expect(await agent()).toMatchObject({ host: other, status: "working" })
  })

  test("a turn of the session on another machine takes it once the holder is offline", async () => {
    await start()
    await hello(t, COPY)
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    await report(t, COPY, [{ type: "turn.started", session: SESSION }])
    expect(await agent()).toMatchObject({ host: COPY, status: "working" })
    expect((await history("session.moved")).map((h) => h.data)).toEqual([
      { from: HOME, by: "turn.started" },
    ])
  })

  test("a session nobody holds yet, and a host's own sessions, are taken as before", async () => {
    await start()
    await hello(t, COPY, { sessions: ["ses_new"] })
    expect(
      (
        await call(
          t.url,
          t.consumer,
          "POST",
          `/v1/hosts/${enc(COPY)}/sessions/ses_new/token`,
          { instance: `inst-${COPY}`, directory: "/work" },
        )
      ).status,
    ).toBe(200)
    // the holder's own reports change nothing and say nothing
    await hello(t, HOME, { sessions: [SESSION] })
    await report(t, HOME, [
      { type: "session.created", session: SESSION, directory: "/work" },
    ])
    expect(await agent()).toMatchObject({ host: HOME })
    expect(await history("session.moved")).toEqual([])
    expect(await history("session.claim_refused")).toEqual([])
  })
})

describe("after a server start", () => {
  test("the first hello does not take the sessions of a host that was online and has not returned yet", async () => {
    await start()
    const { clock } = t
    // both machines were online when the server stopped
    await hello(t, COPY)
    await t.server.stop()
    // it starts again 20 seconds later: nobody was heard from meanwhile
    clock.advance(20_000)
    t = await testServer({ dataDir, clock, offlineAfter: 3 })
    t.server.maintenance()
    // the copy's machine says hello first
    await hello(t, COPY, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: HOME })
    expect((await history("session.claim_refused")).map((h) => h.data)).toEqual(
      [{ holder: HOME, by: "hello" }],
    )
    // the agent's machine returns, and all is as before
    await hello(t, HOME, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: HOME, status: "idle" })
    expect(await written("Back?")).toEqual({ [HOME]: [SESSION], [COPY]: [] })
  })

  test("a host that does not return within the offline time gives its sessions up", async () => {
    await start()
    const { clock } = t
    await hello(t, COPY)
    await t.server.stop()
    clock.advance(20_000)
    t = await testServer({ dataDir, clock, offlineAfter: 3 })
    // the offline time passes after the start; only the copy's machine
    // was heard from
    clock.advance(4000)
    await instructions(t, COPY).catch(() => [])
    t.server.maintenance()
    await hello(t, COPY, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: COPY })
  })
})
