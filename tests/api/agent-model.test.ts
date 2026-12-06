/*
 * An agent's model as the server learns it (1.1.0-rc7): at a turn's start
 * already, not only when its first step ends; History says when it changed
 * (agent.model); and for a claude-agent session, which model answered and
 * which was asked for.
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
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
const HOST = "m:1"

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const agent = async () => (await owner("GET", "/v1/agents/team:a")).body.agent
const changes = async () =>
  (await owner("GET", "/v1/history?kind=agent.model")).body.history
    .map((h: any) => [h.agent, h.data])
    .reverse()

let steps = 0
const step = (more: Record<string, unknown> = {}) => ({
  type: "cost",
  session: "ses_a",
  usd: 0.01,
  context: 1000,
  limit: 200_000,
  model: "fake/main",
  model_name: "Main 1",
  effort: "high",
  step: `st_${++steps}`,
  ...more,
})
const started = (more: Record<string, unknown> = {}) => ({
  type: "turn.started",
  session: "ses_a",
  by: "user",
  ...more,
})

beforeEach(async () => {
  steps = 0
  t = await testServer()
  await hello(t, HOST)
  await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("the model at a turn's start", () => {
  test("a turn's start says the session's model: the agent shows it before any step ends", async () => {
    await report(t, HOST, [
      started({
        model: "hub/kimi-k3",
        model_name: "Kimi K3",
        limit: 256_000,
        effort: "max",
      }),
    ])
    expect(await agent()).toMatchObject({
      model: "hub/kimi-k3",
      model_name: "Kimi K3",
      effort: "max",
      status: "working",
    })
    expect((await agent()).cost.context_limit).toBe(256_000)
    // the context is a step's to say
    expect((await agent()).cost.context).toBeNull()
    // a start that says no model (the session could not be read, an older
    // plugin) keeps what is known
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
      started(),
    ])
    expect(await agent()).toMatchObject({ model: "hub/kimi-k3", effort: "max" })
    // "" says the model runs with no effort; a missing name keeps the name
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
      started({ model: "hub/kimi-k3", effort: "" }),
    ])
    expect(await agent()).toMatchObject({
      model: "hub/kimi-k3",
      model_name: "Kimi K3",
      effort: null,
    })
  })

  test("History says agent.model when the model or the effort becomes another; not for the first one", async () => {
    await report(t, HOST, [started(), step()])
    expect(await changes()).toEqual([])
    // the same again: nothing
    await report(t, HOST, [
      step(),
      started({ model: "fake/main", effort: "high" }),
    ])
    expect(await changes()).toEqual([])
    // another model at a turn's start; another effort at a step
    await report(t, HOST, [
      started({ model: "hub/kimi-k3", model_name: "Kimi K3", effort: "high" }),
      step({ model: "hub/kimi-k3", model_name: "Kimi K3", effort: "max" }),
      // a Subagent's step on another model changes nothing of the agent's
      step({ model: "fake/small", context: undefined, sub: "ses_kid" }),
    ])
    expect(await changes()).toEqual([
      [
        "team:a",
        {
          model: "hub/kimi-k3",
          effort: "high",
          was_model: "fake/main",
          was_effort: "high",
        },
      ],
      [
        "team:a",
        {
          model: "hub/kimi-k3",
          effort: "max",
          was_model: "hub/kimi-k3",
          was_effort: "high",
        },
      ],
    ])
  })

  // The review before 1.1.0-rc7: a turn's start is the plugin's word, and
  // what it says is checked before anything is kept.
  test("a turn's start whose model or window is none changes nothing", async () => {
    await report(t, HOST, [
      started({ model: "hub/kimi-k3", limit: 256_000, effort: "max" }),
    ])
    const view = async () => {
      const a = await agent()
      return [a.model, a.effort, a.cost.context_limit]
    }
    expect(await view()).toEqual(["hub/kimi-k3", "max", 256_000])
    for (const bad of [
      // a window that is none: the model is taken, the window stays
      { model: "hub/kimi-k3", limit: 1e300 },
      { model: "hub/kimi-k3", limit: 2.5 },
      { model: "hub/kimi-k3", limit: -5 },
      { model: "hub/kimi-k3", limit: "x" },
      { model: "hub/kimi-k3", limit: 100_000_001 },
      // a model that is none: nothing of the event is taken
      { model: "x".repeat(10_000), limit: 123_456, effort: "low" },
      { model: "", limit: 123_456 },
      { model: 5, limit: 123_456 },
    ])
      await report(t, HOST, [
        { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
        started(bad),
      ])
    expect(await view()).toEqual(["hub/kimi-k3", "max", 256_000])
    expect(await changes()).toEqual([])
  })

  test("a run's model is its job's: no agent.model for a run whose steps change models", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      prompt: "Summarize the mail.",
      trigger: "fire-only",
    })
    expect((await owner("POST", "/v1/jobs/mail/run", {})).status).toBe(201)
    for (let n = 0; n < 2; n++) {
      t.server.tick()
      for (const i of await instructions(t, HOST))
        await ack(
          t,
          HOST,
          i.id,
          i.type === "spawn" ? { session: "ses_run" } : { ok: true },
        )
    }
    await report(t, HOST, [
      started({ session: "ses_run", model: "fake/main" }),
      step({ session: "ses_run" }),
      step({ session: "ses_run", model: "fake/other", effort: "low" }),
      { type: "turn.ended", session: "ses_run", outcome: "succeeded" },
      started({ session: "ses_run", model: "fake/third" }),
    ])
    expect(await changes()).toEqual([])
  })
})

/*
 * 1.4.1 (the owner, 2026-12-05: "why messages to ... state that
 * "agent.compact_at" is 100,000??"). A plugin said a window of 200,000 for
 * sessions on a model of 1,000,000 (OpenCode's list of the Claude Agent
 * provider's models was wrong for a while), one of them holding 404,856
 * tokens then, and half of that window compacted them at 100,000. A session
 * cannot hold more than its model's window: a window smaller than the
 * context the session holds is wrong, and is not taken.
 */
