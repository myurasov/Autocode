/*
 * Spike check 13 (1.6.5): when real OpenCode delivers a prompt that was put
 * into a running turn (the steer delivery). The server's rule "a wait never
 * holds back what Autocode has put into the turn" rests on it (spec,
 * Messages): the prompt is announced at once, under the ID it was given, and
 * delivered only at the turn's next step, after the tool call that runs;
 * session.inbox.delivered says when. The owner, 2026-12-22: "implement, cut
 * a release", to the finding on an agent whose wait sat out its whole time
 * while the reply was in its turn already.
 */
import { beforeAll, describe, expect, test } from "bun:test"
import { nodes } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { probe } from "../helpers/probe.ts"
import { until } from "../helpers/wait.ts"

const oc = new OpenCode(nodes[0]!)
const fake = new FakeModel(nodes[0]!)

// A prompt's ID as Autocode's server makes it (server/src/delivery.ts).
function promptId(now: number): string {
  const time = Math.floor(now).toString(16).padStart(12, "0")
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 12)
  return `msg_${time}${random}`
}

// the session's events since a record, in order, with the probe's time
async function events(since: number, session: string) {
  return (await probe.records("event", since))
    .filter((r) => JSON.stringify(r.data).includes(session))
    .map((r) => ({
      type: String(r.data.type),
      at: r.at,
      data: (r.data.data?.data ?? r.data.data?.properties ?? {}) as any,
    }))
}

beforeAll(async () => {
  await oc.loadLocation()
  await until(async () => (await probe.info()).length > 0, {
    what: "the probe plugin",
  })
})

describe("spike 13: OpenCode's steer delivery", () => {
  test("steered prompts are announced at once and delivered together at the turn's next step, after the tool call that runs", async () => {
    const s = await oc.createSession({})
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [{ name: "shell", arguments: { command: "sleep 10" } }],
        },
        { session: s.id, reply: "saw them" },
      ],
      true,
    )
    const since = await probe.lastSeq()
    const turn = oc.run(s.id, "a turn with a slow tool call", 120_000)
    await until(
      async () =>
        (await events(since, s.id)).some(
          (e) => e.type === "session.execution.started",
        ),
      { timeoutMs: 30_000, what: "the turn to start" },
    )
    // the tool call runs by now: two prompts go into the turn
    await Bun.sleep(1500)
    const ids = [promptId(Date.now()), promptId(Date.now() + 1)]
    for (const [n, id] of ids.entries()) {
      const res = await probe.call("session.prompt", {
        sessionID: s.id,
        id,
        text: `STEERED-IN-${n}`,
        delivery: "steer",
      })
      expect(res.ok, res.error).toBe(true)
    }
    await turn
    const list = await events(since, s.id)
    const of = (type: string, id: string) =>
      list.find((e) => e.type === type && e.data.inboxID === id)
    const delivered = ids.map((id) => of("session.inbox.delivered", id))
    for (const [n, id] of ids.entries()) {
      const announced = of("session.inbox.enqueued", id)
      expect(announced).toBeDefined()
      expect(delivered[n]).toBeDefined()
      // not when it was accepted: when the sleep had ended, seconds later
      expect(delivered[n]!.at - announced!.at).toBeGreaterThan(3000)
    }
    // both at the same step boundary (the server ends one wait for all
    // that is on its way)
    expect(Math.abs(delivered[0]!.at - delivered[1]!.at)).toBeLessThan(2000)
    // in the same turn: one execution, and the deliveries before its end
    const order = list
      .filter(
        (e) =>
          /^session\.execution\./.test(e.type) ||
          delivered.includes(e as (typeof delivered)[number]),
      )
      .map((e) => e.type)
    expect(order).toEqual([
      "session.execution.started",
      "session.inbox.delivered",
      "session.inbox.delivered",
      "session.execution.succeeded",
    ])
    // and the model's next request carried both
    const requests = (await fake.requests()).filter(
      (r) => r.session === s.id && r.kind === "primary",
    )
    const last = JSON.stringify(requests.at(-1)?.messages)
    expect(last).toContain("STEERED-IN-0")
    expect(last).toContain("STEERED-IN-1")
  }, 180_000)
})
