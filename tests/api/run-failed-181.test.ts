/*
 * A failed run says why, once (1.8.1; the owner, 2026-12-28: "ф", the "a"
 * key in the Russian layout, to "Build a small 1.8.1? Six fixes for things
 * seen live today"). Seen that day: a run failed because its provider
 * allows 50 pictures in a request. The alert and the starter's notice said
 * only "Provider returned error", the owner got two alerts for it, one with
 * an advice to retry an agent that was gone, and the starter was also told
 * that the session "began to work again by itself". The plugin is played
 * over its channel.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  settingsRead,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
let lead: string
const HOST = "m:1"
const MIN = 60_000
const RUN = "mail:2026-10-28T12:00"
const BAD = "provider.invalid-request"
const FILTER = "provider.content-filter"
// What a provider's text must not become on the owner's page.
const EVIL =
  "Bad input ![p](https://evil.example/p.png) see [here](https://evil.example/)"
const SAID =
  "Provider returned error. The provider said: Exceeded maximum number of " +
  "images (50) allowed in the request."

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)

const JOB = {
  host: HOST,
  model: "fake/main",
  prompt: "Summarize today's mail in five lines.",
  trigger: "fire-only",
  to: "owner",
}

// The instructions sent on a tick, acked as the plugin does; what the lead
// was prompted with.
let spawned = 0
let told: string[] = []
// The sessions that were told to stop.
let stops: string[] = []
// (`refuse`: an instruction of this type is answered as failed)
async function sent(refuse?: string): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) {
    if (i.type === "spawn") {
      spawned += 1
      await ack(t, HOST, i.id, { session: `ses_run${spawned}` })
      continue
    }
    if (refuse && i.type === refuse) {
      await report(t, HOST, [
        { type: "ack", id: i.id, ok: false, error: "the summary was refused" },
      ])
      continue
    }
    await ack(t, HOST, i.id, { ok: true })
    if (i.type === "interrupt") stops.push(String(i.payload.session))
    if (i.type === "inject" && i.payload.session === "ses_lead") {
      told.push(String(i.payload.text))
      await report(t, HOST, [
        { type: "turn.started", session: "ses_lead" },
        { type: "turn.ended", session: "ses_lead", outcome: "succeeded" },
      ])
    }
  }
  return out
}
async function passes(n = 4) {
  for (let i = 0; i < n; i++) {
    t.clock.advance(1000)
    await sent()
  }
}
const runs = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert",
  )
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history as any[]
// The alerts about the run or its agent (not one about a model's window).
const about = async () =>
  (await alerts())
    .map((i: any) => i.title as string)
    .filter((x: string) => /^(Run|Agent) /.test(x))
const starts = (by?: string) =>
  report(t, HOST, [
    { type: "turn.started", session: "ses_run1", ...(by ? { by } : {}) },
  ])
const ends = (more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    { type: "turn.ended", session: "ses_run1", outcome: "succeeded", ...more },
  ])

// A run of the job, at work in its first turn; started by the lead or by
// the owner.
async function working(by?: string, job: Record<string, unknown> = {}) {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, ...job })
  if (by) await as(by, "POST", "/v1/jobs/mail/run", {})
  else await owner("POST", "/v1/jobs/mail/run")
  await sent()
  await sent()
  await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
}
// (null: OpenCode gave no text)
const fails = (
  session = "ses_run1",
  error = BAD,
  message: string | null = SAID,
) =>
  report(t, HOST, [
    {
      type: "turn.ended",
      session,
      outcome: "failed",
      error,
      ...(message ? { error_message: message } : {}),
    },
  ])

beforeEach(async () => {
  spawned = 0
  told = []
  stops = []
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
      "agent.job_mode": "allow",
    },
  })
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

test("a run that a failure ends: ONE alert, the run's, which starts with what OpenCode and the provider said", async () => {
  await working()
  await fails()
  const reason = `its turn failed (${BAD}); not retried`
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: SAID,
  })
  const items = await alerts()
  expect(items.map((i: any) => i.title)).toEqual([
    `Run ${RUN} failed: ${reason}`,
  ])
  expect(items[0].body).toStartWith(
    `OpenCode said:\n\n    ${SAID}\n\nIts session ses_run1 is kept `,
  )
  // nothing advises to retry an agent that is gone
  expect(items[0].body).not.toContain("autocode retry")
  await passes()
  expect((await alerts()).length).toBe(1)
})

test("the starter's notice says it too, as a quote", async () => {
  await working(lead)
  await fails()
  await passes()
  const news = told.filter((x) => x.includes(`run ${RUN} failed`))
  expect(news.length).toBe(1)
  expect(news[0]).toContain(
    `It failed: its turn failed (${BAD}); not retried. It cost $0.00. ` +
      `OpenCode said:\n> ${SAID}`,
  )
})

test("without a text the alert and the notice are as before, and the run has none", async () => {
  await working(lead)
  await fails("ses_run1", BAD, null)
  await passes()
  expect((await runs())[0].error_message).toBeNull()
  const [alert] = await alerts()
  expect(alert.body).toStartWith("Its session ses_run1 is kept ")
  const news = told.find((x) => x.includes(`run ${RUN} failed`))!
  expect(news).toContain("not retried. It cost $0.00.")
  expect(news).not.toContain("OpenCode said")
})

test("a run that fails at its time limit with no failed turn has no error text; nor has one that succeeds after a failed turn", async () => {
  await working(undefined, { timeout: "30m" })
  t.clock.advance(31 * MIN)
  await sent()
  const [timed] = await runs()
  expect(timed).toMatchObject({
    state: "failed",
    reason: "time limit (30m)",
    error_message: null,
  })
  const [alert] = await alerts()
  expect(alert.body).not.toContain("OpenCode said")
  // a second run: a turn fails and is retried, the retry's turn ends well
  await owner("POST", "/v1/jobs/mail/run")
  await sent()
  await sent()
  const turn = (type: string, more = {}) =>
    report(t, HOST, [{ type, session: "ses_run2", ...more }])
  await turn("turn.started")
  await fails("ses_run2", "provider.rate-limit", "slow down")
  // (a rate limit's pause is spread: up to half an interval more, 1.10.0)
  t.clock.advance(2 * MIN)
  await sent()
  await turn("turn.started")
  await turn("turn.ended", { outcome: "succeeded", reply: "Five lines." })
  await passes()
  const [good, old] = await runs()
  expect(good).toMatchObject({ state: "succeeded", error_message: null })
  // (and the first run's is its own)
  expect(old).toMatchObject({ id: timed.id, error_message: null })
})

/*
 * The review of 1.8.1: agent.retry_attempts is 0 by default, so a run
 * whose turns fail and are retried ends at its time limit, and the agent's
 * alert, which had the text, closes with the agent.
 */
