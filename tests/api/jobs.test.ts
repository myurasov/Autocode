/*
 * Spawned agents (spec, Spawned Agents; tier 0f), with the plugin played
 * over its channel: the owner defines a job on a host (its machine and
 * folder); a run starts on its trigger, by the owner, or by an agent; the
 * plugin is told to spawn a session there, reports it, and the server
 * registers it under the run's ID and prompts it. One run at a time: a
 * scheduled one is skipped, an asked-for one refused. It ends with finish
 * (or idle with its last reply), the result goes to the destination (the
 * starter for agents' runs), the session is removed with delete_session; a
 * time limit or run_usd fails it (an alert; the session kept). An ask
 * routed to job:<name> starts a run with the ask in its prompt: a question,
 * a permission (once or reject) or an approval, whose answer goes to the
 * asker; the run may escalate to the owner.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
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
  description: "Summarizes the day's mail",
  model: "fake/main",
  prompt: "Summarize today's mail in five lines.",
  trigger: "fire-only",
  to: "owner",
}

// The instructions sent on a tick, acked; the spawn ones answered with a
// fresh session, as the plugin does.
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
const runs = async (job?: string) =>
  (await owner("GET", `/v1/runs${job ? `?job=${job}` : ""}`)).body.runs

// A run of `job` through to its spawned, prompted session; its token.
async function started(job = "mail") {
  const out = await sent()
  const spawn = out.find((i) => i.type === "spawn")
  expect(spawn).toBeDefined()
  // the server registers the session and prompts it
  const next = await sent()
  const prompt = next.find((i) => i.type === "inject")
  expect(prompt).toBeDefined()
  const run = (await runs(job)).find((r: any) => r.state === "running")
  return { spawn, prompt, run }
}

beforeEach(async () => {
  spawned = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
    },
  })
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("jobs", () => {
  test("the owner sets, lists and deletes a job; agents see each job's name, description, run limit and running count", async () => {
    const set = await owner("PUT", "/v1/jobs/mail", JOB)
    expect(set.status).toBe(201)
    expect(set.body.job).toMatchObject({
      name: "mail",
      host: HOST,
      machine: "m",
      directory: "/work",
      model: "fake/main",
      trigger: "fire-only",
      to: "owner",
      timeout: "1h",
      run_usd: "off",
      delete_session: true,
      next: null,
    })
    expect((await owner("GET", "/v1/jobs")).body.jobs.length).toBe(1)
    // an agent sees its name and description, and since 1.6.2 how many
    // runs it may have at a time and how many work now; nothing else
    const seen = (await as(lead, "GET", "/v1/jobs")).body.jobs
    expect(seen).toEqual([
      {
        name: "mail",
        description: "Summarizes the day's mail",
        max_runs: 1,
        running: 0,
      },
    ])
    expect((await owner("DELETE", "/v1/jobs/mail")).status).toBe(200)
    expect((await owner("GET", "/v1/jobs")).body.jobs).toEqual([])
  })

  test("setting a job again changes it; its runs keep their own prompt", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    const { prompt } = await started()
    expect(prompt.payload.text).toContain("five lines")
    const res = await owner("PUT", "/v1/jobs/mail", {
      ...JOB,
      prompt: "Summarize today's mail in three lines.",
      description: "Three lines",
    })
    expect(res.status).toBe(200)
    const job = (await owner("GET", "/v1/jobs")).body.jobs.find(
      (j: any) => j.name === "mail",
    )
    expect(job).toMatchObject({
      description: "Three lines",
      prompt: "Summarize today's mail in three lines.",
    })
    expect((await runs("mail")).length).toBe(1)
  })

  /*
   * 1.2.0 (the owner, 2026-11-28: "also, display model/effort in runs
   * table"): a run keeps the model and the effort its job had when it
   * started.
   */
  test("a run says the model and effort it started with; a job set again does not change its earlier runs'", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, variant: "high" })
    const first = await owner("POST", "/v1/jobs/mail/run")
    expect(first.body.run).toMatchObject({
      model: "fake/main",
      model_name: null,
      variant: "high",
    })
    await started()
    const { sessionToken } = await import("../helpers/server.ts")
    const token = await sessionToken(t, HOST, "ses_run1")
    expect(
      (await as(token, "POST", "/v1/me/finish", { result: "Done." })).status,
    ).toBe(200)
    // another model, and no effort
    expect(
      (await owner("PUT", "/v1/jobs/mail", { ...JOB, model: "fake/other" }))
        .status,
    ).toBe(200)
    t.clock.advance(2 * MIN)
    expect((await owner("POST", "/v1/jobs/mail/run")).status).toBe(201)
    // newest first: each with its own
    expect(
      (await runs("mail")).map((r: any) => [r.model, r.variant, r.state]),
    ).toEqual([
      ["fake/other", null, "starting"],
      ["fake/main", "high", "succeeded"],
    ])
    // the model's name, once a step of that model said it
    await report(t, HOST, [
      {
        type: "cost",
        session: "ses_lead",
        usd: 0.01,
        model: "fake/other",
        model_name: "Fake Other 2",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({
      model: "fake/other",
      model_name: "Fake Other 2",
    })
  })

  test("a job is checked: name, host, prompt, trigger, destination, limits", async () => {
    const bad: [string, unknown][] = [
      ["bad name", JOB],
      ["mail", { ...JOB, host: "nowhere:1" }],
      ["mail", { ...JOB, prompt: "" }],
      ["mail", { ...JOB, trigger: "sometimes" }],
      ["mail", { ...JOB, trigger: "idle 5m" }],
      ["mail", { ...JOB, to: "a b" }],
      ["mail", { ...JOB, timeout: "0s" }],
      ["mail", { ...JOB, run_usd: -1 }],
      ["mail", { ...JOB, keep: true }],
    ]
    for (const [name, body] of bad) {
      const res = await owner(
        "PUT",
        `/v1/jobs/${encodeURIComponent(name)}`,
        body,
      )
      expect(
        res.status,
        `${name} ${JSON.stringify(body)}`,
      ).toBeGreaterThanOrEqual(400)
    }
  })
})

