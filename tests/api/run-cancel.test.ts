/*
 * A run can be cancelled, and one whose session is gone ends at once (spec,
 * Spawned Agents; 1.6.8; the owner, 2026-12-23: "message autocode engineer
 * to implement that", of a way to end a run without waiting out its time
 * limit). Through 1.6.7 nobody could stop one run: an agent deleted the
 * sessions of eight, and each counted as working until its time limit, held
 * one of the job's places, and then failed with an alert to the owner. The
 * plugin is played over its channel.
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
let other: string
const HOST = "m:1"
const SEC = 1000
const MIN = 60_000
const MAIL = "mail:2026-10-28T12:00"
const REVIEW = "team:lead:review:2026-10-28T12:00"
const GONE = "its session was deleted in OpenCode"

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const enc = encodeURIComponent
const cancel = (run: string, text?: string, token = t.admin) =>
  as(
    token,
    "POST",
    `/v1/runs/${enc(run)}/cancel`,
    text === undefined ? {} : { text },
  )

const JOB = {
  host: HOST,
  model: "fake/main",
  prompt: "Summarize today's mail in five lines.",
  trigger: "fire-only",
  to: "owner",
}

// The instructions sent on a tick, acked as the plugin does.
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
const of = (out: any[], type: string) =>
  out.filter((i) => i.type === type).map((i) => i.payload)
const typed = (out: any[]) =>
  of(out, "inject").map((p) => String(p.text).split("\n")[0])
const runs = async (job: string) =>
  (await owner("GET", `/v1/runs?job=${enc(job)}`)).body.runs
const run_ = async (id: string) =>
  (await owner("GET", `/v1/runs/${enc(id)}`)).body.run
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history.map(
    (h: any) => h.data,
  )
const inbox = async () => (await owner("GET", "/v1/inbox")).body.items
const turn = (type: "started" | "ended", session = "ses_run1") =>
  report(t, HOST, [
    {
      type: `turn.${type}`,
      session,
      ...(type === "ended" ? { outcome: "interrupted" } : {}),
    },
  ])
const deleted = (session = "ses_run1") =>
  report(t, HOST, [{ type: "session.deleted", session }])
const offline = () =>
  t.server.db.query("UPDATE hosts SET online = 0 WHERE id = ?").run(HOST)
const step = (usd: number, id = "s1") =>
  report(t, HOST, [
    { type: "cost", session: "ses_run1", usd, step: id, context: 1000 },
  ])

// A run of the owner's job "mail" whose session runs a turn; `by`: who
// started it (the owner).
async function mail(job: Record<string, unknown> = {}, by = t.admin) {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, ...job })
  expect((await as(by, "POST", "/v1/jobs/mail/run", {})).status).toBe(201)
  await sent()
  await sent()
  await turn("started")
}
// A run of team:lead's own job "review" that works; `by`: who started it.
async function review(job: Record<string, unknown> = {}, by = lead) {
  const set = await as(lead, "POST", "/v1/me/jobs", {
    ...JOB,
    name: "review",
    to: undefined,
    host: undefined,
    run_usd: 5,
    max_runs: 2,
    ...job,
  })
  expect(set.status).toBe(201)
  const res = await as(by, "POST", `/v1/jobs/${enc("team:lead:review")}/run`)
  expect(res.status).toBe(201)
  await sent()
  await sent()
  await turn("started")
}

beforeEach(async () => {
  spawned = 0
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
  other = await registered(t, HOST, "ses_other", "team:other")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("an agent cancels a run", () => {
  test("of a job of its own: over at once, in the state cancelled, with who and why; its place is free, and nobody is alerted or told", async () => {
    await review({ max_runs: 1 })
    t.clock.advance(MIN)
    expect(
      (await as(lead, "POST", "/v1/jobs/review/run", {})).body.error.code,
    ).toBe("job_busy")
    const res = await cancel(REVIEW, " Its work moved\n to b7. ", lead)
    expect(res.status).toBe(200)
    expect(res.body.run).toMatchObject({
      id: REVIEW,
      state: "cancelled",
      reason: "by team:lead: Its work moved to b7.",
      result: null,
      ended: new Date(t.clock.now()).toISOString(),
      session_kept: false,
      session_until: null,
    })
    expect(await run_(REVIEW)).toMatchObject({ state: "cancelled" })
    expect(await history("run.cancelled")).toEqual([
      {
        id: REVIEW,
        job: "team:lead:review",
        by: "team:lead",
        reason: "Its work moved to b7.",
      },
    ])
    expect(await history("run.failed")).toEqual([])
    // the next one starts at once
    expect((await as(lead, "POST", "/v1/jobs/review/run", {})).status).toBe(201)
    const out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(typed(out)).toEqual([])
    expect(await inbox()).toEqual([])
    // and the run is no agent any more
    const agents = (await owner("GET", "/v1/agents")).body.agents
    expect(agents.map((a: any) => a.id)).not.toContain(REVIEW)
  })

  test("that it started, of a job of the owner's; and one of its job that somebody else started", async () => {
    await mail({}, lead)
    expect((await cancel(MAIL, "not needed", lead)).status).toBe(200)
    await sent()
    await turn("ended")
    t.clock.advance(MIN)
    spawned = 0
    await review({}, t.admin)
    const [run] = await runs("team:lead:review")
    expect((await cancel(run.id, "not needed", lead)).status).toBe(200)
  })

  test("not another's: neither a run of its job nor one that it started", async () => {
    await mail()
    const res = await cancel(MAIL, "I do not like it", other)
    expect(res.status).toBe(403)
    expect(res.body.error).toEqual({
      code: "forbidden",
      message:
        `the run ${MAIL} is none of yours: an agent cancels the runs that ` +
        "it started, and those of the jobs that it set",
    })
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
    expect(await history("run.cancelled")).toEqual([])
  })

  // (runs.started_by says "schedule" or "ask" for these, and an agent may
  // have such an ID)
  test("not one that the schedule or an ask started, whatever the agent is called", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, trigger: "every 1h" })
    t.clock.advance(60 * MIN)
    await hello(t, HOST)
    await sent()
    const [run] = await runs("mail")
    expect(run).toMatchObject({ how: "schedule", by: "schedule" })
    const named = await registered(t, HOST, "ses_named", "schedule")
    expect((await cancel(run.id, "mine", named)).status).toBe(403)
    expect((await run_(run.id)).state).not.toBe("cancelled")
  })

  test("a run that names itself is told to finish", async () => {
    await mail()
    const self = await sessionToken(t, HOST, "ses_run1")
    const res = await cancel(MAIL, "I am done", self)
    expect(res.status).toBe(403)
    expect(res.body.error.message).toBe(
      "this is your own run: end it with finish",
    )
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
  })

  test("a run cancels a run that it started", async () => {
    await mail()
    const self = await sessionToken(t, HOST, "ses_run1")
    await owner("PUT", "/v1/jobs/index", JOB)
    expect((await as(self, "POST", "/v1/jobs/index/run")).status).toBe(201)
    await sent()
    await sent()
    const [child] = await runs("index")
    expect((await cancel(child.id, "found it", self)).status).toBe(200)
    expect(await run_(child.id)).toMatchObject({
      state: "cancelled",
      reason: `by ${MAIL}: found it`,
    })
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
  })

  test("its own job's run by the short name too", async () => {
    await review()
    const res = await cancel("review:2026-10-28T12:00", "no", lead)
    expect(res.status).toBe(200)
    expect(res.body.run.id).toBe(REVIEW)
    // (another's short name is nothing)
    expect((await cancel("review:2026-10-28T12:00", "no", other)).status).toBe(
      404,
    )
  })

  test("without a reason it is refused", async () => {
    await mail({}, lead)
    for (const text of [undefined, "", " \n "]) {
      const res = await cancel(MAIL, text, lead)
      expect(res.status, JSON.stringify(text)).toBe(400)
      expect(res.body.error.message).toBe("say why the run is cancelled (text)")
    }
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
  })

  test("a run that has ended is refused, with how it ended; so is one that is not there", async () => {
    await mail({}, lead)
    const self = await sessionToken(t, HOST, "ses_run1")
    await as(self, "POST", "/v1/me/finish", { result: "done" })
    let res = await cancel(MAIL, "too late", lead)
    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({
      code: "run_over",
      message: `the run ${MAIL} is over: it succeeded at 2026-10-28 05:00 PDT`,
    })
    await turn("ended")
    t.clock.advance(MIN)
    spawned = 0
    await mail({}, lead)
    const [run] = await runs("mail")
    await cancel(run.id, "first", lead)
    res = await cancel(run.id, "second", lead)
    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(
      `the run ${run.id} is over: it was cancelled at 2026-10-28 05:01 PDT ` +
        "(by team:lead: first)",
    )
    res = await cancel("mail:none", "x", lead)
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe("no_run")
  })
})

/*
 * The review before 1.6.8: "its place is free at once" was not so for a job
 * with one run at a time, the default. It starts one run a minute at most
 * (a brake for one whose session cannot start), and the cancelled run
 * counted: whoever saw a mistake in what they had just started had to wait.
 */
