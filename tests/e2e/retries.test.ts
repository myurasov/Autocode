/*
 * Tier 0b3 end to end, on every machine of the topology: when the model's
 * provider keeps failing (the fake model answers 500), OpenCode gives up on
 * the turn (2.2.0: after 11 requests, about 85 s) and reports it failed with
 * its error type; the agent is in the error state; once the provider answers
 * again, Autocode's retry prompt continues the work and the agent recovers.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  admin,
  agentStatus,
  callTool,
  hostOf,
  readySession,
  settingsTold,
} from "../helpers/autocode.ts"
import { nodes } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const run = crypto.randomUUID().slice(0, 6)
// OpenCode 2.2.0's requests for one turn before it gives up on a 500
const FAILS = 11

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p: any) => p?.text ?? "").join("")
      : JSON.stringify(content ?? "")

// The last user text of each model request of a session, oldest first.
async function prompts(node: string, session: string): Promise<string[]> {
  const out: string[] = []
  for (const r of await new FakeModel(node).requests()) {
    if (r.session !== session || r.kind !== "primary") continue
    const users = (r.messages as any[]).filter((m) => m?.role === "user")
    const last = users.at(-1)
    if (last) out.push(textOf(last.content))
  }
  return out
}

beforeAll(async () => {
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s", "agent.retry_interval": "2s" },
  })
})

afterAll(async () => {
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": null, "agent.retry_interval": null },
  })
})

test("a provider that fails, then answers again: the error state, a retry, recovery", async () => {
  await Promise.all(
    nodes.map(async (node) => {
      const oc = new OpenCode(node)
      const s = await readySession(oc)
      const id = `e2e:${run}:${node}:retry`
      await callTool(oc, s.id, "autocode_me", { action: "register", id })
      await new FakeModel(node).script(
        [
          ...Array.from({ length: FAILS }, () => ({
            session: s.id,
            kind: "primary" as const,
            error: { status: 500 },
          })),
          { session: s.id, reply: `Recovered ${id}.` },
        ],
        true,
      )
      await oc.prompt(s.id, `Work for ${id}.`)
      const failed = await agentStatus(id, "error", 170_000)
      expect(failed.error, node).toMatchObject({
        type: "provider.internal",
        retries: 0,
        retryable: true,
      })
      // the retry reaches the model, which answers again
      const retry = await until(
        async () =>
          (await prompts(node, s.id)).find((p) =>
            p.includes("[autocode] retry 1"),
          ),
        { timeoutMs: 60_000, intervalMs: 500, what: `the retry on ${node}` },
      )
      expect(retry).toContain("Your last turn failed: provider.internal (at ")
      expect(retry).toContain("Continue where you left off.")
      const ok = await agentStatus(id, "idle", 60_000)
      expect(ok.error, node).toBeUndefined()
      const recovered = (
        await admin("GET", `/v1/history?kind=agent.recovered&agent=${id}`)
      ).history
      expect(recovered.length, node).toBe(1)
      expect(recovered[0].data).toMatchObject({
        error: "provider.internal",
        retries: 1,
      })
      // 1.6.10: none of the failed calls had begun to answer, so they cost
      // nothing that has to be told of
      const costly = await admin(
        "GET",
        `/v1/history?kind=call.failing&agent=${id}`,
      )
      expect(costly.history, node).toEqual([])
    }),
  )
}, 300_000)

/*
 * 1.4.2 (the owner, 2026-12-05: an agent "errored out with "Error:
 * Provider request failed with HTTP 429 ...", but it is not detected"). A
 * provider's rate limit: OpenCode gives up on the turn as for a 500, and
 * 2.4.5 then starts a turn of its own that ends "succeeded" at once, with
 * nothing in it. Autocode took that for the recovery: the agent stood idle
 * with a failed turn and no retry came. The error state must hold until a
 * retry is answered.
 */
