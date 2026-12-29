/*
 * Reply deadlines, 1.8.1 (the owner, 2026-12-28: "ф", the "a" key in the
 * Russian layout, to "Build a small 1.8.1? Six fixes for things seen live
 * today"). Seen in 1.7.0's first hours: 3 of one agent's 10 answers came
 * without reply_to and counted as none. The head says how to answer; a send
 * that is no answer says so; the notice names what came instead; a sender
 * that is gone waits no more; the history says when a wait ended.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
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

let t: TestServer
let a: string
let b: string
const HOST = "m:1"
const MIN = 60_000
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const owner = (method: string, path: string, body?: unknown) =>
  as(t.admin, method, path, body)

async function prompts(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) await ack(t, HOST, i.id, { ok: true })
  // (each turn ends at once)
  for (const i of out.filter((x) => x.type === "inject"))
    if (!i.payload.delivery)
      await report(t, HOST, [
        { type: "turn.started", session: i.payload.session },
        {
          type: "turn.ended",
          session: i.payload.session,
          outcome: "succeeded",
        },
      ])
  return out.filter((i) => i.type === "inject")
}
// After so many minutes, what a session read meanwhile.
async function after(minutes: number, session = "ses_a"): Promise<string[]> {
  const out: string[] = []
  for (let n = 0; n < minutes; n++) {
    t.clock.advance(MIN)
    for (const i of await prompts())
      if (i.payload.session === session) out.push(String(i.payload.text))
  }
  return out
}
const now = async (session = "ses_a") =>
  (await prompts())
    .filter((i) => i.payload.session === session)
    .map((i) => String(i.payload.text))
// team:a asks team:b, unless said otherwise.
const send = async (body: Record<string, unknown>, from = a) =>
  (await as(from, "POST", "/v1/messages", { to: "team:b", text: "?", ...body }))
    .body
const answers = async (token = a) =>
  (await as(token, "GET", "/v1/me")).body.answers
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history as any[]
const open = () =>
  t.server.db
    .query(
      "SELECT id FROM messages WHERE answer_by > 0 AND answer_done IS NULL",
    )
    .all()
// (the oldest first)
const ended = async () =>
  (await history("message.wait_ended")).map((h) => [h.agent, h.data]).reverse()

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s", "server.timezone": "UTC" },
  })
  await hello(t, HOST)
  a = await registered(t, HOST, "ses_a", "team:a")
  b = await registered(t, HOST, "ses_b", "team:b")
  await prompts()
  t.clock.advance(5000)
  await prompts()
  t.clock.advance(5000)
})
afterEach(() => t.stop())

test("the head of a message that wants an answer says how to give it", async () => {
  const [m] = (await send({ subject: "which card?", answer_by: "40m" }))
    .messages
  expect((await now("ses_b"))[0]).toMatch(
    new RegExp(
      `Message ${m.id} from agent team:a, subject "which card\\?", ` +
        `answer by 12:\\d\\d UTC with reply_to=${m.id}:\n> \\?`,
    ),
  )
})

test("a send to one who waits for the sender's answer, without that reply_to, says who waits; an answer says nothing", async () => {
  const [m] = (await send({ subject: "which card?", answer_by: "40m" }))
    .messages
  await now("ses_b")
  const by = new Date(t.clock.now() + 40 * MIN).toISOString()
  // no answer: the result names what team:a still waits for
  const busy = await send({ to: "team:a", text: "Busy." }, b)
  expect(busy.asked).toEqual([
    { id: m.id, from: "team:a", subject: "which card?", by },
  ])
  expect(busy.answered).toBeUndefined()
  // the asker's own follow-up, and another agent's message: nothing
  expect((await send({ text: "Still there?" })).asked).toBeUndefined()
  const c = await registered(t, HOST, "ses_c", "team:c")
  expect((await send({ to: "team:a", text: "Hi." }, c)).asked).toBeUndefined()
  // the answer: nothing, and nothing after it
  const yes = await send({ to: "team:a", text: "Card 3.", reply_to: m.id }, b)
  expect(yes.asked).toBeUndefined()
  expect(yes.answered).toBe(m.id)
  expect((await send({ to: "team:a", text: "More." }, b)).asked).toBeUndefined()
  // a second answer to it counts as none: the wait is over
  const late = await send({ to: "team:a", text: "Or 4.", reply_to: m.id }, b)
  expect(late.answered).toBeUndefined()
})

/*
 * The review of 1.8.1: every right answer but the last was told that it
 * did not count, when its asker had more questions open.
 */
