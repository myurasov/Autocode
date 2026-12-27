/*
 * The costs of job runs (the owner, 2026-11-09, rc2): a run's steps count
 * for whom it was for. A run an agent started counts for that agent (its
 * Today, Daily Cap, Last 7 Days and Total, and its cap's notice and pause);
 * a run another run started counts up the chain to the first agent; a run an
 * ask started (job:<name>) counts for the agent that asked; a run of a job an
 * agent set counts for that agent. Runs no agent started (the owner, a
 * schedule) count for their job's row, `job:<name>`. Each cost is in exactly
 * one row, so the totals are the true spend; an agent's tooltip says how much
 * was its runs'. Each run's own cost (the Jobs page) and run_usd stay.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  sessionToken,
  settingsRead,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
let lead: string
const HOST = "m:1"

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  // An agent is told when its settings change (1.2.3; its own tests are in
  // settings-notice.test.ts). That is not this file's subject: its agents
  // take that notice as read, so what waits for them is what is tested.
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)

const JOB = {
  host: HOST,
  model: "fake/main",
  prompt: "Summarize the mail.",
  trigger: "fire-only",
}

// Each spawn answered with a fresh session, as the plugin does.
let spawned = 0
async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) {
    if (i.type === "spawn") {
      spawned += 1
      await ack(t, HOST, i.id, { session: `ses_run${spawned}` })
    } else await ack(t, HOST, i.id, { ok: true })
  }
  return out
}
// The next run through to its prompted session: its session and token.
async function runs_() {
  await sent()
  await sent()
  const session = `ses_run${spawned}`
  return { session, token: await sessionToken(t, HOST, session) }
}
const step = (session: string, usd: number, n: string) =>
  report(t, HOST, [{ type: "cost", session, usd, step: n, context: 1000 }])
const turn = async (session: string, f: () => Promise<unknown>) => {
  await report(t, HOST, [{ type: "turn.started", session }])
  await f()
  await report(t, HOST, [{ type: "turn.ended", session, outcome: "succeeded" }])
}
const costs = async (q = "") => (await owner("GET", `/v1/costs${q}`)).body
const row = async (id: string) =>
  (await costs()).agents.find((a: any) => a.agent === id)

beforeEach(async () => {
  spawned = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

/*
 * 1.2.2 (the owner, 2026-11-29: "yes both", to a wish of the Kaggle side):
 * an agent reads what each of its runs cost. Its status lists the runs of
 * today whose cost counts for it; the result notice says the run's cost.
 */