test("a provider's rate limit (429): the error state holds until a retry is answered", async () => {
  await Promise.all(
    nodes.map(async (node) => {
      const oc = new OpenCode(node)
      const s = await readySession(oc)
      const id = `e2e:${run}:${node}:limit`
      await callTool(oc, s.id, "autocode_me", { action: "register", id })
      await new FakeModel(node).script(
        [
          // as it was live: the limit came in the middle of the work, after
          // steps that called tools
          {
            session: s.id,
            tool_calls: [
              { name: "autocode_me", arguments: { action: "status" } },
            ],
          },
          ...Array.from({ length: FAILS }, () => ({
            session: s.id,
            kind: "primary" as const,
            error: { status: 429 },
          })),
          { session: s.id, reply: `Recovered ${id}.` },
        ],
        true,
      )
      await oc.prompt(s.id, `Work for ${id}.`)
      const failed = await agentStatus(id, "error", 170_000)
      expect(failed.error, node).toMatchObject({
        type: "provider.rate-limit",
        retries: 0,
        retryable: true,
      })
      // the retry reaches the model, which answers again
      const retry = await until(
        async () =>
          (await prompts(node, s.id)).find((p) =>
            p.includes("[autocode] retry 1"),
          ),
        { timeoutMs: 60_000, intervalMs: 500, what: `the retry on ${node}` },
      )
      expect(retry).toContain("Your last turn failed: provider.rate-limit (at ")
      const ok = await agentStatus(id, "idle", 60_000)
      expect(ok.error, node).toBeUndefined()
      const recovered = (
        await admin("GET", `/v1/history?kind=agent.recovered&agent=${id}`)
      ).history
      expect(recovered.length, node).toBe(1)
      expect(recovered[0].data).toMatchObject({
        error: "provider.rate-limit",
        retries: 1,
      })
      // what OpenCode did after the failure, for the run's record: an
      // empty turn of its own (2.4.5) or none (2.3.0)
      const ends = (
        await admin("GET", `/v1/history?kind=turn.ended&agent=${id}`)
      ).history.map((h: any) => h.data)
      console.log(
        `rate limit on ${node}: turn ends, newest first:`,
        JSON.stringify(ends),
      )
    }),
  )
}, 300_000)

/*
 * 1.4.2 (the owner, 2026-12-05: "when i switch model, agent shopuld cancel
 * old model retruies and receive a message about that so it starts work on
 * new model"; his session still said "Retrying in 7s · attempt 3 · Model
 * capacity reached for ..." on the old model). The provider fails the old
 * model's requests and OpenCode asks again; the owner sets another model:
 * the plugin stops the turn, the agent is told, and its next turn runs on
 * the new model.
 */
test("the owner's change of a model stops a turn that retries on the old one: the agent is told and goes on, on the new model", async () => {
  await Promise.all(
    nodes.map(async (node) => {
      const oc = new OpenCode(node)
      const s = await readySession(oc)
      const id = `e2e:${run}:${node}:switch`
      await callTool(oc, s.id, "autocode_me", { action: "register", id })
      const fake = new FakeModel(node)
      const asked = async (model: string) =>
        (await fake.requests()).filter(
          (r) =>
            r.session === s.id && r.kind === "primary" && r.model === model,
        )
      const before = (await asked("main")).length
      await fake.script(
        [
          // the old model's provider is out of capacity for good
          ...Array.from({ length: 40 }, () => ({
            session: s.id,
            model: "main",
            kind: "primary" as const,
            error: { status: 429 },
          })),
          { session: s.id, model: "other", reply: `Went on ${id}.` },
        ],
        true,
      )
      await oc.prompt(s.id, `Work for ${id}.`)
      // OpenCode asked again: the turn is in its retries
      await until(async () => (await asked("main")).length >= before + 2, {
        timeoutMs: 60_000,
        intervalMs: 250,
        what: `OpenCode's retry on ${node}`,
      })
      const reply = await admin("POST", `/v1/agents/${id}/model`, {
        model: "fake/other",
      })
      expect(reply.agent.model, node).toBe("fake/other")
      const change = (
        await admin("GET", `/v1/history?kind=agent.model&agent=${id}`)
      ).history[0].data
      expect(change, node).toMatchObject({
        model: "fake/other",
        was_model: "fake/main",
        by: "owner",
        interrupted: true,
      })
      // the notice is a prompt of its own, and the new model answers it
      const told = await until(
        async () =>
          (await asked("other")).find((r) =>
            JSON.stringify(r.messages).includes(
              "[autocode] your model changed",
            ),
          ),
        { timeoutMs: 60_000, intervalMs: 500, what: `the notice on ${node}` },
      )
      expect(JSON.stringify(told.messages)).toContain(
        "The owner changed your model from fake/main to fake/other. Your " +
          "turn was stopped while OpenCode retried a request to fake/main. " +
          "Continue where you left off, on the new model.",
      )
      const ok = await agentStatus(id, "idle", 60_000)
      expect(ok.error, node).toBeUndefined()
      expect(ok.model, node).toBe("fake/other")
      // no request went to the old model after the change
      const old = (await asked("main")).length
      await Bun.sleep(3000)
      expect((await asked("main")).length, node).toBe(old)
    }),
  )
}, 300_000)