test("an answer says what it answered: three questions of one asker, each answered with its reply_to", async () => {
  const ids: string[] = []
  for (const subject of ["one", "two", "three"])
    ids.push((await send({ subject, answer_by: "40m" })).messages[0].id)
  await now("ses_b")
  const got: any[] = []
  for (const id of ids)
    got.push(await send({ to: "team:a", text: "Yes.", reply_to: id }, b))
  expect(got.map((r) => r.answered)).toEqual(ids)
  expect(got.map((r) => (r.asked ?? []).map((x: any) => x.id))).toEqual([
    [ids[1], ids[2]],
    [ids[2]],
    [],
  ])
  expect(open()).toEqual([])
})

test("a question that its receiver was not given yet is not named; of many, the three nearest are", async () => {
  // (no prompt: it still waits for team:b)
  const [q] = (await send({ subject: "which card?", answer_by: "40m" }))
    .messages
  const early = await send({ to: "team:a", text: "By the way: done." }, b)
  expect(early.asked).toBeUndefined()
  await now("ses_b")
  const ids = [q.id]
  for (const answer_by of ["10m", "30m", "20m"])
    ids.push((await send({ answer_by })).messages[0].id)
  t.clock.advance(5000)
  await now("ses_b")
  const plain = await send({ to: "team:a", text: "Busy." }, b)
  expect(plain.asked.map((x: any) => x.id)).toEqual([ids[1], ids[3], ids[2]])
})

test("a question whose wait is over is typed without the hour: its sender is gone, or the hour has passed", async () => {
  // (no prompt: team:b has not been given them)
  const c = await registered(t, HOST, "ses_c", "team:c")
  const [gone] = (await send({ subject: "s", answer_by: "40m" }, c)).messages
  const [past] = (await send({ subject: "p", answer_by: "1m" })).messages
  await owner("DELETE", "/v1/agents/team%3Ac")
  t.clock.advance(2 * MIN)
  t.server.tick()
  expect(open()).toEqual([])
  const listed = (await as(b, "GET", "/v1/me/messages")).body.messages
  expect(listed.map((m: any) => m.answer_by)).toEqual([undefined, undefined])
  const read = (await now("ses_b")).join("\n")
  expect(read).toContain(`Message ${gone.id} from agent team:c, subject "s":`)
  expect(read).toContain(`Message ${past.id} from agent team:a, subject "p":`)
  expect(read).not.toContain("answer by")
})

test("one message answers one question: what else its receivers wait for is named, the nearest first", async () => {
  const d = await registered(t, HOST, "ses_d", "team:d")
  const [late] = (await send({ subject: "late", answer_by: "50m" })).messages
  const [soon] = (await send({ subject: "soon", answer_by: "20m" })).messages
  const [other] = (await send({ subject: "d's", answer_by: "30m" }, d)).messages
  await now("ses_b")
  // one message to both, as an answer to one of the three
  const all = await send(
    { to: "team:a,team:d", text: "Card 3 for all.", reply_to: soon.id },
    b,
  )
  expect(all.asked.map((x: any) => [x.id, x.from])).toEqual([
    [other.id, "team:d"],
    [late.id, "team:a"],
  ])
  // the one it answered is over; the two others still wait
  expect((await answers()).mine.map((x: any) => x.id)).toEqual([late.id])
  expect((await answers(d)).mine.map((x: any) => x.id)).toEqual([other.id])
})

