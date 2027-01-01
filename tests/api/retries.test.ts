/*
 * The error state and retries (tier 0b3): a failed turn puts its agent in the
 * error state; Autocode sends a retry prompt every agent.retry_interval,
 * carrying the wakes and messages that waited, up to agent.retry_attempts (0:
 * no limit), then alerts the owner; failures that would fail again are not
 * retried; a turn that succeeds clears the state; the owner can retry at once.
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
  settingsRead,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
let a: string
let b: string
const HOST = "m:1"
const SEC = 1000
const MIN = 60_000
// How a prompt ends since 1.1.0-rc5 (the owner, 2026-11-22): the status
// line says how to get help, and no footer line follows it.
const HELP = '"autocode_me action=help" for more info.'
// The line that ends a prompt: the server's time, the agent's spend at
// that time of day, and the help pointer.
const footer = (time: string) =>
  `Server time 2026-10-28 ${time} PDT. Cost today: $0.00 (no daily cap). ` +
  HELP

const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  // An agent is told when its settings change (1.2.3; its own tests are in
  // settings-notice.test.ts). That is not this file's subject: its agents
  // take that notice as read, so what waits for them is what is tested.
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}

// One scheduler tick; the prompts it sent (acked), oldest first.
async function tick(): Promise<string[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out.filter((i) => i.type !== "check"))
    await ack(t, HOST, i.id, { ok: true })
  return out.filter((i) => i.type === "inject").map((i) => i.payload.text)
}
const started = () =>
  report(t, HOST, [{ type: "turn.started", session: "ses_a" }])
const ended = (outcome: string, error?: string) =>
  report(t, HOST, [
    {
      type: "turn.ended",
      session: "ses_a",
      outcome,
      ...(error ? { error } : {}),
    },
  ])
const fail = (error = "provider.internal") => ended("failed", error)
const agent = async () => (await owner("GET", "/v1/agents/team:a")).body.agent
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items.filter(
    (i: any) => i.kind === "alert" && i.agent === "team:a",
  )
const kinds = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}&agent=team:a`)).body.history

beforeEach(async () => {
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "server.timezone": "America/Los_Angeles" },
  })
  await hello(t, HOST)
  a = await registered(t, HOST, "ses_a", "team:a")
  b = await registered(t, HOST, "ses_b", "team:b")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("the error state", () => {
  test("a failed turn puts the agent in the error state, with the error and the next retry", async () => {
    // 12:00 UTC is 05:00 PDT
    await fail()
    expect(await agent()).toMatchObject({
      status: "error",
      error: {
        type: "provider.internal",
        since: "2026-10-28T12:00:00.000Z",
        at: "2026-10-28T12:00:00.000Z",
        retries: 0,
        next_retry: "2026-10-28T12:01:00.000Z",
        retryable: true,
      },
    })
    expect((await kinds("agent.error")).length).toBe(1)
    // the agent's own view, with the retry settings
    const me = (await as(a, "GET", "/v1/me")).body
    expect(me.agent.status).toBe("error")
    expect(me.agent.error.type).toBe("provider.internal")
    expect(me.settings).toMatchObject({
      "agent.retry_interval": "1m",
      "agent.retry_attempts": 0,
    })
  })

  test("retries every agent.retry_interval while it fails; a turn that succeeds clears it", async () => {
    await fail()
    t.clock.advance(30 * SEC)
    expect(await tick()).toEqual([])
    t.clock.advance(30 * SEC)
    expect(await tick()).toEqual([
      "[autocode] retry 1\n\n" +
        "Your last turn failed: provider.internal (at 2026-10-28 05:00 " +
        "PDT). Continue where you left off.\n\n" +
        footer("05:01"),
    ])
    expect((await agent()).error).toMatchObject({
      retries: 1,
      next_retry: null,
    })
    await started()
    t.clock.advance(10 * SEC)
    await fail()
    // the streak keeps its start; the next retry an interval after this one
    expect((await agent()).error).toMatchObject({
      since: "2026-10-28T12:00:00.000Z",
      at: "2026-10-28T12:01:10.000Z",
      next_retry: "2026-10-28T12:02:10.000Z",
    })
    t.clock.advance(MIN)
    const [second] = await tick()
    expect(second).toStartWith("[autocode] retry 2\n\n")
    expect(second).toContain(
      "Your last turn failed: provider.internal (at 2026-10-28 05:01 PDT; " +
        "failing since 2026-10-28 05:00 PDT). Continue where you left off.",
    )
    await started()
    await ended("succeeded")
    const ok = await agent()
    expect(ok.status).toBe("idle")
    expect(ok.error).toBeUndefined()
    const [recovered] = await kinds("agent.recovered")
    expect(recovered.data).toMatchObject({
      error: "provider.internal",
      retries: 2,
    })
    expect((await kinds("retry.sent")).length).toBe(2)
    // one agent.error per streak
    expect((await kinds("agent.error")).length).toBe(1)
  })

  test("the retry interval is a setting, per agent", async () => {
    await owner("PATCH", "/v1/settings", {
      agents: { "team:a": { "agent.retry_interval": "5m" } },
    })
    await fail()
    expect((await agent()).error.next_retry).toBe("2026-10-28T12:05:00.000Z")
    t.clock.advance(4 * MIN)
    expect(await tick()).toEqual([])
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
  })

  test("an interrupted turn leaves the error state; the next retry comes an interval after it", async () => {
    await fail()
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
    await started()
    t.clock.advance(20 * SEC)
    await ended("interrupted")
    expect(await agent()).toMatchObject({
      status: "error",
      error: { retries: 1, next_retry: "2026-10-28T12:02:20.000Z" },
    })
  })
})

/*
 * 1.4.2 (the owner, 2026-12-05: an agent "is errored out with "Error:
 * Provider request failed with HTTP 429 ...", but it is not detected"). OpenCode 2.4.5 follows a turn that failed on a rate limit with
 * a turn of its own, milliseconds later, that ends "succeeded" at once:
 * nothing started it, and the model is not asked in it. Autocode took it
 * for the recovery.
 */
