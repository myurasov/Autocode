/*
 * A failed run's session is kept for a day, then deleted (1.6.7; the
 * owner, 2026-12-23: "yes" to one day, in place of "until the owner
 * deletes it"). The time is agent.run_keep_failed, read for the run's ID
 * when it fails (0: at once; forever: never), for a job that deletes its
 * sessions. A session that somebody goes on in is theirs and stays; the
 * plugin looks once more before it deletes one. The plugin is played over
 * its channel.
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
const HOUR = 60 * MIN
const RUN = "mail:2026-10-28T12:00"
const START = Date.parse("2026-10-28T12:00:00Z")

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const JOB = {
  host: HOST,
  model: "fake/main",
  prompt: "Summarize today's mail in five lines.",
  trigger: "fire-only",
  to: "owner",
  timeout: "5m",
}

// The instructions sent on a tick, acked as the plugin does.
let spawned = 0
let removeAnswer: unknown = { removed: "ses_run1" }
async function sent(): Promise<any[]> {
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) {
    if (i.type === "spawn") {
      spawned += 1
      await ack(t, HOST, i.id, { session: `ses_run${spawned}` })
    } else if (i.type === "remove") await ack(t, HOST, i.id, removeAnswer)
    else await ack(t, HOST, i.id, { ok: true })
  }
  return out
}
const removed = (out: any[]) =>
  out.filter((i) => i.type === "remove").map((i) => i.payload)
const run_ = async () => (await owner("GET", "/v1/runs?job=mail")).body.runs[0]
const history = async (kind: string) =>
  (await owner("GET", `/v1/history?kind=${kind}`)).body.history.map(
    (e: any) => e.data,
  )
const alert = async () =>
  (await owner("GET", "/v1/inbox")).body.items.find(
    (i: any) => i.kind === "alert" && i.title.startsWith(`Run ${RUN} failed`),
  )
const keep = (value: string, rules?: unknown[]) =>
  owner("PATCH", "/v1/settings", {
    ...(rules ? { rules } : { server: { "agent.run_keep_failed": value } }),
  })
const turn = (type: "started" | "ended", extra = {}, session = "ses_run1") =>
  report(t, HOST, [
    {
      type: `turn.${type}`,
      session,
      ...(type === "ended" ? { outcome: "interrupted" } : {}),
      ...extra,
    },
  ])

// A run of the job that failed at its time limit, 5 minutes after its
// start; its turn was interrupted before (`idle`) or by the limit.
async function failed(job: Record<string, unknown> = {}, idle = true) {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, ...job })
  await owner("POST", "/v1/jobs/mail/run")
  await sent()
  await sent()
  await turn("started")
  if (idle) await turn("ended")
  t.clock.advance(5 * MIN)
  const out = await sent()
  expect(await run_()).toMatchObject({
    state: "failed",
    reason: "time limit (5m)",
  })
  return out
}
const FAILED_AT = START + 5 * MIN
const iso = (at: number) => new Date(at).toISOString()

beforeEach(async () => {
  spawned = 0
  removeAnswer = { removed: "ses_run1" }
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: {
      "server.timezone": "America/Los_Angeles",
      "agent.min_interval": "1s",
    },
  })
  await hello(t, HOST)
})
afterEach(() => t.stop())

describe("a failed run's session", () => {
  test("is kept for a day, and the alert and the run say until when; then it is deleted, and History says so", async () => {
    expect(removed(await failed())).toEqual([])
    expect(await run_()).toMatchObject({
      session_kept: true,
      session_until: iso(FAILED_AT + 24 * HOUR),
    })
    expect((await alert()).body).toBe(
      "Its session ses_run1 is kept until 2026-10-29 05:05 PDT for you to " +
        "look at, then Autocode deletes it (agent.run_keep_failed). Type " +
        "into the session to keep it, or delete it now on the Jobs page or " +
        `with autocode job delete-session ${RUN}.`,
    )
    t.clock.advance(24 * HOUR - 1000)
    expect(removed(await sent())).toEqual([])
    t.clock.advance(1000)
    // with the time of the last thing known of it, for the plugin's look
    expect(removed(await sent())).toEqual([
      { session: "ses_run1", unused_since: START },
    ])
    await sent()
    expect(await run_()).toMatchObject({
      state: "failed",
      session_kept: false,
      session_until: null,
    })
    expect(await history("run.session_deleted")).toEqual([
      { id: RUN, by: "agent.run_keep_failed" },
    ])
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
  })

  test("0: deleted at once; a turn that the time limit stops ends first", async () => {
    await keep("0")
    const out = await failed({}, false)
    expect(out.filter((i) => i.type === "interrupt").length).toBe(1)
    expect(removed(out)).toEqual([])
    expect((await alert()).body).toBe(
      "Its session is deleted (agent.run_keep_failed is 0).",
    )
    await turn("ended")
    expect(removed(await sent())).toEqual([{ session: "ses_run1" }])
    expect(await run_()).toMatchObject({
      session_kept: false,
      session_until: null,
    })
  })

  test("forever: it stays until the owner deletes it, as through 1.6.6", async () => {
    expect((await keep("forever")).status).toBe(200)
    await failed()
    expect(await run_()).toMatchObject({
      session_kept: true,
      session_until: null,
    })
    expect((await alert()).body).toBe(
      "Its session ses_run1 is kept for you to look at; delete it on the " +
        `Jobs page or with autocode job delete-session ${RUN}.`,
    )
    t.clock.advance(20 * 24 * HOUR)
    expect(removed(await sent())).toEqual([])
    expect((await owner("DELETE", `/v1/runs/${RUN}/session`)).status).toBe(200)
    expect(removed(await sent())).toEqual([{ session: "ses_run1" }])
  })

  test("a rule for JOB:* sets the time for one job's runs; what is no time is refused", async () => {
    await keep("", [
      { match: "mail:*", settings: { "agent.run_keep_failed": "2h" } },
    ])
    await failed()
    expect((await run_()).session_until).toBe(iso(FAILED_AT + 2 * HOUR))
    t.clock.advance(2 * HOUR)
    expect(removed(await sent()).length).toBe(1)
    const bad = await keep("never")
    expect(bad.status).toBe(400)
    expect(bad.body.error.message).toContain("or forever")
  })

  test("a job that keeps its sessions keeps those of its failed runs too", async () => {
    await failed({ delete_session: false })
    expect(await run_()).toMatchObject({
      session_kept: true,
      session_until: null,
    })
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
  })

  test("the owner's Delete Session comes before the day is over, and once", async () => {
    await failed()
    await owner("DELETE", `/v1/runs/${RUN}/session`)
    expect(removed(await sent())).toEqual([{ session: "ses_run1" }])
    expect((await run_()).session_until).toBeNull()
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
  })
})

describe("a session that somebody goes on in stays", () => {
  test("somebody typed into it", async () => {
    await failed()
    await turn("started", { by: "user", prompt: "p1" })
    expect((await run_()).session_until).toBeNull()
    await turn("ended", { outcome: "succeeded" })
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
    expect((await run_()).session_kept).toBe(true)
  })

  test("somebody asked for its compaction", async () => {
    await failed()
    await turn("started", { by: "compaction" })
    expect((await run_()).session_until).toBeNull()
  })

  test("a turn that begins by itself is stopped, and does not keep it", async () => {
    await failed()
    t.clock.advance(HOUR)
    await turn("started", { by: "notice" })
    await turn("ended")
    expect((await run_()).session_until).toBe(iso(FAILED_AT + 24 * HOUR))
    t.clock.advance(23 * HOUR)
    expect(removed(await sent())).toEqual([
      { session: "ses_run1", unused_since: FAILED_AT + HOUR },
    ])
  })

  test("it was registered as an agent", async () => {
    await failed()
    await owner("POST", "/v1/agents", { id: "team:heir", session: "ses_run1" })
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
    expect((await run_()).session_until).toBeNull()
    // also once that agent is gone
    await owner("DELETE", "/v1/agents/team:heir")
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
  })

  test("the plugin finds that it was used since: it stays, and nothing asks again", async () => {
    await failed()
    removeAnswer = { removed: null, used: true }
    t.clock.advance(24 * HOUR)
    expect(removed(await sent()).length).toBe(1)
    expect(await run_()).toMatchObject({
      session_kept: true,
      session_until: null,
    })
    expect(await history("run.session_deleted")).toEqual([])
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
  })
})

describe("the deletion", () => {
  test("waits while the host is offline, and goes when it is back", async () => {
    await failed()
    t.server.db.query("UPDATE hosts SET online = 0").run()
    t.clock.advance(30 * HOUR)
    t.server.tick()
    const asked = () =>
      (
        t.server.db
          .query("SELECT count(*) AS n FROM instructions WHERE type = 'remove'")
          .get() as any
      ).n
    expect(asked()).toBe(0)
    await hello(t, HOST)
    expect(removed(await sent()).length).toBe(1)
    expect((await run_()).session_kept).toBe(false)
  })

  test("one that failed is tried again an hour later; a session that is gone already is done with", async () => {
    await failed()
    t.clock.advance(24 * HOUR)
    t.server.tick()
    const answer = async (error: string) => {
      const [i] = (await instructions(t, HOST)).filter(
        (x: any) => x.type === "remove",
      )
      await report(t, HOST, [{ type: "ack", id: i.id, ok: false, error }])
    }
    await answer("OpenCode did not answer")
    expect(removed(await sent())).toEqual([])
    expect((await run_()).session_kept).toBe(true)
    t.clock.advance(HOUR)
    t.server.tick()
    await answer("Session not found: ses_run1")
    expect(await run_()).toMatchObject({
      session_kept: false,
      session_until: null,
    })
    t.clock.advance(HOUR)
    expect(removed(await sent())).toEqual([])
  })

  test("the session was deleted in OpenCode meanwhile: nothing is asked", async () => {
    await failed()
    await report(t, HOST, [{ type: "session.deleted", session: "ses_run1" }])
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
    expect((await run_()).session_until).toBeNull()
  })
})

test("no agent is told when agent.run_keep_failed changes: it is read for runs only", async () => {
  await registered(t, HOST, "ses_lead", "team:lead")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
  await call(t.url, t.admin, "PATCH", "/v1/settings", {
    server: { "agent.run_keep_failed": "3h" },
  })
  expect((await sent()).filter((i) => i.type === "inject")).toEqual([])
})
