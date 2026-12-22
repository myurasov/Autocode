/*
 * Spike check 12 (1.6.4): what real OpenCode does around a compaction. The
 * server's and the plugin's handling of 1.6.4 rests on these (spec, Context
 * Size: "A compaction ends when OpenCode says so"; "A turn that goes on past
 * the threshold is told again three times, then compacted by force"). The
 * owner, 2026-12-22: "how did gaming master's context grow to 600+k?"; "repeat
 * 3 times, forcefully compact after, account for a possibiluty of model going
 * over limit and recover from that case".
 */
import { beforeAll, describe, expect, test } from "bun:test"
import { nodes } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { probe } from "../helpers/probe.ts"
import { until } from "../helpers/wait.ts"

const oc = new OpenCode(nodes[0]!)
const fake = new FakeModel(nodes[0]!)
const SUMMARY = "## Objective\n- the spike's own summary\n"
const TOO_LONG = {
  status: 400,
  body: {
    error: {
      message:
        "context_length_exceeded: Your input exceeds the context window " +
        "of this model. Please adjust your input and try again.",
      type: "invalid_request_error",
      code: "context_length_exceeded",
    },
  },
}

// the session's events since a record, in order: [type, data]
async function events(since: number, session: string) {
  return (await probe.records("event", since))
    .filter((r) => JSON.stringify(r.data).includes(session))
    .map((r) => {
      const d = r.data.data?.data ?? r.data.data?.properties ?? {}
      return [String(r.data.type), d] as [string, any]
    })
}
const types = (list: [string, any][], keep: RegExp) =>
  list.map(([type]) => type).filter((type) => keep.test(type))
// an execution's start and end, a compaction's start and end (not its
// deltas), and an input's delivery
const RUN = /^session\.(execution\.\w+|compaction\.(started|ended|failed))$/
const TURN = new RegExp(`${RUN.source}|^session\\.inbox\\.delivered$`)
const settled = (session: string, since: number) =>
  until(
    async () =>
      (await events(since, session)).some(([type]) =>
        /^session\.compaction\.(ended|failed)$/.test(type),
      ),
    { timeoutMs: 60_000, what: "the compaction to end" },
  )
async function idle(id: string, after = 0, timeoutMs = 60_000) {
  return until(
    async () => {
      const s = await oc.getSession(id)
      return s?.time?.idle && s.time.idle > after && s.outcome ? s : undefined
    },
    { timeoutMs, intervalMs: 200, what: `session ${id} idle` },
  )
}

beforeAll(async () => {
  await oc.loadLocation()
  await until(async () => (await probe.info()).length > 0, {
    what: "the probe plugin",
  })
})