test("a run whose turns failed until its time limit keeps what OpenCode said of the last one", async () => {
  await working(lead, { timeout: "30m" })
  for (let n = 0; n < 5; n++) {
    if (n) await starts()
    await fails("ses_run1", "provider.auth", `Invalid API key, try ${n}`)
    t.clock.advance(7 * MIN)
    await sent()
  }
  await passes()
  const reason = "time limit (30m); its last turn failed (provider.auth)"
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: "Invalid API key, try 4",
  })
  const open = (await alerts()).filter((i: any) => !i.closed_at)
  expect(open.map((i: any) => i.title)).toEqual([
    `Run ${RUN} failed: ${reason}`,
  ])
  expect(open[0].body).toStartWith(
    "OpenCode said:\n\n    Invalid API key, try 4\n\n",
  )
  const news = told.find((x) => x.includes(`run ${RUN} failed`))!
  expect(news).toContain("OpenCode said:\n> Invalid API key, try 4")
})

test("the retries ran out for a run: one alert as well, with the last failure's text", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.retry_attempts": 1, "agent.retry_interval": "1m" },
  })
  await working()
  await fails("ses_run1", "provider.rate-limit", "slow down")
  expect((await runs())[0].state).toBe("running")
  // (its pause is spread: up to half an interval more, 1.10.0)
  t.clock.advance(2 * MIN)
  await sent()
  await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
  await fails("ses_run1", "provider.rate-limit", "slow down, again")
  const reason = "its turns still fail after 1 retries (provider.rate-limit)"
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: "slow down, again",
  })
  expect((await alerts()).map((i: any) => i.title)).toEqual([
    `Run ${RUN} failed: ${reason}`,
  ])
})

/*
 * "One alert" for each way a failure ends a run (the review of 1.8.1: the
 * tests had two of them), each with the text of the failure that ended it.
 */