test("the notice that no answer came names what the receiver sent meanwhile without that reply_to", async () => {
  const [m] = (await send({ subject: "which card?", answer_by: "40m" }))
    .messages
  await now("ses_b")
  await after(5)
  const [one] = (await send({ to: "team:a", text: "Card 3." }, b)).messages
  const told = (await after(37)).filter((x) => x.includes("no answer"))
  expect(told.length).toBe(1)
  expect(told[0]).toMatch(
    new RegExp(
      `to team:b \\(sent 12:\\d\\d UTC, 4\\dm ago; it read it at ` +
        `12:\\d\\d UTC; it sent you ${one.id} at 12:\\d\\d UTC without ` +
        `reply_to=${m.id}: that may be its answer\\)\\.`,
    ),
  )
})

test("several messages meanwhile: how many, and the last one; none: as before", async () => {
  const [m] = (await send({ subject: "x", answer_by: "40m" })).messages
  const c = await registered(t, HOST, "ses_c", "team:c")
  await prompts()
  const [n] = (await send({ to: "team:c", subject: "y", answer_by: "40m" }))
    .messages
  await now("ses_b")
  await send({ to: "team:a", text: "One." }, b)
  await after(3)
  const [last] = (await send({ to: "team:a", text: "Two." }, b)).messages
  // (a message to somebody else is none of them)
  await send({ to: "team:c", text: "Three." }, b)
  // (both notices may come in one prompt)
  const told = (await after(40))
    .filter((x) => x.includes("no answer"))
    .join("\n")
  expect(told).toMatch(
    new RegExp(
      `to your message ${m.id}, subject "x", to team:b \\(sent [^)]*; it ` +
        `sent you 2 messages since without reply_to=${m.id}, the last ` +
        `${last.id} at 12:\\d\\d UTC: one may be its answer\\)\\.`,
    ),
  )
  expect(told).toMatch(
    new RegExp(
      `to your message ${n.id}, subject "y", to team:c \\(sent [^)]*; it ` +
        "read it at [^;)]*\\)\\.",
    ),
  )
  expect(c).toBeTruthy()
})

test("a sender that unregisters waits no more: no reminder, nothing in the receiver's status, no notice at the deadline", async () => {
  const [m] = (await send({ subject: "s", answer_by: "40m", remind: true }))
    .messages
  await now("ses_b")
  expect((await answers(b)).others.map((x: any) => x.id)).toEqual([m.id])
  await owner("DELETE", "/v1/agents/team%3Aa")
  expect(open()).toEqual([])
  expect(await answers(b)).toBeUndefined()
  expect((await history("message.wait_ended")).map((h) => h.data)).toEqual([
    { id: m.id, to: "team:b", why: "its sender unregistered" },
  ])
  const read = await after(60, "ses_b")
  expect(read.filter((x) => x.includes("answer due"))).toEqual([])
  expect(await history("message.no_answer")).toEqual([])
})

/*
 * A rename moves the deadlines that are open then. One that was answered
 * at that moment and waits again later (its answer was taken back) keeps
 * the old ID (the review of 1.8.1).
 */
test("a wait that came back under the sender's old ID ends with the sender too", async () => {
  const [q] = (await send({ subject: "s", answer_by: "40m", remind: true }))
    .messages
  await now("ses_b")
  // team:b answers; team:a has not read it yet
  const [ans] = (
    await send({ to: "team:a", text: "Card 3.", reply_to: q.id }, b)
  ).messages
  expect(open()).toEqual([])
  await as(a, "POST", "/v1/me/rename", { id: "team:aa" })
  // the answer is taken back: the question waits again
  const back = await as(b, "POST", "/v1/me/inbox/close", {
    id: ans.id,
    text: "wrong card",
  })
  expect(back.body.taken_back).toBe(true)
  expect(open()).toEqual([{ id: q.id }])
  await owner("DELETE", "/v1/agents/team%3Aaa")
  expect(open()).toEqual([])
  expect(await answers(b)).toBeUndefined()
  expect(await ended()).toEqual([
    ["team:aa", { id: q.id, to: "team:b", why: "its sender unregistered" }],
  ])
  const read = await after(45, "ses_b")
  expect(read.filter((x) => x.includes("answer due"))).toEqual([])
  expect(await history("message.no_answer")).toEqual([])
})

