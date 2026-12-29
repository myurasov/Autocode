/*
 * A reply deadline (1.7.0; the owner, 2026-12-27: "a", to "Build three
 * features for Autocode ..."): "answer by 22:30": when no answer comes, the
 * sender is told once.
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
const send = async (body: Record<string, unknown>, from = a) =>
  (await as(from, "POST", "/v1/messages", { to: "team:b", text: "?", ...body }))
    .body
const answers = async (token = a) =>
  (await as(token, "GET", "/v1/me")).body.answers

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

test("no answer by then: the sender is told once, with whom, what, when and whether it was read", async () => {
  const sent = await send({ subject: "which card?", answer_by: "40m" })
  const [m] = sent.messages
  expect(m.answer_by).toBe(new Date(t.clock.now() + 40 * MIN).toISOString())
  // the receiver sees the time
  expect((await now("ses_b"))[0]).toMatch(
    new RegExp(
      // (1.8.1: and how to give it)
      `Message ${m.id} from agent team:a, subject "which card\\?", ` +
        `answer by 12:\\d\\d UTC with reply_to=${m.id}:`,
    ),
  )
  expect(await after(39)).toEqual([])
  const [told, ...more] = await after(2)
  expect(more).toEqual([])
  expect(told).toStartWith("[autocode] no answer from team:b\n\n")
  expect(told).toMatch(
    new RegExp(
      `No answer came by 12:\\d\\d UTC to your message ${m.id}, subject ` +
        `"which card\\?", to team:b \\(sent 12:\\d\\d UTC, 40m ago; it ` +
        `read it at 12:\\d\\d UTC\\)\\.`,
    ),
  )
  expect(await after(60)).toEqual([])
})

test("an answer ends it, and goes at once also when its sender's messages are kept", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.buffer_from": "team:b" },
  })
  await prompts()
  t.clock.advance(5000)
  const [m] = (await send({ answer_by: "40m" })).messages
  await now("ses_b")
  // any other message is no answer
  await send({ to: "team:a", text: "Busy." }, b)
  expect(await now()).toEqual([])
  await send({ to: "team:a", text: "Card 3.", reply_to: m.id }, b)
  expect((await now())[0]).toContain("> Card 3.")
  expect(await answers()).toBeUndefined()
  expect((await after(60)).filter((x) => x.includes("no answer"))).toEqual([])
})

test("a follow-up of the sender's own is no answer; the sender's close ends it", async () => {
  const [m] = (await send({ answer_by: "40m" })).messages
  await now("ses_b")
  await send({ text: "Still waiting.", reply_to: m.id })
  expect((await answers()).mine.length).toBe(1)
  const closed = await as(a, "POST", "/v1/me/inbox/close", {
    id: m.id,
    text: "found it",
  })
  expect(closed.body).toMatchObject({
    message: { id: m.id },
    taken_back: false,
    deadline_ended: true,
  })
  expect(await answers()).toBeUndefined()
  expect(await after(60)).toEqual([])
})

test("to several: one notice names those who did not answer", async () => {
  const c = await registered(t, HOST, "ses_c", "team:c")
  await registered(t, HOST, "ses_d", "team:d")
  await prompts()
  t.clock.advance(5000)
  const sent = await send({ to: "team:*", answer_by: "in 30m" })
  expect(sent.messages.length).toBe(3)
  await now("ses_b")
  const toC = sent.messages.find((m: any) => m.to === "team:c").id
  await send({ to: "team:a", text: "Yes.", reply_to: toC }, c)
  await owner("DELETE", "/v1/agents/team%3Ad")
  const told = (await after(32)).filter((x) => x.includes("no answer"))
  expect(told.length).toBe(1)
  expect(told[0]).toStartWith("[autocode] no answer from 2 of 3 recipients\n\n")
  expect(told[0]).toContain("to team:b (sent")
  expect(told[0]).toMatch(/to team:d \(sent [^)]*; it is not registered/)
  expect(told[0]).not.toContain("to team:c")
})

test("the receiver is reminded once when the sender wishes it, in the last quarter, ten minutes at most", async () => {
  await send({ subject: "a", answer_by: "80m", remind: true })
  await send({ subject: "b", answer_by: "20m", remind: true })
  await send({ subject: "c", answer_by: "80m" })
  const told: [number, string][] = []
  for (let n = 1; n <= 90; n++)
    for (const x of await after(1, "ses_b"))
      if (x.includes("answer due")) told.push([n, x])
  expect(told.map(([n]) => n)).toEqual([15, 70])
  expect(told[0]![1]).toMatch(
    /^\[autocode\] answer due 12:\d\d UTC\n\nMessage m_\w+ from agent team:a, subject "b", asks for an answer by 12:\d\d UTC\. If you have not answered it: autocode_message action=send to=team:a reply_to=m_\w+\./,
  )
})

test("status lists what one waits for, and what others wait for", async () => {
  const [m] = (await send({ subject: "s", answer_by: "14:30" })).messages
  const by = "2026-10-28T14:30:00.000Z"
  expect(await answers()).toEqual({
    mine: [{ id: m.id, to: "team:b", subject: "s", by }],
    others: [],
  })
  expect(await answers(b)).toEqual({
    mine: [],
    others: [{ id: m.id, from: "team:a", subject: "s", by }],
  })
})

test("it is urgent: not kept by a rule, and not with buffer", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.buffer_from": "team:a" },
  })
  await prompts()
  t.clock.advance(5000)
  await send({ text: "Quick?", answer_by: "40m" })
  expect((await now("ses_b"))[0]).toContain("> Quick?")
  expect(
    (await send({ answer_by: "40m", buffer: true })).error.message,
  ).toContain("buffer")
})

test("what it takes: an hour, a day and an hour, a time from now; 30 days at most", async () => {
  const by = async (answer_by: unknown) => {
    const r = await send({ answer_by })
    return r.error ? r.error.message : r.messages[0].answer_by
  }
  expect(await by("2026-10-29 09:00")).toBe("2026-10-29T09:00:00.000Z")
  expect(await by("2026-10-29T09:00:00Z")).toBe("2026-10-29T09:00:00.000Z")
  expect(await by("11:00")).toBe("2026-10-29T11:00:00.000Z")
  for (const bad of ["soon", "2026-10-27 09:00", "40d", "0m", 5, ""])
    expect(String(await by(bad)), String(bad)).toContain("answer_by")
  expect((await send({ remind: true })).error.message).toContain("answer_by")
})

test("the owner as the sender gets an alert; the owner asked by an agent answers in the Inbox", async () => {
  await send({ subject: "status?", answer_by: "10m" }, t.admin)
  await after(12)
  const alerts = (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert",
  )
  expect(alerts.length).toBe(1)
  expect(alerts[0].title).toBe("No answer from team:b")
  const [m] = (await send({ to: "owner", answer_by: "30m" })).messages
  const item = (await owner("GET", "/v1/inbox")).body.items.find(
    (i: any) => i.message_id === m.id || i.message === m.id,
  )
  await owner("POST", `/v1/inbox/${item.id}/answer`, { text: "Yes." })
  expect((await after(40)).filter((x) => x.includes("no answer"))).toEqual([])
  await send({ to: "owner", subject: "x", answer_by: "30m" })
  expect((await after(32)).join()).toContain("[autocode] no answer from owner")
})

test("it outlives a rename of either side, and ends in silence when the sender is gone", async () => {
  const [m] = (await send({ answer_by: "30m" })).messages
  await now("ses_b")
  await as(b, "POST", "/v1/me/rename", { id: "team:bb" })
  await as(a, "POST", "/v1/me/rename", { id: "team:aa" })
  expect((await answers()).mine[0].id).toBe(m.id)
  const told = (await after(32)).filter((x) => x.includes("no answer"))
  expect(told.length).toBe(1)
  await send({ to: "team:bb", answer_by: "30m" })
  await owner("DELETE", "/v1/agents/team%3Aaa")
  expect(await after(40)).toEqual([])
  expect(
    t.server.db
      .query(
        "SELECT 1 FROM messages WHERE answer_by > 0 AND answer_done IS NULL",
      )
      .all(),
  ).toEqual([])
})
