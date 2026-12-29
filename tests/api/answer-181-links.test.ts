/*
 * Reply deadlines, 1.8.1, across a link between two servers (two servers
 * in one process, on one clock, as in links.test.ts). The asker's server
 * tells its sender when no answer came; the answerer's server says what a
 * send answered and what is still waited for.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  ack,
  call,
  FakeClock,
  hello,
  instructions,
  registered,
  report,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const HOST = "m:1"
const TOKEN = `acl_${"L".repeat(43)}`
let clock: FakeClock
let A: TestServer
let B: TestServer
let a: string
let b: string

const admin = (t: TestServer, method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const send = async (
  t: TestServer,
  token: string,
  to: unknown,
  text: string,
  more: Record<string, unknown> = {},
) =>
  (await call(t.url, token, "POST", "/v1/messages", { to, text, ...more })).body
const tick = async (t: TestServer) => {
  t.server.tick()
  await t.server.linksIdle()
}
const prompted = async (t: TestServer) => {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) await ack(t, HOST, i.id, { ok: true })
  const prompts = out.filter((i) => i.type === "inject")
  for (const { payload } of prompts)
    for (const event of [
      { type: "turn.started", session: payload.session },
      { type: "turn.ended", session: payload.session, outcome: "succeeded" },
    ])
      await report(t, HOST, [event])
  return prompts.map((i) => String(i.payload.text))
}
const answers = async (t: TestServer, token: string) =>
  (await call(t.url, token, "GET", "/v1/me")).body.answers

beforeEach(async () => {
  clock = new FakeClock()
  A = await testServer({ id: "ci-a", clock })
  B = await testServer({ id: "ci-b", clock })
  for (const t of [A, B]) await hello(t, HOST)
  a = await registered(A, HOST, "ses_a", "team:a")
  b = await registered(B, HOST, "ses_b", "lab:b")
  for (const t of [A, B]) {
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await admin(t, "PATCH", "/v1/settings", {
      server: { "agent.min_interval": "1s", "server.timezone": "UTC" },
    })
  }
  await admin(A, "POST", "/v1/links", {
    server: "ci-b",
    url: B.url,
    token: TOKEN,
  })
  await admin(B, "POST", "/v1/links", {
    server: "ci-a",
    url: A.url,
    token: TOKEN,
  })
  for (const t of [A, B]) await prompted(t)
  clock.advance(5000)
})
afterEach(async () => {
  await A.stop()
  await B.stop()
})

test("a send to another server's agent that waits for the sender's answer names it; the answer says what it answered", async () => {
  // lab:b on ci-b asks team:a on ci-a
  const q = (
    await send(B, b, "ci-a/team:a", "Which card?", {
      subject: "card",
      answer_by: "40m",
    })
  ).messages[0].id as string
  await tick(B)
  expect((await prompted(A)).join()).toContain(
    `from agent ci-b/lab:b, subject "card", answer by 12:40 UTC with ` +
      `reply_to=${q}:`,
  )
  const plain = await send(A, a, "ci-b/lab:b", "Busy.")
  expect(plain.asked?.map((x: any) => [x.id, x.from])).toEqual([
    [q, "ci-b/lab:b"],
  ])
  const yes = await send(A, a, "ci-b/lab:b", "Card 3.", { reply_to: q })
  expect([yes.answered, yes.asked]).toEqual([q, undefined])
  // there the wait is over when the answer has come
  await tick(A)
  expect(await answers(B, b)).toBeUndefined()
})

/*
 * Known, and left as it is (the review of 1.8.1, 11 and 17): the receiver's
 * server does not hear that the sender unregistered on its own server (the
 * question stays in the receiver's status until its hour); the sender is
 * told nothing then, for it is gone.
 */
test("the sender unregisters on its own server: there the wait ends; the other server keeps the question until its hour", async () => {
  const q = (await send(A, a, "ci-b/lab:b", "Ready?", { answer_by: "40m" }))
    .messages[0].id as string
  await tick(A)
  await prompted(B)
  await admin(A, "DELETE", "/v1/agents/team%3Aa")
  const ended = (await admin(A, "GET", "/v1/history?kind=message.wait_ended"))
    .body.history
  expect(ended.map((h: any) => h.data)).toEqual([
    { id: q, to: "ci-b/lab:b", why: "its sender unregistered" },
  ])
  expect((await answers(B, b)).others.map((x: any) => x.id)).toEqual([q])
  for (let n = 0; n < 41; n++) {
    clock.advance(60_000)
    await tick(A)
    await tick(B)
  }
  expect(await answers(B, b)).toBeUndefined()
  const none = (await admin(A, "GET", "/v1/history?kind=message.no_answer"))
    .body.history
  expect(none).toEqual([])
})
