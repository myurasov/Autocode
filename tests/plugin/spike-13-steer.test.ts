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
  test("a steered prompt is announced at once and delivered at the turn's next step, after the tool call that runs", async () => {
    const s = await oc.createSession({})
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [{ name: "shell", arguments: { command: "sleep 6" } }],
        },
        { session: s.id, reply: "saw it" },
      ],
      true,
    )
    const since = await probe.lastSeq()
    const turn = oc.run(s.id, "a turn with a slow tool call", 90_000)
    await until(
      async () =>
        (await events(since, s.id)).some(
          (e) => e.type === "session.execution.started",
        ),
      { timeoutMs: 30_000, what: "the turn to start" },
    )
    // the tool call runs by now
    await Bun.sleep(1500)
    const id = promptId(Date.now())
    const res = await probe.call("session.prompt", {
      sessionID: s.id,
      id,
      text: "STEERED-IN",
      delivery: "steer",
    })
    expect(res.ok, res.error).toBe(true)
    await turn
    const list = await events(since, s.id)
    const of = (type: string) =>
      list.find((e) => e.type === type && e.data.inboxID === id)
    const announced = of("session.inbox.enqueued")
    const delivered = of("session.inbox.delivered")
    expect(announced).toBeDefined()
    expect(delivered).toBeDefined()
    // not when it was accepted: when the sleep had ended, seconds later
    expect(delivered!.at - announced!.at).toBeGreaterThan(3000)
    // in the same turn: one execution, and the delivery before its end
    const order = list
      .filter((e) => /^session\.execution\./.test(e.type) || e === delivered)
      .map((e) => e.type)
    expect(order).toEqual([
      "session.execution.started",
      "session.inbox.delivered",
      "session.execution.succeeded",
    ])
    // and the model's next request carried it
    const requests = (await fake.requests()).filter(
      (r) => r.session === s.id && r.kind === "primary",
    )
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain("STEERED-IN")
  }, 150_000)
})
