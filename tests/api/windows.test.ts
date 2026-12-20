/*
 * A model's window, learned from what it refused (1.6.0; the owner,
 * 2026-12-19: "implement 2,3,6", of "The same work would stop a compaction
 * threshold from being set above a model's real window."). The window that
 * OpenCode lists cannot settle it (seen: one model listed 400,000 and took
 * 920,800), so Autocode learns it from the refusals: at once when the
 * error's text states the maximum; else when two refusals agree. No
 * agent's agent.compact_at on that model is then above 90% of it. The
 * owner is told once, and can forget it; a step that holds more than the
 * learned window forgets it too.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
const HOST = "m:1"
const MIN = 60_000
const BAD = "provider.invalid-request"
const MODEL = "gw/big"
// a refusal that names no number (seen 2026-12 on a plan's model)
const LONG =
  "context_length_exceeded: Your input exceeds the context window of " +
  "this model. Please adjust your input and try again."
// one that states the maximum
const STATED =
  "This model's maximum context length is 400000 tokens. However, your " +
  "messages resulted in 412345 tokens."

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
// One tick; what it sent (acked ok), oldest first.
async function tick(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out.filter((i) => i.type !== "check"))
    await ack(t, HOST, i.id, { ok: true })
  return out
}
const texts = (out: any[]) =>
  out.filter((i) => i.type === "inject").map((i) => i.payload.text as string)
const SESSION: Record<string, string> = { "team:a": "ses_a", "team:b": "ses_b" }
let steps = 0
// A turn that works, whose step holds so much context on a model.
const works = (context: number, id = "team:a", model = MODEL) =>
  report(t, HOST, [
    { type: "turn.started", session: SESSION[id] },
    {
      type: "cost",
      session: SESSION[id],
      usd: 0.01,
      context,
      limit: 1_000_000,
      model,
      effort: "high",
      step: `st_${++steps}`,
    },
    { type: "turn.ended", session: SESSION[id], outcome: "succeeded" },
  ])
// A turn that the provider refused as too long.
const refused = (message = LONG, id = "team:a") =>
  report(t, HOST, [
    { type: "turn.started", session: SESSION[id] },
    {
      type: "turn.ended",
      session: SESSION[id],
      outcome: "failed",
      error: BAD,
      error_message: message,
    },
  ])
// The recovery's compaction and its retry, then a turn that works.
async function mended(context: number, id = "team:a") {
  expect((await tick()).map((i) => i.type)).toContain("compact")
  await report(t, HOST, [
    { type: "turn.started", session: SESSION[id], by: "compaction" },
    { type: "turn.ended", session: SESSION[id], outcome: "succeeded" },
  ])
  expect(texts(await tick()).length).toBe(1)
  await works(context, id)
}
const windows = async (token = t.admin) =>
  (await call(t.url, token, "GET", "/v1/windows")).body.windows
const cost = async (id = "team:a") =>
  (await owner("GET", `/v1/agents/${id}`)).body.agent.cost
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert" && i.title.startsWith("Model "),
  )
const kinds = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history
    .map((h: any) => [h.agent ?? null, h.data])
    .reverse()
const compactAt = (value: unknown) =>
  owner("PATCH", "/v1/settings", { server: { "agent.compact_at": value } })
const iso = () => new Date(t.clock.now()).toISOString()

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.compact_at": 500_000,
      "agent.min_interval": "1s",
    },
  })
  await hello(t, HOST)
  await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await works(150_000)
})
afterEach(() => t.stop())

describe("a model's window is learned from what it refused", () => {
  test("nothing is learned from turns that work: no window, the threshold as it is set", async () => {
    expect(await windows()).toEqual([])
    expect(await cost()).toMatchObject({
      context: 150_000,
      compact_at: 500_000,
    })
    expect("compact_capped" in (await cost())).toBe(false)
  })

  test("a refusal that states the maximum teaches it at once: the cap is 90% of it, the owner is told", async () => {
    t.clock.advance(MIN)
    await refused(STATED)
    expect(await windows()).toEqual([
      {
        model: MODEL,
        window: 400_000,
        cap: 360_000,
        by: "text",
        learned_at: iso(),
        refused: null,
        held: 150_000,
        agents: 1,
      },
    ])
    expect(await cost()).toMatchObject({
      compact_at: 360_000,
      compact_capped: true,
      learned_window: 400_000,
    })
    expect(await kinds("window.learned")).toEqual([
      ["team:a", { model: MODEL, window: 400_000, cap: 360_000, by: "text" }],
    ])
    const told = await alerts()
    expect(told.map((i: any) => i.title)).toEqual([
      `Model ${MODEL} takes 400,000 tokens at most: its agents are ` +
        "compacted at 360,000 from now on",
    ])
    // an alert of the model's, not of the agent's
    expect(told[0].agent ?? null).toBeNull()
    expect(told[0].body).toBe(
      `OpenCode said:\n\n    ${STATED}\n\n` +
        "The provider said so as it refused a turn of team:a. No agent's " +
        "compaction threshold on this model is above 360,000 tokens from " +
        "now on (90% of that), whatever agent.compact_at says; a lower " +
        "one stays. To forget it: Forget under Model Windows on the " +
        `Settings tab, or \`autocode windows clear ${MODEL}\`. It is also ` +
        "forgotten when a session on the model holds more than that.",
    )
    // said again: nothing new
    await mended(100_000)
    t.clock.advance(MIN)
    await refused(STATED)
    expect((await alerts()).length).toBe(1)
    expect((await kinds("window.learned")).length).toBe(1)
  })

  test("the output that the refusal says was asked for is taken off", async () => {
    // a model that has held little
    await works(9_000, "team:a", "gw/small")
    await refused(
      "litellm.ContextWindowExceededError: This model's maximum context " +
        "length is 32768 tokens. However, you requested 21662 output " +
        "tokens and your prompt contains at least 11107 input tokens",
    )
    expect(await windows()).toMatchObject([
      { model: "gw/small", window: 11_106, cap: 9_995, by: "text" },
    ])
  })

  test("a stated maximum below what the model is known to have taken is not believed", async () => {
    // the agent's session holds 150,000 on the model
    await refused(STATED.replace("400000", "100000"))
    expect((await windows())[0]).toMatchObject({
      window: null,
      refused: { context: 150_000 },
    })
    expect(await alerts()).toEqual([])
  })

  test("one refusal without a number is remembered, and teaches nothing: it may have been one large input", async () => {
    await works(380_000)
    t.clock.advance(MIN)
    await refused()
    expect(await windows()).toEqual([
      {
        model: MODEL,
        window: null,
        cap: null,
        by: null,
        learned_at: null,
        refused: { context: 380_000, at: iso(), agent: "team:a" },
        held: 380_000,
        agents: 1,
      },
    ])
    expect(await alerts()).toEqual([])
    expect(await kinds("window.refused")).toEqual([
      ["team:a", { model: MODEL, context: 380_000 }],
    ])
    expect(await kinds("window.learned")).toEqual([])
    expect(await cost()).toMatchObject({ compact_at: 500_000 })
  })

  test("a second refusal that agrees, from another error state, teaches the window: the larger of the two", async () => {
    await works(380_000)
    await refused()
    await mended(60_000)
    await works(391_000)
    t.clock.advance(MIN)
    await refused()
    expect(await windows()).toEqual([
      {
        model: MODEL,
        window: 391_000,
        cap: 351_900,
        by: "twice",
        learned_at: iso(),
        refused: null,
        held: 391_000,
        agents: 1,
      },
    ])
    expect(await kinds("window.learned")).toEqual([
      ["team:a", { model: MODEL, window: 391_000, cap: 351_900, by: "twice" }],
    ])
    const told = await alerts()
    expect(told.map((i: any) => i.title)).toEqual([
      `Model ${MODEL} takes 391,000 tokens at most: its agents are ` +
        "compacted at 351,900 from now on",
    ])
    expect(told[0].body).toStartWith(
      "It refused a larger context twice: sessions that held 380,000 and " +
        "391,000 tokens were refused their next request (the last one " +
        "team:a's), and the model is not known to have taken more. No " +
        "agent's compaction threshold on this model is above 351,900 " +
        "tokens from now on (90% of that)",
    )
    expect(await cost()).toMatchObject({
      compact_at: 351_900,
      compact_capped: true,
      learned_window: 391_000,
    })
  })

  test("the retry after the compaction that is refused again, and the owner's Retry, do not count as a second refusal", async () => {
    await works(380_000)
    await refused()
    expect((await tick()).map((i) => i.type)).toContain("compact")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "compaction" },
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    expect(texts(await tick()).length).toBe(1)
    await refused()
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
    await tick()
    await refused()
    expect((await windows())[0]).toMatchObject({
      window: null,
      refused: { context: 380_000 },
    })
    expect((await kinds("window.refused")).length).toBe(1)
  })

  /*
   * The review before 1.6.0. As first built, "the first such failure of
   * its error state" was taken from the failure before: another kind of
   * failure between two refusals of the SAME request made the second
   * count, and one session taught a window "twice".
   */
  test("the review: another kind of failure between two refusals in one error state: still one refusal, and no window", async () => {
    await works(380_000)
    await refused()
    expect((await tick()).map((i) => i.type)).toContain("compact")
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "compaction" },
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    expect(texts(await tick()).length).toBe(1)
    // the retry fails in another way
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: "provider.internal",
      },
    ])
    t.clock.advance(2 * MIN)
    expect(texts(await tick()).length).toBe(1)
    // and the next one is refused as too long again: the same request
    await refused()
    expect((await windows())[0]).toMatchObject({
      window: null,
      refused: { context: 380_000 },
    })
    expect((await kinds("window.refused")).length).toBe(1)
    expect(await kinds("window.learned")).toEqual([])
    expect(await alerts()).toEqual([])
  })

  /*
   * The review before 1.6.0. What a session holds was measured on the
   * model of its last step. An agent that moved to a model with a smaller
   * window (the model fallback, or the owner's change) and is refused
   * there said nothing of what THAT model has taken: as first built, its
   * context made the stated maximum unbelievable and was written down as
   * taken by the new model.
   */
  test("the review: what an agent held on another model does not count for the model it moved to: the stated maximum is believed", async () => {
    await works(300_000)
    // its next turn starts on a smaller model, and is refused there
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", model: "gw/small" },
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: BAD,
        error_message: "prompt is too long: 300000 tokens > 200000 maximum",
      },
    ])
    expect(await windows()).toEqual([
      {
        model: "gw/small",
        window: 200_000,
        cap: 180_000,
        by: "text",
        learned_at: iso(),
        refused: null,
        // nothing is known of what it took
        held: 0,
        agents: 1,
      },
    ])
    // and a refusal without a number there is not remembered at a
    // context that another model's steps measured
    expect(
      (await owner("POST", "/v1/windows", { model: "gw/small", clear: true }))
        .status,
    ).toBe(200)
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
    await tick()
    await refused()
    expect(await windows()).toEqual([])
    expect(await kinds("window.refused")).toEqual([])
  })

  test("two refusals that differ by more than a fifth teach nothing: the second is remembered", async () => {
    await works(380_000)
    await refused()
    await mended(60_000)
    await works(290_000)
    t.clock.advance(MIN)
    await refused()
    expect((await windows())[0]).toMatchObject({
      window: null,
      refused: { context: 290_000, at: iso() },
      held: 380_000,
    })
    expect(await alerts()).toEqual([])
  })

  test("two refusals that agree teach nothing when the model is known to have taken much more: both were single inputs", async () => {
    // another agent's session holds 500,000 on the same model
    await registered(t, HOST, "ses_b", "team:b")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await works(500_000, "team:b")
    await refused()
    await mended(60_000)
    await works(160_000)
    await refused()
    expect((await windows())[0]).toMatchObject({
      window: null,
      refused: { context: 160_000 },
      held: 500_000,
      agents: 2,
    })
    expect(await alerts()).toEqual([])
  })

  test("a refusal of a session that holds little, or nothing known, is not remembered", async () => {
    await works(9_000)
    await refused()
    expect(await windows()).toEqual([])
    expect(await kinds("window.refused")).toEqual([])
  })
})

