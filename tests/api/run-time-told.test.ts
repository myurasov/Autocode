/*
 * A run of a job knows how long it has (1.6.14; the owner, 2026-12-27:
 * "yes", to "Should job runs also be told how much time they have left?").
 * A run was cut at its time limit without ever having heard of it.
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
const MIN = 60_000
const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)

async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out)
    await ack(t, HOST, i.id, i.type === "spawn" ? { session: S } : { ok: true })
  return out
}
const injected = async () => (await sent()).filter((i) => i.type === "inject")
const texts = async () => (await injected()).map((i) => String(i.payload.text))
let steps = 0
const step = (more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    {
      type: "cost",
      session: S,
      usd: 0,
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
// It works for so many minutes, in steps of so many; what it was told, with
// the minute of its start.
async function works(minutes: number, each = 3): Promise<[number, string][]> {
  const told: [number, string][] = []
  for (let n = 0; n < minutes; n++) {
    t.clock.advance(MIN)
    if ((n + 1) % each === 0) await step()
    for (const text of await texts()) told.push([age(), text])
  }
  return told
}
let began = 0
const age = () => Math.round((t.clock.now() - began) / MIN)
const run = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
const job = (more: Record<string, unknown> = {}) =>
  owner("PUT", "/v1/jobs/mail", {
    host: HOST,
    model: "fake/main",
    prompt: "Test.",
    trigger: "fire-only",
    to: "owner",
    timeout: "3h",
    ...more,
  })
// (the test's clock starts at 2026-10-28 12:00 UTC)
async function begin(more: Record<string, unknown> = {}) {
  await job(more)
  began = t.clock.now()
  await owner("POST", "/v1/jobs/mail/run")
  await sent()
  const [first] = await texts()
  await starts()
  return first as string
}
const LAST =
  "Start nothing new: call autocode_me action=finish now with your whole " +
  "result, also what you had already given, and say in it what is missing. " +
  "A run that is stopped counts as failed."
const LATE =
  "Go on with what matters most, and call autocode_me action=finish with " +
  "your result before that: it is stopped whatever it does then, and counts " +
  "as failed."

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  await hello(t, HOST)
})
afterEach(() => t.stop())

test("its first prompt names its time limit and the hour of its end, after its cap when it has one", async () => {
  const time =
    " Its time limit is 3h: at 2026-10-28 15:00 UTC it is stopped, whatever " +
    "it does then, and counts as failed."
  expect(await begin()).toEndWith(
    `the result goes to the owner.${time} Autocode tells you as the time ` +
      "runs out.",
  )
  await owner("POST", `/v1/runs/${encodeURIComponent((await run()).id)}/cancel`)
  await sent()
  expect(await begin({ run_usd: 25 })).toEndWith(
    " This run may spend $25.00 (run_usd): past that it is stopped when its " +
      `turn ends, and counts as failed.${time} Autocode tells you what it ` +
      "has spent as it goes, and as the time runs out.",
  )
})

test("into its running turn, when half and three quarters of its time are over, and as a last call; each once", async () => {
  await begin()
  expect(await works(89)).toEqual([])
  const told = await works(89)
  expect(told.map(([at]) => at)).toEqual([90, 135, 162])
  const [half, late, last] = told.map(([, text]) => text)
  expect(half).toStartWith(
    "[autocode] time left, during your turn\n\n" +
      "Half of this run's time limit of 3h is over: it is stopped at 15:00 " +
      "UTC. Go on with your work, and plan the rest with that.\n\n" +
      "Server time 2026-10-28 13:30 UTC.",
  )
  expect(late).toContain(
    "Three quarters of this run's time limit of 3h are over: it is stopped " +
      `at 15:00 UTC. ${LATE}\n\n`,
  )
  expect(last).toContain(
    `This run is stopped at 15:00 UTC (its time limit is 3h). ${LAST}\n\n`,
  )
  const token = await sessionToken(t, HOST, S)
  await call(t.url, token, "POST", "/v1/me/finish", { result: "Half of it." })
  // (over: no hour any more)
  const me = (await call(t.url, token, "GET", "/v1/me")).body
  expect(me.cost?.run?.ends_at ?? null).toBeNull()
  expect(await run()).toMatchObject({
    state: "succeeded",
    result: "Half of it.",
  })
})

for (const [limit, each, at] of [
  ["3h", 12, 156], // twice a usual step before the end
  ["3h", 40, 135], // a quarter of the limit at most
  ["30m", 1, 27], // a tenth
  ["20h", 5, 1170], // 30 minutes at most
] as const)
  test(`the last call of a run of ${limit} with steps of ${each} minutes comes after ${at}`, async () => {
    await begin({ timeout: limit })
    const told: [number, string][] = []
    while (age() < at + 5 && told.length < 5)
      told.push(...(await works(each, each)))
    const last = told.filter(([, text]) => text.includes(LAST))
    expect(last.length).toBe(1)
    expect(last[0]![0]).toBe(at)
  })

test("one slow step brings it no earlier, nor does one at work", async () => {
  await begin()
  await works(9)
  await works(50, 50)
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(31 * MIN)
  expect(await texts()).toEqual([])
  await starts()
  expect((await texts())[0]).toContain("Half of this run's")
  await works(15, 15)
  t.clock.advance(56 * MIN)
  expect((await texts())[0]).toContain("Three quarters of this run's")
  expect(age()).toBe(161)
  t.clock.advance(MIN)
  expect((await texts())[0]).toContain(LAST)
})

test("its Subagents' steps are none of its own", async () => {
  await begin()
  let last = 0
  while (!last && age() < 170) {
    t.clock.advance(MIN)
    await step({ sub: "ses_child", context: undefined })
    if (age() % 40 === 0) await step()
    if ((await texts()).some((text) => text.includes(LAST))) last = age()
  }
  expect(last).toBe(135)
})

test("at rest it is read at once: one usual step before the end", async () => {
  await begin()
  await works(120, 30)
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(29 * MIN)
  expect(await injected()).toEqual([])
  t.clock.advance(MIN)
  expect((await texts())[0]).toContain(LAST)
  expect(age()).toBe(150)
})

test("at rest, waiting for a command of its own: the last call starts a turn, with what waits; the notes before it do not", async () => {
  await begin()
  await works(12)
  await ends({ reply: "I wait for the tests.", commands: 1 })
  for (; age() < 161; ) {
    t.clock.advance(MIN)
    expect(await injected()).toEqual([])
  }
  t.clock.advance(MIN)
  const [out, ...more] = await injected()
  expect(more).toEqual([])
  expect(out.payload.delivery).toBeUndefined()
  // (a turn of its own kind, no retry)
  const sent_ = t.server.db
    .query("SELECT reasons FROM injections ORDER BY created_at DESC LIMIT 1")
    .get() as { reasons: string }
  expect(JSON.parse(sent_.reasons)).toMatchObject({ cause: "other" })
  expect(out.payload.text).toStartWith(
    "[autocode] time left\n\nThis run is stopped at 15:00 UTC (its time " +
      `limit is 3h). ${LAST}\n\nServer time`,
  )
  await starts()
  t.clock.advance(MIN)
  expect(await injected()).toEqual([])
  await ends({ reply: "So far 3 of 5 pass.", commands: 1 })
  t.clock.advance(MIN)
  expect(await injected()).toEqual([])
  t.clock.advance(20 * MIN)
  await sent()
  expect(await run()).toMatchObject({
    state: "failed",
    result: "So far 3 of 5 pass.",
  })
})

test("at rest: it goes once for all, with a message that waits; not while the run is paused", async () => {
  await begin()
  const { id } = await run()
  await ends({ reply: "I wait.", commands: 1 })
  await owner("POST", `/v1/agents/${encodeURIComponent(id)}/pause`)
  t.clock.advance(165 * MIN)
  expect(await injected()).toEqual([])
  await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
  expect(await injected()).toEqual([])
  await owner("POST", `/v1/agents/${encodeURIComponent(id)}/resume`)
  t.clock.advance(MIN)
  const out = await texts()
  expect(out.length).toBe(1)
  expect(out[0]).toStartWith("[autocode] time left, 1 message\n\n")
  expect(out[0]).toContain("> Hi.")
})

test("at rest: a long agent.min_interval does not hold the last call back, a prompt less than a minute ago does", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "2h" },
  })
  await begin()
  const { id } = await run()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(161 * MIN + 30_000)
  await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
  expect((await texts())[0]).toStartWith("[autocode] 1 message\n\n")
  await starts()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(40_000)
  expect(await injected()).toEqual([])
  t.clock.advance(20_000)
  expect((await texts())[0]).toContain(LAST)
})

test("one that did not arrive comes again: into its turn as at rest", async () => {
  await begin()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(165 * MIN)
  t.server.tick()
  const [first] = await instructions(t, HOST)
  await ack(t, HOST, first.id, null, false)
  expect(await injected()).toEqual([])
  t.clock.advance(MIN)
  expect((await texts())[0]).toContain(LAST)
  t.clock.advance(MIN)
  await starts()
  expect(await injected()).toEqual([])
})

test("one that was not fetched as the turn ended starts no turn, and comes in the next", async () => {
  await begin()
  t.clock.advance(89 * MIN)
  await step()
  t.clock.advance(MIN)
  t.server.tick()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(MIN)
  expect(await injected()).toEqual([])
  await starts()
  expect((await texts())[0]).toContain("Half of this run's time limit")
})

test("the owner changes the time limit: it is told, and the notes are of the new one", async () => {
  await begin()
  expect((await works(140)).map(([at]) => at)).toEqual([90, 135])
  await job({ timeout: "6h" })
  expect((await texts())[0]).toContain(
    "The time limit of this run is 6h now (it was 3h): it is stopped at " +
      "18:00 UTC. Go on with your work, and plan the rest with that.",
  )
  expect(await texts()).toEqual([])
  const told = await works(100)
  expect(told.map(([at]) => at)).toEqual([180])
  expect(told[0]![1]).toContain("Half of this run's time limit of 6h is over")
  // down to what is nearly over, and at rest
  await ends({ reply: "I wait.", commands: 1 })
  await job({ timeout: "250m" })
  t.clock.advance(MIN)
  const [last] = await texts()
  expect(last).toStartWith("[autocode] time left\n\n")
  expect(last).toContain(
    "The time limit of this run is 4h10m now (it was 6h): it is stopped at " +
      `16:10 UTC. ${LAST}`,
  )
})

test("its cost and its time in one prompt", async () => {
  await begin({ run_usd: 10 })
  await works(89)
  await step({ usd: 3 })
  t.clock.advance(MIN)
  const told = await texts()
  expect(told.length).toBe(1)
  expect(told[0]).toStartWith(
    "[autocode] cost so far, time left, during your turn\n\n" +
      "This run has spent $3.00 of its $10.00 cap (30%).\n\n" +
      "Half of this run's time limit of 3h is over: it is stopped at 15:00 " +
      "UTC. Go on with your work, and plan the rest with that.\n\nServer",
  )
  t.clock.advance(MIN)
  await step()
  expect(await texts()).toEqual([])
})

test("one at a time, but the last call does not wait for the note before it", async () => {
  await hello(t, HOST, { plugin: { version: "1.6.14" } })
  await begin({ run_usd: 10 })
  await works(89)
  t.clock.advance(MIN)
  await step()
  const [half] = await injected()
  expect(half.payload.text).toContain("Half of this run's")
  // it reads nothing, and its Subagent spends: the next ones wait
  t.clock.advance(71 * MIN)
  await step({ usd: 3, sub: "ses_child", context: undefined })
  expect(await injected()).toEqual([])
  t.clock.advance(MIN)
  const [last] = await injected()
  expect(last.payload.text).toContain(LAST)
  for (const i of [half, last])
    await report(t, HOST, [
      { type: "input.delivered", session: S, prompt: i.payload.prompt_id },
    ])
  expect(last.payload.text).toContain("$3.00 of its $10.00 cap (30%)")
  await step({ usd: 3 })
  expect((await texts())[0]).toStartWith("[autocode] cost so far, during")
})

test("a wait for messages by a tool call: only the last call ends it", async () => {
  await hello(t, HOST, { plugin: { version: "1.6.14" } })
  await begin()
  const token = await sessionToken(t, HOST, S)
  let over = false
  const { id } = await run()
  const wait = call(t.url, token, "POST", "/v1/me/messages/read", {
    wait: 20,
    from: "team:other",
  }).then((r) => {
    over = true
    return r
  })
  await Bun.sleep(50)
  await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
  expect(await works(120, 1)).toEqual([])
  expect(over).toBe(false)
  let last = ""
  for (; age() < 162; ) {
    t.clock.advance(MIN)
    await step()
    if (over) break
    last += (await texts()).join()
    await Bun.sleep(1)
  }
  // (what waits for its wait to end still does)
  expect(last).toContain(LAST)
  expect(last).not.toContain("> Hi.")
  await wait
  expect(over).toBe(true)
  expect(age()).toBe(162)
}, 30_000)

test("the last line of its prompts and its status name the hour; an agent that is no run reads neither", async () => {
  await begin({ run_usd: 10 })
  const { id } = await run()
  await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
  expect((await texts())[0]).toContain(
    "This run: $0.00 so far of its $10.00 cap; it is stopped at 15:00 UTC.",
  )
  const token = await sessionToken(t, HOST, S)
  const me = (await call(t.url, token, "GET", "/v1/me")).body
  expect(me.cost.run).toMatchObject({
    run_usd: 10,
    ends_at: "2026-10-28T15:00:00.000Z",
  })
  await job({ timeout: "20h" })
  await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
  // (on another day the date too)
  expect((await texts()).join()).toContain(
    "This run: $0.00 so far (no cap); it is stopped at 2026-10-29 08:00 UTC.",
  )
  await registered(t, HOST, "ses_lead", "team:lead")
  await sent()
  t.clock.advance(170 * MIN)
  await owner("POST", "/v1/messages", {
    to: "team:lead",
    subject: "s",
    text: "Hi.",
  })
  const lead = (await injected()).filter((i) => i.payload.session !== S)
  expect(lead.length).toBe(1)
  expect(lead[0].payload.text).not.toContain("stopped at")
  expect(lead[0].payload.text).not.toContain("time left")
})

test("told to end its turn for a compaction it gets no other note, but the last call all the same", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.compact_at": 300_000 },
  })
  await begin()
  await works(87)
  await step({ context: 310_000 })
  expect((await texts())[0]).toStartWith("[autocode] compaction next")
  t.clock.advance(4 * MIN)
  expect(await texts()).toEqual([])
  t.clock.advance(70 * MIN)
  expect(await texts()).toEqual([])
  t.clock.advance(MIN)
  expect((await texts())[0]).toContain(LAST)
})

test("a last call that a compaction took from it comes again after that", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.compact_at": 300_000 },
  })
  await begin()
  await works(159)
  await step({ context: 310_000 })
  expect((await texts())[0]).toStartWith("[autocode] compaction next")
  t.clock.advance(3 * MIN)
  expect((await texts())[0]).toContain(LAST)
  await ends({ reply: "State saved." })
  expect((await sent()).map((i) => i.type)).toEqual(["compact"])
  await report(t, HOST, [
    { type: "turn.started", session: S, by: "compaction" },
    { type: "compaction.ended", session: S, ok: true },
    { type: "turn.ended", session: S, outcome: "succeeded" },
  ])
  t.clock.advance(MIN)
  const out = (await texts()).join()
  expect(out).toStartWith("[autocode] time left, compaction done\n\n")
  expect(out).toContain(LAST)
  await starts()
  t.clock.advance(MIN)
  expect(await texts()).toEqual([])
})

test("a compaction early on takes none of its notes", async () => {
  await begin()
  await works(60)
  const token = await sessionToken(t, HOST, S)
  await call(t.url, token, "POST", "/v1/me/compact", {})
  await ends({ reply: "State saved." })
  expect((await sent()).map((i) => i.type)).toEqual(["compact"])
  await report(t, HOST, [
    { type: "turn.started", session: S, by: "compaction" },
    { type: "compaction.ended", session: S, ok: true },
    { type: "turn.ended", session: S, outcome: "succeeded" },
  ])
  t.clock.advance(MIN)
  expect((await texts())[0]).toStartWith("[autocode] compaction done\n\n")
  await starts()
  expect((await works(110)).map(([at]) => at)).toEqual([90, 135, 162])
})

test("the last call that comes due during its compaction goes with the word that it is done", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.compact_at": 300_000 },
  })
  await begin()
  await works(159)
  await step({ context: 310_000 })
  expect((await texts())[0]).toStartWith("[autocode] compaction next")
  await ends({ reply: "State saved." })
  expect((await sent()).map((i) => i.type)).toEqual(["compact"])
  t.clock.advance(4 * MIN)
  await report(t, HOST, [
    { type: "turn.started", session: S, by: "compaction" },
    { type: "compaction.ended", session: S, ok: true },
    { type: "turn.ended", session: S, outcome: "succeeded" },
  ])
  t.clock.advance(2000)
  const out = (await texts()).join()
  expect(out).toStartWith("[autocode] time left, compaction done\n\n")
  expect(out).toContain(LAST)
})

test("what it is told to do follows the stricter of its two limits", async () => {
  await begin({ run_usd: 10 })
  await works(89)
  await step({ usd: 11 })
  t.clock.advance(MIN)
  const [both] = await texts()
  expect(both).toContain("$11.00, past its cap of $10.00. Call autocode_me")
  expect(both).toContain(
    "Half of this run's time limit of 3h is over: it is stopped at 15:00 " +
      "UTC.\n\nServer time",
  )
  // the same when only the other one is due
  t.clock.advance(45 * MIN)
  expect((await texts())[0]).toContain("it is stopped at 15:00 UTC.\n\nServer")
})

test("three quarters of its time are stricter than a third of its cap", async () => {
  await begin({ run_usd: 10 })
  await works(134)
  await step({ usd: 3 })
  t.clock.advance(MIN)
  expect((await texts())[0]).toContain(
    "This run has spent $3.00 of its $10.00 cap (30%).\n\n" +
      "Three quarters of this run's time limit of 3h are over: it is " +
      `stopped at 15:00 UTC. ${LATE}`,
  )
})

test("at rest after the last call: a mark of its cost starts no turn", async () => {
  await begin({ run_usd: 10 })
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(162 * MIN)
  expect((await texts())[0]).toContain(LAST)
  await starts()
  await ends({ reply: "I wait.", commands: 1 })
  await step({ usd: 3, sub: "ses_child", context: undefined })
  t.clock.advance(2 * MIN)
  expect(await injected()).toEqual([])
})

test("its cost after the last call: the number, and no word to go on", async () => {
  await begin({ run_usd: 10 })
  await works(162)
  await step({ usd: 3 })
  expect((await texts())[0]).toContain(
    "This run has spent $3.00 of its $10.00 cap (30%).\n\nServer time",
  )
})

for (const rests of [true, false])
  test(`with an approval open it hears nothing${rests ? ", at rest" : ""}, but the last call`, async () => {
    await begin()
    const { id } = await run()
    const token = await sessionToken(t, HOST, S)
    await call(t.url, token, "POST", "/v1/me/approvals", { text: "Deploy?" })
    if (rests) await ends({ reply: "I wait." })
    await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
    t.clock.advance(161 * MIN)
    expect(await injected()).toEqual([])
    t.clock.advance(MIN)
    const out = await injected()
    expect(out.length).toBe(1)
    expect(out[0].payload.text).toContain(LAST)
    // (what waits still does)
    expect(out[0].payload.text).not.toContain("> Hi.")
    if (rests) await starts()
    t.clock.advance(MIN)
    expect(await injected()).toEqual([])
  })

test("with an approval open after a turn that failed it hears nothing: only a retry goes then", async () => {
  await begin()
  const token = await sessionToken(t, HOST, S)
  await call(t.url, token, "POST", "/v1/me/approvals", { text: "Deploy?" })
  await ends({ outcome: "failed", error: "provider.internal" })
  t.clock.advance(163 * MIN)
  expect(await injected()).toEqual([])
})

test("a note about its time takes nothing back of what it knows of its cost", async () => {
  await begin({ run_usd: 10 })
  await works(80)
  await step({ usd: 3 })
  expect((await texts())[0]).toContain("$3.00 of its $10.00 cap")
  const told = await works(14)
  expect(told.map(([at]) => at)).toEqual([90])
  expect(told[0]![1]).toStartWith("[autocode] time left, during your turn")
})

test("a note of 1.6.13 that fails after the upgrade: its cost is told again, its time is not touched", async () => {
  await begin({ run_usd: 10 })
  await works(90)
  await step({ usd: 3 })
  t.server.tick()
  const [note] = await instructions(t, HOST)
  expect(note.payload.text).toContain("$3.00 of its $10.00 cap")
  // (what 1.6.13 kept with it)
  const row = t.server.db
    .query(
      "SELECT id, reasons FROM injections WHERE reasons LIKE '%cost so far%'",
    )
    .get() as { id: string; reasons: string }
  t.server.db
    .query("UPDATE injections SET reasons = ? WHERE id = ?")
    .run(
      JSON.stringify({ ...JSON.parse(row.reasons), run_cost: [0, null] }),
      row.id,
    )
  await ack(t, HOST, note.id, null, false)
  t.server.tick()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(MIN)
  await starts()
  const [again] = await texts()
  expect(again).toContain("$3.00 of its $10.00 cap")
  expect(again).not.toContain("Half of this run's")
})

test("a note that failed does not hold the last call back in that same turn; a last call that failed comes again a minute later", async () => {
  await begin()
  await works(89)
  const fails = async () => {
    t.clock.advance(MIN)
    t.server.tick()
    const out = (await instructions(t, HOST)).filter((i) => i.type === "inject")
    for (const i of out) await ack(t, HOST, i.id, null, false)
    return out.map((i) => i.payload.text)
  }
  expect((await fails())[0]).toContain("Half of this run's")
  t.clock.advance(70 * MIN)
  expect(await texts()).toEqual([])
  expect(await fails()).toEqual([])
  expect((await fails())[0]).toContain(LAST)
  expect(await texts()).toEqual([])
  t.clock.advance(MIN)
  expect((await texts())[0]).toContain(LAST)
  t.clock.advance(MIN)
  expect(await texts()).toEqual([])
})

test("a last call that started no turn comes again", async () => {
  await begin()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(162 * MIN)
  expect((await texts())[0]).toContain(LAST)
  t.clock.advance(MIN)
  expect(await injected()).toEqual([])
  // (after two minutes without a turn its session is free again)
  t.clock.advance(2 * MIN)
  const out = await texts()
  expect([...out, ...(await texts())].join()).toContain(LAST)
  // once: OpenCode that starts no turn of two starts none
  const more: string[] = []
  for (let n = 0; n < 12; n++) {
    t.clock.advance(MIN)
    more.push(...(await texts()))
  }
  expect(more).toEqual([])
})

test("one that the machine did not fetch for some minutes is found there once", async () => {
  await begin()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(162 * MIN)
  t.server.tick()
  t.clock.advance(MIN)
  t.server.maintenance()
  for (let n = 0; n < 6; n++) {
    t.clock.advance(MIN)
    t.server.tick()
  }
  await hello(t, HOST)
  expect((await texts()).filter((x) => x.includes(LAST)).length).toBe(1)
  expect(await texts()).toEqual([])
})

test("one that was read does not come again when a later compaction starts no turn", async () => {
  await begin()
  await ends({ reply: "I wait.", commands: 1 })
  t.clock.advance(162 * MIN)
  expect((await texts())[0]).toContain(LAST)
  await starts()
  t.clock.advance(MIN)
  const token = await sessionToken(t, HOST, S)
  await call(t.url, token, "POST", "/v1/me/compact", {})
  await ends({ reply: "Later.", commands: 1 })
  expect((await sent()).map((i) => i.type)).toEqual(["compact"])
  const told: string[] = []
  for (let n = 0; n < 8; n++) {
    t.clock.advance(MIN)
    told.push(...(await texts()))
  }
  expect(told.filter((x) => x.includes(LAST))).toEqual([])
})

test("a run whose host was offline until late: its first prompt goes alone, and the last call into its turn", async () => {
  await job()
  t.clock.advance(10 * MIN)
  t.server.maintenance()
  await owner("POST", "/v1/jobs/mail/run")
  t.server.tick()
  t.clock.advance(165 * MIN)
  await hello(t, HOST)
  await sent()
  const [first, ...more] = await texts()
  expect(more).toEqual([])
  expect(first).toContain("Its time limit is 3h: at 2026-10-28 15:10 UTC")
  expect(await texts()).toEqual([])
  await starts()
  expect((await texts())[0]).toContain(LAST)
})

test("a job that is changed before its run got its first prompt: that one says it, no note repeats it", async () => {
  await job({ run_usd: 5 })
  began = t.clock.now()
  await owner("POST", "/v1/jobs/mail/run")
  await job({ timeout: "4h", run_usd: 8 })
  await sent()
  expect((await texts())[0]).toContain("may spend $8.00")
  await starts()
  await step()
  expect(await texts()).toEqual([])
  await job({ timeout: "4h" })
  await step()
  expect((await texts())[0]).toContain("no cap any more (it was $8.00)")
})

test("an older note that fails after the last call does not bring it again", async () => {
  await begin()
  await works(89)
  t.clock.advance(MIN)
  t.server.tick()
  const [half] = await instructions(t, HOST)
  t.clock.advance(72 * MIN)
  t.server.tick()
  const last = (await instructions(t, HOST)).find((i) => i.id !== half.id)
  expect(last.payload.text).toContain(LAST)
  await ack(t, HOST, last.id, { ok: true })
  await ack(t, HOST, half.id, null, false)
  t.clock.advance(2 * MIN)
  expect(await texts()).toEqual([])
})
