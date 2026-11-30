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

describe("what else a copy cannot do, and what the owner is told", () => {
  const QUESTION = {
    type: "ask.opened",
    kind: "question",
    session: SESSION,
    ref: "frm_1",
    title: "Questions",
    questions: [
      {
        key: "q0",
        header: "Which fold?",
        question: "Which fold split should I use?",
        multiple: false,
        options: [{ label: "v3", description: "folds v3" }],
      },
    ],
  }
  const inbox = async (kind: string) =>
    ((await owner("GET", "/v1/inbox")).body.items as any[]).filter(
      (i) => i.kind === kind,
    )

  // The review before 1.3.2.
  test("the copy's asks and costs are not the agent's: an open question stays open, nothing is spent", async () => {
    await start()
    await hello(t, COPY)
    await report(t, HOME, [QUESTION])
    expect((await inbox("question")).length).toBe(1)
    // the copy has no such form: neither its list, at a hello or later,
    // nor its word that the form was answered ends the agent's question
    await hello(t, COPY, { sessions: [SESSION], pending: { [SESSION]: [] } })
    await report(t, COPY, [
      { type: "asks.pending", pending: { [SESSION]: [] } },
      { type: "ask.settled", session: SESSION, ref: "frm_1", how: "answered" },
      {
        type: "cost",
        session: SESSION,
        usd: 5,
        context: 1000,
        limit: 200_000,
        model: "fake/main",
      },
    ])
    expect((await inbox("question")).length).toBe(1)
    expect((await agent()).cost.today_usd).toBe(0)
    // nor does a question of the copy become the agent's
    await report(t, COPY, [{ ...QUESTION, ref: "frm_2" }])
    expect((await inbox("question")).length).toBe(1)
    // the holder's own list still ends what is gone
    await report(t, HOME, [
      { type: "asks.pending", pending: { [SESSION]: [] } },
    ])
    expect((await inbox("question")).length).toBe(0)
  })

  test("a refused claim on an agent's session opens one alert for the owner: where the copy is, where the agent stays, and that the copy can be deleted", async () => {
    await start()
    await hello(t, COPY, { sessions: [SESSION] })
    const alerts = await inbox("alert")
    expect(alerts.map((a) => [a.title, a.agent])).toEqual([
      [`Host ${COPY} has a copy of ${AGENT}'s session`, AGENT],
    ])
    expect(alerts[0].body ?? alerts[0].text).toBe(
      `Host ${COPY} (machine mac) reported session ${SESSION}, which is ` +
        `${AGENT}'s and lives on host ${HOME} (machine spark). Autocode ` +
        "keeps the agent where it is: the copy gets no prompts and no " +
        "token. A session that was exported and imported has the same ID " +
        "on both machines. Delete the copy on mac (opencode session delete " +
        `${SESSION}): that is safe while the Agents tab shows ${AGENT} on ` +
        `${HOME}.`,
    )
    // once: not at the next refusal, nor after the owner closed it
    t.clock.advance(3_600_000)
    await instructions(t, HOME)
    await hello(t, COPY, { sessions: [SESSION] })
    expect((await history("session.claim_refused")).length).toBe(2)
    expect((await inbox("alert")).length).toBe(1)
    await owner("POST", `/v1/inbox/${alerts[0].id}/close`)
    t.clock.advance(3_600_000)
    await instructions(t, HOME)
    await hello(t, COPY, { sessions: [SESSION] })
    expect((await inbox("alert")).length).toBe(0)
  })

  /*
   * The second look of the review: with the holder offline the other
   * session may be the one that should be the agent's now (the agent was
   * taken to a new machine; a machine got another name). The alert then
   * names no "copy" to delete: it says how to take the agent there, or
   * that an old copy can go.
   */
  test("with the holder offline the alert takes no side: how the agent goes there, or that an old copy can be deleted", async () => {
    await start()
    await hello(t, COPY)
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    await hello(t, COPY, { sessions: [SESSION] })
    const alerts = await inbox("alert")
    expect(alerts.map((a) => [a.title, a.agent])).toEqual([
      [`Host ${COPY} also has ${AGENT}'s session`, AGENT],
    ])
    expect(alerts[0].body ?? alerts[0].text).toBe(
      `Host ${COPY} (machine mac) reported session ${SESSION}, which is ` +
        `${AGENT}'s and lives on host ${HOME} (machine spark), which is ` +
        "offline. Autocode keeps the agent where it is: a session does " +
        "not move because another machine has it. A session that was " +
        "exported and imported has the same ID on both machines. If " +
        `${AGENT} should work on mac now, write a prompt in its session ` +
        "there: that turn takes it. If the session on mac is an old " +
        `copy, delete it there (opencode session delete ${SESSION}): a ` +
        "deletion on another machine never deletes the agent's session.",
    )
  })
})

