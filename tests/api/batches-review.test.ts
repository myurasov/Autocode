/*
 * Batches of runs, what the review before 1.8.0 found: the faults that it
 * proved, each with its test, and the behaviour that no test held.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import { textsOf } from "../../cli/src/batch.ts"
import { runMe } from "../../plugin/src/tools.ts"
import { Batches } from "../../server/src/batches.ts"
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
let sessions: Map<string, string>
let told: string[]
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
    }
  }
}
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
) =>
  as(token, "POST", `/v1/jobs/${encodeURIComponent(job)}/batch`, {
    texts,
    ...more,
  })
const texts = (n: number) =>
  Array.from({ length: n }, (_, i) => `variant ${i + 1}`)
const show = async (id: string) =>
  (await owner("GET", `/v1/batches/${id}`)).body.batch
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
      step: `${run}:${step}`,
      context: 1000,
    },
  ])
const turnEnds = async (id: string, n: number, reply = "ok") =>
  report(t, HOST, [
    {
      type: "turn.ended",
      session: sessions.get(await runOf(id, n)),
      outcome: "succeeded",
      reply,
    },
  ])
const fails = async (id: string, n: number) => {
  await spend(await runOf(id, n), 6, "over")
  await turnEnds(id, n)
}
const finish = async (run: string, result = "done") =>
  as(await sessionToken(t, HOST, sessions.get(run)!), "POST", "/v1/me/finish", {
    result,
  })
const inbox = async () => (await owner("GET", "/v1/inbox")).body.items

beforeEach(async () => {
  sessions = new Map()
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
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await owner("PUT", "/v1/jobs/build", JOB)
})
afterEach(() => t.stop())

test("1,000 texts of 4,000 characters are taken", async () => {
  const res = await start(Array(1000).fill("x".repeat(4000)))
  expect(res.status).toBe(201)
})

test("the ceiling holds though the last step of a run is counted after its finish", async () => {
  const id = (await start(texts(3), { usd: 6, at_once: 1 })).body.batch.id
  await passes(3)
  const one = await runOf(id, 1)
  await spend(one, 0.5, "a")
  const f = await finish(one)
  expect(f.status).toBe(200)
  await passes(2)
  await spend(one, 4, "b") // its last step: 4.5 of its 5
  await turnEnds(id, 1)
  await passes(4)
  const b = await show(id)
  // spent 4.5 + what run 2 may spend (5) must stay within 6
  expect({ spent: b.spent, working: b.working }).toEqual({
    spent: 4.5,
    working: 0,
  })
})

test("the end's notice has the whole cost", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  const one = await runOf(id, 1)
  await finish(one)
  await passes(1)
  await spend(one, 2, "only")
  await turnEnds(id, 1)
  await passes(3)
  expect(told.length).toBe(1)
  expect(told[0]).toContain("$2.00")
})

test("its starter unregistered, with the job that it set: the owner gets an alert", async () => {
  const set = await as(lead, "POST", "/v1/me/jobs", {
    ...JOB,
    name: "build",
    to: "team:lead",
  })
  expect(set.status).toBeLessThan(300)
  const id = (await start(texts(3), { at_once: 1 }, lead, "team:lead:build"))
    .body.batch.id
  await passes(3)
  await owner("DELETE", "/v1/agents/team:lead")
  await passes(3)
  expect((await show(id)).not_started).toBe(2)
  expect((await inbox()).map((i: any) => i.title).join()).toContain(id)
})

test("Stop All starts nothing new", async () => {
  const id = (await start(texts(8))).body.batch.id
  await passes(2)
  const was = (await show(id)).waiting
  await owner("POST", "/v1/stop-all")
  await passes(4)
  expect((await show(id)).waiting).toBe(was)
})

test("Stop All does not let a batch go on that waits for the daily cap", async () => {
  await owner("PATCH", "/v1/settings", { server: { "agent.daily_usd": 1 } })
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
  await owner("POST", "/v1/stop-all")
  await passes(3)
  expect(await counts(id)).toEqual([3, 0, 0])
})

test("a run cannot start a batch of its own job: each would wait for the other", async () => {
  await owner("PATCH", "/v1/jobs/build", { max_runs: 1 })
  const res = await as(lead, "POST", "/v1/jobs/build/run", { text: "chief" })
  await passes(3)
  const token = await sessionToken(t, HOST, sessions.get(res.body.run.id)!)
  const refused = await start(texts(2), {}, token)
  expect(refused.status).toBe(400)
  expect(refused.body.error.message).toContain("a batch of its own job")
})

test("the history trimmed while a batch works", async () => {
  await owner("PATCH", "/v1/settings", { server: { "server.history_days": 1 } })
  const id = (await start(texts(5), { at_once: 1, tell: "first 2" })).body.batch
    .id
  await passes(3)
  await turnEnds(id, 1)
  await passes(3)
  await turnEnds(id, 2)
  await passes(3)
  const first = told.length
  t.clock.advance(25 * 3600_000)
  await hello(t, HOST)
  t.server.maintenance()
  await passes(3)
  const b = await show(id)
  const states = b.runs.map((r: any) => r.state)
  const sum = b.waiting + b.working + b.over + b.not_started
  expect({ sum, first, states: states.slice(0, 2) }).toEqual({
    sum: 5,
    first: 1,
    states: ["succeeded", "succeeded"],
  })
})

test("a step's notice says how many lines it leaves out", async () => {
  await owner("PATCH", "/v1/jobs/build", { max_runs: 50, run_usd: null })
  const id = (
    await start(
      texts(520).map((x) => x.padEnd(60, ".")),
      { tell: "every 50%" },
    )
  ).body.batch.id
  const db = t.server.db
  for (let n = 1; n <= 260; n++) {
    db.query(
      "INSERT INTO runs (id, job, started_by, how, state, result, " +
        "started_at, ended_at, batch, batch_n) " +
        "VALUES (?, 'build', 'team:lead', 'agent', 'succeeded', ?, 1, 2, ?, ?)",
    ).run(`build:x.${n}`, "r".repeat(300), id, n)
    db.query("UPDATE batch_runs SET run_id = ? WHERE batch = ? AND n = ?").run(
      `build:x.${n}`,
      id,
      n,
    )
  }
  await passes(2)
  const text = told[0]!
  const lines = text.split("\n").filter((l) => l.includes(" | build:x."))
  expect(lines.length).toBeLessThan(260)
  expect(text).toContain("left out")
})

test("an agent named ...ceiling... at its daily cap: its batch waits", async () => {
  const boss = await registered(t, HOST, "ses_boss", "ceiling:boss")
  await owner("PATCH", "/v1/settings", { server: { "agent.daily_usd": 1 } })
  const session = "ses_boss"
  for (const event of [
    { type: "turn.started", session },
    { type: "cost", session, usd: 2, step: "l1", context: 1000 },
    { type: "turn.ended", session, outcome: "succeeded" },
  ])
    await report(t, HOST, [event])
  const id = (await start(texts(3), { usd: 50 }, boss)).body.batch.id
  await passes(3)
  expect((await show(id)).state).toBe("working")
})

test("a crash after a batch's end is written: its notice still comes", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  await turnEnds(id, 1)
  const deps = (record: () => void, out: string[]) => ({
    db: t.server.db,
    history: { record } as any,
    now: t.clock.now,
    log: () => {},
    jobs: {
      row: () => ({ max_runs: 1 }),
      active: () => [],
      billTo: () => "x",
    } as any,
    tell: (_to: string, subject: string) => void out.push(subject),
    alert: () => {},
  })
  const out: string[] = []
  try {
    new Batches(
      deps(() => {
        throw new Error("the process dies here")
      }, out),
    ).tick()
  } catch {}
  new Batches(deps(() => {}, out)).tick()
  expect(out).toEqual([`batch ${id} done`])
})

test("one batch's trouble does not keep the others from starting", async () => {
  const a = (await start(texts(3), { at_once: 1 })).body.batch.id
  await passes(3)
  t.server.db.run(`UPDATE batches SET started_by = 'gone:x' WHERE id = '${a}'`)
  const b = (await start(texts(2))).body.batch.id
  let begun = 0
  const it = new Batches({
    db: t.server.db,
    history: { record: () => {} } as any,
    now: t.clock.now,
    log: () => {},
    jobs: {
      row: () => ({ max_runs: 5, host_id: HOST }),
      active: () => [],
      billTo: () => "x",
      start: () => {
        begun++
        return { id: "r" }
      },
    } as any,
    tell: () => {},
    alert: () => {
      throw new Error("disk full")
    },
  })
  try {
    it.tick()
  } catch {}
  expect({ b: !!b, begun }).toEqual({ b: true, begun: 1 })
})

test("folder closed: no run starts, whose time limit would go by; after an hour the starter is told, once", async () => {
  t.server.db.run(`UPDATE hosts SET online = 0 WHERE id = '${HOST}'`)
  // (the starter's own session is on another host)
  await hello(t, "m:2")
  const chief = await registered(t, "m:2", "ses_far", "team:far")
  const id = (await start(texts(3), {}, chief)).body.batch.id
  const other = (await start(texts(3), {}, chief)).body.batch.id
  const far: string[] = []
  const minute = async () => {
    t.clock.advance(60_000)
    t.server.tick()
    for (const i of await instructions(t, "m:2")) {
      await ack(t, "m:2", i.id, { ok: true })
      if (i.type !== "inject") continue
      far.push(String(i.payload.text).split("\n")[0]!)
      const { session } = i.payload
      await report(t, "m:2", [{ type: "turn.started", session }])
      await report(t, "m:2", [
        { type: "turn.ended", session, outcome: "succeeded" },
      ])
    }
  }
  for (let i = 0; i < 58; i++) await minute()
  expect([...(await counts(id)), ...(await counts(other))]).toEqual([
    3, 0, 0, 3, 0, 0,
  ])
  expect(far).toEqual([])
  for (let i = 0; i < 70; i++) await minute()
  expect(far.join()).toContain(`batch ${id} waits for its folder`)
  expect(far.join().split(id).length).toBe(2)
  // open again: it goes on by itself
  await hello(t, HOST)
  await passes(4)
  expect((await counts(id))[1]).toBeGreaterThan(0)
})

test("a hold with tell=failed is one notice", async () => {
  const id = (await start(texts(9), { at_once: 5, tell: "failed" })).body.batch
    .id
  await passes(7)
  for (const n of [1, 2, 3, 4, 5]) await fails(id, n)
  await passes(1)
  await passes(4)
  const sent = t.server.db
    .query("SELECT subject FROM messages WHERE to_id = 'team:lead'")
    .all()
    .map((m: any) => m.subject.replace(id, "ID"))
  expect(sent.length, JSON.stringify(sent)).toBe(1)
})

test("the starter that waits for its batch does not expire", async () => {
  await owner("PATCH", "/v1/settings", {
    server: { "agent.expire_after": "1h" },
  })
  await owner("PATCH", "/v1/jobs/build", { timeout: "7d" })
  const id = (await start(texts(3), { at_once: 1 })).body.batch.id
  await passes(3)
  t.clock.advance(2 * 3600_000)
  await hello(t, HOST)
  t.server.maintenance()
  await passes(2)
  expect((await show(id)).state).toBe("working")
})

test("raising only the ceiling after max_runs was lowered (the web sends both)", async () => {
  const id = (await start(texts(3), { at_once: 8, usd: 50 })).body.batch.id
  await owner("PATCH", "/v1/jobs/build", { max_runs: 4 })
  const res = await owner("PATCH", `/v1/batches/${id}`, {
    at_once: 8,
    usd: 60,
  })
  expect(res.status).toBe(200)
})

test("null is no number: refused as max_runs refuses it", async () => {
  // what the CLI sends for --usd abc
  const res = await start(texts(2), JSON.parse(JSON.stringify({ usd: NaN })))
  expect(res.status).toBe(400)
})

test("job renamed with its agent while its batch works", async () => {
  await as(lead, "POST", "/v1/me/jobs", {
    ...JOB,
    name: "build",
    to: "team:lead",
  })
  const id = (await start(texts(3), { at_once: 1 }, lead, "team:lead:build"))
    .body.batch.id
  await passes(3)
  const r = await as(lead, "POST", "/v1/me/rename", { id: "team:chief" })
  expect(r.status).toBe(200)
  await turnEnds(id, 1)
  await passes(4)
  const b = await show(id)
  expect([b.job, b.waiting, b.working, b.over]).toEqual([
    "team:chief:build",
    1,
    1,
    1,
  ])
})

test("the owner's machine off for longer than the time limit: no text is used up", async () => {
  t.server.db.run(`UPDATE hosts SET online = 0 WHERE id = '${HOST}'`)
  const id = (await start(texts(8))).body.batch.id
  for (let i = 0; i < 6; i++) {
    t.clock.advance(3600_000)
    t.server.tick()
    t.clock.advance(1000)
    t.server.tick()
  }
  const b = await show(id)
  expect({ state: b.state, failed: b.failed }).toEqual({
    state: "working",
    failed: 0,
  })
})

test("a batch whose starter went, with nothing waiting: the alert does not say it was told", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  await owner("DELETE", "/v1/agents/team:lead")
  await fails(id, 1)
  await passes(3)
  const bodies = (await inbox()).map((i: any) => i.body).join()
  expect(bodies).not.toContain("team:lead started it and was told")
})

test("control characters of a result do not reach the table", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  await turnEnds(id, 1, "\u001b[2Jgone\u0007")
  await passes(3)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the point
  expect((await show(id)).runs[0].line).not.toMatch(/[\u0000-\u001f]/)
})

// What no test held.

const cancelRun = async (id: string, n: number) =>
  owner("POST", `/v1/runs/${encodeURIComponent(await runOf(id, n))}/cancel`)

test("the list: those that work first, then the newest", async () => {
  const ids: string[] = []
  for (let i = 0; i < 3; i++) {
    t.clock.advance(1000)
    ids.push((await start(texts(1))).body.batch.id)
  }
  await owner("POST", `/v1/batches/${ids[2]}/cancel`)
  const list = (await owner("GET", "/v1/batches")).body.batches
  expect(list.map((b: any) => b.id)).toEqual([ids[1], ids[0], ids[2]])
})

test("a cancelled run neither counts as failed nor breaks a row of failures", async () => {
  const id = (await start(texts(20), { at_once: 7 })).body.batch.id
  await passes(9)
  for (const n of [1, 2]) await fails(id, n)
  await cancelRun(id, 3)
  for (const n of [4, 5]) await fails(id, n)
  t.server.tick()
  expect((await show(id)).state).toBe("working")
  await fails(id, 6)
  t.server.tick()
  expect(await show(id)).toMatchObject({
    state: "held",
    reason: "5 runs failed in a row",
    waits: null,
  })
})

test("the ceiling: a working run past its cap counts whole; an exact fit starts; without caps, spent is spent", async () => {
  const id = (await start(texts(3), { usd: 11, at_once: 1 })).body.batch.id
  await passes(3)
  await spend(await runOf(id, 1), 7)
  await owner("PATCH", `/v1/batches/${id}`, { at_once: 2 })
  await passes(4)
  // 7 spent and not over: 5 more would make 12
  expect(await counts(id)).toEqual([2, 1, 0])
  await owner("PATCH", "/v1/jobs/build", { run_usd: 0.1 })
  const two = (await start(texts(4), { usd: 0.3 })).body.batch.id
  await passes(6)
  expect((await counts(two))[1]).toBe(3)
  await owner("PATCH", "/v1/jobs/build", { run_usd: null })
  const three = (await start(texts(3), { usd: 2, at_once: 1 })).body.batch.id
  await passes(3)
  await spend(await runOf(three, 1), 2)
  await turnEnds(three, 1)
  await passes(3)
  expect(await show(three)).toMatchObject({ state: "stopped", over: 1 })
  expect(told.at(-1)).toStartWith(`[autocode] batch ${three} stopped\n`)
})

test("the brake of one start a second is each job's own", async () => {
  await owner("PUT", "/v1/jobs/other", JOB)
  const a = (await start(texts(3))).body.batch.id
  const b = (await start(texts(3), {}, lead, "other")).body.batch.id
  t.clock.advance(1000)
  t.server.tick()
  expect([(await counts(a))[1], (await counts(b))[1]]).toEqual([1, 1])
})

test("its starter gone during the last run: nothing was left out, so no word of that", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  await owner("DELETE", "/v1/agents/team:lead")
  await passes(3)
  expect(await inbox()).toEqual([])
  await turnEnds(id, 1)
  await passes(3)
  expect((await show(id)).state).toBe("done")
})

test("an old batch goes with the history, its runs with it; one that works stays", async () => {
  await owner("PATCH", "/v1/settings", { server: { "server.history_days": 1 } })
  const old = (await start(texts(1))).body.batch.id
  const open = (await start(texts(2), { at_once: 1 })).body.batch.id
  await passes(4)
  await turnEnds(old, 1)
  await turnEnds(open, 1)
  await passes(3)
  t.clock.advance(25 * 3600_000)
  await hello(t, HOST)
  t.server.maintenance()
  const left = (await owner("GET", "/v1/batches")).body.batches
  expect(left.map((b: any) => b.id)).toEqual([open])
  const runs = t.server.db.query("SELECT batch FROM runs").all() as any[]
  expect(new Set(runs.map((r) => r.batch))).toEqual(new Set([open]))
  expect((await show(open)).runs[0].line).toBe("ok")
})

test("a run of a batch is stopped and its session kept or removed as any other's", async () => {
  await owner("PATCH", "/v1/jobs/build", {
    timeout: "10m",
    delete_session: true,
  })
  const id = (await start(texts(2))).body.batch.id
  await passes(4)
  const [one, two] = [await runOf(id, 1), await runOf(id, 2)]
  await turnEnds(id, 1)
  const removed = async () => {
    t.server.tick()
    const out = await instructions(t, HOST)
    for (const i of out) await ack(t, HOST, i.id, { ok: true })
    return out.map((i: any) => [i.type, i.payload.session])
  }
  expect(await removed()).toContainEqual(["remove", sessions.get(one)])
  t.clock.advance(11 * 60_000)
  await hello(t, HOST)
  expect(await removed()).toContainEqual(["interrupt", sessions.get(two)])
  const run = (await owner("GET", `/v1/runs/${encodeURIComponent(two)}`)).body
    .run
  expect(run).toMatchObject({ state: "failed", session_kept: true })
})

test("one that ends takes no change, and no second cancel but of what works", async () => {
  const id = (await start(texts(3), { at_once: 1 })).body.batch.id
  await passes(3)
  await owner("POST", `/v1/batches/${id}/cancel`)
  const again = (body: unknown) =>
    owner("POST", `/v1/batches/${id}/cancel`, body)
  expect((await again({})).status).toBe(409)
  expect(
    (await owner("PATCH", `/v1/batches/${id}`, { at_once: 2 })).status,
  ).toBe(409)
  const all = await again({ running: true })
  expect(all.body.batch).toMatchObject({ state: "cancelled", cancelled: 1 })
})

test("a line: the first one of the result that says something; none while the run works", async () => {
  const id = (await start(texts(2))).body.batch.id
  await passes(4)
  await turnEnds(id, 1, "\n\n  Score 0.9 \nmore")
  const line = async (n: number) => (await show(id)).runs[n - 1].line
  expect(await line(1)).toBe("Score 0.9")
  t.server.db.run("UPDATE runs SET result = 'So far.' WHERE batch_n = 2")
  expect(await line(2)).toBe("")
})

test("another agent's job: its cap holds the batch, and its pause", async () => {
  const boss = await registered(t, HOST, "ses_boss", "team:boss")
  await as(boss, "POST", "/v1/me/jobs", { ...JOB, name: "build", to: "owner" })
  await owner("POST", "/v1/agents/team%3Aboss/pause")
  const id = (await start(texts(2), {}, lead, "team:boss:build")).body.batch.id
  await passes(3)
  expect(await show(id)).toMatchObject({
    waiting: 2,
    waits: "team:boss is paused",
  })
  await owner("POST", "/v1/agents/team%3Aboss/resume")
  await passes(3)
  expect((await counts(id))[1]).toBe(2)
  // its status has it, though the runs bill to another agent
  const me = (await as(lead, "GET", "/v1/me")).body
  expect(me.batches.map((b: any) => b.id)).toEqual([id])
  expect(me.runs_started ?? []).toEqual([])
  const pays = (await as(boss, "GET", "/v1/me")).body.cost
  expect(pays).toMatchObject({ runs_today_count: 2, runs_today_batched: 2 })
  expect(pays.runs_today[0].batch).toBe(id)
})

test("Stop All holds the owner's batches too, Resume All lets them go on", async () => {
  const id = (await start(texts(4), { at_once: 1 }, t.admin)).body.batch.id
  await passes(2)
  await owner("POST", "/v1/stop-all")
  await turnEnds(id, 1)
  await passes(3)
  expect(await show(id)).toMatchObject({
    state: "held",
    waiting: 3,
    reason: "Stop All stopped everything",
  })
  await owner("POST", "/v1/resume-all")
  await passes(3)
  expect(await counts(id)).toEqual([2, 1, 1])
})

test("a next run that cannot start for good: the batch holds and says why, and nothing is half done", async () => {
  const id = (await start(texts(2))).body.batch.id
  t.server.db.run(
    "CREATE TRIGGER no_run BEFORE UPDATE OF run_id ON batch_runs " +
      "BEGIN SELECT RAISE(ABORT, 'no place'); END",
  )
  await passes(3)
  expect(await show(id)).toMatchObject({ state: "held", waiting: 2 })
  expect((await show(id)).reason).toContain("could not start: ")
  // (the run that was made with it is undone)
  expect(t.server.db.query("SELECT COUNT(*) AS n FROM runs").get()).toEqual({
    n: 0,
  })
  t.server.db.run("DROP TRIGGER no_run")
  await as(lead, "PATCH", `/v1/batches/${id}`, { go_on: true })
  await passes(3)
  expect((await counts(id))[1]).toBe(2)
})

// The second look, at the fixes.

const subjects = (to = "team:lead") =>
  (
    t.server.db
      .query("SELECT subject FROM messages WHERE to_id = ? ORDER BY rowid")
      .all(to) as any[]
  ).map((m) => m.subject.replace(/b_[0-9a-f]{8}/, "ID"))
const notice = async (id: string, n: number) =>
  report(t, HOST, [
    {
      type: "turn.started",
      session: sessions.get(await runOf(id, n)),
      by: "notice",
    },
  ])

test("a step is told once, though a session works on after its run's end", async () => {
  const id = (await start(texts(6), { at_once: 3, tell: "first 2" })).body.batch
    .id
  await passes(5)
  await turnEnds(id, 1)
  await turnEnds(id, 2)
  await passes(2)
  expect(subjects()).toEqual(["batch ID: 2 of 6 runs are over"])
  await notice(id, 1) // the end of a command that run 1 left at work
  await passes(2)
  const mid = await show(id)
  await turnEnds(id, 1)
  await passes(3)
  expect({ over: mid.over, sent: subjects() }).toEqual({
    over: 2,
    sent: ["batch ID: 2 of 6 runs are over"],
  })
})

test("a batch that is done has no run at work", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  await turnEnds(id, 1)
  await passes(2)
  await notice(id, 1)
  const b = await show(id)
  expect({ state: b.state, working: b.working, over: b.over }).toEqual({
    state: "done",
    working: 0,
    over: 1,
  })
})

test("a run that called finish between them breaks a row of failures", async () => {
  const id = (await start(texts(20), { at_once: 7 })).body.batch.id
  await passes(9)
  for (const n of [1, 2, 3, 4]) {
    await fails(id, n)
    t.clock.advance(10)
  }
  await finish(await runOf(id, 5))
  t.clock.advance(10)
  await fails(id, 6)
  t.clock.advance(10)
  t.server.tick()
  expect((await show(id)).state).toBe("working")
})

test("eight fail at once with tell=failed: each is told", async () => {
  const id = (await start(texts(20), { at_once: 8, tell: "failed" })).body.batch
    .id
  await passes(10)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await fails(id, n)
  await passes(4)
  const all = told.join("\n")
  const lines = [1, 2, 3, 4, 5, 6, 7, 8].filter((n) =>
    all.includes(`| variant ${n} |`),
  )
  expect(lines).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
})

test("the ceiling: the last step of a run stopped at its time limit", async () => {
  await owner("PATCH", "/v1/jobs/build", { timeout: "10m" })
  const id = (await start(texts(3), { usd: 6, at_once: 1 })).body.batch.id
  await passes(3)
  const one = await runOf(id, 1)
  await spend(one, 0.5, "a")
  t.clock.advance(10 * 60_000)
  await hello(t, HOST)
  await passes(1)
  await spend(one, 4, "b")
  await passes(1)
  await report(t, HOST, [
    { type: "turn.ended", session: sessions.get(one), outcome: "interrupted" },
  ])
  await passes(4)
  const b = await show(id)
  expect({ spent: b.spent, working: b.working }).toEqual({
    spent: 4.5,
    working: 0,
  })
})

test("a JSON list that lost its end is not taken as lines", () => {
  let got: unknown
  try {
    got = textsOf('[\n  "seed 1",\n  "seed 2"\n')
  } catch {
    got = "refused"
  }
  expect(got).toBe("refused")
})

test("a crash between the stop and its alert: the owner is still told", async () => {
  const id = (await start(texts(3), { at_once: 1 })).body.batch.id
  await passes(3)
  t.server.db.run(`UPDATE batches SET started_by = 'gone:x' WHERE id = '${id}'`)
  const alerts: string[] = []
  const it = (alert: (x: string) => void) =>
    new Batches({
      db: t.server.db,
      history: { record: () => {} } as any,
      now: t.clock.now,
      log: () => {},
      jobs: {
        row: () => ({ max_runs: 5, host_id: HOST }),
        active: () => [],
        billTo: () => "x",
      } as any,
      tell: () => {},
      alert,
    })
  it(() => {
    throw new Error("the process dies here")
  }).tick()
  it((x) => void alerts.push(x)).tick()
  expect(alerts.length).toBe(1)
})

test("held for failures before Stop All: Resume All leaves it; failures during it hold it after", async () => {
  const id = (await start(texts(20), { at_once: 6 }, t.admin)).body.batch.id
  await passes(8)
  for (const n of [1, 2, 3, 4, 5]) await fails(id, n)
  await passes(2)
  expect((await show(id)).state).toBe("held")
  await owner("POST", "/v1/stop-all")
  await owner("POST", "/v1/resume-all")
  await passes(3)
  expect((await show(id)).reason).toBe("5 runs failed in a row")
  await owner("PATCH", `/v1/batches/${id}`, { go_on: true })
  await passes(8)
  await owner("POST", "/v1/stop-all")
  const works = (await show(id)).runs.filter((r: any) => r.state === "running")
  for (const r of works.slice(0, 5)) await fails(id, r.n)
  await passes(2)
  expect((await show(id)).reason).toBe("Stop All stopped everything")
  await owner("POST", "/v1/resume-all")
  await passes(2)
  expect((await show(id)).reason).toBe("5 runs failed in a row")
})

test("Resume All, and Resume of the starter alone, let an agent's batch go on", async () => {
  for (const path of ["/v1/resume-all", "/v1/agents/team%3Alead/resume"]) {
    const id = (await start(texts(4), { at_once: 4 })).body.batch.id
    await owner("POST", "/v1/stop-all")
    await passes(2)
    expect((await show(id)).working).toBe(0)
    await owner("POST", path)
    await passes(2)
    expect((await show(id)).working).toBeGreaterThan(0)
    await owner("POST", `/v1/batches/${id}/cancel`, { running: true })
    await owner("POST", "/v1/resume-all")
    await passes(2)
  }
})

test("a run of A starts a batch of B, whose run starts one of A: no wait for ever", async () => {
  await owner("PATCH", "/v1/jobs/build", { max_runs: 1 })
  await owner("PUT", "/v1/jobs/part", { ...JOB, max_runs: 1 })
  const a = await as(lead, "POST", "/v1/jobs/build/run", { text: "chief" })
  await passes(3)
  const tokenOf = (run: string) => sessionToken(t, HOST, sessions.get(run)!)
  const b = await start(texts(1), {}, await tokenOf(a.body.run.id), "part")
  await passes(3)
  const sub = await runOf(b.body.batch.id, 1)
  const c = await start(texts(1), {}, await tokenOf(sub))
  expect(c.status).toBe(400)
  expect(c.body.error.message).toContain("a job whose run waits for it")
})

test("its ceiling reached while the folder is closed: it ends", async () => {
  const id = (await start(texts(3), { usd: 5, at_once: 1 })).body.batch.id
  await passes(3)
  await spend(await runOf(id, 1), 4.5)
  await turnEnds(id, 1)
  t.server.db.run(`UPDATE hosts SET online = 0 WHERE id = '${HOST}'`)
  for (let i = 0; i < 180; i++) {
    t.clock.advance(60_000)
    t.server.tick()
  }
  expect((await show(id)).state).toBe("stopped")
  // paused, the same
  await hello(t, HOST)
  const two = (await start(texts(3), { usd: 5, at_once: 1 })).body.batch.id
  await passes(3)
  await spend(await runOf(two, 1), 4.5)
  await owner("POST", "/v1/agents/team%3Alead/pause")
  await turnEnds(two, 1)
  await passes(3)
  expect((await show(two)).state).toBe("stopped")
})

test("the runs of today of an agent without batches", async () => {
  const db = t.server.db
  for (let n = 1; n <= 230; n++)
    db.query(
      "INSERT INTO runs (id, job, started_by, how, bill_to, state, " +
        "started_at, ended_at) VALUES (?, 'build', 'team:lead', 'agent', " +
        "'team:lead', ?, ?, ?)",
    ).run(
      `build:x.${n}`,
      n <= 2 ? "running" : "succeeded",
      t.clock.t - 1000 + n,
      n <= 2 ? null : t.clock.t,
    )
  const cost = (await as(lead, "GET", "/v1/me")).body.cost
  expect({
    n: cost.runs_today.length,
    count: cost.runs_today_count,
    batched: cost.runs_today_batched,
    first: cost.runs_today.slice(0, 3).map((r: any) => r.id),
  }).toEqual({
    n: 200,
    count: 230,
    batched: 0,
    first: ["build:x.2", "build:x.1", "build:x.230"],
  })
  const ask = async (method: string, path: string, body?: any) =>
    (await as(lead, method, path, body)).body
  const text = await runMe({ action: "status" } as any, ask as any)
  const of = text
    .split("\n")
    .filter((l) => /Your runs today|more: auto/.test(l))
  expect(of[0]).toBe("Your runs today: 230, $0.00.")
  const shown = text
    .split("\n")
    .filter((l) => l.startsWith("- build:x.")).length
  expect(of[1]).toContain(`and ${230 - shown} more`)
})

test("a last turn that never ends holds the next run and the end for ten minutes, not longer", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  await finish(await runOf(id, 1))
  for (let i = 0; i < 9; i++) {
    t.clock.advance(60_000)
    t.server.tick()
  }
  expect((await show(id)).state).toBe("working")
  t.clock.advance(61_000)
  t.server.tick()
  expect((await show(id)).state).toBe("done")
})

test("what fails at every end does not start runs again and again, nor repeat its notice", async () => {
  const id = (await start(texts(1))).body.batch.id
  await passes(3)
  await turnEnds(id, 1)
  t.server.db.run(
    "CREATE TRIGGER no_end BEFORE INSERT ON history WHEN NEW.kind = " +
      "'batch.ended' BEGIN SELECT RAISE(ABORT, 'full'); END",
  )
  await passes(5)
  t.server.db.run("DROP TRIGGER no_end")
  await passes(3)
  expect(subjects()).toEqual(["batch ID done"])
})

// What no test held of the fixes.

test("null is none in a change, and no number in a start", async () => {
  expect((await start(texts(1), { at_once: null })).status).toBe(400)
  const id = (await start(texts(3), { at_once: 1, usd: 50 })).body.batch.id
  const res = await owner("PATCH", `/v1/batches/${id}`, {
    at_once: null,
    usd: null,
  })
  expect(res.body.batch).toMatchObject({ at_once: null, usd: null })
})

test("the starter's own pause holds it, also when another agent pays", async () => {
  const boss = await registered(t, HOST, "ses_boss", "team:boss")
  await as(boss, "POST", "/v1/me/jobs", { ...JOB, name: "build", to: "owner" })
  const id = (await start(texts(2), {}, lead, "team:boss:build")).body.batch.id
  await owner("POST", "/v1/agents/team%3Alead/pause")
  await passes(3)
  expect(await show(id)).toMatchObject({
    waiting: 2,
    waits: "team:lead is paused",
  })
})

test("Stop All and Resume All leave a hold for failures alone: no second notice", async () => {
  const id = (await start(texts(20), { at_once: 5 }, t.admin)).body.batch.id
  await passes(7)
  for (const n of [1, 2, 3, 4, 5]) await fails(id, n)
  await passes(2)
  const holds = async () =>
    (await owner("GET", "/v1/inbox?all=1")).body.items.filter((i: any) =>
      i.title.includes("holds"),
    ).length
  expect(await holds()).toBe(1)
  await owner("POST", "/v1/stop-all")
  await passes(2)
  expect((await show(id)).reason).toBe("5 runs failed in a row")
  await owner("POST", "/v1/resume-all")
  await passes(3)
  expect((await show(id)).state).toBe("held")
  expect(await holds()).toBe(1)
})

test("closed again after it was open: an hour from then on", async () => {
  const id = (await start(texts(3), { at_once: 1 }, t.admin)).body.batch.id
  const closed = async (minutes: number) => {
    t.server.db.run(`UPDATE hosts SET online = 0 WHERE id = '${HOST}'`)
    for (let i = 0; i < minutes; i++) {
      t.clock.advance(60_000)
      t.server.tick()
    }
  }
  const told = async () =>
    (await inbox()).filter((i: any) => i.title.includes("waits for its folder"))
      .length
  await closed(50)
  await hello(t, HOST)
  await passes(3)
  await turnEnds(id, 1)
  await closed(50)
  expect(await told()).toBe(0)
  await closed(12)
  expect(await told()).toBe(1)
})

test("a hold that a step reaches too is one notice", async () => {
  const id = (await start(texts(9), { at_once: 5, tell: "first 5" })).body.batch
    .id
  await passes(7)
  for (const n of [1, 2, 3, 4, 5]) await fails(id, n)
  await passes(4)
  expect(subjects()).toEqual(["batch ID holds: 5 failed in a row"])
})

test("a step has no line of a run whose last turn goes on: the next one has it", async () => {
  const id = (await start(texts(9), { at_once: 4, tell: "every 2" })).body.batch
    .id
  await passes(6)
  await finish(await runOf(id, 1))
  await turnEnds(id, 2)
  await turnEnds(id, 3)
  await passes(2)
  expect(told.length).toBe(1)
  expect(told[0]).not.toContain("| variant 1 |")
  await turnEnds(id, 1)
  await turnEnds(id, 4)
  await passes(2)
  expect(told.length).toBe(2)
  expect(told[1]).toContain("| variant 1 |")
})

test("a run alone comes before two hundred of a batch in the status", async () => {
  const alone = await as(lead, "POST", "/v1/jobs/build/run", { text: "alone" })
  const db = t.server.db
  for (let n = 1; n <= 230; n++)
    db.query(
      "INSERT INTO runs (id, job, started_by, how, bill_to, state, " +
        "started_at, batch, batch_n) VALUES (?, 'build', 'team:lead', " +
        "'agent', 'team:lead', 'running', ?, 'b_x', ?)",
    ).run(`build:b.${n}`, t.clock.now() + n, n)
  const { cost } = (await as(lead, "GET", "/v1/me")).body
  expect(cost.runs_today[0].id).toBe(alone.body.run.id)
  expect([cost.runs_today_count, cost.runs_today_batched]).toEqual([231, 230])
})

test("only a batch's start takes a body of so many bytes", async () => {
  const res = await as(lead, "POST", "/v1/messages", {
    to: "team:lead",
    text: "x".repeat(3_000_000),
  })
  expect(res.status).toBe(413)
})

test("an agent lists the batches of its own job by the job's short name", async () => {
  await as(lead, "POST", "/v1/me/jobs", { ...JOB, name: "mine", to: "owner" })
  const id = (await start(texts(1), {}, lead, "team:lead:mine")).body.batch.id
  await start(texts(1))
  const list = (await as(lead, "GET", "/v1/batches?job=mine")).body.batches
  expect(list.map((b: any) => b.id)).toEqual([id])
})

test("a batch waits for a closed folder and has it loaded; a pass that fails says so in the log", async () => {
  const id = (await start(texts(2))).body.batch.id
  const loads: string[] = []
  const lines: string[] = []
  const it = (row: () => any) =>
    new Batches({
      db: t.server.db,
      history: { record: () => {} } as any,
      now: t.clock.now,
      log: (line) => void lines.push(line),
      jobs: {
        row,
        active: () => [],
        billTo: () => "x",
        load: (job: string) => void loads.push(job),
      } as any,
      tell: () => {},
      alert: () => {},
    })
  it(() => ({ max_runs: 5, host_id: "gone" })).tick()
  expect(loads).toEqual(["build"])
  it(() => {
    throw new Error("disk full")
  }).tick()
  expect(lines).toEqual([`batch ${id}: disk full`])
})
