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
      { session: "ses_run1", agent: null },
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
    t.clock.advance(5 * MIN)
    t.server.tick()
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    expect(await run_("mail:2026-10-28T12:05")).toMatchObject({
      state: "starting",
    })
    const res = await cancel("mail:2026-10-28T12:05", "too late", lead)
    expect(res.body.run).toMatchObject({ state: "cancelled", session: null })
    await hello(t, HOST)
    expect(of(await sent(), "spawn")).toEqual([])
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