describe("a job with one run at a time, in the minute of a cancelled run", () => {
  const start = () => as(lead, "POST", "/v1/jobs/mail/run", {})
  test("starts the next one at once, as often as one is cancelled; a run that ended otherwise holds the minute", async () => {
    await mail({}, lead)
    await cancel(MAIL, "a typo", lead)
    let res = await start()
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(res.body.run.id).toBe(`${MAIL}.2`)
    // one at a time all the same
    expect((await start()).body.error.message).toBe(
      `job mail is running: ${MAIL}.2, started by agent team:lead`,
    )
    await cancel(`${MAIL}.2`, "another", lead)
    res = await start()
    expect(res.body.run.id).toBe(`${MAIL}.3`)
    // this one ends by itself: the brake holds until the minute is over
    await sent()
    await sent()
    const self = await sessionToken(t, HOST, "ses_run2")
    expect(
      (await as(self, "POST", "/v1/me/finish", { result: "done" })).status,
    ).toBe(200)
    res = await start()
    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(
      `a run ${MAIL}.3 was started this minute; try again in a minute`,
    )
    t.clock.advance(MIN)
    expect((await start()).body.run.id).toBe("mail:2026-10-28T12:01")
  })
})

describe("the owner cancels a run", () => {
  test("any, without having to say why; the agent that started it is told, with what it cost", async () => {
    await mail({}, lead)
    await step(0.25)
    const res = await cancel(MAIL)
    expect(res.status).toBe(200)
    expect(res.body.run).toMatchObject({
      state: "cancelled",
      reason: "by the owner",
      cost: 0.25,
    })
    expect(await history("run.cancelled")).toEqual([
      { id: MAIL, job: "mail", by: "owner", reason: null },
    ])
    t.clock.advance(2 * SEC)
    const [told] = of(await sent(), "inject")
    expect(told.session).toBe("ses_lead")
    expect(told.text).toStartWith(`[autocode] run ${MAIL} was cancelled\n\n`)
    expect(told.text).toContain("The owner cancelled it. It cost $0.25 so far.")
    expect(await inbox()).toEqual([])
  })

  test("with a reason; a run whose result was the owner's own needs no word to the owner", async () => {
    await mail()
    expect((await cancel(MAIL, "the wrong inbox")).body.run.reason).toBe(
      "by the owner: the wrong inbox",
    )
    t.clock.advance(2 * SEC)
    expect(typed(await sent())).toEqual([])
    expect(await inbox()).toEqual([])
  })

  test("an unknown field and a text that is none are refused", async () => {
    await mail()
    const path = `/v1/runs/${enc(MAIL)}/cancel`
    for (const body of [{ why: "x" }, { text: 7 }, []])
      expect((await owner("POST", path, body)).status).toBe(400)
    expect((await as(t.consumer, "POST", path, {})).status).toBe(403)
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
  })
})