describe("the cap", () => {
  beforeEach(async () => {
    await refused(STATED)
    await mended(100_000)
  })

  test("it holds for a number, a share of the window and an entry for the model; a lower threshold and off stay", async () => {
    expect((await cost()).compact_at).toBe(360_000)
    // 90% of the 1,000,000 that OpenCode lists
    await compactAt("90%")
    expect(await cost()).toMatchObject({
      compact_at: 360_000,
      compact_capped: true,
    })
    await compactAt("50% max 500000, gw/*=450000")
    expect(await cost()).toMatchObject({
      compact_at: 360_000,
      compact_capped: true,
    })
    // a lower one is the owner's own
    await compactAt(300_000)
    const lower = await cost()
    expect(lower.compact_at).toBe(300_000)
    expect("compact_capped" in lower).toBe(false)
    expect("learned_window" in lower).toBe(false)
    await compactAt("off")
    expect((await cost()).compact_at).toBeNull()
    // an agent on another model is not capped
    await compactAt(500_000)
    await registered(t, HOST, "ses_b", "team:b")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await works(100_000, "team:b", "gw/other")
    expect((await cost("team:b")).compact_at).toBe(500_000)
  })

  test("an agent past the cap is compacted, and its notice says which threshold that is", async () => {
    await works(370_000)
    t.clock.advance(MIN)
    const [notice] = texts(await tick())
    expect(notice).toStartWith("[autocode] compaction next\n\n")
    expect(notice).toContain(
      "Your session's context is 370,000 tokens, past its compaction " +
        "threshold of 360,000 (90% of the 400,000 tokens that your model " +
        "takes, as Autocode learned from a refusal; agent.compact_at " +
        "allows more).",
    )
  })
})

