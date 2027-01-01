/*
 * Settings in two groups (1.3.0; the owner, 2026-11-29: "separate settings
 * into groups - for the server and for agents ... and prefix each one with
 * server., agent., etc."; "add a server setting "server.active_threshold"
 * ... 24h by default", then "lets make it 3h"). Every setting's name has
 * its group in front; the agents' settings have a topic each and stand in
 * the topics' order; an old name is refused with the new one.
 */
import { describe, expect, test } from "bun:test"
import {
  builtinDefaults,
  currentKey,
  normalizeLayers,
  normalizeSetting,
  resolveSettings,
  SETTINGS,
  TOPICS,
} from "@autocode/shared"

const NAMES = [
  "agent.min_interval",
  "agent.max_tool_wait",
  "agent.buffer_every",
  "agent.buffer_from",
  "agent.question_mode",
  "agent.auto_answer_text",
  "agent.permission_mode",
  "agent.approval_mode",
  "agent.wake_mode",
  "agent.job_mode",
  "agent.check_timeout",
  "agent.check_timeout_max",
  "agent.check_output",
  "agent.run_stop_after",
  // 1.6.7 (the owner, 2026-12-23): how long a failed run's session is kept
  "agent.run_keep_failed",
  "agent.compact_at",
  "agent.expire_after",
  "agent.daily_usd",
  "agent.cap_warn",
  "agent.retry_interval",
  "agent.retry_attempts",
  "agent.filter_recovery",
  // 1.6.0 (the owner, 2026-12-19): a context that is too long
  "agent.overflow_recovery",
  // 1.5.2 (the owner, 2026-12-13): the effort's way back
  "agent.effort_return",
  // 1.5.0 (the owner, 2026-12-12): the model fallback
  "agent.fallback",
  "agent.fallback_after",
  // 1.10.0 (the owner, 2026-12-31): a short rate limit waits
  "agent.rate_limit_wait",
  // 1.5.4 (the owner, 2026-12-18): a failure OpenCode cannot name counts
  "agent.fallback_unknown",
  "agent.fallback_return",
  "server.timezone",
  "server.listen",
  "server.history_days",
  // 1.6.10 (the owner, 2026-12-24): a model without a price is told of
  "server.free_models",
  "server.host_expire_after",
  "server.report_close_after",
  "server.active_threshold",
]

