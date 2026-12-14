/*
 * The owner changes an agent's model and effort (1.4.0; the owner,
 * 2026-12-05: "make it possible to changer model/effort of the agent from
 * web ui, cli and plugin with admin token"). Before, an agent's model was
 * whatever its session last ran on, and the owner changed it in OpenCode.
 * Now POST /v1/agents/{id}/model sends the agent's machine a `model`
 * instruction and answers when its plugin has: the agent's view with the
 * new model and effort, or the refusal's words. Nothing is changed late: an
 * instruction the plugin did not take in 15 seconds is taken back. Here the
 * server's part, with the plugin played over its channel.
 */
import { Database } from "bun:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ack,
  call,
  hello,
  instructions,
  type Reply,
  registered,
  report,
  type TestServer,
  testServer,
} from "../helpers/server.ts"
import { until } from "../helpers/wait.ts"

let t: TestServer
let session: string
const HOST = "m:1"
const PATH = "/v1/agents/team:a/model"

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const agent = async (id = "team:a") =>
  (await owner("GET", `/v1/agents/${id}`)).body.agent
const changes = async () =>
  (await owner("GET", "/v1/history?kind=agent.model")).body.history
    .map((h: any) => [h.agent, h.data])
    .reverse()

// The `model` instruction the machine has waiting, once it is there.
const asked = () =>
  until(
    async () =>
      (await instructions(t, HOST)).find((i: any) => i.type === "model"),
    { what: "the model instruction", intervalMs: 20 },
  ) as Promise<any>

/*
 * The owner's call with the plugin played: the route answers only when the
 * plugin has, so the call is left open while the instruction is fetched
 * and answered (`result`: the plugin's answer; `ok` false: it failed).
 */
async function change(
  body: unknown,
  result: unknown,
  ok = true,
  path = PATH,
): Promise<{ reply: Reply; payload: any }> {
  const open = owner("POST", path, body)
  const instruction = await asked()
  if (ok) await ack(t, HOST, instruction.id, result)
  // as the plugin says a failure: its error's words
  else
    await report(t, HOST, [
      { type: "ack", id: instruction.id, ok: false, error: result },
    ])
  return { reply: await open, payload: instruction.payload }
}
const SET = (model: string, effort: string | null) => ({
  changed: true,
  model,
  effort,
})

// The prompts that wait for the machine: their texts.
const typed = async () => {
  t.server.tick()
  return (await instructions(t, HOST))
    .filter((i: any) => i.type === "inject")
    .map((i: any) => String(i.payload.text))
}
// What an agent that was neither stuck nor failed is told.
const TOLD = (from: string, to: string) =>
  `The owner changed your model${from} to ${to}. It holds from your next ` +
  "model call on. Nothing else changed, and this asks nothing of you: if " +
  "you were in the middle of work, go on with it; if you were waiting, " +
  "end your turn and go on waiting."

// The agent's session runs a step on a model with an effort.
const step = (more: Record<string, unknown> = {}) => ({
  type: "cost",
  session: "ses_a",
  usd: 0.01,
  context: 1000,
  limit: 200_000,
  model: "hub/opus",
  model_name: "Opus 5.5",
  effort: "high",
  step: `st_${Math.random()}`,
  ...more,
})

beforeEach(async () => {
  t = await testServer()
  await hello(t, HOST)
  session = await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await report(t, HOST, [
    { type: "turn.started", session: "ses_a" },
    step(),
    { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
  ])
  expect(await agent()).toMatchObject({ model: "hub/opus", effort: "high" })
})
afterEach(() => t.stop())

describe("the owner changes an agent's model and effort", () => {
  test("a model and an effort: the agent's machine is told, the route answers the agent's view once its plugin has, and History says who did it", async () => {
    const { reply, payload } = await change(
      { model: "claude-agent/fable", effort: "xhigh" },
      SET("claude-agent/fable", "xhigh"),
    )
    expect(payload).toEqual({
      session: "ses_a",
      model: "claude-agent/fable",
      effort: "xhigh",
    })
    expect(reply.status).toBe(200)
    expect(reply.body.agent).toMatchObject({
      id: "team:a",
      model: "claude-agent/fable",
      effort: "xhigh",
      // another model: the last one's name is not its name
      model_name: null,
    })
    expect(await agent()).toMatchObject({
      model: "claude-agent/fable",
      effort: "xhigh",
    })
    expect(await changes()).toEqual([
      [
        "team:a",
        {
          model: "claude-agent/fable",
          effort: "xhigh",
          was_model: "hub/opus",
          was_effort: "high",
          by: "owner",
        },
      ],
    ])
  })

  test("the model and effort recorded are the ones the plugin answered: OpenCode's own words for them", async () => {
    // OpenCode 2.3.0 says "default" of a model set without an effort
    const { reply } = await change(
      { model: "hub/sonnet", effort: "" },
      SET("hub/sonnet", "default"),
    )
    expect(reply.body.agent).toMatchObject({
      model: "hub/sonnet",
      effort: "default",
    })
    expect((await changes())[0][1]).toMatchObject({
      model: "hub/sonnet",
      effort: "default",
      by: "owner",
    })
    // an answer that says a change and no more: what was asked is recorded
    const bare = await change(
      { model: "hub/haiku", effort: "low" },
      { changed: true },
    )
    expect(bare.reply.body.agent).toMatchObject({
      model: "hub/haiku",
      effort: "low",
    })
  })

  /*
   * 1.4.1, the review of the context window fix: a window belongs to its
   * model. The old model's window was kept after the change, and the new
   * model's smaller one then counted as a lowering of it.
   */
  test("another model: the last one's window is not its window; the new one's is taken at the next turn's start, a smaller one too", async () => {
    await report(t, HOST, [step({ limit: 1_000_000, context: 150_000 })])
    expect((await agent()).cost.context_limit).toBe(1_000_000)
    const { reply } = await change(
      { model: "hub/small" },
      SET("hub/small", null),
    )
    expect(reply.body.agent.cost).toMatchObject({
      context: 150_000,
      context_limit: null,
      compact_at: 500_000,
    })
    await report(t, HOST, [
      {
        type: "turn.started",
        session: "ses_a",
        model: "hub/small",
        limit: 200_000,
      },
    ])
    expect((await agent()).cost).toMatchObject({
      context_limit: 200_000,
      compact_at: 100_000,
    })
    // an effort alone: the model is the same, and so is its window
    await change({ effort: "max" }, SET("hub/small", "max"))
    expect((await agent()).cost.context_limit).toBe(200_000)
  })

  /*
   * The check of that change: "not known" is not neutral for a share with
   * no max, which then counts as 500,000. An agent that the owner lets
   * grow to 90% of 1,000,000 was due for a compaction the moment its model
   * was changed.
   */
  test("until the new model's window is said, a share is still of the window the agent had: no compaction comes of the change", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "90%", "agent.min_interval": "1s" },
    })
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step({ limit: 1_000_000, context: 700_000 }),
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    expect((await agent()).cost.compact_at).toBe(900_000)
    await change({ model: "hub/big" }, SET("hub/big", null))
    expect((await agent()).cost).toMatchObject({
      context: 700_000,
      context_limit: null,
      compact_at: 900_000,
    })
    // what waits for the agent goes to it as ever: no "compaction next"
    await call(t.url, session, "PUT", "/v1/me/wakes/w", {
      text: "Go.",
      trigger: "every 1m",
    })
    t.clock.advance(60_000)
    t.server.tick()
    const typed = (await instructions(t, HOST))
      .filter((i: any) => i.type === "inject")
      .map((i: any) => String(i.payload.text).split("\n")[0])
    // (the header names the changed setting too)
    expect(typed).toHaveLength(1)
    expect(typed[0]).toContain('wake "w"')
    expect(typed[0]).not.toContain("compaction")
    // the turn's start says the new model's window: the share is of it
    await report(t, HOST, [
      {
        type: "turn.started",
        session: "ses_a",
        model: "hub/big",
        limit: 2_000_000,
      },
    ])
    expect((await agent()).cost).toMatchObject({
      context_limit: 2_000_000,
      compact_at: 1_800_000,
    })
  })

  test("after the change, a first step on the new model that says no window: not known as ever, the share counts as 500,000", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.compact_at": "90%" },
    })
    await report(t, HOST, [step({ limit: 1_000_000, context: 300_000 })])
    await change({ model: "hub/odd" }, SET("hub/odd", null))
    expect((await agent()).cost.compact_at).toBe(900_000)
    await report(t, HOST, [
      step({ model: "hub/odd", limit: undefined, context: 310_000 }),
    ])
    expect((await agent()).cost).toMatchObject({
      context: 310_000,
      context_limit: null,
      compact_at: 500_000,
    })
  })

  test("the agent's next step confirms the change: History says nothing more", async () => {
    await change(
      { model: "hub/sonnet", effort: "low" },
      SET("hub/sonnet", "low"),
    )
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step({ model: "hub/sonnet", model_name: "Sonnet 5.5", effort: "low" }),
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    expect((await changes()).length).toBe(1)
    expect(await agent()).toMatchObject({
      model: "hub/sonnet",
      model_name: "Sonnet 5.5",
      effort: "low",
    })
  })
})

