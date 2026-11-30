/*
 * Settings: the built-in defaults, each key's checks and normalized form, the
 * listen value, and how an agent's values resolve (its own, then the first
 * matching rule, then the server's, then the built-in default).
 */
import { describe, expect, test } from "bun:test"
import {
  builtinDefaults,
  compactFor,
  currentValue,
  normalizeLayers,
  normalizeSetting,
  parseListen,
  resolveSettings,
  SETTINGS,
  type SettingsLayers,
} from "@autocode/shared"

describe("settings", () => {
  test("the built-in defaults are the spec's", () => {
    const d = builtinDefaults()
    expect(d["agent.min_interval"]).toBe("1m")
    // Phase 1: no inline_limit (messages come whole)
    expect(d).not.toHaveProperty("inline_limit")
    expect(d["agent.question_mode"]).toBe("ask")
    expect(d["agent.auto_answer_text"]).toBe(
      "Act according to your best judgement " +
        "and safe practices to achieve my goals.",
    )
    expect(d["agent.permission_mode"]).toBe("ask")
    expect(d["agent.approval_mode"]).toBe("ask")
    // jobs set by agents: an approval of the owner first (the owner,
    // 2026-11-09, rc2)
    expect(d["agent.job_mode"]).toBe("ask")
    // periodic wakes set by agents: at once, as before (1.1.0-rc5); the
    // value is called allow since 1.1.0-rc6
    expect(d["agent.wake_mode"]).toBe("allow")
    expect(d["agent.compact_at"]).toBe("50% max 500000")
    expect(d["agent.check_timeout"]).toBe("60s")
    expect(d["agent.check_output"]).toBe(2000)
    expect(d["agent.max_tool_wait"]).toBe("5m")
    expect(d["agent.daily_usd"]).toBe("off")
    expect(d["agent.cap_warn"]).toBe("90%")
    // tier 0b3 (the owner, 2026-11-04): every minute, no limit
    expect(d["agent.retry_interval"]).toBe("1m")
    expect(d["agent.retry_attempts"]).toBe(0)
    expect("retry" in d).toBe(false)
    expect(d["agent.expire_after"]).toBe("14d")
    expect(d["server.history_days"]).toBe(30)
    expect(typeof d["server.timezone"]).toBe("string")
    // the owner, 2026-11-07: no tools setting, one cap (agent.daily_usd), jobs
    // without keep_failed, and no restart setting
    for (const gone of [
      "tools",
      "total_usd",
      "keep_failed",
      "restart_opencode",
    ])
      expect(gone in d, gone).toBe(false)
    expect(d["server.listen"]).toBe("localhost,tailscale:4848")
  })

  // 1.1.0-rc7: one provider charges about double for one model above a
  // context size; that line is the model's, not the agent's.
  test("agent.compact_at takes thresholds for models after its default", () => {
    const set = "50% max 500000, */gpt-6.2-*=250000, x/*=off"
    expect(
      normalizeSetting(
        "agent.compact_at",
        " 50% max 500000 ,  */gpt-6.2-* = 250000,x/*=off ",
      ),
    ).toBe(set)
    expect(normalizeSetting("agent.compact_at", "300000, a/b=40%")).toBe(
      "300000, a/b=40%",
    )
    expect(
      normalizeSetting("agent.compact_at", "off, a/b:c@d+e_f.g=20000"),
    ).toBe("off, a/b:c@d+e_f.g=20000")
    // a plain value is stored as it always was
    expect(normalizeSetting("agent.compact_at", "300000")).toBe(300000)
    expect(normalizeSetting("agent.compact_at", "50% max 500000")).toBe(
      "50% max 500000",
    )
    const many = Array.from({ length: 21 }, (_, i) => `m/${i}=20000`)
    for (const bad of [
      // no default; no pattern; a space or a comma's rest; too few tokens
      "a/b=250000",
      "50%, =250000",
      "50%, a b=250000",
      "50%, a/b=5",
      "50%, a/b",
      "50%, a/b=250000=1",
      "50%,",
      "50%, a/b=120%",
      "50%, a$b=250000",
      `50%, ${"x".repeat(201)}=250000`,
      `50%, ${many.join(", ")}`,
    ])
      expect(() => normalizeSetting("agent.compact_at", bad)).toThrow()
    // the refusal says which entry
    expect(() => normalizeSetting("agent.compact_at", "50%, a/b=5")).toThrow(
      "a/b",
    )
    // which value holds for a model: the first entry that matches, the
    // whole ID, case-sensitive; else the default
    expect(compactFor(set, "hub/openai/gpt-6.2-astra")).toBe(250000)
    expect(compactFor(set, "x/y")).toBe("off")
    expect(compactFor(set, "hub/claude")).toBe("50% max 500000")
    expect(compactFor(set, null)).toBe("50% max 500000")
    expect(compactFor(300000, "any/model")).toBe(300000)
    expect(compactFor("off", "any/model")).toBe("off")
    expect(compactFor("50%, a/*=100000, a/b=200000", "a/b")).toBe(100000)
    expect(compactFor("50%, A/b=100000", "a/b")).toBe("50%")
    expect(compactFor("50%, gpt=100000", "x/gpt-6")).toBe("50%")
    expect(compactFor("50%, a/b=40% max 90000", "a/b")).toBe("40% max 90000")
    // a stored value that is none of these reads as its default part
    expect(compactFor("50%, broken", "a/b")).toBe("50%")
    // and an entry whose value is none of the forms (a store edited by
    // hand) does not hold: the default does, and compaction stays on
    for (const bad of ["broken", "5", "120%", "", "50% max", "-1"])
      expect(compactFor(`50%, a/b=${bad}, a/*=20000`, "a/b"), bad).toBe("50%")
  })

  test("values are checked and normalized per key", () => {
    expect(normalizeSetting("agent.min_interval", "90s")).toBe("1m30s")
    expect(normalizeSetting("agent.check_output", "2048")).toBe(2048)
    expect(normalizeSetting("agent.question_mode", "auto_answer")).toBe(
      "auto_answer",
    )
    expect(normalizeSetting("agent.daily_usd", 12.5)).toBe(12.5)
    expect(normalizeSetting("agent.daily_usd", "off")).toBe("off")
    expect(normalizeSetting("agent.cap_warn", "80%")).toBe("80%")
    expect(normalizeSetting("agent.compact_at", "off")).toBe("off")
    expect(normalizeSetting("agent.compact_at", "200000")).toBe(200000)
    expect(normalizeSetting("agent.compact_at", "40%")).toBe("40%")
    expect(normalizeSetting("server.timezone", "America/Los_Angeles")).toBe(
      "America/Los_Angeles",
    )
    expect(normalizeSetting("agent.retry_interval", "90s")).toBe("1m30s")
    expect(normalizeSetting("agent.retry_attempts", "5")).toBe(5)
    expect(normalizeSetting("agent.retry_attempts", 0)).toBe(0)
  })

  test("bad values and unknown keys are refused with the key in the message", () => {
    expect(() => normalizeSetting("agent.min_interval", "soon")).toThrow(
      /min_interval/,
    )
    expect(() => normalizeSetting("agent.question_mode", "maybe")).toThrow(
      /question_mode/,
    )
    expect(() => normalizeSetting("agent.check_output", -1)).toThrow(
      /check_output/,
    )
    expect(() => normalizeSetting("agent.retry_attempts", -1)).toThrow(
      /retry_attempts/,
    )
    expect(() => normalizeSetting("agent.retry_interval", "soon")).toThrow(
      /retry_interval/,
    )
    expect(() => normalizeSetting("retry", "1m max 3")).toThrow(/retry/)
    expect(() => normalizeSetting("agent.daily_usd", -3)).toThrow(/daily_usd/)
    expect(() => normalizeSetting("agent.cap_warn", "150%")).toThrow(/cap_warn/)
    expect(() => normalizeSetting("server.timezone", "Mars/Olympus")).toThrow(
      /timezone/,
    )
    expect(() => normalizeSetting("no_such_key", 1)).toThrow(/no_such_key/)
  })

  test("keys named like Object.prototype members are unknown settings, not a crash", () => {
    for (const key of [
      "constructor",
      "toString",
      "hasOwnProperty",
      "__proto__",
      "valueOf",
    ])
      expect(() => normalizeSetting(key, 1)).toThrow(/no such setting/)
  })

  test("a dollar amount needs digits: '$' alone or an empty text is refused, not taken as $0", () => {
    expect(normalizeSetting("agent.daily_usd", "$12.50")).toBe(12.5)
    expect(normalizeSetting("agent.daily_usd", "3")).toBe(3)
    for (const bad of ["$", "", " ", "$$1", "1e3", "0x10", "12,50"])
      expect(() => normalizeSetting("agent.daily_usd", bad)).toThrow(
        /daily_usd/,
      )
  })

  test("listen takes names and IPv4 addresses with a port; anything that can never be bound is refused", () => {
    expect(normalizeSetting("server.listen", "localhost,tailscale:4848")).toBe(
      "localhost,tailscale:4848",
    )
    expect(normalizeSetting("server.listen", "0.0.0.0:4848")).toBe(
      "0.0.0.0:4848",
    )
    expect(
      normalizeSetting("server.listen", "127.0.0.1:4848,100.64.0.1:4849"),
    ).toBe("127.0.0.1:4848,100.64.0.1:4849")
    expect(normalizeSetting("server.listen", "machine-a.lan:4848")).toBe(
      "machine-a.lan:4848",
    )
    for (const bad of [
      "my host:4848",
      "localhost",
      "localhost:0",
      "localhost:70000",
      "a,,b:4848",
      "-x:4848",
      "a/b:1",
    ])
      expect(() => normalizeSetting("server.listen", bad)).toThrow(/listen/)
  })

  test("parseListen gives every name its port: a shared one at the end, or its own", () => {
    expect(parseListen("localhost,tailscale:4848")).toEqual([
      { host: "localhost", port: 4848 },
      { host: "tailscale", port: 4848 },
    ])
    expect(parseListen("127.0.0.1:0,0.0.0.0:4849")).toEqual([
      { host: "127.0.0.1", port: 0 },
      { host: "0.0.0.0", port: 4849 },
    ])
    expect(parseListen("a,b:1,c:2")).toEqual([
      { host: "a", port: 1 },
      { host: "b", port: 1 },
      { host: "c", port: 2 },
    ])
    expect(() => parseListen("localhost")).toThrow(/port/)
  })

  test("an agent whose valid ID is __proto__ keeps its own values, and rules ignore prototype keys", () => {
    const agents = JSON.parse('{"__proto__": {"agent.min_interval": "5m"}}')
    const layers = normalizeLayers({ server: {}, rules: [], agents })
    expect(Object.keys(layers.agents)).toEqual(["__proto__"])
    expect(
      resolveSettings(layers, "__proto__").values["agent.min_interval"],
    ).toBe("5m")
    expect(resolveSettings(layers, "other").values["agent.min_interval"]).toBe(
      "1m",
    )
    expect(() =>
      normalizeLayers({
        server: {},
        rules: [{ match: "a:*", settings: { valueOf: 1 } }],
        agents: {},
      }),
    ).toThrow(/no such setting/)
  })

  test("server-wide keys cannot be set for a pattern or an agent", () => {
    for (const key of [
      "server.history_days",
      "server.timezone",
      "server.listen",
    ])
      expect(SETTINGS[key]?.scope).toBe("server")
    expect(SETTINGS["agent.min_interval"]?.scope).toBe("agent")
  })

  test("an agent's value wins over the first matching rule, which wins over the server default", () => {
    const layers: SettingsLayers = {
      server: { "agent.min_interval": "2m", "agent.check_timeout": "30s" },
      rules: [
        {
          match: "kaggle:*",
          settings: {
            "agent.min_interval": "5m",
            "agent.question_mode": "auto_answer",
          },
        },
        {
          match: "kaggle:lead",
          settings: { "agent.min_interval": "10m", "agent.check_output": 10 },
        },
        { match: "*:reviewer", settings: { "agent.check_timeout": "99s" } },
      ],
      agents: { "kaggle:lead": { "agent.question_mode": "ask" } },
    }
    const lead = resolveSettings(layers, "kaggle:lead")
    expect(lead.values["agent.min_interval"]).toBe("5m")
    expect(lead.sources["agent.min_interval"]).toBe("rule 1 (kaggle:*)")
    expect(lead.values["agent.check_output"]).toBe(2000)
    expect(lead.values["agent.question_mode"]).toBe("ask")
    expect(lead.sources["agent.question_mode"]).toBe("agent")
    expect(lead.values["agent.check_timeout"]).toBe("30s")
    expect(lead.sources["agent.check_timeout"]).toBe("all agents")
    expect(lead.values["agent.approval_mode"]).toBe("ask")
    expect(lead.sources["agent.approval_mode"]).toBe("default")

    const reviewer = resolveSettings(layers, "x:reviewer")
    expect(reviewer.values["agent.check_timeout"]).toBe("99s")
    expect(reviewer.values["agent.min_interval"]).toBe("2m")
  })

  test("server-wide keys resolve from the server layer only", () => {
    const r = resolveSettings(
      { server: { "server.history_days": 7 }, rules: [], agents: {} },
      "a",
    )
    expect(r.values["server.history_days"]).toBe(7)
  })
})