test("the history says when a sender ended a wait itself: its close, or a message in its place", async () => {
  const [m] = (await send({ answer_by: "40m" })).messages
  await now("ses_b")
  await as(a, "POST", "/v1/me/inbox/close", { id: m.id, text: "found it" })
  t.clock.advance(5000)
  const [n] = (await send({ answer_by: "40m" })).messages
  await now("ses_b")
  const again = await send({ text: "Better: which two?", replaces: n.id })
  expect(again.replaced).toMatchObject({ id: n.id, taken_back: false })
  const ended = await history("message.wait_ended")
  expect(
    ended
      .map((h) => [h.agent, h.data])
      .sort((x, y) => (x[1].id < y[1].id ? -1 : 1)),
  ).toEqual(
    [
      ["team:a", { id: m.id, to: "team:b", why: "found it" }],
      ["team:a", { id: n.id, to: "team:b", why: "replaced by its sender" }],
    ].sort((x: any, y: any) => (x[1].id < y[1].id ? -1 : 1)),
  )
  // one that is taken back unread is said as dropped, as before
  const [u] = (await send({ answer_by: "40m" })).messages
  await as(a, "POST", "/v1/me/inbox/close", { id: u.id, text: "never mind" })
  expect((await history("message.wait_ended")).length).toBe(2)
  expect(
    (await history("message.dropped")).some((h) => h.data.id === u.id),
  ).toBe(true)
})

test("the history says it of a message to the owner too, and of the owner's own", async () => {
  const [m] = (await send({ to: "owner", text: "Which?", answer_by: "40m" }))
    .messages
  const closed = await as(a, "POST", "/v1/me/inbox/close", {
    id: m.id,
    text: "found it",
  })
  expect(closed.status).toBe(200)
  // the other way there: the owner closed the item, the agent ends the wait
  const [n] = (await send({ to: "owner", text: "And?", answer_by: "40m" }))
    .messages
  const item = (await owner("GET", "/v1/inbox")).body.items.find(
    (i: any) => i.message_id === n.id,
  )
  await owner("POST", `/v1/inbox/${item.id}/close`)
  expect(open()).toEqual([{ id: n.id }])
  const again = await as(a, "POST", "/v1/me/inbox/close", {
    id: n.id,
    text: "no need",
  })
  expect(again.body.item.deadline_ended).toBe(true)
  expect(open()).toEqual([])
  expect(await ended()).toEqual([
    ["team:a", { id: m.id, to: "owner", why: "found it" }],
    ["team:a", { id: n.id, to: "owner", why: "no need" }],
  ])
  // the owner's own question to an agent, closed by the owner
  const [o] = (await send({ answer_by: "40m" }, t.admin)).messages
  await now("ses_b")
  await owner("POST", `/v1/messages/${o.id}/close`, { text: "solved" })
  // (the owner's is nobody's: no agent "owner")
  expect((await ended()).at(-1)).toEqual([
    undefined,
    { id: o.id, to: "team:b", why: "solved" },
  ])
})

