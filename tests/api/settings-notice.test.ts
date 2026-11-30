/*
 * Who is told when settings change (1.2.3, and 1.3.0; the owner,
 * 2026-11-29: "for change of server/non-agent settings there is no need to
 * inform agents", "on settings change, only "active" agents whose
 * effective sttings are changed will be notified", and of an agent that is
 * not active: "next turn yes"). A notice from autocode, "your settings
 * changed", names each agent setting whose value changed for the agent,
 * what it is for, its value before and its value now. It goes at once to
 * the agents that are active (working, or active less than
 * server.active_threshold ago). One that is not active is not woken: the
 * notice goes into the next prompt Autocode writes for it, or into the
 * next turn that somebody else starts in its session. A setting of the
 * server tells nobody. A job's run is not told.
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
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
const HOST = "m:1"
const HOUR = 3_600_000

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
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

// The scheduler ticks; the prompts it handed over, acknowledged.
async function tick(): Promise<any[]> {
  t.clock.advance(2000)
  t.server.tick()
  const out = await instructions(t, HOST)
  for (const i of out) await ack(t, HOST, i.id, { ok: true })
  return out.filter((i) => i.type === "inject").map((i) => i.payload)
}
// A turn of the session, from its start to its end.
const turn = (session: string) =>
  report(t, HOST, [
    { type: "turn.started", session },
    { type: "turn.ended", session, outcome: "succeeded" },
  ])
// Every prompt on its way has had its turn: the sessions are idle.
async function settle() {
  for (const p of await tick()) await turn(p.session)
}

const EACH =
  "Each line: a setting, what it is for, its value before, its value now."
const OWNER = `The owner changed settings that hold for you. ${EACH}`
const AWAY = "Settings that hold for you changed while you were not active."
const LATER = `${AWAY} ${EACH}`
const CAP = "- agent.daily_usd (the agent's cap per day, in dollars, or off): "

beforeEach(async () => {
  t = await testServer()
  await patch({ server: { "agent.min_interval": "1s" } })
  await hello(t, HOST)
  await registered(t, HOST, "ses_lead", "team:lead")
  await registered(t, HOST, "ses_dev", "team:dev")
  await registered(t, HOST, "ses_solo", "solo:one")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("an active agent is told at once when its settings change", () => {
  test("a value for all agents: every agent for whom it changed, with the setting's name in its group, its purpose, the value before and now", async () => {
    await patch({ server: { "agent.daily_usd": 300 } })
    for (const agent of ["team:lead", "team:dev", "solo:one"])
      expect(await told(agent), agent).toEqual([`${OWNER}\n${CAP}off, now 300`])
    // it starts a turn of each: a prompt of its own
    const prompts = await tick()
    expect(prompts.map((p) => p.session).sort()).toEqual([
      "ses_dev",
      "ses_lead",
      "ses_solo",
    ])
    expect(prompts[0].text).toStartWith("[autocode] your settings changed\n")
    // the same value again changes nothing: nobody is told
    await patch({ server: { "agent.daily_usd": 300 } })
    expect((await told("team:lead")).length).toBe(1)
  })

  test("several settings in one change: one notice, a line each, in the settings' order", async () => {
    await patch({
      server: {
        "agent.daily_usd": 50,
        "agent.max_tool_wait": "2m",
        "agent.wake_mode": "ask",
      },
    })
    const all = await told("solo:one")
    expect(all.length).toBe(1)
    expect(lines(all[0]!).map((l) => l.split(" (")[0])).toEqual([
      "- agent.max_tool_wait",
      "- agent.wake_mode",
      "- agent.daily_usd",
    ])
    expect(all[0]).toContain(": allow, now ask")
  })

  test("a rule tells the agents it matches; its end tells them again", async () => {
    await patch({
      rules: [{ match: "team:*", settings: { "agent.job_mode": "allow" } }],
    })
    expect(lines((await told("team:lead"))[0]!)).toEqual([
      "- agent.job_mode (jobs an agent sets: an approval of the owner " +
        "first (ask), set at once (allow), or refused (deny)): ask, now allow",
    ])
    expect((await told("team:dev")).length).toBe(1)
    expect(await told("solo:one")).toEqual([])
    await patch({ rules: [] })
    expect(lines((await told("team:dev"))[1]!)[0]).toEndWith(": allow, now ask")
    expect(await told("solo:one")).toEqual([])
  })

  test("an agent's own value: that agent alone; one that covers a changed value for all agents hears nothing", async () => {
    await patch({ agents: { "team:lead": { "agent.daily_usd": 20 } } })
    expect((await told("team:lead")).length).toBe(1)
    expect(await told("team:dev")).toEqual([])
    // the value for all agents changes: the lead keeps its own
    await patch({ server: { "agent.daily_usd": 100 } })
    expect((await told("team:lead")).length).toBe(1)
    expect(lines((await told("team:dev"))[0]!)[0]).toEndWith(": off, now 100")
    // its own value cleared: the one for all agents holds for it now
    await patch({ agents: { "team:lead": null } })
    expect(lines((await told("team:lead"))[1]!)[0]).toEndWith(": 20, now 100")
  })

  test("a rename that brings an agent under other rules tells it, under its new ID", async () => {
    await patch({
      rules: [{ match: "team:*", settings: { "agent.daily_usd": 40 } }],
    })
    expect((await told("solo:one")).length).toBe(0)
    const res = await owner("POST", "/v1/agents/solo:one/rename", {
      id: "team:one",
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(await told("team:one")).toEqual([
      "Under your new ID other settings hold for you (the owner's rules " +
        `go by the ID). ${EACH}\n${CAP}off, now 40`,
    ])
    // a rename that changes nothing for it says nothing
    await owner("POST", "/v1/agents/team:dev/rename", { id: "team:dev2" })
    expect((await told("team:dev2")).length).toBe(1)
  })
})

describe("a setting of the server tells no agent", () => {
  test("the days of history, the threshold, the time zone: nobody is told and nobody is woken", async () => {
    await patch({
      server: {
        "server.history_days": 60,
        "server.active_threshold": "1h",
        "server.timezone": "Europe/Berlin",
      },
    })
    for (const agent of ["team:lead", "team:dev", "solo:one"])
      expect(await told(agent), agent).toEqual([])
    expect(await tick()).toEqual([])
    // with a value of the agents in the same change, that one alone is told
    await patch({
      server: { "server.history_days": 90, "agent.cap_warn": "80%" },
    })
    expect(lines((await told("team:dev"))[0]!)).toEqual([
      "- agent.cap_warn (warn the agent at this share of a cap): 90%, now 80%",
    ])
  })
})

describe("an agent that is not active is not woken", () => {
  test("only the agents active within server.active_threshold (three hours) are told; one that works is active", async () => {
    // the lead had a turn two hours ago, the dev four hours ago; solo:one
    // has worked on one turn for four hours
    await report(t, HOST, [{ type: "turn.started", session: "ses_solo" }])
    await turn("ses_dev")
    t.clock.advance(2 * HOUR)
    await turn("ses_lead")
    t.clock.advance(2 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    expect(await told("team:lead")).toEqual([`${OWNER}\n${CAP}off, now 300`])
    expect(await told("solo:one")).toEqual([`${OWNER}\n${CAP}off, now 300`])
    expect(await told("team:dev")).toEqual([])
    // the dev's session gets no prompt: the lead a prompt of its own, the
    // working one the notice into its turn
    const prompts = await tick()
    expect(
      prompts.map((p) => [p.session, p.delivery ?? "prompt"]).sort(),
    ).toEqual([
      ["ses_lead", "prompt"],
      ["ses_solo", "steer"],
    ])
    // and none later, however long nothing else comes for it
    t.clock.advance(HOUR)
    expect((await tick()).map((p) => p.session)).not.toContain("ses_dev")
    expect(await told("team:dev")).toEqual([])
  })

  test("it gets the notice inside the next prompt that Autocode writes for it", async () => {
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    expect(await tick()).toEqual([])
    const sent = await owner("POST", "/v1/messages", {
      to: "team:dev",
      subject: "Fold split",
      text: "Use v3.",
    })
    expect(sent.status, JSON.stringify(sent.body)).toBe(201)
    const prompts = await tick()
    expect(prompts.map((p) => p.session)).toEqual(["ses_dev"])
    expect(prompts[0].text).toStartWith(
      "[autocode] your settings changed, 1 message\n",
    )
    expect(prompts[0].text).toContain(`${LATER}\n${CAP}off, now 300\n`)
    expect(prompts[0].text).toContain("Use v3.")
    expect(await told("team:dev")).toEqual([`${LATER}\n${CAP}off, now 300`])
    // once: the next prompt has none
    await turn("ses_dev")
    await owner("POST", "/v1/messages", {
      to: "team:dev",
      subject: "More",
      text: "And seed 7.",
    })
    const next = await tick()
    expect(next[0].text).toStartWith("[autocode] 1 message\n")
    expect((await told("team:dev")).length).toBe(1)
    // the others were not active either, and still know nothing
    expect(await told("team:lead")).toEqual([])
  })

  test("several changes while it was away come as one notice, from the value it knew to the value now; one taken back says nothing", async () => {
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    await patch({ server: { "agent.job_mode": "allow" } })
    t.clock.advance(HOUR)
    await patch({ server: { "agent.daily_usd": 100 } })
    await patch({ server: { "agent.job_mode": null } })
    await patch({ agents: { "team:dev": { "agent.cap_warn": "50%" } } })
    expect(await told("team:dev")).toEqual([])
    await owner("POST", "/v1/messages", {
      to: "team:dev",
      subject: "Hi",
      text: "Hello.",
    })
    await tick()
    expect(await told("team:dev")).toEqual([
      `${LATER}\n${CAP}off, now 100\n` +
        "- agent.cap_warn (warn the agent at this share of a cap): " +
        "90%, now 50%",
    ])
    // a change taken back while it was away: nothing at all
    await turn("ses_dev")
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.max_tool_wait": "10m" } })
    await patch({ server: { "agent.max_tool_wait": null } })
    await owner("POST", "/v1/messages", {
      to: "team:dev",
      subject: "Hi",
      text: "Hello again.",
    })
    const prompts = await tick()
    expect(prompts[0].text).toStartWith("[autocode] 1 message\n")
    expect((await told("team:dev")).length).toBe(1)
  })

  test("a turn that somebody else starts in its session gets the notice at its start, into that turn", async () => {
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    expect(await tick()).toEqual([])
    // the owner writes in the dev's session: its turn starts
    await report(t, HOST, [{ type: "turn.started", session: "ses_dev" }])
    expect(await told("team:dev")).toEqual([`${LATER}\n${CAP}off, now 300`])
    const prompts = await tick()
    expect(prompts.map((p) => [p.session, p.delivery])).toEqual([
      ["ses_dev", "steer"],
    ])
    expect(prompts[0].text).toStartWith(
      "[autocode] your settings changed, during your turn\n",
    )
  })

  test("a change after it was told is told at once again: it is active now", async () => {
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    await turn("ses_dev")
    await settle()
    expect((await told("team:dev")).length).toBe(1)
    await patch({ server: { "agent.daily_usd": 200 } })
    expect(await told("team:dev")).toEqual([
      `${LATER}\n${CAP}off, now 300`,
      `${OWNER}\n${CAP}300, now 200`,
    ])
  })

  test("server.active_threshold decides who is active; 0 makes every agent active", async () => {
    await patch({ server: { "server.active_threshold": "5h" } })
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    expect((await told("team:dev")).length).toBe(1)
    await settle()
    await patch({ server: { "server.active_threshold": "30m" } })
    t.clock.advance(HOUR)
    await patch({ server: { "agent.daily_usd": 200 } })
    expect((await told("team:dev")).length).toBe(1)
    // 0: whoever is registered is active, however long ago it worked. It
    // is active from that change on: what waited for its next turn is told
    await patch({ server: { "server.active_threshold": "0" } })
    expect(await told("team:dev")).toEqual([
      `${OWNER}\n${CAP}off, now 300`,
      `${OWNER}\n${CAP}300, now 200`,
    ])
    t.clock.advance(100 * HOUR)
    await patch({ server: { "agent.daily_usd": 100 } })
    expect((await told("team:dev"))[2]).toBe(`${OWNER}\n${CAP}200, now 100`)
  })

  test("a rename of an agent that is not active: the notice waits for its next prompt, under its new ID", async () => {
    await patch({
      rules: [{ match: "team:*", settings: { "agent.daily_usd": 40 } }],
    })
    await settle()
    t.clock.advance(4 * HOUR)
    await owner("POST", "/v1/agents/solo:one/rename", { id: "team:one" })
    expect(await told("team:one")).toEqual([])
    await owner("POST", "/v1/messages", {
      to: "team:one",
      subject: "Hi",
      text: "Hello.",
    })
    await tick()
    expect(await told("team:one")).toEqual([`${LATER}\n${CAP}off, now 40`])
  })

  test("a threshold that no change would take (a database edited by hand) counts as three hours, and fails nothing", async () => {
    await patch({
      rules: [{ match: "team:*", settings: { "agent.daily_usd": 40 } }],
    })
    await settle()
    t.server.db
      .query(
        "INSERT INTO settings (scope, key, value) VALUES " +
          "('server', 'server.active_threshold', '\"soon\"')",
      )
      .run()
    // a rename compares the agent's settings: it goes through
    const res = await owner("POST", "/v1/agents/solo:one/rename", {
      id: "team:one",
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((await told("team:one")).length).toBe(1)
    // and one that was last active four hours ago is not active
    t.clock.advance(4 * HOUR)
    const again = await owner("POST", "/v1/agents/team:one/rename", {
      id: "solo:one",
    })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect((await told("solo:one")).length).toBe(1)
  })

  // The review before 1.3.0: the newer notice stood first in the prompt.
  test("in one prompt the notices stand in the order of the changes: the one that waited, then what changed while it was away", async () => {
    // the dev is paused while it is active: the first change's notice waits
    await owner("POST", "/v1/agents/team:dev/pause")
    await patch({ server: { "agent.daily_usd": 300 } })
    expect((await told("team:dev")).length).toBe(1)
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 200 } })
    expect((await told("team:dev")).length).toBe(1)
    await owner("POST", "/v1/agents/team:dev/resume")
    const prompts = await tick()
    const text = prompts.find((p) => p.session === "ses_dev")!.text as string
    expect(text).toStartWith(
      "[autocode] your settings changed, your settings changed\n",
    )
    const first = text.indexOf(`${CAP}off, now 300`)
    const second = text.indexOf(`${CAP}300, now 200`)
    expect(first).toBeGreaterThan(0)
    // the value it reads last is the one that holds
    expect(second).toBeGreaterThan(first)
  })

  // The review before 1.3.0: a turn that was running when its machine went
  // away left the session busy, and so active however long ago that was.
  test("an agent whose machine went away in the middle of a turn is not active for that", async () => {
    await report(t, HOST, [{ type: "turn.started", session: "ses_solo" }])
    t.clock.advance(4 * HOUR)
    t.server.maintenance()
    expect(
      (await owner("GET", "/v1/hosts")).body.hosts.map((h: any) => h.online),
    ).toEqual([false])
    await patch({ server: { "agent.daily_usd": 300 } })
    for (const agent of ["team:lead", "team:dev", "solo:one"])
      expect(await told(agent), agent).toEqual([])
  })

  // The review before 1.3.0: the settings of other agents may name the
  // renamed one (agent:<id>), and the rename rewrites them.
  test("a rename tells the agents whose settings name the renamed one", async () => {
    await patch({
      agents: { "team:dev": { "agent.question_mode": "agent:team:lead" } },
    })
    await settle()
    expect((await told("team:dev")).length).toBe(1)
    const res = await owner("POST", "/v1/agents/team:lead/rename", {
      id: "team:boss",
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((await told("team:dev"))[1]).toBe(
      `An agent that your settings name has a new ID. ${EACH}\n` +
        "- agent.question_mode (questions go to the owner (ask), are " +
        "answered at once (auto_answer), or go to agent:<id> or " +
        "job:<name>): agent:team:lead, now agent:team:boss",
    )
    // nothing changed for the renamed one, nor for the third
    expect(await told("team:boss")).toEqual([])
    expect(await told("solo:one")).toEqual([])
  })

  test("an ID that the owner moves to another session starts with nothing told", async () => {
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    await sessionToken(t, HOST, "ses_dev2")
    const moved = await owner("POST", "/v1/agents", {
      id: "team:dev",
      session: "ses_dev2",
      force: true,
    })
    expect(moved.status, JSON.stringify(moved.body)).toBe(200)
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await owner("POST", "/v1/messages", {
      to: "team:dev",
      subject: "Hi",
      text: "Hello.",
    })
    const prompts = await tick()
    expect(prompts.map((p) => p.session)).toEqual(["ses_dev2"])
    expect(prompts[0].text).toStartWith("[autocode] 1 message\n")
    expect(await told("team:dev")).toEqual([])
  })

  test("a session that registers anew under the ID starts with nothing told", async () => {
    t.clock.advance(4 * HOUR)
    await patch({ server: { "agent.daily_usd": 300 } })
    expect((await owner("DELETE", "/v1/agents/team:dev")).status).toBeLessThan(
      300,
    )
    await registered(t, HOST, "ses_dev", "team:dev")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    await owner("POST", "/v1/messages", {
      to: "team:dev",
      subject: "Hi",
      text: "Hello.",
    })
    const prompts = await tick()
    expect(prompts[0].text).toStartWith("[autocode] 1 message\n")
    expect(await told("team:dev")).toEqual([])
  })
})

describe("a job's run", () => {
  test("is not told, at the change or in its prompts", async () => {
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
    await patch({ server: { "agent.daily_usd": 300 } })
    expect((await told("team:lead")).length).toBe(1)
    expect(await told(run.id)).toEqual([])
    await report(t, HOST, [{ type: "turn.started", session: "ses_run" }])
    await tick()
    expect(await told(run.id)).toEqual([])
  })
})