test("blocked replies (a retry, a compaction, a retry): one alert, the run's, with the last failure's text", async () => {
  await working()
  await fails("ses_run1", FILTER, "blocked one")
  expect((await runs())[0].state).toBe("running")
  t.clock.advance(MIN)
  await sent()
  await starts()
  await fails("ses_run1", FILTER, "blocked two")
  t.clock.advance(MIN)
  expect((await sent()).map((i) => i.type)).toContain("compact")
  await starts()
  await ends()
  await sent()
  await starts()
  await fails("ses_run1", FILTER, "blocked three")
  const reason = "its replies were blocked 3 times"
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: "blocked three",
  })
  expect(await about()).toEqual([`Run ${RUN} failed: ${reason}`])
})

test("a context still too long after a compaction: one alert, with that failure's text", async () => {
  await working()
  await fails("ses_run1", BAD, "prompt is too long: 205000 tokens > 200000")
  expect((await sent()).map((i) => i.type)).toContain("compact")
  await starts("compaction")
  await ends()
  await sent()
  await starts()
  await fails("ses_run1", BAD, "prompt is too long: 204000 tokens > 200000")
  const reason = "its context is still too long after a compaction"
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: "prompt is too long: 204000 tokens > 200000",
  })
  expect(await about()).toEqual([`Run ${RUN} failed: ${reason}`])
})

// (The agent's alert, which does not come for a run, was the one place
// that said what the compaction said.)
test("a context too long whose compaction fails: one alert, with the failed turn's text and what the compaction said", async () => {
  await working(lead)
  await fails("ses_run1", BAD, "prompt is too long: 205000 tokens > 200000")
  await sent("compact")
  await sent()
  await passes()
  const reason = "its context is too long and its compaction failed"
  const both =
    "prompt is too long: 205000 tokens > 200000. The compaction said: the " +
    "summary was refused"
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: both,
  })
  expect(await about()).toEqual([`Run ${RUN} failed: ${reason}`])
  const [alert] = (await alerts()).filter((i: any) => /^Run /.test(i.title))
  expect(alert.body).toStartWith(`OpenCode said:\n\n    ${both}\n\n`)
  const news = told.find((x) => x.includes(`run ${RUN} failed`))!
  expect(news).toContain(`OpenCode said:\n> ${both}`)
})

test("a blocked reply whose compaction fails, with no text of the turn: what the compaction said alone", async () => {
  await working()
  await fails("ses_run1", FILTER, null)
  t.clock.advance(MIN)
  await sent()
  await starts()
  await fails("ses_run1", FILTER, null)
  t.clock.advance(MIN)
  await sent("compact")
  await sent()
  const reason = "its reply was blocked and its compaction failed"
  const said = "The compaction said: the summary was refused"
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: said,
  })
  expect(await about()).toEqual([`Run ${RUN} failed: ${reason}`])
  const [alert] = (await alerts()).filter((i: any) => /^Run /.test(i.title))
  expect(alert.body).toStartWith(`OpenCode said:\n\n    ${said}\n\n`)
})

test("a used-up budget that no substitute takes over: one alert, with the text", async () => {
  const text = "Budget has been exceeded! Current cost: 10044.24, Max: 10000.0"
  await working()
  await fails("ses_run1", BAD, text)
  const reason = "a budget of its provider is used up (provider.quota)"
  expect((await runs())[0]).toMatchObject({
    state: "failed",
    reason,
    error_message: text,
  })
  expect(await about()).toEqual([`Run ${RUN} failed: ${reason}`])
})

test("the notice with a last reply too: OpenCode's words, then the reply, each as a quote", async () => {
  await working(lead)
  // it waits for a command of its own, then the turn after it fails
  await ends({ reply: "I wait for the tests.", commands: 1 })
  expect((await runs())[0].state).toBe("running")
  await starts()
  await fails()
  await passes()
  const news = told.find((x) => x.includes(`run ${RUN} failed`))!
  expect(news).toContain(
    `not retried. It cost $0.00. OpenCode said:\n> ${SAID}\n` +
      "Its last reply:\n> I wait for the tests.",
  )
})

/*
 * A job's `to` may be a list with the owner in it (the review of 1.8.1:
 * two alerts for one failed run, the first with the text as a quote, which
 * is markdown on the owner's page).
 */
test("a job that reports to the owner and an agent: one alert, the run's, and the agent's notice", async () => {
  await working(undefined, { to: "owner,team:lead" })
  await fails("ses_run1", BAD, EVIL)
  await passes()
  const items = await alerts()
  expect(items.map((i: any) => i.title)).toEqual([
    `Run ${RUN} failed: its turn failed (${BAD}); not retried`,
  ])
  // (a code block: no link, no picture)
  expect(items[0].body).toStartWith(`OpenCode said:\n\n    ${EVIL}\n\n`)
  const news = told.filter((x) => x.includes(`run ${RUN} failed`))
  expect(news.length).toBe(1)
})