describe("a job's trigger", () => {
  // 1.1.0: `fire-only once` is a wake's trigger (the wake goes when it is
  // fired); a job is fired many times
  test("fire-only once is refused: it is a wake's trigger", async () => {
    const res = await owner("PUT", "/v1/jobs/once", {
      ...JOB,
      trigger: "fire-only once",
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatchObject({
      code: "bad_trigger",
      message: "a job's trigger is every, at, cron or fire-only",
    })
  })
})

describe("a job's at trigger", () => {
  // The documentation's fact check before 1.0.0: a job took a time that had
  // passed, and then never ran; a wake refuses it.
  test("a time that has passed is refused, as for a wake; one ahead runs once", async () => {
    const past = await owner("PUT", "/v1/jobs/once", {
      ...JOB,
      trigger: "at 2020-01-01T00:00:00Z",
    })
    expect(past.status).toBe(400)
    expect(past.body.error).toMatchObject({
      code: "bad_trigger",
      message: "that time has passed already",
    })
    expect((await owner("GET", "/v1/jobs")).body.jobs).toEqual([])
    const ahead = await owner("PUT", "/v1/jobs/once", {
      ...JOB,
      trigger: `at ${new Date(t.clock.now() + 5 * MIN).toISOString()}`,
    })
    expect(ahead.status).toBe(201)
    expect(ahead.body.job.next).not.toBeNull()
  })
})

describe("runs", () => {
  test("the owner runs a job: spawned on its host, registered under the run's ID, prompted", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    const res = await owner("POST", "/v1/jobs/mail/run", {
      text: "only work mail",
    })
    expect(res.status).toBe(201)
    expect(res.body.run.id).toBe("mail:2026-10-28T12:00")
    const { spawn, prompt, run } = await started()
    expect(spawn.payload).toEqual({
      run: "mail:2026-10-28T12:00",
      title: "mail:2026-10-28T12:00",
      model: "fake/main",
    })
    expect(prompt.payload.session).toBe("ses_run1")
    expect(prompt.payload.text).toBe(
      "Summarize today's mail in five lines.\n\n" +
        "Added by the owner:\n> only work mail\n\n" +
        "— You are the run mail:2026-10-28T12:00 of job mail, started by " +
        "Autocode. End it with autocode_me action=finish result=<your " +
        "result>; the result goes to the owner. Its time limit is 1h: at " +
        "2026-10-28 06:00 PDT it is stopped, whatever it does then, and " +
        "counts as failed. Autocode tells you as the time runs out.",
    )
    expect(run).toMatchObject({
      id: "mail:2026-10-28T12:00",
      job: "mail",
      by: "owner",
      session: "ses_run1",
      state: "running",
    })
    expect(
      (await owner("GET", "/v1/agents/mail:2026-10-28T12:00")).body.agent
        .session,
    ).toBe("ses_run1")
  })

  test("one run at a time: an asked-for run is refused, a scheduled one skipped", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, trigger: "every 10m" })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const again = await owner("POST", "/v1/jobs/mail/run")
    expect(again.status).toBe(409)
    expect(again.body.error.message).toBe(
      "job mail is running: mail:2026-10-28T12:00, started by the owner",
    )
    t.clock.advance(10 * MIN)
    await sent()
    const all = await runs("mail")
    // newest first
    expect(all.map((r: any) => r.state)).toEqual(["skipped", "running"])
    expect(all[0].reason).toBe("mail:2026-10-28T12:00 still works")
  })

  test("a scheduled run starts on its trigger", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, trigger: "every 30m" })
    t.clock.advance(30 * MIN)
    await started()
    expect((await runs("mail"))[0]).toMatchObject({
      id: "mail:2026-10-28T12:30",
      by: "schedule",
    })
  })

  test("finish: the result goes to the destination, the agent goes, the session is removed", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const { sessionToken } = await import("../helpers/server.ts")
    const token = await sessionToken(t, HOST, "ses_run1")
    const fin = await as(token, "POST", "/v1/me/finish", {
      result: "Five lines of mail.",
    })
    expect(fin.status).toBe(200)
    const run = (await runs("mail"))[0]
    expect(run).toMatchObject({
      state: "succeeded",
      result: "Five lines of mail.",
    })
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    // with the run's cost (1.2.2)
    // (a plus: it ended with finish, inside its last step)
    expect(item.title).toBe("Result of run mail:2026-10-28T12:00 ($0.00+)")
    expect(item.body).toBe("Five lines of mail.")
    expect(
      (await owner("GET", "/v1/agents/mail:2026-10-28T12:00")).status,
    ).toBe(404)
    // 1.6.6: finish is called inside a turn, so one runs (also when the
    // server did not hear it start), and the session goes when it ends
    expect((await sent()).filter((i) => i.type === "remove")).toEqual([])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
    ])
    const out = await sent()
    expect(
      out.filter((i) => i.type === "remove").map((i) => i.payload),
    ).toEqual([{ session: "ses_run1" }])
  })

  test("idle with nothing pending: the last reply is the result", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "Done: three mails.",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({
      state: "succeeded",
      result: "Done: three mails.",
    })
    // its turn ended: the cost in the notice is whole, no plus (1.2.2)
    expect((await owner("GET", "/v1/inbox")).body.items[0].title).toBe(
      "Result of run mail:2026-10-28T12:00 ($0.00)",
    )
  })

  test("an agent starts a run: the result goes to it; it lists the jobs", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    const res = await as(lead, "POST", "/v1/jobs/mail/run", { text: "urgent" })
    expect(res.status).toBe(201)
    const { prompt } = await started()
    expect(prompt.payload.text).toContain("Added by agent team:lead:\n> urgent")
    expect(prompt.payload.text).toContain("the result goes to team:lead")
    const { sessionToken } = await import("../helpers/server.ts")
    const token = await sessionToken(t, HOST, "ses_run1")
    await as(token, "POST", "/v1/me/finish", { result: "ok" })
    const mine = (await owner("GET", "/v1/messages?agent=team:lead")).body
      .messages
    expect(mine).toMatchObject([
      {
        from: "autocode",
        subject: "result of run mail:2026-10-28T12:00 ($0.00+)",
      },
    ])
  })

  test("the time limit fails a run: interrupted, an alert, the session kept until the owner deletes it", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "5m" })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    t.clock.advance(5 * MIN)
    const out = await sent()
    expect(out.map((i) => i.type)).toContain("interrupt")
    expect(out.map((i) => i.type)).not.toContain("remove")
    const run = (await runs("mail"))[0]
    expect(run).toMatchObject({ state: "failed", reason: "time limit (5m)" })
    const alert = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === "alert",
    )
    expect(alert.title).toBe(
      "Run mail:2026-10-28T12:00 failed: time limit (5m)",
    )
    const del = await owner("DELETE", `/v1/runs/${run.id}/session`)
    expect(del.status).toBe(200)
    expect(
      (await sent()).filter((i) => i.type === "remove").map((i) => i.payload),
    ).toEqual([{ session: "ses_run1" }])
  })

  test("run_usd fails a run past it", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 0.5 })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      { type: "cost", session: "ses_run1", usd: 0.6, context: 1000 },
    ])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
    ])
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "run cap ($0.60 of $0.50)",
      cost: 0.6,
    })
  })

  /*
   * The documentation pass before 1.0.0: a run's limits were read from its
   * job, so a run whose job was deleted went on with the default hour and
   * no cap. A run keeps the limits it started with.
   */
  test("a run whose job was deleted keeps its time limit and its cap", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "5m", run_usd: 2 })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    expect((await owner("DELETE", "/v1/jobs/mail")).status).toBe(200)
    t.clock.advance(5 * MIN)
    const out = await sent()
    expect(out.map((i) => i.type)).toContain("interrupt")
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "time limit (5m)",
    })

    await owner("PUT", "/v1/jobs/costly", { ...JOB, run_usd: 0.5 })
    await owner("POST", "/v1/jobs/costly/run")
    const { run } = await started("costly")
    const session = (await owner("GET", `/v1/agents/${run.id}`)).body.agent
      .session
    await owner("DELETE", "/v1/jobs/costly")
    await report(t, HOST, [{ type: "turn.started", session }])
    await report(t, HOST, [{ type: "cost", session, usd: 0.6, context: 1000 }])
    await report(t, HOST, [
      { type: "turn.ended", session, outcome: "succeeded" },
    ])
    expect((await runs("costly"))[0]).toMatchObject({
      state: "failed",
      reason: "run cap ($0.60 of $0.50)",
    })
  })

  // A job set again while its run works: the new limits hold for that run.
  test("a job's changed limits hold for its run that works", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "1h" })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "5m" })
    t.clock.advance(5 * MIN)
    await sent()
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "time limit (5m)",
    })
  })

  test("a spawn that fails fails the run", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    t.server.tick()
    for (const i of await instructions(t, HOST))
      await report(t, HOST, [
        { type: "ack", id: i.id, ok: false, error: "no such model" },
      ])
    t.server.tick()
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "the session could not start: no such model",
    })
  })
})

describe("asks answered by a job's run", () => {
  test("job:<name>: a run starts with the ask in its prompt and answers it", async () => {
    await owner("PUT", "/v1/jobs/answerer", { ...JOB, prompt: "Answer it." })
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.question_mode": "job:answerer" } },
    })
    await report(t, HOST, [
      {
        type: "ask.opened",
        kind: "question",
        session: "ses_lead",
        ref: "frm_1",
        questions: [
          {
            header: "Fold",
            question: "Which fold?",
            options: [{ label: "v3" }],
          },
        ],
      },
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === "question",
    )
    // sent to the job's run, which answers like an agent
    expect(item.routed).toBe("agent:answerer:2026-10-28T12:00")
    const { prompt, run } = await started("answerer")
    expect(prompt.payload.text).toContain("Answer it.")
    expect(prompt.payload.text).toContain("Agent team:lead asks")
    expect(prompt.payload.text).toContain(
      `autocode_message action=answer id=${item.id}`,
    )
    const { sessionToken } = await import("../helpers/server.ts")
    const token = await sessionToken(t, HOST, "ses_run1")
    const res = await as(token, "POST", `/v1/asks/${item.id}/answer`, {
      text: "v3",
    })
    expect(res.status).toBe(200)
    expect(run.ask).toBe(item.id)
  })

  /*
   * The owner, 2026-11-09: "make sure our ci covers jobs functionality,
   * including approving/answering/permitting with jobs". Each kind of ask a
   * job's run takes: its prompt says how to answer, its answer goes to the
   * agent that asked (the plugin's answer; an approval's notice), and the run
   * may escalate to the owner.
   */
  const runToken = async (session = "ses_run1") => {
    const { sessionToken } = await import("../helpers/server.ts")
    return sessionToken(t, HOST, session)
  }
  // the instructions of the next tick, by type
  const next = async (type: string) =>
    (await sent()).filter((i) => i.type === type)
  const inbox = async (kind: string) =>
    (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === kind,
    )

  test("job:<name> question: the run's answer reaches the asking session", async () => {
    await owner("PUT", "/v1/jobs/answerer", { ...JOB, prompt: "Answer it." })
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.question_mode": "job:answerer" } },
    })
    await report(t, HOST, [
      {
        type: "ask.opened",
        kind: "question",
        session: "ses_lead",
        ref: "frm_9",
        questions: [
          {
            header: "Fold",
            question: "Which fold?",
            options: [{ label: "v3" }],
          },
        ],
      },
    ])
    const item = await inbox("question")
    await started("answerer")
    const res = await as(
      await runToken(),
      "POST",
      `/v1/asks/${item.id}/answer`,
      {
        text: "v3",
      },
    )
    expect(res.status).toBe(200)
    const [answer] = await next("answer")
    expect(answer.payload).toMatchObject({
      session: "ses_lead",
      kind: "question",
      ref: "frm_9",
      answer: { q0: "v3" },
    })
    const h = (await owner("GET", "/v1/history?kind=ask.answered")).body.history
    expect(h[0].data.by).toBe("answerer:2026-10-28T12:00")
    expect((await owner("GET", "/v1/inbox")).body.items).toEqual([])
  })

  test("job:<name> permission: the run allows once or rejects; always stays the owner's", async () => {
    await owner("PUT", "/v1/jobs/guard", { ...JOB, prompt: "Decide it." })
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.permission_mode": "job:guard" } },
    })
    const permission = (ref: string) => ({
      type: "ask.opened",
      kind: "permission",
      session: "ses_lead",
      ref,
      title: "shell",
      action: "shell",
      resources: ["rm -rf build"],
      save: ["rm *"],
    })
    await report(t, HOST, [permission("per_1")])
    const item = await inbox("permission")
    expect(item.routed).toBe("agent:guard:2026-10-28T12:00")
    const { prompt } = await started("guard")
    expect(prompt.payload.text).toContain("Decide it.")
    expect(prompt.payload.text).toContain(
      "Agent team:lead wants to run shell: rm -rf build.",
    )
    expect(prompt.payload.text).toContain("text=once or text=reject")
    const token = await runToken()
    const always = await as(token, "POST", `/v1/asks/${item.id}/answer`, {
      text: "always",
    })
    expect(always.status).toBe(403)
    expect(always.body.error.message).toContain("only the owner")
    const once = await as(token, "POST", `/v1/asks/${item.id}/answer`, {
      text: "once",
    })
    expect(once.status).toBe(200)
    const [answer] = await next("answer")
    expect(answer.payload).toMatchObject({
      session: "ses_lead",
      kind: "permission",
      ref: "per_1",
      decision: "once",
    })
  })

  test("job:<name> approval: the run approves or rejects; the asker's wait and notice say so", async () => {
    await owner("PUT", "/v1/jobs/approver", { ...JOB, prompt: "Review it." })
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.approval_mode": "job:approver" } },
    })
    const asked = await as(lead, "POST", "/v1/me/approvals", {
      text: "Deploy v2?",
      options: ["now", "tonight"],
    })
    expect(asked.status).toBe(201)
    const id = asked.body.approval.id
    expect(asked.body.approval.routed).toBe("agent:approver:2026-10-28T12:00")
    const waiting = as(lead, "GET", `/v1/me/approvals/${id}?wait=10`)
    const { prompt } = await started("approver")
    expect(prompt.payload.text).toContain("Review it.")
    expect(prompt.payload.text).toContain(
      "Agent team:lead asks for approval: Deploy v2?",
    )
    expect(prompt.payload.text).toContain("Options: now, tonight.")
    expect(prompt.payload.text).toContain(
      `autocode_message action=answer id=${id}`,
    )
    const res = await as(await runToken(), "POST", `/v1/asks/${id}/answer`, {
      text: "approve: tonight",
    })
    expect(res.status).toBe(200)
    expect((await waiting).body.approval).toMatchObject({
      state: "approved",
      by: "approver:2026-10-28T12:00",
    })
    const notice = (await next("inject")).find(
      (i) => i.payload.session === "ses_lead",
    )
    expect(notice.payload.text).toStartWith(
      '[autocode] approval "Deploy v2?" approved',
    )
  })

  /*
   * The third review before 1.1.0-rc4: the asker closed its approval before
   * the run that was started for it had a session. The run's prompt still
   * asked for an answer, and the notice for it was lost.
   */
  test("job:<name> approval closed by its asker before the run starts: the run's prompt says so and asks for no answer", async () => {
    await owner("PUT", "/v1/jobs/approver", { ...JOB, prompt: "Review it." })
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.approval_mode": "job:approver" } },
    })
    const asked = await as(lead, "POST", "/v1/me/approvals", {
      text: "Deploy v2?",
    })
    const id = asked.body.approval.id
    const closed = await as(lead, "POST", "/v1/me/inbox/close", {
      id,
      text: "the owner said go",
    })
    expect(closed.status).toBe(200)
    const { prompt } = await started("approver")
    const text: string = prompt.payload.text
    expect(text).toContain("Review it.")
    expect(text).toContain(
      `The approval ${id} of team:lead that this run was started for was ` +
        "closed by team:lead and needs no answer any more: say so in your " +
        "result.\nIt asked:\n> Deploy v2?\nThe reason given:\n> the owner " +
        "said go",
    )
    expect(text).not.toContain("action=answer")
    // and nothing waits for an ID that was no agent's yet
    const mine = (
      await owner("GET", "/v1/messages?agent=approver:2026-10-28T12:00")
    ).body.messages
    expect(mine.filter((m: any) => m.state === "queued")).toEqual([])
  })

  test("job:<name>: the run escalates; the reason is on the owner's item, and the owner answers", async () => {
    await owner("PUT", "/v1/jobs/answerer", JOB)
    await owner("PATCH", "/v1/settings", {
      agents: { "team:lead": { "agent.approval_mode": "job:answerer" } },
    })
    const asked = await as(lead, "POST", "/v1/me/approvals", {
      text: "Pay it?",
    })
    const id = asked.body.approval.id
    await started("answerer")
    const res = await as(await runToken(), "POST", `/v1/asks/${id}/escalate`, {
      text: "a payment is the owner's call",
    })
    expect(res.status).toBe(200)
    const item = await inbox("approval")
    expect(item.notes).toEqual([
      "answerer:2026-10-28T12:00 cannot answer: a payment is the owner's call",
    ])
    await owner("POST", `/v1/asks/${id}/answer`, { text: "reject" })
    expect(
      (await as(lead, "GET", `/v1/me/approvals/${id}`)).body.approval,
    ).toMatchObject({ state: "rejected", by: "owner" })
  })

  test("agent.question_mode, agent.permission_mode and agent.approval_mode take job:<name>", async () => {
    for (const mode of [
      "agent.question_mode",
      "agent.permission_mode",
      "agent.approval_mode",
    ]) {
      const res = await owner("PATCH", "/v1/settings", {
        agents: { "team:lead": { [mode]: "job:answerer" } },
      })
      expect(res.status, mode).toBe(200)
      const bad = await owner("PATCH", "/v1/settings", {
        agents: { "team:lead": { [mode]: "job:" } },
      })
      expect(bad.status, mode).toBe(400)
    }
  })

  test("an ask while the job's run works goes to the owner alone", async () => {
    await owner("PUT", "/v1/jobs/answerer", JOB)
    await owner("PATCH", "/v1/settings", {
      server: { "agent.question_mode": "job:answerer" },
    })
    await owner("POST", "/v1/jobs/answerer/run")
    await started("answerer")
    await report(t, HOST, [
      {
        type: "ask.opened",
        kind: "question",
        session: "ses_lead",
        ref: "frm_2",
        questions: [{ header: "Q", question: "Q?", options: [] }],
      },
    ])
    const item = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === "question",
    )
    expect(item.routed).toBe("owner")
  })
})

