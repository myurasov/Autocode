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
  readySession,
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
      `Agent ${id}: its effort xhigh is no longer offered for fake/main; ` +
        "it now runs with high",
    ])
  } finally {
    await admin("DELETE", `/v1/agents/${enc(id)}`).catch(() => {})
  }
}, 180_000)