/*
 * 1.4.0-alpha1 (the owner, 2026-12-05: "i want to impolement an automatic
 * recovery for such failures", after sessions set to claude-agent/fable
 * with the effort xhigh began to fail with "Variant unavailable for
 * claude-agent/fable: xhigh"): a session set to an effort that its model
 * does not offer. OpenCode fails each of its turns before the model is
 * asked (provider.no-route), so a retry alone would fail for ever. Autocode
 * has the plugin set the nearest effort the model has (the rig's model
 * offers high alone) and retries at once: the turn runs, the agent is well.
 */
test("a session whose effort its model no longer offers: the nearest one is set, the turn is retried at once, the agent works again", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  await oc.loadLocation()
  const s = await oc.createSession({
    model: { providerID: "fake", id: "main", variant: "high" },
  })
  const id = `e2e:${run}:effort-gone`
  const enc = encodeURIComponent
  try {
    await callTool(oc, s.id, "autocode_me", { action: "register", id })
    const before = await agentStatus(id, "idle", 30_000)
    expect(before.effort).toBe("high")
    // 1.5.2: the way back is tried five seconds after the loss, not ten
    // minutes
    await admin("PATCH", "/v1/settings", {
      agents: { [id]: { "agent.effort_return": "5s" } },
    })
    // as when OpenCode's list of models changed under the session: it is
    // set to an effort the model does not have (OpenCode takes any name)
    await oc.api("POST", `/api/session/${s.id}/model`, {
      model: { providerID: "fake", id: "main", variant: "xhigh" },
    })
    await new FakeModel(node).script(
      [{ session: s.id, reply: `Recovered ${id}.` }],
      true,
    )
    await oc.prompt(s.id, `Work for ${id}.`)
    // the turn fails at once; the look, the change, the retry
    const retry = await until(
      async () =>
        (await prompts(node, s.id)).find((p) =>
          p.includes("[autocode] retry 1"),
        ),
      { timeoutMs: 60_000, intervalMs: 500, what: "the retry's prompt" },
    )
    expect(retry).toContain("Your last turn failed: provider.no-route (at ")
    const well = await agentStatus(id, "idle", 60_000)
    expect(well.error).toBeUndefined()
    expect(well).toMatchObject({ model: "fake/main", effort: "high" })
    // OpenCode's session has the effort the plugin set
    expect((await oc.getSession(s.id)).model).toMatchObject({
      providerID: "fake",
      id: "main",
      variant: "high",
    })
    const changes = (
      await admin("GET", `/v1/history?kind=agent.model&agent=${enc(id)}`)
    ).history
    // newest first: the recovery's change, and before it this test's own
    // (the failed turn's start said the effort it was set to)
    expect(changes.map((h: any) => h.data)).toEqual([
      {
        model: "fake/main",
        effort: "high",
        was_model: "fake/main",
        was_effort: "xhigh",
        by: "recovery",
        error: "provider.no-route",
      },
      {
        model: "fake/main",
        effort: "xhigh",
        was_model: "fake/main",
        was_effort: "high",
      },
    ])
    const told = (await admin("GET", "/v1/inbox")).items.filter(
      (i: any) => i.agent === id && i.kind === "alert",
    )
    expect(told.map((i: any) => i.title)).toEqual([
      `Agent ${id}: its effort xhigh was not offered for fake/main; ` +
        "it now runs with high",
    ])
    /*
     * 1.5.2: the effort's way back. The rig's model still offers high
     * alone, so the plugin, asked between turns, looks at OpenCode's own
     * list for the session's folder and sets nothing: History says why,
     * the session keeps high, and the alert stays.
     */
    const tried = await until(
      async () =>
        (
          await admin(
            "GET",
            `/v1/history?kind=recovery.failed&agent=${enc(id)}`,
          )
        ).history.find((h: any) => h.data.back === true),
      { timeoutMs: 90_000, intervalMs: 1000, what: "the way back's try" },
    )
    expect(tried.data).toEqual({
      back: true,
      effort: "xhigh",
      why:
        "the model fake/main does not offer the effort xhigh; it offers: " +
        "high",
    })
    expect((await oc.getSession(s.id)).model).toMatchObject({
      variant: "high",
    })
    expect((await agentStatus(id, "idle", 30_000)).lost_effort).toBe("xhigh")
  } finally {
    await admin("PATCH", "/v1/settings", {
      agents: { [id]: { "agent.effort_return": null } },
    }).catch(() => {})
    await admin("DELETE", `/v1/agents/${enc(id)}`).catch(() => {})
  }
}, 180_000)