describe("an agent reads what each of its runs cost", () => {
  const DAY = 24 * 60 * 60_000
  const mine = async (token = lead) =>
    (await as(token, "GET", "/v1/me")).body.cost

  /*
   * 1.4.3 (the owner picked it from the open points, 2026-12-05; an
   * observation of the Kaggle side: only the cap guards a run on a dear
   * model, and an agent could not read it). A run that works says its cap
   * beside what it spent so far; and the run's own session, whose steps
   * count for its payer, reads its own spend and cap.
   */
  test("a run that works says its cap: its job's as it is now, the run's own once the job is deleted; an ended run says none", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 2 })
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const run = await runs_()
    await report(t, HOST, [{ type: "turn.started", session: run.session }])
    await step(run.session, 0.4, "s1")
    expect((await mine()).runs_today).toMatchObject([
      { job: "mail", state: "running", today_usd: 0.4, run_usd: 2 },
    ])
    // the job set again: its cap now holds for the run that works
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 5 })
    expect((await mine()).runs_today[0].run_usd).toBe(5)
    // the job deleted: the cap the run started with
    await owner("DELETE", "/v1/jobs/mail")
    expect((await mine()).runs_today[0].run_usd).toBe(2)
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: run.session,
        outcome: "succeeded",
        reply: "Done.",
      },
    ])
    expect((await mine()).runs_today).toMatchObject([
      { state: "succeeded", cost: 0.4, run_usd: null },
    ])
  })

  /*
   * The second look of the review before 1.4.3. A session is its run's
   * while the run works, whoever is registered in it: one that registers
   * under another ID does not take its steps off its payer's bill. (Since
   * 1.6.8 a run cannot unregister itself; the owner can unregister it. A
   * failed run's kept session that somebody registers later is that
   * agent's: owner-model.test.ts.)
   */
  test("a working run that registers its session under another ID still counts for the run and for its payer", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 2 })
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const run = await runs_()
    await report(t, HOST, [{ type: "turn.started", session: run.session }])
    await step(run.session, 0.4, "s1")
    const [{ id }] = (await mine()).runs_today
    expect(
      (await owner("DELETE", `/v1/agents/${encodeURIComponent(id)}`)).status,
    ).toBe(200)
    const other = await registered(t, HOST, run.session, "team:other")
    await step(run.session, 0.25, "s2")
    expect((await mine()).runs_today).toMatchObject([
      { job: "mail", state: "running", today_usd: 0.65 },
    ])
    expect((await mine()).today_usd).toBe(0.65)
    expect((await mine(other)).today_usd).toBe(0)
  })

  test("a run's own session reads what the run spent so far and its cap; an agent's session has no such part", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 2 })
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const run = await runs_()
    await report(t, HOST, [{ type: "turn.started", session: run.session }])
    await step(run.session, 0.4, "s1")
    await step(run.session, 0.25, "s2")
    const me = (await as(run.token, "GET", "/v1/me")).body
    expect(me.cost.run).toEqual({
      id: me.agent.id,
      usd: 0.65,
      run_usd: 2,
      // (since 1.6.14: when it is stopped)
      ends_at: "2026-10-28T13:00:00.000Z",
    })
    // a job with no cap
    await owner("PUT", "/v1/jobs/news", JOB)
    await as(lead, "POST", "/v1/jobs/news/run", {})
    const free = await runs_()
    expect((await as(free.token, "GET", "/v1/me")).body.cost.run).toMatchObject(
      { usd: 0, run_usd: null },
    )
    expect((await mine()).run).toBeUndefined()
  })

  test("status lists its runs of today, newest first: job, state, model, effort, today's dollars and the whole", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, variant: "high" })
    await owner("PUT", "/v1/jobs/news", JOB)
    expect((await mine()).runs_today).toEqual([])
    const first = (await as(lead, "POST", "/v1/jobs/mail/run", {})).body.run
    const mail = await runs_()
    await step(mail.session, 0.25, "s1")
    expect(
      (await as(mail.token, "POST", "/v1/me/finish", { result: "Done." }))
        .status,
    ).toBe(200)
    t.clock.advance(2 * 60_000)
    const second = (await as(lead, "POST", "/v1/jobs/news/run", {})).body.run
    const news = await runs_()
    await step(news.session, 0.15, "s2")
    // a run the owner started is its job's, not the lead's
    await owner("PUT", "/v1/jobs/own", JOB)
    await owner("POST", "/v1/jobs/own/run")
    const own = await runs_()
    await step(own.session, 0.5, "s3")
    const cost = await mine()
    expect(cost.runs_today_usd).toBe(0.4)
    expect(cost.runs_today).toEqual([
      {
        id: second.id,
        job: "news",
        state: "running",
        model: "fake/main",
        variant: null,
        started: second.started,
        ended: null,
        today_usd: 0.15,
        cost: 0.15,
        // no cap on this job (1.4.3)
        run_usd: null,
      },
      {
        id: first.id,
        job: "mail",
        state: "succeeded",
        model: "fake/main",
        variant: "high",
        started: first.started,
        ended: expect.any(String),
        today_usd: 0.25,
        cost: 0.25,
        run_usd: null,
      },
    ])
    // no other agent sees them
    const other = await registered(t, HOST, "ses_other", "team:other")
    expect((await mine(other)).runs_today).toEqual([])
    // the next day: the one that ended is gone; the one that still works
    // stays, with what it spends today beside its whole cost
    t.clock.advance(DAY)
    expect((await mine()).runs_today).toMatchObject([
      { id: second.id, state: "running", today_usd: 0, cost: 0.15 },
    ])
    await step(news.session, 0.05, "s4")
    expect((await mine()).runs_today).toMatchObject([
      { id: second.id, state: "running", today_usd: 0.05, cost: 0.2 },
    ])
    // one more day on, it ends without a step of that day: it ended
    // today, so it is listed (the review before 1.2.2)
    t.clock.advance(DAY)
    await as(news.token, "POST", "/v1/me/finish", { result: "Late." })
    expect((await mine()).runs_today).toMatchObject([
      { id: second.id, state: "succeeded", today_usd: 0, cost: 0.2 },
    ])
    // and the day after that it is gone
    t.clock.advance(DAY)
    expect((await mine()).runs_today).toEqual([])
  })

  // 1.6.8, the review: the list is cut at 200, and an old run that still
  // works is the one that somebody wants to cancel
  test("the runs that work come first, then the ended ones; those it started of another's job are a list of their own", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("PUT", "/v1/jobs/news", JOB)
    const old = (await as(lead, "POST", "/v1/jobs/mail/run", {})).body.run
    await runs_()
    t.clock.advance(2 * 60_000)
    const over = (await as(lead, "POST", "/v1/jobs/news/run", {})).body.run
    const news = await runs_()
    await as(news.token, "POST", "/v1/me/finish", { result: "Done." })
    expect((await mine()).runs_today.map((r: any) => r.id)).toEqual([
      old.id,
      over.id,
    ])
    // another agent's job: its cost counts for that agent
    await owner("PATCH", "/v1/settings", {
      server: { "agent.job_mode": "allow" },
    })
    const other = await registered(t, HOST, "ses_other", "team:other")
    await as(other, "POST", "/v1/me/jobs", {
      name: "scan",
      model: "fake/main",
      prompt: "Scan.",
      trigger: "fire-only",
      run_usd: 5,
      max_runs: 2,
    })
    const path = "/v1/jobs/team%3Aother%3Ascan/run"
    const theirs = (await as(lead, "POST", path, {})).body.run
    // (not one that its own agent started, nor one of the agent's own list)
    await as(other, "POST", path, {})
    const started = async (token = lead) =>
      (await as(token, "GET", "/v1/me")).body.runs_started
    expect(await started()).toEqual([
      {
        id: theirs.id,
        job: "team:other:scan",
        state: "starting",
        started: theirs.started,
        bill_to: "team:other",
      },
    ])
    expect(await started(other)).toEqual([])
    // (runs.started_by says "owner" or "schedule" for the others, and an
    // agent may be called so)
    t.server.db
      .query(
        "UPDATE runs SET how = 'schedule', started_by = 'schedule' WHERE id != ? AND job = 'team:other:scan'",
      )
      .run(theirs.id)
    const named = await registered(t, HOST, "ses_named", "schedule")
    expect(await started(named)).toEqual([])
    expect((await mine()).runs_today.map((r: any) => r.id)).toEqual([
      old.id,
      over.id,
    ])
    await as(lead, "POST", `/v1/runs/${encodeURIComponent(theirs.id)}/cancel`, {
      text: "not needed",
    })
    expect(await started()).toEqual([])
  })

  test("a run of a job the agent set counts for it, whoever started it, and is listed", async () => {
    // (the owner lets it set jobs at once)
    await owner("PATCH", "/v1/settings", {
      rules: [{ match: "team:*", settings: { "agent.job_mode": "allow" } }],
    })
    const set = await as(lead, "POST", "/v1/me/jobs", {
      name: "scan",
      model: "fake/main",
      prompt: "Scan.",
      trigger: "fire-only",
      run_usd: 5,
    })
    expect(set.status, JSON.stringify(set.body)).toBe(201)
    const run = (await owner("POST", "/v1/jobs/team:lead:scan/run")).body.run
    const scan = await runs_()
    await step(scan.session, 0.2, "s1")
    expect((await mine()).runs_today).toMatchObject([
      { id: run.id, job: "team:lead:scan", state: "running", today_usd: 0.2 },
    ])
  })

  test("the result notice says the run's cost; a failed run's notice says it in its text", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, to: "team:lead" })
    const done = (await as(lead, "POST", "/v1/jobs/mail/run", {})).body.run
    const mail = await runs_()
    await step(mail.session, 1.016, "s1")
    await as(mail.token, "POST", "/v1/me/finish", { result: "Done." })
    const notices = async () =>
      (await owner("GET", "/v1/messages?agent=team:lead")).body.messages.filter(
        (m: any) => m.from === "autocode",
      )
    // it ended with finish, inside its last step, which is counted when
    // it ends: a plus after the figure (the review before 1.2.2)
    expect((await notices()).map((m: any) => m.subject)).toEqual([
      `result of run ${done.id} ($1.02+)`,
    ])
    // one that ends idle, its last reply the result: its turn ended, so
    // the figure is whole
    t.clock.advance(2 * 60_000)
    const idle = (await as(lead, "POST", "/v1/jobs/mail/run", {})).body.run
    const quiet = await runs_()
    await report(t, HOST, [{ type: "turn.started", session: quiet.session }])
    await step(quiet.session, 0.3, "s1b")
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: quiet.session,
        outcome: "succeeded",
        reply: "Done too.",
      },
    ])
    expect((await notices()).map((m: any) => m.subject)).toContain(
      `result of run ${idle.id} ($0.30)`,
    )
    // one that fails: past its cap
    t.clock.advance(2 * 60_000)
    await owner("PUT", "/v1/jobs/mail", {
      ...JOB,
      to: "team:lead",
      run_usd: 0.1,
    })
    const bad = (await as(lead, "POST", "/v1/jobs/mail/run", {})).body.run
    const again = await runs_()
    await turn(again.session, () => step(again.session, 0.42, "s2"))
    const failed = (await notices()).find(
      (m: any) => m.subject === `run ${bad.id} failed`,
    )
    expect(failed).toBeDefined()
    const whole = (await owner("GET", `/v1/messages/${failed.id}`)).body.message
    expect(whole.text).toBe(
      "It failed: run cap ($0.42 of $0.10). It cost $0.42.",
    )
  })
})

