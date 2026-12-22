/*
 * 1.6.4 end to end, with real OpenCode sessions and the fake model (spec,
 * Context Size). The owner, 2026-12-22: "how did gaming master's context grow
 * to 600+k?": OpenCode runs a prompt that was typed while a compaction ran in
 * the compaction's own execution, and Autocode took that whole turn for the
 * compaction. Then: "yes on 1;2 - repeat 3 times, forcefully compact after".
 *
 * 1: the compaction is done when OpenCode says so: the typed turn is told
 * ("compaction done" comes into it), its context is measured, and its cost is
 * the owner's. 2: a turn that goes on past agent.compact_at is told again
 * every five steps, three times, then compacted in its middle (OpenCode's
 * steer delivery of a compaction), and goes on.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  admin,
  agentStatus,
  callTool,
  readySession,
  settingsTold,
} from "../helpers/autocode.ts"
import { nodes } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const run = crypto.randomUUID().slice(0, 6)
const node = nodes.at(-1)!
const enc = encodeURIComponent
let oc: OpenCode
let fake: FakeModel
const made: string[] = []

// A session of its own with an agent whose threshold is 20,000 tokens.
async function agentOf(name: string) {
  const id = `e2e:${run}:${name}`
  const session = (await readySession(oc)).id
  await callTool(oc, session, "autocode_me", { action: "register", id })
  made.push(id)
  await admin("PATCH", "/v1/settings", {
    agents: { [id]: { "agent.compact_at": 20_000 } },
  })
  await settingsTold(id, oc, session)
  return { id, session }
}
const history = async (id: string, kind: string) =>
  (await admin("GET", `/v1/history?kind=${kind}&agent=${enc(id)}`))
    .history as any[]
const asked = async (session: string) =>
  ((await fake.requests()) as any[]).filter((r) => r.session === session)
const holds = (r: any, text: string) =>
  JSON.stringify(r.messages).includes(text)

beforeAll(async () => {
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  oc = new OpenCode(node)
  fake = new FakeModel(node)
})

afterAll(async () => {
  for (const id of made)
    await admin("DELETE", `/v1/agents/${enc(id)}`).catch(() => {})
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": null },
    agents: Object.fromEntries(made.map((id) => [id, null])),
  })
})

describe("a compaction ends when OpenCode says so", () => {
  test("a prompt typed while the compaction runs: 'compaction done' comes into its turn, its context is measured, its cost is the owner's", async () => {
    const { id, session } = await agentOf("typed")
    await fake.script(
      [
        {
          session,
          reply: "a long context",
          usage: { prompt_tokens: 50_000, completion_tokens: 100 },
        },
        {
          session,
          match: "[autocode] compaction next",
          reply: "Notes written; ready for the compaction.",
          usage: { prompt_tokens: 51_000, completion_tokens: 100 },
        },
        // the compaction takes its time: the owner types during it
        {
          session,
          kind: "compaction",
          delay_ms: 8000,
          reply: "## Objective\n- the summary of the test\n",
        },
        // the typed prompt's turn: a slow step, so that Autocode's notice
        // comes into it, then its end
        {
          session,
          match: "typed during the compaction",
          tool_calls: [{ name: "shell", arguments: { command: "sleep 8" } }],
          usage: { prompt_tokens: 5000, completion_tokens: 50 },
        },
        {
          session,
          match: "typed during the compaction",
          reply: "the typed turn's end",
          usage: { prompt_tokens: 6000, completion_tokens: 50 },
        },
      ],
      true,
    )
    await oc.run(session, "grow", 90_000)
    // idle past the threshold: the notice, its turn, then the compaction
    await until(
      async () => (await history(id, "session.compacted")).length === 1,
      { timeoutMs: 90_000, intervalMs: 300, what: "the compaction" },
    )
    // it runs for 8 s: the owner types in its middle
    await new Promise((r) => setTimeout(r, 2500))
    expect(await history(id, "session.compact.done")).toEqual([])
    await oc.prompt(session, "typed during the compaction")
    // OpenCode says the compaction ended and goes on with the prompt: the
    // compaction is done while that turn still runs
    await until(
      async () => (await history(id, "session.compact.done")).length === 1,
      { timeoutMs: 60_000, intervalMs: 300, what: "the compaction done" },
    )
    const during = (await admin("GET", `/v1/agents/${enc(id)}`)).agent
    expect(during.busy).toBe(true)
    await agentStatus(id, "idle", 90_000)
    // "compaction done" came into the typed turn
    const requests = await asked(session)
    const last = requests.filter((r) => r.kind === "primary").at(-1)
    expect(holds(last, "[autocode] compaction done, during your turn")).toBe(
      true,
    )
    expect(holds(last, "typed during the compaction")).toBe(true)
    // its steps counted as the context (through 1.6.3: none was measured)
    const view = (await admin("GET", `/v1/costs/${enc(id)}`)).cost
    expect(view.context).toBe(6000)
    // one compaction, done once; no second one after the typed turn
    expect((await history(id, "session.compacted")).length).toBe(1)
    expect((await history(id, "session.compact.done")).length).toBe(1)
    // the typed turn's cost is the owner's, not the compaction's
    const causes = Object.fromEntries(
      ((await admin("GET", `/v1/costs/${enc(id)}`)).causes as any[]).map(
        (c) => [c.cause, c],
      ),
    )
    expect(causes.owner.turns).toBeGreaterThanOrEqual(2)
  }, 300_000)
})

describe("a turn that goes on past the threshold", () => {
  test("it is told again three times, then compacted in the middle of the turn, and goes on", async () => {
    const { id, session } = await agentOf("force")
    const status = (i: number) => ({
      session,
      tool_calls: [{ name: "autocode_me", arguments: { action: "status" } }],
      usage: { prompt_tokens: 30_000 + i * 100, completion_tokens: 20 },
      // slower than the server's tick, which counts the steps
      delay_ms: 1200,
    })
    await fake.script(
      [
        // after the forced compaction: the turn's end, with a small context
        {
          session,
          match: "in the middle of your turn",
          reply: "went on after the forced compaction",
          usage: { prompt_tokens: 4000, completion_tokens: 20 },
        },
        ...Array.from({ length: 40 }, (_, i) => status(i)),
      ],
      true,
    )
    await oc.prompt(session, "a turn that does not end")
    const compacted = await until(
      async () => (await history(id, "session.compacted"))[0],
      { timeoutMs: 150_000, intervalMs: 500, what: "the forced compaction" },
    )
    expect(compacted.data).toMatchObject({ limit: 20_000, forced: true })
    // the notice and its three repeats came into the turn first
    const noticed = (await history(id, "session.compact.noticed"))
      .map((h) => h.data.again ?? 0)
      .reverse()
    // (the turn goes on past the threshold: a new pass may have begun)
    expect(noticed.slice(0, 4)).toEqual([0, 1, 2, 3])
    await until(
      async () => (await history(id, "session.compact.done")).length === 1,
      { timeoutMs: 60_000, intervalMs: 300, what: "the compaction done" },
    )
    await agentStatus(id, "idle", 90_000)
    const requests = await asked(session)
    // OpenCode compacted in the middle of the turn: one request for it
    expect(requests.filter((r) => r.kind === "compaction").length).toBe(1)
    const primary = requests.filter((r) => r.kind === "primary")
    for (const n of [1, 2, 3])
      expect(
        primary.some((r) =>
          holds(r, `[autocode] compaction next, again (${n} of 3), during`),
        ),
      ).toBe(true)
    // the turn went on from the summary, and was told why
    const last = primary.at(-1)
    expect(holds(last, "[autocode] compaction done, during your turn")).toBe(
      true,
    )
    expect(holds(last, "in the middle of your turn")).toBe(true)
    expect(holds(last, "conversation-checkpoint")).toBe(true)
    // one turn: it did not end for the compaction
    const session2 = await oc.getSession(session)
    expect(session2.outcome).toBe("succeeded")
    const view = (await admin("GET", `/v1/costs/${enc(id)}`)).cost
    expect(view.context).toBe(4000)
    expect(await history(id, "session.compact.failed")).toEqual([])
  }, 300_000)
})
