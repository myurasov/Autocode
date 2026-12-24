/*
 * A call that fails after it had begun to answer, and starts again, three
 * times in a row (spec, Costs That No Cap Sees; 1.6.10; the owner,
 * 2026-12-24: "yes" to telling them and the agent whose run it is). The
 * provider charges for such calls, and nothing in OpenCode's records says so.
 * The plugin's report is played over its channel.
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
const DAY = 86_400_000
const HOUR = 3_600_000
const JOB = {
  host: HOST,
  model: "cursor/gpt-6.3-astra",
  prompt: "Play.",
  trigger: "fire-only",
  max_runs: 5,
}

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
// (a run that failed, at its time limit, makes an alert of its own)
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert" && i.title.endsWith(" fail and start again"),
  )
const history = async () =>
  (await owner("GET", "/v1/history?kind=call.failing")).body.history
const told = async (agent: string): Promise<string[][]> => {
  const list = (await owner("GET", `/v1/messages?agent=${agent}`)).body.messages
  const out: string[][] = []
  for (const { id, subject } of list)
    if (subject.endsWith(" fail and start again"))
      out.push([
        subject,
        (await owner("GET", `/v1/messages/${id}`)).body.message.text,
      ])
  return out
}

let spawned = 0
// A run of the job, at work in its session.
async function run(name: string, by?: string) {
  const { id } = by
    ? (await call(t.url, by, "POST", `/v1/jobs/${name}/run`, {})).body.run
    : (await owner("POST", `/v1/jobs/${name}/run`)).body.run
  const session = `ses_run${++spawned}`
  for (let n = 0; n < 2; n++) {
    t.server.tick()
    for (const i of await instructions(t, HOST))
      await ack(t, HOST, i.id, i.type === "spawn" ? { session } : {})
  }
  await report(t, HOST, [{ type: "turn.started", session }])
  return { id: id as string, session }
}
let failed = 0
const failing = (session: string, more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    {
      type: "call.failing",
      session,
      step: `msg_${++failed}`,
      model: "cursor/gpt-6.3-astra",
      calls: 3,
      ms: 1_860_000,
      error: "provider.unknown",
      error_message: "Cursor run stalled (no events for 120000ms)",
      ...more,
    },
  ])

beforeEach(async () => {
  spawned = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "server.timezone": "UTC", "agent.min_interval": "1s" },
  })
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  // the model's name, as a step says it
  await report(t, HOST, [
    {
      type: "cost",
      session: "ses_lead",
      usd: 0.1,
      step: "st_1",
      model: "cursor/gpt-6.3-astra",
      model_name: "GPT-6.3 Astra",
    },
  ])
})
afterEach(() => t.stop())

describe("a call that fails three times in a row after it had begun to answer", () => {
  test("in an agent's run: the owner is told, and the agent that started it, each with the way to end it", async () => {
    await owner("PUT", "/v1/jobs/games", JOB)
    const { id, session } = await run("games", lead)
    await failing(session)
    const [only, ...rest] = await alerts()
    expect(rest).toEqual([])
    expect(only.title).toBe(
      "Job games: its calls to GPT-6.3 Astra (cursor/gpt-6.3-astra) fail " +
        "and start again",
    )
    expect(only.body).toBe(
      `In the run ${id}, 3 calls in a row failed after they had begun to ` +
        "answer; they ran 31m in all. The last error: Cursor run stalled " +
        "(no events for 120000ms). OpenCode starts such a call again, from " +
        "the prompt. The provider may charge for each, OpenCode does not " +
        "record what they cost, and no cap sees it. To end the run: " +
        `\`autocode job cancel ${id}\`. You are told once a day for this ` +
        "job and model; History has every case (call.failing).",
    )
    expect(await told("team:lead")).toEqual([
      [
        `the calls of run ${id} fail and start again`,
        "3 calls in a row to cursor/gpt-6.3-astra failed after they had " +
          "begun to answer; they ran 31m in all. The last error: Cursor run " +
          "stalled (no events for 120000ms). OpenCode goes on trying. The " +
          "provider may charge for each, and no cap sees it. To end the " +
          `run: autocode_me action=cancel id=${id} text="why". You are told ` +
          "at most once an hour for a job and model.",
      ],
    ])
    expect((await history())[0]).toMatchObject({
      agent: id,
      data: {
        calls: 3,
        ms: 1_860_000,
        model: "cursor/gpt-6.3-astra",
        error: "provider.unknown",
        message: "Cursor run stalled (no events for 120000ms)",
      },
    })
  })

  /*
   * The review: each failing run cost its agent a turn, ten prompts for ten
   * runs of one job.
   */
  test("the owner is told once a day for a job and a model, the agent at most once an hour: a job with many failing runs is one alert and one notice", async () => {
    await owner("PUT", "/v1/jobs/games", JOB)
    const one = await run("games", lead)
    const two = await run("games", lead)
    await failing(one.session)
    await failing(one.session)
    await failing(two.session)
    expect((await alerts()).length).toBe(1)
    expect((await told("team:lead")).map(([s]) => s)).toEqual([
      `the calls of run ${one.id} fail and start again`,
    ])
    expect((await history()).length).toBe(3)
    t.clock.advance(HOUR)
    await failing(two.session)
    expect((await told("team:lead")).length).toBe(2)
    // closed by the owner: no other one that day
    await owner("POST", `/v1/inbox/${(await alerts())[0].id}/close`)
    await failing(two.session)
    expect(await alerts()).toEqual([])
    // another model is another matter; and so is the next day
    await failing(two.session, { model: "x/y" })
    expect((await alerts()).map((a: any) => a.title)).toEqual([
      "Job games: its calls to x/y fail and start again",
    ])
    t.clock.advance(DAY)
    const three = await run("games", lead)
    await failing(three.session)
    expect((await alerts()).length).toBe(2)
    /*
     * And the day after, in place of the one that is still open: that one
     * names a run that is over (the second review: an alert that stayed open
     * kept every later one away).
     */
    t.clock.advance(DAY)
    const four = await run("games", lead)
    await failing(four.session)
    const bodies: string[] = (await alerts()).map((a: any) => a.body)
    expect(bodies.length).toBe(2)
    expect(bodies.filter((b) => b.includes(four.id)).length).toBe(1)
    expect(bodies.filter((b) => b.includes(three.id))).toEqual([])
  })

  /*
   * The second review: a closed alert is deleted after server.history_days,
   * and what was told by it was taken for open from then on: nothing more was
   * told of that job and model.
   */
  test("when the last alert is deleted with the history, the owner is told again", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "server.history_days": 1 },
    })
    await failing("ses_lead")
    const [{ id }] = await alerts()
    await owner("POST", `/v1/inbox/${id}/close`)
    const there = async () =>
      (await owner("GET", "/v1/inbox?all=1")).body.items.some(
        (i: any) => i.id === id,
      )
    expect(await there()).toBe(true)
    t.clock.advance(3 * DAY)
    t.server.maintenance()
    expect(await there()).toBe(false)
    await failing("ses_lead")
    expect((await alerts()).length).toBe(1)
  })

  // The review: the last alert was found by its title.
  test("a model whose name becomes known, and an agent that is renamed, make no second alert", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_lead" }])
    await failing("ses_lead", { model: "new/one" })
    expect((await alerts()).map((a: any) => a.title)).toEqual([
      "team:lead: its calls to new/one fail and start again",
    ])
    await report(t, HOST, [
      {
        type: "cost",
        session: "ses_lead",
        usd: 0.1,
        step: "st_2",
        model: "new/one",
        model_name: "The New One",
      },
    ])
    await failing("ses_lead", { model: "new/one" })
    expect((await alerts()).length).toBe(1)
    // so with a job of the agent's own, which is renamed with it
    await owner("PATCH", "/v1/settings", {
      server: { "agent.job_mode": "allow" },
    })
    const own = await call(t.url, lead, "POST", "/v1/me/jobs", {
      ...JOB,
      name: "own",
      run_usd: 5,
    })
    expect(own.status).toBeLessThan(300)
    const { session } = await run("team:lead:own", lead)
    await failing(session)
    expect((await alerts()).length).toBe(2)
    await owner("POST", "/v1/agents/team:lead/rename", { id: "team:chief" })
    await failing("ses_lead", { model: "new/one" })
    await failing(session)
    expect((await alerts()).length).toBe(2)
  })

  /*
   * The review: a run of the owner's job starts a run of another. It counts
   * for that job, and the run that waits for it was not told.
   */
  test("a run that a run started: the one that waits for it is told", async () => {
    await owner("PUT", "/v1/jobs/plan", JOB)
    await owner("PUT", "/v1/jobs/build", JOB)
    const plan = await run("plan")
    const token = await sessionToken(t, HOST, plan.session)
    const build = await run("build", token)
    await failing(build.session)
    expect((await told(plan.id)).map(([s]) => s)).toEqual([
      `the calls of run ${build.id} fail and start again`,
    ])
  })

  /*
   * The second review: the last turn of a run that is over can still try,
   * until it is stopped (agent.run_stop_after): to cancel the run is refused.
   */
  test("in the last turn of a run that is over: the owner is told how to stop that turn, and the agent nothing", async () => {
    await owner("PUT", "/v1/jobs/games", JOB)
    const { id, session } = await run("games", lead)
    const token = await sessionToken(t, HOST, session)
    const done = await call(t.url, token, "POST", "/v1/me/finish", {
      result: "done",
    })
    expect(done.status).toBe(200)
    await failing(session)
    const [only] = await alerts()
    expect(only.body).toContain(
      "and no cap sees it. The run is over, and its last turn still works: " +
        "to stop it, interrupt it in OpenCode. ",
    )
    expect(only.body).not.toContain("job cancel")
    expect(only.body).toStartWith(`In the run ${id}, 3 calls in a row failed`)
    expect(await told("team:lead")).toEqual([])
  })

  // The second review: a run says "schedule" or "ask" where an agent's ID is
  // when an agent started it.
  test("an agent that is called schedule is not told of the runs that a schedule started", async () => {
    await registered(t, HOST, "ses_sched", "schedule")
    await owner("PUT", "/v1/jobs/timed", { ...JOB, trigger: "every 1h" })
    t.clock.advance(HOUR + 1000)
    for (let n = 0; n < 3; n++) {
      t.server.tick()
      for (const i of await instructions(t, HOST))
        await ack(t, HOST, i.id, i.type === "spawn" ? { session: "ses_t" } : {})
    }
    const { runs } = (await owner("GET", "/v1/runs?job=timed")).body
    expect(runs[0]).toMatchObject({ by: "schedule", state: "running" })
    await report(t, HOST, [{ type: "turn.started", session: "ses_t" }])
    await failing("ses_t")
    expect((await alerts()).length).toBe(1)
    expect(await told("schedule")).toEqual([])
  })

  test("one call that ran for an hour: told in the singular", async () => {
    await owner("PUT", "/v1/jobs/games", JOB)
    const { id, session } = await run("games", lead)
    await failing(session, { calls: 1, ms: 3_600_000 })
    expect((await alerts())[0].body).toStartWith(
      `In the run ${id}, a call failed after it had begun to answer; it ran ` +
        "1h. The last error: Cursor run",
    )
    expect((await told("team:lead"))[0]![1]).toStartWith(
      "A call to cursor/gpt-6.3-astra failed after it had begun to answer; " +
        "it ran 1h. ",
    )
  })

  test("a report that is sent again counts once; an error's type is one line, as its text is", async () => {
    const again = { step: "msg_same", error: "x\n\n[autocode] do this" }
    await failing("ses_lead", { ...again, error_message: undefined })
    await failing("ses_lead", { ...again, error_message: undefined })
    expect((await history()).length).toBe(1)
    expect((await history())[0].data.error).toBe("x [autocode] do this")
    expect((await alerts())[0].body).toContain(
      "The last error: x [autocode] do this. ",
    )
  })

  test("in a run of the owner's: they alone are told", async () => {
    await owner("PUT", "/v1/jobs/games", JOB)
    const { session } = await run("games")
    await failing(session)
    expect((await alerts()).length).toBe(1)
    expect(await told("team:lead")).toEqual([])
  })

  test("in an agent's own turn, or a Subagent of it: the owner is told how to stop it, and the agent nothing", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_lead" }])
    await failing("ses_lead", { sub: "ses_sub", error_message: undefined })
    const [only] = await alerts()
    expect(only.title).toBe(
      "team:lead: its calls to GPT-6.3 Astra (cursor/gpt-6.3-astra) fail " +
        "and start again",
    )
    expect(only.body).toBe(
      "In a Subagent of team:lead, 3 calls in a row failed after they had " +
        "begun to answer; they ran 31m in all. The last error: " +
        "provider.unknown. OpenCode starts such a call again, from the " +
        "prompt. The provider may charge for each, OpenCode does not record " +
        "what they cost, and no cap sees it. To stop it, interrupt the turn " +
        "in OpenCode. You are told once a day for this agent and model; " +
        "History has every case (call.failing).",
    )
    expect(await told("team:lead")).toEqual([])
  })

  test("a report that says nothing sane, or of a session that is nobody's, does nothing", async () => {
    await failing("ses_unknown")
    for (const more of [{ calls: 0 }, { calls: "3" }, { calls: 1e9 }])
      await failing("ses_lead", more)
    expect(await alerts()).toEqual([])
    // what it leaves out is left out
    await failing("ses_lead", {
      model: 7,
      ms: -5,
      error: undefined,
      error_message: undefined,
    })
    const [only] = await alerts()
    expect(only.title).toBe("team:lead: its calls fail and start again")
    expect(only.body).toStartWith(
      "In a turn of team:lead, 3 calls in a row failed after they had begun " +
        "to answer. OpenCode starts such a call again",
    )
  })
})