/*
 * 1.4.2 (the owner, 2026-12-05: "when i switch model, agent shopuld cancel
 * old model retruies and receive a message about that so it starts work on
 * new model", with what his session showed after the switch: "Retrying in
 * 7s · attempt 3 · Model capacity reached for ..." on the old model).
 */
/*
 * 1.4.2; the owner, 2026-12-05, asked whether an agent should be told on
 * every model switch or only when it was stuck or had failed: "every".
 * Until then (1.4.0, 1.4.1) the agent got no notice.
 */
describe("the agent is told at every change of its model", () => {
  test("an agent that is idle and well: the notice comes as a prompt of its own, and names the old and the new model", async () => {
    await change({ model: "hub/sonnet" }, SET("hub/sonnet", "default"))
    const [prompt = "", ...more] = await typed()
    expect(more).toEqual([])
    expect(prompt.split("\n")[0]).toBe("[autocode] your model changed")
    expect(prompt).toContain(TOLD(" from hub/opus", "hub/sonnet"))
    // Autocode's own notice, not something for the owner
    expect((await owner("GET", "/v1/inbox")).body.items).toEqual([])
  })

  test("an effort is named with the model", async () => {
    await change(
      { model: "hub/sonnet", effort: "low" },
      SET("hub/sonnet", "low"),
    )
    expect((await typed())[0]).toContain(
      TOLD(" from hub/opus", "hub/sonnet (effort low)"),
    )
  })

  test("an agent whose turn runs: the notice is steered into the turn, which goes on", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
    t.server.tick()
    const prompts = (await instructions(t, HOST)).filter(
      (i: any) => i.type === "inject",
    )
    expect(prompts.map((i: any) => i.payload.delivery)).toEqual(["steer"])
    const text = String(prompts[0].payload.text)
    expect(text.split("\n")[0]).toBe(
      "[autocode] your model changed, during your turn",
    )
    expect(text).toContain(TOLD(" from hub/opus", "hub/sonnet"))
    expect((await agent()).status).toBe("working")
  })

  test("an agent whose model the server did not know yet: the notice names the new one only", async () => {
    await registered(t, HOST, "ses_b", "team:b")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await change(
      { model: "hub/sonnet" },
      SET("hub/sonnet", null),
      true,
      "/v1/agents/team:b/model",
    )
    expect((await typed())[0]).toContain(TOLD("", "hub/sonnet"))
  })

  test("a paused agent is told when it is resumed", async () => {
    await owner("POST", "/v1/agents/team:a/pause")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
    expect(await typed()).toEqual([])
    await owner("POST", "/v1/agents/team:a/resume")
    expect((await typed())[0]).toContain(TOLD(" from hub/opus", "hub/sonnet"))
  })

  /*
   * 1.4.3 (the owner picked it from the open points, 2026-12-05). In
   * 1.4.2 the notice woke an agent that had been idle for days: a turn
   * that read its whole context to say nothing. As `your settings changed`
   * does, it waits for the next turn of an agent that is not active.
   */
  describe("an agent that is not active", () => {
    const HOURS = 60 * 60_000
    const AWAY = (from: string, to: string) =>
      `The owner changed your model from ${from} to ${to} while you were ` +
      "not active. It holds from this turn on. Nothing else changed, and " +
      "this asks nothing of you."
    // its last activity was the turn of the file's beforeEach
    beforeEach(() => t.clock.advance(3 * HOURS + 1))

    test("it is not woken: the notice goes into the next prompt that Autocode writes for it", async () => {
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      t.clock.advance(HOURS)
      expect(await typed()).toEqual([])
      expect(
        (await call(t.url, session, "GET", "/v1/me/messages")).body.messages,
      ).toEqual([])
      // the agent's view and History have the change all the same
      expect(await agent()).toMatchObject({ model: "hub/sonnet" })
      expect((await changes()).length).toBe(1)
      await owner("POST", "/v1/messages", { to: "team:a", text: "Go on." })
      const [prompt = "", ...more] = await typed()
      expect(more).toEqual([])
      expect(prompt.split("\n")[0]).toBe(
        "[autocode] your model changed, 1 message",
      )
      expect(prompt).toContain(AWAY("hub/opus", "hub/sonnet"))
      expect(prompt).toContain("Go on.")
    })

    test("a turn that somebody else starts gets it as a message into the turn", async () => {
      await change(
        { model: "hub/sonnet", effort: "low" },
        SET("hub/sonnet", "low"),
      )
      expect(await typed()).toEqual([])
      await report(t, HOST, [
        { type: "turn.started", session: "ses_a", by: "user" },
      ])
      t.server.tick()
      const prompts = (await instructions(t, HOST)).filter(
        (i: any) => i.type === "inject",
      )
      expect(prompts.map((i: any) => i.payload.delivery)).toEqual(["steer"])
      const text = String(prompts[0].payload.text)
      expect(text.split("\n")[0]).toBe(
        "[autocode] your model changed, during your turn",
      )
      expect(text).toContain(
        "The owner changed your model from hub/opus to hub/sonnet (effort " +
          "low) while you were not active. It holds from this turn on.",
      )
    })

    test("several changes meanwhile are told as one, from the model it knew; a change that was taken back tells nothing", async () => {
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      await change({ model: "hub/haiku" }, SET("hub/haiku", null))
      await owner("POST", "/v1/messages", { to: "team:a", text: "One." })
      const first = (await typed()).join("\n")
      expect(first).toContain(AWAY("hub/opus", "hub/haiku"))
      expect(first.match(/your model changed/g)).toHaveLength(1)
      // told now: the turn of that prompt, then away again, and a change
      // that is taken back
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      await report(t, HOST, [
        { type: "turn.started", session: "ses_a" },
        { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
      ])
      t.clock.advance(3 * HOURS + 1)
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      await change({ model: "hub/haiku" }, SET("hub/haiku", null))
      await owner("POST", "/v1/messages", { to: "team:a", text: "Two." })
      const second = (await typed()).join("\n")
      expect(second).toContain("Two.")
      expect(second).not.toContain("your model changed")
    })

    /*
     * The review before 1.4.3. The change that waits is told against the
     * model the turn runs on: a session that the owner set back in
     * OpenCode starts its turn on the model the agent knew, and that
     * start said the model only after the notice had gone.
     */
    test("the session was set back in OpenCode before its next turn: the turn starts on the model the agent knew, and nothing is told", async () => {
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      expect(await typed()).toEqual([])
      await report(t, HOST, [
        {
          type: "turn.started",
          session: "ses_a",
          by: "user",
          model: "hub/opus",
          limit: 200_000,
        },
      ])
      expect(await typed()).toEqual([])
      expect(
        (await call(t.url, session, "GET", "/v1/me/messages")).body.messages,
      ).toEqual([])
      expect(await agent()).toMatchObject({ model: "hub/opus" })
      // and a turn that starts on the new model is told
      await report(t, HOST, [
        { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
      ])
      t.clock.advance(3 * HOURS + 1)
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      await report(t, HOST, [
        {
          type: "turn.started",
          session: "ses_a",
          by: "user",
          model: "hub/sonnet",
          limit: 200_000,
        },
      ])
      expect((await typed()).join("\n")).toContain(
        AWAY("hub/opus", "hub/sonnet"),
      )
    })

    test("the change that waits is kept in the database: a server that restarted meanwhile tells it at the next prompt", async () => {
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      expect(await typed()).toEqual([])
      // a new server on the same data, some time later
      const dir = mkdtempSync(join(tmpdir(), "autocode-told-"))
      try {
        cpSync(t.dataDir, dir, { recursive: true })
        const clock = t.clock
        await t.stop()
        clock.advance(HOURS)
        t = await testServer({ dataDir: dir, clock })
        await hello(t, HOST)
        expect(await typed()).toEqual([])
        await owner("POST", "/v1/messages", { to: "team:a", text: "Go on." })
        const [prompt = "", ...more] = await typed()
        expect(more).toEqual([])
        expect(prompt).toContain(AWAY("hub/opus", "hub/sonnet"))
        expect(prompt).toContain("Go on.")
      } finally {
        await t.stop()
        rmSync(dir, { recursive: true, force: true })
        // the file's afterEach stops it again: a fresh one to stop
        t = await testServer()
      }
    })

    test("a rename meanwhile: the change that waits is told under the new ID", async () => {
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      const renamed = await owner("POST", "/v1/agents/team:a/rename", {
        id: "team:b",
      })
      expect(renamed.status).toBe(200)
      expect(await typed()).toEqual([])
      await owner("POST", "/v1/messages", { to: "team:b", text: "Go on." })
      const prompt = (await typed()).join("\n")
      expect(prompt).toContain(AWAY("hub/opus", "hub/sonnet"))
      expect(prompt.match(/your model changed/g)).toHaveLength(1)
    })

    test("an agent in the error state is told at once all the same, with its retry", async () => {
      await report(t, HOST, [
        { type: "turn.started", session: "ses_a", by: "user" },
        {
          type: "turn.ended",
          session: "ses_a",
          outcome: "failed",
          error: "provider.invalid-request",
        },
      ])
      t.clock.advance(3 * HOURS + 1)
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      await change({ model: "hub/other" }, SET("hub/other", null))
      const prompt = (await typed())[0] ?? ""
      expect(prompt).toContain(
        "The owner changed your model from hub/opus to hub/other. Your " +
          "last turn failed (provider.invalid-request). Continue where " +
          "you left off, on the new model.",
      )
    })

    test("with server.active_threshold 0 every agent is active: it is told at once", async () => {
      await owner("PATCH", "/v1/settings", {
        server: { "server.active_threshold": "0" },
      })
      await change({ model: "hub/sonnet" }, SET("hub/sonnet", null))
      expect((await typed())[0]).toContain(TOLD(" from hub/opus", "hub/sonnet"))
    })
  })

  test("an effort alone is not told, and neither is the model the agent already had", async () => {
    await change({ effort: "max" }, SET("hub/opus", "max"))
    await change({ model: "hub/opus", effort: "low" }, SET("hub/opus", "low"))
    expect(await typed()).toEqual([])
    expect(
      (await call(t.url, session, "GET", "/v1/me/messages")).body.messages,
    ).toEqual([])
  })

  test("an effort alone on a session that the owner switched in OpenCode since: not told (the plugin answers the session's model)", async () => {
    await change({ effort: "max" }, SET("hub/switched", "max"))
    expect(await typed()).toEqual([])
  })

  test("the owner's call ended before the plugin answered: the change was made, and the agent is told all the same", async () => {
    const open = owner("POST", PATH, { model: "hub/sonnet" })
    const instruction = await asked()
    t.clock.advance(15_000)
    expect((await open).status).toBe(504)
    /*
     * The last review: the instruction is kept for its late answer, and
     * is not sent to the plugin again meanwhile (an unanswered one is,
     * after 30 seconds): a plugin that restarted would carry it out anew,
     * over a change the owner made since.
     */
    t.clock.advance(31_000)
    t.server.tick()
    expect(await instructions(t, HOST)).toEqual([])
    // minutes later (the machine was cut off): its answer is still taken
    t.clock.advance(8 * 60_000)
    t.server.tick()
    expect(await instructions(t, HOST)).toEqual([])
    await ack(t, HOST, instruction.id, SET("hub/sonnet", null))
    expect((await typed())[0]).toContain(TOLD(" from hub/opus", "hub/sonnet"))
  })

  test("a change that the plugin refused, or failed at, tells nothing", async () => {
    await change({ model: "hub/none" }, { changed: false, why: "not listed" })
    await change({ model: "hub/none" }, "it broke", false)
    expect(await typed()).toEqual([])
  })

  test("the plugin's answer comes twice: the agent is told once", async () => {
    const open = owner("POST", PATH, { model: "hub/sonnet" })
    const instruction = await asked()
    await ack(t, HOST, instruction.id, SET("hub/sonnet", null))
    await ack(t, HOST, instruction.id, SET("hub/sonnet", null))
    expect((await open).status).toBe(200)
    const prompts = await typed()
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.match(/your model changed/g)).toHaveLength(1)
  })
})