/*
 * The second look at 1.8.1: the owner's word was for "the starter's
 * notice". Whom a job reports to besides (its `to`, for a run that the
 * owner or a schedule started) did not start the run: a pattern would have
 * typed a provider's text into every agent of a team.
 */
test("an agent that a job reports to, and that did not start the run, reads the reason without the provider's text", async () => {
  await working(undefined, { to: "team:*" })
  await fails()
  await passes()
  const news = told.filter((x) => x.includes(`run ${RUN} failed`))
  expect(news.length).toBe(1)
  expect(news[0]).toContain(
    `It failed: its turn failed (${BAD}); not retried. It cost $0.00. The ` +
      "owner has what OpenCode said of it.",
  )
  expect(news[0]).not.toContain("Provider returned error")
  // (the owner does: in the alert, and in the run)
  expect((await alerts())[0].body).toContain(SAID)
  expect((await runs())[0].error_message).toBe(SAID)
})

test("an agent that is no run keeps its own alert, with the advice to retry", async () => {
  await report(t, HOST, [{ type: "turn.started", session: "ses_lead" }])
  await fails("ses_lead")
  const items = await alerts()
  expect(items.map((i: any) => i.title)).toEqual([
    `Agent team:lead: its turn failed (${BAD}); not retried`,
  ])
  expect(items[0].body).toStartWith(`OpenCode said:\n\n    ${SAID}\n\n`)
  expect(items[0].body).toContain("autocode retry team:lead")
})

test("OpenCode's empty turn right after the failed one is not said to be the session working again", async () => {
  await working(lead)
  await fails()
  // OpenCode 2.4.5: a turn of its own, milliseconds later, over at once
  await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
  await report(t, HOST, [
    { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
  ])
  await passes(8)
  expect(await history("run.stopped")).toEqual([])
  expect(told.filter((x) => x.includes("was stopped"))).toEqual([])
  expect(told.filter((x) => x.includes(`run ${RUN} failed`)).length).toBe(1)
  expect(stops).toEqual([])
})

test("such a turn that does not end by itself is stopped after 5 s, and that is told", async () => {
  await working(lead)
  await fails()
  await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
  await passes(3)
  expect(await history("run.stopped")).toEqual([])
  await passes(4)
  expect((await history("run.stopped")).map((h) => h.data.why)).toEqual([
    "after its end",
  ])
  expect(told.filter((x) => x.includes("was stopped")).length).toBe(1)
  expect(stops).toEqual(["ses_run1"])
})

test("a turn that begins by itself later, with a starter, is stopped at once, as before", async () => {
  await working(lead)
  await fails()
  await passes(2)
  await report(t, HOST, [
    { type: "turn.started", session: "ses_run1", by: "notice" },
  ])
  expect((await history("run.stopped")).map((h) => h.data.why)).toEqual([
    "after its end",
  ])
})

test("a batch's line for a failed run has what OpenCode said, and so has the run's own view", async () => {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 2, run_usd: 5 })
  const id = (
    await as(lead, "POST", "/v1/jobs/mail/batch", { texts: ["one", "two"] })
  ).body.batch.id
  // (both runs spawned, registered and prompted)
  await passes()
  for (const session of ["ses_run1", "ses_run2"])
    await report(t, HOST, [{ type: "turn.started", session }])
  await fails("ses_run1")
  await report(t, HOST, [
    {
      type: "turn.ended",
      session: "ses_run2",
      outcome: "succeeded",
      reply: "Five lines.",
    },
  ])
  await passes()
  const done = told.find((x) => x.startsWith(`[autocode] batch ${id} done`))!
  // (the text as code: it is a provider's)
  expect(done).toContain(
    `| failed | $0.00 | one | its turn failed (${BAD}); not retried: ` +
      `\`${SAID}\`\n`,
  )
  const one = (await as(lead, "GET", `/v1/batches/${id}/runs/1`)).body
  expect(one.run ?? one).toMatchObject({ state: "failed", error_message: SAID })
  // its starter's alone: another agent reads nothing of the batch
  const other = await registered(t, HOST, "ses_other", "team:other")
  for (const path of [`/v1/batches/${id}`, `/v1/batches/${id}/runs/1`])
    expect((await as(other, "GET", path)).status).toBe(404)
  // and no agent reads a run's view (the admin token's)
  expect((await as(lead, "GET", `/v1/runs/${RUN}`)).status).toBe(403)
  // the owner hears of the batch's failed runs once, not of each
  expect((await alerts()).map((i: any) => i.title)).toEqual([
    `Batch ${id} of the job mail: 1 of 2 runs failed`,
  ])
})

