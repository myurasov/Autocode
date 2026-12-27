/*
 * A run of a job knows what it spent as it goes (1.6.13; the owner,
 * 2026-12-26: "fix it / job runs should know about their spending as they
 * go"). A run that works in one long turn gets no prompts: it learned its
 * cost only when it asked, and its cap nowhere.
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
const HOST = "m:1"
const S = "ses_run1"
const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)

async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out)
    await ack(t, HOST, i.id, i.type === "spawn" ? { session: S } : { ok: true })
  return out
}
const texts = async () =>
  (await sent())
    .filter((i) => i.type === "inject")
    .map((i) => String(i.payload.text))
let steps = 0
const spends = (usd: number, more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    {
      type: "cost",
      session: S,
      usd,
      context: 1000 + steps++,
      model: "fake/main",
      ...more,
    },
  ])
const starts = () => report(t, HOST, [{ type: "turn.started", session: S }])
const ends = (more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    { type: "turn.ended", session: S, outcome: "succeeded", ...more },
  ])
const run = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
async function begin(more: Record<string, unknown> = {}) {
  await owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    to: "owner",
    timeout: "3h",
    ...more,
  })
  await owner("POST", "/v1/jobs/mail/run")
  await sent()
  const [first] = await texts()
  await starts()
  return first as string
}

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  await hello(t, HOST)
})
afterEach(() => t.stop())

test("its first prompt names its cap; without one it says nothing of it", async () => {
  expect(await begin({ run_usd: 25 })).toContain(
    "This run may spend $25.00 (run_usd): past that it is stopped when its " +
      "turn ends, and counts as failed. Autocode tells you what it has " +
      "spent as it goes.",
  )
  await owner("POST", `/v1/runs/${encodeURIComponent((await run()).id)}/cancel`)
  await sent()
  expect(await begin()).not.toContain("may spend")
})

test("into its running turn, at 25, 50, 75 and 90% of its cap: what it spent; each once", async () => {
  await begin({ run_usd: 20 })
  await spends(4.9)
  expect(await texts()).toEqual([])
  await spends(0.2)
  const [quarter, ...more] = await texts()
  expect(more).toEqual([])
  expect(quarter).toStartWith(
    "[autocode] cost so far, during your turn\n\n" +
      "This run has spent $5.10 of its $20.00 cap (25%). Go on with your " +
      "work, and plan the rest with that.\n\n",
  )
  expect(quarter).toContain("This run: $5.10 so far of its $20.00 cap.")
  await spends(1)
  expect(await texts()).toEqual([])
  // two marks at once: the higher one, and what matters now
  await spends(9)
  const [late] = await texts()
  expect(late).toContain(
    "This run has spent $15.10 of its $20.00 cap (75%). Go on with what " +
      "matters most, and call autocode_me action=finish with your result " +
      "before the cap: past it the run is stopped when its turn ends, and " +
      "counts as failed.",
  )
  await spends(3)
  expect((await texts())[0]).toContain("$18.10 of its $20.00 cap (90%)")
  await spends(1.5)
  expect(await texts()).toEqual([])
  // a steer, no turn of its own
  expect((await run()).state).toBe("running")
})

test("without a cap: at $5, and at each doubling", async () => {
  await begin()
  const told: string[] = []
  for (let n = 0; n < 45; n++) {
    await spends(1)
    for (const text of await texts())
      told.push(
        /spent (\$\d+\.\d\d so far \(it has no cap\))/.exec(text)?.[1] ?? text,
      )
  }
  expect(told).toEqual([
    "$5.00 so far (it has no cap)",
    "$10.00 so far (it has no cap)",
    "$20.00 so far (it has no cap)",
    "$40.00 so far (it has no cap)",
  ])
})

test("its Subagents' steps count", async () => {
  await begin({ run_usd: 10 })
  await spends(3, { sub: "ses_child", context: undefined })
  expect((await texts())[0]).toContain("$3.00 of its $10.00 cap (30%)")
})

test("at rest it gets no turn for it: the last line of its next prompt says the number, and its next turn the mark", async () => {
  await begin({ run_usd: 10 })
  await report(t, HOST, [
    {
      type: "cost",
      session: S,
      usd: 6,
      context: 900,
      model: "fake/main",
    },
    {
      type: "turn.ended",
      session: S,
      outcome: "succeeded",
      reply: "I wait.",
      commands: 1,
    },
  ])
  t.clock.advance(60_000)
  expect(await texts()).toEqual([])
  await starts()
  await spends(0.1)
  expect((await texts())[0]).toContain("$6.10 of its $10.00 cap (61%)")
})

test("not into a wait for a message, which it would end; after it", async () => {
  await begin({ run_usd: 10 })
  const token = await sessionToken(t, HOST, S)
  const waiting = call(t.url, token, "POST", "/v1/me/messages/read", {
    wait: 2,
  })
  await Bun.sleep(200)
  await spends(3)
  expect(await texts()).toEqual([])
  await waiting
  expect((await texts())[0]).toContain("$3.00 of its $10.00 cap (30%)")
})

const cap = (run_usd: unknown) =>
  owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    to: "owner",
    timeout: "3h",
    ...(run_usd ? { run_usd } : {}),
  })
test("the owner changes the job's cap: it is told at its next step, and the marks are of the new one", async () => {
  await begin({ run_usd: 10 })
  await spends(9.2)
  expect((await texts())[0]).toContain("before the cap")
  expect(await texts()).toEqual([])
  await cap(40)
  expect(await texts()).toEqual([])
  await spends(0.1)
  expect((await texts())[0]).toContain(
    "The cap of this run is $40.00 now (it was $10.00). This run has spent " +
      "$9.30 of its $40.00 cap (23%). Go on with your work, and plan the " +
      "rest with that.",
  )
  await spends(0.1)
  expect(await texts()).toEqual([])
  await spends(1)
  expect((await texts())[0]).toContain("$10.40 of its $40.00 cap (26%)")
  // none any more, and one again
  expect(await texts()).toEqual([])
  await cap(null)
  await spends(0.1)
  expect((await texts())[0]).toContain(
    "This run has no cap any more (it was $40.00). This run has spent " +
      "$10.50 so far. Go on with your work.",
  )
  expect(await texts()).toEqual([])
  await cap(12)
  await spends(0.1)
  const [again] = await texts()
  expect(again).toContain("The cap of this run is $12.00 now. This run has")
  expect(again).toContain("$10.60 of its $12.00 cap (88%). Go on with what")
})

test("past its cap: to finish now, in this turn; again at each further quarter of it", async () => {
  await begin({ run_usd: 4 })
  await spends(5.2)
  expect((await texts())[0]).toContain(
    "This run has spent $5.20, past its cap of $4.00. Call autocode_me " +
      "action=finish with your whole result now, in this turn: if the turn " +
      "ends without it, the run counts as failed.",
  )
  await spends(0.5)
  expect(await texts()).toEqual([])
  await spends(0.5)
  expect((await texts())[0]).toContain("$6.20, past its cap of $4.00")
  const token = await sessionToken(t, HOST, S)
  await call(t.url, token, "POST", "/v1/me/finish", { result: "Done." })
  expect(await run()).toMatchObject({ state: "succeeded", result: "Done." })
})

test("a compaction notice is the last thing it reads before its turn ends: no note after it, but once it goes on", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.compact_at": 300_000 },
  })
  await begin({ run_usd: 10 })
  await spends(3, { context: 310_000 })
  const [notice] = await texts()
  expect(notice).toStartWith("[autocode] compaction next")
  await spends(0.1, { context: 311_000 })
  expect(await texts()).toEqual([])
  await ends({ reply: "State saved." })
  await sent()
  await report(t, HOST, [
    { type: "turn.started", session: S, by: "compaction" },
    { type: "compaction.ended", session: S, ok: true },
    { type: "turn.ended", session: S, outcome: "succeeded" },
  ])
  t.clock.advance(2000)
  expect((await texts())[0]).toContain("compaction done")
  await starts()
  await spends(0.1)
  expect((await texts())[0]).toContain("$3.20 of its $10.00 cap (32%)")
})

test("the threshold goes up in the turn that was told of a compaction: the notes come again", async () => {
  const at = (tokens: number) =>
    owner("PATCH", "/v1/settings", { server: { "agent.compact_at": tokens } })
  await at(300_000)
  await begin({ run_usd: 10 })
  await spends(1, { context: 310_000 })
  expect((await texts())[0]).toStartWith("[autocode] compaction next")
  await at(900_000)
  await spends(2, { context: 311_000 })
  expect((await texts())[0]).toContain("$3.00 of its $10.00 cap (30%)")
})

test("a cap of next to nothing takes no time", async () => {
  await begin({ run_usd: 1e-9 })
  await spends(5)
  const from = performance.now()
  const [note] = await texts()
  expect(performance.now() - from).toBeLessThan(500)
  expect(note).toContain("This run has spent $5.00, past its cap of")
})

test("a note that did not arrive comes again; one that was not fetched as the turn ended starts no turn, and comes in the next", async () => {
  await begin({ run_usd: 10 })
  await spends(3)
  t.server.tick()
  const [first] = await instructions(t, HOST)
  await ack(t, HOST, first.id, null, false)
  t.server.tick()
  // (a steer that failed: nothing more goes into this turn)
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(1000)
  await starts()
  await spends(0.1)
  t.server.tick()
  // on its way, unfetched, as the turn ends
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(60_000)
  expect(await texts()).toEqual([])
  await starts()
  await spends(0.1)
  expect((await texts())[0]).toContain("$3.20 of its $10.00 cap (32%)")
})

test("a message that was not fetched as the turn ended is not taken back", async () => {
  await begin({ run_usd: 10 })
  const { id } = await run()
  await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
  t.server.tick()
  await ends({ reply: "I wait.", commands: 1 })
  // (no tick: the one that was on its way)
  const [out] = await instructions(t, HOST)
  expect(out.payload.text).toContain("> Hi.")
})

test("one at a time: while a Subagent spends and the run reads nothing, no second note goes out", async () => {
  await hello(t, HOST, { plugin: { version: "1.6.13" } })
  await begin({ run_usd: 10 })
  await spends(3)
  const [first] = (await sent()).filter((i) => i.type === "inject")
  for (let n = 0; n < 3; n++) {
    await spends(2, { sub: "ses_child", context: undefined })
    expect(await texts()).toEqual([])
  }
  // it reads the first at its next step: then the newest
  await report(t, HOST, [
    { type: "input.delivered", session: S, prompt: first.payload.prompt_id },
  ])
  await spends(0.1)
  const more = await texts()
  expect(more.length).toBe(1)
  expect(more[0]).toContain("$9.10 of its $10.00 cap (91%)")
})

test("an agent that is no run gets none; the one that a run counts for neither", async () => {
  const lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    timeout: "3h",
    run_usd: 10,
  })
  await call(t.url, lead, "POST", "/v1/jobs/mail/run", {})
  await sent()
  await sent()
  await starts()
  await report(t, HOST, [{ type: "turn.started", session: "ses_lead" }])
  await spends(6)
  await report(t, HOST, [
    {
      type: "cost",
      session: "ses_lead",
      usd: 50,
      context: 1000,
      model: "fake/main",
    },
  ])
  const out = (await sent()).filter((i) => i.type === "inject")
  expect(out.map((i) => i.payload.session)).toEqual([S])
  await ends()
})