describe("who is told of it", () => {
  test("the one that waits for the result, by whom and why; not the one who cancelled it", async () => {
    await review({}, other)
    await cancel(REVIEW, "the brief is old", lead)
    t.clock.advance(2 * SEC)
    const told = of(await sent(), "inject")
    expect(told.map((p) => p.session)).toEqual(["ses_other"])
    expect(told[0].text).toStartWith(
      `[autocode] run ${REVIEW} was cancelled\n\n`,
    )
    expect(told[0].text).toContain(
      "Agent team:lead cancelled it: the brief is old. It cost $0.00 so far.",
    )
  })

  test("the owner, in place of the result, when the job's results are the owner's", async () => {
    await review({ to: "owner" }, t.admin)
    await cancel(REVIEW, "not today", lead)
    const items = await inbox()
    expect(items.map((i: any) => i.title)).toEqual([
      `Run ${REVIEW} was cancelled`,
    ])
    expect(items[0].body).toBe(
      "Agent team:lead cancelled it: not today. It cost $0.00 so far.",
    )
  })

  test("of several that the result goes to, all but the one who cancelled it", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, to: "team:*" })
    await owner("POST", "/v1/jobs/mail/run")
    await sent()
    await sent()
    await turn("started")
    // (the job is the owner's: this run is nobody's but the owner's)
    expect((await cancel(MAIL, "no", lead)).status).toBe(403)
    await owner("DELETE", "/v1/jobs/mail")
    await cancel(MAIL, "gone")
    await turn("ended")
    t.clock.advance(MIN)
    spawned = 0
    await review({ to: "team:*" }, t.admin)
    const [run] = await runs("team:lead:review")
    for (let i = 0; i < 3; i++) await sent()
    await cancel(run.id, "not today", lead)
    t.clock.advance(2 * SEC)
    const told = of(await sent(), "inject")
    expect(told.map((p) => p.session)).toEqual(["ses_other"])
  })
})