describe("an empty turn after a failed one", () => {
  const step = () =>
    report(t, HOST, [
      { type: "cost", session: "ses_a", usd: 0.01, context: 1000 },
    ])
  const turns = async () =>
    (await kinds("turn.ended")).map((h: any) => h.data).reverse()

  test("a turn that nothing started and in which no step ran is not the recovery: the error state, its retry and its alert stay", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_attempts": 1 },
    })
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "user" },
    ])
    await step()
    await fail("provider.rate-limit")
    // OpenCode's own turn: started by nothing, over at once
    await started()
    await ended("succeeded")
    expect(await agent()).toMatchObject({
      status: "error",
      last_outcome: "failed",
      error: {
        type: "provider.rate-limit",
        retries: 0,
        // (spread around a minute, 1.10.0)
        next_retry: expect.stringMatching(/^2026-10-28T12:0[01]:/),
        retryable: true,
      },
    })
    expect(await kinds("agent.recovered")).toEqual([])
    // History has both ends, the second one marked
    expect(await turns()).toEqual([
      { outcome: "failed", error: "provider.rate-limit" },
      { outcome: "succeeded", empty: true },
    ])
    // the retry comes when it was planned, and fails the same way: the
    // retries ran out, with an alert that the empty turn leaves open
    t.clock.advance(2 * MIN)
    const [retry] = await tick()
    expect(retry).toStartWith("[autocode] retry 1 of 1\n\n")
    expect(retry).toContain("Your last turn failed: provider.rate-limit (at ")
    await started()
    await fail("provider.rate-limit")
    await started()
    await ended("succeeded")
    expect((await agent()).status).toBe("error")
    expect((await alerts()).length).toBe(1)
  })

  /*
   * 1.4.3: the failed turn's end, and that nothing started the turn after
   * it, were kept in the server's memory: a restart of the server between
   * the two turns, or inside the empty one, made it the recovery again.
   */
  test("the server restarts between the failed turn and OpenCode's empty one, and inside it: still no recovery", async () => {
    await t.stop()
    const dir = mkdtempSync(join(tmpdir(), "autocode-empty-"))
    const restart = async () => {
      const clock = t.clock
      await t.stop()
      t = await testServer({ dataDir: dir, clock })
      await hello(t, HOST)
    }
    try {
      t = await testServer({ dataDir: dir })
      await hello(t, HOST)
      await registered(t, HOST, "ses_a", "team:a")
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      await report(t, HOST, [
        { type: "turn.started", session: "ses_a", by: "user" },
      ])
      await step()
      await fail("provider.rate-limit")
      await restart()
      await started()
      await restart()
      await ended("succeeded")
      expect(await agent()).toMatchObject({
        status: "error",
        last_outcome: "failed",
        error: { type: "provider.rate-limit", retries: 0 },
      })
      expect(await kinds("agent.recovered")).toEqual([])
      expect((await turns()).at(-1)).toEqual({
        outcome: "succeeded",
        empty: true,
      })
    } finally {
      await t.stop()
      rmSync(dir, { recursive: true, force: true })
      // afterEach stops it again: a fresh one to stop
      t = await testServer()
    }
  })

  test("a turn that nothing started, with a step of the model in it, is the recovery", async () => {
    await fail("provider.rate-limit")
    await started()
    await step()
    await ended("succeeded")
    const ok = await agent()
    expect(ok.status).toBe("idle")
    expect(ok.error).toBeUndefined()
    expect((await kinds("agent.recovered")).length).toBe(1)
    expect((await turns()).at(-1)).toEqual({ outcome: "succeeded" })
  })

  test("a turn that somebody started is the recovery, with no step counted too: a typed prompt, a notice of OpenCode's", async () => {
    for (const by of ["user", "notice"]) {
      await fail("provider.rate-limit")
      expect((await agent()).status).toBe("error")
      await report(t, HOST, [{ type: "turn.started", session: "ses_a", by }])
      await ended("succeeded")
      expect((await agent()).status).toBe("idle")
    }
    expect((await kinds("agent.recovered")).length).toBe(2)
  })

  // The review of the fix: the ten seconds are OpenCode's own times of the
  // two events, not when the server heard of them.
  test("the events' own times decide: an empty turn that the server hears of late is empty, a late one heard at once is not", async () => {
    const at = 1_800_000_000_000
    const ends = (outcome: string, when: number, error?: string) =>
      report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_a",
          outcome,
          at: when,
          ...(error ? { error } : {}),
        },
      ])
    const starts = (when: number) =>
      report(t, HOST, [{ type: "turn.started", session: "ses_a", at: when }])
    await ends("failed", at, "provider.rate-limit")
    // the plugin's connection was down for a minute between the two
    t.clock.advance(MIN)
    await starts(at + 4)
    await ends("succeeded", at + 8)
    expect((await agent()).status).toBe("error")
    // a turn that started a minute after the failure, heard of at once
    await starts(at + MIN)
    await ends("succeeded", at + MIN + 5)
    expect((await agent()).status).toBe("idle")
  })

  // The review of the fix: nothing pins that a prompt of Autocode's makes
  // the turn somebody's, also within the ten seconds.
  test("a retry's turn within ten seconds of the failure is the retry's: with no step counted it is the recovery", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_interval": "2s" },
    })
    await fail("provider.rate-limit")
    t.clock.advance(3 * SEC)
    const [retry] = await tick()
    expect(retry).toStartWith("[autocode] retry 1\n\n")
    await started()
    await ended("succeeded")
    expect((await agent()).status).toBe("idle")
    expect((await kinds("agent.recovered")).length).toBe(1)
  })

  // The review of the fix: a session's idle time is also set by its
  // machine's hello, which is not a turn's end.
  test("a turn within ten seconds of the machine's hello, long after the failure, is a turn as ever", async () => {
    await fail("provider.rate-limit")
    t.clock.advance(5 * MIN)
    await report(t, HOST, [
      { type: "turn.started", session: "ses_a", by: "user" },
    ])
    await hello(t, HOST)
    await started()
    await ended("succeeded")
    expect((await agent()).status).toBe("idle")
  })

  test("the same turn later than ten seconds after the failure, or after a turn that succeeded, is a turn as ever", async () => {
    await fail("provider.rate-limit")
    t.clock.advance(11 * SEC)
    await started()
    await ended("succeeded")
    expect((await agent()).status).toBe("idle")
    expect((await kinds("agent.recovered")).length).toBe(1)
    // after a turn that succeeded: nothing to mark
    await started()
    await ended("succeeded")
    expect(await agent()).toMatchObject({
      status: "idle",
      last_outcome: "succeeded",
    })
    expect((await turns()).at(-1)).toEqual({ outcome: "succeeded" })
  })
})