/*
 * 1.5.0 (the owner, 2026-12-12: "i want to implement the ability to auto
 * switch the model and/or provider after X retries (or when itc certail
 * model or provider are down)"; "i want to also have an option
 * \"auto-return\" so that agents are returned to original model/effort
 * when problem with model/provider is resolved"): the model fallback with
 * a real OpenCode. fake/main keeps failing; its substitute in the table is
 * fake/other. One machine after the other, since the table is the
 * server's.
 */
test("a model that keeps failing: the agent goes on with its substitute and is told; the model is down with one alert; marked up, the agent is back on its own model; left alone, it tries its own model by itself and a turn that works there marks it up", async () => {
  const HOME = "fake/main"
  const SUB = "fake/other"
  const table = async () =>
    (await admin("GET", "/v1/fallbacks")).fallbacks.find(
      (r: any) => r.model === HOME,
    )
  const alerts = async () =>
    (await admin("GET", "/v1/inbox")).items.filter(
      (i: any) =>
        i.kind === "alert" && String(i.title).startsWith(`Model ${HOME} is`),
    )
  await admin("PATCH", "/v1/settings", {
    // one failed turn is enough here (a failed turn takes OpenCode over a
    // minute); nothing goes back by itself until the last part
    server: { "agent.fallback_after": 1, "agent.fallback_return": "0s" },
  })
  await admin("POST", "/v1/fallbacks", { model: HOME, substitute: SUB })
  try {
    for (const node of nodes) {
      const oc = new OpenCode(node)
      const s = await readySession(oc)
      const id = `e2e:${run}:${node}:fallback`
      await callTool(oc, s.id, "autocode_me", { action: "register", id })
      const fake = new FakeModel(node)
      const asked = async (model: string) =>
        (await fake.requests()).filter(
          (r) =>
            r.session === s.id && r.kind === "primary" && r.model === model,
        )
      const agent = async () =>
        (await admin("GET", "/v1/agents")).agents.find((a: any) => a.id === id)
      const on = (model: string, what: string, timeoutMs = 240_000) =>
        until(
          async () => {
            const a = await agent()
            return a?.model === model && a.status === "idle" && !a.error
              ? a
              : undefined
          },
          { timeoutMs, intervalMs: 500, what: `${what} on ${node}` },
        )
      // the model fails for good, for this session; any other answers
      const failing = () =>
        fake.script(
          Array.from({ length: 60 }, () => ({
            session: s.id,
            model: "main",
            kind: "primary" as const,
            error: { status: 500 },
          })),
        )

      // 1. the turn fails; in place of a retry on the same model, the
      // agent goes on with the substitute
      await failing()
      await oc.prompt(s.id, `Work for ${id}.`)
      const moved = await on(SUB, "the move to the substitute")
      expect(moved.home_model, node).toBe(HOME)
      expect(typeof moved.away_since, node).toBe("string")
      const told = (await asked("other")).find((r) =>
        JSON.stringify(r.messages).includes("Autocode changed your model"),
      )
      expect(JSON.stringify(told?.messages), node).toContain(
        `Autocode changed your model from ${HOME} to ${SUB}`,
      )
      expect(JSON.stringify(told?.messages), node).toContain(
        `You go back to ${HOME} once it is up again. Continue where you ` +
          "left off, on the new model.",
      )
      const change = (
        await admin("GET", `/v1/history?kind=agent.model&agent=${id}`)
      ).history[0].data
      expect(change, node).toMatchObject({
        model: SUB,
        was_model: HOME,
        by: "fallback",
      })
      // the model is down, by Autocode, with one alert for the outage;
      // 1.6.0: on the machine of the agent that left it, and no other
      const down = (await table()).down
      expect(down, node).toMatchObject({ by: "autocode" })
      expect(down.machines?.length, node).toBe(1)
      expect((await alerts()).length, node).toBe(1)
      expect((await alerts())[0].title, node).toBe(
        `Model ${HOME} is down on ${down.machines[0]} ` +
          `(provider.internal): its agents there go on with ${SUB}`,
      )
      // no request goes to the model that is down meanwhile
      const old = (await asked("main")).length
      await oc.prompt(s.id, `More work for ${id}.`)
      await on(SUB, "a turn on the substitute", 60_000)
      expect((await asked("main")).length, node).toBe(old)

      // 2. the owner marks the model up: the agent is back on its own
      // model between turns, and the alert is closed
      await fake.script([])
      await admin("POST", "/v1/fallbacks", { model: HOME, down: false })
      const home = await on(HOME, "the way home", 60_000)
      expect(home.home_model, node).toBeUndefined()
      expect((await alerts()).length, node).toBe(0)
      // its next turn runs on its own model, and it is told
      await oc.prompt(s.id, `Work at home for ${id}.`)
      await until(
        async () =>
          (await asked("main")).find((r) =>
            JSON.stringify(r.messages).includes(
              `Autocode set your model back from ${SUB} to ${HOME}`,
            ),
          ),
        { timeoutMs: 60_000, intervalMs: 500, what: `the notice on ${node}` },
      )
      await on(HOME, "a turn at home", 60_000)

      // 3. the auto-return: the model fails again, the agent moves again;
      // nobody marks the model up; after agent.fallback_return the agent
      // tries its own model by itself, and a turn that works marks it up
      await admin("PATCH", "/v1/settings", {
        agents: { [id]: { "agent.fallback_return": "5s" } },
      })
      // the agent is told of its setting in a turn of its own: that one
      // first, so that the next turn is this test's
      await settingsTold(id, oc, s.id)
      // its moves to the substitute, by History: the agent is back home
      // five seconds after one, so its model alone is no sign of it
      const moves = async () =>
        (
          await admin("GET", `/v1/history?kind=agent.model&agent=${id}`)
        ).history.filter(
          (h: any) => h.data.by === "fallback" && h.data.model === SUB,
        ).length
      const before = await moves()
      await failing()
      await oc.prompt(s.id, `Still more work for ${id}.`)
      await until(async () => (await moves()) > before, {
        timeoutMs: 240_000,
        intervalMs: 500,
        what: `the second move on ${node}`,
      })
      expect((await table()).down, node).toMatchObject({ by: "autocode" })
      expect((await alerts()).length, node).toBe(1)
      // the model answers again, and nobody says so
      await fake.script([])
      await on(HOME, "the return by itself", 120_000)
      // nothing proved it yet: the model is still down
      expect((await table()).down, node).toMatchObject({ by: "autocode" })
      await oc.prompt(s.id, `Last work for ${id}.`)
      await until(async () => (await table()).down === null, {
        timeoutMs: 60_000,
        intervalMs: 500,
        what: `the model up again on ${node}`,
      })
      const well = await on(HOME, "the turn that proves it", 60_000)
      expect(well.home_model, node).toBeUndefined()
      expect((await alerts()).length, node).toBe(0)
      await admin("PATCH", "/v1/settings", {
        agents: { [id]: { "agent.fallback_return": null } },
      })
    }
  } finally {
    await admin("POST", "/v1/fallbacks", { model: HOME, remove: true }).catch(
      () => {},
    )
    await admin("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": null, "agent.fallback_return": null },
    })
  }
}, 1_500_000)

