/*
 * The server's SQLite store: a new database gets every migration in WAL mode,
 * an existing one is upgraded in place, a failing migration changes nothing,
 * and foreign keys are enforced.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PAIRS_SQL } from "@autocode/server/graph"
import { MIGRATIONS, openStore, schemaVersion } from "@autocode/server/store"
import { JOB_SETTINGS, RENAMED_VALUES } from "@autocode/shared"

const dirs: string[] = []
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "autocode-store-"))
  dirs.push(dir)
  return join(dir, "autocode.db")
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

describe("store", () => {
  test("a new database gets every migration, WAL and the tier 0a tables", () => {
    const db = openStore(tempDb())
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect((db.query("PRAGMA journal_mode").get() as any).journal_mode).toBe(
      "wal",
    )
    const tables = (
      db
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as any[]
    ).map((r) => r.name)
    for (const t of [
      "server",
      "tokens",
      "hosts",
      "sessions",
      "agents",
      "settings",
      "history",
      "instructions",
    ])
      expect(tables).toContain(t)
    db.close()
  })

  test("opening an existing database keeps its data and runs nothing again", () => {
    const path = tempDb()
    const db = openStore(path)
    db.run("INSERT INTO server (key, value) VALUES ('id', 'kept')")
    db.close()
    const again = openStore(path)
    expect(schemaVersion(again)).toBe(MIGRATIONS.length)
    expect(
      (again.query("SELECT value FROM server WHERE key = 'id'").get() as any)
        .value,
    ).toBe("kept")
    again.close()
  })

  test("a later migration runs on the previous migration's data", () => {
    const path = tempDb()
    const first = ["CREATE TABLE t (a TEXT NOT NULL)"]
    const db = openStore(path, first)
    db.run("INSERT INTO t (a) VALUES ('row')")
    db.close()
    const next = [
      ...first,
      "ALTER TABLE t ADD COLUMN b TEXT NOT NULL DEFAULT 'x'",
    ]
    const upgraded = openStore(path, next)
    expect(schemaVersion(upgraded)).toBe(2)
    expect(upgraded.query("SELECT a, b FROM t").all()).toEqual([
      { a: "row", b: "x" },
    ])
    upgraded.close()
  })

  test("the real migrations upgrade a database left at each earlier version", () => {
    for (let at = 1; at < MIGRATIONS.length; at++) {
      const path = tempDb()
      openStore(path, MIGRATIONS.slice(0, at)).close()
      const db = openStore(path)
      expect(schemaVersion(db)).toBe(MIGRATIONS.length)
      db.close()
    }
  })

  // 1.3.0 (the owner, 2026-11-29: "separate settings into groups ... and
  // prefix each one with server., agent., etc.")
  test("migration 34 renames the settings a database holds, and adds what an agent was last told", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 33))
    const put = (scope: string, key: string, value: unknown) =>
      old.run("INSERT INTO settings (scope, key, value) VALUES (?, ?, ?)", [
        scope,
        key,
        JSON.stringify(value),
      ])
    put("server", "history_days", 60)
    put("server", "timezone", "Europe/Berlin")
    put("server", "daily_usd", 300)
    put("server", "check_timeout", "2m")
    put("server", "check_timeout_max", "20m")
    put("server", "host_expire_after", "2d")
    put("server", "expire_after", "30d")
    // a text that names a setting stays as it is
    put("server", "auto_answer_text", 'say "daily_usd": 5 and expire_after')
    put("rules", "", [
      {
        match: "team:*",
        settings: { job_mode: "allow", question_mode: "agent:team:lead" },
      },
      { match: "kaggle:*", settings: { compact_at: "40% max 300000" } },
    ])
    put("agent", "team:lead", {
      daily_usd: 20,
      cap_warn: "80%",
      auto_answer_text: 'the key "wake_mode": is no key here',
      check_timeout: "90s",
      check_timeout_max: "15m",
    })
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    old.run(
      "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
        "VALUES ('ses_1', 'm:1', 1, 1)",
    )
    old.run(
      "INSERT INTO agents (id, session_id, registered_at, last_active) " +
        "VALUES ('team:lead', 'ses_1', 1, 1)",
    )
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(34)
    const rows = db
      .query("SELECT scope, key, value FROM settings ORDER BY scope, key")
      .all() as { scope: string; key: string; value: string }[]
    const of = (scope: string) =>
      Object.fromEntries(
        rows
          .filter((r) => r.scope === scope)
          .map((r) => [r.key, JSON.parse(r.value)]),
      )
    expect(of("server")).toEqual({
      "server.history_days": 60,
      "server.timezone": "Europe/Berlin",
      "agent.daily_usd": 300,
      "agent.check_timeout": "2m",
      "agent.check_timeout_max": "20m",
      "server.host_expire_after": "2d",
      "agent.expire_after": "30d",
      "agent.auto_answer_text": 'say "daily_usd": 5 and expire_after',
    })
    expect(of("rules")).toEqual({
      "": [
        {
          match: "team:*",
          settings: {
            "agent.job_mode": "allow",
            "agent.question_mode": "agent:team:lead",
          },
        },
        {
          match: "kaggle:*",
          settings: { "agent.compact_at": "40% max 300000" },
        },
      ],
    })
    expect(of("agent")).toEqual({
      "team:lead": {
        "agent.daily_usd": 20,
        "agent.cap_warn": "80%",
        "agent.auto_answer_text": 'the key "wake_mode": is no key here',
        "agent.check_timeout": "90s",
        "agent.check_timeout_max": "15m",
      },
    })
    // what the agent was last told of its settings: nothing yet
    expect(db.query("SELECT id, settings_told FROM agents").all()).toEqual([
      { id: "team:lead", settings_told: null },
    ])
    db.close()
    // once more changes nothing (the names have their group already)
    const again = openStore(path)
    expect(
      again
        .query("SELECT scope, key, value FROM settings ORDER BY scope, key")
        .all(),
    ).toEqual(rows)
    again.close()
  })

  test("migration 4 (tier 0b) keeps a schema-3 agent; its wakes and queue go with it", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 3))
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    old.run(
      "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
        "VALUES ('ses_1', 'm:1', 1, 1)",
    )
    old.run(
      "INSERT INTO agents (id, session_id, registered_at, last_active) " +
        "VALUES ('a:b', 'ses_1', 1, 1)",
    )
    old.close()
    const db = openStore(path)
    expect(db.query("SELECT busy, idle_since FROM sessions").get()).toEqual({
      busy: 0,
      idle_since: null,
    })
    expect(db.query("SELECT id, paused FROM agents").get()).toEqual({
      id: "a:b",
      paused: "",
    })
    db.run(
      "INSERT INTO wakes (agent_id, name, text, trigger, anchor, set_by, " +
        "created_at, updated_at) " +
        "VALUES ('a:b', 'w', 'x', '{}', 1, 'a:b', 1, 1)",
    )
    db.run(
      "INSERT INTO queue (agent_id, kind, wake, created_at) " +
        "VALUES ('a:b', 'wake', 'w', 1)",
    )
    db.run("DELETE FROM agents WHERE id = 'a:b'")
    const n = (table: string) =>
      (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n
    expect([n("wakes"), n("queue")]).toEqual([0, 0])
    db.close()
  })

  // The owner, 2026-11-09: one final state, read, however a copy got there.
  test("migration 16: delivered copies are read (via prompt); the owner's are read once their item closed", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 15))
    const msg = (id: string, to: string, state: string, at: number | null) =>
      old.run(
        "INSERT INTO messages (id, send_id, from_id, to_id, to_spec, body, " +
          "size, state, created_at, delivered_at) " +
          "VALUES (?, 's', 'a:b', ?, ?, 'x', 1, ?, 1, ?)",
        [id, to, to, state, at],
      )
    msg("m_q", "c:d", "queued", null)
    msg("m_d", "c:d", "delivered", 5)
    msg("m_x", "c:d", "dropped", null)
    msg("m_open", "owner", "delivered", 6)
    msg("m_done", "owner", "delivered", 7)
    old.run(
      "INSERT INTO inbox (id, kind, message_id, title, created_at, " +
        "closed_at) VALUES ('ib_1', 'message', 'm_open', 't', 6, NULL), " +
        "('ib_2', 'message', 'm_done', 't', 7, 9)",
    )
    old.close()
    // as migration 16 left it (19 renames the state and its columns)
    const db = openStore(path, MIGRATIONS.slice(0, 16))
    const rows = db
      .query("SELECT id, state, read_at, read_via FROM messages ORDER BY id")
      .all()
    expect(rows).toEqual([
      { id: "m_d", state: "read", read_at: 5, read_via: "prompt" },
      { id: "m_done", state: "read", read_at: 9, read_via: "inbox" },
      { id: "m_open", state: "queued", read_at: null, read_via: null },
      { id: "m_q", state: "queued", read_at: null, read_via: null },
      { id: "m_x", state: "dropped", read_at: null, read_via: null },
    ])
    expect(() =>
      db.run("UPDATE messages SET state = 'delivered' WHERE id = 'm_q'"),
    ).toThrow()
    expect(() =>
      db.run("UPDATE messages SET read_via = 'mail' WHERE id = 'm_d'"),
    ).toThrow()
    db.close()
  })

  /*
   * The owner, 2026-11-09 (rc2): a run's cost counts for whom it was for.
   * Runs are given their bill_to: the agent that started them (up a chain of
   * runs), the agent that asked (an ask's run), else job:<name>; the spend
   * kept under their own IDs moves there, once.
   */
  test("migration 17: runs get bill_to; their spend moves from their own IDs to it", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 16))
    const run = (
      id: string,
      job: string,
      by: string,
      how: string,
      ask = null as string | null,
    ) =>
      old.run(
        "INSERT INTO runs (id, job, started_by, how, state, started_at, " +
          "ask_id) VALUES (?, ?, ?, ?, 'succeeded', 1, ?)",
        [id, job, by, how, ask],
      )
    run("mail:2026-11-08T10:00", "mail", "team:lead", "agent")
    run("sub:2026-11-08T10:05", "sub", "mail:2026-11-08T10:00", "agent")
    run("nightly:2026-11-08T02:00", "nightly", "schedule", "schedule")
    run("nightly:2026-11-07T02:00", "nightly", "owner", "owner")
    run("ans:2026-11-08T11:00", "ans", "ask", "ask", "ask_1")
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    old.run(
      "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
        "VALUES ('ses_1', 'm:1', 1, 1)",
    )
    old.run(
      "INSERT INTO asks (id, kind, agent_id, session_id, title, body, " +
        "routed, created_at) VALUES ('ask_1', 'approval', 'team:asker', " +
        "'ses_1', 't', '{}', 'agent:ans:2026-11-08T11:00', 1)",
    )
    const spend = (id: string, day: string, usd: number, steps: number) => {
      old.run(
        "INSERT INTO costs (agent_id, day, usd, steps) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT (agent_id, day) DO UPDATE SET usd = usd + excluded.usd, " +
          "steps = steps + excluded.steps",
        [id, day, usd, steps],
      )
      old.run(
        "INSERT INTO cost_totals (agent_id, usd, steps, first_day) " +
          "VALUES (?, ?, ?, ?) ON CONFLICT (agent_id) DO UPDATE SET " +
          "usd = usd + excluded.usd, steps = steps + excluded.steps, " +
          "first_day = MIN(first_day, excluded.first_day)",
        [id, usd, steps, day],
      )
    }
    spend("team:lead", "2026-11-08", 1, 2)
    spend("mail:2026-11-08T10:00", "2026-11-08", 0.5, 3)
    spend("sub:2026-11-08T10:05", "2026-11-08", 0.25, 1)
    spend("nightly:2026-11-08T02:00", "2026-11-08", 2, 4)
    spend("nightly:2026-11-07T02:00", "2026-11-07", 3, 5)
    spend("ans:2026-11-08T11:00", "2026-11-08", 0.125, 1)
    old.close()
    const db = openStore(path)
    expect(db.query("SELECT id, bill_to FROM runs ORDER BY id").all()).toEqual([
      { id: "ans:2026-11-08T11:00", bill_to: "team:asker" },
      { id: "mail:2026-11-08T10:00", bill_to: "team:lead" },
      { id: "nightly:2026-11-07T02:00", bill_to: "job:nightly" },
      { id: "nightly:2026-11-08T02:00", bill_to: "job:nightly" },
      { id: "sub:2026-11-08T10:05", bill_to: "team:lead" },
    ])
    expect(
      db.query("SELECT * FROM cost_totals ORDER BY agent_id").all(),
    ).toEqual([
      { agent_id: "job:nightly", usd: 5, steps: 9, first_day: "2026-11-07" },
      { agent_id: "team:asker", usd: 0.125, steps: 1, first_day: "2026-11-08" },
      { agent_id: "team:lead", usd: 1.75, steps: 6, first_day: "2026-11-08" },
    ])
    expect(
      db.query("SELECT * FROM costs ORDER BY agent_id, day").all(),
    ).toEqual([
      { agent_id: "job:nightly", day: "2026-11-07", usd: 3, steps: 5 },
      { agent_id: "job:nightly", day: "2026-11-08", usd: 2, steps: 4 },
      { agent_id: "team:asker", day: "2026-11-08", usd: 0.125, steps: 1 },
      { agent_id: "team:lead", day: "2026-11-08", usd: 1.75, steps: 6 },
    ])
    // the runs' own spend, as the Jobs page shows it
    expect(
      db.query("SELECT * FROM run_costs ORDER BY run_id, day").all(),
    ).toEqual([
      {
        run_id: "ans:2026-11-08T11:00",
        day: "2026-11-08",
        usd: 0.125,
        steps: 1,
      },
      {
        run_id: "mail:2026-11-08T10:00",
        day: "2026-11-08",
        usd: 0.5,
        steps: 3,
      },
      {
        run_id: "nightly:2026-11-07T02:00",
        day: "2026-11-07",
        usd: 3,
        steps: 5,
      },
      {
        run_id: "nightly:2026-11-08T02:00",
        day: "2026-11-08",
        usd: 2,
        steps: 4,
      },
      {
        run_id: "sub:2026-11-08T10:05",
        day: "2026-11-08",
        usd: 0.25,
        steps: 1,
      },
    ])
    // the jobs of agents: their creator
    db.run(
      "INSERT INTO jobs (name, host_id, model, prompt, trigger, timeout_ms, " +
        "created_at, updated_at, created_by) VALUES ('team:lead:x', 'm:1', " +
        "'a/b', 'p', '{}', 1, 1, 1, 'team:lead')",
    )
    db.close()
  })

  // The owner, 2026-11-10: the message state read is processed now.
  test("migration 19: read messages are processed, with when and how", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 18))
    const msg = (
      id: string,
      state: string,
      at: number | null,
      via: string | null,
    ) =>
      old.run(
        "INSERT INTO messages (id, send_id, from_id, to_id, to_spec, body, " +
          "size, state, created_at, read_at, read_via) " +
          "VALUES (?, 's', 'a:b', 'c:d', 'c:d', 'x', 1, ?, 1, ?, ?)",
        [id, state, at, via],
      )
    msg("m_r", "read", 5, "steer")
    msg("m_q", "queued", null, null)
    msg("m_x", "dropped", null, null)
    old.close()
    const db = openStore(path)
    expect(
      db
        .query(
          "SELECT id, state, processed_at, processed_via FROM messages " +
            "ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: "m_q", state: "queued", processed_at: null, processed_via: null },
      {
        id: "m_r",
        state: "processed",
        processed_at: 5,
        processed_via: "steer",
      },
      { id: "m_x", state: "dropped", processed_at: null, processed_via: null },
    ])
    expect(() =>
      db.run("UPDATE messages SET state = 'read' WHERE id = 'm_q'"),
    ).toThrow()
    db.close()
  })

  // The owner, 2026-11-17: "add col in agents tab for model effort".
  test("migration 20: an agent gets its model's effort, none yet", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 19))
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    old.run(
      "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
        "VALUES ('ses_1', 'm:1', 1, 1)",
    )
    old.run(
      "INSERT INTO agents (id, session_id, registered_at, last_active, " +
        "model) VALUES ('a:b', 'ses_1', 1, 1, 'fake/main')",
    )
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(20)
    expect(db.query("SELECT id, model, effort FROM agents").all()).toEqual([
      { id: "a:b", model: "fake/main", effort: null },
    ])
    db.close()
  })

  // 21 (the owner, 2026-11-17: the model's name beside its ID).
  test("migration 21 adds the model's name to the agents, empty at first", () => {
    const db = openStore(":memory:")
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(21)
    const columns = (
      db.query("PRAGMA table_info(agents)").all() as { name: string }[]
    ).map((c) => c.name)
    expect(columns).toContain("model_name")
    db.close()
  })

  // 22 (the owner, 2026-11-17: "i want models/efforts tho be shown in the
  // same way on agents and jobs tabs"): each model's name by its ID, for a
  // job's model, which no session reports; the agents' names go in.
  test("migration 22 keeps each model's name by its ID, starting with the agents' names", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 21))
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    for (const [id, model, name] of [
      ["a:b", "fake/main", "Fake Main"],
      ["a:c", "fake/main", "Fake Main"],
      ["a:d", "fake/other", null],
      ["a:e", null, null],
    ] as const) {
      old.run(
        "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
          "VALUES (?, 'm:1', 1, 1)",
        [`ses_${id}`],
      )
      old.run(
        "INSERT INTO agents (id, session_id, registered_at, last_active, " +
          "model, model_name) VALUES (?, ?, 1, 1, ?, ?)",
        [id, `ses_${id}`, model, name],
      )
    }
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(22)
    expect(db.query("SELECT model, name FROM model_names").all()).toEqual([
      { model: "fake/main", name: "Fake Main" },
    ])
    db.close()
  })

  /*
   * 29 (1.1.0-rc5): a wake's proposal is kept with its ask. And the review
   * before rc5: wakes.end_at is used again, for the end of a trigger. A
   * value left there by the first versions (a wake's own `end`, dropped on
   * 2026-11-07 but never cleared) would end a live wake at the first tick.
   */
  test("migration 29 adds asks.wake_def and clears every old wakes.end_at", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 28))
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    old.run(
      "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
        "VALUES ('ses_a', 'm:1', 1, 1)",
    )
    old.run(
      "INSERT INTO agents (id, session_id, registered_at, last_active) " +
        "VALUES ('a:b', 'ses_a', 1, 1)",
    )
    old.run(
      "INSERT INTO wakes (agent_id, name, text, trigger, end_at, anchor, " +
        "set_by, created_at, updated_at) VALUES ('a:b', 'old', 'Go.', " +
        `'{"kind":"every","every_ms":600000}', 5, 1, 'a:b', 1, 1)`,
    )
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(29)
    expect(db.query("SELECT name, end_at FROM wakes").all()).toEqual([
      { name: "old", end_at: null },
    ])
    const columns = (db.query("PRAGMA table_info(asks)").all() as any[]).map(
      (c) => c.name,
    )
    expect(columns).toContain("wake_def")
    db.close()
  })

  /*
   * 30 (1.1.0-rc6; the owner, 2026-11-22: "lets rename: "approve" to
   * "allow" "auto" to "auto_answer" "off" to "deny""): what the database
   * holds of the five mode settings takes the new names, in every scope,
   * and so does how an ask was routed. Nothing else changes: `off` of the
   * other settings, a text that quotes an old name, an answer's words.
   */
  test("migration 30 renames the stored values of the mode settings and asks.routed", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 29))
    const put = (scope: string, key: string, value: unknown) =>
      old.run("INSERT INTO settings (scope, key, value) VALUES (?, ?, ?)", [
        scope,
        key,
        JSON.stringify(value),
      ])
    // server-wide
    put("server", "question_mode", "auto")
    put("server", "permission_mode", "approve")
    put("server", "approval_mode", "agent:team:approve")
    put("server", "job_mode", "off")
    put("server", "wake_mode", "approve")
    put("server", "compact_at", "off")
    put("server", "daily_usd", "off")
    put("server", "filter_recovery", "off")
    // a text that names the old values is not a value
    const quote =
      'Say "wake_mode":"approve" or {"job_mode":"off"}, never auto or off.'
    put("server", "auto_answer_text", quote)
    // the rules, in their order
    put("rules", "", [
      {
        match: "kaggle:*",
        settings: { question_mode: "auto", min_interval: "5m" },
      },
      {
        match: 'odd:"wake_mode":"off"*',
        settings: {
          permission_mode: "approve",
          approval_mode: "approve",
          job_mode: "approve",
          wake_mode: "off",
          auto_answer_text: quote,
          compact_at: "off",
        },
      },
      { match: "team:*", settings: { job_mode: "off", wake_mode: "ask" } },
    ])
    // per agent
    put("agent", "team:lead", {
      wake_mode: "approve",
      job_mode: "ask",
      daily_usd: "off",
    })
    put("agent", "team:worker", {
      question_mode: "job:auto",
      permission_mode: "agent:team:lead",
      approval_mode: "approve",
      wake_mode: "off",
    })
    put("agent", "approve", { question_mode: "auto", filter_recovery: "off" })
    // asks: how each was routed
    const ask = (id: string, kind: string, routed: string, answer: unknown) =>
      old.run(
        "INSERT INTO asks (id, kind, agent_id, session_id, ref, title, " +
          "body, routed, state, answer, answered_by, created_at) VALUES " +
          "(?, ?, 'team:lead', 'ses_a', ?, 'T', '{}', ?, 'answered', ?, " +
          "'auto', 1)",
        [id, kind, id, routed, JSON.stringify(answer)],
      )
    ask("ask_q", "question", "auto", { cancel: "Go on." })
    ask("ask_p", "permission", "approve", { decision: "once" })
    ask("ask_a", "approval", "approve", { decision: "approve" })
    ask("ask_o", "approval", "owner", { decision: "approve" })
    ask("ask_g", "question", "agent:team:auto", { cancel: "x" })
    old.close()

    // to schema 30, its own step: 34 gives the settings' names their groups
    const db = openStore(path, MIGRATIONS.slice(0, 30))
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(30)
    const stored = (scope: string, key: string) =>
      JSON.parse(
        (
          db
            .query("SELECT value FROM settings WHERE scope = ? AND key = ?")
            .get(scope, key) as { value: string }
        ).value,
      )
    expect(stored("server", "question_mode")).toBe("auto_answer")
    expect(stored("server", "permission_mode")).toBe("allow")
    expect(stored("server", "approval_mode")).toBe("agent:team:approve")
    expect(stored("server", "job_mode")).toBe("deny")
    expect(stored("server", "wake_mode")).toBe("allow")
    expect(stored("server", "compact_at")).toBe("off")
    expect(stored("server", "daily_usd")).toBe("off")
    expect(stored("server", "filter_recovery")).toBe("off")
    expect(stored("server", "auto_answer_text")).toBe(quote)
    expect(stored("rules", "")).toEqual([
      {
        match: "kaggle:*",
        settings: { question_mode: "auto_answer", min_interval: "5m" },
      },
      {
        match: 'odd:"wake_mode":"off"*',
        settings: {
          permission_mode: "allow",
          approval_mode: "allow",
          job_mode: "allow",
          wake_mode: "deny",
          auto_answer_text: quote,
          compact_at: "off",
        },
      },
      { match: "team:*", settings: { job_mode: "deny", wake_mode: "ask" } },
    ])
    expect(stored("agent", "team:lead")).toEqual({
      wake_mode: "allow",
      job_mode: "ask",
      daily_usd: "off",
    })
    expect(stored("agent", "team:worker")).toEqual({
      question_mode: "job:auto",
      permission_mode: "agent:team:lead",
      approval_mode: "allow",
      wake_mode: "deny",
    })
    expect(stored("agent", "approve")).toEqual({
      question_mode: "auto_answer",
      filter_recovery: "off",
    })
    expect(
      db
        .query("SELECT id, routed, answer, answered_by FROM asks ORDER BY id")
        .all(),
    ).toEqual([
      {
        id: "ask_a",
        routed: "allow",
        answer: '{"decision":"approve"}',
        answered_by: "auto",
      },
      {
        id: "ask_g",
        routed: "agent:team:auto",
        answer: '{"cancel":"x"}',
        answered_by: "auto",
      },
      {
        id: "ask_o",
        routed: "owner",
        answer: '{"decision":"approve"}',
        answered_by: "auto",
      },
      {
        id: "ask_p",
        routed: "allow",
        answer: '{"decision":"once"}',
        answered_by: "auto",
      },
      {
        id: "ask_q",
        routed: "auto_answer",
        answer: '{"cancel":"Go on."}',
        answered_by: "auto",
      },
    ])
    db.close()
  })

  // The review before 1.1.0-rc6: three of the server-wide statements were
  // not tested. Every renamed value, in each scope, from the code's table.
  test("migration 30 renames every old name of RENAMED_VALUES in each scope", () => {
    // the settings by the names they had at schema 30, without a group
    const pairs = Object.entries(RENAMED_VALUES).flatMap(([name, names]) =>
      Object.entries(names).map(
        ([was, now]) => [name.replace(/^agent\./, ""), was, now] as const,
      ),
    )
    expect(pairs.length).toBe(7)
    for (const [key, was, now] of pairs) {
      const path = tempDb()
      const old = openStore(path, MIGRATIONS.slice(0, 29))
      const put = (scope: string, k: string, value: unknown) =>
        old.run("INSERT INTO settings (scope, key, value) VALUES (?, ?, ?)", [
          scope,
          k,
          JSON.stringify(value),
        ])
      put("server", key, was)
      put("rules", "", [{ match: "team:*", settings: { [key]: was } }])
      put("agent", "team:lead", { min_interval: "2m", [key]: was })
      old.close()
      // to schema 30, its own step: 34 gives the settings' names their groups
      const db = openStore(path, MIGRATIONS.slice(0, 30))
      const rows = Object.fromEntries(
        (
          db.query("SELECT scope, value FROM settings").all() as {
            scope: string
            value: string
          }[]
        ).map((r) => [r.scope, JSON.parse(r.value)]),
      )
      expect(rows, `${key} ${was}`).toEqual({
        server: now,
        rules: [{ match: "team:*", settings: { [key]: now } }],
        agent: { min_interval: "2m", [key]: now },
      })
      db.close()
    }
  })

  /*
   * 31 (1.1.0-rc7; the owner, 2026-11-27: costs by kind and by cause). A
   * database with sessions, a wake's numbers and a turn's work gets the new
   * table and columns. No session of before the upgrade waits for a first
   * step, whether its turn runs or not: its next step is no reload (the
   * review before 1.1.0-rc7: a late step of an idle session was one).
   */
  /*
   * 1.2.0: a link between servers. Its tables, and a message's way of
   * being processed gains `link` (handed to the other server), which takes
   * a rebuild of the table: every message, with its report mark, stays.
   */
  /*
   * 1.2.1 (the owner, 2026-11-28: "3 yes"): an older run gets its job's
   * model and effort where that is exact: the job is still there and was
   * last set before the run started.
   */
  test("migration 33 fills an older run's model and effort from its job where that is exact, and nowhere else", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 32))
    const job =
      "INSERT INTO jobs (name, host_id, model, variant, prompt, trigger, " +
      "timeout_ms, created_at, updated_at) VALUES (?, 'm:1', ?, ?, 'Do.', " +
      "'fire-only', 60000, 1, ?)"
    // set again at 100; never set again since 10
    old.run(job, ["mail", "fake/main", "high", 100])
    old.run(job, ["plain", "fake/plain", null, 10])
    const run =
      "INSERT INTO runs (id, job, started_by, state, started_at, model, " +
      "variant) VALUES (?, ?, 'owner', ?, ?, ?, ?)"
    for (const row of [
      // started after its job was last set: the job's are its own
      ["mail:after", "mail", "succeeded", 200, null, null],
      ["plain:after", "plain", "failed", 20, null, null],
      // started before its job was set again, or in that millisecond:
      // nothing exact is known
      ["mail:before", "mail", "succeeded", 50, null, null],
      ["mail:same", "mail", "succeeded", 100, null, null],
      // a skipped run never ran
      ["mail:skipped", "mail", "skipped", 300, null, null],
      // a run of 1.2.0 says its own
      ["mail:own", "mail", "running", 400, "fake/other", null],
      // its job is gone
      ["gone:1", "gone", "succeeded", 500, null, null],
    ])
      old.run(run, row)
    expect(schemaVersion(old)).toBe(32)
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(33)
    expect(
      db.query("SELECT id, model, variant FROM runs ORDER BY id").all(),
    ).toEqual([
      { id: "gone:1", model: null, variant: null },
      { id: "mail:after", model: "fake/main", variant: "high" },
      { id: "mail:before", model: null, variant: null },
      { id: "mail:own", model: "fake/other", variant: null },
      { id: "mail:same", model: null, variant: null },
      { id: "mail:skipped", model: null, variant: null },
      { id: "plain:after", model: "fake/plain", variant: null },
    ])
    db.close()
  })

  test("migration 35 gives a run room for its prompt; an earlier run has none and keeps the rest", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 34))
    old.run(
      "INSERT INTO runs (id, job, started_by, extra, state, result, cost, " +
        "started_at, ended_at, model, variant) VALUES ('mail:1', 'mail', " +
        "'owner', 'Only the unread.', 'succeeded', 'Three.', 0.5, 100, " +
        "200, 'fake/main', 'high')",
    )
    expect(schemaVersion(old)).toBe(34)
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(35)
    expect(
      db
        .query(
          "SELECT id, job, extra, state, result, cost, model, variant, " +
            "prompt FROM runs",
        )
        .all(),
    ).toEqual([
      {
        id: "mail:1",
        job: "mail",
        extra: "Only the unread.",
        state: "succeeded",
        result: "Three.",
        cost: 0.5,
        model: "fake/main",
        variant: "high",
        prompt: null,
      },
    ])
    db.run("UPDATE runs SET prompt = 'Summarize.' WHERE id = 'mail:1'")
    expect(db.query("SELECT prompt FROM runs").get()).toEqual({
      prompt: "Summarize.",
    })
    db.close()
  })

  test("migration 35 gives an agent the step of the look at its model; an agent from before is at none, in its error as it was", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 34))
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    old.run(
      "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
        "VALUES ('ses_a', 'm:1', 1, 1)",
    )
    old.run(
      "INSERT INTO agents (id, session_id, registered_at, last_active, " +
        "error, retries, retry_at) VALUES ('team:a', 'ses_a', 100, 100, " +
        "'provider.no-route', 23, 500)",
    )
    old.close()
    const db = openStore(path)
    expect(
      db
        .query(
          "SELECT id, error, retries, retry_at, model_step, " +
            "model_instruction FROM agents",
        )
        .all(),
    ).toEqual([
      {
        id: "team:a",
        error: "provider.no-route",
        retries: 23,
        retry_at: 500,
        model_step: 0,
        model_instruction: null,
      },
    ])
    db.close()
  })

  /*
   * Migration 36 (the review of 1.4.0, for the Graph tab; the owner,
   * 2026-12-05: "a tab that will show a diagram of how agents are
   * \"connected\" to each other through messages"). An open Graph tab
   * asks every 10 seconds who wrote to whom. Without an index for it that
   * read every message, text and all, and SQLite here answers nobody else
   * meanwhile: with hundreds of thousands of messages the server stalled.
   */
  test("migration 36 gives the messages an index of who wrote to whom and when; a database from before keeps every message", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 35))
    const add = old.prepare(
      "INSERT INTO messages (id, send_id, from_id, to_id, to_spec, " +
        "subject, body, size, state, created_at, report) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    add.run(
      "m1",
      "s1",
      "team:a",
      "team:b",
      "team:b",
      "",
      "One.",
      4,
      "queued",
      100,
      0,
    )
    add.run(
      "m2",
      "s2",
      "team:b",
      "owner",
      "owner",
      "Done",
      "Two.",
      4,
      "processed",
      200,
      1,
    )
    add.run(
      "m3",
      "s3",
      "autocode",
      "team:a",
      "team:a",
      "",
      "Three.",
      6,
      "dropped",
      300,
      0,
    )
    const rows = (db: ReturnType<typeof openStore>) =>
      db.query("SELECT * FROM messages ORDER BY id").all()
    const indexes = (db: ReturnType<typeof openStore>) =>
      (db.query("PRAGMA index_list(messages)").all() as { name: string }[]).map(
        (i) => i.name,
      )
    const before = rows(old)
    expect(before.length).toBe(3)
    expect(schemaVersion(old)).toBe(35)
    expect(indexes(old)).not.toContain("messages_from")
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(36)
    // (with the columns that later versions add)
    expect(rows(db)).toMatchObject(before as object[])
    expect(indexes(db)).toContain("messages_from")
    expect(
      (
        db.query("PRAGMA index_info(messages_from)").all() as {
          name: string
        }[]
      ).map((c) => c.name),
    ).toEqual(["from_id", "to_id", "created_at"])
    // the ones it had are still there
    expect(indexes(db)).toEqual(
      expect.arrayContaining(["messages_to", "messages_at"]),
    )
    db.close()
  })

  /*
   * Migration 37 (1.4.3; the owner picked it from the open points,
   * 2026-12-05). What the server kept in memory and lost at a restart is
   * kept in the database: what a change of model leaves for an agent, and
   * what tells OpenCode's empty turn after a failed one. With them, the
   * model an agent was last told (the notice of a change of model waits
   * for an agent that is not active), and an index for the runs' payer,
   * which every view of an agent asks for.
   */
  test("migration 37 adds what was kept in memory, the model an agent was told and an index on the runs' payer; a database from before keeps its rows", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 36))
    const columns = (db: ReturnType<typeof openStore>, table: string) =>
      (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
        (c) => c.name,
      )
    const indexes = (db: ReturnType<typeof openStore>) =>
      (db.query("PRAGMA index_list(runs)").all() as { name: string }[]).map(
        (i) => i.name,
      )
    // a host and a session from before, with what their tables ask for
    const fill = (table: string) => {
      const must = (
        old.query(`PRAGMA table_info(${table})`).all() as {
          name: string
          type: string
          notnull: number
          pk: number
          dflt_value: unknown
        }[]
      ).filter((c) => (c.notnull || c.pk) && c.dflt_value === null)
      const values = must.map((c) => (c.type === "TEXT" ? "'x'" : "100"))
      old.run(
        `INSERT INTO ${table} (${must.map((c) => c.name).join(", ")}) ` +
          `VALUES (${values.join(", ")})`,
      )
    }
    fill("hosts")
    fill("sessions")
    const before = old.query("SELECT * FROM sessions").all() as any[]
    expect(before.length).toBe(1)
    expect(schemaVersion(old)).toBe(36)
    for (const name of ["measured", "lowered", "model_told"])
      expect(columns(old, "agents")).not.toContain(name)
    expect(indexes(old)).not.toContain("runs_bill_to")
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(37)
    expect(columns(db, "agents")).toEqual(
      expect.arrayContaining(["measured", "lowered", "model_told"]),
    )
    expect(columns(db, "sessions")).toEqual(
      expect.arrayContaining(["failed_at", "turn_unstarted"]),
    )
    // the session from before: nothing failed, nothing unstarted
    expect(db.query("SELECT * FROM sessions").all()).toEqual(
      before.map((row) => ({ ...row, failed_at: null, turn_unstarted: 0 })),
    )
    expect(
      (
        db.query("PRAGMA index_info(runs_bill_to)").all() as {
          name: string
        }[]
      ).map((c) => c.name),
    ).toEqual(["bill_to"])
    expect(indexes(db)).toEqual(
      expect.arrayContaining(["runs_job", "runs_state"]),
    )
    db.close()
  })

  test("migration 38 adds the model fallback: its table, and what an agent's row keeps of it; a database from before upgrades", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 37))
    const columns = (db: ReturnType<typeof openStore>, table: string) =>
      (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
        (c) => c.name,
      )
    const fill = (table: string) => {
      const must = (
        old.query(`PRAGMA table_info(${table})`).all() as {
          name: string
          type: string
          notnull: number
          pk: number
          dflt_value: unknown
        }[]
      ).filter((c) => (c.notnull || c.pk) && c.dflt_value === null)
      const values = must.map((c) => (c.type === "TEXT" ? "'x'" : "100"))
      old.run(
        `INSERT INTO ${table} (${must.map((c) => c.name).join(", ")}) ` +
          `VALUES (${values.join(", ")})`,
      )
    }
    fill("hosts")
    fill("sessions")
    fill("agents")
    const before = old.query("SELECT * FROM agents").all() as any[]
    expect(before.length).toBe(1)
    expect(schemaVersion(old)).toBe(37)
    expect(columns(old, "fallbacks")).toEqual([])
    expect(columns(old, "agents")).not.toContain("home_model")
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 38))
    expect(schemaVersion(db)).toBe(38)
    expect(columns(db, "fallbacks")).toEqual([
      "model",
      "substitute",
      "shift",
      "effort",
      "down_since",
      "down_by",
      "down_error",
      "alert",
      "updated_at",
    ])
    // the agent from before: nothing failed, nothing asked, at home
    expect(db.query("SELECT * FROM agents").all()).toEqual(
      before.map((row) => ({
        ...row,
        model_failures: 0,
        fallback_step: 0,
        fallback_instruction: null,
        fallback_to: null,
        home_model: null,
        home_effort: null,
        away_since: null,
        home_tries: 0,
        home_trial: 0,
        home_at: null,
      })),
    )
    // a row's shift is 0 unless said
    db.run(
      "INSERT INTO fallbacks (model, substitute, updated_at) " +
        "VALUES ('a/b', 'c/d', 1)",
    )
    expect(db.query("SELECT * FROM fallbacks").get()).toEqual({
      model: "a/b",
      substitute: "c/d",
      shift: 0,
      effort: null,
      down_since: null,
      down_by: null,
      down_error: null,
      alert: null,
      updated_at: 1,
    })
    db.close()
  })

  /*
   * 39 (1.5.2; the owner, 2026-12-13, of an alert that an agent's effort
   * was no longer offered: "but im pretty sure max is still offrered for
   * that endpoint"; "yes" to setting it back): what an agent's row keeps
   * of an effort it lost.
   */
  test("migration 39 adds what an agent's row keeps of a lost effort; a database from before upgrades", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 38))
    const fill = (table: string) => {
      const must = (
        old.query(`PRAGMA table_info(${table})`).all() as {
          name: string
          type: string
          notnull: number
          pk: number
          dflt_value: unknown
        }[]
      ).filter((c) => (c.notnull || c.pk) && c.dflt_value === null)
      const values = must.map((c) => (c.type === "TEXT" ? "'x'" : "100"))
      old.run(
        `INSERT INTO ${table} (${must.map((c) => c.name).join(", ")}) ` +
          `VALUES (${values.join(", ")})`,
      )
    }
    fill("hosts")
    fill("sessions")
    fill("agents")
    const before = old.query("SELECT * FROM agents").all() as any[]
    expect(before.length).toBe(1)
    expect(schemaVersion(old)).toBe(38)
    expect(Object.keys(before[0])).not.toContain("lost_effort")
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 39))
    expect(schemaVersion(db)).toBe(39)
    // the agent from before: nothing lost, nothing asked
    expect(db.query("SELECT * FROM agents").all()).toEqual(
      before.map((row) => ({
        ...row,
        lost_model: null,
        lost_effort: null,
        lost_now: null,
        lost_at: null,
        lost_tried: null,
        lost_tries: 0,
        lost_instruction: null,
      })),
    )
    db.close()
  })

  /*
   * 40 (1.6.0; the owner, 2026-12-19: "implement 2,3,6"): the text of an
   * agent's last failed turn.
   */
  test("migration 40 adds the text of an agent's error, whether it is a context too long, and the models' learned windows; a database from before upgrades", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 39))
    const fill = (table: string) => {
      const must = (
        old.query(`PRAGMA table_info(${table})`).all() as {
          name: string
          type: string
          notnull: number
          pk: number
          dflt_value: unknown
        }[]
      ).filter((c) => (c.notnull || c.pk) && c.dflt_value === null)
      const values = must.map((c) => (c.type === "TEXT" ? "'x'" : "100"))
      old.run(
        `INSERT INTO ${table} (${must.map((c) => c.name).join(", ")}) ` +
          `VALUES (${values.join(", ")})`,
      )
    }
    fill("hosts")
    fill("sessions")
    fill("agents")
    fill("fallbacks")
    fill("jobs")
    old.run("UPDATE agents SET error = 'provider.internal', error_at = 5")
    const rows = old.query("SELECT * FROM fallbacks").all() as any[]
    expect(rows.length).toBe(1)
    const before = old.query("SELECT * FROM agents").all() as any[]
    expect(before.length).toBe(1)
    expect(schemaVersion(old)).toBe(39)
    expect(Object.keys(before[0])).not.toContain("error_message")
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 40))
    expect(schemaVersion(db)).toBe(40)
    // the agent from before: its error as it was, with no text, and
    // not one of a context that is too long
    expect(db.query("SELECT * FROM agents").all()).toEqual(
      before.map((row) => ({ ...row, error_message: null, overflow: 0 })),
    )
    // a row of the model fallback's table from before names no effort
    // for every agent
    expect(db.query("SELECT * FROM fallbacks").all()).toEqual(
      rows.map((row) => ({ ...row, always: null })),
    )
    // a job from before has one run at a time, as every job had
    expect(db.query("SELECT max_runs FROM jobs").all()).toEqual([
      { max_runs: 1 },
    ])
    // no model's window is learned yet; one is kept as it is written
    expect(db.query("SELECT * FROM model_windows").all()).toEqual([])
    db.run("INSERT INTO model_windows (model) VALUES ('gw/big')")
    expect(db.query("SELECT * FROM model_windows").all()).toEqual([
      {
        model: "gw/big",
        held_tokens: 0,
        refused_tokens: null,
        refused_at: null,
        refused_agent: null,
        window: null,
        learned_by: null,
        learned_at: null,
        alert: null,
      },
    ])
    db.close()
  })

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "a model marked
   * down per machine"): Autocode's mark of a model was for the whole
   * server, on the model's row; it is of a model on a machine now.
   */
  test("migration 40 moves a mark of Autocode's to the machines of the agents that are away from the model, with its alert; one with nobody away is dropped and its alert closed; the owner's mark stays", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 39))
    // a row with what the table demands, and what the test says
    const add = (table: string, values: Record<string, unknown>) => {
      const must = (
        old.query(`PRAGMA table_info(${table})`).all() as {
          name: string
          type: string
          notnull: number
          pk: number
          dflt_value: unknown
        }[]
      ).filter((c) => (c.notnull || c.pk) && c.dflt_value === null)
      const all: Record<string, unknown> = {
        ...Object.fromEntries(
          must.map((c) => [c.name, c.type === "TEXT" ? "x" : 100]),
        ),
        ...values,
      }
      const names = Object.keys(all)
      old
        .query(
          `INSERT INTO ${table} (${names.join(", ")}) ` +
            `VALUES (${names.map(() => "?").join(", ")})`,
        )
        .run(...(Object.values(all) as any[]))
    }
    // two folders of the machine m, one of n; an agent in each
    for (const [host, machine] of [
      ["m:1", "m"],
      ["m:2", "m"],
      ["n:1", "n"],
    ]) {
      add("hosts", { id: host, machine })
      add("sessions", { id: `ses_${host}`, host_id: host })
    }
    // away from gw/opus: two agents on m, one on n; from gw/gone: nobody
    add("agents", {
      id: "a",
      session_id: "ses_m:1",
      home_model: "gw/opus",
    })
    add("agents", {
      id: "b",
      session_id: "ses_m:2",
      home_model: "gw/opus",
    })
    add("agents", {
      id: "c",
      session_id: "ses_n:1",
      home_model: "gw/opus",
    })
    // (the review before 1.6.0) away from gw/old, whose mark names
    // nobody: it is Autocode's
    add("hosts", { id: "n:2", machine: "n" })
    add("sessions", { id: "ses_n:2", host_id: "n:2" })
    add("agents", { id: "d", session_id: "ses_n:2", home_model: "gw/old" })
    for (const id of ["al_1", "al_2", "al_3"])
      add("inbox", { id, kind: "alert", title: id, created_at: 1 })
    const mark = (model: string, by: string | null, alert: string | null) =>
      add("fallbacks", {
        model,
        substitute: "direct/x",
        down_since: 50,
        down_by: by,
        down_error: "provider.internal",
        alert,
      })
    mark("gw/opus", "autocode", "al_1")
    mark("gw/gone", "autocode", "al_2")
    mark("gw/old", null, "al_3")
    mark("gw/hand", "owner", null)
    add("fallbacks", { model: "gw/up", substitute: "direct/x" })
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 40))
    expect(schemaVersion(db)).toBe(40)
    expect(
      db.query("SELECT * FROM fallback_down ORDER BY model, machine").all(),
    ).toEqual([
      {
        model: "gw/old",
        machine: "n",
        since: 50,
        error: "provider.internal",
        alert: "al_3",
      },
      {
        model: "gw/opus",
        machine: "m",
        since: 50,
        error: "provider.internal",
        alert: "al_1",
      },
      {
        model: "gw/opus",
        machine: "n",
        since: 50,
        error: "provider.internal",
        alert: "al_1",
      },
    ])
    // the rows: only the owner's mark is left on them
    expect(
      db
        .query(
          "SELECT model, down_since, down_by, down_error, alert " +
            "FROM fallbacks ORDER BY model",
        )
        .all(),
    ).toEqual([
      {
        model: "gw/gone",
        down_since: null,
        down_by: null,
        down_error: null,
        alert: null,
      },
      {
        model: "gw/hand",
        down_since: 50,
        down_by: "owner",
        down_error: "provider.internal",
        alert: null,
      },
      {
        model: "gw/old",
        down_since: null,
        down_by: null,
        down_error: null,
        alert: null,
      },
      {
        model: "gw/opus",
        down_since: null,
        down_by: null,
        down_error: null,
        alert: null,
      },
      {
        model: "gw/up",
        down_since: null,
        down_by: null,
        down_error: null,
        alert: null,
      },
    ])
    // the alert of the mark that went is closed; the others are open
    const closed = db
      .query("SELECT id, closed_at FROM inbox ORDER BY id")
      .all() as { id: string; closed_at: number | null }[]
    expect(closed.map((r) => [r.id, r.closed_at === null])).toEqual([
      ["al_1", true],
      ["al_2", false],
      ["al_3", true],
    ])
    // closed now, in milliseconds
    expect(Math.abs(closed[1]!.closed_at! - Date.now())).toBeLessThan(60_000)
    // one mark for a model on a machine
    expect(() =>
      db.run(
        "INSERT INTO fallback_down (model, machine, since) " +
          "VALUES ('gw/opus', 'm', 1)",
      ),
    ).toThrow()
    db.close()
  })

  /*
   * 41 (1.6.4; the owner, 2026-12-22: "repeat 3 times, forcefully compact
   * after"): the steps since an agent's last compaction notice, and
   * whether the compaction that is out went into a running turn.
   */
  test("migration 41 adds the steps since a compaction notice and the mark of a forced compaction; an agent that was told keeps one notice", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 40))
    const fill = (table: string) => {
      const must = (
        old.query(`PRAGMA table_info(${table})`).all() as {
          name: string
          type: string
          notnull: number
          pk: number
          dflt_value: unknown
        }[]
      ).filter((c) => (c.notnull || c.pk) && c.dflt_value === null)
      const values = must.map((c) => (c.type === "TEXT" ? "'x'" : "100"))
      old.run(
        `INSERT INTO ${table} (${must.map((c) => c.name).join(", ")}) ` +
          `VALUES (${values.join(", ")})`,
      )
    }
    fill("hosts")
    fill("sessions")
    fill("agents")
    old.run("UPDATE agents SET compact_notified = 1, compacting = 1")
    const before = old.query("SELECT * FROM agents").all() as any[]
    expect(before.length).toBe(1)
    expect(Object.keys(before[0])).not.toContain("compact_steps")
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.query("SELECT * FROM agents").all()).toEqual(
      before.map((row) => ({
        ...row,
        compact_steps: 0,
        compact_forced: 0,
        // (migration 43)
        owner_edits: null,
        // (migration 53)
        last_wake_at: null,
      })),
    )
    expect(
      db.query("SELECT compact_notified, compacting FROM agents").get(),
    ).toEqual({ compact_notified: 1, compacting: 1 })
    db.close()
  })

  /*
   * 42 (1.6.6; the owner, 2026-12-23: "give it 1 minute by def,
   * configurable. make sure jobs with time limits set stricktly enforce
   * them."): a run's last turn, and the stops of its session.
   */
  test("migration 42 adds a run's last turn and its stops; a run whose session's removal waited for its turn has a last turn", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 41))
    const run = (id: string, pending: number) =>
      old.run(
        "INSERT INTO runs (id, job, started_by, state, started_at, " +
          "session_id, remove_pending) VALUES (?, 'mail', 'owner', " +
          "'succeeded', 100, ?, ?)",
        [id, `ses_${id}`, pending],
      )
    run("a", 1)
    run("b", 0)
    const before = old.query("SELECT * FROM runs ORDER BY id").all() as any[]
    expect(Object.keys(before[0])).not.toContain("turn_open")
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 42))
    expect(schemaVersion(db)).toBe(42)
    const more = { stopped_at: null, stop_tries: 0, stop_tried_at: null }
    expect(db.query("SELECT * FROM runs ORDER BY id").all()).toEqual([
      { ...before[0], turn_open: 1, ...more },
      { ...before[1], turn_open: 0, ...more },
    ])
    // the scheduler's pass reads the last turns from an index of them
    const plan = (
      db
        .query("EXPLAIN QUERY PLAN SELECT * FROM runs WHERE turn_open = 1")
        .all() as { detail: string }[]
    ).map((step) => step.detail)
    expect(plan.join(" ")).toContain("runs_turn_open")
    db.close()
  })

  /*
   * 43 (1.6.7; the owner, 2026-12-23: "we should be able to see all
   * information about our jobs.", and "yes" to one day for the sessions of
   * failed runs).
   */
  test("migration 43: who changed each job last, from History; an agent's job that the owner set last counts as edited and unseen; the kept sessions of failed runs get a day", async () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 42))
    const DAY = 86_400_000
    // a row with these values; what else it needs is filled in
    const put = (table: string, values: Record<string, unknown>) => {
      const row: Record<string, unknown> = { ...values }
      for (const c of old.query(`PRAGMA table_info(${table})`).all() as any[])
        if (!(c.name in row) && (c.notnull || c.pk) && c.dflt_value === null)
          row[c.name] = c.type === "TEXT" ? "x" : 1
      const names = Object.keys(row)
      old.run(
        `INSERT INTO ${table} (${names.join(", ")}) ` +
          `VALUES (${names.map(() => "?").join(", ")})`,
        names.map((n) => row[n]) as any[],
      )
    }
    put("hosts", { id: "m:1" })
    for (const [id, session] of [
      ["team:lead", "ses_lead"],
      ["team:other", "ses_other"],
      ["team:heir", "ses_heir"],
    ]) {
      put("sessions", { id: session, host_id: "m:1" })
      put("agents", { id, session_id: session })
    }
    const job = (name: string, by: string | null, keeps = false) =>
      put("jobs", {
        name,
        created_by: by,
        delete_session: keeps ? 0 : 1,
        updated_at: 777,
      })
    job("mail", null)
    job("team:lead:review", "team:lead")
    job("team:lead:build", "team:lead", true)
    job("team:other:x", "team:other")
    job("team:other:old", "team:other")
    const set = (name: string, by?: string) =>
      put("history", {
        id: null,
        kind: "job.set",
        data: JSON.stringify({ name, ...(by ? { by } : {}) }),
      })
    set("mail")
    set("team:lead:review", "team:lead")
    // the owner's sets had no `by`
    set("team:lead:review")
    set("team:lead:build")
    set("team:lead:build", "team:lead")
    set("team:other:x", "team:other")
    // failed runs, each with its session
    const run = (
      id: string,
      of: string,
      o: { state?: string; removed?: number; turn?: number; session?: string },
    ) => {
      const session = o.session ?? `ses_${id}`
      if (!o.session)
        put("sessions", {
          id: session,
          host_id: "m:1",
          turn_started_at: o.turn ?? 400,
        })
      put("runs", {
        id,
        job: of,
        state: o.state ?? "failed",
        ended_at: 500,
        session_id: session,
        removed: o.removed ?? 0,
      })
    }
    run("kept", "mail", {})
    run("gone", "mail", { removed: 1 })
    run("fine", "mail", { state: "succeeded" })
    run("keeps", "team:lead:build", {})
    // of a job that is gone its other runs say whether it deleted its
    // sessions: one that succeeded and lost its session, and none that
    // succeeded and kept it
    run("jobless", "nowhere", {})
    run("past", "gone:deleted", {})
    run("past-ok", "gone:deleted", { state: "succeeded", removed: 1 })
    run("past-kept", "gone:kept", {})
    run("past-kept-ok", "gone:kept", { state: "succeeded" })
    run("past-both", "gone:both", {})
    run("past-both-ok", "gone:both", { state: "succeeded", removed: 1 })
    run("past-both-kept", "gone:both", { state: "succeeded" })
    // what works at the upgrade: the job as it is now
    run("works", "mail", { state: "running" })
    run("works-kept", "team:lead:build", { state: "starting" })
    run("works-jobless", "nowhere", { state: "running" })
    run("used", "mail", { turn: 501 })
    run("heir", "mail", { session: "ses_heir" })
    old.close()

    const db = openStore(path, MIGRATIONS.slice(0, 43))
    expect(schemaVersion(db)).toBe(43)
    expect(
      db.query("SELECT name, changed_by FROM jobs ORDER BY name").all(),
    ).toEqual([
      { name: "mail", changed_by: "owner" },
      { name: "team:lead:build", changed_by: "team:lead" },
      { name: "team:lead:review", changed_by: "owner" },
      // none of its sets is left in History
      { name: "team:other:old", changed_by: null },
      { name: "team:other:x", changed_by: "team:other" },
    ])
    const edits = (
      db.query("SELECT id, owner_edits FROM agents ORDER BY id").all() as {
        id: string
        owner_edits: string | null
      }[]
    ).map((a) => [a.id, a.owner_edits && JSON.parse(a.owner_edits)])
    expect(edits).toEqual([
      ["team:heir", null],
      [
        "team:lead",
        {
          "team:lead:review": {
            at: 777,
            fields: Object.fromEntries(
              JOB_SETTINGS.map((s) => [s, { told: true }]),
            ),
          },
        },
      ],
      ["team:other", null],
    ])
    expect(
      db
        .query(
          "SELECT id, drop_at FROM runs WHERE drop_at IS NOT NULL ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: "kept", drop_at: 500 + DAY },
      { id: "past", drop_at: 500 + DAY },
    ])
    expect(
      db
        .query(
          "SELECT id, delete_session FROM runs " +
            "WHERE delete_session IS NOT NULL ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: "works", delete_session: 1 },
      { id: "works-kept", delete_session: 0 },
    ])
    // the scheduler's pass reads them from an index
    const plan = (
      db
        .query(
          "EXPLAIN QUERY PLAN SELECT * FROM runs WHERE drop_at IS NOT NULL " +
            "AND drop_at <= 5",
        )
        .all() as { detail: string }[]
    ).map((step) => step.detail)
    expect(plan.join(" ")).toContain("runs_drop")
    db.close()
  })

  /*
   * 44 (1.6.8; the owner, 2026-12-23: "message autocode engineer to
   * implement that", of a way to end a run): the table is built anew, since
   * SQLite cannot change its CHECK in place.
   */
  test("migration 44: a run may be cancelled; every run stays as it was, with its row ID, and so do the indexes", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 43))
    const columns = (db: ReturnType<typeof openStore>) =>
      (db.query("PRAGMA table_info(runs)").all() as any[]).map(
        ({ cid: _, ...column }) => column,
      )
    const indexes = (db: ReturnType<typeof openStore>) =>
      db
        .query(
          "SELECT name, sql FROM sqlite_master WHERE tbl_name = 'runs' " +
            "AND type = 'index' AND sql IS NOT NULL ORDER BY name",
        )
        .all()
    const before = columns(old)
    const wanted = indexes(old)
    expect(wanted.length).toBeGreaterThan(5)
    // each column with a value of its own; the rows not in their IDs' order
    const names = before.map((c) => c.name as string)
    const states = ["running", "succeeded", "failed", "skipped", "starting"]
    states.forEach((state, n) => {
      const row = before.map((c, i) =>
        c.name === "state"
          ? state
          : c.name === "id"
            ? `job:${9 - n}`
            : c.type === "TEXT"
              ? `${c.name} ${n}`
              : c.type === "REAL"
                ? n + i / 100
                : n * 100 + i,
      )
      old.run(
        `INSERT INTO runs (rowid, ${names.join(", ")}) ` +
          `VALUES (${n * 7 + 1}, ${names.map(() => "?").join(", ")})`,
        row as any[],
      )
    })
    // and one with nothing but what it must have
    old.run(
      "INSERT INTO runs (id, job, started_by, state, started_at) " +
        "VALUES ('bare', 'job', 'owner', 'failed', 5)",
    )
    const rows = (db: ReturnType<typeof openStore>) =>
      db.query("SELECT rowid, * FROM runs ORDER BY rowid").all()
    const kept = rows(old)
    expect(kept).toHaveLength(6)
    const cancel = "UPDATE runs SET state = 'cancelled' WHERE id = 'job:9'"
    expect(() => old.run(cancel)).toThrow("CHECK")
    old.close()

    const db = openStore(path, MIGRATIONS.slice(0, 44))
    expect(schemaVersion(db)).toBe(44)
    expect(rows(db)).toEqual(kept)
    expect(columns(db)).toEqual(before)
    expect(indexes(db)).toEqual(wanted)
    db.run(cancel)
    expect(() =>
      db.run("UPDATE runs SET state = 'stopped' WHERE id = 'job:8'"),
    ).toThrow("CHECK")
    expect(
      db
        .query(
          "SELECT count(*) AS n FROM sqlite_master WHERE name LIKE '%_new'",
        )
        .get(),
    ).toEqual({ n: 0 })
    db.close()
  })

  /*
   * 45 (1.6.9): the session of a run that is over is somebody's from the
   * first turn that they typed there after its end. Of the runs there are
   * nothing is guessed: their sessions' turn_kind says `owner` for the
   * run's own work too (the second review).
   */
  test("migration 45: runs.taken_at, empty for every run there is", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 44))
    old.run(
      "INSERT INTO runs (id, job, started_by, state, started_at, ended_at) " +
        "VALUES ('over', 'job', 'owner', 'succeeded', 10, 100)",
    )
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 45))
    expect(schemaVersion(db)).toBe(45)
    expect(db.query("SELECT id, taken_at FROM runs").all()).toEqual([
      { id: "over", taken_at: null },
    ])
    db.close()
  })

  /*
   * 46 (1.6.10; the owner, 2026-12-24: "yes" to an alert once a day for
   * each model whose calls use tokens and have no price).
   */
  test("migration 46: the steps without a price by day, machine, model and payer; what the owner was told of a model there, and of failing calls", () => {
    const db = openStore(tempDb(), MIGRATIONS.slice(0, 46))
    expect(schemaVersion(db)).toBe(46)
    const row = "INSERT INTO unpriced VALUES ('d', 'm', 'x/y', 'a', 1, 5, 9)"
    db.run(row)
    expect(() => db.run(row)).toThrow("UNIQUE")
    const told = "INSERT INTO unpriced_told VALUES ('m', 'x/y', 'd', 'ib_1')"
    db.run(told)
    expect(() => db.run(told)).toThrow("UNIQUE")
    const failing = "INSERT INTO failing_told VALUES ('a', 'x/y', 'd', 'ib_1')"
    db.run(failing)
    expect(() => db.run(failing)).toThrow("UNIQUE")
    db.close()
  })

  /*
   * 47 (1.6.13; the owner, 2026-12-26: "yes", to a run that stays open while
   * a command of its own still runs): how many a run waits for, since when,
   * and that OpenCode restarted meanwhile.
   */
  test("migration 47: what a run waits for, empty for every run there is; one that was told of a compaction is told", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 46))
    // (their sessions and hosts are not this test's subject)
    old.run("PRAGMA foreign_keys = OFF")
    for (const [id, notified, wanted] of [
      ["works", 0, 0],
      ["told", 2, 0],
      ["asked", 0, 1],
    ])
      old.run(
        "INSERT INTO agents (id, session_id, registered_at, last_active, " +
          "compact_notified, compact_wanted) VALUES (?, ?, 1, 1, ?, ?)",
        [id, `ses_${id}`, notified, wanted] as any,
      )
    for (const [id, state] of [
      ["told", "running"],
      ["asked", "running"],
      ["over", "succeeded"],
    ])
      old.run(
        "INSERT INTO runs (id, job, started_by, state, started_at) " +
          "VALUES (?, 'job', 'owner', ?, 10)",
        [id, state] as any,
      )
    old.run(
      "INSERT INTO runs (id, job, started_by, state, started_at) " +
        "VALUES ('works', 'job', 'owner', 'running', 10)",
    )
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 47))
    expect(schemaVersion(db)).toBe(47)
    expect(
      db
        .query(
          "SELECT id, waits, waits_at, waits_lost, compact_since, " +
            "compact_fails, cost_told, cost_cap, compact_state FROM runs " +
            "ORDER BY id",
        )
        .all(),
    ).toEqual(
      [
        ["asked", 1],
        ["over", 0],
        ["told", 1],
        ["works", 0],
      ].map(([id, compact_state]) => ({
        id,
        waits: null,
        waits_at: null,
        waits_lost: null,
        compact_since: null,
        compact_fails: 0,
        cost_told: 0,
        cost_cap: null,
        compact_state,
      })),
    )
    db.close()
  })

  test("migration 48: a run that works as the upgrade comes was told nothing of its time", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 47))
    old.run("PRAGMA foreign_keys = OFF")
    old.run(
      "INSERT INTO runs (id, job, started_by, state, started_at) " +
        "VALUES ('works', 'job', 'owner', 'running', 10)",
    )
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 48))
    expect(schemaVersion(db)).toBe(48)
    expect(db.query("SELECT time_told, time_limit FROM runs").get()).toEqual({
      time_told: 0,
      time_limit: null,
    })
    db.close()
  })

  test("migration 49: what waits is urgent, and nobody waits for an answer", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 48))
    old.run("PRAGMA foreign_keys = OFF")
    old.run(
      "INSERT INTO messages (id, send_id, from_id, to_id, to_spec, body, " +
        "size, created_at) " +
        "VALUES ('m_1', 's_1', 'a:b', 'a:c', 'a:c', 'Hi.', 3, 10)",
    )
    old.run(
      "INSERT INTO queue (kind, agent_id, message_id, created_at) " +
        "VALUES ('message', 'a:c', 'm_1', 10)",
    )
    old.close()
    const db = openStore(path, MIGRATIONS.slice(0, 49))
    expect(schemaVersion(db)).toBe(49)
    expect(
      db
        .query(
          "SELECT body, buffered, answer_by, remind, reminded, " +
            "answer_done, answer_id FROM messages",
        )
        .get(),
    ).toEqual({
      body: "Hi.",
      buffered: 0,
      answer_by: null,
      remind: 0,
      reminded: null,
      answer_done: null,
      answer_id: null,
    })
    expect(db.query("SELECT message_id, later FROM queue").all()).toEqual([
      { message_id: "m_1", later: 0 },
    ])
    db.close()
  })

  test("migration 53: what waits stays as it was: a wake that is ready with what its check said, one whose check works, a message", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 52))
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/work', 'i', 1, 1)",
    )
    old.run(
      "INSERT INTO sessions (id, host_id, created_at, last_seen) " +
        "VALUES ('ses_a', 'm:1', 1, 1)",
    )
    old.run(
      "INSERT INTO agents (id, session_id, description, registered_at, " +
        "last_active) VALUES ('team:a', 'ses_a', '', 1, 1)",
    )
    for (const [kind, wake, cmd, instruction, output] of [
      ["wake", "said", null, "ins_1", 'a "quoted"\nline'],
      ["wake", "silent", null, "ins_2", ""],
      ["wake", "plain", null, null, null],
      ["wake", "works", "./c.sh", "ins_3", null],
      ["message", null, null, null, null],
    ])
      old
        .query(
          "INSERT INTO queue (agent_id, kind, wake, text, check_cmd, " +
            "check_instruction, check_output, created_at) " +
            "VALUES ('team:a', ?, ?, 'Go.', ?, ?, ?, 7)",
        )
        .run(kind!, wake!, cmd!, instruction!, output!)
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBe(53)
    expect(MIGRATIONS.length).toBe(53)
    const rows = db.query("SELECT * FROM queue ORDER BY id").all() as any[]
    // (a check that has answered no longer counts as at work)
    expect(rows.map((r) => r.check_instruction)).toEqual([
      null,
      null,
      null,
      "ins_3",
      null,
    ])
    expect(
      rows.map((r) => [r.wake, r.ready_at, JSON.parse(r.check_outputs)]),
    ).toEqual([
      [
        "said",
        7,
        {
          left: 0,
          runs: [{ at: 7, until: 7, n: 1, text: 'a "quoted"\nline' }],
        },
      ],
      ["silent", 7, null],
      ["plain", 7, null],
      ["works", null, null],
      [null, null, null],
    ])
    expect(db.query("SELECT last_wake_at FROM agents").get()).toEqual({
      last_wake_at: null,
    })
    db.close()
  })

  test("migration 52: no host has said anything of a provider's tools, and it is not known what a run from before was told of them", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 51))
    old.run(
      "INSERT INTO runs (id, job, started_by, state, started_at) " +
        "VALUES ('works', 'job', 'owner', 'running', 10)",
    )
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/work', 'i', 1, 1)",
    )
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.query("SELECT bare FROM runs").get()).toEqual({ bare: null })
    expect(db.query("SELECT tool_providers FROM hosts").all()).toEqual([
      { tool_providers: null },
    ])
    db.close()
  })

  test("migration 51: a run from before has no error text; one may be kept", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 50))
    old.run(
      "INSERT INTO runs (id, job, started_by, state, reason, started_at) " +
        "VALUES ('failed', 'job', 'owner', 'failed', 'time limit (1h)', 10)",
    )
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.query("SELECT reason, error_message FROM runs").get()).toEqual({
      reason: "time limit (1h)",
      error_message: null,
    })
    db.run("UPDATE runs SET error_message = 'slow down' WHERE id = 'failed'")
    expect(db.query("SELECT error_message FROM runs").get()).toEqual({
      error_message: "slow down",
    })
    db.close()
  })

  test("migration 50: the runs from before are of no batch; a batch goes with its list", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 49))
    old.run(
      "INSERT INTO runs (id, job, started_by, state, started_at) " +
        "VALUES ('works', 'job', 'owner', 'running', 10)",
    )
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.query("SELECT batch, batch_n FROM runs").get()).toEqual({
      batch: null,
      batch_n: null,
    })
    db.run(
      "INSERT INTO batches (id, job, started_by, how, total, created_at) " +
        "VALUES ('b_1', 'job', 'owner', 'owner', 1, 10)",
    )
    db.run("INSERT INTO batch_runs (batch, n, text) VALUES ('b_1', 1, 'x')")
    expect(() => db.run("UPDATE batches SET state = 'what'")).toThrow()
    db.run("DELETE FROM batches")
    expect(db.query("SELECT COUNT(*) AS n FROM batch_runs").get()).toEqual({
      n: 0,
    })
    db.close()
  })

  test("who wrote to whom, as the Graph tab asks it, is read from that index alone: no message's text is read, and nothing is sorted", () => {
    const plan = (db: ReturnType<typeof openStore>) =>
      (
        db.query(`EXPLAIN QUERY PLAN ${PAIRS_SQL}`).all(0) as {
          detail: string
        }[]
      ).map((step) => step.detail)
    const db = openStore(tempDb())
    expect(plan(db)).toEqual([
      "SCAN messages USING COVERING INDEX messages_from",
    ])
    db.close()
    // as it was before the index: every message, then a sort
    const old = openStore(tempDb(), MIGRATIONS.slice(0, 35))
    expect(plan(old)).toEqual(["SCAN messages", "USE TEMP B-TREE FOR GROUP BY"])
    old.close()
  })

  test("migration 32 adds the links and their outbox; a message may be processed via link; every message stays", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 31))
    const insert =
      "INSERT INTO messages (id, send_id, from_id, to_id, to_spec, subject, " +
      "reply_to, body, size, state, created_at, processed_at, " +
      "processed_via, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    old.run(insert, [
      "m_1",
      "s_1",
      "a:b",
      "owner",
      "owner",
      "done",
      null,
      "text",
      4,
      "processed",
      10,
      20,
      "inbox",
      1,
    ])
    old.run(insert, [
      "m_2",
      "s_2",
      "a:b",
      "c:d",
      "c:*",
      "",
      "m_1",
      "more",
      4,
      "queued",
      11,
      null,
      null,
      0,
    ])
    expect(() =>
      old.run("UPDATE messages SET processed_via = 'link' WHERE id = 'm_2'"),
    ).toThrow()
    expect(schemaVersion(old)).toBe(31)
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(32)
    expect(db.query("SELECT * FROM messages ORDER BY id").all()).toMatchObject([
      {
        id: "m_1",
        send_id: "s_1",
        from_id: "a:b",
        to_id: "owner",
        to_spec: "owner",
        subject: "done",
        reply_to: null,
        body: "text",
        mime: null,
        size: 4,
        state: "processed",
        created_at: 10,
        processed_at: 20,
        processed_via: "inbox",
        report: 1,
      },
      {
        id: "m_2",
        send_id: "s_2",
        from_id: "a:b",
        to_id: "c:d",
        to_spec: "c:*",
        subject: "",
        reply_to: "m_1",
        body: "more",
        mime: null,
        size: 4,
        state: "queued",
        created_at: 11,
        processed_at: null,
        processed_via: null,
        report: 0,
      },
    ])
    // handed to another server
    db.run(
      "UPDATE messages SET state = 'processed', processed_via = 'link' " +
        "WHERE id = 'm_2'",
    )
    expect(() =>
      db.run("UPDATE messages SET processed_via = 'mail' WHERE id = 'm_2'"),
    ).toThrow()
    // the indexes came back with the table (messages_from is schema
    // 36's, for the Graph tab; messages_answer is schema 49's)
    expect(
      (
        db
          .query(
            "SELECT name FROM sqlite_master WHERE type = 'index' " +
              "AND tbl_name = 'messages' AND name NOT LIKE 'sqlite_%' " +
              "ORDER BY name",
          )
          .all() as { name: string }[]
      ).map((r) => r.name),
    ).toEqual([
      "messages_answer",
      "messages_at",
      "messages_from",
      "messages_to",
    ])
    // a link: the other server's ID, its URL, the token's hash, how the
    // last tries went; one per server
    db.run(
      "INSERT INTO links (server, url, token_hash, created_at) " +
        "VALUES ('lab', 'http://lab:4848', 'abc', 5)",
    )
    expect(db.query("SELECT * FROM links").all()).toEqual([
      {
        server: "lab",
        url: "http://lab:4848",
        token_hash: "abc",
        created_at: 5,
        contact_at: null,
        error: null,
        error_at: null,
        failures: 0,
        retry_at: null,
      },
    ])
    expect(() =>
      db.run(
        "INSERT INTO links (server, url, token_hash, created_at) " +
          "VALUES ('lab', 'http://x', 'd', 6)",
      ),
    ).toThrow()
    // a run says the model and effort it started with (the owner,
    // 2026-11-28: "also, display model/effort in runs table"); nothing is
    // known of the runs from before
    db.run(
      "INSERT INTO runs (id, job, started_by, state, started_at, model, " +
        "variant) VALUES ('mail:1', 'mail', 'owner', 'running', 1, " +
        "'fake/main', 'high')",
    )
    db.run(
      "INSERT INTO runs (id, job, started_by, state, started_at) " +
        "VALUES ('mail:0', 'mail', 'owner', 'succeeded', 0)",
    )
    expect(
      db.query("SELECT id, model, variant FROM runs ORDER BY id").all(),
    ).toEqual([
      { id: "mail:0", model: null, variant: null },
      { id: "mail:1", model: "fake/main", variant: "high" },
    ])
    // a copy that waits for a server: one row per message
    db.run(
      "INSERT INTO link_outbox (message_id, server, created_at, expires_at) " +
        "VALUES ('m_2', 'lab', 11, 99)",
    )
    expect(() =>
      db.run(
        "INSERT INTO link_outbox (message_id, server, created_at, " +
          "expires_at) VALUES ('m_2', 'lab', 12, 99)",
      ),
    ).toThrow()
    db.close()
  })

  test("migration 31 adds the costs by kind and by cause; no old session waits for a first step", () => {
    const path = tempDb()
    const old = openStore(path, MIGRATIONS.slice(0, 30))
    old.run(
      "INSERT INTO hosts (id, machine, directory, instance, first_seen, " +
        "last_seen) VALUES ('m:1', 'm', '/w', 'i', 1, 1)",
    )
    for (const [id, busy] of [
      ["ses_busy", 1],
      ["ses_idle", 0],
    ] as const)
      old.run(
        "INSERT INTO sessions (id, host_id, created_at, last_seen, busy, " +
          "turn_event_at) VALUES (?, 'm:1', 1, 1, ?, 5)",
        [id, busy],
      )
    old.run(
      "INSERT INTO agents (id, session_id, registered_at, last_active, " +
        "model) VALUES ('a:b', 'ses_busy', 1, 1, 'claude-agent/fable')",
    )
    old.run(
      "INSERT INTO wake_stats (agent_id, name, day, due, turns, usd, steps) " +
        "VALUES ('a:b', 'hourly', '2026-11-26', 3, 2, 1.5, 9)",
    )
    old.run(
      "INSERT INTO turn_work (session_id, ref, cause, at) " +
        "VALUES ('ses_busy', 'ses_kid', 'msg_1', 1)",
    )
    expect(schemaVersion(old)).toBe(30)
    old.close()
    const db = openStore(path)
    expect(schemaVersion(db)).toBeGreaterThanOrEqual(31)
    expect(
      db
        .query(
          "SELECT id, turn_kind, turn_steps, turn_event_at, " +
            "turn_event_kind FROM sessions ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        id: "ses_busy",
        turn_kind: null,
        turn_steps: 1,
        turn_event_at: 5,
        turn_event_kind: null,
      },
      {
        id: "ses_idle",
        turn_kind: null,
        turn_steps: 1,
        turn_event_at: 5,
        turn_event_kind: null,
      },
    ])
    expect(db.query("SELECT usd, reload_usd FROM wake_stats").all()).toEqual([
      { usd: 1.5, reload_usd: 0 },
    ])
    expect(db.query("SELECT ref, cause, kind FROM turn_work").all()).toEqual([
      { ref: "ses_kid", cause: "msg_1", kind: null },
    ])
    expect(
      db
        .query("SELECT model, answered_model, requested_model FROM agents")
        .all(),
    ).toEqual([
      {
        model: "claude-agent/fable",
        answered_model: null,
        requested_model: null,
      },
    ])
    expect(db.query("SELECT COUNT(*) AS n FROM cost_parts").get()).toEqual({
      n: 0,
    })
    // one row per agent, day, cause and own-or-Subagent
    db.run(
      "INSERT INTO cost_parts (agent_id, day, cause, sub, usd) " +
        "VALUES ('a:b', '', 'wake', 0, 1)",
    )
    expect(() =>
      db.run(
        "INSERT INTO cost_parts (agent_id, day, cause, sub, usd) " +
          "VALUES ('a:b', '', 'wake', 0, 1)",
      ),
    ).toThrow()
    db.close()
  })

  test("a failing migration leaves the database at the version before it", () => {
    const path = tempDb()
    openStore(path, ["CREATE TABLE t (a TEXT)"]).close()
    expect(() =>
      openStore(path, [
        "CREATE TABLE t (a TEXT)",
        "CREATE TABLE u (b TEXT); THIS IS NOT SQL",
      ]),
    ).toThrow()
    const db = openStore(path, ["CREATE TABLE t (a TEXT)"])
    expect(schemaVersion(db)).toBe(1)
    const tables = (
      db
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as any[]
    ).map((r) => r.name)
    expect(tables).not.toContain("u")
    db.close()
  })

  test("foreign keys are enforced: an agent needs a known session", () => {
    const db = openStore(tempDb())
    expect(() =>
      db.run(
        "INSERT INTO agents " +
          "(id, session_id, description, registered_at, last_active) " +
          "VALUES ('a', 'ses_x', '', 1, 1)",
      ),
    ).toThrow()
    db.close()
  })
})