describe("the session of a cancelled run", () => {
  test("is deleted when its turn has ended, for a job that deletes its sessions; the steps of that turn count", async () => {
    await mail({}, lead)
    await cancel(MAIL, "stop", lead)
    expect(await run_(MAIL)).toMatchObject({
      stopped: new Date(t.clock.now()).toISOString(),
    })
    let out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(of(out, "remove")).toEqual([])
    await step(0.5)
    await turn("ended")
    out = await sent()
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
    expect(await run_(MAIL)).toMatchObject({ state: "cancelled", cost: 0.5 })
    // it stopped: nothing more is sent, and no stop is told of
    t.clock.advance(10 * MIN)
    out = await sent()
    expect([...of(out, "interrupt"), ...of(out, "remove")]).toEqual([])
    expect(await history("run.stopped")).toEqual([])
    expect(await inbox()).toEqual([])
  })

  test("is kept for a job that keeps them, and is no agent's any more once the turn has ended", async () => {
    await mail({ delete_session: false }, lead)
    await cancel(MAIL, "stop", lead)
    await sent()
    await turn("ended")
    const out = await sent()
    expect(of(out, "remove")).toEqual([])
    expect(of(out, "registration")).toEqual([
      { session: "ses_run1", agent: null, ended: true },
    ])
  })

  test("that sits idle is deleted at once; its Subagents are stopped before", async () => {
    await mail({}, lead)
    await turn("ended")
    await cancel(MAIL, "stop", lead)
    const out = (await sent()).filter((i) =>
      ["interrupt", "remove"].includes(i.type),
    )
    expect(out.map((i) => i.type)).toEqual(["interrupt", "remove"])
  })

  test("whose turn goes on is interrupted again a minute later, and deleted after two that did not take", async () => {
    await mail({}, lead)
    await cancel(MAIL, "stop", lead)
    await sent()
    t.clock.advance(59 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([])
    t.clock.advance(1 * SEC)
    expect(of(await sent(), "interrupt")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(2 * MIN)
    expect(of(await sent(), "remove")).toEqual([{ session: "ses_run1" }])
  })

  /*
   * The review before 1.6.8: the interrupt was dropped after a minute, but
   * counted as the first try. A host that came back later had its turn run
   * on for a minute, and then the owner was alerted that the session "does
   * not stop", though nothing had been sent to it.
   */
  test("whose host is offline: the interrupt waits for it, and nobody is alerted", async () => {
    await mail({}, lead)
    offline()
    await cancel(MAIL, "stop", lead)
    for (let i = 0; i < 20; i++) {
      t.clock.advance(MIN)
      t.server.tick()
    }
    await hello(t, HOST, { active: ["ses_run1"] })
    let out = await sent()
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    t.clock.advance(30 * SEC)
    out = await sent()
    expect([...of(out, "interrupt"), ...of(out, "remove")]).toEqual([])
    await turn("ended")
    expect(of(await sent(), "remove")).toEqual([{ session: "ses_run1" }])
    expect(await inbox()).toEqual([])
  })

  for (const idle of [false, true])
    test(`a turn that begins there by itself after it is stopped at once, and that is not told as news (${idle ? "idle" : "at work"} when it was cancelled)`, async () => {
      await mail({ delete_session: false }, lead)
      if (idle) await turn("ended")
      await cancel(MAIL, "stop", lead)
      await sent()
      if (!idle) await turn("ended")
      await sent()
      t.clock.advance(MIN)
      await turn("started")
      const out = [...(await sent())]
      t.clock.advance(2 * SEC)
      out.push(...(await sent()))
      expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
      expect(typed(out)).toEqual([])
      expect(await history("run.stopped")).toMatchObject([
        { id: MAIL, why: "after its end" },
      ])
    })

  test("its tools say that the run has ended while its turn still runs", async () => {
    await mail({}, lead)
    const self = await sessionToken(t, HOST, "ses_run1")
    await cancel(MAIL, "stop", lead)
    const res = await as(self, "POST", "/v1/me/finish", { result: "done" })
    expect(res.body.error.code).toBe("run_ended")
    expect(await run_(MAIL)).toMatchObject({ state: "cancelled", result: null })
  })
})

describe("a run that has not begun to work", () => {
  test("its host is offline: nothing is ever spawned for it", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    offline()
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    t.server.tick()
    expect(await run_(MAIL)).toMatchObject({ state: "starting" })
    const res = await cancel(MAIL, "too late", lead)
    expect(res.body.run).toMatchObject({
      state: "cancelled",
      session: null,
      stopped: null,
    })
    await hello(t, HOST)
    expect(of(await sent(), "spawn")).toEqual([])
    expect(await run_(MAIL)).toMatchObject({ state: "cancelled" })
  })

  test("its host has not fetched the start of its session yet: that is taken back", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    await cancel(MAIL, "a typo", lead)
    expect(of(await sent(), "spawn")).toEqual([])
    expect(await run_(MAIL)).toMatchObject({ state: "cancelled" })
  })

  test("the session that its host makes for it all the same is deleted", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const [spawn] = (await instructions(t, HOST)).filter(
      (i: any) => i.type === "spawn",
    )
    await cancel(MAIL, "a typo", lead)
    await ack(t, HOST, spawn.id, { session: "ses_late" })
    t.server.tick()
    const out = await sent()
    expect(of(out, "remove")).toEqual([{ session: "ses_late" }])
    expect(typed(out)).toEqual([])
  })

  test("its prompt still waits for the host: it is not typed", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    await sent()
    t.server.tick()
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
    await cancel(MAIL, "a typo", lead)
    const out = await sent()
    expect(typed(out)).toEqual([])
    expect(of(out, "remove")).toEqual([{ session: "ses_run1" }])
  })
})