/*
 * 1.6.12 (the owner, 2026-12-25: "yes", to "Let two models cover each
 * other, so that both rows can stay" and "Count a used-up budget as a
 * reason to fall back"). A gateway's HTTP 422 once a key's budget is used
 * up: OpenCode calls it a bad request. fake/main and fake/other cover each
 * other here.
 */
const HUB = {
  status: 422,
  body: {
    error: {
      message:
        "Budget has been exceeded! Current cost: 10044.24, Max budget: 10000.0",
      type: "budget_exceeded",
      param: null,
      code: "422",
    },
  },
}
const PAIR = ["fake/main", "fake/other"] as const
const rowsOf = async () =>
  (await admin("GET", "/v1/fallbacks")).fallbacks as any[]
const pair = async () => {
  for (const [model, substitute] of [PAIR, [PAIR[1], PAIR[0]] as const])
    await admin("POST", "/v1/fallbacks", { model, substitute })
}
const unpair = async () => {
  for (const model of PAIR)
    await admin("POST", "/v1/fallbacks", { model, remove: true }).catch(
      () => {},
    )
}

test("a used-up budget, and two models that cover each other: the agent goes on with the other one; with both used up it stays, is retried and is not sent back and forth; once they answer, it is back at work and comes home", async () => {
  const [HOME, SUB] = PAIR
  await admin("PATCH", "/v1/settings", {
    server: { "agent.fallback_after": 2, "agent.fallback_return": "30s" },
  })
  await pair()
  try {
    for (const node of nodes) {
      const oc = new OpenCode(node)
      const s = await readySession(oc)
      const id = `e2e:${run}:${node}:budget`
      await callTool(oc, s.id, "autocode_me", { action: "register", id })
      const fake = new FakeModel(node)
      const agent = async () =>
        (await admin("GET", "/v1/agents")).agents.find((a: any) => a.id === id)
      const usedUp = (...models: string[]) =>
        fake.script(
          models.flatMap((model) =>
            Array.from({ length: 80 }, () => ({
              session: s.id,
              model,
              kind: "primary" as const,
              error: HUB,
            })),
          ),
        )
      const alerts = async () =>
        (await admin("GET", "/v1/inbox")).items
          .filter((i: any) => i.kind === "alert")
          .filter((i: any) => i.agent === id || /^Model fake/.test(i.title))
      const moves = async () =>
        (
          await admin("GET", `/v1/history?kind=agent.model&agent=${id}`)
        ).history.filter((h: any) => h.data.by === "fallback")
      const well = (what: string, model?: string) =>
        until(
          async () => {
            const a = await agent()
            return a?.status === "idle" &&
              !a.error &&
              !(model && a.model !== model)
              ? a
              : undefined
          },
          { timeoutMs: 120_000, intervalMs: 250, what: `${what} on ${node}` },
        )

      // 1. its own model's budget is used up: the other one takes over
      await usedUp("main")
      await oc.prompt(s.id, `Work for ${id}.`)
      const moved = await well("the move", SUB)
      expect(moved.home_model, node).toBe(HOME)
      const [down, ...more] = await alerts()
      expect(more, node).toEqual([])
      expect(down.title, node).toMatch(
        /^Model fake\/main is down on .+ \(provider\.quota\): its agents there go on with fake\/other$/,
      )
      expect(down.body, node).toContain(HUB.body.error.message)

      // 2. the other one's too: it stays there, and is retried
      await usedUp("main", "other")
      const before = (await moves()).length
      await oc.prompt(s.id, `More work for ${id}.`)
      await until(async () => (await rowsOf()).every((r) => r.down), {
        timeoutMs: 60_000,
        intervalMs: 250,
        what: `both down on ${node}`,
      })
      const stuck = await agent()
      expect(stuck, node).toMatchObject({ model: SUB, home_model: HOME })
      expect(stuck.error, node).toMatchObject({
        type: "provider.quota",
        retryable: true,
      })
      expect(
        (await alerts()).map((i: any) => i.title).join("\n"),
        node,
      ).toMatch(/Model fake\/other is down .+ and so is every model that/)
      // a while with nothing that works: a few moves, not one a second
      await Bun.sleep(45_000)
      expect((await moves()).length - before, node).toBeLessThan(5)

      // 3. both answer again: it is at work, then home, and its own model
      // is up. (The other one's mark stays while an agent of this machine
      // has it as its own model, until a turn of that one works.)
      await fake.script([])
      await well("the recovery")
      await well("the way home", HOME)
      await oc.prompt(s.id, `Last work for ${id}.`)
      await until(
        async () => !(await rowsOf()).find((r) => r.model === HOME).down,
        { timeoutMs: 60_000, intervalMs: 250, what: `home up on ${node}` },
      )
      const home = await well("home", HOME)
      expect(home.home_model, node).toBeUndefined()
      await admin("POST", "/v1/fallbacks", { model: SUB, down: false })
      expect(await alerts(), node).toEqual([])
    }
  } finally {
    await unpair()
    await admin("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": null, "agent.fallback_return": null },
    })
  }
}, 900_000)