describe("holding", () => {
  test("while in error, wakes and messages wait and come with the retry", async () => {
    await fail()
    await as(a, "PUT", "/v1/me/wakes/soon", {
      text: "Look.",
      trigger: "in 20s",
    })
    t.clock.advance(10 * SEC)
    await as(b, "POST", "/v1/messages", { to: "team:a", text: "hi" })
    t.clock.advance(20 * SEC)
    expect(await tick()).toEqual([])
    t.clock.advance(30 * SEC)
    const [prompt] = await tick()
    expect(prompt).toStartWith('[autocode] retry 1, wake "soon", 1 message\n\n')
    expect(prompt).toContain("Continue where you left off.")
    expect(prompt).toContain(
      'Wake "soon" (once, this was its only run):\nLook.',
    )
    expect(prompt).toContain("from agent team:b:\n> hi")
    expect(prompt).toEndWith(` ${HELP}`)
    expect(prompt).not.toContain("-- Autocode")
  })

  test("after a turn succeeds, what waits is delivered as usual", async () => {
    await fail()
    await as(b, "POST", "/v1/messages", { to: "team:a", text: "hi" })
    expect(await tick()).toEqual([])
    await ended("succeeded")
    const [prompt] = await tick()
    expect(prompt).toStartWith("[autocode] 1 message\n\n")
  })

  test("a paused agent gets no retries until it is resumed", async () => {
    await fail()
    await owner("POST", "/v1/agents/team:a/pause")
    t.clock.advance(5 * MIN)
    expect(await tick()).toEqual([])
    expect((await agent()).status).toBe("paused")
    await owner("POST", "/v1/agents/team:a/resume")
    const [prompt] = await tick()
    expect(prompt).toStartWith("[autocode] retry 1\n\n")
  })
})

