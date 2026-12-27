/*
 * A run keeps its prompt (1.4.0; the owner, 2026-12-05: "for each job and
 * run show its prompt"). The prompt a run's session is sent is put together
 * when it is sent: the job's prompt as it is then, the starter's added
 * text, and the closing line. Before 1.4.0 it was kept nowhere: once the
 * job was changed, nobody could say what an earlier run had been told. Now
 * the run keeps the text whole, and GET /v1/runs/{id} gives one run with
 * it; the list of runs does not carry it.
 */
import { Database } from "bun:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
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

// The instructions sent on a tick, acked; a spawn answered with a session.
let spawned = 0
async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out)
    await ack(
      t,
      HOST,
      i.id,
      i.type === "spawn" ? { session: `ses_run${++spawned}` } : { ok: true },
    )
  return out
}
// A run through to its prompted session: the prompt it was sent.
async function prompted(): Promise<string> {
  expect((await sent()).some((i) => i.type === "spawn")).toBe(true)
  const prompt = (await sent()).find((i) => i.type === "inject")
  expect(prompt).toBeDefined()
  return prompt.payload.text
}
const run = async (id: string) =>
  owner("GET", `/v1/runs/${encodeURIComponent(id)}`)

beforeEach(async () => {
  spawned = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  expect((await owner("PUT", "/v1/jobs/mail", JOB)).status).toBe(201)
})
afterEach(() => t.stop())

describe("a run keeps its prompt", () => {
  test("the prompt as it was sent: the job's, the starter's text, the closing line; whole after the job is changed", async () => {
    const started = await as(lead, "POST", "/v1/jobs/mail/run", {
      text: "Only the unread ones.\nAnd be brief.",
    })
    expect(started.status).toBe(201)
    const id = started.body.run.id
    // not yet sent: the run has none
    expect((await run(id)).body.run).toMatchObject({ id, prompt: null })
    const text = await prompted()
    expect(text).toBe(
      "Summarize today's mail in five lines.\n\n" +
        "Added by agent team:lead:\n> Only the unread ones.\n> " +
        "And be brief.\n\n" +
        `— You are the run ${id} of job mail, started by Autocode. End it ` +
        "with autocode_me action=finish result=<your result>; the result " +
        "goes to team:lead. Its time limit is 1h: at 2026-10-28 13:00 UTC " +
        "it is stopped, whatever it does then, and counts as failed. " +
        "Autocode tells you as the time runs out.",
    )
    const got = await run(id)
    expect(got.status).toBe(200)
    expect(got.body.run).toMatchObject({
      id,
      job: "mail",
      by: "team:lead",
      state: "running",
      text: "Only the unread ones.\nAnd be brief.",
      prompt: text,
    })
    // the job is given another prompt: the run still says what it was told
    await owner("PUT", "/v1/jobs/mail", { ...JOB, prompt: "Count the mail." })
    expect((await run(id)).body.run.prompt).toBe(text)
    // and after it ended
    const token = await sessionToken(t, HOST, "ses_run1")
    expect(
      (await as(token, "POST", "/v1/me/finish", { result: "Three." })).status,
    ).toBe(200)
    expect((await run(id)).body.run).toMatchObject({
      state: "succeeded",
      result: "Three.",
      prompt: text,
    })
    // the next run (a run's ID has its minute) is told the job's new prompt
    t.clock.advance(61_000)
    const next = await owner("POST", "/v1/jobs/mail/run")
    expect(next.status).toBe(201)
    const second = await prompted()
    expect(second).toStartWith("Count the mail.\n\n— You are the run ")
    expect((await run(next.body.run.id)).body.run.prompt).toBe(second)
  })

  test("the list of runs does not carry prompts; a job's view has the job's", async () => {
    await owner("POST", "/v1/jobs/mail/run")
    await prompted()
    const list = (await owner("GET", "/v1/runs")).body.runs
    expect(list.length).toBe(1)
    expect("prompt" in list[0]).toBe(false)
    expect(
      "prompt" in (await owner("GET", "/v1/runs?job=mail")).body.runs[0],
    ).toBe(false)
    expect((await owner("GET", "/v1/jobs")).body.jobs[0].prompt).toBe(
      JOB.prompt,
    )
  })

  test("a run that is not there: 404; only the owner reads a run", async () => {
    const none = await run("mail:2020-01-01T00:00")
    expect(none.status).toBe(404)
    expect(none.body.error.code).toBe("no_run")
    const made = await owner("POST", "/v1/jobs/mail/run")
    const id = encodeURIComponent(made.body.run.id)
    expect((await as(lead, "GET", `/v1/runs/${id}`)).status).toBe(403)
    expect((await call(t.url, "", "GET", `/v1/runs/${id}`)).status).toBe(401)
  })

  test("a run from before 1.4.0 says it has none", async () => {
    const made = await owner("POST", "/v1/jobs/mail/run")
    await prompted()
    const id = made.body.run.id
    // as a run of an older server is after the upgrade: no prompt kept
    const db = new Database(join(t.dataDir, "autocode.db"))
    db.query("UPDATE runs SET prompt = NULL WHERE id = ?").run(id)
    db.close()
    expect((await run(id)).body.run).toMatchObject({ id, prompt: null })
  })
})