describe("a change of model un-sticks the agent", () => {
  const fails = () =>
    report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "user" },
      {
        type: "turn.ended",
        session: "ses_a",
        outcome: "failed",
        error: "provider.rate-limit",
      },
    ])

  test("an agent in the error state: it is told, and its retry comes at once, not an interval later", async () => {
    await fails()
    expect((await agent()).status).toBe("error")
    expect(await typed()).toEqual([])
    // (OpenCode's word for a model that was set with no effort)
    await change({ model: "hub/other" }, SET("hub/other", "default"))
    const [prompt = "", ...more] = await typed()
    expect(more).toEqual([])
    expect(prompt.split("\n")[0]).toBe("[autocode] retry 1, your model changed")
    expect(prompt).toContain("Your last turn failed: provider.rate-limit (at ")
    expect(prompt).toContain(
      "The owner changed your model from hub/opus to hub/other. Your last " +
        "turn failed (provider.rate-limit). Continue where you left off, " +
        "on the new model.",
    )
    expect(
      (await owner("GET", "/v1/history?kind=retry.requested")).body.history[0]
        .data,
    ).toEqual({ by: "owner" })
  })

  test("its turn was in OpenCode's retries and the plugin stopped it: it is told in a prompt of its own, which starts the turn on the new model", async () => {
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "user" },
    ])
    const open = owner("POST", PATH, { model: "hub/other", effort: "max" })
    const instruction = await asked()
    // the plugin: the model is set, the turn stopped and its end awaited
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "interrupted" },
    ])
    await ack(t, HOST, instruction.id, {
      changed: true,
      model: "hub/other",
      effort: "max",
      interrupted: true,
    })
    expect((await open).status).toBe(200)
    const [prompt = "", ...more] = await typed()
    expect(more).toEqual([])
    expect(prompt.split("\n")[0]).toBe("[autocode] your model changed")
    expect(prompt).toContain(
      "The owner changed your model from hub/opus to hub/other (effort " +
        "max). Your turn was stopped while OpenCode retried a request to " +
        "hub/opus. Continue where you left off, on the new model.",
    )
    expect((await changes()).at(-1)).toEqual([
      "team:a",
      {
        model: "hub/other",
        effort: "max",
        was_model: "hub/opus",
        was_effort: "high",
        by: "owner",
        interrupted: true,
      },
    ])
  })

  /*
   * The review of the change. The plugin stops the turn whatever becomes
   * of the owner's call: when that call was gone (he left the page; the
   * plugin took 15 seconds), nobody told the agent, and its turn, which
   * went on by itself before 1.4.2, stood stopped.
   */
  test("the owner's call ended before the plugin answered that it stopped the turn: the agent is told all the same", async () => {
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "user" },
    ])
    const open = owner("POST", PATH, { model: "hub/other" })
    const instruction = await asked()
    t.clock.advance(15_000)
    expect((await open).status).toBe(504)
    // the hosts' pruning runs before the plugin's late answer
    t.clock.advance(6_000)
    t.server.tick()
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "interrupted" },
    ])
    await ack(t, HOST, instruction.id, {
      changed: true,
      model: "hub/other",
      effort: "default",
      interrupted: true,
    })
    const [prompt = "", ...more] = await typed()
    expect(more).toEqual([])
    expect(prompt.split("\n")[0]).toBe("[autocode] your model changed")
    expect(prompt).toContain(
      "The owner changed your model from hub/opus to hub/other. Your turn " +
        "was stopped while OpenCode retried a request to hub/opus. Continue " +
        "where you left off, on the new model.",
    )
  })

  // The review: the plugin goes by the session's own model, the server by
  // the one it last knew. The owner had switched the session in OpenCode.
  test("the plugin stopped the turn and the server sees no other model: the agent is told all the same, and at once whatever agent.min_interval", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.min_interval": "30m" },
    })
    // a prompt of Autocode's a moment ago: the interval runs from it
    await owner("POST", "/v1/messages", { to: "team:a", text: "hi" })
    expect((await typed()).length).toBe(1)
    await report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
    const open = owner("POST", PATH, { model: "hub/opus" })
    const instruction = await asked()
    await report(t, HOST, [
      { type: "turn.ended", session: "ses_a", outcome: "interrupted" },
    ])
    await ack(t, HOST, instruction.id, {
      changed: true,
      model: "hub/opus",
      effort: "high",
      interrupted: true,
    })
    expect((await open).status).toBe(200)
    const [prompt = "", ...more] = await typed()
    expect(more).toEqual([])
    expect(prompt).toContain(
      "The owner changed your model to hub/opus (effort high). Your turn " +
        "was stopped while OpenCode retried a request. Continue where you " +
        "left off, on the new model.",
    )
  })

  test("an effort alone un-sticks nothing: the agent in error keeps its retry's time and is told nothing", async () => {
    await fails()
    await change({ effort: "max" }, SET("hub/opus", "max"))
    expect(await typed()).toEqual([])
    expect((await agent()).error.retries).toBe(0)
  })
})