describe("spike 12: OpenCode around a compaction", () => {
  /*
   * The incident's order: the compaction's end is announced, then the
   * typed prompt is delivered, in ONE execution with no idle between.
   */
  test("a prompt typed while a compaction runs goes on in the compaction's own execution, after its end is announced", async () => {
    const s = await oc.createSession({})
    await fake.script([{ session: s.id, reply: "one" }], true)
    const first = await oc.run(s.id, "first")
    const since = await probe.lastSeq()
    await fake.script(
      [
        { session: s.id, kind: "compaction", delay_ms: 5000, reply: SUMMARY },
        { session: s.id, reply: "after the compaction" },
      ],
      true,
    )
    const res = await probe.call("session.compact", {
      sessionID: s.id,
      delivery: "queue",
    })
    // what the plugin is answered: the input's ID and how it is delivered
    expect(res.ok).toBe(true)
    expect(res.result).toMatchObject({ type: "compaction", delivery: "queue" })
    expect(typeof res.result.id).toBe("string")
    await until(
      async () =>
        (await events(since, s.id)).some(
          ([type]) => type === "session.compaction.started",
        ),
      { timeoutMs: 30_000, what: "the compaction to start" },
    )
    await oc.prompt(s.id, "typed during the compaction")
    const ended = await idle(s.id, first.time.idle)
    expect(ended.outcome).toBe("succeeded")
    const list = await events(since, s.id)
    expect(types(list, TURN)).toEqual([
      "session.execution.started",
      "session.inbox.delivered",
      "session.compaction.started",
      "session.compaction.ended",
      "session.inbox.delivered",
      "session.execution.succeeded",
    ])
    // the compaction's start names its input, the ID that was answered
    // (its end names none on 2.4.5: the plugin remembers the start's)
    const said = list.find(([type]) => type === "session.compaction.started")!
    expect(said[1]).toMatchObject({ reason: "manual", inputID: res.result.id })
    const end = list.find(([type]) => type === "session.compaction.ended")!
    expect(end[1]).toMatchObject({ reason: "manual" })
  })

  test("a compaction with the steer delivery runs at a running turn's next step, and the turn goes on from the checkpoint", async () => {
    const s = await oc.createSession({})
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [{ name: "probe_wait", arguments: { seconds: 4 } }],
        },
        { session: s.id, reply: "after the compaction" },
      ],
      true,
    )
    const since = await probe.lastSeq()
    await oc.prompt(s.id, "wait a little")
    await probe.waitFor("wait.start", (r) => r.data.sessionID === s.id, since)
    const res = await probe.call("session.compact", {
      sessionID: s.id,
      delivery: "steer",
    })
    expect(res.result).toMatchObject({ type: "compaction", delivery: "steer" })
    const ended = await idle(s.id)
    expect(ended.outcome).toBe("succeeded")
    // one execution: the compaction in its middle
    expect(types(await events(since, s.id), RUN)).toEqual([
      "session.execution.started",
      "session.compaction.started",
      "session.compaction.ended",
      "session.execution.succeeded",
    ])
    const asked = (await fake.requests()).filter((r) => r.session === s.id)
    expect(asked.filter((r) => r.kind !== "title").map((r) => r.kind)).toEqual([
      "primary",
      "compaction",
      "primary",
    ])
    // the step after it sees the checkpoint, not the conversation
    const last = asked.at(-1)!
    expect(JSON.stringify(last.messages)).toContain("conversation-checkpoint")
    expect(
      (last.messages as any[]).filter((m) => m.role !== "system").length,
    ).toBe(1)
  })

  /*
   * A compaction that is refused as too long: OpenCode asks again with
   * less to summarise; one that cannot be made smaller fails, and its
   * execution ends "succeeded" all the same.
   */
  test("a compaction refused as too long is asked again with less; one that cannot shrink fails, and its execution still succeeds", async () => {
    const s = await oc.createSession({})
    for (const n of [1, 2, 3]) {
      await fake.script([{ session: s.id, reply: `reply to MARK-${n}` }], true)
      await oc.run(s.id, `exchange MARK-${n} ${"filler ".repeat(200)}`)
    }
    let since = await probe.lastSeq()
    // refused for as long as it holds the first exchange
    await fake.script(
      [1, 2, 3, 4].map(() => ({
        session: s.id,
        match: "MARK-1",
        kind: "compaction" as const,
        error: TOO_LONG,
      })),
      true,
    )
    await probe.call("session.compact", { sessionID: s.id, delivery: "queue" })
    await settled(s.id, since)
    expect(
      types(await events(since, s.id), /^session\.compaction\.(ended|failed)$/),
    ).toEqual(["session.compaction.ended"])
    const asked = (await fake.requests()).filter(
      (r) => r.session === s.id && r.kind === "compaction",
    )
    expect(asked.length).toBe(2)
    expect(JSON.stringify(asked[0]!.messages)).toContain("MARK-1")
    expect(JSON.stringify(asked[1]!.messages)).not.toContain("MARK-1")
    await idle(s.id)
    // a session with nothing to drop: the compaction fails
    const one = await oc.createSession({})
    await fake.script([{ session: one.id, reply: "one" }], true)
    const first = await oc.run(one.id, "first")
    since = await probe.lastSeq()
    await fake.script(
      [{ session: one.id, kind: "compaction" as const, error: TOO_LONG }],
      true,
    )
    await probe.call("session.compact", {
      sessionID: one.id,
      delivery: "queue",
    })
    await settled(one.id, since)
    const ended = await idle(one.id, first.time.idle)
    expect(ended.outcome).toBe("succeeded")
    const list = await events(since, one.id)
    expect(types(list, RUN)).toEqual([
      "session.execution.started",
      "session.compaction.started",
      "session.compaction.failed",
      "session.execution.succeeded",
    ])
    const failed = list.find(([type]) => type === "session.compaction.failed")!
    expect(failed[1].error).toMatchObject({ type: "compaction.failed" })
    expect(String(failed[1].error.message)).toContain(
      "cannot be reduced further",
    )
  })
})
