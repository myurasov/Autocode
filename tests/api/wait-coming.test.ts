/*
 * A wait never holds back what Autocode has put into the turn (1.6.5; the
 * owner, 2026-12-22: "implement, cut a release"). Found by an agent whose
 * `wait seconds=200` sat out its whole time while the reply was in its turn
 * already: the reply came while its model was writing the step that then
 * called wait, so it was steered (no wait was open), and OpenCode delivers
 * a steered prompt at the turn's next step, which the wait was holding.
 *
 * The plugin reports when a prompt it steered is delivered. Until then the
 * prompt is on its way: a wait that takes nothing returns at once and says
 * what is coming, once for each. A compaction notice that is steered while a
 * wait is open ends it the same way, and so does the forced compaction.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { History } from "@autocode/server/history"
import { Messages } from "@autocode/server/messages"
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
let b: string
const HOST = "m:1"
// a plugin that reports deliveries, and one from before it
const NEW = { plugin: { version: "1.6.5" } }
const OLD = { plugin: { version: "1.6.4" } }

const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
// One tick; the instructions it sent, acked as the plugin answers them.
async function sent(ok = true): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out)
    await ack(
      t,
      HOST,
      i.id,
      i.type === "compact"
        ? {
            id: "msg_c1",
            sessionID: i.payload.session,
            type: "compaction",
            payload: {},
            delivery: i.payload.steer ? "steer" : "queue",
          }
        : { ok },
      ok,
    )
  return out
}
const injects = async (ok = true) =>
  (await sent(ok)).filter((i) => i.type === "inject")
const started = (session = "ses_b") =>
  report(t, HOST, [{ type: "turn.started", session }])
const ended = (session = "ses_b") =>
  report(t, HOST, [{ type: "turn.ended", session, outcome: "succeeded" }])
const delivered = (prompt: string, session = "ses_b") =>
  report(t, HOST, [{ type: "input.delivered", session, prompt }])
const coming = async (token = b) =>
  (await as(token, "GET", "/v1/me/messages")).body.coming
// what ended a wait ends another for two seconds: the waits of one step
const GRACE = 2100
const send = async (text: string) =>
  (await as(a, "POST", "/v1/messages", { to: "team:b", text })).body.messages[0]
    .id as string
const view = async (id: string) =>
  (await owner("GET", `/v1/messages/${id}`)).body.message
// b's wait: its answer, and how long it took
async function wait(seconds: number, filter: Record<string, string> = {}) {
  const at = Date.now()
  const res = await as(b, "POST", "/v1/me/messages/read", {
    ...filter,
    wait: seconds,
  })
  return { ...res.body, ms: Date.now() - at } as {
    messages: any[]
    coming?: string[]
    ms: number
  }
}
let steps = 0
// One step of b's own session, holding so much context.
const step = (context: number, limit = 200_000) => ({
  type: "cost",
  session: "ses_b",
  usd: 0.01,
  context,
  limit,
  model: "fake/main",
  step: `st_${++steps}`,
})

async function server(plugin: Record<string, unknown>, compactAt = "off") {
  steps = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s", "agent.compact_at": compactAt },
  })
  await hello(t, HOST, plugin)
  a = await registered(t, HOST, "ses_a", "team:a")
  b = await registered(t, HOST, "ses_b", "team:b")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
}
afterEach(() => t.stop())

describe("a message that was steered before the wait began", () => {
  beforeEach(() => server(NEW))

  /*
   * The planner's order: the reply is steered while the model writes the
   * step; the wait of that step starts after it.
   */
  test("the wait returns at once and says what is coming; the next wait waits again", async () => {
    await started()
    const id = await send("the reply")
    const [p] = await injects()
    expect(p.payload).toMatchObject({ session: "ses_b", delivery: "steer" })
    expect((await view(id)).processed_via).toBe("steer")
    const first = await wait(5, { from: "team:a" })
    expect(first.messages).toEqual([])
    expect(first.coming).toEqual(["1 message"])
    expect(first.ms).toBeLessThan(2000)
    // a wait that begins later waits: a report that was lost costs no loop
    await Bun.sleep(GRACE)
    const second = await wait(1)
    expect(second.messages).toEqual([])
    expect(second.coming).toBeUndefined()
    expect(second.ms).toBeGreaterThanOrEqual(900)
  })

  test("once the plugin reports the delivery, nothing is coming: a wait waits", async () => {
    await started()
    await send("the reply")
    const [p] = await injects()
    await delivered(p.payload.prompt_id)
    const res = await wait(1)
    expect(res.coming).toBeUndefined()
    expect(res.ms).toBeGreaterThanOrEqual(900)
    // a report of an input that is not Autocode's changes nothing
    await send("another")
    await injects()
    await delivered("msg_somebody_elses")
    expect((await wait(5)).coming).toEqual(["1 message"])
  })

  test("two steers on their way are both said; a message for the wait still comes to it", async () => {
    await started()
    await send("one")
    await injects()
    await send("two")
    await injects()
    const res = await wait(5)
    expect(res.coming).toEqual(["1 message", "1 message"])
    // they ended that wait: a later one is open, and takes the next message
    await Bun.sleep(GRACE)
    const waiting = wait(5)
    await Bun.sleep(300)
    const id = await send("for the wait")
    expect(await injects()).toEqual([])
    const got = await waiting
    expect(got.messages.map((m: any) => m.id)).toEqual([id])
    expect(got.coming).toBeUndefined()
  })

  test("list and read say what is coming and mark nothing", async () => {
    await started()
    await send("the reply")
    const [p] = await injects()
    const list = (await as(b, "GET", "/v1/me/messages")).body
    expect(list.messages).toEqual([])
    expect(list.coming).toEqual(["1 message"])
    const read = (await as(b, "POST", "/v1/me/messages/read", {})).body
    expect(read.messages).toEqual([])
    expect(read.coming).toEqual(["1 message"])
    // they marked nothing: the wait still ends early
    expect((await wait(5)).coming).toEqual(["1 message"])
    // it is on its way until it is delivered, and list says so
    expect((await as(b, "GET", "/v1/me/messages")).body.coming).toEqual([
      "1 message",
    ])
    await delivered(p.payload.prompt_id)
    // with nothing on its way they say nothing of it
    const after = (await as(b, "GET", "/v1/me/messages")).body
    expect(after.coming).toBeUndefined()
    const read2 = (await as(b, "POST", "/v1/me/messages/read", {})).body
    expect(read2.coming).toBeUndefined()
    // History has the delivery, and that a wait ended early for it
    const h = (await owner("GET", "/v1/history?kind=injection.delivered")).body
      .history
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({
      agent: "team:b",
      data: { id: p.payload.prompt_id, ended_wait: true },
    })
    expect(typeof h[0].data.ms).toBe("number")
  })

  /*
   * The review before 1.6.5: the waits of one step begin together, and
   * each of them would hold the prompt back.
   */
  test("the waits of one step all end: a second one that begins with the first does not hold it", async () => {
    await started()
    await send("the reply")
    await injects()
    const [one, two] = await Promise.all([
      wait(5, { from: "team:a" }),
      wait(5, { from: "team:c" }),
    ])
    expect(one.coming).toEqual(["1 message"])
    expect(two.coming).toEqual(["1 message"])
    expect(Math.max(one.ms, two.ms)).toBeLessThan(2000)
    // and one that the step calls right after the first returned
    expect((await wait(5)).coming).toEqual(["1 message"])
  })

  test("the turn's end, a new turn's start, a cancelled prompt or a steer that failed: nothing is coming", async () => {
    // the turn ended: OpenCode starts a turn with the prompt, no wait runs
    await started()
    await send("one")
    await injects()
    expect(await coming()).toEqual(["1 message"])
    await ended()
    expect(await coming()).toBeUndefined()
    expect((await wait(1)).coming).toBeUndefined()
    // a turn's start with no end before it (a turn that follows a
    // compaction in its execution)
    await started()
    await send("two")
    await injects()
    expect(await coming()).toEqual(["1 message"])
    await started()
    expect(await coming()).toBeUndefined()
    // OpenCode cancelled the prompt before it reached the turn
    await send("three")
    const [p] = await injects()
    expect(await coming()).toEqual(["1 message"])
    await report(t, HOST, [
      {
        type: "input.cancelled",
        session: "ses_b",
        prompt: p.payload.prompt_id,
      },
    ])
    expect(await coming()).toBeUndefined()
    // a steer the plugin could not deliver: its message waits again
    const id = await send("four")
    await injects(false)
    t.server.tick()
    expect(await coming()).toBeUndefined()
    expect((await wait(1, { from: "nobody" })).coming).toBeUndefined()
    // and a wait takes it
    const res = await wait(5)
    expect(res.coming).toBeUndefined()
    expect(res.messages.map((m: any) => m.id)).toContain(id)
  })

  /*
   * The review before 1.6.5: a report is believed only for the prompt's
   * own session; and what a plugin no longer knows is not waited for.
   */
  test("another session's report changes nothing; a plugin that lost its events, or a new one, ends it; the same one's hello does not", async () => {
    await started()
    await send("one")
    const [p] = await injects()
    await delivered(p.payload.prompt_id, "ses_a")
    await delivered(p.payload.prompt_id, "ses_unknown")
    expect(await coming()).toEqual(["1 message"])
    // the plugin's event stream ended and began again
    await report(t, HOST, [{ type: "inputs.unknown" }])
    expect(await coming()).toBeUndefined()
    expect(
      (await owner("GET", "/v1/history?kind=injection.delivered")).body.history,
    ).toEqual([])
    // the same plugin says hello again (a poll of its failed): it still
    // reports its deliveries
    await send("two")
    await injects()
    expect(await coming()).toEqual(["1 message"])
    await hello(t, HOST, NEW)
    expect(await coming()).toEqual(["1 message"])
    // a new plugin (its OpenCode started again) knows of nothing that the
    // one before steered
    await hello(t, HOST, { ...NEW, instance: "inst-new" })
    expect(await coming()).toBeUndefined()
  })

  test("an agent that is renamed in mid-turn keeps what is on its way", async () => {
    await started()
    await send("the reply")
    const [p] = await injects()
    await as(b, "POST", "/v1/me/rename", { id: "team:renamed" })
    expect(await coming()).toEqual(["1 message"])
    expect((await wait(5)).coming).toEqual(["1 message"])
    await delivered(p.payload.prompt_id)
    const h = (await owner("GET", "/v1/history?kind=injection.delivered")).body
      .history
    expect(h[0]).toMatchObject({ agent: "team:renamed" })
  })
})