describe("a window smaller than the context the session holds", () => {
  const fable = { model: "claude-agent/fable", model_name: "Fable 5.2" }
  const cost = async () => (await agent()).cost
  const costOf = async (id: string) =>
    (await owner("GET", `/v1/agents/${id}`)).body.agent.cost
  const another = async (session: string, id: string) => {
    await registered(t, HOST, session, id)
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  }

  test("a step that held more than the window said with it keeps the window that was known", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 380_000 }),
    ])
    expect(await cost()).toMatchObject({
      context: 380_000,
      context_limit: 1_000_000,
      compact_at: 500_000,
    })
    await report(t, HOST, [
      step({ ...fable, limit: 200_000, context: 404_856 }),
    ])
    expect(await cost()).toMatchObject({
      context: 404_856,
      context_limit: 1_000_000,
      compact_at: 500_000,
    })
  })

  test("with no window known before, it stays not known: the setting's cap holds", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 200_000, context: 404_856 }),
    ])
    expect(await cost()).toMatchObject({
      context: 404_856,
      context_limit: null,
      compact_at: 500_000,
    })
  })

  test("a known window that a step outgrew is forgotten", async () => {
    // the turn starts on a model new to the agent: its window is taken
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect((await cost()).context_limit).toBe(200_000)
    // its first step held twice as much: the window was wrong
    await report(t, HOST, [
      step({ ...fable, limit: 200_000, context: 404_856 }),
    ])
    expect(await cost()).toMatchObject({
      context_limit: null,
      compact_at: 500_000,
    })
    // the right one is taken when it comes
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 405_000 }),
    ])
    expect((await cost()).context_limit).toBe(1_000_000)
  })

  test("a turn's start does not take a window smaller than the context of the last step", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 404_856 }),
    ])
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect(await cost()).toMatchObject({
      context_limit: 1_000_000,
      compact_at: 500_000,
    })
    // a larger one is taken at once
    await report(t, HOST, [started({ ...fable, limit: 2_000_000 })])
    expect((await cost()).context_limit).toBe(2_000_000)
  })

  /*
   * The review of the fix. The agents that were compacted at 100,000 held
   * about that much themselves: under the wrong window of 200,000, so their
   * own context refuted nothing. Another session on the same model held
   * 500,000 at that time.
   */
  test("a window smaller than what another agent on the same model holds is not taken", async () => {
    await registered(t, HOST, "ses_b", "team:b")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await report(t, HOST, [
      step({ ...fable, session: "ses_b", limit: 1_000_000, context: 480_000 }),
    ])
    // the first the server hears of team:a's model: a turn's start
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect((await cost()).context_limit).toBeNull()
    // and its step, which holds less than that window itself
    await report(t, HOST, [
      step({ ...fable, limit: 200_000, context: 103_614 }),
    ])
    expect(await cost()).toMatchObject({
      context: 103_614,
      context_limit: null,
      compact_at: 500_000,
    })
    // on another model nobody holds more: its window is taken
    await report(t, HOST, [
      step({ model: "hub/small", limit: 200_000, context: 104_000 }),
    ])
    expect(await cost()).toMatchObject({
      context_limit: 200_000,
      compact_at: 100_000,
    })
  })

  /*
   * The review of the fix: OpenCode's list can be wrong at any turn's
   * start, and a session under the wrong window has nothing to refute it
   * with. One saying does not lower the window of the model the agent has.
   */
  test("the same model's window is lowered only when two turn starts in a row say so; a step never lowers it", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 50_000 }),
    ])
    const window = async () => (await cost()).context_limit
    // one start says less: not taken; nor from the steps of that turn
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect(await window()).toBe(1_000_000)
    await report(t, HOST, [step({ ...fable, limit: 200_000, context: 60_000 })])
    expect(await cost()).toMatchObject({
      context: 60_000,
      context_limit: 1_000_000,
      compact_at: 500_000,
    })
    // the next start says the old window: the run of two is broken
    t.clock.advance(10 * 60_000)
    await report(t, HOST, [started({ ...fable, limit: 1_000_000 })])
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect(await window()).toBe(1_000_000)
    // a second saying right after the first is the same wrong moment (a
    // Subagent's result or a waiting wake starts a turn within seconds)
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    t.clock.advance(9 * 60_000)
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect(await window()).toBe(1_000_000)
    // two in a row, ten minutes apart: the model's window did become smaller
    t.clock.advance(60_000)
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect(await cost()).toMatchObject({
      context_limit: 200_000,
      compact_at: 100_000,
    })
    // another model's window is taken at once, a smaller one too
    await report(t, HOST, [started({ model: "hub/small", limit: 128_000 })])
    expect(await window()).toBe(128_000)
  })

  /*
   * The last look of the review. A context says something of the model it
   * was measured on only: an agent whose model became another without a
   * step still holds what it held on the old one.
   */
  test("an agent that moved to another model: what it held on the old one refutes nothing of the new one's window, for it or for another agent", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 450_000 }),
    ])
    // its turn starts on a smaller model: that window is taken at once
    await report(t, HOST, [started({ model: "hub/small", limit: 200_000 })])
    expect(await cost()).toMatchObject({
      context: 450_000,
      context_limit: 200_000,
      compact_at: 100_000,
    })
    // and for an agent new to that model
    await another("ses_b", "team:b")
    await report(t, HOST, [
      started({ session: "ses_b", model: "hub/small", limit: 200_000 }),
    ])
    expect((await costOf("team:b")).context_limit).toBe(200_000)
    // its first step on the new model says what it holds there: that counts
    await report(t, HOST, [
      step({ model: "hub/small", limit: 200_000, context: 180_000 }),
    ])
    await another("ses_c", "team:c")
    await report(t, HOST, [
      started({ session: "ses_c", model: "hub/small", limit: 128_000 }),
    ])
    expect((await costOf("team:c")).context_limit).toBeNull()
  })

  test("an agent that went to another model and back without a step still refutes a smaller window for the model it came from", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 450_000 }),
    ])
    await report(t, HOST, [started({ model: "hub/small", limit: 200_000 })])
    expect((await cost()).context_limit).toBe(200_000)
    // back, and OpenCode's list is wrong at that moment: what the agent
    // holds was measured on this model
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect(await cost()).toMatchObject({
      context: 450_000,
      context_limit: null,
      compact_at: 500_000,
    })
  })

  // A window belongs to its model: the old one's is not kept for the new.
  test("another model that says no window, or one that is refuted: the window is not known, not the old model's", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 150_000 }),
    ])
    // a step on another model, with no window
    await report(t, HOST, [
      step({ model: "hub/small", limit: undefined, context: 150_000 }),
    ])
    expect(await cost()).toMatchObject({
      context_limit: null,
      compact_at: 500_000,
    })
    // back, by a turn's start that says no window
    await report(t, HOST, [started({ ...fable, limit: 1_000_000 })])
    expect((await cost()).context_limit).toBe(1_000_000)
    await report(t, HOST, [started({ model: "hub/small" })])
    expect((await cost()).context_limit).toBeNull()
    // and by one whose window another agent on that model refutes
    await another("ses_b", "team:b")
    await report(t, HOST, [
      step({
        session: "ses_b",
        model: "hub/big",
        limit: 400_000,
        context: 300_000,
      }),
    ])
    await report(t, HOST, [started({ ...fable, limit: 1_000_000 })])
    await report(t, HOST, [started({ model: "hub/big", limit: 200_000 })])
    expect((await cost()).context_limit).toBeNull()
  })

  test("a Subagent's step, which says no context, leaves the agent's window alone", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 404_856 }),
    ])
    await report(t, HOST, [
      step({ model: "hub/small", limit: 128_000, context: undefined }),
    ])
    expect(await cost()).toMatchObject({
      context: 404_856,
      context_limit: 1_000_000,
    })
  })

  test("a window that fits is taken as before: a smaller model's from its first step", async () => {
    await report(t, HOST, [
      step({ ...fable, limit: 1_000_000, context: 150_000 }),
    ])
    await report(t, HOST, [
      step({ model: "hub/small", limit: 200_000, context: 150_000 }),
    ])
    expect(await cost()).toMatchObject({
      context: 150_000,
      context_limit: 200_000,
      compact_at: 100_000,
    })
  })
})