test("a run's first prompt has OpenCode's form of a message ID", async () => {
  await owner("PUT", "/v1/jobs/mail", JOB)
  await owner("POST", "/v1/jobs/mail/run")
  const { prompt } = await started()
  expect(prompt.payload.prompt_id).toMatch(/^msg_[0-9a-f]{24}$/)
})

// The adversarial review of 0f (2026-11-07).
describe("review of 0f", () => {
  const tokenOf = async (session: string) => {
    const { sessionToken } = await import("../helpers/server.ts")
    return sessionToken(t, HOST, session)
  }

  /*
   * OpenCode 2.3 (the minimum: the owner, 2026-11-17) runs Subagents in the
   * background: a run's turn ends while they still work, and their results
   * come to it in later turns. The plugin says how many still work.
   */
  test("a run whose Subagents still work in the background does not end at its reply; it ends once they are done", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "Launched two helpers.",
        background: 2,
      },
    ])
    expect((await runs("mail"))[0].state).toBe("running")
    // the history says why the turn's end was not the run's
    const ended = (await owner("GET", "/v1/history?kind=turn.ended")).body
      .history[0]
    expect(ended.data).toMatchObject({ outcome: "succeeded", background: 2 })
    // a Subagent's result came: a turn of its own, one still works
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "One helper is done.",
        background: 1,
      },
    ])
    expect((await runs("mail"))[0].state).toBe("running")
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "Done: both helpers reported.",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({
      state: "succeeded",
      result: "Done: both helpers reported.",
    })
  })

  /*
   * 1.6.13 (the owner, 2026-12-26: "yes", to "A run then stays open while a
   * command of its own still runs, and goes on when the command ends, as it
   * already does for helper agents"). Through 1.6.12 "I'll wait for the two
   * test rounds to finish." was such a run's result, and its session went,
   * with its commands.
   */
  describe("a run whose commands still run (1.6.13)", () => {
    const turn = (more: Record<string, unknown> = {}) =>
      report(t, HOST, [
        { type: "turn.started", session: "ses_run1" },
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          ...more,
        },
      ])
    const run = async () => (await runs("mail"))[0]
    const begin = async (more: Record<string, unknown> = {}) => {
      await owner("PUT", "/v1/jobs/mail", { ...JOB, ...more })
      await owner("POST", "/v1/jobs/mail/run")
      return (await started()).run.id as string
    }
    const prompts = async () =>
      (await sent())
        .filter((i) => i.type === "inject")
        .map((i) => i.payload.text as string)
    const LOST =
      "OpenCode restarted, and every command that you still had in the " +
      "background ended with it. Look at what they wrote, start again what " +
      "you still need, and continue where you left off. Your last reply is " +
      "your result: if you had already given it, give it again in full."

    test("it does not end at its reply; it goes on when a command ends, and ends with the reply of the turn after which none is left", async () => {
      await begin()
      await turn({ reply: "I wait for both test rounds.", commands: 2 })
      expect(await run()).toMatchObject({ state: "running", result: null })
      expect(
        (await owner("GET", "/v1/history?kind=turn.ended")).body.history[0]
          .data,
      ).toEqual({ outcome: "succeeded", commands: 2 })
      // time passes, nothing is typed into its session meanwhile
      t.clock.advance(20 * MIN)
      expect(await sent()).toEqual([])
      // OpenCode's own turn as the first one ends
      await turn({ reply: "One round is green.", commands: 1 })
      expect(await run()).toMatchObject({ state: "running", result: null })
      await turn({ reply: "Both rounds are green." })
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "Both rounds are green.",
      })
    })

    test("finish ends it at once, whatever still runs", async () => {
      await begin()
      const token = await tokenOf("ses_run1")
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      await as(token, "POST", "/v1/me/finish", { result: "Done." })
      expect(await run()).toMatchObject({ state: "succeeded", result: "Done." })
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          commands: 1,
        },
      ])
      expect(await run()).toMatchObject({ state: "succeeded", result: "Done." })
    })

    test("its time limit holds: it fails and says that it waited for a command; its last reply is kept, and told to the one who started it", async () => {
      await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "30m" })
      const lead = await tokenOf("ses_lead")
      await as(lead, "POST", "/v1/jobs/mail/run", {})
      await started()
      await turn({ reply: "The server is up on port 3000.", commands: 1 })
      t.clock.advance(31 * MIN)
      const out = await sent()
      const reason =
        "time limit (30m); it still waited for a command of its own"
      expect(await run()).toMatchObject({
        state: "failed",
        reason,
        result: "The server is up on port 3000.",
      })
      const more = [...out, ...(await sent())]
        .filter((i) => i.type === "inject" && i.payload.session === "ses_lead")
        .map((i) => i.payload.text)
        .join("\n")
      expect(more).toContain(`It failed: ${reason}.`)
      expect(more).toContain(
        "Its last reply:\n> The server is up on port 3000.",
      )
    })

    test("a time limit in a later turn, at work, is the plain one; what it said last is kept", async () => {
      await begin({ timeout: "30m" })
      await turn({ reply: "I wait.", commands: 1 })
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      t.clock.advance(31 * MIN)
      await sent()
      expect(await run()).toMatchObject({
        state: "failed",
        reason: "time limit (30m)",
        result: "I wait.",
      })
      const alert = (await owner("GET", "/v1/inbox")).body.items.find(
        (i: any) => i.title.includes("time limit (30m)"),
      )
      expect(alert.body).toContain("is kept")
      expect(alert.body).not.toContain("may still run")
    })

    test("a number that is none is no command at work", async () => {
      for (const commands of [0, -1, 1.5, "2", null, 10_000]) {
        await begin()
        await report(t, HOST, [
          { type: "turn.started", session: `ses_run${spawned}` },
          {
            type: "turn.ended",
            session: `ses_run${spawned}`,
            outcome: "succeeded",
            reply: "Done.",
            commands,
          },
        ])
        expect((await run()).state, String(commands)).toBe("succeeded")
        t.clock.advance(MIN)
      }
    })

    test("OpenCode restarted while it waits: it is told so, once, and goes on", async () => {
      const id = await begin()
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(10 * MIN)
      // a new process, up for 20 seconds
      await hello(t, HOST, { active: [], process: { pid: 7, up: 20 } })
      expect(await prompts()).toEqual([])
      t.clock.advance(5000)
      const [prompt, ...more] = await prompts()
      expect(more).toEqual([])
      expect(prompt).toStartWith("[autocode] resume\n\n")
      expect(prompt).toContain(LOST)
      expect(prompt).not.toContain("was cut off")
      const cut = (await owner("GET", "/v1/history?kind=turn.cut")).body.history
      expect(cut.map((h: any) => [h.agent, h.data])).toEqual([
        [id, { commands: 1 }],
      ])
      await turn({ reply: "I started it again.", commands: 1 })
      // the same process says hello again (the server was restarted)
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 7, up: 85 } })
      t.clock.advance(MIN)
      expect(await prompts()).toEqual([])
      await turn({ reply: "Green." })
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "Green.",
      })
    })

    test("another host's OpenCode is new: nothing is said; its own says hello twice before the run is told: cut once, told once", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(MIN)
      const cuts = async () =>
        (await owner("GET", "/v1/history?kind=turn.cut")).body.history.length
      await hello(t, "m:other", { active: [], process: { pid: 8, up: 3 } })
      expect(await cuts()).toBe(0)
      await hello(t, HOST, { active: [], process: { pid: 9, up: 3 } })
      expect(await cuts()).toBe(1)
      t.clock.advance(4000)
      await hello(t, HOST, { active: [], process: { pid: 9, up: 7 } })
      expect(await cuts()).toBe(1)
      // 5 seconds after the first of the two
      t.clock.advance(1000)
      expect((await prompts()).length).toBe(1)
      t.clock.advance(MIN)
      expect(await prompts()).toEqual([])
    })

    test("the prompt that says so did not arrive, or was taken back by a pause: it comes again", async () => {
      const id = encodeURIComponent(await begin())
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 8, up: 3 } })
      t.clock.advance(6000)
      t.server.tick()
      const [first] = await instructions(t, HOST)
      expect(first.payload.text).toContain(LOST)
      await report(t, HOST, [
        { type: "ack", id: first.id, ok: false, error: "not ready" },
      ])
      // a minute later, not at once: it may fail again
      t.server.tick()
      t.clock.advance(50_000)
      expect(await prompts()).toEqual([])
      t.clock.advance(15_000)
      t.server.tick()
      // on its way, not fetched: the owner pauses the run, and lets it go on
      await owner("POST", `/v1/agents/${id}/pause`)
      expect(await prompts()).toEqual([])
      // (a turn of it that ends meanwhile does not end it)
      await turn({ reply: "It still runs, I wait." })
      expect((await run()).state).toBe("running")
      await owner("POST", `/v1/agents/${id}/resume`)
      t.clock.advance(6000)
      const again = await prompts()
      expect(again.length).toBe(1)
      expect(again[0]).toContain(LOST)
      await turn({ reply: "Green." })
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "Green.",
      })
    })

    // The next prompt goes out, and the plugin cannot type it.
    const failing = async () => {
      t.server.tick()
      const [first] = await instructions(t, HOST)
      await ack(t, HOST, first.id, null, false)
      t.server.tick()
      return first.payload.text as string
    }
    test("the prompt of a run's plain cut turn did not arrive: it comes again as what it was", async () => {
      await begin()
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      await hello(t, HOST, { active: [], process: { pid: 8, up: 3 } })
      t.clock.advance(6000)
      expect(await failing()).toContain("Your last turn was cut off")
      t.clock.advance(2 * MIN)
      const [again] = await prompts()
      expect(again).toContain("Your last turn was cut off")
      await turn({ reply: "Done." })
      expect((await run()).state).toBe("succeeded")
    })

    test("the prompt did not arrive, and another turn had started meanwhile: that one knows nothing of the command, so it is told all the same", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 8, up: 3 } })
      t.clock.advance(6000)
      t.server.tick()
      const [first] = await instructions(t, HOST)
      expect(first.payload.text).toContain(LOST)
      t.clock.advance(1000)
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      await ack(t, HOST, first.id, null, false)
      t.server.tick()
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "The tests still run, I wait.",
        },
      ])
      expect((await run()).state).toBe("running")
      t.clock.advance(2 * MIN)
      expect((await prompts()).join("\n")).toContain(LOST)
      await turn({ reply: "Green." })
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "Green.",
      })
    })

    test("the prompt did not arrive, and it had started another command: that one still counts once it was told", async () => {
      await begin({ timeout: "30m" })
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(MIN)
      await hello(t, HOST, {
        active: ["ses_run1"],
        process: { pid: 8, up: 3 },
      })
      t.clock.advance(MIN)
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "Another one runs, I wait.",
          commands: 1,
        },
      ])
      t.server.tick()
      t.clock.advance(1000)
      expect(await failing()).toContain(LOST)
      t.clock.advance(2 * MIN)
      expect((await prompts()).join("\n")).toContain(LOST)
      await interrupted()
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 9, up: 3 } })
      t.clock.advance(6000)
      expect((await prompts()).join("\n")).toContain(LOST)
      // told of both: it waits for none any more
      await interrupted()
      t.clock.advance(31 * MIN)
      await sent()
      expect(await run()).toMatchObject({
        state: "failed",
        reason: "time limit (30m)",
        result: "Another one runs, I wait.",
      })
    })

    test("the plugin was loaded again in the same process, or does not say for how long it runs: nothing is sent", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(10 * MIN)
      for (const process of [
        { pid: 7, up: 11 * 60 },
        { pid: 7 },
        { pid: 7, up: -5 },
        { pid: 7, up: "20" },
        undefined,
      ])
        await hello(t, HOST, { active: [], ...(process ? { process } : {}) })
      t.clock.advance(MIN)
      expect(await prompts()).toEqual([])
      expect((await run()).state).toBe("running")
    })

    test("a restart concerns only what waits for a command: not a run that waits for a Subagent, nor an agent at rest; a turn that was cut is told so as ever", async () => {
      await begin()
      await turn({ reply: "I wait.", background: 1 })
      await report(t, HOST, [
        { type: "turn.started", session: "ses_lead" },
        {
          type: "turn.ended",
          session: "ses_lead",
          outcome: "succeeded",
          commands: 3,
        },
      ])
      t.clock.advance(10 * MIN)
      await hello(t, HOST, { active: [], process: { pid: 7, up: 20 } })
      t.clock.advance(MIN)
      expect(await prompts()).toEqual([])
      // now it works, and its turn is cut
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      await hello(t, HOST, { active: [], process: { pid: 8, up: 2 } })
      t.clock.advance(5000)
      const [prompt] = await prompts()
      expect(prompt).toContain("Your last turn was cut off")
    })

    /*
     * The review of 1.6.13. OpenCode runs no idle hook for a compaction, so
     * its turn says nothing about the commands; nor does a turn that was
     * interrupted or failed. The run still waits for what it waited for.
     */
    const compaction = () =>
      report(t, HOST, [
        { type: "turn.started", session: "ses_run1", by: "compaction" },
        { type: "compaction.ended", session: "ses_run1", ok: true },
        { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
      ])
    const interrupted = () =>
      report(t, HOST, [
        { type: "turn.started", session: "ses_run1" },
        { type: "turn.ended", session: "ses_run1", outcome: "interrupted" },
      ])
    for (const [what, between] of [
      ["a compaction", compaction],
      ["an interrupted turn", interrupted],
      ["a turn without a reply", () => turn({ commands: 1 })],
    ] as const) {
      test(`${what} while it waits changes nothing: OpenCode restarts later, and it is told`, async () => {
        await begin()
        await turn({ reply: "THE REPORT. I wait.", commands: 1 })
        t.clock.advance(MIN)
        await between()
        expect((await run()).state).toBe("running")
        t.clock.advance(10 * MIN)
        await hello(t, HOST, { active: [], process: { pid: 8, up: 20 } })
        t.clock.advance(6000)
        expect((await prompts()).join("\n")).toContain(LOST)
      })

      test(`${what} while it waits, then the time limit: its report is kept`, async () => {
        await begin({ timeout: "30m" })
        await turn({ reply: "THE REPORT. I wait.", commands: 1 })
        await between()
        t.clock.advance(31 * MIN)
        await sent()
        expect(await run()).toMatchObject({
          state: "failed",
          reason: "time limit (30m); it still waited for a command of its own",
          result: "THE REPORT. I wait.",
        })
      })
    }

    test("its commands are done and it waits for a Subagent: a restart says nothing of commands, and its time limit is the plain one", async () => {
      await begin({ timeout: "30m" })
      await turn({ reply: "I wait for both.", commands: 1, background: 1 })
      await turn({ reply: "The tests are green.", background: 1 })
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 8, up: 20 } })
      t.clock.advance(6000)
      expect(await prompts()).toEqual([])
      t.clock.advance(31 * MIN)
      await sent()
      expect(await run()).toMatchObject({
        state: "failed",
        reason: "time limit (30m)",
        result: "The tests are green.",
      })
    })

    test("a command that ends during a compaction: the reply that follows in the same turn ends the run", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 1 })
      await report(t, HOST, [
        { type: "turn.started", session: "ses_run1", by: "compaction" },
        { type: "compaction.ended", session: "ses_run1", ok: true },
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "Green.",
        },
      ])
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "Green.",
      })
    })

    test("one of two commands ends during a compaction: the reply that follows in the same turn counts, and the run waits for the other", async () => {
      await begin({ timeout: "30m" })
      await turn({ reply: "I wait for both.", commands: 2 })
      await report(t, HOST, [
        { type: "turn.started", session: "ses_run1", by: "compaction" },
        { type: "compaction.ended", session: "ses_run1", ok: true },
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "One is green.",
          commands: 1,
        },
      ])
      t.clock.advance(31 * MIN)
      await sent()
      expect(await run()).toMatchObject({
        state: "failed",
        result: "One is green.",
      })
    })

    /*
     * The second look: OpenCode's background service goes on by itself with
     * the turn that a command's end had started, and that a restart cut.
     * Its reply is the report; a prompt after it would have it replaced by
     * "nothing of mine still runs".
     */
    const noticed = (more: unknown[] = []) =>
      report(t, HOST, [
        {
          type: "turn.started",
          session: "ses_run1",
          by: "notice",
          ref: "sh_1",
        },
        ...more,
      ])
    test("its last command had ended, and the turn with what it wrote is cut and goes on by itself: that turn's reply is the result", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(MIN)
      await noticed()
      t.clock.advance(MIN)
      await hello(t, HOST, {
        active: ["ses_run1"],
        process: { pid: 8, up: 3 },
      })
      t.clock.advance(MIN)
      expect(await prompts()).toEqual([])
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "THE REPORT.",
        },
      ])
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "THE REPORT.",
      })
    })

    test("the same with another command at work: that one is lost, and it is told; so is one whose Subagent's result came", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 2 })
      await noticed()
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 8, up: 3 } })
      t.clock.advance(6000)
      expect((await prompts()).join("\n")).toContain(LOST)
      await turn({ reply: "I started it again.", commands: 1 })
      await report(t, HOST, [
        {
          type: "turn.started",
          session: "ses_run1",
          by: "notice",
          ref: "ses_child",
        },
      ])
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 9, up: 3 } })
      t.clock.advance(6000)
      expect((await prompts()).join("\n")).toContain(LOST)
    })

    test("its time limit comes before it was told: what it said last is kept", async () => {
      const id = await begin({ timeout: "30m" })
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(MIN)
      await owner("POST", `/v1/agents/${encodeURIComponent(id)}/pause`)
      await hello(t, HOST, {
        active: ["ses_run1"],
        process: { pid: 8, up: 3 },
      })
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "THE REPORT.",
        },
      ])
      expect((await run()).state).toBe("running")
      t.clock.advance(31 * MIN)
      await sent()
      expect(await run()).toMatchObject({
        state: "failed",
        result: "THE REPORT.",
      })
    })

    test("a message was handed over as OpenCode went down: its turn does not end the run, which is told after it that its command is gone", async () => {
      const id = await begin()
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(10 * MIN)
      await owner("POST", "/v1/messages", {
        to: id,
        subject: "status",
        text: "How is it going?",
      })
      t.server.tick()
      await hello(t, HOST, { active: [], process: { pid: 8, up: 3 } })
      const first = (await prompts()).join("\n")
      expect(first).toContain("How is it going?")
      // it does not know yet that the command is gone
      await turn({ reply: "The tests still run, I wait." })
      expect(await run()).toMatchObject({ state: "running", result: null })
      t.clock.advance(6000)
      const [prompt, ...more] = await prompts()
      expect(more).toEqual([])
      expect(prompt).toContain(LOST)
      const cut = (await owner("GET", "/v1/history?kind=turn.cut")).body.history
      expect(cut.map((h: any) => h.data)).toEqual([{ commands: 1 }])
      const uncut = await owner("GET", "/v1/history?kind=turn.uncut")
      expect(uncut.body.history).toEqual([])
      await turn({ reply: "Green." })
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "Green.",
      })
    })

    test("its session works already in the new OpenCode: it is told all the same, behind that turn; what it started there meanwhile still counts", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 1 })
      t.clock.advance(10 * MIN)
      await hello(t, HOST, {
        active: ["ses_run1"],
        process: { pid: 8, up: 3 },
      })
      t.clock.advance(6000)
      expect(await prompts()).toEqual([])
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "succeeded",
          reply: "Another one runs, I wait.",
          commands: 1,
        },
      ])
      const out = (await sent()).filter((i) => i.type === "inject")
      expect(out.map((i) => i.payload.text).join("\n")).toContain(LOST)
      // (`resume` keeps the plugin from typing it into a session that works)
      expect(out.map((i) => i.payload.resume)).toEqual([undefined])
      // the prompt's turn is cut off: the new command is still waited for
      await interrupted()
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 9, up: 2 } })
      t.clock.advance(6000)
      expect((await prompts()).join("\n")).toContain(LOST)
      // and that was all: the next hello of a new process has nothing to say
      await interrupted()
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 10, up: 2 } })
      t.clock.advance(6000)
      expect(await prompts()).toEqual([])
    })

    test("a turn of it was cut while a command still ran: one prompt says both", async () => {
      await begin()
      await turn({ reply: "I wait.", commands: 1 })
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      t.clock.advance(MIN)
      await hello(t, HOST, { active: [], process: { pid: 8, up: 2 } })
      t.clock.advance(6000)
      const all = await prompts()
      expect(all.length).toBe(1)
      expect(all[0]).toContain(LOST)
      await turn({ reply: "Green." })
      t.clock.advance(MIN)
      expect(await run()).toMatchObject({
        state: "succeeded",
        result: "Green.",
      })
    })

    test("the one who started it, and the owner, are told that the command still runs, unless its session is deleted at once", async () => {
      const lead = await tokenOf("ses_lead")
      const still =
        "The command that it waited for may still run: it ends when the " +
        "run's session is deleted."
      const told = async () => {
        await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "30m" })
        await as(lead, "POST", "/v1/jobs/mail/run", {})
        await started()
        await report(t, HOST, [
          { type: "turn.started", session: `ses_run${spawned}` },
          {
            type: "turn.ended",
            session: `ses_run${spawned}`,
            outcome: "succeeded",
            reply: "The server is up.",
            commands: 1,
          },
        ])
        t.clock.advance(31 * MIN)
        const out = [...(await sent()), ...(await sent())]
        const alert = (await owner("GET", "/v1/inbox")).body.items.find(
          (i: any) => i.title.includes("still waited for a command"),
        )
        await owner("POST", `/v1/inbox/${alert.id}/close`, {})
        const notice = out
          .filter(
            (i) => i.type === "inject" && i.payload.session === "ses_lead",
          )
          .map((i) => i.payload.text)
          .join("\n")
        expect(notice).toContain("Its last reply:")
        t.clock.advance(MIN)
        return [notice.includes(still), alert.body.includes(still)]
      }
      expect(await told()).toEqual([true, true])
      await owner("PATCH", "/v1/settings", {
        server: { "agent.run_keep_failed": "0" },
      })
      expect(await told()).toEqual([false, false])
    })
  })

  /*
   * 1.6.13 (the owner, 2026-12-26: "...:dispatcher:build-large:... job
   * receives its cost as 0.00 for some reason"): a run's steps count for
   * its payer, so the line of its prompts said "Cost today: $0.00 (no daily
   * cap)" to a run that had spent $19.59 of its $25.
   */
  test("the last line of a run's prompts says what the run spent and its cap, not a day's cost that is another's", async () => {
    const line = async (usd: number) => {
      const { id } = (await runs("mail"))[0]
      await report(t, HOST, [
        { type: "turn.started", session: `ses_run${spawned}` },
        {
          type: "cost",
          session: `ses_run${spawned}`,
          usd,
          context: 1000,
          model: "fake/main",
        },
      ])
      await owner("POST", "/v1/messages", { to: id, subject: "s", text: "Hi." })
      const text = (await sent()).find((i) => i.type === "inject").payload.text
      return text.split("\n").at(-1) as string
    }
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 25 })
    await as(lead, "POST", "/v1/jobs/mail/run", {})
    const { prompt } = await started()
    expect(prompt.payload.text).not.toContain("Cost today")
    const said = await line(19.588)
    expect(said).toContain(
      "This run: $19.59 so far of its $25.00 cap; it is stopped at 06:00 PDT.",
    )
    expect(said).not.toContain("Cost today")
    await owner(
      "POST",
      `/v1/runs/${encodeURIComponent((await runs("mail"))[0].id)}/cancel`,
      {},
    )
    await sent()
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    expect(await line(0.4)).toContain(
      "This run: $0.40 so far (no cap); it is stopped at",
    )
    // the one who started the first run reads its own day, with the run
    // (the notice of its end came before)
    await report(t, HOST, [
      { type: "turn.started", session: "ses_lead" },
      { type: "turn.ended", session: "ses_lead", outcome: "succeeded" },
    ])
    await owner("POST", "/v1/messages", {
      to: "team:lead",
      subject: "s",
      text: "Hi.",
    })
    t.clock.advance(MIN)
    const mine = (await sent()).find(
      (i) => i.type === "inject" && i.payload.session === "ses_lead",
    ).payload.text
    expect(mine).toContain("Cost today: $19.59 (no daily cap).")
  })

  test("a run with its own wake still waiting does not end at its reply", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const token = await tokenOf("ses_run1")
    await as(token, "PUT", "/v1/me/wakes/later", {
      text: "Look again.",
      trigger: "in 10m",
    })
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "Waiting for the next look.",
      },
    ])
    expect((await runs("mail"))[0].state).toBe("running")
  })

  test("the hello names the host's run sessions (the plugin forgot them after a restart)", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const reply = (await hello(t, HOST)).body
    expect(reply.runs).toEqual(["ses_run1"])
  })

  /*
   * 1.4.2: OpenCode 2.4.5 follows a turn that failed on a rate limit with
   * an empty turn of its own that ends "succeeded" at once. The plugin
   * sends the session's last text with it: a text from before the failure.
   */
  test("an empty turn after a run's failed one does not end the run with a text from before the failure", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "failed",
        error: "provider.rate-limit",
      },
    ])
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "I will read the mail now.",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({ state: "running" })
    expect(
      (await owner("GET", "/v1/agents/mail:2026-10-28T12:00")).body.agent,
    ).toMatchObject({ status: "error" })
    // its retry comes, the model answers: the run ends with that reply
    // (a rate limit's pause is spread: up to half an interval more, 1.10.0)
    t.clock.advance(2 * MIN)
    const retry = (await sent()).find((i) => i.type === "inject")
    expect(retry.payload.text).toStartWith("[autocode] retry 1")
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "succeeded",
        reply: "Done: three mails.",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({
      state: "succeeded",
      result: "Done: three mails.",
    })
  })

  test("a run whose turns fail and are not retried fails", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "failed",
        error: "provider.invalid-request",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "its turn failed (provider.invalid-request); not retried",
    })
  })

  // 1.5.1: a refused request (HTTP 401 or 403) is retried, so a run
  // does not end with it
  test("a run whose turn the provider refused goes on: it is retried", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "failed",
        error: "provider.auth",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({ state: "running" })
  })

  // 1.5.4: so is a failure OpenCode cannot name; through 1.5.3 it ended
  // the run at once. The run's time limit still ends it.
  test("a run whose turn failed for a reason OpenCode could not name goes on: it is retried", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "failed",
        error: "provider.unknown",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({ state: "running" })
  })

  /*
   * 1.6.12 (the owner, 2026-12-25: "yes", to "Count a used-up budget as a
   * reason to fall back"): with a budget used up, EVERY run of a job on
   * that model fails at its very first request. Its model was not known
   * to the server then (measured with OpenCode 2.4.5: only from its first
   * step that worked), so it was never moved, however often it failed.
   */
  test("a run has its job's model and effort from its start; its very first request refused while the model is down, it goes on with the substitute at once", async () => {
    await hello(t, HOST, { plugin: { version: "1.6.0-build1" } })
    await owner("POST", "/v1/fallbacks", {
      model: "fake/main",
      substitute: "fake/other",
      shift: -1,
    })
    await owner("POST", "/v1/fallbacks", { model: "fake/main", down: true })
    await owner("PUT", "/v1/jobs/mail", { ...JOB, variant: "high" })
    await owner("POST", "/v1/jobs/mail/run")
    const { run } = await started()
    const agent = async () =>
      (await owner("GET", `/v1/agents/${encodeURIComponent(run.id)}`)).body
        .agent
    expect(await agent()).toMatchObject({ model: "fake/main", effort: "high" })
    // no turn of it says its model
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "failed",
        error: "provider.invalid-request",
        error_message:
          "Budget has been exceeded! Current cost: 10044.24, Max budget: " +
          "10000.0",
      },
    ])
    expect((await runs("mail"))[0]).toMatchObject({ state: "running" })
    t.server.tick()
    const [ask, ...more] = await instructions(t, HOST)
    expect(more).toEqual([])
    expect(ask).toMatchObject({
      type: "model",
      payload: { session: "ses_run1", model: "fake/other", effort: "medium" },
    })
    await ack(t, HOST, ask.id, {
      changed: true,
      model: "fake/other",
      effort: "medium",
    })
    const retry = (await sent()).find((i) => i.type === "inject")
    expect(retry.payload.text).toContain("Autocode changed your model from")
    expect(await agent()).toMatchObject({
      model: "fake/other",
      home_model: "fake/main",
      home_effort: "high",
    })
  })

  /*
   * The review before 1.6.12: such a run held its job's place until its
   * time limit, up to seven days, and then said the time limit alone.
   */
  test("a run whose budget is used up and that no substitute can take over ends at once, as before, and says why", async () => {
    await hello(t, HOST, { plugin: { version: "1.6.0-build1" } })
    const spent = () =>
      report(t, HOST, [
        { type: "turn.started", session: `ses_run${spawned}` },
        {
          type: "turn.ended",
          session: `ses_run${spawned}`,
          outcome: "failed",
          error: "provider.invalid-request",
          error_message:
            "Budget has been exceeded! Current cost: 10044.24, Max " +
            "budget: 10000.0",
        },
      ])
    const reason = "a budget of its provider is used up (provider.quota)"
    await owner("PUT", "/v1/jobs/mail", JOB)
    // its model has no row
    await owner("POST", "/v1/jobs/mail/run")
    const { run } = await started()
    await spent()
    expect((await runs("mail"))[0]).toMatchObject({ state: "failed", reason })
    const open = (await owner("GET", "/v1/inbox")).body.items.map(
      (i: any) => i.title,
    )
    expect(open).toEqual([`Run ${run.id} failed: ${reason}`])
    // it has one, and the fallback is off for the job's runs
    await owner("POST", "/v1/fallbacks", {
      model: "fake/main",
      substitute: "fake/other",
    })
    await owner("PATCH", "/v1/settings", {
      rules: [{ match: "mail:*", settings: { "agent.fallback": "off" } }],
    })
    t.clock.advance(MIN)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await spent()
    expect((await runs("mail"))[0]).toMatchObject({ state: "failed", reason })
  })

  test("a run with a used-up budget that may still be moved goes on; its machine refuses the move: it ends at its next such failure", async () => {
    await hello(t, HOST, { plugin: { version: "1.6.0-build1" } })
    await owner("POST", "/v1/fallbacks", {
      model: "fake/main",
      substitute: "fake/other",
    })
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 2 },
    })
    const spent = () =>
      report(t, HOST, [
        { type: "turn.started", session: "ses_run1" },
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "failed",
          error: "provider.invalid-request",
          error_message: "Budget has been exceeded!",
        },
      ])
    const state = async () => (await runs("mail"))[0].state
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await spent()
    expect(await state()).toBe("running")
    t.clock.advance(MIN)
    expect((await sent()).map((i) => i.type)).toEqual(["inject"])
    await spent()
    expect(await state()).toBe("running")
    t.server.tick()
    const [ask] = await instructions(t, HOST)
    expect(ask).toMatchObject({ type: "model" })
    await ack(t, HOST, ask.id, { changed: false, why: "no such model" })
    await sent()
    t.clock.advance(2 * MIN)
    expect((await sent()).map((i) => i.type)).toEqual(["inject"])
    await spent()
    expect(await state()).toBe("failed")
  })

  test("a run on a substitute whose budget is used up, its own model being up again, goes home and on; it is not ended", async () => {
    await hello(t, HOST, { plugin: { version: "1.6.0-build1" } })
    await owner("POST", "/v1/fallbacks", {
      model: "fake/main",
      substitute: "fake/other",
    })
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    const fail = (error: string, text?: string) =>
      report(t, HOST, [
        { type: "turn.started", session: "ses_run1" },
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "failed",
          error,
          ...(text ? { error_message: text } : {}),
        },
      ])
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await fail("provider.internal")
    t.server.tick()
    const [ask] = await instructions(t, HOST)
    await ack(t, HOST, ask.id, { changed: true, model: "fake/other" })
    await sent()
    await owner("POST", "/v1/fallbacks", { model: "fake/main", down: false })
    await fail("provider.invalid-request", "Budget has been exceeded!")
    expect((await runs("mail"))[0].state).toBe("running")
    t.server.tick()
    const [back] = await instructions(t, HOST)
    expect(back).toMatchObject({
      type: "model",
      payload: { model: "fake/main" },
    })
  })

  test("a run that ends at its time limit in the error state says what its last turn failed with", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "5m" })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1" },
      {
        type: "turn.ended",
        session: "ses_run1",
        outcome: "failed",
        error: "provider.internal",
      },
    ])
    t.clock.advance(6 * MIN)
    await sent()
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "time limit (5m); its last turn failed (provider.internal)",
    })
  })

  test("a run's first step says another model than its job's: that one counts", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    const { run } = await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      {
        type: "cost",
        session: "ses_run1",
        usd: 0.01,
        context: 1000,
        limit: 200_000,
        model: "fake/next",
        step: "st_next",
      },
    ])
    expect(
      (await owner("GET", `/v1/agents/${encodeURIComponent(run.id)}`)).body
        .agent,
    ).toMatchObject({ model: "fake/next" })
  })

  // Phase 2 (the owner, 2026-11-09): a run takes the same steps before it
  // fails: a retry, a compaction and a retry; then it fails.
  test("a run whose replies are blocked: a retry, a compaction, a retry; then it fails", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const block = async () => {
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "failed",
          error: "provider.content-filter",
        },
      ])
    }
    await block()
    expect((await runs("mail"))[0].state).toBe("running")
    t.clock.advance(MIN)
    const retry = (await sent()).find((i) => i.type === "inject")
    expect(retry.payload.text).toStartWith("[autocode] retry 1 (blocked reply)")
    await block()
    expect((await runs("mail"))[0].state).toBe("running")
    t.clock.advance(MIN)
    expect((await sent()).map((i) => i.type)).toContain("compact")
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
    ])
    const again = (await sent()).find((i) => i.type === "inject")
    expect(again.payload.text).toStartWith(
      "[autocode] retry 2 (blocked reply, compacted)",
    )
    await block()
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "its replies were blocked 3 times",
    })
  })

  // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6"): a run whose
  // context is too long for its model is compacted and retried once;
  // then it fails. Through 1.5.4 it failed at the first such turn.
  test("a run whose context is too long: a compaction at once, a retry; then it fails", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const tooLong = async () => {
      await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run1",
          outcome: "failed",
          error: "provider.invalid-request",
          error_message: "prompt is too long: 205000 tokens > 200000",
        },
      ])
    }
    await tooLong()
    expect((await runs("mail"))[0].state).toBe("running")
    // no interval to wait for: a retry would be refused the same way
    expect((await sent()).map((i) => i.type)).toContain("compact")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_run1", by: "compaction" },
    ])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
    ])
    const retry = (await sent()).find((i) => i.type === "inject")
    expect(retry.payload.text).toStartWith(
      "[autocode] retry 1 (context too long, compacted)",
    )
    expect((await runs("mail"))[0].state).toBe("running")
    await tooLong()
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "its context is still too long after a compaction",
    })
  })

  test("a run's cost counts all its days (a run across midnight)", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, run_usd: 1 })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [
      { type: "cost", session: "ses_run1", usd: 0.7, context: 1000 },
    ])
    t.clock.advance(12 * 3_600_000)
    await report(t, HOST, [
      { type: "cost", session: "ses_run1", usd: 0.6, context: 1000 },
    ])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
    ])
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason: "run cap ($1.30 of $1.00)",
      cost: 1.3,
    })
  })

  /*
   * 1.4.0 (the owner, 2026-12-05: "i want jobs to have cost today col"):
   * a job says what its runs spent today, all of them, by the server's
   * day. Before, the Jobs page had a run's own cost alone, over all its
   * days.
   */
  test("a job says what its runs cost today: every run's part of today, and not yesterday's", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "2d" })
    await owner("PUT", "/v1/jobs/other", JOB)
    const today = async (name = "mail") =>
      (await owner("GET", "/v1/jobs")).body.jobs.find(
        (j: any) => j.name === name,
      ).cost_today
    expect(await today()).toBe(0)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [
      { type: "cost", session: "ses_run1", usd: 0.7, context: 1000 },
    ])
    expect(await today()).toBe(0.7)
    const { sessionToken } = await import("../helpers/server.ts")
    const token = await sessionToken(t, HOST, "ses_run1")
    expect(
      (await as(token, "POST", "/v1/me/finish", { result: "Done." })).status,
    ).toBe(200)
    // a second run the same day adds to it; another job's does not
    t.clock.advance(MIN)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [
      { type: "cost", session: "ses_run2", usd: 0.25, context: 1000 },
    ])
    expect(await today()).toBe(0.95)
    expect(await today("other")).toBe(0)
    // past the server's midnight (it is 05:01 there) the run goes on: only
    // what it spends then is today's
    t.clock.advance(20 * 3_600_000)
    expect(await today()).toBe(0)
    await report(t, HOST, [
      { type: "cost", session: "ses_run2", usd: 0.6, context: 1000 },
    ])
    expect(await today()).toBe(0.6)
  })

  test("deleting a running run's session is refused", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    const { run } = await started()
    const res = await owner("DELETE", `/v1/runs/${run.id}/session`)
    expect(res.status).toBe(409)
  })

  test("a run never takes an ID another agent holds", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await registered(t, HOST, "ses_squat", "mail:2026-10-28T12:00")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await owner("POST", "/v1/jobs/mail/run")
    await sent()
    await sent()
    expect((await runs("mail"))[0]).toMatchObject({
      state: "failed",
      reason:
        "could not register: mail:2026-10-28T12:00 belongs to another " +
        "session that is still there (ses_squat); the owner can force the move",
    })
    expect(
      (await owner("GET", "/v1/agents/mail:2026-10-28T12:00")).body.agent
        .session,
    ).toBe("ses_squat")
  })

  test("a destination list with owner reaches the owner and the agents", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, to: "owner,team:lead" })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const token = await tokenOf("ses_run1")
    await as(token, "POST", "/v1/me/finish", { result: "done" })
    const item = (await owner("GET", "/v1/inbox")).body.items[0]
    expect(item.title).toBe("Result of run mail:2026-10-28T12:00 ($0.00+)")
    const mine = (await owner("GET", "/v1/messages?agent=team:lead")).body
      .messages
    expect(mine[0].subject).toBe("result of run mail:2026-10-28T12:00 ($0.00+)")
  })

  test("a long result is kept whole in the run; the message is cut", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, to: "team:lead" })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const token = await tokenOf("ses_run1")
    const long = "x".repeat(40_000)
    await as(token, "POST", "/v1/me/finish", { result: long })
    expect((await runs("mail"))[0].result.length).toBe(40_000)
    const mine = (await owner("GET", "/v1/messages?agent=team:lead")).body
      .messages
    const text = (await owner("GET", `/v1/messages/${mine[0].id}`)).body.message
      .text
    expect(text.length).toBeLessThan(33_000)
    expect(text).toContain("(cut; the whole result is in the run: autocode")
  })

  test("delete_session: the session is removed once the run's last turn ends", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    await report(t, HOST, [{ type: "turn.started", session: "ses_run1" }])
    const token = await tokenOf("ses_run1")
    await as(token, "POST", "/v1/me/finish", { result: "done" })
    // the finish call's turn still runs: nothing removed yet
    expect((await sent()).filter((i) => i.type === "remove")).toEqual([])
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_run1", outcome: "succeeded" },
    ])
    expect(
      (await sent()).filter((i) => i.type === "remove").map((i) => i.payload),
    ).toEqual([{ session: "ses_run1" }])
  })

  test("a scheduled run refused in the same minute is recorded as skipped", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, trigger: "every 1m" })
    t.clock.advance(MIN)
    // the owner's run at the minute the schedule is due; its spawn fails
    await owner("POST", "/v1/jobs/mail/run")
    for (const i of await instructions(t, HOST))
      await report(t, HOST, [{ type: "ack", id: i.id, ok: false, error: "x" }])
    await sent()
    const all = await runs("mail")
    expect(all.map((r: any) => r.state)).toEqual(["skipped", "failed"])
    expect(all[0].reason).toBe("mail:2026-10-28T12:01 was started this minute")
  })

  test("an agent named like a starter (schedule, ask) is still refused while a run works", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    const sched = await registered(t, HOST, "ses_s", "schedule")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    const res = await as(sched, "POST", "/v1/jobs/mail/run")
    expect(res.status).toBe(409)
  })

  test("every keeps its anchor: no drift from late ticks", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, trigger: "every 30m" })
    t.clock.advance(31 * MIN)
    t.server.tick()
    const job = (await owner("GET", "/v1/jobs")).body.jobs[0]
    expect(job.next).toBe("2026-10-28T13:00:00.000Z")
  })

  test("the failure alert names a way to delete the session", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, timeout: "5m" })
    await owner("POST", "/v1/jobs/mail/run")
    await started()
    t.clock.advance(5 * MIN)
    await sent()
    const alert = (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === "alert",
    )
    expect(alert.body).toContain(
      "autocode job delete-session mail:2026-10-28T12:00",
    )
  })

  /*
   * 1.2.1: a run is spawned with its job as it is THEN. One whose host was
   * offline at its start, and whose job was set again before the spawn,
   * says what it was spawned with.
   */
  test("a run that is spawned late says the model and effort it was spawned with", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, variant: "high" })
    t.server.db.query("UPDATE hosts SET online = 0 WHERE id = ?").run(HOST)
    await owner("POST", "/v1/jobs/mail/run")
    expect((await runs("mail"))[0]).toMatchObject({
      state: "starting",
      model: "fake/main",
      variant: "high",
    })
    // set again while the run waits for its host: another model, no effort
    expect(
      (await owner("PUT", "/v1/jobs/mail", { ...JOB, model: "fake/other" }))
        .status,
    ).toBe(200)
    await hello(t, HOST)
    const out = await sent()
    expect(out.find((i) => i.type === "spawn")?.payload).toMatchObject({
      model: "fake/other",
    })
    expect((await runs("mail"))[0]).toMatchObject({
      model: "fake/other",
      variant: null,
    })
  })

  test("a job's host offline: the run waits for it (up to the time limit) and the loader is asked", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    t.server.db.query("UPDATE hosts SET online = 0 WHERE id = ?").run(HOST)
    await owner("POST", "/v1/jobs/mail/run")
    t.clock.advance(3 * MIN)
    t.server.tick()
    expect((await runs("mail"))[0].state).toBe("starting")
    await hello(t, HOST)
    await started()
  })
})

