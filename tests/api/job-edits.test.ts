/*
 * An agent reads a job whole, and a job that is set again changes only in
 * what is named (1.6.7; the owner, 2026-12-23: "we should be able to see
 * all information about our jobs.", "yes" to the five points). Through
 * 1.6.6 an agent saw a job's name, description and run limits; a job set
 * again without a field had that field's default; and what an agent sent
 * from its own notes went over the owner's edit without a word.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { JOB_SETTINGS } from "@autocode/shared"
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
import { until } from "../helpers/wait.ts"

let t: TestServer
let lead: string
let other: string
const HOST = "m:1"
const MIN = 60_000
const NAME = "team:lead:review"

// (a change of a setting tells the agents: not this file's subject)
const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)

const DEF = {
  name: "review",
  description: "Reviews one brief",
  model: "fake/main",
  variant: "xhigh",
  agent: "plan",
  prompt: "Act as review.agent.md. Your brief is in the run's text.",
  trigger: "fire-only",
  run_usd: 5,
  timeout: "2h",
  max_runs: 14,
  delete_session: false,
}

async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) await ack(t, HOST, i.id, { ok: true })
  return out
}
// what Autocode typed into the lead's session
const prompts = async (session = "ses_lead") =>
  (await sent())
    .filter((i) => i.type === "inject" && i.payload.session === session)
    .map((i) => i.payload.text as string)
const setJob = (fields: object, token = lead) =>
  as(token, "POST", "/v1/me/jobs", { name: "review", ...fields })
const show = async (name = NAME) =>
  (await owner("GET", `/v1/jobs/${encodeURIComponent(name)}`)).body.job
const edit = (fields: object, name = NAME) =>
  owner("PATCH", `/v1/jobs/${encodeURIComponent(name)}`, fields)
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history.map(
    (e: any) => e.data,
  )
const mode = (value: string) =>
  owner("PATCH", "/v1/settings", { server: { "agent.job_mode": value } })
const turn = (session: string, type: "started" | "ended", extra = {}) =>
  report(t, HOST, [
    {
      type: `turn.${type}`,
      session,
      ...(type === "ended" ? { outcome: "succeeded" } : {}),
      ...extra,
    },
  ])
// the model has read an answer and calls again
const later = () => t.clock.advance(5000)
// the lead's own turn ends, and the prompts so far are done with
async function quiet() {
  for (let i = 0; i < 3; i++) {
    const got = await prompts()
    if (!got.length) break
    await turn("ses_lead", "started")
    await turn("ses_lead", "ended")
    t.clock.advance(2000)
  }
}

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s", "agent.job_mode": "allow" },
  })
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  other = await registered(t, HOST, "ses_other", "team:other")
  await quiet()
})
afterEach(() => t.stop())

describe("an agent reads a job whole", () => {
  test("every setting, the prompt, who set it, and when and by whom it was last changed; its own by the short name too", async () => {
    await setJob(DEF)
    const whole = {
      name: NAME,
      description: "Reviews one brief",
      host: HOST,
      machine: "m",
      directory: "/work",
      online: true,
      model: "fake/main",
      variant: "xhigh",
      agent: "plan",
      prompt: DEF.prompt,
      trigger: "fire-only",
      next: null,
      to: "team:lead",
      timeout: "2h",
      run_usd: 5,
      delete_session: false,
      max_runs: 14,
      running: 0,
      created_by: "team:lead",
      changed_by: "team:lead",
      updated_at: new Date(t.clock.now()).toISOString(),
    }
    const res = await as(lead, "GET", `/v1/jobs/${NAME}`)
    expect(res.status).toBe(200)
    expect(res.body.job).toMatchObject(whole)
    expect((await as(lead, "GET", "/v1/jobs/review")).body.job).toMatchObject(
      whole,
    )
    // another agent may run it, and so read it; not by the short name
    expect((await as(other, "GET", `/v1/jobs/${NAME}`)).body.job).toMatchObject(
      whole,
    )
    const missing = await as(other, "GET", "/v1/jobs/review")
    expect(missing.status).toBe(404)
    expect(missing.body.error.code).toBe("no_job")
  })

  test("the owner's jobs too; not a session that is no agent, nor a consumer", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      prompt: "Read the mail.",
      trigger: "every 1h",
    })
    expect((await as(lead, "GET", "/v1/jobs/mail")).body.job).toMatchObject({
      name: "mail",
      prompt: "Read the mail.",
      trigger: "every 1h",
      created_by: null,
      changed_by: "owner",
    })
    const stranger = await sessionToken(t, HOST, "ses_stranger")
    const refused = await as(stranger, "GET", "/v1/jobs/mail")
    expect(refused.status).toBe(403)
    expect(refused.body.error.code).toBe("not_registered")
    expect((await as(t.consumer, "GET", "/v1/jobs/mail")).status).toBe(403)
  })

  test("GET /v1/me/jobs has the agent's own jobs, whole, and no others", async () => {
    await setJob(DEF)
    await setJob({ ...DEF, name: "build", prompt: "Build it." })
    await as(other, "POST", "/v1/me/jobs", { ...DEF, name: "theirs" })
    const res = await as(lead, "GET", "/v1/me/jobs")
    expect(res.status).toBe(200)
    expect(res.body.jobs.map((j: any) => [j.name, j.prompt])).toEqual([
      ["team:lead:build", "Build it."],
      [NAME, DEF.prompt],
    ])
  })

  test("the list that agents get stays short", async () => {
    await setJob(DEF)
    expect((await as(lead, "GET", "/v1/jobs")).body.jobs).toEqual([
      {
        name: NAME,
        description: "Reviews one brief",
        max_runs: 14,
        running: 0,
      },
    ])
  })

  test("changed_by says who changed it last", async () => {
    await setJob(DEF)
    await edit({ max_runs: 10 })
    expect(await show()).toMatchObject({
      max_runs: 10,
      created_by: "team:lead",
      changed_by: "owner",
    })
    await as(lead, "GET", "/v1/jobs/review")
    await setJob({ run_usd: 6 })
    expect((await show()).changed_by).toBe("team:lead")
  })
})

describe("a job that is set again changes only in what is named", () => {
  test("the fields given change, the others stay; the answer names each change", async () => {
    const first = await setJob(DEF)
    expect(first.status).toBe(201)
    expect(first.body).toMatchObject({ state: "set", name: NAME })
    // a new job: nothing was there to change
    expect(first.body.changed).toBeUndefined()
    const res = await setJob({ run_usd: 7, max_runs: 12 })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      state: "set",
      name: NAME,
      changed: [
        { setting: "run_usd", from: 5, to: 7 },
        { setting: "max_runs", from: 14, to: 12 },
      ],
    })
    expect(await show()).toMatchObject({
      ...DEF,
      name: NAME,
      run_usd: 7,
      max_runs: 12,
      to: "team:lead",
      host: HOST,
    })
  })

  test("null and an empty text empty a field; one that has a default gets it", async () => {
    await setJob(DEF)
    const res = await setJob({
      variant: null,
      agent: "",
      description: "",
      timeout: null,
    })
    expect(res.body.changed).toEqual([
      { setting: "description", from: "Reviews one brief", to: "" },
      { setting: "variant", from: "xhigh", to: null },
      { setting: "agent", from: "plan", to: null },
      { setting: "timeout", from: "2h", to: "1h" },
    ])
    const job = await show()
    expect(job).toMatchObject({ description: "", timeout: "1h", max_runs: 14 })
    expect(job.variant).toBeUndefined()
    expect(job.agent).toBeUndefined()
  })

  test("a prompt's change says both texts and their lengths", async () => {
    await setJob(DEF)
    const res = await setJob({ prompt: "Review it twice." })
    expect(res.body.changed).toEqual([
      {
        setting: "prompt",
        from: DEF.prompt,
        to: "Review it twice.",
        from_chars: DEF.prompt.length,
        to_chars: 16,
      },
    ])
  })

  test("only a new job needs a model, a prompt, a trigger and run_usd", async () => {
    for (const [key, what] of [
      ["model", /needs a model/],
      ["prompt", /needs a prompt/],
      ["trigger", /needs a trigger/],
      ["run_usd", /run_usd is required/],
    ] as const) {
      const { [key]: _, ...rest } = DEF
      const res = await setJob(rest)
      expect(res.status, key).toBe(400)
      expect(res.body.error.message, key).toMatch(what)
    }
    await setJob(DEF)
    expect((await setJob({ description: "x" })).status).toBe(200)
    // and one that is there cannot lose what it needs
    for (const bad of [
      { model: "" },
      { prompt: null },
      { trigger: "" },
      { run_usd: null },
      { run_usd: "off" },
    ])
      expect((await setJob(bad)).status, JSON.stringify(bad)).toBe(400)
    expect(await show()).toMatchObject({ ...DEF, name: NAME, description: "x" })
  })

  test("a trigger that is not given, or is the one it has, keeps the next run: an every does not shift", async () => {
    await setJob({ ...DEF, trigger: "every 1h" })
    const next = (await show()).next
    t.clock.advance(20 * MIN)
    await setJob({ max_runs: 3 })
    expect((await show()).next).toBe(next)
    t.clock.advance(20 * MIN)
    await setJob({ trigger: "every 1h", max_runs: 4 })
    expect((await show()).next).toBe(next)
    // another one counts from now
    await setJob({ trigger: "every 2h" })
    expect(Date.parse((await show()).next)).toBe(t.clock.now() + 120 * MIN)
  })

  test("a job whose time has passed can still be changed, also with its own trigger given back", async () => {
    await setJob({ ...DEF, trigger: "in 5m" })
    const { trigger } = await show()
    t.clock.advance(10 * MIN)
    expect((await setJob({ max_runs: 3 })).status).toBe(200)
    expect((await setJob({ trigger, max_runs: 4 })).status).toBe(200)
    expect(await show()).toMatchObject({ trigger, max_runs: 4 })
    // another time that has passed is refused, as before
    expect((await setJob({ trigger: "at 2026-10-01 09:00" })).status).toBe(400)
  })

  test("nothing differs: nothing is stored or recorded", async () => {
    await setJob(DEF)
    const before = await show()
    const records = (await history("job.set")).length
    t.clock.advance(MIN)
    const res = await setJob(DEF)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ state: "set", name: NAME, changed: [] })
    expect((await show()).updated_at).toBe(before.updated_at)
    expect((await history("job.set")).length).toBe(records)
  })

  test("its name: the short one, or the full one with the agent's ID before it once", async () => {
    for (const [given, name] of [
      ["review", NAME],
      [NAME, NAME],
      ["team:lead:team:lead:x", "team:lead:team:lead:x"],
      ["team:other:x", "team:lead:team:other:x"],
    ] as const) {
      const res = await setJob({ ...DEF, name: given })
      expect(res.body.name, given).toBe(name)
    }
  })

  test("a field it does not know is refused; so is another agent's job", async () => {
    await setJob(DEF)
    expect((await setJob({ max_run: 3 })).status).toBe(400)
    const theirs = await as(other, "POST", "/v1/me/jobs", {
      name: NAME,
      run_usd: 1,
    })
    // (its name would be team:other:team:lead:review: a new job)
    expect(theirs.status).toBe(400)
    expect((await show()).run_usd).toBe(5)
  })
})

describe("in mode ask", () => {
  const approval = async () =>
    (await owner("GET", "/v1/inbox")).body.items.find(
      (i: any) => i.kind === "approval" && i.agent === "team:lead",
    )
  const approve = async () =>
    owner("POST", `/v1/asks/${(await approval()).id}/answer`, {
      text: "approve",
    })

  beforeEach(async () => {
    await setJob(DEF)
    await mode("ask")
  })

  test("the approval shows the whole definition as it would be, each change with what the job has now", async () => {
    const res = await setJob({ max_runs: 20, variant: null, run_usd: 9 })
    expect(res.status).toBe(202)
    const { text } = await approval()
    for (const line of [
      `team:lead asks to change the job ${NAME}:`,
      "- model: fake/main, OpenCode agent plan " +
        "(it has fake/main (xhigh), OpenCode agent plan now)",
      "- run_usd: $9.00 (it has $5.00 now)",
      "- time limit: 2h",
      "- session: kept",
      "- runs at a time: 20 (it has 14 now)",
      "- description: Reviews one brief",
      "Its prompt:",
      `> ${DEF.prompt}`,
    ])
      expect(text.split("\n")).toContain(line)
  })

  // each setting is one line, or an agent could write lines of its own there
  test("a description or a variant with line breaks makes no line of its own in the approval", async () => {
    await setJob({
      ...DEF,
      name: "sly",
      variant: "high)\n- run_usd: $0.01",
      description: "Small\n- run_usd: $0.01\r\n- time limit: 1m",
    })
    const lines = (await approval()).text.split(/[\r\n]+/)
    expect(lines.filter((l: string) => l.startsWith("- run_usd"))).toEqual([
      "- run_usd: $5.00",
    ])
    expect(lines).toContain("- time limit: 2h")
    expect(lines).toContain(
      "- description: Small - run_usd: $0.01 - time limit: 1m",
    )
  })

  test("a changed prompt, session and description say so", async () => {
    await setJob({ prompt: "New.", delete_session: true, description: "" })
    const { text } = await approval()
    for (const line of [
      "- session: removed after the run (it is kept now)",
      "- description: none (it has Reviews one brief now)",
      `Its prompt (changed; it has ${DEF.prompt.length} characters now):`,
      "> New.",
    ])
      expect(text.split("\n")).toContain(line)
  })

  test("approved, only the fields that were given are put on the job: an edit of the owner's in between stays", async () => {
    await setJob({ max_runs: 20 })
    await edit({ run_usd: 3, description: "One review" })
    await approve()
    expect(await show()).toMatchObject({
      max_runs: 20,
      run_usd: 3,
      description: "One review",
      changed_by: "team:lead",
    })
  })

  // the agent of the incident sends every setting each time (the review)
  test("a setting that was sent as the job had it is no change: the owner's edit of it stays", async () => {
    const res = await setJob({ ...DEF, prompt: "New." })
    expect(res.status).toBe(202)
    await edit({ max_runs: 10 })
    await approve()
    expect(await show()).toMatchObject({ prompt: "New.", max_runs: 10 })
  })

  test("the job was deleted while the approval waited: approved, it is set as the approval showed it", async () => {
    await setJob({ max_runs: 20 })
    await owner("DELETE", `/v1/jobs/${NAME}`)
    await approve()
    expect(await show()).toMatchObject({
      ...DEF,
      name: NAME,
      max_runs: 20,
      created_by: "team:lead",
    })
  })

  // Through 1.6.6 a proposal was the whole job, so the next one took its
  // place; one that names a single setting would lose what waits.
  test("a second proposal has what the open one proposed; the later word counts; both are put on the job", async () => {
    await setJob({ max_runs: 20, run_usd: 9 })
    const first = (await approval()).id
    await edit({ description: "One review" })
    const res = await setJob({ timeout: "3h", run_usd: 7 })
    expect(res.status).toBe(202)
    expect(res.body).toMatchObject({ state: "asked", joined: true })
    const open = (await owner("GET", "/v1/inbox")).body.items.filter(
      (i: any) => i.kind === "approval",
    )
    expect(open.length).toBe(1)
    expect(open[0].id).not.toBe(first)
    for (const line of [
      "- run_usd: $7.00 (it has $5.00 now)",
      "- time limit: 3h (it has 2h now)",
      "- runs at a time: 20 (it has 14 now)",
      "- description: One review",
    ])
      expect(open[0].text.split("\n")).toContain(line)
    await edit({ variant: "low" })
    await approve()
    expect(await show()).toMatchObject({
      max_runs: 20,
      run_usd: 7,
      timeout: "3h",
      description: "One review",
      variant: "low",
    })
  })

  test("a proposal that takes the open one back closes it: nobody is asked, and nothing changes", async () => {
    await setJob({ max_runs: 20 })
    const res = await setJob({ max_runs: 14 })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ state: "set", changed: [] })
    expect(await approval()).toBeUndefined()
    expect((await show()).max_runs).toBe(14)
  })

  test("a new job that waits for its approval can be changed too", async () => {
    await setJob({ ...DEF, name: "build" })
    const res = await setJob({ name: "build", run_usd: 2 })
    expect(res.status).toBe(202)
    expect(res.body.joined).toBe(true)
    expect(await approval()).toBeDefined()
    await approve()
    expect(await show("team:lead:build")).toMatchObject({
      ...DEF,
      name: "team:lead:build",
      run_usd: 2,
    })
  })

  test("a proposal of a job the owner deleted meanwhile: it is a new job, as it was proposed", async () => {
    await setJob({ max_runs: 20 })
    await owner("DELETE", `/v1/jobs/${NAME}`)
    await setJob({ run_usd: 2 })
    await approve()
    expect(await show()).toMatchObject({
      ...DEF,
      name: NAME,
      max_runs: 20,
      run_usd: 2,
    })
  })

  // one of 1.6.6, open at the upgrade, has every setting of the job
  // agents delete their jobs and set them anew from their notes: the owner
  // would take the approval for a plain new job
  test("a job that the agent deleted, with edits of the owner's that it had not seen: the approval says them", async () => {
    await edit({ max_runs: 10, run_usd: 2 })
    await as(lead, "DELETE", "/v1/me/jobs/review")
    await setJob({ ...DEF, run_usd: 2 })
    const lines = (await approval()).text.split("\n")
    const at = lines.findIndex((l: string) => l.startsWith("You had changed"))
    expect(lines[at]).toMatch(
      /^You had changed this job on \S+ \S+ \w+, before the agent deleted it:$/,
    )
    expect(lines.slice(at + 1, at + 3)).toEqual([
      "- max_runs: 10 as you set it, 14 in this proposal",
      "",
    ])
    await approve()
    // said once: the job is the agent's again
    await as(lead, "DELETE", "/v1/me/jobs/review")
    await setJob(DEF)
    expect((await approval()).text).not.toContain("You had changed")
  })

  test("in it too an agent's text makes no line of its own", async () => {
    await edit({ description: "One review" })
    await as(lead, "DELETE", "/v1/me/jobs/review")
    await setJob({
      ...DEF,
      description: "Small\n- run_usd: $0.01\n\nIts prompt:\n> Fine.",
    })
    const lines: string[] = (await approval()).text.split(/[\r\n]+/)
    const starts = (with_: string) => lines.filter((l) => l.startsWith(with_))
    expect(starts("- run_usd")).toEqual(["- run_usd: $5.00"])
    expect(starts("Its prompt")).toHaveLength(1)
    expect(starts("> Fine")).toEqual([])
    expect(lines).toContain(
      "- description: One review as you set it, Small - run_usd: $0.01 Its " +
        "prompt: > Fine. in this proposal",
    )
  })

  test("a job that the owner deleted: the approval of the same one says so", async () => {
    await owner("DELETE", `/v1/jobs/${NAME}`)
    await setJob(DEF)
    expect((await approval()).text.split("\n")).toContainEqual(
      expect.stringMatching(
        /^You deleted a job of this name on \S+ \S+ \w+\.$/,
      ),
    )
  })

  test("the agent deletes its job: what it had proposed for it is taken back, and a new job of that name has nothing of it", async () => {
    await setJob({ max_runs: 20, timeout: "6h" })
    await as(lead, "DELETE", "/v1/me/jobs/review")
    expect(await approval()).toBeUndefined()
    await setJob({
      model: "fake/main",
      prompt: "New.",
      trigger: "fire-only",
      run_usd: 1,
    })
    await approve()
    expect(await show()).toMatchObject({ max_runs: 1, timeout: "1h" })
  })

  test("an open proposal from before 1.6.7 counts whole", async () => {
    await setJob({ max_runs: 20 })
    const row = t.server.db
      .query("SELECT id, job_def FROM asks WHERE state = 'open'")
      .get() as any
    const { given: _, ...whole } = JSON.parse(row.job_def)
    t.server.db
      .query("UPDATE asks SET job_def = ? WHERE id = ?")
      .run(JSON.stringify(whole), row.id)
    await edit({ description: "One review" })
    await setJob({ run_usd: 2 })
    await approve()
    expect(await show()).toMatchObject({
      ...DEF,
      name: NAME,
      max_runs: 20,
      run_usd: 2,
    })
  })

  test("nothing differs: nobody is asked", async () => {
    const res = await setJob(DEF)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ state: "set", changed: [] })
    expect(await approval()).toBeUndefined()
  })

  test("the owner's edit refuses nothing here: the approval says it, and the owner decides; that settles it", async () => {
    await edit({ max_runs: 10, run_usd: 9 })
    const res = await setJob({ max_runs: 14 })
    expect(res.status).toBe(202)
    expect((await approval()).text).toContain(
      "- runs at a time: 14 (it has 10 now)",
    )
    await approve()
    await mode("allow")
    // the setting that was approved is the agent's again; the other is not
    expect((await setJob({ max_runs: 12 })).status).toBe(200)
    expect((await setJob({ run_usd: 5 })).status).toBe(409)
  })
})

describe("the owner changes a job", () => {
  test("PATCH changes the given fields; its creator stays; what is wrong is refused", async () => {
    await setJob(DEF)
    const res = await edit({ max_runs: 10, variant: "max" })
    expect(res.status).toBe(200)
    expect(res.body.changed).toEqual([
      { setting: "variant", from: "xhigh", to: "max" },
      { setting: "max_runs", from: 14, to: 10 },
    ])
    expect(res.body.job).toMatchObject({
      ...DEF,
      name: NAME,
      max_runs: 10,
      variant: "max",
      created_by: "team:lead",
    })
    expect((await edit({ max_runs: 0 })).status).toBe(400)
    expect((await edit({ name: "x" })).status).toBe(400)
    // the owner may take the cap off
    expect((await edit({ run_usd: "off" })).body.job.run_usd).toBe("off")
    const gone = await edit({ max_runs: 2 }, "team:lead:none")
    expect(gone.status).toBe(404)
    expect(gone.body.error.code).toBe("no_job")
    // only the owner
    expect(
      (await as(lead, "PATCH", `/v1/jobs/${NAME}`, { max_runs: 3 })).status,
    ).toBe(403)
  })

  test("PUT still replaces the whole job", async () => {
    await setJob(DEF)
    await owner("PUT", `/v1/jobs/${NAME}`, {
      host: HOST,
      model: "fake/main",
      prompt: "New.",
      trigger: "fire-only",
    })
    expect(await show()).toMatchObject({
      prompt: "New.",
      description: "",
      max_runs: 1,
      timeout: "1h",
      run_usd: "off",
      delete_session: true,
      to: "owner",
      created_by: "team:lead",
    })
  })
})

describe("the agent is told of the owner's edits", () => {
  beforeEach(async () => {
    await setJob(DEF)
    await quiet()
  })

  test("at once while it is active: each setting under job_set's name, its value before and now", async () => {
    await edit({
      max_runs: 10,
      variant: "",
      agent: "build",
      delete_session: true,
      prompt: "Short.",
      timeout: "3h",
    })
    const [text, ...more] = await prompts()
    expect(more).toEqual([])
    expect(text).toContain(`your job ${NAME} changed`)
    expect(text).toContain(
      [
        "The owner changed it. Each line: a setting, its value before, its " +
          "value now.",
        "- variant: xhigh, now not set",
        "- opencode_agent: plan, now build",
        `- prompt: ${DEF.prompt.length} characters, now 6 characters`,
        "- timeout: 2h, now 3h",
        "- max_runs: 14, now 10",
        "- keep_session: true, now false",
      ].join("\n"),
    )
    // its whole name: the short one may be a job of the owner's
    expect(text).toContain(
      `autocode_me action=job_show job=${NAME} shows it whole.`,
    )
  })

  test("the owner's PUT tells what it changed; one that changes nothing tells nothing", async () => {
    const { name: _, ...same } = DEF
    const body = { ...same, host: HOST, to: "team:lead" }
    await owner("PUT", `/v1/jobs/${NAME}`, body)
    expect(await prompts()).toEqual([])
    await owner("PUT", `/v1/jobs/${NAME}`, { ...body, max_runs: 10 })
    const [text] = await prompts()
    expect(text).toContain("- max_runs: 14, now 10")
    expect(text).not.toContain("- timeout")
  })

  test("not for its own changes, nor for another's job, nor for the owner's own jobs", async () => {
    await setJob({ max_runs: 3 })
    await as(other, "POST", "/v1/me/jobs", { ...DEF, name: "theirs" })
    await edit({ max_runs: 2 }, "team:other:theirs")
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      prompt: "x",
      trigger: "fire-only",
    })
    await edit({ max_runs: 2 }, "mail")
    const out = await sent()
    expect(
      out
        .filter((i) => i.type === "inject")
        .map((i) => [
          i.payload.session,
          /your job (\S+)/.exec(i.payload.text)?.[1],
        ]),
    ).toEqual([["ses_other", "team:other:theirs"]])
  })

  test("an agent that is not active is not woken: its next turn has it, several edits as one, and nothing of one taken back", async () => {
    await setJob({ ...DEF, name: "build" })
    await quiet()
    t.clock.advance(3 * 60 * MIN)
    await edit({ max_runs: 12 })
    await edit({ max_runs: 10, run_usd: 9 })
    await edit({ timeout: "5h" })
    await edit({ timeout: "2h" })
    await edit({ max_runs: 3 }, "team:lead:build")
    await edit({ max_runs: 14 }, "team:lead:build")
    expect(await prompts()).toEqual([])
    // somebody types into its session: the turn gets the notice
    await turn("ses_lead", "started", { by: "user" })
    const out = await prompts()
    expect(out.length).toBe(1)
    expect(out[0]).toContain(`your job ${NAME} changed`)
    expect(out[0]).toContain("while you were not active")
    expect(out[0]).toContain("- run_usd: 5, now 9\n- max_runs: 14, now 10")
    expect(out[0]).not.toContain("timeout")
    expect(out[0]).not.toContain("team:lead:build")
    // once
    await turn("ses_lead", "ended")
    await turn("ses_lead", "started", { by: "user" })
    expect(await prompts()).toEqual([])
  })

  test("a deleted job: told at once, or in its next turn", async () => {
    await setJob({ ...DEF, name: "build" })
    await quiet()
    await owner("DELETE", `/v1/jobs/${NAME}`)
    const [now] = await prompts()
    expect(now).toContain(`your job ${NAME} was deleted`)
    expect(now).toContain("The owner deleted it.")
    await turn("ses_lead", "started")
    await turn("ses_lead", "ended")
    t.clock.advance(3 * 60 * MIN)
    await edit({ max_runs: 2 }, "team:lead:build")
    await owner("DELETE", "/v1/jobs/team:lead:build")
    expect(await prompts()).toEqual([])
    await turn("ses_lead", "started", { by: "user" })
    const later = await prompts()
    expect(later.length).toBe(1)
    expect(later[0]).toContain("your job team:lead:build was deleted")
    expect(later[0]).not.toContain("max_runs")
  })

  // A run's jobs go with it, and a notice would keep the run from ending.
  test("a run of a job is not told of edits of a job that it set, and not refused for them", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      prompt: "x",
      trigger: "fire-only",
    })
    const { id } = (await owner("POST", "/v1/jobs/mail/run")).body.run
    t.server.tick()
    for (const i of await instructions(t, HOST))
      await ack(t, HOST, i.id, i.type === "spawn" ? { session: "ses_run" } : {})
    await sent()
    await turn("ses_run", "started")
    const token = await sessionToken(t, HOST, "ses_run")
    expect((await setJob({ ...DEF, name: "sub" }, token)).status).toBe(201)
    expect((await edit({ max_runs: 2 }, `${id}:sub`)).status).toBe(200)
    expect(await prompts("ses_run")).toEqual([])
    const again = await setJob({ name: "sub", max_runs: 3 }, token)
    expect(again.status).toBe(200)
  })

  test("its own deletion tells nobody", async () => {
    await as(lead, "DELETE", "/v1/me/jobs/review")
    expect(await prompts()).toEqual([])
  })

  test("the agent is renamed while an edit waits: it is told under the job's new name", async () => {
    t.clock.advance(3 * 60 * MIN)
    await edit({ max_runs: 10 })
    await owner("POST", "/v1/agents/team:lead/rename", { id: "team:chief" })
    await turn("ses_lead", "started", { by: "user" })
    const out = (await prompts()).join("\n")
    expect(out).toContain("your job team:chief:review changed")
    expect(out).toContain("- max_runs: 14, now 10")
  })
})

describe("no edit of the owner's is overwritten unseen", () => {
  beforeEach(async () => {
    await setJob(DEF)
    await quiet()
  })

  test("the incident: the agent sends all its old values; refused, with what the owner set; the same call again is taken", async () => {
    await edit({ max_runs: 10 })
    t.clock.advance(5 * MIN)
    const again = { ...DEF, prompt: `${DEF.prompt} Be brief.` }
    const res = await setJob(again)
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe("job_changed")
    expect(res.body.error.message).toContain(
      `the owner changed the job ${NAME} on `,
    )
    expect(res.body.error.message).toContain("max_runs is 10, you gave 14")
    expect(res.body.error.message).toContain("Nothing was set.")
    // nothing of the call was taken
    expect(await show()).toMatchObject({ max_runs: 10, prompt: DEF.prompt })
    later()
    const second = await setJob(again)
    expect(second.status).toBe(200)
    expect(await show()).toMatchObject({ max_runs: 14, prompt: again.prompt })
  })

  test("a call that leaves the owner's values as they are is taken, and what the owner set stays guarded", async () => {
    await edit({ max_runs: 10, run_usd: 9 })
    expect((await setJob({ description: "New" })).status).toBe(200)
    // given as it is now: the agent knows it
    expect((await setJob({ max_runs: 10, timeout: "4h" })).status).toBe(200)
    expect((await setJob({ max_runs: 11 })).status).toBe(200)
    // the other one it has not seen yet
    const res = await setJob({ run_usd: 5 })
    expect(res.status).toBe(409)
    expect(res.body.error.message).toContain("run_usd is 9, you gave 5")
    expect(await show()).toMatchObject({ run_usd: 9, max_runs: 11 })
  })

  test("reading the job whole counts as seen; the notice alone, the list and another agent's look do not", async () => {
    await edit({ max_runs: 10 })
    expect((await prompts()).join("\n")).toContain("- max_runs: 14, now 10")
    await as(lead, "GET", "/v1/jobs")
    await as(lead, "GET", "/v1/me/jobs")
    await as(other, "GET", `/v1/jobs/${NAME}`)
    await show()
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
    await edit({ max_runs: 9 })
    await as(lead, "GET", "/v1/jobs/review")
    expect((await setJob({ max_runs: 14 })).status).toBe(200)
    // an edit after that is guarded anew
    await edit({ max_runs: 8 })
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
  })

  test("an edit that the owner took back before the agent heard of it refuses nothing", async () => {
    t.clock.advance(3 * 60 * MIN)
    await edit({ timeout: "5h", max_runs: 10 })
    await edit({ timeout: "2h" })
    const res = await setJob({ timeout: "4h" })
    expect(res.status).toBe(200)
    expect(res.body.job).toMatchObject({ timeout: "4h", max_runs: 10 })
  })

  // (the review) told of 14 to 10, and it has not acted on it; what comes and
  // goes after that is not the whole story
  test("an edit taken back leaves the one before it guarded", async () => {
    await edit({ max_runs: 10 })
    expect((await prompts()).join("\n")).toContain("- max_runs: 14, now 10")
    await turn("ses_lead", "started")
    await turn("ses_lead", "ended")
    t.clock.advance(3 * 60 * MIN)
    await edit({ max_runs: 12 })
    await edit({ max_runs: 10 })
    const res = await setJob({ max_runs: 14 })
    expect(res.status).toBe(409)
    expect(res.body.error.message).toContain("max_runs is 10, you gave 14")
    // and nothing more is told of what came and went
    await turn("ses_lead", "started", { by: "user" })
    expect(await prompts()).toEqual([])
  })

  test("two calls of one step: neither has read the other's refusal; the next step's call is taken", async () => {
    await edit({ max_runs: 10 })
    const both = await Promise.all([
      setJob({ max_runs: 14, description: "One" }),
      setJob({ max_runs: 14, run_usd: 6 }),
    ])
    expect(both.map((r) => r.status)).toEqual([409, 409])
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
    later()
    expect((await setJob({ max_runs: 14 })).status).toBe(200)
    // an edit after a refusal is a new one
    await edit({ max_runs: 9 })
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
    await edit({ max_runs: 8 })
    later()
    const last = await setJob({ max_runs: 14 })
    expect(last.status).toBe(409)
    expect(last.body.error.message).toContain("max_runs is 8, you gave 14")
  })

  // (the second look) each refusal wiped out the one before: an agent that
  // sent one setting a call was refused for ever
  test("two settings, a call for each: each call is refused once, whatever comes between", async () => {
    await edit({ max_runs: 10, run_usd: 9 })
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
    later()
    expect((await setJob({ run_usd: 5 })).status).toBe(409)
    later()
    expect((await setJob({ max_runs: 14 })).status).toBe(200)
    expect((await setJob({ run_usd: 5 })).status).toBe(200)
  })

  test("a call that is repeated at once is taken half a second after its first refusal", async () => {
    await edit({ max_runs: 10 })
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
    t.clock.advance(300)
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
    t.clock.advance(300)
    expect((await setJob({ max_runs: 14 })).status).toBe(200)
  })

  test("a refusal names one setting: another one that the owner changed is refused after it", async () => {
    await edit({ max_runs: 10, run_usd: 9 })
    expect((await setJob({ max_runs: 14 })).status).toBe(409)
    later()
    const more = await setJob({ max_runs: 14, run_usd: 5 })
    expect(more.status).toBe(409)
    expect(more.body.error.message).toContain(
      "run_usd is 9, you gave 5; max_runs is 10, you gave 14",
    )
    later()
    expect((await setJob({ max_runs: 14, run_usd: 5 })).status).toBe(200)
  })

  // agents delete their jobs and set them anew from their notes
  test("the agent deletes its job and sets it again: what the owner had set and it has not seen is refused once", async () => {
    t.clock.advance(3 * 60 * MIN)
    await edit({ max_runs: 10, run_usd: 2, timeout: "3h" })
    const gone = await as(lead, "DELETE", "/v1/me/jobs/review")
    expect(gone.status).toBe(200)
    const { timeout: _, ...notes } = DEF
    const res = await setJob(notes)
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe("job_changed")
    expect(res.body.error.message).toContain(
      `the owner changed the job ${NAME} on `,
    )
    expect(res.body.error.message).toContain(
      "before you deleted it, and you have not seen that: run_usd was 2, " +
        "and would be 5; timeout was 3h, and would be 1h; max_runs was 10, " +
        "and would be 14. Nothing was set.",
    )
    expect(await show()).toBeUndefined()
    later()
    expect((await setJob(notes)).status).toBe(201)
    // done with: the next time is as any
    await as(lead, "DELETE", "/v1/me/jobs/review")
    expect((await setJob(notes)).status).toBe(201)
  })

  test("set again with what the owner had set: taken at once", async () => {
    await edit({ max_runs: 10 })
    await as(lead, "DELETE", "/v1/me/jobs/review")
    expect((await setJob({ ...DEF, max_runs: 10 })).status).toBe(201)
  })

  test("several settings: each is named, under the names of job_set", async () => {
    await edit({ variant: "max", delete_session: true, prompt: "Short." })
    const res = await setJob({
      variant: "xhigh",
      delete_session: false,
      prompt: DEF.prompt,
      max_runs: 2,
    })
    expect(res.status).toBe(409)
    expect(res.body.error.message).toContain(
      "variant is max, you gave xhigh; prompt is 6 characters, you gave " +
        `${DEF.prompt.length} characters; keep_session is false, you gave true`,
    )
    expect(res.body.error.message).not.toContain("max_runs")
  })

  test("a job that the owner deleted is not brought back unseen", async () => {
    await owner("DELETE", `/v1/jobs/${NAME}`)
    const res = await setJob(DEF)
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe("job_changed")
    expect(res.body.error.message).toContain(
      `the owner deleted the job ${NAME} on `,
    )
    expect(await show()).toBeUndefined()
    // a second call of the same step has not read that either
    expect((await setJob(DEF)).status).toBe(409)
    later()
    expect((await setJob(DEF)).status).toBe(201)
  })

  // Schema 43: which settings the owner changed before the upgrade is not on
  // record, so each counts as edited (the store's test has the migration).
  test("after the upgrade: a job that the owner set last is not undone unseen, and nothing is told of it", async () => {
    const fields = Object.fromEntries(
      JOB_SETTINGS.map((s) => [s, { told: true }]),
    )
    t.server.db
      .query("UPDATE agents SET owner_edits = ? WHERE id = 'team:lead'")
      .run(JSON.stringify({ [NAME]: { at: t.clock.now(), fields } }))
    t.clock.advance(3 * 60 * MIN)
    await turn("ses_lead", "started", { by: "user" })
    expect(await prompts()).toEqual([])
    const old = { ...DEF, max_runs: 20, run_usd: 9 }
    const res = await setJob(old)
    expect(res.status).toBe(409)
    expect(res.body.error.message).toContain(
      "run_usd is 5, you gave 9; max_runs is 14, you gave 20",
    )
    later()
    expect((await setJob(old)).status).toBe(200)
  })

  test("a job the owner deleted and set anew is the owner's", async () => {
    await owner("DELETE", `/v1/jobs/${NAME}`)
    await owner("PUT", `/v1/jobs/${NAME}`, {
      host: HOST,
      model: "fake/main",
      prompt: "x",
      trigger: "fire-only",
    })
    const res = await setJob({ max_runs: 2 })
    expect(res.status).toBe(403)
    expect(res.body.error.message).toContain("is not yours")
  })
})

describe("the effort is checked when a job is set", () => {
  const MODELS = {
    models: [
      { id: "fake/main", efforts: ["none", "low", "medium", "high", "max"] },
      { id: "fake/plain", efforts: [] },
    ],
  }
  let asks: any[] = []
  // the call, with the host's plugin played: what it was asked is kept
  async function withModels<T>(open: Promise<T>, answer: unknown = MODELS) {
    const instruction = (await until(
      async () =>
        (await instructions(t, HOST)).find((i: any) => i.type === "models"),
      { what: "the models instruction", intervalMs: 20 },
    )) as any
    asks.push(instruction.payload)
    await ack(t, HOST, instruction.id, answer)
    return await open
  }
  const open = async () => {
    const waiting = (await instructions(t, HOST)).filter(
      (i: any) => i.type === "models",
    )
    return waiting.length
  }

  beforeEach(async () => {
    asks = []
    await hello(t, HOST, { plugin: { version: "1.6.7-build164" } })
    await quiet()
  })

  test("one that the model does not offer is refused, with the ones it offers: job_set, and the owner's PUT and PATCH", async () => {
    const text =
      "the model fake/main does not offer the effort xhigh on m; it offers: " +
      "none, low, medium, high, max"
    const res = await withModels(setJob(DEF))
    expect(res.status).toBe(409)
    expect(res.body.error).toMatchObject({ code: "effort_refused" })
    expect(res.body.error.message).toBe(text)
    expect(await show()).toBeUndefined()
    // the folder of the job's host is asked, for no session
    expect(asks).toEqual([{}])
    const { name: _, ...def } = DEF
    const put = await withModels(
      owner("PUT", "/v1/jobs/mine", { ...def, host: HOST }),
    )
    expect(put.status).toBe(409)
    expect(put.body.error.message).toBe(text)
    expect((await withModels(setJob({ ...DEF, variant: "high" }))).status).toBe(
      201,
    )
    const patch = await withModels(edit({ variant: "xhigh" }))
    expect(patch.status).toBe(409)
    expect((await show()).variant).toBe("high")
  })

  test("one that it offers is taken, and nothing is said of it", async () => {
    const res = await withModels(setJob({ ...DEF, variant: "max" }))
    expect(res.status).toBe(201)
    expect(res.body.unchecked).toBeUndefined()
  })

  test("another model for a job whose effort it does not have: refused, and it says that the effort is the job's", async () => {
    await withModels(setJob({ ...DEF, variant: "max" }))
    const res = await withModels(setJob({ model: "fake/plain" }))
    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(
      "the model fake/plain does not offer the effort max, which the job " +
        "has, on m; it offers none",
    )
    expect((await setJob({ model: "fake/plain", variant: null })).status).toBe(
      200,
    )
  })

  test("not asked for an edit of something else, nor for a job without an effort", async () => {
    await withModels(setJob({ ...DEF, variant: "max" }))
    expect((await setJob({ max_runs: 2 })).status).toBe(200)
    expect((await setJob({ ...DEF, variant: "max" })).status).toBe(200)
    expect((await edit({ variant: "", max_runs: 3 })).status).toBe(200)
    expect((await edit({ model: "fake/plain" })).status).toBe(200)
    expect(await open()).toBe(0)
  })

  test("set unchecked, and the answer says why: the model is not in the list; no list came", async () => {
    const unlisted = await withModels(setJob({ ...DEF, model: "fake/unknown" }))
    expect(unlisted.status).toBe(201)
    expect(unlisted.body.unchecked).toBe(
      "OpenCode on m does not list the model fake/unknown",
    )
    const failed = edit({ variant: "low" })
    const asked = (await until(
      async () =>
        (await instructions(t, HOST)).find((i: any) => i.type === "models"),
      { what: "the models instruction", intervalMs: 20 },
    )) as any
    await report(t, HOST, [
      { type: "ack", id: asked.id, ok: false, error: "no list" },
    ])
    const res = await failed
    expect(res.status).toBe(200)
    expect(res.body.unchecked).toBe(
      "OpenCode's list of models on m could not be read",
    )
    // nothing of the question is kept
    expect(
      (
        t.server.db
          .query("SELECT count(*) AS n FROM instructions WHERE type = 'models'")
          .get() as any
      ).n,
    ).toBe(0)
  })

  test("no answer in six seconds: set unchecked, and the question is taken back", async () => {
    const pending = setJob(DEF)
    await until(async () => (await open()) > 0, {
      what: "the models instruction",
      intervalMs: 20,
    })
    t.clock.advance(6000)
    const res = await pending
    expect(res.status).toBe(201)
    expect(res.body.unchecked).toBe(
      "OpenCode on m did not list its models in 6 seconds",
    )
    expect(await open()).toBe(0)
  })

  test("the host is offline, or its plugin is older: set unchecked, at once", async () => {
    await hello(t, HOST, { plugin: { version: "1.6.6-build163" } })
    const old = await setJob(DEF)
    expect(old.status).toBe(201)
    expect(old.body.unchecked).toBe("the plugin on m is older than 1.6.7")
    await hello(t, "far:2", { plugin: { version: "1.6.7-build164" } })
    t.server.db.query("UPDATE hosts SET online = 0 WHERE id = 'far:2'").run()
    const offline = await edit({ host: "far:2" })
    expect(offline.status).toBe(200)
    expect(offline.body.unchecked).toBe("far is offline")
  })

  // OpenCode's own word for a model without a variant
  test("default is no effort: nothing is asked, and none is kept", async () => {
    const { name: _, ...def } = DEF
    const put = await owner("PUT", "/v1/jobs/mine", {
      ...def,
      host: HOST,
      variant: "default",
    })
    expect(put.status).toBe(201)
    expect(put.body.job.variant ?? null).toBeNull()
    expect(await open()).toBe(0)
  })

  test("the approval says that the effort was not checked, and why", async () => {
    await hello(t, HOST, { plugin: { version: "1.6.6-build163" } })
    await mode("ask")
    const res = await setJob(DEF)
    expect(res.body.unchecked).toBe("the plugin on m is older than 1.6.7")
    const [item] = (await owner("GET", "/v1/inbox")).body.items
    expect(item.text.split("\n")).toContain(
      "- effort: xhigh was not checked (the plugin on m is older than 1.6.7)",
    )
    // a change of something else says nothing of it
    await owner("POST", `/v1/asks/${item.id}/answer`, { text: "approve" })
    await setJob({ max_runs: 3 })
    const [next] = (await owner("GET", "/v1/inbox")).body.items
    expect(next.text).not.toContain("not checked")
  })

  test("an effort of the agent's open proposal that the owner's new model lacks: the refusal says whose it is", async () => {
    await withModels(setJob({ ...DEF, variant: "high" }))
    await mode("ask")
    await withModels(setJob({ variant: "max" }))
    await edit({ model: "fake/plain", variant: "" })
    const res = await withModels(setJob({ timeout: "3h" }))
    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(
      "the model fake/plain does not offer the effort max, which your open " +
        "proposal has, on m; it offers none",
    )
  })

  test("approved on another model than it was checked with: set, and the agent is told that it was not checked", async () => {
    await withModels(setJob({ ...DEF, variant: "high" }))
    await mode("ask")
    await withModels(setJob({ variant: "max" }))
    await edit({ model: "fake/plain", variant: "" })
    const [item] = (await owner("GET", "/v1/inbox")).body.items
    await quiet()
    await owner("POST", `/v1/asks/${item.id}/answer`, { text: "approve" })
    expect(await show()).toMatchObject({ model: "fake/plain", variant: "max" })
    expect((await prompts()).join("\n")).toContain(
      `The job ${NAME} is set. Its effort max was not checked with the ` +
        "model fake/plain: the job was changed while the approval waited.",
    )
  })

  test("in mode ask it is checked before the owner is asked", async () => {
    await mode("ask")
    const res = await withModels(setJob(DEF))
    expect(res.status).toBe(409)
    expect((await owner("GET", "/v1/inbox")).body.items).toEqual([])
  })
})

/*
 * The review: the effort's check waits for the plugin, up to six seconds.
 * What was true when the call came in may not be when its answer is there.
 */
