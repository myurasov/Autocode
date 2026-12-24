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

  test("nothing differs: nobody is asked", async () => {
    const res = await setJob(DEF)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ state: "set", changed: [] })
    expect(await approval()).toBeUndefined()
  })

  test("the owner's edit refuses nothing here: the approval says it, and the owner decides", async () => {
    await edit({ max_runs: 10 })
    const res = await setJob({ max_runs: 14 })
    expect(res.status).toBe(202)
    expect((await approval()).text).toContain(
      "- runs at a time: 14 (it has 10 now)",
    )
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
    expect(text).toContain(
      "autocode_me action=job_show job=review shows it whole.",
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

  test("in mode ask it is checked before the owner is asked", async () => {
    await mode("ask")
    const res = await withModels(setJob(DEF))
    expect(res.status).toBe(409)
    expect((await owner("GET", "/v1/inbox")).body.items).toEqual([])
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