test("a job's run whose very first request is refused, its model being down: it goes on with the substitute and ends with its result", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  await oc.loadLocation()
  const job = `e2e-${run}-budget`
  await pair()
  await admin("POST", "/v1/fallbacks", { model: PAIR[0], down: true })
  try {
    await admin("PUT", `/v1/jobs/${job}`, {
      host: (await hostOf(node)).id,
      model: PAIR[0],
      prompt: `Say the word ${run}.`,
      trigger: "fire-only",
    })
    const fake = new FakeModel(node)
    await fake.script([
      ...Array.from({ length: 20 }, () => ({
        match: `Say the word ${run}.`,
        model: "main",
        kind: "primary" as const,
        error: HUB,
      })),
      { match: "Autocode changed your model", model: "other", reply: "word" },
    ])
    await admin("POST", `/v1/jobs/${job}/run`)
    const ended = await until(
      async () =>
        (await admin("GET", `/v1/runs?job=${job}`)).runs.find((r: any) =>
          ["succeeded", "failed"].includes(r.state),
        ),
      { timeoutMs: 90_000, intervalMs: 500, what: "the run's end" },
    )
    expect(ended).toMatchObject({ state: "succeeded", result: "word" })
    const changes = (
      await admin("GET", `/v1/history?kind=agent.model&agent=${ended.id}`)
    ).history.map((h: any) => [h.data.was_model, h.data.model, h.data.by])
    // moved once, at its first failure; nothing else changed its model
    expect(changes).toEqual([[PAIR[0], PAIR[1], "fallback"]])
    expect(
      (await admin("GET", `/v1/history?kind=turn.ended&agent=${ended.id}`))
        .history.length,
    ).toBe(2)
  } finally {
    await admin("DELETE", `/v1/jobs/${job}`).catch(() => {})
    await unpair()
  }
}, 180_000)