describe("what is steered while a wait is open", () => {
  beforeEach(() => server(NEW, "50%"))

  test("a compaction notice ends the wait at once, and so does each repeat", async () => {
    await started()
    // two waits of one step: neither holds the notice back
    const waiting = wait(5, { from: "team:a" })
    const other = wait(5, { from: "team:c" })
    await Bun.sleep(300)
    await report(t, HOST, [step(120_000)])
    const [p] = await injects()
    expect(p.payload.text).toStartWith(
      "[autocode] compaction next, during your turn\n",
    )
    const res = await waiting
    expect(res.messages).toEqual([])
    expect(res.coming).toEqual(["compaction next"])
    expect(res.ms).toBeLessThan(3000)
    const second = await other
    expect(second.coming).toEqual(["compaction next"])
    expect(second.ms).toBeLessThan(3000)
    await delivered(p.payload.prompt_id)
    // five steps later the notice comes again, into another open wait
    for (let i = 0; i < 4; i++) await report(t, HOST, [step(121_000 + i)])
    expect(await injects()).toEqual([])
    const again = wait(5, { from: "team:a" })
    await Bun.sleep(300)
    await report(t, HOST, [step(122_000)])
    const [r] = await injects()
    expect(r.payload.text).toStartWith(
      "[autocode] compaction next, again (1 of 3), during your turn\n",
    )
    expect((await again).coming).toEqual(["compaction next, again (1 of 3)"])
  })

  // The turn up to the step before the forced compaction: the notice,
  // its three repeats, each delivered, and four steps more.
  async function beforeForce(context: number) {
    await report(t, HOST, [step(context)])
    for (const p of await injects()) await delivered(p.payload.prompt_id)
    for (let n = 0; n < 3; n++) {
      for (let i = 0; i < 5; i++) await report(t, HOST, [step(context + i)])
      for (const p of await injects()) await delivered(p.payload.prompt_id)
    }
    for (let i = 0; i < 4; i++) await report(t, HOST, [step(context + i)])
    expect(await sent()).toEqual([])
  }
  // The step that brings the forced compaction, into two open waits.
  async function forced(context: number) {
    const waiting = wait(5, { from: "team:a" })
    const other = wait(5, { from: "team:c" })
    await Bun.sleep(300)
    await report(t, HOST, [step(context)])
    const out = await sent()
    expect(out.map((i) => i.type)).toEqual(["compact"])
    expect(out[0].payload).toMatchObject({ steer: true })
    for (const res of [await waiting, await other]) {
      expect(res.coming).toEqual(["a compaction of this session"])
      expect(res.ms).toBeLessThan(3000)
    }
  }

  test("the forced compaction ends the waits at once; a later wait waits; the next forced one ends a wait again", async () => {
    await started()
    await beforeForce(120_000)
    await forced(124_000)
    // still on its way (OpenCode has not said that it ended): list says
    // so, and a wait that begins later waits
    expect(await coming()).toEqual(["a compaction of this session"])
    await Bun.sleep(GRACE)
    const later = await wait(1)
    expect(later.coming).toBeUndefined()
    expect(later.ms).toBeGreaterThanOrEqual(900)
    // OpenCode says that it ended; the turn goes on from the summary
    t.server.tick()
    await report(t, HOST, [
      {
        type: "compaction.ended",
        session: "ses_b",
        ok: true,
        input: "msg_c1",
        reason: "manual",
      },
    ])
    await report(t, HOST, [step(20_000)])
    for (const p of await injects()) await delivered(p.payload.prompt_id)
    expect(await coming()).toBeUndefined()
    // and grows past the threshold again: the second forced compaction
    // ends a wait as the first did
    await beforeForce(130_000)
    await forced(134_000)
  })
})