describe("a model alone, an effort alone, neither", () => {
  test("a model without an effort gets none: the model's default", async () => {
    const { reply, payload } = await change(
      { model: "hub/sonnet" },
      SET("hub/sonnet", null),
    )
    expect(payload).toEqual({
      session: "ses_a",
      model: "hub/sonnet",
      effort: null,
    })
    expect(reply.body.agent).toMatchObject({
      model: "hub/sonnet",
      effort: null,
    })
    expect((await changes())[0][1]).toMatchObject({
      effort: null,
      was_effort: "high",
    })
  })

  /*
   * The review of 1.4.0: with an effort alone the server sent the model it
   * last saw a step of. After the owner had switched the session to
   * another model in OpenCode, and before a step ran on that one, an
   * effort alone so set the session back to the old model. Now an effort
   * alone goes out without a model: the plugin sets the effort on the
   * model the session has, and says which that is.
   */
  test("an effort alone is sent without a model: the session keeps the model it has, which the plugin answers", async () => {
    const { reply, payload } = await change(
      { effort: "max" },
      SET("hub/opus", "max"),
    )
    expect(payload).toEqual({ session: "ses_a", effort: "max" })
    expect(reply.body.agent).toMatchObject({
      model: "hub/opus",
      // the same model keeps its name
      model_name: "Opus 5.5",
      effort: "max",
    })
    // the session was switched in OpenCode and ran no step since: the
    // server still says hub/opus, and learns the session's own here
    expect((await agent()).model).toBe("hub/opus")
    const switched = await change({ effort: "low" }, SET("hub/sonnet", "low"))
    expect(switched.payload).toEqual({ session: "ses_a", effort: "low" })
    expect(switched.reply.status).toBe(200)
    expect(switched.reply.body.agent).toMatchObject({
      model: "hub/sonnet",
      model_name: null,
      effort: "low",
    })
    expect((await changes()).at(-1)).toEqual([
      "team:a",
      {
        model: "hub/sonnet",
        effort: "low",
        was_model: "hub/opus",
        was_effort: "max",
        by: "owner",
      },
    ])
    // an answer that says a change and no more: the model the server
    // knows, with the effort asked for
    const bare = await change({ effort: "high" }, { changed: true })
    expect(bare.reply.body.agent).toMatchObject({
      model: "hub/sonnet",
      effort: "high",
    })
  })

  test('an effort of "" or null is none, with the agent\'s model or a new one', async () => {
    for (const none of ["", null]) {
      const { payload } = await change({ effort: none }, SET("hub/opus", null))
      expect(payload).toEqual({ session: "ses_a", effort: null })
      expect((await agent()).effort).toBeNull()
      const both = await change(
        { model: "hub/opus", effort: none },
        SET("hub/opus", null),
      )
      expect(both.payload).toEqual({
        session: "ses_a",
        model: "hub/opus",
        effort: null,
      })
    }
  })

  test("an effort alone for an agent whose model the server does not know yet is sent too; 409 model_unknown, with the plugin's words, only when the session has no model either", async () => {
    const path = "/v1/agents/team:new/model"
    await registered(t, HOST, "ses_new", "team:new")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    expect((await agent("team:new")).model).toBeNull()
    const why =
      "the agent's session has no model of its own yet: give the model too"
    const none = await change(
      { effort: "high" },
      { changed: false, unknown: true, why },
      true,
      path,
    )
    expect(none.payload).toEqual({ session: "ses_new", effort: "high" })
    expect(none.reply.status).toBe(409)
    expect(none.reply.body.error).toEqual({
      code: "model_unknown",
      message: why,
    })
    expect(await changes()).toEqual([])
    // a change that names no model at all is recorded as none: the
    // agent's next step says its model
    const bare = await change({ effort: "high" }, { changed: true }, true, path)
    expect(bare.reply.status).toBe(200)
    expect(bare.reply.body.agent).toMatchObject({ model: null, effort: null })
    expect(await changes()).toEqual([])
    // the session has a model that no step told the server of: the plugin
    // sets the effort on it, and the server has both from its answer
    const { reply } = await change(
      { effort: "high" },
      SET("hub/opus", "high"),
      true,
      path,
    )
    expect(reply.status).toBe(200)
    expect(reply.body.agent).toMatchObject({
      model: "hub/opus",
      effort: "high",
    })
    // its first model: History has it, as the owner's
    expect((await changes()).at(-1)).toEqual([
      "team:new",
      {
        model: "hub/opus",
        effort: "high",
        was_model: null,
        was_effort: null,
        by: "owner",
      },
    ])
  })

  test("neither a model nor an effort, or what is not one: 400, and nothing is sent", async () => {
    const bad = async (body: unknown) => {
      const res = await owner("POST", PATH, body)
      expect(res.status).toBe(400)
      return res.body.error
    }
    expect(await bad({})).toEqual({
      code: "bad_request",
      message: "give a model, an effort, or both",
    })
    expect(await bad(undefined)).toMatchObject({ code: "bad_request" })
    // no model given, and no effort either: null and "" say nothing of a
    // model
    expect(await bad({ model: "" })).toMatchObject({ code: "bad_request" })
    expect(await bad({ model: null })).toMatchObject({ code: "bad_request" })
    expect(await bad({ model: "opus" })).toEqual({
      code: "bad_request",
      message: "the model is provider/model, like openai/gpt-5",
    })
    expect(await bad({ model: "hub/a b" })).toMatchObject({
      code: "bad_request",
    })
    expect(await bad({ model: 7 })).toMatchObject({ code: "bad_request" })
    expect(await bad({ model: `hub/${"x".repeat(200)}` })).toMatchObject({
      code: "bad_request",
    })
    expect(await bad({ effort: 3 })).toEqual({
      code: "bad_request",
      message: "the effort is a name of at most 100 characters, like high",
    })
    expect(await bad({ effort: "very high" })).toMatchObject({
      code: "bad_request",
    })
    expect(await bad({ effort: "x".repeat(101) })).toMatchObject({
      code: "bad_request",
    })
    expect(await bad({ model: "hub/opus", variant: "high" })).toEqual({
      code: "bad_request",
      message: "unknown field variant",
    })
    expect(await bad([])).toMatchObject({ code: "bad_request" })
    expect(await instructions(t, HOST)).toEqual([])
    expect(await changes()).toEqual([])
  })
})