// The owner, 2026-11-09 (rc2): agent.job_mode, per agent and pattern: ask (an
// approval of the owner), allow (at once) or deny (agents cannot set jobs).
test("agent.job_mode takes ask, allow or deny, and nothing else", () => {
  for (const v of ["ask", "allow", "deny"])
    expect(normalizeSetting("agent.job_mode", v)).toBe(v)
  for (const v of ["agent:team:lead", "job:mail", "auto_answer", ""])
    expect(() => normalizeSetting("agent.job_mode", v), v).toThrow(
      "expected one of ask, allow, deny",
    )
  expect(SETTINGS["agent.job_mode"]?.scope).toBe("agent")
  expect(SETTINGS["agent.job_mode"]?.help).toBe(
    "jobs an agent sets: an approval of the owner first (ask), set at once " +
      "(allow), or refused (deny)",
  )
})

// 1.1.0-rc5 (asked for by a project): agent.wake_mode, per agent and pattern,
// for the periodic wakes an agent sets: allow (at once, the default), ask
// (an approval of the owner) or deny.
test("agent.wake_mode takes ask, allow or deny, and nothing else", () => {
  for (const v of ["ask", "allow", "deny"])
    expect(normalizeSetting("agent.wake_mode", v)).toBe(v)
  for (const v of ["agent:team:lead", "job:mail", "auto_answer", ""])
    expect(() => normalizeSetting("agent.wake_mode", v), v).toThrow(
      "expected one of ask, allow, deny",
    )
  expect(SETTINGS["agent.wake_mode"]?.scope).toBe("agent")
  expect(SETTINGS["agent.wake_mode"]?.help).toBe(
    "periodic wakes an agent sets (every, cron, idle): set at once, " +
      "with nobody asked (allow), an approval of the owner first " +
      "(ask), or refused (deny)",
  )
})