describe("the settings' names and groups", () => {
  test("every name has its group in front, and the group is its scope", () => {
    expect(Object.keys(SETTINGS)).toEqual(NAMES)
    for (const [key, def] of Object.entries(SETTINGS))
      expect(key.startsWith(`${def.scope}.`), key).toBe(true)
    expect(
      Object.values(SETTINGS).filter((d) => d.scope === "agent").length,
      // 24 since 1.6.0: agent.overflow_recovery; 25 since 1.6.6:
      // agent.run_stop_after; 26 since 1.6.7: agent.run_keep_failed; 28
      // since 1.7.0: agent.buffer_every, agent.buffer_from; 29 since
      // 1.10.0: agent.rate_limit_wait
    ).toBe(29)
  })

  test("the agents' settings have a topic each, in the topics' order; the server's have none", () => {
    expect([...TOPICS]).toEqual([
      "Delivery",
      "Asks",
      "Wakes and Jobs",
      "Session",
      "Costs",
      "Retries",
      "Model Fallback",
    ])
    const of = (topic: string) =>
      Object.entries(SETTINGS)
        .filter(([, d]) => d.topic === topic)
        .map(([key]) => key)
    expect(of("Delivery")).toEqual([
      "agent.min_interval",
      "agent.max_tool_wait",
      "agent.buffer_every",
      "agent.buffer_from",
    ])
    expect(of("Asks")).toEqual([
      "agent.question_mode",
      "agent.auto_answer_text",
      "agent.permission_mode",
      "agent.approval_mode",
    ])
    expect(of("Wakes and Jobs")).toEqual([
      "agent.wake_mode",
      "agent.job_mode",
      "agent.check_timeout",
      "agent.check_timeout_max",
      "agent.check_output",
      // 1.6.6: a finished run's last turn
      "agent.run_stop_after",
      "agent.run_keep_failed",
    ])
    expect(of("Session")).toEqual(["agent.compact_at", "agent.expire_after"])
    expect(of("Costs")).toEqual(["agent.daily_usd", "agent.cap_warn"])
    expect(of("Retries")).toEqual([
      "agent.retry_interval",
      "agent.retry_attempts",
      "agent.filter_recovery",
      "agent.overflow_recovery",
      "agent.effort_return",
    ])
    // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6"): a compaction
    // and a retry by default
    expect(SETTINGS["agent.overflow_recovery"]).toMatchObject({
      kind: "enum",
      scope: "agent",
      default: "compact",
      values: ["compact", "off"],
    })
    expect(() => normalizeSetting("agent.overflow_recovery", "retry")).toThrow()
    expect(of("Model Fallback")).toEqual([
      "agent.fallback",
      "agent.fallback_after",
      "agent.rate_limit_wait",
      "agent.fallback_unknown",
      "agent.fallback_return",
    ])
    // 1.5.4 (the owner, 2026-12-18: "if the error persist, switch to
    // another model (add setting for that)"): on by default
    expect(SETTINGS["agent.fallback_unknown"]).toMatchObject({
      kind: "enum",
      scope: "agent",
      default: "on",
      values: ["on", "off"],
    })
    expect(() => normalizeSetting("agent.fallback_unknown", "yes")).toThrow()
    // on by default (an empty table changes nothing), after three failed
    // turns in a row, home again after half an hour (0: never by itself)
    expect(SETTINGS["agent.fallback"]).toMatchObject({
      kind: "enum",
      default: "on",
      values: ["on", "off"],
    })
    expect(SETTINGS["agent.fallback_after"]).toMatchObject({
      kind: "int",
      default: 3,
      min: 1,
    })
    expect(SETTINGS["agent.fallback_return"]).toMatchObject({
      kind: "duration",
      default: "30m",
    })
    expect(normalizeSetting("agent.fallback_return", 0)).toBe("0s")
    expect(() => normalizeSetting("agent.fallback_after", 0)).toThrow()
    expect(() => normalizeSetting("agent.fallback", "maybe")).toThrow()
    // in the topics' order, with no topic twice
    const seen = Object.values(SETTINGS)
      .filter((d) => d.scope === "agent")
      .map((d) => d.topic)
    expect([...new Set(seen)]).toEqual([...TOPICS])
    const order: readonly string[] = TOPICS
    const at = seen.map((topic) => order.indexOf(topic ?? ""))
    expect(at).toEqual([...at].sort((a, b) => a - b))
    for (const def of Object.values(SETTINGS))
      if (def.scope === "server") expect(def.topic).toBeUndefined()
  })

  test("server.active_threshold: a duration, three hours by default; 0 is every agent", () => {
    const def = SETTINGS["server.active_threshold"]!
    expect(def).toMatchObject({ kind: "duration", scope: "server" })
    expect(def.help).toBe(
      "an agent counts as active this long after its last activity " +
        "(0: every agent does)",
    )
    expect(builtinDefaults()["server.active_threshold"]).toBe("3h")
    const set = (value: unknown) =>
      normalizeSetting("server.active_threshold", value)
    expect(set("90s")).toBe("1m30s")
    expect(set("30m")).toBe("30m")
    expect(set("24h")).toBe("1d")
    expect(set("7d")).toBe("7d")
    expect(set("1h30m")).toBe("1h30m")
    expect(set("0")).toBe("0s")
    expect(() => set("soon")).toThrow(
      "server.active_threshold: expected a duration like 90s, 5m or 1h30m " +
        '(got "soon")',
    )
    // the server's alone: not for a pattern, not for one agent
    expect(() =>
      normalizeLayers({
        server: {},
        rules: [
          { match: "team:*", settings: { "server.active_threshold": "1h" } },
        ],
        agents: {},
      }),
    ).toThrow(
      "server.active_threshold: is the server's and cannot be set for a " +
        "pattern",
    )
    expect(() =>
      normalizeLayers({
        server: {},
        rules: [],
        agents: { "team:a": { "server.timezone": "UTC" } },
      }),
    ).toThrow("server.timezone: is the server's and cannot be set for an agent")
  })
})