describe("a change that is not made", () => {
  test("the plugin refuses (a model the folder does not list, an effort the model does not offer): 409 model_refused with its reason; the agent and History are as they were", async () => {
    const why = "OpenCode does not list the model hub/gone in this folder"
    const { reply } = await change(
      { model: "hub/gone", effort: "high" },
      { changed: false, why },
    )
    expect(reply.status).toBe(409)
    expect(reply.body.error).toEqual({ code: "model_refused", message: why })
    expect(await agent()).toMatchObject({ model: "hub/opus", effort: "high" })
    expect(await changes()).toEqual([])
    // a refusal without words still says that it is one
    const bare = await change({ effort: "max" }, { changed: false })
    expect(bare.reply.status).toBe(409)
    expect(bare.reply.body.error).toEqual({
      code: "model_refused",
      message: "the plugin of the agent's machine did not say why",
    })
  })

  test("the plugin failed at it: 409 model_refused with its error", async () => {
    const { reply } = await change(
      { effort: "max" },
      "OpenCode has no session ses_a",
      false,
    )
    expect(reply.status).toBe(409)
    expect(reply.body.error).toEqual({
      code: "model_refused",
      message: "OpenCode has no session ses_a",
    })
    expect(await agent()).toMatchObject({ model: "hub/opus", effort: "high" })
  })

  test("a plugin older than 1.4.0 does not know the change: the refusal says to update it", async () => {
    for (const old of [
      "unknown instruction model",
      "model: nothing to do but recover",
    ]) {
      const { reply } = await change({ effort: "max" }, old, false)
      expect(reply.status).toBe(409)
      expect(reply.body.error).toEqual({
        code: "model_refused",
        message:
          "the Autocode plugin of the agent's machine is older than 1.4.0 " +
          "and cannot set a model: update it there (autocode plugin install)",
      })
    }
  })

  test("the agent's host is not connected: 409 host_offline at once, and nothing is left for it to do later", async () => {
    await t.stop()
    t = await testServer({ offlineAfter: 3 })
    await hello(t, HOST)
    await registered(t, HOST, "ses_a", "team:a")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    t.clock.advance(5000)
    t.server.maintenance()
    expect((await agent()).status).toBe("offline")
    const before = Date.now()
    const res = await owner("POST", PATH, { model: "hub/sonnet" })
    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({
      code: "host_offline",
      message:
        "the host of team:a (m:1) is not connected: its OpenCode does not " +
        "run, or the agent's folder is not open in it",
    })
    expect(Date.now() - before).toBeLessThan(2000)
    // the machine comes back: nothing waits for it
    await hello(t, HOST)
    expect(
      (await instructions(t, HOST)).filter((i: any) => i.type === "model"),
    ).toEqual([])
  })

  test("an agent whose session was deleted in OpenCode: 409 session_gone, and nothing is sent", async () => {
    await report(t, HOST, [{ type: "session.deleted", session: "ses_a" }])
    const res = await owner("POST", PATH, { model: "hub/sonnet" })
    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({
      code: "session_gone",
      message: "the session of team:a (ses_a) was deleted in OpenCode",
    })
    expect(await instructions(t, HOST)).toEqual([])
  })

  test("no answer in 15 seconds: 504 no_answer, and the instruction is taken back, so the plugin never gets it", async () => {
    const open = owner("POST", PATH, { model: "hub/sonnet", effort: "low" })
    // the instruction is there, and the plugin does not fetch it
    await until(
      () =>
        t.server.db
          .query("SELECT 1 FROM instructions WHERE type = 'model'")
          .get(),
      { what: "the instruction", intervalMs: 20 },
    )
    t.clock.advance(14_000)
    await Bun.sleep(200)
    // not yet: the route still waits
    expect(
      t.server.db
        .query("SELECT COUNT(*) AS n FROM instructions WHERE type = 'model'")
        .get(),
    ).toEqual({ n: 1 })
    t.clock.advance(1000)
    const res = await open
    expect(res.status).toBe(504)
    expect(res.body.error).toEqual({
      code: "no_answer",
      message:
        "the plugin of the agent's machine did not answer in 15 seconds: " +
        "the change was taken back, nothing is changed",
    })
    expect(
      (await instructions(t, HOST)).filter((i: any) => i.type === "model"),
    ).toEqual([])
    expect(await agent()).toMatchObject({ model: "hub/opus", effort: "high" })
    expect(await changes()).toEqual([])
  })

  test("the plugin took the change and did not answer in 15 seconds: 504 no_answer says that it may still be made; the agent's next step shows it", async () => {
    const open = owner("POST", PATH, { model: "hub/sonnet", effort: "low" })
    const instruction = await asked()
    t.clock.advance(15_000)
    const res = await open
    expect(res.status).toBe(504)
    expect(res.body.error).toEqual({
      code: "no_answer",
      message:
        "the plugin of the agent's machine took the change and did not " +
        "answer in 15 seconds: it may still be made; the agent's next " +
        "step shows its model",
    })
    expect(await agent()).toMatchObject({ model: "hub/opus", effort: "high" })
    /*
     * Its late answer is recorded where it comes in (1.4.3), as the
     * owner's change: until then (1.4.0 to 1.4.2) only the agent's next
     * step said the new model, and History never said whose change it was.
     */
    await ack(t, HOST, instruction.id, SET("hub/sonnet", "low"))
    expect(await agent()).toMatchObject({ model: "hub/sonnet", effort: "low" })
    expect(await changes()).toEqual([
      [
        "team:a",
        {
          model: "hub/sonnet",
          effort: "low",
          was_model: "hub/opus",
          was_effort: "high",
          by: "owner",
        },
      ],
    ])
    // the step that follows confirms it: History says nothing more
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      step({ model: "hub/sonnet", effort: "low" }),
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    expect((await changes()).length).toBe(1)
  })

  test("a late answer is recorded, so a change back to the old model before the agent's next step is told too", async () => {
    const open = owner("POST", PATH, { model: "hub/sonnet" })
    const instruction = await asked()
    t.clock.advance(15_000)
    expect((await open).status).toBe(504)
    await ack(t, HOST, instruction.id, SET("hub/sonnet", null))
    // back to the model it had, with no step between
    await change({ model: "hub/opus" }, SET("hub/opus", null))
    const prompts = (await typed()).join("\n")
    expect(prompts).toContain(TOLD(" from hub/opus", "hub/sonnet"))
    expect(prompts).toContain(TOLD(" from hub/sonnet", "hub/opus"))
    expect((await changes()).map((c: any) => c[1].model)).toEqual([
      "hub/sonnet",
      "hub/opus",
    ])
  })

  test("a late answer that says an effort alone is recorded too, and tells nothing", async () => {
    const open = owner("POST", PATH, { effort: "max" })
    const instruction = await asked()
    t.clock.advance(15_000)
    expect((await open).status).toBe(504)
    await ack(t, HOST, instruction.id, SET("hub/opus", "max"))
    expect(await agent()).toMatchObject({ model: "hub/opus", effort: "max" })
    expect((await changes())[0][1]).toMatchObject({
      effort: "max",
      was_effort: "high",
      by: "owner",
    })
    expect(await typed()).toEqual([])
  })

  /*
   * The review of 1.4.0: the instruction expires as the wait ends, and the
   * hosts' pruning (every 5 seconds) deletes an expired one. When it ran
   * just before the wait's last look, the wait found no instruction and
   * answered "its host is gone": about one call in a hundred of those
   * that ran out of time. It is the 15 seconds that passed, and whether
   * the plugin had fetched the change is not known then: the answer
   * promises the least, that it may still be made.
   */
  test("the expired instruction is pruned just before the wait's last look: 504 no_answer after 15 seconds all the same, with the words that say it may still be made", async () => {
    const waiting = () =>
      t.server.db
        .query("SELECT COUNT(*) AS n FROM instructions WHERE type = 'model'")
        .get()
    const open = owner("POST", PATH, { model: "hub/sonnet", effort: "low" })
    await until(
      () =>
        t.server.db
          .query("SELECT 1 FROM instructions WHERE type = 'model'")
          .get(),
      { what: "the instruction", intervalMs: 20 },
    )
    // the time is up, and the pruning runs before the wait looks again
    // (in one go here, so the wait cannot look in between)
    t.clock.advance(15_001)
    t.server.maintenance()
    expect(waiting()).toEqual({ n: 0 })
    const res = await open
    expect(res.status).toBe(504)
    expect(res.body.error).toEqual({
      code: "no_answer",
      message:
        "the plugin of the agent's machine took the change and did not " +
        "answer in 15 seconds: it may still be made; the agent's next " +
        "step shows its model",
    })
    expect(await agent()).toMatchObject({ model: "hub/opus", effort: "high" })
    expect(await changes()).toEqual([])
  })

  test("the instruction goes under the wait before its time is up (its host's record was removed): 504 no_answer says that the host is gone", async () => {
    const open = owner("POST", PATH, { model: "hub/sonnet", effort: "low" })
    await asked()
    // a host's instructions go with its record
    t.server.db.run("DELETE FROM instructions WHERE type = 'model'")
    const res = await open
    expect(res.status).toBe(504)
    expect(res.body.error).toEqual({
      code: "no_answer",
      message:
        "the plugin of the agent's machine did not answer: its host is gone",
    })
  })
})