describe("forgetting a learned window", () => {
  beforeEach(async () => {
    await refused(STATED)
    await mended(100_000)
  })

  test("the owner clears it: the threshold is the setting's again, the alert closes; only the admin token may", async () => {
    const agentToken = await sessionToken(t, HOST, "ses_a")
    for (const token of [t.consumer, agentToken]) {
      const no = await call(t.url, token, "POST", "/v1/windows", {
        model: MODEL,
        clear: true,
      })
      expect(no.status).toBe(403)
    }
    const res = await owner("POST", "/v1/windows", {
      model: MODEL,
      clear: true,
    })
    expect(res.status).toBe(200)
    expect(res.body.windows).toEqual([])
    expect(await windows()).toEqual([])
    expect((await cost()).compact_at).toBe(500_000)
    expect(await alerts()).toEqual([])
    expect(await kinds("window.forgotten")).toEqual([
      [null, { model: MODEL, window: 400_000, by: "owner" }],
    ])
    // nothing to clear, and a body that is wrong
    const none = await owner("POST", "/v1/windows", {
      model: MODEL,
      clear: true,
    })
    expect(none.status).toBe(404)
    expect(none.body.error.code).toBe("no_window")
    for (const bad of [
      { model: MODEL },
      { model: MODEL, clear: false },
      { model: "nomodel", clear: true },
      { model: MODEL, clear: true, window: 5 },
    ])
      expect(
        (await owner("POST", "/v1/windows", bad)).status,
        JSON.stringify(bad),
      ).toBe(400)
    // all that was known of the model went: learned anew at the next
    // refusal, with what its sessions hold now
    t.clock.advance(MIN)
    await refused(STATED)
    expect((await windows())[0]).toMatchObject({
      window: 400_000,
      held: 100_000,
    })
  })

  test("a step that holds more than the learned window forgets it: it cannot be right", async () => {
    await compactAt("off")
    await works(399_000)
    expect((await windows())[0].window).toBe(400_000)
    await works(410_000)
    expect(await windows()).toEqual([])
    expect(await alerts()).toEqual([])
    expect(await kinds("window.forgotten")).toEqual([
      ["team:a", { model: MODEL, window: 400_000, by: "held", held: 410_000 }],
    ])
  })

  test("learned again with another number: the cap follows, one alert", async () => {
    t.clock.advance(MIN)
    await refused(STATED.replace("400000", "300000"))
    expect((await windows())[0]).toMatchObject({
      window: 300_000,
      cap: 270_000,
    })
    expect((await alerts()).map((i: any) => i.title)).toEqual([
      `Model ${MODEL} takes 300,000 tokens at most: its agents are ` +
        "compacted at 270,000 from now on",
    ])
  })

  test("the machines' token reads the list; an agent's token does not", async () => {
    expect((await windows(t.consumer)).length).toBe(1)
    const agentToken = await sessionToken(t, HOST, "ses_a")
    expect((await call(t.url, agentToken, "GET", "/v1/windows")).status).toBe(
      403,
    )
  })
})