test("an ask that a run was to answer goes to the owner when that run is cancelled", async () => {
  await owner("PUT", "/v1/jobs/mail", JOB)
  await owner("PATCH", "/v1/settings", {
    server: { "agent.question_mode": "job:mail" },
  })
  await report(t, HOST, [
    {
      type: "ask.opened",
      kind: "question",
      session: "ses_lead",
      ref: "frm_1",
      questions: [
        { header: "Fold", question: "Which one?", options: [{ label: "v3" }] },
      ],
    },
  ])
  await sent()
  await sent()
  const [run] = await runs("mail")
  expect(run).toMatchObject({ how: "ask", state: "running" })
  const question = async () =>
    (await inbox()).filter((i: any) => i.kind === "question")
  expect(await question()).toMatchObject([{ routed: `agent:${run.id}` }])
  await cancel(run.id)
  expect(await question()).toMatchObject([{ routed: "owner" }])
})

/*
 * The review before 1.6.8: an ask is sent to its run when the run starts,
 * and came back to the owner only when the run had been registered. One
 * that was cancelled, or failed, before that kept it: the Inbox said that
 * nothing waited, and the agent that had asked waited for ever.
 */
describe("an ask whose run never came to work goes to the owner", () => {
  const asked = async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("PATCH", "/v1/settings", {
      server: { "agent.question_mode": "job:mail" },
    })
    await report(t, HOST, [
      {
        type: "ask.opened",
        kind: "question",
        session: "ses_lead",
        ref: "frm_1",
        questions: [
          { header: "Fold", question: "Which?", options: [{ label: "v3" }] },
        ],
      },
    ])
    const [run] = await runs("mail")
    expect(run).toMatchObject({ how: "ask", state: "starting" })
    return run.id as string
  }
  const question = async () =>
    (await inbox()).filter((i: any) => i.kind === "question")

  test("when the run is cancelled", async () => {
    const run = await asked()
    expect(await question()).toMatchObject([{ routed: `agent:${run}` }])
    await cancel(run)
    expect(await question()).toMatchObject([{ routed: "owner" }])
  })

  test("when its session could not start", async () => {
    const run = await asked()
    const [spawn] = (await instructions(t, HOST)).filter(
      (i: any) => i.type === "spawn",
    )
    await report(t, HOST, [
      { type: "ack", id: spawn.id, ok: false, error: "no such model" },
    ])
    t.server.tick()
    expect(await run_(run)).toMatchObject({ state: "failed" })
    expect(await question()).toMatchObject([{ routed: "owner" }])
  })

  test("but not one whose ID another session holds: that agent may answer it", async () => {
    const run = await asked()
    await sessionToken(t, HOST, "ses_stand_in")
    await owner("POST", "/v1/agents", { id: run, session: "ses_stand_in" })
    await cancel(run)
    expect(await question()).toMatchObject([{ routed: `agent:${run}` }])
  })
})

/*
 * The review before 1.6.8, its worst finding: a run whose agent was
 * unregistered while it worked still counts as running, and its session may
 * be another agent's by then. Cancelling the run interrupted that agent's
 * turn and deleted its session. What a run's end deletes is a session that
 * the run still holds, and no other.
 */
