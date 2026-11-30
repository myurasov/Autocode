/*
 * An agent is told when the settings that hold for it change (1.2.3; the
 * owner, 2026-11-29: "i want agents tp be informed when their effective
 * settings are altered"). A notice from autocode, "your settings changed",
 * names each setting, what it is for, its value before and its value now.
 * It goes to the agents for whom a value changed, and to no other: an
 * agent whose own value or whose rule covers a changed default hears
 * nothing. A job's run is not told. A rename that brings an agent under
 * other rules tells it too.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
let lead: string
const HOST = "m:1"

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const as = (token: string, method: string, path: string, body?: unknown) =>
  call(t.url, token, method, path, body)
const patch = async (body: unknown) => {
  const res = await owner("PATCH", "/v1/settings", body)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
}

// The settings notices an agent got, oldest first: their texts.
async function told(agent: string): Promise<string[]> {
  const list = (await owner("GET", `/v1/messages?agent=${agent}`)).body
    .messages as any[]
  const mine = list
    .filter(
      (m) =>
        m.from === "autocode" &&
        m.to === agent &&
        m.subject === "your settings changed",
    )
    .reverse()
  const out: string[] = []
  for (const m of mine)
    out.push((await owner("GET", `/v1/messages/${m.id}`)).body.message.text)
  return out
}
const lines = (text: string) => text.split("\n").slice(1)

const OWNER =
  "The owner changed settings that hold for you. Each line: a setting, " +
  "what it is for, its value before, its value now."

beforeEach(async () => {
  t = await testServer()
  await hello(t, HOST)
  lead = await registered(t, HOST, "ses_lead", "team:lead")
  await registered(t, HOST, "ses_dev", "team:dev")
  await registered(t, HOST, "ses_solo", "solo:one")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("an agent is told when its settings change", () => {
  test("a server value: every agent for whom it changed, with the setting, its purpose, the value before and now", async () => {
    await patch({ server: { daily_usd: 300 } })
    for (const agent of ["team:lead", "team:dev", "solo:one"])
      expect(await told(agent), agent).toEqual([
        `${OWNER}\n` +
          "- daily_usd (the agent's cap per day, in dollars, or off): " +
          "off, now 300",
      ])
    // the same value again changes nothing: nobody is told
    await patch({ server: { daily_usd: 300 } })
    expect((await told("team:lead")).length).toBe(1)
    // it is a notice like any other: it waits for the agent
    expect((await as(lead, "GET", "/v1/me")).body.waiting).toBe(1)
  })

  test("several settings in one change: one notice, a line each", async () => {
    await patch({
      server: { daily_usd: 50, max_tool_wait: "2m", wake_mode: "ask" },
    })
    const all = await told("solo:one")
    expect(all.length).toBe(1)
    expect(
      lines(all[0]!)
        .map((l) => l.split(" (")[0])
        .sort(),
    ).toEqual(["- daily_usd", "- max_tool_wait", "- wake_mode"])
    expect(all[0]).toContain(": allow, now ask")
  })

  test("a rule tells the agents it matches; its end tells them again", async () => {
    await patch({
      rules: [{ match: "team:*", settings: { job_mode: "allow" } }],
    })
    expect(lines((await told("team:lead"))[0]!)).toEqual([
      "- job_mode (jobs an agent sets: an approval of the owner first " +
        "(ask), set at once (allow), or refused (deny)): ask, now allow",
    ])
    expect((await told("team:dev")).length).toBe(1)
    expect(await told("solo:one")).toEqual([])
    await patch({ rules: [] })
    expect(lines((await told("team:dev"))[1]!)[0]).toEndWith(": allow, now ask")
    expect(await told("solo:one")).toEqual([])
  })

  test("an agent's own value: that agent alone; one that covers a changed default hears nothing", async () => {
    await patch({ agents: { "team:lead": { daily_usd: 20 } } })
    expect((await told("team:lead")).length).toBe(1)
    expect(await told("team:dev")).toEqual([])
    // the server's value changes: the lead keeps its own
    await patch({ server: { daily_usd: 100 } })
    expect((await told("team:lead")).length).toBe(1)
    expect(lines((await told("team:dev"))[0]!)[0]).toEndWith(": off, now 100")
    // its own value cleared: the server's holds for it now
    await patch({ agents: { "team:lead": null } })
    expect(lines((await told("team:lead"))[1]!)[0]).toEndWith(": 20, now 100")
  })

  test("the server's time zone is told; a setting that is the server's alone is not", async () => {
    await patch({ server: { history_days: 60 } })
    expect(await told("team:lead")).toEqual([])
    await patch({ server: { timezone: "Europe/Berlin" } })
    expect(lines((await told("team:lead"))[0]!)[0]).toMatch(
      /^- timezone \(.+\): .+, now Europe\/Berlin$/,
    )
  })

  test("a job's run is not told", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "fake/main",
      prompt: "Summarize.",
      trigger: "fire-only",
    })
    const run = (await owner("POST", "/v1/jobs/mail/run")).body.run
    t.server.tick()
    for (const i of await instructions(t, HOST))
      await ack(
        t,
        HOST,
        i.id,
        i.type === "spawn" ? { session: "ses_run" } : { ok: true },
      )
    t.server.tick()
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    expect((await owner("GET", `/v1/agents/${run.id}`)).status).toBe(200)
    await patch({ server: { daily_usd: 300 } })
    expect((await told("team:lead")).length).toBe(1)
    expect(await told(run.id)).toEqual([])
  })

  test("a rename that brings an agent under other rules tells it, under its new ID", async () => {
    await patch({
      rules: [{ match: "team:*", settings: { daily_usd: 40 } }],
    })
    expect((await told("solo:one")).length).toBe(0)
    const res = await owner("POST", "/v1/agents/solo:one/rename", {
      id: "team:one",
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(await told("team:one")).toEqual([
      "Under your new ID other settings hold for you (the owner's rules " +
        "go by the ID). Each line: a setting, what it is for, its value " +
        "before, its value now.\n" +
        "- daily_usd (the agent's cap per day, in dollars, or off): " +
        "off, now 40",
    ])
    // a rename that changes nothing for it says nothing
    await owner("POST", "/v1/agents/team:dev/rename", { id: "team:dev2" })
    expect((await told("team:dev2")).length).toBe(1)
  })
})
