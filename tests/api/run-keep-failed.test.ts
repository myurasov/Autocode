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
  sessionToken,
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
// `under`: what happens to the job while the run works.
async function failed(
  job: Record<string, unknown> = {},
  idle = true,
  under?: () => Promise<unknown>,
) {
  await owner("PUT", "/v1/jobs/mail", { ...JOB, ...job })
  await owner("POST", "/v1/jobs/mail/run")
  await sent()
  await sent()
  await turn("started")
  await under?.()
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

// The plugin that looks at a session before it deletes it (1.6.7).
const PLUGIN = { plugin: { version: "1.6.7-build164" } }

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
  await hello(t, HOST, PLUGIN)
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
    // with the time of the last thing known of it, for the plugin's look:
    // the run's end (its turn had ended before)
    expect(removed(await sent())).toEqual([
      { session: "ses_run1", unused_since: FAILED_AT, ended: FAILED_AT },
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

/*
 * The run goes by what its job said when it started, as for its limits.
 * Through 1.6.6 the session of such a run stayed for ever, also after a
 * success; the agents delete their jobs and set them anew all the time.
 */
describe("a job that is deleted while its run works", () => {
  const gone = () => owner("DELETE", "/v1/jobs/mail")

  test("its failed run's session is kept for a day, then deleted", async () => {
    await failed({}, true, gone)
    expect((await run_()).session_until).toBe(iso(FAILED_AT + 24 * HOUR))
    t.clock.advance(24 * HOUR)
    expect(removed(await sent()).length).toBe(1)
    expect((await run_()).session_kept).toBe(false)
  })

  test("a job that kept its sessions: it stays", async () => {
    await failed({ delete_session: false }, true, gone)
    expect(await run_()).toMatchObject({
      session_kept: true,
      session_until: null,
    })
    t.clock.advance(48 * HOUR)
    expect(removed(await sent())).toEqual([])
  })

  test("a run that succeeds: its session is removed, or stays, as the job said", async () => {
    for (const [i, keeps] of [false, true].entries()) {
      const session = `ses_run${i + 1}`
      await owner("PUT", "/v1/jobs/mail", { ...JOB, delete_session: !keeps })
      await owner("POST", "/v1/jobs/mail/run")
      await sent()
      await sent()
      await turn("started", {}, session)
      await gone()
      const token = await sessionToken(t, HOST, session)
      await call(t.url, token, "POST", "/v1/me/finish", { result: "Five." })
      await turn("ended", { outcome: "succeeded" }, session)
      expect((await run_()).state).toBe("succeeded")
      expect(removed(await sent())).toEqual(keeps ? [] : [{ session }])
      t.clock.advance(MIN)
    }
  })

  // the job's word as it is now counts while there is one
  test("a job that is changed meanwhile: its present word holds", async () => {
    await failed({}, true, () =>
      owner("PATCH", "/v1/jobs/mail", { delete_session: false }),
    )
    expect((await run_()).session_until).toBeNull()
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
    expect(removed(await sent()).length).toBe(1)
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

/*
 * The review of 1.6.7: what the server knows of a session is not all that
 * happened there. The plugin's look decides, and `unused_since` must not
 * say more than the server heard.
 */
describe("what the plugin is told for its look", () => {
  test("the host was away while the run failed, and came back idle: not the time at which it was found idle", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await sent()
    await sent()
    await turn("started", { at: START })
    // the machine loses the server in the middle of the run
    t.server.db.query("UPDATE hosts SET online = 0").run()
    t.clock.advance(5 * MIN)
    t.server.tick()
    expect((await run_()).state).toBe("failed")
    // (somebody types there half an hour later; those reports are lost)
    t.clock.advance(26 * HOUR)
    await hello(t, HOST, { ...PLUGIN, active: [], sessions: ["ses_run1"] })
    expect(removed(await sent())).toEqual([
      { session: "ses_run1", unused_since: FAILED_AT, ended: FAILED_AT },
    ])
  })

  test("the last event of a turn there, by OpenCode's clock, when it is later than the run's end", async () => {
    await failed()
    t.clock.advance(HOUR)
    // a turn that began by itself, and was stopped
    await turn("started", { by: "notice", at: FAILED_AT + HOUR })
    await turn("ended", { at: FAILED_AT + HOUR + 3000 })
    // the server hears later that the session is idle
    t.clock.advance(2 * HOUR)
    t.clock.advance(21 * HOUR)
    expect(removed(await sent())).toEqual([
      {
        session: "ses_run1",
        unused_since: FAILED_AT + HOUR + 3000,
        ended: FAILED_AT,
      },
    ])
  })
})

/*
 * The host is away between the run's spawn and its prompt, and the run fails
 * at its time limit. Through 1.6.6 the prompt was typed when the host came
 * back, counted as somebody's, and the session did the whole work.
 */
describe("a run's own prompt that comes after its end", () => {
  // the prompt waits for the host when the run fails
  async function late(fetched: boolean) {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await sent()
    t.server.tick()
    const got = fetched ? await instructions(t, HOST) : []
    t.server.db.query("UPDATE hosts SET online = 0").run()
    t.clock.advance(5 * MIN)
    t.server.tick()
    expect((await run_()).state).toBe("failed")
    await hello(t, HOST, { ...PLUGIN, active: [] })
    return got.find((i) => i.type === "inject")
  }

  test("is taken back: it is not typed any more", async () => {
    await late(false)
    expect((await sent()).map((i) => i.type)).not.toContain("inject")
  })

  // (the second look) a compaction that Autocode had asked for ran after
  // the run's end, and counted as somebody's
  test("so is a compaction of Autocode's that waits; what is for another session is not", async () => {
    await owner("PUT", "/v1/jobs/mail", JOB)
    await owner("POST", "/v1/jobs/mail/run")
    await sent()
    await sent()
    await turn("started")
    t.server.db.query("UPDATE hosts SET online = 0").run()
    for (const session of ["ses_run1", "ses_other"])
      t.server.enqueue(HOST, "compact", { session })
    t.clock.advance(5 * MIN)
    t.server.tick()
    expect((await run_()).state).toBe("failed")
    await hello(t, HOST, { ...PLUGIN, active: [] })
    expect(
      (await sent())
        .filter((i) => i.type === "compact")
        .map((i) => i.payload.session),
    ).toEqual(["ses_other"])
  })

  test("typed all the same, as the plugin had it already: its turn is stopped, and the session goes when its day is over", async () => {
    const { payload } = await late(true)
    await turn("started", { by: "user", prompt: payload.prompt_id })
    expect((await sent()).map((i) => i.type)).toContain("interrupt")
    expect((await run_()).session_until).toBe(iso(FAILED_AT + 24 * HOUR))
    await turn("ended")
    t.clock.advance(24 * HOUR)
    expect(removed(await sent()).length).toBe(1)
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
    await hello(t, HOST, PLUGIN)
    expect(removed(await sent()).length).toBe(1)
    expect((await run_()).session_kept).toBe(false)
  })

  test("waits while the run's last turn still runs", async () => {
    await keep("1m")
    const out = await failed({}, false)
    expect(out.filter((i) => i.type === "interrupt").length).toBe(1)
    t.clock.advance(2 * MIN)
    expect(removed(await sent())).toEqual([])
    await turn("ended")
    expect(removed(await sent()).length).toBe(1)
  })

  // one from before 1.6.7 would delete the session without its look
  test("waits for a plugin that is older than 1.6.7, until it is updated", async () => {
    await hello(t, HOST, { plugin: { version: "1.6.6-build163" } })
    await failed()
    t.clock.advance(30 * HOUR)
    expect(removed(await sent())).toEqual([])
    expect((await run_()).session_kept).toBe(true)
    await hello(t, HOST, PLUGIN)
    expect(removed(await sent()).length).toBe(1)
    expect((await run_()).session_kept).toBe(false)
  })

  test("a session that is kept longer than server.history_days: the run's record stays until it is deleted", async () => {
    await owner("PATCH", "/v1/settings", {
      server: { "server.history_days": 1, "agent.run_keep_failed": "3d" },
    })
    await failed()
    t.clock.advance(2 * 24 * HOUR)
    t.server.maintenance()
    expect(await run_()).toMatchObject({
      id: RUN,
      session_until: iso(FAILED_AT + 72 * HOUR),
    })
    t.clock.advance(24 * HOUR)
    // (the pass took the silent host for offline)
    await hello(t, HOST, PLUGIN)
    expect(removed(await sent()).length).toBe(1)
    t.server.maintenance()
    expect(await run_()).toBeUndefined()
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
