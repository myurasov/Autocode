/*
 * 1.6.4 over the API, with the plugin played over its channel (spec, Context
 * Size). The owner, 2026-12-22: "how did gaming master's context grow to
 * 600+k?": a prompt typed while a compaction ran went on in the compaction's
 * own execution, and Autocode took that whole turn for the compaction: it
 * measured no context and sent no notice for 3 h 20 min. Then: "yes on 1;2 -
 * repeat 3 times, forcefully compact after, account for a possibiluty of model
 * going over limit and recover from that case".
 *
 * 1: a compaction ends when OpenCode says so (the plugin's
 * `compaction.ended`), and one that OpenCode says failed is failed, whatever
 * its turn's outcome. 2: a turn that goes on past the threshold is told again
 * every 5 steps, three times, then compacted by force (a `compact` with
 * `steer: true`); close to the model's window every step counts as five; a
 * step refused as too long is recovered by the compaction and the retry of
 * 1.6.0.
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
let a: string
const HOST = "m:1"
const MIN = 60_000
const BAD = "provider.invalid-request"
const LONG =
  "context_length_exceeded: Your input exceeds the context window of " +
  "this model. Please adjust your input and try again."
const CANNOT =
  "compaction.failed: The compaction request cannot be reduced further " +
  "without losing the latest exchange or checkpoint"

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)

let steps = 0
// One step of the agent's own session, holding so much context.
const step = (context: number, limit = 200_000) => ({
  type: "cost",
  session: "ses_a",
  usd: 0.01,
  context,
  limit,
  model: "fake/main",
  step: `st_${++steps}`,
})
const started = (more: Record<string, unknown> = {}) =>
  report(t, HOST, [{ type: "turn.started", session: "ses_a", ...more }])
const ended = (more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    { type: "turn.ended", session: "ses_a", outcome: "succeeded", ...more },
  ])
// OpenCode says a compaction ended, or failed.
const compaction = (ok: boolean, more: Record<string, unknown> = {}) =>
  report(t, HOST, [
    {
      type: "compaction.ended",
      session: "ses_a",
      ok,
      reason: "manual",
      ...more,
    },
  ])

/*
 * One tick; what it sent, oldest first. A compaction is acknowledged as
 * OpenCode answers the plugin: the input's ID, and how it was delivered.
 */
let inputs = 0
async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out)
    await ack(
      t,
      HOST,
      i.id,
      i.type === "compact"
        ? {
            id: `msg_c${++inputs}`,
            sessionID: i.payload.session,
            type: "compaction",
            payload: {},
            delivery: i.payload.steer ? "steer" : "queue",
          }
        : { ok: true },
    )
  return out
}
const types = (out: any[]) => out.map((i) => i.type)
const texts = (out: any[]) =>
  out.filter((i) => i.type === "inject").map((i) => i.payload.text as string)
// so many steps of the running turn, each a tick: what they sent
async function run(n: number, context: number, limit = 200_000) {
  const out: any[] = []
  for (let i = 0; i < n; i++) {
    await report(t, HOST, [step(context + i, limit)])
    out.push(...(await sent()))
  }
  return out
}
const agent = async () => (await owner("GET", "/v1/agents/team:a")).body.agent
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history
    .map((h: any) => h.data)
    .reverse()
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert",
  )
const row = () =>
  t.server.db
    .query(
      "SELECT compacting, compact_notified, compact_steps, compact_forced, " +
        "context_tokens FROM agents WHERE id = 'team:a'",
    )
    .get() as any

beforeEach(async () => {
  steps = 0
  inputs = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
      "agent.compact_at": "50%",
    },
  })
  await hello(t, HOST)
  a = await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

// A turn passes the threshold, is told, ends: the compaction goes out.
async function compactionOut() {
  await started()
  await report(t, HOST, [step(120_000)])
  expect(texts(await sent())[0]).toStartWith(
    "[autocode] compaction next, during your turn\n\n",
  )
  await ended()
  const out = await sent()
  expect(types(out)).toEqual(["compact"])
  expect(out[0].payload).toEqual({ session: "ses_a" })
}

