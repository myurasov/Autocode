/*
 * The settings API: reading the defaults, rules, agents' values and schema;
 * changes that apply whole or not at all, by the admin token only, recorded in
 * the history; and each agent's resolved values with where each comes from.
 */
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import {
  call,
  hello,
  sessionToken,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const running: TestServer[] = []
afterEach(async () => {
  for (const t of running.splice(0)) await t.stop()
})

async function start() {
  const t = await testServer()
  running.push(t)
  return t
}

/*
 * The review before 1.1.0-rc6: an old name of a mode value that migration 30
 * missed (it renames compact JSON, as the server writes it; a database
 * edited by hand may hold other spacing) blocked every later change, with
 * a message that named no place. A stored old name reads as its new one,
 * and the next change writes the new names.
 */
test("a stored old name of a mode value reads as the new one, blocks no change and is written anew", async () => {
  const t = await start()
  const rows: [string, string, string][] = [
    ["server", "agent.job_mode", '"off"'],
    [
      "rules",
      "",
      '[{"match": "team:*", "settings": {"agent.permission_mode": "approve"}}]',
    ],
    [
      "agent",
      "team:lead",
      '{"agent.wake_mode": "approve", "agent.question_mode": "auto", ' +
        '"agent.daily_usd": "off"}',
    ],
  ]
  const db = new Database(join(t.dataDir, "autocode.db"))
  for (const row of rows)
    db.run("INSERT INTO settings (scope, key, value) VALUES (?, ?, ?)", row)
  db.close()
  const view = (await call(t.url, t.admin, "GET", "/v1/settings")).body
  expect(view.server).toEqual({ "agent.job_mode": "deny" })
  expect(view.rules).toEqual([
    { match: "team:*", settings: { "agent.permission_mode": "allow" } },
  ])
  expect(view.agents).toEqual({
    "team:lead": {
      "agent.wake_mode": "allow",
      "agent.question_mode": "auto_answer",
      "agent.daily_usd": "off",
    },
  })
  // a change of something else goes through
  const res = await call(t.url, t.admin, "PATCH", "/v1/settings", {
    server: { "agent.min_interval": "2m" },
  })
  expect(res.status).toBe(200)
  // and the rows now hold the new names
  const after = new Database(join(t.dataDir, "autocode.db"))
  const stored = Object.fromEntries(
    (
      after.query("SELECT scope, key, value FROM settings").all() as {
        scope: string
        key: string
        value: string
      }[]
    ).map((r) => [`${r.scope} ${r.key}`.trim(), JSON.parse(r.value)]),
  )
  after.close()
  expect(stored).toEqual({
    "server agent.job_mode": "deny",
    "server agent.min_interval": "2m",
    rules: [
      { match: "team:*", settings: { "agent.permission_mode": "allow" } },
    ],
    "agent team:lead": {
      "agent.wake_mode": "allow",
      "agent.question_mode": "auto_answer",
      "agent.daily_usd": "off",
    },
  })
})

describe("settings API", () => {
  test("GET shows the effective defaults, the rules, the agents' values and the schema", async () => {
    const t = await start()
    const res = await call(t.url, t.admin, "GET", "/v1/settings")
    expect(res.status).toBe(200)
    expect(res.body.defaults["agent.min_interval"]).toBe("1m")
    expect(res.body.server).toEqual({})
    expect(res.body.rules).toEqual([])
    expect(res.body.agents).toEqual({})
    expect(res.body.schema["agent.min_interval"]).toMatchObject({
      scope: "agent",
      default: "1m",
    })
    expect((await call(t.url, t.consumer, "GET", "/v1/settings")).status).toBe(
      200,
    )
  })

  test("PATCH sets server values, replaces the rules and sets or clears agents' values", async () => {
    const t = await start()
    const res = await call(t.url, t.admin, "PATCH", "/v1/settings", {
      server: { "agent.min_interval": "90s", "agent.check_output": 2048 },
      rules: [
        {
          match: "kaggle:*",
          settings: { "agent.question_mode": "auto_answer" },
        },
      ],
      agents: { "kaggle:lead": { "agent.min_interval": "5m" } },
    })
    expect(res.status).toBe(200)
    expect(res.body.server).toEqual({
      "agent.min_interval": "1m30s",
      "agent.check_output": 2048,
    })
    expect(res.body.defaults["agent.min_interval"]).toBe("1m30s")
    expect(res.body.rules).toEqual([
      { match: "kaggle:*", settings: { "agent.question_mode": "auto_answer" } },
    ])
    expect(res.body.agents).toEqual({
      "kaggle:lead": { "agent.min_interval": "5m" },
    })
    const cleared = await call(t.url, t.admin, "PATCH", "/v1/settings", {
      server: { "agent.min_interval": null },
      agents: { "kaggle:lead": null },
    })
    expect(cleared.body.server).toEqual({ "agent.check_output": 2048 })
    expect(cleared.body.agents).toEqual({})
    expect(cleared.body.rules.length).toBe(1)
  })

  test("a bad value refuses the whole change and names the key", async () => {
    const t = await start()
    const res = await call(t.url, t.admin, "PATCH", "/v1/settings", {
      server: {
        "agent.min_interval": "2m",
        "agent.question_mode": "sometimes",
      },
    })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toContain("agent.question_mode")
    expect(
      (await call(t.url, t.admin, "GET", "/v1/settings")).body.server,
    ).toEqual({})
    const scoped = await call(t.url, t.admin, "PATCH", "/v1/settings", {
      agents: { "a:b": { "server.history_days": 3 } },
    })
    expect(scoped.status).toBe(400)
    const badMatch = await call(t.url, t.admin, "PATCH", "/v1/settings", {
      rules: [{ match: "a b", settings: {} }],
    })
    expect(badMatch.status).toBe(400)
    const badAgent = await call(t.url, t.admin, "PATCH", "/v1/settings", {
      agents: { "a b": { "agent.min_interval": "1m" } },
    })
    expect(badAgent.status).toBe(400)
  })

  test("keys named like Object.prototype members are refused as unknown (400), never a 500 or a silent drop", async () => {
    const t = await start()
    for (const key of ["constructor", "toString", "hasOwnProperty"]) {
      const res = await call(t.url, t.admin, "PATCH", "/v1/settings", {
        server: { [key]: 1 },
      })
      expect(`${key} ${res.status}`).toBe(`${key} 400`)
    }
    const rule = await call(t.url, t.admin, "PATCH", "/v1/settings", {
      rules: [{ match: "a:*", settings: { valueOf: 1 } }],
    })
    expect(rule.status).toBe(400)
    expect(
      (await call(t.url, t.admin, "GET", "/v1/settings")).body.rules,
    ).toEqual([])
  })

  test("an agent whose valid ID is __proto__ keeps the values the owner gives it", async () => {
    const t = await start()
    // JSON.parse makes __proto__ an own key, as any HTTP client's body would
    const body = JSON.parse(
      '{"agents":{"__proto__":{"agent.min_interval":"5m"}}}',
    )
    expect(
      (await call(t.url, t.admin, "PATCH", "/v1/settings", body)).status,
    ).toBe(200)
    const resolved = await call(
      t.url,
      t.admin,
      "GET",
      "/v1/settings?agent=__proto__",
    )
    expect(resolved.body.values["agent.min_interval"]).toBe("5m")
    expect(resolved.body.sources["agent.min_interval"]).toBe("agent")
    const view = await call(t.url, t.admin, "GET", "/v1/settings")
    expect(Object.keys(view.body.agents)).toEqual(["__proto__"])
  })

  test("an agent's resolved settings say where each value comes from", async () => {
    const t = await start()
    await call(t.url, t.admin, "PATCH", "/v1/settings", {
      server: { "agent.check_output": 100 },
      rules: [{ match: "kaggle:*", settings: { "agent.min_interval": "5m" } }],
      agents: { "kaggle:lead": { "agent.question_mode": "auto_answer" } },
    })
    const res = await call(
      t.url,
      t.admin,
      "GET",
      "/v1/settings?agent=kaggle:lead",
    )
    expect(res.body.agent).toBe("kaggle:lead")
    expect(res.body.values).toMatchObject({
      "agent.check_output": 100,
      "agent.min_interval": "5m",
      "agent.question_mode": "auto_answer",
      "agent.approval_mode": "ask",
    })
    expect(res.body.sources).toMatchObject({
      "agent.check_output": "all agents",
      "agent.min_interval": "rule 1 (kaggle:*)",
      "agent.question_mode": "agent",
      "agent.approval_mode": "default",
    })
  })

  test("only the admin token may change settings; changes are recorded in the history", async () => {
    const t = await start()
    await hello(t, "m:1")
    const token = await sessionToken(t, "m:1", "ses_1")
    expect(
      (await call(t.url, t.consumer, "PATCH", "/v1/settings", { server: {} }))
        .status,
    ).toBe(403)
    expect((await call(t.url, token, "GET", "/v1/settings")).status).toBe(403)
    await call(t.url, t.admin, "PATCH", "/v1/settings", {
      server: { "agent.min_interval": "2m" },
    })
    const entry = (
      await call(t.url, t.admin, "GET", "/v1/history?kind=settings.changed")
    ).body.history[0]
    expect(entry.data).toMatchObject({ server: { "agent.min_interval": "2m" } })
  })
})
