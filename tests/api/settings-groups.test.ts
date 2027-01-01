/*
 * Settings in two groups, over the API (1.3.0; the owner, 2026-11-29:
 * "separate settings into groups - for the server and for agents ... and
 * prefix each one with server., agent., etc."). The names carry their
 * group; a name from before is refused with its new one, also when it is
 * cleared; the schema says each agent setting's topic; an agent reads its
 * values under the new names, and a plugin from before 1.3.0 still finds
 * the five it reads under their old ones.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  call,
  hello,
  registered,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)

beforeEach(async () => {
  t = await testServer()
})
afterEach(() => t.stop())

describe("the settings' names over the API", () => {
  test("GET /v1/settings: every name with its group, the agents' with a topic, the threshold with its default", async () => {
    const view = (await owner("GET", "/v1/settings")).body
    const names = Object.keys(view.schema)
    // 27 since 1.5.0: the model fallback's three; 28 since 1.5.2: the
    // effort's way back; 29 since 1.5.4: agent.fallback_unknown; 30
    // since 1.6.0: agent.overflow_recovery; 31 since 1.6.6:
    // agent.run_stop_after; 32 since 1.6.7: agent.run_keep_failed; 33
    // since 1.6.10: server.free_models; 35 since 1.7.0: the buffer's two;
    // 36 since 1.10.0: agent.rate_limit_wait
    expect(names.length).toBe(36)
    expect(view.schema["agent.run_keep_failed"]).toMatchObject({
      scope: "agent",
      topic: "Wakes and Jobs",
      default: "1d",
      values: ["forever"],
    })
    expect(view.schema["agent.run_stop_after"]).toMatchObject({
      scope: "agent",
      topic: "Wakes and Jobs",
      default: "1m",
    })
    expect(view.schema["agent.overflow_recovery"]).toMatchObject({
      scope: "agent",
      topic: "Retries",
      default: "compact",
    })
    expect(view.schema["agent.fallback_unknown"]).toMatchObject({
      scope: "agent",
      topic: "Model Fallback",
      default: "on",
    })
    expect(view.schema["agent.effort_return"]).toMatchObject({
      scope: "agent",
      topic: "Retries",
      default: "10m",
    })
    expect(view.schema["agent.fallback_after"]).toMatchObject({
      scope: "agent",
      topic: "Model Fallback",
      default: 3,
    })
    expect(names.every((n) => /^(agent|server)\.[a-z_]+$/.test(n))).toBe(true)
    expect(view.schema["agent.daily_usd"]).toMatchObject({
      scope: "agent",
      topic: "Costs",
    })
    expect(view.schema["server.active_threshold"]).toEqual({
      kind: "duration",
      scope: "server",
      default: "3h",
      help:
        "an agent counts as active this long after its last activity " +
        "(0: every agent does)",
    })
    expect(view.defaults["server.active_threshold"]).toBe("3h")
    expect(view.defaults["agent.min_interval"]).toBe("1m")
    expect(view.defaults.min_interval).toBeUndefined()
  })

  test("a name from before 1.3.0 is refused with its new one: set, set for a pattern, set for an agent, cleared", async () => {
    const refused = async (body: unknown, message: string) => {
      const res = await owner("PATCH", "/v1/settings", body)
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(res.body.error).toMatchObject({ code: "bad_setting", message })
    }
    await refused(
      { server: { daily_usd: 20 } },
      'daily_usd: is now "agent.daily_usd" (renamed in 1.3.0)',
    )
    await refused(
      { server: { timezone: "UTC" } },
      'timezone: is now "server.timezone" (renamed in 1.3.0)',
    )
    await refused(
      { rules: [{ match: "team:*", settings: { job_mode: "allow" } }] },
      'job_mode: is now "agent.job_mode" (renamed in 1.3.0)',
    )
    await refused(
      { agents: { "team:a": { compact_at: "off" } } },
      'compact_at: is now "agent.compact_at" (renamed in 1.3.0)',
    )
    // clearing one by its old name would silently do nothing
    await refused(
      { server: { daily_usd: null } },
      'daily_usd: is now "agent.daily_usd" (renamed in 1.3.0)',
    )
    await refused(
      { agents: { "team:a": { compact_at: null } } },
      'compact_at: is now "agent.compact_at" (renamed in 1.3.0)',
    )
    // nothing of it was stored
    const view = (await owner("GET", "/v1/settings")).body
    expect(view.server).toEqual({})
    expect(view.rules).toEqual([])
    expect(view.agents).toEqual({})
    // the new names are taken
    const ok = await owner("PATCH", "/v1/settings", {
      server: { "agent.daily_usd": 20, "server.timezone": "UTC" },
      rules: [{ match: "team:*", settings: { "agent.job_mode": "allow" } }],
      agents: { "team:a": { "agent.compact_at": "off" } },
    })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(ok.body.server).toEqual({
      "agent.daily_usd": 20,
      "server.timezone": "UTC",
    })
    const resolved = (await owner("GET", "/v1/settings?agent=team:a")).body
    expect(resolved.values["agent.daily_usd"]).toBe(20)
    expect(resolved.sources["agent.daily_usd"]).toBe("all agents")
    expect(resolved.sources["agent.job_mode"]).toBe("rule 1 (team:*)")
    expect(resolved.sources["agent.compact_at"]).toBe("agent")
    expect(resolved.sources["server.timezone"]).toBe("server")
  })
})

describe("a stored name from before 1.3.0 that the migration missed", () => {
  // a database edited by hand: spaces around the colon, which the
  // migration's replace does not find
  test("reads as its new one, blocks no change and is written anew", async () => {
    const put = (scope: string, key: string, value: string) =>
      t.server.db
        .query("INSERT INTO settings (scope, key, value) VALUES (?, ?, ?)")
        .run(scope, key, value)
    put("server", "daily_usd", "5")
    put("server", "history_days", "60")
    put(
      "rules",
      "",
      '[{"match" : "team:*", "settings" : {"job_mode" : "allow"}}]',
    )
    put("agent", "team:a", '{"compact_at" : "off", "agent.cap_warn" : "80%"}')
    const view = (await owner("GET", "/v1/settings")).body
    expect(view.server).toEqual({
      "agent.daily_usd": 5,
      "server.history_days": 60,
    })
    expect(view.rules).toEqual([
      { match: "team:*", settings: { "agent.job_mode": "allow" } },
    ])
    expect(view.agents).toEqual({
      "team:a": { "agent.compact_at": "off", "agent.cap_warn": "80%" },
    })
    const resolved = (await owner("GET", "/v1/settings?agent=team:a")).body
    expect(resolved.values["agent.daily_usd"]).toBe(5)
    expect(resolved.sources["agent.daily_usd"]).toBe("all agents")
    expect(resolved.values["agent.job_mode"]).toBe("allow")
    expect(resolved.values["agent.compact_at"]).toBe("off")
    // the next change goes through and writes the new names
    const ok = await owner("PATCH", "/v1/settings", {
      server: { "agent.max_tool_wait": "2m" },
    })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    const rows = t.server.db
      .query("SELECT scope, key, value FROM settings ORDER BY scope, key")
      .all() as { scope: string; key: string; value: string }[]
    expect(rows.map((r) => [r.scope, r.key, JSON.parse(r.value)])).toEqual([
      [
        "agent",
        "team:a",
        { "agent.compact_at": "off", "agent.cap_warn": "80%" },
      ],
      [
        "rules",
        "",
        [{ match: "team:*", settings: { "agent.job_mode": "allow" } }],
      ],
      ["server", "agent.daily_usd", 5],
      ["server", "agent.max_tool_wait", "2m"],
      ["server", "server.history_days", 60],
    ])
  })
})

describe("what an agent reads of its settings", () => {
  const FIVE = [
    "min_interval",
    "max_tool_wait",
    "retry_interval",
    "retry_attempts",
    "wake_mode",
  ]
  const me = async (plugin: string, session: string) => {
    const host = `m${session.length}:1`
    await hello(t, host, { plugin: { version: plugin } })
    const token = await registered(t, host, session, `team:${session}`)
    return (await call(t.url, token, "GET", "/v1/me")).body.settings
  }

  test("a plugin of 1.3.0 gets them under the new names only", async () => {
    const settings = await me("1.3.0-build110", "ses_new")
    expect(Object.keys(settings).sort()).toEqual(
      FIVE.map((k) => `agent.${k}`).sort(),
    )
    expect(settings["agent.max_tool_wait"]).toBe("5m")
    expect(settings["agent.wake_mode"]).toBe("allow")
    expect(await me("1.4.0-dev", "ses_newer")).toEqual(settings)
    expect(await me("2.0.0", "ses_newest")).toEqual(settings)
  })

  test("a plugin from before 1.3.0 finds them under their old names too, so its tools keep working", async () => {
    for (const [plugin, session] of [
      ["1.2.3-build109", "ses_a"],
      ["1.1.4-build104", "ses_ab"],
      ["", "ses_abc"],
    ] as const) {
      const settings = await me(plugin, session)
      expect(Object.keys(settings).sort(), plugin).toEqual(
        [...FIVE, ...FIVE.map((k) => `agent.${k}`)].sort(),
      )
      expect(settings.max_tool_wait).toBe("5m")
      expect(settings["agent.max_tool_wait"]).toBe("5m")
      expect(settings.wake_mode).toBe("allow")
    }
  })
})