describe("who may, and for whom", () => {
  test("an agent that is not registered: 404", async () => {
    const res = await owner("POST", "/v1/agents/team:nobody/model", {
      model: "hub/sonnet",
    })
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe("not_registered")
  })

  test("a job's run is changed too, for the rest of that run; the job keeps its own model", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      variant: "high",
      prompt: "Summarize the mail.",
      trigger: "fire-only",
    })
    const run = (await owner("POST", "/v1/jobs/mail/run", {})).body.run
    // its session is made, then prompted, as the plugin does
    for (const _ of [1, 2]) {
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
      { type: "turn.started", session: "ses_run" },
      step({ session: "ses_run", model: "fake/main", effort: "high" }),
    ])
    const { reply, payload } = await change(
      { effort: "low" },
      SET("fake/main", "low"),
      true,
      `/v1/agents/${run.id}/model`,
    )
    expect(payload).toEqual({ session: "ses_run", effort: "low" })
    expect(reply.status).toBe(200)
    expect(reply.body.agent).toMatchObject({
      id: run.id,
      model: "fake/main",
      effort: "low",
    })
    expect((await owner("GET", "/v1/jobs")).body.jobs[0]).toMatchObject({
      model: "fake/main",
      variant: "high",
    })
  })

  /*
   * The last review of 1.4.2: a notice that still waits when a run's last
   * turn ends holds the run open, and the turn the notice then starts
   * ("nothing left to do") became the run's result. A run that is well
   * is not told; one that was stuck on the old model is, as an agent is.
   */
  describe("a job's run and the notice", () => {
    let run: string
    beforeEach(async () => {
      await owner("PUT", "/v1/jobs/mail", {
        host: HOST,
        model: "fake/main",
        variant: "high",
        prompt: "Summarize the mail.",
        trigger: "fire-only",
      })
      run = (await owner("POST", "/v1/jobs/mail/run", {})).body.run.id
      for (const _ of [1, 2]) {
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
        { type: "turn.started", session: "ses_run" },
        step({ session: "ses_run", model: "fake/main", effort: "high" }),
      ])
    })
    const notices = async () =>
      (await owner("GET", "/v1/history?kind=message.sent")).body.history
        .filter((h: any) => h.data.subject === "your model changed")
        .map((h: any) => h.agent)

    test("a run that is well is not told: its turn ends the run with its own reply", async () => {
      const { reply } = await change(
        { model: "fake/other" },
        SET("fake/other", "default"),
        true,
        `/v1/agents/${run}/model`,
      )
      expect(reply.body.agent).toMatchObject({ id: run, model: "fake/other" })
      expect(await typed()).toEqual([])
      expect(await notices()).toEqual([])
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run",
          outcome: "succeeded",
          reply: "Three mails, none urgent.",
        },
      ])
      t.server.tick()
      expect(await typed()).toEqual([])
      expect((await owner("GET", `/v1/runs/${run}`)).body.run).toMatchObject({
        state: "succeeded",
        result: "Three mails, none urgent.",
      })
    })

    test("a run whose turn the plugin stopped is told, and goes on", async () => {
      const open = owner("POST", `/v1/agents/${run}/model`, {
        model: "fake/other",
      })
      const instruction = await asked()
      await report(t, HOST, [
        { type: "turn.ended", session: "ses_run", outcome: "interrupted" },
      ])
      await ack(t, HOST, instruction.id, {
        changed: true,
        model: "fake/other",
        effort: "default",
        interrupted: true,
      })
      expect((await open).status).toBe(200)
      const [prompt = "", ...more] = await typed()
      expect(more).toEqual([])
      expect(prompt).toContain(
        "The owner changed your model from fake/main to fake/other. Your " +
          "turn was stopped while OpenCode retried a request to fake/main. " +
          "Continue where you left off, on the new model.",
      )
      expect(await notices()).toEqual([run])
    })

    test("the plugin's late answer for a run that ended meanwhile tells nobody", async () => {
      const open = owner("POST", `/v1/agents/${run}/model`, {
        model: "fake/other",
      })
      const instruction = await asked()
      t.clock.advance(15_000)
      expect((await open).status).toBe(504)
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_run",
          outcome: "succeeded",
          reply: "Three mails, none urgent.",
        },
      ])
      t.server.tick()
      await ack(t, HOST, instruction.id, {
        changed: true,
        model: "fake/other",
        effort: "default",
        interrupted: true,
      })
      expect(await notices()).toEqual([])
      expect(await typed()).toEqual([])
      // no message is left for an ID that is gone
      const db = new Database(join(t.dataDir, "autocode.db"), {
        readonly: true,
      })
      try {
        expect(
          db
            .query(
              "SELECT COUNT(*) AS n FROM messages WHERE subject = " +
                "'your model changed'",
            )
            .get(),
        ).toEqual({ n: 0 })
      } finally {
        db.close()
      }
    })

    /*
     * The review before 1.4.3. A failed run's session is kept; the owner
     * goes on in it and registers it as an agent. From then on the session
     * is that agent's: its steps, its turns, and a change of its model,
     * which the first cut of 1.4.3 dropped (the session still counted as
     * the run's, whose agent was gone).
     */
    test("an agent registered in the session that a failed run left: its steps are its own, and a change of its model is recorded and told", async () => {
      // the run runs out of its time: failed, its session kept
      t.clock.advance(61 * 60_000)
      t.server.tick()
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      await report(t, HOST, [
        { type: "turn.ended", session: "ses_run", outcome: "interrupted" },
      ])
      expect((await owner("GET", `/v1/runs/${run}`)).body.run.state).toBe(
        "failed",
      )
      await registered(t, HOST, "ses_run", "team:x")
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      // it works: a turn of its own, whose step says its model
      await report(t, HOST, [
        { type: "turn.started", session: "ses_run", by: "user" },
        step({ session: "ses_run", model: "fake/main", effort: "high" }),
      ])
      expect(await agent("team:x")).toMatchObject({
        model: "fake/main",
        effort: "high",
      })
      // its dollars too: the agent's, not the run's of the session's past
      expect((await agent("team:x")).cost.today_usd).toBe(0.01)
      expect((await owner("GET", `/v1/runs/${run}`)).body.run.cost).toBe(0.01)
      const { reply } = await change(
        { model: "fake/other" },
        SET("fake/other", "default"),
        true,
        "/v1/agents/team:x/model",
      )
      expect(reply.status).toBe(200)
      expect(reply.body.agent).toMatchObject({
        id: "team:x",
        model: "fake/other",
      })
      expect((await changes()).at(-1)).toEqual([
        "team:x",
        expect.objectContaining({ model: "fake/other", by: "owner" }),
      ])
      // told, into its running turn
      expect((await typed()).join("\n")).toContain(
        "The owner changed your model from fake/main to fake/other",
      )
    })
  })

  test("only the owner: a session's token and the consumer token get 403, no token 401; nothing is sent", async () => {
    const body = { model: "hub/sonnet" }
    for (const token of [session, t.consumer]) {
      const res = await call(t.url, token, "POST", PATH, body)
      expect(res.status).toBe(403)
      expect(res.body.error.code).toBe("forbidden")
    }
    expect((await call(t.url, undefined, "POST", PATH, body)).status).toBe(401)
    expect(await instructions(t, HOST)).toEqual([])
  })

  test("the API's description lists the route, for the admin token", async () => {
    const api = (await call(t.url, undefined, "GET", "/openapi.json")).body
    const route = api.paths["/v1/agents/{id}/model"].post
    expect(route["x-tokens"]).toEqual(["admin"])
    expect(route.summary).toBe(
      "set an agent's model and effort {model: provider/model, effort: " +
        'its variant, "" for none}, at least one; answers once the plugin ' +
        "of the agent's machine has set it in OpenCode (409 model_refused " +
        "with the reason, 409 host_offline, 504 no_answer after 15 s)",
    )
  })
})