describe("a run that does not hold its session any more", () => {
  // the owner takes the run's agent away, and the session becomes another's
  const taken = async (by: "owner" | "itself", id = "team:adopted") => {
    await owner("DELETE", `/v1/agents/${enc(MAIL)}`)
    if (by === "owner") {
      const reg = await owner("POST", "/v1/agents", {
        id,
        session: "ses_run1",
      })
      expect(reg.status).toBe(201)
    } else await registered(t, HOST, "ses_run1", id)
    await sent()
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
  }
  const agents = async () =>
    (await owner("GET", "/v1/agents")).body.agents.map((a: any) => a.id)

  for (const by of ["owner", "itself"] as const)
    test(`is over when it is cancelled, and the agent that has the session now goes on (registered by ${by === "owner" ? "the owner" : "itself"}); the answer says so`, async () => {
      await mail({}, lead)
      await taken(by)
      const res = await cancel(MAIL, "not needed", lead)
      expect(res.status).toBe(200)
      expect(res.body.run).toMatchObject({ state: "cancelled" })
      expect(res.body.session_agent).toBe("team:adopted")
      // (nothing was stopped, so no time of a stop)
      expect(res.body.run.stopped).toBe(null)
      const out = [...(await sent())]
      for (let i = 0; i < 5; i++) {
        t.clock.advance(MIN)
        out.push(...(await sent()))
      }
      await turn("ended")
      out.push(...(await sent()))
      expect([...of(out, "interrupt"), ...of(out, "remove")]).toEqual([])
      expect(await agents()).toContain("team:adopted")
      expect(await inbox()).toEqual([])
    })

  /*
   * The second look: a run that unregistered itself and registered under
   * another ID escaped its cap (a turn's end was looked up by the agent's
   * ID), and could not finish. A model could come to it by accident: the
   * refusal of another ID said "unregister first". A run keeps its ID, as
   * for a rename; the owner may take it away.
   */
  test("only the owner takes a run's session from it: a run that works cannot unregister, nor register another ID", async () => {
    await mail({ run_usd: 1 }, lead)
    const self = await sessionToken(t, HOST, "ses_run1")
    let res = await as(self, "DELETE", "/v1/me")
    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({
      code: "run_running",
      message:
        `${MAIL} is a job's run, which still works: a run keeps its ID ` +
        "until it ends. End it with finish (autocode_me action=finish " +
        "result=...): it is unregistered then",
    })
    res = await as(self, "POST", "/v1/agents", { id: "team:own" })
    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({
      code: "session_has_id",
      message:
        `this session is ${MAIL}, a job's run, which still works: a run ` +
        "keeps its ID until it ends",
    })
    // the owner may take it away, and is told how
    for (const force of [false, true]) {
      res = await owner("POST", "/v1/agents", {
        id: "team:own",
        session: "ses_run1",
        force,
      })
      expect(res.body.error).toEqual({
        code: "session_has_id",
        message:
          `this session is ${MAIL}, a job's run, which still works; ` +
          "unregister it first",
      })
    }
    // its own ID again is no other
    expect((await as(self, "POST", "/v1/agents", { id: MAIL })).status).toBe(
      200,
    )
    // so its cap holds
    await step(1.5)
    await turn("ended")
    expect(await run_(MAIL)).toMatchObject({
      state: "failed",
      reason: "run cap ($1.50 of $1.00)",
    })
    // over, its session is as any other (with a new token: 1.8.3)
    await sent()
    expect((await as(self, "GET", "/v1/me")).status).toBe(401)
    const later = await sessionToken(t, HOST, "ses_run1")
    expect(
      (await as(later, "POST", "/v1/agents", { id: "team:own" })).status,
    ).toBe(201)
    expect((await as(later, "DELETE", "/v1/me")).status).toBe(200)
    // and the ended run's ID is no run at work
    await registered(t, HOST, "ses_run1", MAIL)
    expect((await as(later, "DELETE", "/v1/me")).status).toBe(200)
  })

  // (the third look: idle for longer than agent.expire_after, while it
  // waits for a Subagent in the background, it lost its ID)
  test("a run that works does not expire; once it is over, an agent under its ID does", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.expire_after": "30m" },
    })
    await mail({ timeout: "3h", delete_session: false }, lead)
    await turn("ended")
    // (the two others have a turn now and then, so they stay)
    const later = async (steps: number) => {
      for (let i = 0; i < steps; i++) {
        t.clock.advance(20 * MIN)
        await hello(t, HOST)
        for (const session of ["ses_lead", "ses_other"]) {
          await turn("started", session)
          await turn("ended", session)
        }
        await sent()
        t.server.maintenance()
      }
    }
    await later(4)
    expect(await agents()).toContain(MAIL)
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
    await cancel(MAIL, "stop", lead)
    await sent()
    await registered(t, HOST, "ses_run1", MAIL)
    await later(2)
    expect((await agents()).sort()).toEqual(["team:lead", "team:other"])
  })

  test("what waits to be typed for the agent that has the session now is typed", async () => {
    await mail({}, lead)
    await turn("ended")
    await taken("owner")
    await owner("POST", "/v1/messages", {
      to: "team:adopted",
      subject: "go on",
      text: "The rest of the mail.",
    })
    t.clock.advance(2 * SEC)
    t.server.tick()
    await cancel(MAIL, "not needed", lead)
    expect(of(await sent(), "inject").map((p) => p.session)).toContain(
      "ses_run1",
    )
  })

  test("nobody has the session: the work in it is stopped, and it stays", async () => {
    await mail({}, lead)
    await owner("DELETE", `/v1/agents/${enc(MAIL)}`)
    const res = await cancel(MAIL, "not needed", lead)
    expect(res.body.session_agent).toBeUndefined()
    const out = [...(await sent())]
    await turn("ended")
    out.push(...(await sent()))
    t.clock.advance(5 * MIN)
    out.push(...(await sent()))
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(of(out, "remove")).toEqual([])
  })

  test("at its time limit its work is stopped, as ever, but another agent's session is not deleted, and the alert says whose it is", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.run_keep_failed": "0" },
    })
    await mail({ timeout: "5m" })
    await taken("itself")
    t.clock.advance(5 * MIN)
    const out = [...(await sent())]
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    await turn("ended")
    out.push(...(await sent()))
    expect(of(out, "remove")).toEqual([])
    expect(await agents()).toContain("team:adopted")
    const run = await run_(MAIL)
    expect(run).toMatchObject({
      state: "failed",
      session_kept: false,
      session_until: null,
    })
    const [alert] = await inbox()
    expect(alert.title).toBe(`Run ${MAIL} failed: time limit (5m)`)
    expect(alert.body).toBe(
      "Its session ses_run1 is the agent team:adopted now, and stays.",
    )
  })

  test("at its time limit: another agent's session keeps what waits to be typed there, and has no end after a day", async () => {
    await mail({ timeout: "5m" })
    await turn("ended")
    await taken("owner")
    t.clock.advance(5 * MIN - 2 * SEC)
    await hello(t, HOST)
    await owner("POST", "/v1/messages", {
      to: "team:adopted",
      subject: "go on",
      text: "The rest of the mail.",
    })
    t.server.tick()
    t.clock.advance(2 * SEC)
    const out = await sent()
    expect(await run_(MAIL)).toMatchObject({
      state: "failed",
      session_until: null,
    })
    expect(of(out, "inject").map((p) => p.session)).toContain("ses_run1")
  })

  test("at its time limit: a session that is nobody's is stopped and kept, also with agent.run_keep_failed 0, and the alert says so", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.run_keep_failed": "0" },
    })
    await mail({ timeout: "5m" })
    await owner("DELETE", `/v1/agents/${enc(MAIL)}`)
    await sent()
    t.clock.advance(5 * MIN)
    const out = [...(await sent())]
    await turn("ended")
    out.push(...(await sent()))
    expect(of(out, "interrupt")).toEqual([{ session: "ses_run1" }])
    expect(of(out, "remove")).toEqual([])
    expect(await run_(MAIL)).toMatchObject({ session_kept: true })
    expect((await inbox())[0].body).toStartWith(
      "Its session ses_run1 is kept for you to look at; delete it on the " +
        "Jobs page",
    )
  })

  test("a failed run's kept session that the owner registered: Delete Session is not offered, and is refused", async () => {
    await mail({ timeout: "5m" })
    await turn("ended")
    t.clock.advance(5 * MIN)
    await sent()
    expect(await run_(MAIL)).toMatchObject({
      state: "failed",
      session_kept: true,
    })
    await owner("POST", "/v1/agents", {
      id: "team:adopted",
      session: "ses_run1",
    })
    expect(await run_(MAIL)).toMatchObject({ session_kept: false })
    const path = `/v1/runs/${enc(MAIL)}/session`
    const res = await owner("DELETE", path)
    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({
      code: "no_session",
      message:
        `the session of run ${MAIL} is the agent team:adopted now: it is ` +
        "not the run's to delete",
    })
    expect(of(await sent(), "remove")).toEqual([])
    // no agent's any more: it is the run's kept session again
    await owner("DELETE", "/v1/agents/team%3Aadopted")
    expect(await run_(MAIL)).toMatchObject({ session_kept: true })
    expect((await owner("DELETE", path)).status).toBe(200)
  })

  test("a run that had ended: the owner registers its session during the last turn, and it is not deleted when that turn ends", async () => {
    await mail({}, lead)
    await cancel(MAIL, "not needed", lead)
    await sent()
    const reg = await owner("POST", "/v1/agents", {
      id: "team:adopted",
      session: "ses_run1",
    })
    expect(reg.status).toBe(201)
    await turn("ended")
    const out = await sent()
    expect(of(out, "remove")).toEqual([])
    expect(await agents()).toContain("team:adopted")
  })
})