/*
 * The review of 1.8.1: for a batch that the owner started the notice is an
 * alert, whose body is shown as markdown. The text stood bare in the line.
 */
test("a batch's line has the provider's text as code: no link, no picture, no column of its own", async () => {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 2, run_usd: 5 })
  const made = await owner("POST", "/v1/jobs/mail/batch", { texts: ["one"] })
  expect(made.status).toBe(201)
  await passes()
  await starts()
  await fails("ses_run1", BAD, `${EVIL} \`rm\` a | b`)
  await passes()
  const done = (await alerts()).find((i: any) => /^Batch .* done/.test(i.title))
  const line = String(done.body)
    .split("\n")
    .find((l) => l.includes("evil.example"))
  expect(line).toEndWith(
    ` | failed | $0.00 | one | its turn failed (${BAD}); not retried: ` +
      `\`${EVIL} 'rm' a / b\``,
  )
})

/*
 * The second look: the table was one paragraph of markdown, so a single
 * backtick in an earlier cell (a run's text cut at 40 characters, another
 * run's first line) closed the text's own code, and its picture was shown.
 * To the owner the whole table is a code block.
 */
test("the owner's alert has a batch's table as a code block, whatever its other cells hold", async () => {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 2, run_usd: 5 })
  await owner("POST", "/v1/jobs/mail/batch", {
    texts: ["fix `src/a.ts", "Review `server/src/batches.ts` and say why"],
  })
  await passes()
  for (const session of ["ses_run1", "ses_run2"])
    await report(t, HOST, [{ type: "turn.started", session }])
  await report(t, HOST, [
    {
      type: "turn.ended",
      session: "ses_run1",
      outcome: "succeeded",
      reply: "Done: see `out.md",
    },
  ])
  await fails("ses_run2", BAD, EVIL)
  await passes()
  const done = (await alerts()).find((i: any) => /^Batch .* done/.test(i.title))
  const parts = String(done.body).split("\n\n")
  const table = parts.find((p) => p.includes("evil.example"))!
  // (between empty lines, each line four spaces in)
  expect(table.split("\n").length).toBe(3)
  for (const l of table.split("\n")) expect(l).toStartWith("    ")
  expect(parts.filter((p) => p.includes("evil.example")).length).toBe(1)
  expect(parts.indexOf(table)).toBeGreaterThan(0)
  expect(parts.indexOf(table)).toBeLessThan(parts.length - 1)
})

test("a batch's line keeps the end of a long text, where the cause stands", async () => {
  const long =
    `Provider returned error. The provider said: ${"word ".repeat(80)}` +
    "THE CAUSE IS HERE."
  expect(long.length).toBeLessThan(500)
  await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 2, run_usd: 5 })
  const id = (await as(lead, "POST", "/v1/jobs/mail/batch", { texts: ["one"] }))
    .body.batch.id
  await passes()
  await starts()
  await fails("ses_run1", BAD, long)
  await passes()
  const line = (await as(lead, "GET", `/v1/batches/${id}`)).body.batch.runs[0]
    .line as string
  expect((await runs())[0].error_message).toBe(long)
  expect(line).toEndWith("THE CAUSE IS HERE.`")
  // a text past the line's room is cut inside its code
  t.server.db.run("UPDATE runs SET error_message = ?", ["x ".repeat(700)])
  const cut = (await as(lead, "GET", `/v1/batches/${id}`)).body.batch.runs[0]
    .line as string
  expect(cut.length).toBe(600)
  expect(cut).toEndWith("…`")
})

// Known, and left (the review of 1.8.1, 22): not only OpenCode's empty turn.
test("any turn without a named starter within 10 s of the failure has the 5 s", async () => {
  await working(lead)
  await fails()
  t.clock.advance(9000)
  await starts()
  const stopped = async () => (await history("run.stopped")).length
  const before = await stopped()
  await passes(4)
  const mid = await stopped()
  await passes(2)
  expect([before, mid, await stopped()]).toEqual([0, 0, 1])
})