// The review before 1.3.0: the rename had made the verb in one help text a
// setting's name ("to server.listen on").
test("no help text names a setting where it means a word", () => {
  expect(SETTINGS["server.listen"]!.help).toBe(
    "addresses and port to listen on (used at start)",
  )
  for (const [key, def] of Object.entries(SETTINGS))
    expect(def.help, key).not.toMatch(/\b(agent|server)\.[a-z_]+ (on|to)\b/)
})

describe("a name from before 1.3.0", () => {
  test("is refused with its new name, never taken as a second one", () => {
    expect(() => normalizeSetting("daily_usd", 20)).toThrow(
      'daily_usd: is now "agent.daily_usd" (renamed in 1.3.0)',
    )
    expect(() => normalizeSetting("timezone", "UTC")).toThrow(
      'timezone: is now "server.timezone" (renamed in 1.3.0)',
    )
    expect(() =>
      normalizeLayers({
        server: { min_interval: "5m" },
        rules: [],
        agents: {},
      }),
    ).toThrow('min_interval: is now "agent.min_interval" (renamed in 1.3.0)')
    expect(() =>
      normalizeLayers({
        server: {},
        rules: [{ match: "team:*", settings: { job_mode: "allow" } }],
        agents: {},
      }),
    ).toThrow('job_mode: is now "agent.job_mode" (renamed in 1.3.0)')
    // one that never was a setting is no setting, as before
    expect(() => normalizeSetting("no_such", 1)).toThrow(
      "no_such: no such setting",
    )
    // a group in front of a name of the other group is no setting either
    expect(() => normalizeSetting("server.daily_usd", 1)).toThrow(
      "server.daily_usd: no such setting",
    )
  })

  test("every old name has its new one; a new name is itself", () => {
    // the settings that came with the groups, or later, had no other name
    const LATER = [
      "server.active_threshold",
      "agent.fallback",
      "agent.fallback_after",
      "agent.rate_limit_wait",
      "agent.fallback_unknown",
      "agent.fallback_return",
      "agent.effort_return",
      "agent.overflow_recovery",
      "agent.run_stop_after",
      "agent.run_keep_failed",
      "server.free_models",
      "agent.buffer_every",
      "agent.buffer_from",
    ]
    for (const name of NAMES) {
      const old = name.slice(name.indexOf(".") + 1)
      expect(currentKey(old)).toBe(LATER.includes(name) ? old : name)
      expect(currentKey(name)).toBe(name)
    }
    expect(currentKey("active_threshold")).toBe("active_threshold")
    expect(currentKey("no_such")).toBe("no_such")
    expect(currentKey("toString")).toBe("toString")
  })
})

describe("where a value comes from", () => {
  test("the value for every agent is called all agents, not server", () => {
    const layers = normalizeLayers({
      server: { "agent.daily_usd": 300, "server.history_days": 60 },
      rules: [{ match: "team:*", settings: { "agent.job_mode": "allow" } }],
      agents: { "team:a": { "agent.cap_warn": "50%" } },
    })
    const { values, sources } = resolveSettings(layers, "team:a")
    expect(values["agent.daily_usd"]).toBe(300)
    expect(sources["agent.daily_usd"]).toBe("all agents")
    expect(sources["agent.job_mode"]).toBe("rule 1 (team:*)")
    expect(sources["agent.cap_warn"]).toBe("agent")
    expect(sources["agent.min_interval"]).toBe("default")
    // a setting of the server is set in one place only
    expect(sources["server.history_days"]).toBe("server")
    expect(sources["server.timezone"]).toBe("default")
  })
})