describe("a run whose session is deleted in OpenCode", () => {
  test("ends at once: cancelled, no failure and no alert; its place is free, and its starter is told", async () => {
    await mail({}, lead)
    await turn("ended")
    await deleted()
    expect(await run_(MAIL)).toMatchObject({
      state: "cancelled",
      reason: GONE,
      ended: new Date(t.clock.now()).toISOString(),
      session_kept: false,
    })
    expect(await history("run.cancelled")).toEqual([
      { id: MAIL, job: "mail", by: null, reason: GONE },
    ])
    t.clock.advance(2 * SEC)
    const out = await sent()
    expect([...of(out, "interrupt"), ...of(out, "remove")]).toEqual([])
    const [told] = of(out, "inject")
    expect(told.session).toBe("ses_lead")
    expect(told.text).toStartWith(`[autocode] run ${MAIL} was cancelled\n\n`)
    expect(told.text).toContain(
      "Its session was deleted in OpenCode. It cost $0.00 so far.",
    )
    expect(await inbox()).toEqual([])
    // three hours later nothing of it is left to fail
    t.clock.advance(180 * MIN)
    await sent()
    expect(await history("run.failed")).toEqual([])
    expect(await inbox()).toEqual([])
    const agents = (await owner("GET", "/v1/agents")).body.agents
    expect(agents.map((a: any) => a.id)).not.toContain(MAIL)
  })

  test("in the middle of its turn, too", async () => {
    await mail({}, lead)
    await deleted()
    expect(await run_(MAIL)).toMatchObject({ state: "cancelled", reason: GONE })
    const out = await sent()
    expect([...of(out, "interrupt"), ...of(out, "remove")]).toEqual([])
  })

  test("one that an upgrade finds ends at the scheduler's next pass", async () => {
    await mail({}, lead)
    // as 1.6.7 left it: the session is known to be deleted, the run works
    t.server.db
      .query("UPDATE sessions SET deleted_at = ?, busy = 0 WHERE id = ?")
      .run(t.clock.now(), "ses_run1")
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
    t.server.tick()
    expect(await run_(MAIL)).toMatchObject({ state: "cancelled", reason: GONE })
    expect(await inbox()).toEqual([])
  })

  // (the review before 1.6.8: it failed, with an alert)
  test("before the run was registered in it", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const [spawn] = (await instructions(t, HOST)).filter(
      (i: any) => i.type === "spawn",
    )
    await report(t, HOST, [
      { type: "session.created", session: "ses_brief", directory: "/work" },
      { type: "ack", id: spawn.id, ok: true, result: { session: "ses_brief" } },
      { type: "session.deleted", session: "ses_brief" },
    ])
    t.server.tick()
    expect(await run_(MAIL)).toMatchObject({ state: "cancelled", reason: GONE })
    expect(await history("run.failed")).toEqual([])
    expect(await inbox()).toEqual([])
    t.clock.advance(2 * SEC)
    expect(typed(await sent())).toEqual([
      `[autocode] run ${MAIL} was cancelled`,
    ])
  })

  test("another session's deletion ends no run", async () => {
    await mail({}, lead)
    await deleted("ses_other")
    await sent()
    expect(await run_(MAIL)).toMatchObject({ state: "running" })
  })

  test("a failed run's kept session: the run has none any more at once, and nothing is asked of the host when its day is over", async () => {
    await mail({ timeout: "5m" }, lead)
    await turn("ended")
    t.clock.advance(5 * MIN)
    await sent()
    expect(await run_(MAIL)).toMatchObject({
      state: "failed",
      session_kept: true,
    })
    await deleted()
    expect(await run_(MAIL)).toMatchObject({
      state: "failed",
      session_kept: false,
      session_until: null,
    })
    t.clock.advance(25 * 60 * MIN)
    await hello(t, HOST)
    expect(of(await sent(), "remove")).toEqual([])
    const res = await owner("DELETE", `/v1/runs/${enc(MAIL)}/session`)
    expect(res.body.error.code).toBe("no_session")
  })
})

test("the API's own description has the route, and History's kind is a run's", async () => {
  const api = (await call(t.url, undefined, "GET", "/openapi.json")).body
  const post = api.paths["/v1/runs/{id}/cancel"].post
  expect(post.summary).toContain("cancel a run")
})
