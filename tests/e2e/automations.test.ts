/*
 * OpenCode's automations are off for an agent (1.4.0; the owner, 2026-12-04:
 * "can we automatically disable automations for agents that register
 * themselves?"), against real OpenCode. OpenCode 2.4 gives every session
 * automations (a prompt, a Code Mode program or a shell command on a
 * timer), which Autocode's pause and daily cap do not hold. For a
 * registered agent: the tools that make an automation run are refused,
 * called directly or from Code Mode; what its session had is paused when it
 * registers; what is aimed at it from outside is paused when the agent is.
 * A session that is no agent keeps OpenCode's automations as they are.
 *
 * OpenCode 2.3.0, the minimum, has no automations: nothing here applies
 * (that a registration and a pause work there is the other tests' matter).
 */
import { afterAll, describe, expect, test } from "bun:test"
import { admin, callTool, readySession } from "../helpers/autocode.ts"
import { nodes, opencode23 } from "../helpers/env.ts"
import { FakeModel, toolResults } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const run = crypto.randomUUID().slice(0, 6)
const enc = encodeURIComponent
const node = nodes[0]!
const oc = new OpenCode(node)
const fake = new FakeModel(node)
const ROUTE = "/api/experimental/automation"
const REFUSAL =
  "OpenCode's automations are off for this session: it is an Autocode " +
  "agent. Use autocode_wake (action=set) for a prompt on a schedule: " +
  "the owner's pause and the daily cap hold it."

// An automation far enough away that it never runs in the suite.
const spec = (name: string, more: Record<string, unknown> = {}) => ({
  name: `${name}-${run}`,
  trigger: { type: "every", every: "6 hours" },
  action: { type: "prompt", prompt: `tick of ${name}`, ...more },
})

// Every automation of this file on the machine: "name:status", sorted.
const made = async () =>
  ((await oc.api("GET", ROUTE)) as any[])
    .filter((a) => String(a.name).endsWith(`-${run}`))
    .map((a) => `${String(a.name).slice(0, -run.length - 1)}:${a.status}`)
    .sort()
const idOf = async (name: string) =>
  ((await oc.api("GET", ROUTE)) as any[]).find(
    (a) => a.name === `${name}-${run}`,
  )?.id as string

// The model calls one tool; what it read as the tool's result.
async function tool(session: string, name: string, args: unknown) {
  await fake.script([
    { session, tool_calls: [{ name, arguments: args as any }] },
    { session, reply: "done" },
  ])
  await oc.run(session, `call ${name}`, 60_000)
  return toolResults(await fake.requests(), session).at(-1) ?? ""
}
const inCode = (session: string, call: string) =>
  tool(session, "execute", { code: `return await ${call}` })

const kept = async (agent: string) =>
  (await admin("GET", "/v1/history?kind=agent.automations")).history
    .filter((h: any) => h.agent === agent)
    .map((h: any) => [
      h.data.why,
      h.data.automations.map((a: any) =>
        String(a.name).slice(0, -run.length - 1),
      ),
    ])
    .reverse()

const agents: string[] = []
afterAll(async () => {
  if (opencode23) return
  for (const a of (await oc.api("GET", ROUTE)) as any[])
    if (String(a.name).endsWith(`-${run}`))
      await oc.api("DELETE", `${ROUTE}/${a.id}`).catch(() => {})
  for (const id of agents)
    await admin("DELETE", `/v1/agents/${enc(id)}`).catch(() => {})
})