/*
 * 1.1.0-rc6 (the owner, 2026-11-22, after a table of the five mode
 * settings: "lets rename: "approve" to "allow" "auto" to "auto_answer"
 * "off" to "deny""; agents had read approve as "needs approval"). An old
 * name is refused, with the new one: no value has two names.
 */
describe("the mode values' names since 1.1.0-rc6", () => {
  test("each mode setting takes its new values", () => {
    const takes: Record<string, string[]> = {
      "agent.question_mode": [
        "ask",
        "auto_answer",
        "agent:team:lead",
        "job:mail",
      ],
      "agent.permission_mode": ["ask", "allow", "agent:team:lead", "job:mail"],
      "agent.approval_mode": ["ask", "allow", "agent:team:lead", "job:mail"],
      "agent.job_mode": ["ask", "allow", "deny"],
      "agent.wake_mode": ["ask", "allow", "deny"],
    }
    for (const [key, values] of Object.entries(takes)) {
      for (const v of values) expect(normalizeSetting(key, v), key).toBe(v)
      expect(SETTINGS[key]?.values, key).toEqual(
        values.filter((v) => !v.includes(":")),
      )
    }
    expect(SETTINGS["agent.question_mode"]?.help).toBe(
      "questions go to the owner (ask), are answered at once " +
        "(auto_answer), or go to agent:<id> or job:<name>",
    )
    expect(SETTINGS["agent.auto_answer_text"]?.help).toBe(
      "the answer given under agent.question_mode auto_answer",
    )
    expect(SETTINGS["agent.permission_mode"]?.help).toBe(
      "permission prompts go to the owner (ask), are allowed once " +
        "(allow), or go to agent:<id> or job:<name>",
    )
    expect(SETTINGS["agent.approval_mode"]?.help).toBe(
      "approvals go to the owner (ask), are approved at once (allow), or " +
        "go to agent:<id> or job:<name>",
    )
  })

  test("an old name is refused, and the message names the new one", () => {
    const old: [string, string, string][] = [
      ["agent.question_mode", "auto", "auto_answer"],
      ["agent.permission_mode", "approve", "allow"],
      ["agent.approval_mode", "approve", "allow"],
      ["agent.job_mode", "approve", "allow"],
      ["agent.job_mode", "off", "deny"],
      ["agent.wake_mode", "approve", "allow"],
      ["agent.wake_mode", "off", "deny"],
    ]
    for (const [key, was, now] of old) {
      let message = ""
      try {
        normalizeSetting(key, was)
      } catch (err) {
        message = (err as Error).message
      }
      expect(message, `${key} ${was}`).toStartWith(
        `${key}: "${was}" is now "${now}" (renamed in 1.1.0-rc6); expected `,
      )
      // with spaces around it too
      expect(() => normalizeSetting(key, ` ${was} `)).toThrow(
        `"${was}" is now "${now}"`,
      )
    }
    // whatever its case (the review: "Approve" and "OFF" got no hint)
    for (const [key, typed, now] of [
      ["agent.wake_mode", "Approve", "allow"],
      ["agent.wake_mode", "OFF", "deny"],
      ["agent.question_mode", "Auto", "auto_answer"],
    ])
      expect(() => normalizeSetting(key!, typed!)).toThrow(
        `${key}: "${typed}" is now "${now}" (renamed in 1.1.0-rc6); expected `,
      )
    // a value that was never one of a setting's gets the plain message
    expect(() => normalizeSetting("agent.question_mode", "approve")).toThrow(
      "agent.question_mode: expected ask, auto_answer, agent:<id> or " +
        "job:<name>",
    )
    expect(() => normalizeSetting("agent.permission_mode", "off")).toThrow(
      "agent.permission_mode: expected ask, allow, agent:<id> or job:<name>",
    )
    expect(() => normalizeSetting("agent.job_mode", "auto")).toThrow(
      "agent.job_mode: expected one of ask, allow, deny",
    )
  })

  /*
   * The review before 1.1.0-rc6: migration 30 renames what the server
   * wrote; an old name that it missed (a database edited by hand, with
   * other spacing) made every later change of any setting fail, and a
   * stored `off` asked the owner where it had refused. A stored old name
   * reads as its new one.
   */
  test("a stored old name reads as its new name", () => {
    expect(currentValue("agent.wake_mode", "approve")).toBe("allow")
    expect(currentValue("agent.wake_mode", "off")).toBe("deny")
    expect(currentValue("agent.job_mode", "off")).toBe("deny")
    expect(currentValue("agent.question_mode", "auto")).toBe("auto_answer")
    expect(currentValue("agent.permission_mode", "approve")).toBe("allow")
    expect(currentValue("agent.approval_mode", "approve")).toBe("allow")
    // everything else is read as it stands
    expect(currentValue("agent.wake_mode", "allow")).toBe("allow")
    expect(currentValue("agent.wake_mode", "Approve")).toBe("Approve")
    expect(currentValue("agent.question_mode", "approve")).toBe("approve")
    expect(currentValue("agent.compact_at", "off")).toBe("off")
    expect(currentValue("agent.daily_usd", "off")).toBe("off")
    expect(currentValue("agent.approval_mode", "agent:team:approve")).toBe(
      "agent:team:approve",
    )
    expect(currentValue("constructor", "approve")).toBe("approve")
    expect(currentValue("agent.wake_mode", "constructor")).toBe("constructor")
    expect(currentValue("check_output", 2000)).toBe(2000)
  })

  test("off stays the word of the settings where it means not in use", () => {
    expect(normalizeSetting("agent.compact_at", "off")).toBe("off")
    expect(normalizeSetting("agent.daily_usd", "off")).toBe("off")
    expect(normalizeSetting("agent.filter_recovery", "off")).toBe("off")
  })
})

// 1.1.0-rc5 (asked for by a project): 0 means never, as for a host's
// record and a report; the help says so.
test("agent.expire_after takes 0 for never, and its help says so", () => {
  expect(normalizeSetting("agent.expire_after", "0")).toBe(
    normalizeSetting("server.host_expire_after", "0"),
  )
  expect(SETTINGS["agent.expire_after"]?.help).toBe(
    "unregister an agent this long after its session's last turn " +
      "(0: never)",
  )
})