test("the notice does not offer what counted as another question's answer, what was sent before the question, or what was taken back", async () => {
  // (sent before the question, in the same millisecond)
  const [early] = (await send({ to: "team:a", text: "Hello." }, b)).messages
  const [one] = (await send({ subject: "one", answer_by: "30m" })).messages
  const [two] = (await send({ subject: "two", answer_by: "50m" })).messages
  await now("ses_b")
  await after(2)
  // a proper answer to the second question only
  const [yes] = (
    await send({ to: "team:a", text: "Two: yes.", reply_to: two.id }, b)
  ).messages
  // one that is taken back before team:a reads it
  const [back] = (await send({ to: "team:a", text: "One: n" }, b)).messages
  const taken = await as(b, "POST", "/v1/me/inbox/close", {
    id: back.id,
    text: "a slip",
  })
  expect(taken.body.taken_back).toBe(true)
  const told = (await after(32)).filter((x) => x.includes("no answer"))
  expect(told.length).toBe(1)
  expect(told[0]).toMatch(
    new RegExp(
      `to your message ${one.id}, subject "one", to team:b \\(sent ` +
        "[^)]*; it read it at 12:\\d\\d UTC\\)\\.",
    ),
  )
  for (const id of [early.id, yes.id, back.id])
    expect(told[0]).not.toContain(id)
})

test("what came instead is found under the old IDs of both, after their renames", async () => {
  const [q] = (await send({ subject: "x", answer_by: "40m" })).messages
  await now("ses_b")
  const [said] = (await send({ to: "team:a", text: "Card 3." }, b)).messages
  // (team:a reads it under its old ID)
  await now()
  await as(a, "POST", "/v1/me/rename", { id: "team:aa" })
  await as(b, "POST", "/v1/me/rename", { id: "team:bb" })
  const told = (await after(41)).filter((x) => x.includes("no answer"))
  expect(told.length).toBe(1)
  expect(told[0]).toContain(
    `it sent you ${said.id} at 12:00 UTC without reply_to=${q.id}: that ` +
      "may be its answer).",
  )
})

test("a question to an earlier holder of the sender's ID is not the new holder's; renamed agents are matched", async () => {
  await send({ subject: "old", answer_by: "40m" })
  await now("ses_b")
  await owner("DELETE", "/v1/agents/team%3Ab")
  t.clock.advance(1000)
  const b2 = await registered(t, HOST, "ses_b2", "team:b")
  const plain = await send({ to: "team:a", text: "Hello." }, b2)
  expect(plain.asked).toBeUndefined()
  // both renamed: the old ID forwards, and the question is still theirs
  const [q] = (await send({ subject: "s", answer_by: "40m" })).messages
  await now("ses_b2")
  await as(a, "POST", "/v1/me/rename", { id: "team:aa" })
  await as(b2, "POST", "/v1/me/rename", { id: "team:bb" })
  const busy = await send({ to: "team:a", text: "Busy." }, b2)
  expect(busy.asked.map((x: any) => [x.id, x.from])).toEqual([
    [q.id, "team:aa"],
  ])
  const yes = await send({ to: "team:aa", text: "3.", reply_to: q.id }, b2)
  expect([yes.answered, yes.asked]).toEqual([q.id, undefined])
})

test("the owner on either side, and a report", async () => {
  // the owner asks team:b
  const [q] = (await send({ subject: "status?", answer_by: "30m" }, t.admin))
    .messages
  await now("ses_b")
  const rep = await send({ to: "owner", text: "Done.", report: true }, b)
  expect(rep.asked.map((x: any) => [x.id, x.from])).toEqual([[q.id, "owner"]])
  const yes = await send({ to: "owner", text: "Done.", reply_to: q.id }, b)
  expect([yes.answered, yes.asked]).toEqual([q.id, undefined])
  // team:a asks the owner, who has it in the Inbox at once
  const [p] = (await send({ to: "owner", text: "Which?", answer_by: "30m" }))
    .messages
  const plain = await send({ to: "team:a", text: "Hm." }, t.admin)
  expect(plain.asked.map((x: any) => [x.id, x.from])).toEqual([
    [p.id, "team:a"],
  ])
})