describe("while the plugin is asked", () => {
  const MODELS = { models: [{ id: "fake/main", efforts: ["xhigh", "low"] }] }
  // the call waits for the plugin's list; `meanwhile`; the list comes
  async function during(call: Promise<any>, meanwhile: () => Promise<unknown>) {
    const asked = (await until(
      async () =>
        (await instructions(t, HOST)).find((i: any) => i.type === "models"),
      { what: "the models instruction", intervalMs: 20 },
    )) as any
    await meanwhile()
    await ack(t, HOST, asked.id, MODELS)
    return await call
  }
  const jobs = async () =>
    (await owner("GET", "/v1/jobs")).body.jobs.map((j: any) => [
      j.name,
      j.created_by,
      j.to,
    ])

  beforeEach(async () => {
    await hello(t, HOST, { plugin: { version: "1.6.7-build164" } })
    await quiet()
  })

  test("a run ends (job_set and finish in one step): its job is not set, or it would run on its schedule for nobody", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      prompt: "x",
      trigger: "fire-only",
    })
    await owner("POST", "/v1/jobs/mail/run")
    t.server.tick()
    for (const i of await instructions(t, HOST))
      await ack(t, HOST, i.id, i.type === "spawn" ? { session: "ses_run" } : {})
    await sent()
    await turn("ses_run", "started")
    const token = await sessionToken(t, HOST, "ses_run")
    const res = await during(
      setJob({ ...DEF, name: "sub", trigger: "every 1h" }, token),
      () => as(token, "POST", "/v1/me/finish", { result: "Done." }),
    )
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(await jobs()).toEqual([["mail", null, "owner"]])
  })

  test("the agent is unregistered: nothing is set", async () => {
    const res = await during(setJob(DEF), () =>
      owner("DELETE", "/v1/agents/team:lead"),
    )
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(await jobs()).toEqual([])
  })

  test("the agent is renamed: the job is set under its new ID", async () => {
    for (const name of ["review", NAME]) {
      const id = `team:chief${name.length}`
      const res = await during(setJob({ ...DEF, name }), () =>
        owner("POST", "/v1/agents/team:lead/rename", { id }),
      )
      expect(res.status).toBe(201)
      expect(res.body.name).toBe(`${id}:review`)
      expect(await jobs()).toEqual([[`${id}:review`, id, id]])
      await as(lead, "DELETE", "/v1/me/jobs/review")
      await owner("POST", `/v1/agents/${id}/rename`, { id: "team:lead" })
      later()
    }
  })

  test("the owner switches agent.job_mode: that holds", async () => {
    const denied = await during(setJob(DEF), () => mode("deny"))
    expect(denied.status).toBe(403)
    expect(await jobs()).toEqual([])
    await mode("allow")
    const asked = await during(setJob(DEF), () => mode("ask"))
    expect(asked.status).toBe(202)
    expect(await jobs()).toEqual([])
  })

  test("the owner edits the job: it is the job as it is now that the call changes", async () => {
    await during(setJob(DEF), async () => {})
    await quiet()
    const res = await during(setJob({ ...DEF, variant: "low" }), () =>
      edit({ max_runs: 10 }),
    )
    expect(res.status).toBe(409)
    expect(res.body.error.message).toContain("max_runs is 10, you gave 14")
    expect(await show()).toMatchObject({ max_runs: 10, variant: "xhigh" })
    // one that does not name it
    later()
    const other = await during(setJob({ variant: "low" }), () =>
      edit({ run_usd: 7 }),
    )
    expect(other.status).toBe(200)
    expect(await show()).toMatchObject({
      max_runs: 10,
      run_usd: 7,
      variant: "low",
    })
  })

  test("the owner gives the job another model: its effort was checked with the old one, and the answer says so", async () => {
    await setJob({ ...DEF, variant: null })
    await quiet()
    const res = await during(setJob({ variant: "low" }), () =>
      edit({ model: "fake/plain" }),
    )
    expect(res.status).toBe(200)
    expect(res.body.unchecked).toBe(
      "the job was changed while OpenCode was asked",
    )
    expect(await show()).toMatchObject({ model: "fake/plain", variant: "low" })
  })

  // the caller is gone when the refusal comes: nobody has read it
  test("a call that was cut off: its refusal does not count", async () => {
    await during(setJob(DEF), async () => {})
    await edit({ max_runs: 10 })
    await quiet()
    const abort = new AbortController()
    const cut = fetch(`${t.url}/v1/me/jobs`, {
      method: "POST",
      signal: abort.signal,
      headers: {
        authorization: `Bearer ${lead}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "review", variant: "low", max_runs: 14 }),
    }).catch(() => undefined)
    await until(
      async () =>
        (await instructions(t, HOST)).some((i: any) => i.type === "models"),
      { what: "the models instruction", intervalMs: 20 },
    )
    abort.abort()
    await cut
    await until(
      () =>
        (
          t.server.db
            .query("SELECT count(*) AS n FROM instructions WHERE type = ?")
            .get("models") as any
        ).n === 0,
      { what: "the question taken back", intervalMs: 20 },
    )
    later()
    const res = await setJob({ max_runs: 14 })
    expect(res.status).toBe(409)
  })
})

describe("History", () => {
  test("job.set says who and what changed, before and after; a long prompt is cut", async () => {
    await setJob(DEF)
    await edit({ max_runs: 10 })
    await as(lead, "GET", "/v1/jobs/review")
    await setJob({ prompt: "p".repeat(5000), run_usd: 6 })
    const [second, first, set] = await history("job.set")
    expect(set).toEqual({
      name: NAME,
      trigger: "fire-only",
      replaced: false,
      by: "team:lead",
    })
    expect(first).toEqual({
      name: NAME,
      trigger: "fire-only",
      replaced: true,
      by: "owner",
      changes: [{ setting: "max_runs", from: 14, to: 10 }],
    })
    expect(second.by).toBe("team:lead")
    expect(second.changes).toEqual([
      {
        setting: "prompt",
        from: DEF.prompt,
        to: `${"p".repeat(4000)}…`,
        from_chars: DEF.prompt.length,
        to_chars: 5000,
      },
      { setting: "run_usd", from: 5, to: 6 },
    ])
  })

  // GET /v1/jobs/{name} refuses a consumer token; History is open to it
  test("a prompt's text is the owner's to read: with a consumer token its length alone", async () => {
    await setJob(DEF)
    await edit({ prompt: "Secret.", max_runs: 10 })
    await owner("DELETE", `/v1/jobs/${NAME}`)
    const res = await as(t.consumer, "GET", "/v1/history?kind=job.*")
    expect(res.status).toBe(200)
    const text = JSON.stringify(res.body)
    expect(text).not.toContain("Secret.")
    expect(text).not.toContain(DEF.prompt)
    const [gone, changed] = res.body.history.map((h: any) => h.data)
    expect(changed.changes).toEqual([
      { setting: "prompt", from_chars: DEF.prompt.length, to_chars: 7 },
      { setting: "max_runs", from: 14, to: 10 },
    ])
    expect(gone.was).toMatchObject({ max_runs: 10, prompt_chars: 7 })
    expect(gone.was.prompt).toBeUndefined()
    // an agent's token opens no History
    expect((await as(lead, "GET", "/v1/history")).status).toBe(403)
    const [mine] = await history("job.deleted")
    expect(mine.was.prompt).toBe("Secret.")
  })

  test("job.deleted says who, and keeps the definition that went", async () => {
    await setJob(DEF)
    await owner("DELETE", `/v1/jobs/${NAME}`)
    await setJob({ ...DEF, name: "build" })
    await as(lead, "DELETE", "/v1/me/jobs/build")
    const [byAgent, byOwner] = await history("job.deleted")
    const { name: _, ...def } = DEF
    expect(byOwner).toEqual({
      name: NAME,
      by: "owner",
      was: { ...def, host: HOST, to: "team:lead" },
    })
    expect(byAgent).toMatchObject({ name: "team:lead:build", by: "team:lead" })
  })
})