describe("limits and alerts", () => {
  test("agent.retry_attempts: after that many retries failed, no more, and an inbox alert", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_attempts": 2 },
    })
    await fail()
    for (const n of [1, 2]) {
      t.clock.advance(MIN)
      const [prompt] = await tick()
      expect(prompt).toStartWith(`[autocode] retry ${n} of 2\n\n`)
      await started()
      await fail()
    }
    expect(await agent()).toMatchObject({
      status: "error",
      error: { retries: 2, next_retry: null, retryable: true },
    })
    t.clock.advance(10 * MIN)
    expect(await tick()).toEqual([])
    const [alert] = await alerts()
    expect(alert.title).toBe(
      "Agent team:a: its turns still fail after 2 retries (provider.internal)",
    )
    expect(alert.body).toContain("Autocode stopped retrying.")
    expect((await kinds("retry.exhausted")).length).toBe(1)
  })

  test("a failure that would fail again is not retried: the error state and an inbox alert", async () => {
    // a blocked reply is retried since Phase 2, unless agent.filter_recovery is
    // off
    await owner("PATCH", "/v1/settings", {
      server: { "agent.filter_recovery": "off" },
    })
    for (const type of [
      "provider.invalid-request",
      "provider.content-filter",
      // not provider.unknown since 1.5.4: it is retried (below)
      "provider.unsupported-operation",
    ]) {
      await fail(type)
      expect(await agent(), type).toMatchObject({
        status: "error",
        error: { type, next_retry: null, retryable: false },
      })
      await ended("succeeded")
    }
    await fail("provider.invalid-request")
    t.clock.advance(10 * MIN)
    expect(await tick()).toEqual([])
    const titles = (await alerts()).map((i: any) => i.title)
    expect(titles).toContain(
      "Agent team:a: its turn failed (provider.invalid-request); not retried",
    )
  })

  /*
   * 1.5.1 (the owner, 2026-12-13: an agent "seems to error out with 403
   * and no recovery attempts"). OpenCode types every HTTP 401 and 403
   * provider.auth: a key that is wrong, and a refusal that passes (seen: a
   * gateway's own "403 Forbidden" page the day after its outage). Through
   * 1.5.0 it was not retried: the agent stood in the error state, its
   * wakes held, until the owner's Retry.
   */
  const REFUSED =
    "Agent team:a: its provider refused the request (provider.auth)"

  test("a refused request (provider.auth) is retried as any other failure; the owner is told at once, in one alert that closes when a turn works", async () => {
    await fail("provider.auth")
    expect(await agent()).toMatchObject({
      status: "error",
      error: {
        type: "provider.auth",
        retries: 0,
        next_retry: "2026-10-28T12:01:00.000Z",
        retryable: true,
      },
    })
    const [alert] = await alerts()
    expect(alert.title).toBe(REFUSED)
    expect(alert.body).toBe(
      "HTTP 401 or 403: a key that is wrong, expired or without access to " +
        "the model, or a refusal of the provider's that passes. Autocode " +
        "retries the turn; when the model has a substitute in Model " +
        "Fallback, the agent goes on with it after agent.fallback_after " +
        "such turns in a row. If it does not pass, set the key right in " +
        "OpenCode on the agent's machine. This alert closes when a turn " +
        "of the agent works.",
    )
    t.clock.advance(MIN)
    const [prompt] = await tick()
    expect(prompt).toStartWith("[autocode] retry 1\n\n")
    expect(prompt).toContain("Your last turn failed: provider.auth")
    // refused again: the next retry, and no second alert
    await started()
    await fail("provider.auth")
    expect((await alerts()).map((i: any) => i.title)).toEqual([REFUSED])
    t.clock.advance(MIN)
    expect((await tick())[0]).toStartWith("[autocode] retry 2\n\n")
    await started()
    await ended("succeeded")
    expect(await alerts()).toEqual([])
    expect((await agent()).error).toBeUndefined()
    expect((await kinds("agent.recovered"))[0].data).toEqual({
      error: "provider.auth",
      retries: 2,
    })
  })

  test("agent.retry_attempts holds for a refused request: when its retries ran out the owner is told so", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_attempts": 1 },
    })
    await fail("provider.auth")
    t.clock.advance(MIN)
    expect((await tick())[0]).toStartWith("[autocode] retry 1 of 1\n\n")
    await started()
    await fail("provider.auth")
    t.clock.advance(10 * MIN)
    expect(await tick()).toEqual([])
    expect((await alerts()).map((i: any) => i.title).sort()).toEqual([
      REFUSED,
      "Agent team:a: its turns still fail after 1 retries (provider.auth)",
    ])
    expect(await agent()).toMatchObject({
      error: { retries: 1, next_retry: null, retryable: true },
    })
  })

  test("at the start, an agent that an earlier version left in the error state after a refused request gets its retries, also after a move to a substitute that was refused; its old alert closes; one whose retries ran out, and one whose model is being set, stay as they are", async () => {
    await t.stop()
    const dir = mkdtempSync(join(tmpdir(), "autocode-refused-"))
    const failed = (session: string) =>
      report(t, HOST, [
        {
          type: "turn.ended",
          session,
          outcome: "failed",
          error: "provider.auth",
        },
      ])
    const errorOf = async (id: string) =>
      (await owner("GET", `/v1/agents/${id}`)).body.agent.error
    try {
      t = await testServer({ dataDir: dir })
      await hello(t, HOST)
      await registered(t, HOST, "ses_a", "team:a")
      await registered(t, HOST, "ses_b", "team:b")
      await registered(t, HOST, "ses_c", "team:c")
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      await owner("PATCH", "/v1/settings", {
        agents: { "team:b": { "agent.retry_attempts": 1 } },
      })
      for (const session of ["ses_a", "ses_b", "ses_c"]) await failed(session)
      /*
       * As 1.5.0 left them: no retry planned, and the alert it opened.
       * team:a after a move to a substitute that its machine refused
       * (the review before 1.5.1: that one was left out); team:b after
       * its one retry; team:c while the plugin is asked for a model.
       */
      const db = t.server.db
      db.query("UPDATE agents SET retry_at = NULL").run()
      db.query("UPDATE agents SET fallback_step = 3 WHERE id = 'team:a'").run()
      db.query("UPDATE agents SET retries = 1 WHERE id = 'team:b'").run()
      db.query("UPDATE agents SET fallback_step = 2 WHERE id = 'team:c'").run()
      db.query(
        "UPDATE inbox SET title = 'Agent team:a: its turn failed " +
          "(provider.auth); not retried' WHERE agent_id = 'team:a'",
      ).run()
      const clock = t.clock
      await t.stop()
      t = await testServer({ dataDir: dir, clock })
      await hello(t, HOST)
      expect(await errorOf("team:a")).toMatchObject({
        type: "provider.auth",
        retries: 0,
        next_retry: "2026-10-28T12:01:00.000Z",
        retryable: true,
      })
      // what the old alert said no longer holds
      expect(await alerts()).toEqual([])
      expect(await errorOf("team:b")).toMatchObject({
        retries: 1,
        next_retry: null,
      })
      expect(await errorOf("team:c")).toMatchObject({ next_retry: null })
      t.clock.advance(MIN)
      const prompts = await tick()
      expect(prompts.length).toBe(1)
      expect(prompts[0]).toStartWith("[autocode] retry 1\n\n")
      // refused again: the alert of 1.5.1
      await started()
      await fail("provider.auth")
      expect((await alerts()).map((i: any) => i.title)).toEqual([REFUSED])
    } finally {
      await t.stop()
      rmSync(dir, { recursive: true, force: true })
      // afterEach stops it again: a fresh one to stop
      t = await testServer()
    }
  })

  // The review before 1.5.1: closed by hand, the alert came back with
  // every retry, a minute apart, for as long as the key was wrong.
  test("the alert about a refused request comes once in an error state: closed by hand, it does not come back with the next retry; after the agent worked, a new refusal opens one", async () => {
    await fail("provider.auth")
    const [alert] = await alerts()
    const closed = await owner("POST", `/v1/inbox/${alert.id}/close`)
    expect(closed.status).toBeLessThan(300)
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
    await started()
    await fail("provider.auth")
    expect(await alerts()).toEqual([])
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
    await started()
    await ended("succeeded")
    t.clock.advance(MIN)
    await started()
    await fail("provider.auth")
    expect((await alerts()).map((i: any) => i.title)).toEqual([REFUSED])
  })

  /*
   * 1.5.4 (the owner, 2026-12-18: an agent "was stuck with error / Error:
   * Claude Code process exited with code 1 [...] how we can automaticallyn
   * recover from errors like thos?"; then "lets do retries and if the
   * error persist, switch to another model (add setting for that)").
   * OpenCode gives provider.unknown to what it cannot name: mostly the
   * program that runs a model exiting or stalling. Through 1.5.3 it was
   * not retried: that agent stood in the error state for 54 hours, though
   * the same start worked at the next try.
   */
  const UNKNOWN = "provider.unknown"
  const UNNAMED =
    "Agent team:a: its turn failed for a reason OpenCode could not name " +
    "(provider.unknown)"
  const at = (ms: number) => new Date(ms).toISOString()

  test("a failure OpenCode cannot name (provider.unknown) is retried; the owner is told once, in an alert that closes when a turn works", async () => {
    await fail(UNKNOWN)
    expect(await agent()).toMatchObject({
      status: "error",
      error: {
        type: UNKNOWN,
        retries: 0,
        next_retry: "2026-10-28T12:01:00.000Z",
        retryable: true,
      },
    })
    const [alert] = await alerts()
    expect(alert.title).toBe(UNNAMED)
    expect(alert.body).toBe(
      "Often the program that runs the model exited or stalled: a login " +
        "that is missing, a network failure, a run that ended with an " +
        "error. The error's text is in the agent's session. Autocode " +
        "retries the turn, waiting twice as long each time, at most an " +
        "hour; when the model has a substitute in Model Fallback and " +
        "agent.fallback_unknown is on, the agent goes on with it after " +
        "agent.fallback_after such turns in a row. This alert closes when " +
        "a turn of the agent works.",
    )
    t.clock.advance(MIN)
    const [prompt] = await tick()
    expect(prompt).toStartWith("[autocode] retry 1\n\n")
    expect(prompt).toContain("Your last turn failed: provider.unknown")
    await started()
    await ended("succeeded")
    expect(await alerts()).toEqual([])
    expect((await agent()).error).toBeUndefined()
    expect((await kinds("agent.recovered"))[0].data).toEqual({
      error: UNKNOWN,
      retries: 1,
    })
  })

  test("its waits double: an interval, then twice the wait each time, at most an hour apart; one alert all the while", async () => {
    await fail(UNKNOWN)
    let n = 0
    for (const minutes of [1, 2, 4, 8, 16, 32, 60, 60]) {
      expect((await agent()).error, `wait ${minutes}`).toMatchObject({
        retries: n,
        next_retry: at(t.clock.now() + minutes * MIN),
      })
      // not a second before its time
      t.clock.advance(minutes * MIN - SEC)
      expect(await tick()).toEqual([])
      t.clock.advance(SEC)
      const [prompt] = await tick()
      n += 1
      expect(prompt).toStartWith(`[autocode] retry ${n}\n\n`)
      await started()
      await fail(UNKNOWN)
    }
    expect((await alerts()).map((i: any) => i.title)).toEqual([UNNAMED])
    // another failure's retries come an interval apart, as ever
    await ended("succeeded")
    await fail("provider.internal")
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
    await started()
    await fail("provider.internal")
    expect((await agent()).error).toMatchObject({
      retries: 1,
      next_retry: at(t.clock.now() + MIN),
    })
  })

  /*
   * 1.6.12 (the owner, 2026-12-25: "yes", to "Count a used-up budget as a
   * reason to fall back"): a gateway's HTTP 422, which OpenCode calls a
   * bad request. Without a substitute the agent is retried where it is,
   * ever more slowly: a budget may stay used up until the month's end.
   */
  test("a used-up budget is retried, though OpenCode calls it a bad request; its waits double; one alert, which closes when a turn works", async () => {
    const TEXT =
      "Budget has been exceeded! Current cost: 10044.24, Max budget: 10000.0"
    const refused = (message = TEXT) =>
      report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_a",
          outcome: "failed",
          error: "provider.invalid-request",
          error_message: message,
        },
      ])
    const TITLE =
      "Agent team:a: a budget of its provider is used up (provider.quota)"
    await refused()
    let n = 0
    for (const minutes of [1, 2, 4, 8, 16, 32, 60, 60]) {
      expect((await agent()).error, `wait ${minutes}`).toMatchObject({
        type: "provider.quota",
        retryable: true,
        message: TEXT,
        retries: n,
        next_retry: at(t.clock.now() + minutes * MIN),
      })
      t.clock.advance(minutes * MIN)
      const [prompt] = await tick()
      n += 1
      expect(prompt).toStartWith(`[autocode] retry ${n}\n\n`)
      expect(prompt).toContain("Your last turn failed: provider.quota")
      await started()
      await refused()
    }
    const [alert, ...more] = await alerts()
    expect(more).toEqual([])
    expect(alert.title).toBe(TITLE)
    expect(alert.body).toStartWith(`OpenCode said:\n\n    ${TEXT}\n\n`)
    expect(alert.body).toContain("waiting twice as long each time")
    // History: the agent's error as Autocode takes it, the turn's end as
    // OpenCode called it
    expect((await kinds("agent.error"))[0].data).toEqual({
      error: "provider.quota",
      message: TEXT,
    })
    expect((await kinds("turn.ended"))[0].data.error).toBe(
      "provider.invalid-request",
    )
    // closed by hand it does not come back in that error state
    await owner("POST", `/v1/inbox/${alert.id}/close`)
    t.clock.advance(60 * MIN)
    await tick()
    await started()
    await refused()
    expect(await alerts()).toEqual([])
    t.clock.advance(60 * MIN)
    await tick()
    await started()
    await ended("succeeded")
    expect((await agent()).error).toBeUndefined()
    // another failure's retries come an interval apart, as ever
    await fail("provider.internal")
    expect((await agent()).error.next_retry).toBe(at(t.clock.now() + MIN))
    await started()
    await refused()
    expect((await alerts()).map((i: any) => i.title)).toEqual([TITLE])
    // (a turn that ends within ten seconds of a failed one is an empty one)
    t.clock.advance(11 * SEC)
    await started()
    await ended("succeeded")
    expect(await alerts()).toEqual([])
  })

  test("a context that is too long comes before a budget; a failure of another type keeps its type, whatever its text says", async () => {
    const say = (error: string, message: string) =>
      report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_a",
          outcome: "failed",
          error,
          error_message: message,
        },
      ])
    // a gateway's refusal by HTTP 403 (seen 2026-12)
    const SPENT = "Workspace monthly budget of $100.00 exceeded."
    await say("provider.auth", SPENT)
    expect((await agent()).error).toMatchObject({
      type: "provider.auth",
      message: SPENT,
      next_retry: at(t.clock.now() + MIN),
    })
    expect((await alerts()).map((i: any) => i.title)).toEqual([
      "Agent team:a: its provider refused the request (provider.auth)",
    ])
    await started()
    await say(
      "provider.invalid-request",
      "prompt is too long: 205000 tokens > 200000 maximum (budget_exceeded)",
    )
    expect((await agent()).error).toMatchObject({
      type: "provider.invalid-request",
      overflow: true,
    })
  })

  test("an old plugin sends no text: a used-up budget is then a bad request, as before", async () => {
    await fail("provider.invalid-request")
    expect((await agent()).error).toMatchObject({
      type: "provider.invalid-request",
      retryable: false,
    })
  })

  /*
   * The review before 1.5.4: the wait was counted from all the retries
   * of the error state, whatever failed. After half an hour of another
   * failure's retries, one failure without a name waited a full hour at
   * once; so did one after the owner's Retry.
   */
  test("the waits count such failures in a row: after another failure's retries, and after the owner's Retry, they start with one interval", async () => {
    await fail("provider.internal")
    for (let n = 1; n <= 8; n++) {
      t.clock.advance(MIN)
      expect((await tick())[0]).toStartWith(`[autocode] retry ${n}\n\n`)
      await started()
      await fail(n < 8 ? "provider.internal" : UNKNOWN)
    }
    // the first one without a name, after eight retries: one interval
    expect((await agent()).error).toMatchObject({
      type: UNKNOWN,
      retries: 8,
      next_retry: at(t.clock.now() + MIN),
    })
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
    await started()
    await fail(UNKNOWN)
    expect((await agent()).error.next_retry).toBe(at(t.clock.now() + 2 * MIN))
    // another failure in between: an interval, and the waits start over
    t.clock.advance(2 * MIN)
    expect((await tick()).length).toBe(1)
    await started()
    await fail("provider.internal")
    expect((await agent()).error.next_retry).toBe(at(t.clock.now() + MIN))
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
    await started()
    await fail(UNKNOWN)
    expect((await agent()).error.next_retry).toBe(at(t.clock.now() + MIN))
    // twice more: 2 and 4 minutes; then the owner's Retry, which fails
    for (const minutes of [1, 2]) {
      t.clock.advance(minutes * MIN)
      expect((await tick()).length).toBe(1)
      await started()
      await fail(UNKNOWN)
    }
    expect((await agent()).error.next_retry).toBe(at(t.clock.now() + 4 * MIN))
    expect((await owner("POST", "/v1/agents/team:a/retry")).status).toBe(200)
    expect((await tick()).length).toBe(1)
    await started()
    await fail(UNKNOWN)
    expect((await agent()).error.next_retry).toBe(at(t.clock.now() + MIN))
  })

  test("an interval longer than an hour is the wait itself; agent.retry_attempts holds, and the owner is told when the retries ran out", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_interval": "2h", "agent.retry_attempts": 2 },
    })
    await fail(UNKNOWN)
    for (const n of [1, 2]) {
      expect((await agent()).error.next_retry).toBe(
        at(t.clock.now() + 120 * MIN),
      )
      t.clock.advance(120 * MIN)
      expect((await tick())[0]).toStartWith(`[autocode] retry ${n} of 2\n\n`)
      await started()
      await fail(UNKNOWN)
    }
    expect(await agent()).toMatchObject({
      error: { retries: 2, next_retry: null, retryable: true },
    })
    t.clock.advance(600 * MIN)
    expect(await tick()).toEqual([])
    expect((await alerts()).map((i: any) => i.title).sort()).toEqual([
      UNNAMED,
      "Agent team:a: its turns still fail after 2 retries (provider.unknown)",
    ])
  })

  test("the alert about a failure without a name comes once in an error state: closed by hand, it does not come back with the next retry", async () => {
    await fail(UNKNOWN)
    const [alert] = await alerts()
    const closed = await owner("POST", `/v1/inbox/${alert.id}/close`)
    expect(closed.status).toBeLessThan(300)
    t.clock.advance(MIN)
    expect((await tick()).length).toBe(1)
    await started()
    await fail(UNKNOWN)
    expect(await alerts()).toEqual([])
    // after the agent worked, a new failure is told again
    await owner("POST", "/v1/agents/team:a/retry")
    expect((await tick()).length).toBe(1)
    await started()
    await ended("succeeded")
    await fail(UNKNOWN)
    expect((await alerts()).map((i: any) => i.title)).toEqual([UNNAMED])
  })

  test("at the start, an agent that an earlier version left in the error state with provider.unknown gets its retries, and the old alert closes", async () => {
    await t.stop()
    const dir = mkdtempSync(join(tmpdir(), "autocode-unknown-"))
    try {
      t = await testServer({ dataDir: dir })
      await hello(t, HOST)
      await registered(t, HOST, "ses_a", "team:a")
      await registered(t, HOST, "ses_b", "team:b")
      for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
      await fail(UNKNOWN)
      await report(t, HOST, [
        {
          type: "turn.ended",
          session: "ses_b",
          outcome: "failed",
          error: "provider.invalid-request",
        },
      ])
      // as 1.5.3 left them: no retry planned, and the alert it opened
      const db = t.server.db
      db.query("UPDATE agents SET retry_at = NULL").run()
      db.query(
        "UPDATE inbox SET title = 'Agent team:a: its turn failed " +
          "(provider.unknown); not retried' WHERE agent_id = 'team:a'",
      ).run()
      const clock = t.clock
      await t.stop()
      t = await testServer({ dataDir: dir, clock })
      await hello(t, HOST)
      expect(await agent()).toMatchObject({
        status: "error",
        error: {
          type: UNKNOWN,
          retries: 0,
          next_retry: "2026-10-28T12:01:00.000Z",
          retryable: true,
        },
      })
      // what the old alert said no longer holds
      expect(await alerts()).toEqual([])
      // a failure that is still not retried stays as it was
      const other = (await owner("GET", "/v1/agents/team:b")).body.agent
      expect(other.error).toMatchObject({
        type: "provider.invalid-request",
        next_retry: null,
        retryable: false,
      })
      t.clock.advance(MIN)
      const prompts = await tick()
      expect(prompts.length).toBe(1)
      expect(prompts[0]).toStartWith("[autocode] retry 1\n\n")
      // it fails again: twice the wait, and the alert of 1.5.4
      await started()
      await fail(UNKNOWN)
      expect((await agent()).error.next_retry).toBe(at(t.clock.now() + 2 * MIN))
      expect((await alerts()).map((i: any) => i.title)).toEqual([UNNAMED])
    } finally {
      await t.stop()
      rmSync(dir, { recursive: true, force: true })
      // afterEach stops it again: a fresh one to stop
      t = await testServer()
    }
  })

  test("the owner's retry: one now, also when not retried or after the retries ran out; only in the error state", async () => {
    expect(
      (await owner("POST", "/v1/agents/team:a/retry")).body.error.code,
    ).toBe("not_in_error")
    await fail("provider.invalid-request")
    const res = await owner("POST", "/v1/agents/team:a/retry")
    expect(res.status).toBe(200)
    expect(res.body.agent.error.next_retry).toBe("2026-10-28T12:00:00.000Z")
    const [prompt] = await tick()
    expect(prompt).toStartWith("[autocode] retry 1\n\n")
    expect(prompt).toContain("Your last turn failed: provider.invalid-request")
    const [requested] = await kinds("retry.requested")
    expect(requested.data).toMatchObject({ by: "owner" })
  })

  test("a failed turn without an error type is retried", async () => {
    await ended("failed")
    expect((await agent()).error).toMatchObject({
      type: "failed",
      retryable: true,
    })
  })

  /*
   * The owner, 2026-11-09: an alert said "its turn failed ... not retried"
   * long after the agent was working again, and the Agents tab had no Retry.
   * An agent's error alerts close once a turn of its succeeds.
   */
  test("an agent's error alerts close when it recovers; other alerts stay", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "agent.filter_recovery": "off" },
    })
    await fail("provider.content-filter")
    await owner("PATCH", "/v1/settings", {
      server: { "agent.retry_attempts": 1 },
    })
    await ended("succeeded")
    await fail()
    t.clock.advance(MIN)
    await tick()
    await started()
    await fail()
    expect((await alerts()).map((i: any) => i.title)).toEqual([
      "Agent team:a: its turns still fail after 1 retries (provider.internal)",
    ])
    const other = (await owner("GET", "/v1/inbox")).body.items.filter(
      (i: any) => i.kind === "alert" && i.agent === "team:b",
    )
    expect(other).toEqual([])
    // the content-filter one closed at the first success
    const closed = (await owner("GET", "/v1/inbox?all=1")).body.items.filter(
      (i: any) => i.kind === "alert" && i.closed_at,
    )
    expect(closed.map((i: any) => i.title)).toEqual([
      "Agent team:a: its turn failed (provider.content-filter); not retried",
    ])
    await ended("succeeded")
    expect(await alerts()).toEqual([])
    expect((await kinds("inbox.closed")).length).toBe(2)
  })

  test("at the start, alerts of agents no longer in error close", async () => {
    // a data folder of the test's own, kept across the restart
    await t.stop()
    const dir = mkdtempSync(join(tmpdir(), "autocode-alerts-"))
    try {
      t = await testServer({ dataDir: dir })
      await hello(t, HOST)
      await registered(t, HOST, "ses_a", "team:a")
      await fail("provider.auth")
      expect((await alerts()).length).toBe(1)
      // recovered while the alert stayed open (a build before this fix)
      t.server.db
        .query(
          "UPDATE agents SET error = NULL, error_since = NULL, " +
            "error_at = NULL WHERE id = 'team:a'",
        )
        .run()
      await t.stop()
      t = await testServer({ dataDir: dir })
      expect(await alerts()).toEqual([])
    } finally {
      await t.stop()
      rmSync(dir, { recursive: true, force: true })
      // afterEach stops it again: a fresh one to stop
      t = await testServer()
    }
  })
})
