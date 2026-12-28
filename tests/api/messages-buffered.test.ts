/*
 * Buffered messages (1.7.0; the owner, 2026-12-27: "a", to "Build three
 * features for Autocode ..."): a message that is not urgent is kept and
 * comes with others, in one prompt; it starts no turn of its own before its
 * time, and never goes into a running turn by itself.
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
let a: string
let b: string
const HOST = "m:1"
const MIN = 60_000
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const owner = (method: string, path: string, body?: unknown) =>
  as(t.admin, method, path, body)

async function prompts(ok = true): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out)
    await ack(
      t,
      HOST,
      i.id,
      i.type === "spawn" ? { session: "ses_run1" } : ok ? { ok } : null,
      ok,
    )
  return out.filter((i) => i.type === "inject")
}
const texts = async (session = "ses_b") =>
  (await prompts())
    .filter((i) => i.payload.session === session)
    .map((i) => String(i.payload.text))
const send = async (body: Record<string, unknown>, from = a) =>
  (await as(from, "POST", "/v1/messages", { to: "team:b", ...body })).body
const kept = (text: string, more: Record<string, unknown> = {}) =>
  send({ text, buffer: true, ...more })
const starts = (session = "ses_b") =>
  report(t, HOST, [{ type: "turn.started", session }])
const ends = (session = "ses_b", more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    { type: "turn.ended", session, outcome: "succeeded", ...more },
  ])
const set = (values: Record<string, unknown>) =>
  owner("PATCH", "/v1/settings", { server: values })
// Settings as the owner sets them, and their notice read.
async function agreed(values: Record<string, unknown>) {
  await set(values)
  await prompts()
  for (const s of ["ses_a", "ses_b"]) {
    await starts(s)
    await ends(s)
  }
  t.clock.advance(5000)
}
const me = async () => (await as(b, "GET", "/v1/me")).body

beforeEach(async () => {
  t = await testServer()
  await set({ "agent.min_interval": "1s" })
  await hello(t, HOST)
  a = await registered(t, HOST, "ses_a", "team:a")
  b = await registered(t, HOST, "ses_b", "team:b")
  await prompts()
  await prompts()
  t.clock.advance(5000)
})
afterEach(() => t.stop())

test("kept ones come as one prompt, ten minutes after the first, in order, each with its time", async () => {
  const [m1] = (await kept("One.", { subject: "first" })).messages
  expect(m1.kept_until).toBe(new Date(t.clock.now() + 10 * MIN).toISOString())
  const sentAt = new Date(t.clock.now())
  t.clock.advance(4 * MIN)
  await kept("Two.")
  t.clock.advance(5 * MIN)
  await kept("Three.")
  expect(await texts()).toEqual([])
  t.clock.advance(MIN)
  const [text, ...more] = await texts()
  expect(more).toEqual([])
  expect(text).toStartWith("[autocode] 3 buffered messages\n\n")
  expect(text).toMatch(
    new RegExp(
      `Message ${m1.id} from agent team:a, sent ${sentAt
        .toISOString()
        .slice(0, 10)} \\d\\d:\\d\\d \\w+, subject "first":\\n> One\\.`,
    ),
  )
  expect(text!.indexOf("> One.")).toBeLessThan(text!.indexOf("> Two."))
  expect(text!.indexOf("> Two.")).toBeLessThan(text!.indexOf("> Three."))
  await starts()
  await ends()
  // the next one begins another ten minutes
  await kept("Four.")
  t.clock.advance(9 * MIN)
  expect(await texts()).toEqual([])
  t.clock.advance(MIN)
  expect((await texts())[0]).toStartWith("[autocode] 1 buffered message\n\n")
})

test("an urgent message, a wake or a notice takes them along", async () => {
  await kept("Kept.")
  await send({ text: "Now!" })
  const [text] = await texts()
  expect(text).toStartWith("[autocode] 1 message, 1 buffered message\n\n")
  expect(text!.indexOf("> Kept.")).toBeLessThan(text!.indexOf("> Now!"))
  await starts()
  await ends()
  await kept("Again.")
  await as(b, "PUT", "/v1/me/wakes/w", { trigger: "in 2m", text: "Look." })
  t.clock.advance(2 * MIN)
  const [woken] = await texts()
  expect(woken).toStartWith('[autocode] wake "w", 1 buffered message\n\n')
  expect(woken).toContain("> Again.")
  t.clock.advance(20 * MIN)
  await starts()
  await ends()
  expect(await texts()).toEqual([])
})

test("never into a running turn by themselves, also when they are due; with an urgent one they are", async () => {
  await starts()
  await kept("Kept.")
  t.clock.advance(15 * MIN)
  expect(await texts()).toEqual([])
  await ends()
  expect((await texts())[0]).toStartWith("[autocode] 1 buffered message\n\n")
  await starts()
  await kept("Kept too.")
  expect(await texts()).toEqual([])
  await send({ text: "Now!" })
  const [text] = await texts()
  expect(text).toStartWith(
    "[autocode] 1 message, 1 buffered message, during your turn\n\n",
  )
  await ends()
  t.clock.advance(20 * MIN)
  expect(await texts()).toEqual([])
})

test("agent.buffer_every sets the time, 0 keeps nothing", async () => {
  await agreed({ "agent.buffer_every": "30m" })
  await kept("One.")
  t.clock.advance(29 * MIN)
  expect(await texts()).toEqual([])
  // a shorter time holds at once
  await set({ "agent.buffer_every": "5m" })
  expect((await texts()).at(-1)).toContain("> One.")
  await starts()
  await ends()
  await agreed({ "agent.buffer_every": "0" })
  const [m] = (await kept("Two.")).messages
  expect(m.kept_until).toBeUndefined()
  t.clock.advance(2000)
  const [text] = await texts()
  expect(text!.split("\n")[0]).toEndWith("1 message")
})

test("agent.buffer_from keeps what its senders send, not the owner's; buffer=false goes past it", async () => {
  const c = await registered(t, HOST, "ses_c", "other:c")
  await prompts()
  await agreed({ "agent.buffer_from": "team:*, myserver/*" })
  await send({ text: "By the rule." })
  expect(await texts()).toEqual([])
  await send({ text: "Urgent.", buffer: false })
  expect((await texts())[0]).toContain("1 message, 1 buffered message")
  for (const say of [
    () => send({ text: "Another's." }, c),
    () => send({ text: "The owner's." }, t.admin),
  ]) {
    await starts()
    await ends()
    t.clock.advance(5000)
    await say()
    expect((await texts())[0]).toStartWith("[autocode] 1 message\n\n")
  }
  // the owner may mark one too
  await starts()
  await ends()
  t.clock.advance(5000)
  await send({ text: "No hurry.", buffer: true }, t.admin)
  expect(await texts()).toEqual([])
})

test("the rule is a list of IDs and patterns", async () => {
  expect(
    (await set({ "agent.buffer_from": "team:a b" })).body.error.message,
  ).toContain("agent.buffer_from")
  expect((await set({ "agent.buffer_from": "none" })).status).toBe(200)
  expect(
    (
      await owner("PATCH", "/v1/settings", {
        server: { "agent.buffer_from": "a:b,a:b, c:*" },
      })
    ).body.server["agent.buffer_from"],
  ).toBe("a:b, c:*")
})

test("read takes them; list, status and a wait say what is kept", async () => {
  const [m] = (await kept("Kept.")).messages
  const until = new Date(t.clock.now() + 10 * MIN).toISOString()
  expect(await me()).toMatchObject({ waiting: 1, kept: 1, kept_until: until })
  const [listed] = (await as(b, "GET", "/v1/me/messages")).body.messages
  expect(listed).toMatchObject({ id: m.id, buffered: true })
  const got = (await as(b, "POST", "/v1/me/messages/read", {})).body
  expect(got.messages.map((x: any) => x.text)).toEqual(["Kept."])
  expect((await me()).kept).toBeUndefined()
  t.clock.advance(20 * MIN)
  expect(await texts()).toEqual([])
})

test("a wait for anything is not ended by a kept one, and brings it along; a wait for its sender takes it at once", async () => {
  await starts()
  const wait = (more: Record<string, unknown> = {}) =>
    as(b, "POST", "/v1/me/messages/read", { wait: 1, ...more })
  await kept("Kept.")
  const from = Date.now()
  const got = (await wait()).body
  expect(Date.now() - from).toBeGreaterThan(900)
  expect(got.messages.map((x: any) => x.text)).toEqual(["Kept."])
  await kept("Kept too.")
  const at = Date.now()
  const both = wait({ wait: 10 })
  await Bun.sleep(50)
  await send({ text: "Now!" })
  expect((await both).body.messages.map((x: any) => x.text)).toEqual([
    "Kept too.",
    "Now!",
  ])
  await kept("For the filter.")
  expect((await wait({ wait: 10, from: "team:a" })).body.messages.length).toBe(
    1,
  )
  expect(Date.now() - at).toBeLessThan(3000)
})

test("a job's run at rest gets them at once, one at work when its turn is over", async () => {
  await owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    to: "owner",
  })
  await owner("POST", "/v1/jobs/mail/run")
  await prompts()
  await prompts()
  const { id } = (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
  await starts("ses_run1")
  await send({ to: id, text: "No hurry.", buffer: true })
  expect(await texts("ses_run1")).toEqual([])
  await ends("ses_run1", { reply: "Done." })
  t.clock.advance(2000)
  expect((await texts("ses_run1"))[0]).toContain("> No hurry.")
  await starts("ses_run1")
  await ends("ses_run1", { reply: "Done, with that." })
  expect((await owner("GET", "/v1/runs?job=mail")).body.runs[0]).toMatchObject({
    state: "succeeded",
    result: "Done, with that.",
  })
})

test("a job's run that waits for an answer by a set time is not over when its turn ends; the answer, or none, starts its next one", async () => {
  await owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    to: "owner",
  })
  await owner("POST", "/v1/jobs/mail/run")
  await prompts()
  await prompts()
  const run = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
  const token = await sessionToken(t, HOST, "ses_run1")
  await starts("ses_run1")
  await send({ text: "Ready?", answer_by: "40m" }, token)
  await ends("ses_run1", { reply: "I wait for team:b." })
  await prompts()
  expect((await run()).state).toBe("running")
  t.clock.advance(41 * MIN)
  expect((await texts("ses_run1"))[0]).toStartWith(
    "[autocode] no answer from team:b\n",
  )
  await starts("ses_run1")
  await ends("ses_run1", { reply: "Done without it." })
  expect(await run()).toMatchObject({
    state: "succeeded",
    result: "Done without it.",
  })
})

test("one that did not arrive comes again; a pause keeps them", async () => {
  await kept("Kept.")
  t.clock.advance(10 * MIN)
  expect((await prompts(false)).length).toBe(1)
  t.clock.advance(5000)
  expect((await texts())[0]).toStartWith("[autocode] 1 buffered message\n\n")
  await starts()
  await ends()
  await kept("Kept too.")
  await owner("POST", "/v1/agents/team%3Ab/pause")
  t.clock.advance(30 * MIN)
  expect(await texts()).toEqual([])
  await owner("POST", "/v1/agents/team%3Ab/resume")
  t.clock.advance(5000)
  expect((await texts())[0]).toContain("> Kept too.")
})

test("the sender takes one back or replaces it while it waits; one that was delivered stays", async () => {
  const [one] = (await kept("One.")).messages
  const [two] = (await kept("Two.")).messages
  const close = (id: string, token = a) =>
    as(token, "POST", "/v1/me/inbox/close", { id, text: "not needed" })
  expect((await close(one.id, b)).status).toBe(404)
  expect((await close(one.id)).body).toMatchObject({
    message: { id: one.id, to: "team:b", state: "dropped" },
    taken_back: true,
  })
  expect((await close(one.id)).status).toBe(409)
  const said = await kept("Two, corrected.", { replaces: two.id })
  expect(said.replaced).toEqual({ id: two.id, taken_back: true })
  t.clock.advance(10 * MIN)
  const [text] = await texts()
  expect(text).toStartWith("[autocode] 1 buffered message\n\n")
  expect(text).toContain("> Two, corrected.")
  // too late
  expect((await close(said.messages[0].id)).body.error.message).toContain(
    "was delivered",
  )
  const late = await kept("Three.", { replaces: said.messages[0].id })
  expect(late.replaced).toEqual({
    id: said.messages[0].id,
    taken_back: false,
    state: "processed",
  })
  // only one's own, and to the same agent
  for (const [body, token] of [
    [{ replaces: late.messages[0].id }, b],
    [{ replaces: "m_00000000000000000000" }, a],
  ] as const)
    expect(
      (
        await as(token, "POST", "/v1/messages", {
          to: token === b ? "team:a" : "team:b",
          text: "x",
          ...body,
        })
      ).status,
    ).toBe(404)
  const c = await registered(t, HOST, "ses_c", "other:c")
  expect(c).toBeTruthy()
  expect(
    (await send({ to: "other:c", text: "x", replaces: late.messages[0].id }))
      .error.message,
  ).toContain("team:b")
  expect(
    (await send({ to: "team:*", text: "x", replaces: late.messages[0].id }))
      .error.message,
  ).toContain("one agent")
})

test("an ordinary one that still waits can be taken back too", async () => {
  await starts()
  await owner("POST", "/v1/agents/team%3Ab/pause")
  const [m] = (await send({ text: "Now!" })).messages
  expect(
    (await as(a, "POST", "/v1/me/inbox/close", { id: m.id, text: "x" })).body
      .taken_back,
  ).toBe(true)
  await owner("POST", "/v1/agents/team%3Ab/resume")
  await ends()
  t.clock.advance(5000)
  expect(await texts()).toEqual([])
})

test("kept ones load no folder and do not hold a compaction notice's time", async () => {
  await kept("Kept.")
  t.clock.advance(5 * MIN)
  t.server.maintenance()
  t.server.tick()
  expect(await instructions(t, HOST)).toEqual([])
})