describe("an older plugin", () => {
  beforeEach(() => server(OLD))

  test("it reports no delivery: nothing counts as on its way, and a wait waits as before", async () => {
    await started()
    const id = await send("the reply")
    const [p] = await injects()
    expect(p.payload.delivery).toBe("steer")
    expect((await view(id)).processed_via).toBe("steer")
    const res = await wait(1)
    expect(res.coming).toBeUndefined()
    expect(res.ms).toBeGreaterThanOrEqual(900)
    expect((await as(b, "GET", "/v1/me/messages")).body.coming).toBeUndefined()
  })
})

describe("a wait whose connection broke", () => {
  beforeEach(() => server(NEW))

  /*
   * Through 1.6.4 a wait took first and looked at its call's abort signal
   * after: a message that waited was marked read into a dead connection.
   * (Another Messages object on the server's database: the HTTP layer
   * cannot play a call that is cut off before its handler runs.)
   */
  test("it takes no message: what waits stays queued for the next read", async () => {
    const id = await send("stays")
    const db = t.server.db
    const messages = new Messages(
      db,
      new History(db, Date.now),
      Date.now,
      () => {},
      () => undefined as any,
      () => undefined as any,
      () => undefined as any,
      () => ({ every: 0, from: "none" }),
    )
    const res = await messages.wait("team:b", {}, 5, AbortSignal.abort())
    expect(res.messages).toEqual([])
    expect((await view(id)).state).toBe("queued")
    const read = (await as(b, "POST", "/v1/me/messages/read", {})).body
    expect(read.messages.map((m: any) => m.id)).toEqual([id])
  })
})