describe("a session still moves where that is meant", () => {
  /*
   * The review before 1.3.2: a hello only lists what a folder has. If that
   * alone moved an agent's session once its machine was away for a minute
   * (a reboot), the machine with the copy would take the agent, and the
   * agent's own machine would be the one refused when it returns.
   */
  test("an agent's session goes to another machine only when it is USED there, and only while its holder is offline: listed there, it stays", async () => {
    await start()
    await hello(t, COPY)
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    expect(await agent()).toMatchObject({ host: HOME, status: "offline" })
    // the other machine lists it, and says that it appeared there
    await hello(t, COPY, { sessions: [SESSION] })
    await report(t, COPY, [
      { type: "session.created", session: SESSION, directory: "/copy" },
    ])
    expect(await agent()).toMatchObject({
      host: HOME,
      status: "offline",
      directory: "/work",
    })
    expect(
      (await history("session.claim_refused")).map((h) => [h.host, h.data]),
    ).toEqual([[COPY, { holder: HOME, by: "hello" }]])
    expect(await history("session.moved")).toEqual([])
    // the agent's machine returns: nothing was taken from it
    await hello(t, HOME, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: HOME, status: "idle" })
    expect(await written("Back?")).toEqual({ [HOME]: [SESSION], [COPY]: [] })
  })

  test("used on another machine while its holder is offline (a tool there asks for its token), it moves: History says so, the tokens of before end, the first host is refused when it returns", async () => {
    await start()
    const before = (await tokenFor(HOME)).body.token as string
    expect((await call(t.url, before, "GET", "/v1/me")).status).toBe(200)
    await hello(t, COPY)
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    const got = await tokenFor(COPY)
    expect(got.status, JSON.stringify(got.body)).toBe(200)
    expect(await agent()).toMatchObject({ host: COPY, machine: "mac" })
    expect(
      (await history("session.moved")).map((h) => [
        h.host,
        h.session,
        h.agent,
        h.data,
      ]),
    ).toEqual([[COPY, SESSION, AGENT, { from: HOME, by: "token" }]])
    // the new holder's plugin is told that the session is the agent's (a
    // token request gets its token as its answer: no instruction for one)
    expect(
      (await instructions(t, COPY))
        .filter((i) => i.type === "token" || i.type === "registration")
        .map((i) => [i.type, i.payload]),
    ).toEqual([["registration", { session: SESSION, agent: AGENT }]])
    // what the first machine's plugin holds no longer acts for the agent
    expect((await call(t.url, before, "GET", "/v1/me")).status).toBe(401)
    expect(
      (await call(t.url, got.body.token, "GET", "/v1/me")).body,
    ).toMatchObject({ registered: true, agent: { id: AGENT } })
    expect(await written("Go on.")).toEqual({
      [HOME]: [],
      [COPY]: [SESSION],
    })
    // the first machine comes back with its copy: the other one holds it
    await hello(t, HOME, { sessions: [SESSION] })
    expect((await tokenFor(HOME)).status).toBe(409)
    expect(await agent()).toMatchObject({ host: COPY })
    expect(
      (await history("session.claim_refused")).map((h) => [h.host, h.data]),
    ).toEqual([[HOME, { holder: COPY, by: "hello" }]])
    // deleted where it lives now, it is deleted
    await report(t, COPY, [{ type: "session.deleted", session: SESSION }])
    expect((await history("session.deleted")).length).toBe(1)
  })

  test("a session that is no agent's goes to the machine that lists it once its holder is offline, as before", async () => {
    await start()
    await hello(t, HOME, { sessions: [SESSION, "ses_plain"] })
    await hello(t, COPY)
    // while the holder is online it stays, without an alert (no agent)
    await hello(t, COPY, { sessions: ["ses_plain"] })
    expect(
      (await history("session.claim_refused")).map((h) => h.session),
    ).toEqual(["ses_plain"])
    expect(await history("session.moved")).toEqual([])
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    await hello(t, COPY, { sessions: ["ses_plain"] })
    expect(
      (await history("session.moved")).map((h) => [h.host, h.session, h.data]),
    ).toEqual([[COPY, "ses_plain", { from: HOME, by: "hello" }]])
    expect(
      (await owner("GET", "/v1/inbox")).body.items.filter(
        (i: any) => i.kind === "alert",
      ),
    ).toEqual([])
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
    // listed by the first folder again, it is there again
    await hello(t, HOME, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: HOME, machine: "spark" })
    expect((await history("session.moved")).map((h) => h.data.by)).toEqual([
      "hello",
      "session.created",
    ])
    expect(await history("session.claim_refused")).toEqual([])
  })

  // The review before 1.3.2: every folder's plugin of a machine sees the
  // deletion of a session of that OpenCode, and reports it.
  test("a deletion that another folder of the same machine reports is the session's: it counts, and is no refused claim", async () => {
    await start()
    const other = "spark:2"
    await hello(t, other)
    await report(t, other, [{ type: "session.deleted", session: SESSION }])
    expect(
      (await history("session.deleted")).map((h) => [h.session, h.agent]),
    ).toEqual([[SESSION, AGENT]])
    expect(await history("session.claim_refused")).toEqual([])
    expect(await history("session.moved")).toEqual([])
  })

  test("a turn of the session on another machine takes it once the holder is offline", async () => {
    await start()
    const before = (await tokenFor(HOME)).body.token as string
    await hello(t, COPY)
    t.clock.advance(4000)
    await instructions(t, COPY)
    t.server.maintenance()
    await report(t, COPY, [{ type: "turn.started", session: SESSION }])
    expect(await agent()).toMatchObject({ host: COPY, status: "working" })
    expect((await history("session.moved")).map((h) => h.data)).toEqual([
      { from: HOME, by: "turn.started" },
    ])
    // the tokens of before end, and the new host's plugin is told to get
    // one of its own
    expect((await call(t.url, before, "GET", "/v1/me")).status).toBe(401)
    // (the second look of the review: without the registration its plugin
    // took the session for nobody's, reported no costs and forwarded no
    // questions until its next hello)
    expect(
      (await instructions(t, COPY))
        .filter((i) => i.type === "token" || i.type === "registration")
        .map((i) => [i.type, i.payload]),
    ).toEqual([
      ["token", { session: SESSION }],
      ["registration", { session: SESSION, agent: AGENT }],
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

  test("a host that does not return within the offline time no longer holds its sessions back: one that is used elsewhere moves", async () => {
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
    // listed there, the agent's session still stays
    await hello(t, COPY, { sessions: [SESSION] })
    expect(await agent()).toMatchObject({ host: HOME, status: "offline" })
    // used there, it moves
    expect((await tokenFor(COPY)).status).toBe(200)
    expect(await agent()).toMatchObject({ host: COPY })
  })
})