describe("the model that answered", () => {
  const answered = (model: unknown, requested?: unknown) => ({
    type: "answered",
    session: "ses_a",
    model,
    ...(requested === undefined ? {} : { requested }),
  })

  test("the agent's views carry the answering model and the one asked for; History says when they differ or change", async () => {
    await report(t, HOST, [started({ model: "claude-agent/fable" })])
    expect(await agent()).toMatchObject({
      answered_model: null,
      requested_model: null,
    })
    await report(t, HOST, [answered("claude-fable-5-2", "claude-fable-5-2")])
    expect(await agent()).toMatchObject({
      answered_model: "claude-fable-5-2",
      requested_model: "claude-fable-5-2",
    })
    const row = (await owner("GET", "/v1/costs")).body.agents[0]
    expect(row).toMatchObject({
      answered_model: "claude-fable-5-2",
      requested_model: "claude-fable-5-2",
    })
    // as asked, and the first one known: nothing to record
    expect(await changes()).toEqual([])
    // another model answers than the one asked for
    await report(t, HOST, [
      answered("claude-opus-4-8", "claude-fable-5-2"),
      // said again: once
      answered("claude-opus-4-8", "claude-fable-5-2"),
    ])
    expect(await agent()).toMatchObject({
      answered_model: "claude-opus-4-8",
      requested_model: "claude-fable-5-2",
    })
    // and back
    await report(t, HOST, [answered("claude-fable-5-2", "claude-fable-5-2")])
    expect(await changes()).toEqual([
      [
        "team:a",
        {
          answered: "claude-opus-4-8",
          requested: "claude-fable-5-2",
          was_answered: "claude-fable-5-2",
        },
      ],
      [
        "team:a",
        {
          answered: "claude-fable-5-2",
          requested: "claude-fable-5-2",
          was_answered: "claude-opus-4-8",
        },
      ],
    ])
  })

  test("a first answer by another model than asked is recorded; one without a requested model is kept without it", async () => {
    await report(t, HOST, [
      started({ model: "claude-agent/fable" }),
      answered("claude-opus-5", "claude-fable-5-2"),
    ])
    expect(await changes()).toEqual([
      [
        "team:a",
        {
          answered: "claude-opus-5",
          requested: "claude-fable-5-2",
          was_answered: null,
        },
      ],
    ])
    await report(t, HOST, [answered("claude-opus-5")])
    expect(await agent()).toMatchObject({
      answered_model: "claude-opus-5",
      requested_model: null,
    })
  })

  test("what is no model's name is passed over; the two go when the agent moves to another provider", async () => {
    await report(t, HOST, [
      started({ model: "claude-agent/fable" }),
      answered("claude-fable-5-2", "claude-fable-5-2"),
    ])
    for (const bad of ["", 3, null, "x".repeat(300), "a b", "<synthetic>"])
      await report(t, HOST, [answered(bad, "claude-fable-5-2")])
    expect(await agent()).toMatchObject({
      answered_model: "claude-fable-5-2",
      requested_model: "claude-fable-5-2",
    })
    // a session nobody registered says nothing, and the events after it in
    // its batch still count
    const batch = await report(t, HOST, [
      { ...answered("claude-x"), session: "ses_nobody" },
      answered("claude-opus-4-8", "claude-fable-5-2"),
    ])
    expect(batch.status).toBe(200)
    expect(await agent()).toMatchObject({ answered_model: "claude-opus-4-8" })
    expect(
      (await owner("GET", "/v1/agents")).body.agents.map((x: any) => x.id),
    ).toEqual(["team:a"])
    // on the claude-agent provider they stay; on another they go
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
      started({ model: "claude-agent/fable" }),
    ])
    expect((await agent()).answered_model).toBe("claude-opus-4-8")
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
      started({ model: "hub/kimi-k3" }),
    ])
    expect(await agent()).toMatchObject({
      answered_model: null,
      requested_model: null,
    })
    // and an agent on another provider, or whose model is not known, has
    // no answering model: the plugin's word is not taken for it
    await report(t, HOST, [answered("claude-fable-5-2", "claude-fable-5-2")])
    expect((await agent()).answered_model).toBeNull()
  })

  test("an agent whose model is not known yet has no answering model", async () => {
    await report(t, HOST, [answered("claude-fable-5-2", "claude-fable-5-2")])
    expect(await agent()).toMatchObject({
      model: null,
      answered_model: null,
      requested_model: null,
    })
  })
})

