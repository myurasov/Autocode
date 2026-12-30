/*
 * Three points from the runs of December 29 and 30 (1.8.3; the owner,
 * 2026-12-30: "a"): a run's token ends with the run; finish is refused once
 * while a batch of the run is not over; a run without Autocode's tools (on
 * Cursor's models) can say that it failed. The plugin is played over its
 * channel.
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
const MIN = 60_000
const NOW = { plugin: { version: "1.8.3" } }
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
  to: "team:lead",
  max_runs: 10,
  run_usd: 5,
  delete_session: false,
}
let sessions: Map<string, string>
// every instruction that the plugin got, and the prompts of each session
let got: { type: string; payload: any }[]
let read: { session: string; text: string }[]
async function pass() {
  t.server.tick()
  for (const i of await instructions(t, HOST)) {
    got.push({ type: i.type, payload: i.payload })
    if (i.type === "spawn") {
      const session = `ses_run${sessions.size + 1}`
      sessions.set(i.payload.run, session)
      await ack(t, HOST, i.id, { session })
      continue
    }
    await ack(t, HOST, i.id, { ok: true })
    if (i.type !== "inject") continue
    const { session, text } = i.payload
    read.push({ session, text: String(text) })
    await report(t, HOST, [{ type: "turn.started", session }])
    if (session === "ses_lead") await ends(session, "Noted.")
  }
}
async function passes(n = 3) {
  for (let i = 0; i < n; i++) {
    t.clock.advance(1000)
    await pass()
  }
}
const ends = (session: string, reply?: string, outcome = "succeeded") =>
  report(t, HOST, [{ type: "turn.ended", session, outcome, reply }])
const run = async (id: string) =>
  (await owner("GET", `/v1/runs/${encodeURIComponent(id)}`)).body.run
const inbox = async () => (await owner("GET", "/v1/inbox")).body.items
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history
const setJob = async (more: Record<string, unknown> = {}, name = "build") =>
  expect(
    (await owner("PUT", `/v1/jobs/${name}`, { ...JOB, ...more })).status,
  ).toBeLessThan(300)
// A run at work, started by the lead; its ID and its session.
async function begin(job = "build") {
  const res = await as(lead, "POST", `/v1/jobs/${job}/run`, {})
  expect(res.status).toBe(201)
  await passes()
  const id = res.body.run.id as string
  return { id, session: sessions.get(id)! }
}
const finish = (token: string, body: unknown) =>
  as(token, "POST", "/v1/me/finish", body)
const spend = (session: string, usd: number, step = "s1") =>
  report(t, HOST, [
    { type: "cost", session, usd, step: `${session}:${step}`, context: 1000 },
  ])

beforeEach(async () => {
  sessions = new Map()
  got = []
  read = []
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s", "agent.job_mode": "allow" },
  })
  await hello(t, HOST, NOW)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await setJob()
})
afterEach(() => t.stop())

describe("a run's token ends with the run", () => {
  const alive = async (token: string) =>
    (await as(token, "GET", "/v1/me")).status !== 401
  // the plugin is told to forget its copy
  const forgets = () =>
    got
      .filter((i) => i.type === "registration" && i.payload.ended)
      .map((i) => i.payload)
  const gone = (session: string) => ({ session, agent: null, ended: true })

  test("finish: it lives as long as the last turn runs, and is dead after it, in a kept session too", async () => {
    const { session } = await begin()
    const token = await sessionToken(t, HOST, session)
    expect((await finish(token, { result: "ok" })).status).toBe(200)
    // a tool that is called now is still told why nothing works any more
    expect(
      (await as(token, "POST", "/v1/me/compact", {})).body.error.code,
    ).toBe("run_ended")
    await passes(1)
    expect(forgets()).toEqual([])
    await ends(session, "bye")
    expect(await alive(token)).toBe(false)
    await passes(1)
    expect(forgets()).toEqual([gone(session)])
    // whoever types there later gets a new one, and keeps it
    const later = await sessionToken(t, HOST, session)
    await report(t, HOST, [{ type: "turn.started", session, typed: true }])
    await ends(session, "hello")
    await passes(2)
    expect(await alive(later)).toBe(true)
    expect(forgets().length).toBe(1)
  })

  test("a run that ends with its last reply, and one that failed: at once", async () => {
    const a = await begin()
    const one = await sessionToken(t, HOST, a.session)
    await ends(a.session, "All done.")
    expect((await run(a.id)).state).toBe("succeeded")
    expect(await alive(one)).toBe(false)
    const b = await begin()
    const two = await sessionToken(t, HOST, b.session)
    await spend(b.session, 9)
    await ends(b.session, "Too much.")
    expect((await run(b.id)).state).toBe("failed")
    expect(await alive(two)).toBe(false)
    await passes(1)
    expect(forgets()).toEqual([gone(a.session), gone(b.session)])
  })

  test("a session that is deleted: dead before it is gone", async () => {
    await setJob({ delete_session: true })
    const { session } = await begin()
    const token = await sessionToken(t, HOST, session)
    await ends(session, "All done.")
    expect(await alive(token)).toBe(false)
    await passes(1)
    expect(got.filter((i) => i.type === "remove").length).toBe(1)
  })

  test("cancelled at work: when the interrupted turn is over", async () => {
    const { id, session } = await begin()
    const token = await sessionToken(t, HOST, session)
    await owner("POST", `/v1/runs/${encodeURIComponent(id)}/cancel`, {})
    expect(await alive(token)).toBe(true)
    await ends(session, undefined, "interrupted")
    expect(await alive(token)).toBe(false)
  })

  test("the session is another agent's by then: its token stays", async () => {
    const { session } = await begin()
    const token = await sessionToken(t, HOST, session)
    await finish(token, { result: "ok" })
    expect(
      (await owner("POST", "/v1/agents", { id: "team:kept", session })).status,
    ).toBe(201)
    await ends(session, "bye")
    expect((await as(token, "GET", "/v1/me")).body.agent.id).toBe("team:kept")
    await passes(1)
    expect(forgets()).toEqual([])
  })

  test("a run that does not hold its session any more: whoever goes on there keeps the token", async () => {
    const { id, session } = await begin()
    await ends(session)
    await owner("DELETE", `/v1/agents/${encodeURIComponent(id)}`)
    const theirs = await sessionToken(t, HOST, session)
    expect(
      (await owner("POST", `/v1/runs/${encodeURIComponent(id)}/cancel`, {}))
        .status,
    ).toBe(200)
    expect((await run(id)).state).toBe("cancelled")
    expect(await alive(theirs)).toBe(true)
    await passes(1)
    expect(forgets()).toEqual([])
  })

  test("an un-registration that is no run's end says nothing of an end", async () => {
    await registered(t, HOST, "ses_other", "team:other")
    await passes(1)
    await owner("DELETE", "/v1/agents/team%3Aother")
    await passes(1)
    expect(
      got.filter((i) => i.type === "registration" && !i.payload.agent),
    ).toEqual([
      { type: "registration", payload: { session: "ses_other", agent: null } },
    ])
  })

  test("the server starts again in a run's last turn: the token lives until that turn ends", async () => {
    const { session } = await begin()
    const token = await sessionToken(t, HOST, session)
    await finish(token, { result: "ok" })
    const { dataDir, clock } = t
    await t.server.stop()
    t = await testServer({ dataDir, clock })
    await hello(t, HOST, { ...NOW, active: [session] })
    expect(
      (await as(token, "POST", "/v1/me/compact", {})).body.error.code,
    ).toBe("run_ended")
    await ends(session, "bye")
    expect(await alive(token)).toBe(false)
  })

  test("the first start after the update ends those of the runs before it; not where somebody typed, nor an agent's", async () => {
    const tokens: string[] = []
    const all: string[] = []
    for (let i = 0; i < 4; i++) {
      const { session } = await begin()
      all.push(session)
      tokens.push(await sessionToken(t, HOST, session))
      await ends(session, "done")
    }
    // (made after the run's end: somebody's who looks at the session)
    t.clock.advance(1000)
    const looks = await sessionToken(t, HOST, all[3]!)
    await report(t, HOST, [
      { type: "turn.started", session: all[1], typed: true },
    ])
    await ends(all[1]!, "hi")
    await owner("POST", "/v1/agents", { id: "team:kept", session: all[2] })
    const mine = await sessionToken(t, HOST, "ses_lead")
    await passes(2)
    // (as 1.8.2 left them: alive in the sessions of ended runs)
    const before = () => {
      t.server.db.query("UPDATE tokens SET revoked_at = NULL").run()
      t.server.db.query("DELETE FROM server WHERE key = 'run_tokens'").run()
    }
    before()
    const { dataDir, clock } = t
    await t.server.stop()
    t = await testServer({ dataDir, clock })
    await hello(t, HOST, NOW)
    expect(await Promise.all(tokens.map(alive))).toEqual([
      false,
      true,
      true,
      false,
    ])
    expect(await alive(mine)).toBe(true)
    expect(await alive(looks)).toBe(true)
    // no later start does it again: a session may have come into use since
    t.server.db.query("UPDATE tokens SET revoked_at = NULL").run()
    await t.server.stop()
    t = await testServer({ dataDir, clock })
    expect(await Promise.all(tokens.map(alive))).toEqual(Array(4).fill(true))
  })
})

describe("finish while a batch of the run is not over", () => {
  // The run is at work and has started a batch of `n`, one at a time.
  async function chief(n = 3, more: Record<string, unknown> = {}) {
    await setJob({}, "part")
    await setJob(more)
    const { id, session } = await begin()
    const token = await sessionToken(t, HOST, session)
    const start = async () => {
      const res = await as(token, "POST", "/v1/jobs/part/batch", {
        texts: Array.from({ length: n }, (_, i) => `part ${i + 1}`),
        at_once: 1,
      })
      expect(res.status).toBe(201)
      await passes(3)
      return res.body.batch.id as string
    }
    return { id, session, token, batch: await start(), start }
  }
  const view = async (id: string) =>
    (await owner("GET", `/v1/batches/${id}`)).body.batch

  test("refused once with what it would stop, then taken", async () => {
    const c = await chief()
    const no = await finish(c.token, { result: "ok" })
    expect(no.status).toBe(409)
    expect(no.body.error.code).toBe("batch_open")
    expect(no.body.error.message).toBe(
      `not over yet: your batch ${c.batch} (2 of 3 not started, 1 at work). ` +
        "Once this run ends, what has not started never will, what works " +
        "goes on, and nobody is told of the results. To wait for it, end " +
        "your turn without finish: its notice brings you back. To stop it: " +
        `autocode_me action=cancel id=${c.batch} text=WHY running=true. To ` +
        "finish all the same, call finish again.",
    )
    expect((await run(c.id)).state).toBe("running")
    expect((await view(c.batch)).waiting).toBe(2)
    expect((await finish(c.token, { result: "ok" })).body).toEqual({
      finished: c.id,
      state: "succeeded",
    })
  })

  test("with failed too; a batch that was started since is told of in its turn", async () => {
    const c = await chief(1)
    const no = await finish(c.token, { result: "no", failed: true })
    expect(no.body.error.message).toStartWith(
      `not over yet: your batch ${c.batch} (1 at work). Once this run ends,`,
    )
    const second = await c.start()
    const again = await finish(c.token, { result: "no", failed: true })
    expect(again.status).toBe(409)
    expect(again.body.error.message).toStartWith(
      `not over yet: your batches ${c.batch} (1 at work) and ${second} ` +
        "(1 at work). Once this run ends,",
    )
    expect(again.body.error.message).toContain(
      "To wait for them, end your turn without finish: a notice of each " +
        "brings you back. To stop one: autocode_me action=cancel id=ID " +
        "text=WHY running=true.",
    )
    expect(
      (await finish(c.token, { result: "no", failed: true })).body.state,
    ).toBe("failed")
  })

  test("a bad call is refused for what it is; a batch that is over holds nothing", async () => {
    const c = await chief(1)
    expect((await finish(c.token, {})).body.error.code).toBe("bad_request")
    const part = (await view(c.batch)).runs[0].run
    await ends(sessions.get(part)!, "Part done.")
    await passes(2)
    expect((await view(c.batch)).state).toBe("done")
    expect((await finish(c.token, { result: "ok" })).status).toBe(200)
  })

  test("past its cap, and after its last call, it is taken at once", async () => {
    const a = await chief()
    await spend(a.session, 9)
    expect((await finish(a.token, { result: "ok" })).status).toBe(200)
    await ends(a.session, "bye")
    await owner("POST", `/v1/batches/${a.batch}/cancel`, { running: true })
    const b = await chief(3, { timeout: "1h" })
    t.clock.advance(56 * MIN)
    await passes(2)
    expect(read.at(-1)?.text).toContain("Start nothing new")
    expect((await finish(b.token, { result: "ok" })).status).toBe(200)
  })

  test("a batch that holds itself is left out: no notice of it would come", async () => {
    const c = await chief(8)
    for (let n = 0; n < 5; n++) {
      await passes(2)
      const part = (await view(c.batch)).runs[n].run
      const token = await sessionToken(t, HOST, sessions.get(part)!)
      await finish(token, { result: "no tool", failed: true })
      await ends(sessions.get(part)!, "bye")
    }
    await passes(2)
    expect((await view(c.batch)).state).toBe("held")
    expect((await finish(c.token, { result: "ok" })).status).toBe(200)
  })

  test("the call that it names stops the batch whole, also one that was cancelled before; nothing starts for a reason: it says that", async () => {
    const c = await chief(2)
    const cancel = (more: object) =>
      as(c.token, "POST", `/v1/batches/${c.batch}/cancel`, {
        text: "enough",
        ...more,
      })
    expect((await cancel({})).status).toBe(200)
    const no = await finish(c.token, { result: "ok" })
    expect(no.body.error.message).toStartWith(
      `not over yet: your batch ${c.batch} (1 at work). Once this run ends, ` +
        "what works goes on, and nobody is told of the results.",
    )
    expect(no.body.error.message).toContain("text=WHY running=true.")
    expect((await cancel({ running: true })).status).toBe(200)
    expect((await finish(c.token, { result: "ok" })).status).toBe(200)
    await ends(c.session, "bye")
    // its job's folder is not open
    await hello(t, "m:2", { ...NOW, directory: "/other" })
    await setJob({ host: "m:2" }, "part")
    await setJob()
    const d = await begin()
    const token = await sessionToken(t, HOST, d.session)
    t.clock.advance(20_000)
    await hello(t, HOST, NOW)
    t.server.maintenance()
    const { id } = (
      await as(token, "POST", "/v1/jobs/part/batch", { texts: ["x"] })
    ).body.batch
    await passes(2)
    const why = (await finish(token, { result: "ok" })).body.error.message
    expect(why).toStartWith(
      `not over yet: your batch ${id} (1 of 1 not started: the job's folder ` +
        "is not open in OpenCode). Once this run ends, what has not started " +
        "never will, and nobody is told of the results.",
    )
    expect(why).toContain(`id=${id} text=WHY. To finish`)
  })

  test("another run's batch, and the owner's, hold nobody", async () => {
    await setJob({}, "part")
    await owner("POST", "/v1/jobs/part/batch", { texts: ["x"] })
    await as(lead, "POST", "/v1/jobs/part/batch", { texts: ["y"] })
    const { session } = await begin()
    const token = await sessionToken(t, HOST, session)
    expect((await finish(token, { result: "ok" })).status).toBe(200)
  })
})

describe("a run without Autocode's tools (provider cursor)", () => {
  const CURSOR = { model: "cursor/gpt-9" }
  const WHY = "The kit folder is missing."

  test("its prompt names no finish, and says how to report a failure", async () => {
    await setJob(CURSOR)
    const { id } = await begin()
    const { prompt } = await run(id)
    expect(prompt).toContain(
      `— You are the run ${id} of job build, started by Autocode. Your last ` +
        "reply is your result: there is no tool to call for it; it goes to " +
        "team:lead. If you could not do the work (no access, a missing tool " +
        'or input), put a line into that reply that begins with "RUN ' +
        'FAILED:" and says why, like: RUN FAILED: no access to the server. ' +
        "Without that line the run counts as a success, whatever else the " +
        "reply says. Work done with a bad outcome is no failure. This run " +
        "may spend $5.00",
    )
    expect(prompt).not.toContain("finish")
    expect(prompt).not.toContain("autocode_me")
    const res = await as(lead, "POST", "/v1/jobs/build/batch", { texts: ["x"] })
    await passes()
    const b = (await owner("GET", `/v1/batches/${res.body.batch.id}`)).body
    const inBatch = (await run(b.batch.runs[0].run)).prompt
    expect(inBatch).toContain(
      "there is no tool to call for it. It is run 1 of 1 of the batch",
    )
    expect(inBatch).toContain('"RUN FAILED:"')
    expect(inBatch).not.toContain("finish")
  })

  test("the line ends it as failed: the reason, the whole reply, who is told", async () => {
    await setJob({ ...CURSOR, delete_session: true })
    const { id, session } = await begin()
    const reply = `I will look at the kit first.\n\nRUN FAILED: ${WHY}\nBye.`
    await spend(session, 1.25)
    await ends(session, reply)
    expect(await run(id)).toMatchObject({
      state: "failed",
      reason: `it says so: ${WHY}`,
      result: reply,
    })
    expect((await history("run.failed"))[0].data.reason).toBe(
      `it says so: ${WHY}`,
    )
    await passes(2)
    const told = read.filter((r) => r.session === "ses_lead").at(-1)!.text
    expect(told).toContain(`run ${id} failed`)
    // (its turn is over: the cost is whole)
    expect(told).toContain(
      "It says itself that it failed. It cost $1.25. Its result:",
    )
    expect(told).toContain(WHY)
    expect(await inbox()).toEqual([])
    // kept a day, as any failed run's
    expect(got.filter((i) => i.type === "remove")).toEqual([])
    t.clock.advance(24 * 60 * MIN)
    await passes(1)
    expect(got.filter((i) => i.type === "remove").length).toBe(1)
  })

  test("what counts as that line", async () => {
    await setJob(CURSOR)
    for (const [reply, reason] of [
      [`**RUN FAILED:** ${WHY}`, WHY],
      [` - **RUN FAILED**: ${WHY}`, WHY],
      [`1. RUN FAILED : ${WHY}`, WHY],
      [`\u274c RUN FAILED: ${WHY}`, WHY],
      [`"RUN FAILED: ${WHY}"`, WHY],
      [`### RUN FAILED: ${WHY} ###`, `${WHY} ###`],
      [`\`RUN FAILED: ${WHY}\``, WHY],
      [`RUN FAILED: first\nThen I tried again.\nRUN FAILED: ${WHY}`, WHY],
      [`RUN FAILED:\n\n${WHY}\nMore.`, WHY],
      ["RUN FAILED:", "no reason given"],
      ["No.\r\nRUN FAILED: a\r\n", "a"],
    ] as const) {
      const { id, session } = await begin()
      await ends(session, reply)
      expect([reply, (await run(id)).reason]).toEqual([
        reply,
        `it says so: ${reason}`,
      ])
    }
    for (const reply of [
      "The run failed: no kit.",
      "Run failed: 3 of 5 games.",
      'I would write "RUN FAILED: x" if it had.',
      "play03-a221 failed technical 0",
      "RUN FAILED",
      "RUN FAILEDX: y",
      // quoted: what somebody wrote before
      "The notes say:\n> RUN FAILED: no kit\nI mended that: all done.",
    ]) {
      const { id, session } = await begin()
      await ends(session, reply)
      expect([reply, (await run(id)).state]).toEqual([reply, "succeeded"])
    }
  })

  test("in a reply of more than 32,000 characters too: its start and its end are kept", async () => {
    await setJob(CURSOR)
    const { id, session } = await begin()
    const line = "I looked at one more file of the kit.\n"
    const reply = `First.\n${line.repeat(1200)}RUN FAILED: ${WHY}\nBye.`
    expect(reply.length).toBeGreaterThan(45_000)
    await ends(session, reply)
    const r = await run(id)
    expect(r.reason).toBe(`it says so: ${WHY}`)
    expect(r.result).toStartWith(`First.\n${line}`)
    expect(r.result).toEndWith(`RUN FAILED: ${WHY}\nBye.`)
    expect(r.result).toMatch(/\n\n\(\d+ characters left out\)\n\nI looked/)
    expect(r.result.length).toBeLessThanOrEqual(32_000)
    // a line that the cut begins in is none
    const other = await begin()
    await ends(
      other.session,
      `${"x".repeat(40_000)}RUN FAILED:${"y".repeat(15_970 - 11)}`,
    )
    expect((await run(other.id)).state).toBe("succeeded")
  })

  test("in a batch it counts as failed at once: the line, the hold after five", async () => {
    await setJob(CURSOR)
    const res = await as(lead, "POST", "/v1/jobs/build/batch", {
      texts: Array.from({ length: 9 }, (_, i) => `v${i}`),
      at_once: 1,
    })
    const show = async () =>
      (await owner("GET", `/v1/batches/${res.body.batch.id}`)).body.batch
    for (let n = 0; n < 5; n++) {
      await passes()
      const r = (await show()).runs[n].run
      await ends(sessions.get(r)!, `I look.\nRUN FAILED: ${WHY}`)
    }
    await passes()
    const b = await show()
    expect([b.state, b.failed, b.waiting]).toEqual(["held", 5, 4])
    const told = read.filter((r) => r.session === "ses_lead").at(-1)!.text
    expect(told).toContain("5 failed in a row")
    expect(told).toContain(WHY)
  })

  test("a run that has the tools is not read for it", async () => {
    const { id, session } = await begin()
    expect((await run(id)).prompt).toContain("action=finish")
    expect((await run(id)).prompt).not.toContain("RUN FAILED")
    await ends(session, `RUN FAILED: ${WHY}`)
    expect((await run(id)).state).toBe("succeeded")
  })

  test("a run that the model fallback moved to such a model, or away from one, is read for it", async () => {
    // (as the fallback leaves it: the agent's model is another than the run's)
    const moved = async (from: string, to: string) => {
      await setJob({ model: from })
      const { id, session } = await begin()
      t.server.db.query("UPDATE agents SET model = ? WHERE id = ?").run(to, id)
      await ends(session, `RUN FAILED: ${WHY}`)
      return (await run(id)).state
    }
    expect(await moved("fake/main", CURSOR.model)).toBe("failed")
    expect(await moved(CURSOR.model, "fake/main")).toBe("failed")
    expect(await moved("fake/main", "fake/other")).toBe("succeeded")
  })

  test("each prompt ends with how such a run ends; one that the fallback moved learns it from its next prompt", async () => {
    const END =
      "What you say last is your result. If you could not do the work, put " +
      'a line into it that begins with "RUN FAILED:" and says why: without ' +
      "that line the run counts as a success."
    const last = async (from: string, to: string) => {
      await setJob({ model: from })
      const { id, session } = await begin()
      t.server.db.query("UPDATE agents SET model = ? WHERE id = ?").run(to, id)
      await spend(session, 1.3)
      await passes(2)
      const text = read.filter((r) => r.session === session).at(-1)!.text
      expect(text).toContain("cost so far")
      return text
    }
    for (const from of [CURSOR.model, "fake/main"]) {
      const text = await last(from, CURSOR.model)
      expect(text).toEndWith(END)
      expect(text).not.toContain("autocode_me")
    }
    expect(await last(CURSOR.model, "fake/main")).toEndWith(
      "You have Autocode's tools now: end the run with autocode_me " +
        'action=finish. "autocode_me action=help" for more info.',
    )
    const usual = await last("fake/main", "fake/main")
    expect(usual).not.toContain("You have Autocode's tools now")
    expect(usual).toEndWith('"autocode_me action=help" for more info.')
  })

  test("while something of it still works the line ends nothing", async () => {
    await setJob(CURSOR)
    const { id, session } = await begin()
    await report(t, HOST, [
      {
        type: "turn.ended",
        session,
        outcome: "succeeded",
        reply: `RUN FAILED: ${WHY}`,
        commands: 1,
      },
    ])
    expect((await run(id)).state).toBe("running")
  })

  test("what it is told of its cost, its time and a compaction names its last reply, not finish", async () => {
    await setJob({ ...CURSOR, timeout: "3h" })
    let { session } = await begin()
    const own = () =>
      read.filter((r) => r.session === session).map((r) => r.text)
    const said = async (text: string) => {
      await passes(2)
      expect(own().at(-1)).toContain(text)
    }
    await spend(session, 3.8, "a")
    await said(
      "Go on with what matters most, and end your turn with your result as " +
        "your last reply before the cap: past it the run is stopped when " +
        "its turn ends, and counts as failed.",
    )
    await spend(session, 1.5, "b")
    await said(
      "End your turn now, with your whole result as your last reply: the " +
        "run counts as failed, and what you say is kept.",
    )
    expect(own().join("\n")).not.toContain("autocode_me action=finish")
    session = (await begin()).session
    t.clock.advance(140 * MIN)
    await said(
      "Go on with what matters most, and end your turn with your result as " +
        "your last reply before that:",
    )
    t.clock.advance(30 * MIN)
    await said(
      "Start nothing new: end your turn now with your whole result as your " +
        "last reply, also what you had already given, and say in it what is " +
        "missing. A run that is stopped counts as failed.",
    )
    expect(own().join("\n")).not.toContain("autocode_me action=finish")
  })

  test("a compaction: it goes on after it, and its last reply then is the result", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": 100_000 },
    })
    await setJob(CURSOR)
    const { id, session } = await begin()
    await report(t, HOST, [
      { type: "cost", session, usd: 0.1, step: "x", context: 120_000 },
    ])
    await passes(2)
    const notice = read.filter((r) => r.session === session).at(-1)!.text
    expect(notice).toContain("compaction next")
    expect(notice).not.toContain("action=finish")
    expect(notice).toContain(
      "You are a job's run: it goes on after the compaction, also when your " +
        "work is done. What you say last then is its result.",
    )
    await ends(session, "State saved.")
    expect((await run(id)).state).toBe("running")
    await passes(2)
    // (OpenCode restarts in the compaction: the prompt that brings the run
    // on says how it ends)
    await report(t, HOST, [
      { type: "turn.started", session, by: "compaction" },
      { type: "turn.ended", session, outcome: "interrupted" },
    ])
    await passes(3)
    const after = read.filter((r) => r.session === session).at(-1)!.text
    expect(after).toContain(
      "If nothing is left to do, end your turn with your whole result as " +
        "your last reply.",
    )
    expect(after).not.toContain("autocode_me action=finish")
  })
})

/*
 * 1.8.4 (the owner, 2026-12-30: "to be clear, models on oficcial cursor
 * plugin stil cant use autocode toools"): two OpenCode plugins register the
 * provider cursor, and one gives its models Autocode's tools. It goes by the
 * folder that is open, and by what our plugin has said there.
 */
