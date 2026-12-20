/*
 * A context that is too long for its model (1.6.0; the owner, 2026-12-19:
 * "implement 2,3,6", of "A context that is too long: compact, then retry.
 * That failure reaches Autocode as a bad request, which is never
 * retried."). Known by the error's text: the session is compacted at once
 * (no notice, no retry prompt first), then retried once. A retry that fails
 * the same way, or a compaction that fails: no more is tried, an alert.
 * agent.overflow_recovery: compact (the default), off. A turn that works
 * starts it over.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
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
const HOST = "m:1"
const MIN = 60_000
const BAD = "provider.invalid-request"
const LONG =
  "context_length_exceeded: Your input exceeds the context window of " +
  "this model. Please adjust your input and try again."

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}

// One tick; what it sent (acked ok unless told), oldest first.
async function tick(fail?: string): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out.filter((i) => i.type !== "check"))
    if (fail && i.type === fail)
      await report(t, HOST, [
        { type: "ack", id: i.id, ok: false, error: "it broke" },
      ])
    else await ack(t, HOST, i.id, { ok: true })
  return out
}
const types = (out: any[]) => out.map((i) => i.type)
const texts = (out: any[]) =>
  out.filter((i) => i.type === "inject").map((i) => i.payload.text as string)
const turn = async (
  outcome: string,
  error?: string,
  message?: string,
  session = "ses_a",
) => {
  await report(t, HOST, [{ type: "turn.started", session }])
  await report(t, HOST, [
    {
      type: "turn.ended",
      session,
      outcome,
      ...(error ? { error } : {}),
      ...(message ? { error_message: message } : {}),
    },
  ])
}
const tooLong = () => turn("failed", BAD, LONG)
// The compaction's own turn: OpenCode says that a compaction started it.
const compaction = async (outcome = "succeeded", message?: string) => {
  await report(t, HOST, [
    { type: "turn.started", session: "ses_a", by: "compaction" },
  ])
  await report(t, HOST, [
    {
      type: "turn.ended",
      session: "ses_a",
      outcome,
      ...(outcome === "failed" ? { error: BAD } : {}),
      ...(message ? { error_message: message } : {}),
    },
  ])
}
const agent = async (id = "team:a") =>
  (await owner("GET", `/v1/agents/${encodeURIComponent(id)}`)).body.agent
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert" && i.agent === "team:a",
  )
const kinds = async (kind: string) =>
  (
    await owner("GET", `/v1/history?kind=${kind}&agent=team:a`)
  ).body.history.map((h: any) => h.data)

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "server.timezone": "America/Los_Angeles" },
  })
  await hello(t, HOST)
  await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("a context that is too long", () => {
  test("the session is compacted at once: no alert, no retry prompt first, no compaction notice", async () => {
    await tooLong()
    expect(await agent()).toMatchObject({
      status: "error",
      error: {
        type: BAD,
        message: LONG,
        overflow: true,
        recovery: "compact",
        retryable: true,
        // now, not an interval later
        next_retry: "2026-10-28T12:00:00.000Z",
      },
    })
    expect(await alerts()).toEqual([])
    expect(await kinds("recovery.compact")).toEqual([
      { error: BAD, step: 2, overflow: true },
    ])
    const out = await tick()
    expect(types(out)).toEqual(["compact"])
    expect(out[0].payload).toEqual({ session: "ses_a" })
    expect(await kinds("recovery.compacted")).toEqual([
      { error: BAD, overflow: true },
    ])
    // while it runs: its retry follows
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: "retry",
      next_retry: null,
    })
    // nothing else goes meanwhile
    t.clock.advance(MIN)
    expect(types(await tick())).toEqual([])
    expect(await alerts()).toEqual([])
  })

  /*
   * The review before 1.6.0: a compaction that the plugin took and that
   * started no turn left the agent in "too long: compacting" for good:
   * no alert, no retry. (This test advanced five minutes and expected
   * nothing, which pinned that dead end.) After two minutes without a
   * turn the compaction has failed, and the owner is told.
   */
  test("the review: a compaction that starts no turn has failed: the owner is told, and the agent is not left compacting", async () => {
    await tooLong()
    expect(types(await tick())).toEqual(["compact"])
    t.clock.advance(3 * MIN)
    expect(types(await tick())).toEqual([])
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: null,
      retryable: false,
      next_retry: null,
    })
    expect((await alerts()).map((i: any) => i.title)).toEqual([
      `Agent team:a: its context is too long (${BAD}) and its compaction ` +
        "failed; not retried",
    ])
    expect((await alerts())[0].body).toContain(
      "The compaction said: it started no turn.",
    )
    expect(await kinds("recovery.failed")).toEqual([
      { error: BAD, why: "it started no turn", overflow: true },
    ])
    // the owner's Retry starts the steps over
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
  })

  test("then one retry as the compaction's turn ends; its prompt says what happened; a turn that works ends the error state", async () => {
    await tooLong()
    await tick()
    await compaction()
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: "retry",
      next_retry: "2026-10-28T12:00:00.000Z",
    })
    const [text] = texts(await tick())
    expect(text).toStartWith(
      "[autocode] retry 1 (context too long, compacted)\n\n",
    )
    for (const part of [
      "Your last turn failed because this session's context was too long " +
        "for its model (at 2026-10-28 05:00 PDT).",
      "Autocode compacted this session: your work so far is in its " +
        "summary and your files.",
      "Continue where you left off.",
      "If one input was very large (a file, a command's output), read it " +
        "in parts.",
      "If it fails the same way again, Autocode stops retrying and tells " +
        "the owner.",
    ])
      expect(text, part).toContain(part)
    // nothing of the provider's text is in the prompt
    expect(text).not.toContain("context_length_exceeded")
    expect(text).not.toContain("Please adjust your input")
    t.clock.advance(11_000)
    await turn("succeeded")
    const well = await agent()
    expect(well.status).toBe("idle")
    expect(well.error).toBeUndefined()
    expect(await alerts()).toEqual([])
    expect((await kinds("agent.recovered")).length).toBe(1)
    // the next such failure starts from the compaction again
    t.clock.advance(MIN)
    await tooLong()
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: "compact",
    })
    expect(types(await tick())).toEqual(["compact"])
  })

  test("the retry after the compaction fails the same way: nothing more is tried, the owner is told", async () => {
    await tooLong()
    await tick()
    await compaction()
    expect(texts(await tick()).length).toBe(1)
    await turn("failed", BAD, "prompt is too long: 1000001 tokens > 1000000")
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: null,
      next_retry: null,
      retryable: false,
    })
    t.clock.advance(10 * MIN)
    expect(types(await tick())).toEqual([])
    const told = await alerts()
    expect(told.map((i: any) => i.title)).toEqual([
      `Agent team:a: its context is still too long after a compaction ` +
        `(${BAD}); not retried`,
    ])
    expect(told[0].body).toBe(
      "OpenCode said:\n\n    prompt is too long: 1000001 tokens > 1000000" +
        "\n\n" +
        "A compaction did not help: one input may be larger than the " +
        "model's window by itself (a file, a command's output). Look at " +
        "its session. Give the agent a model with a larger window (click " +
        "its model on the Agents tab, or `autocode model team:a MODEL`) or " +
        "a new session, then retry from the Agents page or with " +
        "`autocode retry team:a`.",
    )
    expect(await kinds("recovery.stopped")).toEqual([
      { error: BAD, overflow: true },
    ])
  })

  test("a compaction that the plugin could not do: no retry, the alert at once", async () => {
    await tooLong()
    await tick("compact")
    // the plugin's answer is read at the next tick
    expect(types(await tick())).toEqual([])
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: null,
      next_retry: null,
    })
    const told = await alerts()
    expect(told.map((i: any) => i.title)).toEqual([
      `Agent team:a: its context is too long (${BAD}) and its compaction ` +
        "failed; not retried",
    ])
    expect(told[0].body).toBe(
      `OpenCode said:\n\n    ${LONG}\n\n` +
        "The compaction said: it broke. Give the agent a model with a " +
        "larger window (click its model on the Agents tab, or `autocode " +
        "model team:a MODEL`) or a new session, then retry from the " +
        "Agents page or with `autocode retry team:a`.",
    )
    expect(await kinds("recovery.failed")).toEqual([
      { error: BAD, why: "it broke", overflow: true },
    ])
  })

  test("a compaction whose own turn fails (the summary's request is refused too): no retry, the alert", async () => {
    await tooLong()
    await tick()
    await compaction("failed", LONG)
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: null,
      next_retry: null,
    })
    t.clock.advance(10 * MIN)
    expect(types(await tick())).toEqual([])
    const told = await alerts()
    expect(told.map((i: any) => i.title)).toEqual([
      `Agent team:a: its context is too long (${BAD}) and its compaction ` +
        "failed; not retried",
    ])
    expect(told[0].body).toContain(
      "The compaction said: its own turn failed (provider.invalid-request).",
    )
  })

  test("the owner's Retry starts the steps over: a plain retry now, and a compaction if that fails the same way", async () => {
    await tooLong()
    await tick()
    await compaction()
    await tick()
    await tooLong()
    expect((await agent()).error.recovery).toBeNull()
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
    const [text] = texts(await tick())
    expect(text).toStartWith("[autocode] retry 1\n\n")
    await tooLong()
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: "compact",
    })
    expect(types(await tick())).toEqual(["compact"])
  })

  test("a failure of another kind after the compaction is handled as that kind; one of this kind after it stops", async () => {
    await tooLong()
    await tick()
    await compaction()
    await tick()
    await turn("failed", "provider.internal", "upstream connect error")
    const other = (await agent()).error
    expect(other).toMatchObject({
      type: "provider.internal",
      recovery: null,
      retryable: true,
      next_retry: "2026-10-28T12:01:00.000Z",
    })
    expect("overflow" in other).toBe(false)
    t.clock.advance(MIN)
    expect(texts(await tick())[0]).toStartWith("[autocode] retry 2\n\n")
    // too long again, in the same error state: a compaction was done
    await tooLong()
    expect((await agent()).error).toMatchObject({
      overflow: true,
      recovery: null,
      next_retry: null,
    })
    expect((await alerts()).length).toBe(1)
  })

  test("agent.overflow_recovery off: as before, not retried and an alert at once; set per agent", async () => {
    const set = await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.overflow_recovery": "off" } },
    })
    expect(set.status).toBe(200)
    await tooLong()
    const state = (await agent()).error
    expect(state).toMatchObject({
      type: BAD,
      recovery: null,
      next_retry: null,
      retryable: false,
    })
    expect(types(await tick())).toEqual([])
    expect((await alerts()).map((i: any) => i.title)).toEqual([
      `Agent team:a: its turn failed (${BAD}); not retried`,
    ])
    expect(await kinds("recovery.compact")).toEqual([])
    // only compact and off are values
    const bad = await owner("PATCH", "/v1/settings", {
      server: { "agent.overflow_recovery": "retry" },
    })
    expect(bad.status).toBe(400)
  })

  test("agent.retry_attempts holds: when the retries ran out before it, nothing is tried", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_attempts": 1 },
    })
    await turn("failed", "provider.internal")
    t.clock.advance(MIN)
    expect(texts(await tick()).length).toBe(1)
    await tooLong()
    expect((await agent()).error).toMatchObject({
      recovery: null,
      next_retry: null,
    })
    expect(types(await tick())).toEqual([])
    expect(await kinds("recovery.compact")).toEqual([])
  })

  test("without the error's text (a plugin before 1.6.0), and with another text, a bad request is not retried, as before", async () => {
    for (const message of [undefined, "No endpoints found for big/one."]) {
      await turn("failed", BAD, message)
      const state = (await agent()).error
      expect(state).toMatchObject({ recovery: null, retryable: false })
      expect("overflow" in state).toBe(false)
      expect(types(await tick())).toEqual([])
      t.clock.advance(11_000)
      await turn("succeeded")
    }
    expect(await kinds("recovery.compact")).toEqual([])
  })

  test("known by the text whatever the type; it does not count for the model fallback", async () => {
    // a row for the agent's model: three failed turns in a row would move it
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a" },
      {
        type: "cost",
        session: "ses_a",
        usd: 0.01,
        context: 1000,
        limit: 200_000,
        model: "gw/opus",
        effort: "high",
        step: "st_1",
      },
      { type: "turn.ended", session: "ses_a", outcome: "succeeded" },
    ])
    const row = await owner("POST", "/v1/fallbacks", {
      model: "gw/opus",
      substitute: "direct/opus",
    })
    expect(row.status).toBe(200)
    await owner("PATCH", "/v1/settings", {
      server: { "agent.fallback_after": 1 },
    })
    t.clock.advance(MIN)
    await turn("failed", "provider.unknown", "ContextWindowExceededError")
    expect((await agent()).error).toMatchObject({
      type: "provider.unknown",
      overflow: true,
      recovery: "compact",
    })
    expect(types(await tick())).toEqual(["compact"])
    // no alert of a failure without a name, and no move
    expect(await alerts()).toEqual([])
    expect((await agent()).model).toBe("gw/opus")
    const table = (await owner("GET", "/v1/fallbacks")).body.fallbacks
    expect(table[0].down).toBeNull()
  })
})