describe("a compaction ends when OpenCode says so", () => {
  /*
   * The owner's case. OpenCode 2.4.5: session.execution.started (the
   * compaction's), session.compaction.ended, the typed prompt's
   * session.inbox.delivered, its steps, one session.execution.succeeded.
   */
  test("a prompt typed while the compaction runs: the compaction is done as that turn starts; its context counts, it is told, and its cost is the owner's", async () => {
    await compactionOut()
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_c1" })
    // OpenCode said it ended, and its turn still runs: nothing yet
    expect(row().compacting).toBe(2)
    expect(await history("session.compact.done")).toEqual([])
    // the typed prompt is delivered in the same execution
    await started({ by: "user", prompt: "msg_typed" })
    expect(row().compacting).toBe(0)
    expect((await history("session.compact.done")).length).toBe(1)
    // "compaction done" goes into the running turn
    const done = await sent()
    expect(done.map((i) => i.payload?.delivery)).toEqual(["steer"])
    expect(texts(done)[0]).toStartWith(
      "[autocode] compaction done, during your turn\n\n",
    )
    // the turn's steps count as the context again
    await report(t, HOST, [step(30_000)])
    expect((await agent()).cost.context).toBe(30_000)
    expect(types(await sent())).toEqual([])
    // and past the threshold the notice comes into it
    await report(t, HOST, [step(120_000)])
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
    // a message for the agent goes into the turn too
    await owner("POST", "/v1/messages", {
      to: "team:a",
      subject: "s",
      text: "hello",
    })
    expect((await sent()).map((i) => i.payload?.delivery)).toEqual(["steer"])
    // the turn's cost is the owner's, not the compaction's
    const causes = Object.fromEntries(
      (await owner("GET", "/v1/costs/team:a")).body.causes.map((c: any) => [
        c.cause,
        c.usd,
      ]),
    )
    expect(causes.owner).toBe(0.02)
    // when it ends: the compaction, once (no second "compaction done")
    await ended()
    expect(types(await sent())).toEqual(["compact"])
    expect((await history("session.compact.done")).length).toBe(1)
  })

  test("nothing typed: the compaction is done when its turn ends, once, as before", async () => {
    await compactionOut()
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_c1" })
    await ended()
    expect(row().compacting).toBe(0)
    expect((await history("session.compact.done")).length).toBe(1)
    t.clock.advance(2000)
    const out = texts(await sent())
    expect(out.length).toBe(1)
    expect(out[0]).toStartWith("[autocode] compaction done\n\n")
  })

  /*
   * OpenCode 2.4.5 ends the execution of a failed compaction as succeeded:
   * through 1.6.3 "compaction done" followed it.
   */
  test("a compaction that OpenCode says failed is failed at once: no 'compaction done', OpenCode's text in History; the notice comes again", async () => {
    await compactionOut()
    await started({ by: "compaction" })
    await compaction(false, { input: "msg_c1", error: CANNOT })
    expect(row().compacting).toBe(0)
    await ended()
    expect(await history("session.compact.done")).toEqual([])
    expect(await history("session.compact.failed")).toEqual([{ error: CANNOT }])
    t.clock.advance(2000)
    expect(texts(await sent())).toEqual([])
    expect(await alerts()).toEqual([])
    // nothing was compacted: a turn past the threshold is told again
    await started()
    await report(t, HOST, [step(121_000)])
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
  })

  test("a compaction that is not Autocode's changes nothing (the owner's own, OpenCode's own, another input's)", async () => {
    // none is out
    await started()
    await report(t, HOST, [step(50_000)])
    await compaction(true, { input: "msg_own", reason: "auto" })
    await compaction(false, { input: "msg_own", error: CANNOT })
    expect(row().compacting).toBe(0)
    expect(await history("session.compact.done")).toEqual([])
    expect(await history("session.compact.failed")).toEqual([])
    await ended()
    // one of Autocode's is out, and another input's compaction ends first
    await compactionOut()
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_other" })
    expect(row().compacting).toBe(1)
    // nor OpenCode's own, which names no input
    await compaction(true, { reason: "auto" })
    await compaction(false, { reason: "auto", error: CANNOT })
    expect(row().compacting).toBe(1)
    expect(await history("session.compact.failed")).toEqual([])
    await compaction(true, { input: "msg_c1" })
    expect(row().compacting).toBe(2)
  })

  /*
   * The review before 1.6.4: the plugin says the following turn's start only
   * in an execution that a compaction started. A compaction that ran inside
   * an execution that something else started (a Subagent's result came
   * first), or a start that was missed, left the rest of that turn taken
   * for the compaction. A compaction has no step of its own: a step after
   * OpenCode said that it ended is work after it.
   */
  test("no start is said for the turn that follows: its first step ends the compaction", async () => {
    await compactionOut()
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_c1" })
    expect(row().compacting).toBe(2)
    await report(t, HOST, [step(30_000)])
    expect(row().compacting).toBe(0)
    expect((await history("session.compact.done")).length).toBe(1)
    expect((await agent()).cost.context).toBe(30_000)
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] compaction done, during your turn\n\n",
    )
    await ended()
    expect((await history("session.compact.done")).length).toBe(1)
  })

  test("OpenCode's word may come before the plugin's answer, and twice: done once", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await ended()
    t.server.tick()
    const [out] = await instructions(t, HOST)
    expect(out.type).toBe("compact")
    // the events first, then the answer to the instruction
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_early" })
    await compaction(true, { input: "msg_early" })
    expect(row().compacting).toBe(2)
    await ack(t, HOST, out.id, {
      id: "msg_early",
      type: "compaction",
      delivery: "queue",
    })
    await ended()
    await compaction(true, { input: "msg_early" })
    expect((await history("session.compact.done")).length).toBe(1)
    t.clock.advance(2000)
    expect(texts(await sent()).length).toBe(1)
  })

  /*
   * A context that is too long (1.6.0): its compaction failed by OpenCode's
   * word. Through 1.6.3 the retry followed the "succeeded" execution and
   * was refused again.
   */
  test("a recovery's compaction that OpenCode says failed: the alert with OpenCode's text as its turn ends, no retry, and the agent is not recovered", async () => {
    await started()
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: BAD,
        error_message: LONG,
      },
    ])
    expect(types(await sent())).toEqual(["compact"])
    await started({ by: "compaction" })
    await compaction(false, { input: "msg_c1", error: CANNOT })
    await ended()
    t.clock.advance(5 * MIN)
    expect(texts(await sent())).toEqual([])
    const list = await alerts()
    expect(list.map((i: any) => i.title)).toEqual([
      `Agent team:a: its context is too long (${BAD}) and its compaction ` +
        "failed; not retried",
    ])
    expect(list[0].body).toContain(`The compaction said: ${CANNOT}.`)
    expect((await agent()).error).toMatchObject({ type: BAD, overflow: true })
    expect((await history("recovery.failed"))[0]).toMatchObject({
      why: CANNOT,
      overflow: true,
    })
  })

  test("a recovery's compaction that OpenCode says ended: the retry as its turn ends, as before", async () => {
    await started()
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: BAD,
        error_message: LONG,
      },
    ])
    expect(types(await sent())).toEqual(["compact"])
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_c1" })
    await ended()
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] retry 1 (context too long, compacted)",
    )
  })

  /*
   * The review before 1.6.4: any failed compaction of the session was taken
   * for the recovery's. Another input's is not its own; and "Nothing to
   * compact yet" says that a compaction ran a moment ago: the retry goes.
   */
  test("a recovery's compaction: another input's failure, and 'Nothing to compact yet', do not stop the retry", async () => {
    const refused = () =>
      report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_a",
          outcome: "failed",
          error: BAD,
          error_message: LONG,
        },
      ])
    await started()
    await refused()
    expect(types(await sent())).toEqual(["compact"])
    await started({ by: "compaction" })
    await compaction(false, { input: "msg_other", error: CANNOT })
    await compaction(false, {
      input: "msg_c1",
      error: "compaction.unavailable: Nothing to compact yet",
    })
    await ended()
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] retry 1 (context too long, compacted)",
    )
    expect(await alerts()).toEqual([])
  })
})