describe("whom a run's cost counts for", () => {
  test("a run an agent started counts for that agent; no row for the run", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await step("ses_lead", 0.1, "s1")
    const started = await as(lead, "POST", "/v1/jobs/mail/run", {})
    expect(started.status).toBe(201)
    const run = await runs_()
    await step(run.session, 0.25, "s2")
    await step(run.session, 0.15, "s3")
    const r = await row("team:lead")
    expect(r).toMatchObject({
      today_usd: 0.5,
      total_usd: 0.5,
      runs_today_usd: 0.4,
      runs_total_usd: 0.4,
    })
    expect(r.week.at(-1).usd).toBe(0.5)
    const ids = (await costs()).agents.map((a: any) => a.agent)
    expect(ids).toEqual(["team:lead"])
    // each cost once: the totals are the true spend
    expect((await costs()).totals).toMatchObject({ today_usd: 0.5 })
    // the run's own cost stays, on the Jobs page
    const view = (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
    await turn(run.session, async () => {})
    expect((await owner("GET", "/v1/runs?job=mail")).body.runs[0].cost).toBe(
      0.4,
    )
    expect(view.bill_to).toBe("team:lead")
    // an agent's days: its own and its runs'
    const days = (await owner("GET", "/v1/costs/team:lead")).body
    expect(days.days[0]).toMatchObject({ usd: 0.5, steps: 3 })
    expect(days.cost).toMatchObject({ runs_total_usd: 0.4 })
  })

  test("a run another run started counts up the chain to the first agent", async () => {
    await owner("PUT", "/v1/jobs/outer", JOB)
    await owner("PUT", "/v1/jobs/inner", JOB)
    await as(lead, "POST", "/v1/jobs/outer/run", {})
    const outer = await runs_()
    const inner = await as(outer.token, "POST", "/v1/jobs/inner/run", {})
    expect(inner.status).toBe(201)
    const run = await runs_()
    await step(outer.session, 0.2, "o1")
    await step(run.session, 0.3, "i1")
    expect(await row("team:lead")).toMatchObject({
      today_usd: 0.5,
      runs_today_usd: 0.5,
    })
    const all = (await owner("GET", "/v1/runs")).body.runs
    expect(all.map((r: any) => r.bill_to)).toEqual(["team:lead", "team:lead"])
  })

  test("a run an ask started (job:<name>) counts for the agent that asked", async () => {
    await owner("PUT", "/v1/jobs/answerer", JOB)
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.approval_mode": "job:answerer" } },
    })
    await as(lead, "POST", "/v1/me/approvals", { text: "Go?" })
    const run = await runs_()
    await step(run.session, 0.3, "a1")
    expect(await row("team:lead")).toMatchObject({
      today_usd: 0.3,
      runs_today_usd: 0.3,
    })
  })

  test("runs no agent started count for the job's row, job:<name>", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, trigger: "every 1h" })
    await owner("POST", "/v1/jobs/mail/run")
    const run = await runs_()
    await step(run.session, 0.25, "m1")
    await turn(run.session, async () => {})
    t.clock.advance(60 * 60_000)
    const next = await runs_()
    await step(next.session, 0.5, "m2")
    const view = await costs()
    const job = view.agents.find((a: any) => a.agent === "job:mail")
    expect(job).toMatchObject({
      registered: false,
      status: "job",
      job: "mail",
      today_usd: 0.75,
      total_usd: 0.75,
      daily_usd: "off",
    })
    expect(job.week.at(-1).usd).toBe(0.75)
    // no row for a single run
    expect(view.agents.map((a: any) => a.agent)).toEqual([
      "job:mail",
      "team:lead",
    ])
    expect(view.totals.today_usd).toBe(0.75)
    const days = (await owner("GET", "/v1/costs/job:mail")).body
    expect(days).toMatchObject({ agent: "job:mail", registered: false })
    expect(days.days[0]).toMatchObject({ usd: 0.75, steps: 2 })
    // a run's own ID has no costs of its own any more
    const runId = (await owner("GET", "/v1/runs?job=mail")).body.runs[0].id
    expect(
      (await owner("GET", `/v1/costs/${encodeURIComponent(runId)}`)).status,
    ).toBe(404)
  })

  test("the agent's cap counts its runs: the notice, and the pause", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.daily_usd": 1 } },
    })
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const run = await runs_()
    await step(run.session, 0.95, "c1")
    // the notice at agent.cap_warn goes to the agent, not to the run
    const notices = (await owner("GET", "/v1/history?kind=cap.warned")).body
      .history
    expect(notices.map((h: any) => h.agent)).toEqual(["team:lead"])
    await turn(run.session, () => step(run.session, 0.2, "c2"))
    // past the cap: the agent is paused (no turn of its own runs); the run
    // goes on to its own limits
    const agent = (await owner("GET", "/v1/agents/team:lead")).body.agent
    expect(agent.status).toBe("paused")
    const alert = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === "alert" && i.agent === "team:lead",
    )
    expect(alert.title).toBe("team:lead reached its daily cap ($1.15 of $1.00)")
    expect((await owner("GET", "/v1/runs?job=mail")).body.runs[0].state).toBe(
      "running",
    )
  })

  test("past the cap during its own turn, the agent is paused when that turn ends", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.daily_usd": 1 } },
    })
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const run = await runs_()
    await report(t, HOST, [{ type: "turn.started", session: "ses_lead" }])
    await step(run.session, 1.2, "p1")
    await turn(run.session, async () => {})
    expect((await owner("GET", "/v1/agents/team:lead")).body.agent.status).toBe(
      "working",
    )
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_lead", outcome: "succeeded" },
    ])
    expect((await owner("GET", "/v1/agents/team:lead")).body.agent.status).toBe(
      "paused",
    )
  })

  test("run_usd still caps the run by its own cost", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 0.5 })
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const run = await runs_()
    await turn(run.session, () => step(run.session, 0.6, "u1"))
    expect(
      (await owner("GET", "/v1/runs?job=mail")).body.runs[0],
    ).toMatchObject({
      state: "failed",
      reason: "run cap ($0.60 of $0.50)",
      cost: 0.6,
    })
    expect(await row("team:lead")).toMatchObject({ today_usd: 0.6 })
  })

  // A run's last step (the one that called finish) is reported after the
  // run ended and its agent went: it still counts, for whom the run was
  // for, and in the run's own cost (found in the review of rc2).
  test("a step reported after the run finished still counts, and in the run's cost", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const run = await runs_()
    await step(run.session, 0.1, "f1")
    const fin = await as(run.token, "POST", "/v1/me/finish", { result: "done" })
    expect(fin.status).toBe(200)
    await step(run.session, 0.2, "f2")
    expect(await row("team:lead")).toMatchObject({
      today_usd: 0.3,
      runs_today_usd: 0.3,
    })
    expect(
      (await owner("GET", "/v1/runs?job=mail")).body.runs[0],
    ).toMatchObject({ state: "succeeded", cost: 0.3 })
  })

  test("an agent cannot take an ID that starts with job:", async () => {
    const t2 = await sessionToken(t, HOST, "ses_x")
    const res = await as(t2, "POST", "/v1/agents", { id: "job:mail" })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toContain("job:")
  })

  test("a job row's spend stays after its job is deleted", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    const run = await runs_()
    await step(run.session, 0.25, "d1")
    await owner("DELETE", "/v1/jobs/mail")
    expect(await row("job:mail")).toMatchObject({ total_usd: 0.25 })
  })
})