describe.skipIf(opencode23)("OpenCode's automations and agents", () => {
  test("a session that is no agent makes automations as before, directly and from Code Mode", async () => {
    const plain = (await readySession(oc)).id
    const direct = await tool(plain, "automation_create", spec("plain"))
    expect(direct).toContain("Created")
    const coded = await inCode(
      plain,
      `tools.automation.create(${JSON.stringify(spec("plain-code"))})`,
    )
    expect(coded).not.toContain("automations are off")
    expect(await made()).toEqual(["plain-code:active", "plain:active"])
  })

  test("what a session has is paused when it registers; the tool says so and History keeps it", async () => {
    const id = `e2e:${run}:auto:before`
    agents.push(id)
    const session = (await readySession(oc)).id
    await oc.api("POST", ROUTE, { sessionID: session, ...spec("of-before") })
    expect(await made()).toContain("of-before:active")
    const said = await callTool(oc, session, "autocode_me", {
      action: "register",
      id,
    })
    expect(said).toContain(
      "OpenCode's automations are off for an agent: 1 automation of this " +
        `session was paused ("of-before-${run}"). Set wakes instead ` +
        "(autocode_wake action=set).",
    )
    expect(await made()).toContain("of-before:paused")
    await until(async () => (await kept(id)).length > 0, {
      what: "the history's entry",
    })
    expect(await kept(id)).toEqual([["registration", ["of-before"]]])
  })

  test("an agent's call to make or resume one is refused, directly and from Code Mode; it may still look and delete", async () => {
    const id = `e2e:${run}:auto:agent`
    agents.push(id)
    const session = (await readySession(oc)).id
    await oc.api("POST", ROUTE, { sessionID: session, ...spec("to-resume") })
    await callTool(oc, session, "autocode_me", { action: "register", id })
    const before = await made()

    expect(await tool(session, "automation_create", spec("refused"))).toContain(
      REFUSAL,
    )
    expect(
      await inCode(
        session,
        `tools.automation.create(${JSON.stringify(spec("refused-code"))})`,
      ),
    ).toContain(REFUSAL)
    const paused = await idOf("to-resume")
    expect(await tool(session, "automation_resume", { id: paused })).toContain(
      REFUSAL,
    )
    expect(
      await inCode(
        session,
        `tools.automation.resume(${JSON.stringify({ id: paused })})`,
      ),
    ).toContain(REFUSAL)
    // nothing was made, nothing runs again
    expect(await made()).toEqual(before)
    expect(before).toContain("to-resume:paused")

    // looking and removing stay
    expect(await tool(session, "automation_list", {})).toContain(
      `to-resume-${run}`,
    )
    expect(await tool(session, "automation_delete", { id: paused })).toContain(
      "Deleted",
    )
    expect(await made()).not.toContain("to-resume:paused")
    // and Autocode's own way works
    expect(
      await callTool(oc, session, "autocode_wake", {
        action: "set",
        name: "instead",
        trigger: "fire-only",
        text: "the wake in the automation's place",
      }),
    ).toContain("instead")
  })

  test("one aimed at an agent from outside is paused when the owner pauses the agent, and stays paused after the resume", async () => {
    const id = `e2e:${run}:auto:outside`
    agents.push(id)
    const session = (await readySession(oc)).id
    const other = (await readySession(oc)).id
    await callTool(oc, session, "autocode_me", { action: "register", id })
    // another session's automation that prompts the agent's session, and one
    // made for the agent's session through OpenCode's API: no tool call of
    // the agent's, so nothing refuses them
    await oc.api("POST", ROUTE, {
      sessionID: other,
      ...spec("outside", { to: { session } }),
    })
    await oc.api("POST", ROUTE, { sessionID: session, ...spec("by-api") })
    await oc.api("POST", ROUTE, { sessionID: other, ...spec("others-own") })
    expect(await made()).toEqual(
      expect.arrayContaining([
        "by-api:active",
        "others-own:active",
        "outside:active",
      ]),
    )

    await admin("POST", `/v1/agents/${enc(id)}/pause`)
    await until(
      async () => {
        const now = await made()
        return now.includes("outside:paused") && now.includes("by-api:paused")
      },
      { what: "the automations aimed at the paused agent to be paused" },
    )
    expect(await made()).toContain("others-own:active")
    await until(async () => (await kept(id)).length > 0, {
      what: "the history's entry",
    })
    const entries = await kept(id)
    expect(entries.map((e: any) => e[0])).toEqual(["pause"])
    expect([...entries[0]![1]].sort()).toEqual(["by-api", "outside"])

    await admin("POST", `/v1/agents/${enc(id)}/resume`)
    await Bun.sleep(3000)
    expect(await made()).toEqual(
      expect.arrayContaining(["by-api:paused", "outside:paused"]),
    )
  })
})