describe("a turn that goes on past the threshold", () => {
  const AGAIN = (n: number) =>
    `[autocode] compaction next, again (${n} of 3), during your turn\n\n`

  test("it is told again every 5 steps, three times, then compacted by force; 'compaction done' comes into the turn", async () => {
    await started({ by: "user", prompt: "msg_typed" })
    await report(t, HOST, [step(120_000)])
    const first = texts(await sent())[0] as string
    expect(first).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
    // the first notice says what follows
    expect(first).toContain(
      "If this turn goes on instead, Autocode tells you again, three " +
        "times, and then compacts the session in the middle of the turn.",
    )
    // four steps: nothing; the fifth: told again
    expect(types(await run(4, 121_000))).toEqual([])
    const one = await run(1, 125_000)
    expect(one.map((i) => i.payload?.delivery)).toEqual(["steer"])
    const again = texts(one)[0] as string
    expect(again).toStartWith(AGAIN(1))
    expect(again).toContain("is now 125,000 tokens")
    expect(again).toContain("threshold of 100,000 (agent.compact_at)")
    expect(again).toContain("and the turn still runs. End it now:")
    expect(again).toContain("write down in files")
    expect(again).toContain(
      "Autocode says this 2 more times (every 5 steps); then it compacts " +
        "the session in the middle of the turn.",
    )
    expect(types(await run(4, 126_000))).toEqual([])
    const two = texts(await run(1, 130_000))[0] as string
    expect(two).toStartWith(AGAIN(2))
    expect(two).toContain("Autocode says this 1 more time (every 5 steps);")
    expect(types(await run(4, 131_000))).toEqual([])
    const three = texts(await run(1, 135_000))[0] as string
    expect(three).toStartWith(AGAIN(3))
    expect(three).toContain(
      "This is the last time: if the turn still runs 5 steps from now, " +
        "Autocode compacts the session in the middle of it.",
    )
    expect(
      (await history("session.compact.noticed")).map((d: any) => d.again),
    ).toEqual([undefined, 1, 2, 3])
    // five more steps: by force, into the running turn
    expect(types(await run(4, 136_000))).toEqual([])
    const force = await run(1, 140_000)
    expect(types(force)).toEqual(["compact"])
    expect(force[0].payload).toEqual({ session: "ses_a", steer: true })
    expect((await history("session.compacted"))[0]).toEqual({
      context: 140_000,
      limit: 100_000,
      forced: true,
    })
    expect(row()).toMatchObject({ compacting: 1, compact_forced: 1 })
    // while it is out nothing goes into the turn, and no step counts
    await owner("POST", "/v1/messages", {
      to: "team:a",
      subject: "s",
      text: "hello",
    })
    await report(t, HOST, [step(141_000)])
    expect(types(await sent())).toEqual([])
    expect((await as(a, "GET", "/v1/me")).body.agent.busy).toBe(true)
    // OpenCode says it ended: done at once, the turn still runs
    await compaction(true, { input: "msg_c1" })
    expect(row()).toMatchObject({ compacting: 0, compact_forced: 0 })
    const done = await sent()
    expect(done.map((i) => i.payload?.delivery)).toEqual(["steer"])
    const said = texts(done)[0] as string
    expect(said).toStartWith("[autocode] compaction done, 1 message, during")
    expect(said).toContain(
      "Autocode compacted this session in the middle of your turn: the " +
        "turn went on past its compaction threshold after four notices.",
    )
    expect(said).toContain("Go on with what you were doing")
    // the context counts again; a new pass starts with the plain notice
    await report(t, HOST, [step(20_000)])
    expect((await agent()).cost.context).toBe(20_000)
    await report(t, HOST, [step(120_000)])
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
  })

  test("a turn that ends before that is compacted between turns, as ever; the count starts anew", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    expect(texts(await sent()).length).toBe(1)
    expect(texts(await run(5, 121_000))[0]).toStartWith(AGAIN(1))
    await run(3, 126_000)
    expect(row()).toMatchObject({ compact_notified: 2, compact_steps: 3 })
    await ended()
    const out = await sent()
    expect(types(out)).toEqual(["compact"])
    expect(out[0].payload).toEqual({ session: "ses_a" })
    expect(row()).toMatchObject({
      compacting: 1,
      compact_notified: 0,
      compact_steps: 0,
      compact_forced: 0,
    })
  })

  test("a context that falls below the threshold voids the notice and the count", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    expect(texts(await sent()).length).toBe(1)
    await run(3, 121_000)
    // a compaction that was not Autocode's: the next step is small
    await report(t, HOST, [step(40_000)])
    expect(types(await sent())).toEqual([])
    expect(row()).toMatchObject({ compact_notified: 0, compact_steps: 0 })
    expect(types(await run(6, 41_000))).toEqual([])
    await report(t, HOST, [step(120_000)])
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
  })

  test("close to the model's window every step counts as five: the notice, three repeats and the force at five steps in a row", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "90%" },
    })
    await started()
    // the window is 200,000: the threshold 180,000, close from 190,000
    await report(t, HOST, [step(185_000)])
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
    // not close yet: a step counts as one
    expect(types(await run(1, 186_000))).toEqual([])
    const one = texts(await run(1, 191_000))[0] as string
    expect(one).toStartWith(AGAIN(1))
    expect(one).toContain(
      "Autocode says this 2 more times (at every step, as the context is " +
        "close to your model's window); then it compacts",
    )
    expect(texts(await run(1, 192_000))[0]).toStartWith(AGAIN(2))
    const three = texts(await run(1, 193_000))[0] as string
    expect(three).toStartWith(AGAIN(3))
    expect(three).toContain("if the turn still runs at your next step,")
    const force = await run(1, 194_000)
    expect(types(force)).toEqual(["compact"])
    expect(force[0].payload).toEqual({ session: "ses_a", steer: true })
  })

  test("a forced compaction that failed: History, an alert to the owner, once; the pass starts over", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    expect(
      types(await run(20, 121_000)).filter((x) => x === "compact"),
    ).toEqual(["compact"])
    await compaction(false, { input: "msg_c1", error: CANNOT })
    expect(row()).toMatchObject({ compacting: 0, compact_forced: 0 })
    expect(await history("session.compact.failed")).toEqual([
      { error: CANNOT, forced: true },
    ])
    const list = await alerts()
    expect(list.map((i: any) => i.title)).toEqual([
      "Agent team:a: its forced compaction failed",
    ])
    expect(list[0].body).toContain(`OpenCode said: ${CANNOT}.`)
    expect(list[0].body).toContain("after four more notices")
    // the turn goes on with its whole context: told again, from the start
    await report(t, HOST, [step(142_000)])
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] compaction next, during your turn\n\n",
    )
    // it fails again: no second alert while the first is open
    expect(
      types(await run(20, 143_000)).filter((x) => x === "compact"),
    ).toEqual(["compact"])
    await compaction(false, { input: "msg_c2", error: CANNOT })
    expect((await alerts()).length).toBe(1)
  })

  test("a forced compaction that found nothing to compact: failed, no alert", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await run(20, 121_000)
    await compaction(false, {
      input: "msg_c1",
      error: "compaction.unavailable: Nothing to compact yet",
    })
    expect(row().compacting).toBe(0)
    expect(await alerts()).toEqual([])
  })

  /*
   * The owner: "account for a possibiluty of model going over limit and
   * recover from that case". A step refused as too long fails the turn: the
   * compaction at once and the retry of 1.6.0; the pass is over.
   */
  test("over the window in the middle of the repeats: the refused turn is compacted at once and retried; the count is gone", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    expect(texts(await run(5, 121_000))[0]).toStartWith(AGAIN(1))
    await run(2, 199_000)
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: BAD,
        error_message: LONG,
      },
    ])
    const out = await sent()
    expect(types(out)).toEqual(["compact"])
    expect(out[0].payload).toEqual({ session: "ses_a" })
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_c1" })
    await ended()
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] retry 1 (context too long, compacted)",
    )
    await started()
    await report(t, HOST, [step(30_000)])
    await ended()
    expect((await agent()).error ?? null).toBeNull()
    // the small context voids the notice and its count at the next tick
    expect(types(await sent())).toEqual([])
    expect(row()).toMatchObject({
      compacting: 0,
      compact_notified: 0,
      compact_steps: 0,
    })
  })

  /*
   * A forced compaction is out and the turn ends before OpenCode took it
   * in: OpenCode runs it after the turn, as an execution of its own.
   */
  test("the turn ends while the forced compaction is on its way: done when OpenCode says so, not at that turn's end", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await run(20, 121_000)
    expect(row()).toMatchObject({ compacting: 1, compact_forced: 1 })
    // a wake waits (wakes do not go into a running turn)
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    await ended()
    expect(await history("session.compact.done")).toEqual([])
    // the session is held for the compaction: the wake does not go first
    // (the review before 1.6.4: it did, and "compaction done" was lost)
    expect(types(await sent())).toEqual([])
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_c1" })
    await ended()
    expect((await history("session.compact.done")).length).toBe(1)
    t.clock.advance(2000)
    expect(texts(await sent())[0]).toStartWith(
      '[autocode] compaction done, wake "w"\n\n',
    )
  })

  test("the turn ends, the forced compaction never starts: after the no-turn wait what waits goes", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await run(20, 121_000)
    await as(a, "PUT", "/v1/me/wakes/w", { text: "Go.", trigger: "every 1m" })
    t.clock.advance(MIN)
    await ended()
    expect(types(await sent())).toEqual([])
    t.clock.advance(3 * MIN)
    expect(texts(await sent())[0]).toStartWith('[autocode] wake "w"')
    expect(row()).toMatchObject({ compacting: 0, compact_forced: 0 })
  })

  test("the turn ends before the plugin answered the forced compaction: it waits for OpenCode's word all the same", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await run(19, 121_000)
    await report(t, HOST, [step(141_000)])
    t.server.tick()
    const [out] = await instructions(t, HOST)
    expect(out.payload).toEqual({ session: "ses_a", steer: true })
    await ended()
    expect(await history("session.compact.done")).toEqual([])
    await ack(t, HOST, out.id, {
      id: "msg_late",
      type: "compaction",
      delivery: "steer",
    })
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_late" })
    await ended()
    expect((await history("session.compact.done")).length).toBe(1)
  })

  /*
   * The review before 1.6.4: the turn's end cleared the mark of a forced
   * compaction before the plugin's refusal was settled, so it failed as an
   * ordinary one, with no alert.
   */
  test("the plugin refuses the forced compaction and the turn ends before the next tick: failed as a forced one, with the alert", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await run(19, 121_000)
    await report(t, HOST, [step(141_000)])
    t.server.tick()
    const [out] = await instructions(t, HOST)
    await report(t, HOST, [
      { type: "ack", id: out.id, ok: false, error: "no steer delivery" },
    ])
    await ended()
    await sent()
    expect(await history("session.compact.failed")).toEqual([
      { error: "no steer delivery", forced: true },
    ])
    expect((await alerts()).map((i: any) => i.title)).toEqual([
      "Agent team:a: its forced compaction failed",
    ])
  })

  /*
   * The owner: "account for a possibiluty of model going over limit": the
   * step after the forced compaction went out is refused as too long, and
   * the turn fails with the compaction still on its way. The recovery's own
   * compaction follows; OpenCode runs the first, and finds nothing to
   * compact for the second.
   */
  test("the turn is refused as too long while the forced compaction is out: recovered, the retry goes", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await run(20, 121_000)
    expect(row()).toMatchObject({ compacting: 1, compact_forced: 1 })
    await report(t, HOST, [
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: BAD,
        error_message: LONG,
      },
    ])
    // the recovery's compaction (msg_c2) goes out at once
    const out = await sent()
    expect(types(out)).toEqual(["compact"])
    expect(out[0].payload).toEqual({ session: "ses_a" })
    await started({ by: "compaction" })
    await compaction(true, { input: "msg_c1" })
    await compaction(false, {
      input: "msg_c2",
      error: "compaction.unavailable: Nothing to compact yet",
    })
    await ended()
    expect(texts(await sent())[0]).toStartWith(
      "[autocode] retry 1 (context too long, compacted)",
    )
    expect(await alerts()).toEqual([])
    await started()
    await report(t, HOST, [step(30_000)])
    await ended()
    expect((await agent()).error ?? null).toBeNull()
    await sent()
    expect(row()).toMatchObject({ compacting: 0, compact_forced: 0 })
  })

  /*
   * A machine whose plugin is older takes `steer: true` for nothing: it
   * queues the compaction (its answer says so), and OpenCode runs it when
   * the turn ends. It reports no end of a compaction.
   */
  test("an older plugin queues the forced compaction: done when the turn ends, as an ordinary one", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    // its answer: delivery "queue"
    let out: any[] = []
    for (let i = 0; i < 20 && !out.length; i++) {
      await report(t, HOST, [step(121_000 + i)])
      t.server.tick()
      out = (await instructions(t, HOST)).filter((x) => x.type === "compact")
    }
    expect(out.length).toBe(1)
    await ack(t, HOST, out[0].id, {
      id: "msg_old",
      sessionID: "ses_a",
      type: "compaction",
      payload: {},
      delivery: "queue",
    })
    /*
     * The review before 1.6.4: with the compaction queued behind the turn
     * the rest of the turn was blind (no step measured, nothing steered
     * in), which is worse than through 1.6.3. It is queued (compacting 3):
     * the turn is measured and told as before; no second one is sent.
     */
    expect(types(await sent())).toEqual([])
    expect(row()).toMatchObject({ compacting: 3, compact_forced: 0 })
    await report(t, HOST, [step(150_000)])
    expect((await agent()).cost.context).toBe(150_000)
    await owner("POST", "/v1/messages", {
      to: "team:a",
      subject: "s",
      text: "hello",
    })
    const told = await sent()
    expect(told.map((i) => i.payload?.delivery)).toEqual(["steer"])
    expect(texts(told)[0]).toStartWith("[autocode] 1 message, during")
    expect(types(await run(30, 151_000))).toEqual([])
    await ended()
    expect((await history("session.compact.done")).length).toBe(1)
    t.clock.advance(2000)
    const said = texts(await sent())[0] as string
    expect(said).toStartWith("[autocode] compaction done\n\n")
    expect(said).toContain("Autocode compacted this session: a summary")
  })

  // Not done (spec): a turn into which a steer failed is told after it.
  test("a repeat that could not go into the turn: nothing more goes into that turn; the notice comes after it", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await run(4, 121_000)
    await report(t, HOST, [step(125_000)])
    t.server.tick()
    const [inj] = await instructions(t, HOST)
    expect(inj.payload.text).toStartWith(AGAIN(1))
    await report(t, HOST, [
      { type: "ack", id: inj.id, ok: false, error: "the session is gone" },
    ])
    expect(types(await run(30, 126_000))).toEqual([])
    await ended()
    t.clock.advance(2000)
    expect(texts(await sent())[0]).toStartWith("[autocode] compaction next\n\n")
  })

  test("not while paused, and not with agent.compact_at off", async () => {
    await started()
    await report(t, HOST, [step(120_000)])
    await sent()
    await owner("POST", "/v1/agents/team:a/pause")
    await sent()
    expect(texts(await run(12, 121_000))).toEqual([])
    await owner("POST", "/v1/agents/team:a/resume")
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "off" },
    })
    expect(types(await run(30, 122_000))).toEqual([])
    expect(row()).toMatchObject({ compact_notified: 0, compact_steps: 0 })
  })
})