describe("a window that OpenCode lists, and what the model has taken", () => {
  /*
   * 1.6.1 (the owner, 2026-12-19: "ok, for now impl busy, 1, 3"; 1 was the
   * wrong figure in an agent's status: "of the model's 400,000" for a
   * model that had taken 762,626 tokens). The window that OpenCode lists
   * was dropped only while a session held more than it: after the
   * compaction the session was small, and the same wrong window was taken
   * again.
   */
  // a model that the agents have not had: its window is taken at its
  // first saying
  const LISTED = "gw/listed"
  const listed = (context: number, limit: number, id = "team:a") =>
    report(t, HOST, [
      { type: "turn.started", session: SESSION[id], model: LISTED, limit },
      {
        type: "cost",
        session: SESSION[id],
        usd: 0.01,
        context,
        limit,
        model: LISTED,
        effort: "high",
        step: `st_${++steps}`,
      },
      { type: "turn.ended", session: SESSION[id], outcome: "succeeded" },
    ])

  test("1.6.1: a listed window below what the model has EVER taken is not taken again after a compaction", async () => {
    await compactAt("off")
    // the list says 400,000, and the session holds less: taken
    await listed(150_000, 400_000)
    expect((await cost()).context_limit).toBe(400_000)
    // it grows past it: the window was wrong, and is forgotten
    await listed(762_626, 400_000)
    expect((await cost()).context_limit).toBeNull()
    // a compaction: the session is small again. The list still says
    // 400,000, at the turn's start and at the step: not believed any more
    await listed(60_000, 400_000)
    expect((await cost()).context_limit).toBeNull()
    await listed(70_000, 400_000)
    t.clock.advance(11 * MIN)
    await listed(80_000, 400_000)
    expect((await cost()).context_limit).toBeNull()
    // History says it once (the review before 1.6.1: nothing else shows
    // why the window is not known): when what the model took before alone
    // kept the window out, not while the session still held more
    expect(await kinds("window.disbelieved")).toEqual([
      ["team:a", { model: LISTED, listed: 400_000, took: 762_626 }],
    ])
    // one that the model has not outgrown is taken at once
    await listed(90_000, 1_000_000)
    expect((await cost()).context_limit).toBe(1_000_000)
    // and nothing was learned: no refusal came
    expect(await windows()).toEqual([])
  })

  test("1.6.1: what a model took is kept across a restart of the server", async () => {
    // a data folder of the test's own
    await t.stop()
    const dir = mkdtempSync(join(tmpdir(), "autocode-took-"))
    try {
      t = await testServer({ dataDir: dir })
      await hello(t, HOST)
      await registered(t, HOST, "ses_a", "team:a")
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      await listed(762_626, 1_000_000)
      await listed(60_000, 1_000_000)
      const clock = t.clock
      await t.stop()
      t = await testServer({ dataDir: dir, clock })
      await hello(t, HOST)
      // another model's turn between, so that 400,000 is no lowering of a
      // known window but a first saying
      await works(50_000)
      await listed(70_000, 400_000)
      expect((await cost()).context_limit).toBeNull()
    } finally {
      await t.stop()
      rmSync(dir, { recursive: true, force: true })
      // the file's afterEach stops it again: a fresh one to stop
      t = await testServer()
    }
  })

  test("1.6.1: a step forgets a known window that is below what the model has taken (another session's too)", async () => {
    await compactAt("off")
    await registered(t, HOST, "ses_b", "team:b")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await listed(150_000, 400_000)
    expect((await cost()).context_limit).toBe(400_000)
    // another session on the model takes more, and is compacted
    await listed(500_000, 1_000_000, "team:b")
    await listed(40_000, 1_000_000, "team:b")
    // team:a's next step: its 400,000 cannot be right
    await listed(160_000, 400_000)
    expect((await cost()).context_limit).toBeNull()
  })

  test("1.6.1: the owner clears what a model took, with nothing learned: a smaller window is believed again", async () => {
    await compactAt("off")
    await listed(762_626, 1_000_000)
    await listed(60_000, 400_000)
    // (a lower window for the same model needs two sayings; it is refuted
    // anyway)
    t.clock.advance(11 * MIN)
    await listed(60_000, 400_000)
    expect((await cost()).context_limit).toBe(1_000_000)
    expect(await windows()).toEqual([])
    const res = await owner("POST", "/v1/windows", {
      model: LISTED,
      clear: true,
    })
    expect(res.status).toBe(200)
    // the answer says what went (the review: the command's text said
    // that a learned window was forgotten)
    expect(res.body.forgotten).toEqual({
      model: LISTED,
      window: null,
      held: 762_626,
    })
    expect(await kinds("window.forgotten")).toEqual([
      [null, { model: LISTED, window: null, by: "owner" }],
    ])
    // the model's window became smaller in truth: said twice, ten minutes
    // apart, it is taken now
    await listed(60_000, 400_000)
    t.clock.advance(11 * MIN)
    await listed(60_000, 400_000)
    expect((await cost()).context_limit).toBe(400_000)
    // a model of which nothing is kept: as before
    const none = await owner("POST", "/v1/windows", {
      model: "gw/never",
      clear: true,
    })
    expect(none.status).toBe(404)
    expect(none.body.error.code).toBe("no_window")
  })
})
