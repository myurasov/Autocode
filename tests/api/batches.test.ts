/*
 * Batches of runs (spec, Spawned Agents: batches of runs; 1.8.0; the owner,
 * 2026-12-27: "a", to "Build three features for Autocode: kept messages,
 * reply deadline, batches of runs?"). Whoever wanted 198 runs of a job
 * started each one itself, and every result was a prompt of its own. A batch
 * is a list of texts for one job: the next run starts as one ends, and its
 * starter is told once, with a table. The plugin is played over its channel.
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
  prompt: "Build one variant.",
  trigger: "fire-only",
  to: "owner",
  max_runs: 10,
  run_usd: 5,
  delete_session: false,
}

// The sessions of the runs, by the run's ID; what the lead was prompted
// with; the first prompt of each run.
let sessions: Map<string, string>
let told: string[]
let prompts: Map<string, string>

// One pass of the server, played as the plugin does.
async function pass() {
  t.server.tick()
  for (const i of await instructions(t, HOST)) {
    if (i.type === "spawn") {
      const session = `ses_run${sessions.size + 1}`
      sessions.set(i.payload.run, session)
      await ack(t, HOST, i.id, { session })
      continue
    }
    await ack(t, HOST, i.id, { ok: true })
    if (i.type !== "inject") continue
    const { session, text } = i.payload
    await report(t, HOST, [{ type: "turn.started", session }])
    if (session === "ses_lead") {
      told.push(String(text))
      await report(t, HOST, [
        { type: "turn.ended", session, outcome: "succeeded" },
      ])
    } else
      for (const [run, of] of sessions)
        if (of === session && !prompts.has(run)) prompts.set(run, String(text))
  }
}
// A second a pass: until nothing more starts by itself.
async function passes(n = 12) {
  for (let i = 0; i < n; i++) {
    t.clock.advance(1000)
    await pass()
  }
}
const start = (
  texts: unknown,
  more: Record<string, unknown> = {},
  token = lead,
  job = "build",
) => as(token, "POST", `/v1/jobs/${job}/batch`, { texts, ...more })
const texts = (n: number) =>
  Array.from({ length: n }, (_, i) => `variant ${i + 1}`)
const show = async (id: string) =>
  (await owner("GET", `/v1/batches/${id}`)).body.batch
// How many of a batch's runs wait, work and are over.
const counts = async (id: string) => {
  const b = await show(id)
  return [b.waiting, b.working, b.over]
}
const runOf = async (id: string, n: number) =>
  (await show(id)).runs[n - 1].run as string
const spend = (run: string, usd: number, step = "s1") =>
  report(t, HOST, [
    {
      type: "cost",
      session: sessions.get(run),
      usd,
      // (a step counts once, by its ID)
      step: `${run}:${step}`,
      context: 1000,
    },
  ])
// Run n of a batch ends with a reply; or fails, past its cap.
async function ends(id: string, n: number, reply = `Score 0.${n}\nmore`) {
  await report(t, HOST, [
    {
      type: "turn.ended",
      session: sessions.get(await runOf(id, n)),
      outcome: "succeeded",
      reply,
    },
  ])
}
async function fails(id: string, n: number) {
  await spend(await runOf(id, n), 6, "over")
  await ends(id, n)
}
const inbox = async () => (await owner("GET", "/v1/inbox")).body.items
const heads = () => told.map((x) => x.split("\n")[0])

beforeEach(async () => {
  sessions = new Map()
  prompts = new Map()
  told = []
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
  await owner("PUT", "/v1/jobs/build", JOB)
})
afterEach(() => t.stop())

describe("a batch of runs", () => {
  test("starts its texts in order, at most at_once at a time, the next as one ends", async () => {
    const res = await start(texts(5), { at_once: 2 })
    expect(res.status).toBe(201)
    const id = res.body.batch.id
    expect(id).toMatch(/^b_[0-9a-f]{8}$/)
    expect(res.body.batch).toMatchObject({
      job: "build",
      started_by: "team:lead",
      state: "working",
      total: 5,
      at_once: 2,
      usd: null,
    })
    await passes(5)
    expect(await counts(id)).toEqual([3, 2, 0])
    expect(prompts.get(await runOf(id, 1))).toContain(
      "Added by agent team:lead:\n> variant 1\n",
    )
    expect(prompts.get(await runOf(id, 2))).toContain("> variant 2\n")
    await ends(id, 1)
    await passes(3)
    expect(await counts(id)).toEqual([2, 2, 1])
    expect(prompts.get(await runOf(id, 3))).toContain("> variant 3\n")
    // nobody was told of the one that ended
    expect(told).toEqual([])
    expect(await inbox()).toEqual([])
  })

  test("one run starts a second at most; the job's max_runs holds for all its runs, the older batch goes first", async () => {
    await owner("PATCH", "/v1/jobs/build", { max_runs: 3 })
    await as(other, "POST", "/v1/jobs/build/run", { text: "alone" })
    const a = (await start(texts(3))).body.batch.id
    const b = (await start(texts(3))).body.batch.id
    t.clock.advance(1000)
    await pass()
    expect((await counts(a))[1]).toBe(1)
    await passes()
    expect(await counts(a)).toEqual([1, 2, 0])
    expect(await counts(b)).toEqual([3, 0, 0])
    expect((await show(b)).waits).toBe(
      "the job has 3 runs at work, its most (max_runs 3)",
    )
    await ends(a, 1)
    await ends(a, 2)
    await passes()
    expect(await counts(a)).toEqual([0, 1, 2])
    expect((await counts(b))[1]).toBe(1)
  })

  test("a job with one run at a time: the next starts at once, not a minute later", async () => {
    await owner("PATCH", "/v1/jobs/build", { max_runs: 1 })
    const id = (await start(texts(3))).body.batch.id
    await passes(3)
    await ends(id, 1)
    await passes(3)
    expect(await counts(id)).toEqual([1, 1, 1])
  })

  test("the run knows that it is one of a batch, and who reads the first line of its result", async () => {
    const id = (await start(texts(2))).body.batch.id
    await passes(3)
    const prompt = prompts.get(await runOf(id, 2))!
    expect(prompt).toContain(`It is run 2 of 2 of the batch ${id}`)
    expect(prompt).toContain("the first line of your result")
    expect(prompt).not.toContain("the result goes to team:lead")
  })

  test("one notice at the end, with a table: number, run, state, cost, text, the first line of the result", async () => {
    const id = (await start(texts(3), { at_once: 3 })).body.batch.id
    await passes(5)
    await spend(await runOf(id, 1), 1.25)
    await ends(id, 1)
    await fails(id, 2)
    await passes(3)
    expect(told).toEqual([])
    await as(
      lead,
      "POST",
      `/v1/runs/${encodeURIComponent(await runOf(id, 3))}/cancel`,
      { text: "not needed" },
    )
    await passes(3)
    expect(told.length).toBe(1)
    expect(heads()[0]).toBe(`[autocode] batch ${id} done`)
    const text = told[0]!
    expect(text).toContain(`[autocode] batch ${id} done\n`)
    expect(text).toContain(
      "3 runs of the job build: 1 succeeded, 1 failed, 1 cancelled. $7.25",
    )
    const [one, two, three] = [
      await runOf(id, 1),
      await runOf(id, 2),
      await runOf(id, 3),
    ]
    expect(text).toContain(
      `\n1 | ${one} | succeeded | $1.25 | variant 1 | Score 0.1\n`,
    )
    expect(text).toContain(
      `\n2 | ${two} | failed | $6.00 | variant 2 | run cap ($6.00 of $5.00)\n`,
    )
    expect(text).toContain(
      `\n3 | ${three} | cancelled | $0.00 | variant 3 | by team:lead: not needed\n`,
    )
    expect(text).toContain(`autocode_me action=batch id=${id} n=1`)
    expect(text).not.toContain("\nmore")
    expect((await show(id)).state).toBe("done")
    // one alert to the owner for all that failed, none for each
    const items = await inbox()
    expect(items.map((i: any) => i.title)).toEqual([
      `Batch ${id} of the job build: 1 of 3 runs failed`,
    ])
    await passes()
    expect(told.length).toBe(1)
  })

  test("the owner's batch ends in the Inbox, once", async () => {
    const id = (await start(texts(1), {}, t.admin)).body.batch.id
    await passes(3)
    await fails(id, 1)
    await passes(3)
    const items = await inbox()
    expect(items.map((i: any) => i.title)).toEqual([`Batch ${id} done`])
    expect(items[0].body).toContain("1 run of the job build: 1 failed.")
  })

  test("a table that does not fit: what failed first, and how many lines are left out", async () => {
    await owner("PATCH", "/v1/jobs/build", { max_runs: 50, run_usd: null })
    const id = (await start(texts(260).map((x) => x.padEnd(60, ".")))).body
      .batch.id
    // (played in the database: 260 sessions would take a while)
    const db = t.server.db
    for (let n = 1; n <= 260; n++) {
      db.query(
        "INSERT INTO runs (id, job, started_by, how, state, reason, result, " +
          "started_at, ended_at, batch, batch_n) " +
          "VALUES (?, 'build', 'team:lead', 'agent', ?, ?, ?, 1, 2, ?, ?)",
      ).run(
        `build:x.${n}`,
        n === 250 ? "failed" : "succeeded",
        n === 250 ? "time limit (1h)" : null,
        "r".repeat(300),
        id,
        n,
      )
      db.query(
        "UPDATE batch_runs SET run_id = ? WHERE batch = ? AND n = ?",
      ).run(`build:x.${n}`, id, n)
    }
    await passes(2)
    const text = told[0]!
    expect(text.length).toBeLessThan(24_000)
    const lines = text.split("\n").filter((l) => l.includes(" | build:x."))
    expect(lines[0]).toContain("250 | build:x.250 | failed")
    expect(lines[0]).toContain(
      `| ${"variant 250".padEnd(39, ".")}… | time limit`,
    )
    expect(lines[1]).toContain(`| ${"r".repeat(119)}…`)
    expect(text).toContain(`(${260 - lines.length} lines left out`)
  })
})

describe("notices before the end", () => {
  test("tell: the first two, then each 50%; what one pass reaches is one notice, with the lines since the last", async () => {
    const id = (await start(texts(8), { tell: "first 2, every 50%" })).body
      .batch.id
    await passes()
    await ends(id, 1)
    await passes(3)
    expect(told).toEqual([])
    await ends(id, 2)
    await passes(3)
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`[autocode] batch ${id}: 2 of 8 runs are over\n`)
    expect(told[0]).toContain("\n1 | ")
    expect(told[0]).toContain("\n2 | ")
    await ends(id, 3)
    await ends(id, 4)
    await passes(3)
    expect(told.length).toBe(2)
    expect(told[1]).toContain("4 of 8 runs are over")
    expect(told[1]).not.toContain("\n2 | ")
    expect(told[1]).toContain("\n3 | ")
    for (const n of [5, 6, 7, 8]) await ends(id, n)
    await passes(3)
    expect(told.length).toBe(3)
    expect(told[2]).toContain(`[autocode] batch ${id} done\n`)
    expect(told[2]).toContain("\n1 | ")
  })

  test("tell: every 3 runs; failed: each failed run at once", async () => {
    const id = (await start(texts(7), { tell: "every 3, failed" })).body.batch
      .id
    await passes()
    await ends(id, 1)
    await fails(id, 2)
    await passes(3)
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`[autocode] batch ${id}: run 2 failed\n`)
    expect(told[0]).toContain("\n2 | ")
    expect(told[0]).not.toContain("\n1 | ")
    await ends(id, 3)
    await passes(3)
    expect(told.length).toBe(2)
    expect(told[1]).toContain("3 of 7 runs are over")
    expect(told[1]).toContain("\n1 | ")
    expect(told[1]).not.toContain("\n2 | ")
  })

  test("what tell takes, and what it refuses", async () => {
    for (const [tell, says] of [
      ["every 10", "every 10"],
      [" First 4 ,  every 25 % ", "first 4, every 25%"],
      ["failed", "failed"],
      ["", null],
      ["end", null],
    ] as const)
      expect((await start(["x"], { tell })).body.batch.tell, String(tell)).toBe(
        says,
      )
    for (const tell of ["sometimes", "every 0", "every 0%", "first", 4])
      expect((await start(["x"], { tell })).status, String(tell)).toBe(400)
  })
})

describe("a batch's ceiling", () => {
  test("the next run starts only if its cap fits beside what the working ones may spend; none is stopped", async () => {
    const res = await start(texts(6), { usd: 16 })
    const id = res.body.batch.id
    await passes()
    // three may spend $5 each: a fourth does not fit
    expect(await counts(id)).toEqual([3, 3, 0])
    expect((await show(id)).waits).toBe(
      "the next run's cap ($5.00) does not fit in its ceiling of $16.00 now",
    )
    // cheap ones make room
    await spend(await runOf(id, 1), 0.5)
    await ends(id, 1)
    await passes(3)
    expect(await counts(id)).toEqual([2, 3, 1])
    await spend(await runOf(id, 2), 4.5)
    await ends(id, 2)
    await passes(3)
    // 5.0 spent, two may take 10: one more would make 20
    expect(await counts(id)).toEqual([2, 2, 2])
    await spend(await runOf(id, 3), 4.5)
    await ends(id, 3)
    await spend(await runOf(id, 4), 4.5)
    await ends(id, 4)
    await passes(3)
    // 14 spent, nothing works, the next does not fit: over
    expect(await show(id)).toMatchObject({
      state: "stopped",
      // (1.8.2: through 1.8.1 "is reached", with $2.00 of it left)
      reason:
        "its ceiling of $16.00 has no room for another run of up to $5.00 " +
        "($14.00 spent)",
      over: 4,
      not_started: 2,
    })
    expect(told.length).toBe(1)
    expect(told[0]).toContain("2 were not started: its ceiling of $16.00")
  })

  test("all of it spent: it is reached, for a job with a cap too", async () => {
    const id = (await start(texts(3), { usd: 5 })).body.batch.id
    await passes(3)
    await spend(await runOf(id, 1), 5)
    await ends(id, 1)
    await passes(3)
    expect((await show(id)).reason).toBe(
      "its ceiling of $5.00 is reached ($5.00 spent)",
    )
  })

  test("raised while it waits, it goes on; less than one run's cap is refused", async () => {
    expect((await start(texts(2), { usd: 4 })).body.error.message).toContain(
      "less than one run of the job may spend ($5.00)",
    )
    const id = (await start(texts(3), { usd: 5 })).body.batch.id
    await passes()
    expect(await counts(id)).toEqual([2, 1, 0])
    const res = await as(lead, "PATCH", `/v1/batches/${id}`, { usd: 15 })
    expect(res.body.batch.usd).toBe(15)
    await passes()
    expect(await counts(id)).toEqual([0, 3, 0])
  })

  test("a job without a cap for each run: runs start while less than the ceiling is spent", async () => {
    await owner("PATCH", "/v1/jobs/build", { run_usd: null })
    const res = await start(texts(4), { usd: 3, at_once: 2 })
    const id = res.body.batch.id
    expect(res.body.note).toContain("may be passed")
    await passes()
    await spend(await runOf(id, 1), 3.5)
    await ends(id, 1)
    await passes()
    expect(await counts(id)).toEqual([2, 1, 1])
    await ends(id, 2)
    await passes(3)
    expect((await show(id)).state).toBe("stopped")
  })
})

describe("a batch that holds itself, waits or is changed", () => {
  test("five failed runs in a row: no new one starts, its starter is told; go_on lets it go on", async () => {
    const id = (await start(texts(12), { at_once: 3 })).body.batch.id
    await passes(5)
    await fails(id, 1)
    await ends(id, 2)
    for (const n of [3, 4, 5, 6]) {
      await passes(4)
      await fails(id, n)
    }
    await passes(4)
    expect(told).toEqual([])
    expect((await show(id)).state).toBe("working")
    await fails(id, 7)
    await passes(4)
    expect((await show(id)).state).toBe("held")
    expect(await counts(id)).toEqual([3, 2, 7])
    expect(told.length).toBe(1)
    expect(told[0]).toContain(
      `[autocode] batch ${id} holds: 5 failed in a row\n`,
    )
    expect(told[0]).toContain("go_on=true")
    await as(lead, "PATCH", `/v1/batches/${id}`, { go_on: true })
    await passes(4)
    expect(await counts(id)).toEqual([2, 3, 7])
    expect((await show(id)).state).toBe("working")
    expect(told.length).toBe(1)
  })

  test("a failure of the last ones holds nothing: it is just over", async () => {
    const id = (await start(texts(5))).body.batch.id
    await passes()
    for (const n of [1, 2, 3, 4, 5]) await fails(id, n)
    await passes(3)
    expect((await show(id)).state).toBe("done")
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`[autocode] batch ${id} done\n`)
  })

  test("it waits while its starter is paused by its daily cap, and while the job's folder is not open", async () => {
    const cap = (usd: unknown) =>
      owner("PATCH", "/v1/settings", { server: { "agent.daily_usd": usd } })
    await cap(1)
    const session = "ses_lead"
    for (const event of [
      { type: "turn.started", session },
      { type: "cost", session, usd: 2, step: "l1", context: 1000 },
      { type: "turn.ended", session, outcome: "succeeded" },
    ])
      await report(t, HOST, [event])
    const id = (await start(texts(3))).body.batch.id
    await passes(3)
    expect(await counts(id)).toEqual([3, 0, 0])
    expect((await show(id)).waits).toBe("team:lead is at its daily cap")
    await cap("off")
    t.server.db.run(`UPDATE hosts SET online = 0 WHERE id = '${HOST}'`)
    for (let i = 0; i < 4; i++) {
      t.clock.advance(1000)
      t.server.tick()
    }
    expect(await counts(id)).toEqual([3, 0, 0])
    expect((await show(id)).waits).toBe(
      "the job's folder is not open in OpenCode",
    )
  })

  test("at_once changed while it works: a lower one stops nothing", async () => {
    const id = (await start(texts(6), { at_once: 1 })).body.batch.id
    await passes(4)
    expect((await counts(id))[1]).toBe(1)
    await as(lead, "PATCH", `/v1/batches/${id}`, { at_once: 3 })
    await passes(4)
    expect((await counts(id))[1]).toBe(3)
    const res = await as(lead, "PATCH", `/v1/batches/${id}`, {
      at_once: 1,
      tell: "failed",
    })
    expect(res.body.batch).toMatchObject({ at_once: 1, tell: "failed" })
    await passes(4)
    expect((await counts(id))[1]).toBe(3)
    await ends(id, 1)
    await passes(4)
    expect((await counts(id))[1]).toBe(2)
  })

  test("the job set again: the runs that start later take it; the job deleted: the rest never starts", async () => {
    const id = (await start(texts(4), { at_once: 1 })).body.batch.id
    await passes(3)
    await owner("PATCH", "/v1/jobs/build", { prompt: "Build it anew." })
    await ends(id, 1)
    await passes(3)
    expect(prompts.get(await runOf(id, 2))).toStartWith("Build it anew.")
    await owner("DELETE", "/v1/jobs/build")
    await passes(3)
    expect(await counts(id)).toEqual([0, 1, 1])
    await ends(id, 2)
    await passes(3)
    expect(await show(id)).toMatchObject({
      state: "stopped",
      reason: "its job was deleted",
      not_started: 2,
    })
    expect(told.length).toBe(1)
  })
})

describe("cancelling a batch", () => {
  const cancel = (id: string, body: unknown, token = lead) =>
    as(token, "POST", `/v1/batches/${id}/cancel`, body)

  test("what has not started never does; what works goes on, and the notice comes when it is over", async () => {
    const id = (await start(texts(4), { at_once: 2 })).body.batch.id
    await passes(4)
    const res = await cancel(id, { text: "wrong list" })
    expect(res.body.batch).toMatchObject({
      state: "ending",
      reason: "cancelled by team:lead: wrong list",
      not_started: 2,
      working: 2,
    })
    await ends(id, 1)
    await passes(3)
    expect(told).toEqual([])
    expect(await counts(id)).toEqual([0, 1, 1])
    await ends(id, 2)
    await passes(3)
    expect((await show(id)).state).toBe("cancelled")
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`[autocode] batch ${id} cancelled\n`)
    expect(told[0]).toContain("2 were not started")
    // over is over
    expect((await cancel(id, { text: "again" })).status).toBe(409)
  })

  test("with running, those that work are cancelled too: over at once, and who did it is not told", async () => {
    const id = (await start(texts(4), { at_once: 2 })).body.batch.id
    await passes(4)
    const res = await cancel(id, { text: "stop", running: true })
    expect(res.body.batch).toMatchObject({ state: "cancelled", working: 0 })
    await passes(3)
    expect(told).toEqual([])
    // the owner's cancel is told
    const two = (await start(texts(2))).body.batch.id
    await passes(4)
    await cancel(two, { running: true }, t.admin)
    await passes(3)
    expect(told.length).toBe(1)
    expect(told[0]).toContain(`[autocode] batch ${two} cancelled\n`)
    expect(told[0]).toContain("cancelled by the owner")
  })

  test("an agent says why, and cancels only its own", async () => {
    const id = (await start(texts(2))).body.batch.id
    expect((await cancel(id, {})).status).toBe(400)
    expect((await cancel(id, { text: "no" }, other)).status).toBe(404)
    expect((await as(other, "GET", `/v1/batches/${id}`)).status).toBe(404)
    expect(
      (await as(other, "PATCH", `/v1/batches/${id}`, { at_once: 1 })).status,
    ).toBe(404)
    expect((await as(other, "GET", "/v1/batches")).body.batches).toEqual([])
    expect((await as(lead, "GET", "/v1/batches")).body.batches.length).toBe(1)
    expect((await owner("GET", "/v1/batches")).body.batches.length).toBe(1)
  })

  test("its starter unregistered: the rest never starts, and the owner is told", async () => {
    const id = (await start(texts(3), { at_once: 1 })).body.batch.id
    await passes(3)
    await owner("DELETE", "/v1/agents/team:lead")
    await passes(3)
    const batch = (await owner("GET", `/v1/batches/${id}`)).body.batch
    expect(batch).toMatchObject({
      state: "ending",
      reason: "its starter team:lead is not registered any more",
      not_started: 2,
    })
    expect((await inbox()).map((i: any) => i.title)).toContain(
      `Batch ${id} of the job build stopped: 2 of 3 runs were not started`,
    )
  })
})

describe("a batch, seen and kept", () => {
  test("one run's text and result, whole; a run ended before its batch keeps them", async () => {
    const id = (await start(texts(2))).body.batch.id
    await passes(4)
    await ends(id, 1, "Score 0.9\nand the long rest")
    const res = await as(lead, "GET", `/v1/batches/${id}/runs/1`)
    expect(res.body.run).toMatchObject({
      n: 1,
      state: "succeeded",
      text: "variant 1",
      result: "Score 0.9\nand the long rest",
    })
    expect(
      (await as(lead, "GET", `/v1/batches/${id}/runs/2`)).body.run,
    ).toMatchObject({
      n: 2,
      state: "running",
      result: null,
    })
    expect((await as(lead, "GET", `/v1/batches/${id}/runs/3`)).status).toBe(404)
  })

  test("its starter's status lists the batch in place of its runs", async () => {
    const id = (await start(texts(3), { at_once: 2, usd: 40 })).body.batch.id
    await passes(4)
    const me = (await as(lead, "GET", "/v1/me")).body
    expect(me.batches).toMatchObject([
      { id, job: "build", total: 3, waiting: 1, working: 2, over: 0, usd: 40 },
    ])
    expect(me.batches[0].runs).toBeUndefined()
    expect(me.runs_started ?? []).toEqual([])
    await as(lead, "POST", `/v1/batches/${id}/cancel`, {
      text: "x",
      running: true,
    })
    expect((await as(lead, "GET", "/v1/me")).body.batches).toBeUndefined()
  })

  test("a run whose batch works is not over when its turn ends", async () => {
    const res = await as(lead, "POST", "/v1/jobs/build/run", { text: "chief" })
    await passes(3)
    const chief = sessions.get(res.body.run.id)!
    const token = await sessionToken(t, HOST, chief)
    await owner("PUT", "/v1/jobs/part", JOB)
    const id = (await start(texts(1), {}, token, "part")).body.batch.id
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: chief,
        outcome: "succeeded",
        reply: "I wait.",
      },
    ])
    await passes(3)
    const state = async () =>
      (await owner("GET", `/v1/runs/${encodeURIComponent(res.body.run.id)}`))
        .body.run.state
    expect(await state()).toBe("running")
    const run = (await owner("GET", `/v1/batches/${id}`)).body.batch.runs[0].run
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: sessions.get(run),
        outcome: "succeeded",
        reply: "Part done.",
      },
    ])
    await passes(3)
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: chief,
        outcome: "succeeded",
        reply: "All done.",
      },
    ])
    await passes(2)
    expect(await state()).toBe("succeeded")
  })

  test("its starter renamed: the batch and its notice come along", async () => {
    const id = (await start(texts(1))).body.batch.id
    await passes(3)
    await as(lead, "POST", "/v1/me/rename", { id: "team:chief" })
    expect((await show(id)).started_by).toBe("team:chief")
    await ends(id, 1)
    await passes(3)
    expect(told.at(-1)).toContain(`[autocode] batch ${id} done\n`)
  })

  test("what a start takes, and what it refuses", async () => {
    for (const [body, says] of [
      [{ texts: [] }, "texts is a list of 1 to 1000 texts"],
      [{ texts: "x" }, "texts is a list of 1 to 1000 texts"],
      [{ texts: Array(1001).fill("x") }, "texts is a list of 1 to 1000 texts"],
      [{ texts: ["a", " "] }, "text 2 is empty"],
      [{ texts: ["a", 3] }, "text 2 is not a text"],
      [
        { texts: ["a", "b".repeat(4001)] },
        "text 2 has 4001 characters, at most 4000",
      ],
      [{ texts: ["a"], at_once: 0 }, "at_once is a whole number from 1 to 50"],
      [
        { texts: ["a"], at_once: 11 },
        "the job build runs at most 10 at a time",
      ],
      [{ texts: ["a"], usd: 0 }, "usd is an amount in dollars above 0"],
      [{ texts: ["a"], more: 1 }, "unknown field more"],
    ] as const) {
      const res = await as(lead, "POST", "/v1/jobs/build/batch", body)
      expect(res.status, says).toBe(400)
      expect(res.body.error.message, says).toContain(says)
    }
    expect((await start(["a"], {}, lead, "nope")).status).toBe(404)
    // a job may have up to 50 runs at a time
    expect(
      (await owner("PATCH", "/v1/jobs/build", { max_runs: 50 })).status,
    ).toBe(200)
    expect(
      (await owner("PATCH", "/v1/jobs/build", { max_runs: 51 })).status,
    ).toBe(400)
  })
})
