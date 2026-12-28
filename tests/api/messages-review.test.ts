/*
 * Buffered messages and reply deadlines, what the review before 1.7.0 found:
 * the faults that it proved, each with its test, and the behaviour that no
 * test held. Two servers, for what goes over a link.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import { buffersFrom } from "@autocode/shared"
import { openSql } from "../../server/src/answers.ts"
import {
  ack,
  call,
  FakeClock,
  hello,
  instructions,
  registered,
  report,
  sessionToken,
  settingsRead,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const HOST = "m:1"
const MIN = 60_000
const TOKEN = `acl_${"L".repeat(43)}`
let clock: FakeClock
let started = 0
let t: TestServer
let B: TestServer
let a: string
let b: string
let c: string
const as = (
  token: string,
  method: string,
  path: string,
  body?: unknown,
  on = t,
) => call(on.url, token, method, path, body)
const owner = (method: string, path: string, body?: unknown, on = t) =>
  as(on.admin, method, path, body, on)
const set = async (values: Record<string, unknown>) => {
  await owner("PATCH", "/v1/settings", { server: values })
  settingsRead(t)
}
const send = async (body: any, token = a, on = t) =>
  (await as(token, "POST", "/v1/messages", { to: "team:b", ...body }, on)).body
const close = (id: string, token = a) =>
  as(token, "POST", "/v1/me/inbox/close", { id, text: "why" })
async function go(on = t) {
  on.server.tick()
  const out = await instructions(on, HOST)
  for (const i of out)
    await ack(
      on,
      HOST,
      i.id,
      i.type === "spawn" ? { session: "ses_run1" } : { ok: true },
    )
  for (const i of out.filter((x) => x.type === "inject"))
    if (!i.payload.delivery)
      for (const e of [
        { type: "turn.started" },
        { type: "turn.ended", outcome: "succeeded" },
      ])
        await report(on, HOST, [{ ...e, session: i.payload.session }])
  return out
    .filter((i) => i.type === "inject")
    .map((i) => `${i.payload.session} ${i.payload.text}`)
}
async function minutes(n: number, on = t) {
  const all: string[] = []
  for (let i = 0; i < n; i++) {
    clock.advance(MIN)
    all.push(...(await go(on)))
  }
  return all
}
const link = async (url = B.url) => {
  await owner("POST", "/v1/links", { server: "ci-b", url, token: TOKEN })
  await owner(
    "POST",
    "/v1/links",
    { server: "ci-a", url: t.url, token: TOKEN },
    B,
  )
}
beforeEach(async () => {
  clock = new FakeClock()
  started = 0
  t = await testServer({
    id: "ci-a",
    clock,
    machine: "m",
    offlineAfter: 65,
    ensureService: async () => {
      started++
    },
  })
  B = await testServer({ id: "ci-b", clock })
  for (const s of [t, B]) {
    await owner(
      "PATCH",
      "/v1/settings",
      { server: { "agent.min_interval": "1s", "server.timezone": "UTC" } },
      s,
    )
    await hello(s, HOST, { process: { pid: 7, kind: "service" } })
  }
  a = await registered(t, HOST, "ses_a", "team:a")
  b = await registered(t, HOST, "ses_b", "team:b")
  c = await registered(B, HOST, "ses_c", "lab:b")
  for (let i = 0; i < 2; i++) {
    await go()
    await go(B)
    clock.advance(5000)
  }
})
afterEach(async () => {
  await t.stop()
  await B.stop()
})

test("kept ones load no folder before their time", async () => {
  await send({ text: "Kept.", buffer: true })
  clock.advance(2 * MIN)
  t.server.maintenance()
  expect(t.server.db.query("SELECT online FROM hosts").all()).toEqual([
    { online: 0 },
  ])
  t.server.tick()
  await Bun.sleep(150)
  expect(started).toBe(0)
  clock.advance(9 * MIN)
  t.server.tick()
  await Bun.sleep(150)
  expect(started).toBe(1)
})

test("a kept one does not make a compaction notice pass agent.min_interval", async () => {
  await set({ "agent.compact_at": "50%", "agent.min_interval": "10m" })
  await send({ text: "Now." })
  clock.advance(11 * MIN)
  expect((await go()).join()).toContain("Now.")
  await send({ text: "Kept.", buffer: true })
  await report(t, HOST, [
    { type: "turn.started", session: "ses_b" },
    {
      type: "cost",
      session: "ses_b",
      usd: 0.01,
      context: 150_000,
      limit: 200_000,
      model: "fake/main",
      step: "st_1",
    },
    { type: "turn.ended", session: "ses_b", outcome: "succeeded" },
  ])
  clock.advance(MIN)
  expect(await go()).toEqual([])
})

test("an agent looked at for another reason does not get them early", async () => {
  await send({ text: "Kept.", buffer: true })
  // told of a compaction that is not due any more
  t.server.db.run("UPDATE agents SET compact_notified = 1 WHERE id = 'team:b'")
  clock.advance(MIN)
  expect(await go()).toEqual([])
})

test("what the owner sends is not kept, whatever the rule", async () => {
  await set({ "agent.buffer_from": "*" })
  await send({ text: "The owner's." }, t.admin)
  expect((await go()).join()).toContain("The owner's.")
})

test("close of a message to the owner ends its deadline", async () => {
  const [m] = (await send({ to: "owner", text: "?", answer_by: "20m" }))
    .messages
  expect((await close(m.id)).status).toBe(200)
  expect(await minutes(25)).toEqual([])
})

test("replaces ends the wait for an answer to the earlier one", async () => {
  const [m] = (await send({ text: "?", answer_by: "20m" })).messages
  await go()
  await send({ text: "Never mind.", replaces: m.id })
  expect((await minutes(25)).join()).not.toContain("no answer")
})

test("an answer over a link ends the reminder where it was written", async () => {
  await link()
  const [m] = (
    await send({ to: "ci-b/lab:b", text: "?", answer_by: "40m", remind: true })
  ).messages
  await go(B)
  await send({ to: "ci-a/team:a", text: "Yes.", reply_to: m.id }, c, B)
  expect((await minutes(45, B)).join()).not.toContain("answer due")
})

test("what is no flag and no time is refused", async () => {
  await link()
  const hand = (more: any) =>
    as(
      TOKEN,
      "POST",
      "/v1/links/messages",
      {
        from_server: "ci-a",
        to_server: "ci-b",
        message: {
          id: "m_00000000000000000001",
          from: "x:y",
          to: "lab:b",
          subject: "",
          text: "Hi.",
          ...more,
        },
      },
      B,
    )
  for (const bad of [
    { buffer: "yes" },
    { remind: 1 },
    { answer_by: "soon" },
    { answer_by: -1 },
  ])
    expect((await hand(bad)).status, JSON.stringify(bad)).toBe(400)
  for (const bad of [{ buffer: "yes" }, { remind: 1, answer_by: "40m" }])
    expect((await send({ text: "x", ...bad })).error?.code).toBe("bad_request")
})

test("the receiver's server records nothing of a linked sender's hour", async () => {
  await link()
  await send({ to: "ci-b/lab:b", text: "?", answer_by: "20m" })
  await minutes(25, B)
  const kinds = (
    await owner("GET", "/v1/history?limit=200", undefined, B)
  ).body.history.map((e: any) => e.kind)
  expect(kinds).not.toContain("message.no_answer")
})

test("no reminder of one that is not read, or was read only in the last quarter", async () => {
  await owner("POST", "/v1/agents/team%3Ab/pause")
  await send({ text: "?", answer_by: "40m", remind: true })
  expect(await minutes(35)).toEqual([])
  expect(
    t.server.db
      .query(
        "SELECT COUNT(*) AS n FROM messages WHERE from_id = 'autocode' AND subject LIKE 'answer due%'",
      )
      .get(),
  ).toEqual({ n: 0 })
  await owner("POST", "/v1/agents/team%3Ab/resume")
  const got = await minutes(4)
  expect(got.length).toBe(1)
  expect(got[0]).toContain(", answer by ")
})

test("the notice says what became of it", async () => {
  await owner("POST", "/v1/agents/team%3Ab/pause")
  await send({ text: "?", answer_by: "20m" })
  await owner("DELETE", "/v1/agents/team%3Ab")
  expect((await minutes(21)).join()).toContain("it was dropped unread")
  await send({ to: "owner", text: "?", answer_by: "20m" })
  const [item] = (await owner("GET", "/v1/inbox")).body.items
  await owner("POST", `/v1/inbox/${item.id}/close`)
  expect((await minutes(21)).join()).toContain("it is closed in the Inbox")
  await link()
  await send({ to: "ci-b/lab:b", text: "?", answer_by: "20m" })
  expect((await minutes(21)).join()).toContain("handed to its server")
})

test("an older server gets it without any of the three", async () => {
  const got: any[] = []
  const old = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path !== "/v1/links/messages")
        return fetch(B.url + path, { headers: req.headers })
      const m = ((await req.json()) as any).message
      got.push(m)
      const extra = Object.keys(m).find((k) =>
        ["buffer", "answer_by", "remind"].includes(k),
      )
      if (extra)
        return Response.json(
          { error: { code: "bad_request", message: `unknown field ${extra}` } },
          { status: 400 },
        )
      return Response.json({ id: m.id, to: m.to }, { status: 201 })
    },
  })
  try {
    await link(`http://127.0.0.1:${old.port}`)
    const r = await send({
      to: "ci-b/lab:b",
      text: "?",
      answer_by: "20m",
      remind: true,
    })
    expect(r.error).toBeUndefined()
    expect(got.length).toBe(2)
  } finally {
    old.stop(true)
  }
})

test("every part of the rule counts", () => {
  expect(buffersFrom("a:b, c:*", "c:d")).toBe(true)
  expect(buffersFrom("a:b, c:*", "d:c")).toBe(false)
})

// The faults.

const wake = (more: Record<string, unknown>) =>
  as(b, "PUT", "/v1/me/wakes/w", { text: "Look.", ...more })
const waitFor = (seconds: number, more: Record<string, unknown> = {}) =>
  as(b, "POST", "/v1/me/messages/read", { wait: seconds, ...more })
const dead = async () => {
  await link()
  // (nothing listens there)
  await owner("POST", "/v1/links", {
    server: "ci-b",
    url: "http://127.0.0.1:9",
    token: TOKEN,
  })
}

test("a check that skips its wake sends no kept message early", async () => {
  await wake({ trigger: "every 2m", check: "exit 1" })
  await send({ text: "Kept.", buffer: true })
  const early: string[] = []
  for (let i = 0; i < 9; i++) {
    clock.advance(MIN)
    t.server.tick()
    for (const i of await instructions(t, HOST)) {
      await ack(t, HOST, i.id, i.type === "check" ? { exit: 1 } : { ok: true })
      if (i.type === "inject") early.push(String(i.payload.text))
    }
    t.server.tick()
    for (const i of await instructions(t, HOST)) {
      await ack(t, HOST, i.id, { ok: true })
      if (i.type === "inject") early.push(String(i.payload.text))
    }
  }
  expect(early).toEqual([])
  expect((await minutes(2)).join()).toContain("Kept.")
})

test("nor does a check that runs longer than agent.check_timeout; an urgent one goes then, and takes it along", async () => {
  await wake({ trigger: "in 3m", check: "sleep 300", check_timeout: "9m" })
  await send({ text: "Kept.", buffer: true })
  const got: string[] = []
  const pass = async () => {
    clock.advance(MIN)
    t.server.tick()
    for (const i of await instructions(t, HOST))
      if (i.type === "inject") {
        got.push(String(i.payload.text))
        await ack(t, HOST, i.id, { ok: true })
      }
  }
  for (let i = 0; i < 6; i++) await pass()
  expect(got).toEqual([])
  await send({ text: "Now." })
  for (let i = 0; i < 2; i++) await pass()
  expect(got.length).toBe(1)
  expect(got[0]).toContain("> Kept.")
  expect(got[0]).toContain("> Now.")
})

test("a linked server's time that no clock has is refused, and stops nobody", async () => {
  await link()
  const hand = (answer_by: number) =>
    as(
      TOKEN,
      "POST",
      "/v1/links/messages",
      {
        from_server: "ci-a",
        to_server: "ci-b",
        message: {
          id: "m_00000000000000000001",
          from: "x:y",
          to: "lab:b",
          subject: "",
          text: "Hi.",
          answer_by,
        },
      },
      B,
    )
  for (const bad of [Number.MAX_SAFE_INTEGER, clock.now() + 32 * 24 * 60 * MIN])
    expect((await hand(bad)).status, String(bad)).toBe(400)
  await owner("POST", "/v1/messages", { to: "lab:b", text: "Mine." }, B)
  expect((await as(c, "GET", "/v1/me", undefined, B)).status).toBe(200)
  expect((await minutes(2, B)).join()).toContain("> Mine.")
  // the other clock may be a little ahead
  expect((await hand(clock.now() + 30.5 * 24 * 60 * MIN)).status).toBe(201)
})

test("a wait's call that another one follows ends without kept messages; the last one takes them", async () => {
  await send({ text: "Kept.", buffer: true })
  const more = await waitFor(0, { more: true })
  expect(more.body.messages).toEqual([])
  expect((await waitFor(0, { more: 1 })).status).toBe(400)
  expect((await waitFor(0)).body.messages.length).toBe(1)
})

test("an answer goes at once, also with buffer=true", async () => {
  const [m] = (await send({ text: "?", answer_by: "5m" })).messages
  await go()
  clock.advance(2000)
  const answer = await send(
    { to: "team:a", text: "Card 3.", reply_to: m.id, buffer: true },
    b,
  )
  expect(answer.messages[0].kept_until).toBeUndefined()
  expect((await go()).join()).toContain("> Card 3.")
})

test("an answer taken back, or replaced by what is none, is no answer; with a second one it is", async () => {
  const paused = async (work: () => Promise<unknown>) => {
    await owner("POST", "/v1/agents/team%3Aa/pause")
    await work()
    await owner("POST", "/v1/agents/team%3Aa/resume")
  }
  const ask = async () => {
    const [m] = (await send({ text: "?", answer_by: "30m" })).messages
    await go()
    return m.id as string
  }
  const answer = async (id: string, more: Record<string, unknown> = {}) =>
    (await send({ to: "team:a", text: "3.", reply_to: id, ...more }, b))
      .messages[0].id as string
  const one = await ask()
  await paused(async () => close(await answer(one), b))
  expect((await minutes(40)).join()).toContain(`your message ${one}`)
  const two = await ask()
  await paused(async () => {
    const id = await answer(two)
    await send({ to: "team:a", text: "Wrong thread.", replaces: id }, b)
  })
  expect((await minutes(40)).join()).toContain(`your message ${two}`)
  // (replaced by another answer, or one of two taken back)
  const three = await ask()
  await paused(async () => answer(three, { replaces: await answer(three) }))
  const four = await ask()
  await paused(async () => {
    const id = await answer(four)
    await answer(four)
    await close(id, b)
  })
  expect((await minutes(40)).join()).not.toContain("No answer")
  // one that its sender gave up itself does not come back
  const five = await ask()
  await paused(async () => {
    await close(five)
    await close(await answer(five), b)
  })
  expect((await minutes(40)).join()).not.toContain("No answer")
})

test("one that waits for its link is taken back or replaced; the owner's list does not call it buffered", async () => {
  await dead()
  const sent = await send({ to: "ci-b/lab:b", text: "Wrong.", buffer: true })
  expect(sent.waiting.length).toBe(1)
  const { id } = sent.messages[0]
  const list = (await owner("GET", "/v1/messages")).body.messages
  expect(list.find((m: any) => m.id === id).buffered).toBeUndefined()
  expect((await close(id)).body).toMatchObject({
    taken_back: true,
    message: { state: "dropped" },
  })
  expect((await close(id)).status).toBe(409)
  await link()
  await go()
  await t.server.linksIdle()
  expect((await minutes(3, B)).join()).not.toContain("Wrong.")
})

test("an urgent message goes before kept ones that fill the prompt", async () => {
  await send({ text: "k".repeat(31_990), buffer: true })
  clock.advance(MIN)
  await send({ text: "Stop the run now." })
  const [text] = await go()
  expect(text).toContain("> Stop the run now.")
  expect(text).not.toContain("kkkk")
  // what did not fit stays kept, and comes at its time
  expect(await minutes(5)).toEqual([])
  expect((await minutes(6)).join()).toContain("kkkk")
})

test("the owner sees until when an answer is wanted, while it is", async () => {
  await send({ to: "owner", subject: "s", text: "Which?", answer_by: "30m" })
  const item = async () => (await owner("GET", "/v1/inbox")).body.items[0]
  const { id, answer_by } = await item()
  expect(Date.parse(answer_by) - clock.now()).toBeGreaterThan(29 * MIN)
  // closed by the item's own ID: nothing is waited for any more
  expect((await close(id)).status).toBe(200)
  expect(await minutes(35)).toEqual([])
})

test("one that its link gave up is told once, not again at its time", async () => {
  await dead()
  await send({ to: "ci-b/lab:b", text: "?", answer_by: "30m" })
  await owner("DELETE", "/v1/links/ci-b")
  const got = await minutes(35)
  expect(got.length).toBe(1)
  expect(got[0]).toContain("message not delivered")
})

test("one not handed over by its time: the notice says so", async () => {
  await dead()
  const sent = await send({ to: "ci-b/lab:b", text: "?", answer_by: "30m" })
  // (the send says until when it waits, as for an agent here)
  expect(sent.messages[0].answer_by).toBeString()
  expect((await minutes(35)).join()).toContain(
    "it was not handed to its server yet",
  )
})

test("a reply that its link refused, or gave up, does not end the wait there", async () => {
  await link()
  await send({ to: "ci-b/lab:b", text: "?", answer_by: "40m", remind: true })
  await go(B)
  const [q] = (
    await owner("GET", "/v1/messages", undefined, B)
  ).body.messages.filter((m: any) => m.from === "ci-a/team:a")
  const open = async () =>
    (await as(c, "GET", "/v1/me", undefined, B)).body.answers?.others.length
  const reply = (to: string) => send({ to, text: "!", reply_to: q.id }, c, B)
  expect((await reply("ci-a/team:x")).error.code).toBe("no_recipient")
  expect(await open()).toBe(1)
  await owner(
    "POST",
    "/v1/links",
    { server: "ci-a", url: "http://127.0.0.1:9", token: TOKEN },
    B,
  )
  await reply("ci-a/team:a")
  expect(await open()).toBeUndefined()
  await owner("DELETE", "/v1/links/ci-a", undefined, B)
  expect(await open()).toBe(1)
})

test("a deadline that is further than the history is kept: told all the same", async () => {
  await set({ "server.history_days": 1 })
  await send({ text: "?", answer_by: "3d" })
  await go()
  const got: string[] = []
  for (let i = 0; i < 74; i++) {
    clock.advance(60 * MIN)
    t.server.maintenance()
    // (its host is there all the time)
    await hello(t, HOST, { process: { pid: 7, kind: "service" } })
    got.push(...(await go()))
  }
  expect(got.join()).toContain("no answer from team:b")
})

test("another agent under a freed ID hears nothing of the earlier one's messages", async () => {
  await send({ text: "?", answer_by: "30m", remind: true })
  await go()
  await owner("POST", "/v1/agents/team%3Ab/pause")
  await send({ text: "Unread?", answer_by: "30m" })
  await owner("DELETE", "/v1/agents/team%3Aa")
  await owner("DELETE", "/v1/agents/team%3Ab")
  clock.advance(1000)
  const y = await registered(t, HOST, "ses_y", "team:a")
  const z = await registered(t, HOST, "ses_z", "team:b")
  for (const token of [y, z])
    expect((await as(token, "GET", "/v1/me")).body.answers).toBeUndefined()
  expect((await minutes(35)).join()).not.toMatch(/no answer|answer due/)
})

test("close and replaces say what became of the message", async () => {
  const [one] = (await send({ text: "One.", buffer: true })).messages
  await close(one.id)
  const res = await send({ text: "Two.", replaces: one.id })
  expect(res.replaced).toEqual({
    id: one.id,
    taken_back: false,
    state: "dropped",
  })
  await owner("POST", "/v1/agents/team%3Ab/pause")
  const [two] = (await send({ text: "?", answer_by: "30m" })).messages
  await owner("DELETE", "/v1/agents/team%3Ab")
  expect((await close(two.id)).body).toMatchObject({
    taken_back: false,
    deadline_ended: true,
    message: { state: "dropped" },
  })
})

test("the owner takes back what they sent, or stops waiting for its answer", async () => {
  const mine = async (body: Record<string, unknown>) =>
    (await send(body, t.admin)).messages[0].id as string
  const back = (id: string, body: unknown = {}) =>
    owner("POST", `/v1/messages/${id}/close`, body)
  const one = await mine({ text: "Kept.", buffer: true })
  expect((await back(one, { text: "no" })).body.taken_back).toBe(true)
  const two = await mine({ text: "?", answer_by: "20m" })
  await go()
  expect((await back(two)).body).toMatchObject({
    taken_back: false,
    deadline_ended: true,
  })
  await minutes(25)
  expect((await owner("GET", "/v1/inbox")).body.items).toEqual([])
  // only their own
  const [theirs] = (await send({ text: "x", buffer: true })).messages
  expect((await back(theirs.id)).status).toBe(404)
})

test("a bare number is no time", async () => {
  expect((await send({ text: "?", answer_by: "2230" })).error?.code).toBe(
    "bad_request",
  )
})

test("what others wait for is read from the deadlines' own index", () => {
  const plan = (sql: string) =>
    (t.server.db.query(`EXPLAIN QUERY PLAN ${sql}`).all() as any[])
      .map((r) => r.detail)
      .join()
  for (const side of ["from_id", "to_id"] as const)
    expect(plan(openSql(side, 1).replaceAll("?", "'x'"))).toContain(
      "messages_answer",
    )
})

// The second look, at the fixes.

const pause = (id: string, how = "pause") =>
  owner("POST", `/v1/agents/${encodeURIComponent(id)}/${how}`)
const run = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
const job = async () => {
  await owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    to: "owner",
    timeout: "2h",
  })
  await owner("POST", "/v1/jobs/mail/run")
  await go()
  await go()
  const token = await sessionToken(t, HOST, "ses_run1")
  await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
  return token
}
const ends = (reply: string) =>
  report(t, HOST, [
    { type: "turn.ended", session: "ses_run1", outcome: "succeeded", reply },
  ])

test("an answer sent to two: the asker's copy is taken back, the other's is no answer", async () => {
  await registered(t, HOST, "ses_x", "team:x")
  const [m] = (await send({ text: "?", answer_by: "30m" })).messages
  await go()
  await pause("team:a")
  const r = await send({ to: "team:a,team:x", text: "3.", reply_to: m.id }, b)
  const mine = r.messages.find((x: any) => x.to === "team:a").id
  expect((await close(mine, b)).body.taken_back).toBe(true)
  await pause("team:a", "resume")
  expect((await minutes(40)).join()).toContain("no answer from team:b")
})

test("the same when the other's copy sorts first", async () => {
  await registered(t, HOST, "ses_x", "aaa:x")
  const [m] = (await send({ text: "?", answer_by: "30m" })).messages
  await go()
  await pause("team:a")
  const r = await send({ to: "team:a,aaa:x", text: "3.", reply_to: m.id }, b)
  const mine = r.messages.find((x: any) => x.to === "team:a").id
  expect((await close(mine, b)).body.taken_back).toBe(true)
  await pause("team:a", "resume")
  expect((await minutes(40)).join()).toContain("no answer from team:b")
})

test("a run whose question is answered to somebody else does not wait for good", async () => {
  const token = await job()
  const [m] = (await send({ text: "Ready?", answer_by: "20m" }, token)).messages
  await ends("I wait for team:b.")
  await go()
  clock.advance(2000)
  await send({ to: "owner", text: "Told you.", reply_to: m.id }, b)
  const got = await minutes(60)
  expect(got.filter((x) => x.startsWith("ses_run1")).length).toBeGreaterThan(0)
})

test("the sender's close ends the wait also after the owner closed the item", async () => {
  const [m] = (await send({ to: "owner", text: "?", answer_by: "30m" }))
    .messages
  const [item] = (await owner("GET", "/v1/inbox")).body.items
  await owner("POST", `/v1/inbox/${item.id}/close`)
  expect((await close(m.id)).body.item).toMatchObject({
    message_id: m.id,
    deadline_ended: true,
  })
  expect((await close(m.id)).status).toBe(409)
  expect((await minutes(35)).join()).not.toContain("no answer")
})

test("the answer proper goes at once also after a first word", async () => {
  await set({ "agent.buffer_from": "team:b" })
  const [m] = (await send({ text: "?", answer_by: "30m" })).messages
  await go()
  clock.advance(2000)
  await send({ to: "team:a", text: "At noon.", reply_to: m.id }, b)
  expect((await go()).join()).toContain("At noon.")
  clock.advance(2000)
  await send({ to: "team:a", text: "Card 3.", reply_to: m.id }, b)
  expect((await go()).join()).toContain("Card 3.")
})

test("so does a late one", async () => {
  await set({ "agent.buffer_from": "team:b" })
  const [m] = (await send({ text: "?", answer_by: "5m" })).messages
  await minutes(7)
  await send({ to: "team:a", text: "Card 3.", reply_to: m.id }, b)
  expect((await go()).join()).toContain("Card 3.")
})

test("a renamed sender whose old ID was taken is still told", async () => {
  await send({ text: "?", answer_by: "30m" })
  await go()
  await as(a, "POST", "/v1/me/rename", { id: "team:old" })
  clock.advance(1000)
  await registered(t, HOST, "ses_n", "team:a")
  const got = await minutes(35)
  expect(got.join()).toContain("ses_a [autocode] no answer")
})

test("a renamed sender is told past server.history_days", async () => {
  await set({ "server.history_days": 1 })
  await send({ text: "?", answer_by: "3d" })
  await go()
  await as(a, "POST", "/v1/me/rename", { id: "team:old" })
  const got: string[] = []
  for (let i = 0; i < 74; i++) {
    clock.advance(60 * MIN)
    t.server.maintenance()
    await hello(t, HOST)
    got.push(...(await go()))
  }
  expect(got.join()).toContain("no answer from team:b")
})

test("a steer into a running turn: the urgent one first, and in their order when all fit", async () => {
  await report(t, HOST, [{ type: "turn.started", session: "ses_b" }])
  await send({ text: "k".repeat(31_990), buffer: true })
  await send({ text: "Stop the run now, please." })
  const [one, ...more] = await go()
  expect(one).toContain("> Stop the run now")
  expect(one).toContain("[autocode] 1 message, during your turn")
  expect(more).toEqual([])
  expect(await go()).toEqual([])
})

test("finish ends a run that waits; its deadline ends in silence", async () => {
  const token = await job()
  await send({ text: "Ready?", answer_by: "20m" }, token)
  const f = await as(token, "POST", "/v1/me/finish", { result: "Enough." })
  expect(f.status).toBe(200)
  await ends("Finished.")
  expect((await run()).state).toBe("succeeded")
  const got = await minutes(25)
  expect(got.join()).not.toContain("no answer")
  expect(
    t.server.db
      .query(
        "SELECT 1 FROM messages WHERE answer_by > 0 AND answer_done IS NULL",
      )
      .all(),
  ).toEqual([])
})

test("a run whose receiver is gone: told at the hour; its time limit holds", async () => {
  const token = await job()
  await pause("team:b")
  await send({ text: "Ready?", answer_by: "20m" }, token)
  await owner("DELETE", "/v1/agents/team%3Ab")
  await ends("I wait.")
  expect((await minutes(22)).join()).toContain("ses_run1 [autocode] no answer")
  await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
  await send({ to: "team:a", text: "Then you?", answer_by: "10h" }, token)
  await ends("I wait again.")
  await minutes(110)
  expect((await run()).state).toBe("failed")
})

test("one on its way right now is not taken back, and the answer says so", async () => {
  let let_go!: () => void
  const hold = new Promise<void>((r) => {
    let_go = r
  })
  const slow = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/v1/links/messages") await hold
      return fetch(B.url + path, {
        method: req.method,
        headers: req.headers,
        body: req.method === "POST" ? await req.text() : undefined,
      })
    },
  })
  try {
    await link(`http://127.0.0.1:${slow.port}`)
    const going = send({ to: "ci-b/lab:b", text: "Hi." })
    await Bun.sleep(200)
    const { id } = t.server.db
      .query("SELECT message_id AS id FROM link_outbox")
      .get() as any
    const r = await close(id)
    expect(r.status).toBe(409)
    expect(r.body.error.message).toContain("is on its way to ci-b/lab:b")
    let_go()
    expect((await going).messages.length).toBe(1)
  } finally {
    let_go()
    slow.stop(true)
  }
})

test("an own follow-up marked as not urgent is kept", async () => {
  const [m] = (await send({ text: "?", answer_by: "30m" })).messages
  await go()
  clock.advance(2000)
  const f = await send({ text: "No hurry.", reply_to: m.id, buffer: true })
  expect(f.messages[0].kept_until).toBeString()
})

test("taken back while its send still waits behind another one: the send ends, and the server goes on", async () => {
  let let_go!: () => void
  const hold = new Promise<void>((r) => {
    let_go = r
  })
  const far = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/v1/info") return Response.json({ id: "ci-b" })
      const m = ((await req.json()) as any).message
      await hold
      return Response.json({ id: m.id, to: m.to }, { status: 201 })
    },
  })
  try {
    await link(`http://127.0.0.1:${far.port}`)
    const one = send({ to: "ci-b/lab:b", text: "One." })
    await Bun.sleep(100)
    const two = send({ to: "ci-b/lab:b", text: "Two.", answer_by: "30m" })
    await Bun.sleep(100)
    // its ID, as its status gives it
    const { id } = (await as(a, "GET", "/v1/me")).body.answers.mine[0]
    expect((await close(id)).body.taken_back).toBe(true)
    let_go()
    expect((await one).messages.length).toBe(1)
    expect((await two).error.code).toBe("no_message")
    expect(t.server.db.query("SELECT * FROM link_outbox").all()).toEqual([])
  } finally {
    let_go()
    far.stop(true)
  }
}, 15_000)

test("a kept message past its time does not wait for a check that runs long", async () => {
  await wake({ trigger: "in 8m", check: "sleep 600", check_timeout: "10m" })
  await send({ text: "Kept.", buffer: true })
  const got: string[] = []
  for (let i = 0; i < 12; i++) {
    clock.advance(MIN)
    t.server.tick()
    for (const i of await instructions(t, HOST))
      if (i.type === "inject") {
        got.push(String(i.payload.text))
        await ack(t, HOST, i.id, { ok: true })
      }
  }
  expect(got.length).toBe(1)
  expect(got[0]).toContain("> Kept.")
})

test("neither a dropped answer nor the asker's own follow-up stands in for one taken back", async () => {
  const [m] = (await send({ text: "?", answer_by: "30m" })).messages
  await go()
  await send({ text: "And the fold?", reply_to: m.id })
  await go()
  await pause("team:a")
  const answer = async () =>
    (await send({ to: "team:a", text: "3.", reply_to: m.id }, b)).messages[0].id
  const [one, two] = [await answer(), await answer()]
  await close(one, b)
  await close(two, b)
  await pause("team:a", "resume")
  expect((await minutes(40)).join()).toContain(`your message ${m.id}`)
})

test("the history takes messages that ask for nothing, and those whose wait is over", async () => {
  await set({ "server.history_days": 1 })
  await send({ text: "Plain." })
  const [asked] = (await send({ text: "?", answer_by: "3d" })).messages
  await send({ text: "Open?", answer_by: "3d" })
  await go()
  await send({ to: "team:a", text: "Yes.", reply_to: asked.id }, b)
  await go()
  clock.advance(25 * 60 * MIN)
  t.server.maintenance()
  const left = t.server.db
    .query("SELECT body FROM messages WHERE from_id LIKE 'team:%'")
    .all()
  expect(left).toEqual([{ body: "Open?" }])
})

test("the Inbox names no time of an item that was answered or closed", async () => {
  for (const how of ["answer", "close"]) {
    await send({ to: "owner", text: "?", answer_by: "30m" })
    const [item] = (await owner("GET", "/v1/inbox")).body.items
    expect(item.answer_by).toBeString()
    await owner("POST", `/v1/inbox/${item.id}/${how}`, { text: "Yes." })
  }
  const all = (await owner("GET", "/v1/inbox?all=1")).body.items
  expect(all.map((i: any) => i.answer_by)).toEqual([undefined, undefined])
})