describe("a run on Cursor's models where Autocode's tools are there (1.8.4)", () => {
  const CURSOR = { model: "cursor/gpt-9" }
  // what the plugin of a folder says: the providers that have the tools
  const says = (providers: unknown, host = HOST) =>
    report(t, host, [{ type: "provider.tools", providers }])
  const told = async () => {
    const { id, session } = await begin()
    const { prompt } = await run(id)
    await ends(session, "RUN FAILED: no kit")
    return {
      finish: prompt.includes("action=finish"),
      line: prompt.includes("RUN FAILED"),
      state: (await run(id)).state,
    }
  }
  const HAS = { finish: true, line: false, state: "succeeded" }
  const HAS_NOT = { finish: false, line: true, state: "failed" }

  test("nothing said, or the plugin without them: as in 1.8.3; the other: finish, and its reply is not read", async () => {
    await setJob(CURSOR)
    expect(await told()).toEqual(HAS_NOT)
    expect((await says([])).status).toBe(200)
    expect(await told()).toEqual(HAS_NOT)
    await says(["cursor"])
    expect(await told()).toEqual(HAS)
    // back on the first plugin: without them again
    await says([])
    expect(await told()).toEqual(HAS_NOT)
  })

  test("another folder's word is not this one's, on this machine or another", async () => {
    await setJob(CURSOR)
    for (const [host, directory] of [
      ["m:2", "/other"],
      ["n:1", "/work"],
    ] as const) {
      await hello(t, host, { ...NOW, directory })
      await says(["cursor"], host)
    }
    expect(await told()).toEqual(HAS_NOT)
    await says(["cursor"])
    await says([], "m:2")
    expect(await told()).toEqual(HAS)
  })

  test("an OpenCode that started again, or an older plugin, has to say it anew; a plugin that only connects again does not", async () => {
    await setJob(CURSOR)
    await says(["cursor"])
    await hello(t, HOST, NOW)
    expect(await told()).toEqual(HAS)
    await hello(t, HOST, { ...NOW, instance: "another", takeover: true })
    const word = () =>
      t.server.db
        .query("SELECT tool_providers AS word FROM hosts WHERE id = ?")
        .get(HOST) as { word: string | null }
    expect(word().word).toBeNull()
    await hello(t, HOST, { ...NOW, takeover: true })
    expect(await told()).toEqual(HAS_NOT)
  })

  // the second look: two OpenCodes may have one folder open
  test("only the instance that has the folder now is heard: not one that it took it from, and not one that is refused", async () => {
    await setJob(CURSOR)
    await says(["cursor"])
    const from = (instance: string, providers: string[]) =>
      call(
        t.url,
        t.consumer,
        "POST",
        `/v1/hosts/${encodeURIComponent(HOST)}/events`,
        {
          instance,
          events: [{ type: "provider.tools", providers }],
        },
      )
    await from("the-old-one", [])
    expect(await told()).toEqual(HAS)
    await says([])
    await from("the-old-one", ["cursor"])
    expect(await told()).toEqual(HAS_NOT)
    // an OpenCode that is too old for Autocode: its host is refused
    await says(["cursor"])
    t.server.db.query("UPDATE hosts SET online = 0 WHERE id = ?").run(HOST)
    await hello(t, HOST, { opencode: { version: "2.1.0" } })
    expect(
      t.server.db
        .query("SELECT tool_providers AS word FROM hosts WHERE id = ?")
        .get(HOST),
    ).toEqual({ word: null })
  })

  test("a word that is none changes nothing; what it does not know is left out", async () => {
    await setJob(CURSOR)
    await says(["cursor"])
    for (const bad of [undefined, null, "cursor", 7, { cursor: false }])
      expect((await says(bad)).status).toBe(200)
    expect(await told()).toEqual(HAS)
    await says(["fake", 7, "other"])
    expect(await told()).toEqual(HAS_NOT)
    await setJob({ model: "fake/main" })
    expect(await told()).toEqual(HAS)
  })

  // the review of 1.8.4: the word changes while a run works
  test("a run is read for the line when it was told of it at its start, or has no tools now; its next prompt says what holds", async () => {
    await setJob(CURSOR)
    const last = async (session: string) => {
      await spend(session, 1.3)
      await passes(2)
      return read.filter((r) => r.session === session).at(-1)!.text
    }
    // told that it has none, then they are there
    const a = await begin()
    await says(["cursor"])
    expect(await last(a.session)).toContain("You have Autocode's tools now")
    await ends(a.session, "RUN FAILED: no kit")
    expect((await run(a.id)).state).toBe("failed")
    // told of finish, then they are gone
    const b = await begin()
    await says([])
    expect(await last(b.session)).toContain('begins with "RUN FAILED:"')
    await ends(b.session, "RUN FAILED: no kit")
    expect((await run(b.id)).state).toBe("failed")
    // told of finish, and they are there: nothing is said of it
    await says(["cursor"])
    const c = await begin()
    const text = await last(c.session)
    expect(text).not.toContain("You have Autocode's tools now")
    expect(text).not.toContain("RUN FAILED")
    await ends(c.session, "Done.")
    // a run from before 1.8.4: by its model, as it was told then
    const d = await begin()
    t.server.db.query("UPDATE runs SET bare = NULL WHERE id = ?").run(d.id)
    expect(await last(d.session)).toContain("You have Autocode's tools now")
    await ends(d.session, "RUN FAILED: no kit")
    expect((await run(d.id)).state).toBe("failed")
  })

  test("a run that the model fallback moved there goes by its folder too", async () => {
    await says(["cursor"])
    await setJob({ model: "fake/main" })
    const { id, session } = await begin()
    t.server.db
      .query("UPDATE agents SET model = ? WHERE id = ?")
      .run(CURSOR.model, id)
    await spend(session, 1.3)
    await passes(2)
    const text = read.filter((r) => r.session === session).at(-1)!.text
    expect(text).toContain("cost so far")
    expect(text).toEndWith('"autocode_me action=help" for more info.')
    expect(text).not.toContain("RUN FAILED")
    await ends(session, "RUN FAILED: no kit")
    expect((await run(id)).state).toBe("succeeded")
  })
})