/*
 * 1.4.3 (the owner picked it from the open points, 2026-12-05). What a
 * change of model leaves behind was kept in the server's memory (1.4.1):
 * the model an agent's context was measured on with the window it had
 * then, and a smaller window that a turn's start said once. A restart of
 * the server (every deploy) and a rename lost it, and an unregistering
 * did not clear it. It is the agent's row now.
 */
describe("what a change of model leaves is kept in the database", () => {
  let dir: string
  beforeEach(async () => {
    // a data folder of the test's own, kept across the restart
    await t.stop()
    dir = mkdtempSync(join(tmpdir(), "autocode-kept-"))
    t = await testServer({ dataDir: dir })
    await hello(t, HOST)
    await registered(t, HOST, "ses_a", "team:a")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  })
  afterEach(async () => {
    await t.stop()
    rmSync(dir, { recursive: true, force: true })
    // the file's afterEach stops it again: a fresh one to stop
    t = await testServer()
  })
  const restart = async () => {
    const clock = t.clock
    await t.stop()
    t = await testServer({ dataDir: dir, clock })
    await hello(t, HOST)
  }
  const fable = { model: "claude-agent/fable", model_name: "Fable 5.2" }
  const costOf = async (id = "team:a") =>
    (await owner("GET", `/v1/agents/${id}`)).body.agent.cost
  const ended = (outcome = "succeeded") => ({
    type: "turn.ended",
    session: "ses_a",
    outcome,
  })
  // 700,000 held of a window of 1,000,000, then another model that says
  // no window: the share is still of the window the agent had
  const moved = async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "90%" },
    })
    await report(t, HOST, [
      started(),
      step({ limit: 1_000_000, context: 700_000 }),
      ended(),
    ])
    await report(t, HOST, [started({ model: "hub/big" }), ended()])
    expect(await costOf()).toMatchObject({
      context: 700_000,
      context_limit: null,
      compact_at: 900_000,
    })
  }

  test("after a restart of the server a share is still of the window the agent had, until the new model's is said", async () => {
    await moved()
    await restart()
    expect(await costOf()).toMatchObject({
      context: 700_000,
      context_limit: null,
      compact_at: 900_000,
    })
    // the new model's window, when it is said, is what counts
    await report(t, HOST, [started({ model: "hub/big", limit: 2_000_000 })])
    expect(await costOf()).toMatchObject({
      context_limit: 2_000_000,
      compact_at: 1_800_000,
    })
  })

  test("after a rename too", async () => {
    await moved()
    expect(
      (await owner("POST", "/v1/agents/team:a/rename", { id: "team:b" }))
        .status,
    ).toBe(200)
    expect(await costOf("team:b")).toMatchObject({
      context: 700_000,
      compact_at: 900_000,
    })
  })

  test("an ID that is unregistered and registered again has nothing of it: no window is known, the cap holds", async () => {
    await moved()
    expect((await owner("DELETE", "/v1/agents/team:a")).status).toBe(200)
    await registered(t, HOST, "ses_a", "team:a")
    expect(await costOf()).toMatchObject({
      context_limit: null,
      compact_at: 500_000,
    })
  })

  test("after a restart, what an agent held on the model it left still refutes nothing of the new one's window", async () => {
    await report(t, HOST, [
      started(fable),
      step({ ...fable, limit: 1_000_000, context: 700_000 }),
      ended(),
    ])
    await report(t, HOST, [started({ model: "hub/small" }), ended()])
    await restart()
    await report(t, HOST, [started({ model: "hub/small", limit: 128_000 })])
    expect((await costOf()).context_limit).toBe(128_000)
  })

  test("a smaller window that a turn's start said before a restart counts as its first saying after it", async () => {
    await report(t, HOST, [
      started(fable),
      step({ ...fable, limit: 1_000_000, context: 50_000 }),
      ended(),
    ])
    await report(t, HOST, [started({ ...fable, limit: 200_000 }), ended()])
    expect((await costOf()).context_limit).toBe(1_000_000)
    t.clock.advance(10 * 60_000)
    await restart()
    // said again, ten minutes later: the model's window did become smaller
    await report(t, HOST, [started({ ...fable, limit: 200_000 })])
    expect(await costOf()).toMatchObject({
      context_limit: 200_000,
      compact_at: 100_000,
    })
  })
})