/*
 * 1.6.0 (the owner, 2026-12-19, of a second job that was to be defined
 * only so that two runs could work at once: "cant we just allow multiple
 * runs of the same job in parallel?", and "tell autocode to implement
 * it"). A job's `max_runs` is the most runs of it that work at the same
 * time: 1 by default, as it was for every job through 1.5.4.
 */
describe("several runs of one job at a time (1.6.0)", () => {
  const token = async (session: string) => {
    const { sessionToken } = await import("../helpers/server.ts")
    return sessionToken(t, HOST, session)
  }
  const job = async () =>
    (await owner("GET", "/v1/jobs")).body.jobs.find(
      (j: any) => j.name === "mail",
    )

  test("max_runs is a job's field: 1 by default, a whole number from 1 to 50; the job says it, and how many of its runs work", async () => {
    const set = await owner("PUT", "/v1/jobs/mail", JOB)
    expect(set.body.job).toMatchObject({ max_runs: 1, running: 0 })
    const more = await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 3 })
    expect(more.status).toBe(200)
    expect(more.body.job).toMatchObject({ max_runs: 3, running: 0 })
    expect(
      (await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 50 })).status,
    ).toBe(200)
    for (const bad of [0, 51, 1.5, -1, "2", true, null]) {
      const res = await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: bad })
      expect(res.status, String(bad)).toBe(400)
      expect(res.body.error, String(bad)).toMatchObject({
        code: "bad_request",
        message: "max_runs is a whole number from 1 to 50",
      })
    }
    expect(await job()).toMatchObject({ max_runs: 50 })
    // set again without it: one at a time
    await owner("PUT", "/v1/jobs/mail", JOB)
    expect(await job()).toMatchObject({ max_runs: 1 })
  })

  /*
   * 1.6.2 (the owner, 2026-12-19: "yes", to "Shall I build the Kaggle
   * manager's ask: an agent's own job list with its run limit and running
   * count?"): an agent that raises a job's max_runs when work waits could
   * not read the numbers back, and kept them by hand.
   */
  test("1.6.2: an agent's job list says how many runs each job may have at a time and how many work now", async () => {
    const seen = async () => (await as(lead, "GET", "/v1/jobs")).body.jobs
    await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 3 })
    await owner("PUT", "/v1/jobs/other", { ...JOB, description: "" })
    expect(await seen()).toEqual([
      {
        name: "mail",
        description: "Summarizes the day's mail",
        max_runs: 3,
        running: 0,
      },
      { name: "other", description: "", max_runs: 1, running: 0 },
    ])
    expect((await owner("POST", "/v1/jobs/mail/run")).status).toBe(201)
    expect((await as(lead, "POST", "/v1/jobs/mail/run")).status).toBe(201)
    expect((await seen()).map((j: any) => [j.name, j.running])).toEqual([
      ["mail", 2],
      ["other", 0],
    ])
    // set again without the field: one at a time again, and the agent
    // sees it (while two still work)
    await owner("PUT", "/v1/jobs/mail", JOB)
    expect((await seen())[0]).toMatchObject({ max_runs: 1, running: 2 })
    // a run reads the list too (it is an agent), and counts itself; one
    // that ends is no longer counted (the review before 1.6.2)
    await sent()
    await sent()
    const one = await token("ses_run1")
    expect((await as(one, "GET", "/v1/jobs")).body.jobs[0]).toEqual({
      name: "mail",
      description: "Summarizes the day's mail",
      max_runs: 1,
      running: 2,
    })
    expect(
      (await as(one, "POST", "/v1/me/finish", { result: "ok" })).status,
    ).toBe(200)
    expect((await seen())[0]).toMatchObject({ max_runs: 1, running: 1 })
  })

  test("up to max_runs runs work at once, each with its own ID, session and prompt; past that an asked-for run is refused and a scheduled one skipped", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      ...JOB,
      trigger: "every 10m",
      max_runs: 2,
    })
    const first = await owner("POST", "/v1/jobs/mail/run")
    expect(first.status).toBe(201)
    expect(first.body.run.id).toBe("mail:2026-10-28T12:00")
    // a second one in the same minute: `.2` at its end
    const second = await as(lead, "POST", "/v1/jobs/mail/run", {
      text: "the second",
    })
    expect(second.status).toBe(201)
    expect(second.body.run.id).toBe("mail:2026-10-28T12:00.2")
    const spawns = (await sent()).filter((i) => i.type === "spawn")
    expect(spawns.map((i) => i.payload.run)).toEqual([
      "mail:2026-10-28T12:00",
      "mail:2026-10-28T12:00.2",
    ])
    // each is registered under its ID, and told who it is
    const prompts = (await sent()).filter((i) => i.type === "inject")
    expect(
      prompts.map((i) => [
        i.payload.session,
        /You are the run (\S+) of job mail/.exec(i.payload.text)?.[1],
      ]),
    ).toEqual([
      ["ses_run1", "mail:2026-10-28T12:00"],
      ["ses_run2", "mail:2026-10-28T12:00.2"],
    ])
    expect(prompts[0].payload.text).not.toContain("the second")
    expect(prompts[1].payload.text).toContain(
      "Added by agent team:lead:\n> the second",
    )
    for (const id of ["mail:2026-10-28T12:00", "mail:2026-10-28T12:00.2"])
      expect((await owner("GET", `/v1/agents/${id}`)).status, id).toBe(200)
    expect(await job()).toMatchObject({ max_runs: 2, running: 2 })
    // newest first
    expect((await runs("mail")).map((r: any) => [r.id, r.state])).toEqual([
      ["mail:2026-10-28T12:00.2", "running"],
      ["mail:2026-10-28T12:00", "running"],
    ])
    // a third: refused, with the runs that work and the limit
    const third = await owner("POST", "/v1/jobs/mail/run")
    expect(third.status).toBe(409)
    expect(third.body.error).toMatchObject({
      code: "job_busy",
      message:
        "job mail has 2 runs at work, its most (max_runs 2): " +
        "mail:2026-10-28T12:00, started by the owner; " +
        "mail:2026-10-28T12:00.2, started by agent team:lead",
    })
    // the schedule's: skipped
    t.clock.advance(10 * MIN)
    await sent()
    const skipped = (await runs("mail"))[0]
    expect(skipped).toMatchObject({
      state: "skipped",
      reason:
        "2 runs still work: mail:2026-10-28T12:00, mail:2026-10-28T12:00.2",
    })
  })

  test("each run ends by itself: its result goes to its own starter, the others work on, and its place is free", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 2 })
    await as(lead, "POST", "/v1/jobs/mail/run", { text: "one" })
    await as(lead, "POST", "/v1/jobs/mail/run", { text: "two" })
    await sent()
    await sent()
    // the second ends first
    const fin = await as(await token("ses_run2"), "POST", "/v1/me/finish", {
      result: "Two is done.",
    })
    expect(fin.status).toBe(200)
    expect((await runs("mail")).map((r: any) => [r.id, r.state])).toEqual([
      ["mail:2026-10-28T12:00.2", "succeeded"],
      ["mail:2026-10-28T12:00", "running"],
    ])
    expect(await job()).toMatchObject({ running: 1 })
    expect(
      (await owner("GET", "/v1/agents/mail:2026-10-28T12:00.2")).status,
    ).toBe(404)
    expect(
      (await owner("GET", "/v1/agents/mail:2026-10-28T12:00")).status,
    ).toBe(200)
    // a place is free: a run in the same minute takes the next ID
    const next = await as(lead, "POST", "/v1/jobs/mail/run", { text: "three" })
    expect(next.status).toBe(201)
    expect(next.body.run.id).toBe("mail:2026-10-28T12:00.3")
    await as(await token("ses_run1"), "POST", "/v1/me/finish", {
      result: "One is done.",
    })
    // the starter has each run's result (newest first)
    const mine = (await owner("GET", "/v1/messages?agent=team:lead")).body
      .messages
    expect(mine.map((m: any) => m.subject.replace(/ \(.*$/, ""))).toEqual([
      "result of run mail:2026-10-28T12:00",
      "result of run mail:2026-10-28T12:00.2",
    ])
    expect(
      (await runs("mail")).map((r: any) => [r.id, r.state, r.result ?? null]),
    ).toEqual([
      ["mail:2026-10-28T12:00.3", "starting", null],
      ["mail:2026-10-28T12:00.2", "succeeded", "Two is done."],
      ["mail:2026-10-28T12:00", "succeeded", "One is done."],
    ])
  })

  /*
   * The review before 1.6.0: a job with ONE run at a time starts one run
   * a minute at most, as through 1.5.4 (a second run in the minute of one
   * that ended is refused, a scheduled one skipped). That was a brake: an
   * ask routed to a job whose session cannot start gave one failed run
   * and one alert a minute, not one for each ask. Only a job that says
   * more than one run at a time has runs with `.2`, `.3`.
   */
  test("the review: a job with one run at a time still starts one run a minute at most; with more than one, a run in the minute of one that ended starts", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    // the run ends at once: its spawn fails
    const fail = async () => {
      t.server.tick()
      for (const i of await instructions(t, HOST))
        await report(t, HOST, [
          { type: "ack", id: i.id, ok: false, error: "x" },
        ])
      t.server.tick()
    }
    await fail()
    expect((await runs("mail"))[0].state).toBe("failed")
    const again = await owner("POST", "/v1/jobs/mail/run")
    expect(again.status).toBe(409)
    expect(again.body.error).toMatchObject({
      code: "job_busy",
      message:
        "a run mail:2026-10-28T12:00 was started this minute; try again " +
        "in a minute",
    })
    expect((await runs("mail")).length).toBe(1)
    // a minute later it starts
    t.clock.advance(MIN)
    expect((await owner("POST", "/v1/jobs/mail/run")).status).toBe(201)
    await fail()
    // with two at a time: the next one of this minute starts, as .2
    await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 2 })
    const more = await owner("POST", "/v1/jobs/mail/run")
    expect(more.status).toBe(201)
    expect(more.body.run.id).toBe("mail:2026-10-28T12:01.2")
  })

  test("the review: a job deleted while two of its runs work: both go on, and each ends with its result", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 2 })
    await as(lead, "POST", "/v1/jobs/mail/run")
    await as(lead, "POST", "/v1/jobs/mail/run")
    await sent()
    await sent()
    expect((await owner("DELETE", "/v1/jobs/mail")).status).toBe(200)
    await sent()
    expect((await runs("mail")).map((r: any) => r.state)).toEqual([
      "running",
      "running",
    ])
    for (const [session, result] of [
      ["ses_run1", "One."],
      ["ses_run2", "Two."],
    ] as const)
      expect(
        (await as(await token(session), "POST", "/v1/me/finish", { result }))
          .status,
      ).toBe(200)
    expect(
      (await runs("mail")).map((r: any) => [r.id, r.state, r.result]),
    ).toEqual([
      ["mail:2026-10-28T12:00.2", "succeeded", "Two."],
      ["mail:2026-10-28T12:00", "succeeded", "One."],
    ])
    const mine = (await owner("GET", "/v1/messages?agent=team:lead")).body
      .messages
    expect(mine.length).toBe(2)
  })

  test("the review: the API's own description of the routes says max_runs, and what a start at the limit gets", async () => {
    const api = (await call(t.url, undefined, "GET", "/openapi.json")).body
    expect(api.paths["/v1/jobs/{name}"].put.summary).toBe(
      "set a job, or replace one whole {host, model, prompt, trigger, to, " +
        "description, variant, agent, timeout, run_usd, delete_session, " +
        "max_runs: how many of its runs may work at the same time, 1 to " +
        "50, default 1}; 409 effort_refused when the model does not offer " +
        "the variant",
    )
    expect(api.paths["/v1/jobs/{name}/run"].post.summary).toBe(
      "start a run now {text: added to the prompt}; refused (409 " +
        "job_busy) while as many of its runs work as the job allows",
    )
  })

  test("max_runs set lower than what works ends nothing: no run starts until fewer work", async () => {
    await owner("PUT", "/v1/jobs/mail", { ...JOB, max_runs: 3 })
    await owner("POST", "/v1/jobs/mail/run")
    await owner("POST", "/v1/jobs/mail/run")
    await sent()
    await sent()
    await owner("PUT", "/v1/jobs/mail", JOB)
    expect(await job()).toMatchObject({ max_runs: 1, running: 2 })
    const no = await owner("POST", "/v1/jobs/mail/run")
    expect(no.status).toBe(409)
    expect(no.body.error.message).toBe(
      "job mail has 2 runs at work, its most (max_runs 1): " +
        "mail:2026-10-28T12:00, started by the owner; " +
        "mail:2026-10-28T12:00.2, started by the owner",
    )
    await as(await token("ses_run1"), "POST", "/v1/me/finish", { result: "a" })
    expect((await owner("POST", "/v1/jobs/mail/run")).status).toBe(409)
    await as(await token("ses_run2"), "POST", "/v1/me/finish", { result: "b" })
    // (one run at a time again: one start a minute at most, as ever)
    t.clock.advance(MIN)
    expect((await owner("POST", "/v1/jobs/mail/run")).status).toBe(201)
  })
})
